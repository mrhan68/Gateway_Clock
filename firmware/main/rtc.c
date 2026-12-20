#include "rtc.h"
#include <stdio.h>
#include <string.h>
#include <sys/time.h>
#include "esp_log.h"
#include "esp_sntp.h"
#include "driver/i2c.h"
#include "event_bus.h"
#include "esp_timer.h"
#include "esp_random.h"
#include "rtc_tz.h"

static const char *TAG = "APP_RTC";

#define I2C_MASTER_SDA_IO      8
#define I2C_MASTER_SCL_IO      9
#define I2C_MASTER_FREQ_HZ     400000
#define I2C_MASTER_PORT        I2C_NUM_0
#define DS3231_I2C_ADDR        0x68

static bool s_ds3231_present = false;
static bool s_ntp_initialized = false;

// FSD RTC-03: explicit trust flag. Set only by RTC-01 (DS3231 with a sane year),
// a successful NTP sync (RTC-05), or a manual set (CLI / POST /api/time).
static volatile bool s_time_trusted = false;

// FSD RTC-05: periodic re-sync every 24 h ± 10 min
#define NTP_RESYNC_PERIOD_US   (24LL * 3600LL * 1000000LL)
#define NTP_RESYNC_JITTER_US   (10LL * 60LL * 1000000LL)
static esp_timer_handle_t s_ntp_resync_timer = NULL;

static void ntp_resync_cb(void *arg)
{
    (void)arg;
    ESP_LOGI(TAG, "[RTC] 24 h NTP re-sync (RTC-05)");
    app_rtc_sync_from_ntp_and_save();
}

static void schedule_ntp_resync(void)
{
    if (s_ntp_resync_timer == NULL) {
        const esp_timer_create_args_t args = { .callback = ntp_resync_cb, .name = "ntp_resync" };
        if (esp_timer_create(&args, &s_ntp_resync_timer) != ESP_OK) return;
    }
    int64_t jitter = (int64_t)(esp_random() % (uint32_t)(2 * NTP_RESYNC_JITTER_US / 1000000LL)) * 1000000LL
                     - NTP_RESYNC_JITTER_US;
    esp_timer_stop(s_ntp_resync_timer);
    esp_timer_start_once(s_ntp_resync_timer, (uint64_t)(NTP_RESYNC_PERIOD_US + jitter));
}

// BCD conversion helpers
/** Raw read of registers 0x00..0x06. Conversion lives in rtc_tz.c (host-tested). */
static bool ds3231_read_regs(uint8_t regs[7])
{
    if (!s_ds3231_present) return false;
    uint8_t reg = 0x00;
    i2c_cmd_handle_t cmd = i2c_cmd_link_create();
    i2c_master_start(cmd);
    i2c_master_write_byte(cmd, (DS3231_I2C_ADDR << 1) | I2C_MASTER_WRITE, true);
    i2c_master_write_byte(cmd, reg, true);
    i2c_master_start(cmd);
    i2c_master_write_byte(cmd, (DS3231_I2C_ADDR << 1) | I2C_MASTER_READ, true);
    i2c_master_read(cmd, regs, 6, I2C_MASTER_ACK);
    i2c_master_read_byte(cmd, &regs[6], I2C_MASTER_NACK);
    i2c_master_stop(cmd);
    esp_err_t ret = i2c_master_cmd_begin(I2C_MASTER_PORT, cmd, pdMS_TO_TICKS(50));
    i2c_cmd_link_delete(cmd);
    return ret == ESP_OK;
}

/** RTC-01: the DS3231 always holds UTC (flag in the month register), whatever the TZ. */
static bool ds3231_write_epoch(time_t epoch_utc)
{
    if (!s_ds3231_present) return false;
    uint8_t data[8];
    data[0] = 0x00;   // register pointer
    rtc_ds3231_encode(epoch_utc, &data[1]);
    i2c_cmd_handle_t cmd = i2c_cmd_link_create();
    i2c_master_start(cmd);
    i2c_master_write_byte(cmd, (DS3231_I2C_ADDR << 1) | I2C_MASTER_WRITE, true);
    i2c_master_write(cmd, data, 8, true);
    i2c_master_stop(cmd);
    esp_err_t ret = i2c_master_cmd_begin(I2C_MASTER_PORT, cmd, pdMS_TO_TICKS(50));
    i2c_cmd_link_delete(cmd);
    return ret == ESP_OK;
}

