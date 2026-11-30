import type { Pool } from 'pg';
import { insertAuditEventStrict } from './audit.js';
import { IamError } from './errors.js';
import { normalizeAndValidateEmail } from './identityService.js';
import { assertPasswordPolicy, hashPassword } from './passwords.js';
import { revokeAllUserSessions } from './sessions.js';

export interface OperatorResetMfaInput {
  email: string;
  allowProduction?: boolean;
  nodeEnv?: string;
}

export interface OperatorResetMfaResult {
  userId: string;
  emailNormalized: string;
  revokedFactors: number;
  revokedSessions: number;
}

export interface OperatorResetPasswordInput {
  email: string;
  newPassword: string;
  allowProduction?: boolean;
  nodeEnv?: string;
}

export interface OperatorResetPasswordResult {
  userId: string;
  emailNormalized: string;
  revokedSessions: number;
}

function assertProductionGuard(nodeEnv: string | undefined, allowProduction: boolean | undefined): void {
  const effectiveNodeEnv = nodeEnv ?? process.env.NODE_ENV;
  if (effectiveNodeEnv === 'production' && !allowProduction) {
    throw new IamError(
      403,
      'production_confirmation_required',
      'Refusing to run operator recovery CLI in NODE_ENV=production without --i-understand-this-is-production.',
    );
  }
}

/**
 * Host-only operator recovery (last-Owner MFA recovery path):
 * revokes all MFA factors, deletes recovery codes, invalidates challenges,
 * revokes ALL active sessions, and writes an immutable system audit event.
 */
export async function operatorResetMfa(
  pool: Pool,
  input: OperatorResetMfaInput,
): Promise<OperatorResetMfaResult> {
  assertProductionGuard(input.nodeEnv, input.allowProduction);
  const { emailNormalized } = normalizeAndValidateEmail(input.email);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const userRes = await client.query<{ id: string }>(
      `SELECT id FROM users WHERE email_normalized = $1 FOR UPDATE`,
      [emailNormalized],
    );
    if (userRes.rowCount === 0) {
      await client.query('ROLLBACK');
      throw new IamError(404, 'not_found', `Không tìm thấy tài khoản với email ${emailNormalized}.`);
    }
    const userId = userRes.rows[0].id;

    const factorRes = await client.query(
      `UPDATE user_mfa_factors
          SET status = 'revoked',
              revoked_at = now()
        WHERE user_id = $1
          AND status IN ('pending', 'active')`,
      [userId],
    );
    const revokedFactors = factorRes.rowCount ?? 0;

    await client.query(`DELETE FROM user_mfa_recovery_codes WHERE user_id = $1`, [userId]);
    await client.query(
      `UPDATE auth_mfa_challenges
          SET consumed_at = COALESCE(consumed_at, now())
        WHERE user_id = $1 AND consumed_at IS NULL`,
      [userId],
    );

    const revokedSessions = await revokeAllUserSessions(client, {
      userId,
      revokedBy: null,
      reason: 'operator_mfa_reset',
    });

    await insertAuditEventStrict(client, {
      actorUserId: null,
      actorKind: 'system',
      actorLabel: 'iam-reset-mfa',
      action: 'iam.operator.mfa_reset',
      targetType: 'user',
      targetId: userId,
      outcome: 'success',
      detail: {
        emailNormalized,
        revokedFactors,
        revokedSessions,
      },
    });

    await client.query('COMMIT');
    return {
      userId,
      emailNormalized,
      revokedFactors,
      revokedSessions,
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Host-only operator recovery (last-Owner password recovery path):
 * updates password (Argon2id after policy validation), clears lockout counters,
 * revokes ALL active sessions, and writes an immutable system audit event.
 * Never logs or returns the password.
 */
export async function operatorResetPassword(
  pool: Pool,
  input: OperatorResetPasswordInput,
): Promise<OperatorResetPasswordResult> {
  assertProductionGuard(input.nodeEnv, input.allowProduction);
  const { emailNormalized } = normalizeAndValidateEmail(input.email);
  const validatedPassword = assertPasswordPolicy(input.newPassword, emailNormalized);
  const passwordHash = await hashPassword(validatedPassword);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const userRes = await client.query<{ id: string }>(
      `SELECT id FROM users WHERE email_normalized = $1 FOR UPDATE`,
      [emailNormalized],
    );
    if (userRes.rowCount === 0) {
      await client.query('ROLLBACK');
      throw new IamError(404, 'not_found', `Không tìm thấy tài khoản với email ${emailNormalized}.`);
    }
    const userId = userRes.rows[0].id;

    await client.query(
      `UPDATE users
          SET password_hash = $2,
              password_changed_at = now(),
              failed_login_count = 0,
              locked_until = NULL,
              revision = revision + 1
        WHERE id = $1`,
      [userId, passwordHash],
    );

    const revokedSessions = await revokeAllUserSessions(client, {
      userId,
      revokedBy: null,
      reason: 'operator_password_reset',
    });

    await insertAuditEventStrict(client, {
      actorUserId: null,
      actorKind: 'system',
      actorLabel: 'iam-reset-password',
      action: 'iam.operator.password_reset',
      targetType: 'user',
      targetId: userId,
      outcome: 'success',
      detail: {
        emailNormalized,
        revokedSessions,
      },
    });

    await client.query('COMMIT');
    return {
      userId,
      emailNormalized,
      revokedSessions,
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
