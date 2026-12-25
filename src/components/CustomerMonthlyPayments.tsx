import { CheckCircle2, ChevronDown, ChevronUp, Download, FileText, Image as ImageIcon, Wallet } from 'lucide-react';
import { Button, ErrorBanner, InputField, Modal, SelectField } from './ui/Primitives';
import { ReceiptWhatsAppActions, WhatsAppShareButton } from '@/components/ReceiptWhatsAppActions';
import { type BillDetails } from '@/lib/customerBill';
import {
  downloadMonthlyCustomerBillImage,
  downloadMonthlyCustomerBillPdf,
} from '@/lib/billImageGenerator';
import { downloadMonthlyStatementImage } from '@/lib/monthlyReceiptImage';
import { getCumulativeMonthlyStatement } from '@/lib/installmentReceipt';
import { api } from '@/lib/api';
import type { MonthlyStatementPdfPayload } from '@/lib/pdfGenerator';
import { useEffect, useMemo, useState } from 'react';
import { businessNow, formatDateDDMMYYYY, shiftYearMonth } from '@shared/businessDate';
import {
  computeCombinedFifoAllocations,
  computeCumulativeMonthlyStatement,
  type CumulativeMonthlyStatementResult,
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

export function CustomerMonthlyPayments({
  schedule,
  canDownload,
  canRecordPayment = false,
  onPaymentRecorded,
  ...details
}: BillDetails & {
  schedule: ScheduledDue[];
  canDownload: boolean;
  canRecordPayment?: boolean;
  onPaymentRecorded?: () => void;
}) {
  const current = businessNow().date.slice(0, 7);
  const previousMonth = shiftYearMonth(current, -1);
  const months = [...new Set([previousMonth, current, ...schedule.map(d => d.due_date.slice(0, 7))])].sort();
  const [month, setMonth] = useState(current);
  const [filter, setFilter] = useState<PaymentFilter>('ALL');
  const [actionError, setActionError] = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);
  const [downloadingImage, setDownloadingImage] = useState(false);
  const [downloadingBill, setDownloadingBill] = useState(false);
  const [downloadingBillPdf, setDownloadingBillPdf] = useState(false);
  const [showPriorDetails, setShowPriorDetails] = useState(false);
  const [remoteStatement, setRemoteStatement] = useState<MonthlyStatementPdfPayload | null>(null);

  // Combined monthly + carried-forward settlement modal state
  const [settleOpen, setSettleOpen] = useState(false);
  const [settleAmountRupees, setSettleAmountRupees] = useState('');
  const [settleMethod, setSettleMethod] = useState<'UPI' | 'CASH' | 'BANK_TRANSFER' | 'CHEQUE' | 'OTHER'>('UPI');
  const [settleDate, setSettleDate] = useState(() => businessNow().date);
  const [settleRef, setSettleRef] = useState('');
  const [settleNotes, setSettleNotes] = useState('');
  const [settleIdemKey, setSettleIdemKey] = useState('');
  const [settleSaving, setSettleSaving] = useState(false);
  const [settleError, setSettleError] = useState<string | null>(null);

  useEffect(() => {
    setMonth(current);
    setFilter('ALL');
    setActionError(null);
    setActionSuccess(null);
    setShowPriorDetails(false);
  }, [details.customer.id, details.customer.customer_code, current]);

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

  const parsedSettlePaise = useMemo(() => {
    const num = Number(settleAmountRupees);
    if (!Number.isFinite(num) || num <= 0) return 0;
    return Math.round(num * 100);
  }, [settleAmountRupees]);

  const settlePreview = useMemo(() => {
    if (!settleOpen || parsedSettlePaise <= 0 || parsedSettlePaise > summary.closingPendingPaise) {
      return null;
    }
    try {
      return computeCombinedFifoAllocations({
        selectedMonth: month,
        dues: schedule,
        paymentAmountPaise: parsedSettlePaise,
      });
    } catch {
      return null;
    }
  }, [settleOpen, parsedSettlePaise, summary.closingPendingPaise, month, schedule]);

  const openSettleModal = () => {
    setSettleError(null);
    setSettleAmountRupees(String(summary.closingPendingPaise / 100));
    setSettleMethod('UPI');
    setSettleDate(businessNow().date);
    setSettleRef('');
    setSettleNotes('');
    setSettleIdemKey(`CMB-${details.customer.id || 0}-${month}-${Date.now()}`);
    setSettleOpen(true);
  };

  const handleSettleCombined = async (e: React.FormEvent) => {
    e.preventDefault();
    const custId = details.customer.id;
    if (!custId || custId <= 0 || settleSaving) return;

    if (parsedSettlePaise <= 0) {
      setSettleError(t('Enter a valid positive payment amount.'));
      return;
    }
    if (parsedSettlePaise > summary.closingPendingPaise) {
      setSettleError(t('Payment amount cannot exceed combined pending balance.'));
      return;
    }

    setSettleSaving(true);
    setSettleError(null);
    try {
      const res = await api.post<{
        totalAllocatedPaise: number;
        remainingPendingPaise: number;
        receipts: Array<{ receipt_number?: string }>;
        allocations: Array<{ dueYearMonth: string; allocatedPaise: number }>;
      }>(`/api/payments/customers/${custId}/settle-combined`, {
        selectedMonth: month,
        amountPaise: parsedSettlePaise,
        paymentMethod: settleMethod,
        paymentDate: settleDate,
        transactionRef: settleRef.trim() || null,
        notes: settleNotes.trim() || null,
        idempotencyKey: settleIdemKey,
      });

      setSettleOpen(false);
      const receiptNums = (res.receipts || [])
        .map((r) => r.receipt_number)
        .filter(Boolean)
        .join(', ');
      setActionSuccess(
        `${t('Payment recorded')}: ${formatINR(res.totalAllocatedPaise)} · ${t('Remaining pending')}: ${formatINR(res.remainingPendingPaise)}${receiptNums ? ` · ${receiptNums}` : ''}`,
      );
      try {
        const refreshed = await getCumulativeMonthlyStatement(custId, month);
        setRemoteStatement(refreshed);
      } catch {
        // Reload triggered via onPaymentRecorded
      }
      onPaymentRecorded?.();
    } catch (err) {
      setSettleError(err instanceof Error ? err.message : t('Failed to record combined payment.'));
    } finally {
      setSettleSaving(false);
    }
  };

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

  const handleDownloadStatementImage = async () => {
    if (downloadingImage) return;
    setDownloadingImage(true);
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
            company_name: 'Alaiamman Chit Fund',
            address: details.contact?.address || '',
            phone: details.contact?.phone || '',
          },
          ...localStatement,
        };
      }
      await downloadMonthlyStatementImage(payload);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : t('Failed to generate cumulative monthly receipt image.'),
      );
    } finally {
      setDownloadingImage(false);
    }
  };

  const resolveStatementOverride = async () => {
    let statementPayload: Pick<
      CumulativeMonthlyStatementResult,
      'carriedForwardMonths' | 'currentMonthItems' | 'summary'
    > & { generatedDate?: string } = activeStatement;
    if (details.customer.id && details.customer.id > 0) {
      statementPayload = await getCumulativeMonthlyStatement(details.customer.id, month);
    }
    return statementPayload;
  };

  const handleDownloadMonthlyBill = async () => {
    if (downloadingBill) return;
    setDownloadingBill(true);
    setActionError(null);
    try {
      const statementPayload = await resolveStatementOverride();
      await downloadMonthlyCustomerBillImage(details, schedule, month, statementPayload);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : t('Failed to generate monthly bill image.'),
      );
    } finally {
      setDownloadingBill(false);
    }
  };

  const handleDownloadMonthlyBillPdf = async () => {
    if (downloadingBillPdf) return;
    setDownloadingBillPdf(true);
    setActionError(null);
    try {
      const statementPayload = await resolveStatementOverride();
      await downloadMonthlyCustomerBillPdf(details, schedule, month, statementPayload);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : t('Failed to generate monthly statement PDF.'),
      );
    } finally {
      setDownloadingBillPdf(false);
    }
  };

  return <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
    <div className="flex flex-col gap-3 p-4 lg:flex-row lg:items-center lg:justify-between min-w-0">
      <div className="flex flex-wrap items-center justify-between gap-3 w-full lg:w-auto min-w-0">
        <label className="flex flex-wrap items-center gap-2 sm:gap-3 font-semibold min-w-0 max-w-full">
          <span>{t('Payment month')}</span>
          <select className="bg-blue-50 text-blue-900 rounded-lg px-2.5 py-2 min-h-11 sm:min-h-10 border border-blue-200 max-w-full"
            value={month} onChange={e => { setMonth(e.target.value); setFilter('ALL'); setActionError(null); }}>
            {months.map(m => <option key={m} value={m}>
              {new Date(m + '-01T12:00:00').toLocaleDateString(isTamil() ? 'ta-IN' : 'en-IN', { month: 'long', year: 'numeric' })}
            </option>)}
          </select>
        </label>
      </div>
      {canDownload && (
        <div
          data-testid="monthly-receipt-actions"
          className="flex flex-wrap items-center gap-2 w-full lg:w-auto min-w-0"
        >
          <Button
            variant="primary"
            disabled={!hasStatementData || downloadingImage}
            loading={downloadingImage}
            icon={<ImageIcon size={16} />}
            title={t('Download Cumulative Monthly Receipt Image (PNG)')}
            className="max-w-full"
            onClick={() => void handleDownloadStatementImage()}
          >
            {t('Download Receipt')}
          </Button>
          <div className="inline-flex flex-wrap items-center gap-2 max-w-full">
            <Button
              variant="secondary"
              disabled={!hasStatementData || downloadingBill}
              loading={downloadingBill}
              icon={<Download size={16}/>}
              title={t('Download Monthly Statement PNG Image')}
              className="max-w-full"
              onClick={() => void handleDownloadMonthlyBill()}
            >
              {t('Download Monthly Bill')}
            </Button>
            <Button
              variant="secondary"
              disabled={!hasStatementData || downloadingBillPdf}
              loading={downloadingBillPdf}
              icon={<FileText size={16}/>}
              title={t('Download Monthly Statement PDF')}
              className="max-w-full"
              onClick={() => void handleDownloadMonthlyBillPdf()}
            >
              {t('Download Statement PDF')}
            </Button>
            <WhatsAppShareButton
              result={monthlyWa}
              disabled={!hasStatementData}
              title={t('Open Customer Chat in WhatsApp')}
              onError={(msg) => setActionError(msg)}
              onSuccess={() => setActionError(null)}
              successNotice={t('WhatsApp chat opened. Please attach the downloaded receipt image manually if needed.')}
            />
          </div>
        </div>
      )}
      <div className="w-full lg:w-auto flex flex-wrap items-center gap-2 min-w-0">
        {canRecordPayment && summary.closingPendingPaise > 0 && Boolean(details.customer.id && details.customer.id > 0) && (
          <Button
            variant="primary"
            icon={<Wallet size={16} />}
            onClick={openSettleModal}
            className="max-w-full"
          >
            {t('Pay / Clear Dues')}
          </Button>
        )}
        <PaymentStatusFilter value={filter} onChange={setFilter}/>
      </div>
    </div>
    {actionError && <div className="px-4 pb-3"><ErrorBanner message={actionError} onRetry={() => setActionError(null)} /></div>}
    {actionSuccess && (
      <div className="mx-4 mb-3 p-3 rounded-lg bg-[#16865C]/10 border border-[#16865C]/30 text-xs text-[#106344] flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span className="font-medium">{actionSuccess}</span>
        </div>
        <button
          type="button"
          onClick={() => setActionSuccess(null)}
          className="font-semibold hover:underline cursor-pointer"
        >
          {t('Dismiss')}
        </button>
      </div>
    )}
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
      <div className="px-4 py-2.5 bg-amber-50/70 border-b border-amber-200/70 text-xs text-amber-950 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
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
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setShowPriorDetails((prev) => !prev)}
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-amber-900 hover:underline cursor-pointer"
            >
              <span>{t(showPriorDetails ? 'Hide breakdown' : 'View breakdown')}</span>
              {showPriorDetails ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            </button>
            <span className="text-[11px] text-amber-800">
              {t('Included in Total Amount Due')}
            </span>
          </div>
        </div>
        {showPriorDetails && (
          <div className="bg-white/90 border border-amber-200 rounded-lg divide-y divide-amber-100">
            {carriedForwardMonths.flatMap((prev) =>
              prev.dues.map((due) => (
                <div
                  key={`${due.chitCategory}-${due.dueId}`}
                  className="px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px]"
                >
                  <div>
                    <strong className="text-[#14243A]">{due.groupName}</strong> · {due.membershipCode} ·{' '}
                    <span>{prev.monthLabel} (M{due.monthNumber} · {due.dueDate})</span>
                  </div>
                  <div className="tabular-nums text-amber-900">
                    {t('Bill')}: {formatINR(due.billedPaise)} · {t('Paid')}: {formatINR(due.paidPaise)} ·{' '}
                    <strong className="text-[#B91C1C]">{t('Pending')}: {formatINR(due.pendingPaise)}</strong>
                  </div>
                </div>
              )),
            )}
          </div>
        )}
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

    <Modal
      open={settleOpen}
      onClose={() => !settleSaving && setSettleOpen(false)}
      title={t('Clear Monthly & Previous Pending Dues')}
      subtitle={`${details.customer.full_name} (${details.customer.customer_code}) · ${activeStatement.selectedMonthLabel}`}
      size="md"
    >
      <form onSubmit={handleSettleCombined} className="space-y-4">
        {settleError && <ErrorBanner message={settleError} onRetry={() => setSettleError(null)} />}

        <div className="p-3 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] text-xs space-y-1.5">
          <div className="flex justify-between">
            <span className="text-[#64748B]">{t('Previous Pending Balance')}:</span>
            <span className="font-semibold text-amber-700 tabular-nums">{formatINR(summary.openingPendingPaise)}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-[#64748B]">{t('Current Month Pending')}:</span>
            <span className="font-semibold text-[#14243A] tabular-nums">{formatINR(summary.currentMonthPendingPaise)}</span>
          </div>
          <div className="pt-1.5 border-t border-slate-200 flex justify-between text-sm">
            <span className="font-bold text-[#14243A]">{t('Combined Total Payable')}:</span>
            <span className="font-bold text-[#B91C1C] tabular-nums">{formatINR(summary.closingPendingPaise)}</span>
          </div>
        </div>

        <div className="space-y-2">
          <InputField
            label={t('Payment Amount (₹)')}
            type="number"
            min="1"
            max={String(summary.closingPendingPaise / 100)}
            step="0.01"
            required
            value={settleAmountRupees}
            onChange={(e) => setSettleAmountRupees(e.target.value)}
          />
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setSettleAmountRupees(String(summary.closingPendingPaise / 100))}
              className="px-2.5 py-1 rounded border border-slate-300 bg-white hover:bg-slate-100 text-[11px] font-semibold cursor-pointer"
            >
              {t('Full Combined')} ({formatINR(summary.closingPendingPaise)})
            </button>
            {summary.openingPendingPaise > 0 && (
              <button
                type="button"
                onClick={() => setSettleAmountRupees(String(summary.openingPendingPaise / 100))}
                className="px-2.5 py-1 rounded border border-amber-300 bg-amber-50 hover:bg-amber-100 text-[11px] font-semibold text-amber-900 cursor-pointer"
              >
                {t('Previous Pending Only')} ({formatINR(summary.openingPendingPaise)})
              </button>
            )}
          </div>
        </div>

        {settlePreview && settlePreview.allocations.length > 0 && (
          <div className="p-3 rounded-lg bg-blue-50/70 border border-blue-200 text-xs space-y-1.5">
            <div className="font-semibold text-[#14243A]">
              {t('Allocation order (oldest pending month first)')}:
            </div>
            <div className="max-h-36 overflow-y-auto space-y-1">
              {settlePreview.allocations.map((a) => (
                <div key={`${a.chitCategory}-${a.dueId}`} className="flex justify-between gap-2 text-[11px]">
                  <span>
                    {a.groupName} · {a.dueYearMonth} (M{a.monthNumber})
                  </span>
                  <span className="font-semibold tabular-nums">
                    {formatINR(a.allocatedPaise)}{' '}
                    <span className="text-[#64748B]">
                      ({a.newStatus === 'PAID' ? t('Cleared') : `${t('Rem')}: ${formatINR(a.remainingDuePaise)}`})
                    </span>
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <SelectField
            label={t('Payment Method')}
            value={settleMethod}
            onChange={(e) => setSettleMethod(e.target.value as typeof settleMethod)}
          >
            <option value="UPI">UPI</option>
            <option value="CASH">{t('Cash')}</option>
            <option value="BANK_TRANSFER">{t('Bank Transfer')}</option>
            <option value="CHEQUE">{t('Cheque')}</option>
            <option value="OTHER">{t('Other')}</option>
          </SelectField>
          <InputField
            label={t('Payment Date')}
            type="date"
            required
            max={businessNow().date}
            value={settleDate}
            onChange={(e) => setSettleDate(e.target.value)}
          />
        </div>

        <InputField
          label={t('Transaction / Receipt Reference (Optional)')}
          value={settleRef}
          onChange={(e) => setSettleRef(e.target.value)}
          placeholder={t('e.g. UPI Ref / Cheque No')}
        />
        <InputField
          label={t('Notes (Optional)')}
          value={settleNotes}
          onChange={(e) => setSettleNotes(e.target.value)}
          placeholder={t('Optional remarks')}
        />

        <div className="flex flex-wrap justify-end gap-2 pt-2">
          <Button type="button" variant="secondary" disabled={settleSaving} onClick={() => setSettleOpen(false)}>
            {t('Cancel')}
          </Button>
          <Button type="submit" variant="primary" loading={settleSaving} icon={<Wallet className="w-4 h-4" />}>
            {t('Confirm Payment')}
          </Button>
        </div>
      </form>
    </Modal>
  </section>;
}
