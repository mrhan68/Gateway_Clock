/**
 * @file test_rule_engine.c
 * @brief Host verification for real firmware/main/rule_engine.c:
 *        Hysteresis deadband (30.0C +/- 1.5C), 60s cooldown, and multi-metric BLE packet routing.
 */
#include "test_harness.h"
#include "rule_engine.h"

extern int64_t g_mock_esp_timer_us;
extern int g_mock_rule_action_count;
extern rule_action_request_t g_mock_last_rule_action;

static void reset_rule_test_env(void) {
    g_mock_esp_timer_us = 1000000LL;
    g_mock_rule_action_count = 0;
    memset(&g_mock_last_rule_action, 0, sizeof(g_mock_last_rule_action));
    rule_engine_init();
    rule_engine_clear_rules();
    rule_engine_reset_lockouts();
}

static void test_hysteresis_deadband_and_cooldown_60s(void) {
    reset_rule_test_env();

    automation_rule_t r = {0};
    r.id = 1;
    strncpy(r.device_id, "sensor_temp_01", sizeof(r.device_id) - 1);
    r.condition_type = RULE_CONDITION_SENSOR_GT;
    r.threshold = 30.0f;
    r.hysteresis = 1.5f;
    r.cooldown_s = 60;
    strncpy(r.target_device_id, "relay_1", sizeof(r.target_device_id) - 1);
    strncpy(r.action_command, "ON", sizeof(r.action_command) - 1);
    r.is_active = true;
    TEST_ASSERT_TRUE(rule_engine_add_rule(&r));

    sensor_telemetry_t telem = {0};
    strncpy(telem.device_id, "sensor_temp_01", sizeof(telem.device_id) - 1);
    telem.valid = true;

    // 1. 30.5C >= 30.0C -> triggers ON
    telem.temperature = 30.5f;
    TEST_ASSERT_EQUAL_INT(1, rule_engine_evaluate_telemetry(&telem));
    TEST_ASSERT_EQUAL_INT(1, g_mock_rule_action_count);
    TEST_ASSERT_TRUE(strcmp(g_mock_last_rule_action.target_device_id, "relay_1") == 0);
    TEST_ASSERT_TRUE(strcmp(g_mock_last_rule_action.action_command, "ON") == 0);

    // 2. 29.4C in deadband (28.5 < 29.4 < 30.0) -> stays ON (no new action)
    g_mock_esp_timer_us += 1000000LL;
    telem.temperature = 29.4f;
    TEST_ASSERT_EQUAL_INT(0, rule_engine_evaluate_telemetry(&telem));
    TEST_ASSERT_EQUAL_INT(1, g_mock_rule_action_count);

    // 3. 28.5C <= (30.0 - 1.5) -> releases OFF immediately (0ms delay, bypasses cooldown)
    g_mock_esp_timer_us += 1000000LL;
    telem.temperature = 28.5f;
    TEST_ASSERT_EQUAL_INT(1, rule_engine_evaluate_telemetry(&telem));
    TEST_ASSERT_EQUAL_INT(2, g_mock_rule_action_count);
    TEST_ASSERT_TRUE(strcmp(g_mock_last_rule_action.action_command, "OFF") == 0);

    // 4. 30.5C at +10s (< 60s cooldown) -> suppressed by 60s cooldown
    g_mock_esp_timer_us += 10LL * 1000000LL;
    telem.temperature = 30.5f;
    TEST_ASSERT_EQUAL_INT(0, rule_engine_evaluate_telemetry(&telem));
    TEST_ASSERT_EQUAL_INT(2, g_mock_rule_action_count);

    // 5. 30.5C at +61s (>= 60s cooldown) -> triggers ON again
    g_mock_esp_timer_us += 51LL * 1000000LL;
    telem.temperature = 30.5f;
    TEST_ASSERT_EQUAL_INT(1, rule_engine_evaluate_telemetry(&telem));
    TEST_ASSERT_EQUAL_INT(3, g_mock_rule_action_count);
    TEST_ASSERT_TRUE(strcmp(g_mock_last_rule_action.action_command, "ON") == 0);
}

static void test_multi_metric_ble_packet_triggers_humidity_rule(void) {
    reset_rule_test_env();

    automation_rule_t hum_rule = {0};
    hum_rule.id = 2;
    strncpy(hum_rule.device_id, "sensor_hum_01", sizeof(hum_rule.device_id) - 1);
    hum_rule.condition_type = RULE_CONDITION_SENSOR_GT;
    hum_rule.threshold = 75.0f;
    hum_rule.hysteresis = 2.0f;
    hum_rule.cooldown_s = 60;
    strncpy(hum_rule.target_device_id, "relay_3", sizeof(hum_rule.target_device_id) - 1);
    strncpy(hum_rule.action_command, "ON", sizeof(hum_rule.action_command) - 1);
    hum_rule.metric = RULE_METRIC_HUMIDITY;
    hum_rule.is_active = true;
    TEST_ASSERT_TRUE(rule_engine_add_rule(&hum_rule));

    // Combined temp+hum packet from the rule's own sensor (exact device match)
    sensor_telemetry_t telem = {0};
    strncpy(telem.device_id, "sensor_hum_01", sizeof(telem.device_id) - 1);
    telem.temperature = 26.0f;
    telem.humidity = 80.0f;
    telem.has_humidity = true;
    telem.valid = true;

    TEST_ASSERT_EQUAL_INT(1, rule_engine_evaluate_telemetry(&telem));
    TEST_ASSERT_EQUAL_INT(1, g_mock_rule_action_count);
    TEST_ASSERT_TRUE(strcmp(g_mock_last_rule_action.target_device_id, "relay_3") == 0);
    TEST_ASSERT_TRUE(strcmp(g_mock_last_rule_action.action_command, "ON") == 0);
}

