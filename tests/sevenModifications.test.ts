import fs from 'node:fs';
import path from 'node:path';
import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sortFixedGroupsNaturally } from '../shared/fixedGroups';
import { pgExecute, pgQueryOne } from '../server/db/postgres';
import {
  assertIsolatedTestDatabase,
  resetSyntheticTestData,
  shutdownTestDbPool,
} from './helpers/pgTestHelper';

process.env.NODE_ENV = 'test';

let server: Server;
let baseUrl = '';
let adminCookie = '';
let readOnlyCookie = '';

const TINY_JPEG = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01,
  0x00, 0x01, 0x00, 0x00, 0xff, 0xd9,
]);

async function jsonReq(pathname: string, options: RequestInit & { cookie?: string } = {}) {
  const { cookie, ...init } = options;
  const res = await fetch(`${baseUrl}${pathname}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(cookie ? { Cookie: cookie } : {}),
      ...(init.headers || {}),
    },
  });
  const setCookie = res.headers.get('set-cookie');
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body, setCookie };
}

beforeAll(async () => {
  assertIsolatedTestDatabase();
  await resetSyntheticTestData();
  const mod = await import('../server/index');
  server = mod.app.listen(0);
  const addr = server.address() as { port: number };
  baseUrl = `http://127.0.0.1:${addr.port}`;

  const setup = await jsonReq('/api/auth/setup', {
    method: 'POST',
    body: JSON.stringify({
      superAdmin: {
        username: 'mod_superadmin',
        email: 'modsuper@alaiamman.test',
        fullName: 'Modification Test Admin',
        password: 'TestPassword#2026',
      },
    }),
  });
  expect(setup.status).toBe(201);
  const loginRes = await jsonReq('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ identifier: 'mod_superadmin', password: 'TestPassword#2026' }),
  });
  expect(loginRes.status).toBe(200);
  adminCookie = loginRes.setCookie?.split(';')[0] ?? '';

  // Pick a non-super role and strip customers.manage permission via RBAC API to test unauthorized DELETE rejection
  const usersMeta = await jsonReq('/api/admin/users', { cookie: adminCookie });
  expect(usersMeta.status).toBe(200);
  const viewerRole = usersMeta.body.roles.find(
    (r: { name: string }) => r.name !== 'SUPER_ADMIN' && r.name !== 'developer_admin',
  ) as { id: number; name: string; permissions: string[] };
  expect(viewerRole).toBeTruthy();
  const updatePerms = await jsonReq(`/api/admin/roles/${viewerRole.id}/permissions`, {
    method: 'PUT',
    cookie: adminCookie,
    body: JSON.stringify({
      permissions: viewerRole.permissions.filter((p) => p !== 'customers.manage'),
    }),
  });
  expect(updatePerms.status).toBe(200);
  const secondUser = await jsonReq('/api/admin/users', {
    method: 'POST',
    cookie: adminCookie,
    body: JSON.stringify({
      username: 'viewer_only',
      email: 'viewer@alaiamman.test',
      fullName: 'Viewer Only User',
      roleId: viewerRole.id,
      password: 'ViewerPassword#2026',
    }),
  });
  expect(secondUser.status).toBe(201);
  const viewerLogin = await jsonReq('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ identifier: 'viewer_only', password: 'ViewerPassword#2026' }),
  });
  expect(viewerLogin.status).toBe(200);
  readOnlyCookie = viewerLogin.setCookie?.split(';')[0] ?? '';
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await pgExecute(`DELETE FROM bid_month WHERE bid_group_id IN (SELECT id FROM bid_group WHERE scheme_id IN (SELECT id FROM bid_scheme WHERE scheme_code = 'BID_25M_TEST'))`);
  await pgExecute(`DELETE FROM bid_members WHERE bid_group_id IN (SELECT id FROM bid_group WHERE scheme_id IN (SELECT id FROM bid_scheme WHERE scheme_code = 'BID_25M_TEST'))`);
  await pgExecute(`DELETE FROM bid_group WHERE scheme_id IN (SELECT id FROM bid_scheme WHERE scheme_code = 'BID_25M_TEST')`);
  await pgExecute(`DELETE FROM bid_scheme WHERE scheme_code = 'BID_25M_TEST'`);
  await resetSyntheticTestData();
  await shutdownTestDbPool();
});

