/**
 * @file test_sensor_registry.c
 * @brief BA-01..04 / Q2 — the real firmware/main/sensor_registry.c against the in-memory storage stub.
 */
#include "test_harness.h"
#include "sensor_registry.h"
#include "storage.h"
#include "cJSON.h"
#include <math.h>

extern int64_t g_mock_esp_timer_us;
extern int g_mock_storage_save_count;
extern void mock_storage_set_rules(const char *json);

#define S 1000000LL

static void fresh(void)
{
    g_mock_esp_timer_us = 1000 * S;
    storage_remove(STORAGE_NAME_DEVICES);
    sensor_registry_init();
}

static void reboot(void) { (void)sensor_registry_load(); }

static void test_reg_empty_storage_is_empty(void)
{
    fresh();
    TEST_ASSERT_FALSE(sensor_registry_load());
    TEST_ASSERT_EQUAL_INT(0, sensor_registry_count());
}

static void test_reg_round_trip(void)
{
    fresh();
    TEST_ASSERT_TRUE(sensor_registry_add("s1", "aa:bb:cc:dd:ee:01", SENSOR_ORIGIN_LOCAL));
    TEST_ASSERT_TRUE(sensor_registry_add("s2", "", SENSOR_ORIGIN_CLOUD));
    sensor_registry_init();
    TEST_ASSERT_EQUAL_INT(0, sensor_registry_count());
    TEST_ASSERT_TRUE(sensor_registry_load());
    TEST_ASSERT_EQUAL_INT(2, sensor_registry_count());
    char mac[24];
    TEST_ASSERT_TRUE(sensor_registry_get_mac("s1", mac, sizeof(mac)));
    TEST_ASSERT_TRUE(strcmp(mac, "AA:BB:CC:DD:EE:01") == 0);
    TEST_ASSERT_TRUE(sensor_registry_get_mac("s2", mac, sizeof(mac)));
    TEST_ASSERT_TRUE(mac[0] == '\0');
    TEST_ASSERT_FALSE(sensor_registry_get_mac("nope", mac, sizeof(mac)));
}

static void test_reg_does_not_clobber_rules_store(void)
{
    fresh();
    mock_storage_set_rules("[{\"x\":1}]");
    TEST_ASSERT_TRUE(sensor_registry_add("s1", "", SENSOR_ORIGIN_LOCAL));
    char *r = storage_load(STORAGE_NAME_RULES, NULL, 0);
    TEST_ASSERT_TRUE(r != NULL);
    TEST_ASSERT_TRUE(strcmp(r, "[{\"x\":1}]") == 0);
    free(r);
}

static void test_reg_validation(void)
{
    fresh();
    char longid[40];
    memset(longid, 'a', 32); longid[32] = '\0';
    TEST_ASSERT_FALSE(sensor_registry_add("", "", SENSOR_ORIGIN_LOCAL));
    TEST_ASSERT_FALSE(sensor_registry_add(NULL, "", SENSOR_ORIGIN_LOCAL));
    TEST_ASSERT_FALSE(sensor_registry_add(longid, "", SENSOR_ORIGIN_LOCAL));
    longid[31] = '\0';
    TEST_ASSERT_TRUE(sensor_registry_add(longid, "", SENSOR_ORIGIN_LOCAL));   /* 31 chars ok */
    TEST_ASSERT_FALSE(sensor_registry_add("b1", "AA:BB:CC:DD:EE", SENSOR_ORIGIN_LOCAL));
    TEST_ASSERT_FALSE(sensor_registry_add("b2", "AA-BB-CC-DD-EE-01", SENSOR_ORIGIN_LOCAL));
    TEST_ASSERT_FALSE(sensor_registry_add("b3", "GG:BB:CC:DD:EE:01", SENSOR_ORIGIN_LOCAL));
    TEST_ASSERT_EQUAL_INT(1, sensor_registry_count());
}

static void test_reg_duplicate_mac_rejected(void)
{
    fresh();
    TEST_ASSERT_TRUE(sensor_registry_add("s1", "AA:BB:CC:DD:EE:01", SENSOR_ORIGIN_LOCAL));
    TEST_ASSERT_FALSE(sensor_registry_add("s2", "aa:bb:cc:dd:ee:01", SENSOR_ORIGIN_LOCAL));
    TEST_ASSERT_TRUE(sensor_registry_add("s1", "AA:BB:CC:DD:EE:01", SENSOR_ORIGIN_LOCAL)); /* same owner */
    TEST_ASSERT_EQUAL_INT(1, sensor_registry_count());
}

static void test_reg_capacity_17th_rejected(void)
{
    fresh();
    char id[16];
    for (int i = 0; i < SENSOR_REGISTRY_MAX; i++) {
        snprintf(id, sizeof(id), "d%d", i);
        TEST_ASSERT_TRUE(sensor_registry_add(id, "", SENSOR_ORIGIN_LOCAL));
    }
    TEST_ASSERT_FALSE(sensor_registry_add("d16", "", SENSOR_ORIGIN_LOCAL));
    TEST_ASSERT_EQUAL_INT(16, sensor_registry_count());
    TEST_ASSERT_TRUE(sensor_registry_add("d3", "AA:BB:CC:DD:EE:03", SENSOR_ORIGIN_LOCAL)); /* update ok */
}

static void test_reg_remove_persists(void)
{
    fresh();
    sensor_registry_add("s1", "", SENSOR_ORIGIN_LOCAL);
    sensor_registry_add("s2", "", SENSOR_ORIGIN_LOCAL);
    TEST_ASSERT_TRUE(sensor_registry_remove("s1"));
    TEST_ASSERT_FALSE(sensor_registry_remove("s1"));
    reboot();
    TEST_ASSERT_EQUAL_INT(1, sensor_registry_count());
    TEST_ASSERT_FALSE(sensor_registry_is_registered("s1"));
    TEST_ASSERT_TRUE(sensor_registry_is_registered("s2"));
}

static void test_resolve_mac_first_case_insensitive(void)
{
    fresh();
    char out[SENSOR_ID_LEN];
    sensor_registry_add("s1", "AA:BB:CC:DD:EE:01", SENSOR_ORIGIN_LOCAL);
    TEST_ASSERT_TRUE(sensor_registry_resolve("aa:bb:cc:dd:ee:01", "whatever", out, sizeof(out)));
    TEST_ASSERT_TRUE(strcmp(out, "s1") == 0);
    TEST_ASSERT_FALSE(sensor_registry_resolve("AA:BB:CC:DD:EE:99", "other", out, sizeof(out)));
    /* name equal to a MAC-bound id but different MAC must not match */
    TEST_ASSERT_FALSE(sensor_registry_resolve("AA:BB:CC:DD:EE:99", "s1", out, sizeof(out)));
}

static void test_resolve_name_binding_persists(void)
{
    fresh();
    char out[SENSOR_ID_LEN], mac[24];
    sensor_registry_add("room_a", "", SENSOR_ORIGIN_LOCAL);
    TEST_ASSERT_TRUE(sensor_registry_resolve("11:22:33:44:55:66", "room_a", out, sizeof(out)));
    TEST_ASSERT_TRUE(strcmp(out, "room_a") == 0);
    sensor_registry_get_mac("room_a", mac, sizeof(mac));
    TEST_ASSERT_TRUE(strcmp(mac, "11:22:33:44:55:66") == 0);
    reboot();
    sensor_registry_get_mac("room_a", mac, sizeof(mac));
    TEST_ASSERT_TRUE(strcmp(mac, "11:22:33:44:55:66") == 0);
    TEST_ASSERT_TRUE(sensor_registry_resolve("11:22:33:44:55:66", "", out, sizeof(out)));
}

