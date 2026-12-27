import { useEffect, useState } from 'react';
import { CheckCircle2, UserPlus } from 'lucide-react';
import type { IndirectCustomerEntry } from '@shared/indirectCustomers';
import { api } from '@/lib/api';
import { t } from '@/lib/language';
import { ErrorBanner } from '@/components/ui/Primitives';

export type MemberPickerCustomer = {
  id: number;
  customer_code: string;
  full_name: string;
  mobile: string;
  has_direct_slot?: boolean;
  direct_slot_count?: number;
  indirect_customers?: IndirectCustomerEntry[];
};

export function MemberPicker({
  kind,
  groupId,
  selected,
  selectedCustomer,
  excludeCustomerId,
  onSelect,
  onSelectCustomer,
}: {
  kind: 'fixed' | 'bid';
  groupId: string;
  selected: number | null;
  selectedCustomer?: MemberPickerCustomer | null;
  excludeCustomerId?: number | null;
  onSelect: (id: number | null, customer?: MemberPickerCustomer | null) => void;
  onSelectCustomer?: (customer: MemberPickerCustomer | null) => void;
}) {
  const [customers, setCustomers] = useState<MemberPickerCustomer[]>();
  const [search, setSearch] = useState('');
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    if (!groupId) return;
    let current = true;
    setError('');
    api.get<{ customers: MemberPickerCustomer[] }>(`/api/customers/available-members/${kind}/${groupId}`)
      .then(data => { if (current) setCustomers(data.customers); })
      .catch(err => { if (current) setError(err.message); });
    return () => { current = false; };
  }, [kind, groupId, retry]);
  const query = search.trim().toLowerCase();
  const visibleCustomers = customers?.filter(
    (c) => !excludeCustomerId || Number(c.id) !== Number(excludeCustomerId),
  );
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const c of visibleCustomers ?? []) {
    const name = c.full_name.trim().toLowerCase();
    if (seen.has(name)) duplicates.add(name);
    seen.add(name);
  }
  const hasSelection = selected !== null && selected !== undefined;
  const resolvedSelected = hasSelection
    ? visibleCustomers?.find((c) => Number(c.id) === Number(selected)) ??
      (selectedCustomer &&
      Number(selectedCustomer.id) === Number(selected) &&
      (!excludeCustomerId || Number(selectedCustomer.id) !== Number(excludeCustomerId))
        ? selectedCustomer
        : null)
    : null;
  const matches = visibleCustomers?.filter(c =>
    hasSelection
      ? Number(c.id) === Number(selected)
      : [
          c.full_name,
          c.customer_code,
          c.mobile,
          ...(c.indirect_customers?.flatMap(ic => [ic.indirectName, ic.fullName]) ?? []),
        ].some(value => (value || '').toLowerCase().includes(query)),
  );
  if (error) return <ErrorBanner message={error} onRetry={() => setRetry(n => n + 1)} />;

  if (hasSelection) {
    return (
      <section className="space-y-2">
        <div
          data-testid="selected-member-card"
          className="flex items-center justify-between gap-2 rounded-lg border border-emerald-300 bg-emerald-50/80 p-3"
        >
          <div className="flex items-center gap-2 min-w-0">
            <CheckCircle2 size={18} aria-hidden="true" className="text-emerald-700 shrink-0" />
            {resolvedSelected ? (
              <div className="min-w-0">
                <strong className="block text-sm text-[#14243A] truncate">
                  {resolvedSelected.full_name}
                </strong>
                <span className="block text-xs text-slate-600 tabular-nums">
                  {resolvedSelected.customer_code}
                  {resolvedSelected.mobile ? ` · ${resolvedSelected.mobile}` : ''}
                </span>
              </div>
            ) : (
              <span className="text-sm font-medium text-[#14243A]">
                {t('Loading...')}
              </span>
            )}
          </div>
          <button
            type="button"
            className="min-h-9 px-2.5 py-1 text-xs font-semibold text-blue-700 bg-white border border-blue-200 rounded-md hover:bg-blue-50 cursor-pointer shrink-0 touch-manipulation"
            onClick={() => {
              setSearch('');
              onSelect(null, null);
              onSelectCustomer?.(null);
            }}
          >
            {t('Change')}
          </button>
        </div>
      </section>
    );
  }

  return (
    <section className="space-y-2">
      <input
        type="search"
        className="w-full rounded-lg border border-slate-300 p-3 text-sm"
        aria-label={t('Search by name, mobile, or customer ID...')}
        placeholder={t('Search by name, mobile, or customer ID...')}
        value={search}
        onKeyDown={e => { if (e.key === 'Enter') e.preventDefault(); }}
        onChange={e => setSearch(e.target.value)}
      />
      <div
        data-testid="member-picker-list"
        className="max-h-[50vh] overflow-y-auto rounded-lg border border-slate-200 divide-y divide-slate-100"
      >
        {!matches ? <p className="p-3">{t('Loading...')}</p> : matches.length === 0 ?
          <p className="p-3 text-sm">{t('No available customers found.')}</p> :
          matches.map(c => (
            <button
              type="button"
              key={c.id}
              aria-pressed={false}
              onClick={() => {
                onSelect(c.id, c);
                onSelectCustomer?.(c);
              }}
              className="w-full min-h-[44px] text-left flex items-center justify-between gap-2 p-3 hover:bg-blue-50 active:bg-blue-100 cursor-pointer touch-manipulation"
            >
              <span className="min-w-0">
                <strong className="block text-sm">{c.full_name}</strong>
                {(duplicates.has(c.full_name.trim().toLowerCase()) ||
                  (c.indirect_customers && c.indirect_customers.length > 0) ||
                  (c.direct_slot_count && c.direct_slot_count > 0) ||
                  Boolean(query)) && (
                  <span className="block text-xs text-slate-600 tabular-nums">
                    {c.customer_code}
                    {c.mobile ? ` · ${c.mobile}` : ''}
                    {c.direct_slot_count && c.direct_slot_count > 0
                      ? ` · ${c.direct_slot_count} slot(s) in group`
                      : ''}
                    {c.indirect_customers && c.indirect_customers.length > 0
                      ? ` · ${c.indirect_customers.length} indirect`
                      : ''}
                  </span>
                )}
              </span>
              <UserPlus size={18} aria-hidden="true" className="shrink-0 pointer-events-none text-[#3676B8]" />
            </button>
          ))}
      </div>
    </section>
  );
}
