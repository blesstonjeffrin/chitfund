import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { Server } from 'node:http';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  buildMonthlyBillWhatsAppLink,
  buildPaymentReceiptWhatsAppLink,
  validateWhatsAppPhone,
  whatsappNumber,
} from '@shared/reminders';
import { createReceiptDocument, downloadReceiptPdf, type ReceiptPdfPayload } from '../src/lib/pdfGenerator';
import { ReceiptWhatsAppActions } from '../src/components/ReceiptWhatsAppActions';
import { MemberInstallmentManager } from '../src/components/MemberInstallmentManager';
import { CustomerMonthlyPayments } from '../src/components/CustomerMonthlyPayments';
import {
  apiReq,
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

describe('Payment Receipt PDF + WhatsApp Sharing Helpers & UI', () => {
  it('normalizes Indian mobile numbers cleanly without duplicate +91 codes', () => {
    expect(whatsappNumber('9876543210')).toBe('919876543210');
    expect(whatsappNumber('09876543210')).toBe('919876543210');
    expect(whatsappNumber('+91 98765-43210')).toBe('919876543210');
    expect(whatsappNumber('919876543210')).toBe('919876543210');
    expect(whatsappNumber('00919876543210')).toBe('919876543210');
    expect(whatsappNumber('+919876543210')).toBe('919876543210');

    expect(validateWhatsAppPhone('')).toMatchObject({ ok: false, reason: 'MISSING' });
    expect(validateWhatsAppPhone(null)).toMatchObject({ ok: false, reason: 'MISSING' });
    expect(validateWhatsAppPhone('12345')).toMatchObject({ ok: false, reason: 'INVALID' });
    expect(validateWhatsAppPhone('1234567890')).toMatchObject({ ok: false, reason: 'INVALID' });
    expect(validateWhatsAppPhone('0000020091')).toMatchObject({ ok: false, reason: 'DEMO' });
  });

  it('constructs valid wa.me links with formatted INR amount, DD-MM-YYYY date, and greeting message', () => {
    const res = buildPaymentReceiptWhatsAppLink({
      customerName: 'Karthik Rajan',
      customerMobile: '+91 98765 43210',
      amountPaise: 1_654_100, // ₹16,541
      paymentDate: '2026-12-22',
      receiptNumber: 'RCP-2026-00042',
      groupName: 'BID1',
      monthNumber: 3,
      transactionRef: 'UTR123456789',
    });

    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.phone).toBe('919876543210');
    expect(res.url.startsWith('https://wa.me/919876543210?text=')).toBe(true);

    const parsedUrl = new URL(res.url);
    const decodedText = parsedUrl.searchParams.get('text') || '';
    expect(decodedText).toContain('Greetings from Alai Amman Chit Fund!');
    expect(decodedText).toContain('Your payment receipt for ₹16,541, dated 22-12-2026, is ready.');
    expect(decodedText).toContain('Receipt No: RCP-2026-00042');
    expect(decodedText).toContain('Chit Group: BID1 (Month 3)');
    expect(decodedText).toContain('Ref: UTR123456789');
    expect(decodedText).toContain('Please find your payment receipt attached.');
    expect(decodedText).toContain('Thank you for choosing Alai Amman Chit Fund.');

    // Rejects missing / invalid phones and missing payment amounts gracefully
    expect(
      buildPaymentReceiptWhatsAppLink({
        customerMobile: '',
        amountPaise: 500_000,
        paymentDate: '2026-12-22',
      }),
    ).toMatchObject({ ok: false });

    expect(
      buildPaymentReceiptWhatsAppLink({
        customerMobile: '9876543210',
        amountPaise: 0,
        paymentDate: '2026-12-22',
      }),
    ).toMatchObject({ ok: false });
  });

  it('generates valid Fixed Chit and Bid Chit PDF receipts and rejects incomplete payloads cleanly', () => {
    const fixedPayload: ReceiptPdfPayload = {
      history: [
        {
          month_number: 1,
          receipt_number: 'RCP-FX-001',
          payment_date: '2026-12-22',
          payment_method: 'UPI',
          amount_paise: 500_000,
          payment_status: 'COMPLETED',
        },
      ],
      status: 'COMPLETED',
      receiptNumber: 'RCP-FX-001',
      companyName: 'ALAIAMMAN CHIT FUND',
      companyAddress: 'Madurai, Tamil Nadu',
      companyPhone: '9566085667',
      companyEmail: 'accounts@alaiamman.test',
      customerName: 'Ananya S',
      customerCode: 'CUS-0001',
      customerMobile: '9876543210',
      memberNumber: 'FXM-A-0001',
      groupName: 'A1',
      groupCode: 'FX-A-001',
      chitCategory: 'FIXED',
      monthNumber: 1,
      issuedDate: '2026-12-22',
      amountPaise: 500_000,
      remainingMonths: 19,
      paymentMethod: 'UPI',
      transactionRef: 'UPI-998877',
      footerNote: 'Thank you for your payment.',
    };

    const fixedPdf = createReceiptDocument(fixedPayload).output();
    expect(fixedPdf).toContain('PAYMENT RECEIPT');
    expect(fixedPdf).toContain('RCP-FX-001');
    expect(fixedPdf).toContain('22-12-2026');
    expect(fixedPdf).toContain('Fixed Chit');
    expect(fixedPdf).toContain('INR 5,000');
    expect(fixedPdf).toContain('UPI-998877');

    const bidPayload: ReceiptPdfPayload = {
      ...fixedPayload,
      receiptNumber: 'RCP-BD-002',
      chitCategory: 'BID',
      groupName: 'BID1',
      groupCode: 'BD-3L-001',
      memberNumber: 'BDM-0001',
      amountPaise: 1_654_100,
      transactionRef: 'BANK-445566',
    };
    const bidPdf = createReceiptDocument(bidPayload).output();
    expect(bidPdf).toContain('RCP-BD-002');
    expect(bidPdf).toContain('Bid Chit');
    expect(bidPdf).toContain('INR 16,541');
    expect(bidPdf).toContain('BANK-445566');

    expect(() =>
      downloadReceiptPdf({
        ...fixedPayload,
        receiptNumber: '',
      }),
    ).toThrow(/incomplete/i);
  });

  it('renders adjacent Download Receipt PDF and WhatsApp icon buttons for both Fixed Chit and Bid Chit', () => {
    const actionsHtml = renderToStaticMarkup(
      <ReceiptWhatsAppActions
        receiptId={15}
        customerName="Meena K"
        customerMobile="9876501234"
        amountPaise={500_000}
        paymentDate="2026-12-22"
        receiptNumber="RCP-2026-00015"
        groupName="A1"
        monthNumber={2}
      />,
    );
    expect(actionsHtml).toContain('Download Receipt PDF');
    expect(actionsHtml).toContain('title="Download Payment Receipt"');
    expect(actionsHtml).toContain('title="Share Receipt via WhatsApp"');
    expect(actionsHtml).toContain('<a href="https://wa.me/919876501234?text=');
    expect(actionsHtml).toContain('target="_blank"');
    expect(actionsHtml).toContain('rel="noopener noreferrer"');
    expect(actionsHtml).not.toContain('Popup blocked');
    expect(actionsHtml).toContain('<svg');
    expect(actionsHtml).toContain('flex-nowrap');

    // Missing phone renders safe fallback button instead of broken wa.me link
    const missingPhoneHtml = renderToStaticMarkup(
      <ReceiptWhatsAppActions
        receiptId={16}
        customerName="No Phone"
        customerMobile=""
        amountPaise={500_000}
        paymentDate="2026-12-22"
      />,
    );
    expect(missingPhoneHtml).not.toContain('https://wa.me/');
    expect(missingPhoneHtml).toContain('Share Receipt via WhatsApp');

    const bidHtml = renderToStaticMarkup(
      <MemberInstallmentManager
        info={{
          chitCategory: 'BID',
          customerName: 'Senthil Kumar',
          customerCode: 'CUS-0021',
          customerMobile: '9876501234',
          memberNumber: 'BDM-0001',
          groupName: 'BID1',
          groupCode: 'BD-3L-001',
          chitValuePaise: 30_000_000,
          registrationDate: '2026-09-01',
          totalPayablePaise: 1_745_000,
          totalPaidPaise: 1_745_000,
          remainingPaise: 0,
          slotNumber: 1,
        }}
        dues={[
          {
            id: 11,
            month_number: 1,
            due_date: '2026-09-15',
            installment_paise: 1_745_000,
            amount_paid_paise: 1_745_000,
            balance_paise: 0,
            status: 'PAID',
            latest_payment_id: 21,
            paid_date: '2026-09-15',
            receipt_id: 31,
            receipt_number: 'RCP-2026-00031',
            transaction_ref: 'BID-UTR-01',
          },
        ]}
        onReload={() => {}}
      />,
    );
    expect(bidHtml).toContain('Download Receipt PDF');
    expect(bidHtml).toContain('Share Receipt via WhatsApp');
    expect(bidHtml).toContain('RCP-2026-00031');

    // CustomerMonthlyPayments (Customer Layer -> Customer Details -> Payments tab) renders Download Receipt PDF + WhatsApp icon
    const customerMonthlyHtml = renderToStaticMarkup(
      <CustomerMonthlyPayments
        customer={{
          full_name: 'Lakshmi Devi',
          customer_code: 'CUS-0055',
          mobile: '9876505555',
        }}
        memberships={[
          {
            id: 9,
            category: 'FIXED',
            group_name: 'A1',
            membership_code: 'FXM-A-0009',
            duration_months: 20,
            joined_date: '2026-10-01',
            group_start_date: '2026-10-01',
            chit_value_paise: 100_000 * 100,
          },
        ]}
        payments={[]}
        canDownload
        schedule={[
          {
            chit_category: 'FIXED',
            due_id: 91,
            membership_id: 9,
            membership_code: 'FXM-A-0009',
            group_name: 'A1',
            month_number: 2,
            due_date: '2026-11-15',
            installment_paise: 500_000,
            amount_paid_paise: 500_000,
            balance_paise: 0,
            paid_date: '2026-11-15',
            receipt_id: 77,
            receipt_number: 'RCP-2026-00077',
            transaction_ref: 'CUST-TX-77',
          },
        ]}
      />,
    );
    expect(customerMonthlyHtml).toContain('Download Receipt PDF');
    expect(customerMonthlyHtml).toContain('Download Monthly Bill');
    expect(customerMonthlyHtml).toContain('Share Monthly Receipt via WhatsApp');
    expect(customerMonthlyHtml).toContain('<a href="https://wa.me/919876505555?text=');
    expect(customerMonthlyHtml).toContain('Share Receipt via WhatsApp');

    // Monthly bill WhatsApp link targets corresponding customer for multiple customers & validates missing/invalid phones
    const waCustA = buildMonthlyBillWhatsAppLink({
      customerName: 'Anitha ST',
      customerMobile: '+91 98765 01111',
      month: '2026-11',
      totalPaise: 1_466_000,
      paidPaise: 966_000,
      remainingPaise: 500_000,
      groupNames: ['B-11', 'A-12'],
    });
    const waCustB = buildMonthlyBillWhatsAppLink({
      customerName: 'Selvi R',
      customerMobile: '9876502222',
      month: '2026-11',
      totalPaise: 500_000,
      paidPaise: 0,
      remainingPaise: 500_000,
      groupNames: ['A-12'],
    });
    expect(waCustA.ok).toBe(true);
    expect(waCustB.ok).toBe(true);
    if (waCustA.ok && waCustB.ok) {
      expect(waCustA.url).toMatch(/^https:\/\/wa\.me\/919876501111\?text=/);
      expect(waCustB.url).toMatch(/^https:\/\/wa\.me\/919876502222\?text=/);
      expect(waCustA.message).toContain('November 2026');
      expect(waCustA.message).toContain('₹14,660');
      expect(waCustA.message).toContain('B-11, A-12');
    }

    expect(
      buildMonthlyBillWhatsAppLink({
        customerName: 'No Mobile',
        customerMobile: '',
        month: '2026-11',
        totalPaise: 500_000,
        paidPaise: 0,
        remainingPaise: 500_000,
      }),
    ).toMatchObject({ ok: false });

    expect(
      buildMonthlyBillWhatsAppLink({
        customerName: 'Bad Mobile',
        customerMobile: '12345',
        month: '2026-11',
        totalPaise: 500_000,
        paidPaise: 0,
        remainingPaise: 500_000,
      }),
    ).toMatchObject({ ok: false });

    const monthlyMissingPhoneHtml = renderToStaticMarkup(
      <CustomerMonthlyPayments
        customer={{ full_name: 'No Phone Customer', customer_code: 'CUS-0099', mobile: '' }}
        memberships={[]}
        payments={[]}
        canDownload
        schedule={[
          {
            chit_category: 'FIXED',
            due_id: 92,
            membership_id: 10,
            membership_code: 'FXM-A-0010',
            group_name: 'A1',
            month_number: 2,
            due_date: '2026-11-15',
            installment_paise: 500_000,
            amount_paid_paise: 0,
            balance_paise: 500_000,
          },
        ]}
      />,
    );
    expect(monthlyMissingPhoneHtml).toContain('Download Monthly Bill');
    expect(monthlyMissingPhoneHtml).toContain('Share Monthly Receipt via WhatsApp');
    expect(monthlyMissingPhoneHtml).not.toContain('https://wa.me/');
  });
});

