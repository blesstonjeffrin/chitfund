import { api } from './api';
import type {
  CustomerMonthSlotSummary,
  HistoryRow,
  MonthlyStatementPdfPayload,
  ReceiptPdfPayload,
} from './pdfGenerator';

interface ReceiptDetailPayload {
  history?: HistoryRow[];
  receipt: {
    receipt_number: string;
    payment_status: string;
    customer_name: string;
    slot_holder_name?: string | null;
    customer_code: string;
    customer_mobile: string;
    membership_code?: string | null;
    group_code?: string | null;
    group_name: string;
    chit_category: 'FIXED' | 'BID';
    month_number: number;
    issued_date: string;
    amount_paise: number;
    remaining_outstanding_paise?: number | null;
    remaining_months: number;
    payment_method: string;
    transaction_ref: string | null;
    group_start_date?: string | null;
    chit_value_paise?: number | null;
    withdrawal_month?: number | null;
    payout_status?: string | null;
    due_date?: string | null;
    customer_month_slots?: CustomerMonthSlotSummary[];
    is_shared?: boolean;
    share_pct?: number | null;
    holder_share_paise?: number | null;
    shared_total_paise?: number | null;
  };
  company: {
    company_name: string;
    address: string;
    phone: string;
    email: string;
    receipt_footer_note: string;
  };
}

export async function getInstallmentReceipt(receiptId: number, info: {
  memberNumber?: string | null; groupCode?: string | null;
}): Promise<ReceiptPdfPayload> {
  const d = await api.get<ReceiptDetailPayload>(`/api/payments/receipts/${receiptId}`);
  return receiptPayload(d, info);
}

export async function getMonthlyBill(category: 'FIXED' | 'BID', dueId: number) {
  return receiptPayload(await api.get<ReceiptDetailPayload>('/api/payments/bills/' + category + '/' + dueId), {});
}

export async function getCumulativeMonthlyStatement(
  customerId: number,
  month: string,
): Promise<MonthlyStatementPdfPayload> {
  return api.get<MonthlyStatementPdfPayload>(
    `/api/payments/customers/${customerId}/monthly-statement?month=${encodeURIComponent(month)}`,
  );
}

export function receiptPayload(d: ReceiptDetailPayload, info: {
  memberNumber?: string | null; groupCode?: string | null;
} = {}): ReceiptPdfPayload {
  return {
    history: d.history ?? [],
    status: d.receipt.payment_status,
    receiptNumber: d.receipt.receipt_number,
    companyName: d.company.company_name,
    companyAddress: d.company.address,
    companyPhone: d.company.phone,
    companyEmail: d.company.email,
    customerName: d.receipt.customer_name,
    slotHolderName: d.receipt.slot_holder_name ?? null,
    customerCode: d.receipt.customer_code,
    customerMobile: d.receipt.customer_mobile,
    memberNumber: d.receipt.membership_code || info.memberNumber,
    groupName: d.receipt.group_name,
    groupCode: d.receipt.group_code || info.groupCode,
    chitCategory: d.receipt.chit_category,
    monthNumber: d.receipt.month_number,
    issuedDate: d.receipt.issued_date,
    amountPaise: d.receipt.amount_paise,
    remainingOutstandingPaise: d.receipt.remaining_outstanding_paise ?? null,
    remainingMonths: d.receipt.remaining_months,
    paymentMethod: d.receipt.payment_method,
    transactionRef: d.receipt.transaction_ref,
    groupStartDate: d.receipt.group_start_date ?? null,
    chitValuePaise: d.receipt.chit_value_paise ?? null,
    withdrawalMonth: d.receipt.withdrawal_month ?? null,
    payoutStatus: d.receipt.payout_status ?? null,
    dueDate: d.receipt.due_date ?? null,
    customerMonthSlots: d.receipt.customer_month_slots ?? [],
    isShared: Boolean(d.receipt.is_shared),
    sharePct: d.receipt.share_pct ?? null,
    holderSharePaise: d.receipt.holder_share_paise ?? null,
    sharedTotalPaise: d.receipt.shared_total_paise ?? null,
    footerNote: d.receipt.payment_status === 'UNPAID' ? 'Monthly bill. Please retain your receipt after payment.' : d.company.receipt_footer_note,
  };
}
