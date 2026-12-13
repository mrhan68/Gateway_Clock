# Đối soát FSD ↔ Code

> FSD: `fsd-smart-clock-gateway.md` (v1.0, sửa lần cuối 08/10/2026, 3437 dòng). Code: commit `8828756` (12/12/2026).
> Nguyên tắc: **FSD không mặc nhiên đúng, code cũng không mặc nhiên đúng.** Mỗi điểm lệch được phân loại và mỗi đề xuất phải tự có lý do (an toàn, bảo mật, đúng đắn, khả thi), không phải "vì FSD ghi vậy".

## Phân loại

| Mã | Nghĩa | Hành động |
|---|---|---|
| **A** | Code đúng/hợp lý, FSD lỗi thời | Sửa FSD theo code |
| **B** | FSD đúng, code sai/thiếu | Giữ FSD, sửa code |
| **C** | FSD mô tả thứ chưa làm, không cần cho lần này | Chuyển FSD sang "Hướng phát triển" |
| **D** | Chính yêu cầu FSD có vấn đề (sai kỹ thuật, quá chặt, không kiểm chứng được, kém an toàn) | Viết lại yêu cầu, rồi sửa code theo yêu cầu mới |
| **HW** | Phụ thuộc phần cứng thật, không kiểm chứng được từ code | Bạn xác minh trên board |

Cột **Mức**: 🔴 ảnh hưởng an toàn/bảo mật · 🟠 ảnh hưởng hành vi · 🟡 chỉ là tài liệu.

---

## §1–3 Phạm vi & Kiến trúc

| # | FSD (dòng) | Code thực tế | Loại | Mức | Đề xuất |
|---|---|---|:-:|:-:|---|
| 1.1 | §2.1 (116), M17 (216), §3.1 (253): "TWDT 15s" | Supervisor heartbeat tự viết bằng phần mềm; TWDT của ESP-IDF chỉ ở mặc định 10 s (idle task) | A | 🟡 | Ghi đúng: "software heartbeat supervisor". Cân nhắc **thêm** TWDT thật cho chính `supervisor_task` để có người giám sát người giám sát (xem 4.13) |
| 1.2 | §2.1 (118): broker "xác thực X.509 + Acc…" | TLS xác thực server bằng CA bundle; client dùng **user/password chung cho mọi gateway**, không có chứng chỉ client | A + D | 🔴 | FSD ghi đúng hiện trạng; thêm yêu cầu tương lai: credential riêng từng gateway + ACL (xem M5 báo cáo đánh giá) |
| 1.3 | §2.1 (96): Web App ↔ Backend "REST API / WS" | Chỉ REST, không có WebSocket | C | 🟡 | Bỏ "WS" hoặc chuyển sang hướng phát triển |
| 1.4 | §2.2 (124), §2.3 (187): "8MB PSRAM" | `CONFIG_SPIRAM` **không bật** | A / HW | 🟡 | Ghi đúng: PSRAM không dùng. Bạn xác nhận module có PSRAM hay không (đọc trên vỏ module: N16R8 = có 8 MB) |
| 1.5 | §2.2 (155–157), §3.2 Luồng 1–2: điều khiển thiết bị Wi-Fi (Tasmota/Tuya) qua MQTT, `EVT_MQTT_MESSAGE_RECEIVED` | Không có: `mqtt_adapter` không chuyển lệnh tới thiết bị Wi-Fi nào; không ai post `EVT_MQTT_MESSAGE_RECEIVED` | C | 🟡 | Chuyển sang hướng phát triển |
| 1.6 | §2.3 (171–172), §3.1 (281): console UART0 GPIO 43/44 qua CH343 | `CONFIG_ESP_CONSOLE_USB_SERIAL_JTAG=y` — console qua USB native (`/dev/ttyACM0`) | A / HW | 🟡 | Ghi đúng theo board thật |
| 1.7 | §2.3 (179), §3.1 (282): còi GPIO 1, LEDC PWM | GPIO 5, mức số, active-low (commit `4528855`) | A | 🟡 | Sửa FSD |
| 1.8 | §2.3 (180), §3.1 (283): LED trạng thái GPIO 2 nhấp nháy Wi-Fi/MQTT | `board_led.c` chỉ **tắt** LED RGB WS2812 lúc boot; không có LED trạng thái | C | 🟡 | Chuyển sang hướng phát triển, hoặc bỏ |
| 1.9 | §2.3 (181), WP-07 (821): BOOT giữ ≥ 5 s = reset Wi-Fi + mật khẩu SoftAP | **Hai hành vi khác nhau:** nút BOOT 5 s (`display.c:673–690`) xoá **rule, lịch, Wi-Fi**, đổi claim PIN, mở SoftAP, không reboot. CLI `system factory-reset` và `POST /api/system/factory_reset` (`config_manager.c:520–539`) chỉ xoá Wi-Fi + mật khẩu SoftAP. *(Bản đầu của bảng này và README ghi sai là nút chỉ xoá Wi-Fi; gate FSD v1.1 phát hiện)* | B + **D** | 🟠 | Một tên phải ứng với một hành vi. Quyết định Q8: nút 5 s làm gì. Đề xuất: Wi-Fi reset; reset xưởng là lệnh riêng có xác nhận và gỡ claim trên cloud |
| 1.10 | §2.3 (181): khi chuông reo BOOT nhấn nhanh = snooze | Đúng; code thêm: giữ BOOT 2 s = tắt chuông | A | 🟡 | Ghi thêm vào FSD |
| 1.11 | §2.3 (182): GPIO 4 khi chuông reo = tắt chuông; bình thường = chuyển trang | Đúng (active-high, commit `8828756`) | ✔ | — | Ghi rõ mức tích cực |
| 1.12 | §2.3 (183–186), §2.3 ghi chú (190): relay active-HIGH, trở kéo xuống 10 kΩ phần cứng | Code: active-high + bật pull-down nội | **HW** | 🔴 | Rất nhiều module relay bán sẵn là **active-LOW** (có opto). Nếu module của bạn active-low thì khi chip reset/HI-Z relay sẽ **bật**. Bạn cần xác nhận: lúc nhấn giữ nút RESET trên board, cả 4 relay có tắt không |
| 1.13 | M09 (208): SoftAP WPA2 mật khẩu "changeme" | SoftAP **mở (không mật khẩu)** khi chưa cấu hình; có API đặt mật khẩu sau | **D** | 🔴 | Cả hai đều yếu: "changeme" là mật khẩu chung công khai; mạng mở thì ai gần cũng vào cấu hình được. Đề xuất: mật khẩu SoftAP **riêng từng máy** sinh từ NVS, hiện trên OLED trang setup |
| 1.14 | S03 (224): OTA "Gateway + Backend" | Chỉ OTA upload qua web local; backend không có OTA | C | 🟡 | Ghi đúng phạm vi; OTA cloud vào hướng phát triển |
| 1.15 | S04 (225): passive scan Mijia/Tuya | Chỉ 0x181A, BTHome v2 (không mã hoá), chuỗi `TEMP:` | C | 🟡 | Ghi đúng các định dạng hỗ trợ |
| 1.16 | S07 (228): đăng ký cảm biến qua CLI & Web | CLI: `ble reg <id> [mac]` ✔. Web: backend **tự tạo** Device từ mọi telemetry rồi đẩy xuống gateway thành "đã đăng ký" | **B** | 🔴 | Đăng ký phải là hành động có chủ ý của người dùng (xem B2 báo cáo đánh giá) |
| 1.17 | S08 (229): cảnh báo mất cảm biến BLE lên OLED + buzzer | **Không có.** Không module nào post `EVT_DEVICE_OFFLINE_ALERT`; handler ở `relay_controller.c:440`, `rule_engine.c:978` không bao giờ chạy | **B** | 🔴 | Cần phát hiện offline theo từng cảm biến (cơ sở cho fail-safe máy sưởi) |
| 1.18 | C06 (240): NVS encryption | Không bật | C | 🟡 | Giữ ở Could |
| 1.19 | §3.1 (264): `uplink_task` prio 5; web server prio 2 | uplink prio 3; httpd mặc định prio 5 | A | 🟡 | Sửa FSD theo bảng task thật (README §3.2) |
| 1.20 | §3.1 (272–275): 4 queue (event 64, config worker 10 "LittleFS", SD 30, uplink outbox 20) | Chỉ event bus 64 và SD queue **16**; không có config worker / outbox queue; dùng **SPIFFS** không phải LittleFS | A + B | 🟠 | Event 64 ✔. Ghi đúng SD 16, SPIFFS. Thiếu config worker queue ⇒ ghi Flash đang chạy trong handler (vi phạm 3.3 nguyên tắc 5) — xem 1.22 |
| 1.21 | §3.2 Luồng 4 (355): crash log ghi ra SD | Crash dump lưu RTC memory; hàm `sd_logger_append_crash_log()` có nhưng **không ai gọi** | B | 🟠 | Khi boot thấy crash dump RTC → ghi một dòng vào SD và publish lên cloud (để biết thiết bị từng reset) |
| 1.22 | §3.3 nguyên tắc 1 (361): "không gọi hàm trực tiếp giữa hai module" | Vi phạm khắp nơi: `mqtt_adapter` gọi thẳng `scheduler_apply_cloud_json`, `rule_engine_apply_cloud_json`, `relay_controller_get_state`, `ble_adapter_sync_devices_from_json`… | **D** | 🟠 | Nguyên tắc quá tuyệt đối, không khả thi và không cần: getter chỉ đọc là vô hại. Viết lại: "Lệnh **thay đổi trạng thái** giữa module phải qua event bus; getter chỉ đọc, thread-safe được phép gọi trực tiếp." Sau đó sửa các chỗ **ghi** chéo (áp cấu hình cloud) cho đúng |
| 1.23 | §3.3 nguyên tắc 5 (369): handler không được block | Vi phạm: `esp_mqtt_client_publish` (chặn) trong handler; áp cấu hình cloud ghi Flash ngay trong luồng MQTT | B | 🟠 | Nguyên tắc đúng, giữ. Sửa code (M4 báo cáo đánh giá) |

