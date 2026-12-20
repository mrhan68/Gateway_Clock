CC = gcc
CFLAGS = -Wall -Ivendor/cjson -Istubs -DTEST_HOST -DSYNC_QUEUE_MAX_RECORDS=5u  -Wno-error=unused-variable -Wno-error=unused-function -I../../firmware/main

SRCS = vendor/cjson/cJSON.c test_runner.c test_relay_interlock.c test_monotonic_timing.c test_ble_parsers.c test_scheduler_snooze.c test_rule_engine.c test_config_imei.c test_storage_ab.c ../../firmware/main/storage_ab.c test_rtc_tz.c ../../firmware/main/rtc_tz.c test_sync_queue.c test_config_reset.c test_sensor_registry.c ../../firmware/main/sensor_registry.c ../../firmware/main/sync_queue.c test_sd_fallback.c ../../firmware/main/sd_fallback.c test_sd_queue_guard.c ../../firmware/main/sd_queue_guard.c test_sd_csv_sync.c ../../firmware/main/sd_csv_sync.c test_mqtt_cmd_guard.c ../../firmware/main/mqtt_cmd_guard.c test_ota_verify.c ../../firmware/main/ota_verify.c test_uplink_payload.c ../../firmware/main/uplink.c stubs/rule_engine_stub.c ../../firmware/main/rule_engine.c ../../firmware/main/config_manager.c
TARGET = host_tests

all: $(TARGET)
	./$(TARGET)

$(TARGET): $(SRCS)
	$(CC) $(CFLAGS) $(SRCS) -o $(TARGET)

clean:
	rm -f $(TARGET)
