import fs from 'node:fs';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { pool } from '../db.js';
import { env } from '../env.js';
import type { KeyProvider } from '../iam/keys.js';
import type { BusinessRoleCode } from '../iam/principal.js';
import { authenticateBearer, authenticateBearerOptional } from '../middleware/authenticate.js';
import { createFixedWindowRateLimiter } from '../middleware/rateLimit.js';
import {
  addContributionMedia,
  createContribution,
  getContribution,
  getContributionMediaFile,
  removeContributionMedia,
  saveContribution,
  submitContribution,
  verifyContributionToken,
} from '../survey/contributionService.js';
import { SURVEY_FORMS } from '../survey/forms/index.js';
import { serializeFormsForApi } from '../survey/serializeForm.js';
import { buildInlineContentDisposition } from '../survey/surveyStorage.js';
import { createEvidenceUploadMiddleware, handleSurveyError } from './surveyUploadMiddleware.js';

const ONE_HOUR_MS = 60 * 60 * 1000;
const TEN_MINUTES_MS = 10 * 60 * 1000;

/**
 * Business roles permitted to attribute public contributions to their account
 * (`contribution.V@own` per SRS Ch.8 and ROLE_PERMISSION_MATRIX §3).
 */
const CONTRIBUTION_OWNER_ROLES = new Set<BusinessRoleCode>([
  'ROLE_TOURIST',
  'ROLE_RESIDENT',
  'ROLE_MERCHANT',
]);

export interface PublicSurveysRouterOptions {
  keyProvider?: KeyProvider;
}

function readSurveyTokenHeader(req: Request): string | undefined {
  // In-session write token is accepted strictly via the `x-survey-token` header — never via query string.
  return req.header('x-survey-token');
}

