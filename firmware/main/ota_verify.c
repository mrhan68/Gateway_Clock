#include "ota_verify.h"
#include <ctype.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#ifdef TEST_HOST
#include <unistd.h>
#else
#include "mbedtls/pk.h"
#endif

/* Embedded ECDSA P-256 (secp256r1) SubjectPublicKeyInfo DER (91 bytes).
 * Project OTA verification public key; private key is stored strictly outside the repo.
 */
static const uint8_t s_ota_pubkey_der[91] = {
    0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02,
    0x01, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03,
    0x42, 0x00, 0x04, 0xcc, 0x64, 0xb7, 0x68, 0xda, 0xb4, 0x76, 0x90, 0xd7,
    0x4d, 0x8d, 0x3f, 0x98, 0x98, 0x73, 0x38, 0x08, 0xf4, 0xc8, 0xa9, 0xe1,
    0x8d, 0x45, 0x35, 0x9b, 0xb8, 0x80, 0xd5, 0x92, 0xe7, 0x78, 0x29, 0x0c,
    0x40, 0xce, 0x84, 0x63, 0x47, 0x23, 0x2c, 0xf1, 0x94, 0xa2, 0x66, 0x52,
    0x72, 0x9e, 0x21, 0x35, 0x50, 0xe4, 0x81, 0xdd, 0xd4, 0x32, 0x37, 0xfd,
    0xa1, 0x30, 0xd4, 0xe6, 0x62, 0xde, 0xad
};

const uint8_t *ota_verify_get_pubkey_der(size_t *out_len)
{
    if (out_len) {
        *out_len = sizeof(s_ota_pubkey_der);
    }
    return s_ota_pubkey_der;
}

#ifdef TEST_HOST

#define ROTR32(x, n) (((x) >> (n)) | ((x) << (32 - (n))))

static const uint32_t s_k256[64] = {
    0x428a2f98u, 0x71374491u, 0xb5c0fbcfu, 0xe9b5dba5u, 0x3956c25bu, 0x59f111f1u, 0x923f82a4u, 0xab1c5ed5u,
    0xd807aa98u, 0x12835b01u, 0x243185beu, 0x550c7dc3u, 0x72be5d74u, 0x80deb1feu, 0x9bdc06a7u, 0xc19bf174u,
    0xe49b69c1u, 0xefbe4786u, 0x0fc19dc6u, 0x240ca1ccu, 0x2de92c6fu, 0x4a7484aau, 0x5cb0a9dcu, 0x76f988dau,
    0x983e5152u, 0xa831c66du, 0xb00327c8u, 0xbf597fc7u, 0xc6e00bf3u, 0xd5a79147u, 0x06ca6351u, 0x14292967u,
    0x27b70a85u, 0x2e1b2138u, 0x4d2c6dfcu, 0x53380d13u, 0x650a7354u, 0x766a0abbu, 0x81c2c92eu, 0x92722c85u,
    0xa2bfe8a1u, 0xa81a664bu, 0xc24b8b70u, 0xc76c51a3u, 0xd192e819u, 0xd6990624u, 0xf40e3585u, 0x106aa070u,
    0x19a4c116u, 0x1e376c08u, 0x2748774cu, 0x34b0bcb5u, 0x391c0cb3u, 0x4ed8aa4au, 0x5b9cca4fu, 0x682e6ff3u,
    0x748f82eeu, 0x78a5636fu, 0x84c87814u, 0x8cc70208u, 0x90befffau, 0xa4506cebu, 0xbef9a3f7u, 0xc67178f2u
};

