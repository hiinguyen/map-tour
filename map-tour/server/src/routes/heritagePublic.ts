import crypto from 'node:crypto';
import fs from 'node:fs';
import type { NextFunction, Request, Response, Router } from 'express';
import { pool } from '../db.js';
import { env } from '../env.js';
import {
  createUniformNotFoundError,
  getPublicHeritageResource,
  getPublicWorkMap,
  getPublicWorkMedia,
  getPublicWorkSections,
  listPublicVillageResources,
  PublicHeritageError,
  resolvePublicMediaDerivative,
  searchPublicHeritageWorks,
} from '../heritageWorks/publicApi/index.js';

export const HERITAGE_PUBLIC_V1_PATH_PATTERNS: readonly RegExp[] = [
  /^\/villages\/[^/]+\/heritage-works\/?$/,
  /^\/heritage-resources\/[^/]+\/?$/,
  /^\/works\/[^/]+\/sections\/?$/,
  /^\/works\/[^/]+\/media\/?$/,
  /^\/works\/[^/]+\/map\/?$/,
  /^\/heritage-search\/?$/,
  /^\/media\/[^/]+\/[^/]+\/?$/,
];

export interface HeritagePublicRoutesOptions {
  uploadsDir?: string;
}

function readSingleQuery(raw: unknown, paramName: string): string | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string') {
    throw new PublicHeritageError(400, 'invalid_parameter', `Tham số "${paramName}" không hợp lệ.`, {
      param: paramName,
    });
  }
  const trimmed = raw.trim();
  return trimmed === '' ? undefined : trimmed;
}

function etagMatchesHeader(ifNoneMatch: string | undefined, etag: string): boolean {
  if (!ifNoneMatch) return false;
  const trimmed = ifNoneMatch.trim();
  if (trimmed === '*') return true;
  const stripWeak = (tag: string) => tag.trim().replace(/^W\//i, '');
  const target = stripWeak(etag);
  return trimmed.split(',').some((candidate) => stripWeak(candidate) === target);
}

function sendPublicJsonWithEtag(req: Request, res: Response, payload: unknown): void {
  const body = JSON.stringify(payload);
  const hash = crypto.createHash('sha256').update(body, 'utf8').digest('hex').slice(0, 32);
  const etag = `"${hash}"`;

  res.setHeader('Cache-Control', 'public, max-age=60');
  res.setHeader('ETag', etag);

  if (etagMatchesHeader(req.header('if-none-match'), etag)) {
    res.status(304).end();
    return;
  }

  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.status(200).send(body);
}

function forwardPublicError(error: unknown, res: Response, next: NextFunction): void {
  if (error instanceof PublicHeritageError) {
    res.status(error.status).json({
      error: {
        code: error.code,
        message: error.message,
        ...(error.details ? { details: error.details } : {}),
      },
    });
    return;
  }
  next(error);
}

/**
 * Registers the WP 3.4.6 public read-only routes directly inside the existing `/api/v1` router
 * so they inherit its public CORS (`*`, GET/HEAD/OPTIONS only, no credentials), rate limiter,
 * `X-Request-Id`, `X-Content-Type-Options: nosniff`, 405/404 envelope, and error handler.
 */
export function registerHeritagePublicRoutes(
  router: Router,
  options?: HeritagePublicRoutesOptions,
): void {
  const uploadsDir = options?.uploadsDir ?? env.resourceUploadsDir;

  // GET /api/v1/villages/:villageIdOrSlug/heritage-works?type=&limit=&cursor=
  router.get('/villages/:villageIdOrSlug/heritage-works', async (req, res, next) => {
    try {
      const type = readSingleQuery(req.query.type, 'type');
      const limit = readSingleQuery(req.query.limit, 'limit');
      const cursor = readSingleQuery(req.query.cursor, 'cursor');
      const result = await listPublicVillageResources(pool, {
        villageIdOrSlug: req.params.villageIdOrSlug,
        type,
        limit,
        cursor,
      });
      sendPublicJsonWithEtag(req, res, result);
    } catch (error) {
      forwardPublicError(error, res, next);
    }
  });

  // GET /api/v1/heritage-resources/:resourceId
  router.get('/heritage-resources/:resourceId', async (req, res, next) => {
    try {
      const result = await getPublicHeritageResource(pool, req.params.resourceId);
      sendPublicJsonWithEtag(req, res, result);
    } catch (error) {
      forwardPublicError(error, res, next);
    }
  });

  // GET /api/v1/works/:workId/sections
  router.get('/works/:workId/sections', async (req, res, next) => {
    try {
      const result = await getPublicWorkSections(pool, req.params.workId);
      sendPublicJsonWithEtag(req, res, result);
    } catch (error) {
      forwardPublicError(error, res, next);
    }
  });

  // GET /api/v1/works/:workId/media?section=&role=
  router.get('/works/:workId/media', async (req, res, next) => {
    try {
      const section = readSingleQuery(req.query.section, 'section');
      const role = readSingleQuery(req.query.role, 'role');
      const result = await getPublicWorkMedia(pool, {
        workId: req.params.workId,
        section,
        role,
      });
      sendPublicJsonWithEtag(req, res, result);
    } catch (error) {
      forwardPublicError(error, res, next);
    }
  });

  // GET /api/v1/works/:workId/map
  router.get('/works/:workId/map', async (req, res, next) => {
    try {
      const result = await getPublicWorkMap(pool, req.params.workId);
      sendPublicJsonWithEtag(req, res, result);
    } catch (error) {
      forwardPublicError(error, res, next);
    }
  });

  // GET /api/v1/heritage-search?q=&village=&type=&limit=&cursor=
  router.get('/heritage-search', async (req, res, next) => {
    try {
      const q = readSingleQuery(req.query.q, 'q');
      const village = readSingleQuery(req.query.village, 'village');
      const type = readSingleQuery(req.query.type, 'type');
      const limit = readSingleQuery(req.query.limit, 'limit');
      const cursor = readSingleQuery(req.query.cursor, 'cursor');
      const result = await searchPublicHeritageWorks(pool, {
        q,
        village,
        type,
        limit,
        cursor,
      });
      sendPublicJsonWithEtag(req, res, result);
    } catch (error) {
      forwardPublicError(error, res, next);
    }
  });

  // GET /api/v1/media/:assetId/:variant (thumb | web | large — NEVER master)
  router.get('/media/:assetId/:variant', async (req, res, next) => {
    try {
      const file = await resolvePublicMediaDerivative(pool, {
        assetId: req.params.assetId.trim(),
        variant: req.params.variant.trim(),
        uploadsDir,
      });
      if (!file) {
        throw createUniformNotFoundError();
      }

      const etag = `"${file.sha256}"`;
      res.setHeader('Content-Type', file.mime);
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'public, max-age=300');
      res.setHeader('ETag', etag);

      if (etagMatchesHeader(req.header('if-none-match'), etag)) {
        res.status(304).end();
        return;
      }

      res.setHeader('Content-Length', String(file.byteSize));
      const stream = fs.createReadStream(file.absolutePath);
      stream.on('error', () => {
        if (!res.headersSent) {
          const notFound = createUniformNotFoundError();
          res.status(notFound.status).json({
            error: { code: notFound.code, message: notFound.message },
          });
        } else {
          res.destroy();
        }
      });
      stream.pipe(res);
    } catch (error) {
      forwardPublicError(error, res, next);
    }
  });
}
