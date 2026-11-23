import type { FormDef } from '../formTypes.js';
import { CANH_QUAN_FORM } from './canhQuan.js';
import { KIEN_TRUC_FORM } from './kienTruc.js';
import { MY_THUAT_FORM } from './myThuat.js';
import { PHI_VAT_THE_FORM } from './phiVatThe.js';
import { SAN_PHAM_FORM } from './sanPham.js';

export const SURVEY_FORMS: FormDef[] = [
  KIEN_TRUC_FORM,
  MY_THUAT_FORM,
  PHI_VAT_THE_FORM,
  CANH_QUAN_FORM,
  SAN_PHAM_FORM,
];

const FORMS_BY_KEY = new Map<string, FormDef>(SURVEY_FORMS.map((form) => [form.key, form]));

export function getSurveyForm(key: string): FormDef | undefined {
  return FORMS_BY_KEY.get(key);
}
