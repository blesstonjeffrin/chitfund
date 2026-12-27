import type { FixedScheduleRow, FixedSeries, FixedSeriesCode } from './types';

/**
 * Exact Fixed Chit Series Definitions (V1.1 Specification - Page 1)
 * All values in integer paise (INR * 100).
 */
export const FIXED_SERIES_DATA: FixedSeries[] = [
  {
    id: 1,
    seriesCode: 'A',
    name: 'Series A (₹1 Lakh)',
    chitValuePaise: 100_000 * 100,
    payoutPaise: 96_000 * 100,
    companyCutPaise: 4_000 * 100,
    durationMonths: 20,
    multiplierFromA: 1,
  },
  {
    id: 2,
    seriesCode: 'B',
    name: 'Series B (₹2 Lakh)',
    chitValuePaise: 200_000 * 100,
    payoutPaise: 192_000 * 100,
    companyCutPaise: 8_000 * 100,
    durationMonths: 20,
    multiplierFromA: 2,
  },
  {
    id: 3,
    seriesCode: 'C',
    name: 'Series C (₹5 Lakh)',
    chitValuePaise: 500_000 * 100,
    payoutPaise: 480_000 * 100,
    companyCutPaise: 20_000 * 100,
    durationMonths: 20,
    multiplierFromA: 5,
  },
  {
    id: 4,
    seriesCode: 'D',
    name: 'Series D (₹10 Lakh)',
    chitValuePaise: 1_000_000 * 100,
    payoutPaise: 960_000 * 100,
    companyCutPaise: 40_000 * 100,
    durationMonths: 20,
    multiplierFromA: 10,
  },
];

/**
 * Exact Series A monthly amounts in INR from Specification V1.1 Page 2.
 * [monthNumber, beforeInr, afterInr]
 */
const SERIES_A_INR_TABLE: ReadonlyArray<[number, number, number]> = [
  [1, 5000, 5000],
  [2, 4950, 6000],
  [3, 4890, 6000],
  [4, 4830, 6000],
  [5, 4750, 6000],
  [6, 4670, 6000],
  [7, 4580, 6000],
  [8, 4465, 6000],
  [9, 4335, 6000],
  [10, 4180, 6000],
  [11, 4000, 6000],
  [12, 3900, 5900],
  [13, 3770, 5820],
  [14, 3570, 5770],
  [15, 3440, 5670],
  [16, 3320, 5560],
  [17, 3160, 5460],
  [18, 2750, 5400],
  [19, 2300, 5300],
  [20, 2150, 5150],
];

/**
 * Explicit 80-row Fixed Chit schedule (4 series x 20 months) in integer paise.
 * Stored explicitly for all four series as required by Specification V1.1 Page 2.
 */
export const FIXED_SCHEDULE_DATA: FixedScheduleRow[] = [
  // Series A (x1)
  ...SERIES_A_INR_TABLE.map(([monthNumber, beforeInr, afterInr]) => ({
    seriesCode: 'A' as FixedSeriesCode,
    monthNumber,
    beforeAmountPaise: beforeInr * 100,
    afterAmountPaise: afterInr * 100,
  })),
  // Series B (x2)
  ...[
    [1, 10000, 10000],
    [2, 9900, 12000],
    [3, 9780, 12000],
    [4, 9660, 12000],
    [5, 9500, 12000],
    [6, 9340, 12000],
    [7, 9160, 12000],
    [8, 8930, 12000],
    [9, 8670, 12000],
    [10, 8360, 12000],
    [11, 8000, 12000],
    [12, 7800, 11800],
    [13, 7540, 11640],
    [14, 7140, 11540],
    [15, 6880, 11340],
    [16, 6640, 11120],
    [17, 6320, 10920],
    [18, 5500, 10800],
    [19, 4600, 10600],
    [20, 4300, 10300],
  ].map(([monthNumber, beforeInr, afterInr]) => ({
    seriesCode: 'B' as FixedSeriesCode,
    monthNumber,
    beforeAmountPaise: beforeInr * 100,
    afterAmountPaise: afterInr * 100,
  })),
  // Series C (x5)
  ...[
    [1, 25000, 25000],
    [2, 24750, 30000],
    [3, 24450, 30000],
    [4, 24150, 30000],
    [5, 23750, 30000],
    [6, 23350, 30000],
    [7, 22900, 30000],
    [8, 22325, 30000],
    [9, 21675, 30000],
    [10, 20900, 30000],
    [11, 20000, 30000],
    [12, 19500, 29500],
    [13, 18850, 29100],
    [14, 17850, 28850],
    [15, 17200, 28350],
    [16, 16600, 27800],
    [17, 15800, 27300],
    [18, 13750, 27000],
    [19, 11500, 26500],
    [20, 10750, 25750],
  ].map(([monthNumber, beforeInr, afterInr]) => ({
    seriesCode: 'C' as FixedSeriesCode,
    monthNumber,
    beforeAmountPaise: beforeInr * 100,
    afterAmountPaise: afterInr * 100,
  })),
  // Series D (x10)
  ...[
    [1, 50000, 50000],
    [2, 49500, 60000],
    [3, 48900, 60000],
    [4, 48300, 60000],
    [5, 47500, 60000],
    [6, 46700, 60000],
    [7, 45800, 60000],
    [8, 44650, 60000],
    [9, 43350, 60000],
    [10, 41800, 60000],
    [11, 40000, 60000],
    [12, 39000, 59000],
    [13, 37700, 58200],
    [14, 35700, 57700],
    [15, 34400, 56700],
    [16, 33200, 55600],
    [17, 31600, 54600],
    [18, 27500, 54000],
    [19, 23000, 53000],
    [20, 21500, 51500],
  ].map(([monthNumber, beforeInr, afterInr]) => ({
    seriesCode: 'D' as FixedSeriesCode,
    monthNumber,
    beforeAmountPaise: beforeInr * 100,
    afterAmountPaise: afterInr * 100,
  })),
];

