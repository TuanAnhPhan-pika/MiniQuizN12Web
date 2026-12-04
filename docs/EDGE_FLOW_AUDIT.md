# Kiểm thử bổ sung các luồng biên — 04/12/2026 (Asia/Saigon)

> Kiểm tra cuối lỗi quan trọng: **647/647 Pass**, **51 Playwright E2E**, **49 EDGE**, sau sửa thu hồi phiên/password transaction/logout. Xem `docs/FINAL_CRITICAL_REVIEW.md`; các kết quả khác bên dưới là lịch sử.

> Mốc mới nhất: **642/642 Pass**, **45 EDGE** sau rà giới hạn tổng điểm, metadata và ID. Xem `docs/DATA_BOUNDS_AUDIT.md`; các kết quả bên dưới là lịch sử.

> Mốc mới nhất: **635/635 Pass**, **38 EDGE** sau kiểm tra request trễ, lịch sử solo và giới hạn số nguyên. Xem `docs/STATE_AND_HISTORY_AUDIT.md`; các số bên dưới là các mốc lịch sử.

> Mốc mới nhất: **629/629 Pass**, **32 EDGE** sau sửa request advance trùng làm gia hạn câu và solo multi-choice lọc bỏ lựa chọn sai. Xem `docs/FOLLOWUP_AUDIT.md`; các kết quả khác bên dưới là lịch sử.

> Cập nhật mới hơn: `docs/ADDITIONAL_AUDIT.md` ghi thêm 4 lỗi đã sửa và kết quả cuối **626/626 Pass**, **29 EDGE**. Các số 621/24 bên dưới là mốc của vòng sửa trước.

## Trạng thái mới nhất sau vòng sửa và kiểm thử lặp

**Đã sửa 8 vấn đề EDGE ban đầu và 2 lỗi phát hiện khi mở rộng kiểm thử** (ID thí sinh trùng host; luyện tập có earned = 0 bị mặc định thành 100). Bản cuối `npm run test:all` đạt **621/621 Pass, 0 Fail, 0 Skip, 0 Cancel**: 480 test cũ + 141 test mở rộng, gồm 50 Playwright E2E. Cả 22 audit gốc và 24 ca EDGE đều nằm trong lệnh chung.

`npm run test:audit:edge`: **24/24 Pass** (23 integration + 1 Playwright). `npm run test:browser`: Pass login TC01/TC02/TC03 và luồng hai thí sinh. `npm run test:full:coverage`: Pass ngưỡng tổng thể 80%, Statements/Lines **91,20%**, Branches **82,68%**, Functions **94,64%**; frontend branches riêng **76,50%**. Coverage gồm legacy + core (571 test), không phải toàn bộ E2E. Kiểm tra cú pháp và `git diff --check` đều Pass.

### Các thay đổi đã thực hiện

