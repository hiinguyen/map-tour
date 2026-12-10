import crypto from 'node:crypto';
import { Router, type NextFunction, type Request, type Response } from 'express';
import { pool } from '../db.js';
import { toTourSite, type SiteRow } from '../lib/siteMapper.js';
import { normalizeNameKey } from '../lib/slugify.js';
import { createFixedWindowRateLimiter } from '../middleware/rateLimit.js';
import { escapeLikePrefix, isValidCategoryCodeFormat } from '../survey/resourceCategories.js';
import { isUuid } from '../survey/surveyStorage.js';
import {
  HERITAGE_PUBLIC_V1_PATH_PATTERNS,
  registerHeritagePublicRoutes,
} from './heritagePublic.js';

const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;
const DEFAULT_RATE_LIMIT_MAX = 120;
const DEFAULT_RATE_LIMIT_WINDOW_MS = 60_000;

const VN_DIACRITIC_FROM =
  'àáạảãâầấậẩẫăằắặẳẵèéẹẻẽêềếệểễìíịỉĩòóọỏõôồốộổỗơờớợởỡùúụủũưừứựửữỳýỵỷỹđ';
const VN_DIACRITIC_TO =
  'aaaaaaaaaaaaaaaaaeeeeeeeeeeeiiiiiooooooooooooooooouuuuuuuuuuuyyyyyd';

const REQUEST_ID_SAFE_REGEX = /^[A-Za-z0-9._-]{1,128}$/;
const ISO_DATE_ONLY_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_DATETIME_REGEX =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}:\d{2})$/;

function sqlFold(expr: string): string {
  return `regexp_replace(btrim(translate(lower(${expr}), '${VN_DIACRITIC_FROM}', '${VN_DIACRITIC_TO}')), '\\s+', ' ', 'g')`;
}

export class ApiV1Error extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(
    status: number,
    code: string,
    message: string,
    details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ApiV1Error';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function sendV1Error(
  res: Response,
  status: number,
  code: string,
  message: string,
  details?: Record<string, unknown>,
): void {
  res.status(status).json({
    error: {
      code,
      message,
      ...(details ? { details } : {}),
    },
  });
}

function readSingleQueryParam(raw: unknown, name: string): string | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'string') {
    throw new ApiV1Error(400, 'invalid_parameter', `Tham số "${name}" không hợp lệ.`, {
      param: name,
    });
  }
  const trimmed = raw.trim();
  return trimmed === '' ? undefined : trimmed;
}

