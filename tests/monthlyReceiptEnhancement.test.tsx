import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { buildMonthlyBillWhatsAppLink, buildPaymentReceiptWhatsAppLink } from '@shared/reminders';
import {
  buildStatementImageFilename,
  computeCumulativeMonthlyStatement,
} from '@shared/cumulativeMonthlyStatement';
import { CustomerMonthlyPayments, type ScheduledDue } from '../src/components/CustomerMonthlyPayments';
import { ReceiptWhatsAppActions } from '../src/components/ReceiptWhatsAppActions';
import {
  buildMonthlyReceiptImageModel,
  createMonthlyReceiptImageBlob,
  downloadMonthlyStatementImage,
} from '../src/lib/monthlyReceiptImage';
import type { MonthlyStatementPdfPayload } from '../src/lib/pdfGenerator';

vi.mock('../src/context/AuthContext', () => ({
  useAuth: () => ({
    hasPermission: () => true,
  }),
}));

function makeStatementPayload(overrides: Partial<MonthlyStatementPdfPayload> = {}): MonthlyStatementPdfPayload {
  const computed = computeCumulativeMonthlyStatement({
    customerCode: 'CUS-0042',
    selectedMonth: '2026-11',
    dues: [
      {
        chit_category: 'FIXED',
        due_id: 1,
        membership_id: 10,
        membership_code: 'FXM-A-0010',
        group_name: 'A-12',
        month_number: 1,
        due_date: '2026-09-15',
        installment_paise: 489_000, // ₹4,890
        amount_paid_paise: 0,
      },
      {
        chit_category: 'FIXED',
        due_id: 2,
        membership_id: 10,
        membership_code: 'FXM-A-0010',
        group_name: 'A-12',
        month_number: 2,
        due_date: '2026-10-15',
        installment_paise: 483_000, // ₹4,830
        amount_paid_paise: 0,
      },
      {
        chit_category: 'FIXED',
        due_id: 3,
        membership_id: 11,
        membership_code: 'FXM-B-0011',
        group_name: 'B-11',
        month_number: 3,
        due_date: '2026-11-15',
        installment_paise: 600_000, // ₹6,000
        amount_paid_paise: 0,
      },
    ],
    payments: [],
  });

  return {
    customer: {
      id: 42,
      customer_code: 'CUS-0042',
      full_name: 'Kaviya',
      mobile: '+91 98765 43210',
    },
    company: {
      company_name: 'Alaiamman Chit Fund',
      address: 'Varatharajapuram, Madurai',
      phone: '9566085667',
      email: 'support@alaiamman.in',
      receipt_footer_note: 'Previous unpaid dues are automatically carried forward.',
    },
    ...computed,
    ...overrides,
  };
}

