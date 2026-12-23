-- Alai Amman Chit Fund — Migration 008: Targeted Foreign Key Covering Indexes (AUD-11)
-- Preserves all existing indexes without speculative drops on a low-traffic snapshot;
-- adds covering indexes for operational lookup/reversal foreign keys.

CREATE INDEX IF NOT EXISTS idx_payouts_bid_member_id
  ON public.payouts(bid_member_id)
  WHERE bid_member_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_payments_reversed_payment_id
  ON public.payments(reversed_payment_id)
  WHERE reversed_payment_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_kyc_audit_logs_document_id
  ON public.kyc_audit_logs(document_id)
  WHERE document_id IS NOT NULL;