static void test_resolve_no_rebinding_from_other_mac(void)
{
    fresh();
    char out[SENSOR_ID_LEN], mac[24];
    sensor_registry_add("room_a", "", SENSOR_ORIGIN_LOCAL);
    TEST_ASSERT_TRUE(sensor_registry_resolve("11:22:33:44:55:66", "room_a", out, sizeof(out)));
    TEST_ASSERT_FALSE(sensor_registry_resolve("66:55:44:33:22:11", "room_a", out, sizeof(out)));
    sensor_registry_get_mac("room_a", mac, sizeof(mac));
    TEST_ASSERT_TRUE(strcmp(mac, "11:22:33:44:55:66") == 0);
}

static void test_resolve_name_binding_needs_exact_id_and_valid_mac(void)
{
    fresh();
    char out[SENSOR_ID_LEN];
    sensor_registry_add("room_a", "", SENSOR_ORIGIN_LOCAL);
    TEST_ASSERT_FALSE(sensor_registry_resolve("11:22:33:44:55:66", "room_b", out, sizeof(out)));
    TEST_ASSERT_FALSE(sensor_registry_resolve("11:22:33:44:55:66", "ROOM_A", out, sizeof(out)));
    TEST_ASSERT_FALSE(sensor_registry_resolve("garbage", "room_a", out, sizeof(out)));
    TEST_ASSERT_FALSE(sensor_registry_resolve(NULL, "room_a", out, sizeof(out)));
}

static cJSON *parse(const char *s) { return cJSON_Parse(s); }

static void test_cloud_merge_keeps_local_removes_absent_cloud(void)
{
    fresh();
    sensor_registry_add("loc", "AA:BB:CC:DD:EE:01", SENSOR_ORIGIN_LOCAL);
    sensor_registry_add("c_old", "", SENSOR_ORIGIN_CLOUD);
    sensor_registry_add("c_keep", "", SENSOR_ORIGIN_CLOUD);
    cJSON *l = parse("{\"devices\":[{\"device_id\":\"c_keep\",\"mac_address\":\"AA:BB:CC:DD:EE:02\"},"
                     "{\"id\":\"c_new\",\"mac\":\"\"}],\"updated_at\":5}");
    TEST_ASSERT_EQUAL_INT(2, sensor_registry_apply_cloud_list(l));
    cJSON_Delete(l);
    TEST_ASSERT_TRUE(sensor_registry_is_registered("loc"));
    TEST_ASSERT_FALSE(sensor_registry_is_registered("c_old"));
    TEST_ASSERT_TRUE(sensor_registry_is_registered("c_keep"));
    TEST_ASSERT_TRUE(sensor_registry_is_registered("c_new"));
    TEST_ASSERT_EQUAL_INT(3, sensor_registry_count());
}

static void test_cloud_empty_incoming_mac_keeps_bound_and_empty_list_clears_cloud(void)
{
    fresh();
    char mac[24];
    sensor_registry_add("loc", "", SENSOR_ORIGIN_LOCAL);
    sensor_registry_add("c1", "AA:BB:CC:DD:EE:01", SENSOR_ORIGIN_CLOUD);
    cJSON *l = parse("[{\"device_id\":\"c1\",\"mac_address\":\"\"}]");
    TEST_ASSERT_EQUAL_INT(1, sensor_registry_apply_cloud_list(l));
    cJSON_Delete(l);
    sensor_registry_get_mac("c1", mac, sizeof(mac));
    TEST_ASSERT_TRUE(strcmp(mac, "AA:BB:CC:DD:EE:01") == 0);
    l = parse("[]");
    TEST_ASSERT_EQUAL_INT(0, sensor_registry_apply_cloud_list(l));
    cJSON_Delete(l);
    TEST_ASSERT_FALSE(sensor_registry_is_registered("c1"));
    TEST_ASSERT_TRUE(sensor_registry_is_registered("loc"));
}

static void test_cloud_origin_survives_reload(void)
{
    fresh();
    sensor_registry_add("loc", "", SENSOR_ORIGIN_LOCAL);
    cJSON *l = parse("{\"devices\":[{\"device_id\":\"c1\"}]}");
    TEST_ASSERT_EQUAL_INT(1, sensor_registry_apply_cloud_list(l));
    cJSON_Delete(l);
    reboot();
    TEST_ASSERT_EQUAL_INT(2, sensor_registry_count());
    l = parse("[]");   /* cloud entry must still be cloud-origin: removed; local kept */
    TEST_ASSERT_EQUAL_INT(0, sensor_registry_apply_cloud_list(l));
    cJSON_Delete(l);
    TEST_ASSERT_FALSE(sensor_registry_is_registered("c1"));
    TEST_ASSERT_TRUE(sensor_registry_is_registered("loc"));
}

static void test_cloud_invalid_list_changes_nothing(void)
{
    fresh();
    sensor_registry_add("c1", "AA:BB:CC:DD:EE:01", SENSOR_ORIGIN_CLOUD);
    int saves = g_mock_storage_save_count;
    const char *bad[] = {
        "{\"foo\":1}", "5", "\"x\"",
        "[{\"device_id\":\"ok\"},{\"device_id\":\"\"}]",
        "[{\"device_id\":\"ok\"},{\"mac_address\":\"AA:BB:CC:DD:EE:05\"}]",
        "[{\"device_id\":\"ok\",\"mac_address\":\"bogus\"}]",
    };
    for (size_t i = 0; i < sizeof(bad) / sizeof(bad[0]); i++) {
        cJSON *l = parse(bad[i]);
        TEST_ASSERT_EQUAL_INT(-1, sensor_registry_apply_cloud_list(l));
        cJSON_Delete(l);
    }
    TEST_ASSERT_EQUAL_INT(-1, sensor_registry_apply_cloud_list(NULL));
    TEST_ASSERT_EQUAL_INT(1, sensor_registry_count());
    TEST_ASSERT_TRUE(sensor_registry_is_registered("c1"));
    TEST_ASSERT_FALSE(sensor_registry_is_registered("ok"));
    TEST_ASSERT_EQUAL_INT(saves, g_mock_storage_save_count);
}

static void test_cloud_mac_conflict_with_local_rolls_back(void)
{
    fresh();
    sensor_registry_add("loc", "AA:BB:CC:DD:EE:01", SENSOR_ORIGIN_LOCAL);
    sensor_registry_add("c1", "", SENSOR_ORIGIN_CLOUD);
    cJSON *l = parse("[{\"device_id\":\"c1\",\"mac_address\":\"AA:BB:CC:DD:EE:01\"}]");
    TEST_ASSERT_EQUAL_INT(1, sensor_registry_apply_cloud_list(l));   /* applied without the MAC */
    cJSON_Delete(l);
    TEST_ASSERT_EQUAL_INT(2, sensor_registry_count());
    char mac[24];
    sensor_registry_get_mac("c1", mac, sizeof(mac));
    TEST_ASSERT_TRUE(mac[0] == '\0');
    sensor_registry_get_mac("loc", mac, sizeof(mac));
    TEST_ASSERT_TRUE(strcmp(mac, "AA:BB:CC:DD:EE:01") == 0);
}


static int apply(const char *json)
{
    cJSON *l = cJSON_Parse(json);
    int r = sensor_registry_apply_cloud_list(l);
    cJSON_Delete(l);
    return r;
}

static void test_cloud_listed_id_existing_local_becomes_cloud(void)
{
    fresh();
    char mac[24];
    sensor_registry_add("s1", "AA:BB:CC:DD:EE:01", SENSOR_ORIGIN_LOCAL);
    TEST_ASSERT_EQUAL_INT(1, apply("[{\"device_id\":\"s1\",\"mac_address\":\"AA:BB:CC:DD:EE:01\"}]"));
    TEST_ASSERT_EQUAL_INT(0, apply("[]"));              /* now cloud-origin: removed */
    TEST_ASSERT_FALSE(sensor_registry_is_registered("s1"));
    sensor_registry_add("s2", "AA:BB:CC:DD:EE:02", SENSOR_ORIGIN_LOCAL);
    TEST_ASSERT_EQUAL_INT(1, apply("[{\"device_id\":\"s2\",\"mac_address\":\"\"}]"));
    sensor_registry_get_mac("s2", mac, sizeof(mac));
    TEST_ASSERT_TRUE(strcmp(mac, "AA:BB:CC:DD:EE:02") == 0);
    TEST_ASSERT_EQUAL_INT(1, apply("[{\"device_id\":\"s2\",\"mac_address\":\"AA:BB:CC:DD:EE:09\"}]"));
    sensor_registry_get_mac("s2", mac, sizeof(mac));
    TEST_ASSERT_TRUE(strcmp(mac, "AA:BB:CC:DD:EE:09") == 0);
}

