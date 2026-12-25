import { formatDateDDMMYYYY } from '@shared/businessDate';
import { buildStatementImageFilename } from '@shared/cumulativeMonthlyStatement';
import { formatINR } from '@shared/money';
import type { MonthlyStatementPdfPayload } from './pdfGenerator';

export interface MonthlyReceiptBreakdownRow {
  description: string;
  groups: string;
  status: string;
  amount: string;
  isTotal?: boolean;
  isCarriedForward?: boolean;
}

export interface MonthlyReceiptInstallmentRow {
  group: string;
  membershipCode: string;
  chitMonth: string;
  billed: string;
  paid: string;
  pending: string;
  isPending: boolean;
}

export interface MonthlyReceiptPaymentRow {
  date: string;
  receiptNumber: string;
  group: string;
  billingMonth: string;
  method: string;
  amountPaid: string;
}

export interface MonthlyReceiptSummaryLine {
  label: string;
  value: string;
  tone: 'neutral' | 'amber' | 'green' | 'red' | 'navy';
  bold?: boolean;
}

export interface MonthlyReceiptImageModel {
  filename: string;
  companyName: string;
  companyAddress: string;
  contactLine: string;
  title: string;
  statementNumber: string;
  selectedMonthLabel: string;
  generatedDateFormatted: string;
  customerName: string;
  customerCode: string;
  customerMobile: string;
  chitGroupsLine: string;
  kpiCards: Array<{ label: string; value: string; tone: 'neutral' | 'amber' | 'green' | 'red' | 'navy' }>;
  carriedForwardChips: Array<{ monthLabel: string; pendingAmount: string; pendingPaise: number }>;
  breakdownRows: MonthlyReceiptBreakdownRow[];
  summaryLines: MonthlyReceiptSummaryLine[];
  installmentRows: MonthlyReceiptInstallmentRow[];
  paymentRows: MonthlyReceiptPaymentRow[];
  footerNote: string;
  footerMeta: string;
}

function formatMonthLabelSafe(yearMonth: string): string {
  const mMatch = /^(\d{4})-(0[1-9]|1[0-2])$/.exec((yearMonth || '').trim());
  if (!mMatch) return yearMonth;
  const names = [
    'January', 'February', 'March', 'April', 'May', 'June',
    'July', 'August', 'September', 'October', 'November', 'December',
  ];
  return `${names[Number(mMatch[2]) - 1]} ${mMatch[1]}`;
}

/**
 * Builds the pure display model for a customer's cumulative monthly receipt PNG
 * strictly from the authoritative backend/shared `MonthlyStatementPdfPayload` without
 * modifying or recalculating financial totals on the frontend.
 */
