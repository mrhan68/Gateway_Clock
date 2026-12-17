#include "sd_logger.h"
#include <stdio.h>
#include <string.h>
#include <stdlib.h>
#include <sys/stat.h>
#include <time.h>
#include <errno.h>
#include <dirent.h>
#include <unistd.h>
#include "esp_log.h"
#include "esp_timer.h"
#include "esp_vfs_fat.h"
#include "sdmmc_cmd.h"
#include "driver/sdspi_host.h"
#include "driver/spi_common.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "freertos/queue.h"
#include "freertos/semphr.h"
#include "event_bus.h"
#include "supervisor.h"
#include "mqtt_adapter.h"
#include "rtc.h"
#include "sd_fallback.h"

static const char *TAG = "SD_LOGGER";

#define SD_QUEUE_DEPTH          16
#define SD_TASK_PRIO            4
#define SD_TASK_CORE            1
#define SD_BACKFILL_BATCH_SIZE  20      // SD-08: 20 records per telemetry/batch message

static bool s_sd_mounted = false;
static int64_t s_last_remount_attempt_ms = 0;
static sdmmc_card_t *s_sd_card = NULL;
static QueueHandle_t s_sd_log_queue = NULL;
static SemaphoreHandle_t s_sd_mutex = NULL;
static TaskHandle_t s_sd_task_handle = NULL;
static bool s_sync_stats_valid = false;
static uint32_t s_cached_total_records = 0;
static uint32_t s_cached_unacked_count = 0;

static SemaphoreHandle_t s_fb_mutex = NULL;   // guards the sd_fallback ring (never taken while holding s_sd_mutex)

static void fb_lock(void)   { if (s_fb_mutex) xSemaphoreTake(s_fb_mutex, portMAX_DELAY); }
static void fb_unlock(void) { if (s_fb_mutex) xSemaphoreGive(s_fb_mutex); }

static void enqueue_ram_fallback(const sd_log_item_t *item)
{
    fb_lock();
    sd_fallback_push(item);
    int n = sd_fallback_count();
    fb_unlock();
    ESP_LOGD(TAG, "[RAM FALLBACK] Buffered telemetry (count: %d/%d)", n, SD_RAM_FALLBACK_CAPACITY);
}

static bool append_telemetry_csv(const sd_log_item_t *item, bool buffer_on_fault);
static bool append_sync_queue_record(const sd_log_item_t *item, bool buffer_on_fault);

/**
 * SD-09: card fault while marked mounted. Caller holds s_sd_mutex.
 * Returns true if this call performed the mounted -> not-mounted transition.
 * The caller must release the mutex, then call sd_fault_finish().
 */
static bool sd_fault_mark_locked(int err, const char *where)
{
    if (!s_sd_mounted) return false;
    s_sd_mounted = false;
    s_sync_stats_valid = false;
    s_last_remount_attempt_ms = esp_timer_get_time() / 1000ULL;   // first remount ~20 s from now
    ESP_LOGW(TAG, "SD FAULT: %s (errno=%d: %s) - card marked NOT MOUNTED, buffering in RAM, remount in 20s",
             where, err, strerror(err));
    return true;
}

/** Runs after s_sd_mutex is released: buffer the failed record once, announce the transition. */
static void sd_fault_finish(bool transition, const sd_log_item_t *item, bool buffer)
{
    if (buffer && item != NULL) {
        enqueue_ram_fallback(item);
    }
    if (transition) {
        sd_status_t *status = (sd_status_t *)calloc(1, sizeof(sd_status_t));
        if (status) {
            status->mounted = false;
            event_bus_post(EVT_SD_STATUS_CHANGED, status, sizeof(sd_status_t), false);
        }
    }
}

static bool drain_write_cb(const sd_log_item_t *item, void *ctx)
{
    (void)ctx;
    return append_telemetry_csv(item, false) && append_sync_queue_record(item, false);
}

#define SD_DRAIN_SLICE_MS   1500   // max time in one drain slice; then sd_log_task reports its heartbeat

/**
 * Drains buffered items in a bounded slice (called only from sd_log_task, once per loop
 * iteration, so the supervisor heartbeat keeps flowing). Items are written one at a time
 * (oldest first); the first failed write stops the slice and keeps the rest. A card fault
 * in the write marks the card not mounted (once) via the append_* helpers.
 */
typedef struct {
    int64_t start_ms;
    int     written;
    bool    budget_hit;
} drain_slice_ctx_t;

/* Writer for sd_fallback_drain with a time budget: once SD_DRAIN_SLICE_MS has passed (and at
 * least one item was written) it returns false WITHOUT writing, so sd_fallback_drain stops and
 * keeps that item and the rest for the next slice. A real write failure also returns false. */
