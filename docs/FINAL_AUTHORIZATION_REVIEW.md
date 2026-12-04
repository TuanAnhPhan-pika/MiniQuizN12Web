# Kiểm tra bổ sung phân quyền và auth nhiều instance — 04/12/2026

> Kiểm tra lại mới nhất: **654/654 Pass**, **56 EDGE**, browser riêng và coverage gate Pass. Còn điểm cấu hình TLS DB và game state RAM cần xác nhận trước triển khai; xem `docs/FINAL_REGRESSION_RECHECK.md`. Các mốc bên dưới là lịch sử.

## Kết quả cuối

- `npm run test:all`: **651/651 Pass** (480 cũ + 171 mở rộng), 0 Fail/Skip/Cancel; syntax Pass. Trong tổng có **51 Playwright E2E**, 22 audit gốc và **53 EDGE** (không cộng lặp).
- Hai vấn đề EDGE-49/50 được tái hiện trước sửa; sau sửa EDGE-49–52 qua **4/4** khi chạy riêng và trong bộ chung. Phần fixtures DB cũ được cập nhật rồi legacy chạy riêng **480/480 Pass**.
- `git diff --check`: Pass. Không skip hoặc xóa test đỏ để đạt kết quả xanh.
- Không còn lỗi quan trọng đã tái hiện chưa xử lý trong phạm vi lượt này; rủi ro game state RAM và triển khai thật vẫn được tách rõ bên dưới.


## Các lỗi đã tái hiện

### EDGE-49 — Tác giả gốc đọc và xóa được bản sao riêng của người khác

Tác giả A publish đề công khai, B lưu bản sao về private. Bản sao giữ sharedBy=A. getQuizById và deleteQuiz trước đây coi shared_by là quyền truy cập/xóa, nên A gọi POST history lấy được nội dung và đáp án bản sao private của B, đồng thời DELETE private xóa thành công.

Sửa: shared_by chỉ là metadata xuất bản, không cấp quyền đọc private hoặc xóa đề. Quyền vẫn dựa vào chủ sở hữu thực và admin. Bản sao private mới bỏ sharedBy/sharedAt kế thừa. Test còn gán lại shared_by như dữ liệu legacy để đảm bảo bản sao cũ được bảo vệ mà không cần sửa hàng loạt DB. API DELETE private giữ hợp đồng cũ HTTP 200 + success:false khi không có quyền; test xác nhận đề của B còn nguyên.

Một test RBAC cũ từng cho shared_by quyền đọc private đã được sửa kỳ vọng thành bị từ chối; không còn chức năng delegation được suy ra từ trường ghi tên người xuất bản.

### EDGE-50 — Auth cache giữa các instance không đồng bộ

Hai module auth biệt lập dùng chung DB: sau đổi mật khẩu ở A, B vẫn thấy hash mật khẩu cũ và session bị thu hồi trong cache. Trước sửa cả oldPasswordStillMatches và oldSessionStillActive đều true.

Sửa: thêm findUserByUsernameFresh và getSessionPersisted; các đường xác thực request của server chờ phiên còn hạn trong DB và đọc thông tin tài khoản mới. Login cũng dùng user mới từ DB. Helper getSessionUser/requireRoomHost và các nơi gọi đã đổi sang async/await. DB không xác minh được thì không cấp quyền dựa vào cache cũ. Các API getSession/findUserByUsername dùng cache còn tồn tại cho tầng nội bộ/test, không được dùng làm nguồn xác thực chính trong server thực.

**Chi phí thực tế:** request có token cần xác thực có thêm đọc session và user từ DB. Không thêm Redis hoặc dịch vụ trả phí, nhưng số lượt đọc DB tăng, nhất là polling có đăng nhập; lượt này không đo quota/chi phí Cloud Run hoặc Supabase. Trạng thái realtime của game vẫn trong RAM từng process, chưa được chuyển sang state dùng chung.

### EDGE-51 — Logout khi toàn bộ session DB lỗi vẫn phải trả lỗi

Sau khi xác thực được chuyển sang DB, logout không được phụ thuộc vào getSessionUser rồi mặc định thành công khi lookup trả null vì outage. Endpoint nay lấy token từ transport và thử xóa bền vững token đó; lỗi DB trả 500, giữ khả năng thử lại. Không cần quyền khác để thu hồi token đang sở hữu.

### EDGE-52 — Kiểm chứng qua hai HTTP server

Harness hỗ trợ hai server HTTP local có auth/cache riêng, chia sẻ SQLite pool. Test kiểm tra: login trên A được nhận ở B dù session được tạo sau khi B khởi tạo; đổi mật khẩu trên A khiến B từ chối phiên cũ và mật khẩu cũ; login mới trên B được nhận ở A; logout trên A khiến B từ chối phiên mới. Test module và test HTTP đều dùng đường fresh/persisted mà server hiện dùng, không chỉ nạp lại cache sau restart.

## Cập nhật fixtures

Các mock DB của bộ auth/login/concurrency/resilience đã thêm đọc phiên bền vững và expiry; mock đổi mật khẩu mô phỏng thu hồi session trong transaction. Các test hết hạn chỉnh cả bản ghi DB thay vì chỉ sửa object cache RAM. Không xóa/skip test cũ hoặc bỏ kiểm tra thu hồi phiên; bổ sung HTTP hai server là kiểm chứng độc lập cho hành vi mới.

## Giới hạn

Đây là hai HTTP server trên local dùng SQLite chung, không phải triển khai thật hai Cloud Run instance/PostgreSQL. Chưa kiểm chứng migration/RLS/locking PostgreSQL production hoặc quota/độ trễ DB thực tế. Chưa đo lại coverage trong lượt này. Chưa push/deploy, không thay dữ liệu production.

**Rủi ro kiến trúc còn lại:** phòng thi và tiến trình game vẫn nằm trong RAM của từng instance; kiểm chứng auth không giải quyết định tuyến phòng giữa nhiều instance hoặc khôi phục bài đang thi khi process mất. Không kết luận tất cả Cloud Run nhiều instance đã hoạt động đúng.

Log local ignored: review-final-extra-before.log (2 vấn đề trước sửa), review-last-cross-http.log, review-last-legacy.log, review-last-complete-all.log. Các lượt sai do mock thiếu hàm persisted được giữ trong review-last-final-all.log; fixtures đã được cập nhật để mô hình hóa đúng nguồn phiên DB mới.
