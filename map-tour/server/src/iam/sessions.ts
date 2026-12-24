import crypto from 'node:crypto';
import type { Pool } from 'pg';
import {
  env,
  getAuthAdminAbsoluteSeconds,
  getAuthAdminIdleSeconds,
} from '../env.js';
import { recordAuditEvent, type Queryable } from './audit.js';
import { IamError } from './errors.js';
import { generateOpaqueToken, hashOpaqueToken } from './tokens.js';

export interface CreateSessionInput {
  userId: string;
  ip?: string | null;
  userAgent?: string | null;
  familyId?: string;
  idleSeconds?: number;
  absoluteSeconds?: number;
  idleExpiresAt?: Date;
  absoluteExpiresAt?: Date;
  privileged?: boolean;
  mfaVerifiedAt?: Date | 'now' | null;
  lastActivityAt?: Date;
}

export interface CreatedSession {
  sessionId: string;
  familyId: string;
  refreshToken: string;
  idleExpiresAt: Date;
  absoluteExpiresAt: Date;
  privileged: boolean;
}

export interface RotateSessionResult {
  status: 'rotated' | 'reuse_detected';
  userId: string;
  familyId: string;
  sessionId?: string;
  refreshToken?: string;
  idleExpiresAt?: Date;
  absoluteExpiresAt?: Date;
  privileged?: boolean;
}

export interface UserSessionDto {
  id: string;
  createdAt: string;
  lastUsedAt: string;
  lastActivityAt: string;
  idleExpiresAt: string;
  absoluteExpiresAt: string;
  privileged: boolean;
  mfaVerifiedAt: string | null;
  ip: string | null;
  userAgent: string | null;
  current: boolean;
}

export type SessionCheckResult =
  | {
      ok: true;
      session: {
        id: string;
        privileged: boolean;
        mfaVerifiedAt: Date | null;
      };
    }
  | {
      ok: false;
      reason: 'revoked' | 'expired';
      timeoutReason?: 'idle_timeout' | 'absolute_timeout';
    };

export async function createSession(
  db: Queryable,
  input: CreateSessionInput,
): Promise<CreatedSession> {
  const now = Date.now();
  const privileged = input.privileged === true;
  const idleSeconds =
    input.idleSeconds ?? (privileged ? getAuthAdminIdleSeconds() : env.authRefreshIdleSeconds);
  const absoluteSeconds =
    input.absoluteSeconds ??
    (privileged ? getAuthAdminAbsoluteSeconds() : env.authRefreshAbsoluteSeconds);

  const absoluteExpiresAt =
    input.absoluteExpiresAt ?? new Date(now + absoluteSeconds * 1000);
  const candidateIdle = input.idleExpiresAt ?? new Date(now + idleSeconds * 1000);
  const idleExpiresAt =
    candidateIdle.getTime() < absoluteExpiresAt.getTime()
      ? candidateIdle
      : absoluteExpiresAt;

  const familyId = input.familyId ?? crypto.randomUUID();
  const refreshToken = generateOpaqueToken();
  const refreshTokenHash = hashOpaqueToken(refreshToken);

  const useDbNowForMfa = input.mfaVerifiedAt === 'now';
  const explicitMfaVerifiedAt =
    input.mfaVerifiedAt instanceof Date ? input.mfaVerifiedAt.toISOString() : null;
  const explicitLastActivityAt = input.lastActivityAt ? input.lastActivityAt.toISOString() : null;

  const res = await db.query<{ id: string }>(
    `INSERT INTO auth_sessions (
       user_id,
       refresh_token_hash,
       family_id,
       status,
       idle_expires_at,
       absolute_expires_at,
       ip,
       user_agent,
       privileged,
       mfa_verified_at,
       last_activity_at
     )
     VALUES (
       $1, $2, $3, 'active', $4, $5, $6, $7, $8,
       CASE WHEN $9::boolean THEN now() ELSE $10::timestamptz END,
       COALESCE($11::timestamptz, now())
     )
     RETURNING id`,
    [
      input.userId,
      refreshTokenHash,
      familyId,
      idleExpiresAt.toISOString(),
      absoluteExpiresAt.toISOString(),
      input.ip ? input.ip.slice(0, 128) : null,
      input.userAgent ? input.userAgent.slice(0, 512) : null,
      privileged,
      useDbNowForMfa,
      explicitMfaVerifiedAt,
      explicitLastActivityAt,
    ],
  );

  return {
    sessionId: res.rows[0].id,
    familyId,
    refreshToken,
    idleExpiresAt,
    absoluteExpiresAt,
    privileged,
  };
}

