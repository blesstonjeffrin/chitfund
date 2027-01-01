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
 * Formats any ISO date/timestamp string or Date into DD/MM/YYYY format.
 * Preserves date-only values (YYYY-MM-DD, DD/MM/YYYY, DD-MM-YYYY) without timezone shifts.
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
    return `${d}/${m}/${y}`;
  }
  const raw = String(value).trim();
  if (!raw) return fallback;

  // Exact DD/MM/YYYY already
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(raw)) return raw;
  // DD-MM-YYYY -> DD/MM/YYYY
  const dashDmy = raw.match(/^(\d{2})-(\d{2})-(\d{4})$/);
  if (dashDmy) return `${dashDmy[1]}/${dashDmy[2]}/${dashDmy[3]}`;

  // YYYY-MM-DD or timestamp starting with YYYY-MM-DD
  const isoMatch = raw.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (isoMatch) return `${isoMatch[3]}/${isoMatch[2]}/${isoMatch[1]}`;

  const parsed = new Date(raw);
  if (!Number.isNaN(parsed.getTime())) {
    const ist = new Date(parsed.getTime() + 330 * 60000).toISOString().slice(0, 10);
    const [y, m, d] = ist.split('-');
    return `${d}/${m}/${y}`;
  }
  return raw;
}

/**
 * Formats timestamp into DD/MM/YYYY HH:mm (IST for UTC/ISO timestamps).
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
    return `${day}/${m}/${y} ${time}`;
  }
  return formatDateDDMMYYYY(value, fallback);
}

/**
 * Parses DD/MM/YYYY, D/M/YYYY, DD-MM-YYYY, or YYYY-MM-DD cleanly into ISO YYYY-MM-DD.
 * Prevents month/day confusion and rejects invalid calendar dates without timezone drift.
 */
export function parseDateToIso(value: string | null | undefined): string | null {
  if (!value) return null;
  const raw = String(value).trim();
  if (!raw) return null;
  const isoMatch = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (isoMatch) {
    const y = Number(isoMatch[1]);
    const m = Number(isoMatch[2]);
    const d = Number(isoMatch[3]);
    const probe = new Date(Date.UTC(y, m - 1, d));
    if (probe.getUTCFullYear() !== y || probe.getUTCMonth() !== m - 1 || probe.getUTCDate() !== d) {
      return null;
    }
    return raw;
  }
  const dmy = raw.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  if (!dmy) return null;
  const day = Number(dmy[1]);
  const month = Number(dmy[2]);
  const year = Number(dmy[3]);
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return null;
  }
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

/**
 * Normalizes typed numeric/slash date input smoothly toward DD/MM/YYYY without timezone shifts.
 */
export function normalizeTypedDDMMYYYY(raw: string): string {
  const digitsOnly = raw.replace(/\D/g, '');
  if (/^\d{8}$/.test(raw.trim()) && !raw.includes('/') && !raw.includes('-')) {
    return `${digitsOnly.slice(0, 2)}/${digitsOnly.slice(2, 4)}/${digitsOnly.slice(4, 8)}`;
  }
  return raw.replace(/[^\d/-]/g, '').replace(/-/g, '/').slice(0, 10);
}
