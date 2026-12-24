import cors from 'cors';
import express, { Router, type Request } from 'express';
import { pool } from '../../db.js';
import { authenticateBearer } from '../../middleware/authenticate.js';
import { requirePermission } from '../authorize.js';
import { IamError, iamErrorHandler, iamNotFoundHandler } from '../errors.js';
import type { RequestMeta } from '../identityService.js';
import { defaultKeyProvider, type KeyProvider } from '../keys.js';
import { defaultMfaKeyProvider, type MfaKeyProvider } from '../mfaCrypto.js';
import type { Principal } from '../principal.js';
import {
  createAdminProfile,
  listAdminProfiles,
  setAdminProfileStatus,
  updateAdminProfile,
} from '../profileService.js';
import { getAllowedOrigins } from './cookies.js';

export interface AdminProfilesRouterOptions {
  keyProvider?: KeyProvider;
  mfaKeyProvider?: MfaKeyProvider;
  corsOrigin?: string;
}

function getUserPrincipal(req: Request): Principal {
  if (!req.principal || req.principal.kind !== 'user') {
    throw new IamError(401, 'invalid_token', 'Yêu cầu xác thực người dùng.');
  }
  return req.principal;
}

function buildRequestMeta(req: Request, route: string): RequestMeta {
  return {
    ip: req.ip || req.socket?.remoteAddress || null,
    userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
    correlationId: req.correlationId,
    httpMethod: req.method,
    route,
  };
}

export function createAdminProfilesRouter(options?: AdminProfilesRouterOptions): Router {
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
  router.use(express.json({ limit: '32kb' }));
  router.use(authenticateBearer({ required: true, keyProvider, mfaKeyProvider }));

  // GET /api/v1/admin-profiles
  router.get('/', requirePermission('iam_profile.V'), async (_req, res, next) => {
    try {
      const items = await listAdminProfiles(pool);
      res.json({ items });
    } catch (error) {
      next(error);
    }
  });

  // POST /api/v1/admin-profiles
  router.post('/', requirePermission('iam_profile.C'), async (req, res, next) => {
    try {
      const body =
        typeof req.body === 'object' && req.body !== null
          ? (req.body as Record<string, unknown>)
          : {};
      const profile = await createAdminProfile(
        pool,
        getUserPrincipal(req),
        {
          code: body.code,
          name: body.name,
          description: body.description,
          permissions: body.permissions,
        },
        buildRequestMeta(req, '/api/v1/admin-profiles'),
      );
      res.locals.iamAuditRecorded = true;
      res.status(201).json({ profile });
    } catch (error) {
      next(error);
    }
  });

  // PATCH /api/v1/admin-profiles/:code
  router.patch('/:code', requirePermission('iam_profile.U'), async (req, res, next) => {
    try {
      const body =
        typeof req.body === 'object' && req.body !== null
          ? (req.body as Record<string, unknown>)
          : {};
      const profile = await updateAdminProfile(
        pool,
        getUserPrincipal(req),
        req.params.code,
        {
          name: body.name,
          description: body.description,
          permissions: body.permissions,
          revision: body.revision,
        },
        buildRequestMeta(req, '/api/v1/admin-profiles/:code'),
      );
      res.locals.iamAuditRecorded = true;
      res.json({ profile });
    } catch (error) {
      next(error);
    }
  });

  // POST /api/v1/admin-profiles/:code/archive
  router.post('/:code/archive', requirePermission('iam_profile.U'), async (req, res, next) => {
    try {
      const profile = await setAdminProfileStatus(
        pool,
        getUserPrincipal(req),
        req.params.code,
        'archive',
        buildRequestMeta(req, '/api/v1/admin-profiles/:code/archive'),
      );
      res.locals.iamAuditRecorded = true;
      res.json({ profile });
    } catch (error) {
      next(error);
    }
  });

  // POST /api/v1/admin-profiles/:code/restore
  router.post('/:code/restore', requirePermission('iam_profile.U'), async (req, res, next) => {
    try {
      const profile = await setAdminProfileStatus(
        pool,
        getUserPrincipal(req),
        req.params.code,
        'restore',
        buildRequestMeta(req, '/api/v1/admin-profiles/:code/restore'),
      );
      res.locals.iamAuditRecorded = true;
      res.json({ profile });
    } catch (error) {
      next(error);
    }
  });

  router.use(iamNotFoundHandler);
  router.use(iamErrorHandler);

  return router;
}
