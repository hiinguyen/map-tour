import cors from 'cors';
import express, { Router } from 'express';
import { authenticateBearer } from '../../middleware/authenticate.js';
import { requirePermission } from '../authorize.js';
import { iamErrorHandler, iamNotFoundHandler } from '../errors.js';
import { defaultKeyProvider, type KeyProvider } from '../keys.js';
import { defaultMfaKeyProvider, type MfaKeyProvider } from '../mfaCrypto.js';
import { listCanonicalRoles } from '../profileService.js';
import { getAllowedOrigins } from './cookies.js';

export interface RolesRouterOptions {
  keyProvider?: KeyProvider;
  mfaKeyProvider?: MfaKeyProvider;
  corsOrigin?: string;
}

export function createRolesRouter(options?: RolesRouterOptions): Router {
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

  // GET /api/v1/roles (read-only list of 5 business roles + ROLE_ADMIN)
  router.get('/', requirePermission('iam_role.V'), (_req, res) => {
    res.json({ items: listCanonicalRoles() });
  });

  router.use(iamNotFoundHandler);
  router.use(iamErrorHandler);

  return router;
}
