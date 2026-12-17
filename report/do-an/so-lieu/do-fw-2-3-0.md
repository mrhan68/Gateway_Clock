# Số liệu đo trên board — firmware 2.3.0

Thực hiện theo `report/do-an/yeu-cau-do-fw-2-3-0.md`. Ngày đo **17/12/2026**. Giờ ghi theo UTC, giờ Việt Nam = UTC + 7.

**Phương pháp.** Mọi lệnh được gửi qua serial bridge (`scripts/serial-bridge/ask.py`), chỉ dùng lệnh trong allowlist. Không factory reset, không đổi cấu hình. Các mốc `(ms)` là thời gian kể từ khi chip khởi động, lấy từ log `serial.log` của bridge. Thân log gốc nằm ở `testing/manual/logs/do-fw-2-3-0/` (thư mục bị gitignore). Trong các trích đoạn dưới đây, IMEI đã được che 8 chữ số giữa, mã PIN và mật khẩu SoftAP đã được bridge che thành `****`. Không có API key nào trong các trích đoạn.

**Kiểm tra trước khi đo (01:14:51 UTC).** `status` trả về Wi-Fi `CONNECTED (IP: 10.82.55.116)`, MQTT `ONLINE`, Active/Alive `0x7F`. Banner khởi động của các lần reboot bên dưới xác nhận `App version: 2.3.0`, `ELF file SHA256: 58eeeec50…`. Đây là bản 2.3.0 đã gồm bản sửa stack của tác vụ `softap_policy`.

**Thiết bị.** Gateway (USB `30:30:F9:1A:65:9C`). Board mô phỏng BLE (`28:84:85:50:69:E0`) phát cảm biến thử `sim-cloud-01` ở `25 °C / 50 %`. Luật có sẵn: #31 (`sim-cloud-01` nhiệt độ > 30 → `relay_1` ON) và #32 (độ ẩm > 70 → `relay_3` ON). Mô-đun Relay **chưa lắp**, nên "Kênh ON" là trạng thái logic trên gateway.

---

## M1 — Chuỗi khởi động đến khi có mạng

**Lệnh:** `reboot`. Lần 1 lúc 01:16:40, lần 2 lúc 01:27:29, lần 3 lúc 01:30:03, lần 4 lúc 01:32:33 UTC; các lần cách nhau ≥ 150 s. Kiểu reset: `RTC_SW_CPU_RST` (khởi động lại bằng phần mềm, không mất nguồn).

Lần 1 thiếu mốc 8, vì lúc đó board mô phỏng chưa phát bản tin. Ba lần đủ số liệu là lần 2, 3 và 4; lần 1 được giữ làm số liệu phụ.

| Mốc (ms) | Lần 1 (phụ) | Lần 2 | Lần 3 | Lần 4 |
|---|---:|---:|---:|---:|
| 1. `Calling app_main` | 458 | 458 | 458 | 458 |
| 2. OLED bật (`SSD1327 display powered ON`) | 674 | 674 | 674 | 674 |
| 3. `[BOOT 17/17]` + `System fully operational (Mask 0x7F)` | 2.725 | 2.721 | 2.730 | 2.745 |
| 4. Wi-Fi STA nhận IP (`sta ip`) | 3.522 | 3.495 | 3.541 | 3.513 |
| 5a. Giờ lấy từ DS3231 (`Restored time from DS3231`) | 661 | 661 | 661 | 661 |
| 5b. NTP đồng bộ xong (`Saved NTP synchronized time into DS3231`) | 7.728 | 6.897 | 18.914 | 20.723 |
| 6. `MQTT_ADAPTER: Connected to broker` | 4.938 | 4.821 | 4.789 | 4.745 |
| 7. `Published gateway announce` | 4.959 | 4.845 | 4.812 | 4.768 |
| 8. Bản tin đo đầu tiên (`Sensor telemetry forwarded to MQTT`) | — | 5.564 | 6.826 | 5.481 |

**Thống kê trên 3 lần đủ số liệu (lần 2–4):**

| Mốc | Nhỏ nhất | Lớn nhất | Trung bình |
|---|---:|---:|---:|
| 3. Đủ 7 tác vụ | 2.721 ms | 2.745 ms | **2.732 ms (2,73 s)** |
| 6. MQTT kết nối | 4.745 ms | 4.821 ms | **4.785 ms (4,79 s)** |

Nếu tính cả lần 1, trung bình mốc 3 là 2.730 ms và mốc 6 là 4.823 ms.

