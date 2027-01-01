import { useLanguage } from '@/lib/language';
import { t as tr } from '@/lib/language';
import React, { Suspense, lazy, useCallback, useEffect, useState } from 'react';
import { AuthProvider, useAuth } from '@/context/AuthContext';
import { AppShell, type NavRoute } from '@/components/layout/AppShell';
import { OfflineBanner } from '@/components/OfflineBanner';
import { PwaUpdatePrompt } from '@/components/PwaUpdatePrompt';
import { ErrorBanner, LoadingState } from '@/components/ui/Primitives';
import { AuthPage, ChangePasswordGate } from '@/pages/AuthPage';
import {
  buildAppPath,
  normalizeFixedSeriesParam,
  parseAppPath,
  parseBidSchemeParam,
  type AppLocation,
} from '@/lib/routing';

const DashboardPage = lazy(() => import('@/pages/DashboardPage').then((m) => ({ default: m.DashboardPage })));
const CustomersPage = lazy(() => import('@/pages/CustomersPage').then((m) => ({ default: m.CustomersPage })));
const FixedChitPage = lazy(() => import('@/pages/FixedChitPage').then((m) => ({ default: m.FixedChitPage })));
const BidChitPage = lazy(() => import('@/pages/BidChitPage').then((m) => ({ default: m.BidChitPage })));
const UsersPage = lazy(() => import('@/pages/AdminPages').then((m) => ({ default: m.UsersPage })));
const SettingsPage = lazy(() => import('@/pages/AdminPages').then((m) => ({ default: m.SettingsPage })));

class ModuleErrorBoundary extends React.Component<
  { resetKey: string; onReturnDashboard: () => void; children: React.ReactNode },
  { hasError: boolean; message: string }
