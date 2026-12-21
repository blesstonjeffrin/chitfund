# Database Audit Report — Live Supabase (`dxbthtswkzqzekgwyyqx`)

**Database Engine:** PostgreSQL `17.12.0.009` on `eu-west-1` (`Alai Amman Chit Fund`, ref `dxbthtswkzqzekgwyyqx`)  
**Inspection Method:** Read-only Supabase MCP (`list_tables`, `list_migrations`, `execute_sql`) + `server/db/postgres.ts` & `server/db/supabaseClient.ts` inspection.

---

## 1. Migration Inventory (5 Applied)

| Version | Migration Name | Status in Live DB |
|---|---|---|
| `20261218113735` | `001_initial_schema` | Applied |
| `20261218113749` | `002_kyc_documents` | Applied |
| `20261218113758` | `003_customer_profile_enhancements` | Applied |
| `20261218113939` | `004_schema_alignment_and_security` | Applied |
| `20261218114000` | `005_reference_seed_data` | Applied |

**Runtime Schema Extensions (`ensurePgInitialized()` in `server/db/postgres.ts`):**
Also applied in live DB without adding extra tables:
- `customers.indirect_customers_json` (`jsonb`, default `'[]'`)
- `fixed_customers.slot_holder_name` (`varchar(250)`, nullable)
- `bid_members.slot_holder_name` (`varchar(250)`, nullable)
- `ux_bid_members_active_customer_slot` partial unique index on `bid_members`
- `fixed_customers_withdrawal_month_check` relaxed to allow `NULL` or `2..20`
- `payouts.bid_member_id` + `ux_payouts_bid_month_member`

---

## 2. Complete Table Inventory (24 Public Tables)

| # | Table | Live Rows | RLS Enabled | Key Purpose & Observations |
|---:|---|---:|---:|---|
| 1 | `user_roles` | 4 | TRUE | `SUPER_ADMIN` (0 users), `ADMIN` (0 users), `developer_admin` (1 user), `client_admin` (1 user). |
| 2 | `users` | 2 | TRUE | `developer_admin` + `client_admin`; scrypt password hashes. |
| 3 | `customers` | 13 | TRUE | `is_demo = FALSE` on all 13 rows; `indirect_customers_json jsonb`, nullable PAN/PIN/DOB. |
| 4 | `fixed_series` | 4 | TRUE | Series `A` (1L), `B` (2L), `C` (5L), `D` (10L), 20 months, 96% payout / 4% company cut. |
| 5 | `fixed_schedule` | 80 | TRUE | 20 Before/After rows × 4 series. |
| 6 | `fixed_groups` | 3 | TRUE | All 3 groups have `enforce_unique_withdrawal_month = FALSE`. |
| 7 | `fixed_customers` | 14 | TRUE | `withdrawal_month` nullable (`1` null row live); `slot_holder_name` (`1` indirect row live). |
| 8 | `fixed_dues` | 280 | TRUE | `0` non-15th due dates; tracks `installment_paise` & `amount_paid_paise`. |
| 9 | `bid_scheme` | 4 | TRUE | `BID_1L_STD` (STANDARDIZED) + `BID_2L`, `BID_3L`, `BID_4_8L` (LIVE_AUCTION). |
| 10 | `bid_standard_schedule` | 10 | TRUE | 10-month standard schedule (`Month 2` & `Month 10` reserved). |
| 11 | `bid_group` | 2 | TRUE | Linked to `bid_scheme`; integer bps configs (`max_bid_bps = 4500`). |
| 12 | `bid_members` | 10 | TRUE | `slot_holder_name` present (`0` indirect rows live); index `ux_bid_members_active_customer_slot`. |
| 13 | `bid_month` | 26 | TRUE | `0` non-15th due dates; `0` fractional-rupee rows. |
| 14 | `member_dues` | 14 | TRUE | `0` non-15th due dates; `0` fractional-rupee rows (`installment_paise % 100 = 0`). |
| 15 | `payments` | 41 | TRUE | All money in `bigint` paise (`amount_paise > 0`); unique `idempotency_key` & active `transaction_ref`. |
| 16 | `receipts` | 41 | TRUE | 1-to-1 `UNIQUE (payment_id)`; stores JSON receipt snapshot. |
| 17 | `payouts` | 1 | TRUE | Unique per `fixed_customer_id`, unique per `(bid_month_id, bid_member_id)`. |
| 18 | `notifications` | 45 | TRUE | Reminder & payment confirmation history. |
| 19 | `audit_logs` | 127 | TRUE | Auth, enrollment, payment, KYC, withdrawal edits logged. |
| 20 | `company_settings` | 1 | TRUE | `date_format = 'DD-MM-YYYY'`, `kyc_max_file_size_bytes = 2097152`, `enforce_unique_fixed_withdrawal_month = FALSE`, `allow_withdrawal_month_changes = TRUE`, `kyc_require_before_chit_enrollment = FALSE`. |
| 21 | `kyc_document_categories` | 9 | TRUE | `AADHAAR_FRONT` & `GAS_CYLINDER_BILL` mandatory; `PAN_CARD` optional. |
| 22 | `customer_documents` | 3 | TRUE | 3 active `AADHAAR_FRONT` uploads (`59,136` to `233,194` bytes); `0` `GAS_CYLINDER_BILL` uploads. |
| 23 | `kyc_audit_logs` | 12 | TRUE | Upload/preview/review audit events; no raw Aadhaar/PAN stored. |
| 24 | `enrollment_idempotency_keys` | 1 | TRUE | Durable 60-second replay protection. |

