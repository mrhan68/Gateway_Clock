#include "supervisor.h"
#include <stdio.h>
#include <string.h>
#include <time.h>
#include "esp_log.h"
#include "esp_system.h"
#include "esp_timer.h"
#include "esp_attr.h"
#include "esp_task_wdt.h"
#include "esp_ota_ops.h"
#include "sd_logger.h"
#include "config_manager.h"
#include "display.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

static const char *TAG = "SUPERVISOR";

#define NUM_TRACKED_TASKS 7

RTC_NOINIT_ATTR static rtc_crash_dump_t s_crash_dump;

// FSD SUP-05: consecutive abnormal resets, kept across resets (not across power-on)
#define BOOTLOOP_MAGIC        0xB007C0DEu
#define BOOTLOOP_SAFE_COUNT   3
#define BOOTLOOP_STABLE_S     120
typedef struct { uint32_t magic; uint32_t count; } rtc_bootloop_t;
RTC_NOINIT_ATTR static rtc_bootloop_t s_bootloop;

static esp_reset_reason_t s_reset_reason = ESP_RST_UNKNOWN;
static bool s_prev_supervisor_crash = false;
static char s_prev_crash_task[16] = {0};
static bool s_safe_mode = false;
static bool s_bootloop_cleared = false;
static bool s_ota_validated = false;

static uint32_t s_active_mask = TASK_ACTIVE_MASK_PRODUCTION;
static uint64_t s_last_heartbeats[NUM_TRACKED_TASKS];
static portMUX_TYPE s_supervisor_spinlock = portMUX_INITIALIZER_UNLOCKED;

void supervisor_set_active_tasks(uint32_t mask)
{
    portENTER_CRITICAL(&s_supervisor_spinlock);
    s_active_mask = mask;
    uint64_t now = esp_timer_get_time() / 1000ULL;
    for (int i = 0; i < NUM_TRACKED_TASKS; i++) {
        if (mask & (1 << i)) {
            s_last_heartbeats[i] = now;
        }
    }
    portEXIT_CRITICAL(&s_supervisor_spinlock);
    ESP_LOGI(TAG, "Active task monitoring mask updated: 0x%02X", (unsigned int)mask);
}

void supervisor_report_heartbeat(uint32_t task_mask)
{
    uint64_t now = esp_timer_get_time() / 1000ULL;
    portENTER_CRITICAL(&s_supervisor_spinlock);
    for (int i = 0; i < NUM_TRACKED_TASKS; i++) {
        if (task_mask & (1 << i)) {
            s_last_heartbeats[i] = now;
        }
    }
    portEXIT_CRITICAL(&s_supervisor_spinlock);
}

void supervisor_get_status(uint32_t *active_mask, uint32_t *alive_mask, uint32_t *free_heap)
{
    uint32_t alive = 0;

    portENTER_CRITICAL(&s_supervisor_spinlock);
    uint64_t now = esp_timer_get_time() / 1000ULL;
    if (active_mask) *active_mask = s_active_mask;
    for (int i = 0; i < NUM_TRACKED_TASKS; i++) {
        uint64_t last = s_last_heartbeats[i];
        uint64_t elapsed = (last > now) ? 0 : now - last;   // SUP-02
        if ((s_active_mask & (1 << i)) && elapsed <= SUPERVISOR_TIMEOUT_MS) {
            alive |= (1 << i);
        }
    }
    if (alive_mask) *alive_mask = alive;
    portEXIT_CRITICAL(&s_supervisor_spinlock);

    if (free_heap) *free_heap = esp_get_free_heap_size();
}

static const char* get_task_name_by_index(int idx)
{
    switch (idx) {
        case 0: return "event_bus";
        case 1: return "ble_scan";
        case 2: return "uplink";
        case 3: return "sd_logger";
        case 4: return "scheduler";
        case 5: return "display";
        case 6: return "serial_cli";
        default: return "unknown";
    }
}

