# Module 4.1 — Requirements Baseline (4.1-G0 / 4.1-G1)

Công việc 4.1 – Xây dựng mô-đun cho phép người dùng cung cấp thông tin về di sản văn hóa
vật thể, phi vật thể, cảnh quan và sản phẩm làng nghề.

Tài liệu do Claude Coordinator (ORCA v3.5) lập. Trạng thái yêu cầu dùng đúng bộ nhãn
ORCA §3: CONFIRMED / PROPOSED / OPEN / ASSUMPTION / OUT-OF-SCOPE.

## 1. Nguồn (SOURCE-CONFIRMED)

Năm khung dữ liệu Excel do Human cung cấp tại `<main checkout>/model 4.1/` (không commit
vào repo — repo public). Bản kê ô nguồn đầy đủ: `source-inventory.json` (778 ô có nội dung,
sinh bằng `tools/extract_inventory.py`, kèm SHA-256 từng file).

| Mã | formKey | File | Sheet | Ô có nội dung | Ghi chú cấu trúc |
|---|---|---|---|---|---|
| 4.1.1 | `kien_truc` | `261119 Khung dữ liệu.xlsx` | `Sheet1` | 428 | Cột A = khía cạnh Nara, B = câu hỏi, C..P = lựa chọn. Tên file không có mã 4.1.1; nội dung (khía cạnh Nara, công trình kiến trúc) xác nhận đây là 4.1.1. Hàng 16, 18, 32, 84 thiếu cột A (kế thừa khía cạnh hàng trên). Hàng 35, 39, 48 trống. |
| 4.1.2 | `my_thuat` | `4.1.2_Khung du lieu Mỹ thuật làng truyền thống.xlsx` | `Gán mã đối tượng` | 47 | Bảng 01. Cột E (loại hình) gộp ô theo nhóm → quan hệ cha-con với cột F (loại hình chi tiết). G..L là thang đánh giá dạng chuỗi "A/ B/ C". |
| 4.1.3 | `phi_vat_the` | `4.1.3 _ Khung đánh giá_ phi vật thể.xlsx` | `Khung DSVH Phi vật thể` | 89 | Ma trận: hàng 3 = nhóm tiêu chí, hàng 4 = câu hỏi, hàng 5 = mức lựa chọn, hàng 6 = yêu cầu minh chứng; cột A/B hàng 7–23 = loại hình di sản (2 cấp). Ô X4 không có hàng 5 (lựa chọn nằm trong câu hỏi). Ô X4 có 1 ghi chú biên tập nội bộ (đã ẩn tên): đề nghị chuyên gia Quy hoạch–Kiến trúc chuẩn hoá cách diễn đạt câu hỏi sức chứa. |
| 4.1.4 | `canh_quan` | `4.1.4_ khung dữ liệu tổ hợp cảnh quan 20261007.xlsx` | `Sheet1` | 116 | A = nhóm đối tượng, B = tiêu chí, C..F = chỉ báo / thuộc tính (Có/không, Địa điểm, Xếp hạng, Ảnh). Nhiều mục cần địa điểm + ảnh. |
| 4.1.5 | `san_pham` | `4.1.5_Khung dữ liệu sản phẩm.xlsx` | `Sheet1` | 98 | Hàng 2 = tiêu chí, hàng 3 = thuộc tính, hàng 4–8 = các mức. Q2 ghi "tối đa 7 điểm" nhưng không có công thức chấm. |

Không có data-validation list, hình nhúng hay công thức trong cả 5 file — mọi lựa chọn
được suy ra từ nội dung ô.

## 2. Phân tích hiện trạng (Existing Architecture, Gap Analysis)

