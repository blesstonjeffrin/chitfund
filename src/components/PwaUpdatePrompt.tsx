import { useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { t as tr } from '@/lib/language';
import { Button } from '@/components/ui/Primitives';

export function PwaUpdatePrompt() {
  const [needRefresh, setNeedRefresh] = useState(false);
  const updateSwRef = useRef<((reloadPage?: boolean) => Promise<void>) | null>(null);

  useEffect(() => {
    if (typeof window === 'undefined' || !('serviceWorker' in navigator)) return;
    if (import.meta.env.DEV || import.meta.env.MODE === 'test') return;

    let cancelled = false;
    void import('virtual:pwa-register')
      .then(({ registerSW }) => {
        if (cancelled) return;
        const updateSW = registerSW({
          immediate: false,
          onNeedRefresh() {
            if (!cancelled) setNeedRefresh(true);
          },
        });
        updateSwRef.current = updateSW;
      })
      .catch(() => {
        // Non-fatal if browser blocks service worker registration
      });

    return () => {
      cancelled = true;
    };
  }, []);

  if (!needRefresh) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="bg-[#14243A] text-white px-4 py-2 text-xs flex flex-wrap items-center justify-center gap-3 no-print"
    >
      <span>{tr('A newer version of Alai Amman Chit Fund is ready.')}</span>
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
