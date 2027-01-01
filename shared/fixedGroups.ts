import type { FixedPlanCode, FixedSeriesCode } from './types';

export const FIXED_CAPACITY = 20;
export const FIXED_MIN_CAPACITY = 20;
export const MIN_SUGGESTED_GROUPS = 20;

export function getMinimumPlanDuration(planCode?: FixedPlanCode | null): number {
  if (planCode === 'E25') return 25;
  return 20;
}

export function getMinimumPlanCapacity(planCode?: FixedPlanCode | null): number {
  if (planCode === 'E25') return 25;
  return FIXED_MIN_CAPACITY;
}

export interface GroupCapacityEvaluation {
  minMembers: number;
  activeMembers: number;
  totalMembers: number;
  configuredCapacity: number;
  remainingToMinimum: number;
  remainingCapacity: number;
  hasMaximumLimit: false;
  minimumStatus: 'MINIMUM_MET' | 'BELOW_MINIMUM';
  minimumMet: boolean;
  eligibleForActivation: boolean;
  minimumProgressPct: number;
  capacityProgressPct: number;
}

/**
 * Evaluates membership requirement using actual membership record counts.
 * Minimum requirement never acts as a maximum limit.
 */
export function evaluateGroupMembershipCapacity(params: {
  minMembers: number;
  activeMembers: number;
  totalMembers: number;
  configuredCapacity?: number;
}): GroupCapacityEvaluation {
  const minMembers = Math.max(1, Number(params.minMembers) || FIXED_MIN_CAPACITY);
  const activeMembers = Math.max(0, Number(params.activeMembers) || 0);
  const totalMembers = Math.max(0, Number(params.totalMembers) || 0);
  const configuredCapacity = Math.max(minMembers, Number(params.configuredCapacity) || minMembers);
  const remainingToMinimum = Math.max(0, minMembers - activeMembers);
  const remainingCapacity = Math.max(0, configuredCapacity - totalMembers);
  const minimumMet = activeMembers >= minMembers;
  return {
    minMembers,
    activeMembers,
    totalMembers,
    configuredCapacity,
    remainingToMinimum,
    remainingCapacity,
    hasMaximumLimit: false,
    minimumStatus: minimumMet ? 'MINIMUM_MET' : 'BELOW_MINIMUM',
    minimumMet,
    eligibleForActivation: minimumMet,
    minimumProgressPct: Math.min(100, Math.round((activeMembers / minMembers) * 100)),
    capacityProgressPct: Math.min(100, Math.round((totalMembers / configuredCapacity) * 100)),
  };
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
