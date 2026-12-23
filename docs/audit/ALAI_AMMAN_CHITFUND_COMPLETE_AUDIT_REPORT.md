# Alai Amman Chit Fund Management System — Complete Application Audit, Bug Detection, Security Review & Production Readiness Report

**Audit Date:** 2026-12-23  
**Audit Scope:** Complete Read-Only Technical, Functional, Database, Security, Performance, Build, Deployment, and PWA-Readiness Audit  
**Repository:** `https://github.com/blesstonjeffrin/chitfund` (local branch `release/client-deployment` @ commit `79b2176995e1c3b8127122c1edfb8c02d2bdcc3f`, mirrored on `main`)  
**Production URL:** `https://chitfund-sandy.vercel.app` (Vercel project `chitfund`, `prj_8JrKOpb3zJqR193OdMhwPFMLBSW4`)  
**Supabase Target:** Alai Amman Chit Fund (`dxbthtswkzqzekgwyyqx`, `https://dxbthtswkzqzekgwyyqx.supabase.co`, PostgreSQL `17.12`)  
**Restrictions Honored:** Strictly read-only — zero application source edits, zero dependency changes, zero production SQL writes/migrations, zero Git pushes/commits, zero Vercel deployments, and zero PWA implementation performed.

---

## 1. Executive Summary

The **Alai Amman Chit Fund Management System** is a functioning, server-backed React 19 + TypeScript + Express 5 + PostgreSQL 17.12 + Supabase Storage application whose core financial rules, authentication mechanisms, RBAC permissions, PostgreSQL transactions (`FOR UPDATE`), and automated regression test suite (`22/22` files, `132/132` tests passing against isolated PostgreSQL `18.6`) are solid.

However, the audit identified **3 High-severity**, **5 Medium-severity**, and **5 Low/Info-severity** issues across transport/HTTP security, live database-to-migration drift, client bundle composition, unmounted navigation modules, timezone date handling, and PWA prerequisites:

- **Top Security Risks:**
  1. `server/index.ts:30-35` sets `cors({ origin: true, credentials: true })` (arbitrary origin reflection with `chitflow_session` cookies).
  2. `server/db/postgres.ts:170` configures `ssl: isLocal ? false : { rejectUnauthorized: false }`, disabling PostgreSQL TLS certificate verification in production.
  3. Express/Vercel API responses omit rate limiting on auth/KYC signed-file endpoints, expose `X-Powered-By: Express`, lack security headers (`X-Frame-Options`, `X-Content-Type-Options`, `Content-Security-Policy`, `Referrer-Policy`), and return `Cache-Control: public, max-age=0, must-revalidate` on `/api/health`.
- **Top Live Database / Storage Drift:**
  - Local migration `supabase/migrations/006_final_seven_requirements_alignment.sql` is **not recorded** in `supabase_migrations.schema_migrations` on live Supabase (`dxbthtswkzqzekgwyyqx`). While its table/settings/category updates (`ux_bid_members` index removal, whole-rupee CHECK constraints, `DD-MM-YYYY`, `kyc_max_file_size_bytes = 2097152`, `AADHAAR_FRONT` + `GAS_CYLINDER_BILL` mandatory, `PAN_CARD` optional) are already present in Postgres, `storage.buckets` (`kyc-documents`) **still enforces `file_size_limit = 5242880` (5 MB)** instead of `2097152` (2 MB).
- **PWA Readiness:** **Not Ready (0/6 prerequisites met)** — `public/` does not exist, no `manifest.webmanifest`, no app icons, no Service Worker, and strict `NetworkOnly` exclusion rules are required before enabling any SW so signed KYC document streams (`/api/kyc/documents/:id/file`) and API payloads are never cached in browser storage.

**Overall Automated & Verified Health:**
- TypeScript (`npm run typecheck`): **PASS (0 errors)**
- Production Build (`npm run build`): **PASS (with 1 large-chunk warning & 1 `INEFFECTIVE_DYNAMIC_IMPORT` warning)**
- Automated Vitest Suite (`npx vitest run` on local PG `18.6`): **PASS (`22/22` files, `132/132` tests)**
- Dependency Vulnerability Scan (`npm audit --json`): **PASS (`0` vulnerabilities across `348` dependencies)**
- ESLint: **NOT CONFIGURED** (`node_modules/.bin/eslint.cmd` not present)
- Live Production HTTPS Check (`https://chitfund-sandy.vercel.app/` & `/api/health`): **PASS (`HTTP 200 OK`)**
- Live Authenticated Browser Walkthrough / Visual Cross-Viewport Check on Vercel: **NOT TESTED** (Chrome DevTools browser session unauthenticated / unavailable during this read-only audit)

---

## 2. Project Inventory & Git/Deployment Verification