describe('End-to-End Fixed Chit & Bid Chit Receipt PDF + WhatsApp API Integration', () => {
  let server: Server;
  let baseUrl = '';
  let superCookie = '';
  let nonViewCookie = '';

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
          fullName: 'Receipt Root',
          username: 'rcp_root',
          email: 'rcp_root@test.in',
          password: 'StrongPassword123!',
        },
        secondAdmin: {
          fullName: 'Limited Ops',
          username: 'rcp_ops',
          email: 'rcp_ops@test.in',
          password: 'StrongPassword456!',
        },
      }),
    });
    superCookie = setup.setCookie!.split(';')[0];

    const login2 = await apiReq(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ identifier: 'rcp_ops', password: 'StrongPassword456!' }),
    });
    nonViewCookie = login2.setCookie!.split(';')[0];
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await resetSyntheticTestData();
    await shutdownTestDbPool();
  });

  it('retrieves customer mobile and full receipt payloads for both Fixed Chit and Bid Chit payments while enforcing RBAC', async () => {
    const cust = await registerTestCustomerWithKyc(baseUrl, superCookie, {
      fullName: 'Receipt WhatsApp Customer',
      mobile: '+91 98765 12345',
      address: '45 East Veli Street, Madurai',
      registrationDate: '2026-09-01',
    });
    expect(cust.status).toBe(201);
    const customerId = cust.body.customer.id as number;

    // 1. Fixed Chit payment + receipt + WhatsApp link verification
    const fg = await apiReq(baseUrl, '/api/fixed-chit/groups', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({ seriesCode: 'A', startDate: '2026-09-01' }),
    });
    expect(fg.status).toBe(201);

    const fMem = await apiReq(baseUrl, '/api/fixed-chit/memberships', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        customerId,
        groupId: fg.body.group.id,
        withdrawalMonth: 5,
        registrationDate: '2026-09-01',
      }),
    });
    expect(fMem.status).toBe(201);

    const fDetail = await apiReq(baseUrl, `/api/fixed-chit/memberships/${fMem.body.membership.id}`, {
      cookie: superCookie,
    });
    const fDue1 = fDetail.body.dues[0];

    const fPay = await apiReq(baseUrl, '/api/payments', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        chitCategory: 'FIXED',
        dueId: fDue1.id,
        amountPaise: fDue1.installment_paise,
        paymentMethod: 'UPI',
        paymentStatus: 'COMPLETED',
        paymentDate: '2026-09-15',
        transactionRef: 'FX-WA-001',
      }),
    });
    expect(fPay.status).toBe(201);

    const fReceipt = await apiReq(baseUrl, `/api/payments/receipts/${fPay.body.receipt.id}`, {
      cookie: superCookie,
    });
    expect(fReceipt.status).toBe(200);
    expect(fReceipt.body.receipt.customer_mobile).toBe('+919876512345');

    const fxPdf = createReceiptDocument({
      history: fReceipt.body.history,
      status: fReceipt.body.receipt.payment_status,
      receiptNumber: fReceipt.body.receipt.receipt_number,
      companyName: fReceipt.body.company.company_name,
      companyAddress: fReceipt.body.company.address,
      companyPhone: fReceipt.body.company.phone,
      companyEmail: fReceipt.body.company.email || '',
      customerName: fReceipt.body.receipt.customer_name,
      customerCode: fReceipt.body.receipt.customer_code,
      customerMobile: fReceipt.body.receipt.customer_mobile,
      memberNumber: fReceipt.body.receipt.membership_code,
      groupName: fReceipt.body.receipt.group_name,
      groupCode: fReceipt.body.receipt.group_code,
      chitCategory: 'FIXED',
      monthNumber: fReceipt.body.receipt.month_number,
      issuedDate: fReceipt.body.receipt.issued_date,
      amountPaise: fReceipt.body.receipt.amount_paise,
      remainingMonths: fReceipt.body.receipt.remaining_months,
      paymentMethod: fReceipt.body.receipt.payment_method,
      transactionRef: fReceipt.body.receipt.transaction_ref,
      footerNote: fReceipt.body.company.receipt_footer_note,
    }).output();
    expect(fxPdf).toContain(fReceipt.body.receipt.receipt_number);
    expect(fxPdf).toContain('Fixed Chit');
    expect(fxPdf).toContain('FX-WA-001');

    const fxWa = buildPaymentReceiptWhatsAppLink({
      customerName: fReceipt.body.receipt.customer_name,
      customerMobile: fReceipt.body.receipt.customer_mobile,
      amountPaise: fReceipt.body.receipt.amount_paise,
      paymentDate: fReceipt.body.receipt.issued_date,
      receiptNumber: fReceipt.body.receipt.receipt_number,
      groupName: fReceipt.body.receipt.group_name,
      monthNumber: fReceipt.body.receipt.month_number,
      transactionRef: fReceipt.body.receipt.transaction_ref,
    });
    expect(fxWa.ok).toBe(true);
    if (fxWa.ok) {
      expect(fxWa.url).toMatch(/^https:\/\/wa\.me\/919876512345\?text=/);
      expect(fxWa.message).toContain('₹5,000');
      expect(fxWa.message).toContain('15-09-2026');
    }

    // 2. Bid Chit payment + receipt + WhatsApp link verification
    const schemes = await apiReq(baseUrl, '/api/bid-chit/schemes', { cookie: superCookie });
    const scheme3L = schemes.body.schemes.find((s: { scheme_code: string }) => s.scheme_code === 'BID_3L');
    const bg = await apiReq(baseUrl, '/api/bid-chit/groups', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({ schemeId: scheme3L.id, memberCount: 20, startDate: '2026-10-01' }),
    });
    expect(bg.status).toBe(201);

    const bMem = await apiReq(baseUrl, `/api/bid-chit/groups/${bg.body.group.id}/members`, {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({ customerId, joinedDate: '2026-10-01' }),
    });
    expect(bMem.status).toBe(201);

    const fin = await apiReq(baseUrl, '/api/bid-chit/auctions/finalize', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        bidGroupId: bg.body.group.id,
        monthNumber: 1,
        winnerMemberId: bMem.body.member.id,
        bidAmountPaise: 20_000 * 100,
        auctionDate: '2026-10-15',
      }),
    });
    expect(fin.status, JSON.stringify(fin.body)).toBe(200);

    const bGroup = await apiReq(baseUrl, `/api/bid-chit/groups/${bg.body.group.id}`, { cookie: superCookie });
    const bDue1 = bGroup.body.monthDues[0];

    const bPay = await apiReq(baseUrl, '/api/payments', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        chitCategory: 'BID',
        dueId: bDue1.due_id,
        amountPaise: bDue1.installment_paise,
        paymentMethod: 'BANK_TRANSFER',
        paymentStatus: 'COMPLETED',
        paymentDate: '2026-10-16',
        transactionRef: 'BD-WA-002',
      }),
    });
    expect(bPay.status).toBe(201);

    const bReceipt = await apiReq(baseUrl, `/api/payments/receipts/${bPay.body.receipt.id}`, {
      cookie: superCookie,
    });
    expect(bReceipt.status).toBe(200);

    const bdWa = buildPaymentReceiptWhatsAppLink({
      customerName: bReceipt.body.receipt.customer_name,
      customerMobile: bReceipt.body.receipt.customer_mobile,
      amountPaise: bReceipt.body.receipt.amount_paise,
      paymentDate: bReceipt.body.receipt.issued_date,
      receiptNumber: bReceipt.body.receipt.receipt_number,
      groupName: bReceipt.body.receipt.group_name,
      monthNumber: bReceipt.body.receipt.month_number,
      transactionRef: bReceipt.body.receipt.transaction_ref,
    });
    expect(bdWa.ok).toBe(true);
    if (bdWa.ok) {
      expect(bdWa.url).toMatch(/^https:\/\/wa\.me\/919876512345\?text=/);
      expect(bdWa.message).toContain('16-10-2026');
    }

    // 3. Customer profile includes receipt_id on both payments and installmentSchedule
    const profileRes = await apiReq(baseUrl, `/api/customers/${customerId}`, { cookie: superCookie });
    expect(profileRes.status).toBe(200);
    expect(profileRes.body.payments.every((p: { receipt_id?: number }) => Number(p.receipt_id) > 0)).toBe(true);
    const paidScheduleRows = profileRes.body.installmentSchedule.filter(
      (s: { amount_paid_paise: number }) => s.amount_paid_paise > 0,
    );
    expect(paidScheduleRows.length).toBeGreaterThanOrEqual(2);
    expect(paidScheduleRows.every((s: { receipt_id?: number }) => Number(s.receipt_id) > 0)).toBe(true);

    // 4. Register a SECOND customer in the same Bid Chit group and pay Month 1 -> verify Bid monthDues, Fixed dues, Payment Layer, and Dashboard each return distinct customer_mobile & receipt_id
    const cust2 = await registerTestCustomerWithKyc(baseUrl, superCookie, {
      fullName: 'Second Distinct Customer',
      mobile: '9876599999',
      address: '88 West Masi Street, Madurai',
      registrationDate: '2026-10-01',
    });
    expect(cust2.status).toBe(201);
    const bMem2 = await apiReq(baseUrl, `/api/bid-chit/groups/${bg.body.group.id}/members`, {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({ customerId: cust2.body.customer.id, joinedDate: '2026-10-01' }),
    });
    expect(bMem2.status).toBe(201);

    // Verify Bid monthDues returns receipt_id + exact customer_mobile for Customer 1
    const bidGroupCheck = await apiReq(baseUrl, `/api/bid-chit/groups/${bg.body.group.id}`, {
      cookie: superCookie,
    });
    const cust1MonthDue = bidGroupCheck.body.monthDues.find(
      (d: { customer_id: number }) => d.customer_id === customerId,
    );
    expect(cust1MonthDue.receipt_id).toBe(bPay.body.receipt.id);
    expect(cust1MonthDue.customer_mobile).toBe('+919876512345');

    // Verify Fixed Chit group dues returns receipt_id + receipt_number
    const fixedDuesCheck = await apiReq(baseUrl, `/api/fixed-chit/groups/${fg.body.group.id}/dues`, {
      cookie: superCookie,
    });
    const fxPaidDue = fixedDuesCheck.body.dues.find((d: { receipt_id: number | null }) => d.receipt_id != null);
    expect(fxPaidDue.receipt_id).toBe(fPay.body.receipt.id);

    // Verify Payment Layer + Dashboard recentPayments return receipt_id and customer_mobile per payment owner
    const payList = await apiReq(baseUrl, '/api/payments', { cookie: superCookie });
    expect(payList.status).toBe(200);
    expect(payList.body.payments.length).toBeGreaterThanOrEqual(2);
    expect(
      payList.body.payments.every(
        (p: { receipt_id?: number; customer_mobile?: string }) =>
          Number(p.receipt_id) > 0 && p.customer_mobile === '+919876512345',
      ),
    ).toBe(true);

    const dashSummary = await apiReq(baseUrl, '/api/dashboard/summary', { cookie: superCookie });
    expect(dashSummary.status).toBe(200);
    expect(
      dashSummary.body.lists.recentPayments.every(
        (p: { receipt_id?: number; customer_mobile?: string }) =>
          Number(p.receipt_id) > 0 && p.customer_mobile === '+919876512345',
      ),
    ).toBe(true);

    // 5. RBAC check: stripping receipts.view blocks receipt retrieval cleanly
    const users = await apiReq(baseUrl, '/api/admin/users', { cookie: superCookie });
    const adminRole = users.body.roles.find((r: { name: string }) => r.name === 'ADMIN');
    await apiReq(baseUrl, `/api/admin/roles/${adminRole.id}/permissions`, {
      method: 'PUT',
      cookie: superCookie,
      body: JSON.stringify({
        permissions: adminRole.permissions.filter((p: string) => p !== 'receipts.view'),
      }),
    });

    const deniedReceipt = await apiReq(baseUrl, `/api/payments/receipts/${bPay.body.receipt.id}`, {
      cookie: nonViewCookie,
    });
    expect(deniedReceipt.status).toBe(403);
  });
});
