import crypto from 'node:crypto';
import * as OTPAuth from 'otpauth';
import type { Pool } from 'pg';
import { getAuthAdminAbsoluteSeconds, getAuthAdminIdleSeconds } from '../env.js';
import { isUuid } from '../survey/surveyStorage.js';
import { insertAuditEventStrict, recordAuditEvent, type Queryable } from './audit.js';
import { IamError } from './errors.js';
import type { AuthTokenResult, RequestMeta } from './identityService.js';
import type { KeyProvider } from './keys.js';
import {
  decryptMfaSecret,
  encryptMfaSecret,
  type MfaKeyProvider,
} from './mfaCrypto.js';
import { verifyPassword } from './passwords.js';
import { loadPrincipal, toUserDto, type Principal, type UserDto } from './principal.js';
import { createSession, revokeAllUserSessions } from './sessions.js';
import { generateOpaqueToken, hashOpaqueToken, signAccessToken } from './tokens.js';

export const MFA_ISSUER = 'Map-Tour';
export const TOTP_DIGITS = 6;
export const TOTP_PERIOD_SECONDS = 30;
export const TOTP_WINDOW = 1;
export const MFA_CHALLENGE_TTL_SECONDS = 300;
export const MFA_CHALLENGE_MAX_ATTEMPTS = 5;
export const RECOVERY_CODE_COUNT = 10;

// 32-character unambiguous alphabet => 5 bits/char × 12 chars = 60 bits (>= 50 bits required)
const RECOVERY_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const RECOVERY_CODE_CHARS = 12;

const MAX_FAILED_LOGINS_BEFORE_LOCK = 5;
const INITIAL_LOCKOUT_MINUTES = 15;
const MAX_LOCKOUT_MINUTES = 24 * 60;

export interface MfaStatusDto {
  enabled: boolean;
  status: 'none' | 'pending' | 'active';
  required: boolean;
  createdAt: string | null;
  activatedAt: string | null;
  remainingRecoveryCodes: number;
}

export function generateRecoveryCodes(count = RECOVERY_CODE_COUNT): string[] {
  const codes: string[] = [];
  const seen = new Set<string>();
  while (codes.length < count) {
    const bytes = crypto.randomBytes(RECOVERY_CODE_CHARS);
    let raw = '';
    for (let i = 0; i < RECOVERY_CODE_CHARS; i += 1) {
      raw += RECOVERY_ALPHABET[bytes[i] & 31];
    }
    const formatted = `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}`;
    if (!seen.has(formatted)) {
      seen.add(formatted);
      codes.push(formatted);
    }
  }
  return codes;
}

export function normalizeRecoveryCode(raw: string): string {
  return raw.normalize('NFKC').trim().toUpperCase().replace(/[\s-]+/g, '');
}

function normalizeTotpCode(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/\s+/g, '');
  if (!/^\d{6}$/.test(cleaned)) return null;
  return cleaned;
}

function buildTotp(secretBase32: string, label: string): OTPAuth.TOTP {
  return new OTPAuth.TOTP({
    issuer: MFA_ISSUER,
    label,
    algorithm: 'SHA1',
    digits: TOTP_DIGITS,
    period: TOTP_PERIOD_SECONDS,
    secret: OTPAuth.Secret.fromBase32(secretBase32),
  });
}

function validateTotpWithReplayCheck(params: {
  secretBase32: string;
  label: string;
  code: string;
  lastUsedStep: string | number | null;
  nowMs: number;
}): { ok: true; step: number } | { ok: false } {
  const totp = buildTotp(params.secretBase32, params.label);
  const delta = totp.validate({
    token: params.code,
    window: TOTP_WINDOW,
    timestamp: params.nowMs,
  });
  if (delta === null) {
    return { ok: false };
  }
  const currentStep = Math.floor(params.nowMs / 1000 / TOTP_PERIOD_SECONDS);
  const matchedStep = currentStep + delta;
  if (params.lastUsedStep !== null && params.lastUsedStep !== undefined) {
    const prevStep = Number(params.lastUsedStep);
    if (Number.isFinite(prevStep) && matchedStep <= prevStep) {
      return { ok: false };
    }
  }
  return { ok: true, step: matchedStep };
}

export async function hasActiveTotpFactor(db: Queryable, userId: string): Promise<boolean> {
  const res = await db.query<{ exists: number }>(
    `SELECT 1 AS exists
       FROM user_mfa_factors
      WHERE user_id = $1
        AND type = 'totp'
        AND status = 'active'
      LIMIT 1`,
    [userId],
  );
  return (res.rowCount ?? 0) > 0;
}

export async function hasActiveAdminGrants(db: Queryable, userId: string): Promise<boolean> {
  const res = await db.query<{ exists: number }>(
    `SELECT 1 AS exists
       FROM admin_grants g
       JOIN admin_profiles ap ON ap.code = g.profile_code AND ap.status = 'active'
      WHERE g.user_id = $1
        AND g.status = 'active'
      LIMIT 1`,
    [userId],
  );
  return (res.rowCount ?? 0) > 0;
}

