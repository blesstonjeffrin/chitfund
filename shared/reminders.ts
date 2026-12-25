import { formatDateDDMMYYYY } from './businessDate';
import { formatINR } from './money';

export function isDemoContactMobile(mobile?: string | null): boolean {
  const digits = (mobile || '').replace(/\D/g, '');
  return /^000\d{7,}$/.test(digits);
}

export function whatsappNumber(mobile: string) {
  if (isDemoContactMobile(mobile)) return '';
  const number = (mobile || '').trim().replace(/[\s()-]/g, '');
  if (/^0?[6-9]\d{9}$/.test(number)) return '91' + number.slice(-10);
  if (/^(?:\+?91|0091)[6-9]\d{9}$/.test(number)) return '91' + number.slice(-10);
  return /^\+(?!91)[1-9]\d{7,14}$/.test(number) ? number.slice(1) : '';
}

export type WhatsAppPhoneValidation =
  | { ok: true; phone: string }
  | { ok: false; reason: 'MISSING' | 'INVALID' | 'DEMO'; error: string };

/**
 * Normalizes a customer's registered phone number for WhatsApp click-to-chat
 * with user-friendly validation errors (no silent failures).
 */
export function validateWhatsAppPhone(mobile?: string | null): WhatsAppPhoneValidation {
  const raw = (mobile || '').trim();
  if (!raw) {
    return {
      ok: false,
      reason: 'MISSING',
      error: 'Customer mobile number is missing. Please add a valid 10-digit Indian mobile number.',
    };
  }
  if (isDemoContactMobile(raw)) {
    return {
      ok: false,
      reason: 'DEMO',
      error: 'WhatsApp is unavailable for anonymized demo phone numbers. Update with a valid mobile number.',
    };
  }
  const phone = whatsappNumber(raw);
  if (!phone) {
    return {
      ok: false,
      reason: 'INVALID',
      error: 'Customer mobile number is invalid. Enter a valid 10-digit Indian number (+91).',
    };
  }
  return { ok: true, phone };
}

export interface PaymentReceiptWhatsAppParams {
  customerName?: string | null;
  customerMobile?: string | null;
  amountPaise: number;
  paymentDate: string;
  receiptNumber?: string | null;
  groupName?: string | null;
  monthNumber?: number | null;
  transactionRef?: string | null;
}

export type PaymentReceiptWhatsAppResult =
  | { ok: true; phone: string; message: string; url: string }
  | { ok: false; error: string; phone: ''; message: ''; url: '' };

/**
 * Builds an official https://wa.me/ click-to-chat link opening the customer's
 * direct WhatsApp conversation with an empty message composer (no text query parameter,
 * no default message, never auto-sends).
 */
export function buildPaymentReceiptWhatsAppLink(
  params: PaymentReceiptWhatsAppParams,
): PaymentReceiptWhatsAppResult {
  if (!Number.isFinite(params.amountPaise) || params.amountPaise <= 0) {
    return {
      ok: false,
      error: 'Payment amount is missing or invalid for WhatsApp receipt sharing.',
      phone: '',
      message: '',
      url: '',
    };
  }
  const rawDate = (params.paymentDate || '').trim();
  if (!rawDate) {
    return {
      ok: false,
      error: 'Payment date is missing for WhatsApp receipt sharing.',
      phone: '',
      message: '',
      url: '',
    };
  }

  const phoneCheck = validateWhatsAppPhone(params.customerMobile);
  if (!phoneCheck.ok) {
    return {
      ok: false,
      error: phoneCheck.error,
      phone: '',
      message: '',
      url: '',
    };
  }

  return {
    ok: true,
    phone: phoneCheck.phone,
    message: '',
    url: `https://wa.me/${phoneCheck.phone}`,
  };
}

export interface MonthlyBillWhatsAppParams {
  customerName?: string | null;
  customerMobile?: string | null;
  month: string; // YYYY-MM
  totalPaise: number;
  paidPaise: number;
  remainingPaise: number;
  openingPendingPaise?: number;
  groupNames?: string[];
}

/**
 * Builds an official https://wa.me/ click-to-chat link opening the customer's
 * direct WhatsApp conversation with an empty message composer (reuses phone
 * validation & country-code normalization, no text parameter).
 */
