import { randomUUID } from 'crypto';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import {
  nextPgSequenceId,
  parseJsonValue,
  pgExecute,
  pgQuery,
  pgQueryOne,
} from '../db/postgres';
import {
  formatDirectIndirectName,
  parseIndirectCustomers,
  type IndirectCustomerEntry,
} from '../../shared/indirectCustomers';
import { recordAuditLog } from '../security/auth';
import type { AuthUser } from '../../shared/types';

export const inlineCustomerSchema = z.object({
  fullName: z.string().trim().min(2, "Please enter the customer's name (minimum 2 characters).").max(160),
  fatherHusbandName: z.string().trim().max(160).optional().or(z.literal('')).nullable(),
  gender: z.string().trim().max(30).optional().or(z.literal('')).nullable(),
  mobile: z
    .string()
    .trim()
    .regex(/^[0-9+\-\s]{10,15}$/, 'Please enter a valid mobile number (10-15 digits).'),
  alternateMobile: z
    .string()
    .trim()
    .regex(/^[0-9+\-\s]{10,15}$/, 'Please enter a valid alternate mobile number (10-15 digits).')
    .optional()
    .or(z.literal(''))
    .nullable(),
  email: z
    .string()
    .trim()
    .email('Please enter a valid email address.')
    .optional()
    .or(z.literal(''))
    .nullable(),
  address: z.string().trim().min(3, 'Please enter the residential address.').max(400),
  city: z.string().trim().max(100).optional().or(z.literal('')).nullable(),
  district: z.string().trim().max(100).optional().or(z.literal('')).nullable(),
  state: z.string().trim().max(100).optional().or(z.literal('')).nullable(),
  pinCode: z
    .string()
    .trim()
    .regex(/^\d{6}$/, 'PIN code must be exactly 6 digits.')
    .optional()
    .or(z.literal(''))
    .nullable(),
  dateOfBirth: z.string().optional().or(z.literal('')).nullable(),
  useExistingCustomerId: z.number().int().positive().optional().nullable(),
});

export type InlineCustomerInput = z.infer<typeof inlineCustomerSchema>;

export interface CustomerMatchSummary {
  id: number;
  customer_code: string;
  full_name: string;
  mobile: string;
  alternate_mobile: string | null;
  email: string | null;
  address: string;
  city: string | null;
  district: string | null;
  state: string | null;
  pin_code: string | null;
  father_husband_name: string | null;
  date_of_birth: string | null;
  gender: string | null;
  status: string;
  kyc_status: string;
  registration_date: string;
  matchType: 'PRIMARY_MOBILE' | 'ALTERNATE_MOBILE';
}

export function normalizeEnrollmentMobile(mobile: string): string {
  return mobile.replace(/[\s-]/g, '');
}

function lastTenDigits(normalized: string): string {
  const digits = normalized.replace(/\D/g, '');
  return digits.length >= 10 ? digits.slice(-10) : digits;
}

