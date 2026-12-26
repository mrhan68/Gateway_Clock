#include "display.h"
#include <stdio.h>
#include <string.h>
#include <time.h>
#include <sys/time.h>
#include <math.h>
#include "esp_log.h"
#include "esp_timer.h"
#include "driver/gpio.h"
#include "driver/i2c.h"
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include "freertos/semphr.h"
#include "event_bus.h"
#include "sensor_registry.h"
#include "supervisor.h"
#include "rtc.h"
#include "wifi_provisioning.h"
#include "mqtt_adapter.h"
#include "relay_controller.h"
#include "scheduler.h"
#include "rule_engine.h"
#include "config_manager.h"
#include "font5x7.h"

static const char *TAG = "DISPLAY";

#define NOTIFY_BTN_BOOT         (1 << 0)
#define NOTIFY_BTN_SCREEN       (1 << 1)

#define BUZZER_AUTO_OFF_SEC     60

// SSD1327 128x128 4-bit Grayscale Framebuffer (64 bytes/row, 128 rows = 8192 bytes)
#define SSD1327_WIDTH           128
#define SSD1327_HEIGHT          128
#define SSD1327_BYTES_PER_ROW   (SSD1327_WIDTH / 2)
#define SSD1327_BUFFER_SIZE     (SSD1327_BYTES_PER_ROW * SSD1327_HEIGHT)

static uint8_t s_oled_buffer[SSD1327_BUFFER_SIZE];

static TaskHandle_t s_display_task_handle = NULL;
static SemaphoreHandle_t s_display_mutex = NULL;

static display_screen_index_t s_current_screen = DISPLAY_SCREEN_CLOCK_TEMP;
static bool s_oled_detected = false;

// Trạng thái Báo thức & Còi
static bool s_alarm_active = false;
static char s_alarm_title[64] = "Báo thức";
static bool s_buzzer_sounding = false;
static uint64_t s_buzzer_start_time = 0;
static uint32_t s_snooze_until_epoch = 0;

// Trạng thái Telemetry lưu tạm để hiển thị
static float s_latest_temp = 25.0f;
static float s_latest_hum = 0.0f;          // chi dung khi s_latest_has_hum == true
static bool s_latest_has_hum = false;      // TASK-006: no fake humidity; false until a packet carries it
static bool s_temp_valid = false;
static char s_latest_id[SENSOR_ID_LEN] = "";   // sensor whose reading is displayed

// =========================================================================
// SSD1327 OLED Low-Level I2C Hardware Driver
// =========================================================================

static esp_err_t ssd1327_send_cmd(uint8_t cmd)
{
    i2c_cmd_handle_t h = i2c_cmd_link_create();
    i2c_master_start(h);
    i2c_master_write_byte(h, (DISPLAY_I2C_ADDR << 1) | I2C_MASTER_WRITE, true);
    i2c_master_write_byte(h, 0x00, true); // Control byte: Command stream
    i2c_master_write_byte(h, cmd, true);
    i2c_master_stop(h);
    esp_err_t ret = i2c_master_cmd_begin(DISPLAY_I2C_PORT, h, pdMS_TO_TICKS(50));
    i2c_cmd_link_delete(h);
    return ret;
}

static esp_err_t ssd1327_send_data(const uint8_t *data, size_t len)
{
    i2c_cmd_handle_t h = i2c_cmd_link_create();
    i2c_master_start(h);
    i2c_master_write_byte(h, (DISPLAY_I2C_ADDR << 1) | I2C_MASTER_WRITE, true);
    i2c_master_write_byte(h, 0x40, true); // Control byte: Data stream
    i2c_master_write(h, (uint8_t *)data, len, true);
    i2c_master_stop(h);
    esp_err_t ret = i2c_master_cmd_begin(DISPLAY_I2C_PORT, h, pdMS_TO_TICKS(100));
    i2c_cmd_link_delete(h);
    return ret;
}

static void ssd1327_init_hardware(void)
{
    ESP_LOGI(TAG, "Configuring SSD1327 (MSP1503 128x128 4-bit Grayscale)...");

    // Sequence chuẩn chính hãng LCDWiki MSP1503 SSD1327 128x128
    static const uint8_t init_cmds[] = {
        0xFD, 0x12,       // 1. Command unlock (BẮT BUỘC ĐẦU TIÊN để mở khóa chip nhận lệnh)
        0xAE,             // 2. Display OFF
        0x15, 0x00, 0x3F, // 3. Set Column Address: 0 to 63 (128 pixels, 2 pixels/col)
        0x75, 0x00, 0x7F, // 4. Set Row Address: 0 to 127
        0xA8, 0x7F,       // 5. Multiplex ratio: 127 (128 rows)
        0xA1, 0x00,       // 6. Start line: 0
        0xA2, 0x00,       // 7. Display offset: 0
        0xA0, 0x51,       // 8. Remap: 0x51 (horizontal increment, 8-bit bus, COM remap)
        0xAB, 0x01,       // 9. Select internal VDD regulator
        0x81, 0x70,       // 10. Contrast control: 0x70 (Độ tương phản sáng)
        0xB1, 0x51,       // 11. Phase length
        0xB3, 0x01,       // 12. Front clock divider
        0xB9,             // 13. Linear grayscale lookup table (Bảng sắc xám tuyến tính)
        0xBC, 0x08,       // 14. Pre-charge voltage
        0xBE, 0x07,       // 15. VCOMH voltage
        0xB6, 0x01,       // 16. Second pre-charge period
        0xD5, 0x62,       // 17. Function selection B
        0xA4,             // 18. Normal display
        0xAF              // 19. Display ON (BẬT SÁNG MÀN HÌNH)
    };

    for (size_t i = 0; i < sizeof(init_cmds); i++) {
        ssd1327_send_cmd(init_cmds[i]);
    }

    ESP_LOGI(TAG, "SSD1327 display powered ON successfully!");
}

static void ssd1327_clear(void)
{
    memset(s_oled_buffer, 0, sizeof(s_oled_buffer));
}

