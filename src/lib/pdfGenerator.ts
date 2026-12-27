import { isTamil } from './language';
import { localCustomerPdf, localReceipt, localTablePdf } from './localPdf';
import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { formatDateDDMMYYYY, formatDateTimeDDMMYYYY } from '@shared/businessDate';
import {
  buildStatementFilename,
  formatYearMonthLabel,
  type CarriedForwardMonthBreakdown,
  type CumulativeMonthlyStatementResult,
  type CumulativePaymentRecordInput,
  type CurrentMonthItemBreakdown,
} from '@shared/cumulativeMonthlyStatement';
import { formatINR } from '@shared/money';

export interface HistoryRow {
  month_number: number;
  due_date?: string;
  receipt_number?: string;
  payment_date?: string;
  payment_method?: string;
  amount_paise?: number;
  payment_status?: string;
}

export interface MonthlyStatementPdfPayload {
  customer: {
    id: number;
    customer_code: string;
    full_name: string;
    mobile: string;
    address?: string | null;
  };
  company: {
    company_name: string;
    address: string;
    phone: string;
    email?: string | null;
    receipt_footer_note?: string | null;
  };
  selectedMonth: string;
  selectedMonthLabel: string;
  generatedDate: string;
  statementNumber: string;
  isPaymentReceivedInSelectedMonth: boolean;
  carriedForwardMonths: CarriedForwardMonthBreakdown[];
  currentMonthItems: CurrentMonthItemBreakdown[];
  paymentsIncluded: CumulativePaymentRecordInput[];
  summary: CumulativeMonthlyStatementResult['summary'];
}
export interface CustomerMonthSlotSummary {
  chit_category: 'FIXED' | 'BID';
  due_id: number;
  membership_id: number;
  membership_code: string;
  slot_holder_name?: string | null;
  group_name: string;
  group_start_date: string;
  chit_value_paise: number;
  month_number: number;
  due_date: string;
  withdrawal_month: number | null;
  payout_status: string;
  applied_bid_paise: number;
  installment_paise: number;
  amount_paid_paise: number;
  balance_paise: number;
  is_shared?: boolean | number | null;
  share_pct?: number | null;
  shared_total_paise?: number | null;
}

export interface ReceiptPdfPayload {
  history: HistoryRow[];
  status: string;
  receiptNumber: string;
  companyName: string;
  companyAddress: string;
  companyPhone: string;
  companyEmail: string;
  customerName: string;
  slotHolderName?: string | null;
  customerCode: string;
  customerMobile: string;
  memberNumber?: string | null;
  groupName: string;
  groupCode?: string | null;
  chitCategory: 'FIXED' | 'BID';
  monthNumber: number;
  issuedDate: string;
  amountPaise: number;
  remainingOutstandingPaise?: number | null;
  remainingMonths: number;
  paymentMethod: string;
  transactionRef: string | null;
  footerNote: string;
  groupStartDate?: string | null;
  chitValuePaise?: number | null;
  withdrawalMonth?: number | null;
  payoutStatus?: string | null;
  dueDate?: string | null;
  customerMonthSlots?: CustomerMonthSlotSummary[];
  isShared?: boolean;
  sharePct?: number | null;
  holderSharePaise?: number | null;
  sharedTotalPaise?: number | null;
}

/**
 * jsPDF built-in Helvetica lacks the ₹ glyph; use "INR " in PDF binary output
 * while keeping crisp Indian comma grouping.
 */
function formatPdfInr(paise: number): string {
  return formatINR(paise).replace('₹', 'INR ');
}

export function downloadReceiptPdf(data: ReceiptPdfPayload): void {
  if (!data || !data.receiptNumber?.trim() || !data.customerName?.trim() || !data.issuedDate?.trim()) {
    throw new Error('Payment receipt details are incomplete and cannot be downloaded.');
  }
  const safeName = data.receiptNumber.trim().replace(/[^\w.-]/g, '_');
  try {
    if (isTamil() || /[\u0B80-\u0BFF]/.test(JSON.stringify(data))) {
      localReceipt(data);
      return;
    }
    createReceiptDocument(data).save(`${safeName}.pdf`);
  } catch (err) {
    throw new Error(
      err instanceof Error && err.message
        ? `Failed to generate PDF receipt: ${err.message}`
        : 'Failed to generate PDF receipt. Please try again.',
    );
  }
}

