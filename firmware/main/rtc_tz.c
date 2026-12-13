/**
 * @file rtc_tz.c
 * @brief FSD §4.2.3 timezone table (RTC-06). newlib does not understand IANA names, so an
 *        unknown name must be rejected instead of silently running as UTC.
 */
#include "rtc_tz.h"
#include <string.h>

typedef struct { const char *iana; const char *posix; } tz_entry_t;

static const tz_entry_t k_tz_table[] = {
    { "Asia/Ho_Chi_Minh",   "ICT-7" },
    { "Asia/Bangkok",       "ICT-7" },
    { "Asia/Hanoi",         "ICT-7" },
    { "Asia/Jakarta",       "WIB-7" },
    { "Asia/Singapore",     "SGT-8" },
    { "Asia/Kuala_Lumpur",  "SGT-8" },
    { "Asia/Tokyo",         "JST-9" },
    { "Europe/London",      "GMT0BST,M3.5.0/1,M10.5.0" },
    { "America/New_York",   "EST5EDT,M3.2.0,M11.1.0" },
    { "UTC",                "UTC0" },
};

const char *rtc_tz_to_posix(const char *tz)
{
    if (tz == NULL || tz[0] == '\0') return NULL;
    for (size_t i = 0; i < sizeof(k_tz_table) / sizeof(k_tz_table[0]); i++) {
        if (strcmp(tz, k_tz_table[i].iana) == 0 || strcmp(tz, k_tz_table[i].posix) == 0) {
            return k_tz_table[i].posix;
        }
    }
    return NULL;
}

/* ---- DS3231 register format (RTC-01): UTC, no dependence on TZ or newlib timegm ---- */

static uint8_t to_bcd(int v) { return (uint8_t)(((v / 10) << 4) | (v % 10)); }
static int from_bcd(uint8_t v) { return ((v >> 4) & 0x0F) * 10 + (v & 0x0F); }

/* days since 1970-01-01 for a proleptic Gregorian date (H. Hinnant's algorithm) */
static int64_t days_from_civil(int y, int m, int d)
{
    y -= m <= 2;
    const int64_t era = (y >= 0 ? y : y - 399) / 400;
    const int64_t yoe = y - era * 400;
    const int64_t doy = (153 * (m + (m > 2 ? -3 : 9)) + 2) / 5 + d - 1;
    const int64_t doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    return era * 146097 + doe - 719468;
}

static void civil_from_days(int64_t z, int *y, int *m, int *d)
{
    z += 719468;
    const int64_t era = (z >= 0 ? z : z - 146096) / 146097;
    const int64_t doe = z - era * 146097;
    const int64_t yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    const int64_t doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    const int64_t mp = (5 * doy + 2) / 153;
    *d = (int)(doy - (153 * mp + 2) / 5 + 1);
    *m = (int)(mp < 10 ? mp + 3 : mp - 9);
    *y = (int)(yoe + era * 400 + (*m <= 2));
}

void rtc_ds3231_encode(time_t epoch_utc, uint8_t regs[7])
{
    int64_t t = (int64_t)epoch_utc;
    int64_t days = t / 86400, secs = t % 86400;
    if (secs < 0) { secs += 86400; days--; }
    int y, m, d;
    civil_from_days(days, &y, &m, &d);
    int wday = (int)((days + 4) % 7);          /* 1970-01-01 was a Thursday */
    if (wday < 0) wday += 7;
    regs[0] = to_bcd((int)(secs % 60));
    regs[1] = to_bcd((int)((secs / 60) % 60));
    regs[2] = to_bcd((int)(secs / 3600));      /* 24 h mode */
    regs[3] = (uint8_t)(wday + 1);             /* 1..7 */
    regs[4] = to_bcd(d);
    regs[5] = (uint8_t)(to_bcd(m) | RTC_DS3231_UTC_FLAG);
    regs[6] = to_bcd(y % 100);
}

bool rtc_ds3231_decode(const uint8_t regs[7], time_t *epoch_out, bool *was_utc)
{
    int sec = from_bcd(regs[0] & 0x7F), min = from_bcd(regs[1] & 0x7F), hour = from_bcd(regs[2] & 0x3F);
    int mday = from_bcd(regs[4] & 0x3F), mon = from_bcd(regs[5] & 0x1F);
    int year = 2000 + from_bcd(regs[6]);
    bool utc = (regs[5] & RTC_DS3231_UTC_FLAG) != 0;
    if (was_utc) *was_utc = utc;
    if (year < 2024 || mon < 1 || mon > 12 || mday < 1 || mday > 31 || hour > 23 || min > 59 || sec > 59) {
        return false;
    }
    int64_t t = days_from_civil(year, mon, mday) * 86400 + hour * 3600 + min * 60 + sec;
    if (!utc) t -= RTC_DS3231_LEGACY_OFFSET_S;
    if (epoch_out) *epoch_out = (time_t)t;
    return true;
}
