import fs from 'node:fs';
import path from 'node:path';
import type { Server } from 'node:http';
import express from 'express';
import cookieParser from 'cookie-parser';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { pgExecute, pgQuery, runPgTransaction } from '../server/db/postgres';
import {
  CLIENT_ADMIN_EMAIL,
  CLIENT_ADMIN_PERMISSIONS,
  DEVELOPER_ADMIN_EMAIL,
  DEVELOPER_ADMIN_PERMISSIONS,
} from '../server/db/constants';
import {
  hashPassword,
  hashTemporaryPassword,
} from '../server/security/auth';
import { authRouter } from '../server/routes/authRoutes';
import { adminRouter } from '../server/routes/adminRoutes';
import { customerRouter } from '../server/routes/customerRoutes';
import { fixedChitRouter } from '../server/routes/fixedChitRoutes';
import { bidChitRouter } from '../server/routes/bidChitRoutes';
import { paymentRouter } from '../server/routes/paymentRoutes';
import {
  assertSafeDemoResetContext,
  DemoResetGuardError,
} from '../server/services/demoResetService';
import {
  apiReq,
  assertIsolatedTestDatabase,
  resetSyntheticTestData,
  shutdownTestDbPool,
} from './helpers/pgTestHelper';

function buildFullRbacTestApp() {
  const app = express();
  app.use(express.json());
  app.use(cookieParser());
  app.use('/api/auth', authRouter);
  app.use('/api/admin', adminRouter);
  app.use('/api/customers', customerRouter);
  app.use('/api/fixed-chit', fixedChitRouter);
  app.use('/api/bid-chit', bidChitRouter);
  app.use('/api/payments', paymentRouter);
  return app;
}

const DEV_SYNTHETIC_PASS = 'SynthDevPass#2026!';
const CLIENT_SYNTHETIC_PASS = 'SynthClientPass#2026!';

async function seedRolesAndBothAdmins(options?: { devTempPassword?: boolean; clientTempPassword?: boolean }) {
  const devRoleRows = await pgQuery<{ id: number }>(
    `INSERT INTO user_roles (name, display_name, description, permissions_json)
     VALUES ('developer_admin', 'Developer Admin', 'Developer Administrator', $1::jsonb)
     ON CONFLICT (name) DO UPDATE SET
       display_name = EXCLUDED.display_name,
       permissions_json = EXCLUDED.permissions_json
     RETURNING id`,
    [JSON.stringify(DEVELOPER_ADMIN_PERMISSIONS)],
  );
  const clientRoleRows = await pgQuery<{ id: number }>(
    `INSERT INTO user_roles (name, display_name, description, permissions_json)
     VALUES ('client_admin', 'Client Administrator', 'Client Administrator', $1::jsonb)
     ON CONFLICT (name) DO UPDATE SET
       display_name = EXCLUDED.display_name,
       permissions_json = EXCLUDED.permissions_json
     RETURNING id`,
    [JSON.stringify(CLIENT_ADMIN_PERMISSIONS)],
  );

  const devHash = options?.devTempPassword
    ? hashTemporaryPassword(DEV_SYNTHETIC_PASS)
    : hashPassword(DEV_SYNTHETIC_PASS);
  const clientHash = options?.clientTempPassword
    ? hashTemporaryPassword(CLIENT_SYNTHETIC_PASS)
    : hashPassword(CLIENT_SYNTHETIC_PASS);

  const devUsers = await pgQuery<{ id: number }>(
    `INSERT INTO users (username, full_name, email, role_id, password_hash, is_active)
     VALUES ('developer_admin', 'Developer Admin', $1, $2, $3, TRUE)
     RETURNING id`,
    [DEVELOPER_ADMIN_EMAIL, devRoleRows[0].id, devHash],
  );
  const clientUsers = await pgQuery<{ id: number }>(
    `INSERT INTO users (username, full_name, email, role_id, password_hash, is_active)
     VALUES ('client_admin', 'Client Admin', $1, $2, $3, TRUE)
     RETURNING id`,
    [CLIENT_ADMIN_EMAIL, clientRoleRows[0].id, clientHash],
  );

  await pgQuery(
    `UPDATE company_settings
     SET client_confirmations_json = $1::jsonb
     WHERE id = 1`,
    [
      JSON.stringify({
        __demoEnvironmentMarker: 'ALAIAMMAN_ISOLATED_DEMO_DB',
        approvedShowcase: 'isolated',
      }),
    ],
  );

  return {
    devRoleId: devRoleRows[0].id,
    clientRoleId: clientRoleRows[0].id,
    devUserId: devUsers[0].id,
    clientUserId: clientUsers[0].id,
  };
}

