import {
  applyBasisPoints,
  assertSafeIntegerPaise,
  ceilPaiseToWholeRupee,
  dividePaise,
  type RoundingPolicy,
} from './money';
import { BID_1L_STANDARD_SCHEDULE, BID_SCHEMES_DATA } from './bidChitData';
import type { BidScheme, BidStandardScheduleRow } from './types';

export interface BidCalculationInput {
  scheme: BidScheme;
  monthNumber: number;
  memberCount: number;
  bidAmountPaise?: number | null;
  roundingPolicy?: RoundingPolicy;
  maxBidBps?: number; // Configurable max bid limit in basis points (e.g., 4000 = 40% of chit value)
  standardSchedule?: BidStandardScheduleRow[];
}

export interface BidMonthCalculationResult {
  schemeCode: string;
  monthNumber: number;
  isReserved: boolean;
  appliedBidPaise: number;
  referenceIgnoredBidPaise: number | null;
  payoutPaise: number;
  commissionPaise: number;
  dividendPoolPaise: number;
  individualDividendPaise: number;
  installmentPaise: number;
  memberCount: number;
  roundingPolicy: RoundingPolicy;
  ruleApplied: string;
}

export function getBidSchemeByCode(schemeCode: string): BidScheme {
  const found = BID_SCHEMES_DATA.find((s) => s.schemeCode === schemeCode);
  if (!found) {
    throw new Error(`Unknown Bid Chit scheme: ${schemeCode}`);
  }
  return found;
}

/**
 * Checks whether a month is company-reserved (Month 2 or Final month).
 * This rule MUST always be checked BEFORE any bid calculation.
 */
export function isBidReservedMonth(scheme: BidScheme, monthNumber: number): boolean {
  if (!Number.isInteger(monthNumber) || monthNumber < 1 || monthNumber > scheme.durationMonths) {
    throw new Error(
      `Month number ${monthNumber} out of range for ${scheme.schemeCode} (1..${scheme.durationMonths})`,
    );
  }
  return monthNumber === 2 || monthNumber === scheme.durationMonths;
}

/**
 * Core Bid Chit calculation engine (Specification V1.1 Pages 3-4).
 * Uses strict integer paise arithmetic and enforces reserved-month override first.
 */
export function calculateBidMonth(input: BidCalculationInput): BidMonthCalculationResult {
  const {
    scheme,
    monthNumber,
    memberCount,
    bidAmountPaise,
    roundingPolicy = 'FLOOR',
    maxBidBps = 4500, // Configurable default 45% cap
    standardSchedule = BID_1L_STANDARD_SCHEDULE,
  } = input;

  if (!Number.isInteger(memberCount) || memberCount <= 0) {
    throw new Error(`Group member count must be a positive integer, got ${memberCount}`);
  }

  // 1. CRITICAL PROCESSING ORDER: Check company-reserved months FIRST (Month 2 and Final month).
  if (isBidReservedMonth(scheme, monthNumber)) {
    const standardRow =
      scheme.bidMethod === 'STANDARDIZED'
        ? standardSchedule.find((r) => r.monthNumber === monthNumber)
        : undefined;

    return {
      schemeCode: scheme.schemeCode,
      monthNumber,
      isReserved: true,
      appliedBidPaise: 0,
      referenceIgnoredBidPaise: standardRow?.standardBidPaise ?? null,
      payoutPaise: 0,
      commissionPaise: 0,
      dividendPoolPaise: 0,
      individualDividendPaise: 0,
      installmentPaise: scheme.baseInstallmentPaise,
      memberCount,
      roundingPolicy,
      ruleApplied:
        monthNumber === 2
          ? 'Company-reserved Month 2: full base installment, no commission, no dividend.'
          : `Company-reserved Final Month (${scheme.durationMonths}): full base installment, no commission, no dividend.`,
    };
  }

  // 2. Determine applicable bid (standardized lookup vs live auction input).
  let applicableBidPaise: number;
  if (scheme.bidMethod === 'STANDARDIZED') {
    const stdRow = standardSchedule.find((r) => r.monthNumber === monthNumber);
    if (!stdRow || stdRow.standardBidPaise === null) {
      throw new Error(`Missing standardized bid for ${scheme.schemeCode} Month ${monthNumber}`);
    }
    applicableBidPaise = stdRow.standardBidPaise;
  } else {
    if (bidAmountPaise === null || bidAmountPaise === undefined) {
      throw new Error(`Winning bid amount is required for live auction Month ${monthNumber}`);
    }
    applicableBidPaise = assertSafeIntegerPaise(bidAmountPaise, 'bidAmountPaise');
    if (applicableBidPaise % 100 !== 0) {
      throw new Error('Decimal bid values are not allowed. Enter a whole-number rupee amount.');
    }
  }

  // 3. Validate bid constraints.
  const commissionPaise = applyBasisPoints(scheme.chitValuePaise, scheme.commissionBps, 'ROUND_HALF_UP');

  if (applicableBidPaise < commissionPaise) {
    throw new Error(
      `Bid (${applicableBidPaise / 100}) cannot be less than company commission (${commissionPaise / 100}); dividend pool cannot be negative.`,
    );
  }

  if (applicableBidPaise >= scheme.chitValuePaise) {
    throw new Error('Bid cannot equal or exceed total chit value.');
  }

  const maxAllowedBidPaise = applyBasisPoints(scheme.chitValuePaise, maxBidBps, 'FLOOR');
  if (applicableBidPaise > maxAllowedBidPaise) {
    throw new Error(
      `Bid exceeds configurable maximum limit of ${(maxBidBps / 100).toFixed(2)}% (₹${maxAllowedBidPaise / 100}).`,
    );
  }

  // 4. Normal month formulas in integer paise; round monthly installment UP to next whole rupee so no decimal paise remain pending.
  const payoutPaise = scheme.chitValuePaise - applicableBidPaise;
  const dividendPoolPaise = applicableBidPaise - commissionPaise;
  const individualDividendPaise = dividePaise(dividendPoolPaise, memberCount, roundingPolicy);
  const rawInstallmentPaise = scheme.baseInstallmentPaise - individualDividendPaise;
  const installmentPaise = ceilPaiseToWholeRupee(rawInstallmentPaise);

  if (installmentPaise < 0) {
    throw new Error('Calculated installment cannot be negative.');
  }

  return {
    schemeCode: scheme.schemeCode,
    monthNumber,
    isReserved: false,
    appliedBidPaise: applicableBidPaise,
    referenceIgnoredBidPaise: null,
    payoutPaise,
    commissionPaise,
    dividendPoolPaise,
    individualDividendPaise,
    installmentPaise,
    memberCount,
    roundingPolicy,
    ruleApplied:
      scheme.bidMethod === 'STANDARDIZED'
        ? 'Standardized ₹1 Lakh calculation applied'
        : 'Live auction calculation applied',
  };
}
