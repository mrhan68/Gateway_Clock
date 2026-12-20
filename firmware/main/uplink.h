#ifndef UPLINK_H
#define UPLINK_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include "esp_err.h"

#ifdef __cplusplus
extern C {
#endif

#define UPLINK_SENSOR_PAYLOAD_MAX   256
#define UPLINK_GATEWAY_PAYLOAD_MAX  288
#define UPLINK_MIN_VALID_EPOCH      1704067200U

/**
 * @brief Dinh dang JSON payload telemetry cam bien BLE (GOAL-006, GOAL-065, VD-08)
 * @return So byte (khong tinh NUL) theo quy uoc snprintf, hoac < 0 neu loi tham so.
 */
int uplink_format_sensor_payload(char *out, size_t out_size,
                                 const char *device_id,
                                 float temperature,
                                 bool has_humidity, float humidity,
                                 bool time_trusted, uint32_t pkt_ts, uint32_t now_epoch,
                                 uint64_t uptime_s, bool valid);

/**
 * @brief Dinh dang JSON payload telemetry dinh ky cua gateway (GOAL-006, GOAL-065, VD-08)
 * @return So byte (khong tinh NUL) theo quy uoc snprintf, hoac < 0 neu loi tham so.
 */
int uplink_format_gateway_payload(char *out, size_t out_size,
                                  bool time_trusted, uint32_t now_epoch,
                                  uint64_t uptime_s, uint32_t free_heap,
                                  const char *ip, const char *rtc_time,
                                  bool has_sensor, float temperature, float humidity);

/**
 * @brief Khoi tao module Uplink Telemetry (FSD §4.6, Journey Test JRN-04)
 * Tao task dinh ky gui telemetry ve he thong va duy tri heartbeat toi Supervisor.
 */
void uplink_init(void);

#ifdef __cplusplus
}
#endif

#endif // UPLINK_H
