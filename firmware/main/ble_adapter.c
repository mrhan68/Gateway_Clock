#include "ble_adapter.h"
#include <stdio.h>
#include <string.h>
#include <stdlib.h>
#include <math.h>
#include <time.h>
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "freertos/queue.h"
#include "freertos/semphr.h"
#include "event_bus.h"
#include "supervisor.h"
#include "rule_engine.h"
#include "sensor_registry.h"
#include "storage.h"
#include "mqtt_adapter.h"

/* NimBLE Stack Includes */
#include "nimble/nimble_port.h"
#include "nimble/nimble_port_freertos.h"
#include "host/ble_hs.h"
#include "host/ble_hs_adv.h"
#include "host/util/util.h"
#include "services/gap/ble_svc_gap.h"

static const char *TAG = "BLE_ADAPTER";

/* The registered sensor list (identity, MAC, origin, offline tracking) and the discovered
 * table live in sensor_registry. This file only keeps runtime statistics per registered id
 * and the per-MAC publish rate limiter for gateway/<id>/ble/discovered. */

#define DISCOVERED_PUBLISH_INTERVAL_MS  60000

typedef struct {
    bool     used;
    char     device_id[SENSOR_ID_LEN];
    float    last_value;
    float    last_humidity;
    bool     has_humidity;     /* latest reading carried humidity */
    TickType_t last_post_tick;
    bool     posted_once;
    bool     offline;
    uint32_t packet_count;
} ble_stat_t;

typedef struct {
    bool       used;
    char       mac[18];
    TickType_t last_pub_tick;
} disc_pub_t;

static ble_stat_t s_stats[BLE_MAX_DEVICES];
static disc_pub_t s_disc_pub[SENSOR_DISCOVERED_MAX];
static SemaphoreHandle_t s_device_mutex = NULL;
static bool s_cloud_devices_seen = false;   /* config/devices received this boot */

static TaskHandle_t s_ble_scan_task_handle = NULL;
static bool s_scan_active = false;
static bool s_scanning_enabled = true;
static bool s_nimble_synced = false;

/* Forward declarations */
static void ble_gap_start_disc(void);
static int ble_gap_event(struct ble_gap_event *event, void *arg);
static void ble_host_task(void *param);
static void ble_on_sync(void);
static void ble_on_reset(int reason);

static void lock_devices(void)
{
    if (s_device_mutex != NULL) {
        xSemaphoreTake(s_device_mutex, portMAX_DELAY);
    }
}

static void unlock_devices(void)
{
    if (s_device_mutex != NULL) {
        xSemaphoreGive(s_device_mutex);
    }
}

/* Caller holds the lock. Finds or allocates the stats slot for a registered id. */
static ble_stat_t *stat_get_locked(const char *device_id)
{
    ble_stat_t *free_slot = NULL;
    for (int i = 0; i < BLE_MAX_DEVICES; i++) {
        if (s_stats[i].used) {
            if (strcmp(s_stats[i].device_id, device_id) == 0) return &s_stats[i];
            /* reclaim slots of sensors that were removed / pruned by a cloud list */
            if (free_slot == NULL && !sensor_registry_is_registered(s_stats[i].device_id)) {
                s_stats[i].used = false;
                free_slot = &s_stats[i];
            }
        } else if (free_slot == NULL) {
            free_slot = &s_stats[i];
        }
    }
    if (free_slot == NULL) return NULL;
    memset(free_slot, 0, sizeof(*free_slot));
    free_slot->used = true;
    strncpy(free_slot->device_id, device_id, sizeof(free_slot->device_id) - 1);
    return free_slot;
}

static void stat_drop(const char *device_id)
{
    lock_devices();
    for (int i = 0; i < BLE_MAX_DEVICES; i++) {
        if (s_stats[i].used && strcmp(s_stats[i].device_id, device_id) == 0) {
            s_stats[i].used = false;
        }
    }
    unlock_devices();
}

/* ------------------------------------------------------------------------- */
/* Registration API (thread-safe: sensor_registry has its own mutex)          */
/* ------------------------------------------------------------------------- */

