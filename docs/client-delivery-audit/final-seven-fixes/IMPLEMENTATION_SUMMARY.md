# Implementation Summary — Final Seven Audit Requirements

**Project:** Alai Amman Chit Fund Management Software  
**Branch:** `release/client-deployment`  
**Baseline Commit:** `c1f05c4` (local uncommitted working changes pending explicit commit/push/production-migration approval)  
**Target Supabase Project Ref:** `dxbthtswkzqzekgwyyqx` (untouched; tested locally against isolated PostgreSQL 18 `alaiammanchitfund_test`)

---

## Executive Overview

All seven audit issues identified in the prior audit have been implemented across frontend, shared domain engines, backend routes/services, PostgreSQL initialization/migration SQL, and automated Vitest tests without altering the application architecture, framework, chit fund financial formulas (Fixed Series A–D 20 months, 96% payout / 4% company commission; Bid Chit schemes and reserved Months 2 & Final), or client data.

---

## Requirement-by-Requirement Implementation

### 1. Requirement 1 — Universal `DD-MM-YYYY` Date Formatting
- **`src/pages/DashboardPage.tsx`**: Updated KYC `submitted_date` cell formatting to `formatDateDDMMYYYY(row.submitted_date, '—')`.
- **`src/pages/BidChitPage.tsx`**: Updated `saveSchedule` toast/state date formatting and `exportAuctionReport` schedule/due date columns to use `formatDateDDMMYYYY(...)`.
- **`shared/businessDate.ts`**: Preserved IST-safe (`UTC+05:30`) `formatDateDDMMYYYY` and `formatDateTimeDDMMYYYY` while keeping all PostgreSQL `DATE` columns stored canonically (`YYYY-MM-DD`).
- **`supabase/migrations/006_final_seven_requirements_alignment.sql`**: Updated `company_settings.date_format = 'DD-MM-YYYY'`.

### 2. Requirement 3 — Mandatory Aadhaar + House Gas Cylinder Bill, Optional PAN, Zero-Bypass Enforcement
- **`shared/kycEngine.ts`**: Required both `AADHAAR_FRONT` and `GAS_CYLINDER_BILL` across both identity modes (`AADHAAR_AND_PAN` and `ALTERNATIVE_ID_AND_PAN`) while keeping `PAN_CARD` optional.
- **`server/services/kycService.ts`**: Exported `saveUploadedCustomerDocumentInTx` and `getMissingMandatoryKycDocs` to verify actual persisted documents in `customer_documents`.
- **`server/services/customerEnrollmentService.ts`**: Updated `resolveOrCreateCustomerInTx` to block enrolling `INACTIVE` draft customers and reject inline unverified `customerDetails` creation with HTTP 400 (`New customers must complete mandatory KYC registration (Aadhaar Card and House Gas Cylinder Bill) before chit enrollment.`).
- **`server/routes/customerRoutes.ts`**:
  - Added multipart `POST /api/customers/register` requiring `aadhaarFile` and `gasCylinderBillFile` (with `panFile` optional), validating MIME magic bytes and 2 MB limit, performing PDF ID/address extraction fallbacks, storing documents privately via `savePrivateKycFile`, and rolling back uploaded storage keys on DB failure.
  - Restricted JSON `POST /api/customers` strictly to `registrationMode === 'DRAFT'` (`status = 'INACTIVE'`, `kyc_status = 'INCOMPLETE'`).
  - Added `POST /api/customers/:id/complete-registration` verifying persisted mandatory documents before activating a customer.
  - Exposed `missing_mandatory_kyc` on customer list and profile responses and `direct_slot_count` on `GET /api/customers/available-members/bid/:groupId`.
- **`src/lib/api.ts` & `src/pages/CustomersPage.tsx`**: Added `api.postForm`, mandatory Aadhaar Card and House Gas Cylinder Bill upload controls in Enroll Customer modal (with optional PAN Card), and `"Missing KYC"` warnings for legacy customers without resetting or deleting existing data.

### 3. Requirement 4 — Gas Cylinder Bill OCR Address Auto-Fill & Atomic Upload Flow
- **`src/pages/CustomersPage.tsx`**: Implemented unified select -> compress (`<= 2 MB`) -> OCR/PDF text extraction (`extractAddressFromGasBillFile`) -> populate editable `address` and `pinCode` -> single atomic storage upload on submission (no duplicate storage uploads during OCR preview/retry), displaying a clear low-confidence manual edit warning when OCR confidence is low or unavailable.
- **`server/routes/customerRoutes.ts`**: Added server-side PDF gas bill text extraction fallback (`extractAddressFromGasBillPdfBuffer`) when `address` or `pinCode` is omitted with a readable PDF gas bill.

