-- Alai Amman Chit Fund — Migration 011: Unlimited Fixed Chit Capacity (>=20) & Customer Text Uppercase Normalization
-- Target Project: dxbthtswkzqzekgwyyqx
-- 1. Removes the hardcoded member_capacity = 20 restriction on Series A-D so clients can choose any capacity >= 20.
-- 2. Standardizes default date_format setting to DD/MM/YYYY.
-- 3. Safely uppercases customer text columns and indirect/shared slot holder names without altering IDs, phones, emails, dates, or financials.

BEGIN;

-- 1. Allow Fixed Chit Series A-D groups to configure any client-selected member_capacity >= 20 (no upper cap).
ALTER TABLE public.fixed_groups
  DROP CONSTRAINT IF EXISTS fixed_groups_plan_bounds_check,
  ADD CONSTRAINT fixed_groups_plan_bounds_check CHECK (
    (series_code IN ('A', 'B', 'C', 'D') AND plan_code = 'STANDARD_20' AND duration_months = 20 AND member_capacity >= 20)
    OR (series_code = 'E' AND plan_code = 'E20' AND duration_months >= 20 AND member_capacity >= 20)
    OR (series_code = 'E' AND plan_code = 'E25' AND duration_months >= 25 AND member_capacity >= 25)
  );

-- 2. Standardize company_settings date_format to DD/MM/YYYY.
UPDATE public.company_settings
SET date_format = 'DD/MM/YYYY',
    updated_at = NOW()
WHERE date_format IS DISTINCT FROM 'DD/MM/YYYY';

-- 3. Safely uppercase applicable customer text columns (never altering mobile, email, pin_code, dates, customer_code, IDs).
UPDATE public.customers
SET
  full_name = UPPER(full_name),
  father_husband_name = CASE WHEN father_husband_name IS NOT NULL THEN UPPER(father_husband_name) ELSE NULL END,
  gender = CASE WHEN gender IS NOT NULL THEN UPPER(gender) ELSE NULL END,
  address = UPPER(address),
  city = CASE WHEN city IS NOT NULL THEN UPPER(city) ELSE NULL END,
  district = CASE WHEN district IS NOT NULL THEN UPPER(district) ELSE NULL END,
  state = CASE WHEN state IS NOT NULL THEN UPPER(state) ELSE NULL END,
  notes = CASE WHEN notes IS NOT NULL THEN UPPER(notes) ELSE NULL END,
  indirect_customers_json = CASE
    WHEN indirect_customers_json IS NOT NULL
      AND jsonb_typeof(indirect_customers_json) = 'array'
      AND jsonb_array_length(indirect_customers_json) > 0
    THEN COALESCE(
      (
        SELECT jsonb_agg(
          elem || jsonb_build_object(
            'indirectName', UPPER(COALESCE(elem->>'indirectName', '')),
            'fullName', UPPER(COALESCE(elem->>'fullName', ''))
          )
        )
        FROM jsonb_array_elements(indirect_customers_json) AS elem
      ),
      '[]'::jsonb
    )
    ELSE indirect_customers_json
  END,
  updated_at = NOW()
WHERE
  full_name IS DISTINCT FROM UPPER(full_name)
  OR (father_husband_name IS NOT NULL AND father_husband_name IS DISTINCT FROM UPPER(father_husband_name))
  OR (gender IS NOT NULL AND gender IS DISTINCT FROM UPPER(gender))
  OR address IS DISTINCT FROM UPPER(address)
  OR (city IS NOT NULL AND city IS DISTINCT FROM UPPER(city))
  OR (district IS NOT NULL AND district IS DISTINCT FROM UPPER(district))
  OR (state IS NOT NULL AND state IS DISTINCT FROM UPPER(state))
  OR (notes IS NOT NULL AND notes IS DISTINCT FROM UPPER(notes))
  OR (
    indirect_customers_json IS NOT NULL
    AND jsonb_typeof(indirect_customers_json) = 'array'
    AND EXISTS (
      SELECT 1
      FROM jsonb_array_elements(indirect_customers_json) AS e
      WHERE (e->>'indirectName') IS DISTINCT FROM UPPER(COALESCE(e->>'indirectName', ''))
         OR (e->>'fullName') IS DISTINCT FROM UPPER(COALESCE(e->>'fullName', ''))
    )
  );

-- 4. Safely uppercase denormalized customer/slot holder names in membership & shared allocation tables.
UPDATE public.fixed_customers
SET
  slot_holder_name = CASE WHEN slot_holder_name IS NOT NULL THEN UPPER(slot_holder_name) ELSE NULL END,
  secondary_slot_holder_name = CASE WHEN secondary_slot_holder_name IS NOT NULL THEN UPPER(secondary_slot_holder_name) ELSE NULL END,
  updated_at = NOW()
WHERE
  (slot_holder_name IS NOT NULL AND slot_holder_name IS DISTINCT FROM UPPER(slot_holder_name))
  OR (secondary_slot_holder_name IS NOT NULL AND secondary_slot_holder_name IS DISTINCT FROM UPPER(secondary_slot_holder_name));

UPDATE public.bid_members
SET
  slot_holder_name = CASE WHEN slot_holder_name IS NOT NULL THEN UPPER(slot_holder_name) ELSE NULL END,
  secondary_slot_holder_name = CASE WHEN secondary_slot_holder_name IS NOT NULL THEN UPPER(secondary_slot_holder_name) ELSE NULL END,
  updated_at = NOW()
WHERE
  (slot_holder_name IS NOT NULL AND slot_holder_name IS DISTINCT FROM UPPER(slot_holder_name))
  OR (secondary_slot_holder_name IS NOT NULL AND secondary_slot_holder_name IS DISTINCT FROM UPPER(secondary_slot_holder_name));

UPDATE public.shared_due_allocations
SET
  slot_holder_name = UPPER(slot_holder_name),
  updated_at = NOW()
WHERE slot_holder_name IS NOT NULL
  AND slot_holder_name IS DISTINCT FROM UPPER(slot_holder_name);

UPDATE public.shared_payout_allocations
SET
  slot_holder_name = UPPER(slot_holder_name)
WHERE slot_holder_name IS NOT NULL
  AND slot_holder_name IS DISTINCT FROM UPPER(slot_holder_name);

COMMIT;
