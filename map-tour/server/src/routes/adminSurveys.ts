import fs from 'node:fs';
import { Router } from 'express';
import { pool } from '../db.js';
import { env } from '../env.js';
import { requireAdminKey } from '../middleware/adminAuth.js';
import { SURVEY_FORMS } from '../survey/forms/index.js';
import { serializeFormsForApi } from '../survey/serializeForm.js';
import {
  addMedia,
  adminSaveSurvey,
  getLinkOptions,
  getMediaFile,
  getSurvey,
  listResourceCategories,
  listSurveys,
  removeMedia,
  RESOURCE_CATEGORY_SUGGESTIONS,
  reviewSurvey,
  setSurveyCategories,
} from '../survey/surveyService.js';
import { buildInlineContentDisposition } from '../survey/surveyStorage.js';
import { createEvidenceUploadMiddleware, handleSurveyError } from './surveyUploadMiddleware.js';

const handleEvidenceUpload = createEvidenceUploadMiddleware(env.surveyUploadsDir);

export const adminSurveysRouter = Router();

adminSurveysRouter.use(requireAdminKey);

adminSurveysRouter.get('/admin/resource-categories', async (_req, res, next) => {
  try {
    const categories = await listResourceCategories(pool);
    res.json({
      categories,
      suggestions: RESOURCE_CATEGORY_SUGGESTIONS,
    });
  } catch (error) {
    handleSurveyError(error, res, next);
  }
});

adminSurveysRouter.get('/admin/surveys/forms', (_req, res) => {
  res.json(serializeFormsForApi(SURVEY_FORMS));
});

adminSurveysRouter.get('/admin/surveys', async (req, res, next) => {
  try {
    const formKey = typeof req.query.formKey === 'string' ? req.query.formKey.trim() : undefined;
    const villageId = typeof req.query.villageId === 'string' ? req.query.villageId.trim() : undefined;
    const status = typeof req.query.status === 'string' ? req.query.status.trim() : undefined;
    const source = typeof req.query.source === 'string' ? req.query.source.trim() : undefined;
    const category = typeof req.query.category === 'string' ? req.query.category.trim() : undefined;
    const items = await listSurveys(pool, { formKey, villageId, status, source, category });
    res.json(items);
  } catch (error) {
    handleSurveyError(error, res, next);
  }
});

adminSurveysRouter.get('/admin/surveys/:id', async (req, res, next) => {
  try {
    const record = await getSurvey(pool, req.params.id);
    res.json(record);
  } catch (error) {
    handleSurveyError(error, res, next);
  }
});

adminSurveysRouter.put('/admin/surveys/:id/categories', async (req, res, next) => {
  try {
    const updated = await setSurveyCategories(pool, req.params.id, {
      revision: req.body?.revision,
      primary: req.body?.primary,
      secondary: req.body?.secondary,
    });
    res.json(updated);
  } catch (error) {
    handleSurveyError(error, res, next);
  }
});

adminSurveysRouter.put('/admin/surveys/:id', async (req, res, next) => {
  try {
    const updated = await adminSaveSurvey(pool, req.params.id, {
      revision: req.body?.revision,
      title: req.body?.title,
      villageId: req.body?.villageId,
      links: req.body?.links,
      answers: req.body?.answers,
      restrictedAnswers: req.body?.restrictedAnswers,
    });
    res.json(updated);
  } catch (error) {
    handleSurveyError(error, res, next);
  }
});

adminSurveysRouter.post('/admin/surveys/:id/review', async (req, res, next) => {
  try {
    const reviewed = await reviewSurvey(pool, req.params.id, {
      revision: req.body?.revision,
      decision: req.body?.decision,
      note: req.body?.note,
    });
    res.json(reviewed);
  } catch (error) {
    handleSurveyError(error, res, next);
  }
});

adminSurveysRouter.get('/admin/surveys/:id/link-options', async (req, res, next) => {
  try {
    const options = await getLinkOptions(pool, req.params.id);
    res.json(options);
  } catch (error) {
    handleSurveyError(error, res, next);
  }
});

adminSurveysRouter.post(
  '/admin/surveys/:id/media',
  handleEvidenceUpload,
  async (req, res, next) => {
    try {
      if (!req.file) {
        res.status(400).json({ error: 'Thiếu tệp tải lên.' });
        return;
      }
      const fieldKey = typeof req.query.field === 'string' ? req.query.field.trim() : '';
      const result = await addMedia(pool, env.surveyUploadsDir, {
        recordId: req.params.id,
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

adminSurveysRouter.get('/admin/surveys/:id/media/:mediaId/file', async (req, res, next) => {
  try {
    const file = await getMediaFile(pool, env.surveyUploadsDir, {
      recordId: req.params.id,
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

adminSurveysRouter.delete('/admin/surveys/:id/media/:mediaId', async (req, res, next) => {
  try {
    const result = await removeMedia(pool, env.surveyUploadsDir, {
      recordId: req.params.id,
      mediaId: req.params.mediaId,
    });
    res.json(result);
  } catch (error) {
    handleSurveyError(error, res, next);
  }
});