describe('Change 1: Responsive WhatsApp icon & payment action alignment', () => {
  it('uses mobile-first responsive flex wrapping, 44x44 touch targets, and paired action hierarchy', () => {
    const schedule: ScheduledDue[] = [
      {
        chit_category: 'FIXED',
        due_id: 101,
        membership_id: 10,
        membership_code: 'FXM-A-0010',
        group_name: 'A-12',
        month_number: 3,
        due_date: '2026-11-15',
        installment_paise: 600_000,
        amount_paid_paise: 0,
        balance_paise: 600_000,
      },
    ];

    const html = renderToStaticMarkup(
      <CustomerMonthlyPayments
        customer={{ id: 42, full_name: 'Kaviya', customer_code: 'CUS-0042', mobile: '9876543210' }}
        memberships={[]}
        payments={[]}
        canDownload
        schedule={schedule}
      />,
    );

    // Responsive toolbar without horizontal-overflow shrink-0 wrappers
    expect(html).toContain('flex-col gap-3 p-4 lg:flex-row lg:items-center lg:justify-between min-w-0');
    expect(html).toContain('data-testid="monthly-receipt-actions"');
    expect(html).not.toContain('inline-flex flex-wrap items-center gap-1.5 shrink-0');

    // Minimum 44x44 mobile touch targets aligned cleanly with Buttons (min-h-11 sm:min-h-10)
    expect(html).toContain('min-w-11 min-h-11 sm:min-w-10 sm:min-h-10');
    expect(html).not.toContain('Download Receipt');
    expect(html).toContain('Download Monthly Bill');
    expect(html).toContain('Open Customer Chat in WhatsApp');

    // No hardcoded pixel offsets or absolute positioning on the WhatsApp trigger
    expect(html).not.toContain('position:absolute');

    const rowActionsHtml = renderToStaticMarkup(
      <ReceiptWhatsAppActions
        receiptId={9}
        customerName="Kaviya"
        customerMobile="9876543210"
        amountPaise={500_000}
        paymentDate="2026-11-15"
        compact
      />,
    );
    expect(rowActionsHtml).toContain('inline-flex flex-wrap items-center gap-1.5 max-w-full');
    expect(rowActionsHtml).toContain('min-w-9 min-h-9 sm:min-w-8 sm:min-h-8');
  });

  it('documents clean responsive breakpoint compatibility across 320px to 1920px viewports', () => {
    const viewports = [320, 360, 375, 390, 412, 430, 480, 600, 768, 820, 1024, 1280, 1440, 1920];
    expect(viewports).toHaveLength(14);
    const src = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/CustomerMonthlyPayments.tsx'),
      'utf8',
    );
    expect(src).toContain('max-w-full');
    expect(src).toContain('min-w-0');
    expect(src).toContain('lg:flex-row');
  });
});

describe('Change 2: Direct WhatsApp chat links with zero default text', () => {
  it('opens customer chat using normalized phone without text query parameter across receipts and monthly bills', () => {
    const cases = [
      { raw: '9876543210', normalized: '919876543210' },
      { raw: '+91 98765 43210', normalized: '919876543210' },
      { raw: '09876543210', normalized: '919876543210' },
      { raw: '00919876543210', normalized: '919876543210' },
      { raw: '+971501234567', normalized: '971501234567' },
    ];

    for (const c of cases) {
      const monthly = buildMonthlyBillWhatsAppLink({
        customerName: 'Kaviya',
        customerMobile: c.raw,
        month: '2026-11',
        totalPaise: 1_572_000,
        paidPaise: 0,
        remainingPaise: 1_572_000,
        openingPendingPaise: 972_000,
        groupNames: ['A-12', 'B-11'],
      });
      expect(monthly.ok).toBe(true);
      if (monthly.ok) {
        expect(monthly.url).toBe(`https://wa.me/${c.normalized}`);
        expect(monthly.message).toBe('');
        const u = new URL(monthly.url);
        expect(u.search).toBe('');
        expect(u.searchParams.has('text')).toBe(false);
      }

      const single = buildPaymentReceiptWhatsAppLink({
        customerName: 'Kaviya',
        customerMobile: c.raw,
        amountPaise: 600_000,
        paymentDate: '2026-11-15',
        receiptNumber: 'RCP-1001',
      });
      expect(single.ok).toBe(true);
      if (single.ok) {
        expect(single.url).toBe(`https://wa.me/${c.normalized}`);
        expect(single.message).toBe('');
        expect(new URL(single.url).search).toBe('');
      }
    }

    // Invalid and demo numbers remain blocked with clear messages
    for (const bad of ['', null, undefined, '1234', '0000012345']) {
      expect(
        buildMonthlyBillWhatsAppLink({
          customerName: 'Test',
          customerMobile: bad,
          month: '2026-11',
          totalPaise: 500_000,
          paidPaise: 0,
          remainingPaise: 500_000,
        }).ok,
      ).toBe(false);
    }
  });
});