---

## §4.1 Event Bus

| # | FSD (dòng) | Code thực tế | Loại | Mức | Đề xuất |
|---|---|---|:-:|:-:|---|
| 4.1.1 | §4.1.2 (396): tối đa 4 handler/event | `EVENT_BUS_MAX_HANDLERS 8` (`EVT_BLE_DEVICE_DATA` đang có 5 handler) | A | 🟡 | Sửa FSD = 8 |
| 4.1.2 | §4.1.4 (430–455): bảng producer/consumer | Lệch nhiều: `EVT_EVENT_LOG_APPENDED`, `EVT_SYNC_COMPLETED` không tồn tại; `EVT_DEVICE_OFFLINE_ALERT` **không có producer**; `EVT_MQTT_MESSAGE_RECEIVED` không ai post | A + B | 🟠 | Sinh lại bảng từ code (grep `event_bus_post`/`register_handler`). Riêng OFFLINE_ALERT là B (xem 4.5.3) |
| 4.1.3 | §4.1.5 (514–519): `rule_action_request_t` 4 trường | Code thêm `reason`, `source_rule_id`, union `action_command`; `ble_telemetry_t` có union `value` | A | 🟡 | Sửa FSD theo `event_bus.h` |
| 4.1.4 | §4.1.6 (536): handler không I/O, không parse JSON | Vi phạm: publish MQTT chặn (M4); `on_cloud_config_updated` đọc lại file Flash trong dispatcher | B | 🟠 | Giữ yêu cầu, sửa code |
| 4.1.5 | §4.1.6 (542): nút bấm dùng task notification | Khớp (`NOTIFY_BTN_BOOT/SCREEN`) | ✔ | — | — |
| 4.1.6 | FR-EVT-01 (564–579): `pytest tests/host/test_event_bus.py`; 128 event @1000/s thì "64 đầu nhận, 64 sau bị từ chối" | File test **không tồn tại**; không có test host cho event bus. Kịch bản tự mâu thuẫn: dispatcher đang chạy sẽ rút queue nên không thể khẳng định đúng 64/64 | B + **D** | 🟠 | Viết lại contract: dispatcher **tạm dừng** khi bắn (code đã có `event_bus_test_burst` làm đúng vậy), kỳ vọng `accepted = 64`, `dropped = N−64`, heap chênh 0. Viết test host thật bằng C (không phải pytest) |

## §4.2 RTC

| # | FSD (dòng) | Code thực tế | Loại | Mức | Đề xuất |
|---|---|---|:-:|:-:|---|
| 4.2.1 | §4.2.3 (627–647): API `rtc_init/rtc_get_time/rtc_set_timezone` | Tên thật `app_rtc_init/app_rtc_get_time/app_rtc_set_timezone`, `rtc_is_valid` | A | 🟡 | Sửa FSD |
| 4.2.2 | §4.2.5 (665): cấm gọi `time(NULL)` trực tiếp | `ble_adapter.c` gọi `time(NULL)`; vô hại vì sau `settimeofday` thì `time()` và `app_rtc_get_time()` cho cùng giá trị | **D** | 🟡 | Yêu cầu không có giá trị kỹ thuật. Viết lại: "mọi quyết định theo giờ dân dụng phải kiểm tra `rtc_is_valid()`" |
| 4.2.3 | §4.2.5 (666): chưa có giờ tin cậy thì không chạy báo thức/lịch | `scheduler.c:690` có kiểm tra ✔. **Nhưng** `rtc.c:176–189`: DS3231 chưa có giờ (hết pin, mới lắp) → firmware **tự gán 26/09/2026 19:00** → `rtc_is_valid()` = true → báo thức và lịch bật relay chạy sai giờ | **B** | 🔴 | Bỏ việc gán giờ giả. Giờ chưa tin cậy cho tới khi có NTP hoặc đặt tay; OLED hiện "--:--" |
| 4.2.4 | §4.2.5 (670): NTP chỉ 1 lần sau boot, cấm đồng bộ định kỳ vì "giật timer bảo vệ relay" | Code làm đúng như vậy | **D** | 🟠 | Lý do sai: timer relay/rule dùng `esp_timer` monotonic, không bị ảnh hưởng bởi đổi giờ. Hệ quả xấu: máy chạy nhiều tháng không reboot thì không bao giờ chỉnh giờ lại; nếu **không có DS3231** (code hỗ trợ chế độ này) thì đồng hồ trôi theo thạch anh ESP32 (vài giây/ngày). Đề xuất: đồng bộ lại mỗi 24 h, và ghi rõ DS3231 là tuỳ chọn |
| 4.2.5 | §4.2.2.1 (597–609): bảng ánh xạ IANA → POSIX 7 múi giờ | Chỉ map nhóm ICT; chuỗi khác (vd `Asia/Tokyo`) đưa thẳng vào `TZ` → newlib không hiểu → chạy như UTC | B | 🟠 | Hoặc làm đủ bảng, hoặc chỉ cho chọn múi giờ trong bảng (từ chối chuỗi lạ) |
| 4.2.6 | FR-RTC-01 (686): sau mất điện, giờ lệch ≤ 1 s | Phụ thuộc DS3231 + pin | HW | 🟡 | Bạn kiểm tra trên board |

## §4.3 Storage

