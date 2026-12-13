# Kế hoạch điều chỉnh dự án

> Dựa trên [Danh_Gia_Ky_Thuat_Du_An.md](Danh_Gia_Ky_Thuat_Du_An.md) (mã lỗi B1, M1… giữ nguyên) và [Doi_Soat_FSD_Code.md](Doi_Soat_FSD_Code.md) (mã mục 4.2.3, 8.1… là số dòng trong bảng đối soát).
> Nguyên tắc (CLAUDE.md): mỗi thay đổi truy về một điều khoản FSD → viết test trước → sửa code → build → **bạn flash và quan sát** → ghi kết quả → xanh mới sang mục tiếp theo. Cuối mỗi đợt có một subagent độc lập (không viết code đó) rà lại trước khi bạn flash.

## 0. Điều kiện ban đầu

- ESP-IDF **v5.3.1** có sẵn ở `~/esp/esp-idf` → mình build được firmware trên máy này. Bạn chỉ cần flash và đọc serial.
- Binary đang chạy: `firmware/build/smart_clock_gateway.bin` (12/12, 1.53 MB / phân vùng 2 MB).
- **FSD không được dùng làm lý do.** Bảng đối soát cho thấy 45/155 mục là yêu cầu FSD tự nó có vấn đề (13 mục 🔴, ví dụ §11.3 `gpio_hold_en` mâu thuẫn với nguyên tắc relay LOW khi boot). Vì vậy mỗi thay đổi dưới đây phải tự chứng minh bằng một kịch bản lỗi cụ thể; "FSD ghi vậy" không đủ. FSD được sửa ở Đợt 0.5 để khớp với quyết định, không ngược lại.
- L3 (rò rỉ khi post từ ISR) **bỏ khỏi kế hoạch**: không có chỗ nào gọi `event_bus_post(..., true)`.

---

## Đợt 0 — Chuẩn bị lưới an toàn (không flash, không đổi hành vi)

| # | Việc | File |
|---|---|---|
| 0.1 | Build firmware hiện tại bằng IDF 5.3.1, lưu kích thước và hash làm baseline | `firmware/` |
| 0.2 | Thêm job CI build firmware (`espressif/idf:v5.3.1`, `idf.py build`) | `.github/workflows/ci.yml` |
| 0.3 | Đưa `relay_controller.c` **thật** vào host test (stub `gpio_set_level`, `esp_timer`, mutex có sẵn trong `test/host/stubs`), viết test cho interlock, dwell 180 s, lockout 300 s, max-ON | `test/host/` |
| 0.4 | Tách hàm parse BLE (`0x181A`, BTHome, `TEMP:`) thành hàm thuần để test được bằng code thật | `ble_adapter.c`, `test/host/test_ble_parsers.c` |

**Đọc serial — đã xong (13/12/2026, AI tự chạy qua usbipd → `/dev/ttyACM0`, COM9 USB-JTAG; chỉ lệnh đọc):**
- Boot sạch, không có `CRASH DUMP DETECTED`. `status`: healthy, mask 0x7F/0x7F, heap trống ~70.7 KB, MQTT ONLINE (EMQX), NTP đã đồng bộ và ghi vào DS3231 (DS3231 có mặt).
- `config show`: `gw_smartclock_01`, múi giờ ICT-7, chu kỳ MQTT 10 s, STA đang nối, SoftAP vẫn bật song song.
- `rule list` = 0, `schedule list` = 0 (nạp từ `/sdcard/*.json`). `relay status`: tất cả TẮT. `sd status`: FAT32, hàng đợi RAM 0/50.
- `ble status`: scanner chạy; 2 cảm biến "đã cấu hình" là **MAC giả cài cứng** (`sensor_temp_01` FA:BB:CC:11:22:33, `sensor_hum_01` FA:BB:CC:44:55:66, `ble_adapter.c:382–383`), 0 gói. OLED hiện `--.-` → **chưa có cảm biến thật**. Đây là phát hiện mới → FSD BA-10, việc 3.0c.
- Hệ quả: chưa có rule, lịch, cảm biến người dùng nào để bảo toàn → Đợt 3 không có rủi ro mất dữ liệu.

