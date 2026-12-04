# Rà soát giới hạn dữ liệu — 04/12/2026

> Kiểm tra cuối lỗi quan trọng: **647/647 Pass**, **51 Playwright E2E**, **49 EDGE**, sau sửa thu hồi phiên/password transaction/logout. Xem `docs/FINAL_CRITICAL_REVIEW.md`; các kết quả khác bên dưới là lịch sử.

## Kết quả sau sửa

- `npm run test:all`: **642/642 Pass** (480 cũ + 162 mở rộng), 0 Fail/Skip/Cancel. Trong tổng có 50 Playwright E2E, 22 audit gốc và 45 EDGE, không cộng lặp.
- `npm run test:audit:edge`: **45/45 Pass**.
- Kiểm chứng riêng sau thay đổi ID: `npm run test:backend` **244/244 Pass**; `npm run test:full:fast` **112/112 Pass**. Đây là các tập con, không cộng vào tổng 642.
- Kiểm tra cú pháp và `git diff --check`: Pass. Không đo lại coverage trong lượt này.

## Các phát hiện và cách sửa

| Test | Trước sửa | Sau sửa |
| --- | --- | --- |
| EDGE-38 | Hai câu đều có điểm hợp lệ riêng lẻ 1,5 tỷ; tổng 3 tỷ vẫn được lưu/tạo phòng dù score/max_score/final_score dùng PostgreSQL INT. | Kiểm tra tổng điểm tối đa trước khi lưu hoặc tạo phòng, không chỉ từng câu. |
| EDGE-39 | Tổng điểm cơ bản gần INT_MAX nhưng cộng streak bonus vượt giới hạn vẫn được nhận. | Tính thêm bonus tối đa cho chuỗi đúng liên tiếp, theo min(50, index*10), khi kiểm tra khả năng lưu điểm. |
| EDGE-40 | code 51 ký tự, subject/author 101 hoặc parentCode 51 được API nhận; SQLite không chặn độ dài VARCHAR như PostgreSQL. | Validator kiểm tra kiểu chuỗi và chiều dài theo Unicode code point, theo độ dài cột DB. Bao gồm các alias và metadata shared/created tương ứng. |
| EDGE-42 | Luyện tập tự khai nhận earned=0.5, earned=2147483648, tổng 3 tỷ, hoặc maxScore quá INT. | Các trường lưu INT phải là số nguyên không âm trong miền; tổng điểm được kiểm tra sau tính. responseTimeMs phải là số nguyên an toàn không âm vì cột thời gian dùng BIGINT. |
| EDGE-43 | ID đề dài 100 vẫn được chấp nhận, nhưng ID câu tự ghép thành 113 ký tự, vượt questions.id VARCHAR(100). | ID câu mới không có ID hợp lệ do client cung cấp dùng UUID, độ dài cố định. ID câu có sẵn và ownership/versioning giữ cơ chế hiện có. |
| EDGE-44 | playerId dài 100 hợp lệ nhưng attemptId ghép dài 145, vượt attempts.id VARCHAR(100). | Giữ ID cũ khi vừa giới hạn, nếu quá dài dùng hash SHA-256 của sessionId/playerId; ID kết quả dài 72 và ổn định khi nhận lại. |

EDGE-41 kiểm tra giá trị tại biên hợp lệ và điểm một triệu vẫn lưu được. Ca này đã Pass trước sửa và tiếp tục Pass sau sửa; không siết thành giới hạn tùy ý thấp hơn khả năng lưu của DB.

## Bằng chứng và phạm vi

Các test mới xác nhận API chấp nhận dữ liệu vượt schema trước sửa, rồi từ chối 400/giữ ID trong giới hạn sau sửa. Đây là kiểm chứng HTTP/SQLite đối chiếu schema PostgreSQL của repo; **không** phải đã gửi các request này vào PostgreSQL/Supabase production rồi quan sát lỗi ở đó. Tầng SQLite không thực thi đầy đủ ràng buộc INT/VARCHAR của PostgreSQL, vì vậy test trước đó xanh chưa đủ chứng minh tương thích DB thật.

Các nhóm khác có nguy cơ cần môi trường riêng: nhiều instance Cloud Run và state trong RAM, migration/RLS/PostgreSQL thật, tải public. Chưa kiểm chứng những nhóm này trong lượt hiện tại. Không dùng Daybreak, không thay DB production, chưa push/deploy. Không tự sửa dữ liệu cũ.

Log local ignored: review-data-check.log, review-data-practice-check.log, review-data-ids-check.log (trước sửa); review-data-ids-fixed.log, review-data-all.log, review-data-backend.log, review-data-core.log (sau sửa).