| # | FSD (dòng) | Code thực tế | Loại | Mức | Đề xuất |
|---|---|---|:-:|:-:|---|
| 4.3.1 | §4.3.1–4.3.4: **LittleFS**, đường dẫn `/storage/` | **SPIFFS**, `/spiffs/` | A / **D** | 🟠 | SPIFFS **không** chịu mất điện tốt như LittleFS và `rename` không nguyên tử (code phải `unlink` trước — L2). Yêu cầu "không bao giờ 0 byte" của FSD **không đạt được** với SPIFFS. Lựa chọn: (a) chuyển LittleFS (phải format phân vùng → mất rules/schedule trên máy, tải lại từ cloud); (b) giữ SPIFFS, ghi 2 bản A/B có CRC. Cần bạn chọn |
| 4.3.2 | §4.3.3: API `storage_atomic_write_file`, `storage_save_*_json` | `storage.c` có `storage_save_schedule_json`/`storage_save_device_list_json` nhưng ghi đè trực tiếp bằng `fopen("w")` (không nguyên tử) và **không ai gọi**; `rule_engine.c:200`, `scheduler.c:293` tự ghi file *(bản đầu ghi "không có" — đã sửa)* | A | 🟡 | Gom về một hàm ghi an toàn dùng chung (dễ test) |
| 4.3.3 | §4.3.5 (754–781): Storage Worker Task + queue 10 slot | Không có; cấu hình cloud được parse và ghi Flash ngay trong task MQTT | B | 🟠 | Cần thiết vì đang ghi Flash trong luồng MQTT và gọi chéo module (1.22). Làm cùng Đợt 3 |
| 4.3.4 | §4.3.5 (773): topic `config/{schedule,rules,devices}` | Một topic `config/schedule` chứa JSON gộp `{schedules, rules, timezone, ble_sensors}` | A | 🟡 | Giữ cách gộp (đơn giản, một bản retained), sửa FSD |
| 4.3.5 | BA-01, §4.3.4: `device_list.json` lưu danh sách cảm biến | **Không lưu**: bảng cảm biến chỉ ở RAM. Reboot khi mất mạng → không còn cảm biến đã đăng ký cho tới khi cloud gửi lại | **B** | 🔴 | **Bắt buộc làm trước khi bật whitelist (Đợt 3)**, nếu không rule ngừng chạy sau mỗi lần reboot offline |
| 4.3.6 | FR-ST-01 (802): lệnh CLI `storage verify` | Không tồn tại | B / C | 🟡 | Thêm nếu giữ contract |
| 4.3.7 | ST-06 (711): RAM fallback 100 bản ghi | `SD_RAM_FALLBACK_CAPACITY 50` | A | 🟡 | Sửa FSD = 50 |

## §4.4 Wi-Fi Provisioning

| # | FSD (dòng) | Code thực tế | Loại | Mức | Đề xuất |
|---|---|---|:-:|:-:|---|
| 4.4.1 | WP-02 (816): SoftAP mở khi chưa cấu hình, bắt đặt mật khẩu trước khi vào dashboard | Khớp (`SET_PASSWORD_HTML`, `web_server.c:785`) | ✔ / D | 🔴 | Xem 1.13: cửa sổ "mạng mở" cho phép người lạ ở gần đặt mật khẩu trước bạn. Đề xuất mật khẩu mặc định riêng từng máy hiện trên OLED |
| 4.4.2 | WP-04 (818): tối đa 5 mạng Wi-Fi | `MAX_SAVED_WIFI 5` ✔ | ✔ | — | — |
| 4.4.3 | WP-08 (822): SoftAP **luôn bật** kể cả khi đã vào Wi-Fi nhà | Theo FSD | **D** | 🟠 | SoftAP luôn phát = thêm một cửa vào hệ thống 24/7 và chiếm thời gian vô tuyến của BLE. Đề xuất: tắt SoftAP khi STA đã kết nối ổn định; bật lại khi mất Wi-Fi > N phút hoặc nhấn nút. Cần bạn chọn |
| 4.4.4 | WP-09 (823): tạm dừng BLE khi đang provisioning | Khớp (`wifi_provisioning.c:237`, resume `:47,:198`) | ✔ | — | — |
| 4.4.5 | §4.4.6 (871–879): namespace NVS `wifi_cfg` cho mọi key | Một phần ở `wifi_cfg`, phần còn lại ở namespace của config_manager | A | 🟡 | Sinh lại bảng NVS từ code |

## §4.5 BLE Adapter

| # | FSD (dòng) | Code thực tế | Loại | Mức | Đề xuất |
|---|---|---|:-:|:-:|---|
| 4.5.1 | §4.5.4 (961–963), FR-BLE-01 (1019): chỉ thiết bị trong whitelist được xử lý | Thiết bị lạ tự thêm và **vẫn phát telemetry** vào rule engine; ghép theo tên ghi đè MAC | **B** | 🔴 | Lý do tự thân (không phải "vì FSD"): người lạ trong tầm BLE điều khiển được sưởi/quạt. Phụ thuộc 4.3.5 và 1.16 |
| 4.5.2 | §4.5.4 parser `mijia_v2`, BTHome mã hoá AES-CCM | Chỉ 0x181A, BTHome không mã hoá, chuỗi `TEMP:` (không có trong FSD) | C + A | 🟠 | Ghi đúng parser hiện có. Chuỗi `TEMP:` là định dạng tự chế, dễ giả nhất → chỉ chấp nhận khi thiết bị đã đăng ký |
| 4.5.3 | BA-04 (928), §4.5.4 (980–988): offline sau 60 s → `EVT_DEVICE_OFFLINE_ALERT` | **Không có** phát hiện offline theo cảm biến | **B** | 🔴 | Cơ sở cho fail-safe máy sưởi đúng nghĩa (M3) và cảnh báo S08 |
| 4.5.4 | §4.5.5 (1003–1004), FR-BLE-01: dedupe 5 s cho gói trùng, refresh định kỳ 10 s, thay đổi ≥ 0.1 °C / ≥ 1 % | Gửi khi ≥ 2 s **hoặc** đổi ≥ 0.2 °C / ≥ 0.5 % | A / D | 🟡 | Cả hai đều chạy được; con số nên chọn theo tần suất phát của cảm biến thật. Đề xuất giữ code, sửa FSD |
| 4.5.5 | §4.5.5 (999), BA-02: passive, `filter_duplicates=0`, 100 ms/30 ms | Khớp (`ble_adapter.c:330–335`) | ✔ | — | — |
| 4.5.6 | §4.5.3 (939): `ble_adapter_reload_whitelist()` | Không có (đồng bộ qua `ble_adapter_sync_devices_from_json`) | A | 🟡 | Sửa FSD |
| 4.5.7 | FR-BLE-01 (1021): lệnh CLI `ble scan` | Không có; CLI có `ble status/start/stop/reg/test` | A | 🟡 | Sửa contract |
| 4.5.8 | (không có trong FSD) | Gói không có độ ẩm → gán **60.0 %** `valid=true` (`ble_adapter.c:285, 481`) | **B3 / D** | 🔴 | Không bao giờ bịa số đo. Cần điều khoản FSD mới: `has_humidity` |
| 4.5.9 | (không có trong FSD) | CLI `ble test` bơm telemetry giả vào rule engine trên firmware chạy thật | D | 🟡 | Giữ cho kiểm thử nhưng ghi vào FSD như test hook, đánh dấu rõ trong log/event (`source=test`) |

## §4.6 MQTT Adapter