static void test_cloud_mac_moves_from_removed_or_renamed_entry(void)
{
    fresh();
    sensor_registry_add("old", "AA:BB:CC:DD:EE:01", SENSOR_ORIGIN_CLOUD);
    TEST_ASSERT_EQUAL_INT(1, apply("[{\"device_id\":\"new\",\"mac_address\":\"AA:BB:CC:DD:EE:01\"}]"));
    TEST_ASSERT_FALSE(sensor_registry_is_registered("old"));
    char out[SENSOR_ID_LEN];
    TEST_ASSERT_TRUE(sensor_registry_resolve("AA:BB:CC:DD:EE:01", "", out, sizeof(out)));
    TEST_ASSERT_TRUE(strcmp(out, "new") == 0);
}

static void test_cloud_mac_swap_and_local_holder(void)
{
    fresh();
    char mac[24];
    sensor_registry_add("a", "AA:BB:CC:DD:EE:01", SENSOR_ORIGIN_CLOUD);
    sensor_registry_add("b", "AA:BB:CC:DD:EE:02", SENSOR_ORIGIN_CLOUD);
    TEST_ASSERT_EQUAL_INT(2, apply("[{\"device_id\":\"a\",\"mac_address\":\"AA:BB:CC:DD:EE:02\"},"
                                   "{\"device_id\":\"b\",\"mac_address\":\"AA:BB:CC:DD:EE:01\"}]"));
    sensor_registry_get_mac("a", mac, sizeof(mac));
    TEST_ASSERT_TRUE(strcmp(mac, "AA:BB:CC:DD:EE:02") == 0);
    sensor_registry_add("loc", "AA:BB:CC:DD:EE:03", SENSOR_ORIGIN_LOCAL);
    TEST_ASSERT_EQUAL_INT(1, apply("[{\"device_id\":\"a\",\"mac_address\":\"AA:BB:CC:DD:EE:03\"}]"));
    TEST_ASSERT_FALSE(sensor_registry_is_registered("b"));          /* absent cloud entry removed */
    sensor_registry_get_mac("loc", mac, sizeof(mac));
    TEST_ASSERT_TRUE(strcmp(mac, "AA:BB:CC:DD:EE:03") == 0);
    TEST_ASSERT_EQUAL_INT(1, apply("[{\"device_id\":null,\"id\":\"k\",\"mac_address\":\"\",\"mac\":\"AA:BB:CC:DD:EE:07\"}]"));
    sensor_registry_get_mac("k", mac, sizeof(mac));
    TEST_ASSERT_TRUE(strcmp(mac, "AA:BB:CC:DD:EE:07") == 0);
}

static void test_cloud_key_variants_and_nulls(void)
{
    fresh();
    char mac[24];
    TEST_ASSERT_EQUAL_INT(3, apply("{\"devices\":[{\"id\":\"k1\",\"mac\":\"aa:bb:cc:dd:ee:01\"},"
                                   "{\"device_id\":\"k2\",\"mac_address\":null},{\"device_id\":\"k3\"}]}"));
    sensor_registry_get_mac("k1", mac, sizeof(mac));
    TEST_ASSERT_TRUE(strcmp(mac, "AA:BB:CC:DD:EE:01") == 0);
    /* repeated id in one list and a full table of 16 listed entries */
    TEST_ASSERT_EQUAL_INT(2, apply("[{\"device_id\":\"k1\"},{\"device_id\":\"k1\",\"mac_address\":\"AA:BB:CC:DD:EE:01\"}]"));
    char big[1024] = "[";
    for (int i = 0; i < 16; i++) {
        char it[64];
        snprintf(it, sizeof(it), "%s{\"device_id\":\"x%d\"}", i ? "," : "", i);
        strcat(big, it);
    }
    strcat(big, "]");
    TEST_ASSERT_EQUAL_INT(16, apply(big));
}

static void test_offline_once_per_episode_and_online_transition(void)
{
    fresh();
    char ids[4][SENSOR_ID_LEN];
    sensor_registry_add("s1", "", SENSOR_ORIGIN_LOCAL);
    g_mock_esp_timer_us += 60 * S;                       /* exactly 60 s: not yet */
    TEST_ASSERT_EQUAL_INT(0, sensor_registry_poll_offline(ids, 4));
    g_mock_esp_timer_us += 1;                            /* > 60 s */
    TEST_ASSERT_EQUAL_INT(1, sensor_registry_poll_offline(ids, 4));
    TEST_ASSERT_TRUE(strcmp(ids[0], "s1") == 0);
    g_mock_esp_timer_us += 100 * S;
    TEST_ASSERT_EQUAL_INT(0, sensor_registry_poll_offline(ids, 4));   /* once per episode */
    TEST_ASSERT_TRUE(sensor_registry_mark_seen("s1"));                /* offline -> online */
    TEST_ASSERT_FALSE(sensor_registry_mark_seen("s1"));               /* already online */
    TEST_ASSERT_FALSE(sensor_registry_mark_seen("ghost"));
    g_mock_esp_timer_us += 61 * S;
    TEST_ASSERT_EQUAL_INT(1, sensor_registry_poll_offline(ids, 4));   /* new episode */
}

static void test_offline_removed_not_reported_and_loaded_counts_as_seen(void)
{
    fresh();
    char ids[4][SENSOR_ID_LEN];
    sensor_registry_add("s1", "", SENSOR_ORIGIN_LOCAL);
    sensor_registry_add("s2", "", SENSOR_ORIGIN_LOCAL);
    g_mock_esp_timer_us += 50 * S;
    sensor_registry_remove("s1");
    reboot();                                            /* loaded at t+50 */
    g_mock_esp_timer_us += 30 * S;                       /* 30 s since load */
    TEST_ASSERT_EQUAL_INT(0, sensor_registry_poll_offline(ids, 4));
    g_mock_esp_timer_us += 31 * S;
    TEST_ASSERT_EQUAL_INT(1, sensor_registry_poll_offline(ids, 4));
    TEST_ASSERT_TRUE(strcmp(ids[0], "s2") == 0);
}

/* GOAL-009/018: a load early in boot gives every sensor a full 60 s from that load, no less. */
static void test_offline_early_boot_load_counts_from_load(void)
{
    fresh();
    char ids[4][SENSOR_ID_LEN];
    sensor_registry_add("s1", "", SENSOR_ORIGIN_LOCAL);
    sensor_registry_add("s2", "", SENSOR_ORIGIN_LOCAL);
    g_mock_esp_timer_us = 1 * S;
    reboot();                                            /* loaded 1 s after reset */
    g_mock_esp_timer_us = 61 * S;                        /* exactly 60 s since load */
    TEST_ASSERT_EQUAL_INT(0, sensor_registry_poll_offline(ids, 4));
    sensor_registry_mark_seen("s2");
    g_mock_esp_timer_us += 1;
    TEST_ASSERT_EQUAL_INT(1, sensor_registry_poll_offline(ids, 4));
    TEST_ASSERT_TRUE(strcmp(ids[0], "s1") == 0);
    TEST_ASSERT_EQUAL_INT(0, sensor_registry_poll_offline(ids, 4));
}

