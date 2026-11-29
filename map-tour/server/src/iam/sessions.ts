import crypto from 'node:crypto';
import type { Pool } from 'pg';
import { env } from '../env.js';
import type { Queryable } from './audit.js';
import { IamError } from './errors.js';
import { generateOpaqueToken, hashOpaqueToken } from './tokens.js';

export interface CreateSessionInput {
  userId: string;
  ip?: string | null;
  userAgent?: string | null;
  familyId?: string;
  idleSeconds?: number;
  absoluteSeconds?: number;
  absoluteExpiresAt?: Date;
}

export interface CreatedSession {
  sessionId: string;
  familyId: string;
  refreshToken: string;
  idleExpiresAt: Date;
  absoluteExpiresAt: Date;
}

export interface RotateSessionResult {
  status: 'rotated' | 'reuse_detected';
  userId: string;
  familyId: string;
  sessionId?: string;
  refreshToken?: string;
  idleExpiresAt?: Date;
  absoluteExpiresAt?: Date;
}

export interface UserSessionDto {
  id: string;
  createdAt: string;
  lastUsedAt: string;
  idleExpiresAt: string;
  absoluteExpiresAt: string;
  ip: string | null;
  userAgent: string | null;
  current: boolean;
}

export async function createSession(
  db: Queryable,
  input: CreateSessionInput,
): Promise<CreatedSession> {
  const now = Date.now();
  const idleSeconds = input.idleSeconds ?? env.authRefreshIdleSeconds;
  const absoluteSeconds = input.absoluteSeconds ?? env.authRefreshAbsoluteSeconds;
  const absoluteExpiresAt =
    input.absoluteExpiresAt ?? new Date(now + absoluteSeconds * 1000);
  const candidateIdle = new Date(now + idleSeconds * 1000);
  const idleExpiresAt =
    candidateIdle.getTime() < absoluteExpiresAt.getTime()
      ? candidateIdle
      : absoluteExpiresAt;

  const familyId = input.familyId ?? crypto.randomUUID();
  const refreshToken = generateOpaqueToken();
  const refreshTokenHash = hashOpaqueToken(refreshToken);

  const res = await db.query<{ id: string }>(
    `INSERT INTO auth_sessions (
       user_id,
       refresh_token_hash,
       family_id,
       status,
       idle_expires_at,
       absolute_expires_at,
       ip,
       user_agent
     )
     VALUES ($1, $2, $3, 'active', $4, $5, $6, $7)
     RETURNING id`,
    [
      input.userId,
      refreshTokenHash,
      familyId,
      idleExpiresAt.toISOString(),
      absoluteExpiresAt.toISOString(),
      input.ip ? input.ip.slice(0, 128) : null,
      input.userAgent ? input.userAgent.slice(0, 512) : null,
    ],
  );

  return {
    sessionId: res.rows[0].id,
    familyId,
    refreshToken,
    idleExpiresAt,
    absoluteExpiresAt,
  };
}

interface SessionLockRow {
  id: string;
  user_id: string;
  family_id: string;
  status: 'active' | 'revoked' | 'rotated';
  idle_expires_at: Date;
  absolute_expires_at: Date;
  user_status: 'active' | 'locked' | 'deactivated';
}

/**
 * Atomically validates and rotates a refresh token.
 * If an already-rotated token is presented again, revokes the ENTIRE token family and returns
 * `{ status: 'reuse_detected', userId, familyId }` so the caller can record `auth.refresh_reuse`.
 */
export async function rotateSession(
  pool: Pool,
  input: {
    refreshToken: string;
    ip?: string | null;
    userAgent?: string | null;
    idleSeconds?: number;
  },
): Promise<RotateSessionResult> {
  if (typeof input.refreshToken !== 'string' || input.refreshToken.trim().length === 0) {
    throw new IamError(401, 'invalid_token', 'Refresh token không hợp lệ.');
  }

  const tokenHash = hashOpaqueToken(input.refreshToken);
  const client = await pool.connect();

  try {
    await client.query('BEGIN');

    const res = await client.query<SessionLockRow>(
      `SELECT s.id,
              s.user_id,
              s.family_id,
              s.status,
              s.idle_expires_at,
              s.absolute_expires_at,
              u.status AS user_status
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

    const nowMs = Date.now();
    if (
      new Date(row.idle_expires_at).getTime() <= nowMs ||
      new Date(row.absolute_expires_at).getTime() <= nowMs
    ) {
      await client.query(
        `UPDATE auth_sessions
            SET status = 'revoked',
                revoked_at = now(),
                revoked_reason = 'expired'
          WHERE id = $1`,
        [row.id],
      );
      await client.query('COMMIT');
      throw new IamError(401, 'session_expired', 'Phiên đăng nhập đã hết hạn.');
    }

    if (row.user_status !== 'active') {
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
    }

    // Mark current session as rotated and create replacement in the same family
    await client.query(
      `UPDATE auth_sessions
          SET status = 'rotated',
              last_used_at = now()
        WHERE id = $1`,
      [row.id],
    );

    const next = await createSession(client, {
      userId: row.user_id,
      familyId: row.family_id,
      ip: input.ip,
      userAgent: input.userAgent,
      idleSeconds: input.idleSeconds ?? env.authRefreshIdleSeconds,
      absoluteExpiresAt: new Date(row.absolute_expires_at),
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
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

export async function isSessionActive(
  db: Queryable,
  sessionId: string,
  userId: string,
): Promise<boolean> {
  const res = await db.query<{ active: number }>(
    `SELECT 1 AS active
       FROM auth_sessions
      WHERE id = $1
        AND user_id = $2
        AND status = 'active'
        AND idle_expires_at > now()
        AND absolute_expires_at > now()`,
    [sessionId, userId],
  );
  return (res.rowCount ?? 0) > 0;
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
    idle_expires_at: Date;
    absolute_expires_at: Date;
    ip: string | null;
    user_agent: string | null;
  }>(
    `SELECT id,
            created_at,
            last_used_at,
            idle_expires_at,
            absolute_expires_at,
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
    idleExpiresAt: new Date(row.idle_expires_at).toISOString(),
    absoluteExpiresAt: new Date(row.absolute_expires_at).toISOString(),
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
