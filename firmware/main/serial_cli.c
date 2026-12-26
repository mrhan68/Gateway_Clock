#include "serial_cli.h"
#include <stdio.h>
#include <string.h>
#include <stdlib.h>
#include <dirent.h>
#include <sys/stat.h>
#include <errno.h>
#include "esp_log.h"
#include "esp_app_desc.h"
#include "esp_system.h"
#include "esp_timer.h"
#include "driver/uart.h"
#include "driver/gpio.h"
#include "esp_rom_sys.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "config_manager.h"
#include "supervisor.h"
#include "wifi_provisioning.h"
#include "web_server.h"
#include "mqtt_adapter.h"
#include "rtc.h"
#include "rule_engine.h"
#include "scheduler.h"
#include "event_bus.h"
#include "ble_adapter.h"
#include "relay_controller.h"
#include "sd_logger.h"
#include "board_led.h"
#include "display.h"

static const char *TAG __attribute__((unused)) = "CLI";

#define CLI_UART_NUM        UART_NUM_0
#define CLI_BUFFER_SIZE     256
#define CLI_TASK_STACK_SIZE 6144
#define CLI_TASK_PRIO       2
#define CLI_TASK_CORE       1

static void print_banner(void)
{
    printf("\n");
    printf("=====================================================\n");
    printf("   SMART CLOCK EDGE IOT GATEWAY CONSOLE             \n");
    printf("   ESP32 Firmware v1.1.0 - AICLP Manual Mode        \n");
    printf("   Type 'help' to view available commands.           \n");
    printf("=====================================================\n");
    printf("gateway> ");
    fflush(stdout);
}

static void print_help(void)
{
    printf("\nAvailable CLI Commands:\n");
    printf("  help                                 - Show this help message\n");
    printf("  status                               - Show system uptime, heap and task health\n");
    printf("  time                                 - Show current RTC / NTP system time\n");
    printf("  time set <YYYY-MM-DD> <HH:MM:SS>     - Manually set RTC hardware time\n");
    printf("  time invalidate                      - Invalidate RTC/system time for NTP fallback test (VD-05)\n");
    printf("  sd status                            - Show MicroSD card mount status\n");
    printf("  sd mount                             - Attempt to mount / remount MicroSD card\n");
    printf("  ble status                           - Show BLE scanner status and discovered devices\n");
    printf("  ble start                            - Start BLE GAP scanner\n");
    printf("  ble stop                             - Stop BLE GAP scanner\n");
    printf("  ble reg <device_id> [mac]            - Register a BLE sensor (local origin, persisted)\n");
    printf("  ble test <device_id> <temp> [hum]    - Inject telemetry for a registered sensor (humidity optional)\n");
    printf("  wifi status                          - Show current Wi-Fi status and IP address\n");
    printf("  wifi scan                            - Scan and list nearby Wi-Fi networks\n");
    printf("  wifi select <index> [password]       - Connect to a scanned Wi-Fi by list number\n");
    printf("  wifi connect <ssid> [password]       - Connect to Wi-Fi by SSID string\n");
    printf("  wifi ap [min]                        - Open SoftAP 'SmartClock-Setup' (default 10 min, WP-11)\n");
    printf("  mqtt status                          - Show MQTT broker connection status\n");
    printf("  mqtt pub <topic_suffix> <payload>    - Publish message to MQTT broker\n");
    printf("  config show                          - Print active configuration\n");
    printf("  config reset-pin                     - Rotate 6-character Cloud Pairing Claim PIN\n");
    printf("  config import <file>                 - Import config JSON file (e.g. /sdcard/config.json)\n");
    printf("  config set wifi <ssid> <pass>        - Save Wi-Fi SSID and password to NVS\n");
    printf("  config set mqtt <uri> [interval_s]   - Save MQTT Broker URI and publish interval\n");
    printf("  config set apikey <key>              - Set REST API key (8..32 characters)\n");
    printf("  config set gwid <id>                 - Save Gateway ID to NVS (reboot to apply)\n");
    printf("  config set weblan <on|off>           - Enable/disable LAN HTTP server on port 80 (VD-09)\n");
    printf("  rule list                            - List active automation rules\n");
    printf("  rule add <id> <sensor> <GT|LT> <thr> <target> <cmd> [temperature|humidity] - Add or update rule\n");
    printf("  rule test <sensor_id> <val> [valid]  - Test telemetry against rules (valid=1/0)\n");
    printf("  rule delete <id>                     - Delete a rule by ID\n");
    printf("  rule clear                           - Clear all active rules\n");
    printf("  schedule list                        - List all active schedule entries\n");
    printf("  schedule add [id] <alarm|auto> <HH:MM> <title_or_target> [cmd] - Add schedule\n");
    printf("  schedule test [title]                - Manually trigger an alarm notification\n");
    printf("  alarm dismiss                        - Dismiss and stop active alarm\n");
    printf("  alarm snooze [min]                   - Snooze active alarm (default 9 min)\n");
    printf("  screen <0|1|2|3|next>                - Switch OLED screen index or cycle\n");
    printf("  schedule clear                       - Clear all schedule entries\n");
    printf("  relay status                         - Show state of all 4 relays (GPIO 15..18)\n");
    printf("  relay on <target_id>                 - Turn on relay (fan, heater, dehum, aux)\n");
    printf("  relay off <target_id>                - Turn off relay\n");
    printf("  relay emergency                      - Emergency shutdown all relays (Active LOW)\n");
    printf("  rgb off                              - Turn off on-board RGB LED (GPIO 48, 38, 21)\n");
    printf("  rgb set <gpio> <r> <g> <b>           - Set color on WS2812 pin (e.g. rgb set 48 0 0 0)\n");
    printf("  rgb test                             - Test blink candidate pins to locate RGB LED\n");
    printf("  cmd send <target_id> <command>       - Dispatch command to device\n");
    printf("  test freeze event_bus                - Test hook: simulate frozen event_bus task (FR-SUP-02)\n");
    printf("  test burst [count]                   - Test hook: burst events into event bus queue (FSD §4.1.6)\n");
    printf("  system factory-reset confirm         - Factory reset (rules, schedules, Wi-Fi, queue; new PIN/API key; reboot)\n");
    printf("  reboot                               - Reboot the ESP32 gateway\n\n");
}