static void sha256_transform(ota_sha256_ctx_t *ctx, const uint8_t data[64])
{
    uint32_t m[64];
    for (int i = 0, j = 0; i < 16; i++, j += 4) {
        m[i] = ((uint32_t)data[j] << 24) | ((uint32_t)data[j + 1] << 16) |
               ((uint32_t)data[j + 2] << 8) | (uint32_t)data[j + 3];
    }
    for (int i = 16; i < 64; i++) {
        uint32_t s0 = ROTR32(m[i - 15], 7) ^ ROTR32(m[i - 15], 18) ^ (m[i - 15] >> 3);
        uint32_t s1 = ROTR32(m[i - 2], 17) ^ ROTR32(m[i - 2], 19) ^ (m[i - 2] >> 10);
        m[i] = m[i - 16] + s0 + m[i - 7] + s1;
    }

    uint32_t a = ctx->state[0], b = ctx->state[1], c = ctx->state[2], d = ctx->state[3];
    uint32_t e = ctx->state[4], f = ctx->state[5], g = ctx->state[6], h = ctx->state[7];
    for (int i = 0; i < 64; i++) {
        uint32_t s1 = ROTR32(e, 6) ^ ROTR32(e, 11) ^ ROTR32(e, 25);
        uint32_t ch = (e & f) ^ ((~e) & g);
        uint32_t temp1 = h + s1 + ch + s_k256[i] + m[i];
        uint32_t s0 = ROTR32(a, 2) ^ ROTR32(a, 13) ^ ROTR32(a, 22);
        uint32_t maj = (a & b) ^ (a & c) ^ (b & c);
        uint32_t temp2 = s0 + maj;
        h = g; g = f; f = e; e = d + temp1;
        d = c; c = b; b = a; a = temp1 + temp2;
    }
    ctx->state[0] += a; ctx->state[1] += b; ctx->state[2] += c; ctx->state[3] += d;
    ctx->state[4] += e; ctx->state[5] += f; ctx->state[6] += g; ctx->state[7] += h;
}

void ota_sha256_init(ota_sha256_ctx_t *ctx)
{
    if (!ctx) return;
    ctx->datalen = 0;
    ctx->bitlen = 0;
    ctx->state[0] = 0x6a09e667u; ctx->state[1] = 0xbb67ae85u;
    ctx->state[2] = 0x3c6ef372u; ctx->state[3] = 0xa54ff53au;
    ctx->state[4] = 0x510e527fu; ctx->state[5] = 0x9b05688cu;
    ctx->state[6] = 0x1f83d9abu; ctx->state[7] = 0x5be0cd19u;
}

void ota_sha256_update(ota_sha256_ctx_t *ctx, const uint8_t *data, size_t len)
{
    if (!ctx || (!data && len > 0)) return;
    for (size_t i = 0; i < len; i++) {
        ctx->data[ctx->datalen++] = data[i];
        if (ctx->datalen == 64) {
            sha256_transform(ctx, ctx->data);
            ctx->bitlen += 512;
            ctx->datalen = 0;
        }
    }
}

void ota_sha256_finish(ota_sha256_ctx_t *ctx, uint8_t out_hash[32])
{
    if (!ctx || !out_hash) return;
    size_t i = ctx->datalen;
    if (ctx->datalen < 56) {
        ctx->data[i++] = 0x80;
        while (i < 56) ctx->data[i++] = 0x00;
    } else {
        ctx->data[i++] = 0x80;
        while (i < 64) ctx->data[i++] = 0x00;
        sha256_transform(ctx, ctx->data);
        memset(ctx->data, 0, 56);
    }
    ctx->bitlen += (uint64_t)ctx->datalen * 8u;
    for (int j = 0; j < 8; j++) {
        ctx->data[63 - j] = (uint8_t)((ctx->bitlen >> (j * 8)) & 0xFFu);
    }
    sha256_transform(ctx, ctx->data);
    for (int j = 0; j < 8; j++) {
        out_hash[j * 4 + 0] = (uint8_t)((ctx->state[j] >> 24) & 0xFFu);
        out_hash[j * 4 + 1] = (uint8_t)((ctx->state[j] >> 16) & 0xFFu);
        out_hash[j * 4 + 2] = (uint8_t)((ctx->state[j] >> 8) & 0xFFu);
        out_hash[j * 4 + 3] = (uint8_t)(ctx->state[j] & 0xFFu);
    }
}

void ota_sha256_free(ota_sha256_ctx_t *ctx)
{
    if (ctx) memset(ctx, 0, sizeof(*ctx));
}

