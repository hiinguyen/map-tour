import fs from 'node:fs/promises';
import path from 'node:path';
import type { MediaFieldType } from './formTypes.js';

export const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type SniffedMime = 'image/jpeg' | 'image/png' | 'image/webp' | 'application/pdf';

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const MAX_DOCUMENT_BYTES = 20 * 1024 * 1024;

export const ALLOWED_IMAGE_MIMES: ReadonlySet<SniffedMime> = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
]);

export const ALLOWED_DOCUMENT_MIMES: ReadonlySet<SniffedMime> = new Set([
  'image/jpeg',
  'image/png',
  'image/webp',
  'application/pdf',
]);

export function isUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_REGEX.test(value);
}

/**
 * Inspects leading file bytes to detect supported evidence MIME types.
 */
export function sniffMagicBytes(buf: Buffer): SniffedMime | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  if (buf.length >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-') {
    return 'application/pdf';
  }
  return null;
}

export type EvidenceValidationResult =
  | { ok: true; mime: SniffedMime; mediaKind: 'anh' | 'tai_lieu' }
  | { ok: false; status: 400 | 413; error: string };

export function validateUploadedEvidence(params: {
  fieldType: MediaFieldType;
  declaredMime: string;
  sizeBytes: number;
  headerBytes: Buffer;
}): EvidenceValidationResult {
  const maxBytes = params.fieldType === 'images' ? MAX_IMAGE_BYTES : MAX_DOCUMENT_BYTES;
  const maxMb = params.fieldType === 'images' ? 10 : 20;

  if (!Number.isFinite(params.sizeBytes) || params.sizeBytes <= 0) {
    return { ok: false, status: 400, error: 'Tệp tải lên rỗng.' };
  }
  if (params.sizeBytes > maxBytes) {
    return { ok: false, status: 413, error: `Dung lượng tệp vượt quá giới hạn cho phép (tối đa ${maxMb} MB).` };
  }

  const sniffed = sniffMagicBytes(params.headerBytes);
  if (!sniffed) {
    return {
      ok: false,
      status: 400,
      error: 'Định dạng nội dung tệp không hợp lệ hoặc không được hỗ trợ.',
    };
  }

  const declared = params.declaredMime.split(';')[0].trim().toLowerCase();
  if (declared !== sniffed) {
    return {
      ok: false,
      status: 400,
      error: 'Loại tệp khai báo không khớp với nội dung thực tế của tệp.',
    };
  }

  const allowed = params.fieldType === 'images' ? ALLOWED_IMAGE_MIMES : ALLOWED_DOCUMENT_MIMES;
  if (!allowed.has(sniffed)) {
    const msg =
      params.fieldType === 'images'
        ? 'Trường ảnh chỉ chấp nhận định dạng JPG, PNG hoặc WEBP.'
        : 'Trường tài liệu chỉ chấp nhận định dạng PDF, JPG, PNG hoặc WEBP.';
    return { ok: false, status: 400, error: msg };
  }

  const mediaKind: 'anh' | 'tai_lieu' =
    params.fieldType === 'images' ? 'anh' : sniffed === 'application/pdf' ? 'tai_lieu' : 'anh';

  return { ok: true, mime: sniffed, mediaKind };
}

/**
 * Builds private evidence storage path strictly from validated UUIDs:
 * `<surveyUploadsDir>/<recordId>/<mediaId>`.
 */
export function buildEvidenceFilePath(surveyUploadsDir: string, recordId: string, mediaId: string): string {
  if (!isUuid(recordId) || !isUuid(mediaId)) {
    throw new Error('Invalid UUID for evidence storage path');
  }
  return path.join(path.resolve(surveyUploadsDir), recordId.toLowerCase(), mediaId.toLowerCase());
}

export function getIncomingUploadsDir(surveyUploadsDir: string): string {
  return path.join(path.resolve(surveyUploadsDir), '.incoming');
}

/**
 * Sanitizes an uploaded filename for display/caption: strips directory components
 * (POSIX & Windows), removes control chars including U+0000, collapses whitespace,
 * and caps length to 200 characters.
 */
export function sanitizeOriginalName(rawName: string): string {
  const normalizedSlashes = rawName.replace(/\\/g, '/');
  const base = path.posix.basename(normalizedSlashes);
  const cleaned = base
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 200)
    .trim();
  return cleaned.length > 0 ? cleaned : 'tep-dinh-kem';
}

/**
 * Builds an RFC 5987 inline Content-Disposition header with safe ASCII fallback.
 */
export function buildInlineContentDisposition(caption: string | null): string {
  const name = sanitizeOriginalName(caption ?? 'tep-dinh-kem');
  const asciiFallback = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_') || 'file';
  const rfc5987Encoded = encodeURIComponent(name).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `inline; filename="${asciiFallback}"; filename*=UTF-8''${rfc5987Encoded}`;
}

export async function readMagicHeader(filePath: string, byteCount = 16): Promise<Buffer> {
  const handle = await fs.open(filePath, 'r');
  try {
    const buf = Buffer.alloc(byteCount);
    const { bytesRead } = await handle.read(buf, 0, byteCount, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}
