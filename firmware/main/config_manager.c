#include "config_manager.h"
#include <string.h>
#include <stdio.h>
#include <unistd.h>
#include <sys/stat.h>
#include "esp_log.h"
#include "nvs_flash.h"
#include "nvs.h"
#include "cJSON.h"
#include "ble_adapter.h"
#include "sensor_registry.h"
#include "esp_random.h"
#include "esp_mac.h"
#include "storage.h"
#if __has_include("secrets.h")
#include "secrets.h"
#else
#include "secrets.example.h"
#endif

static const char *TAG = "CONFIG_MGR";
static const char *NVS_NAMESPACE = "sys_cfg";

static gateway_config_t s_active_config;
static char s_imei[16] = {0};
static char s_mac_str[18] = {0};
static char s_claim_pin[7] = {0};

static const char CLAIM_PIN_ALPHABET[33] = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
// WP-02: no 0/O/o, 1/l/I — readable off the OLED
static const char SOFTAP_ALPHABET[] = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789";
static bool s_factory_reset_pending = false;

void config_manager_compute_imei(const uint8_t mac[6], char *out_imei, size_t out_len)
{
    if (!out_imei || out_len == 0) {
        return;
    }
    if (!mac || out_len < 16) {
        out_imei[0] = '\0';
        return;
    }

    uint64_t mac48 = ((uint64_t)mac[0] << 40) |
                     ((uint64_t)mac[1] << 32) |
                     ((uint64_t)mac[2] << 24) |
                     ((uint64_t)mac[3] << 16) |
                     ((uint64_t)mac[4] << 8)  |
                     (uint64_t)mac[5];

    unsigned long long tail12 = (unsigned long long)(mac48 % 1000000000000ULL);
    char buf[16];
    snprintf(buf, sizeof(buf), "86%012llu", tail12);

    int sum = 0;
    for (int i = 0; i < 14; i++) {
        int d = buf[i] - '0';
        if (i & 1) {
            d *= 2;
            if (d >= 10) {
                d -= 9;
            }
        }
        sum += d;
    }
    int check = (10 - (sum % 10)) % 10;
    buf[14] = (char)('0' + check);
    buf[15] = '\0';

    memcpy(out_imei, buf, 16);
}

static void ensure_identity_loaded(void)
{
    if (s_imei[0] != '\0' && s_mac_str[0] != '\0') {
        return;
    }
    uint8_t mac[6] = {0};
    esp_efuse_mac_get_default(mac);
    snprintf(s_mac_str, sizeof(s_mac_str), "%02X:%02X:%02X:%02X:%02X:%02X",
             mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
    config_manager_compute_imei(mac, s_imei, sizeof(s_imei));
}

static bool is_valid_claim_pin(const char *pin)
{
    if (!pin || strlen(pin) != 6) {
        return false;
    }
    for (int i = 0; i < 6; i++) {
        if (strchr(CLAIM_PIN_ALPHABET, pin[i]) == NULL) {
            return false;
        }
    }
    return true;
}

void config_manager_generate_softap_default(char *out)
{
    const uint32_t n = (uint32_t)(sizeof(SOFTAP_ALPHABET) - 1);
    const uint32_t limit = 256u - (256u % n);   // reject to avoid modulo bias
    int i = 0;
    while (i < SOFTAP_DEFAULT_LEN) {
        uint32_t r = esp_random();
        for (int b = 0; b < 4 && i < SOFTAP_DEFAULT_LEN; b++, r >>= 8) {
            uint32_t v = r & 0xFFu;
            if (v < limit) out[i++] = SOFTAP_ALPHABET[v % n];
        }
    }
    out[SOFTAP_DEFAULT_LEN] = '\0';
}

bool config_manager_is_valid_softap_default(const char *pw)
{
    if (!pw || strlen(pw) != SOFTAP_DEFAULT_LEN) return false;
    for (int i = 0; i < SOFTAP_DEFAULT_LEN; i++) {
        if (strchr(SOFTAP_ALPHABET, pw[i]) == NULL) return false;
    }
    return true;
}

const char *config_manager_get_softap_effective_password(void)
{
    if (strlen(s_active_config.softap_password) >= SOFTAP_MIN_PASS_LEN) {
        return s_active_config.softap_password;
    }
    return s_active_config.softap_default;
}

static void generate_api_key(char *out, size_t len)
{
    uint32_t r1 = esp_random();
    uint32_t r2 = esp_random();
    snprintf(out, len, "%08lx%08lx", (unsigned long)r1, (unsigned long)r2);
}

static void generate_claim_pin(char out_pin[7])
{
    for (int i = 0; i < 6; i++) {
        out_pin[i] = CLAIM_PIN_ALPHABET[esp_random() & 0x1FU];
    }
    out_pin[6] = '\0';
}

const char *config_manager_get_imei(void)
{
    ensure_identity_loaded();
    return s_imei;
}

const char *config_manager_get_mac_str(void)
{
    ensure_identity_loaded();
    return s_mac_str;
}

const char *config_manager_get_claim_pin(void)
{
    return s_claim_pin;
}

esp_err_t config_manager_rotate_claim_pin(void)
{
    generate_claim_pin(s_claim_pin);

    nvs_handle_t handle;
    esp_err_t ret = nvs_open(NVS_NAMESPACE, NVS_READWRITE, &handle);
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "Failed to open NVS for claim_pin rotation: %s", esp_err_to_name(ret));
        return ret;
    }

    ret = nvs_set_str(handle, "claim_pin", s_claim_pin);
    if (ret == ESP_OK) {
        ret = nvs_commit(handle);
    }
    nvs_close(handle);

    if (ret == ESP_OK) {
        ESP_LOGI(TAG, "Claim PIN rotated: %s", s_claim_pin);
    } else {
        ESP_LOGE(TAG, "Failed to commit rotated claim_pin: %s", esp_err_to_name(ret));
    }
    return ret;
}

