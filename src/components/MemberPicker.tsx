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
  excludeCustomerId,
  onSelect,
  onSelectCustomer,
}: {
  kind: 'fixed' | 'bid';
  groupId: string;
  selected: number | null;
  excludeCustomerId?: number | null;
  onSelect: (id: number | null) => void;
  onSelectCustomer?: (customer: MemberPickerCustomer | null) => void;
}) {
  const [customers, setCustomers] = useState<MemberPickerCustomer[]>();
  const [search, setSearch] = useState('');
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let current = true;
    setError('');
    api.get<{ customers: MemberPickerCustomer[] }>(`/api/customers/available-members/${kind}/${groupId}`)
      .then(data => { if (current) setCustomers(data.customers); })
      .catch(err => { if (current) setError(err.message); });
    return () => { current = false; };
  }, [kind, groupId, retry]);
  const query = search.trim().toLowerCase();
  const visibleCustomers = customers?.filter((c) => !excludeCustomerId || c.id !== excludeCustomerId);
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const c of visibleCustomers ?? []) {
    const name = c.full_name.trim().toLowerCase();
    if (seen.has(name)) duplicates.add(name);
    seen.add(name);
  }
  const matches = visibleCustomers?.filter(c => selected ? c.id === selected :
    [
      c.full_name,
      c.customer_code,
      c.mobile,
      ...(c.indirect_customers?.flatMap(ic => [ic.indirectName, ic.fullName]) ?? []),
    ].some(value => value.toLowerCase().includes(query)));
  if (error) return <ErrorBanner message={error} onRetry={() => setRetry(n => n + 1)} />;
  return (
    <section className="space-y-2">
      {selected !== null && <div className="flex justify-between items-center">
        {selected && <button type="button" className="text-sm text-blue-700 underline"
          onClick={() => { setSearch(''); onSelect(null); onSelectCustomer?.(null); }}>{t('Change')}</button>}
      </div>}
      {!selected && <input type="search" className="w-full rounded-lg border border-slate-300 p-3 text-sm"
        aria-label={t('Search by name, mobile, or customer ID...')}
        placeholder={t('Search by name, mobile, or customer ID...')} value={search}
        onKeyDown={e => { if (e.key === 'Enter') e.preventDefault(); }}
        onChange={e => setSearch(e.target.value)} />}
      <div className="max-h-[50vh] overflow-y-auto rounded-lg border border-slate-200 divide-y divide-slate-100">
        {!matches ? <p className="p-3">{t('Loading...')}</p> : matches.length === 0 ?
          <p className="p-3 text-sm">{t('No available customers found.')}</p> :
          matches.map(c => (
            <button type="button" key={c.id} aria-pressed={selected === c.id}
              onClick={() => { onSelect(c.id); onSelectCustomer?.(c); }}
              className="w-full text-left flex items-center justify-between p-3 hover:bg-blue-50 aria-pressed:bg-emerald-50">
              <span>
                <strong className="block text-sm">{c.full_name}</strong>
                {(duplicates.has(c.full_name.trim().toLowerCase()) || (c.indirect_customers && c.indirect_customers.length > 0) || (c.direct_slot_count && c.direct_slot_count > 0)) && (
                  <span className="text-xs text-slate-600">
                    {c.customer_code}
                    {c.direct_slot_count && c.direct_slot_count > 0
                      ? ` · ${c.direct_slot_count} slot(s) in group`
                      : ''}
                    {c.indirect_customers && c.indirect_customers.length > 0
                      ? ` · ${c.indirect_customers.length} indirect`
                      : ''}
                  </span>
                )}
              </span>
              {selected === c.id ? <CheckCircle2 className="text-emerald-700"/> : <UserPlus size={18}/>}
            </button>
          ))}
      </div>
    </section>
  );
}
