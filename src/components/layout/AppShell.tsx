import { t as tr } from '@/lib/language';
import React, { useCallback, useEffect, useState } from 'react';
import {
  Bell,
  Calendar,
  Check,
  CheckCheck,
  FileText,
  Layers,
  LayoutDashboard,
  LogOut,
  Menu,
  PanelLeftClose,
  PanelLeftOpen,
  RefreshCw,
  Search,
  Settings,
  ShieldCheck,
  TrendingUp,
  UserCog,
  Users,
  X,
} from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { api } from '@/lib/api';
import { formatINR } from '@shared/money';
import { getInstallmentReceipt } from '@/lib/installmentReceipt';
import { downloadBillReceiptImage } from '@/lib/billImageGenerator';

export type NavRoute =
  | 'dashboard'
  | 'customers'
  | 'fixed-chit'
  | 'bid-chit'
  | 'users'
  | 'settings';

export const NAV_ITEMS: Array<{
  id: NavRoute;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'dashboard', get label() { return tr("Dashboard"); }, icon: LayoutDashboard },
  { id: 'customers', get label() { return tr("Customers"); }, icon: Users },
  { id: 'fixed-chit', get label() { return tr("Fixed Chit"); }, icon: Layers },
  { id: 'bid-chit', get label() { return tr("Bid Chit"); }, icon: TrendingUp },
  { id: 'users', get label() { return tr("Users"); }, icon: UserCog },
  { id: 'settings', get label() { return tr("Settings"); }, icon: Settings },
];

interface SearchResults {
  customers: Array<{ id: number; customer_code: string; full_name: string; mobile: string }>;
  groups: Array<{ id: number; group_code: string; group_name: string; category: string }>;
  receipts: Array<{ id: number; customer_id?: number; receipt_number: string; amount_paise: number; customer_name: string }>;
}

interface NotificationItem {
  id: number;
  type: string;
  title: string;
  message: string;
  severity: 'INFO' | 'WARNING' | 'SUCCESS' | 'DANGER';
  is_read: number;
  created_at: string;
}

