import { changeLanguage, useLanguage } from '@/lib/language';
import { t as tr } from '@/lib/language';
import { formatDateTimeDDMMYYYY } from '@shared/businessDate';
import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Bell,
  Check,
  CheckCheck,
  DatabaseZap,
  KeyRound,
  Plus,
  RefreshCw,
  Shield,
  Trash2,
} from 'lucide-react';
import { api } from '@/lib/api';
import {
  Badge,
  Button,
  Card,
  DataTable,
  ErrorBanner,
  InputField,
  LoadingState,
  Modal,
  SelectField,
  Tabs,
  statusBadge,
} from '@/components/ui/Primitives';
import { useAuth } from '@/context/AuthContext';
import type { KycDocumentCategory, PermissionKey } from '@shared/types';

// ==========================================
// 1. NOTIFICATIONS PAGE
// ==========================================
interface NotificationRow {
  id: number;
  type: string;
  title: string;
  message: string;
  severity: 'INFO' | 'WARNING' | 'SUCCESS' | 'DANGER';
  is_read: number;
  created_at: string;
}

export function NotificationsPage() {
  const { hasPermission } = useAuth();
  const [items, setItems] = useState<NotificationRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [scanning, setScanning] = useState(false);

  const loadNotifications = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.get<{ notifications: NotificationRow[] }>('/api/admin/notifications');
      setItems(res.notifications);
    } catch (err) {
      setError(err instanceof Error ? err.message : tr("Failed to load notifications"));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadNotifications();
  }, [loadNotifications]);

  const handleScanOverdue = async () => {
    setScanning(true);
    try {
      await api.post('/api/admin/notifications/generate-reminders');
      await loadNotifications();
    } finally {
      setScanning(false);
    }
  };

  const markRead = async (id: number) => {
    await api.patch(`/api/admin/notifications/${id}/read`);
    await loadNotifications();
  };

  const markAllRead = async () => {
    await api.post('/api/admin/notifications/read-all');
    await loadNotifications();
  };

  if (loading) return <LoadingState label={tr("Loading notifications...")} />;
  if (error) return <ErrorBanner message={error} onRetry={loadNotifications} />;

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-end empty:hidden gap-3">
        <div className="flex flex-wrap items-center gap-2">
          {hasPermission('notifications.manage') && (
            <Button
              size="sm"
              variant="secondary"
              icon={<RefreshCw className="w-3.5 h-3.5" />}
              loading={scanning}
              onClick={handleScanOverdue}
            >
              {tr("Check unpaid installments")}
            </Button>
          )}
          <Button
            size="sm"
            variant="secondary"
            icon={<CheckCheck className="w-3.5 h-3.5" />}
            onClick={markAllRead}
          >
            {tr("Mark All Read")}
          </Button>
        </div>
      </div>

      <Card noPadding>
        {items.length === 0 ? (
          <div className="p-10 text-center text-xs text-[#758195]">
            {tr("No notifications right now.")}
          </div>
        ) : (
          <div className="divide-y divide-[#E2E8F0]">
            {items.map((n) => (
              <div
                key={n.id}
                className={`p-4 flex items-start justify-between gap-4 ${
                  n.is_read ? 'bg-white' : 'bg-[#3676B8]/5'
                }`}
              >
                <div className="flex items-start gap-3">
                  <div
                    className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
                      n.severity === 'WARNING'
                        ? 'bg-[#D99A28]/15 text-[#9A6700]'
                        : n.severity === 'SUCCESS'
                          ? 'bg-[#16865C]/15 text-[#16865C]'
                          : 'bg-[#3676B8]/12 text-[#244A73]'
                    }`}
                  >
                    <Bell className="w-4 h-4" />
                  </div>
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold text-[#182230]">{n.title}</span>
                      <Badge tone="neutral">{n.type.replace(/_/g, ' ')}</Badge>
                      {!n.is_read && <Badge tone="info">{tr("New")}</Badge>}
                    </div>
                    <p className="text-xs text-[#475569] mt-1">{n.message}</p>
                    <p className="text-[10px] text-[#758195] mt-1">{formatDateTimeDDMMYYYY(n.created_at)}</p>
                  </div>
                </div>
                {!n.is_read && (
                  <Button
                    size="sm"
                    variant="ghost"
                    icon={<Check className="w-3.5 h-3.5" />}
                    onClick={() => markRead(n.id)}
                  >
                    {tr("Read")}
                  </Button>
                )}
              </div>
            ))}
          </div>
        )}
      </Card>
    </div>
  );
}

// ==========================================
// 2. USER MANAGEMENT PAGE
// ==========================================
interface AdminUserRow {
  id: number;
  username: string;
  full_name: string;
  email: string;
  role_id: number;
  role_name: string;
  role_display_name: string;
  is_active: number;
  last_login_at: string | null;
}

interface RoleRow {
  id: number;
  name: string;
  display_name: string;
  description: string;
  permissions: PermissionKey[];
}

const ALL_PERMISSION_LABELS: Array<{ key: PermissionKey; label: string }> = [
  { key: 'customers.view', get label() { return tr("View Customers"); } },
  { key: 'customers.manage', get label() { return tr("Create / Edit Customers & Upload KYC"); } },
  { key: 'kyc.view', get label() { return tr("Preview Customer KYC Documents"); } },
  { key: 'kyc.verify', get label() { return tr("Approve / Reject KYC Documents"); } },
  { key: 'fixed_chit.view', get label() { return tr("View Fixed Chit"); } },
  { key: 'fixed_chit.manage', get label() { return tr("Manage Fixed Chit"); } },
  { key: 'bid_chit.view', get label() { return tr("View Bid Chit"); } },
  { key: 'bid_chit.manage', get label() { return tr("Manage Bid Groups & Members"); } },
  { key: 'bid_chit.auction', get label() { return tr("Finalize Monthly Auctions"); } },
  { key: 'payments.view', get label() { return tr("View Payments & Dues"); } },
  { key: 'payments.record', get label() { return tr("Record Payments"); } },
  { key: 'payments.verify', get label() { return tr("Verify Pending Payments"); } },
  { key: 'payments.reverse', get label() { return tr("Reverse Payments / Auctions"); } },
  { key: 'payouts.manage', get label() { return tr("Disburse Payouts"); } },
  { key: 'receipts.view', get label() { return tr("View & Print Receipts"); } },
  { key: 'reports.view', get label() { return tr("View Reports"); } },
  { key: 'reports.export', get label() { return tr("Export PDF/CSV Reports"); } },
  { key: 'notifications.view', get label() { return tr("View Notifications"); } },
  { key: 'notifications.manage', get label() { return tr("Manage Reminders"); } },
  { key: 'users.manage', get label() { return tr("Manage Users & Roles"); } },
  { key: 'audit.view', get label() { return tr("View Audit Logs"); } },
  { key: 'settings.manage', get label() { return tr("Modify System Settings"); } },
];

export function UsersPage() {
  const { hasPermission, user: currentUser } = useAuth();
  const [users, setUsers] = useState<AdminUserRow[]>([]);
  const [roles, setRoles] = useState<RoleRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [createOpen, setCreateOpen] = useState(false);
  const [createForm, setCreateForm] = useState({
    fullName: '',
    username: '',
    email: '',
    password: '',
    roleId: '',
  });
  const [createErr, setCreateErr] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);

  const [resetUserId, setResetUserId] = useState<number | null>(null);
  const [newPass, setNewPass] = useState('');
  const [resetErr, setResetErr] = useState<string | null>(null);

  const [adminPermissions, setAdminPermissions] = useState<PermissionKey[]>([]);
  const [savingPerms, setSavingPerms] = useState(false);

  const canManage = hasPermission('users.manage');

  const loadData = useCallback(async () => {
    if (!canManage) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await api.get<{ users: AdminUserRow[]; roles: RoleRow[] }>('/api/admin/users');
      setUsers(res.users);
      setRoles(res.roles);
      const adminRole = res.roles.find((r) => r.name === 'ADMIN');
      if (adminRole) setAdminPermissions(adminRole.permissions);
      if (res.roles.length > 0 && !createForm.roleId) {
        setCreateForm((prev) => ({
          ...prev,
          roleId: String(adminRole?.id || res.roles[0].id),
        }));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : tr("Failed to load users"));
    } finally {
      setLoading(false);
    }
  }, [canManage, createForm.roleId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  if (!canManage) {
    return (
      <Card title={tr("Access Restricted")}>
        <p className="text-xs text-[#758195]">
          {tr("Ask a Super Admin to manage users and permissions.")}
        </p>
      </Card>
    );
  }

  const handleCreateUser = async (e: React.FormEvent) => {
    e.preventDefault();
    setCreateErr(null);
    setCreating(true);
    try {
      await api.post('/api/admin/users', {
        ...createForm,
        roleId: Number(createForm.roleId),
      });
      setCreateOpen(false);
      await loadData();
    } catch (err) {
      setCreateErr(err instanceof Error ? err.message : tr("Failed to create user"));
    } finally {
      setCreating(false);
    }
  };

  const toggleUserStatus = async (u: AdminUserRow) => {
    await api.patch(`/api/admin/users/${u.id}/status`, { isActive: !u.is_active });
    await loadData();
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetUserId) return;
    setResetErr(null);
    try {
      await api.post('/api/auth/reset-user-password', {
        userId: resetUserId,
        newPassword: newPass,
      });
      setResetUserId(null);
      setNewPass('');
    } catch (err) {
      setResetErr(err instanceof Error ? err.message : tr("Failed to reset password"));
    }
  };

  const saveAdminRolePerms = async () => {
    const adminRole = roles.find((r) => r.name === 'ADMIN');
    if (!adminRole) return;
    setSavingPerms(true);
    try {
      await api.put(`/api/admin/roles/${adminRole.id}/permissions`, {
        permissions: adminPermissions,
      });
      await loadData();
    } finally {
      setSavingPerms(false);
    }
  };

  if (loading) return <LoadingState label={tr("Loading administrator accounts...")} />;
  if (error) return <ErrorBanner message={error} onRetry={loadData} />;

  return (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-end empty:hidden gap-3">
        <Button size="sm" icon={<Plus className="w-4 h-4" />} onClick={() => setCreateOpen(true)}>
          {tr("Add Admin User")}
        </Button>
      </div>

      <DataTable
        rows={users}
        keyExtractor={(r) => r.id}
        columns={[
          { key: 'name', header: tr("Administrator"), render: (r) => <span className="font-semibold">{r.full_name}</span> },
          { key: 'user', header: tr("Username"), render: (r) => r.username },
          { key: 'email', header: tr("Email"), render: (r) => r.email },
          {
            key: 'role',
            header: tr("Role"),
            render: (r) => (
              <Badge tone={r.role_name === 'SUPER_ADMIN' || r.role_name === 'developer_admin' ? 'navy' : 'info'}>
                {r.role_display_name}
              </Badge>
            ),
          },
          { key: 'login', header: tr("Last Login"), render: (r) => r.last_login_at || tr("Never") },
          {
            key: 'status',
            header: tr("Status"),
            render: (r) => statusBadge(r.is_active ? 'ACTIVE' : 'INACTIVE'),
          },
          {
            key: 'actions',
            header: tr("Actions"),
            align: 'right',
            render: (r) => (
              <div className="inline-flex items-center gap-1.5">
                <Button
                  size="sm"
                  variant="ghost"
                  icon={<KeyRound className="w-3.5 h-3.5" />}
                  onClick={() => {
                    setResetUserId(r.id);
                    setNewPass('');
                    setResetErr(null);
                  }}
                >
                  {tr("Reset PW")}
                </Button>
                {r.id !== currentUser?.id && (
                  <Button size="sm" variant="secondary" onClick={() => toggleUserStatus(r)}>
                    {r.is_active ? tr("Deactivate") : tr("Activate")}
                  </Button>
                )}
              </div>
            ),
          },
        ]}
      />

      {/* Admin permissions */}
      <Card
        title={tr("Admin permissions")}
        subtitle={tr("Super Admins keep full access.")}
        action={
          <Button size="sm" loading={savingPerms} icon={<Shield className="w-3.5 h-3.5" />} onClick={saveAdminRolePerms}>
            {tr("Save permissions")}
          </Button>
        }
      >
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
          {ALL_PERMISSION_LABELS.map((perm) => {
            const checked = adminPermissions.includes(perm.key);
            return (
              <label
                key={perm.key}
                className="flex items-center gap-2 p-2.5 rounded-lg border border-[#E2E8F0] hover:bg-[#F8FAFC] cursor-pointer"
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={(e) => {
                    if (e.target.checked) {
                      setAdminPermissions((prev) => [...prev, perm.key]);
                    } else {
                      setAdminPermissions((prev) => prev.filter((p) => p !== perm.key));
                    }
                  }}
                />
                <span className="font-medium text-[#182230]">{perm.label}</span>
              </label>
            );
          })}
        </div>
      </Card>

      <Modal open={createOpen} onClose={() => setCreateOpen(false)} title={tr("Create Admin User")} size="sm">
        <form onSubmit={handleCreateUser} className="space-y-3.5">
          {createErr && <ErrorBanner message={createErr} />}
          <InputField label={tr("Full Name")} required value={createForm.fullName} onChange={(e) => setCreateForm({ ...createForm, fullName: e.target.value })} />
          <InputField label={tr("Username")} required value={createForm.username} onChange={(e) => setCreateForm({ ...createForm, username: e.target.value })} />
          <InputField label={tr("Email")} type="email" required value={createForm.email} onChange={(e) => setCreateForm({ ...createForm, email: e.target.value })} />
          <InputField label={tr("Password")} type="password" minLength={8} required value={createForm.password} onChange={(e) => setCreateForm({ ...createForm, password: e.target.value })} />
          <SelectField label={tr("Role")} value={createForm.roleId} onChange={(e) => setCreateForm({ ...createForm, roleId: e.target.value })}>
            {roles
              .filter((r) => r.name !== 'developer_admin')
              .map((r) => (
                <option key={r.id} value={r.id}>{r.display_name}</option>
              ))}
          </SelectField>
          <div className="flex flex-wrap justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setCreateOpen(false)}>{tr("Cancel")}</Button>
            <Button type="submit" loading={creating}>{tr("Create User")}</Button>
          </div>
        </form>
      </Modal>

      <Modal open={Boolean(resetUserId)} onClose={() => setResetUserId(null)} title={tr("Reset password")} size="sm">
        <form onSubmit={handleResetPassword} className="space-y-3.5">
          {resetErr && <ErrorBanner message={resetErr} />}
          <InputField label={tr("New Password")} type="password" minLength={8} required value={newPass} onChange={(e) => setNewPass(e.target.value)} />
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setResetUserId(null)}>{tr("Cancel")}</Button>
            <Button type="submit">{tr("Update Password")}</Button>
          </div>
        </form>
      </Modal>
    </div>
  );
}

// ==========================================
// 3. SETTINGS, CLIENT CONFIRMATIONS & AUDIT LOGS
// ==========================================
const approvalQuestions: Record<string, string> = {
  memberCountPerScheme: 'How many members in each scheme?',
  standardized1LRecipientRule: 'How is the ₹1 lakh recipient chosen?',
  companyReservedPayoutRecording: 'How are company payouts recorded?',
  month1PayoutRecipient: 'How is the fixed chit company month recorded?',
  winnerReceivesDividend: 'Does the winner receive a dividend?',
  previousWinners: 'Do past winners receive dividends?',
  dividendRoundingPolicy: 'How should dividends be rounded?',
  gstAndTaxTreatment: 'How should GST and commission tax be handled?',
  bidAndCommissionLimits: 'What are the bid and commission limits?',
  adminAccess: 'What can each administrator do?',
  missedAndLatePaymentRules: 'How are missed payments and late fees handled?',
  withdrawalMonthChanges: 'When can a withdrawal month change?',
  duplicateWithdrawals: 'Can two members withdraw in the same month?',
  repeatWinners: 'Can the same member win twice?',
};

interface SettingsPayload {
  company_name: string;
  company_logo_url: string | null;
  address: string;
  phone: string;
  email: string;
  date_format: 'DD-MM-YYYY' | 'DD/MM/YYYY' | 'YYYY-MM-DD' | 'DD-MMM-YYYY';
  receipt_prefix: string;
  receipt_footer_note: string;
  default_member_count: number;
  default_rounding_policy: 'FLOOR' | 'ROUND_HALF_UP' | 'CEIL';
  default_commission_bps: number;
  default_max_bid_bps: number;
  enforce_unique_fixed_withdrawal_month: number;
  winner_receives_dividend: number;
  allow_duplicate_bid_winners: number;
  allow_withdrawal_month_changes: number;
  gst_enabled: number;
  gst_rate_bps: number;
  late_fee_enabled: number;
  late_fee_description: string;
  kyc_require_before_chit_enrollment?: number;
  kyc_require_before_payout?: number;
  kyc_max_file_size_bytes?: number;
  client_confirmations_json: string;
}

interface AuditLogRow {
  id: number;
  username: string | null;
  action: string;
  entity_type: string;
  entity_id: string | null;
  details_json: string;
  created_at: string;
}

interface DemoResetPreview {
  context: {
    environment: string;
    databaseName: string;
    host: string;
    markerVerified: boolean;
    developerEmail: string;
  };
  counts: {
    customers: number;
    fixedGroups: number;
    fixedMemberships: number;
    fixedDues: number;
    bidGroups: number;
    bidMemberships: number;
    bidMonths: number;
    bidDues: number;
    payments: number;
    receipts: number;
    payouts: number;
    kycDocuments: number;
    kycAuditLogs: number;
    notifications: number;
    idempotencyKeys: number;
    localKycFiles: number;
    totalRecords: number;
  };
  alreadyEmpty: boolean;
}

export function SettingsPage({ onDemoStateChange }: { onDemoStateChange?: (hasDemo: boolean) => void }) {
  const { hasPermission, user } = useAuth();
  const isVerifiedDeveloper =
    Boolean(user) &&
    user!.email.trim().toLowerCase() === 'akshayahemraj28@gmail.com' &&
    user!.roleName === 'developer_admin' &&
    hasPermission('demo.reset');
  const language = useLanguage();
  const [tab, setTab] = useState<'company' | 'financial' | 'confirmations' | 'audit' | 'developer'>('company');
  const [settings, setSettings] = useState<SettingsPayload | null>(null);
  const [confirmations, setConfirmations] = useState<Record<string, { confirmed: boolean; note: string; decision?: string }>>({});
  const [auditLogs, setAuditLogs] = useState<AuditLogRow[]>([]);
  const [kycCategories, setKycCategories] = useState<KycDocumentCategory[]>([]);
  const [newCatCode, setNewCatCode] = useState('');
  const [newCatLabel, setNewCatLabel] = useState('');
  const [newCatRequired, setNewCatRequired] = useState(false);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Developer-Only Demo Reset & Full Workspace Reset modal state
  const [demoPreview, setDemoPreview] = useState<DemoResetPreview | null>(null);
  const [demoPreviewLoading, setDemoPreviewLoading] = useState(false);
  const [demoModalOpen, setDemoModalOpen] = useState(false);
  const [demoConfirmInput, setDemoConfirmInput] = useState('');
  const [demoResetting, setDemoResetting] = useState(false);
  const [demoResetError, setDemoResetError] = useState<string | null>(null);
  const [demoResetResult, setDemoResetResult] = useState<string | null>(null);

  const [workspacePreview, setWorkspacePreview] = useState<DemoResetPreview | null>(null);
  const [workspacePreviewLoading, setWorkspacePreviewLoading] = useState(false);
  const [workspaceModalOpen, setWorkspaceModalOpen] = useState(false);
  const [workspaceConfirmInput, setWorkspaceConfirmInput] = useState('');
  const [workspaceResetting, setWorkspaceResetting] = useState(false);
  const [workspaceResetError, setWorkspaceResetError] = useState<string | null>(null);
  const [workspaceResetResult, setWorkspaceResetResult] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const sRes = await api.get<{ settings: SettingsPayload }>('/api/admin/settings');
      setSettings(sRes.settings);
      const pending = Object.fromEntries(Object.keys(approvalQuestions).map((key) =>
        [key, { confirmed: false, note: '' }]));
      const rawParsed = JSON.parse(sRes.settings.client_confirmations_json || '{}') as Record<string, { confirmed: boolean; note: string; decision?: string }>;
      const filteredParsed = Object.fromEntries(Object.entries(rawParsed).filter(([k]) => !k.startsWith('__')));
      setConfirmations({ ...pending, ...filteredParsed });
      if (hasPermission('kyc.view')) {
        const kRes = await api.get<{ categories: KycDocumentCategory[] }>('/api/kyc/categories');
        setKycCategories(kRes.categories);
      }
      if (hasPermission('audit.view')) {
        const aRes = await api.get<{ logs: AuditLogRow[] }>('/api/admin/audit-logs');
        setAuditLogs(aRes.logs);
      }
      if (isVerifiedDeveloper) {
        try {
          const wRes = await api.get<DemoResetPreview>('/api/admin/workspace-reset/preview');
          setWorkspacePreview(wRes);
        } catch {
          setWorkspacePreview(null);
        }
        try {
          const pRes = await api.get<DemoResetPreview>('/api/admin/demo-reset/preview');
          setDemoPreview(pRes);
        } catch {
          setDemoPreview(null);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : tr("Failed to load settings"));
    } finally {
      setLoading(false);
    }
  }, [hasPermission, isVerifiedDeveloper]);

  const loadDemoPreviewCounts = async () => {
    if (!isVerifiedDeveloper) return;
    setDemoPreviewLoading(true);
    setDemoResetError(null);
    try {
      const res = await api.get<DemoResetPreview>('/api/admin/demo-reset/preview');
      setDemoPreview(res);
    } catch (err) {
      setDemoResetError(err instanceof Error ? err.message : tr('Unable to load preview counts.'));
    } finally {
      setDemoPreviewLoading(false);
    }
  };

  const handleOpenDemoResetModal = async () => {
    setDemoConfirmInput('');
    setDemoResetError(null);
    setDemoResetResult(null);
    setDemoModalOpen(true);
    await loadDemoPreviewCounts();
  };

  const handleExecuteDemoReset = async () => {
    if (!isVerifiedDeveloper || demoResetting) return;
    setDemoResetting(true);
    setDemoResetError(null);
    try {
      const res = await api.post<{ message: string; alreadyEmpty: boolean }>('/api/admin/demo-reset/execute', {
        confirmationPhrase: demoConfirmInput,
      });
      setDemoResetResult(res.message);
      setDemoConfirmInput('');
      setDemoModalOpen(false);
      onDemoStateChange?.(false);
      await loadAll();
    } catch (err) {
      setDemoResetError(err instanceof Error ? err.message : tr('Bulk deletion failed.'));
    } finally {
      setDemoResetting(false);
    }
  };

  const loadWorkspacePreviewCounts = async () => {
    if (!isVerifiedDeveloper) return;
    setWorkspacePreviewLoading(true);
    setWorkspaceResetError(null);
    try {
      const res = await api.get<DemoResetPreview>('/api/admin/workspace-reset/preview');
      setWorkspacePreview(res);
    } catch (err) {
      setWorkspaceResetError(err instanceof Error ? err.message : tr('Unable to load record counts.'));
    } finally {
      setWorkspacePreviewLoading(false);
    }
  };

  const handleOpenWorkspaceResetModal = async () => {
    setWorkspaceConfirmInput('');
    setWorkspaceResetError(null);
    setWorkspaceResetResult(null);
    setWorkspaceModalOpen(true);
    await loadWorkspacePreviewCounts();
  };

  const handleExecuteWorkspaceReset = async () => {
    if (!isVerifiedDeveloper || workspaceResetting) return;
    setWorkspaceResetting(true);
    setWorkspaceResetError(null);
    try {
      const res = await api.post<{ message: string; alreadyEmpty: boolean }>('/api/admin/workspace-reset/execute', {
        confirmationPhrase: workspaceConfirmInput,
      });
      setWorkspaceResetResult(res.message);
      setWorkspaceConfirmInput('');
      setWorkspaceModalOpen(false);
      onDemoStateChange?.(false);
      await loadAll();
    } catch (err) {
      setWorkspaceResetError(err instanceof Error ? err.message : tr('Bulk deletion failed.'));
    } finally {
      setWorkspaceResetting(false);
    }
  };

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!settings) return;
    setSaving(true);
    setSavedNotice(null);
    setError(null);
    try {
      await api.put('/api/admin/settings', {
        companyName: settings.company_name,
        companyLogoUrl: settings.company_logo_url,
        address: settings.address,
        phone: settings.phone,
        email: settings.email,
        dateFormat: settings.date_format,
        receiptPrefix: settings.receipt_prefix,
        receiptFooterNote: settings.receipt_footer_note,
        defaultMemberCount: Number(settings.default_member_count),
        defaultRoundingPolicy: settings.default_rounding_policy,
        defaultCommissionBps: Number(settings.default_commission_bps),
        defaultMaxBidBps: Number(settings.default_max_bid_bps),
        enforceUniqueFixedWithdrawalMonth: Boolean(settings.enforce_unique_fixed_withdrawal_month),
        winnerReceivesDividend: Boolean(settings.winner_receives_dividend),
        allowDuplicateBidWinners: Boolean(settings.allow_duplicate_bid_winners),
        allowWithdrawalMonthChanges: Boolean(settings.allow_withdrawal_month_changes),
        gstEnabled: Boolean(settings.gst_enabled),
        gstRateBps: Number(settings.gst_rate_bps),
        lateFeeEnabled: Boolean(settings.late_fee_enabled),
        lateFeeDescription: settings.late_fee_description,
        kycRequireBeforeChitEnrollment: Boolean(settings.kyc_require_before_chit_enrollment),
        kycRequireBeforePayout: Boolean(settings.kyc_require_before_payout),
        kycMaxFileSizeBytes: Number(settings.kyc_max_file_size_bytes || 2097152),
        clientConfirmationsJson: JSON.stringify(confirmations),
      });
      setSavedNotice(tr("Settings saved. Past records are unchanged."));
    } catch (err) {
      setError(err instanceof Error ? err.message : tr("Failed to save settings"));
    } finally {
      setSaving(false);
    }
  };

  if (loading || !settings) return <LoadingState label={tr("Loading settings...")} />;

  const canEdit = hasPermission('settings.manage');

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <label className="flex items-center gap-3 text-sm font-semibold">
          Language / மொழி
          <select className="rounded-lg border border-slate-300 bg-white px-3 py-2" value={language}
            onChange={e => changeLanguage(e.target.value)}>
            <option value="en">English</option><option value="ta">தமிழ்</option>
          </select>
        </label>
      </div>

      {error && <ErrorBanner message={error} />}
      {savedNotice && (
        <div className="p-3 rounded-lg bg-[#16865C]/10 border border-[#16865C]/25 text-xs text-[#16865C] font-medium">
          {savedNotice}
        </div>
      )}

      <Card noPadding>
        <div className="px-4 pt-2">
          <Tabs
            active={tab}
            onChange={setTab}
            tabs={[
              { id: 'company', label: tr("Company & Receipts") },
              { id: 'financial', label: tr("Financial & Chit Rules") },
              { id: 'confirmations', label: tr("Client approvals") },
              ...(hasPermission('audit.view')
                ? [{ id: 'audit' as const, label: tr("Audit Logs"), count: auditLogs.length }]
                : []),
              ...(isVerifiedDeveloper
                ? [{ id: 'developer' as const, label: tr("Developer Tools") }]
                : []),
            ]}
          />
        </div>

        <form onSubmit={handleSave} className="p-5 space-y-5">
          {tab === 'company' && (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <InputField
                label={tr("Company Name")}
                required
                disabled={!canEdit}
                value={settings.company_name}
                onChange={(e) => setSettings({ ...settings, company_name: e.target.value })}
              />
              <InputField
                label={tr("Company Logo URL (Optional)")}
                disabled={!canEdit}
                value={settings.company_logo_url || ''}
                onChange={(e) => setSettings({ ...settings, company_logo_url: e.target.value })}
                placeholder="https://... or data:image/..."
              />
              <InputField
                label={tr("Phone")}
                required
                disabled={!canEdit}
                value={settings.phone}
                onChange={(e) => setSettings({ ...settings, phone: e.target.value })}
              />
              <InputField
                label={tr("Email")}
                type="email"
                required
                disabled={!canEdit}
                value={settings.email}
                onChange={(e) => setSettings({ ...settings, email: e.target.value })}
              />
              <InputField
                label={tr("Address")}
                required
                disabled={!canEdit}
                className="md:col-span-2"
                value={settings.address}
                onChange={(e) => setSettings({ ...settings, address: e.target.value })}
              />
              <SelectField
                label={tr("Date Format")}
                disabled={!canEdit}
                value={settings.date_format}
                onChange={(e) => setSettings({ ...settings, date_format: e.target.value as SettingsPayload['date_format'] })}
              >
                <option value="DD-MM-YYYY">DD-MM-YYYY</option>
                <option value="DD/MM/YYYY">DD/MM/YYYY</option>
                <option value="YYYY-MM-DD">YYYY-MM-DD</option>
                <option value="DD-MMM-YYYY">DD-MMM-YYYY</option>
              </SelectField>
              <InputField
                label={tr("Receipt Prefix")}
                required
                disabled={!canEdit}
                value={settings.receipt_prefix}
                onChange={(e) => setSettings({ ...settings, receipt_prefix: e.target.value })}
              />
              <InputField
                label={tr("Receipt Footer Note")}
                disabled={!canEdit}
                className="md:col-span-2"
                value={settings.receipt_footer_note}
                onChange={(e) => setSettings({ ...settings, receipt_footer_note: e.target.value })}
              />
            </div>
          )}

          {tab === 'financial' && (
            <div className="space-y-4">
              <div className="p-3 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] text-xs text-[#475569]">
                {tr("Changes apply to new groups and future calculations only.")}
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <InputField
                  label={tr("Members per bid group")}
                  type="number"
                  min="2"
                  max="100"
                  disabled={!canEdit}
                  value={settings.default_member_count}
                  onChange={(e) => setSettings({ ...settings, default_member_count: Number(e.target.value) })}
                />
                <SelectField
                  label={tr("Dividend rounding")}
                  disabled={!canEdit}
                  value={settings.default_rounding_policy}
                  onChange={(e) => setSettings({ ...settings, default_rounding_policy: e.target.value as SettingsPayload['default_rounding_policy'] })}
                >
                  <option value="FLOOR">{tr("Round down")}</option>
                  <option value="ROUND_HALF_UP">{tr("Round to nearest paise")}</option>
                  <option value="CEIL">{tr("Round up")}</option>
                </SelectField>
                <InputField
                  label={tr("Default Commission (Basis Points: 300 = 3%)")}
                  type="number"
                  disabled={!canEdit}
                  value={settings.default_commission_bps}
                  onChange={(e) => setSettings({ ...settings, default_commission_bps: Number(e.target.value) })}
                />
                <InputField
                  label={tr("Default Max Bid Limit (Basis Points: 4500 = 45%)")}
                  type="number"
                  disabled={!canEdit}
                  value={settings.default_max_bid_bps}
                  onChange={(e) => setSettings({ ...settings, default_max_bid_bps: Number(e.target.value) })}
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs pt-2">
                <label className="flex items-center gap-2 text-slate-600">
                  <input
                    type="checkbox"
                    disabled={!canEdit}
                    checked={Boolean(settings.allow_withdrawal_month_changes)}
                    onChange={(e) => setSettings({ ...settings, allow_withdrawal_month_changes: e.target.checked ? 1 : 0 })}
                  />
                  {tr("Allow admin to assign & edit withdrawal months anytime")}
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    disabled={!canEdit}
                    checked={Boolean(settings.winner_receives_dividend)}
                    onChange={(e) => setSettings({ ...settings, winner_receives_dividend: e.target.checked ? 1 : 0 })}
                  />
                  {tr("Include winners in monthly dividends")}
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    disabled={!canEdit}
                    checked={Boolean(settings.gst_enabled)}
                    onChange={(e) => setSettings({ ...settings, gst_enabled: e.target.checked ? 1 : 0 })}
                  />
                  {tr("GST on commission (approval pending)")}
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    disabled={!canEdit}
                    checked={Boolean(settings.late_fee_enabled)}
                    onChange={(e) => setSettings({ ...settings, late_fee_enabled: e.target.checked ? 1 : 0 })}
                  />
                  {tr("Late fees (approval pending)")}
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    disabled={!canEdit}
                    checked={Boolean(settings.kyc_require_before_chit_enrollment)}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        kyc_require_before_chit_enrollment: e.target.checked ? 1 : 0,
                      })
                    }
                  />
                  {tr("Require KYC approval before enrollment")}
                </label>
                <label className="flex items-center gap-2">
                  <input
                    type="checkbox"
                    disabled={!canEdit}
                    checked={Boolean(settings.kyc_require_before_payout)}
                    onChange={(e) =>
                      setSettings({
                        ...settings,
                        kyc_require_before_payout: e.target.checked ? 1 : 0,
                      })
                    }
                  />
                  {tr("Require KYC approval before payout")}
                </label>
              </div>

              {/* KYC documents */}
              {kycCategories.length > 0 && (
                <div className="pt-4 border-t border-[#E2E8F0] space-y-3">
                  <div>
                    <h4 className="text-xs font-bold text-[#14243A] uppercase tracking-wider">
                      {tr("KYC documents")}
                    </h4>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                    {kycCategories.map((cat) => (
                      <div
                        key={cat.id}
                        className="p-2.5 rounded-lg border border-[#E2E8F0] flex items-center justify-between gap-2 bg-[#F8FAFC]"
                      >
                        <div>
                          <div className="font-semibold text-[#182230]">{tr(cat.label)}</div>
                          <div className="text-[10px] text-[#758195]">{cat.code}</div>
                        </div>
                        <div className="flex flex-wrap items-center gap-2">
                          <label className="inline-flex items-center gap-1 cursor-pointer">
                            <input
                              type="checkbox"
                              disabled={!canEdit}
                              checked={cat.isMandatoryByDefault}
                              onChange={async (e) => {
                                const res = await api.patch<{ categories: KycDocumentCategory[] }>(
                                  `/api/kyc/categories/${cat.id}`,
                                  { isMandatoryByDefault: e.target.checked },
                                );
                                setKycCategories(res.categories);
                              }}
                            />
                            <span>{tr("Req")}</span>
                          </label>
                          <label className="inline-flex items-center gap-1 cursor-pointer">
                            <input
                              type="checkbox"
                              disabled={!canEdit}
                              checked={cat.isActive}
                              onChange={async (e) => {
                                const res = await api.patch<{ categories: KycDocumentCategory[] }>(
                                  `/api/kyc/categories/${cat.id}`,
                                  { isActive: e.target.checked },
                                );
                                setKycCategories(res.categories);
                              }}
                            />
                            <span>{tr("Active")}</span>
                          </label>
                        </div>
                      </div>
                    ))}
                  </div>
                  {canEdit && (
                    <div className="flex flex-wrap items-end gap-2 pt-1">
                      <InputField
                        label={tr("New Category Code")}
                        value={newCatCode}
                        onChange={(e) => setNewCatCode(e.target.value.toUpperCase())}
                        placeholder="e.g. RATION_CARD"
                        className="w-full sm:w-44"
                      />
                      <InputField
                        label={tr("Display Label")}
                        value={newCatLabel}
                        onChange={(e) => setNewCatLabel(e.target.value)}
                        placeholder={tr("e.g. Ration Card")}
                        className="w-full sm:w-56"
                      />
                      <label className="flex items-center gap-1.5 text-xs pb-2.5">
                        <input
                          type="checkbox"
                          checked={newCatRequired}
                          onChange={(e) => setNewCatRequired(e.target.checked)}
                        />
                        {tr("Mandatory")}
                      </label>
                      <Button
                        type="button"
                        size="sm"
                        variant="secondary"
                        className="mb-0.5"
                        disabled={!newCatCode.trim() || !newCatLabel.trim()}
                        onClick={async () => {
                          try {
                            const res = await api.post<{ categories: KycDocumentCategory[] }>(
                              '/api/kyc/categories',
                              {
                                code: newCatCode.trim().toUpperCase(),
                                label: newCatLabel.trim(),
                                isMandatoryByDefault: newCatRequired,
                              },
                            );
                            setKycCategories(res.categories);
                            setNewCatCode('');
                            setNewCatLabel('');
                            setNewCatRequired(false);
                          } catch (err) {
                            setError(err instanceof Error ? err.message : tr("Failed to add category"));
                          }
                        }}
                      >
                        {tr("Add Category")}
                      </Button>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {tab === 'confirmations' && (
            <div className="space-y-3">
              <div className="space-y-2.5">
                <p className="text-sm text-slate-600">
                  {Object.values(confirmations).filter((item) => !item.confirmed).length} {tr("pending · Record decisions here. Apply rule changes separately.")}
                </p>
                {Object.entries(confirmations).map(([key, item]) => (
                  <div key={key} className="p-3 rounded-lg border border-[#E2E8F0] flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                    <div className="flex-1">
                      <InputField label={tr(approvalQuestions[key] ?? key)}
                        disabled={!canEdit} placeholder={tr("Client decision, name and date")}
                        value={item.decision ?? ''}
                        onChange={(e) => {
                          const decision = e.target.value;
                          setConfirmations((prev) => ({ ...prev, [key]: { ...prev[key], decision, confirmed: false } }));
                        }} />
                      {item.confirmed && !item.decision && <div className="mt-1 text-slate-600">{item.note}</div>}
                    </div>
                    <label className="inline-flex items-center gap-2 shrink-0 cursor-pointer">
                      <input
                        type="checkbox"
                        disabled={!canEdit || (!item.confirmed && !item.decision?.trim())}
                        checked={item.confirmed}
                        onChange={(e) =>
                          setConfirmations((prev) => ({
                            ...prev,
                            [key]: { ...prev[key], confirmed: e.target.checked },
                          }))
                        }
                      />
                      <Badge tone={item.confirmed ? 'success' : 'warning'}>
                        {item.confirmed ? tr("Client Confirmed") : tr("Awaiting Client")}
                      </Badge>
                    </label>
                  </div>
                ))}
              </div>
            </div>
          )}

          {tab === 'audit' && (
            <DataTable
              rows={auditLogs}
              keyExtractor={(r) => r.id}
              columns={[
                { key: 'time', header: tr("Timestamp"), render: (r) => formatDateTimeDDMMYYYY(r.created_at) },
                { key: 'user', header: tr("User"), render: (r) => r.username || 'SYSTEM' },
                { key: 'action', header: tr("Action"), render: (r) => <Badge tone="navy">{r.action}</Badge> },
                { key: 'entity', header: tr("Entity"), render: (r) => `${r.entity_type}${r.entity_id ? ` #${r.entity_id}` : ''}` },
                {
                  key: 'details',
                  header: tr("Details"),
                  render: (r) => (
                    <span className="text-[11px] text-[#758195] max-w-xs truncate block">
                      {r.details_json}
                    </span>
                  ),
                },
              ]}
            />
          )}

          {tab === 'developer' && isVerifiedDeveloper && (
            <div className="space-y-4">
              {workspaceResetResult && (
                <div className="p-3.5 rounded-lg bg-[#16865C]/10 border border-[#16865C]/30 text-xs text-[#106344] font-semibold">
                  {workspaceResetResult}
                </div>
              )}
              {workspaceResetError && !workspaceModalOpen && <ErrorBanner message={workspaceResetError} />}

              <div className="p-4 rounded-lg border border-[#FECACA] bg-[#FEF2F2]/60 space-y-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="space-y-1">
                    <h4 className="text-sm font-bold text-[#991B1B] flex items-center gap-2">
                      <DatabaseZap className="w-4 h-4" />
                      <span>{tr('Developer Bulk Data Reset')}</span>
                    </h4>
                    <p className="text-xs text-[#7F1D1D] max-w-2xl">
                      {tr('Exclusive developer control (akshayahemraj28@gmail.com) to clear all customers, chit groups, memberships, payments, receipts, payouts, and KYC documents while preserving administrator accounts, company settings, chit schemes, and audit logs.')}
                    </p>
                  </div>
                  <Button
                    type="button"
                    variant="danger"
                    icon={<Trash2 className="w-4 h-4" />}
                    onClick={() => void handleOpenWorkspaceResetModal()}
                  >
                    Delete All Data
                  </Button>
                </div>

                {workspacePreview && (
                  <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-5 gap-2.5 pt-2 text-xs">
                    <div className="p-2.5 rounded bg-white border border-[#E2E8F0]">
                      <div className="text-[#758195]">Database</div>
                      <div className="font-bold text-[#14243A] mt-0.5">{workspacePreview.context.databaseName}</div>
                    </div>
                    <div className="p-2.5 rounded bg-white border border-[#E2E8F0]">
                      <div className="text-[#758195]">Customers</div>
                      <div className="font-bold text-[#182230] mt-0.5">{workspacePreview.counts.customers}</div>
                    </div>
                    <div className="p-2.5 rounded bg-white border border-[#E2E8F0]">
                      <div className="text-[#758195]">Fixed / Bid Groups</div>
                      <div className="font-bold text-[#182230] mt-0.5">
                        {workspacePreview.counts.fixedGroups} / {workspacePreview.counts.bidGroups}
                      </div>
                    </div>
                    <div className="p-2.5 rounded bg-white border border-[#E2E8F0]">
                      <div className="text-[#758195]">Payments / Receipts</div>
                      <div className="font-bold text-[#182230] mt-0.5">
                        {workspacePreview.counts.payments} / {workspacePreview.counts.receipts}
                      </div>
                    </div>
                    <div className="p-2.5 rounded bg-white border border-[#E2E8F0]">
                      <div className="text-[#758195]">Total Removable</div>
                      <div className="font-bold text-[#991B1B] mt-0.5">{workspacePreview.counts.totalRecords}</div>
                    </div>
                  </div>
                )}
              </div>

              {demoPreview && (
                <>
                  {demoResetResult && (
                    <div className="p-3.5 rounded-lg bg-[#16865C]/10 border border-[#16865C]/30 text-xs text-[#106344] font-semibold">
                      {demoResetResult}
                    </div>
                  )}
                  {demoResetError && !demoModalOpen && <ErrorBanner message={demoResetError} />}

                  <div className="p-4 rounded-lg border border-[#FECACA] bg-[#FEF2F2]/60 space-y-3">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div className="space-y-1">
                        <h4 className="text-sm font-bold text-[#991B1B] flex items-center gap-2">
                          <DatabaseZap className="w-4 h-4" />
                          <span>{tr('Isolated Environment Data Reset')}</span>
                        </h4>
                        <p className="text-xs text-[#7F1D1D] max-w-2xl">
                          {tr('Exclusive developer control for resetting isolated demonstration records. Administrator accounts, settings, reference schemes, audit logs, and production Supabase data remain completely untouched.')}
                        </p>
                      </div>
                      <Button
                        type="button"
                        variant="danger"
                        icon={<Trash2 className="w-4 h-4" />}
                        onClick={() => void handleOpenDemoResetModal()}
                      >
                        Delete All Demo Data
                      </Button>
                    </div>
                  </div>
                </>
              )}
            </div>
          )}

          {tab !== 'audit' && tab !== 'developer' && canEdit && (
            <div className="flex justify-end pt-2 border-t border-[#E2E8F0]">
              <Button type="submit" loading={saving}>
                {tab === 'confirmations' ? tr("Save decisions") : tr("Save settings")}
              </Button>
            </div>
          )}
        </form>
      </Card>

      <Modal
        open={workspaceModalOpen && isVerifiedDeveloper}
        onClose={() => { if (!workspaceResetting) setWorkspaceModalOpen(false); }}
        title="Delete all application data?"
        size="md"
      >
        <div className="space-y-4 text-xs">
          <div className="p-3 rounded-lg bg-[#FEF2F2] border border-[#FECACA] text-[#7F1D1D] flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-[#DC2626]" />
            <p>
              This action permanently deletes all customers, Fixed and Bid Chit groups, memberships, dues, payments, receipts, payouts, and uploaded KYC documents. Administrator accounts, settings, and chit schemes are preserved.
            </p>
          </div>

          {workspaceResetError && <ErrorBanner message={workspaceResetError} />}

          {workspacePreviewLoading ? (
            <LoadingState label="Inspecting live database record counts..." />
          ) : workspacePreview ? (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#475569] font-semibold">
                <span>Target Database: {workspacePreview.context.databaseName} ({workspacePreview.context.environment})</span>
                <span>Total Records: {workspacePreview.counts.totalRecords}</span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 p-3 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0]">
                <div>Customers: <strong>{workspacePreview.counts.customers}</strong></div>
                <div>Fixed Groups: <strong>{workspacePreview.counts.fixedGroups}</strong></div>
                <div>Fixed Memberships: <strong>{workspacePreview.counts.fixedMemberships}</strong></div>
                <div>Bid Groups: <strong>{workspacePreview.counts.bidGroups}</strong></div>
                <div>Bid Memberships: <strong>{workspacePreview.counts.bidMemberships}</strong></div>
                <div>Payments: <strong>{workspacePreview.counts.payments}</strong></div>
                <div>Receipts: <strong>{workspacePreview.counts.receipts}</strong></div>
                <div>Payouts: <strong>{workspacePreview.counts.payouts}</strong></div>
                <div>KYC Documents: <strong>{workspacePreview.counts.kycDocuments}</strong></div>
              </div>
            </div>
          ) : null}

          <InputField
            label="Type DELETE ALL DATA to confirm"
            value={workspaceConfirmInput}
            onChange={(e) => setWorkspaceConfirmInput(e.target.value)}
            placeholder="DELETE ALL DATA"
            disabled={workspaceResetting}
          />

          <div className="flex flex-wrap justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="secondary"
              disabled={workspaceResetting}
              onClick={() => setWorkspaceModalOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="danger"
              loading={workspaceResetting}
              disabled={workspaceConfirmInput !== 'DELETE ALL DATA' || workspaceResetting}
              icon={<Trash2 className="w-3.5 h-3.5" />}
              onClick={() => void handleExecuteWorkspaceReset()}
            >
              Delete All Data
            </Button>
          </div>
        </div>
      </Modal>

      <Modal
        open={demoModalOpen && isVerifiedDeveloper}
        onClose={() => { if (!demoResetting) setDemoModalOpen(false); }}
        title="Delete all demonstration data?"
        size="md"
      >
        <div className="space-y-4 text-xs">
          <div className="p-3 rounded-lg bg-[#FEF2F2] border border-[#FECACA] text-[#7F1D1D] flex items-start gap-2.5">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-[#DC2626]" />
            <p>
              This action permanently deletes the demonstration customers, memberships, groups, payments, receipts, payouts and related demonstration records from the isolated demonstration environment. Administrator accounts and application settings will be preserved.
            </p>
          </div>

          {demoResetError && <ErrorBanner message={demoResetError} />}

          {demoPreviewLoading ? (
            <LoadingState label="Inspecting live demonstration record counts..." />
          ) : demoPreview ? (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#475569] font-semibold">
                <span>Target Database: {demoPreview.context.databaseName} ({demoPreview.context.environment})</span>
                <span>Total Records: {demoPreview.counts.totalRecords}</span>
              </div>
              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 p-3 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0]">
                <div>Customers: <strong>{demoPreview.counts.customers}</strong></div>
                <div>Fixed Groups: <strong>{demoPreview.counts.fixedGroups}</strong></div>
                <div>Fixed Memberships: <strong>{demoPreview.counts.fixedMemberships}</strong></div>
                <div>Bid Groups: <strong>{demoPreview.counts.bidGroups}</strong></div>
                <div>Bid Memberships: <strong>{demoPreview.counts.bidMemberships}</strong></div>
                <div>Payments: <strong>{demoPreview.counts.payments}</strong></div>
                <div>Receipts: <strong>{demoPreview.counts.receipts}</strong></div>
                <div>Payouts: <strong>{demoPreview.counts.payouts}</strong></div>
                <div>Demo KYC Files: <strong>{demoPreview.counts.localKycFiles}</strong></div>
              </div>
            </div>
          ) : null}

          <InputField
            label="Type DELETE ALL DEMO DATA to confirm"
            value={demoConfirmInput}
            onChange={(e) => setDemoConfirmInput(e.target.value)}
            placeholder="DELETE ALL DEMO DATA"
            disabled={demoResetting}
          />

          <div className="flex flex-wrap justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="secondary"
              disabled={demoResetting}
              onClick={() => setDemoModalOpen(false)}
            >
              Cancel
            </Button>
            <Button
              type="button"
              variant="danger"
              loading={demoResetting}
              disabled={demoConfirmInput !== 'DELETE ALL DEMO DATA' || demoResetting}
              icon={<Trash2 className="w-3.5 h-3.5" />}
              onClick={() => void handleExecuteDemoReset()}
            >
              Delete All Demo Data
            </Button>
          </div>
        </div>
      </Modal>
    </div>
  );
}
