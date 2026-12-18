/**
 * @file test_sd_queue_guard.c
 * @brief GOAL-026/028 — firmware/main/sd_queue_guard.c: recreate-once decision and backup name.
 */
#include "test_harness.h"
#include "sd_queue_guard.h"
#include <errno.h>

#define QP "/sdcard/data/sync_queue.bin"

static void test_qg_first_failure_is_fault(void)
{
    sd_qg_reset();
    TEST_ASSERT(sd_qg_on_open_failure(ENOENT) == SD_QG_ACTION_FAULT);
    sd_qg_reset();
    TEST_ASSERT(sd_qg_on_open_failure(0) == SD_QG_ACTION_FAULT);
    /* remount alone, without a prior failure, must not make the first failure a RECREATE */
    sd_qg_reset();
    sd_qg_on_remount_ok();
    TEST_ASSERT(sd_qg_on_open_failure(EACCES) == SD_QG_ACTION_FAULT);
}

static void test_qg_card_fault_never_recreates(void)
{
    sd_qg_reset();
    TEST_ASSERT(sd_qg_on_open_failure(ENOENT) == SD_QG_ACTION_FAULT);
    sd_qg_on_remount_ok();
    TEST_ASSERT(sd_qg_on_open_failure(EIO) == SD_QG_ACTION_FAULT);
    TEST_ASSERT(sd_qg_on_open_failure(ENODEV) == SD_QG_ACTION_FAULT);
    TEST_ASSERT(sd_qg_on_open_failure(ETIMEDOUT) == SD_QG_ACTION_FAULT);
    /* state unchanged: still armed */
    TEST_ASSERT(sd_qg_on_open_failure(ENOENT) == SD_QG_ACTION_RECREATE);
    /* card fault alone never records a non-card episode */
    sd_qg_reset();
    TEST_ASSERT(sd_qg_on_open_failure(EIO) == SD_QG_ACTION_FAULT);
    sd_qg_on_remount_ok();
    TEST_ASSERT(sd_qg_on_open_failure(EIO) == SD_QG_ACTION_FAULT);
    TEST_ASSERT(sd_qg_on_open_failure(ENOENT) == SD_QG_ACTION_FAULT);
}

static void test_qg_recreate_once_then_fault(void)
{
    sd_qg_reset();
    TEST_ASSERT(sd_qg_on_open_failure(EINVAL) == SD_QG_ACTION_FAULT);
    sd_qg_on_remount_ok();
    TEST_ASSERT(sd_qg_on_open_failure(EINVAL) == SD_QG_ACTION_RECREATE);
    TEST_ASSERT(sd_qg_on_open_failure(EINVAL) == SD_QG_ACTION_FAULT);
    sd_qg_on_remount_ok();
    TEST_ASSERT(sd_qg_on_open_failure(EINVAL) == SD_QG_ACTION_FAULT);
    TEST_ASSERT(sd_qg_on_open_failure(0) == SD_QG_ACTION_FAULT);
}

static void test_qg_open_ok_clears_episode(void)
{
    sd_qg_reset();
    sd_qg_on_open_failure(ENOENT);
    sd_qg_on_remount_ok();
    TEST_ASSERT(sd_qg_on_open_failure(ENOENT) == SD_QG_ACTION_RECREATE);
    sd_qg_on_open_ok();
    /* new episode: first failure FAULT again, recreate allowed again */
    TEST_ASSERT(sd_qg_on_open_failure(ENOENT) == SD_QG_ACTION_FAULT);
    sd_qg_on_remount_ok();
    TEST_ASSERT(sd_qg_on_open_failure(ENOENT) == SD_QG_ACTION_RECREATE);
    /* open_ok also disarms */
    sd_qg_reset();
    sd_qg_on_open_failure(ENOENT);
    sd_qg_on_remount_ok();
    sd_qg_on_open_ok();
    TEST_ASSERT(sd_qg_on_open_failure(ENOENT) == SD_QG_ACTION_FAULT);
}

static void test_qg_remount_without_failure_no_effect(void)
{
    sd_qg_reset();
    sd_qg_on_remount_ok();
    sd_qg_on_remount_ok();
    TEST_ASSERT(sd_qg_on_open_failure(ENOENT) == SD_QG_ACTION_FAULT);
    /* failure then remount only arms; a second failure without remount stays FAULT */
    sd_qg_reset();
    sd_qg_on_open_failure(ENOENT);
    TEST_ASSERT(sd_qg_on_open_failure(ENOENT) == SD_QG_ACTION_FAULT);
    TEST_ASSERT(sd_qg_on_open_failure(ENOENT) == SD_QG_ACTION_FAULT);
}

static void test_qg_backup_name_format(void)
{
    char b[64];
    TEST_ASSERT(sd_qg_backup_name(b, sizeof(b), QP, 1));
    TEST_ASSERT(strcmp(b, "/sdcard/data/sync_queue.bin.1.bad") == 0);
    TEST_ASSERT(sd_qg_backup_name(b, sizeof(b), QP, 12));
    TEST_ASSERT(strcmp(b, "/sdcard/data/sync_queue.bin.12.bad") == 0);
    TEST_ASSERT(sd_qg_backup_name(b, sizeof(b), QP, 0));
    TEST_ASSERT(strcmp(b, "/sdcard/data/sync_queue.bin.0.bad") == 0);
}

static void test_qg_backup_name_limits(void)
{
    char b[64];
    const char *full = "/sdcard/data/sync_queue.bin.1.bad";
    size_t need = strlen(full) + 1;
    TEST_ASSERT(sd_qg_backup_name(b, need, QP, 1));
    TEST_ASSERT(strcmp(b, full) == 0);
    TEST_ASSERT_FALSE(sd_qg_backup_name(b, need - 1, QP, 1));
    TEST_ASSERT_FALSE(sd_qg_backup_name(b, 0, QP, 1));
    TEST_ASSERT_FALSE(sd_qg_backup_name(NULL, 64, QP, 1));
    TEST_ASSERT_FALSE(sd_qg_backup_name(b, sizeof(b), NULL, 1));
}

static void test_qg_backup_name_lowest_free(void)
{
    /* caller probes seq = 1,2,... and takes the first name that does not exist */
    char b[64];
    unsigned taken_max = 3, seq;
    for (seq = 1; seq <= 10; seq++) {
        TEST_ASSERT(sd_qg_backup_name(b, sizeof(b), QP, seq));
        if (seq > taken_max) break;
    }
    TEST_ASSERT(seq == 4);
    TEST_ASSERT(strcmp(b, "/sdcard/data/sync_queue.bin.4.bad") == 0);
}

void run_sd_queue_guard_tests(void)
{
    RUN_TEST(test_qg_first_failure_is_fault);
    RUN_TEST(test_qg_card_fault_never_recreates);
    RUN_TEST(test_qg_recreate_once_then_fault);
    RUN_TEST(test_qg_open_ok_clears_episode);
    RUN_TEST(test_qg_remount_without_failure_no_effect);
    RUN_TEST(test_qg_backup_name_format);
    RUN_TEST(test_qg_backup_name_limits);
    RUN_TEST(test_qg_backup_name_lowest_free);
}
