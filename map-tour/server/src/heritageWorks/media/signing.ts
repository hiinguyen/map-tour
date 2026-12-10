import crypto from 'node:crypto';
import { resolveHeritageMediaSigningKey } from '../../env.js';
import { IamError } from '../../iam/errors.js';
import { isUuid } from '../../survey/surveyStorage.js';
import type { MediaVariantOrMaster } from './storage.js';

export const MAX_SIGNED_URL_TTL_SECONDS = 300;
export const DEFAULT_SIGNED_URL_TTL_SECONDS = 300;

const VALID_SIGNED_VARIANTS: ReadonlySet<MediaVariantOrMaster> = new Set([
  'master',
  'thumb',
  'web',
  'large',
]);

export type SigningKeyProvider = () => Buffer | null;

export interface SignedMediaPayload {
  assetId: string;
  variant: MediaVariantOrMaster;
  version: number;
  exp: number;
}

export interface SignedMediaTokenResult {
  token: string;
  url: string;
  expiresAt: string;
  ttlSeconds: number;
  variant: MediaVariantOrMaster;
  version: number;
}

function defaultSigningKeyProvider(): Buffer | null {
  return resolveHeritageMediaSigningKey(
    process.env.HERITAGE_MEDIA_SIGNING_KEY,
    process.env.NODE_ENV,
  );
}

function getSigningKeyOrThrow(provider?: SigningKeyProvider): Buffer {
  const key = (provider ?? defaultSigningKeyProvider)();
  if (!key || key.byteLength < 32) {
    throw new IamError(
      503,
      'signing_key_not_configured',
      'Dịch vụ ký URL media chưa được cấu hình khoá ký hợp lệ (HERITAGE_MEDIA_SIGNING_KEY >= 32 bytes).',
    );
  }
  return key;
}

export function isValidSignedVariant(value: string): value is MediaVariantOrMaster {
  return VALID_SIGNED_VARIANTS.has(value as MediaVariantOrMaster);
}

/**
 * Signs `assetId|variant|version|exp` using HMAC-SHA256 and encodes as `<base64url(payload)>.<base64url(mac)>`.
 * TTL is bounded to `1..300` seconds.
 */
export function signMediaToken(params: {
  assetId: string;
  variant: MediaVariantOrMaster;
  version: number;
  ttlSeconds?: number;
  nowMs?: number;
  signingKeyProvider?: SigningKeyProvider;
}): SignedMediaTokenResult {
  if (!isUuid(params.assetId)) {
    throw new IamError(400, 'invalid_asset_id', 'Mã tài sản media không hợp lệ.');
  }
  if (!isValidSignedVariant(params.variant)) {
    throw new IamError(400, 'invalid_variant', 'Biến thể media không hợp lệ.');
  }
  if (!Number.isInteger(params.version) || params.version < 1) {
    throw new IamError(400, 'invalid_version', 'Phiên bản media không hợp lệ.');
  }

  const ttlSeconds = params.ttlSeconds ?? DEFAULT_SIGNED_URL_TTL_SECONDS;
  if (
    !Number.isInteger(ttlSeconds) ||
    ttlSeconds < 1 ||
    ttlSeconds > MAX_SIGNED_URL_TTL_SECONDS
  ) {
    throw new IamError(
      400,
      'invalid_ttl',
      `Thời hạn URL ký phải nằm trong khoảng 1..${MAX_SIGNED_URL_TTL_SECONDS} giây.`,
    );
  }

  const key = getSigningKeyOrThrow(params.signingKeyProvider);
  const nowSec = Math.floor((params.nowMs ?? Date.now()) / 1000);
  const exp = nowSec + ttlSeconds;
  const canonicalPayload = `${params.assetId}|${params.variant}|${params.version}|${exp}`;
  const mac = crypto.createHmac('sha256', key).update(canonicalPayload, 'utf8').digest();
  const payloadB64 = Buffer.from(canonicalPayload, 'utf8').toString('base64url');
  const macB64 = mac.toString('base64url');
  const token = `${payloadB64}.${macB64}`;

  return {
    token,
    url: `/api/v1/media-files/${token}`,
    expiresAt: new Date(exp * 1000).toISOString(),
    ttlSeconds,
    variant: params.variant,
    version: params.version,
  };
}

