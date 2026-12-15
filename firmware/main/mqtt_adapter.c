#include "mqtt_adapter.h"
#include <stdio.h>
#include <string.h>
#include <stdlib.h>
#include "esp_log.h"
#include "esp_app_desc.h"
#include "mqtt_client.h"
#include "event_bus.h"
#include "config_manager.h"
#include "esp_crt_bundle.h"
#include "esp_timer.h"
#include "cJSON.h"
#include "relay_controller.h"
#include "scheduler.h"
#include "rule_engine.h"
#include "rtc.h"
#include "ble_adapter.h"
#include "supervisor.h"
#include <time.h>
#if __has_include("secrets.h")
#include "secrets.h"
#else
#include "secrets.example.h"
#endif

static const char *TAG = "MQTT_ADAPTER";

static esp_mqtt_client_handle_t s_client = NULL;
static bool s_is_connected = false;
static bool s_manual_disconnect = false;
static bool s_clear_retained_sched_on_connect = false;
static bool s_rx_retain = false;                 // retain flag of the message being assembled
static bool s_ignore_retained_config = false;    // WP-07: right after a factory reset
static char s_rx_topic[128] = {0};
static char *s_rx_buf = NULL;
static int s_rx_total_len = 0;
static char s_gateway_id[32] = "gw_default";
static char s_broker_uri[128] = SECRET_MQTT_BROKER_URI;
static char s_mqtt_username[64] = {0};
static char s_mqtt_password[64] = {0};
static char s_status_topic[64] = {0};
static char s_cmd_sub_topic[64] = {0};
static char s_sched_sub_topic[64] = {0};
static char s_devices_sub_topic[64] = {0};
static char s_unclaim_sub_topic[80] = {0};
static char s_announce_topic[80] = {0};
static mqtt_adapter_puback_cb_t s_puback_cb = NULL;

static void publish_gateway_announce(void)
{
    if (s_client == NULL || !s_is_connected || s_announce_topic[0] == '\0') {
        return;
    }
    cJSON *root = cJSON_CreateObject();
    if (root == NULL) {
        return;
    }
    cJSON_AddStringToObject(root, "gateway_id", s_gateway_id);
    cJSON_AddStringToObject(root, "imei", config_manager_get_imei());
    cJSON_AddStringToObject(root, "mac_address", config_manager_get_mac_str());
    cJSON_AddStringToObject(root, "claim_pin", config_manager_get_claim_pin());
    cJSON_AddStringToObject(root, "firmware_version", esp_app_get_description()->version);
    cJSON_AddStringToObject(root, "reset_reason", supervisor_reset_reason_str());   // SUP-04
    if (supervisor_is_safe_mode()) cJSON_AddBoolToObject(root, "safe_mode", true);   // SUP-05
    char *str = cJSON_PrintUnformatted(root);
    cJSON_Delete(root);
    if (str != NULL) {
        esp_mqtt_client_enqueue(s_client, s_announce_topic, str, 0, 1, 1, true);   // MA-02
        ESP_LOGI(TAG, "Published gateway announce to '%s' (IMEI=%s)", s_announce_topic, config_manager_get_imei());
        cJSON_free(str);
    }
}

static void on_wifi_connected(const gateway_event_t *evt)
{
    (void)evt;
    if (s_client != NULL && !s_manual_disconnect) {
        ESP_LOGI(TAG, "Wi-Fi UP: Starting/restarting MQTT client...");
        esp_mqtt_client_start(s_client);
    }
}

static void on_wifi_lost(const gateway_event_t *evt)
{
    (void)evt;
    if (s_client != NULL && s_is_connected) {
        ESP_LOGW(TAG, "Wi-Fi DOWN: Stopping MQTT client...");
        esp_mqtt_client_stop(s_client);
        s_is_connected = false;
    }
}

