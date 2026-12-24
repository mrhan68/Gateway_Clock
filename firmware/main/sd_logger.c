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
#include "sd_queue_guard.h"
#include "sd_csv_sync.h"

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

static int  s_last_mkdir_errno = 0;           // mkdir(/sdcard/data) result of the last queue create attempt
static bool s_enoent_diag_done = false;
static bool s_open_detail_logged = false;    // open_sync_queue already printed its one detail line for this failure       // one ENOENT diagnostic per episode (cleared by a successful open)
static int64_t s_csv_log_ms = 0;              // rate limit for non-fault CSV error logs

// GOAL-031/033: bounded preallocation of sync_queue.bin, driven from sd_log_task
#define SD_PREALLOC_STEP_BYTES  (64u * 1024u)   // one step under s_sd_mutex: ~0.2 s at 4 MHz SPI, well under 1.5 s
static bool    s_prealloc_pending = false;      // set by every mount / file create; cleared when done or failed
static bool    s_prealloc_started = false;      // START line logged for this run
static bool    s_prealloc_fail_logged = false;  // FAILED logged once per mount
static int64_t s_prealloc_start_ms = 0;

static void prealloc_request(void) { s_prealloc_pending = true; s_prealloc_started = false; }

// SD-06: the telemetry CSV stays open between lines; fflush+fsync follow sd_csv_sync (10 lines / 5 s).
// All of these are touched only under s_sd_mutex. Never used once the card is marked not mounted.
static FILE          *s_csv_f = NULL;
static char           s_csv_path[64] = "";
static sd_csv_sync_t  s_csv_sync;

/** Close the open CSV (optionally fflush+fsync first). Handle is always dropped. Caller holds s_sd_mutex.
 *  Returns true on success; on failure *err / *step describe the first error. */
static bool csv_close_locked(bool do_sync, int *err, const char **step)
{
    if (s_csv_f == NULL) return true;
    FILE *f = s_csv_f;
    s_csv_f = NULL;
    s_csv_path[0] = '\0';
    sd_csv_sync_reset(&s_csv_sync);
    bool ok = true;
    if (do_sync) {
        errno = 0;
        if (fflush(f) != 0) { ok = false; *err = errno ? errno : EIO; *step = "flush"; }
        else if (fsync(fileno(f)) != 0) { ok = false; *err = errno ? errno : EIO; *step = "fsync"; }
    }
    errno = 0;
    if (fclose(f) != 0 && ok) { ok = false; *err = errno ? errno : EIO; *step = "close"; }
    return ok;
}

/** Close the CSV where errors are not actionable (unmount, remount). Caller holds s_sd_mutex. */
static void csv_close_quiet_locked(bool do_sync)
{
    int err = 0; const char *step = "";
    if (!csv_close_locked(do_sync, &err, &step)) {
        ESP_LOGW(TAG, "CSV %s failed while closing (errno=%d: %s)", step, err, strerror(err));
    }
}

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

/** Card found not mounted by a write helper: the live path keeps the record in RAM, the drain keeps it in the ring. */
static bool reject_not_mounted(const sd_log_item_t *item, bool buffer)
{
    if (buffer && item != NULL) enqueue_ram_fallback(item);
    return false;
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
    {   // errors ignored, handle dropped (also when already unmounted)
        int e = 0; const char *st = "";
        (void)csv_close_locked(false, &e, &st);
    }
    if (!s_sd_mounted) return false;
    s_sd_mounted = false;
    s_sync_stats_valid = false;
    s_last_remount_attempt_ms = esp_timer_get_time() / 1000ULL;   // first remount ~20 s from now
    ESP_LOGW(TAG, "SD FAULT: %s (errno=%d: %s) - card marked NOT MOUNTED, buffering in RAM, remount in 20s",
             where, err, strerror(err));
    return true;
}

/** SD-09 (c): CSV fault whose log line names the file that failed. The text is built before the mark call,
 *  so `path` may be s_csv_path (cleared when the file is closed). Caller holds s_sd_mutex. */