export async function createMfaChallenge(
  db: Queryable,
  userId: string,
  ip: string | null,
  nowFn: () => number = () => Date.now(),
): Promise<{ challengeToken: string; expiresIn: number }> {
  const challengeToken = generateOpaqueToken();
  const challengeHash = hashOpaqueToken(challengeToken);
  const expiresAt = new Date(nowFn() + MFA_CHALLENGE_TTL_SECONDS * 1000);

  await db.query(
    `INSERT INTO auth_mfa_challenges (user_id, challenge_hash, expires_at, attempts, ip)
     VALUES ($1, $2, $3, 0, $4)`,
    [userId, challengeHash, expiresAt.toISOString(), ip ? ip.slice(0, 128) : null],
  );

  return {
    challengeToken,
    expiresIn: MFA_CHALLENGE_TTL_SECONDS,
  };
}

export async function getMyMfaStatus(pool: Pool, userId: string): Promise<MfaStatusDto> {
  const [factorRes, codesRes, privileged] = await Promise.all([
    pool.query<{
      status: 'pending' | 'active';
      created_at: Date;
      activated_at: Date | null;
    }>(
      `SELECT status, created_at, activated_at
         FROM user_mfa_factors
        WHERE user_id = $1
          AND type = 'totp'
          AND status IN ('pending', 'active')
        LIMIT 1`,
      [userId],
    ),
    pool.query<{ count: number }>(
      `SELECT COUNT(*)::int AS count
         FROM user_mfa_recovery_codes
        WHERE user_id = $1
          AND used_at IS NULL`,
      [userId],
    ),
    hasActiveAdminGrants(pool, userId),
  ]);

  const factor = factorRes.rows[0];
  return {
    enabled: factor?.status === 'active',
    status: factor ? factor.status : 'none',
    required: privileged,
    createdAt: factor ? new Date(factor.created_at).toISOString() : null,
    activatedAt: factor?.activated_at ? new Date(factor.activated_at).toISOString() : null,
    remainingRecoveryCodes: factor?.status === 'active' ? (codesRes.rows[0]?.count ?? 0) : 0,
  };
}

export async function setupMyTotp(
  pool: Pool,
  mfaKeyProvider: MfaKeyProvider,
  principal: Principal,
  input: { currentPassword?: unknown },
  meta: RequestMeta,
): Promise<{ otpauthUri: string; secretBase32: string }> {
  // Fail closed when encryption key is missing
  const keyMaterial = await mfaKeyProvider.getKey();

  if (typeof input.currentPassword !== 'string' || input.currentPassword.length === 0) {
    throw new IamError(400, 'invalid_input', 'Vui lòng nhập mật khẩu hiện tại để thiết lập MFA.');
  }

  const userRes = await pool.query<{ email: string; password_hash: string }>(
    `SELECT email, password_hash FROM users WHERE id = $1`,
    [principal.userId],
  );
  if (userRes.rowCount === 0) {
    throw new IamError(404, 'not_found', 'Không tìm thấy tài khoản.');
  }

  const passwordOk = await verifyPassword(userRes.rows[0].password_hash, input.currentPassword);
  if (!passwordOk) {
    throw new IamError(401, 'invalid_credentials', 'Mật khẩu hiện tại không đúng.');
  }

  const secret = new OTPAuth.Secret({ size: 20 });
  const secretBase32 = secret.base32;
  const totp = buildTotp(secretBase32, userRes.rows[0].email);
  const otpauthUri = totp.toString();
  const encrypted = encryptMfaSecret(secretBase32, principal.userId, keyMaterial);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const activeCheck = await client.query<{ id: string }>(
      `SELECT id
         FROM user_mfa_factors
        WHERE user_id = $1 AND type = 'totp' AND status = 'active'
        FOR UPDATE`,
      [principal.userId],
    );
    if ((activeCheck.rowCount ?? 0) > 0) {
      await client.query('ROLLBACK');
      throw new IamError(
        409,
        'mfa_already_enabled',
        'Xác thực hai lớp (TOTP) đã được kích hoạt trên tài khoản này.',
      );
    }

    // Replace any previous unconfirmed pending factor
    await client.query(
      `DELETE FROM user_mfa_factors
        WHERE user_id = $1 AND type = 'totp' AND status = 'pending'`,
      [principal.userId],
    );

    await client.query(
      `INSERT INTO user_mfa_factors (
         user_id, type, secret_ciphertext, secret_iv, secret_tag, key_id, status
       )
       VALUES ($1, 'totp', $2, $3, $4, $5, 'pending')`,
      [
        principal.userId,
        encrypted.ciphertext,
        encrypted.iv,
        encrypted.tag,
        encrypted.keyId,
      ],
    );

    await insertAuditEventStrict(client, {
      actorUserId: principal.userId,
      actorKind: 'user',
      actorLabel: principal.emailNormalized,
      action: 'auth.mfa_setup_started',
      targetType: 'user',
      targetId: principal.userId,
      outcome: 'success',
      httpMethod: meta.httpMethod ?? 'POST',
      route: meta.route ?? '/api/v1/users/me/mfa/totp/setup',
      statusCode: 200,
      correlationId: meta.correlationId,
      ip: meta.ip,
      detail: { type: 'totp', keyId: encrypted.keyId },
    });

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }

  return { otpauthUri, secretBase32 };
}

