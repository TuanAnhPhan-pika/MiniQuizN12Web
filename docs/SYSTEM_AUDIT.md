# Rà soát nghiệp vụ và API ngày 04/12/2026

> Kiểm tra lại mới nhất: **654/654 Pass**, **56 EDGE**, browser riêng và coverage gate Pass. Còn điểm cấu hình TLS DB và game state RAM cần xác nhận trước triển khai; xem `docs/FINAL_REGRESSION_RECHECK.md`. Các mốc bên dưới là lịch sử.

> Cập nhật cuối: **651/651 Pass**, **53 EDGE**, sau sửa quyền shared_by của bản sao private và xác thực phiên/password từ DB giữa hai HTTP server. Xem `docs/FINAL_AUTHORIZATION_REVIEW.md`; dữ liệu bên dưới là các mốc trước.

> Kiểm tra cuối lỗi quan trọng: **647/647 Pass**, **51 Playwright E2E**, **49 EDGE**, sau sửa thu hồi phiên/password transaction/logout. Xem `docs/FINAL_CRITICAL_REVIEW.md`; các kết quả khác bên dưới là lịch sử.

> Mốc mới nhất: **642/642 Pass**, **45 EDGE** sau rà giới hạn tổng điểm, metadata và ID. Xem `docs/DATA_BOUNDS_AUDIT.md`; các kết quả bên dưới là lịch sử.

> Mốc mới nhất: **635/635 Pass**, **38 EDGE** sau kiểm tra request trễ, lịch sử solo và giới hạn số nguyên. Xem `docs/STATE_AND_HISTORY_AUDIT.md`; các số bên dưới là các mốc lịch sử.

> Mốc mới nhất: **629/629 Pass**, **32 EDGE** sau sửa request advance trùng làm gia hạn câu và solo multi-choice lọc bỏ lựa chọn sai. Xem `docs/FOLLOWUP_AUDIT.md`; các kết quả khác bên dưới là lịch sử.

> Kết quả mới nhất: **626/626 Pass** sau rà soát bổ sung; xem `docs/ADDITIONAL_AUDIT.md`. Các mốc trước được giữ để đối chiếu.

> Cập nhật sau vòng sửa lặp: các lỗi EDGE bổ sung đã được sửa; `npm run test:all` hiện **621/621 Pass**. Xem `docs/EDGE_FLOW_AUDIT.md`. Con số 597/597 bên dưới là mốc trước khi mở rộng ca EDGE.

## Trạng thái sau sửa — 04/12/2026 (Asia/Saigon)

Đã xử lý cả 9 lỗi kỹ thuật và luật streak đã được duyệt. `npm run test:all` sau bản sửa cuối: **597/597 Pass, 0 Fail, 0 Skip, 0 Cancel**; kiểm tra cú pháp Pass. Gồm 480 test cũ và 117 test mở rộng, trong đó có **22 audit** và **49 Playwright E2E**. Audit đã nằm trong runner chung, không còn là bộ đỏ bị tách riêng.

| Mã | Thay đổi |
| --- | --- |
| AUD-01 | API lịch sử trả 409 khi phòng chưa finished, kể cả câu cuối/phase result; không kết thúc phòng thay host. |
| AUD-02 | Lưu danh tính tài khoản, SHA-256 token và kết quả cá nhân phía server vào bảng riêng `game_result_claims`. Khi phòng rời RAM, xác thực tài khoản/token rồi dùng kết quả đã lưu; không tin nickname, điểm hay chi tiết client gửi. Token sai không được fallback sang tài khoản. |
| AUD-03 | Chấm solo theo quyền truy cập đề; không dùng internal bypass. ID bị từ chối/không tồn tại trả 404, không chuyển sang nhánh luyện tập do client khai. |
| AUD-04 | Bản sao có ID câu mới; tầng DB tự tách ID khi trùng câu thuộc người khác, không ghi đè metadata chủ sở hữu hoặc version câu gốc. |
| AUD-05 | Phòng kết thúc từ chối người mới; reconnect với token cũ hợp lệ vẫn xem kết quả. |
| AUD-06 | Chặn advance sau finished/archived/cancelled; kết thúc nhiều lần vẫn chỉ lưu một lần. |
| AUD-07/08 | Validator dùng chung ở API lưu/chia sẻ đề và tạo phòng, chặn mảng rỗng, null, câu thiếu nội dung/lựa chọn/đáp án hợp lệ trước khi ghi dữ liệu. |
| AUD-09 | Đúng liên tiếp mới tăng streak; sai hoặc bỏ câu làm đứt chuỗi. Bonus dựa trên đáp án câu ngay trước, nộp trùng không tăng điểm/streak. |
| AUD-10 | Từ chối ID trùng thuộc tính Object.prototype; map đáp án mới không có prototype và kiểm tra thuộc tính sở hữu. |

