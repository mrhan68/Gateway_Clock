/**
 * @file storage_ab.h
 * @brief A/B copies with CRC for configuration files (FSD §4.3 ST-02, ST-03, ST-04).
 *
 * Each logical file X lives in two physical copies <dir>/X.a and <dir>/X.b.
 * Each copy = 12-byte header {magic "SCG1", seq (u32 LE), crc32 (u32 LE)} + payload.
 * Pure stdio code, so it is compiled and tested on the host (test/host/test_storage_ab.c).
 */
#ifndef STORAGE_AB_H
#define STORAGE_AB_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

#define STORAGE_AB_MAGIC        "SCG1"
#define STORAGE_AB_HEADER_SIZE  12
#define STORAGE_AB_MAX_PAYLOAD  (32 * 1024)

typedef enum {
    STORAGE_AB_WRITTEN   = 0,   ///< new copy written and verified
    STORAGE_AB_UNCHANGED = 1,   ///< ST-04: content equals the current copy, nothing written
    STORAGE_AB_ERR_ARG   = -1,
    STORAGE_AB_ERR_IO    = -2,  ///< open/write failed; the other copy is untouched
    STORAGE_AB_ERR_VERIFY = -3, ///< read-back CRC mismatch; the other copy is untouched
} storage_ab_result_t;

/** CRC-32 (IEEE 802.3, reflected, init/xorout 0xFFFFFFFF) — same value as zlib crc32(). */
uint32_t storage_ab_crc32(const void *data, size_t len);

/**
 * ST-02/ST-04: write payload to the older (or invalid) copy with seq = newest + 1.
 * Skips the write when the newest valid copy already holds identical content.
 */
storage_ab_result_t storage_ab_save(const char *dir, const char *name, const void *data, size_t len);

/**
 * ST-03: return a malloc'd, NUL-terminated copy of the valid copy with the highest seq.
 * Returns NULL when no copy is valid. *out_len / *out_seq are optional.
 */
char *storage_ab_load(const char *dir, const char *name, size_t *out_len, uint32_t *out_seq);

/** Removes both copies (used by factory reset). */
void storage_ab_remove(const char *dir, const char *name);

#ifdef __cplusplus
}
#endif

#endif // STORAGE_AB_H
