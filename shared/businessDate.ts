// Indian Standard Time (UTC+05:30) for local and hosted deployments.
export function businessNow(now = new Date()) {
  const iso = new Date(now.getTime() + 330 * 60000).toISOString();
  return { date: iso.slice(0, 10), time: iso.slice(11, 16) };
}

/**
 * Shifts a YYYY-MM string by N calendar months (e.g. '2026-12', -1 -> '2026-11').
 */
export function shiftYearMonth(yearMonth: string, deltaMonths: number): string {
  const [yStr, mStr] = yearMonth.split('-');
  const y = Number(yStr);
  const m = Number(mStr) - 1;
  if (!Number.isFinite(y) || !Number.isFinite(m)) return yearMonth;
  const total = y * 12 + m + deltaMonths;
  const targetYear = Math.floor(total / 12);
  const targetMonth = ((total % 12) + 12) % 12;
  return `${targetYear}-${String(targetMonth + 1).padStart(2, '0')}`;
}

/**
 * Formats any ISO date/timestamp string or Date into DD-MM-YYYY format.
 */
export function formatDateDDMMYYYY(
  value: string | Date | null | undefined,
  fallback = '-',
): string {
  if (value === null || value === undefined) return fallback;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return fallback;
    const ist = new Date(value.getTime() + 330 * 60000).toISOString().slice(0, 10);
    const [y, m, d] = ist.split('-');
    return `${d}-${m}-${y}`;
  }
  const raw = String(value).trim();
  if (!raw) return fallback;

  // Exact DD-MM-YYYY already
  if (/^\d{2}-\d{2}-\d{4}$/.test(raw)) return raw;
  // DD/MM/YYYY -> DD-MM-YYYY
  const slashDmy = raw.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
  if (slashDmy) return `${slashDmy[1]}-${slashDmy[2]}-${slashDmy[3]}`;

  // YYYY-MM-DD or timestamp starting with YYYY-MM-DD
  const isoMatch = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) return `${isoMatch[3]}-${isoMatch[2]}-${isoMatch[1]}`;

  const parsed = new Date(raw);
  if (!Number.isNaN(parsed.getTime())) {
    const ist = new Date(parsed.getTime() + 330 * 60000).toISOString().slice(0, 10);
    const [y, m, d] = ist.split('-');
    return `${d}-${m}-${y}`;
  }
  return raw;
}

/**
 * Formats timestamp into DD-MM-YYYY HH:mm (IST for UTC/ISO timestamps).
 */
export function formatDateTimeDDMMYYYY(
  value: string | Date | null | undefined,
  fallback = 'Not Available',
): string {
  if (value === null || value === undefined) return fallback;
  const raw = typeof value === 'string' ? value.trim() : '';
  if (typeof value === 'string' && !raw) return fallback;

  const d = value instanceof Date ? value : new Date(raw);
  if (!Number.isNaN(d.getTime())) {
    const ist = new Date(d.getTime() + 330 * 60000).toISOString();
    const [y, m, day] = ist.slice(0, 10).split('-');
    const time = ist.slice(11, 16);
    return `${day}-${m}-${y} ${time}`;
  }
  return formatDateDDMMYYYY(value, fallback);
}
