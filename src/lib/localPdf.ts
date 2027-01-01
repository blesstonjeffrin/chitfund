import { jsPDF } from 'jspdf';
import { formatDateDDMMYYYY } from '@shared/businessDate';
import { formatINR } from '@shared/money';
import { t } from './language';
import type { CustomerExportPayload, ReceiptPdfPayload } from './pdfGenerator';

// Browser text shaping keeps Tamil vowel signs and conjuncts together in PDFs.
export function localTablePdf(filename: string, title: string, details: string[], columns: string[],
  rows: string[][], landscape = false, save = true,
  sections: { title: string; details: string[]; columns: string[]; rows: string[][] }[] = []) {
  const doc = new jsPDF({ orientation: landscape ? 'landscape' : 'portrait', unit: 'pt', format: 'a4' });
  const { pageSize } = doc.internal;
  const width = pageSize.getWidth(), height = pageSize.getHeight();
  const canvas = document.createElement('canvas');
  canvas.width = Math.ceil(width * 2);
  canvas.height = Math.ceil(height * 2);
  const ctx = canvas.getContext('2d')!;
  ctx.scale(2, 2);
  const font = (bold: boolean, size: number) => {
    ctx.font = (bold ? 'bold ' : '') + size + 'px "Nirmala UI", "Noto Sans Tamil", sans-serif';
  };
  let y = 0;
  function begin() {
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = '#14243a';
    ctx.fillRect(0, 0, width, 52);
    ctx.fillStyle = '#fff';
    font(true, 14);
    ctx.fillText(title, 26, 32, width - 52);
    y = 68;
  }
  function finish() {
    ctx.fillStyle = '#475569';
    font(false, 9);
    ctx.fillText(String(doc.getNumberOfPages()), width - 40, height - 16);
    doc.addImage(canvas.toDataURL('image/jpeg', 0.95), 'JPEG', 0, 0, width, height);
  }
  const segmenter = new Intl.Segmenter('ta', { granularity: 'grapheme' });
  function draw(cells: string[], header = false, shade = false) {
    if (!cells.length) return;
    const w = (width - 52) / cells.length;
    font(header, 10);
    const lines = cells.map(cell => {
      const parts = [''];
      for (const { segment } of segmenter.segment(String(cell))) {
        const i = parts.length - 1;
        if (segment === '\n' || ctx.measureText(parts[i] + segment).width > w - 10) parts.push(segment.trimStart());
        else parts[i] += segment;
      }
      return parts;
    });
    const h = 12 + 16 * Math.max(...lines.map(l => l.length));
    if (y + h > height - 32) {
      finish(); doc.addPage(); begin();
      if (!header && cells.length > 1) draw(columns, true);
      font(header, 10);
    }
    ctx.fillStyle = header ? '#244a73' : shade ? '#edf3f8' : '#fff';
    ctx.fillRect(26, y, width - 52, h);
    ctx.fillStyle = header ? '#fff' : '#182230';
    lines.forEach((cell, i) => cell.forEach((line, j) => ctx.fillText(line, 31 + i * w, y + 17 + j * 16)));
    y += h;
  }
  begin();
  details.filter(Boolean).forEach(line => draw([line]));
  draw(columns, true);
  rows.forEach((row, i) => draw(row, false, i % 2 === 0));
  finish();
  for (const section of sections) {
    doc.addPage();
    title = section.title;
    columns = section.columns;
    begin();
    section.details.forEach(line => draw([line]));
    draw(columns, true);
    section.rows.forEach((row, i) => draw(row, false, i % 2 === 0));
    finish();
  }
  if (save) doc.save(filename + '.pdf');
  return doc;
}