| # | FSD (dòng) | Code thực tế | Loại | Mức | Đề xuất |
|---|---|---|:-:|:-:|---|
| 4.6.1 | §4.6.4 (1059–1067): bảng topic | Telemetry ở `gateway/{id}/telemetry` (không theo từng device); có thêm `announce`, `alarm`, `schedule/sync`, `rules/sync`, `system/unclaim`, `config/schedule` gộp | A | 🟠 | Sinh lại bảng từ code (README §3.5 đã có) |
| 4.6.2 | §4.6.3 (1051): publish "non-blocking outbox enqueue" | `esp_mqtt_client_publish` (chặn) | B | 🟠 | M4: dùng `esp_mqtt_client_enqueue` |
| 4.6.3 | §4.6.8 (1133–1136), FR-MQTT-01: backoff 1→60 s + jitter ±20 % | Không cấu hình → esp-mqtt thử lại cố định ~10 s | **D** | 🟡 | Với 1 gateway, thử lại 10 s là hợp lý; backoff chỉ có ý nghĩa khi nhiều thiết bị. Đề xuất: yêu cầu "thử lại 10 s, không dưới 5 s"; contract đo được bằng log |
| 4.6.4 | §4.6.8 (1138): telemetry thời gian thực QoS 0 | Mọi publish QoS 1 | A / D | 🟡 | FSD tự mâu thuẫn (§4.6.3 ghi QoS 1). Chọn: telemetry định kỳ QoS 0, event/ACK QoS 1 |
| 4.6.5 | §4.6.6 (1112): Backend → Web App qua SSE/WebSocket | Không có (web app polling) | C | 🟡 | Hướng phát triển |
| 4.6.6 | `ttl_seconds` của lệnh | Parse nhưng không kiểm tra hết hạn | B | 🟠 | Lệnh tới muộn (sau khi mạng chập chờn) không nên được thực thi. Từ chối và ACK `EXPIRED` |
| 4.6.7 | (không có trong FSD) | `announce` retained chứa claim PIN, mọi gateway chung tài khoản MQTT | D | 🔴 | Xem M5 báo cáo đánh giá |

## §4.7 Rule Engine

| # | FSD (dòng) | Code thực tế | Loại | Mức | Đề xuất |
|---|---|---|:-:|:-:|---|
| 4.7.1 | RE-03 (1175): đánh giá telemetry MQTT | Không có | C | 🟡 | Hướng phát triển |
| 4.7.2 | §4.7.5 mục 3 (1243–1257): `current_state` đồng bộ 100 % theo relay | Code có thêm **manual override 30 phút** (người bấm tay thắng tự động) — không có trong FSD | A | 🟠 | Hành vi tốt, ghi vào FSD kèm contract |
| 4.7.3 | §4.7.5 mục 4 (1259–1261), RE-08: xử lý OFFLINE_ALERT | Handler có nhưng không bao giờ được gọi (4.5.3) | B | 🔴 | Phụ thuộc 4.5.3 |
| 4.7.4 | §4.7.5 mục 5 (1263–1266): chọn độ ẩm khi tên rule chứa `"hum"` / target `relay_3` / `"dehum"` | Code làm đúng như FSD, và thêm: ghép rule "hum" với **bất kỳ** cảm biến tên có `"temp"` | **D** | 🔴 | Chính yêu cầu này là nguồn lỗi B3: ý nghĩa của rule phụ thuộc vào cách đặt tên. Viết lại: rule có trường `metric` bắt buộc |
| 4.7.5 | FR-RULE-01 (1303, 1309): bật tay quạt → `current_state=true` → khi nhiệt độ xuống 28 °C rule **tự tắt** quạt | Code: bật tay → `current_state=false` + **override 30 phút**, rule không đụng tới relay đó trong 30 phút | **D** (chọn ngữ nghĩa) | 🟠 | Hai ngữ nghĩa trái nhau. "Người bấm tay thắng tự động trong 30 phút" an toàn và dễ hiểu hơn với người dùng; nhưng sưởi bật tay vẫn phải chịu giới hạn 30 phút và fail-safe. Cần bạn chọn, rồi viết lại contract |
| 4.7.6 | FR-RULE-01 (1315): `pytest tests/host/test_rule_engine.py` | Test thật là C: `test/host/test_rule_engine.c` (biên dịch `rule_engine.c` thật ✔) | A | 🟡 | Sửa lệnh trong contract |

## §4.8 Scheduler

| # | FSD (dòng) | Code thực tế | Loại | Mức | Đề xuất |
|---|---|---|:-:|:-:|---|
| 4.8.1 | SC-01, SC-02, SC-06: poll 5 s, chống bắn trùng, chặn khi giờ chưa tin cậy | Khớp (`scheduler.c:690, 748`) | ✔ | — | Nhưng xem 4.2.3: "giờ tin cậy" đang bị gán giả |
| 4.8.2 | SC-07 (1335): quét bù tối đa 15 phút khi giờ nhảy tới | Không có | C / **D** | 🟠 | Quét bù **báo thức** thì hợp lý; quét bù **lịch bật relay** (vd bật sưởi trễ 15 phút) thì có thể không mong muốn. Viết lại: chỉ bù báo thức, không bù automation |
| 4.8.3 | SC-08: snooze nằm ở scheduler (`scheduler_snooze_alarm`) | Snooze nằm ở `display.c` (`display_snooze_alarm(9)`) | A | 🟡 | Sửa FSD |
| 4.8.4 | FR-SCHED-01 (1454): `pytest tests/host/test_scheduler.py` | Có `test/host/test_scheduler_snooze.c` nhưng test **bản sao** logic, không biên dịch `scheduler.c` | B | 🟠 | Đưa `scheduler.c` thật vào host test |

## §4.9 Display

| # | FSD (dòng) | Code thực tế | Loại | Mức | Đề xuất |
|---|---|---|:-:|:-:|---|
| 4.9.1 | §4.9.3: 3 trang + provisioning | 4 trang (thêm 4/4 ghép nối cloud: IMEI + PIN) + provisioning | A | 🟡 | Sửa FSD |
| 4.9.2 | DI-07, FR-DISP-02 (1585), §4.9.4 (1511): OLED hiện "Pass: changeme"; reset đưa SoftAP về `changeme` | SoftAP **mở** khi reset (đúng WP-02/WP-07) | A | 🟡 | FSD **tự mâu thuẫn** (WP-07 nói OPEN, §4.9.4 nói changeme). Thống nhất theo quyết định ở 1.13 |
| 4.9.3 | §4.9.4: BOOT khi chuông reo chỉ snooze; FR-DISP-01 (1566): giữ BOOT ≥ 5 s lúc chuông reo vẫn chỉ snooze | Code: BOOT nhấn < 2 s = snooze, **giữ ≥ 2 s = tắt chuông** | A | 🟡 | Hành vi code hợp lý (an toàn: không bao giờ reset khi chuông reo). Sửa FSD + contract |
| 4.9.4 | §4.9.6 (1550–1552): còi **passive** PWM LEDC 2.7 kHz, thư viện u8g2, OLED "I2C hoặc SPI" | Còi **active** điều khiển mức số GPIO 5; driver OLED tự viết; chỉ I2C | A / HW | 🟡 | Sửa FSD theo phần cứng thật |
| 4.9.5 | FR-DISP-01 (1570): `schedule add 99 alarm 12:00` | CLI thật: `schedule add [id] <alarm\|auto> <HH:MM> <title_or_target> [cmd]` | A | 🟡 | Sửa contract |

## §4.10 Relay Controller