| Thành phần hiện có | Đánh giá | Tái sử dụng cho 4.1 |
|---|---|---|
| React 18 + Vite + react-router 6, trang `/admin/*` lazy-load, `AdminNav`, `AdminKeyGate`, CSS `admin-*` | Ổn định | Thêm trang `/admin/surveys*` cùng khuôn |
| Express 4 + `pg` + `requireAdminKey` (khoá chia sẻ `x-admin-key`) | Cơ chế quyền duy nhất; **không có tài khoản người dùng / vai trò** | Mọi API 4.1 đặt sau `requireAdminKey` |
| `genericAdmin` (định nghĩa trường từ server, client render động) | Mẫu "schema từ server" đã có | 4.1 dùng cùng ý tưởng: server phát định nghĩa form, client render |
| Upload ảnh bằng `multer` (lọc theo mimetype, tên UUID) vào `UPLOADS_DIR`, phục vụ **công khai** qua `/api/uploads` | Không phù hợp cho minh chứng nội bộ | 4.1 lưu file vào thư mục **riêng, không public**; chỉ đọc qua API có khoá |
| Bảng `media` (đa hình `owner_entity_type`) | Phù hợp | Mở rộng CHECK để thêm `survey_records`, kind `tai_lieu` |
| Bảng `heritage_buildings`, `heritage_building_technical_details`, `decorative_art_items`, `intangible_heritage_items`, `craft_products(_internal)`, `sites`, `villages` | Là dữ liệu **đã công bố/biên tập**, phục vụ trang công khai; số cột ít hơn nhiều so với khung 4.1 (vd. 4.1.1 có ~95 câu hỏi, `heritage_buildings` có 14 cột) | **Không ghi trực tiếp**. Hồ sơ 4.1 chỉ *liên kết* (FK tuỳ chọn) tới các bản ghi này |
| MapLibre + PMTiles (`createBasemapStyle`) | Ổn định | Tái dùng cho trường chọn vị trí (không dựng lại GIS) |
| Vitest (chỉ test hàm thuần, mock DB) | Không có test DB thật | Bổ sung PostgreSQL nhúng (`embedded-postgres`) cho integration test cô lập |
| Docker / Postgres local | **Không có trên máy dev** (WSL không có docker) | Dùng `embedded-postgres` cho test & dev local |

**Kết luận gap:** chưa có chức năng 4.1 nào. Không có quy trình nháp/gửi, không có lưu
câu trả lời khảo sát chi tiết. Bảng hiện có là dữ liệu đã biên tập nên không được để
người nhập khảo sát ghi đè → cần bảng hồ sơ khảo sát riêng (xem ARCHITECTURE.md §2).

## 3. Yêu cầu chức năng & RTM

Trạng thái triển khai (cột cuối) được cập nhật ở 4.1-G6 theo bằng chứng thực tế.

