-- Alai Amman Chit Fund — Migration 007: Corrective Storage Bucket Limit Reconciliation & Persistent Rate Limits
-- Target Project: dxbthtswkzqzekgwyyqx
-- Note: Preserves 001–006 unmodified. Live DB already held 006 table/category/settings changes;
--       this corrective migration reconciles the storage bucket 2 MB ceiling and adds durable rate-limit state.

-- 1. Reconcile private KYC bucket `kyc-documents` file size ceiling to exact 2 MB (2,097,152 bytes).
--    Preserves existing bucket and all previously stored KYC objects without deletion.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'storage' AND table_name = 'buckets'
  ) THEN
    UPDATE storage.buckets
    SET public = FALSE,
        file_size_limit = 2097152,
        allowed_mime_types = ARRAY['image/jpeg', 'image/png', 'application/pdf']
    WHERE id = 'kyc-documents';
  END IF;
END $$;

-- 2. Add PostgreSQL-backed persistent rate-limit window table for Vercel serverless consistency (AUD-05).
CREATE TABLE IF NOT EXISTS public.api_rate_limits (
  rate_key TEXT PRIMARY KEY,
  hits INTEGER NOT NULL DEFAULT 1,
  window_start TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  reset_at TIMESTAMPTZ NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_api_rate_limits_reset_at
  ON public.api_rate_limits(reset_at);

ALTER TABLE public.api_rate_limits ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.api_rate_limits FROM PUBLIC, anon, authenticated;
GRANT ALL ON TABLE public.api_rate_limits TO postgres, service_role;
