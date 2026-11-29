import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import { env } from '../../env.js';
import { IamError } from '../errors.js';
import { generateOpaqueToken } from '../tokens.js';

export const REFRESH_COOKIE_NAME = 'mt_refresh';
export const CSRF_COOKIE_NAME = 'mt_csrf';
export const CSRF_HEADER_NAME = 'x-csrf-token';

export function isCookieSecure(): boolean {
  const raw = process.env.AUTH_COOKIE_SECURE?.trim().toLowerCase();
  if (raw === 'false' || raw === '0') return false;
  if (raw === 'true' || raw === '1') return true;
  return env.authCookieSecure;
}

export function getAllowedOrigins(corsOriginOverride?: string): string[] {
  const raw = corsOriginOverride ?? process.env.CORS_ORIGIN ?? env.corsOrigin;
  return raw
    .split(',')
    .map((item) => item.trim().replace(/\/+$/, ''))
    .filter((item) => item.length > 0);
}

export function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const result: Record<string, string> = {};
  if (!cookieHeader) {
    return result;
  }
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const eqIndex = part.indexOf('=');
    if (eqIndex <= 0) continue;
    const name = part.slice(0, eqIndex).trim();
    const rawValue = part.slice(eqIndex + 1).trim();
    if (!name) continue;
    try {
      result[name] = decodeURIComponent(rawValue);
    } catch {
      result[name] = rawValue;
    }
  }
  return result;
}

export function setAuthCookies(res: Response, refreshToken: string): string {
  const secure = isCookieSecure();
  const csrfToken = generateOpaqueToken();
  const maxAgeMs = env.authRefreshAbsoluteSeconds * 1000;

  res.cookie(REFRESH_COOKIE_NAME, refreshToken, {
    httpOnly: true,
    sameSite: 'strict',
    path: '/api/v1/auth',
    secure,
    maxAge: maxAgeMs,
  });

  res.cookie(CSRF_COOKIE_NAME, csrfToken, {
    httpOnly: false,
    sameSite: 'strict',
    path: '/',
    secure,
    maxAge: maxAgeMs,
  });

  return csrfToken;
}

export function clearAuthCookies(res: Response): void {
  const secure = isCookieSecure();

  res.clearCookie(REFRESH_COOKIE_NAME, {
    httpOnly: true,
    sameSite: 'strict',
    path: '/api/v1/auth',
    secure,
  });

  res.clearCookie(CSRF_COOKIE_NAME, {
    httpOnly: false,
    sameSite: 'strict',
    path: '/',
    secure,
  });
}

function timingSafeEqualString(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Enforces double-submit CSRF token (`X-CSRF-Token` matching `mt_csrf` cookie)
 * AND Origin check against `CORS_ORIGIN` when Origin header is present.
 */
export function assertCsrfAndOrigin(req: Request, corsOriginOverride?: string): void {
  const originHeader = req.headers.origin;
  if (originHeader !== undefined) {
    if (typeof originHeader !== 'string') {
      throw new IamError(403, 'csrf_origin_mismatch', 'Origin không hợp lệ.');
    }
    const normalizedOrigin = originHeader.trim().replace(/\/+$/, '');
    const allowed = getAllowedOrigins(corsOriginOverride);
    if (!allowed.includes(normalizedOrigin)) {
      throw new IamError(403, 'csrf_origin_mismatch', 'Origin không được phép thực hiện thao tác này.');
    }
  }

  const cookies = parseCookies(req.headers.cookie);
  const cookieToken = cookies[CSRF_COOKIE_NAME];
  const headerToken = req.headers[CSRF_HEADER_NAME];

  if (
    typeof cookieToken !== 'string' ||
    cookieToken.length === 0 ||
    typeof headerToken !== 'string' ||
    headerToken.length === 0 ||
    !timingSafeEqualString(cookieToken, headerToken)
  ) {
    throw new IamError(403, 'csrf_invalid', 'Thiếu hoặc sai mã chống CSRF (X-CSRF-Token).');
  }
}
