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
  addTenantMember,
  applyTenant,
  decideTenant,
  getTenantById,
  listAdminTenants,
  listMyTenants,
  listTenantMembers,
  revokeTenantMember,
  updateTenant,
} from '../tenantService.js';
import { getAllowedOrigins } from './cookies.js';

export interface TenantsRouterOptions {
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

function queryString(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() : undefined;
}

export function createTenantsRouter(options?: TenantsRouterOptions): Router {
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

  // POST /api/v1/tenants (any active authenticated user applies for a pending tenant)
  router.post('/', async (req, res, next) => {
    try {
      const body =
        typeof req.body === 'object' && req.body !== null
          ? (req.body as Record<string, unknown>)
          : {};
      const tenant = await applyTenant(
        pool,
        getUserPrincipal(req),
        {
          kind: body.kind,
          name: body.name,
          villageSlug: body.villageSlug,
          contactPhone: body.contactPhone,
          contactEmail: body.contactEmail,
          description: body.description,
        },
        buildRequestMeta(req, '/api/v1/tenants'),
      );
      res.locals.iamAuditRecorded = true;
      res.status(201).json({ tenant });
    } catch (error) {
      next(error);
    }
  });

  // GET /api/v1/tenants/mine (MUST precede /:id)
  router.get('/mine', async (req, res, next) => {
    try {
      const items = await listMyTenants(pool, getUserPrincipal(req));
      res.json({ items });
    } catch (error) {
      next(error);
    }
  });

  // GET /api/v1/tenants (admin list)
  router.get('/', requirePermission('tenant.V'), async (req, res, next) => {
    try {
      const result = await listAdminTenants(pool, {
        status: queryString(req.query.status),
        kind: queryString(req.query.kind),
        q: queryString(req.query.q),
        page: queryString(req.query.page),
        pageSize: queryString(req.query.pageSize),
      });
      res.json(result);
    } catch (error) {
      next(error);
    }
  });

  // GET /api/v1/tenants/:id (member => tenant view; tenant.V global => admin view; others 404)
  router.get('/:id', async (req, res, next) => {
    try {
      const tenant = await getTenantById(pool, getUserPrincipal(req), req.params.id);
      res.json({ tenant });
    } catch (error) {
      next(error);
    }
  });

  // PATCH /api/v1/tenants/:id (owner/manager of ACTIVE tenant or admin tenant.U)
  router.patch('/:id', async (req, res, next) => {
    try {
      const body =
        typeof req.body === 'object' && req.body !== null
          ? (req.body as Record<string, unknown>)
          : {};
      const tenant = await updateTenant(
        pool,
        getUserPrincipal(req),
        req.params.id,
        {
          name: body.name,
          villageSlug: body.villageSlug,
          contactPhone: body.contactPhone,
          contactEmail: body.contactEmail,
          description: body.description,
        },
        buildRequestMeta(req, '/api/v1/tenants/:id'),
      );
      res.locals.iamAuditRecorded = true;
      res.json({ tenant });
    } catch (error) {
      next(error);
    }
  });

  // POST /api/v1/tenants/:id/decision (admin tenant.A)
  router.post('/:id/decision', requirePermission('tenant.A'), async (req, res, next) => {
    try {
      const body =
        typeof req.body === 'object' && req.body !== null
          ? (req.body as Record<string, unknown>)
          : {};
      const tenant = await decideTenant(
        pool,
        getUserPrincipal(req),
        req.params.id,
        {
          decision: body.decision,
          note: body.note,
        },
        buildRequestMeta(req, '/api/v1/tenants/:id/decision'),
      );
      res.locals.iamAuditRecorded = true;
      res.json({ tenant });
    } catch (error) {
      next(error);
    }
  });

  // GET /api/v1/tenants/:id/members
  router.get('/:id/members', async (req, res, next) => {
    try {
      const items = await listTenantMembers(pool, getUserPrincipal(req), req.params.id);
      res.json({ items });
    } catch (error) {
      next(error);
    }
  });

  // POST /api/v1/tenants/:id/members
  router.post('/:id/members', async (req, res, next) => {
    try {
      const body =
        typeof req.body === 'object' && req.body !== null
          ? (req.body as Record<string, unknown>)
          : {};
      const member = await addTenantMember(
        pool,
        getUserPrincipal(req),
        req.params.id,
        {
          email: body.email,
          memberRole: body.memberRole,
        },
        buildRequestMeta(req, '/api/v1/tenants/:id/members'),
      );
      res.locals.iamAuditRecorded = true;
      res.status(201).json({ member });
    } catch (error) {
      next(error);
    }
  });

  // POST /api/v1/tenants/:id/members/:userId/revoke
  router.post('/:id/members/:userId/revoke', async (req, res, next) => {
    try {
      const result = await revokeTenantMember(
        pool,
        getUserPrincipal(req),
        req.params.id,
        req.params.userId,
        buildRequestMeta(req, '/api/v1/tenants/:id/members/:userId/revoke'),
      );
      res.locals.iamAuditRecorded = true;
      res.json(result);
    } catch (error) {
      next(error);
    }
  });

  router.use(iamNotFoundHandler);
  router.use(iamErrorHandler);

  return router;
}