static void simulate_relay_state_change(int relay_id, bool state, const char *reason) {
    relay_state_changed_t *rst = (relay_state_changed_t *)malloc(sizeof(relay_state_changed_t));
    memset(rst, 0, sizeof(relay_state_changed_t));
    rst->relay_id = relay_id;
    snprintf(rst->device_id, sizeof(rst->device_id), "relay_%d", relay_id);
    rst->state = state;
    strncpy(rst->reason, reason, sizeof(rst->reason) - 1);
    rst->monotonic_time_us = g_mock_esp_timer_us;
    rst->timestamp = (uint32_t)(g_mock_esp_timer_us / 1000000LL);
    event_bus_post(EVT_RELAY_STATE_CHANGED, rst, sizeof(relay_state_changed_t), false);
}

static void test_manual_override_priority(void) {
    reset_rule_test_env();

    automation_rule_t r = {0};
    r.id = 1;
    strncpy(r.device_id, "sensor_temp_01", sizeof(r.device_id) - 1);
    r.condition_type = RULE_CONDITION_SENSOR_GT;
    r.threshold = 30.0f;
    r.hysteresis = 1.5f;
    r.cooldown_s = 60;
    strncpy(r.target_device_id, "relay_1", sizeof(r.target_device_id) - 1);
    strncpy(r.action_command, "ON", sizeof(r.action_command) - 1);
    r.is_active = true;
    TEST_ASSERT_TRUE(rule_engine_add_rule(&r));

    sensor_telemetry_t telem = {0};
    strncpy(telem.device_id, "sensor_temp_01", sizeof(telem.device_id) - 1);
    telem.valid = true;

    // Scenario A: At 20.0C, user manually turns relay_1 ON (reason="MANUAL_CMD").
    // Evaluate telemetry 20.0C -> Rule #1 MUST NOT turn off the user's fan!
    simulate_relay_state_change(1, true, "MANUAL_CMD");
    telem.temperature = 20.0f;
    TEST_ASSERT_EQUAL_INT(0, rule_engine_evaluate_telemetry(&telem));
    TEST_ASSERT_EQUAL_INT(0, g_mock_rule_action_count);

    // Scenario B: User manually turns relay_1 OFF -> manual override clears -> evaluate 31.0C -> Rule #1 turns fan ON
    g_mock_esp_timer_us += 5LL * 1000000LL;
    simulate_relay_state_change(1, false, "MANUAL_CMD");
    telem.temperature = 31.0f;
    TEST_ASSERT_EQUAL_INT(1, rule_engine_evaluate_telemetry(&telem));
    TEST_ASSERT_EQUAL_INT(1, g_mock_rule_action_count);
    TEST_ASSERT_TRUE(strcmp(g_mock_last_rule_action.action_command, "ON") == 0);

    // Scenario C: While fan is ON by Rule #1 at 31.0C, user manually turns relay_1 OFF (reason="MANUAL_CMD")
    // -> advance clock by 120s (< 30m) -> evaluate 32.0C -> triggered_count == 0 (respects manual OFF)
    // -> advance clock past 30m -> evaluate 32.0C -> Rule #1 resumes Auto and triggers ON!
    g_mock_esp_timer_us += 10LL * 1000000LL;
    simulate_relay_state_change(1, false, "MANUAL_CMD");
    g_mock_esp_timer_us += 120LL * 1000000LL;
    telem.temperature = 32.0f;
    TEST_ASSERT_EQUAL_INT(0, rule_engine_evaluate_telemetry(&telem));
    TEST_ASSERT_EQUAL_INT(1, g_mock_rule_action_count);

    // Advance past 30m (1800s)
    g_mock_esp_timer_us += 1700LL * 1000000LL;
    telem.temperature = 32.0f;
    TEST_ASSERT_EQUAL_INT(1, rule_engine_evaluate_telemetry(&telem));
    TEST_ASSERT_EQUAL_INT(2, g_mock_rule_action_count);
    TEST_ASSERT_TRUE(strcmp(g_mock_last_rule_action.action_command, "ON") == 0);
}