| Item | Verified State |
|---|---|
| Local Branch | `release/client-deployment` |
| Latest Commit | `79b2176995e1c3b8127122c1edfb8c02d2bdcc3f` (`79b2176`) |
| Production Remote (`blesstonjeffrin/chitfund`) | Synced on `main` and `release/client-deployment` |
| Client Remote (`origin`: `alaiammanchitfund-ui/chit-fund-management-software`) | `15` commits behind `79b2176` |
| Tracked Working Tree Modifications (`git diff --stat`) | Clean (`0` modified tracked files) |
| Untracked Workspace Files (`git status --short`) | `.agents/`, `Start-Preview.cmd`, `docs/client-migration/`, `start-preview.mjs`, `test-results.log` (+ local `data/*.db*`, `private_storage/` gitignored) |
| Vercel Project | `chitfund` (`prj_8JrKOpb3zJqR193OdMhwPFMLBSW4`), Node `26.x`, region `iad1`, Production Branch `main` |
| Latest Vercel Production Deployment | `dpl_6ivPbHZA8czEjMfR3DSBBwKBoR1F` (`Ready`, `16s` build, `api/index` `2.53 MB`, aliased to `https://chitfund-sandy.vercel.app`) |
| `vercel.json` Routing & Bundling | `buildCommand: "npm run build"`, `outputDirectory: "dist"`, `functions.api/index.js.includeFiles: "dist-server/**"`, rewrites `/api/(.*)` -> `/api`, `/(.*)` -> `/index.html` |

---

## 3. Technology Stack & Architecture Review

- **Frontend:** React 19, TypeScript, Vite (`8.4.2`), Tailwind CSS, Lucide Icons, `jsPDF`, `html2canvas`.
- **Backend:** Express 5 compiled via `scripts/build-server.mjs` to `dist-server/index.mjs` (`360.9 kb`) and wrapped by `api/index.js` for Vercel Serverless Functions.
- **Database:** PostgreSQL (`17.12` on Supabase `dxbthtswkzqzekgwyyqx`) via `pg` Pool (`server/db/postgres.ts`). Legacy SQLite runtime has been decommissioned from active application routes.
- **File Storage:** Private Supabase Storage bucket `kyc-documents` accessed via `SUPABASE_SERVICE_ROLE_KEY` in `server/db/supabaseClient.ts` and streamed through short-lived HMAC-signed Express URLs (`/api/kyc/documents/:documentId/file?token=...`).
- **Module Boundary Observation:** Frontend uses custom `apiRequest` (`src/lib/api.ts`) over `/api/*` with `credentials: 'include'`. Neither `src/` nor `index.html` imports `@supabase/supabase-js` or references `VITE_SUPABASE_*` (the single `VITE_SUPABASE_ANON_KEY` fallback exists unused at `server/db/supabaseClient.ts:36`).

---

## 4. Build, Compilation & Dependency Audit

| Check | Command | Result | Details |
|---|---|---|---|
| TypeScript | `npm run typecheck` (`tsc --noEmit`) | **PASS** | Exit code `0`, zero type errors |
| Production Build | `npm run build` | **PASS (Warnings)** | `vite build` (`526ms`, `2475 modules`) + `build-server.mjs` (`40ms`) |
| Security Vulnerabilities | `npm audit --json` | **PASS** | `0` vulnerabilities (`348` total deps: `132` prod, `189` dev, `121` optional) |
| Linter | `eslint` | **NOT CONFIGURED** | `.\node_modules\.bin\eslint.cmd` does not exist |

### Build Artifact & Chunk Findings (`vite build` output)
- `dist/assets/index-ceyjCD3d.js`: **`1,464.65 kB`** (gzip `393.09 kB`) — exceeds Vite's `500 kB` threshold.
- `dist/assets/pdf.worker.min-CIqJB0yW.mjs`: **`1,271.91 kB`**
- `dist/assets/pdf-DipdKTYB.js`: **`444.21 kB`** (gzip `133.59 kB`)
- `dist/assets/html2canvas-B7ZDmLzU.js`: **`199.22 kB`** (gzip `46.48 kB`)
- `dist/assets/index.es-Dz7pOhMg.js`: **`151.26 kB`** (gzip `48.84 kB`)
- `dist/assets/purify.es-BE41VYJF.js`: **`30.46 kB`** (gzip `12.16 kB`)
- `dist/assets/index-Bt3_tyrl.css`: **`46.94 kB`** (gzip `9.28 kB`)
- **Plugin Warning (`[INEFFECTIVE_DYNAMIC_IMPORT]`):** `node_modules/jspdf/dist/jspdf.es.min.js` is dynamically imported by `src/lib/documentCompressor.ts`, but statically imported by `src/lib/localPdf.ts` and `src/lib/pdfGenerator.ts`, preventing code splitting.
- **Unnecessary Production Weight:** `src/lib/devPreviewFallback.ts` (`1,136` lines) is imported/bundled into client JS despite `previewModeActive && !import.meta.env.DEV` blocking execution in production (`src/lib/api.ts:25`).

---

## 5. Environment Variable & Secret Isolation Review

