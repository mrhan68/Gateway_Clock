/**
 * @file rtc_tz.h
 * @brief FSD §4.2.3 / RTC-06 — the only timezones the gateway accepts. Pure, host-testable.
 */
#ifndef RTC_TZ_H
#define RTC_TZ_H

#include <stdbool.h>
#include <stdint.h>
#include <time.h>

#ifdef __cplusplus
extern "C" {
#endif

/**
 * @brief Maps an IANA name (or its POSIX string) from the FSD §4.2.3 table to a POSIX TZ string.
 * @return POSIX TZ string, or NULL when the value is not in the table (caller must reject it).
 */
const char *rtc_tz_to_posix(const char *tz);

/** Month-register bit 7 (DS3231 "century"): set by this firmware = registers hold UTC (RTC-01). */
#define RTC_DS3231_UTC_FLAG     0x80
/** Offset of the legacy format (fw ≤ 2.2.0 wrote local ICT-7 wall time, flag clear). */
#define RTC_DS3231_LEGACY_OFFSET_S  (7 * 3600)

/** RTC-01: epoch (UTC) → DS3231 registers 0x00..0x06 in UTC, flag set. Independent of TZ. */
void rtc_ds3231_encode(time_t epoch_utc, uint8_t regs[7]);

/**
 * RTC-01/RTC-02: DS3231 registers → epoch. Flag set → registers are UTC; flag clear → legacy
 * ICT-7 wall time (one-time migration). Independent of the current TZ.
 * @return false when the fields are invalid or the year is < 2024 (time lost → untrusted).
 */
bool rtc_ds3231_decode(const uint8_t regs[7], time_t *epoch_out, bool *was_utc);

#ifdef __cplusplus
}
#endif

#endif // RTC_TZ_H
