# Báo cáo đánh giá kỹ thuật — Smart Clock & IoT Gateway

> Ngày đánh giá: 13/12/2026 · Phạm vi: `firmware/`, `website/backend/`, `website/web-app/`, `test/`, `tests/`, CI, tài liệu.
> Phương pháp: đọc trực tiếp mã nguồn; tài liệu (README, FSD, docs/, report/) chỉ dùng để tham khảo và **đối chiếu**, không coi là sự thật.
> Đã chạy: C host tests (`make -C test/host`) → **20/20 pass**; Jest backend (`npm test`) → **65/65 pass**. Chưa build firmware (máy không có ESP-IDF), chưa chạy pytest (máy chưa cài pytest).

---

## 1. Tóm tắt

Dự án là một hệ thống IoT đầy đủ 3 tầng, **chạy được trên phần cứng thật**:

```
Cảm biến BLE ──► ESP32-S3 Gateway (FreeRTOS, event bus, rule engine, relay, OLED, SD, web local)
                       │  MQTTS (EMQX Cloud, TLS + user/pass)
                       ▼
               Backend Node.js/Express (Render) ──► PostgreSQL (Aiven, Prisma)
                       ▲  REST + JWT
               Web App React/Vite (GitHub Pages)
```

**Đánh giá chung:** phần lõi điều khiển cục bộ trên ESP32 (event bus, khoá liên động relay, rule engine có trễ/hysteresis, supervisor) được thiết kế có tư duy an toàn rõ ràng, tốt hơn mức trung bình của một đồ án. Điểm yếu tập trung ở **(a) bảo mật phía cloud (phân quyền theo gateway)**, **(b) độ tin cậy của nguồn dữ liệu cảm biến BLE**, **(c) độ phủ test thật**, và **(d) tài liệu lệch so với code**.

Các mục được xếp theo mức độ: 🔴 Cao · 🟠 Trung bình · 🟡 Thấp. Cột "Tác động lên lõi" trả lời câu hỏi: *sửa cái này có đụng đến phần cốt lõi đang chạy ổn không?*

---

## 2. Những điểm tốt

### 2.1 Firmware (ESP32-S3)
| # | Điểm tốt | Bằng chứng |
|---|---|---|
| G1 | **Kiến trúc event bus tách rời module**: producer `malloc` payload, dispatcher sở hữu và `free`; queue đầy thì giải phóng ngay; dispatcher tự post cho chính nó dùng timeout 0 để tránh deadlock. | `event_bus.c:53-100`, `event_bus.c:108-140` |
| G2 | **Trình tự khởi động an toàn**: relay về LOW trước mọi thứ, dispatcher khởi động sau cùng khi mọi handler đã đăng ký. | `main.c:76-148` |
| G3 | **Khoá liên động relay có chủ đích**: Quạt BẬT → cắt Sưởi ngay (ưu tiên làm mát); Sưởi BẬT khi Quạt đang chạy → từ chối; chống short-cycle máy nén 180 s; lockout Sưởi 300 s sau sự cố; giới hạn thời gian BẬT tối đa; cắt Sưởi khi mất cảm biến > 60 s hoặc dữ liệu `valid=false`. Lệnh TẮT luôn bỏ qua cooldown. | `relay_controller.c:110-245`, `:370-395` |
| G4 | **Rule engine có hysteresis + edge-trigger + cooldown + manual override 30 phút**, dùng đồng hồ monotonic thay vì giờ thực (không bị nhảy giờ SNTP làm sai). | `rule_engine.c:653-777` |
| G5 | **Supervisor heartbeat** cho 7 task, lưu crash dump vào RTC slow memory để đọc lại sau reboot. | `supervisor.c` |
| G6 | **Web server cục bộ có xác thực** `X-API-Key` (so sánh constant-time), API key sinh ngẫu nhiên mỗi máy; các route Wi-Fi chỉ cho phép không cần key khi đến từ SoftAP `192.168.4.1`. | `web_server.c:30-73` |
| G7 | **MQTT qua TLS** với CA bundle, LWT `online/offline` retained, giới hạn payload 8 KB, ghép payload phân mảnh đúng cách. | `mqtt_adapter.c:229-285`, `:370-400` |
| G8 | Secrets tách riêng (`secrets.h` bị gitignore, có `secrets.example.h`); **không tìm thấy secret nào lọt vào lịch sử git**. | `.gitignore:41` |
| G9 | Có OTA qua HTTP (có auth) và bảng phân vùng `factory + ota_0 + ota_1`. | `web_server.c:1933-2004`, `partitions.csv` |
| G10 | Lưu file cấu hình kiểu ghi file tạm rồi đổi tên; bỏ qua ghi nếu nội dung không đổi (giảm hao mòn flash). | `rule_engine.c:180-226` |

