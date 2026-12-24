import crypto from 'node:crypto';
import { SignJWT, jwtVerify } from 'jose';
import { IamError } from './errors.js';
import type { LoadedKeyMaterial } from './keys.js';

export const ACCESS_TOKEN_TYP = 'at+jwt';
export const JWT_CLOCK_TOLERANCE_SECONDS = 30;
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuidString(value: string): boolean {
  return UUID_REGEX.test(value);
}

function defaultIssuer(): string {
  return process.env.AUTH_JWT_ISSUER?.trim() || 'map-tour-iam';
}

function defaultAudience(): string {
  return process.env.AUTH_JWT_AUDIENCE?.trim() || 'map-tour-api';
}

function defaultAccessTtlSeconds(): number {
  const raw = process.env.AUTH_ACCESS_TTL_SECONDS?.trim();
  if (!raw) return 600;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 600;
}

export interface AccessTokenClaims {
  sub: string;
  sid: string;
  roles: string[];
  jti: string;
  iss: string;
  aud: string;
  iat: number;
  nbf: number;
  exp: number;
}

export interface SignAccessTokenInput {
  userId: string;
  sessionId: string;
  roles: string[];
  keyMaterial: LoadedKeyMaterial;
  issuer?: string;
  audience?: string;
  ttlSeconds?: number;
  nowSeconds?: number;
}

export interface VerifyAccessTokenOptions {
  keyMaterial: LoadedKeyMaterial;
  issuer?: string;
  audience?: string;
  currentDate?: Date;
}

export async function signAccessToken(input: SignAccessTokenInput): Promise<{
  token: string;
  expiresIn: number;
  jti: string;
}> {
  const issuer = input.issuer ?? defaultIssuer();
  const audience = input.audience ?? defaultAudience();
  const ttlSeconds = input.ttlSeconds ?? defaultAccessTtlSeconds();
  const now = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  const jti = crypto.randomUUID();

  const token = await new SignJWT({
    sid: input.sessionId,
    roles: [...input.roles],
  })
    .setProtectedHeader({
      alg: 'EdDSA',
      typ: ACCESS_TOKEN_TYP,
      kid: input.keyMaterial.kid,
    })
    .setIssuer(issuer)
    .setAudience(audience)
    .setSubject(input.userId)
    .setJti(jti)
    .setIssuedAt(now)
    .setNotBefore(now)
    .setExpirationTime(now + ttlSeconds)
    .sign(input.keyMaterial.privateKey);

  return { token, expiresIn: ttlSeconds, jti };
}

export async function verifyAccessToken(
  token: string,
  options: VerifyAccessTokenOptions,
): Promise<AccessTokenClaims> {
  if (typeof token !== 'string' || token.trim().length === 0) {
    throw new IamError(401, 'invalid_token', 'Token truy cập không hợp lệ.');
  }

  const issuer = options.issuer ?? defaultIssuer();
  const audience = options.audience ?? defaultAudience();

  try {
    const { payload, protectedHeader } = await jwtVerify(token, options.keyMaterial.publicKey, {
      algorithms: ['EdDSA'],
      issuer,
      audience,
      typ: ACCESS_TOKEN_TYP,
      clockTolerance: JWT_CLOCK_TOLERANCE_SECONDS,
      ...(options.currentDate ? { currentDate: options.currentDate } : {}),
    });

    if (protectedHeader.alg !== 'EdDSA' || protectedHeader.typ !== ACCESS_TOKEN_TYP) {
      throw new IamError(401, 'invalid_token', 'Token truy cập không hợp lệ.');
    }

    const sub = payload.sub;
    const sid = payload.sid;
    const jti = payload.jti;
    const roles = payload.roles;

    if (
      typeof sub !== 'string' ||
      !isUuidString(sub) ||
      typeof sid !== 'string' ||
      !isUuidString(sid) ||
      typeof jti !== 'string' ||
      jti.length === 0 ||
      !Array.isArray(roles) ||
      !roles.every((r) => typeof r === 'string')
    ) {
      throw new IamError(401, 'invalid_token', 'Token truy cập thiếu thông tin bắt buộc.');
    }

    return {
      sub,
      sid,
      roles: [...roles],
      jti,
      iss: issuer,
      aud: audience,
      iat: payload.iat ?? 0,
      nbf: payload.nbf ?? 0,
      exp: payload.exp ?? 0,
    };
  } catch (error) {
    if (error instanceof IamError) {
      throw error;
    }
    throw new IamError(401, 'invalid_token', 'Token truy cập không hợp lệ hoặc đã hết hạn.');
  }
}

/** Generates a 256-bit cryptographically random opaque token (base64url). */
export function generateOpaqueToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

/** Computes lowercase 64-char hex SHA-256 hash of an opaque token for DB storage. */
export function hashOpaqueToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('hex');
}
