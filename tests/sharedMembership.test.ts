import fs from 'node:fs';
import path from 'node:path';
import type { Server } from 'node:http';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/context/AuthContext', () => ({
  useAuth: () => ({
    hasPermission: () => true,
    user: { id: 1, username: 'shared_admin', fullName: 'Shared Admin', permissions: ['payments.record', 'receipts.view', 'fixed_chit.manage', 'bid_chit.manage'] },
  }),
}));
import { CustomerMonthlyPayments, type ScheduledDue } from '../src/components/CustomerMonthlyPayments';
import { MemberInstallmentManager } from '../src/components/MemberInstallmentManager';
import { MemberPicker, type MemberPickerCustomer } from '../src/components/MemberPicker';
import { SharedMembershipSelector, createInitialSharedMembershipState } from '../src/components/SharedMembershipSelector';
import { buildReferenceBillFromMonthlySchedule, buildReferenceBillFromReceiptPayload } from '../src/lib/billImageGenerator';
import {
  formatSharedGroupName,
  formatSharedMemberDisplayName,
  parseValidFirstSharePct,
  splitAmountBySharePct,
  validateSharedMembershipInput,
} from '../shared/sharedMembership';
import { pgExecute, pgQuery, pgQueryOne } from '../server/db/postgres';
import { businessNow } from '../shared/businessDate';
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