static void process_mqtt_message(const char *topic, const char *data)
{
    ESP_LOGI(TAG, "[MQTT RX] Topic: %s, Data: %s", topic, data);

    // Parse device command: gateway/<gw_id>/device/<dev_id>/command
    const char *p_dev = strstr(topic, "/device/");
    const char *p_cmd = strstr(topic, "/command");
    if (p_dev != NULL && p_cmd != NULL && p_cmd > p_dev) {
        p_dev += 8;
        char target_dev[32] = {0};
        size_t dev_len = (size_t)(p_cmd - p_dev);
        if (dev_len > 0 && dev_len < sizeof(target_dev)) {
            strncpy(target_dev, p_dev, dev_len);
        }

        device_command_req_t *req = (device_command_req_t *)malloc(sizeof(device_command_req_t));
        if (req != NULL) {
            memset(req, 0, sizeof(device_command_req_t));
            strncpy(req->target_device_id, target_dev, sizeof(req->target_device_id) - 1);
            req->ttl_seconds = 60;
            req->timestamp = (uint32_t)(esp_timer_get_time() / 1000000ULL);

            cJSON *json = cJSON_Parse(data);
            if (json != NULL) {
                cJSON *j_cmd = cJSON_GetObjectItem(json, "command");
                cJSON *j_act = cJSON_GetObjectItem(json, "action");
                cJSON *j_id = cJSON_GetObjectItem(json, "command_id");
                cJSON *j_target = cJSON_GetObjectItem(json, "target_device_id");
                cJSON *j_ttl = cJSON_GetObjectItem(json, "ttl_seconds");
                cJSON *j_issued = cJSON_GetObjectItem(json, "issued_at");
                if (!j_issued) j_issued = cJSON_GetObjectItem(json, "timestamp");
                if (j_issued && cJSON_IsNumber(j_issued) && j_issued->valuedouble > 0) {
                    req->timestamp = (uint32_t)j_issued->valuedouble;   // epoch the cloud issued the command
                } else {
                    req->timestamp = 0;
                }

                if (j_cmd && cJSON_IsString(j_cmd)) {
                    strncpy(req->action, j_cmd->valuestring, sizeof(req->action) - 1);
                } else if (j_act && cJSON_IsString(j_act)) {
                    strncpy(req->action, j_act->valuestring, sizeof(req->action) - 1);
                }
                if (j_id && cJSON_IsString(j_id)) {
                    strncpy(req->command_id, j_id->valuestring, sizeof(req->command_id) - 1);
                }
                if (j_target && cJSON_IsString(j_target)) {
                    strncpy(req->target_device_id, j_target->valuestring, sizeof(req->target_device_id) - 1);
                }
                if (j_ttl && cJSON_IsNumber(j_ttl)) {
                    req->ttl_seconds = (uint32_t)j_ttl->valueint;
                }
                cJSON_Delete(json);
            } else {
                strncpy(req->action, data, sizeof(req->action) - 1);
                snprintf(req->command_id, sizeof(req->command_id), "cmd_%lu", (unsigned long)req->timestamp);
            }

            // FSD MA-04: reject a command that has outlived its TTL — only when our clock is trusted.
            if (req->action[0] != '\0' && req->timestamp > 0) {
                if (!rtc_is_valid()) {
                    ESP_LOGW(TAG, "Command %s: clock untrusted, TTL not checked", req->command_id);
                } else {
                    time_t now = time(NULL);
                    if ((int64_t)now > (int64_t)req->timestamp + (int64_t)req->ttl_seconds) {
                        ESP_LOGW(TAG, "Command %s EXPIRED (issued %lu, ttl %lu s, now %lld)", req->command_id,
                                 (unsigned long)req->timestamp, (unsigned long)req->ttl_seconds, (long long)now);
                        command_ack_t *ack = (command_ack_t *)calloc(1, sizeof(command_ack_t));
                        if (ack != NULL) {
                            strncpy(ack->command_id, req->command_id, sizeof(ack->command_id) - 1);
                            strncpy(ack->target_device_id, req->target_device_id, sizeof(ack->target_device_id) - 1);
                            ack->success = false;
                            ack->error_code = 3;   // EXPIRED
                            strncpy(ack->message, "EXPIRED", sizeof(ack->message) - 1);
                            ack->executed_at = (uint32_t)now;
                            event_bus_post(EVT_COMMAND_RESPONSE, ack, sizeof(command_ack_t), false);
                        }
                        free(req);
                        return;
                    }
                }
            }

            if (req->action[0] != '\0') {
                ESP_LOGI(TAG, "Dispatched device command: target='%s', action='%s', cmd_id='%s'",
                         req->target_device_id, req->action, req->command_id);
                event_bus_post(EVT_DEVICE_COMMAND_REQUEST, req, sizeof(device_command_req_t), false);
            } else {
                free(req);
            }
        }
    } else if (strstr(topic, "/config/schedule") != NULL) {
        if (s_ignore_retained_config && s_rx_retain) {
            // WP-07: the retained config belongs to the previous owner; the backend clears it
            ESP_LOGW(TAG, "Ignoring stale retained config/schedule after factory reset");
            return;
        }
        cJSON *json = cJSON_Parse(data);
        if (json != NULL) {
            if (cJSON_IsArray(json)) {
                scheduler_apply_cloud_json(json);
            } else if (cJSON_IsObject(json)) {
                cJSON *schedules = cJSON_GetObjectItem(json, "schedules");
                if (schedules != NULL && cJSON_IsArray(schedules)) {
                    scheduler_apply_cloud_json(schedules);
                }
                cJSON *rules = cJSON_GetObjectItem(json, "rules");
                if (rules != NULL && cJSON_IsArray(rules)) {
                    rule_engine_apply_cloud_json(rules);
                }
                cJSON *tz = cJSON_GetObjectItem(json, "timezone");
                if (tz != NULL && cJSON_IsString(tz) && tz->valuestring[0] != '\0') {
                    if (app_rtc_set_timezone(tz->valuestring)) {
                        config_manager_set_timezone(tz->valuestring);
                        event_bus_post(EVT_DISPLAY_UPDATE_REQUEST, NULL, 0, false);
                    }
                }
                cJSON *ble_sensors = cJSON_GetObjectItem(json, "ble_sensors");
                if (ble_sensors != NULL && cJSON_IsArray(ble_sensors)) {
                    ble_adapter_sync_devices_from_json(ble_sensors);
                }
            }
            cJSON_Delete(json);
            event_bus_post(EVT_CONFIG_UPDATED_FROM_CLOUD, NULL, 0, false);
        } else {
            ESP_LOGW(TAG, "Failed to parse schedule config JSON from %s", topic);
        }
    } else if (strstr(topic, "/config/devices") != NULL) {
        if (s_ignore_retained_config && s_rx_retain) {
            ESP_LOGW(TAG, "Ignoring stale retained config/devices after factory reset");
            return;
        }
        // Cloud sensor list (authoritative for fw >= 2.3.0). Invalid JSON is ignored; zero-length
        // payloads never reach here (no buffer is allocated for them).
        cJSON *json = cJSON_Parse(data);
        if (json != NULL) {
            if (ble_adapter_apply_cloud_devices(json) < 0) {
                ESP_LOGW(TAG, "config/devices payload is not a valid device list, ignored");
            }
            cJSON_Delete(json);
        } else {
            ESP_LOGW(TAG, "Failed to parse config/devices JSON from %s", topic);
        }
    } else if ((s_unclaim_sub_topic[0] != '\0' && strcmp(topic, s_unclaim_sub_topic) == 0) ||
               strstr(topic, "/system/unclaim") != NULL) {
        ESP_LOGW(TAG, "Received cloud unclaim on '%s': rotating Claim PIN and re-announcing", topic);
        config_manager_rotate_claim_pin();
        publish_gateway_announce();
        event_bus_post(EVT_DISPLAY_UPDATE_REQUEST, NULL, 0, false);
    }
}