export function buildMonthlyBillWhatsAppLink(
  params: MonthlyBillWhatsAppParams,
): PaymentReceiptWhatsAppResult {
  if (!params.month || !/^\d{4}-\d{2}$/.test(params.month)) {
    return {
      ok: false,
      error: 'Valid billing month is required for WhatsApp sharing.',
      phone: '',
      message: '',
      url: '',
    };
  }
  if (!Number.isFinite(params.totalPaise) || params.totalPaise <= 0) {
    return {
      ok: false,
      error: 'No monthly installment records available to share via WhatsApp.',
      phone: '',
      message: '',
      url: '',
    };
  }

  const phoneCheck = validateWhatsAppPhone(params.customerMobile);
  if (!phoneCheck.ok) {
    return {
      ok: false,
      error: phoneCheck.error,
      phone: '',
      message: '',
      url: '',
    };
  }

  return {
    ok: true,
    phone: phoneCheck.phone,
    message: '',
    url: `https://wa.me/${phoneCheck.phone}`,
  };
}

export interface ReminderDue {
  customer_name: string; group_name: string; month_number: number;
  balance_paise: number; due_date: string; customer_mobile: string;
}
export function reminder(due: ReminderDue, tamil: boolean) {
  const name = due.customer_name.trim();
  const group = due.group_name.trim();
  const month = String(due.month_number);
  const amount = formatINR(due.balance_paise);
  const date = due.due_date.split('-').reverse().join('-');
  const text = tamil
    ? `வணக்கம் ${name}, ${group} சீட்டின் ${month}ஆம் மாதத் தவணையில் செலுத்த வேண்டிய தொகை ${amount}. கடைசி தேதி ${date}. ஏற்கனவே செலுத்தியிருந்தால் இந்தச் செய்தியைப் புறக்கணிக்கவும். நன்றி.`
    : `Hello ${name}, your remaining payment for ${group}, month ${month}, is ${amount}. Due date: ${date}. If you have already paid, please ignore this reminder. Thank you.`;
  const phone = whatsappNumber(due.customer_mobile);
  return { phone, text, values: [name, group, month, amount, date],
    url: phone && due.balance_paise > 0 ? 'https://wa.me/' + phone + '?text=' + encodeURIComponent(text) : '' };
}

export interface InstallmentWhatsAppParams {
  customerName: string;
  customerMobile: string;
  groupName: string;
  monthNumber: number;
  amountPaise: number;
  dueDate: string;
  paymentDate?: string | null;
  status: 'PAID' | 'PENDING' | 'PARTIALLY_PAID' | 'OVERDUE';
  receiptNumber?: string | null;
}

/**
 * Generates a respectful WhatsApp Click-to-Chat URL (never auto-sends).
 */
export function buildInstallmentWhatsAppLink(params: InstallmentWhatsAppParams) {
  const name = params.customerName.trim();
  const group = params.groupName.trim();
  const month = String(params.monthNumber);
  const amount = formatINR(params.amountPaise);
  const dueDate = params.dueDate ? params.dueDate.split('-').reverse().join('-') : '';
  const paymentDate = params.paymentDate ? params.paymentDate.split('-').reverse().join('-') : dueDate;
  const phone = whatsappNumber(params.customerMobile);

  let message: string;
  if (params.status === 'PAID') {
    message = [
      `Dear ${name},`,
      '',
      'Thank you for your payment.',
      '',
      `We are pleased to confirm that we have received your installment payment for ${group}, Month ${month}.`,
      '',
      `Payment Amount: ${amount}`,
      `Payment Date: ${paymentDate}`,
      `Receipt Number: ${params.receiptNumber || 'Recorded'}`,
      '',
      'Thank you for your continued trust and cooperation.',
      '',
      'Regards,',
      'ChitPro Administration',
    ].join('\n');
  } else if (params.status === 'OVERDUE') {
    message = [
      `Dear ${name},`,
      '',
      'We hope you are doing well.',
      '',
      `We would like to kindly remind you that your monthly installment for ${group}, Month ${month} was due on ${dueDate} and is currently unpaid.`,
      '',
      `Pending Installment Amount: ${amount}`,
      '',
      'We kindly request you to arrange the payment at your earliest convenience.',
      '',
      'If you have already made the payment, please ignore this reminder.',
      '',
      'Thank you for your cooperation.',
      '',
      'Regards,',
      'ChitPro Administration',
    ].join('\n');
  } else {
    message = [
      `Dear ${name},`,
      '',
      'We hope you are doing well.',
      '',
      `This is a gentle reminder regarding your monthly installment for ${group}, Month ${month}.`,
      '',
      `The pending installment amount is ${amount}, and the due date is ${dueDate}.`,
      '',
      'We kindly request you to make the payment at your convenience.',
      '',
      'If you have already made the payment, please ignore this reminder.',
      '',
      'Thank you for your cooperation.',
      '',
      'Regards,',
      'ChitPro Administration',
    ].join('\n');
  }

  return {
    phone,
    message,
    url: phone ? `https://wa.me/${phone}?text=${encodeURIComponent(message)}` : '',
  };
}
