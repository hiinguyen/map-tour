import type { FormKey } from './surveyTypes';

export interface ContributeGroupMeta {
  key: FormKey;
  code: '4.1.1' | '4.1.2' | '4.1.3' | '4.1.4' | '4.1.5';
  seal: string;
  name: string;
  description: string;
  effort: string;
  titlePlaceholder: string;
}

export const CONTRIBUTE_GROUPS: readonly ContributeGroupMeta[] = [
  {
    key: 'kien_truc',
    code: '4.1.1',
    seal: 'Đình',
    name: 'Di sản kiến trúc',
    description:
      'Ghi chép về đình, chùa, đền, miếu, nhà cổ hay cổng làng — hình dáng, kết cấu và ký ức xây dựng.',
    effort: 'khoảng 25–40 phút',
    titlePlaceholder: 'Ví dụ: Đình làng hoặc nhà cổ họ Nguyễn',
  },
  {
    key: 'my_thuat',
    code: '4.1.2',
    seal: 'Mỹ',
    name: 'Mỹ thuật truyền thống',
    description:
      'Tượng thờ, tranh dân gian, hoành phi, chạm khắc, đồ thờ và bia đá hiện còn lưu giữ trong làng.',
    effort: 'khoảng 10–15 phút',
    titlePlaceholder: 'Ví dụ: Bức tranh thờ tại gian giữa đình làng',
  },
  {
    key: 'phi_vat_the',
    code: '4.1.3',
    seal: 'Hội',
    name: 'Di sản phi vật thể',
    description:
      'Lễ hội, phong tục, tri thức dân gian, làn điệu truyền thống và cách người làng truyền lại cho thế hệ sau.',
    effort: 'khoảng 20–30 phút',
    titlePlaceholder: 'Ví dụ: Lễ hội rước kiệu tháng Giêng',
  },
  {
    key: 'canh_quan',
    code: '4.1.4',
    seal: 'Cảnh',
    name: 'Tổ hợp cảnh quan',
    description:
      'Không gian làng cổ, cây cổ thụ, giếng nước, ao đình, đường ngõ và các cụm cảnh quan trên bản đồ.',
    effort: 'khoảng 15–30 phút',
    titlePlaceholder: 'Ví dụ: Cụm cổng làng, cây đa và ao đình đầu thôn',
  },
  {
    key: 'san_pham',
    code: '4.1.5',
    seal: 'Sản',
    name: 'Sản phẩm làng nghề',
    description:
      'Nghề thủ công, đặc sản địa phương, câu chuyện làm nghề, nguyên liệu và trải nghiệm dành cho du khách.',
    effort: 'khoảng 15–25 phút',
    titlePlaceholder: 'Ví dụ: Nghề làm giò chả truyền thống',
  },
];

export function getContributeGroup(formKey: string | undefined): ContributeGroupMeta | undefined {
  return CONTRIBUTE_GROUPS.find((g) => g.key === formKey);
}

export function formatVillageNaturalName(name: string | undefined): string {
  if (!name) return 'làng';
  const trimmed = name.trim();
  if (/^làng\s+/i.test(trimmed)) {
    return `làng ${trimmed.replace(/^làng\s+/i, '')}`;
  }
  return `làng ${trimmed}`;
}
