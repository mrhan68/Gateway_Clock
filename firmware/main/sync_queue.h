/**
 * @file sync_queue.h
 * @brief Store-and-forward queue on the SD card (FSD §4.11.3, SD-02..SD-04, SD-06).
 *
 * File = 24-byte header + ring of 172-byte records. Pure stdio, host-tested
 * (test/host/test_sync_queue.c).
 *  - SD-02: at most SYNC_QUEUE_MAX_RECORDS unacked records; when full the oldest is dropped
 *           and counted (sync_queue_take_dropped()).
 *  - SD-03: when the queue becomes empty the header marks it empty; the file is never truncated
 *           (preallocated to SYNC_QUEUE_FILE_SIZE, grown by sync_queue_extend_step()).
 *  - SD-04: sync_queue_peek() reads a batch WITHOUT moving read_offset; sync_queue_commit()
 *           moves it only after the broker acknowledged the batch.
 *  - SD-06: record data is fsync'ed before the header that points at it is written.
 */
#ifndef SYNC_QUEUE_H
#define SYNC_QUEUE_H

#include <stdint.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdio.h>

#ifdef __cplusplus
extern "C" {
#endif

#define SYNC_QUEUE_MAGIC         0x53594E43  // "SYNC" in ASCII

// Kiểu bản ghi Store-and-Forward
#define SYNC_REC_TYPE_TELEMETRY  0x01
#define SYNC_REC_TYPE_EVENT_LOG  0x02
#define SYNC_REC_TYPE_CMD_ACK    0x03

// flags (FSD SD-07)
#define SYNC_FLAG_QOS1           0x01
#define SYNC_FLAG_ENCRYPTED      0x02
#define SYNC_FLAG_UPTIME_TS      0x04   // timestamp is uptime seconds, not epoch

#ifndef SYNC_QUEUE_MAX_RECORDS
#define SYNC_QUEUE_MAX_RECORDS   50000u // SD-02: ~8.6 MB
#endif

#define SYNC_QUEUE_FILE_SIZE     (24u + SYNC_QUEUE_MAX_RECORDS * 172u)

/**
 * @brief Cấu trúc Header nhị phân Store-and-Forward Sync Queue (FSD §4.11.3, đúng 24 bytes)
 * Offsets are byte offsets inside the ring [24, 24 + MAX*172).
 */
typedef struct __attribute__((packed)) {
    uint32_t magic;          // 0x53594E43 ("SYNC")
    uint32_t write_offset;   // Con trỏ vị trí byte ghi tiếp theo
    uint32_t read_offset;    // Con trỏ vị trí byte chưa được broker xác nhận
    uint32_t total_records;  // Tổng số bản ghi đã từng ghi
    uint32_t unacked_count;  // Số bản ghi chờ gửi
    uint32_t crc32;          // Checksum CRC32 của 20 bytes đầu
} sync_queue_header_t;

/**
 * @brief Cấu trúc Bản ghi nhị phân Store-and-Forward Sync Queue (FSD §4.11.3, đúng 172 bytes)
 */
typedef struct __attribute__((packed)) {
    uint32_t timestamp;      // epoch, or uptime seconds when flags & SYNC_FLAG_UPTIME_TS
    uint8_t  record_type;    // 0x01=telemetry, 0x02=event_log, 0x03=command_ack
    uint8_t  flags;          // SYNC_FLAG_*
    uint16_t payload_len;    // chiều dài chuỗi trong buffer payload (1..127)
    char     device_id[32];  // null-terminated
    char     payload[128];   // JSON, null-terminated
    uint32_t crc32;          // CRC32 của 168 bytes đầu
} sync_queue_record_t;

_Static_assert(sizeof(sync_queue_header_t) == 24, "sync_queue_header_t must be 24 bytes");
_Static_assert(sizeof(sync_queue_record_t) == 172, "sync_queue_record_t must be 172 bytes");

uint32_t sync_queue_crc32(const void *data, size_t len);

/** Reads the header; creates/repairs it when the file is new or corrupt. False on I/O error. */
bool sync_queue_load_header(FILE *f, sync_queue_header_t *hdr);

/** SD-02/SD-06: appends one record (CRC filled in here). */
bool sync_queue_append(FILE *f, sync_queue_header_t *hdr, sync_queue_record_t *rec);

/**
 * SD-04: copies up to max records from read_offset into out[] without changing the header.
 * Records with a bad CRC are skipped but still counted in *consumed.
 * @return number of valid records copied; *consumed = records to commit after ACK.
 */
size_t sync_queue_peek(FILE *f, const sync_queue_header_t *hdr, sync_queue_record_t *out,
                       size_t max, uint32_t *consumed);

/** SD-04/SD-03: drops `consumed` records from the head (after PUBACK); empty → valid empty header, no truncation. */
bool sync_queue_commit(FILE *f, sync_queue_header_t *hdr, uint32_t consumed);

/**
 * Grows f towards SYNC_QUEUE_FILE_SIZE by appending at most max_bytes of zeros at its end.
 * @return 1 if the file is >= SYNC_QUEUE_FILE_SIZE afterwards (never shrinks a larger file),
 *         0 if bytes were written and it is still smaller, -1 on NULL/max_bytes==0/I-O error.
 * Existing bytes are untouched; data is fflush'ed; file position afterwards is unspecified.
 */
int sync_queue_extend_step(FILE *f, uint32_t max_bytes);

/** SD-02: records dropped because the queue was full since the last call (and resets it). */
uint32_t sync_queue_take_dropped(void);

#ifdef __cplusplus
}
#endif

#endif // SYNC_QUEUE_H
