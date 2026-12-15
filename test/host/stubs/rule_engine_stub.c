#include "esp_stubs.h"
#include "event_bus.h"
#include "cJSON.h"

const char *TAG = "RULE";

int64_t g_mock_esp_timer_us = 1000000LL;
int g_mock_rule_action_count = 0;
rule_action_request_t g_mock_last_rule_action;
static gateway_event_handler_t s_registered_handlers[32] = {0};

// Mock NVS (supports in-memory claim_pin for PA2 host tests)
nvs_handle_t s_nvs_handle = 1;
char g_mock_nvs_claim_pin[32] = {0};
bool g_mock_nvs_has_claim_pin = false;

int nvs_flash_init(void) { return 0; }
int nvs_flash_erase(void) { g_mock_nvs_has_claim_pin = false; g_mock_nvs_claim_pin[0] = '\0'; return 0; }
int nvs_open(const char* name, int mode, nvs_handle_t *out) { (void)name; (void)mode; *out = 1; return 0; }
void nvs_close(nvs_handle_t handle) { (void)handle; }
int nvs_get_str(nvs_handle_t handle, const char* key, char* out, size_t *len) {
    (void)handle;
    if (key && strcmp(key, "claim_pin") == 0 && g_mock_nvs_has_claim_pin) {
        size_t slen = strlen(g_mock_nvs_claim_pin) + 1;
        if (out && len && *len >= slen) {
            memcpy(out, g_mock_nvs_claim_pin, slen);
            *len = slen;
            return 0;
        }
    }
    return -1;
}
int nvs_set_str(nvs_handle_t handle, const char* key, const char* val) {
    (void)handle;
    if (key && strcmp(key, "claim_pin") == 0 && val) {
        strncpy(g_mock_nvs_claim_pin, val, sizeof(g_mock_nvs_claim_pin) - 1);
        g_mock_nvs_claim_pin[sizeof(g_mock_nvs_claim_pin) - 1] = '\0';
        g_mock_nvs_has_claim_pin = true;
    }
    return 0;
}
int nvs_get_u8(nvs_handle_t handle, const char* key, uint8_t *out) { (void)handle; (void)key; (void)out; return -1; }
int nvs_set_u8(nvs_handle_t handle, const char* key, uint8_t val) { (void)handle; (void)key; (void)val; return 0; }
int nvs_get_u16(nvs_handle_t handle, const char* key, uint16_t *out) { (void)handle; (void)key; (void)out; return -1; }
int nvs_set_u16(nvs_handle_t handle, const char* key, uint16_t val) { (void)handle; (void)key; (void)val; return 0; }
int nvs_erase_key(nvs_handle_t handle, const char* key) {
    (void)handle;
    if (key && strcmp(key, "claim_pin") == 0) {
        g_mock_nvs_has_claim_pin = false;
        g_mock_nvs_claim_pin[0] = '\0';
    }
    return 0;
}
int nvs_erase_all(nvs_handle_t handle) { (void)handle; return 0; }
int nvs_get_blob(nvs_handle_t handle, const char* key, void* out, size_t *len) { return -1; }
int nvs_set_blob(nvs_handle_t handle, const char* key, const void* val, size_t len) { return 0; }
int nvs_commit(nvs_handle_t handle) { return 0; }

// Mock eFuse MAC, PRNG, and BLE sync for config_manager.c
uint8_t g_mock_efuse_mac[6] = {0x30, 0x30, 0xF9, 0x1A, 0x65, 0x9C};
esp_err_t esp_efuse_mac_get_default(uint8_t *mac) {
    if (mac) memcpy(mac, g_mock_efuse_mac, 6);
    return 0;
}
static uint32_t s_mock_prng = 0xA5A55A5AU;
uint32_t esp_random(void) {
    uint32_t x = s_mock_prng;
    x ^= x << 13;
    x ^= x >> 17;
    x ^= x << 5;
    s_mock_prng = x;
    return x;
}
bool ble_adapter_register_local(const char *device_id, const char *mac) { (void)device_id; (void)mac; return true; }

