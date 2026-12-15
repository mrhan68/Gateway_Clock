/**
 * @file sensor_registry.h
 * @brief Registered BLE sensor list (persisted), MAC/name resolution, cloud-list merge,
 *        per-sensor offline tracking and the in-RAM discovered table.
 *
 * Pure logic: no NimBLE / event_bus / mqtt dependency. Persistence goes through
 * storage_save/storage_load(STORAGE_NAME_DEVICES). Time source: esp_timer_get_time().
 */
#ifndef SENSOR_REGISTRY_H
#define SENSOR_REGISTRY_H

#include <stdbool.h>
#include <stddef.h>
#include "cJSON.h"

#ifdef __cplusplus
extern "C" {
#endif

#define SENSOR_REGISTRY_MAX      16
#define SENSOR_DISCOVERED_MAX    16
#define SENSOR_ID_LEN            32
#define SENSOR_OFFLINE_TIMEOUT_US (60LL * 1000000LL)

typedef enum {
    SENSOR_ORIGIN_LOCAL = 0,
    SENSOR_ORIGIN_CLOUD = 1
} sensor_origin_t;

/** Empties RAM state (registered + discovered); does not touch storage. */
void   sensor_registry_init(void);
/** init + load registered list from storage; false if nothing valid (registry then empty). */
bool   sensor_registry_load(void);
/** Add or update; persists; false if invalid or table full. */
bool   sensor_registry_add(const char *device_id, const char *mac, sensor_origin_t origin);
/** Removes the entry; persists. */
bool   sensor_registry_remove(const char *device_id);
int    sensor_registry_count(void);
bool   sensor_registry_is_registered(const char *device_id);
/** true if registered; out = "" when no MAC bound. */
bool   sensor_registry_get_mac(const char *device_id, char *out, size_t out_sz);
/** list = JSON array or {"devices":[...]}; returns entries applied, -1 on invalid input (no change). */
int    sensor_registry_apply_cloud_list(const cJSON *list);
/** true + registered device_id if the advertisement belongs to a registered sensor. */
bool   sensor_registry_resolve(const char *mac, const char *adv_name, char *out_id, size_t out_sz);
/** Refreshes last-seen; returns true only on an offline->online transition. */
bool   sensor_registry_mark_seen(const char *device_id);
/** Ids that newly went offline (now - last_seen > 60 s), each once per offline episode. */
int    sensor_registry_poll_offline(char out_ids[][SENSOR_ID_LEN], int max);
void   sensor_registry_note_discovered(const char *mac, const char *name, int rssi,
                                       float temperature, bool has_humidity, float humidity);
int    sensor_registry_discovered_count(void);
/** Array of {mac_address, name, rssi, temperature, humidity (omitted when absent)}; caller deletes. */
cJSON *sensor_registry_discovered_json(void);

#ifdef __cplusplus
}
#endif

#endif /* SENSOR_REGISTRY_H */
