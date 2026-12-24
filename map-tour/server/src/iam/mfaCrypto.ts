import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { IamError } from './errors.js';

export interface LoadedMfaKey {
  key: Buffer;
  keyId: string;
}

export interface MfaKeyProvider {
  isConfigured(): Promise<boolean>;
  getKey(): Promise<LoadedMfaKey>;
}

export interface EncryptedSecret {
  ciphertext: Buffer;
  iv: Buffer;
  tag: Buffer;
  keyId: string;
}

/**
 * Generates a 32-byte random AES-256-GCM encryption key encoded in base64 (for dev-local & tests).
 */
export function generateMfaEncryptionKeyBase64(): string {
  return crypto.randomBytes(32).toString('base64');
}

/**
 * Parses and validates a base64-encoded 32-byte AES-256 key.
 * `keyId` = first 8 lowercase hex characters of SHA-256(key) to support future key rotation.
 */
export function parseMfaEncryptionKey(rawBase64: string): LoadedMfaKey {
  const trimmed = rawBase64.trim();
  if (!trimmed) {
    throw new IamError(
      503,
      'mfa_not_configured',
      'Hệ thống xác thực hai lớp (MFA) chưa được cấu hình khoá mã hoá.',
    );
  }

  const key = Buffer.from(trimmed, 'base64');
  if (key.length !== 32 || key.toString('base64') !== trimmed) {
    throw new IamError(
      503,
      'mfa_not_configured',
      'Khoá mã hoá MFA không hợp lệ (cần đúng 32 byte mã hoá base64).',
    );
  }

  const keyId = crypto.createHash('sha256').update(key).digest('hex').slice(0, 8);
  return { key, keyId };
}

/**
 * Creates an MfaKeyProvider backed by a 0600 file containing a 32-byte base64 key.
 * Missing or invalid files fail closed with `503 mfa_not_configured` and NEVER log key material.
 */
export function createFileMfaKeyProvider(resolvePath: () => string | undefined): MfaKeyProvider {
  let cachedPath: string | undefined;
  let cachedMtimeMs: number | undefined;
  let cachedKey: LoadedMfaKey | null = null;

  async function tryLoad(): Promise<LoadedMfaKey | null> {
    const filePath = resolvePath()?.trim();
    if (!filePath) {
      cachedPath = undefined;
      cachedMtimeMs = undefined;
      cachedKey = null;
      return null;
    }

    try {
      const stat = await fs.stat(filePath);
      if (cachedKey && cachedPath === filePath && cachedMtimeMs === stat.mtimeMs) {
        return cachedKey;
      }
      const raw = await fs.readFile(filePath, 'utf-8');
      const loaded = parseMfaEncryptionKey(raw);
      cachedPath = filePath;
      cachedMtimeMs = stat.mtimeMs;
      cachedKey = loaded;
      return loaded;
    } catch {
      cachedPath = undefined;
      cachedMtimeMs = undefined;
      cachedKey = null;
      return null;
    }
  }

  return {
    async isConfigured(): Promise<boolean> {
      const loaded = await tryLoad();
      return loaded !== null;
    },
    async getKey(): Promise<LoadedMfaKey> {
      const loaded = await tryLoad();
      if (!loaded) {
        throw new IamError(
          503,
          'mfa_not_configured',
          'Hệ thống xác thực hai lớp (MFA) chưa được cấu hình khoá mã hoá.',
        );
      }
      return loaded;
    },
  };
}

export const defaultMfaKeyProvider: MfaKeyProvider = createFileMfaKeyProvider(
  () => process.env.AUTH_MFA_ENCRYPTION_KEY_FILE?.trim() || undefined,
);

/**
 * Encrypts a TOTP secret using AES-256-GCM with a random 12-byte IV and AAD bound to `userId`.
 */
export function encryptMfaSecret(
  plaintextSecret: string,
  userId: string,
  keyMaterial: LoadedMfaKey,
): EncryptedSecret {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyMaterial.key, iv);
  cipher.setAAD(Buffer.from(userId, 'utf8'));
  const ciphertext = Buffer.concat([cipher.update(plaintextSecret, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    ciphertext,
    iv,
    tag,
    keyId: keyMaterial.keyId,
  };
}

/**
 * Decrypts a stored TOTP secret using AES-256-GCM, verifying `keyId`, auth tag, and `userId` AAD.
 */
export function decryptMfaSecret(
  encrypted: EncryptedSecret,
  userId: string,
  keyMaterial: LoadedMfaKey,
): string {
  if (encrypted.keyId !== keyMaterial.keyId) {
    throw new IamError(
      503,
      'mfa_not_configured',
      'Khoá mã hoá MFA không khớp với dữ liệu đã lưu.',
    );
  }
  try {
    const decipher = crypto.createDecipheriv('aes-256-gcm', keyMaterial.key, encrypted.iv);
    decipher.setAAD(Buffer.from(userId, 'utf8'));
    decipher.setAuthTag(encrypted.tag);
    const plaintext = Buffer.concat([decipher.update(encrypted.ciphertext), decipher.final()]);
    return plaintext.toString('utf8');
  } catch {
    throw new IamError(
      503,
      'mfa_not_configured',
      'Không thể giải mã bí mật MFA bằng khoá hiện tại.',
    );
  }
}
