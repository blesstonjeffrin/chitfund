import crypto from 'node:crypto';
import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import {
  nextPgSequenceId,
  parseJsonValue,
  pgExecute,
  pgQuery,
  pgQueryOne,
  runPgTransaction,
  toJsonString,
} from '../db/postgres';
import {
  recordAuditLog,
  requireAuth,
  requirePermission,
  type AuthenticatedRequest,
} from '../security/auth';
import {
  getCustomerKycSummary,
  getMissingMandatoryKycDocs,
  getMissingMandatoryKycDocsMap,
  saveUploadedCustomerDocumentInTx,
} from '../services/kycService';
import { findCustomersByMobile } from '../services/customerEnrollmentService';
import { businessNow } from '../../shared/businessDate';
import {
  KYC_MAX_FILE_SIZE_BYTES,
  KYC_MAX_INPUT_FILE_SIZE_BYTES,
  maskAadhaarNumber,
  maskPanNumber,
} from '../../shared/kycEngine';
import { prepareCompressedDocumentBuffer } from '../services/documentCompressionService';
import {
  deletePrivateKycFile,
  detectVerifiedMimeType,
  savePrivateKycFile,
} from '../services/kycStorageService';
import {
  extractAddressFromGasBillPdfBuffer,
  extractIdNumberFromPdfBuffer,
} from '../services/gasBillParser';
import {
  formatDirectIndirectName,
  parseIndirectCustomers,
  type IndirectCustomerEntry,
} from '../../shared/indirectCustomers';
import {
  normalizeOptionalUppercaseText,
  normalizeUppercaseText,
} from '../../shared/textNormalization';

export const customerRouter = Router();

const registrationUpload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: KYC_MAX_INPUT_FILE_SIZE_BYTES,
    files: 3,
  },
});

const customerSchema = z.object({
  fullName: z.string().trim().min(2, 'Full name is required (min 2 characters)').max(160),
  fatherHusbandName: z.string().trim().max(160).optional().or(z.literal('')).nullable(),
  gender: z.string().trim().max(30).optional().or(z.literal('')).nullable(),
  mobile: z
    .string()
    .trim()
    .regex(/^[0-9+\-\s]{10,15}$/, 'Enter a valid 10-15 digit mobile number'),
  alternateMobile: z
    .string()
    .trim()
    .regex(/^[0-9+\-\s]{10,15}$/, 'Enter a valid 10-15 digit alternate mobile number')
    .optional()
    .or(z.literal(''))
    .nullable(),
  email: z.string().trim().email('Enter a valid email address').optional().or(z.literal('')).nullable(),
  address: z.string().trim().min(3, 'Residential address is required').max(400),
  city: z.string().trim().max(100).optional().or(z.literal('')).nullable(),
  district: z.string().trim().max(100).optional().or(z.literal('')).nullable(),
  state: z.string().trim().max(100).optional().or(z.literal('')).nullable(),
  pinCode: z
    .string()
    .trim()
    .regex(/^\d{6}$/, 'PIN code must be exactly 6 digits')
    .optional()
    .or(z.literal(''))
    .nullable(),
  dateOfBirth: z.string().optional().or(z.literal('')).nullable(),
  governmentIdRef: z.string().max(120).optional().or(z.literal('')).nullable(),
  registrationDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Registration date must be YYYY-MM-DD'),
  status: z.enum(['ACTIVE', 'INACTIVE', 'CLOSED', 'BLACKLISTED']).default('ACTIVE'),
  notes: z.string().max(1000).optional().or(z.literal('')).nullable(),
  kycIdentityMode: z.enum(['AADHAAR_AND_PAN', 'ALTERNATIVE_ID_AND_PAN']).optional(),
  kycAlternativeIdType: z.string().max(40).optional().nullable(),
  kycConsentGiven: z.boolean().optional(),
});

function sanitizeGovIdRef(val: string | null | undefined): string | null {
  if (!val || !val.trim()) return null;
  const trimmed = val.trim();
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length === 12 && /^[\d\s-]+$/.test(trimmed)) {
    return maskAadhaarNumber(digits);
  }
  if (/^[A-Za-z]{5}[0-9]{4}[A-Za-z]$/.test(trimmed)) {
    return maskPanNumber(trimmed);
  }
  return trimmed;
}

function normalizeMobile(mobile: string): string {
  return mobile.replace(/[\s-]/g, '');
}

function cleanOptionalText(val: string | null | undefined): string | null {
  if (!val) return null;
  const t = val.trim();
  return t.length > 0 ? t : null;
}

function cleanOptionalUpperText(val: string | null | undefined): string | null {
  return normalizeOptionalUppercaseText(val);
}

function computeGroupPaymentStatus(
  overdueCount: number,
  outstandingPaise: number,
  totalInstallments: number,
): 'UNPAID' | 'PAID' | 'PENDING' {
  if (overdueCount > 0) return 'UNPAID';
  if (totalInstallments > 0 && outstandingPaise <= 0) return 'PAID';
  return 'PENDING';
}