static bool drain_slice_write_cb(const sd_log_item_t *item, void *ctx)
{
    drain_slice_ctx_t *c = (drain_slice_ctx_t *)ctx;
    if (c->written > 0 && (esp_timer_get_time() / 1000LL) - c->start_ms >= SD_DRAIN_SLICE_MS) {
        c->budget_hit = true;
        return false;
    }
    if (!drain_write_cb(item, NULL)) return false;   // card fault: marked not mounted once, item kept
    c->written++;
    return true;
}

static void drain_ram_fallback_slice(void)
{
    if (!s_sd_mounted) return;
    drain_slice_ctx_t c = { .start_ms = esp_timer_get_time() / 1000LL, .written = 0, .budget_hit = false };
    fb_lock();
    int pending = sd_fallback_count();
    if (pending == 0) {
        fb_unlock();
        return;
    }
    ESP_LOGI(TAG, "[SD FALLBACK] Draining slice, %d buffered items pending...", pending);
    (void)sd_fallback_drain(drain_slice_write_cb, &c);
    int left = sd_fallback_count();
    fb_unlock();
    if (left == 0) {
        ESP_LOGI(TAG, "[SD FALLBACK] Drain complete (%d written in last slice).", c.written);
    } else if (!c.budget_hit) {
        ESP_LOGW(TAG, "[SD FALLBACK] Drain interrupted after %d items, %d kept in RAM.", c.written, left);
    }
}

int sd_logger_get_ram_fallback_count(void)
{
    fb_lock();
    int n = sd_fallback_count();
    fb_unlock();
    return n;
}

bool sd_logger_is_mounted(void)
{
    return s_sd_mounted;
}

/* ---- Store-and-forward queue (FSD §4.11.3–4.11.5; logic in sync_queue.c) ---- */

#define SD_BACKFILL_GAP_MS      100     // SD-08: ≥ 100 ms between batches
#define SD_PUBACK_TIMEOUT_MS    30000   // SD-04: no PUBACK → resend the same batch

static volatile bool s_backfill_requested = false;   // SD-01: handlers only set this
static volatile int  s_acked_msg_id = -1;            // written by the MQTT task (PUBACK)
static int      s_inflight_msg_id = -1;
static uint32_t s_inflight_consumed = 0;
static uint32_t s_inflight_dropped = 0;
static int64_t  s_inflight_sent_ms = 0;
static int64_t  s_last_batch_ms = 0;
static uint32_t s_pending_dropped = 0;               // SD-02: reported with the next batch

/** Opens the queue file and loads/repairs its header. Caller holds s_sd_mutex. */
static FILE *open_sync_queue(sync_queue_header_t *hdr, bool create, int *open_errno)
{
    if (open_errno) *open_errno = 0;
    errno = 0;
    FILE *f = fopen(SD_SYNC_QUEUE_PATH, "r+b");
    if (!f && create) {
        mkdir("/sdcard/data", 0755);
        f = fopen(SD_SYNC_QUEUE_PATH, "w+b");
    }    if (!f) {
        if (open_errno) *open_errno = errno;
        return NULL;
    }
    if (!sync_queue_load_header(f, hdr)) {
        ESP_LOGW(TAG, "sync_queue.bin header unreadable, preserving file");
        fclose(f);
        return NULL;
    }
    s_cached_total_records = hdr->total_records;
    s_cached_unacked_count = hdr->unacked_count;
    s_sync_stats_valid = true;
    return f;
}

