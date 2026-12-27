import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { businessNow, formatDateDDMMYYYY } from '@shared/businessDate';
import {
  buildMonthlyBillImageFilename,
  buildStatementFilename,
  computeCumulativeMonthlyStatement,
  type CumulativeMonthlyStatementResult,
} from '@shared/cumulativeMonthlyStatement';
import { formatSharedGroupName } from '@shared/sharedMembership';
import { formatIndianInteger } from '@shared/money';
import type { BillDetails } from './customerBill';
import { isTamil } from './language';
import { saveOrShareBlob } from './mobileDownload';
import type { ReceiptPdfPayload } from './pdfGenerator';
import type { ScheduledDue } from '@/components/CustomerMonthlyPayments';

export interface ReferenceBillRow {
  slNo: number;
  customerName: string;
  groupName: string;
  startMonthLabel: string;
  chitLabel: string;
  chitMonth: number | string;
  bidMonth: string;
  chitTakenMonth: string;
  statusText: string;
  amountPaise: number;
  isCollected: boolean;
  highlightRed?: boolean;
}

export interface PendingBreakdownEntry {
  dueMonthLabel: string;
  groupName: string;
  monthNumber: number;
  billedPaise: number;
  paidPaise: number;
  pendingPaise: number;
}

export interface ReferenceBillModel {
  companyBanner: string;
  monthBanner: string;
  footerLabel: string;
  rows: ReferenceBillRow[];
  totalPaise: number;
  metaLineLeft: string;
  metaLineRight: string;
  legendRedLabel?: string;
  legendWhiteLabel?: string;
  customerSummaryLine?: string;
  financialSummaryLine?: string;
  pendingBreakdownItems?: string[];
  pendingBreakdownRows?: PendingBreakdownEntry[];
  previousPendingPaise?: number;
  currentMonthBillPaise?: number;
  currentMonthPaidPaise?: number;
  currentMonthPendingPaise?: number;
  filenamePng?: string;
  filenamePdf?: string;
}

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;
const FULL_MONTHS = [
  'JANUARY',
  'FEBRUARY',
  'MARCH',
  'APRIL',
  'MAY',
  'JUNE',
  'JULY',
  'AUGUST',
  'SEPTEMBER',
  'OCTOBER',
  'NOVEMBER',
  'DECEMBER',
] as const;

function formatShortMonthYear(isoDate?: string | null): string {
  if (!isoDate || isoDate.length < 7) return '';
  const year = isoDate.slice(0, 4);
  const monthIdx = Number(isoDate.slice(5, 7)) - 1;
  if (monthIdx < 0 || monthIdx > 11 || !year) return isoDate;
  return `${SHORT_MONTHS[monthIdx]}-${year}`;
}

function formatBannerMonthYear(billedYearMonthOrIso?: string | null): { full: string; footer: string; year: string } {
  const raw = (billedYearMonthOrIso || '').trim();
  const billedYm = raw.length >= 7 ? raw.slice(0, 7) : `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}`;
  const billedYear = /^\d{4}/.test(billedYm) ? billedYm.slice(0, 4) : String(new Date().getFullYear());
  const billedIdx = Math.max(0, Math.min(11, Number(billedYm.slice(5, 7)) - 1));

  // Header month directly matches the selected/billed receipt month (e.g., 2026-12 -> DECEMBER - 2026).
  return {
    full: `${FULL_MONTHS[billedIdx]} - ${billedYear}`,
    footer: `CHIT AMOUNT - ${SHORT_MONTHS[billedIdx].toUpperCase()}-${billedYear}`,
    year: billedYear,
  };
}

function formatChitLakhLabel(chitValuePaise?: number | null, groupName?: string): string {
  if (chitValuePaise && chitValuePaise > 0) {
    const lakhs = chitValuePaise / (100_000 * 100);
    if (Number.isInteger(lakhs)) return `${lakhs}-LAKH`;
    return `${lakhs.toFixed(1)}-LAKH`;
  }
  const upper = (groupName || '').trim().toUpperCase();
  if (upper.startsWith('A')) return '1-LAKH';
  if (upper.startsWith('B')) return '2-LAKH';
  if (upper.startsWith('C')) return '5-LAKH';
  if (upper.startsWith('D')) return '10-LAKH';
  if (upper.startsWith('E')) return '5-LAKH';
  return '-';
}

function formatWholeAmount(paise: number): string {
  const roundedRupees = Math.round(paise / 100);
  return formatIndianInteger(roundedRupees);
}

/**
 * Exclusive Chit Taken Month color rule:
 * - If Chit Taken Month is empty/null/<=0 -> WHITE for all months.
 * - If Chit Month < Chit Taken Month -> WHITE.
 * - If Chit Month >= Chit Taken Month -> RED.
 * Payment status never alters this color.
 */
export function getChitMonthColor(
  chitMonth: number,
  chitTakenMonth: number | null | undefined,
): 'RED' | 'WHITE' {
  if (
    chitTakenMonth === null ||
    chitTakenMonth === undefined ||
    !Number.isFinite(chitTakenMonth) ||
    chitTakenMonth <= 0
  ) {
    return 'WHITE';
  }
  return chitMonth >= chitTakenMonth ? 'RED' : 'WHITE';
}

export function resolveEffectiveChitTakenMonth(params: {
  chitCategory: 'FIXED' | 'BID';
  withdrawalMonth?: number | null;
  hasWon?: number | boolean | null;
}): number | null {
  if (params.chitCategory === 'BID' && (params.hasWon === false || params.hasWon === 0)) {
    return null;
  }
  const taken = params.withdrawalMonth;
  if (taken === null || taken === undefined || !Number.isFinite(taken) || taken <= 0) {
    return null;
  }
  return Math.trunc(taken);
}

/**
 * Determines whether a member slot has taken/collected their chit as of `monthNumber`
 * (RED = Chit Taken Month reached or passed, WHITE = Not Taken Yet).
 * Never depends on payment status (PAID / UNPAID / PARTIAL).
 */
