import * as clock from '../shared/businessDate';
import { defaultCollectionMonth, paymentStatus } from '../src/components/FixedCollections';
import type { Server } from 'node:http';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildInstallmentWhatsAppLink } from '../shared/reminders';
import { createReceiptDocument } from '../src/lib/pdfGenerator';
import {
  assertIsolatedTestDatabase,
  registerTestCustomerWithKyc,
  resetSyntheticTestData,
  shutdownTestDbPool,
} from './helpers/pgTestHelper';

vi.mock('../src/context/AuthContext', () => ({
  useAuth: () => ({
    hasPermission: () => true,
  }),
}));

process.env.NODE_ENV = 'test';

let server: Server;
let baseUrl = '';
let superCookie = '';

async function req(pathname: string, options: RequestInit & { cookie?: string } = {}) {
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
  vi.spyOn(clock, 'businessNow').mockReturnValue({ date: '2026-12-14', time: '10:00' });
  const mod = await import('../server/index');
  server = mod.app.listen(0);
  const addr = server.address() as { port: number };
  baseUrl = `http://127.0.0.1:${addr.port}`;

  const setup = await req('/api/auth/setup', {
    method: 'POST',
    body: JSON.stringify({
      superAdmin: {
        fullName: 'Payment Admin',
        username: 'payment_super',
        email: 'payment_super@test.in',
        password: 'StrongPassword123!',
      },
      secondAdmin: {
        fullName: 'Payment Ops',
        username: 'payment_ops',
        email: 'payment_ops@test.in',
        password: 'StrongPassword456!',
      },
    }),
  });
  superCookie = setup.setCookie!.split(';')[0];
}, 30_000);

afterAll(async () => {
  vi.restoreAllMocks();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await resetSyntheticTestData();
  await shutdownTestDbPool();
});

describe('WhatsApp Click-to-Chat message generation', () => {
  it('generates PAID confirmation messages with receipt numbers and encodes special characters safely', () => {
    const built = buildInstallmentWhatsAppLink({
      customerMobile: '9876543210',
      customerName: 'Arjun & Sons',
      groupName: 'Series A — Batch #1? (2026)',
      monthNumber: 2,
      amountPaise: 500000,
      dueDate: '2026-08-01',
      paymentDate: '2026-08-02',
      status: 'PAID',
      receiptNumber: 'RCP-2026-00012',
    });

    expect(built).not.toBeNull();
    expect(built!.url.startsWith('https://wa.me/919876543210?text=')).toBe(true);
    expect(built!.message).toContain('Greetings from Alaiamman Chit Fund!');
    expect(built!.message).toContain('Hello Arjun & Sons,');
    expect(built!.message).toContain('Month 2');
    expect(built!.message).toContain('Series A — Batch #1? (2026)');
    expect(built!.message).toContain('Payment Date: 02/08/2026');
    expect(built!.message).toContain('Receipt Number: RCP-2026-00012');
    expect(built!.message).toContain('Alaiamman Chit Fund');
    // URL query must encode &, ?, # safely
    const encodedPart = built!.url.split('?text=')[1];
    expect(encodedPart).not.toContain('&');
    expect(encodedPart).not.toContain('?');
    expect(encodedPart).not.toContain('#');
  });

  it('generates respectful PENDING and OVERDUE reminders without false paid confirmations', () => {
    const pending = buildInstallmentWhatsAppLink({
      customerMobile: '+91 98450 11223',
      customerName: 'Meenakshi',
      groupName: 'Fixed A',
      monthNumber: 4,
      amountPaise: 400000,
      dueDate: '2027-01-01',
      status: 'PENDING',
    });
    expect(pending).not.toBeNull();
    expect(pending!.url).toContain('https://wa.me/919845011223?text=');
    expect(pending!.message).toContain('Greetings from Alaiamman Chit Fund!');
    expect(pending!.message).toContain('Hello Meenakshi,');
    expect(pending!.message).toContain('Due date: 01/01/2027.');
    expect(pending!.message).not.toContain('Payment Date:');

    const overdue = buildInstallmentWhatsAppLink({
      customerMobile: '9845011223',
      customerName: 'Meenakshi',
      groupName: 'Fixed A',
      monthNumber: 3,
      amountPaise: 400000,
      dueDate: '2026-10-01',
      status: 'OVERDUE',
    });
    expect(overdue).not.toBeNull();
    expect(overdue!.message).toContain('Greetings from Alaiamman Chit Fund!');
    expect(overdue!.message).toContain('Due date: 01/10/2026.');
    expect(overdue!.message).toContain('Alaiamman Chit Fund');
  });

  it('returns empty url when customer mobile number is invalid', () => {
    const invalid = buildInstallmentWhatsAppLink({
      customerMobile: '12345',
      customerName: 'Test',
      groupName: 'Group',
      monthNumber: 1,
      amountPaise: 10000,
      dueDate: '2026-12-01',
      status: 'PENDING',
    });
    expect(invalid.phone).toBe('');
    expect(invalid.url).toBe('');
  });
});