bool ble_adapter_register_local(const char *device_id, const char *mac)
{
    if (device_id == NULL || device_id[0] == '\0') return false;
    bool ok = sensor_registry_add(device_id, mac != NULL ? mac : "", SENSOR_ORIGIN_LOCAL);
    if (ok) {
        ESP_LOGI(TAG, "Registered local BLE sensor '%s' (MAC: %s)", device_id,
                 (mac != NULL && mac[0] != '\0') ? mac : "unbound");
    } else {
        ESP_LOGW(TAG, "Register of BLE sensor '%s' rejected (invalid id/MAC, MAC owned by another sensor, or table full)",
                 device_id);
    }
    return ok;
}

void ble_adapter_register_device(const char *device_id, const char *mac_address)
{
    (void)ble_adapter_register_local(device_id, mac_address);
}

bool ble_adapter_remove_device(const char *device_id)
{
    if (device_id == NULL) return false;
    bool ok = sensor_registry_remove(device_id);
    if (ok) {
        stat_drop(device_id);
        ESP_LOGI(TAG, "Removed BLE sensor '%s'", device_id);
    }
    return ok;
}

int ble_adapter_apply_cloud_devices(const cJSON *list)
{
    int n = sensor_registry_apply_cloud_list(list);
    if (n >= 0) {
        s_cloud_devices_seen = true;
        ESP_LOGI(TAG, "[CLOUD SYNC] config/devices applied: %d sensor(s), registry now %d",
                 n, sensor_registry_count());
    } else {
        ESP_LOGW(TAG, "[CLOUD SYNC] config/devices rejected (invalid list), registry unchanged");
    }
    return n;
}

/* Legacy channel: config/schedule.ble_sensors (fw <= 2.2.1 era, and local config file import).
 * Cloud-list semantics (only cloud-origin entries are pruned, local ones survive). Ignored once
 * config/devices has been received this boot (it is the authoritative channel); an empty or
 * entry-less array never prunes anything. */
void ble_adapter_sync_devices_from_json(const cJSON *devices_arr)
{
    if (devices_arr == NULL || !cJSON_IsArray(devices_arr)) return;
    if (s_cloud_devices_seen) {
        ESP_LOGD(TAG, "ble_sensors ignored: config/devices is authoritative");
        return;
    }
    cJSON *norm = cJSON_CreateArray();
    if (norm == NULL) return;
    const cJSON *item;
    cJSON_ArrayForEach(item, devices_arr) {
        if (!cJSON_IsObject(item)) continue;
        const cJSON *id = cJSON_GetObjectItem(item, "device_id");
        if (!id) id = cJSON_GetObjectItem(item, "id");
        const cJSON *mac = cJSON_GetObjectItem(item, "mac_address");
        if (!mac) mac = cJSON_GetObjectItem(item, "mac");
        if (!cJSON_IsString(id) || id->valuestring[0] == '\0') continue;
        cJSON *o = cJSON_CreateObject();
        if (o == NULL) continue;
        cJSON_AddStringToObject(o, "device_id", id->valuestring);
        cJSON_AddStringToObject(o, "mac_address", cJSON_IsString(mac) ? mac->valuestring : "");
        cJSON_AddItemToArray(norm, o);
    }
    if (cJSON_GetArraySize(norm) > 0) {
        int n = sensor_registry_apply_cloud_list(norm);
        ESP_LOGI(TAG, "[CLOUD SYNC] legacy ble_sensors applied: %d sensor(s)", n);
    }
    cJSON_Delete(norm);
}

/* ------------------------------------------------------------------------- */
/* Telemetry path                                                             */
/* ------------------------------------------------------------------------- */

static void post_telemetry(const char *device_id, float temp, bool has_hum, float hum)
{
    ble_telemetry_t *telem = (ble_telemetry_t *)calloc(1, sizeof(ble_telemetry_t));
    if (telem == NULL) return;
    strncpy(telem->device_id, device_id, sizeof(telem->device_id) - 1);
    telem->temperature = temp;
    telem->has_humidity = has_hum;
    telem->humidity = has_hum ? hum : 0.0f;
    telem->valid = isfinite(temp) && (!has_hum || isfinite(hum));
    telem->timestamp = (uint32_t)time(NULL);
    event_bus_post(EVT_BLE_DEVICE_DATA, telem, sizeof(ble_telemetry_t), false);
}

/* Delivery for an id that sensor_registry_resolve() / is_registered() already accepted.
 * Marks the sensor seen (every packet), drops impossible readings and readings of a FAULTY
 * sensor before anything else sees them, rate-limits to 1 event / 2 s unless the value moved. */
