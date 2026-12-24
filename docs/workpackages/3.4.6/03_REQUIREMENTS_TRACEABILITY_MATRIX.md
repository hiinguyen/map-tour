# WP 3.4.6 — 03 Ma trận truy vết yêu cầu (RTM)

Chuỗi: **ô nguồn → yêu cầu dữ liệu → thực thể/trường → biến đổi nhập → API → UI → test → bằng chứng**.
Cột "Bằng chứng" được điền ở 11_IMPLEMENTATION_EVIDENCE sau khi từng AT PASS.

## A. Ô nguồn (sheet "Kiến trúc công trình", Phụ lục A + khảo sát thực tế)

| Ô nguồn | Yêu cầu | Thực thể.trường | Biến đổi | API | UI | Test |
|---|---|---|---|---|---|---|
| A3:A6 (gộp) "Giới thiệu chung" | MM-IMPORT-01 | work_sections(GT).title | kế thừa nhóm | /works/{id}/sections | Điều hướng "Giới thiệu chung" | T01 |
| C3, C4, C5:C6 (câu hỏi) | MM-IMPORT-06 | work_sections.survey_prompt | không công bố | — (chỉ admin) | không hiển thị công khai | T01, T13 |
| F3:F6 (gộp) mô tả Đình làng Chuông | MM-DATA-13, MM-WORKFLOW-07 | work_narratives(GT).original_text + verified_text + citation | giữ nguyên văn | /works/{id}/sections | Giới thiệu chung | T01, T06 |
| E5, E6 (URL) | MM-IMPORT-03, MM-MEDIA-04 | media_assets(external_unverified) + work_media_links(GT) | tách URL, external_key | /works/{id}/media (chỉ khi granted+available) | gallery GT | T01, T08, T10 |
| A7:A13, B7:C13 "Khuôn viên" | MM-IMPORT-01 | work_sections(KV) | kế thừa nhóm | sections | Khuôn viên | T01 |
| D7 "x", E7 "Khuôn viên sân Đình.jpg" + hyperlink | MM-IMPORT-04/05 | asset missing (filename) + asset từ hyperlink | 2 media_ref | — | ô chờ tư liệu | T04 |
| F7 | MM-DATA-09 | narrative(KV).original_text | — | sections | Khuôn viên | T01 |
| E8:E13 + F8:F13 | MM-DATA-08 | links(KV) + caption theo hàng | caption = F cùng hàng | media | gallery KV | T17, T25 |
| E9/F9 "Bản vẽ khuôn viên" | MM-MEDIA-07, MM-PUBLIC-05 | asset DRAWING (do biên tập viên xác nhận loại) | gợi ý loại từ caption "Bản vẽ" (đánh dấu cần xác nhận) | media?role=plan | viewer bản vẽ | T17 |
| A14:A18, B14–B17 "Công trình", Mái, Khung, Hiên | MM-DATA-04 | sections CT + con roof/frame/porch | tiểu mục từ B | sections | Công trình | T01 |
| F14 (số đo "khoảng 5,9m") | MM-DATA-13 | narrative(CT).original_text | không chuyển số | sections | Công trình | T06 |
| E5 = E14 (cùng Drive id) | MM-DATA-08 | 1 asset, 2 links | external_key dedup | media | 2 gallery | T25 |
| D17, F17, F18 (bản vẽ chưa link) | MM-IMPORT-04 | issue media_missing | không tạo asset available | — | thông báo thiếu tư liệu | T04, T15 |
| A19, E19 (3 URL) | MM-IMPORT-03 | 3 media_ref `E19#1..3` | tách theo dòng | media | gallery KG | T03 |
| F19 | MM-DATA-09 | narrative(KG) | — | sections | Không gian bên trong | T01 |
| E20:E22 + F20:F22 | MM-DATA-08 | links(KG) | caption theo hàng | media | gallery KG | T17 |
| A24, E24:E30 + F24:F30 | MM-DATA-05 | sections CTI + con (part_type) + links | mỗi hàng chi tiết ⇒ section con | sections/media | Chi tiết | T01, T25 |

## B. Sheet ba cột

| Nguồn | Yêu cầu | Thực thể | Test |
|---|---|---|---|
| "Đình Làng"!A:C | MM-IMPORT-02 | hồ sơ riêng (DR-02) | T02 |
| "Đền Thượng"!A:C | MM-IMPORT-02 | hồ sơ riêng | T02 |
| "Nhà ông Lê Văn Trường"!A:C | MM-IMPORT-02 | hồ sơ riêng | T02 |

## C. Yêu cầu → test (Phụ lục D)

| Test | Yêu cầu | Loại kiểm thử dự kiến |
|---|---|---|
| T01 | MM-IMPORT-01, MM-DATA-04 | unit parser + integration import |
| T02 | MM-IMPORT-02 | unit + integration |
| T03 | MM-IMPORT-03 | unit |
| T04 | MM-IMPORT-04 | unit + integration |
| T05 | MM-IMPORT-12 | unit (URL không hợp lệ/đánh dấu broken thủ công); kiểm tra mạng thật BLOCKED (ADR-03) |
| T06 | MM-IMPORT-07 | unit (byte-equal sau NFC) |
| T07 | MM-IMPORT-11 | integration |
| T08 | MM-MEDIA-05, MM-PUBLIC-02 | API integration |
| T09 | MM-MEDIA-01 | API integration |
| T10 | MM-WORKFLOW-07 | API integration |
| T11 | MM-SECURITY-02 | API integration (audit row) |
| T12 | MM-WORKFLOW-05 | API integration |
| T13 | MM-PUBLIC-02 | API integration + contract |
| T14 | MM-PUBLIC-01 | API integration + E2E |
| T15 | MM-DATA-09 | E2E |
| T16 | MM-PUBLIC-11 | E2E + axe |
| T17 | MM-PUBLIC-04 | E2E |
| T18 | MM-PUBLIC-06 | E2E |
| T19 | MM-PUBLIC-06 | E2E (ảnh panorama tổng hợp 2:1) |
| T20 | MM-PUBLIC-08 | API + E2E |
| T21 | MM-PUBLIC-06, MM-PUBLIC-10 | E2E 390px |
| T22 | MM-PUBLIC-10, MM-QUALITY-03 | E2E throttling |
| T23 | MM-PUBLIC-09 | E2E (route lỗi giả lập) |
| T24 | MM-SEARCH-01 | API integration |
| T25 | MM-DATA-08 | integration + E2E |
| T26 | MM-MEDIA-06 | API integration |
| T27 | MM-DATA-11 | API integration |
| T28 | MM-TEST-03 | integration (dump/restore + fixity) |
| T29 | MM-MEDIA-05 | API integration |
| T30 | MM-WORKFLOW-07 | integration (mặc định `pending`) |