describe('MemberInstallmentManager component UI', () => {
  it('renders Mark as Paid checkbox, Prepare WhatsApp Message checkbox, Click-to-Chat link, and Receipt button only for paid rows', async () => {
    const { MemberInstallmentManager } = await import('../src/components/MemberInstallmentManager');
    const html = renderToStaticMarkup(
      <MemberInstallmentManager
        info={{
          chitCategory: 'FIXED',
          customerName: 'Raghavendra Kulkarni',
          customerCode: 'CUS-0001',
          customerMobile: '9876501234',
          memberNumber: 'FXM-0001',
          groupName: 'Series A Batch 01',
          groupCode: 'FX-A-01',
          chitValuePaise: 10_000_000,
          registrationDate: '2026-07-01',
          totalPayablePaise: 10_000_000,
          totalPaidPaise: 400_000,
          remainingPaise: 9_600_000,
          withdrawalMonth: 7,
        }}
        dues={[
          {
            id: 1,
            month_number: 1,
            due_date: '2026-07-01',
            installment_type: 'BEFORE',
            installment_paise: 400_000,
            amount_paid_paise: 400_000,
            balance_paise: 0,
            status: 'PAID',
            is_withdrawal_month: 0,
            latest_payment_id: 10,
            paid_date: '2026-07-02',
            receipt_id: 5,
            receipt_number: 'RCP-2026-00005',
          },
          {
            id: 2,
            month_number: 2,
            due_date: '2027-02-01',
            installment_type: 'BEFORE',
            installment_paise: 400_000,
            amount_paid_paise: 0,
            balance_paise: 400_000,
            status: 'PENDING',
            is_withdrawal_month: 0,
          },
          {
            id: 3,
            month_number: 3,
            due_date: '2027-03-01',
            installment_type: 'BEFORE',
            installment_paise: 400_000,
            amount_paid_paise: 150_000,
            balance_paise: 250_000,
            status: 'PARTIALLY_PAID',
            is_withdrawal_month: 0,
            paid_date: '2027-03-01',
          },
        ]}
        onReload={() => {}}
      />,
    );

    expect(html).toContain('Mark as Paid');
    expect(html).toContain('Prepare WhatsApp Message');
    expect(html).toContain('Download Receipt');
    expect(html).toContain('RCP-2026-00005');
    expect(html).toContain('https://wa.me/919876501234?text=');
    expect(html).toContain('FXM-0001');
    expect(html).toContain('Unpaid');
    expect(html).toContain('Partially Paid');
    expect(html).toContain('02/07/2026');
  });
});

it('filters installments by outstanding balance and skips missing dues', () => {
  expect(paymentStatus({ balance_paise: 0 })).toBe('PAID');
  expect(paymentStatus({ balance_paise: 1 })).toBe('UNPAID');
  expect(paymentStatus({ balance_paise: 450000 })).toBe('UNPAID');
  expect(paymentStatus()).toBeNull();
});

it('opens the current collection month across year boundaries and stays within the group term', () => {
  expect(defaultCollectionMonth('2026-11-01', '2027-01-15')).toBe(3);
  expect(defaultCollectionMonth('2026-11-01', '2026-09-01')).toBe(1);
  expect(defaultCollectionMonth('2026-11-01', '2029-01-01')).toBe(20);
});

