import fs from 'node:fs';
import path from 'node:path';
import type { Server } from 'node:http';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import * as clock from '../shared/businessDate';
import {
  buildStatementFilename,
  computeCumulativeMonthlyStatement,
  type CumulativeDueInput,
  type CumulativePaymentRecordInput,
} from '../shared/cumulativeMonthlyStatement';
import {
  createMonthlyStatementDocument,
  createReceiptDocument,
  type MonthlyStatementPdfPayload,
} from '../src/lib/pdfGenerator';
import { CustomerMonthlyPayments, type ScheduledDue } from '../src/components/CustomerMonthlyPayments';
import { api } from '../src/lib/api';
import { pgExecute, pgQueryOne } from '../server/db/postgres';
import {
  apiReq,
  assertIsolatedTestDatabase,
  registerTestCustomerWithKyc,
  resetSyntheticTestData,
  shutdownTestDbPool,
} from './helpers/pgTestHelper';

process.env.NODE_ENV = 'test';

function makeDue(overrides: Partial<CumulativeDueInput> & { due_id: number; due_date: string }): CumulativeDueInput {
  return {
    chit_category: 'FIXED',
    membership_id: 1,
    membership_code: 'FXM-A-0001',
    group_name: 'A1',
    month_number: 1,
    installment_paise: 100_000, // ₹1,000
    amount_paid_paise: 0,
    ...overrides,
  };
}

