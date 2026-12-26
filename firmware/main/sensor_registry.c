/**
 * @file sensor_registry.c
 * @brief See sensor_registry.h. Holds no built-in devices: the list comes only from storage.
 */
#include "sensor_registry.h"
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <ctype.h>
#include <math.h>
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"
#include "storage.h"

#define MAC_STR_LEN 18   /* "AA:BB:CC:DD:EE:FF" + NUL */
#define NAME_LEN    32
#define DROP_HISTORY 16

typedef struct {
    bool            used;
    char            id[SENSOR_ID_LEN];
    char            mac[MAC_STR_LEN];   /* "" when not bound; upper-case */
    sensor_origin_t origin;
    int64_t         last_seen;
    bool            offline;            /* offline already reported for this episode */
} reg_entry_t;

typedef struct {
    bool     used;
    char     mac[MAC_STR_LEN];
    char     name[NAME_LEN];
    int      rssi;
    float    temperature;
    bool     has_humidity;
    float    humidity;
    uint32_t seq;                       /* last update order, smallest = oldest */
} disc_entry_t;

/* Fault / drop bookkeeping of s_reg[i] (RAM only; reset when the slot gets a new sensor). */
typedef struct {
    int64_t  ref_us;                 /* last used reading, else first out-of-range one */
    bool     has_ref;
    bool     usable;                 /* a reading was used since the last drop */
    bool     faulty;
    bool     faulty_unpolled;
    bool     recovering;             /* FAULTY and receiving in-range readings */
    int64_t  recover_start_us;
    int64_t  recover_last_us;
    int64_t  drop_us[DROP_HISTORY];  /* [0] = newest */
    int      drop_n;
    bool     unstable;               /* current run of drops reached the alert threshold */
    bool     report_pending;
    uint32_t drop_seq;
    uint32_t handed_seq;             /* drop_seq of the report last handed out */
} health_t;

static reg_entry_t  s_reg[SENSOR_REGISTRY_MAX];
static health_t     s_health[SENSOR_REGISTRY_MAX];
static disc_entry_t s_disc[SENSOR_DISCOVERED_MAX];
static uint32_t     s_disc_seq = 0;
static SemaphoreHandle_t s_mutex = NULL;

static void lock(void)   { if (s_mutex) xSemaphoreTake(s_mutex, portMAX_DELAY); }
static void unlock(void) { if (s_mutex) xSemaphoreGive(s_mutex); }

/* ── helpers (caller holds the lock) ─────────────────────────────────────── */

static bool id_valid(const char *id)
{
    if (!id) return false;
    size_t n = strlen(id);
    return n >= 1 && n < SENSOR_ID_LEN;
}

/* Accepts "" (no MAC) -> *has=false; or AA:BB:CC:DD:EE:FF (any case) -> normalised upper. */
static bool mac_normalize(const char *in, char out[MAC_STR_LEN], bool *has)
{
    out[0] = '\0';
    *has = false;
    if (!in || in[0] == '\0') return true;
    if (strlen(in) != 17) return false;
    for (int i = 0; i < 17; i++) {
        if (i % 3 == 2) {
            if (in[i] != ':') return false;
            out[i] = ':';
        } else {
            if (!isxdigit((unsigned char)in[i])) return false;
            out[i] = (char)toupper((unsigned char)in[i]);
        }
    }
    out[17] = '\0';
    *has = true;
    return true;
}

static int find_id(const char *id)
{
    if (!id) return -1;
    for (int i = 0; i < SENSOR_REGISTRY_MAX; i++)
        if (s_reg[i].used && strcmp(s_reg[i].id, id) == 0) return i;
    return -1;
}

static int find_mac(const char *mac_norm)
{
    if (!mac_norm || !mac_norm[0]) return -1;
    for (int i = 0; i < SENSOR_REGISTRY_MAX; i++)
        if (s_reg[i].used && strcmp(s_reg[i].mac, mac_norm) == 0) return i;
    return -1;
}

