/**
 * @file test_sd_fallback.c
 * @brief SD-09 — the real firmware/main/sd_fallback.c: RAM ring, oldest-first drain, errno classifier.
 */
#include "test_harness.h"
#include "sd_fallback.h"
#include <errno.h>

static sd_log_item_t mk(uint32_t ts)
{
    sd_log_item_t it;
    memset(&it, 0, sizeof(it));
    it.timestamp = ts;
    it.value = (float)ts;
    snprintf(it.device_id, sizeof(it.device_id), "sim-%u", (unsigned)ts);
    it.valid = true;
    return it;
}

typedef struct {
    uint32_t seen[128];
    int calls;
    int fail_at;   /* 0-based call index that returns false, -1 = never */
} drain_ctx_t;

static bool rec_write(const sd_log_item_t *item, void *ctx)
{
    drain_ctx_t *c = (drain_ctx_t *)ctx;
    int idx = c->calls++;
    if (idx == c->fail_at) return false;
    c->seen[idx] = item->timestamp;
    return true;
}

static void test_fb_empty_and_null(void)
{
    sd_fallback_reset();
    TEST_ASSERT(sd_fallback_count() == 0);
    sd_fallback_push(NULL);
    TEST_ASSERT(sd_fallback_count() == 0);
    drain_ctx_t c = { .fail_at = -1 };
    TEST_ASSERT(sd_fallback_drain(rec_write, &c) == 0);
    TEST_ASSERT(c.calls == 0);
}

static void test_fb_push_and_drain_fifo(void)
{
    sd_fallback_reset();
    for (uint32_t i = 1; i <= 5; i++) { sd_log_item_t it = mk(i); sd_fallback_push(&it); }
    TEST_ASSERT(sd_fallback_count() == 5);
    drain_ctx_t c = { .fail_at = -1 };
    TEST_ASSERT(sd_fallback_drain(rec_write, &c) == 5);
    TEST_ASSERT(sd_fallback_count() == 0);
    for (int i = 0; i < 5; i++) TEST_ASSERT(c.seen[i] == (uint32_t)(i + 1));
}

static void test_fb_overflow_overwrites_oldest(void)
{
    sd_fallback_reset();
    for (uint32_t i = 1; i <= SD_RAM_FALLBACK_CAPACITY + 7; i++) { sd_log_item_t it = mk(i); sd_fallback_push(&it); }
    TEST_ASSERT(sd_fallback_count() == SD_RAM_FALLBACK_CAPACITY);
    drain_ctx_t c = { .fail_at = -1 };
    TEST_ASSERT(sd_fallback_drain(rec_write, &c) == SD_RAM_FALLBACK_CAPACITY);
    TEST_ASSERT(c.seen[0] == 8);
    TEST_ASSERT(c.seen[SD_RAM_FALLBACK_CAPACITY - 1] == SD_RAM_FALLBACK_CAPACITY + 7);
}

static void test_fb_exactly_capacity(void)
{
    sd_fallback_reset();
    for (uint32_t i = 1; i <= SD_RAM_FALLBACK_CAPACITY; i++) { sd_log_item_t it = mk(i); sd_fallback_push(&it); }
    TEST_ASSERT(sd_fallback_count() == 50);
    drain_ctx_t c = { .fail_at = -1 };
    TEST_ASSERT(sd_fallback_drain(rec_write, &c) == 50);
    TEST_ASSERT(c.seen[0] == 1);
}

static void test_fb_drain_stops_at_first_failure(void)
{
    sd_fallback_reset();
    for (uint32_t i = 1; i <= 6; i++) { sd_log_item_t it = mk(i); sd_fallback_push(&it); }
    drain_ctx_t c = { .fail_at = 3 };
    TEST_ASSERT(sd_fallback_drain(rec_write, &c) == 3);
    TEST_ASSERT(c.calls == 4);              /* stopped, did not try 5 and 6 */
    TEST_ASSERT(sd_fallback_count() == 3);  /* failed item + later ones kept */

    /* later push appends after the kept ones; order preserved */
    sd_log_item_t it = mk(7); sd_fallback_push(&it);
    drain_ctx_t c2 = { .fail_at = -1 };
    TEST_ASSERT(sd_fallback_drain(rec_write, &c2) == 4);
    TEST_ASSERT(c2.seen[0] == 4 && c2.seen[1] == 5 && c2.seen[2] == 6 && c2.seen[3] == 7);
    TEST_ASSERT(sd_fallback_count() == 0);
}

static void test_fb_drain_first_fails_keeps_all(void)
{
    sd_fallback_reset();
    for (uint32_t i = 1; i <= 4; i++) { sd_log_item_t it = mk(i); sd_fallback_push(&it); }
    drain_ctx_t c = { .fail_at = 0 };
    TEST_ASSERT(sd_fallback_drain(rec_write, &c) == 0);
    TEST_ASSERT(sd_fallback_count() == 4);
}

