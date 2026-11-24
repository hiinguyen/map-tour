import crypto from 'node:crypto';
import fs from 'node:fs';
import type { NextFunction, Request, Response } from 'express';
import multer from 'multer';
import { SurveyHttpError } from '../survey/surveyCommon.js';
import { getIncomingUploadsDir, MAX_DOCUMENT_BYTES } from '../survey/surveyStorage.js';

export function createEvidenceUploadMiddleware(surveyUploadsDir: string) {
  const incomingDir = getIncomingUploadsDir(surveyUploadsDir);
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
      fileSize: MAX_DOCUMENT_BYTES,
      files: 1,
    },
  });

  return function handleEvidenceUpload(req: Request, res: Response, next: NextFunction): void {
    upload.single('file')(req, res, (error: unknown) => {
      if (error && (res.headersSent || res.destroyed)) {
        return;
      }
      if (error instanceof multer.MulterError) {
        if (error.code === 'LIMIT_FILE_SIZE') {
          res.status(413).json({ error: 'Dung lượng tệp vượt quá giới hạn tối đa 20 MB.' });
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

export function handleSurveyError(error: unknown, res: Response, next: NextFunction): void {
  if (error instanceof SurveyHttpError) {
    const body: Record<string, unknown> = { ...(error.details ?? {}), error: error.message };
    if (error.code) body.code = error.code;
    if (error.errors) body.errors = error.errors;
    res.status(error.status).json(body);
    return;
  }
  next(error);
}
