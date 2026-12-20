/**
 * @file test_ota_verify.c
 * @brief Self-contained Host C Unit Tests for VD-06 OTA trailer, ECDSA-P256, and semver anti-downgrade.
 */
#include "test_harness.h"
#include "ota_verify.h"
#include <unistd.h>
#include <stdlib.h>

static bool read_all_file(const char *path, uint8_t *buf, size_t max_len, size_t *out_len)
{
    FILE *f = fopen(path, "rb");
    if (!f) return false;
    size_t n = fread(buf, 1, max_len, f);
    fclose(f);
    if (out_len) *out_len = n;
    return (n > 0);
}

static void test_ota_trailer_parser(void)
{
    uint8_t raw[OTA_TRAILER_SIZE];
    ota_trailer_t tr;

    memset(raw, 0, sizeof(raw));
    memcpy(raw, "SOTA", 4);
    raw[4] = OTA_TRAILER_VERSION;
    raw[5] = 0;
    raw[6] = 71;
    raw[7] = 0;
    for (int i = 0; i < 71; i++) raw[8 + i] = (uint8_t)(i + 1);

    TEST_ASSERT_TRUE(ota_parse_trailer(raw, &tr));
    TEST_ASSERT_EQUAL_INT(1, tr.version);
    TEST_ASSERT_EQUAL_INT(71, tr.sig_len);
    TEST_ASSERT_EQUAL_INT(1, tr.sig[0]);
    TEST_ASSERT_EQUAL_INT(71, tr.sig[70]);

    // Wrong magic
    raw[0] = 'X';
    TEST_ASSERT_FALSE(ota_parse_trailer(raw, &tr));
    raw[0] = 'S';

    // Wrong version
    raw[4] = 2;
    TEST_ASSERT_FALSE(ota_parse_trailer(raw, &tr));
    raw[4] = OTA_TRAILER_VERSION;

    // Invalid sig_len (0, 7, 121)
    raw[6] = 0; raw[7] = 0;
    TEST_ASSERT_FALSE(ota_parse_trailer(raw, &tr));
    raw[6] = 7;
    TEST_ASSERT_FALSE(ota_parse_trailer(raw, &tr));
    raw[6] = 121;
    TEST_ASSERT_FALSE(ota_parse_trailer(raw, &tr));

    TEST_ASSERT_FALSE(ota_parse_trailer(NULL, &tr));
    TEST_ASSERT_FALSE(ota_parse_trailer(raw, NULL));
}

static void test_ota_sha256_streaming_abc(void)
{
    static const uint8_t expected[32] = {
        0xba, 0x78, 0x16, 0xbf, 0x8f, 0x01, 0xcf, 0xea,
        0x41, 0x41, 0x40, 0xde, 0x5d, 0xae, 0x22, 0x23,
        0xb0, 0x03, 0x61, 0xa3, 0x96, 0x17, 0x7a, 0x9c,
        0xb4, 0x10, 0xff, 0x61, 0xf2, 0x00, 0x15, 0xad
    };
    ota_sha256_ctx_t ctx;
    uint8_t digest[32] = {0};
    ota_sha256_init(&ctx);
    ota_sha256_update(&ctx, (const uint8_t *)"a", 1);
    ota_sha256_update(&ctx, (const uint8_t *)"bc", 2);
    ota_sha256_finish(&ctx, digest);
    ota_sha256_free(&ctx);
    TEST_ASSERT_TRUE(memcmp(digest, expected, 32) == 0);
}