static void ssd1327_draw_pixel(int x, int y, uint8_t gray)
{
    if (x < 0 || x >= SSD1327_WIDTH || y < 0 || y >= SSD1327_HEIGHT) return;
    int idx = y * SSD1327_BYTES_PER_ROW + (x / 2);
    if ((x & 1) == 0) {
        // Pixel chẵn nằm ở 4 bit cao (High nibble)
        s_oled_buffer[idx] = (s_oled_buffer[idx] & 0x0F) | ((gray & 0x0F) << 4);
    } else {
        // Pixel lẻ nằm ở 4 bit thấp (Low nibble)
        s_oled_buffer[idx] = (s_oled_buffer[idx] & 0xF0) | (gray & 0x0F);
    }
}

static void ssd1327_draw_char(int x, int y, char c, uint8_t gray, int scale)
{
    if (c < 32 || c > 126) c = ' ';
    const uint8_t *bitmap = font5x7[c - 32];
    for (int col = 0; col < 5; col++) {
        uint8_t line = bitmap[col];
        for (int row = 0; row < 8; row++) {
            if (line & (1 << row)) {
                if (scale <= 1) {
                    ssd1327_draw_pixel(x + col, y + row, gray);
                } else {
                    for (int dx = 0; dx < scale; dx++) {
                        for (int dy = 0; dy < scale; dy++) {
                            ssd1327_draw_pixel(x + col * scale + dx, y + row * scale + dy, gray);
                        }
                    }
                }
            }
        }
    }
}

static void ssd1327_draw_string(int x, int y, const char *str, uint8_t gray, int scale)
{
    if (!str) return;
    int cur_x = x;
    int char_w = 6 * scale;
    while (*str) {
        if (*str == '\n') {
            y += 8 * scale;
            cur_x = x;
        } else {
            ssd1327_draw_char(cur_x, y, *str, gray, scale);
            cur_x += char_w;
        }
        str++;
    }
}

static void ssd1327_draw_hline(int x, int y, int w, uint8_t gray)
{
    for (int i = 0; i < w; i++) {
        ssd1327_draw_pixel(x + i, y, gray);
    }
}

static void ssd1327_flush(void)
{
    if (!s_oled_detected) return;

    // Thiết lập vùng quét: Column 0..63 (128 pixels), Row 0..127
    ssd1327_send_cmd(0x15);
    ssd1327_send_cmd(0x00);
    ssd1327_send_cmd(0x3F);

    ssd1327_send_cmd(0x75);
    ssd1327_send_cmd(0x00);
    ssd1327_send_cmd(0x7F);

    // Gửi dữ liệu theo các khối 512 bytes (8 dòng) để tối ưu bus I2C, giảm thời gian chiếm dụng
    size_t remaining = sizeof(s_oled_buffer);
    size_t offset = 0;
    while (remaining > 0) {
        size_t chunk = (remaining > 512) ? 512 : remaining;
        ssd1327_send_data(&s_oled_buffer[offset], chunk);
        offset += chunk;
        remaining -= chunk;
    }
}

// =========================================================================
// Buzzer & Button Management
// =========================================================================

static void buzzer_start(void)
{
    gpio_set_level(DISPLAY_BUZZER_GPIO, DISPLAY_BUZZER_ACTIVE_LEVEL);
    s_buzzer_sounding = true;
    s_buzzer_start_time = esp_timer_get_time() / 1000000ULL;
    ESP_LOGI(TAG, "Buzzer ON (Active-Low GPIO %d, Auto-off timeout: %d s)", DISPLAY_BUZZER_GPIO, BUZZER_AUTO_OFF_SEC);
}

static void buzzer_stop(void)
{
    gpio_set_level(DISPLAY_BUZZER_GPIO, !DISPLAY_BUZZER_ACTIVE_LEVEL);
    s_buzzer_sounding = false;
    s_buzzer_start_time = 0;
}

static void IRAM_ATTR gpio_button_isr_handler(void *arg)
{
    int gpio_num = (int)arg;
    BaseType_t high_task_awoken = pdFALSE;
    uint32_t notify_val = (gpio_num == DISPLAY_BTN_BOOT_GPIO) ? NOTIFY_BTN_BOOT : NOTIFY_BTN_SCREEN;

    if (s_display_task_handle != NULL) {
        xTaskNotifyFromISR(s_display_task_handle, notify_val, eSetBits, &high_task_awoken);
        if (high_task_awoken == pdTRUE) {
            portYIELD_FROM_ISR();
        }
    }
}

void display_trigger_alarm(const char *title, bool buzzer)
{
    if (s_display_mutex != NULL) xSemaphoreTake(s_display_mutex, portMAX_DELAY);
    s_alarm_active = true;
    if (title != NULL && title[0] != '\0') {
        strncpy(s_alarm_title, title, sizeof(s_alarm_title) - 1);
        s_alarm_title[sizeof(s_alarm_title) - 1] = '\0';
    } else {
        strncpy(s_alarm_title, "Báo thức", sizeof(s_alarm_title) - 1);
    }

    if (buzzer) {
        buzzer_start();
    }
    if (s_display_mutex != NULL) xSemaphoreGive(s_display_mutex);

    display_render();
    ESP_LOGI(TAG, "ALARM TRIGGERED: '%s' (Buzzer: %s)", s_alarm_title, buzzer ? "YES" : "NO");
}

void display_stop_alarm(void)
{
    if (s_display_mutex != NULL) xSemaphoreTake(s_display_mutex, portMAX_DELAY);
    s_alarm_active = false;
    buzzer_stop();
    if (s_display_mutex != NULL) xSemaphoreGive(s_display_mutex);

    display_render();
    ESP_LOGI(TAG, "Alarm stopped, buzzer dismissed");
}

void display_snooze_alarm(uint8_t minutes)
{
    if (s_display_mutex != NULL) xSemaphoreTake(s_display_mutex, portMAX_DELAY);
    s_alarm_active = false;
    buzzer_stop();
    s_snooze_until_epoch = (uint32_t)time(NULL) + (minutes * 60);
    if (s_display_mutex != NULL) xSemaphoreGive(s_display_mutex);

    ESP_LOGI(TAG, "Alarm snoozed for %u minutes", (unsigned int)minutes);
    display_render();
}

bool display_is_alarm_active(void)
{
    return s_alarm_active;
}