export async function loadCustomerProfilePayload(id: number) {
  const customer = await pgQueryOne<Record<string, unknown>>(
    'SELECT * FROM customers WHERE id = $1',
    [id],
  );
  if (!customer) return null;

  const indirectCustomers = parseIndirectCustomers(customer.indirect_customers_json);

  const fixedRows = await pgQuery<
    Record<string, unknown> & {
      overdue_installments: number;
      outstanding_paise: number;
      total_installments: number;
    }
  >(
    `SELECT fc.*, fg.id as group_id, fg.group_name, fg.group_code, fg.status as group_status,
            fg.plan_code, COALESCE(fg.duration_months, fs.duration_months) as duration_months, fg.member_capacity,
            fg.start_date as group_start_date, fs.name as series_name, fs.chit_value_paise,
            fc.registration_date as joined_date,
            CASE WHEN fc.is_shared AND fc.secondary_customer_id = $1 THEN 2 ELSE 1 END as holder_position,
            CASE WHEN fc.is_shared AND fc.secondary_customer_id = $1 THEN fc.secondary_share_pct ELSE fc.primary_share_pct END as share_pct,
            CASE WHEN fc.is_shared AND fc.secondary_customer_id = $1 THEN c1.full_name ELSE c2.full_name END as partner_name,
            CASE WHEN fc.is_shared AND fc.secondary_customer_id = $1 THEN c1.customer_code ELSE c2.customer_code END as partner_code,
            CASE WHEN fc.is_shared AND fc.secondary_customer_id = $1
              THEN COALESCE(fc.secondary_slot_holder_name, c2.full_name, $2)
              ELSE COALESCE(fc.slot_holder_name, c1.full_name, $2)
            END as display_name,
            CASE WHEN fc.is_shared THEN
              COALESCE((SELECT SUM(sda.amount_paid_paise) FROM shared_due_allocations sda JOIN fixed_dues fd ON fd.id = sda.fixed_due_id WHERE fd.fixed_customer_id = fc.id AND sda.customer_id = $1), 0)
            ELSE
              COALESCE((SELECT SUM(fd.amount_paid_paise) FROM fixed_dues fd WHERE fd.fixed_customer_id = fc.id), 0)
            END as total_paid_paise,
            CASE WHEN fc.is_shared THEN
              COALESCE((SELECT SUM(LEAST(fd.installment_paise - fd.amount_paid_paise, GREATEST(0, sda.allocated_paise - sda.amount_paid_paise))) FROM shared_due_allocations sda JOIN fixed_dues fd ON fd.id = sda.fixed_due_id WHERE fd.fixed_customer_id = fc.id AND sda.customer_id = $1 AND fd.installment_paise > fd.amount_paid_paise), 0)
            ELSE
              COALESCE((SELECT SUM(fd.installment_paise - fd.amount_paid_paise) FROM fixed_dues fd WHERE fd.fixed_customer_id = fc.id AND fd.status IN ('PENDING','PARTIALLY_PAID','OVERDUE')), 0)
            END as outstanding_paise,
            COALESCE((SELECT MIN(fd.installment_paise) FROM fixed_dues fd WHERE fd.fixed_customer_id = fc.id), 0) as min_installment_paise,
            COALESCE((SELECT MAX(fd.installment_paise) FROM fixed_dues fd WHERE fd.fixed_customer_id = fc.id), 0) as max_installment_paise,
            COALESCE((SELECT COUNT(*) FROM fixed_dues fd WHERE fd.fixed_customer_id = fc.id), 0) as total_installments,
            CASE WHEN fc.is_shared THEN
              COALESCE((SELECT COUNT(*) FROM shared_due_allocations sda JOIN fixed_dues fd ON fd.id = sda.fixed_due_id WHERE fd.fixed_customer_id = fc.id AND sda.customer_id = $1 AND (fd.installment_paise <= fd.amount_paid_paise OR sda.allocated_paise <= sda.amount_paid_paise)), 0)
            ELSE
              COALESCE((SELECT COUNT(*) FROM fixed_dues fd WHERE fd.fixed_customer_id = fc.id AND fd.status = 'PAID'), 0)
            END as paid_installments,
            CASE WHEN fc.is_shared THEN
              COALESCE((SELECT COUNT(*) FROM shared_due_allocations sda JOIN fixed_dues fd ON fd.id = sda.fixed_due_id WHERE fd.fixed_customer_id = fc.id AND sda.customer_id = $1 AND fd.installment_paise > fd.amount_paid_paise AND sda.allocated_paise > sda.amount_paid_paise), 0)
            ELSE
              COALESCE((SELECT COUNT(*) FROM fixed_dues fd WHERE fd.fixed_customer_id = fc.id AND fd.status IN ('PENDING','PARTIALLY_PAID','OVERDUE')), 0)
            END as pending_installments,
            COALESCE((SELECT COUNT(*) FROM fixed_dues fd WHERE fd.fixed_customer_id = fc.id AND fd.status = 'OVERDUE'), 0) as overdue_installments
     FROM fixed_customers fc
     JOIN customers c1 ON c1.id = fc.customer_id
     LEFT JOIN customers c2 ON c2.id = fc.secondary_customer_id
     JOIN fixed_groups fg ON fg.id = fc.group_id
     JOIN fixed_series fs ON fs.series_code = fc.series_code
     WHERE fc.customer_id = $1 OR fc.secondary_customer_id = $1
     ORDER BY fc.id DESC`,
    [id, String(customer.full_name || '')],
  );

  const fixedMemberships = fixedRows.map((row) => ({
    ...row,
    chit_category: 'FIXED' as const,
    current_payment_status: computeGroupPaymentStatus(
      Number(row.overdue_installments || 0),
      Number(row.outstanding_paise || 0),
      Number(row.total_installments || 0),
    ),
  }));

  const bidRows = await pgQuery<
    Record<string, unknown> & {
      overdue_installments: number;
      outstanding_paise: number;
      total_installments: number;
    }
  >(
    `SELECT bm.*, bg.id as group_id, bg.group_name, bg.group_code, bg.status as group_status,
            bg.start_date as group_start_date, bg.member_count,
            CASE WHEN bm.is_shared AND bm.secondary_customer_id = $1 THEN 2 ELSE 1 END as holder_position,
            CASE WHEN bm.is_shared AND bm.secondary_customer_id = $1 THEN bm.secondary_share_pct ELSE bm.primary_share_pct END as share_pct,
            CASE WHEN bm.is_shared AND bm.secondary_customer_id = $1 THEN c1.full_name ELSE c2.full_name END as partner_name,
            CASE WHEN bm.is_shared AND bm.secondary_customer_id = $1 THEN c1.customer_code ELSE c2.customer_code END as partner_code,
            CASE WHEN bm.is_shared AND bm.secondary_customer_id = $1
              THEN COALESCE(bm.secondary_slot_holder_name, c2.full_name, $2)
              ELSE COALESCE(bm.slot_holder_name, c1.full_name, $2)
            END as display_name,
            bs.name as scheme_name, bs.scheme_code, bs.chit_value_paise, bs.duration_months,
            bs.base_installment_paise, bs.bid_method,
            CASE WHEN bm.is_shared THEN
              COALESCE((SELECT SUM(sda.amount_paid_paise) FROM shared_due_allocations sda JOIN member_dues md ON md.id = sda.member_due_id WHERE md.bid_member_id = bm.id AND sda.customer_id = $1), 0)
            ELSE
              COALESCE((SELECT SUM(md.amount_paid_paise) FROM member_dues md WHERE md.bid_member_id = bm.id), 0)
            END as total_paid_paise,
            CASE WHEN bm.is_shared THEN
              COALESCE((SELECT SUM(LEAST(md.installment_paise - md.amount_paid_paise, GREATEST(0, sda.allocated_paise - sda.amount_paid_paise))) FROM shared_due_allocations sda JOIN member_dues md ON md.id = sda.member_due_id WHERE md.bid_member_id = bm.id AND sda.customer_id = $1 AND md.installment_paise > md.amount_paid_paise), 0)
            ELSE
              COALESCE((SELECT SUM(md.installment_paise - md.amount_paid_paise) FROM member_dues md WHERE md.bid_member_id = bm.id AND md.status != 'PAID' AND md.installment_paise > md.amount_paid_paise), 0)
            END as outstanding_paise,
            COALESCE((SELECT md.installment_paise FROM member_dues md WHERE md.bid_member_id = bm.id ORDER BY md.month_number DESC LIMIT 1), bs.base_installment_paise) as latest_installment_paise,
            COALESCE((SELECT COUNT(*) FROM member_dues md WHERE md.bid_member_id = bm.id), 0) as total_installments,
            CASE WHEN bm.is_shared THEN
              COALESCE((SELECT COUNT(*) FROM shared_due_allocations sda JOIN member_dues md ON md.id = sda.member_due_id WHERE md.bid_member_id = bm.id AND sda.customer_id = $1 AND (md.installment_paise <= md.amount_paid_paise OR sda.allocated_paise <= sda.amount_paid_paise)), 0)
            ELSE
              COALESCE((SELECT COUNT(*) FROM member_dues md WHERE md.bid_member_id = bm.id AND md.status = 'PAID'), 0)
            END as paid_installments,
            CASE WHEN bm.is_shared THEN
              COALESCE((SELECT COUNT(*) FROM shared_due_allocations sda JOIN member_dues md ON md.id = sda.member_due_id WHERE md.bid_member_id = bm.id AND sda.customer_id = $1 AND md.installment_paise > md.amount_paid_paise AND sda.allocated_paise > sda.amount_paid_paise), 0)
            ELSE
              COALESCE((SELECT COUNT(*) FROM member_dues md WHERE md.bid_member_id = bm.id AND md.status != 'PAID' AND md.installment_paise > md.amount_paid_paise), 0)
            END as pending_installments,
            COALESCE((SELECT COUNT(*) FROM member_dues md WHERE md.bid_member_id = bm.id AND md.status = 'OVERDUE'), 0) as overdue_installments
     FROM bid_members bm
     JOIN customers c1 ON c1.id = bm.customer_id
     LEFT JOIN customers c2 ON c2.id = bm.secondary_customer_id
     JOIN bid_group bg ON bg.id = bm.bid_group_id
     JOIN bid_scheme bs ON bs.id = bg.scheme_id
     WHERE bm.customer_id = $1 OR bm.secondary_customer_id = $1
     ORDER BY bm.id DESC`,
    [id, String(customer.full_name || '')],
  );

  const bidMemberships = bidRows.map((row) => ({
    ...row,
    chit_category: 'BID' as const,
    current_payment_status: computeGroupPaymentStatus(
      Number(row.overdue_installments || 0),
      Number(row.outstanding_paise || 0),
      Number(row.total_installments || 0),
    ),
  }));

  const payments = await pgQuery<{
    id: number;
    amount_paise: number;
    payment_status: string;
  } & Record<string, unknown>>(
    `SELECT p.*, u.full_name as recorded_by_name,
            r.id as receipt_id, r.receipt_number,
            COALESCE(fg.id, bg.id) as group_id,
            COALESCE(fg.group_name, bg.group_name) as group_name,
            COALESCE(fg.group_code, bg.group_code) as group_code,
            COALESCE(fc.is_shared, bm.is_shared, FALSE) as is_shared,
            sda.share_pct,
            COALESCE(sda.allocated_paise, fd.installment_paise, md.installment_paise, p.amount_paise) as amount_due_paise,
            COALESCE(fd.due_date, md.due_date) as due_date
     FROM payments p
     LEFT JOIN users u ON u.id = p.recorded_by
     LEFT JOIN receipts r ON r.payment_id = p.id
     LEFT JOIN shared_due_allocations sda ON sda.id = p.shared_due_allocation_id
     LEFT JOIN fixed_customers fc ON fc.id = p.fixed_customer_id
     LEFT JOIN fixed_groups fg ON fg.id = fc.group_id
     LEFT JOIN bid_members bm ON bm.id = p.bid_member_id
     LEFT JOIN bid_group bg ON bg.id = bm.bid_group_id
     LEFT JOIN fixed_dues fd ON fd.id = p.fixed_due_id
     LEFT JOIN member_dues md ON md.id = p.member_due_id
     WHERE p.customer_id = $1
     ORDER BY p.payment_date DESC, p.id DESC`,
    [id],
  );

  const outstandingDues = await pgQuery<{
    balance_paise: number;
    status: string;
  } & Record<string, unknown>>(
    `SELECT 'FIXED' as chit_category, fd.id as due_id, fd.fixed_customer_id as membership_id,
            fg.id as group_id, fg.group_name, fg.group_code, fd.month_number, fd.due_date,
            fc.slot_holder_name,
            fd.installment_paise, fd.amount_paid_paise,
            (fd.installment_paise - fd.amount_paid_paise) as balance_paise, fd.status
     FROM fixed_dues fd
     JOIN fixed_customers fc ON fc.id = fd.fixed_customer_id
     JOIN fixed_groups fg ON fg.id = fc.group_id
     WHERE fd.customer_id = $1 AND fd.status IN ('PENDING', 'PARTIALLY_PAID', 'OVERDUE')
     UNION ALL
     SELECT 'BID' as chit_category, md.id as due_id, md.bid_member_id as membership_id,
            bg.id as group_id, bg.group_name, bg.group_code, md.month_number, md.due_date,
            bm.slot_holder_name,
            md.installment_paise, md.amount_paid_paise,
            (md.installment_paise - md.amount_paid_paise) as balance_paise, md.status
     FROM member_dues md
     JOIN bid_members bm ON bm.id = md.bid_member_id
     JOIN bid_group bg ON bg.id = md.bid_group_id
     WHERE md.customer_id = $1 AND md.status != 'PAID' AND md.installment_paise > md.amount_paid_paise
     ORDER BY due_date ASC`,
    [id],
  );

  const installmentSchedule = await pgQuery<{ status: string } & Record<string, unknown>>(
    `SELECT 'FIXED' as chit_category, fd.id as due_id, fd.fixed_customer_id as membership_id,
            fg.id as group_id, fg.group_name, fg.group_code, fd.month_number, fd.due_date,
            fc.slot_holder_name,
            fd.installment_paise, fd.amount_paid_paise,
            (fd.installment_paise - fd.amount_paid_paise) as balance_paise, fd.status,
            (SELECT p.id FROM payments p WHERE p.fixed_due_id = fd.id AND p.payment_status = 'COMPLETED' ORDER BY p.id DESC LIMIT 1) as latest_payment_id,
            (SELECT p.payment_date FROM payments p WHERE p.fixed_due_id = fd.id AND p.payment_status = 'COMPLETED' ORDER BY p.id DESC LIMIT 1) as paid_date,
            (SELECT p.transaction_ref FROM payments p WHERE p.fixed_due_id = fd.id AND p.payment_status = 'COMPLETED' ORDER BY p.id DESC LIMIT 1) as transaction_ref,
            (SELECT r.id FROM payments p JOIN receipts r ON r.payment_id = p.id WHERE p.fixed_due_id = fd.id AND p.payment_status = 'COMPLETED' ORDER BY p.id DESC LIMIT 1) as receipt_id,
            (SELECT r.receipt_number FROM payments p JOIN receipts r ON r.payment_id = p.id WHERE p.fixed_due_id = fd.id AND p.payment_status = 'COMPLETED' ORDER BY p.id DESC LIMIT 1) as receipt_number
     FROM fixed_dues fd
     JOIN fixed_customers fc ON fc.id = fd.fixed_customer_id
     JOIN fixed_groups fg ON fg.id = fc.group_id
     WHERE fd.customer_id = $1
     UNION ALL
     SELECT 'BID' as chit_category, md.id as due_id, md.bid_member_id as membership_id,
            bg.id as group_id, bg.group_name, bg.group_code, md.month_number, md.due_date,
            bm.slot_holder_name,
            md.installment_paise, md.amount_paid_paise,
            (md.installment_paise - md.amount_paid_paise) as balance_paise, md.status,
            (SELECT p.id FROM payments p WHERE p.member_due_id = md.id AND p.payment_status = 'COMPLETED' ORDER BY p.id DESC LIMIT 1) as latest_payment_id,
            (SELECT p.payment_date FROM payments p WHERE p.member_due_id = md.id AND p.payment_status = 'COMPLETED' ORDER BY p.id DESC LIMIT 1) as paid_date,
            (SELECT p.transaction_ref FROM payments p WHERE p.member_due_id = md.id AND p.payment_status = 'COMPLETED' ORDER BY p.id DESC LIMIT 1) as transaction_ref,
            (SELECT r.id FROM payments p JOIN receipts r ON r.payment_id = p.id WHERE p.member_due_id = md.id AND p.payment_status = 'COMPLETED' ORDER BY p.id DESC LIMIT 1) as receipt_id,
            (SELECT r.receipt_number FROM payments p JOIN receipts r ON r.payment_id = p.id WHERE p.member_due_id = md.id AND p.payment_status = 'COMPLETED' ORDER BY p.id DESC LIMIT 1) as receipt_number
     FROM member_dues md
     JOIN bid_members bm ON bm.id = md.bid_member_id
     JOIN bid_group bg ON bg.id = md.bid_group_id
     WHERE md.customer_id = $1
     ORDER BY due_date DESC, month_number DESC`,
    [id],
  );

  const receipts = (
    await pgQuery<Record<string, unknown>>(
      `SELECT r.*, p.payment_code, p.payment_status
       FROM receipts r
       JOIN payments p ON p.id = r.payment_id
       WHERE r.customer_id = $1
       ORDER BY r.id DESC`,
      [id],
    )
  ).map((row) => ({
    ...row,
    snapshot_json: toJsonString(row.snapshot_json, '{}'),
  }));

  const payouts = await pgQuery(
    `SELECT po.*, FALSE as is_shared, 100::smallint as share_pct, po.payout_amount_paise as shared_total_payout_paise
     FROM payouts po
     WHERE po.customer_id = $1
       AND NOT EXISTS (SELECT 1 FROM shared_payout_allocations spa WHERE spa.payout_id = po.id)
     UNION ALL
     SELECT po.id, po.payout_code, po.chit_category, spa.customer_id, po.fixed_customer_id, po.bid_month_id,
            po.month_number, spa.entitlement_paise as payout_amount_paise, po.payout_date, po.payment_method,
            po.transaction_ref, po.status, po.notes, po.recorded_by, po.is_demo, po.created_at, po.updated_at,
            po.bid_member_id,
            TRUE as is_shared, spa.share_pct, po.payout_amount_paise as shared_total_payout_paise
     FROM payouts po
     JOIN shared_payout_allocations spa ON spa.payout_id = po.id
     WHERE spa.customer_id = $1
     ORDER BY payout_date DESC, id DESC`,
    [id],
  );

  const activityLogs = (
    await pgQuery<Record<string, unknown>>(
      `SELECT * FROM audit_logs
       WHERE (entity_type = 'customers' AND entity_id = $1)
          OR (details_json->>'customerId') = $1
       ORDER BY id DESC
       LIMIT 50`,
      [String(id)],
    )
  ).map((row) => ({
    ...row,
    details_json: toJsonString(row.details_json, '{}'),
  }));

  const kycSummary = await Promise.resolve(getCustomerKycSummary(id));
  const missingMandatoryKyc = await getMissingMandatoryKycDocs(id);
  const billing = await pgQueryOne<{ address: string; phone: string }>(
    'SELECT address, phone FROM company_settings LIMIT 1',
  );

  const totalPaidPaise = payments
    .filter((p) => p.payment_status === 'COMPLETED')
    .reduce((sum, p) => sum + Number(p.amount_paise || 0), 0);
  const totalPendingPaise = outstandingDues.reduce((sum, d) => sum + Number(d.balance_paise || 0), 0);
  const paidInstallmentsCount = installmentSchedule.filter((d) => d.status === 'PAID').length;
  const pendingInstallmentsCount = outstandingDues.length;
  const overdueInstallmentsCount = outstandingDues.filter((d) => d.status === 'OVERDUE').length;

  return {
    customer: { ...customer, indirect_customers: indirectCustomers, missing_mandatory_kyc: missingMandatoryKyc },
    indirectCustomers,
    missingMandatoryKyc,
    billing,
    fixedMemberships,
    bidMemberships,
    payments,
    outstandingDues,
    installmentSchedule,
    receipts,
    payouts,
    activityLogs,
    kycSummary,
    financialSummary: {
      totalPaidPaise,
      totalPendingPaise,
      paidInstallmentsCount,
      pendingInstallmentsCount,
      overdueInstallmentsCount,
    },
  };
}

