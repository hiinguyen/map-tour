import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { env } from '../../env.js';
import { IamError } from '../../iam/errors.js';
import type { MediaDerivativeVariant } from '../db/types.js';

const ASSET_CODE_REGEX =
  /^([A-Z]{1,6})-[A-Z]{2,3}-[0-9]{3}-[A-Z]{2,3}-(IMG|DRW|PAN|AUD|VID|M3D)-[0-9]{4}$/;
const SAFE_EXT_REGEX = /^\.[a-z0-9]{2,5}$/;

export type MediaVariantOrMaster = 'master' | MediaDerivativeVariant;

function isPathInsideOrEqual(candidate: string, parent: string): boolean {
  const rel = path.relative(parent, candidate);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

function assertPrivateRootDir(uploadsDir: string): string {
  const rootDir = path.resolve(uploadsDir);
  const publicUploadsDir = path.resolve(env.uploadsDir);
  if (isPathInsideOrEqual(rootDir, publicUploadsDir)) {
    throw new Error('Private heritage media storage root must never reside inside public UPLOADS_DIR');
  }
  return rootDir;
}

/**
 * Generates a deterministic relative storage key strictly from `asset_code`, `version`, and `variant`.
 * Never uses any user-supplied filename.
 * Example: `works/media/LC/LC-KT-001-CTI-IMG-0007/v2/master.jpg`
 */
export function buildMediaStorageKey(params: {
  assetCode: string;
  version: number;
  variant: MediaVariantOrMaster;
  extension: string;
}): string {
  const match = ASSET_CODE_REGEX.exec(params.assetCode);
  if (!match) {
    throw new IamError(400, 'invalid_asset_code', 'Mã tài sản media không hợp lệ.');
  }
  if (!Number.isInteger(params.version) || params.version < 1) {
    throw new IamError(400, 'invalid_version', 'Số phiên bản media phải là số nguyên dương.');
  }
  const ext = params.extension.toLowerCase();
  if (!SAFE_EXT_REGEX.test(ext)) {
    throw new IamError(400, 'invalid_extension', 'Phần mở rộng tệp lưu trữ không hợp lệ.');
  }
  const villagePrefix = match[1];
  const fileName = params.variant === 'master' ? `master${ext}` : `${params.variant}${ext}`;
  return `works/media/${villagePrefix}/${params.assetCode}/v${params.version}/${fileName}`;
}

/**
 * Resolves a relative storage key inside `uploadsDir` with strict containment & traversal checks.
 * Rejects empty keys, NUL bytes, backslashes, absolute paths, drive letters, and `..` segments.
 */
export function resolvePrivateMediaPath(uploadsDir: string, storageKey: string): string {
  const rootDir = assertPrivateRootDir(uploadsDir);

  if (
    typeof storageKey !== 'string' ||
    storageKey.length === 0 ||
    storageKey.includes('\u0000') ||
    storageKey.includes('\\') ||
    storageKey.startsWith('/') ||
    /^[A-Za-z]:/.test(storageKey)
  ) {
    throw new IamError(400, 'invalid_storage_key', 'Đường dẫn lưu trữ nội bộ không hợp lệ.');
  }

  const segments = storageKey.split('/');
  if (segments.some((seg) => seg === '' || seg === '.' || seg === '..')) {
    throw new IamError(400, 'invalid_storage_key', 'Đường dẫn lưu trữ nội bộ không hợp lệ.');
  }

  const resolved = path.resolve(rootDir, storageKey);
  const rel = path.relative(rootDir, resolved);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new IamError(400, 'invalid_storage_key', 'Đường dẫn lưu trữ vượt ra ngoài kho riêng tư.');
  }

  return resolved;
}

export async function ensurePrivateTempDir(uploadsDir: string): Promise<string> {
  const rootDir = assertPrivateRootDir(uploadsDir);
  const tmpDir = path.resolve(rootDir, 'works/media/.tmp');
  const rel = path.relative(rootDir, tmpDir);
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error('Resolved private temp dir escapes private uploads root');
  }
  await fs.mkdir(tmpDir, { recursive: true, mode: 0o700 });
  return tmpDir;
}

/**
 * Writes `data` atomically to `resolvePrivateMediaPath(uploadsDir, storageKey)` with mode 0600
 * by writing to a sibling temporary filename and renaming.
 */
export async function writePrivateBufferAtomic(
  uploadsDir: string,
  storageKey: string,
  data: Buffer,
): Promise<string> {
  const targetPath = resolvePrivateMediaPath(uploadsDir, storageKey);
  await fs.mkdir(path.dirname(targetPath), { recursive: true });
  const tmpPath = `${targetPath}.tmp-${crypto.randomBytes(8).toString('hex')}`;
  try {
    await fs.writeFile(tmpPath, data, { mode: 0o600 });
    await fs.chmod(tmpPath, 0o600);
    await fs.rename(tmpPath, targetPath);
    return targetPath;
  } catch (error) {
    await fs.unlink(tmpPath).catch(() => undefined);
    throw error;
  }
}

/**
 * Moves a private temporary file (already inside `uploadsDir`) atomically to its final master path
 * with mode 0600.
 */
export async function movePrivateTempFileAtomic(
  uploadsDir: string,
  tempFilePath: string,
  storageKey: string,
): Promise<string> {
  const rootDir = assertPrivateRootDir(uploadsDir);
  const resolvedTemp = path.resolve(tempFilePath);
  const relTemp = path.relative(rootDir, resolvedTemp);
  if (!relTemp || relTemp.startsWith('..') || path.isAbsolute(relTemp)) {
    throw new IamError(400, 'invalid_storage_key', 'Tệp tạm nằm ngoài kho riêng tư.');
  }

  const targetPath = resolvePrivateMediaPath(uploadsDir, storageKey);
  await fs.mkdir(path.dirname(targetPath), { recursive: true });
  await fs.chmod(resolvedTemp, 0o600);
  await fs.rename(resolvedTemp, targetPath);
  return targetPath;
}