static void discovered_remove_mac(const char *mac_norm)
{
    for (int i = 0; i < SENSOR_DISCOVERED_MAX; i++)
        if (s_disc[i].used && strcmp(s_disc[i].mac, mac_norm) == 0) s_disc[i].used = false;
}

static int reg_count(void)
{
    int n = 0;
    for (int i = 0; i < SENSOR_REGISTRY_MAX; i++) if (s_reg[i].used) n++;
    return n;
}

static int drops_in_window(const health_t *h, int64_t now)
{
    int n = 0;
    for (int i = 0; i < h->drop_n; i++)
        if (now - h->drop_us[i] <= SENSOR_UNSTABLE_WINDOW_US) n++;
    return n;
}

/* The sensor went offline or FAULTY; counts only if it had been usable since the last drop. */
static void record_drop(health_t *h, int64_t now)
{
    if (!h->usable) return;
    h->usable = false;
    bool continued = h->unstable && h->drop_n > 0 && now - h->drop_us[0] < SENSOR_UNSTABLE_WINDOW_US;
    memmove(&h->drop_us[1], &h->drop_us[0], (DROP_HISTORY - 1) * sizeof(h->drop_us[0]));
    h->drop_us[0] = now;
    if (h->drop_n < DROP_HISTORY) h->drop_n++;
    h->unstable = continued || drops_in_window(h, now) >= SENSOR_UNSTABLE_DROPS;
    h->report_pending = h->unstable;
    h->drop_seq++;
}

static bool persist(void)
{
    cJSON *arr = cJSON_CreateArray();
    if (!arr) return false;
    for (int i = 0; i < SENSOR_REGISTRY_MAX; i++) {
        if (!s_reg[i].used) continue;
        cJSON *o = cJSON_CreateObject();
        if (!o) { cJSON_Delete(arr); return false; }
        cJSON_AddStringToObject(o, "device_id", s_reg[i].id);
        cJSON_AddStringToObject(o, "mac_address", s_reg[i].mac);
        cJSON_AddStringToObject(o, "origin", s_reg[i].origin == SENSOR_ORIGIN_CLOUD ? "cloud" : "local");
        cJSON_AddItemToArray(arr, o);
    }
    char *txt = cJSON_PrintUnformatted(arr);
    cJSON_Delete(arr);
    if (!txt) return false;
    bool ok = storage_save(STORAGE_NAME_DEVICES, txt);
    free(txt);
    return ok;
}

/* Adds/updates in RAM only. mac_norm may be "" (keep any bound MAC on update). */
static bool upsert(const char *id, const char *mac_norm, sensor_origin_t origin)
{
    int idx = find_id(id);
    int owner = find_mac(mac_norm);
    if (owner >= 0 && owner != idx) return false;       /* MAC owned by another device */
    if (idx < 0) {
        for (int i = 0; i < SENSOR_REGISTRY_MAX; i++)
            if (!s_reg[i].used) { idx = i; break; }
        if (idx < 0) return false;                       /* table full */
        memset(&s_reg[idx], 0, sizeof(s_reg[idx]));
        memset(&s_health[idx], 0, sizeof(s_health[idx]));
        s_reg[idx].used = true;
        strncpy(s_reg[idx].id, id, SENSOR_ID_LEN - 1);
        s_reg[idx].last_seen = esp_timer_get_time();
    }
    if (mac_norm[0]) strncpy(s_reg[idx].mac, mac_norm, MAC_STR_LEN - 1);
    s_reg[idx].origin = origin;
    if (s_reg[idx].mac[0]) discovered_remove_mac(s_reg[idx].mac);
    return true;
}

/* ── lifecycle / persistence ─────────────────────────────────────────────── */

static void init_locked(void)
{
    memset(s_reg, 0, sizeof(s_reg));
    memset(s_health, 0, sizeof(s_health));
    memset(s_disc, 0, sizeof(s_disc));
    s_disc_seq = 0;
}

void sensor_registry_init(void)
{
    if (!s_mutex) s_mutex = xSemaphoreCreateMutex();
    lock();
    init_locked();
    unlock();
}

