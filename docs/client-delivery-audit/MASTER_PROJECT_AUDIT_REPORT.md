# Master Project Audit Report — Alai Amman Chit Fund Management Software

**Audit Date:** 21-12-2026 (IST)  
**Audit Mode:** Strict Read-Only (Code Inspection, Live Read-Only Supabase MCP Metadata Queries, Read-Only Runtime Health Checks, Isolated Local PostgreSQL 18 Automated Test Suite)  
**Active Git Branch & Commit:** `release/client-deployment` @ `c1f05c4`  
**Verified Supabase Target:** `dxbthtswkzqzekgwyyqx` (`Alai Amman Chit Fund`, Region `eu-west-1`, PostgreSQL `17.12.0.009`, `ACTIVE_HEALTHY`)

---

## 1. Executive Summary & Overall Verdict

The **Alai Amman Chit Fund Management Software** is an existing **React 19 + TypeScript + Vite 8 + Express 5 + PostgreSQL (Supabase)** application with integer-paise financial arithmetic, transaction locking (`FOR UPDATE`), custom scrypt authentication (`chitflow_session`), strict PostgreSQL privilege isolation (24 public tables, RLS enabled on all 24, zero `anon`/`authenticated` access), and private Supabase Storage (`kyc-documents`) with short-lived HMAC-signed preview URLs.

The core financial architecture (Fixed Chit Series A–D, Bid Chit Standardized & Live Auction schemes, partial payments, 15th-of-month schedules, indirect customer `Direct/Indirect` slot tracking, and colorful PNG reference bill generation) is solid and backed by **120/120 passing tests across 21 Vitest files** running against an isolated local PostgreSQL 18 test instance, alongside passing `tsc --noEmit` and `vite build && npm run build:server`.

However, strict verification across all 12 client requirements, UI routes, live Supabase state, Git remotes, and transport security revealed **specific minor functional gaps, unreachable UI pages, and production hardening items** that prevent an immediate "READY FOR CLIENT DELIVERY" sign-off without targeted fixes and live client UAT.

- **Weighted Project Completion Score:** **85.8%** (`85.75%`)
- **Client Delivery Readiness Score:** **82.0%**
- **Overall Client Delivery Verdict:** **`READY AFTER MINOR FIXES`**

---

## 2. Project Identity & Environment Verification

| Item | Expected / Target | Observed Evidence | Status |
|---|---|---|---|
| **Supabase Project Ref** | `dxbthtswkzqzekgwyyqx` | `list_projects` returned only `dxbthtswkzqzekgwyyqx` (`Alai Amman Chit Fund`, `eu-west-1`, PG `17.12`) | PASS |
| **Separate Project Isolation** | Never connect VILVAH | Verified absence of VILVAH in MCP project list, `validateSupabaseUrl`, and `validateDatabaseUrl` | PASS |
| **Runtime DB & Storage Checks** | PG 17 + `kyc-documents` private bucket | `verifyPostgresConnection()` & `verifySupabaseStorageConnection()` succeeded read-only | PASS |
| **Client GitHub Remote (`origin`)** | `alaiammanchitfund-ui/chit-fund-management-software` | `release/client-deployment` @ `c1f05c4` is **10 commits ahead** of `origin/release/client-deployment`; recent commits were pushed to `blesstonjeffrin/chitfund.git` | WARNING |
| **Vercel Config** | Express + Vite SPA bundle | `vercel.json` builds `dist/` and bundles `dist-server/**` into `api/index.js` | PASS |

---

## 3. Architecture Overview

