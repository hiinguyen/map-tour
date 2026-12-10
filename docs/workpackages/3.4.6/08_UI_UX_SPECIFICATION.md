# WP 3.4.6 — 08 Đặc tả UI/UX

## 1. Trang hồ sơ công trình (công khai) — `/lang/:villageSlug/cong-trinh/:workId`
Dùng `VillageLayout` và token/kiểu chữ sẵn có (kem nền, đỏ nâu, vàng đất nhấn, serif tiêu đề) — không thêm bảng màu mới.

Thứ tự khối (Bảng 44, áp dụng cả desktop):
1. **Hero**: ảnh `cover` đã công bố + caption + tên + làng + loại; không có cover ⇒ khối tiêu đề không ảnh (không dùng ảnh minh họa giả).
2. **Hành động nhanh**: "Xem bản đồ" (chỉ khi `/map` có feature), "Xem 360°" (chỉ khi có link `panorama`), "Nghe thuyết minh" (chỉ khi có audio).
   Không có dữ liệu ⇒ nút **không hiển thị** (T18, T20).
3. **Giới thiệu chung** (section GT): văn bản đã kiểm chứng + trích dẫn nguồn.
4. **Mục lục hạng mục** (SectionNavigator): tab trên desktop, accordion/thanh cuộn ngang trên mobile; bàn phím: ←/→ giữa tab, Enter mở.
5. **Album theo hạng mục** (MediaGallery): lưới thumbnail tải lười (`loading="lazy"`, `srcset` thumb/web), caption đúng section,
   chạm/nhấp mở ImageViewer toàn màn hình (pan/zoom, ←/→, Esc, vuốt trên mobile); bản vẽ (`DRAWING`) mở viewer zoom theo vùng dùng
   biến thể `large` khi phóng to.
6. **Chi tiết kiến trúc**: danh sách section con (part_type) kèm ảnh.
7. **Thông tin tham quan**: bản đồ MapLibre với marker verified; liên kết làng.
8. **Nguồn tư liệu** (SourceBadge/MetadataPanel): tác giả, chủ quyền, giấy phép của tư liệu đang hiển thị (mở rộng/thu gọn trên mobile).
9. **Liên quan**: các hồ sơ đã công bố cùng làng.

Trạng thái mỗi khối: LOADING (khung xương), EMPTY ("Tư liệu cho hạng mục này đang được bổ sung"), PARTIAL (có văn bản, thiếu ảnh — văn
bản vẫn hiển thị, T15), RESTRICTED ("Tư liệu hạn chế, không hiển thị công khai" — không lộ URL), ERROR ("Không tải được" + nút **Thử lại**
+ mã hỗ trợ = request id, T23), READY. Ảnh lỗi từng tấm ⇒ ô thay thế có nút "Tải lại ảnh".

360°: dùng `PanoramaViewer` có sẵn, chỉ khởi tạo khi người dùng bấm (tải hoãn, T22); desktop danh sách scene bên cạnh, mobile bottom sheet (T21).
Audio/video: `<audio controls>`/`<video controls>` + transcript bên dưới, nút tốc độ phát; không tự phát.

Trợ năng: alt text từ `altText` (fallback = caption, không bao giờ là tên tệp); focus rõ; vùng chạm ≥ 44px; không đặt chữ trên ảnh
thiếu tương phản; kiểm `@axe-core/playwright` nếu thêm được, nếu không kiểm thủ công có ghi chép.

## 2. Liên kết từ trang hiện có
`LandmarkDetailPage` và `HeritageListPage`: nếu tài nguyên tương ứng có hồ sơ đã công bố ⇒ thêm nút "Xem hồ sơ công trình" (DR-08). Không đổi bố cục khác.

## 3. Quản trị (`/admin/works…`, dùng AdminNav + mẫu trang 4.4)
- **Nhập**: chọn tệp, profile, sheet, làng; preview theo nhóm/section với ô nguồn, cảnh báo chất lượng; sửa ánh xạ (section, vai trò, bỏ qua); Commit/Hủy.
- **Hồ sơ**: cây section (thêm/sửa/sắp xếp), narrative (bản gốc chỉ đọc bên cạnh bản kiểm chứng + trích dẫn), link media (vai trò, caption, thứ tự), geo (nguồn, xác minh, quyền hiển thị), trạng thái revision + lịch sử.
- **Tư liệu**: danh sách asset theo trạng thái khả dụng/quyền; tải master/phiên bản; quyền khai thác (người có `media.A`).
- **Hàng đợi duyệt**: revision `submitted/in_review`; xem snapshot cạnh bản gốc; Duyệt/Trả lại/Từ chối có lý do; Công bố (người có `resource.P`) hiển thị danh sách vi phạm nếu bị chặn.
- **Chất lượng**: chỉ số MM-WORKFLOW-08.
