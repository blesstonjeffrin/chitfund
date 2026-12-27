import { businessNow, formatDateDDMMYYYY, shiftYearMonth } from '@shared/businessDate';
import { BillButton } from '@/components/BillButton';
import { receiptPayload } from '@/lib/installmentReceipt';
import { PaymentLabel, installmentStatus } from '@/components/PaymentStatusFilter';
import { t as tr } from '@/lib/language';
import { reminder } from '@shared/reminders';
import { isTamil } from '@/lib/language';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  CreditCard,
  Download,
  Eye,
  Plus,
  Printer,
  RotateCcw,
} from 'lucide-react';
import { api } from '@/lib/api';
import {
  Button,
  Card,
  CurrencyText,
  DataTable,
  ErrorBanner,
  InputField,
  Modal,
  SelectField,
  Tabs,
  statusBadge,
  type ColumnDef,
} from '@/components/ui/Primitives';
import { useAuth } from '@/context/AuthContext';
import { formatINR } from '@shared/money';
import { type CustomerMonthSlotSummary, type HistoryRow } from '@/lib/pdfGenerator';
import { buildReferenceBillFromReceiptPayload, downloadBillReceiptImage } from '@/lib/billImageGenerator';
import { formatSharedGroupName } from '@shared/sharedMembership';
import { ReceiptWhatsAppActions, WhatsAppShareButton } from '@/components/ReceiptWhatsAppActions';
import { buildMonthlyBillWhatsAppLink } from '@shared/reminders';

import { customerDues, dueKey, type OpenDueRow, type DueOption } from '@/lib/paymentDues';

interface PaymentRow {
  id: number;
  payment_code: string;
  customer_id: number;
  customer_name: string;
  customer_code: string;
  customer_mobile?: string | null;
  chit_category: 'FIXED' | 'BID';
  month_number: number;
  amount_paise: number;
  payment_method: string;
  payment_status: string;
  payment_date: string;
  transaction_ref: string | null;
  group_name: string;
  receipt_id: number | null;
  receipt_number: string | null;
  recorded_by_name: string | null;
}

interface ReceiptListRow {
  id: number;
  receipt_number: string;
  payment_id: number;
  payment_code: string;
  customer_name: string;
  customer_code: string;
  customer_mobile?: string | null;
  chit_category: 'FIXED' | 'BID';
  group_name: string;
  month_number: number;
  amount_paise: number;
  remaining_months: number;
  payment_method: string;
  transaction_ref: string | null;
  issued_date: string;
  payment_status: string;
  is_shared?: boolean;
  share_pct?: number | null;
  holder_share_paise?: number | null;
  shared_total_paise?: number | null;
}

interface ReceiptDetailResponse {
  history?: HistoryRow[];
  receipt: ReceiptListRow & {
    customer_mobile: string;
    customer_address: string;
    membership_code?: string | null;
    group_start_date?: string | null;
    chit_value_paise?: number | null;
    withdrawal_month?: number | null;
    payout_status?: string | null;
    due_date?: string | null;
    customer_month_slots?: CustomerMonthSlotSummary[];
  };
  company: {
    company_name: string;
    company_logo_url: string | null;
    address: string;
    phone: string;
    email: string;
    receipt_footer_note: string;
  };
}