- **Frontend (`src/`):** React 19.3, TypeScript, Vite 8.4, Tailwind CSS 4.3, `lucide-react`, `jspdf`/`jspdf-autotable`, `pdfjs-dist`, `tesseract.js` (client OCR), HTML5 2D Canvas (`billImageGenerator.ts`).
- **Backend (`server/`):** Express 5.3 compiled to ESM (`dist-server/index.mjs`), `pg` connection pool (`server/db/postgres.ts`), `@supabase/supabase-js` admin Storage client (`server/db/supabaseClient.ts`), Zod 4 request validation, `multer` memory intake, Node `crypto` `scrypt` + HMAC cookies (`server/security/auth.ts`).
- **Shared Domain Layer (`shared/`):** Integer-paise monetary helpers (`shared/money.ts`), DD-MM-YYYY and IST helpers (`shared/businessDate.ts`), Fixed Chit schedule engine (`shared/fixedChitEngine.ts`), Bid Chit calculator (`shared/bidChitEngine.ts`), KYC policy/OCR regex rules (`shared/kycEngine.ts`), Indirect Customer formatting (`shared/indirectCustomers.ts`).
- **Database (`dxbthtswkzqzekgwyyqx`):** PostgreSQL 17.12 with 5 migrations applied (`001`–`005`), 24 public tables, RLS enabled on all 24 tables, private `kyc-documents` bucket (`public = false`).

---

## 4. Key Strengths Observed

1. **Zero Floating-Point Money Drift:** Monetary amounts across Fixed Chit, Bid Chit, Payments, Receipts, Payouts, and Reports use integer paise (`BIGINT`) with `ceilPaiseToWholeRupee` for Bid installments (`0` fractional-rupee rows in live `member_dues` and `bid_month`).
2. **Row-Level Concurrency Controls:** Payments, payment reversals, payouts, Fixed/Bid enrollments, withdrawal month edits, and auction finalizations run inside PostgreSQL transactions with `FOR UPDATE` locks and durable DB-backed `enrollment_idempotency_keys` / `payments.idempotency_key`.
3. **Database Privilege Hardening:** `anon` and `authenticated` roles have `schema_usage = false`, `schema_create = false`, and `0` table privileges; all 24 public tables enable RLS with zero permissive policies; all DB mutations go exclusively through server-side Express RBAC endpoints.
4. **Private KYC Storage & Masking:** Aadhaar (`XXXX-XXXX-1234`) and PAN (`ABXXX1234F`) are masked in storage metadata; private Storage objects require authenticated admin sessions + HMAC-signed 120-second tokens + magic-byte file signature checks.
5. **15th-of-Month Schedule Consistency:** Verified `0` non-15th due dates in live `fixed_dues` (280 rows), `member_dues` (14 rows), and `bid_month` (26 rows).

---

## 5. Critical & Major Issues Identified

1. **Client Requirement 10 Gap (Same Person Twice Directly in Same Bid Group):**
   - `bid_members` enforces unique index `ux_bid_members_active_customer_slot` on `(bid_group_id, customer_id, COALESCE(lower(slot_holder_name), '')) WHERE status = 'ACTIVE'`, `bidChitRoutes.ts:575-587` rejects duplicate `(bid_group_id, customer_id)` with the same `slot_holder_name`, and `IndirectSlotSelector.tsx:34` disables selecting `"Direct Customer"` once `has_direct_slot` is true.
   - Result: A direct customer can hold a second slot in the same Bid group **only** if assigned via an Indirect Customer name (`Direct/Indirect`), **not** two direct slots under their own name.
2. **Client Requirement 11 Partial Gap (Decimal Bid Input Still Accepted):**
   - While calculated monthly installments are ceiling-rounded to whole rupees (`ceilPaiseToWholeRupee`), `src/lib/bidCalculator.ts:55` still validates `/^\d+(?:\.\d{1,2})?$/` (`BidChitPage.tsx:1143` uses `inputMode="decimal"`), and `server/routes/bidChitRoutes.ts` (`bidAmountPaise: z.number().int().nonnegative()`) accepts non-whole-rupee bids in paise (e.g., `1250050` paise).
3. **Orphaned Standalone Pages in Navigation (`src/App.tsx`):**
   - `PaymentsPage`, `ReceiptsPage` (`src/pages/PaymentsAndReceiptsPage.tsx`), `ReportsPage` (`src/pages/ReportsPage.tsx`), and `NotificationsPage` (`src/pages/AdminPages.tsx`) are implemented with live API routes (`/api/reports`, `/api/payments/receipts`), yet `src/App.tsx` mounts only 6 views (`dashboard`, `customers`, `fixed-chit`, `bid-chit`, `users`, `settings`), making centralized `ReportsPage` and `ReceiptsPage` unreachable from the sidebar.
