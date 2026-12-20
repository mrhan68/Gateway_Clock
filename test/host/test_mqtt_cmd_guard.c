/**
 * @file test_mqtt_cmd_guard.c
 * @brief VD-26 — Host unit tests for firmware/main/mqtt_cmd_guard.c (7 test cases).
 */
#include "test_harness.h"
#include "mqtt_cmd_guard.h"
#include "cJSON.h"

static void make_ack(command_ack_t *ack,
                     const char *cmd_id,
                     const char *target,
                     bool success,
                     int err_code,
                     const char *msg,
                     uint32_t exec_at)
{
    memset(ack, 0, sizeof(*ack));
    strncpy(ack->command_id, cmd_id, sizeof(ack->command_id) - 1);
    strncpy(ack->target_device_id, target, sizeof(ack->target_device_id) - 1);
    ack->success = success;
    ack->error_code = err_code;
    strncpy(ack->message, msg, sizeof(ack->message) - 1);
    ack->executed_at = exec_at;
}

/* Case 1: Valid command passes through and completes cleanly */
static void test_valid_command_dispatch(void)
{
    mqtt_cmd_guard_init();

    const char *json = "{\"command_id\":\"cmd-101\",\"command\":\"ON\",\"issued_at\":1750000000,\"ttl_seconds\":60}";
    mqtt_cmd_eval_result_t res;
    mqtt_cmd_guard_evaluate("relay_1", json, false, true, 1750000005U, 1000LL, &res);

    TEST_ASSERT_EQUAL_INT(MQTT_CMD_VERDICT_DISPATCH, res.verdict);
    TEST_ASSERT(strcmp(res.req.command_id, "cmd-101") == 0);
    TEST_ASSERT(strcmp(res.req.target_device_id, "relay_1") == 0);
    TEST_ASSERT(strcmp(res.req.action, "ON") == 0);
    TEST_ASSERT_EQUAL_INT(60, res.req.ttl_seconds);
    TEST_ASSERT(res.req.timestamp == 1750000000U);

    bool ack_ready = true;
    TEST_ASSERT_TRUE(mqtt_cmd_guard_has_id("cmd-101", &ack_ready));
    TEST_ASSERT_FALSE(ack_ready);

    command_ack_t ack;
    make_ack(&ack, "cmd-101", "relay_1", true, MQTT_CMD_ERR_OK, "Relay turned ON successfully", 12);
    TEST_ASSERT_TRUE(mqtt_cmd_guard_complete(&ack, true, 1, true));
    TEST_ASSERT_TRUE(mqtt_cmd_guard_has_id("cmd-101", &ack_ready));
    TEST_ASSERT_TRUE(ack_ready);
}