| # | FSD (dòng) | Code thực tế | Loại | Mức | Đề xuất |
|---|---|---|:-:|:-:|---|
| 4.10.1 | §4.10.3: interlock bất đối xứng, dwell 180 s chỉ relay 3, lockout 300 s, max-ON | Khớp | ✔ | — | Điểm mạnh nhất, giữ nguyên |
| 4.10.2 | §4.10.3 mục 3 (1628): lệnh TẮT luôn thực thi ngay | Lệnh TẮT có thể thất bại khi mutex bận 100 ms (M2) | B | 🔴 | Hạ GPIO trước khi lấy mutex |
| 4.10.3 | §4.10.3 mục 4 (1631): quạt/aux chống rung cơ ≤ 1 s | Không có; `TOGGLE` liên tục có thể bật/tắt relay nhanh tuỳ ý | B | 🟡 | Thêm khoảng tối thiểu 1 s giữa hai lần đổi trạng thái (trừ lệnh TẮT an toàn) |
| 4.10.4 | §4.10.4 (1636): cắt sưởi khi **cảm biến của nó** mất > 60 s | Cắt khi **không có cảm biến nào** gửi dữ liệu hợp lệ > 60 s (M3) | B | 🔴 | Phụ thuộc 4.5.3 |
| 4.10.5 | FR-RELAY-01 (1696): `pytest tests/host/test_relay_controller.py` | `test_relay_interlock.c` test **bản sao**, không biên dịch `relay_controller.c` | B | 🔴 | Module an toàn quan trọng nhất lại không có test code thật. Làm ở Đợt 0 |
| 4.10.6 | §2.3 + §4.10.5: lockout 300 s | Lockout chỉ ở RAM; reboot (kể cả do supervisor) xoá lockout | D | 🟠 | Thêm yêu cầu: lockout sưởi lưu NVS, còn hiệu lực sau reboot |

## §4.11 SD Logger

| # | FSD (dòng) | Code thực tế | Loại | Mức | Đề xuất |
|---|---|---|:-:|:-:|---|
| 4.11.1 | §4.11.3: header 24 B, record 172 B | Khớp, có `_Static_assert` (`sd_logger.h:59`) | ✔ | — | — |
| 4.11.2 | §4.11.1 (1704): queue 30 slot | 16 | A | 🟡 | Sửa FSD |
| 4.11.3 | §4.11.3 (1749): trần 50 000 bản ghi, vòng tròn ghi đè cũ nhất | **Không có trần**; `sync_queue.bin` chỉ lớn lên, kể cả khi đã gửi hết không thu gọn/đặt lại offset. Dọn dẹp ổ đầy chỉ xoá CSV | **B** | 🟠 | Khi `read_offset == write_offset` → đặt lại về đầu file; thêm trần kích thước |
| 4.11.4 | §4.11.3 (1755), FR-SD-02 (1788): `read_offset` chỉ tăng **sau PUBACK** | Tăng ngay khi `mqtt_adapter_publish` trả true (mới vào outbox) | **B** | 🟠 | Mất kết nối ngay sau đó → dữ liệu backfill bị mất. Yêu cầu FSD đúng, sửa code (dùng `MQTT_EVENT_PUBLISHED` + msg_id) |
| 4.11.5 | §4.11.4 (1760): `f_sync` sau 10 bản ghi / 5 s | Chỉ `fflush` (đẩy buffer libc, không ép FATFS ghi xuống thẻ); biến `items_since_flush` đếm nhưng không dùng | B | 🟠 | Thêm `fsync(fileno(f))` theo đúng chu kỳ |
| 4.11.6 | §4.11.2 (1715): `logs/system_YYYY-MM.log`, `crash.log` | Không ghi system log; `crash.log` có hàm nhưng không ai gọi (1.21) | B / C | 🟡 | Ghi crash dump vào `crash.log` khi boot; system log để hướng phát triển |
| 4.11.7 | FR-SD-02 (1792): `pytest tests/host/test_sync_queue.py` | Không tồn tại; `tests/host/test_native_assertions.py` chỉ tính `struct.calcsize` trong Python (luôn đúng) | B | 🟠 | Test C thật cho ghi/đọc/backfill với file tạm trên host |

## §4.12 Config Manager & Web local

| # | FSD (dòng) | Code thực tế | Loại | Mức | Đề xuất |
|---|---|---|:-:|:-:|---|
| 4.12.1 | §4.12.2, FR-CFG-01: nạp `config.json` | Có: `/sdcard/config.json` (nạp 1 lần rồi đổi tên `.bak`), `/storage` → `/spiffs/config.json` | ✔ / D | 🟠 | File `.bak` trên thẻ SD vẫn chứa **mật khẩu Wi-Fi, API key, mật khẩu MQTT dạng rõ**; ai rút thẻ là đọc được. Đề xuất: xoá hẳn sau khi nạp thành công |
| 4.12.2 | §4.12.3: CLI `rule add`, `config set mqtt <uri>` | Có `rule add <id> <sensor> <GT\|LT> <thr> <target> <cmd>` *(bản đầu ghi nhầm là không có — đã sửa khi viết FSD v1.1)*; `config set mqtt <uri> [interval_s]`; có thêm `config set apikey/gwid`, `relay`, `sd`, `rgb`, `test freeze` | A | 🟡 | Sinh lại bảng CLI từ `help` |
| 4.12.3 | §4.12.4: bảng endpoint local (15 dòng) | Code có ~25 endpoint (thêm schedules, alarm, time, devices, mqtt/control, ota, rules/test). `POST /save` FSD ghi "không auth", code chặt hơn (SoftAP / chưa cấu hình / API key) | A | 🟡 | Sinh lại bảng từ code (README §3.4) |
| 4.12.4 | §4.12.4 (1867): `GET /api/status` không auth | Đúng, nhưng trả cả **claim PIN** (M5a) | D | 🔴 | Thêm vào FSD: dữ liệu bí mật (PIN) chỉ trả khi SoftAP hoặc có API key |
| 4.12.5 | §4.12.4 (1874): factory_reset "khôi phục toàn bộ cài đặt gốc và xoá file cấu hình" | Chỉ xoá Wi-Fi + mật khẩu SoftAP (1.9) | D | 🟡 | Thống nhất tên gọi/ý nghĩa với 1.9 |
| 4.12.6 | FR-CFG-02 (1897): `ble reg` ghi vào RAM **và NVS** | Chỉ RAM (4.3.5) | B | 🔴 | — |

## §4.13 Supervisor

| # | FSD (dòng) | Code thực tế | Loại | Mức | Đề xuất |
|---|---|---|:-:|:-:|---|
| 4.13.1 | §4.13.1, §4.13.3 (1953): kết hợp **hardware TWDT**, gọi `esp_task_wdt_reset()` | Không dùng `esp_task_wdt_*`. Nếu chính `supervisor_task` treo thì không ai phát hiện | **B** | 🟠 | Lý do tự thân: cần một tầng giám sát độc lập với code tự viết. Đăng ký `supervisor_task` vào TWDT (vài dòng) |
| 4.13.2 | (không có trong FSD) | So sánh thời gian không dấu có thể **reboot nhầm** (M1, `supervisor.c:86,95`) | B | 🟠 | Sửa 1 dòng + test host |
| 4.13.3 | §4.13.2 (1924–1928): mặt nạ động bỏ bit SD/OLED khi thiếu phần cứng | Không có; nhưng không cần vì `sd_log_task`, `display_task` vẫn chạy và báo nhịp tim khi thiếu thiết bị | A | 🟡 | Bỏ khỏi FSD |
| 4.13.4 | §4.13.2 (1929–1945): chống bootloop (`consecutive_crashes ≥ 3` → Safe Mode, SoftAP `SmartClock-Recovery`) | Không có | C / D | 🟠 | Hữu ích thật (file rules/schedule hỏng có thể gây crash lặp). Nhưng relay đã LOW khi boot nên không nguy hiểm. Đề xuất: làm bản tối giản — đếm crash liên tiếp, ≥ 3 thì bỏ qua nạp `rules.json`/`schedule.json` |
| 4.13.5 | (không có trong FSD) | Crash dump chỉ ghi khi supervisor phát hiện task treo; **panic, brownout, watchdog phần cứng không được ghi lại** | D | 🟠 | Thêm yêu cầu: lúc boot đọc `esp_reset_reason()`, đưa vào `announce`/log để biết thiết bị từng reset vì sao |
| 4.13.6 | FR-SUP-01/02: chuỗi log `[SUP] System healthy…`, `[BOOT] Last reset caused by…` | Log thật: `[SYS HEALTH] Active: 0x7F | Alive: 0x7F`, `[SUP] CRASH DUMP DETECTED FROM PREVIOUS RUN!` | A | 🟡 | Sửa contract theo log thật |