static void set_default_config(void)
{
    memset(&s_active_config, 0, sizeof(s_active_config));
    strncpy(s_active_config.gateway_id, "gw_smartclock_01", sizeof(s_active_config.gateway_id) - 1);
    strncpy(s_active_config.timezone, "ICT-7", sizeof(s_active_config.timezone) - 1);
    strncpy(s_active_config.wifi_ssid, "", sizeof(s_active_config.wifi_ssid) - 1);
    strncpy(s_active_config.wifi_password, "", sizeof(s_active_config.wifi_password) - 1);
    s_active_config.softap_password[0] = '\0';
    strncpy(s_active_config.mqtt_broker_uri, SECRET_MQTT_BROKER_URI, sizeof(s_active_config.mqtt_broker_uri) - 1);
    strncpy(s_active_config.mqtt_username, SECRET_MQTT_USERNAME, sizeof(s_active_config.mqtt_username) - 1);
    strncpy(s_active_config.mqtt_password, SECRET_MQTT_PASSWORD, sizeof(s_active_config.mqtt_password) - 1);
    s_active_config.mqtt_telemetry_interval_s = 10;
    s_active_config.saved_wifi_count = 0;
    memset(s_active_config.saved_wifi, 0, sizeof(s_active_config.saved_wifi));
    s_active_config.api_key[0] = '\0';
    s_active_config.web_lan_enabled = true;
}

