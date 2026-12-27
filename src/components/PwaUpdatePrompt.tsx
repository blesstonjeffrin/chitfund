import { useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { t as tr } from '@/lib/language';
import { Button } from '@/components/ui/Primitives';

const UPDATE_CHECK_COOLDOWN_MS = 60_000;
const PERIODIC_UPDATE_CHECK_MS = 60 * 60 * 1000;

export function PwaUpdatePrompt() {
  const [needRefresh, setNeedRefresh] = useState(false);
  const updateSwRef = useRef<((reloadPage?: boolean) => Promise<void>) | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
    if (import.meta.env.DEV || import.meta.env.MODE === 'test') return;

    let cancelled = false;
    let cleanupVisibility: (() => void) | null = null;
    let intervalId: number | null = null;
    let lastCheckedAt = 0;

    const triggerUpdateCheck = (registration?: ServiceWorkerRegistration) => {
      if (!registration || cancelled) return;
      if (registration.waiting) {
        setNeedRefresh(true);
        return;
      }
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      const now = Date.now();
      if (now - lastCheckedAt < UPDATE_CHECK_COOLDOWN_MS) return;
      lastCheckedAt = now;
      void registration.update().catch(() => {});
    };

    void import('virtual:pwa-register')
      .then(({ registerSW }) => {
        if (cancelled) return;
        const updateSW = registerSW({
          immediate: true,
          onNeedRefresh() {
            if (!cancelled) setNeedRefresh(true);
          },
          onRegisteredSW(_swUrl, registration) {
            if (!registration || cancelled) return;
            if (registration.waiting) {
              setNeedRefresh(true);
            }
            const onVisibility = () => {
              if (document.visibilityState === 'visible') {
                triggerUpdateCheck(registration);
              }
            };
            document.addEventListener('visibilitychange', onVisibility);
            cleanupVisibility = () =>
              document.removeEventListener('visibilitychange', onVisibility);
            intervalId = window.setInterval(() => {
              triggerUpdateCheck(registration);
            }, PERIODIC_UPDATE_CHECK_MS);
            triggerUpdateCheck(registration);
          },
        });
        updateSwRef.current = updateSW;
      })
      .catch(() => {
        // Non-fatal if browser blocks service worker registration
      });

    return () => {
      cancelled = true;
      cleanupVisibility?.();
      if (intervalId !== null) {
        window.clearInterval(intervalId);
      }
    };
  }, []);

  if (!needRefresh) return null;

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
        onClick={() => void updateSwRef.current?.(true)}
      >
        {tr('Update Now')}
      </Button>
    </div>
  );
}
