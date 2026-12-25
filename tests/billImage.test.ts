import React from 'react';
import { describe, expect, it } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  buildReferenceBillFromMonthlySchedule,
  buildReferenceBillFromReceiptPayload,
  isSlotCollectedOrTaken,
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
    expect(model.monthBanner).toBe('DECEMBER - 2026');
    expect(model.footerLabel).toBe('CHIT AMOUNT - NOV-2026');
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

    expect(model.monthBanner).toBe('DECEMBER - 2026');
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
    // 4 rows: Sep (A-12), Oct (BID1 partial), Nov (A-12), Dec (A-12); Aug settled & Jan future excluded
    expect(model.rows).toHaveLength(4);
    expect(model.totalPaise).toBe((3_000 + 1_500 + 3_000 + 6_000) * 100);
    expect(model.rows.map((r) => [r.slNo, r.startMonthLabel, r.groupName, r.statusText, r.amountPaise, r.highlightRed])).toEqual([
      [1, 'Sep-2026', 'A-12', 'UNPAID', 300_000, true],
      [2, 'Oct-2026', 'BID1', 'PARTIAL', 150_000, true],
      [3, 'Nov-2026', 'A-12', 'UNPAID', 300_000, true],
      [4, 'Aug-2026', 'A-12', 'UNPAID', 600_000, true],
    ]);
    // Preserves Chit Taken Month meaning independently from payment status
    expect(model.rows[1].bidMonth).toBe('M2');
    expect(model.rows[1].chitLabel).toBe('3-LAKH');

    // Scenario: selected month is PAID while previous month is UNPAID -> PAID row stays white, UNPAID stays red
    const mixedSchedule: ScheduledDue[] = [
      schedule[1], // Sep unpaid ₹3,000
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
    const mixedModel = buildReferenceBillFromMonthlySchedule(details, mixedSchedule, '2026-12');
    expect(mixedModel.rows).toHaveLength(2);
    expect(mixedModel.rows[0]).toMatchObject({ statusText: 'UNPAID', amountPaise: 300_000, highlightRed: true });
    expect(mixedModel.rows[1]).toMatchObject({ statusText: 'PAID', amountPaise: 0, highlightRed: false });
    expect(mixedModel.totalPaise).toBe(300_000);

    // Scenario: Customer with no current-month installment but previous pending dues can still download monthly bill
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
  });
});
