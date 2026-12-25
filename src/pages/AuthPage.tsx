import { t as tr } from '@/lib/language';
import React, { useState } from 'react';
import { CheckCircle2, Download, LayoutDashboard, Lock, ShieldCheck, Smartphone, UserPlus } from 'lucide-react';
import { Button, Card, ErrorBanner, InputField } from '@/components/ui/Primitives';
import { useAuth } from '@/context/AuthContext';
import { api } from '@/lib/api';
import { usePwaInstall } from '@/lib/pwa';

export function AuthPage() {
  const { needsInitialSetup, login, refreshSession, enterDevPreview } = useAuth();
  const { canInstall, isInstalled, isIos, triggerInstall } = usePwaInstall();
  const [installingPwa, setInstallingPwa] = useState(false);
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Initial setup form state
  const [saName, setSaName] = useState('');
  const [saUser, setSaUser] = useState('');
  const [saEmail, setSaEmail] = useState('');
  const [saPass, setSaPass] = useState('');
  const [includeSecondAdmin, setIncludeSecondAdmin] = useState(true);
  const [adName, setAdName] = useState('');
  const [adUser, setAdUser] = useState('');
  const [adEmail, setAdEmail] = useState('');
  const [adPass, setAdPass] = useState('');

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await login(identifier, password);
    } catch (err) {
      setError(err instanceof Error ? err.message : tr("Login failed"));
    } finally {
      setSubmitting(false);
    }
  };

  const handleSetup = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      await api.post('/api/auth/setup', {
        superAdmin: {
          fullName: saName,
          username: saUser,
          email: saEmail,
          password: saPass,
        },
        ...(includeSecondAdmin
          ? {
              secondAdmin: {
                fullName: adName,
                username: adUser,
                email: adEmail,
                password: adPass,
              },
            }
          : {}),
      });
      await refreshSession();
    } catch (err) {
      setError(err instanceof Error ? err.message : tr("Initial setup failed"));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F4F6F9] flex flex-col">
      {/* Website Navigation Header */}
      <header className="h-16 bg-white border-b border-[#E2E8F0] px-4 lg:px-6 flex items-center justify-between gap-4 sticky top-0 z-30">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="w-9 h-9 rounded-lg bg-[#14243A] text-white flex items-center justify-center font-bold text-sm shrink-0 shadow-xs">
            AC
          </div>
          <div className="min-w-0">
            <div className="text-sm font-bold text-[#182230] truncate">Alaiamman Chit Fund</div>
          </div>
        </div>

        {import.meta.env.DEV && <nav className="flex items-center gap-2 sm:gap-3 shrink-0">
          <button
            type="button"
            onClick={enterDevPreview}
            className="inline-flex items-center gap-1.5 min-h-11 sm:min-h-9 px-3 sm:px-3.5 py-2 rounded-lg bg-[#14243A] hover:bg-[#244A73] text-white text-xs font-semibold shadow-xs transition-colors cursor-pointer"
          >
            <LayoutDashboard className="w-3.5 h-3.5 text-[#7AB8FF] shrink-0" />
            <span>{tr("Open Preview")}</span>
          </button>
        </nav>}
      </header>

      <div className="flex-1 flex flex-col justify-center items-center p-4">
        <div className="w-full max-w-lg">
          <div className="text-center mb-6">
            <div className="inline-flex items-center justify-center w-12 h-12 rounded-xl bg-[#14243A] text-white font-bold text-lg shadow-sm mb-3">
              AC
            </div>
            <h1 className="text-xl font-bold text-[#182230]">Alaiamman</h1>
          </div>

        {needsInitialSetup ? (
          <Card
            title={tr("Set up admin accounts")}
          >
            <form onSubmit={handleSetup} className="space-y-4">
              {error && <ErrorBanner message={error} />}

              <div className="p-3 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] space-y-3">
                <div className="flex items-center gap-2 text-xs font-semibold text-[#14243A]">
                  <ShieldCheck className="w-4 h-4 text-[#3676B8]" />
                  {tr("Super Admin")}
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <InputField
                    label={tr("Full Name")}
                    required
                    value={saName}
                    onChange={(e) => setSaName(e.target.value)}
                    placeholder={tr("e.g. Rajesh Sharma")}
                  />
                  <InputField
                    label={tr("Username")}
                    required
                    value={saUser}
                    onChange={(e) => setSaUser(e.target.value)}
                    placeholder="superadmin"
                  />
                  <InputField
                    label={tr("Email")}
                    type="email"
                    required
                    value={saEmail}
                    onChange={(e) => setSaEmail(e.target.value)}
                    placeholder="owner@company.in"
                  />
                  <InputField
                    label={tr("Password")}
                    type="password"
                    required
                    minLength={8}
                    value={saPass}
                    onChange={(e) => setSaPass(e.target.value)}
                    placeholder={tr("Min. 8 characters")}
                  />
                </div>
              </div>

              <div className="p-3 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] space-y-3">
                <label className="flex items-center justify-between cursor-pointer">
                  <span className="flex items-center gap-2 text-xs font-semibold text-[#14243A]">
                    <UserPlus className="w-4 h-4 text-[#16865C]" />
                    {tr("Add a second admin")}
                  </span>
                  <input
                    type="checkbox"
                    checked={includeSecondAdmin}
                    onChange={(e) => setIncludeSecondAdmin(e.target.checked)}
                    className="rounded border-[#CBD5E1]"
                  />
                </label>

                {includeSecondAdmin && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                    <InputField
                      label={tr("Full Name")}
                      required
                      value={adName}
                      onChange={(e) => setAdName(e.target.value)}
                      placeholder={tr("e.g. Anita Menon")}
                    />
                    <InputField
                      label={tr("Username")}
                      required
                      value={adUser}
                      onChange={(e) => setAdUser(e.target.value)}
                      placeholder="admin2"
                    />
                    <InputField
                      label={tr("Email")}
                      type="email"
                      required
                      value={adEmail}
                      onChange={(e) => setAdEmail(e.target.value)}
                      placeholder="ops@company.in"
                    />
                    <InputField
                      label={tr("Password")}
                      type="password"
                      required
                      minLength={8}
                      value={adPass}
                      onChange={(e) => setAdPass(e.target.value)}
                      placeholder={tr("Min. 8 characters")}
                    />
                  </div>
                )}
              </div>

              <Button type="submit" loading={submitting} className="w-full" size="lg">
                {tr("Create accounts")}
              </Button>
            </form>
          </Card>
        ) : (
          <Card
            title={tr("Admin sign in")}
          >
            <form onSubmit={handleLogin} className="space-y-4">
              {error && <ErrorBanner message={error} />}
              <InputField
                label={tr("Username or Email")}
                required
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                placeholder={tr("Enter username or email")}
                autoFocus
              />
              <InputField
                label={tr("Password")}
                type="password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={tr("Enter password")}
              />
              <Button
                type="submit"
                loading={submitting}
                icon={<Lock className="w-4 h-4" />}
                className="w-full"
                size="lg"
              >
                {tr("Sign in")}
              </Button>
            </form>
          </Card>
        )}

          {/* PWA Install section — strictly bottom of Admin Login page only */}
          <div className="mt-5 bg-white border border-[#E2E8F0] rounded-lg px-4 py-3.5 shadow-card">
            {isInstalled ? (
              <div className="flex items-center justify-center gap-2 text-xs text-[#106344] font-medium">
                <CheckCircle2 className="w-4 h-4 shrink-0 text-[#16865C]" />
                <span>{tr('Alaiamman Chit Fund is installed on this device.')}</span>
              </div>
            ) : canInstall ? (
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-[#182230] flex items-center gap-1.5">
                    <Smartphone className="w-3.5 h-3.5 text-[#14243A] shrink-0" />
                    <span>{tr('Install Alaiamman Chit Fund')}</span>
                  </div>
                  <p className="text-[11px] text-[#758195] mt-0.5">
                    {tr('Install the app for quick and convenient access from your device.')}
                  </p>
                </div>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  loading={installingPwa}
                  icon={<Download className="w-3.5 h-3.5" />}
                  className="shrink-0 w-full sm:w-auto"
                  onClick={async () => {
                    setInstallingPwa(true);
                    try {
                      await triggerInstall();
                    } finally {
                      setInstallingPwa(false);
                    }
                  }}
                >
                  {tr('Install App')}
                </Button>
              </div>
            ) : isIos ? (
              <div className="space-y-1.5">
                <div className="text-xs font-semibold text-[#182230] flex items-center gap-1.5">
                  <Smartphone className="w-3.5 h-3.5 text-[#14243A] shrink-0" />
                  <span>{tr('Install Alaiamman Chit Fund')}</span>
                </div>
                <p className="text-[11px] text-[#758195]">
                  {tr('Install the app for quick and convenient access from your device.')}
                </p>
                <ol className="text-[11px] text-[#475569] list-decimal list-inside space-y-0.5 pt-0.5">
                  <li>{tr('Open the website in Safari.')}</li>
                  <li>{tr('Tap Share.')}</li>
                  <li>{tr('Select Add to Home Screen.')}</li>
                  <li>{tr('Confirm Add.')}</li>
                </ol>
              </div>
            ) : (
              <div className="flex items-start gap-2 text-[11px] text-[#758195]">
                <Smartphone className="w-3.5 h-3.5 text-[#14243A] shrink-0 mt-0.5" />
                <div>
                  <span className="font-semibold text-[#182230]">{tr('Install Alaiamman Chit Fund')}: </span>
                  <span>
                    {tr('Open this page in Chrome or Edge (or tap your browser menu → Add to Home screen) to install on your device.')}
                  </span>
                </div>
              </div>
            )}
          </div>

        </div>
      </div>
    </div>
  );
}