static void deliver_registered(const char *device_id, const char *mac, int rssi,
                               float temp, bool has_hum, float hum, bool force)
{
    if (sensor_registry_mark_seen(device_id)) {
        printf("[BLE] sensor %s ONLINE\n", device_id);
        fflush(stdout);
    }

    bool was_faulty = sensor_registry_is_faulty(device_id);
    bool use = sensor_registry_note_reading(device_id,
                                            sensor_reading_in_range(temp, has_hum, hum));
    if (use && was_faulty) {
        printf("[BLE] sensor %s RECOVERED\n", device_id);
        fflush(stdout);
    }

    lock_devices();
    ble_stat_t *st = stat_get_locked(device_id);
    if (st == NULL) {
        unlock_devices();
        return;
    }
    st->offline = false;
    if (!use) {                       /* last value, packet count and rate limiter untouched */
        unlock_devices();
        ESP_LOGD(TAG, "Reading of '%s' dropped (out of range or sensor FAULTY)", device_id);
        return;
    }
    TickType_t now = xTaskGetTickCount();
    bool sig_change = !st->posted_once ||
                      (fabsf(temp - st->last_value) >= 0.2f) ||
                      (has_hum && (!st->has_humidity || fabsf(hum - st->last_humidity) >= 0.5f));
    st->packet_count++;
    if (!force && st->posted_once && (now - st->last_post_tick < pdMS_TO_TICKS(2000)) && !sig_change) {
        unlock_devices();
        return;
    }
    st->posted_once = true;
    st->last_post_tick = now;
    st->last_value = temp;
    st->has_humidity = has_hum;
    if (has_hum) st->last_humidity = hum;
    unlock_devices();

    if (has_hum) {
        printf("\n[BLE] Sensor '%s' (MAC: %s, RSSI: %d dBm) -> Temp=%.2f C, Hum=%.2f %%\n",
               device_id, mac, rssi, temp, hum);
    } else {
        printf("\n[BLE] Sensor '%s' (MAC: %s, RSSI: %d dBm) -> Temp=%.2f C\n",
               device_id, mac, rssi, temp);
    }
    fflush(stdout);

    post_telemetry(device_id, temp, has_hum, hum);
}

/* true when this MAC may be published now (and records the attempt as taken). */
static bool discovered_publish_due(const char *mac)
{
    TickType_t now = xTaskGetTickCount();
    bool due = false;
    lock_devices();
    disc_pub_t *slot = NULL, *oldest = NULL;
    for (int i = 0; i < SENSOR_DISCOVERED_MAX; i++) {
        if (s_disc_pub[i].used && strcasecmp(s_disc_pub[i].mac, mac) == 0) { slot = &s_disc_pub[i]; break; }
        if (!s_disc_pub[i].used) { if (slot == NULL) slot = &s_disc_pub[i]; }
        else if (oldest == NULL || (now - s_disc_pub[i].last_pub_tick) > (now - oldest->last_pub_tick)) {
            oldest = &s_disc_pub[i];
        }
    }
    if (slot != NULL && slot->used) {
        due = (now - slot->last_pub_tick) >= pdMS_TO_TICKS(DISCOVERED_PUBLISH_INTERVAL_MS);
    } else {
        due = true;
        if (slot == NULL) slot = oldest;
    }
    if (due && slot != NULL) {
        slot->used = true;
        strncpy(slot->mac, mac, sizeof(slot->mac) - 1);
        slot->mac[sizeof(slot->mac) - 1] = '\0';
        slot->last_pub_tick = now;
    }
    unlock_devices();
    return due;
}

static void discovered_publish_undo(const char *mac)
{
    lock_devices();
    for (int i = 0; i < SENSOR_DISCOVERED_MAX; i++) {
        if (s_disc_pub[i].used && strcasecmp(s_disc_pub[i].mac, mac) == 0) s_disc_pub[i].used = false;
    }
    unlock_devices();
}