> {
  constructor(props: { resetKey: string; onReturnDashboard: () => void; children: React.ReactNode }) {
    super(props);
    this.state = { hasError: false, message: '' };
  }

  static getDerivedStateFromError(error: unknown) {
    return {
      hasError: true,
      message: error instanceof Error ? error.message : tr('An unexpected error occurred while loading this page.'),
    };
  }

  componentDidUpdate(prevProps: { resetKey: string }) {
    if (prevProps.resetKey !== this.props.resetKey && this.state.hasError) {
      this.setState({ hasError: false, message: '' });
    }
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="space-y-4">
          <ErrorBanner
            message={this.state.message || tr('Unable to display this module right now.')}
            onRetry={() => this.setState({ hasError: false, message: '' })}
          />
          <div>
            <button
              type="button"
              onClick={() => {
                this.setState({ hasError: false, message: '' });
                this.props.onReturnDashboard();
              }}
              className="px-3 py-1.5 rounded-lg bg-[#14243A] text-white text-xs font-semibold hover:bg-[#244A73] cursor-pointer"
            >
              {tr('Back to Dashboard')}
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

function readBrowserLocation(): AppLocation {
  if (typeof window === 'undefined') {
    return { route: 'dashboard', fixedSeriesParam: null, bidSchemeParam: null };
  }
  return parseAppPath(window.location.pathname);
}

function MainApp() {
  const { user, loading } = useAuth();
  const [appLoc, setAppLoc] = useState<AppLocation>(readBrowserLocation);
  const [selectedCustomerId, setSelectedCustomerId] = useState<number | null>(null);
  const [customerInitialTab, setCustomerInitialTab] = useState<'overview' | 'kyc'>('overview');
  const [hasDemoData, setHasDemoData] = useState(false);

  useEffect(() => {
    const handlePopState = () => {
      const parsed = readBrowserLocation();
      setAppLoc(parsed);
      if (parsed.route !== 'customers') {
        setSelectedCustomerId(null);
        setCustomerInitialTab('overview');
      }
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  useEffect(() => {
    if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
      window.scrollTo({ top: 0, behavior: 'auto' });
    }
  }, [appLoc.route, appLoc.fixedSeriesParam, appLoc.bidSchemeParam, selectedCustomerId]);

  const updateLocation = useCallback((next: AppLocation) => {
    setAppLoc(next);
    if (next.route !== 'customers') {
      setSelectedCustomerId(null);
      setCustomerInitialTab('overview');
    }
    if (typeof window !== 'undefined') {
      const targetPath = buildAppPath(next);
      if (window.location.pathname !== targetPath) {
        window.history.pushState(null, '', targetPath);
      }
    }
  }, []);

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#F4F6F9]">
        <LoadingState label={tr("Verifying secure session...")} />
      </div>
    );
  }

  if (!user) {
    return <AuthPage />;
  }

  if (user.mustChangePassword) {
    return <ChangePasswordGate />;
  }

  const navigate = (next: NavRoute) => {
    updateLocation({ route: next, fixedSeriesParam: null, bidSchemeParam: null });
  };

  const breadcrumbExtra = (() => {
    if (appLoc.route === 'fixed-chit' && appLoc.fixedSeriesParam) {
      const canonical = normalizeFixedSeriesParam(appLoc.fixedSeriesParam);
      return canonical ? `${tr('Series')} ${canonical}` : appLoc.fixedSeriesParam;
    }
    if (appLoc.route === 'bid-chit' && appLoc.bidSchemeParam) {
      const parsedId = parseBidSchemeParam(appLoc.bidSchemeParam);
      return parsedId ? `${tr('Scheme')} #${parsedId}` : appLoc.bidSchemeParam;
    }
    return undefined;
  })();

  return (
    <AppShell
      activeRoute={appLoc.route}
      breadcrumbExtra={breadcrumbExtra}
      onNavigate={navigate}
      hasDemoData={hasDemoData}
      onSelectCustomer={(id) => {
        setSelectedCustomerId(id);
        updateLocation({ route: 'customers', fixedSeriesParam: null, bidSchemeParam: null });
      }}
    >
      <ModuleErrorBoundary
        resetKey={buildAppPath(appLoc)}
        onReturnDashboard={() => navigate('dashboard')}
      >
        <Suspense fallback={<LoadingState label={tr("Loading module...")} />}>
          {appLoc.route === 'dashboard' && (
            <DashboardPage
              onNavigate={navigate}
              onOpenCustomerKyc={(customerId) => {
                setSelectedCustomerId(customerId);
                setCustomerInitialTab('kyc');
                updateLocation({ route: 'customers', fixedSeriesParam: null, bidSchemeParam: null });
              }}
              onDemoStateChange={setHasDemoData}
            />
          )}
          {appLoc.route === 'customers' && (
            <CustomersPage
              initialCustomerId={selectedCustomerId}
              initialTab={customerInitialTab}
              onClearInitialCustomer={() => {
                setSelectedCustomerId(null);
                setCustomerInitialTab('overview');
              }}
              onNavigateToFixed={() => navigate('fixed-chit')}
              onNavigateToBid={() => navigate('bid-chit')}
            />
          )}
          {appLoc.route === 'fixed-chit' && (
            <FixedChitPage
              selectedSeriesParam={appLoc.fixedSeriesParam}
              onSelectSeries={(seriesCode) =>
                updateLocation({ route: 'fixed-chit', fixedSeriesParam: seriesCode, bidSchemeParam: null })
              }
              onBackToOverview={() => navigate('fixed-chit')}
            />
          )}
          {appLoc.route === 'bid-chit' && (
            <BidChitPage
              defaultFocus="groups"
              selectedSchemeParam={appLoc.bidSchemeParam}
              onSelectScheme={(schemeId) =>
                updateLocation({ route: 'bid-chit', fixedSeriesParam: null, bidSchemeParam: String(schemeId) })
              }
              onBackToOverview={() => navigate('bid-chit')}
            />
          )}
          {appLoc.route === 'users' && <UsersPage />}
          {appLoc.route === 'settings' && <SettingsPage onDemoStateChange={setHasDemoData} />}
        </Suspense>
      </ModuleErrorBoundary>
    </AppShell>
  );
}

export default function App() {
  useLanguage();
  return (
    <AuthProvider>
      <OfflineBanner />
      <PwaUpdatePrompt />
      <MainApp />
    </AuthProvider>
  );
}
