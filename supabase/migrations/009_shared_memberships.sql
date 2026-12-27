-- Alai Amman Chit Fund — Migration 009: Shared Membership Support
-- Target Project: dxbthtswkzqzekgwyyqx (apply ONLY to isolated test DB until production execution is explicitly approved)
-- Additive migration introducing shared two-holder memberships, per-holder due/payout allocations,
-- and effective-dated share change history while preserving all existing single-holder records.

BEGIN;

-- 1. Extend fixed_customers for optional two-holder shared memberships (1 row = 1 capacity slot).
ALTER TABLE public.fixed_customers
  ADD COLUMN IF NOT EXISTS is_shared BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS secondary_customer_id BIGINT REFERENCES public.customers(id),
  ADD COLUMN IF NOT EXISTS secondary_slot_holder_name VARCHAR(255),
  ADD COLUMN IF NOT EXISTS primary_share_pct SMALLINT NOT NULL DEFAULT 100,
  ADD COLUMN IF NOT EXISTS secondary_share_pct SMALLINT NOT NULL DEFAULT 0;

ALTER TABLE public.fixed_customers
  DROP CONSTRAINT IF EXISTS fixed_customers_share_pct_sum_check,
  ADD CONSTRAINT fixed_customers_share_pct_sum_check
    CHECK (primary_share_pct + secondary_share_pct = 100),
  DROP CONSTRAINT IF EXISTS fixed_customers_shared_consistency_check,
  ADD CONSTRAINT fixed_customers_shared_consistency_check
    CHECK (
      (
        NOT is_shared
        AND secondary_customer_id IS NULL
        AND primary_share_pct = 100
        AND secondary_share_pct = 0
      )
      OR (
        is_shared
        AND secondary_customer_id IS NOT NULL
        AND secondary_customer_id <> customer_id
        AND primary_share_pct BETWEEN 1 AND 99
        AND secondary_share_pct BETWEEN 1 AND 99
      )
    );

CREATE INDEX IF NOT EXISTS idx_fixed_customers_secondary_customer_id
  ON public.fixed_customers(secondary_customer_id)
  WHERE secondary_customer_id IS NOT NULL;

-- 2. Extend bid_members for optional two-holder shared memberships (1 row = 1 auction/capacity slot).
ALTER TABLE public.bid_members
  ADD COLUMN IF NOT EXISTS is_shared BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS secondary_customer_id BIGINT REFERENCES public.customers(id),
  ADD COLUMN IF NOT EXISTS secondary_slot_holder_name VARCHAR(255),
  ADD COLUMN IF NOT EXISTS primary_share_pct SMALLINT NOT NULL DEFAULT 100,
  ADD COLUMN IF NOT EXISTS secondary_share_pct SMALLINT NOT NULL DEFAULT 0;

ALTER TABLE public.bid_members
  DROP CONSTRAINT IF EXISTS bid_members_share_pct_sum_check,
  ADD CONSTRAINT bid_members_share_pct_sum_check
    CHECK (primary_share_pct + secondary_share_pct = 100),
  DROP CONSTRAINT IF EXISTS bid_members_shared_consistency_check,
  ADD CONSTRAINT bid_members_shared_consistency_check
    CHECK (
      (
        NOT is_shared
        AND secondary_customer_id IS NULL
        AND primary_share_pct = 100
        AND secondary_share_pct = 0
      )
      OR (
        is_shared
        AND secondary_customer_id IS NOT NULL
        AND secondary_customer_id <> customer_id
        AND primary_share_pct BETWEEN 1 AND 99
        AND secondary_share_pct BETWEEN 1 AND 99
      )
    );

CREATE INDEX IF NOT EXISTS idx_bid_members_secondary_customer_id
  ON public.bid_members(secondary_customer_id)
  WHERE secondary_customer_id IS NOT NULL;