### 2.2 Backend & Web
| # | Điểm tốt | Bằng chứng |
|---|---|---|
| G11 | Luồng **claim gateway** tốt: IMEI kiểm tra Luhn, PIN so sánh `timingSafeEqual`, PIN có hạn 24 h, rate-limit 10 lần/15 phút, unclaim → gateway xoay PIN mới. | `gatewayController.js:229-287`, `routes/gateways.js` |
| G12 | Xử lý MQTT tuần tự qua promise-chain → tránh race ghi DB khi nhiều message đến cùng lúc. | `broker.js:292-330` |
| G13 | Production bật `REQUIRE_AUTH=true`, JWT secret sinh tự động trên Render, có rate-limit cho login/register. | `render.yaml`, `routes/auth.js` |
| G14 | Schema Prisma có index hợp lý (`gatewayId`, `recordedAt`, unique `(gatewayId, deviceId)`). | `prisma/schema.prisma` |
| G15 | CI có 4 job (C host, pytest, Jest, lint+build frontend). | `.github/workflows/ci.yml` |

---

## 3. Những điểm chưa tốt

### 3.1 🔴 Mức cao

#### B1. Backend không kiểm tra quyền sở hữu gateway trên phần lớn API (lỗi IDOR/BOLA)
- **Hiện trạng:** chỉ `gatewayController.js` (get/update/unclaim) kiểm tra `gateway.userId === req.user.id`. Các controller **devices, schedules, rules, events, telemetry** chỉ dùng `gateway_id` từ URL, không đối chiếu chủ sở hữu (`grep userId` trong các file này: 0 kết quả). `/auth/register` mở cho mọi người.
- **Hậu quả cụ thể:** một người bất kỳ tự đăng ký tài khoản, rồi gọi `POST /api/v1/gateways/<id>/devices/relay_2/command {"command":"ON"}` là **bật được máy sưởi của nhà khác**, hoặc đọc telemetry/sửa rule của họ. `gateway_id` có dạng dễ đoán (`gw_` + MAC/IMEI). Test `gateway_claim_pa2.test.js` chỉ kiểm tra 403 cho route gateway, không có test cho devices/rules.
- *Lưu ý:* `report/do-an/report-context.md` ghi "chống BOLA/IDOR" — không đúng với code hiện tại.
- **Đề xuất:** thêm một middleware `requireGatewayOwner` dùng `router.param('gateway_id', …)` áp cho cả 6 router, kèm test 403 cho mỗi nhóm route.
- **Tác động lên lõi:** **Thấp.** Chỉ thêm 1 middleware ở backend; firmware và giao thức MQTT không đổi. Web app không đổi (người dùng hợp lệ vẫn truy cập gateway của mình).

#### B2. Dữ liệu cảm biến BLE không được xác thực nguồn — có thể điều khiển relay từ bên ngoài
- **Hiện trạng** (`ble_adapter.c:101-139`, `:230-288`):
  1. Thiết bị **chưa đăng ký** vẫn được tự thêm (`registered = false`) và **vẫn phát event** vào rule engine.
  2. Nếu tên quảng bá trùng `device_id` đã đăng ký, firmware **ghi đè MAC** của thiết bị đó bằng MAC mới → một thiết bị lạ đặt tên trùng là "chiếm" được cảm biến.
  3. Định dạng chuỗi `TEMP:` trong manufacturer data là văn bản thuần, ai cũng giả được bằng điện thoại.
- **Hậu quả:** người trong tầm BLE (~10–30 m) có thể gửi nhiệt độ giả → rule bật/tắt sưởi, quạt. Lớp khoá liên động (G3) vẫn chặn những tổ hợp nguy hiểm nhất, nhưng không chặn được "bật sưởi" khi quạt đang tắt.
- **Đề xuất (tăng dần):** (a) chỉ cho thiết bị `registered == true` đi vào rule engine (auto-discovered chỉ hiển thị); (b) khoá theo MAC, không ghép theo tên; (c) dài hạn: dùng BTHome v2 có mã hoá (AES-CCM bindkey).
- **Tác động lên lõi:** **Trung bình.** (a)+(b) sửa vài dòng trong `ble_adapter.c`, nhưng thay đổi hành vi: cảm biến phải được đăng ký trước (qua web/cloud) mới điều khiển được. Cần cập nhật quy trình ghép cảm biến trong hướng dẫn sử dụng. (c) là thay đổi lớn hơn, cần cảm biến hỗ trợ.