export function createReceiptDocument(data: ReceiptPdfPayload) {
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();

  const bill = data.status === 'UNPAID';
  const reversed = data.status === 'REVERSED';
  const unpaid = data.history.filter(r => r.payment_status === 'UNPAID');
  const totalDue = unpaid.reduce((total, r) => total + (r.amount_paise ?? 0), 0);
  const partial = unpaid.some(r => r.month_number === data.monthNumber);
  // Header Banner
  doc.setFillColor(20, 36, 58); // #14243A
  doc.rect(0, 0, pageWidth, 88, 'F');

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(17);
  doc.text(data.companyName, 40, 36);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.text(data.companyAddress, 40, 54);
  doc.text([data.companyPhone, data.companyEmail].filter(Boolean).join('  |  '), 40, 68);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.text(bill ? 'MONTHLY BILL' : reversed ? 'REVERSED RECEIPT' : 'PAYMENT RECEIPT', pageWidth - 40, 38, { align: 'right' });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(10);
  doc.text(data.receiptNumber, pageWidth - 40, 56, { align: 'right' });
  doc.text(`Date: ${formatDateDDMMYYYY(data.issuedDate)}`, pageWidth - 40, 70, { align: 'right' });

  // Customer & Chit Details Card
  doc.setTextColor(24, 34, 48);
  doc.setDrawColor(226, 232, 240);
  doc.setFillColor(248, 250, 252);
  doc.roundedRect(40, 112, pageWidth - 80, 92, 4, 4, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(117, 129, 149);
  doc.text(bill ? 'BILLED TO' : 'RECEIVED FROM', 56, 132);
  doc.text('CHIT MEMBERSHIP DETAILS', 310, 132);

  doc.setTextColor(24, 34, 48);
  doc.setFontSize(11);
  doc.text(data.customerName, 56, 150);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.text(`Customer ID: ${data.customerCode}`, 56, 166);
  doc.text(`Mobile: ${data.customerMobile}`, 56, 181);

  const sharedGroupLabel =
    data.isShared && !/\(Shared Membership\)/i.test(data.groupName)
      ? `${data.groupName} (Shared Membership)`
      : data.groupName;

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.text(
    `${sharedGroupLabel}${data.groupCode ? ` (${data.groupCode})` : ''}`,
    310,
    150,
  );
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.text(
    `Chit Type: ${data.chitCategory === 'FIXED' ? 'Fixed Chit' : 'Bid Chit'}${
      data.memberNumber ? `  |  Member: ${data.memberNumber}` : ''
    }${data.isShared && data.sharePct != null ? `  |  Share: ${data.sharePct}%` : ''}`,
    310,
    166,
  );
  doc.text(
    `Installment: Month ${data.monthNumber}  |  Status: ${
      bill ? 'Unpaid' : reversed ? 'Reversed' : partial ? 'Partially Paid' : 'Paid'
    }`,
    310,
    181,
  );

  // Payment Breakdown Table
  const priorUnpaid = unpaid.filter((r) => r.month_number < data.monthNumber);
  const billRows: string[][] = [];
  if (bill) {
    if (priorUnpaid.length > 0) {
      for (const prev of priorUnpaid) {
        const label = prev.due_date
          ? `${formatYearMonthLabel(prev.due_date.slice(0, 7))} (Month ${prev.month_number}) pending`
          : `Month ${prev.month_number} pending`;
        billRows.push([label, 'Unpaid (Carried Forward)', formatPdfInr(prev.amount_paise ?? 0)]);
      }
    } else if (totalDue > data.amountPaise) {
      billRows.push(['Previous months', 'Unpaid (Carried Forward)', formatPdfInr(totalDue - data.amountPaise)]);
    } else {
      billRows.push(['Previous months', '-', formatPdfInr(0)]);
    }
    billRows.push([`Month ${data.monthNumber} - ${sharedGroupLabel} (Current Bill)`, 'Unpaid', formatPdfInr(data.amountPaise)]);
    billRows.push(['Total amount due', 'Unpaid', formatPdfInr(totalDue)]);
  }

  autoTable(doc, {
    startY: 224,
    margin: { left: 40, right: 40 },
    headStyles: { fillColor: [36, 74, 115], textColor: 255, fontSize: 9.5 },
    bodyStyles: { fontSize: 9.5, textColor: [24, 34, 48] },
    columnStyles: bill ? { 0: { cellWidth: 240 }, 2: { halign: 'right', fontStyle: 'bold' } } : undefined,
    head: bill ? [['Particulars', 'Status', 'Amount Due']] : [['Particulars', 'Payment Method', 'Transaction Ref', 'Amount']],
    body: bill ? billRows : [
      [
        `Chit Installment Payment - Month ${data.monthNumber} (${sharedGroupLabel})${
          data.isShared && data.sharePct != null && data.holderSharePaise != null
            ? ` [Your ${data.sharePct}% share: ${formatPdfInr(data.holderSharePaise)}${
                data.sharedTotalPaise != null ? ` of ${formatPdfInr(data.sharedTotalPaise)}` : ''
              }]`
            : ''
        }`,
        data.paymentMethod.replace('_', ' '),
        data.transactionRef || '-',
        formatPdfInr(data.amountPaise),
      ],
    ],
  });

  const finalY = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 24;

  // Totals Summary Box
  doc.setFillColor(244, 246, 249);
  doc.rect(pageWidth - 280, finalY, 240, 68, 'F');
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.setTextColor(117, 129, 149);
  doc.text(bill ? 'Total to pay:' : reversed ? 'Reversed:' : 'Amount Paid:', pageWidth - 266, finalY + 24);
  doc.text('Remaining months:', pageWidth - 266, finalY + 46);

  doc.setFont('helvetica', 'bold');
  doc.setTextColor(22, 134, 92);
  doc.text(formatPdfInr(bill ? totalDue : data.amountPaise), pageWidth - 52, finalY + 24, { align: 'right' });
  doc.setTextColor(24, 34, 48);
  doc.text(String(data.remainingMonths), pageWidth - 52, finalY + 46, {
    align: 'right',
  });

  doc.setFont('helvetica', 'bold');
  doc.text('Payment history | Months 1 - ' + data.monthNumber, 40, finalY + 92);
  autoTable(doc, {
    startY: finalY + 102, margin: { left: 40, right: 40, bottom: 85 },
    headStyles: { fillColor: [36, 74, 115] }, styles: { fontSize: 9 },
    head: [['Month', 'Status', 'Receipt #', 'Date', 'Method', 'Amount']],
    body: data.history.map(row => [String(row.month_number), row.payment_status === 'UNPAID' ? 'Unpaid' : row.payment_status === 'REVERSED' ? 'Reversed' : row.payment_status === 'NOT_BILLED' ? 'Not billed' : 'Paid', row.receipt_number || '-',
      row.payment_date ? formatDateDDMMYYYY(row.payment_date) : '-', row.payment_method?.replaceAll('_', ' ') || '-',
      row.payment_status === 'REVERSED' ? 'Reversed' : row.amount_paise == null ? '-' : formatPdfInr(row.amount_paise)]),
  });
  const sigY = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 38;
  doc.setDrawColor(203, 213, 225);
  doc.line(pageWidth - 200, sigY, pageWidth - 40, sigY);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(117, 129, 149);
  doc.text('Authorized Signatory', pageWidth - 120, sigY + 14, { align: 'center' });

  doc.setFontSize(8.5);
  const carryForwardNote =
    "Previous unpaid monthly dues are carried forward into the current month's outstanding balance.";
  const footerLine = data.footerNote
    ? `${data.footerNote} ${carryForwardNote}`
    : carryForwardNote;
  doc.text(footerLine, 40, sigY + 14, {
    maxWidth: 320,
  });

  return doc;
}

function triggerPdfDownload(doc: jsPDF, filename: string): void {
  if (typeof document !== 'undefined' && typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
    const blob = doc.output('blob');
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.rel = 'noopener';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    return;
  }
  doc.save(filename);
}

/**
 * Generates a cumulative monthly billing statement / receipt PDF with automatic
 * carry-forward of prior unpaid monthly balances.
 */
export function createMonthlyStatementDocument(data: MonthlyStatementPdfPayload) {
  const companyName = data.company?.company_name || 'Alaiamman Chit Fund';
  const companyAddress = data.company?.address || '';
  const contactLine = [data.company?.phone, data.company?.email].filter(Boolean).join('  |  ');
  const carryNote = "Previous unpaid monthly dues are carried forward into the current month's outstanding balance.";
  const titleText = data.isPaymentReceivedInSelectedMonth
    ? 'MONTHLY STATEMENT & PAYMENT SUMMARY'
    : 'MONTHLY BILL STATEMENT';

  const breakdownRows: string[][] = [];
  for (const prev of data.carriedForwardMonths) {
    const groupSummary = Array.from(
      new Set(prev.dues.map((d) => `${d.groupName} (M${d.monthNumber})`)),
    ).join(', ');
    const statusInfo =
      prev.paidPaise > 0
        ? `Partially Paid (Bill ${formatPdfInr(prev.billedPaise)} | Paid ${formatPdfInr(prev.paidPaise)})`
        : 'Unpaid (Carried Forward)';
    breakdownRows.push([
      `${prev.monthLabel} pending`,
      groupSummary || '-',
      statusInfo,
      formatPdfInr(prev.pendingPaise),
    ]);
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
          ? `Partially Paid (Paid ${formatPdfInr(data.summary.currentMonthPaidPaise)})`
          : 'Current Month Bill (Unpaid)';

  breakdownRows.push([
    `${data.selectedMonthLabel} current bill`,
    currentGroups || '-',
    currentStatus,
    formatPdfInr(data.summary.currentMonthBillPaise),
  ]);
  breakdownRows.push([
    'Total amount due',
    'Opening pending + Current month bill',
    data.summary.closingPendingPaise <= 0 ? 'Settled' : 'Cumulative Due',
    formatPdfInr(data.summary.totalAmountDuePaise),
  ]);

  if (isTamil() || /[\u0B80-\u0BFF]/.test(JSON.stringify(data))) {
    const filename = buildStatementFilename(data.customer.full_name, data.selectedMonth).replace(/\.pdf$/i, '');
    return localTablePdf(
      filename,
      `${companyName} · ${titleText}`,
      [
        [companyAddress, contactLine].filter(Boolean).join('  |  '),
        `${data.customer.full_name} (${data.customer.customer_code}) · ${data.customer.mobile}`,
        `Billing Period: ${data.selectedMonthLabel} · Statement: ${data.statementNumber} · Date: ${formatDateDDMMYYYY(data.generatedDate)}`,
        `Opening Pending: ${formatPdfInr(data.summary.openingPendingPaise)} | Current Bill: ${formatPdfInr(data.summary.currentMonthBillPaise)} | Total Due: ${formatPdfInr(data.summary.totalAmountDuePaise)}`,
        `Paid (Current Month): ${formatPdfInr(data.summary.currentMonthPaidPaise)} | Remaining Pending Balance: ${formatPdfInr(data.summary.closingPendingPaise)}`,
        carryNote,
      ],
      ['Description', 'Chit Groups', 'Status / Details', 'Amount'],
      breakdownRows,
      false,
      false,
    );
  }

  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const margin = 36;

  // Header Banner
  doc.setFillColor(20, 36, 58);
  doc.rect(0, 0, pageWidth, 92, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(16);
  doc.text(companyName, margin, 32);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  if (companyAddress) doc.text(companyAddress, margin, 49, { maxWidth: 290 });
  if (contactLine) doc.text(contactLine, margin, 72);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text(titleText, pageWidth - margin, 30, { align: 'right' });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.text(`Ref: ${data.statementNumber}`, pageWidth - margin, 48, { align: 'right' });
  doc.text(`Billing Month: ${data.selectedMonthLabel}`, pageWidth - margin, 62, { align: 'right' });
  doc.text(`Generated: ${formatDateDDMMYYYY(data.generatedDate)}`, pageWidth - margin, 76, { align: 'right' });

  // Customer Details Card (supports long names cleanly)
  const nameLines = doc.splitTextToSize(data.customer.full_name, 255) as string[];
  const cardHeight = Math.max(82, 54 + nameLines.length * 14);
  doc.setDrawColor(226, 232, 240);
  doc.setFillColor(248, 250, 252);
  doc.roundedRect(margin, 108, pageWidth - margin * 2, cardHeight, 4, 4, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(8.5);
  doc.setTextColor(117, 129, 149);
  doc.text('BILLED TO CUSTOMER', margin + 12, 125);
  doc.text('BILLING PERIOD DETAILS', 330, 125);

  doc.setTextColor(24, 34, 48);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text(nameLines, margin + 12, 142);

  const afterNameY = 142 + nameLines.length * 13;
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.text(`Customer ID: ${data.customer.customer_code}  |  Mobile: ${data.customer.mobile}`, margin + 12, afterNameY);

  const allGroupNames = Array.from(
    new Set([
      ...data.carriedForwardMonths.flatMap((m) => m.dues.map((d) => d.groupName)),
      ...data.currentMonthItems.map((i) => i.groupName),
    ]),
  ).join(', ');
  doc.text(`Billing Month: ${data.selectedMonthLabel}`, 330, 142);
  doc.text(`Chit Groups: ${allGroupNames || '-'}`, 330, 157, { maxWidth: pageWidth - margin - 340 });

  // Monthly Billing Breakdown Table
  const tableStartY = 108 + cardHeight + 18;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10.5);
  doc.setTextColor(20, 36, 58);
  doc.text('Monthly Billing & Carried-Forward Balance Breakdown', margin, tableStartY);

  autoTable(doc, {
    startY: tableStartY + 8,
    margin: { left: margin, right: margin, bottom: 72 },
    headStyles: { fillColor: [36, 74, 115], textColor: 255, fontSize: 9 },
    styles: { fontSize: 8.8, cellPadding: 5, textColor: [24, 34, 48] },
    alternateRowStyles: { fillColor: [248, 250, 252] },
    columnStyles: { 3: { halign: 'right', fontStyle: 'bold' } },
    head: [['Description', 'Chit / Installments', 'Status / Note', 'Amount']],
    body: breakdownRows,
    didParseCell(hookData) {
      if (hookData.section === 'body' && hookData.row.index === breakdownRows.length - 1) {
        hookData.cell.styles.fillColor = [238, 243, 249];
        hookData.cell.styles.fontStyle = 'bold';
      }
    },
  });

  let y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 18;
  if (y + 128 > pageHeight - 72) {
    doc.addPage();
    y = 44;
  }

  // Payment & Balance Summary Card
  doc.setFillColor(244, 246, 249);
  doc.setDrawColor(203, 213, 225);
  doc.roundedRect(margin, y, pageWidth - margin * 2, 112, 4, 4, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(20, 36, 58);
  doc.text('Payment & Balance Summary', margin + 14, y + 20);

  const summaryRows: Array<[string, string, [number, number, number]]> = [
    ['Opening pending balance (previous unpaid months):', formatPdfInr(data.summary.openingPendingPaise), [24, 34, 48]],
    [`Current month bill (${data.selectedMonthLabel}):`, formatPdfInr(data.summary.currentMonthBillPaise), [24, 34, 48]],
    ['Total amount due:', formatPdfInr(data.summary.totalAmountDuePaise), [20, 36, 58]],
    [`Amount paid (${data.selectedMonthLabel}):`, formatPdfInr(data.summary.currentMonthPaidPaise), [22, 134, 92]],
    ['Previous payments credited (earlier months):', formatPdfInr(data.summary.previousPaidPaise), [71, 85, 105]],
    [
      'Remaining pending balance:',
      formatPdfInr(data.summary.closingPendingPaise),
      data.summary.closingPendingPaise > 0 ? [185, 28, 28] : [22, 134, 92],
    ],
  ];

  let sy = y + 36;
  for (const [label, value, color] of summaryRows) {
    const isFinal = label.startsWith('Remaining pending balance');
    doc.setFont('helvetica', isFinal ? 'bold' : 'normal');
    doc.setFontSize(isFinal ? 10 : 9);
    doc.setTextColor(71, 85, 105);
    doc.text(label, margin + 14, sy);
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(...color);
    doc.text(value, pageWidth - margin - 14, sy, { align: 'right' });
    sy += 14;
  }

  y += 130;

  // Current Month Installments Table (if any)
  if (data.currentMonthItems.length > 0) {
    if (y + 70 > pageHeight - 72) {
      doc.addPage();
      y = 44;
    }
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.setTextColor(20, 36, 58);
    doc.text(`${data.selectedMonthLabel} Installment Schedule`, margin, y);

    autoTable(doc, {
      startY: y + 8,
      margin: { left: margin, right: margin, bottom: 72 },
      headStyles: { fillColor: [36, 74, 115], textColor: 255, fontSize: 8.5 },
      styles: { fontSize: 8.5, cellPadding: 4, textColor: [24, 34, 48] },
      columnStyles: { 3: { halign: 'right' }, 4: { halign: 'right' }, 5: { halign: 'right', fontStyle: 'bold' } },
      head: [['Group', 'Membership', 'Chit Month', 'Bill Amount', 'Paid', 'Pending']],
      body: data.currentMonthItems.map((item) => [
        item.slotHolderName ? `${item.groupName} (${item.slotHolderName})` : item.groupName,
        item.membershipCode,
        `M${item.monthNumber} (${formatDateDDMMYYYY(item.dueDate)})`,
        formatPdfInr(item.billedPaise),
        formatPdfInr(item.paidPaise),
        formatPdfInr(item.pendingPaise),
      ]),
    });

    y = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 18;
  }

  // Payments Recorded Section (only actual COMPLETED payments)
  if (data.paymentsIncluded.length > 0) {
    if (y + 70 > pageHeight - 72) {
      doc.addPage();
      y = 44;
    }
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10);
    doc.setTextColor(20, 36, 58);
    doc.text(`Recorded Payments Applied (Up to ${data.selectedMonthLabel})`, margin, y);

    autoTable(doc, {
      startY: y + 8,
      margin: { left: margin, right: margin, bottom: 72 },
      headStyles: { fillColor: [36, 74, 115], textColor: 255, fontSize: 8.5 },
      styles: { fontSize: 8.5, cellPadding: 4, textColor: [24, 34, 48] },
      columnStyles: { 5: { halign: 'right', fontStyle: 'bold' } },
      head: [['Date', 'Receipt / Payment #', 'Group', 'Billing Month', 'Method', 'Amount Paid']],
      body: data.paymentsIncluded.map((p) => [
        formatDateDDMMYYYY(p.payment_date),
        p.receipt_number || p.payment_code || '-',
        p.group_name,
        formatYearMonthLabel(p.due_year_month),
        p.payment_method.replaceAll('_', ' '),
        formatPdfInr(p.amount_paise),
      ]),
    });
  }

  // Footers across all pages
  const totalPages = doc.getNumberOfPages();
  for (let i = 1; i <= totalPages; i += 1) {
    doc.setPage(i);
    doc.setDrawColor(226, 232, 240);
    doc.line(margin, pageHeight - 54, pageWidth - margin, pageHeight - 54);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(100, 116, 139);
    doc.text(carryNote, margin, pageHeight - 40, { maxWidth: pageWidth - margin * 2 - 120 });
    doc.text(
      `${data.customer.customer_code}  |  ${data.statementNumber}  |  ${data.company?.phone || ''}`,
      margin,
      pageHeight - 24,
    );
    doc.text(`Page ${i} / ${totalPages}`, pageWidth - margin, pageHeight - 24, { align: 'right' });
  }

  return doc;
}

export function downloadMonthlyStatementPdf(data: MonthlyStatementPdfPayload): void {
  if (!data || !data.customer?.full_name?.trim() || !data.selectedMonth?.trim()) {
    throw new Error('Monthly statement details are incomplete and cannot be downloaded.');
  }
  const fileName = buildStatementFilename(data.customer.full_name, data.selectedMonth);
  const doc = createMonthlyStatementDocument(data);
  triggerPdfDownload(doc, fileName);
}

export function downloadReportPdf(params: {
  title: string;
  companyName: string;
  companyAddress: string;
  filterSummary: string;
  columns: string[];
  rows: string[][];
  summaryItems: Array<{ label: string; value: string }>;
  filename: string;
}): void {
  if (isTamil() || /[\u0B80-\u0BFF]/.test(JSON.stringify(params))) {
    return void localTablePdf(params.filename, params.title, [params.companyName, params.companyAddress,
      params.filterSummary, params.summaryItems.map(item => item.label + ' ' + item.value).join(' · ')],
      params.columns, params.rows, true);
  }
  const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();

  doc.setFillColor(20, 36, 58);
  doc.rect(0, 0, pageWidth, 68, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(14);
  doc.text(params.companyName, 36, 28);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.text(params.companyAddress, 36, 46);

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.text(params.title, pageWidth - 36, 28, { align: 'right' });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.text(`Generated: ${formatDateDDMMYYYY(new Date())}`, pageWidth - 36, 46, {
    align: 'right',
  });

  doc.setTextColor(117, 129, 149);
  doc.setFontSize(9);
  doc.text(`Filters: ${params.filterSummary || 'All Records'}`, 36, 86);

  autoTable(doc, {
    startY: 98,
    margin: { left: 36, right: 36 },
    headStyles: { fillColor: [36, 74, 115], textColor: 255, fontSize: 8.5 },
    bodyStyles: { fontSize: 8.5, textColor: [24, 34, 48] },
    head: [params.columns],
    body: params.rows.map((r) => r.map((cell) => cell.replace(/₹/g, 'INR '))),
  });

  const finalY = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 20;
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(10);
  doc.setTextColor(20, 36, 58);
  let xCursor = 36;
  for (const item of params.summaryItems) {
    doc.text(`${item.label}: ${item.value.replace(/₹/g, 'INR ')}`, xCursor, finalY);
    xCursor += 220;
  }

  doc.save(`${params.filename}.pdf`);
}

export { downloadCsv } from './csvExport';

export interface CustomerExportPayload {
  generatedAt: string;
  company?: {
    company_name?: string;
    address?: string;
    phone?: string;
    email?: string;
  };
  customer: {
    id: number;
    customer_code: string;
    full_name: string;
    father_husband_name?: string | null;
    gender?: string | null;
    mobile: string;
    alternate_mobile?: string | null;
    email?: string | null;
    address: string;
    city?: string | null;
    district?: string | null;
    state?: string | null;
    pin_code?: string | null;
    date_of_birth?: string | null;
    registration_date: string;
    status: string;
    notes?: string | null;
  };
  kyc: {
    overallStatus: string;
    aadhaar: {
      status: string;
      maskedNumber?: string | null;
      updatedAt?: string | null;
      verifiedByName?: string | null;
      rejectionReason?: string | null;
    };
    pan: {
      status: string;
      maskedNumber?: string | null;
      updatedAt?: string | null;
      verifiedByName?: string | null;
      rejectionReason?: string | null;
    };
  };
  fixedMemberships: Array<{
    membership_code: string;
    group_name: string;
    group_code?: string;
    series_code: string;
    chit_value_paise: number;
    min_installment_paise?: number;
    max_installment_paise?: number;
    duration_months?: number;
    joined_date?: string;
    registration_date?: string;
    withdrawal_month: number;
    group_status?: string;
    membership_status: string;
    current_payment_status?: string;
    total_paid_paise: number;
    total_payable_paise: number;
    outstanding_paise?: number;
  }>;
  bidMemberships: Array<{
    membership_code: string;
    group_name: string;
    group_code?: string;
    scheme_name: string;
    chit_value_paise: number;
    base_installment_paise?: number;
    duration_months?: number;
    joined_date?: string;
    slot_number: number;
    has_won: number;
    won_month: number | null;
    group_status?: string;
    status: string;
    current_payment_status?: string;
    total_paid_paise: number;
    outstanding_paise: number;
  }>;
  payments: Array<{
    payment_code: string;
    chit_category: string;
    group_name?: string | null;
    month_number: number;
    amount_due_paise?: number;
    amount_paise: number;
    payment_method: string;
    payment_status: string;
    payment_date: string;
    receipt_number?: string | null;
    transaction_ref?: string | null;
  }>;
  financialSummary: {
    totalPaidPaise: number;
    totalPendingPaise: number;
    paidInstallmentsCount: number;
    pendingInstallmentsCount: number;
    overdueInstallmentsCount: number;
  };
}

function pdfVal(v: string | null | undefined): string {
  return v && v.trim() ? v.trim() : 'Not Provided';
}

function humanStatus(s: string | null | undefined): string {
  if (!s) return 'Not Submitted';
  if (s === 'OVERDUE') return 'Unpaid';
  return s.replace(/_/g, ' ').toLowerCase().replace(/\b\w/g, (ch) => ch.toUpperCase());
}

export function downloadCustomerDetailsPdf(data: CustomerExportPayload): void {
  if (isTamil() || /[\u0B80-\u0BFF]/.test(JSON.stringify(data))) {
    return localCustomerPdf(data);
  }
  createCustomerDetailsDocument(data).save(`${data.customer.customer_code}_customer_details.pdf`);
}

export function createCustomerDetailsDocument(data: CustomerExportPayload) {
  const doc = new jsPDF({ orientation: 'portrait', unit: 'pt', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  const marginX = 36;
  const c = data.customer;
  const companyName = data.company?.company_name || 'Alaiamman Chit Fund';
  const generatedStr = formatDateTimeDDMMYYYY(data.generatedAt);

  // Header Banner (Alaiamman branding)
  doc.setFillColor(20, 36, 58); // #14243A
  doc.rect(0, 0, pageWidth, 84, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(16);
  doc.text(companyName, marginX, 32);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  if (data.company?.address) {
    doc.text(data.company.address, marginX, 49, { maxWidth: 320 });
  }
  const contactLine = [data.company?.phone, data.company?.email].filter(Boolean).join('  |  ');
  if (contactLine) {
    doc.text(contactLine, marginX, 66);
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(12);
  doc.text('CUSTOMER COMPLETE REPORT', pageWidth - marginX, 32, { align: 'right' });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.text(`Customer ID: ${c.customer_code}`, pageWidth - marginX, 49, { align: 'right' });
  doc.setFontSize(8.5);
  doc.text(`Generated: ${generatedStr}`, pageWidth - marginX, 66, { align: 'right' });

  const getNextY = (pad = 18) =>
    ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? 96) + pad;

  const drawSectionTitle = (title: string, yPos: number): number => {
    let y = yPos;
    if (y > pageHeight - 90) {
      doc.addPage();
      y = 44;
    }
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(10.5);
    doc.setTextColor(20, 36, 58);
    doc.text(title, marginX, y);
    doc.setDrawColor(203, 213, 225);
    doc.line(marginX, y + 4, pageWidth - marginX, y + 4);
    return y + 12;
  };

  // SECTION 1 — Customer Information
  let cursorY = drawSectionTitle('1. Customer Information', 108);
  autoTable(doc, {
    startY: cursorY,
    margin: { left: marginX, right: marginX, bottom: 48 },
    theme: 'grid',
    styles: { fontSize: 8.5, cellPadding: 4.5, textColor: [24, 34, 48] },
    columnStyles: {
      0: { fontStyle: 'bold', cellWidth: 112, fillColor: [248, 250, 252], textColor: [71, 85, 105] },
      1: { cellWidth: 148 },
      2: { fontStyle: 'bold', cellWidth: 112, fillColor: [248, 250, 252], textColor: [71, 85, 105] },
      3: { cellWidth: 'auto' },
    },
    body: [
      ['Customer ID', c.customer_code, 'Customer Status', humanStatus(c.status)],
      ['Full Name', c.full_name, "Father's / Husband's", pdfVal(c.father_husband_name)],
      ['Date of Birth', c.date_of_birth ? formatDateDDMMYYYY(c.date_of_birth) : 'Not Provided', 'Gender', pdfVal(c.gender)],
      ['Mobile Number', c.mobile, 'Alternate Mobile', pdfVal(c.alternate_mobile)],
      ['Email Address', pdfVal(c.email), 'Registration Date', formatDateDDMMYYYY(c.registration_date)],
      ['City', pdfVal(c.city), 'District', pdfVal(c.district)],
      ['State', pdfVal(c.state), 'PIN Code', pdfVal(c.pin_code)],
      [
        'Residential Address',
        { content: pdfVal(c.address), colSpan: 3 },
      ],
    ],
  });

  // SECTION 2 — KYC Information (Masked Only)
  cursorY = drawSectionTitle('2. KYC Verification Information (Masked)', getNextY(18));
  autoTable(doc, {
    startY: cursorY,
    margin: { left: marginX, right: marginX, bottom: 48 },
    headStyles: { fillColor: [36, 74, 115], textColor: 255, fontSize: 8.5 },
    bodyStyles: { fontSize: 8.5, textColor: [24, 34, 48] },
    head: [['Document Category', 'KYC Status', 'Masked Ref', 'Last Updated', 'Verified By', 'Rejection Reason']],
    body: [
      [
        'Aadhaar Card',
        humanStatus(data.kyc.aadhaar.status),
        pdfVal(data.kyc.aadhaar.maskedNumber),
        data.kyc.aadhaar.updatedAt ? formatDateTimeDDMMYYYY(data.kyc.aadhaar.updatedAt) : 'Not Available',
        pdfVal(data.kyc.aadhaar.verifiedByName),
        data.kyc.aadhaar.status === 'REJECTED' ? pdfVal(data.kyc.aadhaar.rejectionReason) : '-',
      ],
      [
        'PAN Card',
        humanStatus(data.kyc.pan.status),
        pdfVal(data.kyc.pan.maskedNumber),
        data.kyc.pan.updatedAt ? formatDateTimeDDMMYYYY(data.kyc.pan.updatedAt) : 'Not Available',
        pdfVal(data.kyc.pan.verifiedByName),
        data.kyc.pan.status === 'REJECTED' ? pdfVal(data.kyc.pan.rejectionReason) : '-',
      ],
    ],
  });

  // SECTION 3 — Associated Chit Groups
  cursorY = drawSectionTitle('3. Associated Chit Groups', getNextY(18));
  if (data.fixedMemberships.length === 0 && data.bidMemberships.length === 0) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(117, 129, 149);
    doc.text('This customer is not currently associated with any chit group.', marginX, cursorY + 10);
    (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable = { finalY: cursorY + 20 };
  } else {
    if (data.fixedMemberships.length > 0) {
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9);
      doc.setTextColor(36, 74, 115);
      doc.text('A. Fixed Chit Groups', marginX, cursorY + 6);
      autoTable(doc, {
        startY: cursorY + 12,
        margin: { left: marginX, right: marginX, bottom: 48 },
        headStyles: { fillColor: [36, 74, 115], textColor: 255, fontSize: 8 },
        bodyStyles: { fontSize: 8, textColor: [24, 34, 48] },
        head: [[
          'Group Name & ID',
          'Member #',
          'Chit Value',
          'Installment',
          'Duration',
          'Joined',
          'Group Status',
          'Payment Status',
        ]],
        body: data.fixedMemberships.map((fm) => {
          const instText =
            fm.min_installment_paise && fm.max_installment_paise
              ? fm.min_installment_paise === fm.max_installment_paise
                ? formatPdfInr(fm.min_installment_paise)
                : `${formatPdfInr(fm.min_installment_paise)} - ${formatPdfInr(fm.max_installment_paise)}`
              : '-';
          return [
            `${fm.group_name}\n(${fm.group_code || `Series ${fm.series_code}`})`,
            `${fm.membership_code}\n(W/M: M${fm.withdrawal_month})`,
            formatPdfInr(fm.chit_value_paise),
            instText,
            `${fm.duration_months || 20} Months`,
            formatDateDDMMYYYY(fm.joined_date || fm.registration_date),
            humanStatus(fm.group_status || fm.membership_status),
            humanStatus(fm.current_payment_status || 'PENDING'),
          ];
        }),
      });
      cursorY = getNextY(14);
    }

    if (data.bidMemberships.length > 0) {
      if (cursorY > pageHeight - 90) {
        doc.addPage();
        cursorY = 44;
      }
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(9);
      doc.setTextColor(36, 74, 115);
      doc.text('B. Bid Chit Groups', marginX, cursorY + 6);
      autoTable(doc, {
        startY: cursorY + 12,
        margin: { left: marginX, right: marginX, bottom: 48 },
        headStyles: { fillColor: [36, 74, 115], textColor: 255, fontSize: 8 },
        bodyStyles: { fontSize: 8, textColor: [24, 34, 48] },
        head: [[
          'Group Name & ID',
          'Member #',
          'Chit Value',
          'Base Inst.',
          'Duration',
          'Joined',
          'Group Status',
          'Payment Status',
        ]],
        body: data.bidMemberships.map((bm) => [
          `${bm.group_name}\n(${bm.group_code || bm.scheme_name})`,
          `${bm.membership_code}\n(Slot #${bm.slot_number})`,
          formatPdfInr(bm.chit_value_paise),
          bm.base_installment_paise ? formatPdfInr(bm.base_installment_paise) : '-',
          `${bm.duration_months || '-'} Months`,
          formatDateDDMMYYYY(bm.joined_date),
          humanStatus(bm.group_status || bm.status),
          humanStatus(bm.current_payment_status || 'PENDING'),
        ]),
      });
    }
  }

  // SECTION 4 — Complete Payment History
  cursorY = drawSectionTitle('4. Complete Payment History', getNextY(18));
  if (data.payments.length === 0) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(9);
    doc.setTextColor(117, 129, 149);
    doc.text('No payment records found for this customer.', marginX, cursorY + 10);
    (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable = { finalY: cursorY + 20 };
  } else {
    autoTable(doc, {
      startY: cursorY,
      margin: { left: marginX, right: marginX, bottom: 48 },
      headStyles: { fillColor: [36, 74, 115], textColor: 255, fontSize: 8 },
      bodyStyles: { fontSize: 7.8, textColor: [24, 34, 48] },
      head: [[
        'Date',
        'Chit Group',
        'Inst #',
        'Amount Due',
        'Amount Paid',
        'Method',
        'Receipt #',
        'Txn Ref',
        'Status',
      ]],
      body: data.payments.map((p) => [
        formatDateDDMMYYYY(p.payment_date),
        `${p.group_name || p.chit_category}\n(${p.chit_category})`,
        `M${p.month_number}`,
        formatPdfInr(p.amount_due_paise ?? p.amount_paise),
        formatPdfInr(p.amount_paise),
        p.payment_method.replace(/_/g, ' '),
        p.receipt_number || '-',
        p.transaction_ref || '-',
        humanStatus(p.payment_status === 'COMPLETED' ? 'PAID' : p.payment_status),
      ]),
    });
  }

  // SECTION 5 — Financial Summary
  cursorY = drawSectionTitle('5. Financial Summary', getNextY(18));
  autoTable(doc, {
    startY: cursorY,
    margin: { left: marginX, right: marginX, bottom: 48 },
    theme: 'grid',
    headStyles: { fillColor: [20, 36, 58], textColor: 255, fontSize: 8.5 },
    bodyStyles: { fontSize: 9, fontStyle: 'bold', textColor: [24, 34, 48] },
    head: [[
      'Total Amount Paid',
      'Total Pending Amount',
      'Paid Installments',
      'Pending Installments',
    ]],
    body: [[
      formatPdfInr(data.financialSummary.totalPaidPaise),
      formatPdfInr(data.financialSummary.totalPendingPaise),
      String(data.financialSummary.paidInstallmentsCount),
      String(data.financialSummary.pendingInstallmentsCount),
    ]],
  });

  // Page numbers & footer on every page
  const totalPages = doc.getNumberOfPages();
  for (let i = 1; i <= totalPages; i++) {
    doc.setPage(i);
    doc.setDrawColor(226, 232, 240);
    doc.line(marginX, pageHeight - 34, pageWidth - marginX, pageHeight - 34);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(117, 129, 149);
    doc.text(
      `${companyName} — Confidential Customer Profile (${c.customer_code})`,
      marginX,
      pageHeight - 20,
    );
    doc.text(`Page ${i} of ${totalPages}`, pageWidth - marginX, pageHeight - 20, {
      align: 'right',
    });
  }

  return doc;
}