static void test_cooling_override_spike_no_duplicate_heater_off(void) {
    reset_rule_test_env();

    // Rule 1: Fan > 30.0C (H=1.5) -> relay_1 ON
    automation_rule_t fan_rule = {0};
    fan_rule.id = 1;
    strncpy(fan_rule.device_id, "sensor_temp_01", sizeof(fan_rule.device_id) - 1);
    fan_rule.condition_type = RULE_CONDITION_SENSOR_GT;
    fan_rule.threshold = 30.0f;
    fan_rule.hysteresis = 1.5f;
    fan_rule.cooldown_s = 60;
    strncpy(fan_rule.target_device_id, "relay_1", sizeof(fan_rule.target_device_id) - 1);
    strncpy(fan_rule.action_command, "ON", sizeof(fan_rule.action_command) - 1);
    fan_rule.is_active = true;
    TEST_ASSERT_TRUE(rule_engine_add_rule(&fan_rule));

    // Rule 2: Heater < 22.0C (H=1.5) -> relay_2 ON
    automation_rule_t heater_rule = {0};
    heater_rule.id = 2;
    strncpy(heater_rule.device_id, "sensor_temp_01", sizeof(heater_rule.device_id) - 1);
    heater_rule.condition_type = RULE_CONDITION_SENSOR_LT;
    heater_rule.threshold = 22.0f;
    heater_rule.hysteresis = 1.5f;
    heater_rule.cooldown_s = 60;
    strncpy(heater_rule.target_device_id, "relay_2", sizeof(heater_rule.target_device_id) - 1);
    strncpy(heater_rule.action_command, "ON", sizeof(heater_rule.action_command) - 1);
    heater_rule.is_active = true;
    TEST_ASSERT_TRUE(rule_engine_add_rule(&heater_rule));

    sensor_telemetry_t telem = {0};
    strncpy(telem.device_id, "sensor_temp_01", sizeof(telem.device_id) - 1);
    telem.valid = true;

    // 1. 19.5C -> Heater (relay_2) turns ON
    telem.temperature = 19.5f;
    TEST_ASSERT_EQUAL_INT(1, rule_engine_evaluate_telemetry(&telem));
    TEST_ASSERT_EQUAL_INT(1, g_mock_rule_action_count);
    TEST_ASSERT_TRUE(strcmp(g_mock_last_rule_action.target_device_id, "relay_2") == 0);
    TEST_ASSERT_TRUE(strcmp(g_mock_last_rule_action.action_command, "ON") == 0);

    // 2. Spike from 19.5C to 32.5C -> ONLY Fan (relay_1) ON must be emitted by rule_engine
    // (no duplicate relay_2 OFF in the same pass, since relay_controller enforces 0ms COOLING_OVERRIDE)
    g_mock_esp_timer_us += 2LL * 1000000LL;
    telem.temperature = 32.5f;
    TEST_ASSERT_EQUAL_INT(1, rule_engine_evaluate_telemetry(&telem));
    TEST_ASSERT_EQUAL_INT(2, g_mock_rule_action_count);
    TEST_ASSERT_TRUE(strcmp(g_mock_last_rule_action.target_device_id, "relay_1") == 0);
    TEST_ASSERT_TRUE(strcmp(g_mock_last_rule_action.action_command, "ON") == 0);
}

static void test_cooling_override_arms_300s_heater_lockout(void) {
    reset_rule_test_env();

    // Rule 1: Fan > 30.0C (H=1.5) -> relay_1 ON
    automation_rule_t fan_rule = {0};
    fan_rule.id = 1;
    strncpy(fan_rule.device_id, "sensor_temp_01", sizeof(fan_rule.device_id) - 1);
    fan_rule.condition_type = RULE_CONDITION_SENSOR_GT;
    fan_rule.threshold = 30.0f;
    fan_rule.hysteresis = 1.5f;
    fan_rule.cooldown_s = 60;
    strncpy(fan_rule.target_device_id, "relay_1", sizeof(fan_rule.target_device_id) - 1);
    strncpy(fan_rule.action_command, "ON", sizeof(fan_rule.action_command) - 1);
    fan_rule.is_active = true;
    TEST_ASSERT_TRUE(rule_engine_add_rule(&fan_rule));

    // Rule 2: Heater < 22.0C (H=1.5) -> relay_2 ON
    automation_rule_t heater_rule = {0};
    heater_rule.id = 2;
    strncpy(heater_rule.device_id, "sensor_temp_01", sizeof(heater_rule.device_id) - 1);
    heater_rule.condition_type = RULE_CONDITION_SENSOR_LT;
    heater_rule.threshold = 22.0f;
    heater_rule.hysteresis = 1.5f;
    heater_rule.cooldown_s = 60;
    strncpy(heater_rule.target_device_id, "relay_2", sizeof(heater_rule.target_device_id) - 1);
    strncpy(heater_rule.action_command, "ON", sizeof(heater_rule.action_command) - 1);
    heater_rule.is_active = true;
    TEST_ASSERT_TRUE(rule_engine_add_rule(&heater_rule));

    sensor_telemetry_t telem = {0};
    strncpy(telem.device_id, "sensor_temp_01", sizeof(telem.device_id) - 1);
    telem.valid = true;

    // 1. 19.5C -> Heater Rule #2 triggers ON
    telem.temperature = 19.5f;
    TEST_ASSERT_EQUAL_INT(1, rule_engine_evaluate_telemetry(&telem));
    TEST_ASSERT_EQUAL_INT(1, g_mock_rule_action_count);
    simulate_relay_state_change(2, true, "RULE_TRIGGER");

    // 2. Spike to 32.5C -> Fan Rule #1 triggers ON, relay_controller emits COOLING_OVERRIDE on relay_2
    g_mock_esp_timer_us += 2LL * 1000000LL;
    telem.temperature = 32.5f;
    TEST_ASSERT_EQUAL_INT(1, rule_engine_evaluate_telemetry(&telem));
    TEST_ASSERT_EQUAL_INT(2, g_mock_rule_action_count);
    simulate_relay_state_change(2, false, "COOLING_OVERRIDE");
    simulate_relay_state_change(1, true, "RULE_TRIGGER");

    // 3. Cool down to 25.0C at +10s -> Fan Rule #1 releases OFF
    g_mock_esp_timer_us += 10LL * 1000000LL;
    telem.temperature = 25.0f;
    TEST_ASSERT_EQUAL_INT(1, rule_engine_evaluate_telemetry(&telem));
    TEST_ASSERT_EQUAL_INT(3, g_mock_rule_action_count);
    simulate_relay_state_change(1, false, "RULE_TRIGGER");

    // 4. At +60s after COOLING_OVERRIDE (past 60s rule cooldown, inside 300s safety lockout) -> Heater blocked
    g_mock_esp_timer_us += 50LL * 1000000LL;
    telem.temperature = 19.0f;
    TEST_ASSERT_EQUAL_INT(0, rule_engine_evaluate_telemetry(&telem));
    TEST_ASSERT_EQUAL_INT(3, g_mock_rule_action_count);

    // 5. At +305s after COOLING_OVERRIDE (>= 300s safety lockout) -> Heater Rule #2 allowed to trigger ON
    g_mock_esp_timer_us += 245LL * 1000000LL;
    telem.temperature = 19.0f;
    TEST_ASSERT_EQUAL_INT(1, rule_engine_evaluate_telemetry(&telem));
    TEST_ASSERT_EQUAL_INT(4, g_mock_rule_action_count);
    TEST_ASSERT_TRUE(strcmp(g_mock_last_rule_action.target_device_id, "relay_2") == 0);
    TEST_ASSERT_TRUE(strcmp(g_mock_last_rule_action.action_command, "ON") == 0);
}

