# Client Requirements Verification (Requirements 1–12)

Strict cross-layer verification across Frontend (`src/`), Backend (`server/`), Shared Domain (`shared/`), and Live Supabase (`dxbthtswkzqzekgwyyqx`).

---

## Summary Matrix

| # | Requirement | Status | Summary Finding |
|---|---|---|---|
| 1 | `DD-MM-YYYY` Date Format | **PARTIALLY PASS** | Implemented via `formatDateDDMMYYYY` across modules/exports/receipts; **1 gap** at `DashboardPage.tsx:380` (`submitted_date.slice(0, 10)` renders `YYYY-MM-DD`). |
| 2 | PAN Card Optional | **PASS** | Not mandatory in schema/API/UI; KYC verifies cleanly without PAN. |
| 3 | Aadhaar & Gas Cylinder Bill Mandatory | **PARTIALLY PASS** | Enforced for `KYC VERIFIED` status (`AADHAAR_AND_PAN` mode), **not** blocked at customer registration or chit enrollment (`kyc_require_before_chit_enrollment = false`; live DB has 13 customers and 0 gas bills). |
| 4 | Automatic Address Detection | **IMPLEMENTED (UAT NEEDED)** | Client OCR (`tesseract.js`) + `pdfjs-dist` + server PDF parser implemented; editable manual fallback supported; live scanned LPG bill OCR accuracy not tested in read-only audit. |
| 5 | Compressed File Uploads (<= 2 MB) | **PARTIALLY PASS** | Frontend compresses images/PDFs to `<= 2 MB` (`KYC_MAX_FILE_SIZE_BYTES`); originals not stored; server lacks JPEG/PNG compression for direct API >2 MB uploads; Supabase bucket limit is 5 MB. |
| 6 | Pending Amount Calculation | **PASS** | Exact integer-paise `installment_paise - amount_paid_paise` verified across Fixed, Bid, Dashboard, Customer Profile, and Reports. |
| 7 | Partial Payments | **PASS** | Fixed (`FixedCollections.tsx`), Bid (`MemberInstallmentManager.tsx`), `PaymentsPage`, and `POST /api/payments` support multiple partial installments and `PARTIALLY_PAID` / `PAID` states. |
| 8 | Monthly Due Date on 15th | **PASS** | `computeMonthlyDueDate15th` enforces 15th; live Supabase verified `0` non-15th rows across 280 Fixed dues, 14 Bid dues, and 26 Bid months. |
| 9 | Fixed Chit Withdrawal Month Optional & Editable | **PASS** | `withdrawal_month` nullable (`CHECK` allows `NULL` or `2..20`), `enforce_unique_fixed_withdrawal_month = false`, editable anytime before payout via `PATCH /memberships/:id/withdrawal-month`. |
| 10 | Duplicate Membership in Bid Chit | **PARTIALLY IMPLEMENTED / GAP** | Allowed across groups OR 1 direct + N indirect slots (`Direct/Indirect`); **blocked** for the same direct customer holding 2 direct slots (`slot_holder_name IS NULL`) in the **same** Bid group by DB index `ux_bid_members_active_customer_slot`, `bidChitRoutes.ts:575-587`, and `IndirectSlotSelector.tsx:34`. |
| 11 | Whole Number Bid Values | **PARTIALLY IMPLEMENTED / GAP** | Calculated monthly **installments** are ceiling-rounded (`ceilPaiseToWholeRupee`, `0` fractional-rupee rows in DB); **however**, bid **entry inputs** still allow 2 decimals in `bidCalculator.ts:55` & `BidChitPage.tsx:1143`, and backend `bidAmountPaise` only checks integer paise, not `% 100 === 0`. |
| 12 | Colorful Image Receipts Instead of PDF | **PARTIALLY PASS** | Crisp color-coded PNG generator (`billImageGenerator.ts`: Red = Taken, White = Not Taken) active in receipts/bills/WhatsApp modal; **gaps**: `AppShell.tsx:139` top search still calls `downloadReceiptPdf`, `FixedCollections.tsx:336` text still mentions `PDF`, and `PaymentsAndReceiptsPage.tsx:708` button still reads `View / PDF`. |