export function ChangePasswordGate() {
  const { user, refreshSession, logout } = useAuth();
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (newPassword.length < 8) {
      setError(tr('New password must be at least 8 characters.'));
      return;
    }
    if (newPassword !== confirmPassword) {
      setError(tr('New passwords do not match.'));
      return;
    }
    setSubmitting(true);
    try {
      await api.post('/api/auth/change-password', { currentPassword, newPassword });
      await refreshSession();
    } catch (err) {
      setError(err instanceof Error ? err.message : tr('Password update failed.'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#F4F6F9] flex flex-col justify-center items-center p-4">
      <div className="w-full max-w-md">
        <Card
          title={tr('Change Temporary Password')}
          subtitle={
            user
              ? `${tr('Signed in as')} ${user.email} — ${tr('set a personal password to continue')}`
              : undefined
          }
        >
          <form onSubmit={handleSubmit} className="space-y-4">
            {error && <ErrorBanner message={error} />}
            <InputField
              label={tr('Temporary Password')}
              type="password"
              required
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
            />
            <InputField
              label={tr('New Password')}
              type="password"
              required
              minLength={8}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder={tr('Min. 8 characters')}
            />
            <InputField
              label={tr('Confirm New Password')}
              type="password"
              required
              minLength={8}
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
            />
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
              <Button type="button" variant="secondary" onClick={() => void logout()}>
                {tr('Sign Out')}
              </Button>
              <Button type="submit" loading={submitting} icon={<Lock className="w-4 h-4" />}>
                {tr('Update Password')}
              </Button>
            </div>
          </form>
        </Card>
      </div>
    </div>
  );
}
