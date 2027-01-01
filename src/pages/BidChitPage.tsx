import { bidMemberPaymentStatus } from '@shared/bidMemberPayment';
import { PaymentStatusFilter, type PaymentFilter, matchesPaymentStatus, PaymentLabel, installmentStatus } from '@/components/PaymentStatusFilter';
import { t as tr } from '@/lib/language';
import { parseBidSchemeParam } from '@/lib/routing';
import { AuctionCalendar } from '@/components/AuctionCalendar';
import { DateDDMMYYYYInput } from '@/components/ui/DateDDMMYYYYInput';
import { businessNow, formatDateDDMMYYYY } from '@shared/businessDate';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeft,
  CalendarDays,
  CheckCircle2,
  ChevronRight,
  CircleCheck,
  Clock,
  Download,
  Eye,
  Gavel,
  IndianRupee,
  Layers,
  Lock,
  Phone,
  Plus,
  RotateCcw,
  Save,
  Search,
  Shield,
  Trash2,
  Trophy,
  UserPlus,
  UsersRound,
  Wallet,
} from 'lucide-react';
import {
  MemberInstallmentManager,
  type InstallmentDueItem,
  type SharedMembershipShareHistoryRow,
  type SharedPayoutAllocation,
} from '@/components/MemberInstallmentManager';
import { ReceiptWhatsAppActions } from '@/components/ReceiptWhatsAppActions';
import { MemberPicker, type MemberPickerCustomer } from '@/components/MemberPicker';
import { IndirectSlotSelector, type SlotSelectionMode } from '@/components/IndirectSlotSelector';
import {
  SharedMembershipSelector,
  createInitialSharedMembershipState,
  type SharedMembershipFormState,
} from '@/components/SharedMembershipSelector';
import {
  splitAmountBySharePct,
  validateSharedMembershipInput,
} from '@shared/sharedMembership';
import { api } from '@/lib/api';
import {
  Badge,
  Button,
  Card,
  CurrencyText,
  DataTable,
  ErrorBanner,
  InputField,
  LoadingState,
  Modal,
  SelectField,
  statusBadge,
  type ColumnDef,
} from '@/components/ui/Primitives';
import { useAuth } from '@/context/AuthContext';
import { formatINR } from '@shared/money';
import { isDemoContactMobile } from '@shared/reminders';
import { previewBid, type BidSchemeRow } from '@/lib/bidCalculator';
import { getBidMinimumMemberCount } from '@shared/bidChitData';
import { evaluateGroupMembershipCapacity } from '@shared/fixedGroups';

const roundingLabel = { FLOOR: 'Round down', ROUND_HALF_UP: 'Nearest paise', CEIL: 'Round up' };

interface BidStdRow {
  monthNumber: number;
  standardBidPaise: number | null;
  isReserved: boolean;
  notes: string | null;
}

interface BidGroupRow {
  id: number;
  group_code: string;
  group_name: string;
  scheme_id: number;
  scheme_code: string;
  scheme_name: string;
  chit_value_paise: number;
  duration_months: number;
  base_installment_paise: number;
  bid_method: 'STANDARDIZED' | 'LIVE_AUCTION';
  member_count: number;
  rounding_policy: 'FLOOR' | 'ROUND_HALF_UP' | 'CEIL';
  winner_receives_dividend: number;
  allow_duplicate_winners: number;
  max_bid_bps: number;
  start_date: string;
  status: string;
  enrolled_members: number;
  active_members?: number;
  completed_members?: number;
  finalized_months: number;
}

interface BidMemberRow {
  id: number;
  membership_code: string;
  customer_id: number;
  customer_name: string;
  slot_holder_name?: string | null;
  customer_code: string;
  customer_mobile: string;
  slot_number: number;
  has_won: number;
  won_month: number | null;
  total_paid_paise: number;
  outstanding_paise: number;
  status: string;
  is_shared?: boolean | number;
  secondary_customer_id?: number | null;
  secondary_customer_name?: string | null;
  secondary_customer_code?: string | null;
  secondary_customer_mobile?: string | null;
  secondary_slot_holder_name?: string | null;
  primary_share_pct?: number | null;
  secondary_share_pct?: number | null;
  paid_installments?: number;
  pending_installments?: number;
  overdue_installments?: number;
  payment_status?: string;
}

interface BidMemberProfileDetail extends BidMemberRow {
  group_name: string;
  group_code: string;
  chit_value_paise: number;
  duration_months: number;
  joined_date: string;
  total_due_paise: number;
  remaining_paise: number;
}

type BidMonthDisplayStatus =
  | 'COMPLETED'
  | 'UNPAID'
  | 'PAYMENT_PENDING'
  | 'WINNER_SELECTED'
  | 'COMPANY_RESERVED'
  | 'AUCTION_PENDING'
  | 'UPCOMING';

interface BidMonthRow {
  finalized_member_count?: number;
  id: number;
  bid_group_id: number;
  month_number: number;
  due_date: string;
  auction_date: string | null;
  auction_time: string | null;
  is_reserved: number;
  winner_member_id: number | null;
  winner_customer_id: number | null;
  winner_customer_name: string | null;
  winner_customer_code?: string | null;
  winner_customer_mobile?: string | null;
  applied_bid_paise: number;
  payout_paise: number;
  commission_paise: number;
  dividend_pool_paise: number;
  individual_dividend_paise: number;
  installment_paise: number;
  status: 'PENDING' | 'FINALIZED' | 'REVERSED';
  display_status?: BidMonthDisplayStatus;
  paid_members_count?: number;
  unpaid_members_count?: number;
  overdue_members_count?: number;
  collected_paise?: number;
  remaining_paise?: number;
  payout_record_id: number | null;
  payout_code: string | null;
  payout_date: string | null;
  payout_count?: number;
  payouts?: Array<{
    id: number;
    payout_code: string;
    bid_member_id: number | null;
    customer_id: number;
    customer_name: string;
    customer_code: string;
    membership_code: string | null;
    payout_amount_paise: number;
    payout_date: string;
  }>;
}

interface BidMonthDueRow {
  due_id: number;
  bid_month_id: number;
  bid_member_id: number;
  customer_id: number;
  month_number: number;
  due_date: string;
  installment_paise: number;
  amount_paid_paise: number;
  balance_paise: number;
  raw_status: string;
  membership_code: string;
  slot_number: number;
  customer_name: string;
  customer_code: string;
  customer_mobile: string;
  paid_date?: string | null;
  transaction_ref?: string | null;
  receipt_id?: number | null;
  receipt_number?: string | null;
}

function getEffectiveBidMonthStatus(m: BidMonthRow, today: string, firstPendingMonth: number | null): BidMonthDisplayStatus {
  if (m.display_status) return m.display_status;
  const isPastDue = m.due_date < today;
  const isFuture = m.due_date > today;
  if (m.status === 'FINALIZED') {
    if (!isFuture && ((m.overdue_members_count || 0) > 0 || (isPastDue && (m.unpaid_members_count || 0) > 0))) {
      return 'UNPAID';
    }
    if ((m.unpaid_members_count || 0) > 0) {
      return !m.is_reserved && m.winner_customer_name && (m.collected_paise || 0) === 0 && !m.payout_record_id
        ? 'WINNER_SELECTED'
        : 'PAYMENT_PENDING';
    }
    return 'COMPLETED';
  }
  if (isPastDue) return 'UNPAID';
  if (m.is_reserved) return 'COMPANY_RESERVED';
  if (m.due_date === today || m.month_number === firstPendingMonth) return 'AUCTION_PENDING';
  return 'UPCOMING';
}

function bidMonthStatusBadge(status: BidMonthDisplayStatus) {
  switch (status) {
    case 'COMPLETED':
      return (
        <Badge tone="success">
          <CircleCheck className="w-3 h-3 mr-1" /> {tr('Completed')}
        </Badge>
      );
    case 'UNPAID':
      return (
        <Badge tone="danger">
          <AlertCircle className="w-3 h-3 mr-1" /> {tr('Unpaid')}
        </Badge>
      );
    case 'PAYMENT_PENDING':
      return (
        <Badge tone="warning">
          <Clock className="w-3 h-3 mr-1" /> {tr('Payment Pending')}
        </Badge>
      );
    case 'WINNER_SELECTED':
      return (
        <Badge tone="info">
          <Trophy className="w-3 h-3 mr-1" /> {tr('Winner Selected')}
        </Badge>
      );
    case 'COMPANY_RESERVED':
      return (
        <Badge tone="navy">
          <Shield className="w-3 h-3 mr-1" /> {tr('Company Reserved')}
        </Badge>
      );
    case 'AUCTION_PENDING':
      return (
        <Badge tone="info">
          <Gavel className="w-3 h-3 mr-1" /> {tr('Auction Pending')}
        </Badge>
      );
    case 'UPCOMING':
    default:
      return (
        <Badge tone="neutral">
          <CalendarDays className="w-3 h-3 mr-1" /> {tr('Upcoming')}
        </Badge>
      );
  }
}

export interface BidChitPageProps {
  defaultFocus?: 'groups' | 'auctions';
  selectedSchemeParam?: string | null;
  onSelectScheme?: (schemeId: number) => void;
  onBackToOverview?: () => void;
}