export function PaymentsPage({ onViewReceipt }: { onViewReceipt?: (receiptId: number) => void }) {
  const { hasPermission } = useAuth();
  const [tab, setTab] = useState<'dues' | 'history'>('dues');
  const [openDues, setOpenDues] = useState<OpenDueRow[]>([]);
  const [payments, setPayments] = useState<PaymentRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [statusFilter, setStatusFilter] = useState('ALL');
  const [methodFilter, setMethodFilter] = useState('ALL');
  const [categoryFilter, setCategoryFilter] = useState('ALL');

  // Record Payment Modal
  const [selectedDue, setSelectedDue] = useState<DueOption | null>(null);
  const [amountRupees, setAmountRupees] = useState('');
  const [method, setMethod] = useState<'UPI' | 'CASH' | 'BANK_TRANSFER' | 'CHEQUE' | 'OTHER'>('UPI');
  const [payStatus, setPayStatus] = useState<'COMPLETED' | 'PENDING_VERIFICATION'>('COMPLETED');
  const [payDate, setPayDate] = useState(() => businessNow().date);
  const [txRef, setTxRef] = useState('');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Reversal Modal
  const [reverseId, setReverseId] = useState<number | null>(null);
  const [reverseReason, setReverseReason] = useState('');
  const [reversing, setReversing] = useState(false);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (statusFilter !== 'ALL') qs.set('status', statusFilter);
      if (methodFilter !== 'ALL') qs.set('method', methodFilter);
      if (categoryFilter !== 'ALL') qs.set('category', categoryFilter);

      const [duesRes, payRes] = await Promise.all([
        api.get<{ dues: OpenDueRow[]; directWhatsApp?: boolean }>('/api/payments/dues/open'),
        api.get<{ payments: PaymentRow[] }>(`/api/payments?${qs.toString()}`),
      ]);
      setOpenDues(duesRes.dues);
      setDirect(Boolean(duesRes.directWhatsApp));
      setPayments(payRes.payments);
    } catch (err) {
      setError(err instanceof Error ? err.message : tr("Failed to load payments"));
    } finally {
      setLoading(false);
    }
  }, [statusFilter, methodFilter, categoryFilter]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const openCollectModal = (due: DueOption) => {
    setSelectedDue(due);
    setAmountRupees(String(due.balance_paise / 100));
    setMethod('UPI');
    setPayStatus('COMPLETED');
    setPayDate(businessNow().date);
    setTxRef('');
    setNotes('');
    setFormError(null);
  };

  const handleRecordPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedDue) return;
    setFormError(null);
    setSaving(true);
    try {
      const amountPaise = Math.round(Number(amountRupees) * 100);
      await api.post('/api/payments', {
        chitCategory: selectedDue.chit_category,
        dueId: selectedDue.due_id,
        amountPaise,
        paymentMethod: method,
        paymentStatus: payStatus,
        paymentDate: payDate,
        transactionRef: txRef || null,
        notes: notes || null,
        idempotencyKey: `${selectedDue.chit_category}-${selectedDue.due_id}-${Date.now()}`,
      });
      setSelectedDue(null);
      await loadData();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : tr("Payment failed"));
    } finally {
      setSaving(false);
    }
  };

  const handleVerifyPayment = async (id: number) => {
    try {
      await api.patch(`/api/payments/${id}/verify`);
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : tr("Verification failed"));
    }
  };

  const handleReversePayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reverseId) return;
    setReversing(true);
    try {
      await api.post(`/api/payments/${reverseId}/reverse`, { reason: reverseReason });
      setReverseId(null);
      setReverseReason('');
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : tr("Reversal failed"));
    } finally {
      setReversing(false);
    }
  };

  const [direct, setDirect] = useState(false);
  const [target, setTarget] = useState<OpenDueRow | null>(null);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [notice, setNotice] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const draft = target && reminder(target, isTamil());
  async function send() {
    if (!target || !direct || sending || !confirmed) return;
    setSending(true);
    try {
      await api.post('/api/payments/reminders', { category: target.chit_category, id: target.due_id,
        customer: target.customer_id, balance: target.balance_paise, mobile: target.customer_mobile,
        tamil: isTamil(), consent: confirmed });
      setSent(true);
      setNotice("WhatsApp accepted the reminder.");
      setConfirmed(false);
    } catch (err) { setNotice(err instanceof Error ? err.message : tr("Sending failed")); }
    finally { setSending(false); }
  }
  const [dueSearch, setDueSearch] = useState('');
  const [selections, setSelections] = useState<Record<number, string>>({});
  const rows = useMemo(() => customerDues(openDues, dueSearch, selections), [openDues, dueSearch, selections]);
  const dueCols: ColumnDef<(typeof rows)[number]>[] = [
    {
      key: 'customer',
      header: tr("Customer"),
      sortValue: (r) => r.customer_name,
      render: (r) => (
        <div>
          <div className="font-semibold text-[#182230]">{r.customer_name}</div>
          <div className="text-[11px] text-[#758195]">{r.customer_code}</div>
        </div>
      ),
    },
    {
      key: 'group',
      header: tr("Group & month"),
      render: (r) => r.options.length === 1 ? (
        <span>{r.group_name} {tr("· Month")} {r.month_number}</span>
      ) : (
        <select
          aria-label={`Installment for ${r.customer_name} (${r.customer_code})`}
          className="max-w-64 rounded-md border border-[#CBD5E1] bg-white px-2 py-1.5 text-xs"
          value={dueKey(r)}
          onChange={(e) => {
            const key = e.target.value;
            setSelections((prev) => ({ ...prev, [r.customer_id]: key }));
          }}
        >
          {r.options.map((due) => (
            <option key={dueKey(due)} value={dueKey(due)}>
              {tr("Month")} {due.month_number} · {due.group_name}
              {due.showMembership ? ' · ' + due.membership_code : ''}
            </option>
          ))}
        </select>
      ),
    },
    { key: 'due', header: tr("Due date"), sortValue: (r) => r.due_date, render: (r) => formatDateDDMMYYYY(r.due_date) },
    {
      key: 'bal',
      header: tr("Balance due"),
      align: 'right',
      sortValue: (r) => r.balance_paise,
      render: (r) => <CurrencyText paise={r.balance_paise} className="font-bold text-[#D94B4B]" />,
    },
    { key: 'status', header: tr("Status"), render: (r) => <PaymentLabel status={installmentStatus(r.balance_paise, r.amount_paid_paise)} balance={r.balance_paise}/> },
    {
      key: 'act',
      header: tr("Action"),
      align: 'right',
      render: (r) =>
        hasPermission('payments.record') ? (
          <div className="flex justify-end gap-2">
          <BillButton category={r.chit_category} dueId={r.due_id}/>
                  <Button size="sm" icon={<Plus className="w-3.5 h-3.5" />} onClick={() => openCollectModal(r)}>
            {tr("Collect")}
          </Button>
          <Button size="sm" variant="secondary" disabled={Boolean(r.awaiting_verification)}
            title={r.awaiting_verification ? tr('Check the payment first') : tr('WhatsApp reminder')}
            onClick={() => { setSent(false); setNotice(''); setConfirmed(false); setTarget(r); }}>
            WhatsApp
          </Button>
          </div>
        ) : null,
    },
  ];

  const paymentCols: ColumnDef<PaymentRow>[] = [
    { key: 'code', header: tr("Payment ID"), render: (r) => <span className="font-semibold">{r.payment_code}</span> },
    {
      key: 'customer',
      header: tr("Customer"),
      render: (r) => (
        <div>
          <div className="font-semibold">{r.customer_name}</div>
          <div className="text-[11px] text-[#758195]">{r.group_name || r.chit_category} {tr("· M")}{r.month_number}</div>
        </div>
      ),
    },
    { key: 'date', header: tr("Date"), sortValue: (r) => r.payment_date, render: (r) => formatDateDDMMYYYY(r.payment_date) },
    {
      key: 'method',
      header: tr("Method"),
      render: (r) => (
        <div>
          <span className="font-medium">{tr(r.payment_method.replace('_', ' '))}</span>
          {r.transaction_ref && <div className="text-[10px] text-[#758195]">{r.transaction_ref}</div>}
        </div>
      ),
    },
    {
      key: 'amount',
      header: tr("Amount"),
      align: 'right',
      sortValue: (r) => r.amount_paise,
      render: (r) => <CurrencyText paise={r.amount_paise} className="font-bold text-[#16865C]" />,
    },
    { key: 'status', header: tr("Status"), render: (r) => statusBadge(r.payment_status) },
    {
      key: 'actions',
      header: tr("Actions"),
      align: 'right',
      render: (r) => (
        <div className="inline-flex items-center justify-end gap-1.5 flex-wrap">
          {r.receipt_id && hasPermission('receipts.view') && (
            <ReceiptWhatsAppActions
              compact
              receiptId={r.receipt_id}
              customerName={r.customer_name}
              customerMobile={r.customer_mobile}
              amountPaise={r.amount_paise}
              paymentDate={r.payment_date}
              receiptNumber={r.receipt_number}
              groupName={r.group_name}
              monthNumber={r.month_number}
              transactionRef={r.transaction_ref}
              onError={(msg) => setError(msg)}
            />
          )}
          {r.receipt_id && onViewReceipt && (
            <Button size="sm" variant="ghost" onClick={() => onViewReceipt(r.receipt_id!)}>
              {tr("Receipt")}
            </Button>
          )}
          {r.payment_status === 'PENDING_VERIFICATION' && hasPermission('payments.verify') && (
            <Button
              size="sm"
              variant="secondary"
              icon={<CheckCircle2 className="w-3.5 h-3.5 text-[#16865C]" />}
              onClick={() => handleVerifyPayment(r.id)}
            >
              {tr("Verify")}
            </Button>
          )}
          {r.payment_status !== 'REVERSED' && hasPermission('payments.reverse') && (
            <Button
              size="sm"
              variant="ghost"
              title={tr("Reverse Payment")}
              onClick={() => {
                setReverseId(r.id);
                setReverseReason('');
              }}
            >
              <RotateCcw className="w-3.5 h-3.5 text-[#D94B4B]" />
            </Button>
          )}
        </div>
      ),
    },
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-end empty:hidden gap-3">
        {tab === 'dues' && rows.length === 1 && hasPermission('payments.record') && (
          <Button
            size="sm"
            icon={<CreditCard className="w-4 h-4" />}
            onClick={() => openCollectModal(rows[0])}
          >
            {tr("Record payment")}
          </Button>
        )}
      </div>

      <Card noPadding>
        <div className="px-4 pt-2">
          <Tabs
            active={tab}
            onChange={setTab}
            tabs={[
              { id: 'dues', label: tr("Customers with dues"), count: new Set(openDues.map((due) => due.customer_id)).size },
              { id: 'history', label: tr("Payment History"), count: payments.length },
            ]}
          />
        </div>
        <div className="p-4">
          {tab === 'dues' ? (
            <DataTable
              key="customer-dues"
              rows={rows}
              searchValue={dueSearch}
              onSearchChange={setDueSearch}
              searchPlaceholder={tr("Search name, ID, phone or group")}
              columns={dueCols}
              keyExtractor={(r) => String(r.customer_id)}
              loading={loading}
              error={error}
              onRetry={loadData}
              emptyTitle={dueSearch.trim() ? tr("No matching customers") : tr("No open dues")}
              emptyDescription={dueSearch.trim() ? tr("Try another name, ID, phone or group.") : tr("All installments are settled.")}
            />
          ) : (
            <DataTable
              rows={payments}
              columns={paymentCols}
              keyExtractor={(r) => r.id}
              loading={loading}
              error={error}
              onRetry={loadData}
              filterSlot={
                <>
                  <select
                    value={categoryFilter}
                    onChange={(e) => setCategoryFilter(e.target.value)}
                    className="px-2.5 py-1.5 text-xs bg-white border border-[#CBD5E1] rounded-md"
                  >
                    <option value="ALL">{tr("All Types")}</option>
                    <option value="FIXED">{tr("Fixed Chit")}</option>
                    <option value="BID">{tr("Bid Chit")}</option>
                  </select>
                  <select
                    value={methodFilter}
                    onChange={(e) => setMethodFilter(e.target.value)}
                    className="px-2.5 py-1.5 text-xs bg-white border border-[#CBD5E1] rounded-md"
                  >
                    <option value="ALL">{tr("All Methods")}</option>
                    <option value="CASH">{tr("Cash")}</option>
                    <option value="UPI">UPI</option>
                    <option value="BANK_TRANSFER">{tr("Bank Transfer")}</option>
                    <option value="CHEQUE">{tr("Cheque")}</option>
                  </select>
                  <select
                    value={statusFilter}
                    onChange={(e) => setStatusFilter(e.target.value)}
                    className="px-2.5 py-1.5 text-xs bg-white border border-[#CBD5E1] rounded-md"
                  >
                    <option value="ALL">{tr("Transaction status")}</option>
                    <option value="COMPLETED">{tr("Completed")}</option>
                    <option value="PENDING_VERIFICATION">{tr("Pending Verification")}</option>
                    <option value="REVERSED">{tr("Reversed")}</option>
                  </select>
                </>
              }
              emptyTitle={tr("No payments recorded")}
            />
          )}
        </div>
      </Card>

      <Modal open={!!target} onClose={() => { if (!sending) setTarget(null); }} title={tr("WhatsApp reminder")}>
        {target && draft && <div className="space-y-4 p-5 text-sm">
          <strong>{target.customer_name} · {target.customer_mobile}</strong>
          {!draft.url ? <p role="alert">{tr("Check the customer’s mobile number.")}</p> : <>
            <p className="bg-emerald-50 rounded-lg p-4">{draft.text}</p>
            {direct && !sent ? <>
              <label className="flex gap-2"><input type="checkbox" checked={confirmed} onChange={e=>setConfirmed(e.target.checked)} />
                {tr("Customer agreed to WhatsApp reminders")}
              </label>
              <Button disabled={!confirmed || sending} onClick={send}>{tr("Send via WhatsApp")}</Button>
            </> : direct ? null : <a href={draft.url} target="_blank" rel="noopener noreferrer" className="inline-block rounded-lg bg-emerald-700 px-4 py-2 text-white">
              {tr('Open WhatsApp and tap Send')}
            </a>}
          </>}
          {notice && <p role="status">{tr(notice)}</p>}
        </div>}
      </Modal>
      {/* Collect Payment Modal */}
      <Modal
        open={Boolean(selectedDue)}
        onClose={() => setSelectedDue(null)}
        title={tr("Record payment")}
        subtitle={
          selectedDue
            ? `${selectedDue.customer_name} (${selectedDue.customer_code}) · ${selectedDue.group_name} · ${tr('Month')} ${selectedDue.month_number}${selectedDue.showMembership ? ' · ' + selectedDue.membership_code : ''}`
            : undefined
        }
        size="md"
      >
        {selectedDue && (
          <form onSubmit={handleRecordPayment} className="space-y-4">
            {formError && <ErrorBanner message={formError} />}
            <div className="p-3 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] grid grid-cols-3 gap-2 text-xs">
              <div>
                <span className="text-[#758195]">{tr("Installment")}</span>
                <div className="font-semibold"><CurrencyText paise={selectedDue.installment_paise} /></div>
              </div>
              <div>
                <span className="text-[#758195]">{tr("Already Paid")}</span>
                <div className="font-semibold text-[#16865C]"><CurrencyText paise={selectedDue.amount_paid_paise} /></div>
              </div>
              <div>
                <span className="text-[#758195]">{tr("Open Balance")}</span>
                <div className="font-bold text-[#D94B4B]"><CurrencyText paise={selectedDue.balance_paise} /></div>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
              <InputField
                label={tr("Amount (₹)")}
                type="number"
                step="1"
                min="1"
                max={selectedDue.balance_paise / 100}
                required
                value={amountRupees}
                onChange={(e) => setAmountRupees(e.target.value)}
              />
              <InputField
                label={tr("Payment Date")}
                type="date"
                required
                value={payDate}
                onChange={(e) => setPayDate(e.target.value)}
              />
              <SelectField
                label={tr("Payment Method")}
                value={method}
                onChange={(e) => setMethod(e.target.value as typeof method)}
              >
                <option value="UPI">UPI</option>
                <option value="CASH">{tr("Cash")}</option>
                <option value="BANK_TRANSFER">{tr("Bank Transfer")}</option>
                <option value="CHEQUE">{tr("Cheque")}</option>
                <option value="OTHER">{tr("Other")}</option>
              </SelectField>
              <SelectField
                label={tr("Transaction status")}
                value={payStatus}
                onChange={(e) => setPayStatus(e.target.value as typeof payStatus)}
              >
                <option value="COMPLETED">{tr("Paid · Issue receipt")}</option>
                <option value="PENDING_VERIFICATION">{tr("Waiting for verification")}</option>
              </SelectField>
            </div>

            <InputField
              label={tr("Transaction Reference")}
              value={txRef}
              onChange={(e) => setTxRef(e.target.value)}
              placeholder={tr("UTR, UPI reference or cheque number")}
            />
            <InputField
              label={tr("Notes (Optional)")}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder={tr("Additional remarks")}
            />
            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="secondary" onClick={() => setSelectedDue(null)}>
                {tr("Cancel")}
              </Button>
              <Button type="submit" icon={<CheckCircle2 size={16} />} loading={saving}>
                {tr("Confirm Payment")}
              </Button>
            </div>
          </form>
        )}
      </Modal>

      {/* Reversal Modal */}
      <Modal
        open={Boolean(reverseId)}
        onClose={() => setReverseId(null)}
        title={tr("Reverse payment")}
        subtitle={tr("This adds the amount back to the unpaid balance. The reversal is recorded.")}
        size="sm"
      >
        <form onSubmit={handleReversePayment} className="space-y-3.5">
          <InputField
            label={tr("Reason for Reversal")}
            required
            minLength={5}
            value={reverseReason}
            onChange={(e) => setReverseReason(e.target.value)}
            placeholder={tr("e.g. Cheque dishonored / Duplicate entry")}
          />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setReverseId(null)}>
              {tr("Cancel")}
            </Button>
            <Button type="submit" icon={<RotateCcw size={16} />} variant="danger" loading={reversing}>
              {tr("Confirm Reversal")}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

