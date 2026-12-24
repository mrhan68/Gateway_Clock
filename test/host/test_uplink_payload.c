/**
 * @file test_uplink_payload.c
 * @brief Host C Unit Tests for GOAL-065 / VD-08 direct telemetry payload formatting.
 */
#include "test_harness.h"
#include "uplink.h"
#include "cJSON.h"
#include <math.h>
#include <limits.h>
#include <float.h>

static void test_sensor_payload_has_v_and_ts_when_trusted(void)
{
    char buf[UPLINK_SENSOR_PAYLOAD_MAX];
    const uint32_t pkt_ts = 1766217600U;
    int n = uplink_format_sensor_payload(buf, sizeof(buf),
                                         "sensor_living_01", 26.75f,
                                         true, 58.25f,
                                         true, pkt_ts, 1766217610U,
                                         42ULL, true);
    TEST_ASSERT_TRUE(n > 0 && (size_t)n < sizeof(buf));

    cJSON *root = cJSON_Parse(buf);
    TEST_ASSERT_TRUE(root != NULL);

    cJSON *v = cJSON_GetObjectItem(root, "v");
    TEST_ASSERT_TRUE(cJSON_IsNumber(v));
    TEST_ASSERT_EQUAL_INT(1, v->valueint);

    cJSON *ts = cJSON_GetObjectItem(root, "ts");
    TEST_ASSERT_TRUE(cJSON_IsNumber(ts));
    TEST_ASSERT_TRUE((uint32_t)ts->valuedouble == pkt_ts);

    cJSON *dev = cJSON_GetObjectItem(root, "device_id");
    TEST_ASSERT_TRUE(cJSON_IsString(dev));
    TEST_ASSERT_TRUE(strcmp(dev->valuestring, "sensor_living_01") == 0);

    cJSON *temp = cJSON_GetObjectItem(root, "temperature");
    TEST_ASSERT_TRUE(cJSON_IsNumber(temp));
    TEST_ASSERT_TRUE(fabs(temp->valuedouble - 26.75) < 0.001);

    cJSON *hum = cJSON_GetObjectItem(root, "humidity");
    TEST_ASSERT_TRUE(cJSON_IsNumber(hum));
    TEST_ASSERT_TRUE(fabs(hum->valuedouble - 58.25) < 0.001);

    cJSON *up = cJSON_GetObjectItem(root, "uptime_s");
    TEST_ASSERT_TRUE(cJSON_IsNumber(up));
    TEST_ASSERT_EQUAL_INT(42, up->valueint);

    cJSON *valid = cJSON_GetObjectItem(root, "valid");
    TEST_ASSERT_TRUE(cJSON_IsTrue(valid));

    cJSON_Delete(root);
}

static void test_sensor_payload_ts_fallback_to_now_when_pkt_ts_stale(void)
{
    char buf[UPLINK_SENSOR_PAYLOAD_MAX];
    const uint32_t now_epoch = 1766217999U;
    int n = uplink_format_sensor_payload(buf, sizeof(buf),
                                         "sensor_02", 24.50f,
                                         false, 0.0f,
                                         true, 1000U, now_epoch,
                                         99ULL, true);
    TEST_ASSERT_TRUE(n > 0 && (size_t)n < sizeof(buf));

    cJSON *root = cJSON_Parse(buf);
    TEST_ASSERT_TRUE(root != NULL);

    TEST_ASSERT_EQUAL_INT(1, cJSON_GetObjectItem(root, "v")->valueint);
    cJSON *ts = cJSON_GetObjectItem(root, "ts");
    TEST_ASSERT_TRUE(cJSON_IsNumber(ts));
    TEST_ASSERT_TRUE((uint32_t)ts->valuedouble == now_epoch);

    cJSON_Delete(root);
}

static void test_sensor_payload_omits_ts_when_untrusted(void)
{
    char buf[UPLINK_SENSOR_PAYLOAD_MAX];
    int n = uplink_format_sensor_payload(buf, sizeof(buf),
                                         "sensor_03", 25.00f,
                                         true, 55.00f,
                                         false, 1766217600U, 1766217610U,
                                         10ULL, true);
    TEST_ASSERT_TRUE(n > 0 && (size_t)n < sizeof(buf));

    cJSON *root = cJSON_Parse(buf);
    TEST_ASSERT_TRUE(root != NULL);

    TEST_ASSERT_EQUAL_INT(1, cJSON_GetObjectItem(root, "v")->valueint);
    TEST_ASSERT_TRUE(cJSON_GetObjectItem(root, "ts") == NULL);

    cJSON_Delete(root);
}

