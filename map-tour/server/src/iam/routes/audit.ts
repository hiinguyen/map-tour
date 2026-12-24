import cors from 'cors';
import express, { Router, type Request } from 'express';
import { pool } from '../../db.js';
import { authenticateBearer } from '../../middleware/authenticate.js';
import { isUuid } from '../../survey/surveyStorage.js';
import { requirePermission } from '../authorize.js';
import { IamError, iamErrorHandler, iamNotFoundHandler } from '../errors.js';
import { defaultKeyProvider, type KeyProvider } from '../keys.js';
import { defaultMfaKeyProvider, type MfaKeyProvider } from '../mfaCrypto.js';
import type { Principal } from '../principal.js';
import { getAllowedOrigins } from './cookies.js';

export interface AuditRouterOptions {
  keyProvider?: KeyProvider;
  mfaKeyProvider?: MfaKeyProvider;
  corsOrigin?: string;
}

const VALID_OUTCOMES = new Set(['success', 'denied', 'failed']);

function getUserPrincipal(req: Request): Principal {
  if (!req.principal || req.principal.kind !== 'user') {
    throw new IamError(401, 'invalid_token', 'Yêu cầu xác thực người dùng.');
  }
  return req.principal;
}

function queryString(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() : undefined;
}

function parseIsoTimestamp(raw: string, name: string): string {
  const parsed = new Date(raw);
  if (Number.isNaN(parsed.getTime())) {
    throw new IamError(400, 'invalid_parameter', `Tham số ${name} phải là thời gian ISO 8601 hợp lệ.`);
  }
  return parsed.toISOString();
}

export function createAuditRouter(options?: AuditRouterOptions): Router {
  const router = Router();
  const keyProvider = options?.keyProvider ?? defaultKeyProvider;
  const mfaKeyProvider = options?.mfaKeyProvider ?? defaultMfaKeyProvider;
  const allowedOrigins = getAllowedOrigins(options?.corsOrigin);

  router.use(
    cors({
      origin: allowedOrigins.length === 1 ? allowedOrigins[0] : allowedOrigins,
      credentials: true,
    }),
  );
  router.use(express.json({ limit: '32kb' }));
  router.use(authenticateBearer({ required: true, keyProvider, mfaKeyProvider }));

  // GET /api/v1/audit-events (read-only; no write endpoints)
  router.get('/', requirePermission('audit.V'), async (req, res, next) => {
    try {
      const principal = getUserPrincipal(req);
      const canSeeIp = principal.adminGrants.some(
        (g) => g.code === 'OWNER' || g.code === 'SYSTEM_ADMIN',
      );

      const rawPage = queryString(req.query.page);
      const rawPageSize = queryString(req.query.pageSize);
      const page = rawPage ? Number.parseInt(rawPage, 10) : 1;
      const pageSize = rawPageSize ? Number.parseInt(rawPageSize, 10) : 20;
      if (!Number.isInteger(page) || page < 1) {
        throw new IamError(400, 'invalid_parameter', 'Tham số page phải là số nguyên >= 1.');
      }
      if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
        throw new IamError(
          400,
          'invalid_parameter',
          'Tham số pageSize phải là số nguyên từ 1 đến 100.',
        );
      }

      const clauses: string[] = [];
      const params: unknown[] = [];

      const actorUserId = queryString(req.query.actorUserId);
      if (actorUserId) {
        if (!isUuid(actorUserId)) {
          throw new IamError(400, 'invalid_parameter', 'Tham số actorUserId phải là UUID hợp lệ.');
        }
        params.push(actorUserId);
        clauses.push(`actor_user_id = $${params.length}`);
      }

      const action = queryString(req.query.action);
      if (action) {
        params.push(action);
        clauses.push(`action = $${params.length}`);
      }

      const targetType = queryString(req.query.targetType);
      if (targetType) {
        params.push(targetType);
        clauses.push(`target_type = $${params.length}`);
      }

      const targetId = queryString(req.query.targetId);
      if (targetId) {
        params.push(targetId);
        clauses.push(`target_id = $${params.length}`);
      }

      const outcome = queryString(req.query.outcome);
      if (outcome) {
        if (!VALID_OUTCOMES.has(outcome)) {
          throw new IamError(400, 'invalid_parameter', 'Tham số outcome không hợp lệ.');
        }
        params.push(outcome);
        clauses.push(`outcome = $${params.length}`);
      }

      const from = queryString(req.query.from);
      if (from) {
        params.push(parseIsoTimestamp(from, 'from'));
        clauses.push(`occurred_at >= $${params.length}::timestamptz`);
      }

      const to = queryString(req.query.to);
      if (to) {
        params.push(parseIsoTimestamp(to, 'to'));
        clauses.push(`occurred_at <= $${params.length}::timestamptz`);
      }

      const whereSql = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
      const countRes = await pool.query<{ total: number }>(
        `SELECT COUNT(*)::int AS total FROM iam_audit_events ${whereSql}`,
        params,
      );
      const total = countRes.rows[0]?.total ?? 0;

      const offset = (page - 1) * pageSize;
      const rowsRes = await pool.query<{
        id: string;
        occurred_at: Date;
        actor_user_id: string | null;
        actor_kind: string;
        actor_label: string | null;
        action: string;
        target_type: string | null;
        target_id: string | null;
        outcome: string;
        http_method: string | null;
        route: string | null;
        status_code: number | null;
        correlation_id: string | null;
        ip: string | null;
        before: Record<string, unknown> | null;
        after: Record<string, unknown> | null;
        detail: Record<string, unknown> | null;
      }>(
        `SELECT id, occurred_at, actor_user_id, actor_kind, actor_label, action,
                target_type, target_id, outcome, http_method, route, status_code,
                correlation_id, ip, before, after, detail
           FROM iam_audit_events
           ${whereSql}
          ORDER BY occurred_at DESC, id DESC
          LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
        [...params, pageSize, offset],
      );

      res.json({
        items: rowsRes.rows.map((row) => ({
          id: String(row.id),
          occurredAt: new Date(row.occurred_at).toISOString(),
          actorUserId: row.actor_user_id,
          actorKind: row.actor_kind,
          actorLabel: row.actor_label,
          action: row.action,
          targetType: row.target_type,
          targetId: row.target_id,
          outcome: row.outcome,
          httpMethod: row.http_method,
          route: row.route,
          statusCode: row.status_code,
          correlationId: row.correlation_id,
          ...(canSeeIp ? { ip: row.ip } : {}),
          before: row.before,
          after: row.after,
          detail: row.detail,
        })),
        total,
        page,
        pageSize,
      });
    } catch (error) {
      next(error);
    }
  });

  router.use(iamNotFoundHandler);
  router.use(iamErrorHandler);

  return router;
}