static void test_offline_respects_max(void)
{
    fresh();
    char ids[1][SENSOR_ID_LEN];
    sensor_registry_add("a", "", SENSOR_ORIGIN_LOCAL);
    sensor_registry_add("b", "", SENSOR_ORIGIN_LOCAL);
    g_mock_esp_timer_us += 61 * S;
    TEST_ASSERT_EQUAL_INT(1, sensor_registry_poll_offline(ids, 1));
    TEST_ASSERT_EQUAL_INT(1, sensor_registry_poll_offline(ids, 1));
    TEST_ASSERT_EQUAL_INT(0, sensor_registry_poll_offline(ids, 1));
}

static void test_discovered_cap_and_eviction(void)
{
    fresh();
    char mac[24];
    for (int i = 0; i < 16; i++) {
        snprintf(mac, sizeof(mac), "AA:BB:CC:DD:EE:%02X", i);
        sensor_registry_note_discovered(mac, "n", -50, 20.0f, false, 0);
    }
    TEST_ASSERT_EQUAL_INT(16, sensor_registry_discovered_count());
    /* refresh entry 0 so entry 1 is now the oldest */
    sensor_registry_note_discovered("AA:BB:CC:DD:EE:00", "n", -40, 21.0f, true, 55.0f);
    TEST_ASSERT_EQUAL_INT(16, sensor_registry_discovered_count());
    sensor_registry_note_discovered("AA:BB:CC:DD:EE:FF", "new", -60, 22.0f, false, 0);
    TEST_ASSERT_EQUAL_INT(16, sensor_registry_discovered_count());
    cJSON *j = sensor_registry_discovered_json();
    TEST_ASSERT_TRUE(cJSON_IsArray(j));
    bool has_new = false, has_1 = false, has_0 = false;
    const cJSON *it;
    cJSON_ArrayForEach(it, j) {
        const char *m = cJSON_GetObjectItem(it, "mac_address")->valuestring;
        if (!strcmp(m, "AA:BB:CC:DD:EE:FF")) has_new = true;
        if (!strcmp(m, "AA:BB:CC:DD:EE:01")) has_1 = true;
        if (!strcmp(m, "AA:BB:CC:DD:EE:00")) {
            has_0 = true;
            TEST_ASSERT_TRUE(cJSON_GetObjectItem(it, "humidity") != NULL);
            TEST_ASSERT_EQUAL_INT(-40, cJSON_GetObjectItem(it, "rssi")->valueint);
        }
    }
    cJSON_Delete(j);
    TEST_ASSERT_TRUE(has_new);
    TEST_ASSERT_FALSE(has_1);
    TEST_ASSERT_TRUE(has_0);
}

static void test_discovered_json_fields_and_humidity_omitted(void)
{
    fresh();
    sensor_registry_note_discovered("aa:bb:cc:dd:ee:01", "thermo", -70, 23.5f, false, 0);
    sensor_registry_note_discovered("AA:BB:CC:DD:EE:01", "thermo", -65, 24.5f, false, 0);   /* update */
    TEST_ASSERT_EQUAL_INT(1, sensor_registry_discovered_count());
    sensor_registry_note_discovered("bad mac", "x", 0, 0, false, 0);
    TEST_ASSERT_EQUAL_INT(1, sensor_registry_discovered_count());
    cJSON *j = sensor_registry_discovered_json();
    const cJSON *o = cJSON_GetArrayItem(j, 0);
    TEST_ASSERT_TRUE(o != NULL);
    TEST_ASSERT_TRUE(strcmp(cJSON_GetObjectItem(o, "mac_address")->valuestring, "AA:BB:CC:DD:EE:01") == 0);
    TEST_ASSERT_TRUE(strcmp(cJSON_GetObjectItem(o, "name")->valuestring, "thermo") == 0);
    TEST_ASSERT_EQUAL_INT(-65, cJSON_GetObjectItem(o, "rssi")->valueint);
    TEST_ASSERT_TRUE(cJSON_GetObjectItem(o, "temperature")->valuedouble > 24.4);
    TEST_ASSERT_TRUE(cJSON_GetObjectItem(o, "humidity") == NULL);
    cJSON_Delete(j);
}

static void test_discovered_exclusion_and_removal_on_register(void)
{
    fresh();
    sensor_registry_note_discovered("AA:BB:CC:DD:EE:01", "n", -50, 20.0f, false, 0);
    sensor_registry_note_discovered("AA:BB:CC:DD:EE:02", "n", -50, 20.0f, false, 0);
    TEST_ASSERT_EQUAL_INT(2, sensor_registry_discovered_count());
    sensor_registry_add("s1", "aa:bb:cc:dd:ee:01", SENSOR_ORIGIN_LOCAL);
    TEST_ASSERT_EQUAL_INT(1, sensor_registry_discovered_count());
    sensor_registry_note_discovered("AA:BB:CC:DD:EE:01", "n", -50, 20.0f, false, 0);   /* registered: ignored */
    TEST_ASSERT_EQUAL_INT(1, sensor_registry_discovered_count());
    /* name binding and cloud list also remove it */
    sensor_registry_add("s2", "", SENSOR_ORIGIN_LOCAL);
    char out[SENSOR_ID_LEN];
    TEST_ASSERT_TRUE(sensor_registry_resolve("AA:BB:CC:DD:EE:02", "s2", out, sizeof(out)));
    TEST_ASSERT_EQUAL_INT(0, sensor_registry_discovered_count());
    sensor_registry_note_discovered("AA:BB:CC:DD:EE:03", "n", -50, 20.0f, false, 0);
    cJSON *l = parse("[{\"device_id\":\"c1\",\"mac_address\":\"AA:BB:CC:DD:EE:03\"}]");
    TEST_ASSERT_EQUAL_INT(1, sensor_registry_apply_cloud_list(l));
    cJSON_Delete(l);
    TEST_ASSERT_EQUAL_INT(0, sensor_registry_discovered_count());
}

/* ── TASK-002: cloud list x local entries, systematic scenarios ─────────────── */

static void add_locals(int n, bool with_mac)
{
    char id[16], mac[24];
    for (int i = 0; i < n; i++) {
        snprintf(id, sizeof(id), "l%d", i);
        snprintf(mac, sizeof(mac), "AA:BB:CC:DD:EE:%02X", i);
        TEST_ASSERT_TRUE(sensor_registry_add(id, with_mac ? mac : "", SENSOR_ORIGIN_LOCAL));
    }
}

static bool locals_intact(int n, bool with_mac)
{
    char id[16], want[24], mac[24];
    for (int i = 0; i < n; i++) {
        snprintf(id, sizeof(id), "l%d", i);
        snprintf(want, sizeof(want), "AA:BB:CC:DD:EE:%02X", i);
        if (!sensor_registry_get_mac(id, mac, sizeof(mac))) return false;
        if (strcmp(mac, with_mac ? want : "") != 0) return false;
    }
    return true;
}

static void test_cloud_locals_near_full_and_full(void)
{
    fresh();
    add_locals(15, true);
    TEST_ASSERT_EQUAL_INT(1, apply("{\"devices\":[{\"device_id\":\"c1\",\"mac_address\":\"AA:BB:CC:DD:EE:40\"}],\"updated_at\":1}"));
    TEST_ASSERT_EQUAL_INT(16, sensor_registry_count());
    TEST_ASSERT_EQUAL_INT(1, apply("[{\"device_id\":\"c2\",\"mac_address\":null}]"));   /* c1 removed, c2 fits */
    TEST_ASSERT_FALSE(sensor_registry_is_registered("c1"));
    TEST_ASSERT_TRUE(sensor_registry_is_registered("c2"));
    TEST_ASSERT_EQUAL_INT(0, apply("[]"));
    TEST_ASSERT_EQUAL_INT(15, sensor_registry_count());
    TEST_ASSERT_TRUE(locals_intact(15, true));

    fresh();
    add_locals(16, false);
    /* listed id already present (a local entry): fits, becomes cloud */
    TEST_ASSERT_EQUAL_INT(1, apply("[{\"device_id\":\"l3\",\"mac_address\":\"aa:bb:cc:dd:ee:33\"}]"));
    TEST_ASSERT_EQUAL_INT(16, sensor_registry_count());
    /* a new id cannot fit without evicting a local entry: it is skipped, the list still applies */
    TEST_ASSERT_EQUAL_INT(1, apply("[{\"device_id\":\"l3\"},{\"device_id\":\"new\"}]"));   /* only l3 applied */
    TEST_ASSERT_EQUAL_INT(16, sensor_registry_count());
    TEST_ASSERT_FALSE(sensor_registry_is_registered("new"));
    TEST_ASSERT_TRUE(sensor_registry_is_registered("l3"));
}