static void publish_discovered(const char *mac, const char *name, int rssi,
                               float temp, bool has_hum, float hum, const char *format)
{
    if (!mqtt_adapter_is_connected()) return;      /* retry on a later packet, nothing recorded */
    if (!discovered_publish_due(mac)) return;

    cJSON *o = cJSON_CreateObject();
    bool ok = false;
    if (o != NULL) {
        cJSON_AddStringToObject(o, "mac_address", mac);
        cJSON_AddStringToObject(o, "name", name);
        cJSON_AddNumberToObject(o, "rssi", rssi);
        cJSON_AddNumberToObject(o, "temperature", isfinite(temp) ? (double)temp : 0.0);
        if (has_hum && isfinite(hum)) cJSON_AddNumberToObject(o, "humidity", (double)hum);
        cJSON_AddStringToObject(o, "format", format);
        char *str = cJSON_PrintUnformatted(o);
        cJSON_Delete(o);
        if (str != NULL) {
            ok = mqtt_adapter_publish_discovered(str);
            cJSON_free(str);
        }
    }
    if (!ok) {
        discovered_publish_undo(mac);
    } else {
        printf("[BLE] Unregistered advertiser %s ('%s', %d dBm) published to ble/discovered\n", mac, name, rssi);
        fflush(stdout);
    }
}

static void handle_advertisement(const char *mac, const char *name, int rssi,
                                 float temp, bool has_hum, float hum, const char *format)
{
    char id[SENSOR_ID_LEN];
    if (sensor_registry_resolve(mac, name, id, sizeof(id))) {
        deliver_registered(id, mac, rssi, temp, has_hum, hum, false);
        return;
    }
    /* Not registered: never produces EVT_BLE_DEVICE_DATA. */
    sensor_registry_note_discovered(mac, name, rssi, temp, has_hum, hum);
    publish_discovered(mac, name, rssi, temp, has_hum, hum, format);
}

void ble_adapter_inject_test_packet(const char *device_id, float temp, bool has_hum, float hum)
{
    if (device_id == NULL || device_id[0] == '\0' || !sensor_registry_is_registered(device_id)) {
        printf("[BLE] inject rejected: '%s' is not a registered sensor (register it first)\n",
               device_id != NULL ? device_id : "");
        fflush(stdout);
        return;
    }
    printf("\n[BLE] Injecting synthetic test telemetry: Dev='%s', Temp=%.2f C", device_id, temp);
    if (has_hum) printf(", Hum=%.2f %%", hum);
    printf("\n");
    fflush(stdout);
    deliver_registered(device_id, "injected", 0, temp, has_hum, hum, true);
}

/* Offline and FAULTY alerts drive the relay fail-safe (rule_engine, relay_controller). */
static void post_sensor_alert(const char *device_id, alert_type_t type)
{
    device_alert_t *alert = (device_alert_t *)calloc(1, sizeof(device_alert_t));
    if (alert != NULL) {
        strncpy(alert->device_id, device_id, sizeof(alert->device_id) - 1);
        alert->alert_type = type;
        alert->monotonic_time_us = esp_timer_get_time();
        alert->timestamp = (uint32_t)time(NULL);
        event_bus_post(EVT_DEVICE_OFFLINE_ALERT, alert, sizeof(device_alert_t), false);
    }
}

/* Offline checker, runs once per second from ble_scan_task. */
static void check_offline_sensors(void)
{
    char ids[8][SENSOR_ID_LEN];
    int n = sensor_registry_poll_offline(ids, 8);
    for (int i = 0; i < n; i++) {
        printf("[BLE] sensor %s OFFLINE\n", ids[i]);
        fflush(stdout);
        ESP_LOGW(TAG, "Sensor '%s' OFFLINE (no packet for > 60 s)", ids[i]);

        lock_devices();
        ble_stat_t *st = stat_get_locked(ids[i]);
        if (st != NULL) st->offline = true;
        unlock_devices();

        /* A FAULTY sensor already raised its alert: do not apply the fail-safe twice. */
        if (!sensor_registry_is_faulty(ids[i])) {
            post_sensor_alert(ids[i], ALERT_SENSOR_OFFLINE);
        }
    }
}

static void check_faulty_sensors(void)
{
    char ids[8][SENSOR_ID_LEN];
    int n = sensor_registry_poll_faulty(ids, 8);
    for (int i = 0; i < n; i++) {
        printf("[BLE] sensor %s FAULTY\n", ids[i]);
        fflush(stdout);
        ESP_LOGW(TAG, "Sensor '%s' FAULTY (only out-of-range readings for 60 s)", ids[i]);
        post_sensor_alert(ids[i], ALERT_SENSOR_CORRUPTED);
    }
}

