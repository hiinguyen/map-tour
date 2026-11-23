import type { FieldDef, FormDef } from '../formTypes.js';

const SOURCE_SHA256 = '0ba312ee4594005a8dda55138a7ac081a254971f45075c46d6b27a655a3ee512';

function religiousStructureFields(keySlug: string, label: string, row: number): FieldDef[] {
  const presentKey = `co_${keySlug}`;
  const bCell = `B${row}`;
  const cCell = `C${row}`;
  const dCell = `D${row}`;
  const eCell = `E${row}`;
  const fCell = `F${row}`;

  return [
    {
      key: presentKey,
      label,
      type: 'boolean',
      source: { cells: [bCell, cCell] },
    },
    {
      key: `dia_diem_${keySlug}`,
      label: `${label} — Địa điểm`,
      type: 'geo_points',
      source: { cells: [bCell, dCell] },
      visibleWhen: { field: presentKey, equals: true },
    },
    {
      key: `xep_hang_${keySlug}`,
      label: `${label} — Được xếp hạng di tích`,
      type: 'single',
      source: { cells: [bCell, eCell] },
      visibleWhen: { field: presentKey, equals: true },
      options: [
        {
          value: 'quoc_gia_dac_biet',
          label: 'cấp Quốc gia đặc biệt',
          displayLabel: 'Cấp Quốc gia đặc biệt',
          source: { cells: [eCell] },
        },
        {
          value: 'quoc_gia',
          label: 'cấp quốc gia',
          displayLabel: 'Cấp quốc gia',
          source: { cells: [eCell] },
        },
        {
          value: 'cap_tinh',
          label: 'cấp tỉnh',
          displayLabel: 'Cấp tỉnh',
          source: { cells: [eCell] },
        },
      ],
    },
    {
      key: `anh_${keySlug}`,
      label: `${label} — Ảnh`,
      type: 'images',
      source: { cells: [bCell, fCell] },
      maxItems: 10,
      visibleWhen: { field: presentKey, equals: true },
    },
  ];
}

function communityStructureFields(keySlug: string, label: string, row: number): FieldDef[] {
  const presentKey = `co_${keySlug}`;
  const bCell = `B${row}`;
  const cCell = `C${row}`;
  const dCell = `D${row}`;
  const eCell = `E${row}`;

  return [
    {
      key: presentKey,
      label,
      type: 'boolean',
      source: { cells: [bCell, cCell] },
    },
    {
      key: `dia_diem_${keySlug}`,
      label: `${label} — Địa điểm`,
      type: 'geo_points',
      source: { cells: [bCell, dCell] },
      visibleWhen: { field: presentKey, equals: true },
    },
    {
      key: `anh_${keySlug}`,
      label: `${label} — Ảnh`,
      type: 'images',
      source: { cells: [bCell, eCell] },
      maxItems: 10,
      visibleWhen: { field: presentKey, equals: true },
    },
  ];
}

function landscapeCombinationFields(keySlug: string, label: string, row: number): FieldDef[] {
  const bCell = `B${row}`;
  const cCell = `C${row}`;
  const dCell = `D${row}`;

  return [
    {
      key: `dia_diem_${keySlug}`,
      label: `${label} — Địa điểm`,
      type: 'geo_points',
      source: { cells: [bCell, cCell] },
    },
    {
      key: `anh_${keySlug}`,
      label: `${label} — Ảnh`,
      type: 'images',
      source: { cells: [bCell, dCell] },
      maxItems: 10,
    },
  ];
}

