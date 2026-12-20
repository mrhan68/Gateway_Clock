/**
 * @file mqtt_cmd_guard.h
 * @brief VD-26 — Pure C, host-testable MQTT command deduplication ring buffer & safe TTL guard.
 */
#ifndef MQTT_CMD_GUARD_H
#define MQTT_CMD_GUARD_H

#include <stdbool.h>
#include <stdint.h>
#include <stddef.h>
#include "event_bus.h"

#ifdef __cplusplus
extern "C" {
#endif

#define MQTT_CMD_GUARD_RING_SIZE           16U
#define MQTT_CMD_GUARD_INFLIGHT_WINDOW_MS  5000LL
#define MQTT_CMD_GUARD_MIN_ISSUED_AT       1704067200U /* 2024-01-01 00:00:00 UTC */
#define MQTT_CMD_GUARD_MAX_FUTURE_S        300U
#define MQTT_CMD_GUARD_DEFAULT_TTL_S       60U
#define MQTT_CMD_GUARD_MIN_TTL_S           1U
#define MQTT_CMD_GUARD_MAX_TTL_S           300U

#define MQTT_CMD_ERR_OK           0
#define MQTT_CMD_ERR_TIMEOUT      1
#define MQTT_CMD_ERR_INVALID_CMD  2
#define MQTT_CMD_ERR_EXPIRED      3

typedef enum {
    MQTT_CMD_VERDICT_DISPATCH = 0,  /* New valid command; slot marked IN_FLIGHT */
    MQTT_CMD_VERDICT_REPLAY_ACK,    /* Duplicate with ack_ready; replay stored ACK verbatim */
    MQTT_CMD_VERDICT_DROP_INFLIGHT, /* Duplicate while IN_FLIGHT < 5s; drop silently */
    MQTT_CMD_VERDICT_REJECT_ACK     /* Retained/invalid or expired/future-skew; publish error ACK */
} mqtt_cmd_verdict_t;

typedef struct {
    mqtt_cmd_verdict_t   verdict;
    device_command_req_t req;             /* Valid when verdict == DISPATCH */
    command_ack_t        ack;             /* Valid when verdict == REPLAY_ACK or REJECT_ACK */
    bool                 has_relay_state; /* True when ACK carries relay_id & state */
    int                  relay_id;
    bool                 relay_state;
} mqtt_cmd_eval_result_t;

/** Initialize command guard mutex and reset state. */
void mqtt_cmd_guard_init(void);

/** Reset ring buffer and untrusted-clock anchor (for host unit tests). */
void mqtt_cmd_guard_reset(void);

/**
 * @brief Parse, validate, deduplicate, and TTL-check an incoming MQTT command payload.
 */
void mqtt_cmd_guard_evaluate(const char *topic_target_dev,
                             const char *payload_json,
                             bool is_retained,
                             bool rtc_valid,
                             uint32_t wall_now_s,
                             int64_t mono_now_ms,
                             mqtt_cmd_eval_result_t *out);

/**
 * @brief Record execution ACK for an IN_FLIGHT command_id already in the ring.
 * Ignores internal sentinels (e.g. "cmd-webui") and unknown IDs so local actions never evict MQTT slots.
 * @return true if a matching ring slot was updated.
 */
bool mqtt_cmd_guard_complete(const command_ack_t *ack,
                             bool has_relay_state,
                             int relay_id,
                             bool relay_state);

/**
 * @brief Format a command ACK JSON string matching the gateway ACK schema.
 * Caller must free the returned string with cJSON_free().
 */
char *mqtt_cmd_guard_format_ack_json(const command_ack_t *ack,
                                     bool has_relay_state,
                                     int relay_id,
                                     bool relay_state);

/**
 * @brief Query whether a command_id currently occupies a slot in the ring (for tests/diagnostics).
 */
bool mqtt_cmd_guard_has_id(const char *command_id, bool *ack_ready_out);

#ifdef __cplusplus
}
#endif

#endif // MQTT_CMD_GUARD_H