export async function confirmMyTotp(
  pool: Pool,
  mfaKeyProvider: MfaKeyProvider,
  principal: Principal,
  input: { code?: unknown },
  meta: RequestMeta,
  nowFn: () => number = () => Date.now(),
): Promise<{ recoveryCodes: string[]; user: UserDto }> {
  const keyMaterial = await mfaKeyProvider.getKey();

  const code = normalizeTotpCode(input.code);
  if (!code) {
    throw new IamError(401, 'invalid_mfa_code', 'Mã xác thực 6 chữ số không hợp lệ.');
  }

  const client = await pool.connect();
  let recoveryCodes: string[] = [];
  let revokedOtherSessions = 0;

  try {
    await client.query('BEGIN');

    const factorRes = await client.query<{
      id: string;
      secret_ciphertext: Buffer;
      secret_iv: Buffer;
      secret_tag: Buffer;
      key_id: string;
      last_used_step: string | null;
    }>(
      `SELECT id, secret_ciphertext, secret_iv, secret_tag, key_id, last_used_step
         FROM user_mfa_factors
        WHERE user_id = $1 AND type = 'totp' AND status = 'pending'
        FOR UPDATE`,
      [principal.userId],
    );
    if (factorRes.rowCount === 0) {
      await client.query('ROLLBACK');
      throw new IamError(
        400,
        'mfa_not_setup',
        'Chưa khởi tạo thiết lập TOTP. Vui lòng gọi bước setup trước.',
      );
    }

    const factor = factorRes.rows[0];
    const secretBase32 = decryptMfaSecret(
      {
        ciphertext: factor.secret_ciphertext,
        iv: factor.secret_iv,
        tag: factor.secret_tag,
        keyId: factor.key_id,
      },
      principal.userId,
      keyMaterial,
    );

    const validation = validateTotpWithReplayCheck({
      secretBase32,
      label: principal.email,
      code,
      lastUsedStep: factor.last_used_step,
      nowMs: nowFn(),
    });
    if (!validation.ok) {
      await client.query('ROLLBACK');
      await recordAuditEvent(pool, {
        actorUserId: principal.userId,
        actorKind: 'user',
        actorLabel: principal.emailNormalized,
        action: 'auth.mfa_confirm_failed',
        targetType: 'user',
        targetId: principal.userId,
        outcome: 'failed',
        httpMethod: meta.httpMethod ?? 'POST',
        route: meta.route ?? '/api/v1/users/me/mfa/totp/confirm',
        statusCode: 401,
        correlationId: meta.correlationId,
        ip: meta.ip,
      });
      throw new IamError(401, 'invalid_mfa_code', 'Mã xác thực hai lớp không đúng hoặc đã hết hạn.');
    }

    await client.query(
      `UPDATE user_mfa_factors
          SET status = 'active',
              activated_at = now(),
              last_used_step = $2
        WHERE id = $1`,
      [factor.id, validation.step],
    );

    recoveryCodes = generateRecoveryCodes(RECOVERY_CODE_COUNT);
    await client.query(`DELETE FROM user_mfa_recovery_codes WHERE user_id = $1`, [
      principal.userId,
    ]);
    for (const rc of recoveryCodes) {
      const codeHash = hashOpaqueToken(normalizeRecoveryCode(rc));
      await client.query(
        `INSERT INTO user_mfa_recovery_codes (user_id, code_hash) VALUES ($1, $2)`,
        [principal.userId, codeHash],
      );
    }

    const isPrivileged = await hasActiveAdminGrants(client, principal.userId);

    // Upgrade current session (mfa_verified_at=now(), privileged=true if admin) & clamp admin lifetime
    if (principal.sessionId) {
      if (isPrivileged) {
        const adminIdleSec = getAuthAdminIdleSeconds();
        const adminAbsSec = getAuthAdminAbsoluteSeconds();
        await client.query(
          `UPDATE auth_sessions
              SET mfa_verified_at = now(),
                  privileged = true,
                  last_activity_at = now(),
                  absolute_expires_at = LEAST(absolute_expires_at, created_at + make_interval(secs => $3)),
                  idle_expires_at = LEAST(
                    LEAST(absolute_expires_at, created_at + make_interval(secs => $3)),
                    now() + make_interval(secs => $2)
                  )
            WHERE id = $1 AND user_id = $4 AND status = 'active'`,
          [principal.sessionId, adminIdleSec, adminAbsSec, principal.userId],
        );
      } else {
        await client.query(
          `UPDATE auth_sessions
              SET mfa_verified_at = now(),
                  last_activity_at = now()
            WHERE id = $1 AND user_id = $2 AND status = 'active'`,
          [principal.sessionId, principal.userId],
        );
      }
    }

    // Revoke ALL OTHER active sessions of the user
    revokedOtherSessions = await revokeAllUserSessions(client, {
      userId: principal.userId,
      exceptSessionId: principal.sessionId,
      revokedBy: principal.userId,
      reason: 'mfa_enrolled',
    });

    await insertAuditEventStrict(client, {
      actorUserId: principal.userId,
      actorKind: 'user',
      actorLabel: principal.emailNormalized,
      action: 'auth.mfa_enrolled',
      targetType: 'user',
      targetId: principal.userId,
      outcome: 'success',
      httpMethod: meta.httpMethod ?? 'POST',
      route: meta.route ?? '/api/v1/users/me/mfa/totp/confirm',
      statusCode: 200,
      correlationId: meta.correlationId,
      ip: meta.ip,
      detail: {
        type: 'totp',
        recoveryCodeCount: recoveryCodes.length,
        revokedOtherSessions,
      },
    });

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }

  const reloaded = await loadPrincipal(pool, principal.userId, {
    sessionId: principal.sessionId,
    mfaConfigured: true,
  });
  return {
    recoveryCodes,
    user: toUserDto(reloaded!),
  };
}

