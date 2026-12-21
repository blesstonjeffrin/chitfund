import { Download } from 'lucide-react';
import { Button } from './ui/Primitives';
import { type BillDetails } from '@/lib/customerBill';
import { downloadMonthlyCustomerBillImage } from '@/lib/billImageGenerator';
import { useState } from 'react';
import { businessNow, formatDateDDMMYYYY, shiftYearMonth } from '@shared/businessDate';
import { formatINR } from '@shared/money';
import { isTamil, t } from '@/lib/language';
import { installmentStatus, PaymentLabel, PaymentStatusFilter, type PaymentFilter } from './PaymentStatusFilter';

export interface ScheduledDue {
  chit_category: 'FIXED' | 'BID';
  due_id: number;
  membership_id: number;
  membership_code: string;
  slot_holder_name?: string | null;
  group_name: string;
  month_number: number;
  due_date: string;
  installment_paise: number;
  amount_paid_paise: number;
  balance_paise: number;
}

export function monthlyPayments(schedule: ScheduledDue[], month: string) {
  const rows = schedule.filter(d => d.due_date.slice(0, 7) === month).map(d => ({
    ...d, status: installmentStatus(d.balance_paise, d.amount_paid_paise),
  })).sort((a,b) => a.group_name.localeCompare(b.group_name, 'en', { numeric: true }) || a.membership_id - b.membership_id);
  return {
    rows,
    total: rows.reduce((sum, d) => sum + d.installment_paise, 0),
    paid: rows.reduce((sum, d) => sum + d.amount_paid_paise, 0),
    remaining: rows.reduce((sum, d) => sum + Math.max(0, d.balance_paise), 0),
  };
}

export function CustomerMonthlyPayments({ schedule, canDownload, ...details }: BillDetails & { schedule: ScheduledDue[]; canDownload: boolean }) {
  const current = businessNow().date.slice(0, 7);
  const defaultBillMonth = shiftYearMonth(current, -1);
  const months = [...new Set([defaultBillMonth, current, ...schedule.map(d => d.due_date.slice(0, 7))])].sort();
  const [month, setMonth] = useState(defaultBillMonth);
  const [filter, setFilter] = useState<PaymentFilter>('ALL');
  const { rows, paid, remaining, total } = monthlyPayments(schedule, month);
  const visible = rows.filter(d => filter === 'ALL' || filter === d.status);
  return <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
    <div className="flex items-center flex-wrap gap-3 justify-between p-4">
      <label className="flex flex-wrap items-center gap-3 font-semibold">{t('Payment month')}
        <select className="bg-blue-50 text-blue-900 rounded-lg p-2 border border-blue-200"
          value={month} onChange={e => { setMonth(e.target.value); setFilter('ALL'); }}>
          {months.map(m => <option key={m} value={m}>
            {new Date(m + '-01T12:00:00').toLocaleDateString(isTamil() ? 'ta-IN' : 'en-IN', { month: 'long', year: 'numeric' })}
          </option>)}
        </select>
      </label>
      {canDownload && <Button disabled={!rows.length} icon={<Download size={17}/>} onClick={() => {
        void downloadMonthlyCustomerBillImage(details, schedule, month);
      }}>{t('Download Monthly Bill')}</Button>}
      <PaymentStatusFilter value={filter} onChange={setFilter}/>
    </div>
    <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 bg-slate-50 border-y border-slate-200 p-4 text-sm">
      <div>{t('Monthly total')}<strong className="block text-lg">{formatINR(total)}</strong></div>
      <div>{t('Paid')}<strong className="block text-lg text-emerald-700">{formatINR(paid)}</strong></div>
      <div className="col-span-2 sm:col-span-1 text-blue-900">{t('Total to pay')} · {t('All chits')}
        <strong className="block text-xl">{formatINR(remaining)}</strong>
      </div>
    </div>
    {visible.map(d => <div key={d.chit_category + d.due_id} className="flex flex-wrap items-center gap-3 justify-between border-b border-slate-100 p-4 text-sm">
      <div className="min-w-36 flex-1"><strong>{d.group_name}</strong> · {d.membership_code}
        {d.slot_holder_name && d.slot_holder_name !== details.customer.full_name && (
          <span className="ml-2 inline-flex items-center rounded-md bg-blue-50 px-2 py-0.5 text-[11px] font-medium text-blue-700 border border-blue-200">
            {d.slot_holder_name}
          </span>
        )}
        <div className="text-slate-600">{t('Month')} {d.month_number} · {formatDateDDMMYYYY(d.due_date)}</div>
      </div>
      <div className="tabular-nums flex-1 min-w-48">{formatINR(d.installment_paise)} − {formatINR(d.amount_paid_paise)} {t('Paid')}</div>
      <div className="sm:text-right min-w-40">
        {d.status === 'UNPAID' && <strong className="block">{formatINR(d.balance_paise)}</strong>}
        <PaymentLabel status={d.status} balance={d.balance_paise}/>
      </div>
    </div>)}
    {!visible.length && <p className="p-4 text-slate-600">{t(rows.length ? 'No payment records match your filters.' : 'No installments this month')}</p>}
  </section>;
}
