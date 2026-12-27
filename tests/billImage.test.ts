import React from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  buildReferenceBillFromMonthlySchedule,
  buildReferenceBillFromReceiptPayload,
  createReferenceBillPdfDocument,
  downloadMonthlyCustomerBillImage,
  downloadMonthlyCustomerBillPdf,
  getChitMonthColor,
  isSlotCollectedOrTaken,
  renderReferenceBillToCanvas,
} from '../src/lib/billImageGenerator';
import type { BillDetails } from '../src/lib/customerBill';
import { CustomerMonthlyPayments, type ScheduledDue } from '../src/components/CustomerMonthlyPayments';

describe('Reference Bill Image Model & Color Coding', () => {
  it('marks collected/taken slots red and uncollected slots white matching the reference bill layout', () => {
    const details: BillDetails = {
      customer: { full_name: 'Anitha ST', customer_code: 'CUS-0001', mobile: '9876543210' },
      contact: { address: 'Chennai', phone: '9566085667' },
      memberships: [
        {
          id: 1,
          category: 'FIXED',
          group_name: 'B-11',
          membership_code: 'FXM-B-0001',
          duration_months: 20,
          joined_date: '2026-09-01',
          group_start_date: '2026-09-01',
          chit_value_paise: 200_000 * 100,
          withdrawal_month: 4,
          payout_status: 'PAID',
        },
        {
          id: 2,
          category: 'FIXED',
          group_name: 'B-11',
          membership_code: 'FXM-B-0002',
          duration_months: 20,
          joined_date: '2026-09-01',
          group_start_date: '2026-09-01',
          chit_value_paise: 200_000 * 100,
          withdrawal_month: 12,
          payout_status: 'PENDING',
        },
        {
          id: 3,
          category: 'FIXED',
          group_name: 'A-12',
          membership_code: 'FXM-A-0003',
          duration_months: 20,
          joined_date: '2026-09-01',
          group_start_date: '2026-09-01',
          chit_value_paise: 100_000 * 100,
          withdrawal_month: 4,
          payout_status: 'PAID',
        },
      ],
      payments: [],
    };

    const schedule: ScheduledDue[] = [
      {
        chit_category: 'FIXED',
        due_id: 101,
        membership_id: 1,
        membership_code: 'FXM-B-0001',
        group_name: 'B-11',
        month_number: 4,
        due_date: '2026-11-15',
        installment_paise: 12_000 * 100,
        amount_paid_paise: 0,
        balance_paise: 12_000 * 100,
      },
      {
        chit_category: 'FIXED',
        due_id: 102,
        membership_id: 2,
        membership_code: 'FXM-B-0002',
        group_name: 'B-11',
        month_number: 4,
        due_date: '2026-11-15',
        installment_paise: 9_660 * 100,
        amount_paid_paise: 0,
        balance_paise: 9_660 * 100,
      },
      {
        chit_category: 'FIXED',
        due_id: 103,
        membership_id: 3,
        membership_code: 'FXM-A-0003',
        group_name: 'A-12',
        month_number: 4,
        due_date: '2026-11-15',
        installment_paise: 6_000 * 100,
        amount_paid_paise: 0,
        balance_paise: 6_000 * 100,
      },
    ];

    const model = buildReferenceBillFromMonthlySchedule(details, schedule, '2026-11');
    expect(model.companyBanner).toBe('ALAIAMMAN CHIT FUND - 2026');
    expect(model.monthBanner).toBe('NOVEMBER - 2026');
    expect(model.footerLabel).toBe('CHIT AMOUNT - NOV-2026');

    const decModel = buildReferenceBillFromMonthlySchedule(details, schedule, '2026-12');
    expect(decModel.monthBanner).toBe('DECEMBER - 2026');
    const janModel = buildReferenceBillFromMonthlySchedule(details, schedule, '2027-01');
    expect(janModel.monthBanner).toBe('JANUARY - 2027');
    const febModel = buildReferenceBillFromMonthlySchedule(details, schedule, '2027-02');
    expect(febModel.monthBanner).toBe('FEBRUARY - 2027');
    expect(model.totalPaise).toBe(27_660 * 100);
    expect(model.rows).toHaveLength(3);

    // A-12 sorts before B-11 naturally
    expect(model.rows[0]).toMatchObject({
      slNo: 1,
      customerName: 'ANITHA ST',
      groupName: 'A-12',
      startMonthLabel: 'Sep-2026',
      chitLabel: '1-LAKH',
      chitMonth: 4,
      chitTakenMonth: '4',
      amountPaise: 6_000 * 100,
      isCollected: true, // Red row (taken)
    });
    expect(model.rows[1]).toMatchObject({
      groupName: 'B-11',
      chitLabel: '2-LAKH',
      amountPaise: 12_000 * 100,
      isCollected: true, // Red row (taken)
    });
    expect(model.rows[2]).toMatchObject({
      groupName: 'B-11',
      chitLabel: '2-LAKH',
      chitTakenMonth: '',
      amountPaise: 9_660 * 100,
      isCollected: false, // White row (not collected yet)
    });
  });

  it('builds single and multi-slot receipt models consistently from ReceiptPdfPayload', () => {
    expect(
      isSlotCollectedOrTaken({
        chitCategory: 'BID',
        monthNumber: 3,
        withdrawalMonth: 3,
        payoutStatus: 'PAID',
        hasWon: 1,
      }),
    ).toBe(true);

    const model = buildReferenceBillFromReceiptPayload({
      history: [],
      status: 'COMPLETED',
      receiptNumber: 'RCP-2026-00012',
      companyName: 'ALAIAMMAN CHIT FUND',
      companyAddress: 'Chennai',
      companyPhone: '9566085667',
      companyEmail: '',
      customerName: 'Kaviya R',
      customerCode: 'CUS-0004',
      customerMobile: '9876543210',
      groupName: 'B-11',
      chitCategory: 'FIXED',
      monthNumber: 4,
      issuedDate: '2026-11-15',
      amountPaise: 9_660 * 100,
      remainingMonths: 16,
      paymentMethod: 'UPI',
      transactionRef: null,
      footerNote: '',
      groupStartDate: '2026-09-01',
      chitValuePaise: 200_000 * 100,
      withdrawalMonth: null,
      payoutStatus: 'PENDING',
    });

    expect(model.monthBanner).toBe('NOVEMBER - 2026');
    expect(model.rows[0]).toMatchObject({
      customerName: 'KAVIYA R',
      groupName: 'B-11',
      chitLabel: '2-LAKH',
      isCollected: false,
      amountPaise: 9_660 * 100,
    });
  });

  it('displays Direct Customer / Indirect Customer format per slot in reference bill image rows', () => {
    const model = buildReferenceBillFromReceiptPayload({
      history: [],
      status: 'UNPAID',
      receiptNumber: 'BILL-FIXED-1-4',
      companyName: 'ALAIAMMAN CHIT FUND',
      companyAddress: 'Chennai',
      companyPhone: '9566085667',
      companyEmail: '',
      customerName: 'Anitha ST',
      customerCode: 'CUS-0010',
      customerMobile: '9876543210',
      groupName: 'B-11',
      chitCategory: 'FIXED',
      monthNumber: 4,
      issuedDate: '2026-11-15',
      amountPaise: 12_000 * 100,
      remainingMonths: 16,
      paymentMethod: '-',
      transactionRef: null,
      footerNote: '',
      customerMonthSlots: [
        {
          chit_category: 'FIXED',
          due_id: 1,
          membership_id: 1,
          membership_code: 'FXM-B-0001',
          slot_holder_name: 'Anitha ST',
          group_name: 'B-11',
          group_start_date: '2026-09-01',
          chit_value_paise: 200_000 * 100,
          month_number: 4,
          due_date: '2026-11-15',
          withdrawal_month: 4,
          payout_status: 'PENDING',
          applied_bid_paise: 0,
          installment_paise: 12_000 * 100,
          amount_paid_paise: 0,
          balance_paise: 12_000 * 100,
        },
        {
          chit_category: 'FIXED',
          due_id: 2,
          membership_id: 2,
          membership_code: 'FXM-B-0002',
          slot_holder_name: 'Anitha ST/Nithya',
          group_name: 'B-11',
          group_start_date: '2026-09-01',
          chit_value_paise: 200_000 * 100,
          month_number: 4,
          due_date: '2026-11-15',
          withdrawal_month: null,
          payout_status: 'PENDING',
          applied_bid_paise: 0,
          installment_paise: 9_660 * 100,
          amount_paid_paise: 0,
          balance_paise: 9_660 * 100,
        },
        {
          chit_category: 'FIXED',
          due_id: 3,
          membership_id: 3,
          membership_code: 'FXM-A-0003',
          slot_holder_name: 'Anitha ST/Lakshmi',
          group_name: 'A-12',
          group_start_date: '2026-09-01',
          chit_value_paise: 100_000 * 100,
          month_number: 4,
          due_date: '2026-11-15',
          withdrawal_month: null,
          payout_status: 'PENDING',
          applied_bid_paise: 0,
          installment_paise: 4_830 * 100,
          amount_paid_paise: 0,
          balance_paise: 4_830 * 100,
        },
      ],
    });

    expect(model.rows.map((r) => r.customerName)).toEqual([
      'ANITHA ST',
      'ANITHA ST/NITHYA',
      'ANITHA ST/LAKSHMI',
    ]);
    expect(model.totalPaise).toBe((12_000 + 9_660 + 4_830) * 100);
  });

  it('tracks remaining pending balance for partial payment receipts and preserves RED/WHITE colors', () => {
    const partialModel = buildReferenceBillFromReceiptPayload({
      history: [
        {
          month_number: 3,
          receipt_number: 'RCPT-0091',
          payment_method: 'CASH',
          payment_date: '2026-11-15',
          amount_paise: 2_000 * 100,
          payment_status: 'COMPLETED',
        },
      ],
      status: 'PARTIAL',
      receiptNumber: 'RCPT-0091',
      companyName: 'ALAIAMMAN CHIT FUND',
      companyAddress: 'Chennai',
      companyPhone: '9566085667',
      companyEmail: '',
      customerName: 'Kavitha R',
      customerCode: 'CUS-0022',
      customerMobile: '9876500001',
      groupName: 'A-12',
      chitCategory: 'FIXED',
      monthNumber: 3,
      issuedDate: '2026-11-15',
      amountPaise: 2_000 * 100,
      remainingMonths: 17,
      remainingOutstandingPaise: 3_000 * 100,
      paymentMethod: 'CASH',
      transactionRef: null,
      footerNote: '',
      customerMonthSlots: [
        {
          chit_category: 'FIXED',
          due_id: 21,
          membership_id: 21,
          membership_code: 'FXM-A-0021',
          slot_holder_name: 'Kavitha R',
          group_name: 'A-12',
          group_start_date: '2026-09-01',
          chit_value_paise: 100_000 * 100,
          month_number: 3,
          due_date: '2026-11-15',
          withdrawal_month: 3,
          payout_status: 'PAID',
          applied_bid_paise: 0,
          installment_paise: 5_000 * 100,
          amount_paid_paise: 2_000 * 100,
          balance_paise: 3_000 * 100,
        },
      ],
    });

    expect(partialModel.rows).toHaveLength(1);
    expect(partialModel.rows[0].isCollected).toBe(true); // RED row since taken
    expect(partialModel.rows[0].statusText).toBe('PARTIAL');
    expect(partialModel.metaLineRight).toContain('Pending: ₹3,000');
  });

  it('includes all eligible previous unpaid and partially paid bills in Download Monthly Bill across Fixed & Bid Chits', () => {
    const details: BillDetails = {
      customer: { full_name: 'Kaviya R', customer_code: 'CUS-0042', mobile: '9876543210' },
      contact: { address: 'Madurai', phone: '9566085667' },
      memberships: [
        {
          id: 1,
          category: 'FIXED',
          group_name: 'A-12',
          membership_code: 'FXM-A-0001',
          duration_months: 20,
          joined_date: '2026-08-01',
          group_start_date: '2026-08-01',
          chit_value_paise: 100_000 * 100,
          withdrawal_month: null,
          payout_status: 'PENDING',
        },
        {
          id: 2,
          category: 'BID',
          group_name: 'BID1',
          membership_code: 'BDM-0002',
          duration_months: 20,
          joined_date: '2026-09-01',
          group_start_date: '2026-09-01',
          chit_value_paise: 300_000 * 100,
          withdrawal_month: 5,
          payout_status: 'PAID',
          has_won: 1,
        },
      ],
      payments: [],
    };

    const schedule: ScheduledDue[] = [
      // Settled August Fixed bill -> must be excluded from December bill
      {
        chit_category: 'FIXED',
        due_id: 1,
        membership_id: 1,
        membership_code: 'FXM-A-0001',
        group_name: 'A-12',
        month_number: 1,
        due_date: '2026-08-15',
        installment_paise: 400_000,
        amount_paid_paise: 400_000,
        balance_paise: 0,
      },
      // Unpaid September Fixed bill -> ₹3,000 pending (Red)
      {
        chit_category: 'FIXED',
        due_id: 2,
        membership_id: 1,
        membership_code: 'FXM-A-0001',
        group_name: 'A-12',
        month_number: 2,
        due_date: '2026-09-15',
        installment_paise: 300_000,
        amount_paid_paise: 0,
        balance_paise: 300_000,
      },
      // Partially paid October Bid bill -> billed ₹3,000, paid ₹1,500 -> ₹1,500 pending (Red, PARTIAL)
      {
        chit_category: 'BID',
        due_id: 3,
        membership_id: 2,
        membership_code: 'BDM-0002',
        group_name: 'BID1',
        month_number: 2,
        due_date: '2026-10-15',
        installment_paise: 300_000,
        amount_paid_paise: 150_000,
        balance_paise: 150_000,
      },
      // Unpaid November Fixed bill -> ₹3,000 pending (Red)
      {
        chit_category: 'FIXED',
        due_id: 4,
        membership_id: 1,
        membership_code: 'FXM-A-0001',
        group_name: 'A-12',
        month_number: 4,
        due_date: '2026-11-15',
        installment_paise: 300_000,
        amount_paid_paise: 0,
        balance_paise: 300_000,
      },
      // Unpaid December Fixed current bill -> ₹6,000 pending (Red)
      {
        chit_category: 'FIXED',
        due_id: 5,
        membership_id: 1,
        membership_code: 'FXM-A-0001',
        group_name: 'A-12',
        month_number: 5,
        due_date: '2026-12-15',
        installment_paise: 600_000,
        amount_paid_paise: 0,
        balance_paise: 600_000,
      },
      // Future January 2027 bill -> must be excluded from December bill
      {
        chit_category: 'FIXED',
        due_id: 6,
        membership_id: 1,
        membership_code: 'FXM-A-0001',
        group_name: 'A-12',
        month_number: 6,
        due_date: '2027-01-15',
        installment_paise: 999_900,
        amount_paid_paise: 0,
        balance_paise: 999_900,
      },
    ];

    const model = buildReferenceBillFromMonthlySchedule(details, schedule, '2026-12');
    // 4 rows: Sep (A-12 M2), Oct (BID1 M2 partial), Nov (A-12 M4), Dec (A-12 M5); Aug settled & Jan future excluded
    expect(model.rows).toHaveLength(4);
    expect(model.totalPaise).toBe((3_000 + 1_500 + 3_000 + 6_000) * 100);
    // MONTH column preserves original group starting month (Aug-2026 / Sep-2026) and row colors depend ONLY on Chit Taken Month
    expect(model.rows.map((r) => [r.slNo, r.startMonthLabel, r.groupName, r.chitMonth, r.statusText, r.amountPaise, r.isCollected])).toEqual([
      [1, 'Aug-2026', 'A-12', 2, 'UNPAID', 300_000, false],
      [2, 'Sep-2026', 'BID1', 2, 'PARTIAL', 150_000, false],
      [3, 'Aug-2026', 'A-12', 4, 'UNPAID', 300_000, false],
      [4, 'Aug-2026', 'A-12', 5, 'UNPAID', 600_000, false],
    ]);
    expect(model.previousPendingPaise).toBe(750_000);
    expect(model.currentMonthPendingPaise).toBe(600_000);
    expect(model.pendingBreakdownItems).toEqual([
      'Sep-2026 · A-12 (M2) — Bill: ₹3,000 | Paid: ₹0 | Pending: ₹3,000',
      'Oct-2026 · BID1 (M2) — Bill: ₹3,000 | Paid: ₹1,500 | Pending: ₹1,500',
      'Nov-2026 · A-12 (M4) — Bill: ₹3,000 | Paid: ₹0 | Pending: ₹3,000',
    ]);
    expect(model.pendingBreakdownRows).toEqual([
      { dueMonthLabel: 'Sep-2026', groupName: 'A-12', monthNumber: 2, billedPaise: 300_000, paidPaise: 0, pendingPaise: 300_000 },
      { dueMonthLabel: 'Oct-2026', groupName: 'BID1', monthNumber: 2, billedPaise: 300_000, paidPaise: 150_000, pendingPaise: 150_000 },
      { dueMonthLabel: 'Nov-2026', groupName: 'A-12', monthNumber: 4, billedPaise: 300_000, paidPaise: 0, pendingPaise: 300_000 },
    ]);
    // Preserves Bid Month & Chit Value formatting independently
    expect(model.rows[1].bidMonth).toBe('M2');
    expect(model.rows[1].chitLabel).toBe('3-LAKH');

    // Scenario: selected month is PAID and chit taken in month 5 -> PAID month 5 is RED, UNPAID month 2 (<5) is WHITE
    const detailsTakenAt5: BillDetails = {
      ...details,
      memberships: [
        {
          ...details.memberships[0],
          withdrawal_month: 5,
          payout_status: 'PAID',
        },
        details.memberships[1],
      ],
    };
    const mixedSchedule: ScheduledDue[] = [
      schedule[1], // Sep M2 unpaid ₹3,000 (< 5 -> WHITE)
      {
        chit_category: 'FIXED',
        due_id: 99,
        membership_id: 1,
        membership_code: 'FXM-A-0001',
        group_name: 'A-12',
        month_number: 5,
        due_date: '2026-12-15',
        installment_paise: 600_000,
        amount_paid_paise: 600_000,
        balance_paise: 0,
      },
    ];
    const mixedModel = buildReferenceBillFromMonthlySchedule(detailsTakenAt5, mixedSchedule, '2026-12');
    expect(mixedModel.rows).toHaveLength(2);
    expect(mixedModel.rows[0]).toMatchObject({ statusText: 'UNPAID', amountPaise: 300_000, isCollected: false });
    expect(mixedModel.rows[1]).toMatchObject({ statusText: 'PAID', amountPaise: 0, isCollected: true, chitTakenMonth: '5' });
    expect(mixedModel.totalPaise).toBe(300_000);

    // Scenario: Customer with no current-month installment but previous pending dues can still download PNG & PDF
    const prevOnlyHtml = renderToStaticMarkup(
      React.createElement(CustomerMonthlyPayments, {
        customer: { id: 42, full_name: 'Kaviya R', customer_code: 'CUS-0042', mobile: '9876543210' },
        memberships: details.memberships,
        payments: [],
        canDownload: true,
        schedule: [schedule[1]],
      }),
    );
    const btnMatch = prevOnlyHtml.match(/<button[^>]*>[\s\S]*?Download Monthly Bill<\/button>/);
    expect(btnMatch).not.toBeNull();
    expect(btnMatch![0]).not.toContain('disabled=""');
    expect(prevOnlyHtml).not.toContain('Download Statement PDF');
    expect(prevOnlyHtml).not.toContain('Download Receipt');
    expect(prevOnlyHtml).toContain('Download Monthly Bill');
  });
});