- **Local `.env` Keys Present (Names Only):** `PORT`, `NODE_ENV`, `SESSION_SECRET`, `KYC_SIGNING_SECRET`, `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `DATABASE_URL`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`.
- **Missing Test Key in `.env`:** `TEST_DATABASE_URL` is not present in `.env`; isolated PG tests require setting `TEST_DATABASE_URL` explicitly in the test shell (verified safe: `server/db/postgres.ts` fails closed in test runtime if `TEST_DATABASE_URL` is missing or points to Supabase/production/non-loopback hosts).
- **Vercel Production Env Vars Verified Present:** `KYC_SIGNING_SECRET`, `SESSION_SECRET`, `DATABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_URL`.
- **Production Guards Verified:**
  - `server/services/kycStorageService.ts:29-39`: `getKycSigningKey()` throws an error if `KYC_SIGNING_SECRET` is omitted in production/Vercel runtimes.
  - `server/security/auth.ts:39-55`: `isLocalDevPreviewAllowed()` returns `false` when `NODE_ENV === 'production'`, `VERCEL` is set, `VERCEL_ENV` is set, `NODE_ENV === 'test'`, or `VITEST` is set.
  - `.env` is gitignored and excluded from `origin` / `blesstonjeffrin/chitfund`.

---

## 6. Database Schema, Migrations, Privileges & Integrity Audit (`dxbthtswkzqzekgwyyqx`)

### 6.1 Migration & Drift Status
- `supabase_migrations.schema_migrations` records **5** applied migrations:
  1. `20261218113735` (`001_initial_schema.sql`)
  2. `20261218113749` (`002_kyc_documents.sql`)
  3. `20261218113758` (`003_customer_profile_enhancements.sql`)
  4. `20261218113939` (`004_schema_alignment_and_security.sql`)
  5. `20261218114000` (`005_reference_seed_data.sql`)
- **Drift vs Local `supabase/migrations/006_final_seven_requirements_alignment.sql`:**
  - `006` is **not** recorded in `supabase_migrations.schema_migrations`.
  - Schema/config portions of `006` **are already present** on live DB: `ux_bid_members_idx_count = 0`, `whole_rupee_check_count = 2` (`bid_month_whole_rupee_amounts_check`, `member_dues_whole_rupee_installment_check`), `company_settings` (`kyc_max_file_size_bytes = 2097152`, `date_format = 'DD-MM-YYYY'`, `enforce_unique_fixed_withdrawal_month = false`, `allow_withdrawal_month_changes = true`), `kyc_document_categories` (`AADHAAR_FRONT = mandatory`, `GAS_CYLINDER_BILL = mandatory`, `PAN_CARD = optional`).
  - **Outstanding Live Drift:** `storage.buckets` (`kyc-documents`) still has `file_size_limit = 5242880` (**5 MB**) instead of `2097152` (**2 MB**).

### 6.2 Security, RLS, Grants & Structural Objects
- **Public Tables:** `24` tables, **all `24` have `rls_enabled = true`**, `rls_forced = false`, and `policy_count = 0` (strict **default-deny** for PostgREST/Data API clients).
- **Schema & Table Privileges:** `PUBLIC`, `anon`, and `authenticated` have `FALSE` for `public` schema `USAGE`/`CREATE` and `0` `role_table_grants` (`postgres` = 168 grants, `service_role` = 168 grants).
- **Views / Functions / Triggers:** `view_count = 0`, `public_functions = []`, `public_triggers = []`.
- **Constraints & Indexes:** `46` foreign keys, `88` indexes in `public`.

### 6.3 Supabase Advisors (`get_advisors`)
- **Security Advisor (`24` INFO findings):** `rls_enabled_no_policy` on all `24` public tables — **intentional** because all data access occurs server-side via Express (`DATABASE_URL`) rather than direct Supabase browser SDK queries.
- **Performance Advisor (`23` INFO findings):**
  - **14 `unindexed_foreign_keys`:** `bid_month.finalized_by`, `customer_documents.uploaded_by`, `customer_documents.verified_by`, `customers.aadhaar_verified_by`, `customers.pan_verified_by`, `fixed_dues.series_code`, `kyc_audit_logs.admin_id`, `kyc_audit_logs.document_id`, `payments.recorded_by`, `payments.reversed_payment_id`, `payments.verified_by`, `payouts.bid_member_id`, `payouts.recorded_by`, `receipts.issued_by`.
  - **9 `unused_index`:** `idx_member_dues_status_date`, `idx_audit_logs_created`, `idx_payments_bid_member_id`, `idx_enrollment_idempotency_expires`, `idx_users_role_id`, `idx_fixed_customers_series_code`, `idx_bid_month_winner_member_id`, `idx_bid_month_winner_customer_id`, `idx_audit_logs_user_id`.

### 6.4 Live Data Integrity Snapshot (Read-Only)
- Live operational counts: `14` customers, `3` fixed groups, `17` fixed members, `2` bid groups, `10` bid members, `46` receipts, `1` payout, `2` users (`developer_admin` + `client_admin`), `5` KYC docs.
- Constraint/business rule health checks on live rows:
  - Non-15th Fixed dues: **`0`**
  - Non-15th Bid dues: **`0`**
  - Invalid paid Fixed dues: **`0`**
  - Fractional rupee Bid dues: **`0`**
  - Payments `<= 0`: **`0`**
- **Legacy KYC Data Hygiene Gap:** `13` active customers lack `GAS_CYLINDER_BILL` and `12` active customers lack `AADHAAR_FRONT` from earlier pre-Requirement-3 records (safely preserved and flagged in UI, not broken).

---

## 7. Backend Security & Express API Audit