/* Case 2: Duplicate 2..16 times executes once & replays exact original ACK; "cmd-webui" ignored */
static void test_duplicate_replays_exact_ack_and_ignores_cmd_webui(void)
{
    mqtt_cmd_guard_init();
    mqtt_cmd_eval_result_t res;

    /* Command 1 turns relay_1 ON */
    const char *j1 = "{\"command_id\":\"cmd-dup-1\",\"command\":\"ON\",\"issued_at\":1750000000}";
    mqtt_cmd_guard_evaluate("relay_1", j1, false, true, 1750000001U, 1000LL, &res);
    TEST_ASSERT_EQUAL_INT(MQTT_CMD_VERDICT_DISPATCH, res.verdict);
    command_ack_t ack1;
    make_ack(&ack1, "cmd-dup-1", "relay_1", true, 0, "Relay turned ON successfully", 10);
    TEST_ASSERT_TRUE(mqtt_cmd_guard_complete(&ack1, true, 1, true));

    /* Local WebUI sentinel & unknown rule IDs must not enter or affect the ring */
    command_ack_t webui_ack;
    make_ack(&webui_ack, "cmd-webui", "relay_1", true, 0, "Relay turned OFF successfully", 11);
    TEST_ASSERT_FALSE(mqtt_cmd_guard_complete(&webui_ack, true, 1, false));
    TEST_ASSERT_FALSE(mqtt_cmd_guard_has_id("cmd-webui", NULL));

    /* Command 2 turns relay_1 OFF later */
    const char *j2 = "{\"command_id\":\"cmd-dup-2\",\"command\":\"OFF\",\"issued_at\":1750000010}";
    mqtt_cmd_guard_evaluate("relay_1", j2, false, true, 1750000011U, 11000LL, &res);
    TEST_ASSERT_EQUAL_INT(MQTT_CMD_VERDICT_DISPATCH, res.verdict);
    command_ack_t ack2;
    make_ack(&ack2, "cmd-dup-2", "relay_1", true, 0, "Relay turned OFF successfully", 20);
    TEST_ASSERT_TRUE(mqtt_cmd_guard_complete(&ack2, true, 1, false));

    /* Replaying cmd-dup-1 up to 16 times must replay original state=ON and never re-dispatch */
    for (int i = 2; i <= 16; i++) {
        mqtt_cmd_guard_evaluate("relay_1", j1, false, true, 1750000020U + (uint32_t)i, 20000LL + i * 100LL, &res);
        TEST_ASSERT_EQUAL_INT(MQTT_CMD_VERDICT_REPLAY_ACK, res.verdict);
        TEST_ASSERT_TRUE(res.has_relay_state);
        TEST_ASSERT_EQUAL_INT(1, res.relay_id);
        TEST_ASSERT_TRUE(res.relay_state);
        TEST_ASSERT(strcmp(res.ack.command_id, "cmd-dup-1") == 0);
        TEST_ASSERT(res.ack.executed_at == 10U);

        char *ack_json = mqtt_cmd_guard_format_ack_json(&res.ack, res.has_relay_state, res.relay_id, res.relay_state);
        TEST_ASSERT(ack_json != NULL);
        TEST_ASSERT(strstr(ack_json, "\"state\":\"ON\"") != NULL);
        TEST_ASSERT(strstr(ack_json, "\"command_id\":\"cmd-dup-1\"") != NULL);
        cJSON_free(ack_json);
    }
}

/* Case 3: 17th unique command evicts 1st slot (FIFO) */
static void test_ring_fifo_eviction_17th_pushes_1st(void)
{
    mqtt_cmd_guard_init();
    char payload[160];
    char cid[32];
    mqtt_cmd_eval_result_t res;

    for (int i = 1; i <= 16; i++) {
        snprintf(cid, sizeof(cid), "cmd-fifo-%02d", i);
        snprintf(payload, sizeof(payload),
                 "{\"command_id\":\"%s\",\"command\":\"ON\",\"issued_at\":%u}",
                 cid, 1750000000U + (uint32_t)i);
        mqtt_cmd_guard_evaluate("relay_1", payload, false, true, 1750000020U, 1000LL + i * 100LL, &res);
        TEST_ASSERT_EQUAL_INT(MQTT_CMD_VERDICT_DISPATCH, res.verdict);

        command_ack_t ack;
        make_ack(&ack, cid, "relay_1", true, 0, "OK", 100U + (uint32_t)i);
        TEST_ASSERT_TRUE(mqtt_cmd_guard_complete(&ack, true, 1, true));
    }

    TEST_ASSERT_TRUE(mqtt_cmd_guard_has_id("cmd-fifo-01", NULL));
    TEST_ASSERT_TRUE(mqtt_cmd_guard_has_id("cmd-fifo-16", NULL));

    /* 17th command pushes out cmd-fifo-01 */
    snprintf(payload, sizeof(payload),
             "{\"command_id\":\"cmd-fifo-17\",\"command\":\"OFF\",\"issued_at\":1750000017}");
    mqtt_cmd_guard_evaluate("relay_1", payload, false, true, 1750000020U, 3000LL, &res);
    TEST_ASSERT_EQUAL_INT(MQTT_CMD_VERDICT_DISPATCH, res.verdict);

    TEST_ASSERT_FALSE(mqtt_cmd_guard_has_id("cmd-fifo-01", NULL));
    TEST_ASSERT_TRUE(mqtt_cmd_guard_has_id("cmd-fifo-02", NULL));
    TEST_ASSERT_TRUE(mqtt_cmd_guard_has_id("cmd-fifo-17", NULL));
}

