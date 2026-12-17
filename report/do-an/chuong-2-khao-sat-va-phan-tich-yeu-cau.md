# CHƯƠNG 2. KHẢO SÁT VÀ PHÂN TÍCH YÊU CẦU

Từ định hướng kiến trúc ba khối và mục tiêu tự hành tại chỗ đã xác định ở Chương 1, Chương 2 tiến hành khảo sát các hướng tiếp cận giải pháp hiện có, phân tích chuẩn truyền thông cảm biến cũng như cơ chế lưu trữ ngoại tuyến phù hợp với vi điều khiển. Trên cơ sở đó, hệ thống các tác nhân, biểu đồ Use Case, lưu đồ quy trình nghiệp vụ, 7 bảng đặc tả chức năng và hệ thống yêu cầu phi chức năng được mô hình hóa làm căn cứ thiết kế cho các chương tiếp theo.

## 2.1. Khảo sát hiện trạng

### 2.1.1. Khảo sát các giải pháp Smart Home và IoT Gateway hiện có

Thị trường tự động hóa không gian sống và giám sát vi khí hậu hiện chia thành ba nhóm giải pháp chủ đạo: hệ sinh thái Smart Home phụ thuộc đám mây (Cloud-only), bộ điều khiển trung tâm cục bộ chạy trên máy tính nhúng (như Raspberry Pi cài đặt Home Assistant) và bộ điều khiển logic khả trình PLC dùng trong công nghiệp. Mỗi hướng tiếp cận giải quyết tốt một phân khúc nhất định, nhưng đều bộc lộ giới hạn khi đối chiếu với bài toán thiết bị để bàn kiêm bộ điều phối an toàn tại biên.

Nhóm giải pháp Cloud-only phổ thông (ổ cắm thông minh, công tắc Wi-Fi giá rẻ) có ưu điểm lớn về chi phí đầu tư ban đầu thấp và thao tác cài đặt nhanh qua ứng dụng di động. Tuy nhiên, toàn bộ kịch bản điều khiển theo ngưỡng nhiệt độ hoặc lịch hẹn giờ đều nằm trên máy chủ từ xa; khi đường truyền Internet gián đoạn, thiết bị mất khả năng tự động hóa lẫn lưu vết dữ liệu đo đạc (`[CẦN BỔ SUNG TRÍCH DẪN]`). Ở chiều ngược lại, mô hình Local Hub dựa trên máy tính nhúng như Raspberry Pi khắc phục được tính phụ thuộc Internet và hỗ trợ đa dạng giao thức, nhưng đòi hỏi nguồn cấp công suất cao hơn, tiêu tốn nhiều tài nguyên hệ điều hành Linux và thiếu cơ chế hiển thị đồng hồ trực quan tích hợp sẵn nếu không lắp thêm màn hình rời.

Trong môi trường kỹ thuật hoặc kho bảo quản yêu cầu độ tin cậy cao, bộ điều khiển PLC công nghiệp đáp ứng rất tốt khả năng vận hành liên tục, chống nhiễu điện từ và đóng cắt tải ổn định. Dù vậy, chi phí phần cứng PLC thường vượt xa ngân sách của quy mô hộ gia đình hoặc phòng máy nhỏ (`[CẦN SỐ LIỆU THỰC TẾ]` về mức chênh lệch giá thành đầu tư), đồng thời việc cấu hình giao diện Web quản trị từ xa hoặc tích hợp cảm biến không dây tiêu thụ năng lượng thấp cần thêm nhiều mô-đun mở rộng đắt đỏ. Hướng tiếp cận của đề tài là kết hợp tính nhỏ gọn của đồng hồ điện tử để bàn với năng lực xử lý thời gian thực của vi điều khiển ESP32-S3, đặt toàn bộ luật tự động hóa, khóa bảo vệ phần cứng và bộ đệm dữ liệu ngay tại biên. Bảng 2.1 tổng hợp các tiêu chí đối chiếu giữa bốn hướng tiếp cận trên.

**Bảng 2.1.** *So sánh các hướng tiếp cận giải pháp Smart Home và IoT Gateway*

| Tiêu chí đối chiếu | Smart Home Cloud-only | Local Hub (Raspberry Pi / Home Assistant) | PLC công nghiệp | Đồng hồ tích hợp Edge Gateway (ESP32-S3) |
|---|---|---|---|---|
| **Khả năng tự hành khi mất Internet** | Không (ngừng luật và lịch biểu) | Có (xử lý cục bộ trên mạng LAN) | Có (chạy độc lập tại chỗ) | Có (Offline-First 100%, giữ giờ bằng RTC DS3231) |
| **Lưu trữ dữ liệu khi mất mạng** | Mất dữ liệu hoặc phụ thuộc bộ nhớ đệm nhỏ | Lưu vào thẻ nhớ hoặc SSD nội bộ của máy tính nhúng | Lưu giới hạn trên bộ nhớ PLC hoặc cần màn hình giám sát công nghiệp (HMI/SCADA) | Lưu tệp CSV ngày kết hợp hàng đợi nhị phân 172 bytes có kiểm tra lỗi trên MicroSD và tự gửi bù |
| **Chi phí phần cứng & năng lượng** | Thấp | Trung bình đến cao (cần nguồn 5V dòng lớn) | Cao (`[CẦN SỐ LIỆU THỰC TẾ]`) | Thấp đến trung bình (`[CẦN SỐ LIỆU THỰC TẾ]`) |
| **Hiển thị trực quan tại chỗ** | Không có hoặc chỉ có đèn LED trạng thái | Cần lắp thêm màn hình ngoài | Cần kết nối màn hình công nghiệp riêng | Tích hợp sẵn OLED SSD1327 128×128 hiển thị giờ và trạng thái |
| **Bảo vệ tải công suất tại biên** | Phụ thuộc từng hãng, thường thiếu khóa liên động | Cấu hình qua phần mềm, phụ thuộc độ ổn định hệ điều hành | Rất cao (mạch cách ly và logic cứng) | 5 lớp bảo vệ tại phần mềm nhúng (vùng trễ chống dao động ngưỡng, thời gian nghỉ giữa hai lệnh, chống đóng ngắt nhanh máy nén, khóa chéo tải xung đột và tự ngắt khi mất tín hiệu cảm biến) |
| **Độ phức tạp triển khai** | Thấp (cắm và chạy qua ứng dụng hãng) | Trung bình đến cao (cài đặt hệ điều hành, container, tệp cấu hình) | Cao (lập trình ngôn ngữ sơ đồ thang công nghiệp Ladder/FBD chuyên dụng) | Trung bình (cấp nguồn, cấu hình Wi-Fi qua điểm phát cài đặt cục bộ SoftAP Captive Portal) |

Từ Bảng 2.1, hai điểm cân bằng quan trọng của giải pháp đề xuất thể hiện rõ. Thứ nhất, thay vì gánh chi phí phần cứng của máy tính nhúng hay PLC, hệ thống tận dụng vi điều khiển ESP32-S3 có sẵn Wi-Fi/BLE trên cùng một chip để đạt mức tiêu thụ tài nguyên gọn nhẹ mà vẫn duy trì được tính tự hành khi mất mạng. Thứ hai, các lớp bảo vệ cơ cấu chấp hành vốn chỉ phổ biến trong hệ thống công nghiệp (như chống đóng ngắt nhanh máy nén và khóa liên động Quạt–Sưởi) được đưa thẳng xuống tầng phần mềm nhúng thời gian thực thay vì phó mặc cho tầng ứng dụng đám mây.

### 2.1.2. Khảo sát chuẩn truyền thông cảm biến BLE và lưu trữ ngoại tuyến

Trong bài toán thu thập nhiệt độ và độ ẩm từ các nút cảm biến chạy pin đặt rải rác trong phòng, công nghệ BLE thường được triển khai theo hai mô hình: kết nối có trạng thái qua giao thức truyền thuộc tính hai chiều hướng kết nối (Generic Attribute Profile - `GATT Connection`) hoặc quan sát quảng bá thụ động qua lớp quản lý phát và quét quảng bá (Generic Access Profile - `GAP Passive Observer`). Việc lựa chọn mô hình nào tác động trực tiếp đến tuổi thọ pin cảm biến, dung lượng RAM khả dụng trên Gateway và độ ổn định khi chia sẻ chung bộ thu phát vô tuyến 2,4 GHz với Wi-Fi.

Ở chế độ `GATT Connection`, Gateway phải chủ động ghép đôi, duy trì kết nối liên tục và trao đổi các gói tin bắt tay định kỳ với từng cảm biến. Cách làm này cho phép truyền dữ liệu hai chiều, nhưng khiến cảm biến tiêu hao năng lượng nhanh hơn, giới hạn số lượng nút kết nối đồng thời do bộ nhớ RAM cho bảng dịch vụ GATT bị hạn chế, đồng thời buộc người dùng thao tác ghép đôi thủ công khi thêm thiết bị mới. Ngược lại, chế độ `BLE Passive Observer` chỉ lắng nghe các gói tin quảng bá phát một chiều từ cảm biến theo các chuẩn mở (`0x181A`, `BTHome V2` mã `0xFCD2` hoặc gói dữ liệu nhà sản xuất tùy chỉnh mã `0xFF`), hoàn toàn không phát gói yêu cầu quét chủ động (`SCAN_REQ`) và không thiết lập kết nối hai chiều. Bảng 2.2 đối chiếu các đặc tính kỹ thuật giữa hai mô hình này.

**Bảng 2.2.** *So sánh BLE GATT Connection và BLE Passive Observer*

