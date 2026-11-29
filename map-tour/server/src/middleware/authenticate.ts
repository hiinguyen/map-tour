import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { pool } from '../db.js';
import type { Queryable } from '../iam/audit.js';
import { IamError } from '../iam/errors.js';
import { defaultKeyProvider, type KeyProvider } from '../iam/keys.js';
import { loadPrincipal } from '../iam/principal.js';
import { isSessionActive } from '../iam/sessions.js';
import { verifyAccessToken } from '../iam/tokens.js';

export interface AuthenticateBearerOptions {
  required: boolean;
  keyProvider?: KeyProvider;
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

/**
 * Verifies an Ed25519 JWT Bearer access token (`jose.jwtVerify`, `alg: EdDSA`,
 * `typ: at+jwt`, `iss`, `aud`, `clockTolerance: 30`) and then loads the live principal
 * and session state from PostgreSQL so account locks and session revocations take effect
 * immediately on the very next request.
 */
export function authenticateBearer(options: AuthenticateBearerOptions): RequestHandler {
  const keyProvider = options.keyProvider ?? defaultKeyProvider;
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

      const keyMaterial = await keyProvider.getKeyMaterial();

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

      const active = await isSessionActive(db, claims.sid, claims.sub);
      if (!active) {
        if (!options.required) {
          next();
          return;
        }
        throw new IamError(401, 'session_revoked', 'Phiên đăng nhập đã bị thu hồi hoặc hết hạn.');
      }

      const principal = await loadPrincipal(db, claims.sub, claims.sid);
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

export const authenticateBearerRequired = authenticateBearer({ required: true });
export const authenticateBearerOptional = authenticateBearer({ required: false });