export async function regenerateMyRecoveryCodes(
  pool: Pool,
  mfaKeyProvider: MfaKeyProvider,
  principal: Principal,
  input: { code?: unknown },
  meta: RequestMeta,
  nowFn: () => number = () => Date.now(),
): Promise<{ recoveryCodes: string[] }> {
  const keyMaterial = await mfaKeyProvider.getKey();

  const code = normalizeTotpCode(input.code);
  if (!code) {
    throw new IamError(401, 'invalid_mfa_code', 'Mã xác thực hai lớp không hợp lệ.');
  }

  const client = await pool.connect();
  let recoveryCodes: string[] = [];
  try {
    await client.query('BEGIN');

    const factorRes = await client.query<{
      id: string;
      secret_ciphertext: Buffer;
      secret_iv: Buffer;
      secret_tag: Buffer;
      key_id: string;
      last_used_step: string | null;
    }>(
      `SELECT id, secret_ciphertext, secret_iv, secret_tag, key_id, last_used_step
         FROM user_mfa_factors
        WHERE user_id = $1 AND type = 'totp' AND status = 'active'
        FOR UPDATE`,
      [principal.userId],
    );
    if (factorRes.rowCount === 0) {
      await client.query('ROLLBACK');
      throw new IamError(400, 'mfa_not_enabled', 'Tài khoản chưa kích hoạt xác thực hai lớp.');
    }

    const factor = factorRes.rows[0];
    const secretBase32 = decryptMfaSecret(
      {
        ciphertext: factor.secret_ciphertext,
        iv: factor.secret_iv,
        tag: factor.secret_tag,
        keyId: factor.key_id,
      },
      principal.userId,
      keyMaterial,
    );

    const validation = validateTotpWithReplayCheck({
      secretBase32,
      label: principal.email,
      code,
      lastUsedStep: factor.last_used_step,
      nowMs: nowFn(),
    });
    if (!validation.ok) {
      await client.query('ROLLBACK');
      throw new IamError(401, 'invalid_mfa_code', 'Mã xác thực hai lớp không đúng hoặc đã được sử dụng.');
    }

    await client.query(`UPDATE user_mfa_factors SET last_used_step = $2 WHERE id = $1`, [
      factor.id,
      validation.step,
    ]);

    recoveryCodes = generateRecoveryCodes(RECOVERY_CODE_COUNT);
    await client.query(`DELETE FROM user_mfa_recovery_codes WHERE user_id = $1`, [
      principal.userId,
    ]);
    for (const rc of recoveryCodes) {
      await client.query(
        `INSERT INTO user_mfa_recovery_codes (user_id, code_hash) VALUES ($1, $2)`,
        [principal.userId, hashOpaqueToken(normalizeRecoveryCode(rc))],
      );
    }

    await insertAuditEventStrict(client, {
      actorUserId: principal.userId,
      actorKind: 'user',
      actorLabel: principal.emailNormalized,
      action: 'auth.mfa_recovery_codes_regenerated',
      targetType: 'user',
      targetId: principal.userId,
      outcome: 'success',
      httpMethod: meta.httpMethod ?? 'POST',
      route: meta.route ?? '/api/v1/users/me/mfa/recovery-codes',
      statusCode: 200,
      correlationId: meta.correlationId,
      ip: meta.ip,
      detail: { recoveryCodeCount: recoveryCodes.length },
    });

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }

  return { recoveryCodes };
}