static void test_ota_ecdsa_sign_verify_and_tamper(void)
{
    const char *tmp_root = getenv("TMPDIR");
    if (!tmp_root || !*tmp_root) tmp_root = "/tmp";
    char dir_tmpl[200];
    snprintf(dir_tmpl, sizeof(dir_tmpl), "%s/test_ota_key_XXXXXX", tmp_root);
    char *dir = mkdtemp(dir_tmpl);
    TEST_ASSERT_TRUE(dir != NULL);

    char priv_p[256], pub_p[256], fw_p[256], sig_p[256], cmd[1024];
    snprintf(priv_p, sizeof(priv_p), "%s/priv.pem", dir);
    snprintf(pub_p, sizeof(pub_p), "%s/pub.der", dir);
    snprintf(fw_p, sizeof(fw_p), "%s/fw.bin", dir);
    snprintf(sig_p, sizeof(sig_p), "%s/fw.sig", dir);

    // Generate ephemeral test P-256 keypair (no secret stored in git)
    snprintf(cmd, sizeof(cmd),
             "openssl ecparam -name prime256v1 -genkey -noout -out '%s' 2>/dev/null && "
             "openssl ec -in '%s' -pubout -outform DER -out '%s' 2>/dev/null",
             priv_p, priv_p, pub_p);
    TEST_ASSERT_EQUAL_INT(0, system(cmd));

    const size_t fw_len = 2048;
    const size_t total_len = fw_len + OTA_TRAILER_SIZE;
    uint8_t *signed_buf = (uint8_t *)calloc(1, total_len);
    TEST_ASSERT_TRUE(signed_buf != NULL);
    for (size_t i = 0; i < fw_len; i++) {
        signed_buf[i] = (uint8_t)((i * 37u + 13u) & 0xFFu);
    }

    FILE *ff = fopen(fw_p, "wb");
    TEST_ASSERT_TRUE(ff != NULL);
    TEST_ASSERT_EQUAL_INT((int)fw_len, (int)fwrite(signed_buf, 1, fw_len, ff));
    fclose(ff);

    snprintf(cmd, sizeof(cmd),
             "openssl dgst -sha256 -sign '%s' -out '%s' '%s' 2>/dev/null",
             priv_p, sig_p, fw_p);
    TEST_ASSERT_EQUAL_INT(0, system(cmd));

    uint8_t pub_der[128] = {0};
    size_t pub_len = 0;
    TEST_ASSERT_TRUE(read_all_file(pub_p, pub_der, sizeof(pub_der), &pub_len));
    TEST_ASSERT_EQUAL_INT(91, (int)pub_len);

    uint8_t sig_der[OTA_MAX_SIG_LEN] = {0};
    size_t sig_len = 0;
    TEST_ASSERT_TRUE(read_all_file(sig_p, sig_der, sizeof(sig_der), &sig_len));
    TEST_ASSERT_TRUE(sig_len >= 64 && sig_len <= OTA_MAX_SIG_LEN);

    // Build 128-byte SOTA trailer
    uint8_t *tr = signed_buf + fw_len;
    memcpy(tr, OTA_TRAILER_MAGIC, 4);
    tr[4] = OTA_TRAILER_VERSION;
    tr[5] = 0;
    tr[6] = (uint8_t)(sig_len & 0xFFu);
    tr[7] = (uint8_t)((sig_len >> 8) & 0xFFu);
    memcpy(tr + 8, sig_der, sig_len);

    // 1. Valid signature with matching test public key
    TEST_ASSERT_TRUE(ota_verify_signed_buffer(signed_buf, total_len, pub_der, pub_len));

    // 2. Embedded production key must reject payload signed by test key
    TEST_ASSERT_FALSE(ota_verify_signed_buffer(signed_buf, total_len, NULL, 0));

    // 3. Flip 1 byte in firmware payload -> must reject
    signed_buf[123] ^= 0x01;
    TEST_ASSERT_FALSE(ota_verify_signed_buffer(signed_buf, total_len, pub_der, pub_len));
    signed_buf[123] ^= 0x01;

    // 4. Flip 1 byte in signature -> must reject
    signed_buf[fw_len + 12] ^= 0x01;
    TEST_ASSERT_FALSE(ota_verify_signed_buffer(signed_buf, total_len, pub_der, pub_len));
    signed_buf[fw_len + 12] ^= 0x01;

    // 5. Payload <= 128B (no firmware body) -> must reject
    TEST_ASSERT_FALSE(ota_verify_signed_buffer(signed_buf + fw_len, OTA_TRAILER_SIZE, pub_der, pub_len));

    free(signed_buf);
    unlink(priv_p);
    unlink(pub_p);
    unlink(fw_p);
    unlink(sig_p);
    rmdir(dir);
}

static void test_ota_semver_downgrade(void)
{
    TEST_ASSERT_TRUE(ota_semver_compare("2.4.0", "2.3.3") > 0);
    TEST_ASSERT_TRUE(ota_semver_compare("2.4.0", "2.4.0") == 0);
    TEST_ASSERT_TRUE(ota_semver_compare("2.3.3", "2.4.0") < 0);
    TEST_ASSERT_TRUE(ota_semver_compare("1.9.9", "2.0.0") < 0);
    TEST_ASSERT_TRUE(ota_semver_compare("2.10.0", "2.9.0") > 0);
    TEST_ASSERT_TRUE(ota_semver_compare("2.4.0", "0.0.0-ci") > 0);
    TEST_ASSERT_TRUE(ota_semver_compare("v2.4.0-rc1", "2.3.9") > 0);
    TEST_ASSERT_TRUE(ota_semver_compare("invalid", "2.4.0") < 0);
    TEST_ASSERT_TRUE(ota_semver_compare(NULL, "2.4.0") < 0);
}

void run_ota_verify_tests(void)
{
    RUN_TEST(test_ota_trailer_parser);
    RUN_TEST(test_ota_sha256_streaming_abc);
    RUN_TEST(test_ota_ecdsa_sign_verify_and_tamper);
    RUN_TEST(test_ota_semver_downgrade);
}
