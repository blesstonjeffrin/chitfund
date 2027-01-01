import { BillButton } from '@/components/BillButton';
import { ReceiptWhatsAppActions } from '@/components/ReceiptWhatsAppActions';
import { PaymentStatusFilter, type PaymentFilter, matchesPaymentStatus } from '@/components/PaymentStatusFilter';
import { t as tr } from '@/lib/language';
import { businessNow, formatDateDDMMYYYY } from '@shared/businessDate';
import { buildInstallmentWhatsAppLink, isDemoContactMobile } from '@shared/reminders';
import { formatSharedGroupName, parseValidFirstSharePct } from '@shared/sharedMembership';
import { formatINR } from '@shared/money';
import React, { useMemo, useState } from 'react';
import {
  AlertCircle,
  CalendarDays,
  Check,
  CircleCheck,
  Clock,
  Copy,
  ExternalLink,
  IndianRupee,
  Layers,
  MessageCircle,
  Phone,
  ReceiptText,
  RotateCcw,
  Search,
  UserRound,
  Wallet,
} from 'lucide-react';
import { api } from '@/lib/api';
import {
  Badge,
  Button,
  Card,
  CurrencyText,
  ErrorBanner,
  InputField,
  Modal,
  SelectField,
} from '@/components/ui/Primitives';
import { useAuth } from '@/context/AuthContext';

export interface SharedHolderAllocation {
  id: number;
  holder_role: 'PRIMARY' | 'SECONDARY';
  customer_id: number;
  customer_name: string;
  customer_code: string;
  customer_mobile?: string;
  slot_holder_name?: string | null;
  share_pct: number;
  allocated_paise: number;
  amount_paid_paise: number;
  balance_paise: number;
}

export interface SharedPayoutAllocation {
  id: number;
  holder_position: 1 | 2;
  customer_id: number;
  customer_name?: string;
  customer_code?: string;
  slot_holder_name?: string | null;
  share_pct: number;
  entitlement_paise: number;
  payout_status?: string;
  payout_date?: string | null;
}

export interface SharedMembershipShareHistoryRow {
  id: number;
  previous_primary_pct: number;
  previous_secondary_pct: number;
  new_primary_pct: number;
  new_secondary_pct: number;
  effective_from_month?: number | null;
  effective_date?: string | null;
  reason?: string | null;
  created_at?: string | null;
}

export interface InstallmentDueItem {
  id: number;
  month_number: number;
  due_date: string;
  installment_paise: number;
  amount_paid_paise: number;
  balance_paise: number;
  status: string;
  // Fixed-specific
  installment_type?: 'BEFORE' | 'AFTER';
  is_withdrawal_month?: number;
  // Bid-specific
  auction_date?: string | null;
  applied_bid_paise?: number;
  individual_dividend_paise?: number;
  is_reserved?: number;
  // Payment/Receipt enrichment
  latest_payment_id?: number | null;
  paid_date?: string | null;
  payment_method?: string | null;
  transaction_ref?: string | null;
  recorded_by_name?: string | null;
  receipt_id?: number | null;
  receipt_number?: string | null;
  holder_allocations?: SharedHolderAllocation[];
}

export interface MemberInstallmentHeaderInfo {
  chitCategory: 'FIXED' | 'BID';
  membershipId?: number;
  customerId?: number;
  customerName: string;
  slotHolderName?: string | null;
  customerCode: string;
  customerMobile: string;
  memberNumber: string;
  groupName: string;
  groupCode: string;
  chitValuePaise: number;
  registrationDate: string;
  totalPayablePaise: number;
  totalPaidPaise: number;
  remainingPaise: number;
  // Fixed-specific
  withdrawalMonth?: number;
  payoutStatus?: 'PENDING' | 'PAID';
  payoutCode?: string | null;
  payoutDate?: string | null;
  // Bid-specific
  slotNumber?: number;
  hasWon?: number;
  wonMonth?: number | null;
  schemeName?: string;
  // Shared Membership metadata
  isShared?: boolean;
  primarySharePct?: number | null;
  secondarySharePct?: number | null;
  secondaryCustomerId?: number | null;
  secondaryCustomerName?: string | null;
  secondaryCustomerCode?: string | null;
  secondaryCustomerMobile?: string | null;
  secondarySlotHolderName?: string | null;
  shareHistory?: SharedMembershipShareHistoryRow[];
  payoutAllocations?: SharedPayoutAllocation[];
}

function getAllocationBalancePaise(alloc: SharedHolderAllocation, dueBalancePaise?: number): number {
  const computed =
    typeof alloc.balance_paise === 'number' && Number.isSafeInteger(alloc.balance_paise)
      ? Math.max(0, alloc.balance_paise)
      : Math.max(0, Number(alloc.allocated_paise) - Number(alloc.amount_paid_paise));
  if (typeof dueBalancePaise === 'number' && Number.isSafeInteger(dueBalancePaise)) {
    return Math.min(Math.max(0, dueBalancePaise), computed);
  }
  return computed;
}

function getEffectiveInstallmentStatus(
  due: InstallmentDueItem,
  today: string,
): 'PAID' | 'PARTIALLY_PAID' | 'PENDING' {
  if (due.status === 'PAID' || due.balance_paise <= 0) return 'PAID';
  if (due.amount_paid_paise > 0 && due.balance_paise > 0) return 'PARTIALLY_PAID';
  return 'PENDING';
}