4. **Receipt PDF Remnant & UI Date Formatting Leaks (Req 1 & Req 12):**
   - `src/components/layout/AppShell.tsx:139` still invokes `downloadReceiptPdf` when clicking a receipt in Top Search instead of `downloadBillReceiptImage`.
   - `src/components/FixedCollections.tsx:336` still states `"Download receipt PDF below"` next to the PNG download button, and `src/pages/PaymentsAndReceiptsPage.tsx:708` labels the view button `"View / PDF"`.
   - `src/pages/DashboardPage.tsx:380` renders `row.submitted_date.slice(0, 10)` (`YYYY-MM-DD`) in the KYC Queue table instead of `DD-MM-YYYY`.
5. **TLS Certificate Verification Disabled (`server/db/postgres.ts:170`) & CORS Permissiveness (`server/index.ts:32`):**
   - Non-local PostgreSQL connections pass `ssl: { rejectUnauthorized: false }`.
   - Express configures `cors({ origin: true, credentials: true })`.
6. **Mandatory Aadhaar & Gas Bill Timing (Req 3) & Server Image Compression Gap (Req 5):**
   - Live `dxbthtswkzqzekgwyyqx` contains `13` customers with only `3` `AADHAAR_FRONT` records and `0` `GAS_CYLINDER_BILL` records because `POST /api/customers` creates customers prior to KYC document upload and `company_settings.kyc_require_before_chit_enrollment` is `false`.
   - Server-side `documentCompressionService.ts` does not compress PNG/JPEG files >2 MB (only browser `documentCompressor.ts` does), while Supabase `kyc-documents` bucket limit is 5 MB vs 2 MB app rule.
7. **Git Repository Sync Mismatch:**
   - Client `origin` (`alaiammanchitfund-ui/chit-fund-management-software`) is 10 commits behind local HEAD (`c1f05c4`).

---

## 6. Sub-Report Index

1. [CLIENT_REQUIREMENTS_VERIFICATION.md](./CLIENT_REQUIREMENTS_VERIFICATION.md)
2. [DATABASE_AUDIT_REPORT.md](./DATABASE_AUDIT_REPORT.md)
3. [FRONTEND_BACKEND_AUDIT.md](./FRONTEND_BACKEND_AUDIT.md)
4. [END_TO_END_TEST_REPORT.md](./END_TO_END_TEST_REPORT.md)
5. [SECURITY_AUDIT_REPORT.md](./SECURITY_AUDIT_REPORT.md)
6. [CLIENT_DELIVERY_READINESS_SCORE.md](./CLIENT_DELIVERY_READINESS_SCORE.md)
7. [AUDIT_EXECUTION_LOG.md](./AUDIT_EXECUTION_LOG.md)

---

## 7. Stage Readiness Verdicts

| Delivery Stage | Verdict | Rationale |
|---|---|---|
| **Internal Demonstration** | **READY** | Build, UI, PNG receipts, and core Fixed/Bid/Customer workflows operate cleanly. |
| **Client Demonstration** | **READY** | Full feature showcase works cleanly; demo markers hidden cleanly in client UI. |
| **Client Acceptance Testing (UAT)** | **READY AFTER MINOR FIXES** | Resolve decimal bid entry validation, `AppShell:139` PDF-on-search bug, `DashboardPage:380` date format, clarify Req 10 direct duplicate slots & `ReportsPage` navigation, and sync client `origin`. |
| **Production Deployment** | **READY AFTER MINOR FIXES** | Harden `postgres.ts` TLS (`rejectUnauthorized`), restrict CORS origin, verify live UAT. |
| **Real Customer Data & Live Financial Ops** | **NOT READY — MINOR FIXES & UAT REQUIRED** | Live OCR accuracy on real scanned LPG bills, 2 MB re-encoded PDF legibility, Req 10/11 rules, and real WhatsApp/PNG attachment sharing must pass client UAT first. |
