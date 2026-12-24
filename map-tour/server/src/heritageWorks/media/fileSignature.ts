import path from 'node:path';
import { IamError } from '../../iam/errors.js';
import type { MediaAssetType } from '../db/types.js';

export const IMAGE_MAX_BYTES = 40 * 1024 * 1024; // 40 MB
export const DRAWING_MAX_BYTES = 40 * 1024 * 1024; // 40 MB
export const PANORAMA_MAX_BYTES = 40 * 1024 * 1024; // 40 MB
export const AUDIO_MAX_BYTES = 200 * 1024 * 1024; // 200 MB
export const VIDEO_MAX_BYTES = 500 * 1024 * 1024; // 500 MB
export const MODEL_3D_MAX_BYTES = 100 * 1024 * 1024; // 100 MB

/**
 * Maximum file size accepted in memory via multer.memoryStorage(); larger media types
 * (AUDIO/VIDEO) are streamed directly to a private temporary file inside RESOURCE_UPLOADS_DIR.
 */
export const IMAGE_MEMORY_LIMIT_BYTES = IMAGE_MAX_BYTES;

export const MEDIA_MAX_BYTES_BY_TYPE: Readonly<Record<MediaAssetType, number>> = {
  IMAGE: IMAGE_MAX_BYTES,
  DRAWING: DRAWING_MAX_BYTES,
  PANORAMA_360: PANORAMA_MAX_BYTES,
  AUDIO: AUDIO_MAX_BYTES,
  VIDEO: VIDEO_MAX_BYTES,
  MODEL_3D: MODEL_3D_MAX_BYTES,
};

export type SniffedMediaFamily = 'image' | 'audio' | 'video' | 'pdf';

export interface SniffedMediaFormat {
  mime: string;
  canonicalExt: string;
  allowedExtensions: readonly string[];
  allowedMimes: readonly string[];
  family: SniffedMediaFamily;
}

const JPEG_FORMAT: SniffedMediaFormat = {
  mime: 'image/jpeg',
  canonicalExt: '.jpg',
  allowedExtensions: ['.jpg', '.jpeg'],
  allowedMimes: ['image/jpeg', 'image/jpg'],
  family: 'image',
};

const PNG_FORMAT: SniffedMediaFormat = {
  mime: 'image/png',
  canonicalExt: '.png',
  allowedExtensions: ['.png'],
  allowedMimes: ['image/png'],
  family: 'image',
};

const WEBP_FORMAT: SniffedMediaFormat = {
  mime: 'image/webp',
  canonicalExt: '.webp',
  allowedExtensions: ['.webp'],
  allowedMimes: ['image/webp'],
  family: 'image',
};

const TIFF_FORMAT: SniffedMediaFormat = {
  mime: 'image/tiff',
  canonicalExt: '.tif',
  allowedExtensions: ['.tif', '.tiff'],
  allowedMimes: ['image/tiff'],
  family: 'image',
};

const PDF_FORMAT: SniffedMediaFormat = {
  mime: 'application/pdf',
  canonicalExt: '.pdf',
  allowedExtensions: ['.pdf'],
  allowedMimes: ['application/pdf'],
  family: 'pdf',
};

const MP3_FORMAT: SniffedMediaFormat = {
  mime: 'audio/mpeg',
  canonicalExt: '.mp3',
  allowedExtensions: ['.mp3'],
  allowedMimes: ['audio/mpeg', 'audio/mp3'],
  family: 'audio',
};

const WAV_FORMAT: SniffedMediaFormat = {
  mime: 'audio/wav',
  canonicalExt: '.wav',
  allowedExtensions: ['.wav'],
  allowedMimes: ['audio/wav', 'audio/wave', 'audio/x-wav'],
  family: 'audio',
};

const M4A_FORMAT: SniffedMediaFormat = {
  mime: 'audio/mp4',
  canonicalExt: '.m4a',
  allowedExtensions: ['.m4a'],
  allowedMimes: ['audio/mp4', 'audio/x-m4a', 'audio/m4a'],
  family: 'audio',
};

const MP4_VIDEO_FORMAT: SniffedMediaFormat = {
  mime: 'video/mp4',
  canonicalExt: '.mp4',
  allowedExtensions: ['.mp4', '.m4v'],
  allowedMimes: ['video/mp4'],
  family: 'video',
};