/* A sensor_unstable report stays pending in the registry until MQTT accepts it. */
static void send_unstable_report(void)
{
    sensor_unstable_t rep;
    if (!mqtt_adapter_is_connected() || !sensor_registry_next_unstable(&rep)) return;
    if (mqtt_adapter_publish_sensor_unstable(rep.device_id, rep.drops,
                                             (uint32_t)(rep.last_drop_age_us / 1000000LL))) {
        sensor_registry_unstable_reported(rep.device_id);
        ESP_LOGW(TAG, "Sensor '%s' unstable (%d drops in 60 min) reported", rep.device_id, rep.drops);
    }
}

static void ble_scan_task(void *pvParameters)
{
    ESP_LOGI(TAG, "BLE Scan & Worker Task started on Core %d (Prio %d)",
             xPortGetCoreID(), (int)uxTaskPriorityGet(NULL));

    while (1) {
        supervisor_report_heartbeat(TASK_HEARTBEAT_BLE);

        if (s_nimble_synced && s_scanning_enabled && !s_scan_active) {
            ble_gap_start_disc();
        }

        check_offline_sensors();
        check_faulty_sensors();
        send_unstable_report();

        vTaskDelay(pdMS_TO_TICKS(1000));
    }
}

static int parse_advertisement_data(const struct ble_gap_disc_desc *disc)
{
    char mac_str[18];
    snprintf(mac_str, sizeof(mac_str), "%02X:%02X:%02X:%02X:%02X:%02X",
             disc->addr.val[5], disc->addr.val[4], disc->addr.val[3],
             disc->addr.val[2], disc->addr.val[1], disc->addr.val[0]);

    struct ble_hs_adv_fields fields;
    int rc = ble_hs_adv_parse_fields(&fields, disc->data, disc->length_data);
    if (rc != 0) {
        return 0;
    }

    char name_str[33] = {0};
    if (fields.name != NULL && fields.name_len > 0) {
        int len = (fields.name_len < 32) ? fields.name_len : 31;
        memcpy(name_str, fields.name, len);
        name_str[len] = '\0';
    }

    bool found_telemetry = false;
    float temp_val = 0.0f;
    float hum_val = 0.0f;
    bool has_hum = false;
    const char *format = "unknown";

    // A. Parse 16-bit Service Data (UUID 0x181A Environmental Sensing or 0xFCD2 BTHome)
    if (fields.svc_data_uuid16 != NULL && fields.svc_data_uuid16_len >= 2) {
        uint16_t uuid16 = (uint16_t)(fields.svc_data_uuid16[0] | (fields.svc_data_uuid16[1] << 8));

        if (uuid16 == 0x181A && fields.svc_data_uuid16_len >= 4) {
            // Environmental Sensing Service (0x181A)
            int16_t raw_t = (int16_t)(fields.svc_data_uuid16[2] | (fields.svc_data_uuid16[3] << 8));
            temp_val = raw_t * 0.01f;
            found_telemetry = true;
            format = "env_sensing";

            if (fields.svc_data_uuid16_len >= 6) {
                uint16_t raw_h = (uint16_t)(fields.svc_data_uuid16[4] | (fields.svc_data_uuid16[5] << 8));
                hum_val = raw_h * 0.01f;
                has_hum = true;
            }
        } else if (uuid16 == 0xFCD2 && fields.svc_data_uuid16_len >= 3) {
            // BTHome V2 format (UUID 0xFCD2)
            format = "bthome";
            int idx = 3;
            while (idx < fields.svc_data_uuid16_len) {
                uint8_t obj_id = fields.svc_data_uuid16[idx++];
                if (obj_id == 0x02 && idx + 2 <= fields.svc_data_uuid16_len) {
                    int16_t raw_t = (int16_t)(fields.svc_data_uuid16[idx] | (fields.svc_data_uuid16[idx + 1] << 8));
                    temp_val = raw_t * 0.01f;
                    found_telemetry = true;
                    idx += 2;
                } else if (obj_id == 0x03 && idx + 2 <= fields.svc_data_uuid16_len) {
                    uint16_t raw_h = (uint16_t)(fields.svc_data_uuid16[idx] | (fields.svc_data_uuid16[idx + 1] << 8));
                    hum_val = raw_h * 0.01f;
                    has_hum = true;
                    idx += 2;
                } else if (obj_id == 0x01 && idx + 1 <= fields.svc_data_uuid16_len) {
                    idx += 1;
                } else {
                    break;
                }
            }
        }
    }

    // B. Parse Manufacturer Specific Data (AD Type 0xFF) for custom TEMP: string
    if (!found_telemetry && fields.mfg_data != NULL && fields.mfg_data_len > 4) {
        char mfg_str[64] = {0};
        int mlen = (fields.mfg_data_len < 63) ? fields.mfg_data_len : 63;
        memcpy(mfg_str, fields.mfg_data, mlen);
        mfg_str[mlen] = '\0';
        char *p = strstr(mfg_str, "TEMP:");
        if (p) {
            temp_val = strtof(p + 5, NULL);
            found_telemetry = true;
            format = "mfg_text";
        }
    }

    if (!found_telemetry) {
        return 0;
    }

    handle_advertisement(mac_str, name_str, disc->rssi, temp_val, has_hum, hum_val, format);
    return 1;
}

