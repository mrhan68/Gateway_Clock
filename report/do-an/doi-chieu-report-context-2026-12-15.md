# Đối chiếu `report-context.md` với hiện trạng project (15/12/2026)

`report-context.md` được viết ngày 12/12/2026, tại commit `8828756`. Sau thời điểm đó, project đã có thêm các thay đổi sau:

| Mốc | Nội dung | Trạng thái |
|---|---|---|
| `72d6450` | FSD v1.1 (đối soát 155 mục, quyết định Q1–Q9) | commit 13/12 |
| `e917984` | Đợt 1: Backend | commit 13/12 |
| `27be8a7` | Đợt 2: Firmware 2.2.0 | commit 13/12 |
| `8557b83` | Firmware 2.2.1 (DS3231 lưu UTC) | commit 13/12 |
| Đợt 3 | Mô hình cảm biến, firmware 2.3.0 | **chưa commit**, đang chấm theo swarm (GOAL-001..019) |

**Nguồn kiểm chứng:** mã nguồn hiện tại, `report/Ke_Hoach_Dieu_Chinh.md` và `fsd-smart-clock-gateway.md`. Ngày 15/12, Jest và host test C được chạy lại.

**Cột "Mức":**
- 🔴 Sai sự thật nếu giữ nguyên.
- 🟠 Thiếu tính năng mới hoặc số liệu cũ.
- 🟡 Cần xác nhận.

---

## A. Các điểm sai khác