async function seedIsolatedDemoRecords() {
  return runPgTransaction(async (client) => {
    const custRes = await client.query<{ id: number }>(
      `INSERT INTO customers (
         customer_code, full_name, mobile, email, address,
         kyc_status, status, registration_date, is_demo
       ) VALUES (
         'CUS-DEMO-001', 'S. Karthikeyan', '0000000001', 'demo1@example.invalid',
         'Demo Street, Tiruppur', 'VERIFIED', 'ACTIVE', '2026-11-01', TRUE
       ) RETURNING id`,
    );
    const custId = custRes.rows[0].id;

    const nonDemoCustRes = await client.query<{ id: number }>(
      `INSERT INTO customers (
         customer_code, full_name, mobile, email, address,
         kyc_status, status, registration_date, is_demo
       ) VALUES (
         'CUS-PROD-KEEP', 'Verified Client Member', '9888888881', 'keep@example.invalid',
         '10 Main Road, Tiruppur', 'VERIFIED', 'ACTIVE', '2026-11-02', FALSE
       ) RETURNING id`,
    );
    const nonDemoCustId = nonDemoCustRes.rows[0].id;

    const fgRes = await client.query<{ id: number }>(
      `INSERT INTO fixed_groups (
         group_code, group_name, series_code, start_date, status, is_demo
       ) VALUES (
         'FG-A12', 'A-12', 'A', '2026-01-01', 'ACTIVE', TRUE
       ) RETURNING id`,
    );
    const fixedGroupId = fgRes.rows[0].id;

    const fmRes = await client.query<{ id: number }>(
      `INSERT INTO fixed_customers (
         membership_code, group_id, customer_id, series_code, withdrawal_month,
         registration_date, payout_amount_paise, total_payable_paise,
         payout_status, membership_status, is_demo
       ) VALUES (
         'FM-A12-001', $1, $2, 'A', 5, '2026-01-01', 9600000, 10000000,
         'PENDING', 'ACTIVE', TRUE
       ) RETURNING id`,
      [fixedGroupId, custId],
    );
    const fixedMembershipId = fmRes.rows[0].id;

    const dueRes = await client.query<{ id: number }>(
      `INSERT INTO fixed_dues (
         fixed_customer_id, customer_id, series_code, month_number, due_date,
         installment_type, installment_paise, amount_paid_paise, status
       ) VALUES (
         $1, $2, 'A', 1, '2026-01-10', 'BEFORE', 500000, 500000, 'PAID'
       ) RETURNING id`,
      [fixedMembershipId, custId],
    );
    const fixedDueId = dueRes.rows[0].id;

    const schemeRows = await client.query<{ id: number }>(
      `SELECT id FROM bid_scheme WHERE scheme_code = 'BID_1L' LIMIT 1`,
    );
    const bgRes = await client.query<{ id: number }>(
      `INSERT INTO bid_group (
         group_code, group_name, scheme_id, member_count, start_date, status, is_demo
       ) VALUES ('BG-001', 'BID1', $1, 20, '2026-01-01', 'ACTIVE', TRUE) RETURNING id`,
      [schemeRows.rows[0].id],
    );
    const bidGroupId = bgRes.rows[0].id;

    const bmRes = await client.query<{ id: number }>(
      `INSERT INTO bid_members (
         membership_code, bid_group_id, customer_id, slot_number, joined_date, status, is_demo
       ) VALUES ('BM-001', $1, $2, 1, '2026-01-01', 'ACTIVE', TRUE) RETURNING id`,
      [bidGroupId, custId],
    );
    const bidMemberId = bmRes.rows[0].id;

    const payRes = await client.query<{ id: number }>(
      `INSERT INTO payments (
         payment_code, customer_id, chit_category, fixed_customer_id, fixed_due_id,
         month_number, amount_paise, payment_method, payment_status, payment_date, is_demo
       ) VALUES (
         'PAY-DEMO-001', $1, 'FIXED', $2, $3, 1, 500000, 'CASH', 'COMPLETED',
         '2026-01-10', TRUE
       ) RETURNING id`,
      [custId, fixedMembershipId, fixedDueId],
    );
    const paymentId = payRes.rows[0].id;

    await client.query(
      `INSERT INTO receipts (
         receipt_number, payment_id, customer_id, chit_category, group_name,
         month_number, amount_paise, remaining_outstanding_paise, payment_method, issued_date
       ) VALUES (
         'RCP-DEMO-001', $1, $2, 'FIXED', 'A-12', 1, 500000, 9500000, 'CASH', '2026-01-10'
       )`,
      [paymentId, custId],
    );

    await client.query(
      `INSERT INTO customer_documents (
         customer_id, document_type, storage_path, file_name, file_type,
         file_size, upload_status, verification_status
       ) VALUES (
         $1, 'AADHAAR', 'private_storage/demo_kyc/__vitest_demo_kyc_sample.pdf',
         'demo.pdf', 'application/pdf', 1024, 'SUBMITTED', 'APPROVED'
       )`,
      [custId],
    );

    return {
      custId,
      nonDemoCustId,
      fixedGroupId,
      fixedMembershipId,
      bidGroupId,
      bidMemberId,
      paymentId,
    };
  });
}

