import React from 'react';
import type { Server } from 'node:http';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  computeCombinedFifoAllocations,
  computeCumulativeMonthlyStatement,
  type CombinedAllocatableDueInput,
} from '../shared/cumulativeMonthlyStatement';
import { CustomerMonthlyPayments, type ScheduledDue } from '../src/components/CustomerMonthlyPayments';
import {
  apiReq,
  assertIsolatedTestDatabase,
  registerTestCustomerWithKyc,
  resetSyntheticTestData,
  shutdownTestDbPool,
} from './helpers/pgTestHelper';

describe('Combined Previous Pending Balance Inclusion & FIFO Settlement (Unit)', () => {
  it('handles zero, single, multiple, partially paid, and settled previous bills accurately', () => {
    // 1. No previous pending bills
    const noPrev = computeCumulativeMonthlyStatement({
      customerCode: 'CUS-01',
      selectedMonth: '2026-12',
      dues: [
        {
          chit_category: 'FIXED',
          due_id: 1,
          membership_id: 1,
          membership_code: 'FX-1',
          group_name: 'A1',
          month_number: 1,
          due_date: '2026-11-15',
          installment_paise: 500_000,
          amount_paid_paise: 500_000,
        },
        {
          chit_category: 'FIXED',
          due_id: 2,
          membership_id: 1,
          membership_code: 'FX-1',
          group_name: 'A1',
          month_number: 2,
          due_date: '2026-12-15',
          installment_paise: 600_000,
          amount_paid_paise: 0,
        },
      ],
    });
    expect(noPrev.summary.openingPendingPaise).toBe(0);
    expect(noPrev.summary.currentMonthBillPaise).toBe(600_000);
    expect(noPrev.summary.totalAmountDuePaise).toBe(600_000);
    expect(noPrev.carriedForwardMonths).toHaveLength(0);

    // 2. One previous unpaid bill
    const onePrev = computeCumulativeMonthlyStatement({
      customerCode: 'CUS-01',
      selectedMonth: '2026-12',
      dues: [
        {
          chit_category: 'FIXED',
          due_id: 1,
          membership_id: 1,
          membership_code: 'FX-1',
          group_name: 'A1',
          month_number: 1,
          due_date: '2026-11-15',
          installment_paise: 300_000,
          amount_paid_paise: 0,
        },
        {
          chit_category: 'FIXED',
          due_id: 2,
          membership_id: 1,
          membership_code: 'FX-1',
          group_name: 'A1',
          month_number: 2,
          due_date: '2026-12-15',
          installment_paise: 600_000,
          amount_paid_paise: 0,
        },
      ],
    });
    expect(onePrev.summary.openingPendingPaise).toBe(300_000);
    expect(onePrev.summary.totalAmountDuePaise).toBe(900_000);
    expect(onePrev.carriedForwardMonths.map((m) => [m.yearMonth, m.pendingPaise])).toEqual([['2026-11', 300_000]]);

    // 3. Exact client multi-month example (Sep 3000 + Oct 2500 + Nov 3000 = 8500 prev, Dec 6000 -> 14500)
    // Includes partially paid prior bill (Sep billed 5000, paid 2000 -> pending 3000) & fully paid Aug bill (excluded)
    const clientDues: CombinedAllocatableDueInput[] = [
      {
        chit_category: 'FIXED',
        due_id: 10,
        membership_id: 1,
        membership_code: 'FX-1',
        group_name: 'A1',
        month_number: 1,
        due_date: '2026-08-15',
        installment_paise: 400_000,
        amount_paid_paise: 400_000,
      },
      {
        chit_category: 'FIXED',
        due_id: 11,
        membership_id: 1,
        membership_code: 'FX-1',
        group_name: 'A1',
        month_number: 2,
        due_date: '2026-09-15',
        installment_paise: 500_000,
        amount_paid_paise: 200_000, // remaining ₹3,000
      },
      {
        chit_category: 'FIXED',
        due_id: 12,
        membership_id: 1,
        membership_code: 'FX-1',
        group_name: 'A1',
        month_number: 3,
        due_date: '2026-10-15',
        installment_paise: 250_000,
        amount_paid_paise: 0, // ₹2,500
      },
      {
        chit_category: 'FIXED',
        due_id: 13,
        membership_id: 1,
        membership_code: 'FX-1',
        group_name: 'A1',
        month_number: 4,
        due_date: '2026-11-15',
        installment_paise: 300_000,
        amount_paid_paise: 0, // ₹3,000
      },
      {
        chit_category: 'FIXED',
        due_id: 14,
        membership_id: 1,
        membership_code: 'FX-1',
        group_name: 'A1',
        month_number: 5,
        due_date: '2026-12-15',
        installment_paise: 600_000,
        amount_paid_paise: 0, // ₹6,000
      },
    ];

    const multi = computeCumulativeMonthlyStatement({
      customerCode: 'CUS-01',
      selectedMonth: '2026-12',
      dues: clientDues,
    });
    expect(multi.summary.openingPendingPaise).toBe(850_000);
    expect(multi.summary.currentMonthBillPaise).toBe(600_000);
    expect(multi.summary.totalAmountDuePaise).toBe(1_450_000);
    expect(multi.carriedForwardMonths.map((m) => [m.yearMonth, m.pendingPaise])).toEqual([
      ['2026-09', 300_000],
      ['2026-10', 250_000],
      ['2026-11', 300_000],
    ]);

    // 4. FIFO partial settlement of ₹10,000 across ₹14,500 combined dues clears Sep, Oct, Nov and leaves ₹4,500 in Dec
    const partialFifo = computeCombinedFifoAllocations({
      selectedMonth: '2026-12',
      dues: clientDues,
      paymentAmountPaise: 1_000_000,
    });
    expect(partialFifo.totalPendingPaise).toBe(1_450_000);
    expect(partialFifo.allocations.map((a) => [a.dueYearMonth, a.allocatedPaise, a.remainingDuePaise, a.newStatus])).toEqual([
      ['2026-09', 300_000, 0, 'PAID'],
      ['2026-10', 250_000, 0, 'PAID'],
      ['2026-11', 300_000, 0, 'PAID'],
      ['2026-12', 150_000, 450_000, 'PARTIALLY_PAID'],
    ]);

    // Overpayment rejected safely
    expect(() =>
      computeCombinedFifoAllocations({
        selectedMonth: '2026-12',
        dues: clientDues,
        paymentAmountPaise: 1_450_100,
      }),
    ).toThrow(/exceeds combined outstanding/i);
  });

  it('renders carried-forward breakdown toggle and Pay / Clear Dues action in CustomerMonthlyPayments', () => {
    const html = renderToStaticMarkup(
      <CustomerMonthlyPayments
        customer={{ id: 5, full_name: 'Kaviya', customer_code: 'CUS-0005', mobile: '9876543210' }}
        memberships={[]}
        payments={[]}
        canDownload
        canRecordPayment
        schedule={
          [
            {
              chit_category: 'FIXED',
              due_id: 1,
              membership_id: 1,
              membership_code: 'FXM-A-0001',
              group_name: 'A1',
              month_number: 1,
              due_date: '2026-09-15',
              installment_paise: 300_000,
              amount_paid_paise: 0,
              balance_paise: 300_000,
            },
            {
              chit_category: 'FIXED',
              due_id: 2,
              membership_id: 1,
              membership_code: 'FXM-A-0001',
              group_name: 'A1',
              month_number: 4,
              due_date: '2026-12-15',
              installment_paise: 600_000,
              amount_paid_paise: 0,
              balance_paise: 600_000,
            },
          ] as ScheduledDue[]
        }
      />,
    );
    expect(html).toContain('Previous unpaid dues carried forward');
    expect(html).toContain('View breakdown');
    expect(html).toContain('Pay / Clear Dues');
  });
});

