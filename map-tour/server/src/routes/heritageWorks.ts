import cors from 'cors';
import express, { Router, type NextFunction, type Request, type Response } from 'express';
import { pool } from '../db.js';
import {
  approveRevision,
  decideNegativeRevision,
  getAdminWorkDetail,
  getWorkQualityMetrics,
  listAdminWorks,
  openNewDraftRevision,
  patchWorkDraft,
  publishRevision,
  startReviewRevision,
  submitRevision,
  unpublishWork,
  withdrawRevision,
  type DraftPatchInput,
  type WorkflowActorContext,
} from '../heritageWorks/workflow/index.js';
import {
  requirePermission,
  type ScopeResolution,
  type ScopeResolver,
} from '../iam/authorize.js';
import { IamError, iamErrorHandler, iamNotFoundHandler, sendIamError } from '../iam/errors.js';
import { defaultKeyProvider, type KeyProvider } from '../iam/keys.js';
import { defaultMfaKeyProvider, type MfaKeyProvider } from '../iam/mfaCrypto.js';
import type { Principal } from '../iam/principal.js';
import { getAllowedOrigins } from '../iam/routes/cookies.js';
import { anyScopeResolver } from '../iam/scopeResolvers.js';
import { createAuthenticateAdmin } from '../middleware/authenticate.js';
import { isUuid } from '../survey/surveyStorage.js';

export interface HeritageWorksRouterOptions {
  keyProvider?: KeyProvider;
  mfaKeyProvider?: MfaKeyProvider;
  corsOrigin?: string;
}

const ADMIN_WORK_PREFLIGHT_PATH_RE = /^(\/|\/[^/]+\/(admin|draft|revisions|unpublish|quality))\/?$/;

