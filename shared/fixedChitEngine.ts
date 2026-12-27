import { assertSafeIntegerPaise } from './money';
import {
  FIXED_E_PLANS,
  FIXED_E_SERIES_META,
  FIXED_SCHEDULE_DATA,
  FIXED_SERIES_DATA,
} from './fixedChitData';
import type { FixedPlanCode, FixedScheduleRow, FixedSeries, FixedSeriesCode } from './types';

export interface FixedMonthCalculation {
  monthNumber: number;
  installmentType: 'BEFORE' | 'AFTER';
  installmentPaise: number;
  isWithdrawalMonth: boolean;
  isCompanyReservedMonth: boolean;
  payoutInThisMonthPaise: number;
}

export interface FixedRegistrationPreview {
  series: FixedSeries;
  planCode?: FixedPlanCode;
  durationMonths: number;
  withdrawalMonth: number | null;
  payoutPaise: number;
  totalPayablePaise: number;
  netPositionPaise: number;
  schedule: FixedMonthCalculation[];
}

export function getFixedSeries(seriesCode: FixedSeriesCode): FixedSeries {
  if (seriesCode === 'E') {
    return FIXED_E_SERIES_META;
  }
  const found = FIXED_SERIES_DATA.find((s) => s.seriesCode === seriesCode);
  if (!found) {
    throw new Error(`Unknown Fixed Chit series: ${seriesCode}`);
  }
  return found;
}

export function validateWithdrawalMonth(
  withdrawalMonth: number | null,
  maxMonths = 20,
): void {
  if (withdrawalMonth === null) return;
  if (!Number.isInteger(withdrawalMonth) || withdrawalMonth < 2 || withdrawalMonth > maxMonths) {
    throw new Error(
      `Withdrawal month must be an integer between 2 and ${maxMonths}. Month 1 is reserved for the company.`,
    );
  }
}

/**
 * Core Fixed Chit calculation rule (Specification V1.1 Page 1, extended cleanly to Series E plans):
 * Monthly due = Before[series, month] if withdrawalMonth is not yet assigned or month < withdrawalMonth;
 * otherwise After[series, month].
 */
export function calculateFixedMonthlyDuePaise(
  seriesCode: FixedSeriesCode,
  monthNumber: number,
  withdrawalMonth: number | null,
  scheduleSource: FixedScheduleRow[] = FIXED_SCHEDULE_DATA,
  maxMonths = 20,
): { installmentType: 'BEFORE' | 'AFTER'; installmentPaise: number; payoutAmountPaise?: number } {
  if (!Number.isInteger(monthNumber) || monthNumber < 1 || monthNumber > maxMonths) {
    throw new Error(`Month number must be between 1 and ${maxMonths}, got ${monthNumber}`);
  }
  validateWithdrawalMonth(withdrawalMonth, maxMonths);

  const row = scheduleSource.find(
    (item) => item.seriesCode === seriesCode && item.monthNumber === monthNumber,
  );
  if (!row) {
    throw new Error(
      `Missing schedule entry for Series ${seriesCode}, Month ${monthNumber}. Configure the extension month schedule explicitly before use.`,
    );
  }

  const isBefore = withdrawalMonth === null || monthNumber < withdrawalMonth;
  const installmentPaise = isBefore ? row.beforeAmountPaise : row.afterAmountPaise;
  assertSafeIntegerPaise(installmentPaise, `FixedDue(${seriesCode}, M${monthNumber})`);
  if (row.payoutAmountPaise !== undefined) {
    assertSafeIntegerPaise(row.payoutAmountPaise, `FixedPayout(${seriesCode}, M${monthNumber})`);
  }

  return {
    installmentType: isBefore ? 'BEFORE' : 'AFTER',
    installmentPaise,
    payoutAmountPaise: row.payoutAmountPaise,
  };
}

/**
 * Generates the complete month-by-month preview and totals for a Fixed Chit customer registration.
 */
