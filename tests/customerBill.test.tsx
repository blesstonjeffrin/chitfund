import { expect, it } from 'vitest';
import { createCustomerBill, type BillDetails } from '../src/lib/customerBill';
import { CustomerMonthlyPayments, monthlyPayments, type ScheduledDue } from '../src/components/CustomerMonthlyPayments';
import { renderToStaticMarkup } from 'react-dom/server';

it('prints one customer bill with monthly totals and separate histories for repeated slots and bid chits', () => {
  const base: ScheduledDue = {
    chit_category: 'FIXED', due_id: 1, membership_id: 1, membership_code: 'F1', group_name: 'A1',
    month_number: 2, due_date: '2026-12-05', installment_paise: 500000, amount_paid_paise: 200000, balance_paise: 300000,
  };
  const rows: ScheduledDue[] = [
    base,
    {...base, due_id: 2, membership_id: 2, membership_code: 'F2', amount_paid_paise: 0, balance_paise: 500000},
    {...base, chit_category:'BID', group_name:'BID1', membership_code:'B1', amount_paid_paise:500000, balance_paise:0},
    {...base, due_id:3, month_number:1, due_date:'2026-11-05', amount_paid_paise:0, installment_paise:475000,balance_paise:475000},
    {...base, due_id:4, month_number:3, due_date:'2027-01-05', installment_paise:999900},
  ];
  const details: BillDetails = {
    customer:{full_name:'Sample Customer',customer_code:'CUS-01',mobile:'0000000000'},
    memberships:rows.slice(0,3).map(d => ({ id:d.membership_id, category:d.chit_category,
      group_name:d.group_name, membership_code:d.membership_code,duration_months:20,joined_date:'2026-11-01' })),
    payments:[{fixed_due_id:1,amount_paise:200000,payment_method:'CASH',payment_date:'2026-12-05',
      payment_status:'COMPLETED',receipt_number:'RCT-101'}],
  };
  const html = renderToStaticMarkup(<CustomerMonthlyPayments {...details} canDownload schedule={rows}/>);
  expect(html.match(/Download Monthly Bill/g)).toHaveLength(1);
  expect(html).not.toContain('Download Bill');
  const doc = createCustomerBill(details,rows,'2026-12',monthlyPayments(rows,'2026-12'));
  const first = String(doc.internal.pages[1]);
  const next = String(doc.internal.pages[2]);
  for (const text of ['ALAIAMMAN CHIT FUND','9566085667','Varatharajapuram','01/12/2026','INR 8,000','INR 15,000','F1','F2','BID1']) {
    expect(first.includes(text), text).toBe(true);
  }
  expect(first.includes('INR 4,750')).toBe(false);
  for (const text of ['PAYMENT HISTORY','INR 4,750','RCT-101','F1','F2','BID1','Partially Paid','Remaining months']) {
    expect(next.includes(text), text).toBe(true);
  }
  expect(next.match(/RCT-101/g)).toHaveLength(1);
  expect(doc.output().includes('INR 9,999')).toBe(false);
});