function parsePagination(req: Request): { page: number; pageSize: number; offset: number } {
  const rawPage = readSingleQueryParam(req.query.page, 'page');
  let page = 1;
  if (rawPage !== undefined) {
    if (!/^\d+$/.test(rawPage)) {
      throw new ApiV1Error(400, 'invalid_parameter', 'Tham số page phải là số nguyên >= 1.', {
        param: 'page',
        value: rawPage,
      });
    }
    page = Number.parseInt(rawPage, 10);
    if (page < 1) {
      throw new ApiV1Error(400, 'invalid_parameter', 'Tham số page phải >= 1.', {
        param: 'page',
        value: rawPage,
      });
    }
  }

  const rawPageSize = readSingleQueryParam(req.query.pageSize, 'pageSize');
  let pageSize = DEFAULT_PAGE_SIZE;
  if (rawPageSize !== undefined) {
    if (!/^\d+$/.test(rawPageSize)) {
      throw new ApiV1Error(
        400,
        'invalid_parameter',
        `Tham số pageSize phải là số nguyên từ 1 đến ${MAX_PAGE_SIZE}.`,
        { param: 'pageSize', value: rawPageSize, min: 1, max: MAX_PAGE_SIZE },
      );
    }
    pageSize = Number.parseInt(rawPageSize, 10);
    if (pageSize < 1 || pageSize > MAX_PAGE_SIZE) {
      throw new ApiV1Error(
        400,
        'invalid_parameter',
        `Tham số pageSize phải từ 1 đến ${MAX_PAGE_SIZE}.`,
        { param: 'pageSize', value: rawPageSize, min: 1, max: MAX_PAGE_SIZE },
      );
    }
  }

  return { page, pageSize, offset: (page - 1) * pageSize };
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

function parseUpdatedSince(req: Request): string | undefined {
  const raw = readSingleQueryParam(req.query.updatedSince, 'updatedSince');
  if (raw === undefined) return undefined;

  const dateOnlyMatch = ISO_DATE_ONLY_REGEX.exec(raw);
  if (dateOnlyMatch) {
    const year = Number(dateOnlyMatch[1]);
    const month = Number(dateOnlyMatch[2]);
    const day = Number(dateOnlyMatch[3]);
    if (!isValidCalendarDate(year, month, day)) {
      throw new ApiV1Error(
        400,
        'invalid_parameter',
        'Tham số updatedSince không phải ngày ISO 8601 hợp lệ.',
        { param: 'updatedSince', value: raw },
      );
    }
    return new Date(`${raw}T00:00:00.000Z`).toISOString();
  }

  const dtMatch = ISO_DATETIME_REGEX.exec(raw);
  if (!dtMatch) {
    throw new ApiV1Error(
      400,
      'invalid_parameter',
      'Tham số updatedSince phải theo định dạng ISO 8601 (ví dụ 2026-01-01 hoặc 2026-01-01T00:00:00Z).',
      { param: 'updatedSince', value: raw },
    );
  }

  const year = Number(dtMatch[1]);
  const month = Number(dtMatch[2]);
  const day = Number(dtMatch[3]);
  const hour = Number(dtMatch[4]);
  const minute = Number(dtMatch[5]);
  const second = dtMatch[6] !== undefined ? Number(dtMatch[6]) : 0;

  if (
    !isValidCalendarDate(year, month, day) ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  ) {
    throw new ApiV1Error(
      400,
      'invalid_parameter',
      'Tham số updatedSince chứa thời gian ISO 8601 không hợp lệ.',
      { param: 'updatedSince', value: raw },
    );
  }

  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) {
    throw new ApiV1Error(
      400,
      'invalid_parameter',
      'Tham số updatedSince không thể phân tích thành thời điểm hợp lệ.',
      { param: 'updatedSince', value: raw },
    );
  }
  return parsed.toISOString();
}

function parseSort<T extends string>(
  req: Request,
  allowed: readonly T[],
  defaultSort: T,
  defaultOrderBySort: Readonly<Record<T, 'asc' | 'desc'>>,
): { sort: T; order: 'asc' | 'desc' } {
  const rawSort = readSingleQueryParam(req.query.sort, 'sort');
  let sort: T = defaultSort;
  if (rawSort !== undefined) {
    if (!allowed.includes(rawSort as T)) {
      throw new ApiV1Error(
        400,
        'invalid_parameter',
        `Tham số sort không hợp lệ (chỉ chấp nhận: ${allowed.join(', ')}).`,
        { param: 'sort', allowed: [...allowed], value: rawSort },
      );
    }
    sort = rawSort as T;
  }

  const rawOrder = readSingleQueryParam(req.query.order, 'order');
  let order: 'asc' | 'desc' = defaultOrderBySort[sort];
  if (rawOrder !== undefined) {
    const lower = rawOrder.toLowerCase();
    if (lower !== 'asc' && lower !== 'desc') {
      throw new ApiV1Error(
        400,
        'invalid_parameter',
        'Tham số order chỉ chấp nhận asc hoặc desc.',
        { param: 'order', value: rawOrder },
      );
    }
    order = lower;
  }

  return { sort, order };
}

