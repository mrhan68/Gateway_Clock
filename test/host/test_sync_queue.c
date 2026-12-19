/**
 * @file test_sync_queue.c
 * @brief FSD SD-02/SD-03/SD-04 — the real firmware/main/sync_queue.c, compiled with a small
 *        cap (SYNC_QUEUE_MAX_RECORDS=5, see Makefile) so the ring and the cap are reachable.
 */
#include "test_harness.h"
#include "sync_queue.h"
#include <unistd.h>
#include <sys/stat.h>

static char s_path[256];

static FILE *fresh_file(void)
{
    const char *tmp = getenv("TMPDIR");
    if (!tmp || !*tmp) tmp = "/tmp";
    snprintf(s_path, sizeof(s_path), "%s/scg_sq_%d.bin", tmp, (int)getpid());
    unlink(s_path);
    FILE *f = fopen(s_path, "w+b");
    return f;
}

static long file_size(FILE *f)
{
    fflush(f);
    struct stat st;
    return fstat(fileno(f), &st) == 0 ? (long)st.st_size : -1;
}

static void push(FILE *f, sync_queue_header_t *h, int n)
{
    sync_queue_record_t r;
    memset(&r, 0, sizeof(r));
    r.timestamp = (uint32_t)n;
    r.record_type = SYNC_REC_TYPE_TELEMETRY;
    snprintf(r.device_id, sizeof(r.device_id), "s%d", n);
    snprintf(r.payload, sizeof(r.payload), "{\"n\":%d}", n);
    sync_queue_append(f, h, &r);
}

static void test_new_file_gets_header(void)
{
    FILE *f = fresh_file();
    sync_queue_header_t h;
    TEST_ASSERT(sync_queue_load_header(f, &h));
    TEST_ASSERT_EQUAL_INT(24, h.write_offset);
    TEST_ASSERT_EQUAL_INT(0, h.unacked_count);
    TEST_ASSERT_EQUAL_INT(24, file_size(f));
    fclose(f);
}

static void test_peek_does_not_advance_sd04(void)
{
    FILE *f = fresh_file();
    sync_queue_header_t h;
    sync_queue_load_header(f, &h);
    push(f, &h, 1); push(f, &h, 2); push(f, &h, 3);
    sync_queue_record_t out[2];
    uint32_t used = 0;
    TEST_ASSERT_EQUAL_INT(2, sync_queue_peek(f, &h, out, 2, &used));
    TEST_ASSERT_EQUAL_INT(2, used);
    TEST_ASSERT_EQUAL_INT(3, h.unacked_count);         // nothing removed before ACK
    // reload from disk: still 3
    sync_queue_header_t h2;
    sync_queue_load_header(f, &h2);
    TEST_ASSERT_EQUAL_INT(3, h2.unacked_count);
    TEST_ASSERT(strcmp(out[0].payload, "{\"n\":1}") == 0);
    fclose(f);
}

static void test_commit_advances_and_empty_keeps_size_sd03(void)
{
    FILE *f = fresh_file();
    sync_queue_header_t h;
    sync_queue_load_header(f, &h);
    push(f, &h, 1); push(f, &h, 2);
    TEST_ASSERT(file_size(f) == 24 + 2 * 172);
    TEST_ASSERT(sync_queue_commit(f, &h, 1));
    TEST_ASSERT_EQUAL_INT(1, h.unacked_count);
    sync_queue_record_t out[4];
    uint32_t used = 0;
    TEST_ASSERT_EQUAL_INT(1, sync_queue_peek(f, &h, out, 4, &used));
    TEST_ASSERT(strcmp(out[0].payload, "{\"n\":2}") == 0);
    TEST_ASSERT(sync_queue_commit(f, &h, used));
    TEST_ASSERT_EQUAL_INT(0, h.unacked_count);
    TEST_ASSERT_EQUAL_INT(24, h.read_offset);
    TEST_ASSERT_EQUAL_INT(24, h.write_offset);
    TEST_ASSERT_EQUAL_INT(24 + 2 * 172, file_size(f)); // file size unchanged after drain
    TEST_ASSERT_EQUAL_INT(2, h.total_records);          // lifetime counter kept
    fclose(f);
}

static void test_cap_drops_oldest_and_counts_sd02(void)
{
    FILE *f = fresh_file();
    sync_queue_header_t h;
    sync_queue_load_header(f, &h);
    sync_queue_take_dropped();
    for (int i = 1; i <= 7; i++) push(f, &h, i);        // cap is 5 in the host build
    TEST_ASSERT_EQUAL_INT(5, h.unacked_count);
    TEST_ASSERT_EQUAL_INT(2, sync_queue_take_dropped());
    TEST_ASSERT_EQUAL_INT(0, sync_queue_take_dropped());
    TEST_ASSERT(file_size(f) <= 24 + 5 * 172);          // bounded file
    sync_queue_record_t out[5];
    uint32_t used = 0;
    TEST_ASSERT_EQUAL_INT(5, sync_queue_peek(f, &h, out, 5, &used));
    TEST_ASSERT(strcmp(out[0].payload, "{\"n\":3}") == 0);   // oldest two gone
    TEST_ASSERT(strcmp(out[4].payload, "{\"n\":7}") == 0);   // order kept across wrap
    fclose(f);
}

