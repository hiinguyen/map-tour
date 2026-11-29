import type { Pool, PoolClient, QueryResult } from 'pg';

export type Queryable = Pick<Pool, 'query'> | Pick<PoolClient, 'query'>;

export type AuditActorKind = 'user' | 'legacy_key' | 'anonymous' | 'system';
export type AuditOutcome = 'success' | 'denied' | 'failed';

export interface AuditEventInput {
  actorUserId?: string | null;
  actorKind: AuditActorKind;
  actorLabel?: string | null;
  action: string;
  targetType?: string | null;
  targetId?: string | null;
  outcome: AuditOutcome;
  httpMethod?: string | null;
  route?: string | null;
  statusCode?: number | null;
  correlationId?: string | null;
  ip?: string | null;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  detail?: Record<string, unknown> | null;
}

const SENSITIVE_KEY_PATTERN =
  /password|passphrase|secret|token|private_?key|authorization|cookie|hash/i;

function sanitizeJsonValue(value: unknown, depth = 0): unknown {
  if (depth > 8 || value === null || value === undefined) {
    return value ?? null;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeJsonValue(item, depth + 1));
  }
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY_PATTERN.test(key)) {
        continue;
      }
      out[key] = sanitizeJsonValue(val, depth + 1);
    }
    return out;
  }
  return value;
}

function sanitizeJsonObject(
  obj: Record<string, unknown> | null | undefined,
): Record<string, unknown> | null {
  if (!obj) return null;
  return sanitizeJsonValue(obj, 0) as Record<string, unknown>;
}

const INSERT_AUDIT_SQL = `
  INSERT INTO iam_audit_events (
    actor_user_id,
    actor_kind,
    actor_label,
    action,
    target_type,
    target_id,
    outcome,
    http_method,
    route,
    status_code,
    correlation_id,
    ip,
    before,
    after,
    detail
  )
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
`;

function buildParams(event: AuditEventInput): unknown[] {
  const safeBefore = sanitizeJsonObject(event.before);
  const safeAfter = sanitizeJsonObject(event.after);
  const safeDetail = sanitizeJsonObject(event.detail);

  return [
    event.actorUserId ?? null,
    event.actorKind,
    event.actorLabel ? event.actorLabel.slice(0, 255) : null,
    event.action.slice(0, 128),
    event.targetType ? event.targetType.slice(0, 128) : null,
    event.targetId ? event.targetId.slice(0, 128) : null,
    event.outcome,
    event.httpMethod ? event.httpMethod.slice(0, 16) : null,
    event.route ? event.route.slice(0, 255) : null,
    typeof event.statusCode === 'number' ? event.statusCode : null,
    event.correlationId ? event.correlationId.slice(0, 128) : null,
    event.ip ? event.ip.slice(0, 128) : null,
    safeBefore ? JSON.stringify(safeBefore) : null,
    safeAfter ? JSON.stringify(safeAfter) : null,
    safeDetail ? JSON.stringify(safeDetail) : null,
  ];
}

/**
 * Inserts an audit event inside a transaction, propagating any DB error so the caller's
 * transaction can roll back atomically (e.g. Owner bootstrap).
 */
export async function insertAuditEventStrict(
  db: Queryable,
  event: AuditEventInput,
): Promise<QueryResult> {
  return db.query(INSERT_AUDIT_SQL, buildParams(event));
}

/**
 * Records an immutable IAM audit event. Never throws into caller flow — failures are logged.
 */
export async function recordAuditEvent(
  db: Queryable,
  event: AuditEventInput,
): Promise<void> {
  try {
    await db.query(INSERT_AUDIT_SQL, buildParams(event));
  } catch (error) {
    console.error(
      'Failed to record IAM audit event:',
      event.action,
      error instanceof Error ? error.message : 'Unknown error',
    );
  }
}
