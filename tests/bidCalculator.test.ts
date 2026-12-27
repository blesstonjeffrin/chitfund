import { describe, expect, it } from 'vitest';
import { BID_1L_STANDARD_SCHEDULE, BID_SCHEMES_DATA } from '@shared/bidChitData';
import { previewBid } from '@/lib/bidCalculator';

function scenario(index = 1) {
  const s = BID_SCHEMES_DATA[index];
  return {
    scheme: {
      id: s.id, scheme_code: s.schemeCode, name: s.name,
      chit_value_paise: s.chitValuePaise, duration_months: s.durationMonths,
      base_installment_paise: s.baseInstallmentPaise, bid_method: s.bidMethod,
      commission_bps: s.commissionBps, reserved_months_json: JSON.stringify(s.reservedMonths),
    },
    groupForBid: { active_members: 20, member_count: 20, max_bid_bps: 4500, rounding_policy: 'FLOOR' as const },
    currentAuctionMonthObj: { status: 'PENDING', applied_bid_paise: 0 },
    auctionMonth: 1, stdSchedule: BID_1L_STANDARD_SCHEDULE,
    draftBid: null, standalone: false,
  };
}

describe('Bid calculator', () => {
  it('recalculates whole-number winning bids cleanly using group rounding', () => {
    const initial = previewBid(scenario());
    const edited = previewBid({ ...scenario(), draftBid: '60000' });
    expect(initial.bidText).toBe('');
    expect(initial.previewCalc).toBeNull();
    expect(edited.estimateOnly).toBe(false);
    expect(edited.previewCalc).toMatchObject({
      appliedBidPaise: 6000000, payoutPaise: 24000000, commissionPaise: 900000,
      dividendPoolPaise: 5100000, individualDividendPaise: 255000, installmentPaise: 1745000,
    });
  });

  it.each(['', '8999.99', '135000.01', '10000.001', '60000.39', '1000.50', '1500.75', '-1'])('rejects invalid or decimal bid %s', (draftBid) => {
    const result = previewBid({ ...scenario(), draftBid });
    expect(result.previewCalc).toBeNull();
    expect(result.calculationError).toBeTruthy();
  });

  it('allows scheduled estimates and resets to the original bid', () => {
    const edited = previewBid({ ...scenario(0), draftBid: '27000' });
    expect(edited.estimateOnly).toBe(true);
    expect(edited.previewCalc?.payoutPaise).toBe(7300000);
    const reset = previewBid(scenario(0));
    expect(reset.estimateOnly).toBe(false);
    expect(reset.previewCalc?.appliedBidPaise).toBe(3000000);
  });

  it.each([6, 10, 14, 20])('uses the active enrollment count of %i for dividends', (member_count) => {
    const input = scenario();
    const result = previewBid({ ...input, groupForBid: { ...input.groupForBid, active_members: member_count }, draftBid: '50000' });
    expect(result.estimateOnly).toBe(false);
    expect(result.memberCount).toBe(member_count);
    expect(result.previewCalc?.individualDividendPaise).toBe(Math.floor(4100000 / member_count));
  });

  it('keeps finalized bids separate from estimates', () => {
    const saved = { status: 'FINALIZED', applied_bid_paise: 6200000 };
    const locked = { ...scenario(), currentAuctionMonthObj: saved };
    expect(previewBid(locked).bidText).toBe('62000');
    expect(previewBid({ ...locked, draftBid: '70000' }).estimateOnly).toBe(true);
    expect(saved.applied_bid_paise).toBe(6200000);
  });

  it('respects reserved months and supports estimates before creating a group', () => {
    expect(previewBid({ ...scenario(), auctionMonth: 2 }).previewCalc?.appliedBidPaise).toBe(0);
    const result = previewBid({ ...scenario(), standalone: true, draftBid: "50000", currentAuctionMonthObj: undefined, groupForBid: null });
    expect(result.estimateOnly).toBe(true);
    expect(result.previewCalc?.payoutPaise).toBe(25000000);
  });

  it.each([12, 15, 18, 20])(
    'uses active enrolled member count (%i) instead of hardcoded 20 or capacity for ₹1 Lakh Standardized Bid Chit',
    (activeMembers) => {
      const base = scenario(0);
      const result = previewBid({
        ...base,
        groupForBid: {
          ...base.groupForBid,
          member_count: 20,
          active_members: activeMembers,
        },
      });
      expect(result.memberCount).toBe(activeMembers);
      expect(result.calculationError).toBe('');
      expect(result.previewCalc?.memberCount).toBe(activeMembers);
      // Month 1 bid ₹30,000 - commission ₹3,000 = ₹27,000 (2,700,000 paise) pool
      expect(result.previewCalc?.individualDividendPaise).toBe(Math.floor(2_700_000 / activeMembers));
    },
  );

  it('prevents calculation with clear message when selected Bid Chit group has zero active members', () => {
    for (const schemeIndex of [0, 1]) {
      const base = scenario(schemeIndex);
      const zero = previewBid({
        ...base,
        draftBid: schemeIndex === 1 ? '50000' : null,
        groupForBid: { ...base.groupForBid, member_count: 20, active_members: 0 },
      });
      expect(zero.memberCount).toBe(0);
      expect(zero.previewCalc).toBeNull();
      expect(zero.calculationError).toBe('No members are enrolled in this chit group.');
      expect(Number.isNaN(zero.memberCount)).toBe(false);
    }
  });
});