bool sensor_registry_load(void)
{
    sensor_registry_init();
    char *txt = storage_load(STORAGE_NAME_DEVICES, NULL, 0);
    if (!txt) return false;
    cJSON *root = cJSON_Parse(txt);
    free(txt);
    if (!root) return false;
    const cJSON *arr = root;
    if (cJSON_IsObject(root)) arr = cJSON_GetObjectItemCaseSensitive(root, "devices");
    bool any = false;
    if (cJSON_IsArray(arr)) {
        lock();
        const cJSON *it;
        cJSON_ArrayForEach(it, arr) {
            const cJSON *jid = cJSON_GetObjectItemCaseSensitive(it, "device_id");
            const cJSON *jmac = cJSON_GetObjectItemCaseSensitive(it, "mac_address");
            const cJSON *jorg = cJSON_GetObjectItemCaseSensitive(it, "origin");
            if (!cJSON_IsString(jid) || !id_valid(jid->valuestring)) continue;
            char mac[MAC_STR_LEN]; bool has;
            if (!mac_normalize(cJSON_IsString(jmac) ? jmac->valuestring : "", mac, &has)) continue;
            sensor_origin_t org = (cJSON_IsString(jorg) && strcmp(jorg->valuestring, "cloud") == 0)
                                  ? SENSOR_ORIGIN_CLOUD : SENSOR_ORIGIN_LOCAL;
            if (upsert(jid->valuestring, mac, org)) any = true;
        }
        unlock();
    }
    cJSON_Delete(root);
    return any;
}

/* ── registered list ─────────────────────────────────────────────────────── */

bool sensor_registry_add(const char *device_id, const char *mac, sensor_origin_t origin)
{
    char norm[MAC_STR_LEN]; bool has;
    if (!id_valid(device_id) || !mac_normalize(mac, norm, &has)) return false;
    if (origin != SENSOR_ORIGIN_CLOUD) origin = SENSOR_ORIGIN_LOCAL;
    lock();
    bool ok = upsert(device_id, norm, origin) && persist();
    unlock();
    return ok;
}

bool sensor_registry_remove(const char *device_id)
{
    lock();
    int idx = find_id(device_id);
    bool ok = false;
    if (idx >= 0) {
        s_reg[idx].used = false;
        ok = persist();
    }
    unlock();
    return ok;
}

int sensor_registry_count(void)
{
    lock();
    int n = reg_count();
    unlock();
    return n;
}

bool sensor_registry_is_registered(const char *device_id)
{
    lock();
    bool r = find_id(device_id) >= 0;
    unlock();
    return r;
}

bool sensor_registry_get_mac(const char *device_id, char *out, size_t out_sz)
{
    lock();
    int idx = find_id(device_id);
    if (idx >= 0 && out && out_sz > 0) {
        strncpy(out, s_reg[idx].mac, out_sz - 1);
        out[out_sz - 1] = '\0';
    }
    unlock();
    return idx >= 0;
}

/* ── cloud list ──────────────────────────────────────────────────────────── */

typedef struct { char id[SENSOR_ID_LEN]; char mac[MAC_STR_LEN]; } cloud_item_t;

/* Scratch for apply_cloud_list. Kept on the heap: the caller runs on the small esp-mqtt task
 * stack and the arrays below are several KB. */
typedef struct {
    cloud_item_t items[SENSOR_REGISTRY_MAX];
    bool         active[SENSOR_REGISTRY_MAX];
    reg_entry_t  saved_reg[SENSOR_REGISTRY_MAX];
    disc_entry_t saved_disc[SENSOR_DISCOVERED_MAX];
} apply_scratch_t;

