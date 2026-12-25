import { formatDateDDMMYYYY, shiftYearMonth } from '@shared/businessDate';
import {
  computeCumulativeMonthlyStatement,
  type CumulativeMonthlyStatementResult,
} from '@shared/cumulativeMonthlyStatement';
import { formatIndianInteger } from '@shared/money';
import type { BillDetails } from './customerBill';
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

  // Issue/bill-header month is the following month (e.g., in December, bill covers November -> header: DECEMBER - 2026, footer: CHIT AMOUNT - NOV-2026)
  const issueYm = shiftYearMonth(billedYm, 1);
  const issueYear = /^\d{4}/.test(issueYm) ? issueYm.slice(0, 4) : billedYear;
  const issueIdx = Math.max(0, Math.min(11, Number(issueYm.slice(5, 7)) - 1));

  return {
    full: `${FULL_MONTHS[issueIdx]} - ${issueYear}`,
    footer: `CHIT AMOUNT - ${SHORT_MONTHS[billedIdx].toUpperCase()}-${billedYear}`,
    year: issueYear,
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
  return '-';
}

function formatWholeAmount(paise: number): string {
  const roundedRupees = Math.round(paise / 100);
  return formatIndianInteger(roundedRupees);
}

/**
 * Determines whether a member slot has already collected / taken their chit amount
 * (Red row = already taken/collected, White row = haven't collected yet).
 */
export function isSlotCollectedOrTaken(params: {
  chitCategory: 'FIXED' | 'BID';
  monthNumber: number;
  withdrawalMonth?: number | null;
  payoutStatus?: string | null;
  hasWon?: number | boolean | null;
}): boolean {
  if (params.chitCategory === 'FIXED') {
    if (String(params.payoutStatus || '').toUpperCase() === 'PAID') return true;
    if (params.withdrawalMonth != null && params.withdrawalMonth >= 2 && params.monthNumber >= params.withdrawalMonth) {
      return true;
    }
    return false;
  }
  if (Boolean(params.hasWon) || String(params.payoutStatus || '').toUpperCase() === 'PAID') {
    if (params.withdrawalMonth == null || params.monthNumber >= params.withdrawalMonth) {
      return true;
    }
  }
  return false;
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
        groupName: s.group_name,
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
        groupName: data.groupName,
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
    metaLineRight: `${receiptLabel} · Date: ${formatDateDDMMYYYY(data.issuedDate)}${methodInfo}${pendingInfo}`,
  };
}

export function buildReferenceBillFromMonthlySchedule(
  details: BillDetails,
  schedule: ScheduledDue[],
  month: string,
  statementOverride?: Pick<
    CumulativeMonthlyStatementResult,
    'carriedForwardMonths' | 'currentMonthItems' | 'summary'
  > | null,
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

  // 1. All eligible previous unpaid and partially paid monthly dues (chronological FIFO order)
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
            mem.membership_code === prevDue.membershipCode),
      );
      const collected = isSlotCollectedOrTaken({
        chitCategory: prevDue.chitCategory,
        monthNumber: prevDue.monthNumber,
        withdrawalMonth: m?.withdrawal_month ?? m?.won_month ?? null,
        payoutStatus: m?.payout_status ?? null,
        hasWon: m?.has_won ?? null,
      });
      const takenVal = collected ? (m?.withdrawal_month ?? m?.won_month ?? null) : null;
      const isPartial = prevDue.paidPaise > 0;

      rows.push({
        slNo: rows.length + 1,
        customerName: (
          prevDue.slotHolderName ||
          schedMatch?.slot_holder_name ||
          m?.slot_holder_name ||
          details.customer.full_name
        ).toUpperCase(),
        groupName: prevDue.groupName,
        startMonthLabel: formatShortMonthYear(prevMonth.yearMonth),
        chitLabel: formatChitLakhLabel(m?.chit_value_paise, prevDue.groupName),
        chitMonth: prevDue.monthNumber,
        bidMonth: prevDue.chitCategory === 'BID' ? `M${prevDue.monthNumber}` : '',
        chitTakenMonth: takenVal ? String(takenVal) : '',
        statusText: isPartial ? 'PARTIAL' : 'UNPAID',
        amountPaise: prevDue.pendingPaise,
        isCollected: collected,
        highlightRed: true,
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
    const collected = isSlotCollectedOrTaken({
      chitCategory: curItem.chitCategory,
      monthNumber: curItem.monthNumber,
      withdrawalMonth: m?.withdrawal_month ?? m?.won_month ?? null,
      payoutStatus: m?.payout_status ?? null,
      hasWon: m?.has_won ?? null,
    });
    const takenVal = collected ? (m?.withdrawal_month ?? m?.won_month ?? null) : null;
    const isPaid = curItem.pendingPaise <= 0;
    const isPartial = !isPaid && curItem.paidPaise > 0;

    rows.push({
      slNo: rows.length + 1,
      customerName: (curItem.slotHolderName || m?.slot_holder_name || details.customer.full_name).toUpperCase(),
      groupName: curItem.groupName,
      startMonthLabel: formatShortMonthYear(m?.group_start_date || m?.joined_date || curItem.dueDate),
      chitLabel: formatChitLakhLabel(m?.chit_value_paise, curItem.groupName),
      chitMonth: curItem.monthNumber,
      bidMonth: curItem.chitCategory === 'BID' ? `M${curItem.monthNumber}` : '',
      chitTakenMonth: takenVal ? String(takenVal) : '',
      statusText: isPaid ? 'PAID' : isPartial ? 'PARTIAL' : 'UNPAID',
      amountPaise: curItem.pendingPaise,
      isCollected: collected,
      highlightRed: !isPaid,
    });
  }

  const totalPaise = rows.reduce((sum, r) => sum + r.amountPaise, 0);
  const prevPendingPaise = statement.summary.openingPendingPaise;
  const paidPaise = statement.summary.currentMonthPaidPaise;

  return {
    companyBanner: `${companyName} - ${banner.year}`,
    monthBanner: banner.full,
    footerLabel: banner.footer,
    rows,
    totalPaise,
    metaLineLeft: `${details.customer.customer_code} · ${details.customer.mobile || ''}${details.contact?.phone ? ` · Ph: ${details.contact.phone}` : ''}`,
    metaLineRight: `${prevPendingPaise > 0 ? `Prev Pending: ₹${formatWholeAmount(prevPendingPaise)} · ` : ''}Paid: ₹${formatWholeAmount(paidPaise)} · Total Payable: ₹${formatWholeAmount(totalPaise)} · Date: ${formatDateDDMMYYYY(month + '-01')}`,
    legendRedLabel: 'Red = Unpaid / Partial Balance',
    legendWhiteLabel: 'White = Paid',
  };
}