export function MemberInstallmentManager({
  info,
  dues,
  upcomingMonthsCount = 0,
  canEditSharePct = false,
  headerAction,
  onReload,
}: {
  info: MemberInstallmentHeaderInfo;
  dues: InstallmentDueItem[];
  upcomingMonthsCount?: number;
  canEditSharePct?: boolean;
  headerAction?: React.ReactNode;
  onReload: () => Promise<void> | void;
}) {
  const { hasPermission } = useAuth();
  const today = businessNow().date;

  // Filters
  const [statusFilter, setStatusFilter] = useState<PaymentFilter>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [monthFilter, setMonthFilter] = useState('ALL');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');

  // Mark as Paid confirmation modal
  const [confirmDue, setConfirmDue] = useState<InstallmentDueItem | null>(null);
  const [selectedAllocationId, setSelectedAllocationId] = useState<number | null>(null);
  const [payAmountRupees, setPayAmountRupees] = useState('');
  const [payMethod, setPayMethod] = useState<'UPI' | 'CASH' | 'BANK_TRANSFER' | 'CHEQUE' | 'OTHER'>('UPI');
  const [payDate, setPayDate] = useState(today);
  const [payRef, setPayRef] = useState('');
  const [payIdempotencyKey, setPayIdempotencyKey] = useState('');
  const [paySaving, setPaySaving] = useState(false);
  const [payError, setPayError] = useState<string | null>(null);
  const [actionBanner, setActionBanner] = useState<string | null>(null);

  // Shared Membership Percentage Edit Modal
  const [editShareOpen, setEditShareOpen] = useState(false);
  const [editFirstPctStr, setEditFirstPctStr] = useState('');
  const [editEffectiveFromMonth, setEditEffectiveFromMonth] = useState('1');
  const [editShareReason, setEditShareReason] = useState('');
  const [editShareSaving, setEditShareSaving] = useState(false);
  const [editShareError, setEditShareError] = useState<string | null>(null);

  // Authorized Payment Reversal modal
  const [reversePaymentId, setReversePaymentId] = useState<number | null>(null);
  const [reverseReason, setReverseReason] = useState('');
  const [reversing, setReversing] = useState(false);
  const [reverseError, setReverseError] = useState<string | null>(null);

  // Separate "Prepare WhatsApp Message" editable draft checkbox state (dueId -> text)
  const [preparedDraftDueId, setPreparedDraftDueId] = useState<number | null>(null);
  const [draftMessageText, setDraftMessageText] = useState('');
  const [draftCopied, setDraftCopied] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  const enrichedDues = useMemo(
    () =>
      dues.map((d) => ({
        ...d,
        effectiveStatus: getEffectiveInstallmentStatus(d, today),
      })),
    [dues, today],
  );

  const paidCount = enrichedDues.filter((d) => d.effectiveStatus === 'PAID').length;
  const pendingCount = enrichedDues.filter((d) => d.effectiveStatus !== 'PAID').length;

  const hasFilters =
    statusFilter !== 'ALL' ||
    Boolean(searchQuery.trim()) ||
    monthFilter !== 'ALL' ||
    Boolean(dateFrom) ||
    Boolean(dateTo);

  const filteredDues = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return enrichedDues.filter((d) => {
      if (!matchesPaymentStatus(statusFilter, d.effectiveStatus)) return false;
      if (monthFilter !== 'ALL' && d.month_number !== Number(monthFilter)) return false;
      if (dateFrom && d.due_date < dateFrom) return false;
      if (dateTo && d.due_date > dateTo) return false;
      if (
        q &&
        !`month ${d.month_number}`.includes(q) &&
        !String(d.month_number).includes(q) &&
        !d.due_date.includes(q) &&
        !(d.receipt_number || '').toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [enrichedDues, statusFilter, monthFilter, dateFrom, dateTo, searchQuery]);

  const preparedDue = preparedDraftDueId
    ? enrichedDues.find((d) => d.id === preparedDraftDueId) || null
    : null;
  const preparedDraft = preparedDue
    ? buildInstallmentWhatsAppLink({
        customerName: info.customerName,
        customerMobile: info.customerMobile,
        groupName: info.groupName,
        monthNumber: preparedDue.month_number,
        amountPaise:
          preparedDue.effectiveStatus === 'PAID'
            ? preparedDue.amount_paid_paise || preparedDue.installment_paise
            : preparedDue.balance_paise > 0
              ? preparedDue.balance_paise
              : preparedDue.installment_paise,
        dueDate: preparedDue.due_date,
        paymentDate: preparedDue.paid_date,
        status: preparedDue.effectiveStatus,
        receiptNumber: preparedDue.receipt_number,
      })
    : null;

  const openDraftPreview = (due: InstallmentDueItem & { effectiveStatus: 'PAID' | 'PARTIALLY_PAID' | 'PENDING' }, checked: boolean) => {
    if (!checked) {
      setPreparedDraftDueId(null);
      setDraftMessageText('');
      setDraftCopied(false);
      return;
    }
    const built = buildInstallmentWhatsAppLink({
      customerName: info.customerName,
      customerMobile: info.customerMobile,
      groupName: info.groupName,
      monthNumber: due.month_number,
      amountPaise:
        due.effectiveStatus === 'PAID'
          ? due.amount_paid_paise || due.installment_paise
          : due.balance_paise > 0
            ? due.balance_paise
            : due.installment_paise,
      dueDate: due.due_date,
      paymentDate: due.paid_date,
      status: due.effectiveStatus,
      receiptNumber: due.receipt_number,
    });
    setPreparedDraftDueId(due.id);
    setDraftMessageText(built.message);
    setDraftCopied(false);
  };

  const openMarkPaidConfirm = (due: InstallmentDueItem) => {
    if (due.balance_paise <= 0 || due.status === 'PAID') return;
    setConfirmDue(due);
    const allocs = due.holder_allocations ?? [];
    const firstCollectible =
      allocs.find((a) => getAllocationBalancePaise(a, due.balance_paise) > 0) ?? allocs[0] ?? null;
    setSelectedAllocationId(firstCollectible ? firstCollectible.id : null);
    setPayAmountRupees(
      String(
        (firstCollectible
          ? getAllocationBalancePaise(firstCollectible, due.balance_paise)
          : due.balance_paise) / 100,
      ),
    );
    setPayMethod('UPI');
    setPayDate(today);
    setPayRef('');
    setPayIdempotencyKey(`${info.chitCategory}-${due.id}-${Date.now()}`);
    setPayError(null);
  };

  const handleConfirmPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!confirmDue || paySaving) return;

    const amountPaise = Math.round(Number(payAmountRupees) * 100);
    if (!Number.isFinite(amountPaise) || amountPaise <= 0) {
      setPayError(tr('Please enter a valid payment amount.'));
      return;
    }

    const activeAlloc = confirmDue.holder_allocations?.find((a) => a.id === selectedAllocationId) ?? null;

    setPayError(null);
    setPaySaving(true);
    try {
      const res = await api.post<{ receipt?: { receipt_number?: string } }>('/api/payments', {
        chitCategory: info.chitCategory,
        dueId: confirmDue.id,
        amountPaise,
        paymentMethod: payMethod,
        paymentStatus: 'COMPLETED',
        paymentDate: payDate,
        transactionRef: payRef.trim() || null,
        idempotencyKey: payIdempotencyKey,
        sharedDueAllocationId: activeAlloc ? activeAlloc.id : undefined,
        payerCustomerId: activeAlloc ? activeAlloc.customer_id : undefined,
      });
      const recNum = res.receipt?.receipt_number;
      setActionBanner(
        `${tr('Payment recorded for Month')} ${confirmDue.month_number}${
          recNum ? ` · ${tr('Receipt')}: ${recNum}` : ''
        }.`,
      );
      setConfirmDue(null);
      await onReload();
    } catch (err) {
      setPayError(err instanceof Error ? err.message : tr('Failed to record payment'));
    } finally {
      setPaySaving(false);
    }
  };

  const handleReversePayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reversePaymentId || reversing) return;
    setReverseError(null);
    setReversing(true);
    try {
      await api.post(`/api/payments/${reversePaymentId}/reverse`, {
        reason: reverseReason.trim(),
      });
      setReversePaymentId(null);
      setReverseReason('');
      setActionBanner(tr('Payment reversed and installment balance restored in audit trail.'));
      await onReload();
    } catch (err) {
      setReverseError(err instanceof Error ? err.message : tr('Reversal failed'));
    } finally {
      setReversing(false);
    }
  };

  const handleSaveSharedSharePct = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!info.membershipId || editShareSaving) return;
    const parsed = parseValidFirstSharePct(editFirstPctStr);
    if (!parsed.ok) {
      setEditShareError(tr(parsed.error));
      return;
    }
    const effectiveFromMonth = Number(editEffectiveFromMonth);
    if (!Number.isInteger(effectiveFromMonth) || effectiveFromMonth < 1) {
      setEditShareError(tr('Select a valid starting month for the percentage change.'));
      return;
    }
    if (editShareReason.trim().length < 5) {
      setEditShareError(tr('Enter a short reason (min 5 characters) for the audit trail.'));
      return;
    }
    setEditShareError(null);
    setEditShareSaving(true);
    try {
      const endpoint =
        info.chitCategory === 'FIXED'
          ? `/api/fixed-chit/memberships/${info.membershipId}/shared-percentage`
          : `/api/bid-chit/members/${info.membershipId}/shared-percentage`;
      await api.patch(endpoint, {
        primarySharePct: parsed.firstPct,
        effectiveFromMonth,
        reason: editShareReason.trim(),
      });
      setEditShareOpen(false);
      setActionBanner(
        `${tr('Updated future shared percentage to')} ${parsed.firstPct}% / ${parsed.secondPct}%.`,
      );
      await onReload();
    } catch (err) {
      setEditShareError(err instanceof Error ? err.message : tr('Failed to update shared percentage'));
    } finally {
      setEditShareSaving(false);
    }
  };

  const canRecord = hasPermission('payments.record');
  const canReverse = hasPermission('payments.reverse');
  const canDownloadReceipt = hasPermission('receipts.view');

  return (
    <div className="space-y-4" data-testid="member-installment-manager">
      {actionError && (
        <ErrorBanner message={actionError} onRetry={() => setActionError(null)} />
      )}
      {actionBanner && (
        <div className="p-3 rounded-lg bg-[#16865C]/10 border border-[#16865C]/30 text-xs text-[#106344] flex items-center justify-between gap-2">
          <span className="flex items-center gap-2 font-medium">
            <CircleCheck className="w-4 h-4 shrink-0" />
            <span>{actionBanner}</span>
          </span>
          <button
            type="button"
            onClick={() => setActionBanner(null)}
            className="font-semibold hover:underline cursor-pointer"
          >
            {tr('Dismiss')}
          </button>
        </div>
      )}

      {/* 1. CUSTOMER DETAILS & MEMBERSHIP INFORMATION CARD */}
      <Card
        title={tr('Customer Details')}
        subtitle={tr('Customer & Chit Membership Information')}
        action={headerAction}
      >
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
          <div>
            <div className="text-[#758195] flex items-center gap-1">
              <UserRound className="w-3.5 h-3.5" />
              <span>{tr('Customer Name')}</span>
            </div>
            <div className="font-bold text-sm text-[#182230] mt-0.5">{info.customerName}</div>
            <div className="text-[11px] text-[#758195]">{info.customerCode}</div>
          </div>

          <div>
            <div className="text-[#758195] flex items-center gap-1">
              <Phone className="w-3.5 h-3.5 text-[#16865C]" />
              <span>{tr('Mobile Number')}</span>
            </div>
            <div className="font-semibold text-sm text-[#14243A] mt-0.5 tabular-nums">
              {isDemoContactMobile(info.customerMobile) ? (
                <span title={tr('Outbound calling unavailable for this contact number')} className="inline-flex items-center gap-1.5 text-[#475569]">
                  <span>{info.customerMobile}</span>
                </span>
              ) : (
                <a href={`tel:${info.customerMobile}`} className="hover:underline">
                  {info.customerMobile}
                </a>
              )}
            </div>
            <div className="text-[11px] text-[#758195]">
              {tr('Member #')}: <strong>{info.memberNumber}</strong>
            </div>
          </div>

          <div>
            <div className="text-[#758195] flex items-center gap-1">
              <Layers className="w-3.5 h-3.5 text-[#3676B8]" />
              <span>{tr('Chit Group & Value')}</span>
            </div>
            <div className="font-bold text-sm text-[#14243A] mt-0.5">
              {formatSharedGroupName(info.groupName, info.isShared)}
            </div>
            <div className="text-[11px] text-[#758195]">
              {info.groupCode} · <CurrencyText paise={info.chitValuePaise} />
            </div>
          </div>

          <div>
            <div className="text-[#758195] flex items-center gap-1">
              <CalendarDays className="w-3.5 h-3.5" />
              <span>
                {info.chitCategory === 'FIXED' ? tr('Withdrawal & Joined') : tr('Slot & Joined')}
              </span>
            </div>
            <div className="font-bold text-sm text-[#182230] mt-0.5">
              {info.chitCategory === 'FIXED'
                ? info.withdrawalMonth ? tr('Month') + ' ' + info.withdrawalMonth : '-'
                : `${tr('Slot')} #${info.slotNumber}${
                    info.hasWon ? ` (${tr('Won M')}${info.wonMonth})` : ''
                  }`}
            </div>
            <div className="text-[11px] text-[#758195]">
              {tr('Registered')}: {formatDateDDMMYYYY(info.registrationDate)}
            </div>
            {info.payoutStatus === 'PAID' && (
              <div className="text-[11px] text-[#16865C] font-medium mt-0.5">
                {tr('Payout Paid')} {info.payoutDate ? `(${formatDateDDMMYYYY(info.payoutDate)})` : ''}
              </div>
            )}
          </div>
        </div>
      </Card>

      {/* 2. COMPACT FINANCIAL SUMMARY STRIP */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
        <Card>
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-[#14243A]/10 text-[#14243A] flex items-center justify-center shrink-0">
              <IndianRupee className="w-4 h-4" />
            </div>
            <div>
              <div className="text-[11px] text-[#758195]">
                {info.chitCategory === 'FIXED' ? tr('Total Expected') : tr('Total Billed')}
              </div>
              <div className="text-sm font-bold text-[#14243A]">
                {info.totalPayablePaise == null ? '-' : <CurrencyText paise={info.totalPayablePaise} />}
              </div>
            </div>
          </div>
        </Card>

        <Card>
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-[#16865C]/10 text-[#16865C] flex items-center justify-center shrink-0">
              <CircleCheck className="w-4 h-4" />
            </div>
            <div>
              <div className="text-[11px] text-[#758195]">{tr('Total Amount Paid')}</div>
              <div className="text-sm font-bold text-[#16865C]">
                <CurrencyText paise={info.totalPaidPaise} />
              </div>
            </div>
          </div>
        </Card>

        <Card>
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-[#D94B4B]/10 text-[#D94B4B] flex items-center justify-center shrink-0">
              <Wallet className="w-4 h-4" />
            </div>
            <div>
              <div className="text-[11px] text-[#758195]">{tr('Remaining Amount')}</div>
              <div className="text-sm font-bold text-[#D94B4B]">
                <CurrencyText paise={info.remainingPaise} />
              </div>
            </div>
          </div>
        </Card>

        <Card>
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-[#16865C]/10 text-[#16865C] flex items-center justify-center shrink-0">
              <CircleCheck className="w-4 h-4" />
            </div>
            <div>
              <div className="text-[11px] text-[#758195]">{tr('Paid Installments')}</div>
              <div className="text-sm font-bold text-[#182230]">{paidCount}</div>
            </div>
          </div>
        </Card>

        <Card>
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-[#D99A28]/15 text-[#805500] flex items-center justify-center shrink-0">
              <Clock className="w-4 h-4" />
            </div>
            <div>
              <div className="text-[11px] text-[#758195]">{tr('Pending Installments')}</div>
              <div className="text-sm font-bold text-[#182230]">{pendingCount}</div>
            </div>
          </div>
        </Card>
      </div>

      {/* 2B. SHARED MEMBERSHIP HOLDERS, PAYOUT SPLIT & HISTORY */}
      {info.isShared && (
        <Card
          title={tr('Shared Membership Details')}
          subtitle={tr('Single group membership slot shared across two customers')}
          action={
            canEditSharePct && info.membershipId ? (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  const defaultEffectiveMonth =
                    dues.find((d) => d.amount_paid_paise === 0 && d.balance_paise > 0)?.month_number ??
                    dues[dues.length - 1]?.month_number ??
                    1;
                  setEditFirstPctStr(String(info.primarySharePct ?? 50));
                  setEditEffectiveFromMonth(String(defaultEffectiveMonth));
                  setEditShareReason('');
                  setEditShareError(null);
                  setEditShareOpen(true);
                }}
              >
                {tr('Edit Share (%)')}
              </Button>
            ) : undefined
          }
        >
          <div className="space-y-3 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="rounded-lg border border-indigo-200 bg-indigo-50/50 p-3 space-y-0.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[#14243A]">{tr('First Member')}</span>
                  <Badge tone="info">{info.primarySharePct ?? 50}%</Badge>
                </div>
                <div className="font-bold text-sm text-[#182230]">
                  {info.slotHolderName || info.customerName}
                </div>
                <div className="text-[#475569]">
                  {info.customerCode} · {info.customerMobile || tr('Not Provided')}
                </div>
              </div>

              <div className="rounded-lg border border-indigo-200 bg-indigo-50/50 p-3 space-y-0.5">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-[#14243A]">{tr('Second Member Holder')}</span>
                  <Badge tone="info">{info.secondarySharePct ?? 50}%</Badge>
                </div>
                <div className="font-bold text-sm text-[#182230]">
                  {info.secondarySlotHolderName || info.secondaryCustomerName || '—'}
                </div>
                <div className="text-[#475569]">
                  {info.secondaryCustomerCode || '—'} · {info.secondaryCustomerMobile || tr('Not Provided')}
                </div>
              </div>
            </div>

            {info.payoutAllocations && info.payoutAllocations.length > 0 && (
              <div className="rounded-lg border border-emerald-200 bg-emerald-50/50 p-3 space-y-1.5">
                <div className="font-semibold text-[#106344]">{tr('Payout Entitlement Split')}</div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {info.payoutAllocations.map((pa) => (
                    <div
                      key={pa.id}
                      className="flex items-center justify-between gap-2 rounded bg-white border border-emerald-200 px-2.5 py-1.5"
                    >
                      <span>
                        <strong>{pa.slot_holder_name || pa.customer_name || `${tr('Holder')} #${pa.holder_position}`}</strong> ({pa.share_pct}%)
                      </span>
                      <span className="font-bold text-[#16865C]">
                        <CurrencyText paise={pa.entitlement_paise} />
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {info.shareHistory && info.shareHistory.length > 0 && (
              <details className="rounded-lg border border-slate-200 bg-slate-50/70 p-2.5">
                <summary className="cursor-pointer font-semibold text-[#14243A]">
                  {tr('Share Change History')} ({info.shareHistory.length})
                </summary>
                <div className="mt-2 space-y-1.5">
                  {info.shareHistory.map((h) => (
                    <div
                      key={h.id}
                      className="flex flex-wrap items-center justify-between gap-2 text-[11px] bg-white rounded border border-slate-200 px-2.5 py-1.5"
                    >
                      <span className="font-semibold text-[#14243A]">
                        {h.previous_primary_pct}%/{h.previous_secondary_pct}% → {h.new_primary_pct}%/{h.new_secondary_pct}%
                      </span>
                      <span className="text-[#475569]">
                        {h.effective_from_month != null
                          ? `${tr('From Month')} ${h.effective_from_month}`
                          : h.effective_date
                            ? formatDateDDMMYYYY(h.effective_date)
                            : ''}
                        {h.reason ? ` · ${h.reason}` : ''}
                      </span>
                      <span className="text-[#758195] tabular-nums">
                        {h.created_at
                          ? formatDateDDMMYYYY(String(h.created_at).slice(0, 10))
                          : ''}
                      </span>
                    </div>
                  ))}
                </div>
              </details>
            )}
          </div>
        </Card>
      )}

      {/* Prepared WhatsApp Draft Preview & Editor Panel (never auto-sends) */}
      {preparedDue && preparedDraft && (
        <div className="p-4 rounded-lg bg-[#16865C]/8 border border-[#16865C]/30 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 text-xs font-bold text-[#106344]">
              <MessageCircle className="w-4 h-4" />
              <span>
                {tr('Prepared WhatsApp Message')} — {tr('Month')} {preparedDue.month_number} (
                {info.customerMobile || tr('No Phone')})
              </span>
            </div>
            <button
              type="button"
              onClick={() => setPreparedDraftDueId(null)}
              className="text-xs text-[#475569] hover:underline cursor-pointer"
            >
              {tr('Close Preview')}
            </button>
          </div>
          <textarea
            rows={7}
            aria-label={tr('Edit WhatsApp Message Draft')}
            value={draftMessageText}
            onChange={(e) => {
              setDraftMessageText(e.target.value);
              setDraftCopied(false);
            }}
            className="w-full text-xs bg-white p-3 rounded border border-[#16865C]/30 text-[#182230] font-sans focus:outline-none focus:ring-2 focus:ring-[#16865C]"
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-[11px] text-[#475569]">
              {tr('You can edit this message before copying or opening WhatsApp. Nothing is sent automatically.')}
            </span>
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="secondary"
                icon={draftCopied ? <Check className="w-3.5 h-3.5 text-[#16865C]" /> : <Copy className="w-3.5 h-3.5" />}
                onClick={() => {
                  if (typeof navigator !== 'undefined' && navigator.clipboard) {
                    void navigator.clipboard.writeText(draftMessageText);
                    setDraftCopied(true);
                  }
                }}
              >
                {draftCopied ? tr('Copied') : tr('Copy Message')}
              </Button>
              {preparedDraft.phone ? (
                <a
                  href={`https://wa.me/${preparedDraft.phone}?text=${encodeURIComponent(draftMessageText)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[#16865C] text-white text-xs font-semibold hover:bg-[#126E4B] transition-colors"
                >
                  <MessageCircle className="w-3.5 h-3.5" />
                  <span>{tr('Open WhatsApp')}</span>
                  <ExternalLink className="w-3 h-3" />
                </a>
              ) : isDemoContactMobile(info.customerMobile) ? (
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-slate-100 text-slate-700 text-xs font-medium">
                  <MessageCircle className="w-3.5 h-3.5" />
                  <span>{tr('Message preview only · Valid 10-digit mobile required for WhatsApp')}</span>
                </span>
              ) : (
                <span className="text-xs text-[#B91C1C] font-medium">
                  {tr('Valid 10-digit Indian mobile number required for WhatsApp.')}
                </span>
              )}
            </div>
          </div>
        </div>
      )}

      {/* 3. MONTHLY PAYMENT DETAILS & INSTALLMENT TABLE */}
      <Card
        title={tr('Monthly Payment Details')}
        subtitle={tr('Installment schedule, Mark as Paid, WhatsApp, receipts & bills')}
        noPadding
      >
        {/* Simple Payment Status Filters */}
        <div className="p-4 border-b border-[#E2E8F0] bg-[#F8FAFC] space-y-3">
          <PaymentStatusFilter value={statusFilter} onChange={setStatusFilter} />

          <div className="grid grid-cols-1 sm:flex sm:flex-wrap sm:items-end gap-2.5">
            <div className="relative w-full sm:flex-1 sm:min-w-[180px]">
              <Search className="w-3.5 h-3.5 text-[#758195] absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={tr('Search month, date, or receipt #...')}
                className="w-full min-h-10 sm:min-h-8 pl-8 pr-3 py-1.5 text-xs bg-white border border-[#CBD5E1] rounded-md text-[#182230]"
              />
            </div>

            <select
              aria-label={tr('Filter by Month')}
              value={monthFilter}
              onChange={(e) => setMonthFilter(e.target.value)}
              className="w-full sm:w-auto min-h-10 sm:min-h-8 px-2.5 py-1.5 text-xs bg-white border border-[#CBD5E1] rounded-md text-[#182230]"
            >
              <option value="ALL">{tr('All Months')}</option>
              {enrichedDues.map((d) => (
                <option key={d.id} value={d.month_number}>
                  {tr('Month')} {d.month_number}
                </option>
              ))}
            </select>

            <input
              type="date"
              aria-label={tr('From Date')}
              value={dateFrom}
              onChange={(e) => setDateFrom(e.target.value)}
              className="w-full sm:w-auto min-h-10 sm:min-h-8 px-2.5 py-1.5 text-xs bg-white border border-[#CBD5E1] rounded-md text-[#182230]"
            />
            <input
              type="date"
              aria-label={tr('To Date')}
              value={dateTo}
              onChange={(e) => setDateTo(e.target.value)}
              className="w-full sm:w-auto min-h-10 sm:min-h-8 px-2.5 py-1.5 text-xs bg-white border border-[#CBD5E1] rounded-md text-[#182230]"
            />

            {hasFilters && (
              <Button
                size="sm"
                variant="ghost"
                icon={<RotateCcw className="w-3.5 h-3.5" />}
                onClick={() => {
                  setStatusFilter('ALL');
                  setSearchQuery('');
                  setMonthFilter('ALL');
                  setDateFrom('');
                  setDateTo('');
                }}
              >
                {tr('Reset Filters')}
              </Button>
            )}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left">
            <thead className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[#475569] uppercase text-[11px]">
              <tr>
                <th className="px-3.5 py-2.5">{tr('Month #')}</th>
                <th className="px-3.5 py-2.5">{tr('Due Date')}</th>
                <th className="px-3.5 py-2.5 text-right">{tr('Installment Amount')}</th>
                <th className="px-3.5 py-2.5 text-right">{tr('Paid Amount')}</th>
                <th className="px-3.5 py-2.5 text-right">{tr('Remaining Amount')}</th>
                <th className="px-3.5 py-2.5">{tr('Payment Status')}</th>
                <th className="px-3.5 py-2.5">{tr('Payment Date')}</th>
                <th className="px-3.5 py-2.5">{tr('Actions')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0]">
              {filteredDues.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-8 text-center text-sm text-[#758195]">
                    {enrichedDues.length === 0
                      ? info.chitCategory === 'BID'
                        ? tr('No finalized Bid Chit installments yet. Finalize a month or auction to generate member dues.')
                        : tr('No installments available.')
                      : tr('No installments match your filters.')}
                  </td>
                </tr>
              ) : (
                filteredDues.map((due) => {
                  const isPaid = due.effectiveStatus === 'PAID';
                  const isPartial = due.effectiveStatus === 'PARTIALLY_PAID';
                  const waInfo = buildInstallmentWhatsAppLink({
                    customerName: info.customerName,
                    customerMobile: info.customerMobile,
                    groupName: info.groupName,
                    monthNumber: due.month_number,
                    amountPaise: isPaid
                      ? due.amount_paid_paise || due.installment_paise
                      : due.balance_paise > 0
                        ? due.balance_paise
                        : due.installment_paise,
                    dueDate: due.due_date,
                    paymentDate: due.paid_date,
                    status: due.effectiveStatus,
                    receiptNumber: due.receipt_number,
                  });

                  return (
                    <tr
                      key={due.id}
                      className={
                        due.is_withdrawal_month
                          ? 'bg-[#3676B8]/5 hover:bg-[#3676B8]/10'
                          : 'hover:bg-[#F8FAFC]'
                      }
                    >
                      {/* 1. Month # */}
                      <td className="px-3.5 py-3 font-semibold text-[#182230]">
                        <div>
                          {tr('Month')} {due.month_number}
                        </div>
                        <div className="flex flex-wrap gap-1 mt-0.5">
                          {due.month_number === 1 && info.chitCategory === 'FIXED' && (
                            <Badge tone="navy">{tr('Company Reserved')}</Badge>
                          )}
                          {Boolean(due.is_withdrawal_month) && (
                            <Badge tone="info">{tr('Withdrawal Month')}</Badge>
                          )}
                          {Boolean(due.is_reserved) && info.chitCategory === 'BID' && (
                            <Badge tone="navy">{tr('Company Reserved')}</Badge>
                          )}
                        </div>
                      </td>

                      {/* 2. Due Date */}
                      <td className="px-3.5 py-3 tabular-nums text-[#182230]">{formatDateDDMMYYYY(due.due_date)}</td>

                      {/* 3. Installment Amount */}
                      <td className="px-3.5 py-3 text-right tabular-nums font-bold text-[#182230]">
                        <div><CurrencyText paise={due.installment_paise} /></div>
                        {due.holder_allocations && due.holder_allocations.length > 0 && (
                          <div className="mt-1 space-y-0.5 text-[10px] font-normal text-[#475569]">
                            {due.holder_allocations.map((ha) => (
                              <div key={ha.id}>
                                {ha.slot_holder_name || ha.customer_name} ({ha.share_pct}%):{' '}
                                <strong>{formatINR(ha.allocated_paise)}</strong>
                              </div>
                            ))}
                          </div>
                        )}
                      </td>

                      {/* 4. Paid Amount */}
                      <td className="px-3.5 py-3 text-right tabular-nums font-semibold text-[#16865C]">
                        <div><CurrencyText paise={due.amount_paid_paise} /></div>
                        {due.holder_allocations && due.holder_allocations.length > 0 && (
                          <div className="mt-1 space-y-0.5 text-[10px] font-normal text-[#475569]">
                            {due.holder_allocations.map((ha) => (
                              <div key={ha.id}>{formatINR(ha.amount_paid_paise)}</div>
                            ))}
                          </div>
                        )}
                      </td>

                      {/* 5. Remaining Amount */}
                      <td className="px-3.5 py-3 text-right tabular-nums font-semibold">
                        <div>
                          <CurrencyText
                            paise={Math.max(due.balance_paise, 0)}
                            className={due.balance_paise > 0 ? 'text-[#D94B4B]' : 'text-[#758195]'}
                          />
                        </div>
                        {due.holder_allocations && due.holder_allocations.length > 0 && (
                          <div className="mt-1 space-y-0.5 text-[10px] font-normal text-[#475569]">
                            {due.holder_allocations.map((ha) => (
                              <div key={ha.id}>{formatINR(getAllocationBalancePaise(ha, due.balance_paise))}</div>
                            ))}
                          </div>
                        )}
                      </td>

                      {/* 6. Payment Status */}
                      <td className="px-3.5 py-3">
                        {isPaid ? (
                          <Badge tone="success">
                            <CircleCheck className="w-3.5 h-3.5 text-[#16865C]" />
                            <span>{tr('Paid')}</span>
                          </Badge>
                        ) : isPartial ? (
                          <Badge tone="info">
                            <Clock className="w-3.5 h-3.5 text-[#244A73]" />
                            <span>{tr('Partially Paid')}</span>
                          </Badge>
                        ) : (
                          <Badge tone="warning">
                            <Clock className="w-3.5 h-3.5 text-[#B45309]" />
                            <span>{tr('Unpaid')}</span>
                          </Badge>
                        )}
                      </td>

                      {/* 7. Payment Date */}
                      <td className="px-3.5 py-3 tabular-nums text-[#475569]">
                        {due.paid_date ? formatDateDDMMYYYY(due.paid_date) : '—'}
                      </td>

                      {/* 8. Actions (Mark as Paid, WhatsApp, Prepare Draft, Download Receipt, Reverse) */}
                      <td className="px-3.5 py-3">
                        <div className="flex flex-col gap-1.5">
                          <div className="flex flex-wrap items-center gap-2">
                            {isPaid ? (
                              <label className="inline-flex items-center gap-1.5 text-[#106344] font-semibold">
                                <input
                                  type="checkbox"
                                  checked
                                  disabled
                                  aria-label={`${tr('Paid')} Month ${due.month_number}`}
                                  className="rounded border-[#16865C] text-[#16865C]"
                                />
                                <span>{tr('Paid')}</span>
                              </label>
                            ) : canRecord ? (
                              <label className="inline-flex items-center gap-1.5 cursor-pointer font-medium text-[#14243A] hover:text-[#3676B8]">
                                <input
                                  type="checkbox"
                                  checked={false}
                                  onChange={() => openMarkPaidConfirm(due)}
                                  className="rounded border-[#CBD5E1] cursor-pointer"
                                />
                                <span>{tr('Mark as Paid')}</span>
                              </label>
                            ) : (
                              <span className="text-[#758195]">{tr('View only')}</span>
                            )}

                            {!isPaid && waInfo.url && (
                              <a
                                href={waInfo.url}
                                target="_blank"
                                rel="noopener noreferrer"
                                title={tr('Open WhatsApp payment reminder')}
                                className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-[#16865C]/12 text-[#106344] hover:bg-[#16865C] hover:text-white font-semibold transition-colors"
                              >
                                <MessageCircle className="w-3.5 h-3.5" />
                                <span>WhatsApp</span>
                              </a>
                            )}

                            {!isPaid && <BillButton category={info.chitCategory} dueId={due.id}/>}
                            {due.receipt_id && due.amount_paid_paise > 0 && canDownloadReceipt && (
                              <ReceiptWhatsAppActions
                                compact
                                receiptId={due.receipt_id}
                                memberNumber={info.memberNumber}
                                groupCode={info.groupCode}
                                customerName={info.customerName}
                                customerMobile={info.customerMobile}
                                amountPaise={due.amount_paid_paise}
                                paymentDate={due.paid_date || due.due_date}
                                receiptNumber={due.receipt_number}
                                groupName={info.groupName}
                                monthNumber={due.month_number}
                                transactionRef={due.transaction_ref}
                                onError={(msg) => {
                                  setActionBanner(null);
                                  setActionError(msg);
                                }}
                                onSuccess={(msg) => {
                                  setActionError(null);
                                  setActionBanner(msg);
                                }}
                              />
                            )}

                            {canReverse && due.latest_payment_id && due.amount_paid_paise > 0 && (
                              <button
                                type="button"
                                title={tr('Reverse payment with audit reason')}
                                onClick={() => {
                                  setReversePaymentId(due.latest_payment_id!);
                                  setReverseReason('');
                                  setReverseError(null);
                                }}
                                className="p-1 text-[#D94B4B] hover:bg-[#D94B4B]/10 rounded cursor-pointer"
                              >
                                <RotateCcw className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>

                          <div className="flex flex-wrap items-center gap-3">
                            <label className="inline-flex items-center gap-1.5 text-[11px] text-[#475569] cursor-pointer">
                              <input
                                type="checkbox"
                                checked={preparedDraftDueId === due.id}
                                onChange={(e) => openDraftPreview(due, e.target.checked)}
                                className="rounded border-[#CBD5E1] cursor-pointer"
                              />
                              <span>{tr('Prepare WhatsApp Message')}</span>
                            </label>
                            {due.receipt_number && (
                              <span className="text-[10px] font-mono text-[#758195] inline-flex items-center gap-1">
                                <ReceiptText className="w-3 h-3" />
                                {due.receipt_number}
                              </span>
                            )}
                          </div>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {info.chitCategory === 'BID' && upcomingMonthsCount > 0 && (
          <div className="px-4 py-2.5 bg-[#F8FAFC] border-t border-[#E2E8F0] text-xs text-[#758195]">
            {upcomingMonthsCount}{' '}
            {tr('upcoming months in this Bid Chit group are awaiting auction/month finalization.')}
          </div>
        )}
      </Card>

      {/* Confirm Payment Modal (Mark as Paid confirmation step) */}
      <Modal
        open={Boolean(confirmDue)}
        onClose={() => setConfirmDue(null)}
        title={
          confirmDue
            ? `${tr('Confirm Payment')} — ${tr('Month')} ${confirmDue.month_number}`
            : ''
        }
        subtitle={`${info.customerName} (${info.customerCode}) · ${info.groupName}`}
        size="sm"
      >
        {confirmDue && (() => {
          const allocs = confirmDue.holder_allocations ?? [];
          const activeAlloc = allocs.find((a) => a.id === selectedAllocationId) ?? null;
          const maxCollectiblePaise = activeAlloc
            ? getAllocationBalancePaise(activeAlloc, confirmDue.balance_paise)
            : confirmDue.balance_paise;
          return (
          <form onSubmit={handleConfirmPayment} className="space-y-3.5">
            {payError && <ErrorBanner message={payError} />}
            <div className="p-3 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] text-xs space-y-1">
              <div className="flex justify-between">
                <span className="text-[#758195]">{tr('Customer')}:</span>
                <span className="font-semibold">
                  {activeAlloc
                    ? `${activeAlloc.slot_holder_name || activeAlloc.customer_name} (${activeAlloc.share_pct}%)`
                    : info.customerName}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#758195]">{tr('Installment')}:</span>
                <span className="font-semibold">
                  {tr('Month')} {confirmDue.month_number} ({formatDateDDMMYYYY(confirmDue.due_date)})
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#758195]">{tr('Open Balance')}:</span>
                <span className="font-bold text-[#14243A]">
                  <CurrencyText paise={maxCollectiblePaise} />
                </span>
              </div>
            </div>

            {allocs.length > 0 && (
              <div className="rounded-lg border border-indigo-200 bg-indigo-50/50 p-2.5 space-y-1.5 text-xs">
                <div className="font-semibold text-[#14243A]">{tr('Select Paying Holder')}</div>
                {allocs.map((a) => (
                  <label
                    key={a.id}
                    className={`flex items-center justify-between gap-2 rounded border px-2.5 py-2 cursor-pointer ${
                      a.id === selectedAllocationId
                        ? 'border-[#3676B8] bg-white'
                        : 'border-slate-200 bg-white/70'
                    }`}
                  >
                    <span className="flex items-center gap-2">
                      <input
                        type="radio"
                        name="sharedPayingHolder"
                        checked={a.id === selectedAllocationId}
                        onChange={() => {
                          setSelectedAllocationId(a.id);
                          setPayAmountRupees(
                            String(getAllocationBalancePaise(a, confirmDue.balance_paise) / 100),
                          );
                        }}
                      />
                      <span>
                        <strong>{a.slot_holder_name || a.customer_name}</strong> ({a.share_pct}%)
                      </span>
                    </span>
                    <span className="tabular-nums text-[11px]">
                      {tr('Bal')}:{' '}
                      <strong>{formatINR(getAllocationBalancePaise(a, confirmDue.balance_paise))}</strong>
                    </span>
                  </label>
                ))}
              </div>
            )}

            <InputField
              label={tr('Payment Amount (INR)')}
              type="number"
              step="1"
              min="1"
              max={Math.max(1, maxCollectiblePaise / 100)}
              required
              value={payAmountRupees}
              onChange={(e) => setPayAmountRupees(e.target.value)}
            />

            <SelectField
              label={tr('Payment Method')}
              value={payMethod}
              onChange={(e) => setPayMethod(e.target.value as typeof payMethod)}
            >
              <option value="UPI">UPI</option>
              <option value="CASH">{tr('Cash')}</option>
              <option value="BANK_TRANSFER">{tr('Bank Transfer')}</option>
              <option value="CHEQUE">{tr('Cheque')}</option>
              <option value="OTHER">{tr('Other')}</option>
            </SelectField>

            <InputField
              label={tr('Payment Date')}
              type="date"
              required
              value={payDate}
              onChange={(e) => setPayDate(e.target.value)}
            />

            <InputField
              label={tr('Transaction Reference (Optional)')}
              value={payRef}
              onChange={(e) => setPayRef(e.target.value)}
              placeholder={tr('UPI Ref / UTR / Cheque #')}
            />

            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="secondary" onClick={() => setConfirmDue(null)}>
                {tr('Cancel')}
              </Button>
              <Button
                type="submit"
                loading={paySaving}
                icon={<CircleCheck className="w-4 h-4" />}
              >
                {tr('Confirm & Save Payment')}
              </Button>
            </div>
          </form>
          );
        })()}
      </Modal>

      {/* Edit Shared Percentage Modal */}
      <Modal
        open={editShareOpen}
        onClose={() => !editShareSaving && setEditShareOpen(false)}
        title={tr('Edit Shared Membership Percentage')}
        subtitle={`${info.groupName} · ${tr('Applies prospectively to future open periods')}`}
        size="sm"
      >
        <form onSubmit={handleSaveSharedSharePct} className="space-y-3.5">
          {editShareError && <ErrorBanner message={editShareError} />}
          <div className="grid grid-cols-2 gap-3 text-xs">
            <InputField
              label={tr('First Member Share (%)')}
              type="number"
              min={1}
              max={99}
              step={1}
              required
              value={editFirstPctStr}
              onChange={(e) => setEditFirstPctStr(e.target.value)}
            />
            <InputField
              label={tr('Second Member Share (%)')}
              readOnly
              value={(() => {
                const p = parseValidFirstSharePct(editFirstPctStr);
                return p.ok ? `${p.secondPct}%` : '—';
              })()}
            />
          </div>
          <SelectField
            label={tr('Effective From Month')}
            value={editEffectiveFromMonth}
            onChange={(e) => setEditEffectiveFromMonth(e.target.value)}
          >
            {(dues.length > 0
              ? dues
              : Array.from({ length: 20 }, (_, i) => ({
                  month_number: i + 1,
                  due_date: '',
                  amount_paid_paise: 0,
                  balance_paise: 1,
                }))
            ).map((d) => (
              <option key={d.month_number} value={d.month_number} disabled={d.amount_paid_paise > 0}>
                {tr('Month')} {d.month_number}
                {d.due_date ? ` (${formatDateDDMMYYYY(d.due_date)})` : ''}
                {d.amount_paid_paise > 0 ? ` — ${tr('Already Paid / Locked')}` : ''}
              </option>
            ))}
          </SelectField>
          <InputField
            label={tr('Reason for Change')}
            required
            minLength={5}
            value={editShareReason}
            onChange={(e) => setEditShareReason(e.target.value)}
            placeholder={tr('e.g., Holders mutually agreed to revise future split')}
          />
          <p className="text-[11px] text-[#475569]">
            {tr('Paid installments, finalized auctions, and disbursed payouts keep their original percentages.')}
          </p>
          <div className="flex justify-end gap-2">
            <Button
              type="button"
              variant="secondary"
              disabled={editShareSaving}
              onClick={() => setEditShareOpen(false)}
            >
              {tr('Cancel')}
            </Button>
            <Button type="submit" loading={editShareSaving}>
              {tr('Save Percentage')}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Authorized Payment Reversal Modal */}
      <Modal
        open={Boolean(reversePaymentId)}
        onClose={() => setReversePaymentId(null)}
        title={tr('Reverse Payment Entry')}
        subtitle={tr('Requires audit reason. Original transaction remains logged.')}
        size="sm"
      >
        <form onSubmit={handleReversePayment} className="space-y-3.5">
          {reverseError && <ErrorBanner message={reverseError} />}
          <InputField
            label={tr('Reversal Reason')}
            required
            minLength={5}
            value={reverseReason}
            onChange={(e) => setReverseReason(e.target.value)}
            placeholder={tr('Reason for reversing this payment')}
          />
          <div className="flex justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="secondary"
              onClick={() => setReversePaymentId(null)}
            >
              {tr('Cancel')}
            </Button>
            <Button type="submit" variant="danger" loading={reversing}>
              {tr('Confirm Reversal')}
            </Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