**Kiểm tra relay khi RESET (đối soát 1.12) → chuyển sang Đợt R** (relay chưa lắp, Q9).

---

## Đợt 0.5 — Chốt quyết định và cập nhật FSD (không đụng code)

| # | Việc |
|---|---|
| 0.5.1 | Bạn trả lời Q1–Q7 trong bảng đối soát (phần "Các quyết định cần bạn chọn") |
| 0.5.2 | `/define update`: sửa các mục **A** (FSD lỗi thời → theo code), viết lại các mục **D** (yêu cầu có vấn đề), chuyển các mục **C** sang "Phát triển sau". Mỗi điều khoản viết lại có hợp đồng kiểm chứng (test host hoặc bước thủ công) |
| 0.5.3 | Subagent độc lập rà FSD mới với bảng đối soát: mọi mục 🔴 phải có điều khoản tương ứng |

Từ đây "no code without a clause" mới có nghĩa: các đợt sau truy về FSD **đã sửa**.

---

**Kết quả Đợt 0.5 (13/12/2026):** Q1–Q7 đã chốt (Q4 = b). FSD đã lên v1.1: mỗi yêu cầu có nhãn `[implemented]`/`[deviation]`/`[deferred]`/`[hw-check]`; mỗi `[deviation]` trỏ về mục đối soát và đợt sửa. Các đợt dưới đây truy về mã yêu cầu trong FSD v1.1 (RC-xx, BA-xx, BE-xx…).

---

## Đợt 1 — Backend (không cần flash; deploy lên Render)

| # | Việc | FSD | Tác động |
|---|---|---|---|
| 1.1 | **B1**: middleware `requireGatewayOwner` gắn bằng `router.param('gateway_id')` cho cả 6 router (gateways, devices, schedules, rules, events, telemetry). Viết test 403 cho từng nhóm route **trước**. | dòng 3207 | Thấp |
| 1.0 | **8.1**: xoá endpoint `POST /register-claim` (firmware và web không dùng; cho phép người lạ đặt PIN cho gateway chưa có chủ rồi claim). Test: route trả 404 (`gatewayController.js`) | đối soát 8.1 | Thấp |
| 1.0b | **5.3**: bỏ `ensureDefaultSchedulesAndRules` (tự sinh lại rule bật sưởi < 22 °C mỗi khi người dùng xoá hết rule). Theo Q6. Test: xoá hết rule → list trả rỗng, không publish rule xuống gateway (`broker.js`) | đối soát 5.3, Q6 | Thấp |
| 1.2 | **L4**: auth mặc định **đóng**; muốn tắt phải đặt rõ `REQUIRE_AUTH=false`. Bỏ `'fallback_secret'`. Cập nhật test `auth_security`. | §bảo mật backend | Thấp |
| 1.3 | **M6**: MQTT client của backend dùng `clientId` cố định từ env `MQTT_CLIENT_ID` + `clean: false` → EMQX giữ tin QoS1 khi Render ngủ. *Lưu ý:* chạy backend local và Render cùng lúc với cùng clientId sẽ đá nhau — local phải đặt clientId khác. | §4.6 | Thấp |
| 1.4 | **L6**: xoá `TelemetryLog` cũ hơn N ngày (chạy định kỳ trong backend) | — (cần `/define`) | Thấp |
| 1.5 | **M7** (`db push --accept-data-loss` → `migrate deploy`): **hoãn**, vì phải tạo migration baseline trên DB Aiven đang chạy. Làm riêng khi bạn sẵn sàng sao lưu DB. | — | — |

| 1.6 | **BE-17**: nhận `system/factory_reset` từ gateway → gỡ claim, xoá rule/lịch/thiết bị, xoá retained `config/schedule`, ghi EventLog | FSD BE-17 | Thấp |
| 1.7 | **BE-11** (phần giới hạn): từ chối rule/lịch/cảm biến BLE thứ 17 | FSD BE-11 | Thấp |