static void test_sensor_payload_omits_humidity_when_absent(void)
{
    char buf[UPLINK_SENSOR_PAYLOAD_MAX];
    /* Pass 60.0f intentionally to verify it is never fabricated when has_humidity == false */
    int n = uplink_format_sensor_payload(buf, sizeof(buf),
                                         "sensor_temp_only", 31.25f,
                                         false, 60.0f,
                                         true, 1766217600U, 1766217600U,
                                         5ULL, true);
    TEST_ASSERT_TRUE(n > 0 && (size_t)n < sizeof(buf));

    cJSON *root = cJSON_Parse(buf);
    TEST_ASSERT_TRUE(root != NULL);

    TEST_ASSERT_EQUAL_INT(1, cJSON_GetObjectItem(root, "v")->valueint);
    TEST_ASSERT_TRUE(cJSON_GetObjectItem(root, "humidity") == NULL);
    TEST_ASSERT_TRUE(strstr(buf, "\"humidity\"") == NULL);
    TEST_ASSERT_TRUE(cJSON_GetObjectItem(root, "ts") != NULL);

    cJSON_Delete(root);
}

static void test_sensor_payload_no_truncation_max_length_fields(void)
{
    char buf[UPLINK_SENSOR_PAYLOAD_MAX];
    const char *long_id = "sensor_max_len_name_12345678901"; /* 31 chars (fits device_id[32]) */
    TEST_ASSERT_EQUAL_INT(31, (int)strlen(long_id));

    int n = uplink_format_sensor_payload(buf, sizeof(buf),
                                         long_id, -123.45f,
                                         true, 100.00f,
                                         true, UINT32_MAX, UINT32_MAX,
                                         UINT64_MAX, false);
    TEST_ASSERT_TRUE(n > 0 && (size_t)n < sizeof(buf));
    TEST_ASSERT_EQUAL_INT(n, (int)strlen(buf));

    cJSON *root = cJSON_Parse(buf);
    TEST_ASSERT_TRUE(root != NULL);
    TEST_ASSERT_EQUAL_INT(1, cJSON_GetObjectItem(root, "v")->valueint);
    TEST_ASSERT_TRUE(strcmp(cJSON_GetObjectItem(root, "device_id")->valuestring, long_id) == 0);
    TEST_ASSERT_TRUE(cJSON_GetObjectItem(root, "humidity") != NULL);
    TEST_ASSERT_TRUE(cJSON_GetObjectItem(root, "ts") != NULL);
    TEST_ASSERT_TRUE(cJSON_IsFalse(cJSON_GetObjectItem(root, "valid")));
    cJSON_Delete(root);

    /* Guard against NULL / zero-size buffer */
    TEST_ASSERT_EQUAL_INT(-1, uplink_format_sensor_payload(NULL, 10, "s", 1.0f, false, 0.0f, false, 0, 0, 0, true));
    TEST_ASSERT_EQUAL_INT(-1, uplink_format_sensor_payload(buf, 0, "s", 1.0f, false, 0.0f, false, 0, 0, 0, true));
}

static void test_gateway_payload_v_and_ts_trust_gate(void)
{
    char buf[UPLINK_GATEWAY_PAYLOAD_MAX];
    const uint32_t now_epoch = 1766217600U;

    int n = uplink_format_gateway_payload(buf, sizeof(buf),
                                          true, now_epoch,
                                          1234ULL, 180000U,
                                          "192.168.1.42", "2026-12-20 08:00:00",
                                          true, 27.5f, 61.2f);
    TEST_ASSERT_TRUE(n > 0 && (size_t)n < sizeof(buf));

    cJSON *root = cJSON_Parse(buf);
    TEST_ASSERT_TRUE(root != NULL);
    TEST_ASSERT_EQUAL_INT(1, cJSON_GetObjectItem(root, "v")->valueint);
    TEST_ASSERT_TRUE((uint32_t)cJSON_GetObjectItem(root, "ts")->valuedouble == now_epoch);
    TEST_ASSERT_TRUE(cJSON_IsNumber(cJSON_GetObjectItem(root, "uptime_s")));
    TEST_ASSERT_EQUAL_INT(1234, cJSON_GetObjectItem(root, "uptime_s")->valueint);
    TEST_ASSERT_TRUE(fabs(cJSON_GetObjectItem(root, "temperature")->valuedouble - 27.5) < 0.01);
    TEST_ASSERT_TRUE(fabs(cJSON_GetObjectItem(root, "humidity")->valuedouble - 61.2) < 0.01);
    cJSON_Delete(root);

    /* Untrusted time must omit ts while retaining v:1 */
    n = uplink_format_gateway_payload(buf, sizeof(buf),
                                      false, now_epoch,
                                      1234ULL, 180000U,
                                      "192.168.1.42", "1970-01-01 00:00:00",
                                      true, 27.5f, 61.2f);
    TEST_ASSERT_TRUE(n > 0 && (size_t)n < sizeof(buf));

    root = cJSON_Parse(buf);
    TEST_ASSERT_TRUE(root != NULL);
    TEST_ASSERT_EQUAL_INT(1, cJSON_GetObjectItem(root, "v")->valueint);
    TEST_ASSERT_TRUE(cJSON_GetObjectItem(root, "ts") == NULL);
    cJSON_Delete(root);
}

