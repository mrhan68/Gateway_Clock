#ifndef SD_QUEUE_GUARD_H
#define SD_QUEUE_GUARD_H

/**
 * @file sd_queue_guard.h
 * @brief Pure decision logic: when a failing sync queue file is renamed to .bad and recreated.
 *
 * libc + sd_fallback.h only. Single-task use (sd_log_task); NOT thread-safe.
 */

#include <stdbool.h>
#include <stddef.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef enum { SD_QG_ACTION_FAULT = 0, SD_QG_ACTION_RECREATE = 1 } sd_qg_action_t;

/** Boot state: no failure seen, not armed, recreate allowed. */
void sd_qg_reset(void);
/** The queue was opened and its header loaded: clears the episode (same state as reset). */
void sd_qg_on_open_ok(void);
/** A (re)mount succeeded: arms recovery only if a non-card-fault queue failure was seen since the last successful open. */
void sd_qg_on_remount_ok(void);
/**
 * err = errno of the failed queue open/create/header load/append (0 if unknown).
 * Card-fault errno -> FAULT, state unchanged. Non-card errno: RECREATE iff armed and no RECREATE
 * was returned since the last successful open/reset (RECREATE disarms); otherwise FAULT and the
 * non-card failure is recorded so a later remount arms recovery.
 */
sd_qg_action_t sd_qg_on_open_failure(int err);
/** Writes "<queue_path>.<seq>.bad"; false if out/queue_path NULL, out_sz 0 or it does not fit. */
bool sd_qg_backup_name(char *out, size_t out_sz, const char *queue_path, unsigned seq);

#ifdef __cplusplus
}
#endif

#endif /* SD_QUEUE_GUARD_H */