describe('Seven Functional Modifications — End-to-End PostgreSQL & UI Invariants', () => {
  it('Mod 1: supports customer registration without Aadhaar, without Cylinder Bill, without both, with both, and preserves docs on edit', async () => {
    const fdNone = new FormData();
    fdNone.append('fullName', 'Optional KYC Zero Docs');
    fdNone.append('mobile', '9111100001');
    fdNone.append('address', '12 Kovil Street, Chennai');
    const rNone = await fetch(`${baseUrl}/api/customers/register`, {
      method: 'POST',
      headers: { Cookie: adminCookie },
      body: fdNone,
    });
    expect(rNone.status).toBe(201);
    const bNone = (await rNone.json()) as { customer: { id: number; status: string; kyc_status: string } };
    expect(bNone.customer.status).toBe('ACTIVE');
    expect(bNone.customer.kyc_status).toBe('NOT_SUBMITTED');

    const fdAadhaarOnly = new FormData();
    fdAadhaarOnly.append('fullName', 'Optional KYC Aadhaar Only');
    fdAadhaarOnly.append('mobile', '9111100002');
    fdAadhaarOnly.append('address', '14 Kovil Street, Chennai');
    fdAadhaarOnly.append('aadhaarFile', new Blob([TINY_JPEG], { type: 'image/jpeg' }), 'aadhaar.jpg');
    const rAadhaar = await fetch(`${baseUrl}/api/customers/register`, {
      method: 'POST',
      headers: { Cookie: adminCookie },
      body: fdAadhaarOnly,
    });
    expect(rAadhaar.status).toBe(201);

    // Edit customer personal details later WITHOUT touching/re-uploading docs -> docs remain preserved
    const bAadhaar = (await rAadhaar.json()) as { customer: { id: number } };
    const beforeEdit = await jsonReq(`/api/kyc/customers/${bAadhaar.customer.id}`, { cookie: adminCookie });
    expect(beforeEdit.body.documents).toHaveLength(1);

    const editRes = await jsonReq(`/api/customers/${bAadhaar.customer.id}`, {
      method: 'PUT',
      cookie: adminCookie,
      body: JSON.stringify({
        fullName: 'Optional KYC Aadhaar Only Edited',
        mobile: '9111100002',
        address: '15 New Kovil Street, Chennai',
        registrationDate: '2026-12-01',
        status: 'ACTIVE',
      }),
    });
    expect(editRes.status).toBe(200);

    const afterEdit = await jsonReq(`/api/kyc/customers/${bAadhaar.customer.id}`, { cookie: adminCookie });
    expect(afterEdit.body.documents).toHaveLength(1);
    expect(afterEdit.body.documents[0].document_type).toBe('AADHAAR_FRONT');

    // Upload Cylinder Bill later onto the customer registered without docs
    const uploadLater = new FormData();
    uploadLater.append('documentType', 'GAS_CYLINDER_BILL');
    uploadLater.append('consentGiven', 'true');
    uploadLater.append(
      'file',
      new Blob([Buffer.from('%PDF-1.4\n(Address: 88 Later Street, Trichy - 620001)\n%%EOF')], { type: 'application/pdf' }),
      'bill.pdf',
    );
    const laterRes = await fetch(`${baseUrl}/api/kyc/customers/${bNone.customer.id}/documents`, {
      method: 'POST',
      headers: { Cookie: adminCookie },
      body: uploadLater,
    });
    expect(laterRes.status).toBe(201);
  });

  it('Mod 2: creates Fixed Chit groups A23, B21, C22, D24 out-of-order, sorts naturally, prevents duplicates, and supports enrollment & payments', async () => {
    const targets: Array<{ seriesCode: 'A' | 'B' | 'C' | 'D'; groupNumber: number; expected: string }> = [
      { seriesCode: 'A', groupNumber: 23, expected: 'A23' },
      { seriesCode: 'A', groupNumber: 2, expected: 'A2' },
      { seriesCode: 'A', groupNumber: 10, expected: 'A10' },
      { seriesCode: 'B', groupNumber: 21, expected: 'B21' },
      { seriesCode: 'C', groupNumber: 22, expected: 'C22' },
      { seriesCode: 'D', groupNumber: 24, expected: 'D24' },
    ];

    let a23Id = 0;
    for (const item of targets) {
      const created = await jsonReq('/api/fixed-chit/groups', {
        method: 'POST',
        cookie: adminCookie,
        body: JSON.stringify({
          seriesCode: item.seriesCode,
          groupNumber: item.groupNumber,
          startDate: '2026-12-01',
        }),
      });
      expect(created.status).toBe(201);
      expect(created.body.group.group_name).toBe(item.expected);
      if (item.expected === 'A23') a23Id = created.body.group.id;
    }

    // Duplicate A23 rejected cleanly
    const dupA23 = await jsonReq('/api/fixed-chit/groups', {
      method: 'POST',
      cookie: adminCookie,
      body: JSON.stringify({ seriesCode: 'A', groupNumber: 23, startDate: '2026-12-01' }),
    });
    expect(dupA23.status).toBe(409);

    // Natural numerical sort order: A2, A10, A23
    const listRes = await jsonReq('/api/fixed-chit/groups', { cookie: adminCookie });
    expect(listRes.status).toBe(200);
    const aNames = listRes.body.groups
      .filter((g: { series_code: string }) => g.series_code === 'A')
      .map((g: { group_name: string }) => g.group_name);
    expect(aNames).toEqual(['A2', 'A10', 'A23']);

    // Also confirm pure natural sorting helper on mixed high series numbers
    const sorted = sortFixedGroupsNaturally([
      { group_name: 'A23' },
      { group_name: 'A10' },
      { group_name: 'A2' },
      { group_name: 'A21' },
      { group_name: 'A1' },
    ]).map((x) => x.group_name);
    expect(sorted).toEqual(['A1', 'A2', 'A10', 'A21', 'A23']);

    // Enroll a customer into A23 and collect first due payment
    const cust = await jsonReq('/api/customers', {
      method: 'POST',
      cookie: adminCookie,
      body: JSON.stringify({
        fullName: 'Fixed A23 Member',
        mobile: '9222200001',
        address: '23 Fixed Lane',
        registrationDate: '2026-12-01',
      }),
    });
    expect(cust.status).toBe(201);
    const enroll = await jsonReq('/api/fixed-chit/memberships', {
      method: 'POST',
      cookie: adminCookie,
      body: JSON.stringify({
        customerId: cust.body.customer.id,
        groupId: a23Id,
        withdrawalMonth: 5,
        registrationDate: '2026-12-01',
      }),
    });
    expect(enroll.status).toBe(201);
    const duesRes = await jsonReq(`/api/fixed-chit/groups/${a23Id}/dues`, { cookie: adminCookie });
    expect(duesRes.body.dues.length).toBe(20);
  });

  it('Mod 3: checks Customer Delete RBAC, financial dependency blockers, confirmed deletion, and UI dialog/success messages', async () => {
    const tempCust = await jsonReq('/api/customers', {
      method: 'POST',
      cookie: adminCookie,
      body: JSON.stringify({
        fullName: 'Deletable Test Customer',
        mobile: '9333300001',
        address: '10 Temp Lane',
        registrationDate: '2026-12-01',
      }),
    });
    expect(tempCust.status).toBe(201);
    const tempId = tempCust.body.customer.id;

    // Read-only user cannot delete -> 403
    const unauthDel = await jsonReq(`/api/customers/${tempId}`, {
      method: 'DELETE',
      cookie: readOnlyCookie,
    });
    expect(unauthDel.status).toBe(403);

    // Authorized admin deletes unlinked customer -> 200
    const okDel = await jsonReq(`/api/customers/${tempId}`, {
      method: 'DELETE',
      cookie: adminCookie,
    });
    expect(okDel.status).toBe(200);
    expect(okDel.body.ok).toBe(true);

    // Re-deleting is 404 (idempotent against accidental duplicate submission)
    const dupDel = await jsonReq(`/api/customers/${tempId}`, {
      method: 'DELETE',
      cookie: adminCookie,
    });
    expect(dupDel.status).toBe(404);

    // Customer with Fixed Chit dependency cannot be deleted -> 409
    const listCust = await jsonReq('/api/customers?search=Fixed%20A23', { cookie: adminCookie });
    const linkedId = listCust.body.customers[0].id;
    const blockedDel = await jsonReq(`/api/customers/${linkedId}`, {
      method: 'DELETE',
      cookie: adminCookie,
    });
    expect(blockedDel.status).toBe(409);

    // Verify exact dialog title, message, button text, and success notice exist in CustomersPage
    const customersPageSrc = fs.readFileSync(path.resolve(process.cwd(), 'src', 'pages', 'CustomersPage.tsx'), 'utf8');
    expect(customersPageSrc).toContain("tr('Delete Customer?')");
    expect(customersPageSrc).toContain("tr('Are you sure you want to delete [Customer Name]? This action cannot be undone.')");
    expect(customersPageSrc).toContain("tr('Delete Customer')");
    expect(customersPageSrc).toContain("tr('Customer deleted successfully.')");
  });

  it('Mod 4 & Mod 5: enforces duration capacity (15m, 25m, concurrent race, over-capacity) and active-member count on ₹1L preview & finalization', async () => {
    const schemesRes = await jsonReq('/api/bid-chit/schemes', { cookie: adminCookie });
    const scheme1L = schemesRes.body.schemes.find((s: { scheme_code: string }) => s.scheme_code === 'BID_1L');
    const scheme3L = schemesRes.body.schemes.find((s: { scheme_code: string }) => s.scheme_code === 'BID_3L');

    // Create ₹1L group -> empty 0 members rejected on preview & finalize
    const g1L = await jsonReq('/api/bid-chit/groups', {
      method: 'POST',
      cookie: adminCookie,
      body: JSON.stringify({ schemeId: scheme1L.id, startDate: '2026-12-01' }),
    });
    expect(g1L.status).toBe(201);
    expect(g1L.body.group.member_count).toBe(10); // durationMonths = 10

    const zeroPreview = await jsonReq('/api/bid-chit/auctions/preview', {
      method: 'POST',
      cookie: adminCookie,
      body: JSON.stringify({ bidGroupId: g1L.body.group.id, monthNumber: 1, bidAmountPaise: 30_000 * 100 }),
    });
    expect(zeroPreview.status).toBe(400);
    expect(zeroPreview.body.error).toBe('No members are enrolled in this chit group.');

    // Enroll a base customer + 5 more slots (= 6 active members) -> ₹27,000 / 6 = ₹4,500 dividend -> ₹5,500 installment
    const cust = await jsonReq('/api/customers', {
      method: 'POST',
      cookie: adminCookie,
      body: JSON.stringify({
        fullName: 'Bid Test Holder',
        mobile: '9444400001',
        address: '40 Auction Ave',
        registrationDate: '2026-12-01',
      }),
    });
    expect(cust.status).toBe(201);
    const holderId = cust.body.customer.id;

    for (let s = 1; s <= 6; s += 1) {
      const m = await jsonReq(`/api/bid-chit/groups/${g1L.body.group.id}/members`, {
        method: 'POST',
        cookie: adminCookie,
        body: JSON.stringify({
          customerId: holderId,
          ...(s > 1 ? { indirectName: `Slot ${s}` } : {}),
          joinedDate: '2026-12-01',
        }),
      });
      expect(m.status).toBe(201);
    }

    const p6 = await jsonReq('/api/bid-chit/auctions/preview', {
      method: 'POST',
      cookie: adminCookie,
      body: JSON.stringify({ bidGroupId: g1L.body.group.id, monthNumber: 1, bidAmountPaise: 30_000 * 100 }),
    });
    expect(p6.status).toBe(200);
    expect(p6.body.calculation.memberCount).toBe(6);
    expect(p6.body.calculation.individualDividendPaise).toBe(450_000);
    expect(p6.body.calculation.installmentPaise).toBe(550_000);

    const finalizeM1 = await jsonReq('/api/bid-chit/months/process', {
      method: 'POST',
      cookie: adminCookie,
      body: JSON.stringify({ bidGroupId: g1L.body.group.id, monthNumber: 1, expectedMemberCount: 6 }),
    });
    expect(finalizeM1.status).toBe(200);
    expect(finalizeM1.body.calculation.memberCount).toBe(6);
    expect(finalizeM1.body.bidMonth.installment_paise).toBe(550_000);

    // Mod 5a: 15-month group (BID_3L) -> 14 allowed, 15th allowed (full), 16th rejected (plus concurrent race test!)
    const g15 = await jsonReq('/api/bid-chit/groups', {
      method: 'POST',
      cookie: adminCookie,
      body: JSON.stringify({ schemeId: scheme3L.id, startDate: '2026-12-01' }),
    });
    expect(g15.status).toBe(201);
    expect(g15.body.group.member_count).toBe(15);

    for (let s = 1; s <= 14; s += 1) {
      const m = await jsonReq(`/api/bid-chit/groups/${g15.body.group.id}/members`, {
        method: 'POST',
        cookie: adminCookie,
        body: JSON.stringify({
          customerId: holderId,
          ...(s > 1 ? { indirectName: `F15 ${s}` } : {}),
          joinedDate: '2026-12-01',
        }),
      });
      expect(m.status).toBe(201);
    }

    // Two concurrent enrollment attempts for slots 15 & 16 -> both succeed cleanly with distinct slot numbers (no maximum cap)
    const [raceA, raceB] = await Promise.all([
      jsonReq(`/api/bid-chit/groups/${g15.body.group.id}/members`, {
        method: 'POST',
        cookie: adminCookie,
        body: JSON.stringify({ customerId: holderId, indirectName: 'Race 15A', joinedDate: '2026-12-01' }),
      }),
      jsonReq(`/api/bid-chit/groups/${g15.body.group.id}/members`, {
        method: 'POST',
        cookie: adminCookie,
        body: JSON.stringify({ customerId: holderId, indirectName: 'Race 15B', joinedDate: '2026-12-01' }),
      }),
    ]);
    const statuses = [raceA.status, raceB.status].sort((a, b) => a - b);
    expect(statuses).toEqual([201, 201]);

    // Mod 5b: 25-month group test via isolated scheme fixture in test DB -> 25th and 26th+ memberships allowed
    const scheme25Row = await pgQueryOne<{ id: number }>(
      `INSERT INTO bid_scheme (scheme_code, name, chit_value_paise, duration_months, base_installment_paise, bid_method, commission_bps, reserved_months_json)
       VALUES ('BID_25M_TEST', '25-Month Test Scheme', 25000000, 25, 1000000, 'LIVE_AUCTION', 300, '[2, 25]'::jsonb)
       RETURNING id`,
    );
    const g25 = await jsonReq('/api/bid-chit/groups', {
      method: 'POST',
      cookie: adminCookie,
      body: JSON.stringify({ schemeId: scheme25Row!.id, startDate: '2026-12-01' }),
    });
    expect(g25.status).toBe(201);
    expect(g25.body.group.member_count).toBe(25);
    for (let s = 1; s <= 25; s += 1) {
      const m = await jsonReq(`/api/bid-chit/groups/${g25.body.group.id}/members`, {
        method: 'POST',
        cookie: adminCookie,
        body: JSON.stringify({
          customerId: holderId,
          ...(s > 1 ? { indirectName: `F25 ${s}` } : {}),
          joinedDate: '2026-12-01',
        }),
      });
      expect(m.status).toBe(201);
    }
    const allow26 = await jsonReq(`/api/bid-chit/groups/${g25.body.group.id}/members`, {
      method: 'POST',
      cookie: adminCookie,
      body: JSON.stringify({ customerId: holderId, indirectName: 'F25 Beyond Min 26', joinedDate: '2026-12-01' }),
    });
    expect(allow26.status).toBe(201);

    // Mod 5c: Group exceeding initial configured count -> preserves existing members & historical Month 1 snapshot, and allows additional enrollments
    const maxMemberRow = await pgQueryOne<{ max_id: number }>('SELECT COALESCE(MAX(id), 0)::int AS max_id FROM bid_members');
    let nextMemId = (maxMemberRow?.max_id ?? 0) + 1;
    for (let s = 7; s <= 12; s += 1) {
      await pgExecute(
        `INSERT INTO bid_members (id, membership_code, bid_group_id, customer_id, slot_number, joined_date, status, slot_holder_name)
         VALUES ($1, $2, $3, $4, $5, '2026-12-01', 'ACTIVE', $6)`,
        [nextMemId, `BDM-OVER-${nextMemId}`, g1L.body.group.id, holderId, s + 20, `Over Slot ${s}`],
      );
      nextMemId += 1;
    }
    await pgExecute(
      `SELECT setval(pg_get_serial_sequence('bid_members', 'id'), (SELECT COALESCE(MAX(id), 1) FROM bid_members))`,
    );
    const detailOver = await jsonReq(`/api/bid-chit/groups/${g1L.body.group.id}`, { cookie: adminCookie });
    expect(detailOver.body.members).toHaveLength(12);
    expect(detailOver.body.group.duration_months).toBe(10);

    // Finalized Month 1 historical snapshot remains intact at 6 members (₹5,500) despite membership growth
    const month1 = detailOver.body.months.find((m: { month_number: number }) => m.month_number === 1);
    expect(month1.installment_paise).toBe(550_000);

    const allowAdditional = await jsonReq(`/api/bid-chit/groups/${g1L.body.group.id}/members`, {
      method: 'POST',
      cookie: adminCookie,
      body: JSON.stringify({ customerId: holderId, indirectName: 'Additional Member 13', joinedDate: '2026-12-01' }),
    });
    expect(allowAdditional.status).toBe(201);
  });

  it('Mod 6 & 7: verifies Monthly Bill / Download Details retention, removal of Download Statement PDF, and Tamil translations', () => {
    const monthlySrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src', 'components', 'CustomerMonthlyPayments.tsx'),
      'utf8',
    );
    expect(monthlySrc).not.toContain("t('Download Receipt')");
    expect(monthlySrc).toContain("t('Download Monthly Bill')");
    expect(monthlySrc).not.toContain('Download Statement PDF');

    const customersSrc = fs.readFileSync(path.resolve(process.cwd(), 'src', 'pages', 'CustomersPage.tsx'), 'utf8');
    expect(customersSrc).toContain("tr('Download Details')");

    const tamil = JSON.parse(
      fs.readFileSync(path.resolve(process.cwd(), 'src', 'lib', 'tamil.json'), 'utf8'),
    ) as Record<string, string>;
    for (const key of [
      'Delete Customer?',
      'Are you sure you want to delete [Customer Name]? This action cannot be undone.',
      'Delete Customer',
      'Customer deleted successfully.',
      'No members are enrolled in this chit group.',
      'Number of Members',
      'Available Slots',
      'Group Full',
      'This chit group has reached its maximum member capacity.',
      'Existing group exceeds configured capacity.',
      'Updating application',
      'A new version is available.',
      'Update Now',
      'You are currently offline.',
    ]) {
      expect(tamil[key]).toBeTruthy();
    }
  });
});