static int ble_gap_event(struct ble_gap_event *event, void *arg)
{
    switch (event->type) {
    case BLE_GAP_EVENT_DISC:
        parse_advertisement_data(&event->disc);
        return 0;

    case BLE_GAP_EVENT_DISC_COMPLETE:
        s_scan_active = false;
        ESP_LOGD(TAG, "GAP discovery complete");
        return 0;

    default:
        return 0;
    }
}

static void ble_gap_start_disc(void)
{
    if (!s_nimble_synced) {
        return;
    }
    if (!s_scanning_enabled) {
        ESP_LOGI(TAG, "BLE scan is currently paused for Wi-Fi provisioning");
        return;
    }

    uint8_t own_addr_type;
    int rc = ble_hs_id_infer_auto(0, &own_addr_type);
    if (rc != 0) {
        ESP_LOGE(TAG, "Error determining address type; rc=%d", rc);
        return;
    }

    struct ble_gap_disc_params disc_params;
    memset(&disc_params, 0, sizeof(disc_params));
    disc_params.filter_duplicates = 0; // Receive repeated beacon packets
    disc_params.passive = 1;           // Passive scan
    // 30% duty cycle for Wi-Fi/BLE Software Coexistence:
    // Unit is 0.625 ms: 160 * 0.625ms = 100ms interval, 48 * 0.625ms = 30ms window
    disc_params.itvl = 160;
    disc_params.window = 48;
    disc_params.filter_policy = 0;
    disc_params.limited = 0;

    rc = ble_gap_disc(own_addr_type, BLE_HS_FOREVER, &disc_params, ble_gap_event, NULL);
    if (rc != 0 && rc != BLE_HS_EALREADY) {
        ESP_LOGE(TAG, "Error initiating GAP discovery; rc=%d", rc);
        s_scan_active = false;
    } else {
        s_scan_active = true;
        ESP_LOGI(TAG, "GAP passive scanner active (Coexistence: 30%% Duty Cycle, itvl=100ms, win=30ms)");
    }
}

static void ble_on_sync(void)
{
    int rc = ble_hs_util_ensure_addr(0);
    if (rc != 0) {
        ESP_LOGE(TAG, "Error ensuring identity address: %d", rc);
        return;
    }
    s_nimble_synced = true;
    ESP_LOGI(TAG, "NimBLE host synced. Starting BLE GAP scanner...");
    ble_gap_start_disc();
}

static void ble_on_reset(int reason)
{
    ESP_LOGE(TAG, "NimBLE host reset; reason=%d", reason);
    s_nimble_synced = false;
    s_scan_active = false;
}

static void ble_host_task(void *param)
{
    ESP_LOGI(TAG, "NimBLE Host Task Started");
    nimble_port_run(); // Runs until nimble_port_stop()
    nimble_port_freertos_deinit();
}

void ble_adapter_init(void)
{
    if (s_device_mutex == NULL) {
        s_device_mutex = xSemaphoreCreateMutex();
    }

    /* Persisted registered list first, before any scan can start. Empty if nothing stored.
     * Load it only once: every load restarts the sensors' 60 s offline timers. */
    bool loaded = sensor_registry_load();
    ESP_LOGI(TAG, "Sensor registry loaded (%s): %d registered sensor(s)",
             loaded ? "from storage" : "empty", sensor_registry_count());
}