function cleanOpt(v: string | null | undefined): string | null {
  if (!v) return null;
  const trimmed = v.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export async function findCustomersByMobile(
  rawMobile: string,
  client?: PoolClient,
): Promise<CustomerMatchSummary[]> {
  const normalized = normalizeEnrollmentMobile(rawMobile);
  const digits10 = lastTenDigits(normalized);
  if (!digits10 || digits10.length < 10) return [];

  const rows = await pgQuery<Omit<CustomerMatchSummary, 'matchType'>>(
    `SELECT id, customer_code, full_name, mobile, alternate_mobile, email, address,
            city, district, state, pin_code, father_husband_name, date_of_birth, gender,
            status, kyc_status, registration_date
     FROM customers
     WHERE REPLACE(REPLACE(mobile, ' ', ''), '-', '') = $1
        OR RIGHT(REGEXP_REPLACE(mobile, '[^0-9]', '', 'g'), 10) = $2
        OR (alternate_mobile IS NOT NULL AND (
              REPLACE(REPLACE(alternate_mobile, ' ', ''), '-', '') = $1
              OR RIGHT(REGEXP_REPLACE(alternate_mobile, '[^0-9]', '', 'g'), 10) = $2
           ))
     ORDER BY id ASC`,
    [normalized, digits10],
    client,
  );

  return rows.map((r) => {
    const primaryDigits = lastTenDigits(normalizeEnrollmentMobile(r.mobile));
    return {
      ...r,
      matchType: primaryDigits === digits10 ? 'PRIMARY_MOBILE' : 'ALTERNATE_MOBILE',
    };
  });
}

export class EnrollmentValidationError extends Error {
  statusCode: number;
  existingCustomers?: CustomerMatchSummary[];

  constructor(message: string, statusCode = 400, existingCustomers?: CustomerMatchSummary[]) {
    super(message);
    this.statusCode = statusCode;
    this.existingCustomers = existingCustomers;
  }
}

export interface ResolvedCustomer {
  id: number;
  customer_code: string;
  full_name: string;
  mobile: string;
  status: string;
  kyc_status: string;
  wasCreated: boolean;
}

/**
 * Resolves an existing customer OR creates a new customer inside an active PostgreSQL transaction.
 * Never creates duplicate customer records for the same mobile number.
 */
export async function resolveOrCreateCustomerInTx(params: {
  client: PoolClient;
  customerId?: number | null;
  customerDetails?: InlineCustomerInput | null;
  registrationDate: string;
  user?: AuthUser | null;
  ipAddress?: string | null;
}): Promise<ResolvedCustomer> {
  const { client } = params;
  const targetCustomerId =
    params.customerId || params.customerDetails?.useExistingCustomerId || null;

  let resolved: {
    id: number;
    customer_code: string;
    full_name: string;
    mobile: string;
    status: string;
    kyc_status: string;
  };
  let wasCreated = false;

  if (targetCustomerId) {
    const existing = await pgQueryOne<typeof resolved>(
      `SELECT id, customer_code, full_name, mobile, status, kyc_status
       FROM customers WHERE id = $1 FOR SHARE`,
      [targetCustomerId],
      client,
    );
    if (!existing) {
      throw new EnrollmentValidationError('Customer not found', 404);
    }
    resolved = existing;
  } else if (params.customerDetails) {
    const d = params.customerDetails;
    const mobile = normalizeEnrollmentMobile(d.mobile);
    const alternateMobile = d.alternateMobile ? normalizeEnrollmentMobile(d.alternateMobile) : null;

    if (alternateMobile && alternateMobile === mobile) {
      throw new EnrollmentValidationError(
        'Alternate mobile number must be different from primary mobile number.',
        400,
      );
    }

    const matches = await findCustomersByMobile(mobile, client);
    if (matches.length > 0) {
      throw new EnrollmentValidationError(
        'This mobile number is already registered. Please confirm using the existing customer profile.',
        409,
        matches,
      );
    }

    const newId = await nextPgSequenceId('customers', 'id', client);
    const customerCode = `CUS-${String(newId).padStart(4, '0')}`;

    await pgExecute(
      `INSERT INTO customers (
        id, customer_code, full_name, father_husband_name, gender, mobile, alternate_mobile,
        email, address, city, district, state, pin_code, date_of_birth,
        registration_date, status, kyc_status, kyc_identity_mode, kyc_consent_given
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, 'ACTIVE', 'NOT_SUBMITTED', 'AADHAAR_AND_PAN', FALSE)`,
      [
        newId,
        customerCode,
        d.fullName.trim(),
        cleanOpt(d.fatherHusbandName),
        cleanOpt(d.gender),
        mobile,
        alternateMobile,
        d.email ? d.email.trim().toLowerCase() : null,
        d.address.trim(),
        cleanOpt(d.city),
        cleanOpt(d.district),
        cleanOpt(d.state),
        cleanOpt(d.pinCode),
        cleanOpt(d.dateOfBirth),
        params.registrationDate,
      ],
      client,
    );

    resolved = {
      id: newId,
      customer_code: customerCode,
      full_name: d.fullName.trim(),
      mobile,
      status: 'ACTIVE',
      kyc_status: 'NOT_SUBMITTED',
    };
    wasCreated = true;

    await recordAuditLog(
      {
        user: params.user,
        action: 'CUSTOMER_CREATED',
        entityType: 'customers',
        entityId: newId,
        details: {
          customerId: newId,
          customerCode,
          fullName: d.fullName.trim(),
          mobile,
          source: 'CHIT_ENROLLMENT',
        },
        ipAddress: params.ipAddress,
      },
      client,
    );
  } else {
    throw new EnrollmentValidationError(
      'Customer selection or customer details are required for enrollment.',
      400,
    );
  }

  if (resolved.status === 'BLACKLISTED' || resolved.status === 'CLOSED') {
    throw new EnrollmentValidationError(
      `Cannot enroll customer with status ${resolved.status}.`,
      400,
    );
  }

  const kycPolicy = await pgQueryOne<{ kyc_require_before_chit_enrollment?: boolean | number }>(
    'SELECT kyc_require_before_chit_enrollment FROM company_settings LIMIT 1',
    [],
    client,
  );
  if (kycPolicy?.kyc_require_before_chit_enrollment && resolved.kyc_status !== 'VERIFIED') {
    throw new EnrollmentValidationError(
      `KYC verification is required before chit enrollment (current KYC status: ${resolved.kyc_status}).`,
      403,
    );
  }

  return { ...resolved, wasCreated };
}

/**
 * Resolves an optional indirect customer slot holder under a direct customer inside an active transaction.
 * If a new indirectName is supplied inline, appends it to customers.indirect_customers_json under Direct/Indirect format.
 */
export async function resolveIndirectSlotHolderInTx(params: {
  client: PoolClient;
  customerId: number;
  directCustomerName: string;
  indirectCustomerId?: string | null;
  indirectName?: string | null;
}): Promise<{ slotHolderName: string | null; indirectEntry: IndirectCustomerEntry | null }> {
  const cleanId = params.indirectCustomerId?.trim() || '';
  const cleanIndirect = params.indirectName?.trim() || '';

  if (!cleanId && !cleanIndirect) {
    return { slotHolderName: null, indirectEntry: null };
  }

  const row = await pgQueryOne<{
    id: number;
    full_name: string;
    indirect_customers_json: unknown;
  }>(
    `SELECT id, full_name, indirect_customers_json
     FROM customers WHERE id = $1 FOR UPDATE`,
    [params.customerId],
    params.client,
  );
  if (!row) {
    throw new EnrollmentValidationError('Direct customer not found.', 404);
  }

  const directName = row.full_name || params.directCustomerName;
  const entries = parseIndirectCustomers(row.indirect_customers_json);

  if (cleanId) {
    const found = entries.find((e) => e.id === cleanId);
    if (!found) {
      throw new EnrollmentValidationError(
        'Selected indirect customer was not found under this direct customer.',
        404,
      );
    }
    const slotHolderName = formatDirectIndirectName(directName, found.indirectName);
    return {
      slotHolderName,
      indirectEntry: { ...found, fullName: slotHolderName },
    };
  }

  if (cleanIndirect.length < 2) {
    throw new EnrollmentValidationError(
      'Indirect customer name must be at least 2 characters.',
      400,
    );
  }

  const existing = entries.find(
    (e) => e.indirectName.toLowerCase() === cleanIndirect.toLowerCase(),
  );
  if (existing) {
    const slotHolderName = formatDirectIndirectName(directName, existing.indirectName);
    return {
      slotHolderName,
      indirectEntry: { ...existing, fullName: slotHolderName },
    };
  }

  const newEntry: IndirectCustomerEntry = {
    id: randomUUID(),
    indirectName: cleanIndirect,
    fullName: formatDirectIndirectName(directName, cleanIndirect),
    createdAt: new Date().toISOString(),
  };

  await pgExecute(
    `UPDATE customers SET indirect_customers_json = $1::jsonb, updated_at = NOW() WHERE id = $2`,
    [JSON.stringify([...entries, newEntry]), row.id],
    params.client,
  );

  return {
    slotHolderName: newEntry.fullName,
    indirectEntry: newEntry,
  };
}

/**
 * Durable PostgreSQL-backed idempotency cache (survives serverless cold starts and concurrent retries).
 */
export async function getCachedIdempotentResponse(
  key: string | null | undefined,
  scope?: 'FIXED' | 'BID',
  client?: PoolClient,
): Promise<{ status: number; body: unknown } | null> {
  if (!key || !key.trim()) return null;
  const trimmedKey = key.trim().slice(0, 160);

  await pgExecute(`DELETE FROM enrollment_idempotency_keys WHERE expires_at < NOW()`, [], client);

  const row = await pgQueryOne<{
    response_status: number;
    response_body: unknown;
    scope: string;
  }>(
    scope
      ? `SELECT response_status, response_body, scope
         FROM enrollment_idempotency_keys
         WHERE idempotency_key = $1 AND scope = $2 AND expires_at >= NOW()`
      : `SELECT response_status, response_body, scope
         FROM enrollment_idempotency_keys
         WHERE idempotency_key = $1 AND expires_at >= NOW()`,
    scope ? [trimmedKey, scope] : [trimmedKey],
    client,
  );

  if (!row) return null;
  return {
    status: Number(row.response_status),
    body: parseJsonValue(row.response_body, row.response_body),
  };
}

export async function storeIdempotentResponse(
  key: string | null | undefined,
  scope: 'FIXED' | 'BID',
  status: number,
  body: unknown,
  client?: PoolClient,
): Promise<void> {
  if (!key || !key.trim()) return;
  const trimmedKey = key.trim().slice(0, 160);

  await pgExecute(
    `INSERT INTO enrollment_idempotency_keys (idempotency_key, scope, response_status, response_body, expires_at)
     VALUES ($1, $2, $3, $4::jsonb, NOW() + INTERVAL '60 seconds')
     ON CONFLICT (idempotency_key) DO UPDATE
       SET scope = EXCLUDED.scope,
           response_status = EXCLUDED.response_status,
           response_body = EXCLUDED.response_body,
           expires_at = EXCLUDED.expires_at`,
    [trimmedKey, scope, status, JSON.stringify(body)],
    client,
  );
}