describe('Shared Membership Unit Validation & Rounding Rules', () => {
  it('enforces strict integer percentages (1-99), no silent coercion, and blocks missing or identical holders', () => {
    expect(parseValidFirstSharePct('')).toMatchObject({ ok: false });
    expect(parseValidFirstSharePct('   ')).toMatchObject({ ok: false });
    expect(parseValidFirstSharePct('0')).toMatchObject({ ok: false });
    expect(parseValidFirstSharePct('100')).toMatchObject({ ok: false });
    expect(parseValidFirstSharePct('-5')).toMatchObject({ ok: false });
    expect(parseValidFirstSharePct('60.5')).toMatchObject({ ok: false });
    expect(parseValidFirstSharePct('abc')).toMatchObject({ ok: false });

    expect(parseValidFirstSharePct('1')).toEqual({ ok: true, firstPct: 1, secondPct: 99 });
    expect(parseValidFirstSharePct('60')).toEqual({ ok: true, firstPct: 60, secondPct: 40 });
    expect(parseValidFirstSharePct('99')).toEqual({ ok: true, firstPct: 99, secondPct: 1 });

    expect(
      validateSharedMembershipInput({
        isShared: true,
        primaryCustomerId: 10,
        secondaryCustomerId: null,
        firstSharePctInput: '50',
      }),
    ).toMatchObject({ ok: false });

    expect(
      validateSharedMembershipInput({
        isShared: true,
        primaryCustomerId: 10,
        secondaryCustomerId: 10,
        firstSharePctInput: '50',
      }),
    ).toMatchObject({ ok: false });

    expect(
      validateSharedMembershipInput({
        isShared: true,
        primaryCustomerId: 10,
        secondaryCustomerId: 11,
        firstSharePctInput: '75',
      }),
    ).toEqual({ ok: true, firstPct: 75, secondPct: 25 });
  });

  it('splits whole-rupee amounts using Math.round for first holder and exact remainder for second holder', () => {
    const oddHalf = splitAmountBySharePct(101 * 100, 50);
    expect(oddHalf).toEqual({
      firstPct: 50,
      secondPct: 50,
      firstPaise: 51 * 100,
      secondPaise: 50 * 100,
      totalPaise: 101 * 100,
    });
    expect(oddHalf.firstPaise + oddHalf.secondPaise).toBe(oddHalf.totalPaise);

    const odd6040 = splitAmountBySharePct(4999 * 100, 60);
    expect(odd6040).toEqual({
      firstPct: 60,
      secondPct: 40,
      firstPaise: 2999 * 100,
      secondPaise: 2000 * 100,
      totalPaise: 4999 * 100,
    });

    for (const totalRupees of [5000, 4830, 6000, 9660, 12000, 96000, 16541]) {
      for (const pct of [50, 60, 75, 80, 40, 25]) {
        const res = splitAmountBySharePct(totalRupees * 100, pct);
        expect(res.firstPaise % 100).toBe(0);
        expect(res.secondPaise % 100).toBe(0);
        expect(res.firstPaise + res.secondPaise).toBe(totalRupees * 100);
        expect(res.firstPaise).toBe(Math.round((totalRupees * pct) / 100) * 100);
      }
    }

    expect(formatSharedGroupName('A12', true)).toBe('A12 (Shared Membership)');
    expect(formatSharedGroupName('A12 (Shared Membership)', true)).toBe('A12 (Shared Membership)');
    expect(formatSharedGroupName('A12', false)).toBe('A12');
    expect(
      formatSharedMemberDisplayName({
        primaryName: 'Ravi',
        secondaryName: 'Kumar',
        primaryPct: 60,
        secondaryPct: 40,
        isShared: true,
      }),
    ).toBe('Ravi (60%) & Kumar (40%)');
  });

  it('Change 1, Change 2 & Shared UI markup render accurately', () => {
    const htmlMonthly = renderToStaticMarkup(
      React.createElement(CustomerMonthlyPayments, {
        customer: { id: 1, full_name: 'Ravi', customer_code: 'CUS-0001', mobile: '9876543210' },
        memberships: [
          {
            id: 10,
            category: 'FIXED',
            group_name: 'A12',
            membership_code: 'FXM-A-0001',
            duration_months: 20,
            joined_date: '2026-10-01',
            group_start_date: '2026-10-01',
            chit_value_paise: 100_000 * 100,
          },
        ],
        payments: [],
        canDownload: true,
        schedule: [
          {
            chit_category: 'FIXED',
            due_id: 501,
            membership_id: 10,
            membership_code: 'FXM-A-0001',
            group_name: 'A12',
            month_number: 3,
            due_date: `${businessNow().date.slice(0, 7)}-15`,
            installment_paise: 300_000,
            amount_paid_paise: 150_000,
            balance_paise: 150_000,
            is_shared: true,
            share_pct: 60,
            shared_total_paise: 500_000,
            receipt_id: 88,
            receipt_number: 'RCP-2026-00088',
          } satisfies ScheduledDue,
        ],
      }),
    );

    expect(htmlMonthly).not.toContain('Download Receipt');
    expect(htmlMonthly).toContain('Download Monthly Bill');
    expect(htmlMonthly).toContain('A12 (Shared Membership)');

    const decBill = buildReferenceBillFromMonthlySchedule(
      {
        customer: { id: 1, full_name: 'Ravi', customer_code: 'CUS-0001', mobile: '9876543210' },
        memberships: [],
        payments: [],
      },
      [
        {
          chit_category: 'FIXED',
          due_id: 501,
          membership_id: 10,
          membership_code: 'FXM-A-0001',
          group_name: 'A12',
          month_number: 3,
          due_date: '2026-12-15',
          installment_paise: 300_000,
          amount_paid_paise: 0,
          balance_paise: 300_000,
          is_shared: true,
          share_pct: 60,
        },
      ],
      '2026-12',
    );
    expect(decBill.monthBanner).toBe('DECEMBER - 2026');
    expect(decBill.rows[0].groupName).toBe('A12 (Shared Membership)');
    expect(decBill.rows[0].amountPaise).toBe(300_000);

    const janReceipt = buildReferenceBillFromReceiptPayload({
      history: [],
      status: 'COMPLETED',
      receiptNumber: 'RCP-2027-00010',
      companyName: 'ALAIAMMAN CHIT FUND',
      companyAddress: 'Chennai',
      companyPhone: '9566085667',
      companyEmail: '',
      customerName: 'Ravi',
      customerCode: 'CUS-0001',
      customerMobile: '9876543210',
      groupName: 'A12',
      chitCategory: 'FIXED',
      monthNumber: 4,
      dueDate: '2027-01-15',
      issuedDate: '2027-01-15',
      amountPaise: 300_000,
      remainingMonths: 16,
      paymentMethod: 'UPI',
      transactionRef: null,
      footerNote: '',
      isShared: true,
      sharePct: 60,
      holderSharePaise: 300_000,
      sharedTotalPaise: 500_000,
    });
    expect(janReceipt.monthBanner).toBe('JANUARY - 2027');
    expect(janReceipt.rows[0].groupName).toBe('A12 (Shared Membership)');
    expect(janReceipt.metaLineRight).toContain('Shared (60% share');

    const selectorHtml = renderToStaticMarkup(
      React.createElement(SharedMembershipSelector, {
        kind: 'fixed',
        groupId: '1',
        primaryCustomerId: 1,
        state: {
          ...createInitialSharedMembershipState(),
          isShared: true,
          primarySharePctInput: '60',
        },
        onChange: () => {},
      }),
    );
    expect(selectorHtml).toContain('Enable Shared Membership');
    expect(selectorHtml).toContain('Shared Membership Details');
    expect(selectorHtml).toContain('First Member Share (%)');
    expect(selectorHtml).toContain('Second Member Share (%)');
    expect(selectorHtml).toContain('40%');
  });
});

