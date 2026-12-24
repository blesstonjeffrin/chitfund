import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { billingContact } from '@shared/billing';
import { formatDateDDMMYYYY } from '@shared/businessDate';
import { formatINR } from '@shared/money';
import { isTamil, t } from './language';
import { localTablePdf } from './localPdf';
import type { ScheduledDue, monthlyPayments } from '@/components/CustomerMonthlyPayments';

export interface BillDetails {
  customer: { id?: number; full_name: string; customer_code: string; mobile: string };
  contact?: { address: string; phone: string };
  memberships: {
    id: number;
    category: 'FIXED' | 'BID';
    slot_holder_name?: string | null;
    group_name: string;
    membership_code: string;
    duration_months: number;
    joined_date: string;
    group_start_date?: string;
    chit_value_paise?: number;
    withdrawal_month?: number | null;
    payout_status?: string;
    has_won?: number | boolean;
    won_month?: number | null;
  }[];
  payments: { fixed_due_id?: number | null; member_due_id?: number | null; payment_status: string;
    amount_paise: number; payment_date: string; receipt_number?: string | null; payment_method: string }[];
}

const date = (iso: string) => formatDateDDMMYYYY(iso);
const status = (d: ScheduledDue) => t(d.balance_paise <= 0 ? 'Paid' : d.amount_paid_paise ? 'Partially Paid' : 'Unpaid');
const money = (n: number) => formatINR(n).replace('\u20b9', 'INR ');
const sum = (rows: ScheduledDue[]) => rows.reduce((s,d) => s + d.amount_paid_paise, 0);