static void test_corrupt_record_skipped_but_consumed(void)
{
    FILE *f = fresh_file();
    sync_queue_header_t h;
    sync_queue_load_header(f, &h);
    push(f, &h, 1); push(f, &h, 2);
    // flip a byte inside record 1's payload
    fseek(f, 24 + 40 + 2, SEEK_SET);
    fputc('X', f);
    fflush(f);
    sync_queue_record_t out[4];
    uint32_t used = 0;
    TEST_ASSERT_EQUAL_INT(1, sync_queue_peek(f, &h, out, 4, &used));
    TEST_ASSERT_EQUAL_INT(2, used);
    TEST_ASSERT(strcmp(out[0].payload, "{\"n\":2}") == 0);
    fclose(f);
}

static void test_corrupt_header_resets(void)
{
    FILE *f = fresh_file();
    sync_queue_header_t h;
    sync_queue_load_header(f, &h);
    push(f, &h, 1);
    fseek(f, 4, SEEK_SET);
    fputc(0x7F, f);   // write_offset garbage → CRC mismatch
    fflush(f);
    sync_queue_header_t h2;
    TEST_ASSERT(sync_queue_load_header(f, &h2));
    TEST_ASSERT_EQUAL_INT(0, h2.unacked_count);
    TEST_ASSERT_EQUAL_INT(24, h2.write_offset);
    TEST_ASSERT_EQUAL_INT(24 + 172, file_size(f));      // reset in place, never truncated
    fclose(f);
}

static void test_extend_step_bounded_and_idempotent(void)
{
    FILE *f = fresh_file();
    sync_queue_header_t h;
    sync_queue_load_header(f, &h);
    push(f, &h, 1);
    long before = file_size(f);
    TEST_ASSERT_EQUAL_INT(0, sync_queue_extend_step(f, 100));
    TEST_ASSERT_EQUAL_INT(before + 100, file_size(f));
    int guard = 0, r = 0;
    while ((r = sync_queue_extend_step(f, 100)) == 0 && guard++ < 100) {}
    TEST_ASSERT_EQUAL_INT(1, r);
    TEST_ASSERT_EQUAL_INT(SYNC_QUEUE_FILE_SIZE, file_size(f));
    TEST_ASSERT_EQUAL_INT(1, sync_queue_extend_step(f, 100));   // idempotent
    TEST_ASSERT_EQUAL_INT(SYNC_QUEUE_FILE_SIZE, file_size(f));
    fclose(f);
}

static void test_extend_step_errors(void)
{
    FILE *f = fresh_file();
    TEST_ASSERT_EQUAL_INT(-1, sync_queue_extend_step(NULL, 10));
    TEST_ASSERT_EQUAL_INT(-1, sync_queue_extend_step(f, 0));
    fclose(f);
    FILE *ro = fopen(s_path, "rb");          // write on a read-only stream fails
    TEST_ASSERT(ro != NULL);
    TEST_ASSERT_EQUAL_INT(-1, sync_queue_extend_step(ro, 10));
    fclose(ro);
}

static void test_migration_keeps_pending_and_size_stable(void)
{
    FILE *f = fresh_file();
    sync_queue_header_t h;
    sync_queue_load_header(f, &h);
    push(f, &h, 1); push(f, &h, 2); push(f, &h, 3);
    while (sync_queue_extend_step(f, 64) == 0) {}
    TEST_ASSERT_EQUAL_INT(SYNC_QUEUE_FILE_SIZE, file_size(f));
    sync_queue_header_t h2;
    TEST_ASSERT(sync_queue_load_header(f, &h2));      // load never changes the size
    TEST_ASSERT_EQUAL_INT(3, h2.unacked_count);
    TEST_ASSERT_EQUAL_INT(SYNC_QUEUE_FILE_SIZE, file_size(f));
    sync_queue_record_t out[5];
    uint32_t used = 0;
    TEST_ASSERT_EQUAL_INT(3, sync_queue_peek(f, &h2, out, 5, &used));
    TEST_ASSERT(strcmp(out[2].payload, "{\"n\":3}") == 0);
    push(f, &h2, 4);                                  // append / commit / drain keep the size
    TEST_ASSERT_EQUAL_INT(SYNC_QUEUE_FILE_SIZE, file_size(f));
    TEST_ASSERT(sync_queue_commit(f, &h2, 1));
    TEST_ASSERT_EQUAL_INT(SYNC_QUEUE_FILE_SIZE, file_size(f));
    TEST_ASSERT(sync_queue_commit(f, &h2, 3));
    TEST_ASSERT_EQUAL_INT(0, h2.unacked_count);
    TEST_ASSERT_EQUAL_INT(h2.read_offset, h2.write_offset);
    TEST_ASSERT_EQUAL_INT(SYNC_QUEUE_FILE_SIZE, file_size(f));
    // corrupt header on a full-size file: reset in place
    fseek(f, 4, SEEK_SET);
    fputc(0x7F, f);
    fflush(f);
    TEST_ASSERT(sync_queue_load_header(f, &h2));
    TEST_ASSERT_EQUAL_INT(0, h2.unacked_count);
    TEST_ASSERT_EQUAL_INT(SYNC_QUEUE_FILE_SIZE, file_size(f));
    fclose(f);
}

void run_sync_queue_tests(void)
{
    RUN_TEST(test_new_file_gets_header);
    RUN_TEST(test_peek_does_not_advance_sd04);
    RUN_TEST(test_commit_advances_and_empty_keeps_size_sd03);
    RUN_TEST(test_cap_drops_oldest_and_counts_sd02);
    RUN_TEST(test_corrupt_record_skipped_but_consumed);
    RUN_TEST(test_corrupt_header_resets);
    RUN_TEST(test_extend_step_bounded_and_idempotent);
    RUN_TEST(test_extend_step_errors);
    RUN_TEST(test_migration_keeps_pending_and_size_stable);
    unlink(s_path);
}
