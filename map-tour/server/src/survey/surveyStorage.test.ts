import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildEvidenceFilePath,
  buildInlineContentDisposition,
  MAX_DOCUMENT_BYTES,
  MAX_IMAGE_BYTES,
  sanitizeOriginalName,
  sniffMagicBytes,
  validateUploadedEvidence,
} from './surveyStorage.js';

const JPEG_HEADER = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const PNG_HEADER = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
const WEBP_HEADER = Buffer.from('RIFF\x24\x00\x00\x00WEBP', 'binary');
const PDF_HEADER = Buffer.from('%PDF-1.7\n', 'ascii');
const TEXT_HEADER = Buffer.from('hello world', 'utf-8');

describe('surveyStorage', () => {
  it('sniffs JPEG, PNG, WEBP, and PDF magic bytes and rejects unknown bytes', () => {
    expect(sniffMagicBytes(JPEG_HEADER)).toBe('image/jpeg');
    expect(sniffMagicBytes(PNG_HEADER)).toBe('image/png');
    expect(sniffMagicBytes(WEBP_HEADER)).toBe('image/webp');
    expect(sniffMagicBytes(PDF_HEADER)).toBe('application/pdf');
    expect(sniffMagicBytes(TEXT_HEADER)).toBeNull();
    expect(sniffMagicBytes(Buffer.alloc(0))).toBeNull();
  });

  it('validates evidence size, declared vs sniffed MIME, and field type rules', () => {
    expect(
      validateUploadedEvidence({
        fieldType: 'images',
        declaredMime: 'image/png',
        sizeBytes: 1024,
        headerBytes: PNG_HEADER,
      }),
    ).toEqual({ ok: true, mime: 'image/png', mediaKind: 'anh' });

    expect(
      validateUploadedEvidence({
        fieldType: 'documents',
        declaredMime: 'application/pdf',
        sizeBytes: 2048,
        headerBytes: PDF_HEADER,
      }),
    ).toEqual({ ok: true, mime: 'application/pdf', mediaKind: 'tai_lieu' });

    expect(
      validateUploadedEvidence({
        fieldType: 'documents',
        declaredMime: 'image/jpeg',
        sizeBytes: 2048,
        headerBytes: JPEG_HEADER,
      }),
    ).toEqual({ ok: true, mime: 'image/jpeg', mediaKind: 'anh' });

    // PDF rejected in images field
    expect(
      validateUploadedEvidence({
        fieldType: 'images',
        declaredMime: 'application/pdf',
        sizeBytes: 1024,
        headerBytes: PDF_HEADER,
      }),
    ).toMatchObject({ ok: false, status: 400 });

    // Spoofed declared MIME rejected
    expect(
      validateUploadedEvidence({
        fieldType: 'images',
        declaredMime: 'image/png',
        sizeBytes: 1024,
        headerBytes: JPEG_HEADER,
      }),
    ).toMatchObject({ ok: false, status: 400 });

    // Unknown bytes declared as PNG rejected
    expect(
      validateUploadedEvidence({
        fieldType: 'images',
        declaredMime: 'image/png',
        sizeBytes: 1024,
        headerBytes: TEXT_HEADER,
      }),
    ).toMatchObject({ ok: false, status: 400 });

    // Image over 10 MB -> 413
    expect(
      validateUploadedEvidence({
        fieldType: 'images',
        declaredMime: 'image/png',
        sizeBytes: MAX_IMAGE_BYTES + 1,
        headerBytes: PNG_HEADER,
      }),
    ).toMatchObject({ ok: false, status: 413 });

    // Document over 20 MB -> 413
    expect(
      validateUploadedEvidence({
        fieldType: 'documents',
        declaredMime: 'application/pdf',
        sizeBytes: MAX_DOCUMENT_BYTES + 1,
        headerBytes: PDF_HEADER,
      }),
    ).toMatchObject({ ok: false, status: 413 });
  });

  it('builds storage paths strictly from validated UUIDs', () => {
    const recId = '11111111-1111-4111-8111-111111111111';
    const mediaId = '22222222-2222-4222-8222-222222222222';
    const p = buildEvidenceFilePath('/tmp/private-surveys', recId, mediaId);
    expect(p).toBe(path.join('/tmp/private-surveys', recId, mediaId));

    expect(() => buildEvidenceFilePath('/tmp/private-surveys', '../etc', mediaId)).toThrow();
    expect(() => buildEvidenceFilePath('/tmp/private-surveys', recId, 'passwd')).toThrow();
  });

  it('sanitizes original filenames by stripping paths, control chars, whitespace, and capping length', () => {
    expect(sanitizeOriginalName('../../secret/Ảnh\u0000  khảo\t\nsát.png')).toBe('Ảnh khảo sát.png');
    expect(sanitizeOriginalName('C:\\Users\\admin\\Báo cáo.pdf')).toBe('Báo cáo.pdf');
    expect(sanitizeOriginalName('a'.repeat(250)).length).toBe(200);
    expect(sanitizeOriginalName('\u0000\n\t   ')).toBe('tep-dinh-kem');
  });

  it('builds RFC 5987 inline Content-Disposition header', () => {
    const header = buildInlineContentDisposition('Ảnh đình làng.png');
    expect(header.startsWith('inline; filename="')).toBe(true);
    expect(header).toContain("filename*=UTF-8''");
    expect(header).toContain(encodeURIComponent('Ảnh đình làng.png'));
  });
});
