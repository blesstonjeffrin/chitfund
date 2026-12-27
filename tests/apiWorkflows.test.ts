import * as clock from '../shared/businessDate';
import type { Server } from 'node:http';
import { afterAll, beforeAll, vi, describe, expect, it } from 'vitest';
import {
  assertIsolatedTestDatabase,
  registerTestCustomerWithKyc,
  resetSyntheticTestData,
  shutdownTestDbPool,
} from './helpers/pgTestHelper';

process.env.NODE_ENV = 'test';

let server: Server;
let baseUrl = '';
let superCookie = '';
let adminCookie = '';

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
  const setCookie = res.headers.get('set-cookie');
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body, setCookie };
}

beforeAll(async () => {
  assertIsolatedTestDatabase();
  await resetSyntheticTestData();
  vi.spyOn(clock, 'businessNow').mockReturnValue({ date: '2026-12-14', time: '09:30' });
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

describe('End-to-End API, Security, Financial & Workflow Verification', () => {
  it('blocks unauthenticated access to protected endpoints', async () => {
    const res = await req('/api/customers');
    expect(res.status).toBe(401);
  });

  it('completes initial setup with Super Admin and Second Admin (hashed passwords) & enforces RBAC', async () => {
    const status = await req('/api/auth/status');
    expect(status.body.needsInitialSetup).toBe(true);

    const setup = await req('/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify({
        superAdmin: {
          fullName: 'Owner SuperAdmin',
          username: 'owner_sa',
          email: 'owner@test.in',
          password: 'StrongPassword123!',
        },
        secondAdmin: {
          fullName: 'Ops Admin',
          username: 'ops_admin',
          email: 'ops@test.in',
          password: 'StrongPassword456!',
        },
      }),
    });
    expect(setup.status).toBe(201);
    expect(setup.setCookie).toBeTruthy();
    superCookie = setup.setCookie!.split(';')[0];

    // Log in as second Admin and verify RBAC restriction on /api/admin/users
    const adminLogin = await req('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ identifier: 'ops_admin', password: 'StrongPassword456!' }),
    });
    expect(adminLogin.status).toBe(200);
    adminCookie = adminLogin.setCookie!.split(';')[0];

    const forbiddenUsers = await req('/api/admin/users', { cookie: adminCookie });
    expect(forbiddenUsers.status).toBe(403);

    const allowedUsers = await req('/api/admin/users', { cookie: superCookie });
    expect(allowedUsers.status).toBe(200);
    expect(allowedUsers.body.users).toHaveLength(2);
  });

  it('manages customers, prevents duplicate mobile numbers, and runs complete Fixed Chit + Payment + Receipt + Payout lifecycle', async () => {
    // 1. Create two customers with mandatory Aadhaar + Gas Cylinder Bill (PAN optional)
    const c1 = await registerTestCustomerWithKyc(baseUrl, superCookie, {
      fullName: 'Test Customer One',
      mobile: '9900112233',
      email: 'c1@test.in',
      address: '10 MG Road, Bengaluru',
      registrationDate: '2026-07-01',
    });
    expect(c1.status).toBe(201);
    const cust1Id = c1.body.customer.id;

    // Duplicate mobile prevented
    const dup = await registerTestCustomerWithKyc(baseUrl, superCookie, {
      fullName: 'Duplicate Mobile User',
      mobile: '9900112233',
      address: 'Other Address',
      registrationDate: '2026-07-01',
    });
    expect(dup.status).toBe(409);

    const c2 = await registerTestCustomerWithKyc(baseUrl, superCookie, {
      fullName: 'Test Customer Two',
      mobile: '9900112244',
      address: '20 Residency Road, Bengaluru',
      registrationDate: '2026-07-01',
    });
    expect(c2.status).toBe(201);
    const cust2Id = c2.body.customer.id;

    // 2. Create Fixed Chit Series A Group (unique withdrawal month enforced)
    const grp = await req('/api/fixed-chit/groups', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        groupName: 'Test Series A Batch',
        seriesCode: 'A',
        startDate: '2026-07-01',
        enforceUniqueWithdrawalMonth: true,
      }),
    });
    expect(grp.status).toBe(201);
    const groupId = grp.body.group.id;

    // 3. Register Customer 1 in Withdrawal Month 7 (total payable must be ₹1,09,120)
    const reg1 = await req('/api/fixed-chit/memberships', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        customerId: cust1Id,
        groupId,
        withdrawalMonth: 7,
        registrationDate: '2026-07-01',
      }),
    });
    expect(reg1.status).toBe(201);
    expect(reg1.body.membership.total_payable_paise).toBe(109_120 * 100);
    expect(reg1.body.membership.payout_amount_paise).toBe(96_000 * 100);

    // 4. Allow multiple customers in the same withdrawal month (7), optional withdrawal month, and admin edit
    const sameMonthEnroll = await req('/api/fixed-chit/memberships', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        customerId: cust2Id,
        groupId,
        withdrawalMonth: 7,
        registrationDate: '2026-07-01',
      }),
    });
    expect(sameMonthEnroll.status).toBe(201);

    // Month 1 is reserved for the company -> rejected
    const companyMonthCust = await registerTestCustomerWithKyc(baseUrl, superCookie, {
      fullName: 'Company Month Check',
      mobile: '9888811111',
      address: 'Chennai',
      registrationDate: '2026-07-01',
    });
    expect(companyMonthCust.status).toBe(201);

    const month1Attempt = await req('/api/fixed-chit/memberships', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        customerId: companyMonthCust.body.customer.id,
        groupId,
        withdrawalMonth: 1,
        registrationDate: '2026-07-01',
      }),
    });
    expect(month1Attempt.status).toBe(400);

    // Enrollment without predefined withdrawal month succeeds & Admin can edit withdrawal month anytime
    const flexCust = await registerTestCustomerWithKyc(baseUrl, superCookie, {
      fullName: 'Flexible Withdrawal Member',
      mobile: '9888822222',
      address: 'Chennai',
      registrationDate: '2026-07-01',
    });
    expect(flexCust.status).toBe(201);

    const flexEnroll = await req('/api/fixed-chit/memberships', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        customerId: flexCust.body.customer.id,
        groupId,
        registrationDate: '2026-07-01',
      }),
    });
    expect(flexEnroll.status).toBe(201);
    expect(flexEnroll.body.membership.withdrawal_month).toBeNull();

    const editedMonth = await req(`/api/fixed-chit/memberships/${flexEnroll.body.membership.id}/withdrawal-month`, {
      method: 'PATCH',
      cookie: superCookie,
      body: JSON.stringify({ withdrawalMonth: 8 }),
    });
    expect(editedMonth.status).toBe(200);
    expect(editedMonth.body.membership.withdrawal_month).toBe(8);

    // 5. Inspect generated 20 dues and record a partial payment + completion payment
    const detail = await req(`/api/fixed-chit/memberships/${reg1.body.membership.id}`, {
      cookie: superCookie,
    });
    expect(detail.status).toBe(200);
    expect(detail.body.dues).toHaveLength(20);
    const month1Due = detail.body.dues[0];
    expect(month1Due.installment_paise).toBe(5_000 * 100);

    // Partial payment ₹2,000
    const payPart = await req('/api/payments', {
      method: 'POST',
      cookie: adminCookie,
      body: JSON.stringify({
        chitCategory: 'FIXED',
        dueId: month1Due.id,
        amountPaise: 2_000 * 100,
        paymentMethod: 'UPI',
        paymentStatus: 'COMPLETED',
        paymentDate: '2026-07-05',
        transactionRef: 'UTR-TEST-001',
        idempotencyKey: 'KEY-PART-1',
      }),
    });
    expect(payPart.status).toBe(201);
    expect(payPart.body.receipt.receipt_number).toMatch(/^RCP-2026-/);

    // Duplicate transaction reference prevented
    const dupRef = await req('/api/payments', {
      method: 'POST',
      cookie: adminCookie,
      body: JSON.stringify({
        chitCategory: 'FIXED',
        dueId: month1Due.id,
        amountPaise: 1_000 * 100,
        paymentMethod: 'UPI',
        paymentStatus: 'COMPLETED',
        paymentDate: '2026-07-06',
        transactionRef: 'UTR-TEST-001',
        idempotencyKey: 'KEY-PART-DUP',
      }),
    });
    expect(dupRef.status).toBe(409);

    // Remaining ₹3,000 settles Month 1
    const payRest = await req('/api/payments', {
      method: 'POST',
      cookie: adminCookie,
      body: JSON.stringify({
        chitCategory: 'FIXED',
        dueId: month1Due.id,
        amountPaise: 3_000 * 100,
        paymentMethod: 'CASH',
        paymentStatus: 'COMPLETED',
        paymentDate: '2026-07-07',
        idempotencyKey: 'KEY-REST-1',
      }),
    });
    expect(payRest.status).toBe(201);
    expect(payRest.body.receipt.remaining_outstanding_paise).toBe(104_120 * 100);

    const bill = await req('/api/payments/bills/FIXED/' + detail.body.dues[6].id, { cookie: superCookie });
    expect(bill.status).toBe(200);
    expect(bill.body.company.company_name).toBe('ALAIAMMAN CHIT FUND');
    expect(bill.body.receipt).toMatchObject({
      payment_status: 'UNPAID', remaining_months: 13, amount_paise: detail.body.dues[6].installment_paise,
      issued_date: detail.body.dues[6].due_date.slice(0, 7) + '-01',
    });
    expect(bill.body.history[2]).toMatchObject({ month_number: 2, payment_status: 'UNPAID', amount_paise: detail.body.dues[1].installment_paise });
    expect((await req('/api/payments/bills/FIXED/' + detail.body.dues[0].id, {cookie:superCookie})).status).toBe(404);
    const month7 = await req('/api/payments', {
      method: 'POST', cookie: adminCookie,
      body: JSON.stringify({chitCategory:'FIXED',dueId:detail.body.dues[6].id,amountPaise:10000,
        paymentMethod:'CASH',paymentDate:'2027-01-05'}),
    });
    expect(month7.status).toBe(201);
    const receiptView = await req('/api/payments/receipts/' + month7.body.receipt.id, {cookie:superCookie});
    expect(receiptView.body.history.map((h: {month_number:number})=>h.month_number)).toEqual([1,1,2,3,4,5,6,7,7]);
    expect(receiptView.body.history[0].receipt_number).toBe(payPart.body.receipt.receipt_number);
    expect(receiptView.body.history[1].amount_paise).toBe(300000);
    expect(receiptView.body.history.at(-1)).toMatchObject({
      month_number: 7, payment_status: 'UNPAID', amount_paise: detail.body.dues[6].installment_paise - 10000,
    });
    const earlier = await req('/api/payments/receipts/' + payRest.body.receipt.id, {cookie:superCookie});
    expect(earlier.body.history).toHaveLength(2);

    const reversal = await req('/api/payments/' + month7.body.receipt.payment_id + '/reverse', {
      method:'POST',cookie:superCookie,body:JSON.stringify({reason:'Incorrect payment entry'}),
    });
    expect(reversal.status).toBe(200);
    const reversed = await req('/api/payments/receipts/' + month7.body.receipt.id, {cookie:superCookie});
    expect(reversed.body.history.at(-2).payment_status).toBe('REVERSED');
    expect(reversed.body.history.at(-1).amount_paise).toBe(detail.body.dues[6].installment_paise);

    const tryPayout = (payoutDate: string) => req('/api/fixed-chit/memberships/' + reg1.body.membership.id + '/payout', {
      method: 'POST', cookie: superCookie, body: JSON.stringify({ payoutDate, paymentMethod: 'CASH' }),
    });
    expect((await tryPayout('2026-07-05')).status).toBe(400);
    expect((await tryPayout('2027-01-05')).status).toBe(400);
    vi.spyOn(clock, 'businessNow').mockReturnValue({ date: '2027-01-15', time: '09:30' });
    expect((await tryPayout('2027-01-14')).status).toBe(400);
    expect((await tryPayout('2027-01-16')).status).toBe(400);
    // 6. Disburse Fixed Payout & prevent duplicate payout
    const payout1 = await req(`/api/fixed-chit/memberships/${reg1.body.membership.id}/payout`, {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        payoutDate: '2027-01-15',
        paymentMethod: 'BANK_TRANSFER',
        transactionRef: 'NEFT-OUT-1',
      }),
    });
    expect(payout1.status).toBe(201);

    const payoutDup = await req(`/api/fixed-chit/memberships/${reg1.body.membership.id}/payout`, {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        payoutDate: '2027-01-15',
        paymentMethod: 'BANK_TRANSFER',
      }),
    });
    expect(payoutDup.status).toBe(409);

    // 7. Verify Reports reflect real DB figures
    const report = await req('/api/reports?type=DAILY_COLLECTION', { cookie: superCookie });
    expect(report.status).toBe(200);
    expect(report.body.summary.completedTotalPaise).toBe(5_000 * 100);
  });

  it('runs Bid Chit ₹3L auction finalization, reserved month 2, and audit logging', async () => {
    const schemes = await req('/api/bid-chit/schemes', { cookie: superCookie });
    const scheme3L = schemes.body.schemes.find((s: { scheme_code: string }) => s.scheme_code === 'BID_3L');

    const bg = await req('/api/bid-chit/groups', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        groupName: 'Test 3L Group',
        schemeId: scheme3L.id,
        memberCount: 20,
        roundingPolicy: 'FLOOR',
        startDate: '2026-09-01',
      }),
    });
    expect(bg.status).toBe(201);
    const groupId = bg.body.group.id;

    // Enroll Customer 1
    const custs = await req('/api/customers', { cookie: superCookie });
    const mem = await req(`/api/bid-chit/groups/${groupId}/members`, {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        customerId: custs.body.customers[0].id,
        joinedDate: '2026-09-01',
      }),
    });
    expect(mem.status).toBe(201);

    for (let i = 2; i <= 6; i++) {
      const customer = await registerTestCustomerWithKyc(baseUrl, superCookie, {
        fullName: 'Auction Customer ' + i,
        mobile: '990077880' + i,
        address: '10 MG Road',
        registrationDate: '2026-07-01',
      });
      expect(customer.status).toBe(201);
      const enrollment = await post('bid-chit/groups/' + groupId + '/members', {
        customerId: customer.body.customer.id, joinedDate: '2026-09-01',
      });
      expect(enrollment.status).toBe(201);
    }
    const preview = await post('bid-chit/auctions/preview', {
      bidGroupId: groupId, monthNumber: 1, bidAmountPaise: 50_000 * 100,
    });
    expect(preview.body.calculation).toMatchObject({ memberCount: 6, individualDividendPaise: 683333 });
    const m1 = await req('/api/bid-chit/auctions/finalize', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        bidGroupId: groupId,
        monthNumber: 1,
        auctionDate: '2026-09-05',
        winnerMemberId: mem.body.member.id,
        bidAmountPaise: 50_000 * 100,
        expectedMemberCount: 6,
      }),
    });
    expect(m1.status).toBe(200);
    expect(m1.body.calculation).toEqual(preview.body.calculation);
    expect(m1.body.calculation.installmentPaise).toBe(1316700); // ₹13,166.67 rounded up to ₹13,167 whole rupee
    expect(m1.body.calculation.payoutPaise).toBe(250_000 * 100);

    // Finalize Month 2 (Reserved -> full ₹20,000 installment)
    const m2 = await req('/api/bid-chit/auctions/finalize', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        bidGroupId: groupId,
        monthNumber: 2,
        auctionDate: '2026-10-05',
      }),
    });
    expect(m2.status).toBe(200);
    expect(m2.body.calculation.isReserved).toBe(true);
    expect(m2.body.calculation.installmentPaise).toBe(20_000 * 100);

    // Verify Audit logs recorded actions
    const logs = await req('/api/admin/audit-logs', { cookie: superCookie });
    expect(logs.status).toBe(200);
    expect(logs.body.logs.length).toBeGreaterThan(5);
  });
  const post = (path: string, data: object) => req('/api/' + path, {
    cookie: superCookie, method: 'POST', body: JSON.stringify(data),
  });
  const get = async (path: string) => (await req('/api/' + path, { cookie: superCookie })).body;

  async function createGroup(code: string) {
    const schemes = (await get('bid-chit/schemes')).schemes;
    const schemeId = schemes.find((s: { scheme_code: string }) => s.scheme_code === code).id;
    const startDate = '2026-12-01';
    const group = await post('bid-chit/groups', { groupName: 'Acceptance ' + code, schemeId, memberCount: 20, startDate });
    expect(group.status).toBe(201);
    const bidGroupId = group.body.group.id;
    const customerId = (await get('customers')).customers[0].id;
    const member = await post('bid-chit/groups/' + bidGroupId + '/members', { customerId, joinedDate: startDate });
    expect(member.status).toBe(201);
    return { bidGroupId, customerId, winnerMemberId: member.body.member.id };
  }

  it('schedules, reschedules and locks a live auction without prematurely creating dues', async () => {
    vi.spyOn(clock, 'businessNow').mockReturnValue({ date: '2027-01-05', time: '09:30' });
    const { bidGroupId, winnerMemberId } = await createGroup('BID_4L');
    const month = { bidGroupId, monthNumber: 1 };
    const schedule = { ...month, auctionDate: '2027-01-06', auctionTime: '18:00' };
    const result = { ...month, winnerMemberId, bidAmountPaise: 2000000 };
    const count = (await get('payments/dues/open')).dues.length;
    expect((await post('bid-chit/auctions/schedule', { ...schedule, monthNumber: 2 })).status).toBe(400);
    expect((await post('bid-chit/auctions/schedule', { ...schedule, auctionDate: '2027-01-04' })).status).toBe(400);
    expect((await post('bid-chit/auctions/schedule', schedule)).status).toBe(200);
    expect((await get('payments/dues/open')).dues).toHaveLength(count);
    expect((await get('bid-chit/auctions/calendar')).auctions).toContainEqual(expect.objectContaining({
      bid_group_id: bidGroupId, auction_date: '2027-01-06', auction_time: '18:00', status: 'PENDING',
    }));
    expect((await post('bid-chit/auctions/finalize', result)).status).toBe(400);
    expect((await post('bid-chit/auctions/schedule', { ...schedule, auctionDate: '2027-01-05' })).status).toBe(200);
    expect((await post('bid-chit/auctions/finalize', result)).status).toBe(400);
    vi.spyOn(clock, 'businessNow').mockReturnValue({ date: '2027-01-05', time: '18:00' });
    expect((await post('bid-chit/months/process', result)).status).toBe(400);
    const closed = await post('bid-chit/auctions/finalize', result);
    expect(closed.body.bidMonth).toMatchObject({ status: 'FINALIZED', auction_date: '2027-01-05', installment_paise: 1700000 });
    expect((await post('bid-chit/auctions/schedule', schedule)).status).toBe(409);
    expect((await post('bid-chit/auctions/finalize', result)).status).toBe(409);
  });

  it('processes standard and company months without auctions and reconciles partial and full payments', async () => {
    const { bidGroupId, customerId } = await createGroup('BID_1L');
    // Enroll 9 additional active members via a second customer so BID_1L (10-month capacity) has 10 active members
    const allCusts = (await get('customers')).customers;
    const secondCustomerId = allCusts[1]?.id ?? customerId;
    for (let i = 2; i <= 10; i += 1) {
      const extra = await post('bid-chit/groups/' + bidGroupId + '/members', {
        customerId: secondCustomerId,
        indirectName: `Member ${i}`,
        joinedDate: '2026-12-01',
      });
      expect(extra.status).toBe(201);
    }
    const month = { bidGroupId, monthNumber: 1 };
    expect((await post('bid-chit/auctions/schedule', { ...month, auctionDate: '2027-03-01' })).status).toBe(400);
    expect((await post('bid-chit/months/process', { ...month, bidAmountPaise: 3200000 })).status).toBe(400);
    const one = await post('bid-chit/months/process', month);
    // 10 active members: bid ₹30,000 - commission ₹3,000 = ₹27,000 pool / 10 = ₹2,700 dividend -> ₹7,300 installment
    expect(one.body.bidMonth).toMatchObject({ auction_date: null, applied_bid_paise: 3000000, installment_paise: 730000 });
    const before = (await get('dashboard/summary')).metrics;
    const last = await post('bid-chit/months/process', { bidGroupId, monthNumber: 10 });
    expect(last.body.bidMonth).toMatchObject({ auction_date: null, installment_paise: 1000000, commission_paise: 0, applied_bid_paise: 0 });
    const due = (await get('payments/dues/open')).dues.find((r: {month_number: number; chit_category: string; customer_id: number}) =>
      r.chit_category === 'BID' && r.month_number === 10 && r.customer_id === customerId);
    expect(due.status).toBe('COMPANY_RESERVED');
    for (const remaining of [1000000, 600000, 0]) {
      if (remaining < 1000000) {
        const payment = await post('payments', { chitCategory: 'BID', dueId: due.due_id,
          amountPaise: remaining ? 400000 : 600000, paymentMethod: 'CASH', paymentStatus: 'COMPLETED',
          paymentDate: '2027-01-05', idempotencyKey: 'ACCEPTANCE-PAY-' + remaining });
        expect(payment.status).toBe(201);
        const detail = await get('payments/receipts/' + payment.body.receipt.id);
        expect(detail.history).toHaveLength(11);
        expect(detail.receipt.remaining_months).toBe(0);
        if (remaining) expect(detail.history.at(-1)).toMatchObject({ payment_status: 'UNPAID', amount_paise: remaining });
        expect(detail.history.at(remaining ? -2 : -1).receipt_number).toBe(payment.body.receipt.receipt_number);
      }
      const group = await get('bid-chit/groups/' + bidGroupId);
      expect(group.members[0]).toMatchObject({
        payment_status: remaining === 1000000 ? 'UNPAID' : 'PARTIALLY_PAID',
        outstanding_paise: 730000 + remaining,
      });
      const metrics = (await get('dashboard/summary')).metrics;
      const report = await get('reports?type=OUTSTANDING_DUES');
      const profile = await get('customers/' + customerId);
      const open = (await get('payments/dues/open')).dues;
      const total = (rows: { balance_paise: number }[]) => rows.reduce((sum, row) => sum + row.balance_paise, 0);
      expect(metrics.totalOutstandingPaise).toBe(before.totalOutstandingPaise + 9_000_000 + remaining);
      expect(metrics.pendingPaymentsCount).toBe(open.length);
      expect(report.summary.totalOutstandingPaise).toBe(total(open));
      expect(metrics.totalOutstandingPaise).toBe(total(open));
      expect(total(profile.outstandingDues)).toBe(total(open.filter((r: {customer_id: number}) => r.customer_id === customerId)));
    }
  });
});
