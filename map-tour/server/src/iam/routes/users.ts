import cors from 'cors';
import express, { Router, type Request } from 'express';
import { pool } from '../../db.js';
import { authenticateBearer } from '../../middleware/authenticate.js';
import { isUuid } from '../../survey/surveyStorage.js';
import { recordAuditEvent } from '../audit.js';
import { requirePermission } from '../authorize.js';
import { IamError, iamErrorHandler, iamNotFoundHandler } from '../errors.js';
import { createAdminGrant, revokeAdminGrant } from '../grantService.js';
import {
  changeMyPassword,
  getMyContributions,
  updateMyProfile,
  type RequestMeta,
} from '../identityService.js';
import { defaultKeyProvider, type KeyProvider } from '../keys.js';
import { defaultMfaKeyProvider, type MfaKeyProvider } from '../mfaCrypto.js';
import {
  adminResetUserMfa,
  confirmMyTotp,
  disableMyMfa,
  getMyMfaStatus,
  regenerateMyRecoveryCodes,
  setupMyTotp,
} from '../mfaService.js';
import { toUserDto, type Principal } from '../principal.js';
import {
  listUserSessions,
  revokeAllUserSessions,
  revokeSessionById,
} from '../sessions.js';
import {
  getAdminUserDetail,
  grantBusinessRole,
  listAdminUsers,
  revokeAllAdminUserSessions,
  revokeBusinessRole,
  updateAdminUserStatus,
  updateGovOfficerJurisdiction,
} from '../userAdminService.js';
import { clearAuthCookies, getAllowedOrigins } from './cookies.js';

function getUserPrincipal(req: Request): Principal {
  if (!req.principal || req.principal.kind !== 'user') {
    throw new IamError(401, 'invalid_token', 'Yêu cầu xác thực người dùng.');
  }
  return req.principal;
}

export interface UsersRouterOptions {
  keyProvider?: KeyProvider;
  mfaKeyProvider?: MfaKeyProvider;
  mfaNow?: () => number;
  corsOrigin?: string;
}

function buildRequestMeta(req: Request, route: string): RequestMeta {
  return {
    ip: req.ip || req.socket?.remoteAddress || null,
    userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
    correlationId: req.correlationId,
    httpMethod: req.method,
    route,
  };
}