- **EDGE-01/E01/14:** giữ danh sách thí sinh sau finished/archived kể cả leave/kick; tạo snapshot kết quả và lịch sử khi kết thúc. Gọi lưu lại không tính lại hạng từ danh sách bị thay đổi. Playwright xác nhận người thứ 2 vẫn thấy 2/2 sau người thứ 1 rời và reload.
- **EDGE-02/22:** từ chối tạo đè phòng countdown/started/finished bằng cùng PIN, trả 409, không đổi sessionId/điểm/thí sinh. Chỉ giữ hành vi cập nhật phòng waiting trước khi thi để tương thích chức năng hiện có. Bộ trả lỗi HTTP đã nhận diện status 409.
- **EDGE-03/15/23:** lookup không token phải khớp playerId nếu có; account có nhiều người chơi mà không chỉ rõ ID sẽ bị từ chối. Không chọn tùy ý bản ghi đầu tiên.
- **EDGE-04/16:** request có gameSessionId lấy đúng phiên theo PIN + sessionId, vẫn kiểm tra tài khoản/token. Hoạt động cả khi phiên mới đang giữ PIN cũ. Client ghi nhớ sessionId và gửi khi lưu lịch sử. Client cũ không gửi sessionId tiếp tục tra phiên mới nhất; để nhận lại phiên cũ sau khi PIN tái sử dụng cần ID phiên chính xác. Không fallback thiếu chứng cứ danh tính.
- **EDGE-05/06/17/21:** validate kiểu phần tử luyện tập và số không âm/hữu hạn trước xử lý; số câu đúng/tỉ lệ/điểm lấy từ chi tiết, summary mâu thuẫn trả 400. Điểm earned = 0 được giữ đúng là 0. Nhánh luyện tập vẫn là dữ liệu tự khai của người dùng, không được coi là kết quả multiplayer đã xác minh.
- **EDGE-07/18:** xác thực account binding xong mới đổi avatar/lastUpdated; reconnect bị từ chối không làm biến đổi metadata.
- **EDGE-12/20:** điểm câu và timeLimit nếu có phải là number hữu hạn >0; reject null, boolean, chuỗi, âm và 0. Các cấu hình dương hợp lệ vẫn lưu được.
- **EDGE-19:** chặn ID mới trùng ID host hoặc ID đã tồn tại; không thêm người chơi có ID không dùng được.
- **EDGE-08/09/10/11/13:** các ca DB lỗi + retry, chống claim chéo account, ghi lịch sử đồng thời và bảo vệ câu gốc tiếp tục Pass.

### Diễn biến vòng kiểm thử

1. Bộ trước đó 597/597 Pass, nhưng 14 ca EDGE mới có 9 Fail tương ứng 8 lỗi; đã sửa để 14/14 Pass.
2. Thêm EDGE-14–20, phát hiện collision ID host; sửa và giữ ca hồi quy.
3. Thêm EDGE-21–23, phát hiện earned = 0 và mã HTTP 409 bị đổi thành 500; sửa và chạy 24/24 ca EDGE Pass.
4. Chạy lại cả bộ 621/621 Pass, browser riêng và coverage gate đều Pass. Không bỏ test đỏ, không skip hoặc tách ca lỗi khỏi runner để có kết quả xanh.

Không còn test thất bại hoặc lỗi đã tái hiện chưa sửa trong phạm vi lượt này. Không suy ra hệ thống tuyệt đối hết lỗi. Chưa kiểm chứng nhiều instance Cloud Run, PostgreSQL/RLS thật, migration production hoặc tải web public. Không dùng Daybreak, không truy cập DB production, chưa push/deploy. Migration 008 của đợt sửa trước vẫn cần được áp dụng khi triển khai bản mới.

Log local (đã ignore bởi *.log): `review-loop-final-all.log`, `review-loop-final-coverage.log`, `review-loop-final-browser.log`, `review-loop-edge-final.log`.

## Lịch sử phát hiện trước vòng sửa


## Hồ sơ kiểm thử trước khi sửa

Không dùng Daybreak. HTTP thật tới server local cô lập, SQLite in-memory và Playwright với Chromium/Edge; tài khoản và dữ liệu đều là fixture. Không chạy exploit, tải hoặc migration trên web/DB production. Đây là hồ sơ phát hiện trước vòng sửa; xem trạng thái cập nhật ở đầu tài liệu.

- `npm run test:audit:edge`: 13 test API/tầng lõi + 1 Playwright E2E. **14 test: 5 Pass, 9 Fail**, tương ứng **8 vấn đề**, vì EDGE-E01 và EDGE-01 cùng xác nhận lỗi thay đổi hạng.
- Hai file mới đã gộp vào `tests/run-full.js`, nên `npm run test:all` sẽ phản ánh cả các lỗi mới, không giữ bộ đỏ ngoài lệnh chung.
- Bộ 597 test có trước lượt này đã chạy lại: **597/597 Pass**. Bộ browser riêng `npm run test:browser` cũng Pass (login TC01/TC02/TC03 và luồng hai thí sinh).
- Coverage đo trên code sản phẩm hiện tại, trước khi gộp các ca EDGE mới vào runner: **Statements/Lines 91,13%; Branches 82,20%; Functions 94,64%**, qua gate tổng thể 80%. FE branches riêng 76,44%, không phải mọi file đều đạt 80%. Lệnh coverage dùng các test core/legacy, không chạy tất cả Playwright; coverage cao không chứng minh các nghiệp vụ dưới đây đúng.

