#ifndef CONFIG_MANAGER_H
#define CONFIG_MANAGER_H

#include <stdint.h>
#include <stdbool.h>
#include <stddef.h>
#include "esp_err.h"

#ifdef __cplusplus
extern "C" {
#endif

#define MAX_SAVED_WIFI 5

typedef struct {
    char ssid[32];
    char password[64];
} wifi_profile_t;

typedef struct {
    char gateway_id[32];
    char timezone[32];
    char wifi_ssid[32];
    char wifi_password[64];
    char softap_password[64];
    char mqtt_broker_uri[128];
    char mqtt_username[64];
    char mqtt_password[64];
    uint16_t mqtt_telemetry_interval_s;
    uint8_t saved_wifi_count;
    wifi_profile_t saved_wifi[MAX_SAVED_WIFI];
    char api_key[33];
    char softap_default[11];   // WP-02: per-device default SoftAP password, NVS "softap_dflt", never changes
    bool web_lan_enabled;      // VD-09: LAN Web UI & REST API enabled (default true, NVS "web_lan_en")
} gateway_config_t;

#define SOFTAP_DEFAULT_LEN 10
#define SOFTAP_MIN_PASS_LEN 8

/**
 * @brief Khởi tạo NVS Flash và nạp cấu hình hệ thống
 */
esp_err_t config_manager_init(void);

/**
 * @brief Lấy con trỏ cấu hình hiện tại đang áp dụng
 */
const gateway_config_t* config_manager_get(void);

/**
 * @brief Cập nhật thông tin Wi-Fi
 */
esp_err_t config_manager_set_wifi(const char *ssid, const char *password);

/**
 * @brief Lấy số lượng mạng Wi-Fi đã lưu trong NVS
 */
uint8_t config_manager_get_saved_wifi_count(void);

/**
 * @brief Lấy thông tin mạng Wi-Fi đã lưu theo chỉ số (0..count-1)
 */
bool config_manager_get_saved_wifi(uint8_t index, char *out_ssid, size_t ssid_len, char *out_pass, size_t pass_len);

/**
 * @brief Thêm mới hoặc cập nhật mật khẩu mạng Wi-Fi vào danh sách NVS
 */
esp_err_t config_manager_add_or_update_wifi(const char *ssid, const char *password);

/**
 * @brief Xóa mạng Wi-Fi khỏi danh sách đã lưu trong NVS
 */
esp_err_t config_manager_delete_wifi(const char *ssid);

/**
 * @brief WP-02: user SoftAP password (8..63 chars). "" → back to softap_dflt. Shorter → ESP_ERR_INVALID_ARG.
 */
esp_err_t config_manager_set_softap_password(const char *password);

/**
 * @brief WP-07 factory reset (data part). Wipes: rules, schedules, device list (storage),
 *        Wi-Fi list, user softap_pass, sync_queue.bin, old SD config files. Regenerates claim PIN
 *        and API key. Keeps gw_id, IMEI/MAC, softap_dflt, timezone, MQTT URI, CSV logs.
 *        Sets the NVS flag "fr_pending" so the cloud is told on the next MQTT connection.
 *        Does NOT reboot — callers use supervisor_factory_reset() (OLED + reboot).
 */
esp_err_t config_manager_factory_reset(void);

/** WP-07: true while system/factory_reset has not been published yet. */
bool config_manager_factory_reset_pending(void);

/** WP-07: clears the pending flag once system/factory_reset is queued to the broker. */
void config_manager_clear_factory_reset_pending(void);

/** WP-02: password the SoftAP uses — softap_pass if the user set one, else softap_dflt. Never empty. */
const char *config_manager_get_softap_effective_password(void);

/** WP-02: fills out[SOFTAP_DEFAULT_LEN+1] from the hardware RNG, unambiguous alphabet. */
void config_manager_generate_softap_default(char *out);

/** WP-02: true when every char of pw is from the unambiguous alphabet and length == SOFTAP_DEFAULT_LEN. */
bool config_manager_is_valid_softap_default(const char *pw);

/**
 * @brief Cập nhật thông tin MQTT Broker
 */
esp_err_t config_manager_set_mqtt(const char *uri, uint16_t interval_s);

/**
 * @brief Cập nhật chuỗi POSIX Timezone (VD: "ICT-7")
 */
esp_err_t config_manager_set_timezone(const char *tz);

/**
 * @brief Cập nhật Gateway ID (1..31 ký tự)
 */
esp_err_t config_manager_set_gateway_id(const char *gw_id);

/**
 * @brief Cập nhật Local REST API key (8..32 ký tự)
 */
esp_err_t config_manager_set_api_key(const char *key);

/**
 * @brief VD-09: Bật/tắt Web Server trên mạng LAN (mặc định true)
 */
esp_err_t config_manager_set_web_lan_enabled(bool enabled);

/**
 * @brief Nạp cấu hình từ tệp JSON trên hệ thống tệp (LittleFS / SD card)
 * @param filepath Đường dẫn tệp (mặc định "/storage/config.json" nếu truyền NULL)
 */
esp_err_t config_manager_load_from_file(const char *filepath);

/**
 * @brief Lưu toàn bộ cấu hình vào bộ nhớ NVS Flash nội bộ
 */
esp_err_t config_manager_save(void);

/**
 * @brief In cấu hình hiện tại ra Serial Console
 */
void config_manager_print(void);

/**
 * @brief Tính toán mã IMEI 15 chữ số chuẩn Luhn từ địa chỉ MAC 6 byte (PA2)
 */
void config_manager_compute_imei(const uint8_t mac[6], char *out_imei, size_t out_len);

/**
 * @brief Lấy mã IMEI 15 chữ số của thiết bị (từ factory eFuse MAC)
 */
const char *config_manager_get_imei(void);

/**
 * @brief Lấy chuỗi địa chỉ MAC gốc dạng "XX:XX:XX:XX:XX:XX" (in hoa)
 */
const char *config_manager_get_mac_str(void);

/**
 * @brief Lấy mã Pairing PIN 6 ký tự hiện tại (Proof of Possession)
 */
const char *config_manager_get_claim_pin(void);

/**
 * @brief Xoay (tạo mới) mã Pairing PIN 6 ký tự và lưu vào NVS
 */
esp_err_t config_manager_rotate_claim_pin(void);

#ifdef __cplusplus
}
#endif

#endif // CONFIG_MANAGER_H
