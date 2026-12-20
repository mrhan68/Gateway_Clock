#include "mqtt_cmd_guard.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "cJSON.h"
#include "esp_log.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"

static const char *TAG = "MQTT_CMD_GUARD";

typedef struct {
    bool          used;
    bool          ack_ready;
    int64_t       seen_mono_ms;
    char          command_id[40];
    command_ack_t ack;
    bool          has_relay_state;
    int           relay_id;
    bool          relay_state;
} mqtt_cmd_slot_t;

static mqtt_cmd_slot_t s_ring[MQTT_CMD_GUARD_RING_SIZE];
static size_t s_write_idx = 0;
static bool s_anchor_set = false;
static uint32_t s_anchor_epoch = 0;
static int64_t s_anchor_mono_s = 0;
static SemaphoreHandle_t s_guard_mutex = NULL;

static void ensure_mutex(void)
{
    if (s_guard_mutex == NULL) {
        s_guard_mutex = xSemaphoreCreateMutex();
    }
}

static void lock_guard(void)
{
    ensure_mutex();
    if (s_guard_mutex != NULL) {
        xSemaphoreTake(s_guard_mutex, portMAX_DELAY);
    }
}

static void unlock_guard(void)
{
    if (s_guard_mutex != NULL) {
        xSemaphoreGive(s_guard_mutex);
    }
}

void mqtt_cmd_guard_init(void)
{
    ensure_mutex();
    mqtt_cmd_guard_reset();
}

void mqtt_cmd_guard_reset(void)
{
    lock_guard();
    memset(s_ring, 0, sizeof(s_ring));
    s_write_idx = 0;
    s_anchor_set = false;
    s_anchor_epoch = 0;
    s_anchor_mono_s = 0;
    unlock_guard();
}

static uint32_t clamp_ttl_s(double raw_ttl)
{
    if (raw_ttl < (double)MQTT_CMD_GUARD_MIN_TTL_S) {
        return MQTT_CMD_GUARD_MIN_TTL_S;
    }
    if (raw_ttl > (double)MQTT_CMD_GUARD_MAX_TTL_S) {
        return MQTT_CMD_GUARD_MAX_TTL_S;
    }
    return (uint32_t)raw_ttl;
}

static void copy_str(char *dst, size_t dst_sz, const char *src)
{
    if (dst == NULL || dst_sz == 0) return;
    if (src == NULL) {
        dst[0] = '\0';
        return;
    }
    strncpy(dst, src, dst_sz - 1);
    dst[dst_sz - 1] = '\0';
}

static void build_error_ack(const char *cmd_id,
                            const char *target_dev,
                            int error_code,
                            const char *msg,
                            uint32_t executed_at,
                            command_ack_t *ack_out)
{
    memset(ack_out, 0, sizeof(*ack_out));
    copy_str(ack_out->command_id, sizeof(ack_out->command_id), cmd_id);
    copy_str(ack_out->target_device_id, sizeof(ack_out->target_device_id), target_dev);
    ack_out->success = false;
    ack_out->error_code = error_code;
    copy_str(ack_out->message, sizeof(ack_out->message), msg);
    ack_out->executed_at = executed_at;
}

static int find_slot_locked(const char *command_id)
{
    for (size_t i = 0; i < MQTT_CMD_GUARD_RING_SIZE; i++) {
        if (s_ring[i].used && strcmp(s_ring[i].command_id, command_id) == 0) {
            return (int)i;
        }
    }
    return -1;
}

static void write_slot_locked(int existing_idx,
                              const char *command_id,
                              bool ack_ready,
                              int64_t mono_now_ms,
                              const command_ack_t *ack)
{
    size_t idx;
    if (existing_idx >= 0 && (size_t)existing_idx < MQTT_CMD_GUARD_RING_SIZE) {
        idx = (size_t)existing_idx;
    } else {
        idx = s_write_idx;
        s_write_idx = (s_write_idx + 1U) % MQTT_CMD_GUARD_RING_SIZE;
    }

    mqtt_cmd_slot_t *slot = &s_ring[idx];
    memset(slot, 0, sizeof(*slot));
    slot->used = true;
    slot->ack_ready = ack_ready;
    slot->seen_mono_ms = mono_now_ms;
    copy_str(slot->command_id, sizeof(slot->command_id), command_id);
    if (ack != NULL) {
        slot->ack = *ack;
    }
}

