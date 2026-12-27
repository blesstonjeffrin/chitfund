import { businessNow, formatDateDDMMYYYY } from './businessDate';

export interface CumulativeDueInput {
  chit_category: 'FIXED' | 'BID';
  due_id: number;
  membership_id: number;
  membership_code: string;
  slot_holder_name?: string | null;
  group_name: string;
  group_code?: string | null;
  group_start_date?: string | null;
  chit_value_paise?: number | null;
  duration_months?: number | null;
  withdrawal_month?: number | null;
  payout_status?: string | null;
  has_won?: number | boolean | null;
  is_shared?: boolean | number | null;
  share_pct?: number | null;
  shared_total_paise?: number | null;
  shared_due_allocation_id?: number | null;
  max_collectible_paise?: number | null;
  month_number: number;
  due_date: string; // YYYY-MM-DD
  installment_paise: number;
  amount_paid_paise: number;
  status?: string | null;
}

export interface CumulativePaymentRecordInput {
  id: number;
  payment_code?: string | null;
  chit_category: 'FIXED' | 'BID';
  due_id: number;
  due_year_month: string; // YYYY-MM of the allocated due
  month_number: number;
  group_name: string;
  payment_date: string;
  amount_paise: number;
  payment_method: string;
  payment_status: string;
  transaction_ref?: string | null;
  receipt_number?: string | null;
}

export interface CarriedForwardMonthBreakdown {
  yearMonth: string; // YYYY-MM
  monthLabel: string; // e.g. "November 2026"
  billedPaise: number;
  paidPaise: number;
  pendingPaise: number;
  dues: Array<{
    chitCategory: 'FIXED' | 'BID';
    dueId: number;
    membershipId?: number;
    membershipCode: string;
    groupName: string;
    groupStartDate?: string | null;
    chitValuePaise?: number | null;
    durationMonths?: number | null;
    withdrawalMonth?: number | null;
    payoutStatus?: string | null;
    hasWon?: number | boolean | null;
    isShared?: boolean;
    sharePct?: number | null;
    sharedTotalPaise?: number | null;
    slotHolderName?: string | null;
    monthNumber: number;
    dueDate: string;
    billedPaise: number;
    paidPaise: number;
    pendingPaise: number;
  }>;
}

export interface CurrentMonthItemBreakdown {
  chitCategory: 'FIXED' | 'BID';
  dueId: number;
  membershipId: number;
  membershipCode: string;
  groupName: string;
  groupCode?: string | null;
  groupStartDate?: string | null;
  chitValuePaise?: number | null;
  durationMonths?: number | null;
  withdrawalMonth?: number | null;
  payoutStatus?: string | null;
  hasWon?: number | boolean | null;
  isShared?: boolean;
  sharePct?: number | null;
  sharedTotalPaise?: number | null;
  slotHolderName?: string | null;
  monthNumber: number;
  dueDate: string;
  billedPaise: number;
  paidPaise: number;
  pendingPaise: number;
  status: 'PAID' | 'PARTIALLY_PAID' | 'UNPAID';
}

export interface CumulativeMonthlyStatementResult {
  selectedMonth: string; // YYYY-MM
  selectedMonthLabel: string; // e.g. "January 2027"
  generatedDate: string; // YYYY-MM-DD (IST)
  statementNumber: string;
  isPaymentReceivedInSelectedMonth: boolean;
  carriedForwardMonths: CarriedForwardMonthBreakdown[];
  currentMonthItems: CurrentMonthItemBreakdown[];
  paymentsIncluded: CumulativePaymentRecordInput[];
  summary: {
    openingPendingPaise: number;
    previousBilledPaise: number;
    previousPaidPaise: number;
    currentMonthBillPaise: number;
    currentMonthPaidPaise: number;
    currentMonthPendingPaise: number;
    totalAmountDuePaise: number;
    cumulativeBilledPaise: number;
    cumulativePaidPaise: number;
    closingPendingPaise: number;
  };
}

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;

export function formatYearMonthLabel(yearMonth: string): string {
  const mMatch = /^(\d{4})-(0[1-9]|1[0-2])$/.exec((yearMonth || '').trim());
  if (!mMatch) return yearMonth;
  const year = Number(mMatch[1]);
  const monthIdx = Number(mMatch[2]) - 1;
  return `${MONTH_NAMES[monthIdx]} ${year}`;
}

function sanitizeStatementFilenamePrefix(customerName: string, selectedMonth: string): string {
  const cleanCustomer =
    (customerName || 'Customer')
      .trim()
      .replace(/[^\w\s-]/g, '')
      .replace(/\s+/g, '_')
      .replace(/_+/g, '_')
      .replace(/^_|_$/g, '') || 'Customer';
  const monthLabel = formatYearMonthLabel(selectedMonth).replace(/\s+/g, '_');
  return `${cleanCustomer}_${monthLabel}`;
}