bool app_rtc_set_time(const struct tm *timeinfo)
{
    if (!timeinfo) return false;

    struct tm ti = *timeinfo;
    time_t epoch = mktime(&ti);
    if (epoch != (time_t)-1) {
        struct timeval tv = { .tv_sec = epoch, .tv_usec = 0 };
        settimeofday(&tv, NULL);
    }

    if (s_ds3231_present && epoch != (time_t)-1 && ds3231_write_epoch(epoch)) {
        ESP_LOGI(TAG, "[RTC] Written to DS3231 (UTC): local %04d-%02d-%02d %02d:%02d:%02d",
                 ti.tm_year + 1900, ti.tm_mon + 1, ti.tm_mday, ti.tm_hour, ti.tm_min, ti.tm_sec);
    }
    s_time_trusted = true;   // RTC-03: manual set
    event_bus_post(EVT_TIME_SYNCED, NULL, 0, false);
    return true;
}

static void time_sync_notification_cb(struct timeval *tv)
{
    (void)tv;
    time_t now = time(NULL);
    struct tm timeinfo;
    localtime_r(&now, &timeinfo);
    char strftime_buf[64];
    strftime(strftime_buf, sizeof(strftime_buf), "%Y-%m-%d %H:%M:%S", &timeinfo);
    ESP_LOGI(TAG, "[RTC] NTP Time synchronized successfully: %s", strftime_buf);

    if (s_ds3231_present) {
        ds3231_write_epoch(now);
        ESP_LOGI(TAG, "[RTC] Saved NTP synchronized time into DS3231 (UTC).");
    }

    s_time_trusted = true;   // RTC-03/RTC-05
    event_bus_post(EVT_TIME_SYNCED, NULL, 0, false);

    // Stop SNTP between syncs (no background UDP), re-sync in 24 h ± 10 min (RTC-05)
    esp_sntp_stop();
    s_ntp_initialized = false;
    schedule_ntp_resync();
    ESP_LOGI(TAG, "[RTC] SNTP stopped; next sync in ~24 h");
}

static void on_wifi_connected(const gateway_event_t *evt)
{
    (void)evt;
    ESP_LOGI(TAG, "Wi-Fi connection detected on Event Bus. Triggering NTP sync...");
    app_rtc_sync_from_ntp_and_save();
}

void app_rtc_init(void)
{
    app_rtc_set_timezone("ICT-7");

    i2c_config_t conf = {
        .mode = I2C_MODE_MASTER,
        .sda_io_num = I2C_MASTER_SDA_IO,
        .sda_pullup_en = GPIO_PULLUP_ENABLE,
        .scl_io_num = I2C_MASTER_SCL_IO,
        .scl_pullup_en = GPIO_PULLUP_ENABLE,
        .master.clk_speed = I2C_MASTER_FREQ_HZ,
    };
    esp_err_t err = i2c_param_config(I2C_MASTER_PORT, &conf);
    if (err == ESP_OK) {
        err = i2c_driver_install(I2C_MASTER_PORT, conf.mode, 0, 0, 0);
    }

    if (err == ESP_OK || err == ESP_ERR_INVALID_STATE) {
        i2c_cmd_handle_t cmd = i2c_cmd_link_create();
        i2c_master_start(cmd);
        i2c_master_write_byte(cmd, (DS3231_I2C_ADDR << 1) | I2C_MASTER_WRITE, true);
        i2c_master_stop(cmd);
        esp_err_t probe_err = i2c_master_cmd_begin(I2C_MASTER_PORT, cmd, pdMS_TO_TICKS(50));
        i2c_cmd_link_delete(cmd);

        if (probe_err == ESP_OK) {
            s_ds3231_present = true;
            ESP_LOGI(TAG, "[RTC] DS3231 RTC hardware found at I2C address 0x%02X", DS3231_I2C_ADDR);

            // RTC-01/RTC-02: registers hold UTC; legacy (flag clear) = ICT-7 wall time, migrated once
            uint8_t regs[7];
            time_t hw_epoch = 0;
            bool was_utc = false;
            if (ds3231_read_regs(regs)) {
                if (rtc_ds3231_decode(regs, &hw_epoch, &was_utc)) {
                    struct timeval tv = { .tv_sec = hw_epoch, .tv_usec = 0 };
                    settimeofday(&tv, NULL);
                    s_time_trusted = true;   // RTC-01
                    struct tm lt;
                    localtime_r(&hw_epoch, &lt);
                    ESP_LOGI(TAG, "[RTC] Restored time from DS3231 (%s): %04d-%02d-%02d %02d:%02d:%02d",
                             was_utc ? "UTC" : "legacy ICT-7", lt.tm_year + 1900, lt.tm_mon + 1, lt.tm_mday,
                             lt.tm_hour, lt.tm_min, lt.tm_sec);
                    if (!was_utc && ds3231_write_epoch(hw_epoch)) {
                        ESP_LOGW(TAG, "[RTC] DS3231 migrated to UTC storage");
                    }
                } else {
                    // RTC-02: never invent a date. Time stays untrusted until NTP or a manual set.
                    ESP_LOGW(TAG, "[RTC] DS3231 lost time (year 20%02x): clock UNTRUSTED until NTP / manual set",
                             regs[6]);
                }
            }
        } else {
            s_ds3231_present = false;
            ESP_LOGW(TAG, "[RTC] DS3231 not detected on I2C (bare-board mode), falling back to system SNTP clock.");
        }
    } else {
        s_ds3231_present = false;
        ESP_LOGW(TAG, "[RTC] I2C driver install failed. Bare-board mode.");
    }

    event_bus_register_handler(EVT_WIFI_CONNECTED, on_wifi_connected);
}