static display_screen_index_t advance_normal_screen(void)
{
    if (s_display_mutex != NULL) xSemaphoreTake(s_display_mutex, portMAX_DELAY);
    if (s_current_screen >= DISPLAY_NORMAL_SCREEN_COUNT) {
        s_current_screen = DISPLAY_SCREEN_CLOCK_TEMP;
    } else {
        s_current_screen = (display_screen_index_t)((s_current_screen + 1) % DISPLAY_NORMAL_SCREEN_COUNT);
    }
    display_screen_index_t next = s_current_screen;
    if (s_display_mutex != NULL) xSemaphoreGive(s_display_mutex);
    return next;
}

void display_set_screen(uint8_t screen_index)
{
    if (screen_index < DISPLAY_SCREEN_COUNT) {
        if (s_display_mutex != NULL) xSemaphoreTake(s_display_mutex, portMAX_DELAY);
        s_current_screen = (display_screen_index_t)screen_index;
        if (s_display_mutex != NULL) xSemaphoreGive(s_display_mutex);
    } else {
        advance_normal_screen();
    }
    display_render();
}

// =========================================================================
// Screen Render Logic (Physical OLED + Serial Virtual Console)
// =========================================================================

static int get_upcoming_schedules(const struct tm *ti, schedule_entry_t *out_entries, int max_out)
{
    return scheduler_get_upcoming_entries(ti, out_entries, max_out);
}

static schedule_entry_t s_render_upcoming[3];

static volatile bool s_banner_frozen = false;

void display_show_banner(const char *line1, const char *line2)
{
    if (s_display_mutex != NULL) xSemaphoreTake(s_display_mutex, portMAX_DELAY);
    s_banner_frozen = true;   // nothing renders over the banner until reboot
    if (s_oled_detected) {
        ssd1327_clear();
        ssd1327_draw_string(4, 40, line1 ? line1 : "", 0xF, 2);
        ssd1327_draw_string(4, 76, line2 ? line2 : "", 0xA, 1);
        ssd1327_flush();
    }
    printf("\n[DISPLAY] %s %s\n", line1 ? line1 : "", line2 ? line2 : "");
    fflush(stdout);
    if (s_display_mutex != NULL) xSemaphoreGive(s_display_mutex);
}

/* Label for the displayed values when their sensor no longer delivers; NULL while current. */
static const char *stale_label(void)
{
    if (!s_temp_valid) return NULL;
    if (sensor_registry_is_faulty(s_latest_id)) return "! SENSOR FAULT";
    if (sensor_registry_is_silent(s_latest_id)) return "! NO SIGNAL";
    return NULL;
}