## §4.14 Boot sequence

| # | FSD (dòng) | Code thực tế | Loại | Mức | Đề xuất |
|---|---|---|:-:|:-:|---|
| 4.14.1 | §4.14: 17 bước, supervisor (4) trước relay_controller (5) | 17 bước, relay_controller (4) trước supervisor (5); log ghi lẫn `x/16` và `x/17` | A | 🟡 | Sửa FSD và chuỗi log |
| 4.14.2 | §4.14 (2005, 2009): "TWDT 15 s", "buzzer GPIO 1", "fallback SD → /storage" | Xem 1.1, 1.7; fallback là RAM 50 bản ghi | A | 🟡 | — |
| 4.14.3 | KPI-BOOT-01: đồng hồ hiện < 1.5 s | Chưa đo | HW | 🟡 | Bạn đo bằng log timestamp lúc flash |

---

## §5–7 Backend, Web App, Mô hình dữ liệu

| # | FSD (dòng) | Code thực tế | Loại | Mức | Đề xuất |
|---|---|---|:-:|:-:|---|
| 5.1 | §5.1 (2037), §5.3 (2059): backend "cung cấp MQTT broker", Mosquitto | Backend là **client** của EMQX Cloud | A | 🟡 | Sửa FSD |
| 5.2 | BE-09 (2051): auth là Should-have | Đã có JWT, nhưng middleware **mặc định mở** khi thiếu `REQUIRE_AUTH` (L4) và **không kiểm tra chủ sở hữu** ở devices/schedules/rules/events/telemetry (B1) | **B** | 🔴 | Nâng auth + ownership lên **Must**; FSD dòng 3207 đã yêu cầu ownership |
| 5.3 | (không có trong FSD) | Backend **tự tạo lại 3 rule mặc định (có rule bật sưởi < 22 °C) và 2 lịch mặc định** mỗi khi gateway không còn rule/lịch nào (`broker.js:150–173`, gọi từ list rules/schedules và publish config). Cờ "đã seed" chỉ ở RAM → Render ngủ/khởi động lại là mất | **D** | 🔴 | Người dùng xoá hết rule → rule sưởi tự sống lại và bị đẩy xuống thiết bị. Không được tự sinh cấu hình điều khiển tải. Đề xuất: chỉ seed **một lần khi claim**, hoặc bỏ hẳn |
| 5.4 | §6.2.6 (2123–2125): web app đổi MQTT broker, reset Wi-Fi, upload OTA | Không có; trang Settings hiện version, và **tự hiện "1.6.0"** khi không biết version | C + D | 🟡 | Không hiển thị số giả; hiện "không rõ" |
| 5.5 | §6.2.2 (2087): xoá thiết bị → xoá rule liên quan | Có (`deviceController.js:229`) | ✔ | — | — |
| 7.1 | §7.2.1: mật khẩu bcrypt | scrypt + salt + `timingSafeEqual` | A | 🟡 | Sửa FSD (scrypt cũng đạt chuẩn) |
| 7.2 | §7.2.2: Gateway không có IMEI/claim | Có `imei` (unique), `macAddress`, `claimCode`, `claimExpiresAt`, status thêm `unclaimed/active` | A | 🟡 | Sửa FSD |
| 7.3 | §7.2.3: `device_id` UNIQUE toàn hệ thống | Unique theo `(gatewayId, deviceId)` | A | 🟡 | Code đúng hơn (hai nhà cùng có `relay_1`) |
| 7.4 | §7.2.5: `condition_type` có `eq` | Chỉ `gt`/`lt` (firmware không hỗ trợ `eq`) | A | 🟡 | Bỏ `eq` (so bằng với số thực không có ý nghĩa cho cảm biến) |
| 7.5 | §7.2.6–7.2.7 | `EventLog`, `TelemetryLog` không có `onDelete: Cascade` → xoá gateway sẽ lỗi khoá ngoại | B | 🟡 | Thêm cascade hoặc xoá mềm |
| 7.6 | §3.2 Luồng 3 (346): backend dedupe theo `(device_id, timestamp)` | Batch backfill có dedupe ✔; telemetry trực tiếp dùng **giờ server** (`recordedAt: now`) thay vì giờ đo của gateway | D | 🟡 | Ghi rõ: telemetry trực tiếp dùng giờ server; backfill dùng giờ gateway |
| 7.7 | §7.3 (2260–2261): `schedule.json` dùng khoá `repeat`, `date` | Firmware đọc `repeat_days` / `repeat_days_indices` / `repeat_days_mask`, `one_time_date` | A + D | 🟡 | Firmware nhận **3 kiểu** khoá cho cùng một thứ; rule cũng nhận `sensor_device_id`/`device_id`, `condition_type`/`condition`… Chặt chẽ hơn: **một** schema chuẩn có version, từ chối khoá lạ |
| 7.8 | §7.3 (2294): one-time schedule tự `enabled=false` sau khi chạy | Không thấy code làm | B / C | 🟡 | Firmware đã so khớp theo ngày nên không chạy lại; chỉ là dữ liệu cũ tồn đọng. Hướng phát triển |
| 7.9 | §7.4 (2326–2364): `device_list.json` có `parser_type`, `bindkey`, thiết bị MQTT | Không có file; cảm biến không có `parser_type` (tự nhận dạng) | C / B | 🟠 | Phần lưu file là B (4.3.5); `bindkey`/thiết bị MQTT là C |

## §8–9 API & MQTT

| # | FSD (dòng) | Code thực tế | Loại | Mức | Đề xuất |
|---|---|---|:-:|:-:|---|
| 8.1 | §8.2 (2432–2454): gateway gọi `POST /register-claim` qua HTTP | Firmware **không gọi** (dùng MQTT `announce`), web cũng không. Endpoint vẫn tồn tại, mở cho **mọi user đã đăng nhập**: đặt `claimCode` tuỳ ý cho gateway chưa claim, và đổi trạng thái gateway đã claim nhưng đang offline thành `unclaimed` (`gatewayController.js:171–227`) | **B + D** | 🔴 | IMEI tính tất định từ MAC (`config_manager.c:29`), MAC phát công khai qua sóng → kẻ tấn công có thể đặt PIN của mình rồi claim gateway chưa có chủ. **Xoá endpoint** |
| 8.2 | §8.2 (2460–2490): claim bằng `claim_code`, trả về `api_key` + **MQTT credential riêng của gateway**; 5 lần sai → 429; quá hạn → 410 | Claim bằng **IMEI + PIN**; không cấp credential; 10 lần / 15 phút; quá hạn → 403 | A + **D** | 🔴 | Phần FSD "cấp credential MQTT riêng từng gateway" là thiết kế **an toàn hơn** code (xem 1.2, M5). Giữ làm mục tiêu (C, tác động cao). Phần còn lại sửa FSD theo code |
| 8.3 | §8.2, FR-CLAIM-01: "IMEI" như một định danh bí mật | IMEI = hàm của MAC, không bí mật | D | 🟠 | Ghi rõ trong FSD: IMEI chỉ là định danh, **PIN** mới là bí mật; PIN phải chỉ hiện ở nơi cần có mặt vật lý (OLED, SoftAP) |
| 8.4 | §8.4 (2693): `PATCH /schedules/{id}/toggle` | Có (`routes/schedules.js:28`) | ✔ | — | README thiếu, cần bổ sung |
| 8.5 | §8.6 (2754–2760): config qua `config/schedule` + `config/devices`, telemetry `device/{did}/telemetry`, LittleFS + `storage_task` | Xem 4.3.4, 4.6.1, 4.3.1, 4.3.3 | A / B | 🟠 | — |
| 8.6 | §9.2: payload telemetry `{device_id, value, unit, valid, timestamp}` | Hai kiểu payload trên cùng topic `telemetry`: từ BLE `{device_id, temperature, humidity, uptime_s, valid}`, định kỳ `{uptime_s, free_heap, ip, rtc_time, temperature?, humidity?}` — **không có timestamp đo** | **D** | 🟠 | Trộn telemetry cảm biến và sức khoẻ hệ thống trên cùng topic, phân biệt bằng "có trường nào". Tách `telemetry` (cảm biến, có timestamp) và `health` (hệ thống) |
| 8.7 | §9.3 FR-MQTT-01 (2949): phiên `CleanSession = 0`, KeepAlive 30 s, gửi lại bản tin chưa PUBACK sau khi kết nối lại | Gateway: keepalive 60 s, clean session mặc định; backend: clean session + clientId ngẫu nhiên (M6) | B | 🟠 | Backend: clientId cố định + `clean:false` (Đợt 1). Gateway: dùng outbox esp-mqtt (enqueue) |
| 8.8 | §9.3 (2961): cấm QoS 0 cho telemetry | Mâu thuẫn với §4.6.8 (QoS 0 cho telemetry) | D | 🟡 | FSD tự mâu thuẫn; chọn một (4.6.4) |
| 8.9 | §9.3 (2969): khuyến nghị "tài khoản xác thực riêng biệt từng Gateway" | Một tài khoản cho tất cả | B / C | 🔴 | Xem 1.2 |

