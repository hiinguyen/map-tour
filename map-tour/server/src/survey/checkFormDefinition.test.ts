import { describe, expect, it } from 'vitest';
import { checkFormDefinition } from './checkFormDefinition.js';
import { getOptionDisplayLabel, type FormDef } from './formTypes.js';
import { serializeFormForApi } from './serializeForm.js';

function makeValidForm(): FormDef {
  return {
    key: 'kien_truc',
    code: '4.1.1',
    version: '1.0.0',
    title: 'Biểu mẫu kiểm thử (4.1.1)',
    displayName: 'Biểu mẫu kiểm thử',
    sourceFile: 'fixture.xlsx',
    sourceSheet: 'Sheet1',
    sourceSha256: '0'.repeat(64),
    nonFieldCells: [{ cells: ['A1'], reason: 'Tiêu đề bảng' }],
    sections: [
      {
        key: 'co_ban',
        title: 'Thông tin cơ bản',
        fields: [
          {
            key: 'ten_cong_trinh',
            label: 'Tên công trình',
            type: 'text',
            source: { cells: ['B5'] },
            requiredOnSubmit: true,
          },
          {
            key: 'da_xep_hang',
            label: 'Đã xếp hạng',
            type: 'boolean',
            source: { cells: ['B11'] },
          },
          {
            key: 'nam_xep_hang',
            label: 'Năm xếp hạng',
            type: 'year',
            source: { cells: ['B12'] },
            visibleWhen: { field: 'da_xep_hang', equals: true },
          },
          {
            key: 'loai_hinh',
            label: 'Loại hình',
            type: 'single',
            source: { cells: ['E6'] },
            options: [
              { value: 'tin_nguong', label: 'Tín ngưỡng', source: { cells: ['E7'] } },
              { value: 'nha_o', label: 'Nhà ở', source: { cells: ['E10'] } },
              { value: 'khac', label: 'Khác', source: { cells: ['E13'] }, allowsDetail: true },
            ],
          },
          {
            key: 'loai_hinh_chi_tiet',
            label: 'Loại hình chi tiết',
            type: 'single',
            source: { cells: ['F6'] },
            optionsFrom: 'loai_hinh',
            options: [
              { value: 'dinh', label: 'Đình', source: { cells: ['F7'] }, parent: 'tin_nguong' },
              { value: 'chua', label: 'Chùa', source: { cells: ['F8'] }, parent: 'tin_nguong' },
              { value: 'nha_co', label: 'Nhà cổ', source: { cells: ['F10'] }, parent: 'nha_o' },
            ],
          },
          {
            key: 'vat_lieu',
            label: 'Vật liệu',
            type: 'multi',
            source: { cells: ['B45'] },
            maxItems: 3,
            options: [
              { value: 'go', label: 'Gỗ', source: { cells: ['B45'] } },
              { value: 'gach', label: 'Gạch', source: { cells: ['B45'] } },
              { value: 'khac', label: 'Khác', source: { cells: ['B45'] }, allowsDetail: true },
            ],
          },
          {
            key: 'ghi_chu_tin_nguong',
            label: 'Ghi chú tín ngưỡng',
            type: 'textarea',
            source: { cells: ['B97'] },
            visibleWhen: { field: 'loai_hinh_chi_tiet', anyOf: ['dinh', 'chua'] },
          },
          {
            key: 'ghi_chu_go',
            label: 'Ghi chú gỗ',
            type: 'text',
            source: { cells: ['B46'] },
            visibleWhen: { field: 'vat_lieu', anyOf: ['go'] },
          },
          {
            key: 'anh_minh_hoa',
            label: 'Ảnh minh hoạ',
            type: 'images',
            source: { cells: ['B40'] },
            maxItems: 10,
          },
          {
            key: 'nguoi_cung_cap',
            label: 'Người cung cấp thông tin',
            type: 'text',
            source: { cells: ['B3'] },
            restricted: true,
            visibleWhen: { field: 'da_xep_hang', equals: true },
          },
        ],
      },
    ],
  };
}