static void mqtt_event_handler(void *handler_args, esp_event_base_t base, int32_t event_id, void *event_data)
{
    (void)handler_args;
    (void)base;
    esp_mqtt_event_handle_t event = (esp_mqtt_event_handle_t)event_data;

    switch (event_id) {
    case MQTT_EVENT_CONNECTED:
        s_is_connected = true;
        // Format chuan cho Journey Test JRN-04: "[MQTT] Connected to broker"
        printf("\n[MQTT] Connected to broker\n");
        ESP_LOGI(TAG, "Connected to broker: %s", s_broker_uri);
        fflush(stdout);

        // Publish LWT clear (status: online, retain: 1)
        esp_mqtt_client_enqueue(s_client, s_status_topic, "online", 6, 1, 1, true);

        if (config_manager_factory_reset_pending()) {
            // WP-07: tell the cloud (it un-claims and deletes rules/schedules/devices) and drop the
            // retained config before it can be re-applied.
            s_ignore_retained_config = true;
            char fr_payload[96];
            snprintf(fr_payload, sizeof(fr_payload), "{\"reason\":\"factory_reset\",\"imei\":\"%s\"}",
                     config_manager_get_imei());
            char fr_topic[96];
            snprintf(fr_topic, sizeof(fr_topic), "gateway/%s/system/factory_reset", s_gateway_id);
            if (s_sched_sub_topic[0] != '\0') {
                esp_mqtt_client_enqueue(s_client, s_sched_sub_topic, "", 0, 1, 1, true);
            }
            if (esp_mqtt_client_enqueue(s_client, fr_topic, fr_payload, 0, 1, 0, true) > 0) {
                config_manager_clear_factory_reset_pending();
                ESP_LOGW(TAG, "Queued %s (QoS 1)", fr_topic);
            }
        }

        if (s_ignore_retained_config && s_devices_sub_topic[0] != '\0') {
            // the backend clears it too; drop the previous owner's sensor list from the broker
            esp_mqtt_client_enqueue(s_client, s_devices_sub_topic, "", 0, 1, 1, true);
        }

        if (s_clear_retained_sched_on_connect && s_sched_sub_topic[0] != '\0') {
            esp_mqtt_client_enqueue(s_client, s_sched_sub_topic, "", 0, 1, 1, true);
            s_clear_retained_sched_on_connect = false;
        }

        // Subscribe topic lenh, schedule va system/unclaim (FSD §4.6.4 & PA2)
        esp_mqtt_client_subscribe(s_client, s_cmd_sub_topic, 1);
        esp_mqtt_client_subscribe(s_client, s_sched_sub_topic, 1);
        esp_mqtt_client_subscribe(s_client, s_devices_sub_topic, 1);
        esp_mqtt_client_subscribe(s_client, s_unclaim_sub_topic, 1);
        ESP_LOGI(TAG, "Subscribed to '%s', '%s', '%s' and '%s'",
                 s_cmd_sub_topic, s_sched_sub_topic, s_devices_sub_topic, s_unclaim_sub_topic);

        publish_gateway_announce();

        event_bus_post(EVT_MQTT_CONNECTED, NULL, 0, false);
        break;

    case MQTT_EVENT_DISCONNECTED:
        s_is_connected = false;
        if (s_rx_buf != NULL) {
            free(s_rx_buf);
            s_rx_buf = NULL;
        }
        s_rx_total_len = 0;
        s_rx_topic[0] = '\0';
        printf("[MQTT] Disconnected from broker\n");
        ESP_LOGW(TAG, "Disconnected from MQTT broker");
        fflush(stdout);
        event_bus_post(EVT_MQTT_DISCONNECTED, NULL, 0, false);
        break;

    case MQTT_EVENT_DATA:
        if (event != NULL) {
            if (event->current_data_offset == 0) {
                s_rx_retain = event->retain;
                if (event->topic_len > 0 && event->topic != NULL) {
                    size_t tlen = (size_t)event->topic_len < (sizeof(s_rx_topic) - 1)
                                      ? (size_t)event->topic_len
                                      : (sizeof(s_rx_topic) - 1);
                    memcpy(s_rx_topic, event->topic, tlen);
                    s_rx_topic[tlen] = '\0';
                } else {
                    s_rx_topic[0] = '\0';
                }

                if (s_rx_buf != NULL) {
                    free(s_rx_buf);
                    s_rx_buf = NULL;
                }
                s_rx_total_len = 0;

                int total_len = event->total_data_len > 0 ? event->total_data_len : event->data_len;
                if (total_len > 0 && total_len <= 8192) {
                    s_rx_buf = (char *)malloc((size_t)total_len + 1);
                    if (s_rx_buf == NULL) {
                        ESP_LOGE(TAG, "OOM allocating %d bytes for MQTT payload", total_len + 1);
                        break;
                    }
                    s_rx_total_len = total_len;
                } else if (total_len == 0 && s_rx_topic[0] != '\0' &&
                           ((s_unclaim_sub_topic[0] != '\0' && strcmp(s_rx_topic, s_unclaim_sub_topic) == 0) ||
                            strstr(s_rx_topic, "/system/unclaim") != NULL)) {
                    process_mqtt_message(s_rx_topic, "{}");
                    break;
                } else if (total_len > 8192) {
                    ESP_LOGW(TAG, "MQTT payload too large (%d bytes > 8192), dropping", total_len);
                    break;
                }
            }

            if (s_rx_buf != NULL && event->data != NULL && event->data_len > 0) {
                if (event->current_data_offset < 0 || event->current_data_offset >= s_rx_total_len) {
                    free(s_rx_buf);
                    s_rx_buf = NULL;
                    s_rx_total_len = 0;
                    break;
                }
                int copy_len = event->data_len;
                if (event->current_data_offset + copy_len > s_rx_total_len) {
                    copy_len = s_rx_total_len - event->current_data_offset;
                }
                memcpy(s_rx_buf + event->current_data_offset, event->data, (size_t)copy_len);

                if (event->current_data_offset + copy_len >= s_rx_total_len) {
                    s_rx_buf[s_rx_total_len] = '\0';
                    if (s_rx_topic[0] != '\0') {
                        process_mqtt_message(s_rx_topic, s_rx_buf);
                    }
                    free(s_rx_buf);
                    s_rx_buf = NULL;
                    s_rx_total_len = 0;
                }
            }
        }
        break;

    case MQTT_EVENT_PUBLISHED:
        if (event != NULL && s_puback_cb != NULL) {
            s_puback_cb(event->msg_id);   // SD-04: backfill advances read_offset only on PUBACK
        }
        break;

    case MQTT_EVENT_ERROR:
        ESP_LOGE(TAG, "MQTT Error occurred");
        break;

    default:
        break;
    }
}

