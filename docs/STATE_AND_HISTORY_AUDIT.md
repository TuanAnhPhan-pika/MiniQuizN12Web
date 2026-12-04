# Rà soát trạng thái và lịch sử — 04/12/2026

> Kiểm tra cuối lỗi quan trọng: **647/647 Pass**, **51 Playwright E2E**, **49 EDGE**, sau sửa thu hồi phiên/password transaction/logout. Xem `docs/FINAL_CRITICAL_REVIEW.md`; các kết quả khác bên dưới là lịch sử.

> Mốc mới nhất: **642/642 Pass**, **45 EDGE** sau rà giới hạn tổng điểm, metadata và ID. Xem `docs/DATA_BOUNDS_AUDIT.md`; các kết quả bên dưới là lịch sử.

## Kết quả cuối

- `npm run test:all`: **635/635 Pass**, gồm 480 test cũ + 155 test mở rộng, 0 Fail/Skip/Cancel. Trong tổng có **50 Playwright E2E**, 22 audit gốc và **38 EDGE** (không cộng lặp).
- `npm run test:audit:edge`: **38/38 Pass**.
- `git diff --check`: Pass. Kiểm tra cú pháp trong test:all Pass.
- Bốn ca EDGE-32–35 thất bại trước sửa đã qua sau sửa; EDGE-36/37 kiểm tra retry và bảo toàn lịch sử cũng qua. Không loại/skip các test để đạt kết quả xanh.
- Logs local ignored: `review-order-check.log` (4 Fail trước sửa), `review-order-final-edge.log` (38/38), `review-order-all.log` (635/635).


## Các phát hiện đã sửa

- **EDGE-32/33 — Lệnh cũ làm lùi trạng thái phòng:** HTTP advance trước đây nhận lại result câu 1 khi đã sang câu 2, hoặc nhận question sau khi đã reveal result cùng câu. Đã chặn hai trường hợp bằng 409 tại API host. Giai đoạn không thuộc question/result trả 400, không được rơi về mặc định question để mở lại câu. Retry đúng trạng thái hiện tại vẫn thành công và giữ timestamp theo bản sửa EDGE-29 trước đó. Tầng manager còn cho phép điều khiển trực tiếp trong fixture nội bộ; endpoint HTTP mới là biên kiểm tra request trễ từ client.
- **EDGE-34 — Validator lệch kiểu cột PostgreSQL:** INT của PostgreSQL không lưu được 0.5 hoặc 2147483648. API trước sửa nhận cả hai trên SQLite; lượt này không chạy request đó vào PostgreSQL thật nên không tuyên bố đã tái hiện lỗi PostgreSQL production. Đã đồng bộ kiểm tra điểm/thời gian cấp câu và cấp đề: số nguyên dương không quá 2147483647, trả 400 trước khi ghi DB.
- **EDGE-35 — Lượt solo sau ghi đè lượt trước:** ID attempt trước đây chỉ phụ thuộc quizId + userId, nên làm cùng đề lần nữa thay điểm và chi tiết của lần trước. Nay dùng submissionId cho mỗi lượt và hash scope quiz + account + submission; request không gửi submissionId được cấp UUID mới. ID lưu DB có độ dài cố định. Client tạo mã một lần trong trang và dùng lại khi retry.

## Các kiểm tra hồi quy bổ sung

- **EDGE-36:** cùng submissionId + quiz/account retry chỉ có một attempt; mã sai kiểu bị từ chối, không ghi thêm. Đây là tính nhất quán của request cùng mã; client cần dùng mã khác cho lượt làm mới.
- **EDGE-37:** host sửa đề/câu/đáp án sau khi một phòng đã hoàn tất; kết quả cá nhân lấy từ archive sau khi phòng rời RAM vẫn giữ nguyên câu, đáp án và điểm cũ.
- Bộ EDGE sau mở rộng gồm **38 ca** (37 integration + 1 Playwright), đều nằm trong runner chung.

## Giới hạn kiểm chứng

Local HTTP/SQLite và browser, không dùng Daybreak, không gọi DB production. Chưa kiểm chứng migration/RLS/PostgreSQL thật hoặc nhiều instance Cloud Run. Chưa push/deploy. Không đo lại coverage trong lượt này. Lịch sử solo cũ đã bị ghi đè trước bản sửa không thể phục hồi chỉ bằng thay code; không tự sửa dữ liệu cũ.

Ràng buộc số nguyên được kiểm tra theo từng trường; không phải chứng nhận mọi tổng điểm cực lớn đều phù hợp mọi cột hoặc giới hạn kinh doanh. Tính nhất quán ở môi trường nhiều instance cần môi trường riêng để kiểm tra.