| Tiêu chí kỹ thuật | BLE GATT Connection | BLE Passive Observer (Giải pháp lựa chọn) |
|---|---|---|
| **Cơ chế giao tiếp** | Hai chiều, phải kết nối và duy trì chu kỳ kết nối định kỳ | Một chiều, chỉ thu gói quảng bá không cần ghép đôi |
| **Tiêu thụ năng lượng cảm biến** | Cao hơn do duy trì kết nối và mã hóa phiên | Rất thấp, phù hợp cảm biến chạy pin cúc áo dài ngày |
| **Khả năng mở rộng số cảm biến** | Bị giới hạn bởi số khe kết nối đồng thời của ngăn xếp BLE | Mở rộng linh hoạt theo danh sách địa chỉ MAC đăng ký |
| **Tài nguyên RAM/Flash trên Gateway** | Tốn thêm bộ nhớ quản lý bảng thuộc tính GATT và máy trạng thái | Gọn nhẹ, giải mã trực tiếp mảng byte thô khi nhận gói quảng bá |
| **Ảnh hưởng khi dùng chung Wi-Fi 2,4 GHz** | Dễ xung đột lịch truyền nếu giữ nhiều kết nối song song | Dễ điều phối theo chu kỳ quét (tỷ lệ hoạt động 30%: `30ms/100ms`) |
| **Trải nghiệm cài đặt** | Phức tạp hơn do cần ghép đôi từng nút | Chọn cảm biến từ danh sách phát hiện hoặc khai báo địa chỉ MAC trên Web Dashboard |

Trên cơ sở Bảng 2.2, đề tài lựa chọn mô hình `BLE Passive Observer` kết hợp cơ chế điều phối đồng tồn tại phần mềm giữa Wi-Fi và BLE trên băng tần 2,4 GHz. Nhằm tránh nghẽn băng thông vô tuyến và giảm áp lực cho hàng đợi sự kiện nội bộ, cửa sổ quét BLE được giới hạn ở mức 30% chu kỳ (cửa sổ thu `30ms` trong chu kỳ `100ms`), đi kèm bộ lọc trùng lặp phần mềm trong 2 giây (chỉ nạp sự kiện mới khi nhiệt độ đổi tối thiểu `0,2°C` hoặc độ ẩm tương đối `%RH` - Relative Humidity đổi tối thiểu `0,5%RH`).

Song song với thu thập không dây, bài toán lưu trữ ngoại tuyến trên vi điều khiển cũng đặt ra yêu cầu khắt khe về tính toàn vẹn dữ liệu khi mất mạng hoặc mất điện đột ngột. Nếu chỉ lưu bản tin trong RAM, toàn bộ lịch sử đo sẽ biến mất khi thiết bị khởi động lại; còn nếu ghi thẳng chuỗi JSON có độ dài biến thiên lên thẻ nhớ mà không có cơ chế kiểm tra lỗi, quá trình đọc lại để gửi bù dễ gặp hỏng định dạng. Do đó, giải pháp lưu trữ được thiết kế theo mô hình hai lớp trên thẻ nhớ MicroSD giao tiếp SPI2 (tần số `4 MHz`, kích hoạt điện trở kéo lên nội bộ trên các đường tín hiệu SPI để ổn định tín hiệu phần cứng): nhật ký đọc người dùng lưu dạng tệp CSV theo ngày, còn hàng đợi gửi bù lưu dưới dạng tệp hàng đợi vòng có giới hạn với phần tiêu đề `24 bytes` và mỗi bản ghi cố định `172 bytes` gắn mã kiểm tra dư vòng 32-bit (Cyclic Redundancy Check - `CRC32`). Dữ liệu bản ghi được ép đồng bộ xuống thẻ nhớ trước khi cập nhật phần tiêu đề trỏ tới nó; khi hàng đợi chạm sức chứa tối đa `50.000` bản ghi, bản ghi cũ nhất bị loại bỏ và được đếm lại để báo lên máy chủ. Khi thẻ nhớ bị rút nóng trong lúc vận hành, một bộ đệm vòng dự phòng trên RAM sức chứa 50 bản tin tự động tiếp nhận dữ liệu tạm thời và xả ngược vào thẻ khi hệ thống tự động gắn lại thẻ nhớ định kỳ mỗi 20 giây.

## 2.2. Tổng quan chức năng

Hệ thống được xây dựng xoay quanh sự phối hợp của ba nhóm tác nhân chính:

1. **Người dùng / Người vận hành (User / Operator)**: Tương tác với Gateway thông qua ba nút nhấn vật lý (`GPIO 0`, `GPIO 4`, `GPIO 7`) và màn hình OLED tại chỗ, qua trang cấu hình SoftAP/Web cục bộ trên mạng LAN, hoặc qua ứng dụng Web Quản trị từ xa trên Internet.
2. **Hệ thống tự động biên (Edge Automation System)**: Gồm bốn thành phần chạy thường trực trên vi điều khiển ESP32-S3: Bộ lập lịch (theo dõi đồng hồ thời gian thực để kích hoạt báo thức và tác vụ hẹn giờ), Bộ đánh giá luật (so sánh số liệu cảm biến với các quy tắc điều khiển), Bộ điều khiển Relay (kiểm tra các lớp bảo vệ an toàn trước khi xuất lệnh ra chân điều khiển tải) và Bộ giám sát tác vụ (theo dõi nhịp hoạt động của các tiến trình cốt lõi để tự phục hồi khi treo).
3. **Thiết bị ngoại vi (Peripheral Devices)**: Bao gồm các cảm biến nhiệt độ, độ ẩm không dây BLE phát gói quảng bá và 4 kênh cơ cấu chấp hành Relay (Kênh 1 đến Kênh 4, tương ứng với Quạt làm mát, Máy sưởi, Máy hút ẩm và thiết bị phụ trợ). Kênh Relay là hạng mục mở rộng ngoài Phiếu giao nhiệm vụ; trong phạm vi hiện tại, mô-đun Relay vật lý chưa được lắp và tín hiệu 4 chân điều khiển được đưa sang mạch mô phỏng để kiểm chứng.

Nhằm đảm bảo quyền sở hữu an toàn cho từng thiết bị khi đưa lên đám mây, mỗi Gateway được định danh duy nhất bằng mã nhận dạng thiết bị 15 chữ số (International Mobile Equipment Identity - `IMEI`, có chữ số kiểm tra cuối tính từ địa chỉ MAC phần cứng theo thuật toán kiểm tra tổng chữ số `Luhn` giúp phát hiện sai sót khi nhập mã định danh) kết hợp mã ghép nối ngẫu nhiên 6 ký tự (Personal Identification Number - `PIN`) hiển thị trực tiếp trên trang thứ tư (`4/4` - Cloud Pairing) của màn hình OLED để gắn kết hoặc hủy ghép nối với tài khoản quản trị trên Web App.

### 2.2.1. Biểu đồ Use Case tổng quát

Mối liên hệ tổng quát giữa các nhóm chức năng và ba tác nhân trong hệ thống được thể hiện tại Hình 2.1.

![Hình 2.1. Biểu đồ Use Case tổng quát hệ thống](hinh-ve/hinh-2-1-use-case-tong-quat.png)

**Hình 2.1.** *Biểu đồ Use Case tổng quát hệ thống*

Như minh họa tại Hình 2.1, người dùng giữ quyền khởi tạo kết nối mạng, khai báo thiết bị, thiết lập luật tự động hóa, cài đặt báo thức và can thiệp điều khiển thủ công khi cần thiết. Trong khi đó, hệ thống tự động biên và các thiết bị ngoại vi duy trì chu trình đo lường, đánh giá luật và thực thi lịch biểu liên tục ngay cả khi không có thao tác từ người dùng hoặc khi mất kết nối Internet.

### 2.2.2. Biểu đồ Use Case phân rã — Nhóm Cấu hình và Quản trị thiết bị

Nhóm chức năng cấu hình và quản trị tập trung vào việc đưa Gateway lên mạng, khôi phục cài đặt khi đổi mạng Wi-Fi và đồng bộ danh sách thiết bị cảm biến/chấp hành giữa Web App với thiết bị biên. Chi tiết phân rã nhóm chức năng này được trình bày trong Hình 2.2.

![Hình 2.2. Biểu đồ Use Case phân rã — Nhóm Cấu hình và Quản trị thiết bị](hinh-ve/hinh-2-2-use-case-cau-hinh-quan-tri.png)

**Hình 2.2.** *Biểu đồ Use Case phân rã — Nhóm Cấu hình và Quản trị thiết bị*

Ở nhóm này, `UC-01` xử lý tình huống thiết bị chưa có thông tin mạng bằng cách phát điểm truy cập `SmartClock-Setup` (mã hóa WPA2 bằng mật khẩu riêng hiển thị trên OLED) kèm hệ thống phân giải tên miền cục bộ (`DNS` điều hướng trình duyệt về trang cài đặt tại địa chỉ `192.168.4.1`), cho phép nạp tên mạng Wi-Fi (Service Set Identifier - `SSID`), mật khẩu và múi giờ từ trình duyệt điện thoại, sau đó công bố thông tin định danh `IMEI` 15 chữ số cùng mã `PIN` 6 ký tự để người dùng ghép nối thiết bị vào tài khoản Web App (và có thể hủy ghép nối khi chuyển nhượng). Khi cần chuyển đổi mạng mới hoặc đưa thiết bị về mặc định, `UC-07` cho phép nhấn giữ nút `GPIO 0` từ 5 giây trở lên để xóa cấu hình mạng, luật, lịch biểu và danh sách cảm biến cục bộ, đồng thời xoay mới mã `PIN`, gỡ ghép nối trên máy chủ và kích hoạt lại chế độ cài đặt. Trường hợp chỉ cần đổi mạng Wi-Fi mà không muốn mất cấu hình, người dùng nhấn giữ nút `GPIO 7` từ 3 giây để mở lại điểm phát cài đặt trong 10 phút. Còn `UC-02` cho phép người dùng chọn cảm biến từ danh sách thiết bị BLE do Gateway phát hiện để đăng ký, sau đó danh sách cảm biến đã đăng ký được đẩy xuống Gateway qua bản tin giữ lại trên máy chủ MQTT.

### 2.2.3. Biểu đồ Use Case phân rã — Nhóm Tự động hóa và Điều khiển biên