describe('Shared Membership PostgreSQL Integration (Fixed Chit & Bid Chit)', () => {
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
          username: 'shared_admin',
          email: 'sharedadmin@alaiamman.test',
          fullName: 'Shared Test Admin',
          password: 'TestPassword#2026',
        },
      }),
    });
    expect(setup.status).toBe(201);
    const login = await apiReq(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ identifier: 'shared_admin', password: 'TestPassword#2026' }),
    });
    expect(login.status).toBe(200);
    adminCookie = login.setCookie?.split(';')[0] ?? '';
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server?.close(() => resolve()));
    await shutdownTestDbPool();
  });

  it('enforces single-slot capacity, 60/40 Fixed dues/payments/receipts/payout split, effective-dated pct change & delete blockers', async () => {
    const cust1Res = await registerTestCustomerWithKyc(baseUrl, adminCookie, {
      fullName: 'Anitha Direct',
      mobile: '9876511111',
    });
    const cust2Res = await registerTestCustomerWithKyc(baseUrl, adminCookie, {
      fullName: 'Priya Secondary',
      mobile: '9876522222',
    });
    const cust3Res = await registerTestCustomerWithKyc(baseUrl, adminCookie, {
      fullName: 'Karthik Solo',
      mobile: '9876533333',
    });
    const cust1Id = cust1Res.body.customer.id as number;
    const cust2Id = cust2Res.body.customer.id as number;
    const cust3Id = cust3Res.body.customer.id as number;

    const grp = await req<{ group: { id: number; group_name: string } }>('/api/fixed-chit/groups', {
      method: 'POST',
      body: JSON.stringify({
        seriesCode: 'A',
        groupNumber: 12,
        startDate: '2026-10-01',
      }),
    });
    expect(grp.status).toBe(201);
    const groupId = grp.body.group.id;

    const badSame = await req<{ error: string }>('/api/fixed-chit/memberships', {
      method: 'POST',
      body: JSON.stringify({
        customerId: cust1Id,
        groupId,
        isShared: true,
        secondaryCustomerId: cust1Id,
        primarySharePct: 60,
        idempotencyKey: 'FX-SAME-1',
      }),
    });
    expect(badSame.status).toBe(400);

    const badDec = await req<{ error: string }>('/api/fixed-chit/memberships', {
      method: 'POST',
      body: JSON.stringify({
        customerId: cust1Id,
        groupId,
        isShared: true,
        secondaryCustomerId: cust2Id,
        primarySharePct: 60.5,
        idempotencyKey: 'FX-DEC-1',
      }),
    });
    expect(badDec.status).toBe(400);

    const sharedRes = await req<{
      membership: { id: number; is_shared: boolean; primary_share_pct: number; secondary_share_pct: number; secondary_slot_holder_name: string };
    }>('/api/fixed-chit/memberships', {
      method: 'POST',
      body: JSON.stringify({
        customerId: cust1Id,
        groupId,
        withdrawalMonth: 2,
        isShared: true,
        secondaryCustomerId: cust2Id,
        secondaryIndirectName: 'Lakshmi',
        primarySharePct: 60,
        registrationDate: '2026-10-01',
        idempotencyKey: 'FX-SHARED-1',
      }),
    });
    expect(sharedRes.status).toBe(201);
    const membershipId = sharedRes.body.membership.id;
    expect(sharedRes.body.membership.is_shared).toBe(true);
    expect(sharedRes.body.membership.primary_share_pct).toBe(60);
    expect(sharedRes.body.membership.secondary_share_pct).toBe(40);
    expect(sharedRes.body.membership.secondary_slot_holder_name).toBe('PRIYA SECONDARY/LAKSHMI');

    const groupsList = await req<{ groups: Array<{ id: number; member_count: number }> }>(
      '/api/fixed-chit/groups',
    );
    expect(groupsList.status).toBe(200);
    expect(groupsList.body.groups.find((g) => g.id === groupId)?.member_count).toBe(1);

    const delCust2 = await req<{ error: string }>(`/api/customers/${cust2Id}`, { method: 'DELETE' });
    expect(delCust2.status).toBe(409);

    const detail = await req<{
      dues: Array<{
        id: number;
        month_number: number;
        installment_paise: number;
        holder_allocations: Array<{ id: number; customer_id: number; share_pct: number; allocated_paise: number; balance_paise: number }>;
      }>;
    }>(`/api/fixed-chit/memberships/${membershipId}`);
    expect(detail.status).toBe(200);
    const m1 = detail.body.dues.find((d) => d.month_number === 1)!;
    const m2 = detail.body.dues.find((d) => d.month_number === 2)!;
    expect(m1.holder_allocations.map((h) => [h.customer_id, h.allocated_paise])).toEqual([
      [cust1Id, 3000 * 100],
      [cust2Id, 2000 * 100],
    ]);
    expect(m2.holder_allocations.map((h) => [h.customer_id, h.allocated_paise])).toEqual([
      [cust1Id, 3600 * 100],
      [cust2Id, 2400 * 100],
    ]);

    const h1AllocM1 = m1.holder_allocations.find((h) => h.customer_id === cust1Id)!;
    const payH1 = await req<{ receipt: { id: number; receipt_number: string } }>('/api/payments', {
      method: 'POST',
      body: JSON.stringify({
        chitCategory: 'FIXED',
        dueId: m1.id,
        amountPaise: 1000 * 100,
        paymentDate: '2026-10-15',
        paymentMethod: 'UPI',
        paymentStatus: 'COMPLETED',
        sharedDueAllocationId: h1AllocM1.id,
        payerCustomerId: cust1Id,
        idempotencyKey: 'PAY-SH-1',
      }),
    });
    expect(payH1.status).toBe(201);

    const recRes = await req<{
      receipt: {
        customer_name: string;
        group_name: string;
        amount_paise: number;
        is_shared: boolean;
        share_pct: number;
        holder_share_paise: number;
        shared_total_paise: number;
        remaining_outstanding_paise: number;
      };
    }>(`/api/payments/receipts/${payH1.body.receipt.id}`);
    expect(recRes.status).toBe(200);
    expect(recRes.body.receipt.is_shared).toBe(true);
    expect(recRes.body.receipt.share_pct).toBe(60);
    expect(recRes.body.receipt.holder_share_paise).toBe(3000 * 100);
    expect(recRes.body.receipt.amount_paise).toBe(1000 * 100);
    const totalH1AllocatedPaise = detail.body.dues.reduce(
      (sum, d) => sum + (d.holder_allocations.find((h) => h.customer_id === cust1Id)?.allocated_paise ?? 0),
      0,
    );
    expect(recRes.body.receipt.remaining_outstanding_paise).toBe(totalH1AllocatedPaise - 1000 * 100);

    const stmtC2 = await req<{
      currentMonthItems: Array<{ groupName: string; isShared: boolean; sharePct: number; billedPaise: number }>;
      summary: { currentMonthBillPaise: number };
    }>(`/api/payments/customers/${cust2Id}/monthly-statement?month=2026-10`);
    expect(stmtC2.status).toBe(200);
    expect(stmtC2.body.currentMonthItems[0]).toMatchObject({
      groupName: 'A12',
      isShared: true,
      sharePct: 40,
      billedPaise: 2000 * 100,
    });

    const updPct = await req<{
      ok: boolean;
      newPrimaryPct: number;
      newSecondaryPct: number;
      recalculatedDueCount: number;
    }>(`/api/fixed-chit/memberships/${membershipId}/shared-percentage`, {
      method: 'PATCH',
      body: JSON.stringify({
        primarySharePct: 75,
        effectiveFromMonth: 2,
        reason: 'Holder mutual agreement revision',
      }),
    });
    expect(updPct.status).toBe(200);
    expect(updPct.body.ok).toBe(true);
    expect(updPct.body.newPrimaryPct).toBe(75);
    expect(updPct.body.newSecondaryPct).toBe(25);

    const detailAfterPct = await req<{
      dues: Array<{
        month_number: number;
        holder_allocations: Array<{ customer_id: number; share_pct: number; allocated_paise: number }>;
      }>;
      shareHistory: Array<{
        previous_primary_pct: number;
        new_primary_pct: number;
        new_secondary_pct: number;
      }>;
    }>(`/api/fixed-chit/memberships/${membershipId}`);
    const m1After = detailAfterPct.body.dues.find((d) => d.month_number === 1)!;
    const m2After = detailAfterPct.body.dues.find((d) => d.month_number === 2)!;
    expect(m1After.holder_allocations.map((h) => h.share_pct)).toEqual([60, 40]);
    expect(m2After.holder_allocations.map((h) => [h.share_pct, h.allocated_paise])).toEqual([
      [75, 4500 * 100],
      [25, 1500 * 100],
    ]);
    expect(detailAfterPct.body.shareHistory).toHaveLength(1);
    expect(detailAfterPct.body.shareHistory[0]).toMatchObject({
      previous_primary_pct: 60,
      new_primary_pct: 75,
      new_secondary_pct: 25,
    });

    const payoutRes = await req<{ payout: { id: number } }>(
      `/api/fixed-chit/memberships/${membershipId}/payout`,
      {
        method: 'POST',
        body: JSON.stringify({
          payoutDate: '2026-11-15',
          paymentMethod: 'BANK_TRANSFER',
          transactionRef: 'UTR-SH-FX-1',
        }),
      },
    );
    expect(payoutRes.status).toBe(201);
    const payoutAllocs = await pgQuery<{ holder_position: number; entitlement_paise: number; share_pct: number }>(
      'SELECT holder_position, entitlement_paise, share_pct FROM shared_payout_allocations WHERE payout_id = $1 ORDER BY holder_position',
      [payoutRes.body.payout.id],
    );
    expect(payoutAllocs).toEqual([
      { holder_position: 1, entitlement_paise: 72000 * 100, share_pct: 75 },
      { holder_position: 2, entitlement_paise: 24000 * 100, share_pct: 25 },
    ]);

    const soloRes = await req<{ membership: { id: number; is_shared: boolean } }>(
      '/api/fixed-chit/memberships',
      {
        method: 'POST',
        body: JSON.stringify({
          customerId: cust3Id,
          groupId,
          withdrawalMonth: 3,
          registrationDate: '2026-10-01',
          idempotencyKey: 'FX-SOLO-1',
        }),
      },
    );
    expect(soloRes.status).toBe(201);
    expect(soloRes.body.membership.is_shared).toBe(false);
  });

  it('supports Bid Chit Shared Membership with 1 auction slot, auction due split & payout split across schemes', async () => {
    const cust1Res = await registerTestCustomerWithKyc(baseUrl, adminCookie, {
      fullName: 'Bid Holder One',
      mobile: '9876544441',
    });
    const cust2Res = await registerTestCustomerWithKyc(baseUrl, adminCookie, {
      fullName: 'Bid Holder Two',
      mobile: '9876544442',
    });
    const cust1Id = cust1Res.body.customer.id as number;
    const cust2Id = cust2Res.body.customer.id as number;

    const schemes = await req<{
      schemes: Array<{
        id: number;
        scheme_code: string;
        duration_months: number;
        chit_value_paise: number;
        bid_method: string;
      }>;
    }>('/api/bid-chit/schemes');
    expect(schemes.status).toBe(200);
    const scheme =
      schemes.body.schemes.find((s) => s.bid_method === 'LIVE_AUCTION') || schemes.body.schemes[0];

    const grp = await req<{ group: { id: number } }>('/api/bid-chit/groups', {
      method: 'POST',
      body: JSON.stringify({
        schemeId: scheme.id,
        memberCount: scheme.duration_months,
        roundingPolicy: 'CEIL',
        startDate: '2026-10-01',
      }),
    });
    expect(grp.status).toBe(201);
    const groupId = grp.body.group.id;

    const memRes = await req<{
      member: { id: number; is_shared: boolean; primary_share_pct: number; secondary_share_pct: number; slot_number: number };
    }>(`/api/bid-chit/groups/${groupId}/members`, {
      method: 'POST',
      body: JSON.stringify({
        customerId: cust1Id,
        joinedDate: '2026-10-01',
        isShared: true,
        secondaryCustomerId: cust2Id,
        primarySharePct: 80,
        idempotencyKey: 'BD-SH-1',
      }),
    });
    expect(memRes.status).toBe(201);
    expect(memRes.body.member.is_shared).toBe(true);
    expect(memRes.body.member.primary_share_pct).toBe(80);
    expect(memRes.body.member.secondary_share_pct).toBe(20);

    // Enroll 3 additional solo members so 1 shared + 3 solo = 4 total active members
    for (let i = 1; i <= 3; i += 1) {
      const soloCust = await registerTestCustomerWithKyc(baseUrl, adminCookie, {
        fullName: `Solo Bid Member ${i}`,
        mobile: `987654450${i}`,
      });
      const sRes = await req(`/api/bid-chit/groups/${groupId}/members`, {
        method: 'POST',
        body: JSON.stringify({
          customerId: soloCust.body.customer.id,
          joinedDate: '2026-10-01',
          idempotencyKey: `BD-SOLO-${i}`,
        }),
      });
      expect(sRes.status).toBe(201);
    }

    const bidGroupsList = await req<{ groups: Array<{ id: number; enrolled_members: number }> }>(
      '/api/bid-chit/groups',
    );
    expect(bidGroupsList.status).toBe(200);
    expect(bidGroupsList.body.groups.find((g) => g.id === groupId)?.enrolled_members).toBe(4);

    const grpDetail = await req<{
      group: { id: number };
      members: Array<{ id: number; is_shared: boolean }>;
      months: Array<{ id: number; month_number: number }>;
    }>(`/api/bid-chit/groups/${groupId}`);
    expect(grpDetail.status).toBe(200);
    expect(grpDetail.body.members).toHaveLength(4);

    const m1 = grpDetail.body.months.find((m) => m.month_number === 1)!;
    const safeBidPaise = Math.round((scheme.chit_value_paise * 0.2) / 100) * 100;
    const fin = await req<{
      calculation: { installmentPaise: number; payoutPaise: number };
      error?: string;
    }>(
      `/api/bid-chit/auctions/finalize`,
      {
        method: 'POST',
        body: JSON.stringify({
          bidGroupId: groupId,
          monthNumber: 1,
          winnerMemberId: memRes.body.member.id,
          ...(scheme.bid_method === 'LIVE_AUCTION'
            ? { bidAmountPaise: safeBidPaise, auctionDate: '2026-10-01' }
            : {}),
        }),
      },
    );
    expect(fin.status, fin.body.error).toBe(200);

    const m1Due = await pgQueryOne<{ id: number; installment_paise: number }>(
      'SELECT id, installment_paise FROM member_dues WHERE bid_month_id = $1 AND bid_member_id = $2',
      [m1.id, memRes.body.member.id],
    );
    expect(m1Due).toBeTruthy();
    const bidAllocs = await pgQuery<{ holder_position: number; allocated_paise: number; share_pct: number }>(
      "SELECT holder_position, allocated_paise, share_pct FROM shared_due_allocations WHERE chit_category = 'BID' AND member_due_id = $1 ORDER BY holder_position",
      [m1Due!.id],
    );
    const expectedSplit = splitAmountBySharePct(m1Due!.installment_paise, 80);
    expect(bidAllocs).toEqual([
      { holder_position: 1, allocated_paise: expectedSplit.firstPaise, share_pct: 80 },
      { holder_position: 2, allocated_paise: expectedSplit.secondPaise, share_pct: 20 },
    ]);

    const payoutRes = await req<{ payout: { id: number } }>(`/api/bid-chit/auctions/${m1.id}/payout`, {
      method: 'POST',
      body: JSON.stringify({
        bidMemberId: memRes.body.member.id,
        payoutDate: '2026-10-02',
        paymentMethod: 'BANK_TRANSFER',
        transactionRef: 'UTR-SH-BD-1',
      }),
    });
    expect(payoutRes.status).toBe(201);
    const bidPayoutAllocs = await pgQuery<{ holder_position: number; entitlement_paise: number }>(
      'SELECT holder_position, entitlement_paise FROM shared_payout_allocations WHERE payout_id = $1 ORDER BY holder_position',
      [payoutRes.body.payout.id],
    );
    const expectedPayoutSplit = splitAmountBySharePct(fin.body.calculation.payoutPaise, 80);
    expect(bidPayoutAllocs).toEqual([
      { holder_position: 1, entitlement_paise: expectedPayoutSplit.firstPaise },
      { holder_position: 2, entitlement_paise: expectedPayoutSplit.secondPaise },
    ]);

    const detail = await req<{
      member: { customer_name: string; customer_code: string; customer_mobile: string; membership_code: string; group_name: string; group_code: string; chit_value_paise: number; joined_date: string; total_due_paise: number; total_paid_paise: number; remaining_paise: number; secondary_customer_name: string; primary_share_pct: number; secondary_share_pct: number };
      dues: Array<Record<string, unknown>>;
      payoutAllocations: Array<Record<string, unknown>>;
    }>(`/api/bid-chit/members/${memRes.body.member.id}`);
    expect(detail.status).toBe(200);
    expect(detail.body.payoutAllocations).toHaveLength(2);

    const mgrHtml = renderToStaticMarkup(
      React.createElement(MemberInstallmentManager, {
        info: {
          chitCategory: 'BID',
          membershipId: memRes.body.member.id,
          customerName: detail.body.member.customer_name,
          customerCode: detail.body.member.customer_code,
          customerMobile: detail.body.member.customer_mobile,
          memberNumber: detail.body.member.membership_code,
          groupName: detail.body.member.group_name,
          groupCode: detail.body.member.group_code,
          chitValuePaise: detail.body.member.chit_value_paise,
          registrationDate: detail.body.member.joined_date,
          totalPayablePaise: detail.body.member.total_due_paise,
          totalPaidPaise: detail.body.member.total_paid_paise,
          remainingPaise: detail.body.member.remaining_paise,
          isShared: true,
          primarySharePct: 80,
          secondarySharePct: 20,
          secondaryCustomerName: detail.body.member.secondary_customer_name,
        },
        dues: [],
        onReload: () => {},
      }),
    );
    expect(mgrHtml).toContain('Shared Membership Details');
    expect(mgrHtml).toContain('80%');
    expect(mgrHtml).toContain('20%');
    expect(pgExecute).toBeDefined();
  });

  it('prevents stale-state second-holder overwrites, closes dropdown on selection, and supports search & indirect holders', () => {
    const selectorSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src', 'components', 'SharedMembershipSelector.tsx'),
      'utf8',
    );
    const pickerSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src', 'components', 'MemberPicker.tsx'),
      'utf8',
    );

    expect(selectorSrc).toContain('onSelect={(id, customer) =>');
    expect(selectorSrc).not.toContain('onSelectCustomer={');
    expect(selectorSrc).toContain('Second member holder cannot be the same as the first holder.');

    expect(pickerSrc).toContain('pointer-events-none');
    expect(pickerSrc).toContain('min-h-[44px]');
    expect(pickerSrc).toContain('Number(c.id) !== Number(excludeCustomerId)');
    expect(pickerSrc).toContain('selected-member-card');

    const chosenSecondary: MemberPickerCustomer = {
      id: 22,
      customer_code: 'CUS-0022',
      full_name: 'Priya Secondary',
      mobile: '9876522222',
      indirect_customers: [
        {
          id: 'ind-1',
          indirectName: 'Lakshmi',
          fullName: 'Priya Secondary/Lakshmi',
          createdAt: '2026-10-01T00:00:00.000Z',
        },
      ],
    };

    const selectedHtml = renderToStaticMarkup(
      React.createElement(SharedMembershipSelector, {
        kind: 'fixed',
        groupId: '1',
        primaryCustomerId: 11,
        state: {
          ...createInitialSharedMembershipState(),
          isShared: true,
          secondaryCustomerId: 22,
          secondaryCustomerObj: chosenSecondary,
          primarySharePctInput: '70',
        },
        onChange: () => {},
      }),
    );

    expect(selectedHtml).not.toContain('data-testid="member-picker-list"');
    expect(selectedHtml).not.toContain('Search by name, mobile, or customer ID...');
    expect(selectedHtml).toContain('data-testid="selected-member-card"');
    expect(selectedHtml).toContain('Priya Secondary');
    expect(selectedHtml).toContain('CUS-0022');
    expect(selectedHtml).toContain('Change');
    expect(selectedHtml).toContain('Second Member Slot Holder');
    expect(selectedHtml).toContain('30%');

    const reopenedHtml = renderToStaticMarkup(
      React.createElement(MemberPicker, {
        kind: 'fixed',
        groupId: '1',
        selected: null,
        selectedCustomer: null,
        excludeCustomerId: 11,
        onSelect: () => {},
      }),
    );
    expect(reopenedHtml).toContain('Search by name, mobile, or customer ID...');
    expect(reopenedHtml).toContain('data-testid="member-picker-list"');
  });

  it('reproduces A8 shared membership View Details without formatINR undefined error across unpaid, partial, paid, and single-holder states', async () => {
    const c1 = await registerTestCustomerWithKyc(baseUrl, adminCookie, {
      fullName: 'Anitha A8 Primary',
      mobile: '9876588801',
      address: '1 A8 Street, Madurai',
    });
    const c2 = await registerTestCustomerWithKyc(baseUrl, adminCookie, {
      fullName: 'Kavitha A8 Secondary',
      mobile: '9876588802',
      address: '2 A8 Street, Madurai',
    });
    expect(c1.status).toBe(201);
    expect(c2.status).toBe(201);

    const gA8 = await req<{ group: { id: number } }>('/api/fixed-chit/groups', {
      method: 'POST',
      body: JSON.stringify({
        seriesCode: 'A',
        groupNumber: 8,
        startDate: '2026-01-01',
        enforceUniqueWithdrawalMonth: false,
      }),
    });
    expect(gA8.status).toBe(201);

    // 1. Single-holder A8 membership
    const singleMem = await req<{ membership: { id: number } }>('/api/fixed-chit/memberships', {
      method: 'POST',
      body: JSON.stringify({
        customerId: c1.body.customer.id,
        groupId: gA8.body.group.id,
        withdrawalMonth: 10,
        registrationDate: '2026-01-02',
      }),
    });
    expect(singleMem.status).toBe(201);

    const singleDetail = await req<{ membership: Record<string, any>; dues: any[]; payout: any; payoutAllocations: any[]; shareHistory: any[] }>(
      `/api/fixed-chit/memberships/${singleMem.body.membership.id}`,
    );
    expect(singleDetail.status).toBe(200);
    const singleHtml = renderToStaticMarkup(
      React.createElement(MemberInstallmentManager, {
        info: {
          chitCategory: 'FIXED',
          membershipId: singleDetail.body.membership.id,
          customerId: singleDetail.body.membership.customer_id,
          customerName: singleDetail.body.membership.customer_name,
          customerCode: singleDetail.body.membership.customer_code,
          customerMobile: singleDetail.body.membership.customer_mobile || '',
          memberNumber: singleDetail.body.membership.membership_code,
          groupName: singleDetail.body.membership.group_name,
          groupCode: singleDetail.body.membership.group_code,
          chitValuePaise: singleDetail.body.membership.chit_value_paise,
          registrationDate: singleDetail.body.membership.registration_date,
          totalPayablePaise: singleDetail.body.membership.total_payable_paise,
          totalPaidPaise: singleDetail.body.membership.total_paid_paise,
          remainingPaise: singleDetail.body.membership.remaining_paise,
          withdrawalMonth: singleDetail.body.membership.withdrawal_month ?? undefined,
          payoutStatus: singleDetail.body.membership.payout_status,
          isShared: Boolean(singleDetail.body.membership.is_shared),
          payoutAllocations: singleDetail.body.payoutAllocations ?? [],
          shareHistory: singleDetail.body.shareHistory ?? [],
        },
        dues: singleDetail.body.dues,
        onReload: async () => {},
      }),
    );
    expect(singleHtml).toContain('ANITHA A8 PRIMARY');
    expect(singleHtml).toContain('A8');

    // 2. Exact A8 Shared Membership repro: 50/50 split, withdrawalMonth=null, 0 payments, no payout yet
    const sharedMem = await req<{ membership: { id: number } }>('/api/fixed-chit/memberships', {
      method: 'POST',
      body: JSON.stringify({
        customerId: c1.body.customer.id,
        isShared: true,
        secondaryCustomerId: c2.body.customer.id,
        primarySharePct: 50,
        groupId: gA8.body.group.id,
        withdrawalMonth: null,
        registrationDate: '2026-01-03',
      }),
    });
    expect(sharedMem.status).toBe(201);

    const unpaidDetail = await req<{ membership: Record<string, any>; dues: any[]; payout: any; payoutAllocations: any[]; shareHistory: any[] }>(
      `/api/fixed-chit/memberships/${sharedMem.body.membership.id}`,
    );
    expect(unpaidDetail.status).toBe(200);
    expect(unpaidDetail.body.payout ?? null).toBeNull();
    expect(unpaidDetail.body.dues[0].holder_allocations).toHaveLength(2);
    for (const due of unpaidDetail.body.dues) {
      for (const ha of due.holder_allocations) {
        expect(Number.isSafeInteger(ha.balance_paise)).toBe(true);
        expect(ha.balance_paise).toBe(ha.allocated_paise - ha.amount_paid_paise);
        expect(['PRIMARY', 'SECONDARY']).toContain(ha.holder_role);
      }
    }

    const buildInfo = (detail: typeof unpaidDetail.body) => ({
      chitCategory: 'FIXED' as const,
      membershipId: detail.membership.id,
      customerId: detail.membership.customer_id,
      customerName: detail.membership.customer_name,
      slotHolderName: detail.membership.slot_holder_name ?? null,
      customerCode: detail.membership.customer_code,
      customerMobile: detail.membership.customer_mobile || '',
      memberNumber: detail.membership.membership_code,
      groupName: detail.membership.group_name,
      groupCode: detail.membership.group_code,
      chitValuePaise: detail.membership.chit_value_paise,
      registrationDate: detail.membership.registration_date,
      totalPayablePaise: detail.membership.total_payable_paise,
      totalPaidPaise: detail.membership.total_paid_paise,
      remainingPaise: detail.membership.remaining_paise,
      withdrawalMonth: detail.membership.withdrawal_month ?? undefined,
      payoutStatus: detail.membership.payout_status,
      payoutCode: detail.payout?.payout_code ?? null,
      payoutDate: detail.payout?.payout_date ?? null,
      isShared: Boolean(detail.membership.is_shared),
      primarySharePct: detail.membership.primary_share_pct ?? null,
      secondarySharePct: detail.membership.secondary_share_pct ?? null,
      secondaryCustomerId: detail.membership.secondary_customer_id ?? null,
      secondaryCustomerName: detail.membership.secondary_customer_name ?? null,
      secondaryCustomerCode: detail.membership.secondary_customer_code ?? null,
      secondaryCustomerMobile: detail.membership.secondary_customer_mobile ?? null,
      secondarySlotHolderName: detail.membership.secondary_slot_holder_name ?? null,
      shareHistory: detail.shareHistory ?? [],
      payoutAllocations: detail.payoutAllocations ?? [],
    });

    const unpaidHtml = renderToStaticMarkup(
      React.createElement(MemberInstallmentManager, {
        info: buildInfo(unpaidDetail.body),
        dues: unpaidDetail.body.dues,
        onReload: async () => {},
      }),
    );
    expect(unpaidHtml).toContain('Shared Membership Details');
    expect(unpaidHtml).toContain('ANITHA A8 PRIMARY');
    expect(unpaidHtml).toContain('KAVITHA A8 SECONDARY');
    expect(unpaidHtml).toContain('50%');
    expect(unpaidHtml).toContain('2,500');

    // Defensive check: even if a legacy payload omits balance_paise on holder_allocations, render must not crash
    const legacyDuesWithMissingBalance = unpaidDetail.body.dues.map((d) => ({
      ...d,
      holder_allocations: d.holder_allocations.map((ha: Record<string, any>) => {
        const copy = { ...ha };
        delete copy.balance_paise;
        return copy;
      }),
    }));
    expect(() =>
      renderToStaticMarkup(
        React.createElement(MemberInstallmentManager, {
          info: buildInfo(unpaidDetail.body),
          dues: legacyDuesWithMissingBalance,
          onReload: async () => {},
        }),
      ),
    ).not.toThrow();

    // 3. Partial payment state + receipt metadata
    const due1 = unpaidDetail.body.dues[0];
    const h1Alloc = due1.holder_allocations[0];
    const partialPay = await req<{ receipt: { id: number; receipt_number: string } }>('/api/payments', {
      method: 'POST',
      body: JSON.stringify({
        chitCategory: 'FIXED',
        dueId: due1.id,
        amountPaise: 100_000, // ₹1,000 of ₹2,500
        paymentDate: '2026-01-15',
        paymentMethod: 'UPI',
        sharedDueAllocationId: h1Alloc.id,
        payerCustomerId: c1.body.customer.id,
      }),
    });
    expect(partialPay.status).toBe(201);

    const partialDetail = await req<{ membership: Record<string, any>; dues: any[]; payout: any; payoutAllocations: any[]; shareHistory: any[] }>(
      `/api/fixed-chit/memberships/${sharedMem.body.membership.id}`,
    );
    expect(partialDetail.body.dues[0].holder_allocations[0].balance_paise).toBe(150_000);
    const partialHtml = renderToStaticMarkup(
      React.createElement(MemberInstallmentManager, {
        info: buildInfo(partialDetail.body),
        dues: partialDetail.body.dues,
        onReload: async () => {},
      }),
    );
    expect(partialHtml).toContain('1,500');
    expect(partialHtml).toContain(partialPay.body.receipt.receipt_number);

    // 4. Full payment on Month 1 + assign withdrawal Month 2 + disburse payout -> payoutAllocations render
    const h2Alloc = partialDetail.body.dues[0].holder_allocations[1];
    expect(
      (
        await req('/api/payments', {
          method: 'POST',
          body: JSON.stringify({
            chitCategory: 'FIXED',
            dueId: due1.id,
            amountPaise: 150_000,
            paymentDate: '2026-01-16',
            paymentMethod: 'CASH',
            sharedDueAllocationId: h1Alloc.id,
            payerCustomerId: c1.body.customer.id,
          }),
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await req('/api/payments', {
          method: 'POST',
          body: JSON.stringify({
            chitCategory: 'FIXED',
            dueId: due1.id,
            amountPaise: h2Alloc.allocated_paise,
            paymentDate: '2026-01-16',
            paymentMethod: 'CASH',
            sharedDueAllocationId: h2Alloc.id,
            payerCustomerId: c2.body.customer.id,
          }),
        })
      ).status,
    ).toBe(201);

    const setMonth2 = await req(`/api/fixed-chit/memberships/${sharedMem.body.membership.id}/withdrawal-month`, {
      method: 'PATCH',
      body: JSON.stringify({ withdrawalMonth: 2 }),
    });
    expect(setMonth2.status).toBe(200);

    const payoutRes = await req(`/api/fixed-chit/memberships/${sharedMem.body.membership.id}/payout`, {
      method: 'POST',
      body: JSON.stringify({
        payoutDate: '2026-02-16',
        paymentMethod: 'BANK_TRANSFER',
        transactionRef: 'A8-PAYOUT-TEST',
      }),
    });
    expect(payoutRes.status).toBe(201);

    const paidDetail = await req<{ membership: Record<string, any>; dues: any[]; payout: any; payoutAllocations: any[]; shareHistory: any[] }>(
      `/api/fixed-chit/memberships/${sharedMem.body.membership.id}`,
    );
    expect(paidDetail.body.payoutAllocations).toHaveLength(2);
    const paidHtml = renderToStaticMarkup(
      React.createElement(MemberInstallmentManager, {
        info: buildInfo(paidDetail.body),
        dues: paidDetail.body.dues,
        onReload: async () => {},
      }),
    );
    expect(paidHtml).toContain('Payout Entitlement Split');
    expect(paidHtml).toContain('48,000');
  });
});