**Ghi chú:**
- **Nguồn giờ (mốc 5).** Firmware không in dòng "giờ tin cậy" riêng. Giờ được nạp từ DS3231 ở `661 ms` (nguồn tin cậy đầu tiên), sau đó NTP ghi đè và lưu ngược vào DS3231 ở `6,9–20,7 s` (`pool.ntp.org`). Thời điểm NTP xong dao động lớn vì phụ thuộc máy chủ NTP. Dòng log `Restored time from DS3231 (UTC)` in ra giờ địa phương (`08:27:31` khi UTC là `01:27:31`), dù có nhãn "UTC". Giá trị epoch của lệnh `time` vẫn đúng UTC (xem M4), nên đây chỉ là nhãn log sai.
- **So với số cũ.** `report-context.md` đang ghi mốc "đủ 7 tác vụ" = `2,23 s`. Số đó đo ngày 16/12 trên bản ELF `98fb67a33`, trong một lần khởi động **không có Wi-Fi**. Với Wi-Fi đã cấu hình và bản ELF `58eeeec50`, mốc này là **`2,72–2,75 s`**. Đề nghị dùng số mới làm mốc chốt fw 2.3.0, đồng thời ghi rõ điều kiện đo.
- **Đối chiếu chỉ tiêu:** đạt `< 5 s` của đặc tả thiết kế; chưa đạt `< 0,25 s` của Phiếu giao nhiệm vụ.

**Trích đoạn log gốc (lần 2–4):**

```text
### run2
rst:0xc (RTC_SW_CPU_RST),boot:0x8 (SPI_FAST_FLASH_BOOT)
I (447) app_init: App version:      2.3.0
I (447) app_init: ELF file SHA256:  58eeeec50...
I (458) main_task: Calling app_main()
I (661) APP_RTC: [RTC] Restored time from DS3231 (UTC): 2026-12-17 08:27:31
I (674) DISPLAY: SSD1327 display powered ON successfully!
I (2721) MAIN: [BOOT 17/17] Starting Event Bus Dispatcher (Core 0, Priority 6)...
[SYS] System fully operational with all 7 production tasks active (Mask 0x7F).
I (3495) esp_netif_handlers: sta ip: 10.82.55.116, mask: 255.255.255.0, gw: 10.82.55.197
I (4821) MQTT_ADAPTER: Connected to broker: mqtts://b5e66175.ala.asia-southeast1.emqxsl.com:8883
I (4845) MQTT_ADAPTER: Published gateway announce to 'gateway/gw_smartclock_01/announce' (IMEI=8698********881)
I (6897) APP_RTC: [RTC] Saved NTP synchronized time into DS3231 (UTC).
I (5564) UPLINK: Sensor telemetry forwarded to MQTT: {"device_id":"sim-cloud-01","temperature":25.00,"humidity":50.00,"uptime_s":5,"valid":true}
### run3
rst:0xc (RTC_SW_CPU_RST),boot:0x8 (SPI_FAST_FLASH_BOOT)
I (447) app_init: App version:      2.3.0
I (447) app_init: ELF file SHA256:  58eeeec50...
I (458) main_task: Calling app_main()
I (661) APP_RTC: [RTC] Restored time from DS3231 (UTC): 2026-12-17 08:30:05
I (674) DISPLAY: SSD1327 display powered ON successfully!
I (2730) MAIN: [BOOT 17/17] Starting Event Bus Dispatcher (Core 0, Priority 6)...
[SYS] System fully operational with all 7 production tasks active (Mask 0x7F).
I (3541) esp_netif_handlers: sta ip: 10.82.55.116, mask: 255.255.255.0, gw: 10.82.55.197
I (4789) MQTT_ADAPTER: Connected to broker: mqtts://b5e66175.ala.asia-southeast1.emqxsl.com:8883
I (4812) MQTT_ADAPTER: Published gateway announce to 'gateway/gw_smartclock_01/announce' (IMEI=8698********881)
I (18914) APP_RTC: [RTC] Saved NTP synchronized time into DS3231 (UTC).
I (6826) UPLINK: Sensor telemetry forwarded to MQTT: {"device_id":"sim-cloud-01","temperature":25.00,"humidity":50.00,"uptime_s":6,"valid":true}
### run4
rst:0xc (RTC_SW_CPU_RST),boot:0x8 (SPI_FAST_FLASH_BOOT)
I (447) app_init: App version:      2.3.0
I (447) app_init: ELF file SHA256:  58eeeec50...
I (458) main_task: Calling app_main()
I (661) APP_RTC: [RTC] Restored time from DS3231 (UTC): 2026-12-17 08:32:35
I (674) DISPLAY: SSD1327 display powered ON successfully!
I (2745) MAIN: [BOOT 17/17] Starting Event Bus Dispatcher (Core 0, Priority 6)...
[SYS] System fully operational with all 7 production tasks active (Mask 0x7F).
I (3513) esp_netif_handlers: sta ip: 10.82.55.116, mask: 255.255.255.0, gw: 10.82.55.197
I (4745) MQTT_ADAPTER: Connected to broker: mqtts://b5e66175.ala.asia-southeast1.emqxsl.com:8883
I (4768) MQTT_ADAPTER: Published gateway announce to 'gateway/gw_smartclock_01/announce' (IMEI=8698********881)
I (20723) APP_RTC: [RTC] Saved NTP synchronized time into DS3231 (UTC).
I (5481) UPLINK: Sensor telemetry forwarded to MQTT: {"device_id":"sim-cloud-01","temperature":25.00,"humidity":50.00,"uptime_s":5,"valid":true}
```