void mqtt_cmd_guard_evaluate(const char *topic_target_dev,
                             const char *payload_json,
                             bool is_retained,
                             bool rtc_valid,
                             uint32_t wall_now_s,
                             int64_t mono_now_ms,
                             mqtt_cmd_eval_result_t *out)
{
    if (out == NULL) return;
    memset(out, 0, sizeof(*out));

    device_command_req_t req;
    memset(&req, 0, sizeof(req));
    copy_str(req.target_device_id, sizeof(req.target_device_id), topic_target_dev);
    req.ttl_seconds = MQTT_CMD_GUARD_DEFAULT_TTL_S;

    bool valid_cmd = false;
    cJSON *json = (payload_json != NULL) ? cJSON_Parse(payload_json) : NULL;
    if (json != NULL && cJSON_IsObject(json)) {
        const cJSON *j_id = cJSON_GetObjectItem(json, "command_id");
        const cJSON *j_target = cJSON_GetObjectItem(json, "target_device_id");
        const cJSON *j_cmd = cJSON_GetObjectItem(json, "command");
        const cJSON *j_act = cJSON_GetObjectItem(json, "action");
        const cJSON *j_ttl = cJSON_GetObjectItem(json, "ttl_seconds");
        const cJSON *j_issued = cJSON_GetObjectItem(json, "issued_at");
        if (j_issued == NULL) {
            j_issued = cJSON_GetObjectItem(json, "timestamp");
        }

        if (j_id != NULL && cJSON_IsString(j_id) && j_id->valuestring[0] != '\0') {
            copy_str(req.command_id, sizeof(req.command_id), j_id->valuestring);
        }
        if (j_target != NULL && cJSON_IsString(j_target) && j_target->valuestring[0] != '\0') {
            copy_str(req.target_device_id, sizeof(req.target_device_id), j_target->valuestring);
        }
        if (j_cmd != NULL && cJSON_IsString(j_cmd) && j_cmd->valuestring[0] != '\0') {
            copy_str(req.action, sizeof(req.action), j_cmd->valuestring);
        } else if (j_act != NULL && cJSON_IsString(j_act) && j_act->valuestring[0] != '\0') {
            copy_str(req.action, sizeof(req.action), j_act->valuestring);
        }
        if (j_ttl != NULL && cJSON_IsNumber(j_ttl)) {
            req.ttl_seconds = clamp_ttl_s(j_ttl->valuedouble);
        }
        if (j_issued != NULL && cJSON_IsNumber(j_issued) &&
            j_issued->valuedouble >= (double)MQTT_CMD_GUARD_MIN_ISSUED_AT &&
            j_issued->valuedouble <= 4294967295.0) {
            req.timestamp = (uint32_t)j_issued->valuedouble;
        }

        valid_cmd = !is_retained &&
                    req.command_id[0] != '\0' &&
                    req.action[0] != '\0' &&
                    req.target_device_id[0] != '\0' &&
                    req.timestamp >= MQTT_CMD_GUARD_MIN_ISSUED_AT;
    }
    if (json != NULL) {
        cJSON_Delete(json);
    }

    if (!valid_cmd) {
        out->verdict = MQTT_CMD_VERDICT_REJECT_ACK;
        build_error_ack(req.command_id,
                        req.target_device_id,
                        MQTT_CMD_ERR_INVALID_CMD,
                        "INVALID_CMD",
                        rtc_valid ? wall_now_s : 0U,
                        &out->ack);
        return;
    }

    lock_guard();

    int slot_idx = find_slot_locked(req.command_id);
    if (slot_idx >= 0) {
        const mqtt_cmd_slot_t *slot = &s_ring[slot_idx];
        if (slot->ack_ready) {
            out->verdict = MQTT_CMD_VERDICT_REPLAY_ACK;
            out->ack = slot->ack;
            out->has_relay_state = slot->has_relay_state;
            out->relay_id = slot->relay_id;
            out->relay_state = slot->relay_state;
            unlock_guard();
            return;
        }
        if (mono_now_ms >= slot->seen_mono_ms &&
            (mono_now_ms - slot->seen_mono_ms) < MQTT_CMD_GUARD_INFLIGHT_WINDOW_MS) {
            out->verdict = MQTT_CMD_VERDICT_DROP_INFLIGHT;
            unlock_guard();
            return;
        }
    }

    int64_t effective_now = 0;
    bool expired = false;

    if (rtc_valid) {
        s_anchor_set = false;
        effective_now = (int64_t)wall_now_s;
        if (effective_now > (int64_t)req.timestamp + (int64_t)req.ttl_seconds ||
            (int64_t)req.timestamp > effective_now + (int64_t)MQTT_CMD_GUARD_MAX_FUTURE_S) {
            expired = true;
        }
    } else {
        int64_t mono_s = mono_now_ms / 1000LL;
        if (!s_anchor_set) {
            s_anchor_epoch = req.timestamp;
            s_anchor_mono_s = mono_s;
            s_anchor_set = true;
            effective_now = (int64_t)req.timestamp;
            ESP_LOGW(TAG, "[CMD] Untrusted clock: anchored relative TTL at epoch=%lu",
                     (unsigned long)s_anchor_epoch);
        } else {
            int64_t elapsed_s = mono_s - s_anchor_mono_s;
            if (elapsed_s < 0) {
                elapsed_s = 0;
            }
            effective_now = (int64_t)s_anchor_epoch + elapsed_s;
            if (effective_now > (int64_t)req.timestamp + (int64_t)req.ttl_seconds ||
                (int64_t)req.timestamp > effective_now + (int64_t)MQTT_CMD_GUARD_MAX_FUTURE_S) {
                expired = true;
            } else if ((int64_t)req.timestamp > effective_now) {
                // Only advance anchor forward within the bounded future window
                s_anchor_epoch = req.timestamp;
                s_anchor_mono_s = mono_s;
            }
        }
    }

    if (expired) {
        out->verdict = MQTT_CMD_VERDICT_REJECT_ACK;
        build_error_ack(req.command_id,
                        req.target_device_id,
                        MQTT_CMD_ERR_EXPIRED,
                        "EXPIRED",
                        (uint32_t)(effective_now > 0 ? effective_now : 0),
                        &out->ack);
        write_slot_locked(slot_idx, req.command_id, true, mono_now_ms, &out->ack);
        unlock_guard();
        return;
    }

    write_slot_locked(slot_idx, req.command_id, false, mono_now_ms, NULL);
    out->verdict = MQTT_CMD_VERDICT_DISPATCH;
    out->req = req;
    unlock_guard();
}