customerRouter.get('/', requireAuth, requirePermission('customers.view'), async (req, res) => {
  const search = String(req.query.search || '').trim().toLowerCase();
  const status = String(req.query.status || '').trim().toUpperCase();
  const kycStatus = String(req.query.kycStatus || '').trim().toUpperCase();
  const fixedChit = String(req.query.fixedChit || '').trim().toUpperCase();
  const bidChit = String(req.query.bidChit || '').trim().toUpperCase();
  const chitGroup = String(req.query.chitGroup || '').trim().toUpperCase();

  let where = 'WHERE 1=1';
  const params: (string | number)[] = [];

  if (search) {
    params.push(`%${search}%`);
    const pIdx = params.length;
    where += ` AND (LOWER(c.full_name) LIKE $${pIdx} OR LOWER(c.customer_code) LIKE $${pIdx} OR LOWER(c.mobile) LIKE $${pIdx} OR LOWER(COALESCE(c.alternate_mobile, '')) LIKE $${pIdx} OR LOWER(COALESCE(c.email, '')) LIKE $${pIdx} OR LOWER(COALESCE(c.indirect_customers_json::text, '')) LIKE $${pIdx})`;
  }
  if (status && status !== 'ALL') {
    params.push(status);
    where += ` AND c.status = $${params.length}`;
  }
  if (kycStatus && kycStatus !== 'ALL') {
    if (kycStatus === 'PENDING_VERIFICATION') {
      where += ` AND c.kyc_status IN ('PENDING_VERIFICATION', 'UNDER_REVIEW', 'INCOMPLETE')`;
    } else {
      params.push(kycStatus);
      where += ` AND c.kyc_status = $${params.length}`;
    }
  }
  if (fixedChit === 'YES') {
    where += ` AND EXISTS (SELECT 1 FROM fixed_customers fc WHERE (fc.customer_id = c.id OR fc.secondary_customer_id = c.id) AND fc.membership_status != 'CANCELLED')`;
  } else if (fixedChit === 'NO') {
    where += ` AND NOT EXISTS (SELECT 1 FROM fixed_customers fc WHERE (fc.customer_id = c.id OR fc.secondary_customer_id = c.id) AND fc.membership_status != 'CANCELLED')`;
  }
  if (bidChit === 'YES') {
    where += ` AND EXISTS (SELECT 1 FROM bid_members bm WHERE (bm.customer_id = c.id OR bm.secondary_customer_id = c.id) AND bm.status != 'REMOVED')`;
  } else if (bidChit === 'NO') {
    where += ` AND NOT EXISTS (SELECT 1 FROM bid_members bm WHERE (bm.customer_id = c.id OR bm.secondary_customer_id = c.id) AND bm.status != 'REMOVED')`;
  }
  if (chitGroup && chitGroup !== 'ALL') {
    if (chitGroup.startsWith('FIXED:')) {
      const gid = Number(chitGroup.slice(6));
      if (Number.isFinite(gid) && gid > 0) {
        params.push(gid);
        where += ` AND EXISTS (SELECT 1 FROM fixed_customers fc WHERE (fc.customer_id = c.id OR fc.secondary_customer_id = c.id) AND fc.group_id = $${params.length} AND fc.membership_status != 'CANCELLED')`;
      }
    } else if (chitGroup.startsWith('BID:')) {
      const gid = Number(chitGroup.slice(4));
      if (Number.isFinite(gid) && gid > 0) {
        params.push(gid);
        where += ` AND EXISTS (SELECT 1 FROM bid_members bm WHERE (bm.customer_id = c.id OR bm.secondary_customer_id = c.id) AND bm.bid_group_id = $${params.length} AND bm.status != 'REMOVED')`;
      }
    }
  }

  const rows = await pgQuery<{ id: number } & Record<string, unknown>>(
    `SELECT c.id, c.customer_code, c.full_name, c.mobile, c.alternate_mobile, c.email,
            c.registration_date, c.status, c.kyc_status, c.aadhaar_kyc_status, c.pan_kyc_status,
            c.indirect_customers_json, c.is_demo, c.created_at, c.updated_at,
            (SELECT COUNT(*) FROM fixed_customers fc WHERE (fc.customer_id = c.id OR fc.secondary_customer_id = c.id) AND fc.membership_status = 'ACTIVE') +
            (SELECT COUNT(*) FROM bid_members bm WHERE (bm.customer_id = c.id OR bm.secondary_customer_id = c.id) AND bm.status = 'ACTIVE') as active_memberships,
            COALESCE((SELECT SUM(p.amount_paise) FROM payments p WHERE p.customer_id = c.id AND p.payment_status = 'COMPLETED'), 0) as total_paid_paise,
            COALESCE((SELECT SUM(fd.installment_paise - fd.amount_paid_paise) FROM fixed_dues fd JOIN fixed_customers fc ON fc.id = fd.fixed_customer_id WHERE fc.is_shared = FALSE AND fd.customer_id = c.id AND fd.status IN ('PENDING','PARTIALLY_PAID','OVERDUE')), 0) +
            COALESCE((SELECT SUM(LEAST(fd.installment_paise - fd.amount_paid_paise, GREATEST(0, sda.allocated_paise - sda.amount_paid_paise))) FROM fixed_dues fd JOIN fixed_customers fc ON fc.id = fd.fixed_customer_id JOIN shared_due_allocations sda ON sda.fixed_due_id = fd.id WHERE fc.is_shared = TRUE AND sda.customer_id = c.id AND fd.installment_paise > fd.amount_paid_paise), 0) +
            COALESCE((SELECT SUM(md.installment_paise - md.amount_paid_paise) FROM member_dues md JOIN bid_members bm ON bm.id = md.bid_member_id WHERE bm.is_shared = FALSE AND md.customer_id = c.id AND md.status != 'PAID' AND md.installment_paise > md.amount_paid_paise), 0) +
            COALESCE((SELECT SUM(LEAST(md.installment_paise - md.amount_paid_paise, GREATEST(0, sda.allocated_paise - sda.amount_paid_paise))) FROM member_dues md JOIN bid_members bm ON bm.id = md.bid_member_id JOIN shared_due_allocations sda ON sda.member_due_id = md.id WHERE bm.is_shared = TRUE AND sda.customer_id = c.id AND md.installment_paise > md.amount_paid_paise), 0) as outstanding_paise
     FROM customers c
     ${where}
     ORDER BY c.id DESC`,
    params,
  );

  const groupMap = new Map<
    number,
    Array<{
      chitCategory: 'FIXED' | 'BID';
      groupId: number;
      groupCode: string;
      groupName: string;
      membershipStatus: string;
      groupStatus: string;
    }>
  >();

  if (rows.length > 0) {
    const fixedAssocs = await pgQuery<{
      customer_id: number;
      secondary_customer_id: number | null;
      is_shared: boolean;
      group_id: number;
      group_code: string;
      group_name: string;
      membership_status: string;
      group_status: string;
    }>(
      `SELECT fc.customer_id, fc.secondary_customer_id, fc.is_shared, fg.id as group_id, fg.group_code, fg.group_name,
              fc.membership_status, fg.status as group_status
       FROM fixed_customers fc
       JOIN fixed_groups fg ON fg.id = fc.group_id
       WHERE fc.membership_status != 'CANCELLED'
       ORDER BY fc.id DESC`,
    );

    for (const a of fixedAssocs) {
      const entry = {
        chitCategory: 'FIXED' as const,
        groupId: a.group_id,
        groupCode: a.group_code,
        groupName: a.group_name,
        membershipStatus: a.membership_status,
        groupStatus: a.group_status,
        isShared: a.is_shared,
      };
      const list = groupMap.get(a.customer_id) || [];
      list.push(entry);
      groupMap.set(a.customer_id, list);
      if (a.secondary_customer_id) {
        const list2 = groupMap.get(a.secondary_customer_id) || [];
        list2.push(entry);
        groupMap.set(a.secondary_customer_id, list2);
      }
    }

    const bidAssocs = await pgQuery<{
      customer_id: number;
      secondary_customer_id: number | null;
      is_shared: boolean;
      group_id: number;
      group_code: string;
      group_name: string;
      membership_status: string;
      group_status: string;
    }>(
      `SELECT bm.customer_id, bm.secondary_customer_id, bm.is_shared, bg.id as group_id, bg.group_code, bg.group_name,
              bm.status as membership_status, bg.status as group_status
       FROM bid_members bm
       JOIN bid_group bg ON bg.id = bm.bid_group_id
       WHERE bm.status != 'REMOVED'
       ORDER BY bm.id DESC`,
    );

    for (const a of bidAssocs) {
      const entry = {
        chitCategory: 'BID' as const,
        groupId: a.group_id,
        groupCode: a.group_code,
        groupName: a.group_name,
        membershipStatus: a.membership_status,
        groupStatus: a.group_status,
        isShared: a.is_shared,
      };
      const list = groupMap.get(a.customer_id) || [];
      list.push(entry);
      groupMap.set(a.customer_id, list);
      if (a.secondary_customer_id) {
        const list2 = groupMap.get(a.secondary_customer_id) || [];
        list2.push(entry);
        groupMap.set(a.secondary_customer_id, list2);
      }
    }
  }

  const missingDocsMap =
    rows.length > 0
      ? await getMissingMandatoryKycDocsMap(rows.map((r) => r.id))
      : new Map<number, string[]>();

  const customers = rows.map((r) => ({
    ...r,
    indirect_customers: parseIndirectCustomers(r.indirect_customers_json),
    associated_groups: groupMap.get(r.id) || [],
    missing_mandatory_kyc: missingDocsMap.get(r.id) ?? [],
  }));

  const fixedGroups = await pgQuery(
    'SELECT id, group_code, group_name, series_code, status FROM fixed_groups ORDER BY id DESC',
  );
  const bidGroups = await pgQuery(
    'SELECT id, group_code, group_name, status FROM bid_group ORDER BY id DESC',
  );

  res.json({
    customers,
    filterOptions: { fixedGroups, bidGroups },
  });
});

