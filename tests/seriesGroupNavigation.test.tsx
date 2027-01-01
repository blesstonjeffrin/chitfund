import fs from 'node:fs';
import path from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { BID_SCHEMES_DATA } from '../shared/bidChitData';
import type { FixedSeriesCode } from '../shared/types';
import {
  buildAppPath,
  normalizeFixedSeriesParam,
  parseAppPath,
  parseBidSchemeParam,
} from '../src/lib/routing';
import {
  FixedChitPage,
  FixedSeriesCards,
  FixedSeriesGroupList,
  type FixedGroupSummaryRow,
  type FixedSeriesSummaryRow,
} from '../src/pages/FixedChitPage';
import { BidChitPage, BidSchemeGroups } from '../src/pages/BidChitPage';

vi.mock('../src/context/AuthContext', () => ({
  useAuth: () => ({
    hasPermission: () => true,
  }),
}));

const FIXED_SPECS: Array<{ code: FixedSeriesCode; label: string; chitValuePaise: number; multiplier: number }> = [
  { code: 'A', label: 'Series A (₹1 Lakh)', chitValuePaise: 10_000_000, multiplier: 1 },
  { code: 'B', label: 'Series B (₹2 Lakh)', chitValuePaise: 20_000_000, multiplier: 2 },
  { code: 'C', label: 'Series C (₹5 Lakh)', chitValuePaise: 50_000_000, multiplier: 5 },
  { code: 'D', label: 'Series D (₹10 Lakh)', chitValuePaise: 100_000_000, multiplier: 10 },
];

const fixedSeriesRows: FixedSeriesSummaryRow[] = FIXED_SPECS.map((s) => ({
  series_code: s.code,
  name: s.label,
  chit_value_paise: s.chitValuePaise,
  payout_paise: Math.round(s.chitValuePaise * 0.96),
  company_cut_paise: Math.round(s.chitValuePaise * 0.04),
  duration_months: 20,
  multiplier_from_a: s.multiplier,
}));

const sampleFixedGroups: FixedGroupSummaryRow[] = [
  {
    id: 101,
    group_code: 'FX-A-01',
    group_name: 'A1',
    series_code: 'A',
    series_name: 'Series A (₹1 Lakh)',
    chit_value_paise: 10_000_000,
    payout_paise: 9_600_000,
    start_date: '2026-01-15',
    enforce_unique_withdrawal_month: 0,
    status: 'ACTIVE',
    member_count: 14,
    taken_months_csv: null,
  },
  {
    id: 102,
    group_code: 'FX-A-02',
    group_name: 'A2',
    series_code: 'A',
    series_name: 'Series A (₹1 Lakh)',
    chit_value_paise: 10_000_000,
    payout_paise: 9_600_000,
    start_date: '2026-02-15',
    enforce_unique_withdrawal_month: 0,
    status: 'ACTIVE',
    member_count: 20,
    taken_months_csv: null,
  },
  {
    id: 103,
    group_code: 'FX-B-01',
    group_name: 'B1',
    series_code: 'B',
    series_name: 'Series B (₹2 Lakh)',
    chit_value_paise: 20_000_000,
    payout_paise: 19_200_000,
    start_date: '2026-03-15',
    enforce_unique_withdrawal_month: 0,
    status: 'ACTIVE',
    member_count: 8,
    taken_months_csv: null,
  },
  {
    id: 104,
    group_code: 'FX-C-01',
    group_name: 'C1',
    series_code: 'C',
    series_name: 'Series C (₹5 Lakh)',
    chit_value_paise: 50_000_000,
    payout_paise: 48_000_000,
    start_date: '2026-04-15',
    enforce_unique_withdrawal_month: 0,
    status: 'ACTIVE',
    member_count: 5,
    taken_months_csv: null,
  },
];

const bidSchemes = BID_SCHEMES_DATA.map((s) => ({
  id: s.id,
  chit_value_paise: s.chitValuePaise,
  duration_months: s.durationMonths,
  bid_method: s.bidMethod,
  base_installment_paise: s.baseInstallmentPaise,
}));

