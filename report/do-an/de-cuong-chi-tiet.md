# Đề Cương Chi Tiết Đồ Án Tốt Nghiệp (`de-cuong-chi-tiet.md`)

> **Tên đề tài**: Xây dựng hệ thống đồng hồ thông minh tích hợp Edge IoT Gateway  
> **Cấu trúc tham chiếu**: Khung 6 chương chuẩn ĐATN Kỹ thuật – CNTT/IoT (`khung-do-an-ky-thuat-vi.md`), mốc **80 trang** nội dung chính (mục tiêu 75–85 trang). *(Ghi chú: Có thể quy đổi lại tỷ trọng/số trang khi có mẫu chính thức của Trường CNTT&TT – ĐHBK Hà Nội hoặc GVHD).*

---

## 1. Bảng Phân Bổ Dung Lượng Dự Kiến

| Phần / Chương | Tên phần / chương | Tỷ trọng | Số trang dự kiến (mốc 80 trang) |
|---|---|---:|:---:|
| **Phần mở đầu** | Mục lục, Danh mục hình vẽ, Danh mục bảng biểu, Danh mục thuật ngữ & từ viết tắt, Lời cảm ơn/Tóm tắt | — | Đánh số La Mã (`i, ii, iii...`) |
| **Chương 1** | Giới thiệu đề tài | ~5% | **4 trang** |
| **Chương 2** | Khảo sát và phân tích yêu cầu | ~28% | **22 trang** |
| **Chương 3** | Công nghệ sử dụng | ~19% | **15 trang** |
| **Chương 4** | Thiết kế, triển khai và đánh giá hệ thống | ~41% | **33 trang** |
| **Chương 5** | Các giải pháp và đóng góp nổi bật | ~5% | **4 trang** |
| **Chương 6** | Kết luận và hướng phát triển | ~2% | **2 trang** |
| **Phần kết** | Tài liệu tham khảo (IEEE), Phụ lục (nếu có) | — | **1–2 trang** (+ Phụ lục) |
| **Tổng nội dung chính** | **Chương 1 → Chương 6** | **100%** | **80 trang** |

---

## 2. Đề Cương Chi Tiết Đến Cấp 3 (`x.y.z`)

### CHƯƠNG 1. GIỚI THIỆU ĐỀ TÀI (~4 trang)
- **`1.1` Đặt vấn đề** *(1.0 trang)*: Triển khai theo mô hình phễu 4 bước: (1) Hiện trạng mô hình phụ thuộc tính toán đám mây (Cloud-centric); (2) Hệ lụy trực tiếp khi gián đoạn mạng/máy chủ (tê liệt tự động hóa, trễ đáp ứng, thất thoát dữ liệu, nguy cơ mất an toàn điện với tải công suất); (3) Tận dụng tính thường trực 24/7 và khả năng nắm bắt thời gian thực độc lập của đồng hồ điện tử; (4) Tính tất yếu của giải pháp đồng hồ lai tích hợp Edge IoT Gateway Offline-First.
- **`1.2` Mục tiêu và phạm vi đề tài** *(1.2 trang)*:
  - Mục tiêu cốt lõi theo `PGNV.xlsx`: (1) Thiết bị biên Smart Clock Edge Gateway trên ESP32-S3 (OLED, RTC DS3231, báo thức, thu cảm biến BLE, lưu MicroSD; mở rộng ngoài PGNV: 4 kênh đầu ra Relay có bảo vệ bằng phần mềm, mô-đun chưa lắp); (2) Cloud Backend Node.js/Express + External MQTTS Broker + PostgreSQL/Prisma; (3) Web Dashboard React 18; (4) Tự hành Offline-First 100% và gửi bù Store-and-Forward.
  - So sánh ngắn gọn với giải pháp thương mại hiện có (`[CẦN SỐ LIỆU THỰC TẾ]` nếu bổ sung bảng giá linh kiện/thiết bị thương mại đối chiếu).
  - Phạm vi đề tài: Quy mô mô hình thử nghiệm 1 Gateway ESP32-S3 + 1 mạch giả lập cảm biến/tải HIL (`qwen-iot-simulator`), hỗ trợ BLE Passive Scan (`0x181A`, `BTHome V2`, `0xFF`), ghép nối an toàn thiết bị qua mã IMEI 15 chữ số (chuẩn Luhn) và mã PIN 6 ký tự hiển thị trên OLED `4/4`, chưa triển khai NVS Flash Encryption eFuse.
- **`1.3` Định hướng giải pháp** *(1.3 trang)*: Phân chia kiến trúc thành **3 khối chính** (sắp xếp đồng bộ với cấu trúc Chương 3), trong đó luồng dữ liệu hai chiều đi qua *Thiết bị biên ↔ Server Backend ↔ Ứng dụng Web* (kèm `Hình 1.1` sơ đồ khối tổng quan):
  1. **Khối Phần cứng & Firmware Thiết bị biên** (ESP32-S3, OLED SSD1327, RTC DS3231, MicroSD FAT32, Relay 4 kênh, BLE NimBLE, Rule Engine & Event Bus).
  2. **Khối Ứng dụng Web Quản trị** (React 18, Vite, Tailwind CSS, HTTP Polling, GitHub Pages / Nginx).
  3. **Khối Server Backend & Cơ sở dữ liệu** (Node.js/Express, Prisma ORM, PostgreSQL 16, External MQTTS EMQX 8883).
- **`1.4` Bố cục đồ án** *(0.5 trang)*: Tóm tắt nội dung từ Chương 1 đến Chương 6 khớp đúng tên chương thực tế.