/* Case 4: Duplicate while IN_FLIGHT (< 5s) is dropped without dispatching */
static void test_inflight_duplicate_dropped_under_5s(void)
{
    mqtt_cmd_guard_init();
    const char *json = "{\"command_id\":\"cmd-race-1\",\"command\":\"TOGGLE\",\"issued_at\":1750000000}";
    mqtt_cmd_eval_result_t res;

    mqtt_cmd_guard_evaluate("relay_4", json, false, true, 1750000001U, 10000LL, &res);
    TEST_ASSERT_EQUAL_INT(MQTT_CMD_VERDICT_DISPATCH, res.verdict);

    mqtt_cmd_guard_evaluate("relay_4", json, false, true, 1750000003U, 12000LL, &res);
    TEST_ASSERT_EQUAL_INT(MQTT_CMD_VERDICT_DROP_INFLIGHT, res.verdict);

    mqtt_cmd_guard_evaluate("relay_4", json, false, true, 1750000005U, 14999LL, &res);
    TEST_ASSERT_EQUAL_INT(MQTT_CMD_VERDICT_DROP_INFLIGHT, res.verdict);

    /* Once original completes, replay returns stored ACK */
    command_ack_t ack;
    make_ack(&ack, "cmd-race-1", "relay_4", true, 0, "OK", 15);
    TEST_ASSERT_TRUE(mqtt_cmd_guard_complete(&ack, true, 4, true));

    mqtt_cmd_guard_evaluate("relay_4", json, false, true, 1750000006U, 15000LL, &res);
    TEST_ASSERT_EQUAL_INT(MQTT_CMD_VERDICT_REPLAY_ACK, res.verdict);
    TEST_ASSERT_EQUAL_INT(4, res.relay_id);
    TEST_ASSERT_TRUE(res.relay_state);

    /* Stale IN_FLIGHT (>= 5s without completion) is no longer blocked as < 5s */
    const char *json2 = "{\"command_id\":\"cmd-race-stale\",\"command\":\"ON\",\"issued_at\":1750000000,\"ttl_seconds\":60}";
    mqtt_cmd_guard_evaluate("relay_4", json2, false, true, 1750000001U, 20000LL, &res);
    TEST_ASSERT_EQUAL_INT(MQTT_CMD_VERDICT_DISPATCH, res.verdict);
    mqtt_cmd_guard_evaluate("relay_4", json2, false, true, 1750000007U, 26000LL, &res);
    TEST_ASSERT_EQUAL_INT(MQTT_CMD_VERDICT_DISPATCH, res.verdict);
}

/* Case 5: TTL expiry, future skew (> 300s), and TTL clamping when rtc_is_valid() */
static void test_ttl_expiry_and_future_skew_trusted_clock(void)
{
    mqtt_cmd_guard_init();
    mqtt_cmd_eval_result_t res;

    /* Expired: issued_at + 30 < wall_now */
    const char *j_exp = "{\"command_id\":\"cmd-exp-1\",\"command\":\"ON\",\"issued_at\":1750000000,\"ttl_seconds\":30}";
    mqtt_cmd_guard_evaluate("relay_1", j_exp, false, true, 1750000031U, 1000LL, &res);
    TEST_ASSERT_EQUAL_INT(MQTT_CMD_VERDICT_REJECT_ACK, res.verdict);
    TEST_ASSERT_FALSE(res.ack.success);
    TEST_ASSERT_EQUAL_INT(MQTT_CMD_ERR_EXPIRED, res.ack.error_code);
    TEST_ASSERT(strcmp(res.ack.message, "EXPIRED") == 0);

    /* Stored EXPIRED ACK replays when the same command_id arrives again */
    mqtt_cmd_guard_evaluate("relay_1", j_exp, false, true, 1750000032U, 2000LL, &res);
    TEST_ASSERT_EQUAL_INT(MQTT_CMD_VERDICT_REPLAY_ACK, res.verdict);
    TEST_ASSERT_EQUAL_INT(MQTT_CMD_ERR_EXPIRED, res.ack.error_code);

    /* Future skew > 300s rejected */
    const char *j_fut = "{\"command_id\":\"cmd-fut-1\",\"command\":\"ON\",\"issued_at\":1750000301}";
    mqtt_cmd_guard_evaluate("relay_1", j_fut, false, true, 1750000000U, 3000LL, &res);
    TEST_ASSERT_EQUAL_INT(MQTT_CMD_VERDICT_REJECT_ACK, res.verdict);
    TEST_ASSERT_EQUAL_INT(MQTT_CMD_ERR_EXPIRED, res.ack.error_code);

    /* Boundary +300s accepted, and ttl clamped to [1..300] */
    const char *j_ok_max = "{\"command_id\":\"cmd-ok-max\",\"command\":\"ON\",\"issued_at\":1750000300,\"ttl_seconds\":999}";
    mqtt_cmd_guard_evaluate("relay_1", j_ok_max, false, true, 1750000000U, 4000LL, &res);
    TEST_ASSERT_EQUAL_INT(MQTT_CMD_VERDICT_DISPATCH, res.verdict);
    TEST_ASSERT_EQUAL_INT(300, res.req.ttl_seconds);

    const char *j_ok_min = "{\"command_id\":\"cmd-ok-min\",\"command\":\"ON\",\"issued_at\":1750000000,\"ttl_seconds\":0}";
    mqtt_cmd_guard_evaluate("relay_1", j_ok_min, false, true, 1750000001U, 5000LL, &res);
    TEST_ASSERT_EQUAL_INT(MQTT_CMD_VERDICT_DISPATCH, res.verdict);
    TEST_ASSERT_EQUAL_INT(1, res.req.ttl_seconds);
}

