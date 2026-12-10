import cors from 'cors';
import express from 'express';
import { env, parseTrustProxy, type TrustProxySetting } from './env.js';
import { sitesRouter } from './routes/sites.js';
import { villagesRouter } from './routes/villages.js';
import { routingRouter } from './routes/routing.js';
import { adminRouter } from './routes/admin.js';
import { adminSitesRouter } from './routes/adminSites.js';
import { adminHeritageBuildingsRouter } from './routes/adminHeritageBuildings.js';
import { adminGenericRouter } from './routes/adminGeneric.js';
import { adminKmlRouter } from './routes/adminKml.js';
import { adminSurveysRouter } from './routes/adminSurveys.js';
import { adminResourcesRouter } from './routes/adminResources.js';
import { adminResourceImportsRouter } from './routes/adminResourceImports.js';
import { createAdminResourceExportsRouter } from './routes/adminResourceExports.js';
import { adminApiCatalogRouter } from './routes/adminApiCatalog.js';
import { createApiV1Router } from './routes/apiV1.js';
import { createHeritageImportsRouter } from './routes/heritageImports.js';
import {
  createHeritageMediaAssetsRouter,
  createHeritageMediaFilesRouter,
} from './routes/heritageMedia.js';
import {
  createHeritageRevisionsRouter,
  createHeritageWorksRouter,
} from './routes/heritageWorks.js';
import { createHeritageProvenanceExportRouter } from './routes/heritageProvenanceExport.js';
import { createPublicSurveysRouter } from './routes/publicSurveys.js';
import { gatewayContext } from './middleware/gatewayContext.js';
import { privilegedActionAudit } from './middleware/adminAudit.js';
import { createAuthenticateAdmin } from './middleware/authenticate.js';
import { IamError, sendIamError } from './iam/errors.js';
import type { KeyProvider } from './iam/keys.js';
import type { MfaKeyProvider } from './iam/mfaCrypto.js';
import { createAuthRouter } from './iam/routes/auth.js';
import { createUsersRouter } from './iam/routes/users.js';
import { createRolesRouter } from './iam/routes/roles.js';
import { createAdminProfilesRouter } from './iam/routes/adminProfiles.js';
import { createTenantsRouter } from './iam/routes/tenants.js';
import { createAuditRouter } from './iam/routes/audit.js';
import { createGovRouter } from './iam/routes/gov.js';

export type LocalDatasetMode = 'ephemeral' | 'persistent';

export interface CreateAppOptions {
  /** Injectable max export rows for GET /api/admin/resource-exports.xlsx (default 5,000). */
  maxExportRows?: number;
  /** Injectable rate-limit max requests for /api/v1/* (default 120). */
  apiV1RateLimitMax?: number;
  /** Injectable rate-limit window (ms) for /api/v1/* (default 60,000). */
  apiV1RateLimitWindowMs?: number;
  /** Optional key provider override for IAM auth/users routers (e.g. integration tests). */
  authKeyProvider?: KeyProvider;
  /** Optional MFA AES-256-GCM key provider override (e.g. integration tests). */
  authMfaKeyProvider?: MfaKeyProvider;
  /** Optional controllable clock (ms) for deterministic TOTP step tests. */
  authMfaNow?: () => number;
  /** Optional CORS origin override for IAM routers. */
  authCorsOrigin?: string;
  /** Optional login rate-limit override for IAM auth router. */
  authLoginRateLimitMax?: number;
  /** Optional register rate-limit override for IAM auth router. */
  authRegisterRateLimitMax?: number;
  /** Optional MFA verify rate-limit override for IAM auth router. */
  authMfaVerifyRateLimitMax?: number;
  /** Optional Express `trust proxy` override (defaults to `parseTrustProxy(process.env.TRUST_PROXY)`). */
  trustProxy?: TrustProxySetting;
}

export function resolveLocalDataset(raw: string | undefined): LocalDatasetMode | undefined {
  if (raw === 'ephemeral' || raw === 'persistent') {
    return raw;
  }
  return undefined;
}