export function generateFixedRegistrationPreview(
  seriesCode: FixedSeriesCode,
  withdrawalMonth: number | null = null,
  scheduleSource: FixedScheduleRow[] = FIXED_SCHEDULE_DATA,
  options?: { durationMonths?: number; planCode?: FixedPlanCode },
): FixedRegistrationPreview {
  const baseSeries = getFixedSeries(seriesCode);
  const planCode =
    options?.planCode ?? (seriesCode === 'E' ? 'E20' : 'STANDARD_20');
  const minMonths =
    planCode === 'E25'
      ? FIXED_E_PLANS.E25.minDurationMonths
      : planCode === 'E20'
        ? FIXED_E_PLANS.E20.minDurationMonths
        : baseSeries.durationMonths;
  const durationMonths = options?.durationMonths ?? minMonths;

  if (!Number.isInteger(durationMonths) || durationMonths < minMonths) {
    throw new Error(`Duration must be at least ${minMonths} months for ${planCode}.`);
  }

  validateWithdrawalMonth(withdrawalMonth, durationMonths);

  const schedule: FixedMonthCalculation[] = [];
  let totalPayablePaise = 0;
  let resolvedPayoutPaise = seriesCode === 'E' ? 0 : baseSeries.payoutPaise;

  for (let month = 1; month <= durationMonths; month += 1) {
    const { installmentType, installmentPaise, payoutAmountPaise } = calculateFixedMonthlyDuePaise(
      seriesCode,
      month,
      withdrawalMonth,
      scheduleSource,
      durationMonths,
    );
    const isWithdrawalMonth = withdrawalMonth !== null && month === withdrawalMonth;
    const isCompanyReservedMonth = month === 1;
    const payoutForMonth =
      seriesCode === 'E'
        ? payoutAmountPaise ?? 0
        : baseSeries.payoutPaise;
    if (isWithdrawalMonth) {
      resolvedPayoutPaise = payoutForMonth;
    }
    const payoutInThisMonthPaise = isWithdrawalMonth ? payoutForMonth : 0;

    totalPayablePaise += installmentPaise;
    assertSafeIntegerPaise(totalPayablePaise, 'totalPayablePaise');

    schedule.push({
      monthNumber: month,
      installmentType,
      installmentPaise,
      isWithdrawalMonth,
      isCompanyReservedMonth,
      payoutInThisMonthPaise,
    });
  }

  const netPositionPaise = resolvedPayoutPaise - totalPayablePaise;

  return {
    series: {
      ...baseSeries,
      durationMonths,
      payoutPaise: resolvedPayoutPaise > 0 ? resolvedPayoutPaise : baseSeries.payoutPaise,
    },
    planCode,
    durationMonths,
    withdrawalMonth,
    payoutPaise: resolvedPayoutPaise,
    totalPayablePaise,
    netPositionPaise,
    schedule,
  };
}

/**
 * Validates multiplier consistency across all 80 rows:
 * Series B = A * 2, Series C = A * 5, Series D = A * 10.
 */
export function validateSeriesMultiplierConsistency(
  scheduleSource: FixedScheduleRow[] = FIXED_SCHEDULE_DATA,
): { valid: boolean; errors: string[] } {
  const errors: string[] = [];
  if (scheduleSource.length !== 80) {
    errors.push(`Expected 80 schedule rows, found ${scheduleSource.length}`);
  }

  const mapBySeriesMonth = new Map<string, FixedScheduleRow>();
  for (const row of scheduleSource) {
    mapBySeriesMonth.set(`${row.seriesCode}-${row.monthNumber}`, row);
  }

  const multipliers: Record<Exclude<FixedSeriesCode, 'A' | 'E'>, number> = {
    B: 2,
    C: 5,
    D: 10,
  };

  for (let month = 1; month <= 20; month += 1) {
    const rowA = mapBySeriesMonth.get(`A-${month}`);
    if (!rowA) {
      errors.push(`Missing Series A Month ${month}`);
      continue;
    }
    for (const [seriesCode, mult] of Object.entries(multipliers) as Array<
      [Exclude<FixedSeriesCode, 'A' | 'E'>, number]
    >) {
      const target = mapBySeriesMonth.get(`${seriesCode}-${month}`);
      if (!target) {
        errors.push(`Missing Series ${seriesCode} Month ${month}`);
        continue;
      }
      if (target.beforeAmountPaise !== rowA.beforeAmountPaise * mult) {
        errors.push(
          `Series ${seriesCode} Month ${month} Before mismatch: expected ${rowA.beforeAmountPaise * mult}, got ${target.beforeAmountPaise}`,
        );
      }
      if (target.afterAmountPaise !== rowA.afterAmountPaise * mult) {
        errors.push(
          `Series ${seriesCode} Month ${month} After mismatch: expected ${rowA.afterAmountPaise * mult}, got ${target.afterAmountPaise}`,
        );
      }
    }
  }

  return { valid: errors.length === 0, errors };
}

/**
 * Adds N calendar months to an ISO YYYY-MM-DD date string safely (preserving day of month where valid).
 */
export function addMonthsIsoDate(startDateIso: string, monthsToAdd: number): string {
  const [yearStr, monthStr, dayStr] = startDateIso.split('-');
  const year = Number(yearStr);
  const monthIndex = Number(monthStr) - 1;
  const day = Number(dayStr);

  const targetMonthTotal = year * 12 + monthIndex + monthsToAdd;
  const targetYear = Math.floor(targetMonthTotal / 12);
  const targetMonth = targetMonthTotal % 12;

  const lastDayOfTargetMonth = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  const clampedDay = Math.min(day, lastDayOfTargetMonth);

  return `${targetYear}-${String(targetMonth + 1).padStart(2, '0')}-${String(clampedDay).padStart(2, '0')}`;
}

/**
 * Monthly chit installment due dates fall on the 15th of each schedule month.
 */
export function computeMonthlyDueDate15th(startDateIso: string, monthNumber: number): string {
  const targetMonthIso = addMonthsIsoDate(startDateIso, monthNumber - 1);
  return `${targetMonthIso.slice(0, 7)}-15`;
}