function parseOptionalBooleanParam(req: Request, name: string): boolean | undefined {
  const raw = readSingleQueryParam(req.query[name], name);
  if (raw === undefined) return undefined;
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  throw new ApiV1Error(
    400,
    'invalid_parameter',
    `Tham số ${name} chỉ chấp nhận true hoặc false.`,
    { param: name, value: raw },
  );
}

interface VillageV1Row {
  id: string;
  slug: string;
  name: string;
  admin_location: string | null;
  main_occupations: string[] | null;
  founded_period: string | null;
  cover_url: string | null;
  updated_at: Date;
}

function toVillageV1Dto(row: VillageV1Row) {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    adminLocation: row.admin_location,
    mainOccupations: row.main_occupations ?? [],
    foundedPeriod: row.founded_period,
    coverUrl: row.cover_url,
    updatedAt: row.updated_at.toISOString(),
  };
}

interface SiteV1Row extends SiteRow {
  village_slug: string;
  updated_at: Date;
}

function toSiteV1Dto(row: SiteV1Row) {
  return {
    ...toTourSite(row),
    villageSlug: row.village_slug,
    updatedAt: row.updated_at.toISOString(),
  };
}

interface PublicCategoryRow {
  code: string;
  parent_code: string | null;
  level: number;
  name: string;
  examples: string | null;
  sort_order: number;
  is_leaf: boolean;
  is_active: boolean;
}

interface PublicCategoryFlatDto {
  code: string;
  name: string;
  parentCode: string | null;
  level: number;
  examples: string | null;
  isLeaf: boolean;
  isActive: boolean;
  path: string[];
}

interface PublicCategoryTreeNodeDto {
  code: string;
  name: string;
  parentCode: string | null;
  level: number;
  examples: string | null;
  isLeaf: boolean;
  isActive: boolean;
  children: PublicCategoryTreeNodeDto[];
}

async function fetchPublicCategoriesOrdered(): Promise<{
  flat: PublicCategoryFlatDto[];
  tree: PublicCategoryTreeNodeDto[];
}> {
  // Queries ONLY `tourism_resource_categories` — never joins survey/resource counts.
  const res = await pool.query<PublicCategoryRow>(
    `SELECT code, parent_code, level, name, examples, sort_order, is_leaf, is_active
       FROM tourism_resource_categories
      ORDER BY level ASC, sort_order ASC, code ASC`,
  );

  const childrenByParent = new Map<string | null, PublicCategoryRow[]>();
  for (const row of res.rows) {
    const list = childrenByParent.get(row.parent_code) ?? [];
    list.push(row);
    childrenByParent.set(row.parent_code, list);
  }
  for (const list of childrenByParent.values()) {
    list.sort((a, b) => a.sort_order - b.sort_order || a.code.localeCompare(b.code));
  }

  const flat: PublicCategoryFlatDto[] = [];

  const buildBranch = (
    parentCode: string | null,
    ancestorPath: string[],
  ): PublicCategoryTreeNodeDto[] => {
    const children = childrenByParent.get(parentCode) ?? [];
    const nodes: PublicCategoryTreeNodeDto[] = [];
    for (const row of children) {
      const nextPath = [...ancestorPath, row.name];
      flat.push({
        code: row.code,
        name: row.name,
        parentCode: row.parent_code,
        level: row.level,
        examples: row.examples,
        isLeaf: row.is_leaf,
        isActive: row.is_active,
        path: nextPath,
      });
      nodes.push({
        code: row.code,
        name: row.name,
        parentCode: row.parent_code,
        level: row.level,
        examples: row.examples,
        isLeaf: row.is_leaf,
        isActive: row.is_active,
        children: buildBranch(row.code, nextPath),
      });
    }
    return nodes;
  };

  const tree = buildBranch(null, []);
  return { flat, tree };
}

function filterCategoryTreeActive(
  nodes: PublicCategoryTreeNodeDto[],
): PublicCategoryTreeNodeDto[] {
  const out: PublicCategoryTreeNodeDto[] = [];
  for (const node of nodes) {
    if (!node.isActive) continue;
    out.push({
      ...node,
      children: filterCategoryTreeActive(node.children),
    });
  }
  return out;
}