const sampleBidGroups = [
  { id: 201, scheme_id: 1, group_name: 'BID-1L-1', enrolled_members: 12, member_count: 20, status: 'ACTIVE', start_date: '2026-01-15' },
  { id: 202, scheme_id: 2, group_name: 'BID-3L-1', enrolled_members: 15, member_count: 20, status: 'ACTIVE', start_date: '2026-02-15' },
  { id: 203, scheme_id: 3, group_name: 'BID-4L-1', enrolled_members: 7, member_count: 20, status: 'ACTIVE', start_date: '2026-03-15' },
  { id: 204, scheme_id: 4, group_name: 'BID-4.8L-1', enrolled_members: 20, member_count: 20, status: 'CLOSED', start_date: '2026-04-15' },
];

describe('URL routing for dedicated Fixed Chit and Bid Chit series pages', () => {
  it('parses and builds overview and primary navigation URLs cleanly', () => {
    expect(parseAppPath('/')).toEqual({ route: 'dashboard', fixedSeriesParam: null, bidSchemeParam: null });
    expect(parseAppPath('/dashboard')).toEqual({ route: 'dashboard', fixedSeriesParam: null, bidSchemeParam: null });
    expect(parseAppPath('/customers')).toEqual({ route: 'customers', fixedSeriesParam: null, bidSchemeParam: null });
    expect(parseAppPath('/fixed-chit')).toEqual({ route: 'fixed-chit', fixedSeriesParam: null, bidSchemeParam: null });
    expect(parseAppPath('/bid-chit')).toEqual({ route: 'bid-chit', fixedSeriesParam: null, bidSchemeParam: null });
    expect(parseAppPath('/users')).toEqual({ route: 'users', fixedSeriesParam: null, bidSchemeParam: null });
    expect(parseAppPath('/settings')).toEqual({ route: 'settings', fixedSeriesParam: null, bidSchemeParam: null });

    expect(buildAppPath({ route: 'dashboard' })).toBe('/');
    expect(buildAppPath({ route: 'fixed-chit' })).toBe('/fixed-chit');
    expect(buildAppPath({ route: 'bid-chit' })).toBe('/bid-chit');
  });

  it('parses and normalizes all four Fixed Chit series URLs and handles invalid segments safely', () => {
    for (const code of ['A', 'B', 'C', 'D'] as const) {
      const parsed = parseAppPath(`/fixed-chit/series/${code}`);
      expect(parsed).toEqual({ route: 'fixed-chit', fixedSeriesParam: code, bidSchemeParam: null });
      expect(normalizeFixedSeriesParam(parsed.fixedSeriesParam)).toBe(code);
      expect(buildAppPath(parsed)).toBe(`/fixed-chit/series/${code}`);
    }

    const lower = parseAppPath('/fixed-chit/series/c/');
    expect(normalizeFixedSeriesParam(lower.fixedSeriesParam)).toBe('C');
    expect(buildAppPath(lower)).toBe('/fixed-chit/series/C');

    const invalid = parseAppPath('/fixed-chit/series/Z');
    expect(invalid).toEqual({ route: 'fixed-chit', fixedSeriesParam: 'Z', bidSchemeParam: null });
    expect(normalizeFixedSeriesParam(invalid.fixedSeriesParam)).toBeNull();
  });

  it('parses and validates Bid Chit dedicated scheme URLs and rejects malformed IDs', () => {
    for (const s of bidSchemes) {
      const parsed = parseAppPath(`/bid-chit/series/${s.id}`);
      expect(parsed).toEqual({ route: 'bid-chit', fixedSeriesParam: null, bidSchemeParam: String(s.id) });
      expect(parseBidSchemeParam(parsed.bidSchemeParam)).toBe(s.id);
      expect(buildAppPath(parsed)).toBe(`/bid-chit/series/${s.id}`);
    }

    expect(parseBidSchemeParam('abc')).toBeNull();
    expect(parseBidSchemeParam('0')).toBeNull();
    expect(parseBidSchemeParam('-2')).toBeNull();
    expect(parseAppPath('/unknown/path').route).toBe('dashboard');
  });
});