export function isSlotCollectedOrTaken(params: {
  chitCategory: 'FIXED' | 'BID';
  monthNumber: number;
  withdrawalMonth?: number | null;
  payoutStatus?: string | null;
  hasWon?: number | boolean | null;
}): boolean {
  const effectiveTaken = resolveEffectiveChitTakenMonth(params);
  return getChitMonthColor(params.monthNumber, effectiveTaken) === 'RED';
}

export function buildReferenceBillFromReceiptPayload(data: ReceiptPdfPayload): ReferenceBillModel {
  const slots = data.customerMonthSlots && data.customerMonthSlots.length > 0 ? data.customerMonthSlots : null;
  const targetYearMonth = (data.dueDate || data.issuedDate || '').slice(0, 7);
  const banner = formatBannerMonthYear(targetYearMonth);
  const companyName = (data.companyName || 'ALAIAMMAN CHIT FUND').toUpperCase();

  let rows: ReferenceBillRow[];
  if (slots) {
    rows = slots.map((s, idx) => {
      const collected = isSlotCollectedOrTaken({
        chitCategory: s.chit_category,
        monthNumber: s.month_number,
        withdrawalMonth: s.withdrawal_month,
        payoutStatus: s.payout_status,
      });
      const isPending = s.balance_paise > 0;
      return {
        slNo: idx + 1,
        customerName: (s.slot_holder_name || data.customerName || '').toUpperCase(),
        groupName: formatSharedGroupName(s.group_name, s.is_shared),
        startMonthLabel: formatShortMonthYear(s.group_start_date),
        chitLabel: formatChitLakhLabel(s.chit_value_paise, s.group_name),
        chitMonth: s.month_number,
        bidMonth: s.chit_category === 'BID' ? `M${s.month_number}` : '',
        chitTakenMonth: collected && s.withdrawal_month ? String(s.withdrawal_month) : '',
        statusText: isPending ? (s.amount_paid_paise > 0 ? 'PARTIAL' : '') : 'PAID',
        amountPaise: s.balance_paise > 0 ? s.installment_paise : s.amount_paid_paise || s.installment_paise,
        isCollected: collected,
      };
    });
  } else {
    const collected = isSlotCollectedOrTaken({
      chitCategory: data.chitCategory,
      monthNumber: data.monthNumber,
      withdrawalMonth: data.withdrawalMonth,
      payoutStatus: data.payoutStatus,
    });
    rows = [
      {
        slNo: 1,
        customerName: (data.slotHolderName || data.customerName || '').toUpperCase(),
        groupName: formatSharedGroupName(data.groupName, data.isShared),
        startMonthLabel: formatShortMonthYear(data.groupStartDate),
        chitLabel: formatChitLakhLabel(data.chitValuePaise, data.groupName),
        chitMonth: data.monthNumber,
        bidMonth: data.chitCategory === 'BID' ? `M${data.monthNumber}` : '',
        chitTakenMonth: collected && data.withdrawalMonth ? String(data.withdrawalMonth) : '',
        statusText: data.status === 'UNPAID' ? 'PENDING' : data.status === 'REVERSED' ? 'REVERSED' : 'PAID',
        amountPaise: data.amountPaise,
        isCollected: collected,
      },
    ];
  }

  const totalPaise = rows.reduce((sum, r) => sum + r.amountPaise, 0);
  const receiptLabel = data.status === 'UNPAID' ? `Bill #: ${data.receiptNumber}` : `Receipt #: ${data.receiptNumber}`;
  const shareInfo =
    data.isShared && data.sharePct != null
      ? ` · Shared (${data.sharePct}% share${data.holderSharePaise != null ? `: ₹${formatWholeAmount(data.holderSharePaise)}` : ''})`
      : '';
  const methodInfo =
    data.status !== 'UNPAID' && data.paymentMethod && data.paymentMethod !== '-'
      ? ` · ${data.paymentMethod.replaceAll('_', ' ')}: ₹${formatWholeAmount(data.amountPaise)}`
      : '';
  const pendingInfo =
    data.remainingOutstandingPaise != null && data.remainingOutstandingPaise > 0
      ? ` · Pending: ₹${formatWholeAmount(data.remainingOutstandingPaise)}`
      : '';

  return {
    companyBanner: `${companyName} - ${banner.year}`,
    monthBanner: banner.full,
    footerLabel: banner.footer,
    rows,
    totalPaise,
    metaLineLeft: `${data.customerCode} · ${data.customerMobile || ''}${data.companyPhone ? ` · Ph: ${data.companyPhone}` : ''}`,
    metaLineRight: `${receiptLabel} · Date: ${formatDateDDMMYYYY(data.issuedDate)}${shareInfo}${methodInfo}${pendingInfo}`,
  };
}

