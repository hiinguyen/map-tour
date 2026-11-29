import { Router } from 'express';
import {
  buildApiCatalogWorkbookBuffer,
  CATALOG_FILENAME,
} from '../apiCatalog/catalogWorkbook.js';
import { buildOpenApiDocument } from '../apiCatalog/openapi.js';
import {
  API_CATALOG_ENTRIES,
  API_CATALOG_SCOPE_STATEMENT,
  API_CATALOG_VERSION,
  countApiCatalogByReadiness,
  READINESS_LABELS_VI,
} from '../apiCatalog/registry.js';
import { requirePermission } from '../iam/authorize.js';
import { anyScopeResolver } from '../iam/scopeResolvers.js';
import { authenticateAdmin } from '../middleware/authenticate.js';
import { buildAttachmentContentDisposition } from '../resourceImport/templateWorkbook.js';

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export const adminApiCatalogRouter = Router();

adminApiCatalogRouter.use(authenticateAdmin);

adminApiCatalogRouter.get(
  '/admin/api-catalog.json',
  requirePermission('api_catalog.V', anyScopeResolver),
  (_req, res, next) => {
  try {
    const groups = Array.from(new Set(API_CATALOG_ENTRIES.map((entry) => entry.group)));
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({
      version: API_CATALOG_VERSION,
      scope: API_CATALOG_SCOPE_STATEMENT,
      counts: countApiCatalogByReadiness(),
      readinessLabels: READINESS_LABELS_VI,
      groups,
      entries: API_CATALOG_ENTRIES.map((entry) => ({
        id: entry.id,
        group: entry.group,
        name: entry.name,
        purpose: entry.purpose,
        method: entry.method,
        path: entry.path,
        audience: entry.audience,
        auth: entry.auth,
        authKind: entry.authKind,
        params: entry.params,
        returns: entry.returns,
        statusCodes: entry.statusCodes,
        paging: entry.paging,
        exampleRequest: entry.exampleRequest,
        exampleResponse: entry.exampleResponse,
        readiness: entry.readiness,
        notes: entry.notes,
      })),
    });
  } catch (error) {
    next(error);
  }
});

adminApiCatalogRouter.get(
  '/admin/api-catalog.xlsx',
  requirePermission('api_catalog.V', anyScopeResolver),
  async (_req, res, next) => {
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

adminApiCatalogRouter.get(
  '/admin/openapi.json',
  requirePermission('api_catalog.V', anyScopeResolver),
  (_req, res, next) => {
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