/**
 * Draws the Excel-style reference chit bill onto a crisp 2x resolution HTML5 canvas and exports a PNG Blob.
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
  const legendHeight = 36;

  const canvasWidth = tableWidth + padX * 2;
  const rowCount = Math.max(1, model.rows.length);
  const canvasHeight = padTop + bannerHeight + headerHeight + rowCount * rowHeight + totalHeight + legendHeight + 12;

  const canvas = document.createElement('canvas');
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

  // 3. Data Rows (Red = Unpaid/Partial for Monthly Bill or Taken/Collected for Receipt; White = Paid/Uncollected)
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

  // 5. Compact Legend & Receipt Info Strip
  ctx.fillStyle = '#FF0000';
  ctx.fillRect(padX, y + 4, 12, 12);
  ctx.strokeStyle = '#000000';
  ctx.lineWidth = 0.8;
  ctx.strokeRect(padX, y + 4, 12, 12);

  ctx.fillStyle = '#182230';
  ctx.font = '600 11px Calibri, Arial, sans-serif';
  ctx.textAlign = 'left';
  ctx.fillText(model.legendRedLabel || 'Red = Chit Collected / Taken', padX + 18, y + 10);

  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(padX + 206, y + 4, 12, 12);
  ctx.strokeRect(padX + 206, y + 4, 12, 12);
  ctx.fillStyle = '#182230';
  ctx.fillText(model.legendWhiteLabel || 'White = Not Collected Yet', padX + 224, y + 10);

  ctx.fillStyle = '#475569';
  ctx.font = '500 11px Calibri, Arial, sans-serif';
  ctx.textAlign = 'right';
  ctx.fillText(`${model.metaLineLeft}  |  ${model.metaLineRight}`, padX + tableWidth, y + 10);

  return canvas;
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

function triggerBlobDownload(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

export async function createReceiptImageBlob(data: ReceiptPdfPayload): Promise<Blob> {
  const model = buildReferenceBillFromReceiptPayload(data);
  const canvas = renderReferenceBillToCanvas(model);
  return canvasToPngBlob(canvas);
}

export async function downloadBillReceiptImage(data: ReceiptPdfPayload): Promise<void> {
  const blob = await createReceiptImageBlob(data);
  triggerBlobDownload(blob, `${data.receiptNumber}.png`);
}

export async function downloadMonthlyCustomerBillImage(
  details: BillDetails,
  schedule: ScheduledDue[],
  month: string,
  statementOverride?: Pick<
    CumulativeMonthlyStatementResult,
    'carriedForwardMonths' | 'currentMonthItems' | 'summary'
  > | null,
): Promise<void> {
  const model = buildReferenceBillFromMonthlySchedule(details, schedule, month, statementOverride);
  const canvas = renderReferenceBillToCanvas(model);
  const blob = await canvasToPngBlob(canvas);
  triggerBlobDownload(blob, `Bill-${details.customer.customer_code}-${month}.png`);
}
