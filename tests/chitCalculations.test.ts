import { describe, expect, it } from 'vitest';
import { FIXED_SCHEDULE_DATA, FIXED_SERIES_DATA } from '@shared/fixedChitData';
import {
  calculateFixedMonthlyDuePaise,
  generateFixedRegistrationPreview,
  validateSeriesMultiplierConsistency,
} from '@shared/fixedChitEngine';
import { BID_1L_STANDARD_SCHEDULE, BID_SCHEMES_DATA } from '@shared/bidChitData';
import { formatDateDDMMYYYY } from '@shared/businessDate';
import { calculateBidMonth, getBidSchemeByCode, isBidReservedMonth } from '@shared/bidChitEngine';
import { ceilPaiseToWholeRupee } from '@shared/money';
import { formatINR, rupeesToPaise } from '@shared/money';

describe('Money & Indian Currency Utilities (Integer Paise)', () => {
  it('converts rupee amounts to exact integer paise without float drift', () => {
    expect(rupeesToPaise(1000.5)).toBe(100050);
    expect(rupeesToPaise('1,00,000')).toBe(10_000_000);
    expect(rupeesToPaise('₹96,000.25')).toBe(9_600_025);
  });

  it('formats Indian currency cleanly', () => {
    expect(formatINR(10_000_000)).toBe('₹1,00,000');
    expect(formatINR(9_600_000)).toBe('₹96,000');
    expect(formatINR(-1_903_000, { showSign: true })).toBe('-₹19,030');
    expect(formatINR(1_399_000, { showSign: true })).toBe('+₹13,990');
  });
});

describe('Fixed Chit Specification V1.1', () => {
  it('contains all 4 series and all 80 exact monthly schedule rows', () => {
    expect(FIXED_SERIES_DATA).toHaveLength(4);
    expect(FIXED_SCHEDULE_DATA).toHaveLength(80);
  });

  it('passes strict multiplier consistency across all 20 months (B=2xA, C=5xA, D=10xA)', () => {
    const result = validateSeriesMultiplierConsistency(FIXED_SCHEDULE_DATA);
    expect(result.valid).toBe(true);
    expect(result.errors).toEqual([]);
  });

  it('rejects Month 1 or out-of-range withdrawal months', () => {
    expect(() => generateFixedRegistrationPreview('A', 1)).toThrow();
    expect(() => generateFixedRegistrationPreview('A', 21)).toThrow();
    expect(() => calculateFixedMonthlyDuePaise('A', 1, 1)).toThrow();
  });

  it('verifies mandatory Series A Withdrawal Month 2 test case (Paid ₹1,15,030, Payout ₹96,000, Net -₹19,030)', () => {
    const preview = generateFixedRegistrationPreview('A', 2);
    expect(preview.totalPayablePaise).toBe(115_030 * 100);
    expect(preview.payoutPaise).toBe(96_000 * 100);
    expect(preview.netPositionPaise).toBe(-19_030 * 100);
    // Month 1 is Before (5,000), Month 2 is After (6,000)
    expect(preview.schedule[0].installmentType).toBe('BEFORE');
    expect(preview.schedule[0].installmentPaise).toBe(5_000 * 100);
    expect(preview.schedule[1].installmentType).toBe('AFTER');
    expect(preview.schedule[1].installmentPaise).toBe(6_000 * 100);
  });

  it('verifies mandatory Series A Withdrawal Month 7 test case (M1-6 = ₹29,090, M7-20 = ₹80,030, Total ₹1,09,120, Net -₹13,120)', () => {
    const preview = generateFixedRegistrationPreview('A', 7);
    const months1To6 = preview.schedule
      .filter((r) => r.monthNumber <= 6)
      .reduce((sum, r) => sum + r.installmentPaise, 0);
    const months7To20 = preview.schedule
      .filter((r) => r.monthNumber >= 7)
      .reduce((sum, r) => sum + r.installmentPaise, 0);

    expect(months1To6).toBe(29_090 * 100);
    expect(months7To20).toBe(80_030 * 100);
    expect(preview.totalPayablePaise).toBe(109_120 * 100);
    expect(preview.payoutPaise).toBe(96_000 * 100);
    expect(preview.netPositionPaise).toBe(-13_120 * 100);
  });

  it('verifies mandatory Series A Withdrawal Month 20 test case (Paid ₹82,010, Payout ₹96,000, Net +₹13,990)', () => {
    const preview = generateFixedRegistrationPreview('A', 20);
    expect(preview.totalPayablePaise).toBe(82_010 * 100);
    expect(preview.payoutPaise).toBe(96_000 * 100);
    expect(preview.netPositionPaise).toBe(13_990 * 100);
    // Month 19 is Before (2,300), Month 20 is After (5,150)
    expect(preview.schedule[18].installmentType).toBe('BEFORE');
    expect(preview.schedule[18].installmentPaise).toBe(2_300 * 100);
    expect(preview.schedule[19].installmentType).toBe('AFTER');
    expect(preview.schedule[19].installmentPaise).toBe(5_150 * 100);
  });

  it('scales Series B, C, D proportionally for all withdrawal test cases', () => {
    const b7 = generateFixedRegistrationPreview('B', 7);
    expect(b7.totalPayablePaise).toBe(109_120 * 2 * 100);
    expect(b7.payoutPaise).toBe(192_000 * 100);

    const c7 = generateFixedRegistrationPreview('C', 7);
    expect(c7.totalPayablePaise).toBe(109_120 * 5 * 100);
    expect(c7.payoutPaise).toBe(480_000 * 100);

    const d20 = generateFixedRegistrationPreview('D', 20);
    expect(d20.totalPayablePaise).toBe(82_010 * 10 * 100);
    expect(d20.payoutPaise).toBe(960_000 * 100);
    expect(d20.netPositionPaise).toBe(13_990 * 10 * 100);
  });
});