---

### CHƯƠNG 2. KHẢO SÁT VÀ PHÂN TÍCH YÊU CẦU (~22 trang)
- **`2.1` Khảo sát hiện trạng** *(3.0 trang)*:
  - `2.1.1` Khảo sát các giải pháp Smart Home & IoT Gateway hiện có *(1.5 trang)*: Phân tích hạn chế phụ thuộc Cloud, chi phí và tính mở; bảng so sánh các hướng tiếp cận (`Bảng 2.1`).
  - `2.1.2` Khảo sát chuẩn truyền thông cảm biến BLE & lưu trữ ngoại tuyến *(1.5 trang)*: So sánh BLE GATT Connection vs Passive Observer (`0x181A`, `BTHome V2`, `Bảng 2.2`); lý do chọn giao thức quảng bá thụ động và cơ chế Store-and-Forward.
- **`2.2` Tổng quan chức năng** *(6.0 trang)*:
  - `2.2.1` Biểu đồ Use Case tổng quát *(1.0 trang)*: 3 tác nhân (Người dùng/Vận hành, Hệ thống tự động biên, Thiết bị ngoại vi BLE/Relay) — kèm `Hình 2.1`.
  - `2.2.2` Biểu đồ Use Case phân rã — Nhóm Cấu hình & Quản trị thiết bị *(1.0 trang)*: Setup Wi-Fi SoftAP, Ghép nối Cloud Pairing (IMEI Luhn + PIN 6 ký tự) & Hủy ghép nối (Unclaim), Khôi phục cài đặt gốc (`GPIO 0 >= 5s`), Thêm/Quản lý thiết bị BLE/Relay — kèm `Hình 2.2`.
  - `2.2.3` Biểu đồ Use Case phân rã — Nhóm Tự động hóa & Điều khiển biên *(1.0 trang)*: Tạo/đồng bộ Automation Rule, Đánh giá Hysteresis & Khóa bảo vệ, Điều khiển Relay thủ công — kèm `Hình 2.3`.
  - `2.2.4` Biểu đồ Use Case phân rã — Nhóm Lịch biểu, Báo thức & Vận hành Offline-First *(1.0 trang)*: Tạo lịch/báo thức, Snooze/Dismiss, Vận hành offline & Backfill khi có mạng — kèm `Hình 2.4`.
  - `2.2.5` Quy trình nghiệp vụ chính *(2.0 trang)*: Lưu đồ hoạt động (Activity Diagram) cho 3 luồng cốt lõi: (a) Thu thập BLE → Rule Engine → Bảo vệ Relay; (b) Mất mạng → Ghi `sync_queue.bin` → Gửi bù Backfill; (c) Đồng bộ cấu hình hai chiều Web ↔ Backend ↔ Gateway — kèm `Hình 2.5`–`Hình 2.7`.
- **`2.3` Đặc tả chức năng** *(10.0 trang)*: Trình bày 7 Use Case chuẩn theo `fsd-smart-clock-gateway.md` §10 (tích hợp luồng ghép nối Cloud Pairing bằng IMEI 15 chữ số Luhn + PIN 6 ký tự vào `UC-01` để giữ nguyên hệ đánh số), mỗi mục kèm 1 Bảng đặc tả Use Case (`Bảng 2.3`–`Bảng 2.9`):
  - `2.3.1` UC-01: Cấu hình kết nối lần đầu & Ghép nối Cloud Pairing (SoftAP Captive Portal + IMEI Luhn + PIN 6 ký tự) *(1.5 trang)*
  - `2.3.2` UC-02: Thêm và quản lý thiết bị cảm biến/chấp hành *(1.4 trang)*
  - `2.3.3` UC-03: Tạo và thực thi luật tự động hóa biên (Automation Rule) *(1.6 trang)*
  - `2.3.4` UC-04: Tạo lịch biểu và báo thức độc lập (nút `GPIO 0`/`GPIO 4` xoay 4 trang `1/4..4/4` & điều khiển báo thức) *(1.4 trang)*
  - `2.3.5` UC-05: Vận hành tự hành khi mất Internet (Offline-First) *(1.4 trang)*
  - `2.3.6` UC-06: Phục hồi kết nối và đồng bộ bù dữ liệu (Backfill) *(1.5 trang)*
  - `2.3.7` UC-07: Khôi phục cài đặt gốc, Wi-Fi và xoay mới mã PIN bằng nút cứng (`GPIO 0 >= 5s`) *(1.2 trang)*
- **`2.4` Yêu cầu phi chức năng** *(3.0 trang)*:
  - `2.4.1` Yêu cầu hiệu năng và tài nguyên *(1.0 trang)*: Latency `<50ms`, Scheduler `±5s`, OLED `1 FPS`, Boot `<5s` (FSD) / `<0.25s` (PGNV), RAM ~115–155 KB / 512 KB SRAM (`Bảng 2.10`).
  - `2.4.2` Yêu cầu độ tin cậy và an toàn phần cứng *(1.0 trang)*: Vận hành 24/7 với HW TWDT 10s / SW Supervisor 15s (`0x7F`), DS3231 `±2 phút/tháng`, `sync_queue.bin` 50.000 records, 5 lớp bảo vệ Relay.
  - `2.4.3` Yêu cầu bảo mật đa tầng *(1.0 trang)*: MQTTS TLS 8883 (`FR-SEC-01`), Local REST `X-API-Key` + `constant_time_eq()` (`FR-SEC-02`), Backend JWT + `scrypt` + Rate-Limit (`20 req/15p` cho đăng nhập/đăng ký, `10 req/15p` cho Claim `IMEI + PIN`) + chống BOLA/IDOR; giải thích phạm vi chưa bật NVS Flash Encryption.

