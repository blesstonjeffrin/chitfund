import React, { useState } from 'react';
import { FileText, Loader2 } from 'lucide-react';
import { buildPaymentReceiptWhatsAppLink } from '@shared/reminders';
import { getInstallmentReceipt } from '@/lib/installmentReceipt';
import type { ReceiptPdfPayload } from '@/lib/pdfGenerator';
import { t as tr } from '@/lib/language';

/**
 * Recognizable inline WhatsApp SVG icon for compact payment-row sharing triggers.
 */
export function WhatsAppGlyph({ className = 'w-4 h-4' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="currentColor"
      aria-hidden="true"
      className={className}
    >
      <path d="M20.52 3.48A11.86 11.86 0 0 0 12.06 0C5.49 0 .14 5.35.14 11.92c0 2.1.55 4.15 1.59 5.96L0 24l6.29-1.65a11.88 11.88 0 0 0 5.77 1.47h.01c6.57 0 11.92-5.35 11.92-11.92 0-3.18-1.24-6.17-3.47-8.42ZM12.06 21.8h-.01a9.87 9.87 0 0 1-5.04-1.38l-.36-.21-3.73.98 1-3.64-.24-.37a9.88 9.88 0 0 1-1.52-5.26c0-5.45 4.44-9.89 9.9-9.89 2.64 0 5.13 1.03 7 2.9a9.83 9.83 0 0 1 2.9 7c0 5.45-4.44 9.87-9.9 9.87Zm5.42-7.41c-.3-.15-1.76-.87-2.03-.97-.27-.1-.47-.15-.67.15-.2.3-.77.97-.94 1.17-.17.2-.35.22-.65.07-.3-.15-1.26-.46-2.4-1.48-.89-.79-1.49-1.77-1.66-2.07-.17-.3-.02-.46.13-.61.13-.13.3-.35.45-.52.15-.17.2-.3.3-.5.1-.2.05-.37-.02-.52-.07-.15-.67-1.61-.92-2.2-.24-.58-.49-.5-.67-.51h-.57c-.2 0-.52.07-.79.37-.27.3-1.04 1.02-1.04 2.48s1.07 2.88 1.22 3.08c.15.2 2.1 3.21 5.09 4.5.71.31 1.27.49 1.7.63.72.23 1.37.2 1.88.12.57-.09 1.76-.72 2.01-1.41.25-.7.25-1.3.17-1.42-.07-.12-.27-.2-.57-.35Z" />
    </svg>
  );
}

export interface ReceiptWhatsAppActionsProps {
  receiptId?: number | null;
  receiptPayload?: ReceiptPdfPayload | null;
  memberNumber?: string | null;
  groupCode?: string | null;
  customerName?: string | null;
  customerMobile?: string | null;
  amountPaise: number;
  paymentDate?: string | null;
  receiptNumber?: string | null;
  groupName?: string | null;
  monthNumber?: number | null;
  transactionRef?: string | null;
  compact?: boolean;
  onError?: (message: string) => void;
  onSuccess?: (message: string) => void;
}

export interface WhatsAppShareButtonProps {
  result:
    | { ok: true; url: string; phone?: string; message?: string }
    | { ok: false; error: string };
  compact?: boolean;
  disabled?: boolean;
  title?: string;
  onError?: (message: string) => void;
  onSuccess?: (message: string) => void;
  successNotice?: string;
}

/**
 * Reusable WhatsApp click-to-chat icon button matching the design system.
 * Uses native synchronous <a href> navigation when valid and surfaces clear
 * errors when the customer's mobile number is missing or invalid.
 */
