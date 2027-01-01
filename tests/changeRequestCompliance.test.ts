import fs from 'node:fs';
import path from 'node:path';
import type { Server } from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { BID_SCHEMES_DATA, getBidMinimumMemberCount } from '../shared/bidChitData';
import { calculateBidMonth } from '../shared/bidChitEngine';
import {
  formatDateDDMMYYYY,
  formatDateTimeDDMMYYYY,
  parseDateToIso,
} from '../shared/businessDate';
import { evaluateGroupMembershipCapacity, getMinimumPlanCapacity } from '../shared/fixedGroups';
import { formatDirectIndirectName } from '../shared/indirectCustomers';
import {
  normalizeOptionalUppercaseText,
  normalizeUppercaseText,
  toUppercaseInput,
} from '../shared/textNormalization';
import { pgExecute, pgQueryOne } from '../server/db/postgres';
import {
  apiReq,
  assertIsolatedTestDatabase,
  resetSyntheticTestData,
  shutdownTestDbPool,
} from './helpers/pgTestHelper';

process.env.NODE_ENV = 'test';

describe('Complete Change Request — Unit Rules (Capacity, DD/MM/YYYY, Uppercase)', () => {
  it('enforces exact Bid Chit minimums (10, 15, 16, 16) and Fixed Chit min 20 with unlimited client capacity', () => {
    expect(getBidMinimumMemberCount({ schemeCode: 'BID_1L' })).toBe(10);
    expect(getBidMinimumMemberCount({ schemeCode: 'BID_3L' })).toBe(15);
    expect(getBidMinimumMemberCount({ schemeCode: 'BID_4L' })).toBe(16);
    expect(getBidMinimumMemberCount({ schemeCode: 'BID_4_8L' })).toBe(16);

    expect(getMinimumPlanCapacity('STANDARD_20')).toBe(20);
    expect(getMinimumPlanCapacity('E20')).toBe(20);
    expect(getMinimumPlanCapacity('E25')).toBe(25);

    const below = evaluateGroupMembershipCapacity({
      minMembers: 20,
      activeMembers: 19,
      totalMembers: 19,
      configuredCapacity: 50,
    });
    expect(below.minimumMet).toBe(false);
    expect(below.eligibleForActivation).toBe(false);
    expect(below.remainingToMinimum).toBe(1);
    expect(below.remainingCapacity).toBe(31);

    const met = evaluateGroupMembershipCapacity({
      minMembers: 20,
      activeMembers: 20,
      totalMembers: 20,
      configuredCapacity: 50,
    });
    expect(met.minimumMet).toBe(true);
    expect(met.eligibleForActivation).toBe(true);
    expect(met.remainingCapacity).toBe(30);

    // Bid calculation uses actual active membership count (e.g., 25 or 50 members)
    const scheme1L = BID_SCHEMES_DATA.find((s) => s.schemeCode === 'BID_1L')!;
    const calc25 = calculateBidMonth({
      scheme: scheme1L,
      monthNumber: 1,
      memberCount: 25,
    });
    // Pool = 30,000 - 3,000 = 27,000 -> 27,000 / 25 = 1,080 dividend -> 10,000 - 1,080 = 8,920
    expect(calc25.individualDividendPaise).toBe(1_080 * 100);
    expect(calc25.installmentPaise).toBe(8_920 * 100);
  });

  it('standardizes all formatted dates to DD/MM/YYYY and parses dates safely without timezone drift', () => {
    expect(formatDateDDMMYYYY('2027-01-01')).toBe('01/01/2027');
    expect(formatDateDDMMYYYY('2026-08-15')).toBe('15/08/2026');
    expect(formatDateDDMMYYYY('2026-12-31')).toBe('31/12/2026');
    expect(formatDateDDMMYYYY('15-08-2026')).toBe('15/08/2026');
    expect(formatDateDDMMYYYY('15/08/2026')).toBe('15/08/2026');
    expect(formatDateTimeDDMMYYYY('2026-12-31T18:31:00.000Z')).toBe('01/01/2027 00:01');

    expect(parseDateToIso('01/01/2027')).toBe('2027-01-01');
    expect(parseDateToIso('31-12-2026')).toBe('2026-12-31');
    expect(parseDateToIso('31/02/2026')).toBeNull();

    const appShellSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/layout/AppShell.tsx'),
      'utf8',
    );
    expect(appShellSrc).toContain('formatDateDDMMYYYY');
    expect(appShellSrc).not.toContain('toLocaleDateString');

    const localPdfSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/lib/localPdf.ts'),
      'utf8',
    );
    expect(localPdfSrc).toContain('formatDateDDMMYYYY(c.registration_date)');
  });

  it('normalizes customer text inputs cleanly to UPPERCASE while preserving formatting and punctuation', () => {
    expect(toUppercaseInput('akshayan ')).toBe('AKSHAYAN ');
    expect(normalizeUppercaseText('12, anna nagar, chennai')).toBe('12, ANNA NAGAR, CHENNAI');
    expect(normalizeOptionalUppercaseText('  ')).toBeNull();
    expect(formatDirectIndirectName('Akshayan S', 'Nithya')).toBe('AKSHAYAN S/NITHYA');
  });
});