describe('Fixed Chit overview vs dedicated Series Group List views', () => {
  it('renders only the four series cards on the Fixed Chit overview page without any bottom group table', () => {
    const html = renderToStaticMarkup(
      <FixedSeriesCards
        seriesList={fixedSeriesRows}
        groups={sampleFixedGroups}
        onSelectSeries={() => {}}
      />,
    );

    expect(html.match(/<button/g)).toHaveLength(4);
    for (const s of fixedSeriesRows) {
      expect(html).toContain(`Series ${s.series_code}`);
    }
    expect(html).toContain('View Groups');
    expect(html).not.toContain('<table');
    expect(html).not.toContain('Group Name');
    expect(html).not.toContain('A1');
    expect(html).not.toContain('B1');
  });

  it.each(fixedSeriesRows)(
    'renders only matching groups for dedicated Fixed Chit Series $series_code with expected columns',
    (series) => {
      const html = renderToStaticMarkup(
        <FixedSeriesGroupList
          series={series}
          groups={sampleFixedGroups}
          canManage={true}
          onOpenMembers={() => {}}
          onCreateGroup={() => {}}
        />,
      );

      expect(html).toContain(`Series ${series.series_code}`);
      expect(html).toContain('Group Name');
      expect(html).toContain('Members');
      expect(html).toContain('Minimum Required');
      expect(html).toContain('Group Start Date');
      expect(html).toContain('Status');
      expect(html).not.toContain('Available seats');
      expect(html).not.toContain('>Full<');

      const matching = sampleFixedGroups.filter((g) => g.series_code === series.series_code);
      if (matching.length === 0) {
        expect(html).toContain('No groups created in this series yet.');
      } else {
        expect(html).toContain('View Members');
        expect(html).toContain('Add Member');
        expect(html).toContain(`>${matching[0].member_count}<`);
        expect(html).toContain('>20<');
        expect(html).toContain('Below Minimum');
      }

      for (const group of sampleFixedGroups) {
        const shouldContain = group.series_code === series.series_code;
        expect(html.includes(`>${group.group_name}<`)).toBe(shouldContain);
      }
      expect(html).not.toContain('BID-1L-1');
    },
  );
});