export function buildMonthlyReceiptImageModel(
  data: MonthlyStatementPdfPayload,
): MonthlyReceiptImageModel {
  const companyName = data.company?.company_name?.trim() || 'Alai Amman Chit Fund';
  const companyAddress = data.company?.address?.trim() || '';
  const contactLine = [data.company?.phone?.trim(), data.company?.email?.trim()].filter(Boolean).join('  |  ');
  const title = data.isPaymentReceivedInSelectedMonth
    ? 'MONTHLY STATEMENT & PAYMENT RECEIPT'
    : 'MONTHLY BILL RECEIPT';

  const carriedForwardChips = data.carriedForwardMonths.map((prev) => ({
    monthLabel: prev.monthLabel,
    pendingAmount: formatINR(prev.pendingPaise),
    pendingPaise: prev.pendingPaise,
  }));

  const breakdownRows: MonthlyReceiptBreakdownRow[] = [];
  for (const prev of data.carriedForwardMonths) {
    const groupSummary = Array.from(
      new Set(prev.dues.map((d) => `${d.groupName} (M${d.monthNumber})`)),
    ).join(', ');
    const statusInfo =
      prev.paidPaise > 0
        ? `Partially Paid (Bill ${formatINR(prev.billedPaise)} | Paid ${formatINR(prev.paidPaise)})`
        : 'Unpaid (Carried Forward)';
    breakdownRows.push({
      description: `${prev.monthLabel} Pending`,
      groups: groupSummary || '-',
      status: statusInfo,
      amount: formatINR(prev.pendingPaise),
      isCarriedForward: true,
    });
  }

  const currentGroups = Array.from(
    new Set(data.currentMonthItems.map((i) => `${i.groupName} (M${i.monthNumber})`)),
  ).join(', ');
  const currentStatus =
    data.currentMonthItems.length === 0
      ? 'No current month bill'
      : data.summary.currentMonthPendingPaise <= 0
        ? 'Paid'
        : data.summary.currentMonthPaidPaise > 0
          ? `Partially Paid (Paid ${formatINR(data.summary.currentMonthPaidPaise)})`
          : 'Current Month Bill (Unpaid)';

  breakdownRows.push({
    description: `${data.selectedMonthLabel} Current Bill`,
    groups: currentGroups || '-',
    status: currentStatus,
    amount: formatINR(data.summary.currentMonthBillPaise),
  });

  breakdownRows.push({
    description: 'Total Amount Due',
    groups: 'Opening pending + Current month bill',
    status: data.summary.closingPendingPaise <= 0 ? 'Settled' : 'Cumulative Due',
    amount: formatINR(data.summary.totalAmountDuePaise),
    isTotal: true,
  });

  const allGroupNames = Array.from(
    new Set([
      ...data.carriedForwardMonths.flatMap((m) => m.dues.map((d) => d.groupName)),
      ...data.currentMonthItems.map((i) => i.groupName),
    ]),
  ).join(', ');

  const kpiCards: MonthlyReceiptImageModel['kpiCards'] = [
    {
      label: 'Previous Pending',
      value: formatINR(data.summary.openingPendingPaise),
      tone: data.summary.openingPendingPaise > 0 ? 'amber' : 'neutral',
    },
    {
      label: 'Current Month Bill',
      value: formatINR(data.summary.currentMonthBillPaise),
      tone: 'navy',
    },
    {
      label: 'Total Amount Due',
      value: formatINR(data.summary.totalAmountDuePaise),
      tone: 'navy',
    },
    {
      label: 'Amount Paid',
      value: formatINR(data.summary.currentMonthPaidPaise),
      tone: 'green',
    },
    {
      label: 'Remaining Pending',
      value: formatINR(data.summary.closingPendingPaise),
      tone: data.summary.closingPendingPaise > 0 ? 'red' : 'green',
    },
  ];

  const summaryLines: MonthlyReceiptSummaryLine[] = [
    {
      label: 'Previous pending balance (carried forward):',
      value: formatINR(data.summary.openingPendingPaise),
      tone: data.summary.openingPendingPaise > 0 ? 'amber' : 'neutral',
    },
    {
      label: `Current month bill (${data.selectedMonthLabel}):`,
      value: formatINR(data.summary.currentMonthBillPaise),
      tone: 'navy',
    },
    {
      label: 'Total amount due:',
      value: formatINR(data.summary.totalAmountDuePaise),
      tone: 'navy',
      bold: true,
    },
    {
      label: `Amount paid (${data.selectedMonthLabel}):`,
      value: formatINR(data.summary.currentMonthPaidPaise),
      tone: 'green',
    },
    {
      label: 'Previous payments credited (earlier months):',
      value: formatINR(data.summary.previousPaidPaise),
      tone: 'neutral',
    },
    {
      label: 'Remaining pending balance:',
      value: formatINR(data.summary.closingPendingPaise),
      tone: data.summary.closingPendingPaise > 0 ? 'red' : 'green',
      bold: true,
    },
  ];

  const installmentRows: MonthlyReceiptInstallmentRow[] = data.currentMonthItems.map((item) => ({
    group: item.slotHolderName ? `${item.groupName} (${item.slotHolderName})` : item.groupName,
    membershipCode: item.membershipCode,
    chitMonth: `M${item.monthNumber} (${formatDateDDMMYYYY(item.dueDate)})`,
    billed: formatINR(item.billedPaise),
    paid: formatINR(item.paidPaise),
    pending: formatINR(item.pendingPaise),
    isPending: item.pendingPaise > 0,
  }));

  const paymentRows: MonthlyReceiptPaymentRow[] = data.paymentsIncluded.map((p) => ({
    date: formatDateDDMMYYYY(p.payment_date),
    receiptNumber: p.receipt_number || p.payment_code || '-',
    group: p.group_name,
    billingMonth: formatMonthLabelSafe(p.due_year_month),
    method: p.payment_method.replaceAll('_', ' '),
    amountPaid: formatINR(p.amount_paise),
  }));

  const defaultCarryNote =
    "Previous unpaid monthly dues are carried forward into the current month's outstanding balance.";
  const footerNote = data.company?.receipt_footer_note?.trim() || defaultCarryNote;
  const footerMeta = [
    data.customer.customer_code,
    data.statementNumber,
    data.company?.phone?.trim(),
  ]
    .filter(Boolean)
    .join('  |  ');

  return {
    filename: buildStatementImageFilename(data.customer.full_name, data.selectedMonth),
    companyName,
    companyAddress,
    contactLine,
    title,
    statementNumber: data.statementNumber,
    selectedMonthLabel: data.selectedMonthLabel,
    generatedDateFormatted: formatDateDDMMYYYY(data.generatedDate),
    customerName: data.customer.full_name,
    customerCode: data.customer.customer_code,
    customerMobile: data.customer.mobile,
    chitGroupsLine: allGroupNames || '-',
    kpiCards,
    carriedForwardChips,
    breakdownRows,
    summaryLines,
    installmentRows,
    paymentRows,
    footerNote,
    footerMeta,
  };
}