export function AppShell({
  activeRoute,
  breadcrumbExtra,
  onNavigate,
  onSelectCustomer,
  hasDemoData,
  children,
}: {
  activeRoute: NavRoute;
  breadcrumbExtra?: string;
  onNavigate: (route: NavRoute) => void;
  onSelectCustomer?: (customerId: number) => void;
  hasDemoData?: boolean;
  children: React.ReactNode;
}) {
  const { user, hasPermission, isDevPreview, logout } = useAuth();
  const [collapsed, setCollapsed] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [notifOpen, setNotifOpen] = useState(false);
  const [notifScanning, setNotifScanning] = useState(false);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [searchResults, setSearchResults] = useState<SearchResults | null>(null);
  const [mobileSearchOpen, setMobileSearchOpen] = useState(false);

  const loadNotifications = useCallback(async () => {
    try {
      const res = await api.get<{ notifications: NotificationItem[]; unreadCount: number }>(
        '/api/admin/notifications',
      );
      setNotifications(res.notifications || []);
      setUnreadCount(res.unreadCount ?? 0);
    } catch {
      // Preserve UI state if notification fetch fails transiently
    }
  }, []);

  useEffect(() => {
    void loadNotifications();
  }, [activeRoute, loadNotifications]);

  const handleMarkNotificationRead = async (id: number) => {
    try {
      await api.patch(`/api/admin/notifications/${id}/read`);
      await loadNotifications();
    } catch {
      // Ignore transient errors
    }
  };

  const handleMarkAllNotificationsRead = async () => {
    try {
      await api.post('/api/admin/notifications/read-all');
      await loadNotifications();
    } catch {
      // Ignore transient errors
    }
  };

  const handleScanOverdueReminders = async () => {
    setNotifScanning(true);
    try {
      await api.post('/api/admin/notifications/generate-reminders');
      await loadNotifications();
    } finally {
      setNotifScanning(false);
    }
  };

  const handleSearchReceiptClick = async (receiptId: number, customerId?: number) => {
    setSearchTerm('');
    setSearchResults(null);
    try {
      await downloadBillReceiptImage(await getInstallmentReceipt(receiptId, {}));
    } catch {
      if (customerId && onSelectCustomer) {
        onSelectCustomer(customerId);
      } else {
        onNavigate('customers');
      }
    }
  };

  useEffect(() => {
    if (searchTerm.trim().length < 2) {
      setSearchResults(null);
      return;
    }
    const timer = setTimeout(() => {
      api
        .get<SearchResults>(`/api/search?q=${encodeURIComponent(searchTerm.trim())}`)
        .then(setSearchResults)
        .catch(() => setSearchResults(null));
    }, 200);
    return () => clearTimeout(timer);
  }, [searchTerm]);

  const activeNav = NAV_ITEMS.find((n) => n.id === activeRoute) || NAV_ITEMS[0];
  const todayFormatted = new Date().toLocaleDateString('en-IN', {
    weekday: 'short',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
  });

  const SidebarContent = ({ isMobile = false }: { isMobile?: boolean }) => (
    <div className="flex flex-col h-full bg-[#14243A] text-white select-none">
      {/* Brand */}
      <div className="h-16 px-4 border-b border-white/10 flex items-center justify-between shrink-0">
        <div className="flex items-center gap-2.5 overflow-hidden">
          <div className="w-8 h-8 rounded-lg bg-[#3676B8] flex items-center justify-center shrink-0 font-bold text-sm">
            CF
          </div>
          {(!collapsed || isMobile) && (
            <div className="truncate">
              <div className="text-sm font-bold tracking-tight">ChitFlow Pro</div>
            </div>
          )}
        </div>
        {isMobile ? (
          <button
            aria-label={tr("Close menu")}
            onClick={() => setMobileOpen(false)}
            className="p-2 text-white/70 hover:text-white cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        ) : (
          <button
            onClick={() => setCollapsed((c) => !c)}
            title={collapsed ? tr("Expand sidebar") : tr("Collapse sidebar")}
            className="p-1.5 rounded-md text-white/70 hover:text-white hover:bg-white/10 transition-colors cursor-pointer"
          >
            {collapsed ? (
              <PanelLeftOpen className="w-4 h-4" />
            ) : (
              <PanelLeftClose className="w-4 h-4" />
            )}
          </button>
        )}
      </div>

      {/* Nav Links */}
      <nav className="flex-1 py-3 px-2.5 space-y-1 overflow-y-auto">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const isActive = item.id === activeRoute;
          return (
            <button
              key={item.id}
              onClick={() => {
                onNavigate(item.id);
                if (isMobile) setMobileOpen(false);
              }}
              aria-label={item.label}
              aria-current={activeRoute === item.id ? 'page' : undefined}
              title={collapsed && !isMobile ? item.label : undefined}
              className={`group relative w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-xs font-medium transition-all duration-150 cursor-pointer ${
                isActive
                  ? 'bg-[#244A73] text-white shadow-xs'
                  : 'text-white/75 hover:bg-white/8 hover:text-white'
              }`}
            >
              <Icon className={`w-4 h-4 shrink-0 ${isActive ? 'text-[#7AB8FF]' : ''}`} />
              {(!collapsed || isMobile) && <span className="truncate">{item.label}</span>}
              {collapsed && !isMobile && (
                <span className="pointer-events-none opacity-0 group-hover:opacity-100 transition-opacity absolute left-full ml-2 px-2 py-1 rounded bg-[#0F1B2C] text-white text-[11px] whitespace-nowrap z-50 shadow-lg border border-white/10">
                  {item.label}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Role Footer */}
      {(!collapsed || isMobile) && user && (
        <div className="p-3 border-t border-white/10 space-y-2.5 text-[11px] text-white/70">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-[#7AB8FF] shrink-0" />
            <div className="truncate">
              <div className="font-semibold text-white truncate">{user.fullName}</div>
              <div className="text-[10px] text-white/60 truncate">{user.roleDisplayName}</div>
            </div>
          </div>
          {isMobile && (
            <button
              type="button"
              onClick={() => {
                setMobileOpen(false);
                void logout();
              }}
              className="w-full min-h-11 px-3 py-2 rounded-lg bg-white/10 hover:bg-[#D94B4B] text-white text-xs font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer"
            >
              <LogOut className="w-4 h-4 shrink-0" />
              <span>{isDevPreview ? tr("Exit preview") : tr("Sign Out")}</span>
            </button>
          )}
        </div>
      )}
    </div>
  );

  return (
    <div className="min-h-screen flex bg-[#F4F6F9]">
      {/* Desktop Sidebar */}
      <aside
        className={`hidden lg:block shrink-0 transition-all duration-200 no-print ${
          collapsed ? 'w-[68px]' : 'w-60'
        }`}
      >
        <div className="sticky top-0 h-screen">
          <SidebarContent />
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex no-print" role="dialog" aria-modal="true" aria-label={tr("Navigation Menu")}>
          <div className="w-64 max-w-[82vw] h-full shadow-2xl">
            <SidebarContent isMobile />
          </div>
          <div className="flex-1 bg-black/45" onClick={() => setMobileOpen(false)} />
        </div>
      )}

      {/* Main Column */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Header */}
        <header className="h-16 bg-white border-b border-[#E2E8F0] px-3 sm:px-4 lg:px-6 flex items-center justify-between gap-2 sm:gap-4 sticky top-0 z-30 no-print">
          <div className="flex items-center gap-2 sm:gap-3 min-w-0">
            <button
              type="button"
              aria-label={tr("Open menu")}
              onClick={() => setMobileOpen(true)}
              className="lg:hidden min-h-11 min-w-11 flex items-center justify-center rounded-lg text-[#182230] hover:bg-[#F1F5F9] cursor-pointer shrink-0"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="min-w-0">
              {breadcrumbExtra && <div className="truncate text-xs text-[#475569]">{breadcrumbExtra}</div>}
              <div className="flex items-center gap-2">
                <h1 className="text-sm sm:text-base font-bold text-[#182230] truncate">{activeNav.label}</h1>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-3 shrink-0">
            {/* Admin Dashboard Quick Button */}
            <button
              type="button"
              onClick={() => onNavigate('dashboard')}
              title={tr("Dashboard")} aria-label={tr("Dashboard")}
              className="inline-flex items-center justify-center gap-1.5 min-h-11 min-w-11 sm:min-h-9 sm:min-w-9 lg:min-w-0 px-2.5 lg:px-3 py-1.5 rounded-lg bg-[#14243A] hover:bg-[#244A73] text-white text-xs font-semibold transition-colors cursor-pointer shrink-0"
            >
              <LayoutDashboard className="w-4 h-4 sm:w-3.5 sm:h-3.5 text-[#7AB8FF] shrink-0" />
              <span className="hidden lg:inline">{tr("Dashboard")}</span>
            </button>

            {/* Mobile Search Toggle */}
            <button
              type="button"
              onClick={() => {
                setNotifOpen(false);
                setProfileMenuOpen(false);
                setMobileSearchOpen((prev) => !prev);
              }}
              aria-label={tr("Search")}
              aria-expanded={mobileSearchOpen}
              className="md:hidden min-h-11 min-w-11 flex items-center justify-center rounded-lg border border-[#E2E8F0] bg-white hover:bg-[#F8FAFC] text-[#475569] cursor-pointer shrink-0"
            >
              <Search className="w-4 h-4" />
            </button>

            {/* Global Search (Tablet/Desktop) */}
            <div className="relative hidden md:block w-52 lg:w-64 xl:w-72">
              <Search className="w-3.5 h-3.5 text-[#758195] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                aria-label={tr("Search customers, groups and receipts")}
                placeholder={tr("Search customers, groups, receipts")}
                className="w-full min-h-9 pl-8 pr-3 py-1.5 text-xs bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg focus:outline-none focus:bg-white focus:border-[#3676B8]"
              />
              {searchResults && (
                <div className="absolute right-0 left-0 mt-1.5 bg-white border border-[#E2E8F0] rounded-lg shadow-lg z-50 max-h-80 overflow-y-auto p-2 space-y-2">
                  {searchResults.customers.length === 0 &&
                  searchResults.groups.length === 0 &&
                  searchResults.receipts.length === 0 ? (
                    <div className="text-xs text-[#758195] p-2 text-center">{tr("No matches found")}</div>
                  ) : (
                    <>
                      {searchResults.customers.map((c) => (
                        <button
                          key={`c-${c.id}`}
                          onClick={() => {
                            setSearchTerm('');
                            setSearchResults(null);
                            if (onSelectCustomer) onSelectCustomer(c.id);
                            else onNavigate('customers');
                          }}
                          className="w-full min-h-10 text-left px-2.5 py-1.5 rounded hover:bg-[#F1F5F9] flex items-center justify-between text-xs cursor-pointer"
                        >
                          <span className="font-medium text-[#182230] truncate">{c.full_name}</span>
                          <span className="text-[#758195] shrink-0 ml-2">{c.customer_code}</span>
                        </button>
                      ))}
                      {searchResults.groups.map((g) => (
                        <button
                          key={`g-${g.category}-${g.id}`}
                          onClick={() => {
                            setSearchTerm('');
                            setSearchResults(null);
                            onNavigate(g.category === 'FIXED' ? 'fixed-chit' : 'bid-chit');
                          }}
                          className="w-full min-h-10 text-left px-2.5 py-1.5 rounded hover:bg-[#F1F5F9] flex items-center justify-between text-xs cursor-pointer"
                        >
                          <span className="font-medium text-[#182230] truncate">{g.group_name}</span>
                          <span className="text-[#758195] shrink-0 ml-2">{g.category}</span>
                        </button>
                      ))}
                      {searchResults.receipts.map((r) => (
                        <button
                          key={`r-${r.id}`}
                          onClick={() => void handleSearchReceiptClick(r.id, r.customer_id)}
                          className="w-full min-h-10 text-left px-2.5 py-1.5 rounded hover:bg-[#F1F5F9] flex items-center justify-between text-xs cursor-pointer"
                        >
                          <span className="font-medium text-[#182230] truncate">
                            <FileText className="w-3 h-3 inline mr-1" />
                            {r.receipt_number}
                          </span>
                          <span className="text-[#16865C] font-semibold shrink-0 ml-2">
                            {formatINR(r.amount_paise)}
                          </span>
                        </button>
                      ))}
                    </>
                  )}
                </div>
              )}
            </div>

            {/* Date Display */}
            <div className="hidden xl:flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] text-xs text-[#475569]">
              <Calendar className="w-3.5 h-3.5 text-[#758195]" />
              <span>{todayFormatted}</span>
            </div>

            {/* Notifications Bell & Dropdown Panel */}
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  setProfileMenuOpen(false);
                  setMobileSearchOpen(false);
                  setNotifOpen((prev) => {
                    const next = !prev;
                    if (next) void loadNotifications();
                    return next;
                  });
                }}
                aria-label={tr("Notifications")}
                aria-expanded={notifOpen}
                className="relative min-h-11 min-w-11 sm:min-h-9 sm:min-w-9 flex items-center justify-center p-2 rounded-lg border border-[#E2E8F0] bg-white hover:bg-[#F8FAFC] text-[#475569] cursor-pointer"
                title={tr("Notifications")}
              >
                <Bell className="w-4 h-4" />
                {unreadCount > 0 && (
                  <span className="absolute top-1 right-1 sm:-top-1 sm:-right-1 w-4 h-4 rounded-full bg-[#D94B4B] text-white text-[10px] font-bold flex items-center justify-center">
                    {unreadCount > 9 ? '9+' : unreadCount}
                  </span>
                )}
              </button>

              {notifOpen && (
                <div className="fixed inset-x-3 top-[68px] sm:inset-auto sm:absolute sm:right-0 sm:top-full sm:mt-1.5 sm:w-96 max-w-[calc(100vw-1.5rem)] bg-white border border-[#E2E8F0] rounded-lg shadow-lg z-50 overflow-hidden">
                  <div className="px-3.5 py-2.5 border-b border-[#E2E8F0] bg-[#F8FAFC] flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="text-xs font-bold text-[#14243A]">{tr("Notifications")}</span>
                      {unreadCount > 0 && (
                        <span className="px-1.5 py-0.5 rounded-full bg-[#D94B4B] text-white text-[10px] font-bold">
                          {unreadCount}
                        </span>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {hasPermission('notifications.manage') && (
                        <button
                          type="button"
                          disabled={notifScanning}
                          onClick={() => void handleScanOverdueReminders()}
                          className="inline-flex items-center gap-1 min-h-9 px-2.5 py-1 rounded border border-[#E2E8F0] bg-white hover:bg-[#F1F5F9] text-[11px] font-medium text-[#182230] cursor-pointer disabled:opacity-60"
                          title={tr("Check unpaid installments")}
                        >
                          <RefreshCw className={`w-3 h-3 ${notifScanning ? 'animate-spin' : ''}`} />
                          <span>{tr("Scan")}</span>
                        </button>
                      )}
                      {unreadCount > 0 && (
                        <button
                          type="button"
                          onClick={() => void handleMarkAllNotificationsRead()}
                          className="inline-flex items-center gap-1 min-h-9 px-2.5 py-1 rounded border border-[#E2E8F0] bg-white hover:bg-[#F1F5F9] text-[11px] font-medium text-[#182230] cursor-pointer"
                        >
                          <CheckCheck className="w-3 h-3 text-[#16865C]" />
                          <span>{tr("Mark All Read")}</span>
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="max-h-[65vh] sm:max-h-80 overflow-y-auto divide-y divide-[#E2E8F0]">
                    {notifications.length === 0 ? (
                      <div className="p-6 text-center text-xs text-[#758195]">
                        {tr("No notifications right now.")}
                      </div>
                    ) : (
                      notifications.map((n) => (
                        <div
                          key={n.id}
                          className={`p-3 flex items-start justify-between gap-2.5 ${
                            n.is_read ? 'bg-white' : 'bg-[#3676B8]/5'
                          }`}
                        >
                          <div className="flex items-start gap-2.5 min-w-0">
                            <div
                              className={`w-7 h-7 rounded-md flex items-center justify-center shrink-0 mt-0.5 ${
                                n.severity === 'WARNING'
                                  ? 'bg-[#D99A28]/15 text-[#9A6700]'
                                  : n.severity === 'SUCCESS'
                                    ? 'bg-[#16865C]/15 text-[#16865C]'
                                    : 'bg-[#3676B8]/12 text-[#244A73]'
                              }`}
                            >
                              <Bell className="w-3.5 h-3.5" />
                            </div>
                            <div className="min-w-0">
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span className="text-xs font-semibold text-[#182230]">
                                  {n.title}
                                </span>
                                {!n.is_read && (
                                  <span className="px-1.5 py-0.2 rounded bg-[#3676B8]/15 text-[#244A73] text-[10px] font-semibold">
                                    {tr("New")}
                                  </span>
                                )}
                              </div>
                              <p className="text-[11px] text-[#475569] mt-0.5 break-words">{n.message}</p>
                              <p className="text-[10px] text-[#758195] mt-1">{n.created_at}</p>
                            </div>
                          </div>
                          {!n.is_read && (
                            <button
                              type="button"
                              onClick={() => void handleMarkNotificationRead(n.id)}
                              className="inline-flex items-center gap-1 min-h-9 px-2 py-1 rounded text-[11px] font-medium text-[#3676B8] hover:bg-[#3676B8]/10 shrink-0 cursor-pointer"
                            >
                              <Check className="w-3 h-3" />
                              <span>{tr("Read")}</span>
                            </button>
                          )}
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Profile Dropdown */}
            <div className="relative">
              <button
                type="button"
                aria-label={tr("Account menu")}
                aria-expanded={profileMenuOpen}
                onClick={() => {
                  setNotifOpen(false);
                  setMobileSearchOpen(false);
                  setProfileMenuOpen((o) => !o);
                }}
                className="flex items-center gap-2 min-h-11 min-w-11 sm:min-h-9 sm:min-w-0 justify-center px-2 sm:pl-2 sm:pr-2.5 py-1 rounded-lg border border-[#E2E8F0] hover:bg-[#F8FAFC] cursor-pointer"
              >
                <div className="w-7 h-7 rounded-full bg-[#14243A] text-white text-xs font-bold flex items-center justify-center shrink-0">
                  {user?.fullName?.slice(0, 2).toUpperCase() || 'AD'}
                </div>
                <div className="hidden lg:block text-left max-w-[140px]">
                  <div className="text-xs font-semibold text-[#182230] leading-tight truncate">
                    {user?.fullName}
                  </div>
                  <div className="text-[10px] text-[#758195] truncate">{user?.roleDisplayName}</div>
                </div>
              </button>

              {profileMenuOpen && (
                <div className="absolute right-0 mt-1.5 w-52 max-w-[calc(100vw-1.5rem)] bg-white border border-[#E2E8F0] rounded-lg shadow-lg py-1 z-50">
                  <button
                    type="button"
                    onClick={() => {
                      setProfileMenuOpen(false);
                      onNavigate('settings');
                    }}
                    className="w-full min-h-11 px-3.5 py-2 text-left text-xs text-[#182230] hover:bg-[#F8FAFC] flex items-center gap-2 cursor-pointer"
                  >
                    <Settings className="w-3.5 h-3.5 text-[#758195] shrink-0" />
                    <span>{tr("Company & Account Settings")}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setProfileMenuOpen(false);
                      void logout();
                    }}
                    className="w-full min-h-11 px-3.5 py-2 text-left text-xs text-[#D94B4B] hover:bg-[#FEF2F2] flex items-center gap-2 cursor-pointer"
                  >
                    <LogOut className="w-3.5 h-3.5 shrink-0" />
                    <span>{isDevPreview ? tr("Exit preview") : tr("Sign Out")}</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </header>

        {/* Mobile Expandable Global Search */}
        {mobileSearchOpen && (
          <div className="md:hidden bg-white border-b border-[#E2E8F0] px-3 py-2.5 z-20 no-print">
            <div className="relative">
              <Search className="w-4 h-4 text-[#758195] absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="search"
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                aria-label={tr("Search customers, groups and receipts")}
                placeholder={tr("Search customers, groups, receipts")}
                className="w-full min-h-11 pl-9 pr-3 py-2 text-sm bg-[#F8FAFC] border border-[#E2E8F0] rounded-lg focus:outline-none focus:bg-white focus:border-[#3676B8]"
              />
              {searchResults && (
                <div className="mt-2 bg-white border border-[#E2E8F0] rounded-lg shadow-lg max-h-72 overflow-y-auto p-2 space-y-1.5">
                  {searchResults.customers.length === 0 &&
                  searchResults.groups.length === 0 &&
                  searchResults.receipts.length === 0 ? (
                    <div className="text-xs text-[#758195] p-2 text-center">{tr("No matches found")}</div>
                  ) : (
                    <>
                      {searchResults.customers.map((c) => (
                        <button
                          key={`mc-${c.id}`}
                          type="button"
                          onClick={() => {
                            setSearchTerm('');
                            setSearchResults(null);
                            setMobileSearchOpen(false);
                            if (onSelectCustomer) onSelectCustomer(c.id);
                            else onNavigate('customers');
                          }}
                          className="w-full min-h-11 text-left px-3 py-2 rounded hover:bg-[#F1F5F9] flex items-center justify-between text-xs cursor-pointer"
                        >
                          <span className="font-medium text-[#182230] truncate">{c.full_name}</span>
                          <span className="text-[#758195] shrink-0 ml-2">{c.customer_code}</span>
                        </button>
                      ))}
                      {searchResults.groups.map((g) => (
                        <button
                          key={`mg-${g.category}-${g.id}`}
                          type="button"
                          onClick={() => {
                            setSearchTerm('');
                            setSearchResults(null);
                            setMobileSearchOpen(false);
                            onNavigate(g.category === 'FIXED' ? 'fixed-chit' : 'bid-chit');
                          }}
                          className="w-full min-h-11 text-left px-3 py-2 rounded hover:bg-[#F1F5F9] flex items-center justify-between text-xs cursor-pointer"
                        >
                          <span className="font-medium text-[#182230] truncate">{g.group_name}</span>
                          <span className="text-[#758195] shrink-0 ml-2">{g.category}</span>
                        </button>
                      ))}
                      {searchResults.receipts.map((r) => (
                        <button
                          key={`mr-${r.id}`}
                          type="button"
                          onClick={() => {
                            setMobileSearchOpen(false);
                            void handleSearchReceiptClick(r.id, r.customer_id);
                          }}
                          className="w-full min-h-11 text-left px-3 py-2 rounded hover:bg-[#F1F5F9] flex items-center justify-between text-xs cursor-pointer"
                        >
                          <span className="font-medium text-[#182230] truncate">
                            <FileText className="w-3 h-3 inline mr-1" />
                            {r.receipt_number}
                          </span>
                          <span className="text-[#16865C] font-semibold shrink-0 ml-2">
                            {formatINR(r.amount_paise)}
                          </span>
                        </button>
                      ))}
                    </>
                  )}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Preview Mode Notice */}
        {isDevPreview && (
          <div className="bg-[#FEF3C7]/70 border-b border-[#F59E0B]/30 px-3 sm:px-4 lg:px-6 py-2 flex flex-wrap items-center justify-between gap-2 text-xs text-[#92400E] no-print">
            <span>
              <strong>{tr("Preview ·")}</strong>{' '}
              {import.meta.env.DEV
                ? tr("Changes can be saved without signing in.")
                : tr("Sample data only. Changes cannot be saved.")}
            </span>
            <button
              type="button"
              onClick={() => void logout()}
              className="min-h-9 px-2 underline font-semibold hover:text-[#14243A] cursor-pointer"
            >
              {tr("Sign in")}
            </button>
          </div>
        )}

        {/* Content */}
        <main className="flex-1 p-3 sm:p-4 lg:p-6 max-w-[1440px] w-full mx-auto">{children}</main>
      </div>
    </div>
  );
}