customerRouter.post(
  '/register',
  requireAuth,
  requirePermission('customers.manage'),
  registrationUpload.fields([
    { name: 'aadhaarFile', maxCount: 1 },
    { name: 'gasCylinderBillFile', maxCount: 1 },
    { name: 'panFile', maxCount: 1 },
  ]),
  async (req: AuthenticatedRequest, res) => {
    const files = (req.files || {}) as Record<string, Express.Multer.File[] | undefined>;
    const aadhaarFile = files.aadhaarFile?.[0];
    const gasBillFile = files.gasCylinderBillFile?.[0];
    const panFile = files.panFile?.[0];

    const body = req.body as Record<string, string | undefined>;
    const rawAadhaarNumber = (body.aadhaarNumber || '').trim();
    const rawPanNumber = (body.panNumber || '').trim();

    let maskedAadhaar: string | null = null;
    let maskedPan: string | null = null;
    try {
      if (rawAadhaarNumber) maskedAadhaar = maskAadhaarNumber(rawAadhaarNumber);
      if (rawPanNumber) maskedPan = maskPanNumber(rawPanNumber);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid ID format.' });
      return;
    }

    let verifiedAadhaarMime: 'image/jpeg' | 'image/png' | 'application/pdf' | null = null;
    let verifiedGasMime: 'image/jpeg' | 'image/png' | 'application/pdf' | null = null;
    let verifiedPanMime: 'image/jpeg' | 'image/png' | 'application/pdf' | null = null;
    let compressedAadhaar: Buffer | null = null;
    let compressedGas: Buffer | null = null;
    let compressedPan: Buffer | null = null;

    const maxBytesRow = await pgQueryOne<{ kyc_max_file_size_bytes?: number }>(
      'SELECT kyc_max_file_size_bytes FROM company_settings LIMIT 1',
    );
    const maxBytes = Math.min(
      Number(maxBytesRow?.kyc_max_file_size_bytes || KYC_MAX_FILE_SIZE_BYTES),
      KYC_MAX_FILE_SIZE_BYTES,
    );

    try {
      if (aadhaarFile) {
        verifiedAadhaarMime = detectVerifiedMimeType(
          aadhaarFile.buffer,
          aadhaarFile.mimetype,
          aadhaarFile.originalname,
        );
        compressedAadhaar = prepareCompressedDocumentBuffer({
          buffer: aadhaarFile.buffer,
          mimeType: verifiedAadhaarMime,
          maxBytes,
        }).buffer;
      }

      if (gasBillFile) {
        verifiedGasMime = detectVerifiedMimeType(
          gasBillFile.buffer,
          gasBillFile.mimetype,
          gasBillFile.originalname,
        );
        compressedGas = prepareCompressedDocumentBuffer({
          buffer: gasBillFile.buffer,
          mimeType: verifiedGasMime,
          maxBytes,
        }).buffer;
      }

      if (panFile) {
        verifiedPanMime = detectVerifiedMimeType(
          panFile.buffer,
          panFile.mimetype,
          panFile.originalname,
        );
        compressedPan = prepareCompressedDocumentBuffer({
          buffer: panFile.buffer,
          mimeType: verifiedPanMime,
          maxBytes,
        }).buffer;
      }
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid uploaded document.' });
      return;
    }

    if (!maskedAadhaar && aadhaarFile && verifiedAadhaarMime === 'application/pdf' && compressedAadhaar) {
      const detectedAadhaar = extractIdNumberFromPdfBuffer(compressedAadhaar, 'AADHAAR_FRONT');
      if (detectedAadhaar) maskedAadhaar = maskAadhaarNumber(detectedAadhaar);
    }
    if (!maskedPan && panFile && verifiedPanMime === 'application/pdf' && compressedPan) {
      const detectedPan = extractIdNumberFromPdfBuffer(compressedPan, 'PAN_CARD');
      if (detectedPan) maskedPan = maskPanNumber(detectedPan);
    }

    let resolvedAddress = normalizeUppercaseText(body.address);
    let resolvedPin = (body.pinCode || '').trim();
    if (gasBillFile && verifiedGasMime === 'application/pdf' && compressedGas) {
      const parsedGasPdf = extractAddressFromGasBillPdfBuffer(compressedGas);
      if (!resolvedAddress && parsedGasPdf?.address) {
        resolvedAddress = normalizeUppercaseText(parsedGasPdf.address);
      }
      if (!resolvedPin && parsedGasPdf?.pinCode) {
        resolvedPin = parsedGasPdf.pinCode;
      }
    }

    const parsed = customerSchema.safeParse({
      fullName: body.fullName || '',
      fatherHusbandName: body.fatherHusbandName || '',
      gender: body.gender || '',
      mobile: body.mobile || '',
      alternateMobile: body.alternateMobile || '',
      email: body.email || '',
      address: resolvedAddress,
      city: body.city || '',
      district: body.district || '',
      state: body.state || '',
      pinCode: resolvedPin || undefined,
      dateOfBirth: body.dateOfBirth || '',
      registrationDate: body.registrationDate || businessNow().date,
      status: 'ACTIVE',
      notes: body.notes || '',
      kycConsentGiven: true,
    });

    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid customer registration data.',
        issues: parsed.error.issues,
      });
      return;
    }

    const d = parsed.data;
    const mobile = normalizeMobile(d.mobile);
    const alternateMobile = d.alternateMobile ? normalizeMobile(d.alternateMobile) : null;
    if (alternateMobile && alternateMobile === mobile) {
      res
        .status(400)
        .json({ error: 'Alternate mobile number must be different from primary mobile number.' });
      return;
    }

    const uploadedStorageKeys: string[] = [];
    try {
      const outcome = await runPgTransaction(async (client) => {
        const dupMobile = await pgQueryOne<{ id: number; full_name: string }>(
          'SELECT id, full_name FROM customers WHERE mobile = $1',
          [mobile],
          client,
        );
        if (dupMobile) {
          return { duplicate: dupMobile };
        }

        const createdId = await nextPgSequenceId('customers', 'id', client);
        const customerCode = `CUS-${String(createdId).padStart(4, '0')}`;
        const hasAnyDoc = Boolean(aadhaarFile || gasBillFile || panFile);

        await pgExecute(
          `INSERT INTO customers (
            id, customer_code, full_name, father_husband_name, gender, mobile, alternate_mobile,
            email, address, city, district, state, pin_code, date_of_birth,
            government_id_ref, registration_date, status, notes,
            kyc_status, kyc_identity_mode, kyc_consent_given, kyc_consent_at
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, 'AADHAAR_AND_PAN', TRUE, NOW())`,
          [
            createdId,
            customerCode,
            normalizeUppercaseText(d.fullName),
            cleanOptionalUpperText(d.fatherHusbandName),
            cleanOptionalUpperText(d.gender),
            mobile,
            alternateMobile,
            d.email ? d.email.trim().toLowerCase() : null,
            normalizeUppercaseText(d.address),
            cleanOptionalUpperText(d.city),
            cleanOptionalUpperText(d.district),
            cleanOptionalUpperText(d.state),
            cleanOptionalText(d.pinCode),
            d.dateOfBirth || null,
            maskedAadhaar || maskedPan || null,
            d.registrationDate,
            'ACTIVE',
            cleanOptionalUpperText(d.notes),
            hasAnyDoc ? 'PENDING_VERIFICATION' : 'NOT_SUBMITTED',
          ],
          client,
        );

        if (aadhaarFile && verifiedAadhaarMime && compressedAadhaar) {
          const aadhaarKey = await savePrivateKycFile({
            customerId: createdId,
            documentType: 'AADHAAR_FRONT',
            mimeType: verifiedAadhaarMime,
            buffer: compressedAadhaar,
          });
          uploadedStorageKeys.push(aadhaarKey);
          await saveUploadedCustomerDocumentInTx(
            {
              customerId: createdId,
              documentType: 'AADHAAR_FRONT',
              storagePath: aadhaarKey,
              fileName: aadhaarFile.originalname.replace(/[^\w.\-\s()]/g, '_').slice(0, 180),
              fileType: verifiedAadhaarMime,
              fileSize: compressedAadhaar.length,
              maskedIdNumber: maskedAadhaar,
              consentRecorded: true,
              user: req.user!,
              ipAddress: req.ip,
            },
            client,
          );
        }

        if (gasBillFile && verifiedGasMime && compressedGas) {
          const gasKey = await savePrivateKycFile({
            customerId: createdId,
            documentType: 'GAS_CYLINDER_BILL',
            mimeType: verifiedGasMime,
            buffer: compressedGas,
          });
          uploadedStorageKeys.push(gasKey);
          await saveUploadedCustomerDocumentInTx(
            {
              customerId: createdId,
              documentType: 'GAS_CYLINDER_BILL',
              storagePath: gasKey,
              fileName: gasBillFile.originalname.replace(/[^\w.\-\s()]/g, '_').slice(0, 180),
              fileType: verifiedGasMime,
              fileSize: compressedGas.length,
              maskedIdNumber: null,
              consentRecorded: true,
              extractedAddress: resolvedAddress,
              extractedPinCode: resolvedPin || null,
              user: req.user!,
              ipAddress: req.ip,
            },
            client,
          );
        }

        if (panFile && verifiedPanMime && compressedPan) {
          const panKey = await savePrivateKycFile({
            customerId: createdId,
            documentType: 'PAN_CARD',
            mimeType: verifiedPanMime,
            buffer: compressedPan,
          });
          uploadedStorageKeys.push(panKey);
          await saveUploadedCustomerDocumentInTx(
            {
              customerId: createdId,
              documentType: 'PAN_CARD',
              storagePath: panKey,
              fileName: panFile.originalname.replace(/[^\w.\-\s()]/g, '_').slice(0, 180),
              fileType: verifiedPanMime,
              fileSize: compressedPan.length,
              maskedIdNumber: maskedPan,
              consentRecorded: true,
              user: req.user!,
              ipAddress: req.ip,
            },
            client,
          );
        }

        const created = await pgQueryOne<Record<string, unknown>>(
          'SELECT * FROM customers WHERE id = $1',
          [createdId],
          client,
        );

        await recordAuditLog(
          {
            user: req.user,
            action: 'CUSTOMER_REGISTERED_WITH_KYC',
            entityType: 'customers',
            entityId: createdId,
            details: {
              customerCode,
              fullName: d.fullName.trim(),
              mobile,
              hasPan: Boolean(panFile),
            },
            ipAddress: req.ip,
          },
          client,
        );

        return { created };
      });

      if ('duplicate' in outcome && outcome.duplicate) {
        res.status(409).json({
          error: `A customer with mobile number ${mobile} already exists (${outcome.duplicate.full_name}).`,
        });
        return;
      }

      res.status(201).json({ customer: outcome.created });
    } catch (err) {
      for (const key of uploadedStorageKeys) {
        await deletePrivateKycFile(key).catch(() => {});
      }
      res.status(400).json({ error: err instanceof Error ? err.message : 'Customer registration failed.' });
    }
  },
);