---

### CHƯƠNG 3. CÔNG NGHỆ SỬ DỤNG (~15 trang)
*(Phân nhóm khớp hoàn toàn với 3 khối ở Mục `1.3`)*
- **`3.1` Khối Phần cứng & Firmware thiết bị biên** *(7.5 trang)*:
  - `3.1.1` Nền tảng lập trình ESP-IDF v5.3.1 và hệ điều hành thời gian thực FreeRTOS *(1.2 trang)*
  - `3.1.2` Vi điều khiển trung tâm ESP32-S3 (16MB Flash, 2 nhân Xtensa LX7) *(1.5 trang)* — `[CẦN ẢNH THỰC TẾ]`
  - `3.1.3` Màn hình OLED SSD1327 1.5" (I2C) và IC thời gian thực RTC DS3231 *(1.6 trang)* — `[CẦN ẢNH THỰC TẾ]`
  - `3.1.4` Module thẻ nhớ MicroSD (SPI2 FAT32), nút nhấn (`GPIO 0`/`GPIO 4`) và còi Buzzer điều khiển số (`GPIO 5`) *(1.6 trang)* — `[CẦN ẢNH THỰC TẾ]`
  - `3.1.5` Module Relay 4 kênh cách ly quang và giao thức cảm biến không dây BLE (NimBLE `0x181A`, `BTHome V2`) *(1.6 trang)* — `[CẦN ẢNH THỰC TẾ]`
- **`3.2` Khối Ứng dụng Web Quản trị** *(3.5 trang)*:
  - `3.2.1` Thư viện React 18.3, Vite 5.3 và React Router DOM 6.23 *(1.2 trang)*
  - `3.2.2` Tailwind CSS 3.4 và hệ thống thiết kế giao diện Industrial IoT Dark Mode *(1.2 trang)*
  - `3.2.3` Axios 1.7, SVG TelemetryChart thuần và cơ chế HTTP Polling *(1.1 trang)*
- **`3.3` Khối Server Backend & Cơ sở dữ liệu** *(4.0 trang)*:
  - `3.3.1` Nền tảng Node.js 20 và Express 4.21 *(1.2 trang)*
  - `3.3.2` Hệ quản trị CSDL PostgreSQL 16 và Prisma ORM 5.15 *(1.4 trang)*
  - `3.3.3` Giao thức MQTTS TLS (EMQX Cloud 8883) và cơ chế bảo mật JWT/scrypt *(1.4 trang)*

---

### CHƯƠNG 4. THIẾT KẾ, TRIỂN KHAI VÀ ĐÁNH GIÁ HỆ THỐNG (~33 trang)
- **`4.1` Thiết kế kiến trúc** *(5.0 trang)*:
  - `4.1.1` Kiến trúc tổng quan hệ thống 3 khối và thiết bị kiểm thử HIL *(2.5 trang)* — kèm `Hình 4.1` (Sơ đồ kiến trúc tổng thể).
  - `4.1.2` Thiết kế tổng quan phân bổ 2 nhân CPU ESP32-S3, Event Bus và hợp đồng giao tiếp MQTT/REST *(2.5 trang)* — kèm `Hình 4.2` (Sơ đồ phân bổ Core 0 / Core 1) và `Bảng 4.1` (Bảng ánh xạ MQTT Topics & Relay Aliases).
- **`4.2` Thiết kế chi tiết** *(12.0 trang)*:
  - `4.2.1` Thiết kế mạch ghép nối từng ngoại vi với ESP32-S3 *(3.0 trang)*: Chi tiết ghép nối I2C0 (`GPIO 8/9`), SPI2 MicroSD (`GPIO 10..13`, tần số `4 MHz`, `GPIO_PULLUP_ONLY`, tự động `remount` mỗi `20s`, tụ 22µF/100nF + trở 33Ω), Relay 4 kênh (`GPIO 15..18` + pull-down tích hợp, đặt mức thấp khi khởi động; mô-đun chưa lắp, chân điều khiển nối sang mạch mô phỏng), Buzzer chủ động tích cực mức thấp (`GPIO 5`, pull-up nội bộ), Nút nhấn (`GPIO 0` active-low pull-up, `GPIO 4` active-high pull-down + chống dội `25ms`) — kèm `Bảng 4.2` (Bảng phân bổ chân GPIO) và `[CẦN ẢNH THỰC TẾ]` sơ đồ nguyên lý từng khối.
  - `4.2.2` Sơ đồ mạch ghép nối hoàn chỉnh *(1.5 trang)* — `[CẦN ẢNH THỰC TẾ]` (`Hình 4.3`).
  - `4.2.3` Thiết kế cơ sở dữ liệu *(4.0 trang)*: Sơ đồ ERD 7 bảng (`Hình 4.4`) và mô tả chi tiết cấu trúc 7 bảng (`User`, `Gateway` gồm `imei` unique + `claimCode` + `claimExpiresAt`, `Device`, `Schedule`, `AutomationRule`, `EventLog`, `TelemetryLog` — `Bảng 4.3`–`Bảng 4.9`), kèm giải pháp đồng bộ `schema.prisma`, `init_aiven_db.sql` và cấu trúc tệp SPIFFS/MicroSD.
  - `4.2.4` Thiết kế giao diện *(3.5 trang)*: Bảng tiêu chuẩn thiết kế UI (`Bảng 4.10` theo `DESIGN.md`), thiết kế 4 trang màn hình OLED xoay vòng (`1/4..4/4` gồm trang `4/4` Cloud Pairing) + trang `WI-FI SETUP` và Wireframe/Mockup các trang Web App chính kèm modal `Pair via IMEI + PIN` và `Unclaim Gateway` (`Hình 4.5`–`Hình 4.8`).