## §10–15 Use case, Lỗi, NFR, Ràng buộc, Nghiệm thu

| # | FSD (dòng) | Code thực tế | Loại | Mức | Đề xuất |
|---|---|---|:-:|:-:|---|
| 10.1 | UC-02: thêm thiết bị trên web → gateway nạp | Ngược lại: gateway thấy cảm biến → backend **tự tạo** Device | B | 🔴 | Xem 1.16 |
| 10.2 | UC-06 (bước 2): "NTP Smooth Slew" khi có mạng lại | One-shot NTP chỉ sau boot (4.2.4) | D | 🟡 | FSD tự mâu thuẫn với §4.2.5 |
| 10.3 | §15.2 bước 10: "mô phỏng conflict khi sửa offline" | Không có chính sách xung đột. Sửa rule/lịch **trên web local lúc mất mạng**: `mqtt_adapter_publish` trả false, nội dung `schedule/sync`/`rules/sync` **bị bỏ**; khi có mạng lại chỉ xoá retained, **không gửi lại** → cloud vẫn giữ bản cũ, lần sửa trên web sau sẽ đè mất thay đổi local | **B + D** | 🟠 | Cần một điều khoản: phiên bản cấu hình (version/updated_at) + quy tắc "bản mới hơn thắng"; gateway gửi lại bản local khi kết nối lại |
| 11.1 | §11.1: cảm biến timeout → post `valid=false` | Không có (4.5.3) | B | 🔴 | — |
| 11.2 | §11.2 (3095): mất cảm biến → **máy hút ẩm (relay 3) TẮT** | Chỉ cắt máy sưởi | B / D | 🟠 | Hợp lý: máy nén chạy theo dữ liệu cũ đến 60 phút. Đề xuất giữ yêu cầu FSD |
| 11.3 | §11.3 (3112): "chân relay `gpio_hold_en()` để không chattering" khi restart | Không có | **D** | 🔴 | **Mâu thuẫn với nguyên tắc an toàn §4.14 bước 2** (boot → relay LOW). Giữ relay qua reset nghĩa là sưởi có thể vẫn BẬT trong lúc firmware khởi động/treo. Xoá yêu cầu này |
| 11.4 | §11.3 (3103): `supervisor_task` được bảo vệ bởi hardware TWDT | Không (4.13.1) | B | 🟠 | — |
| 11.5 | §11.5.1: thử mount lại SD mỗi 10 s | 20 s | A | 🟡 | Sửa FSD |
| 11.6 | §11.5.3: `f_sync` theo batch | Chỉ `fflush` (4.11.5) | B | 🟠 | — |
| 12.1 | §12.1: "BLE scan interval 10 giây giữa các vòng poll", "240MHz", event queue "20 slot" | Quét thụ động liên tục; 160 MHz; 64 slot | A | 🟡 | NFR viết cho một thiết kế cũ (poll GATT). Viết lại toàn bộ §12.1–12.2 theo số đo thật (heap thật in ở log `[SYS HEALTH]`) |
| 12.2 | §12.3: "giờ ± 2 phút/tháng, hiệu chỉnh mỗi lần có NTP" | NTP chỉ 1 lần/boot | D | 🟡 | Xem 4.2.4 |
| 12.3 | §12.4.1 (3207): ownership mọi request | Chỉ route gateway (B1) | B | 🔴 | — |
| 12.4 | §12.4.1 (3208): CORS cấm wildcard | Khi không đặt `ALLOWED_ORIGIN`: `origin: true` = **phản chiếu mọi origin** kèm credentials; khi có đặt: vẫn cho mọi `*.github.io` | **B** | 🟠 | Chỉ cho đúng origin của web app (`https://<user>.github.io`) và localhost khi dev |
| 12.5 | §12.4.1 (3209): mọi `/api/v1/...` cần Bearer | Fail-open khi thiếu `REQUIRE_AUTH` (L4) | B | 🟠 | — |
| 12.6 | §12.4.1 (3212): "không cho phép anonymous" MQTT | Đúng (user/pass) nhưng **dùng chung** | D | 🔴 | Xem 1.2 |
| 12.7 | FR-SEC-02: endpoint nhạy cảm cần API key | Khớp; trừ `GET /api/status` lộ claim PIN (4.12.4) | ✔ / B | 🔴 | — |
| 13.1 | §13.1, §13.2: PSRAM 8 MB, LittleFS | Xem 1.4, 4.3.1 | A / D | 🟡 | — |
| 13.2 | §13.3 mục 3: "Backend luôn sẵn sàng khi có Internet" | Render free **ngủ** khi không có HTTP → giả định sai (M6) | **D** | 🟠 | Viết lại giả định + yêu cầu chịu được backend vắng mặt (clean session=false) |
| 13.3 | §13.3 mục 2: tối đa 32 rule, 50 lịch, 16 cảm biến | `MAX_RULES`, `MAX_SCHEDULE_ENTRIES` cần đối chiếu; `BLE_MAX_DEVICES 16` ✔. Backend **không** giới hạn số rule/lịch → có thể đẩy xuống nhiều hơn firmware chứa được và bị cắt âm thầm | B | 🟠 | Backend validate giới hạn giống firmware; firmware báo lỗi khi vượt |
| 13.4 | §13.3 mục 7: múi giờ không đổi sau setup | Đổi được từ cloud (`config/schedule` có `timezone`) | A | 🟡 | Sửa FSD |
| 13.5 | §13.3 mục 9: phân mảnh heap "không đáng kể trong thời gian demo" | Thiết bị chạy 24/7 thật, không phải demo | **D** | 🟠 | Thay giả định bằng phép đo: theo dõi `free_heap` và `largest_free_block` qua telemetry health trong ≥ 7 ngày |
| 14.1 | §14.2 M09: SoftAP WPA2 "changeme" | Xem 1.13 | D | 🔴 | — |
| 14.2 | §14.2 M02: "0x181A từ sensor đã đăng ký" | Nhận cả cảm biến chưa đăng ký | B | 🔴 | — |
| 15.1 | §15.1: vùng reserved 8 MB cho coredump, font u8g2 | Không dùng; coredump chưa bật | C | 🟡 | Có thể bật coredump-to-flash (giúp điều tra crash thật, liên quan 4.13.5) |
| 15.2 | §15.2 bước 2: thêm "actuator MQTT" | Không hỗ trợ | C | 🟡 | Bỏ khỏi kịch bản demo |
| 15.3 | Các contract dẫn tới `pytest tests/host/test_*.py` (event_bus, rule_engine, scheduler, relay_controller, sync_queue), `test_gateway_claim_lifecycle.py`, `test_mqtt_protocol.py` | Không file nào tồn tại; test thật nằm ở `test/host/*.c` và `website/backend/tests/*.js` | A + B | 🟠 | Mỗi contract phải trỏ tới test **có thật** và **chạy code thật** |

