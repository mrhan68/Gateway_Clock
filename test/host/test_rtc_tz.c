/**
 * @file test_rtc_tz.c
 * @brief FSD RTC-06 — timezone table, using the real firmware/main/rtc_tz.c.
 */
#include "test_harness.h"
#include "rtc_tz.h"

static void test_iana_names_map_to_posix(void)
{
    TEST_ASSERT(strcmp(rtc_tz_to_posix("Asia/Ho_Chi_Minh"), "ICT-7") == 0);
    TEST_ASSERT(strcmp(rtc_tz_to_posix("Asia/Tokyo"), "JST-9") == 0);
    TEST_ASSERT(strcmp(rtc_tz_to_posix("Europe/London"), "GMT0BST,M3.5.0/1,M10.5.0") == 0);
    TEST_ASSERT(strcmp(rtc_tz_to_posix("UTC"), "UTC0") == 0);
}

static void test_posix_strings_from_table_accepted(void)
{
    TEST_ASSERT(strcmp(rtc_tz_to_posix("ICT-7"), "ICT-7") == 0);
    TEST_ASSERT(strcmp(rtc_tz_to_posix("EST5EDT,M3.2.0,M11.1.0"), "EST5EDT,M3.2.0,M11.1.0") == 0);
}

static void test_unknown_or_empty_rejected(void)
{
    TEST_ASSERT(rtc_tz_to_posix("Asia/Seoul") == NULL);
    TEST_ASSERT(rtc_tz_to_posix("asia/tokyo") == NULL);   // exact match only
    TEST_ASSERT(rtc_tz_to_posix("ICT") == NULL);
    TEST_ASSERT(rtc_tz_to_posix("") == NULL);
    TEST_ASSERT(rtc_tz_to_posix(NULL) == NULL);
}

/* RTC-01: DS3231 holds UTC, independent of TZ */
static void test_ds3231_utc_roundtrip_any_tz(void)
{
    const time_t samples[] = { 1797163028, 1704067200 /* 2024-01-01 00:00:00Z */, 1709208000 /* 2024-02-29 12:00Z */,
                               4102444799 /* 2099-12-31 23:59:59Z */ };
    const char *zones[] = { "ICT-7", "JST-9", "EST5EDT,M3.2.0,M11.1.0", "UTC0" };
    for (int z = 0; z < 4; z++) {
        setenv("TZ", zones[z], 1);
        tzset();
        for (int i = 0; i < 4; i++) {
            uint8_t regs[7];
            time_t back = 0;
            bool utc = false;
            rtc_ds3231_encode(samples[i], regs);
            TEST_ASSERT(regs[5] & RTC_DS3231_UTC_FLAG);
            TEST_ASSERT(rtc_ds3231_decode(regs, &back, &utc));
            TEST_ASSERT(utc);
            TEST_ASSERT(back == samples[i]);
        }
    }
    setenv("TZ", "UTC0", 1);
    tzset();
}

static void test_ds3231_known_registers(void)
{
    uint8_t regs[7];
    rtc_ds3231_encode(1709208000, regs);          /* Thu 2024-02-29 12:00:00Z */
    TEST_ASSERT(regs[0] == 0x00 && regs[1] == 0x00 && regs[2] == 0x12);
    TEST_ASSERT(regs[3] == 5);                    /* Thursday → 4 + 1 */
    TEST_ASSERT(regs[4] == 0x29);
    TEST_ASSERT(regs[5] == (0x02 | RTC_DS3231_UTC_FLAG));
    TEST_ASSERT(regs[6] == 0x24);
}

static void test_ds3231_legacy_ict_migrates(void)
{
    /* fw <= 2.2.0 wrote ICT wall time 2026-12-13 19:22:40, flag clear = 12:22:40Z */
    const uint8_t legacy[7] = { 0x40, 0x22, 0x19, 0x01, 0x13, 0x12, 0x26 };
    time_t t = 0;
    bool utc = true;
    TEST_ASSERT(rtc_ds3231_decode(legacy, &t, &utc));
    TEST_ASSERT(!utc);
    uint8_t regs[7];
    rtc_ds3231_encode(t, regs);
    TEST_ASSERT(regs[2] == 0x12 && regs[1] == 0x22 && regs[0] == 0x40);   /* rewritten as 12:22:40 UTC */
}

static void test_ds3231_lost_time_rejected_rtc02(void)
{
    const uint8_t reset_state[7] = { 0x00, 0x00, 0x00, 0x01, 0x01, 0x01, 0x00 };  /* 2000-01-01 */
    const uint8_t garbage[7] = { 0x7F, 0x7F, 0x3F, 0x07, 0x3F, 0x1F, 0x99 };
    time_t t = 0;
    TEST_ASSERT(!rtc_ds3231_decode(reset_state, &t, NULL));
    TEST_ASSERT(!rtc_ds3231_decode(garbage, &t, NULL));
}

void run_rtc_tz_tests(void)
{
    RUN_TEST(test_iana_names_map_to_posix);
    RUN_TEST(test_posix_strings_from_table_accepted);
    RUN_TEST(test_unknown_or_empty_rejected);
    RUN_TEST(test_ds3231_utc_roundtrip_any_tz);
    RUN_TEST(test_ds3231_known_registers);
    RUN_TEST(test_ds3231_legacy_ict_migrates);
    RUN_TEST(test_ds3231_lost_time_rejected_rtc02);
}