function countTreeNodes(nodes: PublicCategoryTreeNodeDto[]): number {
  let count = 0;
  for (const n of nodes) {
    count += 1 + countTreeNodes(n.children);
  }
  return count;
}

const KNOWN_V1_PATH_PATTERNS: readonly RegExp[] = [
  /^\/?$/,
  /^\/villages\/?$/,
  /^\/villages\/[^/]+\/?$/,
  /^\/villages\/[^/]+\/sites\/?$/,
  /^\/sites\/?$/,
  /^\/sites\/[^/]+\/?$/,
  /^\/resource-categories\/?$/,
  /^\/resource-categories\/tree\/?$/,
  ...HERITAGE_PUBLIC_V1_PATH_PATTERNS,
];

function isKnownV1Path(pathname: string): boolean {
  return KNOWN_V1_PATH_PATTERNS.some((pattern) => pattern.test(pathname));
}

export interface ApiV1RouterOptions {
  /** Injectable rate limit max for tests (default 120 req/min/IP). */
  rateLimitMax?: number;
  /** Injectable rate limit window in ms for tests (default 60,000 ms). */
  rateLimitWindowMs?: number;
}

export function createApiV1Router(options?: ApiV1RouterOptions): Router {
  const router = Router();
  const rateLimitMax = options?.rateLimitMax ?? DEFAULT_RATE_LIMIT_MAX;
  const rateLimitWindowMs = options?.rateLimitWindowMs ?? DEFAULT_RATE_LIMIT_WINDOW_MS;

  // 1. Always attach X-Request-Id and public read-only CORS (*, GET only, no credentials)
  router.use((req: Request, res: Response, next: NextFunction) => {
    const incomingId = req.header('x-request-id')?.trim();
    const requestId =
      incomingId && REQUEST_ID_SAFE_REGEX.test(incomingId) ? incomingId : crypto.randomUUID();
    res.setHeader('X-Request-Id', requestId);

    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Request-Id');
    res.setHeader('Access-Control-Expose-Headers', 'X-Request-Id, Retry-After');
    res.removeHeader('Access-Control-Allow-Credentials');
    res.setHeader('X-Content-Type-Options', 'nosniff');

    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  // 2. Fixed-window rate limiter: 120 requests / minute / IP
  const v1RateLimiter = createFixedWindowRateLimiter({
    bucket: 'api_v1',
    defaultMax: rateLimitMax,
    defaultWindowMs: rateLimitWindowMs,
    maxEnvVar: options?.rateLimitMax !== undefined ? undefined : 'API_V1_RATE_LIMIT_MAX',
    windowMsEnvVar:
      options?.rateLimitWindowMs !== undefined ? undefined : 'API_V1_RATE_LIMIT_WINDOW_MS',
    onRateLimited: (_req, res, retryAfterSeconds) => {
      sendV1Error(
        res,
        429,
        'rate_limited',
        'Bạn gửi quá nhiều yêu cầu, vui lòng thử lại sau.',
        { retryAfterSeconds },
      );
    },
  });
  router.use(v1RateLimiter);

  // =========================================================================
  // GET /api/v1 — API metadata
  // =========================================================================
  router.get('/', (_req, res) => {
    res.json({
      version: 'v1',
      name: 'Map Tour Public API',
      description:
        'API công khai chỉ đọc cung cấp dữ liệu làng, điểm bản đồ và cây danh mục tài nguyên du lịch.',
      endpoints: [
        { path: '/api/v1/villages', description: 'Danh sách làng (hỗ trợ phân trang, tìm kiếm)' },
        { path: '/api/v1/villages/:slug', description: 'Thông tin một làng theo slug' },
        { path: '/api/v1/villages/:slug/sites', description: 'Danh sách điểm bản đồ của một làng' },
        {
          path: '/api/v1/sites',
          description: 'Danh sách điểm bản đồ (hỗ trợ lọc, tìm kiếm và đồng bộ tăng dần)',
        },
        { path: '/api/v1/sites/:id', description: 'Chi tiết một điểm bản đồ theo mã định danh' },
        {
          path: '/api/v1/resource-categories',
          description: 'Danh sách phẳng cây danh mục tài nguyên du lịch',
        },
        {
          path: '/api/v1/resource-categories/tree',
          description: 'Cây danh mục tài nguyên du lịch dạng phân cấp',
        },
      ],
      pagination: {
        defaultPageSize: DEFAULT_PAGE_SIZE,
        maxPageSize: MAX_PAGE_SIZE,
      },
      rateLimit: {
        maxRequests: rateLimitMax,
        windowSeconds: Math.round(rateLimitWindowMs / 1000),
      },
      documentation: {
        openapi: '/api/admin/openapi.json',
        catalog: '/api/admin/api-catalog.xlsx',
      },
    });
  });

  // =========================================================================
  // GET /api/v1/villages
  // =========================================================================
  router.get('/villages', async (req, res, next) => {
    try {
      const { page, pageSize, offset } = parsePagination(req);
      const q = readSingleQueryParam(req.query.q, 'q');
      const updatedSince = parseUpdatedSince(req);
      const { sort, order } = parseSort(req, ['name', 'slug', 'updatedAt'] as const, 'name', {
        name: 'asc',
        slug: 'asc',
        updatedAt: 'desc',
      });

      const clauses: string[] = [];
      const params: unknown[] = [];

      if (q) {
        const folded = normalizeNameKey(q);
        if (folded.length > 0) {
          params.push(`%${escapeLikePrefix(folded)}%`);
          const p = params.length;
          clauses.push(
            `(${sqlFold('v.name')} LIKE $${p} ESCAPE '\\' OR ${sqlFold(`COALESCE(v.admin_location, '')`)} LIKE $${p} ESCAPE '\\' OR lower(COALESCE(v.slug, '')) LIKE $${p} ESCAPE '\\')`,
          );
        }
      }

      if (updatedSince) {
        params.push(updatedSince);
        clauses.push(`v.updated_at >= $${params.length}::timestamptz`);
      }

      const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
      const dir = order === 'asc' ? 'ASC' : 'DESC';
      const orderBySql =
        sort === 'updatedAt'
          ? `v.updated_at ${dir}, v.name ASC`
          : sort === 'slug'
            ? `v.slug ${dir}, v.name ASC`
            : `v.name ${dir}`;

      const countRes = await pool.query<{ total: number }>(
        `SELECT COUNT(*)::int AS total FROM villages v ${whereSql}`,
        params,
      );
      const total = countRes.rows[0]?.total ?? 0;

      if (total === 0) {
        res.json({ items: [], total: 0, page, pageSize });
        return;
      }

      const listParams = [...params, pageSize, offset];
      const rowsRes = await pool.query<VillageV1Row>(
        `SELECT v.id, v.slug, v.name, v.admin_location, v.main_occupations, v.founded_period,
                v.updated_at,
                COALESCE(
                  cover.url,
                  (
                    SELECT m.url FROM sites s
                    JOIN media m ON m.id = s.cover_media_id
                    WHERE s.village_id = v.id AND s.cover_media_id IS NOT NULL AND m.kind = 'anh'
                    ORDER BY s.created_at
                    LIMIT 1
                  )
                ) AS cover_url
           FROM villages v
           LEFT JOIN media cover ON cover.id = v.cover_media_id AND cover.kind = 'anh'
           ${whereSql}
          ORDER BY ${orderBySql}
          LIMIT $${listParams.length - 1}
         OFFSET $${listParams.length}`,
        listParams,
      );

      res.json({
        items: rowsRes.rows.map(toVillageV1Dto),
        total,
        page,
        pageSize,
      });
    } catch (error) {
      next(error);
    }
  });

  // =========================================================================
  // GET /api/v1/villages/:slug
  // =========================================================================
  router.get('/villages/:slug', async (req, res, next) => {
    try {
      const slug = req.params.slug.trim();
      const result = await pool.query<VillageV1Row>(
        `SELECT v.id, v.slug, v.name, v.admin_location, v.main_occupations, v.founded_period,
                v.updated_at,
                COALESCE(
                  cover.url,
                  (
                    SELECT m.url FROM sites s
                    JOIN media m ON m.id = s.cover_media_id
                    WHERE s.village_id = v.id AND s.cover_media_id IS NOT NULL AND m.kind = 'anh'
                    ORDER BY s.created_at
                    LIMIT 1
                  )
                ) AS cover_url
           FROM villages v
           LEFT JOIN media cover ON cover.id = v.cover_media_id AND cover.kind = 'anh'
          WHERE v.slug = $1
          LIMIT 1`,
        [slug],
      );
      const row = result.rows[0];
      if (!row) {
        throw new ApiV1Error(404, 'not_found', 'Không tìm thấy làng theo slug đã yêu cầu.');
      }
      res.json(toVillageV1Dto(row));
    } catch (error) {
      next(error);
    }
  });

  // Shared helper for GET /villages/:slug/sites and GET /sites
  async function handleSitesList(
    req: Request,
    res: Response,
    fixedVillageSlug?: string,
  ): Promise<void> {
    const { page, pageSize, offset } = parsePagination(req);
    const villageParam = fixedVillageSlug ?? readSingleQueryParam(req.query.village, 'village');
    const category = readSingleQueryParam(req.query.category, 'category');
    const q = readSingleQueryParam(req.query.q, 'q');
    const updatedSince = parseUpdatedSince(req);
    const { sort, order } = parseSort(
      req,
      ['createdAt', 'name', 'updatedAt', 'category'] as const,
      'createdAt',
      {
        createdAt: 'asc',
        name: 'asc',
        updatedAt: 'desc',
        category: 'asc',
      },
    );

    if (fixedVillageSlug !== undefined) {
      const vCheck = await pool.query<{ id: string }>(
        'SELECT id FROM villages WHERE slug = $1 LIMIT 1',
        [fixedVillageSlug],
      );
      if (!vCheck.rows[0]) {
        throw new ApiV1Error(404, 'not_found', 'Không tìm thấy làng theo slug đã yêu cầu.');
      }
    }

    const clauses: string[] = [];
    const params: unknown[] = [];

    if (villageParam) {
      params.push(villageParam);
      clauses.push(`v.slug = $${params.length}`);
    }

    if (category) {
      params.push(category);
      clauses.push(`lower(s.category) = lower($${params.length})`);
    }

    if (q) {
      const folded = normalizeNameKey(q);
      if (folded.length > 0) {
        params.push(`%${escapeLikePrefix(folded)}%`);
        const p = params.length;
        clauses.push(
          `(${sqlFold('s.name')} LIKE $${p} ESCAPE '\\' OR ${sqlFold(`COALESCE(s.short_description, '')`)} LIKE $${p} ESCAPE '\\' OR ${sqlFold('s.category')} LIKE $${p} ESCAPE '\\')`,
        );
      }
    }

    if (updatedSince) {
      params.push(updatedSince);
      clauses.push(`s.updated_at >= $${params.length}::timestamptz`);
    }

    const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const dir = order === 'asc' ? 'ASC' : 'DESC';
    const orderBySql =
      sort === 'name'
        ? `s.name ${dir}, s.id ASC`
        : sort === 'updatedAt'
          ? `s.updated_at ${dir}, s.id ASC`
          : sort === 'category'
            ? `s.category ${dir}, s.name ASC`
            : `s.created_at ${dir}, s.id ASC`;

    const countRes = await pool.query<{ total: number }>(
      `SELECT COUNT(*)::int AS total
         FROM sites s
         JOIN villages v ON v.id = s.village_id
         ${whereSql}`,
      params,
    );
    const total = countRes.rows[0]?.total ?? 0;

    if (total === 0) {
      res.json({ items: [], total: 0, page, pageSize });
      return;
    }

    const listParams = [...params, pageSize, offset];
    const rowsRes = await pool.query<SiteV1Row>(
      `SELECT
         s.id,
         s.kind,
         s.name,
         s.category,
         s.short_description,
         v.name AS village_name,
         v.slug AS village_slug,
         s.position_lat,
         s.position_lng,
         s.boundary,
         m.url AS panorama_url,
         m.attribution AS panorama_attribution,
         cover.url AS cover_url,
         cover.attribution AS cover_attribution,
         hb.land_area_m2,
         s.updated_at
       FROM sites s
       JOIN villages v ON v.id = s.village_id
       LEFT JOIN heritage_buildings hb ON hb.id = s.heritage_building_id
       LEFT JOIN media m ON m.id = s.panorama_media_id
       LEFT JOIN media cover ON cover.id = s.cover_media_id AND cover.kind = 'anh'
       ${whereSql}
       ORDER BY ${orderBySql}
       LIMIT $${listParams.length - 1}
      OFFSET $${listParams.length}`,
      listParams,
    );

    res.json({
      items: rowsRes.rows.map(toSiteV1Dto),
      total,
      page,
      pageSize,
    });
  }

  // =========================================================================
  // GET /api/v1/villages/:slug/sites
  // =========================================================================
  router.get('/villages/:slug/sites', async (req, res, next) => {
    try {
      await handleSitesList(req, res, req.params.slug.trim());
    } catch (error) {
      next(error);
    }
  });

  // =========================================================================
  // GET /api/v1/sites
  // =========================================================================
  router.get('/sites', async (req, res, next) => {
    try {
      await handleSitesList(req, res);
    } catch (error) {
      next(error);
    }
  });

  // =========================================================================
  // GET /api/v1/sites/:id
  // =========================================================================
  router.get('/sites/:id', async (req, res, next) => {
    try {
      const id = req.params.id.trim();
      if (!isUuid(id)) {
        throw new ApiV1Error(404, 'not_found', 'Không tìm thấy điểm bản đồ.');
      }

      const result = await pool.query<SiteV1Row>(
        `SELECT
           s.id,
           s.kind,
           s.name,
           s.category,
           s.short_description,
           v.name AS village_name,
           v.slug AS village_slug,
           s.position_lat,
           s.position_lng,
           s.boundary,
           m.url AS panorama_url,
           m.attribution AS panorama_attribution,
           cover.url AS cover_url,
           cover.attribution AS cover_attribution,
           hb.land_area_m2,
           s.updated_at
         FROM sites s
         JOIN villages v ON v.id = s.village_id
         LEFT JOIN heritage_buildings hb ON hb.id = s.heritage_building_id
         LEFT JOIN media m ON m.id = s.panorama_media_id
         LEFT JOIN media cover ON cover.id = s.cover_media_id AND cover.kind = 'anh'
        WHERE s.id = $1
        LIMIT 1`,
        [id],
      );

      const row = result.rows[0];
      if (!row) {
        throw new ApiV1Error(404, 'not_found', 'Không tìm thấy điểm bản đồ.');
      }
      res.json(toSiteV1Dto(row));
    } catch (error) {
      next(error);
    }
  });

  // =========================================================================
  // GET /api/v1/resource-categories (flat)
  // =========================================================================
  router.get('/resource-categories', async (req, res, next) => {
    try {
      const { page, pageSize, offset } = parsePagination(req);
      const activeOnly = parseOptionalBooleanParam(req, 'activeOnly');
      const leafOnly = parseOptionalBooleanParam(req, 'leafOnly');
      const parentCode = readSingleQueryParam(req.query.parentCode, 'parentCode');
      const q = readSingleQueryParam(req.query.q, 'q');
      const { sort, order } = parseSort(req, ['order', 'code', 'name'] as const, 'order', {
        order: 'asc',
        code: 'asc',
        name: 'asc',
      });

      if (parentCode !== undefined && !isValidCategoryCodeFormat(parentCode)) {
        throw new ApiV1Error(400, 'invalid_parameter', 'Tham số parentCode không đúng định dạng mã danh mục.', {
          param: 'parentCode',
          value: parentCode,
        });
      }

      const { flat } = await fetchPublicCategoriesOrdered();
      let filtered = flat;

      if (activeOnly === true) {
        filtered = filtered.filter((c) => c.isActive);
      } else if (activeOnly === false) {
        filtered = filtered.filter((c) => !c.isActive);
      }
      if (leafOnly === true) {
        filtered = filtered.filter((c) => c.isLeaf);
      } else if (leafOnly === false) {
        filtered = filtered.filter((c) => !c.isLeaf);
      }
      if (parentCode !== undefined) {
        filtered = filtered.filter((c) => c.parentCode === parentCode);
      }
      if (q) {
        const folded = normalizeNameKey(q);
        if (folded.length > 0) {
          filtered = filtered.filter(
            (c) =>
              c.code.toLowerCase().includes(folded) ||
              normalizeNameKey(c.name).includes(folded) ||
              (c.examples ? normalizeNameKey(c.examples).includes(folded) : false),
          );
        }
      }

      const sorted = [...filtered];
      if (sort === 'code') {
        sorted.sort((a, b) => a.code.localeCompare(b.code));
      } else if (sort === 'name') {
        sorted.sort((a, b) => a.name.localeCompare(b.name, 'vi'));
      }
      if (order === 'desc') {
        sorted.reverse();
      }

      const total = sorted.length;
      const items = sorted.slice(offset, offset + pageSize);

      res.json({ items, total, page, pageSize });
    } catch (error) {
      next(error);
    }
  });

  // =========================================================================
  // GET /api/v1/resource-categories/tree (hierarchical)
  // =========================================================================
  router.get('/resource-categories/tree', async (req, res, next) => {
    try {
      const activeOnly = parseOptionalBooleanParam(req, 'activeOnly');
      const { tree } = await fetchPublicCategoriesOrdered();
      const items = activeOnly === true ? filterCategoryTreeActive(tree) : tree;
      res.json({
        items,
        total: countTreeNodes(items),
      });
    } catch (error) {
      next(error);
    }
  });

  // =========================================================================
  // WP 3.4.6 public read-only heritage works, search & media derivative routes
  // =========================================================================
  registerHeritagePublicRoutes(router);

  // =========================================================================
  // 405 Method Not Allowed for non-GET on known paths; 404 Not Found otherwise
  // (including BLOCKED `/api/v1/resources*` which has no route)
  // =========================================================================
  router.use((req: Request, res: Response) => {
    if (req.method !== 'GET' && req.method !== 'HEAD' && isKnownV1Path(req.path)) {
      res.setHeader('Allow', 'GET, HEAD, OPTIONS');
      sendV1Error(
        res,
        405,
        'method_not_allowed',
        'API công khai v1 chỉ hỗ trợ phương thức GET.',
      );
      return;
    }
    sendV1Error(res, 404, 'not_found', 'Không tìm thấy tài nguyên API.');
  });

  // =========================================================================
  // Dedicated error handler: structured envelope, NEVER leaks stack traces
  // =========================================================================
  router.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (error instanceof ApiV1Error) {
      sendV1Error(res, error.status, error.code, error.message, error.details);
      return;
    }
    console.error('Unhandled /api/v1 error:', error);
    sendV1Error(res, 500, 'internal_error', 'Đã xảy ra lỗi hệ thống. Vui lòng thử lại sau.');
  });

  return router;
}