export function createApp(options?: CreateAppOptions): express.Express {
  const app = express();
  const trustProxy =
    options?.trustProxy !== undefined
      ? options.trustProxy
      : parseTrustProxy(process.env.TRUST_PROXY);
  app.set('trust proxy', trustProxy);

  // Gateway-equivalent boundary middleware MUST run first on every request:
  // strips spoofed client identity headers and establishes a safe UUID X-Correlation-Id.
  app.use(gatewayContext);

  // IAM auth & user profile endpoints MUST be mounted BEFORE public /api/v1 (which uses
  // CORS * and GET-only 405). These use CORS_ORIGIN + credentials: true and 32 KB JSON limit.
  app.use(
    '/api/v1/auth',
    createAuthRouter({
      keyProvider: options?.authKeyProvider,
      mfaKeyProvider: options?.authMfaKeyProvider,
      mfaNow: options?.authMfaNow,
      corsOrigin: options?.authCorsOrigin,
      loginRateLimitMax: options?.authLoginRateLimitMax,
      registerRateLimitMax: options?.authRegisterRateLimitMax,
      mfaVerifyRateLimitMax: options?.authMfaVerifyRateLimitMax,
    }),
  );
  app.use(
    '/api/v1/users',
    privilegedActionAudit,
    createUsersRouter({
      keyProvider: options?.authKeyProvider,
      mfaKeyProvider: options?.authMfaKeyProvider,
      mfaNow: options?.authMfaNow,
      corsOrigin: options?.authCorsOrigin,
    }),
  );
  app.use(
    '/api/v1/roles',
    privilegedActionAudit,
    createRolesRouter({
      keyProvider: options?.authKeyProvider,
      mfaKeyProvider: options?.authMfaKeyProvider,
      corsOrigin: options?.authCorsOrigin,
    }),
  );
  app.use(
    '/api/v1/admin-profiles',
    privilegedActionAudit,
    createAdminProfilesRouter({
      keyProvider: options?.authKeyProvider,
      mfaKeyProvider: options?.authMfaKeyProvider,
      corsOrigin: options?.authCorsOrigin,
    }),
  );
  app.use(
    '/api/v1/tenants',
    privilegedActionAudit,
    createTenantsRouter({
      keyProvider: options?.authKeyProvider,
      mfaKeyProvider: options?.authMfaKeyProvider,
      corsOrigin: options?.authCorsOrigin,
    }),
  );
  app.use(
    '/api/v1/audit-events',
    privilegedActionAudit,
    createAuditRouter({
      keyProvider: options?.authKeyProvider,
      mfaKeyProvider: options?.authMfaKeyProvider,
      corsOrigin: options?.authCorsOrigin,
    }),
  );
  app.use(
    '/api/v1/gov',
    privilegedActionAudit,
    createGovRouter({
      keyProvider: options?.authKeyProvider,
      mfaKeyProvider: options?.authMfaKeyProvider,
      corsOrigin: options?.authCorsOrigin,
    }),
  );
  app.use(
    '/api/v1/imports',
    privilegedActionAudit,
    createHeritageImportsRouter({
      keyProvider: options?.authKeyProvider,
      mfaKeyProvider: options?.authMfaKeyProvider,
      corsOrigin: options?.authCorsOrigin,
    }),
  );
  app.use(
    '/api/v1/media-assets',
    privilegedActionAudit,
    createHeritageMediaAssetsRouter({
      keyProvider: options?.authKeyProvider,
      mfaKeyProvider: options?.authMfaKeyProvider,
      corsOrigin: options?.authCorsOrigin,
    }),
  );
  app.use(
    '/api/v1/media-files',
    createHeritageMediaFilesRouter({
      corsOrigin: options?.authCorsOrigin,
    }),
  );
  app.use(
    '/api/v1/works',
    privilegedActionAudit,
    createHeritageWorksRouter({
      keyProvider: options?.authKeyProvider,
      mfaKeyProvider: options?.authMfaKeyProvider,
      corsOrigin: options?.authCorsOrigin,
    }),
  );
  app.use(
    '/api/v1/works',
    privilegedActionAudit,
    createHeritageProvenanceExportRouter({
      keyProvider: options?.authKeyProvider,
      mfaKeyProvider: options?.authMfaKeyProvider,
      corsOrigin: options?.authCorsOrigin,
    }),
  );
  app.use(
    '/api/v1/revisions',
    privilegedActionAudit,
    createHeritageRevisionsRouter({
      keyProvider: options?.authKeyProvider,
      mfaKeyProvider: options?.authMfaKeyProvider,
      corsOrigin: options?.authCorsOrigin,
    }),
  );

  // Public versioned read-only API v1 MUST be mounted BEFORE global cors() and admin routers:
  // it sets its own CORS (*, GET/HEAD/OPTIONS only, no credentials), rate limit, 404/405 envelope,
  // and stack-trace-free error handler so preflight OPTIONS and unknown /api/v1/* paths never leak
  // into global cors({ origin: env.corsOrigin }) or admin auth.
  app.use(
    '/api/v1',
    createApiV1Router({
      rateLimitMax: options?.apiV1RateLimitMax,
      rateLimitWindowMs: options?.apiV1RateLimitWindowMs,
    }),
  );

  app.use(cors({ origin: env.corsOrigin }));
  // Module 4.1 survey payloads (e.g. 4.1.4 geo_points with labels) can legitimately exceed Express's
  // default 100 KB limit; mount 1 MB JSON parsers on public and admin survey paths before the global
  // parser so every other route keeps the default 100 KB limit unchanged.
  app.use('/api/public/surveys', express.json({ limit: '1mb' }));
  app.use('/api/admin/surveys', express.json({ limit: '1mb' }));
  app.use('/api/admin/resources', express.json({ limit: '1mb' }));
  app.use('/api/admin/resource-imports', express.json({ limit: '1mb' }));
  app.use(express.json());

  app.get('/api/health', (_req, res) => {
    const dataset = resolveLocalDataset(process.env.LOCAL_DATASET);
    res.json(dataset ? { status: 'ok', dataset } : { status: 'ok' });
  });
  // Serves admin-uploaded files (village cover images) — mounted under /api so
  // the existing "/api -> backend" proxy rule (vite.config.ts dev server,
  // reverse proxy in production) covers it with no extra proxy config needed.
  app.use('/api/uploads', express.static(env.uploadsDir));
  app.use('/api', sitesRouter);
  app.use('/api', villagesRouter);
  app.use('/api', routingRouter);
  // Public survey contribution API MUST be mounted before admin routers (which enforce
  // authenticateAdmin on /api and would otherwise 401 public paths).
  app.use('/api/public/surveys', createPublicSurveysRouter({ keyProvider: options?.authKeyProvider }));
  // Privileged-action audit + admin auth (Bearer JWT | transitional legacy x-admin-key)
  app.use(
    '/api',
    privilegedActionAudit,
    createAuthenticateAdmin({
      keyProvider: options?.authKeyProvider,
      mfaKeyProvider: options?.authMfaKeyProvider,
    }),
  );
  app.use('/api', adminRouter);
  app.use('/api', adminSitesRouter);
  app.use('/api', adminHeritageBuildingsRouter);
  app.use('/api', adminGenericRouter);
  app.use('/api', adminKmlRouter);
  app.use('/api', adminSurveysRouter);
  app.use('/api', adminResourcesRouter);
  app.use('/api', adminResourceImportsRouter);
  app.use('/api', createAdminResourceExportsRouter({ maxExportRows: options?.maxExportRows }));
  app.use('/api', adminApiCatalogRouter);

  // Shared body-parser & IAM error mapping across all JSON routes:
  app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    if (error instanceof IamError) {
      sendIamError(res, error.status, error.code, error.message, error.details);
      return;
    }

    const errorType =
      typeof error === 'object' && error !== null && 'type' in error
        ? (error as { type?: unknown }).type
        : undefined;

    if (errorType === 'entity.too.large') {
      res.status(413).json({ error: 'Dữ liệu gửi lên quá lớn.' });
      return;
    }
    if (errorType === 'entity.parse.failed') {
      res.status(400).json({ error: 'Dữ liệu JSON không hợp lệ.' });
      return;
    }

    console.error('Unhandled API error:', error);
    res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}
