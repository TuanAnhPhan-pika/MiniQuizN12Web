# Bộ 20 E2E nghiệp vụ ngày 04/12/2026

## Bản sửa sau khi phát hiện ba case đỏ

Kiểm chứng cuối bằng `npm run test:all`: **574/574 Pass, 0 Fail, 0 Skip** (480 bộ cũ + 94 bộ mở rộng). Trong đó **48/48 Playwright E2E Pass**, gồm đủ **20/20 case nghiệp vụ** và **23/23 case mạng**. Kiểm tra cú pháp và bộ browser riêng đều qua. Chưa đo lại coverage hoặc kiểm thử trên production.

- Đổi riêng mật khẩu: server bỏ qua `newDisplayName: ''` để giữ tên hiện tại; vẫn từ chối tên mới sai kiểu hoặc chỉ gồm khoảng trắng.
- Soạn đề: thêm nút ↑/↓ cạnh từng câu, khóa nút ở hai biên. Di chuyển câu đang sửa giữ nội dung form chưa lưu và cập nhật đúng chỉ số câu; thứ tự mới được lưu và khôi phục sau reload.
- Phòng chờ host: thêm nút “Loại thí sinh” trên thẻ thành viên, xác nhận trước khi gửi API kick. Khi gửi lỗi giữ thành viên và cho thử lại; chỉ cập nhật danh sách sau thành công. Thí sinh đã tham gia bị loại sẽ nhận thông báo và rời phòng ở lượt polling tiếp theo.
- Bộ 20 E2E đã chạy lại: **20/20 Pass**; ba case BIZ-03/BIZ-15/BIZ-19 vẫn kiểm tra đầy đủ, không bỏ qua. BIZ-03 kiểm tra thêm việc giữ nội dung đang sửa và lưu thứ tự; BIZ-15 kiểm tra thêm 503 rồi thử lại.
- Test API cũ đã đổi đầu vào “tên không hợp lệ” từ chuỗi trống (nay là trường tùy chọn) sang tên chỉ gồm khoảng trắng; giữ kỳ vọng HTTP 400. Case đổi mật khẩu thành công kiểm tra tên mới để trống.

## Hồ sơ phát hiện ban đầu (trước bản sửa)

Lệnh: `npm run test:e2e:business`. Bộ này cũng nằm trong `npm run test:full` và `npm run test:all`.

Kết quả xác nhận cuối bằng `npm run test:all`: **574 test = 571 Pass / 3 Fail**, không skip/cancel. Bộ cũ 480/480 Pass; bộ mở rộng 94 case có 91 Pass / 3 Fail. Riêng 20 E2E mới: **17 Pass / 3 Fail** (`BIZ-03`, `BIZ-15`, `BIZ-19`). Tổng Playwright E2E chính hiện tại: **48 case = 45 Pass / 3 Fail**. Cú pháp qua; `npm run test:browser` riêng cũng qua luồng đăng nhập và hai thí sinh. Ba case đỏ gồm một lỗi sản phẩm và hai thiếu chức năng UI, không phải ba lỗi hồi quy đã xác nhận.

Môi trường: Playwright, trình duyệt Edge/Chrome/Chromium thực, SQLite in-memory tách biệt cho từng case. Không truy cập DB production hay dịch vụ AI thật. Chuẩn bị tài khoản/đề/phòng bằng API hoặc fixture; thao tác nghiệp vụ qua các nút/form/file input thật. Browser context riêng cho hai tài khoản hoặc host/thí sinh. API/SQL bổ sung được dùng để kiểm chứng trạng thái lưu và phân quyền, không thay thế luồng giao diện.

## Danh sách case

