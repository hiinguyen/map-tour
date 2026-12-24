import cors from 'cors';
import express, { Router, type NextFunction, type Request, type Response } from 'express';
import { pool } from '../../db.js';
import { authenticateBearer } from '../../middleware/authenticate.js';
import { IamError, iamErrorHandler, iamNotFoundHandler, sendIamError } from '../errors.js';
import { getGovTenantById, listGovTenants } from '../govService.js';
import { defaultKeyProvider, type KeyProvider } from '../keys.js';
import { defaultMfaKeyProvider, type MfaKeyProvider } from '../mfaCrypto.js';
import type { Principal } from '../principal.js';
import { getAllowedOrigins } from './cookies.js';

export interface GovRouterOptions {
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

function requireGovOfficerWithJurisdiction(
  req: Request,
  res: Response,
  next: NextFunction,
): void {
  const principal = req.principal;
  if (!principal || principal.kind !== 'user') {
    sendIamError(res, 401, 'unauthenticated', 'Yêu cầu xác thực người dùng.');
    return;
  }
  if (!principal.roles.includes('ROLE_GOV_OFFICER')) {
    sendIamError(
      res,
      403,
      'forbidden',
      'Chỉ tài khoản Cơ quan quản lý (ROLE_GOV_OFFICER) mới có quyền truy cập mục này.',
    );
    return;
  }
  if (principal.govJurisdiction.length === 0) {
    sendIamError(
      res,
      403,
      'no_jurisdiction',
      'Tài khoản cơ quan quản lý chưa được phân công địa bàn làng nghề.',
    );
    return;
  }
  next();
}

function queryString(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() : undefined;
}

export function createGovRouter(options?: GovRouterOptions): Router {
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
  router.use(requireGovOfficerWithJurisdiction);

  // GET /api/v1/gov/jurisdiction
  router.get('/jurisdiction', (req, res) => {
    const principal = getUserPrincipal(req);
    res.json({
      villages: principal.govJurisdiction.map((v) => ({
        id: v.id,
        name: v.name,
        slug: v.slug,
      })),
    });
  });

  // GET /api/v1/gov/tenants?villageId=&kind=&q=
  router.get('/tenants', async (req, res, next) => {
    try {
      const result = await listGovTenants(pool, getUserPrincipal(req), {
        villageId: queryString(req.query.villageId),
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

  // GET /api/v1/gov/tenants/:id
  router.get('/tenants/:id', async (req, res, next) => {
    try {
      const tenant = await getGovTenantById(pool, getUserPrincipal(req), req.params.id);
      res.json({ tenant });
    } catch (error) {
      next(error);
    }
  });

  router.use(iamNotFoundHandler);
  router.use(iamErrorHandler);

  return router;
}