Test bổ sung: AUD-R01–R08 kiểm tra cả đường hợp lệ và giả mạo, legacy thiếu chứng cứ danh tính, kết quả câu cuối, sao chép/sửa bản sao, validation không ghi dở dang, reconnect/kết thúc đồng thời và streak. AUD-E01 dùng Playwright thao tác trả lời/chuyển câu/kết thúc/tải lại/xem lịch sử, rồi giả lập phòng rời RAM. Ca này còn phát hiện ô điểm trên đầu trang hiện 0 sau reload kết quả; đã sửa đồng bộ lại ô điểm đó.

Một số test cũ đã được cập nhật theo nghiệp vụ đã duyệt: host kết thúc trước khi lưu lịch sử, đọc đề solo theo quyền người dùng, fixture archived có chứng cứ danh tính và streak câu đầu bắt đầu từ 1. Không xóa test lỗi hoặc skip để đạt kết quả xanh.

### Migration và giới hạn kiểm chứng

- Migration mới: `src/db/migrations/008_private_game_result_claims.sql`; hệ thống migration hiện có tự áp dụng khi khởi động server. Bảng mới bật RLS, thu hồi quyền anon/authenticated nếu các role tồn tại; dữ liệu này không nằm trong stats trả cho client.
- Phòng cũ không có chứng cứ danh tính sẽ bị từ chối nhận lại kết quả bằng ID/nickname. Lịch sử đã lưu trước đó vẫn được giữ.
- Không tự sửa metadata chủ câu hỏi cũ, không đổi dữ liệu production. Chưa push/deploy.
- Test chạy local, HTTP thật, SQLite in-memory và browser thật; không phải kiểm chứng PostgreSQL/Supabase production hay RLS trên DB thật. Test migration hiện có kiểm tra thứ tự/thực thi qua pool giả, không chứng minh migration đã chạy trên PostgreSQL.
- Chưa đo lại coverage hoặc tải web public trong lượt này.

## Hồ sơ trước khi sửa (giữ để đối chiếu)


## Kết quả trước khi sửa

- Bộ thông thường `npm run test:all`: **574 Pass / 0 Fail**, gồm kiểm tra cú pháp, 480 test cũ và 94 test mở rộng.
- Bộ audit mới `npm run test:audit`: **14 test, 4 Pass / 10 Fail**, không skip hoặc cancel. Các assertion thất bại tái hiện 9 vấn đề kỹ thuật và 1 kỳ vọng streak cần xác nhận nghiệp vụ.
- Tổng hai lượt: 588 lần kiểm thử, 578 Pass / 10 Fail. Đây không phải bằng chứng ứng dụng không còn lỗi ngoài phạm vi đã thử.
- Audit dùng HTTP thật tới server local cô lập, SQLite in-memory và trạng thái phòng trong RAM test. Không chạy request khai thác vào web deploy hoặc DB thật. Không gọi AI thật.
- Bộ audit nằm riêng tại `tests/integration/system-audit.integration.test.js`; **chưa nằm trong `test:all`**. Do đó test:all vẫn có thể xanh trong khi audit đỏ. Chưa sửa code sản phẩm trong lượt audit này.

## Các vấn đề đã tái hiện trước khi sửa

### AUD-03 — Cao: API lịch sử trả nội dung và đáp án của đề riêng tư cho tài khoản khác