void display_render(void)
{
    if (s_banner_frozen) return;
    if (s_display_mutex != NULL) xSemaphoreTake(s_display_mutex, portMAX_DELAY);

    char time_str[32] = {0};
    app_rtc_get_formatted_time(time_str, sizeof(time_str));

    time_t now_epoch = time(NULL);
    struct tm ti;
    localtime_r(&now_epoch, &ti);

    static const char *wday_names[] = {"CN", "T2", "T3", "T4", "T5", "T6", "T7"};
    const char *wday = (ti.tm_wday >= 0 && ti.tm_wday <= 6) ? wday_names[ti.tm_wday] : "??";

    bool wifi_ok = wifi_provisioning_is_connected();
    bool wifi_ap = wifi_provisioning_is_softap();
    bool mqtt_ok = mqtt_adapter_is_connected();

    int up_count = 0;
    if (!s_alarm_active && s_current_screen == DISPLAY_SCREEN_UPCOMING_EVENT) {
        up_count = get_upcoming_schedules(&ti, s_render_upcoming, 3);
    }

    // 1. Kết xuất đồ họa lên màn hình OLED vật lý SSD1327 (128x128)
    if (s_oled_detected) {
        ssd1327_clear();

        if (s_alarm_active) {
            // Màn hình cảnh báo Báo thức
            ssd1327_draw_string(14, 8, "! ALARM !", 0xF, 2);
            ssd1327_draw_hline(6, 28, 116, 0xC);
            ssd1327_draw_string(8, 38, s_alarm_title, 0xF, 1);
            ssd1327_draw_string(8, 56, time_str, 0xE, 1);
            ssd1327_draw_hline(6, 78, 116, 0x8);
            ssd1327_draw_string(8, 90, "Btn 2: DISMISS", 0xF, 1);
            ssd1327_draw_string(8, 108, "Btn 1: SNOOZE 9m", 0xB, 1);
        } else {
            switch (s_current_screen) {
                case DISPLAY_SCREEN_CLOCK_TEMP: {
                    // Header Bar (Thứ, ngày/tháng, trạng thái Wi-Fi, MQTT)
                    char header_buf[32];
                    if (supervisor_is_safe_mode()) {
                        snprintf(header_buf, sizeof(header_buf), "SAFE MODE");          // SUP-05
                    } else if (rtc_is_valid()) {
                        snprintf(header_buf, sizeof(header_buf), "%s %02d/%02d", wday, ti.tm_mday, ti.tm_mon + 1);
                    } else {
                        snprintf(header_buf, sizeof(header_buf), "-- --/--");           // RTC-04
                    }
                    ssd1327_draw_string(4, 4, header_buf, 0xC, 1);

                    char net_buf[16];
                    snprintf(net_buf, sizeof(net_buf), "%s %s", wifi_ok ? "WF" : (wifi_ap ? "AP" : "--"), mqtt_ok ? "MQ" : "--");
                    ssd1327_draw_string(88, 4, net_buf, 0xA, 1);
                    ssd1327_draw_hline(0, 16, 128, 0x6);

                    // Đồng hồ lớn chính giữa màn hình (Scale 2)
                    char clock_buf[16];
                    if (rtc_is_valid()) {
                        snprintf(clock_buf, sizeof(clock_buf), "%02d:%02d:%02d", ti.tm_hour, ti.tm_min, ti.tm_sec);
                    } else {
                        snprintf(clock_buf, sizeof(clock_buf), "--:--:--");             // RTC-04: no invented time
                    }
                    ssd1327_draw_string(16, 26, clock_buf, 0xF, 2);

                    ssd1327_draw_hline(0, 48, 128, 0x6);

                    // Thông số Cảm biến Môi trường
                    if (s_temp_valid) {
                        char env_buf[32];
                        snprintf(env_buf, sizeof(env_buf), "Temp: %.1f C", s_latest_temp);
                        ssd1327_draw_string(8, 56, env_buf, 0xE, 1);
                        if (s_latest_has_hum) {
                            snprintf(env_buf, sizeof(env_buf), "Humi: %.1f %%", s_latest_hum);
                        } else {
                            snprintf(env_buf, sizeof(env_buf), "Humi: -- %%");
                        }
                        ssd1327_draw_string(8, 72, env_buf, 0xE, 1);
                        const char *label = stale_label();
                        if (label != NULL) {
                            ssd1327_draw_string(8, 80, label, 0xF, 1);
                        }
                    } else {
                        ssd1327_draw_string(8, 56, "Temp: --.- C", 0x7, 1);
                        ssd1327_draw_string(8, 72, "Humi: --.- %", 0x7, 1);
                    }

                    // Thanh trạng thái dưới cùng & chỉ số trang [SCREEN 1/4]
                    ssd1327_draw_hline(0, 88, 128, 0x5);
                    if (s_snooze_until_epoch > now_epoch) {
                        char snz[24];
                        snprintf(snz, sizeof(snz), "SNOOZE: %lus", (unsigned long)(s_snooze_until_epoch - now_epoch));
                        ssd1327_draw_string(6, 94, snz, 0xD, 1);
                    } else {
                        ssd1327_draw_string(6, 94, "SMART CLOCK EDGE", 0x9, 1);
                    }
                    ssd1327_draw_string(6, 108, "[SCREEN 1/4]", 0x8, 1);
                    break;
                }

                case DISPLAY_SCREEN_UPCOMING_EVENT: {
                    ssd1327_draw_string(4, 4, "UPCOMING EVENTS", 0xF, 1);
                    ssd1327_draw_hline(0, 16, 128, 0x6);
                    if (up_count == 0) {
                        ssd1327_draw_string(6, 46, "No active schedules", 0xA, 1);
                    } else {
                        static const uint8_t row_y[3] = {26, 46, 66};
                        static const uint8_t row_gray[3] = {0xE, 0xC, 0xA};
                        for (int i = 0; i < up_count; i++) {
                            char label[68];
                            if (s_render_upcoming[i].title[0] != '\0') {
                                snprintf(label, sizeof(label), "%s", s_render_upcoming[i].title);
                            } else {
                                snprintf(label, sizeof(label), "%s:%s",
                                         s_render_upcoming[i].target_device_id, s_render_upcoming[i].action_command);
                            }
                            char line_buf[32];
                            snprintf(line_buf, sizeof(line_buf), "%02d:%02d %.13s",
                                     s_render_upcoming[i].hour, s_render_upcoming[i].minute, label);
                            ssd1327_draw_string(6, row_y[i], line_buf, row_gray[i], 1);
                        }
                    }
                    ssd1327_draw_hline(0, 98, 128, 0x4);
                    ssd1327_draw_string(6, 108, "[SCREEN 2/4]", 0x8, 1);
                    break;
                }

                case DISPLAY_SCREEN_DEVICE_STATUS: {
                    ssd1327_draw_string(4, 4, "RELAY STATUS", 0xF, 1);
                    ssd1327_draw_hline(0, 16, 128, 0x6);
                    bool r1 = relay_controller_get_state(1);
                    bool r2 = relay_controller_get_state(2);
                    bool r3 = relay_controller_get_state(3);
                    bool r4 = relay_controller_get_state(4);
                    char buf[32];
                    snprintf(buf, sizeof(buf), "R1 Fan:  %s", r1 ? "ON " : "OFF");
                    ssd1327_draw_string(6, 26, buf, r1 ? 0xF : 0x7, 1);
                    snprintf(buf, sizeof(buf), "R2 Heat: %s", r2 ? "ON " : "OFF");
                    ssd1327_draw_string(6, 44, buf, r2 ? 0xF : 0x7, 1);
                    snprintf(buf, sizeof(buf), "R3 Deh:  %s", r3 ? "ON " : "OFF");
                    ssd1327_draw_string(6, 62, buf, r3 ? 0xF : 0x7, 1);
                    snprintf(buf, sizeof(buf), "R4 Aux:  %s", r4 ? "ON " : "OFF");
                    ssd1327_draw_string(6, 80, buf, r4 ? 0xF : 0x7, 1);
                    ssd1327_draw_hline(0, 98, 128, 0x4);
                    ssd1327_draw_string(6, 108, "[SCREEN 3/4]", 0x8, 1);
                    break;
                }

                case DISPLAY_SCREEN_PAIRING_INFO: {
                    const gateway_config_t *cfg = config_manager_get();
                    const char *gw_id = (cfg && cfg->gateway_id[0] != '\0') ? cfg->gateway_id : "unknown";
                    char buf[24];

                    ssd1327_draw_string(4, 4, "CLOUD PAIRING", 0xF, 1);
                    ssd1327_draw_hline(0, 15, 128, 0x6);

                    snprintf(buf, sizeof(buf), "GW: %.16s", gw_id);
                    ssd1327_draw_string(4, 20, buf, 0xC, 1);

                    ssd1327_draw_string(4, 33, "IMEI:", 0xA, 1);
                    snprintf(buf, sizeof(buf), "%.15s", config_manager_get_imei());
                    ssd1327_draw_string(4, 44, buf, 0xF, 1);

                    ssd1327_draw_hline(0, 58, 128, 0x4);
                    ssd1327_draw_string(4, 64, "PAIRING PIN:", 0xA, 1);
                    snprintf(buf, sizeof(buf), "%.6s", config_manager_get_claim_pin());
                    ssd1327_draw_string(4, 76, buf, 0xF, 2);

                    ssd1327_draw_hline(0, 98, 128, 0x4);
                    ssd1327_draw_string(6, 108, "[SCREEN 4/4]", 0x8, 1);
                    break;
                }

                case DISPLAY_SCREEN_PROVISIONING: {
                    char line_buf[24];
                    ssd1327_draw_string(28, 4, "WI-FI SETUP", 0xF, 1);
                    ssd1327_draw_hline(0, 15, 128, 0x6);
                    ssd1327_draw_string(2, 20, "AP: SmartClock-Setup", 0xE, 1);
                    // WP-02: the password is only ever shown here (physical presence)
                    const gateway_config_t *pcfg = config_manager_get();
                    if (pcfg && pcfg->softap_password[0] != '\0') {
                        ssd1327_draw_string(2, 32, "PW: (user-set)", 0xF, 1);
                    } else {
                        snprintf(line_buf, sizeof(line_buf), "PW: %s", config_manager_get_softap_effective_password());
                        ssd1327_draw_string(2, 32, line_buf, 0xF, 1);
                    }
                    ssd1327_draw_string(2, 44, "IP: 192.168.4.1", 0xF, 1);
                    ssd1327_draw_hline(0, 56, 128, 0x4);
                    snprintf(line_buf, sizeof(line_buf), "IMEI: %s", config_manager_get_imei());
                    ssd1327_draw_string(2, 62, line_buf, 0xE, 1);
                    snprintf(line_buf, sizeof(line_buf), "PIN: %s", config_manager_get_claim_pin());
                    ssd1327_draw_string(2, 76, line_buf, 0xF, 1);
                    ssd1327_draw_hline(0, 90, 128, 0x4);
                    uint32_t left_s = wifi_provisioning_softap_remaining_s();
                    if (left_s > 0) {
                        snprintf(line_buf, sizeof(line_buf), "Open: %lu min left", (unsigned long)((left_s + 59) / 60));
                    } else {
                        snprintf(line_buf, sizeof(line_buf), "%s", wifi_provisioning_is_softap() ? "SoftAP: ON" : "SoftAP: OFF");
                    }
                    ssd1327_draw_string(2, 98, line_buf, 0xA, 1);
                    ssd1327_draw_string(2, 112, "[WIFI SETUP]", 0x8, 1);
                    break;
                }

                default:
                    break;
            }
        }
        ssd1327_flush();
    }

    // 2. Ghi ra Serial Console cho Virtual UI Testing
    if (s_alarm_active) {
        printf("\n==================================================\n");
        printf("               ⚠️  BÁO THỨC ĐANG REO  ⚠️          \n");
        printf("         Tiêu đề : %s\n", s_alarm_title);
        printf("         Thời gian: %s\n", time_str);
        printf("   [Bấm Nút 2 (GPIO 4): TẮT CHUÔNG NGAY]\n");
        printf("   [Bấm Nút 1 (GPIO 0): SNOOZE 9 PHÚT]\n");
        printf("==================================================\n\n");
        fflush(stdout);
        if (s_display_mutex != NULL) xSemaphoreGive(s_display_mutex);
        return;
    }

    switch (s_current_screen) {
        case DISPLAY_SCREEN_CLOCK_TEMP: {
            printf("\n┌──────────────────────────────────────────────┐\n");
            printf("│ [MÀN HÌNH 1/4: ĐỒNG HỒ & MÔI TRƯỜNG]          │\n");
            printf("│ Giờ & Ngày : %02d:%02d:%02d  (%s, %02d/%02d/%04d) │\n",
                   ti.tm_hour, ti.tm_min, ti.tm_sec, wday, ti.tm_mday, ti.tm_mon + 1, ti.tm_year + 1900);
            if (s_temp_valid) {
                if (s_latest_has_hum) {
                    printf("│ Nhiệt & Ẩm : %.1f °C  |  %.1f %%RH              │\n", s_latest_temp, s_latest_hum);
                } else {
                    printf("│ Nhiệt & Ẩm : %.1f °C  |  -- %%RH              │\n", s_latest_temp);
                }
                const char *label = stale_label();
                if (label != NULL) {
                    printf("│ Cảm biến   : %-32s │\n", label);
                }
            } else {
                printf("│ Nhiệt & Ẩm : --.- °C  |  --.- %%RH              │\n");
            }
            printf("│ Mạng       : Wi-Fi: %s  |  MQTT: %s       │\n",
                   wifi_ok ? "● OK " : (wifi_ap ? "◐ AP " : "○ OFF"), mqtt_ok ? "● OK " : "○ OFF");
            if (s_snooze_until_epoch > now_epoch) {
                printf("│ Trạng thái : SNOOZE 9m (còn %lu s)           │\n",
                       (unsigned long)(s_snooze_until_epoch - now_epoch));
            }
            printf("└──────────────────────────────────────────────┘\n");
            break;
        }

        case DISPLAY_SCREEN_UPCOMING_EVENT: {
            printf("\n┌──────────────────────────────────────────────┐\n");
            printf("│ [MÀN HÌNH 2/4: LỊCH BIỂU SẮP TỚI]            │\n");
            printf("│ Hiện tại   : %s                 │\n", time_str);
            printf("│ Sắp tới:                                     │\n");
            if (up_count == 0) {
                printf("│   No active schedules                        │\n");
            } else {
                for (int i = 0; i < up_count; i++) {
                    char label[68];
                    if (s_render_upcoming[i].title[0] != '\0') {
                        snprintf(label, sizeof(label), "%s", s_render_upcoming[i].title);
                    } else {
                        snprintf(label, sizeof(label), "%s:%s",
                                 s_render_upcoming[i].target_device_id, s_render_upcoming[i].action_command);
                    }
                    printf("│   %02d:%02d %-36.36s │\n",
                           s_render_upcoming[i].hour, s_render_upcoming[i].minute, label);
                }
            }
            printf("└──────────────────────────────────────────────┘\n");
            break;
        }

        case DISPLAY_SCREEN_DEVICE_STATUS: {
            bool r1 = relay_controller_get_state(1);
            bool r2 = relay_controller_get_state(2);
            bool r3 = relay_controller_get_state(3);
            bool r4 = relay_controller_get_state(4);

            printf("\n┌──────────────────────────────────────────────┐\n");
            printf("│ [MÀN HÌNH 3/4: TRẠNG THÁI THIẾT BỊ RƠ-LE]     │\n");
            printf("│ Kênh 1 (Quạt làm mát)  : %s (Max 4h)      │\n", r1 ? "[ BẬT - ON ]" : "[ TẮT - OFF]");
            printf("│ Kênh 2 (Máy sưởi nhiệt): %s (Max 30m)     │\n", r2 ? "[ BẬT - ON ]" : "[ TẮT - OFF]");
            printf("│ Kênh 3 (Máy hút ẩm)    : %s (Max 60m)     │\n", r3 ? "[ BẬT - ON ]" : "[ TẮT - OFF]");
            printf("│ Kênh 4 (Đèn phụ trợ)   : %s               │\n", r4 ? "[ BẬT - ON ]" : "[ TẮT - OFF]");
            printf("└──────────────────────────────────────────────┘\n");
            break;
        }

        case DISPLAY_SCREEN_PAIRING_INFO: {
            const gateway_config_t *cfg = config_manager_get();
            const char *gw_id = (cfg && cfg->gateway_id[0] != '\0') ? cfg->gateway_id : "unknown";
            printf("\n┌──────────────────────────────────────────────┐\n");
            printf("│ [MÀN HÌNH 4/4: CLOUD PAIRING (IMEI & PIN)]   │\n");
            printf("│ Gateway ID : %-31.31s │\n", gw_id);
            printf("│ IMEI       : %-31.31s │\n", config_manager_get_imei());
            printf("│ PIN        : %-31.31s │\n", config_manager_get_claim_pin());
            printf("└──────────────────────────────────────────────┘\n");
            break;
        }

        case DISPLAY_SCREEN_PROVISIONING: {
            printf("\n┌──────────────────────────────────────────────┐\n");
            printf("│ [WIFI SETUP: THIẾT LẬP WI-FI SOFTAP]         │\n");
            printf("│ Tiêu đề    : WI-FI SETUP                     │\n");
            printf("│ SoftAP SSID: SmartClock-Setup                │\n");
            printf("│ SoftAP pass: (shown on OLED only)            │\n");
            printf("│ IP truy cập: 192.168.4.1                     │\n");
            printf("│ IMEI       : %-31s │\n", config_manager_get_imei());
            printf("│ PIN        : %-31s │\n", config_manager_get_claim_pin());
            printf("│ Trạng thái : ◐ AP (Đang chờ cấu hình)        │\n");
            printf("└──────────────────────────────────────────────┘\n");
            break;
        }

        default:
            s_current_screen = DISPLAY_SCREEN_CLOCK_TEMP;
            break;
    }
    fflush(stdout);
    if (s_display_mutex != NULL) xSemaphoreGive(s_display_mutex);
}

