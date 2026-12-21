# Security Audit Report

**Scope:** Authentication, RBAC, PostgreSQL RLS & Privileges, Private KYC Storage, Credential Hygiene, Input Validation, and Concurrency Safety.

---

## 1. Security Summary Posture

| Security Domain | Status | Evidence Summary |
|---|---|---|
| **Session & Password Auth** | **PASS** | Per-user 16-byte salt `scrypt` (`64` bytes), `crypto.timingSafeEqual`, HMAC-SHA256 `httpOnly`, `sameSite: 'lax'`, `secure: isProductionRuntime()` cookies (`12h` TTL), mandatory `SESSION_SECRET` in production (`auth.ts:103-178`). |
| **Role-Based Access Control (RBAC)** | **PASS** | `developer_admin` vs `client_admin` permission boundaries enforced server-side (`requirePermission`); `demo.reset` restricted exclusively to `developer_admin` (`akshayahemraj28@gmail.com`) and refused in production/Supabase (`demoResetService.ts`). |
| **Supabase Database Privileges & RLS** | **PASS** | `anon` and `authenticated` have `schema_usage = false`, `schema_create = false`, `0` table privileges; all 24 public tables have `rls_enabled = true` with zero permissive policies; all queries execute server-side. |
| **Private KYC Storage (`kyc-documents`)** | **PASS** | Bucket `public = false`; magic-byte inspection (`detectVerifiedMimeType` checks JPEG/PNG/PDF signatures); path-traversal regex (`validateSafeStoragePath`); 120s user-bound signed token verification (`userId === req.user.id`); `Cache-Control: private, no-store`, `X-Content-Type-Options: nosniff`. |
| **Aadhaar / PAN / Secret Exposure** | **PASS** | Masking via `XXXX-XXXX-1234` and `ABXXX1234F`; raw numbers not stored or logged in audit/export payloads; zero `SUPABASE_SERVICE_ROLE_KEY`, `DATABASE_URL`, or `VITE_SUPABASE_` secrets in `src/`; `.env*` gitignored. |
| **SQL Injection Resistance** | **PASS** | Parameterized `$1..$n` `pg` queries used across all route handlers and services (`customerRoutes`, `fixedChitRoutes`, `bidChitRoutes`, `paymentRoutes`, `reportRoutes`, `kycRoutes`, `adminRoutes`). |
| **Duplicate Payment & Financial Locking** | **PASS** | Transaction `FOR UPDATE` row locks on dues/groups/memberships, unique `payments.idempotency_key`, unique active `transaction_ref` partial index (`ux_payments_active_transaction_ref`), `enrollment_idempotency_keys` cache. |
| **PostgreSQL TLS Certificate Validation** | **WARNING (VERIFIED RISK)** | `server/db/postgres.ts:170` sets `ssl: isLocal ? false : { rejectUnauthorized: false }` for Supabase pooler connections. |
| **Express CORS Configuration** | **WARNING (POTENTIAL RISK)** | `server/index.ts:32` configures `cors({ origin: true, credentials: true })` (echoes any `Origin` header rather than restricting to deployed domain(s)). |
| **Rate Limiting & Brute-Force Protection** | **WARNING (POTENTIAL RISK)** | No IP/account rate limiting or lockout on `POST /api/auth/login` or `POST /api/kyc/customers/:id/file` beyond signed token expiry (`120s`) and cookie auth. |

---

## 2. Verified Findings & Risk Classification

### Verified Weaknesses / Configuration Risks
1. **Unverified PostgreSQL TLS Certificate Chain (`MEDIUM`):**
   - **Location:** `server/db/postgres.ts:170` (`ssl: isLocal ? false : { rejectUnauthorized: false }`).
   - **Impact:** Permits encrypted PostgreSQL traffic without verifying the Supabase certificate authority chain. Should be replaced with explicit Supabase CA verification / `NODE_EXTRA_CA_CERTS` support prior to long-term live financial operation.
2. **Permissive Credentialed CORS Origin Reflection (`LOW–MEDIUM`):**
   - **Location:** `server/index.ts:32` (`cors({ origin: true, credentials: true })`).
   - **Impact:** Combined with `sameSite: 'lax'` cookies, cross-site `GET` fetches or permissive CORS preflights from arbitrary origins could expose read responses if an admin visits a hostile origin while logged in (mitigated partially by `SameSite=Lax` for POSTs, but an explicit origin allowlist is cleaner).
3. **No Login Brute-Force Rate Limiting (`LOW–MEDIUM`):**
   - **Location:** `server/routes/authRoutes.ts` (`POST /api/auth/login`).
   - **Impact:** Unlimited login attempts are permitted without exponential backoff or request throttling.

### Confirmed Clean Controls (No Vulnerabilities Found)
- **No XSS via Raw HTML Injection:** Scan across `src/` found zero `dangerouslySetInnerHTML` usages; `AppShell.tsx` / React auto-escape renders text safely.
- **No Client-Side Bypass of Developer Reset or Production Wipe:** Even with `developer_admin` credentials, `assertSafeDemoResetContext` fails closed in production (`isProductionRuntime()`, non-local host, or `dxbthtswkzqzekgwyyqx` ref) with HTTP 403.
- **No Cross-Project Leakage:** `server/db/supabaseClient.ts` and `server/db/postgres.ts` hardcode project reference `dxbthtswkzqzekgwyyqx` and refuse mismatched Supabase refs or unrelated projects (`vilvah`).
