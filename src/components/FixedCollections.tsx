import { BillButton } from '@/components/BillButton';
import { installmentStatus, PaymentLabel, type PaymentFilter } from './PaymentStatusFilter';
import { useEffect, useState } from 'react';
import { CheckCircle2, ChevronLeft, ChevronRight, Download, MessageCircle, ReceiptText, Share2 } from 'lucide-react';
import { businessNow, formatDateDDMMYYYY } from '@shared/businessDate';
import { isDemoContactMobile, reminder, whatsappNumber } from '@shared/reminders';
import { formatINR } from '@shared/money';
import { api } from '@/lib/api';
import { isTamil, t } from '@/lib/language';
import { getInstallmentReceipt } from '@/lib/installmentReceipt';
import { createReceiptDocument } from '@/lib/pdfGenerator';
import { localReceipt } from '@/lib/localPdf';
import { useAuth } from '@/context/AuthContext';
import type { FixedMembershipRow as Member } from '@/pages/FixedChitPage';
import { Button, ErrorBanner, InputField, Modal, SelectField } from './ui/Primitives';

type Due = {
  id: number;
  fixed_customer_id: number;
  month_number: number;
  due_date: string;
  balance_paise: number;
  amount_paid_paise: number;
  awaiting_verification: number;
  receipt_id: number | null;
  receipt_number: string | null;
  receipt_amount: number | null;
  paid_date: string | null;
};
type Target = { member: Member; due: Due };
type Props = {
  group: { id: number; group_name: string; group_code: string; status: string };
  members: Member[];
  month: number;
  setMonth: (month: number) => void;
  filter: PaymentFilter;
  details: (id: number) => void;
  refresh: () => Promise<void>;
};

export function paymentStatus(due?: { balance_paise: number; amount_paid_paise?: number }) {
  return due ? installmentStatus(due.balance_paise, due.amount_paid_paise ?? 0) : null;
}

export function groupedCollections<M extends { id: number; customer_id: number }, D extends {
  fixed_customer_id: number; month_number: number; balance_paise: number; amount_paid_paise: number;
}>(members: M[], dues: D[], month: number) {
  const selected = new Map(dues.filter(d => d.month_number === month).map(d => [d.fixed_customer_id, d]));
  const groups = new Map<number, { member: M; due: D | undefined }[]>();
  for (const member of members) {
    const entries = groups.get(member.customer_id) ?? [];
    entries.push({ member, due: selected.get(member.id) });
    groups.set(member.customer_id, entries);
  }
  return Array.from(groups.values(), entries => {
    const balance = entries.reduce((sum, e) => sum + Math.max(0, e.due?.balance_paise ?? 0), 0);
    const paid = entries.reduce((sum, e) => sum + (e.due?.amount_paid_paise ?? 0), 0);
    return { entries, balance, paid, status: entries.some(e => e.due) ? installmentStatus(balance, paid) : null };
  });
}

export function defaultCollectionMonth(start: string, today = businessNow().date) {
  const index = (s: string) => Number(s.slice(0, 4)) * 12 + Number(s.slice(5, 7));
  return Math.max(1, Math.min(20, index(today) - index(start) + 1));
}

const dateLabel = (date: string) => formatDateDDMMYYYY(date);
const waClass = 'inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-sm font-semibold px-3 min-h-10';