static bool csv_fault_mark_locked(int err, const char *path)
{
    char where[96];
    snprintf(where, sizeof(where), "telemetry CSV write %s", path);
    return sd_fault_mark_locked(err, where);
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

bool sd_logger_card_lock(void)
{
    if (s_sd_mutex) xSemaphoreTake(s_sd_mutex, portMAX_DELAY);
    if (!s_sd_mounted) {
        if (s_sd_mutex) xSemaphoreGive(s_sd_mutex);
        return false;
    }
    // CLI readers (sd ls/cat/write) must see the lines written so far; the deferred fsync stays due
    if (s_csv_f != NULL) (void)fflush(s_csv_f);
    return true;
}

void sd_logger_card_unlock(void)
{
    if (s_sd_mutex) xSemaphoreGive(s_sd_mutex);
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

/** ENOENT after the create attempt: ONE bounded detail line per episode. Caller holds s_sd_mutex. */
static bool log_enoent_diag(void)
{
    if (s_enoent_diag_done) return false;
    s_enoent_diag_done = true;

    struct stat st;
    int e_root = (stat(SDCARD_MOUNT_POINT, &st) == 0) ? 0 : errno;
    int e_data = (stat("/sdcard/data", &st) == 0) ? 0 : errno;
    uint64_t total = 0, free_b = 0;
    esp_err_t fi = esp_vfs_fat_info(SDCARD_MOUNT_POINT, &total, &free_b);

    char names[96] = "";
    int count = -1, e_dir = 0;
    DIR *d = opendir(SDCARD_MOUNT_POINT);
    if (!d) {
        e_dir = errno;
    } else {
        count = 0;
        struct dirent *de;
        while ((de = readdir(d)) != NULL) {
            if (count < 5) {
                size_t used = strlen(names);
                snprintf(names + used, sizeof(names) - used, "%s%.14s", count ? "," : "", de->d_name);
            }
            count++;
        }
        closedir(d);
    }
    ESP_LOGW(TAG, "SD DIAG ENOENT: open %s failed (errno=%d: %s), mkdir(/sdcard/data) errno=%d (%s), "
                  "stat(/sdcard)=%d (%s), stat(/sdcard/data)=%d (%s), esp_vfs_fat_info=%s total_kb=%lu free_kb=%lu, "
                  "opendir(/sdcard) %s=%d first=[%s]",
             SD_SYNC_QUEUE_PATH, ENOENT, strerror(ENOENT),
             s_last_mkdir_errno, strerror(s_last_mkdir_errno), e_root, strerror(e_root), e_data, strerror(e_data),
             esp_err_to_name(fi), (unsigned long)(total / 1024ULL), (unsigned long)(free_b / 1024ULL),
             d ? "entries" : "errno", d ? count : e_dir, names);
    return true;
}

/**
 * GOAL-031/033: create a NEW sync_queue.bin at full size WITHOUT writing data (FatFs f_expand: only
 * FAT/directory sectors are written). Caller holds s_sd_mutex; the file must be absent or empty.
 * Returns the file open r+b with its header zeroed (the caller loads/resets it), or NULL after logging
 * the fallback once; the caller then creates the file the old way and prealloc_request() grows it in
 * bounded steps. The data area holds stale card bytes: records are only read between read_offset and
 * write_offset and each carries a CRC.
 */
static FILE *create_queue_contiguous(void)
{
    static bool s_fallback_logged = false;
    int64_t t0 = esp_timer_get_time() / 1000LL;
    ESP_LOGI(TAG, "SD QUEUE PREALLOC start: %s current=0 target=%lu bytes (contiguous)",
             SD_SYNC_QUEUE_PATH, (unsigned long)SYNC_QUEUE_FILE_SIZE);
    errno = 0;
    int r = esp_vfs_fat_create_contiguous_file("/sdcard", SD_SYNC_QUEUE_PATH, SYNC_QUEUE_FILE_SIZE, true);
    int e = errno ? errno : EIO;
    FILE *f = NULL;
    if (r == 0) {
        errno = 0;
        f = fopen(SD_SYNC_QUEUE_PATH, "r+b");
        if (f) {
            static const uint8_t zero_hdr[sizeof(sync_queue_header_t)] = {0};
            if (fseek(f, 0, SEEK_SET) != 0 || fwrite(zero_hdr, 1, sizeof(zero_hdr), f) != sizeof(zero_hdr) ||
                fflush(f) != 0) {
                e = errno ? errno : EIO;
                fclose(f);
                f = NULL;
            }
        } else {
            e = errno ? errno : EIO;
        }
    }
    if (f) {
        ESP_LOGI(TAG, "SD QUEUE PREALLOC done: %s %lu bytes in %lld ms (contiguous)", SD_SYNC_QUEUE_PATH,
                 (unsigned long)SYNC_QUEUE_FILE_SIZE, (long long)(esp_timer_get_time() / 1000LL - t0));
        return f;
    }
    if (!s_fallback_logged) {
        s_fallback_logged = true;
        ESP_LOGW(TAG, "SD QUEUE PREALLOC contiguous create failed (errno=%d: %s), falling back to bounded extend",
                 e, strerror(e));
    }
    return NULL;
}

/**
 * Opens the queue file and loads/repairs its header. Caller holds s_sd_mutex.
 * ENOENT on the first r+b open followed by a successful create is normal.
 * On failure *open_errno holds the errno (0 if unknown). Success clears the recreate episode.
 */
static FILE *open_sync_queue(sync_queue_header_t *hdr, bool create, int *open_errno)
{
    if (open_errno) *open_errno = 0;
    s_open_detail_logged = false;
    errno = 0;
    FILE *f = fopen(SD_SYNC_QUEUE_PATH, "r+b");
    if (!f && create) {
        s_last_mkdir_errno = (mkdir("/sdcard/data", 0755) == 0) ? 0 : errno;
        errno = 0;
        f = create_queue_contiguous();   // GOAL-031: full size without writing data
        if (!f) {
            errno = 0;
            f = fopen(SD_SYNC_QUEUE_PATH, "w+b");
            if (!f && errno == ENOENT) s_open_detail_logged = log_enoent_diag();
            if (f) prealloc_request();   // fallback: grown to full size in bounded steps
        }
    }
    if (!f) {
        if (open_errno) *open_errno = errno;
        return NULL;
    }
    errno = 0;
    if (!sync_queue_load_header(f, hdr)) {
        int e = errno ? errno : EINVAL;   // never 0: an unreadable header is a failure, not "no file"
        ESP_LOGW(TAG, "sync_queue.bin header unreadable (errno=%d: %s), file preserved", e, strerror(e));
        s_open_detail_logged = true;
        fclose(f);
        if (open_errno) *open_errno = e;
        return NULL;
    }
    s_cached_total_records = hdr->total_records;
    s_cached_unacked_count = hdr->unacked_count;
    s_sync_stats_valid = true;
    s_enoent_diag_done = false;
    sd_qg_on_open_ok();
    return f;
}

/**
 * GOAL-026: keep the unusable queue as <path>.<n>.bad (lowest free n, never overwritten) and start a
 * fresh one. Caller holds s_sd_mutex. Returns the open queue file, or NULL (RECREATE FAILED logged).
 */
static FILE *recreate_sync_queue(sync_queue_header_t *hdr, int err)
{
    struct stat st;
    char bak[sizeof(SD_SYNC_QUEUE_PATH) + 16];
    bak[0] = '\0';
    bool have_old = false;

    if (stat(SD_SYNC_QUEUE_PATH, &st) == 0) {
        have_old = true;
    } else if (errno != ENOENT) {
        int e = errno;   // unknown state: opening w+b could truncate an existing file
        ESP_LOGE(TAG, "SD QUEUE RECREATE FAILED: stat %s failed (errno=%d: %s), original errno=%d",
                 SD_SYNC_QUEUE_PATH, e, strerror(e), err);
        return NULL;
    }

    if (have_old) {
        bool found = false;
        for (unsigned n = 1; n <= 999; n++) {
            if (!sd_qg_backup_name(bak, sizeof(bak), SD_SYNC_QUEUE_PATH, n)) break;
            if (stat(bak, &st) != 0 && errno == ENOENT) { found = true; break; }
        }
        if (!found) {
            ESP_LOGE(TAG, "SD QUEUE RECREATE FAILED: no free backup name for %s (errno=%d: %s)",
                     SD_SYNC_QUEUE_PATH, err, strerror(err));
            return NULL;
        }
        if (rename(SD_SYNC_QUEUE_PATH, bak) != 0) {
            int e = errno;
            if (e == ENOENT) {
                have_old = false;   // the old file is not there: nothing to keep, create fresh
            } else {
                ESP_LOGE(TAG, "SD QUEUE RECREATE FAILED: rename %s -> %s failed (errno=%d: %s), original errno=%d",
                         SD_SYNC_QUEUE_PATH, bak, e, strerror(e), err);
                return NULL;
            }
        }
    }

    mkdir("/sdcard/data", 0755);
    errno = 0;
    bool contiguous = true;
    FILE *f = create_queue_contiguous();
    if (!f) {
        contiguous = false;
        errno = 0;
        f = fopen(SD_SYNC_QUEUE_PATH, "w+b");
    }
    if (!f) {
        int e = errno;
        ESP_LOGE(TAG, "SD QUEUE RECREATE FAILED: create %s failed (errno=%d: %s), original errno=%d, old file %s",
                 SD_SYNC_QUEUE_PATH, e, strerror(e), err, have_old ? bak : "(none)");
        return NULL;
    }
    errno = 0;
    if (!sync_queue_load_header(f, hdr)) {
        int e = errno;
        fclose(f);
        ESP_LOGE(TAG, "SD QUEUE RECREATE FAILED: header of new %s not writable (errno=%d: %s), original errno=%d",
                 SD_SYNC_QUEUE_PATH, e, strerror(e), err);
        return NULL;
    }
    s_cached_total_records = hdr->total_records;
    s_cached_unacked_count = hdr->unacked_count;
    s_sync_stats_valid = true;
    s_enoent_diag_done = false;
    sd_qg_on_open_ok();   // the fresh queue is open with a valid header: episode over
    if (!contiguous) prealloc_request();   // GOAL-031: fallback file is grown in bounded steps
    if (have_old) {
        ESP_LOGW(TAG, "SD QUEUE RECREATED: old=%s renamed to %s, new=%s, original errno=%d (%s)",
                 SD_SYNC_QUEUE_PATH, bak, SD_SYNC_QUEUE_PATH, err, strerror(err));
    } else {
        ESP_LOGW(TAG, "SD QUEUE RECREATED: old file absent, no backup made, new=%s, original errno=%d (%s)",
                 SD_SYNC_QUEUE_PATH, err, strerror(err));
    }
    return f;
}

/**
 * GOAL-031/033: one bounded preallocation step. Runs only in sd_log_task; takes s_sd_mutex for ONE
 * step of SD_PREALLOC_STEP_BYTES and releases it, so appends/backfill/CLI interleave and the task
 * heartbeat keeps flowing. The header is validated first (open_sync_queue -> sync_queue_load_header);
 * extension only appends zeros past the current end, so pending records are never touched. Appends
 * during extension go to their ring offsets: a write past the current end extends the FAT file
 * implicitly and the later zero-fill continues from the new end (never overwrites).
 */
static void prealloc_step(void)
{
    if (!s_prealloc_pending || !s_sd_mounted) return;

    if (s_sd_mutex) xSemaphoreTake(s_sd_mutex, portMAX_DELAY);
    if (!s_sd_mounted) {
        if (s_sd_mutex) xSemaphoreGive(s_sd_mutex);
        return;
    }

    int err = 0;
    bool done = false;
    sync_queue_header_t hdr;
    FILE *f = open_sync_queue(&hdr, false, &err);   // header first (repairs a corrupt one), no create
    if (!f) {
        if (err == ENOENT) {
            s_prealloc_pending = false;   // the create path requests prealloc itself
            if (s_sd_mutex) xSemaphoreGive(s_sd_mutex);
            return;
        }
        if (err == 0) err = EIO;
    } else {
        long cur = -1;
        if (fseek(f, 0, SEEK_END) == 0) cur = ftell(f);
        if (!s_prealloc_started && cur >= (long)SYNC_QUEUE_FILE_SIZE) {
            done = true;   // already full size (e.g. on mount): nothing to do, nothing to log
        } else if (!s_prealloc_started) {
            s_prealloc_started = true;
            s_prealloc_start_ms = esp_timer_get_time() / 1000LL;
            ESP_LOGI(TAG, "SD QUEUE PREALLOC start: %s current=%ld target=%lu bytes",
                     SD_SYNC_QUEUE_PATH, cur, (unsigned long)SYNC_QUEUE_FILE_SIZE);
        }
        errno = 0;
        int r = done ? 1 : sync_queue_extend_step(f, SD_PREALLOC_STEP_BYTES);
        if (r < 0) {
            err = errno ? errno : EIO;
        } else {
            if (r == 1) done = true;
            if (!(done && !s_prealloc_started)) {
                errno = 0;
                if (fsync(fileno(f)) != 0) { err = errno ? errno : EIO; done = false; }
            }
        }
        errno = 0;
        if (fclose(f) != 0 && err == 0) { err = errno ? errno : EIO; done = false; }
    }

    bool transition = false;
    bool fault = (err != 0) && sd_fallback_is_card_fault(err);
    if (err != 0) {
        s_prealloc_pending = false;   // retried after the next mount
        if (fault) {
            transition = sd_fault_mark_locked(err, "sync_queue.bin prealloc");
        } else if (!s_prealloc_fail_logged) {
            s_prealloc_fail_logged = true;
            ESP_LOGW(TAG, "SD QUEUE PREALLOC FAILED: errno=%d (%s), queue keeps its current size, retry after next mount",
                     err, strerror(err));
        }
    } else if (done) {
        s_prealloc_pending = false;
        if (s_prealloc_started) ESP_LOGI(TAG, "SD QUEUE PREALLOC done: %s %lu bytes in %lld ms", SD_SYNC_QUEUE_PATH,
                 (unsigned long)SYNC_QUEUE_FILE_SIZE,
                 (long long)(esp_timer_get_time() / 1000LL - s_prealloc_start_ms));
    }
    if (s_sd_mutex) xSemaphoreGive(s_sd_mutex);
    if (fault) sd_fault_finish(transition, NULL, false);
}

/** Durable write only: true iff the record is in sync_queue.bin. Any other outcome while mounted = SD-09 fault. */
static bool append_sync_queue_record(const sd_log_item_t *item, bool buffer_on_fault)
{
    if (!s_sd_mounted) return reject_not_mounted(item, buffer_on_fault);

    if (s_sd_mutex) xSemaphoreTake(s_sd_mutex, portMAX_DELAY);
    if (!s_sd_mounted) {   // faulted/unmounted while waiting for the mutex
        if (s_sd_mutex) xSemaphoreGive(s_sd_mutex);
        return reject_not_mounted(item, buffer_on_fault);
    }

    sync_queue_header_t hdr;
    int oerr = 0;
    FILE *f = open_sync_queue(&hdr, true, &oerr);
    if (!f) {
        bool detail = s_open_detail_logged;
        if (sd_qg_on_open_failure(oerr) == SD_QG_ACTION_RECREATE) {
            f = recreate_sync_queue(&hdr, oerr);   // logs its own RECREATED / RECREATE FAILED line
        } else if (!detail) {
            ESP_LOGE(TAG, "Cannot open %s (errno=%d: %s)", SD_SYNC_QUEUE_PATH, oerr, strerror(oerr));
        }
        if (!f) {
            bool transition = sd_fault_mark_locked(oerr, "sync_queue.bin open");
            if (s_sd_mutex) xSemaphoreGive(s_sd_mutex);
            sd_fault_finish(transition, item, buffer_on_fault);
            return false;
        }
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
    if (appended) {
        s_cached_total_records = hdr.total_records;
        s_cached_unacked_count = hdr.unacked_count;
    }
    uint32_t newly_dropped = sync_queue_take_dropped();
    if (appended) s_pending_dropped += newly_dropped;   // a failed append drops nothing: the record stays in RAM

    errno = 0;
    if (fclose(f) != 0 && appended) { appended = false; aerr = errno; }
    if (appended) {
        s_sync_stats_valid = true;
        if (s_sd_mutex) xSemaphoreGive(s_sd_mutex);
        return true;
    }

    ESP_LOGW(TAG, "sync_queue append failed (errno=%d: %s)", aerr, strerror(aerr));
    (void)sd_qg_on_open_failure(aerr);   // recorded; a later remount arms recovery
    bool transition = sd_fault_mark_locked(aerr, "sync_queue.bin append");
    if (s_sd_mutex) xSemaphoreGive(s_sd_mutex);
    sd_fault_finish(transition, item, buffer_on_fault);
    return false;
}

/** Returns false only if closing the open CSV before a delete failed (caller takes the SD-09 path). */
static bool check_disk_space_and_purge_if_needed(int *err, const char **step)
{
    if (!s_sd_mounted) return true;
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
                    if (!csv_close_locked(true, err, step)) return false;   // the open CSV may be the one deleted
                    unlink(full_path);
                }
            }
        }
    }
    return true;
}