static void display_task(void *pvParameters)
{
    ESP_LOGI(TAG, "Display task running on Core %d (Priority %d, 1 FPS)",
             xPortGetCoreID(), DISPLAY_TASK_PRIO);

    uint32_t notify_val = 0;
    uint64_t last_btn_boot_time = 0;
    uint64_t last_btn_screen_time = 0;

    while (1) {
        // Đồng bộ thời gian thức dậy chính xác theo microsecond của đồng hồ thực tế (Wall-Clock Phase Locking)
        struct timeval tv;
        gettimeofday(&tv, NULL);
        uint32_t cur_ms_in_sec = (uint32_t)(tv.tv_usec / 1000);
        uint32_t wait_ms = (cur_ms_in_sec < 1000) ? (1000 - cur_ms_in_sec + 20) : 1000;
        if (wait_ms < 30) {
            wait_ms += 1000;
        }

        // Chờ nhận Direct Notification từ ISR nút bấm hoặc timeout đến đúng đầu giây tiếp theo
        BaseType_t notified = xTaskNotifyWait(0, ULONG_MAX, &notify_val, pdMS_TO_TICKS(wait_ms));
        uint64_t now_ms = esp_timer_get_time() / 1000ULL;

        // Báo cáo nhịp tim định kỳ tới Task Supervisor (FSD §4.13.2)
        supervisor_report_heartbeat(TASK_HEARTBEAT_DISPLAY);

        bool rendered_this_tick = false;

        if (notified == pdTRUE && notify_val != 0) {
            // 1. Xử lý Nút 1 (BTN_BOOT, GPIO 0)
            if ((notify_val & NOTIFY_BTN_BOOT) && (now_ms - last_btn_boot_time > 200)) {
                last_btn_boot_time = now_ms;
                if (s_alarm_active) {
                    // Khi chuông đang kêu: Giữ >= 2s -> TẮT CHUÔNG (Dismiss), Nhả nhanh (<2s) -> SNOOZE 9 phút
                    vTaskDelay(pdMS_TO_TICKS(100));
                    int hold_count = 0;
                    while (gpio_get_level(DISPLAY_BTN_BOOT_GPIO) == 0 && hold_count < 20) {
                        vTaskDelay(pdMS_TO_TICKS(100));
                        hold_count++;
                        supervisor_report_heartbeat(TASK_HEARTBEAT_DISPLAY);
                    }
                    if (hold_count >= 20) {
                        ESP_LOGI(TAG, "BTN_BOOT held >= 2s during alarm -> DISMISS ALARM (Tắt chuông)");
                        display_stop_alarm();
                    } else {
                        ESP_LOGI(TAG, "BTN_BOOT short click (<2s) during alarm -> SNOOZE 9m (Báo lại sau 9 phút)");
                        display_snooze_alarm(9);
                    }
                    rendered_this_tick = true;
                } else {
                    // Khi bình thường: chống dội 25ms rồi kiểm tra nhấn giữ >= 5s (5000ms) để Factory Reset toàn diện
                    vTaskDelay(pdMS_TO_TICKS(25));
                    if (gpio_get_level(DISPLAY_BTN_BOOT_GPIO) == 0) {
                        ESP_LOGI(TAG, "BTN_BOOT pressed. Checking if held continuously for 5s...");
                        int count_sec = 0;
                        while (gpio_get_level(DISPLAY_BTN_BOOT_GPIO) == 0 && count_sec < 50) {
                            vTaskDelay(pdMS_TO_TICKS(100));
                            count_sec++;
                            supervisor_report_heartbeat(TASK_HEARTBEAT_DISPLAY);
                        }
                        last_btn_boot_time = esp_timer_get_time() / 1000ULL;
                        if (count_sec >= 50) {
                            ESP_LOGW(TAG, "BTN_BOOT held >= 5s! Factory Reset: Wiping all user data, Wi-Fi credentials, rules, schedules, and rotating Claim PIN...");
                            buzzer_start();
                            vTaskDelay(pdMS_TO_TICKS(400));
                            buzzer_stop();

                            supervisor_factory_reset("button");   // WP-07: OLED + wipe + reboot, never returns
                        } else {
                            // Nhấn nhả nhanh: Luân chuyển 4 trang màn hình OLED (1/4 -> 2/4 -> 3/4 -> 4/4 -> 1/4)
                            display_screen_index_t next = advance_normal_screen();
                            display_render();
                            rendered_this_tick = true;
                            ESP_LOGI(TAG, "BTN_BOOT clicked -> Switched to Screen #%d (%d/%d)",
                                     next, (int)next + 1, DISPLAY_NORMAL_SCREEN_COUNT);
                        }
                    }
                }
            }

            // 2. Xử lý Nút 2 (BTN_SCREEN_NEXT, GPIO 4 - High-level active)
            if ((notify_val & NOTIFY_BTN_SCREEN) && (now_ms - last_btn_screen_time > 200)) {
                vTaskDelay(pdMS_TO_TICKS(25));
                if (gpio_get_level(DISPLAY_BTN_SCREEN_GPIO) == 1) {
                    last_btn_screen_time = esp_timer_get_time() / 1000ULL;
                    if (s_alarm_active) {
                        // Khi chuông đang kêu: Nhấn nhanh (<500ms) -> TẮT CHUÔNG NGAY (DISMISS, FSD §4.9.4 & M13)
                        ESP_LOGI(TAG, "Button 2 pressed during alarm -> DISMISS ALARM IMMEDIATELY");
                        display_stop_alarm();
                        event_bus_post(EVT_BUTTON_ALARM_STOP, NULL, 0, false);
                        rendered_this_tick = true;
                    } else {
                        // Khi bình thường: Gửi EVT_BUTTON_SCREEN_NEXT (on_screen_next tăng đúng +1 trang mod DISPLAY_NORMAL_SCREEN_COUNT)
                        if (event_bus_post(EVT_BUTTON_SCREEN_NEXT, NULL, 0, false) != pdTRUE) {
                            display_screen_index_t next = advance_normal_screen();
                            display_render();
                            ESP_LOGI(TAG, "Button 2 pressed -> Switched to Screen #%d (%d/%d)",
                                     next, (int)next + 1, DISPLAY_NORMAL_SCREEN_COUNT);
                        }
                        rendered_this_tick = true;
                    }
                }
            }
        }

        // Tự ngắt còi buzzer nếu kêu liên tục vượt quá 60 giây (FSD §4.9.6)
        if (s_buzzer_sounding && s_buzzer_start_time > 0) {
            uint64_t now_s = esp_timer_get_time() / 1000000ULL;
            if (now_s - s_buzzer_start_time >= BUZZER_AUTO_OFF_SEC) {
                ESP_LOGW(TAG, "Buzzer exceeded %d s continuous ringing! Auto-stopping buzzer.", BUZZER_AUTO_OFF_SEC);
                buzzer_stop();
            }
        }

        // Kiểm tra hết hạn Snooze để kích hoạt lại chuông
        if (!s_alarm_active && s_snooze_until_epoch > 0) {
            if ((uint32_t)time(NULL) >= s_snooze_until_epoch) {
                s_snooze_until_epoch = 0;
                display_trigger_alarm(s_alarm_title, true);
                rendered_this_tick = true;
            }
        }

        // Cập nhật kết xuất màn hình định kỳ 1 giây
        if (!rendered_this_tick) {
            display_render();
        }
    }
}