static void on_command_response(const gateway_event_t *evt)
{
    if (evt != NULL && evt->data != NULL && evt->len >= sizeof(command_ack_t)) {
        const command_ack_t *ack = (const command_ack_t *)evt->data;
        char sub_topic[128];
        snprintf(sub_topic, sizeof(sub_topic), "device/%s/command_ack", ack->target_device_id);
        cJSON *root = cJSON_CreateObject();
        if (root != NULL) {
            int relay_id = 0;
            cJSON_AddStringToObject(root, "command_id", ack->command_id);
            if (sscanf(ack->target_device_id, "relay_%d", &relay_id) == 1 &&
                relay_id >= 1 && relay_id <= RELAY_COUNT) {
                cJSON_AddNumberToObject(root, "relay_id", relay_id);
                cJSON_AddStringToObject(root, "state", relay_controller_get_state(relay_id) ? "ON" : "OFF");
            }
            cJSON_AddBoolToObject(root, "success", ack->success);
            cJSON_AddNumberToObject(root, "error_code", ack->error_code);
            cJSON_AddStringToObject(root, "message", ack->message);
            cJSON_AddNumberToObject(root, "executed_at", (double)ack->executed_at);
            char *str = cJSON_PrintUnformatted(root);
            cJSON_Delete(root);
            if (str != NULL) {
                mqtt_adapter_publish(sub_topic, str);
                cJSON_free(str);
            }
        }
    }
}

