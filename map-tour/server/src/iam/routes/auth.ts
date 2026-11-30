import cors from 'cors';
import express, { Router, type Request } from 'express';
import { pool } from '../../db.js';
import { env, resolveLegacyAdminKeyMode, resolveRegistrationOpen } from '../../env.js';
import { authenticateBearer } from '../../middleware/authenticate.js';
import { createFixedWindowRateLimiter } from '../../middleware/rateLimit.js';
import {
  IamError,
  iamErrorHandler,
  iamNotFoundHandler,
  sendIamError,
} from '../errors.js';
import {
  loginUser,
  logoutUser,
  refreshUserSession,
  registerUser,
  type RequestMeta,
} from '../identityService.js';
import { defaultKeyProvider, type KeyProvider } from '../keys.js';
import { defaultMfaKeyProvider, type MfaKeyProvider } from '../mfaCrypto.js';
import { verifyMfaChallenge } from '../mfaService.js';
import { toUserDto } from '../principal.js';
import {
  REFRESH_COOKIE_NAME,
  assertCsrfAndOrigin,
  clearAuthCookies,
  getAllowedOrigins,
  parseCookies,
  setAuthCookies,
} from './cookies.js';

export interface AuthRouterOptions {
  keyProvider?: KeyProvider;
  mfaKeyProvider?: MfaKeyProvider;
  mfaNow?: () => number;
  corsOrigin?: string;
  loginRateLimitMax?: number;
  loginRateLimitWindowMs?: number;
  registerRateLimitMax?: number;
  registerRateLimitWindowMs?: number;
  mfaVerifyRateLimitMax?: number;
  mfaVerifyRateLimitWindowMs?: number;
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

export function createAuthRouter(options?: AuthRouterOptions): Router {
  const router = Router();
  const keyProvider = options?.keyProvider ?? defaultKeyProvider;
  const mfaKeyProvider = options?.mfaKeyProvider ?? defaultMfaKeyProvider;
  const mfaNow = options?.mfaNow;
  const allowedOrigins = getAllowedOrigins(options?.corsOrigin);

  router.use(
    cors({
      origin: allowedOrigins.length === 1 ? allowedOrigins[0] : allowedOrigins,
      credentials: true,
    }),
  );
  router.use(express.json({ limit: '32kb' }));

  const loginRateLimiter = createFixedWindowRateLimiter({
    bucket: 'iam-auth-login',
    defaultMax: options?.loginRateLimitMax ?? 20,
    defaultWindowMs: options?.loginRateLimitWindowMs ?? 5 * 60_000,
    maxEnvVar: 'AUTH_LOGIN_RATE_LIMIT_MAX',
    windowMsEnvVar: 'AUTH_LOGIN_RATE_LIMIT_WINDOW_MS',
    onRateLimited: (_req, res) => {
      sendIamError(
        res,
        429,
        'rate_limited',
        'Bạn đã thử đăng nhập quá nhiều lần. Vui lòng thử lại sau.',
      );
    },
  });

  const registerRateLimiter = createFixedWindowRateLimiter({
    bucket: 'iam-auth-register',
    defaultMax: options?.registerRateLimitMax ?? 10,
    defaultWindowMs: options?.registerRateLimitWindowMs ?? 60 * 60_000,
    maxEnvVar: 'AUTH_REGISTER_RATE_LIMIT_MAX',
    windowMsEnvVar: 'AUTH_REGISTER_RATE_LIMIT_WINDOW_MS',
    onRateLimited: (_req, res) => {
      sendIamError(
        res,
        429,
        'rate_limited',
        'Bạn đã gửi quá nhiều yêu cầu đăng ký. Vui lòng thử lại sau.',
      );
    },
  });

  const mfaVerifyRateLimiter = createFixedWindowRateLimiter({
    bucket: 'iam-auth-mfa-verify',
    defaultMax: options?.mfaVerifyRateLimitMax ?? 10,
    defaultWindowMs: options?.mfaVerifyRateLimitWindowMs ?? 5 * 60_000,
    maxEnvVar: 'AUTH_MFA_VERIFY_RATE_LIMIT_MAX',
    windowMsEnvVar: 'AUTH_MFA_VERIFY_RATE_LIMIT_WINDOW_MS',
    onRateLimited: (_req, res) => {
      sendIamError(
        res,
        429,
        'rate_limited',
        'Bạn đã thử xác thực hai lớp quá nhiều lần. Vui lòng thử lại sau.',
      );
    },
  });

  // GET /api/v1/auth/config
  router.get('/config', (_req, res) => {
    const registrationOpen = resolveRegistrationOpen(
      process.env.AUTH_REGISTRATION_OPEN,
      process.env.NODE_ENV,
    );
    const legacyMode = resolveLegacyAdminKeyMode(
      process.env.AUTH_LEGACY_ADMIN_KEY,
      process.env.ADMIN_IMPORT_KEY ?? env.adminImportKey,
    );
    res.json({
      registrationOpen,
      mfaRequiredForAdmins: true,
      legacyAdminKeyEnabled: legacyMode === 'enabled',
      accessTtlSeconds: env.authAccessTtlSeconds,
    });
  });

  // GET /api/v1/auth/me
  router.get(
    '/me',
    authenticateBearer({ required: true, keyProvider, mfaKeyProvider }),
    (req, res) => {
      if (!req.principal || req.principal.kind !== 'user') {
        throw new IamError(401, 'invalid_token', 'Yêu cầu xác thực người dùng.');
      }
      res.json({
        user: toUserDto(req.principal),
        ...(req.principal.mfaEnrollmentRequired ? { mfaEnrollmentRequired: true } : {}),
      });
    },
  );

  // GET /api/v1/auth/jwks.json
  router.get('/jwks.json', async (_req, res, next) => {
    try {
      const jwks = await keyProvider.getPublicJwks();
      res.setHeader('Cache-Control', 'public, max-age=300');
      res.json(jwks);
    } catch (error) {
      next(error);
    }
  });

  // POST /api/v1/auth/register
  router.post('/register', registerRateLimiter, async (req, res, next) => {
    try {
      const body =
        typeof req.body === 'object' && req.body !== null
          ? (req.body as Record<string, unknown>)
          : {};
      const result = await registerUser(
        pool,
        keyProvider,
        {
          accountType: body.accountType,
          email: body.email,
          password: body.password,
          fullName: body.fullName,
          phone: body.phone,
          villageSlug: body.villageSlug,
        },
        buildRequestMeta(req, '/api/v1/auth/register'),
      );

      res.status(202).json(result);
    } catch (error) {
      next(error);
    }
  });

  // POST /api/v1/auth/login
  router.post('/login', loginRateLimiter, async (req, res, next) => {
    try {
      const body =
        typeof req.body === 'object' && req.body !== null
          ? (req.body as Record<string, unknown>)
          : {};
      const result = await loginUser(
        pool,
        keyProvider,
        {
          email: body.email,
          password: body.password,
        },
        buildRequestMeta(req, '/api/v1/auth/login'),
        mfaKeyProvider,
        mfaNow,
      );

      if ('mfaRequired' in result) {
        res.json(result);
        return;
      }

      setAuthCookies(res, result.refreshToken);
      res.json({
        accessToken: result.accessToken,
        expiresIn: result.expiresIn,
        user: result.user,
        ...(result.mfaEnrollmentRequired ? { mfaEnrollmentRequired: true } : {}),
      });
    } catch (error) {
      next(error);
    }
  });

  // POST /api/v1/auth/mfa/verify
  router.post('/mfa/verify', mfaVerifyRateLimiter, async (req, res, next) => {
    try {
      const body =
        typeof req.body === 'object' && req.body !== null
          ? (req.body as Record<string, unknown>)
          : {};
      const result = await verifyMfaChallenge(
        pool,
        keyProvider,
        mfaKeyProvider,
        {
          challengeToken: body.challengeToken,
          code: body.code,
          recoveryCode: body.recoveryCode,
        },
        buildRequestMeta(req, '/api/v1/auth/mfa/verify'),
        mfaNow,
      );

      setAuthCookies(res, result.refreshToken);
      res.json({
        accessToken: result.accessToken,
        expiresIn: result.expiresIn,
        user: result.user,
      });
    } catch (error) {
      next(error);
    }
  });

  // POST /api/v1/auth/refresh
  router.post('/refresh', async (req, res, next) => {
    try {
      assertCsrfAndOrigin(req, options?.corsOrigin);

      // Ensure auth keys are configured before validating cookies (503 if unconfigured)
      await keyProvider.getKeyMaterial();

      const cookies = parseCookies(req.headers.cookie);
      const refreshToken = cookies[REFRESH_COOKIE_NAME];
      if (!refreshToken) {
        clearAuthCookies(res);
        throw new IamError(401, 'invalid_token', 'Thiếu cookie phiên đăng nhập.');
      }

      try {
        const result = await refreshUserSession(
          pool,
          keyProvider,
          refreshToken,
          buildRequestMeta(req, '/api/v1/auth/refresh'),
          mfaKeyProvider,
        );
        setAuthCookies(res, result.refreshToken);
        res.json({
          accessToken: result.accessToken,
          expiresIn: result.expiresIn,
          user: result.user,
          ...(result.mfaEnrollmentRequired ? { mfaEnrollmentRequired: true } : {}),
        });
      } catch (err) {
        if (err instanceof IamError && err.status === 401) {
          clearAuthCookies(res);
        }
        throw err;
      }
    } catch (error) {
      next(error);
    }
  });

  // POST /api/v1/auth/logout
  router.post(
    '/logout',
    authenticateBearer({ required: false, keyProvider, mfaKeyProvider }),
    async (req, res, next) => {
      try {
        assertCsrfAndOrigin(req, options?.corsOrigin);

        const cookies = parseCookies(req.headers.cookie);
        const refreshToken = cookies[REFRESH_COOKIE_NAME];

        await logoutUser(
          pool,
          {
            refreshToken,
            principal: req.principal?.kind === 'user' ? req.principal : undefined,
          },
          buildRequestMeta(req, '/api/v1/auth/logout'),
        );

        clearAuthCookies(res);
        res.json({ ok: true });
      } catch (error) {
        next(error);
      }
    },
  );

  router.use(iamNotFoundHandler);
  router.use(iamErrorHandler);

  return router;
}
