import type { BidScheme, BidStandardScheduleRow } from './types';

/**
 * Exact minimum memberships required per Bid Chit series.
 * Maximum membership capacity is chosen by the client with no hardcoded upper limit.
 */
export const BID_SCHEME_MIN_MEMBERS: Record<string, number> = {
  BID_1L: 10,
  BID_3L: 15,
  BID_4L: 16,
  BID_4_8L: 16,
};

export function getBidMinimumMemberCount(scheme: {
  schemeCode?: string | null;
  scheme_code?: string | null;
  chitValuePaise?: number | null;
  chit_value_paise?: number | null;
  durationMonths?: number | null;
  duration_months?: number | null;
}): number {
  const code = String(scheme.schemeCode ?? scheme.scheme_code ?? '').trim().toUpperCase();
  if (code && BID_SCHEME_MIN_MEMBERS[code] !== undefined) {
    return BID_SCHEME_MIN_MEMBERS[code];
  }
  const value = Number(scheme.chitValuePaise ?? scheme.chit_value_paise ?? 0);
  if (value === 100_000 * 100) return 10;
  if (value === 300_000 * 100) return 15;
  if (value === 400_000 * 100) return 16;
  if (value === 480_000 * 100) return 16;
  const dur = Number(scheme.durationMonths ?? scheme.duration_months ?? 10);
  return Number.isSafeInteger(dur) && dur > 0 ? dur : 10;
}

/**
 * Bid Chit Schemes (Specification V1.1 - Page 3)
 * All amounts in integer paise (INR * 100).
 * Reserved months: Month 2 and Final month.
 */
export const BID_SCHEMES_DATA: BidScheme[] = [
  {
    id: 1,
    schemeCode: 'BID_1L',
    name: '₹1,00,000 Standardized Bid Chit',
    chitValuePaise: 100_000 * 100,
    durationMonths: 10,
    baseInstallmentPaise: 10_000 * 100,
    bidMethod: 'STANDARDIZED',
    commissionBps: 300, // 3%
    reservedMonths: [2, 10],
  },
  {
    id: 2,
    schemeCode: 'BID_3L',
    name: '₹3,00,000 Live Auction Chit',
    chitValuePaise: 300_000 * 100,
    durationMonths: 15,
    baseInstallmentPaise: 20_000 * 100,
    bidMethod: 'LIVE_AUCTION',
    commissionBps: 300,
    reservedMonths: [2, 15],
  },
  {
    id: 3,
    schemeCode: 'BID_4L',
    name: '₹4,00,000 Live Auction Chit',
    chitValuePaise: 400_000 * 100,
    durationMonths: 16,
    baseInstallmentPaise: 25_000 * 100,
    bidMethod: 'LIVE_AUCTION',
    commissionBps: 300,
    reservedMonths: [2, 16],
  },
  {
    id: 4,
    schemeCode: 'BID_4_8L',
    name: '₹4,80,000 Live Auction Chit',
    chitValuePaise: 480_000 * 100,
    durationMonths: 16,
    baseInstallmentPaise: 30_000 * 100,
    bidMethod: 'LIVE_AUCTION',
    commissionBps: 300,
    reservedMonths: [2, 16],
  },
];

/**
 * Standardized ₹1 Lakh Bid Schedule (Specification V1.1 - Page 3)
 * Note: Month 10 retains the supplied reference bid of ₹4,000,
 * but Month 10 is company-reserved so it MUST NOT reduce the installment.
 * Month 2 has no operative bid.
 */
export const BID_1L_STANDARD_SCHEDULE: BidStandardScheduleRow[] = [
  {
    monthNumber: 1,
    standardBidPaise: 30_000 * 100,
    isReserved: false,
    notes: 'Standard calculation',
  },
  {
    monthNumber: 2,
    standardBidPaise: null,
    isReserved: true,
    notes: 'Company reserved / full installment',
  },
  {
    monthNumber: 3,
    standardBidPaise: 25_000 * 100,
    isReserved: false,
    notes: 'Standard calculation',
  },
  {
    monthNumber: 4,
    standardBidPaise: 20_000 * 100,
    isReserved: false,
    notes: 'Standard calculation',
  },
  {
    monthNumber: 5,
    standardBidPaise: 15_000 * 100,
    isReserved: false,
    notes: 'Standard calculation',
  },
  {
    monthNumber: 6,
    standardBidPaise: 12_000 * 100,
    isReserved: false,
    notes: 'Standard calculation',
  },
  {
    monthNumber: 7,
    standardBidPaise: 10_000 * 100,
    isReserved: false,
    notes: 'Standard calculation',
  },
  {
    monthNumber: 8,
    standardBidPaise: 8_000 * 100,
    isReserved: false,
    notes: 'Standard calculation',
  },
  {
    monthNumber: 9,
    standardBidPaise: 5_000 * 100,
    isReserved: false,
    notes: 'Standard calculation',
  },
  {
    monthNumber: 10,
    standardBidPaise: 4_000 * 100,
    isReserved: true,
    notes: 'Company reserved / reference bid ₹4,000 ignored for installment reduction',
  },
];