## Các vấn đề đã tái hiện trước khi sửa

### EDGE-01 + EDGE-E01 — Kết quả cuối đổi sau khi người khác rời phòng

- Phòng có 2 người, người A đứng đầu, B đứng thứ 2; host đã kết thúc và lưu DB.
- A gọi leave hợp lệ. B lưu/xem lại kết quả: rank từ 2 thành 1, totalPlayers từ 2 thành 1.
- Playwright xác nhận UI từ `Xếp hạng 2 / 2 thí sinh` thành `Xếp hạng 1 / 1 thí sinh` sau reload.
- Nguyên nhân: `src/rooms/manager.js:445` xóa người khỏi danh sách cả khi finished; `getPlayerHistory` ở dòng 844 và leaderboard tính lại từ danh sách đang còn trong RAM. `src/db/index.js` upsert attempt còn cập nhật rank/totalPlayers nên có thể ghi đè lịch sử đã lưu bằng hạng mới. Bản archive riêng vẫn giữ kết quả cũ, gây không nhất quán giữa các đường đọc.
- Hướng sửa: cố định snapshot kết quả khi kết thúc; leave sau finished chỉ đổi trạng thái kết nối, không đổi danh sách dự thi/điểm/hạng lịch sử. API lịch sử và UI lấy cùng snapshot.

### EDGE-02 — Tạo lại cùng PIN có thể xóa phiên đang thi

- Host gọi `POST /api/rooms` kèm PIN đang started và đề hợp lệ.
- HTTP 200; sessionId bị thay, phòng về waiting, danh sách chỉ còn host, đáp án và điểm cũ không còn trong active room.
- Vị trí: `src/rooms/manager.js:99–106` coi PIN của cùng host là quyền thay thế, không kiểm tra trạng thái phiên.
- Giới hạn: cần request có trường PIN; form tạo phòng hiện tại gửi request không kèm PIN. Không kết luận bấm nút tạo thông thường sẽ reset phòng đang thi.
- Hướng sửa: PIN đang countdown/started không được dùng để tạo phiên mới; trả 409 hoặc trả phiên hiện có khi request phục hồi đúng danh tính/phiên. Thi lại tạo session/PIN mới rõ ràng.

### EDGE-03 — Cùng tài khoản có hai người chơi, lịch sử không token có thể lấy nhầm người

- Một tài khoản vào cùng phòng bằng 2 nickname/ID; chỉ người thứ hai có điểm.
- Sau khi kết thúc, gửi `/api/history` có cookie tài khoản và playerId thứ hai, không có token.
- HTTP 200 nhưng trả attempt của người thứ nhất, điểm 0.
- Vị trí: `src/server.js:747–752` fallback theo account dùng find đầu tiên, không xét playerId được yêu cầu.
- Đây là nhầm kết quả giữa hai lượt thuộc cùng tài khoản, không phải bằng chứng đọc được kết quả tài khoản khác.
- Hướng sửa: nếu có playerId phải đối chiếu cả playerId và tài khoản; nếu không có ID mà tài khoản có nhiều người chơi thì báo không đủ định danh thay vì chọn tùy ý.

### EDGE-04 — PIN tái sử dụng khiến không nhận lại được kết quả phiên cũ

- Phiên 1 đã archive; loại khỏi RAM. Tạo và archive phiên 2 cùng PIN, cũng loại khỏi RAM.
- Người chơi phiên 1 gửi token đúng, playerId đúng, kèm gameSessionId phiên 1: trả 403.
- Vị trí: `src/server.js:779` chỉ lấy game session mới nhất theo PIN, chưa hỗ trợ chọn phiên cũ bằng sessionId.
- Đây là thiếu khả năng tra cứu đúng phiên khi PIN trùng, không phải lỗi cho phép mạo danh. Lịch sử phiên 1 đã lưu trước đó vẫn xem được qua GET history; ảnh hưởng khi cần lưu/nhận lại mà chưa có lịch sử.
- Hướng sửa: client giữ sessionId, gửi cùng request; server truy vấn chính xác phiên + kiểm tra tài khoản/token. Với client cũ, chỉ chọn từ các phiên mà có bằng chứng danh tính khớp, không mặc định phiên mới nhất.