Nhóm tự động hóa và điều khiển biên là phần cốt lõi đảm bảo an toàn điện và phản ứng nhanh tại chỗ. Biểu đồ phân rã của nhóm chức năng này được mô tả tại Hình 2.3.

![Hình 2.3. Biểu đồ Use Case phân rã — Nhóm Tự động hóa và Điều khiển biên](hinh-ve/hinh-2-3-use-case-tu-dong-hoa.png)

**Hình 2.3.** *Biểu đồ Use Case phân rã — Nhóm Tự động hóa và Điều khiển biên*

Hình 2.3 cho thấy cả luồng điều khiển tự động từ bộ đánh giá luật (`UC-03`) lẫn luồng bật/tắt thủ công từ giao diện Web/LAN đều phải đi qua tầng kiểm tra bảo vệ của bộ điều khiển Relay. Tầng này thực thi đồng thời năm lớp bảo vệ: vùng trễ chống dao động ngưỡng (`Hysteresis`) kết hợp thời gian nghỉ giữa hai lần kích hoạt (`Cooldown`, 60 giây); thời gian bảo vệ chu kỳ ngắn cho máy nén (`Dwell`, 180 giây áp dụng riêng cho Kênh 3); khóa liên động bất đối xứng giữa Quạt và Sưởi (`Asymmetric Interlock`: từ chối bật Sưởi nếu Quạt đang chạy, nhưng cưỡng bức ngắt Sưởi ngay lập tức `0ms` và khóa 300 giây nếu có lệnh bật Quạt); quyền ưu tiên thao tác thủ công (`Manual Override`: tạm khóa luật tự động trong 30 phút sau khi người dùng bật/tắt bằng tay); và bộ định thời an toàn độc lập (`Safety Timer`: chu kỳ 1 giây tự ngắt Máy sưởi nếu mất tín hiệu cảm biến quá 60 giây hoặc vượt thời gian bật liên tục cho phép). *(Lưu ý phạm vi hiện trạng: năm lớp bảo vệ được cài đặt trong firmware, kiểm chứng bằng bộ kiểm thử trên máy tính và quan sát ở mức tín hiệu logic trên mô hình hai mạch; việc đóng cắt tải thật qua mô-đun Relay thuộc hướng phát triển ở Chương 6).*

### 2.2.4. Biểu đồ Use Case phân rã — Nhóm Lịch biểu, Báo thức và Vận hành Offline-First

Nhóm chức năng thứ ba kết hợp tính năng đồng hồ thông minh (lịch hẹn giờ, báo thức) với khả năng vận hành bền bỉ khi mất kết nối mạng và đồng bộ bù dữ liệu khi mạng phục hồi. Cấu trúc phân rã được minh họa ở Hình 2.4.

![Hình 2.4. Biểu đồ Use Case phân rã — Nhóm Lịch biểu, Báo thức và Vận hành Offline-First](hinh-ve/hinh-2-4-use-case-lich-bieu-offline.png)

**Hình 2.4.** *Biểu đồ Use Case phân rã — Nhóm Lịch biểu, Báo thức và Vận hành Offline-First*

Nhờ lưu giữ danh sách lịch biểu và luật điều khiển trên phân vùng `SPIFFS` nội bộ kết hợp vi mạch RTC DS3231 có pin dự phòng CR2032, toàn bộ thao tác kích hoạt báo thức (`UC-04`), hoãn chuông 9 phút hoặc tắt chuông tại chỗ không phụ thuộc vào kết nối Internet. Khi mất mạng (`UC-05`), Gateway chuyển hướng các bản ghi dữ liệu đo cảm biến BLE vào tệp nhị phân trên thẻ MicroSD để chờ phiên đồng bộ bù (`UC-06`) ngay khi đường truyền MQTTS kết nối lại.

### 2.2.5. Quy trình nghiệp vụ chính

Để làm rõ trình tự xử lý dữ liệu xuyên suốt các tầng kiến trúc, ba quy trình nghiệp vụ trọng tâm của hệ thống được mô hình hóa bằng lưu đồ hoạt động dưới đây.

**Quy trình 1 — Thu thập cảm biến BLE, đánh giá luật và bảo vệ Relay:** Khi có gói quảng bá BLE đi vào bộ thu trên Nhân 0, dữ liệu đi qua bộ lọc trùng, trục điều phối sự kiện nội bộ và chuỗi kiểm tra bảo vệ trước khi xuất mức điện áp ra chân điều khiển. Trình tự quyết định và các nhánh từ chối bảo vệ được thể hiện ở Hình 2.5.

![Hình 2.5. Lưu đồ quy trình thu thập BLE, đánh giá luật và bảo vệ Relay](hinh-ve/hinh-2-5-luu-do-ble-luat-relay.png)

**Hình 2.5.** *Lưu đồ quy trình thu thập BLE, đánh giá luật và bảo vệ Relay*

Như thể hiện tại Hình 2.5, mọi lệnh kích hoạt chỉ được phép xuất ra chân `GPIO 15..18` sau khi vượt qua đầy đủ các chốt chặn an toàn, đồng thời bộ định thời an toàn chu kỳ 1 giây chạy độc lập để cắt Máy sưởi khi cảm biến mất tín hiệu quá 60 giây hoặc vượt ngưỡng thời gian bật tối đa. Trong trường hợp có xung đột giữa Quạt làm mát và Máy sưởi, quyền ưu tiên giải nhiệt luôn được thực thi ngay lập tức (`0ms`) nhằm hạn chế nguy cơ quá nhiệt, đồng thời phản hồi đầy đủ mã lỗi hoặc trạng thái thực tế lên máy chủ. Trên mô hình hai mạch, các nhánh vùng trễ, khóa liên động Quạt–Sưởi và khóa máy nén `180 giây` của lưu đồ đã được quan sát đúng ở mức tín hiệu logic tại `GPIO 15..18`; hành vi đóng cắt tải thật chưa được đo do chưa lắp mô-đun Relay.

**Quy trình 2 — Lưu trữ ngoại tuyến và gửi bù Store-and-Forward:** Khi mất kết nối MQTTS hoặc mất thẻ nhớ MicroSD cục bộ, hệ thống kích hoạt cơ chế lưu trữ phân tầng nhằm bảo toàn dữ liệu đo cảm biến BLE (cấu trúc bản ghi 172 bytes có dự phòng trường phân loại để mở rộng cho sự kiện hoặc phản hồi lệnh) mà không gây nghẽn các tác vụ thời gian thực. Luồng lưu trữ ngoại tuyến và xả hàng đợi khi có mạng trở lại được mô tả trong Hình 2.6.

![Hình 2.6. Lưu đồ quy trình lưu trữ Offline và gửi bù Store-and-Forward](hinh-ve/hinh-2-6-luu-do-store-and-forward.png)

**Hình 2.6.** *Lưu đồ quy trình lưu trữ Offline và gửi bù Store-and-Forward*

Lưu đồ tại Hình 2.6 làm rõ cơ chế phân tách trách nhiệm giữa thiết bị biên và máy chủ. Trên Gateway, tiến trình gửi bù đọc lô tối đa 20 bản ghi nhưng chưa tịnh tiến con trỏ đọc; con trỏ chỉ được tịnh tiến khi nhận gói tin xác nhận đã nhận từ máy chủ MQTT ở mức QoS 1 (`PUBACK`). Việc chờ xác nhận được kiểm tra theo từng vòng lặp của tác vụ lưu trữ trên Nhân 1 thay vì chặn tại chỗ, nên độ trễ mạng không làm treo tác vụ, đồng thời bản ghi không bị mất nếu kết nối đứt trước khi máy chủ nhận được lô. Đổi lại, một lô có thể được gửi lặp khi xác nhận bị thất lạc; nguy cơ trùng lặp này được tầng máy chủ khử dựa trên bộ khóa thời gian và định danh trong PostgreSQL.

**Quy trình 3 — Đồng bộ cấu hình hai chiều Web ↔ Gateway:** Người dùng có thể thay đổi lịch biểu, luật tự động hóa, múi giờ hoặc danh sách cảm biến BLE từ ứng dụng Web từ xa lẫn từ giao diện Web cục bộ trên mạng LAN của thiết bị. Cơ chế đồng bộ hai chiều đảm bảo hai đầu luôn thống nhất trạng thái cấu hình được minh họa tại Hình 2.7.

![Hình 2.7. Lưu đồ quy trình đồng bộ cấu hình hai chiều Web ↔ Gateway](hinh-ve/hinh-2-7-dong-bo-cau-hinh-hai-chieu.png)

**Hình 2.7.** *Lưu đồ quy trình đồng bộ cấu hình hai chiều Web ↔ Gateway*

Với việc sử dụng bản tin giữ lại (`retained`) trên kênh cấu hình, mọi thay đổi thực hiện trên Web App khi thiết bị đang ngoại tuyến vẫn được Broker lưu giữ và tự động đẩy xuống ngay khi Gateway khởi động hoặc kết nối lại. Ngược lại, mọi chỉnh sửa trực tiếp tại chỗ qua giao diện LAN (có xác thực `X-API-Key`) được Gateway chủ động đồng bộ ngược lên máy chủ trong giao dịch cơ sở dữ liệu nguyên tử để đảm bảo dữ liệu trên ứng dụng Web luôn nhất quán.

## 2.3. Đặc tả chức năng

Từ các biểu đồ phân rã và lưu đồ nghiệp vụ ở Mục 2.2, bảy ca sử dụng cốt lõi (`UC-01` đến `UC-07`) được đặc tả chi tiết dưới dạng bảng hợp đồng vận hành, trong đó quy trình ghép nối thiết bị vào tài khoản đám mây (`IMEI` 15 chữ số Luhn và `PIN` 6 ký tự) được tích hợp liền mạch ngay trong ca sử dụng thiết lập ban đầu.

### 2.3.1. UC-01: Cấu hình kết nối lần đầu và ghép nối Cloud Pairing