- Điều kiện: biết hoặc đoán được ID đề riêng tư của giáo viên khác.
- Tái hiện: đăng nhập tài khoản không sở hữu đề, gọi `POST /api/history` với `quizId` của đề đó và một lựa chọn thử.
- Thực tế: HTTP 200; `historyItem.details` chứa `questionText`, toàn bộ lựa chọn và `correctChoice: 1`, `correctChoices: [1]` của đề test.
- Mong đợi: từ chối truy cập đề riêng tư không thuộc quyền tài khoản; không trả nội dung/đáp án qua nhánh ghi lịch sử.
- Vị trí: `src/server.js:914` gọi `getQuizById(... internal: true, includeCorrect: true ...)`. `src/db/index.js:397` bỏ kiểm tra sở hữu khi `internal` được bật.
- Hướng xử lý: không dùng quyền đọc nội bộ cho truy vấn do client chọn ID; kiểm tra quyền làm bài/xem đề độc lập trước khi chấm và trả lịch sử.

### AUD-01 — Cao: Thí sinh có thể kết thúc cả phòng từ kết quả câu đầu

- Điều kiện: thí sinh có playerId/token hợp lệ của chính mình; phòng có 3 câu, host đang hiện kết quả câu 1.
- Tái hiện: thí sinh gửi `POST /api/history` kèm PIN và thông tin người chơi của mình.
- Thực tế: HTTP 200, phòng chuyển thành `finished` ngay tại `currentQ: 0`.
- Vị trí: `src/server.js:762`, điều kiện cho kết thúc là câu cuối **hoặc bất kỳ** `phase === 'result'`.
- Hướng xử lý: endpoint lưu lịch sử của thí sinh chỉ ghi nhận kết quả đã được kết thúc hợp lệ; không có quyền điều khiển kết thúc cả phòng.

### AUD-02 — Cao: Nhận điểm người khác khi phòng đã bị loại khỏi RAM

- Điều kiện: phòng đã lưu trữ trong DB nhưng không còn trong activeRooms; tài khoản khác biết PIN và ID/nickname người chơi.
- Tái hiện: tài khoản khác gửi `POST /api/history` với PIN và ID/nickname của người chơi, không gửi playerToken.
- Thực tế: HTTP 200; lịch sử tài khoản khác xuất hiện bài thi với **100 điểm** của người chơi test.
- Vị trí: `src/server.js:856` tìm candidate bằng ID/nickname client cung cấp, không xác thực ràng buộc tài khoản/token như nhánh phòng active.
- Hướng xử lý: lưu danh tính tài khoản gắn với người chơi vào dữ liệu lưu trữ và xác minh quyền ở cả nhánh active lẫn archived. Không dùng nickname làm bằng chứng danh tính.

### AUD-06 — Cao về tính nhất quán: Phòng đã lưu vẫn có thể mở lại và nhận điểm mới

- Tái hiện: host kết thúc/lưu phòng, rồi gọi `/advance` về câu 1, thí sinh nộp đáp án.
- Thực tế: advance HTTP 200; phòng `started`, `isArchived: true`, đáp án mới vẫn được nhận. Bản lưu cũ không được cập nhật qua đường lưu trữ thông thường vì đã đánh dấu archived.
- Vị trí: `src/rooms/manager.js:474`, `advanceQuestion` không chặn trạng thái kết thúc trước khi đổi status về started.
- Hướng xử lý: coi finished/archived là trạng thái cuối. Nếu cần thi lại, tạo phiên mới với mã phiên và đáp án độc lập.

### AUD-04 — Trung bình: Sao chép đề làm thay đổi chủ sở hữu metadata câu gốc

- Tái hiện: giáo viên A xuất bản đề chứa câu ID cố định; B lưu bản sao vào kho cá nhân.
- Thực tế: dòng questions của câu gốc vẫn có `owner_id: audit_host` nhưng `owner_user_id` đổi từ **1 sang 3** (tài khoản sao chép).
- Vị trí: `src/db/index.js:531` upsert question theo ID dùng chung và ghi đè owner_user_id.
- Giới hạn: test xác nhận hỏng metadata sở hữu; không khẳng định nội dung đề gốc bị ghi đè ngay. Mapping quiz đang giữ phiên bản nội dung riêng nên BIZ-11 trước đó vẫn xanh.
- Hướng xử lý: bản sao dùng ID câu mới hoặc tham chiếu bất biến mà không đổi chủ câu gốc; đồng bộ rõ owner_id và owner_user_id.

### AUD-05 — Trung bình: Phòng đã kết thúc vẫn cấp token cho thí sinh mới

