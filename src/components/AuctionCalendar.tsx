import { t as tr } from '@/lib/language';
import React, { useEffect, useState } from 'react';
import { CalendarDays } from 'lucide-react';
import { formatDateDDMMYYYY } from '@shared/businessDate';
import { api } from '@/lib/api';
import { Button, ErrorBanner, Tabs } from '@/components/ui/Primitives';

type Auction = {
  id: number;
  bid_group_id: number;
  group_name: string;
  month_number: number;
  auction_date: string;
  auction_time: string | null;
  status: string;
};

export function AuctionCalendar({ today, onOpen, disabled }: {
  today: string;
  onOpen: (group: number, month: number) => void;
  disabled: boolean;
}) {
  const [rows, setRows] = useState<Auction[]>([]);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<'today' | 'upcoming' | 'past' | 'completed'>('today');
  useEffect(() => {
    let active = true;
    api.get<{ auctions: Auction[] }>('/api/bid-chit/auctions/calendar')
      .then(({ auctions }) => { if (active) setRows(auctions); })
      .catch(() => { if (active) setError(tr("Could not load the auction calendar. Refresh to retry.")); });
    return () => { active = false; };
  }, []);
  const open = rows.filter((r) => r.status !== 'FINALIZED');
  const lists = {
    today: open.filter((r) => r.auction_date === today),
    upcoming: open.filter((r) => r.auction_date > today),
    past: open.filter((r) => r.auction_date < today),
    completed: rows.filter((r) => r.status === 'FINALIZED').reverse(),
  };
  if (error) return <ErrorBanner message={error} />;
  return (
    <details className="rounded-lg border border-slate-200 bg-white">
      <summary className="cursor-pointer p-3 text-sm font-semibold text-[#244A73]">
        <CalendarDays className="inline mx-2" size={17} />
        {tr("Auction calendar ·")} {lists.today.length} {tr("today ·")} {lists.upcoming.length} {tr("upcoming")}
        {lists.past.length > 0 && <span className="text-amber-800"> · {lists.past.length} {tr("past auctions")}</span>}
      </summary>
      <div className="px-3 pb-2">
        <Tabs active={filter} onChange={setFilter} tabs={[
          { id: 'today', label: tr("Today"), count: lists.today.length },
          { id: 'upcoming', label: tr("Upcoming"), count: lists.upcoming.length },
          { id: 'past', label: tr("Past auctions"), count: lists.past.length },
          { id: 'completed', label: tr("Completed"), count: lists.completed.length },
        ]} />
        <div className="max-h-56 overflow-auto divide-y divide-slate-100 text-sm">
          {!lists[filter].length && <p className="py-3 text-slate-500">{tr("No auctions here.")}</p>}
          {lists[filter].map((r) => (
            <div key={r.id} className="flex flex-wrap items-center justify-between py-2 gap-2">
              <span>{r.group_name} {tr("· Month")} {r.month_number}</span>
              <span className="ml-auto">{formatDateDDMMYYYY(r.auction_date)} {r.auction_time && r.auction_time + ' IST'}</span>
              <Button variant="secondary" size="sm" disabled={disabled} onClick={(e) => {
                e.currentTarget.closest('details')?.removeAttribute('open');
                onOpen(r.bid_group_id, r.month_number);
              }}>{tr("Open")}</Button>
            </div>
          ))}
        </div>
      </div>
    </details>
  );
}