void ble_adapter_start(void)
{
    // Initialize NimBLE host stack
    esp_err_t ret = nimble_port_init();
    if (ret != ESP_OK) {
        ESP_LOGE(TAG, "Failed to initialize nimble port: %d (offline checker still runs)", ret);
    } else {
        ble_hs_cfg.reset_cb = ble_on_reset;
        ble_hs_cfg.sync_cb = ble_on_sync;

        ble_svc_gap_device_name_set("SmartClockGateway");

        // Start NimBLE Host Task
        nimble_port_freertos_init(ble_host_task);
    }

    // Start BLE Scan & Worker task (1 s: scan keep-alive, offline checker) on Core 0, priority 5
    xTaskCreatePinnedToCore(ble_scan_task,
                           "ble_scan_task",
                           5120,
                           NULL,
                           5,
                           &s_ble_scan_task_handle,
                           0);

    ESP_LOGI(TAG, "BLE Adapter initialized with NimBLE stack");
}

bool ble_adapter_is_scanning(void)
{
    return s_scan_active;
}

void ble_adapter_start_scan(void)
{
    s_scanning_enabled = true;
    if (!s_scan_active) {
        ble_gap_start_disc();
    }
}

void ble_adapter_stop_scan(void)
{
    s_scanning_enabled = false;
    if (s_scan_active) {
        ble_gap_disc_cancel();
        s_scan_active = false;
        ESP_LOGI(TAG, "GAP discovery stopped");
    }
}

void ble_adapter_pause_scan(void)
{
    s_scanning_enabled = false;
    if (s_scan_active) {
        ble_gap_disc_cancel();
        s_scan_active = false;
        ESP_LOGI(TAG, "[COEX] BLE scan paused to prioritize Wi-Fi provisioning");
    }
}

void ble_adapter_resume_scan(void)
{
    s_scanning_enabled = true;
    if (!s_scan_active) {
        ESP_LOGI(TAG, "[COEX] Resuming BLE scan (30%% Duty Cycle)");
        ble_gap_start_disc();
    }
}

/* ------------------------------------------------------------------------- */
/* JSON views / status                                                        */
/* ------------------------------------------------------------------------- */

cJSON *ble_adapter_get_devices_json(void)
{
    cJSON *out = cJSON_CreateArray();
    if (out == NULL) return NULL;

    /* The registry persists {device_id, mac_address, origin} on every change; that is the
     * source for the registered list (it has no iterator). Runtime stats are merged in. */
    char *txt = storage_load(STORAGE_NAME_DEVICES, NULL, 0);
    if (txt == NULL) return out;
    cJSON *root = cJSON_Parse(txt);
    free(txt);
    if (root == NULL) return out;
    const cJSON *arr = cJSON_IsObject(root) ? cJSON_GetObjectItemCaseSensitive(root, "devices") : root;

    const cJSON *it;
    if (cJSON_IsArray(arr)) {
        cJSON_ArrayForEach(it, arr) {
            const cJSON *id = cJSON_GetObjectItemCaseSensitive(it, "device_id");
            const cJSON *mac = cJSON_GetObjectItemCaseSensitive(it, "mac_address");
            const cJSON *org = cJSON_GetObjectItemCaseSensitive(it, "origin");
            if (!cJSON_IsString(id) || !sensor_registry_is_registered(id->valuestring)) continue;
            cJSON *o = cJSON_CreateObject();
            if (o == NULL) continue;
            float lv = 0, lh = 0; uint32_t pc = 0; bool offline = false, hh = false;
            lock_devices();
            for (int i = 0; i < BLE_MAX_DEVICES; i++) {
                if (s_stats[i].used && strcmp(s_stats[i].device_id, id->valuestring) == 0) {
                    lv = s_stats[i].last_value; lh = s_stats[i].last_humidity; hh = s_stats[i].has_humidity;
                    pc = s_stats[i].packet_count; offline = s_stats[i].offline;
                    break;
                }
            }
            unlock_devices();
            cJSON_AddStringToObject(o, "device_id", id->valuestring);
            cJSON_AddStringToObject(o, "mac_address", cJSON_IsString(mac) ? mac->valuestring : "");
            cJSON_AddStringToObject(o, "origin", (cJSON_IsString(org) && strcmp(org->valuestring, "cloud") == 0) ? "cloud" : "local");
            cJSON_AddNumberToObject(o, "last_value", isfinite(lv) ? (double)lv : 0.0);
            if (hh && isfinite(lh)) {
                cJSON_AddNumberToObject(o, "last_humidity", (double)lh);
            } else {
                cJSON_AddNullToObject(o, "last_humidity");   /* never report a fake humidity */
            }
            cJSON_AddNumberToObject(o, "packet_count", (double)pc);
            cJSON_AddBoolToObject(o, "online", !offline);
            cJSON_AddBoolToObject(o, "registered", true);
            cJSON_AddItemToArray(out, o);
        }
    }
    cJSON_Delete(root);
    return out;
}

