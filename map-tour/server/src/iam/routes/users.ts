import cors from 'cors';
import express, { Router, type Request } from 'express';
import { pool } from '../../db.js';
import { authenticateBearer } from '../../middleware/authenticate.js';
import { isUuid } from '../../survey/surveyStorage.js';
import { recordAuditEvent } from '../audit.js';
import { IamError, iamErrorHandler, iamNotFoundHandler } from '../errors.js';
import {
  changeMyPassword,
  getMyContributions,
  updateMyProfile,
  type RequestMeta,
} from '../identityService.js';
import { defaultKeyProvider, type KeyProvider } from '../keys.js';
import { toUserDto, type Principal } from '../principal.js';
import {
  listUserSessions,
  revokeAllUserSessions,
  revokeSessionById,
} from '../sessions.js';
import { clearAuthCookies, getAllowedOrigins } from './cookies.js';

function getUserPrincipal(req: Request): Principal {
  if (!req.principal || req.principal.kind !== 'user') {
    throw new IamError(401, 'invalid_token', 'Yêu cầu xác thực người dùng.');
  }
  return req.principal;
}

export interface UsersRouterOptions {
  keyProvider?: KeyProvider;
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
  const allowedOrigins = getAllowedOrigins(options?.corsOrigin);

  router.use(
    cors({
      origin: allowedOrigins.length === 1 ? allowedOrigins[0] : allowedOrigins,
      credentials: true,
    }),
  );
  router.use(express.json({ limit: '32kb' }));

  const requireAuth = authenticateBearer({ required: true, keyProvider });

  // GET /api/v1/users/me
  router.get('/me', requireAuth, (req, res) => {
    res.json({ user: toUserDto(getUserPrincipal(req)) });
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
  router.get('/me/contributions', requireAuth, async (req, res, next) => {
    try {
      const items = await getMyContributions(pool, getUserPrincipal(req).userId);
      res.json({ items });
    } catch (error) {
      next(error);
    }
  });

  router.use(iamNotFoundHandler);
  router.use(iamErrorHandler);

  return router;
}
