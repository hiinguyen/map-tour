import crypto from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { IamError } from '../../iam/errors.js';
import {
  AUDIO_MAX_BYTES,
  IMAGE_MAX_BYTES,
  sniffMediaSignature,
  validateUploadedMediaSignature,
  VIDEO_MAX_BYTES,
} from './fileSignature.js';
import { signMediaToken, verifySignedMediaToken } from './signing.js';
import { buildMediaStorageKey, resolvePrivateMediaPath } from './storage.js';

function expectIamError(fn: () => unknown, expectedStatus: number, expectedCode: string): void {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(caught, `Expected IamError(${expectedStatus}, ${expectedCode})`).toBeInstanceOf(IamError);
  const err = caught as IamError;
  expect(err.status).toBe(expectedStatus);
  expect(err.code).toBe(expectedCode);
}

describe('WP 3.4.6 — Media file signature, storage traversal, and HMAC signing unit tests (T09/T29)', () => {
  it('T09: validates magic bytes + MIME + extension + asset media_type and rejects disguised/mismatched/oversized payloads', async () => {
    const jpegBuf = await sharp({
      create: { width: 16, height: 16, channels: 3, background: { r: 180, g: 120, b: 60 } },
    })
      .jpeg()
      .toBuffer();

    const pngBuf = await sharp({
      create: { width: 16, height: 16, channels: 4, background: { r: 10, g: 20, b: 30, alpha: 1 } },
    })
      .png()
      .toBuffer();

    // Valid JPEG for IMAGE
    const okJpg = validateUploadedMediaSignature({
      header: jpegBuf.subarray(0, 64),
      declaredMime: 'image/jpeg',
      originalName: 'photo.jpg',
      byteSize: jpegBuf.byteLength,
      assetMediaType: 'IMAGE',
    });
    expect(okJpg.mime).toBe('image/jpeg');

    // Disguised Windows .exe (MZ header) renamed to .jpg -> 422 file_signature_mismatch
    const fakeExe = Buffer.from('MZ\x90\x00\x03\x00\x00\x00fake-pe-executable', 'latin1');
    expectIamError(
      () =>
        validateUploadedMediaSignature({
          header: fakeExe,
          declaredMime: 'image/jpeg',
          originalName: 'malicious.jpg',
          byteSize: fakeExe.byteLength,
          assetMediaType: 'IMAGE',
        }),
      422,
      'file_signature_mismatch',
    );

    // Plain text renamed to .jpg -> 422 file_signature_mismatch
    const fakeTxt = Buffer.from('Hello, this is plain text masquerading as an image.');
    expectIamError(
      () =>
        validateUploadedMediaSignature({
          header: fakeTxt,
          declaredMime: 'image/jpeg',
          originalName: 'notes.jpg',
          byteSize: fakeTxt.byteLength,
          assetMediaType: 'IMAGE',
        }),
      422,
      'file_signature_mismatch',
    );

    // Real PNG bytes with .jpg extension or image/jpeg MIME -> 422 file_signature_mismatch
    expectIamError(
      () =>
        validateUploadedMediaSignature({
          header: pngBuf.subarray(0, 64),
          declaredMime: 'image/jpeg',
          originalName: 'actually-png.jpg',
          byteSize: pngBuf.byteLength,
          assetMediaType: 'IMAGE',
        }),
      422,
      'file_signature_mismatch',
    );
    expectIamError(
      () =>
        validateUploadedMediaSignature({
          header: pngBuf.subarray(0, 64),
          declaredMime: 'image/png',
          originalName: 'wrong-ext.jpg',
          byteSize: pngBuf.byteLength,
          assetMediaType: 'IMAGE',
        }),
      422,
      'file_signature_mismatch',
    );

    // PDF allowed for DRAWING, rejected (415) for IMAGE
    const pdfHeader = Buffer.from('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n');
    expect(
      validateUploadedMediaSignature({
        header: pdfHeader,
        declaredMime: 'application/pdf',
        originalName: 'plan.pdf',
        byteSize: 1024,
        assetMediaType: 'DRAWING',
      }).mime,
    ).toBe('application/pdf');
    expectIamError(
      () =>
        validateUploadedMediaSignature({
          header: pdfHeader,
          declaredMime: 'application/pdf',
          originalName: 'plan.pdf',
          byteSize: 1024,
          assetMediaType: 'IMAGE',
        }),
      415,
      'unsupported_media',
    );

    // Sniff MP3, WAV, M4A, MP4 headers
    expect(sniffMediaSignature(Buffer.from([0x49, 0x44, 0x33, 0x03, 0x00, 0x00]))?.mime).toBe(
      'audio/mpeg',
    );
    const wavHeader = Buffer.from('RIFF\x24\x00\x00\x00WAVEfmt ', 'latin1');
    expect(sniffMediaSignature(wavHeader)?.mime).toBe('audio/wav');
    const mp4Header = Buffer.from([
      0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02,
      0x00, 0x69, 0x73, 0x6f, 0x6d, 0x6d, 0x70, 0x34, 0x31,
    ]);
    expect(sniffMediaSignature(mp4Header)?.mime).toBe('video/mp4');

    // Oversize rejected with 413 file_too_large per media type
    expectIamError(
      () =>
        validateUploadedMediaSignature({
          header: jpegBuf.subarray(0, 64),
          declaredMime: 'image/jpeg',
          originalName: 'huge.jpg',
          byteSize: IMAGE_MAX_BYTES + 1,
          assetMediaType: 'IMAGE',
        }),
      413,
      'file_too_large',
    );
    expectIamError(
      () =>
        validateUploadedMediaSignature({
          header: wavHeader,
          declaredMime: 'audio/wav',
          originalName: 'huge.wav',
          byteSize: AUDIO_MAX_BYTES + 1,
          assetMediaType: 'AUDIO',
        }),
      413,
      'file_too_large',
    );
    expectIamError(
      () =>
        validateUploadedMediaSignature({
          header: mp4Header,
          declaredMime: 'video/mp4',
          originalName: 'huge.mp4',
          byteSize: VIDEO_MAX_BYTES + 1,
          assetMediaType: 'VIDEO',
        }),
      413,
      'file_too_large',
    );
  });

  it('generates safe code-based storage keys and rejects all path traversal attempts', () => {
    const key = buildMediaStorageKey({
      assetCode: 'LC-KT-001-CTI-IMG-0007',
      version: 2,
      variant: 'master',
      extension: '.jpg',
    });
    expect(key).toBe('works/media/LC/LC-KT-001-CTI-IMG-0007/v2/master.jpg');

    const rootDir = path.join(os.tmpdir(), 'mt-private-storage-unit-test');
    const resolved = resolvePrivateMediaPath(rootDir, key);
    expect(resolved.startsWith(path.resolve(rootDir) + path.sep)).toBe(true);

    for (const badKey of [
      '',
      '../etc/passwd',
      'works/media/../../etc/passwd',
      '/etc/passwd',
      'C:/Windows/win.ini',
      'works\\media\\file.jpg',
      'works/media/file\u0000.jpg',
      'works/media/./file.jpg',
    ]) {
      expectIamError(() => resolvePrivateMediaPath(rootDir, badKey), 400, 'invalid_storage_key');
    }
  });

  it('T29: signs and verifies HMAC-SHA256 media tokens with constant-time compare, TTL cap, expiry 403, tamper 403, wrong variant 403, and fail-closed 503 without key', () => {
    const testKey = crypto.randomBytes(32);
    const provider = () => testKey;
    const assetId = crypto.randomUUID();
    const t0 = 1_700_000_000_000;

    const signed = signMediaToken({
      assetId,
      variant: 'web',
      version: 2,
      ttlSeconds: 120,
      nowMs: t0,
      signingKeyProvider: provider,
    });
    expect(signed.url).toBe(`/api/v1/media-files/${signed.token}`);

    // Valid before expiry
    const verified = verifySignedMediaToken(signed.token, {
      nowMs: t0 + 30_000,
      expectedVariant: 'web',
      signingKeyProvider: provider,
    });
    expect(verified).toMatchObject({
      assetId,
      variant: 'web',
      version: 2,
      remainingTtlSeconds: 90,
    });

    // Expired -> 403 signed_url_expired
    expectIamError(
      () =>
        verifySignedMediaToken(signed.token, {
          nowMs: t0 + 121_000,
          signingKeyProvider: provider,
        }),
      403,
      'signed_url_expired',
    );

    // Tampered token (flipped char in signature) -> 403 invalid_signature
    const tampered =
      signed.token.slice(0, -1) + (signed.token.endsWith('A') ? 'B' : 'A');
    expectIamError(
      () =>
        verifySignedMediaToken(tampered, {
          nowMs: t0 + 10_000,
          signingKeyProvider: provider,
        }),
      403,
      'invalid_signature',
    );

    // Wrong variant -> 403 invalid_signature
    expectIamError(
      () =>
        verifySignedMediaToken(signed.token, {
          nowMs: t0 + 10_000,
          expectedVariant: 'master',
          signingKeyProvider: provider,
        }),
      403,
      'invalid_signature',
    );

    // TTL > 300s rejected
    expectIamError(
      () =>
        signMediaToken({
          assetId,
          variant: 'web',
          version: 1,
          ttlSeconds: 301,
          nowMs: t0,
          signingKeyProvider: provider,
        }),
      400,
      'invalid_ttl',
    );

    // Missing key (e.g. production without HERITAGE_MEDIA_SIGNING_KEY) -> 503 fail closed
    expectIamError(
      () =>
        signMediaToken({
          assetId,
          variant: 'web',
          version: 1,
          signingKeyProvider: () => null,
        }),
      503,
      'signing_key_not_configured',
    );
    expectIamError(
      () =>
        verifySignedMediaToken(signed.token, {
          nowMs: t0 + 10_000,
          signingKeyProvider: () => null,
        }),
      503,
      'signing_key_not_configured',
    );
  });
});