interface SessionLockRow {
  id: string;
  user_id: string;
  family_id: string;
  status: 'active' | 'revoked' | 'rotated';
  privileged: boolean;
  mfa_verified_at: Date | null;
  created_at: Date;
  last_activity_at: Date;
  idle_expires_at: Date;
  absolute_expires_at: Date;
  user_status: 'active' | 'locked' | 'deactivated';
  db_now: Date;
}

function evaluateTimeout(
  row: {
    privileged: boolean;
    created_at: Date;
    last_activity_at: Date;
    idle_expires_at: Date;
    absolute_expires_at: Date;
    db_now: Date;
  },
  adminIdleSec: number,
  adminAbsSec: number,
): 'absolute_timeout' | 'idle_timeout' | null {
  const nowMs = new Date(row.db_now).getTime();
  const absMs = new Date(row.absolute_expires_at).getTime();
  const idleMs = new Date(row.idle_expires_at).getTime();

  if (absMs <= nowMs) {
    return 'absolute_timeout';
  }
  if (row.privileged) {
    const createdMs = new Date(row.created_at).getTime();
    if (createdMs + adminAbsSec * 1000 <= nowMs) {
      return 'absolute_timeout';
    }
    const lastActMs = new Date(row.last_activity_at).getTime();
    if (lastActMs + adminIdleSec * 1000 <= nowMs || idleMs <= nowMs) {
      return 'idle_timeout';
    }
    return null;
  }

  if (idleMs <= nowMs) {
    return 'idle_timeout';
  }
  return null;
}

/**
 * Atomically validates and rotates a refresh token.
 * - For privileged sessions, enforces server-side idle (1800s from `last_activity_at`) and
 *   absolute (28800s from creation) timeouts and NEVER extends `last_activity_at` or `idle_expires_at`
 *   on refresh (background refresh timers cannot keep an idle admin alive).
 * - If an already-rotated token is presented again, revokes the ENTIRE token family and returns
 *   `{ status: 'reuse_detected', userId, familyId }` so the caller can record `auth.refresh_reuse`.
 */