describe('Bid Chit Specification V1.1', () => {
  it('defines all 4 schemes and exact 10-month standardized ₹1L schedule', () => {
    expect(BID_SCHEMES_DATA).toHaveLength(4);
    expect(BID_1L_STANDARD_SCHEDULE).toHaveLength(10);
  });

  it('enforces reserved-month rule first for Month 2 and Final month across all 4 schemes', () => {
    for (const scheme of BID_SCHEMES_DATA) {
      expect(isBidReservedMonth(scheme, 2)).toBe(true);
      expect(isBidReservedMonth(scheme, scheme.durationMonths)).toBe(true);

      const m2 = calculateBidMonth({ scheme, monthNumber: 2, memberCount: 20 });
      expect(m2.isReserved).toBe(true);
      expect(m2.commissionPaise).toBe(0);
      expect(m2.dividendPoolPaise).toBe(0);
      expect(m2.individualDividendPaise).toBe(0);
      expect(m2.installmentPaise).toBe(scheme.baseInstallmentPaise);

      const mFinal = calculateBidMonth({
        scheme,
        monthNumber: scheme.durationMonths,
        memberCount: 20,
        bidAmountPaise: 50_000 * 100, // Even if a bid is supplied, reserved rule overrides
      });
      expect(mFinal.isReserved).toBe(true);
      expect(mFinal.commissionPaise).toBe(0);
      expect(mFinal.installmentPaise).toBe(scheme.baseInstallmentPaise);
    }
  });

  it('verifies Standardized ₹1L Month 1, Month 3, and Month 10 (reference ₹4,000 ignored)', () => {
    const scheme1L = getBidSchemeByCode('BID_1L');

    const m1 = calculateBidMonth({ scheme: scheme1L, monthNumber: 1, memberCount: 20 });
    expect(m1.appliedBidPaise).toBe(30_000 * 100);
    expect(m1.payoutPaise).toBe(70_000 * 100);
    expect(m1.commissionPaise).toBe(3_000 * 100);
    expect(m1.dividendPoolPaise).toBe(27_000 * 100);
    expect(m1.individualDividendPaise).toBe(1_350 * 100);
    expect(m1.installmentPaise).toBe(8_650 * 100);

    const m3 = calculateBidMonth({ scheme: scheme1L, monthNumber: 3, memberCount: 20 });
    expect(m3.appliedBidPaise).toBe(25_000 * 100);
    expect(m3.dividendPoolPaise).toBe(22_000 * 100);
    expect(m3.individualDividendPaise).toBe(1_100 * 100);
    expect(m3.installmentPaise).toBe(8_900 * 100);

    const m10 = calculateBidMonth({ scheme: scheme1L, monthNumber: 10, memberCount: 20 });
    expect(m10.isReserved).toBe(true);
    expect(m10.referenceIgnoredBidPaise).toBe(4_000 * 100);
    expect(m10.installmentPaise).toBe(10_000 * 100);
  });

  it('verifies all 3 worked live-auction examples (₹3L, ₹4L, ₹4.8L with 20 members)', () => {
    // ₹3 Lakh
    const calc3L = calculateBidMonth({
      scheme: getBidSchemeByCode('BID_3L'),
      monthNumber: 1,
      memberCount: 20,
      bidAmountPaise: 50_000 * 100,
    });
    expect(calc3L.payoutPaise).toBe(250_000 * 100);
    expect(calc3L.commissionPaise).toBe(9_000 * 100);
    expect(calc3L.dividendPoolPaise).toBe(41_000 * 100);
    expect(calc3L.individualDividendPaise).toBe(2_050 * 100);
    expect(calc3L.installmentPaise).toBe(17_950 * 100);

    // ₹4 Lakh
    const calc4L = calculateBidMonth({
      scheme: getBidSchemeByCode('BID_4L'),
      monthNumber: 1,
      memberCount: 20,
      bidAmountPaise: 55_000 * 100,
    });
    expect(calc4L.payoutPaise).toBe(345_000 * 100);
    expect(calc4L.commissionPaise).toBe(12_000 * 100);
    expect(calc4L.dividendPoolPaise).toBe(43_000 * 100);
    expect(calc4L.individualDividendPaise).toBe(2_150 * 100);
    expect(calc4L.installmentPaise).toBe(22_850 * 100);

    // ₹4.8 Lakh
    const calc48L = calculateBidMonth({
      scheme: getBidSchemeByCode('BID_4_8L'),
      monthNumber: 1,
      memberCount: 20,
      bidAmountPaise: 60_000 * 100,
    });
    expect(calc48L.payoutPaise).toBe(420_000 * 100);
    expect(calc48L.commissionPaise).toBe(14_400 * 100);
    expect(calc48L.dividendPoolPaise).toBe(45_600 * 100);
    expect(calc48L.individualDividendPaise).toBe(2_280 * 100);
    expect(calc48L.installmentPaise).toBe(27_720 * 100);
  });

  it('supports configurable member count and rounding policies while validating bid bounds', () => {
    const scheme3L = getBidSchemeByCode('BID_3L');
    const floorCalc = calculateBidMonth({
      scheme: scheme3L,
      monthNumber: 3,
      memberCount: 16,
      bidAmountPaise: 50_000 * 100, // pool = 41,000 => 4,100,000 / 16 = 256,250 exact
      roundingPolicy: 'FLOOR',
    });
    expect(floorCalc.individualDividendPaise).toBe(256_250);
    expect(floorCalc.installmentPaise).toBe(1_743_800); // ₹17,437.50 rounded up to next whole rupee ₹17,438
    expect(floorCalc.installmentPaise % 100).toBe(0);
    expect(ceilPaiseToWholeRupee(1_654_025)).toBe(1_654_100); // ₹16,540.25 -> ₹16,541
    expect(ceilPaiseToWholeRupee(1_654_000)).toBe(1_654_000); // exact whole rupee unchanged

    // Negative dividend pool rejected (bid < commission ₹9,000)
    expect(() =>
      calculateBidMonth({
        scheme: scheme3L,
        monthNumber: 3,
        memberCount: 20,
        bidAmountPaise: 8_000 * 100,
      }),
    ).toThrow(/dividend pool cannot be negative/i);

    // Exceeds max bid limit rejected
    expect(() =>
      calculateBidMonth({
        scheme: scheme3L,
        monthNumber: 3,
        memberCount: 20,
        bidAmountPaise: 200_000 * 100,
        maxBidBps: 4500,
      }),
    ).toThrow(/maximum limit/i);

    // Decimal/fractional paise bid rejected (Req 11: strict whole-rupee bid amount)
    expect(() =>
      calculateBidMonth({
        scheme: scheme3L,
        monthNumber: 3,
        memberCount: 20,
        bidAmountPaise: 50_000 * 100 + 50,
      }),
    ).toThrow(/decimal bid values are not allowed/i);
  });

  it('formats business dates strictly in DD-MM-YYYY without UTC/IST day shift', () => {
    expect(formatDateDDMMYYYY('2026-12-01')).toBe('01-12-2026');
    expect(formatDateDDMMYYYY('2024-02-29')).toBe('29-02-2024');
    expect(formatDateDDMMYYYY('2026-04-05T18:30:00.000Z')).toBe('05-04-2026');
    expect(formatDateDDMMYYYY('2026-12-01 00:00:00')).toBe('01-12-2026');
    expect(formatDateDDMMYYYY('', '—')).toBe('—');
    expect(formatDateDDMMYYYY(null, '—')).toBe('—');
    expect(formatDateDDMMYYYY(new Date('invalid'), 'Invalid')).toBe('Invalid');
  });
});
