import { Router } from 'express';
import { pool } from '../db.js';
import { requirePermission } from '../iam/authorize.js';
import { anyScopeResolver } from '../iam/scopeResolvers.js';
import { authenticateAdmin } from '../middleware/authenticate.js';
import {
  DEFAULT_MAX_EXPORT_ROWS,
  prepareResourceExport,
  streamResourceExportWorkbook,
} from '../resourceExport/exportWorkbook.js';
import { buildAttachmentContentDisposition } from '../resourceImport/templateWorkbook.js';
import { handleSurveyError } from './surveyUploadMiddleware.js';

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

function queryString(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() : undefined;
}

export interface AdminResourceExportsRouterOptions {
  /** Injectable row limit for testing 413 without inserting 5,001 rows (default 5,000). */
  maxExportRows?: number;
}

export function createAdminResourceExportsRouter(
  options?: AdminResourceExportsRouterOptions,
): Router {
  const router = Router();
  const maxRows = options?.maxExportRows ?? DEFAULT_MAX_EXPORT_ROWS;

  router.use(authenticateAdmin);

  router.get(
    '/admin/resource-exports.xlsx',
    requirePermission('resource.E', anyScopeResolver),
    async (req, res, next) => {
      try {
        const allowedVillageIds = req.scope && !req.scope.global ? req.scope.villageIds : undefined;
        const prepared = await prepareResourceExport(
          pool,
          {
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
            allowedVillageIds,
          },
          { maxRows },
        );

      res.status(200);
      res.setHeader('Content-Type', XLSX_MIME);
      res.setHeader(
        'Content-Disposition',
        buildAttachmentContentDisposition(prepared.filename, prepared.filename),
      );
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, no-store');

      await streamResourceExportWorkbook(pool, prepared, res);
    } catch (error) {
      if (res.headersSent) {
        console.error('Error while streaming resource export workbook:', error);
        res.destroy(error instanceof Error ? error : new Error('Export stream failed'));
        return;
      }
      handleSurveyError(error, res, next);
    }
  });

  return router;
}
