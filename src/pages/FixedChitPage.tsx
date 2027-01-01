import { PaymentStatusFilter, type PaymentFilter } from '@/components/PaymentStatusFilter';
import { FixedCollections, defaultCollectionMonth } from '@/components/FixedCollections';
import { DateDDMMYYYYInput } from '@/components/ui/DateDDMMYYYYInput';
import {
  evaluateGroupMembershipCapacity,
  FIXED_CAPACITY,
  getMinimumPlanCapacity,
  getMinimumPlanDuration,
  parseFixedGroupNumber,
  sortFixedGroupsNaturally,
  unusedGroupName,
} from '@shared/fixedGroups';
import { FIXED_E_PLANS, type FixedEPlanDefinition } from '@shared/fixedChitData';
import { t as tr } from '@/lib/language';
import { normalizeFixedSeriesParam } from '@/lib/routing';
import { businessNow, formatDateDDMMYYYY } from '@shared/businessDate';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  Calendar,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  Layers,
  Pencil,
  Plus,
  RotateCcw,
  Save,
  Search,
  SlidersHorizontal,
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
import type { FixedPlanCode, FixedScheduleRow, FixedSeriesCode } from '@shared/types';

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
  plan_code?: FixedPlanCode;
  duration_months?: number;
  member_capacity?: number;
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
  direct_customer_name?: string;
  slot_holder_name?: string | null;
  customer_code: string;
  customer_mobile?: string;
  is_shared?: boolean | number;
  secondary_customer_id?: number | null;
  secondary_customer_name?: string | null;
  secondary_direct_customer_name?: string | null;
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
  plan_code?: FixedPlanCode;
  duration_months?: number;
  member_capacity?: number;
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
        const isSeriesE = s.series_code === 'E';
        return (
          <button
            key={s.series_code}
            type="button"
            onClick={() => onSelectSeries(s.series_code)}
            className="group min-w-0 text-left bg-white rounded-xl p-5 sm:px-6 shadow-card transition-all cursor-pointer border border-[#E2E8F0] hover:border-[#3676B8] hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3676B8]"
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone="navy"><span className="text-base font-semibold">{tr("Series")} {s.series_code}</span></Badge>
                {isSeriesE && (
                  <Badge tone="warning">{tr("E-20 & E-25 Expandable")}</Badge>
                )}
              </div>
              <span className="text-sm text-slate-600">
                {isSeriesE ? tr("Min 20 / 25+ Months") : `${s.duration_months} ${tr("Months")}`}
              </span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 mt-3">
              <div className="text-2xl font-bold text-[#182230] tabular-nums">
                <CurrencyText paise={s.chit_value_paise} />
              </div>
              <span className="text-sm font-semibold text-[#1D5A9A]">{tr("Groups")} · {seriesGroupCount}</span>
            </div>
            {isSeriesE ? (
              <>
                <div className="mt-3 pt-3 border-t border-slate-100 flex flex-wrap gap-x-2 justify-between text-sm">
                  <span className="text-slate-600">{tr("E-20 Plan")}</span>
                  <span className="font-semibold text-[#16865C]">
                    {tr("Min 20 Mo · ₹21,000/mo")}
                  </span>
                </div>
                <div className="flex flex-wrap gap-x-2 justify-between text-sm mt-1.5">
                  <span className="text-slate-600">{tr("E-25 Plan")}</span>
                  <span className="font-medium text-[#182230]">
                    {tr("Min 25 Mo · ₹16,000/mo")}
                  </span>
                </div>
              </>
            ) : (
              <>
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
              </>
            )}
            <div className="mt-3 pt-2.5 border-t border-slate-100 flex items-center justify-between text-xs font-semibold text-[#1D5A9A]">
              <span>{isSeriesE ? tr("Choose E-20 or E-25 Plan") : tr("View Groups")}</span>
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
  selectedPlanFilter,
  onSelectPlanFilter,
  onOpenMembers,
  onAddMember,
  onCreateGroup,
  onExpandGroup,
}: {
  series: FixedSeriesSummaryRow;
  groups: FixedGroupSummaryRow[];
  canManage: boolean;
  selectedPlanFilter?: 'ALL' | 'E20' | 'E25';
  onSelectPlanFilter?: (plan: 'ALL' | 'E20' | 'E25') => void;
  onOpenMembers: (groupId: number, startDate?: string) => void;
  onAddMember?: (group: FixedGroupSummaryRow) => void;
  onCreateGroup: () => void;
  onExpandGroup?: (group: FixedGroupSummaryRow) => void;
}) {
  const isSeriesE = series.series_code === 'E';
  const allSeriesRows = sortFixedGroupsNaturally(
    groups.filter((group) => group.series_code === series.series_code),
  );
  const activeFilter = isSeriesE ? (selectedPlanFilter ?? 'ALL') : 'ALL';
  const tableRows = isSeriesE && activeFilter !== 'ALL'
    ? allSeriesRows.filter((group) => (group.plan_code || 'E20') === activeFilter)
    : allSeriesRows;

  const listTitle = isSeriesE
    ? activeFilter === 'ALL'
      ? `${tr("Series")} E · ${tr("All E-Series Groups")}`
      : `${tr("Series")} E (${activeFilter === 'E20' ? 'E-20' : 'E-25'}) · ${tr("Fixed Chit Groups")}`
    : `${tr("Series")} ${series.series_code} · ${tr("Fixed Chit Groups")}`;

  const e20Count = allSeriesRows.filter((g) => (g.plan_code || 'E20') === 'E20').length;
  const e25Count = allSeriesRows.filter((g) => g.plan_code === 'E25').length;

  return (
    <Card
      title={listTitle}
      action={
        isSeriesE && onSelectPlanFilter ? (
          <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label={tr("Filter E-Series Groups by Plan")}>
            <Button
              size="sm"
              variant={activeFilter === 'ALL' ? 'primary' : 'secondary'}
              onClick={() => onSelectPlanFilter('ALL')}
            >
              {tr("All E-Series Groups")} ({allSeriesRows.length})
            </Button>
            <Button
              size="sm"
              variant={activeFilter === 'E20' ? 'primary' : 'secondary'}
              onClick={() => onSelectPlanFilter('E20')}
            >
              E-20 ({e20Count})
            </Button>
            <Button
              size="sm"
              variant={activeFilter === 'E25' ? 'primary' : 'secondary'}
              onClick={() => onSelectPlanFilter('E25')}
            >
              E-25 ({e25Count})
            </Button>
          </div>
        ) : undefined
      }
      noPadding
    >
      <div className="overflow-x-auto">
        <table className="w-full text-left text-sm whitespace-nowrap">
          <thead className="bg-slate-50 text-xs text-slate-600">
            <tr>
              {[
                'Group Name',
                ...(isSeriesE ? ['Plan & Duration'] : []),
                'Members',
                'Minimum Required',
                'Group Start Date',
                'Status',
                'Actions',
              ].map((h) => (
                <th className="px-3 py-3" key={h}>{tr(h)}</th>
              ))}
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {!tableRows.length && (
              <tr>
                <td colSpan={isSeriesE ? 7 : 6} className="p-8 text-center text-slate-600">
                  <div>
                    {isSeriesE && activeFilter !== 'ALL'
                      ? `${tr('No')} ${activeFilter === 'E20' ? 'E-20' : 'E-25'} ${tr('groups created yet.')}`
                      : tr('No groups created in this series yet.')}
                  </div>
                  {canManage && (
                    <div className="mt-3 flex flex-wrap justify-center gap-2">
                      {isSeriesE && activeFilter !== 'ALL' && onSelectPlanFilter && (
                        <Button size="sm" variant="secondary" onClick={() => onSelectPlanFilter('ALL')}>
                          {tr("All E-Series Groups")}
                        </Button>
                      )}
                      <Button size="sm" variant="secondary" icon={<Plus className="w-3.5 h-3.5" />} onClick={onCreateGroup}>
                        {isSeriesE
                          ? activeFilter === 'ALL'
                            ? tr("New E-Series Group")
                            : `${tr("New")} ${activeFilter === 'E20' ? 'E-20' : 'E-25'} ${tr("Group")}`
                          : tr("New Fixed Group")}
                      </Button>
                    </div>
                  )}
                </td>
              </tr>
            )}
            {tableRows.map((group) => {
              const used = Number(group.member_count ?? 0);
              const activeCount = Number(group.active_members ?? used);
              const minRequired = getMinimumPlanCapacity(group.plan_code);
              const duration = Number(group.duration_months || series.duration_months || 20);
              const minDur = group.plan_code === 'E25' ? 25 : 20;
              const belowMin = activeCount < minRequired;
              return (
                <tr key={group.id} className="hover:bg-slate-50">
                  <td className="px-3 py-3 font-semibold text-[#14243A]">
                    <button type="button" className="text-blue-700 hover:underline cursor-pointer" onClick={() => onOpenMembers(group.id, group.start_date)}>
                      {group.group_name}
                    </button>
                  </td>
                  {isSeriesE && (
                    <td className="px-3">
                      <div className="flex items-center gap-1.5">
                        <Badge tone={group.plan_code === 'E25' ? 'warning' : 'navy'}>
                          {group.plan_code === 'E25' ? 'E-25' : 'E-20'}
                        </Badge>
                        <span className="text-xs font-medium text-slate-700 tabular-nums">
                          {duration} {tr("Mo")}
                        </span>
                        {duration > minDur && (
                          <Badge tone="success">+{duration - minDur} {tr("Ext")}</Badge>
                        )}
                      </div>
                    </td>
                  )}
                  <td className="px-3 tabular-nums font-medium text-[#182230]">{used}</td>
                  <td className="px-3 tabular-nums text-slate-600">{minRequired}</td>
                  <td className="px-3 tabular-nums">{group?.start_date ? formatDateDDMMYYYY(group.start_date) : '—'}</td>
                  <td className="px-3">
                    {group.status === 'ACTIVE'
                      ? belowMin
                        ? <Badge tone="warning">{tr('Below Minimum')}</Badge>
                        : <Badge tone="success">{tr('Minimum Met')}</Badge>
                      : statusBadge(group.status)}
                  </td>
                  <td className="px-3 py-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Button size="sm" variant="secondary" onClick={() => onOpenMembers(group.id, group.start_date)}>
                        {tr('View Members')}
                      </Button>
                      {canManage && group.status === 'ACTIVE' && (
                        <Button
                          size="sm"
                          icon={<Plus className="w-3.5 h-3.5" />}
                          onClick={() => onAddMember?.(group)}
                        >
                          {tr('Add Member')}
                        </Button>
                      )}
                      {isSeriesE && onExpandGroup && (
                        <Button
                          size="sm"
                          variant="secondary"
                          icon={<SlidersHorizontal className="w-3.5 h-3.5" />}
                          onClick={() => onExpandGroup(group)}
                        >
                          {canManage ? tr('Schedule & Expand') : tr('Schedule')}
                        </Button>
                      )}
                    </div>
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
  const [eSeriesPlans, setESeriesPlans] = useState<FixedEPlanDefinition[]>([FIXED_E_PLANS.E20, FIXED_E_PLANS.E25]);
  const [selectedEPlan, setSelectedEPlan] = useState<'ALL' | 'E20' | 'E25'>('ALL');
  const [schedulePreviewPlan, setSchedulePreviewPlan] = useState<'E20' | 'E25' | null>(null);
  const [chooseEPlanModalOpen, setChooseEPlanModalOpen] = useState(false);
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
  const customerDetailsRef = useRef<HTMLElement | null>(null);
  const [memberDetailError, setMemberDetailError] = useState<string | null>(null);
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
  const [groupForm, setGroupForm] = useState<{
    seriesCode: FixedSeriesCode;
    planCode: FixedPlanCode | '';
    groupNumber: number;
    startDate: string;
    enforceUniqueWithdrawalMonth: boolean;
    durationMonths: number;
    memberCapacity: number;
    extensionReason: string;
    extensionRows: Array<{
      monthNumber: number;
      beforeRupees: string;
      afterRupees: string;
      payoutRupees: string;
      notes: string;
    }>;
  }>({
    seriesCode: 'A',
    planCode: 'STANDARD_20',
    groupNumber: 1,
    startDate: businessNow().date,
    enforceUniqueWithdrawalMonth: false,
    durationMonths: 20,
    memberCapacity: 20,
    extensionReason: '',
    extensionRows: [],
  });
  const [groupSaving, setGroupSaving] = useState(false);
  const [groupError, setGroupError] = useState<string | null>(null);

  // Expand / Schedule Modal (Series E)
  const [expandGroup, setExpandGroup] = useState<FixedGroupRow | null>(null);
  const [expandSchedule, setExpandSchedule] = useState<Array<FixedScheduleRow & { notes?: string | null }>>([]);
  const [expandLogs, setExpandLogs] = useState<Array<{
    id: number;
    action_type: string;
    previous_duration_months: number;
    new_duration_months: number;
    previous_capacity: number;
    new_capacity: number;
    month_number: number | null;
    before_amount_paise: number | null;
    after_amount_paise: number | null;
    payout_amount_paise: number | null;
    reason: string;
    changed_by_name?: string | null;
    created_at: string;
  }>>([]);
  const [expandLoading, setExpandLoading] = useState(false);
  const [expandSaving, setExpandSaving] = useState(false);
  const [expandError, setExpandError] = useState<string | null>(null);
  const [expandSuccessMsg, setExpandSuccessMsg] = useState<string | null>(null);
  const [expandForm, setExpandForm] = useState<{
    newDurationMonths: number;
    newMemberCapacity: number;
    applyToExistingActiveMembers: boolean;
    reason: string;
    extensionRows: Array<{
      monthNumber: number;
      beforeRupees: string;
      afterRupees: string;
      payoutRupees: string;
      notes: string;
    }>;
  }>({
    newDurationMonths: 20,
    newMemberCapacity: 20,
    applyToExistingActiveMembers: false,
    reason: '',
    extensionRows: [],
  });
  const [editExtMonthDraft, setEditExtMonthDraft] = useState<{
    monthNumber: number;
    beforeRupees: string;
    afterRupees: string;
    payoutRupees: string;
    reason: string;
  } | null>(null);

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

  // Edit Fixed Group Capacity Modal (all series)
  const [editCapOpen, setEditCapOpen] = useState(false);
  const [editCapValue, setEditCapValue] = useState<number>(20);
  const [editCapSaving, setEditCapSaving] = useState(false);
  const [editCapError, setEditCapError] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [seriesRes, groupsRes, memRes] = await Promise.all([
        api.get<{
          series: FixedSeriesRow[];
          eSeriesPlans?: FixedEPlanDefinition[];
        }>('/api/fixed-chit/series'),
        api.get<{ groups: FixedGroupRow[] }>('/api/fixed-chit/groups'),
        api.get<{ memberships: FixedMembershipRow[] }>('/api/fixed-chit/memberships'),
      ]);
      setSeriesList(seriesRes.series);
      if (seriesRes.eSeriesPlans?.length) {
        setESeriesPlans(seriesRes.eSeriesPlans);
      }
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
    setMemberDetailError(null);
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
      setMemberDetailError(err instanceof Error ? err.message : tr("Failed to load schedule"));
    }
  }, []);

  const openMembershipDetails = useCallback((id: number) => {
    setMemberDetail(null);
    setMemberDetailError(null);
    setSelectedMembershipId(id);
  }, []);

  useEffect(() => {
    if (selectedMembershipId) void loadMembershipDetail(selectedMembershipId);
  }, [selectedMembershipId, loadMembershipDetail]);

  useEffect(() => {
    if (selectedMembershipId !== null || selectedGroupId !== null) {
      if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
        window.scrollTo({ top: 0, behavior: 'auto' });
      }
      customerDetailsRef.current?.scrollIntoView?.({ block: 'start', behavior: 'auto' });
    }
  }, [selectedMembershipId, selectedGroupId]);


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
    setSelectedEPlan('ALL');
    setSchedulePreviewPlan(null);
  }, [activeSeriesParam, resolvedSeriesCode]);

  const syncExtensionRowsForTarget = (
    minDuration: number,
    targetDuration: number,
    existing: Array<{
      monthNumber: number;
      beforeRupees: string;
      afterRupees: string;
      payoutRupees: string;
      notes: string;
    }>,
  ) => {
    const map = new Map(existing.map((r) => [r.monthNumber, r]));
    const rows: typeof existing = [];
    for (let m = minDuration + 1; m <= targetDuration; m++) {
      rows.push(
        map.get(m) ?? {
          monthNumber: m,
          beforeRupees: '',
          afterRupees: '',
          payoutRupees: '',
          notes: '',
        },
      );
    }
    return rows;
  };

  const handleCreateGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    const num = Number(groupForm.groupNumber);
    if (!Number.isSafeInteger(num) || num < 1) {
      setGroupError(tr('Enter a valid positive series group number (1 or higher).'));
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(groupForm.startDate)) {
      setGroupError(tr('Enter a valid Group Start Date in DD/MM/YYYY format (e.g., 15/02/2027).'));
      return;
    }
    const proposedName = `${groupForm.seriesCode}${num}`;
    if (names.includes(proposedName)) {
      setGroupError(`${proposedName} ${tr('already exists in this series. Choose another number.')}`);
      return;
    }
    const isSeriesE = groupForm.seriesCode === 'E';
    if (isSeriesE && groupForm.planCode !== 'E20' && groupForm.planCode !== 'E25') {
      setGroupError(tr('Please select an E-Series plan (E-20 or E-25).'));
      return;
    }
    const planCode: FixedPlanCode = isSeriesE ? (groupForm.planCode as 'E20' | 'E25') : 'STANDARD_20';
    const minDuration = getMinimumPlanDuration(planCode);
    const minCapacity = getMinimumPlanCapacity(planCode);
    const durationMonths = isSeriesE ? Number(groupForm.durationMonths) : 20;
    const memberCapacity = Number(groupForm.memberCapacity);

    if (!Number.isSafeInteger(durationMonths) || durationMonths < minDuration) {
      setGroupError(`${planCode} requires at least ${minDuration} months.`);
      return;
    }
    if (!Number.isSafeInteger(memberCapacity) || memberCapacity < minCapacity) {
      setGroupError(`Minimum membership requirement for Series ${groupForm.seriesCode} is ${minCapacity} members.`);
      return;
    }

    const extensionSchedules: Array<{
      monthNumber: number;
      beforeAmountPaise: number;
      afterAmountPaise: number;
      payoutAmountPaise: number;
      notes?: string;
    }> = [];
    if (isSeriesE && durationMonths > minDuration) {
      for (const row of groupForm.extensionRows) {
        const beforeR = Number(row.beforeRupees);
        const afterR = Number(row.afterRupees);
        const payoutR = Number(row.payoutRupees);
        if (
          !Number.isInteger(beforeR) || beforeR <= 0 ||
          !Number.isInteger(afterR) || afterR <= 0 ||
          !Number.isInteger(payoutR) || payoutR <= 0
        ) {
          setGroupError(`Enter whole-rupee Before Lift, After Lift, and Payout amounts for Month ${row.monthNumber}.`);
          return;
        }
        extensionSchedules.push({
          monthNumber: row.monthNumber,
          beforeAmountPaise: beforeR * 100,
          afterAmountPaise: afterR * 100,
          payoutAmountPaise: payoutR * 100,
          notes: row.notes.trim() || undefined,
        });
      }
    }

    setGroupError(null);
    setGroupSaving(true);
    try {
      const target = (await api.post<{ group: FixedGroupRow }>('/api/fixed-chit/groups', {
        seriesCode: groupForm.seriesCode,
        planCode,
        groupNumber: num,
        startDate: groupForm.startDate,
        enforceUniqueWithdrawalMonth: groupForm.enforceUniqueWithdrawalMonth,
        memberCapacity,
        ...(isSeriesE
          ? {
              durationMonths,
              extensionReason: groupForm.extensionReason.trim() || undefined,
              extensionSchedules,
            }
          : {}),
      })).group;
      setGroupModalOpen(false);
      pendingGroupOpenRef.current = { seriesCode: groupForm.seriesCode, groupId: target.id };
      selectSeries(groupForm.seriesCode);
      openMembers(target.id, target.start_date, target.duration_months);
      await loadAll();
    } catch (err) {
      setGroupError(err instanceof Error ? err.message : tr("Failed to create group"));
    } finally {
      setGroupSaving(false);
    }
  };

  const openExpandModal = async (target: FixedGroupRow) => {
    const curDuration = Number(target.duration_months || 20);
    const curCapacity = Number(target.member_capacity || 20);
    setExpandGroup(target);
    setExpandError(null);
    setExpandSuccessMsg(null);
    setEditExtMonthDraft(null);
    setExpandForm({
      newDurationMonths: curDuration,
      newMemberCapacity: curCapacity,
      applyToExistingActiveMembers: false,
      reason: '',
      extensionRows: [],
    });
    setExpandLoading(true);
    try {
      const res = await api.get<{
        group: FixedGroupRow;
        schedule: Array<FixedScheduleRow & { notes?: string | null }>;
        extensionLogs: typeof expandLogs;
      }>(`/api/fixed-chit/groups/${target.id}/schedule`);
      setExpandGroup(res.group);
      setExpandSchedule(res.schedule);
      setExpandLogs(res.extensionLogs || []);
      const d = Number(res.group.duration_months || curDuration);
      const c = Number(res.group.member_capacity || curCapacity);
      setExpandForm({
        newDurationMonths: d,
        newMemberCapacity: c,
        applyToExistingActiveMembers: false,
        reason: '',
        extensionRows: [],
      });
    } catch (err) {
      setExpandError(err instanceof Error ? err.message : tr('Failed to load group schedule.'));
    } finally {
      setExpandLoading(false);
    }
  };

  const handleExpandGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!expandGroup || expandSaving) return;
    const curDuration = Number(expandGroup.duration_months || 20);
    const curCapacity = Number(expandGroup.member_capacity || 20);
    const nextDuration = Number(expandForm.newDurationMonths);
    const nextCapacity = Number(expandForm.newMemberCapacity);

    if (!Number.isSafeInteger(nextDuration) || nextDuration < curDuration) {
      setExpandError(`New duration must be at least current ${curDuration} months.`);
      return;
    }
    if (!Number.isSafeInteger(nextCapacity) || nextCapacity < curCapacity) {
      setExpandError(`New member capacity must be at least current ${curCapacity} members.`);
      return;
    }
    if (nextDuration === curDuration && nextCapacity === curCapacity) {
      setExpandError(tr('Increase either Duration (Months) or Member Capacity to apply an expansion.'));
      return;
    }
    if (expandForm.reason.trim().length < 5) {
      setExpandError(tr('Enter an audit reason (minimum 5 characters) explaining this expansion.'));
      return;
    }

    const extensionSchedules: Array<{
      monthNumber: number;
      beforeAmountPaise: number;
      afterAmountPaise: number;
      payoutAmountPaise: number;
      notes?: string;
    }> = [];
    if (nextDuration > curDuration) {
      for (const row of expandForm.extensionRows) {
        const beforeR = Number(row.beforeRupees);
        const afterR = Number(row.afterRupees);
        const payoutR = Number(row.payoutRupees);
        if (
          !Number.isInteger(beforeR) || beforeR <= 0 ||
          !Number.isInteger(afterR) || afterR <= 0 ||
          !Number.isInteger(payoutR) || payoutR <= 0
        ) {
          setExpandError(`Month ${row.monthNumber} requires whole-rupee Before Lift, After Lift, and Sum Assured / Bid Payout amounts.`);
          return;
        }
        extensionSchedules.push({
          monthNumber: row.monthNumber,
          beforeAmountPaise: beforeR * 100,
          afterAmountPaise: afterR * 100,
          payoutAmountPaise: payoutR * 100,
          notes: row.notes.trim() || undefined,
        });
      }
    }

    setExpandError(null);
    setExpandSuccessMsg(null);
    setExpandSaving(true);
    try {
      const res = await api.post<{
        group: FixedGroupRow;
        schedule: Array<FixedScheduleRow & { notes?: string | null }>;
        updatedActiveMembersCount: number;
      }>(`/api/fixed-chit/groups/${expandGroup.id}/extend`, {
        newDurationMonths: nextDuration,
        newMemberCapacity: nextCapacity,
        extensionSchedules,
        applyToExistingActiveMembers: expandForm.applyToExistingActiveMembers,
        reason: expandForm.reason.trim(),
      });
      setExpandGroup(res.group);
      setExpandSchedule(res.schedule);
      await loadAll();
      await openExpandModal(res.group);
      setExpandSuccessMsg(
        nextDuration > curDuration
          ? `${tr('Group expanded to')} ${nextDuration} ${tr('Months')} / ${nextCapacity} ${tr('Members')}.${
              res.updatedActiveMembersCount > 0
                ? ` ${res.updatedActiveMembersCount} ${tr('active member schedule(s) updated.')}`
                : ''
            }`
          : `${tr('Member capacity expanded to')} ${nextCapacity} ${tr('members.')}`,
      );
    } catch (err) {
      setExpandError(err instanceof Error ? err.message : tr('Failed to expand group.'));
    } finally {
      setExpandSaving(false);
    }
  };

  const handleSaveExtensionMonth = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!expandGroup || !editExtMonthDraft || expandSaving) return;
    const beforeR = Number(editExtMonthDraft.beforeRupees);
    const afterR = Number(editExtMonthDraft.afterRupees);
    const payoutR = Number(editExtMonthDraft.payoutRupees);
    if (
      !Number.isInteger(beforeR) || beforeR <= 0 ||
      !Number.isInteger(afterR) || afterR <= 0 ||
      !Number.isInteger(payoutR) || payoutR <= 0
    ) {
      setExpandError(tr('Enter valid whole-rupee amounts for Before Lift, After Lift, and Payout.'));
      return;
    }
    if (editExtMonthDraft.reason.trim().length < 5) {
      setExpandError(tr('Enter an audit reason (min 5 characters).'));
      return;
    }
    setExpandError(null);
    setExpandSaving(true);
    try {
      await api.patch(`/api/fixed-chit/groups/${expandGroup.id}/schedule/${editExtMonthDraft.monthNumber}`, {
        beforeAmountPaise: beforeR * 100,
        afterAmountPaise: afterR * 100,
        payoutAmountPaise: payoutR * 100,
        reason: editExtMonthDraft.reason.trim(),
      });
      setEditExtMonthDraft(null);
      await loadAll();
      await openExpandModal(expandGroup);
      setExpandSuccessMsg(`${tr('Month')} ${editExtMonthDraft.monthNumber} ${tr('extension schedule updated.')}`);
    } catch (err) {
      setExpandError(err instanceof Error ? err.message : tr('Unable to update extension month.'));
    } finally {
      setExpandSaving(false);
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

  function openMembers(id: number, start = groups.find(g => g.id === id)?.start_date, durationOverride?: number) {
    const grp = groups.find((g) => g.id === id);
    const dur = Number(durationOverride ?? grp?.duration_months ?? 20);
    const sheetMonths = memberships.filter(m => m.group_id === id && m.source_month_number).map(m => m.source_month_number!);
    setCollectionMonth(sheetMonths.length ? Math.min(...sheetMonths) : defaultCollectionMonth(start || businessNow().date, businessNow().date, dur));

    setSelectedGroupId(id);
    setMemberSearch('');
    setMemberStatusFilter('ALL');
    setEnrollSuccess(null);
  }

  function openGroupForm(seriesCode: FixedSeriesCode, planOverride?: 'E20' | 'E25') {
    if (seriesCode === 'E' && !planOverride && selectedEPlan === 'ALL') {
      setChooseEPlanModalOpen(true);
      return;
    }
    const name = unusedGroupName(seriesCode, names);
    const planCode: FixedPlanCode =
      seriesCode === 'E'
        ? (planOverride ?? (selectedEPlan !== 'ALL' ? selectedEPlan : 'E20'))
        : 'STANDARD_20';
    const minDuration = getMinimumPlanDuration(planCode);
    const minCapacity = getMinimumPlanCapacity(planCode);
    setGroupForm({
      seriesCode,
      planCode,
      groupNumber: Number(name.slice(1)),
      startDate: businessNow().date,
      enforceUniqueWithdrawalMonth: false,
      durationMonths: minDuration,
      memberCapacity: minCapacity,
      extensionReason: '',
      extensionRows: [],
    });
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
        m.direct_customer_name,
        m.slot_holder_name,
        m.customer_mobile,
        m.membership_code,
        m.customer_code,
        m.secondary_customer_name,
        m.secondary_direct_customer_name,
        m.secondary_slot_holder_name,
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

  const selectedGroupCapacity = Number(selectedGroup?.member_capacity || FIXED_CAPACITY);
  const needsSharedMonth = Boolean(selectedGroup?.enforce_unique_withdrawal_month)
    && selectedGroup?.member_count === selectedGroupCapacity - 1 && takenMonths.size === selectedGroupCapacity - 1;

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
    if (selectedMembershipId === null) return null;
    const m = memberDetail?.membership ?? null;

    return (
      <section ref={customerDetailsRef} data-testid="fixed-customer-details-section" className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <Button
              size="sm"
              variant="secondary"
              icon={<ArrowLeft className="w-3.5 h-3.5" />}
              onClick={() => {
                setSelectedMembershipId(null);
                setMemberDetail(null);
                setMemberDetailError(null);
              }}
            >
              {activeGroup
                ? `${tr('Back to')} ${activeGroup.group_name} ${tr('Members')}`
                : tr('Back to Fixed Chit')}
            </Button>
            <h2 className="text-base sm:text-lg font-bold text-[#14243A] flex items-center gap-2">
              <span>{tr('Customer Details')}</span>
              {m && (
                <span className="text-xs sm:text-sm font-semibold text-[#64748B]">
                  · {m.group_name} → {m.customer_name}
                </span>
              )}
            </h2>
          </div>
        </div>

        {memberDetailError ? (
          <ErrorBanner
            message={memberDetailError}
            onRetry={() => {
              if (selectedMembershipId) void loadMembershipDetail(selectedMembershipId);
            }}
          />
        ) : !memberDetail || !m ? (
          <LoadingState label={tr('Loading customer details...')} />
        ) : (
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
        )}
      </section>
    );
  };

  const renderLevel2 = () => {
    if (!activeGroup) return null;
    const groupAllMemberships = memberships.filter((m) => m.group_id === activeGroup.id);
    const totalGroupMembers = groupAllMemberships.filter((m) => m.membership_status !== 'CANCELLED').length;
    const activeMembersCount = groupAllMemberships.filter((m) => m.membership_status === 'ACTIVE').length;
    const completedMembersCount = groupAllMemberships.filter((m) => m.membership_status === 'COMPLETED').length;
    const minRequired = getMinimumPlanCapacity(activeGroup.plan_code);
    const configuredCap = Number(activeGroup.member_capacity || minRequired);
    const capEval = evaluateGroupMembershipCapacity({
      minMembers: minRequired,
      activeMembers: activeMembersCount,
      totalMembers: totalGroupMembers,
      configuredCapacity: configuredCap,
    });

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

          <div className="flex flex-wrap items-center gap-2">
            {activeGroup.series_code === 'E' && (
              <Button
                size="sm"
                variant="secondary"
                icon={<SlidersHorizontal className="w-3.5 h-3.5" />}
                onClick={() => void openExpandModal(activeGroup)}
              >
                {hasPermission('fixed_chit.manage') ? tr('Schedule & Expand') : tr('View Schedule')}
              </Button>
            )}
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
        </div>

        {/* Group Summary Strip */}
        <Card>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-4 text-xs">
            <div>
              <div className="text-[#758195]">{tr("Group Name & ID")}</div>
              <div className="font-bold text-sm text-[#14243A] mt-0.5 flex flex-wrap items-center gap-1.5">
                <span>{activeGroup.group_name}</span>
                {activeGroup.series_code === 'E' && (
                  <Badge tone={activeGroup.plan_code === 'E25' ? 'warning' : 'navy'}>
                    {activeGroup.plan_code === 'E25' ? 'E-25' : 'E-20'}
                  </Badge>
                )}
              </div>
              <div className="text-[11px] text-[#758195]">{activeGroup.group_code}</div>
            </div>
            <div>
              <div className="text-[#758195]">{tr("Chit Value")}</div>
              <div className="font-bold text-sm text-[#182230] mt-0.5">
                <CurrencyText paise={activeGroup.chit_value_paise} />
              </div>
              <div className="text-[11px] text-[#758195]">
                {tr("Series")} {activeGroup.series_code} · {activeGroup.duration_months ?? 20} {tr("Months")}
              </div>
            </div>
            <div>
              <div className="text-[#758195]">{tr("Total Enrolled")}</div>
              <div className="font-bold text-sm text-[#182230] mt-0.5 tabular-nums">
                {totalGroupMembers}
              </div>
              <div className="text-[11px] text-[#758195] tabular-nums">
                {tr("Minimum Required")}: {minRequired} · {tr("No maximum limit")}
              </div>
            </div>
            <div>
              <div className="text-[#758195]">{tr("Active Members")}</div>
              <div className="font-bold text-sm text-[#16865C] mt-0.5 tabular-nums">
                {activeMembersCount}
              </div>
              <div className="text-[11px] text-[#758195]">
                {capEval.minimumMet
                  ? tr('Minimum Met')
                  : `${tr('Need')} ${capEval.remainingToMinimum} ${tr('more for min')} (${minRequired})`}
              </div>
            </div>
            <div>
              <div className="text-[#758195]">{tr("Completed Members")}</div>
              <div className="font-bold text-sm text-[#14243A] mt-0.5 tabular-nums">
                {completedMembersCount}
              </div>
            </div>
            <div>
              <div className="text-[#758195]">{tr("Group Status")}</div>
              <div className="mt-1 flex flex-wrap gap-1.5 items-center">
                {statusBadge(activeGroup.status)}
                {capEval.minimumMet
                  ? <Badge tone="success">{tr('Minimum Met')}</Badge>
                  : <Badge tone="warning">{tr('Below Minimum')}</Badge>}
              </div>
            </div>
          </div>
        </Card>

        {!capEval.minimumMet && (
          <div className="p-3.5 rounded-lg bg-amber-50 border border-amber-300 text-xs text-amber-900">
            <strong>{tr('Minimum membership requirement not met')}:</strong>{' '}
            {tr('Current')}: <strong>{activeMembersCount}</strong> · {tr('Required minimum')}:{' '}
            <strong>{minRequired}</strong>.{' '}
            {tr('Add')} {capEval.remainingToMinimum} {tr('more active membership(s) before group activation or completion.')}
          </div>
        )}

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
          action={hasPermission('fixed_chit.manage') && activeGroup.status === 'ACTIVE' && (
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
            details={openMembershipDetails}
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
      {selectedMembershipId !== null ? (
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
                    onClick={() => openGroupForm(
                      activeSeriesObj.series_code,
                      activeSeriesObj.series_code === 'E' && selectedEPlan !== 'ALL' ? selectedEPlan : undefined,
                    )}
                  >
                    {activeSeriesObj.series_code === 'E'
                      ? selectedEPlan === 'ALL'
                        ? tr("New E-Series Group")
                        : `${tr("New")} ${selectedEPlan === 'E20' ? 'E-20' : 'E-25'} ${tr("Group")}`
                      : tr("New Fixed Group")}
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
                    {activeSeriesObj.series_code === 'E'
                      ? tr("Expandable ₹5 Lakh Fixed Chit · Click E-20 or E-25 to filter by plan")
                      : `${activeSeriesObj.name} · ${activeSeriesObj.duration_months} ${tr("Months")}`}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {activeSeriesObj.series_code === 'E' && selectedEPlan !== 'ALL' && (
                    <Button size="sm" variant="secondary" onClick={() => setSelectedEPlan('ALL')}>
                      {tr("All E-Series Groups")}
                    </Button>
                  )}
                  <Badge tone="navy">
                    {activeSeriesGroups.length} {activeSeriesGroups.length === 1 ? tr("Group") : tr("Groups")}
                  </Badge>
                </div>
              </div>
              {activeSeriesObj.series_code === 'E' ? (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {eSeriesPlans.map((plan) => {
                    const isSelected = selectedEPlan === plan.planCode;
                    const planGroupCount = activeSeriesGroups.filter(
                      (g) => (g.plan_code || 'E20') === plan.planCode,
                    ).length;
                    const isScheduleVisible = schedulePreviewPlan === plan.planCode;
                    return (
                      <div
                        key={plan.planCode}
                        role="button"
                        tabIndex={0}
                        aria-pressed={isSelected}
                        onClick={() => setSelectedEPlan((prev) => (prev === plan.planCode ? 'ALL' : plan.planCode))}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            setSelectedEPlan((prev) => (prev === plan.planCode ? 'ALL' : plan.planCode));
                          }
                        }}
                        className={`rounded-xl border-2 p-4 transition-all cursor-pointer ${
                          isSelected
                            ? 'border-[#1D5A9A] bg-blue-50/40 shadow-sm'
                            : 'border-[#E2E8F0] bg-white hover:border-[#93C5FD]'
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <Badge tone={isSelected ? 'navy' : 'neutral'}>
                              <span className="text-sm font-bold">{plan.label}</span>
                            </Badge>
                            <span className="text-xs font-semibold text-slate-600">
                              {tr("Min")} {plan.minDurationMonths} {tr("Mo")} / {plan.minMemberCapacity} {tr("Members")}
                            </span>
                          </div>
                          <Badge tone={isSelected ? 'success' : 'neutral'}>
                            {isSelected ? tr('Selected Plan') : `${planGroupCount} ${planGroupCount === 1 ? tr('Group') : tr('Groups')}`}
                          </Badge>
                        </div>

                        <div className="mt-2.5 flex flex-wrap items-baseline justify-between gap-2">
                          <div className="text-base font-bold text-[#14243A]">{plan.title}</div>
                          <span className="text-xs font-semibold text-[#1D5A9A]">{planGroupCount} {planGroupCount === 1 ? tr('Group') : tr('Groups')}</span>
                        </div>

                        <div className="mt-2 space-y-1 text-xs text-slate-700">
                          <div className="flex justify-between gap-2">
                            <span className="text-slate-500">{tr("Monthly Installment")}:</span>
                            <span className="font-semibold tabular-nums">
                              {plan.planCode === 'E20'
                                ? `${formatINR(plan.monthlyInstallmentPaise)}/${tr('mo')} (${formatINR(42000000)} ${tr('20-Mo Total')})`
                                : `${tr('Before')}: ${formatINR(plan.monthlyInstallmentPaise)} · ${tr('After')}: ${formatINR(plan.monthlyInstallmentPaise)}`}
                            </span>
                          </div>
                          {plan.datesInfo ? (
                            <div className="flex items-center gap-1.5 text-[11px] text-slate-600 pt-1">
                              <Calendar className="w-3.5 h-3.5 text-[#1D5A9A] shrink-0" />
                              <span>
                                {tr('Lottery')}: {plan.datesInfo.lotteryDay}th · {tr('Collection')}: {plan.datesInfo.collectionWindow} · {tr('Payout')}: {plan.datesInfo.paymentDay}th
                              </span>
                            </div>
                          ) : (
                            <div className="text-[11px] text-slate-600 pt-1">
                              {plan.scheduleRuleNote}
                            </div>
                          )}
                        </div>

                        <div className="mt-3 pt-2.5 border-t border-slate-200/70 flex flex-wrap items-center justify-between gap-2">
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              setSchedulePreviewPlan((prev) => (prev === plan.planCode ? null : plan.planCode));
                            }}
                            className="inline-flex items-center gap-1 text-xs font-semibold text-[#1D5A9A] hover:underline cursor-pointer"
                          >
                            {isScheduleVisible ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                            <span>
                              {plan.planCode === 'E20'
                                ? tr('Sum Assured Schedule (M1–M20)')
                                : tr('Bid Amount Schedule (M1–M25)')}
                            </span>
                          </button>
                          {hasPermission('fixed_chit.manage') && (
                            <Button
                              size="sm"
                              variant={isSelected ? 'primary' : 'secondary'}
                              icon={<Plus className="w-3.5 h-3.5" />}
                              onClick={(e) => {
                                e.stopPropagation();
                                openGroupForm('E', plan.planCode);
                              }}
                            >
                              {tr("New")} {plan.label} {tr("Group")}
                            </Button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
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
              )}
            </Card>

            {activeSeriesObj.series_code === 'E' && schedulePreviewPlan && (() => {
              const activePlanDef = eSeriesPlans.find((p) => p.planCode === schedulePreviewPlan) ?? FIXED_E_PLANS[schedulePreviewPlan];
              return (
                <Card
                  title={`${activePlanDef.label} · ${activePlanDef.payoutLabel} ${tr('Reference Schedule')} (${tr('Months')} 1–${activePlanDef.minDurationMonths})`}
                  subtitle={activePlanDef.datesInfo
                    ? `${tr('Lottery')}: ${activePlanDef.datesInfo.lotteryDay}th · ${tr('Collection')}: ${activePlanDef.datesInfo.collectionWindow} · ${tr('Payment')}: ${activePlanDef.datesInfo.paymentDay}th · ${tr('Month 1 reserved for Company')}`
                    : activePlanDef.scheduleRuleNote}
                  action={
                    <Button size="sm" variant="secondary" onClick={() => setSchedulePreviewPlan(null)}>
                      {tr('Hide Schedule')}
                    </Button>
                  }
                  noPadding
                >
                  <div className="overflow-x-auto max-h-80">
                    <table className="w-full text-left text-xs whitespace-nowrap">
                      <thead className="bg-slate-50 text-slate-600 sticky top-0">
                        <tr>
                          <th className="px-3 py-2.5">{tr('Month')}</th>
                          <th className="px-3 py-2.5">{tr('Before Lift')}</th>
                          <th className="px-3 py-2.5">{tr('After Lift')}</th>
                          <th className="px-3 py-2.5">{activePlanDef.payoutLabel}</th>
                          <th className="px-3 py-2.5">{tr('Allocation Rule')}</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {activePlanDef.initialSchedule.map((row) => (
                          <tr key={row.monthNumber} className={row.monthNumber === 1 ? 'bg-amber-50/70' : 'hover:bg-slate-50'}>
                            <td className="px-3 py-2 font-semibold tabular-nums">{tr('Month')} {row.monthNumber}</td>
                            <td className="px-3 py-2 tabular-nums"><CurrencyText paise={row.beforeAmountPaise} /></td>
                            <td className="px-3 py-2 tabular-nums"><CurrencyText paise={row.afterAmountPaise} /></td>
                            <td className="px-3 py-2 font-semibold text-[#16865C] tabular-nums">
                              <CurrencyText paise={row.payoutAmountPaise ?? 0} />
                            </td>
                            <td className="px-3 py-2">
                              {row.monthNumber === 1 ? (
                                <Badge tone="warning">{tr('Company Reserved (1st Month)')}</Badge>
                              ) : (
                                <span className="text-slate-600">{tr('Customer Eligible')}</span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </Card>
              );
            })()}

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
              selectedPlanFilter={activeSeriesObj.series_code === 'E' ? selectedEPlan : undefined}
              onSelectPlanFilter={activeSeriesObj.series_code === 'E' ? setSelectedEPlan : undefined}
              onOpenMembers={openMembers}
              onAddMember={handleOpenEnrollModal}
              onCreateGroup={() =>
                openGroupForm(
                  activeSeriesObj.series_code,
                  activeSeriesObj.series_code === 'E' && selectedEPlan !== 'ALL' ? selectedEPlan : undefined,
                )
              }
              onExpandGroup={activeSeriesObj.series_code === 'E' ? (g) => void openExpandModal(g) : undefined}
            />
          </div>
        )
      ) : (
        <div className="space-y-5">
          {/* Header & Actions */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="text-xs text-[#758195]">
              {tr("Select a series to view groups and manage memberships.")}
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

      {/* Choose E-Series Plan Modal (when creating from unfiltered Series E view) */}
      <Modal
        open={chooseEPlanModalOpen}
        onClose={() => setChooseEPlanModalOpen(false)}
        title={tr("Choose E-Series Plan")}
        subtitle={tr("Select E-20 or E-25 before configuring the new Fixed Chit group")}
        size="sm"
      >
        <div className="space-y-3 text-xs">
          <button
            type="button"
            onClick={() => {
              setChooseEPlanModalOpen(false);
              openGroupForm('E', 'E20');
            }}
            className="w-full text-left rounded-xl border-2 border-[#E2E8F0] hover:border-[#1D5A9A] hover:bg-blue-50/40 p-3.5 transition-all cursor-pointer"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-bold text-sm text-[#14243A]">E-20 · ₹5,00,000</span>
              <Badge tone="navy">{tr("Min 20 Mo / 20 Members")}</Badge>
            </div>
            <div className="text-slate-600 mt-1">
              ₹21,000/{tr("mo")} · {tr("Sum Assured Schedule (M1–M20)")} · {tr("Expandable with no max cap")}
            </div>
          </button>
          <button
            type="button"
            onClick={() => {
              setChooseEPlanModalOpen(false);
              openGroupForm('E', 'E25');
            }}
            className="w-full text-left rounded-xl border-2 border-[#E2E8F0] hover:border-[#1D5A9A] hover:bg-blue-50/40 p-3.5 transition-all cursor-pointer"
          >
            <div className="flex items-center justify-between gap-2">
              <span className="font-bold text-sm text-[#14243A]">E-25 · ₹5,00,000</span>
              <Badge tone="warning">{tr("Min 25 Mo / 25 Members")}</Badge>
            </div>
            <div className="text-slate-600 mt-1">
              ₹16,000/{tr("mo")} · {tr("Bid Amount Schedule (M1–M25)")} · {tr("Expandable with no max cap")}
            </div>
          </button>
          <div className="flex justify-end pt-1">
            <Button type="button" variant="secondary" onClick={() => setChooseEPlanModalOpen(false)}>
              {tr("Cancel")}
            </Button>
          </div>
        </div>
      </Modal>

      {/* New Group Modal */}
      <Modal
        open={groupModalOpen}
        onClose={() => setGroupModalOpen(false)}
        title={tr("Create Fixed Chit Group")}
        size={
          groupForm.seriesCode === 'E' &&
          (groupForm.planCode === 'E20' || groupForm.planCode === 'E25') &&
          groupForm.durationMonths > getMinimumPlanDuration(groupForm.planCode)
            ? 'lg'
            : 'sm'
        }
      >
        <form onSubmit={handleCreateGroup} className="space-y-4">
          {groupError && <ErrorBanner message={groupError} />}
          <SelectField
            label={tr("Fixed Chit Series")}
            value={groupForm.seriesCode}
            onChange={e => {
              const seriesCode = e.target.value as FixedSeriesCode;
              const nextPlan: FixedPlanCode | '' =
                seriesCode === 'E' ? (selectedEPlan !== 'ALL' ? selectedEPlan : '') : 'STANDARD_20';
              const minD = nextPlan ? getMinimumPlanDuration(nextPlan) : 20;
              const minC = nextPlan ? getMinimumPlanCapacity(nextPlan) : 20;
              setGroupError(null);
              setGroupForm({
                ...groupForm,
                seriesCode,
                planCode: nextPlan,
                groupNumber: parseFixedGroupNumber(unusedGroupName(seriesCode, names), seriesCode) || 1,
                durationMonths: minD,
                memberCapacity: minC,
                extensionReason: '',
                extensionRows: [],
              });
            }}
          >
            {seriesList.map(s => <option key={s.series_code} value={s.series_code}>
              {tr('Series')} {s.series_code} · {formatINR(s.chit_value_paise)}
            </option>)}
          </SelectField>
          {groupForm.seriesCode !== 'E' && (
            <InputField
              label={`${tr('Minimum Member Target')} (Min 20 · No Maximum)`}
              type="number"
              min={20}
              step="1"
              required
              value={groupForm.memberCapacity || ''}
              onChange={(e) => {
                setGroupError(null);
                setGroupForm({ ...groupForm, memberCapacity: Number(e.target.value) });
              }}
            />
          )}
          {groupForm.seriesCode === 'E' && (
            <>
              <SelectField
                label={tr('E-Series Plan')}
                value={groupForm.planCode}
                required
                onChange={(e) => {
                  const raw = e.target.value;
                  if (raw !== 'E20' && raw !== 'E25') {
                    setGroupForm({ ...groupForm, planCode: '', extensionRows: [] });
                    return;
                  }
                  const minD = getMinimumPlanDuration(raw);
                  const minC = getMinimumPlanCapacity(raw);
                  setGroupError(null);
                  setGroupForm({
                    ...groupForm,
                    planCode: raw,
                    durationMonths: minD,
                    memberCapacity: minC,
                    extensionRows: [],
                  });
                }}
              >
                <option value="">{tr('Select E-20 or E-25 plan...')}</option>
                <option value="E20">{tr('E-20 — Min 20 Months / Min 20 Members (₹21,000/mo)')}</option>
                <option value="E25">{tr('E-25 — Min 25 Months / Min 25 Members (₹16,000/mo)')}</option>
              </SelectField>
              {(groupForm.planCode === 'E20' || groupForm.planCode === 'E25') && (() => {
                const chosenPlan = groupForm.planCode;
                const minD = getMinimumPlanDuration(chosenPlan);
                const minC = getMinimumPlanCapacity(chosenPlan);
                return (
                  <>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <InputField
                        label={`${tr('Duration (Months)')} (Min ${minD})`}
                        type="number"
                        min={minD}
                        step="1"
                        required
                        value={groupForm.durationMonths || ''}
                        onChange={(e) => {
                          const val = Number(e.target.value);
                          setGroupError(null);
                          setGroupForm((prev) => ({
                            ...prev,
                            durationMonths: val,
                            extensionRows:
                              Number.isFinite(val) && val > minD
                                ? syncExtensionRowsForTarget(minD, val, prev.extensionRows)
                                : [],
                          }));
                        }}
                      />
                      <InputField
                        label={`${tr('Member Capacity')} (Min ${minC})`}
                        type="number"
                        min={minC}
                        step="1"
                        required
                        value={groupForm.memberCapacity || ''}
                        onChange={(e) => {
                          setGroupError(null);
                          setGroupForm({ ...groupForm, memberCapacity: Number(e.target.value) });
                        }}
                      />
                    </div>
                    {groupForm.durationMonths > minD && (
                      <div className="rounded-lg border border-amber-200 bg-amber-50/60 p-3 space-y-2.5">
                        <div className="text-xs font-bold text-amber-900">
                          {tr('Explicit Extension Month Schedule')} ({tr('Months')} {minD + 1}–{groupForm.durationMonths})
                        </div>
                        <p className="text-[11px] text-amber-800">
                          {tr('Enter exact whole-rupee Before-Lift, After-Lift, and Payout amounts for each extended month. Extended months never auto-copy the previous final month.')}
                        </p>
                        <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                          {groupForm.extensionRows.map((row, idx) => (
                            <div key={row.monthNumber} className="grid grid-cols-1 sm:grid-cols-4 gap-2 bg-white rounded border border-amber-200 p-2">
                              <div className="text-xs font-bold text-[#14243A] flex items-center">{tr('Month')} {row.monthNumber}</div>
                              <InputField
                                label={tr('Before Lift (₹)')}
                                type="number"
                                min="1"
                                step="1"
                                required
                                value={row.beforeRupees}
                                onChange={(e) => {
                                  const next = [...groupForm.extensionRows];
                                  next[idx] = { ...row, beforeRupees: e.target.value };
                                  setGroupForm({ ...groupForm, extensionRows: next });
                                }}
                              />
                              <InputField
                                label={tr('After Lift (₹)')}
                                type="number"
                                min="1"
                                step="1"
                                required
                                value={row.afterRupees}
                                onChange={(e) => {
                                  const next = [...groupForm.extensionRows];
                                  next[idx] = { ...row, afterRupees: e.target.value };
                                  setGroupForm({ ...groupForm, extensionRows: next });
                                }}
                              />
                              <InputField
                                label={tr('Payout (₹)')}
                                type="number"
                                min="1"
                                step="1"
                                required
                                value={row.payoutRupees}
                                onChange={(e) => {
                                  const next = [...groupForm.extensionRows];
                                  next[idx] = { ...row, payoutRupees: e.target.value };
                                  setGroupForm({ ...groupForm, extensionRows: next });
                                }}
                              />
                            </div>
                          ))}
                        </div>
                        <InputField
                          label={tr('Extension Note / Reason')}
                          value={groupForm.extensionReason}
                          onChange={(e) => setGroupForm({ ...groupForm, extensionReason: e.target.value })}
                          placeholder={tr('Optional audit note for extended months')}
                        />
                      </div>
                    )}
                  </>
                );
              })()}
            </>
          )}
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
          <DateDDMMYYYYInput
            label={tr("Group Start Date")}
            required
            value={groupForm.startDate}
            onChange={(iso) => {
              setGroupError(null);
              setGroupForm({ ...groupForm, startDate: iso });
            }}
          />
          <div className="rounded-md bg-slate-50 border border-slate-200 p-2.5 text-xs text-slate-600">
            {groupForm.seriesCode === 'E'
              ? `${tr('Month 1 is reserved for the company. Months 2–')}${groupForm.durationMonths || (groupForm.planCode === 'E25' ? 25 : 20)} ${tr('are open for customer collection and expansion anytime with no maximum limit.')}`
              : tr('Month 1 is reserved for the company. Multiple customers can collect in any Month 2–20, and withdrawal months can be set or edited anytime.')}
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
                label={`${tr("Withdrawal Month")} (${tr("Optional")} · ${tr("Month")} 2–${selectedGroup?.duration_months ?? 20})`}
                value={regForm.withdrawalMonth || ''}
                onChange={(e) => setRegForm({ ...regForm, withdrawalMonth: Number(e.target.value) || 0 })}
              >
                <option value="">{tr('Assign later (Optional — Admin can set anytime)')}</option>
                {Array.from({ length: Math.max(1, Number(selectedGroup?.duration_months ?? 20) - 1) }, (_, i) => i + 2).map((m) => (
                  <option key={m} value={m}>
                    {tr("Month")} {m}
                  </option>
                ))}
              </SelectField>
              <p className="text-[11px] text-[#758195]">
                {tr('Month 1 is reserved for the company. Any number of customers can collect in any Month')} 2–{selectedGroup?.duration_months ?? 20}{tr(', and withdrawal month can be edited anytime.')}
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
            {Array.from({
              length: Math.max(
                1,
                Number(memberDetail?.membership.duration_months || activeGroup?.duration_months || 20) - 1,
              ),
            }, (_, i) => i + 2).map((m) => (
              <option key={m} value={m}>
                {tr('Month')} {m}
              </option>
            ))}
          </SelectField>
          <p className="text-[11px] text-[#758195]">
            {tr('Any number of customers can collect during Months')} 2–{Number(memberDetail?.membership.duration_months || activeGroup?.duration_months || 20)}. {tr('Unpaid installments adjust automatically.')}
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

      {/* Edit Fixed Group Capacity Modal */}
      <Modal
        open={editCapOpen && Boolean(activeGroup)}
        onClose={() => { if (!editCapSaving) setEditCapOpen(false); }}
        title={`${activeGroup?.group_name || ''} · ${tr('Edit Member Capacity')}`}
        size="sm"
      >
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (!activeGroup || editCapSaving) return;
            const minReq = getMinimumPlanCapacity(activeGroup.plan_code);
            if (!Number.isInteger(editCapValue) || editCapValue < minReq) {
              setEditCapError(`Minimum membership requirement is ${minReq}.`);
              return;
            }
            setEditCapSaving(true);
            setEditCapError(null);
            try {
              await api.patch(`/api/fixed-chit/groups/${activeGroup.id}/capacity`, {
                memberCapacity: editCapValue,
              });
              setEditCapOpen(false);
              await loadAll();
            } catch (err) {
              setEditCapError(err instanceof Error ? err.message : tr('Failed to update group capacity.'));
            } finally {
              setEditCapSaving(false);
            }
          }}
          className="space-y-4 text-xs"
        >
          {editCapError && <ErrorBanner message={editCapError} />}
          <InputField
            label={`${tr('Member Capacity')} (Min ${getMinimumPlanCapacity(activeGroup?.plan_code)})`}
            type="number"
            min={getMinimumPlanCapacity(activeGroup?.plan_code)}
            step="1"
            required
            value={editCapValue || ''}
            onChange={(e) => setEditCapValue(Number(e.target.value))}
          />
          <p className="text-[#64748B]">
            {tr('Client-selected capacity has no upper limit and must be at least the series minimum and current enrolled memberships.')}
          </p>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" disabled={editCapSaving} onClick={() => setEditCapOpen(false)}>
              {tr('Cancel')}
            </Button>
            <Button type="submit" loading={editCapSaving}>
              {tr('Save Capacity')}
            </Button>
          </div>
        </form>
      </Modal>

      {/* Series E Schedule & Expansion Modal */}
      <Modal
        open={Boolean(expandGroup)}
        onClose={() => { if (!expandSaving) setExpandGroup(null); }}
        title={expandGroup ? `${expandGroup.group_name} · ${tr('Schedule & Expansion')}` : tr('Schedule & Expansion')}
        subtitle={
          expandGroup
            ? `${expandGroup.plan_code === 'E25' ? 'E-25' : 'E-20'} · ${expandGroup.duration_months ?? 20} ${tr('Months')} · ${expandGroup.member_capacity ?? 20} ${tr('Members Capacity')}`
            : undefined
        }
        size="xl"
      >
        {expandLoading ? (
          <LoadingState label={tr('Loading group schedule...')} />
        ) : expandGroup ? (
          <div className="space-y-5 text-xs">
            {expandError && <ErrorBanner message={expandError} />}
            {expandSuccessMsg && (
              <div className="p-3 rounded-lg bg-[#16865C]/10 border border-[#16865C]/30 text-[#106344] font-semibold">
                {expandSuccessMsg}
              </div>
            )}

            {hasPermission('fixed_chit.manage') && (
              <form onSubmit={handleExpandGroup} className="rounded-lg border border-slate-200 bg-slate-50/70 p-4 space-y-3">
                <div className="font-bold text-sm text-[#14243A]">
                  {tr('Expand Duration & Member Capacity (No Maximum Cap)')}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <InputField
                    label={`${tr('New Duration (Months)')} (${tr('Current')}: ${expandGroup.duration_months ?? 20})`}
                    type="number"
                    min={expandGroup.duration_months ?? 20}
                    step="1"
                    required
                    value={expandForm.newDurationMonths}
                    onChange={(e) => {
                      const nextDur = Number(e.target.value);
                      const curDur = Number(expandGroup.duration_months ?? 20);
                      setExpandError(null);
                      setExpandForm((prev) => ({
                        ...prev,
                        newDurationMonths: nextDur,
                        extensionRows:
                          Number.isFinite(nextDur) && nextDur > curDur
                            ? syncExtensionRowsForTarget(curDur, nextDur, prev.extensionRows)
                            : [],
                      }));
                    }}
                  />
                  <InputField
                    label={`${tr('New Member Capacity')} (${tr('Current')}: ${expandGroup.member_capacity ?? 20})`}
                    type="number"
                    min={expandGroup.member_capacity ?? 20}
                    step="1"
                    required
                    value={expandForm.newMemberCapacity}
                    onChange={(e) => {
                      setExpandError(null);
                      setExpandForm((prev) => ({ ...prev, newMemberCapacity: Number(e.target.value) }));
                    }}
                  />
                </div>

                {expandForm.newDurationMonths > Number(expandGroup.duration_months ?? 20) && (
                  <div className="rounded-lg border border-amber-200 bg-amber-50/70 p-3 space-y-2.5">
                    <div className="font-bold text-amber-900">
                      {tr('Configure Extended Months')} ({Number(expandGroup.duration_months ?? 20) + 1}–{expandForm.newDurationMonths})
                    </div>
                    <p className="text-[11px] text-amber-800">
                      {tr('Specify exact Before-Lift, After-Lift, and Payout amounts for every newly added month. Existing months, payments, and paid payouts remain completely preserved.')}
                    </p>
                    <div className="space-y-2 max-h-52 overflow-y-auto pr-1">
                      {expandForm.extensionRows.map((row, idx) => (
                        <div key={row.monthNumber} className="grid grid-cols-1 sm:grid-cols-4 gap-2 bg-white rounded border border-amber-200 p-2">
                          <div className="font-bold text-[#14243A] flex items-center">{tr('Month')} {row.monthNumber}</div>
                          <InputField
                            label={tr('Before Lift (₹)')}
                            type="number"
                            min="1"
                            step="1"
                            required
                            value={row.beforeRupees}
                            onChange={(e) => {
                              const next = [...expandForm.extensionRows];
                              next[idx] = { ...row, beforeRupees: e.target.value };
                              setExpandForm({ ...expandForm, extensionRows: next });
                            }}
                          />
                          <InputField
                            label={tr('After Lift (₹)')}
                            type="number"
                            min="1"
                            step="1"
                            required
                            value={row.afterRupees}
                            onChange={(e) => {
                              const next = [...expandForm.extensionRows];
                              next[idx] = { ...row, afterRupees: e.target.value };
                              setExpandForm({ ...expandForm, extensionRows: next });
                            }}
                          />
                          <InputField
                            label={expandGroup.plan_code === 'E25' ? tr('Bid Amount (₹)') : tr('Sum Assured (₹)')}
                            type="number"
                            min="1"
                            step="1"
                            required
                            value={row.payoutRupees}
                            onChange={(e) => {
                              const next = [...expandForm.extensionRows];
                              next[idx] = { ...row, payoutRupees: e.target.value };
                              setExpandForm({ ...expandForm, extensionRows: next });
                            }}
                          />
                        </div>
                      ))}
                    </div>
                    <label className="flex items-start gap-2 pt-1 cursor-pointer text-[11px] text-slate-700">
                      <input
                        type="checkbox"
                        className="mt-0.5 rounded border-slate-300"
                        checked={expandForm.applyToExistingActiveMembers}
                        onChange={(e) =>
                          setExpandForm({ ...expandForm, applyToExistingActiveMembers: e.target.checked })
                        }
                      />
                      <span>
                        {tr('Also append newly added months to existing active members\' future dues (historical dues, past payments, and disbursed payouts are never modified).')}
                      </span>
                    </label>
                  </div>
                )}

                <div className="flex flex-col sm:flex-row gap-2 sm:items-end">
                  <div className="flex-1">
                    <InputField
                      label={tr('Audit Reason (Required)')}
                      value={expandForm.reason}
                      onChange={(e) => setExpandForm({ ...expandForm, reason: e.target.value })}
                      placeholder={tr('e.g. Client approved expanding E-20 group by 2 months and 2 member slots')}
                      required
                    />
                  </div>
                  <Button type="submit" loading={expandSaving} disabled={expandSaving}>
                    {tr('Apply Expansion')}
                  </Button>
                </div>
              </form>
            )}

            {editExtMonthDraft && (
              <form onSubmit={handleSaveExtensionMonth} className="rounded-lg border border-blue-200 bg-blue-50/50 p-3 space-y-2.5">
                <div className="font-bold text-[#14243A]">
                  {tr('Edit Extension Month')} {editExtMonthDraft.monthNumber}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  <InputField
                    label={tr('Before Lift (₹)')}
                    type="number"
                    min="1"
                    step="1"
                    required
                    value={editExtMonthDraft.beforeRupees}
                    onChange={(e) => setEditExtMonthDraft({ ...editExtMonthDraft, beforeRupees: e.target.value })}
                  />
                  <InputField
                    label={tr('After Lift (₹)')}
                    type="number"
                    min="1"
                    step="1"
                    required
                    value={editExtMonthDraft.afterRupees}
                    onChange={(e) => setEditExtMonthDraft({ ...editExtMonthDraft, afterRupees: e.target.value })}
                  />
                  <InputField
                    label={tr('Payout (₹)')}
                    type="number"
                    min="1"
                    step="1"
                    required
                    value={editExtMonthDraft.payoutRupees}
                    onChange={(e) => setEditExtMonthDraft({ ...editExtMonthDraft, payoutRupees: e.target.value })}
                  />
                </div>
                <div className="flex flex-col sm:flex-row gap-2 sm:items-end">
                  <div className="flex-1">
                    <InputField
                      label={tr('Reason for Change (Required)')}
                      required
                      value={editExtMonthDraft.reason}
                      onChange={(e) => setEditExtMonthDraft({ ...editExtMonthDraft, reason: e.target.value })}
                    />
                  </div>
                  <div className="flex gap-2">
                    <Button type="button" variant="secondary" onClick={() => setEditExtMonthDraft(null)}>
                      {tr('Cancel')}
                    </Button>
                    <Button type="submit" loading={expandSaving}>
                      {tr('Save Month')}
                    </Button>
                  </div>
                </div>
              </form>
            )}

            <div className="rounded-lg border border-slate-200 overflow-hidden">
              <div className="bg-slate-50 px-3 py-2 font-bold text-[#14243A] border-b border-slate-200">
                {tr('Group Schedule')} ({expandSchedule.length} {tr('Months')})
              </div>
              <div className="overflow-x-auto max-h-64">
                <table className="w-full text-left text-xs whitespace-nowrap">
                  <thead className="bg-slate-50 text-slate-600 sticky top-0">
                    <tr>
                      <th className="px-3 py-2">{tr('Month')}</th>
                      <th className="px-3 py-2">{tr('Before Lift')}</th>
                      <th className="px-3 py-2">{tr('After Lift')}</th>
                      <th className="px-3 py-2">{expandGroup.plan_code === 'E25' ? tr('Bid Amount') : tr('Sum Assured')}</th>
                      <th className="px-3 py-2">{tr('Type')}</th>
                      {hasPermission('fixed_chit.manage') && <th className="px-3 py-2">{tr('Actions')}</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {expandSchedule.map((row) => (
                      <tr key={row.monthNumber} className={row.monthNumber === 1 ? 'bg-amber-50/70' : row.isExtension ? 'bg-emerald-50/40' : ''}>
                        <td className="px-3 py-2 font-semibold tabular-nums">{tr('Month')} {row.monthNumber}</td>
                        <td className="px-3 py-2 tabular-nums"><CurrencyText paise={row.beforeAmountPaise} /></td>
                        <td className="px-3 py-2 tabular-nums"><CurrencyText paise={row.afterAmountPaise} /></td>
                        <td className="px-3 py-2 font-semibold text-[#16865C] tabular-nums">
                          <CurrencyText paise={row.payoutAmountPaise ?? 0} />
                        </td>
                        <td className="px-3 py-2">
                          {row.monthNumber === 1 ? (
                            <Badge tone="warning">{tr('Company Reserved')}</Badge>
                          ) : row.isExtension ? (
                            <Badge tone="success">{tr('Extended')}</Badge>
                          ) : (
                            <Badge tone="neutral">{tr('Standard')}</Badge>
                          )}
                        </td>
                        {hasPermission('fixed_chit.manage') && (
                          <td className="px-3 py-1.5">
                            {row.isExtension ? (
                              <Button
                                size="sm"
                                variant="secondary"
                                icon={<Pencil className="w-3 h-3" />}
                                onClick={() =>
                                  setEditExtMonthDraft({
                                    monthNumber: row.monthNumber,
                                    beforeRupees: String(Math.round(row.beforeAmountPaise / 100)),
                                    afterRupees: String(Math.round(row.afterAmountPaise / 100)),
                                    payoutRupees: String(Math.round((row.payoutAmountPaise ?? 0) / 100)),
                                    reason: '',
                                  })
                                }
                              >
                                {tr('Edit')}
                              </Button>
                            ) : (
                              <span className="text-slate-400">—</span>
                            )}
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            {expandLogs.length > 0 && (
              <div className="rounded-lg border border-slate-200 overflow-hidden">
                <div className="bg-slate-50 px-3 py-2 font-bold text-[#14243A] border-b border-slate-200">
                  {tr('Extension Audit History')}
                </div>
                <div className="divide-y divide-slate-100 max-h-40 overflow-y-auto">
                  {expandLogs.map((log) => (
                    <div key={log.id} className="px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                      <div>
                        <span className="font-bold text-[#14243A]">{log.action_type}</span>
                        {log.month_number ? ` · ${tr('Month')} ${log.month_number}` : ''}
                        {' · '}
                        <span>{log.reason}</span>
                      </div>
                      <div className="text-slate-500">
                        {log.previous_duration_months}→{log.new_duration_months} {tr('Mo')} · {log.previous_capacity}→{log.new_capacity} {tr('Seats')} · {log.changed_by_name || tr('Admin')}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        ) : null}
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