describe('Bid Chit overview vs dedicated Scheme Group List views', () => {
  it('renders only the four Bid Chit cards on overview with View Groups prompt and zero group lists below', () => {
    const html = renderToStaticMarkup(
      <BidSchemeGroups
        schemes={bidSchemes}
        groups={sampleBidGroups}
        selectedId={null}
        select={() => {}}
        openGroup={() => {}}
      />,
    );

    expect(html.match(/<button/g)).toHaveLength(4);
    expect(html).toContain('View Groups');
    expect(html).not.toContain('Bid Chit Groups');
    expect(html).not.toContain('BID-1L-1');
  });

  it.each(bidSchemes)(
    'isolates Bid Chit groups to dedicated scheme $id and displays seats + formatted start date',
    (scheme) => {
      const html = renderToStaticMarkup(
        <BidSchemeGroups
          schemes={bidSchemes}
          groups={sampleBidGroups}
          selectedId={scheme.id}
          canManage={true}
          select={() => {}}
          openGroup={() => {}}
        />,
      );

      expect(html).toContain('Bid Chit Groups');
      expect(html).toContain('Group Name');
      expect(html).toContain('Members');
      expect(html).toContain('Minimum Required');
      expect(html).toContain('Group Start Date');
      expect(html).not.toContain('Group Full');
      expect(html).not.toContain('Available Slots');
      const matching = sampleBidGroups.filter((g) => g.scheme_id === scheme.id);
      if (matching.some((g) => g.status === 'ACTIVE')) {
        expect(html).toContain('View Members');
        expect(html).toContain('Add Member');
      } else {
        expect(html).toContain('Closed');
      }
      for (const group of sampleBidGroups) {
        expect(html.includes(group.group_name)).toBe(group.scheme_id === scheme.id);
      }
      expect(html).not.toContain('FX-A-01');
    },
  );

  it('shows empty state cleanly when a scheme has zero groups or when no schemes exist', () => {
    const emptyGroupsHtml = renderToStaticMarkup(
      <BidSchemeGroups
        schemes={bidSchemes}
        groups={[]}
        selectedId={bidSchemes[0].id}
        select={() => {}}
        openGroup={() => {}}
      />,
    );
    expect(emptyGroupsHtml).toContain('No Bid Chit groups created');

    const emptySchemesHtml = renderToStaticMarkup(
      <BidSchemeGroups
        schemes={[]}
        groups={[]}
        selectedId={null}
        select={() => {}}
        openGroup={() => {}}
      />,
    );
    expect(emptySchemesHtml).toContain('No Bid Chit schemes configured yet.');
  });

  it('mounts BidChitPage and FixedChitPage initial loading views cleanly without throwing', () => {
    const bidHtml = renderToStaticMarkup(<BidChitPage defaultFocus="groups" />);
    expect(bidHtml).toContain('Loading Bid Chit schemes and groups...');

    const bidSeriesHtml = renderToStaticMarkup(
      <BidChitPage defaultFocus="groups" selectedSchemeParam="2" />,
    );
    expect(bidSeriesHtml).toContain('Loading Bid Chit schemes and groups...');

    const bidInvalidHtml = renderToStaticMarkup(
      <BidChitPage defaultFocus="groups" selectedSchemeParam="invalid-scheme" />,
    );
    expect(bidInvalidHtml).toContain('Loading Bid Chit schemes and groups...');

    const fixedHtml = renderToStaticMarkup(<FixedChitPage selectedSeriesParam="A" />);
    expect(fixedHtml).toContain('Loading Fixed Chit schedules...');
  });

  it('renders A6-A10 Fixed groups and Bid Chit groups above/below minimum without Full status or Available seats column', () => {
    const fixedRows = [
      { id: 6, group_code: 'FX-A-06', group_name: 'A6', series_code: 'A' as const, series_name: 'Series A', chit_value_paise: 10_000_000, payout_paise: 9_600_000, start_date: '2025-06-01', enforce_unique_withdrawal_month: 0, status: 'ACTIVE', member_count: 20, active_members: 20, taken_months_csv: null },
      { id: 7, group_code: 'FX-A-07', group_name: 'A7', series_code: 'A' as const, series_name: 'Series A', chit_value_paise: 10_000_000, payout_paise: 9_600_000, start_date: '2025-08-01', enforce_unique_withdrawal_month: 0, status: 'ACTIVE', member_count: 19, active_members: 19, taken_months_csv: null },
      { id: 8, group_code: 'FX-A-08', group_name: 'A8', series_code: 'A' as const, series_name: 'Series A', chit_value_paise: 10_000_000, payout_paise: 9_600_000, start_date: '2025-11-01', enforce_unique_withdrawal_month: 0, status: 'ACTIVE', member_count: 25, active_members: 25, taken_months_csv: null },
      { id: 9, group_code: 'FX-A-09', group_name: 'A9', series_code: 'A' as const, series_name: 'Series A', chit_value_paise: 10_000_000, payout_paise: 9_600_000, start_date: '2026-01-01', enforce_unique_withdrawal_month: 0, status: 'ACTIVE', member_count: 35, active_members: 35, taken_months_csv: null },
      { id: 10, group_code: 'FX-A-10', group_name: 'A10', series_code: 'A' as const, series_name: 'Series A', chit_value_paise: 10_000_000, payout_paise: 9_600_000, start_date: '2026-04-01', enforce_unique_withdrawal_month: 0, status: 'ACTIVE', member_count: 18, active_members: 18, taken_months_csv: null },
    ];
    const fixedHtml = renderToStaticMarkup(
      <FixedSeriesGroupList
        series={fixedSeriesRows[0]}
        groups={fixedRows}
        canManage={true}
        onOpenMembers={() => {}}
        onAddMember={() => {}}
        onCreateGroup={() => {}}
      />,
    );
    expect(fixedHtml).toContain('Minimum Required');
    expect(fixedHtml).toContain('Group Start Date');
    expect(fixedHtml).not.toContain('Available seats');
    expect(fixedHtml).not.toContain('>Full<');
    expect(fixedHtml).toContain('01/06/2025');
    expect(fixedHtml).toContain('>25<');
    expect(fixedHtml).toContain('>35<');
    expect(fixedHtml.match(/Minimum Met/g)).toHaveLength(3);
    expect(fixedHtml.match(/Below Minimum/g)).toHaveLength(2);
    expect(fixedHtml.match(/Add Member/g)).toHaveLength(5);

    const bidHtml = renderToStaticMarkup(
      <BidSchemeGroups
        schemes={bidSchemes}
        groups={[
          { id: 301, scheme_id: 1, group_name: 'BID1', enrolled_members: 9, active_members: 9, member_count: 10, status: 'ACTIVE', start_date: '2026-01-01' },
          { id: 302, scheme_id: 1, group_name: 'BID2', enrolled_members: 10, active_members: 10, member_count: 10, status: 'ACTIVE', start_date: '2026-02-01' },
          { id: 303, scheme_id: 1, group_name: 'BID3', enrolled_members: 18, active_members: 18, member_count: 10, status: 'ACTIVE', start_date: '2026-03-01' },
        ]}
        selectedId={1}
        canManage={true}
        select={() => {}}
        openGroup={() => {}}
        onAddMember={() => {}}
      />,
    );
    expect(bidHtml).toContain('Group Name');
    expect(bidHtml).toContain('Members');
    expect(bidHtml).toContain('Minimum Required');
    expect(bidHtml).toContain('Group Start Date');
    expect(bidHtml).not.toContain('Available Slots');
    expect(bidHtml).not.toContain('Group Full');
    expect(bidHtml).toContain('>18<');
    expect(bidHtml.match(/Minimum Met/g)).toHaveLength(2);
    expect(bidHtml.match(/Below Minimum/g)).toHaveLength(1);
    expect(bidHtml.match(/Add Member/g)).toHaveLength(3);
  });
});