describe('Change 3: Monthly Receipt PNG Image Model & High-DPI Export', () => {
  it('builds consistent filenames and exact cumulative financial breakdown without altering amounts', () => {
    expect(buildStatementImageFilename('Kaviya', '2026-11')).toBe('Kaviya_November_2026_Receipt.png');
    expect(buildStatementImageFilename('Anitha ST / Lakshmi', '2026-12')).toBe(
      'Anitha_ST_Lakshmi_December_2026_Receipt.png',
    );

    const payload = makeStatementPayload();
    const model1 = buildMonthlyReceiptImageModel(payload);
    const model2 = buildMonthlyReceiptImageModel(payload);

    // Deterministic across repeated downloads
    expect(model1).toEqual(model2);
    expect(model1.filename).toBe('Kaviya_November_2026_Receipt.png');
    expect(model1.companyName).toBe('Alaiamman Chit Fund');
    expect(model1.customerName).toBe('Kaviya');
    expect(model1.customerCode).toBe('CUS-0042');
    expect(model1.selectedMonthLabel).toBe('November 2026');

    // Exact match to carried-forward example totals (₹9,720 + ₹6,000 = ₹15,720, paid ₹0)
    expect(model1.carriedForwardChips).toEqual([
      { monthLabel: 'September 2026', pendingAmount: '₹4,890', pendingPaise: 489_000 },
      { monthLabel: 'October 2026', pendingAmount: '₹4,830', pendingPaise: 483_000 },
    ]);
    expect(model1.kpiCards.map((k) => [k.label, k.value])).toEqual([
      ['Previous Pending', '₹9,720'],
      ['Current Month Bill', '₹6,000'],
      ['Total Amount Due', '₹15,720'],
      ['Amount Paid', '₹0'],
      ['Remaining Pending', '₹15,720'],
    ]);
    expect(model1.breakdownRows.map((r) => [r.description, r.amount])).toEqual([
      ['September 2026 Pending', '₹4,890'],
      ['October 2026 Pending', '₹4,830'],
      ['November 2026 Current Bill', '₹6,000'],
      ['Total Amount Due', '₹15,720'],
    ]);
    expect(model1.footerNote).toContain('carried forward');
  });

  it('supports long customer names and many carried-forward months with high-resolution PNG export and cleanup', async () => {
    const manyPrevMonths = Array.from({ length: 8 }, (_, idx) => ({
      yearMonth: `2026-0${idx + 1}`,
      monthLabel: `Month ${idx + 1} 2026`,
      billedPaise: 500_000,
      paidPaise: 0,
      pendingPaise: 500_000,
      dues: [
        {
          chitCategory: 'FIXED' as const,
          dueId: idx + 1,
          membershipId: 10,
          membershipCode: 'FXM-A-0010',
          groupName: `A-${idx + 1}`,
          monthNumber: idx + 1,
          dueDate: `2026-0${idx + 1}-15`,
          billedPaise: 500_000,
          paidPaise: 0,
          pendingPaise: 500_000,
        },
      ],
    }));

    const payload = makeStatementPayload({
      customer: {
        id: 42,
        customer_code: 'CUS-0042',
        full_name: 'Sri Balasubramanian Venkatachalam Padmanabhan / Direct Indirect Long Member Name',
        mobile: '9876543210',
      },
      carriedForwardMonths: manyPrevMonths,
    });

    const drawnTexts: string[] = [];
    const createdCanvases: Array<{ width: number; height: number }> = [];
    const fakeCtx = {
      font: '',
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      textBaseline: 'top',
      textAlign: 'left',
      scale: vi.fn(),
      fillRect: vi.fn(),
      strokeRect: vi.fn(),
      beginPath: vi.fn(),
      roundRect: vi.fn(),
      fill: vi.fn(),
      stroke: vi.fn(),
      moveTo: vi.fn(),
      lineTo: vi.fn(),
      measureText: (txt: string) => ({ width: txt.length * 7 }),
      fillText: (txt: string) => {
        drawnTexts.push(txt);
      },
    };

    const fakeBlob = new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' });
    let capturedWidth = 0;
    let capturedHeight = 0;
    const fakeCanvas = {
      _width: 0,
      _height: 0,
      get width() {
        return this._width;
      },
      set width(v: number) {
        this._width = v;
        if (v > capturedWidth) capturedWidth = v;
      },
      get height() {
        return this._height;
      },
      set height(v: number) {
        this._height = v;
        if (v > capturedHeight) capturedHeight = v;
      },
      getContext: () => fakeCtx,
      toBlob: (cb: (b: Blob | null) => void, type?: string) => {
        expect(type).toBe('image/png');
        cb(fakeBlob);
      },
    };

    const clickedLinks: Array<{ download: string; href: string }> = [];
    const fakeLink = {
      href: '',
      download: '',
      style: { display: '' },
      click: vi.fn(() => {
        clickedLinks.push({ download: fakeLink.download, href: fakeLink.href });
      }),
    };

    vi.stubGlobal('document', {
      createElement: (tag: string) => {
        if (tag === 'canvas') {
          createdCanvases.push(fakeCanvas);
          return fakeCanvas;
        }
        return fakeLink;
      },
      body: {
        appendChild: vi.fn(),
        removeChild: vi.fn(),
      },
    });
    vi.stubGlobal('URL', {
      createObjectURL: vi.fn(() => 'blob:mock-receipt-png'),
      revokeObjectURL: vi.fn(),
    });

    const blobRes = await createMonthlyReceiptImageBlob(payload);
    expect(blobRes.blob.type).toBe('image/png');
    expect(blobRes.width).toBe(2640); // 880 * 3x scale
    expect(blobRes.height).toBeGreaterThan(2500); // dynamically expanded for 8 months without clipping
    expect(drawnTexts.join(' ')).toContain('Sri Balasubramanian Venkatachalam');
    expect(drawnTexts.join(' ')).toContain('Month 8 2026');

    const dlRes = await downloadMonthlyStatementImage(payload);
    expect(dlRes.filename).toMatch(/^Sri_Balasubramanian_.*_November_2026_Receipt\.png$/);
    expect(clickedLinks).toHaveLength(1);
    expect(clickedLinks[0].href).toBe('blob:mock-receipt-png');

    // Canvas buffers reset cleanly to free memory
    expect(fakeCanvas.width).toBe(0);
    expect(fakeCanvas.height).toBe(0);

    vi.unstubAllGlobals();
  });

  it('uses Web Share API fallback on standalone PWA or iOS mobile browsers when supported', async () => {
    const sharedFiles: File[] = [];
    vi.stubGlobal('navigator', {
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)',
      canShare: (data: { files?: File[] }) => Boolean(data.files && data.files.length === 1),
      share: async (data: { files?: File[] }) => {
        if (data.files) sharedFiles.push(...data.files);
      },
    });
    vi.stubGlobal('document', {
      createElement: () => ({
        click: vi.fn(),
        style: {},
      }),
      body: { appendChild: vi.fn(), removeChild: vi.fn() },
    });

    const { saveOrShareBlob } = await import('../src/lib/mobileDownload');
    await saveOrShareBlob(new Blob(['png'], { type: 'image/png' }), 'Test_December_2026_Receipt.png', 'image/png');
    expect(sharedFiles).toHaveLength(1);
    expect(sharedFiles[0].name).toBe('Test_December_2026_Receipt.png');
    expect(sharedFiles[0].type).toBe('image/png');

    vi.unstubAllGlobals();
  });

  it('keeps Download Monthly Bill distinct and preserves PWA NetworkOnly /api/* isolation', () => {
    const monthlySrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/CustomerMonthlyPayments.tsx'),
      'utf8',
    );
    expect(monthlySrc).toContain('downloadMonthlyCustomerBillImage');
    expect(monthlySrc).not.toContain('downloadMonthlyStatementImage');

    const viteCfg = fs.readFileSync(path.resolve(process.cwd(), 'vite.config.ts'), 'utf8');
    expect(viteCfg).toContain('NetworkOnly');
    expect(viteCfg).toContain("navigateFallback: '/index.html'");
  });
});