// Mock Event Bus
BaseType_t event_bus_post(gateway_event_code_t code, void *data, size_t len, bool from_isr) {
    (void)from_isr;
    if (code == EVT_RULE_ACTION_REQUEST && data != NULL && len >= sizeof(rule_action_request_t)) {
        memcpy(&g_mock_last_rule_action, data, sizeof(rule_action_request_t));
        g_mock_rule_action_count++;
    } else if (code >= 0 && code < 32 && s_registered_handlers[code] != NULL) {
        gateway_event_t evt = {
            .code = code,
            .data = data,
            .len = len,
            .timestamp = (uint32_t)(g_mock_esp_timer_us / 1000000LL)
        };
        s_registered_handlers[code](&evt);
    }
    if (data != NULL) {
        free(data);
    }
    return pdTRUE;
}

bool event_bus_register_handler(gateway_event_code_t code, gateway_event_handler_t handler) {
    if (code >= 0 && code < 32) {
        s_registered_handlers[code] = handler;
    }
    return true;
}

// Mock Relay
int relay_controller_set(int relay_id, bool state) { (void)relay_id; (void)state; return 0; }
int relay_controller_get_state(int relay_id) { (void)relay_id; return 0; }

// Mock Scheduler
int scheduler_get_snooze_status(void) { return 0; }

// Mock RTC
int rtc_get_time(int *hour, int *min, int *sec) { *hour = 12; *min = 0; *sec = 0; return 0; }

// Dummy FreeRTOS
int xTaskCreatePinnedToCore(void* a, const char* b, int c, void* d, int e, void** f, int g) { return 1; }

// Mock MQTT & SD Logger
int mqtt_adapter_is_connected(void) { return 1; }
bool mqtt_adapter_publish(const char *topic, const char *payload) { (void)topic; (void)payload; return true; }
bool sd_logger_is_mounted(void) { return false; }

// ── FSD ST-05 storage + SUP-05 safe mode stubs (in-memory, for rule_engine.c) ──
#define MOCK_STORE_SLOTS 8
static struct { char name[16]; char *json; } s_mock_store[MOCK_STORE_SLOTS];
static int mock_store_find(const char *name, bool create)
{
    if (!name) return -1;
    for (int i = 0; i < MOCK_STORE_SLOTS; i++)
        if (s_mock_store[i].name[0] && strcmp(s_mock_store[i].name, name) == 0) return i;
    if (!create) return -1;
    for (int i = 0; i < MOCK_STORE_SLOTS; i++)
        if (!s_mock_store[i].name[0]) {
            strncpy(s_mock_store[i].name, name, sizeof(s_mock_store[i].name) - 1);
            s_mock_store[i].json = NULL;
            return i;
        }
    return -1;
}
static void mock_store_set(const char *name, const char *json)
{
    int i = mock_store_find(name, true);
    if (i < 0) return;
    free(s_mock_store[i].json);
    s_mock_store[i].json = json ? strdup(json) : NULL;
}
int g_mock_storage_save_count = 0;
bool g_mock_safe_mode = false;
bool storage_save(const char *name, const char *json) {
    mock_store_set(name, json);
    g_mock_storage_save_count++;
    return true;
}
char *storage_load(const char *name, const char *const legacy_paths[], int legacy_count) {
    (void)legacy_paths; (void)legacy_count;
    int i = mock_store_find(name, false);
    return (i >= 0 && s_mock_store[i].json) ? strdup(s_mock_store[i].json) : NULL;
}
char g_mock_storage_removed[8][16];
int g_mock_storage_remove_count = 0;
void storage_remove(const char *name) {
    if (name && g_mock_storage_remove_count < 8) {
        strncpy(g_mock_storage_removed[g_mock_storage_remove_count], name, 15);
        g_mock_storage_removed[g_mock_storage_remove_count][15] = '\0';
    }
    g_mock_storage_remove_count++;
    int i = mock_store_find(name, false);
    if (i >= 0) { free(s_mock_store[i].json); s_mock_store[i].json = NULL; }
}
void mock_storage_set_rules(const char *json) { mock_store_set("rules", json); }
bool supervisor_is_safe_mode(void) { return g_mock_safe_mode; }