export function createPublicSurveysRouter(options?: PublicSurveysRouterOptions): Router {
  const router = Router();
  const handleEvidenceUpload = createEvidenceUploadMiddleware(env.surveyUploadsDir);
  const optionalBearer = options?.keyProvider
    ? authenticateBearer({ required: false, keyProvider: options.keyProvider })
    : authenticateBearerOptional;

  const createLimiter = createFixedWindowRateLimiter({
    bucket: 'public_survey_create',
    defaultMax: 10,
    defaultWindowMs: ONE_HOUR_MS,
    maxEnvVar: 'SURVEY_RATE_LIMIT_CREATE',
    windowMsEnvVar: 'SURVEY_RATE_LIMIT_CREATE_WINDOW_MS',
  });

  const writeLimiter = createFixedWindowRateLimiter({
    bucket: 'public_survey_write',
    defaultMax: 300,
    defaultWindowMs: TEN_MINUTES_MS,
    maxEnvVar: 'SURVEY_RATE_LIMIT_WRITE',
    windowMsEnvVar: 'SURVEY_RATE_LIMIT_WRITE_WINDOW_MS',
  });

  const mediaGetLimiter = createFixedWindowRateLimiter({
    bucket: 'public_survey_media_get',
    defaultMax: 600,
    defaultWindowMs: TEN_MINUTES_MS,
    maxEnvVar: 'SURVEY_RATE_LIMIT_MEDIA_GET',
    windowMsEnvVar: 'SURVEY_RATE_LIMIT_MEDIA_GET_WINDOW_MS',
  });

  // Never cache public survey contribution responses (contain sensitive contributor data / tokens).
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  router.get('/forms', (_req, res) => {
    res.json(serializeFormsForApi(SURVEY_FORMS));
  });

  router.post('/', createLimiter, optionalBearer, async (req, res, next) => {
    try {
      // Attribute ownership ONLY from a verified Bearer principal holding a Ch.8 C/V-own role.
      // Never accept contributor_user_id / userId from request body or client headers.
      let contributorUserId: string | null = null;
      if (
        req.principal?.kind === 'user' &&
        req.principal.roles.some((role) => CONTRIBUTION_OWNER_ROLES.has(role))
      ) {
        contributorUserId = req.principal.userId;
      }

      const result = await createContribution(pool, {
        formKey: req.body?.formKey,
        villageId: req.body?.villageId,
        title: req.body?.title,
        contributorName: req.body?.contributorName,
        contributorContact: req.body?.contributorContact,
        consent: req.body?.consent,
        honeypot: req.body?.website,
        contributorUserId,
      });
      res.status(201).json(result);
    } catch (error) {
      handleSurveyError(error, res, next);
    }
  });

  router.get('/:id', async (req, res, next) => {
    try {
      const record = await getContribution(pool, req.params.id, readSurveyTokenHeader(req));
      res.json(record);
    } catch (error) {
      handleSurveyError(error, res, next);
    }
  });

  router.put('/:id', writeLimiter, async (req, res, next) => {
    try {
      const updated = await saveContribution(pool, req.params.id, readSurveyTokenHeader(req), {
        revision: req.body?.revision,
        title: req.body?.title,
        answers: req.body?.answers,
        restrictedAnswers: req.body?.restrictedAnswers,
      });
      res.json(updated);
    } catch (error) {
      handleSurveyError(error, res, next);
    }
  });

  router.post('/:id/submit', writeLimiter, async (req, res, next) => {
    try {
      const submitted = await submitContribution(pool, req.params.id, readSurveyTokenHeader(req), {
        revision: req.body?.revision,
      });
      res.json(submitted);
    } catch (error) {
      handleSurveyError(error, res, next);
    }
  });

  router.post(
    '/:id/media',
    writeLimiter,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        // Verify resume token before accepting any multipart file onto disk.
        await verifyContributionToken(pool, req.params.id, readSurveyTokenHeader(req));
        next();
      } catch (error) {
        handleSurveyError(error, res, next);
      }
    },
    handleEvidenceUpload,
    async (req, res, next) => {
      try {
        if (!req.file) {
          res.status(400).json({ error: 'Thiếu tệp tải lên.' });
          return;
        }
        const fieldKey = typeof req.query.field === 'string' ? req.query.field.trim() : '';
        const result = await addContributionMedia(pool, env.surveyUploadsDir, {
          recordId: req.params.id,
          token: readSurveyTokenHeader(req),
          fieldKey,
          tempFilePath: req.file.path,
          originalName: req.file.originalname,
          declaredMime: req.file.mimetype,
          sizeBytes: req.file.size,
        });
        res.status(201).json(result);
      } catch (error) {
        handleSurveyError(error, res, next);
      }
    },
  );

  router.get('/:id/media/:mediaId/file', mediaGetLimiter, async (req, res, next) => {
    try {
      const file = await getContributionMediaFile(pool, env.surveyUploadsDir, {
        recordId: req.params.id,
        token: readSurveyTokenHeader(req),
        mediaId: req.params.mediaId,
      });
      res.setHeader('Content-Type', file.contentType);
      res.setHeader('Content-Disposition', buildInlineContentDisposition(file.caption));
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, no-store');

      const stream = fs.createReadStream(file.filePath);
      stream.on('error', (streamError) => {
        if (!res.headersSent) {
          next(streamError);
        } else {
          res.destroy(streamError);
        }
      });
      stream.pipe(res);
    } catch (error) {
      handleSurveyError(error, res, next);
    }
  });

  router.delete('/:id/media/:mediaId', writeLimiter, async (req, res, next) => {
    try {
      const result = await removeContributionMedia(pool, env.surveyUploadsDir, {
        recordId: req.params.id,
        token: readSurveyTokenHeader(req),
        mediaId: req.params.mediaId,
      });
      res.json(result);
    } catch (error) {
      handleSurveyError(error, res, next);
    }
  });

  // Catch-all for unmatched routes under /api/public/surveys so requests never fall through
  // to admin routers mounted later on /api (which would otherwise respond 401).
  router.use((_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.status(404).json({ error: 'Không tìm thấy.' });
  });

  return router;
}
