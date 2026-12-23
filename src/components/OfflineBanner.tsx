import { WifiOff } from 'lucide-react';
import { t as tr } from '@/lib/language';
import { useOnlineStatus } from '@/lib/pwa';

export function OfflineBanner() {
  const isOnline = useOnlineStatus();
  if (isOnline) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      className="bg-[#FFFBEB] border-b border-[#F59E0B]/40 text-[#92400E] px-4 py-2 text-xs font-medium flex items-center justify-center gap-2 no-print"
    >
      <WifiOff className="w-3.5 h-3.5 shrink-0 text-[#D97706]" />
      <span>{tr('You are offline. Reconnect to continue using live account information.')}</span>
    </div>
  );
}
