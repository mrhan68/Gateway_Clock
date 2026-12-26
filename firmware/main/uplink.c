#include "uplink.h"
#include <stdio.h>
#include <string.h>
#include <math.h>

/* One JSON number field: key (<= 15 chars) + "%.2f" of -FLT_MAX (43 chars) + NUL, rounded up.
 * A smaller buffer would cut digits and send a wrong but valid-looking number. */
#define UPLINK_FLOAT_FIELD_MAX  64

int uplink_format_sensor_payload(char *out, size_t out_size,
                                 const char *device_id,
                                 float temperature,
                                 bool has_humidity, float humidity,
                                 bool time_trusted, uint32_t pkt_ts, uint32_t now_epoch,
                                 uint64_t uptime_s, bool valid)
{
    if (out == NULL || out_size == 0) {
        return -1;
    }
    char hum_part[UPLINK_FLOAT_FIELD_MAX] = "";
    if (has_humidity) {
        snprintf(hum_part, sizeof(hum_part), ",\"humidity\":%.2f", humidity);
    }
    char ts_part[28] = "";
    if (time_trusted) {
        uint32_t ts = (pkt_ts >= UPLINK_MIN_VALID_EPOCH) ? pkt_ts : now_epoch;
        snprintf(ts_part, sizeof(ts_part), ",\"ts\":%lu", (unsigned long)ts);
    }
    // GOAL-006: no humidity in packet -> omit key; VD-08: omit "ts" when !time_trusted
    return snprintf(out, out_size,
                    "{\"v\":1,\"device_id\":\"%s\",\"temperature\":%.2f%s%s,\"uptime_s\":%llu,\"valid\":%s}",
                    device_id ? device_id : "", temperature, hum_part, ts_part,
                    (unsigned long long)uptime_s, valid ? "true" : "false");
}

int uplink_format_gateway_payload(char *out, size_t out_size,
                                  bool time_trusted, uint32_t now_epoch,
                                  uint64_t uptime_s, uint32_t free_heap,
                                  const char *ip, const char *rtc_time,
                                  bool has_sensor, float temperature, float humidity)
{
    if (out == NULL || out_size == 0) {
        return -1;
    }
    char ts_part[28] = "";
    if (time_trusted) {
        snprintf(ts_part, sizeof(ts_part), ",\"ts\":%lu", (unsigned long)now_epoch);
    }
    char sensor_part[2 * UPLINK_FLOAT_FIELD_MAX] = "";
    if (has_sensor) {
        if (isnan(humidity)) {
            snprintf(sensor_part, sizeof(sensor_part), ",\"temperature\":%.1f", temperature);
        } else {
            snprintf(sensor_part, sizeof(sensor_part), ",\"temperature\":%.1f,\"humidity\":%.1f", temperature, humidity);
        }
    }
    return snprintf(out, out_size,
                    "{\"v\":1%s,\"uptime_s\":%llu,\"free_heap\":%lu,\"ip\":\"%s\",\"rtc_time\":\"%s\"%s}",
                    ts_part, (unsigned long long)uptime_s, (unsigned long)free_heap,
                    ip ? ip : "", rtc_time ? rtc_time : "", sensor_part);
}

#ifndef TEST_HOST
#include <time.h>
#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "config_manager.h"
#include "supervisor.h"
#include "mqtt_adapter.h"
#include "wifi_provisioning.h"
#include "event_bus.h"
#include "display.h"
#include "rtc.h"
#if __has_include("secrets.h")
#include "secrets.h"
#else
#include "secrets.example.h"
#endif

static const char *TAG = "UPLINK";

/* A builder result that does not fit the buffer is truncated JSON: never publish it. */
static bool payload_complete(int len, size_t size, const char *what)
{
    if (len > 0 && (size_t)len < size) return true;
    ESP_LOGE(TAG, "%s payload dropped: length %d does not fit %u bytes", what, len, (unsigned)size);
    return false;
}

#define UPLINK_TASK_PRIO  3
#define UPLINK_TASK_CORE  1