| ID | Yêu cầu | Nguồn | Trạng thái YC | Thiết kế / Test |
|---|---|---|---|---|
| FR-01 | Xem danh sách hồ sơ khảo sát, lọc theo nhóm, làng, trạng thái | Human §3.1 | CONFIRMED | `GET /admin/surveys`; trang `/admin/surveys` |
| FR-02 | Tạo hồ sơ mới (chọn nhóm 4.1.x, làng, tiêu đề) | Human §3.1 | CONFIRMED | `POST /admin/surveys` |
| FR-03 | Nhập thông tin theo từng nhóm 4.1.1–4.1.5, chia mục theo nguồn | Human §3.1–3.6 | CONFIRMED | Định nghĩa form phía server; render động |
| FR-04 | Lưu bản nháp (cho phép thiếu trường) | Human §3.1 | CONFIRMED | `PUT /admin/surveys/:id` (chế độ draft) |
| FR-05 | Tiếp tục chỉnh sửa hồ sơ nháp; chống ghi đè đồng thời | Human §3.1 | CONFIRMED / chống ghi đè: PROPOSED | `revision` + 409 khi lệch |
| FR-06 | Xem lại toàn bộ trước khi gửi | Human §3.1 | CONFIRMED | Bước "Xem lại & gửi" |
| FR-07 | Gửi hồ sơ: kiểm tra đầy đủ, chuyển `draft → submitted`, **không tự công bố** | Human §3.1, §5 | CONFIRMED | `POST /admin/surveys/:id/submit` |
| FR-08 | Xem chi tiết hồ sơ (cả hồ sơ đã gửi) | Human §3.1 | CONFIRMED | `GET /admin/surveys/:id`; chế độ chỉ đọc |
| FR-09 | Hiển thị trạng thái và lỗi validation theo từng trường | Human §3.1 | CONFIRMED | Lỗi `{field, code, message}` |
| FR-10 | Liên kết hồ sơ với làng (bắt buộc) và đối tượng hiện có (công trình, điểm, DSPVT, sản phẩm – tuỳ chọn, cùng làng) | Human §3.1 | CONFIRMED | FK + kiểm tra cùng làng |
| FR-11 | Nhập vị trí & đánh dấu bản đồ khi nguồn yêu cầu; nhiều vị trí khi cần | 4.1.1 B8; 4.1.2 D6; 4.1.4 cột "Địa điểm"; Human §3.5 | CONFIRMED | Kiểu `geo_point` / `geo_points` |
| FR-12 | Đính kèm ảnh / tài liệu / minh chứng; giới hạn số lượng theo nguồn (4.1.2: tối đa 4 ảnh) | Human §3.1, 4.1.2 C6, 4.1.3 hàng 6, 4.1.5 C3/H3 | CONFIRMED | Kiểu `images` / `documents`; upload riêng tư |
| FR-13 | Trạng thái loading / empty / error / validation / save failure | Human §3.1 | CONFIRMED | UI states + E2E |
| FR-14 | Trường phụ thuộc chỉ hiện/yêu cầu khi phù hợp; giá trị của trường bị ẩn không được lưu | Human §3.2 | CONFIRMED | `visibleWhen`; server bỏ giá trị trường ẩn |
| FR-15 | Lựa chọn một / nhiều theo ý nghĩa câu hỏi; lựa chọn "Khác" kèm ô ghi rõ | Human §3.2 | CONFIRMED | `single` / `multi` + `allowsDetail` |
| FR-16 | 4.1.2: loại hình – loại hình chi tiết có quan hệ cha-con | 4.1.2 E/F (ô gộp) | CONFIRMED | Lựa chọn con lọc theo cha; server kiểm tra cặp hợp lệ |
| FR-17 | 4.1.3: chọn loại hình DSPVT (2 cấp), nhập mô tả, cộng đồng, nghệ nhân, truyền dạy, trải nghiệm, môi trường, liên kết điểm tham quan, minh chứng | 4.1.3 | CONFIRMED | — |
| FR-18 | 4.1.4: không gian làng, thành phần cảnh quan, tổ hợp đặc trưng; mỗi thành phần có thể có nhiều vị trí | 4.1.4, Human §3.5 | CONFIRMED | `geo_points` |
| FR-19 | 4.1.5: tách **số liệu gốc** (raw) và **mức phân loại** của Excel | Human §3.6 | CONFIRMED | Cặp trường raw + level |
| FR-20 | Không tự tính điểm tổng hợp / thang điểm | Human §3.4, §3.6 | CONFIRMED | Không có trường tính điểm |
| FR-21 | Mọi ô nguồn được ánh xạ vào trường/lựa chọn hoặc được ghi lý do không phải trường | Human §2 | CONFIRMED | Test coverage tự động trên `source-inventory.json`; `SOURCE_FIELD_MAPPING.md` sinh tự động |

## 4. Yêu cầu phi chức năng & bảo mật

| ID | Yêu cầu | Trạng thái | Thiết kế / Test |
|---|---|---|---|
| NFR-SEC-01 | Mọi API 4.1 yêu cầu khoá quản trị kiểm tra ở backend (401 nếu thiếu/sai, 503 nếu server chưa cấu hình) | CONFIRMED | `requireAdminKey`; integration test |
| NFR-SEC-02 | Không có đường ghi công khai; không ghi vào bảng dữ liệu đã công bố | CONFIRMED | Bảng riêng `survey_records` |
| NFR-SEC-03 | Hồ sơ đã gửi không tự công bố; không có endpoint công khai đọc hồ sơ | CONFIRMED | — |
| NFR-SEC-04 | Dữ liệu nhạy cảm (người cung cấp thông tin, doanh thu, số liệu kinh doanh) lưu tách `restricted_answers`; API danh sách không trả câu trả lời | CONFIRMED | Test API danh sách |
| NFR-SEC-05 | File minh chứng không nằm dưới thư mục public `/api/uploads`; chỉ tải qua API có khoá | CONFIRMED | Test: URL tĩnh không truy cập được file |
| NFR-SEC-06 | Kiểm tra upload: whitelist MIME **và** magic bytes, giới hạn dung lượng, tên file ngẫu nhiên, giới hạn số file/trường | CONFIRMED | Test upload giả mạo |
| NFR-SEC-07 | Validate kiểu, độ dài, định dạng, toạ độ WGS84, khoá trường không xác định → 400 | CONFIRMED | Unit test validator |
| NFR-SEC-08 | Hồ sơ đã gửi không sửa được qua API (409) | PROPOSED (quy tắc an toàn mặc định, xem OPEN-03) | Integration test |
| NFR-DB-01 | Migration tiến (016), chỉ mở rộng, không sửa/xoá dữ liệu cũ; kiểm chứng trên DB nhúng cô lập | CONFIRMED | Integration test migration |
| NFR-TEST-01 | Test thuần + test API trên PostgreSQL thật cô lập + E2E trình duyệt | CONFIRMED | — |
| NFR-UI-01 | Giao diện tiếng Việt, responsive 1440/1280/390, bằng chứng ảnh/video §6A | CONFIRMED | Playwright |

