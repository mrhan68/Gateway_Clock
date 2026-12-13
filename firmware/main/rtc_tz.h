/**
 * @file rtc_tz.h
 * @brief FSD §4.2.3 / RTC-06 — the only timezones the gateway accepts. Pure, host-testable.
 */
#ifndef RTC_TZ_H
#define RTC_TZ_H

#ifdef __cplusplus
extern "C" {
#endif

/**
 * @brief Maps an IANA name (or its POSIX string) from the FSD §4.2.3 table to a POSIX TZ string.
 * @return POSIX TZ string, or NULL when the value is not in the table (caller must reject it).
 */
const char *rtc_tz_to_posix(const char *tz);

#ifdef __cplusplus
}
#endif

#endif // RTC_TZ_H
