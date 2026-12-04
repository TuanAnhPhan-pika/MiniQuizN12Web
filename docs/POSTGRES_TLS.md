# Xác minh TLS PostgreSQL bằng CA Supabase

## Kết quả kiểm thử sau sửa

`npm run test:all`: **656/656 Pass** (482 legacy + 174 mở rộng), 0 Fail/Skip/Cancel, syntax Pass. Gồm 51 Playwright E2E như bộ hiện có. `Test Suite/backend/db-layer.test.js`: 13/13 Pass; hai test TLS mới kiểm tra cấu hình sau khi pg thật phân tích URL, root certificate, URI/CA lỗi, local/split-host/socket và tham số hạ cấp SSL. `git diff --check`: Pass. Log local ignored: review-tls-config.log, review-tls-all.log.

Kết nối DB thật bằng `npm run db:check-tls` đã Pass với TLSv1.3 và certificateVerified=true (chỉ SELECT 1, không migration/ghi dữ liệu). Chưa push/deploy, chưa đổi SSL enforcement trên Supabase. Không đo lại coverage trong lượt này.


## Cấu hình đã áp dụng

- CA công khai người dùng cung cấp được lưu tại `src/db/certs/supabase-root-2021.crt`, đóng gói cùng source qua Dockerfile COPY hiện có. Không phụ thuộc đường dẫn Downloads trên máy dev.
- Subject/issuer: Supabase Root 2021 CA; CA=true; chữ ký tự ký hợp lệ; hạn đến 26/04/2031. SHA-256: `80:70:25:AD:50:D4:ED:21:9D:2C:9C:7D:29:9C:00:4F:82:4E:B0:0C:F7:F6:5A:FE:F6:07:D0:7B:72:E6:CA:FA`.
- Remote DB dùng `rejectUnauthorized: true`, trust store gồm CA mặc định Node cộng CA Supabase này. Driver giữ kiểm tra hostname mặc định, không thêm checkServerIdentity bỏ qua kiểm chứng.
- Localhost/127.0.0.1/IPv6 ::1 và Unix socket giữ kết nối không TLS phục vụ môi trường local/Cloud SQL socket. Phân loại dựa trên hostname thực, không tìm chuỗi localhost trong mật khẩu hoặc toàn URL.
- Cả DATABASE_URL lẫn SQL_HOST/PGHOST từ xa đều dùng cùng cấu hình xác minh.
- Các tham số ssl/sslmode/sslcert/sslkey/sslrootcert/sslnegotiation/uselibpqcompat trong DATABASE_URL được loại trước khi pg phân tích, để chúng không thay thế CA hay tắt xác minh. Các tham số không liên quan như application_name được giữ. Điều này theo hành vi ghi đè được nêu trong [tài liệu pg](https://node-postgres.com/features/ssl).
- Tùy chọn `DATABASE_SSL_CA_FILE` cho DB cần CA khác; file phải tồn tại trong container. Thiếu file CA hoặc URI sai khiến cấu hình lỗi, không fallback về TLS không xác minh.

## Kiểm tra kết nối thật, chỉ đọc

`npm run db:check-tls` nạp cấu hình hiện có, mở kết nối, kiểm tra socket encrypted/authorized và chạy duy nhất `SELECT 1`; không khởi động app, không migration, không DDL/DML.

Kết quả tại local với DB đang cấu hình ngày 04/12/2026:

```json
{"success":true,"encrypted":true,"certificateVerified":true,"protocol":"TLSv1.3","cipher":"TLS_AES_256_GCM_SHA384"}
```

Lệnh không ghi connection string/mật khẩu/token ra output. Thành công chứng minh kết nối ứng dụng tới DB được kiểm chứng ở đường truyền đã thử; không suy ra toàn bộ quota, RLS/migration hoặc mạng Cloud Run production đã được kiểm tra.

## Triển khai

CA là chứng chỉ gốc công khai, không phải private key hoặc mật khẩu. File có thể đi cùng repo/image. Không commit .env chứa credentials.

Sau khi deploy bản này và xác nhận kết nối thành công trên Cloud Run, bật Enforce SSL trong Supabase → Database → Settings → SSL Configuration để từ chối client không dùng SSL. Bật enforcement và xác minh CA phía client là hai phần bổ sung nhau; xem [Supabase SSL enforcement](https://supabase.com/docs/guides/platform/ssl-enforcement).

Lượt này chưa push/deploy, chưa thay nút SSL enforcement trong Supabase và chưa chạy migration production. Không thay đổi cách lưu game state trong RAM. Khi CA hết hạn/được thay thế, cập nhật certificate và kiểm chứng kết nối lại.


## Gộp tương thích AI Studio SQL_HOST fallback

Bản gộp giữ `forceSqlHost`, `getSqlHostConfig()` và export `fallbackToSqlHost()` từ file AI Studio người dùng cung cấp, đồng thời giữ CA và xác minh TLS mới.

- Mặc định ưu tiên DATABASE_URL.
- Caller chủ động gọi `await fallbackToSqlHost()` khi đã có SQL_HOST: pool cũ được end, lần getPool tiếp theo dùng SQL_HOST; gọi lại trả false, không tạo chuyển đổi lặp.
- Thiếu SQL_HOST thì không chuyển, không đóng pool đang dùng.
- SQL_HOST từ xa vẫn xác minh TLS; Unix socket/local giữ đường kết nối hiện có.
- Không tự retry hoặc chuyển DB trong `query`/`withTransaction`, không phát lại câu ghi dữ liệu sau lỗi.
- Trong checkout local, tìm kiếm không có caller startup nào đang gọi hàm này. Thêm export để tương thích caller phía AI Studio không có nghĩa app tự đổi DB khi query lỗi. Không thêm logic chọn DB tự động ở server.

Test cấu hình bao gồm đổi pool đúng một lần, không đổi khi thiếu SQL_HOST, lỗi end pool cũ, TLS remote fallback, Unix socket và không replay failed write. Kiểm tra DB thật chỉ đọc vẫn xác nhận TLSv1.3/certificateVerified=true trên DATABASE_URL hiện có; chưa thử kết nối thật SQL_HOST của môi trường AI Studio.


Kiểm chứng bản gộp: DB-layer 15/15 Pass; `npm run test:all` **658/658 Pass** (484 legacy + 174 extended), 0 Fail/Skip/Cancel; DB thật `npm run db:check-tls` vẫn xác minh thành công TLSv1.3. Log local ignored: review-pool-merge.log và review-pool-merge-all.log.