- **Views / Custom Functions / Triggers in `public`:** `0` views, `0` custom PL/pgSQL functions, `0` triggers (verified via `information_schema` & `pg_proc`).

---

## 3. Privileges, RLS & Storage Findings

- **Schema & Table Privileges:**
  - `anon`: `schema_usage = false`, `schema_create = false`, `0` table privileges.
  - `authenticated`: `schema_usage = false`, `schema_create = false`, `0` table privileges.
  - `postgres`: `schema_usage = true`, `schema_create = true`, `168` table grants (7 privileges × 24 tables).
  - `service_role`: `schema_usage = true`, `schema_create = false`, `168` table grants.
- **RLS Policies (`pg_policies`):** `0` policies on `public` and `0` custom policies on `storage` (`rls_enabled = TRUE` on all 24 public tables -> default deny for `anon`/`authenticated`).
- **Storage Bucket (`storage.buckets`):**
  - `kyc-documents`: `public = false`, `file_size_limit = 5242880` (5 MB), `allowed_mime_types = ['image/jpeg', 'image/png', 'application/pdf']`, `3` objects stored in `storage.objects`.

---

## 4. Schema Mismatches & Integrity Gaps

1. **Same Direct Person Twice in Same Bid Group Blocked by Index (`Req 10`):**
   - `ux_bid_members_active_customer_slot` allows multiple slots for one `customer_id` only if `COALESCE(lower(slot_holder_name), '')` differs (i.e., indirect slots), rejecting two direct slots (`slot_holder_name IS NULL`) for the same customer inside the same `bid_group_id`.
2. **Whole-Rupee Bid Constraint Missing in DB/API (`Req 11`):**
   - `bid_month.applied_bid_paise` is `bigint` with no `CHECK (applied_bid_paise % 100 = 0)` constraint, though existing `26` rows currently have `0` fractional-rupee values.
3. **Bucket File Cap (5 MB) vs App Cap (2 MB) (`Req 5`):**
   - Supabase bucket `file_size_limit` is `5242880` (5 MB), while `company_settings.kyc_max_file_size_bytes` and Express enforce `2097152` (2 MB).
4. **Live KYC Document Coverage vs Mandatory Setting (`Req 3`):**
   - `13` customers exist while only `3` `AADHAAR_FRONT` docs and `0` `GAS_CYLINDER_BILL` docs exist, because registration & enrollment (`kyc_require_before_chit_enrollment = false`) do not mandate document upload up front.
5. **No Database-Level `is_demo_environment` Column in `company_settings`:**
   - `company_settings` tracks demo state via `__demoEnvironmentMarker` inside `client_confirmations_json`, not a dedicated boolean column (already documented in `demoResetService.ts`).