it('displays only primary customer name in group header and individual indirect/direct names on expanded rows cleanly', async () => {
  const { resolveFixedMembershipDisplay } = await import('../shared/indirectCustomers');
  const { groupedCollections } = await import('../src/components/FixedCollections');

  const rows = [
    { id: 101, customer_id: 10, customer_name: 'PRIMARY HOLDER/INDIRECT ONE', direct_customer_name: 'PRIMARY HOLDER', slot_holder_name: 'PRIMARY HOLDER/INDIRECT ONE', membership_code: 'FXM-A-0165' },
    { id: 102, customer_id: 10, customer_name: 'PRIMARY HOLDER/INDIRECT ONE', direct_customer_name: 'PRIMARY HOLDER', slot_holder_name: 'PRIMARY HOLDER/INDIRECT ONE', membership_code: 'FXM-A-0164' },
    { id: 103, customer_id: 10, customer_name: 'PRIMARY HOLDER/INDIRECT TWO', direct_customer_name: 'PRIMARY HOLDER', slot_holder_name: 'PRIMARY HOLDER/INDIRECT TWO', membership_code: 'FXM-A-0163' },
    { id: 104, customer_id: 10, customer_name: 'PRIMARY HOLDER', direct_customer_name: 'PRIMARY HOLDER', slot_holder_name: null, membership_code: 'FXM-A-0162' },
    { id: 105, customer_id: 10, customer_name: 'PRIMARY HOLDER/INDIRECT TWO', direct_customer_name: 'PRIMARY HOLDER', slot_holder_name: 'PRIMARY HOLDER/INDIRECT TWO', membership_code: 'FXM-A-0161', is_shared: true, secondary_customer_name: 'CO HOLDER/SUB', secondary_direct_customer_name: 'CO HOLDER', secondary_slot_holder_name: 'CO HOLDER/SUB' },
  ];
  const dues = rows.map((r) => ({ fixed_customer_id: r.id, month_number: 1, balance_paise: 446_500, amount_paid_paise: 0 }));

  const grouped = groupedCollections(rows, dues, 1);
  expect(grouped).toHaveLength(1);
  expect(grouped[0].entries).toHaveLength(5);

  // Main customer header NEVER combines primary + indirect names
  const headerDisplay = resolveFixedMembershipDisplay(grouped[0].entries[0].member);
  expect(headerDisplay.primaryCustomerName).toBe('PRIMARY HOLDER');

  // Expanded child rows show individual indirect / direct / shared names
  const childNames = grouped[0].entries.map((e) => resolveFixedMembershipDisplay(e.member).memberDisplayName);
  expect(childNames).toEqual([
    'INDIRECT ONE',
    'INDIRECT ONE',
    'INDIRECT TWO',
    'PRIMARY HOLDER',
    'INDIRECT TWO & SUB',
  ]);
});