export function buildStatementFilename(customerName: string, selectedMonth: string): string {
  return `${sanitizeStatementFilenamePrefix(customerName, selectedMonth)}_Statement.pdf`;
}

export function buildMonthlyBillImageFilename(customerName: string, selectedMonth: string): string {
  return `${sanitizeStatementFilenamePrefix(customerName, selectedMonth)}_Statement.png`;
}

export function buildStatementImageFilename(customerName: string, selectedMonth: string): string {
  return `${sanitizeStatementFilenamePrefix(customerName, selectedMonth)}_Receipt.png`;
}

/**
 * Computes deterministic, integer-paise cumulative monthly billing & carry-forward balances
 * for a single customer and selected billing month (`YYYY-MM`).
 *
 * Financial rules enforced:
 * - Only dues with `due_date.slice(0, 7) <= selectedMonth` are eligible (no future months).
 * - Only previous months (`< selectedMonth`) with unpaid balance (`> 0`) are carried forward.
 * - Fully paid previous months (`pendingPaise === 0`) are excluded from carried-forward pending items.
 * - Reversals & unverified payments are reflected in `amount_paid_paise` (authoritative due settlement).
 * - `totalAmountDuePaise = openingPendingPaise + currentMonthBillPaise`
 * - `closingPendingPaise = totalAmountDuePaise - currentMonthPaidPaise` (= `openingPendingPaise + currentMonthPendingPaise`).
 */