- Tái hiện: lưu trữ phòng rồi gọi `/join` bằng nickname mới khi phòng còn trong RAM.
- Thực tế: HTTP 200, success true, trả phòng có status finished và cấp danh tính người chơi mới.
- Vị trí: `src/rooms/manager.js:340`, addPlayer không kiểm tra trạng thái cuối.
- Hướng xử lý: phân biệt reconnect/xem kết quả với tham gia thi mới; không thêm candidate mới vào phiên đã chốt kết quả.

### AUD-07 — Trung bình: Mảng câu hỏi `[null]` vượt kiểm tra rồi lưu thành đề rỗng

- Tái hiện: `POST /api/storage/private` với tiêu đề hợp lệ và `questions: [null]`.
- Thực tế: HTTP 200, kho cá nhân chứa đề có **0 câu hỏi**. API kiểm tra độ dài mảng gốc, DB lọc null sau đó.
- Vị trí: `src/server.js:1152`, phần lọc trong saveQuiz ở `src/db/index.js`.
- Hướng xử lý: chuẩn hóa và validate từng câu trước transaction; yêu cầu còn ít nhất một câu hợp lệ, không âm thầm lọc rồi lưu đề rỗng.

### AUD-08 — Trung bình: API tạo được phòng không có câu hỏi

- Tái hiện: `POST /api/rooms` với tên hợp lệ và `questions: []`.
- Thực tế: HTTP 200, success true, phòng có questions length 0 dù giao diện tạo phòng đã chặn trường hợp này.
- Vị trí: nhánh tạo exam trong `src/server.js:1500` và createRoom.
- Hướng xử lý: kiểm tra đề có câu hỏi hợp lệ ngay tại API, dùng chung chuẩn validation với lưu đề.

### AUD-10 — Thấp: ID người chơi là tên thuộc tính kế thừa không thể nộp lần đầu

- Tái hiện: join với `id: '__proto__'` được API chấp nhận; gửi đáp án đầu tiên với token vừa cấp.
- Thực tế: báo `duplicate: true`, trong khi map đáp án chưa có bản ghi nào.
- Vị trí: `src/rooms/manager.js:569`, dùng `room.answers[qIdx][player.id]` trên object thường để kiểm tra tồn tại.
- Hướng xử lý: ID do server sinh/validate; map không có prototype hoặc Map; kiểm tra thuộc tính sở hữu thật. Đây là lỗi va chạm tên thuộc tính, không phải bằng chứng đã khai thác prototype pollution.

## AUD-09 — Quy tắc đã duyệt: Bỏ câu làm đứt streak

- Thử đúng câu 1 → bỏ qua câu 2 đến hết giờ → đúng câu 3.
- Thực tế: câu 3 có streak **2**, được **110 điểm** khi trả lời nhanh; hệ thống chỉ reset streak khi nhận đáp án sai, không reset khi không trả lời.
- Test giả định streak là số câu đúng liên tiếp không bỏ sót nên đang đỏ. Nếu nghiệp vụ chỉ yêu cầu các *lần nộp đúng liên tiếp*, hành vi này có thể hợp lệ; chưa kết luận đây là lỗi sản phẩm bắt buộc sửa.

## Các kiểm tra bảo vệ đã qua

- AUD-C01: thí sinh/tài khoản khác không thể gọi advance hoặc kick với quyền host.
- AUD-C02: quá hạn theo đồng hồ server thì bị từ chối, dù client khai responseTimeMs = 0.
- AUD-C03: token người chơi sai không nộp được và không đọc được kết quả cá nhân.
- AUD-C04: nộp trùng giữ đáp án đầu, không cộng điểm lần hai.

## Thứ tự xử lý đã thực hiện

1. Sửa ba nhánh phân quyền/lifecycle trong API history: AUD-03, AUD-01, AUD-02.
2. Khóa trạng thái cuối và quyền tham gia lại: AUD-06, AUD-05.
3. Bảo toàn sở hữu câu gốc khi sao chép: AUD-04.
4. Chuẩn validation và map/ID: AUD-07, AUD-08, AUD-10.
5. Chốt nghiệp vụ streak trước khi thay AUD-09.

Các điểm chưa kết luận từ lượt này: đồng bộ nhiều instance Cloud Run, rollback/locking PostgreSQL thật, chi phí/tải production, và xử lý session giữa nhiều instance. Cần môi trường triển khai để kiểm chứng, không suy ra từ SQLite hoặc test local.