describe('Phase 6B/Showcase Role-Based Admin, Developer Bulk Reset & Individual Deletion', () => {
  let server: Server;
  let baseUrl = '';
  const demoKycDir = path.resolve(process.cwd(), 'private_storage', 'demo_kyc');
  const tempDemoKycFile = path.join(demoKycDir, '__vitest_demo_kyc_sample.pdf');

  beforeAll(() => {
    assertIsolatedTestDatabase();
    server = buildFullRbacTestApp().listen(0);
    const addr = server.address() as { port: number };
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  beforeEach(async () => {
    await resetSyntheticTestData();
  });

  afterAll(async () => {
    if (fs.existsSync(tempDemoKycFile)) {
      fs.unlinkSync(tempDemoKycFile);
    }
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await resetSyntheticTestData();
    await pgExecute(`DELETE FROM user_roles WHERE name IN ('developer_admin', 'client_admin')`);
    await shutdownTestDbPool();
  });

  it('provisions developer_admin and client_admin with separated permissions and enforces server-side RBAC', async () => {
    const seeded = await seedRolesAndBothAdmins();

    const devLogin = await apiReq(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ identifier: DEVELOPER_ADMIN_EMAIL, password: DEV_SYNTHETIC_PASS }),
    });
    expect(devLogin.status).toBe(200);
    expect(devLogin.body.user.roleName).toBe('developer_admin');
    expect(devLogin.body.user.permissions).toContain('demo.reset');
    expect(devLogin.body.user.mustChangePassword).toBe(false);
    const devCookie = devLogin.setCookie?.split(';')[0] ?? '';

    const clientLogin = await apiReq(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ identifier: CLIENT_ADMIN_EMAIL, password: CLIENT_SYNTHETIC_PASS }),
    });
    expect(clientLogin.status).toBe(200);
    expect(clientLogin.body.user.roleName).toBe('client_admin');
    expect(clientLogin.body.user.permissions).not.toContain('demo.reset');
    expect(clientLogin.body.user.permissions).not.toContain('users.manage');
    expect(clientLogin.body.user.permissions).toContain('customers.manage');
    expect(clientLogin.body.user.permissions).toContain('fixed_chit.manage');
    expect(clientLogin.body.user.permissions).toContain('bid_chit.manage');
    const clientCookie = clientLogin.setCookie?.split(';')[0] ?? '';

    // Unauthenticated access blocked (401)
    const unauthPreview = await apiReq(baseUrl, '/api/admin/demo-reset/preview');
    expect(unauthPreview.status).toBe(401);
    const unauthExecute = await apiReq(baseUrl, '/api/admin/demo-reset/execute', {
      method: 'POST',
      body: JSON.stringify({ confirmationPhrase: 'DELETE ALL DEMO DATA' }),
    });
    expect(unauthExecute.status).toBe(401);

    // Client admin blocked from preview, execute, and user/role escalation (403)
    const clientPreview = await apiReq(baseUrl, '/api/admin/demo-reset/preview', {
      cookie: clientCookie,
    });
    expect(clientPreview.status).toBe(403);

    const clientExecute = await apiReq(baseUrl, '/api/admin/demo-reset/execute', {
      method: 'POST',
      cookie: clientCookie,
      body: JSON.stringify({ confirmationPhrase: 'DELETE ALL DEMO DATA' }),
    });
    expect(clientExecute.status).toBe(403);

    const clientEscalateRole = await apiReq(baseUrl, `/api/admin/roles/${seeded.clientRoleId}/permissions`, {
      method: 'PUT',
      cookie: clientCookie,
      body: JSON.stringify({ permissions: [...CLIENT_ADMIN_PERMISSIONS, 'demo.reset'] }),
    });
    expect(clientEscalateRole.status).toBe(403);

    // Even developer admin cannot grant demo.reset to any role via PUT /roles/:id/permissions
    const grantResetAttempt = await apiReq(baseUrl, `/api/admin/roles/${seeded.clientRoleId}/permissions`, {
      method: 'PUT',
      cookie: devCookie,
      body: JSON.stringify({ permissions: [...CLIENT_ADMIN_PERMISSIONS, 'demo.reset'] }),
    });
    expect(grantResetAttempt.status).toBe(403);

    // Developer admin cannot create a second developer_admin account via POST /admin/users
    const createSecondDev = await apiReq(baseUrl, '/api/admin/users', {
      method: 'POST',
      cookie: devCookie,
      body: JSON.stringify({
        username: 'extradev',
        fullName: 'Extra Dev',
        email: 'extradev@example.invalid',
        roleId: seeded.devRoleId,
        password: 'TempPassword#99',
      }),
    });
    expect(createSecondDev.status).toBe(403);
  });

  it('refuses bulk demo reset in production or without isolated demo environment marker', async () => {
    await seedRolesAndBothAdmins();
    const prevNodeEnv = process.env.NODE_ENV;
    const prevVercel = process.env.VERCEL;
    const prevDatabaseUrl = process.env.DATABASE_URL;

    const fakeDevUser = {
      id: 1,
      username: 'developer_admin',
      fullName: 'Dev',
      email: DEVELOPER_ADMIN_EMAIL,
      roleId: 1,
      roleName: 'developer_admin' as const,
      roleDisplayName: 'Developer Admin',
      permissions: DEVELOPER_ADMIN_PERMISSIONS,
      isActive: true,
      lastLoginAt: null,
      createdAt: new Date().toISOString(),
    };

    try {
      process.env.NODE_ENV = 'production';
      await expect(assertSafeDemoResetContext(fakeDevUser)).rejects.toThrow(DemoResetGuardError);

      process.env.NODE_ENV = 'test';
      process.env.VERCEL = '1';
      await expect(assertSafeDemoResetContext(fakeDevUser)).rejects.toThrow(/production or Vercel runtimes/i);

      delete process.env.VERCEL;
      const prevTestDb = process.env.TEST_DATABASE_URL;
      process.env.DATABASE_URL = 'postgres://postgres:secret@db.dxbthtswkzqzekgwyyqx.supabase.co:5432/postgres';
      process.env.TEST_DATABASE_URL = 'postgres://postgres:secret@db.dxbthtswkzqzekgwyyqx.supabase.co:5432/postgres';
      await expect(assertSafeDemoResetContext(fakeDevUser)).rejects.toThrow(/Refusing|Local|Production/i);
      if (prevTestDb === undefined) delete process.env.TEST_DATABASE_URL;
      else process.env.TEST_DATABASE_URL = prevTestDb;

      // Without marker
      await pgQuery(`UPDATE company_settings SET client_confirmations_json = '{}'::jsonb WHERE id = 1`);
      await expect(assertSafeDemoResetContext(fakeDevUser)).rejects.toThrow(/marker/i);
    } finally {
      if (prevNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = prevNodeEnv;

      if (prevVercel === undefined) delete process.env.VERCEL;
      else process.env.VERCEL = prevVercel;

      if (prevDatabaseUrl === undefined) delete process.env.DATABASE_URL;
      else process.env.DATABASE_URL = prevDatabaseUrl;
    }
  });

  it('requires exact DELETE ALL DEMO DATA phrase, deletes demo data cleanly, preserves admins/settings/reference/non-demo, and handles repeat runs', async () => {
    await seedRolesAndBothAdmins();
    const demo = await seedIsolatedDemoRecords();
    fs.mkdirSync(demoKycDir, { recursive: true });
    fs.writeFileSync(tempDemoKycFile, '%PDF-1.4 demo test placeholder');

    const devLogin = await apiReq(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ identifier: DEVELOPER_ADMIN_EMAIL, password: DEV_SYNTHETIC_PASS }),
    });
    expect(devLogin.status).toBe(200);
    const devCookie = devLogin.setCookie?.split(';')[0] ?? '';

    // Wrong phrase returns 400 and deletes nothing
    const badPhrase = await apiReq(baseUrl, '/api/admin/demo-reset/execute', {
      method: 'POST',
      cookie: devCookie,
      body: JSON.stringify({ confirmationPhrase: 'delete demo' }),
    });
    expect(badPhrase.status).toBe(400);

    const previewBefore = await apiReq(baseUrl, '/api/admin/demo-reset/preview', {
      cookie: devCookie,
    });
    expect(previewBefore.status).toBe(200);
    expect(previewBefore.body.counts.customers).toBe(1);
    expect(previewBefore.body.counts.fixedGroups).toBe(1);
    expect(previewBefore.body.counts.bidGroups).toBe(1);
    expect(previewBefore.body.counts.payments).toBe(1);
    expect(previewBefore.body.counts.receipts).toBe(1);
    expect(previewBefore.body.counts.localKycFiles).toBeGreaterThanOrEqual(1);

    // Execute reset with exact phrase
    const execReset = await apiReq(baseUrl, '/api/admin/demo-reset/execute', {
      method: 'POST',
      cookie: devCookie,
      body: JSON.stringify({ confirmationPhrase: 'DELETE ALL DEMO DATA' }),
    });
    expect(execReset.status).toBe(200);
    expect(execReset.body.deleted).toBe(true);
    expect(execReset.body.alreadyEmpty).toBe(false);
    expect(execReset.body.deletedCounts.customers).toBe(1);
    expect(execReset.body.deletedCounts.payments).toBe(1);

    // Verify demo records gone, non-demo customer + admins + company_settings + reference tables + audit_logs survive
    const remainingCustomers = await pgQuery<{ id: number; is_demo: boolean }>('SELECT id, is_demo FROM customers');
    expect(remainingCustomers).toHaveLength(1);
    expect(remainingCustomers[0].id).toBe(demo.nonDemoCustId);
    expect(remainingCustomers[0].is_demo).toBe(false);

    const users = await pgQuery<{ email: string }>('SELECT email FROM users ORDER BY email');
    expect(users.map((u) => u.email)).toEqual([DEVELOPER_ADMIN_EMAIL, CLIENT_ADMIN_EMAIL]);

    const settings = await pgQuery<{ company_name: string }>('SELECT company_name FROM company_settings WHERE id = 1');
    expect(settings).toHaveLength(1);

    const series = await pgQuery<{ count: number }>('SELECT COUNT(*)::int AS count FROM fixed_series');
    expect(series[0].count).toBe(4);

    expect(fs.existsSync(tempDemoKycFile)).toBe(false);

    const auditRows = await pgQuery<{ action: string }>(
      `SELECT action FROM audit_logs WHERE action = 'DEMO_DATA_BULK_DELETED'`,
    );
    expect(auditRows.length).toBeGreaterThanOrEqual(1);

    // Repeat execution safely returns alreadyEmpty: true
    const secondReset = await apiReq(baseUrl, '/api/admin/demo-reset/execute', {
      method: 'POST',
      cookie: devCookie,
      body: JSON.stringify({ confirmationPhrase: 'DELETE ALL DEMO DATA' }),
    });
    expect(secondReset.status).toBe(200);
    expect(secondReset.body.alreadyEmpty).toBe(true);
    expect(secondReset.body.message).toMatch(/No demonstration records remain/i);
  });

  it('supports client_admin normal individual deletions while blocking records with financial/membership integrity', async () => {
    await seedRolesAndBothAdmins();
    const demo = await seedIsolatedDemoRecords();

    const clientLogin = await apiReq(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ identifier: CLIENT_ADMIN_EMAIL, password: CLIENT_SYNTHETIC_PASS }),
    });
    expect(clientLogin.status).toBe(200);
    const clientCookie = clientLogin.setCookie?.split(';')[0] ?? '';

    // Cannot delete customer with active memberships/payments -> 409
    const delLinkedCustomer = await apiReq(baseUrl, `/api/customers/${demo.custId}`, {
      method: 'DELETE',
      cookie: clientCookie,
    });
    expect(delLinkedCustomer.status).toBe(409);

    // Can delete unlinked customer -> 200
    const delUnlinkedCustomer = await apiReq(baseUrl, `/api/customers/${demo.nonDemoCustId}`, {
      method: 'DELETE',
      cookie: clientCookie,
    });
    expect(delUnlinkedCustomer.status).toBe(200);

    // Cannot hard-delete COMPLETED/receipted payment -> 409
    const delCompletedPay = await apiReq(baseUrl, `/api/payments/${demo.paymentId}`, {
      method: 'DELETE',
      cookie: clientCookie,
    });
    expect(delCompletedPay.status).toBe(409);

    // Cannot delete Fixed group with recorded payments -> 409
    const delPaidGroup = await apiReq(baseUrl, `/api/fixed-chit/groups/${demo.fixedGroupId}`, {
      method: 'DELETE',
      cookie: clientCookie,
    });
    expect(delPaidGroup.status).toBe(409);

    // Empty Fixed group with zero payments can be deleted -> 200
    const createEmptyFg = await apiReq(baseUrl, '/api/fixed-chit/groups', {
      method: 'POST',
      cookie: clientCookie,
      body: JSON.stringify({
        seriesCode: 'A',
        startDate: '2026-12-01',
      }),
    });
    expect(createEmptyFg.status).toBe(201);
    const delEmptyFg = await apiReq(baseUrl, `/api/fixed-chit/groups/${createEmptyFg.body.group.id}`, {
      method: 'DELETE',
      cookie: clientCookie,
    });
    expect(delEmptyFg.status).toBe(200);
  });

  it('enforces mustChangePassword on temporary passwords and verifies clean client-facing UI copy', async () => {
    await seedRolesAndBothAdmins({ devTempPassword: true, clientTempPassword: true });

    const clientTempLogin = await apiReq(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ identifier: CLIENT_ADMIN_EMAIL, password: CLIENT_SYNTHETIC_PASS }),
    });
    expect(clientTempLogin.status).toBe(200);
    expect(clientTempLogin.body.user.mustChangePassword).toBe(true);
    const clientCookie = clientTempLogin.setCookie?.split(';')[0] ?? '';

    // Reusing temporary password is rejected
    const reuseAttempt = await apiReq(baseUrl, '/api/auth/change-password', {
      method: 'POST',
      cookie: clientCookie,
      body: JSON.stringify({
        currentPassword: CLIENT_SYNTHETIC_PASS,
        newPassword: CLIENT_SYNTHETIC_PASS,
      }),
    });
    expect(reuseAttempt.status).toBe(400);

    // Changing to new password clears mustChangePassword
    const changed = await apiReq(baseUrl, '/api/auth/change-password', {
      method: 'POST',
      cookie: clientCookie,
      body: JSON.stringify({
        currentPassword: CLIENT_SYNTHETIC_PASS,
        newPassword: 'UpdatedClientPass#2026!',
      }),
    });
    expect(changed.status).toBe(200);
    expect(changed.body.user.mustChangePassword).toBe(false);

    // Verify client-facing UI screens contain no visible DEMO banners or badges
    const uiFilesToInspect = [
      'src/components/layout/AppShell.tsx',
      'src/pages/DashboardPage.tsx',
      'src/pages/CustomersPage.tsx',
      'src/pages/FixedChitPage.tsx',
      'src/pages/BidChitPage.tsx',
      'src/components/FixedCollections.tsx',
      'src/components/MemberInstallmentManager.tsx',
    ];
    for (const rel of uiFilesToInspect) {
      const content = fs.readFileSync(path.resolve(process.cwd(), rel), 'utf8');
      expect(content).not.toMatch(/Demo data is visible|DEMO CHIT|DEMO RECORD|>DEMO<|Demo Mode/i);
    }

    // Verify AdminPages gates Delete All Demo Data behind verified developer check
    const adminPageContent = fs.readFileSync(path.resolve(process.cwd(), 'src/pages/AdminPages.tsx'), 'utf8');
    expect(adminPageContent).toContain("user!.email.trim().toLowerCase() === 'akshayahemraj28@gmail.com'");
    expect(adminPageContent).toContain("user!.roleName === 'developer_admin'");
    expect(adminPageContent).toContain("hasPermission('demo.reset')");
    expect(adminPageContent).toContain('Delete All Demo Data');
    expect(adminPageContent).toContain('DELETE ALL DEMO DATA');
    expect(adminPageContent).toContain('Delete All Data');
    expect(adminPageContent).toContain('DELETE ALL DATA');
  });

  it('allows only akshayahemraj28@gmail.com to bulk delete workspace data while restricting client_admin to 403', async () => {
    await seedRolesAndBothAdmins();
    await seedIsolatedDemoRecords();

    const clientLogin = await apiReq(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ identifier: CLIENT_ADMIN_EMAIL, password: CLIENT_SYNTHETIC_PASS }),
    });
    expect(clientLogin.status).toBe(200);
    const clientCookie = clientLogin.setCookie?.split(';')[0] ?? '';

    const clientPreview = await apiReq(baseUrl, '/api/admin/workspace-reset/preview', {
      cookie: clientCookie,
    });
    expect(clientPreview.status).toBe(403);

    const clientExec = await apiReq(baseUrl, '/api/admin/workspace-reset/execute', {
      method: 'POST',
      cookie: clientCookie,
      body: JSON.stringify({ confirmationPhrase: 'DELETE ALL DATA' }),
    });
    expect(clientExec.status).toBe(403);

    const devLogin = await apiReq(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ identifier: DEVELOPER_ADMIN_EMAIL, password: DEV_SYNTHETIC_PASS }),
    });
    expect(devLogin.status).toBe(200);
    const devCookie = devLogin.setCookie?.split(';')[0] ?? '';

    const devPreview = await apiReq(baseUrl, '/api/admin/workspace-reset/preview', {
      cookie: devCookie,
    });
    expect(devPreview.status).toBe(200);
    expect(devPreview.body.counts.customers).toBe(2);

    const devExec = await apiReq(baseUrl, '/api/admin/workspace-reset/execute', {
      method: 'POST',
      cookie: devCookie,
      body: JSON.stringify({ confirmationPhrase: 'DELETE ALL DATA' }),
    });
    expect(devExec.status).toBe(200);
    expect(devExec.body.deleted).toBe(true);

    const remainingCusts = await pgQuery<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM customers');
    const remainingUsers = await pgQuery<{ cnt: number }>('SELECT COUNT(*) AS cnt FROM users');
    expect(remainingCusts[0].cnt).toBe(0);
    expect(remainingUsers[0].cnt).toBe(2);
  });
});
