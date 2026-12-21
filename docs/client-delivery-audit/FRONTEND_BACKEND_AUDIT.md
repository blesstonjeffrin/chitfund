# Frontend & Backend Audit Report

---

## 1. Page-by-Page Frontend Audit (`src/`)

| Component / Page | Connected Backend Endpoints | Verified Status & Findings |
|---|---|---|
| `src/App.tsx` & `AppShell.tsx` | `/api/auth/*`, `/api/admin/notifications`, `/api/search` | Renders 6 primary routes (`dashboard`, `customers`, `fixed-chit`, `bid-chit`, `users`, `settings`). **Bugs:** (1) `PaymentsPage`, `ReceiptsPage` (`PaymentsAndReceiptsPage.tsx`), `ReportsPage` (`ReportsPage.tsx`), and `NotificationsPage` are **not wired into `App.tsx` routing**; (2) `AppShell.tsx:139` top search receipt click calls `downloadReceiptPdf` instead of PNG `downloadBillReceiptImage`. |
| `src/pages/AuthPage.tsx` & `AuthContext.tsx` | `GET /api/auth/status`, `GET /api/auth/me`, `POST /api/auth/login`, `POST /api/auth/change-password` | Real cookie-based auth; `ChangePasswordGate` handles `mustChangePassword`; `Open Preview` strictly gated by `import.meta.env.DEV` (and blocked in `production`/Vercel). |
| `src/pages/DashboardPage.tsx` | `GET /api/dashboard/summary`, `GET /api/kyc/queue` | KPIs, monthly charts, recent payments, pending alerts, upcoming payouts, and KYC queue load live DB metrics (`0` hardcoded KPIs in prod mode). **Bug:** Line `380` renders `row.submitted_date.slice(0, 10)` (`YYYY-MM-DD`) instead of `DD-MM-YYYY`. |
| `src/pages/CustomersPage.tsx` | `/api/customers/*`, `/api/kyc/*` | Create/Edit modal, Gas Cylinder Bill OCR address auto-fill button (`"Read Gas Cylinder Bill"`), multi-filter search, full profile tabs, Indirect Customers (`Direct/Indirect`) add/delete card, `CustomerMonthlyPayments` PNG bills, PDF profile export (`"Export Full Details"`). **Nuance:** Customer creation saves without mandatory KYC uploads (upload happens in step 2 or profile). |
| `src/components/kyc/CustomerKycSection.tsx` | `/api/kyc/customers/:id/*`, `/api/kyc/documents/*` | Aadhaar & Gas Cylinder Bill required for `VERIFIED`, PAN optional; auto-fills Aadhaar/PAN numbers & Gas Bill address; compresses uploads `<= 2 MB` via `documentCompressor.ts`; signed short-lived document previews (`120s`). |
| `src/pages/FixedChitPage.tsx` & `FixedCollections.tsx` | `/api/fixed-chit/*`, `/api/payments`, `/api/customers/available-members/fixed/:id` | Series A–D tabs, group creation, member enrollment with `MemberPicker` + `IndirectSlotSelector`, optional/editable withdrawal month, Level 3 `MemberInstallmentManager`, monthly partial payments, PNG bills/receipts, Web Share & WhatsApp links. **Bug:** `FixedCollections.tsx:336` text still says `"Download receipt PDF below"` next to `"Download Image"`. |
| `src/pages/BidChitPage.tsx` & `bidCalculator.ts` | `/api/bid-chit/*`, `/api/payments`, `/api/customers/available-members/bid/:id` | Schemes (`BID_1L_STD` + 3 live auction schemes), Auction Calendar, schedule/finalize/reverse auctions, winner selection, multiple collector payouts, indirect slots. **Bugs:** (1) `bidCalculator.ts:55` & `BidChitPage.tsx:1143` accept decimals up to 2 places on bid entry (violates Req 11); (2) `IndirectSlotSelector.tsx:34` disables direct duplicate selection for same customer in same group (`has_direct_slot`). |
| `src/pages/PaymentsAndReceiptsPage.tsx` | `/api/payments/*` | Fully coded `PaymentsPage` & `ReceiptsPage` with partial payments, reversals, verification, Monthly Bills tab, and colorful PNG reference preview modal, **but currently unreachable via `App.tsx` navigation** and contains stale `"View / PDF"` button label at line `708`. |
| `src/pages/ReportsPage.tsx` | `GET /api/reports` | Supports 10 report types (`DAILY_COLLECTION` through `COMMISSION_REPORT`), DD-MM-YYYY formatting, CSV & PDF table exports, **but currently unreachable via `App.tsx` navigation**. |
| `src/pages/AdminPages.tsx` | `/api/admin/*` | `UsersPage`, `SettingsPage` (company rules, KYC categories, Tamil/English language toggle, audit logs, developer-only `Delete All Data` / `Delete All Demo Data`), `NotificationsPage` (used in top bell via API; page itself unmounted in `App.tsx`). |

