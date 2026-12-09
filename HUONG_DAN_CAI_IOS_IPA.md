# Hướng dẫn cài đặt ứng dụng Chương Mỹ GIS trên iPhone / iPad (iOS)

Do hệ điều hành Windows không cho phép chạy trình biên dịch Xcode độc quyền của Apple (Mach-O ARM64) và iOS chặn cài trực tiếp file `.ipa` chưa ký chứng chỉ Apple, bộ cài iOS được cung cấp theo **2 cách thực tế nhất**:

## Cách 1: Cài trực tiếp lên mọi máy iPhone trong 10 giây (Khuyên dùng - Không cần máy Mac, không cần Jailbreak)
- **Qua Hồ sơ cấu hình Apple (`Chuong_My_GIS_iOS_iPhone.mobileconfig`):**
  1. Gửi file `Chuong_My_GIS_iOS_iPhone.mobileconfig` sang iPhone (qua AirDrop, Zalo, Mail hoặc iCloud Drive) và mở bằng Safari/Tệp.
  2. Vào **Cài đặt (Settings) -> Đã tải về hồ sơ (Profile Downloaded) -> Cài đặt (Install)**.
  3. Biểu tượng app **Chương Mỹ GIS** sẽ xuất hiện ngay ngoài Màn hình chính iPhone và chạy toàn màn hình như ứng dụng gốc.
- **Hoặc mở trực tiếp trên Safari:** truy cập https://bando-chuongmy.netlify.app -> bấm nút **Chia sẻ (Share)** -> chọn **Thêm vào MH chính (Add to Home Screen)**.

## Cách 2: Xuất file `.ipa` gốc bằng máy chủ macOS miễn phí của GitHub (Dành cho Sideloadly / AltStore / Apple Developer)
Thư mục này đã cấu hình sẵn toàn bộ dự án **Capacitor iOS + dữ liệu GIS offline (`www/`) + GitHub Actions (`.github/workflows/build-ios-ipa.yml`)**:
1. Đẩy thư mục này lên 1 kho GitHub cá nhân (miễn phí).
2. Vào tab **Actions** trên GitHub -> bấm chạy **Build iOS IPA (Chuong My GIS)**.
3. Máy chủ macOS + Xcode của GitHub sẽ tự động biên dịch trong ~2 phút và xuất ra file **`Chuong_My_GIS_iOS_v1.0.ipa`**.
4. Dùng phần mềm **Sideloadly** hoặc **AltStore** trên Windows (đăng nhập Apple ID miễn phí của bạn) để ký và cài file `.ipa` đó vào iPhone qua cáp USB.
