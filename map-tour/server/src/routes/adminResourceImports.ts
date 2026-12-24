import { Router, type NextFunction, type Request, type Response } from 'express';
import multer from 'multer';
import { pool } from '../db.js';
import { requirePermission } from '../iam/authorize.js';
import { anyScopeResolver } from '../iam/scopeResolvers.js';
import { authenticateAdmin } from '../middleware/authenticate.js';
import { MAX_IMPORT_FILE_BYTES } from '../resourceImport/detect.js';
import {
  cancelImportBatch,
  commitImportBatch,
  getImportBatch,
  listImportBatches,
  previewResourceImport,
} from '../resourceImport/importService.js';
import {
  buildAttachmentContentDisposition,
  generateCategoryTemplate,
  generateGeneralTemplate,
  generateGroupTemplate,
  generateSampleTemplate,
  listAvailableTemplates,
} from '../resourceImport/templateWorkbook.js';
import { extractRequestId } from '../survey/resourceCategoryAdmin.js';
import { handleSurveyError } from './surveyUploadMiddleware.js';

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const importUpload = multer({
  storage: multer.memoryStorage(),
  defParamCharset: 'utf8',
  limits: {
    fileSize: MAX_IMPORT_FILE_BYTES,
    files: 1,
  },
});

function handleImportFileUpload(req: Request, res: Response, next: NextFunction): void {
  importUpload.single('file')(req, res, (error: unknown) => {
    if (error && (res.headersSent || res.destroyed)) {
      return;
    }
    if (error instanceof multer.MulterError) {
      if (error.code === 'LIMIT_FILE_SIZE') {
        res.status(413).json({
          code: 'file_too_large',
          error: 'Dung lượng tệp vượt quá giới hạn tối đa 10 MB.',
        });
        return;
      }
      res.status(400).json({ error: `Lỗi tải tệp lên: ${error.message}` });
      return;
    }
    if (error) {
      res.status(400).json({ error: error instanceof Error ? error.message : 'Lỗi tải tệp lên.' });
      return;
    }
    next();
  });
}

function queryString(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() : undefined;
}

function sendWorkbook(
  res: Response,
  workbook: { buffer: Buffer; filename: string; asciiFilename: string },
): void {
  res.setHeader('Content-Type', XLSX_MIME);
  res.setHeader(
    'Content-Disposition',
    buildAttachmentContentDisposition(workbook.asciiFilename, workbook.filename),
  );
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(workbook.buffer);
}

export const adminResourceImportsRouter = Router();

adminResourceImportsRouter.use(authenticateAdmin);

// =========================================================================
// Excel template endpoints (§3.2)
// =========================================================================
adminResourceImportsRouter.get(
  '/admin/resource-templates',
  requirePermission('resource.V', anyScopeResolver),
  async (_req, res, next) => {
    try {
      const catalog = await listAvailableTemplates(pool);
      res.json(catalog);
    } catch (error) {
      handleSurveyError(error, res, next);
    }
  },
);

adminResourceImportsRouter.get(
  '/admin/resource-templates/general.xlsx',
  requirePermission('resource.V', anyScopeResolver),
  async (_req, res, next) => {
    try {
      const wb = await generateGeneralTemplate(pool);
      sendWorkbook(res, wb);
    } catch (error) {
      handleSurveyError(error, res, next);
    }
  },
);

adminResourceImportsRouter.get(
  '/admin/resource-templates/group/:group.xlsx',
  requirePermission('resource.V', anyScopeResolver),
  async (req, res, next) => {
    try {
      const wb = await generateGroupTemplate(pool, req.params.group);
      sendWorkbook(res, wb);
    } catch (error) {
      handleSurveyError(error, res, next);
    }
  },
);

adminResourceImportsRouter.get(
  '/admin/resource-templates/category/:code.xlsx',
  requirePermission('resource.V', anyScopeResolver),
  async (req, res, next) => {
    try {
      const wb = await generateCategoryTemplate(
        pool,
        req.params.code,
        queryString(req.query.group),
      );
      sendWorkbook(res, wb);
    } catch (error) {
      handleSurveyError(error, res, next);
    }
  },
);

adminResourceImportsRouter.get(
  '/admin/resource-templates/sample.xlsx',
  requirePermission('resource.V', anyScopeResolver),
  async (req, res, next) => {
    try {
      const wb = await generateSampleTemplate(
        pool,
        queryString(req.query.rows),
        queryString(req.query.group),
      );
      sendWorkbook(res, wb);
    } catch (error) {
      handleSurveyError(error, res, next);
    }
  },
);

// =========================================================================
// Resource import endpoints (§3.2)
// =========================================================================
adminResourceImportsRouter.post(
  '/admin/resource-imports',
  requirePermission('resource.C'),
  handleImportFileUpload,
  async (req, res, next) => {
    try {
      if (!req.file) {
        res.status(400).json({ code: 'file_missing', error: 'Thiếu tệp nhập dữ liệu (field "file").' });
        return;
      }
      const requestId = extractRequestId(req.headers['x-request-id'], req.correlationId);
      const preview = await previewResourceImport(pool, {
        buffer: req.file.buffer,
        originalName: req.file.originalname,
        sourceName: req.body?.sourceName,
        requestId,
      });
      res.status(201).json(preview);
    } catch (error) {
      handleSurveyError(error, res, next);
    }
  },
);

adminResourceImportsRouter.get(
  '/admin/resource-imports',
  requirePermission('resource.C'),
  async (req, res, next) => {
    try {
      const list = await listImportBatches(pool, {
        page: queryString(req.query.page),
        pageSize: queryString(req.query.pageSize),
      });
      res.json(list);
    } catch (error) {
      handleSurveyError(error, res, next);
    }
  },
);

adminResourceImportsRouter.get(
  '/admin/resource-imports/:id',
  requirePermission('resource.C'),
  async (req, res, next) => {
    try {
      const detail = await getImportBatch(pool, req.params.id);
      res.json(detail);
    } catch (error) {
      handleSurveyError(error, res, next);
    }
  },
);

adminResourceImportsRouter.post(
  '/admin/resource-imports/:id/commit',
  requirePermission('resource.C'),
  async (req, res, next) => {
    try {
      const requestId = extractRequestId(req.headers['x-request-id'], req.correlationId);
      const result = await commitImportBatch(pool, req.params.id, req.body, requestId);
      res.json(result);
    } catch (error) {
      handleSurveyError(error, res, next);
    }
  },
);

adminResourceImportsRouter.post(
  '/admin/resource-imports/:id/cancel',
  requirePermission('resource.C'),
  async (req, res, next) => {
  try {
    const result = await cancelImportBatch(pool, req.params.id);
    res.json(result);
  } catch (error) {
    handleSurveyError(error, res, next);
  }
});
