# Controller triển khai MiniQuiz Classroom

Workflow [MiniQuiz CI](../../.github/workflows/ci.yml) kiểm thử trên GitHub. Khi CI đạt và biến `AISTUDIO_CD_ENABLED` được bật, bước CD gọi bản controller cài tại `C:\aistudio-cd` trên runner Windows có nhãn `aistudio-cd`.

## Cài trên máy runner

1. Cài Python 3.10 trở lên và Google Chrome. Chép các tệp mã nguồn trong thư mục này vào `C:\aistudio-cd`, giữ `config.json` đang hoạt động nếu máy đã được cấu hình.
2. Chạy `setup.ps1` để tạo môi trường Python. Với máy mới, sao chép `config.example.json` thành `config.json`. Điền URL dự án AI Studio, tiêu đề dự án và nhãn tài khoản GitHub như hiển thị trong AI Studio. Giữ cấu hình thật và profile Chrome trên máy runner.
3. Chạy `.venv\Scripts\python.exe deploy.py --login` để đăng nhập Chrome riêng. Đóng cửa sổ đó rồi chạy `.venv\Scripts\python.exe deploy.py --check`. Chỉ bật `selectors_verified` sau khi xác nhận các điều khiển trên đúng dự án.
4. Đăng ký self-hosted runner Windows vào repository và gắn nhãn `aistudio-cd`. Các script bật, tắt và khởi động khi đăng nhập dùng đường dẫn cài runner `C:\actions-runner`.

Controller kiểm tra repository, nhánh, URL đang xuất bản và revision GitHub trước khi Pull hoặc Republish. Khi đổi phiên bản controller, cập nhật bản cài cục bộ từ mã đã kiểm tra. CI/CD giữ nguyên cách gọi controller cài trên máy bằng `C:\aistudio-cd\run-deploy.ps1`.
