#pragma once
#include <stdint.h>
#include <stdbool.h>
#include <stdio.h>
#include <string.h>
#include <stdlib.h>

#define ESP_LOGI(tag, ...) do { printf("[%s] ", tag); printf(__VA_ARGS__); printf("\n"); } while(0)
#define ESP_LOGW(tag, ...) do { printf("[%s] W: ", tag); printf(__VA_ARGS__); printf("\n"); } while(0)
#define ESP_LOGE(tag, ...) do { printf("[%s] E: ", tag); printf(__VA_ARGS__); printf("\n"); } while(0)
#define ESP_OK 0
#define ESP_FAIL -1
#define ESP_ERR_NO_MEM 0x101
#define ESP_ERR_INVALID_ARG 0x102
#define ESP_ERR_NOT_FOUND 0x105
#define ESP_ERR_NVS_NO_FREE_PAGES 0x1100
#define ESP_ERR_NVS_NEW_VERSION_FOUND 0x1110
#define ESP_ERROR_CHECK(x) do { (void)(x); } while(0)

typedef int esp_err_t;
static inline const char *esp_err_to_name(esp_err_t code) { (void)code; return "ESP_ERR"; }

// FreeRTOS Mock
typedef void* xQueueHandle;
typedef void* xTimerHandle;
typedef void* TaskHandle_t;
typedef uint32_t TickType_t;
#define pdTRUE 1
#define pdFALSE 0
#define pdMS_TO_TICKS(ms) (ms)
#define portTICK_PERIOD_MS 1

static inline xQueueHandle xQueueCreate(uint32_t len, uint32_t item_size) { return (xQueueHandle)1; }
static inline int xQueueSend(xQueueHandle q, const void *item, TickType_t ticks) { return pdTRUE; }
static inline int xQueueReceive(xQueueHandle q, void *item, TickType_t ticks) { return pdTRUE; }

static inline uint32_t xTaskGetTickCount(void) { return 0; }
static inline void vTaskDelay(TickType_t ticks) {}

// ESP Timer Mock
extern int64_t g_mock_esp_timer_us;
static inline int64_t esp_timer_get_time(void) { return g_mock_esp_timer_us; }

// NVS Mock
typedef uint32_t nvs_handle_t;
#define NVS_READWRITE 1
#define NVS_READONLY 2
int nvs_flash_init(void);
int nvs_flash_erase(void);
int nvs_open(const char *name, int mode, nvs_handle_t *out);
void nvs_close(nvs_handle_t handle);
int nvs_get_str(nvs_handle_t handle, const char *key, char *out, size_t *len);
int nvs_set_str(nvs_handle_t handle, const char *key, const char *val);
int nvs_get_u8(nvs_handle_t handle, const char *key, uint8_t *out);
int nvs_set_u8(nvs_handle_t handle, const char *key, uint8_t val);
int nvs_get_u16(nvs_handle_t handle, const char *key, uint16_t *out);
int nvs_set_u16(nvs_handle_t handle, const char *key, uint16_t val);
int nvs_erase_key(nvs_handle_t handle, const char *key);
int nvs_erase_all(nvs_handle_t handle);
int nvs_get_blob(nvs_handle_t handle, const char *key, void *out, size_t *len);
int nvs_set_blob(nvs_handle_t handle, const char *key, const void *val, size_t len);
int nvs_commit(nvs_handle_t handle);
typedef int BaseType_t;
typedef void* SemaphoreHandle_t;
static inline SemaphoreHandle_t xSemaphoreCreateMutex(void) { return (SemaphoreHandle_t)1; }
static inline int xSemaphoreTake(SemaphoreHandle_t m, int ticks) { return 1; }
static inline int xSemaphoreGive(SemaphoreHandle_t m) { return 1; }
#define portMAX_DELAY 0xffffffff
#define ESP_LOGD(tag, ...) do { } while(0)