esp_err_t config_manager_load_from_file(const char *filepath)
{
    if (!filepath) {
        filepath = "/storage/config.json";
    }

    struct stat st;
    if (stat(filepath, &st) != 0) {
        if (strcmp(filepath, "/storage/config.json") == 0 && stat("/spiffs/config.json", &st) == 0) {
            filepath = "/spiffs/config.json";
        } else {
            ESP_LOGD(TAG, "Config file '%s' does not exist, skipping", filepath);
            return ESP_ERR_NOT_FOUND;
        }
    }

    FILE *f = fopen(filepath, "r");
    if (!f) {
        ESP_LOGE(TAG, "Failed to open config file: %s", filepath);
        return ESP_FAIL;
    }

    char *buf = (char *)malloc(st.st_size + 1);
    if (!buf) {
        ESP_LOGE(TAG, "Failed to allocate memory for config file read (%ld bytes)", st.st_size);
        fclose(f);
        return ESP_ERR_NO_MEM;
    }

    size_t read_bytes = fread(buf, 1, st.st_size, f);
    fclose(f);
    buf[read_bytes] = '\0';

    cJSON *root = cJSON_Parse(buf);
    free(buf);
    if (!root) {
        ESP_LOGE(TAG, "Failed to parse JSON from config file '%s'", filepath);
        return ESP_ERR_INVALID_ARG;
    }

    // gateway_id
    cJSON *gw_id = cJSON_GetObjectItem(root, "gateway_id");
    if (gw_id && cJSON_IsString(gw_id) && gw_id->valuestring[0] != '\0') {
        const char *resolved_id = (strcmp(gw_id->valuestring, "gw_smartclock_optA") == 0)
                                    ? "gw_smartclock_01"
                                    : gw_id->valuestring;
        strncpy(s_active_config.gateway_id, resolved_id, sizeof(s_active_config.gateway_id) - 1);
        s_active_config.gateway_id[sizeof(s_active_config.gateway_id) - 1] = '\0';
    }
    if (s_active_config.gateway_id[0] == '\0' || strcmp(s_active_config.gateway_id, "gw_smartclock_optA") == 0) {
        strncpy(s_active_config.gateway_id, "gw_smartclock_01", sizeof(s_active_config.gateway_id) - 1);
        s_active_config.gateway_id[sizeof(s_active_config.gateway_id) - 1] = '\0';
    }

    // timezone (mặc định ICT-7 theo FSD §4.12.2)
    cJSON *tz = cJSON_GetObjectItem(root, "timezone");
    if (tz && cJSON_IsString(tz) && tz->valuestring[0] != '\0') {
        strncpy(s_active_config.timezone, tz->valuestring, sizeof(s_active_config.timezone) - 1);
        s_active_config.timezone[sizeof(s_active_config.timezone) - 1] = '\0';
    }

    // wifi
    cJSON *wifi = cJSON_GetObjectItem(root, "wifi");
    if (wifi && cJSON_IsObject(wifi)) {
        cJSON *ssid = cJSON_GetObjectItem(wifi, "ssid");
        cJSON *pass = cJSON_GetObjectItem(wifi, "password");
        if (ssid && cJSON_IsString(ssid)) {
            strncpy(s_active_config.wifi_ssid, ssid->valuestring, sizeof(s_active_config.wifi_ssid) - 1);
            s_active_config.wifi_ssid[sizeof(s_active_config.wifi_ssid) - 1] = '\0';
        }
        if (pass && cJSON_IsString(pass)) {
            strncpy(s_active_config.wifi_password, pass->valuestring, sizeof(s_active_config.wifi_password) - 1);
            s_active_config.wifi_password[sizeof(s_active_config.wifi_password) - 1] = '\0';
        }
    }

    // mqtt
    cJSON *mqtt = cJSON_GetObjectItem(root, "mqtt");
    if (mqtt && cJSON_IsObject(mqtt)) {
        cJSON *uri = cJSON_GetObjectItem(mqtt, "broker_uri");
        cJSON *interval = cJSON_GetObjectItem(mqtt, "telemetry_interval_s");
        if (uri && cJSON_IsString(uri)) {
            strncpy(s_active_config.mqtt_broker_uri, uri->valuestring, sizeof(s_active_config.mqtt_broker_uri) - 1);
            s_active_config.mqtt_broker_uri[sizeof(s_active_config.mqtt_broker_uri) - 1] = '\0';
        }
        if (interval && cJSON_IsNumber(interval)) {
            s_active_config.mqtt_telemetry_interval_s = (uint16_t)interval->valueint;
        }
    }

    // ble_sensors from a local config file: operator-provided, so they are LOCAL-origin
    // registrations (added/updated, never pruned, never overwritten by a cloud list).
    cJSON *sensors = cJSON_GetObjectItem(root, "ble_sensors");
    if (sensors && cJSON_IsArray(sensors)) {
        const cJSON *sens;
        cJSON_ArrayForEach(sens, sensors) {
            if (!cJSON_IsObject(sens)) continue;
            const cJSON *sid = cJSON_GetObjectItem(sens, "device_id");
            if (!sid) sid = cJSON_GetObjectItem(sens, "id");
            const cJSON *smac = cJSON_GetObjectItem(sens, "mac_address");
            if (!smac) smac = cJSON_GetObjectItem(sens, "mac");
            if (cJSON_IsString(sid) && sid->valuestring[0] != '\0') {
                ble_adapter_register_local(sid->valuestring,
                                           cJSON_IsString(smac) ? smac->valuestring : NULL);
            }
        }
    }

    cJSON_Delete(root);

    // Lưu vào NVS để đồng bộ
    config_manager_save();

    // FR-CFG-01 Expected log line
    ESP_LOGI(TAG, "[CFG] Loaded configuration successfully from %s", filepath);
    return ESP_OK;
}

