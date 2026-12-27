-- Alai Amman Chit Fund — Migration 010: Expandable E-Series Fixed Chit (E-20 & E-25)
-- Target Project: dxbthtswkzqzekgwyyqx (test ONLY on isolated local DB until production approval)
-- Additive migration adding Series E, per-group plan/duration/capacity tracking (with no max limit),
-- explicit per-group monthly schedules (initial + admin-configured extension months), and extension audit logs,
-- while preserving all existing Series A–D records, calculations, and constraints.

BEGIN;

-- 1. Allow series_code = 'E' in fixed_series and seed Series E metadata (separate from A–D).
ALTER TABLE public.fixed_series
  DROP CONSTRAINT IF EXISTS fixed_series_series_code_check,
  ADD CONSTRAINT fixed_series_series_code_check CHECK (series_code IN ('A', 'B', 'C', 'D', 'E'));

INSERT INTO public.fixed_series (
  id, series_code, name, chit_value_paise, payout_paise, company_cut_paise, duration_months, multiplier_from_a
) VALUES (
  5, 'E', 'Series E (₹5 Lakh Expandable)', 50000000, 50000000, 0, 20, 5
)
ON CONFLICT (series_code) DO UPDATE
SET name = EXCLUDED.name,
    chit_value_paise = EXCLUDED.chit_value_paise,
    payout_paise = EXCLUDED.payout_paise,
    company_cut_paise = EXCLUDED.company_cut_paise,
    duration_months = EXCLUDED.duration_months,
    multiplier_from_a = EXCLUDED.multiplier_from_a,
    updated_at = NOW();

SELECT setval(
  pg_get_serial_sequence('public.fixed_series', 'id'),
  GREATEST((SELECT COALESCE(MAX(id), 1) FROM public.fixed_series), 5),
  TRUE
);

-- 2. Remove hardcoded <= 20 upper month limits so E-25 (min 25) and extended E-20/E-25 plans have no artificial max.
ALTER TABLE public.fixed_schedule
  DROP CONSTRAINT IF EXISTS fixed_schedule_month_number_check,
  ADD CONSTRAINT fixed_schedule_month_number_check CHECK (month_number >= 1);

ALTER TABLE public.fixed_customers
  DROP CONSTRAINT IF EXISTS fixed_customers_withdrawal_month_check,
  ADD CONSTRAINT fixed_customers_withdrawal_month_check
    CHECK (withdrawal_month IS NULL OR withdrawal_month >= 2);

ALTER TABLE public.fixed_dues
  DROP CONSTRAINT IF EXISTS fixed_dues_month_number_check,
  ADD CONSTRAINT fixed_dues_month_number_check CHECK (month_number >= 1);

-- 3. Extend fixed_groups with plan_code, duration_months, and member_capacity (preserving A–D defaults at 20).
ALTER TABLE public.fixed_groups
  ADD COLUMN IF NOT EXISTS plan_code VARCHAR(20) NOT NULL DEFAULT 'STANDARD_20',
  ADD COLUMN IF NOT EXISTS duration_months INTEGER NOT NULL DEFAULT 20,
  ADD COLUMN IF NOT EXISTS member_capacity INTEGER NOT NULL DEFAULT 20;

ALTER TABLE public.fixed_groups
  DROP CONSTRAINT IF EXISTS fixed_groups_plan_code_check,
  ADD CONSTRAINT fixed_groups_plan_code_check CHECK (plan_code IN ('STANDARD_20', 'E20', 'E25')),
  DROP CONSTRAINT IF EXISTS fixed_groups_plan_bounds_check,
  ADD CONSTRAINT fixed_groups_plan_bounds_check CHECK (
    (series_code IN ('A', 'B', 'C', 'D') AND plan_code = 'STANDARD_20' AND duration_months = 20 AND member_capacity = 20)
    OR (series_code = 'E' AND plan_code = 'E20' AND duration_months >= 20 AND member_capacity >= 20)
    OR (series_code = 'E' AND plan_code = 'E25' AND duration_months >= 25 AND member_capacity >= 25)
  );

-- 4. Per-group explicit monthly schedule table for E-Series (initial 20/25 months + explicit extensions).
CREATE TABLE IF NOT EXISTS public.fixed_group_schedule (
  id BIGSERIAL PRIMARY KEY,
  fixed_group_id BIGINT NOT NULL REFERENCES public.fixed_groups(id),
  month_number INTEGER NOT NULL CHECK (month_number >= 1),
  before_amount_paise BIGINT NOT NULL CHECK (before_amount_paise > 0 AND before_amount_paise % 100 = 0),
  after_amount_paise BIGINT NOT NULL CHECK (after_amount_paise > 0 AND after_amount_paise % 100 = 0),
  payout_amount_paise BIGINT NOT NULL CHECK (payout_amount_paise > 0 AND payout_amount_paise % 100 = 0),
  is_extension BOOLEAN NOT NULL DEFAULT FALSE,
  notes TEXT,
  created_by BIGINT REFERENCES public.users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT fixed_group_schedule_group_month_key UNIQUE (fixed_group_id, month_number)
);

CREATE INDEX IF NOT EXISTS idx_fixed_group_schedule_fixed_group_id
  ON public.fixed_group_schedule(fixed_group_id);

CREATE INDEX IF NOT EXISTS idx_fixed_group_schedule_created_by
  ON public.fixed_group_schedule(created_by)
  WHERE created_by IS NOT NULL;

-- 5. Audit history table for explicit E-Series duration, capacity, and schedule extensions.
CREATE TABLE IF NOT EXISTS public.fixed_group_extension_logs (
  id BIGSERIAL PRIMARY KEY,
  fixed_group_id BIGINT NOT NULL REFERENCES public.fixed_groups(id),
  action_type VARCHAR(40) NOT NULL CHECK (action_type IN ('EXTEND_MONTH', 'EXTEND_CAPACITY', 'UPDATE_EXTENSION_SCHEDULE')),
  previous_duration_months INTEGER NOT NULL CHECK (previous_duration_months >= 20),
  new_duration_months INTEGER NOT NULL CHECK (new_duration_months >= 20),
  previous_capacity INTEGER NOT NULL CHECK (previous_capacity >= 20),
  new_capacity INTEGER NOT NULL CHECK (new_capacity >= 20),
  month_number INTEGER,
  before_amount_paise BIGINT,
  after_amount_paise BIGINT,
  payout_amount_paise BIGINT,
  reason TEXT NOT NULL,
  changed_by BIGINT REFERENCES public.users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_fixed_group_extension_logs_fixed_group_id
  ON public.fixed_group_extension_logs(fixed_group_id);

CREATE INDEX IF NOT EXISTS idx_fixed_group_extension_logs_changed_by
  ON public.fixed_group_extension_logs(changed_by)
  WHERE changed_by IS NOT NULL;

-- 6. Enforce RLS and least-privilege lockdown matching Migration 004 & 009.
ALTER TABLE public.fixed_group_schedule ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.fixed_group_extension_logs ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
  public.fixed_group_schedule,
  public.fixed_group_extension_logs
  FROM PUBLIC, anon, authenticated;

GRANT ALL ON TABLE
  public.fixed_group_schedule,
  public.fixed_group_extension_logs
  TO postgres, service_role;

REVOKE ALL ON SEQUENCE
  public.fixed_group_schedule_id_seq,
  public.fixed_group_extension_logs_id_seq
  FROM PUBLIC, anon, authenticated;

GRANT ALL ON SEQUENCE
  public.fixed_group_schedule_id_seq,
  public.fixed_group_extension_logs_id_seq
  TO postgres, service_role;

COMMIT;
