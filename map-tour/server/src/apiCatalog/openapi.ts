import {
  API_CATALOG_ENTRIES,
  API_CATALOG_SCOPE_STATEMENT,
  API_CATALOG_VERSION,
  type ApiCatalogEntry,
} from './registry.js';

export interface OpenApiDocument {
  openapi: '3.0.3';
  info: {
    title: string;
    version: string;
    description: string;
    'x-generated-at': string;
  };
  servers: Array<{ url: string; description: string }>;
  components: {
    securitySchemes: Record<string, unknown>;
    parameters: Record<string, unknown>;
    schemas: Record<string, unknown>;
  };
  paths: Record<string, Record<string, unknown>>;
  'x-planned': Array<{
    id: string;
    method: string;
    path: string;
    group: string;
    name: string;
    readiness: 'PLANNED' | 'BLOCKED';
    notes: string;
  }>;
}

/**
 * Converts an Express path pattern into a valid OpenAPI 3.0.3 path template.
 * Handles both standard `:id` segments and suffix-qualified `:group.xlsx` / `:code.xlsx`.
 */
export function expressPathToOpenApiPath(expressPath: string): {
  openApiPath: string;
  pathParams: string[];
} {
  const pathParams: string[] = [];
  const openApiPath = expressPath.replace(/:([A-Za-z_][A-Za-z0-9_]*)/g, (_match, name: string) => {
    pathParams.push(name);
    return `{${name}}`;
  });
  return { openApiPath, pathParams };
}

function toOperationId(entry: ApiCatalogEntry): string {
  const cleanId = entry.id.replace(/[^A-Za-z0-9]+/g, '_');
  return `${entry.method.toLowerCase()}_${cleanId}`;
}

function parseStatusCodes(raw: string): string[] {
  const matches = raw.match(/\b[1-5]\d{2}\b/g);
  return matches && matches.length > 0 ? Array.from(new Set(matches)) : ['200'];
}

function buildResponsesForEntry(entry: ApiCatalogEntry): Record<string, unknown> {
  const codes = parseStatusCodes(entry.statusCodes);
  const isV1 = entry.path === '/api/v1' || entry.path.startsWith('/api/v1/');
  const errorSchemaRef = isV1 ? '#/components/schemas/ApiV1ErrorEnvelope' : '#/components/schemas/StandardError';
  const contentType = entry.responseContentType ?? 'application/json';
  const successSchema =
    contentType === 'application/json'
      ? { $ref: `#/components/schemas/${entry.responseSchemaRef ?? 'GenericObject'}` }
      : { type: 'string', format: 'binary' };

  const responses: Record<string, unknown> = {};
  for (const code of codes) {
    if (code === '200' || code === '201') {
      responses[code] = {
        description: entry.returns,
        content: {
          [contentType]: {
            schema: successSchema,
          },
        },
      };
    } else if (code === '400') {
      responses[code] = {
        description: 'Tham số hoặc dữ liệu đầu vào không hợp lệ',
        content: { 'application/json': { schema: { $ref: errorSchemaRef } } },
      };
    } else if (code === '401') {
      responses[code] = {
        description: 'Thiếu hoặc sai thông tin xác thực',
        content: { 'application/json': { schema: { $ref: errorSchemaRef } } },
      };
    } else if (code === '404') {
      responses[code] = {
        description: 'Không tìm thấy dữ liệu yêu cầu',
        content: { 'application/json': { schema: { $ref: errorSchemaRef } } },
      };
    } else if (code === '409') {
      responses[code] = {
        description: 'Xung đột trạng thái hoặc phiên bản dữ liệu (revision)',
        content: { 'application/json': { schema: { $ref: errorSchemaRef } } },
      };
    } else if (code === '413') {
      responses[code] = {
        description: 'Tệp hoặc số lượng dòng vượt quá giới hạn cho phép',
        content: { 'application/json': { schema: { $ref: errorSchemaRef } } },
      };
    } else if (code === '429') {
      responses[code] = {
        description: 'Vượt quá giới hạn tần suất yêu cầu',
        content: { 'application/json': { schema: { $ref: errorSchemaRef } } },
      };
    } else {
      responses[code] = {
        description: 'Lỗi xử lý phía máy chủ',
        content: { 'application/json': { schema: { $ref: errorSchemaRef } } },
      };
    }
  }
  return responses;
}

