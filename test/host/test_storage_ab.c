/**
 * @file test_storage_ab.c
 * @brief FSD §4.3 ST-02/ST-03/ST-04 — A/B copies with CRC, using the real storage_ab.c.
 */
#include "test_harness.h"
#include "storage_ab.h"
#include <unistd.h>
#include <sys/stat.h>

static char s_dir[256];

static void fresh_dir(void)
{
    const char *tmp = getenv("TMPDIR");
    if (!tmp || !*tmp) tmp = "/tmp";
    snprintf(s_dir, sizeof(s_dir), "%s/scg_ab_%d", tmp, (int)getpid());
    char cmd[640];
    snprintf(cmd, sizeof(cmd), "rm -rf '%s' && mkdir -p '%s'", s_dir, s_dir);
    (void)system(cmd);
}

static void corrupt_byte(const char *name, char which, long offset)
{
    char p[320];
    snprintf(p, sizeof(p), "%s/%s.%c", s_dir, name, which);
    FILE *f = fopen(p, "r+b");
    if (!f) return;
    fseek(f, offset, SEEK_SET);
    int c = fgetc(f);
    fseek(f, offset, SEEK_SET);
    fputc(c ^ 0xFF, f);
    fclose(f);
}

static bool exists(const char *name, char which)
{
    char p[320];
    struct stat st;
    snprintf(p, sizeof(p), "%s/%s.%c", s_dir, name, which);
    return stat(p, &st) == 0;
}

static void test_crc32_matches_zlib_vector(void)
{
    // zlib crc32("123456789") = 0xCBF43926
    TEST_ASSERT(storage_ab_crc32("123456789", 9) == 0xCBF43926u);
}

static void test_no_copy_loads_null(void)
{
    fresh_dir();
    TEST_ASSERT(storage_ab_load(s_dir, "rules", NULL, NULL) == NULL);
}

static void test_save_then_load_roundtrip_and_seq(void)
{
    fresh_dir();
    TEST_ASSERT_EQUAL_INT(STORAGE_AB_WRITTEN, storage_ab_save(s_dir, "rules", "[1]", 3));
    TEST_ASSERT_EQUAL_INT(STORAGE_AB_WRITTEN, storage_ab_save(s_dir, "rules", "[1,2]", 5));
    size_t len = 0; uint32_t seq = 0;
    char *d = storage_ab_load(s_dir, "rules", &len, &seq);
    TEST_ASSERT(d != NULL);
    TEST_ASSERT(strcmp(d, "[1,2]") == 0);
    TEST_ASSERT_EQUAL_INT(5, len);
    TEST_ASSERT_EQUAL_INT(2, seq);
    TEST_ASSERT(exists("rules", 'a') && exists("rules", 'b'));
    free(d);
}

static void test_alternates_and_never_overwrites_newest(void)
{
    fresh_dir();
    storage_ab_save(s_dir, "s", "v1", 2);   // seq1 → a
    storage_ab_save(s_dir, "s", "v2", 2);   // seq2 → b
    storage_ab_save(s_dir, "s", "v3", 2);   // seq3 → a (older one)
    // corrupt a (newest, v3) → b (v2) must still be intact and returned
    corrupt_byte("s", 'a', 13);
    uint32_t seq = 0;
    char *d = storage_ab_load(s_dir, "s", NULL, &seq);
    TEST_ASSERT(d != NULL);
    TEST_ASSERT(strcmp(d, "v2") == 0);
    TEST_ASSERT_EQUAL_INT(2, seq);
    free(d);
}

static void test_unchanged_content_skips_write(void)
{
    fresh_dir();
    storage_ab_save(s_dir, "x", "same", 4);
    TEST_ASSERT_EQUAL_INT(STORAGE_AB_UNCHANGED, storage_ab_save(s_dir, "x", "same", 4));
    TEST_ASSERT(!exists("x", 'b'));   // second copy never created → no flash wear
}

static void test_corrupt_header_magic_rejected(void)
{
    fresh_dir();
    storage_ab_save(s_dir, "y", "only", 4);
    corrupt_byte("y", 'a', 0);
    TEST_ASSERT(storage_ab_load(s_dir, "y", NULL, NULL) == NULL);
}

static void test_write_after_corruption_targets_bad_copy(void)
{
    fresh_dir();
    storage_ab_save(s_dir, "z", "good", 4);     // a, seq1
    storage_ab_save(s_dir, "z", "good2", 5);    // b, seq2
    corrupt_byte("z", 'a', 12);                 // a now invalid
    TEST_ASSERT_EQUAL_INT(STORAGE_AB_WRITTEN, storage_ab_save(s_dir, "z", "next", 4));
    uint32_t seq = 0;
    char *d = storage_ab_load(s_dir, "z", NULL, &seq);
    TEST_ASSERT(d && strcmp(d, "next") == 0);
    TEST_ASSERT_EQUAL_INT(3, seq);
    free(d);
}

static void test_empty_payload_is_valid(void)
{
    fresh_dir();
    TEST_ASSERT_EQUAL_INT(STORAGE_AB_WRITTEN, storage_ab_save(s_dir, "e", "", 0));
    size_t len = 99;
    char *d = storage_ab_load(s_dir, "e", &len, NULL);
    TEST_ASSERT(d != NULL);
    TEST_ASSERT_EQUAL_INT(0, len);
    free(d);
}

static void test_remove_deletes_both(void)
{
    fresh_dir();
    storage_ab_save(s_dir, "r", "1", 1);
    storage_ab_save(s_dir, "r", "2", 1);
    storage_ab_remove(s_dir, "r");
    TEST_ASSERT(!exists("r", 'a') && !exists("r", 'b'));
}

void run_storage_ab_tests(void)
{
    RUN_TEST(test_crc32_matches_zlib_vector);
    RUN_TEST(test_no_copy_loads_null);
    RUN_TEST(test_save_then_load_roundtrip_and_seq);
    RUN_TEST(test_alternates_and_never_overwrites_newest);
    RUN_TEST(test_unchanged_content_skips_write);
    RUN_TEST(test_corrupt_header_magic_rejected);
    RUN_TEST(test_write_after_corruption_targets_bad_copy);
    RUN_TEST(test_empty_payload_is_valid);
    RUN_TEST(test_remove_deletes_both);
    char cmd[320];
    snprintf(cmd, sizeof(cmd), "rm -rf %s", s_dir);
    (void)system(cmd);
}
