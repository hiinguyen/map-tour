import { describe, expect, it } from 'vitest';
import { checkFormDefinition } from './checkFormDefinition.js';
import { KIEN_TRUC_FORM } from './forms/kienTruc.js';
import { MY_THUAT_FORM } from './forms/myThuat.js';
import { PHI_VAT_THE_FORM } from './forms/phiVatThe.js';
import type { FieldErrorCode, FormDef } from './formTypes.js';
import { validateSurveyAnswers, type MediaState } from './validateSurvey.js';

const EMPTY_MEDIA: MediaState = { answers: {}, restrictedAnswers: {} };
const FIXED_NOW = new Date('2026-06-15T00:00:00Z');

// Fixture FormDef exercising every field type, restricted bucket, optionsFrom pair,
// depth-2 boolean visibleWhen chain, anyOf condition, allowsDetail, and requiredOnSubmit.
const FIXTURE_FORM: FormDef = {
  key: 'kien_truc',
  code: '4.1.1',
  version: 'test-1.0',
  title: 'Biểu mẫu kiểm thử đầy đủ',
  displayName: 'Biểu mẫu kiểm thử đầy đủ',
  sourceFile: 'fixture.xlsx',
  sourceSheet: 'Sheet1',
  sourceSha256: 'a'.repeat(64),
  nonFieldCells: [],
  sections: [
    {
      key: 'nhay_cam',
      title: 'Thông tin nhạy cảm',
      fields: [
        {
          key: 'nguoi_cung_cap',
          label: 'Tên người cung cấp',
          type: 'text',
          source: { cells: ['B3'] },
          restricted: true,
        },
        {
          key: 'tai_lieu_doanh_thu',
          label: 'Tài liệu minh chứng doanh thu',
          type: 'documents',
          source: { cells: ['C3'] },
          restricted: true,
        },
      ],
    },
    {
      key: 'chinh',
      title: 'Thông tin chính',
      fields: [
        {
          key: 'ten_cong_trinh',
          label: 'Tên công trình',
          type: 'text',
          source: { cells: ['B5'] },
          maxLength: 50,
          requiredOnSubmit: true,
        },
        {
          key: 'mo_ta_ngan',
          label: 'Mô tả ngắn',
          type: 'textarea',
          source: { cells: ['J4'] },
          maxLength: 200,
          maxWords: 5,
        },
        {
          key: 'so_gian',
          label: 'Số gian',
          type: 'integer',
          source: { cells: ['B70'] },
          min: 1,
          max: 15,
        },
        {
          key: 'dien_tich',
          label: 'Diện tích đất',
          type: 'decimal',
          source: { cells: ['B9'] },
          max: 10000,
        },
        {
          key: 'nam_xay_dung',
          label: 'Năm xây dựng',
          type: 'year',
          source: { cells: ['B86'] },
        },
        {
          key: 'co_di_tich',
          label: 'Có di tích xếp hạng',
          type: 'boolean',
          source: { cells: ['B11'] },
        },
        {
          key: 'co_tu_bo',
          label: 'Đã từng tu bổ',
          type: 'boolean',
          source: { cells: ['B93'] },
          visibleWhen: { field: 'co_di_tich', equals: true },
        },
        {
          key: 'ghi_chu_tu_bo',
          label: 'Ghi chú tu bổ',
          type: 'text',
          source: { cells: ['B94'] },
          visibleWhen: { field: 'co_tu_bo', equals: true },
          requiredOnSubmit: true,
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
          key: 'le_hoi_lien_quan',
          label: 'Lễ hội liên quan',
          type: 'text',
          source: { cells: ['B97'] },
          visibleWhen: { field: 'loai_hinh_chi_tiet', anyOf: ['dinh', 'chua'] },
        },
        {
          key: 'vat_lieu',
          label: 'Vật liệu chính',
          type: 'multi',
          source: { cells: ['B45'] },
          maxItems: 2,
          options: [
            { value: 'go', label: 'Gỗ', source: { cells: ['B45'] } },
            { value: 'gach', label: 'Gạch', source: { cells: ['B45'] } },
            { value: 'khac', label: 'Khác', source: { cells: ['B45'] }, allowsDetail: true },
          ],
        },
        {
          key: 'toa_do',
          label: 'Vị trí công trình',
          type: 'geo_point',
          source: { cells: ['B8'] },
        },
        {
          key: 'cac_diem',
          label: 'Các điểm thành phần',
          type: 'geo_points',
          source: { cells: ['D11'] },
          maxItems: 2,
        },
        {
          key: 'anh_hien_trang',
          label: 'Ảnh hiện trạng',
          type: 'images',
          source: { cells: ['B40'] },
          maxItems: 10,
          requiredOnSubmit: true,
        },
        {
          key: 'anh_tu_bo',
          label: 'Ảnh tu bổ',
          type: 'images',
          source: { cells: ['B91'] },
          visibleWhen: { field: 'co_tu_bo', equals: true },
          requiredOnSubmit: true,
        },
      ],
    },
  ],
};