- **`4.3` Xây dựng ứng dụng** *(7.5 trang)*:
  - `4.3.1` Thư viện và công cụ sử dụng *(1.5 trang)*: Bảng tổng hợp phiên bản công cụ/thư viện cho Firmware, Backend, Web App và Kiểm thử (`Bảng 4.11`).
  - `4.3.2` Kết quả đạt được *(2.0 trang)*: Bảng thống kê thông số ứng dụng thực tế (`Bảng 4.12`: kích thước binary `smart_clock_gateway.bin` ~1.5 MB, `qwen_iot_simulator.bin` 1.18 MB, `free_heap` ~68.6 KB, 19/19 module C, **20/20 C Native tests (6 suites)**, **65/65 Jest tests (4 suites)**, 426 Vite modules, 7 trang Web App, phân bổ 7 Production Tasks mask `0x7F`).
  - `4.3.3` Minh họa các chức năng chính *(4.0 trang)*: Trình bày luồng thực tế trên OLED (`1/4..4/4` + `WI-FI SETUP`), Local Web UI (`192.168.1.197`) và 7 màn hình Cloud Web App (bao gồm ghép nối IMEI + PIN) khớp với 7 Use Case ở `2.2`–`2.3` — `[CẦN ẢNH THỰC TẾ]` (`Hình 4.9`–`Hình 4.15`).
- **`4.4` Kiểm thử** *(5.5 trang)*:
  - `4.4.1` Kiểm thử tự động mức Host và Backend *(1.5 trang)*: Kết quả thật `pytest tests/host/` (`4/4` static assertions), `make -C test/host` (**`20/20` C native tests / 6 suites**, gồm `test_config_imei.c`), Backend Jest (**`65/65`, 4 suites**, gồm `gateway_claim_pa2.test.js` 21 tests), Vite build (`426 modules`) (`Bảng 4.13`).
  - `4.4.2` Kiểm thử phần cứng đơn lẻ và liên thông 2 mạch HIL (`qwen-iot-simulator`) *(2.5 trang)*: Kịch bản & kết quả thật `T1..T8` (`8/8`), `Gates 1–5 & 7` (`0.32–0.33s`), kiểm chứng 5 lớp bảo vệ Relay ở mức tín hiệu logic (chưa có tải), Backfill `1.4s`, Burst 100ms (`31.14s`), Soak test 15 phút (`900.42s`) (`Bảng 4.14`–`Bảng 4.15`).
  - `4.4.3` Kiểm thử dài hạn, tải thật và Cloud Production *(1.5 trang)*: Khung kịch bản kiểm thử đối chiếu với 7 Use Case; đánh dấu `[CẦN SỐ LIỆU THỰC TẾ]` cho dòng tiêu thụ toàn mạch, Soak test 24–48h và nghiệm thu live Gate 6/7 trên Render DB (`Bảng 4.16`).
- **`4.5` Triển khai** *(3.0 trang)*:
  - `4.5.1` Triển khai mô hình phần cứng thiết bị biên *(1.5 trang)*: Quy trình lắp ráp mạch thực tế và đóng gói mô hình (`[CẦN ẢNH THỰC TẾ]` `Hình 4.16`–`Hình 4.17`).
  - `4.5.2` Triển khai hạ tầng Cloud, Docker và CI/CD *(1.5 trang)*: `docker-compose.yml`, Render (`render.yaml`), Aiven PostgreSQL, EMQX Cloud, GitHub Pages (`deploy-pages.yml`) và GitHub Actions 5 jobs (`ci.yml`) — kèm `Hình 4.18` và `[CẦN ẢNH THỰC TẾ]` giao diện sau deploy.

---

### CHƯƠNG 5. CÁC GIẢI PHÁP VÀ ĐÓNG GÓP NỔI BẬT (~4 trang)
- **`5.1` Lưu trữ Offline-First nhị phân 172-byte, Hotplug RAM Fallback và Gửi bù điều tiết chống trùng** *(2.0 trang)*:
  - `5.1.1` Đặt vấn đề *(0.5 trang)*: Rủi ro mất dữ liệu khi mất mạng dài ngày, lỗi hỏng FAT/treo hệ thống khi rút nóng thẻ nhớ, và nghẽn băng thông/trùng bản ghi khi gửi bù ồ ạt.
  - `5.1.2` Giải pháp thực hiện *(1.0 trang)*: Cấu trúc hàng đợi tệp nhị phân ghi nối tiếp `sync_queue.bin` (append-only sequential binary FIFO, Header 24B + Record 172B có CRC32, `_Static_assert`), gọi `fflush(f)` ngay sau mỗi bản ghi, vòng đệm RAM ring buffer `s_ram_fallback` 50 bản tin khi rút nóng thẻ, gửi bù theo lô `SD_BACKFILL_BATCH_SIZE = 20` gọi `esp_mqtt_client_publish(..., qos=1)` non-blocking và chỉ tăng `hdr.read_offset` khi enqueue vào outbox thành công (`msg_id >= 0`), kết hợp khử trùng theo `(gatewayId, deviceId, unit, recordedAt)` trên PostgreSQL (`Hình 5.1`).
  - `5.1.3` Kết quả đạt được *(0.5 trang)*: Bảo toàn dữ liệu qua reboot và rút nóng thẻ SD, xả sạch hàng đợi về `0` sau ~1,4s trong kiểm thử HIL `Gate 7`, 4/4 static assertions & **65/65 Jest tests** đạt (`Bảng 5.1`).