export async function disableMyMfa(
  pool: Pool,
  mfaKeyProvider: MfaKeyProvider,
  principal: Principal,
  input: { currentPassword?: unknown; code?: unknown },
  meta: RequestMeta,
  nowFn: () => number = () => Date.now(),
): Promise<{ ok: true }> {
  // Self-disable is strictly forbidden while privileged (checked directly against DB)
  const privileged = await hasActiveAdminGrants(pool, principal.userId);
  if (privileged) {
    throw new IamError(
      409,
      'mfa_required_for_admin',
      'Tài khoản quản trị bắt buộc duy trì xác thực hai lớp (MFA) và không thể tự tắt.',
    );
  }

  const keyMaterial = await mfaKeyProvider.getKey();

  if (typeof input.currentPassword !== 'string' || input.currentPassword.length === 0) {
    throw new IamError(400, 'invalid_input', 'Vui lòng nhập mật khẩu hiện tại.');
  }
  const code = normalizeTotpCode(input.code);
  if (!code) {
    throw new IamError(401, 'invalid_mfa_code', 'Mã xác thực hai lớp không hợp lệ.');
  }

  const userRes = await pool.query<{ password_hash: string }>(
    `SELECT password_hash FROM users WHERE id = $1`,
    [principal.userId],
  );
  if (userRes.rowCount === 0) {
    throw new IamError(404, 'not_found', 'Không tìm thấy tài khoản.');
  }
  const pwOk = await verifyPassword(userRes.rows[0].password_hash, input.currentPassword);
  if (!pwOk) {
    throw new IamError(401, 'invalid_credentials', 'Mật khẩu hiện tại không đúng.');
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Re-check privileged inside transaction
    if (await hasActiveAdminGrants(client, principal.userId)) {
      await client.query('ROLLBACK');
      throw new IamError(
        409,
        'mfa_required_for_admin',
        'Tài khoản quản trị bắt buộc duy trì xác thực hai lớp (MFA) và không thể tự tắt.',
      );
    }

    const factorRes = await client.query<{
      id: string;
      secret_ciphertext: Buffer;
      secret_iv: Buffer;
      secret_tag: Buffer;
      key_id: string;
      last_used_step: string | null;
    }>(
      `SELECT id, secret_ciphertext, secret_iv, secret_tag, key_id, last_used_step
         FROM user_mfa_factors
        WHERE user_id = $1 AND type = 'totp' AND status = 'active'
        FOR UPDATE`,
      [principal.userId],
    );
    if (factorRes.rowCount === 0) {
      await client.query('ROLLBACK');
      throw new IamError(400, 'mfa_not_enabled', 'Tài khoản chưa kích hoạt xác thực hai lớp.');
    }

    const factor = factorRes.rows[0];
    const secretBase32 = decryptMfaSecret(
      {
        ciphertext: factor.secret_ciphertext,
        iv: factor.secret_iv,
        tag: factor.secret_tag,
        keyId: factor.key_id,
      },
      principal.userId,
      keyMaterial,
    );

    const validation = validateTotpWithReplayCheck({
      secretBase32,
      label: principal.email,
      code,
      lastUsedStep: factor.last_used_step,
      nowMs: nowFn(),
    });
    if (!validation.ok) {
      await client.query('ROLLBACK');
      throw new IamError(401, 'invalid_mfa_code', 'Mã xác thực hai lớp không đúng hoặc đã được sử dụng.');
    }

    await client.query(
      `UPDATE user_mfa_factors
          SET status = 'revoked',
              revoked_at = now(),
              revoked_by = $2
        WHERE id = $1`,
      [factor.id, principal.userId],
    );
    await client.query(`DELETE FROM user_mfa_recovery_codes WHERE user_id = $1`, [
      principal.userId,
    ]);

    await insertAuditEventStrict(client, {
      actorUserId: principal.userId,
      actorKind: 'user',
      actorLabel: principal.emailNormalized,
      action: 'auth.mfa_disabled',
      targetType: 'user',
      targetId: principal.userId,
      outcome: 'success',
      httpMethod: meta.httpMethod ?? 'POST',
      route: meta.route ?? '/api/v1/users/me/mfa/disable',
      statusCode: 200,
      correlationId: meta.correlationId,
      ip: meta.ip,
    });

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }

  return { ok: true };
}

