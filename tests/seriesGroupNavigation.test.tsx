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
      expect(html).toContain('Available seats');
      expect(html).toContain('Group start date');
      expect(html).toContain('Status');

      const matching = sampleFixedGroups.filter((g) => g.series_code === series.series_code);
      if (matching.length === 0) {
        expect(html).toContain('No groups created in this series yet.');
      } else {
        expect(html).toContain('View Members');
        expect(html).toContain('15/0');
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
          select={() => {}}
          openGroup={() => {}}
        />,
      );

      expect(html).toContain('Bid Chit Groups');
      const matching = sampleBidGroups.filter((g) => g.scheme_id === scheme.id);
      if (matching.some((g) => g.status === 'ACTIVE')) {
        const activeGroup = matching.find((g) => g.status === 'ACTIVE')!;
        const groupCap = activeGroup.member_count || scheme.duration_months;
        if (activeGroup.enrolled_members >= groupCap) {
          expect(html).toContain('Group Full');
        } else {
          expect(html).toContain(`Available Slots: ${groupCap - activeGroup.enrolled_members}`);
        }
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
});