static void test_gateway_payload_humidity_nan_and_no_sensor(void)
{
    char buf[UPLINK_GATEWAY_PAYLOAD_MAX];

    int n = uplink_format_gateway_payload(buf, sizeof(buf),
                                          true, 1766217600U,
                                          50ULL, 150000U,
                                          "10.0.0.2", "2026-12-20 08:05:00",
                                          true, 29.3f, NAN);
    TEST_ASSERT_TRUE(n > 0 && (size_t)n < sizeof(buf));

    cJSON *root = cJSON_Parse(buf);
    TEST_ASSERT_TRUE(root != NULL);
    TEST_ASSERT_EQUAL_INT(1, cJSON_GetObjectItem(root, "v")->valueint);
    TEST_ASSERT_TRUE(cJSON_GetObjectItem(root, "temperature") != NULL);
    TEST_ASSERT_TRUE(cJSON_GetObjectItem(root, "humidity") == NULL);
    cJSON_Delete(root);

    n = uplink_format_gateway_payload(buf, sizeof(buf),
                                      false, 0U,
                                      50ULL, 150000U,
                                      NULL, NULL,
                                      false, 30.0f, 60.0f);
    TEST_ASSERT_TRUE(n > 0 && (size_t)n < sizeof(buf));

    root = cJSON_Parse(buf);
    TEST_ASSERT_TRUE(root != NULL);
    TEST_ASSERT_EQUAL_INT(1, cJSON_GetObjectItem(root, "v")->valueint);
    TEST_ASSERT_TRUE(cJSON_GetObjectItem(root, "ts") == NULL);
    TEST_ASSERT_TRUE(cJSON_GetObjectItem(root, "temperature") == NULL);
    TEST_ASSERT_TRUE(cJSON_GetObjectItem(root, "humidity") == NULL);
    cJSON_Delete(root);
}

static void test_gateway_payload_no_truncation_max_length_fields(void)
{
    char buf[UPLINK_GATEWAY_PAYLOAD_MAX];
    const char *long_rtc = "2026-12-20T23:59:59+07:00_EXTRA"; /* 31 chars (fits rtc_time[32]) */
    TEST_ASSERT_EQUAL_INT(31, (int)strlen(long_rtc));

    int n = uplink_format_gateway_payload(buf, sizeof(buf),
                                          true, UINT32_MAX,
                                          UINT64_MAX, UINT32_MAX,
                                          "255.255.255.255", long_rtc,
                                          true, -123.4f, 100.0f);
    TEST_ASSERT_TRUE(n > 0 && (size_t)n < sizeof(buf));
    TEST_ASSERT_EQUAL_INT(n, (int)strlen(buf));

    cJSON *root = cJSON_Parse(buf);
    TEST_ASSERT_TRUE(root != NULL);
    TEST_ASSERT_EQUAL_INT(1, cJSON_GetObjectItem(root, "v")->valueint);
    TEST_ASSERT_TRUE(cJSON_GetObjectItem(root, "ts") != NULL);
    TEST_ASSERT_TRUE(strcmp(cJSON_GetObjectItem(root, "ip")->valuestring, "255.255.255.255") == 0);
    TEST_ASSERT_TRUE(strcmp(cJSON_GetObjectItem(root, "rtc_time")->valuestring, long_rtc) == 0);
    TEST_ASSERT_TRUE(cJSON_GetObjectItem(root, "temperature") != NULL);
    TEST_ASSERT_TRUE(cJSON_GetObjectItem(root, "humidity") != NULL);
    cJSON_Delete(root);

    TEST_ASSERT_EQUAL_INT(-1, uplink_format_gateway_payload(NULL, 10, false, 0, 0, 0, "", "", false, 0.0f, 0.0f));
    TEST_ASSERT_EQUAL_INT(-1, uplink_format_gateway_payload(buf, 0, false, 0, 0, 0, "", "", false, 0.0f, 0.0f));
}