export function WhatsAppShareButton({
  result,
  compact = false,
  disabled = false,
  title,
  onError,
  onSuccess,
  successNotice,
}: WhatsAppShareButtonProps) {
  const label = title || tr('Share Receipt via WhatsApp');
  const waButtonClasses = `inline-flex items-center justify-center align-middle border border-[#16A34A]/30 bg-[#25D366]/15 text-[#15803D] hover:bg-[#25D366] hover:text-white transition-colors cursor-pointer shrink-0 disabled:opacity-50 disabled:cursor-not-allowed ${
    compact
      ? 'w-9 h-9 sm:w-8 sm:h-8 min-w-9 min-h-9 sm:min-w-8 sm:min-h-8 rounded-md'
      : 'w-11 h-11 sm:w-10 sm:h-10 min-w-11 min-h-11 sm:min-w-10 sm:min-h-10 rounded-lg'
  }`;

  if (result.ok && !disabled) {
    return (
      <a
        href={result.url}
        target="_blank"
        rel="noopener noreferrer"
        onClick={() => {
          onSuccess?.(
            successNotice ||
              tr('WhatsApp chat opened. Please attach the downloaded receipt manually if needed.'),
          );
        }}
        title={label}
        aria-label={label}
        className={waButtonClasses}
      >
        <WhatsAppGlyph className="w-4 h-4 sm:w-[18px] sm:h-[18px] shrink-0" />
      </a>
    );
  }

  return (
    <button
      type="button"
      disabled={disabled}
      onClick={() => {
        if (!result.ok) onError?.(result.error);
      }}
      title={label}
      aria-label={label}
      className={waButtonClasses}
    >
      <WhatsAppGlyph className="w-4 h-4 sm:w-[18px] sm:h-[18px] shrink-0" />
    </button>
  );
}

/**
 * Displays two adjacent actions for any payment receipt record:
 * [ Download Receipt PDF ] [ WhatsApp Icon ]
 */
export function ReceiptWhatsAppActions({
  receiptId,
  receiptPayload,
  memberNumber,
  groupCode,
  customerName,
  customerMobile,
  amountPaise,
  paymentDate,
  receiptNumber,
  groupName,
  monthNumber,
  transactionRef,
  compact = false,
  onError,
  onSuccess,
}: ReceiptWhatsAppActionsProps) {
  const [downloading, setDownloading] = useState(false);

  const handleDownloadPdf = async () => {
    if (downloading) return;
    setDownloading(true);
    try {
      let payload = receiptPayload ?? null;
      if (!payload) {
        if (!receiptId || !Number.isFinite(receiptId) || receiptId <= 0) {
          throw new Error(tr('Receipt details are missing for this payment record.'));
        }
        payload = await getInstallmentReceipt(receiptId, { memberNumber, groupCode });
      }
      const { downloadReceiptPdf } = await import('@/lib/pdfGenerator');
      downloadReceiptPdf(payload);
      onSuccess?.(`${tr('PDF receipt downloaded')}${payload.receiptNumber ? ` (${payload.receiptNumber}.pdf)` : ''}.`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : tr('Failed to download payment receipt PDF.');
      onError?.(msg);
    } finally {
      setDownloading(false);
    }
  };

  const wa = buildPaymentReceiptWhatsAppLink({
    customerName: customerName || receiptPayload?.customerName,
    customerMobile: customerMobile ?? receiptPayload?.customerMobile,
    amountPaise: amountPaise || receiptPayload?.amountPaise || 0,
    paymentDate: paymentDate || receiptPayload?.issuedDate || '',
    receiptNumber: receiptNumber ?? receiptPayload?.receiptNumber,
    groupName: groupName ?? receiptPayload?.groupName,
    monthNumber: monthNumber ?? receiptPayload?.monthNumber,
    transactionRef: transactionRef ?? receiptPayload?.transactionRef,
  });

  const hasReceipt = Boolean(receiptPayload || (receiptId && receiptId > 0));

  return (
    <div className="inline-flex flex-wrap items-center gap-1.5 max-w-full">
      {hasReceipt && (
        <button
          type="button"
          onClick={() => void handleDownloadPdf()}
          disabled={downloading}
          title={tr('Download Payment Receipt')}
          aria-label={tr('Download Payment Receipt')}
          className={`inline-flex items-center justify-center gap-1.5 rounded-md border border-[#CBD5E1] bg-white text-[#14243A] hover:bg-[#F1F5F9] hover:border-[#94A3B8] font-semibold transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed whitespace-nowrap ${
            compact ? 'px-2.5 py-1.5 text-[11px] min-h-9 sm:min-h-8' : 'px-3 py-2 text-xs min-h-11 sm:min-h-10'
          }`}
        >
          {downloading ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin text-[#B91C1C]" />
          ) : (
            <FileText className="w-3.5 h-3.5 text-[#B91C1C] shrink-0" />
          )}
          <span>{tr('Download Receipt PDF')}</span>
        </button>
      )}

      <WhatsAppShareButton
        result={wa}
        compact={compact}
        onError={onError}
        onSuccess={onSuccess}
        successNotice={tr('WhatsApp chat opened. Please attach the downloaded receipt manually if needed.')}
      />
    </div>
  );
}
