import fs from 'node:fs';
import { Router } from 'express';
import { pool } from '../db.js';
import { env } from '../env.js';
import { requireAdminKey } from '../middleware/adminAuth.js';
import {
  buildResourceContentDisposition,
  createResourceUploadMiddleware,
} from '../resources/resourceMedia.js';
import {
  addResourceMedia,
  createResource,
  findDuplicates,
  getResource,
  getResourceMediaFile,
  linkSurveyToResource,
  listResourceEvents,
  listResources,
  listUnregisteredEntities,
  patchResource,
  registerEntityAsResource,
  removeResourceMedia,
  setResourceCategories,
  setResourceCover,
  transitionResourceStatus,
  unlinkSurveyFromResource,
} from '../resources/resourceService.js';
import { extractRequestId } from '../survey/resourceCategoryAdmin.js';
import { handleSurveyError } from './surveyUploadMiddleware.js';

const handleResourceMediaUpload = createResourceUploadMiddleware(env.resourceUploadsDir);

export const adminResourcesRouter = Router();

adminResourcesRouter.use(requireAdminKey);

function queryString(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() : undefined;
}

// List resources with full filtering, sorting, and pagination (§3.1)
adminResourcesRouter.get('/admin/resources', async (req, res, next) => {
  try {
    const result = await listResources(pool, {
      q: queryString(req.query.q),
      village: queryString(req.query.village),
      group: queryString(req.query.group),
      category: queryString(req.query.category),
      nature: queryString(req.query.nature),
      status: queryString(req.query.status),
      linked: queryString(req.query.linked),
      updatedFrom: queryString(req.query.updatedFrom),
      updatedTo: queryString(req.query.updatedTo),
      sort: queryString(req.query.sort),
      order: queryString(req.query.order),
      page: queryString(req.query.page),
      pageSize: queryString(req.query.pageSize),
    });
    res.json(result);
  } catch (error) {
    handleSurveyError(error, res, next);
  }
});

// Static subpaths MUST precede `/admin/resources/:id`
adminResourcesRouter.get('/admin/resources/unregistered', async (req, res, next) => {
  try {
    const result = await listUnregisteredEntities(pool, {
      village: queryString(req.query.village),
      entityType: queryString(req.query.entityType),
      q: queryString(req.query.q),
      page: queryString(req.query.page),
      pageSize: queryString(req.query.pageSize),
    });
    res.json(result);
  } catch (error) {
    handleSurveyError(error, res, next);
  }
});

adminResourcesRouter.get('/admin/resources/duplicates', async (req, res, next) => {
  try {
    const result = await findDuplicates(pool, {
      name: queryString(req.query.name),
      village: queryString(req.query.village),
      lat: queryString(req.query.lat),
      lng: queryString(req.query.lng),
      excludeId: queryString(req.query.excludeId),
    });
    res.json(result);
  } catch (error) {
    handleSurveyError(error, res, next);
  }
});

adminResourcesRouter.post('/admin/resources/register', async (req, res, next) => {
  try {
    const requestId = extractRequestId(req.headers['x-request-id']);
    const registered = await registerEntityAsResource(pool, req.body, requestId);
    res.status(201).json(registered);
  } catch (error) {
    handleSurveyError(error, res, next);
  }
});

adminResourcesRouter.post('/admin/resources', async (req, res, next) => {
  try {
    const requestId = extractRequestId(req.headers['x-request-id']);
    const created = await createResource(pool, req.body, requestId);
    res.status(201).json(created);
  } catch (error) {
    handleSurveyError(error, res, next);
  }
});

adminResourcesRouter.get('/admin/resources/:id', async (req, res, next) => {
  try {
    const resource = await getResource(pool, req.params.id);
    res.json(resource);
  } catch (error) {
    handleSurveyError(error, res, next);
  }
});

adminResourcesRouter.patch('/admin/resources/:id', async (req, res, next) => {
  try {
    const requestId = extractRequestId(req.headers['x-request-id']);
    const updated = await patchResource(pool, req.params.id, req.body, requestId);
    res.json(updated);
  } catch (error) {
    handleSurveyError(error, res, next);
  }
});

