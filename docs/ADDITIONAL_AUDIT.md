# Rà soát bổ sung sau vòng EDGE — 04/12/2026

> Kiểm tra cuối lỗi quan trọng: **647/647 Pass**, **51 Playwright E2E**, **49 EDGE**, sau sửa thu hồi phiên/password transaction/logout. Xem `docs/FINAL_CRITICAL_REVIEW.md`; các kết quả khác bên dưới là lịch sử.

> Mốc mới nhất: **642/642 Pass**, **45 EDGE** sau rà giới hạn tổng điểm, metadata và ID. Xem `docs/DATA_BOUNDS_AUDIT.md`; các kết quả bên dưới là lịch sử.

> Mốc mới nhất: **635/635 Pass**, **38 EDGE** sau kiểm tra request trễ, lịch sử solo và giới hạn số nguyên. Xem `docs/STATE_AND_HISTORY_AUDIT.md`; các số bên dưới là các mốc lịch sử.

> Mốc mới nhất: **629/629 Pass**, **32 EDGE** sau sửa request advance trùng làm gia hạn câu và solo multi-choice lọc bỏ lựa chọn sai. Xem `docs/FOLLOWUP_AUDIT.md`; các kết quả khác bên dưới là lịch sử.

## Kết quả cuối

- `npm run test:all`: **626/626 Pass** (480 cũ + 146 mở rộng), 0 Fail/Skip/Cancel, kiểm tra cú pháp Pass. Gồm **50 Playwright E2E**, **22 audit gốc**, **29 EDGE** (các nhóm này nằm trong tổng, không cộng lặp).
- `npm run test:audit:edge`: **29/29 Pass**.
- `npm run test:full:coverage`: Pass gate tổng thể 80%; Statements/Lines **91,21%**, Branches **82,65%**, Functions **94,65%**. Coverage runner dùng 576 legacy/core test, không gồm tất cả Playwright. Frontend branches riêng chưa đạt 80%.
- `git diff --check`: Pass.
- Có một lượt đầy đủ thất bại do timeout khi chạy nhiều browser đồng thời với coverage; đã giữ log, sửa race modal trong test, giới hạn worker ở 2 rồi chạy lại cả lệnh đạt 626/626. Không skip test, không tăng timeout.
- Chưa push/deploy. Migration 008 từ đợt trước chưa được chạy trên DB production.

Log local ignored: `review-deep-check.log` (4 lỗi tái hiện trước sửa), `review-deep-fixed.log`, `review-deep-all.log` (lượt timeout), `review-deep-final-all.log` (lượt cuối xanh), `review-deep-coverage.log`.


## Các lỗi đã tái hiện và sửa

| Test | Trước sửa | Cách sửa |
| --- | --- | --- |
| EDGE-24 | Hai đề mới không có ID, được lưu cùng mili giây, có cùng ID `exam-<timestamp>`; đề sau ghi đè đề trước của cùng tác giả. Test cố định Date.now trong VM của DB để tái hiện ổn định, không đổi đồng hồ máy. | ID đề mới do DB tự sinh dùng UUID. Hai đường publish và copy trên API cũng dùng UUID thay timestamp. ID được cung cấp khi chỉnh sửa vẫn giữ nguyên và kiểm tra quyền như trước. |
| EDGE-25 | Solo có 1 câu cấu hình 250 điểm, trả lời đúng nhận 250 nhưng maxScore vẫn là 100. | Tổng điểm tối đa lấy tổng điểm cấu hình của các câu, không nhân cố định 100. |
| EDGE-26 | Câu đơn chọn gửi userChoices gồm cả đáp án đúng và sai vẫn được cộng điểm dựa vào phần tử đầu. | Từ chối HTTP 400 khi câu đơn chọn nhận nhiều lựa chọn; multi-choice tiếp tục chấm theo tập đáp án đầy đủ. |
| EDGE-27 | Các trường timePerQ/pointsPerQ cấp đề âm/sai kiểu được chấp nhận. | Kiểm tra các trường cấu hình cấp đề, gồm alias snake_case, tại API lưu/check-share/publish và tạo phòng. Khi có giá trị phải là số hữu hạn dương. |

EDGE-28 kiểm tra session hết hạn: truy cập kho riêng và tạo phòng đều trả 401, đã qua. Bộ EDGE hiện gồm 28 integration + 1 Playwright = 29 ca, được gộp vào `test:all`.

## Giới hạn

Kiểm thử trên local SQLite, HTTP và Playwright. Không kiểm chứng PostgreSQL/RLS thật, migration production, nhiều instance Cloud Run hoặc tải web public. Nhánh luyện tập tùy chỉnh vẫn là dữ liệu tự khai, không có giá trị xác minh như điểm multiplayer. Không thay dữ liệu production, chưa push/deploy.

Không thể kết luận phần mềm tuyệt đối không có lỗi từ kết quả test. Các rủi ro kiến trúc nhiều instance/mất RAM đã được ghi nhận là chưa kiểm chứng, không phải lỗi triển khai đã tái hiện.


## Độ ổn định của bộ chạy

Lượt chạy không giới hạn số worker đồng thời với coverage phát sinh 4 timeout Playwright (mở dashboard/editor/phòng và modal đăng nhập). Đã giới hạn runner `test:all`/`test:full` ở 2 test process đồng thời; không skip test hay tăng timeout. E2E-F01 còn có race riêng: kiểm tra modal trước khi home.js mở popup từ needLogin=1 rồi bấm nút đang bị popup che. Test đã đổi sang chờ popup tự mở theo hành vi trang, giữ toàn bộ bước đăng ký/tạo đề/assertion phía sau. Lượt chạy lỗi được giữ trong log `review-deep-all.log`, không xóa để che kết quả.