- **`5.2` Kiến trúc Event Bus tách 2 nhân CPU và Đơn điểm giải phóng bộ nhớ** *(2.0 trang)*:
  - `5.2.1` Đặt vấn đề *(0.5 trang)*: Xung đột tài nguyên và nghẽn I/O (ghi SD 100–300ms, lwIP) ảnh hưởng tác vụ thời gian thực; rủi ro Double-Free, Use-After-Free và deadlock mutex đệ quy khi truyền payload giữa các module C.
  - `5.2.2` Giải pháp thực hiện *(1.0 trang)*: Tách Core 0 (Real-time/BLE/OLED/Relay) và Core 1 (Wi-Fi/MQTT/SD/CLI) giao tiếp qua `s_event_queue` (64 slots `<=48B`), quy ước *Producer `malloc()` – Dispatcher `free()` duy nhất*, vá deadlock `drain_ram_fallback()` trong `sd_logger.c`, kết hợp `supervisor_task` giám sát bitmask `0x7F` và lưu crash dump vào `RTC_NOINIT_ATTR` (`Hình 5.2`).
  - `5.2.3` Kết quả đạt được *(0.5 trang)*: Tối ưu bộ nhớ trống (`free_heap` tăng từ `~39.2 KB` lên `~68.6 KB`), Soak test 15 phút (`900.42s`) và burst 100ms (`31.14s`) đạt 0 lần Watchdog reset, 0 byte rò rỉ bộ nhớ (`Bảng 5.2`).

---

### CHƯƠNG 6. KẾT LUẬN VÀ HƯỚNG PHÁT TRIỂN (~2 trang)
- **`6.1` Kết luận** *(1.2 trang)*: Đối chiếu lần lượt 4 mục tiêu đã nêu ở `1.2` (Thiết bị biên ESP32-S3, Cloud Backend, Web Dashboard, cơ chế Offline-First & Store-and-Forward); tổng kết những kết quả đã kiểm chứng thực tế trên 2 mạch và những hạn chế còn tồn tại (chưa bật NVS Flash Encryption, chưa hoàn tất soak test 24–48h, chưa lắp mô-đun Relay và chưa đóng cắt tải công suất AC thật).
- **`6.2` Hướng phát triển** *(0.8 trang)*: Lắp mô-đun Relay 4 kênh cách ly quang kèm điện trở kéo xuống `10 kΩ` gắn ngoài, kiểm tra trạng thái tiếp điểm khi khởi động lại và đo đóng cắt tải `220 VAC` cho 5 lớp bảo vệ; Bổ sung cơ chế WebSocket/SSE thay HTTP Polling 15–30s trên Web App; hoàn thiện `gpio_hold_en()` và Boot-Loop Circuit Breaker (`ADR-005`) cho sản phẩm thương mại; phát hành sự kiện `EVT_DEVICE_OFFLINE_ALERT` đồng bộ với Rule Engine; mở rộng hỗ trợ thêm chuẩn cảm biến BLE/RS485 Modbus trong công nghiệp nhỏ.

---

## 3. Danh Mục Hình Vẽ Dự Kiến (`Hình X.Y`)