export function FixedCollections({ group, members, month, setMonth, filter, details, refresh }: Props) {
  const { hasPermission } = useAuth();
  const canPay = hasPermission('payments.record');
  const canReceipt = hasPermission('receipts.view');
  const [dues, setDues] = useState<Due[]>();
  const [version, reload] = useState(0);
  const [error, setError] = useState('');
  const [pay, setPay] = useState<Target & { key: string }>();
  const [payAmountRupees, setPayAmountRupees] = useState('');
  const [method, setMethod] = useState('UPI');
  const [date, setDate] = useState('');
  const [ref, setRef] = useState('');
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<Target>();
  const [receipt, setReceipt] = useState<{ target: Target; file: File; url: string }>();
  const [opening, setOpening] = useState<number>();
  const today = businessNow().date;

  useEffect(() => {
    let active = true;
    api.get<{ dues: Due[] }>(`/api/fixed-chit/groups/${group.id}/dues`)
      .then(res => { if (active) setDues(res.dues); })
      .catch(err => { if (active) setError(err.message); });
    return () => { active = false; };
  }, [group.id, version]);

  async function record(e: React.FormEvent) {
    e.preventDefault();
    if (!pay || busy) return;

    const { due, member } = pay;
    const amountPaise = Math.round(Number(payAmountRupees) * 100);
    if (!Number.isFinite(amountPaise) || amountPaise <= 0) {
      setError(t('Please enter a valid payment amount.'));
      return;
    }
    if (amountPaise > due.balance_paise) {
      setError(`${t('Payment amount exceeds remaining pending balance')} (${formatINR(due.balance_paise)}).`);
      return;
    }

    setBusy(true);
    setError('');
    try {
      const result = await api.post<{ receipt: { id: number; receipt_number: string } }>('/api/payments', {
        chitCategory: 'FIXED',
        dueId: due.id,
        amountPaise,
        paymentDate: date,
        paymentMethod: method,
        paymentStatus: 'COMPLETED',
        transactionRef: ref.trim() || null,
        idempotencyKey: pay.key,
        settleFixedBalance: amountPaise === due.balance_paise,
      });
      const updated = {
        ...due,
        balance_paise: due.balance_paise - amountPaise,
        amount_paid_paise: due.amount_paid_paise + amountPaise,
        receipt_id: result.receipt.id,
        receipt_number: result.receipt.receipt_number,
        receipt_amount: amountPaise,
        paid_date: date,
      };
      setDues(rows => rows?.map(row => row.id === due.id ? updated : row));
      setSaved({ member, due: updated });
      setPay(undefined);
      void refresh().catch(err => setError(err.message));
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function openReceipt(target: Target) {
    const { due, member } = target;
    if (!due.receipt_id || opening || !canReceipt) return;
    setOpening(due.id);
    setError('');
    try {
      const data = await getInstallmentReceipt(due.receipt_id, { memberNumber: member.membership_code, groupCode: group.group_code });
      if (data.status !== 'COMPLETED' || data.customerCode !== member.customer_code || data.monthNumber !== due.month_number)
        throw new Error(t('Check the latest receipt before sharing.'));
      const doc = isTamil() || /[\u0B80-\u0BFF]/.test(JSON.stringify(data)) ? localReceipt(data, false) : createReceiptDocument(data);
      const file = new File([doc.output('blob')], data.receiptNumber + '.pdf', { type: 'application/pdf' });
      const phone = whatsappNumber(data.customerMobile || '');
      const text = [data.companyName, t('Payment Receipt') + ' ' + data.receiptNumber,
        data.customerName, group.group_name + ' · ' + member.membership_code + ' · ' + t('Month') + ' ' + data.monthNumber,
        t('Amount Paid') + ' ' + formatINR(data.amountPaise), t('Payment Date') + ' ' + dateLabel(due.paid_date || data.issuedDate),
        t(data.paymentMethod.replaceAll('_', ' '))].join('\n');
      setReceipt({ target, file, url: phone ? 'https://wa.me/' + phone + '?text=' + encodeURIComponent(text) : '' });
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setOpening(undefined);
    }
  }

  function receiptButton(target: Target) {
    return canReceipt && target.due.receipt_id ? (
      <Button variant="secondary" icon={<ReceiptText size={17}/>} disabled={!!opening}
        loading={opening === target.due.id} onClick={() => openReceipt(target)}>
        {t('Send receipt')}
      </Button>
    ) : null;
  }

  const imported = members.some(m => m.source_month_number != null);
  const rows = groupedCollections(members.filter(m => !m.source_month_number || m.source_month_number === month ||
    dues?.some(d => d.fixed_customer_id === m.id && d.month_number === month)), dues ?? [], month).filter(row => filter === 'ALL' || filter === row.status);
  const canShare = receipt && navigator.canShare?.({ files: [receipt.file] });
  const changeMonth = (n: number) => { setSaved(undefined); setMonth(n); };
  const close = () => {
    if (busy) return;
    if (error) reload(n => n + 1);
    setPay(undefined); setReceipt(undefined); setError('');
  };
  return (
    <div>
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 px-4 py-3 border-b border-slate-200">
        <label htmlFor="collect-month" className="font-semibold text-sm">{t('Payment month')}{members.some(m => m.source_month_number === month) && ' / ' + t('November') + ' 2026'}</label>
        <div className="flex items-center gap-2 w-full sm:w-auto">
          <Button variant="secondary" aria-label={t('Previous month')} disabled={month === 1 || (imported && !members.some(m => m.source_month_number === month - 1) && !dues?.some(d => d.month_number === month - 1))} onClick={() => changeMonth(month - 1)}><ChevronLeft size={18}/></Button>
          <select id="collect-month" value={month} onChange={e => changeMonth(Number(e.target.value))}
            className="min-w-0 flex-1 sm:flex-initial min-h-10 rounded-lg border border-blue-300 text-blue-900 bg-blue-50 px-2.5 py-2 text-sm font-bold">
            {Array.from({ length: 20 }, (_, i) => {
              const date = dues?.find(d => d.month_number === i + 1)?.due_date;
              if (imported && !date && !members.some(m => m.source_month_number === i + 1)) return null;
              return <option key={i} value={i + 1}>{t('Month')} {i + 1}{date && ' · ' + dateLabel(date)}</option>;
            })}
          </select>
          <Button variant="secondary" aria-label={t('Next month')} disabled={month === 20 || (imported && !members.some(m => m.source_month_number === month + 1) && !dues?.some(d => d.month_number === month + 1))} onClick={() => changeMonth(month + 1)}><ChevronRight size={18}/></Button>
        </div>
      </div>
      {error && !pay && !receipt && <ErrorBanner message={error} onRetry={close}/>}
      {saved && <div role="status" className="flex flex-wrap items-center gap-2 bg-emerald-50 text-emerald-800 text-sm p-3">
        <CheckCircle2 size={18}/>
        <span>
          {saved.member.customer_name} · {formatINR(saved.due.receipt_amount!)} {t('Paid')}
          {saved.due.balance_paise > 0 && (
            <strong className="ml-2 text-amber-800">
              · {t('Pending')}: {formatINR(saved.due.balance_paise)}
            </strong>
          )}
        </span>
        {filter !== 'ALL' && filter !== 'PAID' && receiptButton(saved)}
        <button className="ml-auto underline" onClick={() => setSaved(undefined)}>{t('Dismiss')}</button>
      </div>}
      {!dues ? !error && <div className="p-4">{t('Loading...')}</div> : !rows.length ?
        <p className="p-4 text-sm">{t('No members match your filters in this group')}</p> :
        rows.map(({ entries, balance, paid, status }) => {
          const first = entries[0].member;
          const multiple = entries.length > 1;
          const sourceAmount = entries.reduce((total,e) => total + (e.member.source_month_number === month ? e.member.source_installment_paise ?? 0 : 0), 0);
          const split = entries.map(({ member, due }) => {
            const state = paymentStatus(due);
            const paid = state === 'PAID';
            const active = member.membership_status === 'ACTIVE' && group.status === 'ACTIVE';
            const link = due && reminder({ ...due, ...member, customer_mobile: member.customer_mobile || '' }, isTamil()).url;
            return (
              <div key={member.id} className="flex items-center gap-x-5 gap-y-3 flex-wrap p-4 border-b border-slate-100 hover:bg-slate-50">
                <div className="flex-1 min-w-40">
                  {!multiple && <button className="font-bold text-blue-900 text-left hover:underline" onClick={() => details(member.id)}>{member.customer_name}</button>}
                  <div className="text-sm text-slate-600">{!multiple && (member.customer_mobile || t('Not Provided')) + ' · '}{member.membership_code}</div>
                  <button className="text-xs text-blue-700 underline" onClick={() => details(member.id)}>{t('View Details')}</button>
                </div>
                {due && state ? <>
                  <div className="min-w-28">
                    <div className="font-bold tabular-nums">{formatINR(due.amount_paid_paise + due.balance_paise)}</div>
                    <PaymentLabel status={state} balance={due.balance_paise}/>
                    {due.amount_paid_paise > 0 && due.balance_paise > 0 && (
                      <div className="text-[11px] text-slate-600 tabular-nums mt-0.5">
                        {t('Paid')}: {formatINR(due.amount_paid_paise)} · {t('Pending')}: <strong className="text-amber-800">{formatINR(due.balance_paise)}</strong>
                      </div>
                    )}
                    {!!due.awaiting_verification && <div className="text-xs">{t('Awaiting verification')}</div>}
                  </div>
                <div className="flex flex-wrap items-center gap-2">
                  {active && !paid && !due.awaiting_verification && <>
                    {canPay && <Button icon={<CheckCircle2 size={17}/>} onClick={() => {
                      setError('');
                      setDate(businessNow().date);
                      setRef('');
                      setPayAmountRupees(String(due.balance_paise / 100));
                      setPay({ member, due, key: 'FIXED-' + due.id + '-' + Date.now() });
                    }}>{due.amount_paid_paise > 0 ? t('Pay Balance / Partial') : t('Record Payment')}</Button>}
                    {link ? <a className={waClass} target="_blank" rel="noopener noreferrer" href={link}>
                      <MessageCircle size={17}/> {t('WhatsApp reminder')}
                    </a> : isDemoContactMobile(member.customer_mobile) ? (
                      <span className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-md bg-slate-100 text-slate-700 text-xs font-medium">
                        <MessageCircle size={15}/> {t('WhatsApp preview only')}
                      </span>
                    ) : <span className="text-xs text-amber-800">{t('Valid 10-digit Indian mobile number required for WhatsApp.')}</span>}
                  </>}
                  {!paid && <BillButton category="FIXED" dueId={due.id}/>}
                  {receiptButton({ member, due })}
                </div>
                </> : member.source_installment_paise && member.source_month_number === month ?
                  <div className="text-right"><strong>{formatINR(member.source_installment_paise)}</strong>
                    <div className="text-sm text-amber-800">{t('Payment not confirmed')}</div></div>
                  : <span>{member.source_month_number ? t('No bill') : t(member.membership_status)}</span>}
              </div>
            );
          });
          if (!multiple) return split[0];
          return <details key={'customer-' + first.customer_id} className="border-b border-slate-200">
            <summary className="p-4 cursor-pointer hover:bg-slate-50 text-blue-900">
              <span className="inline-flex w-[90%] sm:w-[94%] flex-wrap items-center justify-between gap-3 align-middle">
                <span className="flex flex-col min-w-0"><strong className="break-words">{first.customer_name}</strong>
                  <span className="text-xs text-slate-600">{first.customer_mobile} · {entries.length} {t('Memberships')}</span>
                </span>
                {!status && sourceAmount > 0 && <strong>{formatINR(sourceAmount)}</strong>}
                {status && <span><strong className="block">{formatINR(paid + balance)}</strong>
                  <PaymentLabel status={status} balance={balance}/>
                </span>}
                <span className="text-sm font-semibold underline">{t('View split-up')}</span>
              </span>
            </summary>
            <div className="ml-2.5 sm:ml-6 border-l-2 border-blue-200 bg-blue-50/40">{split}</div>
          </details>;
        })}
      <Modal open={!!pay} onClose={close} title={t('Record Installment Payment')} size="sm">
        {pay && (() => {
          const enteredPaise = Math.round(Number(payAmountRupees || 0) * 100);
          const remainingAfter = Math.max(0, pay.due.balance_paise - (Number.isFinite(enteredPaise) ? enteredPaise : 0));
          return (
            <form onSubmit={record} className="space-y-4">
              <div className="rounded-xl bg-blue-50 p-4 space-y-1">
                <div className="font-semibold">{pay.member.customer_name} · {group.group_name} · {pay.member.membership_code}</div>
                <div className="text-sm">{t('Month')} {pay.due.month_number} · {dateLabel(pay.due.due_date)}</div>
                <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs pt-1 text-slate-700">
                  <span>{t('Installment')}: <strong>{formatINR(pay.due.amount_paid_paise + pay.due.balance_paise)}</strong></span>
                  {pay.due.amount_paid_paise > 0 && (
                    <span>{t('Already Paid')}: <strong className="text-emerald-700">{formatINR(pay.due.amount_paid_paise)}</strong></span>
                  )}
                </div>
                <div className="text-xl font-bold mt-1 text-blue-950">
                  {t('Pending Balance')}: {formatINR(pay.due.balance_paise)}
                </div>
              </div>
              <div className="space-y-1.5">
                <InputField
                  label={t('Payment Amount (INR)')}
                  type="number"
                  step="1"
                  min="1"
                  max={pay.due.balance_paise / 100}
                  required
                  value={payAmountRupees}
                  onChange={e => { setPayAmountRupees(e.target.value); setError(''); }}
                />
                {Number.isFinite(enteredPaise) && enteredPaise > 0 && enteredPaise < pay.due.balance_paise && (
                  <p className="text-xs font-medium text-amber-800 bg-amber-50 border border-amber-200 rounded-md px-2.5 py-1.5">
                    {t('Partial payment')}: {t('Remaining pending balance for this customer')}{' '}
                    <strong>{formatINR(remainingAfter)}</strong>
                  </p>
                )}
              </div>
              <SelectField label={t('Payment Method')} value={method} onChange={e => setMethod(e.target.value)}>
                {['UPI','CASH','BANK_TRANSFER','CHEQUE','OTHER'].map(m => <option key={m} value={m}>{t(m.replaceAll('_',' '))}</option>)}
              </SelectField>
              <InputField type="date" required label={t('Payment Date')} value={date} onChange={e => setDate(e.target.value)}/>
              <InputField label={t('Transaction reference (optional)')} maxLength={120} value={ref} onChange={e => setRef(e.target.value)}/>
              {error && <ErrorBanner message={error}/>}
              <div className="flex flex-wrap gap-2 justify-end">
                <Button type="button" variant="secondary" disabled={busy} onClick={close}>{t('Cancel')}</Button>
                <Button type="submit" loading={busy} disabled={busy}>{t('Confirm Payment')}</Button>
              </div>
            </form>
          );
        })()}
      </Modal>
      <Modal open={!!receipt} onClose={close} title={t('Send receipt')} size="sm">
        {receipt && <div className="space-y-3">
          <p className="font-semibold">{receipt.target.member.customer_name} · {receipt.target.member.customer_mobile}</p>
          <p>{receipt.target.due.receipt_number} · {t('Month')} {receipt.target.due.month_number} · {formatINR(receipt.target.due.receipt_amount!)}</p>
          {receipt.url ? <a href={receipt.url} className={waClass + ' w-full'} target="_blank" rel="noopener noreferrer"><MessageCircle size={18}/>{t('WhatsApp receipt')}</a>
            : isDemoContactMobile(receipt.target.member.customer_mobile)
              ? <p className="text-xs font-medium px-2.5 py-1.5 rounded bg-slate-100 text-slate-700">{t('External WhatsApp launch unavailable for this contact number. Download receipt PDF below.')}</p>
              : <p>{t('Valid 10-digit Indian mobile number required for WhatsApp.')}</p>}
          <p className="text-sm text-slate-600">{t('WhatsApp opens a text receipt. Tap Send in the chat.')}</p>
          <div className="flex gap-2 flex-wrap">
            {canShare && <Button icon={<Share2 size={16}/>} onClick={async () => {
              try { await navigator.share({ files: [receipt.file] }); }
              catch (err) { if ((err as Error).name !== 'AbortError') setError(t('Download the PDF and attach it in WhatsApp.')); }
            }}>{t('Share PDF')}</Button>}
            <Button variant="secondary" icon={<Download size={16}/>} onClick={() => {
              const a = document.createElement('a');
              a.href = URL.createObjectURL(receipt.file); a.download = receipt.file.name; a.click();
              setTimeout(() => URL.revokeObjectURL(a.href), 30000);
            }}>{t('Download PDF')}</Button>
          </div>
          {!canShare && <p className="text-xs">{t('Download the PDF and attach it in WhatsApp.')}</p>}
          {error && <ErrorBanner message={error}/>}
        </div>}
      </Modal>
    </div>
  );
}
