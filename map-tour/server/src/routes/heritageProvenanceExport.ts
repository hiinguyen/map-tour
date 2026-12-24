import cors from 'cors';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { pool } from '../db.js';
import {
  exportWorkProvenance,
  serializeProvenanceCsv,
} from '../heritageWorks/publicApi/provenanceExport.js';
import type { WorkflowActorContext } from '../heritageWorks/workflow/service.js';
import {
  requirePermission,
  type ScopeResolution,
  type ScopeResolver,
} from '../iam/authorize.js';
import { IamError, iamErrorHandler, sendIamError } from '../iam/errors.js';
import { defaultKeyProvider, type KeyProvider } from '../iam/keys.js';
import { defaultMfaKeyProvider, type MfaKeyProvider } from '../iam/mfaCrypto.js';
import type { Principal } from '../iam/principal.js';
import { getAllowedOrigins } from '../iam/routes/cookies.js';
import { createAuthenticateAdmin } from '../middleware/authenticate.js';
import { isUuid } from '../survey/surveyStorage.js';

export interface HeritageProvenanceExportRouterOptions {
  keyProvider?: KeyProvider;
  mfaKeyProvider?: MfaKeyProvider;
  corsOrigin?: string;
}

const PROVENANCE_PREFLIGHT_RE = /^\/[^/]+\/provenance-export\/?$/;

function requireIamUserSession(req: Request, res: Response, next: NextFunction): void {
  if (!req.principal || req.principal.kind !== 'user') {
    sendIamError(
      res,
      403,
      'iam_session_required',
      'Xuất ánh xạ nguồn hồ sơ công trình yêu cầu phiên đăng nhập IAM (không hỗ trợ khóa quản trị cũ).',
    );
    return;
  }
  next();
}

function buildActorContext(req: Request, route: string): WorkflowActorContext {
  const principal = req.principal as Principal | undefined;
  if (!principal || principal.kind !== 'user') {
    throw new IamError(403, 'iam_session_required', 'Yêu cầu phiên người dùng IAM.');
  }
  return {
    userId: principal.userId,
    actorLabel: principal.email,
    ip: req.ip || req.socket?.remoteAddress || null,
    correlationId: req.correlationId ?? null,
    httpMethod: req.method,
    route,
  };
}

const workVillageResolver: ScopeResolver = async (req: Request): Promise<ScopeResolution> => {
  const id = req.params.id;
  if (!id || !isUuid(id)) {
    return { kind: 'entity', villageId: null, exists: false };
  }
  const res = await pool.query<{ village_id: string | null }>(
    `SELECT tr.village_id
       FROM heritage_works hw
       JOIN tourism_resources tr ON tr.id = hw.resource_id
      WHERE hw.id = $1
      LIMIT 1`,
    [id],
  );
  if (res.rowCount === 0) {
    return { kind: 'entity', villageId: null, exists: false };
  }
  return { kind: 'entity', villageId: res.rows[0].village_id, exists: true };
};

export function createHeritageProvenanceExportRouter(
  options?: HeritageProvenanceExportRouterOptions,
): Router {
  const router = Router();
  const keyProvider = options?.keyProvider ?? defaultKeyProvider;
  const mfaKeyProvider = options?.mfaKeyProvider ?? defaultMfaKeyProvider;
  const allowedOrigins = getAllowedOrigins(options?.corsOrigin);

  const adminCors = cors({
    origin: allowedOrigins.length === 1 ? allowedOrigins[0] : allowedOrigins,
    credentials: true,
  });
  const authenticateAdmin = createAuthenticateAdmin({ keyProvider, mfaKeyProvider });

  // Targeted CORS preflight so unmatched /api/v1/works/* public paths pass through to apiV1.
  router.use((req, res, next) => {
    if (req.method === 'OPTIONS' && PROVENANCE_PREFLIGHT_RE.test(req.path)) {
      adminCors(req, res, next);
      return;
    }
    next();
  });

  // GET /api/v1/works/:id/provenance-export?format=csv|json
  router.get(
    '/:id/provenance-export',
    adminCors,
    authenticateAdmin,
    requireIamUserSession,
    requirePermission('resource.V', workVillageResolver),
    async (req, res, next) => {
      try {
        const rawFormat =
          typeof req.query.format === 'string' && req.query.format.trim() !== ''
            ? req.query.format.trim().toLowerCase()
            : 'json';
        if (rawFormat !== 'csv' && rawFormat !== 'json') {
          throw new IamError(
            400,
            'invalid_format',
            'Tham số format chỉ chấp nhận "csv" hoặc "json".',
          );
        }

        const result = await exportWorkProvenance(pool, {
          workId: req.params.id,
          format: rawFormat,
          actor: buildActorContext(req, '/api/v1/works/:id/provenance-export'),
        });

        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'private, no-store');

        if (rawFormat === 'csv') {
          const safeCode = result.workCode.replace(/[^A-Za-z0-9_-]/g, '_');
          const csv = serializeProvenanceCsv(result.rows);
          res.setHeader('Content-Type', 'text/csv; charset=utf-8');
          res.setHeader(
            'Content-Disposition',
            `attachment; filename="provenance-${safeCode}.csv"`,
          );
          res.status(200).send(csv);
          return;
        }

        res.status(200).json(result);
      } catch (error) {
        next(error);
      }
    },
  );

  // Only catch errors from matched provenance-export route; unmatched paths fall through to apiV1.
  router.use(iamErrorHandler);

  return router;
}
