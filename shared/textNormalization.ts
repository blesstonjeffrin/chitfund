/**
 * Uppercase normalization helpers for customer text fields.
 * Preserves spaces while typing in controlled inputs and trims before saving.
 */
export function toUppercaseInput(value: string): string {
  return value.toUpperCase();
}

export function normalizeUppercaseText(value: string | null | undefined): string {
  return String(value ?? '').trim().toUpperCase();
}

export function normalizeOptionalUppercaseText(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const normalized = String(value).trim().toUpperCase();
  return normalized.length > 0 ? normalized : null;
}
