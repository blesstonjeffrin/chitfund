import { PaymentStatusFilter, type PaymentFilter } from '@/components/PaymentStatusFilter';
import { FixedCollections, defaultCollectionMonth } from '@/components/FixedCollections';
import {
  FIXED_CAPACITY,
  parseFixedGroupNumber,
  sortFixedGroupsNaturally,
  unusedGroupName,
} from '@shared/fixedGroups';
import { t as tr } from '@/lib/language';
import { normalizeFixedSeriesParam } from '@/lib/routing';
import { businessNow, formatDateDDMMYYYY } from '@shared/businessDate';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  ChevronRight,
  Layers,
  Plus,
  RotateCcw,
  Save,
  Search,
  Trash2,
  Wallet,
} from 'lucide-react';
import {
  MemberInstallmentManager,
  type InstallmentDueItem,
  type SharedMembershipShareHistoryRow,
  type SharedPayoutAllocation,
} from '@/components/MemberInstallmentManager';
import { MemberPicker, type MemberPickerCustomer } from '@/components/MemberPicker';
import { IndirectSlotSelector, type SlotSelectionMode } from '@/components/IndirectSlotSelector';
import {
  SharedMembershipSelector,
  createInitialSharedMembershipState,
  type SharedMembershipFormState,
} from '@/components/SharedMembershipSelector';
import { splitAmountBySharePct, validateSharedMembershipInput } from '@shared/sharedMembership';
import { api } from '@/lib/api';
import {
  Badge,
  Button,
  Card,
  CurrencyText,
  ErrorBanner,
  InputField,
  LoadingState,
  Modal,
  SelectField,
  statusBadge,
} from '@/components/ui/Primitives';
import { useAuth } from '@/context/AuthContext';
import { formatINR } from '@shared/money';
import type { FixedSeriesCode } from '@shared/types';

export interface FixedSeriesSummaryRow {
  series_code: FixedSeriesCode;
  name: string;
  chit_value_paise: number;
  payout_paise: number;
  company_cut_paise: number;
  duration_months: number;
  multiplier_from_a: number;
}

export interface FixedGroupSummaryRow {
  id: number;
  group_code: string;
  group_name: string;
  series_code: FixedSeriesCode;
  series_name: string;
  chit_value_paise: number;
  payout_paise: number;
  start_date: string;
  enforce_unique_withdrawal_month: number;
  status: string;
  member_count: number;
  active_members?: number;
  completed_members?: number;
  taken_months_csv: string | null;
}

type FixedSeriesRow = FixedSeriesSummaryRow;
type FixedGroupRow = FixedGroupSummaryRow;

export interface FixedChitPageProps {
  selectedSeriesParam?: string | null;
  onSelectSeries?: (seriesCode: FixedSeriesCode) => void;
  onBackToOverview?: () => void;
}

export interface FixedMembershipRow {
  id: number;
  membership_code: string;
  customer_id: number;
  customer_name: string;
  slot_holder_name?: string | null;
  customer_code: string;
  customer_mobile?: string;
  is_shared?: boolean | number;
  secondary_customer_id?: number | null;
  secondary_customer_name?: string | null;
  secondary_customer_code?: string | null;
  secondary_customer_mobile?: string | null;
  secondary_slot_holder_name?: string | null;
  primary_share_pct?: number | null;
  secondary_share_pct?: number | null;
  source_installment_paise?: number;
  source_month_number?: number;
  group_id: number;
  group_code?: string;
  group_name: string;
  series_code: FixedSeriesCode;
  chit_value_paise: number;
  withdrawal_month: number | null;
  payout_amount_paise: number;
  total_payable_paise: number;
  total_paid_paise: number;
  remaining_paise: number;
  payout_status: 'PENDING' | 'PAID';
  membership_status: string;
  registration_date: string;
  paid_installments?: number;
  pending_installments?: number;
  overdue_installments?: number;
  payment_status?: string;
}

type FixedDueRow = InstallmentDueItem & {
  installment_type: 'BEFORE' | 'AFTER';
  is_withdrawal_month: number;
};

export function FixedSeriesCards({
  seriesList,
  groups,
  onSelectSeries,
}: {
  seriesList: FixedSeriesSummaryRow[];
  groups: Pick<FixedGroupSummaryRow, 'id' | 'series_code'>[];
  onSelectSeries: (seriesCode: FixedSeriesCode) => void;
}) {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
      {seriesList.map((s) => {
        const seriesGroupCount = groups.filter((g) => g.series_code === s.series_code).length;
        return (
          <button
            key={s.series_code}
            type="button"
            onClick={() => onSelectSeries(s.series_code)}
            className="group min-w-0 text-left bg-white rounded-xl p-5 sm:px-6 shadow-card transition-all cursor-pointer border border-[#E2E8F0] hover:border-[#3676B8] hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3676B8]"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Badge tone="navy"><span className="text-base font-semibold">{tr("Series")} {s.series_code}</span></Badge>
              <span className="text-sm text-slate-600">{s.duration_months} {tr("Months")}</span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 mt-3">
              <div className="text-2xl font-bold text-[#182230] tabular-nums">
                <CurrencyText paise={s.chit_value_paise} />
              </div>
              <span className="text-sm font-semibold text-[#1D5A9A]">{tr("Groups")} · {seriesGroupCount}</span>
            </div>
            <div className="mt-3 pt-3 border-t border-slate-100 flex flex-wrap gap-x-2 justify-between text-sm">
              <span className="text-slate-600">{tr("Payout (96%)")}</span>
              <span className="font-semibold text-[#16865C]">
                <CurrencyText paise={s.payout_paise} />
              </span>
            </div>
            <div className="flex flex-wrap gap-x-2 justify-between text-sm mt-1.5">
              <span className="text-slate-600">{tr("Company Cut (4%)")}</span>
              <span className="font-medium text-[#182230]">
                <CurrencyText paise={s.company_cut_paise} />
              </span>
            </div>
            <div className="mt-3 pt-2.5 border-t border-slate-100 flex items-center justify-between text-xs font-semibold text-[#1D5A9A]">
              <span>{tr("View Groups")}</span>
              <ChevronRight className="w-4 h-4 transition-transform group-hover:translate-x-0.5" />
            </div>
          </button>
        );
      })}
    </div>
  );
}