Khi thiết bị biên mới xuất xưởng hoặc chưa lưu thông tin mạng Wi-Fi trong phân vùng NVS, hệ thống tự động kích hoạt điểm truy cập phần mềm để người vận hành thiết lập kết nối ban đầu qua trình duyệt di động, sau đó thực hiện ghép nối quyền sở hữu Gateway với tài khoản Web App bằng mã `IMEI` và `PIN`. Trình tự tương tác và các nhánh xử lý của ca sử dụng này được tổng hợp trong Bảng 2.3.

**Bảng 2.3.** *Đặc tả Use Case UC-01 — Cấu hình kết nối lần đầu và ghép nối Cloud Pairing*

| Trường thông tin | Nội dung đặc tả |
|---|---|
| **Mã & Tên Use Case** | `UC-01`: Cấu hình kết nối lần đầu và ghép nối Cloud Pairing |
| **Tác nhân** | Người dùng / Người vận hành, Hệ thống tự động biên |
| **Tiền điều kiện** | Gateway chưa có thông tin Wi-Fi hợp lệ trong phân vùng NVS (hoặc chưa gắn với tài khoản người dùng trên Web App); thiết bị đã được cấp nguồn. |
| **Luồng sự kiện chính** | 1. Khi khởi động không tìm thấy cấu hình Wi-Fi, Gateway kích hoạt chế độ song song điểm phát và trạm thu, phát mạng `SmartClock-Setup` mã hóa WPA2 tại địa chỉ `192.168.4.1`, bật máy chủ DNS cục bộ (cổng 53) điều hướng trình duyệt, hiển thị trên OLED màn hình hướng dẫn cài đặt Wi-Fi kèm mật khẩu riêng của thiết bị và tạm dừng quét BLE trong 60 giây.<br>2. Người dùng dùng điện thoại hoặc máy tính kết nối vào mạng `SmartClock-Setup` bằng mật khẩu hiển thị trên OLED; trình duyệt tự động mở trang cấu hình cục bộ (hiển thị sẵn `IMEI` và `PIN` dự phòng).<br>3. Người dùng chọn tên mạng Wi-Fi 2,4 GHz từ danh sách quét, nhập mật khẩu và xác nhận kết nối.<br>4. Gateway lưu thông tin vào NVS, kết nối vào mạng Wi-Fi gia đình, tắt máy chủ DNS cục bộ khi nhận được địa chỉ IP; điểm phát cài đặt tự tắt sau khi kết nối trạm thu ổn định liên tục 5 phút.<br>5. Hệ thống đồng bộ giờ chuẩn qua giao thức đồng bộ thời gian mạng đơn giản (Simple Network Time Protocol - `SNTP`), ghi giờ quốc tế (UTC) vào thanh ghi IC RTC DS3231 và đánh dấu giờ hệ thống là tin cậy; việc đồng bộ được lặp lại định kỳ mỗi 24 giờ, giữa hai lần đồng bộ dịch vụ SNTP được tắt.<br>6. Gateway thiết lập kết nối MQTTS TLS cổng 8883 tới EMQX Broker kèm xác thực chứng chỉ gốc, đăng ký bản tin di chúc cuối cùng (Last Will and Testament - `LWT`), đồng thời phát bản tin khai báo định danh (`IMEI` 15 chữ số chuẩn Luhn tính từ MAC và `PIN` 6 ký tự ngẫu nhiên lưu trong NVS) ở chế độ giữ lại trên máy chủ MQTT để Backend lưu nhận (thời hạn hiệu lực `PIN` là 24 giờ) và nhận bản tin cấu hình giữ lại mới nhất.<br>7. Người dùng nhấn nút `GPIO 0` hoặc `GPIO 4` chuyển màn hình OLED tới trang `4/4` (Cloud Pairing) để xem `IMEI` 15 chữ số và `PIN` 6 ký tự, nhập hai thông số này cùng tên thiết bị vào hộp thoại ghép nối trên Web App; Backend kiểm tra tính hợp lệ `Luhn`, đối soát `PIN` còn hạn và gắn quyền sở hữu Gateway cho tài khoản. |
| **Luồng thay thế / Ngoại lệ** | - Nếu sai mật khẩu Wi-Fi hoặc điểm phát không phản hồi, Gateway thực hiện kết nối lại theo cơ chế giãn cách thời gian tăng dần (`backoff`) từ `1s` đến tối đa `30s` và vẫn giữ giao diện cài đặt để người dùng nhập lại.<br>- Khi cần đổi sang mạng Wi-Fi khác sau khi điểm phát đã tắt, người dùng nhấn giữ nút `GPIO 7` từ 3 giây trở lên (hoặc dùng lệnh trên Serial CLI) để mở lại điểm phát cài đặt trong 10 phút mà không xóa luật, lịch biểu hay quyền sở hữu.<br>- Nếu nhập sai `IMEI` (không đủ 15 chữ số hoặc sai chữ số kiểm tra Luhn), nhập sai/hết hạn `PIN` (quá 24 giờ), hoặc thiết bị đã thuộc tài khoản khác, Backend từ chối ghép nối và trả mã lỗi tương ứng để Web App thông báo.<br>- Khi người dùng chọn hủy ghép nối trên trang Cài đặt Web App, Backend xóa quyền sở hữu và gửi lệnh xuống Gateway để tự động xoay mới `PIN` 6 ký tự và cập nhật lại trang OLED `4/4`. |
| **Hậu điều kiện** | Gateway trực tuyến trên mạng LAN và EMQX Broker, thuộc quyền sở hữu hợp lệ của tài khoản người dùng, đồng bộ đúng múi giờ và cấu hình mới nhất từ Backend. |

Việc tạm dừng quét BLE 60 giây trong pha cài đặt Wi-Fi giúp bộ thu phát 2,4 GHz tập trung hoàn toàn cho quá trình quét mạng xung quanh và phản hồi trang Captive Portal không bị giật lag. Sau khi nhận IP mạng cục bộ, bộ thu BLE tự động khôi phục và máy chủ DNS cục bộ được giải phóng để tiết kiệm tài nguyên RAM nội bộ. Việc luôn mã hóa điểm phát bằng mật khẩu riêng và tự tắt điểm phát khi đã kết nối ổn định giúp thu hẹp thời gian thiết bị để lộ một mạng cấu hình trong không gian người dùng.

### 2.3.2. UC-02: Thêm và quản lý thiết bị cảm biến/chấp hành

Để Gateway nhận diện đúng các nút cảm biến nhiệt ẩm không dây xung quanh và ánh xạ chuẩn xác tới 4 ngõ ra đóng cắt, người dùng khai báo thiết bị trên giao diện Web Quản trị để đồng bộ xuống thiết bị biên. Chi tiết ca sử dụng `UC-02` được trình bày trong Bảng 2.4.

**Bảng 2.4.** *Đặc tả Use Case UC-02 — Thêm và quản lý thiết bị cảm biến/chấp hành*

| Trường thông tin | Nội dung đặc tả |
|---|---|
| **Mã & Tên Use Case** | `UC-02`: Thêm và quản lý thiết bị cảm biến/chấp hành |
| **Tác nhân** | Người dùng / Người vận hành, Thiết bị ngoại vi |
| **Tiền điều kiện** | Gateway đã kết nối mạng Wi-Fi và duy trì phiên MQTTS tới EMQX Broker; người dùng đã đăng nhập Web App. |
| **Luồng sự kiện chính** | 1. Người dùng mở trang quản lý thiết bị trên Web App; mục "Cảm biến phát hiện" liệt kê các thiết bị BLE trong vùng phủ sóng mà Gateway nhận được gói quảng bá nhưng chưa được đăng ký (địa chỉ MAC, tên, cường độ tín hiệu, giá trị đo gần nhất).<br>2. Với cảm biến BLE, người dùng chọn một thiết bị trong danh sách phát hiện và bấm Thêm, hoặc tự nhập mã định danh thiết bị, tên hiển thị và địa chỉ MAC; với cơ cấu chấp hành, hệ thống ánh xạ cố định 4 kênh phần cứng (Kênh 1 đến Kênh 4) tương ứng tên gọi nghiệp vụ (quạt làm mát, máy sưởi, máy hút ẩm, thiết bị phụ trợ).<br>3. Backend kiểm tra quyền sở hữu Gateway của tài khoản và lưu bản ghi thiết bị vào cơ sở dữ liệu PostgreSQL.<br>4. Backend xuất bản bản tin MQTTS giữ lại lên kênh cấu hình của Gateway mang theo danh sách cảm biến BLE cập nhật.<br>5. Gateway tiếp nhận cấu hình, cập nhật sổ đăng ký cảm biến (đánh dấu nguồn gốc khai báo từ đám mây) và lưu bền vững xuống bộ nhớ Flash để nạp lại ngay khi khởi động, kể cả khi chưa có mạng.<br>6. Khi cảm biến phát gói quảng bá ở chuẩn `0x181A`, `BTHome V2 (0xFCD2)` hoặc dữ liệu nhà sản xuất `0xFF`, bộ thu BLE thụ động (tỷ lệ hoạt động 30%: `30ms/100ms`) giải mã gói tin; chỉ dữ liệu của cảm biến đã đăng ký (đối chiếu theo địa chỉ MAC) mới được đẩy lên trục điều phối sự kiện nội bộ, còn thiết bị chưa đăng ký chỉ được ghi vào danh sách phát hiện và báo lên máy chủ. |
| **Luồng thay thế / Ngoại lệ** | - Người dùng trong mạng LAN cũng có thể đăng ký cảm biến trực tiếp trên giao diện Web cục bộ (xác thực `X-API-Key`) hoặc qua Serial CLI; cảm biến này được đánh dấu nguồn gốc cục bộ và không bị xóa khi danh sách từ đám mây thay đổi.<br>- Mỗi Gateway quản lý tối đa 16 cảm biến; yêu cầu đăng ký cảm biến thứ 17 bị từ chối.<br>- Cảm biến chỉ đo nhiệt độ được ghi nhận là không có số liệu độ ẩm và hiển thị `--` thay vì một giá trị mặc định.<br>- Nếu người dùng gửi lệnh điều khiển thủ công một kênh Relay từ Web App, Backend phát bản tin lệnh xuống kênh điều khiển thiết bị (trả về trạng thái đã xếp hàng đợi `202`), sau đó đối chiếu với danh sách theo dõi lệnh chờ xác nhận (thời hạn 10 phút) khi nhận phản hồi thực thi từ Gateway.<br>- Nếu thao tác trực tiếp trên mạng LAN qua Local Web UI, yêu cầu phải kèm tiêu đề khóa `X-API-Key` hợp lệ mới được phép ghi cấu hình hoặc đóng cắt Relay. |
| **Hậu điều kiện** | Danh sách cảm biến và trạng thái 4 kênh Relay đồng nhất giữa PostgreSQL, bộ nhớ Flash và bộ nhớ thực thi của Gateway. |

