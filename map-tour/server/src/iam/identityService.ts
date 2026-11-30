import type { Pool } from 'pg';
import { resolveRegistrationOpen } from '../env.js';
import { recordAuditEvent } from './audit.js';
import { IamError } from './errors.js';
import type { KeyProvider } from './keys.js';
import { defaultMfaKeyProvider, type MfaKeyProvider } from './mfaCrypto.js';
import {
  createMfaChallenge,
  hasActiveAdminGrants,
  hasActiveTotpFactor,
} from './mfaService.js';
import {
  assertPasswordPolicy,
  hashPassword,
  verifyDummyPassword,
  verifyPassword,
} from './passwords.js';
import { loadPrincipal, toUserDto, type Principal, type UserDto } from './principal.js';
import {
  createSession,
  revokeAllUserSessions,
  revokeSessionById,
  revokeSessionByRefreshToken,
  rotateSession,
} from './sessions.js';
import { signAccessToken } from './tokens.js';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const MAX_FAILED_LOGINS_BEFORE_LOCK = 5;
const INITIAL_LOCKOUT_MINUTES = 15;
const MAX_LOCKOUT_MINUTES = 24 * 60;

export interface RequestMeta {
  ip: string | null;
  userAgent: string | null;
  correlationId: string;
  httpMethod?: string;
  route?: string;
}

export interface AuthTokenResult {
  accessToken: string;
  expiresIn: number;
  refreshToken: string;
  user: UserDto;
  mfaEnrollmentRequired?: boolean;
}

export interface MfaChallengeResult {
  mfaRequired: true;
  challengeToken: string;
  expiresIn: number;
}

export type LoginResult = AuthTokenResult | MfaChallengeResult;

export const REGISTER_ACCEPTED_MESSAGE =
  'Đã ghi nhận yêu cầu đăng ký. Nếu thông tin hợp lệ, bạn có thể đăng nhập bằng email và mật khẩu vừa đặt.';

export interface RegisterAcceptedResult {
  status: 'accepted';
  message: string;
}

export interface MyContributionDto {
  id: string;
  formKey: string;
  title: string;
  villageName: string;
  status: string;
  submittedAt: string | null;
  updatedAt: string;
}

export function normalizeAndValidateEmail(raw: unknown): {
  email: string;
  emailNormalized: string;
} {
  if (typeof raw !== 'string') {
    throw new IamError(400, 'invalid_email', 'Email không hợp lệ.');
  }
  const email = raw.normalize('NFKC').trim();
  const emailNormalized = email.toLowerCase();
  if (
    emailNormalized.length < 3 ||
    emailNormalized.length > 254 ||
    !EMAIL_PATTERN.test(emailNormalized)
  ) {
    throw new IamError(400, 'invalid_email', 'Định dạng email không hợp lệ.');
  }
  return { email, emailNormalized };
}

function validateFullName(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new IamError(400, 'invalid_full_name', 'Họ tên không hợp lệ.');
  }
  const trimmed = raw.normalize('NFKC').trim();
  if (trimmed.length < 1 || trimmed.length > 120) {
    throw new IamError(400, 'invalid_full_name', 'Họ tên phải dài từ 1 đến 120 ký tự.');
  }
  return trimmed;
}

function validateOptionalPhone(raw: unknown): string | null {
  if (raw === undefined || raw === null || raw === '') {
    return null;
  }
  if (typeof raw !== 'string') {
    throw new IamError(400, 'invalid_phone', 'Số điện thoại không hợp lệ.');
  }
  const trimmed = raw.normalize('NFKC').trim();
  if (trimmed.length === 0) {
    return null;
  }
  if (trimmed.length > 32) {
    throw new IamError(400, 'invalid_phone', 'Số điện thoại không được vượt quá 32 ký tự.');
  }
  return trimmed;
}

export function computeLockoutMinutes(failedCount: number): number | null {
  if (failedCount < MAX_FAILED_LOGINS_BEFORE_LOCK) {
    return null;
  }
  const exponent = Math.min(failedCount - MAX_FAILED_LOGINS_BEFORE_LOCK, 10);
  return Math.min(MAX_LOCKOUT_MINUTES, INITIAL_LOCKOUT_MINUTES * 2 ** exponent);
}