---

## 2. Backend & Services Audit (`server/`)

| Module | Endpoints / Responsibilities | Verified Integrity & Findings |
|---|---|---|
| `server/index.ts` & `api/index.js` | App mount, JSON replacer (`OVERDUE` → `UNPAID`), global `/api/search`, Vercel entry `dist-server/index.mjs` | Properly ensures `ensurePgInitialized()` runs before `/api` handlers; bundles cleanly for Vercel serverless. **Finding:** `cors({ origin: true, credentials: true })` reflects any origin rather than an explicit allowlist. |
| `server/routes/authRoutes.ts` & `server/security/auth.ts` | `/setup`, `/login`, `/logout`, `/me`, `/change-password` | `scrypt` per-user salt + `crypto.timingSafeEqual`, HMAC-SHA256 cookies, strict `SESSION_SECRET` requirement in production, `X-Dev-Preview` blocked in production/test. |
| `server/routes/customerRoutes.ts` & `customerEnrollmentService.ts` | CRUD, search, indirect customers, mobile deduplication, idempotent enrollment | Atomic transactions, deletes blocked if linked memberships/payments/payouts exist, direct-customer rename automatically updates `indirect_customers_json` and `slot_holder_name` in Fixed & Bid memberships. **Gap:** Does not validate mandatory Aadhaar/Gas Bill on creation. |
| `server/routes/fixedChitRoutes.ts` | Series, groups, dues, preview, memberships, withdrawal month edit, payouts, deletes | Enforces 96%/4% schedule, Month 1 reserved, optional withdrawal month, safe `PATCH /withdrawal-month` checking already-paid dues, `FOR UPDATE` payout locking. |
| `server/routes/bidChitRoutes.ts` | Schemes, groups, members, auction schedule/finalize/reverse, winner updates, payouts | Month 2 and final month reserved; `ceilPaiseToWholeRupee` prevents fractional-rupee dues; **Gaps:** accepts non-whole-rupee `bidAmountPaise` integers and blocks duplicate direct slots `(groupId, customerId, NULL)` (`409`). |
| `server/routes/paymentRoutes.ts` | Open dues, record payment, verify, reverse, bills, receipts, WhatsApp reminders | Atomic `FOR UPDATE` balance guard, partial payments (`PARTIALLY_PAID`), unique `idempotency_key` & active `transaction_ref`, per-slot `customer_month_slots` for reference PNG bills, immutable audit reversals. |
| `server/routes/kycRoutes.ts`, `kycService.ts`, `kycStorageService.ts`, `documentCompressionService.ts` | Categories, document upload (multer 25MB -> 2MB cap), review, signed preview URLs | Magic-byte MIME verification (`JPG/PNG/PDF`), path-traversal rejection, 120s user-bound signed tokens, private Supabase bucket (`kyc-documents`). **Gap:** Server compression (`documentCompressionService.ts`) only compresses PDFs via zlib; JPEG/PNG >2 MB sent directly to API is rejected rather than resized server-side. |
| `server/routes/dashboardRoutes.ts` & `reportRoutes.ts` | Aggregate KPIs, monthly series, 10 reports | Live SQL aggregation matching DB totals; `reportRoutes` propagates `slot_holder_name` on ledgers, Fixed, Outstanding Dues, and Payout reports. |
| `server/services/demoResetService.ts` | Developer-only bulk demo/workspace reset | Fail-closed guards enforce `developer_admin` identity, local DB only, non-production runtime, exact confirmation phrase. |

---

## 3. Dummy Data & Dead / Unwired Features Check

- **Dummy Data in Production Code:** `src/lib/devPreviewFallback.ts` contains sample data (`Raghavendra Kulkarni`, etc.), which is gated by `import.meta.env.DEV` / `X-Dev-Preview`; production API requests reject `X-Dev-Preview` and query real Supabase PostgreSQL. Live Supabase (`dxbthtswkzqzekgwyyqx`) has `0` `is_demo = TRUE` customers (`13` non-demo customers).
- **Unreachable Pages Without Code Removal:** `PaymentsPage`, `ReceiptsPage`, `ReportsPage`, and `NotificationsPage` exist as complete React components backed by active API routes, but `src/App.tsx` omits them from `NavRoute` (`NAV_ITEMS` intentionally kept at 6 items per prior UX simplification).
- **Frontend vs Unused DB Columns:** Live schema columns like `company_settings.gst_enabled`, `gst_rate_bps`, `late_fee_enabled`, `company_logo_url`, `customers.government_id_ref` are stored/seeded in DB (`gst_enabled = false`, `late_fee_enabled = false`) with minimal or no active runtime calculation logic because GST and late fees remain unconfirmed by client.