/* Case 6: Monotonic anchor TTL when !rtc_is_valid() + anti-future-poisoning (> 300s) */
static void test_untrusted_clock_monotonic_anchor_and_anti_poison(void)
{
    mqtt_cmd_guard_init();
    mqtt_cmd_eval_result_t res;

    /* First valid command sets anchor (1750000000, mono=10s) */
    const char *j1 = "{\"command_id\":\"cmd-anc-1\",\"command\":\"ON\",\"issued_at\":1750000000,\"ttl_seconds\":60}";
    mqtt_cmd_guard_evaluate("relay_1", j1, false, false, 0U, 10000LL, &res);
    TEST_ASSERT_EQUAL_INT(MQTT_CMD_VERDICT_DISPATCH, res.verdict);

    /* Attacker sends far-future packet (+1000s > +300s): rejected, MUST NOT poison anchor */
    const char *j_poison = "{\"command_id\":\"cmd-anc-poison\",\"command\":\"OFF\",\"issued_at\":1750001000,\"ttl_seconds\":60}";
    mqtt_cmd_guard_evaluate("relay_1", j_poison, false, false, 0U, 11000LL, &res);
    TEST_ASSERT_EQUAL_INT(MQTT_CMD_VERDICT_REJECT_ACK, res.verdict);
    TEST_ASSERT_EQUAL_INT(MQTT_CMD_ERR_EXPIRED, res.ack.error_code);

    /* Legitimate command at +2s still passes because anchor was NOT poisoned */
    const char *j2 = "{\"command_id\":\"cmd-anc-2\",\"command\":\"OFF\",\"issued_at\":1750000002,\"ttl_seconds\":60}";
    mqtt_cmd_guard_evaluate("relay_1", j2, false, false, 0U, 12000LL, &res);
    TEST_ASSERT_EQUAL_INT(MQTT_CMD_VERDICT_DISPATCH, res.verdict);

    /* Advance monotonic clock by 70s -> est_now = 1750000072; old command issued at 1750000005 (ttl=60) expires */
    const char *j_old = "{\"command_id\":\"cmd-anc-old\",\"command\":\"ON\",\"issued_at\":1750000005,\"ttl_seconds\":60}";
    mqtt_cmd_guard_evaluate("relay_1", j_old, false, false, 0U, 82000LL, &res);
    TEST_ASSERT_EQUAL_INT(MQTT_CMD_VERDICT_REJECT_ACK, res.verdict);
    TEST_ASSERT_EQUAL_INT(MQTT_CMD_ERR_EXPIRED, res.ack.error_code);

    /* Valid command within +300s advances anchor forward smoothly */
    const char *j_fwd = "{\"command_id\":\"cmd-anc-fwd\",\"command\":\"ON\",\"issued_at\":1750000200,\"ttl_seconds\":60}";
    mqtt_cmd_guard_evaluate("relay_1", j_fwd, false, false, 0U, 83000LL, &res);
    TEST_ASSERT_EQUAL_INT(MQTT_CMD_VERDICT_DISPATCH, res.verdict);
}

