import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { NextFunction, Request, Response } from 'express';
import multer from 'multer';
import {
  ALLOWED_DOCUMENT_MIMES,
  buildEvidenceFilePath,
  getIncomingUploadsDir,
  MAX_IMAGE_BYTES,
  sanitizeOriginalName,
  sniffMagicBytes,
  type SniffedMime,
} from '../survey/surveyStorage.js';

export const MAX_RESOURCE_MEDIA_BYTES = MAX_IMAGE_BYTES; // 10 MB per §3.1

export const RESOURCE_EXT_BY_MIME: Readonly<Record<SniffedMime, string>> = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'application/pdf': '.pdf',
};

const ALLOWED_EXTS_BY_MIME: Readonly<Record<SniffedMime, ReadonlySet<string>>> = {
  'image/jpeg': new Set(['.jpg', '.jpeg']),
  'image/png': new Set(['.png']),
  'image/webp': new Set(['.webp']),
  'application/pdf': new Set(['.pdf']),
};

/**
 * Builds private resource media storage path strictly from validated UUIDs:
 * `<resourceUploadsDir>/<resourceId>/<mediaId>`, verifying containment inside `resourceUploadsDir`.
 */
export function buildResourceMediaFilePath(
  resourceUploadsDir: string,
  resourceId: string,
  mediaId: string,
): string {
  const rootDir = path.resolve(resourceUploadsDir);
  const target = buildEvidenceFilePath(rootDir, resourceId, mediaId);
  const rel = path.relative(rootDir, target);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('Resolved resource media path escapes private upload directory');
  }
  return target;
}

/**
 * Builds an RFC 5987 Content-Disposition header: `inline` for images, `attachment` for PDF.
 */
export function buildResourceContentDisposition(
  caption: string | null,
  contentType: SniffedMime,
): string {
  const disposition = contentType === 'application/pdf' ? 'attachment' : 'inline';
  const name = sanitizeOriginalName(caption ?? 'tep-minh-chung');
  const asciiFallback = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_') || 'file';
  const rfc5987Encoded = encodeURIComponent(name).replace(
    /[!'()*]/g,
    (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  );
  return `${disposition}; filename="${asciiFallback}"; filename*=UTF-8''${rfc5987Encoded}`;
}

export type ResourceMediaValidationResult =
  | { ok: true; mime: SniffedMime; ext: string; mediaKind: 'anh' | 'tai_lieu' }
  | { ok: false; status: 400 | 413; code: string; error: string };

/**
 * Verifies uploaded resource media (JPG/PNG/WEBP/PDF <= 10 MB) by inspecting magic bytes,
 * matching declared MIME, and rejecting misleading file extensions (e.g. PNG renamed .pdf).
 */
export function validateUploadedResourceMedia(params: {
  originalName: string;
  declaredMime: string;
  sizeBytes: number;
  headerBytes: Buffer;
}): ResourceMediaValidationResult {
  if (!Number.isFinite(params.sizeBytes) || params.sizeBytes <= 0) {
    return { ok: false, status: 400, code: 'empty_file', error: 'Tệp tải lên rỗng.' };
  }
  if (params.sizeBytes > MAX_RESOURCE_MEDIA_BYTES) {
    return {
      ok: false,
      status: 413,
      code: 'file_too_large',
      error: 'Dung lượng tệp vượt quá giới hạn cho phép (tối đa 10 MB).',
    };
  }

  const sniffed = sniffMagicBytes(params.headerBytes);
  if (!sniffed || !ALLOWED_DOCUMENT_MIMES.has(sniffed)) {
    return {
      ok: false,
      status: 400,
      code: 'invalid_file_content',
      error: 'Định dạng nội dung tệp không hợp lệ (chỉ chấp nhận JPG, PNG, WEBP hoặc PDF).',
    };
  }

  const declared = params.declaredMime.split(';')[0].trim().toLowerCase();
  if (declared && declared !== sniffed) {
    return {
      ok: false,
      status: 400,
      code: 'mime_mismatch',
      error: 'Loại tệp khai báo không khớp với nội dung thực tế của tệp.',
    };
  }

  const ext = path.extname(params.originalName.trim()).toLowerCase();
  if (ext && !ALLOWED_EXTS_BY_MIME[sniffed].has(ext)) {
    return {
      ok: false,
      status: 400,
      code: 'extension_mismatch',
      error: 'Đuôi tệp không khớp với nội dung thực tế của tệp.',
    };
  }

  return {
    ok: true,
    mime: sniffed,
    ext: RESOURCE_EXT_BY_MIME[sniffed],
    mediaKind: sniffed === 'application/pdf' ? 'tai_lieu' : 'anh',
  };
}

export function createResourceUploadMiddleware(resourceUploadsDir: string) {
  const incomingDir = getIncomingUploadsDir(resourceUploadsDir);
  fs.mkdirSync(incomingDir, { recursive: true });

  const upload = multer({
    storage: multer.diskStorage({
      destination: (_req, _file, callback) => {
        fs.mkdirSync(incomingDir, { recursive: true });
        callback(null, incomingDir);
      },
      filename: (_req, _file, callback) => {
        callback(null, `${crypto.randomUUID()}.upload`);
      },
    }),
    defParamCharset: 'utf8',
    limits: {
      fileSize: MAX_RESOURCE_MEDIA_BYTES,
      files: 1,
    },
  });

  return function handleResourceMediaUpload(req: Request, res: Response, next: NextFunction): void {
    upload.single('file')(req, res, (error: unknown) => {
      if (error && (res.headersSent || res.destroyed)) {
        return;
      }
      if (error instanceof multer.MulterError) {
        if (error.code === 'LIMIT_FILE_SIZE') {
          res.status(413).json({
            code: 'file_too_large',
            error: 'Dung lượng tệp vượt quá giới hạn tối đa 10 MB.',
          });
          return;
        }
        res.status(400).json({ error: `Lỗi tải tệp lên: ${error.message}` });
        return;
      }
      if (error) {
        res.status(400).json({ error: error instanceof Error ? error.message : 'Lỗi tải tệp lên.' });
        return;
      }
      next();
    });
  };
}
