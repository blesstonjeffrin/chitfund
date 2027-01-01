import { t as tr } from '@/lib/language';
import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  Clock,
  CreditCard,
  FileCheck2,
  FileWarning,
  IndianRupee,
  Layers,
  ShieldAlert,
  ShieldCheck,
  TrendingUp,
  Users,
  Wallet,
} from 'lucide-react';
import { kycStatusBadge } from '@/components/kyc/CustomerKycSection';
import { ReceiptWhatsAppActions } from '@/components/ReceiptWhatsAppActions';
import { formatDateDDMMYYYY, formatDateTimeDDMMYYYY } from '@shared/businessDate';
import { api } from '@/lib/api';
import {
  Badge,
  Button,
  Card,
  CurrencyText,
  ErrorBanner,
  LoadingState,
  statusBadge,
} from '@/components/ui/Primitives';
import {
  MonthlyCollectionChart,
  MonthlyPayoutChart,
  PaymentStatusChart,
} from '@/components/ui/Charts';
import type { NavRoute } from '@/components/layout/AppShell';
import { useAuth } from '@/context/AuthContext';

interface DashboardSummary {
  metrics: {
    totalCustomers: number;
    activeMembersCount?: number;
    totalMembersCount?: number;
    activeChitGroups: number;
    activeFixedGroups: number;
    activeBidGroups: number;
    totalCollectionPaise: number;
    totalOutstandingPaise: number;
    totalPayoutsPaise: number;
    pendingPaymentsCount: number;
  };
  charts: {
    monthlyCollection: Array<{
      month: string;
      fixed_paise: number;
      bid_paise: number;
      total_paise: number;
    }>;
    monthlyPayouts: Array<{ month: string; total_paise: number }>;
    paymentStatusDistribution: Array<{ status: string; count: number; total_paise: number }>;
    chitComparison: {
      fixed: { members: number; totalMembers?: number; collectedPaise: number; groups: number };
      bid: { members: number; totalMembers?: number; collectedPaise: number; groups: number };
    };
  };
  lists: {
    recentPayments: Array<{
      id: number;
      payment_code: string;
      chit_category: string;
      month_number: number;
      amount_paise: number;
      payment_method: string;
      payment_status: string;
      payment_date: string;
      transaction_ref?: string | null;
      customer_name: string;
      customer_mobile?: string | null;
      group_name?: string | null;
      receipt_id?: number | null;
      receipt_number?: string | null;
      is_demo: number;
    }>;
    upcomingPayouts: Array<{
      id: number;
      membership_code: string;
      series_code: string;
      withdrawal_month: number;
      payout_amount_paise: number;
      customer_name: string;
      group_name: string;
      expected_payout_date: string;
    }>;
    recentCustomers: Array<{
      id: number;
      customer_code: string;
      full_name: string;
      mobile: string;
      registration_date: string;
      status: string;
    }>;
    pendingPaymentAlerts: Array<{
      chit_category: string;
      due_id: number;
      month_number: number;
      due_date: string;
      balance_paise: number;
      status: string;
      customer_name: string;
      group_name: string;
    }>;
    recentActivities: Array<{
      id: number;
      username: string;
      action: string;
      entity_type: string;
      created_at: string;
    }>;
  };
  kyc?: {
    summary: {
      verifiedCount: number;
      pendingVerificationCount: number;
      rejectedDocumentsCount: number;
      incompleteCount: number;
    };
    queue: Array<{
      customer_id: number;
      customer_code: string;
      customer_name: string;
      kyc_status: string;
      submitted_date: string;
      document_count: number;
      approved_count: number;
      rejected_count: number;
      document_types: string;
    }>;
  };
  hasDemoData: boolean;
}