static bool append_sync_queue_record(const sd_log_item_t *item, bool buffer_on_fault)
{
    if (!s_sd_mounted) return false;

    if (s_sd_mutex) xSemaphoreTake(s_sd_mutex, portMAX_DELAY);
    if (!s_sd_mounted) {   // faulted/unmounted while waiting for the mutex
        if (s_sd_mutex) xSemaphoreGive(s_sd_mutex);
        return false;
    }

    sync_queue_header_t hdr;
    int oerr = 0;
    FILE *f = open_sync_queue(&hdr, true, &oerr);
    if (!f) {
        bool fault = sd_fallback_is_card_fault(oerr);
        bool transition = fault && sd_fault_mark_locked(oerr, "sync_queue.bin open");
        if (!fault && oerr != 0) {
            ESP_LOGE(TAG, "Cannot open %s (errno=%d: %s)", SD_SYNC_QUEUE_PATH, oerr, strerror(oerr));
        }
        if (s_sd_mutex) xSemaphoreGive(s_sd_mutex);
        if (fault) {
            sd_fault_finish(transition, item, buffer_on_fault);
            return false;
        }
        return true;   // header unreadable / non-card error: file preserved, record not retried
    }

    // 172-byte record, FSD §4.11.3
    sync_queue_record_t rec;
    memset(&rec, 0, sizeof(rec));
    rec.timestamp = item->timestamp;
    rec.record_type = item->record_type;
    rec.flags = item->flags | SYNC_FLAG_QOS1;
    strncpy(rec.device_id, item->device_id, sizeof(rec.device_id) - 1);
    // TASK-006: humidity key only when the reading actually carried it
    char hum_json[24] = "";
    if (item->has_humidity) {
        snprintf(hum_json, sizeof(hum_json), ",\"humidity\":%.2f", item->humidity);
    }
    if (item->flags & SYNC_FLAG_UPTIME_TS) {
        // SD-07: clock not trusted → uptime seconds, explicitly marked, no "ts" for the backend to misread
        snprintf(rec.payload, sizeof(rec.payload),
                 "{\"device_id\":\"%s\",\"temperature\":%.2f%s,\"uptime_s\":%lu,\"uptime\":true}",
                 item->device_id, item->value, hum_json, (unsigned long)item->timestamp);
    } else {
        snprintf(rec.payload, sizeof(rec.payload),
                 "{\"device_id\":\"%s\",\"temperature\":%.2f%s,\"ts\":%lu}",
                 item->device_id, item->value, hum_json, (unsigned long)item->timestamp);
    }

    errno = 0;
    bool appended = sync_queue_append(f, &hdr, &rec);
    int aerr = appended ? 0 : errno;
    if (!appended && !sd_fallback_is_card_fault(aerr)) {
        ESP_LOGW(TAG, "sync_queue append failed (errno=%d)", aerr);
    }
    s_cached_total_records = hdr.total_records;
    s_cached_unacked_count = hdr.unacked_count;
    s_pending_dropped += sync_queue_take_dropped();

    fclose(f);
    bool fault = !appended && sd_fallback_is_card_fault(aerr);
    bool transition = fault && sd_fault_mark_locked(aerr, "sync_queue.bin append");
    if (s_sd_mutex) xSemaphoreGive(s_sd_mutex);
    if (fault) {
        sd_fault_finish(transition, item, buffer_on_fault);
        return false;
    }
    return true;
}

static void check_disk_space_and_purge_if_needed(void)
{
    if (!s_sd_mounted) return;
    uint64_t total_bytes = 0, free_bytes = 0;
    if (esp_vfs_fat_info(SDCARD_MOUNT_POINT, &total_bytes, &free_bytes) == ESP_OK) {
        if (total_bytes > 0 && free_bytes < (50ULL * 1024 * 1024)) {
            ESP_LOGW(TAG, "[SD DISK FULL] Free space %llu MB < 50MB (FSD §11.5.2). Purging oldest telemetry CSV...",
                     (unsigned long long)(free_bytes / (1024 * 1024)));
            DIR *d = opendir(SD_TELEMETRY_DIR);
            if (d) {
                struct dirent *de;
                char oldest_file[64] = "";
                while ((de = readdir(d)) != NULL) {
                    if (strstr(de->d_name, ".csv") != NULL) {
                        if (oldest_file[0] == '\0' || strcmp(de->d_name, oldest_file) < 0) {
                            strncpy(oldest_file, de->d_name, sizeof(oldest_file) - 1);
                        }
                    }
                }
                closedir(d);
                if (oldest_file[0] != '\0') {
                    char full_path[128];
                    snprintf(full_path, sizeof(full_path), "%s/%s", SD_TELEMETRY_DIR, oldest_file);
                    ESP_LOGW(TAG, "[SD PURGE] Deleting oldest file %s to maintain >=10%% free space", full_path);
                    unlink(full_path);
                }
            }
        }
    }
}