export function FixedSeriesGroupList({
  series,
  groups,
  canManage,
  onOpenMembers,
  onCreateGroup,
}: {
  series: FixedSeriesSummaryRow;
  groups: FixedGroupSummaryRow[];
  canManage: boolean;
  onOpenMembers: (groupId: number, startDate?: string) => void;
  onCreateGroup: () => void;
}) {
  const tableRows = sortFixedGroupsNaturally(
    groups.filter((group) => group.series_code === series.series_code),
  );

  return (
    <Card title={`${tr("Series")} ${series.series_code} · ${tr("Fixed Chit Groups")}`} noPadding>
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm whitespace-nowrap">
          <thead className="bg-slate-50 text-xs text-slate-600">
            <tr>
              {['Group Name', 'Members', 'Available seats', 'Group start date', 'Status', 'Actions'].map((h) => (
                <th className="px-3 py-3" key={h}>{tr(h)}</th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {!tableRows.length && (
              <tr>
                <td colSpan={6} className="p-8 text-center text-slate-600">
                  <div>{tr('No groups created in this series yet.')}</div>
                  {canManage && (
                    <div className="mt-3">
                      <Button size="sm" variant="secondary" icon={<Plus className="w-3.5 h-3.5" />} onClick={onCreateGroup}>
                        {tr("New Fixed Group")}
                      </Button>
                    </div>
                  )}
                </td>
              </tr>
            )}
            {tableRows.map((group) => {
              const used = group.member_count;
              const full = used >= FIXED_CAPACITY;
              return (
                <tr key={group.id} className="hover:bg-slate-50">
                  <td className="px-3 py-3 font-semibold text-[#14243A]">
                    <button type="button" className="text-blue-700 hover:underline cursor-pointer" onClick={() => onOpenMembers(group.id, group.start_date)}>
                      {group.group_name}
                    </button>
                  </td>
                  <td className="px-3 tabular-nums">{used > FIXED_CAPACITY ? used : `${used} / ${FIXED_CAPACITY}`}</td>
                  <td className="px-3">{group?.status === 'ACTIVE' ? Math.max(0, FIXED_CAPACITY - used) : '—'}</td>
                  <td className="px-3">{group?.start_date ? formatDateDDMMYYYY(group.start_date) : '—'}</td>
                  <td className="px-3">{group.status === 'ACTIVE' && full ? tr('Full') : statusBadge(group.status)}</td>
                  <td className="px-3 py-2">
                    <Button size="sm" variant="secondary" onClick={() => onOpenMembers(group.id, group.start_date)}>
                      {tr('View Members')}
                    </Button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

export function FixedChitPage({
  selectedSeriesParam,
  onSelectSeries,
  onBackToOverview,
}: FixedChitPageProps = {}) {
  const { hasPermission } = useAuth();
  const [internalSeriesParam, setInternalSeriesParam] = useState<string | null>(null);
  const activeSeriesParam = selectedSeriesParam !== undefined ? selectedSeriesParam : internalSeriesParam;
  const resolvedSeriesCode = useMemo(() => normalizeFixedSeriesParam(activeSeriesParam), [activeSeriesParam]);

  const selectSeries = useCallback(
    (code: FixedSeriesCode) => {
      if (onSelectSeries) {
        onSelectSeries(code);
      } else {
        setInternalSeriesParam(code);
      }
    },
    [onSelectSeries],
  );

  const goToSeriesOverview = useCallback(() => {
    setSelectedGroupId(null);
    setSelectedMembershipId(null);
    setMemberDetail(null);
    setMemberSearch('');
    setMemberStatusFilter('ALL');
    if (onBackToOverview) {
      onBackToOverview();
    } else {
      setInternalSeriesParam(null);
    }
  }, [onBackToOverview]);

  const pendingGroupOpenRef = useRef<{ seriesCode: FixedSeriesCode; groupId: number } | null>(null);
  const [selectedGroupId, setSelectedGroupId] = useState<number | null>(null);
  const [collectionMonth, setCollectionMonth] = useState(1);
  const [memberSearch, setMemberSearch] = useState('');
  const [memberStatusFilter, setMemberStatusFilter] = useState<PaymentFilter>('ALL');
  const [seriesList, setSeriesList] = useState<FixedSeriesRow[]>([]);
  const [groups, setGroups] = useState<FixedGroupRow[]>([]);
  const [memberships, setMemberships] = useState<FixedMembershipRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [enrollSuccess, setEnrollSuccess] = useState<{
    customerName: string;
    customerCode: string;
    groupName: string;
    membershipCode: string;
    withdrawalMonth: number | null;
  } | null>(null);

  // Selected membership schedule view
  const [selectedMembershipId, setSelectedMembershipId] = useState<number | null>(null);
  const [memberDetail, setMemberDetail] = useState<{
    membership: FixedMembershipRow;
    dues: FixedDueRow[];
    payout: { payout_code: string; payout_date: string; payment_method: string } | null;
    shareHistory?: Array<{
      id: number;
      previous_primary_pct: number;
      previous_secondary_pct: number;
      new_primary_pct: number;
      new_secondary_pct: number;
      effective_from_month?: number | null;
      effective_date?: string | null;
      reason?: string | null;
      created_at?: string | null;
    }>;
    payoutAllocations?: Array<{
      id: number;
      holder_position: 1 | 2;
      customer_id: number;
      customer_name?: string;
      customer_code?: string;
      slot_holder_name?: string | null;
      share_pct: number;
      entitlement_paise: number;
      payout_status?: string;
      payout_date?: string | null;
    }>;
  } | null>(null);

  // Create Group Modal
  const [groupModalOpen, setGroupModalOpen] = useState(false);
  const [groupForm, setGroupForm] = useState({
    seriesCode: 'A' as FixedSeriesCode,
    groupNumber: 1,
    startDate: businessNow().date,
    enforceUniqueWithdrawalMonth: false,
  });
  const [groupSaving, setGroupSaving] = useState(false);
  const [groupError, setGroupError] = useState<string | null>(null);

  // Member selection
  const [regModalOpen, setRegModalOpen] = useState(false);
  const [selectedCustomerId, setSelectedCustomerId] = useState<number | null>(null);
  const [selectedCustomerObj, setSelectedCustomerObj] = useState<MemberPickerCustomer | null>(null);
  const [slotMode, setSlotMode] = useState<SlotSelectionMode>('direct');
  const [indirectCustomerId, setIndirectCustomerId] = useState('');
  const [newIndirectName, setNewIndirectName] = useState('');
  const [sharedState, setSharedState] = useState<SharedMembershipFormState>(() =>
    createInitialSharedMembershipState(),
  );
  const [regForm, setRegForm] = useState({
    groupId: '',
    withdrawalMonth: 0,
  });
  const [regIdempotencyKey, setRegIdempotencyKey] = useState('');
  const [regError, setRegError] = useState<string | null>(null);
  const [regSaving, setRegSaving] = useState(false);

  // Disburse Payout Modal
  const [payoutModalOpen, setPayoutModalOpen] = useState(false);
  const [payoutMethod, setPayoutMethod] = useState<'BANK_TRANSFER' | 'UPI' | 'CASH' | 'CHEQUE' | 'OTHER'>('BANK_TRANSFER');
  const [payoutDate, setPayoutDate] = useState(() => businessNow().date);
  const [payoutRef, setPayoutRef] = useState('');
  const [payoutSaving, setPayoutSaving] = useState(false);
  const [payoutError, setPayoutError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<{ kind: 'group' | 'membership'; id: number; label: string } | null>(null);
  const [deleteSaving, setDeleteSaving] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // Edit Withdrawal Month Modal
  const [editMonthOpen, setEditMonthOpen] = useState(false);
  const [editMonthDraft, setEditMonthDraft] = useState<string>('');
  const [editMonthSaving, setEditMonthSaving] = useState(false);
  const [editMonthError, setEditMonthError] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [seriesRes, groupsRes, memRes] = await Promise.all([
        api.get<{
          series: FixedSeriesRow[];
        }>('/api/fixed-chit/series'),
        api.get<{ groups: FixedGroupRow[] }>('/api/fixed-chit/groups'),
        api.get<{ memberships: FixedMembershipRow[] }>('/api/fixed-chit/memberships'),
      ]);
      setSeriesList(seriesRes.series);
      setGroups(groupsRes.groups);
      setMemberships(memRes.memberships);
    } catch (err) {
      setError(err instanceof Error ? err.message : tr("Failed to load Fixed Chit module"));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const loadMembershipDetail = useCallback(async (id: number) => {
    try {
      const res = await api.get<{
        membership: FixedMembershipRow;
        dues: FixedDueRow[];
        payout: { payout_code: string; payout_date: string; payment_method: string } | null;
        shareHistory?: SharedMembershipShareHistoryRow[];
        payoutAllocations?: SharedPayoutAllocation[];
      }>(`/api/fixed-chit/memberships/${id}`);
      setMemberDetail(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : tr("Failed to load schedule"));
    }
  }, []);

  useEffect(() => {
    if (selectedMembershipId) void loadMembershipDetail(selectedMembershipId);
  }, [selectedMembershipId, loadMembershipDetail]);


  useEffect(() => {
    const pending = pendingGroupOpenRef.current;
    if (pending && resolvedSeriesCode === pending.seriesCode) {
      pendingGroupOpenRef.current = null;
      return;
    }
    setSelectedGroupId(null);
    setSelectedMembershipId(null);
    setMemberDetail(null);
    setMemberSearch('');
    setMemberStatusFilter('ALL');
  }, [activeSeriesParam, resolvedSeriesCode]);

  const handleCreateGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    const num = Number(groupForm.groupNumber);
    if (!Number.isSafeInteger(num) || num < 1) {
      setGroupError(tr('Enter a valid positive series group number (1 or higher).'));
      return;
    }
    const proposedName = `${groupForm.seriesCode}${num}`;
    if (names.includes(proposedName)) {
      setGroupError(`${proposedName} ${tr('already exists in this series. Choose another number.')}`);
      return;
    }
    setGroupError(null);
    setGroupSaving(true);
    try {
      const target = (await api.post<{ group: FixedGroupRow }>('/api/fixed-chit/groups', {
        ...groupForm,
        groupNumber: num,
      })).group;
      setGroupModalOpen(false);
      pendingGroupOpenRef.current = { seriesCode: groupForm.seriesCode, groupId: target.id };
      selectSeries(groupForm.seriesCode);
      openMembers(target.id, target.start_date);
      await loadAll();

    } catch (err) {
      setGroupError(err instanceof Error ? err.message : tr("Failed to create group"));
    } finally {
      setGroupSaving(false);
    }
  };

  const handleRegisterMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (regSaving) return;

    if (!selectedCustomerId) {
      setRegError(tr('Select an existing customer'));
      return;
    }
    if (!regForm.groupId) {
      setRegError(tr('Please select a Fixed Chit Group.'));
      return;
    }
    if (slotMode === 'new_indirect' && newIndirectName.trim().length < 2) {
      setRegError(tr('Please enter an indirect customer name (at least 2 characters).'));
      return;
    }

    if (sharedState.isShared) {
      const sharedCheck = validateSharedMembershipInput({
        isShared: true,
        primaryCustomerId: selectedCustomerId,
        secondaryCustomerId: sharedState.secondaryCustomerId,
        firstSharePctInput: sharedState.primarySharePctInput,
      });
      if (!sharedCheck.ok) {
        setRegError(tr(sharedCheck.error));
        return;
      }
      if (
        sharedState.secondarySlotMode === 'new_indirect' &&
        sharedState.secondaryNewIndirectName.trim().length < 2
      ) {
        setRegError(
          tr('Please enter a secondary indirect customer name (at least 2 characters).'),
        );
        return;
      }
    }

    setRegError(null);
    setRegSaving(true);
    try {
      const res = await api.post<{
        membership: { membership_code: string; withdrawal_month: number | null; slot_holder_name?: string | null };
        customer: { customer_code: string; full_name: string };
        group: { group_name: string };
      }>('/api/fixed-chit/memberships', {
        customerId: selectedCustomerId,
        indirectCustomerId: slotMode === 'existing_indirect' ? indirectCustomerId : null,
        indirectName: slotMode === 'new_indirect' ? newIndirectName.trim() : null,
        groupId: Number(regForm.groupId),
        withdrawalMonth: regForm.withdrawalMonth ? Number(regForm.withdrawalMonth) : null,
        confirmSharedMonth: false,
        registrationDate: businessNow().date,
        idempotencyKey: regIdempotencyKey,
        ...(sharedState.isShared
          ? {
              isShared: true,
              secondaryCustomerId: sharedState.secondaryCustomerId,
              secondaryIndirectCustomerId:
                sharedState.secondarySlotMode === 'existing_indirect'
                  ? sharedState.secondaryIndirectCustomerId
                  : null,
              secondaryIndirectName:
                sharedState.secondarySlotMode === 'new_indirect'
                  ? sharedState.secondaryNewIndirectName.trim()
                  : null,
              primarySharePct: Number(sharedState.primarySharePctInput.trim()),
            }
          : {}),
      });
      setRegModalOpen(false);
      setEnrollSuccess({
        customerName: res.membership.slot_holder_name || res.customer.full_name,
        customerCode: res.customer.customer_code,
        groupName: res.group.group_name,
        membershipCode: res.membership.membership_code,
        withdrawalMonth: res.membership.withdrawal_month,
      });
      await loadAll();
    } catch (err) {
      setRegError(err instanceof Error ? err.message : tr("Registration failed"));
    } finally {
      setRegSaving(false);
    }
  };

  const handleDisbursePayout = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedMembershipId) return;
    setPayoutError(null);
    setPayoutSaving(true);
    try {
      await api.post(`/api/fixed-chit/memberships/${selectedMembershipId}/payout`, {
        payoutDate,
        paymentMethod: payoutMethod,
        transactionRef: payoutRef || null,
      });
      setPayoutModalOpen(false);
      await loadMembershipDetail(selectedMembershipId);
      await loadAll();
    } catch (err) {
      setPayoutError(err instanceof Error ? err.message : tr("Payout failed"));
    } finally {
      setPayoutSaving(false);
    }
  };

  const handleOpenEnrollModal = (target: FixedGroupRow) => {
    setRegError(null);
    setSelectedCustomerId(null);
    setSelectedCustomerObj(null);
    setSlotMode('direct');
    setIndirectCustomerId('');
    setNewIndirectName('');
    setSharedState(createInitialSharedMembershipState());
    setRegIdempotencyKey(`FX-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
    setRegForm({
      groupId: String(target.id),
      withdrawalMonth: 0,
    });
    setRegModalOpen(true);
  };

  const handleSaveWithdrawalMonth = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedMembershipId || editMonthSaving) return;
    setEditMonthError(null);
    setEditMonthSaving(true);
    try {
      await api.patch(`/api/fixed-chit/memberships/${selectedMembershipId}/withdrawal-month`, {
        withdrawalMonth: editMonthDraft ? Number(editMonthDraft) : null,
      });
      setEditMonthOpen(false);
      await loadMembershipDetail(selectedMembershipId);
      await loadAll();
    } catch (err) {
      setEditMonthError(err instanceof Error ? err.message : tr('Unable to update withdrawal month'));
    } finally {
      setEditMonthSaving(false);
    }
  };

  const activeGroup = useMemo(
    () => groups.find((g) => g.id === selectedGroupId) ?? null,
    [groups, selectedGroupId],
  );

  const names = groups.map(g => g.group_name);
  const suggestedGroupName = unusedGroupName(groupForm.seriesCode, names);
  const activeSeriesObj = useMemo(
    () => (resolvedSeriesCode ? seriesList.find((s) => s.series_code === resolvedSeriesCode) ?? null : null),
    [seriesList, resolvedSeriesCode],
  );
  const activeSeriesGroups = useMemo(
    () =>
      resolvedSeriesCode
        ? sortFixedGroupsNaturally(groups.filter((group) => group.series_code === resolvedSeriesCode))
        : [],
    [groups, resolvedSeriesCode],
  );

  function openMembers(id: number, start = groups.find(g => g.id === id)?.start_date) {
    const sheetMonths = memberships.filter(m => m.group_id === id && m.source_month_number).map(m => m.source_month_number!);
    setCollectionMonth(sheetMonths.length ? Math.min(...sheetMonths) : defaultCollectionMonth(start || businessNow().date));

    setSelectedGroupId(id);
    setMemberSearch('');
    setMemberStatusFilter('ALL');
    setEnrollSuccess(null);
  }

  function openGroupForm(seriesCode: FixedSeriesCode) {
    const name = unusedGroupName(seriesCode, names);
    setGroupForm({ seriesCode, groupNumber: Number(name.slice(1)), startDate: businessNow().date, enforceUniqueWithdrawalMonth: false });
    setGroupError(null);
    setGroupModalOpen(true);
  }

  const groupMembers = useMemo(() => {
    if (!selectedGroupId) return [];
    const q = memberSearch.trim().toLowerCase();
    const group = memberships.filter(m => m.group_id === selectedGroupId);
    if (!q) return group;
    const matches = new Set(group.filter(m =>
      [
        m.customer_name,
        m.customer_mobile,
        m.membership_code,
        m.customer_code,
        m.secondary_customer_name,
        m.secondary_customer_code,
        m.secondary_customer_mobile,
      ].some(value => value?.toLowerCase().includes(q))
    ).map(m => m.customer_id));
    return group.filter(m => matches.has(m.customer_id));
  }, [memberships, selectedGroupId, memberSearch]);

  if (loading) return <LoadingState label={tr("Loading Fixed Chit schedules...")} />;
  if (error) return <ErrorBanner message={error} onRetry={loadAll} />;

  const selectedGroup = groups.find((g) => g.id === Number(regForm.groupId));
  const takenMonths = new Set(
    (selectedGroup?.taken_months_csv || '')
      .split(',')
      .filter(Boolean)
      .map((x) => Number(x)),
  );

  const needsSharedMonth = Boolean(selectedGroup?.enforce_unique_withdrawal_month)
    && selectedGroup?.member_count === FIXED_CAPACITY - 1 && takenMonths.size === FIXED_CAPACITY - 1;

  const today = businessNow().date;
  const activeMemberForPayout = memberDetail?.membership ?? null;
  const payoutUnlockDate = memberDetail?.dues.find(
    (d) => activeMemberForPayout && d.is_withdrawal_month && d.month_number === activeMemberForPayout.withdrawal_month,
  )?.due_date;
  const payoutLocked =
    !activeMemberForPayout ||
    !activeMemberForPayout.withdrawal_month ||
    activeMemberForPayout.withdrawal_month < 2 ||
    !payoutUnlockDate ||
    today < payoutUnlockDate;

  const renderLevel3 = () => {
    if (!selectedMembershipId || !memberDetail) return null;
    const m = memberDetail.membership;

    return (
      <div className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <Button
            size="sm"
            variant="secondary"
            icon={<ArrowLeft className="w-3.5 h-3.5" />}
            onClick={() => {
              setSelectedMembershipId(null);
              setMemberDetail(null);
            }}
          >
            {activeGroup
              ? `${tr('Back to')} ${activeGroup.group_name} ${tr('Members')}`
              : tr('Back to Fixed Chit')}
          </Button>
        </div>

        <MemberInstallmentManager
          info={{
            chitCategory: 'FIXED',
            membershipId: m.id,
            customerId: m.customer_id,
            customerName: m.customer_name,
            slotHolderName: m.slot_holder_name ?? null,
            customerCode: m.customer_code,
            customerMobile: m.customer_mobile || '',
            memberNumber: m.membership_code,
            groupName: m.group_name,
            groupCode: m.group_code || '',
            chitValuePaise: m.chit_value_paise,
            registrationDate: m.registration_date,
            totalPayablePaise: m.total_payable_paise,
            totalPaidPaise: m.total_paid_paise,
            remainingPaise: m.remaining_paise,
            withdrawalMonth: m.withdrawal_month ?? undefined,
            payoutStatus: m.payout_status,
            payoutCode: memberDetail.payout?.payout_code ?? null,
            payoutDate: memberDetail.payout?.payout_date ?? null,
            isShared: Boolean(m.is_shared),
            primarySharePct: m.primary_share_pct ?? null,
            secondarySharePct: m.secondary_share_pct ?? null,
            secondaryCustomerId: m.secondary_customer_id ?? null,
            secondaryCustomerName: m.secondary_customer_name ?? null,
            secondaryCustomerCode: m.secondary_customer_code ?? null,
            secondaryCustomerMobile: m.secondary_customer_mobile ?? null,
            secondarySlotHolderName: m.secondary_slot_holder_name ?? null,
            shareHistory: memberDetail.shareHistory ?? [],
            payoutAllocations: memberDetail.payoutAllocations ?? [],
          }}
          dues={memberDetail.dues}
          canEditSharePct={hasPermission('fixed_chit.manage')}
          headerAction={
            <div className="flex flex-wrap items-center gap-2">
              {m.payout_status === 'PENDING' && hasPermission('fixed_chit.manage') && (
                <Button
                  size="sm"
                  variant="secondary"
                  onClick={() => {
                    setEditMonthError(null);
                    setEditMonthDraft(m.withdrawal_month ? String(m.withdrawal_month) : '');
                    setEditMonthOpen(true);
                  }}
                >
                  {m.withdrawal_month ? tr('Edit Withdrawal Month') : tr('Assign Withdrawal Month')}
                </Button>
              )}
              {m.payout_status === 'PENDING' && hasPermission('payouts.manage') && (
                <Button
                  size="sm"
                  icon={<Wallet className="w-4 h-4" />}
                  disabled={payoutLocked}
                  onClick={() => {
                    setPayoutError(null);
                    setPayoutDate(today);
                    setPayoutModalOpen(true);
                  }}
                >
                  {payoutLocked
                    ? !m.withdrawal_month
                      ? tr('Assign withdrawal month first')
                      : payoutUnlockDate
                        ? `${tr('Payout locked until')} ${formatDateDDMMYYYY(payoutUnlockDate)}`
                        : tr('Check payout schedule')
                    : `${tr('Record payout')} · ${formatINR(m.payout_amount_paise)}`}
                </Button>
              )}
              {hasPermission('fixed_chit.manage') && m.payout_status !== 'PAID' && (
                <Button
                  size="sm"
                  variant="danger"
                  icon={<Trash2 className="w-3.5 h-3.5" />}
                  onClick={() => {
                    setDeleteError(null);
                    setDeleteTarget({
                      kind: 'membership',
                      id: m.id,
                      label: `${m.customer_name} (${m.membership_code})`,
                    });
                  }}
                >
                  {tr('Remove Member')}
                </Button>
              )}
            </div>
          }
          onReload={async () => {
            if (selectedMembershipId) {
              await loadMembershipDetail(selectedMembershipId);
            }
            await loadAll();
          }}
        />
      </div>
    );
  };

  const renderLevel2 = () => {
    if (!activeGroup) return null;
    const totalGroupMembers = memberships.filter((m) => m.group_id === activeGroup.id).length;

    return (
      <div className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <Button
              size="sm"
              variant="secondary"
              icon={<ArrowLeft className="w-3.5 h-3.5" />}
              onClick={() => {
                setSelectedGroupId(null);
                setMemberSearch('');
                setMemberStatusFilter('ALL');
                if (resolvedSeriesCode !== activeGroup.series_code) {
                  selectSeries(activeGroup.series_code);
                }
              }}
            >
              {tr("Back to Series")} {activeGroup.series_code}
            </Button>
            <div className="text-sm font-bold text-[#14243A] flex items-center gap-2">
              <Layers className="w-4 h-4 text-[#3676B8]" />
              <span>
                {tr("Fixed Chit")} → {tr("Series")} {activeGroup.series_code} → {activeGroup.group_name} → {tr("Members")}
              </span>
            </div>
          </div>

          {hasPermission('fixed_chit.manage') && (
            <Button
              size="sm"
              variant="danger"
              icon={<Trash2 className="w-3.5 h-3.5" />}
              onClick={() => {
                setDeleteError(null);
                setDeleteTarget({
                  kind: 'group',
                  id: activeGroup.id,
                  label: `${activeGroup.group_name} (${activeGroup.group_code})`,
                });
              }}
            >
              {tr('Delete Group')}
            </Button>
          )}
        </div>

        {/* Group Summary Strip */}
        <Card>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4 text-xs">
            <div>
              <div className="text-[#758195]">{tr("Group Name & ID")}</div>
              <div className="font-bold text-sm text-[#14243A] mt-0.5">{activeGroup.group_name}</div>
              <div className="text-[11px] text-[#758195]">{activeGroup.group_code}</div>
            </div>
            <div>
              <div className="text-[#758195]">{tr("Chit Value")}</div>
              <div className="font-bold text-sm text-[#182230] mt-0.5">
                <CurrencyText paise={activeGroup.chit_value_paise} />
              </div>
              <div className="text-[11px] text-[#758195]">{tr("Series")} {activeGroup.series_code}</div>
            </div>
            <div>
              <div className="text-[#758195]">{tr("Total Enrolled")}</div>
              <div className="font-bold text-sm text-[#182230] mt-0.5">{totalGroupMembers}</div>
            </div>
            <div>
              <div className="text-[#758195]">{tr("Active Members")}</div>
              <div className="font-bold text-sm text-[#16865C] mt-0.5">
                {activeGroup.active_members ?? totalGroupMembers}
              </div>
            </div>
            <div>
              <div className="text-[#758195]">{tr("Completed Members")}</div>
              <div className="font-bold text-sm text-[#14243A] mt-0.5">
                {activeGroup.completed_members ?? 0}
              </div>
            </div>
            <div>
              <div className="text-[#758195]">{tr("Group Status")}</div>
              <div className="mt-1">{statusBadge(activeGroup.status)}</div>
            </div>
          </div>
        </Card>

        {enrollSuccess && (
          <div className="p-3.5 rounded-lg bg-[#16865C]/10 border border-[#16865C]/30 text-xs text-[#106344] flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-start gap-2">
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
              <div>
                <div className="font-bold">{tr('Member added successfully.')}</div>
                <div className="mt-0.5">
                  {enrollSuccess.customerName} ({enrollSuccess.customerCode}) · {enrollSuccess.groupName} ·{' '}
                  {tr('Member #')}: <strong>{enrollSuccess.membershipCode}</strong> ·{' '}
                  {tr('Withdrawal Month')}: <strong>{enrollSuccess.withdrawalMonth ? `${tr('Month')} ${enrollSuccess.withdrawalMonth}` : tr('Assigned later by Admin')}</strong>
                </div>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setEnrollSuccess(null)}
              className="text-[#106344] hover:underline font-semibold cursor-pointer"
            >
              {tr('Dismiss')}
            </button>
          </div>
        )}

        {/* Group Members Search, Filters & Table */}
        <Card
          title={activeGroup.group_name + ' · ' + tr('Members')}
          action={hasPermission('fixed_chit.manage') && activeGroup.status === 'ACTIVE' && activeGroup.member_count < FIXED_CAPACITY && (
            <Button size="sm" icon={<Plus size={16}/>} onClick={() => handleOpenEnrollModal(activeGroup)}>
              {tr('Add Member')}
            </Button>
          )}
          subtitle={tr("Choose the payment month once for everyone.")}
          noPadding
        >
          <div className="px-4 py-3 border-b border-[#E2E8F0] bg-[#F8FAFC] flex flex-wrap items-center gap-3">
            <div className="relative w-full sm:flex-1 sm:min-w-[200px]">
              <Search className="w-3.5 h-3.5 text-[#758195] absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={memberSearch}
                onChange={(e) => setMemberSearch(e.target.value)}
                placeholder={tr("Search by customer name or mobile number...")}
                className="w-full min-h-10 sm:min-h-8 h-10 sm:h-8 pl-8 pr-2.5 rounded-md border border-[#E2E8F0] bg-white text-xs focus:outline-none focus:ring-2 focus:ring-[#3676B8]"
              />
            </div>

            <PaymentStatusFilter value={memberStatusFilter} onChange={setMemberStatusFilter} />

            {(memberSearch || memberStatusFilter !== 'ALL') && (
              <Button
                size="sm"
                variant="secondary"
                icon={<RotateCcw className="w-3.5 h-3.5" />}
                onClick={() => {
                  setMemberSearch('');
                  setMemberStatusFilter('ALL');
                }}
              >
                {tr("Reset Filters")}
              </Button>
            )}
          </div>

          <FixedCollections
            key={activeGroup.id}
            group={activeGroup}
            members={groupMembers}
            month={collectionMonth}
            setMonth={setCollectionMonth}
            filter={memberStatusFilter}
            details={setSelectedMembershipId}
            refresh={async () => {
              const res = await api.get<{ memberships: FixedMembershipRow[] }>('/api/fixed-chit/memberships');
              setMemberships(res.memberships);
            }}
          />
        </Card>
      </div>
    );
  };

  return (
    <div className="space-y-5">
      {selectedMembershipId && memberDetail ? (
        renderLevel3()
      ) : activeGroup ? (
        renderLevel2()
      ) : activeSeriesParam !== null ? (
        !activeSeriesObj ? (
          <div className="space-y-5">
            <div className="flex items-center justify-between gap-3">
              <Button
                size="sm"
                variant="secondary"
                icon={<ArrowLeft className="w-3.5 h-3.5" />}
                onClick={goToSeriesOverview}
              >
                {tr("Back to Fixed Chit")}
              </Button>
            </div>
            <Card title={tr("Series not found")}>
              <div className="space-y-3 text-sm text-slate-600">
                <p>
                  {tr("The requested Fixed Chit series could not be found:")}{' '}
                  <strong className="text-[#14243A]">{activeSeriesParam}</strong>
                </p>
                <Button size="sm" variant="primary" onClick={goToSeriesOverview}>
                  {tr("Back to Fixed Chit")}
                </Button>
              </div>
            </Card>
          </div>
        ) : (
          <div className="space-y-5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-3">
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<ArrowLeft className="w-3.5 h-3.5" />}
                  onClick={goToSeriesOverview}
                >
                  {tr("Back to Fixed Chit")}
                </Button>
                <nav aria-label={tr("Breadcrumb")} className="flex items-center gap-1.5 text-xs sm:text-sm text-[#64748B]">
                  <button
                    type="button"
                    onClick={goToSeriesOverview}
                    className="hover:text-[#1D5A9A] hover:underline cursor-pointer"
                  >
                    {tr("Fixed Chit")}
                  </button>
                  <ChevronRight className="w-3.5 h-3.5 shrink-0" />
                  <span className="font-semibold text-[#14243A]">
                    {tr("Series")} {activeSeriesObj.series_code}
                  </span>
                </nav>
              </div>

              {hasPermission('fixed_chit.manage') && (
                <div className="flex items-center gap-2">
                  <Button
                    variant="secondary"
                    size="sm"
                    icon={<Plus className="w-3.5 h-3.5" />}
                    onClick={() => openGroupForm(activeSeriesObj.series_code)}
                  >
                    {tr("New Fixed Group")}
                  </Button>
                </div>
              )}
            </div>

            <Card>
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 mb-3 border-b border-slate-100">
                <div>
                  <h2 className="text-lg sm:text-xl font-bold text-[#14243A]">
                    {tr("Fixed Chit")} / {tr("Series")} {activeSeriesObj.series_code}
                  </h2>
                  <p className="text-xs text-[#64748B] mt-0.5">
                    {activeSeriesObj.name} · {activeSeriesObj.duration_months} {tr("Months")}
                  </p>
                </div>
                <Badge tone="navy">
                  {activeSeriesGroups.length} {activeSeriesGroups.length === 1 ? tr("Group") : tr("Groups")}
                </Badge>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
                <div>
                  <div className="text-[#758195]">{tr("Chit Value")}</div>
                  <div className="font-bold text-sm text-[#14243A] mt-0.5">
                    <CurrencyText paise={activeSeriesObj.chit_value_paise} />
                  </div>
                </div>
                <div>
                  <div className="text-[#758195]">{tr("Payout (96%)")}</div>
                  <div className="font-bold text-sm text-[#16865C] mt-0.5">
                    <CurrencyText paise={activeSeriesObj.payout_paise} />
                  </div>
                </div>
                <div>
                  <div className="text-[#758195]">{tr("Company Cut (4%)")}</div>
                  <div className="font-semibold text-sm text-[#14243A] mt-0.5">
                    <CurrencyText paise={activeSeriesObj.company_cut_paise} />
                  </div>
                </div>
                <div>
                  <div className="text-[#758195]">{tr("Active Groups")}</div>
                  <div className="font-bold text-sm text-[#14243A] mt-0.5">
                    {activeSeriesGroups.filter((g) => g.status === 'ACTIVE').length} / {activeSeriesGroups.length}
                  </div>
                </div>
              </div>
            </Card>

            {enrollSuccess && (
              <div className="p-3.5 rounded-lg bg-[#16865C]/10 border border-[#16865C]/30 text-xs text-[#106344] flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-start gap-2">
                  <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                  <div>
                    <div className="font-bold">{tr('Member added successfully.')}</div>
                    <div className="mt-0.5">
                      {enrollSuccess.customerName} ({enrollSuccess.customerCode}) · {enrollSuccess.groupName} ·{' '}
                      {tr('Member #')}: <strong>{enrollSuccess.membershipCode}</strong> ·{' '}
                      {tr('Withdrawal Month')}: <strong>{enrollSuccess.withdrawalMonth ? `${tr('Month')} ${enrollSuccess.withdrawalMonth}` : tr('Assigned later by Admin')}</strong>
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setEnrollSuccess(null)}
                  className="text-[#106344] hover:underline font-semibold cursor-pointer"
                >
                  {tr('Dismiss')}
                </button>
              </div>
            )}

            <FixedSeriesGroupList
              series={activeSeriesObj}
              groups={groups}
              canManage={hasPermission('fixed_chit.manage')}
              onOpenMembers={openMembers}
              onCreateGroup={() => openGroupForm(activeSeriesObj.series_code)}
            />
          </div>
        )
      ) : (
        <div className="space-y-5">
          {/* Header & Actions */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="text-xs text-[#758195]">
              {tr("Select a series to view groups and available seats.")}
            </div>
            {hasPermission('fixed_chit.manage') && (
              <div className="flex items-center gap-2">
                <Button
                  variant="secondary"
                  size="sm"
                  icon={<Plus className="w-3.5 h-3.5" />}
                  onClick={() => openGroupForm('A')}
                >
                  {tr("New Fixed Group")}
                </Button>
              </div>
            )}
          </div>

          {enrollSuccess && (
            <div className="p-3.5 rounded-lg bg-[#16865C]/10 border border-[#16865C]/30 text-xs text-[#106344] flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-start gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" />
                <div>
                  <div className="font-bold">{tr('Member added successfully.')}</div>
                  <div className="mt-0.5">
                    {enrollSuccess.customerName} ({enrollSuccess.customerCode}) · {enrollSuccess.groupName} ·{' '}
                    {tr('Member #')}: <strong>{enrollSuccess.membershipCode}</strong> ·{' '}
                    {tr('Withdrawal Month')}: <strong>{enrollSuccess.withdrawalMonth ? `${tr('Month')} ${enrollSuccess.withdrawalMonth}` : tr('Assigned later by Admin')}</strong>
                  </div>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setEnrollSuccess(null)}
                className="text-[#106344] hover:underline font-semibold cursor-pointer"
              >
                {tr('Dismiss')}
              </button>
            </div>
          )}

          {/* Four Series Cards (navigates to dedicated Series Group List page) */}
          <FixedSeriesCards
            seriesList={seriesList}
            groups={groups}
            onSelectSeries={selectSeries}
          />
        </div>
      )}

      {/* Disburse Payout Modal */}
      <Modal
        open={payoutModalOpen && Boolean(activeMemberForPayout)}
        onClose={() => setPayoutModalOpen(false)}
        title={tr("Record fixed chit payout")}
        subtitle={
          activeMemberForPayout
            ? `${tr('Series')} ${activeMemberForPayout.series_code} · ${tr('Month')} ${activeMemberForPayout.withdrawal_month} · 96% ${tr('Payout')}`
            : undefined
        }
        size="sm"
      >
        <form onSubmit={handleDisbursePayout} className="space-y-3.5">
          {payoutError && <ErrorBanner message={payoutError} />}
          {activeMemberForPayout && (
            <div className="p-3 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] text-xs space-y-1">
              <div className="flex justify-between">
                <span className="text-[#758195]">{tr("Recipient:")}</span>
                <span className="font-semibold">
                  {activeMemberForPayout.is_shared
                    ? `${activeMemberForPayout.slot_holder_name || activeMemberForPayout.customer_name} & ${activeMemberForPayout.secondary_slot_holder_name || activeMemberForPayout.secondary_customer_name || ''}`
                    : activeMemberForPayout.customer_name}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-[#758195]">{tr("Payout Amount:")}</span>
                <span className="font-bold text-[#16865C]">
                  <CurrencyText paise={activeMemberForPayout.payout_amount_paise} />
                </span>
              </div>
              {Boolean(activeMemberForPayout.is_shared) && (() => {
                const split = splitAmountBySharePct(
                  activeMemberForPayout.payout_amount_paise,
                  activeMemberForPayout.primary_share_pct ?? 50,
                );
                return (
                  <div className="pt-1.5 mt-1.5 border-t border-slate-200 space-y-1 text-[11px]">
                    <div className="flex justify-between">
                      <span>{activeMemberForPayout.slot_holder_name || activeMemberForPayout.customer_name} ({split.firstPct}%)</span>
                      <strong>{formatINR(split.firstPaise)}</strong>
                    </div>
                    <div className="flex justify-between">
                      <span>{activeMemberForPayout.secondary_slot_holder_name || activeMemberForPayout.secondary_customer_name || tr('Second Member')} ({split.secondPct}%)</span>
                      <strong>{formatINR(split.secondPaise)}</strong>
                    </div>
                  </div>
                );
              })()}
            </div>
          )}
          <InputField
            label={tr("Payout date")}
            type="date"
            required
            min={payoutUnlockDate}
            max={today}
            value={payoutDate}
            onChange={(e) => setPayoutDate(e.target.value)}
          />
          <SelectField
            label={tr("Payout method")}
            value={payoutMethod}
            onChange={(e) => setPayoutMethod(e.target.value as typeof payoutMethod)}
          >
            <option value="BANK_TRANSFER">{tr("Bank Transfer (NEFT/RTGS/IMPS)")}</option>
            <option value="UPI">UPI</option>
            <option value="CHEQUE">{tr("Cheque")}</option>
            <option value="CASH">{tr("Cash")}</option>
            <option value="OTHER">{tr("Other")}</option>
          </SelectField>
          <InputField
            label={tr("Transaction / Cheque Reference")}
            value={payoutRef}
            onChange={(e) => setPayoutRef(e.target.value)}
            placeholder={tr("UTR or Cheque number")}
          />
          <div className="flex flex-wrap justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setPayoutModalOpen(false)}>
              {tr("Cancel")}
            </Button>
            <Button type="submit" icon={<Wallet size={16} />} loading={payoutSaving}>
              {tr("Confirm Payout")}
            </Button>
          </div>
        </form>
      </Modal>

      {/* New Group Modal */}
      <Modal
        open={groupModalOpen}
        onClose={() => setGroupModalOpen(false)}
        title={tr("Create Fixed Chit Group")}
        size="sm"
      >
        <form onSubmit={handleCreateGroup} className="space-y-4">
          {groupError && <ErrorBanner message={groupError} />}
          <SelectField
            label={tr("Fixed Chit Series")}
            value={groupForm.seriesCode}
            onChange={e => {
              const seriesCode = e.target.value as FixedSeriesCode;
              setGroupError(null);
              setGroupForm({
                ...groupForm,
                seriesCode,
                groupNumber: parseFixedGroupNumber(unusedGroupName(seriesCode, names), seriesCode) || 1,
              });
            }}
          >
            {seriesList.map(s => <option key={s.series_code} value={s.series_code}>
              {tr('Series')} {s.series_code} · {formatINR(s.chit_value_paise)}
            </option>)}
          </SelectField>
          <div className="space-y-1.5">
            <InputField
              label={tr('Series Group Number')}
              type="number"
              min="1"
              step="1"
              required
              value={groupForm.groupNumber || ''}
              onChange={(e) => {
                setGroupError(null);
                setGroupForm({ ...groupForm, groupNumber: Number(e.target.value) });
              }}
            />
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600">
              <span>
                {tr('Group Name')}:{' '}
                <strong className="text-[#14243A]">
                  {groupForm.groupNumber > 0 ? `${groupForm.seriesCode}${groupForm.groupNumber}` : '—'}
                </strong>
              </span>
              <button
                type="button"
                className="text-blue-700 hover:underline font-semibold cursor-pointer"
                onClick={() => {
                  setGroupError(null);
                  setGroupForm({
                    ...groupForm,
                    groupNumber: parseFixedGroupNumber(suggestedGroupName, groupForm.seriesCode) || 1,
                  });
                }}
              >
                {tr('Use next available')}: {suggestedGroupName}
              </button>
            </div>
          </div>
          <InputField
            label={tr("Group start date")}
            type="date"
            required
            value={groupForm.startDate}
            onChange={(e) => setGroupForm({ ...groupForm, startDate: e.target.value })}
          />
          <div className="rounded-md bg-slate-50 border border-slate-200 p-2.5 text-xs text-slate-600">
            {tr('Month 1 is reserved for the company. Multiple customers can collect in any Month 2–20, and withdrawal months can be set or edited anytime.')}
          </div>
          <div className="flex flex-wrap justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setGroupModalOpen(false)}>
              {tr("Cancel")}
            </Button>
            <Button type="submit" loading={groupSaving}>
              {tr("Create Group")}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Add Member Modal */}
      <Modal
        open={regModalOpen}
        onClose={() => { if (!regSaving) setRegModalOpen(false); }}
        title={selectedCustomerId ? tr("Confirm") : tr("Add Member")}
        size="sm"
      >
        <form onSubmit={handleRegisterMember} className="space-y-4">
          {regError && <ErrorBanner message={regError} />}
          <MemberPicker
            kind="fixed"
            groupId={regForm.groupId}
            selected={selectedCustomerId}
            selectedCustomer={selectedCustomerObj}
            onSelect={(id, c) => {
              if (regSaving) return;
              setSelectedCustomerId(id);
              setSelectedCustomerObj(c ?? null);
              setSlotMode('direct');
              setIndirectCustomerId(c?.indirect_customers?.[0]?.id ?? '');
              setNewIndirectName('');
              setRegError(null);
              if (id === null) {
                setSharedState(createInitialSharedMembershipState());
              } else if (
                sharedState.secondaryCustomerId !== null &&
                Number(id) === Number(sharedState.secondaryCustomerId)
              ) {
                setSharedState((prev) => ({
                  ...prev,
                  secondaryCustomerId: null,
                  secondaryCustomerObj: null,
                  secondarySlotMode: 'direct',
                  secondaryIndirectCustomerId: '',
                  secondaryNewIndirectName: '',
                }));
              }
            }}
          />
          {selectedCustomerId !== null && (
            <>
              <IndirectSlotSelector
                customer={selectedCustomerObj}
                mode={slotMode}
                indirectCustomerId={indirectCustomerId}
                newIndirectName={newIndirectName}
                onChangeMode={setSlotMode}
                onChangeIndirectCustomerId={setIndirectCustomerId}
                onChangeNewIndirectName={setNewIndirectName}
              />
              <SharedMembershipSelector
                kind="fixed"
                groupId={regForm.groupId}
                primaryCustomerId={selectedCustomerId}
                state={sharedState}
                disabled={regSaving}
                onChange={(next) => {
                  setSharedState(next);
                  setRegError(null);
                }}
              />
              <SelectField
                label={tr("Withdrawal Month (Optional · Month 2–20)")}
                value={regForm.withdrawalMonth || ''}
                onChange={(e) => setRegForm({ ...regForm, withdrawalMonth: Number(e.target.value) || 0 })}
              >
                <option value="">{tr('Assign later (Optional — Admin can set anytime)')}</option>
                {Array.from({ length: 19 }, (_, i) => i + 2).map((m) => (
                  <option key={m} value={m}>
                    {tr("Month")} {m}
                  </option>
                ))}
              </SelectField>
              <p className="text-[11px] text-[#758195]">
                {tr('Month 1 is reserved for the company. Any number of customers can collect in any Month 2–20, and withdrawal month can be edited anytime.')}
              </p>
              <div className="flex flex-wrap justify-end gap-2">
                <Button type="button" variant="secondary" disabled={regSaving} onClick={() => setRegModalOpen(false)}>
                  {tr("Cancel")}
                </Button>
                <Button type="submit" loading={regSaving} disabled={regSaving}>
                  {tr("Add Member")}
                </Button>
              </div>
            </>
          )}
        </form>
      </Modal>

      <Modal
        open={editMonthOpen}
        onClose={() => { if (!editMonthSaving) setEditMonthOpen(false); }}
        title={tr('Edit Withdrawal Month')}
        subtitle={memberDetail ? `${memberDetail.membership.customer_name} · ${memberDetail.membership.group_name}` : undefined}
        size="sm"
      >
        <form onSubmit={handleSaveWithdrawalMonth} className="space-y-4">
          {editMonthError && <ErrorBanner message={editMonthError} />}
          <SelectField
            label={tr('Withdrawal Month (Month 1 reserved for company)')}
            value={editMonthDraft}
            onChange={(e) => setEditMonthDraft(e.target.value)}
          >
            <option value="">{tr('Not assigned yet (BEFORE schedule applies)')}</option>
            {Array.from({ length: 19 }, (_, i) => i + 2).map((m) => (
              <option key={m} value={m}>
                {tr('Month')} {m}
              </option>
            ))}
          </SelectField>
          <p className="text-[11px] text-[#758195]">
            {tr('Any number of customers can collect during Months 2–20. Unpaid installments adjust automatically.')}
          </p>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" disabled={editMonthSaving} onClick={() => setEditMonthOpen(false)}>
              {tr('Cancel')}
            </Button>
            <Button type="submit" loading={editMonthSaving}>
              {tr('Save Withdrawal Month')}
            </Button>
          </div>
        </form>
      </Modal>

      <Modal
        open={Boolean(deleteTarget)}
        onClose={() => { if (!deleteSaving) setDeleteTarget(null); }}
        title={deleteTarget?.kind === 'group' ? tr('Delete Fixed Chit Group') : tr('Remove Fixed Chit Membership')}
        subtitle={deleteTarget?.label}
        size="sm"
      >
        <div className="space-y-4 text-xs">
          {deleteError && <ErrorBanner message={deleteError} />}
          <p className="text-[#475569]">
            {deleteTarget?.kind === 'group'
              ? tr('Groups can only be deleted when no member enrollments remain inside the group.')
              : tr('Memberships can only be removed when no payments or payouts have been recorded against them.')}
          </p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="secondary" disabled={deleteSaving} onClick={() => setDeleteTarget(null)}>
              {tr('Cancel')}
            </Button>
            <Button
              type="button"
              variant="danger"
              loading={deleteSaving}
              icon={<Trash2 className="w-3.5 h-3.5" />}
              onClick={async () => {
                if (!deleteTarget) return;
                setDeleteSaving(true);
                setDeleteError(null);
                try {
                  if (deleteTarget.kind === 'group') {
                    await api.delete(`/api/fixed-chit/groups/${deleteTarget.id}`);
                    setSelectedGroupId(null);
                  } else {
                    await api.delete(`/api/fixed-chit/memberships/${deleteTarget.id}`);
                    setSelectedMembershipId(null);
                    setMemberDetail(null);
                  }
                  setDeleteTarget(null);
                  await loadAll();
                } catch (err) {
                  setDeleteError(err instanceof Error ? err.message : tr('Delete operation blocked.'));
                } finally {
                  setDeleteSaving(false);
                }
              }}
            >
              {tr('Confirm Delete')}
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