---

## M2 — Heap

**Lệnh `status` khi MQTT đã kết nối** (khởi động lần 4 lúc 01:32:33 UTC):

| Giờ (UTC) | Uptime | Free Heap | MQTT |
|---|---:|---:|---|
| 01:35:39 | 185 s | 59.864 B | ONLINE |
| 01:46:51 | 857 s | 65.536 B | ONLINE |
| 01:51:55 | 1.160 s | 65.204 B | ONLINE |

**Các dòng `[SYS HEALTH]` trong 31,5 phút có MQTT** (uptime 10,8–1.901 s, 190 mẫu, mỗi mẫu cách nhau 10 s, không lần nào mất MQTT):
- Nhỏ nhất: **59.676 B**.
- Lớn nhất: **65.560 B**.
- Giá trị phổ biến nhất: **65.536 B** (55 mẫu), tiếp theo là 65.540 B (50 mẫu).
- Diễn biến: trong khoảng 5 phút đầu sau khởi động, heap nằm ở `59,7–59,9 KB`; từ uptime khoảng `310 s` heap tăng lên rồi ổn định ở `65,1–65,6 KB` cho đến hết cửa sổ đo. Không thấy xu hướng giảm dần.
- Active/Alive luôn là `0x7F`.
- **Heap nhỏ nhất từng đạt (minimum free heap / largest free block):** lệnh `status` **không có** trường này, nên không ghi được.

```text
I (10771) SUPERVISOR: [SYS HEALTH] Active: 0x7F | Alive: 0x7F | Free Heap: 59724 B
I (20773) SUPERVISOR: [SYS HEALTH] Active: 0x7F | Alive: 0x7F | Free Heap: 59684 B
I (30776) SUPERVISOR: [SYS HEALTH] Active: 0x7F | Alive: 0x7F | Free Heap: 59844 B
I (300813) SUPERVISOR: [SYS HEALTH] Active: 0x7F | Alive: 0x7F | Free Heap: 59864 B
I (310814) SUPERVISOR: [SYS HEALTH] Active: 0x7F | Alive: 0x7F | Free Heap: 65412 B
I (320815) SUPERVISOR: [SYS HEALTH] Active: 0x7F | Alive: 0x7F | Free Heap: 65540 B
I (330816) SUPERVISOR: [SYS HEALTH] Active: 0x7F | Alive: 0x7F | Free Heap: 65540 B
I (3341229) SUPERVISOR: [SYS HEALTH] Active: 0x7F | Alive: 0x7F | Free Heap: 65124 B
```

---

## M3 — Gửi bù sau khi mất mạng — **Chưa đạt, phép đo không hoàn tất**