static void on_relay_state_changed(const gateway_event_t *evt)
{
    if (evt != NULL && evt->data != NULL && evt->len >= sizeof(relay_state_changed_t)) {
        const relay_state_changed_t *ev = (const relay_state_changed_t *)evt->data;
        char dev_id[16];
        snprintf(dev_id, sizeof(dev_id), "relay_%d", ev->relay_id);
        cJSON *root = cJSON_CreateObject();
        if (root != NULL) {
            cJSON_AddStringToObject(root, "type", "relay_state_changed");
            cJSON_AddStringToObject(root, "device_id", ev->device_id[0] ? ev->device_id : dev_id);
            cJSON_AddNumberToObject(root, "relay_id", ev->relay_id);
            cJSON_AddStringToObject(root, "state", ev->state ? "ON" : "OFF");
            cJSON_AddStringToObject(root, "reason", ev->reason);
            cJSON_AddNumberToObject(root, "timestamp", (double)ev->timestamp);
            char *str = cJSON_PrintUnformatted(root);
            cJSON_Delete(root);
            if (str != NULL) {
                mqtt_adapter_publish("events", str);
                cJSON_free(str);
            }
        }
    }
}

void mqtt_adapter_init(const char *broker_uri, const char *gateway_id, const char *username, const char *password)
{
    if (gateway_id != NULL && strlen(gateway_id) > 0) {
        strncpy(s_gateway_id, gateway_id, sizeof(s_gateway_id) - 1);
    }
    if (broker_uri != NULL && strlen(broker_uri) > 0) {
        strncpy(s_broker_uri, broker_uri, sizeof(s_broker_uri) - 1);
    }
    if (username != NULL) strncpy(s_mqtt_username, username, sizeof(s_mqtt_username) - 1);
    if (password != NULL) strncpy(s_mqtt_password, password, sizeof(s_mqtt_password) - 1);

    snprintf(s_status_topic, sizeof(s_status_topic), "gateway/%s/status", s_gateway_id);
    snprintf(s_cmd_sub_topic, sizeof(s_cmd_sub_topic), "gateway/%s/device/+/command", s_gateway_id);
    snprintf(s_sched_sub_topic, sizeof(s_sched_sub_topic), "gateway/%s/config/schedule", s_gateway_id);
    snprintf(s_devices_sub_topic, sizeof(s_devices_sub_topic), "gateway/%s/config/devices", s_gateway_id);
    snprintf(s_unclaim_sub_topic, sizeof(s_unclaim_sub_topic), "gateway/%s/system/unclaim", s_gateway_id);
    snprintf(s_announce_topic, sizeof(s_announce_topic), "gateway/%s/announce", s_gateway_id);

    esp_mqtt_client_config_t mqtt_cfg = {
        .broker = {
            .address = {
                .uri = s_broker_uri,
            },
            .verification = {
                .crt_bundle_attach = esp_crt_bundle_attach,
            },
        },
        .credentials = {
            .username = s_mqtt_username[0] ? s_mqtt_username : NULL,
            .authentication = {
                .password = s_mqtt_password[0] ? s_mqtt_password : NULL,
            },
        },
        .session = {
            .last_will = {
                .topic = s_status_topic,
                .msg = "offline",
                .msg_len = 7,
                .qos = 1,
                .retain = 1,
            },
            .keepalive = 60,
        },
        .buffer = {
            .size = 2048,
            .out_size = 0,
        },
    };

    s_client = esp_mqtt_client_init(&mqtt_cfg);
    if (s_client == NULL) {
        ESP_LOGE(TAG, "Failed to initialize MQTT client");
        return;
    }

    esp_mqtt_client_register_event(s_client, ESP_EVENT_ANY_ID, mqtt_event_handler, NULL);
    ESP_LOGI(TAG, "MQTT Adapter initialized with Broker='%s', LWT='%s'", s_broker_uri, s_status_topic);

    // Dang ky Event Bus handlers de tu dong bat/tat khi co/mat Wi-Fi
    event_bus_register_handler(EVT_WIFI_CONNECTED, on_wifi_connected);
    event_bus_register_handler(EVT_WIFI_LOST, on_wifi_lost);
    event_bus_register_handler(EVT_COMMAND_RESPONSE, on_command_response);
    event_bus_register_handler(EVT_RELAY_STATE_CHANGED, on_relay_state_changed);
}