describe('Customer Statement / Monthly Chit Report — Color, Start Month, Financials & PNG/PDF Parity', () => {
  it('enforces Chit Taken Month Red/White rule exclusively and keeps payment status completely independent', () => {
    // 1. Taken in month 1 -> all months RED
    for (let m = 1; m <= 10; m += 1) {
      expect(getChitMonthColor(m, 1)).toBe('RED');
    }

    // 2. Taken in month 5 -> 1..4 WHITE, 5..10 RED
    expect([1, 2, 3, 4].map((m) => getChitMonthColor(m, 5))).toEqual(['WHITE', 'WHITE', 'WHITE', 'WHITE']);
    expect([5, 6, 7, 8, 9, 10].map((m) => getChitMonthColor(m, 5))).toEqual(['RED', 'RED', 'RED', 'RED', 'RED', 'RED']);

    // 3. Taken in final month (across 10-month, 12-month, 20-month, 25-month configurations)
    for (const totalMonths of [10, 12, 20, 25]) {
      expect(getChitMonthColor(totalMonths - 1, totalMonths)).toBe('WHITE');
      expect(getChitMonthColor(totalMonths, totalMonths)).toBe('RED');
    }

    // 4 & 5. Not taken / null / <= 0 -> always WHITE
    expect([1, 5, 10, 20].map((m) => getChitMonthColor(m, null))).toEqual(['WHITE', 'WHITE', 'WHITE', 'WHITE']);
    expect(getChitMonthColor(1, 0)).toBe('WHITE');

    // Full schedule across multiple Fixed & Bid groups with PAID before taken, PARTIAL at taken, UNPAID after taken
    const details: BillDetails = {
      customer: { id: 9, full_name: 'S. Revathi', customer_code: 'CUS-0009', mobile: '9876543210' },
      contact: { address: 'Madurai', phone: '9566085667' },
      memberships: [
        {
          id: 10,
          category: 'FIXED',
          group_name: 'A-15',
          membership_code: 'FXM-A-0010',
          duration_months: 12,
          joined_date: '2026-07-01',
          group_start_date: '2026-07-01',
          chit_value_paise: 100_000 * 100,
          withdrawal_month: 5,
          payout_status: 'PAID',
        },
        {
          id: 11,
          category: 'BID',
          group_name: 'BID-10M',
          membership_code: 'BDM-0011',
          duration_months: 10,
          joined_date: '2026-08-01',
          group_start_date: '2026-08-01',
          chit_value_paise: 200_000 * 100,
          has_won: 1,
          won_month: 3,
          withdrawal_month: 3,
          payout_status: 'PAID',
        },
        {
          id: 12,
          category: 'BID',
          group_name: 'BID-UNWON',
          membership_code: 'BDM-0012',
          duration_months: 25,
          joined_date: '2026-09-01',
          group_start_date: '2026-09-01',
          chit_value_paise: 500_000 * 100,
          has_won: 0,
          won_month: null,
          withdrawal_month: null,
          payout_status: 'PENDING',
        },
      ],
      payments: [],
    };

    const schedule: ScheduledDue[] = [
      // A-15 (taken M5): M4 unpaid (<5 -> WHITE), M5 partial (=5 -> RED), M6 unpaid (>5 -> RED)
      { chit_category: 'FIXED', due_id: 1, membership_id: 10, membership_code: 'FXM-A-0010', group_name: 'A-15', month_number: 4, due_date: '2026-10-15', installment_paise: 500_000, amount_paid_paise: 0, balance_paise: 500_000 },
      { chit_category: 'FIXED', due_id: 2, membership_id: 10, membership_code: 'FXM-A-0010', group_name: 'A-15', month_number: 5, due_date: '2026-11-15', installment_paise: 600_000, amount_paid_paise: 250_000, balance_paise: 350_000 },
      { chit_category: 'FIXED', due_id: 3, membership_id: 10, membership_code: 'FXM-A-0010', group_name: 'A-15', month_number: 6, due_date: '2026-12-15', installment_paise: 600_000, amount_paid_paise: 0, balance_paise: 600_000 },
      // BID-10M (won M3): M2 unpaid (<3 -> WHITE), M3 paid (=3 -> RED), M5 unpaid (>3 -> RED)
      { chit_category: 'BID', due_id: 4, membership_id: 11, membership_code: 'BDM-0011', group_name: 'BID-10M', month_number: 2, due_date: '2026-09-15', installment_paise: 1_500_000, amount_paid_paise: 0, balance_paise: 1_500_000 },
      { chit_category: 'BID', due_id: 5, membership_id: 11, membership_code: 'BDM-0011', group_name: 'BID-10M', month_number: 3, due_date: '2026-10-15', installment_paise: 1_500_000, amount_paid_paise: 1_500_000, balance_paise: 0 }, // settled prior excluded
      { chit_category: 'BID', due_id: 6, membership_id: 11, membership_code: 'BDM-0011', group_name: 'BID-10M', month_number: 5, due_date: '2026-12-15', installment_paise: 1_654_100, amount_paid_paise: 1_654_100, balance_paise: 0 }, // current PAID but M5 >= M3 -> RED!
      // BID-UNWON (not taken): M4 unpaid -> WHITE
      { chit_category: 'BID', due_id: 7, membership_id: 12, membership_code: 'BDM-0012', group_name: 'BID-UNWON', month_number: 4, due_date: '2026-12-15', installment_paise: 2_000_000, amount_paid_paise: 0, balance_paise: 2_000_000 },
    ];

    const dec = buildReferenceBillFromMonthlySchedule(details, schedule, '2026-12');
    expect(dec.rows).toHaveLength(6); // M3 settled prior excluded

    const byKey = new Map(dec.rows.map((r) => [`${r.groupName}:${r.chitMonth}`, r]));
    // Payment status NEVER changes color:
    expect(byKey.get('BID-10M:2')).toMatchObject({ isCollected: false, statusText: 'UNPAID', startMonthLabel: 'Aug-2026', chitTakenMonth: '' });
    expect(byKey.get('A-15:4')).toMatchObject({ isCollected: false, statusText: 'UNPAID', startMonthLabel: 'Jul-2026', chitTakenMonth: '' });
    expect(byKey.get('A-15:5')).toMatchObject({ isCollected: true, statusText: 'PARTIAL', startMonthLabel: 'Jul-2026', chitTakenMonth: '5', amountPaise: 350_000 });
    expect(byKey.get('A-15:6')).toMatchObject({ isCollected: true, statusText: 'UNPAID', startMonthLabel: 'Jul-2026', chitTakenMonth: '5', amountPaise: 600_000 });
    expect(byKey.get('BID-10M:5')).toMatchObject({ isCollected: true, statusText: 'PAID', startMonthLabel: 'Aug-2026', chitTakenMonth: '3', amountPaise: 0 });
    expect(byKey.get('BID-UNWON:4')).toMatchObject({ isCollected: false, statusText: 'UNPAID', startMonthLabel: 'Sep-2026', chitTakenMonth: '' });

    // Original starting month remains Jul-2026 even in Jan-2027 reporting month
    const jan = buildReferenceBillFromMonthlySchedule(details, schedule, '2027-01');
    expect(jan.rows.filter((r) => r.groupName === 'A-15').every((r) => r.startMonthLabel === 'Jul-2026')).toBe(true);
    expect(jan.rows.filter((r) => r.groupName === 'BID-10M').every((r) => r.startMonthLabel === 'Aug-2026')).toBe(true);

    // Combined Total Payable = Previous Pending (15,000 + 5,000 + 3,500 = 23,500) + Current Month Pending (6,000 + 20,000 = 26,000) = 49,500
    expect(dec.previousPendingPaise).toBe(2_350_000);
    expect(dec.currentMonthPendingPaise).toBe(2_600_000);
    expect(dec.totalPaise).toBe(4_950_000);
    expect(dec.legendRedLabel).toBe('RED = Chit Taken / Collected');
    expect(dec.legendWhiteLabel).toBe('WHITE = Chit Not Taken / Not Collected Yet');
    expect(dec.customerSummaryLine).not.toContain('Aadhaar');
    expect(dec.customerSummaryLine).not.toContain('PAN');
  });

  it('generates identical data for multi-page PNG & PDF exports without clipping pending rows', async () => {
    const details: BillDetails = {
      customer: { id: 77, full_name: 'Karthik M', customer_code: 'CUS-0077', mobile: '9876500077' },
      contact: { address: 'Chennai', phone: '9566085667' },
      memberships: [
        {
          id: 1,
          category: 'FIXED',
          group_name: 'A-20',
          membership_code: 'FXM-A-0077',
          duration_months: 20,
          joined_date: '2025-07-01',
          group_start_date: '2025-07-01',
          chit_value_paise: 100_000 * 100,
          withdrawal_month: 8,
          payout_status: 'PAID',
        },
        {
          id: 2,
          category: 'BID',
          group_name: 'BID-20',
          membership_code: 'BDM-0077',
          duration_months: 20,
          joined_date: '2025-08-01',
          group_start_date: '2025-08-01',
          chit_value_paise: 200_000 * 100,
          has_won: 0,
          won_month: null,
        },
      ],
      payments: [],
    };

    // 18 months Fixed + 12 months Bid = 30 unpaid rows -> forces multi-page PDF with repeated headings
    const schedule: ScheduledDue[] = [
      ...Array.from({ length: 18 }, (_, i) => {
        const y = 2025 + Math.floor((6 + i) / 12);
        const m = ((6 + i) % 12) + 1;
        return {
          chit_category: 'FIXED' as const,
          due_id: i + 1,
          membership_id: 1,
          membership_code: 'FXM-A-0077',
          group_name: 'A-20',
          month_number: i + 1,
          due_date: `${y}-${String(m).padStart(2, '0')}-15`,
          installment_paise: 500_000,
          amount_paid_paise: i === 0 ? 200_000 : 0,
          balance_paise: i === 0 ? 300_000 : 500_000,
        };
      }),
      ...Array.from({ length: 12 }, (_, i) => {
        const y = 2026 + Math.floor(i / 12);
        const m = (i % 12) + 1;
        return {
          chit_category: 'BID' as const,
          due_id: 100 + i,
          membership_id: 2,
          membership_code: 'BDM-0077',
          group_name: 'BID-20',
          month_number: i + 1,
          due_date: `${y}-${String(m).padStart(2, '0')}-15`,
          installment_paise: 1_000_000,
          amount_paid_paise: 0,
          balance_paise: 1_000_000,
        };
      }),
    ];

    const model = buildReferenceBillFromMonthlySchedule(details, schedule, '2026-12');
    expect(model.rows).toHaveLength(30);
    expect(model.filenamePng).toBe('Karthik_M_December_2026_Statement.png');
    expect(model.filenamePdf).toBe('Karthik_M_December_2026_Statement.pdf');

    // Verify PDF multi-page output preserves all rows, headings, legend & total
    const pdfDoc = createReferenceBillPdfDocument(model);
    expect(pdfDoc.getNumberOfPages()).toBeGreaterThan(1);
    const pdfText = pdfDoc.output();
    expect(pdfText).toContain('ALAIAMMAN CHIT FUND - 2026');
    expect(pdfText).toContain('DECEMBER - 2026');
    expect(pdfText).toContain('CHIT AMOUNT - DEC-2026');
    expect(pdfText).toContain('RED = Chit Taken / Collected');
    expect(pdfText).toContain('WHITE = Chit Not Taken / Not Collected Yet');
    expect(pdfText).toContain('Jul-2025');
    expect(pdfText).toContain('Aug-2025');

    // Verify PNG high-DPI canvas & trigger downloads use identical filenames & never clip
    const drawnTexts: string[] = [];
    const fillColors: string[] = [];
    const fakeCtx = {
      font: '',
      _fillStyle: '',
      set fillStyle(v: string) {
        this._fillStyle = v;
        fillColors.push(v);
      },
      get fillStyle() {
        return this._fillStyle;
      },
      strokeStyle: '',
      lineWidth: 1,
      textBaseline: 'middle',
      textAlign: 'left',
      scale: vi.fn(),
      fillRect: vi.fn(),
      strokeRect: vi.fn(),
      measureText: (txt: string) => ({ width: txt.length * 7 }),
      fillText: (txt: string) => {
        drawnTexts.push(txt);
      },
    };
    const fakeCanvas = {
      width: 0,
      height: 0,
      getContext: () => fakeCtx,
      toBlob: (cb: (b: Blob | null) => void) => cb(new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' })),
    };
    const downloaded: string[] = [];
    const fakeLink = {
      href: '',
      download: '',
      click: vi.fn(() => {
        downloaded.push(fakeLink.download);
      }),
    };

    vi.stubGlobal('document', {
      createElement: (tag: string) => (tag === 'canvas' ? fakeCanvas : fakeLink),
      body: { appendChild: vi.fn(), removeChild: vi.fn() },
    });
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => 'blob:mock-stmt'),
      revokeObjectURL: vi.fn(),
    });

    const rendered = renderReferenceBillToCanvas(model);
    expect(rendered.width).toBe(1142 * 2);
    expect(rendered.height).toBeGreaterThan(2200);
    expect(fillColors).toContain('#92D050');
    expect(fillColors).toContain('#FFFF00');
    expect(fillColors).toContain('#DCEEF8');
    expect(fillColors).toContain('#FF0000');
    expect(drawnTexts).toContain('RED = Chit Taken / Collected');
    expect(drawnTexts).toContain('WHITE = Chit Not Taken / Not Collected Yet');
    expect(drawnTexts.join(' ')).toContain('2,08,000');
    expect(drawnTexts.join(' ')).toContain('Bill: ₹5,000 | Paid: ₹2,000 | Pending: ₹3,000');

    expect(pdfText).toContain('Previous Pending Month Breakdown');
    expect(pdfText).toContain('INR 2,000');
    expect(pdfText).toContain('INR 3,000');

    await downloadMonthlyCustomerBillImage(details, schedule, '2026-12');
    await downloadMonthlyCustomerBillPdf(details, schedule, '2026-12');
    expect(downloaded).toEqual([
      'Karthik_M_December_2026_Statement.png',
      'Karthik_M_December_2026_Statement.pdf',
    ]);

    vi.unstubAllGlobals();
  });
});
