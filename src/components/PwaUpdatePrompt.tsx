import { useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { t as tr } from '@/lib/language';
import { Button } from '@/components/ui/Primitives';

const UPDATE_CHECK_COOLDOWN_MS = 60_000;
const PERIODIC_UPDATE_CHECK_MS = 60 * 60 * 1000;
const ACTIVATION_RELOAD_FALLBACK_MS = 2_500;

export interface RegisterSwCallbacks {
  immediate?: boolean;
  onNeedRefresh?: () => void;
  onRegisteredSW?: (swUrl: string, registration: ServiceWorkerRegistration | undefined) => void;
}

export type RegisterSwFn = (
  options?: RegisterSwCallbacks,
) => (reloadPage?: boolean) => Promise<void>;

/**
 * Applies a waiting (or already-activated) service worker update after explicit user
 * confirmation and reliably triggers a single page reload once the new controller takes over.
 */
export async function applyPwaUpdate(params: {
  updateSW?: ((reloadPage?: boolean) => Promise<void>) | null;
  registration?: ServiceWorkerRegistration | null;
  reload?: () => void;
  fallbackTimeoutMs?: number;
}): Promise<void> {
  const reloadFn =
    params.reload ??
    (() => {
      if (typeof window !== 'undefined' && window.location) {
        window.location.reload();
      }
    });

  const swContainer =
    typeof navigator !== 'undefined' && 'serviceWorker' in navigator
      ? navigator.serviceWorker
      : undefined;

  let didReload = false;
  let fallbackTimer: number | null = null;
  let waitingWorker: ServiceWorker | null = null;
  let installingWorker: ServiceWorker | null = null;

  let onControllerChange: (() => void) | null = null;
  let onWorkerStateChange: (() => void) | null = null;

  const cleanup = () => {
    if (fallbackTimer !== null && typeof window !== 'undefined' && typeof window.clearTimeout === 'function') {
      window.clearTimeout(fallbackTimer);
      fallbackTimer = null;
    }
    if (swContainer && onControllerChange) {
      swContainer.removeEventListener('controllerchange', onControllerChange);
    }
    if (waitingWorker && onWorkerStateChange) {
      waitingWorker.removeEventListener('statechange', onWorkerStateChange);
    }
    if (installingWorker && onWorkerStateChange) {
      installingWorker.removeEventListener('statechange', onWorkerStateChange);
    }
  };

  const triggerReloadOnce = () => {
    if (didReload) return;
    didReload = true;
    cleanup();
    reloadFn();
  };

  if (swContainer) {
    onControllerChange = () => {
      triggerReloadOnce();
    };
    swContainer.addEventListener('controllerchange', onControllerChange);
  }

  let reg = params.registration ?? null;
  if (!reg && swContainer && typeof swContainer.getRegistration === 'function') {
    reg = (await swContainer.getRegistration().catch(() => undefined)) ?? null;
  }

  waitingWorker = reg?.waiting ?? null;
  installingWorker = reg?.installing ?? null;

  if (waitingWorker) {
    onWorkerStateChange = () => {
      if (waitingWorker?.state === 'activated') {
        if (typeof window !== 'undefined' && typeof window.setTimeout === 'function') {
          window.setTimeout(() => triggerReloadOnce(), 150);
        } else {
          triggerReloadOnce();
        }
      }
    };
    waitingWorker.addEventListener('statechange', onWorkerStateChange);

    const timeoutMs = params.fallbackTimeoutMs ?? ACTIVATION_RELOAD_FALLBACK_MS;
    if (typeof window !== 'undefined' && typeof window.setTimeout === 'function') {
      fallbackTimer = window.setTimeout(() => {
        triggerReloadOnce();
      }, timeoutMs);
    }

    if (params.updateSW) {
      await params.updateSW(true).catch(() => {});
    }
    // Always post SKIP_WAITING directly to the current registration.waiting worker in case
    // workbox-window skipped binding or held an older registration reference.
    if (waitingWorker.state === 'installed' || waitingWorker.state === 'installing') {
      waitingWorker.postMessage({ type: 'SKIP_WAITING' });
    }
    return;
  }

  if (installingWorker) {
    onWorkerStateChange = () => {
      if (installingWorker?.state === 'installed') {
        installingWorker.postMessage({ type: 'SKIP_WAITING' });
      } else if (installingWorker?.state === 'activated') {
        triggerReloadOnce();
      }
    };
    installingWorker.addEventListener('statechange', onWorkerStateChange);
    const timeoutMs = params.fallbackTimeoutMs ?? ACTIVATION_RELOAD_FALLBACK_MS;
    if (typeof window !== 'undefined' && typeof window.setTimeout === 'function') {
      fallbackTimer = window.setTimeout(() => {
        triggerReloadOnce();
      }, timeoutMs);
    }
    if (params.updateSW) {
      await params.updateSW(true).catch(() => {});
    }
    return;
  }

  // No waiting or installing worker remains (e.g., already activated in another tab or
  // uncontrolled first-load activation): invoke updateSW if present and reload immediately
  // so the updated shell/assets are fetched.
  if (params.updateSW) {
    await params.updateSW(true).catch(() => {});
  }
  triggerReloadOnce();
}

/**
 * Registers the Workbox service worker in prompt mode and monitors for waiting updates
 * immediately, on visibility resume, and on a periodic interval.
 */
export function startPwaUpdateMonitor(params: {
  loadRegisterSw: () => Promise<{ registerSW: RegisterSwFn }>;
  onNeedRefresh: () => void;
  onUpdateReady: (
    trigger: (reloadPage?: boolean) => Promise<void>,
    registration?: ServiceWorkerRegistration,
  ) => void;
  cooldownMs?: number;
  intervalMs?: number;
}): () => void {
  let cancelled = false;
  let cleanupVisibility: (() => void) | null = null;
  let intervalId: number | null = null;
  let lastCheckedAt = 0;
  let latestRegistration: ServiceWorkerRegistration | undefined;
  const cooldownMs = params.cooldownMs ?? UPDATE_CHECK_COOLDOWN_MS;
  const intervalMs = params.intervalMs ?? PERIODIC_UPDATE_CHECK_MS;

  const triggerUpdateCheck = (registration?: ServiceWorkerRegistration) => {
    if (!registration || cancelled) return;
    if (registration.waiting) {
      params.onNeedRefresh();
      return;
    }
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    const now = Date.now();
    if (lastCheckedAt > 0 && now - lastCheckedAt < cooldownMs) return;
    lastCheckedAt = now;
    void registration.update().catch(() => {});
  };

  void params
    .loadRegisterSw()
    .then(({ registerSW }) => {
      if (cancelled) return;
      const updateSW = registerSW({
        immediate: true,
        onNeedRefresh() {
          if (!cancelled) params.onNeedRefresh();
        },
        onRegisteredSW(_swUrl, registration) {
          if (!registration || cancelled) return;
          latestRegistration = registration;
          params.onUpdateReady(updateSW, registration);
          if (typeof document !== 'undefined') {
            const onVisibility = () => {
              if (document.visibilityState === 'visible') {
                triggerUpdateCheck(registration);
              }
            };
            document.addEventListener('visibilitychange', onVisibility);
            cleanupVisibility = () =>
              document.removeEventListener('visibilitychange', onVisibility);
          }
          if (typeof window !== 'undefined' && typeof window.setInterval === 'function') {
            intervalId = window.setInterval(() => {
              triggerUpdateCheck(registration);
            }, intervalMs);
          }
          triggerUpdateCheck(registration);
        },
      });
      params.onUpdateReady(updateSW, latestRegistration);
    })
    .catch(() => {
      // Non-fatal if browser blocks service worker registration
    });

  return () => {
    cancelled = true;
    cleanupVisibility?.();
    if (intervalId !== null && typeof window !== 'undefined' && typeof window.clearInterval === 'function') {
      window.clearInterval(intervalId);
    }
  };
}

export function PwaUpdateBanner({
  onUpdateNow,
  updating = false,
}: {
  onUpdateNow: () => void;
  updating?: boolean;
}) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="bg-[#14243A] text-white px-4 py-2 text-xs flex flex-wrap items-center justify-center gap-3 no-print"
    >
      <span>{tr('A newer version of Alaiamman Chit Fund is ready.')}</span>
      <Button
        type="button"
        size="sm"
        variant="secondary"
        disabled={updating}
        icon={<RefreshCw className={`w-3.5 h-3.5 ${updating ? 'animate-spin' : ''}`} />}
        onClick={onUpdateNow}
      >
        {tr(updating ? 'Updating...' : 'Update Now')}
      </Button>
    </div>
  );
}

export function PwaUpdatePrompt() {
  const [needRefresh, setNeedRefresh] = useState(false);
  const [updating, setUpdating] = useState(false);
  const updateSwRef = useRef<((reloadPage?: boolean) => Promise<void>) | null>(null);
  const registrationRef = useRef<ServiceWorkerRegistration | undefined>(undefined);

  useEffect(() => {
    if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
    if (import.meta.env.DEV || import.meta.env.MODE === 'test') return;

    return startPwaUpdateMonitor({
      loadRegisterSw: () => import('virtual:pwa-register'),
      onNeedRefresh: () => setNeedRefresh(true),
      onUpdateReady: (trigger, registration) => {
        updateSwRef.current = trigger;
        if (registration) registrationRef.current = registration;
      },
    });
  }, []);

  if (!needRefresh) return null;

  const handleUpdateNow = () => {
    if (updating) return;
    setUpdating(true);
    void applyPwaUpdate({
      updateSW: updateSwRef.current,
      registration: registrationRef.current,
    });
  };

  return <PwaUpdateBanner updating={updating} onUpdateNow={handleUpdateNow} />;
}