---

## Tổng hợp

### Thống kê

155 mục đối soát. Một mục có thể mang nhiều nhãn (vd "A + B"), nên tổng các dòng dưới lớn hơn 155.

| Loại | Số mục | Ghi chú |
|---|---:|---|
| ✔ Khớp | 14 | — |
| **A** FSD lỗi thời | 50 | Chủ yếu số liệu, tên hàm, chân GPIO, topic, CLI. Sửa tài liệu, không rủi ro |
| **B** Code sai/thiếu | 53 | Trong đó **20 mục 🔴** |
| **C** Chưa làm, để sau | 20 | Mijia, thiết bị MQTT, WebSocket, OTA cloud, LED trạng thái… |
| **D** Yêu cầu FSD có vấn đề | 45 | Trong đó **13 mục 🔴** — đây là nhóm cho thấy FSD không thể dùng làm chuẩn nguyên trạng |
| **HW** Cần xác minh trên board | 6 | — |
| Tổng mục 🔴 | 32 | Nhiều mục 🔴 là cùng một vấn đề nhìn từ các chương khác nhau; gộp lại còn 14 việc (bảng dưới) |

### Các mục 🔴 (an toàn/bảo mật) — sắp theo thứ tự nên xử lý

| Ưu tiên | Mục | Tóm tắt | Ghi chú phụ thuộc |
|:-:|---|---|---|
| 1 | 8.1 | Xoá endpoint `register-claim` (chiếm gateway chưa claim) | Backend, độc lập |
| 2 | 5.2, 12.3 (B1) | Kiểm tra chủ sở hữu mọi route | Backend, độc lập |
| 3 | 5.3 | Backend tự sinh lại rule bật sưởi | Backend, độc lập |
| 4 | 4.12.4, 12.7 (M5a) | `/api/status` lộ claim PIN | Firmware |
| 5 | 4.10.2 (M2) | Lệnh TẮT relay có thể thất bại | Firmware |
| 6 | 4.2.3 | Gán giờ giả 26/09/2026 khi DS3231 mất giờ | Firmware |
| 7 | 11.3 | Xoá yêu cầu `gpio_hold_en` khỏi FSD | Chỉ tài liệu |
| 8 | 1.12 | **Bạn kiểm tra**: relay có tắt khi nhấn giữ RESET? | Phần cứng — làm trước mọi thứ |
| 9 | 4.3.5, 4.12.6 | Lưu danh sách cảm biến vào flash | **Phải xong trước 10** |
| 10 | 4.5.1, 1.16, 10.1, 14.2 (B2) | Whitelist BLE + đăng ký chủ động | Cần 9 |
| 11 | 4.5.3, 4.7.3, 4.10.4, 11.1 (M3) | Phát hiện offline theo từng cảm biến → cắt sưởi | Cần 10 |
| 12 | 4.5.8, 4.7.4 (B3) | Bỏ độ ẩm giả; rule có `metric` | Cần điều khoản FSD mới |
| 13 | 1.13, 4.4.1, 14.1 | Mật khẩu SoftAP mặc định riêng từng máy | Cần bạn chọn |
| 14 | 4.10.5 | Test host cho `relay_controller.c` thật | Làm ở Đợt 0 |
| — | 1.2, 4.6.7, 8.2, 8.9, 12.6 | Credential MQTT riêng từng gateway | Tác động cao, để sau |

### Các quyết định cần bạn chọn (FSD hiện tại không đủ để quyết)

| # | Câu hỏi | Lựa chọn | Mình đề xuất |
|---|---|---|---|
| Q1 | Bấm tay relay thì rule xử lý thế nào? (4.7.5) | (a) Tay thắng 30 phút — như code · (b) Rule vẫn tắt khi qua ngưỡng — như FSD | **(a)**, kèm: sưởi bật tay vẫn chịu giới hạn 30 phút + fail-safe |
| Q2 | SoftAP lần đầu (1.13, 4.4.1) | (a) Mở như hiện tại · (b) Mật khẩu riêng từng máy hiện trên OLED | **(b)** |
| Q3 | SoftAP sau khi đã vào Wi-Fi nhà (4.4.3) | (a) Luôn bật như FSD · (b) Tắt khi STA ổn định, bật lại khi mất Wi-Fi / nhấn nút | **(b)** |
| Q4 | Hệ thống file cấu hình (4.3.1) | (a) Chuyển LittleFS (format lại, tải lại từ cloud) · (b) Giữ SPIFFS + ghi 2 bản có CRC | **(a)** nếu chấp nhận một lần mất cấu hình local; còn không thì (b) |
| Q5 | NTP (4.2.4) | (a) Một lần/boot như FSD · (b) Đồng bộ lại mỗi 24 h | **(b)** |
| Q6 | Seed rule mặc định (5.3) | (a) Bỏ hẳn · (b) Chỉ một lần khi claim | **(a)** — người dùng tự tạo rule tải nhiệt |
| Q7 | Mất cảm biến thì máy hút ẩm (11.2) | (a) Tắt như FSD · (b) Giữ, chỉ chịu max-ON | **(a)** |
| Q8 | Giữ BOOT 5 s làm gì? (1.9) | (a) Chỉ Wi-Fi reset, giống CLI/API · (b) Reset xưởng | **Chốt: (b) reset xưởng đầy đủ** (FSD WP-07), CLI/API dùng cùng hàm. Đổi Wi-Fi bằng nút **GPIO 7** giữ 3 s → SoftAP 10 phút (WP-11) |
| Q9 | Relay chưa lắp | — | **Chốt: treo** mọi việc relay trên phần cứng → Đợt R |

**Đã chốt (13/12/2026):** Q1 (a), Q2 (b), Q3 (b), **Q4 (b) — giữ SPIFFS, ghi 2 bản A/B có CRC**, Q5 (b), Q6 (a), Q7 (a), **Q8 (b) reset xưởng + GPIO 7 mở SoftAP**, **Q9 relay treo**.

**Đợt 1 backend xong (13/12/2026):** 5.2, 5.3, 8.1, 12.3, 12.5, 8.7 (phần backend), 13.3 (phần giới hạn backend) đã sửa, Jest 117/117. 12.4 (CORS) còn mở.

**Phát hiện thêm khi đọc serial board (13/12/2026):** `ble_adapter_init()` đăng ký cứng 2 cảm biến giả `sensor_temp_01` (FA:BB:CC:11:22:33) và `sensor_hum_01` (FA:BB:CC:44:55:66) mỗi lần boot (`ble_adapter.c:382–383`) → `[deviation]`, FSD BA-10. Board hiện có 0 rule, 0 lịch, không có cảm biến thật.

### Cách cập nhật FSD

1. Bạn trả lời Q1–Q7.
2. Mình sửa FSD bằng `/define update` theo **từng mục §**, mỗi lần một commit, thứ tự: §4.10 → §4.5 → §4.3 → §4.2 → §4.7 → §12.4 → §8–9 → phần còn lại. Mỗi yêu cầu được gắn nhãn trạng thái: `implemented` / `deviation (B)` / `deferred (C)`.
3. Mỗi verification contract trỏ tới test có thật. Contract nào chưa có test → đánh dấu `test: missing`, không ghi "PASS".
4. Một subagent độc lập (không viết bản sửa) rà lại FSD mới so với code trước khi bắt đầu sửa code.