| ID | File | Luồng và assertion chính |
|---|---|---|
| BIZ-01 | exam-editor | Tạo đề câu đơn/nhiều đáp án; DB giữ đúng danh sách đáp án |
| BIZ-02 | exam-editor | Sửa câu đã lưu, reload/mở lại; có phiên bản dữ liệu mới |
| BIZ-03 | exam-editor | Thêm/xóa và đổi thứ tự câu; hiện thiếu điều khiển đổi thứ tự |
| BIZ-04 | exam-editor | Tiêu đề rỗng/đề rỗng/câu thiếu đáp án bị chặn, không ghi DB |
| BIZ-05 | exam-import | Upload Word thật, xem preview, lưu đủ câu |
| BIZ-06 | exam-import | Upload Excel thật, xem preview, lưu đủ câu |
| BIZ-07 | exam-import | Upload CSV qua file input, xem preview, lưu đủ câu |
| BIZ-08 | exam-import | Word hỏng báo lỗi, không xóa câu đang soạn |
| BIZ-09 | library-permissions | Xóa đề qua UI, reload không còn đề, DB soft delete |
| BIZ-10 | library-permissions | Chia sẻ qua modal, xuất hiện trong ngân hàng công khai |
| BIZ-11 | library-permissions | Tài khoản khác lưu/chỉnh sửa bản sao; đề gốc nguyên vẹn |
| BIZ-12 | library-permissions | UI không cấp nút sửa/xóa đề gốc cho người khác; browser gửi request giả bị 403 |
| BIZ-13 | room-management | Host khóa/mở phòng; khách bị chặn rồi vào được |
| BIZ-14 | room-management | Phòng đầy chặn browser thứ hai, không vượt sức chứa |
| BIZ-15 | room-management | Kick từ UI host; hiện chưa có điều khiển kick |
| BIZ-16 | room-management | Reload sau khi nộp giữ đáp án đầu, không được cộng điểm hai lần |
| BIZ-17 | scoring-history | Thi 4 câu: hệ số tốc độ, thưởng streak, reset khi sai và tổng điểm |
| BIZ-18 | scoring-history | Thi kết thúc; lịch sử thí sinh và báo cáo host đúng điểm/số câu/sĩ số |
| BIZ-19 | account-session | Đổi mật khẩu, giữ phiên hiện tại và thu hồi phiên khác; phát hiện lỗi khi tên mới bỏ trống |
| BIZ-20 | account-session | Đăng xuất và hết hạn phiên đều chặn trang bảo vệ |

## Vấn đề phát hiện

### E2E-BUG-01: Đổi riêng mật khẩu bị từ chối khi không đổi tên

- Bước: dashboard → cài đặt → điền mật khẩu hiện tại/mật khẩu mới/xác nhận; giữ ô tên mới trống theo hướng dẫn của form → Lưu thay đổi.
- Mong đợi: đổi mật khẩu, giữ tên cũ, giữ phiên hiện tại và thu hồi các phiên khác.
- Thực tế: HTTP 400, thông báo “Tên hiển thị không được để trống và tối đa 30 ký tự.”
- Nguyên nhân: dashboard gửi `newDisplayName: ''`; `src/server.js` coi trường này là yêu cầu đổi tên và validate chuỗi trống, thay vì bỏ qua khi không đổi tên.
- BIZ-19 giữ assertion đỏ. Test còn nhập lại tên hiện tại làm bước kiểm chứng bổ sung: đổi được mật khẩu, phiên thứ hai bị thu hồi, phiên hiện tại còn hiệu lực. Bước bổ sung không bỏ assertion lỗi ban đầu.

### E2E-GAP-01: Chưa có giao diện đổi thứ tự câu hỏi

- BIZ-03 tạo 3 câu rồi xóa 1 câu thành công, nhưng không có nút di chuyển hoặc điều khiển kéo thả để hoán đổi hai câu còn lại.
- Đây là **chức năng chưa có theo phạm vi plan mới**, không phải bằng chứng chức năng đã có bị hồi quy. Case giữ đỏ để thể hiện phần plan chưa được đáp ứng; không tự thêm tính năng trong đợt viết test.

### E2E-GAP-02: Chưa có nút kick trên giao diện host

- BIZ-15 cho thí sinh vào phòng; danh sách host hiện tên thí sinh nhưng không có nút kick/loại.
- API `/kick` đã tồn tại, nhưng không thể thực hiện thao tác này bằng UI đã kiểm tra. Đây là **thiếu chức năng giao diện**, không khẳng định endpoint kick hỏng.

## Giới hạn và tính trung thực của test

- Đồng hồ chấm điểm dùng mốc server fixture (không tin đồng hồ thí sinh). Test session làm hết hạn đối tượng phiên của server test để không phải chờ 7 ngày.
- Test 17/18 chạy qua 4 câu thật; test 12 có cả phần UI và request cố tình vượt quyền từ browser context khác.
- Không gọi API thay cho nút đổi thứ tự/kick rồi nhận là E2E UI đã qua. Hai nhánh đó dừng ở assertion thiếu điều khiển; hậu điều kiện sau bước còn thiếu chưa được kiểm chứng.
- Lỗi test đã sửa: modal login đã mở thì không bấm nút bị modal che; lấy token session từ cookie sau điều hướng để tránh Playwright không còn body response; đợi token join được lưu trước khi xác nhận số người.
- Chưa đo lại coverage, chưa chạy trên web deploy hoặc DB PostgreSQL thật.
