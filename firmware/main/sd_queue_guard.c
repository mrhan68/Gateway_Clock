#include "sd_queue_guard.h"
#include "sd_fallback.h"
#include <stdio.h>

static bool s_seen_noncard;
static bool s_armed;
static bool s_recreated;

void sd_qg_reset(void)
{
    s_seen_noncard = false;
    s_armed = false;
    s_recreated = false;
}

void sd_qg_on_open_ok(void)
{
    sd_qg_reset();
}

void sd_qg_on_remount_ok(void)
{
    if (s_seen_noncard) s_armed = true;
}

sd_qg_action_t sd_qg_on_open_failure(int err)
{
    if (sd_fallback_is_card_fault(err)) return SD_QG_ACTION_FAULT;
    if (s_armed && !s_recreated) {
        s_armed = false;
        s_recreated = true;
        return SD_QG_ACTION_RECREATE;
    }
    s_seen_noncard = true;
    return SD_QG_ACTION_FAULT;
}

bool sd_qg_backup_name(char *out, size_t out_sz, const char *queue_path, unsigned seq)
{
    if (!out || !queue_path || out_sz == 0) return false;
    int n = snprintf(out, out_sz, "%s.%u.bad", queue_path, seq);
    return n >= 0 && (size_t)n < out_sz;
}