static void handle_command(char *cmd_line)
{
    while (*cmd_line == ' ' || *cmd_line == '\t') cmd_line++;
    int len = strlen(cmd_line);
    while (len > 0 && (cmd_line[len - 1] == '\r' || cmd_line[len - 1] == '\n' || cmd_line[len - 1] == ' ')) {
        cmd_line[--len] = '\0';
    }

    if (len == 0) return;

    if (strcmp(cmd_line, "help") == 0) {
        print_help();
    } else if (strncmp(cmd_line, "time set", 8) == 0) {
        int y, m, d, h, min, s;
        if (sscanf(cmd_line + 8, "%d-%d-%d %d:%d:%d", &y, &m, &d, &h, &min, &s) == 6) {
            struct tm ti = {
                .tm_year = y - 1900,
                .tm_mon  = m - 1,
                .tm_mday = d,
                .tm_hour = h,
                .tm_min  = min,
                .tm_sec  = s,
                .tm_isdst = 0
            };
            app_rtc_set_time(&ti);
            printf("OK: Time set and saved to DS3231: %04d-%02d-%02d %02d:%02d:%02d\n", y, m, d, h, min, s);
        } else {
            printf("Usage: time set YYYY-MM-DD HH:MM:SS (e.g. time set 2026-09-26 19:00:00)\n");
        }
    } else if (strcmp(cmd_line, "time sync") == 0) {
        app_rtc_sync_from_ntp_and_save();
        printf("OK: Triggered NTP network sync.\n");
    } else if (strcmp(cmd_line, "time invalidate") == 0) {
        app_rtc_invalidate();
        printf("OK: RTC time invalidated (s_time_trusted=false, epoch=0).\n");
    } else if (strcmp(cmd_line, "time") == 0) {
        char time_buf[64];
        app_rtc_get_formatted_time(time_buf, sizeof(time_buf));
        printf("Current System Time: %s (Epoch: %ld)\n", time_buf, (long)app_rtc_get_time());
    } else if (strcmp(cmd_line, "ble status") == 0) {
        ble_adapter_print_status();
    } else if (strcmp(cmd_line, "ble start") == 0) {
        ble_adapter_start_scan();
        printf("OK: BLE GAP passive scanner started.\n");
    } else if (strcmp(cmd_line, "ble stop") == 0) {
        ble_adapter_stop_scan();
        printf("OK: BLE GAP passive scanner stopped.\n");
    } else if (strncmp(cmd_line, "ble reg", 7) == 0) {
        char dev_id[32] = {0}, mac[32] = {0};
        int parsed = sscanf(cmd_line + 7, "%31s %31s", dev_id, mac);
        if (parsed >= 1) {
            if (ble_adapter_register_local(dev_id, parsed >= 2 ? mac : NULL)) {
                printf("OK: Registered BLE device '%s' (origin: local, MAC: %s)\n", dev_id, parsed >= 2 ? mac : "Auto");
            } else {
                printf("Error: could not register '%s' (invalid id/MAC or registry full)\n", dev_id);
            }
        } else {
            printf("Usage: ble reg <device_id> [mac_address]\n");
        }
    } else if (strncmp(cmd_line, "ble test", 8) == 0) {
        char dev[32] = {0}, tbuf[24] = {0}, hbuf[24] = {0};
        int parsed = sscanf(cmd_line + 8, "%31s %23s %23s", dev, tbuf, hbuf);
        char *tend = NULL, *hend = NULL;
        float temp = (parsed >= 2) ? strtof(tbuf, &tend) : 0.0f;
        float hum = (parsed >= 3) ? strtof(hbuf, &hend) : 0.0f;
        if (parsed < 2 || tend == tbuf || *tend != '\0' || (parsed >= 3 && (hend == hbuf || *hend != '\0'))) {
            printf("Usage: ble test <device_id> <temp> [humidity]  (device must be registered; omit humidity for temperature-only)\n");
        } else {
            ble_adapter_inject_test_packet(dev, temp, parsed >= 3, hum);
        }
    } else if (strcmp(cmd_line, "wifi status") == 0) {
        bool connected = wifi_provisioning_is_connected();
        printf("Wi-Fi Status: %s\n", connected ? "CONNECTED" : "DISCONNECTED / SOFTAP");
        printf("Current IP  : %s\n", wifi_provisioning_get_ip());
    } else if (strcmp(cmd_line, "wifi scan") == 0) {
        wifi_provisioning_scan_and_print();
    } else if (strncmp(cmd_line, "wifi select", 11) == 0) {
        int idx = 0;
        char pass[64] = {0};
        int parsed = sscanf(cmd_line + 11, "%d %63s", &idx, pass);
        char target_ssid[33] = {0};
        if (parsed >= 1 && wifi_provisioning_get_scanned_ssid(idx, target_ssid, sizeof(target_ssid))) {
            config_manager_set_wifi(target_ssid, parsed >= 2 ? pass : "");
            config_manager_save();
            printf("Selected [%d] SSID='%s'. Connecting...\n", idx, target_ssid);
            wifi_provisioning_connect(target_ssid, parsed >= 2 ? pass : "");
        } else {
            printf("Error: Invalid index or no scan results yet. Run 'wifi scan' first.\n");
        }
    } else if (strncmp(cmd_line, "wifi connect", 12) == 0) {
        char ssid[32] = {0}, pass[64] = {0};
        int parsed = sscanf(cmd_line + 12, "%31s %63s", ssid, pass);
        if (parsed >= 1) {
            config_manager_set_wifi(ssid, parsed >= 2 ? pass : "");
            config_manager_save();
            printf("Connecting to Wi-Fi SSID='%s'...\n", ssid);
            wifi_provisioning_connect(ssid, parsed >= 2 ? pass : "");
        } else {
            printf("Usage: wifi connect <ssid> [password]\n");
        }
    } else if (strncmp(cmd_line, "wifi ap", 7) == 0) {
        int minutes = 10;
        sscanf(cmd_line + 7, "%d", &minutes);
        if (minutes < 1 || minutes > 60) minutes = 10;
        wifi_provisioning_open_softap((uint32_t)minutes);   // WP-11, same as holding GPIO 7
        printf("SoftAP 'SmartClock-Setup' open for %d min (password on OLED)\n", minutes);
    } else if (strcmp(cmd_line, "wifi reset") == 0) {
        printf("'wifi reset' was removed: use 'wifi ap' to change Wi-Fi, or 'system factory-reset confirm'.\n");
    } else if (strcmp(cmd_line, "mqtt status") == 0) {
        const gateway_config_t *cfg = config_manager_get();
        printf("MQTT Broker URI: %s\n", cfg ? cfg->mqtt_broker_uri : "none");
        printf("MQTT Status    : %s\n", mqtt_adapter_is_connected() ? "CONNECTED" : "DISCONNECTED");
    } else if (strncmp(cmd_line, "mqtt pub", 8) == 0) {
        char suffix[64] = {0}, payload[128] = {0};
        int parsed = sscanf(cmd_line + 8, "%63s %127[^\n]", suffix, payload);
        if (parsed >= 2) {
            bool ok = mqtt_adapter_publish(suffix, payload);
            printf("Publish result: %s\n", ok ? "SENT" : "FAILED");
        } else {
            printf("Usage: mqtt pub <topic_suffix> <payload_json>\n");
        }
    } else if (strcmp(cmd_line, "config show") == 0) {
        config_manager_print();
    } else if (strcmp(cmd_line, "config reset-pin") == 0) {
        esp_err_t err = config_manager_rotate_claim_pin();
        if (err == ESP_OK) {
            printf("OK: Claim PIN rotated -> Device IMEI: %s | Claim PIN: %s\n",
                   config_manager_get_imei(), config_manager_get_claim_pin());
            event_bus_post(EVT_DISPLAY_UPDATE_REQUEST, NULL, 0, false);
            if (mqtt_adapter_is_connected()) {
                const gateway_config_t *cfg = config_manager_get();
                cJSON *ann = cJSON_CreateObject();
                if (ann != NULL) {
                    cJSON_AddStringToObject(ann, "gateway_id",
                                            (cfg && cfg->gateway_id[0]) ? cfg->gateway_id : "gw_smartclock_01");
                    cJSON_AddStringToObject(ann, "imei", config_manager_get_imei());
                    cJSON_AddStringToObject(ann, "mac_address", config_manager_get_mac_str());
                    cJSON_AddStringToObject(ann, "claim_pin", config_manager_get_claim_pin());
                    cJSON_AddStringToObject(ann, "firmware_version", esp_app_get_description()->version);
                    char *str = cJSON_PrintUnformatted(ann);
                    cJSON_Delete(ann);
                    if (str != NULL) {
                        mqtt_adapter_publish("announce", str);
                        cJSON_free(str);
                    }
                }
            }
        } else {
            printf("Error: Failed to rotate Claim PIN (%s / 0x%x).\n", esp_err_to_name(err), err);
        }
    } else if (strncmp(cmd_line, "config import", 13) == 0) {
        char path[128] = "/sdcard/config.json";
        if (strlen(cmd_line) > 14) {
            sscanf(cmd_line + 14, "%127s", path);
        }
        printf("Importing configuration from '%s'...\n", path);
        esp_err_t err = config_manager_load_from_file(path);
        if (err == ESP_OK) {
            char bak_path[136];
            snprintf(bak_path, sizeof(bak_path), "%s.bak", path);
            rename(path, bak_path);
            printf("OK: Successfully imported configuration from '%s' and renamed to '%s'.\n", path, bak_path);
        } else {
            printf("Error: Failed to import configuration from '%s' (%s / 0x%x).\n", path, esp_err_to_name(err), err);
        }
    } else if (strncmp(cmd_line, "config set wifi", 15) == 0) {
        char ssid[32] = {0}, pass[64] = {0};
        int parsed = sscanf(cmd_line + 15, "%31s %63s", ssid, pass);
        if (parsed >= 1) {
            config_manager_set_wifi(ssid, parsed >= 2 ? pass : "");
            printf("OK: Wi-Fi updated: SSID='%s'\n", ssid);
        } else {
            printf("Error: Usage: config set wifi <ssid> <password>\n");
        }
    } else if (strncmp(cmd_line, "config set mqtt", 15) == 0) {
        char uri[128] = {0};
        uint16_t interval = 0;
        int parsed = sscanf(cmd_line + 15, "%127s %hu", uri, &interval);
        if (parsed >= 1) {
            config_manager_set_mqtt(uri, interval);
            printf("OK: MQTT updated: URI='%s', interval=%u s\n", uri, interval);
        } else {
            printf("Error: Usage: config set mqtt <uri> [interval_s]\n");
        }
    } else if (strncmp(cmd_line, "config set apikey", 17) == 0) {
        char key[64] = {0};
        char extra[64] = {0};
        int parsed = sscanf(cmd_line + 17, "%63s %63s", key, extra);
        size_t klen = strlen(key);
        bool valid = (parsed == 1 && klen >= 8 && klen <= 32);
        for (size_t i = 0; i < klen && valid; i++) {
            if (key[i] < 33 || key[i] > 126) {
                valid = false;
            }
        }
        if (valid) {
            config_manager_set_api_key(key);
            printf("OK: API key updated: '%s'\n", key);
        } else {
            printf("Error: Usage: config set apikey <key> (8..32 printable non-space characters)\n");
        }
    } else if (strncmp(cmd_line, "config set gwid", 15) == 0 && (cmd_line[15] == '\0' || cmd_line[15] == ' ' || cmd_line[15] == '\t')) {
        char id[64] = {0};
        char extra[16] = {0};
        int parsed = sscanf(cmd_line + 15, "%63s %15s", id, extra);
        if (parsed == 1 && config_manager_set_gateway_id(id) == ESP_OK) {
            printf("OK: Gateway ID updated: '%s' (reboot to apply)\n", id);
        } else {
            printf("Error: Usage: config set gwid <id> (1..31 non-space characters)\n");
        }
    } else if (strncmp(cmd_line, "config set weblan", 17) == 0 && (cmd_line[17] == '\0' || cmd_line[17] == ' ' || cmd_line[17] == '\t')) {
        char val[16] = {0};
        char extra[16] = {0};
        int parsed = sscanf(cmd_line + 17, "%15s %15s", val, extra);
        bool valid = true;
        bool en = true;
        if (parsed != 1) {
            valid = false;
        } else if (strcmp(val, "on") == 0 || strcmp(val, "1") == 0 || strcmp(val, "true") == 0) {
            en = true;
        } else if (strcmp(val, "off") == 0 || strcmp(val, "0") == 0 || strcmp(val, "false") == 0) {
            en = false;
        } else {
            valid = false;
        }
        if (valid) {
            config_manager_set_web_lan_enabled(en);
            if (!en && !wifi_provisioning_is_softap()) {
                web_server_stop();
            } else if (en) {
                web_server_start();
            }
            printf("OK: Web LAN %s\n", en ? "enabled" : "disabled (port 80 closed when SoftAP off)");
        } else {
            printf("Error: Usage: config set weblan <on|off>\n");
        }
    } else if (strcmp(cmd_line, "status") == 0) {
        uint32_t active, alive, heap;
        supervisor_get_status(&active, &alive, &heap);
        uint64_t uptime_s = esp_timer_get_time() / 1000000ULL;
        printf("\n=== GATEWAY RUNTIME STATUS ===\n");
        printf("Uptime          : %llu seconds (%llu min)\n", uptime_s, uptime_s / 60);
        printf("Free Heap       : %lu bytes\n", (unsigned long)heap);
        printf("Task Active Mask: 0x%02X\n", (unsigned int)active);
        printf("Task Alive Mask : 0x%02X (Health: %s)\n",
               (unsigned int)alive, (active == alive) ? "HEALTHY" : "DEGRADED");
        printf("Wi-Fi Network   : %s (IP: %s)\n",
               wifi_provisioning_is_connected() ? "CONNECTED" : "DISCONNECTED",
               wifi_provisioning_get_ip());
        printf("MQTT Uplink     : %s\n",
               mqtt_adapter_is_connected() ? "ONLINE" : "OFFLINE");
        printf("Connected Port  : COM7 (/dev/ttyACM0)\n");
        printf("Board Assembly  : Bare-board mode (Sprint 1)\n");
        printf("==============================\n\n");
    } else if (strcmp(cmd_line, "rule list") == 0) {
        int cnt = rule_engine_get_rule_count();
        printf("\n=== ACTIVE AUTOMATION RULES (%d) ===\n", cnt);
        automation_rule_t *rules = (automation_rule_t *)calloc(MAX_RULES, sizeof(automation_rule_t));
        if (rules != NULL) {
            int n = rule_engine_get_rules(rules, MAX_RULES);
            for (int i = 0; i < n; i++) {
                printf("  [#%d] Sensor: '%s' [%s] %s %.1f -> Target: '%s' CMD: '%s' (Status: %s)\n",
                       rules[i].id, rules[i].device_id,
                       (rules[i].metric == RULE_METRIC_HUMIDITY) ? "humidity" : "temperature",
                       (rules[i].condition_type == RULE_CONDITION_SENSOR_GT) ? ">" : "<",
                       rules[i].threshold, rules[i].target_device_id, rules[i].action_command,
                       rules[i].enabled ? "ENABLED" : "DISABLED");
            }
            free(rules);
        }
        printf("===================================\n\n");
    } else if (strncmp(cmd_line, "rule add", 8) == 0) {
        int id = 0;
        char sensor[32] = {0}, cond[8] = {0}, target[32] = {0}, cmd[32] = {0}, metric[16] = "temperature";
        float thresh = 0.0f;
        int parsed = sscanf(cmd_line + 8, "%d %31s %7s %f %31s %31s %15s",
                            &id, sensor, cond, &thresh, target, cmd, metric);
        if (parsed >= 6 && strcmp(metric, "temperature") != 0 && strcmp(metric, "humidity") != 0) {
            printf("Error: metric must be 'temperature' or 'humidity'\n");
        } else if (parsed >= 6) {
            automation_rule_t r = {
                .id = id,
                .condition_type = (strcmp(cond, "LT") == 0 || strcmp(cond, "<") == 0) ? RULE_CONDITION_SENSOR_LT : RULE_CONDITION_SENSOR_GT,
                .metric = (strcmp(metric, "humidity") == 0) ? RULE_METRIC_HUMIDITY : RULE_METRIC_TEMPERATURE,
                .threshold = thresh,
                .enabled = true,
            };
            strncpy(r.device_id, sensor, sizeof(r.device_id) - 1);
            strncpy(r.target_device_id, target, sizeof(r.target_device_id) - 1);
            strncpy(r.action_command, cmd, sizeof(r.action_command) - 1);
            int conflict_id = 0;
            if (rule_engine_add_rule(&r)) {
                printf("OK: Rule #%d added.\n", id);
            } else if (rule_engine_find_conflict(&r, &conflict_id)) {
                printf("Error: Rule #%d conflicts with rule #%d (same sensor, metric and relay, "
                       "overlapping trigger range). Not added.\n", id, conflict_id);
            } else {
                printf("Error: Rule #%d not added (rule table full, max %d).\n", id, MAX_RULES);
            }
        } else {
            printf("Usage: rule add <id> <sensor_id> <GT|LT> <threshold> <target_id> <action_cmd> [temperature|humidity]\n");
        }
    } else if (strncmp(cmd_line, "rule test", 9) == 0) {
        char sensor[32] = {0};
        float val = 0.0f;
        int valid = 1;
        int parsed = sscanf(cmd_line + 9, "%31s %f %d", sensor, &val, &valid);
        if (parsed >= 2) {
            sensor_telemetry_t telem = {
                .value = val,
                .valid = (valid != 0),
            };
            strncpy(telem.device_id, sensor, sizeof(telem.device_id) - 1);
            printf("Testing telemetry: sensor='%s', value=%.2f, valid=%s...\n",
                   telem.device_id, telem.value, telem.valid ? "true" : "false");
            int matches = rule_engine_evaluate_telemetry(&telem);
            printf("Evaluation completed: %d rule(s) triggered.\n", matches);
        } else {
            printf("Usage: rule test <sensor_id> <value> [valid: 1 or 0]\n");
        }
    } else if (strncmp(cmd_line, "rule delete", 11) == 0) {
        int id = 0;
        if (sscanf(cmd_line + 11, "%d", &id) == 1) {
            if (rule_engine_delete_rule(id)) {
                printf("OK: Rule #%d deleted.\n", id);
            } else {
                printf("Error: Rule #%d not found.\n", id);
            }
        } else {
            printf("Usage: rule delete <id>\n");
        }
    } else if (strcmp(cmd_line, "rule clear") == 0) {
        rule_engine_clear_rules();
        printf("OK: All rules cleared.\n");
    } else if (strcmp(cmd_line, "rule reset") == 0 || strcmp(cmd_line, "rule reload") == 0) {
        rule_engine_reload_rules();
        rule_engine_reset_lockouts();
        printf("OK: Rules reloaded and lockouts reset.\n");
    } else if (strcmp(cmd_line, "schedule list") == 0) {
        int cnt = scheduler_get_entry_count();
        printf("\n=== ACTIVE SCHEDULES (%d) ===\n", cnt);
        schedule_entry_t *entries = (schedule_entry_t *)calloc(MAX_SCHEDULE_ENTRIES, sizeof(schedule_entry_t));
        if (entries != NULL) {
            int n = scheduler_get_entries(entries, MAX_SCHEDULE_ENTRIES);
            for (int i = 0; i < n; i++) {
                printf("  [#%d] [%s] %02d:%02d Title: '%s' (Buzzer: %s, Enabled: %s)\n",
                       entries[i].id, entries[i].type, entries[i].hour, entries[i].minute,
                       entries[i].title, entries[i].buzzer ? "YES" : "NO",
                       entries[i].enabled ? "YES" : "NO");
                if (strcmp(entries[i].type, "automation") == 0) {
                    printf("       -> Target: '%s' Command: '%s'\n",
                           entries[i].target_device_id, entries[i].action_command);
                }
            }
            free(entries);
        }
        printf("==============================\n\n");
    } else if (strncmp(cmd_line, "schedule add", 12) == 0) {
        int id = 0;
        char token1[16] = {0}, token2[64] = {0}, token3[64] = {0}, token4[64] = {0}, token5[32] = {0};
        int parsed = sscanf(cmd_line + 12, "%15s %63s %63s %63s %31s",
                            token1, token2, token3, token4, token5);
        char type[16] = {0}, time_str[8] = {0}, title[64] = {0}, cmd[32] = {0};

        if (parsed >= 3 && (strcmp(token1, "alarm") == 0 || strcmp(token1, "automation") == 0 || strcmp(token1, "auto") == 0)) {
            // Format without ID: schedule add <type> <HH:MM> <title> [cmd]
            id = scheduler_get_entry_count() + 1;
            strncpy(type, token1, sizeof(type) - 1);
            strncpy(time_str, token2, sizeof(time_str) - 1);
            strncpy(title, token3, sizeof(title) - 1);
            strncpy(cmd, token4, sizeof(cmd) - 1);
            parsed = 4;
        } else if (parsed >= 4) {
            // Format with ID: schedule add <id> <type> <HH:MM> <title> [cmd]
            id = atoi(token1);
            strncpy(type, token2, sizeof(type) - 1);
            strncpy(time_str, token3, sizeof(time_str) - 1);
            strncpy(title, token4, sizeof(title) - 1);
            strncpy(cmd, token5, sizeof(cmd) - 1);
        } else {
            parsed = 0;
        }

        if (parsed >= 4 && id > 0) {
            int h = 0, m = 0;
            sscanf(time_str, "%d:%d", &h, &m);
            schedule_entry_t e = {
                .id = id,
                .hour = h,
                .minute = m,
                .enabled = true,
                .buzzer = true,
            };
            strncpy(e.type, type, sizeof(e.type) - 1);
            strncpy(e.title, title, sizeof(e.title) - 1);
            for (int d = 0; d < 7; d++) e.repeat_days[d] = true;
            if (strcmp(type, "automation") == 0 || strcmp(type, "auto") == 0) {
                strncpy(e.type, "automation", sizeof(e.type) - 1);
                strncpy(e.target_device_id, title, sizeof(e.target_device_id) - 1);
                strncpy(e.action_command, cmd, sizeof(e.action_command) - 1);
            }
            scheduler_add_entry(&e);
            printf("OK: Schedule #%d added (%02d:%02d).\n", id, h, m);
        } else {
            printf("Usage: schedule add [id] <alarm|automation> <HH:MM> <title_or_target> [cmd]\n");
        }
    } else if (strncmp(cmd_line, "schedule test", 13) == 0) {
        char title[64] = "Manual Test Alarm";
        if (strlen(cmd_line) > 14) {
            strncpy(title, cmd_line + 14, sizeof(title) - 1);
        }
        printf("Triggering test alarm: '%s'...\n", title);
        scheduler_trigger_alarm(title, true);
    } else if (strcmp(cmd_line, "schedule clear") == 0) {
        scheduler_clear_entries();
        printf("OK: All schedules cleared.\n");
    } else if (strncmp(cmd_line, "alarm", 5) == 0) {
        if (strstr(cmd_line, "dismiss") || strstr(cmd_line, "stop")) {
            display_stop_alarm();
            printf("OK: Alarm dismissed.\n");
        } else if (strstr(cmd_line, "snooze")) {
            int mins = 9;
            sscanf(cmd_line + 12, "%d", &mins);
            if (mins <= 0) mins = 9;
            display_snooze_alarm((uint8_t)mins);
            printf("OK: Alarm snoozed for %d minutes.\n", mins);
        } else {
            printf("Usage: alarm dismiss | alarm snooze [minutes]\n");
        }
    } else if (strncmp(cmd_line, "screen", 6) == 0) {
        int idx = 0;
        if (strstr(cmd_line, "next")) {
            display_set_screen(255);
            printf("OK: Screen transitioned to next screen.\n");
        } else if (sscanf(cmd_line + 6, "%d", &idx) == 1 && idx >= 0 && idx <= 3) {
            display_set_screen((uint8_t)idx);
            printf("OK: Screen set to #%d.\n", idx);
        } else {
            printf("Usage: screen <0|1|2|3|next>\n");
        }
    } else if (strncmp(cmd_line, "cmd send", 8) == 0) {
        char target[32] = {0}, command[32] = {0};
        int parsed = sscanf(cmd_line + 8, "%31s %31s", target, command);
        if (parsed >= 2) {
            printf("Dispatching command '%s' to target device '%s'...\n", command, target);
            rule_action_request_t *req = (rule_action_request_t *)malloc(sizeof(rule_action_request_t));
            if (req != NULL) {
                memset(req, 0, sizeof(rule_action_request_t));
                strncpy(req->target_device_id, target, sizeof(req->target_device_id) - 1);
                req->target_device_id[sizeof(req->target_device_id) - 1] = '\0';
                strncpy(req->action_command, command, sizeof(req->action_command) - 1);
                req->action_command[sizeof(req->action_command) - 1] = '\0';
                req->source_rule_id = 0; // Manual command
                event_bus_post(EVT_RULE_ACTION_REQUEST, req, sizeof(rule_action_request_t), false);
            }
        } else {
            printf("Usage: cmd send <target_device_id> <command>\n");
        }
    } else if (strcmp(cmd_line, "relay status") == 0) {
        printf("\n=== 4-CHANNEL RELAY STATUS (FSD §4.10) ===\n");
        for (int i = 1; i <= 4; i++) {
            bool st = relay_controller_get_state(i);
            uint32_t dur = relay_controller_get_on_duration(i);
            printf("  Relay %d [GPIO %d]: %s (ON for %lu s)\n",
                   i, (i == 1) ? 15 : (i == 2) ? 16 : (i == 3) ? 17 : 18,
                   st ? "ON" : "OFF", (unsigned long)dur);
        }
        printf("==========================================\n\n");
    } else if (strncmp(cmd_line, "relay on", 8) == 0) {
        char target[32] = {0};
        if (sscanf(cmd_line + 8, "%31s", target) >= 1) {
            esp_err_t err = relay_controller_set_state(target, true, "CLI_CMD", "MANUAL_CLI");
            printf("Relay ON '%s': %s\n", target, (err == ESP_OK) ? "SUCCESS" : "REJECTED (Interlock/Lockout)");
        } else {
            printf("Usage: relay on <fan|heater|dehum|aux|relay_1..4>\n");
        }
    } else if (strncmp(cmd_line, "relay off", 9) == 0) {
        char target[32] = {0};
        if (sscanf(cmd_line + 9, "%31s", target) >= 1) {
            esp_err_t err = relay_controller_set_state(target, false, "CLI_CMD", "MANUAL_CLI");
            printf("Relay OFF '%s': %s\n", target, (err == ESP_OK) ? "SUCCESS" : "FAILED");
        } else {
            printf("Usage: relay off <fan|heater|dehum|aux|relay_1..4>\n");
        }
    } else if (strcmp(cmd_line, "relay emergency") == 0) {
        relay_controller_emergency_shutdown_all();
        printf("EMERGENCY SHUTDOWN: All 4 relays forced LOW.\n");
    } else if (strcmp(cmd_line, "rgb off") == 0) {
        board_led_all_off();
        printf("OK: WS2812 0s sent and pulled LOW on all candidate pins.\n");
    } else if (strcmp(cmd_line, "rgb float") == 0) {
        static const gpio_num_t candidate_pins[] = {
            48, 38, 21, 47, 14, 2, 3, 5, 6, 7, 35, 36, 37, 39, 40, 41, 42, 45, 46
        };
        for (size_t i = 0; i < sizeof(candidate_pins) / sizeof(candidate_pins[0]); i++) {
            gpio_reset_pin(candidate_pins[i]);
            gpio_set_direction(candidate_pins[i], GPIO_MODE_INPUT);
        }
        printf("OK: All candidate pins set to INPUT (Floating / High-Z). Any discrete LED forced OFF.\n");
    } else if (strncmp(cmd_line, "rgb set", 7) == 0) {
        int gpio = 48, r = 0, g = 0, b = 0;
        int parsed = sscanf(cmd_line + 7, "%d %d %d %d", &gpio, &r, &g, &b);
        if (parsed >= 4) {
            board_led_set_rgb((gpio_num_t)gpio, (uint8_t)r, (uint8_t)g, (uint8_t)b);
            printf("OK: Set RGB on GPIO %d: R=%d, G=%d, B=%d\n", gpio, r, g, b);
        } else {
            printf("Usage: rgb set <gpio> <r> <g> <b> (e.g. rgb set 48 0 0 0)\n");
        }
    } else if (strcmp(cmd_line, "rgb test") == 0) {
        printf("Testing on-board RGB LED pins...\n");
        printf("1. Flashing GPIO 48 (Red)...\n");
        board_led_set_rgb(BOARD_LED_PIN_DEVKITC1, 40, 0, 0);
        vTaskDelay(pdMS_TO_TICKS(1000));
        board_led_set_rgb(BOARD_LED_PIN_DEVKITC1, 0, 0, 0);

        printf("2. Flashing GPIO 38 (Green)...\n");
        board_led_set_rgb(BOARD_LED_PIN_ALT1, 0, 40, 0);
        vTaskDelay(pdMS_TO_TICKS(1000));
        board_led_set_rgb(BOARD_LED_PIN_ALT1, 0, 0, 0);

        printf("3. Flashing GPIO 21 (Blue)...\n");
        board_led_set_rgb(BOARD_LED_PIN_ZERO, 0, 0, 40);
        vTaskDelay(pdMS_TO_TICKS(1000));
        board_led_set_rgb(BOARD_LED_PIN_ZERO, 0, 0, 0);

        board_led_all_off();
        printf("Test complete. All LEDs turned OFF.\n");
    } else if (strcmp(cmd_line, "rgb scan") == 0) {
        static const gpio_num_t test_pins[] = {
            48, 38, 21, 47, 14, 2, 3, 5, 6, 7, 35, 36, 37, 39, 40, 41, 42, 45, 46
        };
        printf("=== Scanning all GPIO pins with WS2812 OFF signal ===\n");
        for (size_t i = 0; i < sizeof(test_pins) / sizeof(test_pins[0]); i++) {
            gpio_num_t p = test_pins[i];
            printf("Testing Pin GPIO %d... ", p);
            board_led_set_rgb(p, 0, 0, 0);
            vTaskDelay(pdMS_TO_TICKS(100));
            printf("done\n");
        }
        printf("Scan complete. If your LED was a WS2812, it should now be OFF!\n");

    } else if (strcmp(cmd_line, "test freeze event_bus") == 0) {
        printf("TEST HOOK: Simulating EVENT_BUS task stall (FSD §4.13.4 FR-SUP-02)...\n");
        printf("Task will stop heartbeat. Supervisor should reboot in 15 seconds!\n");
        event_bus_freeze();
    } else if (strncmp(cmd_line, "test burst", 10) == 0) {
        int count = 40;
        sscanf(cmd_line + 10, "%d", &count);
        if (count < 1) count = 40;
        event_bus_test_burst(count);
    } else if (strncmp(cmd_line, "sd", 2) == 0) {
        if (strcmp(cmd_line, "sd status") == 0) {
            printf("MicroSD Status       : %s (Mount point: %s)\n",
                   sd_logger_is_mounted() ? "MOUNTED (FAT32)" : "NOT MOUNTED (RAM/SPIFFS Fallback)",
                   SDCARD_MOUNT_POINT);
            printf("RAM Fallback Buffer  : %d / 50 items (FSD §11.5.1)\n", sd_logger_get_ram_fallback_count());
        } else if (strcmp(cmd_line, "sd mount") == 0) {
            printf("Retrying MicroSD mount on SPI2 (CS=10, MOSI=11, CLK=12, MISO=13)...\n");
            esp_err_t err = sd_logger_remount();
            if (err == ESP_OK) {
                printf("SUCCESS: MicroSD card mounted at %s!\n", SDCARD_MOUNT_POINT);
            } else {
                printf("FAILED: MicroSD mount returned %s (0x%x).\n", esp_err_to_name(err), err);
            }
        } else if (strcmp(cmd_line, "sd unmount") == 0) {
            sd_logger_unmount();
            printf("SUCCESS: MicroSD card unmounted. RAM fallback is now ACTIVE.\n");
        } else if (strncmp(cmd_line, "sd write ", 9) == 0) {
            char path[128] = {0};
            char content[256] = {0};
            if (sscanf(cmd_line + 9, "%127s %255[^\n]", path, content) >= 1) {
                if (strncmp(path, "/sdcard/", 8) != 0 || strstr(path, "..") != NULL) {
                    printf("Security Error: Access denied. Path must be strictly within /sdcard/ and cannot contain '..'\n");
                } else {
                    if (!sd_logger_card_lock()) {
                        printf("Error: MicroSD card is not mounted.\n");
                    } else {
                        errno = 0;
                        FILE *f = fopen(path, "w");
                        int oerr = errno;
                        bool wrote = false;
                        if (f) {
                            wrote = (fputs(content, f) >= 0);
                            if (fclose(f) != 0) wrote = false;
                        }
                        sd_logger_card_unlock();
                        if (!f) {
                            printf("Error opening file '%s' for writing (errno=%d: %s)\n", path, oerr, strerror(oerr));
                        } else if (!wrote) {
                            printf("Error: write to '%s' failed\n", path);
                        } else {
                            printf("OK: Written %zu bytes to '%s'\n", strlen(content), path);
                        }
                    }
                }
            } else {
                printf("Usage: sd write <filepath> <content>\n");
            }
        } else if (strcmp(cmd_line, "sd diag") == 0 && sd_logger_is_mounted()) {
            printf("Refused: the MicroSD card is mounted; 'sd diag' would disturb the SPI pins. Run 'sd unmount' first.\n");
        } else if (strcmp(cmd_line, "sd diag") == 0) {
            printf("--- MicroSD Hardware Pin Diagnostics ---\n");
            gpio_set_direction(SD_PIN_CS, GPIO_MODE_INPUT);
            gpio_set_direction(SD_PIN_MOSI, GPIO_MODE_INPUT);
            gpio_set_direction(SD_PIN_CLK, GPIO_MODE_INPUT);
            gpio_set_direction(SD_PIN_MISO, GPIO_MODE_INPUT);

            gpio_set_pull_mode(SD_PIN_CS, GPIO_FLOATING);
            gpio_set_pull_mode(SD_PIN_MOSI, GPIO_FLOATING);
            gpio_set_pull_mode(SD_PIN_CLK, GPIO_FLOATING);
            gpio_set_pull_mode(SD_PIN_MISO, GPIO_FLOATING);
            esp_rom_delay_us(100);
            printf("[Floating] CS=%d, MOSI=%d, CLK=%d, MISO=%d\n",
                   gpio_get_level(SD_PIN_CS), gpio_get_level(SD_PIN_MOSI),
                   gpio_get_level(SD_PIN_CLK), gpio_get_level(SD_PIN_MISO));

            gpio_set_pull_mode(SD_PIN_CS, GPIO_PULLDOWN_ONLY);
            gpio_set_pull_mode(SD_PIN_MOSI, GPIO_PULLDOWN_ONLY);
            gpio_set_pull_mode(SD_PIN_CLK, GPIO_PULLDOWN_ONLY);
            gpio_set_pull_mode(SD_PIN_MISO, GPIO_PULLDOWN_ONLY);
            esp_rom_delay_us(100);
            printf("[PullDown] CS=%d, MOSI=%d, CLK=%d, MISO=%d (1 = powered/ext pullup)\n",
                   gpio_get_level(SD_PIN_CS), gpio_get_level(SD_PIN_MOSI),
                   gpio_get_level(SD_PIN_CLK), gpio_get_level(SD_PIN_MISO));

            gpio_set_pull_mode(SD_PIN_CS, GPIO_PULLUP_ONLY);
            gpio_set_pull_mode(SD_PIN_MOSI, GPIO_PULLUP_ONLY);
            gpio_set_pull_mode(SD_PIN_CLK, GPIO_PULLUP_ONLY);
            gpio_set_pull_mode(SD_PIN_MISO, GPIO_PULLUP_ONLY);
            esp_rom_delay_us(100);
            printf("[PullUp  ] CS=%d, MOSI=%d, CLK=%d, MISO=%d (0 = shorted to GND)\n",
                   gpio_get_level(SD_PIN_CS), gpio_get_level(SD_PIN_MOSI),
                   gpio_get_level(SD_PIN_CLK), gpio_get_level(SD_PIN_MISO));
            printf("----------------------------------------\n");
        } else if (strncmp(cmd_line, "sd test", 7) == 0 && sd_logger_is_mounted()) {
            printf("Refused: the MicroSD card is mounted; 'sd test' would disturb the SPI pins. Run 'sd unmount' first.\n");
        } else if (strncmp(cmd_line, "sd test", 7) == 0) {
            int cs_pin = SD_PIN_CS;
            int mosi_pin = SD_PIN_MOSI;
            int clk_pin = SD_PIN_CLK;
            int miso_pin = SD_PIN_MISO;
            sscanf(cmd_line + 7, "%d %d %d %d", &cs_pin, &mosi_pin, &clk_pin, &miso_pin);
            printf("=== Raw MicroSD SPI Hardware Ping (CMD0) ===\n");
            printf("Testing Pins: CS=GPIO %d, MOSI=GPIO %d, CLK=GPIO %d, MISO=GPIO %d\n",
                   cs_pin, mosi_pin, clk_pin, miso_pin);
            gpio_set_direction(cs_pin, GPIO_MODE_OUTPUT);
            gpio_set_direction(mosi_pin, GPIO_MODE_OUTPUT);
            gpio_set_direction(clk_pin, GPIO_MODE_OUTPUT);
            gpio_set_direction(miso_pin, GPIO_MODE_INPUT);
            gpio_set_pull_mode(miso_pin, GPIO_PULLUP_ONLY);

            gpio_set_level(cs_pin, 1);
            gpio_set_level(mosi_pin, 1);
            for (int i = 0; i < 80; i++) {
                gpio_set_level(clk_pin, 0);
                esp_rom_delay_us(10);
                gpio_set_level(clk_pin, 1);
                esp_rom_delay_us(10);
            }

            gpio_set_level(cs_pin, 0);
            esp_rom_delay_us(20);

            uint8_t cmd0[] = {0x40, 0x00, 0x00, 0x00, 0x00, 0x95};
            for (int b = 0; b < 6; b++) {
                uint8_t byte = cmd0[b];
                for (int bit = 7; bit >= 0; bit--) {
                    gpio_set_level(mosi_pin, (byte >> bit) & 1);
                    gpio_set_level(clk_pin, 0);
                    esp_rom_delay_us(5);
                    gpio_set_level(clk_pin, 1);
                    esp_rom_delay_us(5);
                }
            }

            gpio_set_level(mosi_pin, 1);

            printf("Bytes received from MISO: ");
            uint8_t resp[16] = {0};
            for (int b = 0; b < 16; b++) {
                uint8_t rx = 0;
                for (int bit = 7; bit >= 0; bit--) {
                    gpio_set_level(SD_PIN_CLK, 0);
                    esp_rom_delay_us(5);
                    if (gpio_get_level(SD_PIN_MISO)) {
                        rx |= (1 << bit);
                    }
                    gpio_set_level(SD_PIN_CLK, 1);
                    esp_rom_delay_us(5);
                }
                resp[b] = rx;
                printf("0x%02X ", rx);
            }
            printf("\n");

            gpio_set_level(SD_PIN_CS, 1);

            bool found_01 = false;
            for (int b = 0; b < 16; b++) {
                if (resp[b] == 0x01) {
                    found_01 = true;
                    break;
                }
            }

            if (found_01) {
                printf(">> [SUCCESS] MicroSD card is ALIVE! Responded 0x01 (In Idle State).\n");
                printf(">> Hardware SPI wiring is 100%% working!\n");
            } else if (resp[0] == 0xFF && resp[1] == 0xFF && resp[2] == 0xFF && resp[3] == 0xFF) {
                printf(">> [SILENT / 0xFF] Card did not reply. Common causes:\n"
                       "   1. Card not inserted completely into socket.\n"
                       "   2. Pin order reversed or swapped (check CS vs MISO, MOSI vs CLK).\n"
                       "   3. 3.3V power contact loose on breadboard.\n");
            } else if (resp[0] == 0x00 && resp[1] == 0x00 && resp[2] == 0x00 && resp[3] == 0x00) {
                printf(">> [ALL ZEROS / 0x00] MISO pin is shorted to GND or pulled down!\n");
            } else {
                printf(">> [UNEXPECTED BYTES] Received mixed signal (possible contact bounce or noise).\n");
            }
            printf("=============================================\n");
        } else if (strncmp(cmd_line, "sd ls", 5) == 0 || strncmp(cmd_line, "sd list", 7) == 0) {
            char path[128] = "/sdcard";
            if (strncmp(cmd_line, "sd ls", 5) == 0 && strlen(cmd_line) > 6) {
                sscanf(cmd_line + 6, "%127s", path);
            } else if (strncmp(cmd_line, "sd list", 7) == 0 && strlen(cmd_line) > 8) {
                sscanf(cmd_line + 8, "%127s", path);
            }
            // collect under the SD mutex (bounded), print after releasing it
            typedef struct { char name[48]; bool dir; long size; } ls_ent_t;
            enum { LS_MAX = 40 };
            ls_ent_t *ents = (ls_ent_t *)malloc(sizeof(ls_ent_t) * LS_MAX);
            int count = 0, shown = 0, oerr = 0;
            bool mounted = false, opened = false;
            if (ents && (mounted = sd_logger_card_lock())) {
                errno = 0;
                DIR *dir = opendir(path);
                if (!dir) {
                    oerr = errno;
                } else {
                    opened = true;
                    struct dirent *entry;
                    while ((entry = readdir(dir)) != NULL) {
                        if (shown < LS_MAX) {
                            char full_item[192];
                            snprintf(full_item, sizeof(full_item), "%.63s/%.120s", path, entry->d_name);
                            struct stat st;
                            ents[shown].size = (stat(full_item, &st) == 0) ? (long)st.st_size : 0;
                            ents[shown].dir = (entry->d_type == DT_DIR);
                            snprintf(ents[shown].name, sizeof(ents[shown].name), "%.47s", entry->d_name);
                            shown++;
                        }
                        count++;
                    }
                    closedir(dir);
                }
                sd_logger_card_unlock();
            }
            if (!ents) {
                printf("Error: out of memory\n");
            } else if (!mounted) {
                printf("Error: MicroSD card is not mounted.\n");
            } else if (!opened) {
                printf("Error opening directory '%s' (errno=%d: %s)\n", path, oerr, strerror(oerr));
            } else {
                printf("\nDirectory listing for '%s':\n", path);
                for (int i = 0; i < shown; i++) {
                    printf("  - %-24s [%s] %ld bytes\n", ents[i].name, ents[i].dir ? "DIR " : "FILE", ents[i].size);
                }
                printf("Total items: %d%s\n\n", count, count > shown ? " (list truncated)" : "");
            }
            free(ents);
        } else if (strncmp(cmd_line, "sd cat", 6) == 0) {
            char path[128] = {0};
            if (sscanf(cmd_line + 6, "%127s", path) == 1) {
                // BẢO MẬT: Chống Path Traversal và chỉ cho phép đọc trong /sdcard/
                if (strncmp(path, "/sdcard/", 8) != 0 || strstr(path, "..") != NULL) {
                    printf("Security Error: Access denied. Path must be strictly within /sdcard/ and cannot contain '..'\n");
                } else {
                    // read a bounded chunk under the SD mutex, print after releasing it
                    enum { CAT_MAX = 4096 };
                    char *buf = (char *)malloc(CAT_MAX + 1);
                    size_t got = 0;
                    int oerr = 0;
                    bool mounted = false, opened = false, more = false;
                    if (buf && (mounted = sd_logger_card_lock())) {
                        errno = 0;
                        FILE *f = fopen(path, "r");
                        if (!f) {
                            oerr = errno;
                        } else {
                            opened = true;
                            got = fread(buf, 1, CAT_MAX, f);
                            more = (got == CAT_MAX) && (fgetc(f) != EOF);
                            fclose(f);
                        }
                        sd_logger_card_unlock();
                    }
                    if (!buf) {
                        printf("Error: out of memory\n");
                    } else if (!mounted) {
                        printf("Error: MicroSD card is not mounted.\n");
                    } else if (!opened) {
                        printf("Error opening file '%s' (errno=%d: %s)\n", path, oerr, strerror(oerr));
                    } else {
                        buf[got] = '\0';
                        printf("\n=== File Content: '%s' ===\n%s%s", path, buf, more ? "\n[... truncated at 4096 bytes]" : "");
                        printf("\n==================================\n\n");
                    }
                    free(buf);
                }
            } else {
                printf("Usage: sd cat <filepath> (e.g. sd cat /sdcard/data/telemetry/2026-09-26.csv)\n");
            }
        } else if (strcmp(cmd_line, "sd queue") == 0) {
            // read header + up to Q_MAX records under the SD mutex, print after releasing it
            enum { Q_MAX = 60 };
            sync_queue_header_t hdr;
            sync_queue_record_t *recs = (sync_queue_record_t *)malloc(sizeof(sync_queue_record_t) * Q_MAX);
            int nrec = 0, oerr = 0;
            bool mounted = false, opened = false, hdr_ok = false, more = false;
            uint32_t fsize = 0;
            bool fsize_ok = false;
            if (recs && (mounted = sd_logger_card_lock())) {
                errno = 0;
                FILE *f = fopen(SD_SYNC_QUEUE_PATH, "rb");
                if (!f) {
                    oerr = errno;
                } else {
                    opened = true;
                    // size of the very file read below, under the same lock
                    struct stat qst;
                    if (fstat(fileno(f), &qst) == 0) {
                        fsize = (uint32_t)qst.st_size;
                        fsize_ok = true;
                    }
                    hdr_ok = (fread(&hdr, 1, sizeof(hdr), f) == sizeof(hdr));
                    if (hdr_ok && hdr.read_offset >= sizeof(hdr)) {
                        // pending records only: from read_offset, unacked_count of them, wrapping at the ring end
                        uint32_t start = (hdr.read_offset - (uint32_t)sizeof(hdr)) / (uint32_t)sizeof(recs[0]);
                        uint32_t want = hdr.unacked_count;
                        if (want > SYNC_QUEUE_MAX_RECORDS) want = SYNC_QUEUE_MAX_RECORDS;
                        for (uint32_t k = 0; k < want && start < SYNC_QUEUE_MAX_RECORDS; k++) {
                            uint32_t idx = (start + k) % SYNC_QUEUE_MAX_RECORDS;
                            long pos = (long)sizeof(hdr) + (long)idx * (long)sizeof(recs[0]);
                            if (fseek(f, pos, SEEK_SET) != 0) break;
                            if (nrec >= Q_MAX) { more = true; break; }
                            if (fread(&recs[nrec], 1, sizeof(recs[0]), f) != sizeof(recs[0])) break;
                            nrec++;
                        }
                    }
                    fclose(f);
                }
                sd_logger_card_unlock();
            }
            if (!recs) {
                printf("Error: out of memory\n");
            } else if (!mounted) {
                printf("Error: MicroSD card is not mounted.\n");
            } else if (!opened) {
                printf("Error opening %s (errno=%d: %s)\n", SD_SYNC_QUEUE_PATH, oerr, strerror(oerr));
            } else if (hdr_ok) {
                printf("\n=== MicroSD Store-and-Forward Header (24 Bytes, FSD §4.11.3) ===\n");
                printf("Magic           : 0x%08lX (%s)\n", (unsigned long)hdr.magic, (hdr.magic == SYNC_QUEUE_MAGIC) ? "VALID" : "INVALID");
                printf("Write Offset    : %lu bytes\n", (unsigned long)hdr.write_offset);
                printf("Read Offset     : %lu bytes\n", (unsigned long)hdr.read_offset);
                printf("Total Records   : %lu\n", (unsigned long)hdr.total_records);
                printf("Unacked Count   : %lu\n", (unsigned long)hdr.unacked_count);
                printf("Header CRC32    : 0x%08lX\n", (unsigned long)hdr.crc32);
                printf("File Size       : %lu / %lu bytes%s\n", (unsigned long)fsize, (unsigned long)SYNC_QUEUE_FILE_SIZE,
                       !fsize_ok ? " (UNKNOWN)" : (fsize == SYNC_QUEUE_FILE_SIZE) ? "" :
                       (fsize < SYNC_QUEUE_FILE_SIZE) ? " (MISMATCH - preallocating)" : " (MISMATCH - larger than expected)");

                printf("\n=== Pending records in sync_queue.bin (172 Bytes each) ===\n");
                if (nrec == 0) printf("  No records pending.\n");
                for (int i = 0; i < nrec; i++) {
                    printf("  [#%d] TS: %lu | Type: 0x%02X | Dev: '%s' | Payload: '%s' | CRC: 0x%08lX\n",
                           i, (unsigned long)recs[i].timestamp, recs[i].record_type, recs[i].device_id,
                           recs[i].payload, (unsigned long)recs[i].crc32);
                }
                if (more) printf("  [... more pending records not shown, first %d printed]\n", Q_MAX);
                printf("=================================================================\n\n");
            } else {
                printf("Error: header of %s unreadable\n", SD_SYNC_QUEUE_PATH);
            }
            free(recs);
        } else {
            printf("Usage: sd status | sd mount | sd unmount | sd write <file> <text> | sd ls [path] | sd cat <file> | sd queue | sd diag | sd test\n");
        }
    } else if (strncmp(cmd_line, "pin", 3) == 0) {
        int gpio = 0, level = 0;
        if (sscanf(cmd_line + 3, "%d %d", &gpio, &level) == 2) {
            gpio_reset_pin((gpio_num_t)gpio);
            gpio_set_direction((gpio_num_t)gpio, GPIO_MODE_OUTPUT);
            gpio_set_level((gpio_num_t)gpio, level ? 1 : 0);
            printf("OK: GPIO %d set to %d\n", gpio, level ? 1 : 0);
        } else {
            printf("Usage: pin <gpio_num> <0|1> (e.g. pin 2 1 or pin 48 0)\n");
        }
    } else if (strcmp(cmd_line, "system factory-reset confirm") == 0) {
        printf("[FACTORY_RESET] Wiping rules, schedules, Wi-Fi, sync queue; new PIN + API key; rebooting...\n");
        supervisor_factory_reset("cli");
    } else if (strcmp(cmd_line, "system factory-reset") == 0 || strcmp(cmd_line, "factory-reset") == 0) {
        printf("Refused: type 'system factory-reset confirm' (wipes all user data, WP-07)\n");
    } else if (strcmp(cmd_line, "reboot") == 0) {
        printf("Restarting ESP32 Gateway...\n");
        vTaskDelay(pdMS_TO_TICKS(500));
        esp_restart();
    } else {
        printf("Unknown command: '%s'. Type 'help' for commands list.\n", cmd_line);
    }
}