static int apply_cloud_list_impl(const cJSON *arr, apply_scratch_t *S)
{
    cloud_item_t *items = S->items;
    bool *active = S->active;
    reg_entry_t *saved_reg = S->saved_reg;
    disc_entry_t *saved_disc = S->saved_disc;
    int cnt = 0;
    const cJSON *it;
    cJSON_ArrayForEach(it, arr) {
        if (!cJSON_IsObject(it)) return -1;
        /* device_id preferred; "id" used when device_id is absent, null or empty */
        const cJSON *jid = cJSON_GetObjectItemCaseSensitive(it, "device_id");
        if (!cJSON_IsString(jid) || !jid->valuestring[0]) {
            const cJSON *alt = cJSON_GetObjectItemCaseSensitive(it, "id");
            if (cJSON_IsString(alt) && alt->valuestring[0]) jid = alt;
        }
        const cJSON *jmac = cJSON_GetObjectItemCaseSensitive(it, "mac_address");
        if (!cJSON_IsString(jmac) || !jmac->valuestring[0]) {
            const cJSON *alt = cJSON_GetObjectItemCaseSensitive(it, "mac");
            if (cJSON_IsString(alt)) jmac = alt;
        }
        if (!cJSON_IsString(jid) || !id_valid(jid->valuestring)) return -1;
        if (jmac && !cJSON_IsString(jmac) && !cJSON_IsNull(jmac)) return -1;
        bool has;
        if (!mac_normalize(cJSON_IsString(jmac) ? jmac->valuestring : "", items[cnt].mac, &has)) return -1;
        strncpy(items[cnt].id, jid->valuestring, SENSOR_ID_LEN - 1);
        items[cnt].id[SENSOR_ID_LEN - 1] = '\0';
        cnt++;
    }

    /* active[k]: entry k is applied. An entry is rejected (not applied, not counted) when an
     * earlier applied entry with a different device_id already claims the same MAC in this list:
     * the first claimant in list order wins, like "MAC already owned by another id" in add(). */
    for (int k = 0; k < cnt; k++) {
        active[k] = true;
        if (!items[k].mac[0]) continue;
        for (int j = 0; j < k; j++)
            if (active[j] && strcmp(items[j].mac, items[k].mac) == 0 &&
                strcmp(items[j].id, items[k].id) != 0) { active[k] = false; break; }
    }

    lock();
    memcpy(saved_reg, s_reg, sizeof(s_reg));
    memcpy(saved_disc, s_disc, sizeof(s_disc));

    /* 1. cloud-origin entries absent from the list are removed; local ones are never removed.
     *    An id whose list entries were all rejected is still "listed": it is left unchanged. */
    for (int i = 0; i < SENSOR_REGISTRY_MAX; i++) {
        if (!s_reg[i].used || s_reg[i].origin != SENSOR_ORIGIN_CLOUD) continue;
        bool listed = false;
        for (int k = 0; k < cnt; k++) if (strcmp(items[k].id, s_reg[i].id) == 0) { listed = true; break; }
        if (!listed) s_reg[i].used = false;
    }
    /* 1b. capacity: local entries are never evicted. A new id that finds no free slot is skipped
     *     (not applied, not counted); it fits on a later delivery once a slot is freed. Decided
     *     before any MAC is released so a skipped entry changes nothing. */
    int free_slots = SENSOR_REGISTRY_MAX - reg_count();
    for (int k = 0; k < cnt; k++) {
        if (!active[k] || find_id(items[k].id) >= 0) continue;
        bool earlier = false;
        for (int j = 0; j < k; j++)
            if (active[j] && strcmp(items[j].id, items[k].id) == 0) { earlier = true; break; }
        if (earlier) continue;
        if (free_slots > 0) free_slots--;
        else active[k] = false;
    }
    /* 2. resolve MAC claims against the current holders (origins as they were before this list).
     *    A local-origin holder under another id keeps its MAC unless the list itself moves that
     *    holder to a different MAC; the claimant is still applied but keeps whatever MAC it
     *    already had. A cloud-origin holder gives the MAC up to the explicit claim. Dropping one
     *    claim can cancel a holder's move, so iterate until stable (claims only get dropped). */
    for (bool again = true; again; ) {
        again = false;
        for (int k = 0; k < cnt; k++) {
            if (!active[k] || !items[k].mac[0]) continue;
            int owner = find_mac(items[k].mac);
            if (owner < 0 || strcmp(s_reg[owner].id, items[k].id) == 0) continue;
            if (s_reg[owner].origin != SENSOR_ORIGIN_LOCAL) continue;
            bool moves = false;
            for (int j = 0; j < cnt; j++)
                if (active[j] && strcmp(items[j].id, s_reg[owner].id) == 0 && items[j].mac[0] &&
                    strcmp(items[j].mac, items[k].mac) != 0) { moves = true; break; }
            if (!moves) { items[k].mac[0] = '\0'; again = true; }
        }
    }
    /* 3. release every MAC that is about to be (re)assigned, and the old MAC of every entry that
     *    receives a new one (allows swaps and moves inside one list). */
    for (int k = 0; k < cnt; k++) {
        if (!active[k] || !items[k].mac[0]) continue;
        int owner = find_mac(items[k].mac);
        if (owner >= 0) s_reg[owner].mac[0] = '\0';
        int idx = find_id(items[k].id);
        if (idx >= 0) s_reg[idx].mac[0] = '\0';
    }
    /* 4. apply: listed entries become cloud-origin; an empty incoming MAC keeps the bound one.
     *    After steps 1b-3 upsert cannot fail on MAC or capacity; its result is still counted. */
    int applied = 0;
    for (int k = 0; k < cnt; k++)
        if (active[k] && upsert(items[k].id, items[k].mac, SENSOR_ORIGIN_CLOUD)) applied++;
    /* 5. persist only when the stored content changes (a redelivered retained list is a no-op);
     *    a storage failure rolls RAM back and fails the call. */
    bool ok = true;
    bool changed = false;
    for (int i = 0; i < SENSOR_REGISTRY_MAX && !changed; i++) {
        if (s_reg[i].used != saved_reg[i].used) changed = true;
        else if (s_reg[i].used &&
                 (strcmp(s_reg[i].id, saved_reg[i].id) != 0 ||
                  strcmp(s_reg[i].mac, saved_reg[i].mac) != 0 ||
                  s_reg[i].origin != saved_reg[i].origin)) changed = true;
    }
    if (changed) ok = persist();
    if (!ok) {
        memcpy(s_reg, saved_reg, sizeof(s_reg));
        memcpy(s_disc, saved_disc, sizeof(s_disc));
    }
    unlock();
    return ok ? applied : -1;
}