export async function registerUser(
  pool: Pool,
  keyProvider: KeyProvider,
  input: {
    accountType?: unknown;
    email?: unknown;
    password?: unknown;
    fullName?: unknown;
    phone?: unknown;
    villageSlug?: unknown;
  },
  meta: RequestMeta,
): Promise<RegisterAcceptedResult> {
  // Ensure JWT signing key is available before mutating DB (503 auth_not_configured if absent)
  await keyProvider.getKeyMaterial();

  const registrationOpen = resolveRegistrationOpen(
    process.env.AUTH_REGISTRATION_OPEN,
    process.env.NODE_ENV,
  );
  if (!registrationOpen) {
    throw new IamError(403, 'registration_closed', 'Chức năng đăng ký tài khoản đang tạm đóng.');
  }

  if (input.accountType !== 'tourist' && input.accountType !== 'resident') {
    throw new IamError(
      400,
      'invalid_account_type',
      'Loại tài khoản tự đăng ký chỉ hỗ trợ "tourist" hoặc "resident".',
    );
  }
  const accountType = input.accountType;
  const { email, emailNormalized } = normalizeAndValidateEmail(input.email);
  const fullName = validateFullName(input.fullName);
  const phone = validateOptionalPhone(input.phone);
  const password = assertPasswordPolicy(input.password, emailNormalized);

  let villageId: string | null = null;
  if (accountType === 'resident') {
    if (typeof input.villageSlug !== 'string' || input.villageSlug.trim().length === 0) {
      throw new IamError(
        400,
        'invalid_village',
        'Tài khoản người dân phải chọn làng nghề (villageSlug).',
      );
    }
    const villageRes = await pool.query<{ id: string }>(
      `SELECT id FROM villages WHERE slug = $1 LIMIT 1`,
      [input.villageSlug.trim()],
    );
    if (villageRes.rowCount === 0) {
      throw new IamError(400, 'invalid_village', 'Không tìm thấy làng nghề theo villageSlug.');
    }
    villageId = villageRes.rows[0].id;
  }

  // Always run Argon2id in both new and duplicate paths to keep response timing uniform (IAM-OI-02).
  const passwordHash = await hashPassword(password);
  const roleCode = accountType === 'resident' ? 'ROLE_RESIDENT' : 'ROLE_TOURIST';

  const client = await pool.connect();
  let createdUserId: string | null = null;
  let existingUserId: string | null = null;
  try {
    await client.query('BEGIN');
    const userInsert = await client.query<{ id: string }>(
      `INSERT INTO users (email, email_normalized, full_name, phone, password_hash, status)
       VALUES ($1, $2, $3, $4, $5, 'active')
       ON CONFLICT (email_normalized) DO NOTHING
       RETURNING id`,
      [email, emailNormalized, fullName, phone, passwordHash],
    );

    if ((userInsert.rowCount ?? 0) > 0) {
      createdUserId = userInsert.rows[0].id;
      await client.query(
        `INSERT INTO user_roles (user_id, role_code, village_id, verification, status)
         VALUES ($1, $2, $3, 'self_declared', 'active')`,
        [createdUserId, roleCode, villageId],
      );
    } else {
      const existingRes = await client.query<{ id: string }>(
        `SELECT id FROM users WHERE email_normalized = $1 LIMIT 1`,
        [emailNormalized],
      );
      existingUserId = existingRes.rows[0]?.id ?? null;
    }

    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }

  if (createdUserId) {
    await recordAuditEvent(pool, {
      actorUserId: createdUserId,
      actorKind: 'user',
      actorLabel: emailNormalized,
      action: 'auth.register',
      targetType: 'user',
      targetId: createdUserId,
      outcome: 'success',
      httpMethod: meta.httpMethod ?? 'POST',
      route: meta.route ?? '/api/v1/auth/register',
      statusCode: 202,
      correlationId: meta.correlationId,
      ip: meta.ip,
      detail: { accountType, roleCode, ...(villageId ? { villageId } : {}) },
    });
  } else {
    await recordAuditEvent(pool, {
      actorUserId: null,
      actorKind: 'anonymous',
      actorLabel: null,
      action: 'auth.register_duplicate',
      targetType: 'user',
      targetId: existingUserId,
      outcome: 'denied',
      httpMethod: meta.httpMethod ?? 'POST',
      route: meta.route ?? '/api/v1/auth/register',
      statusCode: 202,
      correlationId: meta.correlationId,
      ip: meta.ip,
      detail: { emailNormalized, accountType },
    });
  }

  return {
    status: 'accepted',
    message: REGISTER_ACCEPTED_MESSAGE,
  };
}