export async function adminResetUserMfa(
  pool: Pool,
  caller: Principal,
  targetUserId: string,
  input: { reason?: unknown },
  meta: RequestMeta,
): Promise<{ ok: true; revokedFactors: number; revokedSessions: number }> {
  if (!isUuid(targetUserId)) {
    throw new IamError(404, 'not_found', 'Không tìm thấy tài khoản người dùng.');
  }

  if (caller.userId === targetUserId) {
    throw new IamError(
      403,
      'cannot_self_reset_mfa',
      'Không thể tự đặt lại MFA của chính mình qua API quản trị.',
    );
  }

  const reason = typeof input.reason === 'string' ? input.reason.normalize('NFKC').trim() : '';
  if (reason.length < 5) {
    throw new IamError(400, 'reason_required', 'Cần nhập lý do tối thiểu 5 ký tự khi đặt lại MFA.');
  }
  if (reason.length > 500) {
    throw new IamError(400, 'invalid_reason', 'Lý do không được vượt quá 500 ký tự.');
  }

  const client = await pool.connect();
  let revokedFactors = 0;
  let revokedSessions = 0;
  try {
    await client.query('BEGIN');

    const userRes = await client.query<{ id: string }>(
      `SELECT id FROM users WHERE id = $1 FOR UPDATE`,
      [targetUserId],
    );
    if (userRes.rowCount === 0) {
      await client.query('ROLLBACK');
      throw new IamError(404, 'not_found', 'Không tìm thấy tài khoản người dùng.');
    }

    const factorUpdate = await client.query(
      `UPDATE user_mfa_factors
          SET status = 'revoked',
              revoked_at = now(),
              revoked_by = $2
        WHERE user_id = $1
          AND status IN ('pending', 'active')`,
      [targetUserId, caller.userId],
    );
    revokedFactors = factorUpdate.rowCount ?? 0;

    await client.query(`DELETE FROM user_mfa_recovery_codes WHERE user_id = $1`, [targetUserId]);
    await client.query(
      `UPDATE auth_mfa_challenges
          SET consumed_at = COALESCE(consumed_at, now())
        WHERE user_id = $1 AND consumed_at IS NULL`,
      [targetUserId],
    );

    revokedSessions = await revokeAllUserSessions(client, {
      userId: targetUserId,
      revokedBy: caller.userId,
      reason: 'mfa_reset_by_admin',
    });

    await insertAuditEventStrict(client, {
      actorUserId: caller.userId,
      actorKind: 'user',
      actorLabel: caller.emailNormalized,
      action: 'iam.mfa.reset',
      targetType: 'user',
      targetId: targetUserId,
      outcome: 'success',
      httpMethod: meta.httpMethod ?? 'POST',
      route: meta.route ?? '/api/v1/users/:id/mfa/reset',
      statusCode: 200,
      correlationId: meta.correlationId,
      ip: meta.ip,
      detail: { reason, revokedFactors, revokedSessions },
    });

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }

  return { ok: true, revokedFactors, revokedSessions };
}