export function computeCumulativeMonthlyStatement(params: {
  customerCode: string;
  selectedMonth: string;
  dues: CumulativeDueInput[];
  payments?: CumulativePaymentRecordInput[];
  generatedDate?: string;
}): CumulativeMonthlyStatementResult {
  const { customerCode, selectedMonth, dues, payments = [] } = params;
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(selectedMonth)) {
    throw new Error('Selected billing month must be in YYYY-MM format.');
  }

  const generatedDate = params.generatedDate || businessNow().date;

  // Deduplicate due rows cleanly (supports multiple allocations only if distinct allocation ids).
  const dedupedDues = new Map<string, CumulativeDueInput>();
  for (const d of dues) {
    const key = `${d.chit_category}:${d.due_id}:${d.shared_due_allocation_id ?? 0}`;
    if (!dedupedDues.has(key)) {
      dedupedDues.set(key, d);
    }
  }

  const eligibleDues = Array.from(dedupedDues.values())
    .filter((d) => {
      const ym = String(d.due_date || '').slice(0, 7);
      return /^\d{4}-\d{2}$/.test(ym) && ym <= selectedMonth;
    })
    .sort(
      (a, b) =>
        a.due_date.localeCompare(b.due_date) ||
        a.group_name.localeCompare(b.group_name, 'en', { numeric: true }) ||
        a.membership_id - b.membership_id ||
        a.due_id - b.due_id,
    );

  // Bucket prior dues (< selectedMonth) by YYYY-MM
  const priorByMonth = new Map<string, CarriedForwardMonthBreakdown>();
  const currentMonthItems: CurrentMonthItemBreakdown[] = [];

  let previousBilledPaise = 0;
  let previousPaidPaise = 0;
  let openingPendingPaise = 0;

  let currentMonthBillPaise = 0;
  let currentMonthPaidPaise = 0;
  let currentMonthPendingPaise = 0;

  for (const d of eligibleDues) {
    const ym = String(d.due_date).slice(0, 7);
    const billed = Math.max(0, Math.round(Number(d.installment_paise || 0)));
    const paid = Math.max(0, Math.min(billed, Math.round(Number(d.amount_paid_paise || 0))));
    const rawPending = Math.max(0, billed - paid);
    const pending =
      d.max_collectible_paise !== undefined && d.max_collectible_paise !== null
        ? Math.min(rawPending, Math.max(0, Math.round(Number(d.max_collectible_paise))))
        : rawPending;
    const isSharedRow = Boolean(d.is_shared);

    if (ym < selectedMonth) {
      previousBilledPaise += billed;
      previousPaidPaise += paid;
      openingPendingPaise += pending;

      if (pending > 0) {
        let bucket = priorByMonth.get(ym);
        if (!bucket) {
          bucket = {
            yearMonth: ym,
            monthLabel: formatYearMonthLabel(ym),
            billedPaise: 0,
            paidPaise: 0,
            pendingPaise: 0,
            dues: [],
          };
          priorByMonth.set(ym, bucket);
        }
        bucket.billedPaise += billed;
        bucket.paidPaise += paid;
        bucket.pendingPaise += pending;
        bucket.dues.push({
          chitCategory: d.chit_category,
          dueId: d.due_id,
          ...(d.membership_id !== undefined ? { membershipId: d.membership_id } : {}),
          membershipCode: d.membership_code,
          groupName: d.group_name,
          ...(d.group_start_date !== undefined ? { groupStartDate: d.group_start_date } : {}),
          ...(d.chit_value_paise !== undefined ? { chitValuePaise: d.chit_value_paise } : {}),
          ...(d.duration_months !== undefined ? { durationMonths: d.duration_months } : {}),
          ...(d.withdrawal_month !== undefined ? { withdrawalMonth: d.withdrawal_month } : {}),
          ...(d.payout_status !== undefined ? { payoutStatus: d.payout_status } : {}),
          ...(d.has_won !== undefined ? { hasWon: d.has_won } : {}),
          ...(isSharedRow ? { isShared: true } : {}),
          ...(d.share_pct !== undefined ? { sharePct: d.share_pct } : {}),
          ...(d.shared_total_paise !== undefined ? { sharedTotalPaise: d.shared_total_paise } : {}),
          slotHolderName: d.slot_holder_name ?? null,
          monthNumber: d.month_number,
          dueDate: formatDateDDMMYYYY(d.due_date),
          billedPaise: billed,
          paidPaise: paid,
          pendingPaise: pending,
        });
      }
    } else if (ym === selectedMonth) {
      currentMonthBillPaise += billed;
      currentMonthPaidPaise += paid;
      currentMonthPendingPaise += pending;

      currentMonthItems.push({
        chitCategory: d.chit_category,
        dueId: d.due_id,
        membershipId: d.membership_id,
        membershipCode: d.membership_code,
        groupName: d.group_name,
        groupCode: d.group_code ?? null,
        ...(d.group_start_date !== undefined ? { groupStartDate: d.group_start_date } : {}),
        ...(d.chit_value_paise !== undefined ? { chitValuePaise: d.chit_value_paise } : {}),
        ...(d.duration_months !== undefined ? { durationMonths: d.duration_months } : {}),
        ...(d.withdrawal_month !== undefined ? { withdrawalMonth: d.withdrawal_month } : {}),
        ...(d.payout_status !== undefined ? { payoutStatus: d.payout_status } : {}),
        ...(d.has_won !== undefined ? { hasWon: d.has_won } : {}),
        ...(isSharedRow ? { isShared: true } : {}),
        ...(d.share_pct !== undefined ? { sharePct: d.share_pct } : {}),
        ...(d.shared_total_paise !== undefined ? { sharedTotalPaise: d.shared_total_paise } : {}),
        slotHolderName: d.slot_holder_name ?? null,
        monthNumber: d.month_number,
        dueDate: d.due_date,
        billedPaise: billed,
        paidPaise: paid,
        pendingPaise: pending,
        status: pending <= 0 ? 'PAID' : paid > 0 ? 'PARTIALLY_PAID' : 'UNPAID',
      });
    }
  }

  const carriedForwardMonths = Array.from(priorByMonth.values()).sort((a, b) =>
    a.yearMonth.localeCompare(b.yearMonth),
  );

  const totalAmountDuePaise = openingPendingPaise + currentMonthBillPaise;
  const cumulativeBilledPaise = previousBilledPaise + currentMonthBillPaise;
  const cumulativePaidPaise = previousPaidPaise + currentMonthPaidPaise;
  const closingPendingPaise = Math.min(
    Math.max(0, totalAmountDuePaise - currentMonthPaidPaise),
    openingPendingPaise + currentMonthPendingPaise,
  );

  const eligiblePaymentKeys = new Set(
    eligibleDues.map((d) => `${d.chit_category}:${d.due_id}`),
  );
  const paymentsIncluded = payments.filter(
    (p) =>
      p.payment_status === 'COMPLETED' &&
      p.due_year_month <= selectedMonth &&
      eligiblePaymentKeys.has(`${p.chit_category}:${p.due_id}`),
  );

  const safeCust = (customerCode || 'CUS').replace(/[^\w-]/g, '');
  const statementNumber = `STMT-${safeCust}-${selectedMonth.replace('-', '')}`;

  return {
    selectedMonth,
    selectedMonthLabel: formatYearMonthLabel(selectedMonth),
    generatedDate,
    statementNumber,
    isPaymentReceivedInSelectedMonth: currentMonthPaidPaise > 0,
    carriedForwardMonths,
    currentMonthItems,
    paymentsIncluded,
    summary: {
      openingPendingPaise,
      previousBilledPaise,
      previousPaidPaise,
      currentMonthBillPaise,
      currentMonthPaidPaise,
      currentMonthPendingPaise,
      totalAmountDuePaise,
      cumulativeBilledPaise,
      cumulativePaidPaise,
      closingPendingPaise,
    },
  };
}