static void serial_cli_task(void *pvParameters)
{
    char line_buf[CLI_BUFFER_SIZE];
    int line_idx = 0;

    print_banner();

    while (1) {
        supervisor_report_heartbeat(TASK_HEARTBEAT_CLI);

        int ch = fgetc(stdin);
        if (ch == EOF || ch < 0) {
            vTaskDelay(pdMS_TO_TICKS(50));
            continue;
        }

        if (ch == '\r' || ch == '\n') {
            printf("\r\n");
            line_buf[line_idx] = '\0';
            handle_command(line_buf);
            line_idx = 0;
            printf("gateway> ");
            fflush(stdout);
        } else if (ch == '\b' || ch == 127) {
            if (line_idx > 0) {
                line_idx--;
                printf("\b \b");
                fflush(stdout);
            }
        } else if (ch >= 32 && ch <= 126) {
            if (line_idx < CLI_BUFFER_SIZE - 1) {
                line_buf[line_idx++] = (char)ch;
                putchar(ch);
                fflush(stdout);
            }
        }
    }
}

void serial_cli_init(void)
{
    setvbuf(stdin, NULL, _IONBF, 0);
    setvbuf(stdout, NULL, _IONBF, 0);

    xTaskCreatePinnedToCore(serial_cli_task,
                            "serial_cli_task",
                            CLI_TASK_STACK_SIZE,
                            NULL,
                            CLI_TASK_PRIO,
                            NULL,
                            CLI_TASK_CORE);
}
