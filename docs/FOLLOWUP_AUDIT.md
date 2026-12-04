# Rà soát tiếp luồng lặp và chấm điểm — 04/12/2026

> Kiểm tra cuối lỗi quan trọng: **647/647 Pass**, **51 Playwright E2E**, **49 EDGE**, sau sửa thu hồi phiên/password transaction/logout. Xem `docs/FINAL_CRITICAL_REVIEW.md`; các kết quả khác bên dưới là lịch sử.

> Mốc mới nhất: **642/642 Pass**, **45 EDGE** sau rà giới hạn tổng điểm, metadata và ID. Xem `docs/DATA_BOUNDS_AUDIT.md`; các kết quả bên dưới là lịch sử.

> Mốc mới nhất: **635/635 Pass**, **38 EDGE** sau kiểm tra request trễ, lịch sử solo và giới hạn số nguyên. Xem `docs/STATE_AND_HISTORY_AUDIT.md`; các số bên dưới là các mốc lịch sử.

## Kết quả cuối

- `npm run test:all`: **629/629 Pass**, gồm 480 test cũ và 149 test mở rộng, 0 Fail/Skip/Cancel; syntax Pass. Trong tổng có 50 Playwright E2E, 22 audit gốc và 32 EDGE.
- `npm run test:audit:edge`: **32/32 Pass** (31 integration + 1 Playwright).
- `git diff --check`: Pass. Không bỏ/skip các ca lỗi để có kết quả xanh.
- Lượt này thêm 3 ca, tái hiện 2 lỗi và sửa cả 2; kiểm tra quyền dùng ID/code của đề riêng không phát hiện lỗi mới.
- Logs local ignored: `review-followup-check.log` (2 Fail trước sửa), `review-followup-edge.log`, `review-followup-all.log` (toàn bộ sau sửa).


## Đã tái hiện và sửa

### EDGE-29 — Request advance trùng gia hạn thời gian câu hỏi

Khi host gửi lại cùng nextQ và phase=question cho câu đang chạy, `advanceQuestion` đặt questionStartedAt thành hiện tại. Test giữ mốc bắt đầu cách 12 giây rồi gửi lại request: trước sửa mốc bị tăng thêm 12 giây.

Sửa: nếu phòng đã started và target câu/phase trùng trạng thái hiện tại, trả success nhưng không thay timestamp, deadline hoặc snapshot điểm. Không ảnh hưởng chuyển câu mới hoặc chuyển question sang result. Không skip test cũ.

### EDGE-30 — Solo nhiều đáp án được chấm đúng khi thêm chỉ số sai

Request userChoices=[0,2,999] cho câu đúng [0,2] vẫn được 100 điểm, vì API lọc bỏ 999 trước khi so sánh. Tương tự các phần tử null/chuỗi không phải số.

Sửa: kiểm tra toàn bộ lựa chọn thô trước khi chuẩn hóa tập hợp; nếu có chỉ số sai kiểu/ngoài phạm vi thì trả 400 và không lưu kết quả. Ca hợp lệ nhiều lựa chọn vẫn so sánh toàn bộ tập đáp án.

### EDGE-31 — Kiểm tra kiểm soát truy cập bằng ID và mã đề

Tài khoản khác thử POST history và public/save-to-private với cả ID lẫn code của đề riêng tư: đều bị từ chối 404, không có nội dung đáp án trả về. Ca này đã Pass trước khi sửa hai vấn đề trên.

## Phạm vi

HTTP local, SQLite in-memory và các test Playwright hiện có. Không dùng Daybreak hoặc DB production. Chưa push/deploy. Không kiểm chứng nhiều instance Cloud Run, tự khôi phục state sau mất RAM hoặc PostgreSQL/RLS/migration thật trong lượt này. Không đo lại coverage sau hai sửa đổi này; kết quả coverage của vòng trước được giữ như kết quả lịch sử.