customerRouter.post(
  '/',
  requireAuth,
  requirePermission('customers.manage'),
  async (req: AuthenticatedRequest, res) => {
    const registrationMode = String((req.body as Record<string, unknown>)?.registrationMode || '').toUpperCase();
    const isDraft = registrationMode === 'DRAFT';

    const parsed = customerSchema.safeParse({
      ...(req.body as Record<string, unknown>),
      status: isDraft ? 'INACTIVE' : ((req.body as Record<string, unknown>)?.status || 'ACTIVE'),
    });
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid customer data',
        issues: parsed.error.issues,
      });
      return;
    }

    const d = parsed.data;
    const mobile = normalizeMobile(d.mobile);
    const alternateMobile = d.alternateMobile ? normalizeMobile(d.alternateMobile) : null;

    if (alternateMobile && alternateMobile === mobile) {
      res
        .status(400)
        .json({ error: 'Alternate mobile number must be different from primary mobile number.' });
      return;
    }

    const result = await runPgTransaction(async (client) => {
      const dupMobile = await pgQueryOne<{ id: number; full_name: string }>(
        'SELECT id, full_name FROM customers WHERE mobile = $1',
        [mobile],
        client,
      );
      if (dupMobile) {
        return { duplicate: dupMobile as { id: number; full_name: string } };
      }

      const createdId = await nextPgSequenceId('customers', 'id', client);
      const customerCode = `CUS-${String(createdId).padStart(4, '0')}`;
      const safeGovRef = sanitizeGovIdRef(d.governmentIdRef);
      const consentGiven = Boolean(d.kycConsentGiven);

      const created = await pgQueryOne(
        `INSERT INTO customers (
          id, customer_code, full_name, father_husband_name, gender, mobile, alternate_mobile,
          email, address, city, district, state, pin_code, date_of_birth,
          government_id_ref, registration_date, status, notes,
          kyc_status, kyc_identity_mode, kyc_alternative_id_type, kyc_consent_given, kyc_consent_at
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, CASE WHEN $22 THEN NOW() ELSE NULL END)
        RETURNING *`,
        [
          createdId,
          customerCode,
          normalizeUppercaseText(d.fullName),
          cleanOptionalUpperText(d.fatherHusbandName),
          cleanOptionalUpperText(d.gender),
          mobile,
          alternateMobile,
          d.email ? d.email.trim().toLowerCase() : null,
          normalizeUppercaseText(d.address),
          cleanOptionalUpperText(d.city),
          cleanOptionalUpperText(d.district),
          cleanOptionalUpperText(d.state),
          cleanOptionalText(d.pinCode),
          d.dateOfBirth || null,
          safeGovRef,
          d.registrationDate,
          isDraft ? 'INACTIVE' : d.status,
          cleanOptionalUpperText(d.notes),
          isDraft ? 'INCOMPLETE' : 'NOT_SUBMITTED',
          d.kycIdentityMode || 'AADHAAR_AND_PAN',
          d.kycIdentityMode === 'ALTERNATIVE_ID_AND_PAN' ? d.kycAlternativeIdType || 'PASSPORT' : null,
          consentGiven,
        ],
        client,
      );

      await recordAuditLog(
        {
          user: req.user,
          action: 'CUSTOMER_DRAFT_CREATED',
          entityType: 'customers',
          entityId: createdId,
          details: { customerCode, fullName: d.fullName.trim(), mobile },
          ipAddress: req.ip,
        },
        client,
      );

      return { created };
    });

    if ('duplicate' in result && result.duplicate) {
      res.status(409).json({
        error: `A customer with mobile number ${mobile} already exists (${result.duplicate.full_name}).`,
      });
      return;
    }

    res.status(201).json({ customer: result.created });
  },
);

