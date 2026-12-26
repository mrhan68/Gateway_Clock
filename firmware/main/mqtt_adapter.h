#ifndef MQTT_ADAPTER_H
#define MQTT_ADAPTER_H

#include <stdbool.h>
#include <stdint.h>
#include "esp_err.h"

#ifdef __cplusplus
extern "C" {
#endif

/**
 * @brief Khoi tao MQTT Adapter (FSD §4.6)
 * @param broker_uri Dia chi broker MQTT (VD: mqtt://broker.emqx.io:1883)
 * @param gateway_id ID dinh danh duy nhat cua Gateway
 */
void mqtt_adapter_init(const char *broker_uri, const char *gateway_id, const char *username, const char *password);

/**
 * @brief Publish mot message len MQTT Broker
 * @param topic_suffix Phan duoi cua topic (VD: "device/fan_01/telemetry")
 *        Se duoc tu dong ghep thanh "gateway/{gateway_id}/{topic_suffix}"
 * @param payload_json Noi dung chuoi JSON hoac text
 */
bool mqtt_adapter_publish(const char *topic_suffix, const char *payload_json);

/**
 * @brief FSD MA-02/MA-03: non-blocking publish with explicit QoS.
 * @return msg_id (> 0 for QoS 1, 0 for QoS 0), or < 0 when offline / on error.
 */
int mqtt_adapter_publish_ex(const char *topic_suffix, const char *payload_json, int qos, bool retain);

/**
 * @brief Publish one discovered-sensor object on gateway/<id>/ble/discovered (QoS 1, not retained).
 * @return false when offline or enqueue failed (caller may retry later)
 */
bool mqtt_adapter_publish_discovered(const char *payload_json);

/**
 * @brief Publish a sensor_unstable event on gateway/<id>/events (QoS 1, not retained);
 *        "timestamp" (sending time) is omitted while the clock is not trusted.
 * @return false when offline or enqueue failed (caller retries later)
 */
bool mqtt_adapter_publish_sensor_unstable(const char *device_id, int drops, uint32_t last_drop_age_s);

/** Called from the MQTT task with the msg_id of every PUBACK (FSD SD-04). */
typedef void (*mqtt_adapter_puback_cb_t)(int msg_id);
void mqtt_adapter_set_puback_cb(mqtt_adapter_puback_cb_t cb);

/**
 * @brief Kiem tra trang thai ket noi toi broker
 */
bool mqtt_adapter_is_connected(void);

/**
 * @brief Ngat ket noi MQTT chu dong (dung cho kiem thu Store-and-Forward)
 */
void mqtt_adapter_disconnect(void);

/**
 * @brief Ket noi lai MQTT sau khi da ngat chu dong
 */
void mqtt_adapter_reconnect(void);

#ifdef __cplusplus
}
#endif

#endif // MQTT_ADAPTER_H
