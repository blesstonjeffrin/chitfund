import { useState } from 'react';
import { parseValidFirstSharePct } from '@shared/sharedMembership';
import { t } from '@/lib/language';
import { IndirectSlotSelector, type SlotSelectionMode } from './IndirectSlotSelector';
import { MemberPicker, type MemberPickerCustomer } from './MemberPicker';

export interface SharedMembershipFormState {
  isShared: boolean;
  secondaryCustomerId: number | null;
  secondaryCustomerObj: MemberPickerCustomer | null;
  secondarySlotMode: SlotSelectionMode;
  secondaryIndirectCustomerId: string;
  secondaryNewIndirectName: string;
  primarySharePctInput: string;
}

export function createInitialSharedMembershipState(): SharedMembershipFormState {
  return {
    isShared: false,
    secondaryCustomerId: null,
    secondaryCustomerObj: null,
    secondarySlotMode: 'direct',
    secondaryIndirectCustomerId: '',
    secondaryNewIndirectName: '',
    primarySharePctInput: '50',
  };
}

export function SharedMembershipSelector({
  kind,
  groupId,
  primaryCustomerId,
  state,
  disabled = false,
  onChange,
}: {
  kind: 'fixed' | 'bid';
  groupId: string;
  primaryCustomerId: number | null;
  state: SharedMembershipFormState;
  disabled?: boolean;
  onChange: (next: SharedMembershipFormState) => void;
}) {
  const [selectionError, setSelectionError] = useState<string | null>(null);

  if (!primaryCustomerId) return null;

  const parsed = parseValidFirstSharePct(state.primarySharePctInput);
  const firstPct = parsed.ok ? parsed.firstPct : null;
  const secondPct = parsed.ok ? parsed.secondPct : null;
  const pctError = state.isShared && !parsed.ok ? parsed.error : null;

  return (
    <div
      data-testid="shared-membership-section"
      className="rounded-lg border border-slate-200 bg-white p-3 space-y-3 text-xs"
    >
      <label className="flex items-center gap-2 cursor-pointer font-semibold text-[#14243A]">
        <input
          type="checkbox"
          checked={state.isShared}
          disabled={disabled}
          onChange={(e) => {
            const checked = e.target.checked;
            setSelectionError(null);
            onChange({
              ...state,
              isShared: checked,
              ...(checked
                ? {}
                : {
                    secondaryCustomerId: null,
                    secondaryCustomerObj: null,
                    secondarySlotMode: 'direct',
                    secondaryIndirectCustomerId: '',
                    secondaryNewIndirectName: '',
                    primarySharePctInput: '50',
                  }),
            });
          }}
        />
        <span>{t('Enable Shared Membership')}</span>
      </label>

      {state.isShared && (
        <div className="space-y-3 pt-1 border-t border-slate-100">
          <div className="font-semibold text-[#14243A] uppercase tracking-wide text-[11px]">
            {t('Shared Membership Details')}
          </div>

          <div className="space-y-1.5">
            <div className="font-semibold text-[#475569]">{t('Second Member Holder')}</div>
            <MemberPicker
              kind={kind}
              groupId={groupId}
              selected={state.secondaryCustomerId}
              selectedCustomer={state.secondaryCustomerObj}
              excludeCustomerId={primaryCustomerId}
              onSelect={(id, customer) => {
                if (disabled) return;
                if (id !== null && Number(id) === Number(primaryCustomerId)) {
                  setSelectionError(
                    t('Second member holder cannot be the same as the first holder.'),
                  );
                  return;
                }
                setSelectionError(null);
                onChange({
                  ...state,
                  secondaryCustomerId: id,
                  secondaryCustomerObj: customer ?? null,
                  secondarySlotMode: 'direct',
                  secondaryIndirectCustomerId: customer?.indirect_customers?.[0]?.id ?? '',
                  secondaryNewIndirectName: '',
                });
              }}
            />

            {selectionError && (
              <p className="text-[11px] font-medium text-[#B91C1C] bg-red-50 border border-red-200 rounded px-2.5 py-1.5">
                {selectionError}
              </p>
            )}

            {state.secondaryCustomerId !== null && (
              <IndirectSlotSelector
                customer={state.secondaryCustomerObj}
                mode={state.secondarySlotMode}
                indirectCustomerId={state.secondaryIndirectCustomerId}
                newIndirectName={state.secondaryNewIndirectName}
                radioName="secondarySlotHolderMode"
                title={t('Second Member Slot Holder')}
                onChangeMode={(mode) => onChange({ ...state, secondarySlotMode: mode })}
                onChangeIndirectCustomerId={(id) =>
                  onChange({ ...state, secondaryIndirectCustomerId: id })
                }
                onChangeNewIndirectName={(name) =>
                  onChange({ ...state, secondaryNewIndirectName: name })
                }
              />
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-medium text-[#182230] mb-1">
                {t('First Member Share (%)')}
              </label>
              <input
                type="number"
                min={1}
                max={99}
                step={1}
                required
                disabled={disabled}
                value={state.primarySharePctInput}
                onChange={(e) =>
                  onChange({ ...state, primarySharePctInput: e.target.value })
                }
                className="w-full px-2.5 py-2 rounded-md border border-slate-300 bg-white text-xs text-[#182230] tabular-nums focus:outline-none focus:ring-2 focus:ring-[#3676B8]"
              />
            </div>

            <div>
              <label className="block font-medium text-[#182230] mb-1">
                {t('Second Member Share (%)')}
              </label>
              <input
                type="text"
                readOnly
                value={secondPct !== null ? `${secondPct}%` : '—'}
                aria-label={t('Second Member Share (%)')}
                className="w-full px-2.5 py-2 rounded-md border border-slate-200 bg-slate-50 text-xs font-semibold text-[#14243A] tabular-nums"
              />
            </div>
          </div>

          {pctError ? (
            <p className="text-[11px] font-medium text-[#B91C1C] bg-red-50 border border-red-200 rounded px-2.5 py-1.5">
              {pctError}
            </p>
          ) : (
            <p className="text-[11px] text-[#475569] bg-blue-50/70 border border-blue-200/80 rounded px-2.5 py-1.5">
              {t('This counts as 1 group membership slot shared between two customers')} ({firstPct}% / {secondPct}%).
            </p>
          )}
        </div>
      )}
    </div>
  );
}