/* Largest finite floats together with every other field at its maximum: all digits must survive. */
static void test_payloads_keep_all_digits_of_extreme_floats(void)
{
    const char *id31 = "sensor_max_len_name_12345678901";
    const char *rtc31 = "2026-12-20T23:59:59+07:00_EXTRA";
    char sbuf[UPLINK_SENSOR_PAYLOAD_MAX];
    int n = uplink_format_sensor_payload(sbuf, sizeof(sbuf), id31, -FLT_MAX, true, -FLT_MAX,
                                         true, UINT32_MAX, UINT32_MAX, UINT64_MAX, false);
    TEST_ASSERT_TRUE(n > 0 && (size_t)n < sizeof(sbuf));
    TEST_ASSERT_EQUAL_INT(n, (int)strlen(sbuf));
    cJSON *root = cJSON_Parse(sbuf);
    TEST_ASSERT_TRUE(root != NULL);
    TEST_ASSERT_TRUE((float)cJSON_GetObjectItem(root, "temperature")->valuedouble == -FLT_MAX);
    TEST_ASSERT_TRUE((float)cJSON_GetObjectItem(root, "humidity")->valuedouble == -FLT_MAX);
    TEST_ASSERT_TRUE(strstr(sbuf, "\"uptime_s\":18446744073709551615,") != NULL);
    cJSON_Delete(root);

    char gbuf[UPLINK_GATEWAY_PAYLOAD_MAX];
    n = uplink_format_gateway_payload(gbuf, sizeof(gbuf), true, UINT32_MAX, UINT64_MAX, UINT32_MAX,
                                      "255.255.255.255", rtc31, true, -FLT_MAX, -FLT_MAX);
    TEST_ASSERT_TRUE(n > 0 && (size_t)n < sizeof(gbuf));
    TEST_ASSERT_EQUAL_INT(n, (int)strlen(gbuf));
    root = cJSON_Parse(gbuf);
    TEST_ASSERT_TRUE(root != NULL);
    TEST_ASSERT_TRUE((float)cJSON_GetObjectItem(root, "temperature")->valuedouble == -FLT_MAX);
    TEST_ASSERT_TRUE((float)cJSON_GetObjectItem(root, "humidity")->valuedouble == -FLT_MAX);
    TEST_ASSERT_TRUE(strstr(gbuf, "\"uptime_s\":18446744073709551615,") != NULL);
    cJSON_Delete(root);
}

/* A too-small buffer must be visible in the return value so the caller can drop the payload. */
static void test_payload_builders_report_truncation(void)
{
    char small[40];
    int n = uplink_format_sensor_payload(small, sizeof(small), "sensor_01", 25.0f, true, 60.0f,
                                         true, 1766217600U, 1766217600U, 5ULL, true);
    TEST_ASSERT_TRUE(n >= (int)sizeof(small));
    n = uplink_format_gateway_payload(small, sizeof(small), true, 1766217600U, 5ULL, 1000U,
                                      "10.0.0.2", "2026-12-20 08:05:00", true, 25.0f, 60.0f);
    TEST_ASSERT_TRUE(n >= (int)sizeof(small));
}

void run_uplink_payload_tests(void)
{
    RUN_TEST(test_payloads_keep_all_digits_of_extreme_floats);
    RUN_TEST(test_payload_builders_report_truncation);
    RUN_TEST(test_sensor_payload_has_v_and_ts_when_trusted);
    RUN_TEST(test_sensor_payload_ts_fallback_to_now_when_pkt_ts_stale);
    RUN_TEST(test_sensor_payload_omits_ts_when_untrusted);
    RUN_TEST(test_sensor_payload_omits_humidity_when_absent);
    RUN_TEST(test_sensor_payload_no_truncation_max_length_fields);
    RUN_TEST(test_gateway_payload_v_and_ts_trust_gate);
    RUN_TEST(test_gateway_payload_humidity_nan_and_no_sensor);
    RUN_TEST(test_gateway_payload_no_truncation_max_length_fields);
}