---

## Detailed Evidence per Requirement

### Requirement 1 — Date Format (`DD-MM-YYYY`)
- **Verified Working:**
  - `shared/businessDate.ts`: `formatDateDDMMYYYY` and `formatDateTimeDDMMYYYY` convert `YYYY-MM-DD`, `DD/MM/YYYY`, `Date`, and timestamps consistently in IST (`UTC+05:30`).
  - `company_settings.date_format` in live DB is `'DD-MM-YYYY'`.
  - Applied in `CustomersPage.tsx`, `FixedChitPage.tsx`, `BidChitPage.tsx`, `FixedCollections.tsx`, `MemberInstallmentManager.tsx`, `CustomerMonthlyPayments.tsx`, `PaymentsAndReceiptsPage.tsx`, `ReportsPage.tsx`, `AuctionCalendar.tsx`, `AdminPages.tsx`, `billImageGenerator.ts`, and `pdfGenerator.ts`.
  - Storage remains native PostgreSQL `DATE` (`YYYY-MM-DD`) so date sorting, comparisons (`due_date < $1`), and range filters operate deterministically without string-sort bugs.
- **Defects Found:**
  1. `src/pages/DashboardPage.tsx:380`: KYC review queue table displays `{row.submitted_date ? row.submitted_date.slice(0, 10) : '—'}` (outputs `YYYY-MM-DD` instead of `formatDateDDMMYYYY(row.submitted_date)`).
  2. Native `<input type="date">` fields (`type="date"` in modals/filters) follow browser OS locale formatting visually while reading/writing ISO values.

### Requirement 2 — PAN Card Optional
- **Verified Working:**
  - **Database:** `customers.pan_kyc_status` defaults to `'NOT_SUBMITTED'`; `pan_masked_number`, `pan_rejection_reason`, `pan_updated_at`, `pan_verified_by` are nullable. Live `kyc_document_categories` row `PAN_CARD` has `is_mandatory_by_default = false`.
  - **Shared / Backend:** `shared/kycEngine.ts:154-174` (`getRequiredDocumentCodes`) omits `PAN_CARD` in both identity modes; `server/services/kycService.ts:31-38` forces `PAN_CARD.is_mandatory_by_default = FALSE`.
  - **Verified by Test:** `tests/customerModule.test.ts` confirms customer overall KYC reaches `VERIFIED` while `pan.status === 'PENDING_VERIFICATION'`.

### Requirement 3 — Aadhaar and House Cylinder Bill Mandatory
- **Verified Working:**
  - Live `kyc_document_categories` has `AADHAAR_FRONT` (`is_mandatory_by_default = true`) and `GAS_CYLINDER_BILL` (`is_mandatory_by_default = true`).
  - `evaluateCustomerKycStatus` (`shared/kycEngine.ts`) requires both `AADHAAR_FRONT` and `GAS_CYLINDER_BILL` to be uploaded and `APPROVED` before `customers.kyc_status` becomes `'VERIFIED'`.
- **Verified Gaps / Nuances:**
  - **Customer Registration Bypass:** `POST /api/customers` (`server/routes/customerRoutes.ts`) and `CustomersPage.tsx` (`validateCustomerForm`) only mandate `fullName`, `mobile`, and `address`. A customer can be created without uploading Aadhaar or Gas Cylinder Bill (evidenced in live DB: 13 customers exist, `customer_documents` has 3 `AADHAAR_FRONT` and `0` `GAS_CYLINDER_BILL`).
  - **Chit Enrollment Gate Off:** Live `company_settings.kyc_require_before_chit_enrollment` is `false`.
  - **Alternative ID Mode:** `ALTERNATIVE_ID_AND_PAN` mode (`shared/kycEngine.ts:156-164`) lets Passport / Voter ID / Driving License substitute for `AADHAAR_FRONT`.