// ==========================================
// RECEIPTS PAGE
// ==========================================
export function ReceiptsPage({ initialReceiptId }: { initialReceiptId?: number | null }) {
  const { hasPermission } = useAuth();
  const [section, setSection] = useState<'bills' | 'receipts'>('receipts');
  const [billMonth, setBillMonth] = useState(() => shiftYearMonth(businessNow().date.slice(0, 7), -1));
  const [dues, setDues] = useState<OpenDueRow[]>([]);
  const [receipts, setReceipts] = useState<ReceiptListRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [detail, setDetail] = useState<ReceiptDetailResponse | null>(null);

  const loadReceipts = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      if (section === 'bills') {
        const result = await api.get<{ dues: OpenDueRow[] }>('/api/payments/dues/open');
        setDues(result.dues);
        return;
      }
      const res = await api.get<{ receipts: ReceiptListRow[] }>(
        `/api/payments/receipts?search=${encodeURIComponent(search)}`,
      );
      setReceipts(res.receipts);
    } catch (err) {
      setError(err instanceof Error ? err.message : tr("Failed to load receipts"));
    } finally {
      setLoading(false);
    }
  }, [search, section]);

  useEffect(() => {
    void loadReceipts();
  }, [loadReceipts]);

  const openReceipt = useCallback(async (id: number) => {
    try {
      const res = await api.get<ReceiptDetailResponse>(`/api/payments/receipts/${id}`);
      setDetail(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : tr("Failed to load receipt"));
    }
  }, []);

  useEffect(() => {
    if (initialReceiptId) void openReceipt(initialReceiptId);
  }, [initialReceiptId, openReceipt]);

  const handleDownloadImage = (d: ReceiptDetailResponse) => {
    void downloadBillReceiptImage(receiptPayload(d));
  };

  return (
    <div className="space-y-5">

      {hasPermission('payments.view') && <Tabs
        tabs={[{ id: 'receipts', label: tr('Payment receipts') }, { id: 'bills', label: tr('Monthly bills') }]}
        active={section} onChange={id => { setSearch(''); setSection(id as 'bills' | 'receipts'); }}
      />}
      {section === 'bills' ? <DataTable key="monthly-bills"
        rows={dues.filter(d => d.due_date.startsWith(billMonth) && d.balance_paise > 0)}
        keyExtractor={dueKey} loading={loading} error={error} onRetry={loadReceipts}
        searchPlaceholder={tr('Search by customer or group')}
        filterSlot={<InputField type="month" label={tr('Payment month')} required value={billMonth}
          onChange={e => setBillMonth(e.target.value || shiftYearMonth(businessNow().date.slice(0, 7), -1))}/>}
        columns={[
          { key: 'customer', header: tr('Customer'), render: d => d.customer_name },
          { key: 'group', header: tr('Chit Group'), render: d => d.group_name + ' / ' + d.membership_code },
          { key: 'month', header: tr('Month'), render: d => d.month_number },
          { key: 'status', header: tr('Status'), render: () => statusBadge('UNPAID') },
          { key: 'balance', header: tr('This month'), render: d => <CurrencyText paise={d.balance_paise}/> },
          {
            key: 'bill',
            header: tr('Bill'),
            render: (d) => (
              <div className="inline-flex items-center gap-1.5 flex-nowrap">
                <BillButton category={d.chit_category} dueId={d.due_id} />
                {hasPermission('receipts.view') && (
                  <WhatsAppShareButton
                    compact
                    result={buildMonthlyBillWhatsAppLink({
                      customerName: d.customer_name,
                      customerMobile: d.customer_mobile,
                      month: d.due_date.slice(0, 7),
                      totalPaise: d.installment_paise,
                      paidPaise: d.amount_paid_paise,
                      remainingPaise: d.balance_paise,
                      groupNames: [d.group_name],
                    })}
                    title={tr('Share Monthly Receipt via WhatsApp')}
                    onError={(msg) => setError(msg)}
                    onSuccess={() => setError(null)}
                  />
                )}
              </div>
            ),
          },
        ]}
        emptyTitle={tr('No unpaid bills this month')}
      /> : <DataTable
        key="receipts" rows={receipts}
        keyExtractor={(r) => r.id}
        loading={loading}
        error={error}
        onRetry={loadReceipts}
        searchValue={search}
        onSearchChange={setSearch}
        searchPlaceholder="Search by receipt #, customer, or group..."
        columns={[
          { key: 'num', header: tr('Receipt #'), render: (r) => <span className="font-semibold text-[#14243A]">{r.receipt_number}</span> },
          { key: 'cust', header: tr("Customer"), render: (r) => `${r.customer_name} (${r.customer_code})` },
          { key: 'grp', header: tr("Chit Group"), render: (r) => `${formatSharedGroupName(r.group_name, r.is_shared)} (${r.chit_category} M${r.month_number})` },
          { key: 'date', header: tr("Date"), render: (r) => formatDateDDMMYYYY(r.issued_date) },
          { key: 'method', header: tr("Method"), render: (r) => tr(r.payment_method.replace('_', ' ')) },
          {
            key: 'amt',
            header: tr("Amount"),
            align: 'right',
            render: (r) => <CurrencyText paise={r.amount_paise} className="font-bold text-[#16865C]" />,
          },
          { key: 'status', header: tr("Status"), render: (r) => statusBadge(r.payment_status) },
          {
            key: 'act',
            header: tr("Actions"),
            align: 'right',
            render: (r) => (
              <div className="inline-flex items-center justify-end gap-1.5 flex-wrap">
                {hasPermission('receipts.view') && (
                  <ReceiptWhatsAppActions
                    compact
                    receiptId={r.id}
                    customerName={r.customer_name}
                    customerMobile={r.customer_mobile}
                    amountPaise={r.amount_paise}
                    paymentDate={r.issued_date}
                    receiptNumber={r.receipt_number}
                    groupName={r.group_name}
                    monthNumber={r.month_number}
                    transactionRef={r.transaction_ref}
                    onError={(msg) => setError(msg)}
                  />
                )}
                <Button size="sm" variant="secondary" icon={<Eye className="w-3.5 h-3.5" />} onClick={() => openReceipt(r.id)}>
                  {tr("View")}
                </Button>
              </div>
            ),
          },
        ]}
        emptyTitle={tr("No receipts generated yet")}
      />}

      {/* Professional Receipt Modal */}
      <Modal
        open={Boolean(detail)}
        onClose={() => setDetail(null)}
        title={detail ? `${tr('Payment Receipt')} — ${detail.receipt.receipt_number}` : ''}
        size="lg"
      >
        {detail && (
          <div className="space-y-4">
            {error && <ErrorBanner message={error} onRetry={() => setError(null)} />}
            <div className="flex flex-wrap justify-end items-center gap-2 no-print">
              <ReceiptWhatsAppActions
                receiptId={detail.receipt.id}
                receiptPayload={receiptPayload(detail)}
                customerName={detail.receipt.customer_name}
                customerMobile={detail.receipt.customer_mobile}
                amountPaise={detail.receipt.amount_paise}
                paymentDate={detail.receipt.issued_date}
                receiptNumber={detail.receipt.receipt_number}
                groupName={detail.receipt.group_name}
                monthNumber={detail.receipt.month_number}
                transactionRef={detail.receipt.transaction_ref}
                onError={(msg) => setError(msg)}
              />
              <Button
                size="sm"
                variant="secondary"
                icon={<Printer className="w-3.5 h-3.5" />}
                onClick={() => window.print()}
              >
                {tr("Print Receipt")}
              </Button>
              <Button
                size="sm"
                variant="secondary"
                icon={<Download className="w-3.5 h-3.5" />}
                onClick={() => handleDownloadImage(detail)}
              >
                {tr("Download Receipt Image")}
              </Button>
            </div>

            {/* Reference Excel-Structure Bill Preview */}
            {(() => {
              const billModel = buildReferenceBillFromReceiptPayload(receiptPayload(detail));
              return (
                <div className="border border-black rounded-sm overflow-x-auto bg-white">
                  <table className="w-full border-collapse text-xs min-w-[780px]">
                    <thead>
                      <tr>
                        <th colSpan={8} className="bg-[#92D050] text-black font-bold text-sm py-2 px-3 border border-black text-center">
                          {billModel.companyBanner}
                        </th>
                        <th colSpan={2} className="bg-[#FFFF00] text-black font-bold text-xs py-2 px-2 border border-black text-center">
                          {billModel.monthBanner}
                        </th>
                      </tr>
                      <tr className="bg-[#DCEEF8] text-black font-bold text-[11px]">
                        <th className="border border-black px-2 py-2 text-center">SL NO</th>
                        <th className="border border-black px-2 py-2 text-left">CUSTOMER NAME</th>
                        <th className="border border-black px-2 py-2 text-center">GROUP</th>
                        <th className="border border-black px-2 py-2 text-center">MONTH</th>
                        <th className="border border-black px-2 py-2 text-center">CHIT</th>
                        <th className="border border-black px-2 py-2 text-center">CHIT MONTH</th>
                        <th className="border border-black px-2 py-2 text-center">BID MONTH</th>
                        <th className="border border-black px-2 py-2 text-center">CHIT TAKEN MONTH</th>
                        <th className="border border-black px-2 py-2 text-center">STATUS</th>
                        <th className="border border-black px-2 py-2 text-right">CHIT AMOUNT</th>
                      </tr>
                    </thead>
                    <tbody>
                      {billModel.rows.map((r) => (
                        <tr
                          key={r.slNo}
                          className={
                            r.isCollected
                              ? 'bg-[#FF0000] text-[#FFFF00] font-bold'
                              : 'bg-white text-black font-semibold'
                          }
                        >
                          <td className="border border-black px-2 py-1.5 text-center">{r.slNo}</td>
                          <td className="border border-black px-2 py-1.5 text-left">{r.customerName}</td>
                          <td className="border border-black px-2 py-1.5 text-center">{r.groupName}</td>
                          <td className="border border-black px-2 py-1.5 text-center">{r.startMonthLabel}</td>
                          <td className="border border-black px-2 py-1.5 text-center">{r.chitLabel}</td>
                          <td className="border border-black px-2 py-1.5 text-center">{r.chitMonth}</td>
                          <td className="border border-black px-2 py-1.5 text-center">{r.bidMonth}</td>
                          <td className="border border-black px-2 py-1.5 text-center">{r.chitTakenMonth}</td>
                          <td className="border border-black px-2 py-1.5 text-center">{r.statusText}</td>
                          <td className="border border-black px-2 py-1.5 text-right tabular-nums">
                            {Math.round(r.amountPaise / 100).toLocaleString('en-IN')}
                          </td>
                        </tr>
                      ))}
                      <tr>
                        <td colSpan={7} className="border border-slate-300 px-2 py-1.5 text-[11px] text-slate-600">
                          <span className="inline-block w-2.5 h-2.5 bg-[#FF0000] border border-black align-middle mr-1" />
                          {tr('Red = Chit Collected / Taken')} ·{' '}
                          <span className="inline-block w-2.5 h-2.5 bg-white border border-black align-middle mx-1" />
                          {tr('White = Not Collected Yet')}
                        </td>
                        <td colSpan={2} className="bg-[#92D050] text-black font-bold border border-black px-2 py-1.5 text-center">
                          {billModel.footerLabel}
                        </td>
                        <td className="bg-[#92D050] text-black font-bold border border-black px-2 py-1.5 text-right tabular-nums">
                          {Math.round(billModel.totalPaise / 100).toLocaleString('en-IN')}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              );
            })()}

            {/* Crisp Financial Document Preview */}
            <div className="border border-[#CBD5E1] rounded-lg overflow-hidden bg-white">
              <div className="bg-[#14243A] text-white p-5 flex flex-col sm:flex-row justify-between gap-4">
                <div className="flex items-start gap-3">
                  {detail.company.company_logo_url ? (
                    <img
                      src={detail.company.company_logo_url}
                      alt={tr("Logo")}
                      className="w-11 h-11 rounded bg-white object-contain p-1"
                    />
                  ) : (
                    <div className="w-11 h-11 rounded bg-[#3676B8] flex items-center justify-center font-bold">
                      AC
                    </div>
                  )}
                  <div>
                    <div className="text-base font-bold">{detail.company.company_name}</div>
                    <div className="text-[11px] text-white/75">{detail.company.address}</div>
                    <div className="text-[11px] text-white/75">
                      {detail.company.phone} · {detail.company.email}
                    </div>
                  </div>
                </div>
                <div className="sm:text-right">
                  <div className="text-xs uppercase tracking-wider text-white/70 font-semibold">
                    {tr(detail.receipt.payment_status === 'REVERSED' ? 'Reversed receipt' : 'Payment Receipt')}
                  </div>
                  <div className="text-sm font-bold mt-0.5">{detail.receipt.receipt_number}</div>
                  <div className="text-[11px] text-white/80">{tr("Date:")} {formatDateDDMMYYYY(detail.receipt.issued_date)}</div>
                </div>
              </div>

              <div className="p-5 space-y-5 text-xs">
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 bg-[#F8FAFC] p-4 rounded-lg border border-[#E2E8F0]">
                  <div>
                    <div className="text-[10px] font-semibold uppercase text-[#758195]">
                      {tr("Received From")}
                    </div>
                    <div className="text-sm font-bold text-[#182230] mt-1">
                      {detail.receipt.customer_name}
                    </div>
                    <div className="text-[#475569] mt-0.5">
                      {tr("Customer ID:")} <strong>{detail.receipt.customer_code}</strong>
                    </div>
                    <div className="text-[#475569]">{tr("Mobile:")} {detail.receipt.customer_mobile}</div>
                  </div>
                  <div>
                    <div className="text-[10px] font-semibold uppercase text-[#758195]">
                      {tr("Chit Details")}
                    </div>
                    <div className="text-sm font-bold text-[#14243A] mt-1">
                      {formatSharedGroupName(detail.receipt.group_name, detail.receipt.is_shared)}
                    </div>
                    <div className="text-[#475569] mt-0.5">
                      {tr("Chit Type:")}{' '}
                      <strong>
                        {detail.receipt.chit_category === 'FIXED' ? tr("Fixed Chit") : tr("Bid Chit")}
                      </strong>
                      {detail.receipt.is_shared && detail.receipt.share_pct != null && (
                        <span>
                          {' '}· {tr('Your Share')}: <strong>{detail.receipt.share_pct}%</strong>
                        </span>
                      )}
                    </div>
                    <div className="text-[#475569]">
                      {tr("Installment Month:")} <strong>{tr("Month")} {detail.receipt.month_number}</strong>
                    </div>
                  </div>
                </div>

                <table className="w-full border border-[#E2E8F0] text-xs">
                  <thead className="bg-[#244A73] text-white">
                    <tr>
                      <th className="px-3 py-2 text-left">{tr("Description")}</th>
                      <th className="px-3 py-2 text-left">{tr("Method")}</th>
                      <th className="px-3 py-2 text-left">{tr("Transaction Ref")}</th>
                      <th className="px-3 py-2 text-right">{tr("Amount Paid")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr>
                      <td className="px-3 py-3">
                        {tr("Chit Installment — Month")} {detail.receipt.month_number} ({formatSharedGroupName(detail.receipt.group_name, detail.receipt.is_shared)})
                        {detail.receipt.is_shared && detail.receipt.share_pct != null && detail.receipt.holder_share_paise != null && (
                          <div className="text-[11px] text-indigo-700 mt-0.5">
                            {tr('Your Share')} ({detail.receipt.share_pct}%): <CurrencyText paise={detail.receipt.holder_share_paise} />
                            {detail.receipt.shared_total_paise != null && (
                              <> / <CurrencyText paise={detail.receipt.shared_total_paise} /></>
                            )}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-3">{tr(detail.receipt.payment_method.replace('_', ' '))}</td>
                      <td className="px-3 py-3">{detail.receipt.transaction_ref || '—'}</td>
                      <td className="px-3 py-3 text-right font-bold text-[#16865C]">
                        <CurrencyText paise={detail.receipt.amount_paise} />
                      </td>
                    </tr>
                  </tbody>
                </table>

                <div className="flex flex-col sm:flex-row justify-between items-start sm:items-end gap-4 pt-2">
                  <div className="max-w-sm text-[11px] text-[#758195]">
                    {detail.company.receipt_footer_note}
                  </div>
                  <div className="w-full sm:w-64 bg-[#F4F6F9] p-3 rounded-lg space-y-1.5">
                    <div className="flex justify-between">
                      <span className="text-[#758195]">{tr("Amount Paid:")}</span>
                      <span className="font-bold text-[#16865C]">
                        <CurrencyText paise={detail.receipt.amount_paise} />
                      </span>
                    </div>
                    <div className="flex justify-between border-t border-[#CBD5E1] pt-1.5">
                      <span className="text-[#758195]">{tr("Remaining months")}</span>
                      <span className="font-bold text-[#182230]">
                        {detail.receipt.remaining_months}
                      </span>
                    </div>
                  </div>
                </div>

                <h4 className="mt-5 mb-2 font-semibold">{tr("Payment history")}</h4>
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-100"><tr><th>{tr("Month")}</th><th>{tr('Receipt #')} / {tr('Status')}</th><th>{tr("Date")}</th><th>{tr("Method")}</th><th>{tr("Amount")}</th></tr></thead>
                  <tbody>{detail.history?.map(row => (
                    <tr key={row.receipt_number ?? row.month_number} className="border-b border-slate-200">
                      <td className="py-2">{row.month_number}</td><td>{row.payment_status === 'UNPAID' ? <strong className="text-red-700">{tr('Unpaid')}</strong> : row.receipt_number || tr('Not billed')}</td>
                      <td>{row.payment_date ? formatDateDDMMYYYY(row.payment_date) : '—'}</td><td>{tr(row.payment_method?.replaceAll('_', ' ') || '—')}</td>
                      <td>{row.payment_status === 'REVERSED' ? tr("Reversed") : row.amount_paise == null ? '—' : <CurrencyText paise={row.amount_paise} />}</td>
                    </tr>
                  ))}</tbody>
                </table>
                <div className="pt-8 flex justify-end">
                  <div className="w-48 border-t border-[#94A3B8] pt-1.5 text-center text-[11px] text-[#758195]">
                    {tr("Authorized Signatory")}
                  </div>
                </div>
              </div>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}
