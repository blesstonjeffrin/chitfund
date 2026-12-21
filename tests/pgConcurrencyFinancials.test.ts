import type { Server } from 'node:http';
import * as clock from '../shared/businessDate';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { pgQuery, resetPgStateForTests } from '../server/db/postgres';
import {
  apiReq,
  assertIsolatedTestDatabase,
  registerTestCustomerWithKyc,
  resetSyntheticTestData,
  shutdownTestDbPool,
} from './helpers/pgTestHelper';

process.env.NODE_ENV = 'test';

describe('Phase 6B.5 & 6B.6 PostgreSQL Financial Concurrency, Dashboards & Reports', () => {
  let server: Server;
  let baseUrl = '';
  let superCookie = '';

  beforeAll(async () => {
    assertIsolatedTestDatabase();
    vi.spyOn(clock, 'businessNow').mockReturnValue({ date: '2026-12-18', time: '11:00' });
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
          fullName: 'Financial Root',
          username: 'fin_root',
          email: 'fin_root@example.test',
          password: 'FinPassword#123',
        },
      }),
    });
    superCookie = setup.setCookie!.split(';')[0];
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await resetSyntheticTestData();
    await shutdownTestDbPool();
  });

  it('prevents concurrent duplicate payments, double payouts, and duplicate group names via FOR UPDATE locking', async () => {
    // 1. Concurrent Bid Group creation -> distinct sequential BID1, BID2, BID3
    const schemesRes = await apiReq(baseUrl, '/api/bid-chit/schemes', { cookie: superCookie });
    const scheme3L = schemesRes.body.schemes.find((s: { scheme_code: string }) => s.scheme_code === 'BID_3L');

    const [bg1, bg2, bg3] = await Promise.all([
      apiReq(baseUrl, '/api/bid-chit/groups', {
        method: 'POST',
        cookie: superCookie,
        body: JSON.stringify({
          schemeId: scheme3L.id,
          memberCount: 20,
          roundingPolicy: 'FLOOR',
          startDate: '2026-09-01',
        }),
      }),
      apiReq(baseUrl, '/api/bid-chit/groups', {
        method: 'POST',
        cookie: superCookie,
        body: JSON.stringify({
          schemeId: scheme3L.id,
          memberCount: 20,
          roundingPolicy: 'FLOOR',
          startDate: '2026-09-01',
        }),
      }),
      apiReq(baseUrl, '/api/bid-chit/groups', {
        method: 'POST',
        cookie: superCookie,
        body: JSON.stringify({
          schemeId: scheme3L.id,
          memberCount: 20,
          roundingPolicy: 'FLOOR',
          startDate: '2026-09-01',
        }),
      }),
    ]);

    expect([bg1.status, bg2.status, bg3.status]).toEqual([201, 201, 201]);
    const createdNames = [
      bg1.body.group.group_name,
      bg2.body.group.group_name,
      bg3.body.group.group_name,
    ].sort();
    expect(createdNames).toEqual(['BID1', 'BID2', 'BID3']);

    // 2. Enroll Fixed Chit member + test durable idempotency across pool reset
    const fgRes = await apiReq(baseUrl, '/api/fixed-chit/groups', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        seriesCode: 'A',
        startDate: '2026-07-01',
        enforceUniqueWithdrawalMonth: true,
      }),
    });
    expect(fgRes.status).toBe(201);

    const custRes = await registerTestCustomerWithKyc(baseUrl, superCookie, {
      fullName: 'Synthetic Concurrent Customer',
      mobile: '9111122222',
      address: '42 Concurrency Ave',
      registrationDate: '2026-07-01',
    });
    expect(custRes.status).toBe(201);

    const enrollPayload = {
      customerId: custRes.body.customer.id,
      groupId: fgRes.body.group.id,
      withdrawalMonth: 2,
      registrationDate: '2026-07-01',
      idempotencyKey: 'PERSIST-FX-KEY-1',
    };

    const enroll1 = await apiReq(baseUrl, '/api/fixed-chit/memberships', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify(enrollPayload),
    });
    expect(enroll1.status).toBe(201);
    const membershipId = enroll1.body.membership.id;

    // Simulate serverless cold start / pool reset -> replay still works via PostgreSQL
    await resetPgStateForTests();

    const enrollReplay = await apiReq(baseUrl, '/api/fixed-chit/memberships', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify(enrollPayload),
    });
    expect(enrollReplay.status).toBe(201);
    expect(enrollReplay.body.membership.id).toBe(membershipId);

    const membershipDetail = await apiReq(baseUrl, `/api/fixed-chit/memberships/${membershipId}`, {
      cookie: superCookie,
    });
    const month1Due = membershipDetail.body.dues[0];

    // 3. Fire two simultaneous full-payment requests for the SAME due (no idempotency key)
    const [payA, payB] = await Promise.all([
      apiReq(baseUrl, '/api/payments', {
        method: 'POST',
        cookie: superCookie,
        body: JSON.stringify({
          chitCategory: 'FIXED',
          dueId: month1Due.id,
          amountPaise: month1Due.installment_paise,
          paymentMethod: 'CASH',
          paymentStatus: 'COMPLETED',
          paymentDate: '2026-07-05',
        }),
      }),
      apiReq(baseUrl, '/api/payments', {
        method: 'POST',
        cookie: superCookie,
        body: JSON.stringify({
          chitCategory: 'FIXED',
          dueId: month1Due.id,
          amountPaise: month1Due.installment_paise,
          paymentMethod: 'UPI',
          paymentStatus: 'COMPLETED',
          paymentDate: '2026-07-05',
        }),
      }),
    ]);

    const statuses = [payA.status, payB.status].sort();
    expect(statuses).toEqual([201, 400]);

    const paymentRows = await pgQuery<{ id: number }>(
      `SELECT id FROM payments WHERE fixed_due_id = $1 AND payment_status = 'COMPLETED'`,
      [month1Due.id],
    );
    expect(paymentRows).toHaveLength(1);

    // 4. Fire two simultaneous Fixed Chit payout requests -> strictly 1 succeeds
    const [poA, poB] = await Promise.all([
      apiReq(baseUrl, `/api/fixed-chit/memberships/${membershipId}/payout`, {
        method: 'POST',
        cookie: superCookie,
        body: JSON.stringify({
          payoutDate: '2026-08-15',
          paymentMethod: 'BANK_TRANSFER',
          transactionRef: 'CONC-PO-1',
        }),
      }),
      apiReq(baseUrl, `/api/fixed-chit/memberships/${membershipId}/payout`, {
        method: 'POST',
        cookie: superCookie,
        body: JSON.stringify({
          payoutDate: '2026-08-15',
          paymentMethod: 'BANK_TRANSFER',
          transactionRef: 'CONC-PO-2',
        }),
      }),
    ]);
    expect([poA.status, poB.status].sort()).toEqual([201, 409]);

    const payoutRows = await pgQuery<{ id: number }>(
      `SELECT id FROM payouts WHERE fixed_customer_id = $1`,
      [membershipId],
    );
    expect(payoutRows).toHaveLength(1);
  });

  it('computes numeric Dashboard summaries, all Report filters, and Global Search accurately', async () => {
    const fgRes = await apiReq(baseUrl, '/api/fixed-chit/groups', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({ seriesCode: 'A', startDate: '2026-07-01' }),
    });
    const repCust = await registerTestCustomerWithKyc(baseUrl, superCookie, {
      fullName: 'Synthetic Report Member',
      mobile: '9111133333',
      address: '88 Report Street',
      registrationDate: '2026-07-01',
    });
    expect(repCust.status).toBe(201);

    const enroll = await apiReq(baseUrl, '/api/fixed-chit/memberships', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        customerId: repCust.body.customer.id,
        groupId: fgRes.body.group.id,
        withdrawalMonth: 2,
        registrationDate: '2026-07-01',
      }),
    });
    const detail = await apiReq(baseUrl, `/api/fixed-chit/memberships/${enroll.body.membership.id}`, {
      cookie: superCookie,
    });
    const due1 = detail.body.dues[0];

    const payRes = await apiReq(baseUrl, '/api/payments', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        chitCategory: 'FIXED',
        dueId: due1.id,
        amountPaise: due1.installment_paise,
        paymentMethod: 'CASH',
        paymentStatus: 'COMPLETED',
        paymentDate: '2026-07-10',
      }),
    });
    expect(payRes.status).toBe(201);

    const dash = await apiReq(baseUrl, '/api/dashboard/summary', { cookie: superCookie });
    expect(dash.status).toBe(200);
    expect(typeof dash.body.metrics.totalCollectionPaise).toBe('number');
    expect(dash.body.metrics.totalCollectionPaise).toBe(500_000);
    expect(dash.body.metrics.totalCustomers).toBe(1);
    expect(dash.body.hasDemoData).toBe(false);
    expect(dash.body.charts.monthlyCollection[0].month).toBe('2026-07');
    expect(typeof dash.body.charts.monthlyCollection[0].total_paise).toBe('number');

    const monthlyRpt = await apiReq(baseUrl, '/api/reports?type=MONTHLY_COLLECTION&month=2026-07', {
      cookie: superCookie,
    });
    expect(monthlyRpt.status).toBe(200);
    expect(monthlyRpt.body.summary.recordCount).toBe(1);
    expect(monthlyRpt.body.summary.completedTotalPaise).toBe(500_000);

    const fixedRpt = await apiReq(baseUrl, '/api/reports?type=FIXED_CHIT&seriesCode=A', {
      cookie: superCookie,
    });
    expect(fixedRpt.status).toBe(200);
    expect(fixedRpt.body.summary.recordCount).toBe(1);

    const outstandingRpt = await apiReq(baseUrl, '/api/reports?type=OUTSTANDING_DUES&chitCategory=FIXED', {
      cookie: superCookie,
    });
    expect(outstandingRpt.status).toBe(200);
    expect(outstandingRpt.body.summary.recordCount).toBe(19);

    const searchRes = await apiReq(baseUrl, '/api/search?q=Report', { cookie: superCookie });
    expect(searchRes.status).toBe(200);
    expect(searchRes.body.customers).toHaveLength(1);
    expect(searchRes.body.receipts).toHaveLength(1);
  });

  it('rejects decimal/fractional bid amounts in Bid Chit API routes and PostgreSQL CHECK constraints (Req 11)', async () => {
    const schemesRes = await apiReq(baseUrl, '/api/bid-chit/schemes', { cookie: superCookie });
    const scheme3L = schemesRes.body.schemes.find((s: { scheme_code: string }) => s.scheme_code === 'BID_3L');
    const bgRes = await apiReq(baseUrl, '/api/bid-chit/groups', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        schemeId: scheme3L.id,
        memberCount: 20,
        roundingPolicy: 'FLOOR',
        startDate: '2026-09-01',
      }),
    });
    expect(bgRes.status).toBe(201);
    const groupDetail = await apiReq(baseUrl, `/api/bid-chit/groups/${bgRes.body.group.id}`, { cookie: superCookie });
    const month1Id = groupDetail.body.months[0].id as number;

    const previewDecimal = await apiReq(baseUrl, '/api/bid-chit/auctions/preview', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        bidGroupId: bgRes.body.group.id,
        monthNumber: 1,
        bidAmountPaise: 50_000 * 100 + 50,
      }),
    });
    expect(previewDecimal.status).toBe(400);
    expect(previewDecimal.body.error).toMatch(/whole-number|decimal/i);

    const finalizeDecimal = await apiReq(baseUrl, '/api/bid-chit/auctions/finalize', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        bidGroupId: bgRes.body.group.id,
        monthNumber: 1,
        bidAmountPaise: 50_000 * 100 + 25,
        auctionDate: '2026-09-15',
      }),
    });
    expect(finalizeDecimal.status).toBe(400);
    expect(finalizeDecimal.body.error).toMatch(/whole-number|decimal/i);

    // Direct DB CHECK constraint rejects fractional paise in bid_month
    await expect(
      pgQuery(
        `UPDATE bid_month SET applied_bid_paise = $1 WHERE id = $2`,
        [50_000 * 100 + 50, month1Id],
      ),
    ).rejects.toThrow(/bid_month_whole_rupee_amounts_check/i);
  });
});