describe('checkFormDefinition', () => {
  it('returns no problems for a valid form definition', () => {
    expect(checkFormDefinition(makeValidForm())).toEqual([]);
  });

  it('accepts requiredOnApprove and parentless options (e.g. khong_ro) on optionsFrom child fields', () => {
    const form = makeValidForm();
    const parent = form.sections[0].fields.find((x) => x.key === 'loai_hinh')!;
    parent.requiredOnApprove = true;
    parent.options!.push({
      value: 'khong_ro',
      label: 'Không rõ',
      derivation: 'DERIVED',
      source: { cells: ['E6'] },
      help: 'Người gửi không chắc chắn; Ban quản lý sẽ xác định khi duyệt.',
    });
    const child = form.sections[0].fields.find((x) => x.key === 'loai_hinh_chi_tiet')!;
    child.requiredOnApprove = true;
    child.options!.push({
      value: 'khong_ro',
      label: 'Không rõ',
      derivation: 'DERIVED',
      source: { cells: ['F6'] },
      help: 'Người gửi không chắc chắn; Ban quản lý sẽ xác định khi duyệt.',
    });
    expect(checkFormDefinition(form)).toEqual([]);
  });

  it.each<{ name: string; mutate: (form: FormDef) => void; expectSubstring: string }>([
    {
      name: 'duplicate section keys',
      mutate: (f) => {
        f.sections.push({ key: 'co_ban', title: 'Trùng', fields: [] });
      },
      expectSubstring: 'duplicate section key',
    },
    {
      name: 'duplicate field keys across sections',
      mutate: (f) => {
        f.sections.push({
          key: 'phu',
          title: 'Phụ',
          fields: [{ key: 'ten_cong_trinh', label: 'Trùng', type: 'text', source: { cells: ['B99'] } }],
        });
      },
      expectSubstring: 'duplicate field key',
    },
    {
      name: 'invalid field key regex',
      mutate: (f) => {
        f.sections[0].fields[0].key = 'TenCongTrinh';
      },
      expectSubstring: 'key must match',
    },
    {
      name: 'duplicate option values in a field',
      mutate: (f) => {
        const loai = f.sections[0].fields.find((x) => x.key === 'loai_hinh')!;
        loai.options!.push({ value: 'nha_o', label: 'Trùng', source: { cells: ['E14'] } });
      },
      expectSubstring: 'duplicate option value',
    },
    {
      name: 'invalid option value regex',
      mutate: (f) => {
        const loai = f.sections[0].fields.find((x) => x.key === 'loai_hinh')!;
        loai.options!.push({ value: 'Nha-O', label: 'Sai regex', source: { cells: ['E14'] } });
      },
      expectSubstring: 'option value must match',
    },
    {
      name: 'choice field without options or optionsFrom',
      mutate: (f) => {
        f.sections[0].fields.push({
          key: 'chon_rong',
          label: 'Chọn rỗng',
          type: 'single',
          source: { cells: ['C1'] },
        });
      },
      expectSubstring: 'must define non-empty options or optionsFrom',
    },
    {
      name: 'non-choice field with options',
      mutate: (f) => {
        f.sections[0].fields[0].options = [{ value: 'a', label: 'A', source: { cells: ['B5'] } }];
      },
      expectSubstring: 'must not have options',
    },
    {
      name: 'optionsFrom referencing a later field',
      mutate: (f) => {
        const child = f.sections[0].fields.find((x) => x.key === 'loai_hinh_chi_tiet')!;
        child.optionsFrom = 'sau_nay';
        f.sections[0].fields.push({
          key: 'sau_nay',
          label: 'Sau này',
          type: 'single',
          source: { cells: ['Z1'] },
          options: [{ value: 'tin_nguong', label: 'T', source: { cells: ['Z2'] } }],
        });
      },
      expectSubstring: 'must reference an earlier field',
    },
    {
      name: 'optionsFrom referencing a non-single field',
      mutate: (f) => {
        f.sections[0].fields.push({
          key: 'con_sai_cha',
          label: 'Con sai cha',
          type: 'single',
          source: { cells: ['Z2'] },
          optionsFrom: 'vat_lieu',
          options: [{ value: 'a', label: 'A', source: { cells: ['Z3'] }, parent: 'go' }],
        });
      },
      expectSubstring: 'must reference a single field',
    },
    {
      name: 'optionsFrom child option with invalid parent value',
      mutate: (f) => {
        const child = f.sections[0].fields.find((x) => x.key === 'loai_hinh_chi_tiet')!;
        child.options!.push({ value: 'mieu', label: 'Miếu', source: { cells: ['F9'] }, parent: 'khong_ton_tai' });
      },
      expectSubstring: 'is not an option of "loai_hinh"',
    },
    {
      name: 'visibleWhen referencing a later field',
      mutate: (f) => {
        f.sections[0].fields[0].visibleWhen = { field: 'da_xep_hang', equals: true };
      },
      expectSubstring: 'visibleWhen.field "da_xep_hang" must reference an earlier field',
    },
    {
      name: 'visibleWhen referencing a media field',
      mutate: (f) => {
        f.sections[0].fields.push({
          key: 'sau_anh',
          label: 'Sau ảnh',
          type: 'text',
          source: { cells: ['B41'] },
          visibleWhen: { field: 'anh_minh_hoa', equals: true },
        });
      },
      expectSubstring: 'cannot reference a media field',
    },
    {
      name: 'visibleWhen.equals non-boolean on boolean field',
      mutate: (f) => {
        const nam = f.sections[0].fields.find((x) => x.key === 'nam_xep_hang')!;
        nam.visibleWhen = { field: 'da_xep_hang', equals: 'true' };
      },
      expectSubstring: 'must be boolean for boolean field',
    },
    {
      name: 'visibleWhen.equals invalid option on single field',
      mutate: (f) => {
        f.sections[0].fields.push({
          key: 'phu_thuoc_sai',
          label: 'Phụ thuộc sai',
          type: 'text',
          source: { cells: ['B50'] },
          visibleWhen: { field: 'loai_hinh', equals: 'khong_co' },
        });
      },
      expectSubstring: 'is not an option of single field',
    },
    {
      name: 'visibleWhen.anyOf on boolean field',
      mutate: (f) => {
        const nam = f.sections[0].fields.find((x) => x.key === 'nam_xep_hang')!;
        nam.visibleWhen = { field: 'da_xep_hang', anyOf: ['true'] };
      },
      expectSubstring: 'anyOf is only allowed for single or multi fields',
    },
    {
      name: 'visibleWhen.anyOf with unknown option value',
      mutate: (f) => {
        const note = f.sections[0].fields.find((x) => x.key === 'ghi_chu_tin_nguong')!;
        note.visibleWhen = { field: 'loai_hinh_chi_tiet', anyOf: ['dinh', 'sai'] };
      },
      expectSubstring: 'is not an option of field "loai_hinh_chi_tiet"',
    },
    {
      name: 'maxItems on text field',
      mutate: (f) => {
        f.sections[0].fields[0].maxItems = 5;
      },
      expectSubstring: 'maxItems is only allowed',
    },
    {
      name: 'empty source.cells on field',
      mutate: (f) => {
        f.sections[0].fields[0].source = { cells: [] };
      },
      expectSubstring: 'source.cells must be a non-empty array',
    },
    {
      name: 'field setting both requiredOnSubmit and requiredOnApprove',
      mutate: (f) => {
        f.sections[0].fields[0].requiredOnApprove = true;
      },
      expectSubstring: 'cannot set both requiredOnSubmit and requiredOnApprove',
    },
    {
      name: 'invalid cell ref format on option',
      mutate: (f) => {
        const loai = f.sections[0].fields.find((x) => x.key === 'loai_hinh')!;
        loai.options![0].source = { cells: ['E0'] };
      },
      expectSubstring: 'invalid cell reference "E0"',
    },
    {
      name: 'empty form displayName',
      mutate: (f) => {
        f.displayName = '   ';
      },
      expectSubstring: 'displayName must be a non-empty string',
    },
    {
      name: 'form displayName containing task code 4.1.1',
      mutate: (f) => {
        f.displayName = 'Di sản kiến trúc (4.1.1)';
      },
      expectSubstring: 'must not contain task code "4.1.1"',
    },
    {
      name: 'section title containing CR id',
      mutate: (f) => {
        f.sections[0].title = 'Thông tin cơ bản CR-01';
      },
      expectSubstring: 'forbidden technical pattern "CR-0"',
    },
    {
      name: 'field label containing Excel cell reference',
      mutate: (f) => {
        f.sections[0].fields[0].label = 'Tên công trình tại ô B5';
      },
      expectSubstring: 'forbidden technical pattern "ô B5"',
    },
    {
      name: 'field help containing OPEN id',
      mutate: (f) => {
        f.sections[0].fields[0].help = 'Giả định mặc định (OPEN-07)';
      },
      expectSubstring: 'forbidden technical pattern',
    },
    {
      name: 'field help containing column/row ref',
      mutate: (f) => {
        f.sections[0].fields[0].help = 'Theo cột A hàng 7';
      },
      expectSubstring: 'forbidden technical pattern "cột A"',
    },
    {
      name: 'field help containing snake_case key',
      mutate: (f) => {
        f.sections[0].fields[0].help = 'Trùng với column_diameter_cm';
      },
      expectSubstring: 'forbidden technical pattern "column_diameter_cm"',
    },
    {
      name: 'option help containing Excel keyword',
      mutate: (f) => {
        const loai = f.sections[0].fields.find((x) => x.key === 'loai_hinh')!;
        loai.options![0].help = 'Nguồn Excel ghi khác';
      },
      expectSubstring: 'forbidden technical pattern "Excel"',
    },
    {
      name: 'option label containing AT id',
      mutate: (f) => {
        const loai = f.sections[0].fields.find((x) => x.key === 'loai_hinh')!;
        loai.options![0].label = 'Tín ngưỡng (AT-41)';
      },
      expectSubstring: 'forbidden technical pattern "AT-4"',
    },
    {
      name: 'option label starting with a lower-case Vietnamese letter without displayLabel',
      mutate: (f) => {
        const loai = f.sections[0].fields.find((x) => x.key === 'loai_hinh')!;
        loai.options![0].label = 'nội vùng';
      },
      expectSubstring: 'must not start with a lower-case letter',
    },
    {
      name: 'option displayLabel blank string',
      mutate: (f) => {
        const loai = f.sections[0].fields.find((x) => x.key === 'loai_hinh')!;
        loai.options![0].displayLabel = '   ';
      },
      expectSubstring: 'displayLabel must be a non-empty string',
    },
  ])('detects $name', ({ mutate, expectSubstring }) => {
    const form = makeValidForm();
    mutate(form);
    const problems = checkFormDefinition(form);
    expect(problems.length).toBeGreaterThan(0);
    expect(problems.some((p) => p.includes(expectSubstring))).toBe(true);
  });

  it('accepts lower-case source option label when capitalised displayLabel is provided and serializes displayLabel', () => {
    const form = makeValidForm();
    const loai = form.sections[0].fields.find((x) => x.key === 'loai_hinh')!;
    loai.options![0].label = 'cấp quốc gia';
    loai.options![0].displayLabel = 'Cấp quốc gia';

    expect(getOptionDisplayLabel(loai.options![0])).toBe('Cấp quốc gia');
    expect(getOptionDisplayLabel(loai.options![1])).toBe('Nhà ở');
    expect(checkFormDefinition(form)).toEqual([]);

    const serialized = serializeFormForApi(form);
    const serializedOpt = serialized.sections[0].fields
      .find((x) => x.key === 'loai_hinh')!
      .options!.find((o) => o.value === 'tin_nguong')!;
    expect(serializedOpt.label).toBe('Cấp quốc gia');
    expect('displayLabel' in serializedOpt).toBe(false);
  });

  it('allows technical notes inside internalNote on fields and options', () => {
    const form = makeValidForm();
    form.sections[0].fields[0].internalNote =
      'OPEN-07 CR-01 AT-41 Gate 0.6 ô J5 cột A hàng 7 Excel giả định mặc định an toàn migration schema restricted column_diameter_cm';
    const loai = form.sections[0].fields.find((x) => x.key === 'loai_hinh')!;
    loai.options![0].internalNote = 'Nguyên văn Excel ô E7 (OPEN-08)';
    expect(checkFormDefinition(form)).toEqual([]);
  });
});