// ── FSD RE-01: no stored rules → empty list; the firmware never creates rules ──
extern void mock_storage_set_rules(const char *json);
extern int g_mock_storage_save_count;
extern bool g_mock_safe_mode;

static void test_re01_no_storage_means_empty_and_no_write(void) {
    mock_storage_set_rules(NULL);
    g_mock_storage_save_count = 0;
    rule_engine_init();
    TEST_ASSERT_EQUAL_INT(0, rule_engine_get_rule_count());
    TEST_ASSERT_EQUAL_INT(0, g_mock_storage_save_count);   // nothing invented, nothing written
}

static void test_re01_unreadable_storage_means_empty(void) {
    mock_storage_set_rules("{not json");
    rule_engine_init();
    TEST_ASSERT_EQUAL_INT(0, rule_engine_get_rule_count());
}

static void test_re01_loads_stored_rules(void) {
    mock_storage_set_rules("[{\"id\":7,\"sensor_device_id\":\"s1\",\"condition_type\":\"gt\",\"threshold\":30,"
                           "\"target_device_id\":\"relay_1\",\"action_command\":\"ON\",\"enabled\":true}]");
    rule_engine_init();
    TEST_ASSERT_EQUAL_INT(1, rule_engine_get_rule_count());
    mock_storage_set_rules(NULL);
}

static void test_sup05_safe_mode_skips_stored_rules(void) {
    mock_storage_set_rules("[{\"id\":7,\"sensor_device_id\":\"s1\",\"condition_type\":\"gt\",\"threshold\":30,"
                           "\"target_device_id\":\"relay_1\",\"action_command\":\"ON\",\"enabled\":true}]");
    g_mock_safe_mode = true;
    rule_engine_init();
    g_mock_safe_mode = false;
    TEST_ASSERT_EQUAL_INT(0, rule_engine_get_rule_count());
    mock_storage_set_rules(NULL);
}


// ── TASK-003: metric, exact match, has_humidity, JSON, legacy inference, RE-08 ──
static void add_rule_full(int id, const char *dev, rule_metric_t m, rule_condition_type_t c,
                          float thr, const char *target) {
    automation_rule_t r = {0};
    r.id = id;
    strncpy(r.device_id, dev, sizeof(r.device_id) - 1);
    r.metric = m;
    r.condition_type = c;
    r.threshold = thr;
    r.hysteresis = 1.5f;
    r.cooldown_s = 60;
    strncpy(r.target_device_id, target, sizeof(r.target_device_id) - 1);
    strncpy(r.action_command, "ON", sizeof(r.action_command) - 1);
    r.is_active = true;
    TEST_ASSERT_TRUE(rule_engine_add_rule(&r));
}

static sensor_telemetry_t make_telem(const char *dev, float t, bool has_h, float h) {
    sensor_telemetry_t tl = {0};
    strncpy(tl.device_id, dev, sizeof(tl.device_id) - 1);
    tl.temperature = t;
    tl.has_humidity = has_h;
    tl.humidity = h;
    tl.valid = true;
    return tl;
}

static void test_metric_selects_value(void) {
    reset_rule_test_env();
    // Temperature rule on a device whose id contains "hum" must still use temperature.
    add_rule_full(1, "sensor_hum_01", RULE_METRIC_TEMPERATURE, RULE_CONDITION_SENSOR_GT, 30.0f, "relay_1");
    sensor_telemetry_t tl = make_telem("sensor_hum_01", 20.0f, true, 90.0f);
    TEST_ASSERT_EQUAL_INT(0, rule_engine_evaluate_telemetry(&tl));
    tl = make_telem("sensor_hum_01", 31.0f, true, 10.0f);
    TEST_ASSERT_EQUAL_INT(1, rule_engine_evaluate_telemetry(&tl));
    TEST_ASSERT_EQUAL_INT(1, g_mock_rule_action_count);

    // Humidity rule targeting relay_1 uses humidity, not temperature.
    reset_rule_test_env();
    add_rule_full(2, "sensor_temp_01", RULE_METRIC_HUMIDITY, RULE_CONDITION_SENSOR_GT, 70.0f, "relay_1");
    tl = make_telem("sensor_temp_01", 40.0f, true, 50.0f);
    TEST_ASSERT_EQUAL_INT(0, rule_engine_evaluate_telemetry(&tl));
    tl = make_telem("sensor_temp_01", 10.0f, true, 75.0f);
    TEST_ASSERT_EQUAL_INT(1, rule_engine_evaluate_telemetry(&tl));
}

static void test_humidity_rule_skipped_without_has_humidity(void) {
    reset_rule_test_env();
    add_rule_full(1, "sensor_temp_01", RULE_METRIC_HUMIDITY, RULE_CONDITION_SENSOR_GT, 70.0f, "relay_3");
    sensor_telemetry_t tl = make_telem("sensor_temp_01", 25.0f, false, 95.0f);
    TEST_ASSERT_EQUAL_INT(0, rule_engine_evaluate_telemetry(&tl));
    TEST_ASSERT_EQUAL_INT(0, g_mock_rule_action_count);
    tl.has_humidity = true;
    TEST_ASSERT_EQUAL_INT(1, rule_engine_evaluate_telemetry(&tl));
}