export function createCustomerBill(details: BillDetails, schedule: ScheduledDue[], month: string,
  summary: ReturnType<typeof monthlyPayments>) {
  const { customer, contact = billingContact, memberships, payments } = details;
  const title = new Date(month + '-01T12:00:00').toLocaleDateString('en-IN', { month: 'long', year: 'numeric' });
  const person = [customer.full_name, customer.customer_code, customer.mobile].join('  |  ');
  const sections = memberships.flatMap(m => {
    const all = schedule.filter(d => d.chit_category === m.category && d.membership_id === m.id);
    const history = all.filter(d => d.due_date.slice(0,7) <= month).sort((a,b) => a.month_number - b.month_number);
    if (!history.length && m.joined_date?.slice(0,7) > month) return [];
    const label = [m.group_name, t(m.category === 'FIXED' ? 'Fixed Chit' : 'Bid Chit'), m.membership_code].join('  |  ');
    const paid = history.filter(d => d.balance_paise <= 0).length;
    const left = Math.max(0, m.duration_months - (history.at(-1)?.month_number ?? 0));
    const info = [paid + ' ' + t('months paid'), t('Total paid') + ' ' + money(sum(history)),
      t('Remaining months') + ' ' + left].join('   |   ');
    const rows = history.map(d => {
      const records = payments.filter(p => p.payment_status === 'COMPLETED' &&
        (m.category === 'FIXED' ? p.fixed_due_id : p.member_due_id) === d.due_id)
        .sort((a,b) => a.payment_date.localeCompare(b.payment_date))
        .map(p => [date(p.payment_date), p.receipt_number, p.payment_method.replaceAll('_',' '), money(p.amount_paise)].filter(Boolean).join(' '));
      return [String(d.month_number), date(d.due_date), money(d.installment_paise), money(d.amount_paid_paise),
        money(Math.max(0,d.balance_paise)), status(d), records.join('\n') || '-'];
    });
    return [{ group: m.group_name, code: m.membership_code, label, info, rows, billed: history.some(d => d.due_date.startsWith(month)) }];
  });
  const columns = ['Chit group', 'Membership', 'Month', 'Amount', 'Paid', 'To pay', 'Status'].map(t);
  const rows = summary.rows.map(d => [d.group_name, d.membership_code, String(d.month_number),
    money(d.installment_paise), money(d.amount_paid_paise), money(Math.max(0,d.balance_paise)), status(d)]);
  for (const section of sections.filter(s => !s.billed)) {
    rows.push([section.group, section.code, '-', '-', '-', '-', t('No bill')]);
  }
  const historyColumns = ['Month', 'Due date', 'Amount', 'Paid', 'Balance', 'Status', 'Payment details'].map(t);
  const totals = [[t('Monthly total'), summary.total], [t('Paid'), summary.paid], [t('Total to pay'), summary.remaining]] as const;
  const header = [contact.address + '  |  ' + contact.phone, person, title + '  |  ' + date(month + '-01')];
  if (isTamil() || /[\u0B80-\u0BFF]/.test(JSON.stringify([header,rows,sections]))) {
    return localTablePdf('', billingContact.name + '  |  ' + t('Monthly bill'),
      [...header, ...totals.map(([key, value]) => key + '  ' + money(value))], columns, rows, false, false,
      sections.map(s => ({ title: s.label, details: [person, title, s.info], columns: historyColumns, rows: s.rows })));
  }
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  const width = doc.internal.pageSize.width;
  const navy = [20,36,58] as const;
  const margin = 32;
  function heading(text: string) {
    doc.setFillColor(...navy).rect(0,0,width,86,'F');
    doc.setTextColor(255).setFont('helvetica','bold').setFontSize(16).text(billingContact.name,margin,32);
    doc.setFontSize(11).text(text,width-margin,32,{align:'right'});
    doc.setFont('helvetica','normal').setFontSize(10).text(header[0],margin,55);
    doc.text(header[2],margin,72);
    doc.setTextColor(...navy).setFont('helvetica','bold').setFontSize(12).text(person,margin,111,{maxWidth:width-64});
  }
  heading('MONTHLY BILL');
  const card = (width - 2*margin)/3;
  totals.forEach(([key,value],i) => {
    const x = margin+i*card;
    doc.setFillColor(i === 2 ? '#14243A' : '#EEF3F9').roundedRect(x,145,card-4,62,4,4,'F');
    doc.setTextColor(i === 2 ? '#FFFFFF' : '#14243A').setFontSize(10).text(key,x+10,165);
    doc.setFontSize(14).text(money(value),x+10,190);
  });
  const table = { margin: {left:margin,right:margin, bottom:38, top:36}, headStyles:{fillColor:'#244A73'},
    alternateRowStyles:{fillColor:'#F3F7FB'}, rowPageBreak:'avoid' as const };
  autoTable(doc,{...table, startY:226, head:[columns], body:rows,
    styles:{fontSize:rows.length > 20 ? 8 : 9, cellPadding:rows.length > 20 ? 3 : 6},
    columnStyles:{3:{halign:'right'},4:{halign:'right'},5:{halign:'right',fontStyle:'bold'}}});
  doc.addPage();
  heading('PAYMENT HISTORY');
  let y = 143;
  for (const section of sections) {
    if (y > 705) { doc.addPage(); y = 42; }
    doc.setTextColor(...navy).setFont('helvetica','bold').setFontSize(12).text(section.label,margin,y);
    doc.setFont('helvetica','normal').setFontSize(10).text(section.info,margin,y+17);
    autoTable(doc,{...table, startY:y+26, head:[historyColumns],
      body:section.rows.length ? section.rows : [[{ content:t('No installments billed'),colSpan:7 }]],
      styles:{fontSize:8,cellPadding:4}, columnStyles:{6:{cellWidth:148}},
      willDrawPage: data => {
        if (data.pageNumber > 1) doc.setFontSize(10).text(section.label,margin,23);
      }});
    y = (doc as jsPDF & {lastAutoTable:{finalY:number}}).lastAutoTable.finalY + 30;
  }
  for (let i=1;i<=doc.getNumberOfPages();i++) {
    doc.setPage(i).setFontSize(9).setTextColor(80).text(customer.customer_code + '  |  ' + title,margin,822);
    doc.text(i + ' / ' + doc.getNumberOfPages(),width-margin,822,{align:'right'});
  }
  return doc;
}