| Ký hiệu | Tên hình dự kiến | Mục | Trạng thái |
|---|---|---|---|
| `Hình 1.1` | Sơ đồ khối định hướng giải pháp hệ thống 3 khối | `1.3` | D2 — `hinh-ve/hinh-1-1-so-do-khoi-3-khoi.d2` |
| `Hình 2.1` | Biểu đồ Use Case tổng quát hệ thống | `2.2.1` | D2 — `hinh-ve/hinh-2-1-use-case-tong-quat.d2` |
| `Hình 2.2` | Biểu đồ Use Case phân rã — Cấu hình & Quản trị thiết bị | `2.2.2` | D2 — `hinh-ve/hinh-2-2-use-case-cau-hinh-quan-tri.d2` |
| `Hình 2.3` | Biểu đồ Use Case phân rã — Tự động hóa & Điều khiển biên | `2.2.3` | D2 — `hinh-ve/hinh-2-3-use-case-tu-dong-hoa.d2` |
| `Hình 2.4` | Biểu đồ Use Case phân rã — Lịch biểu, Báo thức & Offline-First | `2.2.4` | D2 — `hinh-ve/hinh-2-4-use-case-lich-bieu-offline.d2` |
| `Hình 2.5` | Lưu đồ quy trình thu thập BLE, đánh giá Rule và bảo vệ Relay | `2.2.5` | D2 — `hinh-ve/hinh-2-5-luu-do-ble-luat-relay.d2` |
| `Hình 2.6` | Lưu đồ quy trình lưu trữ Offline và gửi bù Store-and-Forward | `2.2.5` | D2 — `hinh-ve/hinh-2-6-luu-do-store-and-forward.d2` |
| `Hình 2.7` | Lưu đồ quy trình đồng bộ cấu hình hai chiều Web ↔ Gateway | `2.2.5` | D2 — `hinh-ve/hinh-2-7-dong-bo-cau-hinh-hai-chieu.d2` |
| `Hình 3.1` | Bo mạch vi điều khiển ESP32-S3 sử dụng trong đề tài | `3.1.2` | `[CẦN ẢNH THỰC TẾ]` |
| `Hình 3.2` | Màn hình OLED SSD1327 1.5" và module RTC DS3231 | `3.1.3` | `[CẦN ẢNH THỰC TẾ]` |
| `Hình 3.3` | Module thẻ nhớ MicroSD, nút nhấn và còi Buzzer | `3.1.4` | `[CẦN ẢNH THỰC TẾ]` |
| `Hình 3.4` | Module Relay 4 kênh cách ly quang được lựa chọn (ảnh minh họa) | `3.1.5` | Ảnh nhà sản xuất + trích dẫn |
| `Hình 4.1` | Sơ đồ kiến trúc tổng quan hệ thống 3 khối và thiết bị HIL | `4.1.1` | D2 — `hinh-ve/hinh-4-1-kien-truc-tong-the-hil.d2` |
| `Hình 4.2` | Sơ đồ phân bổ tác vụ FreeRTOS trên Core 0 / Core 1 và Event Bus | `4.1.2` | D2 — `hinh-ve/hinh-4-2-phan-bo-tac-vu-freertos.d2` |
| `Hình 4.3` | Sơ đồ mạch ghép nối phần cứng hoàn chỉnh Smart Clock Gateway | `4.2.2` | `[CẦN ẢNH THỰC TẾ]` |
| `Hình 4.4` | Sơ đồ quan hệ thực thể (ERD) cơ sở dữ liệu PostgreSQL (7 bảng) | `4.2.3` | D2 — `hinh-ve/hinh-4-4-erd-7-bang.d2` |
| `Hình 4.5` | Thiết kế bố cục 4 trang xoay vòng (`1/4..4/4`) và trang `WI-FI SETUP` trên OLED SSD1327 | `4.2.4` | Tự vẽ sơ đồ / SVG |
| `Hình 4.6` | Wireframe giao diện Dashboard và quản lý Thiết bị Web App | `4.2.4` | Tự vẽ sơ đồ / Wireframe |
| `Hình 4.7` | Wireframe giao diện Rules (Hysteresis), Schedules và Modal ghép nối IMEI + PIN | `4.2.4` | Tự vẽ sơ đồ / Wireframe |
| `Hình 4.8` | Wireframe giao diện Captive Portal và Local Web Dashboard | `4.2.4` | Tự vẽ sơ đồ / Wireframe |
| `Hình 4.9` | Ảnh chụp thực tế 4 trang hiển thị (`1/4..4/4` Cloud Pairing) và `WI-FI SETUP` trên OLED SSD1327 | `4.3.3` | `[CẦN ẢNH THỰC TẾ]` |
| `Hình 4.10` | Ảnh chụp giao diện SoftAP Captive Portal và Local Web UI (`192.168.1.197`) | `4.3.3` | `[CẦN ẢNH THỰC TẾ]` |
| `Hình 4.11` | Ảnh chụp giao diện Đăng nhập và Dashboard giám sát thời gian thực | `4.3.3` | `[CẦN ẢNH THỰC TẾ]` |
| `Hình 4.12` | Ảnh chụp giao diện Quản lý thiết bị BLE/Relay và biểu đồ Telemetry | `4.3.3` | `[CẦN ẢNH THỰC TẾ]` |
| `Hình 4.13` | Ảnh chụp giao diện Quản lý luật tự động hóa (Hysteresis) | `4.3.3` | `[CẦN ẢNH THỰC TẾ]` |
| `Hình 4.14` | Ảnh chụp giao diện Quản lý lịch biểu và báo thức | `4.3.3` | `[CẦN ẢNH THỰC TẾ]` |
| `Hình 4.15` | Ảnh chụp giao diện Nhật ký sự kiện và Cài đặt múi giờ Gateway | `4.3.3` | `[CẦN ẢNH THỰC TẾ]` |
| `Hình 4.16` | Ảnh mô hình phần cứng Gateway hoàn chỉnh và đấu nối 4 chân điều khiển Relay sang mạch mô phỏng | `4.5.1` | `[CẦN ẢNH THỰC TẾ]` |
| `Hình 4.17` | Ảnh mô hình thử nghiệm liên thông 2 mạch (Gateway + IoT Simulator) | `4.5.1` | `[CẦN ẢNH THỰC TẾ]` |
| `Hình 4.18` | Sơ đồ quy trình triển khai CI/CD và hạ tầng Cloud (Render, Aiven, EMQX, GitHub Pages) | `4.5.2` | D2 — `hinh-ve/hinh-4-18-ci-cd-ha-tang-cloud.d2` |
| `Hình 5.1` | Cấu trúc nhị phân `sync_queue.bin` (24B/172B) và luồng Store-and-Forward | `5.1.2` | D2 — `hinh-ve/hinh-5-1-sync-queue-store-and-forward.d2` |
| `Hình 5.2` | Cơ chế Event Bus 64 slots và đơn điểm thu hồi bộ nhớ `free()` liên nhân | `5.2.2` | D2 — `hinh-ve/hinh-5-2-event-bus-free-lien-nhan.d2` |

---

## 4. Danh Mục Bảng Biểu Dự Kiến (`Bảng X.Y`)