esp_err_t config_manager_init(void)
{
    set_default_config();
    s_imei[0] = '\0';
    s_mac_str[0] = '\0';
    ensure_identity_loaded();

    esp_err_t ret = nvs_flash_init();
    if (ret == ESP_ERR_NVS_NO_FREE_PAGES || ret == ESP_ERR_NVS_NEW_VERSION_FOUND) {
        ESP_LOGW(TAG, "NVS partition truncated/corrupt, erasing...");
        ESP_ERROR_CHECK(nvs_flash_erase());
        ret = nvs_flash_init();
    }
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "Failed to initialize NVS flash: %s", esp_err_to_name(ret));
        return ret;
    }

    nvs_handle_t handle;
    ret = nvs_open(NVS_NAMESPACE, NVS_READWRITE, &handle);
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "Failed to open NVS namespace '%s': %s", NVS_NAMESPACE, esp_err_to_name(ret));
        return ret;
    }

    // Đọc Gateway ID
    size_t len = sizeof(s_active_config.gateway_id);
    nvs_get_str(handle, "gw_id", s_active_config.gateway_id, &len);
    if (s_active_config.gateway_id[0] == '\0' || strcmp(s_active_config.gateway_id, "gw_smartclock_optA") == 0) {
        strncpy(s_active_config.gateway_id, "gw_smartclock_01", sizeof(s_active_config.gateway_id) - 1);
        s_active_config.gateway_id[sizeof(s_active_config.gateway_id) - 1] = '\0';
        nvs_set_str(handle, "gw_id", s_active_config.gateway_id);
        nvs_commit(handle);
    }

    // Đọc Timezone (mặc định "ICT-7")
    len = sizeof(s_active_config.timezone);
    if (nvs_get_str(handle, "timezone", s_active_config.timezone, &len) != ESP_OK || s_active_config.timezone[0] == '\0') {
        strncpy(s_active_config.timezone, "ICT-7", sizeof(s_active_config.timezone) - 1);
    }

    // Đọc Wi-Fi SSID & Password từ NVS Flash
    len = sizeof(s_active_config.wifi_ssid);
    nvs_get_str(handle, "wifi_ssid", s_active_config.wifi_ssid, &len);

    len = sizeof(s_active_config.wifi_password);
    nvs_get_str(handle, "wifi_pass", s_active_config.wifi_password, &len);

    // Đọc số lượng và danh sách mạng Wi-Fi đã lưu (FSD §4.4.6)
    uint8_t w_count = 0;
    if (nvs_get_u8(handle, "w_count", &w_count) == ESP_OK && w_count <= MAX_SAVED_WIFI) {
        s_active_config.saved_wifi_count = w_count;
        for (uint8_t i = 0; i < w_count; i++) {
            char k_ssid[16], k_pass[16];
            snprintf(k_ssid, sizeof(k_ssid), "w_ssid_%u", i);
            snprintf(k_pass, sizeof(k_pass), "w_pass_%u", i);
            size_t slen = sizeof(s_active_config.saved_wifi[i].ssid);
            size_t plen = sizeof(s_active_config.saved_wifi[i].password);
            nvs_get_str(handle, k_ssid, s_active_config.saved_wifi[i].ssid, &slen);
            nvs_get_str(handle, k_pass, s_active_config.saved_wifi[i].password, &plen);
        }
    } else if (s_active_config.wifi_ssid[0] != '\0') {
        s_active_config.saved_wifi_count = 1;
        strncpy(s_active_config.saved_wifi[0].ssid, s_active_config.wifi_ssid, sizeof(s_active_config.saved_wifi[0].ssid) - 1);
        strncpy(s_active_config.saved_wifi[0].password, s_active_config.wifi_password, sizeof(s_active_config.saved_wifi[0].password) - 1);
    }

    // WP-02: user SoftAP password (optional, ≥ 8 chars) ...
    len = sizeof(s_active_config.softap_password);
    if (nvs_get_str(handle, "softap_pass", s_active_config.softap_password, &len) != ESP_OK ||
        strlen(s_active_config.softap_password) < SOFTAP_MIN_PASS_LEN) {
        s_active_config.softap_password[0] = '\0';
    }
    // ... and the per-device default, generated once on first boot and never changed
    len = sizeof(s_active_config.softap_default);
    if (nvs_get_str(handle, "softap_dflt", s_active_config.softap_default, &len) != ESP_OK ||
        !config_manager_is_valid_softap_default(s_active_config.softap_default)) {
        config_manager_generate_softap_default(s_active_config.softap_default);
        nvs_set_str(handle, "softap_dflt", s_active_config.softap_default);
        nvs_commit(handle);
        ESP_LOGI(TAG, "Generated per-device SoftAP password (shown on OLED setup page)");
    }

    uint8_t fr = 0;
    s_factory_reset_pending = (nvs_get_u8(handle, "fr_pending", &fr) == ESP_OK && fr == 1);

    // Đọc MQTT Broker
    len = sizeof(s_active_config.mqtt_broker_uri);
    nvs_get_str(handle, "mqtt_uri", s_active_config.mqtt_broker_uri, &len);
    if (strcmp(s_active_config.mqtt_broker_uri, "mqtt://192.168.1.100:1883") == 0 ||
        strstr(s_active_config.mqtt_broker_uri, "hivemq") != NULL ||
        strstr(s_active_config.mqtt_broker_uri, "emqxsl") != NULL) {
        strncpy(s_active_config.mqtt_broker_uri, SECRET_MQTT_BROKER_URI, sizeof(s_active_config.mqtt_broker_uri) - 1);
        strncpy(s_active_config.mqtt_username, SECRET_MQTT_USERNAME, sizeof(s_active_config.mqtt_username) - 1);
        strncpy(s_active_config.mqtt_password, SECRET_MQTT_PASSWORD, sizeof(s_active_config.mqtt_password) - 1);
    }

    nvs_get_u16(handle, "mqtt_interval", &s_active_config.mqtt_telemetry_interval_s);

    uint8_t web_lan_en = 1;
    if (nvs_get_u8(handle, "web_lan_en", &web_lan_en) == ESP_OK) {
        s_active_config.web_lan_enabled = (web_lan_en != 0);
    } else {
        s_active_config.web_lan_enabled = true;
    }

    // Đọc API Key (FR-SEC-02)
    len = sizeof(s_active_config.api_key);
    if (nvs_get_str(handle, "api_key", s_active_config.api_key, &len) != ESP_OK || s_active_config.api_key[0] == '\0') {
        generate_api_key(s_active_config.api_key, sizeof(s_active_config.api_key));
        nvs_set_str(handle, "api_key", s_active_config.api_key);
        nvs_commit(handle);
        // never log the key itself: the serial log is captured to files
        ESP_LOGW(TAG, "Local API key generated (read it with: config show; change via: config set apikey <key>)");
    }

    // Đọc hoặc khởi tạo Pairing Claim PIN 6 ký tự (PA2 Proof of Possession)
    char pin_buf[16] = {0};
    len = sizeof(pin_buf);
    if (nvs_get_str(handle, "claim_pin", pin_buf, &len) == ESP_OK && is_valid_claim_pin(pin_buf)) {
        memcpy(s_claim_pin, pin_buf, 7);
    } else {
        generate_claim_pin(s_claim_pin);
        nvs_set_str(handle, "claim_pin", s_claim_pin);
        nvs_commit(handle);
        ESP_LOGI(TAG, "Generated Pairing Claim PIN: %s (IMEI: %s)", s_claim_pin, s_imei);
    }

    nvs_close(handle);

    // CFG-04: /sdcard/config.json is imported once into NVS and then DELETED (no plaintext
    // secrets left on the card). A failed import keeps the file. Old .bak copies are removed too.
    struct stat sd_st;
    if (stat("/sdcard/config.json.bak", &sd_st) == 0 && unlink("/sdcard/config.json.bak") == 0) {
        ESP_LOGI(TAG, "[CFG] Removed legacy /sdcard/config.json.bak (CFG-04)");
    }
    if (stat("/sdcard/config.json", &sd_st) == 0) {
        ESP_LOGI(TAG, "Found /sdcard/config.json on MicroSD card, importing into NVS...");
        if (config_manager_load_from_file("/sdcard/config.json") == ESP_OK) {
            if (unlink("/sdcard/config.json") == 0) {
                ESP_LOGI(TAG, "[CFG] Imported /sdcard/config.json into NVS and deleted it (CFG-04)");
            } else {
                ESP_LOGW(TAG, "[CFG] Imported /sdcard/config.json but could not delete it");
            }
        } else {
            ESP_LOGE(TAG, "[CFG] Import of /sdcard/config.json failed, file kept");
        }
    } else {
        // Nạp tệp cấu hình /spiffs/config.json nếu tồn tại (FSD §4.12.2 & FR-CFG-01)
        config_manager_load_from_file("/spiffs/config.json");
    }

    ESP_LOGI(TAG, "Configuration loaded successfully from NVS Flash (Timezone: %s)", s_active_config.timezone);
    return ESP_OK;
}

