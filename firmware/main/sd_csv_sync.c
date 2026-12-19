#include "sd_csv_sync.h"

void sd_csv_sync_reset(sd_csv_sync_t *s)
{
    if (!s) return;
    s->pending_lines = 0;
    s->first_pending_ms = 0;
}

void sd_csv_sync_note_line(sd_csv_sync_t *s, int64_t now_ms)
{
    if (!s) return;
    if (s->pending_lines == 0) s->first_pending_ms = now_ms;
    if (s->pending_lines < UINT32_MAX) s->pending_lines++;
}

bool sd_csv_sync_due(const sd_csv_sync_t *s, int64_t now_ms)
{
    if (!s || s->pending_lines == 0) return false;
    if (s->pending_lines >= SD_CSV_SYNC_LINES) return true;
    if (now_ms < s->first_pending_ms) return false;
    return (now_ms - s->first_pending_ms) >= SD_CSV_SYNC_MS;
}