export function buildReferenceBillFromMonthlySchedule(
  details: BillDetails,
  schedule: ScheduledDue[],
  month: string,
  statementOverride?: Pick<
    CumulativeMonthlyStatementResult,
    'carriedForwardMonths' | 'currentMonthItems' | 'summary'
  > & { generatedDate?: string } | null,
): ReferenceBillModel {
  const banner = formatBannerMonthYear(month);
  const companyName = 'ALAIAMMAN CHIT FUND';

  const statement =
    statementOverride ??
    computeCumulativeMonthlyStatement({
      customerCode: details.customer.customer_code,
      selectedMonth: month,
      dues: schedule,
    });

  const scheduleByKey = new Map<string, ScheduledDue>();
  for (const s of schedule) {
    scheduleByKey.set(`${s.chit_category}:${s.due_id}`, s);
  }

  const rows: ReferenceBillRow[] = [];

  // 1. All eligible previous unpaid and partially paid monthly dues (chronological FIFO order).
  // MONTH column ALWAYS preserves original chit group starting month (never overwritten with billing month).
  for (const prevMonth of statement.carriedForwardMonths) {
    const sortedPrevDues = [...prevMonth.dues].sort(
      (a, b) =>
        a.groupName.localeCompare(b.groupName, 'en', { numeric: true }) ||
        a.dueId - b.dueId,
    );
    for (const prevDue of sortedPrevDues) {
      if (prevDue.pendingPaise <= 0) continue;
      const schedMatch = scheduleByKey.get(`${prevDue.chitCategory}:${prevDue.dueId}`);
      const m = details.memberships.find(
        (mem) =>
          mem.category === prevDue.chitCategory &&
          ((schedMatch && mem.id === schedMatch.membership_id) ||
            (prevDue.membershipId != null && mem.id === prevDue.membershipId) ||
            mem.membership_code === prevDue.membershipCode),
      );
      const effectiveTaken = resolveEffectiveChitTakenMonth({
        chitCategory: prevDue.chitCategory,
        withdrawalMonth:
          prevDue.chitCategory === 'BID'
            ? (m?.won_month ?? m?.withdrawal_month ?? prevDue.withdrawalMonth ?? null)
            : (m?.withdrawal_month ?? prevDue.withdrawalMonth ?? null),
        hasWon: m?.has_won ?? prevDue.hasWon ?? null,
      });
      const collected = getChitMonthColor(prevDue.monthNumber, effectiveTaken) === 'RED';
      const isPartial = prevDue.paidPaise > 0;
      const originalGroupStart =
        m?.group_start_date || prevDue.groupStartDate || m?.joined_date || '';

      rows.push({
        slNo: rows.length + 1,
        customerName: (
          prevDue.slotHolderName ||
          schedMatch?.slot_holder_name ||
          m?.slot_holder_name ||
          details.customer.full_name
        ).toUpperCase(),
        groupName: formatSharedGroupName(prevDue.groupName, prevDue.isShared ?? schedMatch?.is_shared),
        startMonthLabel: formatShortMonthYear(originalGroupStart),
        chitLabel: formatChitLakhLabel(
          m?.chit_value_paise ?? prevDue.chitValuePaise ?? null,
          prevDue.groupName,
        ),
        chitMonth: prevDue.monthNumber,
        bidMonth: prevDue.chitCategory === 'BID' ? `M${prevDue.monthNumber}` : '',
        chitTakenMonth: collected && effectiveTaken ? String(effectiveTaken) : '',
        statusText: isPartial ? 'PARTIAL' : 'UNPAID',
        amountPaise: prevDue.pendingPaise,
        isCollected: collected,
      });
    }
  }

  // 2. Selected billing month items (preserves natural group order & exact payment status)
  const sortedCurrentItems = [...statement.currentMonthItems].sort(
    (a, b) =>
      a.groupName.localeCompare(b.groupName, 'en', { numeric: true }) ||
      a.membershipId - b.membershipId ||
      a.dueId - b.dueId,
  );
  for (const curItem of sortedCurrentItems) {
    const m = details.memberships.find(
      (mem) =>
        mem.category === curItem.chitCategory &&
        (mem.id === curItem.membershipId || mem.membership_code === curItem.membershipCode),
    );
    const effectiveTaken = resolveEffectiveChitTakenMonth({
      chitCategory: curItem.chitCategory,
      withdrawalMonth:
        curItem.chitCategory === 'BID'
          ? (m?.won_month ?? m?.withdrawal_month ?? curItem.withdrawalMonth ?? null)
          : (m?.withdrawal_month ?? curItem.withdrawalMonth ?? null),
      hasWon: m?.has_won ?? curItem.hasWon ?? null,
    });
    const collected = getChitMonthColor(curItem.monthNumber, effectiveTaken) === 'RED';
    const isPaid = curItem.pendingPaise <= 0;
    const isPartial = !isPaid && curItem.paidPaise > 0;
    const originalGroupStart =
      m?.group_start_date || curItem.groupStartDate || m?.joined_date || '';

    rows.push({
      slNo: rows.length + 1,
      customerName: (curItem.slotHolderName || m?.slot_holder_name || details.customer.full_name).toUpperCase(),
      groupName: formatSharedGroupName(curItem.groupName, curItem.isShared),
      startMonthLabel: formatShortMonthYear(originalGroupStart),
      chitLabel: formatChitLakhLabel(
        m?.chit_value_paise ?? curItem.chitValuePaise ?? null,
        curItem.groupName,
      ),
      chitMonth: curItem.monthNumber,
      bidMonth: curItem.chitCategory === 'BID' ? `M${curItem.monthNumber}` : '',
      chitTakenMonth: collected && effectiveTaken ? String(effectiveTaken) : '',
      statusText: isPaid ? 'PAID' : isPartial ? 'PARTIAL' : 'UNPAID',
      amountPaise: curItem.pendingPaise,
      isCollected: collected,
    });
  }

  const totalPaise = rows.reduce((sum, r) => sum + r.amountPaise, 0);
  const prevPendingPaise = statement.summary.openingPendingPaise;
  const currBillPaise = statement.summary.currentMonthBillPaise;
  const paidPaise = statement.summary.currentMonthPaidPaise;
  const currPendingPaise = statement.summary.currentMonthPendingPaise;
  const reportingDateIso = statementOverride?.generatedDate || businessNow().date;

  const pendingBreakdownRows: PendingBreakdownEntry[] = [];
  for (const prev of statement.carriedForwardMonths) {
    const dueMonthLabel = formatShortMonthYear(`${prev.yearMonth}-01`);
    const sortedDues = [...prev.dues]
      .filter((d) => d.pendingPaise > 0)
      .sort(
        (a, b) =>
          a.groupName.localeCompare(b.groupName, 'en', { numeric: true }) ||
          a.dueId - b.dueId,
      );
    for (const d of sortedDues) {
      pendingBreakdownRows.push({
        dueMonthLabel,
        groupName: formatSharedGroupName(d.groupName, d.isShared),
        monthNumber: d.monthNumber,
        billedPaise: d.billedPaise,
        paidPaise: d.paidPaise,
        pendingPaise: d.pendingPaise,
      });
    }
  }

  const pendingBreakdownItems = pendingBreakdownRows.map(
    (entry) =>
      `${entry.dueMonthLabel} · ${entry.groupName} (M${entry.monthNumber}) — Bill: ₹${formatWholeAmount(entry.billedPaise)} | Paid: ₹${formatWholeAmount(entry.paidPaise)} | Pending: ₹${formatWholeAmount(entry.pendingPaise)}`,
  );

  const customerSummaryLine = `Customer: ${details.customer.full_name} (${details.customer.customer_code}) · Mobile: ${details.customer.mobile || '-'}${details.contact?.phone ? ` · Ph: ${details.contact.phone}` : ''} · Reporting Date: ${formatDateDDMMYYYY(reportingDateIso)}`;
  const financialSummaryLine = `Previous Pending: ₹${formatWholeAmount(prevPendingPaise)} · Current Month Pending: ₹${formatWholeAmount(currPendingPaise)} (Bill: ₹${formatWholeAmount(currBillPaise)}, Paid: ₹${formatWholeAmount(paidPaise)}) · Total Payable: ₹${formatWholeAmount(totalPaise)}`;

  return {
    companyBanner: `${companyName} - ${banner.year}`,
    monthBanner: banner.full,
    footerLabel: banner.footer,
    rows,
    totalPaise,
    metaLineLeft: `${details.customer.customer_code} · ${details.customer.mobile || ''}${details.contact?.phone ? ` · Ph: ${details.contact.phone}` : ''}`,
    metaLineRight: `${prevPendingPaise > 0 ? `Prev Pending: ₹${formatWholeAmount(prevPendingPaise)} · ` : ''}Paid: ₹${formatWholeAmount(paidPaise)} · Total Payable: ₹${formatWholeAmount(totalPaise)} · Date: ${formatDateDDMMYYYY(reportingDateIso)}`,
    legendRedLabel: 'RED = Chit Taken / Collected',
    legendWhiteLabel: 'WHITE = Chit Not Taken / Not Collected Yet',
    customerSummaryLine,
    financialSummaryLine,
    pendingBreakdownItems,
    pendingBreakdownRows,
    previousPendingPaise: prevPendingPaise,
    currentMonthBillPaise: currBillPaise,
    currentMonthPaidPaise: paidPaise,
    currentMonthPendingPaise: currPendingPaise,
    filenamePng: buildMonthlyBillImageFilename(details.customer.full_name, month),
    filenamePdf: buildStatementFilename(details.customer.full_name, month),
  };
}