export interface FixedEPlanScheduleRow {
  monthNumber: number;
  beforeAmountPaise: number;
  afterAmountPaise: number;
  payoutAmountPaise: number;
  isExtension?: boolean;
  notes?: string | null;
}

export interface FixedEPlanDefinition {
  planCode: 'E20' | 'E25';
  seriesCode: 'E';
  label: string;
  title: string;
  chitValuePaise: number;
  minDurationMonths: number;
  minMemberCapacity: number;
  monthlyInstallmentPaise: number;
  payoutLabel: 'Sum Assured' | 'Bid Amount';
  scheduleRuleNote: string;
  datesInfo?: {
    lotteryDay: number;
    collectionWindow: string;
    paymentDay: number;
  };
  initialSchedule: FixedEPlanScheduleRow[];
}

export const FIXED_E_SERIES_META: FixedSeries = {
  id: 5,
  seriesCode: 'E',
  name: 'Series E (₹5 Lakh Expandable)',
  chitValuePaise: 500_000 * 100,
  payoutPaise: 500_000 * 100,
  companyCutPaise: 0,
  durationMonths: 20,
  multiplierFromA: 5,
};

/**
 * E-20 initial 20-month schedule (₹5,00,000 Chit, ₹21,000/month premium, Total initial premium ₹4,20,000).
 * Dates: Lottery 6th | Premium collection 1st–15th | Sum-assured payment 16th.
 */
const E20_INITIAL_SUM_ASSURED_INR: ReadonlyArray<number> = [
  320_000, // Month 1
  320_000, // Month 2
  325_000, // Month 3
  330_000, // Month 4
  330_000, // Month 5
  335_000, // Month 6
  340_000, // Month 7
  345_000, // Month 8
  350_000, // Month 9
  360_000, // Month 10
  370_000, // Month 11
  380_000, // Month 12
  390_000, // Month 13
  400_000, // Month 14
  420_000, // Month 15
  440_000, // Month 16
  460_000, // Month 17
  480_000, // Month 18
  490_000, // Month 19
  500_000, // Month 20
];

/**
 * E-25 initial 25-month schedule (₹5,00,000 Chit, ₹16,000/month Before & After lift).
 */
const E25_INITIAL_BID_AMOUNT_INR: ReadonlyArray<number> = [
  310_000, // Month 1
  312_000, // Month 2
  314_000, // Month 3
  317_000, // Month 4
  320_000, // Month 5
  324_000, // Month 6
  328_000, // Month 7
  333_000, // Month 8
  338_000, // Month 9
  345_000, // Month 10
  352_000, // Month 11
  359_000, // Month 12
  366_000, // Month 13
  374_000, // Month 14
  382_000, // Month 15
  390_000, // Month 16
  398_000, // Month 17
  406_000, // Month 18
  413_000, // Month 19
  423_000, // Month 20
  433_000, // Month 21
  444_000, // Month 22
  460_000, // Month 23
  475_000, // Month 24
  500_000, // Month 25
];

export const FIXED_E_PLANS: Record<'E20' | 'E25', FixedEPlanDefinition> = {
  E20: {
    planCode: 'E20',
    seriesCode: 'E',
    label: 'E-20',
    title: 'E-20 — Minimum 20 Months / 20 Members',
    chitValuePaise: 500_000 * 100,
    minDurationMonths: 20,
    minMemberCapacity: 20,
    monthlyInstallmentPaise: 21_000 * 100,
    payoutLabel: 'Sum Assured',
    scheduleRuleNote:
      'Monthly premium ₹21,000 (initial 20 months = ₹4,20,000). Additional months require explicit schedule configuration.',
    datesInfo: {
      lotteryDay: 6,
      collectionWindow: '1st–15th',
      paymentDay: 16,
    },
    initialSchedule: E20_INITIAL_SUM_ASSURED_INR.map((sumAssuredInr, idx) => ({
      monthNumber: idx + 1,
      beforeAmountPaise: 21_000 * 100,
      afterAmountPaise: 21_000 * 100,
      payoutAmountPaise: sumAssuredInr * 100,
      isExtension: false,
    })),
  },
  E25: {
    planCode: 'E25',
    seriesCode: 'E',
    label: 'E-25',
    title: 'E-25 — Minimum 25 Months / 25 Members',
    chitValuePaise: 500_000 * 100,
    minDurationMonths: 25,
    minMemberCapacity: 25,
    monthlyInstallmentPaise: 16_000 * 100,
    payoutLabel: 'Bid Amount',
    scheduleRuleNote:
      'Monthly contribution ₹16,000 before & after lift across initial 25 months. Additional months require explicit schedule configuration.',
    initialSchedule: E25_INITIAL_BID_AMOUNT_INR.map((bidInr, idx) => ({
      monthNumber: idx + 1,
      beforeAmountPaise: 16_000 * 100,
      afterAmountPaise: 16_000 * 100,
      payoutAmountPaise: bidInr * 100,
      isExtension: false,
    })),
  },
};

export const FIXED_E_PLAN_LIST: FixedEPlanDefinition[] = [FIXED_E_PLANS.E20, FIXED_E_PLANS.E25];