describe('End-to-End Fixed Chit & Bid Chit Group -> Member -> Payment -> Receipt -> Customer Profile integration', () => {
  it('supports Fixed & Bid Chit workflows end to end with duplicate prevention and central Customer sync', async () => {
    // 1. Create Fixed Chit Group (Series A)
    const fgRes = await req('/api/fixed-chit/groups', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        groupName: 'Fixed A Payment Flow Group',
        seriesCode: 'A',
        startDate: '2026-10-01',
        enforceUniqueWithdrawalMonth: true,
      }),
    });
    expect(fgRes.status).toBe(201);
    const fixedGroupId = fgRes.body.group.id as number;

    // 2. Register and enroll a customer in Fixed Chit
    const custFx = await registerTestCustomerWithKyc(baseUrl, superCookie, {
      fullName: 'Lakshmi Narayanan',
      mobile: '9880011223',
      address: '42 MG Road',
      city: 'Chennai',
      district: 'Chennai',
      state: 'Tamil Nadu',
      pinCode: '600001',
      registrationDate: '2026-10-01',
    });
    expect(custFx.status).toBe(201);

    const enrollFixed = await req('/api/fixed-chit/memberships', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        customerId: custFx.body.customer.id,
        groupId: fixedGroupId,
        withdrawalMonth: 7,
        registrationDate: '2026-10-01',
      }),
    });
    expect(enrollFixed.status).toBe(201);
    const customerId = enrollFixed.body.customer.id as number;
    const fixedMembershipId = enrollFixed.body.membership.id as number;

    // 3. Check Level 1 Fixed Groups counts & Level 2 Membership enriched status
    const fgList = await req('/api/fixed-chit/groups', { cookie: superCookie });
    expect(fgList.status).toBe(200);
    const createdFixedGroup = fgList.body.groups.find((g: { id: number }) => g.id === fixedGroupId);
    expect(createdFixedGroup.active_members).toBe(1);
    expect(createdFixedGroup.completed_members).toBe(0);

    const fmList = await req('/api/fixed-chit/memberships', { cookie: superCookie });
    expect(fmList.status).toBe(200);
    const fmRow = fmList.body.memberships.find((m: { id: number }) => m.id === fixedMembershipId);
    expect(fmRow.customer_mobile).toBe('9880011223');
    // Month 1 (2026-10-01) and Month 2 (2026-11-01) are before businessNow (2026-12-14)
    expect(fmRow.payment_status).toBe('UNPAID');
    expect(fmRow.overdue_installments).toBeGreaterThanOrEqual(2);

    // 4. Fetch Level 3 Fixed member schedule & record payment for Month 1
    const fxDetailBefore = await req(`/api/fixed-chit/memberships/${fixedMembershipId}`, { cookie: superCookie });
    expect(fxDetailBefore.status).toBe(200);
    const fxDue1 = fxDetailBefore.body.dues.find((d: { month_number: number }) => d.month_number === 1);

    const collections = async () => (await req(`/api/fixed-chit/groups/${fixedGroupId}/dues`, { cookie: superCookie })).body.dues;
    const before = await collections();
    expect(before).toHaveLength(20);
    expect(before[0]).toMatchObject({ id: fxDue1.id, fixed_customer_id: fixedMembershipId, receipt_id: null });
    const payFx = await req('/api/payments', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        chitCategory: 'FIXED',
        dueId: fxDue1.id,
        settleFixedBalance: true,
        amountPaise: fxDue1.installment_paise,
        paymentMethod: 'UPI',
        paymentStatus: 'COMPLETED',
        paymentDate: '2026-12-14',
        transactionRef: 'UTR-FX-M1',
        idempotencyKey: `FX-TEST-${fxDue1.id}`,
      }),
    });
    expect(payFx.status).toBe(201);
    const fxReceiptId = payFx.body.receipt.id as number;
    const fxReceiptNo = payFx.body.receipt.receipt_number as string;
    const after = await collections();
    expect(after[0]).toMatchObject({ balance_paise: 0, receipt_number: fxReceiptNo, receipt_id: fxReceiptId, receipt_amount: fxDue1.installment_paise });
    expect(after[1]).toEqual(before[1]);

    // 5. Reject duplicate payment against already-paid Fixed due
    const dupFxPay = await req('/api/payments', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        chitCategory: 'FIXED',
        dueId: fxDue1.id,
        amountPaise: fxDue1.installment_paise,
        paymentMethod: 'CASH',
        paymentStatus: 'COMPLETED',
        paymentDate: '2026-12-14',
        idempotencyKey: `FX-DUP-${fxDue1.id}`,
      }),
    });
    expect(dupFxPay.status).toBe(400);

    // 6. Verify Level 3 schedule now has receipt_id & receipt_number
    const fxDetailAfter = await req(`/api/fixed-chit/memberships/${fixedMembershipId}`, { cookie: superCookie });
    const fxDue1After = fxDetailAfter.body.dues.find((d: { month_number: number }) => d.month_number === 1);
    expect(fxDue1After.status).toBe('PAID');
    expect(fxDue1After.receipt_id).toBe(fxReceiptId);
    expect(fxDue1After.receipt_number).toBe(fxReceiptNo);

    // 6b. Record partial payment on Month 2 Fixed due & verify remaining pending balance
    const fxDue2 = fxDetailAfter.body.dues.find((d: { month_number: number }) => d.month_number === 2);
    const partialFxPaise = 200_000; // ₹2,000 partial
    const payFxPart = await req('/api/payments', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        chitCategory: 'FIXED',
        dueId: fxDue2.id,
        settleFixedBalance: false,
        amountPaise: partialFxPaise,
        paymentMethod: 'CASH',
        paymentStatus: 'COMPLETED',
        paymentDate: '2026-12-14',
        idempotencyKey: `FX-PART-${fxDue2.id}`,
      }),
    });
    expect(payFxPart.status).toBe(201);
    const collectionsAfterPart = await collections();
    expect(collectionsAfterPart[1]).toMatchObject({
      id: fxDue2.id,
      amount_paid_paise: partialFxPaise,
      balance_paise: fxDue2.installment_paise - partialFxPaise,
    });
    expect(paymentStatus(collectionsAfterPart[1])).toBe('PARTIALLY_PAID');

    // 7. Verify Receipt endpoint & PDF generation contain memberNumber and Paid status
    const receiptRes = await req(`/api/payments/receipts/${fxReceiptId}`, { cookie: superCookie });
    expect(receiptRes.status).toBe(200);
    expect(receiptRes.body.receipt.membership_code).toBe(enrollFixed.body.membership.membership_code);
    const pdfDoc = createReceiptDocument({
      history: receiptRes.body.history || [],
      receiptNumber: receiptRes.body.receipt.receipt_number,
      status: receiptRes.body.receipt.payment_status,
      companyName: receiptRes.body.company.company_name,
      companyAddress: receiptRes.body.company.address,
      companyPhone: receiptRes.body.company.phone,
      companyEmail: receiptRes.body.company.email,
      customerName: receiptRes.body.receipt.customer_name,
      customerCode: receiptRes.body.receipt.customer_code,
      customerMobile: receiptRes.body.receipt.customer_mobile,
      memberNumber: receiptRes.body.receipt.membership_code,
      groupName: receiptRes.body.receipt.group_name,
      chitCategory: 'FIXED',
      monthNumber: receiptRes.body.receipt.month_number,
      issuedDate: receiptRes.body.receipt.issued_date,
      amountPaise: receiptRes.body.receipt.amount_paise,
      remainingMonths: receiptRes.body.receipt.remaining_months,
      paymentMethod: receiptRes.body.receipt.payment_method,
      transactionRef: receiptRes.body.receipt.transaction_ref,
      footerNote: receiptRes.body.company.receipt_footer_note,
    });
    const pdfBytes = pdfDoc.output();
    expect(pdfBytes).toContain(enrollFixed.body.membership.membership_code);
    expect(pdfBytes).toContain('Status: Paid');

    // 8. Create Bid Chit group, enroll same customer, finalize Month 1, and collect payment
    const schemesRes = await req('/api/bid-chit/schemes', { cookie: superCookie });
    const scheme3L = schemesRes.body.schemes.find((s: { scheme_code: string }) => s.scheme_code === 'BID_3L');
    const bgRes = await req('/api/bid-chit/groups', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        groupName: 'Bid 3L Payment Flow Group',
        schemeId: scheme3L.id,
        memberCount: 20,
        roundingPolicy: 'FLOOR',
        startDate: '2026-10-01',
      }),
    });
    expect(bgRes.status).toBe(201);
    const bidGroupId = bgRes.body.group.id as number;

    const enrollBid = await req(`/api/bid-chit/groups/${bidGroupId}/members`, {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        customerId,
        joinedDate: '2026-10-01',
      }),
    });
    expect(enrollBid.status).toBe(201);
    const bidMemberId = enrollBid.body.member.id as number;

    const finalizeM1 = await req('/api/bid-chit/auctions/finalize', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        bidGroupId,
        monthNumber: 1,
        auctionDate: '2026-10-05',
        winnerMemberId: bidMemberId,
        bidAmountPaise: 20_000 * 100,
      }),
    });
    expect(finalizeM1.status).toBe(200);

    // Check Level 1 & Level 2 Bid Chit endpoints
    const bgList = await req('/api/bid-chit/groups', { cookie: superCookie });
    const createdBidGroup = bgList.body.groups.find((g: { id: number }) => g.id === bidGroupId);
    expect(createdBidGroup.active_members).toBe(1);
    expect(createdBidGroup.completed_members).toBe(0);

    const bgDetail = await req(`/api/bid-chit/groups/${bidGroupId}`, { cookie: superCookie });
    expect(bgDetail.body.members[0].payment_status).toBe('UNPAID');
    // Month 1 (2026-10-01) finalized & unpaid < 2026-12-14 -> OVERDUE
    expect(bgDetail.body.months[0].display_status).toBe('UNPAID');
    expect(bgDetail.body.months[0].unpaid_members_count).toBe(1);
    // Month 2 (2026-11-01) unfinalized & past due < 2026-12-14 -> OVERDUE
    expect(bgDetail.body.months[1].display_status).toBe('UNPAID');
    // Month 4 (2027-01-01) future -> UPCOMING (never overdue)
    expect(bgDetail.body.months[3].display_status).toBe('UPCOMING');
    expect(bgDetail.body.monthDues.length).toBeGreaterThanOrEqual(1);

    // Check Level 3 Bid Member endpoint before payment
    const bmBefore = await req(`/api/bid-chit/members/${bidMemberId}`, { cookie: superCookie });
    expect(bmBefore.status).toBe(200);
    expect(bmBefore.body.dues).toHaveLength(1);
    const bidDue1 = bmBefore.body.dues[0];

    const payBid = await req('/api/payments', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        chitCategory: 'BID',
        dueId: bidDue1.id,
        amountPaise: bidDue1.installment_paise,
        paymentMethod: 'BANK_TRANSFER',
        paymentStatus: 'COMPLETED',
        paymentDate: '2026-12-14',
        transactionRef: 'NEFT-BID-M1',
        idempotencyKey: `BD-TEST-${bidDue1.id}`,
      }),
    });
    expect(payBid.status).toBe(201);

    // Month 1 display_status transitions to COMPLETED once member due is paid
    const bgAfterPay = await req(`/api/bid-chit/groups/${bidGroupId}`, { cookie: superCookie });
    expect(bgAfterPay.body.months[0].display_status).toBe('COMPLETED');
    expect(bgAfterPay.body.months[0].paid_members_count).toBe(1);
    expect(bgAfterPay.body.months[0].unpaid_members_count).toBe(0);

    // Reject duplicate Bid payment
    const dupBidPay = await req('/api/payments', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        chitCategory: 'BID',
        dueId: bidDue1.id,
        amountPaise: bidDue1.installment_paise,
        paymentMethod: 'CASH',
        paymentStatus: 'COMPLETED',
        paymentDate: '2026-12-14',
        idempotencyKey: `BD-DUP-${bidDue1.id}`,
      }),
    });
    expect(dupBidPay.status).toBe(400);

    const bmAfter = await req(`/api/bid-chit/members/${bidMemberId}`, { cookie: superCookie });
    expect(bmAfter.body.dues[0].status).toBe('PAID');
    expect(bmAfter.body.dues[0].receipt_number).toBe(payBid.body.receipt.receipt_number);
    expect(bmAfter.body.member.remaining_paise).toBe(0);

    // 9. Verify Central Customer Profile reflects BOTH Fixed Chit and Bid Chit payments cleanly
    const custProfile = await req(`/api/customers/${customerId}`, { cookie: superCookie });
    expect(custProfile.status).toBe(200);
    const fixedPaidTx = custProfile.body.payments.filter(
      (p: { chit_category: string; payment_status: string }) =>
        p.chit_category === 'FIXED' && p.payment_status === 'COMPLETED',
    );
    const bidPaidTx = custProfile.body.payments.filter(
      (p: { chit_category: string; payment_status: string }) =>
        p.chit_category === 'BID' && p.payment_status === 'COMPLETED',
    );
    expect(fixedPaidTx).toHaveLength(2);
    expect(bidPaidTx).toHaveLength(1);
  });

  it('accurately marks past-due Bid Chit Month 1 (14 Dec 2026) as OVERDUE when today is 16 Dec 2026 while keeping future months non-overdue', async () => {
    const schemesRes = await req('/api/bid-chit/schemes', { cookie: superCookie });
    const scheme1L = schemesRes.body.schemes.find((s: { scheme_code: string }) => s.scheme_code === 'BID_1L');
    const bgRes = await req('/api/bid-chit/groups', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        groupName: 'Status Audit Group',
        schemeId: scheme1L.id,
        memberCount: 20,
        roundingPolicy: 'FLOOR',
        startDate: '2026-12-14',
      }),
    });
    expect(bgRes.status).toBe(201);
    const gid = bgRes.body.group.id as number;

    // On 2026-12-14 (due date == today): Month 1 is AUCTION_PENDING, Month 2 is COMPANY_RESERVED, Month 3 is UPCOMING
    const onDueDate = await req(`/api/bid-chit/groups/${gid}`, { cookie: superCookie });
    expect(onDueDate.body.months[0].display_status).toBe('AUCTION_PENDING');
    expect(onDueDate.body.months[1].display_status).toBe('COMPANY_RESERVED');
    expect(onDueDate.body.months[2].display_status).toBe('UPCOMING');

    // On 2026-12-16 (past due 2026-12-14): Month 1 becomes OVERDUE while future months stay reserved/upcoming
    vi.spyOn(clock, 'businessNow').mockReturnValue({ date: '2026-12-16', time: '10:00' });
    const afterDueDate = await req(`/api/bid-chit/groups/${gid}`, { cookie: superCookie });
    expect(afterDueDate.body.months[0].display_status).toBe('UNPAID');
    expect(afterDueDate.body.months[1].display_status).toBe('COMPANY_RESERVED');
    expect(afterDueDate.body.months[2].display_status).toBe('UPCOMING');
  });

  it('supports Bid Chit winner selection, winner update before payout, reserved month guard, partial payments, receipts with group ID, and central payment sync', async () => {
    const schemesRes = await req('/api/bid-chit/schemes', { cookie: superCookie });
    const scheme3L = schemesRes.body.schemes.find((s: { scheme_code: string }) => s.scheme_code === 'BID_3L');
    const bgRes = await req('/api/bid-chit/groups', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        groupName: 'Bid Winner & Payment Test Group',
        schemeId: scheme3L.id,
        memberCount: 20,
        roundingPolicy: 'FLOOR',
        startDate: '2026-12-14',
      }),
    });
    expect(bgRes.status).toBe(201);
    const groupId = bgRes.body.group.id as number;
    const groupCode = bgRes.body.group.group_code as string;

    // Register and enroll two members in this group
    const cust1Res = await registerTestCustomerWithKyc(baseUrl, superCookie, {
      fullName: 'Winner Candidate One',
      mobile: '9876511101',
      address: '10 First Street',
      city: 'Chennai',
      district: 'Chennai',
      state: 'Tamil Nadu',
      pinCode: '600002',
      registrationDate: '2026-12-14',
    });
    expect(cust1Res.status).toBe(201);

    const mem1Res = await req(`/api/bid-chit/groups/${groupId}/members`, {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        customerId: cust1Res.body.customer.id,
        joinedDate: '2026-12-14',
      }),
    });
    expect(mem1Res.status).toBe(201);
    const mem1Id = mem1Res.body.member.id as number;

    const cust2Res = await registerTestCustomerWithKyc(baseUrl, superCookie, {
      fullName: 'Winner Candidate Two',
      mobile: '9876511102',
      address: '20 Second Street',
      city: 'Chennai',
      district: 'Chennai',
      state: 'Tamil Nadu',
      pinCode: '600003',
      registrationDate: '2026-12-14',
    });
    expect(cust2Res.status).toBe(201);

    const mem2Res = await req(`/api/bid-chit/groups/${groupId}/members`, {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        customerId: cust2Res.body.customer.id,
        joinedDate: '2026-12-14',
      }),
    });
    expect(mem2Res.status).toBe(201);
    const mem2Id = mem2Res.body.member.id as number;

    const gBefore = await req(`/api/bid-chit/groups/${groupId}`, { cookie: superCookie });
    const month1Id = gBefore.body.months[0].id as number;
    const month2Id = gBefore.body.months[1].id as number; // Company Reserved month

    // Company Reserved month rejects customer winner assignment
    const reservedAttempt = await req(`/api/bid-chit/months/${month2Id}/winner`, {
      method: 'PATCH',
      cookie: superCookie,
      body: JSON.stringify({ winnerMemberId: mem1Id }),
    });
    expect(reservedAttempt.status).toBe(400);

    // Select Member 1 as winner for Month 1
    const selWinner1 = await req(`/api/bid-chit/months/${month1Id}/winner`, {
      method: 'PATCH',
      cookie: superCookie,
      body: JSON.stringify({ winnerMemberId: mem1Id }),
    });
    expect(selWinner1.status).toBe(200);
    expect(selWinner1.body.winner.winner_customer_name).toBe('WINNER CANDIDATE ONE');

    // Change Winner to Member 2 before payout and confirm Member 1's has_won resets cleanly
    const selWinner2 = await req(`/api/bid-chit/months/${month1Id}/winner`, {
      method: 'PATCH',
      cookie: superCookie,
      body: JSON.stringify({ winnerMemberId: mem2Id }),
    });
    expect(selWinner2.status).toBe(200);
    expect(selWinner2.body.winner.winner_customer_name).toBe('WINNER CANDIDATE TWO');

    const gMid = await req(`/api/bid-chit/groups/${groupId}`, { cookie: superCookie });
    expect(gMid.body.months[0].winner_customer_name).toBe('WINNER CANDIDATE TWO');
    expect(gMid.body.months[0].winner_customer_mobile).toBe('9876511102');
    const refreshedMem1 = gMid.body.members.find((m: { id: number }) => m.id === mem1Id);
    const refreshedMem2 = gMid.body.members.find((m: { id: number }) => m.id === mem2Id);
    expect(refreshedMem1.has_won).toBe(0);
    expect(refreshedMem2.has_won).toBe(1);

    // Finalize Month 1 using the pre-selected winner (no self-conflict)
    const finM1 = await req('/api/bid-chit/auctions/finalize', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        bidGroupId: groupId,
        monthNumber: 1,
        auctionDate: '2026-12-14',
        winnerMemberId: mem2Id,
        bidAmountPaise: 25_000 * 100,
      }),
    });
    expect(finM1.status).toBe(200);

    // Duplicate winner selection on Month 3 must fail when allow_duplicate_winners is false
    const month3Id = gMid.body.months[2].id as number;
    const dupWinAttempt = await req(`/api/bid-chit/months/${month3Id}/winner`, {
      method: 'PATCH',
      cookie: superCookie,
      body: JSON.stringify({ winnerMemberId: mem2Id }),
    });
    expect(dupWinAttempt.status).toBe(409);

    // Open Member 1 dues and test partial payment -> remains PARTIALLY_PAID with balance > 0 -> receipt includes groupCode
    const mem1DuesBefore = await req(`/api/bid-chit/members/${mem1Id}`, { cookie: superCookie });
    const due1 = mem1DuesBefore.body.dues[0];
    const bidBill = await req('/api/payments/bills/BID/' + due1.id, { cookie: superCookie });
    expect(bidBill.status).toBe(200);
    expect(bidBill.body.receipt).toMatchObject({ payment_status: 'UNPAID', amount_paise: due1.installment_paise });
    const partialAmount = 500_000; // ₹5,000 partial payment

    const partialPay = await req('/api/payments', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        chitCategory: 'BID',
        dueId: due1.id,
        amountPaise: partialAmount,
        paymentMethod: 'CASH',
        paymentStatus: 'COMPLETED',
        paymentDate: '2026-12-14',
        idempotencyKey: `BD-PART-${due1.id}`,
      }),
    });
    expect(partialPay.status).toBe(201);

    const mem1AfterPartial = await req(`/api/bid-chit/members/${mem1Id}`, { cookie: superCookie });
    expect(mem1AfterPartial.body.dues[0].status).toBe('PARTIALLY_PAID');
    expect(mem1AfterPartial.body.dues[0].balance_paise).toBe(due1.installment_paise - partialAmount);

    // Multiple different members can collect payouts in the same open Month 1, and withdrawal month can be edited anytime (except Month 2 & ending Month 10)
    const editResBad = await req(`/api/bid-chit/members/${mem1Id}/withdrawal-month`, {
      method: 'PATCH',
      cookie: superCookie,
      body: JSON.stringify({ withdrawalMonth: 2 }),
    });
    expect(editResBad.status).toBe(400);

    const editResEnd = await req(`/api/bid-chit/members/${mem1Id}/withdrawal-month`, {
      method: 'PATCH',
      cookie: superCookie,
      body: JSON.stringify({ withdrawalMonth: 20 }),
    });
    expect(editResEnd.status).toBe(400);

    const editResOk = await req(`/api/bid-chit/members/${mem1Id}/withdrawal-month`, {
      method: 'PATCH',
      cookie: superCookie,
      body: JSON.stringify({ withdrawalMonth: 1 }),
    });
    expect(editResOk.status).toBe(200);
    expect(editResOk.body.member.won_month).toBe(1);

    const m1Payout1 = await req(`/api/bid-chit/auctions/${month1Id}/payout`, {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        bidMemberId: mem2Id,
        payoutDate: '2026-12-14',
        paymentMethod: 'BANK_TRANSFER',
      }),
    });
    expect(m1Payout1.status).toBe(201);

    const m1Payout2 = await req(`/api/bid-chit/auctions/${month1Id}/payout`, {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        bidMemberId: mem1Id,
        payoutDate: '2026-12-14',
        paymentMethod: 'UPI',
      }),
    });
    expect(m1Payout2.status).toBe(201);

    const gAfterMultiPayout = await req(`/api/bid-chit/groups/${groupId}`, { cookie: superCookie });
    expect(gAfterMultiPayout.body.months[0].payouts).toHaveLength(2);

    // Receipt includes Bid Chit group_code & renders into PDF
    const rcpRes = await req(`/api/payments/receipts/${partialPay.body.receipt.id}`, { cookie: superCookie });
    expect(rcpRes.status).toBe(200);
    expect(rcpRes.body.receipt.group_code).toBe(groupCode);

    const rcpDoc = createReceiptDocument({
      history: rcpRes.body.history || [],
      status: rcpRes.body.receipt.payment_status,
      receiptNumber: rcpRes.body.receipt.receipt_number,
      companyName: rcpRes.body.company.company_name,
      companyAddress: rcpRes.body.company.address,
      companyPhone: rcpRes.body.company.phone,
      companyEmail: rcpRes.body.company.email,
      customerName: rcpRes.body.receipt.customer_name,
      customerCode: rcpRes.body.receipt.customer_code,
      customerMobile: rcpRes.body.receipt.customer_mobile,
      memberNumber: rcpRes.body.receipt.membership_code,
      groupName: rcpRes.body.receipt.group_name,
      groupCode: rcpRes.body.receipt.group_code,
      chitCategory: 'BID',
      monthNumber: rcpRes.body.receipt.month_number,
      issuedDate: rcpRes.body.receipt.issued_date,
      amountPaise: rcpRes.body.receipt.amount_paise,
      remainingMonths: rcpRes.body.receipt.remaining_months,
      paymentMethod: rcpRes.body.receipt.payment_method,
      transactionRef: rcpRes.body.receipt.transaction_ref,
      footerNote: rcpRes.body.company.receipt_footer_note,
    });
    expect(rcpDoc.output()).toContain(groupCode);

    // Member 2 remains unpaid for Month 1 while central payments reflect Member 1's partial payment
    const mem2Dues = await req(`/api/bid-chit/members/${mem2Id}`, { cookie: superCookie });
    expect(mem2Dues.body.dues[0].amount_paid_paise).toBe(0);

    const centralPayments = await req('/api/payments', { cookie: superCookie });
    expect(
      centralPayments.body.payments.some(
        (p: { payment_code: string }) => p.payment_code === rcpRes.body.receipt.payment_code,
      ),
    ).toBe(true);
  });
});
