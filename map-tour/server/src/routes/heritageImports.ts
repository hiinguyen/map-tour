import cors from 'cors';
import express, { Router, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { pool } from '../db.js';
import {
  commitImport,
  discardImport,
  getImportBatchDetail,
  stageImport,
  updateItemMapping,
  type ImportActorContext,
} from '../heritageWorks/import/service.js';
import { requirePermission, type ScopeResolution, type ScopeResolver } from '../iam/authorize.js';
import { IamError, iamErrorHandler, iamNotFoundHandler, sendIamError } from '../iam/errors.js';
import { defaultKeyProvider, type KeyProvider } from '../iam/keys.js';
import { defaultMfaKeyProvider, type MfaKeyProvider } from '../iam/mfaCrypto.js';
import type { Principal } from '../iam/principal.js';
import { getAllowedOrigins } from '../iam/routes/cookies.js';
import { anyScopeResolver } from '../iam/scopeResolvers.js';
import { createAuthenticateAdmin } from '../middleware/authenticate.js';
import { MAX_IMPORT_FILE_BYTES } from '../resourceImport/detect.js';
import { SurveyHttpError } from '../survey/surveyCommon.js';
import { isUuid } from '../survey/surveyStorage.js';

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const ALLOWED_UPLOAD_MIMES = new Set([
  XLSX_MIME,
  'application/octet-stream',
  'application/zip',
  'application/x-zip-compressed',
]);

export interface HeritageImportsRouterOptions {
  keyProvider?: KeyProvider;
  mfaKeyProvider?: MfaKeyProvider;
  corsOrigin?: string;
}

const heritageImportUpload = multer({
  storage: multer.memoryStorage(),
  defParamCharset: 'utf8',
  limits: {
    fileSize: MAX_IMPORT_FILE_BYTES,
    files: 1,
  },
  fileFilter: (_req, file, cb) => {
    const lowerName = (file.originalname ?? '').trim().toLowerCase();
    const hasXlsxExt = lowerName.endsWith('.xlsx');
    const mimeOk = !file.mimetype || ALLOWED_UPLOAD_MIMES.has(file.mimetype.toLowerCase());
    if (!hasXlsxExt || !mimeOk) {
      cb(
        new IamError(
          415,
          'unsupported_media',
          'Chỉ chấp nhận tệp bảng tính Excel định dạng .xlsx.',
        ),
      );
      return;
    }
    cb(null, true);
  },
});

function handleHeritageImportUpload(req: Request, res: Response, next: NextFunction): void {
  heritageImportUpload.single('file')(req, res, (error: unknown) => {
    if (error && (res.headersSent || res.destroyed)) {
      return;
    }
    if (error instanceof multer.MulterError) {
      if (error.code === 'LIMIT_FILE_SIZE') {
        sendIamError(
          res,
          413,
          'file_too_large',
          'Dung lượng tệp vượt quá giới hạn tối đa 10 MB.',
        );
        return;
      }
      sendIamError(res, 400, 'upload_error', `Lỗi tải tệp lên: ${error.message}`);
      return;
    }
    if (error instanceof IamError) {
      sendIamError(res, error.status, error.code, error.message, error.details);
      return;
    }
    if (error) {
      sendIamError(
        res,
        400,
        'upload_error',
        error instanceof Error ? error.message : 'Lỗi tải tệp lên.',
      );
      return;
    }
    next();
  });
}

function requireIamUserSession(req: Request, res: Response, next: NextFunction): void {
  const principal = req.principal;
  if (!principal) {
    sendIamError(res, 401, 'unauthenticated', 'Yêu cầu xác thực phiên người dùng IAM.');
    return;
  }
  if (principal.kind !== 'user') {
    sendIamError(
      res,
      403,
      'iam_session_required',
      'API WP 3.4.6 không chấp nhận khoá quản trị dùng chung; vui lòng sử dụng phiên người dùng IAM.',
    );
    return;
  }
  next();
}

function getUserPrincipal(req: Request): Principal {
  if (!req.principal || req.principal.kind !== 'user') {
    throw new IamError(403, 'iam_session_required', 'Yêu cầu phiên người dùng IAM.');
  }
  return req.principal;
}

function buildActorContext(req: Request, route: string): ImportActorContext {
  const principal = getUserPrincipal(req);
  return {
    userId: principal.userId,
    actorLabel: principal.email,
    ip: req.ip || req.socket?.remoteAddress || null,
    correlationId: req.correlationId ?? null,
    httpMethod: req.method,
    route,
  };
}

async function resolveVillageIdInput(raw: unknown): Promise<string | null> {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  if (isUuid(trimmed)) {
    const res = await pool.query<{ id: string }>(
      'SELECT id FROM villages WHERE id = $1 LIMIT 1',
      [trimmed],
    );
    return res.rows[0]?.id ?? null;
  }
  const res = await pool.query<{ id: string }>(
    'SELECT id FROM villages WHERE slug = $1 LIMIT 1',
    [trimmed],
  );
  return res.rows[0]?.id ?? null;
}

const createImportVillageResolver: ScopeResolver = async (req: Request): Promise<ScopeResolution> => {
  const body =
    typeof req.body === 'object' && req.body !== null
      ? (req.body as Record<string, unknown>)
      : {};
  const villageId = await resolveVillageIdInput(body.villageId);
  return { kind: 'create', villageId };
};

const importBatchVillageResolver: ScopeResolver = async (req: Request): Promise<ScopeResolution> => {
  const id = req.params.id;
  if (!id || !isUuid(id)) {
    return { kind: 'entity', villageId: null, exists: false };
  }
  const res = await pool.query<{ village_id: string | null }>(
    'SELECT village_id FROM work_import_batches WHERE id = $1 LIMIT 1',
    [id],
  );
  if (res.rowCount === 0) {
    return { kind: 'entity', villageId: null, exists: false };
  }
  return { kind: 'entity', villageId: res.rows[0].village_id, exists: true };
};

function readBodyString(body: Record<string, unknown>, key: string): string {
  const val = body[key];
  return typeof val === 'string' ? val.trim() : '';
}

function heritageImportErrorHandler(
  error: unknown,
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  if (error instanceof SurveyHttpError) {
    sendIamError(
      res,
      error.status,
      error.code ?? 'invalid_request',
      error.message,
      error.details,
    );
    return;
  }
  iamErrorHandler(error, req, res, next);
}

export function createHeritageImportsRouter(options?: HeritageImportsRouterOptions): Router {
  const router = Router();
  const keyProvider = options?.keyProvider ?? defaultKeyProvider;
  const mfaKeyProvider = options?.mfaKeyProvider ?? defaultMfaKeyProvider;
  const allowedOrigins = getAllowedOrigins(options?.corsOrigin);

  router.use(
    cors({
      origin: allowedOrigins.length === 1 ? allowedOrigins[0] : allowedOrigins,
      credentials: true,
    }),
  );
  router.use(express.json({ limit: '64kb' }));
  router.use(createAuthenticateAdmin({ keyProvider, mfaKeyProvider }));
  router.use(requireIamUserSession);

  // POST /api/v1/imports — multipart: file, profile=A|B, sheet, villageId, resourceId?
  router.post(
    '/',
    requirePermission('resource.C', anyScopeResolver),
    handleHeritageImportUpload,
    requirePermission('resource.C', createImportVillageResolver),
    async (req, res, next) => {
      try {
        if (!req.file) {
          sendIamError(res, 400, 'file_missing', 'Thiếu tệp nhập dữ liệu (field "file").');
          return;
        }
        const body =
          typeof req.body === 'object' && req.body !== null
            ? (req.body as Record<string, unknown>)
            : {};
        const profile = readBodyString(body, 'profile');
        const sheet = readBodyString(body, 'sheet');
        const rawVillage = readBodyString(body, 'villageId');
        const resourceId = readBodyString(body, 'resourceId') || null;

        const resolvedVillageId = await resolveVillageIdInput(rawVillage);
        const villageId = resolvedVillageId ?? rawVillage;

        const result = await stageImport(pool, {
          buffer: req.file.buffer,
          fileName: req.file.originalname,
          profile,
          sheet,
          villageId,
          resourceId,
          actor: buildActorContext(req, '/api/v1/imports'),
        });

        res.status(result.reused ? 200 : 201).json(result);
      } catch (error) {
        next(error);
      }
    },
  );

  // GET /api/v1/imports/:id
  router.get(
    '/:id',
    requirePermission('resource.V', importBatchVillageResolver),
    async (req, res, next) => {
      try {
        const detail = await getImportBatchDetail(pool, req.params.id);
        res.json(detail);
      } catch (error) {
        next(error);
      }
    },
  );

  // PATCH /api/v1/imports/:id/items/:itemId
  router.patch(
    '/:id/items/:itemId',
    requirePermission('resource.U', importBatchVillageResolver),
    async (req, res, next) => {
      try {
        const item = await updateItemMapping(
          pool,
          req.params.id,
          req.params.itemId,
          req.body,
          buildActorContext(req, '/api/v1/imports/:id/items/:itemId'),
        );
        res.json({ item });
      } catch (error) {
        next(error);
      }
    },
  );

  // POST /api/v1/imports/:id/commit
  router.post(
    '/:id/commit',
    requirePermission('resource.C', importBatchVillageResolver),
    async (req, res, next) => {
      try {
        const result = await commitImport(
          pool,
          req.params.id,
          buildActorContext(req, '/api/v1/imports/:id/commit'),
        );
        res.json(result);
      } catch (error) {
        next(error);
      }
    },
  );

  // POST /api/v1/imports/:id/discard
  router.post(
    '/:id/discard',
    requirePermission('resource.C', importBatchVillageResolver),
    async (req, res, next) => {
      try {
        const result = await discardImport(
          pool,
          req.params.id,
          buildActorContext(req, '/api/v1/imports/:id/discard'),
        );
        res.json(result);
      } catch (error) {
        next(error);
      }
    },
  );

  router.use(iamNotFoundHandler);
  router.use(heritageImportErrorHandler);

  return router;
}
