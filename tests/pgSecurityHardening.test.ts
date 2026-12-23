import * as clock from '../shared/businessDate';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { getPgSslOptions, pgExecute, verifyPostgresConnection } from '../server/db/postgres';
import { SUPABASE_ROOT_2021_CA_PEM } from '../server/db/supabaseCa';
import { isOriginAllowed } from '../server/index';
import {
  assertIsolatedTestDatabase,
  resetSyntheticTestData,
  shutdownTestDbPool,
} from './helpers/pgTestHelper';

process.env.NODE_ENV = 'test';

let server: Server;
let baseUrl = '';
let superCookie = '';

async function req(
  pathname: string,
  options: RequestInit & { cookie?: string } = {},
) {
  const { cookie, ...init } = options;
  const res = await fetch(`${baseUrl}${pathname}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(cookie ? { Cookie: cookie } : {}),
      ...(init.headers || {}),
    },
  });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, headers: res.headers, setCookie: res.headers.get('set-cookie'), body };
}

beforeAll(async () => {
  assertIsolatedTestDatabase();
  await resetSyntheticTestData();
  vi.spyOn(clock, 'businessNow').mockReturnValue({ date: '2026-12-23', time: '10:00' });
  const mod = await import('../server/index');
  server = mod.app.listen(0);
  const addr = server.address() as { port: number };
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

afterAll(async () => {
  vi.restoreAllMocks();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await resetSyntheticTestData();
  await shutdownTestDbPool();
});

describe('Phase 1 Security Hardening Verification', () => {
  it('enforces verified PostgreSQL TLS with Supabase Root CA for remote URLs while keeping localhost unencrypted', async () => {
    const localSsl = getPgSslOptions(new URL('postgres://postgres@127.0.0.1:55432/alaiammanchitfund_test'));
    expect(localSsl).toBe(false);

    const remoteSsl = getPgSslOptions(
      new URL('postgresql://postgres.dxbthtswkzqzekgwyyqx@aws-0-eu-west-1.pooler.supabase.com:5432/postgres'),
    );
    expect(remoteSsl).not.toBe(false);
    if (remoteSsl !== false) {
      expect(remoteSsl.rejectUnauthorized).toBe(true);
      expect(remoteSsl.ca).toContain(SUPABASE_ROOT_2021_CA_PEM);
    }

    const health = await verifyPostgresConnection();
    expect(health.ok).toBe(true);
  });

  it('allows approved CORS origins with credentials and rejects unapproved origins without ACAO headers', async () => {
    expect(isOriginAllowed('https://chitfund-sandy.vercel.app')).toBe(true);
    expect(isOriginAllowed('https://evil.example')).toBe(false);
    expect(isOriginAllowed('null')).toBe(false);
    expect(isOriginAllowed('*')).toBe(false);

    const allowedRes = await req('/api/health', {
      headers: { Origin: 'https://chitfund-sandy.vercel.app' },
    });
    expect(allowedRes.status).toBe(200);
    expect(allowedRes.headers.get('access-control-allow-origin')).toBe('https://chitfund-sandy.vercel.app');
    expect(allowedRes.headers.get('access-control-allow-credentials')).toBe('true');

    const rejectedRes = await req('/api/health', {
      headers: { Origin: 'https://evil.example' },
    });
    expect(rejectedRes.status).toBe(403);
    expect(rejectedRes.headers.get('access-control-allow-origin')).toBeNull();
    expect(rejectedRes.headers.get('access-control-allow-credentials')).toBeNull();
  });

  it('sets HTTP security headers, removes X-Powered-By, and applies strict API no-store cache headers', async () => {
    const res = await req('/api/auth/status');
    expect(res.status).toBe(200);
    expect(res.headers.get('x-powered-by')).toBeNull();
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('x-frame-options')).toBe('SAMEORIGIN');
    expect(res.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
    expect(res.headers.get('permissions-policy')).toContain('camera=()');
    expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'self'");
    expect(res.headers.get('cache-control')).toBe('private, no-store, no-cache, must-revalidate');
    expect(res.headers.get('pragma')).toBe('no-cache');
  });

  it('validates notification IDs strictly as positive safe integers on PATCH /api/admin/notifications/:id/read', async () => {
    const setupRes = await req('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify({
        superAdmin: {
          fullName: 'Security Admin',
          username: 'secadmin',
          email: 'secadmin@example.com',
          password: 'StrongPassword#123',
        },
      }),
    });
    expect(setupRes.status).toBe(201);
    superCookie = setupRes.setCookie!.split(';')[0];

    for (const invalidId of ['abc', '0', '-5', '1.5', '99999999999999999999', '1abc']) {
      const badRes = await req(`/api/admin/notifications/${invalidId}/read`, {
        method: 'PATCH',
        cookie: superCookie,
      });
      expect(badRes.status).toBe(400);
    }

    const okRes = await req('/api/admin/notifications/1/read', {
      method: 'PATCH',
      cookie: superCookie,
    });
    expect(okRes.status).toBe(200);
  });

  it('enforces PostgreSQL-persisted rate limiting on auth login, password change, and KYC document file routes', async () => {
    await pgExecute('TRUNCATE TABLE api_rate_limits');

    // Login brute-force protection (limit 15 per identifier+IP)
    for (let i = 1; i <= 15; i++) {
      const attempt = await req('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ identifier: 'secadmin@example.com', password: 'WrongPassword!' }),
      });
      expect(attempt.status).toBe(401);
    }

    const throttledLogin = await req('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ identifier: 'secadmin@example.com', password: 'StrongPassword#123' }),
    });
    expect(throttledLogin.status).toBe(429);
    expect(Number(throttledLogin.headers.get('retry-after'))).toBeGreaterThan(0);

    // Clear rate limits so change-password & setup rate-limit checks run cleanly
    await pgExecute('TRUNCATE TABLE api_rate_limits');

    for (let i = 1; i <= 10; i++) {
      const cp = await req('/api/auth/change-password', {
        method: 'POST',
        cookie: superCookie,
        body: JSON.stringify({ currentPassword: 'Wrong', newPassword: 'NewPassword#123' }),
      });
      expect(cp.status).toBe(400);
    }
    const throttledCp = await req('/api/auth/change-password', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({ currentPassword: 'Wrong', newPassword: 'NewPassword#123' }),
    });
    expect(throttledCp.status).toBe(429);

    // Setup route limit (10 per IP)
    for (let i = 1; i <= 10; i++) {
      const setupAttempt = await req('/api/auth/setup', {
        method: 'POST',
        body: JSON.stringify({
          superAdmin: {
            fullName: 'Duplicate',
            username: 'dupadmin',
            email: 'dup@example.com',
            password: 'StrongPassword#123',
          },
        }),
      });
      expect(setupAttempt.status).toBe(409);
    }
    const throttledSetup = await req('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify({
        superAdmin: {
          fullName: 'Duplicate',
          username: 'dupadmin',
          email: 'dup@example.com',
          password: 'StrongPassword#123',
        },
      }),
    });
    expect(throttledSetup.status).toBe(429);

    // KYC file access route rate limit (60 per 5 min)
    for (let i = 1; i <= 60; i++) {
      const fileAttempt = await req('/api/kyc/documents/999/file', {
        cookie: superCookie,
      });
      expect(fileAttempt.status).toBe(403);
    }
    const throttledFile = await req('/api/kyc/documents/999/file', {
      cookie: superCookie,
    });
    expect(throttledFile.status).toBe(429);
  });
});