export async function rotateSession(
  pool: Pool,
  input: {
    refreshToken: string;
    ip?: string | null;
    userAgent?: string | null;
    idleSeconds?: number;
    correlationId?: string | null;
  },
): Promise<RotateSessionResult> {
  if (typeof input.refreshToken !== 'string' || input.refreshToken.trim().length === 0) {
    throw new IamError(401, 'invalid_token', 'Refresh token không hợp lệ.');
  }

  const tokenHash = hashOpaqueToken(input.refreshToken);
  const adminIdleSec = getAuthAdminIdleSeconds();
  const adminAbsSec = getAuthAdminAbsoluteSeconds();
  const client = await pool.connect();

  let expiredAudit: {
    userId: string;
    sessionId: string;
    timeoutReason: 'idle_timeout' | 'absolute_timeout';
    privileged: boolean;
  } | null = null;

  try {
    await client.query('BEGIN');

    const res = await client.query<SessionLockRow>(
      `SELECT s.id,
              s.user_id,
              s.family_id,
              s.status,
              s.privileged,
              s.mfa_verified_at,
              s.created_at,
              s.last_activity_at,
              s.idle_expires_at,
              s.absolute_expires_at,
              u.status AS user_status,
              now() AS db_now
         FROM auth_sessions s
         JOIN users u ON u.id = s.user_id
        WHERE s.refresh_token_hash = $1
        FOR UPDATE OF s`,
      [tokenHash],
    );

    if (res.rowCount === 0) {
      await client.query('ROLLBACK');
      throw new IamError(401, 'invalid_token', 'Phiên đăng nhập không hợp lệ.');
    }

    const row = res.rows[0];

    // Refresh token reuse detection: a previously rotated token was replayed!
    if (row.status === 'rotated') {
      await client.query(
        `UPDATE auth_sessions
            SET status = 'revoked',
                revoked_at = COALESCE(revoked_at, now()),
                revoked_reason = 'refresh_token_reuse'
          WHERE family_id = $1
            AND status <> 'revoked'`,
        [row.family_id],
      );
      await client.query('COMMIT');
      return {
        status: 'reuse_detected',
        userId: row.user_id,
        familyId: row.family_id,
      };
    }

    if (row.status === 'revoked') {
      await client.query('ROLLBACK');
      throw new IamError(401, 'session_revoked', 'Phiên đăng nhập đã bị thu hồi.');
    }

    const timeoutReason = evaluateTimeout(row, adminIdleSec, adminAbsSec);
    if (timeoutReason) {
      await client.query(
        `UPDATE auth_sessions
            SET status = 'revoked',
                revoked_at = now(),
                revoked_reason = $2
          WHERE id = $1`,
        [row.id, timeoutReason],
      );
      await client.query('COMMIT');
      expiredAudit = {
        userId: row.user_id,
        sessionId: row.id,
        timeoutReason,
        privileged: row.privileged,
      };
    } else if (row.user_status !== 'active') {
      await client.query(
        `UPDATE auth_sessions
            SET status = 'revoked',
                revoked_at = now(),
                revoked_reason = 'user_inactive'
          WHERE id = $1`,
        [row.id],
      );
      await client.query('COMMIT');
      throw new IamError(401, 'session_revoked', 'Tài khoản không còn hoạt động.');
    } else {
      // Mark current session as rotated and create replacement in the same family
      await client.query(
        `UPDATE auth_sessions
            SET status = 'rotated',
                last_used_at = now()
          WHERE id = $1`,
        [row.id],
      );

      // For privileged sessions: DO NOT extend last_activity_at or idle_expires_at on /auth/refresh!
      const next = await createSession(client, {
        userId: row.user_id,
        familyId: row.family_id,
        ip: input.ip,
        userAgent: input.userAgent,
        privileged: row.privileged,
        mfaVerifiedAt: row.mfa_verified_at ? new Date(row.mfa_verified_at) : null,
        absoluteExpiresAt: new Date(row.absolute_expires_at),
        ...(row.privileged
          ? {
              lastActivityAt: new Date(row.last_activity_at),
              idleExpiresAt: new Date(row.idle_expires_at),
            }
          : {
              idleSeconds: input.idleSeconds ?? env.authRefreshIdleSeconds,
            }),
      });

      await client.query('COMMIT');
      return {
        status: 'rotated',
        userId: row.user_id,
        familyId: row.family_id,
        sessionId: next.sessionId,
        refreshToken: next.refreshToken,
        idleExpiresAt: next.idleExpiresAt,
        absoluteExpiresAt: next.absoluteExpiresAt,
        privileged: next.privileged,
      };
    }
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }

  if (expiredAudit) {
    await recordAuditEvent(pool, {
      actorUserId: expiredAudit.userId,
      actorKind: 'user',
      actorLabel: expiredAudit.userId,
      action: 'auth.session_expired',
      targetType: 'session',
      targetId: expiredAudit.sessionId,
      outcome: 'denied',
      httpMethod: 'POST',
      route: '/api/v1/auth/refresh',
      statusCode: 401,
      correlationId: input.correlationId ?? null,
      ip: input.ip ?? null,
      detail: {
        reason: expiredAudit.timeoutReason,
        privileged: expiredAudit.privileged,
      },
    });
    throw new IamError(
      401,
      'session_expired',
      'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.',
    );
  }

  throw new IamError(401, 'session_expired', 'Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.');
}

/**
 * Checks whether a session is active, enforces privileged idle/absolute timeouts on EVERY
 * authenticated request, marks expired sessions revoked + records an audit event, and updates
 * `last_activity_at` (throttled to <= 1 write/minute).
 */