| # | Mức | Chủ đề | `report-context` / chương đang ghi | Hiện trạng code | Chương bị ảnh hưởng |
|---|:-:|---|---|---|---|
| 1 | 🔴 | **Relay chưa lắp** | Relay 4 kênh, 5 lớp bảo vệ được mô tả như đang chạy trên phần cứng; độ trễ "vượt ngưỡng → ra lệnh `0,09–0,15s`" ghi là đo thực tế | FSD Q9 (13/12): relay **chưa lắp**; mọi kiểm thử trên tải treo ở Đợt R. Bảo vệ relay mới chỉ được kiểm chứng bằng host test | 1.2, 2.3 (UC-03), 2.4.2, 3.1.5, Bảng 3.1, Ch4 kiểm thử |
| 2 | 🔴 | **Hàng đợi SD Store-and-Forward** (hàng 11 Mục 4; Mục 5 giải pháp 5.1) | FIFO ghi nối tiếp; `read_offset` tăng khi enqueue outbox thành công; **không chờ PUBACK** | Vòng có trần `50.000` bản ghi; đầy thì bỏ bản cũ nhất và đếm số bỏ; thu gọn tệp khi rỗng; `fsync` dữ liệu trước header. Đọc lô 20 bằng `peek`, **chỉ `commit` (dời `read_offset`) sau PUBACK**. Bản ghi gắn cờ "uptime" khi giờ chưa tin cậy | 2.1.2, Hình 2.6 + đoạn sau, UC-05 (ngoại lệ "ưu tiên bảo vệ không gian" → bỏ bản cũ nhất), UC-06 bước 3–5, **toàn bộ 5.1**. Số đo "xả về 0 sau ~1,4s" là của bản cũ, cần đo lại |
| 3 | 🔴 | **Chống khởi động lặp** (hàng 3 Mục 4) | "Chưa cài boot-loop circuit breaker" | Đã cài: đếm trong `RTC_NOINIT`, ≥ 3 lần thì vào **safe mode** (bỏ nạp luật/lịch), xoá bộ đếm sau 120 s chạy ổn. Ghi `reset_reason` vào `/sdcard/logs/crash.log` và announce. TWDT giám sát cả supervisor. `gpio_hold_en` vẫn không dùng (FSD cấm) | 2.4.2 (đoạn "Lưu ý phạm vi hiện trạng"), 5.2, Ch6 hướng phát triển |
| 4 | 🔴 | **Cảnh báo cảm biến offline** (hàng 4 Mục 4) | Không module nào phát `EVT_DEVICE_OFFLINE_ALERT` | *(Đợt 3, chưa commit)* `ble_adapter` phát cảnh báo cho từng cảm biến đã đăng ký sau 60 s mất tín hiệu; bộ đánh giá luật phản ứng theo từng cảm biến. Phía relay vẫn để Đợt R | 2.2.3, UC-03 |
| 5 | 🔴 | **Mô hình cảm biến BLE** | Lọc danh sách trắng MAC; cảm biến đăng ký từ Web App | *(Đợt 3)* Chỉ cảm biến **đã đăng ký** mới vào luật. Cảm biến lạ vào bảng "phát hiện" (publish `ble/discovered`), người dùng bấm Thêm. Danh sách ≤ 16 lưu flash, có nguồn gốc local/cloud, đồng bộ qua `config/devices` (retained). Bỏ 2 cảm biến cài cứng. Có cờ `has_humidity` (không còn độ ẩm giả 60%). Backend không tự tạo thiết bị từ telemetry lạ; danh sách phát hiện lưu trong RAM, TTL 10 phút. Web trang Thiết bị có mục "Cảm biến phát hiện"; đăng ký local qua dashboard LAN và CLI | 2.2.2, UC-02 (cần thêm luồng phát hiện → đăng ký), 3.1.5 |
| 6 | 🟠 | **Luật tự động hóa** | Luật so sánh ngưỡng theo thiết bị | Luật khai báo rõ `metric` (nhiệt độ/độ ẩm): firmware, backend (cột `metric` mới trong `AutomationRule`, chưa commit), web Rules. **Không còn luật mặc định** ở cả firmware lẫn backend. Giới hạn 16 luật/16 lịch/16 cảm biến mỗi Gateway | UC-03 bước 1, Bảng 2.10 |
| 7 | 🔴 | **SoftAP cài đặt Wi-Fi** | `SmartClock-Setup` + Captive Portal (ngầm hiểu là mạng mở) | Luôn **WPA2** với mật khẩu riêng từng máy, hiện trên OLED trang Wi-Fi setup. Tự tắt sau **5 phút** STA ổn định. Mở lại bằng **nút thứ ba `GPIO 7`** (giữ 3 s, mở 10 phút) hoặc CLI `wifi ap`. Trang dashboard LAN `POST /save` cần API key; client qua SoftAP được tin | UC-01, 2.4.3, 3.1.4 ("hai nút nhấn"), Bảng 3.1, Hình 1.1/2.2 |
| 8 | 🔴 | **Khôi phục cài đặt gốc** | Giữ `GPIO 0` ≥ 5 s: xoá Wi-Fi, luật, lịch, xoay PIN, giữ IMEI | Một hàm chung cho 3 đường: BOOT 5 s, CLI `system factory-reset confirm`, `POST /api/system/factory_reset {"confirm":true}`. Xoá thêm: danh sách cảm biến, mật khẩu SoftAP, hàng đợi SD; **sinh lại API key**. Giữ: `gw_id`, IMEI, múi giờ, MQTT URI, CSV. Báo cloud `system/factory_reset` → backend **gỡ ghép nối**, xoá luật/lịch/thiết bị và retained; Gateway bỏ qua retained cũ | UC-07 (luồng chính + hậu điều kiện: phải ghép nối lại), 3.1.4 |
| 9 | 🔴 | **Đồng bộ giờ RTC** | SNTP **một lần** rồi tắt hẳn | Đồng bộ khi có mạng và **định kỳ 24 giờ ± 10 phút**, tắt SNTP giữa các lần; 2 máy chủ (`pool.ntp.org`, `time.google.com`). DS3231 lưu **UTC**, múi giờ chỉ dùng để hiển thị (bảng múi giờ, từ chối múi lạ). Có **cờ giờ tin cậy**: mất giờ thì không bịa ngày, OLED hiện `--:--`, lịch và báo thức không chạy tới khi đồng bộ | UC-01 bước 5, UC-04 (thêm ngoại lệ giờ chưa tin cậy), UC-06 bước 1, 3.1.3 |
| 10 | 🟠 | **Lưu luật/lịch trên SPIFFS** (hàng 2 Mục 4) | Ghi tệp tạm + `rename()` | Bản sao **A/B có CRC** (`storage_ab`), di trú tệp cũ một lần | UC-03 bước 2, UC-04 bước 3 và đoạn sau, 3.1.1 |
| 11 | 🟠 | `config.json` trên thẻ SD | Nạp `/sdcard/config.json` → `.bak` | Nạp vào NVS rồi **xoá**, xoá cả `.bak` cũ (không để bí mật dạng rõ trên thẻ) | Ch4 |
| 12 | 🟠 | **Backend bảo mật** | JWT cookie "khi `REQUIRE_AUTH=true`"; chống BOLA/IDOR | Xác thực **bật mặc định**, chỉ tắt được bằng `REQUIRE_AUTH=false` ngoài production; bắt buộc có `JWT_SECRET`. Kiểm tra chủ sở hữu trên cả 6 nhóm route, trả **404** (không lộ Gateway có tồn tại). Bỏ `POST /register-claim`. Xoá `TelemetryLog` cũ hơn 30 ngày. MQTT client backend dùng `clientId` cố định + `clean:false` | 2.4.3, 3.3.3 |
| 13 | 🟠 | **MQTT phía firmware** | `esp_mqtt_client_publish`, QoS 1 | Dùng `enqueue` (không chặn dispatcher); QoS theo loại bản tin; lệnh quá hạn bị từ chối (TTL). Topic mới: `system/factory_reset`, `ble/discovered`, `config/devices`. `/api/status` chỉ trả PIN cho client SoftAP hoặc có API key | 2.2, Ch4 |
| 14 | 🟠 | **Số liệu kiểm thử** | Jest **65/65** (4 suite); host C **20/20** (6 suite) | Chạy lại ngày 15/12 trên cây hiện tại: Jest **175/175** (6 suite); host C **93/93** (11 suite). Tại commit cuối `8557b83`: Jest 117/117, host 49/49 | Bảng 2.10, Ch4, Ch5 |
| 15 | 🟠 | **Phiên bản và tài nguyên** | Binary `~1,45 MiB` (dư 27%); heap trống `~68,6 KB` | Firmware **2.3.0** (chưa commit; 2.2.1 đã commit). Binary `1.549.472 B ≈ 1,48 MiB` (dư ~26%). Heap đọc ngày 13/12: `~70,7 KB` | Bảng 2.10, 3.1.2, 5.2 |
| 16 | 🟡 | **PIN trong announce** | Announce chứa `claim_pin` | Code vẫn gửi PIN dạng rõ, nhưng FSD MA-05 yêu cầu **không** (đang `[deviation]`, chưa sửa). Nếu Ch4 mô tả announce, nên ghi đây là hạn chế bảo mật | 2.4.3, Ch6 |
| 17 | 🟡 | **Điện trở kéo xuống Relay** | Điện trở `10 kΩ` gắn ngoài trên `GPIO 15..18` | Code bật pull-down **nội** (FSD RC-12 ghi ~45 kΩ nội); log ghi "10k". Relay chưa lắp nên chưa xác nhận có điện trở ngoài hay không | 2.4.2, 3.1.5, Bảng 3.1 |
| 18 | 🟡 | **Buzzer** | Pull-up nội khi khởi tạo | Đã gắn thêm điện trở kéo lên **12 kΩ ngoài** (13/12); `GPIO 5 = HIGH` là lệnh đầu tiên của `app_main` (sửa lỗi kêu ~0,5 s mỗi lần reset) | 3.1.4, Bảng 3.1 |
| 19 | 🟡 | **Bảng "sự thật" Mục 4 của `report-context`** | — | Các hàng 2, 3, 4, 11 nay **tự nó đã lỗi thời** (xem các điểm 10, 3, 4, 2). Nếu giữ, bộ luật (L4.7) sẽ dẫn người viết đến số liệu sai | `report-context.md` |
| 20 | 🟡 | **Sự cố chưa chẩn đoán** | — | 13/12 12:24 UTC: board reset `wdt` ngay sau lệnh `reboot`, không có log. Đang chờ chạy liền 24 giờ | Ch6 hạn chế (tuỳ chọn) |