static bool append_telemetry_csv(const sd_log_item_t *item, bool buffer_on_fault)
{
    if (!s_sd_mounted) return false;

    check_disk_space_and_purge_if_needed();

    char filepath[64];
    if (item->flags & SYNC_FLAG_UPTIME_TS) {
        // SD-07: no trustworthy date → separate file, first column is uptime seconds
        snprintf(filepath, sizeof(filepath), "%s/nodate.csv", SD_TELEMETRY_DIR);
    } else {
        time_t t = (time_t)item->timestamp;
        struct tm ti;
        localtime_r(&t, &ti);
        snprintf(filepath, sizeof(filepath), "%s/%04d-%02d-%02d.csv",
                 SD_TELEMETRY_DIR, ti.tm_year + 1900, ti.tm_mon + 1, ti.tm_mday);
    }

    if (s_sd_mutex) xSemaphoreTake(s_sd_mutex, portMAX_DELAY);

    if (!s_sd_mounted) {   // faulted/unmounted while waiting for the mutex
        if (s_sd_mutex) xSemaphoreGive(s_sd_mutex);
        return false;
    }

    int err = 0;
    errno = 0;
    FILE *f = fopen(filepath, "a");
    if (!f) {
        err = errno;
    } else {
        // TASK-006: absent humidity is an empty CSV field (column kept, no value invented)
        int rc;
        if (item->has_humidity) {
            rc = fprintf(f, "%lu,%s,%.2f,%.2f,%s\n",
                         (unsigned long)item->timestamp, item->device_id,
                         item->value, item->humidity, item->valid ? "OK" : "ERR");
        } else {
            rc = fprintf(f, "%lu,%s,%.2f,,%s\n",
                         (unsigned long)item->timestamp, item->device_id,
                         item->value, item->valid ? "OK" : "ERR");
        }
        bool ok = (rc >= 0);
        if (!ok) err = errno;
        if (fflush(f) != 0 && ok) { ok = false; err = errno; }
        if (fsync(fileno(f)) != 0 && ok) { ok = false; err = errno; }   // SD-06
        if (fclose(f) != 0 && ok) { ok = false; err = errno; }
    }

    bool fault = sd_fallback_is_card_fault(err);
    bool transition = fault && sd_fault_mark_locked(err, "telemetry CSV write");
    if (s_sd_mutex) xSemaphoreGive(s_sd_mutex);
    if (fault) {
        sd_fault_finish(transition, item, buffer_on_fault);
        return false;
    }
    return true;
}

void sd_logger_append_crash_log(const char *crash_text)
{
    if (!crash_text) return;

    ESP_LOGE(TAG, "[CRASH LOG] %s", crash_text);

    const char *target_path = s_sd_mounted ? SD_CRASH_LOG_PATH : "/spiffs/crash.log";

    if (s_sd_mutex) xSemaphoreTake(s_sd_mutex, portMAX_DELAY);

    FILE *f = fopen(target_path, "a");
    if (f) {
        time_t now = time(NULL);
        fprintf(f, "[%ld] %s\n", (long)now, crash_text);
        fflush(f);
        fclose(f);
    }

    if (s_sd_mutex) xSemaphoreGive(s_sd_mutex);
}

/** SD-07: epoch when the clock is trusted, otherwise uptime seconds + SYNC_FLAG_UPTIME_TS. */
static void stamp_item(sd_log_item_t *item, uint32_t timestamp)
{
    if (rtc_is_valid()) {
        item->timestamp = timestamp ? timestamp : (uint32_t)time(NULL);
    } else {
        item->timestamp = (uint32_t)(esp_timer_get_time() / 1000000ULL);
        item->flags |= SYNC_FLAG_UPTIME_TS;
    }
}

esp_err_t sd_logger_enqueue_env_telemetry(const char *device_id, float temp, float hum, bool has_hum, uint32_t timestamp)
{
    if (!s_sd_log_queue) return ESP_ERR_INVALID_STATE;

    sd_log_item_t item;
    memset(&item, 0, sizeof(item));
    item.record_type = SYNC_REC_TYPE_TELEMETRY;
    item.flags = 0;
    stamp_item(&item, timestamp);
    strncpy(item.device_id, device_id ? device_id : "unknown", sizeof(item.device_id) - 1);
    item.device_id[sizeof(item.device_id) - 1] = '\0';
    item.value = temp;
    item.humidity = hum;
    item.has_humidity = has_hum;
    item.valid = true;

    if (xQueueSend(s_sd_log_queue, &item, pdMS_TO_TICKS(50)) != pdTRUE) {
        ESP_LOGW(TAG, "s_sd_log_queue full! Dropped telemetry for '%s'", item.device_id);
        return ESP_ERR_NO_MEM;
    }
    return ESP_OK;
}

esp_err_t sd_logger_enqueue_telemetry(const char *device_id, float value, uint32_t timestamp)
{
    return sd_logger_enqueue_env_telemetry(device_id, value, 0.0f, false, timestamp);
}

esp_err_t sd_logger_enqueue_event(uint8_t record_type, const char *device_id, float value, uint32_t timestamp)
{
    if (!s_sd_log_queue) return ESP_ERR_INVALID_STATE;

    sd_log_item_t item;
    memset(&item, 0, sizeof(item));
    item.record_type = record_type;
    item.flags = 0;
    stamp_item(&item, timestamp);
    strncpy(item.device_id, device_id ? device_id : "sys_event", sizeof(item.device_id) - 1);
    item.device_id[sizeof(item.device_id) - 1] = '\0';
    item.value = value;
    item.humidity = 0.0f;
    item.has_humidity = false;
    item.valid = true;

    if (xQueueSend(s_sd_log_queue, &item, pdMS_TO_TICKS(50)) != pdTRUE) {
        ESP_LOGW(TAG, "s_sd_log_queue full! Dropped event %d", record_type);
        return ESP_ERR_NO_MEM;
    }
    return ESP_OK;
}