### 7.1 Transport, CORS, Headers & Rate Limiting
1. **Permissive CORS (`server/index.ts:30-35`):** `cors({ origin: true, credentials: true })` reflects any arbitrary `Origin` header with `Access-Control-Allow-Credentials: true` (confirmed live on `/api/health`: `Access-Control-Allow-Credentials: true`, `Vary: Origin`). Because `chitflow_session` uses `SameSite=Lax`, cross-site state-changing `POST`/`PATCH`/`DELETE` requests are partially mitigated on modern browsers, but credentialed cross-origin `GET` reads can be exposed to malicious origins if a user visits an attacker page in a cross-origin scenario.
2. **PostgreSQL TLS Certificate Bypass (`server/db/postgres.ts:170`):** Non-local `DATABASE_URL` connections use `ssl: isLocal ? false : { rejectUnauthorized: false }`, bypassing server certificate verification against Supabase PostgreSQL.
3. **No Security Middleware / Response Hardening (Live headers on `https://chitfund-sandy.vercel.app`):**
   - `X-Powered-By: Express` exposed on `/api/*`.
   - Missing `X-Frame-Options: DENY` / `frame-ancestors`, `X-Content-Type-Options: nosniff` (note: only `/api/kyc/documents/:id/file` sets `nosniff`), `Content-Security-Policy`, and `Referrer-Policy`.
   - `/api/health` returned `Cache-Control: public, max-age=0, must-revalidate` instead of `private, no-store` on API routes.
4. **No Rate Limiting:** Zero throttling on `/api/auth/login`, `/api/auth/setup`, `/api/auth/change-password`, `/api/admin/users/:id/reset-password`, or `/api/kyc/documents/:documentId/file` (`authRoutes.ts`, `adminRoutes.ts`, `kycRoutes.ts`).

### 7.2 Authentication, Sessions & RBAC
- Password hashing uses Node `crypto.scrypt` with random salts and timing-safe checks (`server/security/auth.ts`).
- Temporary password gate (`TEMP!` prefix / `mustChangePassword`) enforced cleanly on `ChangePasswordGate` (`src/pages/AuthPage.tsx:248-328`) and verified by tests.
- **Role & Permission Separation (`server/db/constants.ts:1-76`):**
  - `developer_admin` (`akshayahemraj28@gmail.com`) includes `users.manage` and exclusive `demo.reset`.
  - `client_admin` (`alaiammanchitfund@gmail.com`) holds operational, settings, audit, and individual delete permissions, intentionally excluding `users.manage` and `demo.reset`.
  - Bulk demo/workspace reset endpoints enforce `demo.reset` plus explicit `akshayahemraj28@gmail.com` server-side identity checks.

### 7.3 File Upload, Signed URLs & Input Validation
- **KYC Storage & Upload Security (`server/services/kycStorageService.ts`, `server/routes/kycRoutes.ts`):**
  - Magic-byte inspection (`detectVerifiedMimeType`) restricts uploads to genuine JPEG, PNG, and PDF files.
  - Multer accepts up to `25 MB` (`KYC_MAX_INPUT_FILE_SIZE_BYTES`) and compresses/caps stored output at `2 MB` (`KYC_MAX_FILE_SIZE_BYTES = 2097152`) via `prepareCompressedDocumentBuffer`.
  - `file_name` is sanitized via `.replace(/[^\w.\-\s()]/g, '_').slice(0, 180)` before DB persistence (`kycRoutes.ts:355`), mitigating `Content-Disposition` header injection.
  - `GET /api/kyc/documents/:documentId/file` verifies `requireAuth`, `requirePermission('kyc.view')`, `verifySignedDocumentToken(token, documentId)`, and strict `payload.userId === req.user!.id`, returning `Cache-Control: private, no-store, no-cache, must-revalidate` and `X-Content-Type-Options: nosniff`.
- **Minor Input Validation Gap (`server/routes/adminRoutes.ts:93`):** `/notifications/:id/read` casts `req.params.id` without `Number.isSafeInteger` + `> 0` validation (unlike `fixedChitRoutes.ts` delete routes).

---

## 8. Business Logic, Financial Rules & Module Audit

### 8.1 Core Rules Verified Against Implementation & Tests
- **Fixed Chit (`Series A–D`):** 20-month duration, Month 1 reserved for company (`withdrawal_month >= 2`), 96% payout & 4% commission rules preserved, multiple enrollments allowed across open months, editable withdrawal months supported when configured, partial payments & remaining balances tracked cleanly, payout routes acquire `FOR UPDATE` locks on `fixed_customers` (`fixedChitRoutes.ts:650`).
- **Bid Chit (`BID_1L`, `BID_3L`, `BID_4L`, `BID_4_8L`):** Whole-rupee rounding (`Math.ceil` / no fractional installments), live/reserved company month enforcement (Month 2 and ending month), `bid_month_whole_rupee_amounts_check` and `member_dues_whole_rupee_installment_check` enforced at DB + API levels.
- **Monthly Due Date (`15th`):** `computeMonthlyDueDate15th` and live Fixed/Bid dues verified `0` non-15th rows on live database.
- **Customers & Indirect Customers:** `Direct / Indirect` naming format preserved across customer listings, Fixed Chit, Bid Chit, search, bills, receipts, and PDF exports without duplicating customer records; KYC enforces mandatory Aadhaar + Gas Cylinder Bill (with PDF address & Aadhaar/PAN extraction) and optional PAN.
- **Receipts & WhatsApp Integration:** Adjacent Download PDF + WhatsApp share actions present for individual payments and monthly totals (`ReceiptWhatsAppActions.tsx`, `CustomerMonthlyPayments.tsx`), with Indian `+91` phone normalization and synchronous `window.open` handling avoiding false popup-blocked warnings; image bill generation (`billImage.ts`) and prior-month December -> November receipt rules preserved.