const gateway_config_t* config_manager_get(void)
{
    return &s_active_config;
}

uint8_t config_manager_get_saved_wifi_count(void)
{
    return s_active_config.saved_wifi_count;
}

bool config_manager_get_saved_wifi(uint8_t index, char *out_ssid, size_t ssid_len, char *out_pass, size_t pass_len)
{
    if (index >= s_active_config.saved_wifi_count) return false;
    if (out_ssid && ssid_len > 0) {
        strncpy(out_ssid, s_active_config.saved_wifi[index].ssid, ssid_len - 1);
        out_ssid[ssid_len - 1] = '\0';
    }
    if (out_pass && pass_len > 0) {
        strncpy(out_pass, s_active_config.saved_wifi[index].password, pass_len - 1);
        out_pass[pass_len - 1] = '\0';
    }
    return true;
}

esp_err_t config_manager_add_or_update_wifi(const char *ssid, const char *password)
{
    if (!ssid || ssid[0] == '\0') return ESP_ERR_INVALID_ARG;
    int found_idx = -1;
    for (uint8_t i = 0; i < s_active_config.saved_wifi_count; i++) {
        if (strcmp(s_active_config.saved_wifi[i].ssid, ssid) == 0) {
            found_idx = i;
            break;
        }
    }

    if (found_idx >= 0) {
        if (password) {
            strncpy(s_active_config.saved_wifi[found_idx].password, password, sizeof(s_active_config.saved_wifi[found_idx].password) - 1);
            s_active_config.saved_wifi[found_idx].password[sizeof(s_active_config.saved_wifi[found_idx].password) - 1] = '\0';
        } else {
            s_active_config.saved_wifi[found_idx].password[0] = '\0';
        }
    } else {
        if (s_active_config.saved_wifi_count < MAX_SAVED_WIFI) {
            found_idx = s_active_config.saved_wifi_count++;
        } else {
            found_idx = MAX_SAVED_WIFI - 1;
        }
        strncpy(s_active_config.saved_wifi[found_idx].ssid, ssid, sizeof(s_active_config.saved_wifi[found_idx].ssid) - 1);
        s_active_config.saved_wifi[found_idx].ssid[sizeof(s_active_config.saved_wifi[found_idx].ssid) - 1] = '\0';
        if (password) {
            strncpy(s_active_config.saved_wifi[found_idx].password, password, sizeof(s_active_config.saved_wifi[found_idx].password) - 1);
            s_active_config.saved_wifi[found_idx].password[sizeof(s_active_config.saved_wifi[found_idx].password) - 1] = '\0';
        } else {
            s_active_config.saved_wifi[found_idx].password[0] = '\0';
        }
    }

    // Luôn cập nhật mạng active hiện tại
    strncpy(s_active_config.wifi_ssid, ssid, sizeof(s_active_config.wifi_ssid) - 1);
    s_active_config.wifi_ssid[sizeof(s_active_config.wifi_ssid) - 1] = '\0';
    if (password) {
        strncpy(s_active_config.wifi_password, password, sizeof(s_active_config.wifi_password) - 1);
        s_active_config.wifi_password[sizeof(s_active_config.wifi_password) - 1] = '\0';
    } else {
        s_active_config.wifi_password[0] = '\0';
    }

    ESP_LOGI(TAG, "Saved Wi-Fi '%s' (Total saved: %u)", ssid, s_active_config.saved_wifi_count);
    return config_manager_save();
}

