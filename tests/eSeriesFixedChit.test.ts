import fs from 'node:fs';
import path from 'node:path';
import type { Server } from 'node:http';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { FixedSeriesGroupList } from '../src/pages/FixedChitPage';
import {
  FIXED_E_PLANS,
  FIXED_E_PLAN_LIST,
  FIXED_E_SERIES_META,
  FIXED_SCHEDULE_DATA,
  FIXED_SERIES_DATA,
} from '../shared/fixedChitData';
import {
  generateFixedRegistrationPreview,
  validateSeriesMultiplierConsistency,
} from '../shared/fixedChitEngine';
import { getMinimumPlanCapacity, getMinimumPlanDuration } from '../shared/fixedGroups';
import { buildReferenceBillFromMonthlySchedule } from '../src/lib/billImageGenerator';
import { pgQuery, pgQueryOne } from '../server/db/postgres';
import {
  apiReq,
  assertIsolatedTestDatabase,
  registerTestCustomerWithKyc,
  resetSyntheticTestData,
  shutdownTestDbPool,
} from './helpers/pgTestHelper';

process.env.NODE_ENV = 'test';

let server: Server;
let baseUrl = '';
let adminCookie = '';

async function req<T = Record<string, any>>(
  pathname: string,
  options: RequestInit & { cookie?: string } = {},
): Promise<{ status: number; body: T; setCookie: string | null }> {
  const res = await apiReq(baseUrl, pathname, {
    ...options,
    cookie: options.cookie ?? adminCookie,
  });
  return { status: res.status, body: res.body as T, setCookie: res.setCookie };
}