| Ký hiệu | Tên bảng dự kiến | Mục | Trạng thái |
|---|---|---|---|
| `Bảng 2.1` | So sánh các hướng tiếp cận giải pháp Smart Home & IoT Gateway | `2.1.1` | Đã có dữ liệu thật (`fsd-smart-clock-gateway.md`) |
| `Bảng 2.2` | So sánh BLE GATT Connection và BLE Passive Observer | `2.1.2` | Đã có dữ liệu thật (`ADR-001`) |
| `Bảng 2.3` – `Bảng 2.9` | Bảng đặc tả chi tiết 7 Use Case (`UC-01` đến `UC-07`) | `2.3.1`–`2.3.7` | Đã có dữ liệu thật (`fsd-smart-clock-gateway.md`) |
| `Bảng 2.10` | Tổng hợp yêu cầu phi chức năng (Hiệu năng, Tài nguyên, Độ tin cậy, Bảo mật) | `2.4.1` | Đã có dữ liệu thật |
| `Bảng 3.1` | Thông số kỹ thuật các linh kiện phần cứng chính trên Gateway | `3.1` | Đã có dữ liệu thật |
| `Bảng 4.1` | Danh mục MQTT Topics và ánh xạ Relay Aliases (`relay_1..4`) | `4.1.2` | Đã có dữ liệu thật |
| `Bảng 4.2` | Bảng phân bổ chân GPIO trên ESP32-S3 | `4.2.1` | Đã có dữ liệu thật |
| `Bảng 4.3` – `Bảng 4.9` | Mô tả chi tiết 7 bảng CSDL (`User`, `Gateway`, `Device`, `Schedule`, `AutomationRule`, `EventLog`, `TelemetryLog`) | `4.2.3` | Đã có dữ liệu thật (`schema.prisma`) |
| `Bảng 4.10` | Bảng tiêu chuẩn thiết kế giao diện Web Dashboard (Industrial IoT Dark Mode) | `4.2.4` | Đã có dữ liệu thật (`DESIGN.md`) |
| `Bảng 4.11` | Tổng hợp thư viện và công cụ phát triển toàn hệ thống | `4.3.1` | Đã có dữ liệu thật |
| `Bảng 4.12` | Thống kê thông số phần mềm và tài nguyên đạt được theo thành phần | `4.3.2` | Đã có dữ liệu thật |
| `Bảng 4.13` | Kết quả kiểm thử tự động Host (`pytest`, C Native) và Cloud (`Jest`, `Vite`) | `4.4.1` | Đã có dữ liệu thật |
| `Bảng 4.14` | Kịch bản và kết quả kiểm thử phần cứng đơn lẻ (`T1..T8`) | `4.4.2` | Đã có dữ liệu thật |
| `Bảng 4.15` | Kết quả kiểm thử liên thông 2 mạch HIL (`Gates 1–5 & 7`, Soak 15p, Burst 100ms) | `4.4.2` | Đã có dữ liệu thật |
| `Bảng 4.16` | Kết quả kiểm thử dài hạn 24–48h, đo tải AC thật và Cloud Production | `4.4.3` | `[CẦN SỐ LIỆU THỰC TẾ]` |
| `Bảng 5.1` | Đánh giá hiệu quả cơ chế Store-and-Forward 172-byte & Backfill chống trùng | `5.1.3` | Đã có dữ liệu thật |
| `Bảng 5.2` | So sánh tài nguyên Heap/Stack và độ ổn định trước – sau tối ưu Event Bus & SRAM | `5.2.3` | Đã có dữ liệu thật |

---

## 5. Danh Mục Thuật Ngữ và Từ Viết Tắt Dự Kiến (A–Z)

