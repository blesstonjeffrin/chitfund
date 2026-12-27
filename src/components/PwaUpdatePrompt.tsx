import { useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { t as tr } from '@/lib/language';
import { Button } from '@/components/ui/Primitives';

const UPDATE_CHECK_COOLDOWN_MS = 60_000;
const PERIODIC_UPDATE_CHECK_MS = 60 * 60 * 1000;

export interface RegisterSwCallbacks {
  immediate?: boolean;
  onNeedRefresh?: () => void;
  onRegisteredSW?: (swUrl: string, registration: ServiceWorkerRegistration | undefined) => void;
}

export type RegisterSwFn = (
  options?: RegisterSwCallbacks,
) => (reloadPage?: boolean) => Promise<void>;

/**
 * Registers the Workbox service worker in prompt mode and monitors for waiting updates
 * immediately, on visibility resume, and on a periodic interval.
 */
export function startPwaUpdateMonitor(params: {
  loadRegisterSw: () => Promise<{ registerSW: RegisterSwFn }>;
  onNeedRefresh: () => void;
  onUpdateReady: (trigger: (reloadPage?: boolean) => Promise<void>) => void;
  cooldownMs?: number;
  intervalMs?: number;
}): () => void {
  let cancelled = false;
  let cleanupVisibility: (() => void) | null = null;
  let intervalId: number | null = null;
  let lastCheckedAt = 0;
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
      params.onUpdateReady(updateSW);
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

export function PwaUpdateBanner({ onUpdateNow }: { onUpdateNow: () => void }) {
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
        icon={<RefreshCw className="w-3.5 h-3.5" />}
        onClick={onUpdateNow}
      >
        {tr('Update Now')}
      </Button>
    </div>
  );
}

export function PwaUpdatePrompt() {
  const [needRefresh, setNeedRefresh] = useState(false);
  const updateSwRef = useRef<((reloadPage?: boolean) => Promise<void>) | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
    if (import.meta.env.DEV || import.meta.env.MODE === 'test') return;

    return startPwaUpdateMonitor({
      loadRegisterSw: () => import('virtual:pwa-register'),
      onNeedRefresh: () => setNeedRefresh(true),
      onUpdateReady: (trigger) => {
        updateSwRef.current = trigger;
      },
    });
  }, []);

  if (!needRefresh) return null;

  return <PwaUpdateBanner onUpdateNow={() => void updateSwRef.current?.(true)} />;
}