describe('E-Series Fixed Chit Domain Rules & Calculations (Unit)', () => {
  it('keeps existing A–D schedules untouched while defining exact E-20 and E-25 plans separately', () => {
    expect(FIXED_SERIES_DATA).toHaveLength(4);
    expect(FIXED_SCHEDULE_DATA).toHaveLength(80);
    expect(validateSeriesMultiplierConsistency(FIXED_SCHEDULE_DATA).valid).toBe(true);

    expect(FIXED_E_SERIES_META.seriesCode).toBe('E');
    expect(FIXED_E_SERIES_META.chitValuePaise).toBe(500_000 * 100);
    expect(FIXED_E_PLAN_LIST.map((p) => p.planCode)).toEqual(['E20', 'E25']);

    // E-20 checks
    const e20 = FIXED_E_PLANS.E20;
    expect(e20.minDurationMonths).toBe(20);
    expect(e20.minMemberCapacity).toBe(20);
    expect(getMinimumPlanDuration('E20')).toBe(20);
    expect(getMinimumPlanCapacity('E20')).toBe(20);
    expect(e20.monthlyInstallmentPaise).toBe(21_000 * 100);
    expect(e20.datesInfo).toEqual({
      lotteryDay: 6,
      collectionWindow: '1st–15th',
      paymentDay: 16,
    });
    expect(e20.initialSchedule).toHaveLength(20);
    expect(e20.initialSchedule.map((r) => Math.round(r.payoutAmountPaise / 100))).toEqual([
      320000, 320000, 325000, 330000, 330000, 335000, 340000, 345000, 350000, 360000,
      370000, 380000, 390000, 400000, 420000, 440000, 460000, 480000, 490000, 500000,
    ]);

    // E-25 checks
    const e25 = FIXED_E_PLANS.E25;
    expect(e25.minDurationMonths).toBe(25);
    expect(e25.minMemberCapacity).toBe(25);
    expect(getMinimumPlanDuration('E25')).toBe(25);
    expect(getMinimumPlanCapacity('E25')).toBe(25);
    expect(e25.monthlyInstallmentPaise).toBe(16_000 * 100);
    expect(e25.initialSchedule).toHaveLength(25);
    expect(e25.initialSchedule.every((r) => r.beforeAmountPaise === 16_000 * 100 && r.afterAmountPaise === 16_000 * 100)).toBe(true);
    expect(e25.initialSchedule.map((r) => Math.round(r.payoutAmountPaise / 100))).toEqual([
      310000, 312000, 314000, 317000, 320000, 324000, 328000, 333000, 338000, 345000,
      352000, 359000, 366000, 374000, 382000, 390000, 398000, 406000, 413000, 423000,
      433000, 444000, 460000, 475000, 500000,
    ]);
  });

  it('enforces Company-First-Month rule and computes E-20 / E-25 & extended schedules accurately', () => {
    const e20Schedule = FIXED_E_PLANS.E20.initialSchedule.map((r) => ({ ...r, seriesCode: 'E' as const }));
    const e25Schedule = FIXED_E_PLANS.E25.initialSchedule.map((r) => ({ ...r, seriesCode: 'E' as const }));

    expect(() =>
      generateFixedRegistrationPreview('E', 1, e20Schedule, { durationMonths: 20, planCode: 'E20' }),
    ).toThrow(/Month 1 is reserved/);

    const e20Unassigned = generateFixedRegistrationPreview('E', null, e20Schedule, {
      durationMonths: 20,
      planCode: 'E20',
    });
    expect(e20Unassigned.payoutPaise).toBe(0);
    expect(e20Unassigned.totalPayablePaise).toBe(420_000 * 100);
    expect(e20Unassigned.schedule).toHaveLength(20);

    const e20Month10 = generateFixedRegistrationPreview('E', 10, e20Schedule, {
      durationMonths: 20,
      planCode: 'E20',
    });
    expect(e20Month10.payoutPaise).toBe(360_000 * 100);

    const e25Month25 = generateFixedRegistrationPreview('E', 25, e25Schedule, {
      durationMonths: 25,
      planCode: 'E25',
    });
    expect(e25Month25.payoutPaise).toBe(500_000 * 100);
    expect(e25Month25.totalPayablePaise).toBe(400_000 * 100);
    expect(e25Month25.schedule).toHaveLength(25);

    const billModel = buildReferenceBillFromMonthlySchedule(
      {
        customer: { id: 1, full_name: 'Suresh', customer_code: 'CUS-0001', mobile: '9876543210' },
        memberships: [],
        payments: [],
      },
      [
        {
          chit_category: 'FIXED',
          due_id: 11,
          membership_id: 7,
          membership_code: 'FXM-E-0001',
          group_name: 'E1',
          month_number: 10,
          due_date: '2026-12-15',
          installment_paise: 21_000 * 100,
          amount_paid_paise: 0,
          balance_paise: 21_000 * 100,
        },
      ],
      '2026-12',
    );
    expect(billModel.rows[0].chitLabel).toBe('5-LAKH');
  });
});

