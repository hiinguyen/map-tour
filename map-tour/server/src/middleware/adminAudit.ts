import type { NextFunction, Request, Response } from 'express';
import { pool } from '../db.js';
import { recordAuditEvent, type AuditOutcome } from '../iam/audit.js';

const REVIEW_DECISIONS = new Set(['approve', 'return', 'reject']);
const RESOURCE_STATUS_ACTIONS = new Set(['submit', 'return', 'verify', 'archive', 'restore']);

function resolveRouteTemplate(req: Request): string {
  const routePath =
    req.route && typeof (req.route as { path?: unknown }).path === 'string'
      ? (req.route as { path: string }).path
      : null;
  if (routePath) {
    const base = req.baseUrl || '';
    const combined = `${base}${routePath}`.replace(/\/{2,}/g, '/');
    return combined || '/';
  }
  return (req.originalUrl || req.url || '/').split('?')[0];
}

function resolveSemanticAction(req: Request, routeTemplate: string): string {
  const method = req.method.toUpperCase();
  const body =
    typeof req.body === 'object' && req.body !== null
      ? (req.body as Record<string, unknown>)
      : {};

  if (method === 'POST' && routeTemplate === '/api/admin/surveys/:id/review') {
    const decision = typeof body.decision === 'string' ? body.decision.trim().toLowerCase() : '';
    return REVIEW_DECISIONS.has(decision) ? `contribution.${decision}` : 'contribution.review';
  }

  if (method === 'POST' && routeTemplate === '/api/admin/resources/:id/status') {
    const action = typeof body.action === 'string' ? body.action.trim().toLowerCase() : '';
    return RESOURCE_STATUS_ACTIONS.has(action) ? `resource.${action}` : 'resource.status';
  }

  if (method === 'POST' && routeTemplate === '/api/admin/resource-categories') {
    return 'category.create';
  }
  if (method === 'PATCH' && routeTemplate === '/api/admin/resource-categories/:code') {
    return 'category.update';
  }
  if (method === 'POST' && routeTemplate === '/api/admin/resource-categories/:code/deactivate') {
    return 'category.deactivate';
  }
  if (method === 'POST' && routeTemplate === '/api/admin/resource-categories/:code/reactivate') {
    return 'category.reactivate';
  }

  if (method === 'POST' && routeTemplate === '/api/admin/resource-imports/:id/commit') {
    return 'import.commit';
  }
  if (method === 'POST' && routeTemplate === '/api/admin/import/commit') {
    return 'import.commit';
  }
  if (method === 'POST' && routeTemplate === '/api/admin/import/kml/commit') {
    return 'import.commit';
  }

  if (method === 'GET' && routeTemplate === '/api/admin/resource-exports.xlsx') {
    return 'resource.export';
  }

  if (method === 'PATCH' && routeTemplate === '/api/v1/users/me') {
    return 'user.profile_updated';
  }

  const normalizedRoute = routeTemplate
    .replace(/^\/api\/v1\//, '')
    .replace(/^\/api\/admin\//, '')
    .replace(/\/:[A-Za-z0-9_]+/g, '')
    .replace(/[^A-Za-z0-9/_-]+/g, '_')
    .replace(/\//g, '.')
    .replace(/\.{2,}/g, '.')
    .replace(/^\.|\.$/g, '');

  return `admin.${method.toLowerCase()}.${normalizedRoute || 'request'}`;
}

function resolveTarget(req: Request, routeTemplate: string): {
  targetType: string | null;
  targetId: string | null;
  params: Record<string, string> | null;
} {
  const params: Record<string, string> = {};
  if (req.params && typeof req.params === 'object') {
    for (const [k, v] of Object.entries(req.params)) {
      if (typeof v === 'string' && v.length > 0) {
        params[k] = v;
      }
    }
  }

  const targetId =
    params.id ??
    params.code ??
    params.villageId ??
    params.surveyId ??
    params.mediaId ??
    params.key ??
    null;

  let targetType: string | null = null;
  if (routeTemplate.includes('/resource-categories')) targetType = 'category';
  else if (routeTemplate.includes('/resource-imports')) targetType = 'resource_import';
  else if (routeTemplate.includes('/resource-exports')) targetType = 'resource_export';
  else if (routeTemplate.includes('/resources')) targetType = 'resource';
  else if (routeTemplate.includes('/surveys')) targetType = 'contribution';
  else if (routeTemplate.includes('/heritage-buildings')) targetType = 'heritage_building';
  else if (routeTemplate.includes('/sites')) targetType = 'site';
  else if (routeTemplate.includes('/villages')) targetType = 'village';
  else if (routeTemplate.includes('/media')) targetType = 'media';
  else if (routeTemplate.includes('/users')) targetType = 'user';
  else if (routeTemplate.includes('/api-catalog') || routeTemplate.includes('/openapi')) {
    targetType = 'api_catalog';
  } else if (routeTemplate.includes('/import')) {
    targetType = 'import';
  }

  return {
    targetType,
    targetId,
    params: Object.keys(params).length > 0 ? params : null,
  };
}

function computeOutcome(statusCode: number): AuditOutcome {
  if (statusCode < 400) return 'success';
  if (statusCode === 401 || statusCode === 403) return 'denied';
  return 'failed';
}

const SELF_AUDITED_USER_SUCCESS_ROUTES = new Set([
  'POST /api/v1/users/me/password',
  'POST /api/v1/users/me/sessions/:id/revoke',
  'POST /api/v1/users/me/sessions/revoke-all',
]);

/**
 * Privileged-action audit middleware for `/api/admin/*` and `/api/v1/users/*`.
 * Records after `res.finish`:
 * - every non-GET/HEAD/OPTIONS request,
 * - GET 401/403 denials,
 * - GET `/api/admin/resource-exports.xlsx` exports.
 * Never logs secrets or credentials; failures are logged and never disrupt responses.
 */
export function privilegedActionAudit(req: Request, res: Response, next: NextFunction): void {
  res.on('finish', () => {
    const method = req.method.toUpperCase();
    if (method === 'OPTIONS' || method === 'HEAD') {
      return;
    }

    if (res.locals?.iamAuditRecorded === true) {
      return;
    }

    const statusCode = res.statusCode;
    const routeTemplate = resolveRouteTemplate(req);
    const isAuditedPrefix =
      routeTemplate.startsWith('/api/admin') ||
      routeTemplate.startsWith('/api/v1/users') ||
      routeTemplate.startsWith('/api/v1/roles') ||
      routeTemplate.startsWith('/api/v1/admin-profiles') ||
      routeTemplate.startsWith('/api/v1/tenants') ||
      routeTemplate.startsWith('/api/v1/audit-events') ||
      routeTemplate.startsWith('/api/v1/gov');
    if (!isAuditedPrefix) {
      return;
    }

    const isExport = method === 'GET' && routeTemplate === '/api/admin/resource-exports.xlsx';
    const isDeniedGet = method === 'GET' && (statusCode === 401 || statusCode === 403);
    const isMutation = method !== 'GET';

    if (!isMutation && !isDeniedGet && !isExport) {
      return;
    }

    // Avoid double-auditing user self-service endpoints that already wrote dedicated success audit events.
    if (statusCode < 400 && SELF_AUDITED_USER_SUCCESS_ROUTES.has(`${method} ${routeTemplate}`)) {
      return;
    }

    const principal = req.principal;
    const actorKind =
      principal?.kind === 'user'
        ? 'user'
        : principal?.kind === 'legacy_key'
          ? 'legacy_key'
          : 'anonymous';
    const actorUserId = principal?.kind === 'user' ? principal.userId : null;
    const actorLabel =
      principal?.kind === 'user'
        ? principal.emailNormalized
        : principal?.kind === 'legacy_key'
          ? 'legacy_key'
          : null;

    const action = resolveSemanticAction(req, routeTemplate);
    const { targetType, targetId, params } = resolveTarget(req, routeTemplate);

    void recordAuditEvent(pool, {
      actorUserId,
      actorKind,
      actorLabel,
      action,
      targetType,
      targetId,
      outcome: computeOutcome(statusCode),
      httpMethod: method,
      route: routeTemplate,
      statusCode,
      correlationId: req.correlationId ?? null,
      ip: req.ip || req.socket?.remoteAddress || null,
      detail: params ? { params } : null,
    });
  });

  next();
}