// Event Bus Callback Handlers
static void on_alarm_triggered(const gateway_event_t *evt)
{
    if (evt != NULL && evt->data != NULL && evt->len >= sizeof(alarm_event_t)) {
        const alarm_event_t *alarm = (const alarm_event_t *)evt->data;
        display_trigger_alarm(alarm->title, alarm->buzzer);
    } else {
        display_trigger_alarm("Báo thức hệ thống", true);
    }
}

static void on_alarm_stop(const gateway_event_t *evt)
{
    (void)evt;
    display_stop_alarm();
}

static void on_screen_next(const gateway_event_t *evt)
{
    (void)evt;
    display_screen_index_t next = advance_normal_screen();
    ESP_LOGI(TAG, "Button 2 (EVT_BUTTON_SCREEN_NEXT) -> Switched to Screen #%d (%d/%d)",
             next, (int)next + 1, DISPLAY_NORMAL_SCREEN_COUNT);
    display_render();
}

static void on_display_update_request(const gateway_event_t *evt)
{
    (void)evt;
    display_render();
}

static void on_ble_device_data(const gateway_event_t *evt)
{
    if (evt != NULL && evt->data != NULL && evt->len >= sizeof(ble_telemetry_t)) {
        const ble_telemetry_t *telem = (const ble_telemetry_t *)evt->data;
        s_latest_temp = telem->temperature;
        s_latest_has_hum = telem->has_humidity;
        s_latest_hum = telem->has_humidity ? telem->humidity : 0.0f;
        s_temp_valid = telem->valid;
        strncpy(s_latest_id, telem->device_id, sizeof(s_latest_id) - 1);
    }
}