/** SD-01: may be called from any context; the work happens in sd_log_task. */
void sd_logger_trigger_backfill(void)
{
    s_backfill_requested = true;
}

/** Runs in the MQTT task on MQTT_EVENT_PUBLISHED: only records the id (SD-04). */
static void on_mqtt_puback(int msg_id)
{
    s_acked_msg_id = msg_id;
}

/** SD-04/SD-08: one step of the backfill state machine. Runs only in sd_log_task. */
static void backfill_step(void)
{
    if (!s_sd_mounted) return;
    int64_t now_ms = esp_timer_get_time() / 1000LL;
    bool online = mqtt_adapter_is_connected();

    if (s_inflight_msg_id >= 0) {
        if (s_acked_msg_id == s_inflight_msg_id) {
            if (s_sd_mutex) xSemaphoreTake(s_sd_mutex, portMAX_DELAY);
            sync_queue_header_t hdr;
            int oerr = 0;
            int cerr = 0;
            bool transition = false;
            FILE *f = open_sync_queue(&hdr, false, &oerr);
            if (f) {
                errno = 0;
                if (sync_queue_commit(f, &hdr, s_inflight_consumed)) {
                    s_cached_total_records = hdr.total_records;
                    s_cached_unacked_count = hdr.unacked_count;
                } else {
                    cerr = errno;
                }
                fclose(f);
            } else {
                cerr = oerr;
            }
            bool fault = sd_fallback_is_card_fault(cerr);
            if (fault) transition = sd_fault_mark_locked(cerr, "sync_queue.bin commit");
            if (s_sd_mutex) xSemaphoreGive(s_sd_mutex);
            if (fault) {
                sd_fault_finish(transition, NULL, false);
                s_inflight_msg_id = -1;   // not committed: the batch is resent after remount
                return;
            }
            s_pending_dropped -= (s_inflight_dropped <= s_pending_dropped) ? s_inflight_dropped : s_pending_dropped;
            ESP_LOGI(TAG, "[BACKFILL] PUBACK msg_id=%d, committed %lu records (remaining %lu)",
                     s_inflight_msg_id, (unsigned long)s_inflight_consumed,
                     (unsigned long)s_cached_unacked_count);
            s_inflight_msg_id = -1;
        } else if (!online || now_ms - s_inflight_sent_ms >= SD_PUBACK_TIMEOUT_MS) {
            ESP_LOGW(TAG, "[BACKFILL] msg_id=%d not acked (%s), batch will be resent",
                     s_inflight_msg_id, online ? "timeout" : "disconnected");
            s_inflight_msg_id = -1;
        } else {
            return;   // waiting for PUBACK
        }
    }

    if (!online) return;
    if (!s_backfill_requested && s_sync_stats_valid && s_cached_unacked_count == 0) return;
    if (now_ms - s_last_batch_ms < SD_BACKFILL_GAP_MS) return;

    sync_queue_record_t *recs = malloc(sizeof(sync_queue_record_t) * SD_BACKFILL_BATCH_SIZE);
    if (!recs) return;

    if (s_sd_mutex) xSemaphoreTake(s_sd_mutex, portMAX_DELAY);
    sync_queue_header_t hdr;
    uint32_t consumed = 0;
    size_t n = 0;
    int perr = 0;
    bool pfault = false;
    bool ptransition = false;
    FILE *f = open_sync_queue(&hdr, false, &perr);
    if (f) {
        errno = 0;
        clearerr(f);
        n = sync_queue_peek(f, &hdr, recs, SD_BACKFILL_BATCH_SIZE, &consumed);
        if (n == 0 && consumed == 0 && ferror(f)) {
            perr = errno;
        } else if (n == 0 && consumed > 0) {
            errno = 0;
            if (sync_queue_commit(f, &hdr, consumed)) {   // only corrupt records: drop them
                s_cached_unacked_count = hdr.unacked_count;
            } else {
                perr = errno;
            }
        }
        fclose(f);
    } else if (perr == 0 || !sd_fallback_is_card_fault(perr)) {
        s_cached_unacked_count = 0;
        s_sync_stats_valid = true;
    }
    if (sd_fallback_is_card_fault(perr)) {
        pfault = true;
        ptransition = sd_fault_mark_locked(perr, "sync_queue.bin backfill");
    }
    if (s_sd_mutex) xSemaphoreGive(s_sd_mutex);
    if (pfault) {
        sd_fault_finish(ptransition, NULL, false);
        free(recs);
        return;
    }

    s_backfill_requested = false;
    if (n == 0) {
        free(recs);
        return;
    }

    // {"records":[...],"dropped":N} — each record payload ≤ 127 chars
    size_t cap = n * 130 + 48;
    char *buf = malloc(cap);
    if (!buf) {
        free(recs);
        return;
    }
    size_t len = (size_t)snprintf(buf, cap, "{\"records\":[");
    for (size_t i = 0; i < n; i++) {
        len += (size_t)snprintf(buf + len, cap - len, "%s%s", i ? "," : "", recs[i].payload);
    }
    uint32_t dropped = s_pending_dropped;
    snprintf(buf + len, cap - len, "],\"dropped\":%lu}", (unsigned long)dropped);
    free(recs);

    s_acked_msg_id = -1;   // before publishing, so an early PUBACK is not lost
    int msg_id = mqtt_adapter_publish_ex("telemetry/batch", buf, 1, false);
    free(buf);
    s_last_batch_ms = now_ms;
    if (msg_id <= 0) {
        // QoS1 ids are > 0; anything else means not queued
        ESP_LOGW(TAG, "[BACKFILL] publish not queued (%d), retry later", msg_id);
        return;
    }
    s_inflight_msg_id = msg_id;
    s_inflight_consumed = consumed;
    s_inflight_dropped = dropped;
    s_inflight_sent_ms = now_ms;
    ESP_LOGI(TAG, "[BACKFILL] sent %u records (consumed %lu, dropped %lu) msg_id=%d",
             (unsigned)n, (unsigned long)consumed, (unsigned long)dropped, msg_id);
}