**Kết quả (13/12/2026):** xong 1.0, 1.0b, 1.1, 1.2, 1.3, 1.4, 1.6, 1.7. Jest **117/117 PASS** (thêm `tests/dot1_backend.test.js`, 52 test). Khác kế hoạch: kiểm tra chủ sở hữu trả **404** (theo FSD BE-06, không tiết lộ gateway có tồn tại), không phải 403. Chưa làm: BE-12 CORS (cần đặt `ALLOWED_ORIGIN` trên Render trước), 1.5 migration (hoãn). `render.yaml` thêm `MQTT_CLIENT_ID`, `TELEMETRY_RETENTION_DAYS`.
**Sau deploy (13/12/2026):** Render chạy code mới. Tài khoản khác nhận 404 trên mọi route của `gw_smartclock_01`, 401 khi không có token. Tài khoản `admin` thấy gateway; lệnh `OFF` relay_1 tới board và có `command_ack`. Đã xoá 3 rule + 2 lịch mặc định cũ (seed ngày 24/11) qua API; board lưu 0 rule, 0 lịch. Còn 1 tài khoản thử `aiclp_check_…` trong bảng `User`.
**Lưu ý cho Đợt 2 (2.5j):** sau khi reset xưởng, firmware phải bỏ qua/xoá bản retained `config/schedule` cũ khi kết nối lại. Backend có thể đang ngủ nên chưa kịp xoá, và firmware sẽ nạp lại rule cũ.

**Kiểm thử:** Jest tự động. Sau deploy, bạn đăng nhập web app → thấy gateway của mình, bật/tắt relay được. Mình sẽ đưa lệnh `curl` để kiểm tra rằng một tài khoản thứ hai nhận 403 khi gọi gateway của bạn.

---

## Đợt 2 — Firmware sửa lỗi nhỏ (1 lần flash)