static void on_relay_state_changed(const gateway_event_t *evt)
{
    (void)evt;
    // Cập nhật màn hình nếu đang ở trang xem trạng thái thiết bị
    if (s_current_screen == DISPLAY_SCREEN_DEVICE_STATUS) {
        display_render();
    }
}

static void on_wifi_connected_display(const gateway_event_t *evt)
{
    (void)evt;
    if (s_current_screen == DISPLAY_SCREEN_PROVISIONING) {
        ESP_LOGI(TAG, "Wi-Fi Station connected -> Auto-transitioning from Provisioning to Clock/Temp screen (FR-DISP-02)");
        s_current_screen = DISPLAY_SCREEN_CLOCK_TEMP;
        display_render();
    }
}

static void on_provisioning_started_display(const gateway_event_t *evt)
{
    (void)evt;
    if (wifi_provisioning_softap_remaining_s() > 0 || !wifi_provisioning_is_connected()) {
        s_current_screen = DISPLAY_SCREEN_PROVISIONING;
        display_render();
    }
}

static void on_wifi_credentials_received_display(const gateway_event_t *evt)
{
    (void)evt;
    if (s_current_screen == DISPLAY_SCREEN_PROVISIONING) {
        ESP_LOGI(TAG, "Wi-Fi credentials / password configured -> Auto-transitioning to Clock screen");
        s_current_screen = DISPLAY_SCREEN_CLOCK_TEMP;
        display_render();
    }
}