/** True iff the CSV line was written to the open file without error (fsync deferred by sd_csv_sync, SD-06).
 *  Any open/write/flush/fsync/close failure while mounted = SD-09 fault. */
static bool append_telemetry_csv(const sd_log_item_t *item, bool buffer_on_fault)
{
    if (!s_sd_mounted) return reject_not_mounted(item, buffer_on_fault);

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
        return reject_not_mounted(item, buffer_on_fault);
    }

    bool ok = false;
    int err = 0;
    const char *step = "open";
    char fault_path[64];   // file named in the logs: the open one until it is closed, then filepath
    snprintf(fault_path, sizeof(fault_path), "%s", s_csv_f != NULL ? s_csv_path : filepath);
    if (!check_disk_space_and_purge_if_needed(&err, &step)) {   // file-system access: under s_sd_mutex
        goto failed;
    }
    // file switch (day change, nodate.csv <-> dated): sync and close the old one first
    if (s_csv_f != NULL && strcmp(s_csv_path, filepath) != 0) {
        if (!csv_close_locked(true, &err, &step)) goto failed;
    }
    snprintf(fault_path, sizeof(fault_path), "%s", filepath);
    if (s_csv_f == NULL) {
        errno = 0;
        s_csv_f = fopen(filepath, "a");
        if (!s_csv_f) {
            err = errno ? errno : EIO;
            step = "open";
            goto failed;
        }
        snprintf(s_csv_path, sizeof(s_csv_path), "%s", filepath);
        sd_csv_sync_reset(&s_csv_sync);
    }
    {
        FILE *f = s_csv_f;
        // TASK-006: absent humidity is an empty CSV field (column kept, no value invented)
        int rc;
        errno = 0;
        if (item->has_humidity) {
            rc = fprintf(f, "%lu,%s,%.2f,%.2f,%s\n",
                         (unsigned long)item->timestamp, item->device_id,
                         item->value, item->humidity, item->valid ? "OK" : "ERR");
        } else {
            rc = fprintf(f, "%lu,%s,%.2f,,%s\n",
                         (unsigned long)item->timestamp, item->device_id,
                         item->value, item->valid ? "OK" : "ERR");
        }
        if (rc < 0) {
            err = errno ? errno : EIO;
            step = "write";
            goto failed;
        }
        sd_csv_sync_note_line(&s_csv_sync, esp_timer_get_time() / 1000LL);
        if (sd_csv_sync_due(&s_csv_sync, esp_timer_get_time() / 1000LL)) {
            errno = 0;
            if (fflush(f) != 0) { err = errno ? errno : EIO; step = "flush"; goto failed; }
            if (fsync(fileno(f)) != 0) { err = errno ? errno : EIO; step = "fsync"; goto failed; }   // SD-06
            sd_csv_sync_reset(&s_csv_sync);
        }
        ok = true;
    }