-- 3. Per-holder monthly due share allocations for shared memberships.
--    Parent fixed_dues / member_dues keep 1 row per membership per month for group accounting.
CREATE TABLE IF NOT EXISTS public.shared_due_allocations (
  id BIGSERIAL PRIMARY KEY,
  chit_category VARCHAR(10) NOT NULL CHECK (chit_category IN ('FIXED', 'BID')),
  fixed_due_id BIGINT REFERENCES public.fixed_dues(id),
  member_due_id BIGINT REFERENCES public.member_dues(id),
  holder_position SMALLINT NOT NULL CHECK (holder_position IN (1, 2)),
  customer_id BIGINT NOT NULL REFERENCES public.customers(id),
  slot_holder_name VARCHAR(255),
  share_pct SMALLINT NOT NULL CHECK (share_pct BETWEEN 1 AND 99),
  allocated_paise BIGINT NOT NULL CHECK (allocated_paise >= 0 AND allocated_paise % 100 = 0),
  amount_paid_paise BIGINT NOT NULL DEFAULT 0 CHECK (amount_paid_paise >= 0),
  status VARCHAR(30) NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PAID', 'PENDING', 'PARTIALLY_PAID', 'OVERDUE', 'COMPANY_RESERVED', 'PAYOUT_COMPLETED')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT shared_due_allocations_target_check CHECK (
    (chit_category = 'FIXED' AND fixed_due_id IS NOT NULL AND member_due_id IS NULL)
    OR (chit_category = 'BID' AND member_due_id IS NOT NULL AND fixed_due_id IS NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS ux_shared_due_allocations_fixed
  ON public.shared_due_allocations(fixed_due_id, holder_position)
  WHERE fixed_due_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS ux_shared_due_allocations_bid
  ON public.shared_due_allocations(member_due_id, holder_position)
  WHERE member_due_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_shared_due_allocations_customer_id
  ON public.shared_due_allocations(customer_id);

CREATE INDEX IF NOT EXISTS idx_shared_due_allocations_fixed_due_id
  ON public.shared_due_allocations(fixed_due_id)
  WHERE fixed_due_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_shared_due_allocations_member_due_id
  ON public.shared_due_allocations(member_due_id)
  WHERE member_due_id IS NOT NULL;

-- 4. Link payments cleanly to the paying holder's shared allocation row (nullable for single-holder rows).
ALTER TABLE public.payments
  ADD COLUMN IF NOT EXISTS shared_due_allocation_id BIGINT REFERENCES public.shared_due_allocations(id);

CREATE INDEX IF NOT EXISTS idx_payments_shared_due_allocation_id
  ON public.payments(shared_due_allocation_id)
  WHERE shared_due_allocation_id IS NOT NULL;

-- 5. Per-holder payout entitlement splits (preserves 1 payout event per winning Fixed/Bid slot).
CREATE TABLE IF NOT EXISTS public.shared_payout_allocations (
  id BIGSERIAL PRIMARY KEY,
  payout_id BIGINT NOT NULL REFERENCES public.payouts(id),
  holder_position SMALLINT NOT NULL CHECK (holder_position IN (1, 2)),
  customer_id BIGINT NOT NULL REFERENCES public.customers(id),
  slot_holder_name VARCHAR(255),
  share_pct SMALLINT NOT NULL CHECK (share_pct BETWEEN 1 AND 99),
  entitlement_paise BIGINT NOT NULL CHECK (entitlement_paise > 0 AND entitlement_paise % 100 = 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT shared_payout_allocations_payout_holder_key UNIQUE (payout_id, holder_position)
);

CREATE INDEX IF NOT EXISTS idx_shared_payout_allocations_customer_id
  ON public.shared_payout_allocations(customer_id);

-- 6. Effective-dated audit trail for shared membership percentage updates.
CREATE TABLE IF NOT EXISTS public.shared_membership_share_history (
  id BIGSERIAL PRIMARY KEY,
  chit_category VARCHAR(10) NOT NULL CHECK (chit_category IN ('FIXED', 'BID')),
  fixed_customer_id BIGINT REFERENCES public.fixed_customers(id),
  bid_member_id BIGINT REFERENCES public.bid_members(id),
  effective_from_month INTEGER NOT NULL CHECK (effective_from_month >= 1),
  effective_date DATE NOT NULL,
  previous_primary_pct SMALLINT NOT NULL CHECK (previous_primary_pct BETWEEN 1 AND 99),
  previous_secondary_pct SMALLINT NOT NULL CHECK (previous_secondary_pct BETWEEN 1 AND 99),
  new_primary_pct SMALLINT NOT NULL CHECK (new_primary_pct BETWEEN 1 AND 99),
  new_secondary_pct SMALLINT NOT NULL CHECK (new_secondary_pct BETWEEN 1 AND 99),
  reason TEXT NOT NULL,
  changed_by BIGINT REFERENCES public.users(id),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT shared_membership_share_history_pct_sum_check CHECK (
    previous_primary_pct + previous_secondary_pct = 100
    AND new_primary_pct + new_secondary_pct = 100
  ),
  CONSTRAINT shared_membership_share_history_target_check CHECK (
    (chit_category = 'FIXED' AND fixed_customer_id IS NOT NULL AND bid_member_id IS NULL)
    OR (chit_category = 'BID' AND bid_member_id IS NOT NULL AND fixed_customer_id IS NULL)
  )
);

CREATE INDEX IF NOT EXISTS idx_shared_membership_share_history_fixed
  ON public.shared_membership_share_history(fixed_customer_id)
  WHERE fixed_customer_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_shared_membership_share_history_bid
  ON public.shared_membership_share_history(bid_member_id)
  WHERE bid_member_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_shared_membership_share_history_changed_by
  ON public.shared_membership_share_history(changed_by)
  WHERE changed_by IS NOT NULL;

-- 7. Enforce RLS and least-privilege lockdown matching Migration 004.
ALTER TABLE public.shared_due_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shared_payout_allocations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.shared_membership_share_history ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE
  public.shared_due_allocations,
  public.shared_payout_allocations,
  public.shared_membership_share_history
  FROM PUBLIC, anon, authenticated;

GRANT ALL ON TABLE
  public.shared_due_allocations,
  public.shared_payout_allocations,
  public.shared_membership_share_history
  TO postgres, service_role;

REVOKE ALL ON SEQUENCE
  public.shared_due_allocations_id_seq,
  public.shared_payout_allocations_id_seq,
  public.shared_membership_share_history_id_seq
  FROM PUBLIC, anon, authenticated;

GRANT ALL ON SEQUENCE
  public.shared_due_allocations_id_seq,
  public.shared_payout_allocations_id_seq,
  public.shared_membership_share_history_id_seq
  TO postgres, service_role;

COMMIT;