/**
 * Verifies a signed media token with constant-time HMAC comparison and expiration check.
 * - Production without valid signing key => 503 `signing_key_not_configured`
 * - Malformed or tampered signature => 403 `invalid_signature`
 * - Expired token => 403 `signed_url_expired`
 */
export function verifySignedMediaToken(
  token: string,
  options?: {
    nowMs?: number;
    expectedVariant?: MediaVariantOrMaster;
    signingKeyProvider?: SigningKeyProvider;
  },
): SignedMediaPayload & { remainingTtlSeconds: number } {
  const key = getSigningKeyOrThrow(options?.signingKeyProvider);

  if (typeof token !== 'string' || token.length < 16 || token.length > 512) {
    throw new IamError(403, 'invalid_signature', 'Chữ ký URL media không hợp lệ.');
  }

  const dotIdx = token.indexOf('.');
  if (dotIdx <= 0 || dotIdx !== token.lastIndexOf('.')) {
    throw new IamError(403, 'invalid_signature', 'Chữ ký URL media không hợp lệ.');
  }

  const payloadB64 = token.slice(0, dotIdx);
  const providedMacB64 = token.slice(dotIdx + 1);
  if (!/^[A-Za-z0-9_-]+$/.test(payloadB64) || !/^[A-Za-z0-9_-]+$/.test(providedMacB64)) {
    throw new IamError(403, 'invalid_signature', 'Chữ ký URL media không hợp lệ.');
  }

  let canonicalPayload: string;
  try {
    canonicalPayload = Buffer.from(payloadB64, 'base64url').toString('utf8');
  } catch {
    throw new IamError(403, 'invalid_signature', 'Chữ ký URL media không hợp lệ.');
  }

  // Compare canonical base64url MAC in constant time (also rejects non-canonical trailing padding bits)
  const expectedMacB64 = crypto
    .createHmac('sha256', key)
    .update(canonicalPayload, 'utf8')
    .digest('base64url');
  const providedMacBytes = Buffer.from(providedMacB64, 'utf8');
  const expectedMacBytes = Buffer.from(expectedMacB64, 'utf8');
  if (
    providedMacBytes.length !== expectedMacBytes.length ||
    !crypto.timingSafeEqual(providedMacBytes, expectedMacBytes)
  ) {
    throw new IamError(403, 'invalid_signature', 'Chữ ký URL media không hợp lệ.');
  }

  const parts = canonicalPayload.split('|');
  if (parts.length !== 4) {
    throw new IamError(403, 'invalid_signature', 'Nội dung URL ký không hợp lệ.');
  }
  const [assetId, variantRaw, versionRaw, expRaw] = parts;
  if (!isUuid(assetId) || !isValidSignedVariant(variantRaw)) {
    throw new IamError(403, 'invalid_signature', 'Nội dung URL ký không hợp lệ.');
  }
  if (!/^\d+$/.test(versionRaw) || !/^\d+$/.test(expRaw)) {
    throw new IamError(403, 'invalid_signature', 'Nội dung URL ký không hợp lệ.');
  }
  const version = Number.parseInt(versionRaw, 10);
  const exp = Number.parseInt(expRaw, 10);
  if (!Number.isSafeInteger(version) || version < 1 || !Number.isSafeInteger(exp)) {
    throw new IamError(403, 'invalid_signature', 'Nội dung URL ký không hợp lệ.');
  }

  if (options?.expectedVariant && variantRaw !== options.expectedVariant) {
    throw new IamError(403, 'invalid_signature', 'Biến thể media không khớp chữ ký.');
  }

  const nowSec = Math.floor((options?.nowMs ?? Date.now()) / 1000);
  if (exp <= nowSec) {
    throw new IamError(403, 'signed_url_expired', 'URL ký truy cập media đã hết hạn.');
  }

  return {
    assetId,
    variant: variantRaw,
    version,
    exp,
    remainingTtlSeconds: Math.max(1, exp - nowSec),
  };
}
