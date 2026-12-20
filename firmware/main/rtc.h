#ifndef APP_RTC_H
#define APP_RTC_H

#include <time.h>
#include <stdbool.h>
#include <stddef.h>
#include "esp_err.h"

#ifdef __cplusplus
extern "C" {
#endif

/**
 * @brief Khoi tao RTC va kiem tra DS3231 qua I2C (FSD §4.2)
 * Tranh xung dot voi rtc_init noi bo cua ESP-IDF.
 */
void app_rtc_init(void);

/**
 * @brief Lay thoi gian UNIX epoch hien tai (FSD §4.2.3)
 */
time_t app_rtc_get_time(void);

/**
 * @brief Dong bo gio tu server NTP va luu vao DS3231 neu co
 */
bool app_rtc_sync_from_ntp_and_save(void);

/**
 * @brief Thiet lap timezone cho he thong
 */
/** FSD RTC-06: accepts only zones of the §4.2.3 table; returns false (and keeps the old zone) otherwise. */
bool app_rtc_set_timezone(const char *tz_string);

/**
 * @brief Lay chuoi thoi gian da duoc format (YYYY-MM-DD HH:MM:SS)
 */
void app_rtc_get_formatted_time(char *buf, size_t max_len);

/**
 * @brief Thiết lập thời gian cho hệ thống và ghi vào phần cứng DS3231
 */
bool app_rtc_set_time(const struct tm *timeinfo);

/**
 * @brief Kiểm tra tính hợp lệ của thời gian hệ thống (FSD §4.2 / FR-RTC-01)
 * @return FSD RTC-03: true only after DS3231 restore (valid year), NTP sync, or a manual set
 */
bool rtc_is_valid(void);

/**
 * @brief Invalidate RTC clock (writes year 2000 & clears UTC flag on DS3231, sets untrusted, epoch=0).
 * Used by CLI `time invalidate` to test VD-05 lost-RTC / NTP-fallback behavior.
 */
void app_rtc_invalidate(void);


#ifdef __cplusplus
}
#endif

#endif // APP_RTC_H
