# Kiểm tra lại toàn bộ — 04/12/2026

> Cập nhật TLS: đã cấu hình CA Supabase và bật xác minh chứng chỉ trong code; kết nối DB thật chỉ đọc xác nhận TLS 1.3, chứng chỉ hợp lệ; bộ test **656/656 Pass**. Xem `docs/POSTGRES_TLS.md`. Phần TLS chưa xử lý bên dưới là hồ sơ trước sửa; bản mới chưa push/deploy.

## Kết quả

- `npm run test:all`: **654/654 Pass** (480 cũ + 174 mở rộng), **0 Fail/Skip/Cancel**, syntax Pass. Trong tổng có **51 Playwright E2E**, 22 audit gốc và **56 EDGE**.
- Ba ca mới EDGE-53/54/55 chạy riêng **3/3 Pass**, cũng qua trong bộ chung.
- `npm run test:browser`: Pass TC01/TC02/TC03 (browser/API login) và luồng hai thí sinh submit/wait/result/next/finished.
- `npm run test:full:coverage`: Pass gate tổng thể 80%; Statements/Lines **91,11%**, Branches **82,91%**, Functions **94,49%**. Đây là coverage legacy/core, không phải đo toàn bộ browser E2E. `git diff --check`: Pass.
- Không sửa code sản phẩm trong lượt này. Bổ sung test và sửa fixture SQL của browser-login để hỗ trợ truy vấn session DB mới. Lượt browser riêng trước sửa fixture timeout; sau sửa đã chạy lại cả lệnh browser Pass. Không xóa assertion hoặc skip test.

## Các luồng vừa kiểm chứng thêm

- **EDGE-53:** A publish, B lưu copy private, A xóa đề công khai gốc. Bản copy B vẫn đọc được đầy đủ câu/đáp án, chấm solo đúng và tạo phòng từ copy thành công.
- **EDGE-54:** Xóa một copy private không làm mất đề public gốc hoặc copy private của tài khoản thứ ba.
- **EDGE-55:** Lỗi DB sau khi đã INSERT claim nhưng trước INSERT game_players làm transaction rollback: không còn claim dở dang, game_session DB còn waiting. Retry archive thành công, sau khi xóa room khỏi RAM vẫn lấy được đúng một kết quả và điểm.

EDGE-53 ban đầu gặp lỗi so sánh prototype object giữa VM và JSON HTTP dù cấu trúc giống nhau; đã chuẩn hóa JSON trước deep comparison, rồi chạy lại. Đây là lỗi fixture/assertion, không phải bản sao bị mất dữ liệu.

## Các điểm triển khai còn cần xử lý/kiểm chứng

### TLS PostgreSQL — cấu hình chưa xác minh chứng chỉ server

`src/db/pool.js` hiện đặt `ssl: { rejectUnauthorized: false }` cho nhánh DATABASE_URL không chứa localhost. Bộ test cấu hình hiện có cũng đang xác nhận giá trị đó. Đây là phát hiện từ code/config, không phải bằng chứng đã bị tấn công hoặc đã kiểm tra TLS có hiệu lực trên dịch vụ deploy.

Nên cấu hình CA phù hợp và bật kiểm chứng chứng chỉ, kiểm tra kết nối trên môi trường staging/DB thật trước deploy. Lượt này chưa đổi vì chưa kiểm chứng chuỗi chứng chỉ và cấu hình kết nối thực tế; thay mù có thể làm mất kết nối DB. Không coi kết quả SQLite/coverage xanh là đã xác nhận cấu hình TLS production an toàn.

### Game state nhiều instance hoặc restart

Auth đã được kiểm tra qua hai HTTP server local dùng chung DB, nhưng trạng thái phòng/tiến trình thi vẫn trong RAM từng process. Chưa kiểm chứng định tuyến cùng phòng qua nhiều instance Cloud Run hoặc phục hồi bài đang thi khi instance mất. Cần xác nhận cấu hình deploy và thiết kế state chia sẻ/phục hồi nếu cần hỗ trợ trường hợp đó.

### DB thật và migration

Không chạy migration 008, RLS, PostgreSQL locking hoặc test tải trên DB/web production trong lượt này. Xác thực mới tăng lượt đọc session/user từ DB; chưa đo quota/chi phí/độ trễ thật. Chưa push/deploy.

Trong các luồng nghiệp vụ local đã kiểm thử không có lỗi quan trọng mới được tái hiện. Những điểm triển khai trên vẫn phải được phân biệt với các test đã Pass.

## Log local (ignored)

- review-final-round-all.log
- review-final-round-copy-archive.log (assertion VM/JSON ban đầu)
- review-final-round-copy-archive-confirm.log
- review-final-round-browser.log (fixture session cũ)
- review-final-round-browser-confirm.log
- review-final-round-coverage.log
