# WP 3.4.6 Synthetic Workbook Fixtures (Dữ liệu tổng hợp)

Tất cả các tệp `.xlsx` trong thư mục này đều là **dữ liệu tổng hợp (synthetic)** phục vụ kiểm thử tự động bộ phân tích Profile A và Profile B của WP 3.4.6 (ADR-08).

- **Không chứa** bất kỳ nội dung văn bản, tên tệp thật hay URL thật nào từ workbook khảo sát thực tế.
- Mọi URL đều sử dụng định dạng giả `https://drive.google.com/file/d/SYNTHETIC_<n>/view` hoặc `https://drive.google.com/open?id=SYNTHETIC_<n>`.
- Tái tạo cấu trúc kỹ thuật của hai profile theo `docs/workpackages/3.4.6/05_IMPORT_MAPPING_AND_VALIDATION.md`:
  - `profileA.synthetic.xlsx` (sheet `Kiến trúc công trình`): các vùng ô gộp `A3:A6, A7:A13, A14:A18, B5:B6, C5:C6, B7:C13, F3:F6`; ô `E19` gồm 3 URL nhiều dòng; ô `E7` chứa tên tệp kèm hyperlink ẩn; `E5` và `E14` dùng chung một Drive ID; cờ `x` không có URL tại `D17`/`D18`; câu hỏi khảo sát ở cột `C`; văn bản tiếng Việt nhiều dòng có dấu và số đo `"khoảng 5,9m"`.
  - `profileB.synthetic.xlsx` (sheet `Công trình mẫu B`): bảng 3 cột `Hạng mục | Ảnh | Mô tả`, bao gồm `Ảnh đại diện` (`cover`), `Giá trị văn hoá lịch sử` (ánh xạ `GT`), dòng trống `Niên đại` (`empty_row`), kế thừa nhãn khi cột `A` trống, URL trùng, nhiều URL trong một ô và nhãn lạ (`unknown_group`).

## Tạo lại fixture

```bash
npx --prefix map-tour/server tsx map-tour/server/test/fixtures/wp346/build-fixtures.ts
```
