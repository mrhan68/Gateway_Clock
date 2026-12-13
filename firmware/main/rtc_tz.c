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
