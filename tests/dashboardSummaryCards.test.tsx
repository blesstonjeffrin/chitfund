import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Clock, CreditCard, IndianRupee, Layers, Users, Wallet } from 'lucide-react';
import { describe, expect, it, vi } from 'vitest';
import { DashboardSummaryCardGrid, type DashboardSummaryCardItem } from '../src/pages/DashboardPage';

vi.mock('../src/context/AuthContext', () => ({
  useAuth: () => ({
    hasPermission: () => true,
  }),
}));

describe('Dashboard Active Chit Groups non-navigational informational card', () => {
  it('renders Active Chit Groups as a static card (no button, pointer cursor, or hover effect) while keeping counts and other links intact', () => {
    const cards: DashboardSummaryCardItem[] = [
      {
        label: 'Total Customers',
        value: '45',
        icon: Users,
        accent: 'text-[#244A73] bg-[#244A73]/10',
        route: 'customers',
      },
      {
        label: 'Active Chit Groups',
        value: '6',
        sub: '4 Fixed Chit · 2 Bid Chit',
        icon: Layers,
        accent: 'text-[#3676B8] bg-[#3676B8]/10',
      },
      {
        label: 'Total collected',
        value: '₹1,20,000',
        icon: IndianRupee,
        accent: 'text-[#16865C] bg-[#16865C]/10',
        route: 'fixed-chit',
      },
      {
        label: 'Unpaid balance',
        value: '₹30,000',
        icon: Clock,
        accent: 'text-[#D99A28] bg-[#D99A28]/12',
        route: 'fixed-chit',
      },
      {
        label: 'Total Payouts',
        value: '₹96,000',
        icon: Wallet,
        accent: 'text-[#14243A] bg-[#14243A]/10',
        route: 'bid-chit',
      },
      {
        label: 'Pending Payments',
        value: '12',
        icon: CreditCard,
        accent: 'text-[#D94B4B] bg-[#D94B4B]/10',
        route: 'fixed-chit',
      },
    ];

    const onNavigate = vi.fn();
    const html = renderToStaticMarkup(
      <DashboardSummaryCardGrid cards={cards} onNavigate={onNavigate} />,
    );

    // 5 navigable KPI cards remain <button>, Active Chit Groups is a non-clickable <div>
    expect(html.match(/<button/g)).toHaveLength(5);
    expect(html).toContain('Active Chit Groups');
    expect(html).toContain('>6<');
    expect(html).toContain('4 Fixed Chit · 2 Bid Chit');

    const buttonLabels = html.match(/<button[\s\S]*?<\/button>/g) || [];
    expect(buttonLabels.some((btn) => btn.includes('Active Chit Groups'))).toBe(false);
    expect(buttonLabels.some((btn) => btn.includes('Total Customers'))).toBe(true);
    expect(buttonLabels.some((btn) => btn.includes('Total Payouts'))).toBe(true);

    // Verify source card definition for Active Chit Groups has no route property
    const dashboardSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src/pages/DashboardPage.tsx'),
      'utf8',
    );
    const activeCardMatch = dashboardSrc.match(/label:\s*tr\("Active Chit Groups"\)[\s\S]*?\},/);
    expect(activeCardMatch).not.toBeNull();
    expect(activeCardMatch![0]).not.toContain('route:');
  });
});