static void on_ble_device_data(const gateway_event_t *evt)
{
    if (evt != NULL && evt->data != NULL && evt->len >= sizeof(ble_telemetry_t)) {
        const ble_telemetry_t *t = (const ble_telemetry_t *)evt->data;
        if (mqtt_adapter_is_connected()) {
            char payload[UPLINK_SENSOR_PAYLOAD_MAX];
            uint64_t uptime_s = esp_timer_get_time() / 1000000ULL;
            bool time_trusted = rtc_is_valid();
            uint32_t now_epoch = time_trusted ? (uint32_t)time(NULL) : 0U;
            int len = uplink_format_sensor_payload(payload, sizeof(payload),
                                         t->device_id, t->temperature,
                                         t->has_humidity, t->humidity,
                                         time_trusted, t->timestamp, now_epoch,
                                         uptime_s, t->valid);
            if (!payload_complete(len, sizeof(payload), "Sensor")) return;
            mqtt_adapter_publish_ex("telemetry", payload, 0, false);   // MA-03: periodic readings QoS 0
            ESP_LOGI(TAG, "Sensor telemetry forwarded to MQTT: %s", payload);
        }
    }
}

static void uplink_task(void *pvParameters)
{
    ESP_LOGI(TAG, "Uplink telemetry task started on Core %d", UPLINK_TASK_CORE);
    uint32_t elapsed_s = 0;

    while (1) {
        // Bao cao nhip tim cho Task Supervisor
        supervisor_report_heartbeat(TASK_HEARTBEAT_UPLINK);

        const gateway_config_t *cfg = config_manager_get();
        uint16_t interval = (cfg != NULL && cfg->mqtt_telemetry_interval_s > 0) ? cfg->mqtt_telemetry_interval_s : 10;

        elapsed_s++;
        if (elapsed_s >= interval) {
            elapsed_s = 0;
            if (mqtt_adapter_is_connected()) {
                uint64_t uptime_s = esp_timer_get_time() / 1000000ULL;
                uint32_t free_heap = esp_get_free_heap_size();
                const char *ip = wifi_provisioning_get_ip();
                char rtc_time[32] = {0};
                app_rtc_get_formatted_time(rtc_time, sizeof(rtc_time));
                char payload[UPLINK_GATEWAY_PAYLOAD_MAX];
                bool time_trusted = rtc_is_valid();
                uint32_t now_epoch = time_trusted ? (uint32_t)time(NULL) : 0U;
                // a value the display labels as lost / faulty is not sent as a current reading
                bool has_sensor = display_latest_is_current();
                float cur_temp = has_sensor ? display_get_latest_temp() : 0.0f;
                float cur_hum = has_sensor ? display_get_latest_hum() : NAN;
                int len = uplink_format_gateway_payload(payload, sizeof(payload),
                                              time_trusted, now_epoch,
                                              uptime_s, free_heap,
                                              ip, rtc_time,
                                              has_sensor, cur_temp, cur_hum);
                if (payload_complete(len, sizeof(payload), "Gateway")) {
                    mqtt_adapter_publish_ex("telemetry", payload, 0, false);   // MA-03: periodic readings QoS 0
                    ESP_LOGD(TAG, "Uplink telemetry published: %s", payload);
                }
            }
        }

        vTaskDelay(pdMS_TO_TICKS(1000));
    }
}

void uplink_init(void)
{
    const gateway_config_t *cfg = config_manager_get();
    const char *broker_uri = (cfg != NULL && strlen(cfg->mqtt_broker_uri) > 0) ?
                             cfg->mqtt_broker_uri : SECRET_MQTT_BROKER_URI;
    const char *mqtt_user = cfg ? cfg->mqtt_username : NULL;
    const char *mqtt_pass = cfg ? cfg->mqtt_password : NULL;
    const char *gateway_id = (cfg != NULL && strlen(cfg->gateway_id) > 0) ?
                             cfg->gateway_id : "gw_esp32_01";

    mqtt_adapter_init(broker_uri, gateway_id, mqtt_user, mqtt_pass);
    event_bus_register_handler(EVT_BLE_DEVICE_DATA, on_ble_device_data);

    xTaskCreatePinnedToCore(uplink_task,
                            "uplink_task",
                            4096,
                            NULL,
                            UPLINK_TASK_PRIO,
                            NULL,
                            UPLINK_TASK_CORE);
}
#endif // !TEST_HOST