const KNOWN_CLAIMED_MEDIA_EXTENSIONS = new Set([
  '.jpg',
  '.jpeg',
  '.png',
  '.webp',
  '.tif',
  '.tiff',
  '.pdf',
  '.mp3',
  '.wav',
  '.m4a',
  '.mp4',
  '.m4v',
]);

const ALLOWED_MIMES_BY_ASSET_TYPE: Readonly<Record<MediaAssetType, ReadonlySet<string>>> = {
  IMAGE: new Set(['image/jpeg', 'image/png', 'image/webp', 'image/tiff']),
  // Architectural CAD floor plans / sections are commonly delivered as archival PDFs in addition to raster images.
  DRAWING: new Set(['image/jpeg', 'image/png', 'image/webp', 'image/tiff', 'application/pdf']),
  PANORAMA_360: new Set(['image/jpeg', 'image/png', 'image/webp', 'image/tiff']),
  AUDIO: new Set(['audio/mpeg', 'audio/mp4', 'audio/wav']),
  VIDEO: new Set(['video/mp4']),
  MODEL_3D: new Set(),
};

const AUDIO_FTYP_BRANDS = new Set(['M4A ', 'M4B ', 'M4P ', 'mp4a']);
const VIDEO_FTYP_BRANDS = new Set(['isom', 'iso2', 'mp41', 'mp42', 'avc1', 'M4V ', 'MSNV', 'dash']);

function readAscii(buf: Buffer, start: number, len: number): string {
  if (buf.length < start + len) return '';
  return buf.subarray(start, start + len).toString('ascii');
}

function sniffIsoBmff(header: Buffer, declaredMime?: string, ext?: string): SniffedMediaFormat | null {
  if (header.length < 12 || readAscii(header, 4, 4) !== 'ftyp') {
    return null;
  }
  const majorBrand = readAscii(header, 8, 4);
  const compatibleBrands: string[] = [];
  const boxSize = Math.min(header.readUInt32BE(0), header.length);
  for (let offset = 16; offset + 4 <= boxSize; offset += 4) {
    compatibleBrands.push(readAscii(header, offset, 4));
  }

  if (AUDIO_FTYP_BRANDS.has(majorBrand) || compatibleBrands.some((b) => AUDIO_FTYP_BRANDS.has(b))) {
    return M4A_FORMAT;
  }

  if (VIDEO_FTYP_BRANDS.has(majorBrand) || compatibleBrands.some((b) => VIDEO_FTYP_BRANDS.has(b))) {
    // Generic ISO BMFF containers (isom/mp42) can hold audio-only M4A when both ext and MIME declare M4A
    const lowerMime = declaredMime?.trim().toLowerCase() ?? '';
    if (ext === '.m4a' && M4A_FORMAT.allowedMimes.includes(lowerMime)) {
      return M4A_FORMAT;
    }
    return MP4_VIDEO_FORMAT;
  }

  return null;
}

/**
 * Inspects leading magic bytes of an uploaded media payload.
 * Never trusts file extensions or declared MIME types alone.
 */
export function sniffMediaSignature(
  header: Buffer,
  hints?: { declaredMime?: string; extension?: string },
): SniffedMediaFormat | null {
  if (!Buffer.isBuffer(header) || header.length < 4) {
    return null;
  }

  // JPEG: FF D8 FF
  if (header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff) {
    return JPEG_FORMAT;
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    header.length >= 8 &&
    header[0] === 0x89 &&
    header[1] === 0x50 &&
    header[2] === 0x4e &&
    header[3] === 0x47 &&
    header[4] === 0x0d &&
    header[5] === 0x0a &&
    header[6] === 0x1a &&
    header[7] === 0x0a
  ) {
    return PNG_FORMAT;
  }

  // RIFF container: WebP ("RIFF....WEBP") or WAV ("RIFF....WAVE")
  if (header.length >= 12 && readAscii(header, 0, 4) === 'RIFF') {
    const fourcc = readAscii(header, 8, 4);
    if (fourcc === 'WEBP') return WEBP_FORMAT;
    if (fourcc === 'WAVE') return WAV_FORMAT;
  }

  // TIFF: little-endian ("II*\0") or big-endian ("MM\0*")
  if (
    (header[0] === 0x49 && header[1] === 0x49 && header[2] === 0x2a && header[3] === 0x00) ||
    (header[0] === 0x4d && header[1] === 0x4d && header[2] === 0x00 && header[3] === 0x2a)
  ) {
    return TIFF_FORMAT;
  }

  // PDF: "%PDF-"
  if (header.length >= 5 && readAscii(header, 0, 5) === '%PDF-') {
    return PDF_FORMAT;
  }

  // ISO BMFF (M4A / MP4): "....ftyp"
  const isoFormat = sniffIsoBmff(header, hints?.declaredMime, hints?.extension);
  if (isoFormat) {
    return isoFormat;
  }

  // MP3: ID3v2 header ("ID3") or MPEG audio frame sync (11 set bits + valid MPEG layer)
  if (header[0] === 0x49 && header[1] === 0x44 && header[2] === 0x33) {
    return MP3_FORMAT;
  }
  if (
    header[0] === 0xff &&
    (header[1] & 0xe0) === 0xe0 &&
    (header[1] & 0x18) !== 0x08 &&
    (header[1] & 0x06) !== 0x00
  ) {
    return MP3_FORMAT;
  }

  return null;
}

