/**
 * @file test_runner.c
 * @brief Native Host C Test Runner & Static Assertion Gate (FSD §14.5 / FR-TEST-01)
 */
#include "test_harness.h"

// FSD §14.5 Compile-Time Static Assertions
typedef struct __attribute__((packed)) {
    uint32_t magic;
    uint32_t write_offset;
    uint32_t read_offset;
    uint32_t total_records;
    uint32_t unacked_count;
    uint32_t crc32;
} host_sync_queue_header_t;

typedef struct __attribute__((packed)) {
    uint32_t timestamp;
    uint8_t  record_type;
    uint8_t  flags;
    uint16_t payload_len;
    char     device_id[32];
    char     payload[128];
    uint32_t crc32;
} host_sync_queue_record_t;

typedef struct {
    int   code;
    void *data;
    size_t len;
    uint32_t timestamp;
} host_event_bus_msg_t;

_Static_assert(sizeof(host_sync_queue_record_t) == 172, "sync_queue_record_t size must be exactly 172 bytes");
_Static_assert(sizeof(host_sync_queue_header_t) == 24, "sync_queue_header_t size must be exactly 24 bytes");
_Static_assert(sizeof(host_event_bus_msg_t) <= 48, "event_bus_msg_t size must not exceed 48 bytes");

int g_tests_run = 0;
int g_tests_failed = 0;

int main(int argc, char **argv) {
    (void)argc;
    (void)argv;

    printf("=====================================================\n");
    printf(" Smart Clock Gateway — C Native Host Test Harness\n");
    printf(" FSD §14.5 / FR-TEST-01 Verification Suite\n");
    printf("=====================================================\n\n");

    printf("--- [Suite 1: Relay Asymmetrical Interlock & Dwell] ---\n");
    run_relay_interlock_tests();

    printf("\n--- [Suite 2: Monotonic Timing vs NTP Steps] ---\n");
    run_monotonic_timing_tests();

    printf("\n--- [Suite 3: BLE Packet Parsers (SIG & BTHome)] ---\n");
    run_ble_parser_tests();

    printf("\n--- [Suite 4: Scheduler Snooze +9m & Anti-Retroactive] ---\n");
    run_scheduler_snooze_tests();

    printf("\n--- [Suite 5: Real Rule Engine Hysteresis, Cooldown & Multi-Metric] ---\n");
    run_rule_engine_tests();

    printf("\n--- [Suite 6: PA2 Deterministic Luhn IMEI & Pairing Claim PIN] ---\n");
    run_config_imei_tests();

    printf("\n--- [Suite 7: Storage A/B + CRC (ST-02..04)] ---\n");
    run_storage_ab_tests();

    printf("\n--- [Suite 8: Timezone table (RTC-06)] ---\n");
    run_rtc_tz_tests();

    printf("\n--- [Suite 9: SD sync queue (SD-02..04)] ---\n");
    run_sync_queue_tests();

    printf("\n--- [Suite 10: SoftAP password & factory reset (WP-02, WP-07)] ---\n");
    run_config_reset_tests();

    printf("\n--- [Suite 11: Sensor registry (BA-01..04, Q2)] ---\n");
    run_sensor_registry_tests();

    printf("\n--- [Suite 12: SD fault RAM fallback (SD-09)] ---\n");
    run_sd_fallback_tests();

    printf("\n--- [Suite 13: SD queue guard recreate-once (GOAL-026)] ---\n");
    run_sd_queue_guard_tests();

    printf("\n--- [Suite 14: SD CSV sync policy (GOAL-034)] ---\n");
    run_sd_csv_sync_tests();

    printf("\n--- [Suite 15: MQTT command idempotency & TTL guard (VD-26)] ---\n");
    run_mqtt_cmd_guard_tests();

    printf("\n--- [Suite 16: Signed OTA trailer, ECDSA-P256 & semver (VD-06)] ---\n");
    run_ota_verify_tests();

    printf("\n--- [Suite 17: Uplink direct telemetry payload (GOAL-065 / VD-08)] ---\n");
    run_uplink_payload_tests();

    printf("\n=====================================================\n");
    if (g_tests_failed == 0) {
        printf(" ALL TESTS PASSED (%d/%d tests successful)\n", g_tests_run, g_tests_run);
        printf("=====================================================\n");
        return 0;
    } else {
        printf(" TEST FAILURE: %d/%d tests failed!\n", g_tests_failed, g_tests_run);
        printf("=====================================================\n");
        return 1;
    }
}
