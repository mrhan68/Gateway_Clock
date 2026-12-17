#ifndef SD_FALLBACK_H
#define SD_FALLBACK_H

/**
 * @file sd_fallback.h
 * @brief SD-09 pure logic: 50-entry RAM fallback ring, oldest-first drain, errno classifier.
 *
 * No FreeRTOS / VFS / event_bus dependency. NOT thread-safe: the caller serialises access.
 */

#include <stdint.h>
#include <stdbool.h>

#ifdef __cplusplus
extern "C" {
#endif

#define SD_RAM_FALLBACK_CAPACITY 50

typedef struct {
    uint8_t  record_type;
    uint8_t  flags;
    uint32_t timestamp;
    char     device_id[32];
    float    value;
    float    humidity;
    bool     has_humidity;
    bool     valid;
} sd_log_item_t;

/** Returns true only if the item was durably written. */
typedef bool (*sd_fallback_write_fn)(const sd_log_item_t *item, void *ctx);

/** Empties the ring. */
void sd_fallback_reset(void);

/** FIFO append (copy). When full the oldest item is overwritten. NULL is ignored. */
void sd_fallback_push(const sd_log_item_t *item);

int sd_fallback_count(void);

/**
 * Calls write oldest-first, stops at the first false, removes only the items written.
 * Returns the number written. NULL write -> 0, nothing removed.
 */
int sd_fallback_drain(sd_fallback_write_fn write, void *ctx);

/**
 * Like sd_fallback_drain but calls write at most max_items times (max_items <= 0 -> 0, nothing removed).
 * Lets the caller drain in bounded slices and keep feeding its watchdog between slices.
 */
int sd_fallback_drain_n(sd_fallback_write_fn write, void *ctx, int max_items);

/** true for card-fault errnos (EIO, ENODEV, ENXIO, ETIMEDOUT); false for 0, ENOENT, EINVAL, EEXIST... */
bool sd_fallback_is_card_fault(int err);

#ifdef __cplusplus
}
#endif

#endif /* SD_FALLBACK_H */
