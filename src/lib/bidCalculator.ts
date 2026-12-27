import { applyBasisPoints, formatINR, rupeesToPaise } from '@shared/money';
import { calculateBidMonth, type BidMonthCalculationResult } from '@shared/bidChitEngine';
import type { BidStandardScheduleRow } from '@shared/types';

export interface BidSchemeRow {
  id: number;
  scheme_code: string;
  name: string;
  chit_value_paise: number;
  duration_months: number;
  base_installment_paise: number;
  bid_method: 'STANDARDIZED' | 'LIVE_AUCTION';
  commission_bps: number;
  reserved_months_json: string;
}

interface CalculatorInput {
  scheme?: BidSchemeRow;
  groupForBid: {
    active_members: number;
    member_count: number;
    max_bid_bps: number;
    rounding_policy: BidMonthCalculationResult['roundingPolicy'];
  } | null;
  currentAuctionMonthObj?: { status: string; applied_bid_paise: number; finalized_member_count?: number };
  auctionMonth: number;
  stdSchedule: BidStandardScheduleRow[];
  draftBid: string | null;
  standalone: boolean;
}

export function previewBid({
  scheme,
  groupForBid,
  currentAuctionMonthObj,
  auctionMonth,
  stdSchedule,
  draftBid,
  standalone,
}: CalculatorInput) {
  const locked = currentAuctionMonthObj?.status === 'FINALIZED';
  const scheduled = scheme?.bid_method === 'STANDARDIZED';
  const reserved = auctionMonth === 2 || auctionMonth === scheme?.duration_months;
  const memberCount =
    locked && currentAuctionMonthObj.finalized_member_count
      ? currentAuctionMonthObj.finalized_member_count
      : groupForBid
        ? groupForBid.active_members
        : standalone
          ? scheme?.duration_months ?? 10
          : 0;
  const maxBps = groupForBid?.max_bid_bps ?? 4500;
  const maxBid = scheme ? applyBasisPoints(scheme.chit_value_paise, maxBps, 'FLOOR') : 0;
  const minBid = scheme
    ? applyBasisPoints(scheme.chit_value_paise, scheme.commission_bps, 'ROUND_HALF_UP')
    : 0;
  const scheduledBid = stdSchedule.find((row) => row.monthNumber === auctionMonth)?.standardBidPaise;
  const originalBid = locked
    ? currentAuctionMonthObj.applied_bid_paise
    : scheduled
      ? scheduledBid
      : null;
  const bidText = draftBid ?? (originalBid == null ? '' : String(originalBid / 100));
  // Recompute synchronously so an earlier network response cannot replace the latest bid.
  let previewCalc: BidMonthCalculationResult | null = null;
  let calculationError = '';
  let estimateOnly = standalone || locked;

  if (groupForBid && memberCount <= 0) {
    calculationError = 'No members are enrolled in this chit group.';
  } else if (scheme && (standalone || currentAuctionMonthObj)) {
    try {
      if (!reserved && !/^\d+$/.test(bidText.trim())) {
        throw new Error('Enter a whole-number bid amount in rupees (decimals are not allowed).');
      }
      if (!Number.isSafeInteger(memberCount) || memberCount < 1) {
        throw new Error('No members are enrolled in this chit group.');
      }
      const bid = reserved ? 0 : rupeesToPaise(bidText.trim());
      if (!reserved && bid < minBid) {
        throw new Error('Bid must cover the commission of ' + formatINR(minBid) + '.');
      }
      if (!reserved && bid > maxBid) {
        throw new Error('Bid exceeds the group limit of ' + formatINR(maxBid) + '.');
      }
      const customSchedule = scheduled && !reserved && bid !== scheduledBid;
      estimateOnly ||= customSchedule;
      previewCalc = calculateBidMonth({
        scheme: {
          id: scheme.id,
          schemeCode: scheme.scheme_code,
          name: scheme.name,
          chitValuePaise: scheme.chit_value_paise,
          durationMonths: scheme.duration_months,
          baseInstallmentPaise: scheme.base_installment_paise,
          bidMethod: customSchedule || locked ? 'LIVE_AUCTION' : scheme.bid_method,
          commissionBps: scheme.commission_bps,
          reservedMonths: [2, scheme.duration_months],
        },
        monthNumber: auctionMonth,
        memberCount,
        bidAmountPaise: bid,
        roundingPolicy: groupForBid?.rounding_policy ?? 'FLOOR',
        maxBidBps: maxBps,
        standardSchedule: stdSchedule,
      });
    } catch (err) {
      calculationError = err instanceof Error ? err.message : 'Check the bid and member count.';
    }
  }

  return {
    previewCalc,
    calculationError,
    estimateOnly,
    locked,
    scheduled,
    reserved,
    scheduledBid,
    bidText,
    memberCount,
  };
}
