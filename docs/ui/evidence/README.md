# Ảnh minh chứng giao diện — Module 4.1

Thư mục này trong nhánh PR chỉ giữ **bộ tiêu biểu**: màn hình máy tính 1440 px và điện thoại 375 px của các thay đổi cuối cùng. Bộ đầy đủ có khoảng 42 MB.

| Thư mục | Nội dung |
|---|---|
| `AT-41-18/` | Khung chọn danh mục tài nguyên (CR-02), cột và bộ lọc danh mục ở danh sách |
| `AT-41-19/` | Lựa chọn "Không rõ" phía người dân; thông báo chặn duyệt phía quản trị |
| `AT-41-20/` | Luồng đóng góp không còn mã tiếp tục: trang đóng góp, bắt đầu, điền, gửi thành công, phiên kết thúc |
| `AT-41-21/root-cause/` | So sánh font: nguyên nhân dấu thanh bị tách (Playfair Display) |
| `AT-41-21/before/`, `after/` | Trước và sau khi đổi font tiêu đề (`after/` gồm ảnh 1440 và 375 cùng bảng thử dấu) |
| `AT-41-22/` | Khung quyết định duyệt của hồ sơ người dân (không còn "Trả lại") |
| `AT-41-25/` | Ô số và đơn vị cùng một hàng trên di động; lựa chọn viết hoa chữ đầu (1440, 390, 320) |
| `AT-41-24/` | Trang đóng góp và trang bắt đầu sau khi bỏ thời gian dự kiến |
| `AT-41-23/before/`, `after/` | Bỏ ghi chú kỹ thuật khỏi giao diện: phần "Người cung cấp thông tin" (đủ 5 cỡ màn hình), một phần của mỗi biểu mẫu, màn quản trị (1440 và 375) |

## Tạo lại bộ đầy đủ

```bash
E2E_WRITE_EVIDENCE=1 npm --prefix map-tour run e2e
```

Lệnh này ghi lại mọi thư mục `AT-41-*` mà các spec Playwright tạo ra: `AT-41-11`, `12`, `15`, `16`, `18`–`25`. Spec `typography.spec.ts` chụp đủ 6 cỡ màn hình: 1440, 1280, 768, 390, 375 và 320.

Tài liệu trong `docs/module-4.1/` có nhắc tới một số thư mục không có trong PR: `AT-41-11`, `12`, `13`, `15`, `16`, `G4-regression`. Đó là các bộ của những vòng nghiệm thu trước. Bản gốc được lưu ở nhánh làm việc nội bộ; các thư mục do spec tạo ra thì tái tạo được bằng lệnh trên.
