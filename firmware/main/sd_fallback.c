#include "sd_fallback.h"
#include <errno.h>
#include <string.h>

static sd_log_item_t s_items[SD_RAM_FALLBACK_CAPACITY];
static int s_start = 0;   /* index of the oldest item */
static int s_count = 0;

void sd_fallback_reset(void)
{
    s_start = 0;
    s_count = 0;
}

void sd_fallback_push(const sd_log_item_t *item)
{
    if (item == NULL) return;
    if (s_count == SD_RAM_FALLBACK_CAPACITY) {
        /* overwrite the oldest */
        s_items[s_start] = *item;
        s_start = (s_start + 1) % SD_RAM_FALLBACK_CAPACITY;
        return;
    }
    s_items[(s_start + s_count) % SD_RAM_FALLBACK_CAPACITY] = *item;
    s_count++;
}

int sd_fallback_count(void)
{
    return s_count;
}

int sd_fallback_drain_n(sd_fallback_write_fn write, void *ctx, int max_items)
{
    if (write == NULL || max_items <= 0) return 0;
    int written = 0;
    while (s_count > 0 && written < max_items) {
        sd_log_item_t item = s_items[s_start];   /* copy: write() may push */
        if (!write(&item, ctx)) break;
        /* write() may have pushed (and overwritten the head); only pop if still present */
        if (s_count > 0) {
            s_start = (s_start + 1) % SD_RAM_FALLBACK_CAPACITY;
            s_count--;
        }
        written++;
    }
    return written;
}

int sd_fallback_drain(sd_fallback_write_fn write, void *ctx)
{
    return sd_fallback_drain_n(write, ctx, SD_RAM_FALLBACK_CAPACITY + 1);
}

bool sd_fallback_is_card_fault(int err)
{
    switch (err) {
    case EIO:
    case ENODEV:
    case ENXIO:
    case ETIMEDOUT:
        return true;
    default:
        return false;
    }
}