bool mqtt_cmd_guard_complete(const command_ack_t *ack,
                             bool has_relay_state,
                             int relay_id,
                             bool relay_state)
{
    if (ack == NULL || ack->command_id[0] == '\0') {
        return false;
    }
    if (strcmp(ack->command_id, "cmd-webui") == 0) {
        return false;
    }

    lock_guard();
    int idx = find_slot_locked(ack->command_id);
    if (idx >= 0) {
        s_ring[idx].ack = *ack;
        s_ring[idx].has_relay_state = has_relay_state;
        s_ring[idx].relay_id = relay_id;
        s_ring[idx].relay_state = relay_state;
        s_ring[idx].ack_ready = true;
        unlock_guard();
        return true;
    }
    unlock_guard();
    return false;
}

char *mqtt_cmd_guard_format_ack_json(const command_ack_t *ack,
                                     bool has_relay_state,
                                     int relay_id,
                                     bool relay_state)
{
    if (ack == NULL) return NULL;
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) return NULL;

    cJSON_AddStringToObject(root, "command_id", ack->command_id);
    if (has_relay_state && relay_id >= 1) {
        cJSON_AddNumberToObject(root, "relay_id", relay_id);
        cJSON_AddStringToObject(root, "state", relay_state ? "ON" : "OFF");
    }
    cJSON_AddBoolToObject(root, "success", ack->success);
    cJSON_AddNumberToObject(root, "error_code", ack->error_code);
    cJSON_AddStringToObject(root, "message", ack->message);
    cJSON_AddNumberToObject(root, "executed_at", (double)ack->executed_at);

    char *str = cJSON_PrintUnformatted(root);
    cJSON_Delete(root);
    return str;
}

bool mqtt_cmd_guard_has_id(const char *command_id, bool *ack_ready_out)
{
    if (command_id == NULL || command_id[0] == '\0') return false;
    lock_guard();
    int idx = find_slot_locked(command_id);
    bool found = (idx >= 0);
    if (found && ack_ready_out != NULL) {
        *ack_ready_out = s_ring[idx].ack_ready;
    }
    unlock_guard();
    return found;
}