| # | Việc | File | Tác động |
|---|---|---|---|
| 2.1 | **M1**: supervisor đọc `now` trong vùng khoá / bỏ qua khi `last > now` | `supervisor.c` | Rất thấp |
| 2.3 | **M4**: `esp_mqtt_client_publish` → `esp_mqtt_client_enqueue` (không chặn dispatcher) | `mqtt_adapter.c` | Thấp |
| 2.4 | **M5a**: `/api/status` chỉ trả `claim_pin` khi client đến từ SoftAP **hoặc** có API key đúng (trang setup và dashboard vẫn hiện PIN như cũ) | `web_server.c` | Thấp |
| 2.5 | **L2**: khi đọc `rules.json`/`schedule.json` mà file chính mất, thử `.tmp` | `rule_engine.c`, `scheduler.c` | Thấp |
| 2.5b | **4.2.3**: khi DS3231 mất giờ, **không** gán giờ giả 26/09/2026; `rtc_is_valid()` trả false cho tới khi NTP đồng bộ → báo thức và lịch relay không chạy sai giờ. OLED hiện `--:--` | `rtc.c` | Thấp |
| 2.5c | **FSD RE-01**: firmware **không** tự nạp rule mặc định (có rule bật sưởi < 22 °C) khi không đọc được `rules.json`; không có rule thì rỗng | `rule_engine.c:86, 423, 965` | Thấp |
| 2.5j | **FSD WP-07 (Q8)**: một hàm `config_manager_factory_reset()` cho nút BOOT 5 s, CLI `system factory-reset confirm`, `POST /api/system/factory_reset {"confirm":true}`. Xoá rule, lịch, cảm biến, Wi-Fi, `softap_pass`, `sync_queue.bin`; sinh mới claim PIN + API key; giữ `gw_id`, IMEI, `softap_dflt`, múi giờ, MQTT URI, log CSV; publish `system/factory_reset` (cờ NVS nếu offline); reboot | `config_manager.c`, `display.c`, `serial_cli.c`, `web_server.c`, `mqtt_adapter.c` | Trung bình |
| 2.5k | **FSD WP-11 (Q8)**: GPIO 7 input pull-up, active-LOW, giữ ≥ 3 s → `wifi_provisioning_open_softap(10)`, không xoá cấu hình | `display.c` (hoặc `buttons.c`), `wifi_provisioning.c` | Thấp |
| 2.5e | **FSD ST-02..05**: storage A/B + CRC (Q4), một API `storage_save/load`, di trú file cũ | `storage.c`, `rule_engine.c`, `scheduler.c` | Trung bình |
| 2.5f | **FSD SUP-03..05**: TWDT cho supervisor, ghi `esp_reset_reason`, chống bootloop tối giản | `supervisor.c`, `main.c` | Thấp |
| 2.5g | **FSD WP-02, WP-08** (Q2, Q3): SoftAP mật khẩu riêng từng máy; tắt khi STA ổn định | `wifi_provisioning.c`, `display.c` | Trung bình |
| 2.5h | **FSD RTC-03, RTC-05, RTC-06** (Q5): cờ giờ tin cậy tường minh, NTP 24 h, từ chối múi giờ lạ | `rtc.c` | Thấp |
| 2.5i | **FSD SD-02..07, CFG-04, MA-03, MA-04**: trần + thu gọn sync queue, read_offset sau PUBACK, fsync, nhãn uptime; xoá `config.json` sau nạp; QoS theo loại; TTL lệnh | `sd_logger.c`, `config_manager.c`, `mqtt_adapter.c` | Trung bình |
| 2.5l | **Reset bất thường 13/12/2026 18:53:40 không chẩn đoán được**: log `esp_reset_reason()` lúc boot vào `/sdcard/logs/crash.log` và announce (gộp với SUP-04 ở 2.5f). **Không bật coredump** (quyết định 13/12/2026) | `main.c`, `supervisor.c` | Thấp |
| 2.5m | **Buzzer kêu ~0.5 s mỗi lần reset**: GPIO 5 thả nổi tới `display_init()`. Firmware: đặt GPIO 5 HIGH là lệnh **đầu tiên** của `app_main`. Phần cứng: **đã gắn** điện trở kéo lên 12 kΩ GPIO 5 → 3.3 V (13/12/2026) | `main.c`, phần cứng | Rất thấp |
| 2.5n | **`command_id` bị cắt còn 35 ký tự** trong log và trong `command_ack` (UUID 36 ký tự, mất ký tự cuối) → backend có thể không ghép được ACK với lệnh. Tăng buffer lên ≥ 37 byte | `mqtt_adapter.c`, `event_bus.h` | Rất thấp |
| 2.6 | **L10**: version lấy từ `esp_app_get_description()` thay vì `"2.1.0"` | `mqtt_adapter.c`, `CMakeLists.txt` | Rất thấp |

**Bạn flash và kiểm tra (mình sẽ gửi lệnh flash cụ thể):**
0. Tháo pin CR2032 của DS3231, tắt Wi-Fi router, cấp nguồn → OLED hiện `--:--`, không có lịch nào chạy. Bật router → sau khi NTP đồng bộ giờ đúng xuất hiện.
1. Boot: thấy `[SYS] Alive marker` và `[SYS HEALTH] Active: 0x7F | Alive: 0x7F`.
2. `test freeze event_bus` → trong ~15 s board tự reset, sau boot có `CRASH DUMP DETECTED` tên `event_bus` (supervisor vẫn hoạt động đúng).
3. Bật/tắt relay từ web app cloud → web nhận ACK và `relay status` đổi (chưa có relay, chỉ kiểm phần mềm).
4. *(Interlock trên tải → Đợt R.)*
4a. **Cần gắn nút nhấn GPIO 7 ↔ GND.** Nhấn 1 s → không có gì; giữ 3 s → SoftAP `SmartClock-Setup` xuất hiện, `rule list`/claim không đổi (FR-WIFI-05).
4b. Thêm 1 rule + 1 lịch, giữ BOOT 5 s → board reboot; `rule list` = 0, claim PIN và API key mới, `gw_id` giữ nguyên; web app không còn thấy gateway (FR-WIFI-03). Cần claim lại sau bước này.
5. Từ máy tính cùng LAN: `curl http://<ip>/api/status` → **không** có `claim_pin`; thêm `-H "X-API-Key: <key>"` → có.
6. Màn hình OLED trang 4/4 vẫn hiện IMEI + PIN.
7. Để chạy ≥ 24 h, gửi lại log nếu có reset bất thường.

