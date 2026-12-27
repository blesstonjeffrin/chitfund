import type { NavRoute } from '@/components/layout/AppShell';
import type { FixedSeriesCode } from '@shared/types';

export interface AppLocation {
  route: NavRoute;
  fixedSeriesParam: string | null;
  bidSchemeParam: string | null;
}

const VALID_FIXED_SERIES = new Set<string>(['A', 'B', 'C', 'D', 'E']);

/**
 * Normalizes a URL `:seriesId` segment to a canonical FixedSeriesCode (`A`-`E`),
 * returning `null` for unrecognized or malformed series identifiers.
 */
export function normalizeFixedSeriesParam(raw: string | null | undefined): FixedSeriesCode | null {
  if (!raw) return null;
  const upper = raw.trim().toUpperCase();
  return VALID_FIXED_SERIES.has(upper) ? (upper as FixedSeriesCode) : null;
}

/**
 * Parses a URL `:schemeId` segment into a positive integer Bid scheme ID,
 * returning `null` for non-numeric or non-positive values.
 */
export function parseBidSchemeParam(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return null;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function safeDecode(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

/**
 * Parses a browser pathname into the strongly-typed application location.
 */
export function parseAppPath(pathname: string): AppLocation {
  const clean = pathname.split('?')[0].split('#')[0];
  const segments = clean.split('/').filter(Boolean).map(safeDecode);

  if (segments.length === 0 || segments[0] === 'dashboard') {
    return { route: 'dashboard', fixedSeriesParam: null, bidSchemeParam: null };
  }

  if (segments[0] === 'customers') {
    return { route: 'customers', fixedSeriesParam: null, bidSchemeParam: null };
  }

  if (segments[0] === 'users') {
    return { route: 'users', fixedSeriesParam: null, bidSchemeParam: null };
  }

  if (segments[0] === 'settings') {
    return { route: 'settings', fixedSeriesParam: null, bidSchemeParam: null };
  }

  if (segments[0] === 'fixed-chit') {
    if (segments[1] === 'series' && segments[2]) {
      return {
        route: 'fixed-chit',
        fixedSeriesParam: segments[2].trim(),
        bidSchemeParam: null,
      };
    }
    return { route: 'fixed-chit', fixedSeriesParam: null, bidSchemeParam: null };
  }

  if (segments[0] === 'bid-chit') {
    if (segments[1] === 'series' && segments[2]) {
      return {
        route: 'bid-chit',
        fixedSeriesParam: null,
        bidSchemeParam: segments[2].trim(),
      };
    }
    return { route: 'bid-chit', fixedSeriesParam: null, bidSchemeParam: null };
  }

  return { route: 'dashboard', fixedSeriesParam: null, bidSchemeParam: null };
}

/**
 * Serializes an `AppLocation` into a canonical URL pathname for History API navigation.
 */
export function buildAppPath(loc: Partial<AppLocation> & { route: NavRoute }): string {
  switch (loc.route) {
    case 'dashboard':
      return '/';
    case 'customers':
      return '/customers';
    case 'users':
      return '/users';
    case 'settings':
      return '/settings';
    case 'fixed-chit': {
      const normalized = normalizeFixedSeriesParam(loc.fixedSeriesParam);
      const segment = normalized ?? loc.fixedSeriesParam?.trim();
      return segment ? `/fixed-chit/series/${encodeURIComponent(segment)}` : '/fixed-chit';
    }
    case 'bid-chit': {
      const segment = loc.bidSchemeParam?.trim();
      return segment ? `/bid-chit/series/${encodeURIComponent(segment)}` : '/bid-chit';
    }
  }
}
