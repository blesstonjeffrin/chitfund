import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { pgQueryOne, pgExecute } from '../db/postgres';

export interface RateLimitRuleOptions {
  namespace: string;
  windowSeconds: number;
  maxRequests: number;
  keyParts?: (req: Request) => Array<string | number | undefined | null>;
}

/**
 * Normalizes client IP behind proxies without logging raw PII.
 */
export function getClientIp(req: Request): string {
  const raw = req.ip || req.socket.remoteAddress || 'unknown';
  return raw.replace(/^::ffff:/, '').trim() || 'unknown';
}

export function hashRateKey(raw: string): string {
  return crypto.createHash('sha256').update(raw).digest('hex').slice(0, 32);
}

/**
 * Atomically records one request against a PostgreSQL-persisted fixed window so limits hold
 * reliably across Vercel serverless instances and cold starts.
 */
export async function consumeRateLimit(params: {
  rateKey: string;
  windowSeconds: number;
  maxRequests: number;
}): Promise<{ allowed: boolean; hits: number; remaining: number; retryAfterSeconds: number }> {
  const windowSeconds = Math.max(1, Math.floor(params.windowSeconds));
  const maxRequests = Math.max(1, Math.floor(params.maxRequests));

  const row = await pgQueryOne<{ hits: number; retry_after_seconds: number }>(
    `INSERT INTO api_rate_limits (rate_key, hits, window_start, reset_at)
     VALUES ($1, 1, NOW(), NOW() + ($2 * INTERVAL '1 second'))
     ON CONFLICT (rate_key) DO UPDATE
     SET
       hits = CASE
         WHEN api_rate_limits.reset_at <= NOW() THEN 1
         ELSE api_rate_limits.hits + 1
       END,
       window_start = CASE
         WHEN api_rate_limits.reset_at <= NOW() THEN NOW()
         ELSE api_rate_limits.window_start
       END,
       reset_at = CASE
         WHEN api_rate_limits.reset_at <= NOW() THEN NOW() + ($2 * INTERVAL '1 second')
         ELSE api_rate_limits.reset_at
       END
     RETURNING
       hits,
       GREATEST(1, CEIL(EXTRACT(EPOCH FROM (reset_at - NOW()))))::int AS retry_after_seconds`,
    [params.rateKey, windowSeconds],
  );

  // Opportunistic stale window cleanup (~2% of calls) keeps the table compact.
  if (Math.random() < 0.02) {
    void pgExecute(`DELETE FROM api_rate_limits WHERE reset_at < NOW() - INTERVAL '1 hour'`).catch(
      () => {},
    );
  }

  const hits = Number(row?.hits ?? 1);
  const retryAfterSeconds = Math.max(1, Number(row?.retry_after_seconds ?? windowSeconds));
  const allowed = hits <= maxRequests;
  return {
    allowed,
    hits,
    remaining: Math.max(0, maxRequests - hits),
    retryAfterSeconds,
  };
}

/**
 * Express middleware enforcing PostgreSQL-backed rate limits with standard 429 + Retry-After.
 * Never logs raw identifiers, passwords, tokens, or file contents.
 */
export function createPgRateLimiter(rules: RateLimitRuleOptions[]) {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const ip = getClientIp(req);
      let blockedRetryAfter = 0;

      for (const rule of rules) {
        const extraParts = rule.keyParts
          ? rule.keyParts(req)
              .map((p) => String(p ?? '').trim().toLowerCase())
              .filter(Boolean)
          : [];
        const rawComposite = [rule.namespace, ip, ...extraParts].join('|');
        const rateKey = `${rule.namespace}:${hashRateKey(rawComposite)}`;
        const result = await consumeRateLimit({
          rateKey,
          windowSeconds: rule.windowSeconds,
          maxRequests: rule.maxRequests,
        });
        if (!result.allowed) {
          blockedRetryAfter = Math.max(blockedRetryAfter, result.retryAfterSeconds);
        }
      }

      if (blockedRetryAfter > 0) {
        res.setHeader('Retry-After', String(blockedRetryAfter));
        res.status(429).json({
          error: 'Too many requests. Please wait before trying again.',
          retryAfterSeconds: blockedRetryAfter,
        });
        return;
      }

      next();
    } catch (err) {
      next(err);
    }
  };
}
