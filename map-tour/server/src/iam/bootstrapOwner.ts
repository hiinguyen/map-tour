import type { Pool } from 'pg';
import { insertAuditEventStrict } from './audit.js';
import { IamError } from './errors.js';
import { normalizeAndValidateEmail } from './identityService.js';
import { assertPasswordPolicy, hashPassword } from './passwords.js';

export interface BootstrapOwnerInput {
  email: string;
  fullName: string;
  password: string;
  allowProduction?: boolean;
  nodeEnv?: string;
}

export interface BootstrapOwnerResult {
  userId: string;
  email: string;
  emailNormalized: string;
  fullName: string;
  grantId: string;
}

/**
 * Creates the initial global OWNER account, global OWNER grant, and `iam.owner_bootstrap`
 * audit event inside a single atomic transaction.
 * Refuses if an active OWNER grant already exists or if NODE_ENV=production without explicit opt-in.
 */
export async function bootstrapOwner(
  pool: Pool,
  input: BootstrapOwnerInput,
): Promise<BootstrapOwnerResult> {
  const effectiveNodeEnv = input.nodeEnv ?? process.env.NODE_ENV;
  if (effectiveNodeEnv === 'production' && !input.allowProduction) {
    throw new IamError(
      403,
      'production_confirmation_required',
      'Refusing to run Owner bootstrap in NODE_ENV=production without --i-understand-this-is-production.',
    );
  }

  const { email, emailNormalized } = normalizeAndValidateEmail(input.email);
  const fullName =
    typeof input.fullName === 'string' ? input.fullName.normalize('NFKC').trim() : '';
  if (fullName.length < 1 || fullName.length > 120) {
    throw new IamError(400, 'invalid_full_name', 'Họ tên phải dài từ 1 đến 120 ký tự.');
  }

  const validatedPassword = assertPasswordPolicy(input.password, emailNormalized);
  const passwordHash = await hashPassword(validatedPassword);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    // Serialize concurrent bootstrap attempts across connections
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('iam_owner_bootstrap'))`);

    const existingOwner = await client.query<{ id: string }>(
      `SELECT id
         FROM admin_grants
        WHERE profile_code = 'OWNER'
          AND status = 'active'
        LIMIT 1`,
    );
    if ((existingOwner.rowCount ?? 0) > 0) {
      await client.query('ROLLBACK');
      throw new IamError(
        409,
        'owner_already_exists',
        'Hệ thống đã có tài khoản OWNER đang hoạt động. Từ chối khởi tạo lại.',
      );
    }

    const userInsert = await client.query<{ id: string }>(
      `INSERT INTO users (email, email_normalized, full_name, password_hash, status)
       VALUES ($1, $2, $3, $4, 'active')
       RETURNING id`,
      [email, emailNormalized, fullName, passwordHash],
    );
    const userId = userInsert.rows[0].id;

    const grantInsert = await client.query<{ id: string }>(
      `INSERT INTO admin_grants (user_id, profile_code, scope_type, scope_village_ids, status, reason)
       VALUES ($1, 'OWNER', 'global', '{}'::uuid[], 'active', 'owner_bootstrap')
       RETURNING id`,
      [userId],
    );
    const grantId = grantInsert.rows[0].id;

    await insertAuditEventStrict(client, {
      actorUserId: userId,
      actorKind: 'system',
      actorLabel: 'bootstrap-owner',
      action: 'iam.owner_bootstrap',
      targetType: 'user',
      targetId: userId,
      outcome: 'success',
      detail: {
        emailNormalized,
        grantId,
        profileCode: 'OWNER',
        scopeType: 'global',
      },
    });

    await client.query('COMMIT');

    return {
      userId,
      email,
      emailNormalized,
      fullName,
      grantId,
    };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    if (error instanceof IamError) {
      throw error;
    }
    if (typeof error === 'object' && error !== null && (error as { code?: string }).code === '23505') {
      throw new IamError(409, 'email_already_exists', 'Email này đã tồn tại trong hệ thống.');
    }
    throw error;
  } finally {
    client.release();
  }
}
