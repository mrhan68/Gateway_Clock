#pragma once
#include "esp_stubs.h"

extern uint8_t g_mock_efuse_mac[6];
esp_err_t esp_efuse_mac_get_default(uint8_t *mac);
