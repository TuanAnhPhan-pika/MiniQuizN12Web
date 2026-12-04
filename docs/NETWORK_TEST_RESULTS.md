# Kiểm tra và khắc phục lỗi mạng ngày 04/12/2026

## Cập nhật sau khi khắc phục

Kết quả cuối: bộ cũ **480/480 Pass**, bộ mở rộng mới nhất **74/74 Pass** (gồm **23/23 case mạng** và test reconnect E2E-F03), không có Fail. Kiểm tra cú pháp qua. Đã chạy `test:all` thành công với 553 case trước khi bổ sung H16; sau bổ sung H16 chạy lại `test:full` 74 case và test riêng frontend host 23 case đều qua. Tổng số test hiện tại của bộ chung là **554**. Coverage chưa chạy lại.

- Bộ mạng hiện có **23 case** (7 thí sinh, 16 host), chạy bằng `npm run test:network`, đồng thời nằm trong `test:full` và `test:all`.
- Thí sinh: cảnh báo khi gửi lỗi/503 hoặc chưa có xác nhận quá 8 giây. Theo yêu cầu chủ dự án, giữ khóa đáp án, không tự nộp lại hay nới hạn. S03/S04 đổi kỳ vọng từ đề xuất retry ban đầu sang kiểm tra cảnh báo và không tự nộp lại.
- Host: tách hiển thị khỏi lệnh chuyển câu, chỉ đồng bộ giao diện sau xác nhận server; khóa nút khi đang chờ. Thử lại đọc trạng thái trước để không mở lại câu đã chuyển hoặc lưu kết quả trùng.
- Reload phục hồi câu/giai đoạn và deadline server, không gửi advance hoặc reset thời gian. Phản hồi cũ không ghi đè giao diện mới.
- Browser báo online sẽ đối chiếu server, không tự gửi lại lệnh chưa được nhận. Khi chỉ gặp HTTP 503, host dùng nút Thử lại.
- Chỉ đánh dấu hoàn thành khi server báo `isArchived`; DB lỗi giữ thông báo chưa lưu để thử lại.
- Không tăng tần suất polling. Thêm đọc phòng khi thao tác, khởi tạo hoặc phục hồi kết nối.

Các case bổ sung:

| ID | Kiểm chứng |
|---|---|
| NET-H08 | Server đã chuyển nhưng mất phản hồi: thử lại không mở lại câu/reset thời gian |
| NET-H09 | Reload bảng xếp hạng giữ giai đoạn, không gửi advance |
| NET-H10 | Bấm chuyển ba lần đồng thời chỉ phát một lệnh |
| NET-H11 | Server lưu nhưng mất phản hồi: thử lại không lưu trùng |
| NET-H12 | DB lưu lỗi: chưa báo hoàn thành, thử lại lưu thành công |
| NET-H13 | Thống kê câu cũ về trễ không đóng câu mới |
| NET-H14 | Reload giữ deadline, không cộng thêm thời gian |
| NET-H15 | Online sau lệnh chưa gửi: đối chiếu rồi chờ host bấm Thử lại |
| NET-H16 | Tải phòng lần đầu lỗi 503: thử lại tải đúng câu/đề từ server, không quay về câu 1 |

Giới hạn: chưa chuyển điều khiển tiến trình sang server; host đóng hẳn tab vẫn có thể làm buổi thi ngừng chuyển câu. Chưa kiểm tra nhiều instance Cloud Run/restart/PostgreSQL production.

## Kết quả kiểm tra ban đầu trước khi sửa (lịch sử)

Lệnh chạy: `npm run test:network`.

Playwright chạy trình duyệt thật, SQLite in-memory riêng cho từng case. Lỗi mạng được mô phỏng bằng offline trên browser context, chặn request, HTTP 503 và giữ phản hồi để đảo thứ tự nhận. Không tác động DB thật, web deploy hay quota Cloud Run. Đây là kiểm thử chức năng khi mạng lỗi, không phải benchmark băng thông hoặc tải production.

Kết quả chạy: **14 case, 8 Pass / 6 Fail**, không bỏ qua case nào. Các case Fail giữ assertion theo hành vi mong đợi; không sửa test để che lỗi.