int mqtt_adapter_publish_ex(const char *topic_suffix, const char *payload_json, int qos, bool retain)
{
    if (topic_suffix == NULL || payload_json == NULL) return -1;
    bool is_local_cfg_sync = (strcmp(topic_suffix, "schedule/sync") == 0 ||
                              strcmp(topic_suffix, "rules/sync") == 0);

    if (s_client == NULL || !s_is_connected) {
        if (is_local_cfg_sync) {
            s_clear_retained_sched_on_connect = true;
        }
        return -1;
    }

    if (is_local_cfg_sync && s_sched_sub_topic[0] != '\0') {
        // Clear any stale retained config/schedule message (MA-06b: to be replaced in Đợt 3)
        esp_mqtt_client_enqueue(s_client, s_sched_sub_topic, "", 0, 1, 1, true);
    }

    char full_topic[128];
    if (strncmp(topic_suffix, "gateway/", 8) == 0) {
        strncpy(full_topic, topic_suffix, sizeof(full_topic) - 1);
        full_topic[sizeof(full_topic) - 1] = '\0';
    } else {
        snprintf(full_topic, sizeof(full_topic), "gateway/%s/%s", s_gateway_id, topic_suffix);
    }

    // FSD MA-02: never block the caller (event-bus handlers) on the socket — enqueue into the
    // esp-mqtt outbox; the MQTT task sends it. Returns msg_id (> 0 for QoS 1), 0 for QoS 0, < 0 on error.
    return esp_mqtt_client_enqueue(s_client, full_topic, payload_json, 0, qos, retain ? 1 : 0, true);
}

