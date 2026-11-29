import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ExcelJS from 'exceljs';
import type express from 'express';
import { describe, expect, it } from 'vitest';
import { createApp } from '../app.js';
import { buildApiGuideMarkdown } from './apiGuide.js';
import {
  buildApiCatalogWorkbookBuffer,
  CATALOG_17_HEADERS,
  CATALOG_FILENAME,
  CATALOG_SHEET_NAMES,
} from './catalogWorkbook.js';
import { buildOpenApiDocument, type OpenApiDocument } from './openapi.js';
import {
  API_CATALOG_ENTRIES,
  API_CATALOG_SCOPE_STATEMENT,
  countApiCatalogByReadiness,
} from './registry.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
// src/apiCatalog -> src -> server -> map-tour -> repo root
const REPO_ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const STATIC_API_DIR = path.join(REPO_ROOT, 'docs', 'module-4.2-4.4', 'api');

interface ExtractedRoute {
  method: string;
  path: string;
}

interface ExpressLayer {
  route?: {
    path: string | string[];
    methods: Record<string, boolean>;
  };
  name?: string;
  regexp?: RegExp & { fast_slash?: boolean };
  handle?: {
    stack?: ExpressLayer[];
  };
}

function extractMountPrefix(regexp: (RegExp & { fast_slash?: boolean }) | undefined): string {
  if (!regexp || regexp.fast_slash) return '';
  const src = regexp.source
    .replace(/^\^/, '')
    .replace(/\\\/\?\(\?=\\\/\|\$\)$/, '')
    .replace(/\(\?=\\\/\|\$\)$/, '')
    .replace(/\\\//g, '/')
    .replace(/\\\./g, '.')
    .replace(/\$$/, '');
  return src === '/' ? '' : src;
}

function joinPaths(prefix: string, subpath: string): string {
  const combined = `${prefix}${subpath === '/' ? '' : subpath}` || '/';
  return combined.replace(/\/{2,}/g, '/').replace(/\/$/, '') || '/';
}

function collectExpressRoutes(app: express.Express): ExtractedRoute[] {
  const routes: ExtractedRoute[] = [];

  const walk = (stack: ExpressLayer[] | undefined, prefix: string): void => {
    if (!Array.isArray(stack)) return;
    for (const layer of stack) {
      if (layer.route) {
        const routePaths = Array.isArray(layer.route.path) ? layer.route.path : [layer.route.path];
        for (const routePath of routePaths) {
          const fullPath = joinPaths(prefix, routePath);
          for (const [m, enabled] of Object.entries(layer.route.methods)) {
            if (enabled && m !== '_all') {
              routes.push({ method: m.toUpperCase(), path: fullPath });
            }
          }
        }
      } else if (layer.handle?.stack) {
        const nextPrefix = joinPaths(prefix, extractMountPrefix(layer.regexp));
        walk(layer.handle.stack, nextPrefix === '/' ? '' : nextPrefix);
      }
    }
  };

  const routerStack = (app as unknown as { _router?: { stack?: ExpressLayer[] } })._router?.stack;
  walk(routerStack, '');
  return routes;
}

function isInCatalogScope(routePath: string): boolean {
  // IAM routes under /api/v1/auth and /api/v1/users are tracked for API Catalog registration in AT-IAM-03.
  if (
    routePath === '/api/v1/auth' ||
    routePath.startsWith('/api/v1/auth/') ||
    routePath === '/api/v1/users' ||
    routePath.startsWith('/api/v1/users/')
  ) {
    return false;
  }
  return (
    routePath === '/api/health' ||
    routePath === '/api/villages' ||
    routePath.startsWith('/api/villages/') ||
    routePath === '/api/v1' ||
    routePath.startsWith('/api/v1/') ||
    routePath === '/api/public/surveys' ||
    routePath.startsWith('/api/public/surveys/') ||
    routePath === '/api/admin/surveys' ||
    routePath.startsWith('/api/admin/surveys/') ||
    routePath === '/api/admin/resource-categories' ||
    routePath.startsWith('/api/admin/resource-categories/') ||
    routePath === '/api/admin/resources' ||
    routePath.startsWith('/api/admin/resources/') ||
    routePath === '/api/admin/resource-templates' ||
    routePath.startsWith('/api/admin/resource-templates/') ||
    routePath === '/api/admin/resource-imports' ||
    routePath.startsWith('/api/admin/resource-imports/') ||
    routePath === '/api/admin/resource-exports.xlsx' ||
    routePath === '/api/admin/api-catalog.json' ||
    routePath === '/api/admin/api-catalog.xlsx' ||
    routePath === '/api/admin/openapi.json'
  );
}

function resolveJsonPointer(doc: unknown, ref: string): unknown {
  if (!ref.startsWith('#/')) return undefined;
  const parts = ref
    .slice(2)
    .split('/')
    .map((p) => p.replace(/~1/g, '/').replace(/~0/g, '~'));
  let cur: unknown = doc;
  for (const part of parts) {
    if (cur === null || typeof cur !== 'object' || !(part in (cur as Record<string, unknown>))) {
      return undefined;
    }
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

function collectAllRefs(node: unknown, out: string[] = []): string[] {
  if (node === null || typeof node !== 'object') return out;
  if (Array.isArray(node)) {
    for (const item of node) collectAllRefs(item, out);
    return out;
  }
  for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
    if (k === '$ref' && typeof v === 'string') {
      out.push(v);
    } else {
      collectAllRefs(v, out);
    }
  }
  return out;
}

function extractWorkbookPlainData(
  wb: ExcelJS.Workbook,
  ignoreTimestampOnInfoSheet: boolean,
): Record<string, Array<Array<string | number | boolean | null>>> {
  const result: Record<string, Array<Array<string | number | boolean | null>>> = {};
  for (const ws of wb.worksheets) {
    const rows: Array<Array<string | number | boolean | null>> = [];
    ws.eachRow({ includeEmpty: false }, (row) => {
      const vals: Array<string | number | boolean | null> = [];
      for (let c = 1; c <= row.cellCount; c += 1) {
        const v = row.getCell(c).value;
        if (
          ignoreTimestampOnInfoSheet &&
          ws.name === CATALOG_SHEET_NAMES.INFO &&
          c === 2 &&
          String(row.getCell(1).value ?? '') === 'Thời điểm sinh'
        ) {
          vals.push('<TIMESTAMP>');
        } else if (v === null || v === undefined) {
          vals.push(null);
        } else if (v instanceof Date) {
          vals.push(v.toISOString());
        } else if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
          vals.push(v);
        } else {
          vals.push(String(v));
        }
      }
      rows.push(vals);
    });
    result[ws.name] = rows;
  }
  return result;
}

const SECRET_LIKE_PATTERNS: readonly RegExp[] = [
  /sk-[A-Za-z0-9]{20,}/,
  /ghp_[A-Za-z0-9]{20,}/,
  /AKIA[0-9A-Z]{16}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /x-admin-key:\s*(?!<ADMIN_KEY>)[A-Za-z0-9_-]{12,}/i,
];

const INTERNAL_JARGON_PATTERNS: readonly RegExp[] = [
  /\(A-\d+\)/,
  /\bOPEN-0?\d+\b/,
  /\bOPEN-42-[A-Z]\b/,
  /\bAT-4[24]-\d+\b/,
  /\bModule 4\.[1-4]\b/i,
  /Chung \(4\.4\)/,
];

describe('Module 4.2 — API Catalog registry, router parity, OpenAPI 3.0.3 & static artifact tests', () => {
  it('matches Express router stack 1:1 (all LIVE/PARTIAL exist, all scoped routes registered, PLANNED/BLOCKED have NO route)', () => {
    const app = createApp();
    const realRoutes = collectExpressRoutes(app);
    const scopedRealRoutes = realRoutes.filter((r) => isInCatalogScope(r.path));

    const realKeySet = new Set(scopedRealRoutes.map((r) => `${r.method} ${r.path}`));
    const liveEntries = API_CATALOG_ENTRIES.filter(
      (e) => e.readiness === 'LIVE' || e.readiness === 'PARTIAL',
    );
    const nonLiveEntries = API_CATALOG_ENTRIES.filter(
      (e) => e.readiness === 'PLANNED' || e.readiness === 'BLOCKED',
    );

    // Every entry ID is unique
    const ids = API_CATALOG_ENTRIES.map((e) => e.id);
    expect(new Set(ids).size).toBe(ids.length);

    // Every LIVE/PARTIAL entry matches an actual mounted Express route
    for (const entry of liveEntries) {
      const key = `${entry.method} ${entry.path}`;
      expect(realKeySet.has(key), `LIVE/PARTIAL entry missing real route: ${key}`).toBe(true);
    }

    // Every real route in the scoped prefixes has a LIVE/PARTIAL entry in the registry
    const liveKeySet = new Set(liveEntries.map((e) => `${e.method} ${e.path}`));
    for (const route of scopedRealRoutes) {
      const key = `${route.method} ${route.path}`;
      expect(liveKeySet.has(key), `Real Express route missing from API catalog: ${key}`).toBe(true);
    }

    // Every PLANNED or BLOCKED entry MUST NOT have a real route
    const allRealKeySet = new Set(realRoutes.map((r) => `${r.method} ${r.path}`));
    for (const entry of nonLiveEntries) {
      const key = `${entry.method} ${entry.path}`;
      expect(allRealKeySet.has(key), `PLANNED/BLOCKED entry must NOT have real route: ${key}`).toBe(
        false,
      );
    }

    // Sanity check counts
    const counts = countApiCatalogByReadiness();
    expect(counts.LIVE).toBeGreaterThanOrEqual(60);
    expect(counts.BLOCKED).toBeGreaterThanOrEqual(6);
    expect(counts.PLANNED).toBeGreaterThanOrEqual(2);
  });

  it('produces structurally valid OpenAPI 3.0.3 with unique operationIds, valid $ref pointers, AdminKey security scheme, and x-planned', () => {
    const doc = buildOpenApiDocument({ generatedAt: '2026-01-01T00:00:00.000Z' });
    expect(doc.openapi).toBe('3.0.3');
    expect(doc.components.securitySchemes).toHaveProperty('AdminKey');
    const adminKeyScheme = doc.components.securitySchemes.AdminKey as {
      type: string;
      in: string;
      name: string;
    };
    expect(adminKeyScheme).toMatchObject({ type: 'apiKey', in: 'header', name: 'x-admin-key' });

    const seenOpIds = new Set<string>();
    let opCount = 0;

    for (const [openApiPath, pathItem] of Object.entries(doc.paths)) {
      const templateParams = Array.from(openApiPath.matchAll(/\{([^}]+)\}/g)).map((m) => m[1]);
      for (const [method, rawOp] of Object.entries(pathItem)) {
        const op = rawOp as {
          operationId?: string;
          responses?: Record<string, unknown>;
          'x-readiness'?: string;
          parameters?: Array<{ name?: string; in?: string; $ref?: string }>;
        };
        opCount += 1;
        expect(op.operationId, `${method} ${openApiPath} operationId`).toBeTruthy();
        expect(seenOpIds.has(op.operationId!), `Duplicate operationId ${op.operationId}`).toBe(false);
        seenOpIds.add(op.operationId!);

        expect(op.responses && Object.keys(op.responses).length).toBeGreaterThan(0);
        expect(['LIVE', 'PARTIAL']).toContain(op['x-readiness']);

        // Every path template parameter must be declared in operation parameters
        for (const pName of templateParams) {
          const hasDeclared = (op.parameters ?? []).some(
            (p) => p.in === 'path' && p.name === pName,
          );
          expect(hasDeclared, `${method} ${openApiPath} missing path param ${pName}`).toBe(true);
        }
      }
    }

    const liveCount = API_CATALOG_ENTRIES.filter(
      (e) => e.readiness === 'LIVE' || e.readiness === 'PARTIAL',
    ).length;
    expect(opCount).toBe(liveCount);

    // Every $ref must resolve cleanly
    const refs = collectAllRefs(doc);
    expect(refs.length).toBeGreaterThan(20);
    for (const ref of refs) {
      expect(resolveJsonPointer(doc, ref), `Unresolved OpenAPI $ref: ${ref}`).toBeDefined();
    }

    // x-planned lists all PLANNED and BLOCKED entries
    const nonLiveCount = API_CATALOG_ENTRIES.filter(
      (e) => e.readiness === 'PLANNED' || e.readiness === 'BLOCKED',
    ).length;
    expect(doc['x-planned']).toHaveLength(nonLiveCount);
  });

  it('keeps static docs/module-4.2-4.4/api/* artifacts identical to fresh generation (except timestamp) with 17 exact headers and no secrets/jargon', async () => {
    const fixedTs = '2026-01-01T00:00:00.000Z';

    const [staticXlsxBuf, staticOpenApiRaw, staticGuideRaw, freshXlsxBuf] = await Promise.all([
      fs.readFile(path.join(STATIC_API_DIR, CATALOG_FILENAME)),
      fs.readFile(path.join(STATIC_API_DIR, 'openapi.json'), 'utf-8'),
      fs.readFile(path.join(STATIC_API_DIR, 'API_GUIDE.md'), 'utf-8'),
      buildApiCatalogWorkbookBuffer({ generatedAt: fixedTs }),
    ]);

    // 1. Compare openapi.json (ignoring info['x-generated-at'])
    const staticOpenApi = JSON.parse(staticOpenApiRaw) as OpenApiDocument;
    const freshOpenApi = buildOpenApiDocument({ generatedAt: fixedTs });
    expect({ ...staticOpenApi, info: { ...staticOpenApi.info, 'x-generated-at': fixedTs } }).toEqual(
      freshOpenApi,
    );

    // 2. Compare API_GUIDE.md (normalizing generated-at timestamp line)
    const normalizeGuide = (md: string) =>
      md.replace(
        /- \*\*Thời điểm sinh tài liệu:\*\* `[^`]+`/,
        `- **Thời điểm sinh tài liệu:** \`${fixedTs}\``,
      );
    const freshGuide = buildApiGuideMarkdown({ generatedAt: fixedTs });
    expect(normalizeGuide(staticGuideRaw)).toBe(freshGuide);

    // 3. Compare MAP_TOUR_API_CATALOG.xlsx sheet-by-sheet & cell-by-cell (ignoring timestamp cell)
    const staticWb = new ExcelJS.Workbook();
    await staticWb.xlsx.load(
      staticXlsxBuf as unknown as Parameters<typeof staticWb.xlsx.load>[0],
    );
    const freshWb = new ExcelJS.Workbook();
    await freshWb.xlsx.load(freshXlsxBuf as unknown as Parameters<typeof freshWb.xlsx.load>[0]);

    expect(staticWb.worksheets.map((w) => w.name)).toEqual([
      CATALOG_SHEET_NAMES.CATALOG,
      CATALOG_SHEET_NAMES.GUIDE,
      CATALOG_SHEET_NAMES.INFO,
    ]);

    const catalogSheet = staticWb.getWorksheet(CATALOG_SHEET_NAMES.CATALOG)!;
    const actualHeaders = CATALOG_17_HEADERS.map((_, idx) =>
      String(catalogSheet.getRow(1).getCell(idx + 1).value ?? ''),
    );
    expect(actualHeaders).toEqual([...CATALOG_17_HEADERS]);

    expect(extractWorkbookPlainData(staticWb, true)).toEqual(
      extractWorkbookPlainData(freshWb, true),
    );

    // Check scope statement appears in Guide sheet and Vietnam UTC+7 date + timezone in Info sheet
    const guideText = JSON.stringify(extractWorkbookPlainData(staticWb, true)[CATALOG_SHEET_NAMES.GUIDE]);
    expect(guideText).toContain(API_CATALOG_SCOPE_STATEMENT);

    const freshInfoSheet = freshWb.getWorksheet(CATALOG_SHEET_NAMES.INFO)!;
    // fixedTs = 2026-01-01T00:00:00.000Z -> Vietnam UTC+7 = 2026-01-01 07:00
    const genCell = freshInfoSheet.getRow(3).getCell(2);
    expect(genCell.value).toBeInstanceOf(Date);
    expect((genCell.value as Date).getUTCHours()).toBe(7);
    expect(genCell.numFmt).toBe('dd/mm/yyyy hh:mm');
    expect(freshInfoSheet.getRow(4).getCell(1).value).toBe('Múi giờ');
    expect(freshInfoSheet.getRow(4).getCell(2).value).toBe('Giờ Việt Nam (UTC+7)');

    // 4. Verify NO secret-looking strings and NO internal design/task jargon across all generated artifacts
    const allText = `${staticOpenApiRaw}\n${staticGuideRaw}\n${JSON.stringify(
      extractWorkbookPlainData(staticWb, true),
    )}`;
    for (const pattern of SECRET_LIKE_PATTERNS) {
      expect(pattern.test(allText), `Secret-like pattern matched: ${pattern}`).toBe(false);
    }
    for (const pattern of INTERNAL_JARGON_PATTERNS) {
      expect(pattern.test(allText), `Internal design/task jargon matched: ${pattern}`).toBe(false);
    }
  });
});