static void test_exact_device_match_only(void) {
    reset_rule_test_env();
    add_rule_full(1, "sensor_hum_01", RULE_METRIC_HUMIDITY, RULE_CONDITION_SENSOR_GT, 70.0f, "relay_3");
    add_rule_full(2, "sensor_temp_01", RULE_METRIC_TEMPERATURE, RULE_CONDITION_SENSOR_GT, 30.0f, "relay_1");
    // Packet from another device id: neither the old "hum rule on temp device" fallback nor prefix matches.
    sensor_telemetry_t tl = make_telem("sensor_temp_02", 35.0f, true, 95.0f);
    TEST_ASSERT_EQUAL_INT(0, rule_engine_evaluate_telemetry(&tl));
    tl = make_telem("sensor_temp_01", 20.0f, true, 95.0f);   // humidity rule must not borrow temp device
    TEST_ASSERT_EQUAL_INT(0, rule_engine_evaluate_telemetry(&tl));
    TEST_ASSERT_EQUAL_INT(0, g_mock_rule_action_count);
}

static void test_json_round_trip_with_metric(void) {
    mock_storage_set_rules(NULL);
    reset_rule_test_env();
    add_rule_full(1, "sensor_a", RULE_METRIC_HUMIDITY, RULE_CONDITION_SENSOR_GT, 70.0f, "relay_3");
    add_rule_full(2, "sensor_b", RULE_METRIC_TEMPERATURE, RULE_CONDITION_SENSOR_LT, 18.0f, "relay_2");
    rule_engine_init();   // reload from the stored JSON
    TEST_ASSERT_EQUAL_INT(2, rule_engine_get_rule_count());
    automation_rule_t out[MAX_RULES];
    TEST_ASSERT_EQUAL_INT(2, rule_engine_get_rules(out, MAX_RULES));
    TEST_ASSERT_EQUAL_INT(RULE_METRIC_HUMIDITY, out[0].metric);
    TEST_ASSERT_EQUAL_INT(RULE_METRIC_TEMPERATURE, out[1].metric);
    mock_storage_set_rules(NULL);
}

static void test_invalid_metric_not_loaded(void) {
    mock_storage_set_rules("[{\"id\":1,\"sensor_device_id\":\"s1\",\"metric\":\"pressure\",\"condition_type\":\"gt\","
                           "\"threshold\":30,\"target_device_id\":\"relay_1\",\"action_command\":\"ON\"},"
                           "{\"id\":2,\"sensor_device_id\":\"s1\",\"metric\":5,\"condition_type\":\"gt\","
                           "\"threshold\":30,\"target_device_id\":\"relay_1\",\"action_command\":\"ON\"},"
                           "{\"id\":3,\"sensor_device_id\":\"s1\",\"metric\":\"humidity\",\"condition_type\":\"gt\","
                           "\"threshold\":30,\"target_device_id\":\"relay_1\",\"action_command\":\"ON\"}]");
    rule_engine_init();
    TEST_ASSERT_EQUAL_INT(1, rule_engine_get_rule_count());
    automation_rule_t out[2];
    rule_engine_get_rules(out, 2);
    TEST_ASSERT_EQUAL_INT(3, out[0].id);
    TEST_ASSERT_EQUAL_INT(RULE_METRIC_HUMIDITY, out[0].metric);
    mock_storage_set_rules(NULL);
}

static void test_legacy_metric_inferred_and_persisted(void) {
    mock_storage_set_rules("[{\"id\":1,\"sensor_device_id\":\"sensor_hum_01\",\"condition_type\":\"gt\",\"threshold\":70,"
                           "\"target_device_id\":\"relay_1\",\"action_command\":\"ON\"},"
                           "{\"id\":2,\"sensor_device_id\":\"sensor_x\",\"condition_type\":\"gt\",\"threshold\":70,"
                           "\"target_device_id\":\"dehumidifier_01\",\"action_command\":\"ON\"},"
                           "{\"id\":3,\"sensor_device_id\":\"sensor_temp_01\",\"condition_type\":\"gt\",\"threshold\":30,"
                           "\"target_device_id\":\"relay_1\",\"action_command\":\"ON\"}]");
    g_mock_storage_save_count = 0;
    rule_engine_init();
    TEST_ASSERT_EQUAL_INT(3, rule_engine_get_rule_count());
    automation_rule_t out[4];
    rule_engine_get_rules(out, 4);
    TEST_ASSERT_EQUAL_INT(RULE_METRIC_HUMIDITY, out[0].metric);
    TEST_ASSERT_EQUAL_INT(RULE_METRIC_HUMIDITY, out[1].metric);
    TEST_ASSERT_EQUAL_INT(RULE_METRIC_TEMPERATURE, out[2].metric);
    TEST_ASSERT_EQUAL_INT(1, g_mock_storage_save_count);   // rewritten once
    // The rewritten file carries the metric: reloading it infers nothing and does not rewrite again.
    rule_engine_init();
    TEST_ASSERT_EQUAL_INT(3, rule_engine_get_rule_count());
    TEST_ASSERT_EQUAL_INT(1, g_mock_storage_save_count);
    rule_engine_get_rules(out, 4);
    TEST_ASSERT_EQUAL_INT(RULE_METRIC_HUMIDITY, out[1].metric);
    mock_storage_set_rules(NULL);
}

