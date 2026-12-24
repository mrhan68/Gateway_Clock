#ifndef BLE_ADAPTER_H
#define BLE_ADAPTER_H

#include <stdint.h>
#include <stdbool.h>
#include "esp_err.h"
#include "event_bus.h"
#include "cJSON.h"

#ifdef __cplusplus
extern "C" {
#endif

#define BLE_MAX_DEVICES         16

// Note: ble_telemetry_t is defined in event_bus.h (FSD §4.1.5)

/**
 * @brief Initialize BLE Adapter: loads the persisted sensor registry, before any scan.
 *        Call right after storage_init(). No sensor is hard-coded.
 */
void ble_adapter_init(void);

/**
 * @brief Starts the NimBLE stack, the scanner and the 1 s offline checker.
 * Call once, after ble_adapter_init().
 */
void ble_adapter_start(void);

/**
 * @brief Register a sensor with local origin (persisted; survives cloud lists and reboots).
 * @param device_id Virtual ID known to Rule Engine / MQTT
 * @param mac       "AA:BB:CC:DD:EE:FF" or NULL / "" to bind by advertised name only
 * @return false if invalid, MAC already owned by another sensor, or table full
 */
bool ble_adapter_register_local(const char *device_id, const char *mac);

/** @brief Compatibility wrapper (serial_cli): same as ble_adapter_register_local, result ignored. */
void ble_adapter_register_device(const char *device_id, const char *mac_address);

/** @brief Remove a registered sensor (any origin) and persist. */
bool ble_adapter_remove_device(const char *device_id);

/**
 * @brief Apply the cloud config/devices list (cloud-origin entries only are pruned).
 * @return entries applied, -1 on invalid input (registry unchanged)
 */
int ble_adapter_apply_cloud_devices(const cJSON *list);

/**
 * @brief Legacy config/schedule "ble_sensors" / local config file path. Cloud-list semantics:
 *        never prunes local-origin entries; ignored once config/devices was received this boot.
 */
void ble_adapter_sync_devices_from_json(const cJSON *devices_arr);

bool ble_adapter_is_scanning(void);
void ble_adapter_start_scan(void);
void ble_adapter_stop_scan(void);
/** @brief Pause GAP scan to prioritize Wi-Fi provisioning radio time */
void ble_adapter_pause_scan(void);
/** @brief Resume GAP scan with standard coexistence duty cycle (30%) */
void ble_adapter_resume_scan(void);

/** @brief `ble status`: registered and discovered sensors listed separately. */
void ble_adapter_print_status(void);

/**
 * @brief Inject synthetic telemetry for a REGISTERED sensor (unregistered ids are rejected).
 * @param has_hum false -> telemetry carries no humidity (hum ignored)
 */
void ble_adapter_inject_test_packet(const char *device_id, float temp, bool has_hum, float hum);

/**
 * @brief Registered sensors: [{device_id, mac_address, origin("local"|"cloud"), last_value,
 *        last_humidity, packet_count, online, registered}]. Caller deletes; NULL on OOM.
 */
cJSON *ble_adapter_get_devices_json(void);

/** @brief Discovered (unregistered) advertisers, see sensor_registry_discovered_json. Caller deletes. */
cJSON *ble_adapter_get_discovered_json(void);

#ifdef __cplusplus
}
#endif

#endif // BLE_ADAPTER_H
