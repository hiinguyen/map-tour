import type { NextFunction, Request, Response } from 'express';

/**
 * In-memory fixed-window rate limiter keyed by client IP + bucket name.
 *
 * NOTE: Uses `req.ip` directly. Deploying behind a reverse proxy (Nginx/Caddy/Cloudflare)
 * in production requires configuring Express `trust proxy` explicitly — intentionally out of
 * scope for CR-01 (do not enable `trust proxy` here).
 */
export interface FixedWindowRateLimitOptions {
  bucket: string;
  /** Default maximum requests allowed within one window. */
  defaultMax: number;
  /** Default window duration in milliseconds. */
  defaultWindowMs: number;
  /** Optional env var name overriding `defaultMax` (positive integer). */
  maxEnvVar?: string;
  /** Optional env var name overriding `defaultWindowMs` (positive integer). */
  windowMsEnvVar?: string;
  /** Maximum distinct IP keys kept in memory per limiter instance. */
  maxKeys?: number;
  /** Optional custom 429 response writer (e.g. structured API v1 error envelope). */
  onRateLimited?: (req: Request, res: Response, retryAfterSeconds: number) => void;
}

interface WindowEntry {
  count: number;
  resetAt: number;
}

const DEFAULT_MAX_KEYS = 10_000;
const RATE_LIMIT_ERROR_MESSAGE = 'Bạn thao tác quá nhanh, vui lòng thử lại sau.';

function readPositiveIntEnv(envVar: string | undefined, fallback: number): number {
  if (!envVar) return fallback;
  const raw = process.env[envVar];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function createFixedWindowRateLimiter(options: FixedWindowRateLimitOptions) {
  const store = new Map<string, WindowEntry>();
  const maxKeys = options.maxKeys ?? DEFAULT_MAX_KEYS;
  let opsSinceSweep = 0;

  function evictExpired(now: number): void {
    for (const [key, entry] of store) {
      if (entry.resetAt <= now) {
        store.delete(key);
      }
    }
  }

  return function rateLimitMiddleware(req: Request, res: Response, next: NextFunction): void {
    const now = Date.now();
    const maxRequests = readPositiveIntEnv(options.maxEnvVar, options.defaultMax);
    const windowMs = readPositiveIntEnv(options.windowMsEnvVar, options.defaultWindowMs);

    opsSinceSweep += 1;
    if (opsSinceSweep >= 256) {
      opsSinceSweep = 0;
      evictExpired(now);
    }

    const ip = req.ip || req.socket?.remoteAddress || 'unknown';
    const key = `${options.bucket}:${ip}`;
    let entry = store.get(key);

    if (!entry || entry.resetAt <= now) {
      if (!entry && store.size >= maxKeys) {
        evictExpired(now);
        while (store.size >= maxKeys) {
          const oldestKey = store.keys().next().value;
          if (oldestKey === undefined) break;
          store.delete(oldestKey);
        }
      }
      entry = { count: 1, resetAt: now + windowMs };
      store.set(key, entry);
      next();
      return;
    }

    if (entry.count >= maxRequests) {
      const retryAfterSeconds = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSeconds));
      if (options.onRateLimited) {
        options.onRateLimited(req, res, retryAfterSeconds);
      } else {
        res.status(429).json({ error: RATE_LIMIT_ERROR_MESSAGE });
      }
      return;
    }

    entry.count += 1;
    next();
  };
}