static void test_cloud_full_of_locals_new_item_does_not_fail_list(void)
{
    fresh();
    add_locals(16, true);
    /* not -1: the list is valid; the entry is skipped for lack of room, so 0 applied */
    TEST_ASSERT_EQUAL_INT(0, apply("{\"devices\":[{\"device_id\":\"cloud_new\",\"mac_address\":\"AA:BB:CC:DD:EE:77\"}],\"updated_at\":3}"));
    TEST_ASSERT_EQUAL_INT(16, sensor_registry_count());
    TEST_ASSERT_TRUE(locals_intact(16, true));
    TEST_ASSERT_FALSE(sensor_registry_is_registered("cloud_new"));
    TEST_ASSERT_EQUAL_INT(0, apply("[{\"id\":\"cloud_new2\",\"mac\":\"\"}]"));
    TEST_ASSERT_TRUE(locals_intact(16, true));
    /* once a local entry is removed, the same retained list fits */
    TEST_ASSERT_TRUE(sensor_registry_remove("l15"));
    TEST_ASSERT_EQUAL_INT(1, apply("[{\"device_id\":\"cloud_new\",\"mac_address\":\"AA:BB:CC:DD:EE:77\"}]"));
    TEST_ASSERT_TRUE(sensor_registry_is_registered("cloud_new"));
    TEST_ASSERT_TRUE(locals_intact(15, true));
    reboot();
    TEST_ASSERT_EQUAL_INT(16, sensor_registry_count());
}

static void test_cloud_mixed_key_forms(void)
{
    fresh();
    char mac[24];
    sensor_registry_add("loc", "AA:BB:CC:DD:EE:01", SENSOR_ORIGIN_LOCAL);
    TEST_ASSERT_EQUAL_INT(1, apply("[{\"device_id\":\"\",\"id\":\"c1\",\"mac_address\":null,\"mac\":\"aa:bb:cc:dd:ee:02\"}]"));
    sensor_registry_get_mac("c1", mac, sizeof(mac));
    TEST_ASSERT_TRUE(strcmp(mac, "AA:BB:CC:DD:EE:02") == 0);
    TEST_ASSERT_EQUAL_INT(1, apply("{\"devices\":[{\"id\":\"c1\",\"mac_address\":\"AA:BB:CC:DD:EE:02\"}]}"));
    TEST_ASSERT_EQUAL_INT(1, apply("{\"devices\":[{\"device_id\":\"c1\",\"mac\":\"\"}],\"updated_at\":1}"));
    sensor_registry_get_mac("c1", mac, sizeof(mac));
    TEST_ASSERT_TRUE(strcmp(mac, "AA:BB:CC:DD:EE:02") == 0);
    TEST_ASSERT_EQUAL_INT(2, sensor_registry_count());
}

static void test_cloud_full_of_locals_listed_mac_already_local(void)
{
    fresh();
    add_locals(16, true);
    /* the cloud lists, under its own id, a sensor already registered locally by MAC */
    TEST_ASSERT_EQUAL_INT(0, apply("{\"devices\":[{\"device_id\":\"cloud_x\",\"mac_address\":\"aa:bb:cc:dd:ee:05\"}],\"updated_at\":7}"));
    TEST_ASSERT_FALSE(sensor_registry_is_registered("cloud_x"));
    TEST_ASSERT_EQUAL_INT(16, sensor_registry_count());
    TEST_ASSERT_TRUE(locals_intact(16, true));
    char out[SENSOR_ID_LEN];
    TEST_ASSERT_TRUE(sensor_registry_resolve("AA:BB:CC:DD:EE:05", "", out, sizeof(out)));
    TEST_ASSERT_TRUE(strcmp(out, "l5") == 0);
}

static void test_cloud_listed_entry_keeps_own_mac_when_new_one_is_local(void)
{
    fresh();
    char mac[24];
    sensor_registry_add("loc1", "AA:BB:CC:DD:EE:01", SENSOR_ORIGIN_LOCAL);
    sensor_registry_add("loc2", "AA:BB:CC:DD:EE:02", SENSOR_ORIGIN_LOCAL);
    sensor_registry_add("c1", "AA:BB:CC:DD:EE:03", SENSOR_ORIGIN_CLOUD);
    /* loc1 listed with loc2's MAC; c1 listed with loc2's MAC too would be a duplicate, use loc1's */
    TEST_ASSERT_EQUAL_INT(1, apply("[{\"device_id\":\"loc1\",\"mac_address\":\"AA:BB:CC:DD:EE:02\"}]"));
    sensor_registry_get_mac("loc1", mac, sizeof(mac));
    TEST_ASSERT_TRUE(strcmp(mac, "AA:BB:CC:DD:EE:01") == 0);          /* keeps its own MAC */
    sensor_registry_get_mac("loc2", mac, sizeof(mac));
    TEST_ASSERT_TRUE(strcmp(mac, "AA:BB:CC:DD:EE:02") == 0);
    TEST_ASSERT_FALSE(sensor_registry_is_registered("c1"));

    fresh();
    sensor_registry_add("loc", "AA:BB:CC:DD:EE:01", SENSOR_ORIGIN_LOCAL);
    sensor_registry_add("c1", "AA:BB:CC:DD:EE:03", SENSOR_ORIGIN_CLOUD);
    TEST_ASSERT_EQUAL_INT(1, apply("[{\"device_id\":\"c1\",\"mac_address\":\"AA:BB:CC:DD:EE:01\"}]"));
    sensor_registry_get_mac("c1", mac, sizeof(mac));
    TEST_ASSERT_TRUE(strcmp(mac, "AA:BB:CC:DD:EE:03") == 0);          /* bound MAC kept */
    sensor_registry_get_mac("loc", mac, sizeof(mac));
    TEST_ASSERT_TRUE(strcmp(mac, "AA:BB:CC:DD:EE:01") == 0);
}

static void test_cloud_local_move_cancelled_keeps_mac_any_order(void)
{
    const char *lists[] = {
        "[{\"device_id\":\"loc1\",\"mac_address\":\"AA:BB:CC:DD:EE:02\"},{\"device_id\":\"c\",\"mac_address\":\"AA:BB:CC:DD:EE:01\"}]",
        "[{\"device_id\":\"c\",\"mac_address\":\"AA:BB:CC:DD:EE:01\"},{\"device_id\":\"loc1\",\"mac_address\":\"AA:BB:CC:DD:EE:02\"}]",
    };
    for (int i = 0; i < 2; i++) {
        fresh();
        char mac[24];
        sensor_registry_add("loc1", "AA:BB:CC:DD:EE:01", SENSOR_ORIGIN_LOCAL);
        sensor_registry_add("loc2", "AA:BB:CC:DD:EE:02", SENSOR_ORIGIN_LOCAL);
        /* loc1 cannot take loc2's MAC, so it does not give up its own to c */
        TEST_ASSERT_EQUAL_INT(2, apply(lists[i]));
        sensor_registry_get_mac("loc1", mac, sizeof(mac));
        TEST_ASSERT_TRUE(strcmp(mac, "AA:BB:CC:DD:EE:01") == 0);
        sensor_registry_get_mac("loc2", mac, sizeof(mac));
        TEST_ASSERT_TRUE(strcmp(mac, "AA:BB:CC:DD:EE:02") == 0);
        sensor_registry_get_mac("c", mac, sizeof(mac));
        TEST_ASSERT_TRUE(mac[0] == '\0');
    }
}