export interface CombinedAllocatableDueInput extends CumulativeDueInput {
  fixed_customer_id?: number | null;
  bid_member_id?: number | null;
}

export interface CombinedFifoAllocation {
  chitCategory: 'FIXED' | 'BID';
  dueId: number;
  membershipId: number;
  membershipCode: string;
  groupName: string;
  monthNumber: number;
  dueDate: string;
  dueYearMonth: string;
  openBalancePaise: number;
  allocatedPaise: number;
  newPaidPaise: number;
  remainingDuePaise: number;
  newStatus: 'PAID' | 'PARTIALLY_PAID';
}

/**
 * Deterministically allocates a lump-sum payment across eligible unpaid dues up to
 * `selectedMonth` (`<= selectedMonth`) in strict chronological FIFO order (oldest month first).
 * Never double-counts previously settled balances or exceeds open due balances.
 */
export function computeCombinedFifoAllocations(params: {
  selectedMonth: string;
  dues: CombinedAllocatableDueInput[];
  paymentAmountPaise: number;
}): {
  totalPendingPaise: number;
  allocations: CombinedFifoAllocation[];
  remainingUnallocatedPaise: number;
} {
  const { selectedMonth, dues, paymentAmountPaise } = params;
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(selectedMonth)) {
    throw new Error('Selected billing month must be in YYYY-MM format.');
  }
  if (!Number.isSafeInteger(paymentAmountPaise) || paymentAmountPaise <= 0) {
    throw new Error('Payment amount must be a positive integer in paise.');
  }

  const deduped = new Map<string, CombinedAllocatableDueInput>();
  for (const d of dues) {
    const key = `${d.chit_category}:${d.due_id}:${d.shared_due_allocation_id ?? 0}`;
    if (!deduped.has(key)) deduped.set(key, d);
  }

  const pendingDues = Array.from(deduped.values())
    .map((d) => {
      const billed = Math.max(0, Math.round(Number(d.installment_paise || 0)));
      const paid = Math.max(0, Math.min(billed, Math.round(Number(d.amount_paid_paise || 0))));
      const rawOpen = Math.max(0, billed - paid);
      const open =
        d.max_collectible_paise !== undefined && d.max_collectible_paise !== null
          ? Math.min(rawOpen, Math.max(0, Math.round(Number(d.max_collectible_paise))))
          : rawOpen;
      return { raw: d, billed, paid, open, ym: String(d.due_date || '').slice(0, 7) };
    })
    .filter((entry) => /^\d{4}-\d{2}$/.test(entry.ym) && entry.ym <= selectedMonth && entry.open > 0)
    .sort(
      (a, b) =>
        a.raw.due_date.localeCompare(b.raw.due_date) ||
        a.raw.group_name.localeCompare(b.raw.group_name, 'en', { numeric: true }) ||
        a.raw.membership_id - b.raw.membership_id ||
        a.raw.due_id - b.raw.due_id,
    );

  const totalPendingPaise = pendingDues.reduce((sum, entry) => sum + entry.open, 0);
  if (totalPendingPaise <= 0) {
    throw new Error('No pending dues remain for the selected billing month.');
  }
  if (paymentAmountPaise > totalPendingPaise) {
    throw new Error(
      `Payment amount (₹${(paymentAmountPaise / 100).toLocaleString('en-IN')}) exceeds combined outstanding balance (₹${(totalPendingPaise / 100).toLocaleString('en-IN')}).`,
    );
  }

  let rem = paymentAmountPaise;
  const allocations: CombinedFifoAllocation[] = [];
  for (const entry of pendingDues) {
    if (rem <= 0) break;
    const alloc = Math.min(entry.open, rem);
    const newPaid = entry.paid + alloc;
    const remDue = Math.max(0, entry.billed - newPaid);
    allocations.push({
      chitCategory: entry.raw.chit_category,
      dueId: entry.raw.due_id,
      membershipId: entry.raw.membership_id,
      membershipCode: entry.raw.membership_code,
      groupName: entry.raw.group_name,
      monthNumber: entry.raw.month_number,
      dueDate: entry.raw.due_date,
      dueYearMonth: entry.ym,
      openBalancePaise: entry.open,
      allocatedPaise: alloc,
      newPaidPaise: newPaid,
      remainingDuePaise: remDue,
      newStatus: remDue <= 0 ? 'PAID' : 'PARTIALLY_PAID',
    });
    rem -= alloc;
  }

  return {
    totalPendingPaise,
    allocations,
    remainingUnallocatedPaise: rem,
  };
}