export interface BuildOpenApiOptions {
  entries?: readonly ApiCatalogEntry[];
  generatedAt?: string;
}

export function buildOpenApiDocument(options?: BuildOpenApiOptions): OpenApiDocument {
  const entries = options?.entries ?? API_CATALOG_ENTRIES;
  const generatedAt = options?.generatedAt ?? new Date().toISOString();

  const paths: Record<string, Record<string, unknown>> = {};
  const planned: OpenApiDocument['x-planned'] = [];

  for (const entry of entries) {
    if (entry.readiness === 'PLANNED' || entry.readiness === 'BLOCKED') {
      planned.push({
        id: entry.id,
        method: entry.method,
        path: entry.path,
        group: entry.group,
        name: entry.name,
        readiness: entry.readiness,
        notes: entry.notes,
      });
      continue;
    }

    const { openApiPath, pathParams } = expressPathToOpenApiPath(entry.path);
    if (!paths[openApiPath]) {
      paths[openApiPath] = {};
    }

    const parameters: Array<Record<string, unknown>> = pathParams.map((paramName) => ({
      name: paramName,
      in: 'path',
      required: true,
      schema: { type: 'string' },
      description: `Tham số đường dẫn ${paramName}`,
    }));

    const hasPagination =
      entry.method === 'GET' &&
      (entry.paging.includes('pageSize') || entry.params.includes('pageSize'));
    if (hasPagination) {
      parameters.push({ $ref: '#/components/parameters/PageParam' });
      parameters.push({ $ref: '#/components/parameters/PageSizeParam' });
    }
    if (entry.method === 'GET' && entry.params.includes('updatedSince')) {
      parameters.push({ $ref: '#/components/parameters/UpdatedSinceParam' });
    }
    if (entry.method === 'GET' && /\bq\b/.test(entry.params)) {
      parameters.push({ $ref: '#/components/parameters/SearchQueryParam' });
    }

    const security =
      entry.authKind === 'bearer'
        ? [{ BearerAuth: [] }]
        : entry.authKind === 'admin_key'
          ? [{ BearerAuth: [] }, { AdminKey: [] }]
          : entry.authKind === 'survey_token'
            ? [{ SurveyToken: [] }]
            : [];

    const operation: Record<string, unknown> = {
      operationId: toOperationId(entry),
      tags: [entry.group],
      summary: entry.name,
      description: `${entry.purpose}${entry.notes ? `\n\nGhi chú: ${entry.notes}` : ''}`,
      'x-api-id': entry.id,
      'x-readiness': entry.readiness,
      security,
      ...(parameters.length > 0 ? { parameters } : {}),
      responses: buildResponsesForEntry(entry),
    };

    if (entry.method === 'POST' || entry.method === 'PUT' || entry.method === 'PATCH') {
      const reqContentType = entry.requestContentType ?? 'application/json';
      operation.requestBody = {
        required: false,
        content: {
          [reqContentType]: {
            schema:
              reqContentType === 'multipart/form-data'
                ? {
                    type: 'object',
                    properties: {
                      file: { type: 'string', format: 'binary' },
                    },
                  }
                : { $ref: '#/components/schemas/GenericObject' },
          },
        },
      };
    }

    paths[openApiPath][entry.method.toLowerCase()] = operation;
  }

  return {
    openapi: '3.0.3',
    info: {
      title: 'Map Tour — Danh mục API Tài nguyên Du lịch & Dữ liệu Làng',
      version: API_CATALOG_VERSION,
      description: `${API_CATALOG_SCOPE_STATEMENT}\n\nTài liệu sinh tự động từ sổ đăng ký API nguồn sự thật duy nhất. Các API đang tạm chặn hoặc dự kiến được liệt kê ở mục x-planned.`,
      'x-generated-at': generatedAt,
    },
    servers: [
      {
        url: 'http://localhost:8787',
        description: 'Máy chủ phát triển cục bộ',
      },
    ],
    components: {
      securitySchemes: {
        BearerAuth: {
          type: 'http',
          scheme: 'bearer',
          bearerFormat: 'JWT',
          description: 'Access token JWT (EdDSA / Ed25519) cấp bởi /api/v1/auth/login hoặc /api/v1/auth/refresh.',
        },
        AdminKey: {
          type: 'apiKey',
          in: 'header',
          name: 'x-admin-key',
          description: 'Khoá quản trị dùng chung (chế độ chuyển tiếp, chỉ cho /api/admin/* khi AUTH_LEGACY_ADMIN_KEY=enabled).',
        },
        SurveyToken: {
          type: 'apiKey',
          in: 'header',
          name: 'x-survey-token',
          description: 'Mã phiên chỉnh sửa hồ sơ đóng góp khảo sát gửi qua header x-survey-token.',
        },
      },
      parameters: {
        PageParam: {
          name: 'page',
          in: 'query',
          required: false,
          description: 'Số trang (>= 1, mặc định 1)',
          schema: { type: 'integer', minimum: 1, default: 1 },
        },
        PageSizeParam: {
          name: 'pageSize',
          in: 'query',
          required: false,
          description: 'Số bản ghi mỗi trang (1..100, mặc định 20)',
          schema: { type: 'integer', minimum: 1, maximum: 100, default: 20 },
        },
        UpdatedSinceParam: {
          name: 'updatedSince',
          in: 'query',
          required: false,
          description: 'Mốc thời gian ISO 8601 để đồng bộ tăng dần (ví dụ 2026-01-01T00:00:00Z)',
          schema: { type: 'string', format: 'date-time' },
        },
        SearchQueryParam: {
          name: 'q',
          in: 'query',
          required: false,
          description: 'Từ khoá tìm kiếm không phân biệt dấu tiếng Việt',
          schema: { type: 'string' },
        },
      },
      schemas: {
        ApiV1ErrorEnvelope: {
          type: 'object',
          required: ['error'],
          properties: {
            error: {
              type: 'object',
              required: ['code', 'message'],
              properties: {
                code: { type: 'string', example: 'invalid_parameter' },
                message: { type: 'string', example: 'Tham số pageSize phải từ 1 đến 100.' },
                details: { type: 'object', additionalProperties: true },
              },
            },
          },
        },
        StandardError: {
          type: 'object',
          required: ['error'],
          properties: {
            code: { type: 'string' },
            error: { type: 'string' },
            errors: { type: 'array', items: { type: 'object', additionalProperties: true } },
          },
        },
        HealthResponse: {
          type: 'object',
          required: ['status'],
          properties: {
            status: { type: 'string', example: 'ok' },
            dataset: { type: 'string', enum: ['ephemeral', 'persistent'] },
          },
        },
        ApiV1Meta: {
          type: 'object',
          required: ['version', 'name', 'endpoints', 'pagination', 'rateLimit'],
          properties: {
            version: { type: 'string', example: 'v1' },
            name: { type: 'string' },
            description: { type: 'string' },
            endpoints: {
              type: 'array',
              items: {
                type: 'object',
                properties: {
                  path: { type: 'string' },
                  description: { type: 'string' },
                },
              },
            },
            pagination: {
              type: 'object',
              properties: {
                defaultPageSize: { type: 'integer' },
                maxPageSize: { type: 'integer' },
              },
            },
            rateLimit: {
              type: 'object',
              properties: {
                maxRequests: { type: 'integer' },
                windowSeconds: { type: 'integer' },
              },
            },
            documentation: {
              type: 'object',
              properties: {
                openapi: { type: 'string' },
                catalog: { type: 'string' },
              },
            },
          },
        },
        VillageSummary: {
          type: 'object',
          required: ['id', 'slug', 'name', 'mainOccupations'],
          properties: {
            id: { type: 'string', format: 'uuid' },
            slug: { type: 'string' },
            name: { type: 'string' },
            adminLocation: { type: 'string', nullable: true },
            mainOccupations: { type: 'array', items: { type: 'string' } },
            foundedPeriod: { type: 'string', nullable: true },
            coverUrl: { type: 'string', nullable: true },
          },
        },
        VillageSummaryList: {
          type: 'array',
          items: { $ref: '#/components/schemas/VillageSummary' },
        },
        VillageSummaryV1: {
          allOf: [
            { $ref: '#/components/schemas/VillageSummary' },
            {
              type: 'object',
              required: ['updatedAt'],
              properties: {
                updatedAt: { type: 'string', format: 'date-time' },
              },
            },
          ],
        },
        PaginatedVillagesV1: {
          type: 'object',
          required: ['items', 'total', 'page', 'pageSize'],
          properties: {
            items: { type: 'array', items: { $ref: '#/components/schemas/VillageSummaryV1' } },
            total: { type: 'integer' },
            page: { type: 'integer' },
            pageSize: { type: 'integer' },
          },
        },
        TourSite: {
          type: 'object',
          required: ['id', 'kind', 'name', 'category', 'description', 'village', 'position'],
          properties: {
            id: { type: 'string', format: 'uuid' },
            kind: { type: 'string', enum: ['point', 'area'] },
            name: { type: 'string' },
            category: { type: 'string' },
            description: { type: 'string' },
            village: { type: 'string' },
            position: {
              type: 'array',
              items: { type: 'number' },
              minItems: 2,
              maxItems: 2,
            },
            boundary: {
              type: 'array',
              items: { type: 'array', items: { type: 'number' } },
            },
            areaM2: { type: 'number' },
            spanM: { type: 'number' },
            estimatedRadiusM: { type: 'number' },
            landAreaM2: { type: 'number' },
            panorama: {
              type: 'object',
              properties: { url: { type: 'string' }, attribution: { type: 'string' } },
            },
            cover: {
              type: 'object',
              properties: { url: { type: 'string' }, attribution: { type: 'string' } },
            },
          },
        },
        TourSiteList: {
          type: 'array',
          items: { $ref: '#/components/schemas/TourSite' },
        },
        TourSiteV1: {
          allOf: [
            { $ref: '#/components/schemas/TourSite' },
            {
              type: 'object',
              required: ['villageSlug', 'updatedAt'],
              properties: {
                villageSlug: { type: 'string' },
                updatedAt: { type: 'string', format: 'date-time' },
              },
            },
          ],
        },
        PaginatedSitesV1: {
          type: 'object',
          required: ['items', 'total', 'page', 'pageSize'],
          properties: {
            items: { type: 'array', items: { $ref: '#/components/schemas/TourSiteV1' } },
            total: { type: 'integer' },
            page: { type: 'integer' },
            pageSize: { type: 'integer' },
          },
        },
        PublicCategory: {
          type: 'object',
          required: ['code', 'name', 'level', 'isLeaf', 'isActive', 'path'],
          properties: {
            code: { type: 'string' },
            name: { type: 'string' },
            parentCode: { type: 'string', nullable: true },
            level: { type: 'integer' },
            examples: { type: 'string', nullable: true },
            isLeaf: { type: 'boolean' },
            isActive: { type: 'boolean' },
            path: { type: 'array', items: { type: 'string' } },
          },
        },
        PaginatedCategoriesV1: {
          type: 'object',
          required: ['items', 'total', 'page', 'pageSize'],
          properties: {
            items: { type: 'array', items: { $ref: '#/components/schemas/PublicCategory' } },
            total: { type: 'integer' },
            page: { type: 'integer' },
            pageSize: { type: 'integer' },
          },
        },
        PublicCategoryTreeNode: {
          type: 'object',
          required: ['code', 'name', 'level', 'isLeaf', 'isActive', 'children'],
          properties: {
            code: { type: 'string' },
            name: { type: 'string' },
            parentCode: { type: 'string', nullable: true },
            level: { type: 'integer' },
            examples: { type: 'string', nullable: true },
            isLeaf: { type: 'boolean' },
            isActive: { type: 'boolean' },
            children: {
              type: 'array',
              items: { $ref: '#/components/schemas/PublicCategoryTreeNode' },
            },
          },
        },
        CategoryTreeV1: {
          type: 'object',
          required: ['items', 'total'],
          properties: {
            items: {
              type: 'array',
              items: { $ref: '#/components/schemas/PublicCategoryTreeNode' },
            },
            total: { type: 'integer' },
          },
        },
        GenericObject: {
          type: 'object',
          additionalProperties: true,
        },
        GenericArray: {
          type: 'array',
          items: { type: 'object', additionalProperties: true },
        },
      },
    },
    paths,
    'x-planned': planned,
  };
}
