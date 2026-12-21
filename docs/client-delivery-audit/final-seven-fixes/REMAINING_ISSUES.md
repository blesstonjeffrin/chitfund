# Remaining Issues & Pre-Go-Live Action Items

**Project:** Alai Amman Chit Fund Management Software  
**Branch:** `release/client-deployment`

---

## 1. Deployment / Production Synchronization Items Requiring Explicit Approval

1. **Apply `006_final_seven_requirements_alignment.sql` to Live Supabase (`dxbthtswkzqzekgwyyqx`):**
   - **What remains in live DB:** `storage.buckets` (`id = 'kyc-documents'`) on live Supabase currently still has `file_size_limit = 5242880` (5 MB) and `supabase_migrations.schema_migrations` has recorded only `001` through `005`.
   - **Action on approval:** Execute [`supabase/migrations/006_final_seven_requirements_alignment.sql`](../../../supabase/migrations/006_final_seven_requirements_alignment.sql) cleanly against `dxbthtswkzqzekgwyyqx` so live Storage matches the 2 MB (`2097152`) application and database ceiling.
2. **Commit & Push Local Changes to Client GitHub (`origin`) + Redeploy Vercel:**
   - All fixes across `src/`, `server/`, `shared/`, `supabase/migrations/`, `tests/`, and `docs/` are uncommitted locally per strict safety rules.
   - Awaiting explicit user approval to commit, push to `origin/release/client-deployment`, and deploy to production/preview.

---

## 2. Recommended Security / Product Follow-Ups (Outside Final 7 Requirements Scope)

These items were noted in the prior audit and remain outside the approved scope of the Final 7 Fixes:

1. **PostgreSQL TLS Certificate Verification (`server/db/postgres.ts`):** Currently relies on `ssl: { rejectUnauthorized: false }` when TLS is enabled without an explicit custom CA bundle; hardening with the Supabase root CA certificate is recommended before production traffic.
2. **Legacy Direct-Mounted Routes / Unlinked Pages (`src/App.tsx`):** `ReportsPage`, `ReceiptsPage`, and `PaymentsPage` remain unmounted from navigation per the earlier client instruction ("Keep ReportsPage.tsx and PaymentsAndReceiptsPage.tsx unchanged in navigation for now").
3. **Express CORS Allowlist & Auth Rate Limiting (`server/index.ts`, `server/routes/authRoutes.ts`):** Tightening `cors({ origin: true })` to the production Vercel domain and adding login throttling are recommended post-UAT hardening steps.
4. **Existing Production Customers Missing Legacy Gas Bills:** Existing DB rows prior to `006` are preserved untouched; `missing_mandatory_kyc` flags any customer missing `AADHAAR_FRONT` or `GAS_CYLINDER_BILL` in the UI (`"Missing KYC"` badge) without blocking existing historical data.

---

## 3. Manual Client UAT Checklist Recommended Prior to Handover

- Upload a real smartphone photo (3–5 MB JPEG/PNG) of an Aadhaar card and an Indane/HP/Bharat Gas cylinder bill to verify in-browser canvas compression (`<= 2 MB`), OCR address pre-fill, and private Supabase Storage round-trip.
- Generate and download PNG receipt/bill images from Dashboard Global Search (`AppShell`), Fixed Collections, and Payments & Receipts to verify Red (`TAKEN`) / White (`NOT TAKEN`) rendering and pending balance display on partial payments.
- Enroll an existing customer twice directly into a Bid Chit group and verify separate slots (`Membership #1`, `Membership #2`), whole-number auction entry, and independent payment receipts.