export async function checkSessionActive(
  db: Queryable,
  sessionId: string,
  userId: string,
  options?: {
    touchActivity?: boolean;
    ip?: string | null;
    correlationId?: string | null;
    httpMethod?: string | null;
    route?: string | null;
  },
): Promise<SessionCheckResult> {
  const res = await db.query<{
    id: string;
    status: string;
    privileged: boolean;
    mfa_verified_at: Date | null;
    created_at: Date;
    last_activity_at: Date;
    idle_expires_at: Date;
    absolute_expires_at: Date;
    db_now: Date;
  }>(
    `SELECT id,
            status,
            privileged,
            mfa_verified_at,
            created_at,
            last_activity_at,
            idle_expires_at,
            absolute_expires_at,
            now() AS db_now
       FROM auth_sessions
      WHERE id = $1
        AND user_id = $2`,
    [sessionId, userId],
  );

  if (res.rowCount === 0) {
    return { ok: false, reason: 'revoked' };
  }

  const row = res.rows[0];
  if (row.status !== 'active') {
    return { ok: false, reason: 'revoked' };
  }

  const adminIdleSec = getAuthAdminIdleSeconds();
  const adminAbsSec = getAuthAdminAbsoluteSeconds();
  const timeoutReason = evaluateTimeout(row, adminIdleSec, adminAbsSec);

  if (timeoutReason) {
    const revRes = await db.query(
      `UPDATE auth_sessions
          SET status = 'revoked',
              revoked_at = now(),
              revoked_reason = $2
        WHERE id = $1
          AND status = 'active'`,
      [row.id, timeoutReason],
    );
    if ((revRes.rowCount ?? 0) > 0) {
      await recordAuditEvent(db, {
        actorUserId: userId,
        actorKind: 'user',
        actorLabel: userId,
        action: 'auth.session_expired',
        targetType: 'session',
        targetId: row.id,
        outcome: 'denied',
        httpMethod: options?.httpMethod ?? null,
        route: options?.route ?? null,
        statusCode: 401,
        correlationId: options?.correlationId ?? null,
        ip: options?.ip ?? null,
        detail: {
          reason: timeoutReason,
          privileged: row.privileged,
        },
      });
    }
    return { ok: false, reason: 'expired', timeoutReason };
  }

  // Throttle last_activity_at DB writes to <= 1/minute
  if (options?.touchActivity !== false) {
    const nowMs = new Date(row.db_now).getTime();
    const lastActMs = new Date(row.last_activity_at).getTime();
    if (nowMs - lastActMs >= 60_000) {
      if (row.privileged) {
        await db.query(
          `UPDATE auth_sessions
              SET last_activity_at = now(),
                  last_used_at = now(),
                  idle_expires_at = LEAST(absolute_expires_at, now() + make_interval(secs => $2))
            WHERE id = $1
              AND status = 'active'
              AND last_activity_at <= now() - interval '60 seconds'`,
          [row.id, adminIdleSec],
        );
      } else {
        await db.query(
          `UPDATE auth_sessions
              SET last_activity_at = now(),
                  last_used_at = now()
            WHERE id = $1
              AND status = 'active'
              AND last_activity_at <= now() - interval '60 seconds'`,
          [row.id],
        );
      }
    }
  }

  return {
    ok: true,
    session: {
      id: row.id,
      privileged: row.privileged,
      mfaVerifiedAt: row.mfa_verified_at ? new Date(row.mfa_verified_at) : null,
    },
  };
}

export async function isSessionActive(
  db: Queryable,
  sessionId: string,
  userId: string,
): Promise<boolean> {
  const result = await checkSessionActive(db, sessionId, userId, { touchActivity: false });
  return result.ok;
}