### EDGE-05 — Dữ liệu luyện tập null làm API trả 500

- Tài khoản đăng nhập gửi `/api/history` với `details: [null]`.
- HTTP 500, message `Cannot read properties of null (reading 'isCorrect')`.
- Vị trí: `src/server.js:889` dùng thuộc tính phần tử chưa kiểm tra kiểu.
- Hướng sửa: validate cấu trúc mọi answer trước xử lý; trả 400 và không ghi dữ liệu.

### EDGE-06 — Luyện tập lưu được số liệu tự mâu thuẫn

- Nhánh luyện tập tùy chỉnh không có PIN/quizId chấp nhận score -500, correctCount 99, totalQuestions 1, accuracy 900% và lưu lịch sử.
- Vị trí: `src/server.js:926–932` ưu tiên các trường số từ client mà không kiểm tra miền hợp lệ hoặc tính nhất quán.
- Chỉ tái hiện trên nhánh luyện tập tự khai; không suy ra sửa được điểm thi multiplayer đã bảo vệ bằng server state.
- Hướng sửa: chuẩn hóa/tính số câu đúng và tỉ lệ từ dữ liệu luyện tập đã validate; từ chối số âm/không hữu hạn và các số liệu mâu thuẫn. Giữ sự phân biệt với kết quả được server xác minh.

### EDGE-07 — Reconnect bị từ chối nhưng vẫn đổi avatar của người cũ

- Trình duyệt giữ playerToken của tài khoản A, đổi đăng nhập sang tài khoản B rồi reconnect với avatar khác.
- API trả success false do account mismatch, nhưng avatar A đã đổi 01 thành 99.
- Vị trí: `src/rooms/manager.js:360–363` cập nhật lastUpdated/avatar trước kiểm tra account binding.
- Cần có token đúng của người cũ; không phải lỗ hổng đổi avatar người bất kỳ bằng ID công khai.
- Hướng sửa: hoàn thành toàn bộ xác thực trước mọi mutation.

### EDGE-12 — API vẫn nhận điểm câu hỏi/thời gian âm

- Với `points: -100` hoặc `timeLimit: -1`, cả API lưu đề và tạo phòng đều trả 200.
- Vị trí: `src/exam-validation.js` chỉ kiểm tra nội dung/lựa chọn/đáp án, chưa kiểm tra các tham số số học; điểm và thời gian sau đó đi vào công thức chấm/hạn trả lời.
- Hướng sửa: quy định miền hợp lệ cho điểm/thời gian, kiểm tra finite/type/range tại API chung và tầng lõi. Giữ các cấu hình dương hợp lệ hiện dùng.

## Các kiểm tra mới đã qua

- EDGE-08: saveAttempt lỗi một lần rồi retry không tạo trùng attempt.
- EDGE-09: archive DB lỗi rồi retry được; trạng thái finished không nhận thêm đáp án khi chờ lưu.
- EDGE-10: đổi sang tài khoản khác không nhận được kết quả của tài khoản đã gắn, cả active lẫn archived.
- EDGE-11: 12 request lịch sử đồng thời cùng người chơi chỉ có 1 attempt trong DB.
- EDGE-13: cố gửi ID câu thuộc tài khoản khác được tách câu độc lập, bản gốc không bị đổi nội dung.

Ưu tiên đề xuất: EDGE-01/02 (bảo toàn phiên và kết quả), EDGE-03/04 (định danh đúng lượt), EDGE-05/06/12 (validation), rồi EDGE-07 (mutation trước auth). Các lỗi này sau đó đã được sửa trong vòng xử lý được người dùng duyệt; xem trạng thái ở đầu tài liệu.