int sensor_registry_apply_cloud_list(const cJSON *list)
{
    if (!list) return -1;
    const cJSON *arr = list;
    if (cJSON_IsObject(list)) arr = cJSON_GetObjectItemCaseSensitive(list, "devices");
    if (!cJSON_IsArray(arr)) return -1;
    if (cJSON_GetArraySize(arr) > SENSOR_REGISTRY_MAX) return -1;

    apply_scratch_t *S = calloc(1, sizeof(*S));
    if (!S) return -1;
    int r = apply_cloud_list_impl(arr, S);
    free(S);
    return r;
}

/* ── resolve / offline ───────────────────────────────────────────────────── */

bool sensor_registry_resolve(const char *mac, const char *adv_name, char *out_id, size_t out_sz)
{
    char norm[MAC_STR_LEN]; bool has;
    if (!out_id || out_sz == 0) return false;
    if (!mac_normalize(mac, norm, &has)) return false;
    bool found = false;
    lock();
    int idx = has ? find_mac(norm) : -1;
    if (idx < 0 && has && adv_name && adv_name[0]) {
        int byname = find_id(adv_name);
        /* bind only a MAC-less entry whose device_id equals the advertised name */
        if (byname >= 0 && s_reg[byname].mac[0] == '\0') {
            strncpy(s_reg[byname].mac, norm, MAC_STR_LEN - 1);
            discovered_remove_mac(norm);
            (void)persist();
            idx = byname;
        }
    }
    if (idx >= 0) {
        strncpy(out_id, s_reg[idx].id, out_sz - 1);
        out_id[out_sz - 1] = '\0';
        found = true;
    }
    unlock();
    return found;
}