Cách tổ chức sổ đăng ký theo địa chỉ MAC giúp loại bỏ nhiễu từ các thiết bị Bluetooth dân dụng lân cận trong gia đình mà không phát sinh thủ tục ghép đôi. Quan trọng hơn, một thiết bị lạ phát gói quảng bá giả mạo giá trị nhiệt độ không thể tác động tới luật tự động hóa, vì dữ liệu của nó chỉ dừng ở danh sách phát hiện cho tới khi người dùng chủ động đăng ký. Đồng thời, tầng ánh xạ hai chiều ở máy chủ tách biệt rành mạch kênh phần cứng cố định với tên gọi nghiệp vụ hiển thị trên giao diện người dùng.

### 2.3.3. UC-03: Tạo và thực thi luật tự động hóa biên

Luật tự động hóa biên cho phép Gateway chủ động bật hoặc tắt thiết bị điện theo biến động nhiệt độ, độ ẩm mà không phải chờ phản hồi từ máy chủ đám mây. Ca sử dụng `UC-03` được đặc tả đầy đủ tại Bảng 2.5.

**Bảng 2.5.** *Đặc tả Use Case UC-03 — Tạo và thực thi luật tự động hóa biên*

| Trường thông tin | Nội dung đặc tả |
|---|---|
| **Mã & Tên Use Case** | `UC-03`: Tạo và thực thi luật tự động hóa biên |
| **Tác nhân** | Người dùng / Người vận hành, Hệ thống tự động biên, Thiết bị ngoại vi |
| **Tiền điều kiện** | Có ít nhất một cảm biến BLE đã đăng ký và một kênh Relay khả dụng; Gateway đã đồng bộ danh sách thiết bị. |
| **Luồng sự kiện chính** | 1. Người dùng truy cập trang quản lý luật tự động hóa trên Web App hoặc Local Web UI, chọn cảm biến nguồn và đại lượng được giám sát (nhiệt độ hoặc độ ẩm), thiết lập điều kiện so sánh (lớn hơn, nhỏ hơn hoặc bằng), ngưỡng kích hoạt, độ trễ bảo vệ (mặc định `1,5°C` hoặc `2,0%RH`), thời gian nghỉ giữa hai lần kích hoạt (mặc định `60s`) và kênh Relay đích.<br>2. Khi cấu hình từ Web App, Backend lưu vào PostgreSQL rồi đẩy xuống kênh cấu hình giữ lại; nếu sửa tại mạng LAN, Gateway lưu thành hai bản sao luân phiên có mã kiểm tra `CRC` trên SPIFFS và đồng bộ ngược lên máy chủ.<br>3. Khi nhận dữ liệu mới của cảm biến đã đăng ký qua trục sự kiện (đã qua bộ lọc 2s hoặc biến thiên `|ΔT|>=0,2°C`, `|ΔH|>=0,5%RH`), bộ đánh giá luật kiểm tra xem kênh đích có đang trong cửa sổ `Ưu tiên thủ công 30 phút` hay không.<br>4. Nếu không bị khóa thủ công, bộ đánh giá luật áp dụng thuật toán vùng trễ và thời gian nghỉ `60s` rồi gửi yêu cầu tới bộ điều khiển Relay.<br>5. Bộ điều khiển Relay kiểm tra lần lượt khóa chu kỳ ngắn `180s` (riêng Kênh 3 máy nén) và khóa liên động bất đối xứng Quạt–Sưởi (cưỡng bức ngắt Sưởi `0ms` và khóa `300s` nếu bật Quạt; từ chối nếu bật Sưởi khi Quạt đang chạy).<br>6. Khi hợp lệ, Gateway xuất mức điện áp kích hoạt ra chân điều khiển tương ứng trong `GPIO 15..18` và phát bản tin xác nhận lệnh cùng thông báo hành động lên EMQX Broker. |
| **Luồng thay thế / Ngoại lệ** | - Hệ thống không tự sinh luật mặc định: khi người dùng chưa tạo luật nào, Gateway không tự phát lệnh điều khiển tải theo ngưỡng. Mỗi Gateway chấp nhận tối đa 16 luật; luật khai báo đại lượng không hợp lệ bị từ chối.<br>- Nếu một cảm biến đã đăng ký không gửi gói quảng bá quá `60 giây`, Gateway phát cảnh báo mất tín hiệu riêng cho cảm biến đó để bộ đánh giá luật xử lý các luật phụ thuộc.<br>- Nếu vi phạm khóa liên động hoặc chu kỳ bảo vệ máy nén `180s`, bộ điều khiển từ chối lệnh bật tải và gửi mã lỗi bảo vệ về bản tin xác nhận lệnh.<br>- Nếu người dùng vừa bật hoặc tắt thủ công kênh Relay đó, cửa sổ `Ưu tiên thủ công 30 phút` được kích hoạt để chặn luật tự động ghi đè ý định con người.<br>- Độc lập với luồng BLE, bộ định thời an toàn chu kỳ `1 giây` tự động ngắt Máy sưởi nếu mất dữ liệu cảm biến quá `60 giây` hoặc ngắt bất kỳ tải nào vượt thời gian bật liên tục tối đa (`4 giờ` Quạt, `30 phút` Sưởi, `60 phút` Máy nén). |
| **Hậu điều kiện** | Tải công suất được đóng cắt an toàn theo biến động môi trường; mọi bộ đếm thời gian bảo vệ dùng bộ đếm thời gian đơn điệu phần cứng (tính từ lúc khởi động vi điều khiển, độc lập với đồng hồ lịch) nên miễn nhiễm với bước nhảy giờ SNTP. |

Tất cả mốc thời gian bảo vệ (thời gian nghỉ 60s, Dwell 180s, khóa an toàn 300s, ưu tiên thủ công 30 phút, thời gian bật tối đa) đều được tính bằng phép trừ số nguyên trên bộ đếm đơn điệu phần cứng. Cách làm này đảm bảo chuỗi bảo vệ không bị sai lệch ngay cả khi người dùng thay đổi múi giờ hoặc đồng bộ lại giờ mạng.

### 2.3.4. UC-04: Tạo lịch biểu và báo thức độc lập

Chức năng lập lịch kết hợp trực tiếp khả năng giữ giờ chính xác của IC RTC DS3231 với hệ thống cảnh báo tại chỗ và điều khiển thiết bị theo khung giờ cố định. Đặc tả chi tiết cho `UC-04` được trình bày ở Bảng 2.6.

**Bảng 2.6.** *Đặc tả Use Case UC-04 — Tạo lịch biểu và báo thức độc lập*

| Trường thông tin | Nội dung đặc tả |
|---|---|
| **Mã & Tên Use Case** | `UC-04`: Tạo lịch biểu và báo thức độc lập |
| **Tác nhân** | Người dùng / Người vận hành, Hệ thống tự động biên |
| **Tiền điều kiện** | Đồng hồ RTC DS3231 trên Gateway đang duy trì giờ hợp lệ; phân vùng SPIFFS sẵn sàng lưu trữ cấu hình. |
| **Luồng sự kiện chính** | 1. Người dùng mở trang quản lý lịch biểu trên Web App hoặc Local Web UI để tạo mới mục thuộc một trong ba loại: báo thức, tự động hóa theo giờ hoặc sự kiện cá nhân.<br>2. Người dùng nhập giờ, phút, chọn chế độ lặp theo các ngày trong tuần hoặc chọn một ngày cụ thể (hai chế độ loại trừ lẫn nhau), tiêu đề và hành động kèm theo (bật còi báo hoặc đóng/ngắt Relay).<br>3. Hệ thống lưu lịch vào PostgreSQL và đồng bộ qua MQTTS (hoặc lưu thành hai bản sao luân phiên có mã kiểm tra `CRC` trên SPIFFS và đồng bộ ngược lên máy chủ).<br>4. Trang `2/4` trên màn hình OLED SSD1327 tự động cập nhật danh sách tối đa 3 lịch biểu sắp tới gần nhất (khi bình thường, người dùng nhấn `GPIO 0 < 5s` hoặc nhấn `GPIO 4` để xoay vòng đều 4 trang hiển thị `1/4 → 2/4 → 3/4 → 4/4 → 1/4`).<br>5. Bộ lập lịch trên Nhân 0 đối chiếu thời gian thực từ DS3231; khi trùng khớp phút hẹn, hệ thống phát sự kiện kích hoạt: kích hoạt còi Buzzer chủ động (Active Buzzer) tại `GPIO 5` bằng tín hiệu số tích cực mức thấp (Active-Low, tự động ngắt sau `60 giây`) và hiển thị cảnh báo trên OLED hoặc gửi lệnh tới bộ điều khiển Relay.<br>6. Người dùng nhấn nhả nhanh nút `GPIO 0` (`<2s`) để hoãn báo thức thêm 9 phút (Snooze), hoặc nhấn giữ nút `GPIO 0` (`>=2s`) hay nhấn nút `GPIO 4` để tắt chuông hoàn toàn (Dismiss). |
| **Luồng thay thế / Ngoại lệ** | - Khi thiết bị mất kết nối Internet tại thời điểm điểm giờ, bộ lập lịch vẫn thực thi đầy đủ lịch biểu và báo thức dựa trên dữ liệu đã lưu trong SPIFFS và giờ phần cứng DS3231.<br>- Nếu DS3231 mất giờ (ví dụ hết pin dự phòng) và chưa đồng bộ được giờ mạng, hệ thống không tự gán một ngày giả: giờ được đánh dấu là chưa tin cậy, OLED hiển thị `--:--` và bộ lập lịch không kích hoạt báo thức hay tác vụ hẹn giờ cho tới khi giờ được đồng bộ hoặc đặt thủ công.<br>- Nếu người dùng không bấm tắt chuông, Buzzer tự động ngắt sau `60 giây` nhằm tránh gây ồn kéo dài. |
| **Hậu điều kiện** | Lịch hẹn giờ được thực thi chính xác theo thời gian thực địa phương; sự kiện báo thức được ghi nhận khi có kết nối mạng. |

