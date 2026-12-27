import 'dotenv/config';
import { pgExecute, getPgTargetInfo, closePgPool, ensurePgInitialized } from '../../server/db/postgres';
import { ADMIN_DEFAULT_PERMISSIONS, SUPER_ADMIN_PERMISSIONS } from '../../server/db/constants';

export function assertIsolatedTestDatabase(): {
  mode: 'test' | 'runtime';
  host: string;
  port: number;
  database: string;
  isLocal: boolean;
} {
  const info = getPgTargetInfo();
  if (info.mode !== 'test' || !info.isLocal || !['127.0.0.1', 'localhost'].includes(info.host)) {
    throw new Error(
      `Refusing test execution: expected isolated local test PostgreSQL target, got mode=${info.mode} host=${info.host}`,
    );
  }
  return info;
}

/**
 * Clears synthetic operational records from the isolated local test database
 * while leaving seeded reference tables (005_reference_seed_data) intact.
 */
export async function resetSyntheticTestData(): Promise<void> {
  assertIsolatedTestDatabase();
  await ensurePgInitialized();
  await pgExecute(`
    TRUNCATE TABLE
      api_rate_limits,
      enrollment_idempotency_keys,
      audit_logs,
      notifications,
      shared_membership_share_history,
      shared_payout_allocations,
      payouts,
      receipts,
      payments,
      shared_due_allocations,
      member_dues,
      bid_month,
      bid_members,
      bid_group,
      fixed_dues,
      fixed_customers,
      fixed_group_extension_logs,
      fixed_group_schedule,
      fixed_groups,
      kyc_audit_logs,
      customer_documents,
      customers,
      users
    RESTART IDENTITY CASCADE
  `);

  // Restore reference defaults mutated by admin/KYC tests so every suite starts isolated.
  await pgExecute(
    `UPDATE user_roles SET permissions_json = $1::jsonb, updated_at = NOW() WHERE name = 'SUPER_ADMIN'`,
    [JSON.stringify(SUPER_ADMIN_PERMISSIONS)],
  );
  await pgExecute(
    `UPDATE user_roles SET permissions_json = $1::jsonb, updated_at = NOW() WHERE name = 'ADMIN'`,
    [JSON.stringify(ADMIN_DEFAULT_PERMISSIONS)],
  );
  await pgExecute(`
    UPDATE company_settings
    SET receipt_prefix = 'RCP',
        kyc_require_before_chit_enrollment = FALSE,
        kyc_require_before_payout = FALSE,
        kyc_max_file_size_bytes = 2097152,
        updated_at = NOW()
    WHERE id = (SELECT id FROM company_settings ORDER BY id LIMIT 1)
  `);
}

export async function shutdownTestDbPool(): Promise<void> {
  await closePgPool();
}

export const TEST_VALID_JPEG = Buffer.from([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x01, 0x00, 0x00, 0x01,
  0x00, 0x01, 0x00, 0x00, 0xff, 0xd9,
]);

export const TEST_VALID_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53,
  0xde, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae, 0x42, 0x60, 0x82,
]);

export function makeTestGasBillPdf(addressText = '14 West Street, Madurai - 625001'): Buffer {
  return Buffer.from(
    `%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\n(${addressText}) Tj\n%%EOF\n`,
    'latin1',
  );
}

export const TEST_VALID_PDF = makeTestGasBillPdf();

export interface RegisterTestCustomerInput {
  fullName: string;
  mobile: string;
  address?: string;
  alternateMobile?: string;
  email?: string;
  city?: string;
  district?: string;
  state?: string;
  pinCode?: string;
  dateOfBirth?: string;
  fatherHusbandName?: string;
  gender?: string;
  registrationDate?: string;
  notes?: string;
  aadhaarNumber?: string;
  panNumber?: string;
  aadhaarBuffer?: Buffer;
  aadhaarMime?: string;
  aadhaarName?: string;
  gasBillBuffer?: Buffer;
  gasBillMime?: string;
  gasBillName?: string;
  panBuffer?: Buffer;
  panMime?: string;
  panName?: string;
}

export async function apiFormReq(
  baseUrl: string,
  pathname: string,
  form: FormData,
  cookie?: string,
  method: 'POST' | 'PUT' = 'POST',
): Promise<{ status: number; body: Record<string, any> }> {
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: {
      ...(cookie ? { Cookie: cookie } : {}),
    },
    body: form,
  });
  const body = (await res.json().catch(() => ({}))) as Record<string, any>;
  return { status: res.status, body };
}

export async function registerTestCustomerWithKyc(
  baseUrl: string,
  cookie: string,
  input: RegisterTestCustomerInput,
): Promise<{ status: number; body: Record<string, any> }> {
  const form = new FormData();
  form.append('fullName', input.fullName);
  form.append('mobile', input.mobile);
  if (input.address !== undefined) form.append('address', input.address);
  if (input.alternateMobile !== undefined) form.append('alternateMobile', input.alternateMobile);
  if (input.email !== undefined) form.append('email', input.email);
  if (input.city !== undefined) form.append('city', input.city);
  if (input.district !== undefined) form.append('district', input.district);
  if (input.state !== undefined) form.append('state', input.state);
  if (input.pinCode !== undefined) form.append('pinCode', input.pinCode);
  if (input.dateOfBirth !== undefined) form.append('dateOfBirth', input.dateOfBirth);
  if (input.fatherHusbandName !== undefined) form.append('fatherHusbandName', input.fatherHusbandName);
  if (input.gender !== undefined) form.append('gender', input.gender);
  if (input.registrationDate !== undefined) form.append('registrationDate', input.registrationDate);
  if (input.notes !== undefined) form.append('notes', input.notes);
  if (input.aadhaarNumber !== undefined) form.append('aadhaarNumber', input.aadhaarNumber);
  if (input.panNumber !== undefined) form.append('panNumber', input.panNumber);

  const aadhaarBuf = input.aadhaarBuffer ?? TEST_VALID_JPEG;
  form.append(
    'aadhaarFile',
    new Blob([new Uint8Array(aadhaarBuf)], { type: input.aadhaarMime ?? 'image/jpeg' }),
    input.aadhaarName ?? 'aadhaar.jpg',
  );

  const gasBuf = input.gasBillBuffer ?? makeTestGasBillPdf(input.address || '14 West Street, Madurai - 625001');
  form.append(
    'gasCylinderBillFile',
    new Blob([new Uint8Array(gasBuf)], { type: input.gasBillMime ?? 'application/pdf' }),
    input.gasBillName ?? 'gas-bill.pdf',
  );

  if (input.panBuffer) {
    form.append(
      'panFile',
      new Blob([new Uint8Array(input.panBuffer)], { type: input.panMime ?? 'image/jpeg' }),
      input.panName ?? 'pan.jpg',
    );
  }

  return apiFormReq(baseUrl, '/api/customers/register', form, cookie);
}

export async function apiReq(
  baseUrl: string,
  pathname: string,
  options: RequestInit & { cookie?: string } = {},
): Promise<{ status: number; body: Record<string, any>; setCookie: string | null }> {
  const { cookie, ...init } = options;
  const res = await fetch(`${baseUrl}${pathname}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(cookie ? { Cookie: cookie } : {}),
      ...(init.headers || {}),
    },
  });
  const setCookie = res.headers.get('set-cookie');
  const body = (await res.json().catch(() => ({}))) as Record<string, any>;
  return { status: res.status, body, setCookie };
}
