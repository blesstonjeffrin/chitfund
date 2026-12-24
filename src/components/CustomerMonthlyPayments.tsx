import { Download, FileText } from 'lucide-react';
import { Button, ErrorBanner } from './ui/Primitives';
import { ReceiptWhatsAppActions, WhatsAppShareButton } from '@/components/ReceiptWhatsAppActions';
import { type BillDetails } from '@/lib/customerBill';
import { downloadMonthlyCustomerBillImage } from '@/lib/billImageGenerator';
import { getCumulativeMonthlyStatement } from '@/lib/installmentReceipt';
import type { MonthlyStatementPdfPayload } from '@/lib/pdfGenerator';
import { useEffect, useMemo, useState } from 'react';
import { businessNow, formatDateDDMMYYYY, shiftYearMonth } from '@shared/businessDate';
import {
  computeCumulativeMonthlyStatement,
  type CumulativePaymentRecordInput,
} from '@shared/cumulativeMonthlyStatement';
import { buildMonthlyBillWhatsAppLink } from '@shared/reminders';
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
  paid_date?: string | null;
  transaction_ref?: string | null;
  receipt_id?: number | null;
  receipt_number?: string | null;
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
  const [actionError, setActionError] = useState<string | null>(null);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [remoteStatement, setRemoteStatement] = useState<MonthlyStatementPdfPayload | null>(null);

  const { rows } = monthlyPayments(schedule, month);
  const visible = rows.filter(d => filter === 'ALL' || filter === d.status);

  const localStatement = useMemo(() => {
    const dueMap = new Map<string, ScheduledDue>();
    for (const d of schedule) {
      dueMap.set(`${d.chit_category}:${d.due_id}`, d);
    }
    const paymentRecords: CumulativePaymentRecordInput[] = details.payments
      .map((p, idx): CumulativePaymentRecordInput | null => {
        const isFixed = p.fixed_due_id != null;
        const dueId = isFixed ? Number(p.fixed_due_id) : Number(p.member_due_id);
        const category = isFixed ? ('FIXED' as const) : ('BID' as const);
        const matchedDue = dueMap.get(`${category}:${dueId}`);
        if (!matchedDue) return null;
        return {
          id: idx + 1,
          chit_category: category,
          due_id: dueId,
          due_year_month: matchedDue.due_date.slice(0, 7),
          month_number: matchedDue.month_number,
          group_name: matchedDue.group_name,
          payment_date: p.payment_date,
          amount_paise: p.amount_paise,
          payment_method: p.payment_method,
          payment_status: p.payment_status,
          receipt_number: p.receipt_number ?? null,
        };
      })
      .filter((x): x is CumulativePaymentRecordInput => x !== null);

    return computeCumulativeMonthlyStatement({
      customerCode: details.customer.customer_code,
      selectedMonth: month,
      dues: schedule,
      payments: paymentRecords,
    });
  }, [details.customer.customer_code, details.payments, month, schedule]);

  useEffect(() => {
    const custId = details.customer.id;
    if (!custId || custId <= 0) {
      setRemoteStatement(null);
      return;
    }
    let active = true;
    void getCumulativeMonthlyStatement(custId, month)
      .then((res) => {
        if (active) setRemoteStatement(res);
      })
      .catch(() => {
        if (active) setRemoteStatement(null);
      });
    return () => {
      active = false;
    };
  }, [details.customer.id, month, schedule]);

  const activeStatement =
    remoteStatement && remoteStatement.selectedMonth === month ? remoteStatement : localStatement;
  const { summary, carriedForwardMonths } = activeStatement;

  const hasStatementData = rows.length > 0 || carriedForwardMonths.length > 0;
  const waTotalPaise =
    summary.totalAmountDuePaise > 0 ? summary.totalAmountDuePaise : summary.currentMonthBillPaise;
  const waGroups = [
    ...carriedForwardMonths.flatMap((m) => m.dues.map((d) => d.groupName)),
    ...rows.map((d) => d.group_name),
  ];
  const monthlyWa = buildMonthlyBillWhatsAppLink({
    customerName: details.customer.full_name,
    customerMobile: details.customer.mobile,
    month,
    totalPaise: waTotalPaise,
    paidPaise: summary.currentMonthPaidPaise,
    remainingPaise: summary.closingPendingPaise,
    openingPendingPaise: summary.openingPendingPaise,
    groupNames: waGroups,
  });

  const handleDownloadStatementPdf = async () => {
    if (downloadingPdf) return;
    setDownloadingPdf(true);
    setActionError(null);
    try {
      let payload: MonthlyStatementPdfPayload;
      if (details.customer.id && details.customer.id > 0) {
        payload = await getCumulativeMonthlyStatement(details.customer.id, month);
      } else {
        payload = {
          customer: {
            id: 0,
            customer_code: details.customer.customer_code,
            full_name: details.customer.full_name,
            mobile: details.customer.mobile,
          },
          company: {
            company_name: 'Alai Amman Chit Fund',
            address: details.contact?.address || '',
            phone: details.contact?.phone || '',
          },
          ...localStatement,
        };
      }
      const { downloadMonthlyStatementPdf } = await import('@/lib/pdfGenerator');
      downloadMonthlyStatementPdf(payload);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : t('Failed to generate cumulative monthly receipt PDF.'),
      );
    } finally {
      setDownloadingPdf(false);
    }
  };

  return <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
    <div className="flex items-center flex-wrap gap-3 justify-between p-4">
      <label className="flex flex-wrap items-center gap-3 font-semibold">{t('Payment month')}
        <select className="bg-blue-50 text-blue-900 rounded-lg p-2 border border-blue-200"
          value={month} onChange={e => { setMonth(e.target.value); setFilter('ALL'); setActionError(null); }}>
          {months.map(m => <option key={m} value={m}>
            {new Date(m + '-01T12:00:00').toLocaleDateString(isTamil() ? 'ta-IN' : 'en-IN', { month: 'long', year: 'numeric' })}
          </option>)}
        </select>
      </label>
      {canDownload && (
        <div className="inline-flex flex-wrap items-center gap-1.5 shrink-0">
          <Button
            variant="primary"
            disabled={!hasStatementData || downloadingPdf}
            loading={downloadingPdf}
            icon={<FileText size={16} />}
            title={t('Download Cumulative Monthly Receipt PDF')}
            onClick={() => void handleDownloadStatementPdf()}
          >
            {t('Download Receipt')}
          </Button>
          <Button
            variant="secondary"
            disabled={!rows.length}
            icon={<Download size={16}/>}
            onClick={() => {
              void downloadMonthlyCustomerBillImage(details, schedule, month);
            }}
          >
            {t('Download Monthly Bill')}
          </Button>
          <WhatsAppShareButton
            result={monthlyWa}
            disabled={!hasStatementData}
            title={t('Share Monthly Receipt via WhatsApp')}
            onError={(msg) => setActionError(msg)}
            onSuccess={() => setActionError(null)}
            successNotice={t('WhatsApp opened. Please manually attach the downloaded monthly receipt and send.')}
          />
        </div>
      )}
      <PaymentStatusFilter value={filter} onChange={setFilter}/>
    </div>
    {actionError && <div className="px-4 pb-3"><ErrorBanner message={actionError} onRetry={() => setActionError(null)} /></div>}
    <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 bg-slate-50 border-y border-slate-200 p-4 text-sm">
      <div>
        <span className="text-slate-600 text-xs">{t('Previous Pending')}</span>
        <strong className={`block text-base tabular-nums ${summary.openingPendingPaise > 0 ? 'text-amber-700' : 'text-slate-700'}`}>
          {formatINR(summary.openingPendingPaise)}
        </strong>
      </div>
      <div>
        <span className="text-slate-600 text-xs">{t('Current Month Bill')}</span>
        <strong className="block text-base tabular-nums text-slate-900">{formatINR(summary.currentMonthBillPaise)}</strong>
      </div>
      <div>
        <span className="text-slate-600 text-xs">{t('Total Amount Due')}</span>
        <strong className="block text-base tabular-nums text-slate-900">{formatINR(summary.totalAmountDuePaise)}</strong>
      </div>
      <div>
        <span className="text-slate-600 text-xs">{t('Paid')}</span>
        <strong className="block text-base tabular-nums text-emerald-700">{formatINR(summary.currentMonthPaidPaise)}</strong>
      </div>
      <div className="col-span-2 sm:col-span-1 text-blue-900">
        <span className="text-xs font-medium">{t('Total to pay')} · {t('All chits')}</span>
        <strong className="block text-lg tabular-nums">{formatINR(summary.closingPendingPaise)}</strong>
      </div>
    </div>
    {carriedForwardMonths.length > 0 && (
      <div className="px-4 py-2.5 bg-amber-50/70 border-b border-amber-200/70 text-xs text-amber-950 flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-semibold">{t('Previous unpaid dues carried forward')}:</span>
          {carriedForwardMonths.map((prev) => (
            <span
              key={prev.yearMonth}
              className="inline-flex items-center gap-1 rounded bg-white border border-amber-300/70 px-2 py-0.5 text-[11px] font-medium text-amber-900 tabular-nums"
            >
              {prev.monthLabel}: {formatINR(prev.pendingPaise)}
            </span>
          ))}
        </div>
        <span className="text-[11px] text-amber-800">
          {t('Included in Total Amount Due')}
        </span>
      </div>
    )}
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
      <div className="sm:text-right min-w-40 flex flex-col sm:items-end gap-1.5">
        {d.status === 'UNPAID' && <strong className="block">{formatINR(d.balance_paise)}</strong>}
        <PaymentLabel status={d.status} balance={d.balance_paise}/>
        {canDownload && d.receipt_id && d.amount_paid_paise > 0 && (
          <ReceiptWhatsAppActions
            compact
            receiptId={d.receipt_id}
            memberNumber={d.membership_code}
            customerName={d.slot_holder_name || details.customer.full_name}
            customerMobile={details.customer.mobile}
            amountPaise={d.amount_paid_paise}
            paymentDate={d.paid_date || d.due_date}
            receiptNumber={d.receipt_number}
            groupName={d.group_name}
            monthNumber={d.month_number}
            transactionRef={d.transaction_ref}
            onError={(msg) => setActionError(msg)}
            onSuccess={() => setActionError(null)}
          />
        )}
      </div>
    </div>)}
    {!visible.length && <p className="p-4 text-slate-600">{t(rows.length ? 'No payment records match your filters.' : 'No installments this month')}</p>}
  </section>;
}