static void supervisor_task(void *pvParameters)
{
    ESP_LOGI(TAG, "Supervisor task running on Core %d (Prio %d)", xPortGetCoreID(), SUPERVISOR_TASK_PRIO);
    uint32_t loop_count = 0;

    // FSD SUP-03: the supervisor itself is watched by the hardware task watchdog
    // (timeout CONFIG_ESP_TASK_WDT_TIMEOUT_S). A stuck supervisor → TWDT panic → reset.
    if (esp_task_wdt_add(NULL) != ESP_OK) {
        ESP_LOGE(TAG, "Failed to register supervisor with TWDT");
    }

    while (1) {
        vTaskDelay(pdMS_TO_TICKS(1000));
        esp_task_wdt_reset();
        loop_count++;

        // FSD SUP-05: after 120 s of stable running, clear the bootloop counter
        if (!s_bootloop_cleared && esp_timer_get_time() >= (int64_t)BOOTLOOP_STABLE_S * 1000000LL) {
            s_bootloop.magic = BOOTLOOP_MAGIC;
            s_bootloop.count = 0;
            s_bootloop_cleared = true;
            ESP_LOGI(TAG, "[SUP] Stable for %d s: bootloop counter cleared", BOOTLOOP_STABLE_S);
        }

        // VD-06: after 120 s with all 7 tasks alive and not in safe mode, confirm pending OTA image
        if (!s_ota_validated && !s_safe_mode &&
            esp_timer_get_time() >= (int64_t)BOOTLOOP_STABLE_S * 1000000LL) {
            uint32_t active_m = 0, alive_m = 0;
            supervisor_get_status(&active_m, &alive_m, NULL);
            if (alive_m == 0x7Fu) {
                s_ota_validated = true;
                const esp_partition_t *running = esp_ota_get_running_partition();
                esp_ota_img_states_t ota_state = ESP_OTA_IMG_UNDEFINED;
                if (running && esp_ota_get_state_partition(running, &ota_state) == ESP_OK &&
                    ota_state == ESP_OTA_IMG_PENDING_VERIFY) {
                    esp_err_t ota_err = esp_ota_mark_app_valid_cancel_rollback();
                    if (ota_err == ESP_OK) {
                        ESP_LOGI(TAG, "[SUP] OTA app marked VALID after 120s (7/7 tasks healthy)");
                    } else {
                        ESP_LOGE(TAG, "[SUP] esp_ota_mark_app_valid_cancel_rollback failed: 0x%x", ota_err);
                    }
                }
            }
        }

        // Kiểm tra xem có task nào bị treo quá thời gian quy định không (15s)
        for (int i = 0; i < NUM_TRACKED_TASKS; i++) {
            uint32_t bit = (1 << i);
            if (s_active_mask & bit) {
                uint64_t elapsed;
                portENTER_CRITICAL(&s_supervisor_spinlock);
                // SUP-02: read now under the same lock; a heartbeat stamped after `now`
                // (another core) counts as fresh instead of wrapping to a huge value.
                uint64_t now = esp_timer_get_time() / 1000ULL;
                uint64_t last = s_last_heartbeats[i];
                elapsed = (last > now) ? 0 : now - last;
                portEXIT_CRITICAL(&s_supervisor_spinlock);

                if (elapsed > SUPERVISOR_TIMEOUT_MS) {
                    uint32_t heap = (uint32_t)esp_get_free_heap_size();
                    uint32_t uptime = (uint32_t)(esp_timer_get_time() / 1000000ULL);
                    time_t now_epoch = 0;
                    time(&now_epoch);

                    // Ghi chẩn đoán sự cố vào RTC Slow Memory trước khi khởi động lại
                    s_crash_dump.magic = 0xDEADBEEF;
                    s_crash_dump.failed_task_bit = (uint8_t)i;
                    strncpy(s_crash_dump.task_name, get_task_name_by_index(i), sizeof(s_crash_dump.task_name) - 1);
                    s_crash_dump.task_name[sizeof(s_crash_dump.task_name) - 1] = '\0';
                    s_crash_dump.free_heap = heap;
                    s_crash_dump.uptime_s = uptime;
                    s_crash_dump.timestamp = (uint32_t)now_epoch;

                    ESP_LOGE(TAG, "==================================================");
                    ESP_LOGE(TAG, "[SUP] CRITICAL: Task '%s' STALLED > 15s! Dumping to RTC Memory & restarting...",
                             s_crash_dump.task_name);
                    ESP_LOGE(TAG, "Failed task bit: %u, Free heap: %lu bytes, Uptime: %lu s",
                             (unsigned int)i, (unsigned long)heap, (unsigned long)uptime);
                    ESP_LOGE(TAG, "==================================================");
                    vTaskDelay(pdMS_TO_TICKS(500)); // Cho phép flush log serial ra console
                    esp_restart();
                }
            }
        }

        // Định kỳ 10 giây in một dòng log sức khỏe tổng thể
        if (loop_count % 10 == 0) {
            uint32_t active, alive, heap;
            supervisor_get_status(&active, &alive, &heap);
            ESP_LOGI(TAG, "[SYS HEALTH] Active: 0x%02X | Alive: 0x%02X | Free Heap: %lu B",
                     (unsigned int)active, (unsigned int)alive, (unsigned long)heap);
        }
    }
}

const char *supervisor_reset_reason_str(void)
{
    switch (s_reset_reason) {
        case ESP_RST_POWERON:   return "poweron";
        case ESP_RST_EXT:       return "external";
        case ESP_RST_SW:        return s_prev_supervisor_crash ? "supervisor" : "software";
        case ESP_RST_PANIC:     return "panic";
        case ESP_RST_INT_WDT:   return "int_wdt";
        case ESP_RST_TASK_WDT:  return "task_wdt";
        case ESP_RST_WDT:       return "wdt";
        case ESP_RST_DEEPSLEEP: return "deepsleep";
        case ESP_RST_BROWNOUT:  return "brownout";
        case ESP_RST_SDIO:      return "sdio";
        case ESP_RST_USB:       return "usb";
        case ESP_RST_JTAG:      return "jtag";
        default:                return "unknown";
    }
}

