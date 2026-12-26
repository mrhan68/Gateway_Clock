# Functional Specification Document (FSD)
# Smart Clock as Edge IoT Gateway

**Phiên bản:** 1.5.0 (mục tiêu firmware 2.4.2: loại số đo vô lý, cảm biến FAULTY, nhãn OLED, chặn rule mâu thuẫn, cảnh báo cảm biến hay rớt; xem "Thay đổi v1.5.0" ở §0; kế thừa v1.4.0 — mục tiêu firmware 2.4.0: Đợt 2 bảo mật & độ tin cậy — VD-08/VD-28 telemetry `v` + `ts`, VD-26 khử trùng lệnh + TTL an toàn, VD-05 xác thực thời gian X.509 + chờ NTP 20 s, VD-09 bắt buộc API key cho `/api/*` trên LAN + tắt/bật web LAN, VD-06 OTA ký ECDSA-P256 + rollback + chống hạ cấp; kế thừa v1.3.3 — fw 2.3.3 SD-11, v1.3.2 — fw 2.3.2 SD-10, v1.3.1 — fw 2.3.1 SD-09, v1.3 — fw 2.3.0; xem "Thay đổi v1.4.0" ở §0)  
**Ngày tạo:** 2026-08-14  
**Sửa đổi:** 2026-12-13 — đối soát toàn bộ với code, xem `report/Doi_Soat_FSD_Code.md`; 2026-12-14 — v1.3 mô hình cảm biến (Đợt 3); 2026-12-17 — v1.3.1 SD-09; 2026-12-18 — v1.3.2 SD-10; 2026-12-19 — v1.3.3 SD-11; 2026-12-20 — v1.4.0 Đợt 2 (fw 2.4.0, VD-05/06/08/09/26/28); 2026-12-24 — v1.4.0 chỉnh cho khớp code: mã lỗi ACK, giờ của ACK/sự kiện, BE-10 (xác nhận sau khi ghi), BE-14; 2026-12-26 — v1.5.0 (fw 2.4.2)  
**Dự án:** Xây dựng đồng hồ thông minh tích hợp Edge IoT Gateway và hệ thống điều khiển tự động hóa  

---

## 0. Quy ước trạng thái (v1.1)

FSD v1.0 được viết trước code và không được kiểm chứng lại; bản đối soát 13/12/2026 tìm thấy 155 điểm lệch, trong đó 45 điểm là **yêu cầu tự nó có vấn đề**. Từ v1.1:

1. **Mỗi yêu cầu phải tự có lý do** (an toàn, bảo mật, đúng đắn, khả thi). "Tài liệu ghi vậy" không phải lý do.
2. **Mỗi yêu cầu Must/Should mang một nhãn trạng thái** đặt ngay dưới nó:

| Nhãn | Nghĩa |
|---|---|
| `[implemented]` | Code hiện tại đáp ứng; contract có test thật hoặc bước thủ công đã ghi |
| `[deviation]` | Yêu cầu đúng, code **chưa** đáp ứng → phải sửa code. Kèm mã đối soát và đợt sửa trong `report/Ke_Hoach_Dieu_Chinh.md` |
| `[deferred]` | Hướng phát triển, không thuộc phạm vi hiện tại. Không được kiểm thử, không được tuyên bố là có |
| `[hw-check]` | Phụ thuộc phần cứng thật; người vận hành xác minh |
| `[dropped]` | Yêu cầu của v1.0 bị bỏ, kèm lý do |

3. **Contract phải trỏ tới test có thật và chạy code thật.** Test viết trên bản sao logic không được tính. Chưa có test → ghi `test: missing`, không bao giờ ghi PASS.
4. **Quyết định thiết kế đã chốt** (13/12/2026), được dùng xuyên suốt tài liệu:

| Mã | Quyết định |
|---|---|
| Q1 | Bấm tay relay: người thắng tự động trong 30 phút (manual override). Giới hạn max-ON, fail-safe và lockout vẫn áp dụng cho lệnh tay |
| Q2 | SoftAP lần đầu: WPA2 với mật khẩu **riêng từng máy**, sinh ngẫu nhiên lưu NVS, hiện trên OLED. Không có mật khẩu chung, không có mạng mở |
| Q3 | SoftAP tắt khi STA kết nối ổn định; bật lại khi mất Wi-Fi hoặc nhấn nút |
| Q4 | Giữ SPIFFS; mỗi file cấu hình ghi 2 bản A/B có số thứ tự và CRC32 |
| Q5 | NTP đồng bộ lại mỗi 24 h |
| Q6 | Backend không tự sinh rule/lịch mặc định |
| Q7 | Mất cảm biến → máy hút ẩm (relay 3) TẮT |
| Q8 | Giữ BOOT 5 s = **reset xưởng** (WP-07). Đổi Wi-Fi không cần reset: một chân riêng **GPIO 7** mở SoftAP (WP-11) |
| Q9 | Relay **chưa lắp**: mọi việc phần cứng/kiểm thử trên tải của §4.10 **treo**, làm sau (Đợt R) |
| Q10 | Mô hình cảm biến (v1.3): chỉ cảm biến **đã đăng ký** mới điều khiển rule/relay. Đăng ký luôn là hành động chủ động của người dùng, ở ba nơi: web cloud, web local của gateway, CLI `ble reg` |
| Q11 | Danh sách "phát hiện" của backend chỉ ở RAM, TTL 10 phút, tối đa 32 mục mỗi gateway, không có bảng DB |
| Q12 | Ngưỡng mất cảm biến: 60 s cho từng cảm biến |

### Thay đổi v1.3 (2026-12-14) — Đợt 3, mô hình cảm biến

Nguồn: `report/Ke_Hoach_Dieu_Chinh.md` mục "Đợt 3". Mọi yêu cầu mới/đổi dưới đây mang nhãn `[deviation]` kèm "mục tiêu fw 2.3.0" cho tới khi code được viết, build, flash và kiểm; **không** có mục nào được ghi `[implemented]` chỉ vì đã có trong FSD.

| # | Thay đổi | Mục |
|---|---|---|
| 1 | Cảm biến không đo độ ẩm: `has_humidity=false`, không có giá trị thay thế (không còn 60 %) | BA-05, FR-BLE-01 |
| 2 | Rule có trường `metric` (`temperature` \| `humidity`) bắt buộc; rule cũ được suy ra `metric` **một lần** lúc nạp | RE-02, FR-RULE-03, FR-RULE-08, CS-01, §7.2 |
| 3 | Luồng discovery → register: topic mới `config/devices` (cloud → GW, retained) và `ble/discovered` (GW → cloud); đăng ký qua cloud, web local, CLI; ngữ nghĩa origin `local`/`cloud` | BA-01, BA-02, BA-11, BA-12, §4.6.4, §9.2, UC-02 |
| 4 | Danh sách discovered của backend: RAM, TTL 10 phút, tối đa 32 mục; endpoint `GET .../devices/discovered` | BE-09, BE-18, BE-19, §8.3 |
| 5 | Phát hiện mất cảm biến 60 s theo từng cảm biến, sự kiện `EVT_DEVICE_OFFLINE_ALERT` có nguồn phát; phản ứng của rule (RE-08) | BA-04, RE-08, FR-BLE-03, FR-RULE-05 |
| 6 | Bảng topic và ST-07 nhất quán với topic `config/devices` | §4.6.4, ST-07 |
| 7 | Không còn cảm biến cài cứng; danh sách chỉ từ storage | BA-10 |
| 8 | **Ngoài phạm vi v1.3, giữ `[deferred]` (Đợt R, relay chưa lắp):** chặn phía relay (RC-07, RC-08, RC-09, timeout sưởi theo cảm biến), chống rung/lockout trong `relay_controller.c`. RE-07 (lockout 300 s phía rule) là hành vi sẵn có và giữ nguyên | §4.10 |

### Thay đổi v1.3.1 (2026-12-17) — SD-09, lỗi I/O thẻ nhớ khi đang mount

Nguồn: yêu cầu SD-09 (mục tiêu fw 2.3.1). Mục mới duy nhất mang nhãn `[deviation]`; các mục của v1.3 ở trên giữ nguyên.

| # | Thay đổi | Mục |
|---|---|---|
| 1 | Thêm **SD-09**: errno thuộc nhóm lỗi thẻ (EIO, ENODEV, ...) khi thẻ đang mount → coi như chưa mount, bản ghi lỗi vào RAM fallback, một cảnh báo `SD FAULT` mỗi lần chuyển trạng thái, auto-remount 20 s, drain oldest-first dừng ở lỗi đầu tiên; logic nằm trong module thuần `sd_fallback` | §4.11.4 SD-09 |
| 2 | Thêm contract **FR-SD-03** (host: test C của `sd_fallback`; manual: rút thẻ khi AP tắt, cắm lại, bật AP) | §4.11.5 |
| 3 | Thêm trường hợp "thẻ còn cắm nhưng lỗi I/O" | §11.5, mục 4 |
| 4 | Không đổi backend, web app, OLED, API `sd_logger.h`, lệnh `sd mount` / `sd unmount` | — |


### Thay đổi v1.3.2 (2026-12-18) — SD-10, hàng đợi sync không dùng được khi thẻ đang mount

Nguồn: yêu cầu SD-10 (mục tiêu fw 2.3.2), phát sinh từ quan sát `sync_queue.bin` mở lỗi ENOENT khi thẻ vẫn được coi là mounted. Mục mới duy nhất mang nhãn `[deviation]`; nội dung v1.3 và v1.3.1 giữ nguyên, riêng một câu của SD-09 được cập nhật.

| # | Thay đổi | Mục |
|---|---|---|
| 1 | Thêm **SD-10**: mọi lỗi mở/ghi hàng đợi hoặc CSV khi thẻ đang mount, bất kể errno, đi đường fault của SD-09 (trừ ENOENT ở lần mở đầu tiên trước khi file được tạo); sau remount thành công mà hàng đợi vẫn lỗi thì đổi tên thành `<path>.<n>.bad` và tạo lại, log `SD QUEUE RECREATED` / `SD QUEUE RECREATE FAILED`; số đếm khi drain trung thực; logic quyết định nằm trong module thuần `sd_queue_guard` | §4.11.4 SD-10 |
| 2 | SD-09: câu "lỗi không thuộc nhóm thẻ không kích hoạt đường fault" thu hẹp còn ENOENT trước khi tạo file queue | §4.11.4 SD-09 |
| 3 | Mở rộng contract: thêm **FR-SD-04** (host: `test/host/test_sd_queue_guard.c`; manual: `testing/manual/sd-queue-recreate-onboard-check.md` và quy trình GOAL-023 trên fw 2.3.2) | §4.11.5 |
| 4 | Thêm trường hợp "file hàng đợi không dùng được khi thẻ đang mount" | §11.5, mục 5 |
| 5 | Ngoài phạm vi: bản ghi đã mất không được khôi phục; file `.bad` không được nhập lại vào hàng đợi; RAM fallback giữ 50 bản | — |

---

### Thay đổi v1.3.3 (2026-12-19) — SD-11, hàng đợi sync cấp phát trước đủ cỡ

Nguồn: yêu cầu SD-11 (mục tiêu fw 2.3.3). Ngày 2026-12-19, rút thẻ trong lúc chạy làm hỏng bảng FAT của thẻ. Tệp hàng đợi cố định cỡ không phát sinh cấp phát cluster trong vận hành bình thường, và `fsync` CSV thưa hơn làm giảm số lần ghi bảng FAT. FAT32 không có nhật ký (journal) nên thay đổi này **giảm rủi ro chứ không loại bỏ rủi ro**: rút thẻ hoặc mất điện giữa lúc ghi vẫn có thể làm hỏng hệ tệp. Mục mới duy nhất mang nhãn `[deviation]` là SD-11; SD-03 và SD-06 được sửa; nội dung v1.3, v1.3.1 và v1.3.2 giữ nguyên.

| # | Thay đổi | Mục |
|---|---|---|
| 1 | Thêm **SD-11**: `sync_queue.bin` luôn đủ cỡ 8 600 024 byte, cấp phát trước ở mọi đường tạo; cấp phát có giới hạn và có log (`SD QUEUE PREALLOC` bắt đầu/xong kèm ms, `SD QUEUE PREALLOC FAILED` một lần mỗi lần mount); file nhỏ hơn được nới tại chỗ, giữ bản ghi chờ gửi; `sd queue` in `File Size` và chỉ liệt kê bản ghi chờ gửi | §4.11.4 SD-11 |
| 2 | **SD-03 sửa:** hàng đợi rỗng giữ nguyên cỡ đã cấp phát, header đánh dấu rỗng (`read_offset == write_offset`); không còn truncate về 24 byte | §4.11.4 SD-03 |
| 3 | **SD-02:** nêu cấp phát trước đủ 8 600 024 byte (24 + 50 000 × 172) | §4.11.4 SD-02 |
| 4 | **SD-06 sửa:** CSV telemetry `fsync` mỗi 10 dòng hoặc 5 s (không còn mỗi dòng); queue vẫn `fsync` mỗi bản ghi; mất tới 5 s CSV khi mất điện được chấp nhận | §4.11.4 SD-06 |
| 5 | Cập nhật FR-SD-02 (drain hết thì kích thước file không đổi), thêm FR-SD-05 cho SD-11; FR-SD-03, FR-SD-04, SD-09 và SD-10 nhất quán: nhánh `PREALLOC FAILED` do errno nhóm thẻ đi đường SD-09 | §4.11.5 |
| 6 | Ngoài phạm vi: không sửa chữa FAT đã hỏng; không loại bỏ rủi ro hỏng FAT khi mất điện; file queue hiện có không bị xoá khi nới cỡ | — |


### Thay đổi v1.4.0 (2026-12-20) — Đợt 2, fw 2.4.0 (VD-05, VD-06, VD-08, VD-09, VD-26, VD-28)

Nguồn: mã nguồn Đợt 2 hiện hành (`PROJECT_VER "2.4.0"`). Mọi hạng mục dưới đây đã có code tương ứng trong working tree và giữ trạng thái chờ nghiệm thu phần cứng/E2E trên board.

| # | Hạng mục | Thay đổi chính | Mục |
|---|---|---|---|
| 1 | **VD-08 + VD-28** | Live telemetry (`uplink.c`) luôn có `"v":1` và chỉ gắn `"ts"` (UTC epoch) khi `rtc_is_valid()`; backend (`broker.js`) ưu tiên `ts` (`data.ts ?? data.timestamp`), kiểm tra qua `parseTimestamp`/`checkTimestamp` rồi mới dùng làm `recordedAt` | §4.6.2, §4.6.7 FR-MQTT-07, §9.2 |
| 2 | **VD-26** | Khử trùng lệnh MQTT qua ring buffer 16 phần tử (`mqtt_cmd_guard.{c,h}`): trả lại ACK cũ nếu `ack_ready`, bỏ qua âm thầm nếu đang `IN_FLIGHT` < 5 s, từ chối retained/invalid (`error_code=2`); TTL an toàn khi chưa có giờ tin cậy (neo tương đối theo `issued_at` lệnh đầu + `mono_now_ms/1000`, `max_future_s=300`) | §4.6.2 MA-04, §4.6.7 FR-MQTT-03/FR-MQTT-08, §9.2 |
| 3 | **VD-05** | Bật `CONFIG_MBEDTLS_HAVE_TIME_DATE=y`; khi chưa có giờ tin cậy, hoãn `esp_mqtt_client_start()` tối đa 20 s chờ NTP rồi fallback vẫn nối MQTTS nhưng chặn cert có `valid_to` trước ngày build (`2026-12-19`); thêm `time invalidate` CLI để kiểm thử | §4.6.2 MA-01, §4.6.7 FR-MQTT-09, §12.4.1 |
| 4 | **VD-09** | Bắt buộc header `X-API-Key` cho mọi `/api/*` trên LAN (ngoại trừ SoftAP khi provisioning); lưu key trong `localStorage.k` của Dashboard LAN; thêm `POST /api/system/web_lan` (`{"enabled":true\|false}`) và CLI `config set weblan <on\|off>` (NVS `web_lan_en`) | §4.12.3, §4.12.4, §4.12.5 FR-CFG-03, §12.4.1 FR-SEC-02 |
| 5 | **VD-06** | OTA ký số **ECDSA-P256 SHA-256** với trailer cố định **128 byte `SOTA`** (`ota_verify.{c,h}`, `scripts/ota/sign_firmware.py`), chống hạ cấp bằng `ota_semver_compare()` (`409 Conflict`), bật `CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE=y`, `supervisor_task` gọi `esp_ota_mark_app_valid_cancel_rollback()` sau 120 s ổn định với đủ 7/7 task sống và không ở Safe Mode | §4.12.4, §4.13.0 SUP-07, §12.4.1 FR-SEC-05 |

---

### Thay đổi v1.5.0 (2026-12-26) — fw 2.4.2: số đo vô lý, cảm biến lỗi, rule mâu thuẫn

Nguồn: quyết định của người dùng và baseline v012 (GOAL-074…GOAL-083). Nhãn `[implemented]` ở các mục dưới đây chỉ được kiểm bằng host test (`make -C test/host`), Jest (`website/backend`) và đọc code; **chưa** có kết quả nghiệm thu trên board (thủ tục: `testing/manual/fw242-onboard-check.md`).

| # | Hạng mục | Thay đổi chính | Mục |
|---|---|---|---|
| 1 | Giới hạn đầu vào | Số đo BLE ngoài −40..85 °C hoặc 0..100 %RH (hay không hữu hạn) bị bỏ cả gói trước khi đánh giá rule | §4.5 BA-13, §4.7 RE-04, §4.10 RC-08 |
| 2 | Cảm biến FAULTY | 60 s chỉ toàn số đo vô lý → FAULTY; 60 s số đo hợp lệ liên tục → dùng lại | §4.5 BA-14 |
| 3 | Nhãn OLED | Giữ số đo hợp lệ cuối, thêm nhãn phân biệt mất tín hiệu và lỗi | §4.9 DI-08 |
| 4 | Rule mâu thuẫn | Backend trả `409 RULE_CONFLICT`; gateway từ chối ở web LAN và CLI | §4.7 RE-12, §5 BE-21, §8.5, §8.9 |
| 5 | Rule lệnh OFF | Không gửi lệnh nào khi điều kiện kết thúc | §4.7 RE-03 |
| 6 | Cảm biến hay rớt | Sự kiện `sensor_unstable` và một cảnh báo trên web | §4.5 BA-15, §4.6.4, §9.2, §5 BE-22 |

Giới hạn đã biết:

- Do cách xét chồng vùng (RE-12, BE-21), với mỗi bộ (cảm biến, đại lượng, relay) chỉ bật được tối đa **một rule "trên" và một rule "dưới"**.
- Khởi động lại gateway xoá trạng thái FAULTY và lịch sử rớt (chỉ nằm trong RAM).
- Backend chỉ xếp hàng việc tạo/sửa rule của một gateway trong phạm vi một tiến trình; nếu chạy nhiều instance, hai yêu cầu tạo rule cùng lúc vẫn có thể cùng được chấp nhận.
- Rule mâu thuẫn đã có sẵn, hoặc do cloud đẩy xuống gateway, không bị chặn.

---

## Mục lục

- [1. Giới thiệu](#1-giới-thiệu)
- [2. Phạm vi hệ thống](#2-phạm-vi-hệ-thống)
  - [2.1 Các thành phần](#21-các-thành-phần)
  - [2.2 Sơ đồ kết nối mạng không dây (Wi-Fi + BLE)](#22-sơ-đồ-kết-nối-mạng-không-dây-smart-home-wi-fi--ble--cấp-nguồn)
  - [2.3 Bảng phân bổ chân GPIO ESP32-S3](#23-bảng-phân-bổ-chân-gpio-esp32-s3-chống-xung-đột-phần-cứng)
  - [2.4 Phân loại tính năng (MoSCoW)](#24-phân-loại-tính-năng-moscow)
- [3. Kiến trúc tổng thể](#3-kiến-trúc-tổng-thể)
  - [3.1 Kiến trúc firmware Gateway (Phân chia Task & Core FreeRTOS)](#31-kiến-trúc-firmware-gateway-phân-chia-task--core-freertos)
  - [3.2 Sơ đồ luồng dữ liệu tổng thể](#32-sơ-đồ-luồng-dữ-liệu-tổng-thể-store-and-forward-data-flow)
- [4. Đặc tả chức năng — Firmware Gateway](#4-đặc-tả-chức-năng--firmware-gateway)
  - [4.1 Module: Event Bus (`event_bus.h/.c`)](#41-module-event-bus-event_bushc)
  - [4.2 Module: RTC (`rtc.h/.c`)](#42-module-rtc-rtchc)
  - [4.3 Module: Storage & Flash SPIFFS (`storage.h/.c`)](#43-module-storage-storagehc)
  - [4.4 Module: Wi-Fi Provisioning (`wifi_provisioning.h/.c`)](#44-module-wi-fi-provisioning-wifi_provisioninghc)
  - [4.5 Module: BLE Telemetry Adapter (`ble_adapter.h/.c`)](#45-module-ble-telemetry-adapter-ble_adapterhc)
  - [4.6 Module: MQTT Adapter (`mqtt_adapter.h/.c`)](#46-module-mqtt-adapter-mqtt_adapterhc)
  - [4.7 Module: Rule Engine (`rule_engine.h/.c`)](#47-module-rule-engine-rule_enginehc)
  - [4.8 Module: Scheduler (`scheduler.h/.c`)](#48-module-scheduler-schedulerhc)
  - [4.9 Module: Display (`display.h/.c`)](#49-module-display-displayhc)
  - [4.10 Module: Bộ Điều Khiển Relay & Cơ Cấu Chấp Hành (`relay_controller.h/.c`)](#410-module-bộ-điều-khiển-relay--cơ-cấu-chấp-hành-relay_controllerhc)
  - [4.11 Module: SD Card Storage & Store-and-Forward Queue (`sd_logger.h/.c`)](#411-module-sd-card-storage--store-and-forward-queue-sd_loggerhc)
  - [4.12 Module: Config Manager & Cấu hình tại chỗ (`config_manager.h/.c`)](#412-module-config-manager--cấu-hình-tại-chỗ-config_managerhc)
  - [4.13 Module: Task Supervisor & Watchdog (`supervisor.h/.c`)](#413-module-task-supervisor--watchdog-supervisorhc)
  - [4.14 Boot Sequence tổng thể](#414-boot-sequence-tổng-thể-hoàn-chỉnh--chuẩn-hóa)
- [5. Đặc tả chức năng — Backend](#5-đặc-tả-chức-năng--backend)
- [6. Đặc tả chức năng — Web App](#6-đặc-tả-chức-năng--web-app)
- [7. Mô hình dữ liệu](#7-mô-hình-dữ-liệu)
- [8. Đặc tả API Backend](#8-đặc-tả-api-backend)
- [9. Đặc tả giao thức MQTT](#9-đặc-tả-giao-thức-mqtt)
- [10. Use Cases](#10-use-cases)
- [11. Xử lý lỗi & Failure Modes](#11-xử-lý-lỗi--failure-modes)
- [12. Yêu cầu phi chức năng](#12-yêu-cầu-phi-chức-năng)
- [13. Ràng buộc & Giả định](#13-ràng-buộc--giả-định)
- [14. Tiêu chí nghiệm thu](#14-tiêu-chí-nghiệm-thu)
- [15. Phụ lục](#15-phụ-lục)

---

## 1. Giới thiệu

### 1.1 Mục đích tài liệu

Tài liệu này đặc tả đầy đủ các chức năng của hệ thống Smart Clock Gateway, bao gồm firmware ESP32, Backend server, và Web App. Tài liệu phục vụ làm cơ sở để implement, kiểm thử, và đánh giá hệ thống.

### 1.2 Đối tượng đọc

- Nhóm phát triển firmware (ESP-IDF/C)
- Nhóm phát triển Backend/Web App
- Giáo viên hướng dẫn / Hội đồng bảo vệ đồ án

### 1.3 Ý tưởng cốt lõi

Smart Clock không phải là một IoT device đơn lẻ, mà là một **Gateway + Automation Controller** đóng vai trò:

- Kết nối và quản lý nhiều thiết bị IoT qua nhiều giao thức (BLE, MQTT)
- Lưu trữ và thực thi automation/schedule **tại local** (edge computing)
- Chỉ đồng bộ với Cloud khi có Internet — **offline-first**
- Hiển thị thông tin như một đồng hồ thông minh

### 1.4 Thuật ngữ

| Thuật ngữ | Định nghĩa |
|---|---|
| Gateway | Thiết bị Smart Clock, đóng vai trò trung tâm điều khiển |
| Edge Computing | Xử lý logic tại thiết bị cục bộ, không qua cloud |
| Offline-first | Hệ thống hoạt động đầy đủ khi mất mạng, đồng bộ khi có mạng |
| Protocol Adapter | Module chuyển đổi giao thức (BLE ↔ Event Bus, MQTT ↔ Event Bus) |
| Rule Engine | Bộ đánh giá "IF condition THEN action" chạy tại local |
| Safe-default | Giữ trạng thái an toàn cuối cùng khi dữ liệu sensor lỗi |
| Source of Truth | Nguồn dữ liệu chính thức — Backend cho config, Gateway cho event log |
| Telemetry | Dữ liệu đo đạc từ sensor (nhiệt độ, độ ẩm, trạng thái on/off...) |
| LWT | Last Will and Testament — message MQTT tự gửi khi mất kết nối |
| Captive Portal | Trang web tự động mở khi kết nối vào Wi-Fi AP, dùng để cấu hình |

---

## 2. Phạm vi hệ thống

### 2.1 Các thành phần

```
┌────────────────────────────────────────────────────────────────────────────────────────┐
│                                   HỆ THỐNG TỔNG THỂ                                    │
│                                                                                        │
│  ┌──────────────┐          REST API (polling)         ┌─────────────────────────────────┐  │
│  │   Web App    │◄───────────────────────────────►│             Backend             │  │
│  │ (React/Vite) │                                 │        (Node.js/Express)        │  │
│  └──────────────┘                                 └────────────────┬────────────────┘  │
│                                                                    │                   │
│                                                      Wi-Fi / MQTTS │ Uplink & Commands │
│                                                        (TLS 8883)  ▼                   │
│                                                   ┌─────────────────────────────────┐  │
│                                                   │    Smart Clock Edge Gateway     │  │
│                                                   │        (ESP32-S3 Firmware)      │  │
│                                                   └────┬───────────┬───────────┬────┘  │
│                                                        │           │           │       │
│                                                        ▼           ▼           ▼       │
│                                                      BLE         Local       Cloud     │
│                                                    Sensors      Relays       MQTT      │
│                                                  (0x181A/BT)   (Ch 1-4)    Actuators   │
│                                                                                        │
│  Lưu trữ & Giám sát tại chỗ:                                                           │
│  - Bộ nhớ Flash / SD: Telemetry CSV log, Event log, RTC Memory Crash Dump, Sync Queue  │
│  - Flash NVS: Wi-Fi credentials, Broker URI, Gateway ID, Timezone (POSIX ICT-7)        │
│  - Task Supervisor: Heartbeat phần mềm (0x7F) 7 task, hang 15s; TWDT cho supervisor   │
│  - Cấu hình tại chỗ: Web Dashboard (Port 80) + Serial CLI (USB Serial/JTAG)            │
│  - Broker MQTT: EMQX Cloud, MQTTS 8883, TLS xác thực server + user/password dùng chung │
└────────────────────────────────────────────────────────────────────────────────────────┘
```

### 2.2 Sơ đồ kết nối mạng không dây Smart Home (Wi-Fi + BLE) & Cấp nguồn

> **Nền tảng vi điều khiển**: Espressif **ESP32-S3** (Dual-Core Xtensa LX7 @ 160MHz, 16MB SPI Flash; PSRAM không dùng).
> **Kiến trúc Vô tuyến (Radio)**: ESP32-S3 sử dụng **chính xác 1 khối Radio RF 2.4 GHz chung** cho cả Wi-Fi 802.11 b/g/n và Bluetooth 5.0 LE. Hoạt động song song được điều phối thông qua cơ chế phân chia thời gian **Software Coexistence** (`CONFIG_SW_COEXIST_ENABLE=y`).

```
                      ┌───────────────────────────────────────────────────────────────┐
                      │ Nguồn điện gia đình: Adapter USB 5V DC @ 2A (Type-C/MicroUSB) │
                      └───────────────────────────────┬───────────────────────────────┘
                                                      │ 5V DC
                                                      ▼
                                       ┌─────────────────────────────┐
                                       │  ESP32 Smart Clock Gateway  │
                                       │ ┌─────────────────────────┐ │
                                       │ │ ESP32-S3 (Wi-Fi + BLE)  │ │
                                       │ ├─────────────────────────┤ │
                                       │ │ SD Card Socket (SPI)    │ │
                                       │ │ OLED SSD1327 (I2C)      │ │
                                       │ │ RTC DS3231 (I2C)        │ │
                                       │ │ Buzzer + Nút bấm        │ │
                                       │ └─────────────────────────┘ │
                                       └──────────────┬──────────────┘
                                                      │
                       ┌──────────────────────────────┴──────────────────────────────┐
                       │ Không dây (Wireless RF 2.4 GHz - Ăng-ten tích hợp)          │
                       ▼                                                             ▼
        ┌─────────────────────────────┐                               ┌─────────────────────────────┐
        │       Kênh Wi-Fi 2.4 GHz    │                               │     Kênh Bluetooth BLE      │
        └──────────────┬──────────────┘                               └──────────────┬──────────────┘
                       │                                                             │
          ┌─────────────┴─────────────┐                                               │
          ▼                           ▼                                               ▼
┌──────────────────┐       ┌──────────────────┐                             ┌──────────────────┐
│ Wi-Fi Router LAN │       │ Thiết bị Wi-Fi   │                             │ Cảm biến BLE T&H │
│ - SoftAP Portal  │       │ - Smart Socket   │                             │ - Đọc Telemetry  │
│ - Web Dashboard  │       │ - Tasmota / Tuya*│                             │ - Beacon / Adv   │
│ - MQTT Broker    │       │   qua MQTT       │                             │   (Passive Scan) │
└──────────────────┘       └──────────────────┘                             └──────────────────┘
```

#### Quy tắc mạng không dây:
- **Tập trung 100% không dây & Relay Onboard:** Liên kết giữa Gateway với các cảm biến môi trường qua **Bluetooth Low Energy (BLE)** ở chế độ **Passive Observer** (thu nhận beacon quảng bá, không kết nối GATT, không hỗ trợ BLE Actuator / GATT write). Thiết bị chấp hành ngoại vi được điều khiển qua sóng **Wi-Fi** (giao thức MQTT), trong khi các tải công suất cao chính (Quạt, Sưởi, Hút ẩm, Phụ trợ) được điều khiển trực tiếp qua **4 kênh Relay Onboard (GPIO 15..18)** của Gateway.
- **Không dùng RS485:** Chuẩn truyền thông dây đồng RS485 được lược bỏ để tối ưu chi phí linh kiện, đơn giản hóa mạch và tiết kiệm chân GPIO.
- **Sóng Zigbee (IEEE 802.15.4):** Được bảo lưu trong định hướng mở rộng tương lai (Could Have); giai đoạn hiện tại ưu tiên tối đa cho 2 sóng có sẵn trên chip là **Wi-Fi và BLE**.

> \* Điều khiển thiết bị Wi-Fi (Tasmota/Tuya) qua MQTT: `[deferred]` — gateway hiện chỉ điều khiển 4 relay onboard.

### 2.3 Bảng phân bổ chân GPIO ESP32-S3 (Chống xung đột phần cứng)

| Chân GPIO | Chức năng gán | Giao tiếp / Module | Ghi chú thiết kế phần cứng ESP32-S3 |
|---|---|---|---|
| **USB D−/D+ (GPIO 19/20)** | `USB_SERIAL_JTAG` | Console | Console và CLI qua USB native (`/dev/ttyACM0`), `CONFIG_ESP_CONSOLE_USB_SERIAL_JTAG=y` |
| **GPIO 8** | `I2C_SDA` | I2C0 Bus chung | Chia sẻ cho OLED SSD1327 (`0x3C`) & RTC DS3231 (`0x68`), pull-up 4.7kΩ |
| **GPIO 9** | `I2C_SCL` | I2C0 Bus chung | Clock I2C 400kHz |
| **GPIO 10** | `SPI_CS` | MicroSD Card (SPI) | Chip Select thẻ nhớ SD (tích cực mức LOW) trên `SPI2_HOST` |
| **GPIO 11** | `SPI_MOSI` | MicroSD Card (SPI) | Master Out Slave In trên bus `SPI2_HOST` |
| **GPIO 12** | `SPI_CLK` | MicroSD Card (SPI) | Clock SPI thẻ nhớ MicroSD (20MHz) |
| **GPIO 13** | `SPI_MISO` | MicroSD Card (SPI) | Master In Slave Out thẻ nhớ MicroSD |
| **GPIO 5** | `BUZZER` | Còi active | Mức số, **active-LOW** (commit `4528855`) |
| **GPIO 48/38/21** | `RGB_LED` | LED WS2812 trên board | Chỉ bị **tắt** lúc boot (`board_led.c`). LED trạng thái Wi-Fi/MQTT: `[deferred]` |
| **GPIO 0** | `BTN_BOOT` | Nút bấm 1 (BOOT) | Khi chuông reo: Nhấn nhanh = **SNOOZE (+9 phút)**. Khi bình thường: Giữ ≥5s = **reset xưởng** (§4.4 WP-07) |
| **GPIO 7** | `BTN_SOFTAP` | Nút mở SoftAP *(mới, Q8)* | Active-LOW, pull-up nội. Giữ ≥ 3 s = mở SoftAP 10 phút để đổi Wi-Fi (§4.4 WP-11). `[deviation]`, `[hw-check]` |
| **GPIO 4** | `BTN_SCREEN_NEXT` | Nút 2 — **module chạm điện dung TTP223** (3 chân GND/VCC/SIG, nguồn 3.3 V, pad A/B để hở) | Active-HIGH: SIG = HIGH khi chạm; firmware dùng pull-down nội + ngắt cạnh lên + đọc lại sau 25 ms. Khi chuông reo: Chạm nhanh = **TẮT CHUÔNG NGAY (<500ms)**. Khi bình thường: Chuyển trang màn hình OLED. Lý do: TTP223 tự khử dội và có ngõ ra đẩy-kéo, nên không cần mạch RC. `[hw-check]`: chuyển trang đã kiểm trên board 2026-12-15 (33 lần chạm → 33 sự kiện, khoảng cách nhỏ nhất 376 ms, không bỏ trang, không kích hoạt nhầm khi để yên). Chạm để tắt chuông: đã kiểm 2026-12-15 (`schedule test` → chạm → log `Alarm stopped` sau 204 ms; cộng ~60 ms TTP223 + 25 ms đọc lại ≈ 289 ms ≤ 500 ms; không dùng `alarm dismiss` dự phòng). |
| **GPIO 15** | `RELAY_1` | Relay Quạt (Fan) | Kênh Quạt làm mát (Active HIGH, pull-down nội, chạy tối đa 4h) |
| **GPIO 16** | `RELAY_2` | Relay Sưởi (Heater) | Kênh Máy sưởi nhiệt (Active HIGH, pull-down nội, Fail-safe TẮT khi mất sensor, max 30m) |
| **GPIO 17** | `RELAY_3` | Relay Hút ẩm (Dehum) | Kênh Máy hút ẩm không khí (Active HIGH, pull-down nội, chạy tối đa 60 phút) |
| **GPIO 18** | `RELAY_4` | Relay Tải phụ (Aux) | Kênh Đèn / Thiết bị phụ trợ (Active HIGH, pull-down nội) |
| **SiP Package** | `Flash` | SPI nội bộ | 16MB Flash; PSRAM (nếu module có) không được bật — `[hw-check]` |

> **Quy chuẩn phần cứng & Cơ chế an toàn bắt buộc:**
> - **Pull-down & mức tích cực:** firmware bật pull-down nội (~45 kΩ) trên GPIO 15–18. Board hiện tại **không có** trở kéo xuống 10 kΩ ngoài như v1.0 ghi (cần xác nhận khi kiểm tra phần cứng). An toàn khi chip reset phụ thuộc vào việc module relay là active-HIGH — `[hw-check]` RC-13, FR-RELAY-02.
> - **Tuyệt đối không dùng GPIO 22, 23, 24, 25:** Các chân này **không tồn tại** trên package chip ESP32-S3.
> - **Màn hình OLED:** Sử dụng giao tiếp I2C0 (chân GPIO 8/9, địa chỉ `0x3C`). Không dùng bus SPI cho màn hình, giải phóng hoàn toàn bus `SPI2_HOST` cho khe cắm thẻ nhớ MicroSD.

### 2.4 Phân loại tính năng (MoSCoW)

#### Must Have (bắt buộc)

| ID | Tính năng | Thành phần |
|---|---|---|
| M01 | Hiển thị giờ, ngày, nhiệt độ trên OLED | Gateway |
| M02 | Kết nối BLE sensor, đọc telemetry | Gateway |
| M03 | Điều khiển cơ cấu chấp hành Relay nội bộ (Quạt/Sưởi/Hút ẩm/Đèn) | Gateway |
| M04 | Rule Engine: IF condition THEN action | Gateway |
| M05 | Local Scheduler: chạy automation/alarm theo giờ | Gateway |
| M06 | Offline-first: hoạt động khi mất mạng | Gateway |
| M07 | RTC giữ giờ khi mất điện | Gateway |
| M08 | Cloud Sync: đồng bộ config + event log | Gateway + Backend |
| M09 | Wi-Fi Provisioning: SoftAP WPA2 mật khẩu riêng từng máy (Q2), tắt khi STA ổn định (Q3) | Gateway |
| M10 | REST API quản lý device, schedule, rule | Backend |
| M11 | Web App: CRUD device, schedule, xem trạng thái | Web App |
| M12 | Personal schedule/alarm: CRUD trên Web, kêu chuông tại Gateway | Gateway + Web App |
| M13 | Nút tắt/snooze báo thức tại đồng hồ | Gateway |
| **M14** | **BLE Environmental Sensing & Telemetry Ingestion (BTHome / 0x181A)** | **Gateway** |
| **M15** | **SD Card Logger: Lưu dữ liệu cục bộ, Store-and-Forward Sync Queue, crash log** | **Gateway** |
| **M16** | **Config Manager: Lưu cấu hình node/topic; hỗ trợ cấu hình tại chỗ qua SD/CLI** | **Gateway** |
| **M17** | **Task Supervisor: heartbeat phần mềm 7 task + TWDT cho chính supervisor** | **Gateway** |

#### Should Have (nên có)

| ID | Tính năng | Thành phần |
|---|---|---|
| S01 | MQTT over TLS | Gateway |
| S02 | Authentication (JWT/API Key) | Backend + Web App |
| S03 | OTA firmware qua web local (cloud OTA: `[deferred]`) + rollback | Gateway |
| S04 | BLE discovery: cảm biến lạ hiện trên web cloud và web local để người dùng thêm (topic `ble/discovered`, §4.5 BA-02/BA-11; Mijia/Tuya: `[deferred]`) | Gateway + Backend |
| S05 | Event logging + xem lịch sử trên Web | Backend + Web App |
| S06 | Luân phiên nhiều màn hình OLED | Gateway |
| **S07** | **Đăng ký cảm biến BLE qua CLI, web local & web cloud — là hành động chủ động của người dùng, lưu bền (BA-01, BA-11, BA-12)** | **Gateway** |
| **S08 → Must** | **Phát hiện mất cảm biến theo từng cảm biến + cảnh báo OLED/buzzer (điều kiện an toàn máy sưởi, BA-04)** | **Gateway** |

#### Could Have (có thể có)

| ID | Tính năng | Thành phần |
|---|---|---|
| C01 | Matter / Google Home | Gateway |
| C02 | Zigbee protocol (Định hướng mở rộng tương lai qua module Co-processor) | Gateway |
| C03 | Multi-gateway | Backend |
| C04 | Voice control | Gateway |
| C05 | AI/ML tại Edge | Gateway |
| C06 | NVS Encryption (Wi-Fi password) | Gateway |

---

## 3. Kiến trúc tổng thể

### 3.1 Kiến trúc firmware Gateway (Phân chia Task & Core FreeRTOS)

```
┌─────────────────────────────────────── ESP32-S3 ──────────────────────────────────────┐
│                                                                                       │
│   Core 0 (Real-Time, Wireless BLE, Actuators & Giám sát hệ thống)                     │
│   ┌─────────────────────────────────────────────────────────────────────────┐         │
│   │  supervisor_task       (Priority 7) - Heartbeat 15s; TWDT 30s (SUP-03)  │        │
│   │  event_bus dispatcher  (Priority 6) - Điều phối Queue sự kiện trung tâm │         │
│   │  ble_scan_task         (Priority 5) - Quét thụ động BLE Sensor (0x181A) │         │
│   │  scheduler_task        (Priority 4) - Báo thức & Lịch tự động (RTC)     │         │
│   │  display_task          (Priority 3) - Cập nhật màn hình OLED SSD1327    │         │
│   │  relay_controller      (Điều khiển 4 Relay GPIO 15..18, Interlock, Timer)│        │
│   │  rule_engine           (Đánh giá Hysteresis, chạy trong ngữ cảnh Event) │         │
│   └─────────────────────────────────────────────────────────────────────────┘         │
│                                                                                       │
│   Core 1 (I/O Mạng Wi-Fi, Lưu trữ SD Card & Cấu hình tại chỗ)                        │
│   ┌─────────────────────────────────────────────────────────────────────────┐         │
│   │  uplink_task           (Priority 3) - Quản lý Wi-Fi, MQTT, Backfill & LWT│        │
│   │  sd_log_task           (Priority 4) - Ghi FATFS: Log, Telemetry, Queue  │         │
│   │  serial_cli_task       (Priority 2) - CLI qua USB Serial/JTAG           │         │
│   │  httpd (esp_http_server, prio mặc định 5) - Portal & Dashboard  │         │
│   └─────────────────────────────────────────────────────────────────────────┘         │
│                                                                                       │
│   ┌─────────────────────────────────────────────────────────────────────────┐         │
│   │                    HỆ THỐNG QUEUE ĐỆM & EVENT BUS                       │         │
│   │  - Event Bus Queue: 64 slots (phân phối sự kiện toàn hệ thống)          │         │
│   │  - Storage Queue: 4 slots (ST-06, [deviation] — chưa có)               │         │
│   │  - SD Logger Queue: 16 slots                                            │         │
│   │  - MQTT outbox: của esp-mqtt (enqueue, MA-02)                           │         │
│   └─────────────────────────────────────────────────────────────────────────┘         │
│                                                                                       │
│   Phần cứng kết nối ESP32-S3:                                                         │
│   - I2C0 (GPIO 8, 9): Màn hình OLED SSD1327 (0x3C) + RTC ngoại vi DS3231 (0x68)     │
│   - SPI2 (GPIO 11, 12, 13, 10): MicroSD Card Socket (SPI Mode, CS = GPIO 10, FATFS)  │
│   - USB Serial/JTAG: console & CLI                                                   │
│   - GPIO 5: Buzzer active, active-LOW                                                │
│   - GPIO 48/38/21: LED RGB on-board (chỉ tắt lúc boot)                               │
│   - GPIO 0: Nút bấm 1 (BOOT) - Nhấn: Snooze (+9m); Giữ ≥5s: reset xưởng (WP-07)       │
│   - GPIO 7: Nút mở SoftAP - Giữ ≥3s: SoftAP 10 phút (WP-11)                           │
│   - GPIO 4: Nút bấm 2 - Nhấn: TẮT CHUÔNG (<500ms) / Chuyển trang OLED                │
│   - GPIO 15, 16, 17, 18: 4 Kênh Relay (Fan, Heater, Dehumidifier, Aux)               │
│   - Không dây: Wi-Fi 2.4 GHz + BLE 5.0 chia sẻ chung vô tuyến qua Software Coexistence│
└───────────────────────────────────────────────────────────────────────────────────────┘
```

> **Ghi chú phân tách Task & Quản lý I/O:**
> - `ble_scan_task` chạy trên Core 0 với priority cao (5) để đảm bảo chu kỳ quét passive beacon và nhận diện cảm biến nhiệt ẩm môi trường ổn định. Task này **hoàn toàn độc lập** với Wi-Fi/Internet; dù mạng mất, BLE vẫn đọc cảm biến và cấp dữ liệu cho Rule Engine đều đặn.
> - Thao tác ghi thẻ nhớ SD (`sd_log_task`) được cô lập sang Core 1. Do tốc độ ghi thẻ SD có thể trễ đột ngột tới 100–300ms khi controller của thẻ bận làm Garbage Collection hoặc flush block, việc tách riêng task kèm `sd_log_queue` giúp các task real-time (BLE, Display, Rule Engine) không bao giờ bị nghẽn (non-blocking).

### 3.2 Sơ đồ luồng dữ liệu tổng thể (Store-and-Forward Data Flow)

```
                    event_bus.h
               (shared structs + API)
                        │
           ┌────────────┼────────────────────────┐
           ▼            ▼                        ▼
        main.c ──► Tất cả module             Shared payload:
                   đều depend vào              - ble_telemetry_t
                   event_bus.h                 - mqtt_telemetry_t
                                               - rule_action_request_t
                                               - config_updated_t

Luồng dữ liệu chính:

  (v1.1: nhánh Wi-Fi MQTT device và EVT_MQTT_MESSAGE_RECEIVED là [deferred]; crash log ra SD: SD-05 [implemented] từ fw 2.2.0.)
  Luồng 1 — Telemetry không dây (BLE & Wi-Fi MQTT) → Rule Engine, OLED, SD & Cloud:
  BLE Sensor ──► ble_adapter ─[EVT_BLE_DEVICE_DATA]──────┬──► rule_engine (đánh giá IF-THEN)
  Wi-Fi Device ─► mqtt_adapter [EVT_MQTT_MESSAGE_RECV]───┼──► display (hiển thị thông số OLED)
                                                         ├──► sd_log_task (ghi CSV thẻ nhớ)
                                                         └──► uplink_task (MQTT publish lên Cloud)
                                                                    │
                                                          (Nếu mất mạng / offline)
                                                                    ▼
                                                          sd_log_task (đẩy vào FIFO queue SD)

  Luồng 2 — Điều khiển từ xa (Downlink Command) & Local Rule Action:
  Server ──(MQTT Topic: gateway/{id}/device/{did}/command)──► uplink_task
                                         │
                          [EVT_DEVICE_COMMAND_REQUEST]
                                         │
        ┌────────────────────────────────┼────────────────────────────────┐
        ▼                                ▼                                ▼
   local_relays                     mqtt_adapter                        display
 (Relay 1-4 GPIO)               (forward Wi-Fi devices)             (cập nhật status)
        │                                │                                │
  Bật/tắt cuộn hút               MQTT Publish                      Hiển thị màn hình
        │                                │
        └──────────────┬─────────────────┘
                       ▼
             [EVT_COMMAND_RESPONSE] ──► uplink_task (phản hồi ACK về topic gateway/{gateway_id}/device/{device_id}/command_ack)
                                    ──► sd_log_task (ghi audit log)

  Luồng 3 — Khôi phục kết nối & Đồng bộ bù (Backfill):
  Internet khôi phục ──► uplink_task kết nối MQTT thành công
                               │
                [Bắt đầu tiến trình gửi bù]
                               │
                               ▼
  uplink_task ◄── Đọc từng batch (20 records) ─── sd_log_task (đọc từ /data/sync_queue.bin)
       │
  Gộp 20 bản ghi/batch gửi qua MQTT QoS 1 (giãn cách ≥ 100ms, duy trì 20–50 records/s), Backend dedupe theo (device_id, timestamp)
       │
  Nhận PUBACK từ Broker ──► sd_log_task cập nhật con trỏ read_ptr lên SD

  Luồng 4 — Giám sát & An toàn (Supervisor & Watchdog):
  Mỗi task FreeRTOS ────(Heartbeat định kỳ ≤ 5s)────► supervisor_task
                                                             │
                                                  (Nếu 1 task treo > 15s)
                                                             ▼
                                                    Ghi crash log ra SD
                                                    Kích hoạt ESP_RESTART
```

### 3.3 Nguyên tắc kiến trúc bắt buộc

1. **Event bus cho lệnh thay đổi trạng thái xuyên module**: Mọi yêu cầu làm module khác **đổi trạng thái** (bật relay, áp cấu hình, reload) phải đi qua event bus. Getter **chỉ đọc** và thread-safe (vd `relay_controller_get_state()`, `ble_adapter_get_devices_json()`) được phép gọi trực tiếp.
   - Lý do sửa (v1.1): v1.0 cấm mọi lời gọi trực tiếp, điều này không khả thi và code vi phạm khắp nơi; getter chỉ đọc không gây rủi ro.
   - `[deviation]` cho phần **ghi** chéo: `mqtt_adapter` hiện gọi thẳng `scheduler_apply_cloud_json`, `rule_engine_apply_cloud_json`, `ble_adapter_sync_devices_from_json` → chuyển qua task lưu trữ (§4.3 ST-06), Đợt 3. Đối soát 1.22.

2. **Dispatcher owns free()**: Producer malloc, handler chỉ đọc, dispatcher free sau khi gọi hết handler. Không có ngoại lệ.

3. **Inversion of Control**: Module không biết module khác tồn tại. Ví dụ: `storage.c` post `EVT_CONFIG_UPDATED_FROM_CLOUD`, không gọi `rule_engine_reload_rules()`.

4. **Gọi trực tiếp cho nội bộ module**: `display_task` gọi `display_render()` trực tiếp, không post event lên bus.

5. **Handler không được block dispatcher** (`[deviation]` — hiện có `esp_mqtt_client_publish` chặn và đọc Flash trong handler; đối soát 1.23, 4.1.4, Đợt 2–3): Mọi handler chạy trong context của `event_dispatcher_task` (tuần tự, 1 task duy nhất). Nếu handler gọi API blocking (kết nối mạng, ghi Flash, I/O thẻ SD, TCP write...), **toàn bộ event bus bị đứng** — kể cả `EVT_BUTTON_ALARM_STOP`. Do đó: handler chỉ được sao chép dữ liệu nhỏ vào queue riêng của worker task (vd: SD log queue, Storage config queue), task riêng thực hiện I/O thực tế. Xem §4.1.6 và §4.3 ST-06 cho chi tiết.

### 3.4 Ghi chú thiết kế: Message Router

Tài liệu phân tích (mục 5.2) liệt kê "Message Router" là thành phần riêng biệt trong Gateway. Trong thiết kế chi tiết, chức năng Message Router được **hiện thực hóa bằng tổ hợp hai cơ chế**:

1. **Event Bus** đóng vai trò routing backbone — phân phối event tới tất cả handler đã đăng ký.
2. **Pattern `is_my_device()`** tại mỗi Protocol Adapter — mỗi adapter tự quyết định nhận hay bỏ qua lệnh dựa trên danh sách thiết bị của mình.

Đây là quyết định thiết kế có chủ đích: thay vì tạo một module "router" trung tâm phải biết device nào thuộc giao thức nào (tạo coupling), kiến trúc hiện tại để mỗi adapter tự quyết — đúng nguyên tắc Inversion of Control. Kết quả là **không có file `message_router.c`** — chức năng routing được phân tán vào event bus + adapter, không mất đi.

> **Mapping:** Tài liệu phân tích §5.2 "Message Router" = FSD §3.2 "Event Bus" + §4.5/4.6 "`is_my_device()` pattern".

---

## 4. Đặc tả chức năng — Firmware Gateway

### 4.1 Module: Event Bus (`event_bus.h/.c`)

#### 4.1.1 Mô tả
Xương sống giao tiếp của toàn bộ Gateway. Cung cấp hàng đợi sự kiện trung tâm và cơ chế đăng ký handler theo event code.

#### 4.1.2 Cấu hình

| Tham số | Giá trị | Ghi chú |
|---|---|---|
| Queue length | 64 slots | Mở rộng đệm chống tràn khi có bão quảng bá BLE (BLE storm) |
| Max handlers/event | 8 (`EVENT_BUS_MAX_HANDLERS`) | `EVT_BLE_DEVICE_DATA` hiện có 5 handler |
| Dispatcher priority | 6 | Cao nhất trong nhóm real-time |
| Dispatcher core | Core 0 | Nhóm real-time |
| Dispatcher stack | 4096 bytes | |

#### 4.1.3 API

```c
void event_bus_init(void);
// Precondition: Gọi 1 lần đầu tiên trong app_main()
// Postcondition: Queue được tạo, bảng handler rỗng

void event_bus_start_dispatcher(void);
// Precondition: Tất cả module đã register_handler xong
// Postcondition: Task dispatcher bắt đầu đọc queue
// QUAN TRỌNG: Phải gọi SAU CÙNG trong boot sequence

void event_bus_register_handler(gateway_event_code_t code,
                                gateway_event_handler_t handler);
// Precondition: event_bus_init() đã gọi
// Postcondition: handler được thêm vào slot trống cho event code
// Lỗi: Nếu đủ EVENT_BUS_MAX_HANDLERS (= 8) handler → log WARN, bỏ qua

BaseType_t event_bus_post(gateway_event_code_t code, void *data,
                           size_t len, bool from_isr);
// Precondition: data đã malloc (hoặc NULL nếu không cần payload)
// Postcondition: Event được đẩy vào queue
// from_isr=true: sử dụng xQueueSendFromISR (cho GPIO ISR)
// Timeout: 100ms (non-ISR), nếu queue đầy → log WARN, trả pdFALSE
// QUAN TRỌNG: Sau khi post, producer KHÔNG được truy cập data nữa
```

#### 4.1.4 Event Codes (sinh từ code, `event_bus.h` + grep `event_bus_post` / `event_bus_register_handler`)

| Event | Producer | Consumer | Ghi chú |
|---|---|---|---|
| `EVT_WIFI_PROVISIONING_STARTED` | wifi_provisioning, display | — | |
| `EVT_WIFI_CREDENTIALS_RECEIVED` | web_server | display | |
| `EVT_WIFI_CONNECTED` | wifi_provisioning | display, mqtt_adapter, rtc | |
| `EVT_WIFI_LOST` | wifi_provisioning | mqtt_adapter | |
| `EVT_BLE_DEVICE_DATA` | ble_adapter | display, relay_controller, rule_engine, sd_logger, uplink | Chỉ cảm biến đã đăng ký (§4.5 BA-02); mang `has_humidity` (BA-05). `[deviation]` — mục tiêu fw 2.3.0 |
| `EVT_DEVICE_OFFLINE_ALERT` | **ble_adapter** (BA-04) | relay_controller, rule_engine | `[deviation]` — **hiện (fw 2.2.1) không có producer**; handler không bao giờ chạy. Producer: mục tiêu fw 2.3.0 |
| `EVT_DEVICE_ONLINE` *(mới)* | ble_adapter (BA-04) | relay_controller, display | `[deviation]` — mục tiêu fw 2.3.0 |
| `EVT_SD_STATUS_CHANGED` | sd_logger | — | |
| `EVT_MQTT_CONNECTED` | mqtt_adapter | scheduler, sd_logger | |
| `EVT_MQTT_DISCONNECTED` | mqtt_adapter | — | |
| `EVT_DEVICE_COMMAND_REQUEST` | mqtt_adapter | relay_controller | |
| `EVT_RULE_ACTION_REQUEST` | rule_engine, serial_cli, web_server | relay_controller, rule_engine | |
| `EVT_COMMAND_RESPONSE` | relay_controller | mqtt_adapter, rule_engine | |
| `EVT_RELAY_STATE_CHANGED` | relay_controller | display, mqtt_adapter, rule_engine | |
| `EVT_SCHEDULE_AUTOMATION_TRIGGERED` | scheduler | rule_engine | |
| `EVT_SCHEDULE_ALARM_TRIGGERED` | scheduler | display, scheduler | |
| `EVT_SENSOR_VALUE_INVALID` | rule_engine | relay_controller | |
| `EVT_BUTTON_ALARM_STOP`, `EVT_BUTTON_SCREEN_NEXT` | display | display | Nút dùng task notification từ ISR; event chỉ nội bộ display |
| `EVT_DISPLAY_UPDATE_REQUEST` | mqtt_adapter, serial_cli | display | |
| `EVT_CONFIG_UPDATED_FROM_CLOUD` | mqtt_adapter (→ task lưu trữ, §4.3 ST-06) | display, rule_engine | |
| `EVT_MQTT_MESSAGE_RECEIVED` | — | rule_engine | Thiết bị MQTT: `[deferred]` |
| `EVT_CONFIG_RELOAD_REQUEST`, `EVT_SYSTEM_HEARTBEAT` | — | — | Không dùng; xoá khỏi enum |

`EVT_EVENT_LOG_APPENDED`, `EVT_SYNC_COMPLETED` của v1.0 không tồn tại và bị bỏ.

**EB-01 — Mọi event có ít nhất một producer và một consumer**, trừ event chỉ dùng để log. Kiểm tra bằng script `scripts/check_events.sh`: với mỗi `EVT_*` trong `event_bus.h`, đếm `event_bus_post(EVT_X` và `event_bus_register_handler(EVT_X` trong `firmware/main/*.c`; thiếu một trong hai → CI fail (danh sách ngoại lệ ghi trong script). `[deviation]` — Đợt 0

#### 4.1.5 Shared Payload Structs

```c
typedef enum {
    ALERT_SENSOR_OFFLINE   = 1,
    ALERT_SENSOR_CORRUPTED = 2,
    ALERT_SAFETY_CUTOFF    = 3
} alert_type_t;

typedef struct {
    char         device_id[32];     // Cảm biến mất tín hiệu hoặc lỗi (VD: "sensor_temp_01")
    alert_type_t alert_type;        // ALERT_SENSOR_OFFLINE
    uint32_t     timestamp;         // Wall-clock UNIX epoch
    int64_t      monotonic_time_us; // esp_timer_get_time() tại thời điểm phát hiện
} device_alert_t;

typedef struct {
    char     device_id[32]; // Mã thiết bị (VD: "sensor_temp_01")
    float    temperature;   // Nhiệt độ (°C)
    float    humidity;      // Độ ẩm (%RH)
    float    battery_pct;   // Mức pin (0 - 100%)
    bool     valid;         // false -> rule engine PHẢI áp dụng safe-default
    uint32_t timestamp;     // Thời gian đọc (UNIX epoch từ RTC)
} ble_telemetry_t;

typedef struct {
    int      relay_id;             // 1: Fan, 2: Heater, 3: Dehumidifier, 4: Aux
    char     device_id[32];        // "relay_1", "relay_2", ...
    bool     state;                // true: ON, false: OFF
    char     reason[32];           // "MANUAL_CMD", "RULE_TRIGGER", "SAFETY_CUTOFF", "SENSOR_OFFLINE", "COOLING_OVERRIDE"
    uint32_t timestamp;            // UTC epoch; 0 khi chưa có giờ tin cậy
    int64_t  monotonic_time_us;    // esp_timer_get_time() thời điểm chuyển mạch
} relay_state_changed_t;

typedef struct {
    char     command_id[40];       // UUID v4 định danh lệnh (chống trùng lặp & đối soát ACK)
    char     target_device_id[32]; // Thiết bị nhận lệnh ("relay_1".."relay_4")
    char     action[32];           // "ON", "OFF", "SET:75", "TOGGLE"
    uint32_t ttl_seconds;          // Thời hạn hiệu lực của lệnh (mặc định 60s)
    uint32_t timestamp;            // Epoch thời điểm phát lệnh
} device_command_req_t;

typedef struct {
    char     command_id[40];       // Khớp command_id của yêu cầu gửi xuống
    char     target_device_id[32]; // Thiết bị thực thi
    bool     success;              // true nếu thực thi thành công
    int      error_code;           // 0: OK, 1: TIMEOUT, 2: INVALID_CMD, 3: EXPIRED hoặc INTERLOCK_CONFLICT (phân biệt bằng message), 4: DWELL_LOCKED, 5: LOCKOUT_ACTIVE
    char     message[64];          // Mô tả kết quả thực thi
    uint32_t executed_at;          // UTC epoch lúc thực thi xong; 0 khi chưa có giờ tin cậy (§9.2)
} command_ack_t;

typedef struct {
    char     command_id[40];       // Tự sinh UUID cho action do Rule kích hoạt
    char     target_device_id[32]; // Relay đích ("relay_1", "relay_2", ...)
    char     command[32];          // VD: "ON", "OFF"
    uint32_t timestamp;            // Epoch kích hoạt
} rule_action_request_t;

typedef enum {
    CONFIG_TYPE_NONE     = 0,
    CONFIG_TYPE_SCHEDULE = 1 << 0, // schedule.json đã được cập nhật
    CONFIG_TYPE_RULES    = 1 << 1, // rules.json đã được cập nhật
    CONFIG_TYPE_DEVICES  = 1 << 2  // device_list.json đã được cập nhật (whitelist sensor BLE)
} config_type_flags_t;

typedef struct {
    config_type_flags_t flags;     // Mặt nạ loại cấu hình được cập nhật
    uint32_t            version;   // Version / checksum cấu hình mới
} config_updated_t;
```

#### 4.1.6 Quy tắc bộ nhớ & Nguyên Tắc Không Gây Nghẽn Dispatcher (Non-Blocking Dispatcher)

1. **Nguyên tắc bất biến của Dispatcher:** Dispatcher handler **tuyệt đối không được thực hiện I/O blocking**, không gọi kết nối mạng (SNTP, HTTP), không ghi Flash/SD Card, và không thực hiện parse JSON cJSON phức tạp. Handler chỉ được phép sao chép dữ liệu nhỏ vào task queue của worker tương ứng hoặc bật cờ sự kiện.
2. **Quy tắc giải phóng bộ nhớ (Memory Ownership):**
   - **Cấp phát:** Module phát sự kiện (Producer) chịu trách nhiệm cấp phát động bộ nhớ payload qua `malloc()` nếu có dữ liệu gửi kèm (hoặc truyền `data = NULL` nếu không có payload).
   - **Giải phóng duy nhất:** Dispatcher task sau khi gọi lần lượt tất cả handler đã đăng ký cho event code đó sẽ gọi `free(evt.data)` một lần duy nhất tại điểm kết thúc vòng lặp. Các handler nhận event tuyệt đối **không được gọi free()** trên con trỏ nhận được.
   - **Xử lý chống tràn & rò rỉ khi Queue đầy:** Nếu hàng đợi Event Bus (64 slots) bị đầy dẫn đến `event_bus_post()` thất bại (trả về `pdFALSE`), chính hàm `event_bus_post()` có nghĩa vụ giải phóng `free(data)` ngay lập tức và ghi log cảnh báo `ESP_LOGW("Event queue full, payload freed")` để loại trừ hoàn toàn nguy cơ rò rỉ bộ nhớ (Memory Leak).
3. **Cơ chế xử lý nút bấm vật lý (Chống nghẽn Queue):**
   - Để tránh rủi ro mất sự kiện khi hàng đợi Event Bus bị đầy hoặc nghẽn, tín hiệu ngắt nút bấm vật lý (GPIO 0 `BTN_BOOT_ALARM` và GPIO 4 `BTN_SCREEN_NEXT`) sử dụng cơ chế **Direct-to-Task Notification** (`vTaskNotifyGiveFromISR`) gửi thẳng tới `display_task`.
   - `display_task` phản hồi ngay lập tức (Snooze +9m, Tắt chuông hoặc đổi trang màn hình OLED) mà không cần đợi luân chuyển qua Event Queue. Sau đó, `display_task` mới post sự kiện nhật ký lên Event Bus ở ngữ cảnh task thông thường (`from_isr = false`).
4. **An toàn đa luồng (Mutex Protection):**
   - Bảng lịch biểu `entries[]` của Scheduler được bảo vệ bởi `s_scheduler_mutex`.
   - Bảng đăng ký thiết bị `s_known_devices` được bảo vệ bởi `s_device_mutex`.
   - Các thao tác đọc/ghi file nhật ký hàng đợi ngoại tuyến `sync_queue.bin` trên MicroSD được bảo vệ bởi `s_storage_mutex`.

```
Vòng đời payload:

  Producer              Dispatcher              Handler A    Handler B
  ────────              ──────────              ─────────    ─────────
  malloc(data)
  data->field = val
  post(data)  ────►     xQueueReceive(&evt)
                        call handler_A(&evt) ──► đọc data   (KHÔNG free)
                        call handler_B(&evt) ──►             đọc data (KHÔNG free)
                        free(evt.data)  ◄── Điểm free DUY NHẤT
```

#### 4.1.7 Verification Contract — Event Bus

**Verification Contract — FR-EVT-01: Chống nghẽn hàng đợi, Thu hồi bộ nhớ & Ràng buộc kiểu dữ liệu Host/Target**
- **Tier:** host
- **Preconditions:** Khởi tạo Event Bus với 64 slots; đăng ký 3 handler cho `EVT_BLE_DEVICE_DATA`; các header kích hoạt kiểm tra tĩnh `_Static_assert` căn gióng bộ nhớ.
- **Stimulus:**
  1. Biên dịch hệ thống kiểm thử trên host x86_64 GCC: Xác thực các ràng buộc `_Static_assert(sizeof(device_alert_t) > 0, ...)` và kích thước payload nhị phân.
  2. **Tạm dừng dispatcher**, rồi bắn 128 sự kiện có payload `malloc()` (như hook `event_bus_test_burst`). Nếu dispatcher đang chạy nó sẽ rút queue và con số 64/64 không còn xác định — v1.0 không tạm dừng nên contract tự mâu thuẫn.
- **Expected:**
  1. Quá trình biên dịch thành công 100%, không có lỗi mismatch struct alignment/padding.
  2. `accepted = 64`, `dropped = 64`; payload của 64 sự kiện bị từ chối được `event_bus_post()` giải phóng ngay.
  3. Cho dispatcher chạy lại: 64 sự kiện được phân phối tới đủ 3 handler, mỗi payload `free()` đúng một lần.
  4. Kiểm tra rò rỉ bộ nhớ (Memory Leak Check): Heap free trước và sau bài test chênh lệch 0 bytes.
- **Timing / tolerance:** không đặt chỉ tiêu thời gian trong contract này (v1.0 ghi "≤ 0.5 ms" mà không có cách đo).
- **Prohibited:** Handler thực hiện blocking I/O gây kẹt Dispatcher; payload bị rò rỉ khi queue đầy; double-free; sai khác struct size giữa host và target.
- **Operator instructions:**
  1. Host: `test/host/test_event_bus.c` biên dịch `event_bus.c` thật với stub FreeRTOS queue — test: missing (Đợt 0). File `tests/host/test_event_bus.py` của v1.0 không tồn tại.
  2. Target: CLI `test burst 128` → log in `accepted=64 dropped=64`, `free_heap` trước/sau chênh ≤ 64 byte.

---

### 4.2 Module: RTC (`rtc.h/.c`)

#### 4.2.1 Mô tả
Cung cấp giờ dân dụng (wall-clock) cho báo thức, lịch và nhãn thời gian log. DS3231 (I2C, pin CR2032) là **tuỳ chọn**: có DS3231 thì giữ giờ khi mất điện; không có thì giờ chỉ có sau khi NTP đồng bộ.

Giờ dân dụng **không** được dùng cho bất kỳ bộ đếm an toàn nào; mọi timer an toàn dùng monotonic clock (§4.10).

#### 4.2.2 Chức năng

**RTC-01 — Khôi phục giờ từ DS3231 lúc boot.** Có DS3231 và giờ đọc được có năm ≥ 2024 → `settimeofday()` và giờ được coi là **tin cậy**. DS3231 luôn lưu **UTC**, đánh dấu bằng bit 7 (century) của thanh ghi tháng; múi giờ chỉ dùng để hiển thị. Chip chưa có dấu (firmware ≤ 2.2.0 ghi giờ ICT-7) được đọc theo ICT-7 một lần rồi ghi lại dạng UTC.
- Lý do: firmware ≤ 2.2.0 ghi giờ địa phương theo múi giờ đang dùng nhưng lúc boot luôn đọc theo ICT-7 → múi giờ khác ICT-7 bị lệch đúng bằng độ chênh khi khởi động lúc mất mạng, mà vẫn bị coi là tin cậy.
- `[implemented]` — `rtc_ds3231_encode/decode` trong `rtc_tz.c`, host test Suite 8 (fw 2.2.1); board: `Restored time from DS3231 (UTC)` khớp NTP

**RTC-02 — Không bao giờ bịa giờ.** DS3231 trả năm < 2024 (hết pin, mới lắp), hoặc không có DS3231 → giờ **không tin cậy** cho tới khi NTP đồng bộ hoặc người dùng đặt giờ (`POST /api/time`, CLI). Firmware không được gán một mốc giờ cố định nào.
- Lý do: hiện `rtc.c:176–189` gán cứng 26/09/2026 19:00 khi DS3231 mất giờ; `rtc_is_valid()` khi đó trả true → báo thức và lịch bật relay chạy sai giờ.
- `[implemented]` — bỏ mốc giả 26/09/2026; DS3231 mất giờ → log `UNTRUSTED`, OLED `--:--:--` (Đợt 2, fw 2.2.0)

**RTC-03 — Cờ tin cậy tường minh.** `rtc_is_valid()` trả giá trị của một cờ chỉ được bật bởi RTC-01, NTP thành công, hoặc đặt giờ tay. Không suy ra từ "năm ≥ 2024".
- Lý do: kiểm tra theo năm bị qua mặt bởi chính mốc giờ giả ở RTC-02.
- `[implemented]` — cờ `s_time_trusted` trong `rtc.c` (Đợt 2, fw 2.2.0)

**RTC-04 — Chặn hành động theo giờ khi giờ chưa tin cậy.** Khi `rtc_is_valid() == false`: scheduler không kích hoạt báo thức/lịch; OLED hiện `--:--`. Rule theo cảm biến vẫn chạy (không phụ thuộc giờ).
- `[implemented]` — scheduler (`scheduler.c`) và OLED (`--:--:--`, ngày `-- --/--`) (Đợt 2, fw 2.2.0)

**RTC-05 — NTP lúc có mạng và mỗi 24 h (Q5).** Khi STA có IP: đồng bộ NTP (`pool.ntp.org`, `time.google.com`); thành công → `settimeofday`, ghi DS3231 (nếu có), bật cờ tin cậy. Sau đó đồng bộ lại mỗi 24 h ± 10 phút.
- Lý do: timer an toàn dùng monotonic clock nên chỉnh giờ không ảnh hưởng chúng; không đồng bộ lại thì máy chạy nhiều tháng sẽ trôi giờ, nhất là khi không có DS3231.
- `[implemented]` — sau mỗi lần NTP thành công SNTP dừng, `esp_timer` một lần sau 24 h ± 10 phút (Đợt 2, fw 2.2.0). Server dự phòng `time.google.com` có hiệu lực từ fw 2.2.1 (`CONFIG_LWIP_SNTP_MAX_SERVERS=2`; trước đó chỉ dùng được 1 server)

**RTC-06 — Múi giờ chỉ nhận giá trị trong bảng.** `app_rtc_set_timezone()` nhận chuỗi IANA trong bảng 4.2.3 (hoặc chuỗi POSIX tương ứng); chuỗi khác bị **từ chối** (giữ múi giờ cũ, log lỗi, ACK lỗi nếu đến từ cloud).
- Lý do: hiện chuỗi lạ (vd `Asia/Tokyo`) được đưa thẳng vào `TZ`; newlib không hiểu IANA nên chạy như UTC, lệch 7–9 giờ mà không báo.
- `[implemented]` — bảng `rtc_tz.c`, host test Suite 8 (Đợt 2, fw 2.2.0)

**RTC-07 — Mọi quyết định theo giờ dân dụng đọc qua `app_rtc_get_time()` và kiểm tra `rtc_is_valid()`.** Gọi `time(NULL)` trực tiếp được phép cho nhãn thời gian log. Bộ đếm thời gian tương đối (snooze, cooldown) phải dùng monotonic.
- `[deviation]` — snooze dùng `time(NULL)` (`display.c:278, 739`); cooldown rule rơi về epoch (`rule_engine.c:79`). Đợt 2

#### 4.2.3 Bảng múi giờ hỗ trợ

| IANA | POSIX | UTC |
|---|---|:-:|
| `Asia/Ho_Chi_Minh`, `Asia/Bangkok`, `Asia/Hanoi` | `ICT-7` | +7 |
| `Asia/Jakarta` | `WIB-7` | +7 |
| `Asia/Singapore`, `Asia/Kuala_Lumpur` | `SGT-8` | +8 |
| `Asia/Tokyo` | `JST-9` | +9 |
| `Europe/London` | `GMT0BST,M3.5.0/1,M10.5.0` | 0 / DST |
| `America/New_York` | `EST5EDT,M3.2.0,M11.1.0` | −5 / DST |
| `UTC` | `UTC0` | 0 |

Hiện code chỉ ánh xạ nhóm ICT (`[deviation]`, RTC-06).

#### 4.2.4 API (`rtc.h`)

```c
void   app_rtc_init(void);                       // dò DS3231, RTC-01/02, đăng ký EVT_WIFI_CONNECTED
time_t app_rtc_get_time(void);
bool   app_rtc_set_time(const struct tm *t);     // đặt tay → ghi DS3231, bật cờ tin cậy
bool   app_rtc_sync_from_ntp_and_save(void);
void   app_rtc_set_timezone(const char *tz);     // RTC-06
void   app_rtc_get_formatted_time(char *buf, size_t n);
bool   rtc_is_valid(void);                       // RTC-03
```

#### 4.2.5 Phần cứng

| Tham số | Giá trị |
|---|---|
| Chip | DS3231 (tuỳ chọn), địa chỉ 0x68 |
| Bus | I2C0 dùng chung với OLED, SDA GPIO 8, SCL GPIO 9 |
| Pin | CR2032 |

#### 4.2.6 Verification Contracts — RTC

**FR-RTC-01 — Không bịa giờ (RTC-02, RTC-03, RTC-04)**
- **Tier:** manual
- **Preconditions:** firmware mới; có một báo thức hằng ngày.
- **Stimulus:** tháo pin CR2032 khỏi DS3231 và rút điện board 10 s (để DS3231 mất giờ); tắt router; cấp điện lại.
- **Expected:** serial in `[RTC] time not trusted`; OLED hiện `--:--`; `status` cho `rtc_valid: false`; không báo thức/lịch nào chạy. Bật router → trong ≤ 30 s có `[RTC] NTP synced`, OLED hiện giờ đúng.
- **Prohibited:** OLED hiện một giờ cụ thể trước khi NTP đồng bộ; bất kỳ lịch nào chạy khi `rtc_valid: false`.
- **Operator instructions:** 1. Rút điện, tháo pin DS3231, chờ 10 s, lắp pin lại. 2. Tắt router, cấp điện board. 3. Chụp OLED, gõ `status`, gửi log. 4. Bật router, gửi log 60 s tiếp theo.

**FR-RTC-02 — Giữ giờ khi mất điện (RTC-01)**
- **Tier:** manual · `[hw-check]`
- **Stimulus:** sau khi NTP đã đồng bộ, rút điện 10 phút, tắt router, cấp lại.
- **Expected:** OLED hiện giờ đúng, sai lệch ≤ 2 s so với đồng hồ điện thoại; `rtc_valid: true`.

**FR-RTC-03 — Múi giờ (RTC-06)**
- **Tier:** host — test: missing
- **Expected:** mỗi chuỗi trong bảng 4.2.3 → đúng chuỗi POSIX; `"Mars/Base"` → trả lỗi, `TZ` không đổi.

**FR-RTC-04 — NTP định kỳ (RTC-05)**
- **Tier:** host (logic lập lịch, đồng hồ giả) — test: missing; target: log `[RTC] NTP synced` xuất hiện lại trong khoảng 23 h 50 – 24 h 10 sau lần trước.

---

### 4.3 Module: Storage (`storage.h/.c`)

#### 4.3.1 Mô tả
Lưu cấu hình cục bộ (lịch, rule, danh sách cảm biến) trên phân vùng `storage` (SPIFFS, offset `0x620000`, 2 MB, mount tại `/spiffs`). Thiết bị phải hoạt động đúng sau mất điện ở **bất kỳ** thời điểm nào, kể cả giữa lúc ghi.

**Vì sao không dùng "ghi .tmp rồi rename" (Q4):** trên SPIFFS, `rename()` không ghi đè được file đích, nên code phải `unlink` file cũ trước khi rename → có một khoảng thời gian không tồn tại file nào. SPIFFS cũng không có journal. Do đó dùng hai bản A/B.

#### 4.3.2 Chức năng

**ST-01 — Mount.** Mount SPIFFS `storage` tại `/spiffs`; mount lỗi → format rồi mount lại, log `[STORAGE] formatted`, và cấu hình được tải lại từ cloud khi có mạng.
- `[implemented]` (`storage.c:100–115`)

**ST-02 — Ghi A/B có CRC.** Mỗi file cấu hình logic `X` (`schedule`, `rules`, `devices`) có hai bản vật lý `/spiffs/X.a` và `/spiffs/X.b`. Định dạng mỗi bản: header 12 byte `{magic "SCG1" (4), seq (u32), crc32 (u32)}` + nội dung JSON. Ghi:
1. Chọn bản **cũ hơn** (seq nhỏ hơn, hoặc bản hỏng).
2. Ghi header với `seq = seq_mới_nhất + 1` và CRC32 của nội dung, ghi nội dung, `fflush` + `fsync`, `fclose`.
3. Đọc lại và kiểm CRC; sai → trả lỗi, bản còn lại không bị đụng tới.
- Lý do: lúc nào cũng còn ít nhất một bản nguyên vẹn; không phụ thuộc vào `rename`.
- `[implemented]` — `storage_ab.c`, ghi bản cũ hơn/hỏng, `fsync` + đọc lại kiểm tra; host test Suite 7 (Đợt 2, fw 2.2.0)

**ST-03 — Đọc A/B.** Đọc cả hai bản; chọn bản có CRC đúng và `seq` lớn nhất. Không bản nào hợp lệ → dùng cấu hình rỗng, log `[STORAGE] X: no valid copy`, và không ghi đè gì cho tới khi có cấu hình mới.
- `[implemented]` — `storage_ab_load()` (Đợt 2, fw 2.2.0)

**ST-04 — Không ghi khi nội dung không đổi.** Trước khi ghi, so CRC32 của nội dung mới với bản hiện hành; trùng → bỏ qua (retained message gửi lại mỗi lần reconnect không được làm mòn flash).
- `[implemented]` — `STORAGE_AB_UNCHANGED` (Đợt 2, fw 2.2.0)

**ST-05 — Một API ghi dùng chung.** `rule_engine`, `scheduler`, `ble_adapter` chỉ lưu qua `storage_save(X, json)` / `storage_load(X)`. Không module nào tự `fopen` file cấu hình.
- Lý do: hiện ba module tự ghi theo ba cách khác nhau; `storage_save_device_list_json` tồn tại nhưng không ai gọi.
- `[implemented]` cho `rule_engine`, `scheduler` (Đợt 2, fw 2.2.0); `ble_adapter` chưa lưu danh sách → Đợt 3 (3.0b)

**ST-06 — Ghi flash không chạy trong dispatcher hay task MQTT.** Cấu hình từ cloud được chuyển vào hàng đợi của một task lưu trữ (Core 1, prio 3, hàng đợi 4 mục); task này parse, kiểm tra, ghi (ST-02), rồi post `EVT_CONFIG_UPDATED_FROM_CLOUD` kèm cờ `CONFIG_TYPE_SCHEDULE|RULES|DEVICES`.
- `[deviation]` — hiện parse + ghi trong task MQTT; đối soát 4.3.3, Đợt 3

**ST-07 — Topic cấu hình: một bản gộp cho lịch/rule, một topic riêng cho danh sách cảm biến.** Cloud gửi bản tin retained `gateway/{id}/config/schedule` chứa `{schedules, rules, timezone, ble_sensors}`; task lưu trữ tách và ghi từng file. Từ v1.3, danh sách cảm biến BLE đã đăng ký còn được gửi trên topic retained riêng `gateway/{id}/config/devices` (QoS 1, `{"devices":[{"device_id","mac_address"}],"updated_at"}`, §9.2) và firmware áp qua `sensor_registry_apply_cloud_list` (BA-11). `ble_sensors` trong `config/schedule` được backend giữ nguyên để tương thích gateway fw ≤ 2.2.1 cho tới khi board được flash 2.3.0; firmware 2.3.0 lấy danh sách cảm biến từ `config/devices`. Mỗi topic `config/*` có đúng một nguồn ghi (backend); gateway không bao giờ ghi vào chúng (MA-06b).
- Lý do: danh sách cảm biến đổi theo hành động đăng ký của người dùng, không theo lịch/rule; tách topic để thêm/xoá cảm biến không phải gửi lại toàn bộ cấu hình, và để factory reset xoá riêng retained của danh sách (BE-19).
- `[implemented]` cho bản gộp `config/schedule` (đối soát 4.3.4); topic `config/devices`: `[deviation]` — mục tiêu fw 2.3.0 (Đợt 3) · contract: FR-BLE-06, FR-BE-04

**ST-09 — Cấu hình chỉ có một nơi lưu: SPIFFS.** Rule và lịch không được đọc/ghi trên thẻ SD.
- Hiện trạng: `scheduler.c:307–395` và `rule_engine.c:265–408` ghi **cả** `/sdcard/{schedule,rules}.json` và `/spiffs/…`, và khi nạp thì **ưu tiên bản trên SD**. Hai bản có thể lệch nhau (thẻ rút ra cắm lại, thẻ từ máy khác); bản trên thẻ đè bản trong flash lúc boot; ai cầm thẻ có thể chèn rule bật sưởi.
- Di trú: lần boot đầu với firmware mới, nếu SPIFFS chưa có bản A/B hợp lệ mà SD có file cũ → nhập một lần, rồi đổi tên file trên SD thành `.imported`.
- `[implemented]` — file cũ trên SD/SPIFFS được nhập một lần rồi đổi tên `*.imported` (Đợt 2, fw 2.2.0)

**ST-08 — RAM fallback cho log sự kiện khi không có thẻ SD:** 50 bản ghi gần nhất (`SD_RAM_FALLBACK_CAPACITY`).
- `[implemented]`

#### 4.3.3 Cấu trúc thư mục `/spiffs`

```
/spiffs/
├── schedule.a, schedule.b     ← lịch & báo thức (ST-02)
├── rules.a,    rules.b        ← rule tự động
├── devices.a,  devices.b      ← cảm biến BLE đã đăng ký (§4.5 BA-01)
└── config.json                ← cấu hình nạp tại chỗ (§4.12)
```

**Di trú:** lần boot đầu với firmware mới, nếu chưa có `X.a`/`X.b` mà có file cũ (`schedule.json`, `rules.json`) → đọc file cũ, ghi thành bản A, rồi xoá file cũ. Cấu hình hiện có trên máy không bị mất.

#### 4.3.4 API (`storage.h`)

```c
typedef enum { STORE_SCHEDULE, STORE_RULES, STORE_DEVICES } store_id_t;
void  storage_init(void);
bool  storage_is_mounted(void);
bool  storage_save(store_id_t id, const char *json);   // ST-02, ST-04
char *storage_load(store_id_t id);                     // ST-03; caller free()
```

#### 4.3.5 Verification Contracts — Storage

**FR-ST-01 — A/B chịu mất điện (ST-02, ST-03)**
- **Tier:** host
- **Test:** `test/host/test_storage_ab.c` biên dịch `storage.c` thật trên thư mục tạm; mô phỏng mất điện bằng cách cắt file đang ghi ở mọi độ dài 0…N byte. — test: missing
- **Expected:** với mọi điểm cắt, `storage_load` trả **đúng** nội dung cũ hoặc nội dung mới, không bao giờ NULL khi trước đó đã có bản hợp lệ, không bao giờ JSON cụt.
- **Prohibited:** cả hai bản cùng bị ghi trong một lần `storage_save`.

**FR-ST-02 — Không ghi lại nội dung trùng (ST-04)**
- **Tier:** host — test: missing
- **Expected:** gọi `storage_save` hai lần cùng nội dung → lần hai không mở file để ghi.

**FR-ST-04 — Một API, một nơi lưu, không ghi flash trong luồng mạng (ST-05, ST-06, ST-07, ST-09)**
- **Tier:** host (review tĩnh trong CI) + target
- **Expected:** `grep -n 'fopen' firmware/main/{rule_engine,scheduler,ble_adapter,mqtt_adapter}.c` không có đường dẫn `/spiffs` hay `/sdcard/*.json`; target: nhận `config/schedule` mới → log `[STORAGE] saved` xuất hiện từ task lưu trữ (tên task trong log), không phải từ `mqtt_task`; cắm thẻ SD chứa `rules.json` khác → sau reboot `rule list` không đổi.

**FR-ST-03 — Di trú cấu hình cũ**
- **Tier:** manual
- **Stimulus:** flash firmware mới lên board đang có rule/lịch.
- **Expected:** sau boot, `rule list` và `schedule list` giống output trước khi flash (Đợt 0 đã lưu).

---

### 4.4 Module: Wi-Fi Provisioning (`wifi_provisioning.h/.c`)

#### 4.4.1 Mô tả
Setup Wi-Fi lần đầu qua SoftAP + Captive Portal. Không cần mobile app — hoạt động trên mọi trình duyệt.

#### 4.4.2 Chức năng

| ID | Chức năng | Mô tả |
|---|---|---|
| WP-01 | Kiểm tra NVS có Wi-Fi config | Boot → đọc NVS namespace `sys_cfg` (`wifi_ssid`, `wifi_pass`, `softap_pass`, `w_count`, `w_ssid_*`, `w_pass_*`). `[implemented]` |
| WP-02 | SoftAP luôn WPA2, mật khẩu riêng từng máy (Q2) | AP name `SmartClock-Setup`. Lần boot đầu tiên, firmware sinh **mật khẩu mặc định riêng** (10 ký tự từ `esp_fill_random`, bảng chữ không gây nhầm như 0/O, 1/l), lưu NVS key `softap_dflt`, không bao giờ đổi. Khi người dùng chưa đặt mật khẩu riêng, SoftAP dùng `softap_dflt` và OLED hiện nó. Người dùng có thể đặt mật khẩu khác (≥ 8 ký tự) qua web local. Không có chế độ `WIFI_AUTH_OPEN`. **Lý do:** mạng mở cho phép người ở gần vào cấu hình trước chủ nhà; mật khẩu chung ("changeme") thì ai cũng biết. Mật khẩu chỉ hiện trên OLED nên cần có mặt vật lý. `[implemented]` — `softap_dflt` sinh từ `esp_random()` (tương đương `esp_fill_random`); host test Suite 10 (Đợt 2, fw 2.2.0) |
| WP-03 | Captive Portal tự mở trên trình duyệt | DNS redirect tất cả domain → 192.168.4.1; mở thẳng trang cài đặt. `[implemented]` |
| WP-04 | Giao diện Bảng Điều Khiển & Quản Lý Đa Mạng Wi-Fi (Saved Wi-Fi Manager) | Giao diện điều khiển hiển thị: (1) Danh sách các mạng Wi-Fi đã lưu trong NVS (tối đa 5 mạng), kèm trạng thái kết nối; (2) Chức năng Thêm mạng Wi-Fi mới (quét tự động hoặc nhập tay SSID + Password); (3) Sửa mật khẩu mạng đã lưu; (4) Xóa mạng khỏi danh sách; (5) Nút bấm chuyển kết nối ngay; (6) Điều khiển 4 kênh rơ-le và xem telemetry trực tiếp `[implemented]` |
| WP-05 | Lưu config vào NVS | Namespace `sys_cfg` (§4.4.6). Namespace `wifi_cfg` của ESP-IDF chỉ bị xoá khi reset. `[implemented]` |
| WP-06 | Post events lên bus | `EVT_WIFI_CREDENTIALS_RECEIVED`, `EVT_WIFI_CONNECTED`, `EVT_WIFI_LOST` `[implemented]` |
| WP-07 | **Reset xưởng (Q8)** | **Kích hoạt:** giữ BTN_BOOT (GPIO 0) ≥ 5 s khi không có chuông; CLI `system factory-reset confirm`; `POST /api/system/factory_reset` với body `{"confirm":true}` (API key). Ba đường gọi **cùng một hàm** `config_manager_factory_reset()`. **Xoá:** rule, lịch, danh sách cảm biến BLE, danh sách Wi-Fi, `softap_pass` người dùng đặt, `/sdcard/data/sync_queue.bin`, file cấu hình cũ trên SD. **Sinh mới:** claim PIN, API key. **Giữ:** `gw_id`, IMEI/MAC, `softap_dflt`, múi giờ, MQTT URI, log CSV trên SD. **Báo cloud:** publish `system/factory_reset` (QoS 1) — offline thì lưu cờ NVS và gửi khi kết nối lại; backend gỡ claim và xoá rule/lịch/thiết bị của gateway (§5 BE-17). Sau đó **reboot**. OLED hiện `FACTORY RESET` trong lúc thực hiện. **Lý do:** cần một cách duy nhất, đoán trước được để đưa máy về trạng thái xuất xưởng (bán/cho lại, cấu hình hỏng); cùng tên phải cùng hành vi. **Cài đặt:** ba đường gọi `supervisor_factory_reset(source)` = OLED `FACTORY RESET` → `config_manager_factory_reset()` (phần xoá dữ liệu, host test Suite 10) → reboot. Lần kết nối MQTT sau: publish `system/factory_reset`, xoá retained `config/schedule`, bỏ qua bản retained cũ trong phiên đó. `[implemented]` (Đợt 2, fw 2.2.0); `[hw-check]` giữ BOOT 5 s chưa kiểm trên board |
| WP-11 | **Mở SoftAP bằng GPIO 7 (Q8)** | GPIO 7: input, pull-up nội, **active-LOW** (nút nhấn nối GPIO 7 ↔ GND). Giữ ≥ 3 s → bật SoftAP `SmartClock-Setup` (WPA2, `softap_pass` hoặc `softap_dflt`) trong **10 phút**, OLED hiện trang setup (SSID, mật khẩu, IP, thời gian còn lại). Không xoá cấu hình nào; STA vẫn giữ mạng cũ cho tới khi người dùng chọn mạng mới. Hết 10 phút mà STA ổn định → tắt SoftAP (WP-08). Nhấn < 3 s: bỏ qua. **Lý do:** đổi router/mật khẩu Wi-Fi là việc thường gặp, không được đòi reset xưởng. `[implemented]` — `softap_policy_task` (poll 100 ms); CLI `wifi ap [phút]` làm cùng việc (Đợt 2, fw 2.2.0); `[hw-check]` cần gắn nút |
| WP-08 | SoftAP chỉ bật khi cần (Q3) | SoftAP **tắt** sau khi STA giữ kết nối liên tục 5 phút (Local Dashboard vẫn truy cập được qua IP trong mạng nhà). SoftAP **bật lại** khi: STA mất kết nối > 2 phút; hoặc chưa có Wi-Fi nào; hoặc người dùng giữ nút GPIO 7 ≥ 3 s (WP-11) — bật trong 10 phút. **Lý do:** SoftAP phát 24/7 là thêm một cửa vào hệ thống và chiếm thời gian vô tuyến của BLE. `[implemented]` — `softap_policy_task` (Đợt 2, fw 2.2.0) |
| WP-09 | Điều Phối Vô Tuyến Coexistence Trong Provisioning | Khi SoftAP đang ở trạng thái cấu hình ban đầu (chưa kết nối Station), Gateway tạm dừng BLE scanner (`ble_adapter_pause_scan()`) để nhường 100% tài nguyên RF 2.4GHz cho SoftAP phát Beacon và bắt tay kết nối với điện thoại, triệt tiêu hiện tượng rụng sóng Wi-Fi `[implemented]` |
| WP-10 | Tối Ưu Hóa Captive Portal & Chống Nghẽn Socket | (1) DNS Server chỉ spoof IPv4 Type A và ANY với IP 192.168.4.1, trả về `NOERROR` với `ANCOUNT=0` cho IPv6 Type AAAA; (2) Web Server trả header `Connection: close` trên mọi phản hồi để giải phóng socket TCP ngay lập tức; (3) Tự động chuyển hướng HTTP 302 Redirect về `http://192.168.4.1/` cho các probe của Apple, Android, Windows `[implemented]` |

#### 4.4.3 API

```c
void wifi_provisioning_init(void);
// Hành vi:
//   Khởi tạo chế độ WIFI_MODE_APSTA (Concurrent AP+STA)
//   SoftAP "SmartClock-Setup" luôn WPA2-PSK: softap_pass nếu người dùng đã đặt, ngược lại softap_dflt (WP-02)
//   Đọc NVS "wifi_cfg" / danh sách Wi-Fi đã lưu
//   Nếu có mạng đã lưu → esp_wifi_connect() vào mạng ưu tiên
//   Nếu không → hiển thị màn hình OLED Provisioning nhắc người dùng kết nối qua SoftAP

void wifi_provisioning_force_reset(void);   // nội bộ: dùng bởi config_manager_factory_reset() và CLI `wifi reset`
void wifi_provisioning_open_softap(uint32_t minutes);  // WP-11

bool wifi_provisioning_is_configured(void);
// Trả về: true nếu đã có SSID/password trong NVS

bool wifi_provisioning_is_softap(void);
// Trả về: true khi SoftAP đang phát (WP-08)
```

#### 4.4.4 Captive Portal & Dashboard Flow

```
User (Phone/PC)               ESP32 SoftAP                Web Server & NVS
  │                                │                             │
  │── Kết nối SoftAP (mật khẩu ───►│ (đọc trên OLED)             │
  │   riêng máy, WPA2)             │                             │
  │   "SmartClock-Setup"           │                             │
  │                                │                             │
  │── Truy cập http://192.168.4.1 ─►│                             │
  │   (tuỳ chọn: đổi mật khẩu ────►│── Lưu NVS softap_pass ─────►│
  │    SoftAP, >= 8 ký tự)         │                             │
  │◄── MỞ BẢNG ĐIỀU KHIỂN CHÍNH ───│◄────────────────────────────│
  │    (Quản lý Wi-Fi đã lưu,      │                             │
  │     Thêm / Sửa / Xóa Wi-Fi,    │                             │
  │     Điều khiển Rơ-le, Status)  │                             │
```

#### 4.4.6 NVS Storage

> Sinh từ `config_manager.c` (namespace `sys_cfg`, dòng 20, 285–372, 584–617).

| Namespace | Key | Type | Giá trị mặc định / Ví dụ | Mô tả |
|---|---|---|---|---|
| `sys_cfg` | `wifi_ssid` / `wifi_pass` | string | `""` | Wi-Fi Station hiện tại |
| `sys_cfg` | `w_count`, `w_ssid_0..4`, `w_pass_0..4` | u8 / string | `0` / `""` | Tối đa 5 mạng đã lưu |
| `sys_cfg` | `softap_pass` | string | `""` | Mật khẩu SoftAP người dùng đặt; rỗng → `softap_dflt` |
| `sys_cfg` | `softap_dflt` | string (11) | sinh lần boot đầu | Mật khẩu SoftAP riêng từng máy (WP-02) *(mới)* |
| `sys_cfg` | `timezone` | string | `"ICT-7"` | |
| `sys_cfg` | `gw_id`, `api_key`, `claim_pin`, `mqtt_uri`, `mqtt_interval` | | | §4.12 |

#### 4.4.7 Verification Contracts — Wi-Fi Provisioning

**FR-WIFI-01 — SoftAP không bao giờ mở (WP-02)**
- **Tier:** manual
- **Preconditions:** firmware mới; thực hiện Wi-Fi reset (giữ BOOT 5 s).
- **Stimulus:** trên điện thoại mở danh sách Wi-Fi, chọn `SmartClock-Setup`.
- **Expected:** mạng hiện biểu tượng khoá (WPA2); OLED trang setup hiện mật khẩu; nhập đúng mật khẩu đó → kết nối được, captive portal mở. Thực hiện Wi-Fi reset lần hai → mật khẩu trên OLED **giống** lần một.
- **Prohibited:** `SmartClock-Setup` xuất hiện là mạng mở; mật khẩu là `changeme` hoặc giống giữa hai board khác nhau.
- **Operator instructions:** 1. Giữ nút GPIO 7 trong 3 s (WP-11), chờ OLED hiện trang setup. 2. Chụp OLED. 3. Chụp màn hình danh sách Wi-Fi của điện thoại. 4. Kết nối bằng mật khẩu trên OLED, báo kết quả. 5. Lặp lại bước 1–2, so mật khẩu.

**FR-WIFI-02 — SoftAP tắt khi STA ổn định, bật lại khi mất (WP-08)**
- **Tier:** manual
- **Stimulus:** (1) để board kết nối Wi-Fi nhà 6 phút; (2) tắt router 3 phút; (3) bật router, chờ 6 phút; (4) giữ nút GPIO 7 trong 3 s.
- **Expected:** (1) trong khoảng 5–6 phút `SmartClock-Setup` biến mất khỏi danh sách Wi-Fi, serial `[WIFI] SoftAP off (STA stable)`; (2) trong khoảng 2–3 phút sau khi mất mạng SoftAP xuất hiện lại; (3) SoftAP tắt lại; (4) SoftAP xuất hiện trong 10 phút.
- **Prohibited:** relay, rule, BLE bị gián đoạn khi SoftAP bật/tắt.

**FR-WIFI-03 — Reset xưởng (WP-07)**
- **Tier:** target
- **Preconditions:** gateway đã claim, có ≥ 1 rule, ≥ 1 lịch, ≥ 1 cảm biến, Wi-Fi đã lưu. Lưu output `config show`, `rule list`, `schedule list`, `ble status`.
- **Stimulus:** giữ BOOT 5 s (không có chuông).
- **Expected:** OLED `FACTORY RESET`; board reboot trong ≤ 5 s; sau boot: `rule list`, `schedule list` = 0; `ble status` không có cảm biến; `config show` không có Wi-Fi, claim PIN và API key **khác** trước, `gw_id` và IMEI **giống** trước; SoftAP bật với `softap_dflt`. Khi có mạng lại, web app không còn thấy gateway trong tài khoản cũ.
- **Lặp lại** bằng CLI `system factory-reset confirm` và `POST /api/system/factory_reset {"confirm":true}` → cùng kết quả. CLI thiếu `confirm` → từ chối.
- **Prohibited:** giữ BOOT < 5 s gây reset; giữ BOOT lúc chuông reo gây reset; reset mà không reboot; cloud vẫn giữ rule cũ và đẩy lại xuống.

**FR-WIFI-05 — Mở SoftAP bằng GPIO 7 không mất cấu hình (WP-11)**
- **Tier:** manual · `[hw-check]` nút nối GPIO 7 ↔ GND
- **Stimulus:** nhấn GPIO 7 1 s; sau đó giữ 3 s.
- **Expected:** nhấn 1 s → không có gì; giữ 3 s → `SmartClock-Setup` xuất hiện trong ≤ 5 s, OLED hiện mật khẩu và thời gian còn lại; `rule list`, `ble status`, claim trên web **không đổi**; sau 10 phút SoftAP tắt.

**FR-WIFI-04 — Nhiều mạng đã lưu, tạm dừng BLE khi provisioning (WP-04, WP-09)**
- **Tier:** target
- **Expected:** lưu tối đa 5 mạng; mạng thứ 6 bị **từ chối** kèm thông báo (`[deviation]` — hiện ghi đè âm thầm mạng thứ 5, `config_manager.c:443–446`); khi SoftAP ở chế độ cấu hình ban đầu, `ble status` báo scanner paused; khi STA kết nối, scanner chạy lại.

---

### 4.5 Module: BLE Telemetry Adapter (`ble_adapter.h/.c`)

#### 4.5.1 Mô tả
Quét thụ động liên tục các gói quảng bá BLE của cảm biến nhiệt/ẩm, giải mã, và chỉ chuyển số đo của **cảm biến đã đăng ký** vào Event Bus. Cảm biến lạ chỉ được ghi vào danh sách "phát hiện" để người dùng chủ động thêm.

**Mô hình bảo mật:** gói quảng bá BLE không mã hoá có thể bị bất kỳ ai trong tầm sóng giả mạo, kể cả giả MAC. Whitelist MAC chặn thiết bị lạ ngẫu nhiên và người dùng nhầm lẫn; nó **không** chống được kẻ tấn công chủ đích giả MAC của cảm biến thật. Chống giả mạo chủ đích cần BTHome mã hoá (`[deferred]`, §15). Vì vậy fail-safe của relay (§4.10) không được phép dựa vào việc số đo là thật: max-ON và lockout luôn áp dụng.

#### 4.5.2 Định dạng hỗ trợ

| Định dạng | Nhận dạng | Trường | Trạng thái |
|---|---|---|---|
| Environmental Sensing | Service Data UUID `0x181A` | nhiệt độ, độ ẩm | `[implemented]` |
| BTHome v2 không mã hoá | Service Data UUID `0xFCD2` | nhiệt độ (0x02), độ ẩm (0x03) | `[implemented]` |
| Chuỗi `TEMP:<số>` | Manufacturer Data (0xFF) | nhiệt độ | `[implemented]` — chỉ dùng cho cảm biến tự chế; dễ giả mạo nhất |
| BTHome v2 mã hoá (AES-CCM, bindkey) | `0xFCD2`, cờ mã hoá | — | `[deferred]` |
| Xiaomi MiBeacon | `0xFE95` | — | `[deferred]` |

Định dạng được tự nhận dạng theo gói; không có trường `parser_type` trong cấu hình.

#### 4.5.3 Chức năng

**BA-01 — Danh sách cảm biến đã đăng ký lưu bền.** Danh sách (tối đa 16 mục — `SENSOR_REGISTRY_MAX`; mỗi mục: `device_id` ≤ 31 ký tự, `mac` (có thể rỗng), `origin` ∈ {`local`, `cloud`}) do module thuần logic `sensor_registry` (`sensor_registry.c/.h`, biên dịch được trong `test/host`) nắm giữ và được lưu vào `/spiffs/devices.a|.b` theo cơ chế A/B + CRC (§4.3, tên storage `devices`), nạp lại lúc boot **trước** khi bắt đầu quét. Mọi thay đổi (CLI `ble reg`, cloud `config/devices`, web local, lần gán MAC đầu tiên theo BA-03) đều ghi file. Từ chối: `device_id` rỗng hoặc > 31 ký tự, MAC sai định dạng, MAC đã thuộc `device_id` khác, mục thứ 17. `origin` được lưu và còn nguyên sau reboot (BA-11). Factory reset (WP-07) vẫn xoá file này.
- Lý do: hiện danh sách chỉ ở RAM; reboot lúc mất mạng → không còn cảm biến đăng ký cho tới khi cloud gửi lại. Khi bật BA-02 mà chưa có BA-01, rule sẽ ngừng chạy sau mỗi lần reboot offline.
- **Phải hoàn thành trước BA-02.**
- `[deviation]` — đối soát 4.3.5, 4.12.6, Đợt 3; mục tiêu fw 2.3.0 · contract: FR-BLE-04, FR-BLE-06

**BA-02 — Chỉ cảm biến đã đăng ký được phát số đo.** Gói từ MAC không có trong danh sách đã đăng ký **không** sinh `EVT_BLE_DEVICE_DATA`. Nó chỉ được ghi vào bảng `discovered` trong RAM (tối đa 16 mục — `SENSOR_DISCOVERED_MAX`, cũ nhất bị đẩy ra; mỗi mục: `mac`, `name`, định dạng, số đo cuối, RSSI, `last_seen`) và được publish lên `gateway/{id}/ble/discovered` (QoS 1, không retain, §9.2), tối đa một lần mỗi 60 s cho mỗi MAC, để người dùng chủ động đăng ký. MAC của cảm biến đã đăng ký không bao giờ nằm trong bảng discovered; đăng ký một MAC thì xoá nó khỏi bảng. `ble status` liệt kê riêng cảm biến đã đăng ký và cảm biến phát hiện.
- Lý do: hiện thiết bị lạ được tự thêm và số đo của nó đi thẳng vào rule engine → người lạ trong tầm sóng điều khiển được sưởi/quạt.
- `[deviation]` — đối soát 4.5.1, 1.16, 14.2 (B2), Đợt 3; mục tiêu fw 2.3.0 · contract: FR-BLE-02, FR-BLE-07

**BA-03 — Khớp theo MAC, không theo tên.** Một gói chỉ được gán cho cảm biến đã đăng ký nếu MAC trùng. Ghép theo `name` chỉ được phép khi cảm biến đăng ký **chưa có MAC**, và chỉ một lần: sau khi gán, MAC được lưu (BA-01) và không bao giờ bị ghi đè bởi gói khác cùng tên.
- Lý do: hiện một thiết bị phát trùng tên có thể ghi đè MAC của cảm biến thật.
- Việc khớp MAC không phân biệt hoa/thường. Gói cùng tên nhưng MAC khác, khi cảm biến đã có MAC, bị coi là thiết bị lạ (vào discovered, BA-02).
- `[deviation]` — đối soát 4.5.1, Đợt 3; mục tiêu fw 2.3.0 · contract: FR-BLE-02

**BA-04 — Phát hiện offline theo từng cảm biến.** Mỗi cảm biến đã đăng ký có `last_seen_mono_us`. Một bộ kiểm tra chạy mỗi 1 s; khi `now − last_seen > 60 s` lần đầu, post `EVT_DEVICE_OFFLINE_ALERT` (`alert_type = ALERT_SENSOR_OFFLINE`, `device_id`) đúng **một** lần trong mỗi đợt offline và đánh dấu offline; ghi log `[BLE] sensor <id> OFFLINE`. Khi có gói lại → đánh dấu online, post `EVT_DEVICE_ONLINE` *(mới)*, log `[BLE] sensor <id> ONLINE`. Một mục vừa được thêm hoặc vừa nạp từ storage tính là "thấy lần cuối" tại thời điểm thêm/nạp; vì vậy cảm biến đã đăng ký nhưng chưa từng gửi gói nào bị báo offline **60 s sau boot** (hoặc sau khi được thêm). Cảm biến đã bị xoá khỏi danh sách không bao giờ được báo. Ngưỡng 60 s cố định, không phụ thuộc trạng thái Wi-Fi; đồng hồ là bộ đếm đơn điệu `esp_timer_get_time()`.
- Lý do: hiện không module nào post `EVT_DEVICE_OFFLINE_ALERT`; mọi handler fail-safe đăng ký cho sự kiện này không bao giờ chạy.
- `[deviation]` — đối soát 4.5.3, 1.17, 11.1, Đợt 3; mục tiêu fw 2.3.0 · contract: FR-BLE-03

**BA-05 — Không bịa số đo.** Gói không có độ ẩm (và số đo bơm bằng `ble test` không kèm độ ẩm) → `ble_telemetry_t.has_humidity = false` và **không có giá trị độ ẩm thay thế** (không còn 60.0 ở bất kỳ đâu trong đường BLE, kể cả giá trị độ ẩm ban đầu của màn hình). Mọi tầng hiển thị/gửi đi "không có": OLED và serial hiện `--`; JSON `telemetry` bỏ trường `humidity` (hoặc `null`); SD logger ghi là vắng. Rule độ ẩm chỉ dùng số đo có `has_humidity = true`.
- Lý do: hiện gán 60.0 % `valid=true` → rule máy hút ẩm chạy theo số giả.
- `[deviation]` — đối soát 4.5.8 (B3), Đợt 3; mục tiêu fw 2.3.0 · contract: FR-BLE-01, FR-RULE-03

**BA-06 — Lọc gói.** Một cảm biến chỉ sinh `EVT_BLE_DEVICE_DATA` khi (a) đã ≥ 2 s từ lần post trước, **hoặc** (b) nhiệt độ đổi ≥ 0.2 °C, **hoặc** (c) độ ẩm đổi ≥ 0.5 %.
- `[implemented]` (`ble_adapter.c:250–252`)

**BA-07 — Quét thụ động, nhường sóng cho Wi-Fi.** `passive=1`, `filter_duplicates=0` (để nhận beacon lặp lại), `itvl=160` (100 ms), `window=48` (30 ms) = 30 % thời gian vô tuyến. Tạm dừng quét khi SoftAP đang provisioning; chạy lại khi STA kết nối.
- `[implemented]` (`ble_adapter.c:330–335`, `wifi_provisioning.c`)

**BA-08 — Nhịp tim supervisor.** `ble_scan_task` báo nhịp tim mỗi 1 s.
- `[implemented]`

**BA-10 — Không có cảm biến cài cứng.** Lúc boot, danh sách cảm biến chỉ đến từ storage (BA-01). Không có `device_id` hay MAC nào được đăng ký sẵn trong code.
- Lý do: hiện `ble_adapter_init()` đăng ký cứng `sensor_temp_01` (`FA:BB:CC:11:22:33`) và `sensor_hum_01` (`FA:BB:CC:44:55:66`) mỗi lần boot (`ble_adapter.c:382–383`; thấy trên board 13/12/2026). Kết hợp với ghép theo tên (BA-03), thiết bị bất kỳ quảng bá tên `sensor_temp_01` sẽ được nhận làm cảm biến đã đăng ký.
- Kiểm tra: `grep -n 'sensor_temp_01\|sensor_hum_01\|FA:BB:CC' firmware/main/ble_adapter.c` không có kết quả; gateway xuất xưởng có 0 cảm biến đã đăng ký (`ble status`).
- `[deviation]` — mới phát hiện khi đọc serial board, Đợt 3 (cùng BA-01); mục tiêu fw 2.3.0 · contract: FR-BLE-04, FR-BLE-08

**BA-09 — Test hook có đánh dấu.** CLI `ble test [val]` (và `rule test <sensor_id> <val> [valid]`) bơm số đo giả. Số đo này phải mang `source = test` trong event, log và bản tin MQTT, và chỉ được chấp nhận cho `device_id` đã đăng ký.
- `[deviation]` — đối soát 4.5.9, Đợt 3 (ngoài phạm vi v1.3: gắn nhãn `source=test` vẫn mở)

**BA-11 — Luồng discovery → đăng ký; origin `local`/`cloud`.** Đăng ký cảm biến luôn là hành động chủ động của người dùng, ở ba nơi: (1) web cloud (Devices → "Cảm biến phát hiện" → Thêm, hoặc nhập tay) → backend lưu DB và publish retained `gateway/{id}/config/devices` (BE-19); (2) web local của gateway (BA-12); (3) CLI `ble reg <device_id> [mac]`. Mỗi mục có `origin`: `local` (CLI, web local) hoặc `cloud` (từ `config/devices`). Khi gateway nhận `config/devices` (JSON mảng hoặc `{"devices":[...]}`; mỗi mục `device_id`, `mac_address`) → `sensor_registry_apply_cloud_list`:
- mục có trong danh sách → thêm/cập nhật với `origin = cloud`; `mac_address` rỗng mà mục đã có MAC → **giữ** MAC đã có;
- mục `origin = cloud` vắng trong danh sách → bị xoá; danh sách rỗng tường minh → xoá mọi mục `cloud`;
- mục `origin = local` **không bao giờ** bị xoá bởi danh sách cloud;
- payload dài 0 hoặc không hợp lệ → không đổi gì (trả lỗi, không xoá);
- thay đổi được lưu (BA-01) và `origin` còn nguyên sau reboot.
- Lý do: cloud là nguồn sự thật cho cảm biến do nó đẩy xuống, nhưng một cảm biến người dùng đăng ký tại chỗ (có thể lúc offline) không được biến mất chỉ vì danh sách cloud chưa biết nó. Cảm biến đã có trong DB (protocol `ble`) tới gateway qua `config/devices` mà không phải thêm lại sau khi cập nhật firmware.
- `[deviation]` — mục tiêu fw 2.3.0 (Đợt 3) · contract: FR-BLE-06, FR-BLE-08, FR-BE-04

**BA-12 — Đăng ký tại chỗ: web local và CLI.** Trang dashboard local liệt kê cảm biến đã đăng ký và cảm biến phát hiện, và có nút Thêm cho mỗi mục phát hiện; nút gọi một endpoint POST của web server local, đăng ký với `origin = local` và lưu bền. Endpoint đó yêu cầu `X-API-Key` giống mọi endpoint ghi khác của gateway; thiếu hoặc sai key → 401 và không đổi gì. `ble reg <device_id> [mac]` cũng đăng ký với `origin = local` và lưu bền (CFG-01).
- Lý do: người dùng phải đăng ký được khi không có mạng/cloud; đăng ký không cần key sẽ cho người cùng mạng LAN/SoftAP cho cảm biến lạ điều khiển relay.
- `[deviation]` — mục tiêu fw 2.3.0 (Đợt 3) · contract: FR-BLE-08

**BA-13 — Số đo vô lý bị bỏ ngay ở đầu vào (v1.5.0).** Số đo của cảm biến BLE đã đăng ký được coi là vô lý khi nhiệt độ không hữu hạn hoặc ngoài −40..85 °C, hoặc độ ẩm (khi gói có gửi) không hữu hạn hoặc ngoài 0..100 %RH (hai đầu mút là hợp lệ; cùng giới hạn với `website/backend/src/validation/telemetry.js`). Gói như vậy bị bỏ **toàn bộ** trước khi đánh giá rule: không post sự kiện telemetry, không đánh giá rule nào, tự nó không đổi relay nào (kể cả sưởi), không hiển thị, không lưu, không gửi lên cloud như một số đo, không thay giá trị cuối của cảm biến và không làm mới bộ đếm 60 s của sưởi. Gói đó vẫn được tính là "còn thấy" cảm biến (BA-04).
- Lý do: một giá trị như 100 °C hay 150 %RH là lỗi đo, nếu dùng sẽ làm rule đóng/ngắt tải theo số sai.
- Không thuộc điều khoản này: `valid=false` bơm qua CLI `rule test` hoặc API LAN giữ hành vi cũ (RE-04, RC-08).
- `[implemented]` — fw 2.4.2 · contract: FR-BLE-09

**BA-14 — Cảm biến chỉ gửi số vô lý bị đặt FAULTY (v1.5.0).** Khi 60 s trôi qua không có số đo hợp lệ nào (tính từ số hợp lệ cuối, hoặc từ số vô lý đầu tiên nếu chưa từng có số hợp lệ) trong khi số vô lý vẫn đến → cảm biến thành **FAULTY**: log đúng một lần `[BLE] sensor <id> FAULTY`, `ble status` hiện FAULTY, tác động relay giống cảm biến offline (RE-08: `relay_2`, `relay_3` TẮT; `relay_1`, `relay_4` giữ nguyên). Không số đo nào của cảm biến FAULTY được dùng cho tới khi nó gửi số hợp lệ suốt 60 s, không xen số vô lý và không có khoảng trống quá 60 s; khi đó tự được dùng lại, log `[BLE] sensor <id> RECOVERED`. Cảm biến khác không bị ảnh hưởng.
- Lý do: một gói lỗi đơn lẻ không nên làm mất cảm biến, nhưng cảm biến hỏng kéo dài không được tiếp tục điều khiển tải. Yêu cầu 60 s hợp lệ tránh nhảy qua lại giữa lỗi và bình thường.
- Trạng thái chỉ nằm trong RAM: khởi động lại hoặc xoá cảm biến thì mất.
- `[implemented]` — fw 2.4.2 · contract: FR-BLE-10

**BA-15 — Báo cảm biến hay rớt (v1.5.0).** Một lần **rớt** là cảm biến chuyển từ dùng được (đã có số đo được dùng kể từ lần rớt trước) sang offline (BA-04) hoặc FAULTY (BA-14). Khi cảm biến đã đăng ký rớt ít nhất 3 lần trong 60 phút, và ở mỗi lần rớt tiếp theo cách lần trước dưới 60 phút, gateway gửi sự kiện `sensor_unstable` (§9.2). Không có kết nối cloud → báo cáo chờ và được gửi sau khi nối lại, trừ khi lần rớt cuối đã quá 60 phút. Lịch sử rớt chỉ nằm trong RAM.
- Lý do: một cảm biến chập chờn (pin yếu, đặt quá xa) tự hồi phục mỗi lần nên người dùng không biết nếu không được nhắc.
- `[implemented]` — fw 2.4.2 · contract: FR-BLE-11, FR-BE-07

#### 4.5.4 API (`ble_adapter.h`)

```c
// Từ v1.3 (mục tiêu fw 2.3.0): trạng thái đăng ký/discovered/offline nằm trong sensor_registry.h
//   (thuần logic, host-test được): sensor_registry_load/add/remove/is_registered/get_mac,
//   sensor_registry_apply_cloud_list, sensor_registry_resolve, sensor_registry_mark_seen,
//   sensor_registry_poll_offline, sensor_registry_note_discovered, sensor_registry_discovered_json.
//   ble_adapter.c chỉ còn phần NimBLE và các hàm dưới (vỏ mỏng gọi registry).
void ble_adapter_init(void);              // nạp devices (A/B, BA-01), khởi động NimBLE, tạo ble_scan_task
void ble_adapter_register_device(const char *device_id, const char *mac);  // thêm/sửa + lưu file
void ble_adapter_sync_devices_from_json(const cJSON *devices_arr);         // từ cloud, + lưu file
cJSON *ble_adapter_get_devices_json(void);
void ble_adapter_start_scan(void); void ble_adapter_stop_scan(void);
void ble_adapter_pause_scan(void); void ble_adapter_resume_scan(void);
bool ble_adapter_is_scanning(void);
void ble_adapter_print_status(void);
void ble_adapter_inject_test_packet(const char *device_id, float temp, float hum);  // BA-09
```

#### 4.5.5 Verification Contracts — BLE Adapter

**FR-BLE-01 — Giải mã và lọc gói (BA-05, BA-06)**
- **Tier:** host
- **Test:** `test/host/test_ble_parsers.c` gọi hàm parse **thật** tách khỏi `ble_adapter.c` (hiện test chạy bản sao — test: missing, Đợt 0)
- **Preconditions:** build `test/host` (`make -C test/host`).
- **Stimulus / Expected:** gói 0x181A, BTHome v2, `TEMP:` mẫu → đúng nhiệt độ/độ ẩm; gói thiếu độ ẩm (vd `TEMP:`, hoặc BTHome chỉ có nhiệt độ) → `has_humidity=false` và không có giá trị độ ẩm; gói hỏng/ngắn → bị loại; hai gói cách 1 s chênh 0.1 °C → chỉ post một lần; chênh 0.2 °C → post hai lần.
- **Target (sau khi flash):** `ble test 25` (không kèm độ ẩm) → serial và OLED hiện độ ẩm `--`; bản tin `telemetry` không có trường `humidity`.
- **Prohibited:** độ ẩm có giá trị (đặc biệt 60.0) khi gói không chứa độ ẩm; `grep -n '60\.0' firmware/main/ble_adapter.c` không còn giá trị độ ẩm mặc định.
- **Trạng thái:** `[deviation]` — parse thật tách khỏi `ble_adapter.c` ngoài phạm vi v1.3; phần `has_humidity` mục tiêu fw 2.3.0

**FR-BLE-02 — Whitelist và khớp MAC (BA-02, BA-03)**
- **Tier:** host (logic bảng thiết bị) + manual
- **Host — Stimulus / Expected:** `sensor_registry_resolve(mac, name)`: MAC đã đăng ký (hoa hoặc thường) → true và đúng `device_id`; MAC lạ → false; cảm biến có `device_id` X chưa có MAC, gói tên X từ MAC1 → gắn MAC1 và lưu; sau đó gói tên X từ MAC2 → false, MAC của X vẫn là MAC1; `note_discovered` cho MAC lạ → có trong `discovered_json`, tối đa 16 mục (mục cũ nhất bị đẩy ra), MAC đã đăng ký không bao giờ có trong discovered, đăng ký MAC đó thì nó rời discovered.
- **Manual — Preconditions:** một cảm biến đã đăng ký đang chạy; điện thoại có nRF Connect.
- **Stimulus:** (1) điện thoại quảng bá Manufacturer Data `TEMP:35.0` với MAC lạ; (2) điện thoại quảng bá trùng **tên** cảm biến thật.
- **Expected:** (1) không có rule nào kích hoạt; `ble status` liệt kê điện thoại trong mục discovered; (2) MAC của cảm biến thật trong `ble status` không đổi.
- **Prohibited:** relay đổi trạng thái do gói từ thiết bị chưa đăng ký.
- **Trạng thái:** `[deviation]` — mục tiêu fw 2.3.0; phần manual cần cảm biến thật hoặc bộ giả lập BLE của người vận hành: chưa có quan sát thì ghi NOT_VERIFIED, không ghi PASS.

**FR-BLE-03 — Offline theo từng cảm biến (BA-04)**
- **Tier:** target
- **Preconditions:** hai cảm biến A, B đã đăng ký, đều đang gửi.
- **Stimulus:** tháo pin cảm biến A; bấm giờ.
- **Expected:** sau 60–62 s, serial in `[BLE] sensor <A> OFFLINE` đúng một lần; không có dòng tương tự cho B. Lắp pin lại → `[BLE] sensor <A> ONLINE`.
- **Prohibited:** hai dòng OFFLINE liên tiếp cho cùng một đợt offline; báo offline cho cảm biến đã bị xoá.
- **Operator instructions:** 1. Mở serial. 2. Tháo pin A, bấm đồng hồ. 3. Báo thời điểm dòng OFFLINE xuất hiện và các dòng BLE trong 90 s.
- **Host (cùng contract) — Test:** `sensor_registry_poll_offline` với đồng hồ giả (`g_mock_esp_timer_us`): cảm biến được thêm lúc t0 và không bao giờ `mark_seen` → không báo ở t0+59 s, báo đúng một lần ở t0+61 s, không báo lại ở t0+120 s; `mark_seen` → trả true (offline→online), sau đó im 61 s → báo lại đúng một lần; `remove` rồi quá 60 s → không báo.
- **Manual (không cần cảm biến) — Preconditions:** fw ≥ 2.3.0; `ble reg ghost_01 AA:BB:CC:DD:EE:01` (MAC giả). **Stimulus:** `reboot`, mở serial, bấm giờ từ dòng boot. **Expected:** đúng một dòng `[BLE] sensor ghost_01 OFFLINE` ở 60–62 s sau boot. **Operator instructions:** gửi các dòng `[BLE]` trong 90 s đầu sau boot.
- **Trạng thái:** `[deviation]` — mục tiêu fw 2.3.0

**FR-BLE-05 — Cấu hình quét (BA-07, BA-08)**
- **Tier:** target · **Expected:** log boot in `GAP passive scanner active (Coexistence: 30% Duty Cycle, itvl=100ms, win=30ms)`; `status` cho bit BLE trong mask Alive.

**FR-BLE-04 — Danh sách cảm biến còn sau reboot offline (BA-01)**
- **Tier:** manual
- **Stimulus:** tắt router Wi-Fi; rút điện gateway 5 s rồi cắm lại.
- **Expected:** sau boot, `ble status` liệt kê đúng các cảm biến đã đăng ký trước đó; rule theo cảm biến vẫn chạy khi chưa có mạng.
- **Host — Test:** registry với storage giả trong RAM: `add` nhiều mục → `init` (mô phỏng reboot) → `load` → các mục, MAC và `origin` giống hệt; storage rỗng → registry rỗng (gateway xuất xưởng có 0 cảm biến, BA-10); `device_id` rỗng/> 31 ký tự, MAC sai định dạng, MAC trùng `device_id` khác, mục thứ 17 → bị từ chối và không ghi.
- **Operator instructions (manual, không cần cảm biến thật):** 1. `ble reg test_sensor AA:BB:CC:DD:EE:02`, rồi `ble status` thấy mục đó. 2. `reboot`, `ble status` vẫn thấy. 3. Tắt router, rút điện 5 s, cắm lại, `ble status` vẫn thấy. Báo output `ble status` của từng bước.
- **Trạng thái:** `[deviation]` — mục tiêu fw 2.3.0


**FR-BLE-06 — Danh sách cloud và origin (BA-11, ST-07)**
- **Tier:** host
- **Preconditions:** registry rỗng; có mục `local_a` đăng ký bằng `add(..., LOCAL)`.
- **Stimulus / Expected:** `apply_cloud_list({"devices":[{"device_id":"c1","mac_address":"AA:BB:CC:DD:EE:11"},{"device_id":"c2","mac_address":""}]})` → trả 2; `c1`, `c2` là `origin=cloud`, `local_a` còn nguyên. Danh sách mới chỉ còn `c1` với `mac_address` rỗng → `c2` bị xoá, `c1` giữ MAC cũ, `local_a` còn. Danh sách `[]` tường minh → mọi mục cloud bị xoá, `local_a` còn. Đầu vào không hợp lệ (không phải mảng/đối tượng `devices`, null) → trả -1, registry không đổi. Sau `init` + `load`, `origin` của từng mục không đổi.
- **Prohibited:** mục `local` bị xoá bởi danh sách cloud; payload không hợp lệ làm mất mục nào.
- **Trạng thái:** `[deviation]` — mục tiêu fw 2.3.0

**FR-BLE-07 — Topic `ble/discovered` (BA-02, §9.2)**
- **Tier:** target
- **Preconditions:** fw ≥ 2.3.0, MQTT kết nối, đã subscribe `gateway/{id}/ble/discovered`; một thiết bị quảng bá chưa đăng ký (điện thoại/bộ giả lập).
- **Stimulus:** quảng bá `TEMP:35.0` từ MAC lạ trong 130 s.
- **Expected:** có bản tin QoS 1, không retain, một đối tượng `{"mac_address","name","rssi","temperature","format"}` (không có `humidity` vì gói không có); không quá một bản tin mỗi 60 s cho MAC đó; không rule nào kích hoạt.
- **Operator instructions:** 1. `mosquitto_sub` hoặc MQTT client của EMQX vào `gateway/<id>/ble/discovered`. 2. Bật quảng bá 130 s. 3. Báo các bản tin và thời điểm. Không có cảm biến/giả lập → NOT_VERIFIED.
- **Trạng thái:** `[deviation]` · `[hw-check]` — mục tiêu fw 2.3.0

**FR-BLE-08 — Đăng ký tại chỗ: web local và CLI (BA-11, BA-12, BA-10)**
- **Tier:** manual (không cần cảm biến thật cho bước 1–3)
- **Preconditions:** fw ≥ 2.3.0; biết `X-API-Key` của gateway (`config show`).
- **Stimulus / Expected:** (1) `ble status` trên gateway xuất xưởng/sau reset → 0 cảm biến đăng ký, không có `sensor_temp_01`/`sensor_hum_01`. (2) `ble reg cli_01 AA:BB:CC:DD:EE:03` → `ble status` thấy `cli_01` (origin local). (3) POST thêm cảm biến đến endpoint local **không** có `X-API-Key` → 401, danh sách không đổi; có key đúng → 200 và mục mới (origin local) xuất hiện trong `ble status` và trên trang dashboard. (4) Khi có thể: cảm biến bật nguồn → hiện trong "phát hiện" trên dashboard, bấm Thêm → chuyển sang "đã đăng ký" và rời "phát hiện". (5) Đẩy `config/devices` từ cloud → mục `cloud` xuất hiện, mục `local` vẫn còn.
- **Operator instructions:** thực hiện từng bước, báo output `ble status`, mã HTTP của bước 3 và ảnh/ghi chú dashboard của bước 4.
- **Trạng thái:** `[deviation]` · `[hw-check]` cho bước 4 — mục tiêu fw 2.3.0

**FR-BLE-09 — Giới hạn đầu vào (BA-13)**
- **Tier:** host; manual trên board
- **Stimulus / Expected:** `sensor_reading_in_range()` thật: −40 và 85 °C, 0 và 100 %RH → đúng; −40.1, 85.1, −0.1 %RH, 100.1 %RH, NaN, vô cực → sai; gói không có độ ẩm thì độ ẩm bị bỏ qua. `sensor_registry_note_reading()` trả sai cho gói ngoài giới hạn và id không đăng ký.
- **Prohibited:** số vô lý đi vào rule engine, màn hình hoặc telemetry; relay đổi trạng thái vì một số vô lý.
- **Trạng thái:** `[implemented]` — host test; nối dây trong đường BLE kiểm bằng đọc code; board chưa nghiệm thu

**FR-BLE-10 — FAULTY và phục hồi (BA-14)**
- **Tier:** host; manual trên board
- **Stimulus / Expected:** `sensor_registry.c` thật với đồng hồ giả: chỉ số vô lý trong hơn 60 s → `sensor_registry_poll_faulty()` trả cảm biến đúng một lần mỗi đợt; số hợp lệ suốt 60 s không xen số vô lý, không trống quá 60 s → được dùng lại; một số vô lý hoặc khoảng trống quá 60 s giữa chừng làm đếm lại.
- **Prohibited:** FAULTY chỉ vì một gói lỗi; số đo của cảm biến FAULTY được dùng.
- **Trạng thái:** `[implemented]` — host test; board chưa nghiệm thu

**FR-BLE-11 — Đếm lần rớt (BA-15)**
- **Tier:** host; manual trên board
- **Stimulus / Expected:** đồng hồ giả: 2 lần rớt trong 60 phút → không có báo cáo; lần thứ 3 → `sensor_registry_next_unstable()` có `drops`, `last_drop_age_us`; hỏi lại không tiêu thụ báo cáo cho tới `sensor_registry_unstable_reported()`; lần rớt không có số đo được dùng ở giữa không được đếm; xoá cảm biến xoá lịch sử.
- **Trạng thái:** `[implemented]` — host test; đường gửi/gửi lại MQTT kiểm bằng đọc code; board chưa nghiệm thu

---

### 4.6 Module: MQTT Adapter (`mqtt_adapter.h/.c`)

#### 4.6.1 Mô tả
Protocol Adapter phía MQTT — giao tiếp với Backend và các thiết bị MQTT-native. Pattern đối xứng hoàn toàn với BLE Adapter.

#### 4.6.2 Chức năng

**MA-01 — Kết nối TLS + LWT + Xác thực thời gian X.509 (VD-05).** esp-mqtt qua `mqtts://` (CA bundle), user/password; LWT `gateway/{id}/status` = `offline`, QoS 1, retained. Kết nối thành công → publish `online` retained. `[implemented]`
- Bật `CONFIG_MBEDTLS_HAVE_TIME_DATE=y` (`sdkconfig.defaults`). Khi `EVT_WIFI_CONNECTED` xảy ra mà `!rtc_is_valid()`, hoãn `esp_mqtt_client_start()` tối đa **20 s** (`MQTT_NTP_WAIT_TIMEOUT_US`) chờ `EVT_TIME_SYNCED`.
- Nếu NTP đồng bộ kịp trước 20 s: nối MQTTS với kiểm tra ngày giờ X.509 đầy đủ. Nếu quá 20 s (hoặc không tạo được timer): kích hoạt fallback (`s_ntp_fallback_active = true`), vẫn nối MQTTS nhưng `mqtt_crt_verify_cb()` **chặn** mọi cert có `valid_to` trước ngày build (`2026-12-19`, bật cờ `MBEDTLS_X509_BADCERT_EXPIRED`) và chỉ bỏ cờ `MBEDTLS_X509_BADCERT_FUTURE` khi đồng hồ vẫn ở 1970. Khi `EVT_TIME_SYNCED` về sau đó, tắt fallback và khôi phục kiểm tra X.509 đầy đủ.
- Tài khoản MQTT hiện **dùng chung cho mọi gateway** → một gateway bị lộ secret thì đọc/ghi được topic của mọi gateway. Credential riêng từng gateway + ACL trên broker: `[deferred]` (tác động cao; đối soát 1.2, 8.2, 8.9, 12.6).

**MA-02 — Publish không chặn.** Mọi publish từ handler event bus dùng `esp_mqtt_client_enqueue()`; không handler nào gọi `esp_mqtt_client_publish()` (chặn tới khi gửi xong socket).
- `[implemented]` — mọi publish dùng `esp_mqtt_client_enqueue()` (Đợt 2, fw 2.2.0)

**MA-03 — QoS theo loại bản tin.** Số đo định kỳ (`telemetry`, `health`): QoS 0. Sự kiện, ACK, announce, backfill, sync cấu hình: QoS 1.
- Lý do: v1.0 tự mâu thuẫn (§4.6.3 QoS 1, §4.6.8 QoS 0, §9.3 cấm QoS 0); số đo cũ vô giá trị khi đã có số mới, còn sự kiện thì không được mất.
- `[implemented]` — `mqtt_adapter_publish_ex(…, qos, retain)`; telemetry QoS 0 (Đợt 2, fw 2.2.0)

**MA-04 — Khử trùng `command_id` & TTL an toàn (VD-26).** Thực hiện qua module thuần host-testable `mqtt_cmd_guard.{c,h}`:
- **Khử trùng lệnh:** ring buffer **16 slot** (`MQTT_CMD_GUARD_RING_SIZE = 16`). Lệnh trùng `command_id` khi slot đã có ACK (`ack_ready = true`) → phát lại đúng ACK cũ (`MQTT_CMD_VERDICT_REPLAY_ACK`), không thực thi lại. Lệnh trùng khi đang `IN_FLIGHT` < **5 s** (`MQTT_CMD_GUARD_INFLIGHT_WINDOW_MS`) → bỏ qua âm thầm (`MQTT_CMD_VERDICT_DROP_INFLIGHT`). `mqtt_cmd_guard_complete()` bỏ qua sentinel `"cmd-webui"` và ID lạ để thao tác cục bộ không chiếm/đẩy slot MQTT.
- **Kiểm tra hợp lệ:** từ chối bản tin `retained`, thiếu/rỗng `command_id`/`action`/`target_device_id`, hoặc `issued_at`/`timestamp` < `1704067200` (2024-01-01 UTC) → ACK `success=false`, `error_code=2`, `"INVALID_CMD"`.
- **TTL & đồng hồ chưa tin cậy:** `ttl_seconds` kẹp trong `[1, 300]` s (mặc định `60` s), độ lệch tương lai tối đa `300` s (`MQTT_CMD_GUARD_MAX_FUTURE_S`). Khi `rtc_is_valid()` → so với `wall_now_s` (xoá neo cũ). Khi chưa có giờ tin cậy → neo tương đối theo `issued_at` của lệnh hợp lệ đầu tiên và đồng hồ đơn điệu (`mono_now_ms / 1000`), chỉ tiến neo về phía trước trong cửa sổ `300` s. Quá hạn hoặc lệch tương lai > 300 s → ACK `success=false`, `error_code=3`, `"EXPIRED"`, đồng thời lưu ACK vào ring để khử trùng.
- Mã `error_code=3` còn được `relay_controller.c` dùng cho xung đột interlock (RC-01); bảng mã đầy đủ ở §9.2.
- `[implemented]` — `mqtt_cmd_guard.{c,h}` (Đợt 2, fw 2.4.0)

**MA-05 — Announce không chứa bí mật.** `gateway/{id}/announce` (retained) chứa `gateway_id`, `imei`, `mac`, `fw_version`, `reset_reason` — **không** chứa claim PIN dạng rõ. Backend xác thực PIN bằng `claim_pin_hash = SHA-256(pin ‖ imei)` có trong announce.
- Lý do: mọi client có tài khoản MQTT chung đọc được retained announce → đọc được PIN → claim gateway của người khác.
- `[deviation]` — đối soát 4.6.7 (M5b); không làm trong Đợt 2 vì phải sửa backend claim cùng lúc

**MA-06 — Gửi lại cấu hình local chưa đồng bộ.** Sửa rule/lịch trên web local lúc mất mạng → đánh dấu `pending_sync` (lưu cùng file §4.3); khi MQTT kết nối lại → publish `rules/sync` / `schedule/sync` kèm `updated_at`. Backend nhận bản có `updated_at` mới hơn bản đang lưu thì ghi đè, cũ hơn thì bỏ và đẩy bản của mình xuống.
- Lý do: hiện publish thất bại thì nội dung bị bỏ; lần sửa trên web cloud sau đó đè mất thay đổi local.
- `[deviation]` — đối soát 10.3, Đợt 3

**MA-06b — Không xoá retained config như một cơ chế đồng bộ.** Hiện mỗi lần sửa tại chỗ, firmware publish rỗng retained lên `config/schedule` để xoá bản cũ (`mqtt_adapter.c:197–200, 432–435`) → backend khởi động lại sẽ không còn bản retained, và bản trên broker phụ thuộc vào ai ghi sau cùng. Thay bằng MA-06 + CS-03 (`updated_at`, bản mới hơn thắng); gateway không bao giờ ghi vào topic `config/*`. `[deviation]` — Đợt 3

**MA-07 — Lệnh từ cloud.** `device/{did}/command` → `EVT_DEVICE_COMMAND_REQUEST`; kết quả `EVT_COMMAND_RESPONSE` → `device/{did}/command_ack` (QoS 1). `[implemented]`

**MA-08 — Thử kết nối lại** mỗi ~10 s (mặc định esp-mqtt), không dưới 5 s. `[implemented]`. Backoff mũ + jitter của v1.0 chỉ có ý nghĩa với đội thiết bị lớn → bỏ.

**MA-09 — Phiên bản schema & dấu thời gian live telemetry (VD-08, VD-28).** Payload `telemetry` trực tiếp (`uplink.c`) luôn có trường `"v":1`; trường `"ts"` (UTC epoch) **chỉ** gắn khi `rtc_is_valid()` là `true`, bỏ `"ts"` khi đồng hồ chưa tin cậy. Trường `"humidity"` vắng mặt khi không có độ ẩm (BA-05). Backend (`website/backend/src/mqtt/broker.js`) đọc `rawTs = data.ts ?? data.timestamp`, kiểm tra bằng `parseTimestamp`/`checkTimestamp` rồi dùng làm `recordedAt` (từ chối nếu `ts` sai định dạng/ngoài biên); nếu vắng `ts` thì dùng giờ server `now`. Việc tách riêng topic `health` (`uptime_s`, `free_heap`, `largest_free_block`, `ip`, `rtc_valid`, `rssi`): `[deviation]` — đối soát 8.6, Đợt 3.

#### 4.6.3 API

```c
void mqtt_adapter_init(const char *broker_uri, const char *gateway_id,
                       const char *username, const char *password);
bool mqtt_adapter_publish(const char *topic_suffix, const char *payload_json);
// v1.1: thêm tham số qos (MA-03) và chuyển sang esp_mqtt_client_enqueue (MA-02)
bool mqtt_adapter_is_connected(void);
void mqtt_adapter_disconnect(void);
void mqtt_adapter_reconnect(void);
```

#### 4.6.4 MQTT Topics (khớp code; prefix `gateway/{gateway_id}/`)

| Topic | Hướng | QoS | Retain | Nội dung | Trạng thái |
|---|---|:-:|:-:|---|---|
| `status` | GW → cloud | 1 | Có | `online` / `offline` (LWT) | `[implemented]` |
| `announce` | GW → cloud | 1 | Có | định danh + version (MA-05) | `[implemented]`, PIN: `[deviation]` |
| `telemetry` | GW → cloud | 0 (hiện 1) | Không | số đo cảm biến (MA-09) | topic `[implemented]`; QoS 0 và tách health: `[deviation]` |
| `health` | GW → cloud | 0 | Không | sức khoẻ hệ thống | `[deviation]` (mới) |
| `telemetry/batch` | GW → cloud | 1 | Không | backfill từ SD (§4.11) | `[implemented]` |
| `events` | GW → cloud | 1 | Không | relay đổi trạng thái, cutoff, rule; `sensor_unstable` (v1.5.0, BA-15, §9.2) | `[implemented]` |
| `alarm` | GW → cloud | 1 | Không | báo thức reo/snooze/dismiss | `[implemented]` |
| `device/{did}/command_ack` | GW → cloud | 1 | Không | kết quả lệnh | `[implemented]` |
| `schedule/sync`, `rules/sync` | GW → cloud | 1 | Không | sửa cấu hình tại chỗ (MA-06) | `[implemented]`, gửi lại: `[deviation]` |
| `config/ack` | GW → cloud | 1 | Không | kết quả áp cấu hình (§4.7 RE-09) | `[deviation]` (mới) |
| `device/{did}/command` | cloud → GW | 1 | Không | `{command, command_id, ttl_seconds, issued_at}` | `[implemented]`, gồm cả TTL và khử trùng (MA-04, fw 2.4.0) |
| `config/schedule` | cloud → GW | 1 | Có | gộp `{schedules, rules, timezone, ble_sensors}`; `ble_sensors` giữ để tương thích fw ≤ 2.2.1 (ST-07) | `[implemented]` |
| `config/devices` | cloud → GW | 1 | Có | danh sách cảm biến BLE đã đăng ký `{"devices":[{"device_id","mac_address"}],"updated_at"}` (ST-07, BA-11, BE-19); backend xoá retained khi factory reset | `[deviation]` (mới) — mục tiêu fw 2.3.0 |
| `system/unclaim` | cloud → GW | 1 | Không | đổi claim PIN, announce lại | `[implemented]` |
| `system/factory_reset` | GW → cloud | 1 | Không | gateway vừa reset xưởng (WP-07, BE-17) | backend nhận: `[implemented]`; firmware gửi: `[deviation]` |
| `device/{did}/action` | GW → cloud | 1 | Không | rule kích hoạt lệnh relay (`rule_engine.c:812–818`) | `[implemented]` — trùng nội dung với `events`; gộp vào `events` `[deviation]` 🟡 |
| `ble/discovered` | GW → cloud | 1 | Không | một cảm biến lạ `{"mac_address","name","rssi","temperature","humidity"(vắng khi không đo),"format"}`; tối đa 1 lần/60 s mỗi MAC (§4.5 BA-02, §9.2) | `[deviation]` (mới) — mục tiêu fw 2.3.0; backend nhận: BE-18 |

#### 4.6.5 LWT (Last Will and Testament)

```c
esp_mqtt_client_config_t cfg = {
    .broker.address.uri = broker_uri,
    .session.last_will = {
        .topic  = "gateway/{id}/status",
        .msg    = "offline",
        .qos    = 1,
        .retain = 1,  // giữ trên broker để Web App và Backend cập nhật trạng thái
    }
};
```

Khi gateway mất kết nối đột ngột (không kịp gửi "offline"), broker tự publish LWT → Web App hiển thị đúng trạng thái.

#### 4.6.6 Điều khiển Thiết bị từ xa & Phản hồi ACK (Remote Command & ACK Flow)

Khi user bấm nút ON/OFF trên Web App cho một Relay onboard hoặc thiết bị chấp hành, lệnh được chuyển tiếp theo đường:

```
Web App                Backend              MQTT Broker          Gateway (mqtt_adapter)       Relay Controller
  │                      │                     │                      │                              │
  ├─ POST /devices/      │                     │                      │                              │
  │  relay_1/command ───►│                     │                      │                              │
  │  {"command":"ON"}    │── publish ──────────►│                      │                              │
  │                      │  gateway/{id}/device/                      │                              │
  │                      │  relay_1/command    │── deliver ──────────►│                              │
  │                      │  {"command_id":"..",│                      │                              │
  │                      │   "command":"ON"}   │                      │                              │
  │                      │                     │   on_mqtt_command_recv():                           │
  │                      │                     │   ├── malloc(device_command_req_t)                  │
  │                      │                     │   └── post EVT_DEVICE_COMMAND_REQUEST ─────────────►│
  │                      │                     │                      │                              │
  │                      │                     │                      │   relay_controller_set():    │
  │                      │                     │                      │   ├── Thẩm định Interlock    │
  │                      │                     │                      │   ├── Ghi chân GPIO 15 HIGH  │
  │                      │                     │                      │   └── post EVT_COMMAND_RESP ─┤
  │                      │                     │                      │◄─────────────────────────────┘
  │                      │                     │   on_command_response():                            │
  │                      │                     │   └── publish(topic: .../command_ack, QoS 1)        │
  │                      │◄── deliver ─────────│◄─────────────────────┤                              │
  │                      │  (command_ack)      │                      │                              │
  │◄── SSE / WebSocket ──┤                     │                      │                              │
  │    (Cập nhật UI)     │                     │                      │                              │
```

> Lệnh phần cứng chỉ do `relay_controller` thực thi trên 4 relay onboard. Điều khiển thiết bị Wi-Fi phụ trợ qua MQTT và đẩy trạng thái tới Web App qua SSE/WebSocket: `[deferred]` (Web App hiện polling).

#### 4.6.7 Verification Contracts — MQTT Adapter

**FR-MQTT-01 — Mất và có lại broker**
- **Tier:** manual (broker là EMQX Cloud, không tắt được → tắt router thay thế)
- **Stimulus:** tắt router 60 s, bật lại.
- **Expected:** trong ≤ 90 s sau khi mất mạng, web app thấy gateway `offline` (LWT); serial in các lần thử kết nối cách nhau ≥ 5 s; khi có mạng lại, trong ≤ 30 s serial `[MQTT] Connected`, web thấy `online`; relay, rule, BLE chạy bình thường suốt quá trình.
- **Prohibited:** supervisor reboot; `free_heap` giảm > 4 KB sau sự cố.

**FR-MQTT-02 — Dispatcher không bị chặn bởi mạng (MA-02)**
- **Tier:** target
- **Stimulus:** chặn upload của gateway (giới hạn băng thông router hoặc rút dây WAN khi Wi-Fi vẫn còn), đồng thời bấm nút GPIO 4 liên tục và bật/tắt relay từ web local.
- **Expected:** trang OLED đổi trong ≤ 300 ms mỗi lần bấm; relay phản hồi trong ≤ 300 ms.

**FR-MQTT-03 — Lệnh hết hạn & Khử trùng lệnh (MA-04, VD-26)**
- **Tier:** host (`mqtt_cmd_guard`) + manual
- **Preconditions:** Gateway đã kết nối MQTT; một cảm biến/relay (`relay_1`) đang ở trạng thái OFF; `mqtt_cmd_guard` ring rỗng.
- **Stimulus:** (a) Gửi lệnh có `issued_at` cũ 120 s, `ttl_seconds` 30; (b) Gửi 2 lần cùng `command_id` hợp lệ cách nhau 1 s (khi chưa ACK và sau khi đã ACK); (c) Gửi lệnh `retained=true`; (d) Khi `rtc_is_valid()=false` (sau `time invalidate`), gửi lệnh neo `T0`, rồi gửi lệnh `T0 - 120` với `ttl_seconds=30`.
- **Expected observation:** (a) ACK `success=false`, `error_code=3`, `message="EXPIRED"`, relay không đổi; (b) Lần 2 khi đang `IN_FLIGHT` < 5 s bị bỏ qua âm thầm, sau khi có ACK thì phát lại ACK cũ y nguyên và relay chỉ đổi 1 lần; (c) Lệnh retained nhận ACK `error_code=2`, `message="INVALID_CMD"`; (d) Lệnh `T0 - 120` bị từ chối `EXPIRED` dựa trên neo tương đối.
- **Timing / tolerance:** Cửa sổ `IN_FLIGHT` = 5 s ± 100 ms; dung lượng ring = 16 lệnh gần nhất; `ttl_seconds` kẹp `[1, 300]` s; độ lệch tương lai tối đa `300` s.
- **Prohibited outcomes:** Thực thi lặp cùng một `command_id`; thực thi lệnh retained hoặc lệnh hết hạn; thao tác `cmd-webui` chiếm slot làm rớt lịch sử khử trùng MQTT.
- **Operator instructions:**
  1. Gửi lệnh JSON hợp lệ `command_id="cmd-dup-1"` tới `gateway/<gw_id>/device/relay_1/command`, xác nhận relay đổi trạng thái và có ACK.
  2. Gửi lại đúng payload `command_id="cmd-dup-1"`, xác nhận serial log `Duplicate command 'cmd-dup-1'` và nhận ACK cũ mà relay không nháy.
  3. Gửi lệnh `issued_at = now - 120`, `ttl_seconds = 30`, xác nhận ACK có `"error_code":3,"message":"EXPIRED"`.

**FR-MQTT-07 — Live telemetry `v` + `ts` và backend ưu tiên `ts` (VD-08, VD-28)**
- **Tier:** host (C host test `uplink.c` + Jest backend `telemetry_validation.test.js`) + manual
- **Preconditions:** Gateway kết nối MQTT broker; backend đang subscribe `gateway/+/telemetry`.
- **Stimulus:** (a) Khi `rtc_is_valid()=true`, phát sự kiện `EVT_BLE_DEVICE_DATA` (có và không có độ ẩm) và chờ telemetry định kỳ; (b) Gọi `time invalidate` (`rtc_is_valid()=false`), phát sự kiện BLE; (c) Backend nhận bản tin có `"ts"` hợp lệ khác giờ server 30 s, và một bản tin có `"ts"` sai kiểu/ngoài biên.
- **Expected observation:** (a) Mọi payload trực tiếp đều có `"v":1` và `"ts":<epoch_utc>`; không có `"humidity"` khi `!has_humidity`; (b) Payload vẫn có `"v":1` nhưng **vắng** trường `"ts"`; (c) Backend lưu `recordedAt` đúng bằng `"ts"` hợp lệ; từ chối và log cảnh báo nếu `"ts"` không hợp lệ; dùng `now` nếu vắng `"ts"`.
- **Timing / tolerance:** Payload BLE ≤ 256 byte, payload định kỳ ≤ 288 byte, không cắt cụt JSON; `ts` BLE chấp nhận `>= 1704067200`.
- **Prohibited outcomes:** Bịa `"humidity":60`, gửi `"ts"` khi `!rtc_is_valid()`, hoặc backend bỏ qua `"ts"` hợp lệ và ghi đè bằng `now`.
- **Operator instructions:**
  1. Subscribe `gateway/<gw_id>/telemetry` bằng MQTTX, xác nhận bản tin định kỳ và BLE có `"v":1` và `"ts"` khớp UTC hiện tại.
  2. Chạy `time invalidate` trên Serial CLI, đợi bản tin tiếp theo, xác nhận `"v":1` còn và `"ts"` đã bị bỏ.
  3. Chạy `time sync` để khôi phục RTC.

**FR-MQTT-09 — Xác thực thời gian X.509 & chờ NTP tối đa 20 s (VD-05)**
- **Tier:** target / manual
- **Preconditions:** Firmware bật `CONFIG_MBEDTLS_HAVE_TIME_DATE=y`; gateway có cấu hình Wi-Fi.
- **Stimulus:** (a) Chạy `time invalidate` rồi `reboot` trong khi router vẫn có NTP; (b) Chặn UDP port 123 (NTP) trên router, chạy `time invalidate` rồi `reboot`; (c) Thử kết nối broker/server dùng cert có `valid_to` trước `2026-12-19` khi đang fallback.
- **Expected observation:** (a) Serial log `[MQTT-TIME] Clock untrusted: deferring MQTTS up to 20s for NTP...`, sau khi NTP xong log `Clock synced via NTP/RTC; starting MQTTS with full X.509 time verification`; (b) Đúng sau 20 s log `[MQTT-TIME] FALLBACK: NTP timeout after 20s! Starting MQTTS with build-floor cert check` và vẫn kết nối thành công; (c) Cert có `valid_to` trước ngày build bị từ chối với `MBEDTLS_X509_BADCERT_EXPIRED`.
- **Timing / tolerance:** Thời gian chờ NTP tối đa: 20 s ± 1 s.
- **Prohibited outcomes:** Treo offline vĩnh viễn khi mất NTP; chấp nhận chứng chỉ đã hết hạn trước ngày build firmware.
- **Operator instructions:**
  1. Mở Serial Monitor 115200 baud, gõ `time invalidate` rồi `reboot`.
  2. Trường hợp chặn NTP: bấm đồng hồ, xác nhận sau ~20 s xuất hiện log `FALLBACK: NTP timeout after 20s!` và tiếp theo `[MQTT] Connected to broker`.
  3. Mở lại NTP, xác nhận log `[MQTT-TIME] NTP recovered: fallback disabled`.

**FR-MQTT-06 — Lệnh cloud và thử lại (MA-07, MA-08)**
- **Tier:** manual · **Stimulus:** bật relay_4 từ web cloud; sau đó tắt router 30 s.
- **Expected:** relay đổi trạng thái trong ≤ 2 s kể từ lúc bấm, web hiện ACK; khi mất mạng, khoảng cách giữa các dòng log thử kết nối lại trong khoảng 5–15 s.

**FR-MQTT-04 — Announce không có PIN (MA-05)**
- **Tier:** manual
- **Stimulus:** dùng MQTT client (vd MQTTX) đăng nhập tài khoản của gateway, subscribe `gateway/+/announce`.
- **Expected:** bản tin retained không chứa chuỗi PIN đang hiện trên OLED.

---

### 4.7 Module: Rule Engine (`rule_engine.h/.c`)

#### 4.7.1 Mô tả
Đánh giá rule "NẾU số đo của cảm biến X vượt/dưới ngưỡng THÌ gửi lệnh tới relay Y" hoàn toàn tại chỗ, không cần mạng. Rule Engine chỉ **yêu cầu**; mọi kiểm tra an toàn nằm ở `relay_controller` (§4.10) và áp dụng như nhau cho mọi nguồn lệnh. Báo thức không thuộc module này.

#### 4.7.2 Mô hình rule

```c
typedef enum { METRIC_TEMPERATURE, METRIC_HUMIDITY } rule_metric_t;   // mới
typedef struct {
    int      id;
    char     sensor_device_id[32];   // khớp CHÍNH XÁC device_id của cảm biến đã đăng ký
    rule_metric_t metric;            // mới, bắt buộc
    rule_condition_type_t condition_type;  // SENSOR_GT | SENSOR_LT
    float    threshold;
    float    hysteresis;             // mặc định 1.5 (nhiệt độ) / 2.0 (độ ẩm)
    uint32_t cooldown_s;             // mặc định 60, chỉ chiều BẬT
    char     target_device_id[32];   // relay_1..relay_4 hoặc alias
    char     action_command[16];     // "ON" | "OFF"
    bool     enabled;
    // trạng thái nội bộ (monotonic)
    bool     current_state;
    int64_t  last_triggered_mono_us, lockout_until_mono_us;
} automation_rule_t;
```

Giới hạn: `MAX_RULES = 16`.

#### 4.7.3 Chức năng

**RE-01 — Nạp rule; không có thì rỗng.** Lúc boot và khi có `EVT_CONFIG_UPDATED_FROM_CLOUD` (cờ `CONFIG_TYPE_RULES`), nạp từ storage (§4.3 ST-03). Không có bản hợp lệ → **danh sách rule rỗng**. Firmware không bao giờ tự tạo rule.
- Lý do: hiện `rule_engine_init()` và `rule_engine_reload_rules()` gọi `load_default_rules()` khi đọc file thất bại → sau khi file hỏng hoặc SPIFFS bị format, thiết bị tự có rule "bật sưởi khi < 22 °C" mà người dùng không tạo. Cùng nguyên tắc Q6.
- `[implemented]` — bỏ `load_default_rules()`; host test Suite 5 (Đợt 2, fw 2.2.0)

**RE-02 — Rule khai báo rõ đại lượng.** Mỗi rule có `metric` bắt buộc, giá trị `temperature` hoặc `humidity` (khoá JSON `"metric"` trong `rules.json`, `config/schedule` `rules[]` và `rules/sync`; trường `automation_rule_t.metric`). Rule chỉ được đánh giá với số đo từ cảm biến có `device_id` **trùng chính xác** `sensor_device_id`, dùng đúng đại lượng `metric`: `temperature` → nhiệt độ; `humidity` → độ ẩm, và chỉ khi `has_humidity=true`. Số đo không có đại lượng đó → rule bỏ qua số đo này. Giá trị `metric` lạ → rule đó không được nạp (và theo RE-09 bị từ chối). Các phép đoán theo chuỗi `"temp"`, `"hum"`, `relay_3` không còn ảnh hưởng tới việc khớp cảm biến hay chọn đại lượng.
- Lý do: hiện đại lượng được đoán từ tên (`"hum"`, `"dehum"`, `relay_3`), và rule ghép với **mọi** cảm biến có `"temp"` trong tên → ý nghĩa rule phụ thuộc vào cách đặt tên.
- **Di trú:** rule cũ không có `metric` (file `rules.json` cũ hoặc payload cloud cũ) được suy ra **một lần** lúc nạp (target chuẩn hoá là `relay_3` hoặc `sensor_device_id` chứa `hum` → humidity, còn lại → temperature) rồi file rules được ghi lại có `metric`. Sau di trú, quy tắc đoán theo tên bị xoá khỏi code. Backend áp cùng phép suy ra cho hàng rule có `metric` null khi gửi xuống gateway (BE-19); API tạo/sửa rule từ chối thiếu `metric` bằng HTTP 400.
- `[deviation]` — đối soát 4.7.4 (B3), Đợt 3; mục tiêu fw 2.3.0 · contract: FR-RULE-03, FR-RULE-08, FR-BE-05

**RE-03 — Hysteresis, kích hoạt cạnh, cooldown.**
- `SENSOR_GT`: BẬT khi `v ≥ threshold` và `current_state=false` và đã qua cooldown; TẮT khi `v ≤ threshold − hysteresis` và `current_state=true`.
- `SENSOR_LT`: BẬT khi `v ≤ threshold`; TẮT khi `v ≥ threshold + hysteresis`.
- Trong vùng đệm không phát lệnh. Chỉ phát lệnh khi trạng thái logic đổi. Cooldown chỉ áp cho chiều BẬT; lệnh TẮT không bao giờ bị trì hoãn.
- **v1.5.0:** hai gạch đầu dòng trên mô tả rule có lệnh `ON`: khi điều kiện kết thúc, rule đó vẫn post `OFF` với lý do `RULE_HYSTERESIS_RELEASE`. Rule có lệnh `OFF` (không phân biệt hoa/thường) post `OFF` khi điều kiện thành đúng và **không post gì** khi điều kiện kết thúc; sau đó có thể kích hoạt lại. Rule lệnh `OFF` không đồng bộ `current_state` theo trạng thái relay (ngoại lệ của RE-06). Lý do: một rule "tắt" không được phép tự sinh thêm lệnh lúc điều kiện hết. `[implemented]` — fw 2.4.2 · contract: FR-RULE-09
- `[implemented]` — test: `test/host/test_rule_engine.c` (biên dịch `rule_engine.c` thật)

**RE-04 — Số đo không hợp lệ.** `valid=false` → không đánh giá rule nào; post `EVT_SENSOR_VALUE_INVALID` (relay controller xử lý theo §4.10 RC-08/RC-09).
- **Sửa v1.5.0:** số đo BLE ngoài giới hạn **không còn** sinh `valid=false` — nó bị bỏ trước khi tới rule engine (§4.5 BA-13), nên tự nó không cắt sưởi; giới hạn 60 s (RC-08, BA-14) áp dụng. `valid=false` bơm qua CLI `rule test` hoặc API LAN không đổi.
- `[implemented]`

**RE-05 — Manual override 30 phút (Q1).** Khi relay đổi trạng thái với lý do `MANUAL_CMD` (web, cloud, CLI, nút):
- lệnh tay BẬT → mọi rule cùng target bỏ qua relay đó trong 30 phút (`RULE_MANUAL_OVERRIDE_US`);
- lệnh tay TẮT một relay đang được rule giữ BẬT → cũng override 30 phút;
- relay bị tắt vì lý do an toàn (`SAFETY_CUTOFF`, `SENSOR_OFFLINE`, `COOLING_OVERRIDE`, `EMERGENCY_SHUTDOWN`) → xoá override.
- Override **không** miễn trừ bất kỳ giới hạn nào của §4.10 (max-ON, lockout, fail-safe cảm biến, interlock).
- Lý do: người dùng bấm tay thì kỳ vọng thiết bị nghe theo; nếu rule tắt ngay sau đó, người dùng sẽ thấy thiết bị "tự ý".
- `[implemented]` (`rule_engine.c:845–885`) · test: missing

**RE-06 — Đồng bộ trạng thái.** Khi nhận `EVT_RELAY_STATE_CHANGED` không phải `MANUAL_CMD`, `current_state` của mọi rule cùng target được gán bằng trạng thái thật của relay.
- `[implemented]`

**RE-07 — Lockout 300 s sau sự cố.** Relay tắt vì `SAFETY_CUTOFF` hoặc `SENSOR_OFFLINE` → rule cùng target không phát lệnh BẬT trong 300 s (song song với RC-05).
- `[implemented]`

**RE-08 — Phản ứng khi cảm biến offline.** Khi nhận `EVT_DEVICE_OFFLINE_ALERT` cho cảm biến X: chỉ các rule có `sensor_device_id = X` (trùng chính xác), đang `current_state=true`, và có target `relay_2` hoặc `relay_3` → post lệnh TẮT relay đó với lý do `SENSOR_OFFLINE`. Rule trên `relay_1`/`relay_4`, rule không đang kích hoạt, và rule của cảm biến khác → không post gì (bảng §4.10.2). Các rule bị ảnh hưởng giữ RE-07: không phát lệnh BẬT trong 300 s sau cảnh báo, sau đó đánh giá bình thường. Phần chặn phía relay (`relay_controller.c`: RC-07, RC-08, RC-09, timeout sưởi theo cảm biến) **không** thuộc v1.3 — xem các yêu cầu đó, `[deferred]` tới Đợt R.
- `[deviation]` — handler có, nhưng nguồn phát sự kiện chưa có ở fw 2.2.1 (§4.5 BA-04); đối soát 4.7.3, Đợt 3; mục tiêu fw 2.3.0 (phần rule) · contract: FR-RULE-05

**RE-09 — Vượt giới hạn thì từ chối, không cắt âm thầm.** Cấu hình có > 16 rule, hoặc rule không hợp lệ (thiếu `metric`, target không tồn tại, ngưỡng không phải số) → **toàn bộ** cấu hình rule mới bị từ chối, giữ cấu hình cũ, báo lỗi lên cloud (`gateway/{id}/config/ack`, `success=false`, lý do).
- Lý do: hiện rule thứ 17 trở đi bị bỏ âm thầm; người dùng tưởng rule đang chạy.
- `[deviation]` — đối soát 13.3, Đợt 3

**RE-12 — Gateway từ chối rule mâu thuẫn (v1.5.0).** Hai rule mâu thuẫn khi cả hai đang bật, cùng cảm biến, cùng đại lượng, cùng relay (bí danh relay tính là chính relay) và vùng kích hoạt giao nhau: `GT t` kích hoạt ở `v ≥ t`, `LT t` ở `v ≤ t`, tính cả đầu mút, **bất kể lệnh ON/OFF** và không xét hysteresis. `rule_engine_add_rule()` (web LAN và CLI dùng) từ chối rule mới, sửa hoặc bật lại như vậy: trả `false`, không đổi, không lưu, không publish gì. `POST /api/rules` trả `409` kèm thông báo tiếng Việt nêu rule đang mâu thuẫn, trang LAN hiện thông báo đó thay cho thông báo thành công; CLI `rule add` in lỗi thay vì OK. Rule không mâu thuẫn với chính nó (cùng id); rule đang tắt không mâu thuẫn. Rule nạp từ storage hoặc do cloud đẩy xuống được áp nguyên trạng, kể cả khi mâu thuẫn.
- Lý do: ví dụ "trên 28 °C bật quạt" và "dưới 30 °C tắt quạt" cùng đúng trong khoảng 28..30 °C, hệ thống không có cách xử lý nhất quán. Chặn lúc tạo, không đợi tới lúc gặp.
- Hệ quả: với mỗi (cảm biến, đại lượng, relay) chỉ có tối đa một rule "trên" và một rule "dưới" đang bật. Rule trên cảm biến, đại lượng hoặc relay khác nhau không bao giờ bị từ chối, kể cả quạt và sưởi cùng ON (khi chạy vẫn theo interlock §4.10).
- `[implemented]` — fw 2.4.2 · contract: FR-RULE-10

**RE-10 — Telemetry từ thiết bị MQTT.** `[deferred]` (§15).

**RE-11 — Automation theo lịch.** `EVT_SCHEDULE_AUTOMATION_TRIGGERED` → post `EVT_RULE_ACTION_REQUEST` cho target của lịch, nguồn `SCHEDULE`.
- `[implemented]`

#### 4.7.4 Verification Contracts — Rule Engine

**FR-RULE-01 — Hysteresis và cạnh (RE-03)**
- **Tier:** host · **Test:** `test/host/test_rule_engine.c` (có thật, chạy `rule_engine.c` thật)
- **Preconditions:** rule A: `sensor_temp_01`, temperature, GT 30.0, hyst 1.5 → `relay_1` ON. Rule B: `sensor_temp_01`, temperature, LT 22.0, hyst 1.5 → `relay_2` ON.
- **Stimulus / Expected:** 29.5 → không lệnh; 30.2 → A BẬT; 30.1, 29.8 → không lệnh; 28.4 → A TẮT. 23.0 → không; 21.8 → B BẬT; 22.1 → không; 23.6 → B TẮT.
- **Prohibited:** hai lệnh BẬT liên tiếp cho cùng rule mà không có TẮT ở giữa.

**FR-RULE-02 — Manual override (RE-05)**
- **Tier:** host — test: missing
- **Stimulus / Expected:** rule A đang không kích hoạt; phát `EVT_RELAY_STATE_CHANGED(relay_1, ON, MANUAL_CMD)`; bơm 25 °C (thấp hơn ngưỡng tắt) → **không** có lệnh TẮT trong 30 phút (đồng hồ giả); tại 30 phút + 1 s bơm 25 °C → rule đánh giá lại bình thường. Phát `relay_1 OFF SAFETY_CUTOFF` trong lúc override → override bị xoá.

**FR-RULE-03 — Đúng cảm biến, đúng đại lượng (RE-02)**
- **Tier:** host — test: missing (viết trong Đợt 3, chạy `rule_engine.c` thật)
- **Preconditions:** rule H: `sensor_A`, `metric=humidity`, GT 70, target `relay_3` ON. Rule T: `sensor_temp_01`, `metric=temperature`, GT 30, target `relay_1` ON.
- **Stimulus / Expected:** số đo `sensor_temp_B` (tên chứa "temp") với độ ẩm 90 % → **không** lệnh; số đo `sensor_A` có `has_humidity=false` (nhiệt độ bất kỳ) → không lệnh; `sensor_A` `has_humidity=true`, 80 % → lệnh BẬT `relay_3`; số đo `sensor_temp_01_extra` 35 °C (tên chứa tên rule nhưng không trùng chính xác) → không lệnh cho rule T; `sensor_temp_01` 35 °C → BẬT `relay_1`. JSON rule có `"metric":"pressure"` → rule không được nạp.
- **Prohibited:** rule độ ẩm chạy theo số đo không có độ ẩm; khớp cảm biến theo chuỗi con.
- **Trạng thái:** `[deviation]` — mục tiêu fw 2.3.0

**FR-RULE-04 — Không tự sinh rule (RE-01)**
- **Tier:** host — test: missing
- **Stimulus / Expected:** storage trả "không có bản hợp lệ" → `rule_count == 0`; không có lần ghi storage nào.

**FR-RULE-05 — Offline (RE-08)**
- **Tier:** host — test: missing
- **Preconditions:** rule B (`sensor_temp_01`, LT 22.0 → `relay_2` ON) đang BẬT; rule C (`sensor_temp_01` → `relay_1`) đang BẬT; rule D (`sensor_hum_01`, humidity → `relay_3`) đang BẬT; rule E (`sensor_other` → `relay_2`) đang BẬT.
- **Stimulus / Expected:** phát `EVT_DEVICE_OFFLINE_ALERT(sensor_temp_01)` → đúng một lệnh TẮT `relay_2` lý do `SENSOR_OFFLINE` (rule B); không lệnh cho C (relay_1), D, E; trong 300 s bơm 18 °C → không lệnh BẬT từ B; sau 301 s bơm 18 °C → B đánh giá bình thường. Rule trên `relay_3` của chính cảm biến offline (D'): lệnh TẮT `relay_3` lý do `SENSOR_OFFLINE`.
- **Prohibited:** lệnh TẮT cho rule không đang kích hoạt hoặc của cảm biến khác; bất kỳ kiểm tra nào phía `relay_controller.c` được tính vào contract này.
- **Trạng thái:** `[deviation]` — mục tiêu fw 2.3.0 (phần rule)

**FR-RULE-07 — Đồng bộ trạng thái, lockout, lịch (RE-06, RE-07, RE-11)**
- **Tier:** host — một phần có trong `test_rule_engine.c`; phần còn lại test: missing
- **Stimulus / Expected:** (a) `EVT_RELAY_STATE_CHANGED(relay_1, ON, RULE_TRIGGER)` → `current_state=true` cho mọi rule target relay_1; (b) `relay_2 OFF SAFETY_CUTOFF` → rule sưởi không phát BẬT trong 300 s, phát được ở 301 s; (c) `EVT_SCHEDULE_AUTOMATION_TRIGGERED(relay_4, ON)` → đúng một `EVT_RULE_ACTION_REQUEST(relay_4, ON)`.

**FR-RULE-08 — Suy ra `metric` một lần cho rule cũ (RE-02)**
- **Tier:** host — test: missing (Đợt 3)
- **Preconditions:** `rules.json` kiểu cũ, không có `metric`: rule 1 `sensor_temp_01` → `relay_1`; rule 2 `sensor_hum_01` → `relay_2`; rule 3 `sensor_x` → `relay_3`; rule 4 đã có `"metric":"humidity"` với `sensor_temp_09`.
- **Stimulus / Expected:** nạp → metric lần lượt temperature, humidity (tên chứa `hum`), humidity (target `relay_3`), humidity (giữ nguyên, không bị suy ra lại); file rules được ghi lại và **mọi** rule trong đó có `"metric"`; nạp lần hai → không suy ra lại, không ghi lại thêm (nội dung không đổi).
- **Prohibited:** quy tắc đoán theo tên còn được gọi ở bất kỳ đường đánh giá rule nào sau khi nạp.
- **Trạng thái:** `[deviation]` — mục tiêu fw 2.3.0

**FR-RULE-09 — Rule lệnh OFF (RE-03, v1.5.0)**
- **Tier:** host, chạy `rule_engine.c` thật
- **Stimulus / Expected:** rule `GT 28 → relay_1 OFF` (lệnh viết hoa hoặc thường): 29 °C → đúng một lệnh OFF; 20 °C → không lệnh nào; 29 °C sau cooldown → lại một lệnh OFF. Rule lệnh `ON` vẫn post OFF lý do `RULE_HYSTERESIS_RELEASE` khi điều kiện kết thúc.
- **Trạng thái:** `[implemented]` — host test

**FR-RULE-10 — Rule mâu thuẫn trên gateway (RE-12)**
- **Tier:** host, chạy `rule_engine.c` thật; đọc code cho web LAN và CLI
- **Stimulus / Expected:** đã có `GT 28 → relay_1 ON`: thêm `LT 30 → relay_1 OFF` → `rule_engine_add_rule` trả `false`, danh sách không đổi, `rule_engine_find_conflict` trả id rule cũ; dùng bí danh của relay_1 → cũng bị từ chối; `LT 28` (chạm đầu mút) → từ chối; `LT 27.9` → nhận; khác cảm biến, đại lượng hoặc relay → nhận; rule đang tắt → nhận; sửa chính rule cũ (cùng id) → nhận.
- **Prohibited:** rule bị từ chối được lưu hoặc publish.
- **Trạng thái:** `[implemented]` — host test và đọc code; trang LAN trên board chưa nghiệm thu

**FR-RULE-06 — Từ chối cấu hình vượt giới hạn (RE-09)**
- **Tier:** host — test: missing
- **Stimulus / Expected:** áp cấu hình 17 rule → trả lỗi, danh sách cũ giữ nguyên.

---

### 4.8 Module: Scheduler (`scheduler.h/.c`)

#### 4.8.1 Mô tả
Nạp lịch từ storage (§4.3, tối đa `MAX_SCHEDULE_ENTRIES = 16`), kiểm tra mỗi 5 s, đối chiếu với giờ RTC. Xử lý CẢ HAI loại: automation (→ rule engine) và alarm (→ display). Chạy hoàn toàn offline.

#### 4.8.2 Chức năng

| ID | Chức năng | Mô tả |
|---|---|---|
| SC-01 | Poll mỗi 5s, detect đổi phút | Không dùng `vTaskDelay(60000)` — tránh trôi. `[implemented]` |
| SC-02 | Chống bắn trùng | Mỗi phút chỉ trigger 1 lần. `[implemented]` (`scheduler.c:~693`) |
| SC-03 | Trigger automation | type="automation" → `EVT_SCHEDULE_AUTOMATION_TRIGGERED`. `[implemented]` |
| SC-04 | Trigger alarm | type="alarm" → `EVT_SCHEDULE_ALARM_TRIGGERED`. `[implemented]` |
| SC-05 | Reload schedule | `EVT_CONFIG_UPDATED_FROM_CLOUD` (cờ `CONFIG_TYPE_SCHEDULE`). `[implemented]`; ghi file theo §4.3 ST-02 `[deviation]` |
| SC-06 | Khóa khi giờ không tin cậy | `rtc_is_valid() == false` → không trigger gì. `[implemented]` (`scheduler.c:690`), nhưng phụ thuộc §4.2 RTC-02/03 (`[deviation]`) |
| SC-07 | Bù **báo thức** khi giờ nhảy tới | Giờ nhảy tới ≤ 15 phút (NTP chỉnh, đặt tay) → báo thức bị lỡ trong khoảng đó reo **một** lần. **Không** bù lịch automation (bật tải trễ có thể không mong muốn). `[deferred]` — đối soát 4.8.2 |
| SC-08 | Snooze 9 phút | Nằm ở `display.c` (`display_snooze_alarm(9)`), không phải scheduler. `[implemented]` |
| SC-09 | Không reo lịch quá khứ lúc boot | `[implemented]` |
| SC-10 | Vượt giới hạn thì từ chối | > 16 lịch hoặc lịch không hợp lệ → từ chối cả cấu hình, giữ cũ, báo lỗi lên cloud (như §4.7 RE-09). `[deviation]` — Đợt 3 |
| SC-11 | Lịch một lần đã chạy | Firmware so khớp theo ngày nên không chạy lại; việc tự đặt `enabled=false` `[deferred]` |

#### 4.8.3 API

```c
void scheduler_init(void);
// Hành vi: Register handler EVT_CONFIG_UPDATED_FROM_CLOUD
//          Tạo scheduler_task (Core 0, priority 4, stack 4096)

void scheduler_reload(void);
// Hành vi: nạp lại lịch từ storage (§4.3) vào RAM.

// Snooze/dismiss nằm ở display.c: display_snooze_alarm(int minutes), display_dismiss_alarm()
```

#### 4.8.4 Schedule Entry & Active Alarm Data Model

```c
typedef struct {
    int  id;
    char type[16];           // "automation" | "alarm" | "personal_event"
    int  hour;               // 0-23
    int  minute;             // 0-59
    bool repeat_days[7];     // [CN, T2, T3, T4, T5, T6, T7] — cho lịch lặp
    char one_time_date[11];  // "YYYY-MM-DD" hoặc rỗng "" — cho sự kiện 1 lần
    bool enabled;

    // Cho automation:
    char target_device_id[32];
    char action_command[32];

    // Cho alarm/personal_event:
    char title[64];          // VD: "Dậy đi học"
    bool buzzer;             // bật buzzer khi trigger?
} schedule_entry_t;

// Runtime state cho báo thức đang hoạt động hoặc tạm hoãn (Snooze)
typedef struct {
    int      schedule_id;
    bool     is_active;
    bool     is_snoozed;
    uint32_t snooze_until_epoch; // Epoch thời điểm chuông reo lại sau Snooze
} active_alarm_runtime_t;
```

> **One-time vs Recurring:**
> - Nếu `one_time_date` khác rỗng (VD: "2026-08-20"): scheduler so khớp **ngày cụ thể** + giờ:phút. (Tự đặt `enabled=false` sau khi chạy: `[deferred]`.)
> - Nếu `one_time_date` rỗng: scheduler so khớp **thứ trong tuần** qua `repeat_days[]` như cũ.
> - Hai kiểu này **không cùng tồn tại** trong 1 entry — nếu có `one_time_date` thì `repeat_days` bị bỏ qua.

#### 4.8.5 Scheduler Task Flow & Các cơ chế bảo vệ

```
scheduler_task (vòng lặp vô hạn)
    │
    loop:
    │
    ├── 1. Kiểm tra rtc_is_valid():
    │     ├── false? ──► Log warning "[SCHED] RTC invalid, skipping trigger", vTaskDelay(5000ms), goto loop
    │     └── true  ──► Tiếp tục (Nếu vừa chuyển sang true lúc boot: last_checked_ts = rtc_get_time(), NO retroactive ring)
    │
    ├── 2. Kiểm tra Alarm đang Snooze:
    │     └── Nếu có alarm đang is_snoozed VÀ now >= snooze_until_epoch:
    │           ├── is_snoozed = false, is_active = true
    │           └── post EVT_SCHEDULE_ALARM_TRIGGERED (Reo chuông lại sau 9 phút)
    │
    ├── 3. (SC-07, [deferred]) Nếu giờ nhảy tới ≤ 15 phút: bù báo thức bị lỡ, không bù automation
    │
    ├── 4. now = rtc_get_time()
    ├── localtime_r(&now, &t)
    ├── cur_min = t.tm_hour * 60 + t.tm_min
    │
    ├── cur_min == s_last_triggered_minute?
    │     ├── YES → bỏ qua (đã xử lý phút này rồi)
    │     └── NO  → phút MỚI
    │           ├── s_last_triggered_minute = cur_min
    │           └── check_and_trigger(&t)
    │                 │
    │                 ├── Duyệt entries[]:
    │                 │     ├── entry.enabled == false? ──► skip
    │                 │     ├── entry.hour != t.tm_hour || entry.minute != t.tm_min? ──► skip
    │                 │     │
    │                 ├── Khớp ngày/thứ (one-time vs repeat):
    │                 │     ├── Khớp! ──► Phát EVT_SCHEDULE_AUTOMATION_TRIGGERED hoặc EVT_SCHEDULE_ALARM_TRIGGERED
    │                 │     └── Không khớp ──► skip
    │                 └── tiếp entry sau
    │
    ├── vTaskDelay(5000ms)  ← poll ngắn, không drift
    └── goto loop
```

#### 4.8.6 Verification Contract — Scheduler

**Verification Contract — FR-SCHED-01: Kiểm tra lịch biểu, Chống bắn trùng, Snooze +9m & RTC Guard**
- **Tier:** host
- **Test:** `test/host/test_scheduler.c` biên dịch `scheduler.c` thật — test: missing (`test_scheduler_snooze.c` hiện có chạy bản sao logic; đối soát 4.8.4). Bước 4 (snooze) thuộc `display.c`.
- **Preconditions:** Nạp lịch biểu gồm 1 automation lúc 07:00 (Bật đèn phòng) và 1 báo thức lúc 06:30 (Dậy đi học).
- **Stimulus:**
  1. Giả lập `rtc_is_valid() == false` lúc boot: Đồng hồ chạy qua 06:30 và 07:00.
  2. Bật `rtc_is_valid() == true` tại mốc 07:15: Kiểm tra xem các sự kiện 06:30 và 07:00 có bị reo bù giật lùi không.
  3. Cho đồng hồ chạy từ 06:29:50 đến 06:30:10 (kích hoạt báo thức 06:30).
  4. Bấm Snooze Nút 1 (+9 phút): Đồng hồ chạy tiếp từ 06:30 đến 06:39:10.
- **Expected:**
  1. Khi RTC chưa hợp lệ: Tuyệt đối không phát sinh sự kiện `EVT_SCHEDULE_*`.
  2. No Retroactive Ring: Khi boot tại 07:15, các sự kiện trong quá khứ không bị kích hoạt reo nhầm.
  3. Đúng mốc 06:30, phát sinh đúng 1 sự kiện `EVT_SCHEDULE_ALARM_TRIGGERED`. Trong suốt phút 06:30 không lặp lại (Rollover Guard).
  4. Khi Snooze: Còi dừng kêu; tại đúng mốc 06:39 (+9m), chuông báo thức tự động reo lại lần 2 chính xác.
- **Timing / tolerance:** Sai số kích hoạt trong vòng $\le 5\text{s}$ so với đầu phút (do chu kỳ poll 5s).
- **Prohibited:** Báo thức reo khi RTC chưa có giờ hợp lệ; reo bù sự kiện đã qua lúc boot; bắn trùng nhiều lần trong cùng một phút; quên chuông sau khi Snooze.
- **Operator instructions:**
  1. `make -C test/host` — các case RTC Guard, Rollover Guard, No Retroactive Ring PASS.

---

### 4.9 Module: Display (`display.h/.c`)

#### 4.9.1 Mô tả
OLED SSD1327 + nút bấm + buzzer. Module hiển thị dữ liệu từ hệ thống và tiếp nhận ngắt nút bấm chuyển trang / tắt hoãn báo thức.

#### 4.9.2 Chức năng

| ID | Chức năng | Mô tả |
|---|---|---|
| DI-01 | Hiển thị các màn hình luân phiên | Clock/Temp ↔ Upcoming Event ↔ Device Status (kèm icon trạng thái SoftAP/STA) `[implemented]` — 4 trang, chuyển bằng nút (không tự luân phiên) |
| DI-02 | Auto-refresh clock mỗi giây | `display_task` gọi `display_render()` trực tiếp `[implemented]` |
| DI-03 | Chuyển màn hình khi bấm nút | Handler `EVT_BUTTON_SCREEN_NEXT` (Nút 2 / GPIO 4) `[implemented]` |
| DI-04 | Hiển thị báo thức + bật buzzer | Handler `EVT_SCHEDULE_ALARM_TRIGGERED` `[implemented]` |
| DI-05 | Tắt / Snooze báo thức | Xử lý Direct-to-Task ISR, tắt buzzer và post `EVT_BUTTON_ALARM_STOP` `[implemented]` |
| DI-06 | Cập nhật khi module khác yêu cầu | Handler `EVT_DISPLAY_UPDATE_REQUEST` `[implemented]` |
| DI-07 | Hiển thị màn hình Provisioning | Tự động kích hoạt khi chưa có Wi-Fi Station hoặc sau Wi-Fi reset: hiển thị SSID `SmartClock-Setup`, **mật khẩu SoftAP riêng của máy** (Q2, §4.4 WP-02), IP 192.168.4.1; khi mở bằng GPIO 7 hiện số phút còn lại. Mật khẩu người dùng tự đặt hiện `(user-set)`. `[implemented]` (Đợt 2, fw 2.2.0) |
| DI-08 | Nhãn số đo cũ (v1.5.0) | Khi cảm biến có số đo đang hiển thị bị offline (im > 60 s) hoặc FAULTY (BA-14), trang đồng hồ/môi trường **giữ số hợp lệ cuối** và hiện nhãn `! NO SIGNAL` (mất tín hiệu) hoặc `! SENSOR FAULT` (cảm biến lỗi); nhãn mất khi có số đo được dùng tiếp theo của bất kỳ cảm biến nào. Số vô lý không bao giờ được hiện. Trạng thái của cảm biến không phải cảm biến đang hiển thị không thêm nhãn. Trước số đo hợp lệ đầu tiên sau boot vẫn hiện `--`. Khi đang có nhãn, telemetry định kỳ của gateway không gửi số cũ như số đang đo. Lý do: số cũ không có nhãn bị hiểu là số hiện tại. `[implemented]` — fw 2.4.2 |

#### 4.9.3 Màn hình OLED

```
Screen 0: CLOCK_TEMP               Screen 1: UPCOMING_EVENT
┌────────────────────┐             ┌────────────────────┐
│    14:52   28.5°C  │             │  Sắp tới:          │
│  Thứ 5, 14/08/2026 │             │  ⏰ 15:30 Bật đèn  │
│                    │             │  🔔 06:30 Dậy học   │
│  ● Wi-Fi  ● MQTT  │             │                    │
└────────────────────┘             └────────────────────┘

Screen 2: DEVICE_STATUS             Screen PROVISIONING (Chưa có Wi-Fi):
┌────────────────────┐             ┌────────────────────┐
│  Thiết bị:         │             │   ⚙️ WI-FI SETUP   │
│  💡 Đèn phòng  ON  │             │ AP: SmartClock-Setup│
│  🌡 Sensor    28.5°│             │ Pass: <riêng máy>  │
│  🔌 Quạt     OFF  │             │ IP: 192.168.4.1    │
└────────────────────┘             └────────────────────┘

Screen ALARM (overlay):
┌────────────────────┐
│    ⚠️ BÁO THỨC     │
│                    │
│    06:30           │
│   Dậy đi học       │
│  [Bấm nút tắt]    │
└────────────────────┘
```

#### 4.9.4 Nút bấm GPIO & Trải nghiệm người dùng (UX)

Hệ thống trang bị 2 nút bấm vật lý với hành vi phân định rõ ràng giữa lúc bình thường và lúc chuông báo thức đang kêu:

| Nút bấm | Chân GPIO | Hành vi khi chuông báo thức đang kêu | Hành vi khi hoạt động bình thường |
|---|:---:|---|---|
| **Nút 1 (`BTN_BOOT`)** | **GPIO 0** | **Nhấn < 2 s: SNOOZE 9 phút** (`display_snooze_alarm(9)`).<br>**Giữ ≥ 2 s: TẮT CHUÔNG.**<br>Giữ nút khi chuông reo không bao giờ kích hoạt Wi-Fi reset. `[implemented]` | **Giữ ≥ 5 s: reset xưởng** (§4.4 WP-07). `[deviation]` (phạm vi xoá và reboot chưa đúng) |
| **Nút 2 (`BTN_SCREEN_NEXT`)** | **GPIO 4** | **Nhấn nhanh (< 500ms): TẮT CHUÔNG NGAY (DISMISS)**<br>Còi tắt ngay lập tức, tắt chuông triệt để, OLED trở về màn hình chính, post `EVT_BUTTON_ALARM_STOP`. | **Nhấn nhanh (< 500ms): Chuyển màn hình OLED**<br>Nút active-HIGH. Luân phiên 4 trang: 1/4 đồng hồ + nhiệt/ẩm, 2/4 lịch sắp tới, 3/4 trạng thái relay, 4/4 ghép nối cloud (IMEI + claim PIN). `[implemented]` |

> **Ưu điểm thiết kế chống nhầm lẫn:**
> - Tắt chuông hoàn toàn chỉ cần 1 cú click nhanh (< 500ms) vào Nút 2 (`GPIO 4`), khớp tuyệt đối với tiêu chí nghiệm thu **M13** và **UC-04**.
> - Không yêu cầu giữ nút 2 giây để tắt chuông, triệt tiêu hoàn toàn rủi ro người dùng ngủ ngáy giữ quá 5 giây làm vô tình xóa cấu hình Wi-Fi!

#### 4.9.5 Xử lý Tắt và Hoãn Báo Thức (Tuân thủ Event Bus Backbone)

Toàn bộ quy trình phản hồi nút bấm tuân thủ nghiêm ngặt kiến trúc bất đồng bộ không gây nghẽn:

```c
// display.c — Phản hồi ngắt nút bấm (Direct-to-Task Notification):
void display_handle_alarm_button_press(bool is_dismiss) {
    if (!s_alarm_active) return;
    
    // 1. Tắt ngay còi buzzer phần cứng (< 50ms)
    buzzer_stop();
    
    if (is_dismiss) {
        // Tắt chuông hoàn toàn (Nút 2)
        s_alarm_active = false;
        display_dismiss_alarm();  // display.c
    } else {
        // Hoãn báo thức +9 phút (Nút 1)
        s_alarm_active = false;
        display_snooze_alarm(9);  // display.c
    }
    
    // 2. Post sự kiện lên Event Bus để sd_log_task ghi audit log và uplink_task gửi MQTT
    event_bus_post(EVT_BUTTON_ALARM_STOP, NULL, 0, false);
}
```
*Không gọi trực tiếp hàm I/O storage, đảm bảo phân tách rõ ràng trách nhiệm giữa các module.*

#### 4.9.6 Hardware Interface

| Thành phần | Chip/Type | Giao tiếp | Ghi chú |
|---|---|---|---|
| OLED | SSD1327 (MSP1503) | I2C0 (dùng chung DS3231) | 128x128 grayscale 4-bit, driver tự viết trong `display.c` |
| Buzzer | Active buzzer | GPIO 5, mức số, active-LOW | Cho báo thức |
| Nút bấm | Mechanical switch | GPIO + ngắt cạnh xuống | Có debounce phần cứng hoặc software |

#### 4.9.7 Verification Contracts — Display & User Interaction

**Verification Contract — FR-DISP-01: Phản hồi nút bấm ngắt còi báo thức < 500ms & Khóa an toàn nút Reset**
- **Tier:** target
- **Preconditions:** Gateway đang trong trạng thái kích hoạt báo thức (`s_alarm_active == true`, còi buzzer kêu ngắt quãng 2.7kHz, màn hình OLED SSD1327 hiển thị overlay `ALARM`).
- **Stimulus:**
  1. Nhấn Nút 1 (`BTN_BOOT` / GPIO 0) nhanh < 2 giây.
  2. Kích hoạt báo thức lại, sau đó nhấn Nút 2 (`BTN_SCREEN_NEXT` / GPIO 4) nhanh < 500ms.
  3. Cố tình nhấn giữ Nút 1 (`BTN_BOOT` / GPIO 0) quá 5 giây trong lúc chuông đang reo (kỳ vọng: tại mốc 2 s chuông tắt hẳn).
- **Expected:**
  1. Khi nhấn Nút 1 (GPIO 0): Còi buzzer ngừng kêu ngay lập tức; màn hình OLED hiển thị `SNOOZE 9m`; Scheduler tự động dời chuông sau 9 phút. Cấu hình Wi-Fi NVS không bị xóa.
  2. Khi nhấn Nút 2 (GPIO 4): Direct-to-Task Notification (`vTaskNotifyGiveFromISR`) gửi thẳng đến `display_task`, còi buzzer tắt hoàn toàn trong thời gian $\le 500\text{ms}$; OLED trở về màn hình chính; ghi bản tin nhật ký `alarm_stopped`.
  3. Khi giữ Nút 1 $\ge 5\text{s}$ lúc chuông đang reo: Tại mốc 2 s chuông tắt hẳn (dismiss); không có Wi-Fi reset.
- **Timing / tolerance:** Thời gian trễ từ thời điểm nhấn Nút 2 đến khi còi câm $\le 500\text{ms}$ (đáp ứng nghiệm thu M13 và UC-04).
- **Prohibited:** Nút bấm bị lag/đơ do Event Bus bị đầy; người dùng bấm tắt chuông nhưng vô tình xóa Wi-Fi; còi tiếp tục kêu sau khi bấm nút.
- **Operator instructions:**
  1. Dùng lệnh CLI đặt báo thức thử: `schedule add 99 alarm 12:00 Test`.
  2. Đặt giờ giả lập hoặc đợi chuông reo: xác nhận còi kêu và OLED hiển thị overlay ALARM.
  3. Khi chuông kêu, nhấn giữ Nút 1 trong 6 giây. Xác nhận còi tắt hẳn tại mốc 2 s, cấu hình Wi-Fi vẫn nguyên vẹn.
  4. Bấm Nút 2 (GPIO 4): Xác nhận còi tắt tức thì, màn hình hiển thị bình thường.

**Verification Contract — FR-DISP-02: Màn hình OLED Provisioning & Prompt khi chưa kết nối Wi-Fi**
- **Tier:** target
- **Preconditions:** Gateway ở trạng thái chưa cấu hình Wi-Fi (`wifi_provisioning_is_configured() == false`) hoặc mất kết nối Wi-Fi Station (`s_is_connected == false`).
- **Stimulus:**
  1. Cấp nguồn Gateway khi NVS chưa có Wi-Fi hoặc sau khi vừa Factory Reset.
  2. Bấm Nút 2 (`BTN_SCREEN_NEXT` / GPIO 4) để luân chuyển màn hình.
  3. Nhập Wi-Fi hợp lệ qua Captive Portal để Station kết nối thành công.
- **Expected:**
  1. Ngay khi boot chưa có Wi-Fi, màn hình OLED tự động hiển thị trang Provisioning:
     * Dòng tiêu đề: `WI-FI SETUP`
     * Thông số SoftAP: SSID `SmartClock-Setup`, Pass = mật khẩu riêng của máy (8+ ký tự)
     * Hướng dẫn truy cập: `192.168.4.1`
  2. Khi bấm Nút 2: Màn hình cho phép chuyển luân phiên sang xem `CLOCK/TEMP` hoặc `DEVICE STATUS`, nhưng biểu tượng mạng hiển thị rõ `◐ AP` (SoftAP đang chờ cấu hình).
  3. Khi Wi-Fi Station kết nối thành công (`EVT_WIFI_CONNECTED`): Màn hình OLED tự động thoát trang Provisioning, chuyển sang màn hình chính `CLOCK/TEMP` với biểu tượng Wi-Fi sáng `● OK`.
- **Timing / tolerance:** Thời gian chuyển đổi giao diện khi nhận sự kiện mạng $\le 300\text{ms}$.
- **Prohibited:** Màn hình để trống (blank screen) khi chưa có mạng; không hiển thị mật khẩu SoftAP khiến người dùng không biết cách kết nối; đơ giao diện khi bấm nút chuyển trang.
- **Operator instructions:**
  1. Reset cấu hình Wi-Fi bằng cách giữ nút BOOT 5s.
  2. Quan sát màn hình OLED SSD1327: xác nhận xuất hiện giao diện `WI-FI SETUP` với đầy đủ SSID, mật khẩu riêng của máy (giống nhau qua các lần reset), IP `192.168.4.1`.
  3. Bấm Nút 2 để kiểm tra luân chuyển trang mượt mà.
  4. Kết nối Wi-Fi cho Gateway qua điện thoại và kiểm tra màn hình OLED tự động chuyển sang hiển thị đồng hồ bình thường.

**Verification Contract — FR-DISP-03: Giữ số đo cuối kèm nhãn (DI-08)**
- **Tier:** target (kiểm bằng đọc code `display.c`, `uplink.c`; chưa có host test)
- **Preconditions:** một cảm biến thử đang được hiển thị, có số hợp lệ.
- **Stimulus / Expected:** (1) gửi số vô lý hơn 60 s → số cũ còn nguyên, có nhãn lỗi; (2) sau khi phục hồi, ngừng phát hơn 60 s → số cũ còn nguyên, có nhãn mất tín hiệu; (3) phát lại → nhãn mất.
- **Prohibited:** số vô lý xuất hiện trên màn hình; telemetry định kỳ gửi số cũ khi đang có nhãn.
- **Trạng thái:** `[implemented]` — đọc code; OLED trên board chưa nghiệm thu (`[hw-check]`)

---

### 4.10 Module: Bộ Điều Khiển Relay & Cơ Cấu Chấp Hành (`relay_controller.h/.c`)

> **Q9 — Treo:** relay chưa lắp trên board (13/12/2026). Các `[deviation]` của §4.10 vẫn đúng, nhưng sửa code và kiểm thử trên tải thuộc **Đợt R**, làm sau khi lắp relay. `FR-RELAY-02`, `RC-13`, `BOOT-01` chờ phần cứng. Test host `FR-RELAY-01` (không cần phần cứng) có thể làm sớm.

#### 4.10.1 Mô tả
Quản lý trực tiếp 4 kênh Relay vật lý trên bo mạch (GPIO 15, 16, 17, 18). Tiếp nhận các yêu cầu điều khiển từ Rule Engine, Scheduler, Web Dashboard hoặc MQTT Cloud Downlink; bắt buộc thi hành cơ chế **Khóa liên động an toàn phần cứng (Interlocking)**, bảo vệ chống cháy nổ nhiệt và sinh phản hồi ACK (`command_ack_t`).

#### 4.10.2 Bảng phân bổ kênh, Định danh chuẩn & Ma trận an toàn Fail-Safe (Monotonic Clock)

| Kênh Relay | Chân GPIO | Tên định danh chuẩn | Tên định danh tương thích (Alias) | Tải điều khiển | Giới hạn bật liên tục (`RELAY_n_MAX_ON_SEC`) | Khi cảm biến giám sát mất > 60 s / báo `valid=false` |
|---|:---:|---|---|---|:---:|---|
| **RELAY_1** | **GPIO 15** | `relay_1` | `fan_01`, `fan_relay_01` | Quạt làm mát | 4 giờ (14 400 s) | Giữ nguyên (làm mát không gây nguy hiểm); vẫn chịu giới hạn 4 giờ |
| **RELAY_2** | **GPIO 16** | `relay_2` | `heater_01`, `heater_relay_01` | Máy sưởi | **30 phút (1 800 s)** | **TẮT ngay** + lockout 300 s |
| **RELAY_3** | **GPIO 17** | `relay_3` | `dehum_01`, `dehumidifier_01` | Máy hút ẩm (máy nén) | 60 phút (3 600 s) | **TẮT** (Q7) — dwell 180 s áp dụng như bình thường |
| **RELAY_4** | **GPIO 18** | `relay_4` | `aux_01`, `light_01` | Đèn / phụ trợ | Không giới hạn | Giữ nguyên |

*Mọi thời gian bảo vệ (max-ON, lockout 300 s, dwell 180 s, chống rung 1 s) đo bằng `esp_timer_get_time()` (monotonic). Đổi giờ dân dụng, NTP, múi giờ không ảnh hưởng.*

**Cảm biến giám sát (guard sensor) của một relay** — định nghĩa dùng cho mọi điều khoản fail-safe:
- Là tập các cảm biến **đã đăng ký** (§4.5) được tham chiếu bởi các rule **đang bật** có `target` là relay đó.
- Nếu tập này rỗng (relay chỉ được điều khiển bằng tay hoặc lịch): là tập mọi cảm biến đã đăng ký có đo nhiệt độ (với relay 2) hoặc độ ẩm (với relay 3).
- Một cảm biến **tươi** khi có số đo hợp lệ trong 60 s gần nhất.

#### 4.10.3 Khóa liên động an toàn (Interlocking), Ưu tiên giải nhiệt & Khóa chu kỳ ngắn

**RC-01 — Interlock quạt/sưởi.** `relay_1` và `relay_2` không bao giờ cùng BẬT.
- Lệnh BẬT sưởi khi quạt đang BẬT → **từ chối**, ACK `success=false`, `error_code=3` (`ERR_RELAY_INTERLOCK_CONFLICT`). Quạt giữ nguyên.
- Lệnh BẬT quạt khi sưởi đang BẬT → tắt sưởi trước (lý do `COOLING_OVERRIDE`, kích hoạt lockout 300 s), rồi bật quạt. Lý do: làm mát luôn an toàn hơn sưởi.
- `[implemented]` — `relay_controller.c` · test: missing (test hiện có chạy bản sao logic, đối soát 4.10.5)

**RC-02 — Lệnh TẮT không bao giờ thất bại.** Lệnh TẮT (mọi nguồn, mọi relay) hạ GPIO xuống LOW **trước** mọi kiểm tra, khoá hay chờ đợi. Không có điều kiện nào (mutex bận, dwell, lockout, interlock, chống rung) được phép làm lệnh TẮT trả lỗi hoặc trễ quá 50 ms.
- Lý do: hiện tại lệnh TẮT có thể bị bỏ khi mutex bận 100 ms → sưởi có thể không tắt khi cần.
- `[deviation]` — đối soát 4.10.2 (M2), Đợt 2

**RC-03 — Dwell máy nén 180 s.** Sau khi `relay_3` TẮT, lệnh BẬT `relay_3` trong 180 s bị từ chối, ACK `error_code=4` (`ERR_RELAY_DWELL_LOCKED`). Chỉ áp dụng relay 3.
- `[implemented]` · test: missing

**RC-04 — Chống rung relay 1 và 4.** Hai lần **BẬT** liên tiếp cùng relay cách nhau < 1 s → lần sau bị từ chối (`error_code=6`, `ERR_RELAY_DEBOUNCE`). Không áp dụng cho lệnh TẮT (RC-02).
- Lý do: `TOGGLE` liên tục từ web/cloud có thể đóng cắt tiếp điểm nhanh tùy ý.
- `[deviation]` — đối soát 4.10.3, Đợt 2

**RC-05 — Lockout sưởi 300 s.** Sau khi `relay_2` bị tắt vì `SAFETY_CUTOFF`, `SENSOR_OFFLINE` hoặc `COOLING_OVERRIDE`, mọi lệnh BẬT `relay_2` (kể cả lệnh tay) bị từ chối trong 300 s, ACK `error_code=5` (`ERR_RELAY_LOCKOUT_ACTIVE`).
- `[implemented]` · test: missing

**RC-06 — Lockout còn hiệu lực sau reboot.** Thời điểm hết lockout được lưu NVS (dưới dạng số giây còn lại, ghi lúc kích hoạt); sau reboot, lockout còn lại được khôi phục. Mất điện quá thời gian lockout thì không còn lockout.
- Lý do: hiện lockout chỉ ở RAM; một lần reboot do supervisor (thường xảy ra đúng lúc hệ thống có sự cố) xoá lockout.
- `[deviation]` — đối soát 4.10.6, Đợt 2

#### 4.10.4 Fail-safe theo cảm biến

**RC-07 — Không bật sưởi khi không có cảm biến tươi.** Lệnh BẬT `relay_2` (mọi nguồn) bị từ chối nếu không có cảm biến giám sát nào tươi; ACK `error_code=7` (`ERR_RELAY_NO_SENSOR`).
- Lý do: hiện tại nếu từ lúc boot chưa có cảm biến nào gửi dữ liệu thì bộ đếm 60 s không chạy (`s_last_valid_sensor_time == 0`), sưởi có thể chạy 30 phút không có phản hồi nhiệt độ.
- `[deviation]` — mới phát hiện khi viết v1.1, Đợt 3

**RC-08 — Cắt sưởi khi mất cảm biến.** Khi `relay_2` đang BẬT và **không còn cảm biến giám sát nào tươi**, hoặc một cảm biến giám sát gửi `valid=false` → `relay_2` TẮT trong ≤ 1 s, lý do `SENSOR_OFFLINE`, kích hoạt RC-05.
- Lý do: hiện code dùng "bất kỳ cảm biến nào" — cảm biến ở phòng khác vẫn chạy thì sưởi không bao giờ bị cắt.
- **Sửa v1.5.0:** số đo BLE ngoài giới hạn (§4.5 BA-13) **không** còn là `valid=false` và tự nó không cắt sưởi; nó chỉ không làm mới bộ đếm, nên giới hạn 60 s áp dụng như khi cảm biến im lặng (sau 60 s: FAULTY, BA-14). `valid=false` bơm qua CLI `rule test` hoặc API LAN vẫn cắt như cũ. Phần sửa này: `[implemented]` — fw 2.4.2 (host test, đọc code; board chưa nghiệm thu); phần còn lại của RC-08 giữ nhãn dưới đây.
- `[deviation]` — đối soát 4.10.4 (M3), phụ thuộc §4.5 BA-04, Đợt 3

**RC-09 — Cắt máy hút ẩm khi mất cảm biến.** Như RC-08 cho `relay_3` với cảm biến giám sát độ ẩm (Q7). Không kích hoạt lockout 300 s; dwell 180 s vẫn áp dụng.
- `[deviation]` — đối soát 11.2, Đợt 3

**RC-10 — Giới hạn bật liên tục.** Relay BẬT liên tục quá `RELAY_n_MAX_ON_SEC` (bảng 4.10.2) → TẮT, lý do `SAFETY_CUTOFF`. Áp dụng cho mọi nguồn lệnh, kể cả lệnh tay đang trong manual override (Q1).
- `[implemented]` · test: missing

**RC-11 — Đồng bộ Rule Engine.** Mọi lần relay đổi trạng thái đều phát `EVT_RELAY_STATE_CHANGED` (`relay_id`, `state`, `reason`, `monotonic_time_us`). Rule Engine dùng sự kiện này để cập nhật trạng thái nội bộ (§4.7).
- `[implemented]` · contract: điều kiện Prohibited của FR-RELAY-01

#### 4.10.5 Phần cứng & khởi động

**RC-12 — Relay LOW từ trước khi có Event Bus.** `relay_gpio_init()` là bước 2 của boot (§4.14): GPIO 15–18 output LOW, bật pull-down nội (~45 kΩ). Không có yêu cầu giữ trạng thái relay qua reset (`gpio_hold_en` bị cấm, xem §11.3).
- `[implemented]`

**RC-13 — Mức tích cực của module relay.** Module relay phải là **active-HIGH**: chân điều khiển LOW hoặc thả nổi (chip đang reset) → relay NHẢ.
- Lý do: nhiều module bán sẵn là active-LOW; với loại đó relay sẽ đóng khi chip reset.
- `[hw-check]` — đối soát 1.12. Contract thủ công FR-RELAY-02.

#### 4.10.6 C API (`relay_controller.h`)

```c
void relay_gpio_init(void);                 // Boot bước 2: GPIO 15..18 LOW, pull-down nội
void relay_controller_init(void);           // Boot bước 4: đăng ký handler, mutex, timer an toàn 1 s
esp_err_t relay_controller_set_state(const char *target_id, bool state,
                                     const char *cmd_id, const char *source);
bool relay_controller_get_state(int relay_id);          // 1..4
uint32_t relay_controller_get_on_duration(int relay_id);// giây BẬT liên tục
void relay_controller_emergency_shutdown_all(void);     // 4 relay LOW
```

Lệnh `device_command_req_t` hỗ trợ `ON`/`TURN_ON`, `OFF`/`TURN_OFF`, `TOGGLE`; action khác → ACK `error_code=2`.

Mã lỗi ACK: 2 = action không hỗ trợ, 3 = interlock, 4 = dwell, 5 = lockout, 6 = chống rung *(mới)*, 7 = không có cảm biến tươi *(mới)*.

#### 4.10.7 Verification Contract — Relay Controller

**FR-RELAY-01 — Logic an toàn relay (RC-01…RC-11)**
- **Tier:** host
- **Test:** `test/host/test_relay_controller.c` biên dịch `firmware/main/relay_controller.c` **thật**, stub `gpio_set_level` (ghi lại mức), `esp_timer_get_time` (đồng hồ điều khiển được), event bus (ghi lại sự kiện). — test: missing (Đợt 0)
- **Preconditions:** 4 relay LOW; đồng hồ giả = 0; một cảm biến giám sát nhiệt độ và một độ ẩm đã đăng ký.
- **Stimulus và Expected** (mỗi dòng một test case):

| # | Stimulus | Expected | Điều khoản |
|---|---|---|---|
| 1 | Quạt BẬT; lệnh BẬT sưởi | ACK code 3; quạt vẫn BẬT; sưởi LOW | RC-01 |
| 2 | Sưởi BẬT; lệnh BẬT quạt | Sưởi LOW (lý do `COOLING_OVERRIDE`) **trước khi** quạt HIGH; lockout 300 s bắt đầu | RC-01, RC-05 |
| 3 | Giữ mutex từ "task khác"; lệnh TẮT sưởi | GPIO 16 LOW trong ≤ 50 ms; không trả lỗi | RC-02 |
| 4 | Tắt relay 3; sau 5 s lệnh BẬT | ACK code 4; sau 180 s lệnh BẬT được chấp nhận | RC-03 |
| 5 | BẬT quạt, TẮT, BẬT lại sau 0.5 s | ACK code 6; sau 1 s được chấp nhận | RC-04 |
| 6 | Sưởi bị `SAFETY_CUTOFF`; lệnh tay BẬT sau 10 s; sau 301 s | Lần đầu code 5; lần sau chấp nhận | RC-05 |
| 7 | Lockout đang còn 200 s; mô phỏng reboot (gọi lại init với NVS giả) | Lệnh BẬT sưởi bị từ chối code 5 tới hết 200 s | RC-06 |
| 8 | Không có cảm biến nào gửi dữ liệu; lệnh BẬT sưởi | ACK code 7; sưởi LOW | RC-07 |
| 9 | Sưởi BẬT; cảm biến giám sát im lặng 61 s, cảm biến **không** giám sát vẫn gửi | Sưởi LOW trong ≤ 1 s sau mốc 60 s, lý do `SENSOR_OFFLINE` | RC-08 |
| 10 | Máy hút ẩm BẬT; cảm biến độ ẩm giám sát im lặng 61 s | Relay 3 LOW, lý do `SENSOR_OFFLINE` | RC-09 |
| 11 | Sưởi BẬT bằng lệnh tay; chạy 1 801 s | Sưởi LOW, `SAFETY_CUTOFF` | RC-10 |

- **Prohibited:** relay 1 và 2 cùng HIGH ở bất kỳ bước nào; lệnh TẮT trả lỗi; relay đổi trạng thái mà không có `EVT_RELAY_STATE_CHANGED`.
- **Lệnh chạy:** `make -C test/host` — mọi case PASS.

**FR-RELAY-02 — Relay nhả khi chip reset (RC-12, RC-13)**
- **Tier:** manual
- **Preconditions:** board đang chạy, tải (hoặc đèn báo trên module relay) quan sát được.
- **Stimulus:** bật quạt (relay 1) và đèn (relay 4) từ web; nhấn **giữ** nút RESET 3 s; thả ra.
- **Expected:** trong lúc giữ RESET cả 4 relay NHẢ; sau khi thả, trong suốt quá trình boot cho tới khi log `[BOOT]` cuối cùng xuất hiện, không relay nào đóng.
- **Prohibited:** bất kỳ relay nào đóng (kể cả chớp) trong lúc giữ RESET hoặc lúc boot.
- **Operator instructions:**
  1. Mở web app, bật Quạt và Đèn, xác nhận hai đèn báo trên module relay sáng.
  2. Nhấn và giữ nút RESET trên board 3 giây, nhìn đèn báo relay.
  3. Thả nút, tiếp tục nhìn đèn báo tới khi OLED hiện đồng hồ.
  4. Báo lại: các đèn báo tắt ngay khi nhấn hay không; có chớp lên lúc boot hay không.

---

### 4.11 Module: SD Card Storage & Store-and-Forward Queue (`sd_logger.h/.c`)

#### 4.11.1 Mô tả
Chịu trách nhiệm toàn bộ thao tác I/O với thẻ nhớ MicroSD qua chuẩn SPI và hệ thống tệp FATFS (`esp_vfs_fat_sdspi_mount`). Module hoạt động hoàn toàn bất đồng bộ thông qua `sd_log_task` trên Core 1, tiếp nhận bản tin qua `s_sd_log_queue` (16 slots) để đảm bảo không làm nghẽn các tác vụ thời gian thực. Cung cấp chức năng ghi log lịch sử, log sự cố (crash log) và cơ chế bộ đệm ngoại tuyến FIFO (**Store-and-Forward**) giúp dữ liệu không bị thất thoát khi mất kết nối mạng dài ngày.

#### 4.11.2 Cấu trúc thư mục thẻ nhớ SD
```
/sdcard/
├── config.json                 # Cấu hình tại chỗ (Config Manager tự nạp khi boot)
├── data/
│   ├── telemetry/
│   │   └── YYYY-MM-DD.csv      # Telemetry cảm biến theo ngày: timestamp,device_id,val,valid
│   └── sync_queue.bin          # File nhị phân FIFO lưu trữ bản tin chưa gửi lên Cloud
└── logs/
    ├── system_YYYY-MM.log      # [deferred]
    └── crash.log               # SD-05: một dòng mỗi lần boot sau reset bất thường
```

#### 4.11.3 Cơ chế Store-and-Forward Sync Queue (`sync_queue.bin`) & Circular Ring Buffer

- **Định dạng file nhị phân:** Cung cấp định dạng byte packing cố định đảm bảo đồng nhất 100% giữa ESP32 (Xtensa 32-bit) và Host test (x86_64 GCC):
  ```c
  typedef struct __attribute__((packed)) {
      uint32_t magic;          // 0x53594E43 ("SYNC")
      uint32_t write_offset;   // Con trỏ vị trí byte ghi tiếp theo
      uint32_t read_offset;    // Con trỏ vị trí byte đã gửi thành công lên server
      uint32_t total_records;  // Tổng số bản ghi tích lũy
      uint32_t unacked_count;  // Số bản ghi đang chờ gửi
      uint32_t crc32;          // Checksum bảo vệ header
  } sync_queue_header_t;       // Kích thước chuẩn cố định: đúng 24 bytes

  _Static_assert(sizeof(sync_queue_header_t) == 24, "sync_queue_header_t must be exactly 24 bytes");

  // Cấu trúc bản ghi nhị phân mở rộng cố định 172 bytes (chuẩn "<IBBH32s128sI" khớp test_sync_queue.py):
  typedef struct __attribute__((packed)) {
      uint32_t timestamp;      // 4 bytes: Unix epoch timestamp
      uint8_t  record_type;    // 1 byte: 0x01=telemetry, 0x02=event_log, 0x03=command_ack
      uint8_t  flags;          // 1 byte: bit 0: QoS1, bit 1: compressed
      uint16_t payload_len;    // 2 bytes: chiều dài dữ liệu chuỗi trong payload (1..128)
      char     device_id[32];  // 32 bytes: Device ID hoặc target device ID (null-terminated)
      char     payload[128];   // 128 bytes: Chuỗi JSON chứa telemetry, event log hoặc command ack (UUID 36 ký tự)
      uint32_t crc32;          // 4 bytes: CRC32 checksum toàn vẹn của 168 bytes đầu
  } sync_queue_record_t;       // Tổng kích thước chuẩn cố định: đúng 172 bytes

  _Static_assert(sizeof(sync_queue_record_t) == 172, "sync_queue_record_t must be exactly 172 bytes");
  ```
- **Hành vi khi Offline & Giới hạn trần dung lượng (Circular FIFO):**
  - Khi `uplink_task` mất mạng (Wi-Fi hoặc MQTT ngắt), mọi telemetry, event log và command ACK thay vì gửi mạng sẽ được đưa vào `s_sd_log_queue` để append vào cuối file `sync_queue.bin`.
  - **Giới hạn trần Circular FIFO Buffer:** Quy định `SYNC_QUEUE_MAX_RECORDS = 50000` bản ghi (~8.6MB dữ liệu, file cấp phát trước đủ 8 600 024 byte từ fw 2.3.3 — SD-11). Nếu mất mạng dài ngày khiến queue chạm trần, con trỏ `read_offset` tự động tịnh tiến để ghi đè bản ghi cũ nhất, bảo đảm thẻ nhớ SD không bao giờ bị cạn kiệt dung lượng và không gây lỗi phân mảnh hệ thống tệp.
- **Hành vi khi Online trở lại & Điều tiết tốc độ bù (Backfill Rate Limiter):**
  1. `uplink_task` kết nối thành công tới MQTT Broker.
  2. Gửi tín hiệu kích hoạt tiến trình đồng bộ bù.
  3. `sd_log_task` đọc một lô (Batch) gồm **20 bản ghi** từ vị trí `read_offset`.
  4. **Điều tiết tốc độ (Rate Limiter):** Đóng gói batch thành JSON mảng và publish lên topic `gateway/{id}/telemetry/batch` với **QoS 1**, giãn cách tối thiểu **100ms giữa các batch** (duy trì tốc độ gửi bù từ **20 đến 50 records/giây**). Tốc độ này giúp không làm nghẽn băng thông Wi-Fi, không gây trễ các gói tin điều khiển tức thời của người dùng, và giữ cho bộ đệm outbox RAM của MQTT client luôn an toàn.
  5. Sau khi nhận đủ `PUBACK` cho cả batch từ Broker, `sd_log_task` cập nhật `read_offset` mới và gọi `f_sync()` để lưu con trỏ trạng thái xuống thẻ SD.
  6. Lặp lại cho tới khi `read_offset == write_offset` (hàng đợi rỗng hoàn toàn).

#### 4.11.4 Yêu cầu (v1.1)

| ID | Yêu cầu | Trạng thái |
|---|---|---|
| SD-01 | Hàng đợi ghi SD 16 mục (`SD_QUEUE_DEPTH`); handler chỉ copy vào hàng đợi, không I/O. Thẻ vắng mặt → RAM fallback 50 bản ghi; thử mount lại mỗi 20 s. Thẻ còn cắm nhưng lỗi I/O được xử lý như thẻ vắng mặt, xem SD-09 | `[implemented]` — `on_mqtt_connected` chỉ đặt cờ; backfill chạy trong `sd_log_task` (Đợt 2, fw 2.2.0) |
| SD-02 | **Có trần:** `sync_queue.bin` ≤ 50 000 bản ghi (~8.6 MB); từ fw 2.3.3 file được **cấp phát trước đủ 8 600 024 byte** (24 + 50 000 × 172), xem SD-11. Chạm trần → bỏ bản ghi **cũ nhất** (tăng `read_offset`), đếm số bản bị bỏ và gửi kèm batch kế tiếp | `[implemented]` — `sync_queue.c` vòng tròn, số bỏ gửi trong `"dropped"`; host test Suite 9 (Đợt 2, fw 2.2.0) |
| SD-03 | **Rỗng thì giữ cỡ file:** khi `read_offset == write_offset` (drain hết) hàng đợi được đánh dấu rỗng trong header (hai offset bằng nhau, về đầu vùng dữ liệu); file **giữ nguyên kích thước đã cấp phát**, không có thao tác nào truncate hoặc co file (xem SD-11) | `[deviation]` — sửa từ "thu gọn về header 24 byte" (fw 2.2.0, host test Suite 9); mục tiêu fw 2.3.3: việc co rồi lớn lại file buộc sửa bảng FAT liên tục, chưa quan sát trên board thì ghi NOT_VERIFIED · contract: FR-SD-02, FR-SD-05 |
| SD-04 | **`read_offset` chỉ tiến sau PUBACK:** gắn `msg_id` của từng batch; chỉ khi `MQTT_EVENT_PUBLISHED` với `msg_id` đó mới tăng `read_offset` và ghi header. Mất kết nối trước PUBACK → gửi lại batch đó | `[implemented]` — commit khi `MQTT_EVENT_PUBLISHED` đúng `msg_id`; quá 30 s hoặc mất kết nối → gửi lại (Đợt 2, fw 2.2.0) |
| SD-05 | **Ghi lý do reset:** lúc boot, nếu `esp_reset_reason()` ≠ power-on/software, hoặc có crash dump của supervisor → ghi một dòng vào `logs/crash.log` (thời điểm, lý do, task treo) và đưa vào `announce` (`reset_reason`) | `[implemented]` — `supervisor_log_boot_record()` (Đợt 2, fw 2.2.0) |
| SD-06 | **Đồng bộ xuống thẻ:** CSV telemetry `fflush` + `fsync(fileno(f))` sau mỗi **10 dòng hoặc 5 s**, tuỳ điều kiện nào tới trước (chính sách trong module thuần `sd_csv_sync`, có host test); hàng đợi `sync_queue.bin` `fsync` **mỗi bản ghi**. Mất điện → mất tối đa 5 s dòng CSV là chấp nhận được; header queue luôn nhất quán (header ghi **sau** dữ liệu). **Lý do:** giảm số lần ghi bảng FAT (FAT32 không có journal) | `[deviation]` — sửa từ fw 2.2.x (`fsync` mỗi bản ghi cho cả queue và CSV); mục tiêu fw 2.3.3; chưa quan sát trên board thì ghi NOT_VERIFIED |
| SD-07 | **Nhãn thời gian:** bản ghi có `timestamp` epoch khi `rtc_is_valid()`; khi giờ chưa tin cậy, đặt `flags` bit 2 = `uptime` và `timestamp` = uptime giây. Backend không được hiểu uptime là epoch | `[implemented]` — cờ `SYNC_FLAG_UPTIME_TS`; payload có `"uptime_s"`, `"uptime":true`, không có `"ts"`; CSV vào `nodate.csv` (Đợt 2, fw 2.2.0) |
| SD-08 | Backfill: QoS 1, topic `telemetry/batch`, **gộp 20 bản ghi một bản tin**, cách nhau ≥ 100 ms | `[implemented]` — `{"records":[…],"dropped":N}`, 20 bản ghi, cách ≥ 100 ms (Đợt 2, fw 2.2.0) |
| SD-09 | **Lỗi I/O thẻ nhớ khi đang mount → coi như chưa mount.** Khi ghi, mở hoặc đọc thẻ đang mount (ghi CSV telemetry, tạo/append `sync_queue.bin`, backfill đọc/commit) trả errno thuộc nhóm lỗi thẻ (`sd_fallback_is_card_fault`: EIO, ENODEV, ...) thì: (a) đánh dấu thẻ **chưa mount** và xoá cache thống kê sync-queue; (b) đưa đúng bản ghi vừa lỗi vào RAM fallback **một lần**, kể cả khi gateway đang online mà chỉ ghi CSV lỗi; (c) ghi **đúng một** cảnh báo `SD FAULT` (đường dẫn, errno) cho mỗi lần chuyển trạng thái, không một dòng cho mỗi bản ghi; (d) đăng `EVT_SD_STATUS_CHANGED` với `mounted=false`; (e) mọi bản ghi sau đó vào RAM fallback (50 bản, ghi đè cũ nhất) cho tới khi auto-remount 20 s (SD-01) thành công. Sau remount, RAM fallback được drain theo thứ tự cũ → mới qua `sd_fallback_drain`; drain **dừng ở lần ghi lỗi đầu tiên**, giữ các mục chưa ghi và quay lại trạng thái lỗi, không bỏ mục nào chưa được ghi. `sd status` in `NOT MOUNTED` khi đang lỗi và số RAM fallback thực. Chỉ ENOENT ở lần mở đầu tiên của file queue chưa tồn tại (trước khi file được tạo) **không** kích hoạt đường này; mọi lỗi mở/ghi queue hoặc CSV khác khi thẻ đang mount, kể cả header queue không đọc được, đi đường này bất kể errno — xem SD-10. Logic nằm trong module thuần `firmware/main/sd_fallback.{c,h}` để host test được. Ngoài phạm vi: bộ đệm RAM 50 bản ghi tràn thì mất bản cũ nhất; lỗi ghi CSV khi đang online hoặc drain dừng giữa chừng có thể làm một bản ghi bị ghi lặp (CSV hoặc backfill gửi trùng). **Lý do:** hiện lỗi ghi khi thẻ còn cắm chỉ được log (fw 2.3.0: `append_sync_queue_record` và `append_telemetry_csv` trong `sd_logger.c`) và thẻ vẫn được coi là mounted, nên bản ghi không vào RAM fallback và `sd status` báo sai trạng thái. Trạng thái: `[deviation]` — mục tiêu fw 2.3.1; chưa quan sát trên board thì ghi NOT_VERIFIED, không ghi PASS · contract: FR-SD-03; mở rộng bởi SD-10; lỗi cấp phát trước nhóm thẻ đi đường này, xem SD-11 |
| SD-10 | **Hàng đợi sync không dùng được khi thẻ đang mount.** (a) Khi thẻ đang mount, mọi lỗi mở hàng đợi (còn lỗi sau khi đã thử tạo), nạp header, `sync_queue_append`, và mọi lỗi mở/ghi/flush/fsync/đóng CSV telemetry, **bất kể errno**, đi đường fault của SD-09 (đánh dấu chưa mount một lần, bản ghi vào RAM một lần, một cảnh báo `SD FAULT` mỗi lần chuyển trạng thái, đăng sự kiện, remount sau ≈ 20 s), cả ở đường ghi trực tiếp lẫn khi drain. Ngoại lệ duy nhất: ENOENT ở lần mở `r+b` đầu tiên của file chưa tồn tại, nếu tạo file sau đó thành công thì vẫn là bình thường. Hàm ghi chỉ trả true khi ghi bền. (b) Nếu một lỗi không thuộc nhóm thẻ dẫn tới remount thành công mà hàng đợi vẫn lỗi trước khi có lần mở thành công nào, firmware đổi tên file cũ thành `<đường dẫn queue>.<n>.bad` (n nhỏ nhất còn trống, không ghi đè), tạo hàng đợi mới, ghi bản ghi vào đó và log `SD QUEUE RECREATED` (tên cũ, tên mới, errno). Nếu bước này lỗi thì log `SD QUEUE RECREATE FAILED`, giữ trạng thái fault và không thử tạo lại nữa cho tới khi một lần mở thành công. Errno nhóm thẻ không bao giờ kích hoạt tạo lại. (c) Drain trung thực: hàm ghi của drain chỉ trả true khi cả CSV và queue đều ghi xong, nếu không mục đó ở lại RAM; dòng `Drain complete` / `Drain interrupted` và `sd status` in số thật. Quyết định (b) nằm trong module thuần `firmware/main/sd_queue_guard.{c,h}` (chỉ libc và `sd_fallback.h`) để host test được; `sd_fallback_is_card_fault` không đổi. Hàng đợi tạo lại ở (b) cũng được cấp phát trước đủ cỡ theo SD-11. Ngoài phạm vi: bản ghi đã mất không được khôi phục; file `.bad` không được nhập lại vào hàng đợi; RAM fallback vẫn 50 bản. **Lý do:** quan sát trên board cho thấy `sync_queue.bin` mở lỗi ENOENT trong khi thẻ vẫn mounted; cách xử lý cũ chỉ log và bỏ bản ghi một cách im lặng, còn drain báo số đã ghi sai. Nguyên nhân gốc điều tra ở `testing/manual/sd-queue-enoent-rca.md` (GOAL-024), chưa kết luận thì không suy diễn. Trạng thái: `[deviation]` — mục tiêu fw 2.3.2; chưa quan sát trên board thì ghi NOT_VERIFIED, không ghi PASS · contract: FR-SD-04 |
| SD-11 | **Hàng đợi sync cấp phát trước đủ cỡ.** (a) `sync_queue.bin` luôn có kích thước đầy đủ **8 600 024 byte** (24 + 50 000 × 172), cấp phát trước ở **mọi đường tạo file** (boot, remount, tạo lại theo SD-10); vận hành bình thường không làm file lớn thêm hay co lại nên không phát sinh cấp phát cluster. Hàng đợi rỗng vẫn giữ cỡ này (SD-03). (b) Cấp phát có giới hạn thời gian và có log: `SD QUEUE PREALLOC` lúc bắt đầu và lúc xong kèm thời gian tính bằng ms; lỗi không thuộc nhóm thẻ → log `SD QUEUE PREALLOC FAILED` **một lần mỗi lần mount**, queue chạy tiếp ở cỡ hiện có và thử lại sau lần mount kế tiếp; errno thuộc nhóm lỗi thẻ → đi đường SD-09. (c) Di trú: file cũ nhỏ hơn cỡ đầy đủ được **nới tại chỗ** bằng `sync_queue_extend_step()` (mỗi bước có giới hạn byte, ghi số 0 vào cuối file), giữ nguyên các bản ghi chờ gửi (không xoá, không đổi tên). (d) `sd queue` in `File Size` (thực tế / mong đợi) và chỉ liệt kê các bản ghi **chờ gửi**, không liệt kê vùng đã cấp phát chưa dùng. FAT32 không có journal nên SD-11 giảm rủi ro hỏng FAT khi rút thẻ chứ không loại bỏ. **Lý do:** ngày 2026-12-19 rút thẻ khi đang chạy làm hỏng FAT; tệp cỡ cố định tránh sửa bảng FAT khi ghi. Ngoài phạm vi: sửa FAT đã hỏng. | `[deviation]` — mục tiêu fw 2.3.3; chưa quan sát trên board thì ghi NOT_VERIFIED, không ghi PASS · contract: FR-SD-05 |

#### 4.11.5 Verification Contracts — SD Card Logger

**Verification Contract — FR-SD-01: Ghi Telemetry CSV vào thẻ nhớ**
- **Tier:** target
- **Preconditions:** Thẻ nhớ MicroSD định dạng FAT32 được cắm vào khe thẻ (GPIO 11, 12, 13, 10).
- **Stimulus:** Khởi động hệ thống, để hệ thống thu thập dữ liệu cảm biến BLE và nội bộ trong 30 giây.
- **Expected:** Log `[SD] FATFS mounted` xuất hiện. Sau 30s, file `/sdcard/data/telemetry/YYYY-MM-DD.csv` được tạo ra chứa các dòng định dạng `ts,id,value,humidity,OK|ERR` (`sd_logger.c:282`).
- **Timing / tolerance:** Thời gian mount FATFS lúc boot $\le 300\text{ms}$; thời gian ghi mỗi bản ghi $\le 10\text{ms}$.
- **Prohibited:** Treo Core 0 khi thẻ nhớ trễ I/O; rò rỉ bộ đệm FATFS.
- **Operator instructions:**
  1. Cắm thẻ nhớ MicroSD 8GB/16GB vào Gateway.
  2. Khởi động thiết bị, quan sát log serial có dòng `[SD] FATFS mounted successfully. Free: XXX MB`.
  3. Sau 1 phút, tháo thẻ nhớ cắm vào PC, mở file CSV kiểm tra các dòng dữ liệu nhiệt độ/độ ẩm.

**Verification Contract — FR-SD-02: Store-and-Forward Offline Queue 172B & Điều tiết Backfill**
- **Tier:** host
- **Preconditions:** Thư viện struct `sync_queue_header_t` (24B) và `sync_queue_record_t` (172B) vượt qua `_Static_assert` compile-time; Broker MQTT đang hoạt động.
- **Stimulus:**
  1. Kiểm tra cấu trúc bộ nhớ packing `"<IBBH32s128sI"` qua test suite host.
  2. Tạo 100 bản ghi ngoại tuyến gồm cả 3 loại: telemetry (0x01), event_log (0x02) và command_ack (0x03 chứa UUID 36 bytes).
  3. Kích hoạt tiến trình gửi bù Backfill lên MQTT broker giả lập.
- **Expected:**
  1. Struct packing khớp chính xác 100% (Header 24B, Record 172B), không bị lỗi compiler padding.
  2. Tốc độ xuất bản bù được điều tiết chính xác trong khoảng **20 đến 50 records/giây** (batch size 20, interval $\ge 100\text{ms}$).
  3. Xuất bản lên đúng topic `gateway/{id}/telemetry/batch` với QoS 1.
  4. Con trỏ `read_offset` chỉ tịnh tiến khi nhận được `PUBACK` (SD-04, `[deviation]`). Sau khi gửi hết 100 bản ghi, `unacked_count` trở về 0.
- **Timing / tolerance:** Tốc độ backfill: 20–50 records/s; sai số CRC32 = 0.
- **Prohibited:** Bản ghi bị mất thông tin command UUID do payload quá ngắn (< 128B); tràn RAM outbox; tốc độ backfill vượt quá 50 records/s gây nghẽn mạng; cập nhật `read_offset` trước khi có `PUBACK`.
- **Operator instructions:**
  1. `test/host/test_sync_queue.c` (Suite 9) biên dịch `firmware/main/sync_queue.c` thật trên file tạm, trần thu nhỏ còn 5 bản ghi: header mới, peek không tiến con trỏ, commit đến rỗng (file giữ nguyên cỡ, offset bằng nhau), trần bỏ bản cũ nhất + đếm, bản ghi hỏng, header hỏng — `[implemented]`. Máy trạng thái PUBACK trong `sd_logger.c` (`backfill_step`) cần IDF nên **chưa có host test**; kiểm bằng target. `tests/host/test_native_assertions.py` hiện có chỉ tính `struct.calcsize` trong Python, không kiểm tra code nên không được tính.
  2. Thêm case: mất kết nối trước PUBACK → batch được gửi lại, không mất bản ghi (SD-04); chạm trần 50 000 → bỏ bản cũ nhất (SD-02); drain hết → `read_offset == write_offset` và kích thước file không đổi, không truncate (SD-03, fw 2.3.3).

**Verification Contract — FR-SD-03: Lỗi I/O thẻ nhớ khi đang mount (SD-09)**
- **Tier:** host (phần A) + manual (phần B)
- **Trạng thái:** `[deviation]` — mục tiêu fw 2.3.1. Phần B cần quan sát của người vận hành: chưa có quan sát thì ghi NOT_VERIFIED, không ghi PASS.
- **Preconditions:**
  - A: `sd_fallback` (`firmware/main/sd_fallback.c`) được biên dịch thật, không dùng bản sao logic. test: `test/host/test_sd_fallback.c` (10 ca, `make -C test/host` 103/103, 17/12/2026).
  - B: Gateway đã flash firmware 2.3.1; thẻ MicroSD đang mount; access point Wi-Fi mà gateway dùng để lên cloud đang **tắt** (gateway offline, telemetry đi vào hàng đợi SD).
- **Stimulus:**
  - A: (1) đẩy 51 bản ghi vào ring 50 mục; (2) drain với lỗi ghi ở mục thứ k: drain dừng, các mục từ k trở đi còn nguyên trong ring; (3) errno EIO và ENODEV phải được phân loại là lỗi thẻ, ENOENT thì không.
  - B: (1) rút thẻ khi đang mount, chờ ≥ 30 s để có bản ghi mới; (2) cắm lại thẻ; (3) bật access point.
- **Expected:**
  - A: test pass. Ring giữ đúng thứ tự; mục thứ 51 đẩy mục cũ nhất ra; drain dừng đúng ở lỗi đầu tiên và giữ phần còn lại.
  - B1: log có đúng một dòng `SD FAULT` kèm đường dẫn và errno (không có một dòng cho mỗi bản ghi); `sd status` in `NOT MOUNTED`; số RAM fallback tăng theo thời gian.
  - B2: trong ≤ 30 s sau khi cắm lại, log có `MicroSD card mounted successfully` (và `[SD FALLBACK] Draining` nếu còn bản ghi trong RAM); `sd status` về mounted; RAM fallback về 0 khi drain xong.
  - B3: backfill (SD-08) hoàn tất: `sd queue` cho thấy hàng đợi rỗng (`read_offset == write_offset`), không mất bản ghi.
- **Timing / tolerance:** remount ≤ 30 s sau khi cắm lại thẻ (chu kỳ 20 s + thời gian mount).
- **Prohibited:** bỏ bản ghi chưa ghi khi drain; log `SD FAULT` lặp cho từng bản ghi; drain tiếp tục sau lỗi đầu tiên; bỏ qua đường fault khi ghi lỗi trong lúc thẻ đang mount (ngoại lệ duy nhất: ENOENT ở lần mở đầu tiên trước khi tệp hàng đợi được tạo, xem SD-10 / FR-SD-04); ghi PASS khi chưa có quan sát của người vận hành.
- **Operator instructions:** (thực hiện với access point đã tắt)
  1. Ghi lại vị trí log hiện tại trước khi thao tác, để chỉ phân tích đoạn log sau đó.
  2. Rút thẻ MicroSD khi gateway đang chạy. Chờ ≥ 30 s. Quan sát log có đúng một dòng `SD FAULT`; `sd status` in NOT MOUNTED và số RAM fallback tăng.
  3. Cắm lại thẻ. Trong 30 s, quan sát `MicroSD card mounted successfully`; `sd status` về mounted; số RAM fallback về 0.
  4. Bật access point. Quan sát backfill hoàn tất bằng `sd queue` (hàng đợi rỗng).
  5. Lưu đoạn log và ghi chú theo quy ước `testing/manual/logs/`. Đánh dấu **(op)** cho quan sát bằng mắt.

**Verification Contract — FR-SD-04: Hàng đợi sync không dùng được khi thẻ đang mount (SD-10)**
- **Tier:** host (phần A) + manual (phần B)
- **Trạng thái:** `[deviation]` — mục tiêu fw 2.3.2. Phần B cần quan sát của người vận hành: chưa có quan sát thì ghi NOT_VERIFIED, không ghi PASS. Phần B bổ sung (không thay) FR-SD-03.
- **Preconditions:**
  - A: `sd_queue_guard` (`firmware/main/sd_queue_guard.c`) được biên dịch thật cùng `sd_fallback.c`, không dùng bản sao logic. test: `test/host/test_sd_queue_guard.c` (ít nhất 5 ca, đăng ký `run_sd_queue_guard_tests()`; `make -C test/host` phải qua với hơn 105 ca).
  - B: Gateway đã flash firmware 2.3.2; thẻ MicroSD đang mount; chỉ dùng lệnh bridge trong allow-list (`status`, `sd status`, `sd queue`, `sd diag`, `wifi status`...).
- **Stimulus:**
  - A: (1) lỗi đầu tiên của một episode luôn là FAULT, kể cả ngay sau mount lúc boot; (2) lỗi không thuộc nhóm thẻ, rồi remount thành công, rồi lỗi tiếp trước khi có lần mở thành công → RECREATE đúng một lần; (3) lỗi nhóm thẻ (EIO, ENODEV) → FAULT, trạng thái không đổi, không bao giờ RECREATE; (4) sau RECREATE mà vẫn lỗi → FAULT cho tới khi `sd_qg_on_open_ok`; (5) `sd_qg_backup_name` ra `<path>.<n>.bad`, trả false khi tham số NULL hoặc buffer nhỏ.
  - B: (1) theo `testing/manual/sd-queue-recreate-onboard-check.md`: tái hiện tình huống hàng đợi không mở được khi thẻ mounted rồi remount; (2) chạy lại quy trình GOAL-023 (rút/cắm thẻ, bật access point) trên fw 2.3.2.
- **Expected:**
  - A: test pass; không dùng phần cứng, ESP-IDF hay file ngoài `$TMPDIR`.
  - B1: log có `SD FAULT` đúng một lần cho mỗi lần chuyển trạng thái; bản ghi không bị bỏ im lặng (số RAM fallback trong `sd status` tăng tương ứng).
  - B2: sau remount, nếu hàng đợi vẫn lỗi: log `SD QUEUE RECREATED` (kèm tên `.bad`) hoặc `SD QUEUE RECREATE FAILED`; `sd queue` cho thấy hàng đợi mới ghi được.
  - B3: số đếm của `Drain complete` / `sd status` khớp số bản ghi thực sự có trong CSV và queue; quy trình GOAL-023 hoàn tất, `sd queue` rỗng sau backfill.
- **Timing / tolerance:** remount ≤ 30 s sau khi thẻ sẵn sàng (chu kỳ 20 s + thời gian mount).
- **Prohibited:** bỏ bản ghi một cách im lặng khi ghi lỗi; log `SD FAULT` lặp cho từng bản ghi; RECREATE do errno nhóm thẻ; thử tạo lại lặp lại khi chưa có lần mở thành công; số đếm drain vượt số đã ghi bền; nhập file `.bad` vào hàng đợi; ghi PASS khi chưa có quan sát của người vận hành.
- **Operator instructions:**
  1. Ghi lại vị trí log hiện tại trước khi thao tác.
  2. Làm theo `testing/manual/sd-queue-recreate-onboard-check.md` (chỉ lệnh bridge trong allow-list); đánh dấu **(op)** cho quan sát bằng mắt.
  3. Chạy quy trình GOAL-023 trên fw 2.3.2 và so `sd queue` / `sd status` với log.
  4. Lưu đoạn log và ghi chú theo quy ước `testing/manual/logs/`. Kết luận nguyên nhân gốc tham chiếu `testing/manual/sd-queue-enoent-rca.md` (GOAL-024).

**Verification Contract — FR-SD-05: Hàng đợi sync cấp phát trước đủ cỡ (SD-11, SD-03, SD-06)**
- **Tier:** host (phần A) + manual (phần B)
- **Trạng thái:** `[deviation]` — mục tiêu fw 2.3.3. Phần B cần quan sát của người vận hành: chưa có quan sát thì ghi NOT_VERIFIED, không ghi PASS.
- **Preconditions:** A: `sync_queue.c` (gồm `sync_queue_extend_step()`) và module thuần `sd_csv_sync` biên dịch thật trên thư mục tạm, chạy trong host test. B: gateway đã flash firmware 2.3.3; thẻ MicroSD đang mount.
- **Stimulus:** A: (1) tạo hàng đợi mới; (2) nới file nhỏ hơn có bản ghi chờ gửi; (3) append rồi drain hết; (4) `sd_csv_sync`: ghi 10 dòng, hoặc chờ 5 s từ dòng đầu chưa đồng bộ. B: xoá hoặc dùng thẻ không có `sync_queue.bin`, boot; sau đó `sd queue`.
- **Expected:** A: file mới có đúng 8 600 024 byte; file cũ được nới, bản ghi chờ gửi còn nguyên; sau drain hết `read_offset == write_offset` và kích thước file không đổi; `sd_csv_sync` báo cần `fsync` đúng khi đủ 10 dòng hoặc đủ 5 s. B: log có `SD QUEUE PREALLOC` bắt đầu và xong kèm ms; `sd queue` in `File Size` thực tế bằng mong đợi và không liệt kê vùng chưa dùng; CSV `fsync` mỗi 10 dòng hoặc 5 s.
- **Prohibited:** truncate file về 24 byte; file queue nhỏ hơn đủ cỡ sau khi tạo thành công; mất bản ghi chờ gửi khi di trú; `SD QUEUE PREALLOC FAILED` lặp quá một lần mỗi lần mount; ghi PASS khi chưa có quan sát của người vận hành.
- **Operator instructions:** ghi vị trí log trước khi thao tác; chạy `sd queue` (allow-list) trước/sau; lưu đoạn log theo `testing/manual/logs/`; đánh dấu **(op)** cho quan sát bằng mắt. Rút thẻ để kiểm FAT là hành động của người vận hành.

---

### 4.12 Module: Config Manager & Cấu hình tại chỗ (`config_manager.h/.c`)

#### 4.12.1 Mô tả
Chịu trách nhiệm lưu trữ, quản lý và cập nhật toàn bộ tham số hoạt động của Gateway bao gồm: cấu hình mạng Wi-Fi, địa chỉ Server/Broker, múi giờ (POSIX ICT-7), danh sách ánh xạ cảm biến không dây BLE và thiết bị chấp hành, cùng các ngưỡng cảnh báo. Cung cấp cơ chế **cấu hình tại chỗ không phụ thuộc Cloud** thông qua 3 kênh: nạp tệp `config.json` từ thẻ nhớ Flash/SD, giao diện Dark Mode **Web Dashboard** (Port 80) và console **Serial CLI** tương tác qua cổng USB UART0 (115200 baud).

#### 4.12.2 Định dạng tệp cấu hình tại chỗ (`/sdcard/config.json` nạp một lần, CFG-04; hoặc `/spiffs/config.json`)
```json
{
  "gateway_id": "gw_smartclock_01",
  "timezone": "ICT-7",
  "api_key": "sec_demo_api_key_12345",
  "wifi": {
    "ssid": "Home_Net_2.4G",
    "password": "SecretPassword123"
  },
  "mqtt": {
    "broker_uri": "mqtts://your-emqx-broker.emqxsl.com:8883",
    "client_id": "gw_01",
    "username": "emqx_user",
    "password": "emqx_password",
    "telemetry_interval_s": 10
  },
  "ble_sensors": [
    {
      "device_id": "sensor_temp_01",
      "name": "Cảm biến nhiệt ẩm phòng ngủ",
      "mac_address": "A4:C1:38:12:34:56",
    },
    {
      "device_id": "sensor_livingroom",
      "name": "Cảm biến phòng khách",
      "mac_address": "11:22:33:44:55:66",
    }
  ]
}
```

#### 4.12.3 Serial CLI (USB Serial/JTAG, `/dev/ttyACM0`)

Bảng đầy đủ là output của lệnh `help` (`serial_cli.c:53–101`); FSD không chép lại để tránh lệch. Các nhóm: `status`, `time [set|sync|invalidate]`, `sd status|mount`, `ble status|start|stop|reg|test`, `wifi status|scan|select|connect|reset`, `mqtt status|pub`, `config show|reset-pin|import|set wifi|set mqtt <uri> [interval_s]|set apikey|set gwid|set weblan <on|off>`, `rule list|add|test|delete|clear`, `schedule list|add|test|clear`, `alarm dismiss|snooze`, `screen`, `relay status|on|off|emergency`, `rgb`, `cmd send`, `test freeze|burst`, `system factory-reset`, `reboot`.

**CFG-01 — `ble reg` lưu bền.** `ble reg <device_id> [mac]` ghi vào bảng cảm biến với `origin = local` **và** storage (§4.5 BA-01, BA-11). `[deviation]` — hiện chỉ RAM; đối soát 4.12.6; mục tiêu fw 2.3.0 · contract: FR-BLE-04, FR-BLE-08

**CFG-02 — Lệnh test được đánh dấu.** `ble test`, `rule test`, `test freeze`, `test burst` in cảnh báo `[TEST HOOK]` và mọi event/bản tin sinh ra mang `source=test`. `[deviation]` · contract: chạy `ble test 35` khi đang subscribe `gateway/+/telemetry` → bản tin có `"source":"test"`.

#### 4.12.4 Web Dashboard cục bộ & REST API (port 80)

| Phương thức | Endpoint | Xác thực |
|---|---|---|
| GET | `/` (HTML Dashboard / Setup), `/hotspot-detect.html`, `/generate_204`, `/gen_204`, `/connecttest.txt`, `/ncsi.txt` | không (chặn 403 trên LAN nếu `web_lan_enabled=false`) |
| GET | `/api/status` | API key trên LAN (SoftAP được miễn **chỉ** khi chưa cấu hình Wi-Fi) |
| GET | `/api/telemetry`, `/api/devices`, `/api/sensors`, `/api/rules`, `/api/schedules` | **API key bắt buộc** (VD-09) |
| POST | `/api/relay`, `/api/sensors/register`, `/api/rules`, `/api/rules/test`, `/api/schedules`, `/api/alarm`, `/api/time`, `/api/mqtt/control`, `/api/softap/set_password` | API key |
| DELETE | `/api/sensors`, `/api/rules`, `/api/schedules` | API key |
| GET/POST | `/scan`, `/api/wifi/saved`, `/api/wifi/save`, `/api/wifi/delete`, `/api/wifi/connect`, `/save` | API key **hoặc** client nối qua SoftAP |
| POST | `/api/system/reboot`, `/api/system/factory_reset` (body `{"confirm":true}`, §4.4 WP-07), `/api/system/web_lan` (body `{"enabled":true\|false}`, VD-09), `/api/system/ota` (trailer `SOTA` 128 B ký ECDSA-P256, VD-06) | API key |

API key gửi qua header `X-API-Key`, 8–32 ký tự, so sánh thời gian hằng (`constant_time_eq()`). Trang Dashboard LAN lưu key trong `localStorage.k`, tự gửi kèm header `X-API-Key` và bật `prompt()` yêu cầu nhập lại nếu gặp HTTP `401`.

**CFG-03 — Dữ liệu bí mật cần có mặt vật lý hoặc API key.** `GET /api/status` chỉ trả `claim_pin` khi client kết nối qua SoftAP hoặc gửi API key đúng. Không có → trường bị bỏ.
- `[implemented]` — `has_valid_api_key()` (Đợt 2, fw 2.2.0 / 2.4.0)

**CFG-04 — Không để lại bí mật dạng rõ trên thẻ SD.** Sau khi nạp `/sdcard/config.json` thành công vào NVS → **xoá** file (không đổi tên `.bak`). Nạp thất bại → giữ nguyên file, log lỗi.
- `[implemented]` — `config_manager.c` xoá file sau khi nạp, xoá luôn `config.json.bak` cũ (Đợt 2, fw 2.2.0)

**CFG-05 — Bắt buộc API key cho mọi `/api/*` trên LAN & nút tắt/bật Web LAN (VD-09).** Mọi endpoint `/api/*` khi truy cập từ LAN đều gọi `check_api_auth(req)` (trả `401` nếu thiếu/sai `X-API-Key`, `403` `{"error":"Web LAN disabled"}` nếu `web_lan_enabled=false`). Hỗ trợ bật/tắt qua `POST /api/system/web_lan` (`{"enabled":true|false}`) và CLI `config set weblan <on|off>`, lưu NVS key `web_lan_en` (mặc định `true`). Khi tắt mà không ở chế độ SoftAP, HTTP server tự dừng sau độ trễ ngắn. `[implemented]` — fw 2.4.0

#### 4.12.5 Verification Contracts — Config Manager & Local Web Server

**Verification Contract — FR-CFG-01: Nạp cấu hình tự động từ bộ nhớ lưu trữ**
- **Tier:** target
- **Preconditions:** Bộ nhớ Flash/SD chứa file `config.json` hợp lệ với 2 cảm biến BLE `sensor_temp_01` và `sensor_livingroom`.
- **Stimulus:** Khởi động lại Gateway.
- **Expected:** Gateway phát hiện `config.json`, nạp thành công vào NVS, cập nhật bảng ánh xạ cảm biến BLE. Log serial xuất hiện `[CFG] Loaded configuration successfully`.
- **Operator instructions:**
  1. Tạo file `config.json` và chép vào thẻ SD: `/sdcard/config.json`.
  2. Khởi động lại Gateway qua lệnh `reboot`.
  3. Gõ `config show` và `ble status` xác nhận danh sách cảm biến khớp hoàn toàn với cấu hình.

**Verification Contract — FR-CFG-02: Cấu hình qua Serial CLI và Đăng ký Cảm biến BLE**
- **Tier:** target
- **Preconditions:** Gateway kết nối với máy tính qua cổng USB Type-C (USB Serial/JTAG).
- **Stimulus:** Mở terminal 115200 baud, gõ lệnh `ble reg sensor_balcony 22:33:44:55:66:77`.
- **Expected:** Gateway ghi nhận cảm biến mới vào bảng trong RAM **và storage** (CFG-01, `[deviation]`); sau `reboot`, `ble status` vẫn liệt kê nó; in `OK: Registered BLE device 'sensor_balcony'`. Gõ `config show` in ra thông số hệ thống rõ ràng.
- **Operator instructions:**
  1. Mở terminal Serial Monitor ở baudrate 115200.
  2. Nhấn Enter thấy dấu nhắc lệnh `gateway>`.
  3. Gõ `ble reg sensor_balcony 22:33:44:55:66:77` và xác nhận kết quả thành công.
  4. Gõ `ble status` thấy cảm biến `sensor_balcony` xuất hiện trong danh sách giám sát.

**Verification Contract — FR-CFG-03: Bắt buộc API key mọi `/api/*` trên LAN & tắt/bật Web LAN (VD-09)**
- **Tier:** target / manual
- **Preconditions:** Gateway đã kết nối Wi-Fi LAN (biết IP, vd `192.168.1.50`) và có API key (lấy qua `config show` trên Serial CLI).
- **Stimulus:** (a) Gọi `GET /api/status`, `GET /api/telemetry`, `GET /api/rules`, `GET /api/devices` không kèm `X-API-Key`; (b) Mở Dashboard LAN trên trình duyệt và nhập API key; (c) Gọi `POST /api/system/web_lan` body `{"enabled":false}` kèm API key (hoặc `config set weblan off` trên CLI); (d) Gọi `config set weblan on`.
- **Expected observation:** (a) Tất cả trả HTTP `401 Unauthorized`; (b) Trình duyệt lưu key vào `localStorage.k`, tải lại trang tự gắn `X-API-Key` và hiển thị đầy đủ dữ liệu; (c) Trả `{"status":"ok","web_lan_enabled":false}`, lưu NVS `web_lan_en=0`, sau đó truy cập LAN nhận `403` hoặc connection refused (sau khi server dừng); (d) Sau `weblan on`, web LAN hoạt động trở lại bình thường.
- **Timing / tolerance:** Phản hồi `401`/`403` ≤ 200 ms; giữ trạng thái qua reboot.
- **Prohibited outcomes:** Bất kỳ endpoint `/api/*` nào trên LAN trả `200` khi không có `X-API-Key` hợp lệ; mất giá trị `web_lan_en` sau khi reboot.
- **Operator instructions:**
  1. Từ máy tính cùng LAN: `curl -i http://<ip>/api/status` và `curl -i http://<ip>/api/telemetry` → xác nhận đều trả `401`.
  2. Thêm `-H "X-API-Key: <key>"` → xác nhận trả `200` và có dữ liệu JSON.
  3. Mở `http://<ip>/` trên trình duyệt, nhập API key khi được hỏi, tải lại trang (F5) và xác nhận không phải nhập lại (`localStorage.k`).
  4. Chạy `config set weblan off` trên Serial CLI, thử `curl http://<ip>/api/status` → xác nhận bị từ chối; sau đó chạy `config set weblan on` để bật lại.

---

### 4.13 Module: Task Supervisor & Watchdog (`supervisor.h/.c`)

#### 4.13.0 Yêu cầu và trạng thái (v1.1)

| ID | Yêu cầu | Trạng thái |
|---|---|---|
| SUP-01 | Supervisor phần mềm: 7 task báo nhịp tim (mask `0x7F`), kiểm tra mỗi 1 s, task nào im > 15 s → ghi crash dump vào RTC memory rồi `esp_restart()` | `[implemented]` |
| SUP-02 | **So sánh thời gian không bị tràn số:** đọc `now` trong cùng vùng khoá với `last_seen`; nếu `last_seen > now` thì coi là vừa báo danh. Không bao giờ reboot vì phép trừ không dấu bị âm | `[implemented]` (Đợt 2, fw 2.2.0) |
| SUP-03 | **Người giám sát người giám sát:** `supervisor_task` đăng ký vào TWDT phần cứng (`esp_task_wdt_add`, timeout 10 s = `CONFIG_ESP_TASK_WDT_TIMEOUT_S`) và gọi `esp_task_wdt_reset()` mỗi vòng | `[implemented]` — timeout dùng TWDT chung của dự án `CONFIG_ESP_TASK_WDT_TIMEOUT_S=10` (Đợt 2, fw 2.2.0) |
| SUP-04 | **Ghi mọi lý do reset:** lúc boot đọc `esp_reset_reason()` (panic, brownout, TWDT, supervisor…), in `[BOOT] reset_reason=<...>`, đưa vào `announce` và `crash.log` (§4.11 SD-05) | `[implemented]` — announce có `reset_reason`; board: `test freeze event_bus` → `reset_reason=supervisor task=event_bus` trong `crash.log` (Đợt 2, fw 2.2.0) |
| SUP-05 | **Chống bootloop tối giản:** đếm số lần reset bất thường liên tiếp (RTC memory, xoá sau 120 s chạy ổn định). ≥ 3 → boot ở chế độ an toàn: **không nạp** rule/lịch từ storage, relay giữ LOW, Wi-Fi/MQTT/web vẫn chạy để sửa cấu hình; OLED hiện `SAFE MODE` | `[implemented]` — RTC_NOINIT, xoá sau 120 s (Đợt 2, fw 2.2.0) |
| SUP-06 | Mặt nạ động khi thiếu SD/OLED | `[dropped]` **Bỏ** — `sd_log_task`, `display_task` vẫn chạy và báo nhịp tim khi thiếu phần cứng (đối soát 4.13.3) |
| SUP-07 | **Xác nhận OTA hợp lệ sau ổn định (VD-06):** sau `120 s` (`BOOTLOOP_STABLE_S`), `!s_safe_mode` và cả 7/7 task đều sống (`alive_m == 0x7F`), nếu partition đang chạy có trạng thái `ESP_OTA_IMG_PENDING_VERIFY` → gọi `esp_ota_mark_app_valid_cancel_rollback()`. Ngược lại (crash/TWDT/stall trong 120 s đầu) → bootloader tự rollback về slot cũ | `[implemented]` (Đợt 2, fw 2.4.0) |

Các mô tả bên dưới (từ v1.0) chỉ còn giá trị tham khảo ở những điểm không mâu thuẫn với bảng trên. Log thật: `[SYS HEALTH] Active: 0x7F | Alive: 0x7F` và `[SUP] CRASH DUMP DETECTED FROM PREVIOUS RUN!`.

#### 4.13.1 Mô tả
Module đóng vai trò "người giám sát độc lập" (Watchdog Supervisor) chịu trách nhiệm đảm bảo tính khả dụng 24/7 của toàn bộ hệ thống. Sử dụng kết hợp **Hardware Watchdog (WDT)** của SoC ESP32 và cơ chế **Heartbeat Bitmask** trên FreeRTOS để theo dõi từng task nghiệp vụ riêng lẻ. Nếu bất kỳ task nào (dù là task mạng, task BLE, task thẻ nhớ, task lịch biểu hay task hiển thị) bị rơi vào trạng thái treo (Deadlock, stuck ở hàm I/O blocking hoặc vòng lặp vô hạn), Supervisor sẽ phát hiện, ghi lại chẩn đoán lỗi vào vùng nhớ RTC Slow SRAM (`RTC_NOINIT_ATTR`) và kích hoạt reset an toàn.

#### 4.13.2 Bảng phân bổ Heartbeat Bitmask các Task (Chuẩn hóa 7 Task Production, Mask 0x7F)

| Bit | Tên Task | Cờ Heartbeat (`task_mask`) | Chu kỳ báo danh | Chu kỳ kiểm tra | Timeout tối đa |
|:---:|---|---|:---:|:---:|:---:|
| **0** | `event_dispatcher` | `TASK_HEARTBEAT_EVENT_BUS` (`1 << 0`) | Mỗi event / Timeout 1s | 1000ms | **15 giây** |
| **1** | `ble_scan_task` | `TASK_HEARTBEAT_BLE` (`1 << 1`) | 1000ms | 1000ms | **15 giây** |
| **2** | `uplink_task` | `TASK_HEARTBEAT_UPLINK` (`1 << 2`) | 1000ms | 1000ms | **15 giây** |
| **3** | `sd_log_task` | `TASK_HEARTBEAT_SD_LOGGER` (`1 << 3`) | Mỗi log ghi / Timeout 1s | 1000ms | **15 giây** |
| **4** | `scheduler_task` | `TASK_HEARTBEAT_SCHEDULER` (`1 << 4`) | 1000ms | 1000ms | **15 giây** |
| **5** | `display_task` | `TASK_HEARTBEAT_DISPLAY` (`1 << 5`) | 1000ms (1 FPS) | 1000ms | **15 giây** |
| **6** | `serial_cli_task` | `TASK_HEARTBEAT_CLI` (`1 << 6`) | UART read timeout 1s | 1000ms | **15 giây** |

- **Mặt nạ giám sát chuẩn Production (Active Mask):** `#define TASK_ACTIVE_MASK_PRODUCTION (0x7F)` (chính xác 7 task sản xuất, bits 0..6: `(1<<0)|...|(1<<6) = 127 = 0x7F`).
- **Cơ chế Mặt nạ Ngoại vi Động (Dynamic Peripheral Masking):**
  - Trong giai đoạn khởi động (`app_main`), hệ thống tự động kiểm tra phần cứng ngoại vi:
    - Nếu thẻ nhớ MicroSD không có hoặc mount thất bại $\rightarrow$ tự động bỏ cờ `TASK_HEARTBEAT_SD_LOGGER` (bit 3).
    - Nếu màn hình OLED I2C không phản hồi ACK $\rightarrow$ tự động bỏ cờ `TASK_HEARTBEAT_DISPLAY` (bit 5).
  - Hàm `supervisor_set_active_mask(mask)` cho phép hệ thống hoạt động tin cậy trên bo mạch trần (Bare-board bringup) mà không bị Task Watchdog reset nhầm. Khi ngoại vi được cắm lại, bit tương ứng tự động được bật lại.
- **Cơ chế Ngắt Vòng lặp Khởi động (Boot Loop Circuit Breaker):**
  - Lưu trữ chẩn đoán sự cố và đếm số lần crash liên tiếp trong vùng nhớ **RTC Slow SRAM (`RTC_NOINIT_ATTR`)**:
    ```c
    typedef struct {
        uint32_t magic;                // 0xDEADBEEF
        uint8_t  failed_task_bit;      // Bit task bị treo (0..6)
        char     task_name[16];        // Tên task (vd: "event_dispatcher")
        uint32_t free_heap;            // Dung lượng heap tại thời điểm treo
        uint32_t uptime_s;             // Thời gian hoạt động trước khi chết
        uint32_t consecutive_crashes; // Số lần crash liên tiếp
        uint32_t timestamp;            // UNIX epoch
    } rtc_crash_dump_t;
    ```
  - **Quy tắc Safe Mode:** Nếu `consecutive_crashes >= 3` trong vòng < 60s, hệ thống kích hoạt chế độ Cứu Hộ An Toàn:
    1. Bỏ qua việc nạp file cấu hình `config.json` và `rules.json` từ Flash (phòng trường hợp file hỏng gây crash).
    2. Nạp cấu hình mặc định (Hardcoded Safe-Defaults).
    3. Mở SoftAP cứu hộ `SmartClock-Recovery` và phát cảnh báo nhấp nháy LED trạng thái.
- **Ghi chẩn đoán sự cố vào RTC Slow Memory:**
  - Khi phát hiện bất kỳ task nào không báo nhịp tim quá **15 giây**:
  - In cảnh báo khẩn cấp ra console USB Serial/JTAG: `[SUP] CRITICAL: Task '%s' STALLED! Dumping to RTC Memory & restarting...`.
  - Gọi hàm khởi động lại an toàn: `esp_restart()`.
  - Khi boot lại: Kiểm tra magic `0xDEADBEEF`, in báo cáo chẩn đoán sự cố ra terminal, đồng bộ append vào `/sdcard/logs/crash.log` và xóa cờ magic.

#### 4.13.3 Chu trình giám sát & Xử lý sự cố
1. `supervisor_task` chạy ở mức ưu tiên cao nhất (**Priority 7**, Core 0), thức dậy mỗi **1000ms**. Gọi `esp_task_wdt_reset()` để nuôi TWDT (SUP-03, `[deviation]`).
2. Tất cả 7 task định kỳ báo danh qua hàm `supervisor_report_heartbeat(task_mask)`.
3. `serial_cli_task` sử dụng hàm đọc `uart_read_bytes` kèm timeout `pdMS_TO_TICKS(1000)` để đảm bảo vòng lặp không bị kẹt vô hạn khi không có người gõ phím.
4. `ble_scan_task` sử dụng khoảng delay 1 giây và định kỳ báo nhịp tim, loại bỏ hoàn toàn hiện tượng delay kéo dài gây reset nhầm.

#### 4.13.4 Verification Contracts — Task Supervisor

**Verification Contract — FR-SUP-01: Báo danh Heartbeat & Giám sát 7 Task Production**
- **Tier:** target
- **Preconditions:** Gateway nạp firmware đang hoạt động đầy đủ 7 task production (mask 0x7F).
- **Stimulus:** Giám sát thiết bị chạy liên tục trong 10 phút dưới tải thu nhận BLE và phát Wi-Fi.
- **Expected:** Supervisor task định kỳ kiểm tra và reset watchdog phần cứng. Không có thông báo lỗi hay reset bất thường; cờ của cả 7 task được set đều đặn mỗi chu kỳ ≤ 5s.
- **Timing / tolerance:** Kiểm tra nhịp tim mỗi 1000ms ± 50ms; timeout tối đa 15s.
- **Prohibited:** Reset ngẫu nhiên khi hệ thống đang xử lý tải bình thường; bỏ sót task không giám sát.
- **Operator instructions:**
  1. Khởi động thiết bị, mở serial monitor ở baudrate 115200.
  2. Quan sát log định kỳ: `[SYS HEALTH] Active: 0x7F | Alive: 0x7F`.
  3. Xác nhận sau 10 phút không có sự cố reboot.

**Verification Contract — FR-SUP-02: Bắt lỗi Task bị treo & Tự khôi phục an toàn**
- **Tier:** target
- **Preconditions:** Nạp firmware kích hoạt chế độ test chẩn đoán (Test Hook: lệnh `test freeze event_bus`).
- **Stimulus:** Gửi lệnh qua Serial CLI: `test freeze event_bus` (khiến `event_dispatcher_task` rơi vào vòng lặp vô hạn mà không báo heartbeat).
- **Expected:**
  1. Sau đúng 15 giây (± 1s), `supervisor_task` phát hiện thiếu cờ `TASK_HEARTBEAT_EVENT_BUS`.
  2. Ghi cảnh báo ra log Serial: `[SUP] CRITICAL: Task 'event_bus' STALLED > 15s! Dumping to RTC Memory & restarting...` (`supervisor.c:114`).
  3. Chẩn đoán sự cố được lưu thành công vào RTC Slow Memory với mã lỗi `TASK_STALL_EVENT_BUS` (và đồng bộ append vào `/sdcard/logs/crash.log` sau khi reboot).
  4. Gateway thực hiện `esp_restart()` và khởi động lại hoàn tất trong < 3 giây.
- **Timing / tolerance:** Thời gian phát hiện treo: 15s ± 1s; thời gian reboot: 2.5s ± 0.5s.
- **Prohibited:** Hệ thống treo im lặng không tự reset; rơi vào vòng lặp crash bootloop vô hạn; mất dữ liệu NVS khi reboot.
- **Operator instructions:**
  1. Mở Serial terminal, gõ `test freeze event_bus`.
  2. Bấm đồng hồ đếm: Đúng 15 giây sau, xác nhận thấy log crash và gateway tự reboot.
  3. Sau khi reboot, kiểm tra terminal xác nhận dòng log: `[SUP] CRASH DUMP DETECTED FROM PREVIOUS RUN!` kèm tên task `event_bus` (lệnh thử là `test freeze event_bus`).

---

### 4.14 Boot Sequence tổng thể (khớp `main.c`)

```
app_main()
    ├── 0. board_led_init()                ← tắt LED RGB WS2812 trên board
    ├── 1. nvs_flash_init()
    ├── 2. relay_gpio_init()               ← GPIO 15..18 LOW + pull-down nội (RC-12)
    ├── 3. event_bus_init()                ← queue 64 slot
    ├── 4. relay_controller_init()         ← đăng ký handler, timer an toàn; khôi phục lockout từ NVS (RC-06)
    ├── 5. supervisor_init()               ← mask 0x7F, timeout 15 s, đọc crash dump + esp_reset_reason (SUP-04/05)
    ├── 6. app_rtc_init()                  ← I2C0 GPIO 8/9, DS3231 tuỳ chọn, TZ (RTC-01..03)
    ├── 7. display_init()                  ← OLED, nút GPIO 0/4, buzzer GPIO 5; vẽ đồng hồ (hoặc --:--)
    ├── 8. storage_init()                  ← mount SPIFFS /spiffs, di trú A/B (§4.3)
    ├── 9. sd_logger_init()                ← SPI SD; vắng thẻ → RAM fallback 50 bản ghi
    ├── 10. config_manager_init()          ← nạp /sdcard/config.json (nếu có) hoặc NVS
    ├── 11. wifi_provisioning_init()       ← STA + SoftAP (WP-02, WP-08) + web server
    ├── 12. uplink_init()                  ← MQTT client
    ├── 13. rule_engine_init()             ← nạp rule; không có → rỗng (RE-01)
    ├── 14. scheduler_init()
    ├── 15. ble_adapter_init()             ← nạp danh sách cảm biến TRƯỚC khi quét (BA-01)
    ├── 16. serial_cli_init()
    └── 17. event_bus_start_dispatcher()   ← luôn cuối cùng
```

Log boot phải dùng một mẫu đánh số thống nhất `[BOOT] n/17` (hiện code lẫn `x/16` và `x/17`; đối soát 4.14.1, `[deviation]` 🟡).

**BOOT-01 — Không có relay nào đóng từ lúc cấp điện tới bước 17**, trừ khi có lệnh hợp lệ sau bước 17. Contract: §4.10 FR-RELAY-02. `[hw-check]`

**BOOT-02 — Đồng hồ hiện trong ≤ 1.5 s** từ lúc cấp điện (KPI-BOOT-01). `[hw-check]` — đo bằng timestamp log `[BOOT]` bước 7.

> **Tại sao tách relay_gpio_init và relay_controller_init?** 
> - `relay_gpio_init()` phải chạy **ngay ở Bước 2** trước mọi thao tác phần mềm khác để thiết lập chân GPIO về output mức LOW với pull-down nội, triệt tiêu 100% hiện tượng xung áp trôi nổi (floating voltage) có thể kích đóng nhầm rơ-le sưởi/quạt lúc chip vừa cấp nguồn.
> - `relay_controller_init()` chỉ được gọi **sau khi `event_bus_init()` đã tạo queue thành công** ở Bước 3, bảo đảm việc đăng ký các hàm event handler không bao giờ bị crash do hàng đợi rỗng.

> **Tại sao supervisor_init trước dispatcher?** Supervisor cần sẵn sàng giám sát ngay từ thời điểm dispatcher và các tác vụ bắt đầu nhận tải sự kiện đầu tiên. Dispatcher luôn là bước kích hoạt cuối cùng để mọi module đã đăng ký handler đầy đủ.

> **Tại sao dispatcher start sau cùng?** Nếu start sớm hơn và có event phát sinh trong lúc một module chưa kịp register handler, event đó sẽ bị xử lý thiếu handler hoặc bị mất.

---

## 5. Đặc tả chức năng — Backend

### 5.1 Mô tả tổng quan

Backend (Node.js/Express 4, Prisma 5, PostgreSQL trên Aiven, triển khai Render free tier) làm trung gian giữa Web App và Gateway. Backend là **client** MQTT của broker EMQX Cloud (TLS), không phải broker. Backend là nơi lưu cấu hình cloud và lịch sử, nhưng **gateway vẫn tự chạy được khi backend vắng mặt** (§13).

### 5.2 Chức năng

| ID | Chức năng | Trạng thái |
|---|---|---|
| BE-01 | Quản lý gateway: claim bằng IMEI + PIN, unclaim, xem online/offline | `[implemented]` |
| BE-02 | CRUD thiết bị, lịch, rule; đẩy cấu hình gộp xuống `config/schedule` (retained) | `[implemented]` |
| BE-03 | Nhận telemetry, event, backfill; lưu `TelemetryLog`, `EventLog` | `[implemented]` |
| BE-04 | Chuyển lệnh Web App → `device/{did}/command`, nhận `command_ack` | `[implemented]` |

**BE-05 — Xác thực bắt buộc, mặc định đóng (Must).** Mọi route `/api/v1/**` trừ đăng ký/đăng nhập cần JWT hợp lệ. Thiếu `JWT_SECRET` → server **không khởi động**. Biến `REQUIRE_AUTH` chỉ được tắt xác thực khi đặt tường minh `REQUIRE_AUTH=false` **và** `NODE_ENV !== 'production'`.
- Lý do: hiện thiếu `REQUIRE_AUTH` thì mở toàn bộ; có `'fallback_secret'` khi thiếu `JWT_SECRET`.
- `[implemented]` — Đợt 1 (13/12/2026): `middleware/auth.js` (`isAuthDisabled`, `assertAuthConfig`), `app.js` `startServer`. Test: `website/backend/tests/dot1_backend.test.js` › BE-05

**BE-06 — Kiểm tra chủ sở hữu ở mọi route có `gateway_id` (Must).** Middleware chung gắn bằng `router.param('gateway_id')` cho gateways, devices, schedules, rules, events, telemetry: gateway phải tồn tại và `gateway.userId === req.user.id`, ngược lại 404 (không tiết lộ gateway có tồn tại hay không).
- Lý do: hiện chỉ route gateways kiểm tra; user A đọc/sửa rule, bật relay của user B được nếu biết `gateway_id` (IDOR).
- `[implemented]` — Đợt 1: `middleware/gatewayOwner.js`, `router.param` trong 6 router. Test: `website/backend/tests/dot1_backend.test.js` › BE-06 (20 route), `gateway_claim_pa2.test.js` §4

**BE-07 — Không tự sinh cấu hình điều khiển tải (Q6).** Backend không tạo rule hay lịch nào mà người dùng không tạo. Xoá `ensureDefaultSchedulesAndRules`.
- Lý do: hiện khi gateway không còn rule/lịch nào, backend tạo lại 3 rule (có "bật sưởi < 22 °C") và 2 lịch rồi đẩy xuống thiết bị; cờ "đã seed" chỉ ở RAM nên Render khởi động lại là seed lại → rule người dùng đã xoá tự sống lại.
- `[implemented]` — Đợt 1: xoá seeding trong `broker.js`, `ruleController`, `scheduleController`. Test: `website/backend/tests/dot1_backend.test.js` › BE-07, `mqtt_handlers.test.js`

**BE-08 — Không có endpoint claim ẩn.** Xoá `POST /gateways/register-claim`.
- Lý do: firmware và web app không gọi; endpoint cho mọi user đã đăng nhập đặt `claimCode` tuỳ ý cho gateway chưa có chủ (IMEI suy ra từ MAC công khai) rồi claim, và đổi gateway đã claim đang offline thành `unclaimed`.
- `[implemented]` — Đợt 1. Test: `website/backend/tests/dot1_backend.test.js` › BE-08, `backend_compliance.test.js` §2

**BE-09 — Thiết bị chỉ được tạo bởi người dùng.** Telemetry (đơn và batch) từ `device_id` chưa có trong DB của gateway đó **không** tạo `Device` mới (thiết bị đã biết vẫn được cập nhật). Tạo hoặc đồng bộ rule (kể cả `rules/sync` từ gateway) **không** tạo `Device` cảm biến (không còn `STANDARD_SENSOR_DEFAULTS`); thiết bị chấp hành/relay đích vẫn có thể được đảm bảo như hiện nay. Cảm biến lạ được lưu vào danh sách "phát hiện" (BE-18, từ `ble/discovered`) để web hiển thị nút Thêm. Chỉ thiết bị người dùng thêm mới được đẩy xuống gateway, trong `config/devices` (BE-19) và `ble_sensors`.
- `[deviation]` — đối soát 1.16, 10.1, Đợt 3; mục tiêu: backend của Đợt 3 · contract: FR-BE-03

**BE-18 — Danh sách cảm biến phát hiện (RAM, TTL 10 phút).** Backend subscribe `gateway/+/ble/discovered`, kiểm tra MAC hợp lệ (sai → bỏ), và giữ cảm biến phát hiện **chỉ trong RAM**, theo từng gateway (không có model Prisma, không migration): mục cũ hơn 10 phút (đo bằng `Date.now()`) bị loại; tối đa 32 mục mỗi gateway (mục cũ nhất bị đẩy ra); cảm biến đã đăng ký cho gateway đó (theo MAC) không có trong danh sách. Phục vụ bởi `GET /api/v1/gateways/{gateway_id}/devices/discovered` (§8.3) — mảng JSON các mục `{mac_address, name, rssi, temperature, humidity, last_seen}`; chỉ chủ gateway được gọi (kiểm quyền như mọi route `:gateway_id`, người khác bị từ chối, không lộ dữ liệu).
- Lý do: danh sách chỉ phục vụ việc người dùng chọn cảm biến để thêm; mất khi backend khởi động lại là chấp nhận được và tránh đưa dữ liệu của thiết bị lạ vào DB.
- `[deviation]` — Đợt 3 · contract: FR-BE-03

**BE-19 — Đẩy danh sách thiết bị BLE xuống gateway.** Backend publish danh sách thiết bị BLE của gateway lên topic retained `gateway/{id}/config/devices` (QoS 1, §9.2) mỗi khi một thiết bị BLE được tạo, sửa hoặc xoá và mỗi khi cấu hình đầy đủ được publish lại; xoá retained topic này khi nhận factory reset (BE-17). Hàng rule có `metric` null được gửi xuống với `metric` suy ra bằng đúng quy tắc của firmware (RE-02); `metric` gửi xuống gateway và nhận lại từ `rules/sync` được lưu; API rule yêu cầu `metric` ∈ {temperature, humidity} (400 nếu khác). Backend phải tương thích gateway fw ≤ 2.2.1: `ble_sensors` vẫn nằm trong `config/schedule`. Cột `AutomationRule.metric` (nullable, VarChar 16) cần `prisma db push` trên DB trước khi backend mới được deploy.
- `[deviation]` — Đợt 3 · contract: FR-BE-04, FR-BE-05

**BE-21 — Từ chối rule mâu thuẫn (v1.5.0).** Định nghĩa mâu thuẫn như RE-12. `POST` và `PUT /gateways/{id}/rules` (tạo, sửa, bật lại) trả `409 RULE_CONFLICT` khi rule kết quả mâu thuẫn với một rule khác của gateway đó; khi từ chối không lưu gì (không đổi rule, không tạo dòng thiết bị) và không publish. Thông báo bằng tiếng Việt, nêu rule đang mâu thuẫn theo điều kiện và ngưỡng. Rule không mâu thuẫn với chính nó; rule tắt không mâu thuẫn; rule khác cảm biến, đại lượng hoặc relay không bị từ chối (kể cả quạt và sưởi cùng ON). Rule mâu thuẫn đã lưu được giữ, tắt hoặc xoá được, vẫn được đẩy xuống gateway và vẫn được nhận từ `rules/sync`.
- Lý do: chặn ngay lúc người dùng tạo, trước khi cấu hình tới gateway.
- Kiểm và ghi được xếp hàng theo từng gateway trong một tiến trình backend (`ruleConflicts.js`). Giới hạn: khi chạy nhiều instance, hai yêu cầu đồng thời có thể cùng qua bước kiểm.
- `[implemented]` — contract: FR-BE-06

**BE-22 — Cảnh báo cảm biến hay rớt (v1.5.0).** Nhận `sensor_unstable` (§9.2) → mở **một** cảnh báo loại `sensor_unstable` cho cảm biến đó (`deviceId` = id cảm biến), hiện ở trang Alerts của web với thông báo tiếng Việt nêu tên cảm biến; sự kiện tiếp theo không thêm cảnh báo thứ hai. Cảnh báo đóng 60 phút sau lần rớt cuối (kể cả sau khi backend khởi động lại hoặc gateway đang offline) và đóng khi xoá cảm biến; telemetry không đóng nó. Sự kiện quá cũ hoặc nêu cảm biến không có không mở gì. Không gửi e-mail/push; web app không đổi.
- Lý do: người dùng cần biết cảm biến chập chờn để thay pin hoặc đổi chỗ đặt.
- `[implemented]` — contract: FR-BE-07

#### Verification Contracts — Backend, mô hình cảm biến (v1.3)

**FR-BE-03 — Không tự tạo thiết bị; discovered store (BE-09, BE-18)**
- **Tier:** host (jest, Prisma và MQTT giả) — `website/backend/tests/`
- **Stimulus / Expected:** telemetry đơn và batch từ `device_id` lạ → `prisma.device.create` không được gọi, không lỗi; từ thiết bị đã có → cập nhật bình thường; tạo/sync rule với sensor lạ → không tạo `Device` cảm biến. `handleBleDiscovered(gw, {mac_address:"AA:BB:CC:DD:EE:FF",...})` → `getDiscoveredDevices(gw)` có mục đó; MAC sai → không có; gói thứ 33 → còn 32 mục, mục cũ nhất bị loại; đồng hồ giả +10 phút +1 ms → mục bị loại; MAC của thiết bị đã đăng ký → không có trong danh sách. `GET /devices/discovered` bởi chủ → 200 mảng; bởi người khác → bị từ chối (403/404).
- **Prohibited:** `Device` được tạo từ telemetry hoặc rule; danh sách discovered lẫn dữ liệu giữa hai gateway.
- **Trạng thái:** `[deviation]` — Đợt 3; số test jest hiện có (117) không được giảm.

**FR-BE-04 — Publish `config/devices` (BE-19)**
- **Tier:** host (jest)
- **Stimulus / Expected:** tạo/sửa/xoá thiết bị BLE → `publishDevicesConfig` publish topic `gateway/{id}/config/devices`, QoS 1, retain true, payload `{"devices":[{"device_id","mac_address"}],"updated_at":<epoch>}` chỉ gồm thiết bị BLE của gateway đó; publish lại cấu hình đầy đủ → có cả `config/devices`; nhận `system/factory_reset` → publish payload rỗng retained lên `config/devices` (xoá). `config/schedule` vẫn có `ble_sensors`.
- **Tier (target):** manual — thêm cảm biến trên web cloud → `ble status` của gateway thấy mục (origin cloud) mà không `ble reg` (xem FR-BLE-08 bước 5).
- **Trạng thái:** `[deviation]` — Đợt 3

**FR-BE-05 — `metric` của rule (RE-02, BE-19)**
- **Tier:** host (jest)
- **Stimulus / Expected:** POST rule không có `metric` hoặc `metric:"pressure"` → 400; `temperature`/`humidity` → 201, được lưu, có trong GET và trong `config/schedule` `rules[]`; hàng DB có `metric` null → payload gửi xuống có `metric` suy ra (target `relay_3` hoặc tên chứa `hum` → humidity, còn lại temperature); `rules/sync` từ gateway có `metric` → được lưu.
- **Trạng thái:** `[deviation]` — Đợt 3

**BE-10 — Chịu được việc backend ngủ.** MQTT client của backend dùng `clientId` cố định từ env `MQTT_CLIENT_ID` và `clean: false`, subscribe QoS 1 → broker giữ bản tin QoS 1 khi Render ngủ.
- Không đặt `MQTT_CLIENT_ID` (chạy local) → clientId ngẫu nhiên + clean session, để bản local không chiếm phiên của Render.
- Khi có `MQTT_CLIENT_ID`, backend nối bằng MQTT 5 và xin `sessionExpiryInterval` 7 ngày (604800 s); phiên MQTT 3.1.1 trên EMQX Serverless chỉ được giữ 2 giờ. Broker giữ tối đa 1000 bản tin mỗi phiên.
- Khi nhận SIGTERM, backend bỏ subscribe telemetry trực tiếp và cảm biến phát hiện (vẫn giữ `telemetry/batch`), để hàng đợi dành cho sự kiện.
- Backend chỉ xác nhận (PUBACK) một bản tin QoS 1 sau khi đã xử lý xong; với `telemetry/batch` là sau khi đã ghi vào cơ sở dữ liệu. Khi đang tắt, bản tin chưa xử lý không được xác nhận, nên broker giữ lại và gửi lại ở lần nối sau.
- Lô backfill được ghi bằng một lệnh cho cả lô. Khi cơ sở dữ liệu tạm không dùng được (mất kết nối, quá tải, chỉ đọc, đầy đĩa, thiếu bảng hoặc cột): thử lại 2 lần (sau 1 s và 3 s); vẫn lỗi thì ngừng nhận, không xác nhận lô đó và các bản tin QoS 1 phía sau, rồi nối lại sau 30 s để broker gửi lại. Cơ chế này cần phiên giữ lâu (`MQTT_CLIENT_ID`); chạy local không có biến này thì lô lỗi bị mất.
- Khi cơ sở dữ liệu từ chối chính dữ liệu của lô: ghi từng dòng, chỉ bỏ dòng bị từ chối (đếm vào `rejected_count`). Gateway đã xoá thì bỏ cả lô. `device_id` chứa ký tự điều khiển hoặc Unicode không hợp lệ bị từ chối ngay khi kiểm tra.
- Lỗi không rõ nguyên nhân trong khi cơ sở dữ liệu vẫn trả lời: ghi từng dòng; nếu có dòng ghi được thì chỉ bỏ các dòng lỗi. Nếu không dòng nào ghi được thì chờ gửi lại, quá 3 lần thì ghi log và bỏ lô, để một lô hỏng không chặn mãi các bản tin phía sau.
- Bản tin được gửi lại vì mất kết nối đúng lúc đang xử lý chỉ được xử lý một lần, trong phạm vi một lần chạy của backend. Các loại bản tin khác lô backfill: nếu ghi lỗi thì ghi log và vẫn xác nhận.
- `[implemented]` — Đợt 1: `broker.js` `startBroker`, `render.yaml` `MQTT_CLIENT_ID`. Test: `website/backend/tests/dot1_backend.test.js` › BE-10, `website/backend/tests/mqtt_ack_after_store.test.js`

**BE-11 — Giới hạn khớp với firmware.** Từ chối (400) cấu hình có > 16 rule, > 16 lịch, > 16 cảm biến mỗi gateway; rule thiếu `metric`.
- Giới hạn 16/16/16: `[implemented]` — Đợt 1, `controllers/limits.js`. Test: `website/backend/tests/dot1_backend.test.js` › BE-11. Rule thiếu `metric`: `[deviation]` — Đợt 3

**BE-12 — CORS đúng origin.** Chỉ cho các origin liệt kê trong `ALLOWED_ORIGIN` (danh sách phân tách bằng dấu phẩy) và `http://localhost:*` khi không phải production. Thiếu `ALLOWED_ORIGIN` ở production → không khởi động. Không wildcard `*.github.io`.
- `[deviation]` — hiện phản chiếu mọi origin khi thiếu biến; đối soát 12.4. **Chưa làm ở Đợt 1:** cần đặt `ALLOWED_ORIGIN` trên Render trước, nếu không server ở production sẽ không khởi động

**BE-13 — Lưu trữ telemetry có hạn.** Xoá `TelemetryLog` cũ hơn 30 ngày (biến `TELEMETRY_RETENTION_DAYS`), chạy lúc khởi động và mỗi 24 h khi tiến trình còn thức. `[implemented]` — Đợt 1, `jobs/telemetryRetention.js`. Test: `website/backend/tests/dot1_backend.test.js` › BE-13

**BE-14 — Thời gian của số đo và sự kiện.**
- **Telemetry trực tiếp:** `recordedAt` = `ts` của gateway (chấp nhận tên cũ `timestamp`); gateway chỉ gửi `ts` khi giờ tin cậy (MA-09). Vắng `ts` → giờ server. `ts` sai định dạng, quá 5 phút ở tương lai hoặc cũ hơn 365 ngày → từ chối bản tin. `[implemented]` — `broker.js`, `validation/telemetry.js`
- **Backfill có giờ:** `recordedAt` = giờ gateway, cùng giới hạn như trên. `[implemented]`
- **Backfill có cờ `uptime`** (§4.11 SD-07): mục tiêu là lưu `recordedAt = null` và `uptimeS`; hiện backend lưu bằng giờ nhận batch. `[deviation]` — đối soát 7.6
- **Sự kiện relay, rule, báo thức và ACK:** Backend (`eventTime()` trong `broker.js`) dùng giờ gateway khi giá trị hợp lệ và cũ hơn 10 s; ngược lại (vắng, `0`, ngoài biên, mới trong 10 s hoặc ở tương lai) dùng giờ nhận. Nhờ vậy sự kiện được broker giữ lúc backend ngủ vẫn ghi đúng lúc xảy ra. `[implemented]`

**BE-15 — Migration an toàn.** Thay `prisma db push --accept-data-loss` lúc khởi động bằng `prisma migrate deploy` với migration baseline. `[deferred]` — cần sao lưu DB Aiven trước (đối soát M7)

**BE-16 — Xoá gateway xoá dữ liệu con.** `EventLog`, `TelemetryLog` có `onDelete: Cascade`. `[deviation]` — đối soát 7.5

**BE-20 — Bốn relay luôn có trong danh sách thiết bị.** Relay gắn liền với phần cứng gateway, nên backend tạo sẵn `relay_1`…`relay_4` (tên mặc định, `actuator`) mỗi khi gateway gửi announce, được claim, vừa reset xưởng (sau bước xoá của BE-17) hoặc khi người dùng xoá một relay. Dòng đã có được giữ nguyên, kể cả tên người dùng đặt; trạng thái bật/tắt để trống đến khi gateway báo. Không tạo rule hay lịch (BE-07) và không tạo cảm biến (BE-09). Web không có nút xoá cho relay.
- Lý do: sau reset xưởng danh sách trống, form luật chỉ còn relay của luật đầu tiên nên không tạo được luật cho relay khác, và nút bật/tắt trên trang Tổng quan báo lỗi thiếu thiết bị.
- `[implemented]` — `services/gatewayRelays.js`. Test: `website/backend/tests/gateway_relays.test.js`

**BE-17 — Nhận reset xưởng từ gateway.** Khi nhận `gateway/{id}/system/factory_reset`: gỡ claim (`userId = null`, trạng thái `unclaimed`), xoá rule, lịch, thiết bị của gateway, xoá retained `config/schedule`, ghi `EventLog`. Bản tin announce tiếp theo (PIN mới) mở lại khả năng claim. Backend: `[implemented]` — Đợt 1, `broker.js` `handleGatewayFactoryReset`, test `website/backend/tests/dot1_backend.test.js` › BE-17. Firmware gửi bản tin: `[deviation]` — Đợt 2

**FR-BE-06 — Rule mâu thuẫn qua API (BE-21)**
- **Tier:** host (Jest, gọi qua HTTP API với DB trong bộ nhớ)
- **Stimulus / Expected:** đã có `gt 28` trên relay_1: POST `lt 30` cùng cảm biến, đại lượng, relay (hoặc bí danh) → 409 `RULE_CONFLICT`, số rule và thiết bị không đổi, không publish; PUT làm rule khác thành mâu thuẫn hoặc bật lại rule mâu thuẫn → 409; PUT chính rule đó, tạo rule tắt, khác cảm biến/đại lượng/relay → được nhận.
- **Trạng thái:** `[implemented]` — Jest

**FR-BE-07 — Cảnh báo `sensor_unstable` (BE-22)**
- **Tier:** host (Jest); manual trên board
- **Stimulus / Expected:** đưa sự kiện vào và đọc cảnh báo qua HTTP: một cảnh báo mở; sự kiện thứ hai không thêm; sau 60 phút kể từ lần rớt cuối `checkOfflineAlerts({now})` đóng nó; xoá cảm biến đóng nó; sự kiện quá cũ hoặc cảm biến lạ không mở.
- **Trạng thái:** `[implemented]` — Jest; board chưa nghiệm thu

### 5.3 Technology Stack (thực tế)

| Thành phần | Dùng |
|---|---|
| Runtime | Node.js, Express 4 |
| Database | PostgreSQL (Aiven), Prisma 5 |
| MQTT | EMQX Cloud Serverless (TLS 8883), thư viện `mqtt` |
| Mật khẩu | scrypt + salt, so sánh `timingSafeEqual` |
| Triển khai | Render (free tier, ngủ khi không có HTTP), `render.yaml` |
| Test | Jest (`website/backend/tests/*.test.js`) |

---

## 6. Đặc tả chức năng — Web App

### 6.1 Mô tả tổng quan

Giao diện duy nhất để user quản lý hệ thống (không có mobile app). Mọi thao tác CRUD — bao gồm cấu hình thiết bị, schedule, rule, lịch cá nhân — đều thực hiện trên Web.

### 6.2 Các trang chức năng

#### 6.2.1 Dashboard

| Thành phần | Mô tả |
|---|---|
| Gateway status | Online/Offline (dựa trên MQTT LWT) |
| Thiết bị overview | Số lượng thiết bị online/offline |
| Schedule sắp tới | 3–5 schedule gần nhất |
| Telemetry real-time | Nhiệt độ, trạng thái thiết bị mới nhất |

#### 6.2.2 Quản lý thiết bị

| Chức năng | Mô tả |
|---|---|
| Thêm thiết bị | Form: device_id, tên, MAC (BLE). Mục "Cảm biến phát hiện" lấy từ `GET .../devices/discovered` (BE-18), liệt kê cảm biến lạ gateway thấy, nút Thêm tạo thiết bị BLE với device_id, tên, MAC điền sẵn từ mục phát hiện (BE-09, `[deviation]` — Đợt 3). Thiết bị MQTT: `[deferred]` |
| Sửa thiết bị | Cập nhật tên, cấu hình |
| Xóa thiết bị | Xóa khỏi hệ thống + xóa rule liên quan |
| Xem trạng thái | Online/offline, last_seen, telemetry cuối cùng |
| Điều khiển | Nút ON/OFF cho actuator (gửi lệnh qua MQTT → Gateway) |

#### 6.2.3 Quản lý Schedule

| Chức năng | Mô tả |
|---|---|
| Danh sách schedule | Bảng: giờ, ngày lặp, loại, trạng thái, hành động |
| Thêm automation | Form: giờ, ngày lặp, thiết bị đích, lệnh (ON/OFF/SET) |
| Thêm alarm | Form: giờ, ngày lặp, tiêu đề, buzzer on/off |
| Thêm personal event | Form: giờ, ngày, tiêu đề (hiển thị trên OLED) |
| Sửa/Xóa | Inline edit hoặc modal |
| Bật/Tắt | Toggle enable/disable từng entry |

#### 6.2.4 Quản lý Automation Rule

| Chức năng | Mô tả |
|---|---|
| Danh sách rule | Bảng: sensor, điều kiện, threshold, target, action |
| Thêm rule | Form: IF [cảm biến] [nhiệt độ/độ ẩm] [>/<] [ngưỡng] THEN [relay] = [ON/OFF]. Trường đại lượng (`metric`: nhiệt độ/độ ẩm) bắt buộc (§4.7 RE-02, BE-19, `[deviation]` — Đợt 3) |
| Sửa/Xóa | |
| Bật/Tắt | Toggle enable/disable |

#### 6.2.5 Lịch sử sự kiện

| Chức năng | Mô tả |
|---|---|
| Timeline | Danh sách event theo thời gian |
| Lọc | Theo loại (automation, alarm, sensor, sync...) |
| Xem chi tiết | Thời gian, loại, payload |

#### 6.2.6 Cài đặt

| Chức năng | Mô tả |
|---|---|
| Thông tin gateway | gateway ID, IMEI, phiên bản firmware **thật** từ announce; không biết → hiện "không rõ" (hiện hiện số giả "1.6.0": `[deviation]`, đối soát 5.4) |
| Đổi broker, Wi-Fi reset, OTA từ cloud | `[deferred]` — làm tại chỗ qua web local |

---

## 7. Mô hình dữ liệu

### 7.1 ERD (Entity Relationship Diagram)

```
┌──────────┐     1:N     ┌──────────┐
│   User   │────────────►│  Gateway  │
└──────────┘             └────┬─────┘
                              │ 1:N
              ┌───────────────┼───────────────┐
              ▼               ▼               ▼
        ┌──────────┐   ┌──────────┐   ┌──────────────┐
        │  Device  │   │ Schedule │   │ AutomationRule│
        └────┬─────┘   └──────────┘   └──────────────┘
             │ 1:N
             ▼
        ┌──────────┐
        │ EventLog │
        └──────────┘
```

### 7.2 Bảng dữ liệu chi tiết

#### 7.2.1 User

| Field | Type | Constraint | Mô tả |
|---|---|---|---|
| id | INT | PK, AUTO_INCREMENT | |
| username | VARCHAR(64) | UNIQUE, NOT NULL | |
| email | VARCHAR(128) | UNIQUE | |
| password_hash | VARCHAR(256) | NOT NULL | scrypt + salt |
| created_at | TIMESTAMP | DEFAULT NOW() | |

#### 7.2.2 Gateway

| Field | Type | Constraint | Mô tả |
|---|---|---|---|
| id | VARCHAR(32) | PK | VD: "gateway_001" |
| user_id | INT | FK → User.id | |
| name | VARCHAR(64) | NOT NULL | VD: "Đồng hồ phòng khách" |
| status | ENUM | 'online','offline' | Cập nhật qua MQTT LWT |
| last_seen | TIMESTAMP | | Thời điểm cuối cùng nhận message |
| firmware_version | VARCHAR(16) | | VD: "1.0.0" |
| timezone | VARCHAR(64) | | VD: "ICT-7" |
| created_at | TIMESTAMP | DEFAULT NOW() | |

#### 7.2.3 Device

| Field | Type | Constraint | Mô tả |
|---|---|---|---|
| id | INT | PK, AUTO_INCREMENT | |
| device_id | VARCHAR(32) | UNIQUE theo `(gateway_id, device_id)` | VD: "sensor_01"; hai nhà cùng có `relay_1` |
| gateway_id | VARCHAR(32) | FK → Gateway.id | |
| name | VARCHAR(64) | NOT NULL | VD: "Cảm biến nhiệt phòng ngủ" |
| device_type | ENUM | 'sensor','actuator' | |
| protocol | ENUM | 'ble','mqtt' | |
| mac_address | VARCHAR(18) | NULLABLE | Cho BLE: "AA:BB:CC:DD:EE:FF" |
| mqtt_topic | VARCHAR(128) | NULLABLE | Cho MQTT |
| capabilities | JSON | | VD: ["temperature","humidity"] |
| status | ENUM | 'online','offline','unknown' | |
| last_seen | TIMESTAMP | | |
| last_value | FLOAT | NULLABLE | Giá trị telemetry cuối cùng |
| created_at | TIMESTAMP | DEFAULT NOW() | |

#### 7.2.4 Schedule

| Field | Type | Constraint | Mô tả |
|---|---|---|---|
| id | INT | PK, AUTO_INCREMENT | |
| gateway_id | VARCHAR(32) | FK → Gateway.id | |
| type | ENUM | 'automation','alarm','personal_event' | |
| hour | TINYINT | 0-23, NOT NULL | |
| minute | TINYINT | 0-59, NOT NULL | |
| repeat_days | VARCHAR(32) | NULLABLE | VD: "MON,TUE,WED,THU,FRI" — cho lịch lặp |
| one_time_date | DATE | NULLABLE | VD: "2026-08-20" — cho sự kiện 1 lần |
| enabled | BOOLEAN | DEFAULT true | |
| target_device_id | VARCHAR(32) | NULLABLE, FK → Device.device_id | Cho automation |
| action_command | VARCHAR(32) | NULLABLE | Cho automation: "ON","OFF" |
| title | VARCHAR(64) | NULLABLE | Cho alarm/personal_event |
| buzzer | BOOLEAN | DEFAULT false | Bật buzzer khi trigger? |
| created_at | TIMESTAMP | DEFAULT NOW() | |
| updated_at | TIMESTAMP | ON UPDATE NOW() | |

> **Ghi chú:** `repeat_days` và `one_time_date` là **mutually exclusive** — mỗi entry chỉ dùng 1 trong 2. Validation tại Backend: nếu có `one_time_date` thì `repeat_days` phải NULL và ngược lại.

#### 7.2.5 AutomationRule

| Field | Type | Constraint | Mô tả |
|---|---|---|---|
| id | INT | PK, AUTO_INCREMENT | |
| gateway_id | VARCHAR(32) | FK → Gateway.id | |
| sensor_device_id | VARCHAR(32) | FK → Device.device_id | Sensor trigger |
| condition_type | ENUM | 'gt','lt' | `eq` bị bỏ: so bằng số thực không có nghĩa với cảm biến |
| metric | ENUM | 'temperature','humidity' | **mới**, bắt buộc ở API (§4.7 RE-02); cột nullable ở DB (VarChar 16) để hàng cũ còn đọc được, hàng null được suy ra khi gửi xuống (BE-19) |
| threshold | FLOAT | NOT NULL | Ngưỡng so sánh |
| hysteresis | FLOAT | DEFAULT 1.5 | Biên trễ chống dao động tiếp điểm rơ-le (mặc định 1.5) |
| target_device_id | VARCHAR(32) | FK → Device.device_id | Actuator đích |
| action_command | VARCHAR(32) | NOT NULL | "ON","OFF","SET:75" |
| enabled | BOOLEAN | DEFAULT true | |
| created_at | TIMESTAMP | DEFAULT NOW() | |

#### 7.2.6 EventLog

| Field | Type | Constraint | Mô tả |
|---|---|---|---|
| id | BIGINT | PK, AUTO_INCREMENT | |
| gateway_id | VARCHAR(32) | FK → Gateway.id | |
| event_type | VARCHAR(32) | NOT NULL | VD: "rule_executed","alarm_stopped","sync_completed" |
| device_id | VARCHAR(32) | NULLABLE | Thiết bị liên quan |
| payload | JSON | NULLABLE | Chi tiết sự kiện |
| occurred_at | TIMESTAMP | NOT NULL | Thời điểm xảy ra (từ RTC gateway) |
| synced_at | TIMESTAMP | NULLABLE | Thời điểm đồng bộ thành công |

#### 7.2.7 TelemetryLog (Should-have)

| Field | Type | Constraint | Mô tả |
|---|---|---|---|
| id | BIGINT | PK, AUTO_INCREMENT | |
| device_id | VARCHAR(32) | FK → Device.device_id | |
| value | FLOAT | NOT NULL | |
| unit | VARCHAR(16) | | VD: "°C", "%", "lux" |
| recorded_at | TIMESTAMP | NOT NULL | |

### 7.3 Schema cấu hình gateway (v1.1 — một schema duy nhất, có version)

Một tài liệu JSON dùng chung cho: bản tin `config/schedule` (cloud → gateway), `rules/sync` / `schedule/sync` (gateway → cloud), và nội dung các file storage (§4.3).

```json
{
  "schema": 1,
  "updated_at": "2026-12-13T08:00:00Z",
  "timezone": "Asia/Ho_Chi_Minh",
  "schedules": [
    {"id": 101, "type": "automation", "hour": 7, "minute": 0,
     "repeat_days": [1,2,3,4,5], "one_time_date": null, "enabled": true,
     "target_device_id": "relay_4", "action_command": "ON"},
    {"id": 201, "type": "alarm", "hour": 6, "minute": 30,
     "repeat_days": null, "one_time_date": "2026-12-20", "enabled": true,
     "title": "Dậy đi học", "buzzer": true}
  ],
  "rules": [
    {"id": 1, "sensor_device_id": "sensor_temp_01", "metric": "temperature",
     "condition_type": "gt", "threshold": 30.0, "hysteresis": 1.5, "cooldown_s": 60,
     "target_device_id": "relay_1", "action_command": "ON", "enabled": true}
  ],
  "ble_sensors": [
    {"device_id": "sensor_temp_01", "name": "Phòng ngủ", "mac": "A4:C1:38:12:34:56",
     "metrics": ["temperature", "humidity"]}
  ]
}
```

**CS-01 — Một cách viết cho mỗi trường.** `repeat_days`: mảng số 0 = CN … 6 = T7, hoặc `null`. `one_time_date`: `"YYYY-MM-DD"` hoặc `null`; đúng một trong hai khác `null`. `type` ∈ {`automation`, `alarm`}. Rule dùng `sensor_device_id`, `condition_type` ∈ {`gt`,`lt`}, `metric` ∈ {`temperature`,`humidity`} (bắt buộc; thiếu thì chỉ được suy ra một lần theo RE-02 khi nạp dữ liệu cũ). Danh sách cảm biến đi riêng trên `config/devices` (§9.2); `ble_sensors` trong `config/schedule` chỉ còn để tương thích fw ≤ 2.2.1.
- Lý do: hiện firmware nhận 3 cách viết cho ngày lặp (`repeat_days` chuỗi, `repeat_days_indices`, `repeat_days_mask`) và nhiều alias (`device_id`/`sensor_device_id`, `condition`/`condition_type`); backend thì gán `sensor_temp_01` khi thiếu cảm biến (`broker.js:947`). Mỗi alias là một đường dữ liệu không được test.
- `[deviation]` — đối soát 7.7, Đợt 3

**CS-02 — Từ chối thay vì đoán.** Trường thiếu, sai kiểu, khoá lạ, hoặc `schema` khác 1 → **cả tài liệu** bị từ chối (gateway: giữ cấu hình cũ, publish `config/ack` lỗi; backend: HTTP 400). Không có giá trị mặc định cho `sensor_device_id`, `metric`, `target_device_id`.
- `[deviation]` — Đợt 3

**CS-03 — Bản mới hơn thắng.** `updated_at` do bên sửa đặt. Bên nhận chỉ áp dụng nếu `updated_at` mới hơn bản đang có (§4.6 MA-06).
- `[deviation]` — đối soát 10.3, Đợt 3

**CS-04 — Di trú.** `[deviation]` — Đợt 3. Gateway đọc được định dạng cũ (không có `schema`) **chỉ một lần** lúc boot đầu tiên với firmware mới, chuyển sang schema 1 và lưu lại (§4.3.3). Sau đó định dạng cũ bị từ chối như CS-02.

**Thiết bị MQTT, `parser_type`, `bindkey`, Xiaomi MiBeacon:** `[deferred]` (§15).

### 7.5 Đặc tả Cấu trúc Bản tin Sự kiện (Event Payload Schema — MQTT & Offline MicroSD)

> **Lưu ý kiến trúc:** Gateway không lưu trữ file JSON sự kiện tích lũy trên bộ nhớ Flash SPIFFS để triệt tiêu hao mòn chip nhớ (wear-leveling protection).
> - **Khi Online:** Sự kiện được publish trực tiếp lên MQTT topic `gateway/{id}/events` (QoS 1).
> - **Khi Offline:** Sự kiện được đóng gói thành bản ghi nhị phân 172 bytes (`sync_queue_record_t`, `record_type = 0x02`) lưu vào `sync_queue.bin` trên thẻ nhớ MicroSD, trong đó trường `payload` chứa chuỗi JSON dưới đây (tối đa 128 bytes).

*Ví dụ bản tin Rule Event:*
```json
{
  "type": "rule_executed",
  "ts": 1723621234,
  "rule_id": 1,
  "target": "fan_01",
  "command": "ON"
}
```

*Ví dụ bản tin Alarm Event:*
```json
{
  "type": "alarm_stopped",
  "ts": 1723621567,
  "schedule_id": 201
}
```

*Ví dụ bản tin Automation Event:*
```json
{
  "type": "automation_triggered",
  "ts": 1723621800,
  "schedule_id": 101,
  "target": "bedroom_light",
  "command": "ON"
}
```

---

## 8. Đặc tả API Backend

### 8.1 Base URL

```
http://{backend_host}:{port}/api/v1
```

### 8.2 Gateway APIs

#### GET /gateways/{gateway_id}

Lấy thông tin gateway.

**Response 200:**
```json
{
  "id": "gateway_001",
  "name": "Đồng hồ phòng khách",
  "status": "online",
  "last_seen": "2026-08-14T14:50:00Z",
  "firmware_version": "1.0.0",
  "timezone": "ICT-7"
}
```


#### Ghép nối (claim) gateway — luồng thực tế (v1.1)

1. Gateway sinh **claim PIN** 6 ký tự (NVS), hiện trên OLED trang 4/4 và trang setup SoftAP. CLI `config reset-pin` đổi PIN.
2. Gateway publish retained `gateway/{id}/announce` `{gateway_id, imei, mac, fw_version, claim_pin_hash}` (§4.6 MA-05). Backend tạo/cập nhật bản ghi `unclaimed` với hạn claim 24 h.
3. Người dùng nhập IMEI + PIN trên Web App → `POST /gateways/claim`.

**IMEI không phải bí mật.** IMEI được tính tất định từ MAC (`config_manager.c:29`), MAC phát công khai qua sóng. Bí mật duy nhất là **PIN**, và PIN chỉ được xuất hiện ở nơi cần có mặt vật lý: OLED, SoftAP, web local có API key (§4.12 CFG-03).

#### POST /gateways/claim

**Request:** `{"imei": "<15 chữ số, Luhn hợp lệ>", "claim_pin": "<6 ký tự>", "name": "<tuỳ chọn>"}` (`claim_code` được nhận như alias của `claim_pin`).

| Kết quả | HTTP hiện tại | HTTP yêu cầu v1.1 |
|---|:-:|:-:|
| Thành công: gán `userId`, xoá PIN khỏi DB, trạng thái `online` | 200 | 200 |
| IMEI không tồn tại | 404 `GATEWAY_NOT_FOUND` | **403** |
| Gateway đã có chủ | 409 `GATEWAY_ALREADY_CLAIMED` | **403** |
| Sai PIN hoặc hết hạn (> 24 h từ announce gần nhất) | 403 | 403 |
| > 10 lần / 15 phút / IP | 429 | 429 |

**CL-01 — Không tiết lộ trạng thái gateway qua mã lỗi.** Mọi thất bại trừ 429 trả cùng 403 và cùng thông báo. Lý do: 404/409 cho phép dò IMEI nào tồn tại và đã có chủ. `[deviation]` — Đợt 1

- Luồng claim IMEI + PIN, rate limit, hết hạn: `[implemented]` (`gatewayController.js:236–300`, `routes/gateways.js:9–62`).
- So sánh PIN bằng `claim_pin_hash` (MA-05): `[deviation]`, Đợt 2.

**Giới hạn đã biết (chấp nhận, ghi rõ):** mọi gateway dùng chung tài khoản MQTT, nên ai có tài khoản đó có thể publish `announce` giả cho một `gateway_id` chưa có chủ với PIN của họ. Khắc phục triệt để = credential MQTT riêng từng gateway + ACL (`[deferred]`, §12.4).

#### POST /gateways/{gateway_id}/unclaim

Chủ sở hữu bỏ ghép nối → backend publish `system/unclaim`; gateway đổi PIN và announce lại. `[implemented]`

#### ~~POST /gateways/register-claim~~ — xoá (§5 BE-08)

Firmware không gọi endpoint này. Nó cho phép người dùng bất kỳ đặt PIN cho gateway chưa có chủ. `[deviation]` — xoá ở Đợt 1.

**Verification Contract — FR-CLAIM-01**
- **Tier:** host (Jest, `website/backend/tests/`) — một phần có (`claim` lifecycle, `register-claim` trả 404); thiếu: PIN đúng cho gateway đã có chủ trả 403, lần claim thứ 11 trong 15 phút trả 429.
- **Prohibited:** claim thành công lần hai với cùng PIN; phản hồi khác nhau giữa "sai PIN", "không tồn tại", "đã có chủ" (CL-01).

#### PUT /gateways/{gateway_id}

Cập nhật thông tin gateway.

**Request Body:**
```json
{
  "name": "Đồng hồ phòng ngủ"
}
```

### 8.3 Device APIs

#### GET /gateways/{gateway_id}/devices

Lấy danh sách thiết bị.

**Response 200:**
```json
[
  {
    "id": 1,
    "device_id": "sensor_01",
    "name": "Cảm biến nhiệt phòng ngủ",
    "device_type": "sensor",
    "protocol": "ble",
    "mac_address": "AA:BB:CC:DD:EE:FF",
    "status": "online",
    "last_seen": "2026-08-14T14:48:00Z",
    "last_value": 28.5
  }
]
```

#### POST /gateways/{gateway_id}/devices

Thêm thiết bị mới.

**Request Body:**
```json
{
  "device_id": "sensor_02",
  "name": "Cảm biến độ ẩm",
  "device_type": "sensor",
  "protocol": "ble",
  "mac_address": "11:22:33:44:55:66"
}
```

**Response 201:**
```json
{
  "id": 2,
  "device_id": "sensor_02",
  "message": "Device created successfully"
}
```


#### GET /gateways/{gateway_id}/devices/discovered

Cảm biến BLE gateway nhìn thấy nhưng chưa đăng ký (BE-18). Chỉ chủ gateway. Danh sách chỉ ở RAM, mục sống 10 phút, tối đa 32 mục. `[deviation]` — Đợt 3.

**Response 200:**
```json
[
  {"mac_address": "A4:C1:38:12:34:56", "name": "ATC_123456", "rssi": -67,
   "temperature": 24.6, "humidity": 55.0, "last_seen": "2026-12-14T08:00:00Z"}
]
```
`humidity` vắng hoặc `null` khi cảm biến không đo độ ẩm.

#### PUT /gateways/{gateway_id}/devices/{device_id}

Cập nhật thiết bị.

#### DELETE /gateways/{gateway_id}/devices/{device_id}

Xóa thiết bị (cascade xóa rule liên quan).

#### POST /gateways/{gateway_id}/devices/{device_id}/command

Gửi lệnh điều khiển thiết bị (chuyển tiếp qua MQTT Downlink → Gateway).

**Request Body:**
```json
{
  "command": "ON",
  "ttl_seconds": 60
}
```

**Response 202 Accepted:**
```json
{
  "command_id": "550e8400-e29b-41d4-a716-446655440000",
  "status": "QUEUED",
  "message": "Command queued for gateway 'gw_smartclock_01'"
}
```

### 8.4 Schedule APIs

#### GET /gateways/{gateway_id}/schedules

Lấy tất cả schedule (automation + alarm + personal event).

**Query params:**
- `type` (optional): `automation` | `alarm` | `personal_event`

**Response 200:**
```json
[
  {
    "id": 101,
    "type": "automation",
    "hour": 7,
    "minute": 0,
    "repeat_days": "MON,TUE,WED,THU,FRI",
    "enabled": true,
    "target_device_id": "bedroom_light",
    "action_command": "ON",
    "title": null,
    "buzzer": false
  },
  {
    "id": 201,
    "type": "alarm",
    "hour": 6,
    "minute": 30,
    "repeat_days": "MON,TUE,WED,THU,FRI",
    "enabled": true,
    "target_device_id": null,
    "action_command": null,
    "title": "Dậy đi học",
    "buzzer": true
  }
]
```

#### POST /gateways/{gateway_id}/schedules

Tạo schedule mới.

**Request Body (automation):**
```json
{
  "type": "automation",
  "hour": 17,
  "minute": 30,
  "repeat_days": "MON,TUE,WED,THU,FRI,SAT,SUN",
  "target_device_id": "living_light",
  "action_command": "ON"
}
```

**Request Body (alarm):**
```json
{
  "type": "alarm",
  "hour": 6,
  "minute": 30,
  "repeat_days": "MON,TUE,WED,THU,FRI",
  "title": "Dậy đi học",
  "buzzer": true
}
```

**Request Body (personal_event — sự kiện một lần):**
```json
{
  "type": "personal_event",
  "hour": 14,
  "minute": 0,
  "one_time_date": "2026-08-20",
  "title": "Họp nhóm đồ án",
  "buzzer": false
}
```

> **Lưu ý:** `personal_event` dùng `one_time_date` thay vì `repeat_days`. Hai field này **mutually exclusive** — Backend validate và trả `400 VALIDATION_ERROR` nếu cả hai cùng có giá trị (xem §8.9).

**Response 201:**
```json
{
  "id": 102,
  "message": "Schedule created successfully"
}
```


#### PUT /gateways/{gateway_id}/schedules/{id}

Cập nhật schedule.

#### DELETE /gateways/{gateway_id}/schedules/{id}

Xóa schedule.

#### PATCH /gateways/{gateway_id}/schedules/{id}/toggle

Bật/tắt schedule.

**Request Body:**
```json
{
  "enabled": false
}
```

### 8.5 Automation Rule APIs

#### GET /gateways/{gateway_id}/rules

Lấy danh sách rule.

**Response 200:**
```json
[
  {
    "id": 1,
    "sensor_device_id": "sensor_01",
    "metric": "temperature",
    "condition_type": "gt",
    "threshold": 30.0,
    "hysteresis": 1.5,
    "target_device_id": "fan_01",
    "action_command": "ON",
    "enabled": true
  }
]
```

#### POST /gateways/{gateway_id}/rules

Tạo rule mới.

**Request Body:**
```json
{
  "sensor_device_id": "sensor_01",
  "metric": "temperature",
  "condition_type": "gt",
  "threshold": 30.0,
  "hysteresis": 1.5,
  "target_device_id": "fan_01",
  "action_command": "ON"
}
```

`metric` bắt buộc, ∈ {`temperature`, `humidity`}; thiếu hoặc giá trị khác → HTTP 400 (RE-02, BE-19). `[deviation]` — Đợt 3


#### PUT /gateways/{gateway_id}/rules/{id}

Cập nhật rule.

**409 `RULE_CONFLICT`** (POST và PUT, v1.5.0, BE-21) — rule kết quả đang bật mâu thuẫn với một rule khác; không lưu, không publish. `[implemented]`
```json
{"error": {"code": "RULE_CONFLICT", "message": "<thông báo tiếng Việt>", "status": 409}}
```

#### DELETE /gateways/{gateway_id}/rules/{id}

Xóa rule.




### 8.6 Đồng bộ cấu hình và dữ liệu (chỉ MQTT)

Gateway không gọi HTTP tới backend. Cấu hình xuống: một bản tin retained `config/schedule` theo schema §7.3. Sửa tại chỗ lên: `rules/sync`, `schedule/sync` (§4.6 MA-06). Dữ liệu lên: `telemetry`, `health`, `events`, `alarm`, `telemetry/batch`. Bảng topic đầy đủ và trạng thái: §4.6.4.

### 8.7 Event Log APIs (Web App gọi)

#### GET /gateways/{gateway_id}/events

Lấy lịch sử sự kiện.

**Query params:**
- `type` (optional): lọc loại event
- `from` (optional): timestamp bắt đầu
- `to` (optional): timestamp kết thúc
- `limit` (optional, default 50): số lượng tối đa
- `offset` (optional, default 0): phân trang

### 8.8 Telemetry APIs (Should-have)

#### GET /gateways/{gateway_id}/devices/{device_id}/telemetry

Lấy lịch sử telemetry.

**Query params:**
- `from`, `to`, `limit`, `offset`

### 8.9 Error Response Format

Tất cả các endpoint trả về lỗi đều sử dụng chung format JSON sau:

```json
{
  "error": {
    "code": "DEVICE_NOT_FOUND",
    "message": "Device with id 'sensor_99' not found in gateway 'gateway_001'",
    "status": 404
  }
}
```

#### Bảng mã lỗi

| HTTP Status | Error Code | Mô tả | Ví dụ tình huống |
|---|---|---|---|
| 400 | `VALIDATION_ERROR` | Request body không hợp lệ | Thiếu field bắt buộc, `hour` ngoài [0-23], `repeat_days` và `one_time_date` cùng có giá trị |
| 400 | `INVALID_DEVICE_PROTOCOL` | Protocol không hợp lệ | `protocol` không phải "ble" hoặc "mqtt" |
| 400 | `ERR_RELAY_INTERLOCK_CONFLICT` | Xung đột khóa liên động an toàn | Nhận lệnh bật Máy sưởi (Relay 2) khi Quạt (Relay 1) đang chạy (lệnh sưởi bị từ chối) |
| 404 | `GATEWAY_NOT_FOUND` | Không tìm thấy gateway | `gateway_id` không tồn tại trong DB |
| 404 | `DEVICE_NOT_FOUND` | Không tìm thấy thiết bị | `device_id` không tồn tại hoặc không thuộc gateway |
| 404 | `SCHEDULE_NOT_FOUND` | Không tìm thấy schedule | `schedule.id` không tồn tại |
| 404 | `RULE_NOT_FOUND` | Không tìm thấy rule | `rule.id` không tồn tại |
| 409 | `DEVICE_ID_CONFLICT` | `device_id` đã tồn tại | POST /devices với `device_id` trùng |
| 409 | `DEVICE_IN_USE` | Thiết bị đang được rule tham chiếu | Xóa sensor/actuator đang có rule (nếu không cascade) |
| 409 | `RULE_CONFLICT` | Rule mâu thuẫn với rule đang bật (BE-21, v1.5.0) | Đã có "trên 28 °C bật quạt", tạo "dưới 30 °C tắt quạt" cùng cảm biến, cùng relay |
| 409 | `ERR_RELAY_DWELL_LOCKED` | Relay đang trong thời gian trễ bảo vệ | Nhận lệnh đóng/ngắt Relay 3 (máy nén) khi chưa hết 180s Dwell Time |
| 409 | `ERR_RELAY_LOCKOUT_ACTIVE` | Khóa an toàn máy sưởi đang kích hoạt (300s) | Nhận lệnh bật Máy sưởi (Relay 2) khi đang trong 300s Lockout sau sự cố ngắt khẩn cấp |
| 422 | `GATEWAY_OFFLINE` | Gateway không online | POST /command nhưng gateway đang offline |
| 429 | `CLAIM_RATE_LIMITED` | Quá giới hạn thử claim | > 10 lần trong 15 phút / IP |
| 500 | `INTERNAL_ERROR` | Lỗi server không xác định | DB connection fail, unhandled exception |

#### Ví dụ response lỗi theo endpoint

**POST /gateways/{gateway_id}/devices — 400:**
```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Field 'device_id' is required and must be 1-32 characters",
    "status": 400
  }
}
```

**POST /gateways/{gateway_id}/devices — 409:**
```json
{
  "error": {
    "code": "DEVICE_ID_CONFLICT",
    "message": "Device 'sensor_01' already exists in gateway 'gateway_001'",
    "status": 409
  }
}
```

**POST /gateways/{gateway_id}/devices/{device_id}/command — 422:**
```json
{
  "error": {
    "code": "GATEWAY_OFFLINE",
    "message": "Gateway 'gateway_001' is currently offline. Command queued.",
    "status": 422
  }
}
```

**POST /gateways/{gateway_id}/schedules — 400:**
```json
{
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Fields 'repeat_days' and 'one_time_date' are mutually exclusive. Provide only one.",
    "status": 400
  }
}
```

---

## 9. Đặc tả giao thức MQTT

### 9.1 Topic

Bảng topic chuẩn (hướng, QoS, retain, trạng thái) nằm **duy nhất** ở §4.6.4 để tránh hai bảng lệch nhau như v1.0.

### 9.2 Payload

Tất cả payload là JSON UTF-8.

**`telemetry`** (GW → cloud, QoS 0) — §4.6 MA-09 (VD-08, VD-28):
```json
{"v": 1, "device_id": "sensor_temp_01", "temperature": 28.50, "humidity": 61.00,
 "ts": 1765612800, "uptime_s": 86400, "valid": true}
```
`v` luôn bằng `1`. `humidity` vắng mặt khi cảm biến không đo (§4.5 BA-05). `ts` (UTC epoch) **chỉ** có mặt khi `rtc_is_valid() == true` và bị bỏ khi đồng hồ chưa tin cậy. Bản tin định kỳ gateway: `{"v":1[,"ts":...],"uptime_s":...,"free_heap":...,"ip":"...","rtc_time":"..."[,"temperature":...,"humidity":...]}`. Backend (`broker.js`) ưu tiên `data.ts ?? data.timestamp` làm `recordedAt` sau khi kiểm tra hợp lệ; từ chối bản tin nếu `ts` sai định dạng/ngoài biên.

**`config/devices`** (cloud → GW, QoS 1, **retained**; v1.3, BA-11, BE-19) — `[deviation]` mục tiêu fw 2.3.0:
```json
{"devices": [{"device_id": "sensor_temp_01", "mac_address": "A4:C1:38:12:34:56"},
             {"device_id": "sensor_new_02", "mac_address": ""}],
 "updated_at": 1765612800}
```
`mac_address` rỗng = chưa gán MAC (gateway ghép theo tên một lần, BA-03). Danh sách rỗng `{"devices":[]}` là hợp lệ và xoá mọi mục `origin=cloud`. Retained rỗng (xoá, factory reset) không đổi gì ở gateway.

**`ble/discovered`** (GW → cloud, QoS 1, không retain; v1.3, BA-02) — `[deviation]` mục tiêu fw 2.3.0:
```json
{"mac_address": "A4:C1:38:12:34:56", "name": "ATC_123456", "rssi": -67,
 "temperature": 24.6, "humidity": 55.0, "format": "bthome"}
```
Một đối tượng cho mỗi bản tin; `humidity` vắng khi gói không có độ ẩm (BA-05); tối đa 1 bản tin mỗi 60 s cho mỗi MAC.

**`health`** (GW → cloud, QoS 0, mỗi `publish_interval_s`):
```json
{"uptime_s": 86400, "free_heap": 123456, "largest_free_block": 65536,
 "ip": "192.168.1.50", "rssi": -61, "rtc_valid": true, "fw_version": "2.1.0"}
```

**`device/{did}/command`** (cloud → GW, QoS 1):
```json
{"command_id": "550e8400-e29b-41d4-a716-446655440000", "command": "ON",
 "ttl_seconds": 60, "issued_at": 1765612800, "source": "web_app"}
```

**`device/{did}/command_ack`** (GW → cloud, QoS 1):
```json
{"command_id": "550e8400-...", "success": false, "error_code": 3,
 "message": "Cannot turn ON Heater while Fan is running", "executed_at": 1765612801}
```
ACK của relay có thêm `relay_id` và `state` (`"ON"`/`"OFF"`). `executed_at` là UTC epoch (giây) khi đồng hồ gateway tin cậy (`rtc_is_valid()`). Khi chưa có giờ tin cậy, ACK từ relay và ACK `INVALID_CMD` gửi `0`; ACK `EXPIRED` gửi giờ ước lượng theo neo tương đối của bộ lọc lệnh. Trường này không bao giờ mang uptime.

Các mã fw 2.4.0 thực sự gửi:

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

Mã `6` (RC-04) và `7` (RC-07) là yêu cầu `[deviation]`, firmware chưa gửi.

**Giờ của sự kiện** (`events` khi relay đổi trạng thái, `device/{did}/action`, `alarm`): có trường `timestamp` (UTC epoch) khi đồng hồ tin cậy và bỏ hẳn trường này khi chưa. Backend (`eventTime()` trong `broker.js`) dùng giờ gateway khi giá trị hợp lệ và cũ hơn 10 s; ngược lại (vắng, `0`, ngoài biên, mới trong 10 s hoặc ở tương lai) dùng giờ nhận. Nhờ vậy sự kiện được broker giữ lúc backend ngủ vẫn ghi đúng lúc xảy ra.

**`events` — `sensor_unstable`** (GW → cloud, QoS 1, không retain; v1.5.0, BA-15, BE-22) — `[implemented]`:
```json
{"type": "sensor_unstable", "device_id": "sim-fw242", "drops": 3, "last_drop_age_s": 5, "timestamp": 1798300800}
```
`drops` là số lần rớt trong 60 phút gần nhất; `timestamp` là lúc gửi, bị bỏ khi đồng hồ gateway chưa tin cậy. Topic này backend đã subscribe sẵn nên không tốn thêm quota subscription của broker.

**`status`** (retained): `"online"` / `"offline"` (LWT).

### 9.3 Broker và phiên

- Broker: EMQX Cloud Serverless, `mqtts://` port 8883, xác thực server bằng CA bundle, user/password.
- Gateway: keepalive 60 s, clean session (outbox esp-mqtt giữ bản tin QoS 1 chưa PUBACK trong RAM khi đang chạy; dữ liệu cần sống qua reboot đi đường SD §4.11).
- Backend: `clientId` cố định, `clean: false` (§5 BE-10).
- Không bao giờ dùng MQTT không mã hoá (1883).
- **Credential riêng từng gateway + ACL** (gateway X chỉ pub/sub `gateway/X/#`): mục tiêu bảo mật quan trọng nhất còn thiếu. `[deferred]` — đòi hỏi cấp credential lúc claim, lưu NVS, cấu hình ACL broker. Đối soát 1.2, 8.2, 8.9, 12.6.

#### Verification Contract — FR-MQTT-05 (giao thức)
- **Tier:** host (Jest cho backend parse/serialize; C host test cho parse lệnh phía firmware) — test: missing cho phần firmware.
- **Expected:** mỗi payload mẫu ở §9.2 được bên nhận chấp nhận; payload thiếu `command_id` hoặc sai kiểu bị từ chối với ACK lỗi; `telemetry` không có `humidity` được backend lưu `humidity = null`, không phải 0 hay 60.

## 10. Use Cases

### UC-01: Setup lần đầu

| | |
|---|---|
| **Actor** | User |
| **Precondition** | Gateway mới, chưa có Wi-Fi config |
| **Main Flow** | 1. User bật Gateway → OLED hiển thị "Setup Mode" kèm mật khẩu SoftAP riêng của máy |
| | 2. User kết nối Wi-Fi "SmartClock-Setup" bằng mật khẩu trên OLED (WPA2) |
| | 3. Trình duyệt tự mở captive portal |
| | 4. User nhập SSID + Password (timezone tự lấy từ JS) |
| | 5. Gateway lưu NVS → kết nối Wi-Fi → set timezone → sync NTP |
| | 6. User claim gateway trên Web App bằng IMEI + PIN trên OLED trang 4/4 (§8.2) |
| | 7. Sau 5 phút STA ổn định, SoftAP tắt (§4.4 WP-08) |
| **Postcondition** | Gateway online, đúng giờ, thuộc tài khoản của user, chưa có rule/lịch nào (không tự sinh) |

### UC-02: Thêm thiết bị

| | |
|---|---|
| **Actor** | User |
| **Precondition** | Gateway đã online |
| **Main Flow** | 1. Cảm biến mới bật nguồn; gateway thấy nó, ghi vào bảng discovered, publish `ble/discovered` (§4.5 BA-02). Số đo của nó **chưa** vào rule. Backend giữ nó trong danh sách discovered (RAM, 10 phút, BE-18) |
| | 2. User mở Web App → Thiết bị → mục "Cảm biến phát hiện" → Thêm (hoặc nhập tay device_id, tên, MAC). Cách khác, không cần cloud: bấm Thêm trên dashboard local của gateway (cần X-API-Key) hoặc CLI `ble reg <id> [mac]` (BA-11, BA-12) |
| | 3. Cloud: backend lưu DB → publish retained `config/devices` (và `config/schedule` có `ble_sensors` cho gateway cũ) |
| | 4. Gateway lưu danh sách vào storage (BA-01; origin `cloud` hoặc `local`) → số đo bắt đầu vào rule engine |
| **Trạng thái** | `[deviation]` — hiện backend tự tạo Device từ mọi telemetry lạ (đối soát 10.1); mục tiêu: Đợt 3, fw 2.3.0 |
| **Postcondition** | Thiết bị xuất hiện trên Gateway, bắt đầu đọc telemetry |

### UC-03: Tạo automation rule

| | |
|---|---|
| **Actor** | User |
| **Precondition** | Có ít nhất 1 sensor + 1 actuator đã đăng ký |
| **Main Flow** | 1. User mở Web App → Automation → Thêm rule |
| | 2. Nhập: IF sensor_01 **nhiệt độ** > 30°C THEN relay_1 = ON |
| | 3. Backend lưu DB → push config mới cho Gateway |
| | 4. Gateway nhận → `rule_engine_reload_rules()` |
| | 5. Sensor báo 31°C → Rule Engine match → post EVT_RULE_ACTION_REQUEST |
| | 6. Relay Controller nhận EVT_RULE_ACTION_REQUEST → kiểm tra khóa liên động an toàn (Interlock) → kích hoạt chân GPIO 15 (relay_1 = ON) → quạt bật, post EVT_COMMAND_RESPONSE gửi ACK |
| **Postcondition** | Quạt bật tự động khi nhiệt độ > 30°C |

### UC-04: Tạo báo thức

| | |
|---|---|
| **Actor** | User |
| **Precondition** | Gateway đã online |
| **Main Flow** | 1. User mở Web App → Schedule → Thêm alarm |
| | 2. Nhập: 06:30, T2-T6, "Dậy đi học", buzzer=ON |
| | 3. Backend lưu DB → push schedule mới cho Gateway |
| | 4. Gateway nhận → `scheduler_reload()` |
| | 5. Đến 06:30 T2 → Scheduler post EVT_SCHEDULE_ALARM_TRIGGERED |
| | 6. Display hiển thị alarm overlay + bật buzzer |
| | 7. User bấm nút tắt → buzzer tắt, ghi event log |
| **Postcondition** | Alarm tắt, event log chờ sync lên Backend |

### UC-05: Hoạt động offline

| | |
|---|---|
| **Actor** | Hệ thống (tự động) |
| **Precondition** | Gateway đang online, có schedule + rule đã sync |
| **Trigger** | Mất Internet |
| **Main Flow** | 1. Wi-Fi Provisioning post EVT_WIFI_LOST, MQTT Adapter post EVT_MQTT_DISCONNECTED |
| | 2. uplink_task chuyển sang cơ chế Store-and-Forward sang thẻ nhớ SD |
| | 3. RTC giữ giờ (DS3231 nếu có; không có DS3231 thì giờ hệ thống tiếp tục chạy nếu đã đồng bộ trước đó) |
| | 4. Scheduler vẫn chạy: poll 5s, trigger automation/alarm đúng giờ |
| | 5. Rule Engine vẫn đánh giá telemetry BLE (BLE không cần Internet) |
| | 6. Dữ liệu sự kiện và telemetry ghi đệm vào thẻ nhớ SD (`sync_queue.bin`) |
| **Postcondition** | Gateway hoạt động bình thường, log chờ backfill khi có mạng |

### UC-06: Internet trở lại — đồng bộ

| | |
|---|---|
| **Actor** | Hệ thống (tự động) |
| **Precondition** | Gateway offline, có event log và telemetry trong `sync_queue.bin` |
| **Trigger** | Wi-Fi kết nối lại |
| **Main Flow** | 1. wifi_provisioning post EVT_WIFI_CONNECTED |
| | 2. rtc: NTP đồng bộ khi có mạng (§4.2 RTC-05) → ghi lại DS3231 |
| | 3. mqtt_adapter kết nối lại Broker (thử mỗi ~10 s), post EVT_MQTT_CONNECTED; gửi lại cấu hình sửa tại chỗ chưa đồng bộ (MA-06) |
| | 4. Tiến trình đồng bộ bù (Backfill): |
| | &nbsp;&nbsp;&nbsp;&nbsp;a. Backend publish cấu hình mới qua MQTT Downlink (`gateway/{id}/config/#`) |
| | &nbsp;&nbsp;&nbsp;&nbsp;b. Gateway áp dụng nếu `updated_at` mới hơn (CS-03), lưu A/B (§4.3) |
| | &nbsp;&nbsp;&nbsp;&nbsp;c. uplink_task đọc `sync_queue.bin` publish bù telemetry/events theo batch (tối đa 50 rec/s) |
| | &nbsp;&nbsp;&nbsp;&nbsp;d. Nhận PUBACK từ Broker → cập nhật read_offset |
| | 5. rule_engine + scheduler tự reload khi có config mới |
| **Postcondition** | Config đồng bộ, queue offline đã gửi bù sạch, hệ thống up-to-date |

### UC-07: Đổi Wi-Fi / reset xưởng

| | |
|---|---|
| **Actor** | User |
| **Precondition** | Gateway đã cấu hình Wi-Fi |
| **Trigger** | User giữ nút reset > 5 giây |
| **Main Flow** | 1. Nút BOOT giữ ≥ 5 s khi không có chuông |
| | 2. Đổi Wi-Fi: giữ nút GPIO 7 ≥ 3 s → SoftAP mở 10 phút, cấu hình giữ nguyên (WP-11). Bán/cho lại máy: giữ BOOT ≥ 5 s → reset xưởng (WP-07) |
| | 3. Reboot; SoftAP "SmartClock-Setup" bật với mật khẩu riêng của máy |
| | 5. User cấu hình lại (UC-01) |
| **Postcondition** | Gateway ở trạng thái setup |

---

## 11. Xử lý lỗi & Failure Modes

### 11.1 Ma trận lỗi firmware

| Lỗi | Phát hiện bởi | Xử lý | Hậu quả |
|---|---|---|---|
| Cảm biến BLE im > 60 s | `ble_adapter` (BA-04) | Post `EVT_DEVICE_OFFLINE_ALERT` đúng một lần cho cảm biến đó | Phía rule (RE-08): rule của cảm biến đó trên relay 2/3 đang BẬT → TẮT, lockout 300 s (RE-07) — `[deviation]`, mục tiêu fw 2.3.0. Phía relay (§4.10 RC-07/08/09: sưởi và máy hút ẩm TẮT độc lập với rule): `[deferred]` tới Đợt R |
| MQTT broker mất kết nối | esp-mqtt stack | Post `EVT_MQTT_DISCONNECTED`, thử lại ~10 s | Mất điều khiển từ cloud; mọi chức năng tại chỗ vẫn chạy |
| Wi-Fi mất | esp_wifi stack | Post `EVT_WIFI_LOST` | Chuyển sang offline mode, telemetry vào SD queue |
| Event queue đầy | `event_bus_post()` | Log WARN, trả pdFALSE, tự do giải phóng payload | Không rò rỉ RAM; cần rà soát non-blocking handler |
| malloc thất bại | Mỗi module tự kiểm tra | Log ERROR, skip lần này | Có thể mất 1 chu kỳ xử lý |
| SPIFFS mount fail | `storage_init()` | Log ERROR, format, mount lại | Không có rule/lịch (**không** nạp rule mặc định, §4.7 RE-01) cho tới khi cloud gửi lại |
| DS3231 vắng mặt / mất giờ | `app_rtc_init()` | Log WARN, `rtc_is_valid() = false` (**không** gán giờ giả, RTC-02) | Tạm dừng lịch/báo thức tới khi có NTP |
| NTP sync fail | `app_rtc_sync_from_ntp_and_save()` | Log WARN, giữ giờ hiện có, thử lại lần sau | Giờ có thể lệch vài giây |
| Broker / Backend không phản hồi | `uplink_task` | Chuyển dữ liệu vào Store-and-Forward queue trên SD | Gateway chạy bình thường, không mất dữ liệu |

### 11.2 Safe-default Pattern & Ma Trận Ngắt An Toàn Cơ Cấu Chấp Hành

```
Cảm biến mất tín hiệu / Hỏng (valid = false hoặc Timeout > 60s)
    │
    ├── Rule Engine: NGỪNG đánh giá các luật tự động liên quan
    │
    ├── RELAY_2 (Máy sưởi nhiệt / Hazard):
    │     └── TẮT trong ≤ 1 s (RC-08)
    │         (Không cho phép duy trì trạng thái cũ, cố định timeout 60s, TUYỆT ĐỐI KHÔNG nới lỏng 180s cho tải nhiệt)
    │
    ├── RELAY_1 (Quạt làm mát / Fan): giữ nguyên, chịu max-ON 4 h
    │
    ├── RELAY_3 (Máy hút ẩm / Compressor): TẮT (Q7), dwell 180 s áp dụng — [deviation], RC-09
    │
    ├── RELAY_4: giữ nguyên
    │
    └── Hiển thị cảnh báo lên màn hình OLED & Báo động Web Dashboard
```

### 11.3 Task Watchdog & Supervisor Matrix (Chuẩn hóa 7 Task Production, Timeout 15s, Mask 0x7F)

| Task | Watchdog Mechanism | Chu kỳ nhịp tim | Timeout | Hành vi xử lý khi phát hiện Task bị treo |
|---|---|:---:|:---:|---|
| `supervisor_task` | Hardware TWDT (SUP-03, `[deviation]`) | 1000ms | 30s | TWDT reboot chip khi supervisor bị kẹt |
| `event_dispatcher_task` | Heartbeat bit 0 | ≤ 1000ms | 15s | Ghi chẩn đoán vào RTC Slow Memory → `esp_restart()` |
| `ble_scan_task` | Heartbeat bit 1 | 1000ms | 15s | Ghi chẩn đoán vào RTC Slow Memory → `esp_restart()` |
| `uplink_task` | Heartbeat bit 2 | 1000ms | 15s | Tự kết nối lại Wi-Fi/MQTT; nếu task kẹt loop → Reset an toàn |
| `sd_log_task` | Heartbeat bit 3 | ≤ 1000ms | 15s | Flush buffer, ghi RTC Slow Memory → `esp_restart()` |
| `scheduler_task` | Heartbeat bit 4 | 1000ms | 15s | Ghi chẩn đoán vào RTC Slow Memory → `esp_restart()` |
| `display_task` | Heartbeat bit 5 | 1000ms | 15s | Ghi chẩn đoán vào RTC Slow Memory → `esp_restart()` |
| `serial_cli_task` | Heartbeat bit 6 | 1000ms (UART read timeout 1s) | 15s | Ghi chẩn đoán vào RTC Slow Memory → `esp_restart()` |

> **Quy chuẩn thời gian khôi phục an toàn (M17):**
> - Ngưỡng phát hiện task treo: **15 giây** (Chu kỳ kiểm tra 1000ms của `supervisor_task`).
> - Khi phát hiện treo, thông tin chẩn đoán (Task ID, Tên task, Free Heap, Uptime) được lưu vào **RTC Slow Memory** (không bị mất qua software reset).
> - **Không** dùng `gpio_hold_en()` cho relay. (v1.0 yêu cầu giữ trạng thái relay qua reset; điều này mâu thuẫn với RC-12/BOOT-01: sưởi có thể vẫn BẬT trong lúc firmware khởi động hoặc treo. Đã xoá — đối soát 11.3.)
> - Thời gian khởi động lại chip ESP32-S3 đến khi nạp lại trạng thái: **~2.5 giây**.
> - Sau khi boot, firmware in báo cáo sự cố từ RTC Slow Memory ra serial console.

### 11.4 Xử lý Lỗi & Nhiễu Sóng Cảm Biến Không Dây BLE
1. **Cảm biến mất kết nối / Hết pin (Device Offline):**
   - Không nhận được gói tin quảng bá (Advertisement Beacon) của cảm biến trong **60 giây liên tiếp**. Đối với cảm biến gán cho tải nhiệt (Máy sưởi Relay 2), ngưỡng timeout **cố định 60 giây**, tuyệt đối không nới lỏng lên 180s.
   - Gateway tự động đánh dấu `is_online = false`, phát `EVT_DEVICE_OFFLINE_ALERT` mang payload `device_alert_t` (chứa `device_id` và `last_seen_monotonic_us`), đồng thời chuyển trạng thái telemetry sang `valid = false`.
   - Cả `relay_controller` và `rule_engine` đồng thời xử lý sự kiện offline:
     + `relay_controller`: Cưỡng chế ngắt (≤ 1 s, RC-08) Relay 2 (Máy sưởi) về mức LOW để triệt tiêu nguy cơ hỏa hoạn do quá nhiệt cục bộ.
     + `rule_engine`: Khóa luật điều khiển liên quan (Lockout) trong 300 giây cho đến khi cảm biến hồi phục telemetry hợp lệ.
2. **Nhiễu sóng 2.4GHz / Xung đột Wi-Fi & Bluetooth (RF Coexistence):**
   - ESP32-S3 sử dụng chung 1 khối vô tuyến 2.4 GHz. Khi Wi-Fi truyền tải nặng (vd: upload sync queue), tính năng **Software Coexistence** (`CONFIG_SW_COEXIST_ENABLE=y`) tự động phân chia thời gian (TDM).
   - Nếu gói tin BLE bị mất do xung đột tần số, hệ thống không coi là lỗi; cảm biến sẽ tự động phát lại ở chu kỳ quảng bá kế tiếp.
3. **Gói tin hỏng / Sai định dạng (Corrupted Packet):**
   - NimBLE stack tự động loại bỏ các gói tin sai lệch CRC phần cứng cấp link-layer.
   - Gói đúng định dạng nhưng số đo vô lý (ngoài −40..85 °C / 0..100 %RH) bị bỏ ở đầu vào; kéo dài 60 s → FAULTY (§4.5 BA-13, BA-14, v1.5.0).
   - Hàm giải mã kiểm tra tính hợp lệ của Service UUID `0x181A` / BTHome V2 header và chiều dài dữ liệu; nếu sai lệch, gói tin bị hủy bỏ ngay mà không gây rò rỉ bộ nhớ.

### 11.5 Xử lý lỗi thẻ nhớ SD & Điều kiện xấu
1. **Thẻ nhớ bị rút nóng hoặc chưa cắm khi boot:**
   - Hệ thống tự động chuyển sang chế độ **RAM Buffer Fallback** (lưu tối đa 50 bản tin telemetry mới nhất).
   - Định kỳ 20 giây một lần, `sd_log_task` thử gọi `esp_vfs_fat_sdspi_mount` để tự nhận lại thẻ khi người dùng cắm vào mà không cần reboot.
2. **Thẻ nhớ đầy bộ nhớ (Disk Full):**
   - Trước mỗi lần ghi file, kiểm tra dung lượng trống qua `f_getfree`.
   - Nếu dung lượng trống < 50MB: Kích hoạt chính sách tự động xóa (FIFO purge) các file telemetry cũ nhất trong `/sdcard/data/telemetry/`, giữ lại tối thiểu 10% dung lượng trống.
3. **Mất nguồn điện đột ngột (Power Loss Protection):**
   - `fsync` theo batch (mỗi 10 bản tin hoặc 5 s) — §4.11 SD-06, `[deviation]`.
4. **Thẻ nhớ còn cắm nhưng lỗi I/O khi đang mount (SD-09, `[deviation]`, mục tiêu fw 2.3.1):**
   - Errno thuộc nhóm lỗi thẻ (EIO, ENODEV, ...) → thẻ coi như chưa mount; bản ghi lỗi vào RAM fallback (50 bản); một cảnh báo `SD FAULT` cho mỗi lần chuyển trạng thái.
   - Auto-remount 20 s như mục 1; sau khi lên lại, RAM fallback được drain theo thứ tự cũ → mới và dừng ở lỗi đầu tiên, phần chưa ghi được giữ lại.
   - Chi tiết: §4.11 SD-09; contract FR-SD-03.
5. **File hàng đợi không dùng được khi thẻ đang mount (SD-10, `[deviation]`, mục tiêu fw 2.3.2):**
   - Mọi lỗi mở/ghi queue hoặc CSV khi thẻ mounted, bất kể errno, đi đường fault của SD-09 (bản ghi vào RAM, một `SD FAULT`); ngoại lệ duy nhất là ENOENT ở lần mở đầu tiên trước khi file được tạo.
   - Sau remount thành công mà queue vẫn lỗi: file cũ đổi thành `<path>.<n>.bad`, tạo queue mới, log `SD QUEUE RECREATED`; nếu thất bại log `SD QUEUE RECREATE FAILED` và giữ trạng thái fault. Bản ghi đã mất không được khôi phục, `.bad` không được nhập lại.
   - Chi tiết: §4.11 SD-10; contract FR-SD-04.

---

## 12. Yêu cầu phi chức năng

### 12.1 Hiệu năng

v1.0 viết cho một thiết kế cũ (poll BLE GATT 10 s, 240 MHz, queue 20 slot). Bảng dưới là chỉ tiêu v1.1; số nào chưa đo ghi rõ.

| Yêu cầu | Chỉ tiêu | Cách đo | Trạng thái |
|---|---|---|---|
| Telemetry → lệnh relay | ≤ 100 ms | timestamp log BLE và log relay | chưa đo |
| Lệnh TẮT relay | ≤ 50 ms từ khi nhận lệnh (RC-02) | host test + log | chưa đo |
| Scheduler | ≤ 5 s sau đầu phút | log scheduler | `[implemented]` theo thiết kế (poll 5 s) |
| BLE | quét thụ động liên tục, 30 % duty | cấu hình | `[implemented]` |
| Đồng hồ hiện sau cấp điện | ≤ 1.5 s (BOOT-02) | log `[BOOT]` | chưa đo |
| CPU | 160 MHz | sdkconfig | `[implemented]` |

### 12.2 Tài nguyên

Không dùng ước tính. Chỉ tiêu đo được qua `health` (§9.2):

| Chỉ tiêu | Ngưỡng |
|---|---|
| `free_heap` sau 7 ngày chạy liên tục | không giảm quá 10 % so với giờ thứ nhất |
| `largest_free_block` | ≥ 16 KB mọi lúc (TLS cần khối liền) |
| Kích thước app | ≤ 90 % phân vùng 2 MB (hiện 1.53 MB ≈ 73 %) |

PSRAM: `CONFIG_SPIRAM` **không bật**; firmware chỉ dùng SRAM nội. `[hw-check]` module có PSRAM hay không (N16R8 = có).

### 12.3 Độ tin cậy

| Yêu cầu | Chỉ tiêu |
|---|---|
| Chạy liên tục | 24/7; mọi reset bất thường được ghi lý do (SUP-04) |
| Cấu hình sống qua mất điện | Rule, lịch, cảm biến: A/B + CRC trên SPIFFS (§4.3); Wi-Fi, API key, PIN: NVS |
| Giờ | Có DS3231: lệch ≤ 2 s/ngày; NTP chỉnh lại mỗi 24 h khi có mạng (RTC-05) |
| Offline | Mọi chức năng tại chỗ chạy vô hạn; backfill tối đa 50 000 bản ghi (SD-02) |

### 12.4 Bảo mật (Must)

| Yêu cầu | Mô tả | Ghi chú |
|---|---|---|
| MQTT TLS & Auth | TLS gateway ↔ EMQX Cloud (8883), user/password | `[implemented]`; credential **dùng chung** mọi gateway — riêng từng gateway: `[deferred]` (§9.3) |
| API Authentication | JWT, mặc định đóng, kiểm tra chủ sở hữu, CORS đúng origin | BE-05, BE-06 `[implemented]`; BE-12 `[deviation]` |
| Local REST Auth | API key cho mọi thao tác ghi; PIN không lộ qua GET (CFG-03) | `[implemented]` / PIN: `[deviation]` |
| SoftAP | WPA2, mật khẩu riêng từng máy, tắt khi STA ổn định | `[deviation]` — WP-02, WP-08 |
| Nguồn số đo BLE | Chỉ cảm biến đã đăng ký; không chống được giả MAC chủ đích (§4.5.1) | `[deviation]` — BA-02 |
| Wi-Fi WPA2 | STA mode dùng WPA2 (không WEP/open) | ESP-IDF mặc định hỗ trợ |
| NVS encryption | Mã hoá NVS | `[deferred]` — §12.4.2 |

#### 12.4.1 Phác thảo luồng Authentication & Verification Contracts

Hệ thống bảo mật ở 3 cấp độ: Backend API, MQTT Broker, và ESP32 Local API.

**1. Backend Express / Web App (JWT, CORS, BOLA & Salted Password):**
- **JWT & Khóa ký:** thiếu `JWT_SECRET` → server không khởi động, ở mọi môi trường (BE-05). `[implemented]` — Đợt 1.
- **Băm mật khẩu (Salted Password Hashing):** Sử dụng thuật toán băm muối an toàn `scrypt` (`crypto.scryptSync(password, salt, 64)`) kèm so sánh thời gian hằng số `crypto.timingSafeEqual()`, triệt tiêu lỗ hổng lưu mật khẩu dạng plaintext và Timing Attack.
- **Kiểm soát quyền sở hữu (BOLA / IDOR Protection):** Mọi request quản lý Gateway, Device, Schedule, Rule đều kiểm tra `gateway.userId === req.user.id`, `[implemented]` — Đợt 1 (BE-06), trả 404. Ngăn người dùng truy cập trái phép thiết bị của người dùng khác.
- **CORS:** chỉ origin trong `ALLOWED_ORIGIN` (BE-12). `[deviation]` — hiện phản chiếu mọi origin khi thiếu biến, và luôn cho `*.github.io` (`app.js:34–39`).
- **Authorization:** Tất cả các endpoint `/api/v1/...` (ngoại trừ auth/public) đều yêu cầu header `Authorization: Bearer <token>`.

**2. MQTT Gateway (MQTTS & Credentials):**
- **Broker:** Sử dụng Cloud MQTTS Broker hỗ trợ TLS 1.2/1.3 (như EMQX Serverless / HiveMQ Cloud / Mosquitto TLS) qua port 8883. Tuyệt đối không dùng broker unencrypted qua port 1883 trên môi trường Internet.
- **Authentication:** Client ID + username/password, xác thực server bằng `esp_crt_bundle_attach`. Không anonymous. `[implemented]`. Tài khoản dùng chung mọi gateway là rủi ro đã biết (§9.3).

**3. Local REST trên ESP32 (LAN Protection & Anti-Timing Attack):**
- Ngăn chặn kẻ tấn công trên cùng mạng LAN tự ý gửi request điều khiển rơ-le hoặc đọc trộm danh sách SSID Wi-Fi đã lưu.
- Bắt buộc kiểm tra **API Key** qua Header `X-API-Key` cho các endpoint nhạy cảm (`POST /api/relay`, `GET /api/wifi/saved`, `POST /api/rules`, `POST /api/system/*`).
- Toàn bộ so sánh chuỗi API Key được thực hiện bằng hàm thời gian hằng số `constant_time_eq()`. Request thiếu hoặc sai header đều nhận mã lỗi `HTTP 401 Unauthorized`.

**Verification Contract — FR-SEC-01: MQTTS TLS & Authenticated Connection**
- **Tier:** target / manual
- **Preconditions:** Gateway đã có Wi-Fi internet. Broker Cloud TLS (port 8883) đã cấp phát credentials (Client ID, User, Pass).
- **Stimulus:** Khởi động Gateway.
- **Expected:** Gói tin TLS Handshake thành công. Nhận CONNACK. Sau Handshake, các gói MQTT Control Packet đều được mã hóa.
- **Operator Instructions:**
  1. Mở Wireshark, cấu hình filter `tcp.port == 8883`.
  2. Cấp nguồn (hoặc khởi động lại) ESP32 Gateway.
  3. Quan sát bản tin Client Hello / Server Hello trên Wireshark.
  4. Xác nhận trong Serial Terminal log có dòng `MQTT_EVENT_CONNECTED`.
  5. Cố gắng kết nối bằng MQTT client khác (VD: MQTTX) tới cùng port 8883 nhưng nhập sai Password, xác nhận không thể kết nối.

**Verification Contract — FR-SEC-02: ESP32 Local REST API Authorization & Constant-Time Validation**
- **Tier:** target / manual
- **Preconditions:** Gateway đang hoạt động và cung cấp API nội bộ điều khiển rơ-le và quản lý mạng tại LAN. Đã cấu hình Local API Key hợp lệ trong `config.json`.
- **Stimulus:** Từ PC/điện thoại trong cùng LAN:
  1. Gửi lệnh điều khiển rơ-le không có Header `X-API-Key`: `POST /api/relay`.
  2. Gửi request đọc danh sách Wi-Fi đã lưu không có Header `X-API-Key`: `GET /api/wifi/saved`.
  3. Gửi lệnh điều khiển rơ-le kèm Header `X-API-Key` hợp lệ: `POST /api/relay`.
- **Expected:**
  1. Yêu cầu 1 và 2 bị từ chối ngay lập tức với mã lỗi HTTP 401 Unauthorized, rơ-le không đổi trạng thái, danh sách SSID được bảo vệ.
  2. Yêu cầu 3 trả về HTTP 200 OK, rơ-le chuyển trạng thái thành công.
- **Operator Instructions:**
  1. Kết nối PC vào cùng mạng Wi-Fi với Gateway. Lấy IP Gateway (VD: `192.168.1.199`).
  2. Gửi lệnh cURL: `curl -s -o /dev/null -w "%{http_code}" -X POST http://192.168.1.199/api/relay -d '{"target":"relay_1","command":"ON"}'`. Xác nhận in ra `401`. Rơ-le không đóng.
  3. Gửi lệnh cURL: `curl -s -o /dev/null -w "%{http_code}" -X GET http://192.168.1.199/api/wifi/saved`. Xác nhận in ra `401`.
  4. Gửi lệnh cURL: `curl -s -o /dev/null -w "%{http_code}" -X POST http://192.168.1.199/api/relay -H 'X-API-Key: <SECRET>' -d '{"target":"relay_1","command":"ON"}'`. Xác nhận in ra `200`. Rơ-le 1 đóng tiếp điểm thành công.

**Verification Contract — FR-SEC-03: Chủ sở hữu và mặc định đóng (BE-05, BE-06, BE-08, BE-12)**
- **Tier:** host — Jest, `website/backend/tests/dot1_backend.test.js` — bước 1–4 có test và PASS (13/12/2026); bước 5 (CORS, BE-12): test: missing
- **Preconditions:** user A sở hữu gateway G; user B đăng nhập.
- **Stimulus / Expected:**
  1. B gọi GET/POST/PUT/DELETE trên `/gateways/G/{devices,schedules,rules,events}`, `/gateways/G/devices/X/telemetry`, `/gateways/G/devices/X/command` → **404**, DB không đổi, không có publish MQTT.
  2. A gọi cùng các route → 2xx.
  3. Khởi động app không có `JWT_SECRET` → process thoát với lỗi.
  4. `POST /gateways/register-claim` → 404.
  5. Request có `Origin: https://evil.github.io` → không có header `Access-Control-Allow-Origin`.
- **Prohibited:** bất kỳ route nào có `gateway_id` trả dữ liệu của gateway không thuộc user.

**Verification Contract — FR-SEC-04: PIN không lộ (CFG-03, MA-05)**
- **Tier:** manual
- **Stimulus:** từ máy tính trong LAN: `curl http://<ip>/api/status`; rồi thêm `-H "X-API-Key: <key>"`.
- **Expected:** lần một trả `401` (VD-09) không lộ bất kỳ dữ liệu nào; lần hai trả `200` và có `claim_pin`. OLED trang 4/4 vẫn hiện PIN.

**Verification Contract — FR-SEC-05: OTA ký số ECDSA-P256, chống hạ cấp & Rollback (VD-06)**
- **Tier:** host (`ota_verify` unit test) + target / manual
- **Preconditions:** Firmware bật `CONFIG_BOOTLOADER_APP_ROLLBACK_ENABLE=y`; ảnh OTA được ký bằng `scripts/ota/sign_firmware.py` tạo trailer **128 byte** (`"SOTA"`, `version=1`, `reserved=0`, `sig_len` uint16 LE, chữ ký DER ECDSA-P256 SHA-256 đệm `0x00` tới 120 byte).
- **Stimulus:** (a) `POST /api/system/ota` với `.bin` chưa ký hoặc sửa 1 byte nội dung/chữ ký; (b) `POST /api/system/ota` với `.bin` đã ký nhưng `PROJECT_VER` thấp hơn phiên bản đang chạy (vd `2.3.3` < `2.4.0`); (c) `POST /api/system/ota` với `.bin` đã ký hợp lệ `>=` phiên bản hiện tại, đợi reboot và chạy ổn định 120 s (7/7 task sống, không Safe Mode); (d) Bản thử cố ý crash/TWDT trong 120 s đầu sau OTA.
- **Expected observation:** (a) Không ghi đè boot partition, trả HTTP `400` (payload ≤ 128 B / ảnh lỗi) hoặc `403 Forbidden` (`{"error":"Invalid signature"}`); (b) Trả HTTP `409 Conflict` (`{"error":"Downgrade rejected"}`); (c) Trả `200 OK`, reboot vào slot mới ở trạng thái `ESP_OTA_IMG_PENDING_VERIFY`, sau 120 s log `[SUP] OTA app marked VALID after 120s (7/7 tasks healthy)`; (d) Bootloader tự rollback về slot cũ.
- **Timing / tolerance:** Cửa sổ ổn định trước khi xác nhận OTA: `120 s` ± 2 s.
- **Prohibited outcomes:** Nạp ảnh không chữ ký / sai chữ ký; cho phép hạ cấp phiên bản; bỏ sót rollback khi ảnh mới bị crash trong 120 s đầu.
- **Operator instructions:**
  1. Ký firmware: `python3 scripts/ota/sign_firmware.py firmware/build/smart_clock_gateway.bin -k <path_to_private_key.pem> -o /tmp/fw.signed.bin`.
  2. Thử upload bản chưa ký: `curl -i -X POST -H "X-API-Key: <key>" --data-binary @firmware/build/smart_clock_gateway.bin http://<ip>/api/system/ota` → xác nhận `403`.
  3. Upload bản đã ký `/tmp/fw.signed.bin` → xác nhận `200 OK`, theo dõi Serial Monitor 120 s thấy `[SUP] OTA app marked VALID after 120s (7/7 tasks healthy)`.
- **Rủi ro còn lại — Secure Boot chưa bật:** fw 2.4.0 không bật Secure Boot và Flash Encryption. Chữ ký ECDSA-P256 chỉ được kiểm tra khi nạp qua `POST /api/system/ota`; ROM và bootloader không kiểm tra chữ ký lúc khởi động. Vì vậy người cầm được thiết bị có thể nạp firmware bất kỳ qua cáp USB, hoặc đọc flash để lấy bí mật trong NVS (mật khẩu Wi-Fi, API key). Chấp nhận trong phạm vi đồ án vì cần tiếp cận vật lý; lý do chưa bật ở §12.4.2.

#### 12.4.2 NVS Encryption — Cảnh báo độ phức tạp

> **⚠️ Cảnh báo:** NVS Encryption trên ESP32 đòi hỏi kích hoạt **Flash Encryption** toàn chip, bao gồm:
>
> 1. **Burn eFuse** — thao tác **không thể revert** (OTP — one-time programmable)
> 2. **Secure Boot v2** — khuyến nghị kích hoạt cùng Flash Encryption
> 3. **Ký firmware** — mỗi lần OTA phải ký bằng private key
>
> **Rủi ro:** Burn eFuse sai cấu hình sẽ **brick thiết bị vĩnh viễn** (không thể flash lại). Quá trình debug cũng phức tạp hơn đáng kể khi Flash Encryption đang bật.
>
> **Đề xuất:** Hạ xuống **Could-have** (C06). Trong phạm vi đồ án, Wi-Fi password trong NVS plaintext là chấp nhận được vì:
> - Kẻ tấn công cần truy cập vật lý vào chip ESP32
> - Wi-Fi password gia đình không phải tài sản giá trị cao
> - Thay thế bằng cách **không log password** ra serial console là đủ cho demo
>
> Nếu triển khai production, nên thực hiện trên board riêng (không phải board duy nhất) và tham khảo [ESP-IDF Flash Encryption Guide](https://docs.espressif.com/projects/esp-idf/en/latest/esp32/security/flash-encryption.html).

---

## 13. Ràng buộc & Giả định

### 13.1 Ràng buộc phần cứng

| Ràng buộc | Mô tả chuẩn hóa thực tế |
|---|---|
| **MCU** | Espressif **ESP32-S3** (Dual-Core Xtensa LX7 @ 160MHz) |
| **Flash** | **16 MB Quad/Octal SPI Flash** (Bố cục phân vùng theo `partitions.csv`) |
| **SRAM / PSRAM** | 512 KB SRAM nội; PSRAM không dùng (`CONFIG_SPIRAM` tắt) — `[hw-check]` module có PSRAM hay không |
| **OLED** | SSD1327 128×128 (I2C `0x3C`, 4-bit grayscale) |
| **Relay** | Module 4 kênh **active-HIGH** (RC-13, `[hw-check]`) |
| **Buzzer** | Active, GPIO 5, active-LOW |
| **Console** | USB Serial/JTAG native (`/dev/ttyACM0`) |
| **RTC** | DS3231 **tuỳ chọn** (I2C `0x68`, pin CR2032) |
| **BLE** | **Bluetooth 5.0 LE** (Apache NimBLE stack, chế độ Passive Central Observer) |
| **Wi-Fi** | 802.11 b/g/n 2.4 GHz (Station + SoftAP Captive Portal) |
| **Radio RF** | **Dùng chung 1 transceiver RF 2.4 GHz** cho cả Wi-Fi và BLE (Software Coexistence) |
### 13.2 Ràng buộc phần mềm

| Ràng buộc | Mô tả |
|---|---|
| Framework | ESP-IDF **v5.3.1** (C thuần, không Arduino) |
| RTOS | FreeRTOS (đi kèm ESP-IDF) |
| BLE stack | NimBLE (nhẹ hơn Bluedroid ~100KB RAM) |
| JSON parser | cJSON (component "json" có sẵn ESP-IDF) |
| Filesystem | SPIFFS (cấu hình, A/B + CRC — Q4), FATFS (thẻ SD) |

### 13.3 Giả định & Lưu ý phần cứng

1. **Mạng Wi-Fi gia đình** — băng thông đủ cho MQTT (QoS 1) và NTP, không sử dụng HTTP polling sync.
2. **Giới hạn** — 16 cảm biến BLE, 16 rule, 16 lịch (theo code; backend phải kiểm tra cùng giới hạn — BE-11). Thiết bị MQTT: `[deferred]`.
3. **Backend có thể vắng mặt bất cứ lúc nào**, kể cả khi có Internet (Render free ngủ khi không có HTTP). Gateway không được phụ thuộc vào backend cho bất kỳ chức năng tại chỗ nào; backend phải chịu được việc ngủ (BE-10).
4. **Một gateway / một user** — không hỗ trợ multi-user cho cùng 1 gateway (trừ khi mở rộng).
5. **BLE Sensor Peripheral (Passive Central Observer):**
   - Gateway thu thập dữ liệu hoàn toàn bằng hình thức **Passive Advertisement Scanning**, không thực hiện kết nối BLE GATT (GATT Connection-less).
   - Định dạng hỗ trợ: §4.5.2 (0x181A, BTHome v2 không mã hoá, `TEMP:`). Mijia và BTHome mã hoá: `[deferred]`.
   - Tuyệt đối không gửi lệnh ghi GATT (GATT write) tới thiết bị BLE.
6. **Màn hình OLED:**
   - Thiết kế chuẩn dùng **OLED SSD1327 128x128 4-bit grayscale**.
   - Thay OLED khác cần viết lại driver và layout 4 trang.
7. **Múi giờ đổi được** từ cloud (`timezone` trong `config/schedule`), chỉ nhận giá trị trong bảng §4.2.3.
8. **BLE/WiFi đồng thời chấp nhận miss** — khi WiFi bận (gửi bù MQTT batch), BLE scan có thể miss 1–2 chu kỳ quảng bá; hệ thống dùng safe-default, không gây lỗi logic.
9. **Phân mảnh heap** — thiết bị chạy 24/7 thật, không phải demo. Không giả định; đo `largest_free_block` qua `health` trong ≥ 7 ngày (§12.2).
10. **Truy cập file cấu hình** chỉ qua `storage_save/load` (ST-05), có mutex riêng; không module nào mở file cấu hình trực tiếp.

---

## 14. Tiêu chí nghiệm thu

### 14.1 Mục đích

Bảng tiêu chí nghiệm thu dưới đây map từng tính năng Must-have (M01–M13) với Use Case và điều kiện pass/fail cụ thể, phục vụ làm cơ sở kiểm thử và chấm điểm.

### 14.2 Bảng nghiệm thu Must-have

> Các dòng M/S là **tiêu chí nghiệm thu** (kịch bản), không phải yêu cầu; trạng thái của chúng là trạng thái của các yêu cầu được trỏ tới (RC-, BA-, BE-…). Kết quả từng lần chạy ghi ở `testing/test-plan.yaml`, không ghi trong FSD.

| ID | Tính năng | UC liên quan | Tiêu chí Pass | Tiêu chí Fail |
|---|---|---|---|---|
| M01 | Hiển thị giờ, ngày, nhiệt độ trên OLED | UC-01 | OLED hiển thị đúng giờ hiện tại (± 5s so với NTP), ngày, nhiệt độ đọc từ sensor. Tự cập nhật mỗi giây | Giờ sai > 1 phút, hoặc OLED trống/không phản hồi sau boot |
| M02 | Quét & Đọc Telemetry BLE Sensor | UC-02, UC-03 | Gateway quét thụ động (Passive Advertisement Scan), bóc tách nhiệt ẩm từ ≥ 1 BLE sensor **đã đăng ký**; cảm biến chưa đăng ký không ảnh hưởng rule (BA-02). Hiển thị lên OLED & Web App | Không nhận được beacon sau 60 s; `valid` luôn false; **cảm biến lạ điều khiển được relay**; độ ẩm hiển thị (hoặc có giá trị 60 %) khi cảm biến không đo độ ẩm (BA-05) |
| M03 | Điều khiển cơ cấu chấp hành Relay nội bộ & Phản hồi ACK | UC-02, UC-03 | Gateway nhận lệnh từ Web App/MQTT hoặc Rule Engine, điều khiển bật/tắt đúng kênh Relay vật lý (GPIO 15..18), tuân thủ khóa liên động an toàn và gửi phản hồi ACK thành công | Lệnh điều khiển không làm đổi trạng thái Relay, hoặc vi phạm khóa liên động giữa Quạt và Sưởi |
| M04 | Rule Engine: IF condition THEN action | UC-03 | Tạo rule "IF sensor_01 > 30 THEN fan_01 = ON" trên Web. Khi sensor báo 31°C → quạt bật trong < 5s. Khi sensor báo 29°C → quạt không bật (hoặc tắt nếu có rule ngược) | Rule không trigger khi điều kiện thỏa, hoặc trigger sai (false positive) |
| M05 | Local Scheduler: automation/alarm theo giờ | UC-04 | Tạo schedule "17:30 bật đèn" trên Web. Đến 17:30 → đèn bật tự động (± 5s). Tạo alarm "06:30" → đến 06:30 buzzer kêu | Schedule không trigger đúng giờ (sai > 10s), hoặc trigger trùng (bắn 2 lần cùng phút) |
| M06 | Offline-first: hoạt động khi mất mạng | UC-05 | Ngắt Internet → scheduler vẫn trigger đúng giờ, rule engine vẫn đánh giá BLE telemetry, event log và telemetry ghi vào thẻ nhớ SD | Hệ thống treo/reboot khi mất mạng, hoặc scheduler ngừng hoạt động |
| M07 | RTC giữ giờ khi mất điện | UC-05 | Có DS3231: rút điện 5 phút, tắt router → OLED đúng giờ (± 2 s). DS3231 mất giờ → OLED `--:--`, không lịch nào chạy (FR-RTC-01) | Giờ sai > 5 s; **hiện một giờ bịa** khi chưa có giờ tin cậy |
| M08 | Cloud Sync: đồng bộ config + event log | UC-06 | Bật Internet → Gateway tự nhận schedule/device_list mới từ MQTT retained config + push dữ liệu bù từ MicroSD qua `gateway/{id}/telemetry/batch`. Backend nhận đủ dữ liệu | Sync không chạy khi có mạng, hoặc config mới không được apply, hoặc dữ liệu bị mất |
| M09 | Wi-Fi Provisioning: SoftAP WPA2 mật khẩu riêng máy + Captive Portal | UC-01 | Gateway mới → OLED hiện "WI-FI SETUP", AP "SmartClock-Setup" và mật khẩu riêng của máy → kết nối WPA2 → captive portal mở → nhập SSID/password → kết nối Wi-Fi, NTP đồng bộ; sau 5 phút STA ổn định SoftAP tắt (FR-WIFI-01/02) | AP mở hoặc dùng mật khẩu chung; captive portal không mở; Wi-Fi connect fail với credential đúng |
| M10 | REST API quản lý device, schedule, rule | UC-02, UC-03, UC-04 | Tất cả endpoint CRUD hoạt động đúng; **user khác nhận 404** trên mọi route của gateway không thuộc mình (FR-SEC-03) | Endpoint trả 500 cho request hợp lệ, hoặc không trả response |
| M11 | Web App: CRUD device, schedule, xem trạng thái | UC-02, UC-03, UC-04 | Thêm/sửa/xoá trên web → trong ≤ 30 s `rule list`/`schedule list` trên gateway khớp với web; trạng thái online/offline trên web đổi trong ≤ 90 s sau khi rút điện gateway | CRUD lỗi; danh sách trên gateway khác web sau 30 s |
| M12 | Personal schedule/alarm: CRUD + kêu chuông | UC-04 | Tạo personal_event "14:00 Họp nhóm" với `date: 2026-08-20` trên Web. Đến ngày giờ đó → OLED hiển thị + buzzer (nếu bật). Tạo alarm lặp T2-T6 → trigger đúng các ngày | Personal event không hiển thị trên OLED, hoặc alarm không trigger đúng ngày lặp |
| M13 | Nút tắt/snooze báo thức tại đồng hồ | UC-04 | Alarm đang kêu → bấm nút → buzzer tắt ngay (< 500ms). Event log ghi nhận "alarm_stopped" | Nút không phản hồi, buzzer không tắt, hoặc event log không ghi |
| **M14** | **BLE Environmental Sensing & Telemetry Ingestion** | **UC-02, UC-03** | **Gateway quét và giải mã thành công gói tin quảng bá BLE (UUID 0x181A / BTHome V2), trích xuất nhiệt độ/độ ẩm và đưa vào Event Bus trong < 500ms.** | **Không quét được cảm biến; sai lệch dữ liệu phân tích.** |
| **M15** | **SD Card Logger & Offline Store-and-Forward** | **UC-05, UC-06** | **Dữ liệu telemetry ghi vào `/sdcard/data/telemetry/*.csv`. Khi mất mạng, bản tin lưu vào `sync_queue.bin`; khi có mạng lại, tự động gửi bù không sót gói nào.** | **Mất dữ liệu khi offline; crash thẻ nhớ khi mất nguồn đột ngột.** |
| **M16** | **Config Manager & đăng ký cảm biến** | **UC-01** | **`ble reg` / thêm trên web → cảm biến còn sau reboot (FR-BLE-04); `config show` khớp NVS; reboot không làm mất API key, gateway ID, claim PIN** | **Mất cảm biến đã đăng ký hoặc cấu hình sau reboot** |
| **M17** | **Task Supervisor & Watchdog 24/7** | **UC-05** | **7 task (mask 0x7F) được giám sát; `test freeze event_bus` → board reset trong 15–17 s, sau boot in `[SUP] CRASH DUMP DETECTED` và `reset_reason`; chính `supervisor_task` được TWDT giám sát (SUP-03)** | **Hệ thống treo im lặng; reboot nhầm khi không có task treo (SUP-02)** |

### 14.3 Bảng nghiệm thu Should-have

| ID | Tính năng | Tiêu chí Pass | Ghi chú |
|---|---|---|---|
| S01 | MQTT over TLS | Gateway kết nối broker qua `mqtts://` port 8883. Wireshark xác nhận traffic encrypted | Cần broker hỗ trợ TLS |
| S02 | (chuyển lên Must, §12.4) | — | Xem FR-SEC-03 |
| S03 | OTA firmware update | Upload qua **web local** (API key) → ghi phân vùng OTA → reboot; image lỗi khi boot → tự quay về bản cũ (rollback, `[deviation]` Đợt 4). OTA từ cloud: `[deferred]` | |
| S04 | BLE discovery | Như UC-02 (BA-02, BA-11, BE-09, BE-18): cảm biến lạ hiện trên web cloud và web local, thêm được; số đo của nó không điều khiển relay | `[deviation]` — mục tiêu fw 2.3.0; contract FR-BLE-02/07/08, FR-BE-03 |
| S05 | Event logging + lịch sử | Web App hiển thị timeline event, lọc theo loại, phân trang hoạt động | |
| S06 | Trang OLED | 4 trang, chuyển bằng nút GPIO 4 (không tự chuyển) | `[implemented]` |
| **S07** | **BLE Sensor Dynamic Registration qua Serial CLI, web local & web cloud** | **Lệnh `ble reg <id> [mac]` đăng ký và gán ID thành công thiết bị cảm biến mới mà không cần biên dịch lại firmware; mục còn sau reboot (BA-01).** | `[deviation]` — mục tiêu fw 2.3.0; contract FR-BLE-04, FR-BLE-08 |
| **S08** | **Mất cảm biến → fail-safe + cảnh báo** | **Như FR-BLE-03 và FR-RELAY-01 case 9–10; OLED hiện cảnh báo, buzzer kêu ngắn một lần** | **Nâng lên Must** vì là điều kiện an toàn của máy sưởi. `[deviation]` |

### 14.4 Quy trình nghiệm thu

1. **Chuẩn bị:** Gateway đã flash firmware, Backend đang chạy, Web App truy cập được, có ≥ 1 BLE sensor (0x181A / BTHome) + 4 kênh Relay sẵn sàng.
2. **Thực hiện:** Chạy tuần tự theo ma trận kiểm thử tại `testing/test-plan.yaml` và kịch bản demo (§15.2), đánh dấu pass/fail từng mục **M01–M17** và **S01–S08**.
3. **Ghi nhận:** Screenshot Web App, log console USB Serial/JTAG, trạng thái màn hình OLED và trạng thái relay vật lý cho mỗi test case.
4. **Kết quả:**
   - Tất cả **M01–M17** pass = **Đạt chuẩn sản phẩm cốt lõi (Must-have Acceptance Gate)**.
   - Thêm **S01–S08** pass = **Đạt chuẩn sản phẩm thương mại hoàn chỉnh (Should-have Full Feature)**.

### 14.5 Kiểm thử Firmware Logic trên Native Host & Compile-Time Assertions

Nhằm đảm bảo tính đúng đắn tuyệt đối của các thuật toán an toàn cốt lõi mà không phụ thuộc vào phần cứng vật lý, dự án thiết lập bộ kiểm thử C Native Host chạy trực tiếp trên môi trường máy chủ Linux/CI (harness riêng `test/host/test_harness.h`):

1. **Compile-Time Static Assertions:**
   Khai báo tại header tương ứng:
   ```c
   _Static_assert(sizeof(sync_queue_record_t) == 172, "sync_queue_record_t size must be exactly 172 bytes");
   _Static_assert(sizeof(sync_queue_header_t) == 24, "sync_queue_header_t size must be exactly 24 bytes");
   ```

2. **Native host test (`test/host/`, `make -C test/host`).** Quy tắc v1.1: **một test chỉ được tính nếu nó biên dịch file nguồn thật trong `firmware/main/`**. Test chạy bản sao logic phát hiện được lỗi của bản sao, không phải của firmware.

| File test | Code được test | Trạng thái |
|---|---|---|
| `test_rule_engine.c` | `rule_engine.c` thật | ✔ được tính |
| `test_config_imei.c` | `config_manager.c` thật | ✔ được tính |
| `test_relay_interlock.c` | bản sao logic | ✘ → thay bằng `test_relay_controller.c` (FR-RELAY-01) |
| `test_ble_parsers.c` | bản sao logic | ✘ → tách hàm parse khỏi `ble_adapter.c` (FR-BLE-01) |
| `test_scheduler_snooze.c` | bản sao logic | ✘ → `test_scheduler.c` (FR-SCHED-01) |
| `test_monotonic_timing.c` | bản sao logic | ✘ → gộp vào test relay/rule với đồng hồ giả |
| `tests/host/test_native_assertions.py` | chỉ `struct.calcsize` trong Python | ✘ không kiểm tra code; xoá |
| cần thêm | `event_bus.c`, `storage.c`, `sd_logger.c` (queue), `rtc.c` (múi giờ, cờ tin cậy), `supervisor.c` | test: missing |

3. **CI** (`.github/workflows/ci.yml`) chạy `make -C test/host`, Jest backend, và job `firmware-build` (`espressif/idf:v5.3.1`, `idf.py build`). `[implemented]`

##### Verification Contract — Native Host Logic Verification & Static Assertions (FR-TEST-01)
- **Preconditions:** Mã nguồn firmware được cấu hình build native target (`make -C test/host` hoặc `ctest`).
- **Stimulus:** Chạy script thực thi toàn bộ test harness native trên Linux host mà không gắn board ESP32-S3.
- **Expected:**
  1. Toàn bộ `_Static_assert` pass 100% khi compile.
  2. Mọi test case pass, mỗi test biên dịch code thật (bảng trên); chạy dưới `-fsanitize=address,undefined` không có lỗi.
- **Timing/Tolerance:** Toàn bộ test suite hoàn thành thực thi trong $\le 5$ giây trên CI/CD runner.
- **Prohibited:** Nghiêm cấm bỏ qua static assertion hoặc cho phép bỏ qua test case interlock an toàn.
- **Tier:** Unit / Host Logic Test (`test/host/test_runner.c`).
- **Operator Instructions:** `make -C test/host` → `ALL TESTS PASSED`.

---

## 15. Phụ lục

### 15.1 Sơ đồ phân bổ Flash Partition (16MB SPI Flash — ESP32-S3)

Khớp chuẩn xác với file cấu hình [`partitions.csv`](firmware/partitions.csv) của dự án:

| Tên Partition | Phân loại | Kiểu con | Offset | Kích thước | Mục đích sử dụng |
|---|---|---|---|---|---|
| `nvs` | data | nvs | `0x9000` | 24 KB (`0x6000`) | Lưu trữ tham số hệ thống, Wi-Fi credentials, Broker URI, Timezone |
| `otadata` | data | ota | `0xF000` | 8 KB (`0x2000`) | Quản lý trạng thái chuyển đổi slot nạp OTA và Rollback |
| `phy_init` | data | phy | `0x11000` | 4 KB (`0x1000`) | Dữ liệu cân chỉnh tần số sóng RF Wi-Fi/Bluetooth |
| `factory` | app | factory | `0x20000` | 2 MB (`0x200000`) | Firmware xuất xưởng ban đầu |
| `ota_0` | app | ota_0 | `0x220000` | 2 MB (`0x200000`) | Khe nạp ứng dụng OTA chính |
| `ota_1` | app | ota_1 | `0x420000` | 2 MB (`0x200000`) | Khe nạp ứng dụng OTA phụ (đối xứng phục vụ Rollback) |
| `storage` | data | spiffs | `0x620000` | 2 MB (`0x200000`) | SPIFFS `/spiffs`: cấu hình A/B (§4.3) |
| *(không cấp phát)* | — | — | `0x820000` | ~8 MB | Trống. Đề xuất `[deferred]`: phân vùng `coredump` 64 KB + bật coredump-to-flash để điều tra panic thật (liên quan SUP-04) |

---

### 15.2 Kịch bản demo

1. **Setup lần đầu:** bật đồng hồ → kết nối AP → nhập Wi-Fi → đồng hồ hiển thị đúng giờ
2. **Thêm thiết bị:** bật cảm biến BLE → Web App hiện trong "Cảm biến phát hiện" → bấm Thêm
3. **Tạo automation:** Web App → IF sensor_01 nhiệt độ > 30°C THEN relay_1 = ON
4. **Tạo schedule:** Web App → 15:30 bật relay_4 (đèn)
5. **Tạo alarm:** Web App → 06:30 T2-T6 "Dậy đi học" + buzzer
6. **Ngắt Internet**
7. **Chờ 15:30** → đèn vẫn bật (offline execution)
8. **Giả lập alarm** → chuông kêu → bấm nút tắt (thao tác local)
9. **Bật Internet** → Backend nhận event log, đồng bộ trạng thái
10. (Tuỳ chọn) Sửa rule trên **web local** lúc mất Internet → bật Internet → web cloud hiện bản đã sửa (MA-06, CS-03)
11. **An toàn:** bật sưởi, tháo pin cảm biến → sau ~60 s sưởi tắt, OLED cảnh báo (RC-08)

### 15.3 Tham khảo

| Nguồn | Mục đích |
|---|---|
| tonyp7/esp32-wifi-manager | SoftAP + Captive Portal (dns_server.c, http_app.c) |
| alvarowolfx/wasm-ble-edge-filter | BLE scan task pattern, main.cpp cấu trúc |
| ESP-IDF v5.3.1 Programming Guide | NVS, Wi-Fi, esp-mqtt, NimBLE, SPIFFS, FATFS, TWDT |

*— Hết tài liệu FSD —*