bool sd_logger_get_sync_queue_stats(uint32_t *total_records, uint32_t *unacked_count)
{
    if (total_records != NULL) *total_records = 0;
    if (unacked_count != NULL) *unacked_count = 0;

    if (!s_sd_mounted) {
        return false;
    }

    if (!s_sync_stats_valid) {
        if (s_sd_mutex) xSemaphoreTake(s_sd_mutex, portMAX_DELAY);
        FILE *f = fopen(SD_SYNC_QUEUE_PATH, "rb");
        if (!f) {
            s_cached_total_records = 0;
            s_cached_unacked_count = 0;
            s_sync_stats_valid = true;
        } else {
            sync_queue_header_t hdr;
            bool ok = fread(&hdr, 1, sizeof(hdr), f) == sizeof(hdr) &&
                      hdr.magic == SYNC_QUEUE_MAGIC &&
                      hdr.crc32 == sync_queue_crc32(&hdr, 20);
            fclose(f);
            if (ok) {
                s_cached_total_records = hdr.total_records;
                s_cached_unacked_count = hdr.unacked_count;
                s_sync_stats_valid = true;
            }
        }
        if (s_sd_mutex) xSemaphoreGive(s_sd_mutex);
        if (!s_sync_stats_valid) return false;
    }

    if (total_records != NULL) *total_records = s_cached_total_records;
    if (unacked_count != NULL) *unacked_count = s_cached_unacked_count;
    return true;
}

static void sd_log_task(void *pvParameters)
{
    ESP_LOGI(TAG, "SD Card Logger Task running on Core %d (Prio %d)", xPortGetCoreID(), SD_TASK_PRIO);

    sd_log_item_t item;

    while (1) {
        // Báo cáo nhịp tim định kỳ tới Supervisor (FSD §4.13.2)
        supervisor_report_heartbeat(TASK_HEARTBEAT_SD_LOGGER);

        // shorter wait while a backlog is draining (SD-08 pacing is enforced in backfill_step)
        bool draining = s_sd_mounted && sd_logger_get_ram_fallback_count() > 0;
        TickType_t wait = draining ? pdMS_TO_TICKS(10) :
                          (s_sync_stats_valid && s_cached_unacked_count > 0 && mqtt_adapter_is_connected())
                          ? pdMS_TO_TICKS(SD_BACKFILL_GAP_MS) : pdMS_TO_TICKS(1000);
        if (xQueueReceive(s_sd_log_queue, &item, wait) == pdTRUE) {
            if (s_sd_mounted && sd_logger_get_ram_fallback_count() == 0) {
                // a card fault buffers the item in RAM exactly once and unmounts the card,
                // so the sync-queue call is then skipped (it checks s_sd_mounted)
                append_telemetry_csv(&item, true);
                if (!mqtt_adapter_is_connected()) {
                    append_sync_queue_record(&item, true);
                }
            } else {
                // FSD §11.5.1: RAM Buffer Fallback (50 items) when not mounted, or while older
                // buffered items are still being drained (keeps oldest-first order)
                enqueue_ram_fallback(&item);
            }
        }

        // FSD §11.5.1: Tự động remount mỗi 20 giây nếu thẻ chưa được mount
        int64_t now_ms = esp_timer_get_time() / 1000ULL;
        if (!s_sd_mounted && (now_ms - s_last_remount_attempt_ms >= 20000)) {
            s_last_remount_attempt_ms = now_ms;
            ESP_LOGI(TAG, "[SD] Card not mounted, attempting auto-remount (every 20s)...");
            sd_logger_remount();
        }

        // SD-09: drain one bounded slice of the RAM fallback after a successful remount
        drain_ram_fallback_slice();

        // SD-01/SD-04: backfill runs here, never in an event handler
        backfill_step();
    }
}

