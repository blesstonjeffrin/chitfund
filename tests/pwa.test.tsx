import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../src/lib/api';
import { OfflineBanner } from '../src/components/OfflineBanner';
import {
  applyPwaUpdate,
  PwaUpdateBanner,
  startPwaUpdateMonitor,
  type RegisterSwCallbacks,
} from '../src/components/PwaUpdatePrompt';
import { AuthPage } from '../src/pages/AuthPage';
import { AppShell } from '../src/components/layout/AppShell';

vi.mock('../src/context/AuthContext', () => ({
  useAuth: () => ({
    user: {
      fullName: 'Test Admin',
      roleDisplayName: 'Super Admin',
    },
    needsInitialSetup: false,
    login: vi.fn(),
    refreshSession: vi.fn(),
    enterDevPreview: vi.fn(),
    hasPermission: () => true,
    isDevPreview: false,
    logout: vi.fn(),
  }),
}));

describe('Phase 6 PWA Manifest, Icons, Offline Guard & Admin Login Install Placement', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('serves a valid manifest.webmanifest with existing branded PNG icons', () => {
    const publicDir = path.resolve(process.cwd(), 'public');
    const manifestPath = path.join(publicDir, 'manifest.webmanifest');
    expect(fs.existsSync(manifestPath)).toBe(true);

    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
      name: string;
      short_name: string;
      start_url: string;
      scope: string;
      display: string;
      theme_color: string;
      background_color: string;
      icons: Array<{ src: string; sizes: string; type: string; purpose?: string }>;
    };

    expect(manifest.name).toBe('Alaiamman Chit Fund');
    expect(manifest.short_name).toBe('Alaiamman');
    expect(manifest.start_url).toBe('/');
    expect(manifest.scope).toBe('/');
    expect(manifest.display).toBe('standalone');
    expect(manifest.theme_color).toBe('#14243A');
    expect(manifest.background_color).toBe('#F4F6F9');

    const purposes = manifest.icons.map((i) => `${i.sizes}:${i.purpose}`);
    expect(purposes).toContain('192x192:any');
    expect(purposes).toContain('512x512:any');
    expect(purposes).toContain('192x192:maskable');
    expect(purposes).toContain('512x512:maskable');

    for (const icon of manifest.icons) {
      const filePath = path.join(publicDir, icon.src.replace(/^\/+/, ''));
      expect(fs.existsSync(filePath)).toBe(true);
      const buf = fs.readFileSync(filePath);
      expect(buf.subarray(0, 4).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47]))).toBe(true);
    }

    expect(fs.existsSync(path.join(publicDir, 'favicon.png'))).toBe(true);
    expect(fs.existsSync(path.join(publicDir, 'icons', 'apple-touch-icon.png'))).toBe(true);

    const indexHtml = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf8');
    expect(indexHtml).toContain('rel="manifest" href="/manifest.webmanifest"');
    expect(indexHtml).toContain('name="theme-color" content="#14243A"');
    expect(indexHtml).toContain('rel="apple-touch-icon" href="/icons/apple-touch-icon.png"');
  });

  it('places PWA install section strictly at the bottom of Admin Login page and excludes it from authenticated shell', () => {
    const authHtml = renderToStaticMarkup(<AuthPage />);
    const signInIndex = authHtml.indexOf('Sign in');
    const installIndex = authHtml.indexOf('Install Alaiamman Chit Fund');
    expect(signInIndex).toBeGreaterThan(-1);
    expect(installIndex).toBeGreaterThan(signInIndex);

    const shellHtml = renderToStaticMarkup(
      <AppShell activeRoute="dashboard" onNavigate={vi.fn()}>
        <div>Dashboard Content</div>
      </AppShell>,
    );
    expect(shellHtml).not.toContain('Install Alaiamman Chit Fund');
    expect(shellHtml).not.toContain('Install App');
  });

  it('displays iOS Safari installation instructions when running on iOS device', () => {
    vi.stubGlobal('navigator', {
      onLine: true,
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15',
      platform: 'iPhone',
      maxTouchPoints: 5,
    });

    const authHtml = renderToStaticMarkup(<AuthPage />);
    expect(authHtml).toContain('Open the website in Safari.');
    expect(authHtml).toContain('Tap Share.');
    expect(authHtml).toContain('Select Add to Home Screen.');
    expect(authHtml).toContain('Confirm Add.');
  });

  it('shows offline banner and blocks live reads and financial mutations while offline', async () => {
    vi.stubGlobal('navigator', { onLine: false, userAgent: 'Mozilla/5.0' });

    const bannerHtml = renderToStaticMarkup(<OfflineBanner />);
    expect(bannerHtml).toContain(
      'You are offline. Reconnect to continue using live account information.',
    );

    await expect(api.post('/api/payments', { amountPaise: 10000 })).rejects.toThrow(/offline/i);
    await expect(api.get('/api/customers')).rejects.toThrow(/offline/i);
    await expect(api.patch('/api/fixed-chit/memberships/1/withdrawal-month', {})).rejects.toThrow(
      /offline/i,
    );
  });

  it('enforces strict NetworkOnly rules for all /api/* and Supabase endpoints in built service worker & config', () => {
    const viteCfg = fs.readFileSync(path.resolve(process.cwd(), 'vite.config.ts'), 'utf8');
    expect(viteCfg).toContain('navigateFallbackDenylist: [/^\\/api\\//]');
    expect(viteCfg).toContain("handler: 'NetworkOnly'");

    const swPath = path.resolve(process.cwd(), 'dist', 'sw.js');
    if (fs.existsSync(swPath)) {
      const swCode = fs.readFileSync(swPath, 'utf8');
      expect(swCode).toMatch(/denylist:\s*\[\s*\/\^\\\/api\\\/\/\s*\]/);
      expect(swCode).toMatch(/\.pathname\.startsWith\(["']\/api\/["']\)/);
      expect(swCode).toMatch(/\.hostname\.endsWith\(["']\.supabase\.co["']\)/);
      expect(swCode).toMatch(/new\s+[a-zA-Z_$][\w$]*\.NetworkOnly\b/);
      expect(swCode).not.toContain('"/api/customers"');
      expect(swCode).not.toContain('"/api/kyc"');
      expect(swCode).toContain('SKIP_WAITING');

      const assetsDir = path.resolve(process.cwd(), 'dist', 'assets');
      const assetFiles = fs.readdirSync(assetsDir).filter((f) => f.endsWith('.js'));
      const allAssets = assetFiles.map((f) => fs.readFileSync(path.join(assetsDir, f), 'utf8')).join('\n');
      expect(allAssets).toContain('messageSkipWaiting');
      expect(allAssets).toContain('sw.js');
      const indexAsset = assetFiles.find((f) => /^index-.*\.js$/.test(f));
      if (indexAsset) {
        const indexJs = fs.readFileSync(path.join(assetsDir, indexAsset), 'utf8');
        expect(indexJs).not.toContain('jsxDEV');
        expect(indexJs).not.toContain('Open Preview');
      }
    }

    const promptSrc = fs.readFileSync(
      path.resolve(process.cwd(), 'src', 'components', 'PwaUpdatePrompt.tsx'),
      'utf8',
    );
    expect(promptSrc).toContain('onNeedRefresh');
    expect(promptSrc).toContain('onRegisteredSW');
    expect(promptSrc).toContain('registration.update()');
    expect(promptSrc).toContain('Update Now');
  });

  it('detects waiting worker, displays Update Now prompt, checks on visibility resume, and activates update on click', async () => {
    let capturedOpts: RegisterSwCallbacks | undefined;
    const updateSwSpy = vi.fn(async (_reload?: boolean) => {});
    const swUpdateSpy = vi.fn(async () => {});
    const visibilityListeners: Array<() => void> = [];

    vi.stubGlobal('navigator', { onLine: true, userAgent: 'Mozilla/5.0' });
    vi.stubGlobal('document', {
      visibilityState: 'visible',
      addEventListener: (_ev: string, fn: () => void) => visibilityListeners.push(fn),
      removeEventListener: vi.fn(),
    });

    let needRefreshCount = 0;
    let triggerFn: ((reloadPage?: boolean) => Promise<void>) | null = null;

    const cleanup = startPwaUpdateMonitor({
      loadRegisterSw: async () => ({
        registerSW: (opts?: RegisterSwCallbacks) => {
          capturedOpts = opts;
          return updateSwSpy;
        },
      }),
      onNeedRefresh: () => {
        needRefreshCount += 1;
      },
      onUpdateReady: (fn) => {
        triggerFn = fn;
      },
      cooldownMs: 0,
    });

    // Wait microtasks for async registerSW resolution
    await new Promise((r) => setTimeout(r, 10));
    expect(capturedOpts?.immediate).toBe(true);
    expect(needRefreshCount).toBe(0);

    // 1. Existing active registration checks server for updates and detects resume visibility
    const activeReg = {
      waiting: null,
      update: swUpdateSpy,
    } as unknown as ServiceWorkerRegistration;
    capturedOpts?.onRegisteredSW?.('/sw.js', activeReg);
    expect(swUpdateSpy).toHaveBeenCalledTimes(1);
    for (const fn of visibilityListeners) fn();
    expect(swUpdateSpy).toHaveBeenCalledTimes(2);
    expect(needRefreshCount).toBe(0);

    // 2. When a genuine waiting worker appears -> onNeedRefresh displays Update Now banner
    capturedOpts?.onNeedRefresh?.();
    expect(needRefreshCount).toBe(1);

    const bannerHtml = renderToStaticMarkup(
      <PwaUpdateBanner onUpdateNow={() => void triggerFn?.(true)} />,
    );
    expect(bannerHtml).toContain('A newer version of Alaiamman Chit Fund is ready.');
    expect(bannerHtml).toContain('Update Now');

    // 3. Also detects an already-waiting worker on subsequent launch immediately
    const waitingReg = {
      waiting: {} as ServiceWorker,
      update: vi.fn(async () => {}),
    } as unknown as ServiceWorkerRegistration;
    capturedOpts?.onRegisteredSW?.('/sw.js', waitingReg);
    expect(needRefreshCount).toBe(2);

    // 4. User confirmation triggers skipWaiting/reload
    expect(triggerFn).not.toBeNull();
    await triggerFn!(true);
    expect(updateSwSpy).toHaveBeenCalledWith(true);

    cleanup();
  });

  it('applyPwaUpdate sends SKIP_WAITING, reloads once on controllerchange, and handles already-activated updates', async () => {
    const controllerListeners = new Set<() => void>();
    const swMock = {
      controller: null as ServiceWorker | null,
      addEventListener: (ev: string, fn: () => void) => {
        if (ev === 'controllerchange') controllerListeners.add(fn);
      },
      removeEventListener: (ev: string, fn: () => void) => {
        if (ev === 'controllerchange') controllerListeners.delete(fn);
      },
      getRegistration: vi.fn(async () => undefined),
    };
    vi.stubGlobal('navigator', { onLine: true, userAgent: 'Mozilla/5.0', serviceWorker: swMock });

    // Case 1: waiting worker receives SKIP_WAITING and controllerchange triggers single reload
    const postMessageSpy = vi.fn();
    const stateListeners = new Set<() => void>();
    const waitingWorker = {
      state: 'installed',
      postMessage: postMessageSpy,
      addEventListener: (ev: string, fn: () => void) => {
        if (ev === 'statechange') stateListeners.add(fn);
      },
      removeEventListener: (ev: string, fn: () => void) => {
        if (ev === 'statechange') stateListeners.delete(fn);
      },
    } as unknown as ServiceWorker;
    const regWithWaiting = {
      waiting: waitingWorker,
      installing: null,
    } as unknown as ServiceWorkerRegistration;

    const updateSwSpy = vi.fn(async () => {});
    const reloadSpy = vi.fn();

    await applyPwaUpdate({
      updateSW: updateSwSpy,
      registration: regWithWaiting,
      reload: reloadSpy,
      fallbackTimeoutMs: 5000,
    });

    expect(updateSwSpy).toHaveBeenCalledWith(true);
    expect(postMessageSpy).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
    expect(reloadSpy).not.toHaveBeenCalled();

    // controllerchange fires -> reload triggers exactly once even if fired twice
    for (const fn of [...controllerListeners]) fn();
    for (const fn of [...controllerListeners]) fn();
    expect(reloadSpy).toHaveBeenCalledTimes(1);

    // Case 2: waiting already null (activated in another tab / uncontrolled load) -> reloads immediately
    const reloadSpy2 = vi.fn();
    await applyPwaUpdate({
      updateSW: updateSwSpy,
      registration: { waiting: null, installing: null } as unknown as ServiceWorkerRegistration,
      reload: reloadSpy2,
    });
    expect(reloadSpy2).toHaveBeenCalledTimes(1);

    // Case 3: vite.config.ts preserves prompt mode and NetworkOnly protections alongside clientsClaim: true
    const viteCfg = fs.readFileSync(path.resolve(process.cwd(), 'vite.config.ts'), 'utf8');
    expect(viteCfg).toContain("registerType: 'prompt'");
    expect(viteCfg).toContain('skipWaiting: false');
    expect(viteCfg).toContain('clientsClaim: true');
  });
});