customerRouter.post(
  '/:id/complete-registration',
  requireAuth,
  requirePermission('customers.manage'),
  async (req: AuthenticatedRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid customer ID.' });
      return;
    }

    const body = (req.body || {}) as { address?: string; pinCode?: string };
    const outcome = await runPgTransaction(async (client) => {
      const cust = await pgQueryOne<{ id: number; customer_code: string; full_name: string }>(
        'SELECT id, customer_code, full_name FROM customers WHERE id = $1 FOR UPDATE',
        [id],
        client,
      );
      if (!cust) {
        return { errorStatus: 404, error: 'Customer not found.' };
      }

      const missing = await getMissingMandatoryKycDocs(id, client);
      if (missing.length > 0) {
        return {
          errorStatus: 400,
          error: `Cannot activate registration until mandatory documents are uploaded: ${missing.join(', ')}.`,
          missingMandatoryKyc: missing,
        };
      }

      const nextAddress = normalizeOptionalUppercaseText(body.address);
      const nextPin = body.pinCode?.trim();
      if (nextAddress && nextAddress.length < 3) {
        return { errorStatus: 400, error: 'Residential address must be at least 3 characters.' };
      }
      if (nextPin && !/^\d{6}$/.test(nextPin)) {
        return { errorStatus: 400, error: 'PIN code must be exactly 6 digits.' };
      }

      const updated = await pgQueryOne(
        `UPDATE customers
         SET status = 'ACTIVE',
             address = COALESCE($1, address),
             pin_code = COALESCE($2, pin_code),
             updated_at = NOW()
         WHERE id = $3
         RETURNING *`,
        [nextAddress || null, nextPin || null, id],
        client,
      );

      await recordAuditLog(
        {
          user: req.user,
          action: 'CUSTOMER_REGISTRATION_COMPLETED',
          entityType: 'customers',
          entityId: id,
          details: { customerCode: cust.customer_code },
          ipAddress: req.ip,
        },
        client,
      );

      return { customer: updated };
    });

    if ('error' in outcome) {
      res.status(outcome.errorStatus!).json({
        error: outcome.error,
        ...('missingMandatoryKyc' in outcome ? { missingMandatoryKyc: outcome.missingMandatoryKyc } : {}),
      });
      return;
    }

    res.json({ customer: outcome.customer });
  },
);

customerRouter.get('/available-members/:kind/:groupId', requireAuth, async (req: AuthenticatedRequest, res) => {
  const { kind, groupId } = req.params;
  if (!['fixed', 'bid'].includes(String(kind)) || !Number.isSafeInteger(Number(groupId)) || Number(groupId) < 1) {
    return res.status(400).json({ error: 'Invalid group' });
  }
  const fixed = kind === 'fixed';
  if (!req.user?.permissions.includes(fixed ? 'fixed_chit.manage' : 'bid_chit.manage')) {
    return res.status(403).json({ error: 'Missing membership permission' });
  }
  const directSlotSelect = fixed
    ? 'FALSE AS has_direct_slot, 0 AS direct_slot_count'
    : `EXISTS (
        SELECT 1 FROM bid_members m WHERE m.bid_group_id = $1 AND m.customer_id = c.id AND m.slot_holder_name IS NULL AND m.status = 'ACTIVE'
      ) AS has_direct_slot,
      (SELECT COUNT(*) FROM bid_members m WHERE m.bid_group_id = $1 AND m.customer_id = c.id AND m.slot_holder_name IS NULL AND m.status = 'ACTIVE')::int AS direct_slot_count`;
  const customers = (
    await pgQuery<Record<string, unknown>>(
      `SELECT c.id, c.customer_code, c.full_name, c.mobile, c.indirect_customers_json,
              ${directSlotSelect}
       FROM customers c
       WHERE c.status = 'ACTIVE'
       ORDER BY LOWER(c.full_name), c.id`,
      fixed ? [] : [Number(groupId)],
    )
  ).map((c) => ({
    ...c,
    has_direct_slot: Boolean(c.has_direct_slot),
    indirect_customers: parseIndirectCustomers(c.indirect_customers_json),
  }));
  res.json({ customers });
});