export function DashboardPage({
  onNavigate,
  onOpenCustomerKyc,
  onDemoStateChange,
}: {
  onNavigate: (route: NavRoute) => void;
  onOpenCustomerKyc?: (customerId: number) => void;
  onDemoStateChange?: (hasDemo: boolean) => void;
}) {
  const { hasPermission } = useAuth();
  const [data, setData] = useState<DashboardSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [kycFilter, setKycFilter] = useState<'ALL' | 'PENDING' | 'UNDER_REVIEW' | 'APPROVED' | 'REJECTED'>('ALL');
  const [kycQueueRows, setKycQueueRows] = useState<NonNullable<DashboardSummary['kyc']>['queue']>([]);
  const [receiptActionError, setReceiptActionError] = useState<string | null>(null);

  const loadSummary = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.get<DashboardSummary>('/api/dashboard/summary');
      setData(res);
      setKycQueueRows(res.kyc?.queue || []);
      onDemoStateChange?.(res.hasDemoData);
    } catch (err) {
      setError(err instanceof Error ? err.message : tr("Failed to load dashboard"));
    } finally {
      setLoading(false);
    }
  }, [onDemoStateChange]);

  useEffect(() => {
    void loadSummary();
  }, [loadSummary]);

  const handleKycFilterChange = async (next: typeof kycFilter) => {
    setKycFilter(next);
    try {
      const res = await api.get<{ queue: NonNullable<DashboardSummary['kyc']>['queue'] }>(
        `/api/kyc/queue?status=${next}`,
      );
      setKycQueueRows(res.queue);
    } catch {
      // Keep current rows if filter query fails
    }
  };

  if (loading) return <LoadingState label={tr("Loading financial dashboard...")} />;
  if (error || !data) return <ErrorBanner message={error || tr("Unable to load")} onRetry={loadSummary} />;

  const { metrics, charts, lists } = data;
  const isEmptyDatabase =
    metrics.totalCustomers === 0 &&
    metrics.activeChitGroups === 0 &&
    metrics.totalCollectionPaise === 0;

  const summaryCards: Array<{
    label: string;
    value: React.ReactNode;
    sub?: string;
    icon: React.ComponentType<{ className?: string }>;
    accent: string;
    route?: NavRoute;
  }> = [
    {
      label: tr("Total Customers"),
      value: String(metrics.totalCustomers),
      sub:
        metrics.activeMembersCount !== undefined
          ? `${metrics.activeMembersCount} ${tr("Active Members")} · ${metrics.totalMembersCount ?? metrics.activeMembersCount} ${tr("Total Memberships")}`
          : undefined,
      icon: Users,
      accent: 'text-[#244A73] bg-[#244A73]/10',
      route: 'customers',
    },
    {
      label: tr("Active Chit Groups"),
      value: String(metrics.activeChitGroups),
      sub: `${metrics.activeFixedGroups} ${tr('Fixed Chit')} · ${metrics.activeBidGroups} ${tr('Bid Chit')}`,
      icon: Layers,
      accent: 'text-[#3676B8] bg-[#3676B8]/10',
    },
    {
      label: tr("Total collected"),
      value: <CurrencyText paise={metrics.totalCollectionPaise} />,
      icon: IndianRupee,
      accent: 'text-[#16865C] bg-[#16865C]/10',
      route: 'fixed-chit',
    },
    {
      label: tr("Unpaid balance"),
      value: <CurrencyText paise={metrics.totalOutstandingPaise} />,
      icon: Clock,
      accent: 'text-[#D99A28] bg-[#D99A28]/12',
      route: 'fixed-chit',
    },
    {
      label: tr("Total Payouts"),
      value: <CurrencyText paise={metrics.totalPayoutsPaise} />,
      icon: Wallet,
      accent: 'text-[#14243A] bg-[#14243A]/10',
      route: 'bid-chit',
    },
    {
      label: tr("Pending Payments"),
      value: String(metrics.pendingPaymentsCount),
      icon: CreditCard,
      accent: 'text-[#D94B4B] bg-[#D94B4B]/10',
      route: 'fixed-chit',
    },
  ];

  return (
    <div className="space-y-6">
      {isEmptyDatabase && (
        <div className="bg-white border border-[#CBD5E1] rounded-lg p-5 shadow-card flex flex-col md:flex-row items-start md:items-center justify-between gap-4">
          <div>
            <h2 className="text-sm font-semibold text-[#182230]">
              {tr("Get started")}
            </h2>
          </div>
          <div className="flex items-center gap-2.5 shrink-0">
            <Button icon={<Users size={16} />} size="sm" onClick={() => onNavigate('customers')}>
              {tr("Add First Customer")}
            </Button>
          </div>
        </div>
      )}

      {/* 6 Summary KPI Cards */}
      <DashboardSummaryCardGrid cards={summaryCards} onNavigate={onNavigate} />

      {/* KYC & Document Verification Summary Cards */}
      {data.kyc && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
            <div className="bg-white border border-[#E2E8F0] rounded-lg p-4 shadow-card flex items-start justify-between gap-3">
              <div>
                <p className="text-sm font-medium text-[#475569]">{tr("KYC verified")}</p>
                <div className="text-xl font-bold text-[#16865C] mt-1.5 tabular-nums">
                  {data.kyc.summary.verifiedCount}
                </div>
              </div>
              <div className="w-9 h-9 rounded-lg bg-[#16865C]/10 text-[#16865C] flex items-center justify-center shrink-0">
                <ShieldCheck className="w-4 h-4" />
              </div>
            </div>

            <div className="bg-white border border-[#E2E8F0] rounded-lg p-4 shadow-card flex items-start justify-between gap-3">
              <div>
                <p className="text-sm font-medium text-[#475569]">{tr("KYC awaiting review")}</p>
                <div className="text-xl font-bold text-[#D99A28] mt-1.5 tabular-nums">
                  {data.kyc.summary.pendingVerificationCount}
                </div>
              </div>
              <div className="w-9 h-9 rounded-lg bg-[#D99A28]/12 text-[#9A6700] flex items-center justify-center shrink-0">
                <FileCheck2 className="w-4 h-4" />
              </div>
            </div>

            <div className="bg-white border border-[#E2E8F0] rounded-lg p-4 shadow-card flex items-start justify-between gap-3">
              <div>
                <p className="text-sm font-medium text-[#475569]">{tr("Rejected Documents")}</p>
                <div className="text-xl font-bold text-[#D94B4B] mt-1.5 tabular-nums">
                  {data.kyc.summary.rejectedDocumentsCount}
                </div>
              </div>
              <div className="w-9 h-9 rounded-lg bg-[#D94B4B]/10 text-[#D94B4B] flex items-center justify-center shrink-0">
                <ShieldAlert className="w-4 h-4" />
              </div>
            </div>

            <div className="bg-white border border-[#E2E8F0] rounded-lg p-4 shadow-card flex items-start justify-between gap-3">
              <div>
                <p className="text-sm font-medium text-[#475569]">{tr("Incomplete KYC")}</p>
                <div className="text-xl font-bold text-[#244A73] mt-1.5 tabular-nums">
                  {data.kyc.summary.incompleteCount}
                </div>
              </div>
              <div className="w-9 h-9 rounded-lg bg-[#3676B8]/10 text-[#244A73] flex items-center justify-center shrink-0">
                <FileWarning className="w-4 h-4" />
              </div>
            </div>
          </div>

          <Card
            title={tr("KYC review")}
            action={
              <div className="flex flex-wrap items-center gap-1.5">
                {(['ALL', 'PENDING', 'UNDER_REVIEW', 'APPROVED', 'REJECTED'] as const).map((f) => (
                  <button
                    type="button"
                    key={f}
                    onClick={() => void handleKycFilterChange(f)}
                    className={`min-h-10 sm:min-h-8 px-3 py-1.5 text-[11px] font-semibold rounded-md border transition-colors cursor-pointer ${
                      kycFilter === f
                        ? 'bg-[#14243A] text-white border-[#14243A]'
                        : 'bg-white text-[#475569] border-[#CBD5E1] hover:bg-[#F8FAFC]'
                    }`}
                  >
                    {f === 'ALL' ? tr("All") : f.replace(/_/g, ' ')}
                  </button>
                ))}
              </div>
            }
            noPadding
          >
            {kycQueueRows.length === 0 ? (
              <p className="p-5 text-xs text-[#758195]">
                {tr("No KYC submissions match the selected filter.")}
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[#758195] text-[11px] uppercase">
                    <tr>
                      <th className="px-4 py-2.5">{tr("Customer Name")}</th>
                      <th className="px-4 py-2.5">{tr("Customer ID")}</th>
                      <th className="px-4 py-2.5">{tr("Submitted Date")}</th>
                      <th className="px-4 py-2.5">{tr("Documents")}</th>
                      <th className="px-4 py-2.5">{tr("Status")}</th>
                      <th className="px-4 py-2.5 text-right">{tr("Action")}</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E2E8F0]">
                    {kycQueueRows.map((row) => (
                      <tr key={row.customer_id} className="hover:bg-[#F8FAFC]">
                        <td className="px-4 py-2.5 font-semibold text-[#182230]">
                          {row.customer_name}
                        </td>
                        <td className="px-4 py-2.5 font-medium text-[#14243A]">
                          {row.customer_code}
                        </td>
                        <td className="px-4 py-2.5 text-[#758195]">
                          {row.submitted_date ? formatDateDDMMYYYY(row.submitted_date, '—') : '—'}
                        </td>
                        <td className="px-4 py-2.5">
                          <span className="font-medium">
                            {row.approved_count}/{row.document_count} {tr("approved")}
                          </span>
                          <div className="text-[10px] text-[#758195] truncate max-w-[220px]">
                            {row.document_types}
                          </div>
                        </td>
                        <td className="px-4 py-2.5">{kycStatusBadge(row.kyc_status)}</td>
                        <td className="px-4 py-2.5 text-right">
                          <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => {
                              if (onOpenCustomerKyc) onOpenCustomerKyc(row.customer_id);
                              else onNavigate('customers');
                            }}
                          >
                            {tr("View Details")}
                          </Button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>
        </div>
      )}

      {/* 4 Charts Row */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <Card
          title={tr("Monthly collections")}
        >
          <MonthlyCollectionChart data={charts.monthlyCollection} />
        </Card>

        <Card
          title={tr("Payment status")}
        >
          <PaymentStatusChart data={charts.paymentStatusDistribution} />
        </Card>

        <Card
          title={tr("Fixed and bid chits")}
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 py-2">
            <div className="p-4 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC]">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[#14243A]">{tr("Fixed Chit (A–D)")}</span>
                <Layers className="w-4 h-4 text-[#14243A]" />
              </div>
              <div className="text-lg font-bold text-[#182230] mt-2 tabular-nums">
                <CurrencyText paise={charts.chitComparison.fixed.collectedPaise} />
              </div>
              <div className="text-[11px] text-[#758195] mt-1">
                {charts.chitComparison.fixed.groups} {tr("active groups ·")} {charts.chitComparison.fixed.members} {tr("active members")}
                {charts.chitComparison.fixed.totalMembers !== undefined &&
                  ` · ${charts.chitComparison.fixed.totalMembers} ${tr("total")}`}
              </div>
            </div>

            <div className="p-4 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC]">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-[#244A73]">{tr("Bid Chit (1L–4.8L)")}</span>
                <TrendingUp className="w-4 h-4 text-[#3676B8]" />
              </div>
              <div className="text-lg font-bold text-[#182230] mt-2 tabular-nums">
                <CurrencyText paise={charts.chitComparison.bid.collectedPaise} />
              </div>
              <div className="text-[11px] text-[#758195] mt-1">
                {charts.chitComparison.bid.groups} {tr("active groups ·")} {charts.chitComparison.bid.members} {tr("active members")}
                {charts.chitComparison.bid.totalMembers !== undefined &&
                  ` · ${charts.chitComparison.bid.totalMembers} ${tr("total")}`}
              </div>
            </div>
          </div>
        </Card>

        <Card title={tr("Monthly payouts")}>
          <MonthlyPayoutChart data={charts.monthlyPayouts} />
        </Card>
      </div>

      {/* Operational Lists */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        <Card
          title={tr("Recent Payments")}
          action={
            <Button variant="ghost" size="sm" onClick={() => onNavigate('customers')}>
              {tr("View customers")} <ArrowUpRight className="w-3.5 h-3.5" />
            </Button>
          }
          noPadding
        >
          {receiptActionError && (
            <div className="p-4 border-b border-[#E2E8F0]">
              <ErrorBanner message={receiptActionError} onRetry={() => setReceiptActionError(null)} />
            </div>
          )}
          {lists.recentPayments.length === 0 ? (
            <p className="p-5 text-xs text-[#758195]">{tr("No payments recorded yet.")}</p>
          ) : (
            <div className="divide-y divide-[#E2E8F0]">
              {lists.recentPayments.map((p) => (
                <div key={p.id} className="px-5 py-3 flex flex-wrap items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-[#182230] truncate">
                      {p.customer_name}
                    </div>
                    <div className="text-[11px] text-[#758195]">
                      {p.payment_code} · {p.chit_category} M{p.month_number} · {formatDateDDMMYYYY(p.payment_date)}
                    </div>
                  </div>
                  <div className="flex items-center gap-2.5 flex-wrap justify-end shrink-0">
                    {p.receipt_id && p.payment_status === 'COMPLETED' && hasPermission('receipts.view') && (
                      <ReceiptWhatsAppActions
                        compact
                        receiptId={p.receipt_id}
                        customerName={p.customer_name}
                        customerMobile={p.customer_mobile}
                        amountPaise={p.amount_paise}
                        paymentDate={p.payment_date}
                        receiptNumber={p.receipt_number}
                        groupName={p.group_name}
                        monthNumber={p.month_number}
                        transactionRef={p.transaction_ref}
                        onError={(msg) => setReceiptActionError(msg)}
                        onSuccess={() => setReceiptActionError(null)}
                      />
                    )}
                    <div className="text-right">
                      <div className="text-xs font-bold text-[#16865C] tabular-nums">
                        <CurrencyText paise={p.amount_paise} />
                      </div>
                      <div className="mt-0.5">{statusBadge(p.payment_status)}</div>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card
          title={tr("Pending payments")}
          action={
            <Button variant="ghost" size="sm" onClick={() => onNavigate('fixed-chit')}>
              {tr("Collect")} <ArrowUpRight className="w-3.5 h-3.5" />
            </Button>
          }
          noPadding
        >
          {lists.pendingPaymentAlerts.length === 0 ? (
            <p className="p-5 text-xs text-[#758195]">{tr("No pending dues right now.")}</p>
          ) : (
            <div className="divide-y divide-[#E2E8F0]">
              {lists.pendingPaymentAlerts.map((a) => (
                <div
                  key={`${a.chit_category}-${a.due_id}`}
                  className="px-5 py-3 flex items-center justify-between gap-3"
                >
                  <div className="flex items-start gap-2.5 min-w-0">
                    <AlertTriangle className="w-4 h-4 text-[#D99A28] shrink-0 mt-0.5" />
                    <div className="min-w-0">
                      <div className="text-xs font-semibold text-[#182230] truncate">
                        {a.customer_name}
                      </div>
                      <div className="text-[11px] text-[#758195] truncate">
                        {a.group_name} {tr("· Month")} {a.month_number} {tr("· Due")} {formatDateDDMMYYYY(a.due_date)}
                      </div>
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="text-xs font-bold text-[#182230] tabular-nums">
                      <CurrencyText paise={a.balance_paise} />
                    </div>
                    <div className="mt-0.5">{statusBadge(a.status)}</div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        <Card title={tr("Upcoming Fixed Payouts")} noPadding>
          {lists.upcomingPayouts.length === 0 ? (
            <p className="p-5 text-xs text-[#758195]">{tr("No upcoming payouts scheduled.")}</p>
          ) : (
            <div className="divide-y divide-[#E2E8F0]">
              {lists.upcomingPayouts.map((po) => (
                <div key={po.id} className="px-4 sm:px-5 py-3 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-[#182230] truncate">{po.customer_name}</div>
                    <div className="text-[11px] text-[#758195]">
                      {tr("Series")} {po.series_code} {tr("· Month")} {po.withdrawal_month} ({formatDateDDMMYYYY(po.expected_payout_date)})
                    </div>
                  </div>
                  <div className="text-xs font-bold text-[#14243A] tabular-nums shrink-0">
                    <CurrencyText paise={po.payout_amount_paise} />
                  </div>
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card title={tr("New customers")} noPadding>
          {lists.recentCustomers.length === 0 ? (
            <p className="p-5 text-xs text-[#758195]">{tr("No customers registered yet.")}</p>
          ) : (
            <div className="divide-y divide-[#E2E8F0]">
              {lists.recentCustomers.map((c) => (
                <div key={c.id} className="px-4 sm:px-5 py-3 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-[#182230] truncate">{c.full_name}</div>
                    <div className="text-[11px] text-[#758195] truncate">
                      {c.customer_code} · {c.mobile}
                    </div>
                  </div>
                  <div className="shrink-0">{statusBadge(c.status)}</div>
                </div>
              ))}
            </div>
          )}
        </Card>

        <Card title={tr("Recent activity")} noPadding>
          {lists.recentActivities.length === 0 ? (
            <p className="p-5 text-xs text-[#758195]">{tr("No audit events recorded yet.")}</p>
          ) : (
            <div className="divide-y divide-[#E2E8F0]">
              {lists.recentActivities.map((act) => (
                <div key={act.id} className="px-5 py-2.5 flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-xs font-medium text-[#182230] truncate">
                      {act.action.replace(/_/g, ' ')}
                    </div>
                    <div className="text-[11px] text-[#758195]">
                      {act.username || 'SYSTEM'} · {act.entity_type}
                    </div>
                  </div>
                  <span className="text-[10px] text-[#758195] shrink-0">
                    {formatDateTimeDDMMYYYY(act.created_at)}
                  </span>
                </div>
              ))}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}

export interface DashboardSummaryCardItem {
  label: string;
  value: React.ReactNode;
  sub?: string;
  icon: React.ComponentType<{ className?: string }>;
  accent: string;
  route?: NavRoute;
}

export function DashboardSummaryCardGrid({
  cards,
  onNavigate,
}: {
  cards: DashboardSummaryCardItem[];
  onNavigate: (route: NavRoute) => void;
}) {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
      {cards.map((card) => {
        const Icon = card.icon;
        const inner = (
          <>
            <div>
              <p className="text-sm font-medium text-[#475569]">{card.label}</p>
              <div className="text-xl font-bold text-[#182230] mt-1.5 tabular-nums">
                {card.value}
              </div>
              {card.sub && <p className="text-[11px] text-[#758195] mt-1">{card.sub}</p>}
            </div>
            <div className={`w-10 h-10 rounded-lg flex items-center justify-center shrink-0 ${card.accent}`}>
              <Icon className="w-5 h-5" />
            </div>
          </>
        );

        if (!card.route) {
          return (
            <div
              key={card.label}
              className="text-left bg-white border border-[#E2E8F0] rounded-lg p-4 shadow-card flex items-start justify-between gap-3"
            >
              {inner}
            </div>
          );
        }

        return (
          <button
            type="button"
            key={card.label}
            onClick={() => onNavigate(card.route!)}
            className="text-left bg-white border border-[#E2E8F0] rounded-lg p-4 shadow-card hover:shadow-card-hover transition-all cursor-pointer flex items-start justify-between gap-3"
          >
            {inner}
          </button>
        );
      })}
    </div>
  );
}
