import crypto from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import cors from 'cors';
import express, { Router, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { pool } from '../db.js';
import { env } from '../env.js';
import type { MediaAssetType } from '../heritageWorks/db/types.js';
import {
  createSignedMediaUrl,
  ensurePrivateTempDir,
  IMAGE_MEMORY_LIMIT_BYTES,
  isValidSignedVariant,
  MEDIA_MAX_BYTES_BY_TYPE,
  resolveSignedMediaDelivery,
  updateMediaMetadata,
  uploadMediaVersion,
  usesStreamingUploadForMediaType,
  verifyMediaFixity,
  type MediaActorContext,
  type MediaVariantOrMaster,
  type SigningKeyProvider,
  type UploadedMediaPayload,
} from '../heritageWorks/media/index.js';
import {
  effectivePermissions,
  requirePermission,
  type ScopeResolution,
  type ScopeResolver,
} from '../iam/authorize.js';
import { IamError, iamErrorHandler, iamNotFoundHandler, sendIamError } from '../iam/errors.js';
import { defaultKeyProvider, type KeyProvider } from '../iam/keys.js';
import { defaultMfaKeyProvider, type MfaKeyProvider } from '../iam/mfaCrypto.js';
import type { Principal } from '../iam/principal.js';
import { getAllowedOrigins } from '../iam/routes/cookies.js';
import { createAuthenticateAdmin } from '../middleware/authenticate.js';
import { isUuid } from '../survey/surveyStorage.js';

export interface HeritageMediaRouterOptions {
  keyProvider?: KeyProvider;
  mfaKeyProvider?: MfaKeyProvider;
  corsOrigin?: string;
  uploadsDir?: string;
  signingKeyProvider?: SigningKeyProvider;
  nowMs?: () => number;
}

interface StreamedPrivateUploadFile extends Express.Multer.File {
  tempFilePath?: string;
  headerBytes?: Buffer;
  sha256Hex?: string;
  streamedByteSize?: number;
}

function createPrivateStreamingStorage(uploadsDir: string, maxBytes: number): multer.StorageEngine {
  return {
    _handleFile(_req, file, cb) {
      void (async () => {
        let tempFilePath: string | null = null;
        try {
          const tmpDir = await ensurePrivateTempDir(uploadsDir);
          tempFilePath = path.join(tmpDir, `upload-${crypto.randomUUID()}.part`);
          const writeStream = fs.createWriteStream(tempFilePath, { mode: 0o600, flags: 'wx' });
          const hash = crypto.createHash('sha256');
          const headerChunks: Buffer[] = [];
          let headerLen = 0;
          let byteSize = 0;
          let abortedError: Error | null = null;

          await new Promise<void>((resolve, reject) => {
            const fail = (err: Error) => {
              if (abortedError) return;
              abortedError = err;
              file.stream.unpipe?.();
              writeStream.destroy();
              reject(err);
            };

            file.stream.on('data', (chunk: Buffer) => {
              if (abortedError) return;
              byteSize += chunk.byteLength;
              if (byteSize > maxBytes) {
                fail(
                  new IamError(
                    413,
                    'file_too_large',
                    'Dung lượng tệp vượt quá giới hạn cho phép.',
                    { byteSize, maxBytes },
                  ),
                );
                return;
              }
              hash.update(chunk);
              if (headerLen < 64) {
                const needed = 64 - headerLen;
                headerChunks.push(chunk.subarray(0, needed));
                headerLen += Math.min(chunk.byteLength, needed);
              }
              if (!writeStream.write(chunk)) {
                file.stream.pause();
                writeStream.once('drain', () => {
                  if (!abortedError) file.stream.resume();
                });
              }
            });

            file.stream.on('end', () => {
              if (!abortedError) {
                writeStream.end();
              }
            });
            file.stream.on('error', (err) => fail(err));
            writeStream.on('error', (err) => fail(err));
            writeStream.on('finish', () => {
              if (!abortedError) resolve();
            });
          });

          cb(null, {
            path: tempFilePath,
            size: byteSize,
            tempFilePath,
            headerBytes: Buffer.concat(headerChunks),
            sha256Hex: hash.digest('hex'),
            streamedByteSize: byteSize,
          } as Partial<StreamedPrivateUploadFile>);
        } catch (err) {
          if (tempFilePath) {
            await fsp.unlink(tempFilePath).catch(() => undefined);
          }
          cb(err as Error);
        }
      })();
    },
    _removeFile(_req, file, cb) {
      const f = file as StreamedPrivateUploadFile;
      const target = f.tempFilePath ?? f.path;
      if (!target) {
        cb(null);
        return;
      }
      fsp.unlink(target).then(
        () => cb(null),
        () => cb(null),
      );
    },
  };
}

function requireIamUserSession(req: Request, res: Response, next: NextFunction): void {
  const principal = req.principal;
  if (!principal) {
    sendIamError(res, 401, 'unauthenticated', 'Yêu cầu xác thực phiên người dùng IAM.');
    return;
  }
  if (principal.kind !== 'user') {
    sendIamError(
      res,
      403,
      'iam_session_required',
      'API WP 3.4.6 không chấp nhận khoá quản trị dùng chung; vui lòng sử dụng phiên người dùng IAM.',
    );
    return;
  }
  next();
}

function getUserPrincipal(req: Request): Principal {
  if (!req.principal || req.principal.kind !== 'user') {
    throw new IamError(403, 'iam_session_required', 'Yêu cầu phiên người dùng IAM.');
  }
  return req.principal;
}

function buildActorContext(req: Request, route: string): MediaActorContext {
  const principal = getUserPrincipal(req);
  return {
    userId: principal.userId,
    actorLabel: principal.email,
    ip: req.ip || req.socket?.remoteAddress || null,
    correlationId: req.correlationId ?? null,
    httpMethod: req.method,
    route,
  };
}

const mediaAssetVillageResolver: ScopeResolver = async (req: Request): Promise<ScopeResolution> => {
  const id = req.params.id;
  if (!id || !isUuid(id)) {
    return { kind: 'entity', villageId: null, exists: false };
  }
  const res = await pool.query<{ village_id: string | null }>(
    'SELECT village_id FROM media_assets WHERE id = $1 LIMIT 1',
    [id],
  );
  if (res.rowCount === 0) {
    return { kind: 'entity', villageId: null, exists: false };
  }
  return { kind: 'entity', villageId: res.rows[0].village_id, exists: true };
};

function handleMediaUploadForAsset(uploadsDir: string) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const assetRes = await pool.query<{ media_type: MediaAssetType }>(
        'SELECT media_type FROM media_assets WHERE id = $1 LIMIT 1',
        [req.params.id],
      );
      if (assetRes.rowCount === 0) {
        sendIamError(res, 404, 'not_found', 'Không tìm thấy tài sản media.');
        return;
      }
      const mediaType = assetRes.rows[0].media_type;
      const maxBytes = MEDIA_MAX_BYTES_BY_TYPE[mediaType];
      const useStreaming = usesStreamingUploadForMediaType(mediaType);

      const upload = multer({
        storage: useStreaming
          ? createPrivateStreamingStorage(uploadsDir, maxBytes)
          : multer.memoryStorage(),
        defParamCharset: 'utf8',
        limits: {
          fileSize: useStreaming ? maxBytes : Math.min(maxBytes, IMAGE_MEMORY_LIMIT_BYTES),
          files: 1,
        },
      });

      upload.single('file')(req, res, (error: unknown) => {
        if (error && (res.headersSent || res.destroyed)) {
          return;
        }
        if (error instanceof multer.MulterError) {
          if (error.code === 'LIMIT_FILE_SIZE') {
            sendIamError(
              res,
              413,
              'file_too_large',
              `Dung lượng tệp vượt quá giới hạn tối đa cho loại ${mediaType}.`,
              { maxBytes, mediaType },
            );
            return;
          }
          sendIamError(res, 400, 'upload_error', `Lỗi tải tệp lên: ${error.message}`);
          return;
        }
        if (error instanceof IamError) {
          sendIamError(res, error.status, error.code, error.message, error.details);
          return;
        }
        if (error) {
          sendIamError(res, 400, 'upload_error', 'Lỗi tải tệp lên.');
          return;
        }
        next();
      });
    } catch (error) {
      next(error);
    }
  };
}

