import { assertSafeIntegerPaise } from './money';
import { FIXED_SCHEDULE_DATA, FIXED_SERIES_DATA } from './fixedChitData';
import type { FixedScheduleRow, FixedSeries, FixedSeriesCode } from './types';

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
  withdrawalMonth: number | null;
  payoutPaise: number;
  totalPayablePaise: number;
  netPositionPaise: number;
  schedule: FixedMonthCalculation[];
}

export function getFixedSeries(seriesCode: FixedSeriesCode): FixedSeries {
  const found = FIXED_SERIES_DATA.find((s) => s.seriesCode === seriesCode);
  if (!found) {
    throw new Error(`Unknown Fixed Chit series: ${seriesCode}`);
  }
  return found;
}

export function validateWithdrawalMonth(withdrawalMonth: number | null): void {
  if (withdrawalMonth === null) return;
  if (!Number.isInteger(withdrawalMonth) || withdrawalMonth < 2 || withdrawalMonth > 20) {
    throw new Error(
      'Withdrawal month must be an integer between 2 and 20. Month 1 is reserved for the company.',
    );
  }
}

/**
 * Core Fixed Chit calculation rule (Specification V1.1 Page 1):
 * Monthly due = Before[series, month] if withdrawalMonth is not yet assigned or month < withdrawalMonth;
 * otherwise After[series, month].
 */
export function calculateFixedMonthlyDuePaise(
  seriesCode: FixedSeriesCode,
  monthNumber: number,
  withdrawalMonth: number | null,
  scheduleSource: FixedScheduleRow[] = FIXED_SCHEDULE_DATA,
): { installmentType: 'BEFORE' | 'AFTER'; installmentPaise: number } {
  if (!Number.isInteger(monthNumber) || monthNumber < 1 || monthNumber > 20) {
    throw new Error(`Month number must be between 1 and 20, got ${monthNumber}`);
  }
  validateWithdrawalMonth(withdrawalMonth);

  const row = scheduleSource.find(
    (item) => item.seriesCode === seriesCode && item.monthNumber === monthNumber,
  );
  if (!row) {
    throw new Error(`Missing schedule entry for Series ${seriesCode}, Month ${monthNumber}`);
  }

  const isBefore = withdrawalMonth === null || monthNumber < withdrawalMonth;
  const installmentPaise = isBefore ? row.beforeAmountPaise : row.afterAmountPaise;
  assertSafeIntegerPaise(installmentPaise, `FixedDue(${seriesCode}, M${monthNumber})`);

  return {
    installmentType: isBefore ? 'BEFORE' : 'AFTER',
    installmentPaise,
  };
}

/**
 * Generates the complete 20-month preview and totals for a Fixed Chit customer registration.
 */
export function generateFixedRegistrationPreview(
  seriesCode: FixedSeriesCode,
  withdrawalMonth: number | null = null,
  scheduleSource: FixedScheduleRow[] = FIXED_SCHEDULE_DATA,
): FixedRegistrationPreview {
  validateWithdrawalMonth(withdrawalMonth);
  const series = getFixedSeries(seriesCode);

  const schedule: FixedMonthCalculation[] = [];
  let totalPayablePaise = 0;

  for (let month = 1; month <= series.durationMonths; month += 1) {
    const { installmentType, installmentPaise } = calculateFixedMonthlyDuePaise(
      seriesCode,
      month,
      withdrawalMonth,
      scheduleSource,
    );
    const isWithdrawalMonth = withdrawalMonth !== null && month === withdrawalMonth;
    const isCompanyReservedMonth = month === 1;
    const payoutInThisMonthPaise = isWithdrawalMonth ? series.payoutPaise : 0;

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

  const netPositionPaise = series.payoutPaise - totalPayablePaise;

  return {
    series,
    withdrawalMonth,
    payoutPaise: series.payoutPaise,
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

  const multipliers: Record<Exclude<FixedSeriesCode, 'A'>, number> = {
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
      [Exclude<FixedSeriesCode, 'A'>, number]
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