static bool write_all_file(const char *path, const uint8_t *buf, size_t len)
{
    FILE *f = fopen(path, "wb");
    if (!f) return false;
    size_t n = fwrite(buf, 1, len, f);
    fclose(f);
    return (n == len);
}

bool ota_verify_ecdsa_sha256_with_key(const uint8_t hash[32],
                                      const uint8_t *sig_der, size_t sig_len,
                                      const uint8_t *pubkey_der, size_t pubkey_len)
{
    if (!hash || !sig_der || sig_len == 0 || sig_len > OTA_MAX_SIG_LEN || !pubkey_der || pubkey_len == 0) {
        return false;
    }

    /* Host-only path: honour TMPDIR (sandboxes and CI may not allow /tmp). */
    const char *tmp_root = getenv("TMPDIR");
    if (!tmp_root || !*tmp_root) tmp_root = "/tmp";
    char dir_tmpl[200];
    if (snprintf(dir_tmpl, sizeof(dir_tmpl), "%s/ota_verify_XXXXXX", tmp_root) >= (int)sizeof(dir_tmpl)) return false;
    char *dir = mkdtemp(dir_tmpl);
    if (!dir) return false;

    char pub_p[256], dig_p[256], sig_p[256], cmd[1024];
    snprintf(pub_p, sizeof(pub_p), "%s/pub.der", dir);
    snprintf(dig_p, sizeof(dig_p), "%s/dig.bin", dir);
    snprintf(sig_p, sizeof(sig_p), "%s/sig.der", dir);

    bool ok = false;
    if (write_all_file(pub_p, pubkey_der, pubkey_len) &&
        write_all_file(dig_p, hash, 32) &&
        write_all_file(sig_p, sig_der, sig_len)) {
        snprintf(cmd, sizeof(cmd),
                 "openssl pkeyutl -verify -pubin -inkey '%s' -keyform DER "
                 "-pkeyopt digest:sha256 -in '%s' -sigfile '%s' >/dev/null 2>&1",
                 pub_p, dig_p, sig_p);
        ok = (system(cmd) == 0);
    }

    unlink(pub_p);
    unlink(dig_p);
    unlink(sig_p);
    rmdir(dir);
    return ok;
}

#else /* ESP-IDF target using mbedTLS */

void ota_sha256_init(ota_sha256_ctx_t *ctx)
{
    if (!ctx) return;
    mbedtls_sha256_init(&ctx->ctx);
    mbedtls_sha256_starts(&ctx->ctx, 0);
}

void ota_sha256_update(ota_sha256_ctx_t *ctx, const uint8_t *data, size_t len)
{
    if (!ctx || (!data && len > 0)) return;
    mbedtls_sha256_update(&ctx->ctx, data, len);
}

void ota_sha256_finish(ota_sha256_ctx_t *ctx, uint8_t out_hash[32])
{
    if (!ctx || !out_hash) return;
    mbedtls_sha256_finish(&ctx->ctx, out_hash);
}

void ota_sha256_free(ota_sha256_ctx_t *ctx)
{
    if (!ctx) return;
    mbedtls_sha256_free(&ctx->ctx);
}

bool ota_verify_ecdsa_sha256_with_key(const uint8_t hash[32],
                                      const uint8_t *sig_der, size_t sig_len,
                                      const uint8_t *pubkey_der, size_t pubkey_len)
{
    if (!hash || !sig_der || sig_len == 0 || sig_len > OTA_MAX_SIG_LEN || !pubkey_der || pubkey_len == 0) {
        return false;
    }

    mbedtls_pk_context pk;
    mbedtls_pk_init(&pk);

    int rc = mbedtls_pk_parse_public_key(&pk, pubkey_der, pubkey_len);
    if (rc != 0) {
        mbedtls_pk_free(&pk);
        return false;
    }
    if (!mbedtls_pk_can_do(&pk, MBEDTLS_PK_ECKEY) || mbedtls_pk_get_bitlen(&pk) != 256) {
        mbedtls_pk_free(&pk);
        return false;
    }

    rc = mbedtls_pk_verify(&pk, MBEDTLS_MD_SHA256, hash, 32, sig_der, sig_len);
    mbedtls_pk_free(&pk);
    return (rc == 0);
}

