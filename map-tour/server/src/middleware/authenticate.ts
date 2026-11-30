import crypto from 'node:crypto';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { pool } from '../db.js';
import { env } from '../env.js';
import type { Queryable } from '../iam/audit.js';
import { IamError, sendIamError } from '../iam/errors.js';
import { defaultKeyProvider, type KeyProvider } from '../iam/keys.js';
import { defaultMfaKeyProvider, type MfaKeyProvider } from '../iam/mfaCrypto.js';
import { createLegacyKeyPrincipal, loadPrincipal } from '../iam/principal.js';
import { checkSessionActive } from '../iam/sessions.js';
import { verifyAccessToken } from '../iam/tokens.js';

export interface AuthenticateBearerOptions {
  required: boolean;
  keyProvider?: KeyProvider;
  mfaKeyProvider?: MfaKeyProvider;
  db?: Queryable;
}

export interface AuthenticateAdminOptions {
  keyProvider?: KeyProvider;
  mfaKeyProvider?: MfaKeyProvider;
  db?: Queryable;
}

function extractBearerToken(req: Request): string | null | 'malformed' {
  const raw = req.headers.authorization;
  if (raw === undefined) {
    return null;
  }
  if (typeof raw !== 'string') {
    return 'malformed';
  }
  const match = /^Bearer\s+(\S+)$/i.exec(raw.trim());
  if (!match) {
    return 'malformed';
  }
  return match[1];
}

function constantTimeKeyEquals(provided: string, expected: string): boolean {
  const digestA = crypto.createHash('sha256').update(provided, 'utf8').digest();
  const digestB = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(digestA, digestB);
}

function readLegacyAdminKeyConfig(): {
  configuredKey: string | undefined;
  mode: 'enabled' | 'disabled';
} {
  const configuredKey = env.adminImportKey?.trim() || undefined;
  if (!configuredKey) {
    return { configuredKey: undefined, mode: 'disabled' };
  }
  const rawMode = (
    process.env.AUTH_LEGACY_ADMIN_KEY ??
    (env as { authLegacyAdminKey?: string }).authLegacyAdminKey
  )
    ?.trim()
    .toLowerCase();
  if (rawMode === 'disabled') {
    return { configuredKey, mode: 'disabled' };
  }
  return { configuredKey, mode: 'enabled' };
}

/**
 * Verifies an Ed25519 JWT Bearer access token (`jose.jwtVerify`, `alg: EdDSA`,
 * `typ: at+jwt`, `iss`, `aud`, `clockTolerance: 30`) and then loads the live principal
 * and session state from PostgreSQL so account locks, session revocations, privileged idle/absolute
 * timeouts, and MFA enforcement take effect immediately on the very next request.
 */
export function authenticateBearer(options: AuthenticateBearerOptions): RequestHandler {
  const keyProvider = options.keyProvider ?? defaultKeyProvider;
  const mfaKeyProvider = options.mfaKeyProvider ?? defaultMfaKeyProvider;
  const db = options.db ?? pool;

  return async function authenticateBearerMiddleware(
    req: Request,
    _res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const token = extractBearerToken(req);

      if (token === null) {
        if (!options.required) {
          next();
          return;
        }
        // Still surface 503 if auth keys are not configured
        await keyProvider.getKeyMaterial();
        throw new IamError(401, 'invalid_token', 'Yêu cầu xác thực Bearer token.');
      }

      if (token === 'malformed') {
        if (!options.required) {
          next();
          return;
        }
        await keyProvider.getKeyMaterial();
        throw new IamError(401, 'invalid_token', 'Header Authorization không hợp lệ.');
      }

      let keyMaterial;
      try {
        keyMaterial = await keyProvider.getKeyMaterial();
      } catch (err) {
        if (!options.required) {
          next();
          return;
        }
        throw err;
      }

      let claims;
      try {
        claims = await verifyAccessToken(token, { keyMaterial });
      } catch (err) {
        if (!options.required) {
          next();
          return;
        }
        throw err;
      }

      const sessionCheck = await checkSessionActive(db, claims.sid, claims.sub, {
        touchActivity: true,
        ip: req.ip || req.socket?.remoteAddress || null,
        correlationId: req.correlationId ?? null,
        httpMethod: req.method,
        route: (req.originalUrl || req.url || '').split('?')[0],
      });
      if (!sessionCheck.ok) {
        if (!options.required) {
          next();
          return;
        }
        if (sessionCheck.reason === 'expired') {
          throw new IamError(
            401,
            'session_expired',
            'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.',
          );
        }
        throw new IamError(401, 'session_revoked', 'Phiên đăng nhập đã bị thu hồi hoặc hết hạn.');
      }

      const mfaConfigured = await mfaKeyProvider.isConfigured();
      const principal = await loadPrincipal(db, claims.sub, {
        sessionId: claims.sid,
        mfaConfigured,
      });
      if (!principal || principal.status !== 'active') {
        if (!options.required) {
          next();
          return;
        }
        throw new IamError(401, 'session_revoked', 'Tài khoản không còn hoạt động.');
      }

      req.principal = principal;
      next();
    } catch (error) {
      next(error);
    }
  };
}