| Thuật ngữ | Ý nghĩa |
|---|---|
| `ACK` | Tín hiệu xác nhận thực thi lệnh *(Acknowledgment)* |
| `API` | Giao diện lập trình ứng dụng *(Application Programming Interface)* |
| `BLE` | Công nghệ Bluetooth năng lượng thấp *(Bluetooth Low Energy)* |
| `BOLA` | Lỗ hổng phân quyền mức đối tượng *(Broken Object Level Authorization)* |
| `CI/CD` | Tích hợp liên tục và triển khai liên tục *(Continuous Integration / Continuous Deployment)* |
| `CRC` | Mã kiểm tra dư vòng *(Cyclic Redundancy Check)* |
| `CSV` | Định dạng tệp giá trị phân cách bằng dấu phẩy *(Comma-Separated Values)* |
| `DNS` | Hệ thống phân giải tên miền *(Domain Name System)* |
| `DRAM` | Bộ nhớ truy cập ngẫu nhiên động *(Dynamic Random-Access Memory)* |
| `Edge` | Xử lý tại biên mạng *(Edge Computing)* |
| `EMI` | Nhiễu điện từ *(Electromagnetic Interference)* |
| `ERD` | Sơ đồ quan hệ thực thể *(Entity Relationship Diagram)* |
| `ESS` | Dịch vụ cảm biến môi trường chuẩn Bluetooth SIG *(Environmental Sensing Service)* |
| `FATFS` | Hệ thống tệp bảng cấp phát tệp *(File Allocation Table File System)* |
| `FIFO` | Hàng đợi vào trước ra trước *(First In, First Out)* |
| `FreeRTOS` | Hệ điều hành thời gian thực mã nguồn mở *(Free Real-Time Operating System)* |
| `FSD` | Tài liệu đặc tả chức năng *(Functional Specification Document)* |
| `GAP` | Hồ sơ truy cập chung trong BLE *(Generic Access Profile)* |
| `GPIO` | Chân vào/ra đa năng *(General-Purpose Input/Output)* |
| `HIL` | Kiểm thử phần cứng trong vòng lặp *(Hardware-in-the-Loop)* |
| `HTTP` | Giao thức truyền tải siêu văn bản *(Hypertext Transfer Protocol)* |
| `I2C` | Giao tiếp nối tiếp hai dây *(Inter-Integrated Circuit)* |
| `IDOR` | Lỗ hổng tham chiếu đối tượng trực tiếp không an toàn *(Insecure Direct Object Reference)* |
| `IMEI` | Mã nhận dạng thiết bị di động quốc tế *(International Mobile Equipment Identity)* |
| `IoT` | Mạng lưới vạn vật kết nối *(Internet of Things)* |
| `ISR` | Trình phục vụ ngắt *(Interrupt Service Routine)* |
| `JSON` | Định dạng trao đổi dữ liệu JavaScript *(JavaScript Object Notation)* |
| `JWT` | Chuỗi mã thông báo bảo mật JSON *(JSON Web Token)* |
| `LAN` | Mạng cục bộ *(Local Area Network)* |
| `LWT` | Bản tin di chúc cuối cùng trong MQTT *(Last Will and Testament)* |
| `MAC` | Địa chỉ điều khiển truy cập môi trường truyền dẫn *(Media Access Control)* |
| `MQTT` | Giao thức truyền tin nhắn nhẹ xuất bản – đăng ký *(Message Queuing Telemetry Transport)* |
| `MQTTS` | Giao thức MQTT bảo mật qua TLS *(MQTT over TLS)* |
| `NVS` | Bộ nhớ lưu trữ không bay hơi trên ESP-IDF *(Non-Volatile Storage)* |
| `OLED` | Màn hình đi-ốt phát quang hữu cơ *(Organic Light-Emitting Diode)* |
| `ORM` | Ánh xạ quan hệ đối tượng *(Object-Relational Mapping)* |
| `OTA` | Cập nhật phần mềm qua mạng không dây *(Over-The-Air)* |
| `PCB` | Bảng mạch in *(Printed Circuit Board)* |
| `PIN` | Mã định danh cá nhân *(Personal Identification Number)* |
| `QoS` | Chất lượng dịch vụ truyền tin *(Quality of Service)* |
| `REST` | Kiến trúc truyền trạng thái biểu diễn *(Representational State Transfer)* |
| `RF` | Tần số vô tuyến *(Radio Frequency)* |
| `RTC` | Đồng hồ thời gian thực *(Real-Time Clock)* |
| `SNTP` | Giao thức đồng bộ thời gian mạng đơn giản *(Simple Network Time Protocol)* |
| `SoftAP` | Điểm truy cập Wi-Fi phần mềm *(Software Access Point)* |
| `SPA` | Ứng dụng web một trang *(Single Page Application)* |
| `SPI` | Giao diện ngoại vi nối tiếp *(Serial Peripheral Interface)* |
| `SPIFFS` | Hệ thống tệp Flash cho vi điều khiển *(SPI Flash File System)* |
| `SQL` | Ngôn ngữ truy vấn có cấu trúc *(Structured Query Language)* |
| `SRAM` | Bộ nhớ truy cập ngẫu nhiên tĩnh *(Static Random-Access Memory)* |
| `STA` | Chế độ trạm kết nối Wi-Fi *(Station Mode)* |
| `SVG` | Đồ họa vector khả mở *(Scalable Vector Graphics)* |
| `TCXO` | Bộ dao động tinh thể bù nhiệt *(Temperature Compensated Crystal Oscillator)* |
| `TLS` | Giao thức bảo mật tầng truyền tải *(Transport Layer Security)* |
| `TWDT` | Bộ định thời giám sát tác vụ *(Task Watchdog Timer)* |
| `UAF` | Lỗi sử dụng bộ nhớ sau khi giải phóng *(Use-After-Free)* |
| `UART` | Bộ thu phát không đồng bộ đa năng *(Universal Asynchronous Receiver-Transmitter)* |
| `UC` | Ca sử dụng *(Use Case)* |
| `UI` | Giao diện người dùng *(User Interface)* |

---

## 6. Bảng Truy Vết Đồng Nhất Xuyên Chương (`khung-do-an-ky-thuat-vi.md` §4.4)

| Trục kiểm tra | Đầu nguồn | Điểm đối chiếu | Trạng thái | Ghi chú kiểm chứng |
|---|---|---|---|---|
| **Trục 1: Khối kiến trúc** | `1.3` Định hướng giải pháp (3 khối) | `Chương 3` (`3.1` Phần cứng/Firmware, `3.2` Web App, `3.3` Server Backend) ↔ `4.1` Thiết kế kiến trúc | ✅ Khớp 100% | Thứ tự 3 khối đồng nhất từ `1.3` → `Chương 3` → `4.1`. |
| **Trục 2: Chức năng & Kiểm thử** | `2.2` Use Case phân rã (3 nhóm) | `2.3` (`2.3.1`–`2.3.7` cho `UC-01`..`UC-07`) ↔ `4.4` Kịch bản kiểm thử ↔ `4.3.3` Minh họa chức năng | ✅ Khớp 100% | 7 UC khớp đúng 7 màn hình/luồng minh họa và bảng kiểm thử (`4.4.1`–`4.4.3`), bao gồm ghép nối IMEI Luhn + PIN 6 ký tự. |
| **Trục 3: Mục tiêu & Kết luận** | `1.2` Mục tiêu đề tài (4 mục tiêu PGNV) | `6.1` Kết luận (đối chiếu từng mục tiêu đạt được & hạn chế) | ✅ Khớp 100% | 4 mục tiêu trong `1.2` đều có mục đối chiếu kết quả thực nghiệm và hạn chế tương ứng ở `6.1`. |
| **Trục 4: Bố cục & Tên chương** | `1.4` Bố cục đồ án | Tên Chương 1 → Chương 6 thực tế | ✅ Khớp 100% | Tên 6 chương ở `1.4` khớp chính xác bảng phân bổ và tiêu đề các chương. |