#### B3. Giá trị độ ẩm "giả" 60 % và quy tắc ghép cảm biến bằng chuỗi con
- **Hiện trạng:** khi gói BLE không có độ ẩm, firmware gán `humidity = 60.0f` và `valid = true` (`ble_adapter.c:285`, `:481`). Rule engine lại ghép rule độ ẩm với **bất kỳ** cảm biến có chữ `temp` trong tên nếu `humidity > 0` (`rule_engine.c:677-680`), và chọn giá trị theo chuỗi con `"hum"`, `"relay_3"`, `"dehum"` (`:699-703`).
- **Hậu quả:** một cảm biến chỉ đo nhiệt độ sẽ báo 60 % → rule máy hút ẩm nhận 60 ≤ 75 − 2 → **tắt máy hút ẩm** dù cảm biến độ ẩm thật đang báo 80 %. Hai cảm biến cùng lúc làm relay 3 bật/tắt lặp lại theo nhịp gói tin (bị chặn phần nào bởi dwell 180 s).
- **Đề xuất:** dùng `NAN` hoặc cờ `has_humidity` thay cho 60.0; rule khai báo rõ `metric: temperature|humidity` thay vì đoán từ tên.
- **Tác động lên lõi:** **Trung bình.** Đụng vào struct `ble_telemetry_t` (dùng chung bởi display, uplink, sd_logger, rule engine). Nên làm cùng lúc với B2 và có test host cho từng trường hợp.

### 3.2 🟠 Mức trung bình

#### M1. Supervisor có thể reboot nhầm do tràn số không dấu
- `supervisor.c:86` đọc `now` **trước**, sau đó trong vòng lặp mới lấy `s_last_heartbeats[i]` (`:95`). Nếu một task trên Core 1 báo heartbeat ở mili-giây kế tiếp trong khoảng giữa hai lần đọc, `now - last` là số `uint64_t` âm → thành số khổng lồ > 15000 → `esp_restart()` kèm crash dump "task STALLED".
- Xác suất mỗi giây rất nhỏ nhưng khác 0; với thiết bị chạy 24/7 có thể xuất hiện **reboot ngẫu nhiên không rõ nguyên nhân** sau nhiều ngày. Nên kiểm tra log xem đã từng có dòng `CRASH DUMP DETECTED` mà task bị gán lỗi lại thực ra đang chạy bình thường không.
- **Sửa:** đọc `now` bên trong vùng khoá, hoặc `if (last > now) elapsed = 0;`. Một dòng.
- **Tác động lên lõi:** **Rất thấp.**

#### M2. Lệnh TẮT relay có thể thất bại khi mutex bận
- `relay_controller.c:122`: mọi lệnh, kể cả **TẮT an toàn** (SAFETY_CUTOFF, SENSOR_OFFLINE), đều chờ mutex tối đa 100 ms rồi trả `ESP_ERR_TIMEOUT` mà **không hạ chân GPIO**. Timer an toàn sẽ thử lại sau 1 s nên không mất hẳn, nhưng nguyên tắc "tắt luôn thắng" bị vi phạm.
- **Sửa:** với `state == false`, gọi `gpio_set_level(pin, 0)` trước khi lấy mutex (thao tác ghi GPIO là nguyên tử), sau đó mới cập nhật trạng thái.
- **Tác động lên lõi:** **Thấp.** Chỉ đổi thứ tự trong nhánh TẮT; hành vi bình thường không đổi.

#### M3. Fail-safe "mất cảm biến" của máy sưởi không gắn với cảm biến điều khiển
- `s_last_valid_sensor_time` cập nhật khi **bất kỳ** cảm biến BLE hợp lệ nào gửi dữ liệu (`relay_controller.c:350`). Nếu cảm biến điều khiển sưởi chết nhưng một cảm biến khác (hoặc thiết bị lạ ở B2) vẫn phát, sưởi **không bị cắt** sau 60 s.
- **Sửa:** theo dõi thời gian theo `device_id` của rule đang điều khiển relay 2.
- **Tác động lên lõi:** **Trung bình** (relay_controller cần biết rule nào đang điều khiển sưởi; có thể lấy từ `source_rule_id`).

