import { useState } from 'react';
import { Download } from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { getMonthlyBill } from '@/lib/installmentReceipt';
import { downloadBillReceiptImage } from '@/lib/billImageGenerator';
import { t } from '@/lib/language';
import { Button } from './ui/Primitives';

export function BillButton({ category, dueId }: { category: 'FIXED' | 'BID'; dueId: number }) {
  const { hasPermission } = useAuth();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  if (!hasPermission('receipts.view')) return null;
  return <div>
    <Button type="button" size="sm" variant="secondary" loading={busy} icon={<Download size={16}/>}
      onClick={async event => {
        event.stopPropagation();
        setBusy(true);
        setError('');
        try {
          await downloadBillReceiptImage(await getMonthlyBill(category, dueId));
        } catch (err) {
          setError((err as Error).message);
        } finally {
          setBusy(false);
        }
      }}>{t('Download Bill')}</Button>
    {error && <p role="alert" className="text-xs text-red-700">{error}</p>}
  </div>;
}