describe('Combined Pending Dues Transactional FIFO Settlement Integration (PostgreSQL)', () => {
  let server: Server;
  let baseUrl = '';
  let superCookie = '';
  let restrictedCookie = '';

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
          fullName: 'Settle Admin',
          username: 'settle_root',
          email: 'settle_root@test.in',
          password: 'StrongPassword123!',
        },
        secondAdmin: {
          fullName: 'Viewer Only',
          username: 'settle_view',
          email: 'settle_view@test.in',
          password: 'StrongPassword456!',
        },
      }),
    });
    superCookie = setup.setCookie!.split(';')[0];

    const login2 = await apiReq(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ identifier: 'settle_view', password: 'StrongPassword456!' }),
    });
    restrictedCookie = login2.setCookie!.split(';')[0];
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await resetSyntheticTestData();
    await shutdownTestDbPool();
  });

  it('settles partially paid and multiple unpaid prior months FIFO, enforces RBAC/idempotency, and keeps future months accurate', async () => {
    const cust = await registerTestCustomerWithKyc(baseUrl, superCookie, {
      fullName: 'Multi Month Payer',
      mobile: '9876543000',
      address: '10 Anna Nagar, Madurai',
      registrationDate: '2026-09-01',
    });
    const custId = cust.body.customer.id as number;

    const fg = await apiReq(baseUrl, '/api/fixed-chit/groups', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({ seriesCode: 'A', startDate: '2026-09-01' }),
    });
    const fMem = await apiReq(baseUrl, '/api/fixed-chit/memberships', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        customerId: custId,
        groupId: fg.body.group.id,
        withdrawalMonth: 5,
        registrationDate: '2026-09-01',
      }),
    });

    const fDetail = await apiReq(baseUrl, `/api/fixed-chit/memberships/${fMem.body.membership.id}`, {
      cookie: superCookie,
    });
    const dueSep = fDetail.body.dues.find((d: { due_date: string }) => d.due_date.startsWith('2026-09'));
    const dueOct = fDetail.body.dues.find((d: { due_date: string }) => d.due_date.startsWith('2026-10'));
    const dueNov = fDetail.body.dues.find((d: { due_date: string }) => d.due_date.startsWith('2026-11'));
    const dueDec = fDetail.body.dues.find((d: { due_date: string }) => d.due_date.startsWith('2026-12'));

    // Pay ₹2,000 partial on September (out of ₹4,800 month 1 bill -> leaving ₹2,800 pending in Sep)
    const sepPart = await apiReq(baseUrl, '/api/payments', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        chitCategory: 'FIXED',
        dueId: dueSep.id,
        amountPaise: 200_000,
        paymentMethod: 'UPI',
        paymentDate: '2026-09-15',
        transactionRef: 'SEP-PART-1',
      }),
    });
    expect(sepPart.status).toBe(201);

    const decBefore = await apiReq(
      baseUrl,
      `/api/payments/customers/${custId}/monthly-statement?month=2026-12`,
      { cookie: superCookie },
    );
    expect(decBefore.status).toBe(200);
    const expectedPrevPending =
      (dueSep.installment_paise - 200_000) + dueOct.installment_paise + dueNov.installment_paise;
    const expectedCombined = expectedPrevPending + dueDec.installment_paise;
    expect(decBefore.body.summary.openingPendingPaise).toBe(expectedPrevPending);
    expect(decBefore.body.summary.totalAmountDuePaise).toBe(expectedCombined);

    // Strip payments.record permission from second admin and verify 403 RBAC enforcement
    const users = await apiReq(baseUrl, '/api/admin/users', { cookie: superCookie });
    const adminRole = users.body.roles.find((r: { name: string }) => r.name === 'ADMIN');
    await apiReq(baseUrl, `/api/admin/roles/${adminRole.id}/permissions`, {
      method: 'PUT',
      cookie: superCookie,
      body: JSON.stringify({
        permissions: adminRole.permissions.filter((p: string) => p !== 'payments.record'),
      }),
    });
    const rbacDenied = await apiReq(baseUrl, `/api/payments/customers/${custId}/settle-combined`, {
      method: 'POST',
      cookie: restrictedCookie,
      body: JSON.stringify({
        selectedMonth: '2026-12',
        amountPaise: 100_000,
        paymentMethod: 'CASH',
        paymentDate: '2026-12-25',
      }),
    });
    expect(rbacDenied.status).toBe(403);

    // Pay previous pending + partial December (leave ₹1,000 unpaid in Dec) via atomic settle-combined
    const payCombinedAmount = expectedCombined - 100_000;
    const settleRes = await apiReq(baseUrl, `/api/payments/customers/${custId}/settle-combined`, {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        selectedMonth: '2026-12',
        amountPaise: payCombinedAmount,
        paymentMethod: 'BANK_TRANSFER',
        paymentDate: '2026-12-25',
        transactionRef: 'BANK-CMB-01',
        idempotencyKey: 'CMB-IDEM-001',
      }),
    });
    expect(settleRes.status).toBe(201);
    expect(settleRes.body.allocations).toHaveLength(4);
    expect(settleRes.body.receipts).toHaveLength(4);
    expect(settleRes.body.remainingPendingPaise).toBe(100_000);

    // Duplicate idempotency & duplicate transaction ref rejected cleanly (409)
    const dupIdem = await apiReq(baseUrl, `/api/payments/customers/${custId}/settle-combined`, {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        selectedMonth: '2026-12',
        amountPaise: 50_000,
        paymentMethod: 'CASH',
        paymentDate: '2026-12-25',
        idempotencyKey: 'CMB-IDEM-001',
      }),
    });
    expect(dupIdem.status).toBe(409);

    const dupRef = await apiReq(baseUrl, `/api/payments/customers/${custId}/settle-combined`, {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        selectedMonth: '2026-12',
        amountPaise: 50_000,
        paymentMethod: 'BANK_TRANSFER',
        paymentDate: '2026-12-25',
        transactionRef: 'BANK-CMB-01',
        idempotencyKey: 'CMB-IDEM-002',
      }),
    });
    expect(dupRef.status).toBe(409);

    // December now shows Sep/Oct/Nov cleared (openingPending = 0) and only ₹1,000 closing pending
    const decAfter = await apiReq(
      baseUrl,
      `/api/payments/customers/${custId}/monthly-statement?month=2026-12`,
      { cookie: superCookie },
    );
    expect(decAfter.body.summary.openingPendingPaise).toBe(0);
    expect(decAfter.body.carriedForwardMonths).toHaveLength(0);
    expect(decAfter.body.summary.closingPendingPaise).toBe(100_000);

    // January 2027 carries forward ONLY ₹1,000 from December (never cleared Sep/Oct/Nov)
    const janStatement = await apiReq(
      baseUrl,
      `/api/payments/customers/${custId}/monthly-statement?month=2027-01`,
      { cookie: superCookie },
    );
    expect(janStatement.body.carriedForwardMonths.map((m: { yearMonth: string; pendingPaise: number }) => [m.yearMonth, m.pendingPaise])).toEqual([
      ['2026-12', 100_000],
    ]);
    expect(janStatement.body.summary.openingPendingPaise).toBe(100_000);

    // Dashboard total collection equals exact sum of payments recorded (Sep partial + combined settle = ₹2,000 + payCombinedAmount) without double counting
    const dash = await apiReq(baseUrl, '/api/dashboard/summary', { cookie: superCookie });
    expect(dash.body.metrics.totalCollectionPaise).toBe(200_000 + payCombinedAmount);
  });
});