export function BidChitPage({
  defaultFocus = 'groups',
  selectedSchemeParam,
  onSelectScheme,
  onBackToOverview,
}: BidChitPageProps) {
  const { hasPermission } = useAuth();
  const [tab, setTab] = useState(defaultFocus);
  const [internalSchemeParam, setInternalSchemeParam] = useState<string | null>(null);
  const activeSchemeParam = selectedSchemeParam !== undefined ? selectedSchemeParam : internalSchemeParam;
  const resolvedSchemeId = useMemo(() => parseBidSchemeParam(activeSchemeParam), [activeSchemeParam]);

  const selectScheme = useCallback(
    (schemeId: number) => {
      if (onSelectScheme) {
        onSelectScheme(schemeId);
      } else {
        setInternalSchemeParam(String(schemeId));
      }
    },
    [onSelectScheme],
  );

  const goToSchemeOverview = useCallback(() => {
    setSelectedGroupId(null);
    setSelectedMonthNumber(null);
    setGroupDetail(null);
    setSelectedMemberId(null);
    setMemberDetail(null);
    setBidDeleteTarget(null);
    setBidDeleteError(null);
    setBidMemberSearch('');
    setBidMemberStatusFilter('ALL');
    setTab('groups');
    if (onBackToOverview) {
      onBackToOverview();
    } else {
      setInternalSchemeParam(null);
    }
  }, [onBackToOverview]);
  const [schemes, setSchemes] = useState<BidSchemeRow[]>([]);
  const [stdSchedule, setStdSchedule] = useState<BidStdRow[]>([]);
  const [nextGroupName, setNextGroupName] = useState('');
  const [groups, setGroups] = useState<BidGroupRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [enrollSuccess, setEnrollSuccess] = useState<{
    customerName: string;
    customerCode: string;
    groupName: string;
    membershipCode: string;
    slotNumber: number;
  } | null>(null);

  // Selected Group Detail, Month Detail & Member Payment Detail
  const [selectedGroupId, setSelectedGroupId] = useState<number | null>(null);
  const [selectedMonthNumber, setSelectedMonthNumber] = useState<number | null>(null);
  const [monthWinnerDraft, setMonthWinnerDraft] = useState('');
  const [winnerSaving, setWinnerSaving] = useState(false);
  const [bidDeleteTarget, setBidDeleteTarget] = useState<{ kind: 'group' | 'member'; id: number; label: string } | null>(null);
  const [bidDeleteSaving, setBidDeleteSaving] = useState(false);
  const [bidDeleteError, setBidDeleteError] = useState<string | null>(null);
  const [bidDeleteSuccess, setBidDeleteSuccess] = useState<string | null>(null);
  const [winnerError, setWinnerError] = useState<string | null>(null);
  const [winnerSuccess, setWinnerSuccess] = useState<string | null>(null);
  const [groupDetail, setGroupDetail] = useState<{
    group: BidGroupRow;
    members: BidMemberRow[];
    months: BidMonthRow[];
    monthDues?: BidMonthDueRow[];
  } | null>(null);
  const [bidMemberSearch, setBidMemberSearch] = useState('');
  const [bidMemberStatusFilter, setBidMemberStatusFilter] = useState<PaymentFilter>('ALL');
  const [selectedMemberId, setSelectedMemberId] = useState<number | null>(null);
  const customerDetailsRef = useRef<HTMLElement | null>(null);
  const [memberDetailError, setMemberDetailError] = useState<string | null>(null);
  const [memberDetail, setMemberDetail] = useState<{
    member: BidMemberProfileDetail;
    dues: InstallmentDueItem[];
    upcomingMonths: Array<{ month_number: number; due_date: string }>;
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

  // Create Bid Group Modal
  const [createOpen, setCreateOpen] = useState(false);
  const [createForm, setCreateForm] = useState({
    schemeId: '',
    memberCount: 10,
    roundingPolicy: 'FLOOR' as 'FLOOR' | 'ROUND_HALF_UP' | 'CEIL',
    winnerReceivesDividend: true,
    allowDuplicateWinners: false,
    maxBidBps: 4500,
    startDate: businessNow().date,
  });
  const [createSaving, setCreateSaving] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  // Edit Bid Group Capacity Modal
  const [editBidCapOpen, setEditBidCapOpen] = useState(false);
  const [editBidCapValue, setEditBidCapValue] = useState(10);
  const [editBidCapSaving, setEditBidCapSaving] = useState(false);
  const [editBidCapError, setEditBidCapError] = useState<string | null>(null);

  // Add Customer Modal
  const [addMemberOpen, setAddMemberOpen] = useState(false);
  const [enrollBidGroupId, setEnrollBidGroupId] = useState('');
  const [selectedCustomerId, setSelectedCustomerId] = useState<number | null>(null);
  const [selectedCustomerObj, setSelectedCustomerObj] = useState<MemberPickerCustomer | null>(null);
  const [slotMode, setSlotMode] = useState<SlotSelectionMode>('direct');
  const [indirectCustomerId, setIndirectCustomerId] = useState('');
  const [newIndirectName, setNewIndirectName] = useState('');
  const [sharedState, setSharedState] = useState<SharedMembershipFormState>(() =>
    createInitialSharedMembershipState(),
  );
  const [enrollWithdrawalMonth, setEnrollWithdrawalMonth] = useState('');
  const [addMemberIdempotencyKey, setAddMemberIdempotencyKey] = useState('');
  const [addMemberError, setAddMemberError] = useState<string | null>(null);
  const [addMemberSaving, setAddMemberSaving] = useState(false);

  // Edit Bid Member Withdrawal Month Modal
  const [editBidMonthOpen, setEditBidMonthOpen] = useState(false);
  const [editBidMonthDraft, setEditBidMonthDraft] = useState('');
  const [editBidMonthSaving, setEditBidMonthSaving] = useState(false);
  const [editBidMonthError, setEditBidMonthError] = useState<string | null>(null);

  // Auction Workbench State
  const [auctionGroupId, setAuctionGroupId] = useState<string>('');
  const [auctionDetail, setAuctionDetail] = useState<{
    group: BidGroupRow;
    members: BidMemberRow[];
    months: BidMonthRow[];
  } | null>(null);
  const [auctionMonth, setAuctionMonth] = useState<number>(1);
  const [dateDraft, setDateDraft] = useState<string | null>(null);
  const [timeDraft, setTimeDraft] = useState<string | null>(null);
  const [calendarRevision, setCalendarRevision] = useState(0);
  const [now, setNow] = useState(() => businessNow());
  useEffect(() => {
    const interval = setInterval(() => setNow(businessNow()), 30000);
    return () => clearInterval(interval);
  }, []);
  const [draftBid, setDraftBid] = useState<string | null>(null);
  const [calculatorScheme, setCalculatorScheme] = useState('');
  const [auctionWinnerMemberId, setAuctionWinnerMemberId] = useState('');
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [finalizing, setFinalizing] = useState(false);
  const [finalizeMsg, setFinalizeMsg] = useState<string | null>(null);
  const [monthReceiptError, setMonthReceiptError] = useState<string | null>(null);

  // Reversal & Payout Modals
  const [reverseMonthId, setReverseMonthId] = useState<number | null>(null);
  const [reverseReason, setReverseReason] = useState('');
  const [reversing, setReversing] = useState(false);

  const [payoutMonth, setPayoutMonth] = useState<BidMonthRow | null>(null);
  const [payoutMemberId, setPayoutMemberId] = useState('');
  const [payoutDate, setPayoutDate] = useState(() => businessNow().date);
  const [payoutMethod, setPayoutMethod] = useState<'BANK_TRANSFER' | 'UPI' | 'CASH' | 'CHEQUE' | 'OTHER'>('BANK_TRANSFER');
  const [payoutRef, setPayoutRef] = useState('');
  const [payoutSaving, setPayoutSaving] = useState(false);

  useEffect(() => {
    setTab(defaultFocus === 'auctions' ? 'auctions' : 'groups');
  }, [defaultFocus]);

  const loadAll = useCallback(async (opts: { silent?: boolean } = {}) => {
    if (!opts.silent) {
      setLoading(true);
    }
    setError(null);
    try {
      const [schRes, grpRes] = await Promise.all([
        api.get<{ schemes: BidSchemeRow[]; standardSchedule: BidStdRow[] }>('/api/bid-chit/schemes'),
        api.get<{ groups: BidGroupRow[]; nextGroupName: string }>('/api/bid-chit/groups'),
      ]);
      setSchemes(schRes.schemes);
      setStdSchedule(schRes.standardSchedule);
      setGroups(grpRes.groups);
      setNextGroupName(grpRes.nextGroupName);
      setAuctionGroupId((id) => grpRes.groups.some((g) => String(g.id) === id)
        ? id : String(grpRes.groups[0]?.id ?? ''));
    } catch (err) {
      setError(err instanceof Error ? err.message : tr("Failed to load Bid Chit module"));
    } finally {
      if (!opts.silent) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const auctionRequest = useRef(0);
  const loadGroupDetail = useCallback(async (id: number, target: 'detail' | 'auction') => {
    const request = target === 'auction' ? ++auctionRequest.current : null;
    try {
      const res = await api.get<{
        group: BidGroupRow;
        members: BidMemberRow[];
        months: BidMonthRow[];
        monthDues?: BidMonthDueRow[];
      }>(`/api/bid-chit/groups/${id}`);
      if (target === 'detail') setGroupDetail(res);
      else if (request === auctionRequest.current) setAuctionDetail(res);
    } catch (err) {
      if (request !== null && request !== auctionRequest.current) return;
      setError(err instanceof Error ? err.message : tr("Failed to load group details"));
    }
  }, []);

  useEffect(() => {
    if (selectedGroupId) void loadGroupDetail(selectedGroupId, 'detail');
  }, [selectedGroupId, loadGroupDetail]);

  const loadMemberDetail = useCallback(async (memberId: number) => {
    setMemberDetailError(null);
    try {
      const res = await api.get<{
        member: BidMemberProfileDetail;
        dues: InstallmentDueItem[];
        upcomingMonths: Array<{ month_number: number; due_date: string }>;
        shareHistory?: SharedMembershipShareHistoryRow[];
        payoutAllocations?: SharedPayoutAllocation[];
      }>(`/api/bid-chit/members/${memberId}`);
      setMemberDetail(res);
    } catch (err) {
      setMemberDetailError(err instanceof Error ? err.message : tr("Failed to load member payment history"));
    }
  }, []);

  const openMemberDetails = useCallback((memberId: number) => {
    setMemberDetail(null);
    setMemberDetailError(null);
    setSelectedMemberId(memberId);
  }, []);

  useEffect(() => {
    if (selectedMemberId) void loadMemberDetail(selectedMemberId);
  }, [selectedMemberId, loadMemberDetail]);

  useEffect(() => {
    if (selectedMemberId !== null || selectedGroupId !== null || selectedMonthNumber !== null) {
      if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
        window.scrollTo({ top: 0, behavior: 'auto' });
      }
      customerDetailsRef.current?.scrollIntoView?.({ block: 'start', behavior: 'auto' });
    }
  }, [selectedMemberId, selectedGroupId, selectedMonthNumber]);

  const filteredGroupMembers = useMemo(() => {
    if (!groupDetail) return [];
    const q = bidMemberSearch.trim().toLowerCase();
    return groupDetail.members.filter((m) => {
      if (!matchesPaymentStatus(bidMemberStatusFilter, bidMemberPaymentStatus(m))) {
        return false;
      }
      if (q) {
        const hay = `${m.customer_name} ${m.customer_mobile ?? ''} ${m.membership_code} ${m.customer_code} ${m.secondary_customer_name ?? ''} ${m.secondary_customer_code ?? ''} ${m.secondary_customer_mobile ?? ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [groupDetail, bidMemberSearch, bidMemberStatusFilter]);

  useEffect(() => {
    if (auctionGroupId) void loadGroupDetail(Number(auctionGroupId), 'auction');
  }, [auctionGroupId, loadGroupDetail]);

  const groupForBid = auctionDetail?.group.id === Number(auctionGroupId) ? auctionDetail.group : null;
  const currentAuctionMonthObj = groupForBid
    ? auctionDetail?.months.find((m) => m.month_number === auctionMonth)
    : undefined;
  const savedDate = currentAuctionMonthObj?.auction_date;
  const auctionDate = dateDraft ?? savedDate ?? now.date;
  const auctionTime = timeDraft ?? currentAuctionMonthObj?.auction_time ?? '';
  const future = auctionDate > now.date || (auctionDate === now.date && auctionTime > now.time);
  const unsavedSchedule = Boolean((savedDate && savedDate !== auctionDate) ||
    auctionTime !== (currentAuctionMonthObj?.auction_time ?? ''));
  useEffect(() => {
    setDateDraft(null);
    setTimeDraft(null);
    setFinalizeMsg(null);
    setPreviewError(null);
  }, [auctionGroupId, auctionMonth]);
  const standalone = groups.length === 0;
  const scheme = standalone
    ? schemes.find((s) => s.id === Number(calculatorScheme)) ?? schemes[0]
    : schemes.find((s) => s.id === groupForBid?.scheme_id);
  const {
    previewCalc, calculationError, estimateOnly, locked, scheduled, reserved,
    scheduledBid, bidText, memberCount,
  } = previewBid({
    scheme, groupForBid: groupForBid && auctionDetail ? {
      ...groupForBid, active_members: auctionDetail.members.filter(m => m.status === 'ACTIVE').length,
    } : null, currentAuctionMonthObj, auctionMonth, stdSchedule,
    draftBid, standalone,
  });
  const changeBid = (value: string) => {
    setDraftBid(value);
    setPreviewError(null);
  };
  const resetCalculator = () => {
    setDraftBid(null);
    setPreviewError(null);
    setFinalizeMsg(null);
  };

  useEffect(() => {
    setSelectedGroupId(null);
    setSelectedMonthNumber(null);
    setGroupDetail(null);
    setSelectedMemberId(null);
    setMemberDetail(null);
    setBidDeleteTarget(null);
    setBidDeleteError(null);
    setBidMemberSearch('');
    setBidMemberStatusFilter('ALL');
    if (activeSchemeParam !== null) {
      setTab('groups');
    }
  }, [activeSchemeParam]);

  const activeSchemeObj = useMemo(
    () => (resolvedSchemeId ? schemes.find((s) => s.id === resolvedSchemeId) ?? null : null),
    [schemes, resolvedSchemeId],
  );

  const activeSchemeGroups = useMemo(
    () => (activeSchemeObj ? groups.filter((g) => g.scheme_id === activeSchemeObj.id) : []),
    [groups, activeSchemeObj],
  );

  const selectedCreateScheme =
    schemes.find((s) => String(s.id) === String(createForm.schemeId)) ?? schemes[0];
  const createSchemeMinMembers = selectedCreateScheme
    ? getBidMinimumMemberCount(selectedCreateScheme)
    : 10;

  const handleCreateGroup = async (e: React.FormEvent) => {
    e.preventDefault();
    const chosenCapacity = Number(createForm.memberCount);
    if (!Number.isInteger(chosenCapacity) || chosenCapacity < createSchemeMinMembers) {
      setCreateError(
        `Minimum membership requirement for ${selectedCreateScheme?.name || 'this scheme'} is ${createSchemeMinMembers} memberships.`,
      );
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(createForm.startDate)) {
      setCreateError(tr('Enter a valid Group Start Date in DD/MM/YYYY format (e.g., 15/02/2027).'));
      return;
    }
    setCreateError(null);
    setCreateSaving(true);
    try {
      const created = await api.post<{ group: Pick<BidGroupRow, 'scheme_id'> }>('/api/bid-chit/groups', {
        ...createForm,
        schemeId: Number(createForm.schemeId),
        memberCount: chosenCapacity,
        maxBidBps: Number(createForm.maxBidBps),
      });
      selectScheme(created.group.scheme_id);
      setTab('groups');
      setCreateOpen(false);
      resetCalculator();
      await loadAll();
    } catch (err) {
      setCreateError(err instanceof Error ? err.message : tr("Failed to create group"));
    } finally {
      setCreateSaving(false);
    }
  };

  const openEnrollModal = (targetGroupId?: number) => {
    setAddMemberError(null);
    setSelectedCustomerId(null);
    setSelectedCustomerObj(null);
    setSlotMode('direct');
    setIndirectCustomerId('');
    setNewIndirectName('');
    setSharedState(createInitialSharedMembershipState());
    setEnrollWithdrawalMonth('');
    setAddMemberIdempotencyKey(`BD-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
    setEnrollBidGroupId(
      targetGroupId
        ? String(targetGroupId)
        : selectedGroupId
          ? String(selectedGroupId)
          : groups[0]
            ? String(groups[0].id)
            : '',
    );
    setAddMemberOpen(true);
  };

  const handleSaveBidWithdrawalMonth = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedMemberId || editBidMonthSaving) return;
    setEditBidMonthError(null);
    setEditBidMonthSaving(true);
    try {
      await api.patch(`/api/bid-chit/members/${selectedMemberId}/withdrawal-month`, {
        withdrawalMonth: editBidMonthDraft ? Number(editBidMonthDraft) : null,
      });
      setEditBidMonthOpen(false);
      await loadMemberDetail(selectedMemberId);
      if (selectedGroupId) await loadGroupDetail(selectedGroupId, 'detail');
      await loadAll();
    } catch (err) {
      setEditBidMonthError(err instanceof Error ? err.message : tr('Unable to update collection month'));
    } finally {
      setEditBidMonthSaving(false);
    }
  };

  const handleAddMember = async (e: React.FormEvent) => {
    e.preventDefault();
    if (addMemberSaving) return;

    const targetGroupId = Number(enrollBidGroupId || selectedGroupId);
    if (!targetGroupId) {
      setAddMemberError(tr('Please select a Bid Chit Group.'));
      return;
    }

    if (!selectedCustomerId) {
      setAddMemberError(tr('Select an existing customer'));
      return;
    }
    if (slotMode === 'new_indirect' && newIndirectName.trim().length < 2) {
      setAddMemberError(tr('Please enter an indirect customer name (at least 2 characters).'));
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
        setAddMemberError(tr(sharedCheck.error));
        return;
      }
      if (
        sharedState.secondarySlotMode === 'new_indirect' &&
        sharedState.secondaryNewIndirectName.trim().length < 2
      ) {
        setAddMemberError(
          tr('Please enter a secondary indirect customer name (at least 2 characters).'),
        );
        return;
      }
    }
    setAddMemberError(null);
    setAddMemberSaving(true);
    try {
      const res = await api.post<{
        member: { membership_code: string; slot_number: number; slot_holder_name?: string | null };
        customer: { customer_code: string; full_name: string };
        group: { group_name: string };
      }>(`/api/bid-chit/groups/${targetGroupId}/members`, {
        customerId: selectedCustomerId,
        indirectCustomerId: slotMode === 'existing_indirect' ? indirectCustomerId : null,
        indirectName: slotMode === 'new_indirect' ? newIndirectName.trim() : null,
        joinedDate: businessNow().date,
        withdrawalMonth: enrollWithdrawalMonth ? Number(enrollWithdrawalMonth) : null,
        idempotencyKey: addMemberIdempotencyKey,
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
      setAddMemberOpen(false);
      setEnrollSuccess({
        customerName: res.member.slot_holder_name || res.customer.full_name,
        customerCode: res.customer.customer_code,
        groupName: res.group.group_name,
        membershipCode: res.member.membership_code,
        slotNumber: res.member.slot_number,
      });
      if (selectedGroupId) await loadGroupDetail(selectedGroupId, 'detail');
      if (Number(auctionGroupId) === targetGroupId) await loadGroupDetail(targetGroupId, 'auction');
      await loadAll();
    } catch (err) {
      setAddMemberError(err instanceof Error ? err.message : tr("Failed to add customer"));
    } finally {
      setAddMemberSaving(false);
    }
  };

  const live = !scheduled && !reserved;
  const saveSchedule = async () => {
    if (!groupForBid || !live || locked || finalizing) return;
    setFinalizing(true);
    setPreviewError(null);
    setFinalizeMsg(null);
    try {
      await api.post('/api/bid-chit/auctions/schedule', {
        bidGroupId: groupForBid.id, monthNumber: auctionMonth, auctionDate, auctionTime: auctionTime || null,
      });
      await loadGroupDetail(groupForBid.id, 'auction');
      if (selectedGroupId && selectedGroupId === groupForBid.id) {
        await loadGroupDetail(selectedGroupId, 'detail');
      }
      setCalendarRevision((n) => n + 1);
      setDateDraft(null);
      setTimeDraft(null);
      setFinalizeMsg(tr("Auction saved for") + ' ' + formatDateDDMMYYYY(auctionDate) + (auctionTime ? ' ' + tr("at") + ' ' + auctionTime + ' IST' : ''));
    } catch (err) {
      setPreviewError(err instanceof Error ? err.message : tr("Could not schedule auction."));
    } finally {
      setFinalizing(false);
    }
  };

  const handleFinalizeAuction = async () => {
    if (!auctionDetail || !previewCalc || estimateOnly || finalizing || (live && (future || unsavedSchedule))) return;
    setPreviewError(null);
    setFinalizeMsg(null);
    setFinalizing(true);
    try {
      const bidPaise = scheduled || reserved ? null : previewCalc.appliedBidPaise;

      await api.post(live ? '/api/bid-chit/auctions/finalize' : '/api/bid-chit/months/process', {
        bidGroupId: auctionDetail.group.id,
        monthNumber: auctionMonth,
        auctionDate: live ? auctionDate : undefined,
        winnerMemberId: !reserved && auctionWinnerMemberId ? Number(auctionWinnerMemberId) : null,
        bidAmountPaise: bidPaise,
        expectedMemberCount: memberCount,
      });

      setCalendarRevision((n) => n + 1);
      setFinalizeMsg(`${tr('Month')} ${auctionMonth} ${tr('is finalized and locked.')}`);
      await loadGroupDetail(auctionDetail.group.id, 'auction');
      if (selectedGroupId && selectedGroupId === auctionDetail.group.id) {
        await loadGroupDetail(selectedGroupId, 'detail');
      }
      await loadAll();
    } catch (err) {
      setPreviewError(err instanceof Error ? err.message : tr("Failed to finalize auction"));
    } finally {
      setFinalizing(false);
    }
  };

  const handleSaveMonthWinner = async (monthId: number) => {
    if (!monthWinnerDraft || winnerSaving || !selectedGroupId) return;
    setWinnerError(null);
    setWinnerSuccess(null);
    setWinnerSaving(true);
    try {
      const res = await api.patch<{
        winner: {
          winner_member_id: number;
          winner_customer_name: string;
          winner_customer_code: string;
          month_number: number;
        };
      }>(`/api/bid-chit/months/${monthId}/winner`, {
        winnerMemberId: Number(monthWinnerDraft),
      });
      setAuctionWinnerMemberId(String(res.winner.winner_member_id));
      setWinnerSuccess(
        `${res.winner.winner_customer_name} (${res.winner.winner_customer_code}) ${tr('saved as winner for Month')} ${res.winner.month_number}.`,
      );
      await Promise.all([
        loadGroupDetail(selectedGroupId, 'detail'),
        loadGroupDetail(selectedGroupId, 'auction'),
        loadAll(),
      ]);
    } catch (err) {
      setWinnerError(err instanceof Error ? err.message : tr('Could not save selected winner.'));
    } finally {
      setWinnerSaving(false);
    }
  };

  const handleReverseMonth = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!reverseMonthId) return;
    setReversing(true);
    try {
      await api.post(`/api/bid-chit/auctions/${reverseMonthId}/reverse`, {
        reason: reverseReason,
      });
      setReverseMonthId(null);
      setReverseReason('');
      if (selectedGroupId) await loadGroupDetail(selectedGroupId, 'detail');
      if (auctionGroupId) await loadGroupDetail(Number(auctionGroupId), 'auction');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : tr("Reversal failed"));
    } finally {
      setReversing(false);
    }
  };

  const handleBidPayout = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!payoutMonth) return;
    setPayoutSaving(true);
    try {
      await api.post(`/api/bid-chit/auctions/${payoutMonth.id}/payout`, {
        bidMemberId: payoutMemberId ? Number(payoutMemberId) : null,
        payoutDate,
        paymentMethod: payoutMethod,
        transactionRef: payoutRef || null,
      });
      setPayoutMonth(null);
      setPayoutMemberId('');
      if (selectedGroupId) await loadGroupDetail(selectedGroupId, 'detail');
      if (auctionGroupId) await loadGroupDetail(Number(auctionGroupId), 'auction');
      await loadAll();
    } catch (err) {
      setError(err instanceof Error ? err.message : tr("Payout failed"));
    } finally {
      setPayoutSaving(false);
    }
  };

  const exportAuctionReport = (group: BidGroupRow, months: BidMonthRow[]) => {
    const finalized = months.filter((m) => m.status === 'FINALIZED');
    void import('@/lib/pdfGenerator').then(({ downloadReportPdf }) =>
      downloadReportPdf({
        title: `${tr('Auction Report')} — ${group.group_name}`,
        companyName: 'Alaiamman Chit Fund',
        companyAddress: `${group.group_code} · ${group.scheme_name} · ${group.member_count} capacity`,
        filterSummary: `Rounding: ${group.rounding_policy} | Commission: 3%`,
        columns: [tr("Month"), tr("Date"), tr("Type"), tr("Winner"), tr("Applied Bid"), tr("Payout"), tr("Commission"), tr('Members'), 'Dividend/Member', tr("Installment")],
        rows: finalized.map((m) => [
          `M${m.month_number}`,
          formatDateDDMMYYYY(m.auction_date || m.due_date),
          m.is_reserved ? tr("Reserved") : group.bid_method === 'STANDARDIZED' ? tr("Standard") : tr("Auction"),
          m.winner_customer_name || (m.is_reserved ? tr("Company Reserved") : tr("Pending Recipient")),
          formatINR(m.applied_bid_paise),
          formatINR(m.payout_paise),
          formatINR(m.commission_paise),
          String(m.finalized_member_count ?? group.member_count),
          formatINR(m.individual_dividend_paise),
          formatINR(m.installment_paise),
        ]),
        summaryItems: [
          { label: tr("Finalized Months"), value: String(finalized.length) },
          { label: tr("Total Commission"), value: formatINR(finalized.reduce((s, m) => s + m.commission_paise, 0)) },
          { label: tr("Total Payouts"), value: formatINR(finalized.reduce((s, m) => s + m.payout_paise, 0)) },
        ],
        filename: `Auction-Report-${group.group_code}`,
      }),
    );
  };


  const renderEnrollModal = () => {
    const targetBidGroup = groups.find((g) => g.id === Number(enrollBidGroupId || selectedGroupId));
    const bidDuration = targetBidGroup?.duration_months ?? 10;
    const openMonths = Array.from({ length: bidDuration }, (_, i) => i + 1).filter(
      (mn) => mn !== 2 && mn !== bidDuration,
    );
    return (
      <Modal
        open={addMemberOpen}
        onClose={() => setAddMemberOpen(false)}
        title={tr('Add Customer')}
        size="sm"
      >
        <form onSubmit={handleAddMember} className="space-y-4">
          {addMemberError && <ErrorBanner message={addMemberError} />}

          <MemberPicker
            kind="bid"
            groupId={enrollBidGroupId}
            selected={selectedCustomerId}
            selectedCustomer={selectedCustomerObj}
            onSelect={(id, c) => {
              if (addMemberSaving) return;
              setSelectedCustomerId(id);
              setSelectedCustomerObj(c ?? null);
              setSlotMode('direct');
              setIndirectCustomerId(c?.indirect_customers?.[0]?.id ?? '');
              setNewIndirectName('');
              setAddMemberError(null);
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
                kind="bid"
                groupId={enrollBidGroupId || String(selectedGroupId || '')}
                primaryCustomerId={selectedCustomerId}
                state={sharedState}
                disabled={addMemberSaving}
                onChange={(next) => {
                  setSharedState(next);
                  setAddMemberError(null);
                }}
              />
              <SelectField
                label={tr('Collection / Withdrawal Month (Optional)')}
                value={enrollWithdrawalMonth}
                onChange={(e) => setEnrollWithdrawalMonth(e.target.value)}
              >
                <option value="">{tr('Assign later (Optional — Admin can edit anytime)')}</option>
                {openMonths.map((mn) => (
                  <option key={mn} value={mn}>
                    {tr('Month')} {mn}
                  </option>
                ))}
              </SelectField>
              <p className="text-[11px] text-[#758195]">
                {tr(`Month 2 and Month ${bidDuration} are reserved for the company. Any number of members can collect in other months.`)}
              </p>
            </>
          )}

          <div className="flex flex-wrap justify-end gap-2.5 pt-2">
            <Button type="button" variant="secondary" onClick={() => setAddMemberOpen(false)}>
              {tr('Cancel')}
            </Button>
            <Button type="submit" loading={addMemberSaving} disabled={!selectedCustomerId} icon={<Save className="w-4 h-4" />}>
              {tr('Add Customer')}
            </Button>
          </div>
        </form>
      </Modal>
    );
  };

  const renderDeleteConfirmModal = () => (
    <Modal
      open={Boolean(bidDeleteTarget)}
      onClose={() => { if (!bidDeleteSaving) setBidDeleteTarget(null); }}
      title={bidDeleteTarget?.kind === 'group' ? tr('Delete Bid Chit Group') : tr('Remove Bid Chit Member')}
      subtitle={bidDeleteTarget?.label}
      size="sm"
    >
      <div className="space-y-4 text-xs">
        {bidDeleteError && <ErrorBanner message={bidDeleteError} />}
        <p className="text-[#475569]">
          {bidDeleteTarget?.kind === 'group'
            ? tr('Groups can only be deleted when no members, finalized auctions, or payments exist.')
            : tr('Members can only be removed if they have not won an auction and have no recorded payments.')}
        </p>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="secondary" disabled={bidDeleteSaving} onClick={() => setBidDeleteTarget(null)}>
            {tr('Cancel')}
          </Button>
          <Button
            type="button"
            variant="danger"
            loading={bidDeleteSaving}
            disabled={bidDeleteSaving}
            icon={<Trash2 className="w-3.5 h-3.5" />}
            onClick={async () => {
              if (!bidDeleteTarget || bidDeleteSaving) return;
              const target = bidDeleteTarget;
              setBidDeleteSaving(true);
              setBidDeleteError(null);
              try {
                if (target.kind === 'group') {
                  await api.delete(`/api/bid-chit/groups/${target.id}`);
                  setGroups((prev) => prev.filter((g) => g.id !== target.id));
                  setSelectedGroupId(null);
                  setSelectedMonthNumber(null);
                  setGroupDetail(null);
                  if (Number(auctionGroupId) === target.id || auctionDetail?.group.id === target.id) {
                    setAuctionGroupId('');
                    setAuctionDetail(null);
                  }
                  setBidDeleteTarget(null);
                  setBidDeleteSuccess(`${tr('Deleted group')} ${target.label}.`);
                  await loadAll({ silent: true });
                } else {
                  await api.delete(`/api/bid-chit/members/${target.id}`);
                  setSelectedMemberId(null);
                  setMemberDetail(null);
                  setBidDeleteTarget(null);
                  setBidDeleteSuccess(`${tr('Removed member')} ${target.label}.`);
                  if (selectedGroupId) await loadGroupDetail(selectedGroupId, 'detail');
                  await loadAll({ silent: true });
                }
              } catch (err) {
                setBidDeleteError(err instanceof Error ? err.message : tr('Delete operation blocked.'));
              } finally {
                setBidDeleteSaving(false);
              }
            }}
          >
            {tr('Confirm Delete')}
          </Button>
        </div>
      </div>
    </Modal>
  );

  if (loading) return <LoadingState label={tr("Loading Bid Chit schemes and groups...")} />;
  if (error) return <ErrorBanner message={error} onRetry={loadAll} />;

  // Level 3: Member Installment & Payment Management View
  if (selectedMemberId !== null) {
    const bm = memberDetail?.member ?? null;
    return (
      <section ref={customerDetailsRef} data-testid="bid-customer-details-section" className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-3">
            <Button
              size="sm"
              variant="secondary"
              icon={<ArrowLeft className="w-3.5 h-3.5" />}
              onClick={() => {
                setSelectedMemberId(null);
                setMemberDetail(null);
                setMemberDetailError(null);
              }}
            >
              {bm
                ? `${tr("Back to")} ${bm.group_name} ${tr("Members")}`
                : groupDetail?.group
                  ? `${tr("Back to")} ${groupDetail.group.group_name} ${tr("Members")}`
                  : tr("Back to Bid Chit")}
            </Button>
            <h2 className="text-base sm:text-lg font-bold text-[#14243A]">
              {tr("Customer Details")}
            </h2>
          </div>
          {bm && (
            <div className="flex items-center gap-2">
              <div className="text-xs font-semibold text-[#758195] flex items-center gap-1.5">
                <Layers className="w-3.5 h-3.5 text-[#3676B8]" />
                <span>
                  {tr("Bid Chit")} → {bm.group_name} → {bm.customer_name}
                </span>
              </div>
              {hasPermission('bid_chit.manage') && !bm.has_won && (
                <Button
                  size="sm"
                  variant="danger"
                  icon={<Trash2 className="w-3.5 h-3.5" />}
                  onClick={() => {
                    setBidDeleteError(null);
                    setBidDeleteTarget({
                      kind: 'member',
                      id: bm.id,
                      label: `${bm.customer_name} (${bm.membership_code})`,
                    });
                  }}
                >
                  {tr('Remove Member')}
                </Button>
              )}
            </div>
          )}
        </div>

        {memberDetailError ? (
          <ErrorBanner
            message={memberDetailError}
            onRetry={() => {
              if (selectedMemberId) void loadMemberDetail(selectedMemberId);
            }}
          />
        ) : !memberDetail || !bm ? (
          <LoadingState label={tr('Loading customer details...')} />
        ) : (
        <>
        <MemberInstallmentManager
          info={{
            chitCategory: 'BID',
            membershipId: bm.id,
            customerId: bm.customer_id,
            customerName: bm.customer_name,
            slotHolderName: bm.slot_holder_name ?? null,
            customerCode: bm.customer_code,
            customerMobile: bm.customer_mobile || '',
            memberNumber: bm.membership_code,
            groupName: bm.group_name,
            groupCode: bm.group_code,
            chitValuePaise: bm.chit_value_paise,
            registrationDate: bm.joined_date,
            totalPayablePaise: bm.total_due_paise,
            totalPaidPaise: bm.total_paid_paise,
            remainingPaise: bm.remaining_paise,
            slotNumber: bm.slot_number,
            hasWon: bm.has_won,
            wonMonth: bm.won_month,
            isShared: Boolean(bm.is_shared),
            primarySharePct: bm.primary_share_pct ?? null,
            secondarySharePct: bm.secondary_share_pct ?? null,
            secondaryCustomerId: bm.secondary_customer_id ?? null,
            secondaryCustomerName: bm.secondary_customer_name ?? null,
            secondaryCustomerCode: bm.secondary_customer_code ?? null,
            secondaryCustomerMobile: bm.secondary_customer_mobile ?? null,
            secondarySlotHolderName: bm.secondary_slot_holder_name ?? null,
            shareHistory: memberDetail.shareHistory ?? [],
            payoutAllocations: memberDetail.payoutAllocations ?? [],
          }}
          dues={memberDetail.dues}
          canEditSharePct={hasPermission('bid_chit.manage')}
          upcomingMonthsCount={memberDetail.upcomingMonths.length}
          headerAction={
            hasPermission('bid_chit.manage') ? (
              <Button
                size="sm"
                variant="secondary"
                onClick={() => {
                  setEditBidMonthError(null);
                  setEditBidMonthDraft(bm.won_month ? String(bm.won_month) : '');
                  setEditBidMonthOpen(true);
                }}
              >
                {bm.won_month ? tr('Edit Collection Month') : tr('Assign Collection Month')}
              </Button>
            ) : undefined
          }
          onReload={async () => {
            await loadMemberDetail(selectedMemberId);
            if (selectedGroupId) await loadGroupDetail(selectedGroupId, 'detail');
            await loadAll();
          }}
        />
        <Modal
          open={editBidMonthOpen && Boolean(bm)}
          onClose={() => { if (!editBidMonthSaving) setEditBidMonthOpen(false); }}
          title={tr('Edit Collection / Withdrawal Month')}
          subtitle={bm ? `${bm.customer_name} · ${bm.group_name}` : undefined}
          size="sm"
        >
          <form onSubmit={handleSaveBidWithdrawalMonth} className="space-y-4">
            {editBidMonthError && <ErrorBanner message={editBidMonthError} />}
            <SelectField
              label={tr(`Collection Month (Month 2 and Month ${bm.duration_months} reserved for company)`)}
              value={editBidMonthDraft}
              onChange={(e) => setEditBidMonthDraft(e.target.value)}
            >
              <option value="">{tr('Not assigned yet')}</option>
              {Array.from({ length: bm.duration_months }, (_, i) => i + 1)
                .filter((mn) => mn !== 2 && mn !== bm.duration_months)
                .map((mn) => (
                  <option key={mn} value={mn}>
                    {tr('Month')} {mn}
                  </option>
                ))}
            </SelectField>
            <p className="text-[11px] text-[#758195]">
              {tr('Any number of members can collect during any open month.')}
            </p>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" disabled={editBidMonthSaving} onClick={() => setEditBidMonthOpen(false)}>
                {tr('Cancel')}
              </Button>
              <Button type="submit" loading={editBidMonthSaving}>
                {tr('Save Month')}
              </Button>
            </div>
          </form>
        </Modal>
        </>
        )}
        {renderDeleteConfirmModal()}
      </section>
    );
  }

  const eligibleMembers = auctionDetail
    ? auctionDetail.members.filter((m) => auctionDetail.group.allow_duplicate_winners || !m.has_won)
    : [];

  const renderAuctionWorkbench = (scopedMonth = false) => (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
      <div className="lg:col-span-5 space-y-4">
        {!scopedMonth && (
          standalone ? (
            <>
              <SelectField label={tr("Chit scheme")} value={scheme?.id ?? ''}
                onChange={(e) => { setCalculatorScheme(e.target.value); resetCalculator(); }}>
                {schemes.map((s) => (
                  <option key={s.id} value={s.id}>{formatINR(s.chit_value_paise)} · {s.duration_months} {tr("months")}</option>
                ))}
              </SelectField>
              <p className="text-xs text-[#475569]">{tr("Create a group to save an auction.")}</p>
            </>
          ) : (
            <SelectField
              disabled={finalizing}
              label={tr("Chit group")}
              value={auctionGroupId}
              onChange={(e) => {
                resetCalculator();
                setAuctionGroupId(e.target.value);
                setAuctionMonth(1);
                setAuctionWinnerMemberId('');
                setFinalizeMsg(null);
              }}
            >
              {groups.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.group_name} ({g.scheme_code})
                </option>
              ))}
            </SelectField>
          )
        )}
        {groupForBid && auctionDetail && (
          <>
            <div className={`grid ${scopedMonth ? 'grid-cols-1' : 'grid-cols-2'} gap-3`}>
              {!scopedMonth && (
                <SelectField
                  disabled={finalizing}
                  label={tr("Month")}
                  value={auctionMonth}
                  onChange={(e) => {
                    resetCalculator();
                    setAuctionWinnerMemberId('');
                    setAuctionMonth(Number(e.target.value));
                    setFinalizeMsg(null);
                  }}
                >
                  {auctionDetail.months.map((m) => (
                    <option key={m.id} value={m.month_number}>
                      {tr("Month")} {m.month_number} {m.is_reserved ? tr("(Reserved)") : ''} — {m.status === 'FINALIZED' ? tr("Finalized") : m.status === 'REVERSED' ? tr("Reversed") : tr("Pending")}
                    </option>
                  ))}
                </SelectField>
              )}
              {live && (
                <InputField label={tr("Auction date")} type="date" disabled={locked || finalizing}
                  value={auctionDate} min={groupForBid.start_date}
                  onChange={(e) => { setDateDraft(e.target.value); setFinalizeMsg(null); setPreviewError(null); }} />
              )}
            </div>
            {live && !locked && hasPermission('bid_chit.auction') && (
              <div className="space-y-2">
                <div className="flex flex-wrap items-end gap-2">
                  <InputField label={tr("Time (IST, optional)")} className="flex-1" type="time"
                    value={auctionTime} disabled={finalizing}
                    onChange={(e) => { setTimeDraft(e.target.value); setFinalizeMsg(null); setPreviewError(null); }} />
                  <Button variant="secondary" disabled={finalizing || !auctionDate || auctionDate < now.date}
                    onClick={saveSchedule}>{savedDate ? tr("Reschedule") : tr("Schedule auction")}</Button>
                </div>
                {unsavedSchedule && <p className="text-xs text-amber-800">{tr("Save the new schedule before finalizing.")}</p>}
              </div>
            )}

            {currentAuctionMonthObj?.status === 'FINALIZED' ? (
              <div className="p-3.5 rounded-lg bg-[#16865C]/10 border border-[#16865C]/30 text-xs text-[#16865C] flex items-center gap-2">
                <Lock className="w-4 h-4 shrink-0" />
                <span>
                  {tr("Month")} {auctionMonth} {tr("is finalized and locked.")}
                </span>
              </div>
            ) : (
              <>
                {previewCalc?.isReserved ? (
                  <div className="p-3.5 rounded-lg bg-[#14243A]/8 border border-[#14243A]/20 text-xs text-[#14243A] space-y-1">
                    <div className="font-semibold flex items-center gap-1.5">
                      <AlertTriangle className="w-4 h-4 text-[#D99A28]" />
                      {tr("Company Reserved")}
                    </div>
                    <p className="text-[#475569]">{tr("Full installment due. No bidding, commission or dividend.")}</p>
                  </div>
                ) : (
                  <>
                    {scheduled && scheduledBid != null && (
                      <p className="text-xs text-[#475569]">
                        {tr("Scheduled bid for month")} {auctionMonth} · <strong>{formatINR(scheduledBid)}</strong>
                      </p>
                    )}

                    <SelectField
                      label={
                        auctionDetail.group.bid_method === 'STANDARDIZED'
                          ? tr("Recipient (optional)")
                          : tr("Winner")
                      }
                      required={auctionDetail.group.bid_method === 'LIVE_AUCTION'}
                      value={auctionWinnerMemberId}
                      onChange={(e) => setAuctionWinnerMemberId(e.target.value)}
                    >
                      <option value="">{scheduled ? tr("Select later") : eligibleMembers.length ? tr("Choose a winner") : tr("No eligible members")}</option>
                      {eligibleMembers.map((m) => (
                        <option key={m.id} value={m.id}>
                          Slot #{m.slot_number} — {m.customer_name} ({m.customer_code})
                        </option>
                      ))}
                    </SelectField>
                  </>
                )}

                {previewError && <ErrorBanner message={previewError} />}
                {finalizeMsg && (
                  <div className="p-3 rounded-lg bg-[#16865C]/10 border border-[#16865C]/30 text-xs text-[#16865C] font-medium">
                    {finalizeMsg}
                  </div>
                )}

                {hasPermission('bid_chit.auction') && (
                  <Button
                    className="w-full"
                    icon={<Gavel className="w-4 h-4" />}
                    loading={finalizing}
                    disabled={!previewCalc || estimateOnly || (live && (!auctionWinnerMemberId || future || !auctionDate || unsavedSchedule))}
                    onClick={handleFinalizeAuction}
                  >
                    {live ? (future ? tr("Waiting for auction") : tr("Finalize & lock month") + ' ' + auctionMonth)
                      : tr("Generate dues & lock month") + ' ' + auctionMonth}
                  </Button>
                )}
              </>
            )}
          </>
        )}
      </div>

      {/* Right: Calculation Preview Card */}
      <div className="lg:col-span-7">
        <div className="bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg p-5 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h4 className="text-sm font-bold text-[#14243A]">
                {reserved ? tr("Company Reserved Month") : scheduled ? tr("Standard monthly dues") : tr("Bid calculator")}
              </h4>
              {scheme && (
                <p className="mt-1 text-xs text-[#475569]">
                  {formatINR(scheme.chit_value_paise)} {tr("chit ·")} {formatINR(scheme.base_installment_paise)} {tr("base installment")}
                </p>
              )}
            </div>
            {reserved || (scheduled && !standalone) ? <Badge tone="navy">{reserved ? tr("Company Reserved") : tr("Automatic")}</Badge> : (
              <Button size="sm" variant="secondary" icon={<RotateCcw className="h-3.5 w-3.5" />}
                onClick={resetCalculator} disabled={finalizing}>{tr("Reset")}</Button>
            )}
          </div>

          {scheme && (
            <div className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                {!reserved && (standalone || !scheduled) && (
                  <div className="sm:col-span-2">
                    <label htmlFor="highest-bid" className="block text-sm font-semibold text-slate-800 mb-1.5">
                      {tr("Highest bid")} (&#8377;)
                    </label>
                    <input id="highest-bid" type="text" inputMode="numeric" autoComplete="off"
                      disabled={finalizing || !memberCount} value={bidText} placeholder={tr("Enter whole-number bid")}
                      className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-lg font-semibold tabular-nums focus:outline-none focus:ring-2 focus:ring-blue-500"
                      onChange={(e) => changeBid(e.target.value)} />
                  </div>
                )}
                <div>
                  <label htmlFor="calculator-members" className="block text-sm font-semibold text-slate-800 mb-1.5">
                    {tr("Number of Members")}
                  </label>
                  <input
                    id="calculator-members"
                    type="number"
                    readOnly
                    aria-label={tr("Number of Members")}
                    value={memberCount}
                    className="w-full rounded-lg border border-slate-200 bg-slate-100 px-3 py-2 text-lg font-semibold text-slate-700 tabular-nums cursor-default focus:outline-none"
                  />
                </div>
              </div>
              {estimateOnly && !standalone && !reserved && (
                <p className="rounded-md bg-amber-50 p-2 text-xs text-amber-900">
                  {locked ? tr("Estimate only. Auction locked.")
                    : tr("Estimate only. Select Reset before finalizing.")}
                </p>
              )}
            </div>
          )}

          {previewCalc ? (
            <div aria-live="polite" className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
              <div className="bg-white p-3 rounded-lg border border-[#E2E8F0]">
                <div className="text-[#758195]">{scheduled ? tr("Standard bid") : tr("Highest bid")}</div>
                <div className="text-base font-bold text-[#182230] mt-1 tabular-nums">
                  <CurrencyText paise={previewCalc.appliedBidPaise} />
                </div>
              </div>
              <div className="bg-white p-3 rounded-lg border border-[#E2E8F0]">
                <div className="text-[#758195]">{tr("Winner Payout")}</div>
                <div className="text-base font-bold text-[#16865C] mt-1 tabular-nums">
                  <CurrencyText paise={previewCalc.payoutPaise} />
                </div>
              </div>
              <div className="bg-white p-3 rounded-lg border border-[#E2E8F0]">
                <div className="text-[#758195]">{tr("Commission (3%)")}</div>
                <div className="text-base font-bold text-[#14243A] mt-1 tabular-nums">
                  <CurrencyText paise={previewCalc.commissionPaise} />
                </div>
              </div>
              <div className="bg-white p-3 rounded-lg border border-[#E2E8F0]">
                <div className="text-[#758195]">{tr("Dividend Pool")}</div>
                <div className="text-base font-bold text-[#244A73] mt-1 tabular-nums">
                  <CurrencyText paise={previewCalc.dividendPoolPaise} />
                </div>
              </div>
              <div className="bg-white p-3 rounded-lg border border-[#E2E8F0]">
                <div className="text-[#758195]">
                  {tr("Dividend / Member (÷")}{previewCalc.memberCount})
                </div>
                <div className="text-base font-bold text-[#3676B8] mt-1 tabular-nums">
                  <CurrencyText paise={previewCalc.individualDividendPaise} />
                </div>
              </div>
              <div className="bg-[#14243A] p-3 rounded-lg text-white">
                <div className="text-white/75">{tr("Monthly Installment")}</div>
                <div className="text-base font-bold mt-1 tabular-nums">
                  <CurrencyText paise={previewCalc.installmentPaise} />
                </div>
              </div>
            </div>
          ) : (
            <div className="py-10 text-center text-xs text-[#758195]">
              {calculationError || tr("Loading calculation…")}
            </div>
          )}

          {groupForBid && auctionDetail && !scopedMonth && (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#E2E8F0] text-xs text-[#758195]">
              <span>
                {tr("Rounding ·")} <strong>{tr(roundingLabel[auctionDetail.group.rounding_policy])}</strong>
              </span>
              <Button
                size="sm"
                variant="secondary"
                icon={<Download className="w-3.5 h-3.5" />}
                onClick={() => exportAuctionReport(auctionDetail.group, auctionDetail.months)}
              >
                {tr("Export Auction Report")}
              </Button>
            </div>
          )}
        </div>
      </div>
    </div>
  );

  if (selectedGroupId && groupDetail) {
    const { group, members, months, monthDues = [] } = groupDetail;
    const todayStr = now.date;
    const firstPendingMonth = months.find((mo) => mo.status !== 'FINALIZED')?.month_number ?? null;
    const currentMonthNumber = firstPendingMonth ?? group.duration_months;
    const activeMonthObj =
      selectedMonthNumber !== null
        ? months.find((mo) => mo.month_number === selectedMonthNumber) ?? null
        : null;

    const activeMemberCount = members.filter((m) => m.status === 'ACTIVE').length;
    const totalMemberCount = members.filter((m) => m.status !== 'REMOVED').length;
    const minRequiredMembers = getBidMinimumMemberCount(group);
    const maxCapacity = group.member_count || group.duration_months;
    const capEval = evaluateGroupMembershipCapacity({
      minMembers: minRequiredMembers,
      activeMembers: activeMemberCount,
      totalMembers: totalMemberCount,
      configuredCapacity: maxCapacity,
    });

    const renderGroupSummaryCards = () => (
      <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-3 text-xs">
        <div className="bg-white border border-[#E2E8F0] rounded-lg p-3 shadow-card">
          <div className="text-[11px] text-[#758195] flex items-center gap-1">
            <Gavel className="w-3.5 h-3.5 text-[#3676B8]" />
            <span>{tr("Group Name")}</span>
          </div>
          <div className="font-bold text-[#14243A] mt-1 truncate" title={group.group_name}>
            {group.group_name}
          </div>
          <div className="text-[10px] text-[#758195] mt-0.5">{group.group_code}</div>
        </div>

        <div className="bg-white border border-[#E2E8F0] rounded-lg p-3 shadow-card">
          <div className="text-[11px] text-[#758195] flex items-center gap-1">
            <IndianRupee className="w-3.5 h-3.5 text-[#16865C]" />
            <span>{tr("Chit Value")}</span>
          </div>
          <div className="font-bold text-sm text-[#182230] mt-1 tabular-nums">
            <CurrencyText paise={group.chit_value_paise} />
          </div>
        </div>

        <div className="bg-white border border-[#E2E8F0] rounded-lg p-3 shadow-card">
          <div className="text-[11px] text-[#758195] flex items-center gap-1">
            <UsersRound className="w-3.5 h-3.5 text-[#3676B8]" />
            <span>{tr("Members")}</span>
          </div>
          <div className="font-bold text-sm text-[#182230] mt-1 tabular-nums">
            {totalMemberCount}
          </div>
          <div className="text-[11px] mt-0.5 font-medium text-[#758195]">
            {tr('Minimum Required')}: {minRequiredMembers} · {capEval.minimumMet ? tr('No maximum limit') : `${tr('Need')} ${capEval.remainingToMinimum} ${tr('more')}`}
          </div>
        </div>

        <div className="bg-white border border-[#E2E8F0] rounded-lg p-3 shadow-card">
          <div className="text-[11px] text-[#758195] flex items-center gap-1">
            <Wallet className="w-3.5 h-3.5 text-[#244A73]" />
            <span>{tr("Monthly Installment")}</span>
          </div>
          <div className="font-bold text-sm text-[#14243A] mt-1 tabular-nums">
            <CurrencyText paise={group.base_installment_paise} />
          </div>
        </div>

        <div className="bg-white border border-[#E2E8F0] rounded-lg p-3 shadow-card">
          <div className="text-[11px] text-[#758195] flex items-center gap-1">
            <CalendarDays className="w-3.5 h-3.5 text-[#758195]" />
            <span>{tr("Total Duration")}</span>
          </div>
          <div className="font-bold text-sm text-[#182230] mt-1">
            {group.duration_months} {tr("Months")}
          </div>
        </div>

        <div className="bg-white border border-[#E2E8F0] rounded-lg p-3 shadow-card">
          <div className="text-[11px] text-[#758195] flex items-center gap-1">
            <Clock className="w-3.5 h-3.5 text-[#3676B8]" />
            <span>{tr("Current Month")}</span>
          </div>
          <div className="font-bold text-sm text-[#3676B8] mt-1">
            {tr("Month")} {currentMonthNumber}
          </div>
        </div>

        <div className="bg-white border border-[#E2E8F0] rounded-lg p-3 shadow-card">
          <div className="text-[11px] text-[#758195] flex items-center gap-1">
            <CircleCheck className="w-3.5 h-3.5 text-[#16865C]" />
            <span>{tr("Group Status")}</span>
          </div>
          <div className="mt-1.5 flex flex-wrap gap-1.5 items-center">
            {statusBadge(group.status)}
            {capEval.minimumMet
              ? <Badge tone="success">{tr('Minimum Met')}</Badge>
              : <Badge tone="warning">{tr('Below Minimum')}</Badge>}
          </div>
        </div>
      </div>
    );

    const renderMonthDetailView = (m: BidMonthRow) => {
      const mStatus = getEffectiveBidMonthStatus(m, todayStr, firstPendingMonth);
      const duesForMonth = monthDues.filter((d) => d.month_number === m.month_number);
      const paidMembers = duesForMonth.filter(
        (d) => d.raw_status === 'PAID' || d.amount_paid_paise >= d.installment_paise,
      );
      const unpaidMembers = duesForMonth.filter(
        (d) => d.raw_status !== 'PAID' && d.installment_paise > d.amount_paid_paise,
      );
      const paidCount = m.paid_members_count ?? paidMembers.length;
      const unpaidCount = m.unpaid_members_count ?? unpaidMembers.length;
      const collectedPaise =
        m.collected_paise ?? duesForMonth.reduce((sum, d) => sum + d.amount_paid_paise, 0);
      const remainingPaise =
        m.remaining_paise ?? duesForMonth.reduce((sum, d) => sum + Math.max(d.balance_paise, 0), 0);

      return (
        <div className="space-y-5">
          {/* Month Top Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <Button
                size="sm"
                variant="secondary"
                icon={<ArrowLeft className="w-3.5 h-3.5" />}
                onClick={() => {
                  setSelectedMonthNumber(null);
                  setWinnerError(null);
                  setWinnerSuccess(null);
                }}
              >
                {tr("Back to Schedule")}
              </Button>
              <div className="text-sm font-bold text-[#14243A] flex items-center gap-2">
                <CalendarDays className="w-4 h-4 text-[#3676B8]" />
                <span>
                  {group.group_name} → {tr("Month")} {m.month_number}
                </span>
              </div>
              {bidMonthStatusBadge(mStatus)}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {m.status === 'FINALIZED' &&
                !m.is_reserved &&
                m.payout_paise > 0 &&
                hasPermission('payouts.manage') && (
                  <Button
                    size="sm"
                    icon={<Wallet className="w-3.5 h-3.5" />}
                    onClick={() => {
                      const paidIds = new Set((m.payouts || []).map((p) => p.bid_member_id).filter(Boolean));
                      const defaultTarget =
                        m.winner_member_id && !paidIds.has(m.winner_member_id)
                          ? String(m.winner_member_id)
                          : String(members.find((bm) => bm.status === 'ACTIVE' && !paidIds.has(bm.id))?.id || '');
                      setPayoutMemberId(defaultTarget);
                      setPayoutMonth(m);
                    }}
                  >
                    {(m.payouts?.length || 0) > 0
                      ? `${tr("Add Collector Payout")} · ${formatINR(m.payout_paise)}`
                      : `${tr("Record Payout")} · ${formatINR(m.payout_paise)}`}
                  </Button>
                )}
              {(m.payouts && m.payouts.length > 0)
                ? m.payouts.map((po) => (
                    <Badge key={po.id} tone="success">
                      {po.payout_code} · {po.customer_name}
                    </Badge>
                  ))
                : m.payout_code && <Badge tone="success">{tr("Payout:")} {m.payout_code}</Badge>}
              {m.status === 'FINALIZED' && hasPermission('payments.reverse') && !m.payout_record_id && (
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<RotateCcw className="w-3.5 h-3.5 text-[#D94B4B]" />}
                  onClick={() => {
                    setReverseMonthId(m.id);
                    setReverseReason('');
                  }}
                >
                  {tr("Reverse Finalization")}
                </Button>
              )}
            </div>
          </div>

          {/* Section A: Auction / Month Information */}
          <Card title={tr("Month & Auction Details")}>
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
              <div>
                <div className="text-[#758195]">{tr("Month Number")}</div>
                <div className="font-bold text-sm text-[#14243A] mt-0.5">
                  {tr("Month")} {m.month_number}
                </div>
              </div>
              <div>
                <div className="text-[#758195]">{tr("Due Date")}</div>
                <div className="font-bold text-sm text-[#182230] mt-0.5">{formatDateDDMMYYYY(m.due_date)}</div>
                {m.auction_date && !m.is_reserved && group.bid_method === 'LIVE_AUCTION' && (
                  <div className="text-[11px] text-[#758195]">
                    {tr("Auction:")} {formatDateDDMMYYYY(m.auction_date)} {m.auction_time}
                  </div>
                )}
              </div>
              <div>
                <div className="text-[#758195]">{tr("Status")}</div>
                <div className="mt-1">{bidMonthStatusBadge(mStatus)}</div>
              </div>
              <div>
                <div className="text-[#758195]">{tr("Company Reservation")}</div>
                <div className="mt-1">
                  {m.is_reserved ? (
                    <Badge tone="navy">{tr("Company Reserved")}</Badge>
                  ) : (
                    <Badge tone="neutral">{tr("Regular Auction Month")}</Badge>
                  )}
                </div>
              </div>
            </div>
          </Card>

          {/* Select Winner & Winner Information (Regular Non-Reserved Months) */}
          {!m.is_reserved && (
            <Card
              title={tr("Select Winner")}
              subtitle={tr("Select an eligible customer enrolled in this Bid Chit group for this month")}
            >
              <div className="space-y-4">
                {winnerError && <ErrorBanner message={winnerError} />}
                {winnerSuccess && (
                  <div className="p-3 rounded-lg bg-[#16865C]/10 border border-[#16865C]/30 text-xs text-[#106344] font-medium flex items-center gap-2">
                    <CircleCheck className="w-4 h-4 shrink-0" />
                    <span>{winnerSuccess}</span>
                  </div>
                )}

                {hasPermission('bid_chit.auction') && !m.payout_record_id && (
                  <div className="flex flex-col sm:flex-row sm:items-end gap-3">
                    <div className="flex-1">
                      <SelectField
                        label={tr("Winning Customer")}
                        value={monthWinnerDraft}
                        onChange={(e) => {
                          setMonthWinnerDraft(e.target.value);
                          setAuctionWinnerMemberId(e.target.value);
                          setWinnerError(null);
                        }}
                      >
                        <option value="">{tr("Select an eligible member...")}</option>
                        {members
                          .filter(
                            (bm) =>
                              bm.status === 'ACTIVE' &&
                              (group.allow_duplicate_winners || !bm.has_won || bm.id === m.winner_member_id),
                          )
                          .map((bm) => (
                            <option key={bm.id} value={bm.id}>
                              Slot #{bm.slot_number} — {bm.customer_name} ({bm.customer_code} · {bm.customer_mobile})
                            </option>
                          ))}
                      </SelectField>
                    </div>
                    <Button
                      size="sm"
                      icon={<Trophy className="w-3.5 h-3.5" />}
                      loading={winnerSaving}
                      disabled={!monthWinnerDraft || Number(monthWinnerDraft) === m.winner_member_id}
                      onClick={() => void handleSaveMonthWinner(m.id)}
                    >
                      {m.winner_member_id ? tr("Change Winner") : tr("Save Winner")}
                    </Button>
                  </div>
                )}

                {m.payout_record_id && (
                  <div className="text-xs text-[#758195] flex items-center gap-1.5">
                    <Lock className="w-3.5 h-3.5 text-[#16865C]" />
                    <span>{tr("Winner is locked because payout has already been disbursed.")}</span>
                  </div>
                )}

                {m.winner_customer_name ? (
                  <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3 p-3.5 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] text-xs">
                    <div>
                      <div className="text-[#758195]">{tr("Winner Name")}</div>
                      <div className="font-bold text-[#14243A] mt-0.5">{m.winner_customer_name}</div>
                    </div>
                    <div>
                      <div className="text-[#758195]">{tr("Customer ID")}</div>
                      <div className="font-semibold text-[#182230] mt-0.5">{m.winner_customer_code || '—'}</div>
                    </div>
                    <div>
                      <div className="text-[#758195]">{tr("Phone Number")}</div>
                      <div className="mt-0.5">
                        {m.winner_customer_mobile ? (
                          isDemoContactMobile(m.winner_customer_mobile) ? (
                            <span
                              title={tr('Outbound calling unavailable for this contact number')}
                              className="inline-flex items-center gap-1 font-semibold text-[#475569]"
                            >
                              <Phone className="w-3 h-3 text-slate-500" />
                              <span>{m.winner_customer_mobile}</span>
                            </span>
                          ) : (
                            <a
                              href={`tel:${m.winner_customer_mobile}`}
                              className="inline-flex items-center gap-1 font-semibold text-[#3676B8] hover:underline"
                            >
                              <Phone className="w-3 h-3" />
                              <span>{m.winner_customer_mobile}</span>
                            </a>
                          )
                        ) : (
                          '—'
                        )}
                      </div>
                    </div>
                    <div>
                      <div className="text-[#758195]">{tr("Winning Month")}</div>
                      <div className="font-semibold text-[#182230] mt-0.5">
                        {tr("Month")} {m.month_number}
                      </div>
                    </div>
                    <div>
                      <div className="text-[#758195]">{tr("Bid Amount")}</div>
                      <div className="font-semibold text-[#182230] mt-0.5 tabular-nums">
                        {m.status === 'FINALIZED' ? <CurrencyText paise={m.applied_bid_paise} /> : '—'}
                      </div>
                    </div>
                    <div>
                      <div className="text-[#758195]">{tr("Payout Amount")}</div>
                      <div className="font-bold text-[#16865C] mt-0.5 tabular-nums">
                        {m.status === 'FINALIZED' ? <CurrencyText paise={m.payout_paise} /> : '—'}
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="text-xs text-[#758195]">
                    {tr("No winner has been selected for Month")} {m.month_number} {tr("yet.")}
                  </div>
                )}
              </div>
            </Card>
          )}

          {/* Section B: Financial Information */}
          {m.is_reserved ? (
            <Card title={tr("Company Reserved Month Rules")}>
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                <div className="flex items-start gap-2.5 text-xs text-[#14243A]">
                  <Shield className="w-5 h-5 text-[#14243A] shrink-0 mt-0.5" />
                  <div>
                    <div className="font-bold text-sm">{tr("Company Reserved Month")}</div>
                    <p className="text-[#475569] mt-0.5">
                      {tr("Under Bid Chit group rules, Month")} {m.month_number}{' '}
                      {tr("is reserved for the company. No auction bidding, payout, commission, or dividend applies.")}
                    </p>
                  </div>
                </div>
                <div className="bg-[#14243A] text-white rounded-lg px-4 py-3 shrink-0">
                  <div className="text-[11px] text-white/75">{tr("Monthly Installment")}</div>
                  <div className="text-base font-bold mt-0.5 tabular-nums">
                    <CurrencyText paise={m.installment_paise} />
                  </div>
                </div>
              </div>
            </Card>
          ) : (
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
              <Card>
                <div className="text-xs text-[#758195] flex items-center gap-1.5">
                  <Wallet className="w-3.5 h-3.5 text-[#16865C]" />
                  <span>{tr("Payout Amount")}</span>
                </div>
                <div className="text-lg font-bold text-[#16865C] mt-1 tabular-nums">
                  {m.status === 'FINALIZED' ? <CurrencyText paise={m.payout_paise} /> : '—'}
                </div>
              </Card>
              <Card>
                <div className="text-xs text-[#758195] flex items-center gap-1.5">
                  <IndianRupee className="w-3.5 h-3.5 text-[#14243A]" />
                  <span>{tr("Company Commission")}</span>
                </div>
                <div className="text-lg font-bold text-[#14243A] mt-1 tabular-nums">
                  {m.status === 'FINALIZED' ? <CurrencyText paise={m.commission_paise} /> : '—'}
                </div>
              </Card>
              <Card>
                <div className="text-xs text-[#758195] flex items-center gap-1.5">
                  <UsersRound className="w-3.5 h-3.5 text-[#3676B8]" />
                  <span>{tr("Dividend Per Member")}</span>
                </div>
                <div className="text-lg font-bold text-[#3676B8] mt-1 tabular-nums">
                  {m.status === 'FINALIZED' ? <CurrencyText paise={m.individual_dividend_paise} /> : '—'}
                </div>
              </Card>
              <Card>
                <div className="text-xs text-[#758195] flex items-center gap-1.5">
                  <CalendarDays className="w-3.5 h-3.5 text-[#244A73]" />
                  <span>{tr("Monthly Installment")}</span>
                </div>
                <div className="text-lg font-bold text-[#182230] mt-1 tabular-nums">
                  <CurrencyText paise={m.installment_paise} />
                </div>
              </Card>
            </div>
          )}

          {/* Section C: Auction Operations (when Month is pending auction / processing) */}
          {m.status !== 'FINALIZED' && (
            <Card
              title={
                m.is_reserved
                  ? tr("Process Company Reserved Month")
                  : tr("Auction & Month Operations")
              }
              subtitle={tr("Enter winning bid or process dues using existing Bid Chit formulas")}
            >
              {renderAuctionWorkbench(true)}
            </Card>
          )}

          {/* Section D: Payment Information */}
          <Card
            title={tr("Member Payments for This Month")}
            subtitle={tr("Click Manage Payments on any member to record payments, send WhatsApp reminders, or download receipts")}
            noPadding
          >
            <div className="p-4 border-b border-[#E2E8F0] grid grid-cols-2 sm:grid-cols-4 gap-3 bg-[#F8FAFC]">
              <div className="bg-white border border-[#E2E8F0] rounded-lg p-3">
                <div className="text-[11px] text-[#758195] flex items-center gap-1">
                  <CircleCheck className="w-3.5 h-3.5 text-[#16865C]" />
                  <span>{tr("Members Paid")}</span>
                </div>
                <div className="text-base font-bold text-[#16865C] mt-1">{paidCount}</div>
              </div>
              <div className="bg-white border border-[#E2E8F0] rounded-lg p-3">
                <div className="text-[11px] text-[#758195] flex items-center gap-1">
                  <Clock className="w-3.5 h-3.5 text-[#D94B4B]" />
                  <span>{tr("Members Not Paid")}</span>
                </div>
                <div className="text-base font-bold text-[#D94B4B] mt-1">{unpaidCount}</div>
              </div>
              <div className="bg-white border border-[#E2E8F0] rounded-lg p-3">
                <div className="text-[11px] text-[#758195]">{tr("Amount Collected")}</div>
                <div className="text-base font-bold text-[#16865C] mt-1 tabular-nums">
                  <CurrencyText paise={collectedPaise} />
                </div>
              </div>
              <div className="bg-white border border-[#E2E8F0] rounded-lg p-3">
                <div className="text-[11px] text-[#758195]">{tr("Remaining Amount")}</div>
                <div className="text-base font-bold text-[#182230] mt-1 tabular-nums">
                  <CurrencyText paise={remainingPaise} />
                </div>
              </div>
            </div>

            {monthReceiptError && (
              <div className="p-4 border-b border-[#E2E8F0]">
                <ErrorBanner message={monthReceiptError} onRetry={() => setMonthReceiptError(null)} />
              </div>
            )}
            {duesForMonth.length === 0 ? (
              <div className="p-6 text-center text-xs text-[#758195]">
                {m.status !== 'FINALIZED'
                  ? tr("Member installment dues will appear here after this month is finalized/processed.")
                  : tr("No member dues recorded for this month.")}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[#758195] text-[11px] uppercase">
                    <tr>
                      <th className="px-4 py-2.5">{tr("Member")}</th>
                      <th className="px-4 py-2.5">{tr("Mobile")}</th>
                      <th className="px-4 py-2.5 text-right">{tr("Due Amount")}</th>
                      <th className="px-4 py-2.5 text-right">{tr("Paid")}</th>
                      <th className="px-4 py-2.5 text-right">{tr("Remaining")}</th>
                      <th className="px-4 py-2.5">{tr("Status")}</th>
                      <th className="px-4 py-2.5 text-right">{tr("Action")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E2E8F0] tabular-nums">
                    {duesForMonth.map((d) => {
                      return (
                        <tr key={d.due_id} className="hover:bg-[#F8FAFC]">
                          <td className="px-4 py-2.5">
                            <div className="font-semibold text-[#182230]">
                              #{d.slot_number} · {d.customer_name}
                            </div>
                            <div className="text-[11px] text-[#758195]">{d.membership_code}</div>
                          </td>
                          <td className="px-4 py-2.5 text-[#475569]">{d.customer_mobile || '—'}</td>
                          <td className="px-4 py-2.5 text-right font-medium">
                            <CurrencyText paise={d.installment_paise} />
                          </td>
                          <td className="px-4 py-2.5 text-right font-semibold text-[#16865C]">
                            <CurrencyText paise={d.amount_paid_paise} />
                          </td>
                          <td className="px-4 py-2.5 text-right font-semibold">
                            <CurrencyText paise={Math.max(d.balance_paise, 0)} />
                          </td>
                          <td className="px-4 py-2.5">
                            <PaymentLabel status={installmentStatus(d.balance_paise, d.amount_paid_paise)} balance={d.balance_paise}/>
                          </td>
                          <td className="px-4 py-2.5 text-right">
                            <div className="inline-flex items-center justify-end gap-1.5 flex-wrap">
                              {d.receipt_id && d.amount_paid_paise > 0 && hasPermission('receipts.view') && (
                                <ReceiptWhatsAppActions
                                  compact
                                  receiptId={d.receipt_id}
                                  memberNumber={d.membership_code}
                                  groupCode={group.group_code}
                                  customerName={d.customer_name}
                                  customerMobile={d.customer_mobile}
                                  amountPaise={d.amount_paid_paise}
                                  paymentDate={d.paid_date || d.due_date}
                                  receiptNumber={d.receipt_number}
                                  groupName={group.group_name}
                                  monthNumber={d.month_number}
                                  transactionRef={d.transaction_ref}
                                  onError={(msg) => setMonthReceiptError(msg)}
                                  onSuccess={() => setMonthReceiptError(null)}
                                />
                              )}
                              <Button
                                size="sm"
                                variant="secondary"
                                icon={<Eye className="w-3.5 h-3.5" />}
                                onClick={() => openMemberDetails(d.bid_member_id)}
                              >
                                {tr("Manage Payments")}
                              </Button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </div>
      );
    };

    return (
      <div className="space-y-5">
        {activeMonthObj ? (
          renderMonthDetailView(activeMonthObj)
        ) : (
          <>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-3">
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<ArrowLeft className="w-3.5 h-3.5" />}
                  onClick={() => {
                    setSelectedGroupId(null);
                    setSelectedMonthNumber(null);
                    setGroupDetail(null);
                    setBidMemberSearch('');
                    setBidMemberStatusFilter('ALL');
                    if (resolvedSchemeId !== group.scheme_id) {
                      selectScheme(group.scheme_id);
                    }
                  }}
                >
                  {tr("Back to Bid Chit Groups")}
                </Button>
                <div className="text-sm font-bold text-[#14243A] flex items-center gap-2">
                  <Layers className="w-4 h-4 text-[#3676B8]" />
                  <span>{tr("Bid Chit")} → {formatINR(group.chit_value_paise)} → {group.group_name}</span>
                </div>
              </div>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<Download className="w-3.5 h-3.5" />}
                  onClick={() => exportAuctionReport(group, months)}
                >
                  {tr("Auction Report PDF")}
                </Button>
                {hasPermission('bid_chit.manage') && (
                  <Button
                    size="sm"
                    variant="danger"
                    icon={<Trash2 className="w-3.5 h-3.5" />}
                    onClick={() => {
                      setBidDeleteError(null);
                      setBidDeleteTarget({
                        kind: 'group',
                        id: group.id,
                        label: `${group.group_name} (${group.group_code})`,
                      });
                    }}
                  >
                    {tr('Delete Group')}
                  </Button>
                )}
              </div>
            </div>

            {bidDeleteSuccess && (
        <div className="p-3.5 rounded-lg bg-[#16865C]/10 border border-[#16865C]/30 text-xs text-[#106344] flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 font-semibold">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{bidDeleteSuccess}</span>
          </div>
          <button
            type="button"
            onClick={() => setBidDeleteSuccess(null)}
            className="text-[#106344] hover:underline font-semibold cursor-pointer"
          >
            {tr('Dismiss')}
          </button>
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
                      {tr('Slot')} #{enrollSuccess.slotNumber}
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

            {!capEval.minimumMet && (
              <div className="p-3.5 rounded-lg bg-amber-50 border border-amber-300 text-xs text-amber-900">
                <strong>{tr('Minimum membership requirement not met')}:</strong>{' '}
                {tr('Current')}: <strong>{activeMemberCount}</strong> · {tr('Required minimum')}:{' '}
                <strong>{minRequiredMembers}</strong>.{' '}
                {tr('Add')} {capEval.remainingToMinimum} {tr('more active membership(s) before group activation or completion.')}
              </div>
            )}

            {/* Simple 7-Metric Group Summary */}
            {renderGroupSummaryCards()}

            {/* Monthly Bid Chit Schedule */}
            <Card
              title={tr("Monthly Schedule")}
              subtitle={tr("Click Open Month on any row to select winner, run auction, or manage member payments")}
              noPadding
            >
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[#758195] text-[11px] uppercase">
                    <tr>
                      <th className="px-3.5 py-2.5">{tr("Month")}</th>
                      <th className="px-3.5 py-2.5">{tr("Due Date")}</th>
                      <th className="px-3.5 py-2.5">{tr("Winner")}</th>
                      <th className="px-3.5 py-2.5 text-right">{tr("Bid")}</th>
                      <th className="px-3.5 py-2.5 text-right">{tr("Payout")}</th>
                      <th className="px-3.5 py-2.5 text-right">
                        {tr("Commission (")}{(schemes.find((item) => item.id === group.scheme_id)?.commission_bps ?? 300) / 100}%)
                      </th>
                      <th className="px-3.5 py-2.5 text-right">{tr("Dividend / Member")}</th>
                      <th className="px-3.5 py-2.5 text-right">{tr("Installment")}</th>
                      <th className="px-3.5 py-2.5">{tr("Status")}</th>
                      <th className="px-3.5 py-2.5 text-right">{tr("Action")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E2E8F0] tabular-nums">
                    {months.map((m) => {
                      const paid = m.paid_members_count ?? 0;
                      const unpaid = m.status === 'FINALIZED'
                        ? m.unpaid_members_count ?? 0
                        : members.filter(member => member.status === 'ACTIVE').length;
                      const openMonthHandler = () => {
                        resetCalculator();
                        setWinnerError(null);
                        setWinnerSuccess(null);
                        setMonthWinnerDraft(m.winner_member_id ? String(m.winner_member_id) : '');
                        setAuctionWinnerMemberId(m.winner_member_id ? String(m.winner_member_id) : '');
                        setAuctionGroupId(String(group.id));
                        setAuctionMonth(m.month_number);
                        setSelectedMonthNumber(m.month_number);
                      };
                      return (
                        <tr
                          key={m.id}
                          onClick={openMonthHandler}
                          className={`${
                            m.is_reserved ? 'bg-[#F8FAFC]' : 'bg-white'
                          } hover:bg-[#3676B8]/5 cursor-pointer transition-colors`}
                        >
                          <td className="px-3.5 py-3 font-semibold text-[#14243A]">
                            <div>{tr("Month")} {m.month_number}</div>
                            {Boolean(m.is_reserved) && (
                              <Badge tone="navy" className="mt-0.5">{tr("Company Reserved")}</Badge>
                            )}
                          </td>
                          <td className="px-3.5 py-3 text-[#182230]">{formatDateDDMMYYYY(m.due_date)}</td>
                          <td className="px-3.5 py-3 text-[#182230]">
                            {m.is_reserved ? (
                              <span className="text-[#758195] font-medium">{tr("Company Reserved")}</span>
                            ) : m.winner_customer_name ? (
                              <span className="font-semibold text-[#14243A]">{m.winner_customer_name}</span>
                            ) : (
                              <span className="text-[#758195]">—</span>
                            )}
                          </td>
                          <td className="px-3.5 py-3 text-right">
                            {m.status === 'FINALIZED' && !m.is_reserved ? (
                              <CurrencyText paise={m.applied_bid_paise} />
                            ) : (
                              '—'
                            )}
                          </td>
                          <td className="px-3.5 py-3 text-right font-semibold text-[#16865C]">
                            {m.status === 'FINALIZED' && !m.is_reserved && m.payout_paise > 0 ? (
                              <CurrencyText paise={m.payout_paise} />
                            ) : (
                              '—'
                            )}
                          </td>
                          <td className="px-3.5 py-3 text-right">
                            {m.status === 'FINALIZED' && !m.is_reserved ? (
                              <CurrencyText paise={m.commission_paise} />
                            ) : (
                              '—'
                            )}
                          </td>
                          <td className="px-3.5 py-3 text-right">
                            {m.status === 'FINALIZED' && !m.is_reserved ? (
                              <CurrencyText paise={m.individual_dividend_paise} />
                            ) : (
                              '—'
                            )}
                          </td>
                          <td className="px-3.5 py-3 text-right font-bold text-[#14243A]">
                            <CurrencyText paise={m.installment_paise} />
                          </td>
                          <td className="px-3.5 py-3">
                            <div className="flex flex-wrap gap-1.5 text-sm font-bold whitespace-nowrap">
                              <span className="rounded-md bg-emerald-100 text-emerald-900 px-2.5 py-1">{tr('Paid')} {paid}</span>
                              <span className="rounded-md bg-red-100 text-red-900 px-2.5 py-1">{tr('Unpaid')} {unpaid}</span>
                            </div>
                          </td>
                          <td className="px-3.5 py-3 text-right">
                            <Button
                              size="sm"
                              variant="secondary"
                              icon={<Eye className="w-3.5 h-3.5" />}
                              onClick={(e) => {
                                e.stopPropagation();
                                openMonthHandler();
                              }}
                            >
                              {tr("Open Month")}
                            </Button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </Card>

        <Card
          title={tr('Members')}
          action={
            group.status === 'ACTIVE' && hasPermission('bid_chit.manage') && (
              <Button size="sm" icon={<UserPlus size={16}/>} onClick={() => openEnrollModal(group.id)}>
                {tr('Add Member')}
              </Button>
            )
          }
          subtitle={tr("Click any customer row or View Details to manage installments, WhatsApp messages, and receipts")}
          noPadding
        >
          <div className="px-4 py-3 border-b border-[#E2E8F0] bg-[#F8FAFC] flex flex-wrap items-center gap-3">
            <div className="relative w-full sm:flex-1 sm:min-w-[200px]">
              <Search className="w-3.5 h-3.5 text-[#758195] absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={bidMemberSearch}
                onChange={(e) => setBidMemberSearch(e.target.value)}
                placeholder={tr("Search by customer name or mobile number...")}
                className="w-full min-h-10 sm:min-h-8 h-10 sm:h-8 pl-8 pr-2.5 rounded-md border border-[#E2E8F0] bg-white text-xs focus:outline-none focus:ring-2 focus:ring-[#3676B8]"
              />
            </div>

            <PaymentStatusFilter value={bidMemberStatusFilter} onChange={setBidMemberStatusFilter} />

            {(bidMemberSearch || bidMemberStatusFilter !== 'ALL') && (
              <Button
                size="sm"
                variant="secondary"
                icon={<RotateCcw className="w-3.5 h-3.5" />}
                onClick={() => {
                  setBidMemberSearch('');
                  setBidMemberStatusFilter('ALL');
                }}
              >
                {tr("Reset Filters")}
              </Button>
            )}
          </div>

          <div className="p-4">
            <DataTable
              rows={filteredGroupMembers}
              keyExtractor={(r) => r.id}
              onRowClick={(r) => openMemberDetails(r.id)}
              columns={[
                { key: 'slot', header: tr('Slot #'), render: (r) => `#${r.slot_number}` },
                { key: 'code', header: tr("Member #"), render: (r) => <span className="font-semibold text-[#14243A]">{r.membership_code}</span> },
                {
                  key: 'name',
                  header: tr("Customer Name"),
                  render: (r) => (
                    <div>
                      <div className="font-semibold text-[#182230]">
                        {r.is_shared
                          ? `${r.slot_holder_name || r.customer_name} & ${r.secondary_slot_holder_name || r.secondary_customer_name || ''}`
                          : r.customer_name}
                      </div>
                      <div className="text-[11px] text-[#758195]">
                        {r.customer_code}
                        {r.is_shared && r.secondary_customer_code ? ` & ${r.secondary_customer_code}` : ''}
                      </div>
                      {Boolean(r.is_shared) && (
                        <div className="mt-0.5">
                          <Badge tone="info">
                            {tr('Shared Membership')} ({r.primary_share_pct ?? 50}%/{r.secondary_share_pct ?? 50}%)
                          </Badge>
                        </div>
                      )}
                    </div>
                  ),
                },
                {
                  key: 'mobile',
                  header: tr("Mobile Number"),
                  render: (r) => (
                    <span className="inline-flex items-center gap-1.5 text-xs text-[#182230] tabular-nums">
                      <Phone className="w-3.5 h-3.5 text-[#3676B8]" />
                      {r.customer_mobile || tr("Not Provided")}
                    </span>
                  ),
                },
                {
                  key: 'won',
                  header: tr("Auction Status"),
                  render: (r) =>
                    r.has_won ? <Badge tone="success">{tr("Won Month")} {r.won_month}</Badge> : <Badge>{tr("Eligible")}</Badge>,
                },
                {
                  key: 'paid',
                  header: tr("Amount Paid"),
                  align: 'right',
                  render: (r) => <CurrencyText paise={r.total_paid_paise} className="text-[#16865C] font-semibold" />,
                },
                {
                  key: 'out',
                  header: tr("Remaining"),
                  align: 'right',
                  render: (r) => <CurrencyText paise={r.outstanding_paise} className="font-semibold" />,
                },
                {
                  key: 'pstatus',
                  header: tr("Payment Status"),
                  render: (r) => <PaymentLabel status={bidMemberPaymentStatus(r)} balance={r.outstanding_paise}/>,
                },
                {
                  key: 'actions',
                  header: tr("Action"),
                  align: 'right',
                  render: (r) => (
                    <Button
                      size="sm"
                      variant="secondary"
                      icon={<Eye className="w-3.5 h-3.5" />}
                      onClick={(e) => {
                        e.stopPropagation();
                        openMemberDetails(r.id);
                      }}
                    >
                      {tr("View Details")}
                    </Button>
                  ),
                },
              ]}
              emptyTitle={members.length === 0 ? tr("No members enrolled yet") : tr("No members match your filters")}
            />
          </div>
        </Card>

          </>
        )}

        {/* Add Customer Modal */}
        {renderEnrollModal()}

        {/* Payout Modal */}
        <Modal
          open={Boolean(payoutMonth)}
          onClose={() => setPayoutMonth(null)}
          title={`${tr('Payout')} — ${tr('Month')} ${payoutMonth?.month_number}`}
          size="sm"
        >
          <form onSubmit={handleBidPayout} className="space-y-3.5">
            <SelectField
              label={tr('Member Collecting Payout')}
              required
              value={payoutMemberId}
              onChange={(e) => setPayoutMemberId(e.target.value)}
            >
              <option value="">{tr('Select member...')}</option>
              {members
                .filter((bm) => {
                  if (bm.status !== 'ACTIVE') return false;
                  const paidIds = new Set((payoutMonth?.payouts || []).map((p) => p.bid_member_id).filter(Boolean));
                  return !paidIds.has(bm.id);
                })
                .map((bm) => (
                  <option key={bm.id} value={bm.id}>
                    Slot #{bm.slot_number} — {bm.customer_name} ({bm.customer_code})
                  </option>
                ))}
            </SelectField>
            {(() => {
              const selectedCollector =
                members.find((bm) => bm.id === Number(payoutMemberId)) || null;
              const isSharedCollector = Boolean(selectedCollector?.is_shared);
              const split =
                payoutMonth && isSharedCollector && selectedCollector
                  ? splitAmountBySharePct(
                      payoutMonth.payout_paise,
                      selectedCollector.primary_share_pct ?? 50,
                    )
                  : null;
              return (
                <div className="p-3 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] text-xs space-y-1">
                  <div className="flex justify-between">
                    <span className="text-[#758195]">{tr("Collector:")}</span>
                    <span className="font-semibold">
                      {selectedCollector
                        ? isSharedCollector
                          ? `${selectedCollector.slot_holder_name || selectedCollector.customer_name} & ${selectedCollector.secondary_slot_holder_name || selectedCollector.secondary_customer_name || ''}`
                          : selectedCollector.customer_name
                        : payoutMonth?.winner_customer_name || '—'}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-[#758195]">{tr("Payout Amount:")}</span>
                    <span className="font-bold text-[#16865C]">
                      {payoutMonth && <CurrencyText paise={payoutMonth.payout_paise} />}
                    </span>
                  </div>
                  {split && selectedCollector && (
                    <div className="pt-1.5 mt-1.5 border-t border-slate-200 space-y-1 text-[11px]">
                      <div className="flex justify-between">
                        <span>{selectedCollector.slot_holder_name || selectedCollector.customer_name} ({split.firstPct}%)</span>
                        <strong>{formatINR(split.firstPaise)}</strong>
                      </div>
                      <div className="flex justify-between">
                        <span>{selectedCollector.secondary_slot_holder_name || selectedCollector.secondary_customer_name || tr('Second Member')} ({split.secondPct}%)</span>
                        <strong>{formatINR(split.secondPaise)}</strong>
                      </div>
                    </div>
                  )}
                </div>
              );
            })()}
            <InputField label={tr("Payout Date")} type="date" required value={payoutDate} onChange={(e) => setPayoutDate(e.target.value)} />
            <SelectField label={tr("Method")} value={payoutMethod} onChange={(e) => setPayoutMethod(e.target.value as typeof payoutMethod)}>
              <option value="BANK_TRANSFER">{tr("Bank Transfer")}</option>
              <option value="UPI">UPI</option>
              <option value="CHEQUE">{tr("Cheque")}</option>
              <option value="CASH">{tr("Cash")}</option>
            </SelectField>
            <InputField label={tr("Transaction Ref")} value={payoutRef} onChange={(e) => setPayoutRef(e.target.value)} />
            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => setPayoutMonth(null)}>{tr("Cancel")}</Button>
              <Button type="submit" icon={<Wallet size={16} />} loading={payoutSaving}>{tr("Confirm Payout")}</Button>
            </div>
          </form>
        </Modal>

        {/* Controlled Reversal Modal */}
        <Modal
          open={Boolean(reverseMonthId)}
          onClose={() => setReverseMonthId(null)}
          title={tr("Controlled Auction Reversal")}
          subtitle={tr("Reversals are permanently recorded.")}
          size="sm"
        >
          <form onSubmit={handleReverseMonth} className="space-y-3.5">
            <InputField
              label={tr("Mandatory Reversal Reason")}
              required
              minLength={5}
              value={reverseReason}
              onChange={(e) => setReverseReason(e.target.value)}
              placeholder={tr("Reason for reversing the auction")}
            />
            <div className="flex flex-wrap justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => setReverseMonthId(null)}>{tr("Cancel")}</Button>
              <Button type="submit" variant="danger" loading={reversing}>{tr("Reverse Finalization")}</Button>
            </div>
          </form>
        </Modal>
        {renderDeleteConfirmModal()}
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3 text-xs text-[#758195]">
          {tab === 'groups' && activeSchemeParam !== null ? (
            <>
              <Button size="sm" variant="secondary" icon={<ArrowLeft size={16}/>}
                onClick={goToSchemeOverview}>
                {tr('Back to Bid Chit')}
              </Button>
              {activeSchemeObj && (
                <nav aria-label={tr("Breadcrumb")} className="flex items-center gap-1.5 text-xs sm:text-sm text-[#64748B]">
                  <button
                    type="button"
                    onClick={goToSchemeOverview}
                    className="hover:text-[#1D5A9A] hover:underline cursor-pointer"
                  >
                    {tr('Bid Chit')}
                  </button>
                  <ChevronRight className="w-3.5 h-3.5 shrink-0" />
                  <span className="font-semibold text-[#14243A]">{formatINR(activeSchemeObj.chit_value_paise)}</span>
                </nav>
              )}
            </>
          ) : tab === 'groups' ? tr('Select a chit amount to view its groups.') : tr('Auctions')}
        </div>
        <div className="flex items-center gap-2">
          <Button size="sm" variant="secondary" onClick={() => setTab(tab === 'groups' ? 'auctions' : 'groups')}>
            {tab === 'groups' ? tr('Auctions') : tr('Back to Bid Chit Groups')}
          </Button>
          {hasPermission('bid_chit.manage') && (
            <Button
              variant="secondary"
              size="sm"
              icon={<Plus className="w-4 h-4" />}
              onClick={() => {
                const defaultScheme = activeSchemeObj ?? schemes[0];
                setCreateError(null);
                setCreateForm({
                  schemeId: String(defaultScheme?.id ?? ''),
                  memberCount: defaultScheme ? getBidMinimumMemberCount(defaultScheme) : 10,
                  roundingPolicy: 'FLOOR',
                  winnerReceivesDividend: true,
                  allowDuplicateWinners: false,
                  maxBidBps: 4500,
                  startDate: businessNow().date,
                });
                setCreateOpen(true);
              }}
            >
              {tr("New Bid Group")}
            </Button>
          )}
        </div>
      </div>

      {bidDeleteSuccess && (
        <div className="p-3.5 rounded-lg bg-[#16865C]/10 border border-[#16865C]/30 text-xs text-[#106344] flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 font-semibold">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{bidDeleteSuccess}</span>
          </div>
          <button
            type="button"
            onClick={() => setBidDeleteSuccess(null)}
            className="text-[#106344] hover:underline font-semibold cursor-pointer"
          >
            {tr('Dismiss')}
          </button>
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
                {tr('Slot')} #{enrollSuccess.slotNumber}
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
      {tab === 'groups' ? (
        activeSchemeParam !== null && !activeSchemeObj ? (
          <Card title={tr("Scheme not found")}>
            <div className="space-y-3 text-sm text-slate-600">
              <p>
                {tr("The requested Bid Chit scheme could not be found:")}{' '}
                <strong className="text-[#14243A]">{activeSchemeParam}</strong>
              </p>
              <Button size="sm" variant="primary" onClick={goToSchemeOverview}>
                {tr("Back to Bid Chit")}
              </Button>
            </div>
          </Card>
        ) : (
          <div className="space-y-5">
            {activeSchemeObj && (
              <Card>
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 mb-3 border-b border-slate-100">
                  <div>
                    <h2 className="text-lg sm:text-xl font-bold text-[#14243A]">
                      {tr("Bid Chit")} / {formatINR(activeSchemeObj.chit_value_paise)}
                    </h2>
                    <p className="text-xs text-[#64748B] mt-0.5">
                      {activeSchemeObj.bid_method === 'STANDARDIZED' ? tr('Standardized') : tr('Live Auction')} ·{' '}
                      {activeSchemeObj.duration_months} {tr('Months')}
                    </p>
                  </div>
                  <Badge tone={activeSchemeObj.bid_method === 'STANDARDIZED' ? 'info' : 'navy'}>
                    {activeSchemeGroups.length} {activeSchemeGroups.length === 1 ? tr('Group') : tr('Groups')}
                  </Badge>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
                  <div>
                    <div className="text-[#758195]">{tr('Chit Value')}</div>
                    <div className="font-bold text-sm text-[#14243A] mt-0.5">
                      <CurrencyText paise={activeSchemeObj.chit_value_paise} />
                    </div>
                  </div>
                  <div>
                    <div className="text-[#758195]">{tr('Base Installment')}</div>
                    <div className="font-bold text-sm text-[#14243A] mt-0.5">
                      <CurrencyText paise={activeSchemeObj.base_installment_paise} />
                    </div>
                  </div>
                  <div>
                    <div className="text-[#758195]">{tr('Reserved Months')}</div>
                    <div className="font-semibold text-sm text-[#14243A] mt-0.5">
                      2 &amp; {activeSchemeObj.duration_months}
                    </div>
                  </div>
                  <div>
                    <div className="text-[#758195]">{tr('Active Groups')}</div>
                    <div className="font-bold text-sm text-[#14243A] mt-0.5">
                      {activeSchemeGroups.filter((g) => g.status === 'ACTIVE').length} / {activeSchemeGroups.length}
                    </div>
                  </div>
                </div>
              </Card>
            )}

            <BidSchemeGroups
              schemes={schemes}
              groups={groups}
              selectedId={activeSchemeObj?.id ?? null}
              canManage={hasPermission('bid_chit.manage')}
              select={(id) => {
                if (id === null) {
                  goToSchemeOverview();
                } else {
                  selectScheme(id);
                }
              }}
              openGroup={id => {
                setSelectedGroupId(id);
                setSelectedMonthNumber(null);
                setBidMemberSearch('');
                setBidMemberStatusFilter('ALL');
              }}
              onAddMember={(groupId) => openEnrollModal(groupId)}
            />
          </div>
        )
      ) : (
        <div className="space-y-5">
          {!standalone && (
            <AuctionCalendar key={calendarRevision} today={now.date} disabled={finalizing}
              onOpen={(id, month) => {
                resetCalculator();
                setAuctionWinnerMemberId('');
                setAuctionGroupId(String(id));
                setAuctionMonth(month);
              }} />
          )}
          {renderAuctionWorkbench(false)}
        </div>
      )}

      {/* Create Bid Group Modal */}
      <Modal open={createOpen} onClose={() => setCreateOpen(false)} title={tr("Create Bid Chit Group")} size="md">
        <form onSubmit={handleCreateGroup} className="space-y-4">
          {createError && <ErrorBanner message={createError} />}
          <InputField
            label={tr("Group Name")}
            readOnly
            value={nextGroupName}
          />
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            <SelectField
              label={tr("Bid Scheme")}
              value={createForm.schemeId}
              onChange={(e) => {
                const nextScheme = schemes.find((s) => String(s.id) === e.target.value);
                setCreateForm({
                  ...createForm,
                  schemeId: e.target.value,
                  memberCount: nextScheme ? getBidMinimumMemberCount(nextScheme) : createForm.memberCount,
                });
              }}
            >
              {schemes.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.duration_months}{tr("m)")}
                </option>
              ))}
            </SelectField>
            <DateDDMMYYYYInput
              label={tr("Group Start Date")}
              required
              value={createForm.startDate}
              onChange={(iso) => {
                setCreateError(null);
                setCreateForm({ ...createForm, startDate: iso });
              }}
            />
            <InputField
              label={`${tr("Minimum Member Target")} (Min ${createSchemeMinMembers} · No Maximum)`}
              type="number"
              min={createSchemeMinMembers}
              step="1"
              required
              value={createForm.memberCount || ''}
              onChange={(e) => setCreateForm({ ...createForm, memberCount: Number(e.target.value) })}
            />
            <SelectField
              label={tr("Dividend Rounding Policy")}
              value={createForm.roundingPolicy}
              onChange={(e) =>
                setCreateForm({
                  ...createForm,
                  roundingPolicy: e.target.value as 'FLOOR' | 'ROUND_HALF_UP' | 'CEIL',
                })
              }
            >
              <option value="FLOOR">{tr("Round down")}</option>
              <option value="ROUND_HALF_UP">{tr("Round to nearest paise")}</option>
              <option value="CEIL">{tr("Round up")}</option>
            </SelectField>
          </div>
          <div className="space-y-2 text-xs">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={createForm.winnerReceivesDividend}
                onChange={(e) =>
                  setCreateForm({ ...createForm, winnerReceivesDividend: e.target.checked })
                }
              />
              <span>{tr("Include the winner in dividends")}</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={createForm.allowDuplicateWinners}
                onChange={(e) =>
                  setCreateForm({ ...createForm, allowDuplicateWinners: e.target.checked })
                }
              />
              <span>{tr("Allow repeat winners")}</span>
            </label>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setCreateOpen(false)}>
              {tr("Cancel")}
            </Button>
            <Button type="submit" loading={createSaving}>
              {tr("Create Bid Group")}
            </Button>
          </div>
        </form>
      </Modal>
      {/* Edit Bid Group Capacity Modal */}
      <Modal
        open={editBidCapOpen && Boolean(groupDetail)}
        onClose={() => { if (!editBidCapSaving) setEditBidCapOpen(false); }}
        title={`${groupDetail?.group.group_name || ''} · ${tr('Edit Member Capacity')}`}
        size="sm"
      >
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (!groupDetail || editBidCapSaving) return;
            const minReq = getBidMinimumMemberCount(groupDetail.group);
            if (!Number.isInteger(editBidCapValue) || editBidCapValue < minReq) {
              setEditBidCapError(`Minimum membership requirement is ${minReq}.`);
              return;
            }
            setEditBidCapSaving(true);
            setEditBidCapError(null);
            try {
              await api.patch(`/api/bid-chit/groups/${groupDetail.group.id}/capacity`, {
                memberCount: editBidCapValue,
              });
              setEditBidCapOpen(false);
              await loadGroupDetail(groupDetail.group.id, 'detail');
              await loadAll({ silent: true });
            } catch (err) {
              setEditBidCapError(err instanceof Error ? err.message : tr('Failed to update group capacity.'));
            } finally {
              setEditBidCapSaving(false);
            }
          }}
          className="space-y-4 text-xs"
        >
          {editBidCapError && <ErrorBanner message={editBidCapError} />}
          <InputField
            label={`${tr('Member Capacity')} (Min ${groupDetail ? getBidMinimumMemberCount(groupDetail.group) : 10})`}
            type="number"
            min={groupDetail ? getBidMinimumMemberCount(groupDetail.group) : 10}
            step="1"
            required
            value={editBidCapValue || ''}
            onChange={(e) => setEditBidCapValue(Number(e.target.value))}
          />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" disabled={editBidCapSaving} onClick={() => setEditBidCapOpen(false)}>
              {tr('Cancel')}
            </Button>
            <Button type="submit" loading={editBidCapSaving}>
              {tr('Save Capacity')}
            </Button>
          </div>
        </form>
      </Modal>
      {renderEnrollModal()}
      {renderDeleteConfirmModal()}
    </div>
  );
}

type SchemeSummary = Pick<BidSchemeRow, 'id' | 'chit_value_paise' | 'bid_method' | 'duration_months' | 'base_installment_paise'>;
type GroupSummary = Pick<BidGroupRow, 'id' | 'scheme_id' | 'group_name' | 'enrolled_members' | 'member_count' | 'status'> & {
  start_date?: string;
  active_members?: number;
};

export function BidSchemeGroups({ schemes, groups, selectedId, canManage = false, select, openGroup, onAddMember }: {
  schemes: SchemeSummary[];
  groups: GroupSummary[];
  selectedId: number | null;
  canManage?: boolean;
  select: (id: number | null) => void;
  openGroup: (id: number) => void;
  onAddMember?: (groupId: number) => void;
}) {
  const safeSchemes = Array.isArray(schemes) ? schemes : [];
  const safeGroups = Array.isArray(groups) ? groups : [];
  const selected = safeSchemes.find(s => s.id === selectedId);
  if (selected) {
    const matching = safeGroups.filter(g => g.scheme_id === selected.id).sort((a, b) => a.id - b.id);
    const minRequired = getBidMinimumMemberCount(selected);
    return (
      <Card title={formatINR(selected.chit_value_paise) + ' · ' + tr('Bid Chit Groups')} noPadding>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-sm whitespace-nowrap">
            <thead className="bg-slate-50 text-xs text-slate-600">
              <tr>
                {[
                  'Group Name',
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
              {matching.length === 0 ? (
                <tr>
                  <td colSpan={6} className="p-8 text-center text-sm text-slate-600">
                    {tr('No Bid Chit groups created')}
                  </td>
                </tr>
              ) : matching.map((group) => {
                const used = Number(group.enrolled_members ?? 0);
                const activeCount = Number(group.active_members ?? used);
                const belowMin = activeCount < minRequired;
                return (
                  <tr key={group.id} className="hover:bg-slate-50">
                    <td className="px-3 py-3 font-semibold text-[#14243A]">
                      <button
                        type="button"
                        className="text-blue-700 hover:underline cursor-pointer"
                        onClick={() => openGroup(group.id)}
                      >
                        {group.group_name}
                      </button>
                    </td>
                    <td className="px-3 tabular-nums font-medium text-[#182230]">{used}</td>
                    <td className="px-3 tabular-nums text-slate-600">{minRequired}</td>
                    <td className="px-3 tabular-nums">
                      {group.start_date ? formatDateDDMMYYYY(group.start_date) : '—'}
                    </td>
                    <td className="px-3">
                      {group.status === 'ACTIVE'
                        ? belowMin
                          ? <Badge tone="warning">{tr('Below Minimum')}</Badge>
                          : <Badge tone="success">{tr('Minimum Met')}</Badge>
                        : statusBadge(group.status)}
                    </td>
                    <td className="px-3 py-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <Button size="sm" variant="secondary" onClick={() => openGroup(group.id)}>
                          {tr('View Members')}
                        </Button>
                        {canManage && group.status === 'ACTIVE' && (
                          <Button
                            size="sm"
                            icon={<Plus className="w-3.5 h-3.5" />}
                            onClick={() => onAddMember?.(group.id)}
                          >
                            {tr('Add Member')}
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

  if (safeSchemes.length === 0) {
    return (
      <Card title={tr('Bid Chit')}>
        <p className="text-sm text-slate-600">{tr('No Bid Chit schemes configured yet.')}</p>
      </Card>
    );
  }

  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
      {safeSchemes.map(s => {
        const count = safeGroups.filter(g => g.scheme_id === s.id).length;
        return (
          <button key={s.id} type="button"
            onClick={() => select(s.id)}
            className="group text-left rounded-xl border bg-white p-5 sm:px-6 shadow-card transition-all cursor-pointer border-slate-200 hover:border-blue-500 hover:shadow-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <Badge tone={s.bid_method === 'STANDARDIZED' ? 'info' : 'navy'}>
                {s.bid_method === 'STANDARDIZED' ? tr('Standardized') : tr('Live Auction')}
              </Badge>
              <span className="text-sm text-slate-600">{s.duration_months} {tr('Months')}</span>
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 mt-3">
              <CurrencyText paise={s.chit_value_paise} className="text-2xl font-bold text-slate-900"/>
              <span className="text-sm font-semibold text-blue-800">{tr('Groups')} · {count}</span>
            </div>
            <div className="mt-3 pt-3 border-t border-slate-100 text-sm space-y-1.5">
              <div className="flex justify-between gap-2">
                <span className="text-slate-600">{tr('Base Installment')}</span>
                <CurrencyText paise={s.base_installment_paise} className="font-semibold"/>
              </div>
              <div className="flex justify-between gap-2">
                <span className="text-slate-600">{tr('Reserved Months')}</span>
                <span>2 &amp; {s.duration_months}</span>
              </div>
            </div>
            <div className="mt-3 pt-2.5 border-t border-slate-100 flex items-center justify-between text-xs font-semibold text-[#1D5A9A]">
              <span>{tr('View Groups')}</span>
              <ChevronRight className="w-4 h-4 transition-transform group-hover:translate-x-0.5" />
            </div>
          </button>
        );
      })}
    </div>
  );
}