customerRouter.get('/lookup', requireAuth, async (req: AuthenticatedRequest, res) => {
  const perms = req.user?.permissions || [];
  if (
    !perms.includes('customers.view') &&
    !perms.includes('fixed_chit.manage') &&
    !perms.includes('bid_chit.manage')
  ) {
    res.status(403).json({ error: 'Forbidden: missing customer lookup permission' });
    return;
  }

  const mobile = String(req.query.mobile || '').trim();
  if (!mobile) {
    res.json({ matches: [] });
    return;
  }

  const matches = await findCustomersByMobile(mobile);
  res.json({ matches });
});

customerRouter.get(
  '/:id/export',
  requireAuth,
  requirePermission('customers.view'),
  requirePermission('reports.export'),
  async (req: AuthenticatedRequest, res) => {
    const id = Number(req.params.id);
    const profile = await loadCustomerProfilePayload(id);
    if (!profile) {
      res.status(404).json({ error: 'Customer not found' });
      return;
    }

    const company = await pgQueryOne<Record<string, unknown>>('SELECT * FROM company_settings LIMIT 1');
    const normalizedCompany = company
      ? {
          ...company,
          client_confirmations_json: toJsonString(company.client_confirmations_json, '{}'),
        }
      : company;
    const generatedAt = new Date().toISOString();

    await recordAuditLog({
      user: req.user,
      action: 'CUSTOMER_REPORT_EXPORTED',
      entityType: 'customers',
      entityId: id,
      details: {
        customerId: id,
        customerCode: (profile.customer as unknown as { customer_code: string }).customer_code,
      },
      ipAddress: req.ip,
    });

    res.json({
      generatedAt,
      company: normalizedCompany,
      customer: profile.customer,
      kyc: {
        overallStatus: profile.kycSummary.evaluation.overallStatus,
        aadhaar: {
          status: profile.kycSummary.aadhaar.status,
          maskedNumber: profile.kycSummary.aadhaar.maskedNumber,
          updatedAt: profile.kycSummary.aadhaar.updatedAt,
          verifiedByName: profile.kycSummary.aadhaar.verifiedByName,
          rejectionReason: profile.kycSummary.aadhaar.rejectionReason,
        },
        pan: {
          status: profile.kycSummary.pan.status,
          maskedNumber: profile.kycSummary.pan.maskedNumber,
          updatedAt: profile.kycSummary.pan.updatedAt,
          verifiedByName: profile.kycSummary.pan.verifiedByName,
          rejectionReason: profile.kycSummary.pan.rejectionReason,
        },
      },
      fixedMemberships: profile.fixedMemberships,
      bidMemberships: profile.bidMemberships,
      payments: profile.payments,
      installmentSchedule: profile.installmentSchedule,
      financialSummary: profile.financialSummary,
    });
  },
);

customerRouter.get('/:id', requireAuth, requirePermission('customers.view'), async (req, res) => {
  const id = Number(req.params.id);
  const profile = await loadCustomerProfilePayload(id);
  if (!profile) {
    res.status(404).json({ error: 'Customer not found' });
    return;
  }

  res.json(profile);
});

customerRouter.put(
  '/:id',
  requireAuth,
  requirePermission('customers.manage'),
  async (req: AuthenticatedRequest, res) => {
    const id = Number(req.params.id);
    const existing = await pgQueryOne<{ customer_code: string; full_name: string; indirect_customers_json: unknown }>(
      'SELECT customer_code, full_name, indirect_customers_json FROM customers WHERE id = $1',
      [id],
    );
    if (!existing) {
      res.status(404).json({ error: 'Customer not found' });
      return;
    }

    const parsed = customerSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid customer data',
        issues: parsed.error.issues,
      });
      return;
    }

    const d = parsed.data;
    const mobile = normalizeMobile(d.mobile);
    const alternateMobile = d.alternateMobile ? normalizeMobile(d.alternateMobile) : null;

    if (alternateMobile && alternateMobile === mobile) {
      res
        .status(400)
        .json({ error: 'Alternate mobile number must be different from primary mobile number.' });
      return;
    }

    const dupMobile = await pgQueryOne<{ id: number; full_name: string }>(
      'SELECT id, full_name FROM customers WHERE mobile = $1 AND id != $2',
      [mobile, id],
    );
    if (dupMobile) {
      res.status(409).json({
        error: `Another customer (${dupMobile.full_name}) already uses mobile ${mobile}.`,
      });
      return;
    }

    const nextFullName = normalizeUppercaseText(d.fullName);
    const oldIndirects = parseIndirectCustomers(existing.indirect_customers_json);
    const updatedIndirects = oldIndirects.map((item) => ({
      ...item,
      indirectName: normalizeUppercaseText(item.indirectName),
      fullName: formatDirectIndirectName(nextFullName, item.indirectName),
    }));

    const updated = await runPgTransaction(async (client) => {
      const row = await pgQueryOne(
        `UPDATE customers
         SET full_name = $1, father_husband_name = $2, gender = $3, mobile = $4, alternate_mobile = $5,
             email = $6, address = $7, city = $8, district = $9, state = $10, pin_code = $11,
             date_of_birth = $12, government_id_ref = $13, registration_date = $14, status = $15, notes = $16,
             indirect_customers_json = $17::jsonb,
             updated_at = NOW()
         WHERE id = $18
         RETURNING *`,
        [
          nextFullName,
          cleanOptionalUpperText(d.fatherHusbandName),
          cleanOptionalUpperText(d.gender),
          mobile,
          alternateMobile,
          d.email ? d.email.trim().toLowerCase() : null,
          normalizeUppercaseText(d.address),
          cleanOptionalUpperText(d.city),
          cleanOptionalUpperText(d.district),
          cleanOptionalUpperText(d.state),
          cleanOptionalText(d.pinCode),
          d.dateOfBirth || null,
          sanitizeGovIdRef(d.governmentIdRef),
          d.registrationDate,
          d.status,
          cleanOptionalUpperText(d.notes),
          JSON.stringify(updatedIndirects),
          id,
        ],
        client,
      );

      if (existing.full_name !== nextFullName && updatedIndirects.length > 0) {
        for (let idx = 0; idx < oldIndirects.length; idx += 1) {
          await pgExecute(
            `UPDATE fixed_customers SET slot_holder_name = $1 WHERE customer_id = $2 AND slot_holder_name = $3`,
            [updatedIndirects[idx].fullName, id, oldIndirects[idx].fullName],
            client,
          );
          await pgExecute(
            `UPDATE fixed_customers SET secondary_slot_holder_name = $1 WHERE secondary_customer_id = $2 AND secondary_slot_holder_name = $3`,
            [updatedIndirects[idx].fullName, id, oldIndirects[idx].fullName],
            client,
          );
          await pgExecute(
            `UPDATE bid_members SET slot_holder_name = $1 WHERE customer_id = $2 AND slot_holder_name = $3`,
            [updatedIndirects[idx].fullName, id, oldIndirects[idx].fullName],
            client,
          );
          await pgExecute(
            `UPDATE bid_members SET secondary_slot_holder_name = $1 WHERE secondary_customer_id = $2 AND secondary_slot_holder_name = $3`,
            [updatedIndirects[idx].fullName, id, oldIndirects[idx].fullName],
            client,
          );
          await pgExecute(
            `UPDATE shared_due_allocations SET slot_holder_name = $1 WHERE customer_id = $2 AND slot_holder_name = $3`,
            [updatedIndirects[idx].fullName, id, oldIndirects[idx].fullName],
            client,
          );
        }
      }

      return row;
    });

    await recordAuditLog({
      user: req.user,
      action: 'CUSTOMER_UPDATED',
      entityType: 'customers',
      entityId: id,
      details: {
        customerId: id,
        customerCode: existing.customer_code,
        fullName: nextFullName,
        status: d.status,
      },
      ipAddress: req.ip,
    });

    res.json({ customer: updated });
  },
);