### Requirement 4 — Automatic Address Detection
- **Mechanism Identified:**
  - **Browser OCR + PDF Text (`src/lib/gasBillExtractor.ts`):** Uses `pdfjs-dist` text extraction (up to 2 pages), falling back to canvas render + `tesseract.js` (`eng`) OCR for scanned PDFs and JPG/PNG images; parses address and 6-digit PIN via `extractAddressFromGasBillText` (`shared/kycEngine.ts:251-306`).
  - **Server Fallback (`server/services/gasBillParser.ts`):** Extracts PDF text from uncompressed or `/FlateDecode` streams when direct PDF upload lacks client-supplied `extractedAddress`.
  - **Two Entry Points:** `CustomersPage.tsx:2250-2290` (`"Read Gas Cylinder Bill"` populates the create/edit address inputs without persisting the file) and `CustomerKycSection.tsx` (`GAS_CYLINDER_BILL` upload persists document AND updates `customers.address` / `pin_code` via `saveUploadedCustomerDocument`).
  - **Editable Address:** Admins can review and manually edit `form.address` or `billAddressInput`.
- **Untested Limitation:** Real-world photographed Indane / HP / Bharat Gas bills were not OCR-tested during this read-only audit.

### Requirement 5 — Compressed File Uploads (2 MB)
- **Distinction Between Input Cap, Compression Target, and Bucket Cap:**
  - **Intake Cap:** `multer` allows up to **25 MB** (`KYC_MAX_INPUT_FILE_SIZE_BYTES = 25 * 1024 * 1024`).
  - **Frontend Compression Target (Active Path):** `src/lib/documentCompressor.ts` steps down JPEG quality (`0.84` → `0.24`) and max dimension (`2000px` → `640px`) for images, and renders >2 MB PDFs into JPEG-compressed PDFs (`scale 1.4 → 0.7`, `quality 0.74 → 0.34`), guaranteeing output `<= 2 MB`. **Original files are discarded; only the compressed file is uploaded and stored.**
  - **Backend Compression (`documentCompressionService.ts`):** Only runs lossless `zlib.deflateSync` on uncompressed PDF streams; does **not** compress JPEG/PNG buffers. Direct API callers sending >2 MB images receive `HTTP 400`.
  - **Storage Bucket Config:** `company_settings.kyc_max_file_size_bytes = 2097152` (2 MB, enforced by `kycRoutes.ts:346`), while Supabase `storage.buckets` (`kyc-documents`) has `file_size_limit = 5242880` (5 MB). Live DB's 3 stored docs are all `59 KB`–`233 KB`.

### Requirement 6 — Pending Amount
- **Verified Working:**
  - Every module computes balance strictly in integer paise (`installment_paise - amount_paid_paise`).
  - Checked in `dashboardRoutes.ts` (`totalOutstandingPaise`), `customerRoutes.ts` (`outstandingDues`, `financialSummary.totalPendingPaise`), `fixedChitRoutes.ts` (`remaining_paise`), `bidChitRoutes.ts` (`outstanding_paise`), and `reportRoutes.ts` (`OUTSTANDING_DUES`).

### Requirement 7 — Partial Payments
- **Verified Working:**
  - Backend `POST /api/payments` (`paymentRoutes.ts:378-460`) accepts any positive integer `amountPaise <= openBalance` for both Fixed and Bid dues, accumulates `amount_paid_paise`, updates status to `PARTIALLY_PAID` (when `< installment_paise`) or `PAID` (when `>= installment_paise`), creates receipts per installment payment, and prevents concurrent overpayment via `FOR UPDATE OF fd/md`.
  - Frontend `FixedCollections.tsx`, `MemberInstallmentManager.tsx`, and `PaymentsAndReceiptsPage.tsx` all allow entering partial rupee amounts and display paid vs pending amounts.

### Requirement 8 — Monthly Due Date = 15th
- **Verified Working:**
  - `computeMonthlyDueDate15th(startDateIso, monthNumber)` (`shared/fixedChitEngine.ts:199`) shifts month index safely across year boundaries and pins day to `-15`.
  - Live Supabase check confirmed `0` rows not on the 15th across `fixed_dues` (`280`), `member_dues` (`14`), and `bid_month` (`26`).

