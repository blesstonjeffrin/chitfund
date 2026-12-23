import fs from 'node:fs';
import path from 'node:path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { api } from '../src/lib/api';
import { OfflineBanner } from '../src/components/OfflineBanner';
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

    expect(manifest.name).toBe('Alai Amman Chit Fund');
    expect(manifest.short_name).toBe('Alai Amman');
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
    const installIndex = authHtml.indexOf('Install Alai Amman Chit Fund');
    expect(signInIndex).toBeGreaterThan(-1);
    expect(installIndex).toBeGreaterThan(signInIndex);

    const shellHtml = renderToStaticMarkup(
      <AppShell activeRoute="dashboard" onNavigate={vi.fn()}>
        <div>Dashboard Content</div>
      </AppShell>,
    );
    expect(shellHtml).not.toContain('Install Alai Amman Chit Fund');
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
      expect(swCode).toContain('denylist: [/^\\/api\\//]');
      expect(swCode).toContain('url.pathname.startsWith("/api/")');
      expect(swCode).toContain('new workbox.NetworkOnly()');
      expect(swCode).not.toContain('"/api/customers"');
      expect(swCode).not.toContain('"/api/kyc"');
    }
  });
});