customerRouter.post(
  '/:id/indirect',
  requireAuth,
  requirePermission('customers.manage'),
  async (req: AuthenticatedRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid customer ID.' });
      return;
    }

    const schema = z.object({
      indirectName: z.string().trim().min(1, 'Indirect customer name is required.').max(120),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid indirect customer name.' });
      return;
    }

    const outcome = await runPgTransaction(async (client) => {
      const direct = await pgQueryOne<{
        id: number;
        customer_code: string;
        full_name: string;
        indirect_customers_json: unknown;
      }>(
        'SELECT id, customer_code, full_name, indirect_customers_json FROM customers WHERE id = $1 FOR UPDATE',
        [id],
        client,
      );
      if (!direct) {
        return { errorStatus: 404, error: 'Direct customer not found.' };
      }

      const directUpperName = normalizeUppercaseText(direct.full_name);
      const existing = parseIndirectCustomers(direct.indirect_customers_json);
      const formattedName = formatDirectIndirectName(directUpperName, parsed.data.indirectName);
      const cleanIndirect = formattedName.slice(directUpperName.length + 1).trim();
      if (!cleanIndirect) {
        return { errorStatus: 400, error: 'Indirect customer name cannot be empty.' };
      }

      if (existing.some((item) => item.indirectName.toLowerCase() === cleanIndirect.toLowerCase())) {
        return {
          errorStatus: 409,
          error: `Indirect customer "${formattedName}" already exists under ${direct.full_name}.`,
        };
      }

      const entry: IndirectCustomerEntry = {
        id: crypto.randomUUID(),
        indirectName: cleanIndirect,
        fullName: formattedName,
        createdAt: new Date().toISOString(),
      };
      const nextList = [...existing, entry];

      await pgExecute(
        `UPDATE customers SET indirect_customers_json = $1::jsonb, updated_at = NOW() WHERE id = $2`,
        [JSON.stringify(nextList), id],
        client,
      );

      await recordAuditLog(
        {
          user: req.user,
          action: 'INDIRECT_CUSTOMER_ADDED',
          entityType: 'customers',
          entityId: id,
          details: {
            customerId: id,
            customerCode: direct.customer_code,
            indirectCustomerName: formattedName,
          },
          ipAddress: req.ip,
        },
        client,
      );

      return { indirectCustomer: entry, indirectCustomers: nextList };
    });

    if ('error' in outcome) {
      res.status(outcome.errorStatus!).json({ error: outcome.error });
      return;
    }

    res.status(201).json(outcome);
  },
);

customerRouter.delete(
  '/:id/indirect/:indirectId',
  requireAuth,
  requirePermission('customers.manage'),
  async (req: AuthenticatedRequest, res) => {
    const id = Number(req.params.id);
    const indirectId = String(req.params.indirectId || '').trim();
    if (!Number.isSafeInteger(id) || id <= 0 || !indirectId) {
      res.status(400).json({ error: 'Invalid indirect customer identifier.' });
      return;
    }

    const outcome = await runPgTransaction(async (client) => {
      const direct = await pgQueryOne<{
        id: number;
        customer_code: string;
        indirect_customers_json: unknown;
      }>(
        'SELECT id, customer_code, indirect_customers_json FROM customers WHERE id = $1 FOR UPDATE',
        [id],
        client,
      );
      if (!direct) {
        return { errorStatus: 404, error: 'Direct customer not found.' };
      }

      const existing = parseIndirectCustomers(direct.indirect_customers_json);
      const target = existing.find((item) => item.id === indirectId);
      if (!target) {
        return { errorStatus: 404, error: 'Indirect customer not found under this direct customer.' };
      }

      const linkedSlots = await pgQueryOne<{ cnt: number }>(
        `SELECT (
           (SELECT COUNT(*) FROM fixed_customers WHERE (customer_id = $1 AND slot_holder_name = $2) OR (secondary_customer_id = $1 AND secondary_slot_holder_name = $2)) +
           (SELECT COUNT(*) FROM bid_members WHERE (customer_id = $1 AND slot_holder_name = $2) OR (secondary_customer_id = $1 AND secondary_slot_holder_name = $2))
         )::int AS cnt`,
        [id, target.fullName],
        client,
      );
      if ((linkedSlots?.cnt ?? 0) > 0) {
        return {
          errorStatus: 409,
          error: `Cannot remove "${target.fullName}" because it is assigned to ${linkedSlots!.cnt} chit enrollment(s).`,
        };
      }

      const nextList = existing.filter((item) => item.id !== indirectId);
      await pgExecute(
        `UPDATE customers SET indirect_customers_json = $1::jsonb, updated_at = NOW() WHERE id = $2`,
        [JSON.stringify(nextList), id],
        client,
      );

      await recordAuditLog(
        {
          user: req.user,
          action: 'INDIRECT_CUSTOMER_REMOVED',
          entityType: 'customers',
          entityId: id,
          details: {
            customerId: id,
            customerCode: direct.customer_code,
            indirectCustomerName: target.fullName,
          },
          ipAddress: req.ip,
        },
        client,
      );

      return { ok: true, indirectCustomers: nextList };
    });

    if ('error' in outcome) {
      res.status(outcome.errorStatus!).json({ error: outcome.error });
      return;
    }

    res.json(outcome);
  },
);

customerRouter.delete(
  '/:id',
  requireAuth,
  requirePermission('customers.manage'),
  async (req: AuthenticatedRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid customer ID.' });
      return;
    }

    const outcome = await runPgTransaction(async (client) => {
      const customer = await pgQueryOne<{ id: number; customer_code: string; full_name: string }>(
        'SELECT id, customer_code, full_name FROM customers WHERE id = $1 FOR UPDATE',
        [id],
        client,
      );
      if (!customer) {
        return { errorStatus: 404, error: 'Customer not found.' };
      }

      const deps = await pgQueryOne<{
        fixed_count: number;
        fixed_due_count: number;
        bid_count: number;
        member_due_count: number;
        bid_winner_count: number;
        payment_count: number;
        receipt_count: number;
        payout_count: number;
        shared_payout_count: number;
      }>(
        `SELECT
          (SELECT COUNT(*) FROM fixed_customers WHERE customer_id = $1 OR secondary_customer_id = $1) AS fixed_count,
          (SELECT COUNT(*) FROM fixed_dues WHERE customer_id = $1) + (SELECT COUNT(*) FROM shared_due_allocations WHERE chit_category = 'FIXED' AND customer_id = $1) AS fixed_due_count,
          (SELECT COUNT(*) FROM bid_members WHERE customer_id = $1 OR secondary_customer_id = $1) AS bid_count,
          (SELECT COUNT(*) FROM member_dues WHERE customer_id = $1) + (SELECT COUNT(*) FROM shared_due_allocations WHERE chit_category = 'BID' AND customer_id = $1) AS member_due_count,
          (SELECT COUNT(*) FROM bid_month WHERE winner_customer_id = $1) AS bid_winner_count,
          (SELECT COUNT(*) FROM payments WHERE customer_id = $1) AS payment_count,
          (SELECT COUNT(*) FROM receipts WHERE customer_id = $1) AS receipt_count,
          (SELECT COUNT(*) FROM payouts WHERE customer_id = $1) AS payout_count,
          (SELECT COUNT(*) FROM shared_payout_allocations WHERE customer_id = $1) AS shared_payout_count`,
        [id],
        client,
      );

      const blockers: string[] = [];
      if ((deps?.fixed_count ?? 0) > 0) blockers.push(`${deps!.fixed_count} Fixed Chit membership(s)`);
      if ((deps?.fixed_due_count ?? 0) > 0) blockers.push(`${deps!.fixed_due_count} Fixed Chit installment due(s)`);
      if ((deps?.bid_count ?? 0) > 0) blockers.push(`${deps!.bid_count} Bid Chit membership(s)`);
      if ((deps?.member_due_count ?? 0) > 0) blockers.push(`${deps!.member_due_count} Bid Chit installment due(s)`);
      if ((deps?.bid_winner_count ?? 0) > 0) blockers.push(`${deps!.bid_winner_count} Bid Chit auction win record(s)`);
      if ((deps?.payment_count ?? 0) > 0) blockers.push(`${deps!.payment_count} payment record(s)`);
      if ((deps?.receipt_count ?? 0) > 0) blockers.push(`${deps!.receipt_count} receipt record(s)`);
      if ((deps?.payout_count ?? 0) + (deps?.shared_payout_count ?? 0) > 0) {
        blockers.push(`${(deps?.payout_count ?? 0) + (deps?.shared_payout_count ?? 0)} payout record(s)`);
      }

      if (blockers.length > 0) {
        return {
          errorStatus: 409,
          error: `Cannot delete ${customer.full_name} (${customer.customer_code}) because linked financial records exist: ${blockers.join(', ')}. Remove eligible memberships first or mark the customer INACTIVE/CLOSED to preserve audit history.`,
          dependencies: deps,
        };
      }

      await pgExecute(
        `DELETE FROM enrollment_idempotency_keys
         WHERE expires_at < NOW() OR response_body->'customer'->>'id' = $1`,
        [String(id)],
        client,
      );
      await pgExecute('DELETE FROM kyc_audit_logs WHERE customer_id = $1', [id], client);
      await pgExecute('DELETE FROM customer_documents WHERE customer_id = $1', [id], client);
      await pgExecute('DELETE FROM customers WHERE id = $1', [id], client);

      await recordAuditLog(
        {
          user: req.user,
          action: 'CUSTOMER_DELETED',
          entityType: 'customers',
          entityId: id,
          details: { customerCode: customer.customer_code, fullName: customer.full_name },
          ipAddress: req.ip,
        },
        client,
      );

      return { deleted: true, customer };
    });

    if ('error' in outcome) {
      res.status(outcome.errorStatus!).json({
        error: outcome.error,
        ...(outcome.dependencies ? { dependencies: outcome.dependencies } : {}),
      });
      return;
    }

    res.json({ ok: true, deletedCustomer: outcome.customer });
  },
);