static void test_fb_drain_null_write(void)
{
    sd_fallback_reset();
    sd_log_item_t it = mk(1); sd_fallback_push(&it);
    TEST_ASSERT(sd_fallback_drain(NULL, NULL) == 0);
    TEST_ASSERT(sd_fallback_count() == 1);
}

static void test_fb_wraparound_after_partial_drain(void)
{
    sd_fallback_reset();
    for (uint32_t i = 1; i <= 50; i++) { sd_log_item_t it = mk(i); sd_fallback_push(&it); }
    drain_ctx_t c = { .fail_at = 10 };
    TEST_ASSERT(sd_fallback_drain(rec_write, &c) == 10);
    for (uint32_t i = 51; i <= 70; i++) { sd_log_item_t it = mk(i); sd_fallback_push(&it); }
    TEST_ASSERT(sd_fallback_count() == 50);
    drain_ctx_t c2 = { .fail_at = -1 };
    TEST_ASSERT(sd_fallback_drain(rec_write, &c2) == 50);
    TEST_ASSERT(c2.seen[0] == 21 && c2.seen[49] == 70);
}

static void test_fb_copies_item(void)
{
    sd_fallback_reset();
    sd_log_item_t it = mk(42);
    sd_fallback_push(&it);
    it.timestamp = 999;
    drain_ctx_t c = { .fail_at = -1 };
    sd_fallback_drain(rec_write, &c);
    TEST_ASSERT(c.seen[0] == 42);
}

static void test_fb_errno_classifier(void)
{
    TEST_ASSERT_TRUE(sd_fallback_is_card_fault(EIO));
    TEST_ASSERT_TRUE(sd_fallback_is_card_fault(ENODEV));
    TEST_ASSERT_FALSE(sd_fallback_is_card_fault(0));
    TEST_ASSERT_FALSE(sd_fallback_is_card_fault(ENOENT));
    TEST_ASSERT_FALSE(sd_fallback_is_card_fault(EINVAL));
    TEST_ASSERT_FALSE(sd_fallback_is_card_fault(EEXIST));
}

static void test_fb_drain_n_bounded(void)
{
    sd_fallback_reset();
    for (uint32_t i = 1; i <= 10; i++) { sd_log_item_t it = mk(i); sd_fallback_push(&it); }
    drain_ctx_t c = { .fail_at = -1 };
    TEST_ASSERT(sd_fallback_drain_n(rec_write, &c, 4) == 4);
    TEST_ASSERT(sd_fallback_count() == 6);
    TEST_ASSERT(sd_fallback_drain_n(rec_write, &c, 0) == 0);
    TEST_ASSERT(sd_fallback_drain_n(NULL, &c, 3) == 0);
    TEST_ASSERT(sd_fallback_count() == 6);
    TEST_ASSERT(sd_fallback_drain_n(rec_write, &c, 100) == 6);
    TEST_ASSERT(sd_fallback_count() == 0);
    for (int i = 0; i < 10; i++) TEST_ASSERT(c.seen[i] == (uint32_t)(i + 1));
}

static void test_fb_drain_n_failure_keeps_rest(void)
{
    sd_fallback_reset();
    for (uint32_t i = 1; i <= 8; i++) { sd_log_item_t it = mk(i); sd_fallback_push(&it); }
    drain_ctx_t c = { .fail_at = 2 };
    TEST_ASSERT(sd_fallback_drain_n(rec_write, &c, 5) == 2);
    TEST_ASSERT(sd_fallback_count() == 6);
    drain_ctx_t c2 = { .fail_at = -1 };
    TEST_ASSERT(sd_fallback_drain_n(rec_write, &c2, 1) == 1);
    TEST_ASSERT(c2.seen[0] == 3);   /* failed item retried first, order intact */
    /* pushes between slices stay behind the pending items */
    sd_log_item_t it = mk(9); sd_fallback_push(&it);
    drain_ctx_t c3 = { .fail_at = -1 };
    TEST_ASSERT(sd_fallback_drain_n(rec_write, &c3, 100) == 6);
    TEST_ASSERT(c3.seen[0] == 4 && c3.seen[4] == 8 && c3.seen[5] == 9);
}

void run_sd_fallback_tests(void)
{
    RUN_TEST(test_fb_empty_and_null);
    RUN_TEST(test_fb_push_and_drain_fifo);
    RUN_TEST(test_fb_overflow_overwrites_oldest);
    RUN_TEST(test_fb_exactly_capacity);
    RUN_TEST(test_fb_drain_stops_at_first_failure);
    RUN_TEST(test_fb_drain_first_fails_keeps_all);
    RUN_TEST(test_fb_drain_null_write);
    RUN_TEST(test_fb_wraparound_after_partial_drain);
    RUN_TEST(test_fb_copies_item);
    RUN_TEST(test_fb_errno_classifier);
    RUN_TEST(test_fb_drain_n_bounded);
    RUN_TEST(test_fb_drain_n_failure_keeps_rest);
}