bool sensor_registry_mark_seen(const char *device_id)
{
    bool back = false;
    lock();
    int idx = find_id(device_id);
    if (idx >= 0) {
        s_reg[idx].last_seen = esp_timer_get_time();
        back = s_reg[idx].offline;
        s_reg[idx].offline = false;
    }
    unlock();
    return back;
}

int sensor_registry_poll_offline(char out_ids[][SENSOR_ID_LEN], int max)
{
    int n = 0;
    if (!out_ids || max <= 0) return 0;
    lock();
    int64_t now = esp_timer_get_time();
    for (int i = 0; i < SENSOR_REGISTRY_MAX && n < max; i++) {
        if (!s_reg[i].used || s_reg[i].offline) continue;
        if (now - s_reg[i].last_seen > SENSOR_OFFLINE_TIMEOUT_US) {
            s_reg[i].offline = true;
            record_drop(&s_health[i], now);
            strncpy(out_ids[n], s_reg[i].id, SENSOR_ID_LEN - 1);
            out_ids[n][SENSOR_ID_LEN - 1] = '\0';
            n++;
        }
    }
    unlock();
    return n;
}

/* ── input check / FAULTY / unstable ─────────────────────────────────────── */

bool sensor_reading_in_range(float temperature, bool has_humidity, float humidity)
{
    if (!isfinite(temperature) || temperature < SENSOR_TEMP_MIN_C || temperature > SENSOR_TEMP_MAX_C)
        return false;
    if (!has_humidity) return true;
    return isfinite(humidity) && humidity >= SENSOR_HUM_MIN_PCT && humidity <= SENSOR_HUM_MAX_PCT;
}

bool sensor_registry_note_reading(const char *device_id, bool in_range)
{
    bool use = false;
    lock();
    int idx = find_id(device_id);
    if (idx >= 0) {
        health_t *h = &s_health[idx];
        int64_t now = esp_timer_get_time();
        if (!h->faulty) {
            use = in_range;
            if (!in_range) {
                if (!h->has_ref) { h->has_ref = true; h->ref_us = now; }
                if (now - h->ref_us >= SENSOR_FAULT_AFTER_US) {
                    h->faulty = true;
                    h->faulty_unpolled = true;
                    h->recovering = false;
                    record_drop(h, now);
                }
            }
        } else if (!in_range) {
            h->recovering = false;
        } else {
            if (!h->recovering || now - h->recover_last_us > SENSOR_OFFLINE_TIMEOUT_US) {
                h->recovering = true;
                h->recover_start_us = now;
            }
            h->recover_last_us = now;
            if (now - h->recover_start_us >= SENSOR_RECOVER_AFTER_US) {
                h->faulty = false;
                h->faulty_unpolled = false;
                h->recovering = false;
                use = true;
            }
        }
        if (use) {
            h->has_ref = true;
            h->ref_us = now;
            h->usable = true;
        }
    }
    unlock();
    return use;
}

bool sensor_registry_is_faulty(const char *device_id)
{
    lock();
    int idx = find_id(device_id);
    bool r = idx >= 0 && s_health[idx].faulty;
    unlock();
    return r;
}

bool sensor_registry_is_silent(const char *device_id)
{
    lock();
    int idx = find_id(device_id);
    bool r = idx < 0 || s_reg[idx].offline ||
             esp_timer_get_time() - s_reg[idx].last_seen > SENSOR_OFFLINE_TIMEOUT_US;
    unlock();
    return r;
}

int sensor_registry_poll_faulty(char out_ids[][SENSOR_ID_LEN], int max)
{
    int n = 0;
    if (!out_ids || max <= 0) return 0;
    lock();
    for (int i = 0; i < SENSOR_REGISTRY_MAX && n < max; i++) {
        if (!s_reg[i].used || !s_health[i].faulty_unpolled) continue;
        s_health[i].faulty_unpolled = false;
        strncpy(out_ids[n], s_reg[i].id, SENSOR_ID_LEN - 1);
        out_ids[n][SENSOR_ID_LEN - 1] = '\0';
        n++;
    }
    unlock();
    return n;
}