### Requirement 9 — Fixed Chit Withdrawal Month Optional & Editable
- **Verified Working:**
  - **DB:** `fixed_customers_withdrawal_month_check` permits `NULL` or `2..20`. Live `fixed_groups` has all 3 groups with `enforce_unique_withdrawal_month = false`; `fixed_customers` already has `1` row with `withdrawal_month IS NULL`.
  - **Backend & UI:** `FixedChitPage.tsx:926-937` defaults to optional `"Assign later"` and `Edit Withdrawal Month` (`PATCH /api/fixed-chit/memberships/:id/withdrawal-month`) recalculates all 20 dues cleanly before `payout_status = 'PAID'`, guarding against overpaid months.

### Requirement 10 — Duplicate Membership in Bid Chit
- **Verified Working (Cross-Group & Indirect-Slot Forms):** Same customer can join multiple Bid groups, and can hold 1 direct slot + N distinct indirect slots (`Anitha ST` + `Anitha ST/Nithya`) in the same Bid group.
- **Verified Gap (Same Direct Person Twice in Same Bid Group Without Indirect Label):**
  1. Live PostgreSQL index `ux_bid_members_active_customer_slot ON bid_members(bid_group_id, customer_id, COALESCE(lower(slot_holder_name), '')) WHERE status = 'ACTIVE'` rejects inserting two direct slots (`slot_holder_name IS NULL`) for the same `customer_id` in one `bid_group_id`.
  2. `server/routes/bidChitRoutes.ts:575-587` explicitly throws `409 Conflict` for duplicate `(groupId, customerId, slotHolderName)`.
  3. `src/components/IndirectSlotSelector.tsx:34` disables `"Direct Customer"` when `customer.has_direct_slot` is true.

### Requirement 11 — Whole Number Bid Values
- **Verified Working (Calculated Installments):** `shared/bidChitEngine.ts:142` applies `ceilPaiseToWholeRupee` so monthly member dues are whole rupees (`0` fractional-rupee rows in live `member_dues` and `bid_month`).
- **Verified Gap (Bid Input Validation):**
  1. `src/lib/bidCalculator.ts:55` validates `/^\d+(?:\.\d{1,2})?$/` (explicitly allowing decimal entries in `BidChitPage.tsx:1143`).
  2. `server/routes/bidChitRoutes.ts` (`POST /auctions/preview` & `/auctions/finalize`) validates `bidAmountPaise: z.number().int().nonnegative()` without checking `bidAmountPaise % 100 === 0`.

### Requirement 12 — Colorful Image Receipts Instead of PDF
- **Verified Working:**
  - `src/lib/billImageGenerator.ts` draws a high-DPI PNG replicating the client's Excel bill layout: Green banner (`ALAIAMMAN CHIT FUND - YYYY`), Yellow month banner (defaults to following month, e.g., `NOVEMBER - 2026` billed under `DECEMBER - 2026`), Ice-blue headers, **Red rows (`#FF0000` bg, yellow bold text) = Chit Collected / Taken**, **White rows = Not Collected Yet**, Green total footer, legend, and `Direct/Indirect` slot names.
  - Active in `BillButton.tsx`, `CustomerMonthlyPayments.tsx`, `FixedCollections.tsx` (PNG + Web Share + `wa.me`), `MemberInstallmentManager.tsx`, and `ReceiptsPage`.
- **Verified Gaps:**
  1. `src/components/layout/AppShell.tsx:139` (`handleSearchReceiptClick`) still calls `downloadReceiptPdf` instead of `downloadBillReceiptImage`.
  2. `src/components/FixedCollections.tsx:336` still displays `"Download receipt PDF below"` in the text notice above `"Download Image"`.
  3. `src/pages/PaymentsAndReceiptsPage.tsx:708` action button text still says `"View / PDF"`.
