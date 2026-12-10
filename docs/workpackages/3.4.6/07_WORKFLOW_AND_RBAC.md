# WP 3.4.6 — 07 Quy trình biên tập và phân quyền

## 1. Ánh xạ vai trò báo cáo → quyền IAM hiện có (ADR-07)

| Vai trò (§4.3.8) | Quyền yêu cầu (kiểm tra phía server, kèm phạm vi làng) | Hồ sơ IAM hiện có đáp ứng |
|---|---|---|
| Data Editor | `resource.C`/`resource.U` (nhập, sửa nháp, gửi duyệt) | DATA_EDITOR, OWNER |
| Media Editor | `media.C`/`media.U` (tải master, metadata, gắn link) | DATA_EDITOR, OWNER |
| Reviewer | `resource.A` (nhận duyệt, duyệt, trả lại, từ chối); `media.A` (đặt quyền khai thác `granted/restricted/denied`) | CONTENT_MODERATOR, OWNER |
| Publisher | `resource.P` | chỉ OWNER (DR-01) |
| System Admin | không có quyền nội dung mới; xem audit `audit.V` | SYSTEM_ADMIN |
| Xem quản trị | `resource.V`, `media.V` | mọi hồ sơ nội dung |

Khóa chia sẻ quản trị cũ (legacy key) **không** được dùng cho các API 3.4.6 (chỉ phiên người dùng IAM), để mọi thao tác có tác nhân thật.
Phạm vi: người có quyền giới hạn theo làng chỉ thao tác work/asset/lô thuộc làng đó; ngoài phạm vi ⇒ 404 (không lộ tồn tại).

## 2. Máy trạng thái revision

```
draft ──submit──▶ submitted ──start_review──▶ in_review ──approve──▶ approved ──publish──▶ published ──(bản mới publish)──▶ superseded
                     │                           ├──return(lý do)──▶ returned ──(tạo nháp mới từ snapshot)──▶ draft (revision_no+1)
                     └──withdraw(người gửi)──▶ draft          └──reject(lý do)──▶ rejected
```

| Chuyển | Ai | Điều kiện | Lỗi |
|---|---|---|---|
| sửa nháp | `resource.U` | chỉ khi revision mở ở `draft` | 409 `revision_locked` khi submitted/in_review |
| submit | `resource.U` | có ≥1 section; snapshot + sha256 được tạo; người submit được ghi | 409 sai trạng thái |
| withdraw | người đã submit | trạng thái `submitted` | 403 người khác |
| start_review | `resource.A` | `submitted`; người duyệt ≠ người submit ≠ người sửa cuối | 403 `self_review_forbidden` |
| approve | `resource.A` | `in_review`, cùng người đã nhận duyệt; chạy kiểm tra công bố (mục 3) ở chế độ cảnh báo | 403/409 |
| return / reject | `resource.A` | `in_review`; `reason` 3–2000 ký tự bắt buộc | 422 `reason_required` |
| publish | `resource.P` | `approved`; kiểm tra công bố (mục 3) **bắt buộc** đạt; trong một giao dịch: revision cũ `published→superseded`, mới `published`, `heritage_works.published_revision_id`, tài liệu tìm kiếm | 422 danh sách vi phạm |
| unpublish | `resource.P` | gỡ `published_revision_id` (revision giữ `published` để làm lịch sử → chuyển `superseded`), xóa tài liệu tìm kiếm | — |

Mọi chuyển trạng thái: 1 dòng `work_revision_events` + 1 `iam_audit_events` (actor, route, trước/sau, lý do).

## 3. Kiểm tra trước công bố (MM-WORKFLOW-07)
1. Mọi asset được link trong snapshot: `rights_status='granted'` **và** `availability='available'`; có `creator` hoặc `rights_holder`
   và `license`. Asset chưa đạt ⇒ vi phạm (không tự ẩn để tránh công bố thiếu im lặng; biên tập viên phải gỡ link hoặc bổ sung quyền).
2. Narrative công bố dùng `verified_text`; section có narrative nhưng chưa có `verified_text` ⇒ vi phạm.
3. Section loại `general_intro` có mệnh đề niên đại/xếp hạng ⇒ phải có `citation` (§4.3.9 "Không suy đoán").
4. `survey_prompt` không bao giờ nằm trong snapshot.
5. Geo chỉ vào snapshot khi `verification='verified'` và `display_permission='public'`.

## 4. Quyền xem media
- Công khai: derivative của asset trong snapshot đã công bố + `granted` + `available`.
- `restricted`: không có URL công khai; người có `media.V` nhận URL ký HMAC (hết hạn ≤ 300 s, gắn asset+variant+exp); hết hạn ⇒ 403.
- Master: chỉ `media.V` qua URL ký; không bao giờ qua API công khai.