function wrapTextLines(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const words = String(text || '').split(/\s+/).filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let current = words[0];
  for (let i = 1; i < words.length; i += 1) {
    const candidate = `${current} ${words[i]}`;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      lines.push(current);
      current = words[i];
    }
  }
  lines.push(current);
  return lines;
}

/**
 * Draws the Excel-style reference chit bill/statement onto a crisp 2x resolution HTML5 canvas.
 */
export function renderReferenceBillToCanvas(model: ReferenceBillModel): HTMLCanvasElement {
  const scale = 2;
  const colWidths = [64, 240, 92, 98, 92, 92, 92, 128, 90, 122]; // total = 1110px
  const tableWidth = colWidths.reduce((a, b) => a + b, 0);
  const padX = 16;
  const padTop = 16;
  const bannerHeight = 40;
  const headerHeight = 44;
  const rowHeight = 32;
  const totalHeight = 34;
  const legendHeight = 30;

  const hasStructuredFooter = Boolean(model.customerSummaryLine || model.financialSummaryLine);
  const pendingBreakdownText =
    model.pendingBreakdownItems && model.pendingBreakdownItems.length > 0
      ? `Previous Pending Breakdown: ${model.pendingBreakdownItems.join(' | ')}`
      : '';

  const canvas = document.createElement('canvas');
  const measureCtx = canvas.getContext('2d');
  if (!measureCtx) {
    throw new Error('Unable to initialize canvas for receipt image generation.');
  }

  let footerCustomerLines: string[] = [];
  let footerFinanceLines: string[] = [];
  let footerBreakdownLines: string[] = [];
  let footerBoxHeight = 0;

  if (hasStructuredFooter) {
    const innerMaxW = tableWidth - 20;
    measureCtx.font = '600 12px Calibri, Arial, sans-serif';
    if (model.customerSummaryLine) {
      footerCustomerLines = wrapTextLines(measureCtx, model.customerSummaryLine, innerMaxW);
    }
    measureCtx.font = 'bold 12px Calibri, Arial, sans-serif';
    if (model.financialSummaryLine) {
      footerFinanceLines = wrapTextLines(measureCtx, model.financialSummaryLine, innerMaxW);
    }
    measureCtx.font = '500 11.5px Calibri, Arial, sans-serif';
    if (model.pendingBreakdownItems && model.pendingBreakdownItems.length > 0) {
      footerBreakdownLines.push('Previous Pending Breakdown (Original Due Month · Group · Installment · Billed · Paid · Remaining):');
      for (const item of model.pendingBreakdownItems) {
        footerBreakdownLines.push(...wrapTextLines(measureCtx, `• ${item}`, innerMaxW));
      }
    }
    const lineCount =
      footerCustomerLines.length + footerFinanceLines.length + footerBreakdownLines.length;
    footerBoxHeight = 16 + lineCount * 17 + 8;
  }

  const canvasWidth = tableWidth + padX * 2;
  const rowCount = Math.max(1, model.rows.length);
  const canvasHeight =
    padTop +
    bannerHeight +
    headerHeight +
    rowCount * rowHeight +
    totalHeight +
    (hasStructuredFooter ? footerBoxHeight + 10 : 0) +
    legendHeight +
    14;

  canvas.width = canvasWidth * scale;
  canvas.height = canvasHeight * scale;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Unable to initialize canvas for receipt image generation.');
  }

  ctx.scale(scale, scale);
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, canvasWidth, canvasHeight);

  const leftBannerW = colWidths.slice(0, 8).reduce((a, b) => a + b, 0);
  const rightBannerW = colWidths.slice(8).reduce((a, b) => a + b, 0);

  let y = padTop;

  // 1. Top Banner Row (Green Company Title | Yellow Month-Year)
  ctx.fillStyle = '#92D050';
  ctx.fillRect(padX, y, leftBannerW, bannerHeight);
  ctx.fillStyle = '#FFFF00';
  ctx.fillRect(padX + leftBannerW, y, rightBannerW, bannerHeight);

  ctx.strokeStyle = '#000000';
  ctx.lineWidth = 1.25;
  ctx.strokeRect(padX, y, leftBannerW, bannerHeight);
  ctx.strokeRect(padX + leftBannerW, y, rightBannerW, bannerHeight);

  ctx.fillStyle = '#000000';
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'center';
  ctx.font = 'bold 19px Calibri, Arial, sans-serif';
  ctx.fillText(model.companyBanner, padX + leftBannerW / 2, y + bannerHeight / 2);

  ctx.font = 'bold 15px Calibri, Arial, sans-serif';
  ctx.fillText(model.monthBanner, padX + leftBannerW + rightBannerW / 2, y + bannerHeight / 2);

  y += bannerHeight;

  // 2. Column Headers Row (Ice Blue #DCEEF8)
  const headers = [
    ['SL NO'],
    ['CUSTOMER NAME'],
    ['GROUP'],
    ['MONTH'],
    ['CHIT'],
    ['CHIT', 'MONTH'],
    ['BID MONTH'],
    ['CHIT TAKEN', 'MONTH'],
    ['STATUS'],
    ['CHIT', 'AMOUNT'],
  ];

  let x = padX;
  for (let i = 0; i < headers.length; i += 1) {
    const w = colWidths[i];
    ctx.fillStyle = '#DCEEF8';
    ctx.fillRect(x, y, w, headerHeight);
    ctx.strokeStyle = '#000000';
    ctx.lineWidth = 1;
    ctx.strokeRect(x, y, w, headerHeight);

    ctx.fillStyle = '#000000';
    ctx.font = 'bold 12px Calibri, Arial, sans-serif';
    ctx.textAlign = 'center';
    const lines = headers[i];
    if (lines.length === 1) {
      ctx.fillText(lines[0], x + w / 2, y + headerHeight / 2);
    } else {
      ctx.fillText(lines[0], x + w / 2, y + headerHeight / 2 - 7);
      ctx.fillText(lines[1], x + w / 2, y + headerHeight / 2 + 8);
    }
    x += w;
  }

  y += headerHeight;

  // 3. Data Rows (Red = Chit Taken Month <= Chit Month; White = Not Taken Yet)
  if (model.rows.length === 0) {
    ctx.fillStyle = '#FFFFFF';
    ctx.fillRect(padX, y, tableWidth, rowHeight);
    ctx.strokeStyle = '#000000';
    ctx.lineWidth = 0.9;
    ctx.strokeRect(padX, y, tableWidth, rowHeight);
    ctx.fillStyle = '#475569';
    ctx.font = '600 13px Calibri, Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('No dues recorded for the selected reporting month.', padX + tableWidth / 2, y + rowHeight / 2);
    y += rowHeight;
  } else {
    for (const r of model.rows) {
      const isRed = r.highlightRed !== undefined ? r.highlightRed : r.isCollected;
      const bg = isRed ? '#FF0000' : '#FFFFFF';
      const fg = isRed ? '#FFFF00' : '#000000';
      const cells = [
        String(r.slNo),
        r.customerName,
        r.groupName,
        r.startMonthLabel,
        r.chitLabel,
        String(r.chitMonth),
        r.bidMonth,
        r.chitTakenMonth,
        r.statusText,
        formatWholeAmount(r.amountPaise),
      ];

      x = padX;
      for (let c = 0; c < cells.length; c += 1) {
        const w = colWidths[c];
        ctx.fillStyle = bg;
        ctx.fillRect(x, y, w, rowHeight);
        ctx.strokeStyle = '#000000';
        ctx.lineWidth = 0.9;
        ctx.strokeRect(x, y, w, rowHeight);

        ctx.fillStyle = fg;
        const isName = c === 1;
        const isAmt = c === 9;
        ctx.font = isRed || isAmt || c === 5 ? 'bold 13px Calibri, Arial, sans-serif' : '600 13px Calibri, Arial, sans-serif';
        if (isName) {
          ctx.textAlign = 'left';
          ctx.fillText(cells[c], x + 8, y + rowHeight / 2, w - 14);
        } else if (isAmt) {
          ctx.textAlign = 'right';
          ctx.fillText(cells[c], x + w - 10, y + rowHeight / 2);
        } else {
          ctx.textAlign = 'center';
          ctx.fillText(cells[c], x + w / 2, y + rowHeight / 2, w - 8);
        }
        x += w;
      }
      y += rowHeight;
    }
  }

  // 4. Footer Total Row (Green CHIT AMOUNT - MMM-YYYY | Green Total)
  const emptyColsW = colWidths.slice(0, 7).reduce((a, b) => a + b, 0);
  const labelColsW = colWidths[7] + colWidths[8];
  const amtColW = colWidths[9];

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(padX, y, emptyColsW, totalHeight);
  ctx.strokeStyle = '#CBD5E1';
  ctx.lineWidth = 0.6;
  ctx.strokeRect(padX, y, emptyColsW, totalHeight);

  ctx.fillStyle = '#92D050';
  ctx.fillRect(padX + emptyColsW, y, labelColsW, totalHeight);
  ctx.fillRect(padX + emptyColsW + labelColsW, y, amtColW, totalHeight);

  ctx.strokeStyle = '#000000';
  ctx.lineWidth = 1.25;
  ctx.strokeRect(padX + emptyColsW, y, labelColsW, totalHeight);
  ctx.strokeRect(padX + emptyColsW + labelColsW, y, amtColW, totalHeight);

  ctx.fillStyle = '#000000';
  ctx.font = 'bold 14px Calibri, Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(model.footerLabel, padX + emptyColsW + labelColsW / 2, y + totalHeight / 2);

  ctx.textAlign = 'right';
  ctx.fillText(formatWholeAmount(model.totalPaise), padX + tableWidth - 10, y + totalHeight / 2);

  y += totalHeight + 8;

  // 5. Structured Customer Payment Details & Pending Breakdown Box (for monthly statement)
  if (hasStructuredFooter) {
    ctx.fillStyle = '#F8FAFC';
    ctx.fillRect(padX, y, tableWidth, footerBoxHeight);
    ctx.strokeStyle = '#94A3B8';
    ctx.lineWidth = 0.9;
    ctx.strokeRect(padX, y, tableWidth, footerBoxHeight);

    let lineY = y + 14;
    ctx.textAlign = 'left';

    ctx.fillStyle = '#1E293B';
    ctx.font = '600 12px Calibri, Arial, sans-serif';
    for (const ln of footerCustomerLines) {
      ctx.fillText(ln, padX + 10, lineY);
      lineY += 17;
    }

    ctx.fillStyle = '#0F172A';
    ctx.font = 'bold 12px Calibri, Arial, sans-serif';
    for (const ln of footerFinanceLines) {
      ctx.fillText(ln, padX + 10, lineY);
      lineY += 17;
    }

    ctx.fillStyle = '#B91C1C';
    ctx.font = '600 11.5px Calibri, Arial, sans-serif';
    for (const ln of footerBreakdownLines) {
      ctx.fillText(ln, padX + 10, lineY);
      lineY += 17;
    }

    y += footerBoxHeight + 8;
  }

  // 6. Colour Legend & Compact Receipt Info Strip
  ctx.fillStyle = '#FF0000';
  ctx.fillRect(padX, y + 4, 12, 12);
  ctx.strokeStyle = '#000000';
  ctx.lineWidth = 0.8;
  ctx.strokeRect(padX, y + 4, 12, 12);

  ctx.fillStyle = '#182230';
  ctx.font = 'bold 11.5px Calibri, Arial, sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText(model.legendRedLabel || 'RED = Chit Taken / Collected', padX + 18, y + 10);

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(padX + 235, y + 4, 12, 12);
  ctx.strokeRect(padX + 235, y + 4, 12, 12);
  ctx.fillStyle = '#182230';
  ctx.fillText(model.legendWhiteLabel || 'WHITE = Chit Not Taken / Not Collected Yet', padX + 253, y + 10);

  if (!hasStructuredFooter) {
    ctx.fillStyle = '#475569';
    ctx.font = '500 11px Calibri, Arial, sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText(`${model.metaLineLeft}  |  ${model.metaLineRight}`, padX + tableWidth, y + 10);
  }

  return canvas;
}

