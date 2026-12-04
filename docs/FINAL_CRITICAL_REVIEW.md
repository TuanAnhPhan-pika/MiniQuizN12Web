# Kiểm tra cuối các lỗi quan trọng — 04/12/2026

> Cập nhật cuối: **651/651 Pass**, **53 EDGE**, sau sửa quyền shared_by của bản sao private và xác thực phiên/password từ DB giữa hai HTTP server. Xem `docs/FINAL_AUTHORIZATION_REVIEW.md`; dữ liệu bên dưới là các mốc trước.

## Kết quả cuối sau sửa

- `npm run test:all`: **647/647 Pass** (480 cũ + 167 mở rộng), 0 Fail/Skip/Cancel; syntax Pass. Gồm **51 Playwright E2E**, 22 audit gốc và **49 EDGE** trong tổng (không cộng lặp).
- Frontend chạy riêng sau đổi logout: **225/225 Pass**, là tập con.
- EDGE-45/46/47: **3/3 Fail trước sửa → 3/3 Pass sau sửa**. EDGE-48 kiểm tra nhánh đổi mật khẩu thành công và reload auth đã Pass trong bộ chung. AUD-E02 logout failure/retry qua cả lúc chạy riêng lẫn bộ chung.
- `git diff --check`: Pass. Không xóa hoặc skip các test lỗi.
- Logs local ignored: `review-critical-before.log`, `review-critical-after.log`, `review-critical-logout-browser.log`, `review-critical-frontend.log`, `review-critical-final-all.log`.

Trong phạm vi kiểm thử local cuối này, không còn lỗi quan trọng đã tái hiện chưa sửa. Giới hạn nhiều instance và DB production vẫn chưa được kiểm chứng như ghi bên dưới; không đồng nhất kết quả xanh với bảo đảm tuyệt đối không còn lỗi.


## Phát hiện quan trọng và sửa đổi

### EDGE-45 — Đổi mật khẩu có thể báo thành công dù phiên cũ chưa bị thu hồi bền vững

Trước sửa, đổi mật khẩu ghi users trước, sau đó xóa các session khác bất đồng bộ; lỗi DELETE bị bỏ qua. Test tiêm lỗi DELETE user_sessions, không tắt toàn bộ DB: API trả 200, password đã đổi nhưng token cũ vẫn trong DB. Nạp lại auth từ DB mô phỏng khởi động server: token cũ lại được chấp nhận. Cần có token còn hạn và đúng thời điểm lỗi DB; không phải người bất kỳ có thể lấy token hoặc đổi mật khẩu.

Đã sửa: cập nhật password và DELETE các phiên khác trong cùng transaction PostgreSQL. Lỗi thu hồi phiên làm rollback thay đổi mật khẩu và trả 500. Chỉ sau commit mới cập nhật cache user và xóa session khác trong RAM; giữ phiên hiện tại bằng token server đã xác thực. EDGE-48 kiểm tra trường hợp thành công: phiên hiện tại còn, phiên thứ hai mất cả trong RAM lẫn sau nạp lại; mật khẩu cũ đăng nhập thất bại và mật khẩu mới thành công.

### EDGE-46 / AUD-E02 — Logout báo thành công khi DB không xóa được phiên

Trước sửa, server xóa phiên RAM rồi gửi xóa DB bất đồng bộ, bỏ qua lỗi; API trả 200 dù phiên DB còn. Giao diện còn xóa token và thông báo thành công mà không xét response.ok.

Đã sửa: endpoint logout chờ xóa DB, chỉ sau thành công mới xóa cache RAM và clear cookie. Nếu DB lỗi, trả lỗi, giữ khả năng retry. Bridge auth chỉ clear token khi response.ok; home/dashboard đợi server xác nhận trước khi clear token/cache hoặc chuyển trang. Thất bại hiển thị cảnh báo, không báo đã đăng xuất. Playwright AUD-E02 kiểm tra 503 trên cả home/dashboard, giữ token, hiện cảnh báo và retry thành công. API EDGE-46 tiêm lỗi DB thật trong harness, khôi phục DB rồi logout lại; auth khởi tạo lại không nhận token đã logout.

### EDGE-47 — Đọc tài khoản bên ngoài connection đang cập nhật có thể trả dữ liệu cũ

updateUser gọi findUser qua pool bên ngoài transaction trước commit. SQLite cùng connection không thể hiện vấn đề này. Test mô phỏng pool chỉ thấy dữ liệu committed, trong khi client transaction thấy bản cập nhật: trước sửa updateUser trả tên cũ. Đã sửa đọc lại user qua chính transaction client; nếu không đọc lại được thì rollback thay vì commit rồi cập nhật cache bằng dữ liệu thiếu/sai. Đây là kiểm chứng mô hình hai connection, không phải test PostgreSQL production.

## Phạm vi và giới hạn

Các test dùng HTTP local/SQLite và Playwright, có fault injection và nạp lại module auth để mô phỏng restart. Không gọi DB production, không dùng Daybreak. Chưa push/deploy. Không đo lại coverage trong lượt này.

**Vẫn cần kiểm chứng môi trường triển khai:** cache auth và phòng đang ở RAM từng process; lượt này không chứng minh thu hồi phiên giữa nhiều instance đang sống, hoặc giữ game khi process bị thay thế. Repo không có cấu hình max-instances có thể dùng để xác nhận số instance thực tế. Không khẳng định hệ thống tuyệt đối hết lỗi từ kết quả local.

Lịch sử ghi nhận trong các báo cáo trước được giữ nguyên. Migration 008 của đợt trước chưa được áp dụng trên DB production trong phiên làm việc này.