void display_init(void)
{
    ESP_LOGI(TAG, "Initializing Display Subsystem (SSD1327 OLED + Buzzer + Buttons)...");

    if (s_display_mutex == NULL) {
        s_display_mutex = xSemaphoreCreateMutex();
    }

    // 1. Khởi tạo Buzzer Digital Active-Low (HIGH = Tắt, LOW = Kêu)
    gpio_set_level(DISPLAY_BUZZER_GPIO, !DISPLAY_BUZZER_ACTIVE_LEVEL);
    gpio_config_t buz_conf = {
        .pin_bit_mask = (1ULL << DISPLAY_BUZZER_GPIO),
        .mode = GPIO_MODE_OUTPUT,
        .pull_up_en = GPIO_PULLUP_ENABLE,
        .pull_down_en = GPIO_PULLDOWN_DISABLE,
        .intr_type = GPIO_INTR_DISABLE,
    };
    gpio_config(&buz_conf);
    buzzer_stop();

    // 2a. Khởi tạo Nút BOOT GPIO 0 (Pull-up, ngắt cạnh xuống - Active-Low)
    gpio_config_t btn_boot_conf = {
        .pin_bit_mask = (1ULL << DISPLAY_BTN_BOOT_GPIO),
        .mode = GPIO_MODE_INPUT,
        .pull_up_en = GPIO_PULLUP_ENABLE,
        .pull_down_en = GPIO_PULLDOWN_DISABLE,
        .intr_type = GPIO_INTR_NEGEDGE,
    };
    gpio_config(&btn_boot_conf);

    // 2b. Khởi tạo Nút Screen GPIO 4 (Pull-down, ngắt cạnh lên - Active-High)
    gpio_config_t btn_screen_conf = {
        .pin_bit_mask = (1ULL << DISPLAY_BTN_SCREEN_GPIO),
        .mode = GPIO_MODE_INPUT,
        .pull_up_en = GPIO_PULLUP_DISABLE,
        .pull_down_en = GPIO_PULLDOWN_ENABLE,
        .intr_type = GPIO_INTR_POSEDGE,
    };
    gpio_config(&btn_screen_conf);

    gpio_install_isr_service(0);
    gpio_isr_handler_add(DISPLAY_BTN_BOOT_GPIO, gpio_button_isr_handler, (void *)DISPLAY_BTN_BOOT_GPIO);
    gpio_isr_handler_add(DISPLAY_BTN_SCREEN_GPIO, gpio_button_isr_handler, (void *)DISPLAY_BTN_SCREEN_GPIO);

    // 3. Kiểm tra kết nối phần cứng OLED SSD1327 qua I2C0 (0x3C)
    i2c_cmd_handle_t cmd = i2c_cmd_link_create();
    i2c_master_start(cmd);
    i2c_master_write_byte(cmd, (DISPLAY_I2C_ADDR << 1) | I2C_MASTER_WRITE, true);
    i2c_master_stop(cmd);
    esp_err_t ret = i2c_master_cmd_begin(DISPLAY_I2C_PORT, cmd, pdMS_TO_TICKS(50));
    i2c_cmd_link_delete(cmd);

    if (ret == ESP_OK) {
        s_oled_detected = true;
        ESP_LOGI(TAG, "OLED SSD1327 detected at I2C address 0x%02X", DISPLAY_I2C_ADDR);
        // Khởi tạo phần cứng màn hình vật lý SSD1327 MSP1503
        ssd1327_init_hardware();
    } else {
        s_oled_detected = false;
        ESP_LOGW(TAG, "OLED SSD1327 not detected at I2C 0x%02X (using virtual UI display)", DISPLAY_I2C_ADDR);
    }

    // 4. Đăng ký các Handler trên Event Bus
    event_bus_register_handler(EVT_SCHEDULE_ALARM_TRIGGERED, on_alarm_triggered);
    event_bus_register_handler(EVT_BUTTON_ALARM_STOP, on_alarm_stop);
    event_bus_register_handler(EVT_BUTTON_SCREEN_NEXT, on_screen_next);
    event_bus_register_handler(EVT_DISPLAY_UPDATE_REQUEST, on_display_update_request);
    event_bus_register_handler(EVT_CONFIG_UPDATED_FROM_CLOUD, on_display_update_request);
    event_bus_register_handler(EVT_BLE_DEVICE_DATA, on_ble_device_data);
    event_bus_register_handler(EVT_RELAY_STATE_CHANGED, on_relay_state_changed);
    event_bus_register_handler(EVT_WIFI_CONNECTED, on_wifi_connected_display);
    event_bus_register_handler(EVT_WIFI_CREDENTIALS_RECEIVED, on_wifi_credentials_received_display);
    event_bus_register_handler(EVT_WIFI_PROVISIONING_STARTED, on_provisioning_started_display);

    // FSD v1.7 §4.9 DI-07 & FR-DISP-02: Nếu chưa kết nối Wi-Fi Station và chưa có mật khẩu/cấu hình, mặc định hiển thị trang Provisioning
    const gateway_config_t *cfg = config_manager_get();
    bool has_creds = (cfg && (cfg->wifi_ssid[0] != '\0' || cfg->saved_wifi_count > 0));
    if (!wifi_provisioning_is_connected() && !has_creds) {
        s_current_screen = DISPLAY_SCREEN_PROVISIONING;
    } else {
        s_current_screen = DISPLAY_SCREEN_CLOCK_TEMP;
    }

    // 5. Đạt chuẩn KPI-BOOT-01: Vẽ màn hình ngay lập tức (<1.5s độc lập mạng)
    display_render();

    // 6. Tạo Task Display trên Core 0, Priority 3, Stack 5120 (FSD §4.9.4 & §4.14)
    xTaskCreatePinnedToCore(
        display_task,
        "display_task",
        5120,
        NULL,
        DISPLAY_TASK_PRIO,
        &s_display_task_handle,
        DISPLAY_TASK_CORE
    );

    ESP_LOGI(TAG, "Display Subsystem initialized successfully (Physical OLED + Direct Notification enabled)");
}

float display_get_latest_temp(void)
{
    return s_latest_temp;
}

/* Returns NAN when the latest reading carried no humidity (TASK-006). */
float display_get_latest_hum(void)
{
    return s_latest_has_hum ? s_latest_hum : NAN;
}

bool display_get_latest_valid(void)
{
    return s_temp_valid;
}

bool display_latest_is_current(void)
{
    return s_temp_valid && stale_label() == NULL;
}