describe('Complete Change Request — PostgreSQL End-to-End Integration', () => {
  let server: Server;
  let baseUrl = '';
  let adminCookie = '';

  async function req<T = Record<string, any>>(
    pathname: string,
    options: RequestInit & { cookie?: string } = {},
  ): Promise<{ status: number; body: T }> {
    const res = await apiReq(baseUrl, pathname, {
      ...options,
      cookie: options.cookie ?? adminCookie,
    });
    return { status: res.status, body: res.body as T };
  }

  beforeAll(async () => {
    assertIsolatedTestDatabase();
    const mod = await import('../server/index');
    server = mod.app.listen(0);
    const addr = server.address() as { port: number };
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  beforeEach(async () => {
    await resetSyntheticTestData();
    const setup = await apiReq(baseUrl, '/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify({
        superAdmin: {
          username: 'cr_admin',
          email: 'cradmin@alaiamman.test',
          fullName: 'Change Request Admin',
          password: 'TestPassword#2026',
        },
      }),
    });
    expect(setup.status).toBe(201);
    const login = await apiReq(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ identifier: 'cr_admin', password: 'TestPassword#2026' }),
    });
    expect(login.status).toBe(200);
    adminCookie = login.setCookie?.split(';')[0] ?? '';
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    await shutdownTestDbPool();
  });

  it('validates Fixed Chit min 20 & client capacity (20/25/50/100) and Bid Chit mins (10/15/16/16) with unlimited capacity', async () => {
    // Fixed Chit below 20 rejected
    const fx19 = await req('/api/fixed-chit/groups', {
      method: 'POST',
      body: JSON.stringify({ seriesCode: 'A', startDate: '2026-12-01', memberCapacity: 19 }),
    });
    expect(fx19.status).toBe(400);

    // Fixed Chit 20, 25, 50, 100 accepted
    for (const cap of [20, 25, 50, 100]) {
      const fxOk = await req<{ group: { id: number; member_capacity: number } }>('/api/fixed-chit/groups', {
        method: 'POST',
        body: JSON.stringify({ seriesCode: 'A', startDate: '2026-12-01', memberCapacity: cap }),
      });
      expect(fxOk.status).toBe(201);
      expect(fxOk.body.group.member_capacity).toBe(cap);
    }

    // Cannot mark Fixed group COMPLETED when active memberships < 20
    const fxList = await req<{ groups: Array<{ id: number; member_capacity: number }> }>('/api/fixed-chit/groups');
    const fx25Id = fxList.body.groups.find((g) => g.member_capacity === 25)!.id;
    const fxCompleteBlocked = await req(`/api/fixed-chit/groups/${fx25Id}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status: 'COMPLETED' }),
    });
    expect(fxCompleteBlocked.status).toBe(409);
    expect(fxCompleteBlocked.body.error).toMatch(/minimum 20/i);

    // Update capacity on Fixed Series A group beyond 100
    const fxCapUpd = await req(`/api/fixed-chit/groups/${fx25Id}/capacity`, {
      method: 'PATCH',
      body: JSON.stringify({ memberCapacity: 120 }),
    });
    expect(fxCapUpd.status).toBe(200);

    // Bid Chit minimums: ₹1L (9 err, 10 ok), ₹3L (14 err, 15 ok), ₹4L (15 err, 16 ok), ₹4.8L (15 err, 16 ok) + high capacity (150)
    const schemesRes = await req<{
      schemes: Array<{ id: number; scheme_code: string; min_members: number }>;
    }>('/api/bid-chit/schemes');
    const schemeByCode = new Map(schemesRes.body.schemes.map((s) => [s.scheme_code, s]));

    const bidChecks = [
      { code: 'BID_1L', bad: 9, min: 10, high: 30 },
      { code: 'BID_3L', bad: 14, min: 15, high: 50 },
      { code: 'BID_4L', bad: 15, min: 16, high: 75 },
      { code: 'BID_4_8L', bad: 15, min: 16, high: 150 },
    ];
    for (const c of bidChecks) {
      const sch = schemeByCode.get(c.code)!;
      expect(sch.min_members).toBe(c.min);

      const badRes = await req('/api/bid-chit/groups', {
        method: 'POST',
        body: JSON.stringify({ schemeId: sch.id, memberCount: c.bad, startDate: '2026-12-01' }),
      });
      expect(badRes.status).toBe(400);

      const minRes = await req<{ group: { member_count: number } }>('/api/bid-chit/groups', {
        method: 'POST',
        body: JSON.stringify({ schemeId: sch.id, memberCount: c.min, startDate: '2026-12-01' }),
      });
      expect(minRes.status).toBe(201);
      expect(minRes.body.group.member_count).toBe(c.min);

      const highRes = await req<{ group: { id: number; member_count: number } }>('/api/bid-chit/groups', {
        method: 'POST',
        body: JSON.stringify({ schemeId: sch.id, memberCount: c.high, startDate: '2026-12-01' }),
      });
      expect(highRes.status).toBe(201);
      expect(highRes.body.group.member_count).toBe(c.high);
    }

    // Verify BID_1L group with capacity 15 allows enrolling 12 memberships (> duration 10)
    const bid1LId = schemeByCode.get('BID_1L')!.id;
    const bid15 = await req<{ group: { id: number; member_count: number } }>('/api/bid-chit/groups', {
      method: 'POST',
      body: JSON.stringify({ schemeId: bid1LId, memberCount: 15, startDate: '2026-12-01' }),
    });
    expect(bid15.status).toBe(201);

    const cust = await req<{ customer: { id: number } }>('/api/customers', {
      method: 'POST',
      body: JSON.stringify({
        fullName: 'akshayan bidder',
        mobile: '9888810101',
        address: '12 anna nagar, chennai',
        registrationDate: '2026-12-01',
      }),
    });
    expect(cust.status).toBe(201);
    for (let i = 1; i <= 12; i += 1) {
      const m = await req(`/api/bid-chit/groups/${bid15.body.group.id}/members`, {
        method: 'POST',
        body: JSON.stringify({
          customerId: cust.body.customer.id,
          ...(i > 1 ? { indirectName: `slot ${i}` } : {}),
          joinedDate: '2026-12-01',
        }),
      });
      expect(m.status).toBe(201);
    }
    const detail12 = await req<{ group: { active_members: number; member_count: number; minimum_requirement_met: boolean } }>(
      `/api/bid-chit/groups/${bid15.body.group.id}`,
    );
    expect(detail12.body.group.active_members).toBe(12);
    expect(detail12.body.group.member_count).toBe(15);
    expect(detail12.body.group.minimum_requirement_met).toBe(true);
  });

  it('auto-uppercases customer text on create/edit/indirect/gas-bill while preserving emails/numbers, and runs safe uppercase migration SQL', async () => {
    const createRes = await req<{
      customer: {
        id: number;
        full_name: string;
        father_husband_name: string;
        gender: string;
        email: string;
        address: string;
        city: string;
        district: string;
        state: string;
        pin_code: string;
        notes: string;
      };
    }>('/api/customers', {
      method: 'POST',
      body: JSON.stringify({
        fullName: 'Akshayan',
        fatherHusbandName: 'Hemraj',
        gender: 'Male',
        mobile: '9777700001',
        email: 'Akshayan.User@Example.COM',
        address: '12, anna nagar, chennai',
        city: 'chennai',
        district: 'Chennai',
        state: 'tamil nadu',
        pinCode: '600040',
        registrationDate: '2026-12-01',
        notes: 'Test note 123',
      }),
    });
    expect(createRes.status).toBe(201);
    const c = createRes.body.customer;
    expect(c.full_name).toBe('AKSHAYAN');
    expect(c.father_husband_name).toBe('HEMRAJ');
    expect(c.gender).toBe('MALE');
    expect(c.email).toBe('akshayan.user@example.com');
    expect(c.address).toBe('12, ANNA NAGAR, CHENNAI');
    expect(c.city).toBe('CHENNAI');
    expect(c.district).toBe('CHENNAI');
    expect(c.state).toBe('TAMIL NADU');
    expect(c.pin_code).toBe('600040');
    expect(c.notes).toBe('TEST NOTE 123');

    const indirectRes = await req<{ indirectCustomer: { indirectName: string; fullName: string } }>(
      `/api/customers/${c.id}/indirect`,
      {
        method: 'POST',
        body: JSON.stringify({ indirectName: 'nithya devi' }),
      },
    );
    expect(indirectRes.status).toBe(201);
    expect(indirectRes.body.indirectCustomer.indirectName).toBe('NITHYA DEVI');
    expect(indirectRes.body.indirectCustomer.fullName).toBe('AKSHAYAN/NITHYA DEVI');

    // Simulate legacy lowercase DB rows & execute migration SQL
    await pgExecute(
      `UPDATE customers SET full_name = 'Legacy Mixed', address = '45 main st, madurai', city = 'madurai', indirect_customers_json = '[{"id":"uuid-keep-lower","indirectName":"subbu","fullName":"Legacy Mixed/subbu","createdAt":"2026-12-01T00:00:00.000Z"}]'::jsonb WHERE id = $1`,
      [c.id],
    );
    const migrationSql = fs.readFileSync(
      path.resolve(process.cwd(), 'supabase/migrations/011_membership_capacity_and_uppercase.sql'),
      'utf8',
    );
    await pgExecute(migrationSql);

    const afterMig = await pgQueryOne<{
      full_name: string;
      address: string;
      city: string;
      email: string;
      mobile: string;
      indirect_customers_json: Array<{ id: string; indirectName: string; fullName: string; createdAt: string }>;
    }>('SELECT full_name, address, city, email, mobile, indirect_customers_json FROM customers WHERE id = $1', [c.id]);

    expect(afterMig?.full_name).toBe('LEGACY MIXED');
    expect(afterMig?.address).toBe('45 MAIN ST, MADURAI');
    expect(afterMig?.city).toBe('MADURAI');
    expect(afterMig?.email).toBe('akshayan.user@example.com');
    expect(afterMig?.mobile).toBe('9777700001');
    expect(afterMig?.indirect_customers_json[0]).toEqual({
      id: 'uuid-keep-lower',
      indirectName: 'SUBBU',
      fullName: 'LEGACY MIXED/SUBBU',
      createdAt: '2026-12-01T00:00:00.000Z',
    });
  });

  it('counts membership records (3 + 5 = 8) rather than unique customers, handles inactive exclusions, and counts 1 shared slot as 1 membership', async () => {
    const custA = (
      await req<{ customer: { id: number } }>('/api/customers', {
        method: 'POST',
        body: JSON.stringify({
          fullName: 'AKSHAYAN MULTI',
          mobile: '9666600001',
          address: '10 T NAGAR, CHENNAI',
          registrationDate: '2026-12-01',
        }),
      })
    ).body.customer;

    const custB = (
      await req<{ customer: { id: number } }>('/api/customers', {
        method: 'POST',
        body: JSON.stringify({
          fullName: 'PRIYA MULTI',
          mobile: '9666600002',
          address: '20 ADYAR, CHENNAI',
          registrationDate: '2026-12-01',
        }),
      })
    ).body.customer;

    const fg = (
      await req<{ group: { id: number } }>('/api/fixed-chit/groups', {
        method: 'POST',
        body: JSON.stringify({ seriesCode: 'A', startDate: '2026-12-01', memberCapacity: 25 }),
      })
    ).body.group;

    // Enroll 3 Fixed memberships for Customer A
    for (let i = 1; i <= 3; i += 1) {
      const r = await req('/api/fixed-chit/memberships', {
        method: 'POST',
        body: JSON.stringify({
          customerId: custA.id,
          groupId: fg.id,
          withdrawalMonth: i + 1,
          registrationDate: '2026-12-01',
        }),
      });
      expect(r.status).toBe(201);
    }

    // Enroll 5 Fixed memberships for Customer B + 1 CANCELLED row + 1 shared membership (A + B)
    for (let i = 1; i <= 5; i += 1) {
      const r = await req('/api/fixed-chit/memberships', {
        method: 'POST',
        body: JSON.stringify({
          customerId: custB.id,
          groupId: fg.id,
          withdrawalMonth: i + 5,
          registrationDate: '2026-12-01',
        }),
      });
      expect(r.status).toBe(201);
    }

    // Cancelled membership must NOT count as active
    const toCancel = await req<{ membership: { id: number } }>('/api/fixed-chit/memberships', {
      method: 'POST',
      body: JSON.stringify({
        customerId: custB.id,
        groupId: fg.id,
        withdrawalMonth: 15,
        registrationDate: '2026-12-01',
      }),
    });
    expect(toCancel.status).toBe(201);
    await pgExecute(`UPDATE fixed_customers SET membership_status = 'CANCELLED' WHERE id = $1`, [
      toCancel.body.membership.id,
    ]);

    // 1 shared membership split between A & B -> counts as 1 slot (making 3 + 5 + 1 = 9)
    const sharedRes = await req('/api/fixed-chit/memberships', {
      method: 'POST',
      body: JSON.stringify({
        customerId: custA.id,
        isShared: true,
        secondaryCustomerId: custB.id,
        primarySharePct: 60,
        groupId: fg.id,
        withdrawalMonth: 16,
        registrationDate: '2026-12-01',
      }),
    });
    expect(sharedRes.status).toBe(201);

    const fgList = await req<{ groups: Array<{ id: number; member_count: number; active_members: number }> }>(
      '/api/fixed-chit/groups',
    );
    const groupRow = fgList.body.groups.find((g) => g.id === fg.id)!;
    expect(groupRow.member_count).toBe(9);
    expect(groupRow.active_members).toBe(9);

    const dashRes = await req<{
      metrics: { totalCustomers: number; activeMembersCount: number; totalMembersCount: number };
      charts: { chitComparison: { fixed: { members: number } } };
    }>('/api/dashboard/summary');
    expect(dashRes.status).toBe(200);
    expect(dashRes.body.metrics.totalCustomers).toBe(2); // 2 unique customer profiles
    expect(dashRes.body.metrics.activeMembersCount).toBe(9); // 9 active membership records
    expect(dashRes.body.metrics.totalMembersCount).toBe(9);
    expect(dashRes.body.charts.chitComparison.fixed.members).toBe(9);
  });

  it('allows Fixed Chit 20th, 21st, and 32+ memberships and Bid Chit memberships beyond scheme minimums with immediate count/status updates', async () => {
    const custPrimary = (
      await req<{ customer: { id: number } }>('/api/customers', {
        method: 'POST',
        body: JSON.stringify({
          fullName: 'MURUGAN PRIMARY',
          mobile: '9555510001',
          address: '10 RACE COURSE, MADURAI',
          registrationDate: '2026-12-01',
        }),
      })
    ).body.customer;

    const custPartner = (
      await req<{ customer: { id: number } }>('/api/customers', {
        method: 'POST',
        body: JSON.stringify({
          fullName: 'SELVI PARTNER',
          mobile: '9555510002',
          address: '12 KK NAGAR, MADURAI',
          registrationDate: '2026-12-01',
        }),
      })
    ).body.customer;

    // 1. Fixed Chit Group A (initial configured member_capacity = 20)
    const fgA = (
      await req<{ group: { id: number; member_capacity: number } }>('/api/fixed-chit/groups', {
        method: 'POST',
        body: JSON.stringify({ seriesCode: 'A', startDate: '2026-12-01', memberCapacity: 20 }),
      })
    ).body.group;
    expect(fgA.member_capacity).toBe(20);

    // Enroll 19 memberships -> Below Minimum (19 < 20)
    for (let i = 1; i <= 19; i += 1) {
      const r = await req('/api/fixed-chit/memberships', {
        method: 'POST',
        body: JSON.stringify({
          customerId: custPrimary.id,
          groupId: fgA.id,
          indirectName: i > 1 ? `Slot ${i}` : undefined,
          withdrawalMonth: ((i - 1) % 19) + 2,
          registrationDate: '2026-12-01',
        }),
      });
      expect(r.status).toBe(201);
    }

    let fxGroups = await req<{ groups: Array<{ id: number; member_count: number; active_members: number; min_members: number; minimum_requirement_met: boolean }> }>('/api/fixed-chit/groups');
    let fgState = fxGroups.body.groups.find((g) => g.id === fgA.id)!;
    expect(fgState.member_count).toBe(19);
    expect(fgState.min_members).toBe(20);
    expect(fgState.minimum_requirement_met).toBe(false);

    // 20th membership transitions group from Below Minimum -> Minimum Met
    const m20 = await req('/api/fixed-chit/memberships', {
      method: 'POST',
      body: JSON.stringify({
        customerId: custPrimary.id,
        groupId: fgA.id,
        indirectName: 'Slot 20',
        withdrawalMonth: 20,
        registrationDate: '2026-12-01',
      }),
    });
    expect(m20.status).toBe(201);

    fxGroups = await req('/api/fixed-chit/groups');
    fgState = fxGroups.body.groups.find((g) => g.id === fgA.id)!;
    expect(fgState.member_count).toBe(20);
    expect(fgState.minimum_requirement_met).toBe(true);

    // 21st..31st individual memberships + 32nd shared membership (counts as 1 slot) all succeed!
    for (let i = 21; i <= 31; i += 1) {
      const r = await req('/api/fixed-chit/memberships', {
        method: 'POST',
        body: JSON.stringify({
          customerId: custPrimary.id,
          groupId: fgA.id,
          indirectName: `Extra ${i}`,
          withdrawalMonth: ((i - 1) % 19) + 2,
          registrationDate: '2026-12-01',
        }),
      });
      expect(r.status).toBe(201);
    }
    const m32Shared = await req('/api/fixed-chit/memberships', {
      method: 'POST',
      body: JSON.stringify({
        customerId: custPrimary.id,
        isShared: true,
        secondaryCustomerId: custPartner.id,
        primarySharePct: 50,
        groupId: fgA.id,
        withdrawalMonth: 10,
        registrationDate: '2026-12-01',
      }),
    });
    expect(m32Shared.status).toBe(201);

    fxGroups = await req('/api/fixed-chit/groups');
    fgState = fxGroups.body.groups.find((g) => g.id === fgA.id)!;
    expect(fgState.member_count).toBe(32);
    expect(fgState.active_members).toBe(32);
    expect(fgState.minimum_requirement_met).toBe(true);

    // 2. Bid Chit schemes (₹1L min 10, ₹3L min 15, ₹4L min 16, ₹4.8L min 16): enroll beyond min!
    const schemesRes = await req<{
      schemes: Array<{ id: number; scheme_code: string; min_members: number }>;
    }>('/api/bid-chit/schemes');
    const bidTargets = [
      { code: 'BID_1L', min: 10, enrollTotal: 14 },
      { code: 'BID_3L', min: 15, enrollTotal: 18 },
      { code: 'BID_4L', min: 16, enrollTotal: 19 },
      { code: 'BID_4_8L', min: 16, enrollTotal: 20 },
    ];
    let totalBidMemberships = 0;
    for (const target of bidTargets) {
      const sch = schemesRes.body.schemes.find((s) => s.scheme_code === target.code)!;
      const bg = (
        await req<{ group: { id: number } }>('/api/bid-chit/groups', {
          method: 'POST',
          body: JSON.stringify({ schemeId: sch.id, memberCount: target.min, startDate: '2026-12-01' }),
        })
      ).body.group;

      for (let i = 1; i <= target.enrollTotal; i += 1) {
        const res = await req(`/api/bid-chit/groups/${bg.id}/members`, {
          method: 'POST',
          body: JSON.stringify({
            customerId: custPrimary.id,
            indirectName: i > 1 ? `${target.code} Slot ${i}` : undefined,
            joinedDate: '2026-12-01',
          }),
        });
        expect(res.status).toBe(201);
      }

      const bgDetail = await req<{
        group: { active_members: number; min_members: number; minimum_requirement_met: boolean };
      }>(`/api/bid-chit/groups/${bg.id}`);
      expect(bgDetail.body.group.active_members).toBe(target.enrollTotal);
      expect(bgDetail.body.group.min_members).toBe(target.min);
      expect(bgDetail.body.group.minimum_requirement_met).toBe(true);
      totalBidMemberships += target.enrollTotal;
    }

    // Dashboard totals reflect actual membership counts (32 Fixed + 71 Bid = 103) while customers = 2
    const dash = await req<{
      metrics: { totalCustomers: number; activeMembersCount: number; totalMembersCount: number };
      charts: { chitComparison: { fixed: { members: number }; bid: { members: number } } };
    }>('/api/dashboard/summary');
    expect(dash.status).toBe(200);
    expect(dash.body.metrics.totalCustomers).toBe(2);
    expect(dash.body.metrics.activeMembersCount).toBe(32 + totalBidMemberships);
    expect(dash.body.metrics.totalMembersCount).toBe(32 + totalBidMemberships);
    expect(dash.body.charts.chitComparison.fixed.members).toBe(32);
    expect(dash.body.charts.chitComparison.bid.members).toBe(totalBidMemberships);
  });

  it('returns distinct direct_customer_name and individual indirect slot_holder_name in Fixed Chit memberships and persists DD/MM/YYYY start dates cleanly', async () => {
    const cust = (
      await req<{ customer: { id: number; full_name: string } }>('/api/customers', {
        method: 'POST',
        body: JSON.stringify({
          fullName: 'Alpha Primary',
          mobile: '9444499001',
          address: '21 South Street',
          registrationDate: '2026-12-01',
        }),
      })
    ).body.customer;
    expect(cust.full_name).toBe('ALPHA PRIMARY');

    // Create Fixed and Bid groups with DD/MM/YYYY inputs and confirm stored ISO dates
    const fxCreate = await req<{ group: { id: number; start_date: string } }>('/api/fixed-chit/groups', {
      method: 'POST',
      body: JSON.stringify({ seriesCode: 'A', startDate: '15/02/2027', memberCapacity: 20 }),
    });
    expect(fxCreate.status).toBe(201);
    expect(fxCreate.body.group.start_date).toBe('2027-02-15');

    const schemesRes = await req<{ schemes: Array<{ id: number; scheme_code: string }> }>('/api/bid-chit/schemes');
    const bid1L = schemesRes.body.schemes.find((s) => s.scheme_code === 'BID_1L')!;
    const bidCreate = await req<{ group: { id: number; start_date: string } }>('/api/bid-chit/groups', {
      method: 'POST',
      body: JSON.stringify({ schemeId: bid1L.id, memberCount: 10, startDate: '25/12/2027' }),
    });
    expect(bidCreate.status).toBe(201);
    expect(bidCreate.body.group.start_date).toBe('2027-12-25');

    // Enroll 2 slots for Indirect Beta + 2 slots for Indirect Gamma + 1 Direct slot
    for (const indirectName of ['Beta Indirect', 'Beta Indirect', 'Gamma Indirect', 'Gamma Indirect', null]) {
      const enr = await req('/api/fixed-chit/memberships', {
        method: 'POST',
        body: JSON.stringify({
          customerId: cust.id,
          groupId: fxCreate.body.group.id,
          ...(indirectName ? { indirectName } : {}),
          withdrawalMonth: 5,
          registrationDate: '2027-02-15',
        }),
      });
      expect(enr.status).toBe(201);
    }

    const memList = await req<{
      memberships: Array<{
        id: number;
        membership_code: string;
        direct_customer_name: string;
        slot_holder_name: string | null;
      }>;
    }>(`/api/fixed-chit/memberships?groupId=${fxCreate.body.group.id}`);
    expect(memList.status).toBe(200);
    expect(memList.body.memberships).toHaveLength(5);
    for (const m of memList.body.memberships) {
      expect(m.direct_customer_name).toBe('ALPHA PRIMARY');
    }
    const { resolveFixedMembershipDisplay } = await import('../shared/indirectCustomers');
    const labels = memList.body.memberships.map((m) => resolveFixedMembershipDisplay(m).memberDisplayName);
    expect(labels.filter((l) => l === 'BETA INDIRECT')).toHaveLength(2);
    expect(labels.filter((l) => l === 'GAMMA INDIRECT')).toHaveLength(2);
    expect(labels.filter((l) => l === 'ALPHA PRIMARY')).toHaveLength(1);
  });
});