static void simulate_offline_alert(const char *dev) {
    device_alert_t *al = (device_alert_t *)malloc(sizeof(device_alert_t));
    memset(al, 0, sizeof(device_alert_t));
    strncpy(al->device_id, dev, sizeof(al->device_id) - 1);
    al->alert_type = ALERT_SENSOR_OFFLINE;
    event_bus_post(EVT_DEVICE_OFFLINE_ALERT, al, sizeof(device_alert_t), false);
}

static void test_re08_offline_reaction_per_sensor(void) {
    reset_rule_test_env();
    // relay_1 rule first so its cooling-override side effect (clears relay_2 rules) happens before they turn ON
    add_rule_full(3, "sensor_a", RULE_METRIC_HUMIDITY,    RULE_CONDITION_SENSOR_GT, 70.0f, "relay_1");  // relay_1: nothing
    add_rule_full(1, "sensor_a", RULE_METRIC_TEMPERATURE, RULE_CONDITION_SENSOR_LT, 20.0f, "relay_2");  // affected
    add_rule_full(2, "sensor_a", RULE_METRIC_HUMIDITY,    RULE_CONDITION_SENSOR_GT, 70.0f, "relay_3");  // affected
    add_rule_full(4, "sensor_a", RULE_METRIC_TEMPERATURE, RULE_CONDITION_SENSOR_LT, 20.0f, "relay_4");  // relay_4: nothing
    add_rule_full(5, "sensor_b", RULE_METRIC_TEMPERATURE, RULE_CONDITION_SENSOR_LT, 20.0f, "relay_2");  // other sensor
    // inactive rule on relay_2 of sensor_a
    automation_rule_t ri = {0};
    ri.id = 6; strncpy(ri.device_id, "sensor_a", 31); ri.metric = RULE_METRIC_TEMPERATURE;
    ri.condition_type = RULE_CONDITION_SENSOR_LT; ri.threshold = 20.0f; ri.hysteresis = 1.5f; ri.cooldown_s = 60;
    strncpy(ri.target_device_id, "relay_2", 31); strncpy(ri.action_command, "ON", 31); ri.is_active = false;
    TEST_ASSERT_TRUE(rule_engine_add_rule(&ri));

    // Make rules 1-5 active (ON) via telemetry.
    sensor_telemetry_t ta = make_telem("sensor_a", 10.0f, true, 90.0f);
    TEST_ASSERT_EQUAL_INT(4, rule_engine_evaluate_telemetry(&ta));   // rules 1, 2, 3, 4
    sensor_telemetry_t tb = make_telem("sensor_b", 10.0f, false, 0.0f);
    TEST_ASSERT_EQUAL_INT(1, rule_engine_evaluate_telemetry(&tb));   // rule 5
    int before = g_mock_rule_action_count;

    simulate_offline_alert("sensor_a");
    // Only rules 1 and 2 -> two OFF posts with reason SENSOR_OFFLINE
    TEST_ASSERT_EQUAL_INT(before + 2, g_mock_rule_action_count);
    TEST_ASSERT_TRUE(strcmp(g_mock_last_rule_action.action_command, "OFF") == 0);
    TEST_ASSERT_TRUE(strcmp(g_mock_last_rule_action.reason, "SENSOR_OFFLINE") == 0);
    TEST_ASSERT_TRUE(strcmp(g_mock_last_rule_action.target_device_id, "relay_3") == 0);

    // A second alert posts nothing (rules are no longer active).
    before = g_mock_rule_action_count;
    simulate_offline_alert("sensor_a");
    TEST_ASSERT_EQUAL_INT(before, g_mock_rule_action_count);

    // Lockout: no ON from rules 1/2 for 300 s, even with trigger values.
    g_mock_esp_timer_us += 100LL * 1000000LL;
    ta = make_telem("sensor_a", 10.0f, true, 90.0f);
    before = g_mock_rule_action_count;
    rule_engine_evaluate_telemetry(&ta);
    // rule 1 and 2 locked out; rule 4 (relay_4) is already ON so nothing new either
    TEST_ASSERT_EQUAL_INT(before, g_mock_rule_action_count);
    g_mock_esp_timer_us += 250LL * 1000000LL;   // now > 300 s after alert
    rule_engine_evaluate_telemetry(&ta);
    TEST_ASSERT_EQUAL_INT(before + 2, g_mock_rule_action_count);
}

/* Actions reach the cloud hours later when the backend sleeps, so they carry the real time. */
static void test_action_payload_carries_trusted_time_only(void) {
    rule_action_request_t act;
    memset(&act, 0, sizeof(act));
    strncpy(act.command_id, "cmd-rule-31-1798083887", sizeof(act.command_id) - 1);
    strncpy(act.action_command, "ON", sizeof(act.action_command) - 1);
    act.source_rule_id = 31;

    char out[288];
    rule_engine_format_action_payload(out, sizeof(out), &act, 1798083887U);
    TEST_ASSERT_TRUE(strcmp(out,
        "{\"command\":\"ON\",\"source_rule\":31,\"status\":\"TRIGGERED\",\"reason\":\"RULE_THRESHOLD_TRIGGER\","
        "\"command_id\":\"cmd-rule-31-1798083887\",\"timestamp\":1798083887}") == 0);

    rule_engine_format_action_payload(out, sizeof(out), &act, 7026U);   // uptime seconds
    TEST_ASSERT_TRUE(strstr(out, "timestamp") == NULL);
}