**Diễn biến:**
- **02:04:45 UTC — `sd queue` ban đầu:** `Error opening /sdcard/data/sync_queue.bin (errno=2: No such file or directory)`, tức là chưa có tệp hàng đợi, 0 bản ghi chưa xác nhận.
- **Người vận hành tắt điểm phát Wi-Fi.** Log ghi mất Wi-Fi và MQTT ở uptime `2.221,6 s` (≈ 02:09:34 UTC).
- **Thẻ nhớ hỏng giữa chừng:** từ uptime `2.407,1 s` (≈ 3 phút sau khi mất mạng), mọi thao tác với tệp hàng đợi đều lỗi `sdmmc ... 0x107` và `I/O error`. Có 109 lần `Cannot open /sdcard/data/sync_queue.bin` cho tới khi mạng có lại.
- **`sd queue` ở phút 5 (02:14:37) và phút 10 (02:19:38):** cả hai lần đều trả về `errno=5: I/O error`. Cùng lúc đó, `sd status` vẫn báo `MOUNTED`, và `RAM Fallback Buffer: 0 / 50`.
- **Người vận hành bật lại mạng.** Wi-Fi có IP lại ở `2.638,8 s` và MQTT kết nối lại ở `2.640,1 s` (≈ 02:16:33 UTC), tức thời gian mất mạng thực tế khoảng **7 phút**, không phải 10 phút như yêu cầu.
- **Không có dòng `[BACKFILL]` nào** sau khi MQTT kết nối lại, vì hàng đợi trên thẻ không đọc được.

**Kết quả yêu cầu:** tổng số bản ghi gửi bù, số lô, số bản ghi `dropped`, thời gian xả hàng đợi, khoảng cách giữa các lô và số lô phải gửi lại sau 30 giây đều **không xác định được** trong lần đo này.

**Nguyên nhân khả dĩ và phát hiện:**
1. **Sụt nguồn USB.** Cùng khoảng thời gian đó, board mô phỏng (chung nguồn USB với gateway) bị reset do sụt áp (`Brownout detector was triggered`) khi bật Wi-Fi để nối vào mạng `TPLink_P1908` đã lưu sẵn. Log của board mô phỏng có tổng cộng **38 lần brownout**. Sụt áp trên đường nguồn chung nhiều khả năng đã làm thẻ nhớ của gateway mất trạng thái.
2. **Lỗi firmware (mức quan sát phần cứng).** Khi thẻ trả về `I/O error`, firmware **vẫn coi thẻ là đã mount** và **không chuyển sang bộ đệm vòng dự phòng trên RAM** (bộ đệm vẫn `0 / 50`). Hậu quả là các bản ghi trong lúc mất mạng bị mất, trái với cơ chế Store-and-Forward. Cơ chế dự phòng hiện chỉ kích hoạt khi phát hiện rút thẻ, không kích hoạt khi thẻ còn cắm nhưng lỗi I/O. Cần đưa lỗi này vào `/define` hoặc lập một goal sửa riêng.
3. **Lệnh `sd diag` (M4) không liên quan** tới lỗi này: lần hỏng thẻ do `sd diag` đã được lần reboot của M1 khắc phục, và sau đó không chạy lại `sd diag`.

**Để đo lại M3:**
- Cấp nguồn riêng cho board mô phỏng (không dùng chung hub), hoặc xóa Wi-Fi đã lưu trên board mô phỏng.
- `reboot` gateway để mount lại thẻ, rồi kiểm tra `sd queue`.
- Tắt mạng đủ 10 phút.

```text
W (2221571) WIFI_PROV: [WIFI] Disconnected from AP (Reason code: 105).
W (2221576) MQTT_ADAPTER: Disconnected from MQTT broker
E (2407094) sdmmc_cmd: sdmmc_read_sectors_dma: sdmmc_send_cmd returned 0x107
E (2407096) SD_LOGGER: Cannot open /sdcard/data/sync_queue.bin (errno=5: I/O error)
E (2408078) sdmmc_cmd: sdmmc_read_sectors_dma: sdmmc_send_cmd returned 0x107
I (2638796) esp_netif_handlers: sta ip: 10.82.55.116, mask: 255.255.255.0, gw: 10.82.55.197
I (2640115) MQTT_ADAPTER: Connected to broker: mqtts://b5e66175.ala.asia-southeast1.emqxsl.com:8883
# board mô phỏng, cùng khoảng thời gian:
I BOD: Brownout detector was triggered
rst:0x3 (RTC_SW_SYS_RST),boot:0x8 (SPI_FAST_FLASH_BOOT)
```

---

## M4 — Thẻ nhớ và giờ

**Lệnh lúc 01:15:12–01:15:21 UTC:**