### 8.2 Date / Timezone Consistency Bug (Medium)
While business clock helpers (`shared/businessDate.ts`) exist for IST (`UTC+05:30`), several places still fall back to **UTC** via `new Date().toISOString().slice(0, 10)`:
- `server/routes/adminRoutes.ts:39, 103` (notification/audit date defaults)
- `server/routes/reportRoutes.ts:166`
- `src/pages/CustomersPage.tsx:257`
- `src/pages/BidChitPage.tsx:318`
- `src/pages/PaymentsAndReceiptsPage.tsx:113`
Between `00:00` and `05:29` IST, `toISOString().slice(0, 10)` yields yesterday's UTC date instead of today's IST business date.

### 8.3 Unmounted Pages / Dead or Hidden Routes (Medium)
- `src/pages/ReportsPage.tsx` (10 financial reports with backend `/api/reports`), `src/pages/PaymentsAndReceiptsPage.tsx` (`PaymentsPage` & `ReceiptsPage` with `/api/payments`), and `NotificationsPage` remain intentionally unmounted in `src/App.tsx:45-92` and `src/components/layout/AppShell.tsx` navigation, leaving implemented backend/frontend features inaccessible through sidebar navigation.

### 8.4 Performance Observation
- `server/routes/reportRoutes.ts` (`FIXED_CHIT` query) executes correlated subqueries per row rather than pre-aggregated CTE/joins; combined with the `14` unindexed FK lints in Supabase `get_advisors`, query latency will rise as historical payment volume scales.

---

## 9. Frontend, UX & Responsive Audit

- `src/index.css:1-54` sets `overflow-x: clip` globally on `html, body` and defines `tabular-nums`, custom subtle scrollbars, and `@media print` rules.
- `src/components/ui/Primitives.tsx:40-57` uses responsive touch-friendly button heights (`min-h-11 sm:min-h-10`, `min-h-10 sm:min-h-9`).
- Component tests (`sidebarNavigation.test.tsx`, `paymentStatusFilter.test.tsx`, `customerBill.test.tsx`, `receiptView.test.tsx`, `customerProfileUi.test.tsx`, `groupPaymentWorkflow.test.tsx`, `receiptWhatsAppSharing.test.tsx`, `bidSchemeGroups.test.tsx`) verified component rendering and interactions in Vitest `jsdom`.
- **Gap:** Live cross-viewport visual inspection (`320px` to `1920px`) on `https://chitfund-sandy.vercel.app` inside an authenticated browser session could not be run in this read-only session (`Chrome DevTools` live authenticated browser session unavailable).

---

## 10. Regression Test Plan & Executed Verification Matrix

Executed `npx vitest run` with `TEST_DATABASE_URL="postgres://postgres@127.0.0.1:55432/alaiammanchitfund_test"` against isolated local PostgreSQL `18.6` (`alaiammanchitfund_test`), then shut down the local PG daemon cleanly (`server stopped`).