export async function listUserSessions(
  db: Queryable,
  userId: string,
  currentSessionId?: string,
): Promise<UserSessionDto[]> {
  const res = await db.query<{
    id: string;
    created_at: Date;
    last_used_at: Date;
    last_activity_at: Date;
    idle_expires_at: Date;
    absolute_expires_at: Date;
    privileged: boolean;
    mfa_verified_at: Date | null;
    ip: string | null;
    user_agent: string | null;
  }>(
    `SELECT id,
            created_at,
            last_used_at,
            last_activity_at,
            idle_expires_at,
            absolute_expires_at,
            privileged,
            mfa_verified_at,
            ip,
            user_agent
       FROM auth_sessions
      WHERE user_id = $1
        AND status = 'active'
        AND idle_expires_at > now()
        AND absolute_expires_at > now()
      ORDER BY last_used_at DESC, created_at DESC`,
    [userId],
  );

  return res.rows.map((row) => ({
    id: row.id,
    createdAt: new Date(row.created_at).toISOString(),
    lastUsedAt: new Date(row.last_used_at).toISOString(),
    lastActivityAt: new Date(row.last_activity_at).toISOString(),
    idleExpiresAt: new Date(row.idle_expires_at).toISOString(),
    absoluteExpiresAt: new Date(row.absolute_expires_at).toISOString(),
    privileged: row.privileged,
    mfaVerifiedAt: row.mfa_verified_at ? new Date(row.mfa_verified_at).toISOString() : null,
    ip: row.ip,
    userAgent: row.user_agent,
    current: Boolean(currentSessionId && row.id === currentSessionId),
  }));
}

export async function revokeSessionById(
  db: Queryable,
  input: {
    userId: string;
    sessionId: string;
    revokedBy?: string | null;
    reason: string;
  },
): Promise<{ found: boolean; revoked: boolean }> {
  const existing = await db.query<{ id: string; status: string }>(
    `SELECT id, status FROM auth_sessions WHERE id = $1 AND user_id = $2`,
    [input.sessionId, input.userId],
  );
  if (existing.rowCount === 0) {
    return { found: false, revoked: false };
  }
  const updateRes = await db.query(
    `UPDATE auth_sessions
        SET status = 'revoked',
            revoked_at = COALESCE(revoked_at, now()),
            revoked_reason = $3,
            revoked_by = $4
      WHERE id = $1
        AND user_id = $2
        AND status = 'active'`,
    [input.sessionId, input.userId, input.reason, input.revokedBy ?? null],
  );
  return { found: true, revoked: (updateRes.rowCount ?? 0) > 0 };
}

export async function revokeSessionByRefreshToken(
  db: Queryable,
  input: {
    refreshToken: string;
    revokedBy?: string | null;
    reason: string;
  },
): Promise<{ sessionId: string; userId: string } | null> {
  if (!input.refreshToken) return null;
  const tokenHash = hashOpaqueToken(input.refreshToken);
  const res = await db.query<{ id: string; user_id: string }>(
    `UPDATE auth_sessions
        SET status = 'revoked',
            revoked_at = COALESCE(revoked_at, now()),
            revoked_reason = $2,
            revoked_by = $3
      WHERE refresh_token_hash = $1
        AND status = 'active'
      RETURNING id, user_id`,
    [tokenHash, input.reason, input.revokedBy ?? null],
  );
  if (res.rowCount === 0) {
    return null;
  }
  return { sessionId: res.rows[0].id, userId: res.rows[0].user_id };
}

export async function revokeAllUserSessions(
  db: Queryable,
  input: {
    userId: string;
    exceptSessionId?: string;
    revokedBy?: string | null;
    reason: string;
  },
): Promise<number> {
  if (input.exceptSessionId) {
    const res = await db.query(
      `UPDATE auth_sessions
          SET status = 'revoked',
              revoked_at = now(),
              revoked_reason = $3,
              revoked_by = $4
        WHERE user_id = $1
          AND id <> $2
          AND status = 'active'`,
      [input.userId, input.exceptSessionId, input.reason, input.revokedBy ?? null],
    );
    return res.rowCount ?? 0;
  }

  const res = await db.query(
    `UPDATE auth_sessions
        SET status = 'revoked',
            revoked_at = now(),
            revoked_reason = $2,
            revoked_by = $3
      WHERE user_id = $1
        AND status = 'active'`,
    [input.userId, input.reason, input.revokedBy ?? null],
  );
  return res.rowCount ?? 0;
}
