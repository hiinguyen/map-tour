import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ExcelJS from 'exceljs';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const PROFILE_A_PATH = path.join(THIS_DIR, 'profileA.synthetic.xlsx');
const PROFILE_B_PATH = path.join(THIS_DIR, 'profileB.synthetic.xlsx');

async function buildProfileAFixture(): Promise<void> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'WP 3.4.6 Synthetic Fixture Generator';
  wb.created = new Date('2026-12-10T00:00:00.000Z');

  const ws = wb.addWorksheet('Kiến trúc công trình');

  // Row 1: synthetic banner note
  ws.getCell('E1').value = 'Dữ liệu tổng hợp (SYNTHETIC) — mô phỏng cấu trúc Profile A';

  // Row 2: Profile A header
  ws.getCell('A2').value = 'Hạng mục';
  ws.getCell('B2').value = 'Tiểu mục';
  ws.getCell('C2').value = 'text (kèm video thuyết minh)';
  ws.getCell('D2').value = 'Ảnh';
  ws.getCell('E2').value = 'Ảnh';
  ws.getCell('F2').value = 'text';

  // Rows 3..6: Giới thiệu chung (GT), merges A3:A6, B5:B6, C5:C6, F3:F6
  ws.getCell('A3').value = 'Giới thiệu chung';
  ws.getCell('C3').value = 'Câu hỏi khảo sát tổng hợp: Công trình nằm ở vị trí nào trong làng?';
  ws.getCell('C4').value = 'Câu hỏi khảo sát tổng hợp: Công trình được khởi dựng vào giai đoạn nào?';
  ws.getCell('B5').value = 'Tổng quan di tích';
  ws.getCell('C5').value = 'Câu hỏi khảo sát tổng hợp: Giá trị nổi bật và bối cảnh lịch sử là gì?';
  ws.getCell('E5').value = 'https://drive.google.com/file/d/SYNTHETIC_05/view?usp=sharing';
  ws.getCell('E6').value = 'https://drive.google.com/open?id=SYNTHETIC_06';
  ws.getCell('F3').value =
    'Dữ liệu tổng hợp: Đình mẫu An Hòa nằm giữa không gian trung tâm làng.\nCông trình mang bố cục chữ Đinh truyền thống, có sân gạch rộng và hồ bán nguyệt phía trước.';

  ws.mergeCells('A3:A6');
  ws.mergeCells('B5:B6');
  ws.mergeCells('C5:C6');
  ws.mergeCells('F3:F6');

  // Rows 7..13: Khuôn viên công trình (KV), merges A7:A13, B7:C13
  ws.getCell('A7').value = 'Khuôn viên công trình';
  ws.getCell('B7').value = 'Hướng dẫn khảo sát tổng hợp: Mô tả trục cảnh quan, cổng, tường bao và sân.';
  ws.getCell('D7').value = 'x';
  // Filename cell with hidden hyperlink at E7
  ws.getCell('E7').value = {
    text: 'Khuon vien san dinh tong hop.jpg',
    hyperlink: 'https://drive.google.com/file/d/SYNTHETIC_07/view',
  };
  ws.getCell('F7').value = 'Dữ liệu tổng hợp: Khuôn viên lát gạch Bát Tràng, bao quanh bởi tường gạch thấp.';

  ws.getCell('E8').value = 'https://drive.google.com/file/d/SYNTHETIC_08/view';
  ws.getCell('F8').value = 'Cổng tam quan phía trước sân';

  ws.getCell('E9').value = 'https://drive.google.com/file/d/SYNTHETIC_09/view';
  ws.getCell('F9').value = 'Bản vẽ khuôn viên tổng thể';

  ws.getCell('E10').value = 'https://drive.google.com/file/d/SYNTHETIC_10/view';
  ws.getCell('F10').value = 'Góc sân phía đông';

  ws.getCell('E11').value = 'https://drive.google.com/file/d/SYNTHETIC_11/view';
  ws.getCell('F11').value = 'Cây cổ thụ bên tả vu';

  ws.getCell('E12').value = 'https://drive.google.com/file/d/SYNTHETIC_12/view';
  ws.getCell('F12').value = 'Bức bình phong tiền sân';

  ws.getCell('E13').value = 'https://drive.google.com/file/d/SYNTHETIC_13/view';
  ws.getCell('F13').value = 'Trục lối đi dẫn vào đại bái';

  ws.mergeCells('A7:A13');
  ws.mergeCells('B7:C13');

  // Rows 14..18: Công trình (CT), merge A14:A18
  ws.getCell('A14').value = 'Công trình';
  ws.getCell('B14').value = 'Mái';
  ws.getCell('C14').value = 'Câu hỏi khảo sát tổng hợp: Kết cấu mái, độ dốc và vật liệu lợp?';
  // Same Drive ID as E5 (SYNTHETIC_05) to test deduplication (1 asset, 2 links)
  ws.getCell('E14').value = 'https://drive.google.com/file/d/SYNTHETIC_05/view';
  ws.getCell('F14').value =
    'Dữ liệu tổng hợp: Mái bốn góc đao cong, cao khoảng 5,9m tính từ nền sân.\nLợp ngói mũi hài cổ truyền, bờ nóc đắp gờ chỉ đơn giản.';

  ws.getCell('B15').value = 'Bộ khung kết cấu, Cột';
  ws.getCell('C15').value = 'Câu hỏi khảo sát tổng hợp: Hệ vì kèo và hàng cột cái bố trí ra sao?';
  ws.getCell('E15').value = 'https://drive.google.com/file/d/SYNTHETIC_15/view';
  ws.getCell('F15').value = 'Vì kèo gỗ lim kiểu chồng rường giá chiêng';

  ws.getCell('B16').value = 'Hiên, tam cấp';
  ws.getCell('C16').value = 'Câu hỏi khảo sát tổng hợp: Hiên trước và bậc tam cấp làm bằng gì?';
  ws.getCell('E16').value = 'https://drive.google.com/file/d/SYNTHETIC_16/view';
  ws.getCell('F16').value = 'Bậc tam cấp đá xanh nguyên khối';

  // Missing media flags without URL at D17/D18
  ws.getCell('D17').value = 'x';
  ws.getCell('F17').value = 'Bản vẽ mặt bằng (chờ tư liệu)';

  ws.getCell('D18').value = 'x';
  ws.getCell('F18').value = 'Bản vẽ mặt cắt (chờ tư liệu)';

  ws.mergeCells('A14:A18');

  // Row 19..20: Không gian bên trong (KG), 3-URL multi-line cell at E19
  ws.getCell('A19').value = 'Không gian bên trong';
  ws.getCell('C19').value = 'Câu hỏi khảo sát tổng hợp: Bố trí gian thờ và hệ cửa bức bàn ra sao?';
  ws.getCell('E19').value = [
    'https://drive.google.com/file/d/SYNTHETIC_19A/view',
    'https://drive.google.com/open?id=SYNTHETIC_19B',
    'https://drive.google.com/file/d/SYNTHETIC_19C/view?usp=sharing',
  ].join('\n');
  ws.getCell('F19').value =
    'Dữ liệu tổng hợp: Không gian nội thất gồm ba gian hai chái thông thoáng.\nÁnh sáng tự nhiên đi qua hệ cửa bức bàn gỗ.';

  ws.getCell('E20').value = 'https://drive.google.com/file/d/SYNTHETIC_20/view';
  ws.getCell('F20').value = 'Gian giữa bày hương án gỗ sơn son';

  // Row 21..22: Chi tiết (CTI)
  ws.getCell('A21').value = 'Chi tiết';
  ws.getCell('B21').value = 'Đầu đao góc mái';
  ws.getCell('E21').value = 'https://drive.google.com/file/d/SYNTHETIC_21/view';
  ws.getCell('F21').value = 'Chạm nổi họa tiết mây cuộn tổng hợp';

  ws.getCell('B22').value = 'Bức cốn chạm khắc';
  ws.getCell('E22').value = 'https://drive.google.com/file/d/SYNTHETIC_22/view';
  ws.getCell('F22').value = 'Đề tài lá lật cách điệu tổng hợp';

  await wb.xlsx.writeFile(PROFILE_A_PATH);
}