function requireIamUserSession(req: Request, res: Response, next: NextFunction): void {
  if (!req.principal || req.principal.kind !== 'user') {
    sendIamError(
      res,
      403,
      'iam_session_required',
      'Chức năng quản trị hồ sơ công trình yêu cầu phiên đăng nhập IAM (không hỗ trợ khóa quản trị cũ).',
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

function buildActorContext(req: Request, route: string): WorkflowActorContext {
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

function readOptionalBodyReason(body: unknown): string | null | undefined {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return undefined;
  }
  const raw = (body as Record<string, unknown>).reason;
  if (raw === undefined || raw === null) return raw;
  if (typeof raw !== 'string') {
    throw new IamError(422, 'invalid_reason', 'Trường reason phải là chuỗi văn bản.');
  }
  return raw;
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

const revisionVillageResolver: ScopeResolver = async (req: Request): Promise<ScopeResolution> => {
  const id = req.params.id;
  if (!id || !isUuid(id)) {
    return { kind: 'entity', villageId: null, exists: false };
  }
  const res = await pool.query<{ village_id: string | null }>(
    `SELECT tr.village_id
       FROM work_revisions r
       JOIN heritage_works hw ON hw.id = r.work_id
       JOIN tourism_resources tr ON tr.id = hw.resource_id
      WHERE r.id = $1
      LIMIT 1`,
    [id],
  );
  if (res.rowCount === 0) {
    return { kind: 'entity', villageId: null, exists: false };
  }
  return { kind: 'entity', villageId: res.rows[0].village_id, exists: true };
};

export function createHeritageWorksRouter(options?: HeritageWorksRouterOptions): Router {
  const router = Router();
  const keyProvider = options?.keyProvider ?? defaultKeyProvider;
  const mfaKeyProvider = options?.mfaKeyProvider ?? defaultMfaKeyProvider;
  const allowedOrigins = getAllowedOrigins(options?.corsOrigin);

  const adminCors = cors({
    origin: allowedOrigins.length === 1 ? allowedOrigins[0] : allowedOrigins,
    credentials: true,
  });
  const jsonParser = express.json({ limit: '512kb' });
  const authenticateAdmin = createAuthenticateAdmin({ keyProvider, mfaKeyProvider });
  const adminGuard = [adminCors, jsonParser, authenticateAdmin, requireIamUserSession];

  // Handle CORS preflight only for admin works subpaths so public /api/v1/works/:id/{sections,media,map}
  // routes mounted on apiV1 below pass through untouched.
  router.use((req, res, next) => {
    if (req.method === 'OPTIONS' && ADMIN_WORK_PREFLIGHT_PATH_RE.test(req.path)) {
      adminCors(req, res, next);
      return;
    }
    next();
  });

  // GET /api/v1/works?village=&state=&limit=
  router.get(
    '/',
    ...adminGuard,
    requirePermission('resource.V', anyScopeResolver),
    async (req, res, next) => {
      try {
        const village =
          typeof req.query.village === 'string' && req.query.village.trim() !== ''
            ? req.query.village.trim()
            : undefined;
        const state =
          typeof req.query.state === 'string' && req.query.state.trim() !== ''
            ? req.query.state.trim()
            : undefined;
        let limit: number | undefined;
        if (typeof req.query.limit === 'string' && req.query.limit.trim() !== '') {
          if (!/^\d+$/.test(req.query.limit.trim())) {
            throw new IamError(400, 'invalid_limit', 'Tham số limit phải là số nguyên từ 1 đến 100.');
          }
          limit = Number.parseInt(req.query.limit.trim(), 10);
        }

        const result = await listAdminWorks(pool, {
          scope: req.scope ?? { global: false, villageIds: [] },
          village,
          state,
          limit,
        });
        res.json(result);
      } catch (error) {
        next(error);
      }
    },
  );

  // GET /api/v1/works/:id/admin
  router.get(
    '/:id/admin',
    ...adminGuard,
    requirePermission('resource.V', workVillageResolver),
    async (req, res, next) => {
      try {
        const detail = await getAdminWorkDetail(pool, req.params.id);
        res.json(detail);
      } catch (error) {
        next(error);
      }
    },
  );

  // PATCH /api/v1/works/:id/draft
  router.patch(
    '/:id/draft',
    ...adminGuard,
    requirePermission('resource.U', workVillageResolver),
    async (req, res, next) => {
      try {
        const result = await patchWorkDraft(
          pool,
          req.params.id,
          req.body as DraftPatchInput,
          buildActorContext(req, '/api/v1/works/:id/draft'),
        );
        res.json(result);
      } catch (error) {
        next(error);
      }
    },
  );

  // POST /api/v1/works/:id/revisions
  router.post(
    '/:id/revisions',
    ...adminGuard,
    requirePermission('resource.U', workVillageResolver),
    async (req, res, next) => {
      try {
        const result = await openNewDraftRevision(
          pool,
          req.params.id,
          buildActorContext(req, '/api/v1/works/:id/revisions'),
        );
        res.status(201).json(result);
      } catch (error) {
        next(error);
      }
    },
  );

  // POST /api/v1/works/:id/unpublish
  router.post(
    '/:id/unpublish',
    ...adminGuard,
    requirePermission('resource.P', workVillageResolver),
    async (req, res, next) => {
      try {
        const reason = readOptionalBodyReason(req.body);
        const result = await unpublishWork(
          pool,
          req.params.id,
          reason,
          buildActorContext(req, '/api/v1/works/:id/unpublish'),
        );
        res.json(result);
      } catch (error) {
        next(error);
      }
    },
  );

  // GET /api/v1/works/:id/quality
  router.get(
    '/:id/quality',
    ...adminGuard,
    requirePermission('resource.V', workVillageResolver),
    async (req, res, next) => {
      try {
        const metrics = await getWorkQualityMetrics(pool, req.params.id);
        res.json(metrics);
      } catch (error) {
        next(error);
      }
    },
  );

  // Only catch errors from matched admin routes; unmatched /api/v1/works/* paths fall through to apiV1.
  router.use(iamErrorHandler);

  return router;
}

export function createHeritageRevisionsRouter(options?: HeritageWorksRouterOptions): Router {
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

  // POST /api/v1/revisions/:id/submit
  router.post(
    '/:id/submit',
    requirePermission('resource.U', revisionVillageResolver),
    async (req, res, next) => {
      try {
        const result = await submitRevision(
          pool,
          req.params.id,
          buildActorContext(req, '/api/v1/revisions/:id/submit'),
        );
        res.json(result);
      } catch (error) {
        next(error);
      }
    },
  );

  // POST /api/v1/revisions/:id/withdraw
  router.post(
    '/:id/withdraw',
    requirePermission('resource.U', revisionVillageResolver),
    async (req, res, next) => {
      try {
        const result = await withdrawRevision(
          pool,
          req.params.id,
          buildActorContext(req, '/api/v1/revisions/:id/withdraw'),
        );
        res.json(result);
      } catch (error) {
        next(error);
      }
    },
  );

  // POST /api/v1/revisions/:id/start-review
  router.post(
    '/:id/start-review',
    requirePermission('resource.A', revisionVillageResolver),
    async (req, res, next) => {
      try {
        const result = await startReviewRevision(
          pool,
          req.params.id,
          buildActorContext(req, '/api/v1/revisions/:id/start-review'),
        );
        res.json(result);
      } catch (error) {
        next(error);
      }
    },
  );

  // POST /api/v1/revisions/:id/approve
  router.post(
    '/:id/approve',
    requirePermission('resource.A', revisionVillageResolver),
    async (req, res, next) => {
      try {
        const reason = readOptionalBodyReason(req.body);
        const result = await approveRevision(
          pool,
          req.params.id,
          reason,
          buildActorContext(req, '/api/v1/revisions/:id/approve'),
        );
        res.json(result);
      } catch (error) {
        next(error);
      }
    },
  );

  // POST /api/v1/revisions/:id/return
  router.post(
    '/:id/return',
    requirePermission('resource.A', revisionVillageResolver),
    async (req, res, next) => {
      try {
        const body =
          req.body && typeof req.body === 'object' && !Array.isArray(req.body)
            ? (req.body as Record<string, unknown>)
            : {};
        const result = await decideNegativeRevision(
          pool,
          req.params.id,
          'returned',
          body.reason,
          buildActorContext(req, '/api/v1/revisions/:id/return'),
        );
        res.json(result);
      } catch (error) {
        next(error);
      }
    },
  );

  // POST /api/v1/revisions/:id/reject
  router.post(
    '/:id/reject',
    requirePermission('resource.A', revisionVillageResolver),
    async (req, res, next) => {
      try {
        const body =
          req.body && typeof req.body === 'object' && !Array.isArray(req.body)
            ? (req.body as Record<string, unknown>)
            : {};
        const result = await decideNegativeRevision(
          pool,
          req.params.id,
          'rejected',
          body.reason,
          buildActorContext(req, '/api/v1/revisions/:id/reject'),
        );
        res.json(result);
      } catch (error) {
        next(error);
      }
    },
  );

  // POST /api/v1/revisions/:id/publish
  router.post(
    '/:id/publish',
    requirePermission('resource.P', revisionVillageResolver),
    async (req, res, next) => {
      try {
        const result = await publishRevision(
          pool,
          req.params.id,
          buildActorContext(req, '/api/v1/revisions/:id/publish'),
        );
        res.json(result);
      } catch (error) {
        next(error);
      }
    },
  );

  router.use(iamNotFoundHandler);
  router.use(iamErrorHandler);

  return router;
}