/**
 * Admin route authentication (Bearer JWT first, transitional `x-admin-key` fallback per LEGACY plan §2):
 * - If `Authorization` header is present, it is the ONLY credential considered (`x-admin-key` is ignored).
 * - If neither JWT keys nor `ADMIN_IMPORT_KEY` are configured ⇒ 503 `auth_not_configured`.
 * - If `x-admin-key` is provided when `AUTH_LEGACY_ADMIN_KEY=disabled` ⇒ 401 `legacy_key_disabled`.
 * - If `x-admin-key` matches in `enabled` mode (constant-time SHA-256 compare) ⇒ principal `{ kind: 'legacy_key' }`
 *   with `Deprecation: true` response header.
 */
export function createAuthenticateAdmin(options?: AuthenticateAdminOptions): RequestHandler {
  const keyProvider = options?.keyProvider ?? defaultKeyProvider;
  const mfaKeyProvider = options?.mfaKeyProvider ?? defaultMfaKeyProvider;
  const db = options?.db ?? pool;

  return async function authenticateAdminMiddleware(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      if (req.principal) {
        next();
        return;
      }

      const rawAuth = req.headers.authorization;
      const hasAuthHeader = typeof rawAuth === 'string' && rawAuth.trim().length > 0;

      if (hasAuthHeader) {
        const token = extractBearerToken(req);
        if (token === null || token === 'malformed') {
          sendIamError(res, 401, 'invalid_token', 'Header Authorization không hợp lệ.');
          return;
        }

        const keyMaterial = await keyProvider.getKeyMaterial();
        const claims = await verifyAccessToken(token, { keyMaterial });

        const sessionCheck = await checkSessionActive(db, claims.sid, claims.sub, {
          touchActivity: true,
          ip: req.ip || req.socket?.remoteAddress || null,
          correlationId: req.correlationId ?? null,
          httpMethod: req.method,
          route: (req.originalUrl || req.url || '').split('?')[0],
        });
        if (!sessionCheck.ok) {
          if (sessionCheck.reason === 'expired') {
            sendIamError(
              res,
              401,
              'session_expired',
              'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.',
            );
            return;
          }
          sendIamError(res, 401, 'session_revoked', 'Phiên đăng nhập đã bị thu hồi hoặc hết hạn.');
          return;
        }

        const mfaConfigured = await mfaKeyProvider.isConfigured();
        const principal = await loadPrincipal(db, claims.sub, {
          sessionId: claims.sid,
          mfaConfigured,
        });
        if (!principal || principal.status !== 'active') {
          sendIamError(res, 401, 'session_revoked', 'Tài khoản không còn hoạt động.');
          return;
        }

        req.principal = principal;
        next();
        return;
      }

      const { configuredKey, mode } = readLegacyAdminKeyConfig();
      const jwtConfigured = await keyProvider.isConfigured();

      if (!jwtConfigured && !configuredKey) {
        sendIamError(
          res,
          503,
          'auth_not_configured',
          'Chức năng quản trị chưa được cấu hình (thiếu khoá JWT và ADMIN_IMPORT_KEY).',
        );
        return;
      }

      const providedKey = req.header('x-admin-key');
      if (providedKey === undefined || providedKey === '') {
        sendIamError(res, 401, 'unauthenticated', 'Yêu cầu xác thực quản trị.');
        return;
      }

      if (mode === 'disabled') {
        const rawMode = (
          process.env.AUTH_LEGACY_ADMIN_KEY ??
          (env as { authLegacyAdminKey?: string }).authLegacyAdminKey
        )
          ?.trim()
          .toLowerCase();
        if (rawMode === 'disabled') {
          sendIamError(
            res,
            401,
            'legacy_key_disabled',
            'Khoá quản trị dùng chung đã bị tắt. Vui lòng đăng nhập bằng tài khoản quản trị.',
          );
          return;
        }
        sendIamError(res, 401, 'invalid_credentials', 'Thông tin xác thực quản trị không hợp lệ.');
        return;
      }

      if (!configuredKey || !constantTimeKeyEquals(providedKey, configuredKey)) {
        sendIamError(res, 401, 'invalid_credentials', 'Thông tin xác thực quản trị không hợp lệ.');
        return;
      }

      res.setHeader('Deprecation', 'true');
      req.principal = createLegacyKeyPrincipal();
      next();
    } catch (error) {
      if (error instanceof IamError) {
        sendIamError(res, error.status, error.code, error.message, error.details);
        return;
      }
      next(error);
    }
  };
}

export const authenticateBearerRequired = authenticateBearer({ required: true });
export const authenticateBearerOptional = authenticateBearer({ required: false });
export const authenticateAdmin = createAuthenticateAdmin();