Việc tách riêng ràng buộc loại trừ giữa lịch lặp theo tuần và lịch chạy một lần ngay từ tầng giao diện và Backend giúp tránh mâu thuẫn khi bộ lập lịch nạp cấu hình vào bộ nhớ. Ngoài ra, việc lưu luân phiên hai bản sao có mã kiểm tra `CRC` trên SPIFFS đảm bảo luôn còn một bản lịch biểu hợp lệ để nạp lại nếu mất điện đột ngột lúc đang ghi bản còn lại. Tương tự, quy tắc không chạy lịch khi giờ chưa tin cậy ngăn tình huống báo thức hoặc đóng cắt tải sai thời điểm sau khi thiết bị mất giờ.

### 2.3.5. UC-05: Vận hành tự hành khi mất Internet

Khả năng duy trì đầy đủ tính năng cốt lõi trong trạng thái cô lập mạng là điểm khác biệt trọng tâm của kiến trúc Offline-First. Ca sử dụng `UC-05` mô tả hành vi tự hành của thiết bị biên tại Bảng 2.7.

**Bảng 2.7.** *Đặc tả Use Case UC-05 — Vận hành tự hành khi mất Internet*

| Trường thông tin | Nội dung đặc tả |
|---|---|
| **Mã & Tên Use Case** | `UC-05`: Vận hành tự hành khi mất Internet (Offline-First) |
| **Tác nhân** | Hệ thống tự động biên, Người dùng / Người vận hành, Thiết bị ngoại vi |
| **Tiền điều kiện** | Gateway đang hoạt động và đã có sẵn luật tự động hóa, lịch biểu trong SPIFFS; mất kết nối Wi-Fi hoặc mất đường truyền tới EMQX Broker. |
| **Luồng sự kiện chính** | 1. Tiến trình mạng trên Nhân 1 phát hiện mất Wi-Fi hoặc đứt phiên MQTTS, phát sự kiện nội bộ chuyển trạng thái kết nối và cập nhật biểu tượng trên màn hình OLED Trang `1/4`.<br>2. IC RTC DS3231 (nuôi bằng pin CR2032) tiếp tục cung cấp mốc thời gian thực liên tục cho tác vụ hiển thị và bộ lập lịch trên Nhân 0.<br>3. Bộ thu BLE, bộ đánh giá luật và bộ điều khiển Relay vẫn thu thập gói BLE, đánh giá luật và thực thi đủ 5 lớp bảo vệ tại chỗ không suy giảm tính năng.<br>4. Tiến trình ghi thẻ nhớ trên Nhân 1 chuyển hướng toàn bộ bản tin đo cảm biến BLE vào tệp CSV theo ngày và tệp hàng đợi vòng trên thẻ MicroSD FAT32 (SPI2 `4 MHz`), với phần tiêu đề `24 bytes` và mỗi bản ghi `172 bytes` gắn mã `CRC32`, ép đồng bộ ngay sau mỗi bản ghi. Nếu giờ hệ thống chưa tin cậy, bản ghi được gắn cờ và lưu mốc thời gian tính từ lúc khởi động thay cho giờ lịch.<br>5. Người dùng trong cùng mạng LAN vẫn truy cập được Local Web UI qua cổng 80 (xác thực `X-API-Key`) để xem số liệu, chuyển trang hoặc điều khiển Relay thủ công. |
| **Luồng thay thế / Ngoại lệ** | - Nếu thẻ MicroSD bị rút nóng hoặc lỗi tiếp xúc trong lúc mất mạng, hệ thống chuyển hướng dữ liệu đo vào bộ đệm vòng dự phòng trên RAM (tối đa 50 bản ghi) và thử gắn lại thẻ định kỳ mỗi `20 giây`.<br>- Nếu số bản ghi chờ trong hàng đợi chạm ngưỡng giới hạn thiết kế (`50.000` bản ghi, `~8,6 MB`), hệ thống loại bỏ bản ghi cũ nhất để nhường chỗ cho bản ghi mới và đếm số bản đã loại; con số này được báo lên máy chủ trong lô gửi bù kế tiếp. |
| **Hậu điều kiện** | Toàn bộ lịch biểu, báo thức và cơ chế bảo vệ tải công suất vẫn hoạt động bình thường; dữ liệu đo đạc được bảo toàn trên MicroSD hoặc bộ đệm RAM chờ đồng bộ bù. |

Nhờ cô lập tác vụ ghi thẻ nhớ và truyền thông mạng sang Nhân 1, độ trễ ghi/xóa khối nhớ flash trên thẻ MicroSD hay quá trình thử kết nối lại Wi-Fi hoàn toàn không làm giật nhịp hiển thị 1 khung hình/giây (`1 FPS`) của màn hình OLED hay làm chậm phản hồi đóng cắt Relay trên Nhân 0.

### 2.3.6. UC-06: Phục hồi kết nối và đồng bộ bù dữ liệu

Ngay khi hạ tầng mạng gia đình hoặc Internet khôi phục, Gateway tự động tái lập kênh MQTTS, xử lý hài hòa cấu hình hai chiều và xả dần hàng đợi ngoại tuyến lên máy chủ. Trình tự của `UC-06` được đặc tả chi tiết trong Bảng 2.8.

**Bảng 2.8.** *Đặc tả Use Case UC-06 — Phục hồi kết nối và đồng bộ bù dữ liệu*

| Trường thông tin | Nội dung đặc tả |
|---|---|
| **Mã & Tên Use Case** | `UC-06`: Phục hồi kết nối và đồng bộ bù dữ liệu (Backfill) |
| **Tác nhân** | Hệ thống tự động biên, Thiết bị ngoại vi |
| **Tiền điều kiện** | Gateway vừa khôi phục kết nối Wi-Fi và thiết lập lại phiên MQTTS TLS 8883; trong hàng đợi nhị phân trên thẻ nhớ còn các bản ghi chưa đồng bộ. |
| **Luồng sự kiện chính** | 1. Kết nối Wi-Fi tự động khôi phục theo chu kỳ giãn cách `1s..30s`, Gateway đồng bộ lại giờ SNTP vào DS3231 và tái kết nối EMQX Broker.<br>2. Xử lý đồng bộ cấu hình hai chiều: nếu có thay đổi cục bộ trong lúc mất mạng, Gateway xóa bản tin cấu hình giữ lại cũ trên Broker và đẩy bản cấu hình mới nhất từ thiết bị lên máy chủ; ngược lại, Gateway nhận bản tin giữ lại mới từ Web App.<br>3. Khi kết nối MQTTS được thiết lập lại và trong các chu kỳ kiểm tra kế tiếp, tiến trình gửi bù đọc một lô tối đa `20 bản ghi` hợp lệ tính từ vị trí con trỏ đọc hiện tại, nhưng chưa tịnh tiến con trỏ.<br>4. Gateway đóng gói cả lô thành một bản tin (kèm số bản ghi đã bị loại do hàng đợi đầy, nếu có) và gửi lên kênh gửi bù theo lô ở mức `QoS 1`; các lô liên tiếp cách nhau tối thiểu `100 ms`.<br>5. Chỉ khi nhận được xác nhận `PUBACK` của đúng bản tin đó, Gateway mới tịnh tiến con trỏ đọc qua toàn bộ lô và cập nhật phần tiêu đề tệp hàng đợi; khi hàng đợi trống, tệp được thu gọn về kích thước ban đầu.<br>6. Backend tiếp nhận tuần tự các bản tin, kiểm tra khử trùng theo bộ khóa thiết bị, đơn vị đo và mốc thời gian gốc lúc đo để chèn các bản ghi còn thiếu vào PostgreSQL. |
| **Luồng thay thế / Ngoại lệ** | - Nếu không nhận được `PUBACK` trong `30 giây` hoặc rớt mạng trở lại, Gateway giữ nguyên vị trí con trỏ đọc và gửi lại chính lô đó ở chu kỳ sau.<br>- Nếu một lô bị gửi lặp do xác nhận bị thất lạc, lớp khử trùng ở Backend loại bỏ bản ghi trùng mà không làm sai lệch biểu đồ dữ liệu. |
| **Hậu điều kiện** | Số bản ghi tồn đọng trong hàng đợi nhị phân trở về `0`; cơ sở dữ liệu PostgreSQL cập nhật đầy đủ chuỗi lịch sử đo kèm đúng dấu thời gian gốc lúc phát sinh. |

Thiết kế tách đôi giữa nguyên tắc "chỉ tịnh tiến con trỏ sau khi được xác nhận" trên thiết bị biên và bước khử trùng tại PostgreSQL chấp nhận khả năng gửi lặp để đổi lấy cam kết không mất bản ghi trên đường truyền, trong khi vẫn giữ tính nhất quán dữ liệu đầu–cuối. Thời gian xả hàng đợi trên mô hình kiểm thử hai mạch với cơ chế này sẽ được đo và trình bày ở Chương 4 (`[CẦN SỐ LIỆU THỰC TẾ]`).