## 5. Quyết định còn OPEN (cần Human / nghiệp vụ)

| ID | Câu hỏi | Mặc định an toàn đang áp dụng |
|---|---|---|
| OPEN-01 | Người dân/khách công khai có được tự gửi thông tin không? Cần đăng nhập/xác thực kiểu gì? | Chỉ người giữ khoá quản trị nhập liệu. Không mở form công khai. |
| OPEN-02 | Phân quyền theo vai trò (người nhập, người duyệt, người xem dữ liệu nhạy cảm) | Repo chỉ có 1 khoá chia sẻ → chưa thể phân vai. Dữ liệu nhạy cảm tách cột để sau gắn quyền. |
| OPEN-03 | Quy trình sau khi gửi: duyệt, trả lại sửa, công bố lên trang công khai, đồng bộ vào bảng `heritage_buildings`/… | Gửi = khoá hồ sơ (chỉ đọc). Không có duyệt/công bố/đồng bộ. |
| OPEN-04 | Quy tắc xoá hồ sơ | Không có chức năng xoá hồ sơ. Chỉ gỡ được file đính kèm khi còn nháp. |
| OPEN-05 | Trường nào bắt buộc khi gửi? (Excel không đánh dấu) | Chỉ bắt buộc: tiêu đề, làng, và trường nhận dạng chính của từng nhóm (xem ARCHITECTURE §4). |
| OPEN-06 | Thang điểm / trọng số / công thức tổng hợp (4.1.3, 4.1.5 Q2 "tối đa 7 điểm") | Chỉ lưu lựa chọn, không tính điểm. |
| OPEN-07 | 4.1.1 B2 "Độ tuổi", B3 "Giới tính": khoảng tuổi và danh mục giới tính | Tuổi = số nguyên 0–120; giới tính = văn bản tự do ngắn. Lưu tách nhạy cảm. |
| OPEN-08 | 4.1.1 B13 "Cấp độ được xếp hạng": danh mục cấp | Dùng danh mục suy ra từ 4.1.4 E11 (Quốc gia đặc biệt / Quốc gia / Tỉnh) + "Khác" — DERIVED, cần xác nhận. |
| OPEN-09 | 4.1.3 X4 sức chứa: ghi chú biên tập yêu cầu chuẩn hoá câu chữ chuyên môn | Dùng nguyên văn các mức trong câu hỏi; câu chữ có thể đổi theo bản chuẩn hoá. |
| OPEN-10 | Hồ sơ có được gắn với dữ liệu thật của làng trên production không; chính sách lưu file minh chứng trên server thật | Ngoài phạm vi local; không deploy. |
| OPEN-11 | Phiên bản form: khi Excel đổi, hồ sơ cũ hiển thị theo phiên bản nào | Lưu `form_version` cùng hồ sơ; chưa có chuyển đổi phiên bản. |

## 6. Ngoài phạm vi (OUT-OF-SCOPE)

- Deploy, production DB, VPS, push/merge.
- Công bố dữ liệu khảo sát ra trang công khai; đồng bộ sang bảng đã biên tập.
- Tính điểm, xếp hạng, báo cáo tổng hợp.
- Hệ tài khoản người dùng.
