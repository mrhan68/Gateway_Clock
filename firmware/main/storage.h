#ifndef STORAGE_H
#define STORAGE_H

#include <stdbool.h>
#include <stddef.h>
#include "esp_err.h"

#ifdef __cplusplus
extern "C" {
#endif

#define SPIFFS_BASE_PATH         "/spiffs"
#define SPIFFS_PARTITION_LABEL   "storage"

#define STORAGE_CONFIG_PATH      "/spiffs/config.json"

/** Logical configuration file names (each stored as /spiffs/<name>.a and .b — FSD ST-02). */
#define STORAGE_NAME_RULES     "rules"
#define STORAGE_NAME_SCHEDULE  "schedule"
#define STORAGE_NAME_DEVICES   "devices"

/**
 * @brief Khởi tạo phân vùng SPIFFS tại /spiffs (FSD §4.3 ST-01)
 */
void storage_init(void);

/**
 * @brief FSD ST-05: the only way to persist a configuration file. A/B + CRC, skips identical content.
 * @return true when the content is durably stored (written or already identical).
 */
bool storage_save(const char *name, const char *json);

/**
 * @brief FSD ST-03: newest valid copy (caller frees), or NULL when none is valid.
 * When no A/B copy exists, imports the first readable legacy path once (ST-09) and renames
 * all legacy paths to "*.imported".
 */
char *storage_load(const char *name, const char *const legacy_paths[], int legacy_count);

/** Removes both copies of a configuration file (factory reset). */
void storage_remove(const char *name);

/**
 * @brief Kiểm tra xem phân vùng SPIFFS đã được mount thành công chưa
 */
bool storage_is_mounted(void);

#ifdef __cplusplus
}
#endif

#endif // STORAGE_H