esp_err_t config_manager_delete_wifi(const char *ssid)
{
    if (!ssid || ssid[0] == '\0') return ESP_ERR_INVALID_ARG;
    int found_idx = -1;
    for (uint8_t i = 0; i < s_active_config.saved_wifi_count; i++) {
        if (strcmp(s_active_config.saved_wifi[i].ssid, ssid) == 0) {
            found_idx = i;
            break;
        }
    }
    if (found_idx < 0) return ESP_ERR_NOT_FOUND;

    for (uint8_t i = found_idx; i < s_active_config.saved_wifi_count - 1; i++) {
        s_active_config.saved_wifi[i] = s_active_config.saved_wifi[i + 1];
    }
    s_active_config.saved_wifi_count--;
    memset(&s_active_config.saved_wifi[s_active_config.saved_wifi_count], 0, sizeof(wifi_profile_t));

    // Nếu vừa xóa mạng đang active, chuyển sang mạng còn lại hoặc reset
    if (strcmp(s_active_config.wifi_ssid, ssid) == 0) {
        if (s_active_config.saved_wifi_count > 0) {
            strncpy(s_active_config.wifi_ssid, s_active_config.saved_wifi[0].ssid, sizeof(s_active_config.wifi_ssid) - 1);
            strncpy(s_active_config.wifi_password, s_active_config.saved_wifi[0].password, sizeof(s_active_config.wifi_password) - 1);
        } else {
            s_active_config.wifi_ssid[0] = '\0';
            s_active_config.wifi_password[0] = '\0';
        }
    }

    ESP_LOGI(TAG, "Deleted Wi-Fi '%s' (Remaining saved: %u)", ssid, s_active_config.saved_wifi_count);
    return config_manager_save();
}

esp_err_t config_manager_set_wifi(const char *ssid, const char *password)
{
    if (!ssid) return ESP_ERR_INVALID_ARG;
    return config_manager_add_or_update_wifi(ssid, password);
}

