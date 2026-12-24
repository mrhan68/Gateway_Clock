# Hợp Đồng Dữ Liệu và Lược Đồ Chi Tiết (Data Contracts & Schemas Specification)

- **Dự án:** Smart Clock as Edge IoT Gateway
- **Tài liệu tham chiếu gốc (Frozen):** [fsd-smart-clock-gateway.md](file:///home/chien/ai-workspace/qwen-test/fsd-smart-clock-gateway.md)
- **Mã nguồn thực thi:** [firmware/main/event_bus.h](file:///home/chien/ai-workspace/qwen-test/firmware/main/event_bus.h), [firmware/main/sync_queue.h](file:///home/chien/ai-workspace/qwen-test/firmware/main/sync_queue.h), [firmware/main/sd_logger.h](file:///home/chien/ai-workspace/qwen-test/firmware/main/sd_logger.h), [test/host/test_sync_queue.c](file:///home/chien/ai-workspace/qwen-test/test/host/test_sync_queue.c)
- **Truy vết yêu cầu kỹ thuật:** `Traces to: FR-EVT-01 / FR-BLE-01 / FR-MQTT-01 / FR-ST-01 / FR-SD-01 / FR-SD-02 / FR-CFG-01 / FR-CFG-02`

---

## 1. Đặc Tả Gói Tin Quảng Bá Vô Tuyến BLE (BLE Advertisement Packet Specification)

Phân hệ BLE Telemetry Adapter tiếp nhận dữ liệu đo lường môi trường thông qua hai khuôn dạng gói tin quảng bá tiêu chuẩn không cần kết nối:

```mermaid
flowchart TD
    RAW["Gói tin BLE Advertisement thô (Tối đa 31 Bytes)"]
    PARSE{"Kiểm tra Service Data UUID"}

    subgraph ESS["Chuẩn 1: Environmental Sensing Service (0x181A)"]
        UUID_181A["Service Data UUID = 0x181A"]
        TEMP_181A["Nhiệt độ (Int16, Scale 0.01°C)"]
        HUM_181A["Độ ẩm (Uint16, Scale 0.01%RH)"]
    end

    subgraph BTHOME["Chuẩn 2: BTHome V2 Protocol (0xFCD2)"]
        UUID_FCD2["Service Data UUID = 0xFCD2"]
        HDR["Header: BTHome V2 Flags"]
        OBJ_TEMP["Object 0x02: Nhiệt độ (Int16, Scale 0.01°C)"]
        OBJ_HUM["Object 0x03: Độ ẩm (Uint16, Scale 0.01%RH)"]
        OBJ_BAT["Object 0x01: Dung lượng pin (Uint8, Scale 1%)"]
    end

    RAW --> PARSE
    PARSE -->|UUID 0x181A| UUID_181A --> TEMP_181A & HUM_181A
    PARSE -->|UUID 0xFCD2| UUID_FCD2 --> HDR --> OBJ_TEMP & OBJ_HUM & OBJ_BAT
```

### 1.1 Cấu Trúc Byte Chuẩn Environmental Sensing Service (UUID `0x181A`)
Phổ biến trên firmware tùy biến (Custom Firmware ATC/pvvx) của cảm biến nhiệt ẩm Xiaomi Mijia LYWSD03MMC:

| Offset Byte | Độ Dài | Tên Trường | Kiểu Dữ Liệu | Thứ Tự Byte | Mô Tả Kỹ Thuật |
|:---:|:---:|---|---|:---:|---|
| `0x00` | 1 Byte | AD Length | `uint8_t` | - | Chiều dài khối dữ liệu AD Structure. |
| `0x01` | 1 Byte | AD Type | `uint8_t` | - | `0x16` (Service Data - 16-bit UUID). |
| `0x02..0x03` | 2 Bytes | Service UUID | `uint16_t` | Little-Endian | Giá trị cố định `0x181A` (GATT ESS UUID). |
| `0x04..0x05` | 2 Bytes | Temperature | `int16_t` | Little-Endian | Nhiệt độ có dấu, bước chia $0.01^\circ\text{C}$ (VD: `0x0A28` = $2600 \rightarrow 26.00^\circ\text{C}$). |
| `0x06..0x07` | 2 Bytes | Humidity | `uint16_t` | Little-Endian | Độ ẩm tương đối, bước chia $0.01\%\text{RH}$ (VD: `0x157C` = $5500 \rightarrow 55.00\%\text{RH}$). |
| `0x08` | 1 Byte | Battery Level | `uint8_t` | - | Dung lượng pin phần trăm: $0 \dots 100\%$. |

### 1.2 Cấu Trúc Byte Giao Thức Mở BTHome V2 (UUID `0xFCD2`)
Chuẩn BTHome mã hóa dạng TLV (Type-Length-Value) linh hoạt:

| Offset Byte | Độ Dài | Tên Trường | Kiểu Dữ Liệu | Mô Tả & Quy Tắc Giải Mã |
|:---:|:---:|---|---|---|
| `0x00` | 1 Byte | AD Length | `uint8_t` | Tổng chiều dài trường AD Service Data. |
| `0x01` | 1 Byte | AD Type | `uint8_t` | `0x16` (Service Data - 16-bit UUID). |
| `0x02..0x03` | 2 Bytes | Service UUID | `uint16_t` LE | `0xFCD2` (Định danh chuẩn đăng ký BTHome V2). |
| `0x04` | 1 Byte | BTHome Header | `uint8_t` | Bit 0: Encrypted (0: Plaintext, 1: AES-CCM), Bits 5..7: Phiên bản = `0x02`. |
| `0x05` | 1 Byte | Object ID 1 | `uint8_t` | `0x02` (Mã cảm biến Nhiệt độ). |
| `0x06..0x07` | 2 Bytes | Data 1 | `int16_t` LE | Giá trị nhiệt độ (Hệ số tỉ lệ: $\times 0.01^\circ\text{C}$). |
| `0x08` | 1 Byte | Object ID 2 | `uint8_t` | `0x03` (Mã cảm biến Độ ẩm). |
| `0x09..0x0A` | 2 Bytes | Data 2 | `uint16_t` LE | Giá trị độ ẩm (Hệ số tỉ lệ: $\times 0.01\%\text{RH}$). |
| `0x0B` | 1 Byte | Object ID 3 | `uint8_t` | `0x01` (Mã trạng thái Pin). |
| `0x0C` | 1 Byte | Data 3 | `uint8_t` | Dung lượng pin $0 \dots 100\%$. |

---

## 2. Mã Định Danh Sự Kiện và Cấu Trúc Dữ Liệu Event Bus

Được chuẩn hóa tại [firmware/main/event_bus.h](file:///home/chien/ai-workspace/qwen-test/firmware/main/event_bus.h), phục vụ làm hợp đồng giao tiếp giữa các phân hệ:

```c
typedef enum {
    EVT_NONE = 0,
    EVT_WIFI_PROVISIONING_STARTED,     // Bắt đầu chế độ SoftAP Captive Portal
    EVT_WIFI_CREDENTIALS_RECEIVED,     // Đã nhận SSID/Mật khẩu từ Web
    EVT_WIFI_CONNECTED,                // Wi-Fi Station kết nối thành công
    EVT_WIFI_LOST,                     // Mất kết nối Wi-Fi
    EVT_BLE_DEVICE_DATA,               // Dữ liệu đo đạc mới từ cảm biến BLE
    EVT_BLE_COMMAND_REQUEST,            // Yêu cầu điều khiển thiết bị BLE
    EVT_DEVICE_OFFLINE_ALERT,          // Cảm biến mất tín hiệu > 60s
    EVT_SD_STATUS_CHANGED,             // Cắm/rút hoặc dung lượng thẻ SD thay đổi
    EVT_CONFIG_RELOAD_REQUEST,         // Yêu cầu nạp lại toàn bộ file JSON
    EVT_MQTT_MESSAGE_RECEIVED,         // Nhận bản tin MQTT thô từ Broker
    EVT_MQTT_CONNECTED,                // MQTT bắt tay thành công
    EVT_MQTT_DISCONNECTED,             // Mất kết nối MQTT Broker
    EVT_DEVICE_COMMAND_REQUEST,        // Lệnh điều khiển rơ-le từ Cloud/CLI
    EVT_RULE_ACTION_REQUEST,           // Lệnh kích hoạt sinh ra từ Rule Engine
    EVT_COMMAND_RESPONSE,              // Phản hồi ACK kết quả thực thi lệnh
    EVT_RELAY_STATE_CHANGED,           // Trạng thái rơ-le vật lý thay đổi
    EVT_SCHEDULE_AUTOMATION_TRIGGERED, // Lịch tự động đến giờ kích hoạt
    EVT_SCHEDULE_ALARM_TRIGGERED,      // Báo thức reo (Buzzer + OLED)
    EVT_SENSOR_VALUE_INVALID,          // Dữ liệu cảm biến lỗi/vượt ngưỡng
    EVT_BUTTON_ALARM_STOP,             // Nút bấm phần cứng tắt còi báo thức
    EVT_BUTTON_SCREEN_NEXT,            // Nút bấm phần cứng chuyển trang OLED
    EVT_DISPLAY_UPDATE_REQUEST,        // Yêu cầu vẽ lại màn hình OLED
    EVT_CONFIG_UPDATED_FROM_CLOUD,     // File cấu hình mới tải từ MQTT Downlink
    EVT_EVENT_LOG_APPENDED,            // Đã ghi nối tiếp 1 sự kiện vào nhật ký
    EVT_SYNC_COMPLETED,                // Hoàn tất đồng bộ bù dữ liệu ngoại tuyến
    EVT_SYSTEM_HEARTBEAT,              // Nhịp tim tổng thể
    EVT_MAX_CODES
} gateway_event_code_t;
```

### 2.1 Các Cấu Trúc Payload Dùng Chung (Shared Payloads)

```c
// Payload sự kiện dữ liệu cảm biến BLE (EVT_BLE_DEVICE_DATA)
typedef struct {
    char     device_id[32]; // Mã thiết bị (vd: "sensor_temp_01")
    union {
        float temperature;  // Nhiệt độ (°C)
        float value;        // Tương thích ngược
    };
    float    humidity;      // Độ ẩm (%RH)
    float    battery_pct;   // Mức pin (0 - 100%)
    bool     valid;         // false -> Rule Engine bắt buộc áp dụng Safe-Default
    uint32_t timestamp;     // Thời gian đọc (UNIX epoch từ RTC)
} ble_telemetry_t;

// Payload trạng thái rơ-le vật lý (EVT_RELAY_STATE_CHANGED)
typedef struct {
    int      relay_id;      // 1: Fan, 2: Heater, 3: Dehumidifier, 4: Aux
    char     device_id[32]; // "relay_1", "relay_2", ...
    bool     state;         // true: ON, false: OFF
    char     reason[32];    // "MANUAL_CMD", "RULE_TRIGGER", "SAFETY_CUTOFF", "SENSOR_OFFLINE"
    uint32_t timestamp;     // UTC epoch; 0 khi chưa có giờ tin cậy
    int64_t  monotonic_time_us; // esp_timer_get_time() lúc chuyển mạch
} relay_state_changed_t;

// Payload yêu cầu điều khiển (EVT_DEVICE_COMMAND_REQUEST)
typedef struct {
    char     command_id[40];       // UUID v4 định danh lệnh duy nhất
    char     target_device_id[32]; // Thiết bị nhận lệnh
    char     action[32];           // "ON", "OFF", "SET:75", "TOGGLE"
    uint32_t ttl_seconds;          // Thời hạn hiệu lực của lệnh (mặc định 60s)
    uint32_t timestamp;            // Epoch thời điểm phát lệnh
} device_command_req_t;

// Payload phản hồi kết quả thực thi lệnh (EVT_COMMAND_RESPONSE)
typedef struct {
    char     command_id[40];       // Khớp chính xác với command_id của yêu cầu
    char     target_device_id[32]; // Thiết bị thực thi
    bool     success;              // true nếu hoàn thành, false nếu có lỗi
    int      error_code;           // 0..5, xem bảng mã ở mục 4.2 (mã 3 có hai nghĩa)
    char     message[64];          // Thông điệp kết quả
    uint32_t executed_at;          // UTC epoch; 0 khi chưa có giờ tin cậy
} command_ack_t;

// Payload hành động do Rule Engine kích hoạt (EVT_RULE_ACTION_REQUEST)
typedef struct {
    char     command_id[40];       // Tự sinh UUID cho action
    char     target_device_id[32]; // Thiết bị mục tiêu
    union {
        char command[32];          // "ON", "OFF", "SET:75"
        char action_command[32];
    };
    uint32_t timestamp;            // Epoch
    int      source_rule_id;       // ID của luật phát sinh lệnh
} rule_action_request_t;
```

> [!NOTE]
> `/* ponytail: Toàn bộ payload trên Event Bus sử dụng cấu trúc phẳng C POD (Plain Old Data) với mảng chuỗi cố định kích thước (16..36 bytes), không chứa con trỏ động lồng nhau (no nested heap pointers). Nhờ vậy, Dispatcher chỉ cần 1 lệnh free(evt.data) duy nhất là giải phóng sạch 100% bộ nhớ. */`

---

## 3. Lược Đồ JSON Hệ Thống Tệp Cục Bộ (Local JSON Schemas)

Các file cấu hình được lưu trên phân vùng LittleFS `/storage/` (tương thích SPIFFS):

### 3.1 Cấu Hình Tổng Thể: `/storage/config.json`
```json
{
  "$schema": "http://json-schema.org/draft-07/schema#",
  "title": "GatewayConfig",
  "type": "object",
  "required": ["gateway_id", "mqtt_broker_uri", "timezone"],
  "properties": {
    "gateway_id": { "type": "string", "pattern": "^[a-zA-Z0-9_-]{3,32}$" },
    "mqtt_broker_uri": { "type": "string", "format": "uri" },
    "mqtt_port": { "type": "integer", "default": 1883 },
    "mqtt_client_id": { "type": "string" },
    "timezone": { "type": "string", "default": "ICT-7" },
    "ntp_server": { "type": "string", "default": "pool.ntp.org" },
    "ble_whitelist": {
      "type": "array",
      "items": {
        "type": "object",
        "required": ["mac", "device_id"],
        "properties": {
          "mac": { "type": "string", "pattern": "^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$" },
          "device_id": { "type": "string" },
          "type": { "type": "string", "enum": ["environmental", "button", "beacon"] }
        }
      }
    }
  }
}
```

### 3.2 Luật Tự Động Hóa Cục Bộ: `/storage/rules.json`
```json
{
  "$schema": "http://json-schema.org/draft-07/schema#",
  "title": "AutomationRules",
  "type": "array",
  "items": {
    "type": "object",
    "required": ["rule_id", "name", "sensor_id", "condition", "operator", "threshold", "action_device_id", "action_command", "enabled"],
    "properties": {
      "rule_id": { "type": "integer" },
      "name": { "type": "string", "maxLength": 32 },
      "sensor_id": { "type": "string", "maxLength": 32 },
      "condition": { "type": "string", "enum": ["temperature", "humidity", "battery"] },
      "operator": { "type": "string", "enum": [">", "<", ">=", "<=", "=="] },
      "threshold": { "type": "number" },
      "hysteresis": { "type": "number", "default": 1.5 },
      "action_device_id": { "type": "string", "maxLength": 32 },
      "action_command": { "type": "string", "enum": ["ON", "OFF", "TOGGLE"] },
      "lockout_seconds": { "type": "integer", "default": 300 },
      "enabled": { "type": "boolean" }
    }
  }
}
```

### 3.3 Lịch Biểu và Báo Thức: `/storage/schedule.json`
```json
{
  "$schema": "http://json-schema.org/draft-07/schema#",
  "title": "LocalSchedules",
  "type": "array",
  "items": {
    "type": "object",
    "required": ["id", "type", "time", "action_device_id", "action_command", "enabled"],
    "properties": {
      "id": { "type": "integer" },
      "name": { "type": "string", "maxLength": 32 },
      "type": { "type": "string", "enum": ["alarm", "automation"] },
      "time": { "type": "string", "pattern": "^([01][0-9]|2[0-3]):[0-5][0-9]$" },
      "repeat_days": {
        "type": "array",
        "items": { "type": "integer", "minimum": 0, "maximum": 6 },
        "description": "0: Chủ Nhật, 1: Thứ Hai, ..., 6: Thứ Bảy"
      },
      "one_time_date": { "type": "string", "format": "date" },
      "action_device_id": { "type": "string" },
      "action_command": { "type": "string" },
      "enabled": { "type": "boolean" }
    }
  }
}
```

### 3.4 Nhật Ký Sự Kiện: `/storage/event_log.json` (Newline-Delimited JSON)
Mỗi dòng là một đối tượng JSON độc lập:
```json
{"timestamp": 1726800000, "event": "RELAY_STATE_CHANGED", "device_id": "relay_1", "state": true, "reason": "RULE_TRIGGER"}
{"timestamp": 1726800005, "event": "ALARM_STOPPED", "source": "BUTTON_GPIO_4", "duration_s": 12}
```

---

## 4. Hợp Đồng Giao Thức MQTT (Topics & Wire Payloads)

Toàn bộ thông điệp sử dụng chuẩn mã hóa chuỗi JSON UTF-8:

### 4.1 Danh Mục Topics Chuẩn Hóa
- `gateway/{gateway_id}/status`: Trạng thái sống còn (Retained, LWT, QoS 1).
- `gateway/{gateway_id}/telemetry`: Đo lường cảm biến trực tiếp & định kỳ gateway (QoS 0; `v:1`, `ts` chỉ khi `rtc_is_valid()`).
- `gateway/{gateway_id}/device/{device_id}/command`: Lệnh điều khiển từ Cloud xuống thiết bị (QoS 1; khử trùng ring 16 lệnh qua `mqtt_cmd_guard`).
- `gateway/{gateway_id}/device/{device_id}/command_ack`: Phản hồi kết quả thực thi lệnh lên Cloud (QoS 1).
- `gateway/{gateway_id}/telemetry/batch`: Dữ liệu bù lưu trữ ngoại tuyến từ thẻ SD (QoS 1).
- `gateway/{gateway_id}/config/schedule`: Đồng bộ lịch biểu & luật từ Cloud xuống (QoS 1, Retained).
- `gateway/{gateway_id}/config/devices`: Danh sách cảm biến BLE đã đăng ký từ Cloud xuống (QoS 1, Retained).
- `gateway/{gateway_id}/events`: Dòng sự kiện kiểm toán hệ thống (Audit Events, QoS 1).

### 4.2 Cấu Trúc Payloads Chi Tiết (khớp fw 2.4.0)

#### Live Telemetry Uplink (`gateway/{id}/telemetry`, VD-08 / VD-28):
- **Cảm biến BLE (`payload[256]`):**
```json
{
  "v": 1,
  "device_id": "ble_sensor_01",
  "temperature": 28.50,
  "humidity": 65.20,
  "ts": 1765612800,
  "uptime_s": 86400,
  "valid": true
}
```
  - `humidity` bị bỏ hẳn khi `!t->has_humidity`.
  - `ts` (UTC epoch) **chỉ** gắn khi `rtc_is_valid() == true` (bỏ khi đồng hồ chưa tin cậy).
  - Backend (`website/backend/src/mqtt/broker.js`) đọc `rawTs = data.ts ?? data.timestamp`, kiểm tra qua `parseTimestamp`/`checkTimestamp` rồi dùng làm `recordedAt` (fallback `now` khi vắng `ts`).
- **Định kỳ gateway (`payload[288]`):** `{"v":1[,"ts":...],"uptime_s":...,"free_heap":...,"ip":"...","rtc_time":"..."[,"temperature":...,"humidity":...]}`.

#### Downlink Command (`gateway/{id}/device/{did}/command`, VD-26):
```json
{
  "command_id": "550e8400-e29b-41d4-a716-446655440000",
  "target_device_id": "relay_1",
  "command": "ON",
  "ttl_seconds": 60,
  "issued_at": 1765612800
}
```
  - Hỗ trợ cả `"command"`/`"action"` và `"issued_at"`/`"timestamp"`. Từ chối retained, thiếu trường, hoặc `issued_at < 1704067200`.
  - `ttl_seconds` kẹp trong `[1, 300]` s (mặc định `60` s); `MAX_FUTURE_S = 300` s.
  - **Lệnh trùng `command_id`** (ring nhớ **16 lệnh** gần nhất, `MQTT_CMD_GUARD_RING_SIZE = 16`):
    - Lệnh trước đã có kết quả: gateway **gửi lại đúng ACK đã lưu** và **không thực thi lại**. Bước này chạy trước khi xét TTL, nên lệnh trùng đã quá hạn vẫn nhận ACK cũ. ACK `EXPIRED` cũng được lưu và gửi lại như vậy; ACK `INVALID_CMD` thì không lưu.
    - Lệnh trước đang chạy, chưa quá 5 s: bỏ qua, không gửi ACK.
    - Lệnh trước quá 5 s vẫn chưa có ACK: xét lại như lệnh mới, gồm cả TTL.
  - Đồng hồ chưa tin cậy: TTL tính theo neo là `issued_at` của lệnh hợp lệ đầu tiên cộng thời gian đơn điệu đã trôi qua.

#### Command ACK Uplink (`gateway/{id}/device/{did}/command_ack`):
```json
{
  "command_id": "550e8400-e29b-41d4-a716-446655440000",
  "relay_id": 1,
  "state": "ON",
  "success": true,
  "error_code": 0,
  "message": "Relay turned ON successfully",
  "executed_at": 1765612801
}
```

`relay_id` và `state` chỉ có trong ACK của relay. `executed_at` là UTC epoch (giây) khi đồng hồ gateway tin cậy (`rtc_is_valid()`). Khi chưa có giờ tin cậy, ACK từ relay và ACK `INVALID_CMD` gửi `0`; ACK `EXPIRED` gửi giờ ước lượng theo neo tương đối của bộ lọc lệnh. Trường này không bao giờ mang uptime.

| `error_code` | Nơi phát | Ý nghĩa | `message` |
|:---:|---|---|---|
| `0` | `relay_controller.c` | Thực thi thành công | `Relay turned ON successfully` / `Relay turned OFF successfully` |
| `1` | — | `TIMEOUT`: có định nghĩa trong `mqtt_cmd_guard.h` nhưng fw 2.4.0 không gửi | — |
| `2` | `mqtt_cmd_guard.c` | `INVALID_CMD`: bản tin retained, thiếu trường, hoặc `issued_at < 1704067200` | `INVALID_CMD` |
| `2` | `relay_controller.c` | Action không hỗ trợ trên relay hợp lệ | `Unsupported action` |
| `3` | `mqtt_cmd_guard.c` | `EXPIRED`: quá hạn TTL hoặc lệch tương lai > 300 s | `EXPIRED` |
| `3` | `relay_controller.c` | `ERR_RELAY_INTERLOCK_CONFLICT`: bật sưởi khi quạt đang bật | `Cannot turn ON Heater while Fan is running` |
| `4` | `relay_controller.c` | `ERR_RELAY_DWELL_LOCKED`: máy nén (relay 3) chưa đủ 180 s nghỉ | `Compressor dwell locked (180s)` |
| `5` | `relay_controller.c` | `ERR_RELAY_LOCKOUT_ACTIVE`: sưởi (relay 2) đang bị khoá an toàn 300 s | `Heater safety lockout active (300s)` |

**Mã `3` có hai nghĩa** (`EXPIRED` và xung đột interlock), nên bên nhận phải đọc thêm `message` để phân biệt: chỉ lệnh quá hạn mới có `message` đúng bằng `"EXPIRED"`.

Lệnh MQTT hợp lệ nhưng gửi tới thiết bị không phải relay của gateway thì **không có ACK**: `relay_controller.c` bỏ qua lệnh đó. Lỗi `Invalid target device ID` (mã `2`) không phát sinh trên đường MQTT.

#### Giờ của sự kiện (`events`, `device/{did}/action`, `alarm`)

Bản tin relay đổi trạng thái, rule kích hoạt và báo thức có trường `timestamp` (UTC epoch) khi đồng hồ tin cậy, và bỏ hẳn trường này khi chưa. Backend (`eventTime()` trong `broker.js`) dùng giờ gateway khi giá trị hợp lệ và cũ hơn 10 s; ngược lại (vắng, `0`, ngoài biên, mới trong 10 s hoặc ở tương lai) dùng giờ nhận. Nhờ vậy sự kiện được broker giữ lúc backend ngủ vẫn ghi đúng lúc xảy ra.

#### Batch Backfill Uplink (`gateway/{id}/telemetry/batch`):
```json
{
  "batch_id": "b-1726800500",
  "count": 2,
  "records": [
    {
      "timestamp": 1726799000,
      "record_type": 1,
      "device_id": "ble_sensor_01",
      "value": 27.8
    },
    {
      "timestamp": 1726799010,
      "record_type": 1,
      "device_id": "ble_sensor_01",
      "value": 27.9
    }
  ]
}
```

---

## 5. Định Dạng Nhị Phân Hàng Đợi Ngoại Tuyến (`sync_queue.bin`)

Hàng đợi lưu trữ và chuyển tiếp (Store-and-Forward Sync Queue) được lưu tại `/sdcard/data/sync_queue.bin`.

### 5.1 Cấu Trúc Nhị Phân Chuẩn Cố Định (Standard Layout - Đã Kiểm Thử)
Khớp 100% với [firmware/main/sync_queue.h](file:///home/chien/ai-workspace/qwen-test/firmware/main/sync_queue.h) và kiểm thử máy chủ [test/host/test_sync_queue.c](file:///home/chien/ai-workspace/qwen-test/test/host/test_sync_queue.c):

#### Cấu Trúc File Header (Đúng 24 Bytes, Chuẩn `<IIIIII`):
```
 0                   1                   2                   3
 0 1 2 3 4 5 6 7 8 9 0 1 2 3 4 5 6 7 8 9 0 1 2 3 4 5 6 7 8 9 0 1
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|                    Magic: 0x53594E43 ("SYNC")                 |
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|                  write_offset (Byte con trỏ ghi)               |
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|                  read_offset (Byte con trỏ đã ACK)            |
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|                  total_records (Tổng số bản ghi)              |
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|                  unacked_count (Số bản ghi chờ gửi)           |
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|                  crc32 (Checksum bảo vệ 20 bytes đầu)        |
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
```

```c
typedef struct __attribute__((packed)) {
    uint32_t magic;          // 4 Bytes: 0x53594E43 ("SYNC")
    uint32_t write_offset;   // 4 Bytes: Vị trí byte bắt đầu ghi bản ghi kế
    uint32_t read_offset;    // 4 Bytes: Vị trí byte bản ghi chưa được Cloud ACK
    uint32_t total_records;  // 4 Bytes: Tổng số bản ghi đã ghi vào file
    uint32_t unacked_count;  // 4 Bytes: Số lượng bản ghi còn tồn đọng
    uint32_t crc32;          // 4 Bytes: Checksum CRC32 tính trên 20 bytes đầu
} sync_queue_header_t;       // Kích thước chuẩn cố định: 24 Bytes
```

#### Cấu Trúc Record (Đúng 172 Bytes, Chuẩn `<IBBH32s128sI`):
```
 0                   1                   2                   3
 0 1 2 3 4 5 6 7 8 9 0 1 2 3 4 5 6 7 8 9 0 1 2 3 4 5 6 7 8 9 0 1
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|                      timestamp (4 Bytes Epoch)                |
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|  type (0x01)  |  flags        |       payload_len (2 Bytes)   |
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|                       device_id (32 Bytes)                    |
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|                    payload (128 Bytes JSON)                   |
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
|                  crc32 (Checksum bảo vệ 168 bytes đầu)        |
+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+-+
```

```c
typedef struct __attribute__((packed)) {
    uint32_t timestamp;      // 4 Bytes: Unix epoch, hoặc uptime_s khi flags & SYNC_FLAG_UPTIME_TS
    uint8_t  record_type;    // 1 Byte: 0x01=telemetry, 0x02=event_log, 0x03=command_ack
    uint8_t  flags;          // 1 Byte: SYNC_FLAG_* (Bit 0: QoS1, Bit 1: encrypted, Bit 2: uptime_ts)
    uint16_t payload_len;    // 2 Bytes: Chiều dài chuỗi JSON trong payload (1..127)
    char     device_id[32];  // 32 Bytes: Định danh thiết bị (Null-terminated)
    char     payload[128];   // 128 Bytes: Chuỗi JSON bản tin (Null-terminated)
    uint32_t crc32;          // 4 Bytes: Checksum CRC32 tính trên 168 bytes đầu
} sync_queue_record_t;       // Kích thước chuẩn cố định: 172 Bytes (_Static_assert)
```

### 5.2 Dung Lượng Cấp Phát Trước & Bảo Vệ FAT (Preallocated Ring Buffer)
- **Kích thước file `sync_queue.bin` cố định:** `SYNC_QUEUE_FILE_SIZE = 24 + 50000 * 172 = 8,600,024` Bytes (~8.6 MB, `SYNC_QUEUE_MAX_RECORDS = 50000`, `firmware/main/sync_queue.h`).
- **Cơ chế cấp phát (SD-03, SD-11):** File được cấp phát liên tục ngay khi tạo mới (`esp_vfs_fat_create_contiguous_file`) hoặc mở rộng dần theo từng bước 64 KB và **không bao giờ cắt ngắn** khi drain rỗng, tránh ghi lại bảng FAT liên tục gây hỏng thẻ khi mất điện/rút thẻ nóng.

### 5.3 Thuật Toán Kiểm Định Toàn Vẹn CRC32
- Sử dụng đa thức chuẩn IEEE 802.3 Ethernet:
  $$P(x) = x^{32} + x^{26} + x^{23} + x^{22} + x^{16} + x^{12} + x^{11} + x^{10} + x^8 + x^7 + x^5 + x^4 + x^2 + x + 1$$
  (Mã hexa chuẩn: `0xEDB88320` phản xạ, giá trị khởi tạo `0xFFFFFFFF`).
- Trước khi thực hiện gửi bù bản tin, `sd_log_task` tính lại CRC32 của 168 bytes đầu và so sánh với trường `crc32` lưu ở cuối bản ghi. Nếu không khớp, bản ghi bị coi là hỏng do sụt áp và bị bỏ qua, bảo đảm dữ liệu gửi lên Backend luôn nguyên vẹn.

---

## 6. Trailer Chữ Ký Số OTA (`SOTA`, 128 Bytes — VD-06)

Định nghĩa tại [firmware/main/ota_verify.h](file:///home/chien/ai-workspace/qwen-test/firmware/main/ota_verify.h) và [scripts/ota/sign_firmware.py](file:///home/chien/ai-workspace/qwen-test/scripts/ota/sign_firmware.py). File firmware ký số có cấu trúc: `<unsigned_app.bin><trailer 128 B>`.

| Offset | Độ dài | Trường | Kiểu | Giá trị / Ý nghĩa |
|:---:|:---:|---|---|---|
| `0..3` | 4 Bytes | `magic` | ASCII | `"SOTA"` cố định |
| `4` | 1 Byte | `version` | `uint8_t` | `1` (`OTA_TRAILER_VERSION`) |
| `5` | 1 Byte | `reserved` | `uint8_t` | `0` |
| `6..7` | 2 Bytes | `sig_len` | `uint16_t` LE | Chiều dài chữ ký DER (`8..120`) |
| `8..127` | 120 Bytes | `sig` | `uint8_t[120]` | Chữ ký DER **ECDSA-P256 SHA-256** trên toàn bộ `<unsigned_app.bin>`, đệm `0x00` tới 120 bytes |

- Public key nhúng trong `ota_verify.c`: SubjectPublicKeyInfo DER **91 bytes** (`secp256r1` / P-256).
- `POST /api/system/ota` trả: `400` nếu payload ≤ 128 B / ảnh lỗi, `403 Forbidden` nếu sai trailer hoặc chữ ký, `409 Conflict` nếu `ota_semver_compare(new_ver, cur_ver) < 0`.

---

## 7. Hợp Đồng Xác Thực Web LAN (`VD-09`)

- Mọi endpoint `/api/*` trên mạng LAN bắt buộc header `X-API-Key` (8–32 ký tự, so sánh thời gian hằng `constant_time_eq()`). Thiếu hoặc sai key → `HTTP 401 Unauthorized`.
- Ngoại lệ cho máy khách nối qua SoftAP (`192.168.4.1`), phục vụ luồng provisioning: `GET /scan`, `POST /save` và `/api/wifi/*` không cần key; `GET /api/status` chỉ miễn key khi gateway chưa cấu hình Wi-Fi. Mọi endpoint khác vẫn cần key.
- Dashboard LAN giữ key ở `localStorage.k`, tự gửi kèm header `X-API-Key`.
- `POST /api/system/web_lan` (cần `X-API-Key`): body `{"enabled": true|false}`, lưu NVS key `web_lan_en` (mặc định `true`). Khi `false`, truy cập LAN trả `HTTP 403 Forbidden` (`{"error":"Web LAN disabled"}`) và HTTP server tự dừng nếu không ở chế độ SoftAP.
- Lệnh Serial CLI tương ứng: `config set weblan <on|off>`.
