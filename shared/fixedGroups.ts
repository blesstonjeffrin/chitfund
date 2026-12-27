import type { FixedPlanCode, FixedSeriesCode } from './types';

export const FIXED_CAPACITY = 20;
export const MIN_SUGGESTED_GROUPS = 20;

export function getMinimumPlanDuration(planCode?: FixedPlanCode | null): number {
  if (planCode === 'E25') return 25;
  return 20;
}

export function getMinimumPlanCapacity(planCode?: FixedPlanCode | null): number {
  if (planCode === 'E25') return 25;
  return 20;
}

export function parseFixedGroupNumber(groupName: string, series?: FixedSeriesCode): number {
  if (series && !groupName.startsWith(series)) return 0;
  const parsed = Number(groupName.replace(/^[A-Za-z]+/, ''));
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 0;
}

export function sortFixedGroupsNaturally<T extends { group_name: string }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => {
    const seriesA = a.group_name.replace(/\d+$/, '');
    const seriesB = b.group_name.replace(/\d+$/, '');
    if (seriesA !== seriesB) return seriesA.localeCompare(seriesB);
    return parseFixedGroupNumber(a.group_name) - parseFixedGroupNumber(b.group_name);
  });
}

export function unusedGroupName(series: FixedSeriesCode, names: string[]) {
  const used = new Set(names);
  let n = 1;
  while (used.has(series + n)) n++;
  return series + n;
}

// Suggest natural slots up to max(20, highestExisting + 1), while any positive groupNumber is allowed directly.
export function fixedGroupSlots(series: FixedSeriesCode, names: string[]) {
  const used = new Set(names);
  const highestExisting = Math.max(
    0,
    ...names.map((name) => parseFixedGroupNumber(name, series)),
  );
  const count = Math.max(MIN_SUGGESTED_GROUPS, highestExisting + 1);
  const slots = Array.from({ length: count }, (_, i) => series + (i + 1));
  if (slots.every((name) => used.has(name))) {
    slots.push(series + (count + 1));
  }
  return slots;
}