esp_err_t config_manager_set_softap_password(const char *password)
{
    if (password && password[0] != '\0' &&
        (strlen(password) < SOFTAP_MIN_PASS_LEN || strlen(password) >= sizeof(s_active_config.softap_password))) {
        return ESP_ERR_INVALID_ARG;   // WP-02: WPA2 needs 8..63, never open
    }
    if (!password || password[0] == '\0') {
        s_active_config.softap_password[0] = '\0';
    } else {
        strncpy(s_active_config.softap_password, password, sizeof(s_active_config.softap_password) - 1);
        s_active_config.softap_password[sizeof(s_active_config.softap_password) - 1] = '\0';
    }
    return config_manager_save();
}

esp_err_t config_manager_factory_reset(void)
{
    ESP_LOGW(TAG, "[FACTORY_RESET] Wiping user data (WP-07)...");

    // Local data: rules, schedules, device list (A/B copies), offline queue, old SD config files
    storage_remove(STORAGE_NAME_RULES);
    storage_remove(STORAGE_NAME_SCHEDULE);
    storage_remove(STORAGE_NAME_DEVICES);
    sensor_registry_init();   // drop the in-RAM registered/discovered tables too (consistent until reboot)
    static const char *const files[] = {
        "/sdcard/data/sync_queue.bin", "/sdcard/config.json", "/sdcard/config.json.bak",
        "/sdcard/rules.json", "/sdcard/schedule.json", "/spiffs/rules.json", "/spiffs/schedule.json",
        "/sdcard/rules.json.imported", "/sdcard/schedule.json.imported",
        "/spiffs/rules.json.imported", "/spiffs/schedule.json.imported",
    };
    for (size_t i = 0; i < sizeof(files) / sizeof(files[0]); i++) {
        unlink(files[i]);
    }

    // Wi-Fi list and user SoftAP password (softap_dflt is kept)
    s_active_config.wifi_ssid[0] = '\0';
    s_active_config.wifi_password[0] = '\0';
    s_active_config.softap_password[0] = '\0';
    s_active_config.saved_wifi_count = 0;
    memset(s_active_config.saved_wifi, 0, sizeof(s_active_config.saved_wifi));
    s_active_config.web_lan_enabled = true;

    // New secrets: whoever had the old PIN / API key loses access
    generate_api_key(s_active_config.api_key, sizeof(s_active_config.api_key));
    generate_claim_pin(s_claim_pin);

    esp_err_t ret = config_manager_save();

    nvs_handle_t h;
    if (nvs_open(NVS_NAMESPACE, NVS_READWRITE, &h) == ESP_OK) {
        nvs_set_u8(h, "fr_pending", 1);
        nvs_commit(h);
        nvs_close(h);
    }
    s_factory_reset_pending = true;

    nvs_handle_t wifi_h;
    if (nvs_open("wifi_cfg", NVS_READWRITE, &wifi_h) == ESP_OK) {
        nvs_erase_all(wifi_h);
        nvs_commit(wifi_h);
        nvs_close(wifi_h);
    }
    ESP_LOGW(TAG, "[FACTORY_RESET] Done: data wiped, claim PIN and API key regenerated.");
    return ret;
}

bool config_manager_factory_reset_pending(void)
{
    return s_factory_reset_pending;
}

void config_manager_clear_factory_reset_pending(void)
{
    s_factory_reset_pending = false;
    nvs_handle_t h;
    if (nvs_open(NVS_NAMESPACE, NVS_READWRITE, &h) == ESP_OK) {
        nvs_erase_key(h, "fr_pending");
        nvs_commit(h);
        nvs_close(h);
    }
}

esp_err_t config_manager_set_mqtt(const char *uri, uint16_t interval_s)
{
    if (!uri) return ESP_ERR_INVALID_ARG;
    strncpy(s_active_config.mqtt_broker_uri, uri, sizeof(s_active_config.mqtt_broker_uri) - 1);
    s_active_config.mqtt_broker_uri[sizeof(s_active_config.mqtt_broker_uri) - 1] = '\0';
    if (interval_s > 0) {
        s_active_config.mqtt_telemetry_interval_s = interval_s;
    }
    return config_manager_save();
}

esp_err_t config_manager_set_timezone(const char *tz)
{
    if (!tz || tz[0] == '\0') return ESP_ERR_INVALID_ARG;
    strncpy(s_active_config.timezone, tz, sizeof(s_active_config.timezone) - 1);
    s_active_config.timezone[sizeof(s_active_config.timezone) - 1] = '\0';
    return config_manager_save();
}

esp_err_t config_manager_set_gateway_id(const char *gw_id)
{
    if (!gw_id || gw_id[0] == '\0' || strlen(gw_id) >= sizeof(s_active_config.gateway_id)) {
        return ESP_ERR_INVALID_ARG;
    }
    strncpy(s_active_config.gateway_id, gw_id, sizeof(s_active_config.gateway_id) - 1);
    s_active_config.gateway_id[sizeof(s_active_config.gateway_id) - 1] = '\0';
    return config_manager_save();
}