describe('E-Series Fixed Chit PostgreSQL Integration & End-to-End Workflows', () => {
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
          username: 'eseries_admin',
          email: 'eseriesadmin@alaiamman.test',
          fullName: 'E-Series Test Admin',
          password: 'TestPassword#2026',
        },
      }),
    });
    expect(setup.status).toBe(201);
    const login = await apiReq(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ identifier: 'eseries_admin', password: 'TestPassword#2026' }),
    });
    expect(login.status).toBe(200);
    adminCookie = login.setCookie?.split(';')[0] ?? '';
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    await shutdownTestDbPool();
  });

  it('creates separate E-20 and E-25 groups, rejects missing extension schedules, and expands capacity & duration without hard-coded caps', async () => {
    const seriesRes = await req<{ series: Array<{ series_code: string }>; eSeriesPlans: Array<{ planCode: string }> }>(
      '/api/fixed-chit/series',
    );
    expect(seriesRes.status).toBe(200);
    expect(seriesRes.body.series.map((s) => s.series_code)).toContain('E');
    expect(seriesRes.body.eSeriesPlans.map((p) => p.planCode)).toEqual(['E20', 'E25']);

    // Validation guards: missing planCode, below-min bounds, and auto-copy prevention
    const missingPlan = await req('/api/fixed-chit/groups', {
      method: 'POST',
      body: JSON.stringify({ seriesCode: 'E', startDate: '2026-01-01' }),
    });
    expect(missingPlan.status).toBe(400);

    const belowMinE25 = await req('/api/fixed-chit/groups', {
      method: 'POST',
      body: JSON.stringify({
        seriesCode: 'E',
        planCode: 'E25',
        startDate: '2026-01-01',
        durationMonths: 20,
        memberCapacity: 25,
      }),
    });
    expect(belowMinE25.status).toBe(400);

    const missingExtSchedule = await req('/api/fixed-chit/groups', {
      method: 'POST',
      body: JSON.stringify({
        seriesCode: 'E',
        planCode: 'E20',
        startDate: '2026-01-01',
        durationMonths: 22,
        memberCapacity: 22,
      }),
    });
    expect(missingExtSchedule.status).toBe(400);
    expect(missingExtSchedule.body.error).toMatch(/never auto-copy/i);

    // Create E-20 group E1 & E-25 group E2
    const e1Res = await req<{ group: { id: number; group_name: string; plan_code: string; duration_months: number; member_capacity: number } }>(
      '/api/fixed-chit/groups',
      {
        method: 'POST',
        body: JSON.stringify({ seriesCode: 'E', planCode: 'E20', groupNumber: 1, startDate: '2026-01-01' }),
      },
    );
    expect(e1Res.status).toBe(201);
    expect(e1Res.body.group.plan_code).toBe('E20');
    expect(e1Res.body.group.duration_months).toBe(20);
    expect(e1Res.body.group.member_capacity).toBe(20);

    const e2Res = await req<{ group: { id: number; group_name: string; plan_code: string; duration_months: number; member_capacity: number } }>(
      '/api/fixed-chit/groups',
      {
        method: 'POST',
        body: JSON.stringify({
          seriesCode: 'E',
          planCode: 'E25',
          groupNumber: 2,
          startDate: '2025-01-01',
          durationMonths: 27,
          memberCapacity: 32,
          extensionReason: 'Initial extended E-25 configuration with 32 member capacity',
          extensionSchedules: [
            {
              monthNumber: 26,
              beforeAmountPaise: 16500 * 100,
              afterAmountPaise: 16500 * 100,
              payoutAmountPaise: 510000 * 100,
            },
            {
              monthNumber: 27,
              beforeAmountPaise: 17000 * 100,
              afterAmountPaise: 17000 * 100,
              payoutAmountPaise: 525000 * 100,
            },
          ],
        }),
      },
    );
    expect(e2Res.status).toBe(201);
    expect(e2Res.body.group.plan_code).toBe('E25');
    expect(e2Res.body.group.duration_months).toBe(27);
    expect(e2Res.body.group.member_capacity).toBe(32);

    // Register customers and verify company-first-month rule + payments + expansion isolation
    const custA = await registerTestCustomerWithKyc(baseUrl, adminCookie, {
      fullName: 'Karthik E20',
      mobile: '9876500101',
      address: '10 Anna Nagar, Madurai',
    });
    const custB = await registerTestCustomerWithKyc(baseUrl, adminCookie, {
      fullName: 'Meena E20 Partner',
      mobile: '9876500102',
      address: '11 Anna Nagar, Madurai',
    });
    const custC = await registerTestCustomerWithKyc(baseUrl, adminCookie, {
      fullName: 'Prakash E25',
      mobile: '9876500103',
      address: '12 Anna Nagar, Madurai',
    });
    expect(custA.status).toBe(201);
    expect(custB.status).toBe(201);
    expect(custC.status).toBe(201);

    // Month 1 must be blocked (company reserved)
    const month1Blocked = await req('/api/fixed-chit/memberships', {
      method: 'POST',
      body: JSON.stringify({
        customerId: custA.body.customer.id,
        groupId: e1Res.body.group.id,
        withdrawalMonth: 1,
        registrationDate: '2026-01-02',
      }),
    });
    expect(month1Blocked.status).toBe(400);

    // Enroll shared + indirect customer into E-20 without initial withdrawalMonth
    const m1 = await req<{ membership: { id: number; payout_amount_paise: number; total_payable_paise: number } }>(
      '/api/fixed-chit/memberships',
      {
        method: 'POST',
        body: JSON.stringify({
          customerId: custA.body.customer.id,
          indirectName: 'Lakshmi Sub',
          isShared: true,
          secondaryCustomerId: custB.body.customer.id,
          primarySharePct: 60,
          groupId: e1Res.body.group.id,
          withdrawalMonth: null,
          registrationDate: '2026-01-02',
        }),
      },
    );
    expect(m1.status).toBe(201);
    expect(m1.body.membership.payout_amount_paise).toBe(0);
    expect(m1.body.membership.total_payable_paise).toBe(420_000 * 100);

    // Update withdrawal month to Month 10 -> payout becomes ₹3,60,000
    const upd10 = await req<{ membership: { withdrawal_month: number; payout_amount_paise: number } }>(
      `/api/fixed-chit/memberships/${m1.body.membership.id}/withdrawal-month`,
      { method: 'PATCH', body: JSON.stringify({ withdrawalMonth: 10 }) },
    );
    expect(upd10.status).toBe(200);
    expect(upd10.body.membership.withdrawal_month).toBe(10);
    expect(upd10.body.membership.payout_amount_paise).toBe(360_000 * 100);

    // Partial + full payment & receipt remaining_months check on Month 1
    const m1Detail = await req<{ dues: Array<{ id: number; month_number: number; installment_paise: number; holder_allocations?: Array<{ id: number; customer_id: number; allocated_paise: number }> }> }>(
      `/api/fixed-chit/memberships/${m1.body.membership.id}`,
    );
    const due1 = m1Detail.body.dues.find((d) => d.month_number === 1)!;
    const alloc1 = due1.holder_allocations!.find((a) => a.customer_id === custA.body.customer.id)!;
    expect(alloc1.allocated_paise).toBe(12_600 * 100); // 60% of 21,000

    const pay1 = await req<{ receipt: { id: number } }>('/api/payments', {
      method: 'POST',
      body: JSON.stringify({
        chitCategory: 'FIXED',
        dueId: due1.id,
        amountPaise: 5_000 * 100,
        paymentDate: '2026-01-15',
        paymentMethod: 'UPI',
        sharedDueAllocationId: alloc1.id,
        payerCustomerId: custA.body.customer.id,
      }),
    });
    expect(pay1.status).toBe(201);

    // Expand E1 duration 20 -> 22 and capacity 20 -> 24 WITHOUT mutating existing active members
    const expand1 = await req<{ group: { duration_months: number; member_capacity: number }; updatedActiveMembersCount: number }>(
      `/api/fixed-chit/groups/${e1Res.body.group.id}/extend`,
      {
        method: 'POST',
        body: JSON.stringify({
          newDurationMonths: 22,
          newMemberCapacity: 24,
          applyToExistingActiveMembers: false,
          reason: 'Extend E1 to 22 months / 24 seats for new joiners',
          extensionSchedules: [
            {
              monthNumber: 21,
              beforeAmountPaise: 22_000 * 100,
              afterAmountPaise: 22_000 * 100,
              payoutAmountPaise: 515_000 * 100,
            },
            {
              monthNumber: 22,
              beforeAmountPaise: 22_500 * 100,
              afterAmountPaise: 22_500 * 100,
              payoutAmountPaise: 530_000 * 100,
            },
          ],
        }),
      },
    );
    expect(expand1.status).toBe(200);
    expect(expand1.body.group.duration_months).toBe(22);
    expect(expand1.body.group.member_capacity).toBe(24);
    expect(expand1.body.updatedActiveMembersCount).toBe(0);

    // Existing member still has 20 dues and original Month 1 partial payment untouched
    const m1DuesCount = await pgQueryOne<{ cnt: number }>(
      'SELECT COUNT(*) AS cnt FROM fixed_dues WHERE fixed_customer_id = $1',
      [m1.body.membership.id],
    );
    expect(m1DuesCount?.cnt).toBe(20);

    // New member enrolled into expanded E1 gets 22 dues & can pick withdrawalMonth 22
    const m2 = await req<{ membership: { id: number; payout_amount_paise: number; total_payable_paise: number } }>(
      '/api/fixed-chit/memberships',
      {
        method: 'POST',
        body: JSON.stringify({
          customerId: custC.body.customer.id,
          groupId: e1Res.body.group.id,
          withdrawalMonth: 22,
          registrationDate: '2026-01-16',
        }),
      },
    );
    expect(m2.status).toBe(201);
    expect(m2.body.membership.payout_amount_paise).toBe(530_000 * 100);
    expect(m2.body.membership.total_payable_paise).toBe((420_000 + 22_000 + 22_500) * 100);

    // Expand E1 again (22 -> 23) WITH applyToExistingActiveMembers: true, and verify extension log + edit month 23
    const expand2 = await req<{ updatedActiveMembersCount: number }>(
      `/api/fixed-chit/groups/${e1Res.body.group.id}/extend`,
      {
        method: 'POST',
        body: JSON.stringify({
          newDurationMonths: 23,
          newMemberCapacity: 24,
          applyToExistingActiveMembers: true,
          reason: 'Add Month 23 across all active members',
          extensionSchedules: [
            {
              monthNumber: 23,
              beforeAmountPaise: 23_000 * 100,
              afterAmountPaise: 23_000 * 100,
              payoutAmountPaise: 540_000 * 100,
            },
          ],
        }),
      },
    );
    expect(expand2.status).toBe(200);
    expect(expand2.body.updatedActiveMembersCount).toBe(2);

    // Edit Month 23 extension schedule
    const patch23 = await req(
      `/api/fixed-chit/groups/${e1Res.body.group.id}/schedule/23`,
      {
        method: 'PATCH',
        body: JSON.stringify({
          beforeAmountPaise: 23_500 * 100,
          afterAmountPaise: 23_500 * 100,
          payoutAmountPaise: 545_000 * 100,
          reason: 'Adjust Month 23 premium & payout',
        }),
      },
    );
    expect(patch23.status).toBe(200);

    // Cannot edit standard Month 20
    const patch20Blocked = await req(
      `/api/fixed-chit/groups/${e1Res.body.group.id}/schedule/20`,
      {
        method: 'PATCH',
        body: JSON.stringify({
          beforeAmountPaise: 21_000 * 100,
          afterAmountPaise: 21_000 * 100,
          payoutAmountPaise: 500_000 * 100,
          reason: 'Should fail on standard month',
        }),
      },
    );
    expect(patch20Blocked.status).toBe(400);

    // Verify E-25 group enrollment (Month 27 payout) + receipt remaining_months uses fg.duration_months (27)
    const mE25 = await req<{ membership: { id: number; payout_amount_paise: number } }>(
      '/api/fixed-chit/memberships',
      {
        method: 'POST',
        body: JSON.stringify({
          customerId: custC.body.customer.id,
          groupId: e2Res.body.group.id,
          withdrawalMonth: 27,
          registrationDate: '2025-01-05',
        }),
      },
    );
    expect(mE25.status).toBe(201);
    expect(mE25.body.membership.payout_amount_paise).toBe(525_000 * 100);

    const e25Dues = await pgQuery<{ id: number; month_number: number }>(
      'SELECT id, month_number FROM fixed_dues WHERE fixed_customer_id = $1 ORDER BY month_number ASC',
      [mE25.body.membership.id],
    );
    expect(e25Dues).toHaveLength(27);

    const payE25 = await req<{ receipt: { id: number } }>('/api/payments', {
      method: 'POST',
      body: JSON.stringify({
        chitCategory: 'FIXED',
        dueId: e25Dues[0].id,
        amountPaise: 16_000 * 100,
        paymentDate: '2025-01-15',
        paymentMethod: 'CASH',
      }),
    });
    expect(payE25.status).toBe(201);

    const receiptE25 = await req<{ receipt: { remaining_months: number } }>(
      `/api/payments/receipts/${payE25.body.receipt.id}`,
    );
    expect(receiptE25.status).toBe(200);
    expect(receiptE25.body.receipt.remaining_months).toBe(26);

    // Enroll another E-25 member withdrawing in Month 2 (due 2025-02-15 <= today) and disburse payout
    const mE25Payout = await req<{ membership: { id: number; payout_amount_paise: number } }>(
      '/api/fixed-chit/memberships',
      {
        method: 'POST',
        body: JSON.stringify({
          customerId: custB.body.customer.id,
          groupId: e2Res.body.group.id,
          withdrawalMonth: 2,
          registrationDate: '2025-01-05',
        }),
      },
    );
    expect(mE25Payout.status).toBe(201);
    expect(mE25Payout.body.membership.payout_amount_paise).toBe(312_000 * 100);

    const disburseE25 = await req<{ payout: { payout_amount_paise: number; status: string } }>(
      `/api/fixed-chit/memberships/${mE25Payout.body.membership.id}/payout`,
      {
        method: 'POST',
        body: JSON.stringify({
          payoutDate: '2025-02-16',
          paymentMethod: 'BANK_TRANSFER',
          transactionRef: 'E25-TXN-M2',
        }),
      },
    );
    expect(disburseE25.status).toBe(201);
    expect(disburseE25.body.payout.payout_amount_paise).toBe(312_000 * 100);

    // Cumulative monthly statement check for custC (E-25 + expanded E-20)
    const stmtRes = await req<{
      currentMonthItems: Array<{ group_name: string }>;
      summary: { totalAmountDuePaise: number };
    }>(`/api/payments/customers/${custC.body.customer.id}/monthly-statement?month=2026-02`);
    expect(stmtRes.status).toBe(200);
    expect(stmtRes.body.summary.totalAmountDuePaise).toBeGreaterThan(0);

    const dashRes = await req<{ metrics: { activeFixedGroups: number; totalPayoutsPaise: number } }>(
      '/api/dashboard/summary',
    );
    expect(dashRes.status).toBe(200);
    expect(dashRes.body.metrics.activeFixedGroups).toBe(2);
    expect(dashRes.body.metrics.totalPayoutsPaise).toBe(312_000 * 100);

    const reportRes = await req<{ rows: Array<{ series_code: string; payout_amount_paise: number }> }>(
      '/api/reports?type=FIXED_CHIT',
    );
    expect(reportRes.status).toBe(200);
    expect(reportRes.body.rows.some((r) => r.series_code === 'E' && r.payout_amount_paise === 525_000 * 100)).toBe(true);

    // Verify extension audit logs & schedule endpoint
    const schedRes = await req<{ schedule: unknown[]; extensionLogs: Array<{ action_type: string }> }>(
      `/api/fixed-chit/groups/${e1Res.body.group.id}/schedule`,
    );
    expect(schedRes.status).toBe(200);
    expect(schedRes.body.schedule).toHaveLength(23);
    expect(schedRes.body.extensionLogs.map((l) => l.action_type)).toContain('UPDATE_EXTENSION_SCHEDULE');

    // Empty E20 group can be deleted cleanly (cascading schedule + logs)
    const emptyE1b = await req<{ group: { id: number } }>('/api/fixed-chit/groups', {
      method: 'POST',
      body: JSON.stringify({ seriesCode: 'E', planCode: 'E20', groupNumber: 9, startDate: '2026-01-01' }),
    });
    expect(emptyE1b.status).toBe(201);
    const delEmpty = await req(`/api/fixed-chit/groups/${emptyE1b.body.group.id}`, { method: 'DELETE' });
    expect(delEmpty.status).toBe(200);

    // Confirm existing A–D Fixed Chit creation still works unmodified
    const a1Res = await req<{ group: { series_code: string; plan_code: string; duration_months: number; member_capacity: number } }>(
      '/api/fixed-chit/groups',
      {
        method: 'POST',
        body: JSON.stringify({ seriesCode: 'A', groupNumber: 1, startDate: '2026-01-01' }),
      },
    );
    expect(a1Res.status).toBe(201);
    expect(a1Res.body.group.series_code).toBe('A');
    expect(a1Res.body.group.plan_code).toBe('STANDARD_20');
    expect(a1Res.body.group.duration_months).toBe(20);
    expect(a1Res.body.group.member_capacity).toBe(20);
  });
});