| Hạng mục | Kết quả | Nguồn |
|---|---|---|
| Trạng thái thẻ | `MOUNTED (FAT32)`, điểm mount `/sdcard`; bộ đệm RAM dự phòng `0 / 50` | `sd status` |
| Dung lượng thẻ | **Không có**: `sd status` không in dung lượng | — |
| Tần số SPI | `4000 kHz` (4 MHz), mount ngay lần thử 1/3; thẻ không hỗ trợ CMD59 nên chạy không có SPI CRC | log khởi động |
| Tệp hàng đợi, số bản ghi | Lần đầu (01:15) lỗi `I/O error`, vì `sd diag` vừa làm hỏng bus (xem ghi chú). Lần 02:04 báo không có tệp, tức hàng đợi rỗng, 0 bản ghi | `sd queue` |
| Giờ hiện tại | `2026-12-17 08:15:21` (giờ VN), epoch `1797470121` = `01:15:21 UTC` (khớp đồng hồ chuẩn) | `time` |
| Trạng thái tin cậy, nguồn giờ, lần NTP gần nhất | `time` **không in** các mục này. Theo log: nguồn đầu là DS3231, sau đó NTP (`pool.ntp.org`) đồng bộ ở mỗi lần khởi động có mạng (M1: `6,9–20,7 s` sau khởi động), rồi đồng bộ lại khoảng 24 giờ một lần (`SNTP stopped; next sync in ~24 h`) | log |

**⚠️ Ghi chú về `sd diag`.** Lệnh này **không phải lệnh chỉ đọc**. Nó chuyển 4 chân SPI của thẻ (CS/MOSI/CLK/MISO) thành GPIO input (`serial_cli.c`, nhánh `sd diag`), làm hỏng bus của thẻ đang mount: lần `sd queue` ngay sau đó báo `I/O error`, cho tới khi reboot. Kết quả `sd diag` lúc 01:15:
`[Floating] CS=1, MOSI=0, CLK=0, MISO=1` · `[PullDown] CS=0, MOSI=0, CLK=0, MISO=1` · `[PullUp] CS=1, MOSI=0, CLK=0, MISO=1`.
Vì vậy `sd diag` đã được gỡ khỏi allowlist của bridge (`scripts/serial-bridge/bridge.py`), và không dùng lệnh này để lấy số liệu.

---

## M5 — Độ trễ luật tự động hóa (mức logic)

**Kịch bản:** board mô phỏng phát `sim-cloud-01` (định dạng `181a`), đổi nhiệt độ `25 → 32 °C` để kích hoạt luật #31, rồi hạ về `25 °C` để luật nhả (Hysteresis `28,5 °C`), nghỉ 65 s giữa các chu kỳ. Lệnh simulator dùng: `set temp 32.0` / `set temp 25.0`. Không dùng `mqtt cmd` hay `relay …`. Thời gian chạy: 01:35:39–01:41:30 UTC.

**Cách đo.** Dòng nhận gói BLE (`[BLE] Sensor …`) không có mốc ms, nên thời điểm bắt đầu được lấy là dòng `UPLINK: Sensor telemetry forwarded` của gói `32 °C`. Dòng này do cùng sự kiện dữ liệu cảm biến sinh ra, nên trùng thời điểm gateway xử lý gói. Thời điểm kết thúc là dòng `RELAY_CTRL: Relay 1 (relay_1) turned ON`. Phép đo **không gồm** thời gian từ sóng radio đến lúc gói được xử lý, và không gồm thời gian đóng tiếp điểm Relay (chưa lắp).

| Chu kỳ | Bản tin đo (ms) | Luật kích hoạt (ms) | Kênh 1 ON (ms) | Độ trễ bản tin → Kênh ON |
|:---:|---:|---:|---:|---:|
| 1 | 186.603 | 186.605 | 186.609 | 6 ms |
| 2 | 258.054 | 258.056 | 258.059 | 5 ms |
| 3 | 328.309 | 328.311 | 328.314 | 5 ms |
| 4 | 398.768 | 398.771 | 398.777 | 9 ms |
| 5 | 469.518 | 469.520 | 469.523 | 5 ms |

**Kết quả:** nhỏ nhất **5 ms**, lớn nhất **9 ms**, trung bình **6,0 ms**. Cả 5 chu kỳ đều nhả đúng (`turned OFF` khi về `25 °C`). Đạt ngưỡng `< 50 ms` của đặc tả thiết kế ở mức logic trên gateway. Số `0,09–0,15 s` cũ đo giữa bản tin đo và bản tin lệnh trên broker, tức có cả độ trễ MQTT, nên hai số không cùng phạm vi.