#### M4. Publish MQTT chạy trên luồng dispatcher và có thể bị chặn
- `on_relay_state_changed`, `on_command_response`, `uplink.on_ble_device_data` đều chạy trong dispatcher và gọi `esp_mqtt_client_publish` (`mqtt_adapter.c:445`). Hàm này **không phải non-blocking** như comment ghi (nó giữ lock client và cố gửi ngay qua TLS). Khi mạng chậm, dispatcher bị giữ lại → event relay/rule bị trễ, trong trường hợp xấu có thể chạm ngưỡng 15 s của supervisor.
- **Sửa:** dùng `esp_mqtt_client_enqueue(..., store=true)` (đúng là non-blocking).
- **Tác động lên lõi:** **Thấp.** Thay 1 lời gọi hàm.

#### M5. Claim PIN bị công khai ở hai nơi
- `GET /api/status` trên web local **không cần API key** và trả `claim_pin` (`web_server.c:811-813`) → ai cùng mạng LAN cũng đọc được PIN.
- Gói `announce` retained trên MQTT chứa `claim_pin` (`mqtt_adapter.c:54`). Mọi gateway dùng **chung một tài khoản MQTT biên dịch sẵn** trong firmware (`secrets.h`), nên ai có một thiết bị (đọc flash không mã hoá) đều có thể subscribe `gateway/+/announce` để lấy PIN của mọi gateway chưa claim, và publish `gateway/<id>/device/+/command` cho mọi gateway.
- **Đề xuất:** (a) bỏ `claim_pin` khỏi `/api/status` khi không có API key (giữ trên OLED + SoftAP); (b) gửi PIN dưới dạng hash hoặc qua topic chỉ backend đọc được; (c) dài hạn: mỗi gateway một credential MQTT + ACL theo topic `gateway/<own_id>/#` trên EMQX.
- **Tác động lên lõi:** (a) **Thấp**; (b) **Trung bình** (sửa cả firmware lẫn backend đồng bộ); (c) **Cao** (đổi quy trình sản xuất/cấp phát thiết bị).

#### M6. Backend trên Render free có thể mất dữ liệu khi "ngủ"
- Gói free của Render tắt dịch vụ sau một thời gian không có HTTP; kết nối MQTT không giữ dịch vụ thức. Backend kết nối với `clientId` ngẫu nhiên và clean session (`broker.js:271-275`) → telemetry/event QoS1 phát ra trong lúc backend ngủ **bị mất**, không được broker giữ lại. Commit `c84aa64` đã phải vá chuyện IMEI khi cold start — cùng nguồn gốc.
- **Đề xuất:** `clientId` cố định + `clean: false` (EMQX sẽ giữ hàng đợi QoS1); hoặc dùng cơ chế backfill từ SD (đã có `sd_logger_trigger_backfill`) có ACK từ backend.
- **Tác động lên lõi:** **Thấp** (cấu hình phía backend).

#### M7. `prisma db push --accept-data-loss` chạy mỗi lần khởi động production
- `render.yaml`: mỗi lần deploy, nếu schema thay đổi theo kiểu phá huỷ, Prisma **tự xoá cột/dữ liệu** không hỏi.
- **Đề xuất:** chuyển sang `prisma migrate deploy` với migration có version.
- **Tác động lên lõi:** **Thấp** về code, nhưng cần tạo migration baseline một lần.

#### M8. Phần lớn test không kiểm tra code thật
- `test/host/Makefile` chỉ biên dịch **`rule_engine.c` và `config_manager.c`** thật. `test_relay_interlock.c`, `test_ble_parsers.c`, `test_monotonic_timing.c`, `test_scheduler_snooze.c` kiểm tra **bản sao mô phỏng** viết lại trong file test → nếu `relay_controller.c` có lỗi, test vẫn xanh.
- `tests/host/test_native_assertions.py` chỉ tính `struct.calcsize("<6I") == 24` trong Python — luôn đúng, không đọc code C.
- CI **không build firmware** (không có job ESP-IDF) → không phát hiện lỗi biên dịch firmware.
- **Đề xuất:** biên dịch `relay_controller.c`, `ble_adapter.c` (phần parser) với stub GPIO/timer có sẵn trong `test/host/stubs`; thêm job `espressif/idf:v5.3.1` chạy `idf.py build`.
- **Tác động lên lõi:** **Không** (chỉ thêm test/CI). Có thể cần tách parser BLE ra file riêng để dễ test — tác động thấp.