// ── TASK-040: rule conflicts (GOAL-077) and OFF rules (GOAL-078) ──
static automation_rule_t mk_rule(int id, rule_condition_type_t c, float thr,
                                 const char *target, const char *cmd) {
    automation_rule_t r = {0};
    r.id = id;
    strncpy(r.device_id, "sensor_a", sizeof(r.device_id) - 1);
    r.condition_type = c;
    r.threshold = thr;
    r.hysteresis = 1.5f;
    r.cooldown_s = 60;
    strncpy(r.target_device_id, target, sizeof(r.target_device_id) - 1);
    strncpy(r.action_command, cmd, sizeof(r.action_command) - 1);
    r.is_active = true;
    return r;
}

#define GT RULE_CONDITION_SENSOR_GT
#define LT RULE_CONDITION_SENSOR_LT

static void test_conflict_overlap_table(void) {
    static const struct { rule_condition_type_t a; float ta; rule_condition_type_t b; float tb; bool clash; } cases[] = {
        { GT, 28, GT, 35, true },  { LT, 18, LT, 10, true },
        { GT, 28, LT, 30, true },  { LT, 30, GT, 28, true },
        { GT, 30, LT, 30, true },  { LT, 30, GT, 30, true },
        { GT, 30, LT, 20, false }, { LT, 20, GT, 30, false },
    };
    for (size_t i = 0; i < sizeof(cases) / sizeof(cases[0]); i++) {
        reset_rule_test_env();
        automation_rule_t a = mk_rule(1, cases[i].a, cases[i].ta, "relay_1", "ON");
        automation_rule_t b = mk_rule(2, cases[i].b, cases[i].tb, "fan_01", "OFF");
        TEST_ASSERT_TRUE(rule_engine_add_rule(&a));
        int cid = -1;
        TEST_ASSERT_TRUE(rule_engine_find_conflict(&b, &cid) == cases[i].clash);
        TEST_ASSERT_EQUAL_INT(cases[i].clash ? 1 : -1, cid);
        TEST_ASSERT_TRUE(rule_engine_find_conflict(&b, NULL) == cases[i].clash);
        TEST_ASSERT_TRUE(rule_engine_add_rule(&b) == !cases[i].clash);
        TEST_ASSERT_EQUAL_INT(cases[i].clash ? 1 : 2, rule_engine_get_rule_count());
    }
}

static void test_conflict_scope_edit_and_reenable(void) {
    reset_rule_test_env();
    automation_rule_t a = mk_rule(1, GT, 28, "relay_1", "ON");
    TEST_ASSERT_TRUE(rule_engine_add_rule(&a));
    // Other relay, sensor or metric never conflicts.
    automation_rule_t heater = mk_rule(2, LT, 30, "relay_2", "ON");
    TEST_ASSERT_TRUE(rule_engine_add_rule(&heater));
    automation_rule_t other = mk_rule(3, GT, 28, "relay_1", "ON");
    strncpy(other.device_id, "sensor_b", sizeof(other.device_id) - 1);
    TEST_ASSERT_TRUE(rule_engine_add_rule(&other));
    automation_rule_t hum = mk_rule(4, GT, 28, "relay_1", "ON");
    hum.metric = RULE_METRIC_HUMIDITY;
    TEST_ASSERT_TRUE(rule_engine_add_rule(&hum));
    // Editing a rule does not conflict with its own stored version.
    a.threshold = 29;
    TEST_ASSERT_TRUE(rule_engine_add_rule(&a));
    // A disabled rule may overlap, and does not block others; re-enabling it is refused.
    automation_rule_t off = mk_rule(5, LT, 40, "RELAY_1", "OFF");
    off.is_active = false;
    TEST_ASSERT_TRUE(rule_engine_add_rule(&off));
    a.threshold = 27;
    TEST_ASSERT_TRUE(rule_engine_add_rule(&a));

    int saves = g_mock_storage_save_count;
    off.is_active = true;
    TEST_ASSERT_TRUE(!rule_engine_add_rule(&off));
    automation_rule_t edit = heater;              // edit rule 2 onto relay_1
    strncpy(edit.target_device_id, "fan", sizeof(edit.target_device_id) - 1);
    TEST_ASSERT_TRUE(!rule_engine_add_rule(&edit));
    TEST_ASSERT_EQUAL_INT(saves, g_mock_storage_save_count);

    automation_rule_t out[MAX_RULES];
    TEST_ASSERT_EQUAL_INT(5, rule_engine_get_rules(out, MAX_RULES));
    TEST_ASSERT_TRUE(strcmp(out[1].target_device_id, "relay_2") == 0);
    TEST_ASSERT_TRUE(!out[4].is_active);
}

static void test_conflict_not_checked_for_cloud_or_storage(void) {
    reset_rule_test_env();
    const char *json = "[{\"id\":1,\"sensor_device_id\":\"sensor_a\",\"metric\":\"temperature\",\"condition_type\":\"gt\","
                       "\"threshold\":28,\"target_device_id\":\"relay_1\",\"action_command\":\"ON\"},"
                       "{\"id\":2,\"sensor_device_id\":\"sensor_a\",\"metric\":\"temperature\",\"condition_type\":\"lt\","
                       "\"threshold\":30,\"target_device_id\":\"relay_1\",\"action_command\":\"OFF\"}]";
    cJSON *arr = cJSON_Parse(json);
    TEST_ASSERT_TRUE(rule_engine_apply_cloud_json(arr));
    cJSON_Delete(arr);
    TEST_ASSERT_EQUAL_INT(2, rule_engine_get_rule_count());
    mock_storage_set_rules(json);
    rule_engine_reload_rules();
    TEST_ASSERT_EQUAL_INT(2, rule_engine_get_rule_count());
    mock_storage_set_rules(NULL);
}

static int eval_temp(float t) {
    sensor_telemetry_t tl = make_telem("sensor_a", t, false, 0.0f);
    return rule_engine_evaluate_telemetry(&tl);
}