function requirePatchMediaPermission(req: Request, res: Response, next: NextFunction): void {
  const body =
    typeof req.body === 'object' && req.body !== null && !Array.isArray(req.body)
      ? (req.body as Record<string, unknown>)
      : {};
  const keys = Object.keys(body);
  const touchesRights = 'rights_status' in body;
  const touchesMetadata = keys.some((k) => k !== 'rights_status');

  const required: string[] = [];
  if (touchesRights) required.push('media.A');
  if (touchesMetadata || required.length === 0) required.push('media.U');

  const middleware = requirePermission(required, mediaAssetVillageResolver);
  void middleware(req, res, next);
}

export function createHeritageMediaAssetsRouter(options?: HeritageMediaRouterOptions): Router {
  const router = Router();
  const keyProvider = options?.keyProvider ?? defaultKeyProvider;
  const mfaKeyProvider = options?.mfaKeyProvider ?? defaultMfaKeyProvider;
  const allowedOrigins = getAllowedOrigins(options?.corsOrigin);
  const uploadsDir = options?.uploadsDir ?? env.resourceUploadsDir;

  router.use(
    cors({
      origin: allowedOrigins.length === 1 ? allowedOrigins[0] : allowedOrigins,
      credentials: true,
    }),
  );
  router.use(express.json({ limit: '64kb' }));
  router.use(createAuthenticateAdmin({ keyProvider, mfaKeyProvider }));
  router.use(requireIamUserSession);

  // POST /api/v1/media-assets/:id/versions — multipart file upload (master + derivatives)
  router.post(
    '/:id/versions',
    requirePermission('media.U', mediaAssetVillageResolver),
    handleMediaUploadForAsset(uploadsDir),
    async (req, res, next) => {
      try {
        const uploaded = req.file as StreamedPrivateUploadFile | undefined;
        if (!uploaded) {
          sendIamError(res, 400, 'file_missing', 'Thiếu tệp media tải lên (field "file").');
          return;
        }

        const payload: UploadedMediaPayload = uploaded.tempFilePath
          ? {
              kind: 'tempFile',
              tempFilePath: uploaded.tempFilePath,
              header: uploaded.headerBytes ?? Buffer.alloc(0),
              sha256: uploaded.sha256Hex ?? '',
              originalName: uploaded.originalname,
              declaredMime: uploaded.mimetype,
              byteSize: uploaded.streamedByteSize ?? uploaded.size,
            }
          : {
              kind: 'buffer',
              buffer: uploaded.buffer,
              originalName: uploaded.originalname,
              declaredMime: uploaded.mimetype,
              byteSize: uploaded.size,
            };

        const body =
          typeof req.body === 'object' && req.body !== null
            ? (req.body as Record<string, unknown>)
            : {};
        const reason = typeof body.reason === 'string' ? body.reason : null;

        const result = await uploadMediaVersion(pool, {
          assetId: req.params.id,
          file: payload,
          reason,
          actor: buildActorContext(req, '/api/v1/media-assets/:id/versions'),
          uploadsDir,
        });
        res.status(201).json(result);
      } catch (error) {
        next(error);
      }
    },
  );

  // PATCH /api/v1/media-assets/:id — metadata (media.U) and/or rights_status (media.A)
  router.patch('/:id', requirePatchMediaPermission, async (req, res, next) => {
    try {
      const principal = getUserPrincipal(req);
      const perms = effectivePermissions(principal);
      const canUpdateMetadata = perms.has('media.U');
      const canApproveRights = perms.has('media.A');

      const asset = await updateMediaMetadata(pool, {
        assetId: req.params.id,
        patch: req.body as Record<string, unknown>,
        canUpdateMetadata,
        canApproveRights,
        actor: buildActorContext(req, '/api/v1/media-assets/:id'),
      });
      res.json({ asset });
    } catch (error) {
      next(error);
    }
  });

  // GET /api/v1/media-assets/:id/signed-url?variant=master|large|web|thumb&ttl=
  router.get(
    '/:id/signed-url',
    requirePermission('media.V', mediaAssetVillageResolver),
    async (req, res, next) => {
      try {
        const variant =
          typeof req.query.variant === 'string' ? req.query.variant.trim() : 'web';
        let ttlSeconds: number | undefined;
        if (typeof req.query.ttl === 'string' && req.query.ttl.trim() !== '') {
          if (!/^\d+$/.test(req.query.ttl.trim())) {
            throw new IamError(400, 'invalid_ttl', 'Tham số ttl phải là số nguyên dương (1..300).');
          }
          ttlSeconds = Number.parseInt(req.query.ttl.trim(), 10);
        }

        const signed = await createSignedMediaUrl(pool, {
          assetId: req.params.id,
          variant,
          ttlSeconds,
          actor: buildActorContext(req, '/api/v1/media-assets/:id/signed-url'),
          nowMs: options?.nowMs?.(),
          signingKeyProvider: options?.signingKeyProvider,
        });

        res.json({
          url: signed.url,
          variant: signed.variant,
          version: signed.version,
          expiresAt: signed.expiresAt,
          ttlSeconds: signed.ttlSeconds,
        });
      } catch (error) {
        next(error);
      }
    },
  );

  // GET /api/v1/media-assets/:id/fixity — re-hash master and verify against DB sha256
  router.get(
    '/:id/fixity',
    requirePermission('media.V', mediaAssetVillageResolver),
    async (req, res, next) => {
      try {
        const result = await verifyMediaFixity(pool, {
          assetId: req.params.id,
          actor: buildActorContext(req, '/api/v1/media-assets/:id/fixity'),
          uploadsDir,
        });
        res.json(result);
      } catch (error) {
        next(error);
      }
    },
  );

  router.use(iamNotFoundHandler);
  router.use(iamErrorHandler);

  return router;
}

