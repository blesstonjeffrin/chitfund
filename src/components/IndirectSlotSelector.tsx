import { formatDirectIndirectName } from '@shared/indirectCustomers';
import { toUppercaseInput } from '@shared/textNormalization';
import { t } from '@/lib/language';
import type { MemberPickerCustomer } from './MemberPicker';

export type SlotSelectionMode = 'direct' | 'existing_indirect' | 'new_indirect';

export function IndirectSlotSelector({
  customer,
  mode,
  indirectCustomerId,
  newIndirectName,
  radioName = 'slotHolderMode',
  title,
  onChangeMode,
  onChangeIndirectCustomerId,
  onChangeNewIndirectName,
}: {
  customer: MemberPickerCustomer | null;
  mode: SlotSelectionMode;
  indirectCustomerId: string;
  newIndirectName: string;
  radioName?: string;
  title?: string;
  onChangeMode: (mode: SlotSelectionMode) => void;
  onChangeIndirectCustomerId: (id: string) => void;
  onChangeNewIndirectName: (name: string) => void;
}) {
  if (!customer) return null;
  const indirects = customer.indirect_customers ?? [];
  const directSlotCount = customer.direct_slot_count ?? (customer.has_direct_slot ? 1 : 0);

  return (
    <div className="rounded-lg border border-slate-200 bg-slate-50/80 p-3 space-y-2.5 text-xs">
      <div className="font-semibold text-[#14243A]">
        {title || t('Chit Member Holder (Direct or Indirect Customer)')}
      </div>

      <div className="space-y-1.5">
        <label className="flex items-center gap-2 cursor-pointer">
          <input
            type="radio"
            name={radioName}
            checked={mode === 'direct'}
            onChange={() => onChangeMode('direct')}
          />
          <span>
            <strong>{t('Direct Customer')}:</strong> {customer.full_name}
            {directSlotCount > 0
              ? ` (${t('Creates Membership')} #${directSlotCount + 1})`
              : ''}
          </span>
        </label>

        {indirects.length > 0 && (
          <label className="flex items-center gap-2 cursor-pointer">
            <input
              type="radio"
              name={radioName}
              checked={mode === 'existing_indirect'}
              onChange={() => onChangeMode('existing_indirect')}
            />
            <span>
              <strong>{t('Existing Indirect Customer')}</strong> ({indirects.length})
            </span>
          </label>
        )}

        <label className="flex items-center gap-2 cursor-pointer">
          <input
            type="radio"
            name={radioName}
            checked={mode === 'new_indirect'}
            onChange={() => onChangeMode('new_indirect')}
          />
          <span>
            <strong>{t('+ Add New Indirect Customer')}</strong>
          </span>
        </label>
      </div>

      {mode === 'existing_indirect' && indirects.length > 0 && (
        <select
          className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs"
          value={indirectCustomerId}
          onChange={(e) => onChangeIndirectCustomerId(e.target.value)}
        >
          {indirects.map((ic) => (
            <option key={ic.id} value={ic.id}>
              {formatDirectIndirectName(customer.full_name, ic.indirectName)}
            </option>
          ))}
        </select>
      )}

      {mode === 'new_indirect' && (
        <div className="space-y-1.5">
          <input
            type="text"
            value={newIndirectName}
            onChange={(e) => onChangeNewIndirectName(toUppercaseInput(e.target.value))}
            placeholder={t('Enter indirect customer name (e.g., Nithya)')}
            className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-2 text-xs focus:outline-none focus:ring-2 focus:ring-[#3676B8]/25"
          />
          {newIndirectName.trim().length > 0 && (
            <div className="text-[11px] text-blue-800 bg-blue-50 border border-blue-200 rounded px-2 py-1">
              {t('Saved name format:')}{' '}
              <strong>{formatDirectIndirectName(customer.full_name, newIndirectName)}</strong>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