function pdfCurrencyText(text: string): string {
  return String(text || '').replace(/₹/g, 'INR ');
}

/**
 * Generates an exact spreadsheet-style multi-page landscape A4 PDF matching
 * the ReferenceBillModel layout, Chit Taken Red/White row colors, and totals.
 */
export function createReferenceBillPdfDocument(model: ReferenceBillModel): jsPDF {
  if (typeof document !== 'undefined' && (isTamil() || /[\u0B80-\u0BFF]/.test(JSON.stringify(model)))) {
    const canvas = renderReferenceBillToCanvas(model);
    try {
      const imgData = canvas.toDataURL('image/png', 1);
      const orientation = canvas.width >= canvas.height ? 'landscape' : 'portrait';
      const doc = new jsPDF({ orientation, unit: 'pt', format: 'a4' });
      const pageW = doc.internal.pageSize.getWidth();
      const pageH = doc.internal.pageSize.getHeight();
      const margin = 16;
      const drawW = pageW - margin * 2;
      const scaledTotalH = (canvas.height * drawW) / canvas.width;
      const usablePageH = pageH - margin * 2;
      let yOffset = 0;
      let page = 0;
      while (yOffset < scaledTotalH - 0.5) {
        if (page > 0) doc.addPage();
        doc.addImage(imgData, 'PNG', margin, margin - yOffset, drawW, scaledTotalH);
        yOffset += usablePageH;
        page += 1;
      }
      return doc;
    } finally {
      canvas.width = 0;
      canvas.height = 0;
    }
  }

  const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const marginX = 24;
  const usableWidth = pageWidth - marginX * 2; // 793.89pt

  // Proportional column widths matching the 1110px PNG table layout
  const baseCols = [64, 240, 92, 98, 92, 92, 92, 128, 90, 122];
  const scaleFactor = usableWidth / baseCols.reduce((a, b) => a + b, 0);
  const colWidths = baseCols.map((w) => Number((w * scaleFactor).toFixed(2)));
  const leftBannerW = colWidths.slice(0, 8).reduce((a, b) => a + b, 0);
  const rightBannerW = usableWidth - leftBannerW;
  const bannerTop = 18;
  const bannerHeight = 28;
  const tableStartY = bannerTop + bannerHeight;

  const drawBanner = () => {
    doc.setFillColor(146, 208, 80); // #92D050 Green
    doc.setDrawColor(0, 0, 0);
    doc.setLineWidth(1);
    doc.rect(marginX, bannerTop, leftBannerW, bannerHeight, 'FD');

    doc.setFillColor(255, 255, 0); // #FFFF00 Yellow
    doc.rect(marginX + leftBannerW, bannerTop, rightBannerW, bannerHeight, 'FD');

    doc.setTextColor(0, 0, 0);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12);
    doc.text(model.companyBanner, marginX + leftBannerW / 2, bannerTop + bannerHeight / 2 + 4, {
      align: 'center',
    });

    doc.setFontSize(10);
    doc.text(model.monthBanner, marginX + leftBannerW + rightBannerW / 2, bannerTop + bannerHeight / 2 + 3.5, {
      align: 'center',
    });
  };

  drawBanner();

  const headers = [[
    'SL NO',
    'CUSTOMER NAME',
    'GROUP',
    'MONTH',
    'CHIT',
    'CHIT\nMONTH',
    'BID\nMONTH',
    'CHIT TAKEN\nMONTH',
    'STATUS',
    'CHIT\nAMOUNT',
  ]];

  const dataRowCount = model.rows.length;
  const bodyRows: Array<Array<string | { content: string; colSpan?: number }>> =
    dataRowCount > 0
      ? model.rows.map((r) => [
          String(r.slNo),
          r.customerName,
          r.groupName,
          r.startMonthLabel,
          r.chitLabel,
          String(r.chitMonth),
          r.bidMonth,
          r.chitTakenMonth,
          r.statusText,
          formatWholeAmount(r.amountPaise),
        ])
      : [
          [
            { content: 'No dues recorded for the selected reporting month.', colSpan: 10 },
          ],
        ];

  // Append green Total row aligned identically to the 10-column grid
  const totalRowIndex = dataRowCount > 0 ? dataRowCount : 1;
  bodyRows.push([
    { content: '', colSpan: 7 },
    { content: model.footerLabel, colSpan: 2 },
    { content: formatWholeAmount(model.totalPaise) },
  ]);

  autoTable(doc, {
    startY: tableStartY,
    margin: { top: tableStartY, left: marginX, right: marginX, bottom: 32 },
    head: headers,
    body: bodyRows,
    showHead: 'everyPage',
    rowPageBreak: 'avoid',
    theme: 'grid',
    styles: {
      font: 'helvetica',
      fontSize: 8,
      cellPadding: 4,
      lineColor: [0, 0, 0],
      lineWidth: 0.6,
      textColor: [0, 0, 0],
      valign: 'middle',
    },
    headStyles: {
      fillColor: [220, 238, 248], // #DCEEF8 Ice Blue
      textColor: [0, 0, 0],
      fontStyle: 'bold',
      fontSize: 7.5,
      halign: 'center',
      lineColor: [0, 0, 0],
      lineWidth: 0.8,
    },
    columnStyles: {
      0: { cellWidth: colWidths[0], halign: 'center' },
      1: { cellWidth: colWidths[1], halign: 'left' },
      2: { cellWidth: colWidths[2], halign: 'center' },
      3: { cellWidth: colWidths[3], halign: 'center' },
      4: { cellWidth: colWidths[4], halign: 'center' },
      5: { cellWidth: colWidths[5], halign: 'center', fontStyle: 'bold' },
      6: { cellWidth: colWidths[6], halign: 'center' },
      7: { cellWidth: colWidths[7], halign: 'center' },
      8: { cellWidth: colWidths[8], halign: 'center' },
      9: { cellWidth: colWidths[9], halign: 'right', fontStyle: 'bold' },
    },
    didDrawPage: () => {
      drawBanner();
    },
    didParseCell(hookData) {
      if (hookData.section !== 'body') return;
      if (dataRowCount === 0 && hookData.row.index === 0) {
        hookData.cell.styles.fillColor = [255, 255, 255];
        hookData.cell.styles.textColor = [71, 85, 105];
        hookData.cell.styles.halign = 'center';
        return;
      }
      if (hookData.row.index === totalRowIndex) {
        if (hookData.column.index < 7) {
          hookData.cell.styles.fillColor = [255, 255, 255];
          hookData.cell.styles.lineColor = [203, 213, 225];
          hookData.cell.styles.lineWidth = 0.4;
        } else {
          hookData.cell.styles.fillColor = [146, 208, 80]; // #92D050 Green Total
          hookData.cell.styles.textColor = [0, 0, 0];
          hookData.cell.styles.fontStyle = 'bold';
          hookData.cell.styles.fontSize = 8.5;
          hookData.cell.styles.lineColor = [0, 0, 0];
          hookData.cell.styles.lineWidth = 0.9;
          hookData.cell.styles.halign = hookData.column.index === 9 ? 'right' : 'center';
        }
        return;
      }

      const rowModel = model.rows[hookData.row.index];
      if (!rowModel) return;
      const isRed =
        rowModel.highlightRed !== undefined ? rowModel.highlightRed : rowModel.isCollected;
      if (isRed) {
        hookData.cell.styles.fillColor = [255, 0, 0]; // #FF0000 Red
        hookData.cell.styles.textColor = [255, 255, 0]; // #FFFF00 Yellow text
        hookData.cell.styles.fontStyle = 'bold';
      } else {
        hookData.cell.styles.fillColor = [255, 255, 255]; // #FFFFFF White
        hookData.cell.styles.textColor = [0, 0, 0];
      }
    },
  });

  // Footer Customer Details, 3-Metric Financial Summary, Pending Breakdown & Legend
  let curY = ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? 120) + 10;

  const custLines = model.customerSummaryLine
    ? (doc.splitTextToSize(pdfCurrencyText(model.customerSummaryLine), usableWidth - 16) as string[])
    : [];
  const finLines = model.financialSummaryLine
    ? (doc.splitTextToSize(pdfCurrencyText(model.financialSummaryLine), usableWidth - 16) as string[])
    : [];
  const hasBreakdownTable = Boolean(model.pendingBreakdownRows && model.pendingBreakdownRows.length > 0);
  const breakdownText =
    !hasBreakdownTable && model.pendingBreakdownItems && model.pendingBreakdownItems.length > 0
      ? pdfCurrencyText(`Previous Pending Breakdown: ${model.pendingBreakdownItems.join(' | ')}`)
      : '';
  const breakdownLines = breakdownText
    ? (doc.splitTextToSize(breakdownText, usableWidth - 16) as string[])
    : [];

  const infoBoxHeight =
    custLines.length + finLines.length + breakdownLines.length > 0
      ? 14 + (custLines.length + finLines.length + breakdownLines.length) * 12 + 4
      : 0;
  const neededBottomHeight = infoBoxHeight + (hasBreakdownTable ? 48 : 34);

  if (curY + neededBottomHeight > pageHeight - 24) {
    doc.addPage();
    drawBanner();
    curY = tableStartY + 10;
  }

  if (infoBoxHeight > 0) {
    doc.setFillColor(248, 250, 252);
    doc.setDrawColor(148, 163, 184);
    doc.setLineWidth(0.7);
    doc.rect(marginX, curY, usableWidth, infoBoxHeight, 'FD');

    let textY = curY + 13;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8.5);
    doc.setTextColor(30, 41, 59);
    for (const ln of custLines) {
      doc.text(ln, marginX + 8, textY);
      textY += 12;
    }

    doc.setFont('helvetica', 'bold');
    doc.setTextColor(15, 23, 42);
    for (const ln of finLines) {
      doc.text(ln, marginX + 8, textY);
      textY += 12;
    }

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.setTextColor(185, 28, 28);
    for (const ln of breakdownLines) {
      doc.text(ln, marginX + 8, textY);
      textY += 12;
    }

    curY += infoBoxHeight + 10;
  }

  if (hasBreakdownTable && model.pendingBreakdownRows) {
    if (curY + 46 > pageHeight - 24) {
      doc.addPage();
      drawBanner();
      curY = tableStartY + 10;
    }
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(20, 36, 58);
    doc.text('Previous Pending Month Breakdown (All Prior Unpaid & Partially Paid Installments)', marginX, curY + 4);

    autoTable(doc, {
      startY: curY + 9,
      margin: { top: tableStartY, left: marginX, right: marginX, bottom: 32 },
      showHead: 'everyPage',
      rowPageBreak: 'avoid',
      theme: 'grid',
      head: [['Original Due Month', 'Group', 'Installment #', 'Original Billed', 'Amount Paid', 'Remaining Pending']],
      body: model.pendingBreakdownRows.map((entry) => [
        entry.dueMonthLabel,
        entry.groupName,
        `M${entry.monthNumber}`,
        `INR ${formatWholeAmount(entry.billedPaise)}`,
        `INR ${formatWholeAmount(entry.paidPaise)}`,
        `INR ${formatWholeAmount(entry.pendingPaise)}`,
      ]),
      styles: {
        font: 'helvetica',
        fontSize: 7.8,
        cellPadding: 3.5,
        lineColor: [148, 163, 184],
        lineWidth: 0.5,
        textColor: [24, 34, 48],
      },
      headStyles: {
        fillColor: [220, 238, 248],
        textColor: [0, 0, 0],
        fontStyle: 'bold',
        fontSize: 7.5,
      },
      columnStyles: {
        2: { halign: 'center' },
        3: { halign: 'right' },
        4: { halign: 'right' },
        5: { halign: 'right', fontStyle: 'bold', textColor: [185, 28, 28] },
      },
      didDrawPage: () => {
        drawBanner();
      },
    });
    curY = ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? curY) + 10;
  }

  if (curY + 22 > pageHeight - 18) {
    doc.addPage();
    drawBanner();
    curY = tableStartY + 10;
  }

  // Red / White Chit Taken Colour Legend
  doc.setFillColor(255, 0, 0);
  doc.setDrawColor(0, 0, 0);
  doc.setLineWidth(0.6);
  doc.rect(marginX, curY, 10, 10, 'FD');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8);
  doc.setTextColor(24, 34, 48);
  doc.text(model.legendRedLabel || 'RED = Chit Taken / Collected', marginX + 15, curY + 8);

  doc.setFillColor(255, 255, 255);
  doc.rect(marginX + 190, curY, 10, 10, 'FD');
  doc.setTextColor(24, 34, 48);
  doc.text(
    model.legendWhiteLabel || 'WHITE = Chit Not Taken / Not Collected Yet',
    marginX + 205,
    curY + 8,
  );

  // Page numbering footer on all pages
  const totalPages = doc.getNumberOfPages();
  for (let p = 1; p <= totalPages; p += 1) {
    doc.setPage(p);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text(
      `Page ${p} / ${totalPages}`,
      pageWidth - marginX,
      pageHeight - 14,
      { align: 'right' },
    );
  }

  return doc;
}

