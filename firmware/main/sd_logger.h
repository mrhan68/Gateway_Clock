#ifndef SD_LOGGER_H
#define SD_LOGGER_H

#include <stdint.h>
#include <stdbool.h>
#include <stddef.h>
#include "esp_err.h"

#ifdef __cplusplus
extern "C" {
#endif

#define SDCARD_MOUNT_POINT       "/sdcard"
#define SD_PIN_CS                10
#define SD_PIN_MOSI              11
#define SD_PIN_CLK               12
#define SD_PIN_MISO              13

#define SD_SYNC_QUEUE_PATH       "/sdcard/data/sync_queue.bin"
#define SD_CRASH_LOG_PATH        "/sdcard/logs/crash.log"
#define SD_TELEMETRY_DIR         "/sdcard/data/telemetry"
#define SD_LOGS_DIR              "/sdcard/logs"

#include "sync_queue.h"   // record/header layout + queue logic (FSD §4.11.3, SD-02..04)

/**
 * @brief Khởi tạo giao tiếp MicroSD SPI2_HOST, mount FATFS và tạo sd_log_task (FSD §4.11)
 */
void sd_logger_init(void);

/**
 * @brief Kiểm tra xem thẻ MicroSD đã được mount thành công hay chưa
 */
bool sd_logger_is_mounted(void);

/**
 * @brief Tháo mount thẻ MicroSD (dùng cho chẩn đoán hoặc kiểm tra fallback)
 */
void sd_logger_unmount(void);

/**
 * @brief Lấy số lượng bản tin telemetry đang lưu tạm trong RAM Fallback Buffer (FSD §11.5.1)
 */
int sd_logger_get_ram_fallback_count(void);

/**
 * @brief Thử mount lại thẻ MicroSD (dùng cho CLI hoặc cắm lại thẻ)
 */
esp_err_t sd_logger_remount(void);

/**
 * @brief Đưa một điểm đo telemetry vào hàng đợi ghi bất đồng bộ (s_sd_log_queue)
 */
esp_err_t sd_logger_enqueue_telemetry(const char *device_id, float value, uint32_t timestamp);

/**
 * @brief Đưa một điểm đo telemetry đầy đủ (cả nhiệt độ và độ ẩm) vào hàng đợi ghi bất đồng bộ
 */
esp_err_t sd_logger_enqueue_env_telemetry(const char *device_id, float temp, float hum, bool has_hum, uint32_t timestamp);

/**
 * @brief Đưa một sự kiện vào hàng đợi ghi nhị phân Store-and-Forward
 */
esp_err_t sd_logger_enqueue_event(uint8_t record_type, const char *device_id, float value, uint32_t timestamp);

/**
 * @brief Ghi trực tiếp thông điệp chẩn đoán sự cố vào /sdcard/logs/crash.log
 */
void sd_logger_append_crash_log(const char *crash_text);

/**
 * @brief Kích hoạt tiến trình đồng bộ bù dữ liệu ngoại tuyến (Backfill) lên Cloud
 */
void sd_logger_trigger_backfill(void);

/**
 * @brief Đọc thống kê hàng đợi Store-and-Forward từ header sync_queue.bin
 */
bool sd_logger_get_sync_queue_stats(uint32_t *total_records, uint32_t *unacked_count);

/**
 * @brief Actual size in bytes of sync_queue.bin (stat under the SD lock).
 * Returns false when the card is not mounted or the file does not exist (*out_bytes = 0).
 */
bool sd_logger_get_queue_file_size(uint32_t *out_bytes);

/**
 * @brief CLI/diagnostic file access: take the SD mutex only if the card is mounted.
 * Returns false (mutex not held) when the card is not mounted. Keep the section short and
 * never print or block while holding it; release with sd_logger_card_unlock().
 */
bool sd_logger_card_lock(void);
void sd_logger_card_unlock(void);

#ifdef __cplusplus
}
#endif

#endif // SD_LOGGER_H