/* Case 7: Reject missing issued_at, missing command_id, non-JSON, or retained messages */
static void test_reject_missing_fields_and_retained(void)
{
    mqtt_cmd_guard_init();
    mqtt_cmd_eval_result_t res;

    /* Missing issued_at / timestamp */
    mqtt_cmd_guard_evaluate("relay_1",
                            "{\"command_id\":\"cmd-no-ts\",\"command\":\"ON\"}",
                            false, true, 1750000000U, 1000LL, &res);
    TEST_ASSERT_EQUAL_INT(MQTT_CMD_VERDICT_REJECT_ACK, res.verdict);
    TEST_ASSERT_EQUAL_INT(MQTT_CMD_ERR_INVALID_CMD, res.ack.error_code);
    TEST_ASSERT(strcmp(res.ack.message, "INVALID_CMD") == 0);
    TEST_ASSERT_FALSE(mqtt_cmd_guard_has_id("cmd-no-ts", NULL));

    /* issued_at before 2024-01-01 (< 1704067200) */
    mqtt_cmd_guard_evaluate("relay_1",
                            "{\"command_id\":\"cmd-old-ts\",\"command\":\"ON\",\"issued_at\":1704067199}",
                            false, true, 1750000000U, 2000LL, &res);
    TEST_ASSERT_EQUAL_INT(MQTT_CMD_VERDICT_REJECT_ACK, res.verdict);
    TEST_ASSERT_EQUAL_INT(MQTT_CMD_ERR_INVALID_CMD, res.ack.error_code);
    TEST_ASSERT_FALSE(mqtt_cmd_guard_has_id("cmd-old-ts", NULL));

    /* Missing / empty command_id */
    mqtt_cmd_guard_evaluate("relay_1",
                            "{\"command_id\":\"\",\"command\":\"ON\",\"issued_at\":1750000000}",
                            false, true, 1750000000U, 3000LL, &res);
    TEST_ASSERT_EQUAL_INT(MQTT_CMD_VERDICT_REJECT_ACK, res.verdict);
    TEST_ASSERT_EQUAL_INT(MQTT_CMD_ERR_INVALID_CMD, res.ack.error_code);

    /* Retained message (even with valid JSON fields) */
    mqtt_cmd_guard_evaluate("relay_1",
                            "{\"command_id\":\"cmd-ret-1\",\"command\":\"ON\",\"issued_at\":1750000000}",
                            true, true, 1750000000U, 4000LL, &res);
    TEST_ASSERT_EQUAL_INT(MQTT_CMD_VERDICT_REJECT_ACK, res.verdict);
    TEST_ASSERT_EQUAL_INT(MQTT_CMD_ERR_INVALID_CMD, res.ack.error_code);
    TEST_ASSERT(strcmp(res.ack.command_id, "cmd-ret-1") == 0);
    TEST_ASSERT_FALSE(mqtt_cmd_guard_has_id("cmd-ret-1", NULL));

    /* Plaintext non-JSON payload */
    mqtt_cmd_guard_evaluate("relay_1", "ON", false, true, 1750000000U, 5000LL, &res);
    TEST_ASSERT_EQUAL_INT(MQTT_CMD_VERDICT_REJECT_ACK, res.verdict);
    TEST_ASSERT_EQUAL_INT(MQTT_CMD_ERR_INVALID_CMD, res.ack.error_code);
}

void run_mqtt_cmd_guard_tests(void)
{
    RUN_TEST(test_valid_command_dispatch);
    RUN_TEST(test_duplicate_replays_exact_ack_and_ignores_cmd_webui);
    RUN_TEST(test_ring_fifo_eviction_17th_pushes_1st);
    RUN_TEST(test_inflight_duplicate_dropped_under_5s);
    RUN_TEST(test_ttl_expiry_and_future_skew_trusted_clock);
    RUN_TEST(test_untrusted_clock_monotonic_anchor_and_anti_poison);
    RUN_TEST(test_reject_missing_fields_and_retained);
}