static void test_off_rule_posts_once_per_activation(void) {
    for (int lt = 0; lt < 2; lt++) {
        reset_rule_test_env();
        automation_rule_t r = mk_rule(1, lt ? LT : GT, 25, "relay_1", lt ? "off" : "OFF");
        TEST_ASSERT_TRUE(rule_engine_add_rule(&r));
        float on = lt ? 20.0f : 30.0f, released = lt ? 30.0f : 20.0f;

        TEST_ASSERT_EQUAL_INT(1, eval_temp(on));
        TEST_ASSERT_EQUAL_INT(1, g_mock_rule_action_count);
        simulate_relay_state_change(1, false, "RULE_TRIGGER");   // relay_controller echoes every OFF
        g_mock_esp_timer_us += 120LL * 1000000LL;
        TEST_ASSERT_EQUAL_INT(0, eval_temp(on));
        TEST_ASSERT_EQUAL_INT(1, g_mock_rule_action_count);

        TEST_ASSERT_EQUAL_INT(0, eval_temp(released));           // release: silent
        TEST_ASSERT_EQUAL_INT(1, g_mock_rule_action_count);
        simulate_relay_state_change(1, true, "RULE_TRIGGER");    // relay ON must not block the OFF rule
        TEST_ASSERT_EQUAL_INT(1, eval_temp(on));
        TEST_ASSERT_EQUAL_INT(2, g_mock_rule_action_count);
        TEST_ASSERT_TRUE(strcmp(g_mock_last_rule_action.reason, "RULE_THRESHOLD_TRIGGER") == 0);
    }
}

static void test_cloud_edit_on_to_off_triggers_off(void) {
    reset_rule_test_env();
    const char *fmt = "[{\"id\":1,\"sensor_device_id\":\"sensor_a\",\"metric\":\"temperature\",\"condition_type\":\"gt\","
                      "\"threshold\":28,\"target_device_id\":\"relay_1\",\"action_command\":\"%s\"}]";
    char json[320];
    snprintf(json, sizeof(json), fmt, "ON");
    cJSON *arr = cJSON_Parse(json);
    TEST_ASSERT_TRUE(rule_engine_apply_cloud_json(arr));
    cJSON_Delete(arr);
    TEST_ASSERT_EQUAL_INT(1, eval_temp(30));                 // ON sent, rule active
    snprintf(json, sizeof(json), fmt, "OFF");
    arr = cJSON_Parse(json);
    TEST_ASSERT_TRUE(rule_engine_apply_cloud_json(arr));
    cJSON_Delete(arr);
    TEST_ASSERT_EQUAL_INT(1, eval_temp(30));                 // must send OFF, not inherit "active"
    TEST_ASSERT_TRUE(strcmp(g_mock_last_rule_action.action_command, "OFF") == 0);
}

static void test_off_rule_manual_off_and_sensor_offline(void) {
    reset_rule_test_env();
    automation_rule_t off = mk_rule(1, GT, 25, "relay_2", "OFF");
    automation_rule_t on = mk_rule(2, LT, 18, "relay_2", "ON");
    TEST_ASSERT_TRUE(rule_engine_add_rule(&off));
    TEST_ASSERT_TRUE(rule_engine_add_rule(&on));
    TEST_ASSERT_EQUAL_INT(1, eval_temp(30.0f));
    simulate_offline_alert("sensor_a");                          // OFF rule is not "ON": no extra OFF
    TEST_ASSERT_EQUAL_INT(1, g_mock_rule_action_count);
    simulate_relay_state_change(2, false, "MANUAL_CMD");         // agrees with the OFF rule: no override
    TEST_ASSERT_EQUAL_INT(1, eval_temp(15.0f));
    TEST_ASSERT_EQUAL_INT(2, g_mock_rule_action_count);
    TEST_ASSERT_TRUE(strcmp(g_mock_last_rule_action.action_command, "ON") == 0);
}

#undef GT
#undef LT

void run_rule_engine_tests(void) {
    RUN_TEST(test_conflict_overlap_table);
    RUN_TEST(test_conflict_scope_edit_and_reenable);
    RUN_TEST(test_conflict_not_checked_for_cloud_or_storage);
    RUN_TEST(test_off_rule_posts_once_per_activation);
    RUN_TEST(test_cloud_edit_on_to_off_triggers_off);
    RUN_TEST(test_off_rule_manual_off_and_sensor_offline);
    RUN_TEST(test_action_payload_carries_trusted_time_only);
    RUN_TEST(test_re01_no_storage_means_empty_and_no_write);
    RUN_TEST(test_re01_unreadable_storage_means_empty);
    RUN_TEST(test_re01_loads_stored_rules);
    RUN_TEST(test_sup05_safe_mode_skips_stored_rules);
    RUN_TEST(test_hysteresis_deadband_and_cooldown_60s);
    RUN_TEST(test_multi_metric_ble_packet_triggers_humidity_rule);
    RUN_TEST(test_manual_override_priority);
    RUN_TEST(test_cooling_override_spike_no_duplicate_heater_off);
    RUN_TEST(test_cooling_override_arms_300s_heater_lockout);
    RUN_TEST(test_metric_selects_value);
    RUN_TEST(test_humidity_rule_skipped_without_has_humidity);
    RUN_TEST(test_exact_device_match_only);
    RUN_TEST(test_json_round_trip_with_metric);
    RUN_TEST(test_invalid_metric_not_loaded);
    RUN_TEST(test_legacy_metric_inferred_and_persisted);
    RUN_TEST(test_re08_offline_reaction_per_sensor);
}