**Kết quả Đợt 2 (13/12/2026, firmware 2.2.0):** xong 2.1, 2.3, 2.4, 2.5 (thay bằng 2.5e), 2.5b, 2.5c, 2.5e, 2.5f, 2.5g, 2.5h, 2.5i (thêm SD-01, SD-08), 2.5j, 2.5k, 2.5l (không coredump), 2.5m, 2.5n, 2.6. Host test C **45/45** (thêm Suite 7 storage A/B, 8 múi giờ, 9 sync queue, 10 SoftAP/reset xưởng; vendor cJSON thật thay stub). Build sạch, binary 0x176b80.
Khác kế hoạch:
- WP-07: ba đường gọi `supervisor_factory_reset()` (OLED + `config_manager_factory_reset()` + reboot); `config_manager_factory_reset()` chỉ xoá dữ liệu để host test được. Sau reset, lần kết nối MQTT đầu publish `system/factory_reset`, tự xoá retained `config/schedule` và bỏ qua bản retained cũ trong phiên đó.
- CLI `wifi reset` bị bỏ (đổi Wi-Fi không cần reset): thay bằng `wifi ap [phút]` = giữ GPIO 7. `system factory-reset` không có `confirm` bị từ chối. `POST /api/system/factory_reset` cần body `{"confirm":true}`.
- SUP-03: dùng TWDT chung 10 s của dự án, không phải 30 s như FSD 1.1 (FSD 1.2 đã sửa).
- SD-06: `fsync` mỗi bản ghi thay vì mỗi 10 bản/5 s (chặt hơn; queue chỉ ghi khi mất MQTT).
- Trang dashboard/`POST /save` từ LAN giờ cần API key; client SoftAP (WPA2) được tin.

Kiểm trên board (AI tự chạy qua serial/LAN): bước 1 ✔ (0x7F); bước 2 ✔ (`reset_reason=supervisor task=event_bus` trong `crash.log`, bootloop đếm và tự xoá sau 120 s); bước 5 ✔; nạp A/B + nhập file cũ ✔; NTP lên lịch 24 h ✔. **Cần bạn:** bước 0 (tháo pin), 4a (gắn nút GPIO 7), 4b (giữ BOOT 5 s → phải claim lại), 6 (nhìn OLED), 7 (24 h).
**Sửa thêm (fw 2.2.1, 13/12/2026):** DS3231 lưu UTC (trước đây ghi theo múi giờ đang dùng nhưng đọc theo ICT-7); bật server NTP dự phòng (`CONFIG_LWIP_SNTP_MAX_SERVERS=2`). Board đã tự chuyển dữ liệu ICT cũ sang UTC, giờ khôi phục khớp NTP. Host test **49/49**.
**Phát hiện:** 12:24:11 UTC, ngay sau lệnh `reboot`, board bị reset `wdt` (RTC/super WDT) trong lúc khởi động lại; đúng lúc đó usbipd tách cổng USB nên không có log. Supervisor ghi đúng vào `crash.log`. Cần theo dõi ở bước 7.

---

## Đợt 3 — Mô hình cảm biến (B2 + B3 + M3) — đổi hành vi, cần bạn duyệt

**Hành vi mới:** chỉ cảm biến **đã đăng ký** mới được điều khiển rule/relay. Cảm biến lạ chỉ hiện trong danh sách "phát hiện" để bạn bấm thêm (đúng FSD S04).