export function canvasToPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          reject(new Error('Failed to generate PNG receipt image.'));
          return;
        }
        resolve(blob);
      },
      'image/png',
      1,
    );
  });
}

export async function createReceiptImageBlob(data: ReceiptPdfPayload): Promise<Blob> {
  const model = buildReferenceBillFromReceiptPayload(data);
  const canvas = renderReferenceBillToCanvas(model);
  try {
    return await canvasToPngBlob(canvas);
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

export async function downloadBillReceiptImage(data: ReceiptPdfPayload): Promise<void> {
  const blob = await createReceiptImageBlob(data);
  await saveOrShareBlob(blob, `${data.receiptNumber}.png`, 'image/png');
}

export async function downloadMonthlyCustomerBillImage(
  details: BillDetails,
  schedule: ScheduledDue[],
  month: string,
  statementOverride?: Pick<
    CumulativeMonthlyStatementResult,
    'carriedForwardMonths' | 'currentMonthItems' | 'summary'
  > & { generatedDate?: string } | null,
  options?: { directMobileDownload?: boolean },
): Promise<void> {
  const model = buildReferenceBillFromMonthlySchedule(details, schedule, month, statementOverride);
  const canvas = renderReferenceBillToCanvas(model);
  try {
    const blob = await canvasToPngBlob(canvas);
    await saveOrShareBlob(
      blob,
      model.filenamePng || `Bill-${details.customer.customer_code}-${month}.png`,
      'image/png',
      options?.directMobileDownload ? { directOnMobile: true } : undefined,
    );
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

export async function downloadMonthlyCustomerBillPdf(
  details: BillDetails,
  schedule: ScheduledDue[],
  month: string,
  statementOverride?: Pick<
    CumulativeMonthlyStatementResult,
    'carriedForwardMonths' | 'currentMonthItems' | 'summary'
  > & { generatedDate?: string } | null,
): Promise<void> {
  const model = buildReferenceBillFromMonthlySchedule(details, schedule, month, statementOverride);
  const doc = createReferenceBillPdfDocument(model);
  const filename = model.filenamePdf || buildStatementFilename(details.customer.full_name, month);
  const blob = doc.output('blob');
  await saveOrShareBlob(blob, filename, 'application/pdf');
}
