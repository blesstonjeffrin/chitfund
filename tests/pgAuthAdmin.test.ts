import type { Server } from 'node:http';
import express from 'express';
import cookieParser from 'cookie-parser';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { authRouter } from '../server/routes/authRoutes';
import { adminRouter } from '../server/routes/adminRoutes';
import {
  createSessionToken,
  getSessionSecret,
  isLocalDevPreviewAllowed,
  verifyPassword,
  verifySessionToken,
} from '../server/security/auth';
import { isPoolExhaustedError, resolvePoolConnectionUrl } from '../server/db/postgres';
import { computeMissingMandatoryKycDocs } from '../server/services/kycService';
import {
  apiReq,
  assertIsolatedTestDatabase,
  resetSyntheticTestData,
  shutdownTestDbPool,
} from './helpers/pgTestHelper';

function buildAuthAdminApp() {
  const testApp = express();
  testApp.use(express.json());
  testApp.use(cookieParser());
  testApp.use('/api/auth', authRouter);
  testApp.use('/api/admin', adminRouter);
  return testApp;
}

describe('Phase 6B.2 PostgreSQL Auth, Session, RBAC & Admin Routes', () => {
  let server: Server;
  let baseUrl = '';

  beforeAll(() => {
    assertIsolatedTestDatabase();
    server = buildAuthAdminApp().listen(0);
    const addr = server.address() as { port: number };
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  beforeEach(async () => {
    await resetSyntheticTestData();
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await resetSyntheticTestData();
    await shutdownTestDbPool();
  });

  it('enforces production SESSION_SECRET fail-closed and blocks X-Dev-Preview in test/prod', () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevSessionSecret = process.env.SESSION_SECRET;
    const prevVercel = process.env.VERCEL;

    try {
      expect(isLocalDevPreviewAllowed()).toBe(false);

      process.env.NODE_ENV = 'production';
      delete process.env.SESSION_SECRET;
      expect(() => getSessionSecret()).toThrow(/SESSION_SECRET must be configured/i);
      expect(isLocalDevPreviewAllowed()).toBe(false);

      process.env.NODE_ENV = 'development';
      process.env.VERCEL = '1';
      expect(() => getSessionSecret()).toThrow(/SESSION_SECRET must be configured/i);
      expect(isLocalDevPreviewAllowed()).toBe(false);
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
      if (prevSessionSecret !== undefined) process.env.SESSION_SECRET = prevSessionSecret;
      else delete process.env.SESSION_SECRET;
      if (prevVercel !== undefined) process.env.VERCEL = prevVercel;
      else delete process.env.VERCEL;
    }
  });

  it('supports initial setup, scrypt login, cookie session, expiry, logout, and RBAC', async () => {
    const statusBefore = await apiReq(baseUrl, '/api/auth/status');
    expect(statusBefore.status).toBe(200);
    expect(statusBefore.body.needsInitialSetup).toBe(true);

    // X-Dev-Preview cannot bypass auth
    const previewAttempt = await apiReq(baseUrl, '/api/auth/me', {
      headers: { 'X-Dev-Preview': '1' },
    });
    expect(previewAttempt.status).toBe(401);

    const setupRes = await apiReq(baseUrl, '/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify({
        superAdmin: {
          fullName: 'Synthetic Super Admin',
          username: 'syn_super',
          email: 'syn_super@example.test',
          password: 'StrongPassword#123',
        },
        secondAdmin: {
          fullName: 'Synthetic Desk Admin',
          username: 'syn_admin',
          email: 'syn_admin@example.test',
          password: 'AdminPassword#123',
        },
      }),
    });
    expect(setupRes.status).toBe(201);
    expect(setupRes.body.user.roleName).toBe('SUPER_ADMIN');
    expect(setupRes.setCookie).toContain('chitflow_session=');

    // Duplicate setup blocked
    const dupSetup = await apiReq(baseUrl, '/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify({
        superAdmin: {
          fullName: 'Another Admin',
          username: 'syn_other',
          email: 'syn_other@example.test',
          password: 'StrongPassword#123',
        },
      }),
    });
    expect(dupSetup.status).toBe(409);

    // Wrong password rejected
    const badLogin = await apiReq(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ identifier: 'syn_admin', password: 'WrongPassword!' }),
    });
    expect(badLogin.status).toBe(401);

    // Invalid username rejected safely without 500
    const missingLogin = await apiReq(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ identifier: 'does_not_exist_999', password: 'AdminPassword#123' }),
    });
    expect(missingLogin.status).toBe(401);
    expect(missingLogin.body.error).toBe('Invalid credentials.');

    // Regular Admin login via synthetic cookie
    const adminLogin = await apiReq(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ identifier: 'syn_admin', password: 'AdminPassword#123' }),
    });
    expect(adminLogin.status).toBe(200);
    expect(adminLogin.body.user.roleName).toBe('ADMIN');
    const adminCookie = adminLogin.setCookie!.split(';')[0];

    const meRes = await apiReq(baseUrl, '/api/auth/me', { cookie: adminCookie });
    expect(meRes.status).toBe(200);
    expect(meRes.body.user.username).toBe('syn_admin');

    // Regular Admin lacks users.manage -> 403 Forbidden
    const forbiddenUsers = await apiReq(baseUrl, '/api/admin/users', { cookie: adminCookie });
    expect(forbiddenUsers.status).toBe(403);

    // Expired session rejected cleanly
    const expiredToken = createSessionToken(adminLogin.body.user.id, -5_000);
    expect(verifySessionToken(expiredToken)).toBeNull();
    const expiredReq = await apiReq(baseUrl, '/api/auth/me', {
      headers: { Authorization: `Bearer ${expiredToken}` },
    });
    expect(expiredReq.status).toBe(401);

    // Logout clears session cookie
    const logoutRes = await apiReq(baseUrl, '/api/auth/logout', {
      method: 'POST',
      cookie: adminCookie,
    });
    expect(logoutRes.status).toBe(200);
    expect(logoutRes.setCookie).toContain('chitflow_session=;');
  });

  it('manages users, role permissions JSON strings, audit logs, and company settings in PostgreSQL', async () => {
    const setupRes = await apiReq(baseUrl, '/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify({
        superAdmin: {
          fullName: 'Synthetic Root',
          username: 'root_test',
          email: 'root@example.test',
          password: 'RootPassword#123',
        },
      }),
    });
    const superCookie = setupRes.setCookie!.split(';')[0];

    const usersList = await apiReq(baseUrl, '/api/admin/users', { cookie: superCookie });
    expect(usersList.status).toBe(200);
    expect(usersList.body.users).toHaveLength(1);
    const adminRole = usersList.body.roles.find((r: { name: string }) => r.name === 'ADMIN');
    expect(adminRole).toBeTruthy();
    expect(typeof adminRole.permissions_json).toBe('string');
    expect(Array.isArray(adminRole.permissions)).toBe(true);

    // Create second user + update permissions + deactivate
    const createdUser = await apiReq(baseUrl, '/api/admin/users', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        fullName: 'Staff User',
        username: 'staff_one',
        email: 'staff@example.test',
        password: 'StaffPassword#123',
        roleId: adminRole.id,
      }),
    });
    expect(createdUser.status).toBe(201);

    const statusUpdate = await apiReq(baseUrl, `/api/admin/users/${createdUser.body.id}/status`, {
      method: 'PATCH',
      cookie: superCookie,
      body: JSON.stringify({ isActive: false }),
    });
    expect(statusUpdate.status).toBe(200);

    // Deactivated user login denied (403)
    const deactivatedLogin = await apiReq(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ identifier: 'staff_one', password: 'StaffPassword#123' }),
    });
    expect(deactivatedLogin.status).toBe(403);

    // Update Admin role permissions
    const permUpdate = await apiReq(baseUrl, `/api/admin/roles/${adminRole.id}/permissions`, {
      method: 'PUT',
      cookie: superCookie,
      body: JSON.stringify({ permissions: ['customers.view', 'receipts.view'] }),
    });
    expect(permUpdate.status).toBe(200);

    // Audit logs serialize details_json as string for frontend compatibility
    const auditRes = await apiReq(baseUrl, '/api/admin/audit-logs', { cookie: superCookie });
    expect(auditRes.status).toBe(200);
    expect(auditRes.body.logs.length).toBeGreaterThanOrEqual(4);
    expect(typeof auditRes.body.logs[0].details_json).toBe('string');

    // Settings preserves client_confirmations_json string format
    const getSettings = await apiReq(baseUrl, '/api/admin/settings', { cookie: superCookie });
    expect(getSettings.status).toBe(200);
    expect(typeof getSettings.body.settings.client_confirmations_json).toBe('string');

    const putSettings = await apiReq(baseUrl, '/api/admin/settings', {
      method: 'PUT',
      cookie: superCookie,
      body: JSON.stringify({
        companyName: 'Alai Amman Synthetic Test Co',
        address: 'Synthetic Test Address',
        phone: '9000000099',
        email: 'test@alaiamman.example',
        dateFormat: 'DD/MM/YYYY',
        receiptPrefix: 'AA',
        receiptFooterNote: 'Synthetic receipt note',
        defaultMemberCount: 20,
        defaultRoundingPolicy: 'FLOOR',
        defaultCommissionBps: 300,
        defaultMaxBidBps: 4500,
        enforceUniqueFixedWithdrawalMonth: true,
        winnerReceivesDividend: true,
        allowDuplicateBidWinners: false,
        allowWithdrawalMonthChanges: false,
        gstEnabled: false,
        gstRateBps: 0,
        lateFeeEnabled: false,
        lateFeeDescription: 'None',
        clientConfirmationsJson: JSON.stringify({ testRule: { confirmed: true, note: 'ok' } }),
      }),
    });
    expect(putSettings.status).toBe(200);
    expect(putSettings.body.settings.company_name).toBe('Alai Amman Synthetic Test Co');
    expect(typeof putSettings.body.settings.client_confirmations_json).toBe('string');
  });

  it('hardens password verification, detects Supavisor EMAXCONNSESSION pool exhaustion, and batches mandatory KYC doc checks', () => {
    expect(verifyPassword('', 'abc:def')).toBe(false);
    expect(verifyPassword('SomePass#123', '')).toBe(false);
    expect(verifyPassword('SomePass#123', 'malformed_hash_without_colon')).toBe(false);
    expect(verifyPassword('SomePass#123', 'salt_only:not_hex_zz')).toBe(false);

    expect(
      isPoolExhaustedError({
        code: 'XX000',
        message: '(EMAXCONNSESSION) max clients reached in session mode - max clients are limited to pool_size: 15',
      }),
    ).toBe(true);
    expect(isPoolExhaustedError({ code: '53300', message: 'too many clients already' })).toBe(true);
    expect(isPoolExhaustedError({ code: '23505', message: 'duplicate key value' })).toBe(false);

    expect(computeMissingMandatoryKycDocs([])).toEqual(['AADHAAR_FRONT', 'GAS_CYLINDER_BILL']);
    expect(computeMissingMandatoryKycDocs(['AADHAAR_FRONT'])).toEqual(['GAS_CYLINDER_BILL']);
    expect(computeMissingMandatoryKycDocs(['AADHAAR_BACK', 'GAS_CYLINDER_BILL'])).toEqual([]);

    const sessionPoolUrl = new URL(
      'postgresql://postgres.dxbthtswkzqzekgwyyqx:placeholder@aws-0-eu-west-1.pooler.supabase.com:5432/postgres',
    );
    const serverlessUpgraded = resolvePoolConnectionUrl(sessionPoolUrl, sessionPoolUrl.toString(), true);
    expect(serverlessUpgraded.targetUrl.port).toBe('6543');
    const localNonServerless = resolvePoolConnectionUrl(sessionPoolUrl, sessionPoolUrl.toString(), false);
    expect(localNonServerless.targetUrl.port).toBe('5432');
  });
});
