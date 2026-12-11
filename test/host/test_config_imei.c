/**
 * @file test_config_imei.c
 * @brief Host C Unit Tests for PA2 15-digit Luhn IMEI & 6-char Pairing PIN
 */
#include "test_harness.h"
#include "config_manager.h"

extern uint8_t g_mock_efuse_mac[6];
extern char g_mock_nvs_claim_pin[32];
extern bool g_mock_nvs_has_claim_pin;

static bool verify_luhn15(const char *imei)
{
    if (!imei || strlen(imei) != 15) {
        return false;
    }
    int sum = 0;
    for (int i = 0; i < 15; i++) {
        if (imei[i] < '0' || imei[i] > '9') {
            return false;
        }
        int d = imei[i] - '0';
        if (i & 1) {
            d *= 2;
            if (d >= 10) {
                d -= 9;
            }
        }
        sum += d;
    }
    return (sum % 10) == 0;
}

static bool verify_pin_alphabet(const char *pin)
{
    static const char *ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    if (!pin || strlen(pin) != 6) {
        return false;
    }
    for (int i = 0; i < 6; i++) {
        if (strchr(ALPHABET, pin[i]) == NULL) {
            return false;
        }
    }
    return true;
}

static void test_imei_board1_vector(void)
{
    const uint8_t mac[6] = {0x30, 0x30, 0xF9, 0x1A, 0x65, 0x9C};
    char imei[16] = {0};
    config_manager_compute_imei(mac, imei, sizeof(imei));
    TEST_ASSERT_TRUE(strcmp(imei, "869868958201881") == 0);
    TEST_ASSERT_TRUE(verify_luhn15(imei));
}

static void test_imei_secondary_vector(void)
{
    const uint8_t mac[6] = {0x30, 0x30, 0xF8, 0xE8, 0x65, 0x9C};
    char imei[16] = {0};
    config_manager_compute_imei(mac, imei, sizeof(imei));
    TEST_ASSERT_TRUE(strcmp(imei, "869868925433880") == 0);
    TEST_ASSERT_TRUE(verify_luhn15(imei));
}

static void test_imei_all_zero_and_all_ff(void)
{
    const uint8_t zero_mac[6] = {0x00, 0x00, 0x00, 0x00, 0x00, 0x00};
    const uint8_t ff_mac[6]   = {0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF};
    char imei_zero[16] = {0};
    char imei_ff[16] = {0};

    config_manager_compute_imei(zero_mac, imei_zero, sizeof(imei_zero));
    TEST_ASSERT_EQUAL_INT(15, (int)strlen(imei_zero));
    TEST_ASSERT_TRUE(strncmp(imei_zero, "86000000000000", 14) == 0);
    TEST_ASSERT_TRUE(strcmp(imei_zero, "860000000000009") == 0);
    TEST_ASSERT_TRUE(verify_luhn15(imei_zero));

    config_manager_compute_imei(ff_mac, imei_ff, sizeof(imei_ff));
    TEST_ASSERT_EQUAL_INT(15, (int)strlen(imei_ff));
    TEST_ASSERT_TRUE(strncmp(imei_ff, "86474976710655", 14) == 0);
    TEST_ASSERT_TRUE(verify_luhn15(imei_ff));
}

static void test_imei_luhn_sweep_and_bounds(void)
{
    for (unsigned int k = 0; k < 64; k++) {
        uint8_t mac[6] = {
            (uint8_t)(0x24 + k),
            (uint8_t)(0x6F ^ k),
            (uint8_t)(0x28 + k * 3),
            (uint8_t)(0xAA ^ (k * 7)),
            (uint8_t)(0x10 + k * 11),
            (uint8_t)(0x05 + k * 13)
        };
        char imei1[16] = {0};
        char imei2[16] = {0};
        config_manager_compute_imei(mac, imei1, sizeof(imei1));
        config_manager_compute_imei(mac, imei2, sizeof(imei2));
        TEST_ASSERT_TRUE(strcmp(imei1, imei2) == 0);
        TEST_ASSERT_TRUE(strncmp(imei1, "86", 2) == 0);
        TEST_ASSERT_TRUE(verify_luhn15(imei1));
    }

    // Buffer boundary guard (< 16 bytes must cleanly empty string and not overflow)
    const uint8_t mac[6] = {0x30, 0x30, 0xF9, 0x1A, 0x65, 0x9C};
    char small[8] = "XXXXXXX";
    config_manager_compute_imei(mac, small, sizeof(small));
    TEST_ASSERT_EQUAL_INT('\0', small[0]);
    config_manager_compute_imei(NULL, small, sizeof(small));
    TEST_ASSERT_EQUAL_INT('\0', small[0]);
}

static void test_identity_getters_and_claim_pin_lifecycle(void)
{
    const uint8_t board_mac[6] = {0x30, 0x30, 0xF9, 0x1A, 0x65, 0x9C};
    memcpy(g_mock_efuse_mac, board_mac, 6);
    g_mock_nvs_has_claim_pin = false;
    g_mock_nvs_claim_pin[0] = '\0';

    TEST_ASSERT_EQUAL_INT(0, config_manager_init());
    TEST_ASSERT_TRUE(strcmp(config_manager_get_mac_str(), "30:30:F9:1A:65:9C") == 0);
    TEST_ASSERT_TRUE(strcmp(config_manager_get_imei(), "869868958201881") == 0);

    const char *pin1 = config_manager_get_claim_pin();
    TEST_ASSERT_TRUE(verify_pin_alphabet(pin1));
    char saved_pin1[8];
    strncpy(saved_pin1, pin1, sizeof(saved_pin1));

    // Re-init preserves existing valid PIN from NVS
    TEST_ASSERT_EQUAL_INT(0, config_manager_init());
    TEST_ASSERT_TRUE(strcmp(config_manager_get_claim_pin(), saved_pin1) == 0);

    // Invalid PIN in NVS (wrong length or ambiguous '0'/'O'/'1'/'I') triggers regeneration
    strcpy(g_mock_nvs_claim_pin, "01IOAB");
    g_mock_nvs_has_claim_pin = true;
    TEST_ASSERT_EQUAL_INT(0, config_manager_init());
    TEST_ASSERT_TRUE(verify_pin_alphabet(config_manager_get_claim_pin()));

    // Rotation produces a valid 6-char PIN and persists to NVS
    char before_rot[8];
    strncpy(before_rot, config_manager_get_claim_pin(), sizeof(before_rot));
    TEST_ASSERT_EQUAL_INT(0, config_manager_rotate_claim_pin());
    TEST_ASSERT_TRUE(verify_pin_alphabet(config_manager_get_claim_pin()));
    TEST_ASSERT_TRUE(strcmp(config_manager_get_claim_pin(), before_rot) != 0);
    TEST_ASSERT_TRUE(strcmp(g_mock_nvs_claim_pin, config_manager_get_claim_pin()) == 0);
}

void run_config_imei_tests(void)
{
    RUN_TEST(test_imei_board1_vector);
    RUN_TEST(test_imei_secondary_vector);
    RUN_TEST(test_imei_all_zero_and_all_ff);
    RUN_TEST(test_imei_luhn_sweep_and_bounds);
    RUN_TEST(test_identity_getters_and_claim_pin_lifecycle);
}