interface LoginUserRow {
  id: string;
  email: string;
  email_normalized: string;
  password_hash: string;
  status: 'active' | 'locked' | 'deactivated';
  failed_login_count: number;
  locked_until: Date | null;
}

export async function loginUser(
  pool: Pool,
  keyProvider: KeyProvider,
  input: { email?: unknown; password?: unknown },
  meta: RequestMeta,
  mfaKeyProvider: MfaKeyProvider = defaultMfaKeyProvider,
  mfaNow: () => number = () => Date.now(),
): Promise<LoginResult> {
  const keyMaterial = await keyProvider.getKeyMaterial();

  if (
    typeof input.email !== 'string' ||
    input.email.trim().length === 0 ||
    typeof input.password !== 'string' ||
    input.password.length === 0
  ) {
    throw new IamError(400, 'invalid_input', 'Vui lòng nhập đầy đủ email và mật khẩu.');
  }

  const emailNormalized = input.email.normalize('NFKC').trim().toLowerCase();
  const password = input.password;

  const userRes = await pool.query<LoginUserRow>(
    `SELECT id, email, email_normalized, password_hash, status, failed_login_count, locked_until
       FROM users
      WHERE email_normalized = $1`,
    [emailNormalized],
  );

  if (userRes.rowCount === 0) {
    await verifyDummyPassword(password);
    await recordAuditEvent(pool, {
      actorUserId: null,
      actorKind: 'anonymous',
      actorLabel: null,
      action: 'auth.login_failed',
      targetType: 'user',
      targetId: null,
      outcome: 'failed',
      httpMethod: meta.httpMethod ?? 'POST',
      route: meta.route ?? '/api/v1/auth/login',
      statusCode: 401,
      correlationId: meta.correlationId,
      ip: meta.ip,
      detail: { emailNormalized, reason: 'unknown_email' },
    });
    throw new IamError(401, 'invalid_credentials', 'Email hoặc mật khẩu không đúng.');
  }

  const user = userRes.rows[0];

  // Temporary brute-force lockout: perform dummy verify and return generic 401 invalid_credentials
  if (user.locked_until && new Date(user.locked_until).getTime() > Date.now()) {
    await verifyDummyPassword(password);
    await recordAuditEvent(pool, {
      actorUserId: null,
      actorKind: 'anonymous',
      actorLabel: null,
      action: 'auth.login_failed',
      targetType: 'user',
      targetId: user.id,
      outcome: 'denied',
      httpMethod: meta.httpMethod ?? 'POST',
      route: meta.route ?? '/api/v1/auth/login',
      statusCode: 401,
      correlationId: meta.correlationId,
      ip: meta.ip,
      detail: { emailNormalized: user.email_normalized, reason: 'temporarily_locked' },
    });
    throw new IamError(401, 'invalid_credentials', 'Email hoặc mật khẩu không đúng.');
  }

  const passwordValid = await verifyPassword(user.password_hash, password);
  if (!passwordValid) {
    // Atomic increment + exponential backoff lockout in a single UPDATE to prevent concurrent under-counting.
    const lockUpdateRes = await pool.query<{
      failed_login_count: number;
      locked_until: Date | null;
    }>(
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
        WHERE id = $1
       RETURNING failed_login_count, locked_until`,
      [user.id, MAX_FAILED_LOGINS_BEFORE_LOCK, INITIAL_LOCKOUT_MINUTES, MAX_LOCKOUT_MINUTES],
    );

    const nextFailedCount = lockUpdateRes.rows[0]?.failed_login_count ?? user.failed_login_count + 1;
    const lockMinutes = computeLockoutMinutes(nextFailedCount);

    await recordAuditEvent(pool, {
      actorUserId: null,
      actorKind: 'anonymous',
      actorLabel: null,
      action: 'auth.login_failed',
      targetType: 'user',
      targetId: user.id,
      outcome: 'failed',
      httpMethod: meta.httpMethod ?? 'POST',
      route: meta.route ?? '/api/v1/auth/login',
      statusCode: 401,
      correlationId: meta.correlationId,
      ip: meta.ip,
      detail: {
        emailNormalized: user.email_normalized,
        reason: 'wrong_password',
        failedLoginCount: nextFailedCount,
        ...(lockMinutes ? { lockMinutes } : {}),
      },
    });
    throw new IamError(401, 'invalid_credentials', 'Email hoặc mật khẩu không đúng.');
  }

  // Password is valid — now check admin-imposed account status (AUTHENTICATION §6: 403 only after correct password)
  if (user.status === 'locked') {
    await recordAuditEvent(pool, {
      actorUserId: null,
      actorKind: 'anonymous',
      actorLabel: null,
      action: 'auth.login_failed',
      targetType: 'user',
      targetId: user.id,
      outcome: 'denied',
      httpMethod: meta.httpMethod ?? 'POST',
      route: meta.route ?? '/api/v1/auth/login',
      statusCode: 403,
      correlationId: meta.correlationId,
      ip: meta.ip,
      detail: { emailNormalized: user.email_normalized, reason: 'account_locked' },
    });
    throw new IamError(403, 'account_locked', 'Tài khoản đã bị quản trị viên khoá.');
  }

  if (user.status === 'deactivated') {
    await recordAuditEvent(pool, {
      actorUserId: null,
      actorKind: 'anonymous',
      actorLabel: null,
      action: 'auth.login_failed',
      targetType: 'user',
      targetId: user.id,
      outcome: 'denied',
      httpMethod: meta.httpMethod ?? 'POST',
      route: meta.route ?? '/api/v1/auth/login',
      statusCode: 403,
      correlationId: meta.correlationId,
      ip: meta.ip,
      detail: { emailNormalized: user.email_normalized, reason: 'account_deactivated' },
    });
    throw new IamError(403, 'account_deactivated', 'Tài khoản đã bị vô hiệu hoá.');
  }

  // Check if user has an ACTIVE TOTP factor => require MFA challenge before creating any session/tokens
  const hasTotp = await hasActiveTotpFactor(pool, user.id);
  if (hasTotp) {
    // Fail closed if MFA encryption key is missing (503 mfa_not_configured)
    await mfaKeyProvider.getKey();
    const challenge = await createMfaChallenge(pool, user.id, meta.ip, mfaNow);
    await recordAuditEvent(pool, {
      actorUserId: user.id,
      actorKind: 'user',
      actorLabel: user.email_normalized,
      action: 'auth.mfa_challenge_issued',
      targetType: 'user',
      targetId: user.id,
      outcome: 'success',
      httpMethod: meta.httpMethod ?? 'POST',
      route: meta.route ?? '/api/v1/auth/login',
      statusCode: 200,
      correlationId: meta.correlationId,
      ip: meta.ip,
    });
    return {
      mfaRequired: true,
      challengeToken: challenge.challengeToken,
      expiresIn: challenge.expiresIn,
    };
  }

  await pool.query(
    `UPDATE users
        SET failed_login_count = 0,
            locked_until = NULL,
            last_login_at = now()
      WHERE id = $1`,
    [user.id],
  );

  const isPrivileged = await hasActiveAdminGrants(pool, user.id);
  const mfaConfigured = await mfaKeyProvider.isConfigured();

  const session = await createSession(pool, {
    userId: user.id,
    ip: meta.ip,
    userAgent: meta.userAgent,
    privileged: isPrivileged,
    mfaVerifiedAt: null,
  });

  const principal = await loadPrincipal(pool, user.id, {
    sessionId: session.sessionId,
    mfaConfigured,
  });
  if (!principal) {
    throw new IamError(500, 'internal_error', 'Không thể tải thông tin tài khoản.');
  }

  const signed = await signAccessToken({
    userId: principal.userId,
    sessionId: session.sessionId,
    roles: principal.roles,
    keyMaterial,
  });

  await recordAuditEvent(pool, {
    actorUserId: principal.userId,
    actorKind: 'user',
    actorLabel: principal.emailNormalized,
    action: 'auth.login',
    targetType: 'session',
    targetId: session.sessionId,
    outcome: 'success',
    httpMethod: meta.httpMethod ?? 'POST',
    route: meta.route ?? '/api/v1/auth/login',
    statusCode: 200,
    correlationId: meta.correlationId,
    ip: meta.ip,
    detail: {
      roles: principal.roles,
      ...(principal.mfaEnrollmentRequired ? { mfaEnrollmentRequired: true } : {}),
    },
  });

  if (principal.adminGrants.length > 0) {
    await recordAuditEvent(pool, {
      actorUserId: principal.userId,
      actorKind: 'user',
      actorLabel: principal.emailNormalized,
      action: 'auth.admin_login',
      targetType: 'session',
      targetId: session.sessionId,
      outcome: 'success',
      httpMethod: meta.httpMethod ?? 'POST',
      route: meta.route ?? '/api/v1/auth/login',
      statusCode: 200,
      correlationId: meta.correlationId,
      ip: meta.ip,
      detail: {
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
    refreshToken: session.refreshToken,
    user: toUserDto(principal),
    ...(principal.mfaEnrollmentRequired ? { mfaEnrollmentRequired: true } : {}),
  };
}

export async function refreshUserSession(
  pool: Pool,
  keyProvider: KeyProvider,
  refreshToken: string,
  meta: RequestMeta,
  mfaKeyProvider: MfaKeyProvider = defaultMfaKeyProvider,
): Promise<AuthTokenResult> {
  const keyMaterial = await keyProvider.getKeyMaterial();

  const rotated = await rotateSession(pool, {
    refreshToken,
    ip: meta.ip,
    userAgent: meta.userAgent,
    correlationId: meta.correlationId,
  });

  if (rotated.status === 'reuse_detected') {
    await recordAuditEvent(pool, {
      actorUserId: rotated.userId,
      actorKind: 'user',
      actorLabel: rotated.userId,
      action: 'auth.refresh_reuse',
      targetType: 'session_family',
      targetId: rotated.familyId,
      outcome: 'denied',
      httpMethod: meta.httpMethod ?? 'POST',
      route: meta.route ?? '/api/v1/auth/refresh',
      statusCode: 401,
      correlationId: meta.correlationId,
      ip: meta.ip,
      detail: { familyId: rotated.familyId, actionTaken: 'family_revoked' },
    });
    throw new IamError(
      401,
      'session_revoked',
      'Phát hiện sử dụng lại refresh token. Toàn bộ chuỗi phiên đã bị thu hồi.',
    );
  }

  const sessionId = rotated.sessionId!;
  const mfaConfigured = await mfaKeyProvider.isConfigured();
  const principal = await loadPrincipal(pool, rotated.userId, {
    sessionId,
    mfaConfigured,
  });
  if (!principal || principal.status !== 'active') {
    throw new IamError(401, 'session_revoked', 'Tài khoản không còn hoạt động.');
  }

  const signed = await signAccessToken({
    userId: principal.userId,
    sessionId,
    roles: principal.roles,
    keyMaterial,
  });

  return {
    accessToken: signed.token,
    expiresIn: signed.expiresIn,
    refreshToken: rotated.refreshToken!,
    user: toUserDto(principal),
    ...(principal.mfaEnrollmentRequired ? { mfaEnrollmentRequired: true } : {}),
  };
}

export async function logoutUser(
  pool: Pool,
  input: {
    refreshToken?: string;
    principal?: Principal;
  },
  meta: RequestMeta,
): Promise<void> {
  let actorUserId: string | null = input.principal?.userId ?? null;
  let actorLabel = input.principal?.emailNormalized ?? 'anonymous';
  let revokedSessionId: string | null = null;

  if (input.refreshToken) {
    const revoked = await revokeSessionByRefreshToken(pool, {
      refreshToken: input.refreshToken,
      revokedBy: actorUserId,
      reason: 'logout',
    });
    if (revoked) {
      revokedSessionId = revoked.sessionId;
      if (!actorUserId) {
        actorUserId = revoked.userId;
        actorLabel = revoked.userId;
      }
    }
  }

  if (!revokedSessionId && input.principal?.sessionId) {
    const res = await revokeSessionById(pool, {
      userId: input.principal.userId,
      sessionId: input.principal.sessionId,
      revokedBy: input.principal.userId,
      reason: 'logout',
    });
    if (res.revoked) {
      revokedSessionId = input.principal.sessionId;
    }
  }

  await recordAuditEvent(pool, {
    actorUserId,
    actorKind: actorUserId ? 'user' : 'anonymous',
    actorLabel,
    action: 'auth.logout',
    targetType: 'session',
    targetId: revokedSessionId,
    outcome: 'success',
    httpMethod: meta.httpMethod ?? 'POST',
    route: meta.route ?? '/api/v1/auth/logout',
    statusCode: 200,
    correlationId: meta.correlationId,
    ip: meta.ip,
  });
}

export async function updateMyProfile(
  pool: Pool,
  userId: string,
  input: Record<string, unknown>,
): Promise<UserDto> {
  if ('email' in input && input.email !== undefined) {
    throw new IamError(
      400,
      'email_change_not_supported',
      'Thay đổi địa chỉ email chưa được hỗ trợ.',
    );
  }

  const allowedKeys = new Set(['fullName', 'phone']);
  for (const key of Object.keys(input)) {
    if (!allowedKeys.has(key)) {
      throw new IamError(400, 'invalid_field', `Không được phép cập nhật trường "${key}".`, {
        field: key,
      });
    }
  }

  const sets: string[] = [];
  const params: unknown[] = [userId];
  let idx = 2;

  if ('fullName' in input) {
    const fullName = validateFullName(input.fullName);
    sets.push(`full_name = $${idx}`);
    params.push(fullName);
    idx += 1;
  }

  if ('phone' in input) {
    const phone = validateOptionalPhone(input.phone);
    sets.push(`phone = $${idx}`);
    params.push(phone);
    idx += 1;
  }

  if (sets.length === 0) {
    throw new IamError(400, 'invalid_input', 'Cần cung cấp ít nhất một trường hợp lệ để cập nhật.');
  }

  sets.push('revision = revision + 1');

  await pool.query(`UPDATE users SET ${sets.join(', ')} WHERE id = $1`, params);

  const updated = await loadPrincipal(pool, userId);
  if (!updated) {
    throw new IamError(404, 'not_found', 'Không tìm thấy tài khoản.');
  }
  return toUserDto(updated);
}

export async function changeMyPassword(
  pool: Pool,
  principal: Principal,
  input: { currentPassword?: unknown; newPassword?: unknown },
  meta: RequestMeta,
): Promise<{ revokedOtherSessions: number }> {
  if (typeof input.currentPassword !== 'string' || input.currentPassword.length === 0) {
    throw new IamError(400, 'invalid_input', 'Vui lòng nhập mật khẩu hiện tại.');
  }

  const userRes = await pool.query<{ password_hash: string; email_normalized: string }>(
    `SELECT password_hash, email_normalized FROM users WHERE id = $1`,
    [principal.userId],
  );
  if (userRes.rowCount === 0) {
    throw new IamError(404, 'not_found', 'Không tìm thấy tài khoản.');
  }

  const currentOk = await verifyPassword(userRes.rows[0].password_hash, input.currentPassword);
  if (!currentOk) {
    throw new IamError(401, 'invalid_credentials', 'Mật khẩu hiện tại không đúng.');
  }

  const validatedNewPassword = assertPasswordPolicy(
    input.newPassword,
    userRes.rows[0].email_normalized,
  );
  const newHash = await hashPassword(validatedNewPassword);

  const client = await pool.connect();
  let revokedOtherSessions = 0;
  try {
    await client.query('BEGIN');
    await client.query(
      `UPDATE users
          SET password_hash = $2,
              password_changed_at = now(),
              revision = revision + 1
        WHERE id = $1`,
      [principal.userId, newHash],
    );
    revokedOtherSessions = await revokeAllUserSessions(client, {
      userId: principal.userId,
      exceptSessionId: principal.sessionId,
      revokedBy: principal.userId,
      reason: 'password_changed',
    });
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }

  await recordAuditEvent(pool, {
    actorUserId: principal.userId,
    actorKind: 'user',
    actorLabel: principal.emailNormalized,
    action: 'auth.password_changed',
    targetType: 'user',
    targetId: principal.userId,
    outcome: 'success',
    httpMethod: meta.httpMethod ?? 'POST',
    route: meta.route ?? '/api/v1/users/me/password',
    statusCode: 200,
    correlationId: meta.correlationId,
    ip: meta.ip,
    detail: { revokedOtherSessions },
  });

  return { revokedOtherSessions };
}

export async function getMyContributions(
  pool: Pool,
  userId: string,
): Promise<MyContributionDto[]> {
  const res = await pool.query<{
    id: string;
    form_key: string;
    title: string;
    village_name: string;
    status: string;
    submitted_at: Date | null;
    updated_at: Date;
  }>(
    `SELECT sr.id,
            sr.form_key,
            sr.title,
            v.name AS village_name,
            sr.status,
            sr.submitted_at,
            sr.updated_at
       FROM survey_records sr
       JOIN villages v ON v.id = sr.village_id
      WHERE sr.contributor_user_id = $1
      ORDER BY sr.updated_at DESC, sr.created_at DESC`,
    [userId],
  );

  return res.rows.map((row) => ({
    id: row.id,
    formKey: row.form_key,
    title: row.title,
    villageName: row.village_name,
    status: row.status,
    submittedAt: row.submitted_at ? new Date(row.submitted_at).toISOString() : null,
    updatedAt: new Date(row.updated_at).toISOString(),
  }));
}