#endif /* TEST_HOST */

bool ota_verify_ecdsa_sha256(const uint8_t hash[32],
                             const uint8_t *sig_der, size_t sig_len)
{
    return ota_verify_ecdsa_sha256_with_key(hash, sig_der, sig_len,
                                            s_ota_pubkey_der, sizeof(s_ota_pubkey_der));
}

bool ota_parse_trailer(const uint8_t trailer[OTA_TRAILER_SIZE], ota_trailer_t *out)
{
    if (!trailer || !out) {
        return false;
    }
    if (memcmp(trailer, OTA_TRAILER_MAGIC, 4) != 0) {
        return false;
    }
    uint8_t ver = trailer[4];
    if (ver != OTA_TRAILER_VERSION) {
        return false;
    }
    uint16_t sig_len = (uint16_t)trailer[6] | ((uint16_t)trailer[7] << 8);
    if (sig_len < 8u || sig_len > OTA_MAX_SIG_LEN) {
        return false;
    }

    memset(out, 0, sizeof(*out));
    out->version = ver;
    out->sig_len = sig_len;
    memcpy(out->sig, trailer + 8, sig_len);
    return true;
}

bool ota_verify_signed_buffer(const uint8_t *buf, size_t total_len,
                              const uint8_t *pubkey_der, size_t pubkey_len)
{
    if (!buf || total_len <= OTA_TRAILER_SIZE) {
        return false;
    }

    size_t fw_len = total_len - OTA_TRAILER_SIZE;
    ota_trailer_t tr;
    if (!ota_parse_trailer(buf + fw_len, &tr)) {
        return false;
    }

    ota_sha256_ctx_t ctx;
    uint8_t hash[32];
    ota_sha256_init(&ctx);
    ota_sha256_update(&ctx, buf, fw_len);
    ota_sha256_finish(&ctx, hash);
    ota_sha256_free(&ctx);

    if (pubkey_der && pubkey_len > 0) {
        return ota_verify_ecdsa_sha256_with_key(hash, tr.sig, tr.sig_len, pubkey_der, pubkey_len);
    }
    return ota_verify_ecdsa_sha256(hash, tr.sig, tr.sig_len);
}

static bool parse_semver_triplet(const char *s, unsigned long *maj, unsigned long *min, unsigned long *pat)
{
    if (!s || *s == '\0') return false;
    if (*s == 'v' || *s == 'V') s++;
    if (!isdigit((unsigned char)*s)) return false;

    char *end = NULL;
    *maj = strtoul(s, &end, 10);
    if (end == s || *maj > 999999UL) return false;

    *min = 0;
    *pat = 0;
    if (*end == '.') {
        s = end + 1;
        if (!isdigit((unsigned char)*s)) return false;
        *min = strtoul(s, &end, 10);
        if (end == s || *min > 999999UL) return false;
        if (*end == '.') {
            s = end + 1;
            if (!isdigit((unsigned char)*s)) return false;
            *pat = strtoul(s, &end, 10);
            if (end == s || *pat > 999999UL) return false;
        }
    }

    return (*end == '\0' || *end == '-' || *end == '+');
}

int ota_semver_compare(const char *new_ver, const char *cur_ver)
{
    unsigned long n_maj = 0, n_min = 0, n_pat = 0;
    unsigned long c_maj = 0, c_min = 0, c_pat = 0;

    if (!parse_semver_triplet(new_ver, &n_maj, &n_min, &n_pat)) {
        return -1;
    }
    if (!parse_semver_triplet(cur_ver, &c_maj, &c_min, &c_pat)) {
        return -1;
    }

    if (n_maj != c_maj) return (n_maj > c_maj) ? 1 : -1;
    if (n_min != c_min) return (n_min > c_min) ? 1 : -1;
    if (n_pat != c_pat) return (n_pat > c_pat) ? 1 : -1;
    return 0;
}
