# Database Migration & Schema Alignment Report

**Supabase Production Project:** `dxbthtswkzqzekgwyyqx` (`Alai Amman Chit Fund`, PostgreSQL 17.12, `eu-west-1`)  
**Isolated Test Database:** `127.0.0.1:55432/alaiammanchitfund_test` (PostgreSQL 18)  
**Migration File:** [`supabase/migrations/006_final_seven_requirements_alignment.sql`](../../../supabase/migrations/006_final_seven_requirements_alignment.sql)

---

## 1. Execution Status

| Environment | Applied Migrations | `006_final_seven_requirements_alignment.sql` Status | Data Loss / Destructive Operations |
|---|---|---|---|
| **Isolated Local PG 18 (`alaiammanchitfund_test`)** | `001` through `006` | **APPLIED & VERIFIED** via `psql` + 21/21 Vitest suites | None |
| **Production Supabase (`dxbthtswkzqzekgwyyqx`)** | `001` through `005` (`20261218113735`–`20261218114000`) | **PENDING EXPLICIT APPROVAL (NOT EXECUTED)** | None |

---

## 2. Live Production (`dxbthtswkzqzekgwyyqx`) Read-Only Verification Results

Queried read-only during this verification session:

| Check | Live Production (`dxbthtswkzqzekgwyyqx`) Observed State | Local Test DB (`alaiammanchitfund_test`) Observed State | Delta / Action Required on Approval |
|---|---|---|---|
| `bid_members` indexes | 5 indexes (`pkey`, `membership_code_key`, `bid_group_id_slot_number_key`, `idx_bid_members_bid_group_id`, `idx_bid_members_customer_id`); `ux_bid_members_active_customer*` absent | Identical (5 indexes; `ux_bid_members_active_customer*` absent) | `006` runs idempotent `DROP INDEX IF EXISTS` safely |
| Whole-rupee CHECK constraints | `bid_month_whole_rupee_amounts_check` & `member_dues_whole_rupee_installment_check` present | Identical (`bid_month_whole_rupee_amounts_check`, `member_dues_whole_rupee_installment_check`) | `006` idempotently recreates constraints safely |
| `kyc_document_categories` | `AADHAAR_FRONT = true`, `GAS_CYLINDER_BILL = true`, `PAN_CARD = false` | Identical (`AADHAAR_FRONT = t`, `GAS_CYLINDER_BILL = t`, `PAN_CARD = f`) | `006` idempotently aligns rows safely |
| `company_settings` | `kyc_max_file_size_bytes = 2097152`, `date_format = 'DD-MM-YYYY'` | `kyc_max_file_size_bytes = 2097152` (test reset script preserves test fixture row) | `006` idempotently sets `2097152` & `'DD-MM-YYYY'` |
| `storage.buckets` (`kyc-documents`) | **`file_size_limit = 5242880` (5 MB)** | **`file_size_limit = 2097152` (2 MB)** | **Required on live Supabase:** `006` aligns `file_size_limit` to `2097152` |
| `supabase_migrations.schema_migrations` | Versions `001`–`005` recorded | Migrations `001`–`006` executed | Record & execute `006_final_seven_requirements_alignment` upon approval |

---

## 3. Contents & Safety Guarantees of `006_final_seven_requirements_alignment.sql`

1. **Non-destructive:** Performs no `TRUNCATE`, `DELETE` of customer/financial data, or `DROP TABLE`.
2. **Req 10 (`bid_members`):** Drops `ux_bid_members_active_customer` and `ux_bid_members_active_customer_slot` (`IF EXISTS`) so direct customers can hold multiple active Bid Chit memberships while keeping `membership_code` and `(bid_group_id, slot_number)` unique.
3. **Req 11 (`bid_month`, `member_dues`):** Enforces `applied_bid_paise % 100 = 0` and `installment_paise % 100 = 0` at database constraint level.
4. **Req 3 (`kyc_document_categories`):** Ensures `AADHAAR_FRONT` and `GAS_CYLINDER_BILL` have `is_mandatory_by_default = TRUE` and `PAN_CARD` has `is_mandatory_by_default = FALSE`.
5. **Req 1, 5, 9 (`company_settings` & `storage.buckets`):** Sets `kyc_max_file_size_bytes = 2097152`, `date_format = 'DD-MM-YYYY'`, `enforce_unique_fixed_withdrawal_month = FALSE`, `allow_withdrawal_month_changes = TRUE`, and updates private bucket `kyc-documents` (`public = FALSE`, `file_size_limit = 2097152`, `allowed_mime_types = ['image/jpeg', 'image/png', 'application/pdf']`).

---

## 4. Application Runtime Schema Guard Alignment (`server/db/postgres.ts`)

`ensurePgInitialized()` in `server/db/postgres.ts` mirrors the idempotent index drops, whole-rupee CHECK constraints, and 2 MB cap so local PostgreSQL test clusters and serverless cold starts remain schema-compatible.