cJSON *ble_adapter_get_discovered_json(void)
{
    return sensor_registry_discovered_json();
}

void ble_adapter_print_status(void)
{
    printf("\n=== BLE ADAPTER STATUS ===\n");
    printf("Scanner state: %s\n", s_scan_active ? "RUNNING" : "STOPPED");

    cJSON *reg = ble_adapter_get_devices_json();
    int nreg = reg ? cJSON_GetArraySize(reg) : 0;
    printf("Registered sensors (%d/%d):\n", nreg, SENSOR_REGISTRY_MAX);
    printf(" %-4s | %-16s | %-18s | %-6s | %-6s | %-8s | %-7s | %s\n",
           "No.", "Device ID", "MAC Address", "Origin", "State", "Last Val", "Packets", "Last Hum");
    printf("------+------------------+--------------------+--------+--------+----------+---------+---------\n");
    for (int i = 0; i < nreg; i++) {
        const cJSON *o = cJSON_GetArrayItem(reg, i);
        const cJSON *id = cJSON_GetObjectItem(o, "device_id");
        const cJSON *mac = cJSON_GetObjectItem(o, "mac_address");
        const cJSON *org = cJSON_GetObjectItem(o, "origin");
        const cJSON *on = cJSON_GetObjectItem(o, "online");
        const cJSON *lv = cJSON_GetObjectItem(o, "last_value");
        const cJSON *lh = cJSON_GetObjectItem(o, "last_humidity");
        const cJSON *pc = cJSON_GetObjectItem(o, "packet_count");
        char tbuf[16], hbuf[16];
        if (cJSON_IsNumber(lv) && pc && pc->valuedouble > 0) snprintf(tbuf, sizeof(tbuf), "%.2f", lv->valuedouble);
        else snprintf(tbuf, sizeof(tbuf), "--");
        if (cJSON_IsNumber(lh)) snprintf(hbuf, sizeof(hbuf), "%.2f", lh->valuedouble);
        else snprintf(hbuf, sizeof(hbuf), "--");
        printf(" %-4d | %-16s | %-18s | %-6s | %-6s | %-8s | %-7lu | %s\n",
               i + 1,
               id ? id->valuestring : "?",
               (mac && mac->valuestring[0]) ? mac->valuestring : "Unbound",
               org ? org->valuestring : "?",
               (id && sensor_registry_is_faulty(id->valuestring)) ? "FAULTY" :
               cJSON_IsTrue(on) ? "ONLINE" : "OFFLINE",
               tbuf,
               (unsigned long)(pc ? pc->valuedouble : 0),
               hbuf);
    }
    cJSON_Delete(reg);

    cJSON *disc = ble_adapter_get_discovered_json();
    int nd = disc ? cJSON_GetArraySize(disc) : 0;
    printf("\nDiscovered (unregistered) advertisers (%d/%d):\n", nd, SENSOR_DISCOVERED_MAX);
    printf(" %-4s | %-18s | %-16s | %-6s | %-8s | %s\n", "No.", "MAC Address", "Name", "RSSI", "Temp", "Hum");
    printf("------+--------------------+------------------+--------+----------+---------\n");
    for (int i = 0; i < nd; i++) {
        const cJSON *o = cJSON_GetArrayItem(disc, i);
        const cJSON *mac = cJSON_GetObjectItem(o, "mac_address");
        const cJSON *name = cJSON_GetObjectItem(o, "name");
        const cJSON *rssi = cJSON_GetObjectItem(o, "rssi");
        const cJSON *t = cJSON_GetObjectItem(o, "temperature");
        const cJSON *h = cJSON_GetObjectItem(o, "humidity");
        printf(" %-4d | %-18s | %-16s | %-6d | %-8.2f | ", i + 1,
               mac ? mac->valuestring : "?", name ? name->valuestring : "",
               rssi ? (int)rssi->valuedouble : 0, t ? t->valuedouble : 0.0);
        if (cJSON_IsNumber(h)) printf("%.2f\n", h->valuedouble); else printf("-\n");
    }
    cJSON_Delete(disc);
    printf("==========================\n\n");
}