## B. Điểm vẫn khớp

Các điểm sau đã kiểm lại, không đổi:
- Phân vùng Flash 16 MB, không bật PSRAM, FreeRTOS `1000 Hz`, TWDT `10 s`, Wi-Fi chạy trên Nhân 1.
- Event Bus 64 ngăn, mỗi tin ≤ 48 B, có `_Static_assert`.
- Header 24 B + bản ghi 172 B có CRC32, trần 50.000 bản ghi.
- SPI2 `4 MHz`, tự gắn lại thẻ mỗi `20 s`, bộ đệm RAM 50 phần tử khi rút thẻ.
- BLE quét thụ động với duty 30% (`100/30 ms`), lọc 2 s / `0,2°C` / `0,5%RH`.
- 4 trang OLED `1/4..4/4` + trang `WI-FI SETUP`.
- Rate-limit `20/15p` cho đăng nhập/đăng ký, `10/15p` cho ghép nối.
- 7 bảng Prisma, 7 trang Web.
- Crash dump `0xDEADBEEF` trong `RTC_NOINIT`.

## C. Quyết định cần anh chọn

1. **Mốc chốt số liệu cho quyển đồ án:**
   - (a) Firmware 2.2.1, commit `8557b83`. Ổn định, đã commit, nhưng thiếu mô hình cảm biến mới.
   - (b) Firmware 2.3.0, gồm Đợt 3. Đầy đủ hơn, nhưng chưa commit, swarm chưa chấm xong (GOAL-013 đang ở v002) và kiểm tra trên board với cảm biến thật (GOAL-018/019) chưa làm.
2. **Cách viết về Relay:**
   - Hạ về mức "cài đặt + kiểm thử host" (theo luật L8.5) và gắn thẻ đo trên tải.
   - Hoặc chờ lắp Relay (Đợt R) rồi mới viết.
3. **Mục 5.1:** cơ chế gửi bù đã đổi về bản chất (commit sau PUBACK, vòng có trần, bỏ bản cũ nhất). Mục này cần viết lại phần Giải pháp và đo lại phần Kết quả.
4. **Cập nhật `report-context.md`:** đây là bước đầu tiên trước khi sửa bất kỳ chương nào (luật L8.6).