### 3.3 🟡 Mức thấp

| # | Vấn đề | Vị trí | Tác động khi sửa |
|---|---|---|---|
| L1 | OTA không có rollback (`CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE` tắt), không xác minh chữ ký image; firmware lỗi → phải nạp lại qua USB. | `sdkconfig:416`, `web_server.c:1933` | Thấp (bật config + gọi `esp_ota_mark_app_valid_cancel_rollback()` sau khi boot ổn) |
| L2 | `write_file_atomic` xoá file cũ **trước** khi đổi tên → mất điện đúng lúc đó sẽ mất `rules.json`/`schedule.json` (về mặc định). | `rule_engine.c:213-215` | Thấp (khi đọc, nếu thiếu file chính thì thử `.tmp`) |
| L3 | Post event từ ISR mà queue đầy → rò rỉ payload (comment đã thừa nhận). | `event_bus.c:91-97` | Thấp |
| L4 | Middleware auth **mặc định mở** (`REQUIRE_AUTH !== 'true'` → bỏ qua), JWT fallback `'fallback_secret'`. Production đang cấu hình đúng, nhưng chỉ cần quên một biến môi trường là toàn bộ API mở. | `middleware/auth.js:5,17` | Thấp (đảo mặc định thành đóng) |
| L5 | CORS cho phép mọi origin `*.github.io` kèm credentials. | `app.js:37-41` | Thấp |
| L6 | Không có cơ chế xoá telemetry cũ; Aiven free có giới hạn dung lượng. | `broker.js` | Thấp (cron xoá > N ngày) |
| L7 | JWT lưu trong `localStorage` (rủi ro nếu có XSS). | `web-app/src/api/client.js:41` | Trung bình (chuyển hẳn sang cookie httpOnly — backend đã hỗ trợ) |
| L8 | `ttl_seconds` của lệnh được parse nhưng không bao giờ kiểm tra hết hạn. | `mqtt_adapter.c:126` | Thấp |
| L9 | Lockout sưởi 300 s chỉ nằm trong RAM; reboot (kể cả do supervisor) xoá lockout. | `relay_controller.c` | Thấp (lưu NVS) |
| L10 | Phiên bản firmware hard-code `"2.1.0"` ở nhiều nơi, không lấy từ `esp_app_get_description()`. | `mqtt_adapter.c:55` | Rất thấp |
| L11 | `web_server.c` 2163 dòng chứa HTML/CSS/JS dạng chuỗi C → khó bảo trì. | `web_server.c` | Trung bình (chuyển sang file nhúng `EMBED_TXTFILES` hoặc SPIFFS) |

### 3.4 Tài liệu lệch so với code (cần sửa trước khi bảo vệ/nộp)

| Tài liệu nói | Thực tế trong code |
|---|---|
| README: "Embedded Aedes MQTT broker" | Backend là **client** kết nối EMQX Cloud (`broker.js:271`); tên file gây hiểu nhầm. |
| README: có `mock_peripherals.c`, `tests/host/test_ble_parser.py`, `test_rule_engine.py`, `test_modbus_crc.py`… "17 tests" | Không tồn tại. Chỉ có `test_native_assertions.py`. Không có Modbus trong dự án. |
| README: `docs/Functionality/FSD.md`, `testing/test-plan.yaml`, `PROGRESS.md`, `DEV_LOG.md`… | Không tồn tại (`testing/` chỉ có `__pycache__`). CLAUDE.md cũng dựa vào `testing/test-plan.yaml`. |
| README: "FreeRTOS Task Watchdog (TWDT) … mask `0xD7`, 8 task" | Supervisor tự viết bằng phần mềm, mask `0x7F`, 7 task; TWDT của ESP-IDF chỉ ở mặc định. |
| `main.c`: comment "16-step boot", log `[BOOT x/16]` rồi `[BOOT x/17]` | Không nhất quán (vô hại, nhưng sẽ bị hỏi). |
| `report-context.md`: "chống BOLA/IDOR" | Chỉ đúng cho route gateway (xem B1). |
| README: "1/4..4/4" màn hình, 160 MHz… | Không kiểm chứng được hết; nên rà lại từng con số. |

