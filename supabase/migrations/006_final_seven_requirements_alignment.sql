-- Alai Amman Chit Fund — Final 7 Requirements Schema & Storage Alignment
-- Safe, non-destructive migration preserving all existing customer, membership, and payment data.

-- 1. Requirement 10: Allow the same direct customer to hold multiple active slots
--    (e.g., two direct slots without indirect names) in the same Bid Chit group,
--    while keeping unique id, membership_code, and (bid_group_id, slot_number).
DROP INDEX IF EXISTS ux_bid_members_active_customer;
DROP INDEX IF EXISTS ux_bid_members_active_customer_slot;

-- 2. Requirement 11: Enforce strict whole-rupee monetary integrity on Bid Chit bids and dues.
ALTER TABLE bid_month
  DROP CONSTRAINT IF EXISTS bid_month_whole_rupee_amounts_check;
ALTER TABLE bid_month
  ADD CONSTRAINT bid_month_whole_rupee_amounts_check
  CHECK (applied_bid_paise % 100 = 0 AND installment_paise % 100 = 0);

ALTER TABLE member_dues
  DROP CONSTRAINT IF EXISTS member_dues_whole_rupee_installment_check;
ALTER TABLE member_dues
  ADD CONSTRAINT member_dues_whole_rupee_installment_check
  CHECK (installment_paise % 100 = 0);

-- 3. Requirement 3: Ensure Aadhaar & Gas Cylinder Bill are mandatory, PAN Card optional.
INSERT INTO kyc_document_categories (code, label, description, is_mandatory_by_default, is_alternative_id, is_active, sort_order)
VALUES (
  'GAS_CYLINDER_BILL',
  'Gas Cylinder Bill',
  'Mandatory LPG / gas cylinder bill used to verify and auto-fill residential address.',
  TRUE,
  FALSE,
  TRUE,
  2
)
ON CONFLICT (code) DO UPDATE
SET is_mandatory_by_default = TRUE,
    is_active = TRUE,
    sort_order = 2,
    updated_at = NOW();

UPDATE kyc_document_categories
SET is_mandatory_by_default = TRUE,
    is_active = TRUE,
    updated_at = NOW()
WHERE code = 'AADHAAR_FRONT';

UPDATE kyc_document_categories
SET is_mandatory_by_default = FALSE,
    updated_at = NOW()
WHERE code = 'PAN_CARD';

-- 4. Requirements 1, 5, 9: Align 2 MB limit (2,097,152 bytes), DD-MM-YYYY date format, and editable Fixed withdrawal months.
UPDATE company_settings
SET kyc_max_file_size_bytes = 2097152,
    date_format = 'DD-MM-YYYY',
    enforce_unique_fixed_withdrawal_month = FALSE,
    allow_withdrawal_month_changes = TRUE,
    updated_at = NOW();

-- 5. Align private Supabase Storage bucket `kyc-documents` ceiling to exact 2 MB (2,097,152 bytes).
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