### 4. Requirement 5 — Universal 2 MB Compressed Upload Ceiling
- **`src/lib/documentCompressor.ts`**: Added WebP normalization/support alongside JPEG/PNG/PDF, `%PDF-`/`%%EOF` validation, deterministic target compression (`<= 2 MB`), and standardized error message `FILE_TOO_LARGE_ERROR = 'File exceeds the maximum 2 MB limit. Please upload a smaller document.'`.
- **`server/services/documentCompressionService.ts` & `server/routes/kycRoutes.ts`**: Enforced the exact 2,097,152-byte (`2 MB`) ceiling server-side and validated `%PDF-`/`%%EOF` markers on PDFs while returning HTTP 400 with `File exceeds the maximum 2 MB limit. Please upload a smaller document.` for uncompressible or oversized uploads.
- **`src/components/kyc/CustomerKycSection.tsx`**: Updated upload UI copy and validation to align with the 2 MB limit.
- **`supabase/migrations/006_final_seven_requirements_alignment.sql`**: Set `company_settings.kyc_max_file_size_bytes = 2097152` and aligned `storage.buckets` (`id = 'kyc-documents'`) `file_size_limit = 2097152`.

### 5. Requirement 10 — Multiple Direct Slots for Same Customer in Same Bid Chit Group
- **`supabase/migrations/006_final_seven_requirements_alignment.sql` & `server/db/postgres.ts`**: Dropped unique active-customer partial indexes (`ux_bid_members_active_customer`, `ux_bid_members_active_customer_slot`) while keeping `bid_members_membership_code_key` and `bid_members_bid_group_id_slot_number_key`.
- **`server/routes/bidChitRoutes.ts`**: Removed the HTTP 409 block preventing a direct customer (`slot_holder_name IS NULL`) from holding multiple active seats in the same Bid Chit group while preserving `idempotencyKey` replay protection.
- **`src/components/IndirectSlotSelector.tsx`, `src/components/MemberPicker.tsx`, & `src/pages/BidChitPage.tsx`**: Enabled direct seat addition even when the customer already holds direct slot(s) in the group, displaying `direct_slot_count` (`Creates Membership #2`, etc.) cleanly while preserving indirect slot creation (`Direct / Indirect`).

### 6. Requirement 11 — Strict Whole-Number Bid Values
- **`src/lib/bidCalculator.ts`**: Replaced decimal-permitting regex with strict integer regex `/^\d+$/` and explicit whole-number error feedback.
- **`src/pages/BidChitPage.tsx`**: Set `#highest-bid` input `inputMode="numeric"` and integer placeholder.
- **`shared/bidChitEngine.ts`**: Added whole-rupee guard `if (applicableBidPaise % 100 !== 0) throw new Error('Decimal bid values are not allowed. Enter a whole-number rupee amount.')`.
- **`server/routes/bidChitRoutes.ts`**: Enforced `(v) => v % 100 === 0` in Zod schemas for `POST /api/bid-chit/auctions/preview` and `POST /api/bid-chit/auctions/finalize` (`POST /api/bid-chit/months/process`), surfacing `parsed.error.issues[0]?.message` directly in HTTP 400 JSON responses.
- **`supabase/migrations/006_final_seven_requirements_alignment.sql` & `server/db/postgres.ts`**: Added `bid_month_whole_rupee_amounts_check` and `member_dues_whole_rupee_installment_check`.

### 7. Requirement 12 — PNG Receipt / Reference Bill Images Instead of PDF
- **`src/components/layout/AppShell.tsx`**: Replaced global search receipt action `downloadReceiptPdf` with `await downloadBillReceiptImage(...)`.
- **`src/components/FixedCollections.tsx` & `src/pages/PaymentsAndReceiptsPage.tsx`**: Updated stale PDF copy (`"Download the receipt image below."`, `"View Image"`) so all receipt/bill triggers and labels reflect PNG image downloads.
- **`src/lib/pdfGenerator.ts` & `src/lib/installmentReceipt.ts` & `src/lib/billImageGenerator.ts`**: Added `remainingOutstandingPaise` propagation into `buildReferenceBillFromReceiptPayload` so partial payments render RED/WHITE collected status accurately alongside remaining pending balance.