bool sensor_registry_next_unstable(sensor_unstable_t *out)
{
    bool found = false;
    if (!out) return false;
    lock();
    int64_t now = esp_timer_get_time();
    for (int i = 0; i < SENSOR_REGISTRY_MAX && !found; i++) {
        health_t *h = &s_health[i];
        if (!s_reg[i].used || !h->report_pending) continue;
        if (now - h->drop_us[0] > SENSOR_UNSTABLE_WINDOW_US) {
            h->report_pending = false;
            continue;
        }
        strncpy(out->device_id, s_reg[i].id, SENSOR_ID_LEN - 1);
        out->device_id[SENSOR_ID_LEN - 1] = '\0';
        out->drops = drops_in_window(h, now);
        out->last_drop_age_us = now - h->drop_us[0];
        h->handed_seq = h->drop_seq;
        found = true;
    }
    unlock();
    return found;
}

void sensor_registry_unstable_reported(const char *device_id)
{
    lock();
    int idx = find_id(device_id);
    /* a drop recorded after the report was handed out stays pending */
    if (idx >= 0 && s_health[idx].handed_seq == s_health[idx].drop_seq)
        s_health[idx].report_pending = false;
    unlock();
}

/* ── discovered table ────────────────────────────────────────────────────── */

void sensor_registry_note_discovered(const char *mac, const char *name, int rssi,
                                     float temperature, bool has_humidity, float humidity)
{
    char norm[MAC_STR_LEN]; bool has;
    if (!mac_normalize(mac, norm, &has) || !has) return;
    lock();
    if (find_mac(norm) < 0) {
        int slot = -1;
        for (int i = 0; i < SENSOR_DISCOVERED_MAX; i++)
            if (s_disc[i].used && strcmp(s_disc[i].mac, norm) == 0) { slot = i; break; }
        if (slot < 0) {
            for (int i = 0; i < SENSOR_DISCOVERED_MAX; i++)
                if (!s_disc[i].used) { slot = i; break; }
        }
        if (slot < 0) {                                  /* full: evict the oldest */
            slot = 0;
            for (int i = 1; i < SENSOR_DISCOVERED_MAX; i++)
                if ((int32_t)(s_disc[i].seq - s_disc[slot].seq) < 0) slot = i;
        }
        disc_entry_t *d = &s_disc[slot];
        memset(d, 0, sizeof(*d));
        d->used = true;
        strncpy(d->mac, norm, MAC_STR_LEN - 1);
        if (name) strncpy(d->name, name, NAME_LEN - 1);
        d->rssi = rssi;
        d->temperature = temperature;
        d->has_humidity = has_humidity;
        d->humidity = humidity;
        d->seq = ++s_disc_seq;
    }
    unlock();
}

int sensor_registry_discovered_count(void)
{
    int n = 0;
    lock();
    for (int i = 0; i < SENSOR_DISCOVERED_MAX; i++) if (s_disc[i].used) n++;
    unlock();
    return n;
}

cJSON *sensor_registry_discovered_json(void)
{
    cJSON *arr = cJSON_CreateArray();
    if (!arr) return NULL;
    lock();
    for (int i = 0; i < SENSOR_DISCOVERED_MAX; i++) {
        if (!s_disc[i].used) continue;
        cJSON *o = cJSON_CreateObject();
        if (!o) break;
        cJSON_AddStringToObject(o, "mac_address", s_disc[i].mac);
        cJSON_AddStringToObject(o, "name", s_disc[i].name);
        cJSON_AddNumberToObject(o, "rssi", s_disc[i].rssi);
        cJSON_AddNumberToObject(o, "temperature", s_disc[i].temperature);
        if (s_disc[i].has_humidity) cJSON_AddNumberToObject(o, "humidity", s_disc[i].humidity);
        cJSON_AddItemToArray(arr, o);
    }
    unlock();
    return arr;
}
