import { Router } from 'express';
import {
  buildApiCatalogWorkbookBuffer,
  CATALOG_FILENAME,
} from '../apiCatalog/catalogWorkbook.js';
import { buildOpenApiDocument } from '../apiCatalog/openapi.js';
import { requireAdminKey } from '../middleware/adminAuth.js';
import { buildAttachmentContentDisposition } from '../resourceImport/templateWorkbook.js';

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export const adminApiCatalogRouter = Router();

adminApiCatalogRouter.use(requireAdminKey);

adminApiCatalogRouter.get('/admin/api-catalog.xlsx', async (_req, res, next) => {
  try {
    const buffer = await buildApiCatalogWorkbookBuffer();
    res.setHeader('Content-Type', XLSX_MIME);
    res.setHeader(
      'Content-Disposition',
      buildAttachmentContentDisposition(CATALOG_FILENAME, CATALOG_FILENAME),
    );
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(buffer);
  } catch (error) {
    next(error);
  }
});

adminApiCatalogRouter.get('/admin/openapi.json', (_req, res, next) => {
  try {
    const doc = buildOpenApiDocument();
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(`${JSON.stringify(doc, null, 2)}\n`);
  } catch (error) {
    next(error);
  }
});