time_t app_rtc_get_time(void)
{
    return time(NULL);
}

bool app_rtc_sync_from_ntp_and_save(void)
{
    if (!s_ntp_initialized) {
        ESP_LOGI(TAG, "Initializing SNTP client (server: pool.ntp.org)...");
        esp_sntp_setoperatingmode(SNTP_OPMODE_POLL);
        esp_sntp_setservername(0, "pool.ntp.org");
        esp_sntp_setservername(1, "time.google.com");
        esp_sntp_set_time_sync_notification_cb(time_sync_notification_cb);
        esp_sntp_init();
        s_ntp_initialized = true;
    } else {
        ESP_LOGI(TAG, "Restarting SNTP sync cycle...");
        esp_sntp_restart();
    }
    return true;
}

bool app_rtc_set_timezone(const char *tz_string)
{
    const char *posix = rtc_tz_to_posix(tz_string);
    if (posix == NULL) {
        // RTC-06: unknown zone → keep the current one
        ESP_LOGE(TAG, "Timezone '%s' rejected (not in FSD §4.2.3 table); keeping '%s'",
                 tz_string ? tz_string : "(null)", getenv("TZ") ? getenv("TZ") : "?");
        return false;
    }
    setenv("TZ", posix, 1);
    tzset();
    ESP_LOGI(TAG, "System Timezone set to '%s'", posix);
    return true;
}

void app_rtc_get_formatted_time(char *buf, size_t max_len)
{
    time_t now = app_rtc_get_time();
    struct tm timeinfo;
    localtime_r(&now, &timeinfo);
    strftime(buf, max_len, "%Y-%m-%d %H:%M:%S", &timeinfo);
}

bool rtc_is_valid(void)
{
    return s_time_trusted;   // RTC-03: explicit flag, not inferred from the year
}

void app_rtc_invalidate(void)
{
    if (s_ntp_resync_timer != NULL) {
        esp_timer_stop(s_ntp_resync_timer);
    }

    if (s_ds3231_present) {
        // Write 2000-01-01 00:00:00 with month bit 7 (RTC_DS3231_UTC_FLAG) cleared
        uint8_t data[8] = { 0x00, 0x00, 0x00, 0x00, 0x07, 0x01, 0x01, 0x00 };
        i2c_cmd_handle_t cmd = i2c_cmd_link_create();
        i2c_master_start(cmd);
        i2c_master_write_byte(cmd, (DS3231_I2C_ADDR << 1) | I2C_MASTER_WRITE, true);
        i2c_master_write(cmd, data, 8, true);
        i2c_master_stop(cmd);
        esp_err_t ret = i2c_master_cmd_begin(I2C_MASTER_PORT, cmd, pdMS_TO_TICKS(50));
        i2c_cmd_link_delete(cmd);
        if (ret != ESP_OK) {
            ESP_LOGW(TAG, "[RTC] Failed to write invalidated time to DS3231 (err=0x%x)", ret);
        }
    }

    s_time_trusted = false;
    struct timeval tv = { .tv_sec = 0, .tv_usec = 0 };
    settimeofday(&tv, NULL);
    ESP_LOGW(TAG, "[RTC] Clock invalidated (DS3231 year=2000, UTC flag cleared, s_time_trusted=false, epoch=0)");
}
