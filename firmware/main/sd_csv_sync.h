#ifndef SD_CSV_SYNC_H
#define SD_CSV_SYNC_H

/**
 * @file sd_csv_sync.h
 * @brief Pure policy: when the open telemetry CSV must be fflush+fsync'ed (SD-06).
 *
 * stdint/stdbool/stddef only. Caller serialises (single task, sd_log_task).
 * Time source on target: esp_timer_get_time()/1000 (monotonic ms).
 */

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define SD_CSV_SYNC_LINES 10    /* SD-06 */
#define SD_CSV_SYNC_MS    5000  /* SD-06 */

typedef struct {
    uint32_t pending_lines;
    int64_t  first_pending_ms;
} sd_csv_sync_t;

/** No unsynced line; call after a successful fflush+fsync or after closing the file. NULL: no-op. */
void sd_csv_sync_reset(sd_csv_sync_t *s);
/** One more unsynced line written; the first one after a reset records now_ms. NULL: no-op. */
void sd_csv_sync_note_line(sd_csv_sync_t *s, int64_t now_ms);
/** True iff pending >= SD_CSV_SYNC_LINES, or pending > 0 and now_ms - first_pending_ms >= SD_CSV_SYNC_MS.
 *  False for NULL or no pending line; a now_ms earlier than first_pending_ms is not due. */
bool sd_csv_sync_due(const sd_csv_sync_t *s, int64_t now_ms);

#ifdef __cplusplus
}
#endif

#endif /* SD_CSV_SYNC_H */