static void test_cloud_mac_held_by_listed_entry_with_empty_mac(void)
{
    fresh();
    char mac[24];
    sensor_registry_add("loc", "AA:BB:CC:DD:EE:01", SENSOR_ORIGIN_LOCAL);
    sensor_registry_add("c1", "AA:BB:CC:DD:EE:02", SENSOR_ORIGIN_CLOUD);
    /* local holder listed with "": it keeps its MAC, the claimant gets none */
    TEST_ASSERT_EQUAL_INT(2, apply("[{\"device_id\":\"loc\",\"mac_address\":\"\"},{\"device_id\":\"d\",\"mac_address\":\"AA:BB:CC:DD:EE:01\"}]"));
    sensor_registry_get_mac("loc", mac, sizeof(mac));
    TEST_ASSERT_TRUE(strcmp(mac, "AA:BB:CC:DD:EE:01") == 0);
    sensor_registry_get_mac("d", mac, sizeof(mac));
    TEST_ASSERT_TRUE(mac[0] == '\0');

    fresh();
    sensor_registry_add("loc", "AA:BB:CC:DD:EE:01", SENSOR_ORIGIN_LOCAL);
    sensor_registry_add("c1", "AA:BB:CC:DD:EE:02", SENSOR_ORIGIN_CLOUD);
    /* cloud holder listed with "": the explicit cloud assignment of its MAC to another id wins */
    TEST_ASSERT_EQUAL_INT(2, apply("[{\"device_id\":\"c1\",\"mac_address\":\"\"},{\"device_id\":\"d\",\"mac_address\":\"AA:BB:CC:DD:EE:02\"}]"));
    sensor_registry_get_mac("d", mac, sizeof(mac));
    TEST_ASSERT_TRUE(strcmp(mac, "AA:BB:CC:DD:EE:02") == 0);
    sensor_registry_get_mac("c1", mac, sizeof(mac));
    TEST_ASSERT_TRUE(mac[0] == '\0');
    TEST_ASSERT_TRUE(sensor_registry_is_registered("loc"));
}

static void test_cloud_same_id_same_mac_as_local_and_unchanged_apply(void)
{
    fresh();
    char mac[24];
    sensor_registry_add("loc", "AA:BB:CC:DD:EE:01", SENSOR_ORIGIN_LOCAL);
    sensor_registry_add("keep", "", SENSOR_ORIGIN_LOCAL);
    TEST_ASSERT_EQUAL_INT(1, apply("[{\"device_id\":\"loc\",\"mac_address\":\"aa:bb:cc:dd:ee:01\"}]"));
    sensor_registry_get_mac("loc", mac, sizeof(mac));
    TEST_ASSERT_TRUE(strcmp(mac, "AA:BB:CC:DD:EE:01") == 0);
    /* identical retained list redelivered: same result, storage not rewritten */
    int saves = g_mock_storage_save_count;
    TEST_ASSERT_EQUAL_INT(1, apply("{\"devices\":[{\"device_id\":\"loc\",\"mac_address\":\"AA:BB:CC:DD:EE:01\"}],\"updated_at\":9}"));
    TEST_ASSERT_EQUAL_INT(1, apply("[{\"device_id\":\"loc\",\"mac_address\":\"\"}]"));
    TEST_ASSERT_EQUAL_INT(1, apply("[{\"device_id\":\"loc\",\"mac_address\":null}]"));
    TEST_ASSERT_EQUAL_INT(saves, g_mock_storage_save_count);
    TEST_ASSERT_EQUAL_INT(2, sensor_registry_count());
    TEST_ASSERT_TRUE(sensor_registry_is_registered("keep"));
}

static void test_cloud_empty_list_with_only_locals(void)
{
    fresh();
    add_locals(3, true);
    sensor_registry_add("nomac", "", SENSOR_ORIGIN_LOCAL);
    int saves = g_mock_storage_save_count;
    TEST_ASSERT_EQUAL_INT(0, apply("[]"));
    TEST_ASSERT_EQUAL_INT(0, apply("{\"devices\":[],\"updated_at\":3}"));
    TEST_ASSERT_EQUAL_INT(saves, g_mock_storage_save_count);         /* nothing to change */
    TEST_ASSERT_EQUAL_INT(4, sensor_registry_count());
    TEST_ASSERT_TRUE(locals_intact(3, true));
    TEST_ASSERT_EQUAL_INT(-1, apply(""));                               /* zero-length payload */
    TEST_ASSERT_EQUAL_INT(-1, apply("[{\"device_id\":\"c\",\"mac_address\":\"AA-BB-CC-DD-EE-01\"}]"));
    TEST_ASSERT_EQUAL_INT(4, sensor_registry_count());
}

static void test_cloud_with_locals_loaded_from_storage(void)
{
    fresh();
    char mac[24];
    /* origin missing -> local; empty MAC; lower-case MAC */
    TEST_ASSERT_TRUE(storage_save(STORAGE_NAME_DEVICES,
        "[{\"device_id\":\"a\",\"mac_address\":\"\"},"
        "{\"device_id\":\"b\",\"mac_address\":\"aa:bb:cc:dd:ee:0b\",\"origin\":\"local\"},"
        "{\"device_id\":\"c\",\"mac_address\":\"AA:BB:CC:DD:EE:0C\",\"origin\":\"cloud\"}]"));
    TEST_ASSERT_TRUE(sensor_registry_load());
    TEST_ASSERT_EQUAL_INT(3, sensor_registry_count());
    TEST_ASSERT_EQUAL_INT(1, apply("[{\"device_id\":\"n\",\"mac_address\":\"AA:BB:CC:DD:EE:0B\"}]"));
    TEST_ASSERT_TRUE(sensor_registry_is_registered("a"));
    TEST_ASSERT_TRUE(sensor_registry_is_registered("b"));
    TEST_ASSERT_FALSE(sensor_registry_is_registered("c"));
    sensor_registry_get_mac("b", mac, sizeof(mac));
    TEST_ASSERT_TRUE(strcmp(mac, "AA:BB:CC:DD:EE:0B") == 0);
    TEST_ASSERT_EQUAL_INT(1, apply("[{\"device_id\":\"a\",\"mac_address\":\"AA:BB:CC:DD:EE:0C\"}]"));
    reboot();
    TEST_ASSERT_TRUE(sensor_registry_is_registered("b"));
    TEST_ASSERT_TRUE(sensor_registry_is_registered("a"));
    TEST_ASSERT_FALSE(sensor_registry_is_registered("n"));
    sensor_registry_get_mac("a", mac, sizeof(mac));
    TEST_ASSERT_TRUE(strcmp(mac, "AA:BB:CC:DD:EE:0C") == 0);
    sensor_registry_remove("b");
    TEST_ASSERT_EQUAL_INT(0, apply("[]"));                              /* a is now cloud */
    TEST_ASSERT_EQUAL_INT(0, sensor_registry_count());
}

