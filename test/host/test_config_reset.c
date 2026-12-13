/**
 * @file test_config_reset.c
 * @brief FSD WP-02 (per-device SoftAP password) and WP-07 (factory reset scope) — real config_manager.c.
 */
#include "test_harness.h"
#include "config_manager.h"
#include "storage.h"

extern int g_mock_storage_remove_count;
extern char g_mock_storage_removed[8][16];

static bool removed(const char *name)
{
    for (int i = 0; i < g_mock_storage_remove_count && i < 8; i++) {
        if (strcmp(g_mock_storage_removed[i], name) == 0) return true;
    }
    return false;
}

static void test_softap_default_shape_wp02(void)
{
    char a[SOFTAP_DEFAULT_LEN + 1], b[SOFTAP_DEFAULT_LEN + 1];
    config_manager_generate_softap_default(a);
    config_manager_generate_softap_default(b);
    TEST_ASSERT_EQUAL_INT(10, (int)strlen(a));
    TEST_ASSERT(config_manager_is_valid_softap_default(a));
    TEST_ASSERT(strcmp(a, b) != 0);
    for (int i = 0; i < 10; i++) {
        TEST_ASSERT(strchr("0O1lIo", a[i]) == NULL);   // no ambiguous glyphs
    }
    TEST_ASSERT(!config_manager_is_valid_softap_default("short"));
    TEST_ASSERT(!config_manager_is_valid_softap_default("ABCDEFGH0J"));   // contains '0'
    TEST_ASSERT(!config_manager_is_valid_softap_default(NULL));
}

static void test_softap_never_open_wp02(void)
{
    TEST_ASSERT_EQUAL_INT(0, config_manager_init());
    const char *pw = config_manager_get_softap_effective_password();
    TEST_ASSERT(pw != NULL && strlen(pw) >= 8);                         // default in use, not ""
    TEST_ASSERT(config_manager_set_softap_password("1234567") != 0);   // < 8 rejected
    TEST_ASSERT_EQUAL_INT(0, config_manager_set_softap_password("mylongpass"));
    TEST_ASSERT(strcmp(config_manager_get_softap_effective_password(), "mylongpass") == 0);
    TEST_ASSERT_EQUAL_INT(0, config_manager_set_softap_password(""));  // back to the default
    TEST_ASSERT(strcmp(config_manager_get_softap_effective_password(), pw) == 0);
}

static void test_factory_reset_scope_wp07(void)
{
    TEST_ASSERT_EQUAL_INT(0, config_manager_init());
    config_manager_add_or_update_wifi("HomeNet", "secret123");
    config_manager_set_softap_password("userappass");
    config_manager_set_timezone("ICT-7");
    const gateway_config_t *cfg = config_manager_get();
    char old_pin[7], old_key[33], old_gw[32], old_dflt[11], old_imei[16];
    strcpy(old_pin, config_manager_get_claim_pin());
    strcpy(old_key, cfg->api_key);
    strcpy(old_gw, cfg->gateway_id);
    strcpy(old_dflt, cfg->softap_default);
    strcpy(old_imei, config_manager_get_imei());
    g_mock_storage_remove_count = 0;

    TEST_ASSERT_EQUAL_INT(0, config_manager_factory_reset());

    // wiped
    TEST_ASSERT(removed(STORAGE_NAME_RULES));
    TEST_ASSERT(removed(STORAGE_NAME_SCHEDULE));
    TEST_ASSERT(removed(STORAGE_NAME_DEVICES));
    TEST_ASSERT_EQUAL_INT(0, cfg->saved_wifi_count);
    TEST_ASSERT(cfg->wifi_ssid[0] == '\0');
    TEST_ASSERT(cfg->softap_password[0] == '\0');
    // regenerated
    TEST_ASSERT(strcmp(old_pin, config_manager_get_claim_pin()) != 0);
    TEST_ASSERT(strcmp(old_key, cfg->api_key) != 0);
    TEST_ASSERT(strlen(cfg->api_key) == 16);
    // kept
    TEST_ASSERT(strcmp(old_gw, cfg->gateway_id) == 0);
    TEST_ASSERT(strcmp(old_dflt, cfg->softap_default) == 0);
    TEST_ASSERT(strcmp(old_imei, config_manager_get_imei()) == 0);
    TEST_ASSERT(strcmp("ICT-7", cfg->timezone) == 0);
    // cloud notice pending until the MQTT adapter queues it
    TEST_ASSERT(config_manager_factory_reset_pending());
    config_manager_clear_factory_reset_pending();
    TEST_ASSERT(!config_manager_factory_reset_pending());
}

void run_config_reset_tests(void)
{
    RUN_TEST(test_softap_default_shape_wp02);
    RUN_TEST(test_softap_never_open_wp02);
    RUN_TEST(test_factory_reset_scope_wp07);
}
