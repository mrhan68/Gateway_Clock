/**
 * @file storage_ab.c
 * @brief A/B configuration copies with CRC (FSD §4.3 ST-02..ST-04). See storage_ab.h.
 *
 * Why A/B and not ".tmp + rename": on SPIFFS rename() cannot overwrite, so the old file
 * must be unlinked first, leaving a window with no file at all (FSD §4.3, Q4).
 */
#include "storage_ab.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

uint32_t storage_ab_crc32(const void *data, size_t len)
{
    const uint8_t *p = (const uint8_t *)data;
    uint32_t crc = 0xFFFFFFFFu;
    for (size_t i = 0; i < len; i++) {
        crc ^= p[i];
        for (int b = 0; b < 8; b++) {
            crc = (crc >> 1) ^ (0xEDB88320u & (uint32_t)(-(int32_t)(crc & 1u)));
        }
    }
    return crc ^ 0xFFFFFFFFu;
}

static void put_u32(uint8_t *p, uint32_t v)
{
    p[0] = (uint8_t)v; p[1] = (uint8_t)(v >> 8); p[2] = (uint8_t)(v >> 16); p[3] = (uint8_t)(v >> 24);
}

static uint32_t get_u32(const uint8_t *p)
{
    return (uint32_t)p[0] | ((uint32_t)p[1] << 8) | ((uint32_t)p[2] << 16) | ((uint32_t)p[3] << 24);
}

static void copy_path(char *out, size_t out_sz, const char *dir, const char *name, char which)
{
    snprintf(out, out_sz, "%s/%s.%c", dir, name, which);
}

typedef struct {
    bool     valid;
    uint32_t seq;
    uint32_t crc;
    size_t   len;
    char    *data;   // only filled when want_data
} ab_copy_t;

static ab_copy_t read_copy(const char *path, bool want_data)
{
    ab_copy_t c = {0};
    FILE *f = fopen(path, "rb");
    if (!f) return c;

    uint8_t hdr[STORAGE_AB_HEADER_SIZE];
    if (fread(hdr, 1, sizeof(hdr), f) != sizeof(hdr) || memcmp(hdr, STORAGE_AB_MAGIC, 4) != 0) {
        fclose(f);
        return c;
    }
    if (fseek(f, 0, SEEK_END) != 0) { fclose(f); return c; }
    long total = ftell(f);
    if (total < STORAGE_AB_HEADER_SIZE || total - STORAGE_AB_HEADER_SIZE > STORAGE_AB_MAX_PAYLOAD) {
        fclose(f);
        return c;
    }
    size_t len = (size_t)(total - STORAGE_AB_HEADER_SIZE);
    char *buf = (char *)malloc(len + 1);
    if (!buf) { fclose(f); return c; }
    fseek(f, STORAGE_AB_HEADER_SIZE, SEEK_SET);
    size_t rd = fread(buf, 1, len, f);
    fclose(f);
    if (rd != len) { free(buf); return c; }
    buf[len] = '\0';

    uint32_t crc = get_u32(hdr + 8);
    if (storage_ab_crc32(buf, len) != crc) { free(buf); return c; }

    c.valid = true;
    c.seq = get_u32(hdr + 4);
    c.crc = crc;
    c.len = len;
    if (want_data) c.data = buf; else free(buf);
    return c;
}

storage_ab_result_t storage_ab_save(const char *dir, const char *name, const void *data, size_t len)
{
    if (!dir || !name || (!data && len > 0) || len > STORAGE_AB_MAX_PAYLOAD) return STORAGE_AB_ERR_ARG;

    char pa[128], pb[128];
    copy_path(pa, sizeof(pa), dir, name, 'a');
    copy_path(pb, sizeof(pb), dir, name, 'b');
    ab_copy_t a = read_copy(pa, false);
    ab_copy_t b = read_copy(pb, false);

    uint32_t crc = storage_ab_crc32(data, len);

    // Newest valid copy
    const ab_copy_t *newest = NULL;
    if (a.valid && (!b.valid || a.seq >= b.seq)) newest = &a;
    else if (b.valid) newest = &b;

    // ST-04: identical content → no flash write
    if (newest && newest->crc == crc && newest->len == len) return STORAGE_AB_UNCHANGED;

    // ST-02 step 1: overwrite the older or invalid copy; never the newest valid one
    const char *target;
    if (!a.valid) target = pa;
    else if (!b.valid) target = pb;
    else target = (a.seq <= b.seq) ? pa : pb;

    uint32_t seq = newest ? newest->seq + 1u : 1u;

    uint8_t hdr[STORAGE_AB_HEADER_SIZE];
    memcpy(hdr, STORAGE_AB_MAGIC, 4);
    put_u32(hdr + 4, seq);
    put_u32(hdr + 8, crc);

    FILE *f = fopen(target, "wb");
    if (!f) return STORAGE_AB_ERR_IO;
    bool ok = fwrite(hdr, 1, sizeof(hdr), f) == sizeof(hdr) &&
              (len == 0 || fwrite(data, 1, len, f) == len);
    ok = (fflush(f) == 0) && ok;
    fsync(fileno(f));          // best effort; not every VFS implements it
    ok = (fclose(f) == 0) && ok;
    if (!ok) return STORAGE_AB_ERR_IO;

    // ST-02 step 3: read back and check
    ab_copy_t v = read_copy(target, false);
    if (!v.valid || v.seq != seq || v.crc != crc) return STORAGE_AB_ERR_VERIFY;
    return STORAGE_AB_WRITTEN;
}

char *storage_ab_load(const char *dir, const char *name, size_t *out_len, uint32_t *out_seq)
{
    if (!dir || !name) return NULL;
    char pa[128], pb[128];
    copy_path(pa, sizeof(pa), dir, name, 'a');
    copy_path(pb, sizeof(pb), dir, name, 'b');
    ab_copy_t a = read_copy(pa, true);
    ab_copy_t b = read_copy(pb, true);

    ab_copy_t *pick = NULL;
    if (a.valid && (!b.valid || a.seq >= b.seq)) pick = &a;
    else if (b.valid) pick = &b;

    char *out = NULL;
    if (pick) {
        out = pick->data;
        pick->data = NULL;
        if (out_len) *out_len = pick->len;
        if (out_seq) *out_seq = pick->seq;
    }
    free(a.data);
    free(b.data);
    return out;
}

void storage_ab_remove(const char *dir, const char *name)
{
    if (!dir || !name) return;
    char p[128];
    copy_path(p, sizeof(p), dir, name, 'a'); unlink(p);
    copy_path(p, sizeof(p), dir, name, 'b'); unlink(p);
}
