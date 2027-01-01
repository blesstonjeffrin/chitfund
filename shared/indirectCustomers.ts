import { normalizeUppercaseText } from './textNormalization';

export interface IndirectCustomerEntry {
  id: string;
  indirectName: string;
  fullName: string;
  createdAt: string;
}

export function formatDirectIndirectName(directName: string, indirectName: string): string {
  const cleanDirect = normalizeUppercaseText(directName);
  let cleanIndirect = normalizeUppercaseText(indirectName);
  const prefix = `${cleanDirect}/`;
  if (cleanIndirect.startsWith(prefix)) {
    cleanIndirect = cleanIndirect.slice(prefix.length).trim();
  }
  if (!cleanIndirect) return cleanDirect;
  return `${cleanDirect}/${cleanIndirect}`;
}

export function parseIndirectCustomers(raw: unknown): IndirectCustomerEntry[] {
  let list: unknown = raw;
  if (typeof raw === 'string') {
    try {
      list = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(list)) return [];
  const result: IndirectCustomerEntry[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const id = String(rec.id ?? '').trim();
    const indirectName = normalizeUppercaseText(String(rec.indirectName ?? ''));
    const fullName = normalizeUppercaseText(String(rec.fullName ?? ''));
    if (!id || !indirectName || !fullName) continue;
    result.push({
      id,
      indirectName,
      fullName,
      createdAt: String(rec.createdAt ?? ''),
    });
  }
  return result;
}

/**
 * Extracts only the indirect customer's name from a stored composite slot holder label
 * (e.g. "SAROMIS/SARAN" -> "SARAN") without altering stored DB records.
 */
export function extractIndirectCustomerName(
  directName: string | null | undefined,
  slotHolderName: string | null | undefined,
): string | null {
  const rawSlot = normalizeUppercaseText(slotHolderName ?? '');
  if (!rawSlot) return null;
  const cleanDirect = normalizeUppercaseText(directName ?? '');
  if (cleanDirect) {
    const prefix = `${cleanDirect}/`;
    if (rawSlot.startsWith(prefix)) {
      const sub = rawSlot.slice(prefix.length).trim();
      return sub || null;
    }
    if (rawSlot === cleanDirect) return null;
  }
  const slashIdx = rawSlot.indexOf('/');
  if (slashIdx > 0 && slashIdx < rawSlot.length - 1) {
    const after = rawSlot.slice(slashIdx + 1).trim();
    return after || null;
  }
  return rawSlot;
}

/**
 * Resolves generalized display names for a primary customer header and individual
 * direct/indirect/shared membership rows. Never combines primary + indirect names
 * into the primary header and never hardcodes customer/membership identifiers.
 */
export function resolveFixedMembershipDisplay(member: {
  customer_name?: string | null;
  direct_customer_name?: string | null;
  slot_holder_name?: string | null;
  is_shared?: boolean | number | null;
  secondary_customer_name?: string | null;
  secondary_direct_customer_name?: string | null;
  secondary_slot_holder_name?: string | null;
}): {
  primaryCustomerName: string;
  memberDisplayName: string;
  isIndirect: boolean;
  indirectCustomerName: string | null;
} {
  const explicitDirect = normalizeUppercaseText(member.direct_customer_name ?? '');
  const rawCustomerName = normalizeUppercaseText(member.customer_name ?? '');
  const rawSlot = normalizeUppercaseText(member.slot_holder_name ?? '');

  let primaryCustomerName = explicitDirect;
  if (!primaryCustomerName) {
    if (rawSlot && rawSlot.includes('/')) {
      primaryCustomerName = rawSlot.split('/')[0].trim();
    } else if (rawCustomerName.includes('/')) {
      primaryCustomerName = rawCustomerName.split('/')[0].trim();
    } else {
      primaryCustomerName = rawCustomerName;
    }
  }

  const indirectCustomerName = extractIndirectCustomerName(
    primaryCustomerName,
    member.slot_holder_name ?? (rawCustomerName !== primaryCustomerName ? rawCustomerName : null),
  );
  const isIndirect = Boolean(indirectCustomerName);
  const primarySideDisplay = indirectCustomerName || primaryCustomerName;

  if (member.is_shared) {
    const secDirect = normalizeUppercaseText(
      member.secondary_direct_customer_name ?? member.secondary_customer_name ?? '',
    );
    const secIndirect = extractIndirectCustomerName(
      secDirect.includes('/') ? secDirect.split('/')[0].trim() : secDirect,
      member.secondary_slot_holder_name ?? member.secondary_customer_name ?? null,
    );
    const secSideDisplay =
      secIndirect ||
      (secDirect.includes('/') ? secDirect.split('/')[0].trim() : secDirect) ||
      normalizeUppercaseText(member.secondary_customer_name ?? '');
    return {
      primaryCustomerName,
      memberDisplayName: secSideDisplay ? `${primarySideDisplay} & ${secSideDisplay}` : primarySideDisplay,
      isIndirect,
      indirectCustomerName,
    };
  }

  return {
    primaryCustomerName,
    memberDisplayName: primarySideDisplay,
    isIndirect,
    indirectCustomerName,
  };
}
