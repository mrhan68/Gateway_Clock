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
#include <stdint.h>
#include "cJSON.h"

#ifdef __cplusplus
extern "C" {
#endif

#define SENSOR_REGISTRY_MAX      16
#define SENSOR_DISCOVERED_MAX    16
#define SENSOR_ID_LEN            32
#define SENSOR_OFFLINE_TIMEOUT_US (60LL * 1000000LL)
#define SENSOR_FAULT_AFTER_US     (60LL * 1000000LL)        /* no usable reading -> FAULTY */
#define SENSOR_RECOVER_AFTER_US   (60LL * 1000000LL)        /* good readings -> usable again */
#define SENSOR_UNSTABLE_DROPS     3
#define SENSOR_UNSTABLE_WINDOW_US (3600LL * 1000000LL)
#define SENSOR_TEMP_MIN_C         (-40.0f)
#define SENSOR_TEMP_MAX_C         85.0f
#define SENSOR_HUM_MIN_PCT        0.0f
#define SENSOR_HUM_MAX_PCT        100.0f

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
/** Finite, -40..85 C and, when has_humidity, 0..100 %RH (inclusive); humidity ignored otherwise. */
bool   sensor_reading_in_range(float temperature, bool has_humidity, float humidity);
/** Call for every packet of a registered sensor, after sensor_registry_mark_seen().
 *  true = use this reading; false = out of range, sensor FAULTY, or unknown id. */
bool   sensor_registry_note_reading(const char *device_id, bool in_range);
bool   sensor_registry_is_faulty(const char *device_id);
/** true if unknown or silent for more than SENSOR_OFFLINE_TIMEOUT_US. */
bool   sensor_registry_is_silent(const char *device_id);
/** Ids that newly became FAULTY, each once per episode; call every 1 s. */
int    sensor_registry_poll_faulty(char out_ids[][SENSOR_ID_LEN], int max);
typedef struct {
    char    device_id[SENSOR_ID_LEN];
    int     drops;                 /* drops inside the last 60 min (history keeps at most 16) */
    int64_t last_drop_age_us;
} sensor_unstable_t;
/** A sensor_unstable report still waiting to be sent, or false; does not consume it.
 *  Reports whose last drop is more than 60 min old are discarded here. */
bool   sensor_registry_next_unstable(sensor_unstable_t *out);
/** The report last returned for this sensor was handed to MQTT. */
void   sensor_registry_unstable_reported(const char *device_id);
void   sensor_registry_note_discovered(const char *mac, const char *name, int rssi,
                                       float temperature, bool has_humidity, float humidity);
int    sensor_registry_discovered_count(void);
/** Array of {mac_address, name, rssi, temperature, humidity (omitted when absent)}; caller deletes. */
cJSON *sensor_registry_discovered_json(void);

#ifdef __cplusplus
}
#endif

#endif /* SENSOR_REGISTRY_H */
