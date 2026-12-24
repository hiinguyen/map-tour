const VIETNAMESE_D = /[đĐ]/g;

// `đ`/`Đ` are precomposed codepoints, not base-letter + combining mark, so
// NFD normalization alone won't decompose them into a strippable diacritic —
// they need an explicit replacement before the generic mark-stripping pass.
export function foldVietnameseDiacritics(input: string): string {
  return input
    .replace(VIETNAMESE_D, (match) => (match === 'đ' ? 'd' : 'D'))
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

export function normalizeNameKey(input: string): string {
  return foldVietnameseDiacritics(input).replace(/\s+/g, ' ').trim();
}

export function slugifyVietnamese(input: string): string {
  return foldVietnameseDiacritics(input)
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}