### 2.3.7. UC-07: Khôi phục cài đặt gốc, Wi-Fi và xoay mới mã PIN bằng nút cứng

Trong trường hợp người dùng chuyển địa điểm lắp đặt, đổi mật khẩu bộ định tuyến hoặc cần đưa thiết bị biên về trạng thái mặc định ban đầu mà không thể truy cập giao diện Web, nút nhấn vật lý trên mạch cho phép thực hiện khôi phục cài đặt gốc (Factory Reset) một cách nhanh chóng. Ca sử dụng `UC-07` được mô tả tại Bảng 2.9.

**Bảng 2.9.** *Đặc tả Use Case UC-07 — Khôi phục cài đặt gốc, Wi-Fi và xoay mới mã PIN bằng nút cứng*

| Trường thông tin | Nội dung đặc tả |
|---|---|
| **Mã & Tên Use Case** | `UC-07`: Khôi phục cài đặt gốc, Wi-Fi và xoay mới mã PIN bằng nút cứng |
| **Tác nhân** | Người dùng / Người vận hành, Hệ thống tự động biên |
| **Tiền điều kiện** | Gateway đang cấp nguồn ở trạng thái bình thường (không có báo thức đang kêu) và đang lưu cấu hình Wi-Fi, luật hoặc lịch biểu cục bộ. |
| **Luồng sự kiện chính** | 1. Người dùng nhấn và giữ nút cứng `BOOT` (`GPIO 0`, tích hợp mạch lọc dội RC) liên tục từ `5 giây` trở lên.<br>2. Tác vụ giám sát nút nhấn nhận diện sự kiện giữ dài hạn, phát còi bíp xác nhận `400ms` rồi thực hiện khôi phục: xóa luật tự động hóa, lịch biểu và danh sách cảm biến đã đăng ký, xóa thông tin xác thực Wi-Fi và mật khẩu điểm phát do người dùng đặt, xóa hàng đợi gửi bù trên thẻ nhớ, sinh lại mã `PIN` 6 ký tự và khóa `X-API-Key` mới; mã `IMEI` 15 chữ số, múi giờ và địa chỉ máy chủ MQTT được giữ nguyên.<br>3. Thiết bị khởi động lại, kích hoạt chế độ phát mạng cài đặt `SmartClock-Setup` (`192.168.4.1`) kèm máy chủ DNS Captive Portal và tạm dừng quét BLE `60 giây`; màn hình OLED chuyển sang trang hướng dẫn cài đặt Wi-Fi để người dùng thực hiện lại `UC-01`.<br>4. Ở lần kết nối máy chủ MQTT đầu tiên sau khôi phục, Gateway thông báo sự kiện khôi phục cài đặt gốc lên máy chủ, xóa và bỏ qua các bản tin cấu hình giữ lại cũ; Backend gỡ quyền sở hữu Gateway khỏi tài khoản và xóa luật, lịch biểu, thiết bị tương ứng trong cơ sở dữ liệu. |
| **Luồng thay thế / Ngoại lệ** | - Ngoài nút cứng, khôi phục cài đặt gốc có thể được kích hoạt qua Serial CLI hoặc qua giao diện Web cục bộ; cả hai đường đều bắt buộc người dùng xác nhận tường minh để tránh xóa nhầm.<br>- Nếu Gateway chưa có mạng tại thời điểm khôi phục, thông báo lên máy chủ được ghi nhớ và gửi ở lần kết nối kế tiếp.<br>- Nếu người dùng thả nút `GPIO 0` trước ngưỡng `5 giây` ở trạng thái bình thường, hệ thống chỉ chuyển trang màn hình OLED (`1/4→2/4→3/4→4/4→1/4`), không xóa cấu hình.<br>- Nếu đang có báo thức kêu, nhấn giữ `GPIO 0 >= 2s` chỉ tắt chuông báo thức (Dismiss) mà không kích hoạt khôi phục cài đặt gốc. |
| **Hậu điều kiện** | Thông tin Wi-Fi, luật, lịch biểu và danh sách cảm biến được xóa về trạng thái mặc định ban đầu; mã `PIN` 6 ký tự và khóa `X-API-Key` được xoay mới để chống truy cập trái phép bằng mã cũ; Gateway không còn thuộc tài khoản nào và người dùng phải ghép nối lại theo `UC-01`. Các tệp dữ liệu đo lịch sử CSV trên thẻ nhớ MicroSD và mã `IMEI` phần cứng vẫn được giữ nguyên. |

Phân tách máy trạng thái trên nút `GPIO 0` theo ngữ cảnh báo thức (`<2s` hoãn chuông, `>=2s` tắt chuông) và ngữ cảnh bình thường (`<5s` xoay vòng 4 trang OLED `1/4..4/4`, `>=5s` khôi phục cài đặt gốc kèm còi bíp `400ms` và xoay mới mã `PIN`) giúp tối giản số lượng nút bấm vật lý trên vỏ hộp thiết bị mà vẫn ngăn chặn thao tác xóa nhầm cấu hình khi đang tắt báo thức.

## 2.4. Yêu cầu phi chức năng

Bên cạnh các ca sử dụng chức năng, hệ thống phải đáp ứng đồng bộ các ràng buộc phi chức năng về hiệu năng thời gian thực, giới hạn tài nguyên vi điều khiển, độ tin cậy vận hành 24/7 và bảo mật nhiều lớp.

### 2.4.1. Yêu cầu về hiệu năng và tài nguyên

Vì ESP32-S3 phải gánh đồng thời ngăn xếp mạng Wi-Fi/MQTTS TLS, bộ thu BLE, bộ đệm khung hình OLED `8 KB` và máy chủ HTTP cục bộ trên nền bộ nhớ RAM tĩnh tích hợp sẵn trong chip (`SRAM nội bộ`, dung lượng `512 KB`, cấu hình phần mềm nhúng không kích hoạt bộ nhớ RAM mở rộng ngoại vi `PSRAM`), mọi chỉ tiêu về độ trễ và dung lượng bộ nhớ cần được kiểm soát chặt chẽ ngay từ giai đoạn phân tích. Bảng 2.10 tổng hợp hệ thống chỉ tiêu phi chức năng của toàn hệ thống.

**Bảng 2.10.** *Tổng hợp yêu cầu phi chức năng của hệ thống*

| Nhóm yêu cầu | Chỉ tiêu kỹ thuật | Ngưỡng mục tiêu / Thiết kế | Trạng thái / Ghi chú tham chiếu |
|---|---|---|---|
| **Hiệu năng** | Thời gian khởi động đến khi đủ 7 tác vụ hoạt động | `< 5s` (Đặc tả thiết kế) / `< 0,25s` (Phiếu giao nhiệm vụ) | Đo thực tế `2,23s` (đạt ngưỡng của đặc tả thiết kế, chưa đạt mốc `0,25s` của Phiếu giao nhiệm vụ; màn hình OLED đã sáng sau `0,67s`) |
| **Hiệu năng** | Độ trễ đánh giá luật tới phát lệnh | `< 50ms` (Đặc tả thiết kế) / `< 0,5s` (báo cáo) | Đo trên mô hình hai mạch `0,09–0,15s` giữa bản tin đo và bản tin lệnh (đạt ngưỡng `< 0,5s`, chưa đạt `< 50ms`; phép đo gồm cả độ trễ xuất bản MQTT và chưa gồm thời gian đóng tiếp điểm Relay) |
| **Hiệu năng** | Độ chính xác bộ lập lịch | `± 5 giây` so với RTC | Bộ lập lịch kiểm tra định kỳ theo RTC DS3231 |
| **Hiệu năng** | Tần số làm tươi màn hình OLED | `1 FPS` (trang đồng hồ) | Căn chỉnh thời điểm làm tươi khớp biên từng giây thực (`1,000s ± 0,003s`) |
| **Hiệu năng** | Thời gian đồng bộ dữ liệu lên Cloud | `< 5 giây` (mạng ổn định) | Đo thực tế BLE → EMQX đạt `1,5–3,5s` |
| **Tài nguyên** | Bộ nhớ RAM nội bộ khả dụng | Ước tính `~115–155 KB` / `512 KB` SRAM | Không bật PSRAM; còn trống khoảng `~70,7 KB` khi vận hành (`[CẦN SỐ LIỆU THỰC TẾ]` cho phiên bản cuối) |
| **Tài nguyên** | Dung lượng Flash ứng dụng | Phân vùng ứng dụng `2 MB` / `16 MB` Flash | Tệp nhị phân hiện tại `~1,48 MiB` (còn dư `~26%`) |
| **Độ tin cậy** | Giám sát treo tác vụ 2 tầng | Watchdog phần cứng `10s` / Giám sát phần mềm `15s` | Giám sát 7 tiến trình cốt lõi, lưu thông tin lỗi vào RAM RTC và thẻ nhớ; vào chế độ an toàn sau 3 lần khởi động lại liên tiếp |
| **Độ tin cậy** | Lưu trữ ngoại tuyến MicroSD | `50.000` bản ghi `172B` (`~8,6 MB`) | Đầy thì loại bản ghi cũ nhất; kèm bộ đệm vòng RAM `50` phần tử khi rút nóng thẻ |
| **Bảo mật** | Kênh truyền Cloud, LAN & Web API | MQTTS TLS 8883, `X-API-Key`, JWT + `scrypt` | Đã kiểm chứng TLS, khóa LAN, giới hạn ghép nối `10 req/15p` và đăng nhập `20 req/15p` |

Từ Bảng 2.10 có thể thấy giới hạn tài nguyên SRAM nội bộ là nút thắt lớn nhất ở tầng thiết bị biên, đòi hỏi việc thiết kế ở Chương 4 phải tối ưu kích thước ngăn xếp các tiến trình và bộ đệm TLS để duy trì khoảng dự phòng bộ nhớ an toàn khi chạy đa nhiệm. Các giá trị đo thực tế về thời gian khởi động, độ trễ và thời gian đồng bộ trong bảng được ghi nhận trên các phiên bản firmware trước phiên bản cuối, và sẽ được đo lại tại Chương 4.