export async function verifyMfaChallenge(
  pool: Pool,
  keyProvider: KeyProvider,
  mfaKeyProvider: MfaKeyProvider,
  input: { challengeToken?: unknown; code?: unknown; recoveryCode?: unknown },
  meta: RequestMeta,
  nowFn: () => number = () => Date.now(),
): Promise<AuthTokenResult> {
  const keyMaterial = await keyProvider.getKeyMaterial();
  const mfaKey = await mfaKeyProvider.getKey();

  const challengeToken =
    typeof input.challengeToken === 'string' ? input.challengeToken.trim() : '';
  const hasCode = typeof input.code === 'string' && input.code.trim().length > 0;
  const hasRecovery =
    typeof input.recoveryCode === 'string' && input.recoveryCode.trim().length > 0;

  if (!challengeToken || (!hasCode && !hasRecovery)) {
    throw new IamError(
      400,
      'invalid_input',
      'Vui lòng cung cấp challengeToken và mã xác thực (code hoặc recoveryCode).',
    );
  }

  const challengeHash = hashOpaqueToken(challengeToken);
  const client = await pool.connect();

  let verifiedUserId: string | null = null;
  let createdSession: Awaited<ReturnType<typeof createSession>> | null = null;
  let methodUsed: 'totp' | 'recovery_code' = 'totp';
  let failureAudit: { userId: string | null; reason: string } | null = null;

  try {
    await client.query('BEGIN');

    const chRes = await client.query<{
      id: string;
      user_id: string;
      expires_at: Date;
      attempts: number;
      consumed_at: Date | null;
    }>(
      `SELECT id, user_id, expires_at, attempts, consumed_at
         FROM auth_mfa_challenges
        WHERE challenge_hash = $1
        FOR UPDATE`,
      [challengeHash],
    );

    if (chRes.rowCount === 0) {
      await client.query('ROLLBACK');
      failureAudit = { userId: null, reason: 'unknown_challenge' };
    } else {
      const challenge = chRes.rows[0];
      const nowMs = nowFn();
      if (
        challenge.consumed_at !== null ||
        new Date(challenge.expires_at).getTime() <= nowMs ||
        challenge.attempts >= MFA_CHALLENGE_MAX_ATTEMPTS
      ) {
        await client.query('ROLLBACK');
        failureAudit = {
          userId: challenge.user_id,
          reason:
            challenge.attempts >= MFA_CHALLENGE_MAX_ATTEMPTS
              ? 'max_attempts'
              : challenge.consumed_at !== null
                ? 'already_consumed'
                : 'expired',
        };
      } else {
        const userRes = await client.query<{
          id: string;
          email: string;
          email_normalized: string;
          status: string;
          is_locked: boolean;
        }>(
          `SELECT id, email, email_normalized, status,
                  (locked_until IS NOT NULL AND locked_until > now()) AS is_locked
             FROM users
            WHERE id = $1
            FOR UPDATE`,
          [challenge.user_id],
        );
        const user = userRes.rows[0];
        if (!user || user.status !== 'active' || user.is_locked) {
          await client.query('ROLLBACK');
          failureAudit = { userId: challenge.user_id, reason: 'user_locked_or_inactive' };
        } else {
          const factorRes = await client.query<{
            id: string;
            secret_ciphertext: Buffer;
            secret_iv: Buffer;
            secret_tag: Buffer;
            key_id: string;
            last_used_step: string | null;
          }>(
            `SELECT id, secret_ciphertext, secret_iv, secret_tag, key_id, last_used_step
               FROM user_mfa_factors
              WHERE user_id = $1 AND type = 'totp' AND status = 'active'
              FOR UPDATE`,
            [user.id],
          );

          let valid = false;
          let matchedStep: number | null = null;
          let matchedRecoveryId: string | null = null;

          if (factorRes.rowCount && factorRes.rowCount > 0) {
            const factor = factorRes.rows[0];
            if (hasCode) {
              const normalizedCode = normalizeTotpCode(input.code);
              if (normalizedCode) {
                const secretBase32 = decryptMfaSecret(
                  {
                    ciphertext: factor.secret_ciphertext,
                    iv: factor.secret_iv,
                    tag: factor.secret_tag,
                    keyId: factor.key_id,
                  },
                  user.id,
                  mfaKey,
                );
                const result = validateTotpWithReplayCheck({
                  secretBase32,
                  label: user.email,
                  code: normalizedCode,
                  lastUsedStep: factor.last_used_step,
                  nowMs,
                });
                if (result.ok) {
                  valid = true;
                  matchedStep = result.step;
                  methodUsed = 'totp';
                }
              }
            } else if (hasRecovery) {
              const normalizedRc = normalizeRecoveryCode(input.recoveryCode as string);
              if (normalizedRc.length > 0) {
                const rcHash = hashOpaqueToken(normalizedRc);
                const rcRes = await client.query<{ id: string }>(
                  `SELECT id
                     FROM user_mfa_recovery_codes
                    WHERE user_id = $1
                      AND code_hash = $2
                      AND used_at IS NULL
                    FOR UPDATE`,
                  [user.id, rcHash],
                );
                if (rcRes.rowCount && rcRes.rowCount > 0) {
                  valid = true;
                  matchedRecoveryId = rcRes.rows[0].id;
                  methodUsed = 'recovery_code';
                }
              }
            }
          }

          if (!valid) {
            // Count failure on both challenge attempts and user failed_login_count lockout
            const nextAttempts = challenge.attempts + 1;
            await client.query(
              `UPDATE auth_mfa_challenges
                  SET attempts = $2::integer,
                      consumed_at = CASE WHEN $2::integer >= $3::integer THEN now() ELSE consumed_at END
                WHERE id = $1`,
              [challenge.id, nextAttempts, MFA_CHALLENGE_MAX_ATTEMPTS],
            );
            await client.query(
              `UPDATE users
                  SET failed_login_count = failed_login_count + 1,
                      locked_until = CASE
                        WHEN failed_login_count + 1 >= $2 THEN
                          GREATEST(
                            COALESCE(locked_until, '-infinity'::timestamptz),
                            now() + make_interval(
                              mins => LEAST(
                                $4::integer,
                                ($3::integer * power(2, LEAST((failed_login_count + 1) - $2, 10)))::integer
                              )
                            )
                          )
                        ELSE locked_until
                      END
                WHERE id = $1`,
              [
                user.id,
                MAX_FAILED_LOGINS_BEFORE_LOCK,
                INITIAL_LOCKOUT_MINUTES,
                MAX_LOCKOUT_MINUTES,
              ],
            );
            await client.query('COMMIT');
            failureAudit = { userId: user.id, reason: 'invalid_code' };
          } else {
            // Mark replay protection / single-use recovery code consumed
            if (matchedStep !== null) {
              await client.query(`UPDATE user_mfa_factors SET last_used_step = $2 WHERE id = $1`, [
                factorRes.rows[0].id,
                matchedStep,
              ]);
            }
            if (matchedRecoveryId !== null) {
              await client.query(
                `UPDATE user_mfa_recovery_codes SET used_at = now() WHERE id = $1`,
                [matchedRecoveryId],
              );
            }

            await client.query(
              `UPDATE auth_mfa_challenges SET consumed_at = now() WHERE id = $1`,
              [challenge.id],
            );

            await client.query(
              `UPDATE users
                  SET failed_login_count = 0,
                      locked_until = NULL,
                      last_login_at = now()
                WHERE id = $1`,
              [user.id],
            );

            const isPrivileged = await hasActiveAdminGrants(client, user.id);
            createdSession = await createSession(client, {
              userId: user.id,
              ip: meta.ip,
              userAgent: meta.userAgent,
              privileged: isPrivileged,
              mfaVerifiedAt: 'now',
            });
            verifiedUserId = user.id;

            await client.query('COMMIT');
          }
        }
      }
    }
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }

  if (failureAudit || !verifiedUserId || !createdSession) {
    await recordAuditEvent(pool, {
      actorUserId: null,
      actorKind: 'anonymous',
      actorLabel: null,
      action: 'auth.mfa_verify_failed',
      targetType: 'user',
      targetId: failureAudit?.userId ?? null,
      outcome: 'failed',
      httpMethod: meta.httpMethod ?? 'POST',
      route: meta.route ?? '/api/v1/auth/mfa/verify',
      statusCode: 401,
      correlationId: meta.correlationId,
      ip: meta.ip,
      detail: { reason: failureAudit?.reason ?? 'invalid_code' },
    });
    throw new IamError(401, 'invalid_mfa_code', 'Mã xác thực hai lớp không đúng hoặc đã hết hạn.');
  }

  const principal = await loadPrincipal(pool, verifiedUserId, {
    sessionId: createdSession.sessionId,
    mfaConfigured: true,
  });
  if (!principal) {
    throw new IamError(500, 'internal_error', 'Không thể tải thông tin tài khoản.');
  }

  const signed = await signAccessToken({
    userId: principal.userId,
    sessionId: createdSession.sessionId,
    roles: principal.roles,
    keyMaterial,
  });

  await recordAuditEvent(pool, {
    actorUserId: principal.userId,
    actorKind: 'user',
    actorLabel: principal.emailNormalized,
    action: 'auth.mfa_verified',
    targetType: 'session',
    targetId: createdSession.sessionId,
    outcome: 'success',
    httpMethod: meta.httpMethod ?? 'POST',
    route: meta.route ?? '/api/v1/auth/mfa/verify',
    statusCode: 200,
    correlationId: meta.correlationId,
    ip: meta.ip,
    detail: { method: methodUsed, roles: principal.roles },
  });

  await recordAuditEvent(pool, {
    actorUserId: principal.userId,
    actorKind: 'user',
    actorLabel: principal.emailNormalized,
    action: 'auth.login',
    targetType: 'session',
    targetId: createdSession.sessionId,
    outcome: 'success',
    httpMethod: meta.httpMethod ?? 'POST',
    route: meta.route ?? '/api/v1/auth/mfa/verify',
    statusCode: 200,
    correlationId: meta.correlationId,
    ip: meta.ip,
    detail: { roles: principal.roles, mfaMethod: methodUsed },
  });

  if (principal.adminGrants.length > 0) {
    await recordAuditEvent(pool, {
      actorUserId: principal.userId,
      actorKind: 'user',
      actorLabel: principal.emailNormalized,
      action: 'auth.admin_login',
      targetType: 'session',
      targetId: createdSession.sessionId,
      outcome: 'success',
      httpMethod: meta.httpMethod ?? 'POST',
      route: meta.route ?? '/api/v1/auth/mfa/verify',
      statusCode: 200,
      correlationId: meta.correlationId,
      ip: meta.ip,
      detail: {
        mfaMethod: methodUsed,
        adminProfiles: principal.adminGrants.map((g) => ({
          code: g.code,
          scopeType: g.scopeType,
        })),
      },
    });
  }

  return {
    accessToken: signed.token,
    expiresIn: signed.expiresIn,
    refreshToken: createdSession.refreshToken,
    user: toUserDto(principal),
  };
}