/** FSD SUP-04/SD-05: abnormal = not a power-on, external pin, USB/JTAG or deliberate software restart. */
bool supervisor_last_reset_abnormal(void)
{
    switch (s_reset_reason) {
        case ESP_RST_PANIC: case ESP_RST_INT_WDT: case ESP_RST_TASK_WDT:
        case ESP_RST_WDT: case ESP_RST_BROWNOUT:
            return true;
        case ESP_RST_SW:
            return s_prev_supervisor_crash;
        default:
            return false;
    }
}

bool supervisor_is_safe_mode(void)
{
    return s_safe_mode;
}

void supervisor_log_boot_record(void)
{
    if (!supervisor_last_reset_abnormal()) return;
    char line[96];
    if (s_prev_supervisor_crash) {
        snprintf(line, sizeof(line), "reset_reason=%s task=%s bootloop=%lu",
                 supervisor_reset_reason_str(), s_prev_crash_task, (unsigned long)s_bootloop.count);
    } else {
        snprintf(line, sizeof(line), "reset_reason=%s bootloop=%lu",
                 supervisor_reset_reason_str(), (unsigned long)s_bootloop.count);
    }
    sd_logger_append_crash_log(line);
}

void supervisor_init(void)
{
    s_reset_reason = esp_reset_reason();

    // Kiểm tra chẩn đoán crash từ lần reset trước trong RTC Slow Memory (FSD §4.13.2)
    if (s_reset_reason != ESP_RST_POWERON && s_crash_dump.magic == 0xDEADBEEF) {
        s_prev_supervisor_crash = true;
        strncpy(s_prev_crash_task, s_crash_dump.task_name, sizeof(s_prev_crash_task) - 1);
        ESP_LOGW(TAG, "==================================================");
        ESP_LOGW(TAG, "[SUP] CRASH DUMP DETECTED FROM PREVIOUS RUN!");
        ESP_LOGW(TAG, "Failed Task Bit: %u (Task Name: '%s')",
                 s_crash_dump.failed_task_bit, s_crash_dump.task_name);
        ESP_LOGW(TAG, "Free Heap at stall: %lu bytes", (unsigned long)s_crash_dump.free_heap);
        ESP_LOGW(TAG, "Uptime before crash: %lu s", (unsigned long)s_crash_dump.uptime_s);
        ESP_LOGW(TAG, "Crash Timestamp: %lu (epoch)", (unsigned long)s_crash_dump.timestamp);
        ESP_LOGW(TAG, "==================================================");
    }
    s_crash_dump.magic = 0; // Reset cờ sau khi đã ghi nhận (cũng xoá rác RTC sau power-on)

    // FSD SUP-05: consecutive abnormal resets → safe mode
    if (s_reset_reason == ESP_RST_POWERON || s_bootloop.magic != BOOTLOOP_MAGIC) {
        s_bootloop.magic = BOOTLOOP_MAGIC;
        s_bootloop.count = 0;
    }
    if (supervisor_last_reset_abnormal()) {
        s_bootloop.count++;
    }
    s_safe_mode = (s_bootloop.count >= BOOTLOOP_SAFE_COUNT);

    // FSD SUP-04: always state why we booted
    printf("[BOOT] reset_reason=%s bootloop=%lu%s\n", supervisor_reset_reason_str(),
           (unsigned long)s_bootloop.count, s_safe_mode ? " SAFE_MODE" : "");
    ESP_LOGI(TAG, "[BOOT] reset_reason=%s bootloop=%lu", supervisor_reset_reason_str(), (unsigned long)s_bootloop.count);
    if (s_safe_mode) {
        ESP_LOGE(TAG, "[SUP] SAFE MODE: %lu abnormal resets in a row — rules/schedules will not be loaded",
                 (unsigned long)s_bootloop.count);
    }

    // Thiết lập active mask mặc định chuẩn Production (0x7F)
    s_active_mask = TASK_ACTIVE_MASK_PRODUCTION;
    uint64_t now = esp_timer_get_time() / 1000ULL;
    for (int i = 0; i < NUM_TRACKED_TASKS; i++) {
        s_last_heartbeats[i] = now;
    }

    xTaskCreatePinnedToCore(
        supervisor_task,
        "supervisor_task",
        3072,
        NULL,
        SUPERVISOR_TASK_PRIO,
        NULL,
        SUPERVISOR_TASK_CORE
    );

    ESP_LOGI(TAG, "Task supervisor initialized successfully (Active Mask: 0x%02X)", (unsigned int)s_active_mask);
}

void supervisor_factory_reset(const char *source)
{
    ESP_LOGW(TAG, "[FACTORY_RESET] requested by %s", source ? source : "?");
    display_show_banner("FACTORY", "RESET - rebooting");
    config_manager_factory_reset();
    vTaskDelay(pdMS_TO_TICKS(1500));
    esp_restart();
}
