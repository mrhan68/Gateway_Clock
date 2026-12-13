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

void run_rtc_tz_tests(void)
{
    RUN_TEST(test_iana_names_map_to_posix);
    RUN_TEST(test_posix_strings_from_table_accepted);
    RUN_TEST(test_unknown_or_empty_rejected);
}