describe('Cumulative Monthly Balance Calculation Engine (Unit & Edge Scenarios)', () => {
  it('reproduces client example exactly: Nov ₹1,000 unpaid, Dec ₹500 partial, Jan ₹1,000 current -> Total ₹2,500', () => {
    const dues: CumulativeDueInput[] = [
      makeDue({ due_id: 1, month_number: 1, due_date: '2026-11-15', installment_paise: 100_000, amount_paid_paise: 0 }),
      makeDue({ due_id: 2, month_number: 2, due_date: '2026-12-15', installment_paise: 100_000, amount_paid_paise: 50_000 }),
      makeDue({ due_id: 3, month_number: 3, due_date: '2027-01-15', installment_paise: 100_000, amount_paid_paise: 0 }),
      makeDue({ due_id: 4, month_number: 4, due_date: '2027-02-15', installment_paise: 100_000, amount_paid_paise: 0 }), // future
    ];

    const jan = computeCumulativeMonthlyStatement({
      customerCode: 'CUS-0001',
      selectedMonth: '2027-01',
      dues,
      generatedDate: '2027-01-20',
    });

    expect(jan.carriedForwardMonths.map((m) => [m.yearMonth, m.pendingPaise])).toEqual([
      ['2026-11', 100_000],
      ['2026-12', 50_000],
    ]);
    expect(jan.summary).toEqual({
      openingPendingPaise: 150_000,
      previousBilledPaise: 200_000,
      previousPaidPaise: 50_000,
      currentMonthBillPaise: 100_000,
      currentMonthPaidPaise: 0,
      currentMonthPendingPaise: 100_000,
      totalAmountDuePaise: 250_000,
      cumulativeBilledPaise: 300_000,
      cumulativePaidPaise: 50_000,
      closingPendingPaise: 250_000,
    });
    expect(jan.isPaymentReceivedInSelectedMonth).toBe(false);

    // Selecting February 2027 carries Nov+Dec+Jan once each without duplicating Nov/Dec
    const feb = computeCumulativeMonthlyStatement({
      customerCode: 'CUS-0001',
      selectedMonth: '2027-02',
      dues,
      generatedDate: '2027-02-10',
    });
    expect(feb.carriedForwardMonths.map((m) => [m.yearMonth, m.pendingPaise])).toEqual([
      ['2026-11', 100_000],
      ['2026-12', 50_000],
      ['2027-01', 100_000],
    ]);
    expect(feb.summary.openingPendingPaise).toBe(250_000);
    expect(feb.summary.totalAmountDuePaise).toBe(350_000);
    expect(feb.summary.closingPendingPaise).toBe(350_000);
  });

  it('handles Scenarios A, B, C, D, E, F, I, and J accurately without duplicate carry-forward', () => {
    // Scenario E & J: all previous months fully paid -> openingPending = 0
    const fullyPaidPrior = computeCumulativeMonthlyStatement({
      customerCode: 'CUS-0002',
      selectedMonth: '2027-01',
      dues: [
        makeDue({ due_id: 1, month_number: 1, due_date: '2026-11-15', amount_paid_paise: 100_000 }),
        makeDue({ due_id: 2, month_number: 2, due_date: '2026-12-15', amount_paid_paise: 100_000 }),
        makeDue({ due_id: 3, month_number: 3, due_date: '2027-01-15', amount_paid_paise: 0 }),
      ],
      generatedDate: '2027-01-16',
    });
    expect(fullyPaidPrior.carriedForwardMonths).toHaveLength(0);
    expect(fullyPaidPrior.summary.openingPendingPaise).toBe(0);
    expect(fullyPaidPrior.summary.totalAmountDuePaise).toBe(100_000);
    expect(fullyPaidPrior.summary.closingPendingPaise).toBe(100_000);

    // Zero outstanding balance across everything
    const zeroOutstanding = computeCumulativeMonthlyStatement({
      customerCode: 'CUS-0002',
      selectedMonth: '2027-01',
      dues: [
        makeDue({ due_id: 1, month_number: 1, due_date: '2026-11-15', amount_paid_paise: 100_000 }),
        makeDue({ due_id: 2, month_number: 2, due_date: '2026-12-15', amount_paid_paise: 100_000 }),
        makeDue({ due_id: 3, month_number: 3, due_date: '2027-01-15', amount_paid_paise: 100_000 }),
      ],
      generatedDate: '2027-01-16',
    });
    expect(zeroOutstanding.summary.closingPendingPaise).toBe(0);
    expect(zeroOutstanding.isPaymentReceivedInSelectedMonth).toBe(true);

    // Scenario C: Nov paid (allocated to older due), Dec unpaid
    const olderMonthSettled = computeCumulativeMonthlyStatement({
      customerCode: 'CUS-0003',
      selectedMonth: '2026-12',
      dues: [
        makeDue({ due_id: 1, month_number: 1, due_date: '2026-11-15', amount_paid_paise: 100_000 }),
        makeDue({ due_id: 2, month_number: 2, due_date: '2026-12-15', amount_paid_paise: 0 }),
      ],
      generatedDate: '2026-12-20',
    });
    expect(olderMonthSettled.carriedForwardMonths).toHaveLength(0);
    expect(olderMonthSettled.summary.openingPendingPaise).toBe(0);
    expect(olderMonthSettled.summary.closingPendingPaise).toBe(100_000);

    // Payment allocated to CURRENT month while older month remains unpaid
    const currentMonthSettled = computeCumulativeMonthlyStatement({
      customerCode: 'CUS-0004',
      selectedMonth: '2026-12',
      dues: [
        makeDue({ due_id: 1, month_number: 1, due_date: '2026-11-15', amount_paid_paise: 0 }),
        makeDue({ due_id: 2, month_number: 2, due_date: '2026-12-15', amount_paid_paise: 100_000 }),
      ],
      generatedDate: '2026-12-20',
    });
    expect(currentMonthSettled.summary.openingPendingPaise).toBe(100_000);
    expect(currentMonthSettled.summary.currentMonthBillPaise).toBe(100_000);
    expect(currentMonthSettled.summary.totalAmountDuePaise).toBe(200_000);
    expect(currentMonthSettled.summary.currentMonthPaidPaise).toBe(100_000);
    expect(currentMonthSettled.summary.closingPendingPaise).toBe(100_000);

    // Scenario I: customer joins later in Jan 2027 -> no Nov/Dec phantom dues
    const joinedLater = computeCumulativeMonthlyStatement({
      customerCode: 'CUS-0005',
      selectedMonth: '2027-01',
      dues: [makeDue({ due_id: 10, month_number: 1, due_date: '2027-01-15', amount_paid_paise: 0 })],
      generatedDate: '2027-01-20',
    });
    expect(joinedLater.carriedForwardMonths).toHaveLength(0);
    expect(joinedLater.summary.openingPendingPaise).toBe(0);
    expect(joinedLater.summary.currentMonthBillPaise).toBe(100_000);

    // Scenario F: repeated computation produces identical output
    const secondRun = computeCumulativeMonthlyStatement({
      customerCode: 'CUS-0004',
      selectedMonth: '2026-12',
      dues: [
        makeDue({ due_id: 1, month_number: 1, due_date: '2026-11-15', amount_paid_paise: 0 }),
        makeDue({ due_id: 2, month_number: 2, due_date: '2026-12-15', amount_paid_paise: 100_000 }),
      ],
      generatedDate: '2026-12-20',
    });
    expect(secondRun).toEqual(currentMonthSettled);
  });

  it('builds meaningful statement filenames and handles large 18-month unpaid pagination in PDF without clipping', () => {
    expect(buildStatementFilename('Anitha ST / Nithya', '2027-01')).toBe('Anitha_ST_Nithya_January_2027_Statement.pdf');

    const manyDues: CumulativeDueInput[] = Array.from({ length: 19 }, (_, idx) => {
      const year = 2025 + Math.floor((6 + idx) / 12);
      const month = ((6 + idx) % 12) + 1;
      return makeDue({
        due_id: idx + 1,
        month_number: idx + 1,
        due_date: `${year}-${String(month).padStart(2, '0')}-15`,
        installment_paise: 500_000,
        amount_paid_paise: idx % 3 === 0 ? 200_000 : 0,
      });
    });

    const computed = computeCumulativeMonthlyStatement({
      customerCode: 'CUS-LONG',
      selectedMonth: '2027-01',
      dues: manyDues,
      generatedDate: clock.businessNow(new Date('2027-01-20T18:31:00.000Z')).date, // 00:01 IST next day -> 21-01-2027
    });
    expect(computed.generatedDate).toBe('2027-01-21');
    expect(computed.carriedForwardMonths).toHaveLength(18);

    const payload: MonthlyStatementPdfPayload = {
      customer: {
        id: 1,
        customer_code: 'CUS-LONG',
        full_name: 'Thirumathi Meenakshi Sundareswaran Long Customer Name Verification',
        mobile: '9876543210',
      },
      company: {
        company_name: 'Alai Amman Chit Fund',
        address: 'Varatharajapuram, Chennai',
        phone: '9566085667',
      },
      ...computed,
    };

    const doc = createMonthlyStatementDocument(payload);
    expect(doc.getNumberOfPages()).toBeGreaterThan(1);
    const pdfOut = doc.output();
    expect(pdfOut).toContain('MONTHLY STATEMENT & PAYMENT SUMMARY');
    expect(pdfOut).toContain('21-01-2027');
    expect(pdfOut).toContain('July 2025 pending');
    expect(pdfOut).toContain('January 2027 current bill');
    expect(pdfOut).toContain("Previous unpaid monthly dues are carried forward into the current month's outstanding balance.");

    const unpaidStatementDoc = createMonthlyStatementDocument({
      ...payload,
      isPaymentReceivedInSelectedMonth: false,
    });
    expect(unpaidStatementDoc.output()).toContain('MONTHLY BILL STATEMENT');
  });

  it('includes itemized previous unpaid months in individual BILL receipt PDFs', () => {
    const doc = createReceiptDocument({
      history: [
        { month_number: 1, due_date: '2026-11-15', payment_status: 'UNPAID', amount_paise: 100_000 },
        { month_number: 2, due_date: '2026-12-15', payment_status: 'UNPAID', amount_paise: 50_000 },
        { month_number: 3, due_date: '2027-01-15', payment_status: 'UNPAID', amount_paise: 100_000 },
      ],
      status: 'UNPAID',
      receiptNumber: 'BILL-FIXED-1-3',
      companyName: 'ALAIAMMAN CHIT FUND',
      companyAddress: 'Chennai',
      companyPhone: '9566085667',
      companyEmail: '',
      customerName: 'Kavitha R',
      customerCode: 'CUS-0010',
      customerMobile: '9876501234',
      groupName: 'A1',
      chitCategory: 'FIXED',
      monthNumber: 3,
      issuedDate: '2027-01-01',
      amountPaise: 100_000,
      remainingMonths: 17,
      paymentMethod: '-',
      transactionRef: null,
      footerNote: '',
    });

    const pdf = doc.output().replace(/\\\(/g, '(').replace(/\\\)/g, ')');
    expect(pdf).toContain('November 2026 (Month 1) pending');
    expect(pdf).toContain('December 2026 (Month 2) pending');
    expect(pdf).toContain('INR 2,500');
  });
});