| Suite / Area | Tests | Outcome | Scope / Notes |
|---|---:|---|---|
| `tests/pgFoundation.test.ts` | 4 | **PASS** | Isolation guard, production/Supabase refusal, type parsers, TX rollback |
| `tests/pgAuthAdmin.test.ts` | 3 | **PASS** | Prod `SESSION_SECRET` fail-closed, `X-Dev-Preview` block, setup, scrypt, RBAC |
| `tests/pgCustomersKyc.test.ts` | 3 | **PASS** | Prod `KYC_SIGNING_SECRET` fail-closed, MIME spoof/path block, signed URL access |
| `tests/pgConcurrencyFinancials.test.ts` | 3 | **PASS** | `FOR UPDATE` double-payment/payout prevention, dashboards, whole-rupee CHECK |
| `tests/pgDemoResetAndRbac.test.ts` | 6 | **PASS** | `developer_admin` vs `client_admin` separation, `demo.reset`, `mustChangePassword` |
| `tests/apiWorkflows.test.ts` | 6 | **PASS** | Unauth 401, Fixed & Bid lifecycles, live auction schedule/lock, company months |
| `tests/inlineEnrollment.test.ts` | 12 | **PASS** | Mandatory KYC gate, mobile dedup, multi-slot direct customer, group numbering A–D |
| `tests/customerModule.test.ts` | 8 | **PASS** | Multi-filters, Fixed/Bid profiles, independent Aadhaar/PAN, Direct/Indirect, PDF export |
| `tests/kycWorkflows.test.ts` | 8 | **PASS** | Masking, gas bill address PDF extraction, Aadhaar+Gas mandatory, PAN optional |
| `tests/groupPaymentWorkflow.test.tsx` | 9 | **PASS** | WhatsApp messages, installment table UI, 15th overdue boundary, partial/full payments |
| `tests/receiptWhatsAppSharing.test.tsx` | 5 | **PASS** | `+91` formatting, `wa.me` links, Fixed/Bid PDF receipts, API RBAC |
| `tests/chitCalculations.test.ts` | 15 | **PASS** | Fixed Chit Series A–D 20-month calculations, 96%/4% split |
| `tests/bidCalculator.test.ts` | 16 | **PASS** | Bid Chit whole-rupee installment rounding and commission/dividend formulas |
| `tests/bidSchemeGroups.test.tsx` | 5 | **PASS** | Bid Chit scheme group rendering and scheme constraints |
| `tests/paymentStatusFilter.test.tsx` | 9 | **PASS** | Paid/Pending/Overdue filter pills and clear-on-reclick |
| `tests/paymentDues.test.ts` | 4 | **PASS** | Monthly dues computation and pending balances |
| `tests/billImage.test.ts` | 4 | **PASS** | Bill receipt image structure, prior-month bill rules |
| `tests/customerBill.test.tsx` | 1 | **PASS** | Multi-slot / Bid Chit consolidated customer bill UI |
| `tests/receiptView.test.tsx` | 3 | **PASS** | Sign-in localization, multi-page PDF pagination, unpaid bill |
| `tests/customerProfileUi.test.tsx` | 3 | **PASS** | Customer profile display formatting and controls |
| `tests/reminders.test.ts` | 3 | **PASS** | Due/payout reminder timing rules |
| `tests/sidebarNavigation.test.tsx` | 2 | **PASS** | Role-aware sidebar navigation rendering |
| **Total Vitest** | **132** | **PASS (22/22 files)** | `45.49s`, zero failures, zero skips |
| Live Vercel Smoke (`/` & `/api/health`) | 2 | **PASS** | `HTTP 200`, `{"status":"ok","service":"chitflow-pro-api","database":"postgresql"}` |
| Authenticated E2E Browser UI & Responsive Matrix (`320px`–`1920px`) | — | **NOT TESTED** | `REQUIRES LIVE AUTHENTICATED BROWSER SESSION` (no credentials/Chrome DevTools attached) |

---

## 11. Consolidated Issue Classification Register

