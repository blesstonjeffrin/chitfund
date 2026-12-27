/**
 * Shared Membership integer-rupee math, validation, and formatting helpers.
 *
 * Financial rules:
 * - Two different customers share 1 chit membership slot (1 capacity slot, 1 group member).
 * - First holder share percentage must be a whole integer 1..99.
 * - Second holder share percentage = 100 - firstPct (always sums to 100%).
 * - First holder rupee allocation uses Math.round(totalRupees * firstPct / 100).
 * - Second holder allocation = totalAmount - firstHolderAllocation (exact reconciliation).
 * - All resulting allocations preserve exact whole-rupee paise (% 100 === 0).
 */

export interface SplitAllocationResult {
  firstPct: number;
  secondPct: number;
  firstPaise: number;
  secondPaise: number;
  totalPaise: number;
}

export interface SharedMembershipValidationInput {
  isShared: boolean;
  primaryCustomerId: number | null;
  secondaryCustomerId: number | null;
  firstSharePctInput: string | number | null | undefined;
}

export function computeSecondSharePct(firstSharePct: number): number {
  return 100 - firstSharePct;
}

/**
 * Validates raw first-member share percentage input without silently coercing invalid values.
 */
export function parseValidFirstSharePct(
  raw: string | number | null | undefined,
): { ok: true; firstPct: number; secondPct: number } | { ok: false; error: string } {
  if (raw === null || raw === undefined || String(raw).trim() === '') {
    return {
      ok: false,
      error: 'Enter First Member Share percentage (whole number from 1 to 99).',
    };
  }
  const str = String(raw).trim();
  if (!/^-?\d+(\.\d+)?$/.test(str)) {
    return {
      ok: false,
      error: 'Share percentage must be a valid whole number between 1% and 99%.',
    };
  }
  const num = Number(str);
  if (!Number.isInteger(num)) {
    return {
      ok: false,
      error: 'Fractional share percentages are not allowed. Enter a whole number from 1 to 99.',
    };
  }
  if (num < 1 || num > 99) {
    return {
      ok: false,
      error: 'First Member Share must be between 1% and 99% so both members have a positive share.',
    };
  }
  return {
    ok: true,
    firstPct: num,
    secondPct: 100 - num,
  };
}

export function validateSharedMembershipInput(
  input: SharedMembershipValidationInput,
): { ok: true; firstPct: number; secondPct: number } | { ok: false; error: string } {
  if (!input.isShared) {
    return { ok: true, firstPct: 100, secondPct: 0 };
  }
  if (!input.primaryCustomerId) {
    return { ok: false, error: 'Select the first member holder first.' };
  }
  if (!input.secondaryCustomerId) {
    return { ok: false, error: 'Select the second member holder for Shared Membership.' };
  }
  if (input.secondaryCustomerId === input.primaryCustomerId) {
    return {
      ok: false,
      error: 'Second member holder must be a different customer from the first member holder.',
    };
  }
  return parseValidFirstSharePct(input.firstSharePctInput);
}

/**
 * Splits any whole-rupee integer-paise amount across two holders using:
 *   firstRupees = Math.round((totalRupees * firstPct) / 100)
 *   secondRupees = totalRupees - firstRupees
 * Guarantee: firstPaise + secondPaise === totalPaise, both % 100 === 0 when totalPaise % 100 === 0.
 */
export function splitAmountBySharePct(
  totalPaise: number,
  firstPct: number,
): SplitAllocationResult {
  if (!Number.isSafeInteger(totalPaise) || totalPaise < 0) {
    throw new Error('Total amount must be a non-negative integer in paise.');
  }
  if (!Number.isInteger(firstPct) || firstPct < 1 || firstPct > 99) {
    throw new Error('First member share percentage must be an integer between 1 and 99.');
  }
  const secondPct = 100 - firstPct;
  if (totalPaise === 0) {
    return { firstPct, secondPct, firstPaise: 0, secondPaise: 0, totalPaise: 0 };
  }
  if (totalPaise % 100 !== 0) {
    const firstPaise = Math.round((totalPaise * firstPct) / 100);
    return {
      firstPct,
      secondPct,
      firstPaise,
      secondPaise: totalPaise - firstPaise,
      totalPaise,
    };
  }
  const totalRupees = totalPaise / 100;
  const firstRupees = Math.round((totalRupees * firstPct) / 100);
  const secondRupees = totalRupees - firstRupees;
  return {
    firstPct,
    secondPct,
    firstPaise: firstRupees * 100,
    secondPaise: secondRupees * 100,
    totalPaise,
  };
}

/**
 * Computes how much a specific shared-membership holder can still owe / collect on a due,
 * capping individual share balance at the shared membership's remaining combined balance.
 */
export function computeHolderCollectibleBalancePaise(params: {
  parentInstallmentPaise: number;
  parentPaidPaise: number;
  holderAllocatedPaise: number;
  holderPaidPaise: number;
}): {
  parentOpenBalancePaise: number;
  holderShareBalancePaise: number;
  holderCollectiblePaise: number;
} {
  const parentOpenBalancePaise = Math.max(
    0,
    Math.round(params.parentInstallmentPaise) - Math.round(params.parentPaidPaise),
  );
  const holderShareBalancePaise = Math.max(
    0,
    Math.round(params.holderAllocatedPaise) - Math.round(params.holderPaidPaise),
  );
  const holderCollectiblePaise = Math.min(parentOpenBalancePaise, holderShareBalancePaise);
  return {
    parentOpenBalancePaise,
    holderShareBalancePaise,
    holderCollectiblePaise,
  };
}

export function formatSharedGroupName(
  groupName: string,
  isShared?: boolean | number | null,
): string {
  const clean = (groupName || '').trim();
  if (!isShared) return clean;
  if (/\(Shared Membership\)/i.test(clean)) return clean;
  return `${clean} (Shared Membership)`;
}

export function formatSharedMemberDisplayName(params: {
  primaryName: string;
  secondaryName?: string | null;
  primaryPct?: number | null;
  secondaryPct?: number | null;
  isShared?: boolean | number | null;
}): string {
  if (!params.isShared || !params.secondaryName) {
    return params.primaryName;
  }
  const p1 = params.primaryPct ?? 50;
  const p2 = params.secondaryPct ?? 100 - p1;
  return `${params.primaryName} (${p1}%) & ${params.secondaryName} (${p2}%)`;
}