```text
### cycle1
I (186603) UPLINK: Sensor telemetry forwarded to MQTT: {"device_id":"sim-cloud-01","temperature":32.00,"humidity":50.00,"uptime_s":186,"valid":true}
I (186605) RULE_ENGINE: >>> [GT EDGE-UP] Rule #31 TRIGGERED! Sensor 'sim-cloud-01' val=32.00 >= thr=30.00 -> 'relay_1' CMD='ON'
I (186609) RELAY_CTRL: Relay 1 (relay_1) turned ON [Reason: RULE_TRIGGER, Max Duration: 14400 s]
### cycle2
I (258054) UPLINK: Sensor telemetry forwarded to MQTT: {"device_id":"sim-cloud-01","temperature":32.00,"humidity":50.00,"uptime_s":257,"valid":true}
I (258056) RULE_ENGINE: >>> [GT EDGE-UP] Rule #31 TRIGGERED! Sensor 'sim-cloud-01' val=32.00 >= thr=30.00 -> 'relay_1' CMD='ON'
I (258059) RELAY_CTRL: Relay 1 (relay_1) turned ON [Reason: RULE_TRIGGER, Max Duration: 14400 s]
### cycle3
I (328309) UPLINK: Sensor telemetry forwarded to MQTT: {"device_id":"sim-cloud-01","temperature":32.00,"humidity":50.00,"uptime_s":327,"valid":true}
I (328311) RULE_ENGINE: >>> [GT EDGE-UP] Rule #31 TRIGGERED! Sensor 'sim-cloud-01' val=32.00 >= thr=30.00 -> 'relay_1' CMD='ON'
I (328314) RELAY_CTRL: Relay 1 (relay_1) turned ON [Reason: RULE_TRIGGER, Max Duration: 14400 s]
### cycle4
I (398768) UPLINK: Sensor telemetry forwarded to MQTT: {"device_id":"sim-cloud-01","temperature":32.00,"humidity":50.00,"uptime_s":398,"valid":true}
I (398771) RULE_ENGINE: >>> [GT EDGE-UP] Rule #31 TRIGGERED! Sensor 'sim-cloud-01' val=32.00 >= thr=30.00 -> 'relay_1' CMD='ON'
I (398777) RELAY_CTRL: Relay 1 (relay_1) turned ON [Reason: RULE_TRIGGER, Max Duration: 14400 s]
### cycle5
I (469518) UPLINK: Sensor telemetry forwarded to MQTT: {"device_id":"sim-cloud-01","temperature":32.00,"humidity":50.00,"uptime_s":469,"valid":true}
I (469520) RULE_ENGINE: >>> [GT EDGE-UP] Rule #31 TRIGGERED! Sensor 'sim-cloud-01' val=32.00 >= thr=30.00 -> 'relay_1' CMD='ON'
I (469523) RELAY_CTRL: Relay 1 (relay_1) turned ON [Reason: RULE_TRIGGER, Max Duration: 14400 s]
```

---

## Kết quả Đợt 3 đã có (GOAL-018/019, không đo lại)

Nguồn: `.swarm/` (baseline v002, audit COMPLETE ngày 16/12/2026) và `testing/manual/logs/goal018-019-evidence-2026-12-16.md`.

| Ca | Nội dung | Kết quả |
|---|---|---|
| GOAL-018 (các tiêu chí khác) | Sổ cảm biến bền qua khởi động lại và mất điện; đánh dấu `OFFLINE` | PASS (verdict evaluator, `.swarm/`) |
| GOAL-018 AC-04 | Thêm cảm biến trên web cục bộ, sau đó cloud đẩy danh sách xuống mà mục cục bộ vẫn được giữ | PASS |
| GOAL-019 (1) | Nhiệt độ và độ ẩm hiện trên OLED và web; luật đổi trạng thái Kênh | PASS |
| GOAL-019 (2) | Thiết bị lạ `TEMP:35` không đổi Kênh, hiện ở mục "phát hiện" trên web | PASS (sau khi sửa quota subscription EMQX) |
| GOAL-019 (3) | Phát trùng tên từ MAC khác không thay MAC đã gắn | PASS |
| GOAL-019 (4) | Cảm biến chỉ đo nhiệt không làm tắt nhầm Máy hút ẩm | PASS |
| GOAL-019 (4b) | Mất điện khi router tắt: sổ cảm biến và luật vẫn còn, luật vẫn chạy | PASS |
| GOAL-019 (5) | Mất tín hiệu thì `OFFLINE` sau khoảng 60 s (đo `60,8 s`) | PASS |