export function createUsersRouter(options?: UsersRouterOptions): Router {
  const router = Router();
  const keyProvider = options?.keyProvider ?? defaultKeyProvider;
  const mfaKeyProvider = options?.mfaKeyProvider ?? defaultMfaKeyProvider;
  const mfaNow = options?.mfaNow;
  const allowedOrigins = getAllowedOrigins(options?.corsOrigin);

  router.use(
    cors({
      origin: allowedOrigins.length === 1 ? allowedOrigins[0] : allowedOrigins,
      credentials: true,
    }),
  );
  router.use(express.json({ limit: '32kb' }));

  const requireAuth = authenticateBearer({ required: true, keyProvider, mfaKeyProvider });
  router.use(requireAuth);

  // GET /api/v1/users/me (MUST precede /:id)
  router.get('/me', (req, res) => {
    const principal = getUserPrincipal(req);
    res.json({
      user: toUserDto(principal),
      ...(principal.mfaEnrollmentRequired ? { mfaEnrollmentRequired: true } : {}),
    });
  });

  // PATCH /api/v1/users/me
  router.patch('/me', requireAuth, async (req, res, next) => {
    try {
      const body =
        typeof req.body === 'object' && req.body !== null && !Array.isArray(req.body)
          ? (req.body as Record<string, unknown>)
          : null;
      if (!body) {
        throw new IamError(400, 'invalid_input', 'Nội dung yêu cầu phải là JSON object.');
      }

      const user = await updateMyProfile(pool, getUserPrincipal(req).userId, body);
      res.json({ user });
    } catch (error) {
      next(error);
    }
  });

  // POST /api/v1/users/me/password
  router.post('/me/password', requireAuth, async (req, res, next) => {
    try {
      const body =
        typeof req.body === 'object' && req.body !== null
          ? (req.body as Record<string, unknown>)
          : {};
      const result = await changeMyPassword(
        pool,
        getUserPrincipal(req),
        {
          currentPassword: body.currentPassword,
          newPassword: body.newPassword,
        },
        buildRequestMeta(req, '/api/v1/users/me/password'),
      );
      res.json({ ok: true, revokedOtherSessions: result.revokedOtherSessions });
    } catch (error) {
      next(error);
    }
  });

  // GET /api/v1/users/me/sessions
  router.get('/me/sessions', requireAuth, async (req, res, next) => {
    try {
      const principal = getUserPrincipal(req);
      const items = await listUserSessions(pool, principal.userId, principal.sessionId);
      res.json({ items });
    } catch (error) {
      next(error);
    }
  });

  // POST /api/v1/users/me/sessions/revoke-all
  router.post('/me/sessions/revoke-all', requireAuth, async (req, res, next) => {
    try {
      const principal = getUserPrincipal(req);
      const revokedCount = await revokeAllUserSessions(pool, {
        userId: principal.userId,
        revokedBy: principal.userId,
        reason: 'revoke_all_by_user',
      });

      await recordAuditEvent(pool, {
        actorUserId: principal.userId,
        actorKind: 'user',
        actorLabel: principal.emailNormalized,
        action: 'auth.session_revoked',
        targetType: 'user',
        targetId: principal.userId,
        outcome: 'success',
        httpMethod: req.method,
        route: '/api/v1/users/me/sessions/revoke-all',
        statusCode: 200,
        correlationId: req.correlationId,
        ip: req.ip || req.socket?.remoteAddress || null,
        detail: { scope: 'all', revokedCount },
      });

      clearAuthCookies(res);
      res.json({ ok: true, revokedCount });
    } catch (error) {
      next(error);
    }
  });

  // POST /api/v1/users/me/sessions/:id/revoke
  router.post('/me/sessions/:id/revoke', requireAuth, async (req, res, next) => {
    try {
      const sessionId = req.params.id;
      if (!isUuid(sessionId)) {
        throw new IamError(400, 'invalid_session_id', 'Mã phiên đăng nhập không hợp lệ.');
      }

      const principal = getUserPrincipal(req);
      const result = await revokeSessionById(pool, {
        userId: principal.userId,
        sessionId,
        revokedBy: principal.userId,
        reason: 'revoked_by_user',
      });

      if (!result.found) {
        throw new IamError(404, 'session_not_found', 'Không tìm thấy phiên đăng nhập.');
      }

      await recordAuditEvent(pool, {
        actorUserId: principal.userId,
        actorKind: 'user',
        actorLabel: principal.emailNormalized,
        action: 'auth.session_revoked',
        targetType: 'session',
        targetId: sessionId,
        outcome: 'success',
        httpMethod: req.method,
        route: '/api/v1/users/me/sessions/:id/revoke',
        statusCode: 200,
        correlationId: req.correlationId,
        ip: req.ip || req.socket?.remoteAddress || null,
        detail: { scope: 'single', alreadyRevoked: !result.revoked },
      });

      if (principal.sessionId === sessionId) {
        clearAuthCookies(res);
      }

      res.json({ ok: true, sessionId });
    } catch (error) {
      next(error);
    }
  });

  // GET /api/v1/users/me/contributions
  router.get('/me/contributions', async (req, res, next) => {
    try {
      const items = await getMyContributions(pool, getUserPrincipal(req).userId);
      res.json({ items });
    } catch (error) {
      next(error);
    }
  });

  // =========================================================================
  // Self-Service MFA (TOTP) Management (`/api/v1/users/me/mfa*`)
  // =========================================================================

  // GET /api/v1/users/me/mfa
  router.get('/me/mfa', async (req, res, next) => {
    try {
      const status = await getMyMfaStatus(pool, getUserPrincipal(req).userId);
      res.json(status);
    } catch (error) {
      next(error);
    }
  });

  // POST /api/v1/users/me/mfa/totp/setup
  router.post('/me/mfa/totp/setup', async (req, res, next) => {
    try {
      const body =
        typeof req.body === 'object' && req.body !== null
          ? (req.body as Record<string, unknown>)
          : {};
      const result = await setupMyTotp(
        pool,
        mfaKeyProvider,
        getUserPrincipal(req),
        { currentPassword: body.currentPassword },
        buildRequestMeta(req, '/api/v1/users/me/mfa/totp/setup'),
      );
      res.locals.iamAuditRecorded = true;
      res.json(result);
    } catch (error) {
      next(error);
    }
  });

  // POST /api/v1/users/me/mfa/totp/confirm
  router.post('/me/mfa/totp/confirm', async (req, res, next) => {
    try {
      const body =
        typeof req.body === 'object' && req.body !== null
          ? (req.body as Record<string, unknown>)
          : {};
      const result = await confirmMyTotp(
        pool,
        mfaKeyProvider,
        getUserPrincipal(req),
        { code: body.code },
        buildRequestMeta(req, '/api/v1/users/me/mfa/totp/confirm'),
        mfaNow,
      );
      res.locals.iamAuditRecorded = true;
      res.json(result);
    } catch (error) {
      next(error);
    }
  });

  // POST /api/v1/users/me/mfa/recovery-codes
  router.post('/me/mfa/recovery-codes', async (req, res, next) => {
    try {
      const body =
        typeof req.body === 'object' && req.body !== null
          ? (req.body as Record<string, unknown>)
          : {};
      const result = await regenerateMyRecoveryCodes(
        pool,
        mfaKeyProvider,
        getUserPrincipal(req),
        { code: body.code },
        buildRequestMeta(req, '/api/v1/users/me/mfa/recovery-codes'),
        mfaNow,
      );
      res.locals.iamAuditRecorded = true;
      res.json(result);
    } catch (error) {
      next(error);
    }
  });

  // POST /api/v1/users/me/mfa/disable
  router.post('/me/mfa/disable', async (req, res, next) => {
    try {
      const body =
        typeof req.body === 'object' && req.body !== null
          ? (req.body as Record<string, unknown>)
          : {};
      const result = await disableMyMfa(
        pool,
        mfaKeyProvider,
        getUserPrincipal(req),
        {
          currentPassword: body.currentPassword,
          code: body.code,
        },
        buildRequestMeta(req, '/api/v1/users/me/mfa/disable'),
        mfaNow,
      );
      res.locals.iamAuditRecorded = true;
      res.json(result);
    } catch (error) {
      next(error);
    }
  });

  // =========================================================================
  // Admin User, Business Role & Admin Grant Management (UC-ADM-01/03)
  // =========================================================================
  const queryString = (value: unknown): string | undefined =>
    typeof value === 'string' ? value.trim() : undefined;

  // GET /api/v1/users
  router.get('/', requirePermission('iam_user.V'), async (req, res, next) => {
    try {
      const result = await listAdminUsers(pool, {
        q: queryString(req.query.q),
        status: queryString(req.query.status),
        role: queryString(req.query.role),
        profile: queryString(req.query.profile),
        tenantId: queryString(req.query.tenantId),
        page: queryString(req.query.page),
        pageSize: queryString(req.query.pageSize),
      });
      res.json(result);
    } catch (error) {
      next(error);
    }
  });

  // GET /api/v1/users/:id
  router.get('/:id', requirePermission('iam_user.V'), async (req, res, next) => {
    try {
      const detail = await getAdminUserDetail(pool, req.params.id);
      res.json(detail);
    } catch (error) {
      next(error);
    }
  });

  // POST /api/v1/users/:id/status
  router.post('/:id/status', requirePermission('iam_user.U'), async (req, res, next) => {
    try {
      const body =
        typeof req.body === 'object' && req.body !== null
          ? (req.body as Record<string, unknown>)
          : {};
      const user = await updateAdminUserStatus(
        pool,
        getUserPrincipal(req),
        req.params.id,
        {
          action: body.action,
          reason: body.reason,
          revision: body.revision,
        },
        buildRequestMeta(req, '/api/v1/users/:id/status'),
      );
      res.locals.iamAuditRecorded = true;
      res.json({ user });
    } catch (error) {
      next(error);
    }
  });

  // POST /api/v1/users/:id/sessions/revoke-all
  router.post('/:id/sessions/revoke-all', requirePermission('iam_user.U'), async (req, res, next) => {
    try {
      const result = await revokeAllAdminUserSessions(
        pool,
        getUserPrincipal(req),
        req.params.id,
        buildRequestMeta(req, '/api/v1/users/:id/sessions/revoke-all'),
      );
      res.locals.iamAuditRecorded = true;
      res.json({ ok: true, revokedCount: result.revokedCount });
    } catch (error) {
      next(error);
    }
  });

  // POST /api/v1/users/:id/roles
  router.post('/:id/roles', requirePermission('iam_role.U'), async (req, res, next) => {
    try {
      const body =
        typeof req.body === 'object' && req.body !== null
          ? (req.body as Record<string, unknown>)
          : {};
      const user = await grantBusinessRole(
        pool,
        getUserPrincipal(req),
        req.params.id,
        {
          role: body.role,
          villageId: body.villageId,
          villageIds: body.villageIds,
          reason: body.reason,
        },
        buildRequestMeta(req, '/api/v1/users/:id/roles'),
      );
      res.locals.iamAuditRecorded = true;
      res.status(201).json({ user });
    } catch (error) {
      next(error);
    }
  });

  // PUT /api/v1/users/:id/roles/ROLE_GOV_OFFICER/jurisdiction
  router.put(
    '/:id/roles/ROLE_GOV_OFFICER/jurisdiction',
    requirePermission('iam_role.U'),
    async (req, res, next) => {
      try {
        const body =
          typeof req.body === 'object' && req.body !== null
            ? (req.body as Record<string, unknown>)
            : {};
        const user = await updateGovOfficerJurisdiction(
          pool,
          getUserPrincipal(req),
          req.params.id,
          {
            villageIds: body.villageIds,
            reason: body.reason,
          },
          buildRequestMeta(req, '/api/v1/users/:id/roles/ROLE_GOV_OFFICER/jurisdiction'),
        );
        res.locals.iamAuditRecorded = true;
        res.json({ user });
      } catch (error) {
        next(error);
      }
    },
  );

  // POST /api/v1/users/:id/roles/:role/revoke
  router.post('/:id/roles/:role/revoke', requirePermission('iam_role.U'), async (req, res, next) => {
    try {
      const user = await revokeBusinessRole(
        pool,
        getUserPrincipal(req),
        req.params.id,
        req.params.role,
        buildRequestMeta(req, '/api/v1/users/:id/roles/:role/revoke'),
      );
      res.locals.iamAuditRecorded = true;
      res.json({ user });
    } catch (error) {
      next(error);
    }
  });

  // POST /api/v1/users/:id/admin-grants
  router.post('/:id/admin-grants', requirePermission('iam_grant.C'), async (req, res, next) => {
    try {
      const body =
        typeof req.body === 'object' && req.body !== null
          ? (req.body as Record<string, unknown>)
          : {};
      const grant = await createAdminGrant(
        pool,
        getUserPrincipal(req),
        req.params.id,
        {
          profileCode: body.profileCode,
          scopeType: body.scopeType,
          villageIds: body.villageIds,
          reason: body.reason,
        },
        buildRequestMeta(req, '/api/v1/users/:id/admin-grants'),
      );
      res.locals.iamAuditRecorded = true;
      res.status(201).json({ grant });
    } catch (error) {
      next(error);
    }
  });

  // POST /api/v1/users/:id/admin-grants/:grantId/revoke
  router.post(
    '/:id/admin-grants/:grantId/revoke',
    requirePermission('iam_grant.U'),
    async (req, res, next) => {
      try {
        const body =
          typeof req.body === 'object' && req.body !== null
            ? (req.body as Record<string, unknown>)
            : {};
        const grant = await revokeAdminGrant(
          pool,
          getUserPrincipal(req),
          req.params.id,
          req.params.grantId,
          { reason: body.reason },
          buildRequestMeta(req, '/api/v1/users/:id/admin-grants/:grantId/revoke'),
        );
        res.locals.iamAuditRecorded = true;
        res.json({ grant });
      } catch (error) {
        next(error);
      }
    },
  );

  // POST /api/v1/users/:id/mfa/reset (OWNER only — iam_user.U_admin, cannot target self)
  router.post('/:id/mfa/reset', requirePermission('iam_user.U_admin'), async (req, res, next) => {
    try {
      const body =
        typeof req.body === 'object' && req.body !== null
          ? (req.body as Record<string, unknown>)
          : {};
      const result = await adminResetUserMfa(
        pool,
        getUserPrincipal(req),
        req.params.id,
        { reason: body.reason },
        buildRequestMeta(req, '/api/v1/users/:id/mfa/reset'),
      );
      res.locals.iamAuditRecorded = true;
      res.json(result);
    } catch (error) {
      next(error);
    }
  });

  router.use(iamNotFoundHandler);
  router.use(iamErrorHandler);

  return router;
}