static void on_ble_device_data(const gateway_event_t *evt)
{
    if (evt != NULL && evt->data != NULL && evt->len >= sizeof(ble_telemetry_t)) {
        const ble_telemetry_t *t = (const ble_telemetry_t *)evt->data;
        sd_logger_enqueue_env_telemetry(t->device_id, t->temperature, t->humidity, t->has_humidity, t->timestamp);
    }
}

static void on_mqtt_connected(const gateway_event_t *evt)
{
    (void)evt;
    s_backfill_requested = true;   // SD-01: no file I/O in the dispatcher
}

void sd_logger_unmount(void)
{
    if (s_sd_mutex) xSemaphoreTake(s_sd_mutex, portMAX_DELAY);
    ESP_LOGI(TAG, "[UNMOUNT] Triggered. mounted=%d, card=%p", s_sd_mounted, s_sd_card);
    if (s_sd_card != NULL) {
        esp_err_t uerr = esp_vfs_fat_sdcard_unmount(SDCARD_MOUNT_POINT, s_sd_card);
        ESP_LOGI(TAG, "[UNMOUNT] esp_vfs_fat_sdcard_unmount returned: %s (0x%x)", esp_err_to_name(uerr), uerr);
        if (uerr != ESP_OK) {
            esp_vfs_fat_unregister_path(SDCARD_MOUNT_POINT);
        }
        s_sd_card = NULL;
    } else {
        esp_vfs_fat_unregister_path(SDCARD_MOUNT_POINT);
    }
    s_sd_mounted = false;
    s_sync_stats_valid = false;
    s_last_remount_attempt_ms = esp_timer_get_time() / 1000ULL;
    if (s_sd_mutex) xSemaphoreGive(s_sd_mutex);
}

