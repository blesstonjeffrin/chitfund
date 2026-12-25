import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { businessNow } from '@shared/businessDate';
import { buildInstallmentWhatsAppLink, reminder } from '@shared/reminders';
import { CustomerMonthlyPayments, type ScheduledDue } from '../src/components/CustomerMonthlyPayments';
import { AppShell } from '../src/components/layout/AppShell';
import { AuthPage } from '../src/pages/AuthPage';

vi.mock('../src/context/AuthContext', () => ({
  useAuth: () => ({
    user: {
      fullName: 'Alaiamman Admin',
      roleDisplayName: 'Super Admin',
    },
    needsInitialSetup: false,
    login: vi.fn(),
    refreshSession: vi.fn(),
    enterDevPreview: vi.fn(),
    hasPermission: () => true,
    isDevPreview: false,
    logout: vi.fn(),
  }),
}));

describe('Change 1 & 3: Consistent Alaiamman Branding across Pages, PWA & Documents', () => {
  const root = process.cwd();

  afterEach(() => {
    vi.useRealTimers();
  });

  it('replaces ChitFlow Pro / ChitPro / Alai Amman with Alaiamman & Alaiamman Chit Fund in AuthPage, Dashboard shell, HTML, and Manifest', () => {
    const authHtml = renderToStaticMarkup(<AuthPage />);
    expect(authHtml).toContain('Alaiamman');
    expect(authHtml).toContain('Alaiamman Chit Fund');
    expect(authHtml).not.toMatch(/ChitFlow Pro|ChitFund Pro|ChitPro|Alai Amman/i);

    const shellHtml = renderToStaticMarkup(
      <AppShell activeRoute="dashboard" onNavigate={vi.fn()}>
        <div>Dashboard View</div>
      </AppShell>,
    );
    expect(shellHtml).toContain('Alaiamman');
    expect(shellHtml).not.toMatch(/ChitFlow Pro|ChitFund Pro|ChitPro|Alai Amman/i);

    const indexHtml = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    expect(indexHtml).toContain('<title>Alaiamman Chit Fund</title>');
    expect(indexHtml).toContain('<meta name="apple-mobile-web-app-title" content="Alaiamman" />');
    expect(indexHtml).not.toMatch(/ChitFlow Pro|ChitFund Pro|Alai Amman/);

    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'public/manifest.webmanifest'), 'utf8')) as {
      name: string;
      short_name: string;
      description: string;
    };
    expect(manifest.name).toBe('Alaiamman Chit Fund');
    expect(manifest.short_name).toBe('Alaiamman');
    expect(manifest.description).toContain('Alaiamman Chit Fund');
  });

  it('eliminates outdated visible ChitFlow/ChitPro/Alai Amman fallbacks from UI, PDF, and image modules', () => {
    const checkedFiles = [
      'src/pages/AuthPage.tsx',
      'src/components/layout/AppShell.tsx',
      'src/components/PwaUpdatePrompt.tsx',
      'src/components/CustomerMonthlyPayments.tsx',
      'src/lib/monthlyReceiptImage.ts',
      'src/lib/pdfGenerator.ts',
      'src/lib/localPdf.ts',
      'src/pages/BidChitPage.tsx',
      'src/pages/ReportsPage.tsx',
      'shared/reminders.ts',
    ];

    for (const rel of checkedFiles) {
      const content = fs.readFileSync(path.join(root, rel), 'utf8');
      expect(content, `${rel} contained ChitFlow Pro/ChitPro/Alai Amman`).not.toMatch(
        /ChitFlow Pro|ChitFlow Financial|ChitPro Financial|ChitPro Administration|ChitFund Pro|Alai Amman/,
      );
    }
  });
});

