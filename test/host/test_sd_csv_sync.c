/**
 * @file test_sd_csv_sync.c
 * @brief GOAL-034 — firmware/main/sd_csv_sync.c: 10 lines or 5 s CSV sync policy.
 */
#include "test_harness.h"
#include "sd_csv_sync.h"

static void test_csv_sync_count_trigger(void)
{
    sd_csv_sync_t s;
    sd_csv_sync_reset(&s);
    TEST_ASSERT(!sd_csv_sync_due(&s, 0));
    for (int i = 1; i <= SD_CSV_SYNC_LINES; i++) {
        sd_csv_sync_note_line(&s, 1000);
        /* same instant: only the count can trigger */
        TEST_ASSERT(sd_csv_sync_due(&s, 1000) == (i >= SD_CSV_SYNC_LINES));
    }
    sd_csv_sync_note_line(&s, 1000);
    TEST_ASSERT(sd_csv_sync_due(&s, 1000));
}

static void test_csv_sync_time_trigger_from_first_line(void)
{
    sd_csv_sync_t s;
    sd_csv_sync_reset(&s);
    sd_csv_sync_note_line(&s, 10000);
    sd_csv_sync_note_line(&s, 14000);  /* later lines do not move the deadline */
    TEST_ASSERT(!sd_csv_sync_due(&s, 14999));
    TEST_ASSERT(sd_csv_sync_due(&s, 15000));
    TEST_ASSERT(sd_csv_sync_due(&s, 99999));
    TEST_ASSERT_EQUAL_INT(10000, (int)s.first_pending_ms);
    TEST_ASSERT_EQUAL_INT(2, (int)s.pending_lines);
}

static void test_csv_sync_reset_and_rearm(void)
{
    sd_csv_sync_t s;
    sd_csv_sync_reset(&s);
    sd_csv_sync_note_line(&s, 0);
    TEST_ASSERT(sd_csv_sync_due(&s, SD_CSV_SYNC_MS));
    sd_csv_sync_reset(&s);
    TEST_ASSERT_EQUAL_INT(0, (int)s.pending_lines);
    TEST_ASSERT(!sd_csv_sync_due(&s, 1000000));  /* nothing pending: never due */
    sd_csv_sync_note_line(&s, 20000);            /* new first line re-records the time */
    TEST_ASSERT_EQUAL_INT(20000, (int)s.first_pending_ms);
    TEST_ASSERT(!sd_csv_sync_due(&s, 24999));
    TEST_ASSERT(sd_csv_sync_due(&s, 25000));
}

static void test_csv_sync_boundaries(void)
{
    sd_csv_sync_t s;
    sd_csv_sync_reset(&s);
    for (int i = 0; i < SD_CSV_SYNC_LINES - 1; i++) sd_csv_sync_note_line(&s, 500);
    TEST_ASSERT(!sd_csv_sync_due(&s, 500));      /* 9 lines, 0 ms */
    TEST_ASSERT(!sd_csv_sync_due(&s, 500 + SD_CSV_SYNC_MS - 1));
    TEST_ASSERT(sd_csv_sync_due(&s, 500 + SD_CSV_SYNC_MS));
    sd_csv_sync_note_line(&s, 500);              /* 10th line */
    TEST_ASSERT(sd_csv_sync_due(&s, 500));
    TEST_ASSERT_EQUAL_INT(10, SD_CSV_SYNC_LINES);
    TEST_ASSERT_EQUAL_INT(5000, SD_CSV_SYNC_MS);
}

static void test_csv_sync_null_args(void)
{
    sd_csv_sync_reset(NULL);
    sd_csv_sync_note_line(NULL, 1);
    TEST_ASSERT(!sd_csv_sync_due(NULL, 1));
}

static void test_csv_sync_clock_backwards(void)
{
    sd_csv_sync_t s;
    sd_csv_sync_reset(&s);
    sd_csv_sync_note_line(&s, 100000);
    TEST_ASSERT(!sd_csv_sync_due(&s, 99999));
    TEST_ASSERT(!sd_csv_sync_due(&s, -1000000));
    TEST_ASSERT(!sd_csv_sync_due(&s, 0));
    TEST_ASSERT(sd_csv_sync_due(&s, 105000));    /* clock recovers */
    /* count trigger is independent of the clock */
    for (int i = 0; i < SD_CSV_SYNC_LINES; i++) sd_csv_sync_note_line(&s, 50);
    TEST_ASSERT(sd_csv_sync_due(&s, 0));
}

void run_sd_csv_sync_tests(void)
{
    RUN_TEST(test_csv_sync_count_trigger);
    RUN_TEST(test_csv_sync_time_trigger_from_first_line);
    RUN_TEST(test_csv_sync_reset_and_rearm);
    RUN_TEST(test_csv_sync_boundaries);
    RUN_TEST(test_csv_sync_null_args);
    RUN_TEST(test_csv_sync_clock_backwards);
}
