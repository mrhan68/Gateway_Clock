/**
 * @file sync_queue.c
 * @brief Store-and-forward ring queue on the SD card (FSD §4.11.3, SD-02..04, SD-06). See sync_queue.h.
 */
#include "sync_queue.h"

#include <string.h>
#include <unistd.h>

#define RING_START  ((uint32_t)sizeof(sync_queue_header_t))
#define REC_SIZE    ((uint32_t)sizeof(sync_queue_record_t))
#define RING_END    (RING_START + SYNC_QUEUE_MAX_RECORDS * REC_SIZE)

static uint32_t s_dropped = 0;

uint32_t sync_queue_crc32(const void *data, size_t len)
{
    const uint8_t *p = (const uint8_t *)data;
    uint32_t crc = 0xFFFFFFFFu;
    for (size_t i = 0; i < len; i++) {
        crc ^= p[i];
        for (int b = 0; b < 8; b++) {
            crc = (crc & 1u) ? (crc >> 1) ^ 0xEDB88320u : (crc >> 1);
        }
    }
    return ~crc;
}

static uint32_t advance(uint32_t off)
{
    off += REC_SIZE;
    return (off >= RING_END) ? RING_START : off;
}

static bool offset_ok(uint32_t off)
{
    return off >= RING_START && off < RING_END && ((off - RING_START) % REC_SIZE) == 0;
}

static void durable(FILE *f)
{
    fflush(f);
    fsync(fileno(f));   // SD-06; best effort on VFS without fsync
}

static bool write_header(FILE *f, sync_queue_header_t *hdr)
{
    hdr->crc32 = sync_queue_crc32(hdr, 20);
    if (fseek(f, 0, SEEK_SET) != 0) return false;
    if (fwrite(hdr, 1, sizeof(*hdr), f) != sizeof(*hdr)) return false;
    durable(f);
    return true;
}

static void reset_header(sync_queue_header_t *hdr, uint32_t total)
{
    memset(hdr, 0, sizeof(*hdr));
    hdr->magic = SYNC_QUEUE_MAGIC;
    hdr->write_offset = RING_START;
    hdr->read_offset = RING_START;
    hdr->total_records = total;
    hdr->unacked_count = 0;
}

bool sync_queue_load_header(FILE *f, sync_queue_header_t *hdr)
{
    if (!f || !hdr) return false;
    if (fseek(f, 0, SEEK_END) != 0) return false;
    long size = ftell(f);
    if (size < 0) return false;

    if (size < (long)sizeof(*hdr)) {
        reset_header(hdr, 0);
        return write_header(f, hdr);
    }

    if (fseek(f, 0, SEEK_SET) != 0) return false;
    if (fread(hdr, 1, sizeof(*hdr), f) != sizeof(*hdr)) {
        return false;   // transient read error: do not overwrite the existing header
    }
    bool valid = hdr->magic == SYNC_QUEUE_MAGIC &&
                 hdr->crc32 == sync_queue_crc32(hdr, 20) &&
                 offset_ok(hdr->write_offset) && offset_ok(hdr->read_offset) &&
                 hdr->unacked_count <= SYNC_QUEUE_MAX_RECORDS;
    if (!valid) {
        reset_header(hdr, 0);
        return write_header(f, hdr);
    }
    return true;
}

bool sync_queue_append(FILE *f, sync_queue_header_t *hdr, sync_queue_record_t *rec)
{
    if (!f || !hdr || !rec) return false;

    // SD-02: queue full → drop the oldest record
    if (hdr->unacked_count >= SYNC_QUEUE_MAX_RECORDS) {
        hdr->read_offset = advance(hdr->read_offset);
        hdr->unacked_count--;
        s_dropped++;
    }

    rec->payload[sizeof(rec->payload) - 1] = '\0';
    rec->payload_len = (uint16_t)strlen(rec->payload);
    rec->crc32 = sync_queue_crc32(rec, 168);

    if (fseek(f, (long)hdr->write_offset, SEEK_SET) != 0) return false;
    if (fwrite(rec, 1, REC_SIZE, f) != REC_SIZE) return false;
    durable(f);   // SD-06: data on the card before the header points at it

    hdr->write_offset = advance(hdr->write_offset);
    hdr->unacked_count++;
    hdr->total_records++;
    return write_header(f, hdr);
}

size_t sync_queue_peek(FILE *f, const sync_queue_header_t *hdr, sync_queue_record_t *out,
                       size_t max, uint32_t *consumed)
{
    if (consumed) *consumed = 0;
    if (!f || !hdr || !out || max == 0) return 0;

    size_t copied = 0;
    uint32_t used = 0;
    uint32_t off = hdr->read_offset;
    while (copied < max && used < hdr->unacked_count) {
        sync_queue_record_t rec;
        if (fseek(f, (long)off, SEEK_SET) != 0 || fread(&rec, 1, REC_SIZE, f) != REC_SIZE) {
            break;   // short read: stop here, nothing consumed beyond this point
        }
        used++;
        off = advance(off);
        if (rec.crc32 == sync_queue_crc32(&rec, 168)) {
            rec.payload[sizeof(rec.payload) - 1] = '\0';
            out[copied++] = rec;
        }
        // corrupt record: skipped, but consumed so it is dropped on commit
    }
    if (consumed) *consumed = used;
    return copied;
}

bool sync_queue_commit(FILE *f, sync_queue_header_t *hdr, uint32_t consumed)
{
    if (!f || !hdr) return false;
    if (consumed > hdr->unacked_count) consumed = hdr->unacked_count;
    for (uint32_t i = 0; i < consumed; i++) {
        hdr->read_offset = advance(hdr->read_offset);
    }
    hdr->unacked_count -= consumed;

    if (hdr->unacked_count == 0) {
        // SD-03: empty → header marks it empty; the file keeps its allocated size
        reset_header(hdr, hdr->total_records);
        return write_header(f, hdr);
    }
    return write_header(f, hdr);
}

int sync_queue_extend_step(FILE *f, uint32_t max_bytes)
{
    if (!f || max_bytes == 0) return -1;
    if (fseek(f, 0, SEEK_END) != 0) return -1;
    long size = ftell(f);
    if (size < 0) return -1;
    if ((unsigned long)size >= SYNC_QUEUE_FILE_SIZE) return 1;

    uint32_t todo = SYNC_QUEUE_FILE_SIZE - (uint32_t)size;
    if (todo > max_bytes) todo = max_bytes;
    uint32_t left = todo;
    static const uint8_t zeros[512];
    while (left > 0) {
        size_t n = left < sizeof(zeros) ? left : sizeof(zeros);
        if (fwrite(zeros, 1, n, f) != n) return -1;
        left -= (uint32_t)n;
    }
    if (fflush(f) != 0) return -1;
    return ((unsigned long)size + todo >= SYNC_QUEUE_FILE_SIZE) ? 1 : 0;
}

uint32_t sync_queue_take_dropped(void)
{
    uint32_t d = s_dropped;
    s_dropped = 0;
    return d;
}