async function buildProfileBFixture(): Promise<void> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'WP 3.4.6 Synthetic Fixture Generator';
  wb.created = new Date('2026-12-10T00:00:00.000Z');

  const ws = wb.addWorksheet('Công trình mẫu B');

  // Row 1: 3-column Profile B header
  ws.getCell('A1').value = 'Hạng mục';
  ws.getCell('B1').value = 'Ảnh';
  ws.getCell('C1').value = 'Mô tả';

  // Row 2: Cover photo -> role 'cover' on GT
  ws.getCell('A2').value = 'Ảnh đại diện';
  ws.getCell('B2').value = 'https://drive.google.com/file/d/SYNTHETIC_B01/view';
  ws.getCell('C2').value = 'Dữ liệu tổng hợp (SYNTHETIC) — Ảnh mặt tiền công trình mẫu B';

  // Row 3..4: Giá trị văn hoá lịch sử -> maps to GT; first desc = narrative, second desc = caption
  ws.getCell('A3').value = 'Giá trị văn hoá lịch sử';
  ws.getCell('B3').value = 'https://drive.google.com/file/d/SYNTHETIC_B02/view';
  ws.getCell('C3').value =
    'Dữ liệu tổng hợp: Công trình gắn với sinh hoạt cộng đồng truyền thống của làng mẫu.\nBố cục giữ nguyên nhiều chi tiết mộc chạm khắc tinh tế.';

  ws.getCell('B4').value = 'https://drive.google.com/open?id=SYNTHETIC_B03';
  ws.getCell('C4').value = 'Góc chụp ban thờ và hoành phi tổng hợp';

  // Row 5: Empty row ("Niên đại" with no image and no description) -> issue empty_row
  ws.getCell('A5').value = 'Niên đại';

  // Row 6..7: Khuôn viên công trình with duplicate Drive ID across two rows
  ws.getCell('A6').value = 'Khuôn viên công trình';
  ws.getCell('B6').value = 'https://drive.google.com/file/d/SYNTHETIC_B04/view';
  ws.getCell('C6').value = 'Dữ liệu tổng hợp: Sân trước rộng khoảng 12,5m lát gạch cổ.';

  ws.getCell('B7').value = 'https://drive.google.com/open?id=SYNTHETIC_B04';
  ws.getCell('C7').value = 'Góc nhìn chéo dùng lại cùng mã Drive';

  // Row 8: Công trình with multi-URL cell
  ws.getCell('A8').value = 'Công trình';
  ws.getCell('B8').value = [
    'https://drive.google.com/file/d/SYNTHETIC_B05/view',
    'https://drive.google.com/file/d/SYNTHETIC_B06/view',
  ].join('\n');
  ws.getCell('C8').value = 'Dữ liệu tổng hợp: Khối đại bái mái cong cao khoảng 5,9m.';

  // Row 9: Unknown group label -> section_type 'other' + unknown_group issue
  ws.getCell('A9').value = 'Hạng mục phụ chưa phân loại';
  ws.getCell('B9').value = 'https://drive.google.com/file/d/SYNTHETIC_B07/view';
  ws.getCell('C9').value = 'Dữ liệu tổng hợp: Tư liệu bổ sung ngoài bảng mã chuẩn.';

  await wb.xlsx.writeFile(PROFILE_B_PATH);
}

async function main(): Promise<void> {
  await buildProfileAFixture();
  await buildProfileBFixture();
  console.log('Generated synthetic fixtures:');
  console.log(' -', PROFILE_A_PATH);
  console.log(' -', PROFILE_B_PATH);
}

void main();