describe('Change 2 & 3: Professional Alaiamman Chit Fund Payment Reminder Greeting', () => {
  it('formats English and Tamil reminders with leading greeting, signature, exact due details, and no duplicate greeting', () => {
    const out = reminder(
      {
        customer_name: 'D. Revathi/Sara',
        customer_mobile: '9876543210',
        group_name: 'B1',
        month_number: 5,
        balance_paise: 950_000, // ₹9,500
        due_date: '2026-12-15',
      },
      false,
    );

    expect(out.text.startsWith('Greetings from Alaiamman Chit Fund!')).toBe(true);
    expect(out.text).toContain('Hello D. Revathi/Sara,');
    expect(out.text).toContain('Your remaining payment for B1, Month 5, is ₹9,500.');
    expect(out.text).toContain('Due date: 15-12-2026.');
    expect(out.text).toContain('If you have already made the payment, please ignore this reminder.');
    expect(out.text).toContain('Thank you!');
    expect(out.text.trimEnd().endsWith('Alaiamman Chit Fund')).toBe(true);
    expect(out.text.match(/Greetings from Alaiamman Chit Fund!/g)).toHaveLength(1);
    expect(out.text).not.toContain('Alai Amman');

    const taOut = reminder(
      {
        customer_name: 'D. Revathi/Sara',
        customer_mobile: '9876543210',
        group_name: 'B1',
        month_number: 5,
        balance_paise: 950_000,
        due_date: '2026-12-15',
      },
      true,
    );
    expect(taOut.text.startsWith('அலையம்மன் சிட் பண்ட் நல்வாழ்த்துக்கள்!')).toBe(true);
    expect(taOut.text).toContain('₹9,500');
    expect(taOut.text).toContain('15-12-2026');

    // Already paid customers receive no reminder link
    const paidOut = reminder(
      {
        customer_name: 'Settled Customer',
        customer_mobile: '9876543210',
        group_name: 'B1',
        month_number: 5,
        balance_paise: 0,
        due_date: '2026-12-15',
      },
      false,
    );
    expect(paidOut.url).toBe('');
  });

  it('uses consistent Alaiamman Chit Fund greeting across installment statuses (PENDING, OVERDUE, PAID)', () => {
    for (const status of ['PENDING', 'PARTIALLY_PAID', 'OVERDUE', 'PAID'] as const) {
      const link = buildInstallmentWhatsAppLink({
        customerName: 'D. Revathi/Sara',
        customerMobile: '9876543210',
        groupName: 'B1',
        monthNumber: 5,
        amountPaise: 950_000,
        dueDate: '2026-12-15',
        status,
        receiptNumber: 'RCP-005',
      });
      expect(link.message.startsWith('Greetings from Alaiamman Chit Fund!')).toBe(true);
      expect(link.message.trimEnd().endsWith('Alaiamman Chit Fund')).toBe(true);
      expect(link.message).not.toContain('ChitPro');
      expect(link.message).not.toContain('Alai Amman');
      expect(link.message.match(/Greetings from Alaiamman Chit Fund!/g)).toHaveLength(1);
    }
  });
});

describe('Change 4: Automatic Current Calendar Month Selection in Customer Payments', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('selects the current IST month automatically regardless of customer payment history, dues, or UTC midnight boundary', () => {
    vi.useFakeTimers();
    // 2026-12-25 10:50 IST -> 2026-12
    vi.setSystemTime(new Date('2026-12-25T05:20:00Z'));
    expect(businessNow().date.slice(0, 7)).toBe('2026-12');

    // Case A: Customer with only November/October history and no December installments
    const pastOnlySchedule: ScheduledDue[] = [
      {
        chit_category: 'FIXED',
        due_id: 1,
        membership_id: 1,
        membership_code: 'F1',
        group_name: 'A1',
        month_number: 1,
        due_date: '2026-11-15',
        installment_paise: 500_000,
        amount_paid_paise: 0,
        balance_paise: 500_000,
      },
    ];
    const htmlA = renderToStaticMarkup(
      <CustomerMonthlyPayments
        customer={{ id: 1, full_name: 'Past History Customer', customer_code: 'CUS-001', mobile: '9876543210' }}
        memberships={[]}
        payments={[]}
        canDownload
        schedule={pastOnlySchedule}
      />,
    );
    expect(htmlA).toContain('<option value="2026-12" selected="">December 2026</option>');
    expect(htmlA).not.toContain('<option value="2026-11" selected="">');

    // Case B: Customer without any installments or payments
    const htmlB = renderToStaticMarkup(
      <CustomerMonthlyPayments
        customer={{ id: 2, full_name: 'Fresh Customer', customer_code: 'CUS-002', mobile: '9876500000' }}
        memberships={[]}
        payments={[]}
        canDownload
        schedule={[]}
      />,
    );
    expect(htmlB).toContain('<option value="2026-12" selected="">December 2026</option>');

    // Case C: IST New Year boundary (2026-12-31 18:45 UTC === 2027-01-01 00:15 IST -> January 2027!)
    vi.setSystemTime(new Date('2026-12-31T18:45:00Z'));
    expect(businessNow().date.slice(0, 7)).toBe('2027-01');
    const htmlC = renderToStaticMarkup(
      <CustomerMonthlyPayments
        customer={{ id: 3, full_name: 'IST Boundary Customer', customer_code: 'CUS-003', mobile: '9876511111' }}
        memberships={[]}
        payments={[]}
        canDownload
        schedule={pastOnlySchedule}
      />,
    );
    expect(htmlC).toContain('<option value="2027-01" selected="">January 2027</option>');

    // Verify month reset hook on customer change exists without overwriting manual selections for same customer
    const src = fs.readFileSync(
      path.resolve(process.cwd(), 'src/components/CustomerMonthlyPayments.tsx'),
      'utf8',
    );
    expect(src).toContain('[details.customer.id, details.customer.customer_code, current]');
  });
});