export interface ValidateMediaSignatureInput {
  header: Buffer;
  declaredMime: string;
  originalName: string;
  byteSize: number;
  assetMediaType: MediaAssetType;
}

/**
 * Validates that an uploaded file's magic-byte signature, declared MIME type, and file extension
 * all agree AND are allowed for the target asset's `media_type`, within size limits.
 *
 * Throws `IamError`:
 * - 400 `empty_file` when byteSize <= 0
 * - 413 `file_too_large` when byteSize exceeds `MEDIA_MAX_BYTES_BY_TYPE[assetMediaType]`
 * - 422 `file_signature_mismatch` when magic bytes disagree with extension/MIME (e.g. .exe/.txt renamed .jpg)
 * - 415 `unsupported_media` when format is unsupported or incompatible with `assetMediaType`
 */
export function validateUploadedMediaSignature(
  input: ValidateMediaSignatureInput,
): SniffedMediaFormat {
  if (!Number.isFinite(input.byteSize) || input.byteSize <= 0) {
    throw new IamError(400, 'empty_file', 'Tệp tải lên rỗng.');
  }

  const maxBytes = MEDIA_MAX_BYTES_BY_TYPE[input.assetMediaType];
  if (input.byteSize > maxBytes) {
    throw new IamError(
      413,
      'file_too_large',
      `Dung lượng tệp vượt quá giới hạn cho phép đối với loại ${input.assetMediaType}.`,
      { byteSize: input.byteSize, maxBytes, mediaType: input.assetMediaType },
    );
  }

  const ext = path.extname((input.originalName ?? '').trim()).toLowerCase();
  const declaredMime = (input.declaredMime ?? '').trim().toLowerCase().split(';')[0].trim();

  const sniffed = sniffMediaSignature(input.header, { declaredMime, extension: ext });
  if (!sniffed) {
    if (KNOWN_CLAIMED_MEDIA_EXTENSIONS.has(ext)) {
      throw new IamError(
        422,
        'file_signature_mismatch',
        'Chữ ký tệp (magic bytes) không khớp với định dạng media đã khai báo.',
        { extension: ext, declaredMime },
      );
    }
    throw new IamError(
      415,
      'unsupported_media',
      'Định dạng tệp không được hỗ trợ.',
      { extension: ext, declaredMime },
    );
  }

  const extMatches = sniffed.allowedExtensions.includes(ext);
  const mimeMatches = sniffed.allowedMimes.includes(declaredMime);
  if (!extMatches || !mimeMatches) {
    throw new IamError(
      422,
      'file_signature_mismatch',
      'Chữ ký tệp, phần mở rộng và kiểu MIME khai báo không khớp nhau.',
      {
        detectedMime: sniffed.mime,
        declaredMime,
        extension: ext,
      },
    );
  }

  const allowedForAsset = ALLOWED_MIMES_BY_ASSET_TYPE[input.assetMediaType];
  if (!allowedForAsset.has(sniffed.mime)) {
    throw new IamError(
      415,
      'unsupported_media',
      `Định dạng ${sniffed.mime} không phù hợp với loại tài sản media ${input.assetMediaType}.`,
      { detectedMime: sniffed.mime, assetMediaType: input.assetMediaType },
    );
  }

  return sniffed;
}

export function usesStreamingUploadForMediaType(mediaType: MediaAssetType): boolean {
  return mediaType === 'AUDIO' || mediaType === 'VIDEO';
}

/**
 * MM-MEDIA-10 malware scanning hook (currently BLOCKED pending ClamAV infrastructure).
 */
export interface MalwareScanner {
  scanFile(filePath: string): Promise<{ clean: boolean; reason?: string }>;
}