bool mqtt_adapter_publish(const char *topic_suffix, const char *payload_json)
{
    // FSD MA-03: events, ACKs, alarms, sync → QoS 1
    return mqtt_adapter_publish_ex(topic_suffix, payload_json, 1, false) >= 0;
}

bool mqtt_adapter_publish_discovered(const char *payload_json)
{
    // BA-02: QoS 1, not retained
    return mqtt_adapter_publish_ex("ble/discovered", payload_json, 1, false) >= 0;
}

void mqtt_adapter_set_puback_cb(mqtt_adapter_puback_cb_t cb)
{
    s_puback_cb = cb;
}

bool mqtt_adapter_is_connected(void)
{
    return s_is_connected;
}

void mqtt_adapter_disconnect(void)
{
    s_manual_disconnect = true;
    if (s_client != NULL) {
        esp_mqtt_client_stop(s_client);
    }
    s_is_connected = false;
    if (s_rx_buf != NULL) {
        free(s_rx_buf);
        s_rx_buf = NULL;
    }
    s_rx_total_len = 0;
    s_rx_topic[0] = '\0';
    ESP_LOGW(TAG, "MQTT manually disconnected");
    event_bus_post(EVT_MQTT_DISCONNECTED, NULL, 0, false);
}

void mqtt_adapter_reconnect(void)
{
    s_manual_disconnect = false;
    if (s_client != NULL && !s_is_connected) {
        ESP_LOGI(TAG, "MQTT manual reconnect triggered");
        esp_mqtt_client_start(s_client);
    }
}