static void test_cloud_in_list_duplicate_mac_first_claimant_wins(void)
{
    fresh();
    char mac[24];
    sensor_registry_add("loc", "AA:BB:CC:DD:EE:01", SENSOR_ORIGIN_LOCAL);
    sensor_registry_add("c_old", "", SENSOR_ORIGIN_CLOUD);
    sensor_registry_add("y", "AA:BB:CC:DD:EE:09", SENSOR_ORIGIN_CLOUD);
    /* x and y both claim ...:07 (y in lower case): x is first and wins; y is not applied and
     * keeps its entry unchanged; z still applies; c_old (absent) is pruned; loc is kept. */
    TEST_ASSERT_EQUAL_INT(2, apply("{\"devices\":[{\"device_id\":\"x\",\"mac_address\":\"AA:BB:CC:DD:EE:07\"},"
                                   "{\"device_id\":\"y\",\"mac_address\":\"aa:bb:cc:dd:ee:07\"},"
                                   "{\"device_id\":\"z\",\"mac_address\":\"\"}],\"updated_at\":2}"));
    sensor_registry_get_mac("x", mac, sizeof(mac));
    TEST_ASSERT_TRUE(strcmp(mac, "AA:BB:CC:DD:EE:07") == 0);
    sensor_registry_get_mac("y", mac, sizeof(mac));
    TEST_ASSERT_TRUE(strcmp(mac, "AA:BB:CC:DD:EE:09") == 0);
    TEST_ASSERT_TRUE(sensor_registry_is_registered("z"));
    TEST_ASSERT_FALSE(sensor_registry_is_registered("c_old"));
    TEST_ASSERT_TRUE(sensor_registry_is_registered("loc"));
    TEST_ASSERT_EQUAL_INT(4, sensor_registry_count());
    /* from an empty registry: one of two conflicting entries applied */
    fresh();
    TEST_ASSERT_EQUAL_INT(1, apply("[{\"device_id\":\"a\",\"mac_address\":\"AA:BB:CC:DD:EE:07\"},"
                                   "{\"device_id\":\"b\",\"mac_address\":\"AA:BB:CC:DD:EE:07\"}]"));
    TEST_ASSERT_TRUE(sensor_registry_is_registered("a"));
    TEST_ASSERT_FALSE(sensor_registry_is_registered("b"));
    /* same id repeated with the same MAC is not a conflict: both entries applied */
    TEST_ASSERT_EQUAL_INT(2, apply("[{\"device_id\":\"a\",\"mac_address\":\"AA:BB:CC:DD:EE:07\"},"
                                   "{\"device_id\":\"a\",\"mac_address\":\"aa:bb:cc:dd:ee:07\"}]"));
    /* an explicit empty list returns 0 */
    TEST_ASSERT_EQUAL_INT(0, apply("{\"devices\":[]}"));
    TEST_ASSERT_EQUAL_INT(0, sensor_registry_count());
}

/* ── input check / FAULTY / unstable (GOAL-074, GOAL-079) ────────────────── */

static void at(int64_t sec) { g_mock_esp_timer_us = (1000 + sec) * S; }

/* one packet as ble_adapter delivers it: seen first, then the reading */
static bool packet(const char *id, bool in_range)
{
    (void)sensor_registry_mark_seen(id);
    return sensor_registry_note_reading(id, in_range);
}

static int poll_faulty(void)
{
    char ids[4][SENSOR_ID_LEN];
    return sensor_registry_poll_faulty(ids, 4);
}

static void poll_offline(void)
{
    char ids[4][SENSOR_ID_LEN];
    (void)sensor_registry_poll_offline(ids, 4);
}

static void with_sensors(void)
{
    fresh();
    (void)sensor_registry_add("s1", "", SENSOR_ORIGIN_LOCAL);
    (void)sensor_registry_add("s2", "", SENSOR_ORIGIN_LOCAL);
}

/* usable at time t, then silent until the offline poll at t + 61: one drop at t + 61 */
static void drop_cycle(const char *id, int64_t t)
{
    at(t);
    (void)packet(id, true);
    at(t + 61);
    poll_offline();
}

static void test_reading_range_boundaries(void)
{
    TEST_ASSERT_TRUE(sensor_reading_in_range(-40.0f, true, 0.0f));
    TEST_ASSERT_TRUE(sensor_reading_in_range(85.0f, true, 100.0f));
    TEST_ASSERT_FALSE(sensor_reading_in_range(-40.01f, false, 0.0f));
    TEST_ASSERT_FALSE(sensor_reading_in_range(85.01f, false, 0.0f));
    TEST_ASSERT_FALSE(sensor_reading_in_range(25.0f, true, -0.01f));
    TEST_ASSERT_FALSE(sensor_reading_in_range(25.0f, true, 100.01f));
    TEST_ASSERT_FALSE(sensor_reading_in_range(NAN, false, 0.0f));
    TEST_ASSERT_FALSE(sensor_reading_in_range(INFINITY, false, 0.0f));
    TEST_ASSERT_FALSE(sensor_reading_in_range(25.0f, true, NAN));
    TEST_ASSERT_TRUE(sensor_reading_in_range(25.0f, false, NAN));
    TEST_ASSERT_TRUE(sensor_reading_in_range(25.0f, false, 500.0f));
}

static void test_fault_mixed_packets_stay_usable(void)
{
    with_sensors();
    for (int t = 0; t <= 300; t += 30) {
        at(t);
        TEST_ASSERT_TRUE(packet("s1", true));
        at(t + 15);
        TEST_ASSERT_FALSE(packet("s1", false));
    }
    TEST_ASSERT_FALSE(sensor_registry_is_faulty("s1"));
    TEST_ASSERT_EQUAL_INT(0, poll_faulty());
    TEST_ASSERT_FALSE(sensor_registry_note_reading("nope", true));
}

static void test_fault_after_60s_from_last_valid(void)
{
    with_sensors();
    at(0);  TEST_ASSERT_TRUE(packet("s1", true));
    at(30); TEST_ASSERT_FALSE(packet("s1", false));
    at(59); TEST_ASSERT_FALSE(packet("s1", false));
    TEST_ASSERT_FALSE(sensor_registry_is_faulty("s1"));
    at(61); TEST_ASSERT_FALSE(packet("s1", false));
    TEST_ASSERT_TRUE(sensor_registry_is_faulty("s1"));
    TEST_ASSERT_FALSE(sensor_registry_is_faulty("s2"));
    TEST_ASSERT_EQUAL_INT(1, poll_faulty());
    at(70); (void)packet("s1", false);
    TEST_ASSERT_EQUAL_INT(0, poll_faulty());          /* once per episode */
    TEST_ASSERT_TRUE(packet("s2", true));             /* other sensors unaffected */
}

static void test_fault_without_any_valid_counts_from_first_bad(void)
{
    with_sensors();
    at(500); TEST_ASSERT_FALSE(packet("s1", false));
    TEST_ASSERT_FALSE(sensor_registry_is_faulty("s1"));
    at(559); (void)packet("s1", false);
    TEST_ASSERT_FALSE(sensor_registry_is_faulty("s1"));
    at(561); (void)packet("s1", false);
    TEST_ASSERT_TRUE(sensor_registry_is_faulty("s1"));
}

static void make_faulty(void)
{
    with_sensors();
    at(0);  (void)packet("s1", false);
    at(61); (void)packet("s1", false);
    (void)poll_faulty();
}

static void test_fault_recovery_needs_60s_of_good_readings(void)
{
    make_faulty();
    at(100); TEST_ASSERT_FALSE(packet("s1", true));
    at(130); TEST_ASSERT_FALSE(packet("s1", true));
    at(159); TEST_ASSERT_FALSE(packet("s1", true));
    TEST_ASSERT_TRUE(sensor_registry_is_faulty("s1"));
    at(160); TEST_ASSERT_TRUE(packet("s1", true));
    TEST_ASSERT_FALSE(sensor_registry_is_faulty("s1"));
    at(200); (void)packet("s1", false);               /* 60 s counted from the recovery again */
    TEST_ASSERT_FALSE(sensor_registry_is_faulty("s1"));
}

static void test_fault_recovery_interrupted(void)
{
    make_faulty();
    at(100); TEST_ASSERT_FALSE(packet("s1", true));
    at(150); TEST_ASSERT_FALSE(packet("s1", false));  /* bad reading restarts */
    at(161); TEST_ASSERT_FALSE(packet("s1", true));
    at(200); TEST_ASSERT_FALSE(packet("s1", true));
    at(261); TEST_ASSERT_FALSE(packet("s1", true));   /* 61 s gap restarts */
    at(320); TEST_ASSERT_FALSE(packet("s1", true));
    at(321); TEST_ASSERT_TRUE(packet("s1", true));
}