function wrapTextLines(
  ctx: CanvasRenderingContext2D,
  text: string,
  maxWidth: number,
  font: string,
): string[] {
  const clean = (text || '').trim();
  if (!clean) return ['-'];
  ctx.font = font;
  const words = clean.split(/\s+/);
  const lines: string[] = [];
  let current = '';

  for (const word of words) {
    const candidate = current ? `${current} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      if (ctx.measureText(word).width <= maxWidth) {
        current = word;
      } else {
        // Hard-break unusually long tokens (e.g. concatenated names/IDs) cleanly
        let slice = '';
        for (const ch of word) {
          if (ctx.measureText(slice + ch).width <= maxWidth) {
            slice += ch;
          } else {
            if (slice) lines.push(slice);
            slice = ch;
          }
        }
        current = slice;
      }
    }
  }
  if (current) lines.push(current);
  return lines.length > 0 ? lines : ['-'];
}

function drawRoundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
  fillStyle?: string,
  strokeStyle?: string,
  lineWidth = 1,
) {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  if (fillStyle) {
    ctx.fillStyle = fillStyle;
    ctx.fill();
  }
  if (strokeStyle) {
    ctx.strokeStyle = strokeStyle;
    ctx.lineWidth = lineWidth;
    ctx.stroke();
  }
}

const FONT_FAMILY = 'Inter, "Plus Jakarta Sans", "Segoe UI", Arial, sans-serif';

/**
 * Renders a crisp high-resolution receipt canvas (default 3x device-independent pixel scale)
 * with dynamic height calculation so long names, multiple carried-forward months,
 * and multi-chit billing tables never clip or overlap.
 */
export function renderMonthlyReceiptToCanvas(
  model: MonthlyReceiptImageModel,
  options?: { scale?: number },
): HTMLCanvasElement {
  const scale = options?.scale && options.scale >= 1 ? options.scale : 3;
  const width = 880;
  const margin = 32;
  const contentWidth = width - margin * 2;

  const canvas = document.createElement('canvas');
  canvas.width = 1;
  canvas.height = 1;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Unable to initialize canvas for monthly receipt image generation.');
  }

  // --- Measure wrapped content for dynamic height ---
  const addrLines = model.companyAddress
    ? wrapTextLines(ctx, model.companyAddress, 440, `500 12px ${FONT_FAMILY}`)
    : [];
  const headerHeight = Math.max(122, 72 + addrLines.length * 16 + (model.contactLine ? 22 : 0));

  const nameLines = wrapTextLines(ctx, model.customerName, 360, `bold 16px ${FONT_FAMILY}`);
  const groupLines = wrapTextLines(ctx, `Chit Groups: ${model.chitGroupsLine}`, 380, `500 13px ${FONT_FAMILY}`);
  const customerLeftH = 44 + nameLines.length * 22 + 24;
  const customerRightH = 44 + 22 + groupLines.length * 18;
  const customerCardHeight = Math.max(108, Math.max(customerLeftH, customerRightH) + 14);

  const kpiHeight = 76;

  // Measure carried-forward chips strip if needed
  let chipsHeight = 0;
  const chipRects: Array<{ x: number; y: number; w: number; h: number; text: string }> = [];
  if (model.carriedForwardChips.length > 0) {
    let cx = margin + 14;
    let cy = 36;
    const chipH = 26;
    ctx.font = `600 12px ${FONT_FAMILY}`;
    for (const c of model.carriedForwardChips) {
      const label = `${c.monthLabel}: ${c.pendingAmount}`;
      const cw = Math.ceil(ctx.measureText(label).width) + 20;
      if (cx + cw > width - margin - 14) {
        cx = margin + 14;
        cy += chipH + 8;
      }
      chipRects.push({ x: cx, y: cy, w: cw, h: chipH, text: label });
      cx += cw + 8;
    }
    chipsHeight = cy + chipH + 14;
  }

  // Breakdown table column widths: Description(210), Groups(225), Status(245), Amount(136) = 816
  const bCols = [210, 225, 245, 136];
  const breakdownMeasured = model.breakdownRows.map((row) => {
    const dLines = wrapTextLines(ctx, row.description, bCols[0] - 18, `600 12.5px ${FONT_FAMILY}`);
    const gLines = wrapTextLines(ctx, row.groups, bCols[1] - 18, `500 12px ${FONT_FAMILY}`);
    const sLines = wrapTextLines(ctx, row.status, bCols[2] - 18, `500 12px ${FONT_FAMILY}`);
    const lineCount = Math.max(dLines.length, gLines.length, sLines.length, 1);
    return {
      row,
      dLines,
      gLines,
      sLines,
      rowH: Math.max(36, 16 + lineCount * 17),
    };
  });
  const breakdownHeaderH = 36;
  const breakdownTableH = breakdownHeaderH + breakdownMeasured.reduce((acc, r) => acc + r.rowH, 0);

  const summaryCardH = 42 + model.summaryLines.length * 24 + 14;

  // Installment schedule table
  const iCols = [180, 118, 178, 114, 113, 113]; // = 816
  const installmentMeasured = model.installmentRows.map((row) => {
    const gLines = wrapTextLines(ctx, row.group, iCols[0] - 16, `600 12px ${FONT_FAMILY}`);
    const lineCount = Math.max(gLines.length, 1);
    return { row, gLines, rowH: Math.max(34, 14 + lineCount * 16) };
  });
  const installmentSectionH =
    installmentMeasured.length > 0
      ? 32 + 34 + installmentMeasured.reduce((acc, r) => acc + r.rowH, 0) + 18
      : 0;

  // Payments table
  const pCols = [108, 160, 116, 152, 134, 146]; // = 816
  const paymentMeasured = model.paymentRows.map((row) => {
    const gLines = wrapTextLines(ctx, row.group, pCols[2] - 14, `500 12px ${FONT_FAMILY}`);
    return { row, gLines, rowH: Math.max(34, 14 + gLines.length * 16) };
  });
  const paymentSectionH =
    paymentMeasured.length > 0
      ? 32 + 34 + paymentMeasured.reduce((acc, r) => acc + r.rowH, 0) + 18
      : 0;

  const footerNoteLines = wrapTextLines(ctx, model.footerNote, contentWidth, `500 11.5px ${FONT_FAMILY}`);
  const footerHeight = 26 + footerNoteLines.length * 16 + 24;

  const totalHeight =
    headerHeight +
    18 +
    customerCardHeight +
    16 +
    kpiHeight +
    (chipsHeight > 0 ? 14 + chipsHeight : 0) +
    22 +
    28 +
    breakdownTableH +
    18 +
    summaryCardH +
    (installmentSectionH > 0 ? 16 + installmentSectionH : 0) +
    (paymentSectionH > 0 ? 16 + paymentSectionH : 0) +
    16 +
    footerHeight +
    16;

  // --- Size canvas at crisp 3x DPI and render ---
  canvas.width = width * scale;
  canvas.height = totalHeight * scale;
  ctx.scale(scale, scale);

  // Page background
  ctx.fillStyle = '#FFFFFF';
  ctx.fillRect(0, 0, width, totalHeight);

  // 1. Header Banner
  ctx.fillStyle = '#14243A';
  ctx.fillRect(0, 0, width, headerHeight);

  ctx.textBaseline = 'top';
  ctx.textAlign = 'left';
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `bold 21px ${FONT_FAMILY}`;
  ctx.fillText(model.companyName, margin, 22);

  let hy = 52;
  ctx.fillStyle = '#CBD5E1';
  ctx.font = `500 12px ${FONT_FAMILY}`;
  for (const line of addrLines) {
    ctx.fillText(line, margin, hy);
    hy += 16;
  }
  if (model.contactLine) {
    ctx.fillStyle = '#93C5FD';
    ctx.fillText(model.contactLine, margin, hy + 4);
  }

  // Right header metadata
  ctx.textAlign = 'right';
  ctx.fillStyle = '#FFFFFF';
  ctx.font = `bold 13px ${FONT_FAMILY}`;
  ctx.fillText(model.title, width - margin, 24);
  ctx.fillStyle = '#E2E8F0';
  ctx.font = `500 12px ${FONT_FAMILY}`;
  ctx.fillText(`Ref: ${model.statementNumber}`, width - margin, 48);
  ctx.fillText(`Billing Month: ${model.selectedMonthLabel}`, width - margin, 67);
  ctx.fillText(`Generated: ${model.generatedDateFormatted}`, width - margin, 86);

  let y = headerHeight + 18;

  // 2. Customer Info Card
  drawRoundedRect(ctx, margin, y, contentWidth, customerCardHeight, 8, '#F8FAFC', '#CBD5E1', 1);
  ctx.textAlign = 'left';
  ctx.font = `bold 11px ${FONT_FAMILY}`;
  ctx.fillStyle = '#64748B';
  ctx.fillText('BILLED TO CUSTOMER', margin + 16, y + 14);
  ctx.fillText('BILLING PERIOD & CHITS', margin + 410, y + 14);

  ctx.fillStyle = '#14243A';
  ctx.font = `bold 16px ${FONT_FAMILY}`;
  let cy = y + 36;
  for (const line of nameLines) {
    ctx.fillText(line, margin + 16, cy);
    cy += 22;
  }
  ctx.fillStyle = '#334155';
  ctx.font = `500 12.5px ${FONT_FAMILY}`;
  ctx.fillText(`Customer ID: ${model.customerCode}  |  Mobile: ${model.customerMobile || '-'}`, margin + 16, cy + 4);

  ctx.fillStyle = '#14243A';
  ctx.font = `600 13px ${FONT_FAMILY}`;
  ctx.fillText(`Billing Month: ${model.selectedMonthLabel}`, margin + 410, y + 36);
  ctx.fillStyle = '#334155';
  ctx.font = `500 13px ${FONT_FAMILY}`;
  let gy = y + 58;
  for (const line of groupLines) {
    ctx.fillText(line, margin + 410, gy);
    gy += 18;
  }

  y += customerCardHeight + 16;

  // 3. Five-Metric Summary Strip
  const kpiGap = 10;
  const kpiW = (contentWidth - kpiGap * 4) / 5;
  model.kpiCards.forEach((card, idx) => {
    const kx = margin + idx * (kpiW + kpiGap);
    const fill =
      card.tone === 'amber'
        ? '#FFFBEB'
        : card.tone === 'green'
          ? '#ECFDF5'
          : card.tone === 'red'
            ? '#FEF2F2'
            : '#F8FAFC';
    const border =
      card.tone === 'amber'
        ? '#FCD34D'
        : card.tone === 'green'
          ? '#6EE7B7'
          : card.tone === 'red'
            ? '#FCA5A5'
            : '#CBD5E1';
    const valueColor =
      card.tone === 'amber'
        ? '#B45309'
        : card.tone === 'green'
          ? '#16865C'
          : card.tone === 'red'
            ? '#B91C1C'
            : '#14243A';

    drawRoundedRect(ctx, kx, y, kpiW, kpiHeight, 8, fill, border, 1);
    ctx.textAlign = 'left';
    ctx.fillStyle = '#475569';
    ctx.font = `600 11px ${FONT_FAMILY}`;
    ctx.fillText(card.label, kx + 10, y + 14);
    ctx.fillStyle = valueColor;
    ctx.font = `bold 16px ${FONT_FAMILY}`;
    ctx.fillText(card.value, kx + 10, y + 38);
  });

  y += kpiHeight;

  // 4. Carried-Forward Unpaid Months Strip (when present)
  if (chipsHeight > 0) {
    y += 14;
    drawRoundedRect(ctx, margin, y, contentWidth, chipsHeight, 8, '#FFFBEB', '#FCD34D', 1);
    ctx.textAlign = 'left';
    ctx.fillStyle = '#92400E';
    ctx.font = `bold 12px ${FONT_FAMILY}`;
    ctx.fillText('Previous Unpaid Dues Carried Forward:', margin + 14, y + 12);
    for (const chip of chipRects) {
      drawRoundedRect(ctx, chip.x, y + chip.y, chip.w, chip.h, 5, '#FFFFFF', '#F59E0B', 1);
      ctx.fillStyle = '#78350F';
      ctx.font = `600 12px ${FONT_FAMILY}`;
      ctx.fillText(chip.text, chip.x + 10, y + chip.y + 6);
    }
    y += chipsHeight;
  }

  y += 22;

  // 5. Monthly Billing & Carried-Forward Breakdown Table
  ctx.textAlign = 'left';
  ctx.fillStyle = '#14243A';
  ctx.font = `bold 14px ${FONT_FAMILY}`;
  ctx.fillText('Monthly Billing & Carried-Forward Balance Breakdown', margin, y);
  y += 24;

  const bHeaders = ['Description', 'Chit / Installments', 'Status / Details', 'Amount'];
  let bx = margin;
  for (let i = 0; i < bHeaders.length; i += 1) {
    ctx.fillStyle = '#244A73';
    ctx.fillRect(bx, y, bCols[i], breakdownHeaderH);
    ctx.fillStyle = '#FFFFFF';
    ctx.font = `bold 12px ${FONT_FAMILY}`;
    ctx.textAlign = i === 3 ? 'right' : 'left';
    ctx.fillText(bHeaders[i], i === 3 ? bx + bCols[i] - 12 : bx + 10, y + 11);
    bx += bCols[i];
  }
  y += breakdownHeaderH;

  for (let rIdx = 0; rIdx < breakdownMeasured.length; rIdx += 1) {
    const item = breakdownMeasured[rIdx];
    const rowBg = item.row.isTotal
      ? '#EEF3F9'
      : item.row.isCarriedForward
        ? '#FFFBEB'
        : rIdx % 2 === 1
          ? '#F8FAFC'
          : '#FFFFFF';

    ctx.fillStyle = rowBg;
    ctx.fillRect(margin, y, contentWidth, item.rowH);
    ctx.strokeStyle = '#E2E8F0';
    ctx.lineWidth = 1;
    ctx.strokeRect(margin, y, contentWidth, item.rowH);

    let cx = margin;
    ctx.textAlign = 'left';
    ctx.fillStyle = '#14243A';
    ctx.font = item.row.isTotal ? `bold 12.5px ${FONT_FAMILY}` : `600 12.5px ${FONT_FAMILY}`;
    item.dLines.forEach((line, lIdx) => ctx.fillText(line, cx + 10, y + 10 + lIdx * 17));
    cx += bCols[0];

    ctx.fillStyle = '#334155';
    ctx.font = `500 12px ${FONT_FAMILY}`;
    item.gLines.forEach((line, lIdx) => ctx.fillText(line, cx + 10, y + 10 + lIdx * 17));
    cx += bCols[1];

    ctx.fillStyle = item.row.isCarriedForward ? '#92400E' : '#334155';
    ctx.font = item.row.isTotal ? `bold 12px ${FONT_FAMILY}` : `500 12px ${FONT_FAMILY}`;
    item.sLines.forEach((line, lIdx) => ctx.fillText(line, cx + 10, y + 10 + lIdx * 17));
    cx += bCols[2];

    ctx.textAlign = 'right';
    ctx.fillStyle = item.row.isTotal ? '#14243A' : item.row.isCarriedForward ? '#B45309' : '#182230';
    ctx.font = `bold 13px ${FONT_FAMILY}`;
    ctx.fillText(item.row.amount, cx + bCols[3] - 12, y + 10);

    y += item.rowH;
  }

  y += 18;

  // 6. Payment & Balance Summary Card
  drawRoundedRect(ctx, margin, y, contentWidth, summaryCardH, 8, '#F4F6F9', '#CBD5E1', 1);
  ctx.textAlign = 'left';
  ctx.fillStyle = '#14243A';
  ctx.font = `bold 13.5px ${FONT_FAMILY}`;
  ctx.fillText('Payment & Balance Summary', margin + 16, y + 14);

  let sy = y + 42;
  for (const sRow of model.summaryLines) {
    ctx.textAlign = 'left';
    ctx.fillStyle = sRow.bold ? '#14243A' : '#475569';
    ctx.font = sRow.bold ? `bold 13px ${FONT_FAMILY}` : `500 12.5px ${FONT_FAMILY}`;
    ctx.fillText(sRow.label, margin + 16, sy);

    ctx.textAlign = 'right';
    ctx.fillStyle =
      sRow.tone === 'amber'
        ? '#B45309'
        : sRow.tone === 'green'
          ? '#16865C'
          : sRow.tone === 'red'
            ? '#B91C1C'
            : sRow.tone === 'navy'
              ? '#14243A'
              : '#475569';
    ctx.font = `bold ${sRow.bold ? '13.5px' : '12.5px'} ${FONT_FAMILY}`;
    ctx.fillText(sRow.value, width - margin - 16, sy);
    sy += 24;
  }

  y += summaryCardH;

  // 7. Current Month Installment Schedule (when present)
  if (installmentMeasured.length > 0) {
    y += 16;
    ctx.textAlign = 'left';
    ctx.fillStyle = '#14243A';
    ctx.font = `bold 13.5px ${FONT_FAMILY}`;
    ctx.fillText(`${model.selectedMonthLabel} Installment Schedule`, margin, y);
    y += 24;

    const iHeaders = ['Group', 'Membership', 'Chit Month', 'Bill Amount', 'Paid', 'Pending'];
    let ix = margin;
    for (let i = 0; i < iHeaders.length; i += 1) {
      ctx.fillStyle = '#244A73';
      ctx.fillRect(ix, y, iCols[i], 34);
      ctx.fillStyle = '#FFFFFF';
      ctx.font = `bold 11.5px ${FONT_FAMILY}`;
      ctx.textAlign = i >= 3 ? 'right' : 'left';
      ctx.fillText(iHeaders[i], i >= 3 ? ix + iCols[i] - 10 : ix + 8, y + 11);
      ix += iCols[i];
    }
    y += 34;

    for (let idx = 0; idx < installmentMeasured.length; idx += 1) {
      const m = installmentMeasured[idx];
      ctx.fillStyle = idx % 2 === 1 ? '#F8FAFC' : '#FFFFFF';
      ctx.fillRect(margin, y, contentWidth, m.rowH);
      ctx.strokeStyle = '#E2E8F0';
      ctx.strokeRect(margin, y, contentWidth, m.rowH);

      let cx = margin;
      ctx.textAlign = 'left';
      ctx.fillStyle = '#14243A';
      ctx.font = `600 12px ${FONT_FAMILY}`;
      m.gLines.forEach((line, lIdx) => ctx.fillText(line, cx + 8, y + 9 + lIdx * 16));
      cx += iCols[0];

      ctx.fillStyle = '#334155';
      ctx.font = `500 11.5px ${FONT_FAMILY}`;
      ctx.fillText(m.row.membershipCode, cx + 8, y + 9);
      cx += iCols[1];

      ctx.fillText(m.row.chitMonth, cx + 8, y + 9);
      cx += iCols[2];

      ctx.textAlign = 'right';
      ctx.fillText(m.row.billed, cx + iCols[3] - 10, y + 9);
      cx += iCols[3];

      ctx.fillStyle = '#16865C';
      ctx.fillText(m.row.paid, cx + iCols[4] - 10, y + 9);
      cx += iCols[4];

      ctx.fillStyle = m.row.isPending ? '#B91C1C' : '#16865C';
      ctx.font = `bold 12px ${FONT_FAMILY}`;
      ctx.fillText(m.row.pending, cx + iCols[5] - 10, y + 9);

      y += m.rowH;
    }
  }

  // 8. Recorded Payments Applied (when present)
  if (paymentMeasured.length > 0) {
    y += 16;
    ctx.textAlign = 'left';
    ctx.fillStyle = '#14243A';
    ctx.font = `bold 13.5px ${FONT_FAMILY}`;
    ctx.fillText(`Recorded Payments Applied (Up to ${model.selectedMonthLabel})`, margin, y);
    y += 24;

    const pHeaders = ['Date', 'Receipt #', 'Group', 'Billing Month', 'Method', 'Amount Paid'];
    let px = margin;
    for (let i = 0; i < pHeaders.length; i += 1) {
      ctx.fillStyle = '#244A73';
      ctx.fillRect(px, y, pCols[i], 34);
      ctx.fillStyle = '#FFFFFF';
      ctx.font = `bold 11.5px ${FONT_FAMILY}`;
      ctx.textAlign = i === 5 ? 'right' : 'left';
      ctx.fillText(pHeaders[i], i === 5 ? px + pCols[i] - 10 : px + 8, y + 11);
      px += pCols[i];
    }
    y += 34;

    for (let idx = 0; idx < paymentMeasured.length; idx += 1) {
      const m = paymentMeasured[idx];
      ctx.fillStyle = idx % 2 === 1 ? '#F8FAFC' : '#FFFFFF';
      ctx.fillRect(margin, y, contentWidth, m.rowH);
      ctx.strokeStyle = '#E2E8F0';
      ctx.strokeRect(margin, y, contentWidth, m.rowH);

      let cx = margin;
      ctx.textAlign = 'left';
      ctx.fillStyle = '#334155';
      ctx.font = `500 11.5px ${FONT_FAMILY}`;
      ctx.fillText(m.row.date, cx + 8, y + 9);
      cx += pCols[0];

      ctx.fillStyle = '#14243A';
      ctx.font = `600 11.5px ${FONT_FAMILY}`;
      ctx.fillText(m.row.receiptNumber, cx + 8, y + 9);
      cx += pCols[1];

      ctx.fillStyle = '#334155';
      ctx.font = `500 12px ${FONT_FAMILY}`;
      m.gLines.forEach((line, lIdx) => ctx.fillText(line, cx + 8, y + 9 + lIdx * 16));
      cx += pCols[2];

      ctx.fillText(m.row.billingMonth, cx + 8, y + 9);
      cx += pCols[3];

      ctx.fillText(m.row.method, cx + 8, y + 9);
      cx += pCols[4];

      ctx.textAlign = 'right';
      ctx.fillStyle = '#16865C';
      ctx.font = `bold 12px ${FONT_FAMILY}`;
      ctx.fillText(m.row.amountPaid, cx + pCols[5] - 10, y + 9);

      y += m.rowH;
    }
  }

  // 9. Footer
  y += 18;
  ctx.strokeStyle = '#CBD5E1';
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(margin, y);
  ctx.lineTo(width - margin, y);
  ctx.stroke();

  let fy = y + 12;
  ctx.textAlign = 'left';
  ctx.fillStyle = '#64748B';
  ctx.font = `500 11.5px ${FONT_FAMILY}`;
  for (const line of footerNoteLines) {
    ctx.fillText(line, margin, fy);
    fy += 16;
  }
  ctx.fillStyle = '#475569';
  ctx.font = `600 11.5px ${FONT_FAMILY}`;
  ctx.fillText(model.footerMeta, margin, fy + 4);

  return canvas;
}

export async function createMonthlyReceiptImageBlob(
  data: MonthlyStatementPdfPayload,
  options?: { scale?: number },
): Promise<{ blob: Blob; filename: string; width: number; height: number }> {
  if (!data || !data.customer?.full_name?.trim() || !data.selectedMonth?.trim()) {
    throw new Error('Monthly receipt details are incomplete and cannot be generated.');
  }
  const model = buildMonthlyReceiptImageModel(data);
  const canvas = renderMonthlyReceiptToCanvas(model, options);
  const width = canvas.width;
  const height = canvas.height;
  try {
    const blob = await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (result) => {
          if (!result) {
            reject(new Error('Failed to generate PNG monthly receipt image.'));
            return;
          }
          resolve(result);
        },
        'image/png',
        1,
      );
    });
    return { blob, filename: model.filename, width, height };
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

function triggerPngDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  try {
    link.click();
  } finally {
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  }
}

/**
 * Generates and downloads a customer's cumulative monthly receipt as a high-resolution PNG image.
 * Remains strictly read-only and never modifies financial records.
 */
export async function downloadMonthlyStatementImage(
  data: MonthlyStatementPdfPayload,
  options?: { scale?: number },
): Promise<{ filename: string; width: number; height: number; size: number }> {
  const { blob, filename, width, height } = await createMonthlyReceiptImageBlob(data, options);
  triggerPngDownload(blob, filename);
  return { filename, width, height, size: blob.size };
}