esp_err_t sd_logger_remount(void)
{
    if (s_sd_mutex) xSemaphoreTake(s_sd_mutex, portMAX_DELAY);
    s_sync_stats_valid = false;
    esp_log_level_set("vfs_fat_sdmmc", ESP_LOG_DEBUG);
    esp_log_level_set("vfs_fat", ESP_LOG_DEBUG);
    if (s_sd_card != NULL) {
        esp_err_t uerr = esp_vfs_fat_sdcard_unmount(SDCARD_MOUNT_POINT, s_sd_card);
        if (uerr != ESP_OK) {
            esp_vfs_fat_unregister_path(SDCARD_MOUNT_POINT);
        }
        s_sd_card = NULL;
    } else {
        esp_vfs_fat_unregister_path(SDCARD_MOUNT_POINT);
    }
    s_sd_mounted = false;

    // 1. Pull-up nội cho các chân SPI để ổn định giao tiếp trên breadboard
    gpio_set_pull_mode(SD_PIN_MISO, GPIO_PULLUP_ONLY);
    gpio_set_pull_mode(SD_PIN_MOSI, GPIO_PULLUP_ONLY);
    gpio_set_pull_mode(SD_PIN_CLK, GPIO_PULLUP_ONLY);
    gpio_set_pull_mode(SD_PIN_CS, GPIO_PULLUP_ONLY);

    sdmmc_host_t host = SDSPI_HOST_DEFAULT();
    host.slot = SPI2_HOST;
    host.max_freq_khz = 4000; // 4MHz cho breadboard

    sdspi_device_config_t slot_config = SDSPI_DEVICE_CONFIG_DEFAULT();
    slot_config.gpio_cs = SD_PIN_CS;
    slot_config.host_id = SPI2_HOST;

    esp_vfs_fat_sdmmc_mount_config_t mount_config = {
        .format_if_mount_failed = false,
        .max_files = 5,
        .allocation_unit_size = 512
    };

    esp_err_t ret = ESP_FAIL;
    for (int retry = 1; retry <= 3; retry++) {
        ESP_LOGI(TAG, "Attempting MicroSD mount (attempt %d/3, freq: %d kHz)...", retry, host.max_freq_khz);
        ret = esp_vfs_fat_sdspi_mount(SDCARD_MOUNT_POINT, &host, &slot_config, &mount_config, &s_sd_card);
        if (ret == ESP_OK) {
            break;
        }
        if (s_sd_card != NULL) {
            esp_vfs_fat_sdcard_unmount(SDCARD_MOUNT_POINT, s_sd_card);
            s_sd_card = NULL;
        }
        esp_vfs_fat_unregister_path(SDCARD_MOUNT_POINT);
        vTaskDelay(pdMS_TO_TICKS(150));
    }

    if (ret == ESP_OK) {
        s_sd_mounted = true;
        ESP_LOGI(TAG, "MicroSD card mounted successfully at %s!", SDCARD_MOUNT_POINT);
        mkdir("/sdcard/data", 0755);
        mkdir(SD_TELEMETRY_DIR, 0755);
        mkdir(SD_LOGS_DIR, 0755);
    } else {
        s_sd_mounted = false;
        ESP_LOGW(TAG, "MicroSD mount failed (%s / 0x%x). System running with local SPIFFS fallback.",
                 esp_err_to_name(ret), ret);
        if (ret == ESP_ERR_TIMEOUT) {
            ESP_LOGW(TAG, "HINT: 0x107 (TIMEOUT) usually means:\n"
                          "  1. Card needs FAT32 format (Windows: Right-click -> Format -> File System: FAT32).\n"
                          "  2. MicroSD module power: If module has 3.3V LDO (e.g. AMS1117 chip), connect VCC to 5V/VIN.\n"
                          "  3. Check pin wiring: CS=10, MOSI=11, SCK/CLK=12, MISO=13.");
        }
    }

    // Thông báo trạng thái SD lên Event Bus
    sd_status_t *status = (sd_status_t *)malloc(sizeof(sd_status_t));
    if (status) {
        status->mounted = s_sd_mounted;
        status->free_kb = 0;
        status->total_kb = 0;
        if (s_sd_mounted) {
            uint64_t total_bytes = 0, free_bytes = 0;
            if (esp_vfs_fat_info(SDCARD_MOUNT_POINT, &total_bytes, &free_bytes) == ESP_OK) {
                status->free_kb = (uint32_t)(free_bytes / 1024ULL);
                status->total_kb = (uint32_t)(total_bytes / 1024ULL);
            }
        }
        event_bus_post(EVT_SD_STATUS_CHANGED, status, sizeof(sd_status_t), false);
    }

    if (s_sd_mutex) xSemaphoreGive(s_sd_mutex);

    // The RAM fallback is drained by sd_log_task in bounded slices (heartbeat keeps flowing)
    return ret;
}

void sd_logger_init(void)
{
    ESP_LOGI(TAG, "Initializing MicroSD SPI2_HOST (CS=10, MOSI=11, CLK=12, MISO=13)...");

    if (s_sd_mutex == NULL) {
        s_sd_mutex = xSemaphoreCreateMutex();
    }
    if (s_fb_mutex == NULL) {
        s_fb_mutex = xSemaphoreCreateMutex();
    }
    if (s_sd_log_queue == NULL) {
        s_sd_log_queue = xQueueCreate(SD_QUEUE_DEPTH, sizeof(sd_log_item_t));
    }

    spi_bus_config_t bus_cfg = {
        .mosi_io_num = SD_PIN_MOSI,
        .miso_io_num = SD_PIN_MISO,
        .sclk_io_num = SD_PIN_CLK,
        .quadwp_io_num = -1,
        .quadhd_io_num = -1,
        .max_transfer_sz = 4000,
    };

    esp_err_t ret = spi_bus_initialize(SPI2_HOST, &bus_cfg, SDSPI_DEFAULT_DMA);
    if (ret != ESP_OK && ret != ESP_ERR_INVALID_STATE) {
        ESP_LOGW(TAG, "SPI bus initialize returned %s", esp_err_to_name(ret));
    }

    sd_logger_remount();

    // Đăng ký nhận sự kiện từ Event Bus
    event_bus_register_handler(EVT_BLE_DEVICE_DATA, on_ble_device_data);
    event_bus_register_handler(EVT_MQTT_CONNECTED, on_mqtt_connected);
    mqtt_adapter_set_puback_cb(on_mqtt_puback);

    // 2. Tạo Task SD Logger trên Core 1, Priority 4, Stack 5120 (FSD §4.11.1)
    xTaskCreatePinnedToCore(
        sd_log_task,
        "sd_log_task",
        5120,
        NULL,
        SD_TASK_PRIO,
        &s_sd_task_handle,
        SD_TASK_CORE
    );

    ESP_LOGI(TAG, "MicroSD Logger Subsystem initialized successfully (Queue depth: %d)", SD_QUEUE_DEPTH);
}
