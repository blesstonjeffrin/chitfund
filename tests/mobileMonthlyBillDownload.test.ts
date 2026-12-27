import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isMobileDeviceEnvironment, saveOrShareBlob } from '../src/lib/mobileDownload';

function restoreBrowserGlobals() {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
}

function setupEnvironment(opts: {
  userAgent: string;
  mobileHint?: boolean;
  maxTouchPoints?: number;
  standalone?: boolean;
  iosStandalone?: boolean;
  coarsePointer?: boolean;
  hoverNone?: boolean;
  downloadSupported?: boolean;
}) {
  const clicked: Array<{ href: string; download: string }> = [];
  const createdAnchors: Array<{
    href: string;
    download: string;
    rel: string;
    style: Record<string, string>;
    click: () => void;
  }> = [];

  const shareMock = vi.fn().mockResolvedValue(undefined);
  const canShareMock = vi.fn().mockReturnValue(true);
  const windowOpenMock = vi.fn();

  class FakeHTMLAnchorElement {}
  if (opts.downloadSupported !== false) {
    Object.defineProperty(FakeHTMLAnchorElement.prototype, 'download', {
      value: '',
      writable: true,
      configurable: true,
    });
  }

  class FakeFile {
    name: string;
    type: string;
    constructor(_parts: BlobPart[], name: string, init?: FilePropertyBag) {
      this.name = name;
      this.type = init?.type || '';
    }
  }

  const navObj: Record<string, unknown> = {
    userAgent: opts.userAgent,
    maxTouchPoints: opts.maxTouchPoints ?? 0,
    share: shareMock,
    canShare: canShareMock,
  };
  if (opts.mobileHint !== undefined) {
    navObj.userAgentData = { mobile: opts.mobileHint };
  }
  if (opts.iosStandalone !== undefined) {
    navObj.standalone = opts.iosStandalone;
  }

  const winObj = {
    open: windowOpenMock,
    matchMedia: (query: string) => ({
      matches:
        (query === '(display-mode: standalone)' && Boolean(opts.standalone)) ||
        (query === '(pointer: coarse)' && Boolean(opts.coarsePointer)) ||
        (query === '(hover: none)' && Boolean(opts.hoverNone)),
    }),
  };

  const docObj = {
    body: {
      appendChild: vi.fn(),
      removeChild: vi.fn(),
    },
    createElement: (tag: string) => {
      if (tag !== 'a') throw new Error(`Unexpected tag ${tag}`);
      const anchor = {
        href: '',
        download: '',
        rel: '',
        style: {} as Record<string, string>,
        click: () => {
          clicked.push({ href: anchor.href, download: anchor.download });
        },
      };
      createdAnchors.push(anchor);
      return anchor;
    },
  };

  vi.stubGlobal('navigator', navObj);
  vi.stubGlobal('window', winObj);
  vi.stubGlobal('document', docObj);
  vi.stubGlobal('HTMLAnchorElement', FakeHTMLAnchorElement);
  vi.stubGlobal('File', FakeFile);
  vi.stubGlobal('URL', {
    createObjectURL: vi.fn(() => 'blob:https://chitfund-sandy.vercel.app/mock-monthly-bill'),
    revokeObjectURL: vi.fn(),
  });

  return { clicked, createdAnchors, shareMock, canShareMock, windowOpenMock };
}

describe('Part B — Mobile-Only Direct Monthly Bill Image Download', () => {
  afterEach(() => {
    restoreBrowserGlobals();
  });

  it('detects mobile browsers & installed PWAs accurately without misclassifying desktop browsers', () => {
    setupEnvironment({
      userAgent:
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      mobileHint: false,
      maxTouchPoints: 0,
      coarsePointer: false,
      hoverNone: false,
    });
    expect(isMobileDeviceEnvironment()).toBe(false);

    setupEnvironment({
      userAgent:
        'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
      mobileHint: true,
      maxTouchPoints: 5,
    });
    expect(isMobileDeviceEnvironment()).toBe(true);

    setupEnvironment({
      userAgent:
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
      maxTouchPoints: 5,
    });
    expect(isMobileDeviceEnvironment()).toBe(true);

    setupEnvironment({
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15',
      maxTouchPoints: 5,
    });
    expect(isMobileDeviceEnvironment()).toBe(true);
  });

  it('triggers direct <a download> on Android/iOS mobile & installed PWA without calling navigator.share or window.open when directOnMobile=true', async () => {
    for (const envConfig of [
      {
        label: 'Android Chrome',
        userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36',
        mobileHint: true,
        standalone: false,
      },
      {
        label: 'Android Installed PWA',
        userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36',
        mobileHint: true,
        standalone: true,
      },
      {
        label: 'iOS Safari',
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1',
        iosStandalone: false,
      },
      {
        label: 'iOS Installed PWA',
        userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1',
        iosStandalone: true,
        standalone: true,
      },
    ]) {
      const env = setupEnvironment(envConfig);
      const blob = new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' });
      await saveOrShareBlob(blob, 'Monthly-Bill-CUS-0001-2026-12.png', 'image/png', {
        directOnMobile: true,
      });

      expect(env.shareMock, envConfig.label).not.toHaveBeenCalled();
      expect(env.canShareMock, envConfig.label).not.toHaveBeenCalled();
      expect(env.windowOpenMock, envConfig.label).not.toHaveBeenCalled();
      expect(env.clicked, envConfig.label).toEqual([
        {
          href: 'blob:https://chitfund-sandy.vercel.app/mock-monthly-bill',
          download: 'Monthly-Bill-CUS-0001-2026-12.png',
        },
      ]);
    }
  });

  it('preserves existing share/desktop behavior for all other download callers where directOnMobile is omitted', async () => {
    const mobileOther = setupEnvironment({
      userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) Chrome/131.0.0.0 Mobile Safari/537.36',
      standalone: true,
    });
    const blob = new Blob([new Uint8Array([1, 2, 3])], { type: 'image/png' });
    await saveOrShareBlob(blob, 'Receipt-RCP-001.png', 'image/png');
    expect(mobileOther.shareMock).toHaveBeenCalledTimes(1);
    expect(mobileOther.clicked).toHaveLength(0);

    const desktopDirectOptIn = setupEnvironment({
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0 Safari/537.36',
      mobileHint: false,
    });
    await saveOrShareBlob(blob, 'Monthly-Bill-CUS-0001-2026-12.png', 'image/png', {
      directOnMobile: true,
    });
    expect(desktopDirectOptIn.shareMock).not.toHaveBeenCalled();
    expect(desktopDirectOptIn.clicked).toHaveLength(1);
  });

  it('verifies directMobileDownload is wired exclusively inside CustomerMonthlyPayments Download Monthly Bill', () => {
    const monthlyPaymentsSrc = fs.readFileSync(
      path.resolve('src/components/CustomerMonthlyPayments.tsx'),
      'utf8',
    );
    expect(monthlyPaymentsSrc).toContain('directMobileDownload: true');

    const receiptActionsSrc = fs.readFileSync(
      path.resolve('src/components/ReceiptWhatsAppActions.tsx'),
      'utf8',
    );
    expect(receiptActionsSrc).not.toContain('directMobileDownload');
    expect(receiptActionsSrc).not.toContain('directOnMobile');
  });
});