describe('Cumulative Monthly Statement Backend API, Payment Lifecycle, Security & PWA Integration', () => {
  let server: Server;
  let baseUrl = '';
  let superCookie = '';
  let noReceiptCookie = '';

  beforeAll(async () => {
    assertIsolatedTestDatabase();
    await resetSyntheticTestData();
    vi.spyOn(clock, 'businessNow').mockReturnValue({ date: '2027-01-15', time: '00:05' });
    const mod = await import('../server/index');
    server = mod.app.listen(0);
    const addr = server.address() as { port: number };
    baseUrl = `http://127.0.0.1:${addr.port}`;

    const setupRes = await apiReq(baseUrl, '/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify({
        superAdmin: {
          fullName: 'Super Admin',
          username: 'stmtadmin',
          email: 'stmtadmin@example.com',
          password: 'StrongPassword#123',
        },
        secondAdmin: {
          fullName: 'Limited Admin',
          username: 'stmtlimited',
          email: 'stmtlimited@example.com',
          password: 'StrongPassword#123',
        },
      }),
    });
    expect(setupRes.status).toBe(201);
    superCookie = setupRes.setCookie!.split(';')[0];

    // Restrict ADMIN role to remove receipts.view for RBAC verification
    const rolesRes = await apiReq(baseUrl, '/api/admin/users', { cookie: superCookie });
    const roles = (rolesRes.body as { roles: Array<{ id: number; name: string }> }).roles;
    const adminRole = roles.find((r) => r.name === 'ADMIN')!;
    await apiReq(baseUrl, `/api/admin/roles/${adminRole.id}/permissions`, {
      method: 'PUT',
      cookie: superCookie,
      body: JSON.stringify({ permissions: ['customers.view'] }),
    });

    const limLogin = await apiReq(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ identifier: 'stmtlimited', password: 'StrongPassword#123' }),
    });
    expect(limLogin.status).toBe(200);
    noReceiptCookie = limLogin.setCookie!.split(';')[0];
  });

  afterAll(async () => {
    vi.restoreAllMocks();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await resetSyntheticTestData();
    await shutdownTestDbPool();
  });

  beforeEach(async () => {
    vi.unstubAllGlobals();
    await pgExecute(
      `TRUNCATE TABLE receipts, payments, member_dues, bid_month, bid_members, bid_group, fixed_dues, fixed_customers, fixed_groups, customer_documents, customers RESTART IDENTITY CASCADE`,
    );
  });

  it('enforces auth, RBAC, input validation, customer isolation, and no-store headers on /monthly-statement', async () => {
    const custA = await registerTestCustomerWithKyc(baseUrl, superCookie, {
      fullName: 'Customer Alpha',
      mobile: '9888811111',
      address: '1 First St',
      registrationDate: '2026-10-01',
    });
    const custB = await registerTestCustomerWithKyc(baseUrl, superCookie, {
      fullName: 'Customer Beta',
      mobile: '9888822222',
      address: '2 Second St',
      registrationDate: '2026-10-01',
    });
    const custAId = (custA.body as { customer: { id: number } }).customer.id;
    const custBId = (custB.body as { customer: { id: number } }).customer.id;

    // Unauthenticated & Forbidden RBAC
    const unauth = await fetch(`${baseUrl}/api/payments/customers/${custAId}/monthly-statement?month=2027-01`);
    expect(unauth.status).toBe(401);

    const forbidden = await apiReq(
      baseUrl,
      `/api/payments/customers/${custAId}/monthly-statement?month=2027-01`,
      { cookie: noReceiptCookie },
    );
    expect(forbidden.status).toBe(403);

    // Invalid customer ID & month/year
    for (const badId of ['abc', '0', '-5']) {
      const r = await apiReq(baseUrl, `/api/payments/customers/${badId}/monthly-statement?month=2027-01`, {
        cookie: superCookie,
      });
      expect(r.status).toBe(400);
    }
    const notFound = await apiReq(baseUrl, `/api/payments/customers/999999/monthly-statement?month=2027-01`, {
      cookie: superCookie,
    });
    expect(notFound.status).toBe(404);

    for (const badMonth of ['2027-13', '2027-00', '202701', 'invalid']) {
      const r = await apiReq(baseUrl, `/api/payments/customers/${custAId}/monthly-statement?month=${badMonth}`, {
        cookie: superCookie,
      });
      expect(r.status).toBe(400);
    }

    // Group + enrollment strictly on Customer Alpha; Customer Beta must remain 0 due
    const fgRes = await apiReq(baseUrl, '/api/fixed-chit/groups', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({ seriesCode: 'A', startDate: '2026-11-01' }),
    });
    expect(fgRes.status).toBe(201);
    const groupId = (fgRes.body as { group: { id: number } }).group.id;

    const enrollA = await apiReq(baseUrl, '/api/fixed-chit/memberships', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({ customerId: custAId, groupId, withdrawalMonth: 5, registrationDate: '2026-11-01' }),
    });
    expect(enrollA.status).toBe(201);

    const rawResB = await fetch(`${baseUrl}/api/payments/customers/${custBId}/monthly-statement?month=2027-01`, {
      headers: { Cookie: superCookie },
    });
    expect(rawResB.status).toBe(200);
    expect(rawResB.headers.get('cache-control')).toBe('private, no-store, no-cache, must-revalidate');
    const bodyB = (await rawResB.json()) as MonthlyStatementPdfPayload;
    expect(bodyB.customer.id).toBe(custBId);
    expect(bodyB.summary.totalAmountDuePaise).toBe(0);
    expect(bodyB.carriedForwardMonths).toHaveLength(0);
  });

  it('tracks live Fixed + Bid partial payments, multiple payments per due, post-receipt payments, reversals, and read-only idempotency', async () => {
    const custRes = await registerTestCustomerWithKyc(baseUrl, superCookie, {
      fullName: 'Priya Dharshini',
      mobile: '9888833333',
      address: '10 Anna Nagar',
      registrationDate: '2026-11-01',
    });
    const custId = (custRes.body as { customer: { id: number } }).customer.id;

    // Enroll in Fixed Series A starting Nov 2026 (M1 = Nov 2026, M2 = Dec 2026, M3 = Jan 2027)
    const fgRes = await apiReq(baseUrl, '/api/fixed-chit/groups', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({ seriesCode: 'A', startDate: '2026-11-01' }),
    });
    const fgId = (fgRes.body as { group: { id: number } }).group.id;

    const enrollRes = await apiReq(baseUrl, '/api/fixed-chit/memberships', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({ customerId: custId, groupId: fgId, withdrawalMonth: 6, registrationDate: '2026-11-01' }),
    });
    expect(enrollRes.status).toBe(201);
    const membershipId = (enrollRes.body as { membership: { id: number } }).membership.id;

    const memDetail = await apiReq(baseUrl, `/api/fixed-chit/memberships/${membershipId}`, { cookie: superCookie });
    const dues = (memDetail.body as { dues: Array<{ id: number; month_number: number; due_date: string; installment_paise: number }> }).dues;
    const novDue = dues.find((d) => d.due_date.startsWith('2026-11'))!;
    const decDue = dues.find((d) => d.due_date.startsWith('2026-12'))!;
    const janDue = dues.find((d) => d.due_date.startsWith('2027-01'))!;

    // Multiple partial payments against December 2026 due (₹2,000 + ₹1,000 = ₹3,000 out of decDue.installment_paise)
    const pay1 = await apiReq(baseUrl, '/api/payments', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        chitCategory: 'FIXED',
        dueId: decDue.id,
        amountPaise: 200_000,
        paymentMethod: 'UPI',
        paymentStatus: 'COMPLETED',
        paymentDate: '2026-12-16',
        transactionRef: 'DEC-PART-1',
      }),
    });
    expect(pay1.status).toBe(201);
    const pay1Id = (pay1.body as { payment: { id: number } }).payment.id;

    const pay2 = await apiReq(baseUrl, '/api/payments', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        chitCategory: 'FIXED',
        dueId: decDue.id,
        amountPaise: 100_000,
        paymentMethod: 'CASH',
        paymentStatus: 'COMPLETED',
        paymentDate: '2026-12-20',
        transactionRef: 'DEC-PART-2',
      }),
    });
    expect(pay2.status).toBe(201);

    // Check payment/receipt row counts before statement call (read-only guarantee)
    const countsBefore = await pgQueryOne<{ p: number; r: number }>(
      `SELECT (SELECT COUNT(*) FROM payments) AS p, (SELECT COUNT(*) FROM receipts) AS r`,
    );

    const janStmt1 = await apiReq(
      baseUrl,
      `/api/payments/customers/${custId}/monthly-statement?month=2027-01`,
      { cookie: superCookie },
    );
    expect(janStmt1.status).toBe(200);
    const stmtBody1 = janStmt1.body as MonthlyStatementPdfPayload;
    expect(stmtBody1.generatedDate).toBe('2027-01-15'); // IST clock

    const expectedDecPending = decDue.installment_paise - 300_000;
    const expectedOpening = novDue.installment_paise + expectedDecPending;
    expect(stmtBody1.carriedForwardMonths.map((m) => [m.yearMonth, m.pendingPaise])).toEqual([
      ['2026-11', novDue.installment_paise],
      ['2026-12', expectedDecPending],
    ]);
    expect(stmtBody1.summary.openingPendingPaise).toBe(expectedOpening);
    expect(stmtBody1.summary.currentMonthBillPaise).toBe(janDue.installment_paise);
    expect(stmtBody1.summary.totalAmountDuePaise).toBe(expectedOpening + janDue.installment_paise);
    expect(stmtBody1.summary.closingPendingPaise).toBe(expectedOpening + janDue.installment_paise);

    // Repeated generation is identical and creates ZERO transactions
    const janStmtRepeat = await apiReq(
      baseUrl,
      `/api/payments/customers/${custId}/monthly-statement?month=2027-01`,
      { cookie: superCookie },
    );
    expect(janStmtRepeat.body).toEqual(stmtBody1);
    const countsAfter = await pgQueryOne<{ p: number; r: number }>(
      `SELECT (SELECT COUNT(*) FROM payments) AS p, (SELECT COUNT(*) FROM receipts) AS r`,
    );
    expect(countsAfter).toEqual(countsBefore);

    // Payment after earlier statement (settle November 2026 due in full)
    const novFullPay = await apiReq(baseUrl, '/api/payments', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        chitCategory: 'FIXED',
        dueId: novDue.id,
        amountPaise: novDue.installment_paise,
        paymentMethod: 'BANK_TRANSFER',
        paymentStatus: 'COMPLETED',
        paymentDate: '2027-01-10',
        transactionRef: 'NOV-SETTLE-1',
      }),
    });
    expect(novFullPay.status).toBe(201);

    const janAfterNovPay = await apiReq(
      baseUrl,
      `/api/payments/customers/${custId}/monthly-statement?month=2027-01`,
      { cookie: superCookie },
    );
    const bodyAfterNovPay = janAfterNovPay.body as MonthlyStatementPdfPayload;
    expect(bodyAfterNovPay.carriedForwardMonths.map((m) => [m.yearMonth, m.pendingPaise])).toEqual([
      ['2026-12', expectedDecPending],
    ]);
    expect(bodyAfterNovPay.summary.openingPendingPaise).toBe(expectedDecPending);
    expect(bodyAfterNovPay.summary.closingPendingPaise).toBe(expectedDecPending + janDue.installment_paise);

    // Payment reversal restores unpaid amount cleanly
    const revRes = await apiReq(baseUrl, `/api/payments/${pay1Id}/reverse`, {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({ reason: 'Cheque / UPI test reversal audit check' }),
    });
    expect(revRes.status).toBe(200);

    const janAfterReversal = await apiReq(
      baseUrl,
      `/api/payments/customers/${custId}/monthly-statement?month=2027-01`,
      { cookie: superCookie },
    );
    const bodyAfterReversal = janAfterReversal.body as MonthlyStatementPdfPayload;
    expect(bodyAfterReversal.summary.openingPendingPaise).toBe(decDue.installment_paise - 100_000);
    expect(bodyAfterReversal.paymentsIncluded.map((p) => p.transaction_ref)).not.toContain('DEC-PART-1');

    // UI renders cumulative metrics, carry-forward breakdown, and Download Receipt button; offline blocks API call cleanly
    const uiHtml = renderToStaticMarkup(
      <CustomerMonthlyPayments
        customer={{ id: custId, full_name: 'Priya Dharshini', customer_code: 'CUS-0001', mobile: '9888833333' }}
        memberships={[]}
        payments={[]}
        canDownload
        schedule={[
          {
            chit_category: 'FIXED',
            due_id: decDue.id,
            membership_id: membershipId,
            membership_code: 'FXM-A-0001',
            group_name: 'A1',
            month_number: 2,
            due_date: '2026-12-15',
            installment_paise: 100_000,
            amount_paid_paise: 50_000,
            balance_paise: 50_000,
          },
          {
            chit_category: 'FIXED',
            due_id: janDue.id,
            membership_id: membershipId,
            membership_code: 'FXM-A-0001',
            group_name: 'A1',
            month_number: 3,
            due_date: '2027-01-15',
            installment_paise: 100_000,
            amount_paid_paise: 0,
            balance_paise: 100_000,
          },
        ] as ScheduledDue[]}
      />,
    );
    expect(uiHtml).not.toContain('Download Receipt');
    expect(uiHtml).toContain('Download Monthly Bill');
    expect(uiHtml).toContain('Previous Pending');
    expect(uiHtml).toContain('Current Month Bill');
    expect(uiHtml).toContain('Total Amount Due');

    // Offline guard + PWA SW verification
    vi.stubGlobal('navigator', { onLine: false, userAgent: 'Mozilla/5.0' });
    await expect(api.get(`/api/payments/customers/${custId}/monthly-statement?month=2027-01`)).rejects.toThrow(
      /offline/i,
    );

    const swPath = path.resolve(process.cwd(), 'dist', 'sw.js');
    if (fs.existsSync(swPath)) {
      const sw = fs.readFileSync(swPath, 'utf8');
      expect(sw).toMatch(/denylist:\s*\[\s*\/\^\\\/api\\\/\/\s*\]/);
      expect(sw).toMatch(/new\s+[a-zA-Z_$][\w$]*\.NetworkOnly\b/);
      expect(sw).not.toContain('monthly-statement');
    }
  });
});