| # | Việc | Tầng |
|---|---|---|
| 3.0 | `/define update`: bổ sung FSD cho (a) cảm biến không đo độ ẩm → `has_humidity=false`, không gán giá trị giả; (b) rule khai báo rõ `metric: temperature \| humidity`; (c) luồng discovery → register | FSD |
| 3.0b | **4.3.5 / 4.12.6**: lưu danh sách cảm biến đã đăng ký vào flash (`devices.json`, ghi qua `.tmp` + rename), nạp lại khi boot. **Phải xong trước 3.1**, nếu không mỗi lần mất điện mà chưa có mạng thì whitelist rỗng → mọi cảm biến bị bỏ qua → rule không chạy | `ble_adapter.c`, `config_manager.c` |
| 3.0c | **FSD BA-10**: bỏ 2 cảm biến cài cứng `sensor_temp_01`/`sensor_hum_01` trong `ble_adapter_init()`; danh sách chỉ đến từ storage | `ble_adapter.c` |
| 3.1 | BLE: thiết bị chưa đăng ký **không** post `EVT_BLE_DEVICE_DATA`; chỉ ghi vào bảng discovery và publish lên topic mới `gateway/<id>/ble/discovered` | `ble_adapter.c`, `mqtt_adapter.c` |
| 3.2 | BLE: chỉ khớp theo MAC; ghép theo tên chỉ khi cảm biến đã đăng ký mà **chưa có MAC** (lần ghép đầu) | `ble_adapter.c` |
| 3.3 | Bỏ độ ẩm giả 60 %: thêm `has_humidity` vào `ble_telemetry_t`; display/uplink/SD logger hiển thị "--" khi không có | `event_bus.h`, `ble_adapter.c`, `display.c`, `uplink.c`, `sd_logger.c` |
| 3.4 | Rule có trường `metric`; rule cũ được suy ra `metric` **một lần** khi nạp (giữ tương thích file `rules.json` hiện có); bỏ khớp theo chuỗi `"temp"`/`"hum"` | `rule_engine.c`, backend `ruleController`, web `Rules.jsx` |
| 3.5a | **4.5.3**: tạo nguồn phát `EVT_DEVICE_OFFLINE_ALERT` (hiện không có chỗ nào post → handler ở `relay_controller.c` và `rule_engine.c` không bao giờ chạy): timer kiểm tra `last_seen` từng cảm biến đã đăng ký | `ble_adapter.c` |
| 3.5 | **M3 (phần rule)**: rule biết cảm biến nào điều khiển relay nào; sự kiện `SENSOR_OFFLINE` gắn với rule. Phần chặn trong `relay_controller.c` → Đợt R | `rule_engine.c` |
| 3.6 | Backend: **không** tự tạo `Device` từ telemetry lạ; lưu danh sách discovered; web app trang Devices có mục "Cảm biến phát hiện" + nút Thêm | `broker.js`, `deviceController.js`, `Devices.jsx` |

**Bảo toàn dữ liệu hiện có:** các cảm biến đang có trong DB (protocol `ble`) vẫn được đẩy xuống gateway dưới dạng đã đăng ký → sau khi flash, cảm biến của bạn vẫn hoạt động mà không cần thêm lại. Mình sẽ đối chiếu với output `ble status` ở Đợt 0 trước khi flash.

**Bạn kiểm tra (cần cảm biến thật + điện thoại có app nRF Connect):**
1. Cảm biến đã đăng ký hiện nhiệt độ/độ ẩm trên OLED và web; rule đổi trạng thái relay trong `relay status` (chưa có tải).
2. Điện thoại phát quảng bá giả `TEMP:35` → gateway **không** bật quạt; web hiện nó trong "phát hiện".
3. Điện thoại quảng bá trùng **tên** cảm biến thật → MAC cảm biến thật không bị thay.
4. Nếu có cảm biến chỉ đo nhiệt độ: máy hút ẩm không còn bị tắt sai.
4b. Rút điện gateway khi router tắt, cấp lại → `ble status` vẫn liệt kê cảm biến đã đăng ký, rule vẫn chạy (kiểm 3.0b).
5. *(Sưởi tắt khi mất cảm biến → Đợt R.)* Rút pin cảm biến → sau ~60 s log `SENSOR_OFFLINE` (3.5a).

