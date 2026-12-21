export interface IndirectCustomerEntry {
  id: string;
  indirectName: string;
  fullName: string;
  createdAt: string;
}

export function formatDirectIndirectName(directName: string, indirectName: string): string {
  const cleanDirect = directName.trim();
  let cleanIndirect = indirectName.trim();
  const prefix = `${cleanDirect.toLowerCase()}/`;
  if (cleanIndirect.toLowerCase().startsWith(prefix)) {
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
    const indirectName = String(rec.indirectName ?? '').trim();
    const fullName = String(rec.fullName ?? '').trim();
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
