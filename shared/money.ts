/**
 * Pure integer paise arithmetic & Indian currency formatting.
 * NEVER uses floating-point arithmetic for monetary calculations.
 * 1 INR = 100 paise.
 */

export type RoundingPolicy = 'FLOOR' | 'ROUND_HALF_UP' | 'CEIL';

export function assertSafeIntegerPaise(value: number, label = 'amount'): number {
  if (!Number.isInteger(value) || !Number.isSafeInteger(value)) {
    throw new Error(`Invalid monetary integer paise for ${label}: ${value}`);
  }
  return value;
}

/**
 * Converts a rupee input (number or string like "1000.50") to integer paise without float drift.
 */
export function rupeesToPaise(rupees: number | string): number {
  if (typeof rupees === 'number') {
    if (!Number.isFinite(rupees)) {
      throw new Error(`Invalid rupee amount: ${rupees}`);
    }
    return rupeesToPaise(rupees.toFixed(2));
  }
  const cleaned = rupees.trim().replace(/,/g, '').replace(/^₹\s*/, '');
  if (!/^-?\d+(\.\d{1,2})?$/.test(cleaned)) {
    throw new Error(`Invalid rupee string format: "${rupees}"`);
  }
  const negative = cleaned.startsWith('-');
  const unsigned = negative ? cleaned.slice(1) : cleaned;
  const [wholePart, fracPart = ''] = unsigned.split('.');
  const paddedFrac = (fracPart + '00').slice(0, 2);
  const totalPaise = Number(wholePart) * 100 + Number(paddedFrac);
  const signed = negative ? -totalPaise : totalPaise;
  return assertSafeIntegerPaise(signed, 'rupeesToPaise');
}

/**
 * Converts integer paise to exact decimal string (e.g. 9600000 -> "96000.00").
 */
export function paiseToDecimalString(paise: number): string {
  assertSafeIntegerPaise(paise, 'paiseToDecimalString');
  const negative = paise < 0;
  const abs = Math.abs(paise);
  const whole = Math.floor(abs / 100);
  const frac = abs % 100;
  return `${negative ? '-' : ''}${whole}.${String(frac).padStart(2, '0')}`;
}

/**
 * Formats integer paise in Indian numbering system (₹1,00,000 or ₹1,00,000.50).
 * Omits .00 when exact whole rupees unless alwaysShowPaise is true.
 */
export function formatINR(
  paise: number,
  options: { alwaysShowPaise?: boolean; showSign?: boolean } = {},
): string {
  assertSafeIntegerPaise(paise, 'formatINR');
  const { alwaysShowPaise = false, showSign = false } = options;
  const negative = paise < 0;
  const abs = Math.abs(paise);
  const wholeRupees = Math.floor(abs / 100);
  const remPaise = abs % 100;

  const formattedWhole = formatIndianInteger(wholeRupees);
  const signPrefix = negative ? '-' : showSign && paise > 0 ? '+' : '';

  if (remPaise === 0 && !alwaysShowPaise) {
    return `${signPrefix}₹${formattedWhole}`;
  }
  return `${signPrefix}₹${formattedWhole}.${String(remPaise).padStart(2, '0')}`;
}

/**
 * Formats a non-negative integer in Indian comma grouping (1,00,000).
 */
export function formatIndianInteger(n: number): string {
  const s = String(Math.trunc(Math.abs(n)));
  if (s.length <= 3) return s;
  const lastThree = s.slice(-3);
  const rest = s.slice(0, -3);
  const groupedRest = rest.replace(/\B(?=(\d{2})+(?!\d))/g, ',');
  return `${groupedRest},${lastThree}`;
}

/**
 * Calculates percentage of integer paise using basis points (1% = 100 bps, 3% = 300 bps, 4% = 400 bps).
 */
export function applyBasisPoints(
  amountPaise: number,
  basisPoints: number,
  rounding: RoundingPolicy = 'ROUND_HALF_UP',
): number {
  assertSafeIntegerPaise(amountPaise, 'applyBasisPoints.amount');
  assertSafeIntegerPaise(basisPoints, 'applyBasisPoints.bps');
  const numerator = BigInt(amountPaise) * BigInt(basisPoints);
  return Number(divideBigIntWithRounding(numerator, 10000n, rounding));
}

/**
 * Rounds an integer paise amount UP to the next whole rupee (multiple of 100 paise)
 * when any fractional paise remainder exists (e.g. 1654025 -> 1654100, i.e. ₹16,540.25 -> ₹16,541).
 */
export function ceilPaiseToWholeRupee(paise: number): number {
  assertSafeIntegerPaise(paise, 'ceilPaiseToWholeRupee');
  const rem = paise % 100;
  if (rem === 0) return paise;
  return rem > 0 ? paise + (100 - rem) : paise - rem;
}

/**
 * Divides integer paise by a positive integer divisor using a deterministic rounding policy.
 */
export function dividePaise(
  amountPaise: number,
  divisor: number,
  rounding: RoundingPolicy = 'FLOOR',
): number {
  assertSafeIntegerPaise(amountPaise, 'dividePaise.amount');
  if (!Number.isInteger(divisor) || divisor <= 0) {
    throw new Error(`Divisor must be a positive integer, got ${divisor}`);
  }
  return Number(divideBigIntWithRounding(BigInt(amountPaise), BigInt(divisor), rounding));
}

/**
 * Divides dividend by divisor (both BigInt, divisor > 0) with exact integer rounding.
 * Note: For exact rupee-level rounding (multiples of 100 paise) vs paise-level rounding,
 * dividePaise operates at integer paise precision (1 paisa).
 */
function divideBigIntWithRounding(
  numerator: bigint,
  divisor: bigint,
  rounding: RoundingPolicy,
): bigint {
  if (divisor <= 0n) throw new Error('Divisor must be positive');
  const negative = numerator < 0n;
  const absNum = negative ? -numerator : numerator;
  const quotient = absNum / divisor;
  const remainder = absNum % divisor;

  if (remainder === 0n) {
    return negative ? -quotient : quotient;
  }

  let absResult = quotient;
  if (rounding === 'CEIL') {
    absResult = negative ? quotient : quotient + 1n;
  } else if (rounding === 'FLOOR') {
    absResult = negative ? quotient + 1n : quotient;
  } else if (rounding === 'ROUND_HALF_UP') {
    if (remainder * 2n >= divisor) {
      absResult = quotient + 1n;
    }
  }
  return negative ? -absResult : absResult;
}
