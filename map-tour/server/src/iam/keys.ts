import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { calculateJwkThumbprint, exportJWK, importPKCS8, importSPKI, type JWK } from 'jose';
import { IamError } from './errors.js';

export interface PublicJwk extends JWK {
  kty: string;
  crv?: string;
  x?: string;
  kid: string;
  use: 'sig';
  alg: 'EdDSA';
}

export interface LoadedKeyMaterial {
  privateKey: CryptoKey;
  publicKey: CryptoKey;
  publicJwk: PublicJwk;
  kid: string;
}

export interface KeyProvider {
  isConfigured(): Promise<boolean>;
  getKeyMaterial(): Promise<LoadedKeyMaterial>;
  getPublicJwks(): Promise<{ keys: PublicJwk[] }>;
}

/**
 * Generates an Ed25519 key pair in PKCS#8 PEM format (for dev-local and tests).
 */
export function generateEd25519PrivateKeyPem(): string {
  const { privateKey } = crypto.generateKeyPairSync('ed25519');
  return privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
}

export async function loadEd25519KeyMaterialFromPem(privateKeyPem: string): Promise<LoadedKeyMaterial> {
  let nodePrivateKey: crypto.KeyObject;
  try {
    nodePrivateKey = crypto.createPrivateKey({
      key: privateKeyPem,
      format: 'pem',
    });
  } catch {
    throw new IamError(503, 'auth_not_configured', 'Khoá ký JWT không hợp lệ hoặc không đọc được.');
  }

  if (nodePrivateKey.asymmetricKeyType !== 'ed25519') {
    throw new IamError(503, 'auth_not_configured', 'Khoá ký JWT phải là khoá Ed25519.');
  }

  const nodePublicKey = crypto.createPublicKey(nodePrivateKey);
  const publicPem = nodePublicKey.export({ type: 'spki', format: 'pem' }).toString();

  const [privateKey, publicKey] = await Promise.all([
    importPKCS8(privateKeyPem, 'EdDSA'),
    importSPKI(publicPem, 'EdDSA'),
  ]);

  const rawJwk = await exportJWK(publicKey);
  // Defense-in-depth: strip any private key material (d) before exposing public JWK.
  const { d: _privateComponent, ...safePublicFields } = rawJwk;
  void _privateComponent;

  const kid = await calculateJwkThumbprint(safePublicFields, 'sha256');
  const publicJwk: PublicJwk = {
    ...safePublicFields,
    kty: safePublicFields.kty ?? 'OKP',
    kid,
    use: 'sig',
    alg: 'EdDSA',
  };

  if ('d' in publicJwk) {
    throw new Error('Invariant violation: public JWK must not contain private component "d"');
  }

  return {
    privateKey,
    publicKey,
    publicJwk,
    kid,
  };
}

/**
 * Creates a KeyProvider backed by a PKCS#8 PEM file path.
 * Missing or unreadable key files never crash the server and never log key material;
 * auth operations receive 503 `auth_not_configured`.
 */
export function createFileKeyProvider(resolvePath: () => string | undefined): KeyProvider {
  let cachedPath: string | undefined;
  let cachedMtimeMs: number | undefined;
  let cachedMaterial: LoadedKeyMaterial | null = null;

  async function tryLoad(): Promise<LoadedKeyMaterial | null> {
    const filePath = resolvePath()?.trim();
    if (!filePath) {
      cachedPath = undefined;
      cachedMtimeMs = undefined;
      cachedMaterial = null;
      return null;
    }

    try {
      const stat = await fs.stat(filePath);
      if (cachedMaterial && cachedPath === filePath && cachedMtimeMs === stat.mtimeMs) {
        return cachedMaterial;
      }
      const pem = await fs.readFile(filePath, 'utf-8');
      const material = await loadEd25519KeyMaterialFromPem(pem);
      cachedPath = filePath;
      cachedMtimeMs = stat.mtimeMs;
      cachedMaterial = material;
      return material;
    } catch {
      cachedPath = undefined;
      cachedMtimeMs = undefined;
      cachedMaterial = null;
      return null;
    }
  }

  return {
    async isConfigured(): Promise<boolean> {
      const material = await tryLoad();
      return material !== null;
    },
    async getKeyMaterial(): Promise<LoadedKeyMaterial> {
      const material = await tryLoad();
      if (!material) {
        throw new IamError(
          503,
          'auth_not_configured',
          'Hệ thống xác thực chưa được cấu hình khoá ký JWT.',
        );
      }
      return material;
    },
    async getPublicJwks(): Promise<{ keys: PublicJwk[] }> {
      const material = await tryLoad();
      if (!material) {
        throw new IamError(
          503,
          'auth_not_configured',
          'Hệ thống xác thực chưa được cấu hình khoá ký JWT.',
        );
      }
      return { keys: [material.publicJwk] };
    },
  };
}

export const defaultKeyProvider: KeyProvider = createFileKeyProvider(
  () => process.env.AUTH_JWT_PRIVATE_KEY_FILE?.trim() || undefined,
);