---

## Đợt R — Relay (TREO, chờ lắp relay — Q9)

Relay chưa lắp trên board. Các việc dưới đây đã chuyển khỏi Đợt 0/2/3, làm sau khi lắp. Test host cho `relay_controller.c` (0.3) **không** cần phần cứng nên vẫn làm sớm được.

| # | Việc (nguồn cũ) | File |
|---|---|---|
| R.0 | Kiểm tra phần cứng (đối soát 1.12, cũ Đợt 0): bật một relay, giữ RESET → mọi relay TẮT trong lúc giữ và khi boot. Relay chớp BẬT → module active-LOW hoặc thiếu điện trở kéo, xử lý phần cứng trước | phần cứng |
| R.1 | **M2** (cũ 2.2): lệnh TẮT hạ GPIO trước khi lấy mutex | `relay_controller.c` |
| R.2 | **RC-04, RC-06** (cũ 2.5d): chống rung 1 s relay 1/4; lockout sưởi lưu NVS | `relay_controller.c` |
| R.3 | **RC-07** (cũ 3.4b): từ chối BẬT sưởi khi không có cảm biến giám sát nào trong 60 s, kể cả khi chưa có cảm biến nào từ lúc boot | `relay_controller.c` |
| R.4 | **M3 (phần relay)** (cũ 3.5): timeout sưởi theo cảm biến của rule điều khiển relay 2; máy hút ẩm TẮT khi mất cảm biến (Q7) | `relay_controller.c` |
| R.5 | Kiểm trên tải: bật/tắt từng relay nghe tiếng tách; interlock quạt ↔ sưởi; dwell 180 s, lockout 300 s; sưởi tắt sau ~60 s khi rút pin cảm biến; FR-RELAY-02, RC-13, BOOT-01 | — |

---

## Đợt 4 — OTA an toàn (L1)

| # | Việc |
|---|---|
| 4.1 | Bật `CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE`; gọi `esp_ota_mark_app_valid_cancel_rollback()` khi boot đủ các bước và MQTT/Wi-Fi ổn (hoặc sau 60 s chạy không reset) |
| 4.2 | Kiểm tra image trước khi ghi (header ESP32-S3, kích thước ≤ phân vùng) |

**Lưu ý:** đổi cấu hình bootloader nên lần này **phải flash đầy đủ qua USB** (bootloader + partition table + otadata + app), không dùng OTA.
**Bạn kiểm tra:** OTA một bản tốt qua web local → chạy bản mới; OTA một bản cố tình lỗi khi boot → board tự quay về bản cũ.

---

## Ngoài phạm vi lần này (tác động cao, làm khi hướng tới sản phẩm)

- Credential MQTT riêng từng gateway + ACL trên EMQX (M5c), hash claim PIN trong announce (M5b).
- Secure Boot v2 + Flash Encryption (không quay lại được).
- BTHome mã hoá (bindkey).
- Chuyển JWT từ `localStorage` sang cookie httpOnly (L7), siết CORS `*.github.io` (L5).
- `prisma migrate` thay `db push` (1.5).

## Thứ tự và số lần flash

| Đợt | Cần board | Số lần flash dự kiến |
|---|:-:|:-:|
| 0 | Đọc serial ✔ (13/12/2026); kiểm tra RESET → Đợt R | 0 |
| 0.5 | Không (Q1–Q9 đã chốt) ✔ | 0 |
| 1 | Không | 0 |
| 2 | Có | 1 (+ lần sửa nếu test fail) |
| 3 | Có + cảm biến + điện thoại | 1–2 |
| R | Có + relay đã lắp | 1 |
| 4 | Có, flash đầy đủ qua USB | 1 + 2 lần OTA thử |

Sau mỗi đợt: cập nhật README, báo cáo đánh giá (đánh dấu mục đã xử lý), và commit riêng từng đợt.