| Issue ID | Severity | Module | Exact File / Location | Description | Repro | Expected | Actual | Root Cause | Recommended Fix | Risk |
|---|---|---|---|---|---|---|---|---|---|---|
| **AUD-01** | **HIGH** | Backend / Security | `server/index.ts:30-35` | Permissive CORS allows any `Origin` with credentials | Send `Origin: https://evil.example` to `/api/health` | Allowlisted origins only (`chitfund-sandy.vercel.app`, explicit localhost dev) | `Access-Control-Allow-Credentials: true` + `Vary: Origin` reflects arbitrary origin | `cors({ origin: true, credentials: true })` | Replace `origin: true` with strict env-driven origin allowlist | Low (verify Vercel preview/prod domains in allowlist) |
| **AUD-02** | **HIGH** | Database / TLS | `server/db/postgres.ts:170` | Production Postgres TLS skips certificate validation | Connect in non-local runtime | Verify Supabase CA / TLS cert chain (`rejectUnauthorized: true` with CA bundle or strict SSL) | `{ rejectUnauthorized: false }` | Quick SSL compatibility workaround | Configure `rejectUnauthorized: true` using Supabase root CA / standard TLS | Low (test connection against Supabase pooler/direct host first) |
| **AUD-03** | **HIGH** | Live DB / Storage | Live Supabase `storage.buckets` (`kyc-documents`) & `schema_migrations`; local `supabase/migrations/006_final_seven_requirements_alignment.sql` | Bucket size limit & migration history drift on live project | Query `storage.buckets` and `schema_migrations` | `kyc-documents` `file_size_limit = 2097152` (2 MB) & `006` recorded in `schema_migrations` | `file_size_limit = 5242880` (5 MB) and `006` absent from `schema_migrations` | `006` table changes applied out-of-band without `storage.buckets` update or migration registration | Run targeted `UPDATE storage.buckets SET file_size_limit = 2097152` + register `006` cleanly via approved Supabase migration | Low (does not alter existing files) |
| **AUD-04** | **MEDIUM** | Security / Headers | `server/index.ts`, Vercel headers | Missing HTTP security headers, exposed `X-Powered-By`, missing API `no-store` | `HEAD /` and `GET /api/health` on `chitfund-sandy.vercel.app` | `X-Powered-By` disabled; `X-Frame-Options`, `X-Content-Type-Options`, `CSP`, `Referrer-Policy`, `Cache-Control: no-store` on `/api/*` | `X-Powered-By: Express`, `Access-Control-Allow-Origin: *` on `/`, `Cache-Control: public, max-age=0` on `/api/health` | No `helmet` / response-header middleware or `vercel.json` headers | Add `app.disable('x-powered-by')`, Express security headers + API `no-store` middleware, and static headers in `vercel.json` | Low (test PDF/blob preview iframe or `window.open` CSP compatibility) |
| **AUD-05** | **MEDIUM** | Security / Auth | `server/routes/authRoutes.ts`, `adminRoutes.ts`, `kycRoutes.ts` | No rate limiting on login, setup, password reset, or KYC file stream | Repeatedly POST `/api/auth/login` | Progressive throttling / IP+identifier rate limits (`429`) | Unlimited attempts accepted | No `express-rate-limit` or Vercel edge rate limiting configured | Add rate limiter middleware on auth and signed-file routes (note serverless memory limits — consider DB/Upstash or sliding edge rule) | Low |
| **AUD-06** | **MEDIUM** | Business Dates | `server/routes/adminRoutes.ts:39,103`, `reportRoutes.ts:166`, `src/pages/CustomersPage.tsx:257`, `BidChitPage.tsx:318`, `PaymentsAndReceiptsPage.tsx:113` | UTC `toISOString().slice(0,10)` used instead of IST `businessNow().date` | Trigger default dates between `00:00` and `05:29` IST | IST business date (`YYYY-MM-DD`) | Previous day's UTC date returned | Direct `new Date().toISOString().slice(0, 10)` calls | Replace with `businessNow().date` | Minimal |
| **AUD-07** | **MEDIUM** | Build / Performance | `vite build`, `src/lib/documentCompressor.ts`, `src/lib/devPreviewFallback.ts` | Single large `1,464.65 kB` JS bundle & `INEFFECTIVE_DYNAMIC_IMPORT` on `jspdf`; `devPreviewFallback.ts` bundled in prod | Run `npm run build` | Code-split routes/PDF libs and tree-shake `devPreviewFallback.ts` out of prod bundle | One `1.46 MB` entry chunk + `jspdf` warning | Static imports of pages & `jspdf`; runtime flag checks without `import.meta.env.DEV` dead-code guard around import | Lazy-load routes (`React.lazy`) and dynamic-import `devPreviewFallback.ts` only under `import.meta.env.DEV` | Low (test Vite chunking) |
| **AUD-08** | **MEDIUM** | Product / Navigation | `src/App.tsx:45-92`, `src/components/layout/AppShell.tsx` | Built `ReportsPage`, `PaymentsAndReceiptsPage`, `NotificationsPage` unmounted from UI nav | Open sidebar navigation | Decision on whether to expose or explicitly retire/archive | Pages compiled and tested in isolation but unreachable in sidebar | Intentionally held out of navigation during earlier phase | Confirm product owner preference; mount cleanly or document exclusion | Low |
| **AUD-09** | **LOW** | Data Hygiene | Live `customers` + `customer_documents` | Legacy active customers lack mandatory `GAS_CYLINDER_BILL` (`13/14`) / `AADHAAR_FRONT` (`12/14`) | Query live DB for active customers without `is_current` docs | Either grandfathered/remediated client KYC uploads or tracked badge | Legacy customers remain active without docs | Seeded/created prior to Requirement 3 enforcement | Collect & upload real KYC docs via UI when onboarding live records | None |
| **AUD-10** | **LOW** | Backend / Validation | `server/routes/adminRoutes.ts:93` | `/notifications/:id/read` lacks integer validation | Call `/notifications/abc/read` | `400 Invalid notification ID` | `NaN` passed to PostgreSQL (`500` error) | Missing `Number.isSafeInteger(id) && id > 0` check | Add integer param validation helper across route params | Minimal |
| **AUD-11** | **LOW** | DB / Performance | Live `dxbthtswkzqzekgwyyqx`, `server/routes/reportRoutes.ts` | 14 unindexed foreign keys + 9 unused indexes (`get_advisors`), correlated subqueries in reports | Run Supabase `get_advisors(performance)` | Covering indexes on frequent join/FK columns; CTE aggregation in reports | 14 `unindexed_foreign_keys` & 9 `unused_index` INFO lints | Initial schema omitted audit/FK indexes and report uses per-row subqueries | Add targeted covering indexes if table scale grows; refactor `FIXED_CHIT` report query | Low |
| **AUD-12** | **LOW** | Operations / Git | Git remotes (`origin` vs `blesstonjeffrin/chitfund`) | `origin` (`alaiammanchitfund-ui/chit-fund-management-software`) is 15 commits behind `release/client-deployment` (`79b2176`) | Compare `origin/release/client-deployment` vs `HEAD` | Client remote synced once approved | Client repo misses WhatsApp, receipt & alignment fixes | Pushes targeted `blesstonjeffrin/chitfund` during rapid iterations | Sync `origin` after user approval | Low |
| **AUD-13** | **INFO** | Tooling / QA | `package.json`, `node_modules` | No ESLint or `vite-plugin-pwa` installed; `docs/client-migration/`, `Start-Preview.cmd`, `start-preview.mjs`, `test-results.log` untracked | Inspect repo root & `node_modules/.bin` | Clean workspace hygiene & lint check in CI | Untracked helper files and no `lint` script | Ad-hoc verification scripts left untracked | Clean/ignore scratch files and optionally add ESLint | None |

---

