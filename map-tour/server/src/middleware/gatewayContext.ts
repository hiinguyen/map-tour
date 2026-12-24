import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import type { RequestScope } from '../iam/authorize.js';
import type { AuthPrincipal } from '../iam/principal.js';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      correlationId: string;
      principal?: AuthPrincipal;
      scope?: RequestScope;
    }
  }
}

const UUID_EXACT_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const FORBIDDEN_IDENTITY_HEADERS = new Set([
  'x-user-id',
  'x-tenant-id',
  'x-user-roles',
]);

/**
 * Gateway-equivalent boundary middleware mounted FIRST in createApp:
 * 1. Strips spoofed client identity headers (`x-user-id`, `x-tenant-id`, `x-user-roles`).
 * 2. Establishes a safe UUID `req.correlationId` (accepting inbound `X-Correlation-Id` ONLY
 *    when it is a valid UUID) and echoes it on the `X-Correlation-Id` response header.
 */
export function gatewayContext(req: Request, res: Response, next: NextFunction): void {
  for (const headerName of Object.keys(req.headers)) {
    if (FORBIDDEN_IDENTITY_HEADERS.has(headerName.toLowerCase())) {
      delete req.headers[headerName];
    }
  }

  const rawCorrelation = req.headers['x-correlation-id'];
  const correlationId =
    typeof rawCorrelation === 'string' && UUID_EXACT_REGEX.test(rawCorrelation)
      ? rawCorrelation
      : crypto.randomUUID();

  req.correlationId = correlationId;
  res.setHeader('X-Correlation-Id', correlationId);

  next();
}