static void test_silent_and_removal_clears_state(void)
{
    with_sensors();
    at(0); (void)packet("s1", true);
    TEST_ASSERT_FALSE(sensor_registry_is_silent("s1"));
    at(61);
    TEST_ASSERT_TRUE(sensor_registry_is_silent("s1"));
    TEST_ASSERT_TRUE(sensor_registry_is_silent("nope"));
    make_faulty();
    TEST_ASSERT_TRUE(sensor_registry_remove("s1"));
    TEST_ASSERT_FALSE(sensor_registry_is_faulty("s1"));
    TEST_ASSERT_TRUE(sensor_registry_add("s1", "", SENSOR_ORIGIN_LOCAL));
    TEST_ASSERT_FALSE(sensor_registry_is_faulty("s1"));
    TEST_ASSERT_TRUE(packet("s1", true));
}

static void test_unstable_third_drop_and_further_drops(void)
{
    sensor_unstable_t r;
    with_sensors();
    drop_cycle("s1", 0);
    drop_cycle("s1", 100);
    TEST_ASSERT_FALSE(sensor_registry_next_unstable(&r));
    drop_cycle("s1", 200);
    at(271);
    TEST_ASSERT_TRUE(sensor_registry_next_unstable(&r));
    TEST_ASSERT_TRUE(strcmp(r.device_id, "s1") == 0);
    TEST_ASSERT_EQUAL_INT(3, r.drops);
    TEST_ASSERT_EQUAL_INT(10, (int)(r.last_drop_age_us / S));
    TEST_ASSERT_TRUE(sensor_registry_next_unstable(&r));      /* not consumed */
    sensor_registry_unstable_reported("s1");
    TEST_ASSERT_FALSE(sensor_registry_next_unstable(&r));
    /* 58 min later: only 1 older drop left in the window, still the same run */
    drop_cycle("s1", 3720);
    TEST_ASSERT_TRUE(sensor_registry_next_unstable(&r));
    TEST_ASSERT_EQUAL_INT(2, r.drops);
    sensor_registry_unstable_reported("s1");
    /* an hour or more after the previous one: a new count starts */
    drop_cycle("s1", 7400);
    TEST_ASSERT_FALSE(sensor_registry_next_unstable(&r));
}

static void test_unstable_fault_counts_once(void)
{
    sensor_unstable_t r;
    with_sensors();
    drop_cycle("s1", 0);
    drop_cycle("s1", 100);
    at(200); (void)packet("s1", true);
    at(261); (void)packet("s1", false);                       /* FAULTY = third drop */
    TEST_ASSERT_TRUE(sensor_registry_next_unstable(&r));
    TEST_ASSERT_EQUAL_INT(3, r.drops);
    at(322); poll_offline();                                  /* then silent: no 4th drop */
    TEST_ASSERT_TRUE(sensor_registry_next_unstable(&r));
    TEST_ASSERT_EQUAL_INT(3, r.drops);
}

static void test_unstable_pending_expires(void)
{
    sensor_unstable_t r;
    with_sensors();
    drop_cycle("s1", 0);
    drop_cycle("s1", 100);
    drop_cycle("s1", 200);                                    /* last drop at 261 */
    at(261 + 3600);
    TEST_ASSERT_TRUE(sensor_registry_next_unstable(&r));
    at(261 + 3601);
    TEST_ASSERT_FALSE(sensor_registry_next_unstable(&r));
}

static void test_unstable_newer_drop_stays_pending_and_removal_clears(void)
{
    sensor_unstable_t r;
    with_sensors();
    drop_cycle("s1", 0);
    drop_cycle("s1", 100);
    drop_cycle("s1", 200);
    TEST_ASSERT_TRUE(sensor_registry_next_unstable(&r));
    drop_cycle("s1", 300);
    sensor_registry_unstable_reported("s1");                  /* acknowledges the older one */
    TEST_ASSERT_TRUE(sensor_registry_next_unstable(&r));
    TEST_ASSERT_EQUAL_INT(4, r.drops);
    TEST_ASSERT_TRUE(sensor_registry_remove("s1"));
    TEST_ASSERT_FALSE(sensor_registry_next_unstable(&r));
    TEST_ASSERT_TRUE(sensor_registry_add("s1", "", SENSOR_ORIGIN_LOCAL));
    TEST_ASSERT_FALSE(sensor_registry_next_unstable(&r));
}

void run_sensor_registry_tests(void)
{
    RUN_TEST(test_reading_range_boundaries);
    RUN_TEST(test_fault_mixed_packets_stay_usable);
    RUN_TEST(test_fault_after_60s_from_last_valid);
    RUN_TEST(test_fault_without_any_valid_counts_from_first_bad);
    RUN_TEST(test_fault_recovery_needs_60s_of_good_readings);
    RUN_TEST(test_fault_recovery_interrupted);
    RUN_TEST(test_silent_and_removal_clears_state);
    RUN_TEST(test_unstable_third_drop_and_further_drops);
    RUN_TEST(test_unstable_fault_counts_once);
    RUN_TEST(test_unstable_pending_expires);
    RUN_TEST(test_unstable_newer_drop_stays_pending_and_removal_clears);
    RUN_TEST(test_reg_empty_storage_is_empty);
    RUN_TEST(test_reg_round_trip);
    RUN_TEST(test_reg_does_not_clobber_rules_store);
    RUN_TEST(test_reg_validation);
    RUN_TEST(test_reg_duplicate_mac_rejected);
    RUN_TEST(test_reg_capacity_17th_rejected);
    RUN_TEST(test_reg_remove_persists);
    RUN_TEST(test_resolve_mac_first_case_insensitive);
    RUN_TEST(test_resolve_name_binding_persists);
    RUN_TEST(test_resolve_no_rebinding_from_other_mac);
    RUN_TEST(test_resolve_name_binding_needs_exact_id_and_valid_mac);
    RUN_TEST(test_cloud_merge_keeps_local_removes_absent_cloud);
    RUN_TEST(test_cloud_empty_incoming_mac_keeps_bound_and_empty_list_clears_cloud);
    RUN_TEST(test_cloud_origin_survives_reload);
    RUN_TEST(test_cloud_invalid_list_changes_nothing);
    RUN_TEST(test_cloud_mac_conflict_with_local_rolls_back);
    RUN_TEST(test_cloud_listed_id_existing_local_becomes_cloud);
    RUN_TEST(test_cloud_mac_moves_from_removed_or_renamed_entry);
    RUN_TEST(test_cloud_mac_swap_and_local_holder);
    RUN_TEST(test_cloud_key_variants_and_nulls);
    RUN_TEST(test_offline_once_per_episode_and_online_transition);
    RUN_TEST(test_offline_removed_not_reported_and_loaded_counts_as_seen);
    RUN_TEST(test_offline_early_boot_load_counts_from_load);
    RUN_TEST(test_offline_respects_max);
    RUN_TEST(test_discovered_cap_and_eviction);
    RUN_TEST(test_discovered_json_fields_and_humidity_omitted);
    RUN_TEST(test_discovered_exclusion_and_removal_on_register);
    RUN_TEST(test_cloud_locals_near_full_and_full);
    RUN_TEST(test_cloud_full_of_locals_listed_mac_already_local);
    RUN_TEST(test_cloud_full_of_locals_new_item_does_not_fail_list);
    RUN_TEST(test_cloud_mixed_key_forms);
    RUN_TEST(test_cloud_in_list_duplicate_mac_first_claimant_wins);
    RUN_TEST(test_cloud_listed_entry_keeps_own_mac_when_new_one_is_local);
    RUN_TEST(test_cloud_local_move_cancelled_keeps_mac_any_order);
    RUN_TEST(test_cloud_mac_held_by_listed_entry_with_empty_mac);
    RUN_TEST(test_cloud_same_id_same_mac_as_local_and_unchanged_apply);
    RUN_TEST(test_cloud_empty_list_with_only_locals);
    RUN_TEST(test_cloud_with_locals_loaded_from_storage);
}