/**
 * Direct TOTP enrollment helper strictly for local ephemeral dev-local bootstrapping and tests.
 * Never exposed over HTTP.
 */
export async function enrollActiveTotpDirect(
  pool: Pool,
  mfaKeyProvider: MfaKeyProvider,
  userId: string,
): Promise<{ secretBase32: string; recoveryCodes: string[] }> {
  const keyMaterial = await mfaKeyProvider.getKey();
  const secret = new OTPAuth.Secret({ size: 20 });
  const secretBase32 = secret.base32;
  const encrypted = encryptMfaSecret(secretBase32, userId, keyMaterial);
  const recoveryCodes = generateRecoveryCodes(RECOVERY_CODE_COUNT);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `UPDATE user_mfa_factors
          SET status = 'revoked', revoked_at = now()
        WHERE user_id = $1 AND type = 'totp' AND status IN ('pending', 'active')`,
      [userId],
    );
    await client.query(
      `INSERT INTO user_mfa_factors (
         user_id, type, secret_ciphertext, secret_iv, secret_tag, key_id, status, activated_at
       )
       VALUES ($1, 'totp', $2, $3, $4, $5, 'active', now())`,
      [userId, encrypted.ciphertext, encrypted.iv, encrypted.tag, encrypted.keyId],
    );
    await client.query(`DELETE FROM user_mfa_recovery_codes WHERE user_id = $1`, [userId]);
    for (const rc of recoveryCodes) {
      await client.query(
        `INSERT INTO user_mfa_recovery_codes (user_id, code_hash) VALUES ($1, $2)`,
        [userId, hashOpaqueToken(normalizeRecoveryCode(rc))],
      );
    }
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }

  return { secretBase32, recoveryCodes };
}
