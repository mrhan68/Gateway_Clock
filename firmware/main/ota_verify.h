#ifndef OTA_VERIFY_H
#define OTA_VERIFY_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#ifdef TEST_HOST
typedef struct {
    uint32_t state[8];
    uint64_t bitlen;
    uint8_t data[64];
    size_t datalen;
} ota_sha256_ctx_t;
#else
#include "mbedtls/sha256.h"
typedef struct {
    mbedtls_sha256_context ctx;
} ota_sha256_ctx_t;
#endif

#define OTA_TRAILER_SIZE    128u
#define OTA_TRAILER_MAGIC   "SOTA"
#define OTA_TRAILER_VERSION 1u
#define OTA_MAX_SIG_LEN     120u

typedef struct {
    uint8_t  version;
    uint16_t sig_len;
    uint8_t  sig[OTA_MAX_SIG_LEN];
} ota_trailer_t;

void ota_sha256_init(ota_sha256_ctx_t *ctx);
void ota_sha256_update(ota_sha256_ctx_t *ctx, const uint8_t *data, size_t len);
void ota_sha256_finish(ota_sha256_ctx_t *ctx, uint8_t out_hash[32]);
void ota_sha256_free(ota_sha256_ctx_t *ctx);

bool ota_parse_trailer(const uint8_t trailer[OTA_TRAILER_SIZE], ota_trailer_t *out);

bool ota_verify_ecdsa_sha256_with_key(const uint8_t hash[32],
                                      const uint8_t *sig_der, size_t sig_len,
                                      const uint8_t *pubkey_der, size_t pubkey_len);

bool ota_verify_ecdsa_sha256(const uint8_t hash[32],
                             const uint8_t *sig_der, size_t sig_len);

bool ota_verify_signed_buffer(const uint8_t *buf, size_t total_len,
                              const uint8_t *pubkey_der, size_t pubkey_len);

int ota_semver_compare(const char *new_ver, const char *cur_ver);

const uint8_t *ota_verify_get_pubkey_der(size_t *out_len);

#ifdef __cplusplus
}
#endif

#endif // OTA_VERIFY_H