| ID | Phía | Tình huống | Kết quả |
|---|---|---|---|
| NET-S01 | Thí sinh | Hai lần polling trạng thái trả 503 rồi có mạng lại | Pass: bắt được câu hiện tại |
| NET-S02 | Thí sinh | Mất mạng trong lúc host chuyển câu, sau đó có mạng | Pass: tự sang câu đang chạy, không cần reload |
| NET-S03 | Thí sinh | Bấm đáp án khi offline rồi kết nối lại trong hạn câu | **Fail**: server chưa nhận nhưng nút vẫn khóa, không có đường thử lại |
| NET-S04 | Thí sinh | API nộp đáp án trả HTTP 503 | **Fail**: nút bị khóa dù bài chưa được nhận |
| NET-S05 | Thí sinh | Server nhận đáp án, phản hồi bị mất; reload và gửi lại | Pass về toàn vẹn điểm: chỉ chấm một lần. Chưa chứng minh UX xác nhận đã nộp là đầy đủ |
| NET-S06 | Thí sinh | Phản hồi nộp câu cũ về sau khi host mở câu mới | Pass: không thay thông báo/trạng thái nhập của câu mới |
| NET-S07 | Thí sinh | Hết giờ khi offline, sau đó host chuyển câu và mạng phục hồi | Pass: khóa đúng câu hết giờ, rồi mở được câu tiếp |
| NET-H01 | Host | Bấm bắt đầu khi offline | Pass: hiện lỗi, không countdown giả, có thể thử lại |
| NET-H02 | Host | Server nhận lệnh bắt đầu, phản hồi trực tiếp bị giữ | Pass: không tự chạy countdown ngay trước khi nhận xác nhận. Không đánh giá đầy đủ độ lệch đồng hồ khi giữ phản hồi lâu |
| NET-H03 | Host | Mất mạng khi chuyển câu | **Fail**: giao diện host sang câu tiếp dù server vẫn ở câu trước |
| NET-H04 | Host | API chuyển câu trả HTTP 503 | **Fail**: không kiểm tra HTTP/success, giao diện vẫn chuyển câu |
| NET-H05 | Host | Reload/vào lại khi đang ở câu 2 | **Fail**: initMonitor gọi loadQuestion(0), có thể gửi lệnh đưa cả phòng về câu 1 |
| NET-H06 | Host | Lệnh kết thúc/lưu phòng thất bại vì offline | **Fail**: vẫn hiện thống kê kết thúc và đánh dấu hoàn thành ở client dù server chưa kết thúc |
| NET-H07 | Host | Hai lần tải thống kê trực tiếp trả 503 rồi phục hồi | Pass: polling tiếp theo cập nhật lại số người/tỉ lệ |

## Vị trí code liên quan

- Thí sinh: `public/js/room.js`, `selectAnswer`, `submitMultiAnswer`, `postAnswerToServer`. Nút khóa trước request, catch bỏ qua lỗi và phản hồi 503 không có nhánh khôi phục.
- Host chuyển câu: `public/js/host-monitor.js`, `handleHostNextNow`, `loadQuestion`. Request lỗi vẫn chạy tiếp; loadQuestion còn tự gửi thêm lệnh advance.
- Host reload: `public/js/host-monitor.js`, `initMonitor`, luôn gọi `loadQuestion(0)` thay vì phục hồi câu/giai đoạn/thời gian server.
- Host kết thúc: `public/js/host-monitor.js`, `handleHostNextNow`, `showFinalStatistics`. Không đợi xác nhận kết thúc thành công trước khi đánh dấu hoàn thành.

## Trạng thái xử lý tại lần kiểm tra ban đầu (đã được thay thế bởi cập nhật phía trên)

- Lỗi phản hồi bảng kết quả cũ che câu mới đã được sửa riêng trong thay đổi local hiện tại; test `E2E-F03` đỏ trước bản sửa, xanh sau bản sửa.
- Sáu case mạng thất bại ở trên **chưa sửa** trong đợt kiểm tra này. Hai cặp S03/S04 và H03/H04 là những biểu hiện khác nhau của cùng nhóm xử lý lỗi.
- File test mạng được đưa vào `test:full` và `test:all`, nên hai lệnh đó sẽ báo lỗi tương ứng cho đến khi các vấn đề này được sửa. `npm test` vẫn là bộ cũ.