describe('validateSurveyAnswers', () => {
  it('fixture form itself passes checkFormDefinition', () => {
    expect(checkFormDefinition(FIXTURE_FORM)).toEqual([]);
  });

  it('normalizes valid values across all field types and passes through media state', () => {
    const media: MediaState = {
      answers: { anh_hien_trang: ['media-1', 'media-2'] },
      restrictedAnswers: { tai_lieu_doanh_thu: ['doc-1'] },
    };

    const result = validateSurveyAnswers(
      FIXTURE_FORM,
      {
        answers: {
          ten_cong_trinh: '  Đình làng Ước Lễ  ',
          mo_ta_ngan: '  Một  hai   ba  ',
          so_gian: 5,
          dien_tich: 250.5,
          nam_xay_dung: 2026,
          co_di_tich: true,
          co_tu_bo: true,
          ghi_chu_tu_bo: '  Tu bổ mái ngói  ',
          loai_hinh: { value: 'tin_nguong', detail: '   ' },
          loai_hinh_chi_tiet: { value: 'dinh' },
          le_hoi_lien_quan: '  Hội làng  ',
          vat_lieu: { values: ['go', 'khac'], detail: '  Đá ong  ' },
          toa_do: { lat: 20.8259, lng: 105.81 },
          cac_diem: [
            { lat: 20.82, lng: 105.81, label: '  Cổng  ' },
            { lat: 20.83, lng: 105.82, label: '   ' },
          ],
          // Client-sent media values must be ignored completely (even invalid shapes)
          anh_hien_trang: 'fake-client-media-should-be-ignored',
          anh_tu_bo: ['fake-id'],
        },
        restrictedAnswers: {
          nguoi_cung_cap: '  Ông Nguyễn Văn A  ',
          tai_lieu_doanh_thu: ['spoofed-doc'],
        },
      },
      { mode: 'draft', currentMedia: media, now: FIXED_NOW },
    );

    expect(result.errors).toEqual([]);
    expect(result.answers).toEqual({
      ten_cong_trinh: 'Đình làng Ước Lễ',
      mo_ta_ngan: 'Một  hai   ba',
      so_gian: 5,
      dien_tich: 250.5,
      nam_xay_dung: 2026,
      co_di_tich: true,
      co_tu_bo: true,
      ghi_chu_tu_bo: 'Tu bổ mái ngói',
      loai_hinh: { value: 'tin_nguong' },
      loai_hinh_chi_tiet: { value: 'dinh' },
      le_hoi_lien_quan: 'Hội làng',
      vat_lieu: { values: ['go', 'khac'], detail: 'Đá ong' },
      toa_do: { lat: 20.8259, lng: 105.81 },
      cac_diem: [
        { lat: 20.82, lng: 105.81, label: 'Cổng' },
        { lat: 20.83, lng: 105.82 },
      ],
      anh_hien_trang: ['media-1', 'media-2'],
    });
    expect(result.restrictedAnswers).toEqual({
      nguoi_cung_cap: 'Ông Nguyễn Văn A',
      tai_lieu_doanh_thu: ['doc-1'],
    });
  });

  it('treats null, undefined, empty/whitespace strings, {values: []}, and [] as no answer', () => {
    const result = validateSurveyAnswers(
      FIXTURE_FORM,
      {
        answers: {
          ten_cong_trinh: '   \t\n ',
          mo_ta_ngan: '',
          so_gian: null,
          dien_tich: undefined,
          vat_lieu: { values: [] },
          cac_diem: [],
        },
        restrictedAnswers: {
          nguoi_cung_cap: '',
        },
      },
      { mode: 'draft', currentMedia: EMPTY_MEDIA, now: FIXED_NOW },
    );

    expect(result.errors).toEqual([]);
    expect(result.answers).toEqual({});
    expect(result.restrictedAnswers).toEqual({});
  });

  it('strips hidden non-media values through a depth-2 boolean visibleWhen chain and preserves hidden media', () => {
    const media: MediaState = {
      answers: { anh_tu_bo: ['kept-hidden-media'] },
      restrictedAnswers: {},
    };

    // Depth-2 chain: co_di_tich=false hides co_tu_bo, which in turn hides ghi_chu_tu_bo & anh_tu_bo
    const result = validateSurveyAnswers(
      FIXTURE_FORM,
      {
        answers: {
          ten_cong_trinh: 'Nhà cổ',
          co_di_tich: false,
          co_tu_bo: true, // hidden -> dropped
          ghi_chu_tu_bo: 12345, // invalid type, but hidden -> dropped with NO error
          loai_hinh: { value: 'nha_o' },
          loai_hinh_chi_tiet: { value: 'nha_co' },
          le_hoi_lien_quan: 'Bị ẩn vì không phải đình/chùa', // hidden (anyOf) -> dropped
        },
        restrictedAnswers: {},
      },
      { mode: 'draft', currentMedia: media, now: FIXED_NOW },
    );

    expect(result.errors).toEqual([]);
    expect(result.answers).toEqual({
      ten_cong_trinh: 'Nhà cổ',
      co_di_tich: false,
      loai_hinh: { value: 'nha_o' },
      loai_hinh_chi_tiet: { value: 'nha_co' },
      anh_tu_bo: ['kept-hidden-media'], // hidden media is preserved
    });
  });

  it('distinguishes draft vs submit mode for requiredOnSubmit (including visible media and hidden required fields)', () => {
    // Draft allows missing required fields
    const draftRes = validateSurveyAnswers(
      FIXTURE_FORM,
      { answers: { co_di_tich: true, co_tu_bo: true }, restrictedAnswers: {} },
      { mode: 'draft', currentMedia: EMPTY_MEDIA, now: FIXED_NOW },
    );
    expect(draftRes.errors).toEqual([]);

    // Submit requires visible required fields (including media), skips hidden required fields
    const submitHiddenRes = validateSurveyAnswers(
      FIXTURE_FORM,
      { answers: { co_di_tich: false }, restrictedAnswers: {} },
      { mode: 'submit', currentMedia: EMPTY_MEDIA, now: FIXED_NOW },
    );
    expect(submitHiddenRes.errors.map((e) => [e.field, e.code])).toEqual([
      ['ten_cong_trinh', 'required'],
      ['anh_hien_trang', 'required'],
    ]);
    expect(submitHiddenRes.errors[0].message).toContain('Tên công trình');

    // When depth-2 chain is visible, ghi_chu_tu_bo and anh_tu_bo become required on submit
    const submitVisibleRes = validateSurveyAnswers(
      FIXTURE_FORM,
      { answers: { ten_cong_trinh: 'Đình', co_di_tich: true, co_tu_bo: true }, restrictedAnswers: {} },
      {
        mode: 'submit',
        currentMedia: { answers: { anh_hien_trang: ['img-1'] }, restrictedAnswers: {} },
        now: FIXED_NOW,
      },
    );
    expect(submitVisibleRes.errors.map((e) => [e.field, e.code])).toEqual([
      ['ghi_chu_tu_bo', 'required'],
      ['anh_tu_bo', 'required'],
    ]);
  });

  it.each<{ name: string; answers: unknown; restrictedAnswers: unknown; expectedField: string }>([
    { name: 'answers is array', answers: [], restrictedAnswers: {}, expectedField: 'answers' },
    { name: 'answers is null', answers: null, restrictedAnswers: {}, expectedField: 'answers' },
    { name: 'answers is string', answers: 'bad', restrictedAnswers: {}, expectedField: 'answers' },
    { name: 'restrictedAnswers is array', answers: {}, restrictedAnswers: [], expectedField: 'restrictedAnswers' },
    { name: 'restrictedAnswers is number', answers: {}, restrictedAnswers: 42, expectedField: 'restrictedAnswers' },
  ])('rejects non-object container: $name', ({ answers, restrictedAnswers, expectedField }) => {
    const res = validateSurveyAnswers(
      FIXTURE_FORM,
      { answers, restrictedAnswers },
      { mode: 'submit', currentMedia: EMPTY_MEDIA, now: FIXED_NOW },
    );
    expect(res.errors).toHaveLength(1);
    expect(res.errors[0]).toMatchObject({ field: expectedField, code: 'invalid_type' });
  });

  it.each<{
    name: string;
    answers: Record<string, unknown>;
    restrictedAnswers?: Record<string, unknown>;
    expectedField: string;
    expectedCode: FieldErrorCode;
    now?: Date;
  }>([
    {
      name: 'unknown_field in answers',
      answers: { truong_la: 'x' },
      expectedField: 'truong_la',
      expectedCode: 'unknown_field',
    },
    {
      name: 'unknown_field in restrictedAnswers',
      answers: {},
      restrictedAnswers: { truong_la_2: 'x' },
      expectedField: 'truong_la_2',
      expectedCode: 'unknown_field',
    },
    {
      name: 'wrong_bucket: restricted field placed in answers',
      answers: { nguoi_cung_cap: 'Ông A' },
      expectedField: 'nguoi_cung_cap',
      expectedCode: 'wrong_bucket',
    },
    {
      name: 'wrong_bucket: non-restricted field placed in restrictedAnswers',
      answers: {},
      restrictedAnswers: { ten_cong_trinh: 'Đình' },
      expectedField: 'ten_cong_trinh',
      expectedCode: 'wrong_bucket',
    },
    {
      name: 'invalid_type: integer given float 1.5',
      answers: { so_gian: 1.5 },
      expectedField: 'so_gian',
      expectedCode: 'invalid_type',
    },
    {
      name: 'invalid_type: integer given string',
      answers: { so_gian: '5' },
      expectedField: 'so_gian',
      expectedCode: 'invalid_type',
    },
    {
      name: 'invalid_type: decimal given NaN',
      answers: { dien_tich: Number.NaN },
      expectedField: 'dien_tich',
      expectedCode: 'invalid_type',
    },
    {
      name: 'invalid_type: decimal given Infinity',
      answers: { dien_tich: Number.POSITIVE_INFINITY },
      expectedField: 'dien_tich',
      expectedCode: 'invalid_type',
    },
    {
      name: 'invalid_type: decimal given string',
      answers: { dien_tich: '12.5' },
      expectedField: 'dien_tich',
      expectedCode: 'invalid_type',
    },
    {
      name: 'invalid_type: boolean given string',
      answers: { co_di_tich: 'true' },
      expectedField: 'co_di_tich',
      expectedCode: 'invalid_type',
    },
    {
      name: 'out_of_range: decimal negative (default min 0)',
      answers: { dien_tich: -0.1 },
      expectedField: 'dien_tich',
      expectedCode: 'out_of_range',
    },
    {
      name: 'out_of_range: integer above max',
      answers: { so_gian: 20 },
      expectedField: 'so_gian',
      expectedCode: 'out_of_range',
    },
    {
      name: 'out_of_range: year below 1000',
      answers: { nam_xay_dung: 999 },
      expectedField: 'nam_xay_dung',
      expectedCode: 'out_of_range',
    },
    {
      name: 'out_of_range: year above opts.now year',
      answers: { nam_xay_dung: 2026 },
      expectedField: 'nam_xay_dung',
      expectedCode: 'out_of_range',
      now: new Date('2025-12-31T00:00:00Z'),
    },
    {
      name: 'too_long: text exceeds maxLength',
      answers: { ten_cong_trinh: 'x'.repeat(51) },
      expectedField: 'ten_cong_trinh',
      expectedCode: 'too_long',
    },
    {
      name: 'too_many_words: textarea exceeds maxWords',
      answers: { mo_ta_ngan: 'một hai ba bốn năm sáu' },
      expectedField: 'mo_ta_ngan',
      expectedCode: 'too_many_words',
    },
    {
      name: 'invalid_option: single unknown value',
      answers: { loai_hinh: { value: 'khong_hop_le' } },
      expectedField: 'loai_hinh',
      expectedCode: 'invalid_option',
    },
    {
      name: 'invalid_parent: child option parent does not match parent value',
      answers: { loai_hinh: { value: 'nha_o' }, loai_hinh_chi_tiet: { value: 'dinh' } },
      expectedField: 'loai_hinh_chi_tiet',
      expectedCode: 'invalid_parent',
    },
    {
      name: 'invalid_parent: child option given without parent answer',
      answers: { loai_hinh_chi_tiet: { value: 'dinh' } },
      expectedField: 'loai_hinh_chi_tiet',
      expectedCode: 'invalid_parent',
    },
    {
      name: 'detail_not_allowed: single option without allowsDetail',
      answers: { loai_hinh: { value: 'nha_o', detail: 'Không được phép' } },
      expectedField: 'loai_hinh',
      expectedCode: 'detail_not_allowed',
    },
    {
      name: 'too_long: single detail exceeds 500 chars',
      answers: { loai_hinh: { value: 'khac', detail: 'a'.repeat(501) } },
      expectedField: 'loai_hinh',
      expectedCode: 'too_long',
    },
    {
      name: 'duplicate: multi with repeated value',
      answers: { vat_lieu: { values: ['go', 'go'] } },
      expectedField: 'vat_lieu',
      expectedCode: 'duplicate',
    },
    {
      name: 'too_many_items: multi exceeds maxItems',
      answers: { vat_lieu: { values: ['go', 'gach', 'khac'] } },
      expectedField: 'vat_lieu',
      expectedCode: 'too_many_items',
    },
    {
      name: 'detail_not_allowed: multi without any allowsDetail option selected',
      answers: { vat_lieu: { values: ['go'], detail: 'Ghi thêm' } },
      expectedField: 'vat_lieu',
      expectedCode: 'detail_not_allowed',
    },
    {
      name: 'out_of_range: geo_point lat > 90',
      answers: { toa_do: { lat: 91, lng: 105 } },
      expectedField: 'toa_do',
      expectedCode: 'out_of_range',
    },
    {
      name: 'out_of_range: geo_point lng < -180',
      answers: { toa_do: { lat: 20, lng: -181 } },
      expectedField: 'toa_do',
      expectedCode: 'out_of_range',
    },
    {
      name: 'too_many_items: geo_points over maxItems',
      answers: {
        cac_diem: [
          { lat: 20.1, lng: 105.1 },
          { lat: 20.2, lng: 105.2 },
          { lat: 20.3, lng: 105.3 },
        ],
      },
      expectedField: 'cac_diem',
      expectedCode: 'too_many_items',
    },
    {
      name: 'too_long: geo_points label over 200 chars',
      answers: { cac_diem: [{ lat: 20.1, lng: 105.1, label: 'z'.repeat(201) }] },
      expectedField: 'cac_diem',
      expectedCode: 'too_long',
    },
    {
      name: 'invalid_type: NUL char in text',
      answers: { ten_cong_trinh: 'Đình\u0000làng' },
      expectedField: 'ten_cong_trinh',
      expectedCode: 'invalid_type',
    },
    {
      name: 'invalid_type: NUL char in textarea',
      answers: { mo_ta_ngan: 'Mô tả\u0000ngắn' },
      expectedField: 'mo_ta_ngan',
      expectedCode: 'invalid_type',
    },
    {
      name: 'invalid_type: NUL char in single.value (rejected before option lookup)',
      answers: { loai_hinh: { value: 'nha_o\u0000' } },
      expectedField: 'loai_hinh',
      expectedCode: 'invalid_type',
    },
    {
      name: 'invalid_type: NUL char in single.detail',
      answers: { loai_hinh: { value: 'khac', detail: 'Chi tiết\u0000' } },
      expectedField: 'loai_hinh',
      expectedCode: 'invalid_type',
    },
    {
      name: 'invalid_type: NUL char in multi.values (rejected before option lookup)',
      answers: { vat_lieu: { values: ['go\u0000'] } },
      expectedField: 'vat_lieu',
      expectedCode: 'invalid_type',
    },
    {
      name: 'invalid_type: NUL char in multi.detail',
      answers: { vat_lieu: { values: ['khac'], detail: 'Đá\u0000ong' } },
      expectedField: 'vat_lieu',
      expectedCode: 'invalid_type',
    },
    {
      name: 'invalid_type: NUL char in geo_points[].label',
      answers: { cac_diem: [{ lat: 20.1, lng: 105.1, label: 'Cổng\u0000làng' }] },
      expectedField: 'cac_diem',
      expectedCode: 'invalid_type',
    },
  ])('reports $name', ({ answers, restrictedAnswers = {}, expectedField, expectedCode, now = FIXED_NOW }) => {
    const res = validateSurveyAnswers(
      FIXTURE_FORM,
      { answers, restrictedAnswers },
      { mode: 'draft', currentMedia: EMPTY_MEDIA, now },
    );
    expect(res.errors).toContainEqual(expect.objectContaining({ field: expectedField, code: expectedCode }));
    // Invalid field values must be omitted from output
    expect(res.answers).not.toHaveProperty(expectedField);
    expect(res.restrictedAnswers).not.toHaveProperty(expectedField);
  });

  it('CR-02 Q3-B: submit mode accepts missing or khong_ro on requiredOnApprove fields; approve mode rejects both and skips hidden children', () => {
    // 1. my_thuat: submit accepts missing loai_hinh / loai_hinh_chi_tiet
    const mtSubmitMissing = validateSurveyAnswers(
      MY_THUAT_FORM,
      {
        answers: {
          loai_dia_diem: { value: 'cong_trinh_ton_giao_tin_nguong' },
          vi_tri_ban_do: { lat: 20.8259, lng: 105.81 },
        },
        restrictedAnswers: {},
      },
      { mode: 'submit', currentMedia: EMPTY_MEDIA, now: FIXED_NOW },
    );
    expect(mtSubmitMissing.errors).toEqual([]);

    // 2. my_thuat: submit accepts khong_ro on parent and child (and child khong_ro under real parent or no parent)
    const mtSubmitUnknown = validateSurveyAnswers(
      MY_THUAT_FORM,
      {
        answers: {
          loai_dia_diem: { value: 'cong_trinh_ton_giao_tin_nguong' },
          vi_tri_ban_do: { lat: 20.8259, lng: 105.81 },
          loai_hinh: { value: 'khong_ro' },
          loai_hinh_chi_tiet: { value: 'khong_ro' },
        },
        restrictedAnswers: {},
      },
      { mode: 'submit', currentMedia: EMPTY_MEDIA, now: FIXED_NOW },
    );
    expect(mtSubmitUnknown.errors).toEqual([]);
    expect(mtSubmitUnknown.answers.loai_hinh).toEqual({ value: 'khong_ro' });
    expect(mtSubmitUnknown.answers.loai_hinh_chi_tiet).toEqual({ value: 'khong_ro' });

    const mtChildUnknownUnderRealParent = validateSurveyAnswers(
      MY_THUAT_FORM,
      {
        answers: {
          loai_dia_diem: { value: 'cong_trinh_ton_giao_tin_nguong' },
          vi_tri_ban_do: { lat: 20.8259, lng: 105.81 },
          loai_hinh: { value: 'hoi_hoa' },
          loai_hinh_chi_tiet: { value: 'khong_ro' },
        },
        restrictedAnswers: {},
      },
      { mode: 'submit', currentMedia: EMPTY_MEDIA, now: FIXED_NOW },
    );
    expect(mtChildUnknownUnderRealParent.errors).toEqual([]);

    const mtChildUnknownWithoutParent = validateSurveyAnswers(
      MY_THUAT_FORM,
      {
        answers: {
          loai_dia_diem: { value: 'cong_trinh_ton_giao_tin_nguong' },
          vi_tri_ban_do: { lat: 20.8259, lng: 105.81 },
          loai_hinh_chi_tiet: { value: 'khong_ro' },
        },
        restrictedAnswers: {},
      },
      { mode: 'submit', currentMedia: EMPTY_MEDIA, now: FIXED_NOW },
    );
    expect(mtChildUnknownWithoutParent.errors).toEqual([]);

    // 3. my_thuat: approve mode rejects missing and khong_ro with required_on_approve
    const mtApproveMissing = validateSurveyAnswers(
      MY_THUAT_FORM,
      {
        answers: {
          loai_dia_diem: { value: 'cong_trinh_ton_giao_tin_nguong' },
          vi_tri_ban_do: { lat: 20.8259, lng: 105.81 },
        },
        restrictedAnswers: {},
      },
      { mode: 'approve', currentMedia: EMPTY_MEDIA, now: FIXED_NOW },
    );
    expect(mtApproveMissing.errors).toEqual([
      {
        field: 'loai_hinh',
        code: 'required_on_approve',
        message: 'Loại hình: Ban quản lý cần xác định trước khi duyệt',
      },
      {
        field: 'loai_hinh_chi_tiet',
        code: 'required_on_approve',
        message: 'Loại hình chi tiết: Ban quản lý cần xác định trước khi duyệt',
      },
    ]);

    const mtApproveUnknown = validateSurveyAnswers(
      MY_THUAT_FORM,
      {
        answers: {
          loai_dia_diem: { value: 'cong_trinh_ton_giao_tin_nguong' },
          vi_tri_ban_do: { lat: 20.8259, lng: 105.81 },
          loai_hinh: { value: 'khong_ro' },
          loai_hinh_chi_tiet: { value: 'khong_ro' },
        },
        restrictedAnswers: {},
      },
      { mode: 'approve', currentMedia: EMPTY_MEDIA, now: FIXED_NOW },
    );
    expect(mtApproveUnknown.errors.map((e) => [e.field, e.code])).toEqual([
      ['loai_hinh', 'required_on_approve'],
      ['loai_hinh_chi_tiet', 'required_on_approve'],
    ]);

    // Real values pass approve cleanly
    const mtApproveValid = validateSurveyAnswers(
      MY_THUAT_FORM,
      {
        answers: {
          loai_dia_diem: { value: 'cong_trinh_ton_giao_tin_nguong' },
          vi_tri_ban_do: { lat: 20.8259, lng: 105.81 },
          loai_hinh: { value: 'hoi_hoa' },
          loai_hinh_chi_tiet: { value: 'tranh_tho' },
        },
        restrictedAnswers: {},
      },
      { mode: 'approve', currentMedia: EMPTY_MEDIA, now: FIXED_NOW },
    );
    expect(mtApproveValid.errors).toEqual([]);

    // 4. phi_vat_the: cap_1 is requiredOnApprove (with khong_ro); cap_2 remains optional (never required, no khong_ro)
    const pvtApproveRealCap1NoCap2 = validateSurveyAnswers(
      PHI_VAT_THE_FORM,
      {
        answers: { loai_hinh_di_san_cap_1: { value: 'nghe_thuat_trinh_dien_dan_gian' } },
        restrictedAnswers: {},
      },
      { mode: 'approve', currentMedia: EMPTY_MEDIA, now: FIXED_NOW },
    );
    expect(pvtApproveRealCap1NoCap2.errors).toEqual([]);

    const pvtApproveUnknownParent = validateSurveyAnswers(
      PHI_VAT_THE_FORM,
      {
        answers: { loai_hinh_di_san_cap_1: { value: 'khong_ro' } },
        restrictedAnswers: {},
      },
      { mode: 'approve', currentMedia: EMPTY_MEDIA, now: FIXED_NOW },
    );
    expect(pvtApproveUnknownParent.errors.map((e) => [e.field, e.code])).toEqual([
      ['loai_hinh_di_san_cap_1', 'required_on_approve'],
    ]);

    // Hidden requiredOnApprove child field is skipped on approve when visibleWhen is false, enforced when true
    const conditionalApproveForm: FormDef = {
      ...FIXTURE_FORM,
      sections: [
        {
          key: 'cond_approve',
          title: 'Kiểm thử ẩn khi duyệt',
          fields: [
            {
              key: 'parent_cat',
              label: 'Nhóm cha',
              type: 'single',
              source: { cells: ['A1'] },
              requiredOnApprove: true,
              options: [
                { value: 'a', label: 'A', source: { cells: ['A2'] } },
                { value: 'b', label: 'B', source: { cells: ['A3'] } },
                { value: 'khong_ro', label: 'Không rõ', derivation: 'DERIVED', source: { cells: ['A1'] } },
              ],
            },
            {
              key: 'child_cat',
              label: 'Nhóm con',
              type: 'single',
              source: { cells: ['B1'] },
              optionsFrom: 'parent_cat',
              requiredOnApprove: true,
              visibleWhen: { field: 'parent_cat', equals: 'a' },
              options: [
                { value: 'a1', label: 'A1', source: { cells: ['B2'] }, parent: 'a' },
                { value: 'khong_ro', label: 'Không rõ', derivation: 'DERIVED', source: { cells: ['B1'] } },
              ],
            },
          ],
        },
      ],
    };
    expect(
      validateSurveyAnswers(
        conditionalApproveForm,
        { answers: { parent_cat: { value: 'b' } }, restrictedAnswers: {} },
        { mode: 'approve', currentMedia: EMPTY_MEDIA, now: FIXED_NOW },
      ).errors,
    ).toEqual([]);
    expect(
      validateSurveyAnswers(
        conditionalApproveForm,
        { answers: { parent_cat: { value: 'a' }, child_cat: { value: 'khong_ro' } }, restrictedAnswers: {} },
        { mode: 'approve', currentMedia: EMPTY_MEDIA, now: FIXED_NOW },
      ).errors.map((e) => [e.field, e.code]),
    ).toEqual([['child_cat', 'required_on_approve']]);

    // 5. kien_truc: khong_ro hides both B28 and B29, allowed on submit, blocked on approve
    const ktSubmitUnknown = validateSurveyAnswers(
      KIEN_TRUC_FORM,
      {
        answers: {
          ten_cong_trinh: 'Công trình cổ',
          the_loai_cong_trinh: { value: 'khong_ro' },
          chuc_nang_hang_muc_cong_cong: { values: ['chinh_dien'] },
          chuc_nang_hang_muc_nha_o: { values: ['nha_chinh'] },
        },
        restrictedAnswers: {},
      },
      { mode: 'submit', currentMedia: EMPTY_MEDIA, now: FIXED_NOW },
    );
    expect(ktSubmitUnknown.errors).toEqual([]);
    expect(ktSubmitUnknown.answers).toEqual({
      ten_cong_trinh: 'Công trình cổ',
      the_loai_cong_trinh: { value: 'khong_ro' },
    });

    const ktApproveUnknown = validateSurveyAnswers(
      KIEN_TRUC_FORM,
      {
        answers: {
          ten_cong_trinh: 'Công trình cổ',
          the_loai_cong_trinh: { value: 'khong_ro' },
        },
        restrictedAnswers: {},
      },
      { mode: 'approve', currentMedia: EMPTY_MEDIA, now: FIXED_NOW },
    );
    expect(ktApproveUnknown.errors.map((e) => [e.field, e.code])).toEqual([
      ['the_loai_cong_trinh', 'required_on_approve'],
    ]);
  });
});