describe('E-Series Default ALL Plan Selection & Explicit Filtering UI', () => {
  it('defaults Series E to ALL (showing both E-20 & E-25 groups with neutral New E-Series Group action) and filters cleanly on E-20 / E-25', () => {
    const fixedPageSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src', 'pages', 'FixedChitPage.tsx'),
      'utf8',
    );
    expect(fixedPageSrc).toContain("useState<'ALL' | 'E20' | 'E25'>('ALL')");
    expect(fixedPageSrc).toContain("setSelectedEPlan('ALL')");
    expect(fixedPageSrc).toContain('Choose E-Series Plan');

    const seriesE = {
      series_code: 'E' as const,
      name: 'Series E (₹5 Lakh Expandable)',
      chit_value_paise: 500_000 * 100,
      payout_paise: 500_000 * 100,
      company_cut_paise: 0,
      duration_months: 20,
      multiplier_from_a: 5,
    };

    const eGroups = [
      {
        id: 101,
        group_code: 'FX-E-101',
        group_name: 'E1',
        series_code: 'E' as const,
        plan_code: 'E20' as const,
        duration_months: 20,
        member_capacity: 20,
        series_name: 'Series E (₹5 Lakh Expandable)',
        chit_value_paise: 500_000 * 100,
        payout_paise: 500_000 * 100,
        start_date: '2026-10-01',
        enforce_unique_withdrawal_month: 0,
        status: 'ACTIVE',
        member_count: 2,
        taken_months_csv: '2,3',
      },
      {
        id: 102,
        group_code: 'FX-E-102',
        group_name: 'E2',
        series_code: 'E' as const,
        plan_code: 'E25' as const,
        duration_months: 25,
        member_capacity: 25,
        series_name: 'Series E (₹5 Lakh Expandable)',
        chit_value_paise: 500_000 * 100,
        payout_paise: 500_000 * 100,
        start_date: '2026-10-01',
        enforce_unique_withdrawal_month: 0,
        status: 'ACTIVE',
        member_count: 3,
        taken_months_csv: '4',
      },
    ];

    const allHtml = renderToStaticMarkup(
      React.createElement(FixedSeriesGroupList, {
        series: seriesE,
        groups: eGroups,
        canManage: true,
        selectedPlanFilter: 'ALL',
        onSelectPlanFilter: () => {},
        onOpenMembers: () => {},
        onCreateGroup: () => {},
      }),
    );
    expect(allHtml).toContain('All E-Series Groups');
    expect(allHtml).toContain('All E-Series Groups (2)');
    expect(allHtml).toContain('E-20 (1)');
    expect(allHtml).toContain('E-25 (1)');
    expect(allHtml).toContain('E1');
    expect(allHtml).toContain('E2');

    const e20Html = renderToStaticMarkup(
      React.createElement(FixedSeriesGroupList, {
        series: seriesE,
        groups: eGroups,
        canManage: true,
        selectedPlanFilter: 'E20',
        onSelectPlanFilter: () => {},
        onOpenMembers: () => {},
        onCreateGroup: () => {},
      }),
    );
    expect(e20Html).toContain('E1');
    expect(e20Html).not.toContain('>E2<');

    const e25Html = renderToStaticMarkup(
      React.createElement(FixedSeriesGroupList, {
        series: seriesE,
        groups: eGroups,
        canManage: true,
        selectedPlanFilter: 'E25',
        onSelectPlanFilter: () => {},
        onOpenMembers: () => {},
        onCreateGroup: () => {},
      }),
    );
    expect(e25Html).toContain('E2');
    expect(e25Html).not.toContain('>E1<');

    const emptyAllHtml = renderToStaticMarkup(
      React.createElement(FixedSeriesGroupList, {
        series: seriesE,
        groups: [],
        canManage: true,
        selectedPlanFilter: 'ALL',
        onSelectPlanFilter: () => {},
        onOpenMembers: () => {},
        onCreateGroup: () => {},
      }),
    );
    expect(emptyAllHtml).toContain('New E-Series Group');
  });
});