export function createHeritageMediaFilesRouter(options?: HeritageMediaRouterOptions): Router {
  const router = Router();
  const allowedOrigins = getAllowedOrigins(options?.corsOrigin);
  const uploadsDir = options?.uploadsDir ?? env.resourceUploadsDir;

  router.use(
    cors({
      origin: allowedOrigins.length === 1 ? allowedOrigins[0] : allowedOrigins,
      credentials: true,
    }),
  );

  // GET /api/v1/media-files/:token — streams private master/derivative for a valid signed HMAC token
  router.get('/:token', async (req, res, next) => {
    try {
      let expectedVariant: MediaVariantOrMaster | undefined;
      if (typeof req.query.variant === 'string' && req.query.variant.trim() !== '') {
        const rawVar = req.query.variant.trim();
        if (!isValidSignedVariant(rawVar)) {
          throw new IamError(403, 'invalid_signature', 'Biến thể media không hợp lệ.');
        }
        expectedVariant = rawVar;
      }

      const file = await resolveSignedMediaDelivery(pool, {
        token: req.params.token,
        expectedVariant,
        uploadsDir,
        nowMs: options?.nowMs?.(),
        signingKeyProvider: options?.signingKeyProvider,
      });

      const etag = `"${file.sha256}"`;
      res.setHeader('Content-Type', file.mime);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', `private, max-age=${file.remainingTtlSeconds}`);
      res.setHeader('ETag', etag);

      const ifNoneMatch = req.headers['if-none-match'];
      if (typeof ifNoneMatch === 'string' && ifNoneMatch.trim() === etag) {
        res.status(304).end();
        return;
      }

      res.setHeader('Content-Length', String(file.byteSize));
      const stream = fs.createReadStream(file.absolutePath);
      stream.on('error', () => {
        if (!res.headersSent) {
          sendIamError(res, 404, 'not_found', 'Không tìm thấy tệp media.');
        } else {
          res.destroy();
        }
      });
      stream.pipe(res);
    } catch (error) {
      next(error);
    }
  });

  router.use(iamNotFoundHandler);
  router.use(iamErrorHandler);

  return router;
}