describe('App History API, Rules-of-Hooks, Error Boundary, SPA rewrites, and PWA isolation invariants', () => {
  const root = process.cwd();

  it('enforces React Rules of Hooks (zero hooks after early returns) in BidChitPage and FixedChitPage', () => {
    const hookRegex = /\b(?:useState|useEffect|useCallback|useMemo|useRef|useContext)\s*\(/;

    for (const relPath of ['src/pages/BidChitPage.tsx', 'src/pages/FixedChitPage.tsx']) {
      const src = fs.readFileSync(path.join(root, relPath), 'utf8');
      const fnName = relPath.includes('BidChitPage') ? 'export function BidChitPage(' : 'export function FixedChitPage(';
      const fnStart = src.indexOf(fnName);
      expect(fnStart).toBeGreaterThan(-1);

      const loadingReturnIdx = src.indexOf('if (loading) return', fnStart);
      expect(loadingReturnIdx).toBeGreaterThan(fnStart);

      const nextExportIdx = src.indexOf('\nexport ', loadingReturnIdx);
      const afterLoadingReturn = nextExportIdx > -1 ? src.slice(loadingReturnIdx, nextExportIdx) : src.slice(loadingReturnIdx);

      expect(hookRegex.test(afterLoadingReturn)).toBe(false);
    }
  });

  it('wires History pushState, popstate listener, and ModuleErrorBoundary in App.tsx with invalid/error fallbacks', () => {
    const appSrc = fs.readFileSync(path.join(root, 'src/App.tsx'), 'utf8');
    expect(appSrc).toContain("addEventListener('popstate'");
    expect(appSrc).toContain('window.history.pushState');
    expect(appSrc).toContain('class ModuleErrorBoundary');
    expect(appSrc).toContain('getDerivedStateFromError');
    expect(appSrc).toContain('Back to Dashboard');

    const fixedSrc = fs.readFileSync(path.join(root, 'src/pages/FixedChitPage.tsx'), 'utf8');
    expect(fixedSrc).toContain('Series not found');
    expect(fixedSrc).toContain('Back to Fixed Chit');

    const bidSrc = fs.readFileSync(path.join(root, 'src/pages/BidChitPage.tsx'), 'utf8');
    expect(bidSrc).toContain('Scheme not found');
    expect(bidSrc).toContain('Back to Bid Chit');
    expect(bidSrc).toContain('onRetry={loadAll}');
  });

  it('preserves Vercel SPA rewrite and Workbox NetworkOnly /api/* safeguards', () => {
    const vercelConfig = fs.readFileSync(path.join(root, 'vercel.json'), 'utf8');
    expect(vercelConfig).toContain('/index.html');
    expect(vercelConfig).toContain('/api/(.*)');

    const viteConfig = fs.readFileSync(path.join(root, 'vite.config.ts'), 'utf8');
    expect(viteConfig).toContain("navigateFallback: '/index.html'");
    expect(viteConfig).toContain('NetworkOnly');
  });

  it('places Customer Details & Monthly Payment Details at the top when selected in Fixed Chit and Bid Chit', async () => {
    const fixedSrc = fs.readFileSync(path.join(root, 'src/pages/FixedChitPage.tsx'), 'utf8');
    expect(fixedSrc).toContain('fixed-customer-details-section');
    expect(fixedSrc).toContain('selectedMembershipId !== null');
    expect(fixedSrc.indexOf('selectedMembershipId !== null ? (')).toBeLessThan(
      fixedSrc.indexOf('activeGroup ? ('),
    );

    const bidSrc = fs.readFileSync(path.join(root, 'src/pages/BidChitPage.tsx'), 'utf8');
    expect(bidSrc).toContain('bid-customer-details-section');
    expect(bidSrc).toContain('if (selectedMemberId !== null)');
    expect(bidSrc.indexOf('if (selectedMemberId !== null)')).toBeLessThan(
      bidSrc.indexOf('if (selectedGroupId && groupDetail)'),
    );

    const { MemberInstallmentManager } = await import('../src/components/MemberInstallmentManager');
    const detailsHtml = renderToStaticMarkup(
      <MemberInstallmentManager
        info={{
          chitCategory: 'FIXED',
          customerName: 'RAMESH BABU',
          customerCode: 'CUS-0099',
          customerMobile: '9876543210',
          memberNumber: 'FXM-A-0099',
          groupName: 'A6',
          groupCode: 'FX-A-06',
          chitValuePaise: 10_000_000,
          registrationDate: '2026-01-01',
          totalPayablePaise: 10_000_000,
          totalPaidPaise: 500_000,
          remainingPaise: 9_500_000,
          withdrawalMonth: 5,
        }}
        dues={[
          {
            id: 1,
            month_number: 1,
            due_date: '2026-01-15',
            installment_type: 'BEFORE',
            installment_paise: 500_000,
            amount_paid_paise: 500_000,
            balance_paise: 0,
            status: 'PAID',
          },
        ]}
        onReload={() => {}}
      />,
    );
    expect(detailsHtml).toContain('Customer Details');
    expect(detailsHtml).toContain('Monthly Payment Details');
    expect(detailsHtml.indexOf('Customer Details')).toBeLessThan(
      detailsHtml.indexOf('Monthly Payment Details'),
    );
  });
});