export function localReceipt(d: ReceiptPdfPayload, save = true) {
  const bill = d.status === 'UNPAID';
  const due = d.history.reduce((sum, r) => sum + (r.payment_status === 'UNPAID' ? r.amount_paise ?? 0 : 0), 0);
  const status = bill ? 'Monthly bill' : d.status === 'REVERSED' ? 'Reversed receipt' : 'Payment Receipt';
  const groupLabel =
    d.isShared && !/\(Shared Membership\)/i.test(d.groupName)
      ? `${d.groupName} (Shared Membership)`
      : d.groupName;
  const shareNote =
    d.isShared && d.sharePct != null && d.holderSharePaise != null
      ? `${t('Your Share')} (${d.sharePct}%): ${formatINR(d.holderSharePaise)}${
          d.sharedTotalPaise != null ? ` / ${formatINR(d.sharedTotalPaise)}` : ''
        }`
      : '';
  return localTablePdf(d.receiptNumber, t(status) + ' · ' + d.receiptNumber, [
    d.companyName, d.companyAddress, [d.companyPhone, d.companyEmail, formatDateDDMMYYYY(d.issuedDate)].filter(Boolean).join(' · '),
    [d.customerName, d.customerCode, d.customerMobile].join(' · '),
    [groupLabel, t(d.chitCategory === 'FIXED' ? 'Fixed Chit' : 'Bid Chit'), t('Month') + ' ' + d.monthNumber].join(' · '),
    [t('Amount'), formatINR(d.amountPaise), shareNote, t(d.paymentMethod.replaceAll('_', ' ')), d.transactionRef].filter(Boolean).join(' · '),
    bill ? t('Unpaid') + ' | ' + t('Total to pay') + ' ' + formatINR(due) : '',
    t('Remaining months') + ' ' + d.remainingMonths,
    d.footerNote, t('Payment history') + ' · 1 – ' + d.monthNumber,
  ], ['Month','Status','Receipt #','Date','Method','Amount'].map(t), d.history.map(r => [
    String(r.month_number), t(r.payment_status === 'UNPAID' ? 'Unpaid' : r.payment_status === 'REVERSED' ? 'Reversed' : r.payment_status === 'NOT_BILLED' ? 'Not billed' : 'Paid'), r.receipt_number || '-', r.payment_date ? formatDateDDMMYYYY(r.payment_date) : '—',
    t(r.payment_method?.replaceAll('_',' ') || '—'), r.payment_status === 'REVERSED' ? t('Reversed') :
      r.amount_paise == null ? '—' : formatINR(r.amount_paise),
  ]), false, save);
}

export function localCustomerPdf(data: CustomerExportPayload) {
  const c = data.customer;
  const rows: string[][] = [
    ...(data.payments || []).map((p) => [
      formatDateDDMMYYYY(p.payment_date),
      p.payment_code,
      `${p.group_name || p.chit_category} (${p.chit_category})`,
      `M${p.month_number}`,
      formatINR(p.amount_due_paise ?? p.amount_paise),
      formatINR(p.amount_paise),
      p.payment_method,
      p.receipt_number || '-',
      p.payment_status,
    ]),
  ];
  localTablePdf(
    `${c.customer_code}_customer_details`,
    `${data.company?.company_name || 'Alaiamman Chit Fund'} · ${c.full_name} (${c.customer_code})`,
    [
      `${t('Mobile')}: ${c.mobile} | ${t('Status')}: ${c.status} | ${t('Registered')}: ${formatDateDDMMYYYY(c.registration_date)}`,
      `${t('Address')}: ${[c.address, c.city, c.district, c.state, c.pin_code].filter(Boolean).join(', ')}`,
      `${t('Aadhaar')}: ${data.kyc.aadhaar.status} (${data.kyc.aadhaar.maskedNumber || 'Not Provided'}) | ${t('PAN')}: ${data.kyc.pan.status} (${data.kyc.pan.maskedNumber || 'Not Provided'})`,
      `${t('Total Paid')}: ${formatINR(data.financialSummary.totalPaidPaise)} | ${t('Pending')}: ${formatINR(data.financialSummary.totalPendingPaise)} | ${t('Paid Installments')}: ${data.financialSummary.paidInstallmentsCount} | ${t('Pending Installments')}: ${data.financialSummary.pendingInstallmentsCount}`,
    ],
    ['Date', 'Payment ID', 'Chit Group', 'Month', 'Due', 'Paid', 'Method', 'Receipt #', 'Status'].map(t),
    rows.length ? rows : [['-', '-', t('No payments recorded'), '-', '-', '-', '-', '-', '-']],
    true,
  );
}