esp_err_t config_manager_set_api_key(const char *key)
{
    if (!key || strlen(key) == 0 || strlen(key) >= sizeof(s_active_config.api_key)) {
        return ESP_ERR_INVALID_ARG;
    }
    strncpy(s_active_config.api_key, key, sizeof(s_active_config.api_key) - 1);
    s_active_config.api_key[sizeof(s_active_config.api_key) - 1] = '\0';
    return config_manager_save();
}

esp_err_t config_manager_set_web_lan_enabled(bool enabled)
{
    s_active_config.web_lan_enabled = enabled;
    return config_manager_save();
}

esp_err_t config_manager_save(void)
{
    nvs_handle_t handle;
    esp_err_t ret = nvs_open(NVS_NAMESPACE, NVS_READWRITE, &handle);
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "Failed to open NVS for writing: %s", esp_err_to_name(ret));
        return ret;
    }

    nvs_set_str(handle, "gw_id", s_active_config.gateway_id);
    nvs_set_str(handle, "timezone", s_active_config.timezone);

    if (s_active_config.wifi_ssid[0] != '\0') {
        nvs_set_str(handle, "wifi_ssid", s_active_config.wifi_ssid);
        nvs_set_str(handle, "wifi_pass", s_active_config.wifi_password);
    } else {
        nvs_erase_key(handle, "wifi_ssid");
        nvs_erase_key(handle, "wifi_pass");
    }

    nvs_set_u8(handle, "w_count", s_active_config.saved_wifi_count);
    for (uint8_t i = 0; i < MAX_SAVED_WIFI; i++) {
        char k_ssid[16], k_pass[16];
        snprintf(k_ssid, sizeof(k_ssid), "w_ssid_%u", i);
        snprintf(k_pass, sizeof(k_pass), "w_pass_%u", i);
        if (i < s_active_config.saved_wifi_count) {
            nvs_set_str(handle, k_ssid, s_active_config.saved_wifi[i].ssid);
            nvs_set_str(handle, k_pass, s_active_config.saved_wifi[i].password);
        } else {
            nvs_erase_key(handle, k_ssid);
            nvs_erase_key(handle, k_pass);
        }
    }

    nvs_set_str(handle, "softap_pass", s_active_config.softap_password);
    nvs_set_str(handle, "mqtt_uri", s_active_config.mqtt_broker_uri);
    nvs_set_u16(handle, "mqtt_interval", s_active_config.mqtt_telemetry_interval_s);
    nvs_set_u8(handle, "web_lan_en", s_active_config.web_lan_enabled ? 1 : 0);

    if (s_active_config.api_key[0] != '\0') {
        nvs_set_str(handle, "api_key", s_active_config.api_key);
    } else {
        nvs_erase_key(handle, "api_key");
    }

    if (is_valid_claim_pin(s_claim_pin)) {
        nvs_set_str(handle, "claim_pin", s_claim_pin);
    }

    ret = nvs_commit(handle);
    nvs_close(handle);

    if (ret == ESP_OK) {
        ESP_LOGI(TAG, "Configuration committed to NVS Flash successfully");
    } else {
        ESP_LOGE(TAG, "Failed to commit NVS changes: %s", esp_err_to_name(ret));
    }
    return ret;
}

void config_manager_print(void)
{
    printf("\n=== SMART CLOCK GATEWAY CONFIGURATION ===\n");
    printf("Gateway ID       : %s\n", s_active_config.gateway_id);
    printf("Device IMEI      : %s\n", config_manager_get_imei());
    printf("MAC Address      : %s\n", config_manager_get_mac_str());
    printf("Claim PIN        : %s\n", s_claim_pin[0] ? s_claim_pin : "(uninitialized)");
    printf("Timezone         : %s\n", s_active_config.timezone);
    printf("Wi-Fi SSID       : %s\n", s_active_config.wifi_ssid[0] ? s_active_config.wifi_ssid : "(not configured)");
    printf("Wi-Fi Password   : %s\n", s_active_config.wifi_password[0] ? "********" : "(none)");
    printf("SoftAP Password  : %s\n", s_active_config.softap_password[0] ? "******** (user)" : "******** (device default, see OLED)");
    printf("MQTT Broker URI  : %s\n", s_active_config.mqtt_broker_uri);
    printf("MQTT Interval    : %u s\n", s_active_config.mqtt_telemetry_interval_s);
    printf("API Key          : %s\n", s_active_config.api_key[0] ? s_active_config.api_key : "(none)");
    printf("Web LAN          : %s\n", s_active_config.web_lan_enabled ? "enabled" : "disabled");
    printf("=========================================\n\n");
}
