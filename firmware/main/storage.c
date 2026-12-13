#include "storage.h"
#include <stdio.h>
#include <string.h>
#include <stdlib.h>
#include <sys/stat.h>
#include "esp_log.h"
#include "esp_spiffs.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include <unistd.h>
#include "event_bus.h"
#include "storage_ab.h"

static const char *TAG = "STORAGE";

static bool s_mounted = false;
static SemaphoreHandle_t s_storage_mutex = NULL;

bool storage_is_mounted(void)
{
    return s_mounted;
}

/**
 * FSD ST-02/ST-04/ST-05: single write path for configuration files (A/B + CRC).
 */
bool storage_save(const char *name, const char *json)
{
    if (!s_mounted || !name || !json) return false;
    if (s_storage_mutex) xSemaphoreTake(s_storage_mutex, portMAX_DELAY);
    storage_ab_result_t r = storage_ab_save(SPIFFS_BASE_PATH, name, json, strlen(json));
    if (s_storage_mutex) xSemaphoreGive(s_storage_mutex);

    if (r == STORAGE_AB_WRITTEN) {
        ESP_LOGI(TAG, "[STORAGE] %s: saved (%u bytes)", name, (unsigned)strlen(json));
    } else if (r == STORAGE_AB_UNCHANGED) {
        ESP_LOGD(TAG, "[STORAGE] %s: unchanged, write skipped", name);
    } else {
        ESP_LOGE(TAG, "[STORAGE] %s: save FAILED (%d), previous copy kept", name, (int)r);
    }
    return r == STORAGE_AB_WRITTEN || r == STORAGE_AB_UNCHANGED;
}

/** Reads a whole small file into a malloc'd buffer (legacy import only). */
static char *read_legacy_file(const char *path)
{
    FILE *f = fopen(path, "r");
    if (!f) return NULL;
    fseek(f, 0, SEEK_END);
    long sz = ftell(f);
    fseek(f, 0, SEEK_SET);
    if (sz <= 0 || sz > STORAGE_AB_MAX_PAYLOAD) { fclose(f); return NULL; }
    char *buf = (char *)malloc((size_t)sz + 1);
    if (!buf) { fclose(f); return NULL; }
    size_t rd = fread(buf, 1, (size_t)sz, f);
    fclose(f);
    buf[rd] = '\0';
    return buf;
}

/**
 * FSD ST-03 + ST-09 migration: returns the newest valid A/B copy of `name`.
 * If none exists, imports the first readable legacy file (old /sdcard/X.json or /spiffs/X.json)
 * once, saves it as A/B, and renames every legacy file to "<path>.imported".
 */
char *storage_load(const char *name, const char *const legacy_paths[], int legacy_count)
{
    if (!s_mounted || !name) return NULL;

    if (s_storage_mutex) xSemaphoreTake(s_storage_mutex, portMAX_DELAY);
    uint32_t seq = 0;
    char *data = storage_ab_load(SPIFFS_BASE_PATH, name, NULL, &seq);
    if (s_storage_mutex) xSemaphoreGive(s_storage_mutex);
    if (data) {
        ESP_LOGI(TAG, "[STORAGE] %s: loaded copy seq=%lu", name, (unsigned long)seq);
        return data;
    }

    for (int i = 0; i < legacy_count && !data; i++) {
        if (legacy_paths[i]) data = read_legacy_file(legacy_paths[i]);
        if (data) ESP_LOGW(TAG, "[STORAGE] %s: importing legacy file %s (ST-09)", name, legacy_paths[i]);
    }
    if (data) {
        storage_save(name, data);
        for (int i = 0; i < legacy_count; i++) {
            if (!legacy_paths[i]) continue;
            char to[96];
            snprintf(to, sizeof(to), "%s.imported", legacy_paths[i]);
            unlink(to);
            if (rename(legacy_paths[i], to) == 0) {
                ESP_LOGW(TAG, "[STORAGE] %s -> %s", legacy_paths[i], to);
            }
        }
        return data;
    }

    ESP_LOGW(TAG, "[STORAGE] %s: no valid copy", name);
    return NULL;
}

void storage_remove(const char *name)
{
    if (!name) return;
    if (s_storage_mutex) xSemaphoreTake(s_storage_mutex, portMAX_DELAY);
    storage_ab_remove(SPIFFS_BASE_PATH, name);
    if (s_storage_mutex) xSemaphoreGive(s_storage_mutex);
}

void storage_init(void)
{
    ESP_LOGI(TAG, "Mounting SPIFFS partition '%s' at '%s'...", SPIFFS_PARTITION_LABEL, SPIFFS_BASE_PATH);

    if (s_storage_mutex == NULL) {
        s_storage_mutex = xSemaphoreCreateMutex();
    }

    esp_vfs_spiffs_conf_t conf = {
        .base_path = SPIFFS_BASE_PATH,
        .partition_label = SPIFFS_PARTITION_LABEL,
        .max_files = 5,
        .format_if_mount_failed = true
    };

    esp_err_t ret = esp_vfs_spiffs_register(&conf);
    if (ret != ESP_OK) {
        if (ret == ESP_FAIL) {
            ESP_LOGE(TAG, "Failed to mount or format SPIFFS filesystem");
        } else if (ret == ESP_ERR_NOT_FOUND) {
            ESP_LOGE(TAG, "Failed to find SPIFFS partition '%s'", SPIFFS_PARTITION_LABEL);
        } else {
            ESP_LOGE(TAG, "Failed to initialize SPIFFS (%s)", esp_err_to_name(ret));
        }
        s_mounted = false;
        return;
    }

    size_t total = 0, used = 0;
    ret = esp_spiffs_info(SPIFFS_PARTITION_LABEL, &total, &used);
    if (ret == ESP_OK) {
        ESP_LOGI(TAG, "SPIFFS mounted successfully! Total: %d KB, Used: %d KB", (int)(total / 1024), (int)(used / 1024));
        s_mounted = true;
    } else {
        ESP_LOGW(TAG, "Failed to get SPIFFS partition information (%s)", esp_err_to_name(ret));
        s_mounted = true;
    }

    ESP_LOGI(TAG, "Storage subsystem initialized successfully");
}