---

## 4. Hướng phát triển thêm (xếp theo tác động lên lõi)

### 4.1 Tác động thấp — nên làm sớm
1. **Sửa B1, M1, M2, M4, M5(a), L4** — tổng cộng vài chục dòng, không đổi giao thức, không đổi hành vi người dùng thấy.
2. **CI build firmware** + biên dịch `relay_controller.c` thật trong host test (M8). Làm cái này trước khi sửa M2/M3 để có lưới an toàn.
3. **Dashboard sức khoẻ thiết bị**: backend đã nhận `uptime_s`, `free_heap`; thêm `reset_reason` và crash dump (đã có trong RTC memory) vào gói announce → thấy ngay reboot bất thường từ web.
4. **Retention telemetry + downsampling** (ví dụ giữ dữ liệu thô 7 ngày, trung bình theo giờ 1 năm).
5. **OTA có rollback** (L1), sau đó **OTA từ cloud** (backend publish URL + SHA-256, firmware dùng `esp_https_ota`).

### 4.2 Tác động trung bình — cần kế hoạch và test trên phần cứng
6. **Mô hình cảm biến rõ ràng** (B2 + B3 + M3): bảng `sensor → metric → rule`, chỉ cảm biến đã đăng ký mới điều khiển; bỏ đoán theo tên. Đây là thay đổi đáng giá nhất cho độ đúng của hệ thống điều khiển.
7. **Rule engine mở rộng**: điều kiện kết hợp (AND/OR), khung giờ áp dụng ("chỉ bật sưởi 22h–6h"), nhiều cảm biến trung bình. Nên giữ nguyên lớp interlock ở `relay_controller` làm "lớp an toàn cuối" độc lập với rule.
8. **Cập nhật realtime cho web app** (WebSocket/SSE từ backend) thay vì polling.
9. **Thông báo đẩy** (Telegram/email) khi có `SAFETY_CUTOFF`, cảm biến offline, gateway offline.
10. Tách HTML web local ra file nhúng (L11).

### 4.3 Tác động cao — chỉ khi định đưa ra sản phẩm thật
11. **Credential MQTT riêng cho từng gateway + ACL** (M5c), có thể dùng mTLS với chứng chỉ thiết bị.
12. **Secure Boot v2 + Flash Encryption** — sau khi bật thì không thể quay lại; cần quy trình nạp và quản lý khoá.
13. Hỗ trợ **BTHome v2 mã hoá** hoặc giao thức cảm biến có xác thực (B2c).
14. Đa người dùng trên một gateway (chia sẻ quyền), nhiều gateway mỗi tài khoản — cần đổi schema `Gateway.userId` sang bảng quan hệ.

---

## 5. Lộ trình đề xuất

| Bước | Nội dung | Rủi ro với hệ thống đang chạy |
|---|---|---|
| 1 | Sửa tài liệu (mục 3.4) | Không |
| 2 | CI build firmware + test `relay_controller.c` thật | Không |
| 3 | B1 (ownership middleware) + test | Không ảnh hưởng firmware |
| 4 | M1, M2, M4, M5(a) — một bản firmware, test lại toàn bộ journey trên board | Thấp |
| 5 | M6, M7, L4, L6 phía backend | Thấp |
| 6 | B2 + B3 + M3 (mô hình cảm biến) — một đợt riêng, test kỹ các kịch bản sưởi/quạt/hút ẩm | Trung bình |
| 7 | OTA rollback → OTA cloud | Thấp → Trung bình |

---

## 6. Kết luận

Phần **cốt lõi điều khiển cục bộ** (event bus + relay interlock + rule engine) là điểm mạnh nhất và nên được giữ nguyên về kiến trúc; các đề xuất ở đây chủ yếu **bọc thêm lớp bảo vệ xung quanh** chứ không thay lõi. Hai việc quan trọng nhất là **B1** (ai cũng điều khiển được relay của người khác qua cloud) và **B2/B3** (rule engine tin vào dữ liệu BLE không xác thực và giá trị độ ẩm giả) — cả hai đều không lộ ra khi thử nghiệm với một người dùng và một bộ cảm biến, nên việc "chạy ổn trên phần cứng" chưa chứng minh được chúng không tồn tại.