failed:
    if (ok) {
        if (s_sd_mutex) xSemaphoreGive(s_sd_mutex);
        return true;
    }

    int64_t now_ms = esp_timer_get_time() / 1000LL;
    if (!sd_fallback_is_card_fault(err) && (s_csv_log_ms == 0 || now_ms - s_csv_log_ms >= 10000)) {
        s_csv_log_ms = now_ms;   // rate limited: at most one line per 10 s
        ESP_LOGE(TAG, "CSV %s failed for %s (errno=%d: %s)", step, fault_path, err, strerror(err));
    }
    bool transition = csv_fault_mark_locked(err, fault_path);
    if (s_sd_mutex) xSemaphoreGive(s_sd_mutex);
    sd_fault_finish(transition, item, buffer_on_fault);
    return false;
}

/** SD-06: deadline check (called from sd_log_task at least once per second). A failed delayed
 *  fsync takes the SD-09 path; there is no current record, so nothing goes to RAM. */
static void csv_sync_tick(void)
{
    if (!s_sd_mounted || s_csv_f == NULL) return;
    if (s_sd_mutex) xSemaphoreTake(s_sd_mutex, portMAX_DELAY);
    bool transition = false;
    bool fault = false;
    if (s_sd_mounted && s_csv_f != NULL &&
        sd_csv_sync_due(&s_csv_sync, esp_timer_get_time() / 1000LL)) {
        int err = 0;
        const char *step = "flush";
        errno = 0;
        if (fflush(s_csv_f) != 0) { fault = true; err = errno ? errno : EIO; }
        else if (fsync(fileno(s_csv_f)) != 0) { fault = true; err = errno ? errno : EIO; step = "fsync"; }
        if (fault) {
            if (!sd_fallback_is_card_fault(err)) {
                ESP_LOGE(TAG, "CSV %s failed for %s (errno=%d: %s)", step, s_csv_path, err, strerror(err));
            }
            transition = csv_fault_mark_locked(err, s_csv_path);
        } else {
            sd_csv_sync_reset(&s_csv_sync);
        }
    }
    if (s_sd_mutex) xSemaphoreGive(s_sd_mutex);
    if (fault) sd_fault_finish(transition, NULL, false);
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
                    cerr = errno ? errno : EIO;
                }
                errno = 0;
                if (fclose(f) != 0 && cerr == 0) cerr = errno ? errno : EIO;
            } else {
                cerr = oerr ? oerr : EIO;   // the queue existed when the batch was peeked: any failure is a fault
            }
            bool fault = (cerr != 0);   // any non-durable commit, whatever the errno (SD-09)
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
            perr = errno ? errno : EIO;
        } else if (n == 0 && consumed > 0) {
            errno = 0;
            if (sync_queue_commit(f, &hdr, consumed)) {   // only corrupt records: drop them
                s_cached_unacked_count = hdr.unacked_count;
            } else {
                perr = errno ? errno : EIO;
            }
        }
        errno = 0;
        if (fclose(f) != 0 && perr == 0) perr = errno ? errno : EIO;
    } else if (perr == ENOENT) {
        // only a queue file that does not exist yet is "empty"
        s_cached_unacked_count = 0;
        s_sync_stats_valid = true;
        perr = 0;
    } else if (perr == 0) {
        perr = EIO;   // open failed without an errno: still a failure
    }
    if (perr != 0) {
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

bool sd_logger_get_queue_file_size(uint32_t *out_bytes)
{
    if (out_bytes != NULL) *out_bytes = 0;
    if (!sd_logger_card_lock()) return false;
    struct stat st;
    bool ok = (stat(SD_SYNC_QUEUE_PATH, &st) == 0);
    sd_logger_card_unlock();
    if (ok && out_bytes != NULL) *out_bytes = (uint32_t)st.st_size;
    return ok;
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
        bool draining = s_sd_mounted && (sd_logger_get_ram_fallback_count() > 0 || s_prealloc_pending);
        TickType_t wait = draining ? pdMS_TO_TICKS(10) :
                          (s_sync_stats_valid && s_cached_unacked_count > 0 && mqtt_adapter_is_connected())
                          ? pdMS_TO_TICKS(SD_BACKFILL_GAP_MS) : pdMS_TO_TICKS(1000);
        if (xQueueReceive(s_sd_log_queue, &item, wait) == pdTRUE) {
            if (s_sd_mounted && sd_logger_get_ram_fallback_count() == 0) {
                // any write failure buffers the item in RAM exactly once and unmounts the card (SD-09)
                // a failed helper has already put the item in the RAM ring (once): then skip the queue write
                if (append_telemetry_csv(&item, true) && !mqtt_adapter_is_connected()) {
                    (void)append_sync_queue_record(&item, true);
                }
            } else {
                // FSD §11.5.1: RAM Buffer Fallback (50 items) when not mounted, or while older
                // buffered items are still being drained (keeps oldest-first order)
                enqueue_ram_fallback(&item);
            }
        }

        // SD-06: deferred CSV fsync deadline, checked every loop iteration (wait is <= 1 s)
        csv_sync_tick();

        // FSD §11.5.1: Tự động remount mỗi 20 giây nếu thẻ chưa được mount
        int64_t now_ms = esp_timer_get_time() / 1000ULL;
        if (!s_sd_mounted && (now_ms - s_last_remount_attempt_ms >= 20000)) {
            s_last_remount_attempt_ms = now_ms;
            ESP_LOGI(TAG, "[SD] Card not mounted, attempting auto-remount (every 20s)...");
            sd_logger_remount();
        }

        // SD-09: drain one bounded slice of the RAM fallback after a successful remount
        drain_ram_fallback_slice();

        // GOAL-031/033: one bounded preallocation step per loop iteration
        prealloc_step();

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
    csv_close_quiet_locked(s_sd_mounted);   // sync + close before the volume goes away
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
    csv_close_quiet_locked(s_sd_mounted);   // sync + close before unmount/remount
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
        sd_qg_on_remount_ok();
        s_prealloc_fail_logged = false;   // FAILED is logged once per mount
        prealloc_request();               // GOAL-031: grow the queue after every successful mount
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