export const CANH_QUAN_FORM: FormDef = {
  key: 'canh_quan',
  code: '4.1.4',
  version: `4.1.4@${SOURCE_SHA256.slice(0, 12)}`,
  title: 'Khung dữ liệu tổ hợp cảnh quan làng truyền thống (4.1.4)',
  displayName: 'Tổ hợp cảnh quan',
  sourceFile: '4.1.4_ khung dữ liệu tổ hợp cảnh quan 20261007.xlsx',
  sourceSheet: 'Sheet1',
  sourceSha256: SOURCE_SHA256,
  nonFieldCells: [
    {
      cells: ['A1', 'B2', 'C2'],
      reason: 'Hàng tiêu đề bảng (Nhóm đối tượng | Tiêu chí | Chỉ báo).',
    },
    {
      cells: ['A3', 'A11', 'A15', 'A20', 'A21', 'A29'],
      reason: 'Tiêu đề 6 nhóm đối tượng ở cột A (tương ứng 6 mục của biểu mẫu).',
    },
  ],
  sections: [
    {
      key: 'khong_gian_lang',
      title: 'Không gian làng',
      fields: [
        {
          key: 'thoi_diem_hinh_thanh_lang',
          label: 'Niên đại — Thời điểm hình thành làng',
          type: 'single',
          source: { cells: ['B3', 'C3'] },
          options: [
            { value: 'truoc_phong_kien', label: 'Trước phong kiến', source: { cells: ['C3'] } },
            { value: 'thoi_phong_kien_938_1884', label: 'Thời phong kiến 938-1884', source: { cells: ['C3'] } },
            { value: 'thoi_phap_thuoc_1885_1954', label: 'Thời Pháp thuộc: 1885-1954', source: { cells: ['C3'] } },
            { value: 'thoi_ky_1954_1986', label: 'Thời kỳ 1954 - 1986', source: { cells: ['C3'] } },
            { value: 'thoi_ky_1986_1993', label: 'Thời kỳ 1986 - 1993', source: { cells: ['C3'] } },
            { value: 'sau_nam_1993', label: 'Sau năm 1993', source: { cells: ['C3'] } },
          ],
        },
        {
          key: 'co_nui',
          label: 'Gần/ trong làng có núi',
          type: 'boolean',
          source: { cells: ['B4', 'C4'] },
        },
        {
          key: 'co_doi',
          label: 'Gần/ trong làng có đồi',
          type: 'boolean',
          source: { cells: ['B5', 'C5'] },
        },
        {
          key: 'co_song',
          label: 'Gần/ trong làng có sông',
          type: 'boolean',
          source: { cells: ['B6', 'C6'] },
        },
        {
          key: 'co_suoi',
          label: 'Gần/ trong làng có suối',
          type: 'boolean',
          source: { cells: ['B7', 'C7'] },
        },
        {
          key: 'dia_diem_lap_lang',
          label: 'Địa điểm lập làng',
          type: 'single',
          source: { cells: ['B8'] },
          options: [
            {
              value: 'su_kien_quoc_gia',
              label: 'Làng gắn với sự kiện văn hóa lịch sử đặc biệt có ý nghĩa quốc gia',
              source: { cells: ['C8'] },
            },
            {
              value: 'su_kien_cap_tinh',
              label: 'Làng gắn với sự kiện văn hóa lịch sử có ý nghĩa cấp tỉnh',
              source: { cells: ['C8'] },
            },
            { value: 'lang_thong_thuong', label: 'Làng thông thường', source: { cells: ['C8'] } },
          ],
        },
        {
          key: 'vat_lieu_xay_dung_lang',
          label: 'Vật liệu xây dựng',
          type: 'single',
          source: { cells: ['B9'] },
          options: [
            {
              value: 'su_dung_pho_bien',
              label: 'Vật liệu truyền thống đặc trưng được sử dụng phổ biến',
              source: { cells: ['C9'] },
            },
            {
              value: 'su_dung_han_che',
              label: 'Vật liệu truyền thống đặc trưng có sử dụng nhưng hạn chế',
              source: { cells: ['C9'] },
            },
            {
              value: 'co_nhung_khong_su_dung',
              label: 'Vật liệu truyền thống đặc trưng có nhưng không sử dụng',
              source: { cells: ['C9'] },
            },
            {
              value: 'khong_co_vat_lieu_truyen_thong',
              label: 'Không có vật liệu truyền thống đặc trưng',
              source: { cells: ['C9'] },
            },
          ],
        },
        {
          key: 'quan_niem_dan_gian_mat_bang_lang',
          label: 'Quan niệm dân gian về măt bằng làng',
          type: 'single',
          source: { cells: ['B10'] },
          internalNote: 'Nguyên văn nguồn B10 ghi "măt bằng" (lỗi gõ từ "mặt bằng").',
          options: [
            {
              value: 'co_hinh_thuc_bieu_trung',
              label: 'Mặt bằng cả làng có hình thức biểu trưng (Mô tả)',
              source: { cells: ['C10'] },
              allowsDetail: true,
            },
            {
              value: 'khong_co_hinh_thuc_bieu_tuong',
              label: 'Mặt bẳng cả làng không có hình thức biểu tượng',
              source: { cells: ['C10'] },
              internalNote: 'Nguyên văn nguồn C10 ghi "Mặt bẳng" — có thể là lỗi gõ từ "Mặt bằng".',
            },
          ],
        },
      ],
    },
    {
      key: 'cong_trinh_tin_nguong',
      title: 'Công trình tín ngưỡng',
      fields: [
        ...religiousStructureFields('dinh', 'Đình', 11),
        ...religiousStructureFields('chua', 'Chùa', 12),
        ...religiousStructureFields('den', 'Đền', 13),
        ...religiousStructureFields('mieu', 'Miếu', 14),
      ],
    },
    {
      key: 'cong_trinh_cong_dong',
      title: 'Công trình cộng đồng',
      fields: [
        ...communityStructureFields('cong_lang', 'Cổng làng', 15),
        ...communityStructureFields('cong_xom', 'Cổng xóm', 16),
        ...communityStructureFields('cho', 'Chợ', 17),
        ...communityStructureFields('cau_da', 'Cầu đá', 18),
        ...communityStructureFields('ben_thuyen', 'Bến thuyền', 19),
      ],
    },
    {
      key: 'nha_co',
      title: 'Nhà cổ',
      fields: [
        {
          key: 'dia_diem_nha_co',
          label: 'Nhà cổ — Địa điểm',
          type: 'geo_points',
          source: { cells: ['B20', 'C20'] },
        },
        {
          key: 'anh_nha_co',
          label: 'Nhà cổ — Ảnh',
          type: 'images',
          source: { cells: ['B20', 'D20'] },
          maxItems: 10,
        },
      ],
    },
    {
      key: 'giao_thong_canh_quan_tu_nhien',
      title: 'Giao thông và cảnh quan tự nhiên',
      fields: [
        {
          key: 'mang_luoi_giao_thong_lang',
          label: 'Giao thông trong làng',
          type: 'single',
          source: { cells: ['B21'] },
          options: [
            { value: 'hinh_xuong_ca', label: 'Hình xương cá', source: { cells: ['C21'] } },
            { value: 'hinh_rang_luoc', label: 'Hình răng lược', source: { cells: ['C22'] } },
          ],
        },
        {
          key: 'co_duong_moi_cat_qua_lang',
          label: 'Có đường mới cắt qua làng',
          type: 'boolean',
          source: { cells: ['C23', 'B21'] },
        },
        {
          key: 'duong_ngo_lat_vat_lieu_truyen_thong',
          label: 'Đường/Ngõ — Có lát vật liệu truyền thống',
          type: 'boolean',
          source: { cells: ['B24', 'C24'] },
        },
        {
          key: 'dia_diem_duong_ngo_truyen_thong',
          label: 'Đường/Ngõ — Địa điểm',
          type: 'geo_points',
          source: { cells: ['B24', 'D24'] },
          visibleWhen: { field: 'duong_ngo_lat_vat_lieu_truyen_thong', equals: true },
        },
        {
          key: 'co_cay_co_thu',
          label: 'Cây cổ thụ',
          type: 'boolean',
          source: { cells: ['C25', 'B25'] },
        },
        {
          key: 'co_cay_di_san',
          label: 'Cây di sản',
          type: 'boolean',
          source: { cells: ['C26', 'B25'] },
        },
        {
          key: 'dia_diem_cay',
          label: 'Cây — Địa điểm',
          type: 'geo_points',
          source: { cells: ['B25', 'D25'] },
        },
        {
          key: 'hoat_dong_xung_quanh_cay',
          label: 'Cây — Có hoạt động xung quanh cây/ Không có hoạt động',
          type: 'single',
          source: { cells: ['B25', 'E25'] },
          options: [
            { value: 'co_hoat_dong', label: 'Có hoạt động xung quanh cây', source: { cells: ['E25'] } },
            { value: 'khong_co_hoat_dong', label: 'Không có hoạt động', source: { cells: ['E25'] } },
          ],
        },
        {
          key: 'anh_cay',
          label: 'Cây — Ảnh',
          type: 'images',
          source: { cells: ['B25', 'F25'] },
          maxItems: 10,
        },
        {
          key: 'dia_diem_gieng',
          label: 'Giếng — Địa điểm',
          type: 'geo_points',
          source: { cells: ['B27', 'C27'] },
        },
        {
          key: 'hoat_dong_xung_quanh_gieng',
          label: 'Giếng — Có hoạt động xung quanh giếng/ Không có hoạt động',
          type: 'single',
          source: { cells: ['B27', 'E27'] },
          options: [
            { value: 'co_hoat_dong', label: 'Có hoạt động xung quanh giếng', source: { cells: ['E27'] } },
            { value: 'khong_co_hoat_dong', label: 'Không có hoạt động', source: { cells: ['E27'] } },
          ],
        },
        {
          key: 'anh_gieng',
          label: 'Giếng — Ảnh',
          type: 'images',
          source: { cells: ['B27', 'F27'] },
          maxItems: 10,
        },
        {
          key: 'dia_diem_ho_ao',
          label: 'Hồ/ ao cảnh quan — Địa điểm',
          type: 'geo_points',
          source: { cells: ['B28', 'C28'] },
        },
        {
          key: 'hoat_dong_xung_quanh_ho_ao',
          label: 'Hồ/ ao cảnh quan — Có hoạt động xung quanh ao/ Không có hoạt đôngj',
          type: 'single',
          source: { cells: ['B28', 'E28'] },
          internalNote: 'Nguyên văn nguồn E28 ghi "hoạt đôngj" — có thể là lỗi gõ từ "hoạt động".',
          options: [
            { value: 'co_hoat_dong', label: 'Có hoạt động xung quanh ao', source: { cells: ['E28'] } },
            {
              value: 'khong_co_hoat_dong',
              label: 'Không có hoạt đôngj',
              source: { cells: ['E28'] },
              internalNote: 'Nguyên văn nguồn "hoạt đôngj" — có thể là lỗi gõ từ "hoạt động".',
            },
          ],
        },
        {
          key: 'anh_ho_ao',
          label: 'Hồ/ ao cảnh quan — Ảnh',
          type: 'images',
          source: { cells: ['B28', 'F28'] },
          maxItems: 10,
        },
      ],
    },
    {
      key: 'to_hop_canh_quan',
      title: 'Tổ hợp cảnh quan đặc trưng',
      fields: [
        ...landscapeCombinationFields('duong_lang_ao_hang_rao', 'Đường làng - ao - hàng rào duối/dâm bụt', 29),
        ...landscapeCombinationFields('duong_lang_san_xuat', 'Đường làng gắn với hoạt động sản xuất', 30),
        ...landscapeCombinationFields('cong_lang_cay_co_thu_ao', 'Cổng làng - cây cổ thụ - ao', 31),
        ...landscapeCombinationFields('cong_lang_luy_tre_cay_co_thu', 'Cổng làng - lũy tre - cây cổ thụ', 32),
        ...landscapeCombinationFields('dinh_mat_nuoc_cay_co_thu', 'Đình - mặt nước/khoảng xanh - cây cổ thụ', 33),
        ...landscapeCombinationFields('quan_cay_canh_dong', 'Quán - cây (bàng / gạo) - cánh đồng', 34),
        ...landscapeCombinationFields('song_ben_nuoc', 'Sông - bến nước', 35),
        ...landscapeCombinationFields('song_cau_cay_co_thu', 'Sông - Cầu - Cây cổ thụ', 36),
        ...landscapeCombinationFields('ben_song_cho_cay_co_thu', 'Bến sông - chợ - cây cổ thụ', 37),
      ],
    },
  ],
};