## 12. PWA Readiness Assessment (Assessment Only — Not Implemented)

**Current Status:** **NOT READY (`0/6` core PWA prerequisites present)**

| Requirement | Current State | Required Action When Implementing PWA |
|---|---|---|
| Web App Manifest (`manifest.webmanifest`) | **Missing** (`public/` does not exist) | Create `public/manifest.webmanifest` (`name`, `short_name`, `display: "standalone"`, `start_url: "/"`, `theme_color: "#14243A"`, `background_color: "#F4F6F9"`) and link in `index.html` |
| Installable Icons (`192x192`, `512x512`, `maskable`, `apple-touch-icon`) | **Missing** | Generate crisp PNG icons under `public/icons/` and add Apple/favicon tags in `index.html` |
| Theme / Mobile Viewport Meta Tags | Partial (`viewport` exists; `theme-color` & `apple-mobile-web-app-capable` missing) | Add `<meta name="theme-color" content="#14243A" />` and iOS web app meta tags in `index.html` |
| Service Worker (`vite-plugin-pwa` / Workbox) | **Missing** | Configure `vite-plugin-pwa` (`registerType: 'prompt'` or controlled `'autoUpdate'`) |
| Sensitive Endpoint & Financial Data Cache Isolation | **CRITICAL PREREQUISITE** | **Must** enforce `NetworkOnly` for `/api/*` (especially `/api/auth/*`, `/api/kyc/*`, `/api/payments/*`, `/api/customers/*`, `/api/admin/*`) so **no** KYC documents, Aadhaar/PAN masks, financial ledgers, or session state are ever stored in Cache Storage on shared devices |
| App Shell Bundle & Worker Size | **Needs Optimization** (`index-*.js` is `1.46 MB`) | Code-split routes and PDF workers first so mobile SW precache payload stays small and fast |
| Offline UX Handling | **Missing** | Add explicit read-only "You are offline" banner; block financial mutations (`payments`, `payouts`, `enrollments`) gracefully when `navigator.onLine === false` |

---

## 13. Prioritized Fix Plan (Awaiting Approval Before Implementation)

*No changes have been applied. Upon your explicit approval, execute sequentially in 6 controlled steps:*

### Step 1 — Critical Security Hardening (`AUD-01`, `AUD-02`, `AUD-04`, `AUD-05`, `AUD-10`)
- Replace `cors({ origin: true, credentials: true })` in `server/index.ts` with strict env-configured origin allowlist.
- Fix `server/db/postgres.ts` SSL configuration to enforce verified TLS against Supabase (`rejectUnauthorized: true` with verified CA chain).
- Disable `X-Powered-By`, add `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy`, baseline `CSP`, and `Cache-Control: private, no-store` on `/api/*`.
- Add rate limiting on `/api/auth/*` and `/api/kyc/documents/:documentId/file`, plus integer param validation on `/api/admin/notifications/:id/read`.

### Step 2 — Live Supabase Bucket & Migration `006` Alignment (`AUD-03`)
- Apply approved migration update to set `storage.buckets` (`kyc-documents`) `file_size_limit = 2097152` (2 MB) and register `006_final_seven_requirements_alignment` cleanly in `schema_migrations`.

### Step 3 — IST Business Date Consistency (`AUD-06`)
- Replace all `new Date().toISOString().slice(0, 10)` occurrences in `adminRoutes.ts`, `reportRoutes.ts`, `CustomersPage.tsx`, `BidChitPage.tsx`, and `PaymentsAndReceiptsPage.tsx` with `businessNow().date`.

### Step 4 — Bundle Splitting & Dev Preview Exclusion (`AUD-07`)
- Dynamically import `devPreviewFallback.ts` strictly inside `import.meta.env.DEV` branches so it is eliminated from production bundles.
- Lazy-load large pages/PDF utilities and resolve `[INEFFECTIVE_DYNAMIC_IMPORT]` on `jspdf`.

### Step 5 — Product Navigation & DB Performance Polish (`AUD-08`, `AUD-11`, `AUD-12`, `AUD-13`)
- Decide whether to surface `ReportsPage` / `PaymentsAndReceiptsPage` / `NotificationsPage` in `AppShell.tsx`.
- Optionally add covering indexes for high-traffic FK columns and refactor `reportRoutes.ts` subqueries.
- Clean untracked scratch artifacts and sync `origin` (`alaiammanchitfund-ui/chit-fund-management-software`) when approved.

### Step 6 — Separate Future Phase: PWA Enablement (Only After Steps 1–5 Verify Clean)
- Add `manifest.webmanifest`, app icons, `theme-color`, `vite-plugin-pwa` with strict `NetworkOnly` on `/api/*`, offline status banner, and mobile install testing.

### Rollback Strategy
- **Code / Vercel:** Revert individual fix commits via `git revert <sha>` or instantaneously promote previous Vercel production deployment (`dpl_6ivPbHZA8czEjMfR3DSBBwKBoR1F`) in Vercel Dashboard.
- **Database / Storage Bucket:** Reverting `file_size_limit` back to `5242880` is a single non-destructive `UPDATE storage.buckets` statement; zero destructive table drops or data mutations are included in Steps 1–6.