adminResourcesRouter.post('/admin/resources/:id/status', async (req, res, next) => {
  try {
    const requestId = extractRequestId(req.headers['x-request-id']);
    const updated = await transitionResourceStatus(pool, req.params.id, req.body, requestId);
    res.json(updated);
  } catch (error) {
    handleSurveyError(error, res, next);
  }
});

adminResourcesRouter.put('/admin/resources/:id/categories', async (req, res, next) => {
  try {
    const requestId = extractRequestId(req.headers['x-request-id']);
    const updated = await setResourceCategories(pool, req.params.id, req.body, requestId);
    res.json(updated);
  } catch (error) {
    handleSurveyError(error, res, next);
  }
});

adminResourcesRouter.post('/admin/resources/:id/surveys', async (req, res, next) => {
  try {
    const requestId = extractRequestId(req.headers['x-request-id']);
    const updated = await linkSurveyToResource(pool, req.params.id, req.body, requestId);
    res.status(201).json(updated);
  } catch (error) {
    handleSurveyError(error, res, next);
  }
});

adminResourcesRouter.delete('/admin/resources/:id/surveys/:surveyId', async (req, res, next) => {
  try {
    const requestId = extractRequestId(req.headers['x-request-id']);
    const rawRevision = req.body?.revision ?? req.query.revision;
    const updated = await unlinkSurveyFromResource(
      pool,
      req.params.id,
      req.params.surveyId,
      rawRevision,
      requestId,
    );
    res.json(updated);
  } catch (error) {
    handleSurveyError(error, res, next);
  }
});

adminResourcesRouter.post(
  '/admin/resources/:id/media',
  handleResourceMediaUpload,
  async (req, res, next) => {
    try {
      if (!req.file) {
        res.status(400).json({ error: 'Thiếu tệp tải lên.' });
        return;
      }
      const requestId = extractRequestId(req.headers['x-request-id']);
      const result = await addResourceMedia(
        pool,
        env.resourceUploadsDir,
        req.params.id,
        {
          tempFilePath: req.file.path,
          originalName: req.file.originalname,
          declaredMime: req.file.mimetype,
          sizeBytes: req.file.size,
          caption: req.body?.caption,
          revision: req.body?.revision ?? req.query.revision,
        },
        requestId,
      );
      res.status(201).json(result);
    } catch (error) {
      handleSurveyError(error, res, next);
    }
  },
);

adminResourcesRouter.get('/admin/resources/:id/media/:mediaId/file', async (req, res, next) => {
  try {
    const file = await getResourceMediaFile(pool, env.resourceUploadsDir, {
      resourceId: req.params.id,
      mediaId: req.params.mediaId,
    });
    res.setHeader('Content-Type', file.contentType);
    res.setHeader(
      'Content-Disposition',
      buildResourceContentDisposition(file.caption, file.contentType),
    );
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

adminResourcesRouter.delete('/admin/resources/:id/media/:mediaId', async (req, res, next) => {
  try {
    const requestId = extractRequestId(req.headers['x-request-id']);
    const rawRevision = req.body?.revision ?? req.query.revision;
    const result = await removeResourceMedia(
      pool,
      env.resourceUploadsDir,
      req.params.id,
      req.params.mediaId,
      rawRevision,
      requestId,
    );
    res.json(result);
  } catch (error) {
    handleSurveyError(error, res, next);
  }
});

adminResourcesRouter.put('/admin/resources/:id/cover', async (req, res, next) => {
  try {
    const requestId = extractRequestId(req.headers['x-request-id']);
    const updated = await setResourceCover(pool, req.params.id, req.body, requestId);
    res.json(updated);
  } catch (error) {
    handleSurveyError(error, res, next);
  }
});

adminResourcesRouter.get('/admin/resources/:id/events', async (req, res, next) => {
  try {
    const events = await listResourceEvents(pool, req.params.id);
    res.json({ events });
  } catch (error) {
    handleSurveyError(error, res, next);
  }
});
