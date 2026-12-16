# Hình vẽ đồ án

Toàn bộ sơ đồ của quyển đồ án, vẽ bằng **D2** (layout ELK, theme 1) và render cục bộ, không gửi nội dung ra dịch vụ ngoài. Số liệu chốt theo **firmware 2.3.0**, khớp `report-context.md`.

- `*.d2` là nguồn, sửa ở đây.
- `*.svg` dùng cho xem nhanh và bản web.
- `*.png` (scale 2) dùng để chèn vào Word.

Render lại:

```bash
./render.sh all
```

```bash
./render.sh hinh-4-4-erd-7-bang.d2
```

## Danh mục theo đề cương

| Hình | Tên | Mục | Tệp nguồn |
|---|---|---|---|
| 1.1 | Sơ đồ khối tổng quát 3 khối | 1.3 | `hinh-1-1-so-do-khoi-3-khoi.d2` |
| 2.1 | Biểu đồ Use Case tổng quát hệ thống | 2.2.1 | `hinh-2-1-use-case-tong-quat.d2` |
| 2.2 | Use Case phân rã — Cấu hình và Quản trị thiết bị | 2.2.2 | `hinh-2-2-use-case-cau-hinh-quan-tri.d2` |
| 2.3 | Use Case phân rã — Tự động hóa và Điều khiển biên | 2.2.3 | `hinh-2-3-use-case-tu-dong-hoa.d2` |
| 2.4 | Use Case phân rã — Lịch biểu, Báo thức và Offline-First | 2.2.4 | `hinh-2-4-use-case-lich-bieu-offline.d2` |
| 2.5 | Lưu đồ thu thập BLE, đánh giá luật và bảo vệ Relay | 2.2.5 | `hinh-2-5-luu-do-ble-luat-relay.d2` |
| 2.6 | Lưu đồ lưu trữ Offline và gửi bù Store-and-Forward | 2.2.5 | `hinh-2-6-luu-do-store-and-forward.d2` |
| 2.7 | Lưu đồ đồng bộ cấu hình hai chiều Web ↔ Gateway | 2.2.5 | `hinh-2-7-dong-bo-cau-hinh-hai-chieu.d2` |
| 4.1 | Kiến trúc tổng quan 3 khối và thiết bị HIL | 4.1.1 | `hinh-4-1-kien-truc-tong-the-hil.d2` |
| 4.2 | Phân bổ tác vụ FreeRTOS trên Nhân 0 / Nhân 1 và Event Bus | 4.1.2 | `hinh-4-2-phan-bo-tac-vu-freertos.d2` |
| 4.4 | ERD cơ sở dữ liệu PostgreSQL (7 bảng) | 4.2.3 | `hinh-4-4-erd-7-bang.d2` |
| 4.18 | Quy trình CI/CD và hạ tầng Cloud | 4.5.2 | `hinh-4-18-ci-cd-ha-tang-cloud.d2` |
| 5.1 | Cấu trúc `sync_queue.bin` (24 B / 172 B) và luồng Store-and-Forward | 5.1.2 | `hinh-5-1-sync-queue-store-and-forward.d2` |
| 5.2 | Event Bus 64 ngăn và đơn điểm thu hồi `free()` | 5.2.2 | `hinh-5-2-event-bus-free-lien-nhan.d2` |

## Hình bổ sung (chưa có số trong đề cương)

| Tệp | Nội dung | Đề xuất đặt tại |
|---|---|---|
| `hinh-bs-1-tuan-tu-ghep-noi-imei-pin.d2` | Tuần tự ghép nối Cloud Pairing bằng IMEI + PIN | 4.3 (UC-01) |
| `hinh-bs-2-tuan-tu-gui-bu-puback.d2` | Tuần tự gửi bù theo lô, chờ PUBACK 30 s | 5.1.2 |
| `hinh-bs-3-tuan-tu-factory-reset-cloud.d2` | Tuần tự khôi phục cài đặt gốc và đồng bộ lên Cloud | 4.3 (UC-07) |
| `hinh-bs-4-trang-thai-nut-bao-thuc.d2` | Trạng thái nút GPIO 0 / GPIO 4 và báo thức | 4.3 (UC-04) |
| `hinh-bs-5-trang-thai-gio-tin-cay.d2` | Trạng thái giờ tin cậy (DS3231, NTP 24 giờ) | 4.3 |

Khi chèn hình bổ sung, cần đánh số lại các hình phía sau trong chương và cập nhật danh mục hình ở `de-cuong-chi-tiet.md`.

## Lưu ý

- **Tầng trừu tượng.** Hình 2.x chỉ dùng khái niệm nghiệp vụ, không có tên hàm, tệp hay topic, đúng luật Chương 1–2. Hình 4.x, 5.x và hình bổ sung được phép có tên module, hàm và topic.
- **Relay (quyết định THU HẸP, 16/12/2026).** Relay là hạng mục mở rộng ngoài Phiếu giao nhiệm vụ; mô-đun vật lý chưa lắp. Hình 1.1 và 4.1 vẽ mô-đun nét đứt; Hình 4.1 thể hiện mạch mô phỏng đọc trực tiếp `GPIO 15..18`. Hình 2.3 và 2.5 mô tả logic phần mềm nên giữ nguyên.
- **Chiều «extend» ở Hình 2.2 và 2.4** vẽ đúng chuẩn UML: mũi tên đi từ ca mở rộng tới ca gốc (bản mermaid cũ của Hình 2.4 vẽ ngược, nay Chương 2 đã dùng ảnh PNG).
- **Hình 2.6** khá cao (tỉ lệ 1:3), vẫn vừa một trang A4 dọc. Nếu cần thu gọn, có thể tách thành hai pha "ghi" và "gửi bù".
- **Không vẽ ở đây.** Hình 4.3 và 4.9–4.17 là ảnh chụp thực tế (`[CẦN ẢNH THỰC TẾ]`). Hình 4.5–4.8 là wireframe giao diện, thuộc nhóm skill wireframe.