### 2.4.2. Yêu cầu về độ tin cậy và an toàn phần cứng

Do thiết bị vận hành liên tục 24/7 trong không gian sinh hoạt và điều khiển trực tiếp các tải điện công suất lớn, hệ thống đặt ra bốn yêu cầu bắt buộc về độ tin cậy:

1. **Giám sát sức khỏe tiến trình hai tầng và tự phục hồi**: Hệ thống kết hợp hai tầng bảo vệ độc lập với hai ngưỡng thời gian khác nhau để bao phủ mọi dạng treo vi điều khiển:
   - *Tầng 1 (Bộ định thời giám sát phần cứng Hardware Task Watchdog Timer - TWDT, ngưỡng 10 giây)*: cơ chế phần cứng tích hợp của vi điều khiển nhằm phát hiện tình huống một nhân xử lý bị chiếm dụng hoàn toàn bởi vòng lặp vô hạn làm hệ điều hành không thể chuyển ngữ cảnh cho tác vụ rỗi.
   - *Tầng 2 (Tác vụ giám sát sức khỏe phần mềm ở mức ưu tiên cao nhất, ngưỡng 15 giây)*: khắc phục điểm mù của TWDT phần cứng khi một tiến trình nghiệp vụ bị kẹt chờ khóa tài nguyên (deadlock) hoặc treo giao tiếp I/O nhưng vẫn nhường CPU cho tác vụ rỗi. Tác vụ giám sát phần mềm định kỳ mỗi giây kiểm tra tín hiệu điểm danh của toàn bộ 7 tiến trình cốt lõi; nếu một tiến trình ngừng điểm danh quá 15 giây, hệ thống ghi lại thông tin chẩn đoán sự cố (tên tiến trình treo, dung lượng bộ nhớ trống và thời gian hoạt động) vào vùng nhớ tĩnh của khối thời gian thực không bị xóa qua chu kỳ khởi động lại, sau đó chủ động khởi động lại vi điều khiển để khôi phục vận hành.
   - Khi thiết bị khởi động lại, firmware đặt mức điện áp thấp sớm và bật điện trở kéo xuống tích hợp trong chip trên 4 chân điều khiển Relay để các kênh luôn rơi về trạng thái ngắt an toàn (*fail-safe OFF*); việc bổ sung điện trở kéo xuống gắn ngoài và kiểm tra trạng thái tiếp điểm khi khởi động lại sẽ được thực hiện cùng lúc lắp mô-đun Relay.
   - *Chống khởi động lặp*: hệ thống ghi nguyên nhân của mỗi lần khởi động lại vào thẻ nhớ và đếm số lần khởi động lại liên tiếp trong vùng nhớ không bị xóa khi khởi động; nếu thiết bị khởi động lại từ 3 lần liên tiếp mà chưa chạy ổn định được 120 giây, hệ thống vào chế độ an toàn, không nạp luật và lịch biểu để cô lập cấu hình có thể là nguyên nhân gây lỗi. *(Cơ chế chốt giữ nguyên mức điện áp chân điều khiển xuyên qua kỳ khởi động lại được chủ động không sử dụng, nhằm đảm bảo mọi kênh Relay luôn trở về trạng thái ngắt sau khi khởi động.)*
2. **Giữ giờ độc lập nguồn điện**: Vi mạch RTC DS3231 tích hợp bộ dao động tinh thể bù nhiệt độ (Temperature-Compensated Crystal Oscillator - `TCXO`) đạt sai số thiết kế `±2 phút/tháng` và được nuôi bằng pin cúc áo CR2032, đảm bảo thiết bị không bị trôi về mốc năm 1970 khi mất điện lưới. DS3231 lưu giờ quốc tế (UTC), múi giờ chỉ được áp dụng khi hiển thị, nên việc đổi múi giờ không làm sai giờ lưu trong chip. Giờ hệ thống chỉ được coi là tin cậy sau khi đọc được giờ hợp lệ từ DS3231, đồng bộ qua mạng hoặc được đặt thủ công; giờ được đồng bộ lại qua mạng định kỳ mỗi 24 giờ với hai máy chủ thời gian dự phòng cho nhau.
3. **Toàn vẹn dữ liệu ngoại tuyến**: Mọi bản ghi nhị phân `172 bytes` trong tệp hàng đợi trên thẻ nhớ đều gắn mã kiểm tra `CRC32` và được ép đồng bộ ngay sau khi ghi; cấu trúc kích thước bản ghi được kiểm tra cố định ngay từ khâu biên dịch để đồng nhất tuyệt đối giữa firmware ESP32-S3 và bộ kiểm thử trên máy tính.
4. **An toàn điện đa tầng cho cơ cấu chấp hành**: Mô-đun Relay được lựa chọn theo thiết kế có cách ly quang (Optocoupler) để tách mạch điều khiển `3,3V` khỏi mạch công suất, còn 4 chân `GPIO 15..18` được giữ ở mức thấp kèm điện trở kéo xuống tích hợp để chống đóng nhầm tải lúc cấp nguồn; phần mềm thực thi đầy đủ 5 lớp bảo vệ gồm vùng trễ, thời gian nghỉ `60s`, khóa máy nén `180s`, khóa liên động bất đối xứng Quạt–Sưởi (`0ms` + khóa `300s`) và bộ định thời an toàn tự ngắt Máy sưởi khi mất tín hiệu BLE quá `60 giây` (mức bằng chứng hiện tại: kiểm thử trên máy tính và tín hiệu logic trên mô hình hai mạch; phép đo đóng cắt tải `220 VAC` được gắn thẻ `[CẦN SỐ LIỆU THỰC TẾ]` và thuộc hướng phát triển).

### 2.4.3. Yêu cầu về bảo mật đa tầng

Kiến trúc bảo mật của hệ thống được thiết kế đồng bộ qua ba lớp để bảo vệ dữ liệu đo đạc, ngăn chặn thao tác đóng cắt trái phép qua mạng LAN lẫn Internet:

- **Lớp truyền thông Cloud**: Toàn bộ lưu lượng MQTT giữa Gateway và EMQX Cloud bắt buộc mã hóa qua giao thức MQTTS TLS 1.2/1.3 trên cổng `8883`, xác thực chứng chỉ gốc kèm cặp tài khoản định danh riêng biệt, tuyệt đối không sử dụng kết nối không mã hóa cổng `1883` trên môi trường Internet.
- **Lớp API cục bộ trên mạng LAN**: Các điểm truy cập nhạy cảm trên máy chủ HTTP nhúng của ESP32-S3 (như điều khiển Relay, chỉnh sửa luật hoặc lịch biểu, cấu hình Wi-Fi hoặc cập nhật phần mềm từ xa) yêu cầu tiêu đề khóa `X-API-Key` đối soát với khóa lưu trong NVS thông qua phép so sánh chuỗi thời gian hằng số nhằm chống tấn công dò thời gian (Timing Attack). Mã `PIN` ghép nối chỉ được trả về cho thiết bị kết nối qua điểm phát cài đặt hoặc có khóa hợp lệ; bản thân điểm phát cài đặt luôn mã hóa WPA2 bằng mật khẩu riêng của từng thiết bị và tự tắt sau khi Gateway kết nối mạng ổn định 5 phút.
- **Lớp Backend và Web App**: Mật khẩu người dùng được băm bằng thuật toán `scrypt` (kèm 16-byte chuỗi muối ngẫu nhiên) và kiểm chứng bằng phép so sánh thời gian hằng số; phiên đăng nhập xác thực bằng mã thông báo `JWT` (hỗ trợ cả tiêu đề xác thực tiêu chuẩn và cookie bảo mật chỉ cho phép máy chủ đọc). Cơ chế bắt buộc đăng nhập được bật mặc định và không thể tắt trên môi trường vận hành thật. Các tuyến đăng nhập và đăng ký áp dụng giới hạn tần suất tối đa `20 yêu cầu / 15 phút / IP`; riêng thao tác ghép nối thiết bị (`IMEI` 15 chữ số Luhn và `PIN` 6 ký tự có hiệu lực 24 giờ, đối soát theo thời gian hằng số không phân biệt hoa thường) giới hạn tối đa `10 yêu cầu / 15 phút / IP` để chống dò mã `PIN`. Mọi truy vấn tài nguyên và thao tác hủy ghép nối đều kiểm tra quyền sở hữu tài khoản nhằm chống lỗ hổng vượt quyền truy cập tài nguyên mức đối tượng (Broken Object Level Authorization / Insecure Direct Object Reference - `BOLA/IDOR`); yêu cầu tới Gateway không thuộc tài khoản được trả về như thể Gateway không tồn tại, để không tiết lộ thông tin thiết bị của người khác. Thông tin mã ghép nối được ẩn khỏi các phản hồi truy vấn thông thường.

Trong phạm vi đồ án hiện tại, tính năng mã hóa phân vùng NVS bằng phần cứng chưa được kích hoạt vì yêu cầu đốt cầu chì điện tử `eFuse` không thể đảo ngược trên vi điều khiển duy nhất đang dùng thử nghiệm, tiềm ẩn rủi ro khóa cứng thiết bị khi nạp lặp trong quá trình phát triển. Ngoài ra, bản tin khai báo định danh mà Gateway gửi lên máy chủ MQTT hiện vẫn chứa mã `PIN` ở dạng rõ thay vì giá trị băm; hạn chế này được ghi nhận và đề xuất khắc phục ở Chương 6.

Từ kết quả khảo sát hiện trạng, 7 ca sử dụng chuẩn và hệ thống yêu cầu phi chức năng đã xác lập ở Chương 2, Chương 3 sẽ trình bày chi tiết cơ sở lựa chọn công nghệ và thông số các linh kiện phần cứng, phần mềm cho từng khối kiến trúc của hệ thống.
