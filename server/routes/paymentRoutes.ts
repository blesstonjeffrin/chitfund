import { billingContact } from '../../shared/billing';
import { whatsappEnabled, sendReminder } from '../whatsapp';
import { whatsappNumber, type ReminderDue } from '../../shared/reminders';
import { businessNow } from '../../shared/businessDate';
import {
  computeCombinedFifoAllocations,
  computeCumulativeMonthlyStatement,
  type CombinedAllocatableDueInput,
  type CumulativeDueInput,
  type CumulativePaymentRecordInput,
} from '../../shared/cumulativeMonthlyStatement';
import { Router } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import {
  nextPgSequenceId,
  pgQuery,
  pgQueryOne,
  runPgTransaction,
  toJsonString,
} from '../db/postgres';
import {
  getActorUserId,
  recordAuditLog,
  requireAuth,
  requirePermission,
  type AuthenticatedRequest,
} from '../security/auth';

export const paymentRouter = Router();

paymentRouter.get('/', requireAuth, requirePermission('payments.view'), async (req, res) => {
  const search = String(req.query.search || '').trim().toLowerCase();
  const status = String(req.query.status || '').trim().toUpperCase();
  const method = String(req.query.method || '').trim().toUpperCase();
  const category = String(req.query.category || '').trim().toUpperCase();

  let where = 'WHERE 1=1';
  const params: (string | number)[] = [];

  if (search) {
    params.push(`%${search}%`);
    const pIdx = params.length;
    where += ` AND (LOWER(p.payment_code) LIKE $${pIdx} OR LOWER(c.full_name) LIKE $${pIdx} OR LOWER(COALESCE(fc.slot_holder_name, bm.slot_holder_name, '')) LIKE $${pIdx} OR LOWER(c.customer_code) LIKE $${pIdx} OR LOWER(COALESCE(p.transaction_ref,'')) LIKE $${pIdx})`;
  }
  if (status && status !== 'ALL') {
    params.push(status);
    where += ` AND p.payment_status = $${params.length}`;
  }
  if (method && method !== 'ALL') {
    params.push(method);
    where += ` AND p.payment_method = $${params.length}`;
  }
  if (category && category !== 'ALL') {
    params.push(category);
    where += ` AND p.chit_category = $${params.length}`;
  }

  const payments = await pgQuery(
    `SELECT p.*, COALESCE(sda.slot_holder_name, CASE WHEN p.shared_due_allocation_id IS NULL THEN COALESCE(fc.slot_holder_name, bm.slot_holder_name) END, c.full_name) as customer_name,
            COALESCE(sda.slot_holder_name, CASE WHEN p.shared_due_allocation_id IS NULL THEN COALESCE(fc.slot_holder_name, bm.slot_holder_name) END) as slot_holder_name, c.customer_code, c.mobile as customer_mobile,
            COALESCE(fc.is_shared, bm.is_shared, FALSE) as is_shared,
            sda.share_pct,
            sda.allocated_paise as holder_share_paise,
            r.id as receipt_id, r.receipt_number,
            COALESCE(fg.group_name, bg.group_name) as group_name,
            u.full_name as recorded_by_name
     FROM payments p
     JOIN customers c ON c.id = p.customer_id
     LEFT JOIN receipts r ON r.payment_id = p.id
     LEFT JOIN shared_due_allocations sda ON sda.id = p.shared_due_allocation_id
     LEFT JOIN fixed_customers fc ON fc.id = p.fixed_customer_id
     LEFT JOIN fixed_groups fg ON fg.id = fc.group_id
     LEFT JOIN bid_members bm ON bm.id = p.bid_member_id
     LEFT JOIN bid_group bg ON bg.id = bm.bid_group_id
     LEFT JOIN users u ON u.id = p.recorded_by
     ${where}
     ORDER BY p.payment_date DESC, p.id DESC`,
    params,
  );

  res.json({ payments });
});

paymentRouter.get('/dues/open', requireAuth, requirePermission('payments.view'), async (req, res) => {
  const customerId = req.query.customerId ? Number(req.query.customerId) : null;
  const category = String(req.query.category || 'ALL').toUpperCase();

  const fixedRows =
    category === 'BID'
      ? []
      : await pgQuery(
          `SELECT 'FIXED' as chit_category, fd.id as due_id, fd.fixed_customer_id as membership_id,
                  fc.membership_code, fg.group_name, fc.series_code, fd.month_number, fd.due_date,
                  FALSE as is_shared, 100::smallint as share_pct, NULL::bigint as shared_due_allocation_id,
                  fd.installment_paise as shared_total_paise,
                  fd.installment_paise, fd.amount_paid_paise,
                  (fd.installment_paise - fd.amount_paid_paise) as balance_paise, fd.status,
                  EXISTS (SELECT 1 FROM payments p WHERE p.fixed_due_id = fd.id AND p.payment_status = 'PENDING_VERIFICATION') AS awaiting_verification,
                  c.id as customer_id, COALESCE(fc.slot_holder_name, c.full_name) as customer_name, fc.slot_holder_name, c.customer_code, c.mobile as customer_mobile
           FROM fixed_dues fd
           JOIN fixed_customers fc ON fc.id = fd.fixed_customer_id
           JOIN fixed_groups fg ON fg.id = fc.group_id
           JOIN customers c ON c.id = fd.customer_id
           WHERE fc.is_shared = FALSE
             AND fd.status IN ('PENDING', 'PARTIALLY_PAID', 'OVERDUE')
             ${customerId ? 'AND fd.customer_id = $1' : ''}
           UNION ALL
           SELECT 'FIXED' as chit_category, fd.id as due_id, fd.fixed_customer_id as membership_id,
                  fc.membership_code, fg.group_name, fc.series_code, fd.month_number, fd.due_date,
                  TRUE as is_shared, sda.share_pct, sda.id as shared_due_allocation_id,
                  fd.installment_paise as shared_total_paise,
                  sda.allocated_paise as installment_paise, sda.amount_paid_paise,
                  LEAST(fd.installment_paise - fd.amount_paid_paise, GREATEST(0, sda.allocated_paise - sda.amount_paid_paise)) as balance_paise,
                  sda.status,
                  EXISTS (SELECT 1 FROM payments p WHERE p.shared_due_allocation_id = sda.id AND p.payment_status = 'PENDING_VERIFICATION') AS awaiting_verification,
                  c.id as customer_id, COALESCE(sda.slot_holder_name, c.full_name) as customer_name, sda.slot_holder_name, c.customer_code, c.mobile as customer_mobile
           FROM fixed_dues fd
           JOIN fixed_customers fc ON fc.id = fd.fixed_customer_id
           JOIN fixed_groups fg ON fg.id = fc.group_id
           JOIN shared_due_allocations sda ON sda.fixed_due_id = fd.id
           JOIN customers c ON c.id = sda.customer_id
           WHERE fc.is_shared = TRUE
             AND (fd.installment_paise - fd.amount_paid_paise) > 0
             AND LEAST(fd.installment_paise - fd.amount_paid_paise, GREATEST(0, sda.allocated_paise - sda.amount_paid_paise)) > 0
             ${customerId ? 'AND sda.customer_id = $1' : ''}
           ORDER BY due_date ASC, month_number ASC`,
          customerId ? [customerId] : [],
        );

  const bidRows =
    category === 'FIXED'
      ? []
      : await pgQuery(
          `SELECT 'BID' as chit_category, md.id as due_id, md.bid_member_id as membership_id,
                  bm.membership_code, bg.group_name, bs.scheme_code as series_code, md.month_number, md.due_date,
                  FALSE as is_shared, 100::smallint as share_pct, NULL::bigint as shared_due_allocation_id,
                  md.installment_paise as shared_total_paise,
                  md.installment_paise, md.amount_paid_paise,
                  (md.installment_paise - md.amount_paid_paise) as balance_paise, md.status,
                  EXISTS (SELECT 1 FROM payments p WHERE p.member_due_id = md.id AND p.payment_status = 'PENDING_VERIFICATION') AS awaiting_verification,
                  c.id as customer_id, COALESCE(bm.slot_holder_name, c.full_name) as customer_name, bm.slot_holder_name, c.customer_code, c.mobile as customer_mobile
           FROM member_dues md
           JOIN bid_members bm ON bm.id = md.bid_member_id
           JOIN bid_group bg ON bg.id = md.bid_group_id
           JOIN bid_scheme bs ON bs.id = bg.scheme_id
           JOIN customers c ON c.id = md.customer_id
           WHERE bm.is_shared = FALSE
             AND md.status != 'PAID' AND md.installment_paise > md.amount_paid_paise
             ${customerId ? 'AND md.customer_id = $1' : ''}
           UNION ALL
           SELECT 'BID' as chit_category, md.id as due_id, md.bid_member_id as membership_id,
                  bm.membership_code, bg.group_name, bs.scheme_code as series_code, md.month_number, md.due_date,
                  TRUE as is_shared, sda.share_pct, sda.id as shared_due_allocation_id,
                  md.installment_paise as shared_total_paise,
                  sda.allocated_paise as installment_paise, sda.amount_paid_paise,
                  LEAST(md.installment_paise - md.amount_paid_paise, GREATEST(0, sda.allocated_paise - sda.amount_paid_paise)) as balance_paise,
                  sda.status,
                  EXISTS (SELECT 1 FROM payments p WHERE p.shared_due_allocation_id = sda.id AND p.payment_status = 'PENDING_VERIFICATION') AS awaiting_verification,
                  c.id as customer_id, COALESCE(sda.slot_holder_name, c.full_name) as customer_name, sda.slot_holder_name, c.customer_code, c.mobile as customer_mobile
           FROM member_dues md
           JOIN bid_members bm ON bm.id = md.bid_member_id
           JOIN bid_group bg ON bg.id = md.bid_group_id
           JOIN bid_scheme bs ON bs.id = bg.scheme_id
           JOIN shared_due_allocations sda ON sda.member_due_id = md.id
           JOIN customers c ON c.id = sda.customer_id
           WHERE bm.is_shared = TRUE
             AND (md.installment_paise - md.amount_paid_paise) > 0
             AND LEAST(md.installment_paise - md.amount_paid_paise, GREATEST(0, sda.allocated_paise - sda.amount_paid_paise)) > 0
             ${customerId ? 'AND sda.customer_id = $1' : ''}
           ORDER BY due_date ASC, month_number ASC`,
          customerId ? [customerId] : [],
        );

  res.json({
    dues: [...fixedRows, ...bidRows],
    directWhatsApp: whatsappEnabled() && !req.headers['x-dev-preview'],
  });
});

const recent = new Map<string, number>();
paymentRouter.post(
  '/reminders',
  requireAuth,
  requirePermission('payments.record'),
  async (req: AuthenticatedRequest, res) => {
    const parsed = z
      .object({
        category: z.enum(['FIXED', 'BID']),
        id: z.number().int().positive(),
        customer: z.number().int(),
        balance: z.number().int().positive(),
        mobile: z.string(),
        tamil: z.boolean(),
        consent: z.literal(true),
      })
      .safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Invalid reminder' });
    if (!whatsappEnabled() || req.headers['x-dev-preview']) {
      return res.status(403).json({ error: 'Direct sending unavailable' });
    }
    const d = parsed.data;
    const fixed = d.category === 'FIXED';
    const source = fixed
      ? 'fixed_dues d JOIN fixed_customers m ON m.id = d.fixed_customer_id JOIN fixed_groups g ON g.id = m.group_id'
      : 'member_dues d JOIN bid_group g ON g.id = d.bid_group_id';
    const row = await pgQueryOne<ReminderDue & Record<string, unknown>>(
      `SELECT c.full_name as customer_name, c.mobile as customer_mobile, g.group_name, d.month_number,
              d.due_date, (d.installment_paise - d.amount_paid_paise) as balance_paise
       FROM ${source}
       JOIN customers c ON c.id = d.customer_id
       WHERE d.id = $1 AND c.id = $2 AND d.status != 'PAID' AND NOT EXISTS (
         SELECT 1 FROM payments WHERE ${fixed ? 'fixed_due_id' : 'member_due_id'} = d.id AND payment_status = 'PENDING_VERIFICATION'
       )`,
      [d.id, d.customer],
    );
    if (!row || row.balance_paise !== d.balance || row.customer_mobile !== d.mobile || !whatsappNumber(d.mobile)) {
      return res
        .status(409)
        .json({ error: 'Check the balance, mobile and pending verification before sending.' });
    }
    const key = d.category + d.id;
    for (const [k, until] of recent) if (until < Date.now()) recent.delete(k);
    if (recent.has(key)) return res.status(429).json({ error: 'Wait a minute before sending again.' });
    recent.set(key, Date.now() + 60_000);
    try {
      await sendReminder(row, d.tamil);
    } catch {
      return res.status(502).json({ error: 'WhatsApp did not confirm the request. Check before retrying.' });
    }
    await recordAuditLog({
      user: req.user,
      action: 'WHATSAPP_REMINDER',
      entityType: fixed ? 'fixed_dues' : 'member_dues',
      entityId: d.id,
      details: { customerId: d.customer },
      ipAddress: req.ip,
    });
    res.json({ ok: true });
  },
);

async function createReceiptForPayment(
  params: {
    paymentId: number;
    customerId: number;
    chitCategory: 'FIXED' | 'BID';
    groupName: string;
    monthNumber: number;
    amountPaise: number;
    remainingOutstandingPaise: number;
    paymentMethod: string;
    transactionRef: string | null;
    issuedDate: string;
    issuedBy: number | null;
    isShared?: boolean;
    sharePct?: number | null;
    holderSharePaise?: number | null;
    sharedTotalPaise?: number | null;
    slotHolderName?: string | null;
  },
  client: PoolClient,
) {
  const settings = await pgQueryOne<{
    receipt_prefix: string;
    company_name: string;
    address: string;
    phone: string;
    email: string;
    receipt_footer_note: string;
  }>(
    'SELECT receipt_prefix, company_name, address, phone, email, receipt_footer_note FROM company_settings LIMIT 1',
    [],
    client,
  );
  const customer = await pgQueryOne<{
    customer_code: string;
    full_name: string;
    mobile: string;
    address: string;
  }>('SELECT customer_code, full_name, mobile, address FROM customers WHERE id = $1', [params.customerId], client);

  const receiptId = await nextPgSequenceId('receipts', 'id', client);
  const prefix = settings?.receipt_prefix || 'RCP';
  const year = params.issuedDate.slice(0, 4);
  const receiptNumber = `${prefix}-${year}-${String(receiptId).padStart(5, '0')}`;

  const snapshot = {
    company: settings,
    customer,
    chitCategory: params.chitCategory,
    groupName: params.groupName,
    monthNumber: params.monthNumber,
    amountPaise: params.amountPaise,
    remainingOutstandingPaise: params.remainingOutstandingPaise,
    paymentMethod: params.paymentMethod,
    transactionRef: params.transactionRef,
    issuedDate: params.issuedDate,
    isShared: Boolean(params.isShared),
    sharePct: params.sharePct ?? null,
    holderSharePaise: params.holderSharePaise ?? null,
    sharedTotalPaise: params.sharedTotalPaise ?? null,
    slotHolderName: params.slotHolderName ?? null,
  };

  const receiptRow = await pgQueryOne<Record<string, unknown>>(
    `INSERT INTO receipts (
      id, receipt_number, payment_id, customer_id, chit_category, group_name, month_number,
      amount_paise, remaining_outstanding_paise, payment_method, transaction_ref,
      issued_date, issued_by, snapshot_json
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14::jsonb)
    RETURNING *`,
    [
      receiptId,
      receiptNumber,
      params.paymentId,
      params.customerId,
      params.chitCategory,
      params.groupName,
      params.monthNumber,
      params.amountPaise,
      params.remainingOutstandingPaise,
      params.paymentMethod,
      params.transactionRef,
      params.issuedDate,
      params.issuedBy,
      JSON.stringify(snapshot),
    ],
    client,
  );

  return receiptRow
    ? { ...receiptRow, snapshot_json: toJsonString(receiptRow.snapshot_json, '{}') }
    : receiptRow;
}

paymentRouter.post(
  '/',
  requireAuth,
  requirePermission('payments.record'),
  async (req: AuthenticatedRequest, res) => {
    const schema = z.object({
      chitCategory: z.enum(['FIXED', 'BID']),
      dueId: z.number().int().positive(),
      sharedDueAllocationId: z.number().int().positive().nullable().optional(),
      payerCustomerId: z.number().int().positive().nullable().optional(),
      amountPaise: z.number().int().positive(),
      settleFixedBalance: z.boolean().optional(),
      paymentMethod: z.enum(['CASH', 'UPI', 'BANK_TRANSFER', 'CHEQUE', 'OTHER']),
      paymentStatus: z.enum(['COMPLETED', 'PENDING_VERIFICATION']).default('COMPLETED'),
      paymentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      transactionRef: z.string().max(120).optional().nullable(),
      notes: z.string().max(500).optional().nullable(),
      idempotencyKey: z.string().max(120).optional(),
    });

    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid payment payload', issues: parsed.error.issues });
      return;
    }

    const d = parsed.data;
    const trimmedRef = d.transactionRef && d.transactionRef.trim() ? d.transactionRef.trim() : null;

    try {
      const outcome = await runPgTransaction(async (client) => {
        if (d.idempotencyKey) {
          const existingIdem = await pgQueryOne<{ id: number; payment_code: string }>(
            'SELECT id, payment_code FROM payments WHERE idempotency_key = $1',
            [d.idempotencyKey],
            client,
          );
          if (existingIdem) {
            return {
              conflictError: `Duplicate submission prevented (already recorded as ${existingIdem.payment_code}).`,
            };
          }
        }

        if (trimmedRef) {
          const dupRef = await pgQueryOne<{ payment_code: string }>(
            `SELECT payment_code FROM payments WHERE transaction_ref = $1 AND payment_status != 'REVERSED'`,
            [trimmedRef],
            client,
          );
          if (dupRef) {
            return {
              conflictError: `Transaction reference "${trimmedRef}" is already linked to ${dupRef.payment_code}.`,
            };
          }
        }

        let customerId: number;
        let monthNumber: number;
        let groupName: string;
        let fixedCustomerId: number | null = null;
        let fixedDueId: number | null = null;
        let bidMemberId: number | null = null;
        let memberDueId: number | null = null;
        let sharedDueAllocationId: number | null = null;
        let receiptIsShared = false;
        let receiptSharePct: number | null = null;
        let receiptHolderSharePaise: number | null = null;
        let receiptSharedTotalPaise: number | null = null;
        let receiptSlotHolderName: string | null = null;
        let remainingAfterPaise = 0;

        if (d.chitCategory === 'FIXED') {
          const due = await pgQueryOne<{
            id: number;
            fixed_customer_id: number;
            customer_id: number;
            month_number: number;
            installment_paise: number;
            amount_paid_paise: number;
            status: string;
            group_name: string;
            is_shared: boolean;
          }>(
            `SELECT fd.*, fg.group_name, fc.is_shared
             FROM fixed_dues fd
             JOIN fixed_customers fc ON fc.id = fd.fixed_customer_id
             JOIN fixed_groups fg ON fg.id = fc.group_id
             WHERE fd.id = $1
             FOR UPDATE OF fd`,
            [d.dueId],
            client,
          );

          if (!due) throw new Error('Fixed Chit due record not found.');
          const openBalance = due.installment_paise - due.amount_paid_paise;

          let targetAlloc: {
            id: number;
            customer_id: number;
            slot_holder_name: string | null;
            share_pct: number;
            allocated_paise: number;
            amount_paid_paise: number;
          } | null = null;

          if (due.is_shared) {
            const allocs = await pgQuery<{
              id: number;
              holder_position: number;
              customer_id: number;
              slot_holder_name: string | null;
              share_pct: number;
              allocated_paise: number;
              amount_paid_paise: number;
            }>(
              `SELECT * FROM shared_due_allocations
               WHERE chit_category = 'FIXED' AND fixed_due_id = $1
               ORDER BY holder_position ASC FOR UPDATE`,
              [due.id],
              client,
            );
            targetAlloc =
              (d.sharedDueAllocationId
                ? allocs.find((a) => a.id === d.sharedDueAllocationId)
                : d.payerCustomerId
                  ? allocs.find((a) => a.customer_id === d.payerCustomerId)
                  : allocs.find((a) => a.allocated_paise > a.amount_paid_paise) || allocs[0]) ?? null;
            if (!targetAlloc) {
              throw new Error('Shared membership holder allocation not found for this Fixed Chit due.');
            }
          }

          if (d.settleFixedBalance) {
            const eligible = await pgQueryOne(
              `SELECT 1 FROM fixed_customers c JOIN fixed_groups g ON g.id = c.group_id
               WHERE c.id = $1 AND c.membership_status = 'ACTIVE' AND g.status = 'ACTIVE'
                 AND NOT EXISTS (SELECT 1 FROM payments WHERE fixed_due_id = $2 AND payment_status = 'PENDING_VERIFICATION')`,
              [due.fixed_customer_id, due.id],
              client,
            );
            const expectedSettle = targetAlloc
              ? Math.min(openBalance, Math.max(0, targetAlloc.allocated_paise - targetAlloc.amount_paid_paise))
              : openBalance;
            if (!eligible || d.amountPaise !== expectedSettle) {
              throw new Error('Payment status changed. Check the latest balance.');
            }
          }
          if (openBalance <= 0) throw new Error('This Fixed Chit month is already fully paid.');
          if (d.amountPaise > openBalance) {
            throw new Error(
              `Payment amount (₹${d.amountPaise / 100}) exceeds open balance (₹${openBalance / 100}).`,
            );
          }

          customerId = targetAlloc ? targetAlloc.customer_id : due.customer_id;
          monthNumber = due.month_number;
          groupName = due.group_name;
          fixedCustomerId = due.fixed_customer_id;
          fixedDueId = due.id;
          sharedDueAllocationId = targetAlloc?.id ?? null;
          receiptIsShared = Boolean(targetAlloc);
          receiptSharePct = targetAlloc?.share_pct ?? null;
          receiptHolderSharePaise = targetAlloc?.allocated_paise ?? null;
          receiptSharedTotalPaise = due.is_shared ? due.installment_paise : null;
          receiptSlotHolderName = targetAlloc?.slot_holder_name ?? null;

          if (d.paymentStatus === 'COMPLETED') {
            if (targetAlloc) {
              const newAllocPaid = targetAlloc.amount_paid_paise + d.amountPaise;
              const newAllocStatus = newAllocPaid >= targetAlloc.allocated_paise ? 'PAID' : 'PARTIALLY_PAID';
              await client.query(
                `UPDATE shared_due_allocations SET amount_paid_paise = $1, status = $2, updated_at = NOW() WHERE id = $3`,
                [newAllocPaid, newAllocStatus, targetAlloc.id],
              );
            }
            const newPaid = due.amount_paid_paise + d.amountPaise;
            const newStatus = newPaid >= due.installment_paise ? 'PAID' : 'PARTIALLY_PAID';
            await client.query(
              `UPDATE fixed_dues SET amount_paid_paise = $1, status = $2, updated_at = NOW() WHERE id = $3`,
              [newPaid, newStatus, due.id],
            );
          }

          if (targetAlloc) {
            const totalRemainingRow = await pgQueryOne<{ rem: number }>(
              `SELECT COALESCE(SUM(LEAST(fd.installment_paise - fd.amount_paid_paise, GREATEST(0, sda.allocated_paise - sda.amount_paid_paise))), 0) as rem
               FROM fixed_dues fd
               JOIN shared_due_allocations sda ON sda.fixed_due_id = fd.id
               WHERE fd.fixed_customer_id = $1 AND sda.customer_id = $2`,
              [due.fixed_customer_id, targetAlloc.customer_id],
              client,
            );
            remainingAfterPaise = totalRemainingRow?.rem ?? 0;
          } else {
            const totalRemainingRow = await pgQueryOne<{ rem: number }>(
              `SELECT COALESCE(SUM(installment_paise - amount_paid_paise), 0) as rem
               FROM fixed_dues WHERE fixed_customer_id = $1`,
              [due.fixed_customer_id],
              client,
            );
            remainingAfterPaise = totalRemainingRow?.rem ?? 0;
          }
        } else {
          const due = await pgQueryOne<{
            id: number;
            bid_member_id: number;
            customer_id: number;
            month_number: number;
            installment_paise: number;
            amount_paid_paise: number;
            status: string;
            group_name: string;
            is_shared: boolean;
          }>(
            `SELECT md.*, bg.group_name, bm.is_shared
             FROM member_dues md
             JOIN bid_members bm ON bm.id = md.bid_member_id
             JOIN bid_group bg ON bg.id = md.bid_group_id
             WHERE md.id = $1
             FOR UPDATE OF md`,
            [d.dueId],
            client,
          );

          if (!due) throw new Error('Bid Chit due record not found.');
          const openBalance = due.installment_paise - due.amount_paid_paise;
          if (openBalance <= 0) throw new Error('This Bid Chit month is already fully paid.');
          if (d.amountPaise > openBalance) {
            throw new Error(
              `Payment amount (₹${d.amountPaise / 100}) exceeds open balance (₹${openBalance / 100}).`,
            );
          }

          let targetAlloc: {
            id: number;
            customer_id: number;
            slot_holder_name: string | null;
            share_pct: number;
            allocated_paise: number;
            amount_paid_paise: number;
          } | null = null;

          if (due.is_shared) {
            const allocs = await pgQuery<{
              id: number;
              holder_position: number;
              customer_id: number;
              slot_holder_name: string | null;
              share_pct: number;
              allocated_paise: number;
              amount_paid_paise: number;
            }>(
              `SELECT * FROM shared_due_allocations
               WHERE chit_category = 'BID' AND member_due_id = $1
               ORDER BY holder_position ASC FOR UPDATE`,
              [due.id],
              client,
            );
            targetAlloc =
              (d.sharedDueAllocationId
                ? allocs.find((a) => a.id === d.sharedDueAllocationId)
                : d.payerCustomerId
                  ? allocs.find((a) => a.customer_id === d.payerCustomerId)
                  : allocs.find((a) => a.allocated_paise > a.amount_paid_paise) || allocs[0]) ?? null;
            if (!targetAlloc) {
              throw new Error('Shared membership holder allocation not found for this Bid Chit due.');
            }
          }

          customerId = targetAlloc ? targetAlloc.customer_id : due.customer_id;
          monthNumber = due.month_number;
          groupName = due.group_name;
          bidMemberId = due.bid_member_id;
          memberDueId = due.id;
          sharedDueAllocationId = targetAlloc?.id ?? null;
          receiptIsShared = Boolean(targetAlloc);
          receiptSharePct = targetAlloc?.share_pct ?? null;
          receiptHolderSharePaise = targetAlloc?.allocated_paise ?? null;
          receiptSharedTotalPaise = due.is_shared ? due.installment_paise : null;
          receiptSlotHolderName = targetAlloc?.slot_holder_name ?? null;

          if (d.paymentStatus === 'COMPLETED') {
            if (targetAlloc) {
              const newAllocPaid = targetAlloc.amount_paid_paise + d.amountPaise;
              const newAllocStatus = newAllocPaid >= targetAlloc.allocated_paise ? 'PAID' : 'PARTIALLY_PAID';
              await client.query(
                `UPDATE shared_due_allocations SET amount_paid_paise = $1, status = $2, updated_at = NOW() WHERE id = $3`,
                [newAllocPaid, newAllocStatus, targetAlloc.id],
              );
            }
            const newPaid = due.amount_paid_paise + d.amountPaise;
            const newStatus = newPaid >= due.installment_paise ? 'PAID' : 'PARTIALLY_PAID';
            await client.query(
              `UPDATE member_dues SET amount_paid_paise = $1, status = $2, updated_at = NOW() WHERE id = $3`,
              [newPaid, newStatus, due.id],
            );
          }

          if (targetAlloc) {
            const totalRemainingRow = await pgQueryOne<{ rem: number }>(
              `SELECT COALESCE(SUM(LEAST(md.installment_paise - md.amount_paid_paise, GREATEST(0, sda.allocated_paise - sda.amount_paid_paise))), 0) as rem
               FROM member_dues md
               JOIN shared_due_allocations sda ON sda.member_due_id = md.id
               WHERE md.bid_member_id = $1 AND sda.customer_id = $2`,
              [due.bid_member_id, targetAlloc.customer_id],
              client,
            );
            remainingAfterPaise = totalRemainingRow?.rem ?? 0;
          } else {
            const totalRemainingRow = await pgQueryOne<{ rem: number }>(
              `SELECT COALESCE(SUM(installment_paise - amount_paid_paise), 0) as rem
               FROM member_dues WHERE bid_member_id = $1`,
              [due.bid_member_id],
              client,
            );
            remainingAfterPaise = totalRemainingRow?.rem ?? 0;
          }
        }

        const paymentId = await nextPgSequenceId('payments', 'id', client);
        const paymentCode = `PAY-${String(paymentId).padStart(5, '0')}`;

        const paymentRow = await pgQueryOne(
          `INSERT INTO payments (
            id, payment_code, idempotency_key, customer_id, chit_category,
            fixed_customer_id, fixed_due_id, bid_member_id, member_due_id, shared_due_allocation_id,
            month_number, amount_paise, payment_method, payment_status,
            payment_date, transaction_ref, notes, recorded_by, verified_by
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19)
          RETURNING *`,
          [
            paymentId,
            paymentCode,
            d.idempotencyKey || null,
            customerId,
            d.chitCategory,
            fixedCustomerId,
            fixedDueId,
            bidMemberId,
            memberDueId,
            sharedDueAllocationId,
            monthNumber,
            d.amountPaise,
            d.paymentMethod,
            d.paymentStatus,
            d.paymentDate,
            trimmedRef,
            d.notes ? d.notes.trim() : null,
            getActorUserId(req.user),
            d.paymentStatus === 'COMPLETED' ? getActorUserId(req.user) : null,
          ],
          client,
        );

        let receipt: unknown = null;
        if (d.paymentStatus === 'COMPLETED') {
          receipt = await createReceiptForPayment(
            {
              paymentId,
              customerId,
              chitCategory: d.chitCategory,
              groupName,
              monthNumber,
              amountPaise: d.amountPaise,
              remainingOutstandingPaise: remainingAfterPaise,
              paymentMethod: d.paymentMethod,
              transactionRef: trimmedRef,
              issuedDate: d.paymentDate,
              issuedBy: getActorUserId(req.user),
              isShared: receiptIsShared,
              sharePct: receiptSharePct,
              holderSharePaise: receiptHolderSharePaise,
              sharedTotalPaise: receiptSharedTotalPaise,
              slotHolderName: receiptSlotHolderName,
            },
            client,
          );

          const customerRow = await pgQueryOne<{ full_name: string }>(
            'SELECT full_name FROM customers WHERE id = $1',
            [customerId],
            client,
          );

          await client.query(
            `INSERT INTO notifications (type, title, message, severity, related_entity_type, related_entity_id)
             VALUES ('PAYMENT_CONFIRMATION', $1, $2, 'SUCCESS', 'payments', $3)`,
            [
              `Payment Received (${paymentCode})`,
              `${customerRow?.full_name || 'Customer'} paid ₹${(d.amountPaise / 100).toLocaleString('en-IN')} for ${groupName} (Month ${monthNumber}).`,
              paymentId,
            ],
          );
        }

        await recordAuditLog(
          {
            user: req.user,
            action: 'PAYMENT_RECORDED',
            entityType: 'payments',
            entityId: paymentId,
            details: {
              chitCategory: d.chitCategory,
              dueId: d.dueId,
              amountPaise: d.amountPaise,
              paymentMethod: d.paymentMethod,
              paymentStatus: d.paymentStatus,
            },
            ipAddress: req.ip,
          },
          client,
        );

        return { payment: paymentRow, receipt };
      });

      if ('conflictError' in outcome && outcome.conflictError) {
        res.status(409).json({ error: outcome.conflictError });
        return;
      }

      res.status(201).json({ payment: outcome.payment, receipt: outcome.receipt });
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code === '23505') {
        res.status(409).json({ error: 'Duplicate payment or transaction reference prevented.' });
        return;
      }
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to record payment' });
    }
  },
);

paymentRouter.patch(
  '/:id/verify',
  requireAuth,
  requirePermission('payments.verify'),
  async (req: AuthenticatedRequest, res) => {
    const paymentId = Number(req.params.id);

    try {
      const outcome = await runPgTransaction(async (client) => {
        const payment = await pgQueryOne<{
          id: number;
          customer_id: number;
          chit_category: 'FIXED' | 'BID';
          fixed_customer_id: number | null;
          fixed_due_id: number | null;
          bid_member_id: number | null;
          member_due_id: number | null;
          shared_due_allocation_id: number | null;
          month_number: number;
          amount_paise: number;
          payment_method: string;
          payment_status: string;
          payment_date: string;
          transaction_ref: string | null;
        }>('SELECT * FROM payments WHERE id = $1 FOR UPDATE', [paymentId], client);

        if (!payment) {
          return { errorStatus: 404, error: 'Payment not found' };
        }
        if (payment.payment_status !== 'PENDING_VERIFICATION') {
          return { errorStatus: 400, error: 'Only pending-verification payments can be verified.' };
        }

        let groupName = '';
        let remainingAfterPaise = 0;
        let receiptIsShared = false;
        let receiptSharePct: number | null = null;
        let receiptHolderSharePaise: number | null = null;
        let receiptSharedTotalPaise: number | null = null;
        let receiptSlotHolderName: string | null = null;

        if (payment.chit_category === 'FIXED' && payment.fixed_due_id) {
          const due = await pgQueryOne<{
            id: number;
            fixed_customer_id: number;
            installment_paise: number;
            amount_paid_paise: number;
            group_name: string;
          }>(
            `SELECT fd.*, fg.group_name FROM fixed_dues fd
             JOIN fixed_customers fc ON fc.id = fd.fixed_customer_id
             JOIN fixed_groups fg ON fg.id = fc.group_id
             WHERE fd.id = $1 FOR UPDATE OF fd`,
            [payment.fixed_due_id],
            client,
          );
          if (!due) throw new Error('Fixed Chit due record not found.');
          const openBal = due.installment_paise - due.amount_paid_paise;
          if (payment.amount_paise > openBal) {
            throw new Error('Payment exceeds remaining open balance on this due.');
          }
          if (payment.shared_due_allocation_id) {
            const alloc = await pgQueryOne<{
              id: number;
              amount_paid_paise: number;
              allocated_paise: number;
              share_pct: number;
              slot_holder_name: string | null;
            }>(
              'SELECT * FROM shared_due_allocations WHERE id = $1 FOR UPDATE',
              [payment.shared_due_allocation_id],
              client,
            );
            if (alloc) {
              const nextAllocPaid = alloc.amount_paid_paise + payment.amount_paise;
              await client.query(
                `UPDATE shared_due_allocations SET amount_paid_paise = $1, status = $2, updated_at = NOW() WHERE id = $3`,
                [nextAllocPaid, nextAllocPaid >= alloc.allocated_paise ? 'PAID' : 'PARTIALLY_PAID', alloc.id],
              );
              receiptIsShared = true;
              receiptSharePct = alloc.share_pct;
              receiptHolderSharePaise = alloc.allocated_paise;
              receiptSharedTotalPaise = due.installment_paise;
              receiptSlotHolderName = alloc.slot_holder_name;
            }
          }
          const newPaid = due.amount_paid_paise + payment.amount_paise;
          await client.query(
            `UPDATE fixed_dues SET amount_paid_paise = $1, status = $2, updated_at = NOW() WHERE id = $3`,
            [newPaid, newPaid >= due.installment_paise ? 'PAID' : 'PARTIALLY_PAID', due.id],
          );
          groupName = due.group_name;
          if (payment.shared_due_allocation_id) {
            const remRow = await pgQueryOne<{ rem: number }>(
              `SELECT COALESCE(SUM(LEAST(fd.installment_paise - fd.amount_paid_paise, GREATEST(0, sda.allocated_paise - sda.amount_paid_paise))), 0) as rem
               FROM fixed_dues fd JOIN shared_due_allocations sda ON sda.fixed_due_id = fd.id
               WHERE fd.fixed_customer_id = $1 AND sda.customer_id = $2`,
              [due.fixed_customer_id, payment.customer_id],
              client,
            );
            remainingAfterPaise = remRow?.rem ?? 0;
          } else {
            const remRow = await pgQueryOne<{ rem: number }>(
              `SELECT COALESCE(SUM(installment_paise - amount_paid_paise), 0) as rem FROM fixed_dues WHERE fixed_customer_id = $1`,
              [due.fixed_customer_id],
              client,
            );
            remainingAfterPaise = remRow?.rem ?? 0;
          }
        } else if (payment.chit_category === 'BID' && payment.member_due_id) {
          const due = await pgQueryOne<{
            id: number;
            bid_member_id: number;
            installment_paise: number;
            amount_paid_paise: number;
            group_name: string;
          }>(
            `SELECT md.*, bg.group_name FROM member_dues md
             JOIN bid_group bg ON bg.id = md.bid_group_id
             WHERE md.id = $1 FOR UPDATE OF md`,
            [payment.member_due_id],
            client,
          );
          if (!due) throw new Error('Bid Chit due record not found.');
          const openBal = due.installment_paise - due.amount_paid_paise;
          if (payment.amount_paise > openBal) {
            throw new Error('Payment exceeds remaining open balance on this due.');
          }
          if (payment.shared_due_allocation_id) {
            const alloc = await pgQueryOne<{
              id: number;
              amount_paid_paise: number;
              allocated_paise: number;
              share_pct: number;
              slot_holder_name: string | null;
            }>(
              'SELECT * FROM shared_due_allocations WHERE id = $1 FOR UPDATE',
              [payment.shared_due_allocation_id],
              client,
            );
            if (alloc) {
              const nextAllocPaid = alloc.amount_paid_paise + payment.amount_paise;
              await client.query(
                `UPDATE shared_due_allocations SET amount_paid_paise = $1, status = $2, updated_at = NOW() WHERE id = $3`,
                [nextAllocPaid, nextAllocPaid >= alloc.allocated_paise ? 'PAID' : 'PARTIALLY_PAID', alloc.id],
              );
              receiptIsShared = true;
              receiptSharePct = alloc.share_pct;
              receiptHolderSharePaise = alloc.allocated_paise;
              receiptSharedTotalPaise = due.installment_paise;
              receiptSlotHolderName = alloc.slot_holder_name;
            }
          }
          const newPaid = due.amount_paid_paise + payment.amount_paise;
          await client.query(
            `UPDATE member_dues SET amount_paid_paise = $1, status = $2, updated_at = NOW() WHERE id = $3`,
            [newPaid, newPaid >= due.installment_paise ? 'PAID' : 'PARTIALLY_PAID', due.id],
          );
          groupName = due.group_name;
          if (payment.shared_due_allocation_id) {
            const remRow = await pgQueryOne<{ rem: number }>(
              `SELECT COALESCE(SUM(LEAST(md.installment_paise - md.amount_paid_paise, GREATEST(0, sda.allocated_paise - sda.amount_paid_paise))), 0) as rem
               FROM member_dues md JOIN shared_due_allocations sda ON sda.member_due_id = md.id
               WHERE md.bid_member_id = $1 AND sda.customer_id = $2`,
              [due.bid_member_id, payment.customer_id],
              client,
            );
            remainingAfterPaise = remRow?.rem ?? 0;
          } else {
            const remRow = await pgQueryOne<{ rem: number }>(
              `SELECT COALESCE(SUM(installment_paise - amount_paid_paise), 0) as rem FROM member_dues WHERE bid_member_id = $1`,
              [due.bid_member_id],
              client,
            );
            remainingAfterPaise = remRow?.rem ?? 0;
          }
        }

        await client.query(
          `UPDATE payments SET payment_status = 'COMPLETED', verified_by = $1, updated_at = NOW() WHERE id = $2`,
          [getActorUserId(req.user), payment.id],
        );

        const receipt = await createReceiptForPayment(
          {
            paymentId: payment.id,
            customerId: payment.customer_id,
            chitCategory: payment.chit_category,
            groupName,
            monthNumber: payment.month_number,
            amountPaise: payment.amount_paise,
            remainingOutstandingPaise: remainingAfterPaise,
            paymentMethod: payment.payment_method,
            transactionRef: payment.transaction_ref,
            issuedDate: payment.payment_date,
            issuedBy: getActorUserId(req.user),
            isShared: receiptIsShared,
            sharePct: receiptSharePct,
            holderSharePaise: receiptHolderSharePaise,
            sharedTotalPaise: receiptSharedTotalPaise,
            slotHolderName: receiptSlotHolderName,
          },
          client,
        );

        await recordAuditLog(
          {
            user: req.user,
            action: 'PAYMENT_VERIFIED',
            entityType: 'payments',
            entityId: paymentId,
            ipAddress: req.ip,
          },
          client,
        );

        return { receipt };
      });

      if ('error' in outcome) {
        res.status(outcome.errorStatus!).json({ error: outcome.error });
        return;
      }

      res.json({ ok: true, receipt: outcome.receipt });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Verification failed' });
    }
  },
);

paymentRouter.post(
  '/:id/reverse',
  requireAuth,
  requirePermission('payments.reverse'),
  async (req: AuthenticatedRequest, res) => {
    const paymentId = Number(req.params.id);
    const schema = z.object({ reason: z.string().min(5).max(500) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Reversal reason (minimum 5 characters) is required.' });
      return;
    }

    const outcome = await runPgTransaction(async (client) => {
      const payment = await pgQueryOne<{
        id: number;
        chit_category: 'FIXED' | 'BID';
        fixed_due_id: number | null;
        member_due_id: number | null;
        shared_due_allocation_id: number | null;
        amount_paise: number;
        payment_status: string;
      }>('SELECT * FROM payments WHERE id = $1 FOR UPDATE', [paymentId], client);

      if (!payment) {
        return { errorStatus: 404, error: 'Payment not found' };
      }
      if (payment.payment_status === 'REVERSED') {
        return { errorStatus: 400, error: 'Payment has already been reversed.' };
      }

      if (payment.payment_status === 'COMPLETED') {
        if (payment.shared_due_allocation_id) {
          const alloc = await pgQueryOne<{ amount_paid_paise: number; allocated_paise: number }>(
            'SELECT amount_paid_paise, allocated_paise FROM shared_due_allocations WHERE id = $1 FOR UPDATE',
            [payment.shared_due_allocation_id],
            client,
          );
          const restoredAllocPaid = Math.max(0, (alloc?.amount_paid_paise ?? 0) - payment.amount_paise);
          await client.query(
            `UPDATE shared_due_allocations SET amount_paid_paise = $1, status = $2, updated_at = NOW() WHERE id = $3`,
            [
              restoredAllocPaid,
              alloc && restoredAllocPaid >= alloc.allocated_paise
                ? 'PAID'
                : restoredAllocPaid > 0
                  ? 'PARTIALLY_PAID'
                  : 'PENDING',
              payment.shared_due_allocation_id,
            ],
          );
        }
        if (payment.chit_category === 'FIXED' && payment.fixed_due_id) {
          const due = await pgQueryOne<{ amount_paid_paise: number }>(
            'SELECT amount_paid_paise FROM fixed_dues WHERE id = $1 FOR UPDATE',
            [payment.fixed_due_id],
            client,
          );
          const restoredPaid = Math.max(0, (due?.amount_paid_paise ?? 0) - payment.amount_paise);
          await client.query(
            `UPDATE fixed_dues SET amount_paid_paise = $1, status = $2, updated_at = NOW() WHERE id = $3`,
            [restoredPaid, restoredPaid > 0 ? 'PARTIALLY_PAID' : 'PENDING', payment.fixed_due_id],
          );
        } else if (payment.chit_category === 'BID' && payment.member_due_id) {
          const due = await pgQueryOne<{ amount_paid_paise: number }>(
            'SELECT amount_paid_paise FROM member_dues WHERE id = $1 FOR UPDATE',
            [payment.member_due_id],
            client,
          );
          const restoredPaid = Math.max(0, (due?.amount_paid_paise ?? 0) - payment.amount_paise);
          await client.query(
            `UPDATE member_dues SET amount_paid_paise = $1, status = $2, updated_at = NOW() WHERE id = $3`,
            [restoredPaid, restoredPaid > 0 ? 'PARTIALLY_PAID' : 'PENDING', payment.member_due_id],
          );
        }
      }

      await client.query(
        `UPDATE payments SET payment_status = 'REVERSED', reversal_reason = $1, updated_at = NOW() WHERE id = $2`,
        [parsed.data.reason.trim(), payment.id],
      );

      await recordAuditLog(
        {
          user: req.user,
          action: 'PAYMENT_REVERSED',
          entityType: 'payments',
          entityId: paymentId,
          details: { reason: parsed.data.reason.trim(), amountPaise: payment.amount_paise },
          ipAddress: req.ip,
        },
        client,
      );

      return { ok: true };
    });

    if ('error' in outcome) {
      res.status(outcome.errorStatus!).json({ error: outcome.error });
      return;
    }

    res.json({ ok: true });
  },
);

paymentRouter.get('/receipts', requireAuth, requirePermission('receipts.view'), async (req, res) => {
  const search = String(req.query.search || '').trim().toLowerCase();
  let where = 'WHERE 1=1';
  const params: string[] = [];

  if (search) {
    params.push(`%${search}%`);
    where += ` AND (LOWER(r.receipt_number) LIKE $1 OR LOWER(c.full_name) LIKE $1 OR LOWER(c.customer_code) LIKE $1 OR LOWER(r.group_name) LIKE $1)`;
  }

  const receipts = (
    await pgQuery<Record<string, unknown>>(
      `SELECT r.*, COALESCE(sda.slot_holder_name, CASE WHEN p.shared_due_allocation_id IS NULL THEN COALESCE(fc.slot_holder_name, bm.slot_holder_name) END, c.full_name) as customer_name,
              c.customer_code, c.mobile as customer_mobile,
              p.payment_code, p.payment_status, p.shared_due_allocation_id,
              COALESCE(fc.is_shared, bm.is_shared, FALSE) as is_shared,
              sda.share_pct, sda.allocated_paise as holder_share_paise
       FROM receipts r
       JOIN customers c ON c.id = r.customer_id
       JOIN payments p ON p.id = r.payment_id
       LEFT JOIN shared_due_allocations sda ON sda.id = p.shared_due_allocation_id
       LEFT JOIN fixed_customers fc ON fc.id = p.fixed_customer_id
       LEFT JOIN bid_members bm ON bm.id = p.bid_member_id
       ${where}
       ORDER BY r.id DESC`,
      params,
    )
  ).map((row) => ({
    ...row,
    snapshot_json: toJsonString(row.snapshot_json, '{}'),
  }));

  res.json({ receipts });
});

async function statement(category: string, memberId: number, month: number) {
  const fixed = category === 'FIXED';
  const key = fixed ? 'fixed_customer_id' : 'bid_member_id';
  const dues = await pgQuery<{ month_number: number; due_date: string; balance: number }>(
    `SELECT month_number, due_date::text AS due_date, (installment_paise - amount_paid_paise) AS balance
     FROM ${fixed ? 'fixed_dues' : 'member_dues'} WHERE ${key} = $1 AND month_number <= $2`,
    [memberId, month],
  );
  const rows = await pgQuery<{ month_number: number } & Record<string, unknown>>(
    `SELECT p.month_number, r.receipt_number, p.payment_date, p.payment_method,
            p.amount_paise, p.payment_status
     FROM payments p
     JOIN receipts r ON r.payment_id = p.id
     WHERE p.${key} = $1 AND p.chit_category = $2 AND p.month_number <= $3
     ORDER BY p.month_number, p.payment_date, r.id`,
    [memberId, category, month],
  );
  const history: { month_number: number; due_date?: string; payment_status?: string; amount_paise?: number }[] = [];
  for (let n = 1; n <= month; n++) {
    const payments = rows.filter((r) => r.month_number === n);
    history.push(...payments);
    const due = dues.find((d) => d.month_number === n);
    if (due && due.balance > 0) {
      history.push({
        month_number: n,
        due_date: due.due_date,
        payment_status: 'UNPAID',
        amount_paise: due.balance,
      });
    } else if (!payments.length) {
      history.push({ month_number: n, payment_status: due ? 'PAID' : 'NOT_BILLED' });
    }
  }
  const company = await pgQueryOne<{ email?: string } & Record<string, unknown>>(
    'SELECT * FROM company_settings LIMIT 1',
  );
  return {
    company: {
      ...company,
      client_confirmations_json: toJsonString(company?.client_confirmations_json, '{}'),
      company_name: billingContact.name,
      email: company?.email === 'accounts@chitflow.in' ? '' : company?.email,
    },
    history,
  };
}

async function loadCustomerMonthSlots(customerId: number, yearMonth: string) {
  return pgQuery<{
    chit_category: 'FIXED' | 'BID';
    due_id: number;
    membership_id: number;
    membership_code: string;
    slot_holder_name: string;
    group_name: string;
    group_start_date: string;
    chit_value_paise: number;
    month_number: number;
    due_date: string;
    withdrawal_month: number | null;
    payout_status: string;
    applied_bid_paise: number;
    is_shared: boolean;
    share_pct: number;
    shared_total_paise: number;
    installment_paise: number;
    amount_paid_paise: number;
    balance_paise: number;
  }>(
    `SELECT 'FIXED' AS chit_category, fd.id AS due_id, fc.id AS membership_id, fc.membership_code,
            COALESCE(fc.slot_holder_name, c.full_name) AS slot_holder_name,
            fg.group_name, fg.start_date::text AS group_start_date, fs.chit_value_paise,
            fd.month_number, fd.due_date::text AS due_date, fc.withdrawal_month,
            fc.payout_status, 0::bigint AS applied_bid_paise,
            FALSE AS is_shared, 100::smallint AS share_pct, fd.installment_paise AS shared_total_paise,
            fd.installment_paise, fd.amount_paid_paise,
            (fd.installment_paise - fd.amount_paid_paise) AS balance_paise
     FROM fixed_dues fd
     JOIN fixed_customers fc ON fc.id = fd.fixed_customer_id
     JOIN customers c ON c.id = fc.customer_id
     JOIN fixed_groups fg ON fg.id = fc.group_id
     JOIN fixed_series fs ON fs.series_code = fc.series_code
     WHERE fc.is_shared = FALSE AND fd.customer_id = $1 AND TO_CHAR(fd.due_date, 'YYYY-MM') = $2
       AND fc.membership_status != 'CANCELLED'
     UNION ALL
     SELECT 'FIXED' AS chit_category, fd.id AS due_id, fc.id AS membership_id, fc.membership_code,
            COALESCE(sda.slot_holder_name, c.full_name) AS slot_holder_name,
            fg.group_name, fg.start_date::text AS group_start_date, fs.chit_value_paise,
            fd.month_number, fd.due_date::text AS due_date, fc.withdrawal_month,
            fc.payout_status, 0::bigint AS applied_bid_paise,
            TRUE AS is_shared, sda.share_pct, fd.installment_paise AS shared_total_paise,
            sda.allocated_paise AS installment_paise, sda.amount_paid_paise,
            LEAST(fd.installment_paise - fd.amount_paid_paise, GREATEST(0, sda.allocated_paise - sda.amount_paid_paise)) AS balance_paise
     FROM fixed_dues fd
     JOIN fixed_customers fc ON fc.id = fd.fixed_customer_id
     JOIN shared_due_allocations sda ON sda.fixed_due_id = fd.id
     JOIN customers c ON c.id = sda.customer_id
     JOIN fixed_groups fg ON fg.id = fc.group_id
     JOIN fixed_series fs ON fs.series_code = fc.series_code
     WHERE fc.is_shared = TRUE AND sda.customer_id = $1 AND TO_CHAR(fd.due_date, 'YYYY-MM') = $2
       AND fc.membership_status != 'CANCELLED'
     UNION ALL
     SELECT 'BID' AS chit_category, md.id AS due_id, bm.id AS membership_id, bm.membership_code,
            COALESCE(bm.slot_holder_name, c.full_name) AS slot_holder_name,
            bg.group_name, bg.start_date::text AS group_start_date, bs.chit_value_paise,
            md.month_number, md.due_date::text AS due_date, bm.won_month AS withdrawal_month,
            CASE WHEN bm.has_won THEN 'PAID' ELSE 'PENDING' END AS payout_status,
            COALESCE(bmo.applied_bid_paise, 0) AS applied_bid_paise,
            FALSE AS is_shared, 100::smallint AS share_pct, md.installment_paise AS shared_total_paise,
            md.installment_paise, md.amount_paid_paise,
            (md.installment_paise - md.amount_paid_paise) AS balance_paise
     FROM member_dues md
     JOIN bid_members bm ON bm.id = md.bid_member_id
     JOIN customers c ON c.id = bm.customer_id
     JOIN bid_group bg ON bg.id = bm.bid_group_id
     JOIN bid_scheme bs ON bs.id = bg.scheme_id
     JOIN bid_month bmo ON bmo.id = md.bid_month_id
     WHERE bm.is_shared = FALSE AND md.customer_id = $1 AND TO_CHAR(md.due_date, 'YYYY-MM') = $2
       AND bm.status != 'REMOVED'
     UNION ALL
     SELECT 'BID' AS chit_category, md.id AS due_id, bm.id AS membership_id, bm.membership_code,
            COALESCE(sda.slot_holder_name, c.full_name) AS slot_holder_name,
            bg.group_name, bg.start_date::text AS group_start_date, bs.chit_value_paise,
            md.month_number, md.due_date::text AS due_date, bm.won_month AS withdrawal_month,
            CASE WHEN bm.has_won THEN 'PAID' ELSE 'PENDING' END AS payout_status,
            COALESCE(bmo.applied_bid_paise, 0) AS applied_bid_paise,
            TRUE AS is_shared, sda.share_pct, md.installment_paise AS shared_total_paise,
            sda.allocated_paise AS installment_paise, sda.amount_paid_paise,
            LEAST(md.installment_paise - md.amount_paid_paise, GREATEST(0, sda.allocated_paise - sda.amount_paid_paise)) AS balance_paise
     FROM member_dues md
     JOIN bid_members bm ON bm.id = md.bid_member_id
     JOIN shared_due_allocations sda ON sda.member_due_id = md.id
     JOIN customers c ON c.id = sda.customer_id
     JOIN bid_group bg ON bg.id = bm.bid_group_id
     JOIN bid_scheme bs ON bs.id = bg.scheme_id
     JOIN bid_month bmo ON bmo.id = md.bid_month_id
     WHERE bm.is_shared = TRUE AND sda.customer_id = $1 AND TO_CHAR(md.due_date, 'YYYY-MM') = $2
       AND bm.status != 'REMOVED'
     ORDER BY group_name ASC, membership_id ASC`,
    [customerId, yearMonth],
  );
}

paymentRouter.get('/bills/:category/:id', requireAuth, requirePermission('receipts.view'), async (req, res) => {
  const { category, id } = req.params;
  if (!['FIXED', 'BID'].includes(String(category)) || !Number.isSafeInteger(Number(id))) {
    res.status(400).json({ error: 'Invalid installment' });
    return;
  }
  const fixed = category === 'FIXED';
  const due = await pgQueryOne<{
    customer_id: number;
    month_number: number;
    due_date: string;
    amount_paise: number;
    membership_id: number;
    duration_months: number;
    group_start_date: string;
    chit_value_paise: number;
    withdrawal_month: number | null;
    payout_status: string;
  } & Record<string, unknown>>(
    `SELECT d.customer_id, d.month_number, d.due_date, (d.installment_paise - d.amount_paid_paise) AS amount_paise,
            d.installment_paise, d.amount_paid_paise,
            m.id AS membership_id, m.membership_code, g.group_name, g.group_code,
            g.start_date::text AS group_start_date, s.chit_value_paise,
            ${fixed ? 'COALESCE(g.duration_months, s.duration_months)' : 's.duration_months'} AS duration_months,
            ${fixed ? 'm.withdrawal_month, m.payout_status' : "m.won_month AS withdrawal_month, CASE WHEN m.has_won THEN 'PAID' ELSE 'PENDING' END AS payout_status"},
            COALESCE(m.slot_holder_name, c.full_name) AS customer_name, m.slot_holder_name, c.customer_code, c.mobile AS customer_mobile
     FROM ${
       fixed
         ? 'fixed_dues d JOIN fixed_customers m ON m.id = d.fixed_customer_id JOIN fixed_groups g ON g.id = m.group_id JOIN fixed_series s ON s.series_code = m.series_code'
         : 'member_dues d JOIN bid_members m ON m.id = d.bid_member_id JOIN bid_group g ON g.id = m.bid_group_id JOIN bid_scheme s ON s.id = g.scheme_id'
     }
     JOIN customers c ON c.id = d.customer_id WHERE d.id = $1`,
    [Number(id)],
  );
  if (!due || Number(due.amount_paise) <= 0) {
    res.status(404).json({ error: 'No unpaid balance for this installment.' });
    return;
  }
  const month = Number(due.month_number);
  const yearMonth = String(due.due_date).slice(0, 7);
  const customerMonthSlots = await loadCustomerMonthSlots(Number(due.customer_id), yearMonth);
  res.json({
    ...(await statement(String(category), Number(due.membership_id), month)),
    receipt: {
      ...due,
      chit_category: category,
      receipt_number: 'BILL-' + category + '-' + due.membership_id + '-' + month,
      issued_date: String(due.due_date).slice(0, 7) + '-01',
      payment_status: 'UNPAID',
      remaining_months: Math.max(0, Number(due.duration_months) - month),
      payment_method: '-',
      transaction_ref: null,
      customer_month_slots: customerMonthSlots,
    },
  });
});

paymentRouter.get('/receipts/:id', requireAuth, requirePermission('receipts.view'), async (req, res) => {
  const id = Number(req.params.id);
  const receipt = await pgQueryOne<
    {
      customer_id: number;
      chit_category: string;
      membership_id: number;
      month_number: number;
      due_date: string;
      snapshot_json: unknown;
    } & Record<string, unknown>
  >(
    `SELECT r.*, COALESCE(sda.slot_holder_name, CASE WHEN p.shared_due_allocation_id IS NULL THEN COALESCE(fc.slot_holder_name, bm.slot_holder_name) END, c.full_name) as customer_name,
            COALESCE(sda.slot_holder_name, CASE WHEN p.shared_due_allocation_id IS NULL THEN COALESCE(fc.slot_holder_name, bm.slot_holder_name) END) as slot_holder_name, c.customer_code, c.mobile as customer_mobile, c.address as customer_address,
            p.payment_code, p.payment_status, p.shared_due_allocation_id, COALESCE(p.fixed_customer_id, p.bid_member_id) AS membership_id,
            GREATEST(0, COALESCE(fg.duration_months, fs.duration_months, bs.duration_months) - r.month_number) AS remaining_months,
            COALESCE(fc.membership_code, bm.membership_code) as membership_code,
            COALESCE(fg.group_code, bg.group_code) as group_code,
            COALESCE(fg.start_date, bg.start_date)::text as group_start_date,
            COALESCE(fs.chit_value_paise, bs.chit_value_paise) as chit_value_paise,
            COALESCE(fc.withdrawal_month, bm.won_month) as withdrawal_month,
            COALESCE(fc.payout_status, CASE WHEN bm.has_won THEN 'PAID' ELSE 'PENDING' END) as payout_status,
            COALESCE(fc.is_shared, bm.is_shared, FALSE) as is_shared,
            sda.share_pct as share_pct,
            sda.allocated_paise as holder_share_paise,
            COALESCE(fd.installment_paise, md.installment_paise) as shared_total_paise,
            COALESCE(fd.due_date, md.due_date, r.issued_date)::text as due_date
     FROM receipts r
     JOIN customers c ON c.id = r.customer_id
     JOIN payments p ON p.id = r.payment_id
     LEFT JOIN shared_due_allocations sda ON sda.id = p.shared_due_allocation_id
     LEFT JOIN fixed_customers fc ON fc.id = p.fixed_customer_id
     LEFT JOIN fixed_groups fg ON fg.id = fc.group_id
     LEFT JOIN bid_members bm ON bm.id = p.bid_member_id
     LEFT JOIN bid_group bg ON bg.id = bm.bid_group_id
     LEFT JOIN fixed_series fs ON fs.series_code = fc.series_code
     LEFT JOIN bid_scheme bs ON bs.id = bg.scheme_id
     LEFT JOIN fixed_dues fd ON fd.id = p.fixed_due_id
     LEFT JOIN member_dues md ON md.id = p.member_due_id
     WHERE r.id = $1`,
    [id],
  );

  if (!receipt) {
    res.status(404).json({ error: 'Receipt not found' });
    return;
  }

  const yearMonth = String(receipt.due_date || receipt.issued_date || '').slice(0, 7);
  const customerMonthSlots =
    yearMonth.length === 7
      ? await loadCustomerMonthSlots(Number(receipt.customer_id), yearMonth)
      : [];

  const normalizedReceipt = {
    ...receipt,
    customer_month_slots: customerMonthSlots,
    snapshot_json: toJsonString(receipt.snapshot_json, '{}'),
  };

  res.json({
    receipt: normalizedReceipt,
    ...(await statement(String(receipt.chit_category), Number(receipt.membership_id), Number(receipt.month_number))),
  });
});

paymentRouter.get(
  '/customers/:customerId/monthly-statement',
  requireAuth,
  requirePermission('receipts.view'),
  async (req, res) => {
    const rawCustomerId = String(req.params.customerId ?? '').trim();
    const customerId = Number(rawCustomerId);
    if (!/^\d+$/.test(rawCustomerId) || !Number.isSafeInteger(customerId) || customerId <= 0) {
      res.status(400).json({ error: 'Invalid customer ID.' });
      return;
    }

    const rawMonth = req.query.month !== undefined ? String(req.query.month).trim() : '';
    const selectedMonth = rawMonth || businessNow().date.slice(0, 7);
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(selectedMonth)) {
      res.status(400).json({ error: 'Billing month must be in YYYY-MM format.' });
      return;
    }

    const snapshot = await runPgTransaction(async (client) => {
      await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');

      const customer = await pgQueryOne<{
        id: number;
        customer_code: string;
        full_name: string;
        mobile: string;
        address: string | null;
      }>(
        'SELECT id, customer_code, full_name, mobile, address FROM customers WHERE id = $1',
        [customerId],
        client,
      );
      if (!customer) return null;

      const rawCompany = await pgQueryOne<{
        company_name?: string;
        address?: string;
        phone?: string;
        email?: string;
        receipt_footer_note?: string;
      }>('SELECT company_name, address, phone, email, receipt_footer_note FROM company_settings LIMIT 1', [], client);

      const dues = await pgQuery<CumulativeDueInput>(
        `SELECT 'FIXED' AS chit_category, fd.id AS due_id, fc.id AS membership_id, fc.membership_code,
                fc.slot_holder_name, fg.group_name, fg.group_code,
                fg.start_date::text AS group_start_date, fs.chit_value_paise, COALESCE(fg.duration_months, fs.duration_months) AS duration_months,
                fc.withdrawal_month, fc.payout_status, NULL::boolean AS has_won,
                FALSE AS is_shared, 100::smallint AS share_pct, fd.installment_paise AS shared_total_paise,
                NULL::bigint AS shared_due_allocation_id, NULL::bigint AS max_collectible_paise,
                fd.month_number, fd.due_date::text AS due_date, fd.installment_paise, fd.amount_paid_paise, fd.status
         FROM fixed_dues fd
         JOIN fixed_customers fc ON fc.id = fd.fixed_customer_id
         JOIN fixed_groups fg ON fg.id = fc.group_id
         JOIN fixed_series fs ON fs.series_code = fc.series_code
         WHERE fc.is_shared = FALSE
           AND fd.customer_id = $1
           AND fc.membership_status != 'CANCELLED'
           AND TO_CHAR(fd.due_date, 'YYYY-MM') <= $2
         UNION ALL
         SELECT 'FIXED' AS chit_category, fd.id AS due_id, fc.id AS membership_id, fc.membership_code,
                sda.slot_holder_name, fg.group_name, fg.group_code,
                fg.start_date::text AS group_start_date, fs.chit_value_paise, COALESCE(fg.duration_months, fs.duration_months) AS duration_months,
                fc.withdrawal_month, fc.payout_status, NULL::boolean AS has_won,
                TRUE AS is_shared, sda.share_pct, fd.installment_paise AS shared_total_paise,
                sda.id AS shared_due_allocation_id,
                LEAST(fd.installment_paise - fd.amount_paid_paise, GREATEST(0, sda.allocated_paise - sda.amount_paid_paise)) AS max_collectible_paise,
                fd.month_number, fd.due_date::text AS due_date, sda.allocated_paise AS installment_paise, sda.amount_paid_paise, sda.status
         FROM fixed_dues fd
         JOIN fixed_customers fc ON fc.id = fd.fixed_customer_id
         JOIN shared_due_allocations sda ON sda.fixed_due_id = fd.id
         JOIN fixed_groups fg ON fg.id = fc.group_id
         JOIN fixed_series fs ON fs.series_code = fc.series_code
         WHERE fc.is_shared = TRUE
           AND sda.customer_id = $1
           AND fc.membership_status != 'CANCELLED'
           AND TO_CHAR(fd.due_date, 'YYYY-MM') <= $2
         UNION ALL
         SELECT 'BID' AS chit_category, md.id AS due_id, bm.id AS membership_id, bm.membership_code,
                bm.slot_holder_name, bg.group_name, bg.group_code,
                bg.start_date::text AS group_start_date, bs.chit_value_paise, bs.duration_months,
                bm.won_month AS withdrawal_month,
                CASE WHEN bm.has_won THEN 'PAID' ELSE 'PENDING' END AS payout_status,
                bm.has_won,
                FALSE AS is_shared, 100::smallint AS share_pct, md.installment_paise AS shared_total_paise,
                NULL::bigint AS shared_due_allocation_id, NULL::bigint AS max_collectible_paise,
                md.month_number, md.due_date::text AS due_date, md.installment_paise, md.amount_paid_paise, md.status
         FROM member_dues md
         JOIN bid_members bm ON bm.id = md.bid_member_id
         JOIN bid_group bg ON bg.id = bm.bid_group_id
         JOIN bid_scheme bs ON bs.id = bg.scheme_id
         WHERE bm.is_shared = FALSE
           AND md.customer_id = $1
           AND bm.status != 'REMOVED'
           AND TO_CHAR(md.due_date, 'YYYY-MM') <= $2
         UNION ALL
         SELECT 'BID' AS chit_category, md.id AS due_id, bm.id AS membership_id, bm.membership_code,
                sda.slot_holder_name, bg.group_name, bg.group_code,
                bg.start_date::text AS group_start_date, bs.chit_value_paise, bs.duration_months,
                bm.won_month AS withdrawal_month,
                CASE WHEN bm.has_won THEN 'PAID' ELSE 'PENDING' END AS payout_status,
                bm.has_won,
                TRUE AS is_shared, sda.share_pct, md.installment_paise AS shared_total_paise,
                sda.id AS shared_due_allocation_id,
                LEAST(md.installment_paise - md.amount_paid_paise, GREATEST(0, sda.allocated_paise - sda.amount_paid_paise)) AS max_collectible_paise,
                md.month_number, md.due_date::text AS due_date, sda.allocated_paise AS installment_paise, sda.amount_paid_paise, sda.status
         FROM member_dues md
         JOIN bid_members bm ON bm.id = md.bid_member_id
         JOIN shared_due_allocations sda ON sda.member_due_id = md.id
         JOIN bid_group bg ON bg.id = bm.bid_group_id
         JOIN bid_scheme bs ON bs.id = bg.scheme_id
         WHERE bm.is_shared = TRUE
           AND sda.customer_id = $1
           AND bm.status != 'REMOVED'
           AND TO_CHAR(md.due_date, 'YYYY-MM') <= $2
         ORDER BY due_date ASC, group_name ASC, membership_id ASC, due_id ASC`,
        [customerId, selectedMonth],
        client,
      );

      const payments = await pgQuery<CumulativePaymentRecordInput>(
        `SELECT p.id, p.payment_code, p.chit_category,
                COALESCE(p.fixed_due_id, p.member_due_id) AS due_id,
                TO_CHAR(COALESCE(fd.due_date, md.due_date), 'YYYY-MM') AS due_year_month,
                p.month_number,
                COALESCE(fg.group_name, bg.group_name) AS group_name,
                p.payment_date::text AS payment_date,
                p.amount_paise,
                p.payment_method,
                p.payment_status,
                p.transaction_ref,
                r.receipt_number
         FROM payments p
         LEFT JOIN receipts r ON r.payment_id = p.id
         LEFT JOIN fixed_dues fd ON fd.id = p.fixed_due_id
         LEFT JOIN fixed_customers fc ON fc.id = p.fixed_customer_id
         LEFT JOIN fixed_groups fg ON fg.id = fc.group_id
         LEFT JOIN member_dues md ON md.id = p.member_due_id
         LEFT JOIN bid_members bm ON bm.id = p.bid_member_id
         LEFT JOIN bid_group bg ON bg.id = bm.bid_group_id
         WHERE p.customer_id = $1
           AND p.payment_status = 'COMPLETED'
           AND COALESCE(p.fixed_due_id, p.member_due_id) IS NOT NULL
           AND TO_CHAR(COALESCE(fd.due_date, md.due_date), 'YYYY-MM') <= $2
         ORDER BY p.payment_date ASC, p.id ASC`,
        [customerId, selectedMonth],
        client,
      );

      const computed = computeCumulativeMonthlyStatement({
        customerCode: customer.customer_code,
        selectedMonth,
        dues,
        payments,
        generatedDate: businessNow().date,
      });

      const company = {
        company_name: billingContact.name,
        address: rawCompany?.address || billingContact.address,
        phone: rawCompany?.phone || billingContact.phone,
        email: rawCompany?.email === 'accounts@chitflow.in' ? '' : rawCompany?.email || '',
        receipt_footer_note:
          rawCompany?.receipt_footer_note ||
          'Previous unpaid monthly dues are carried forward into the current month\'s outstanding balance.',
      };

      return {
        customer,
        company,
        ...computed,
      };
    });

    if (!snapshot) {
      res.status(404).json({ error: 'Customer not found.' });
      return;
    }

    res.json(snapshot);
  },
);

paymentRouter.post(
  '/customers/:customerId/settle-combined',
  requireAuth,
  requirePermission('payments.record'),
  async (req: AuthenticatedRequest, res) => {
    const rawCustomerId = String(req.params.customerId ?? '').trim();
    const customerId = Number(rawCustomerId);
    if (!/^\d+$/.test(rawCustomerId) || !Number.isSafeInteger(customerId) || customerId <= 0) {
      res.status(400).json({ error: 'Invalid customer ID.' });
      return;
    }

    const schema = z.object({
      selectedMonth: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/),
      amountPaise: z.number().int().positive(),
      paymentMethod: z.enum(['CASH', 'UPI', 'BANK_TRANSFER', 'CHEQUE', 'OTHER']),
      paymentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      transactionRef: z.string().max(100).optional().nullable(),
      notes: z.string().max(500).optional().nullable(),
      idempotencyKey: z.string().max(100).optional(),
    });

    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid combined settlement payload', issues: parsed.error.issues });
      return;
    }

    const d = parsed.data;
    const trimmedRef = d.transactionRef && d.transactionRef.trim() ? d.transactionRef.trim() : null;

    try {
      const outcome = await runPgTransaction(async (client) => {
        const customer = await pgQueryOne<{ id: number; full_name: string }>(
          'SELECT id, full_name FROM customers WHERE id = $1',
          [customerId],
          client,
        );
        if (!customer) {
          throw new Error('Customer not found.');
        }

        if (d.idempotencyKey) {
          const existingIdem = await pgQueryOne<{ id: number; payment_code: string }>(
            'SELECT id, payment_code FROM payments WHERE idempotency_key = $1 OR idempotency_key LIKE $2 LIMIT 1',
            [d.idempotencyKey, `${d.idempotencyKey}:%`],
            client,
          );
          if (existingIdem) {
            return {
              conflictError: `Duplicate submission prevented (already recorded as ${existingIdem.payment_code}).`,
            };
          }
        }

        if (trimmedRef) {
          const dupRef = await pgQueryOne<{ payment_code: string }>(
            `SELECT payment_code FROM payments
             WHERE (transaction_ref = $1 OR transaction_ref LIKE $2) AND payment_status != 'REVERSED'
             LIMIT 1`,
            [trimmedRef, `${trimmedRef} (#%`],
            client,
          );
          if (dupRef) {
            return {
              conflictError: `Transaction reference "${trimmedRef}" is already linked to ${dupRef.payment_code}.`,
            };
          }
        }

        const singleFixedDues = await pgQuery<
          CombinedAllocatableDueInput & {
            pending_verify_count: number;
            parent_installment_paise: number;
            parent_paid_paise: number;
          }
        >(
          `SELECT 'FIXED' AS chit_category, fd.id AS due_id, fc.id AS membership_id,
                  fd.fixed_customer_id, NULL::integer AS bid_member_id,
                  FALSE AS is_shared, 100::smallint AS share_pct, fd.installment_paise AS shared_total_paise,
                  NULL::bigint AS shared_due_allocation_id, NULL::bigint AS max_collectible_paise,
                  fd.installment_paise AS parent_installment_paise, fd.amount_paid_paise AS parent_paid_paise,
                  fc.membership_code, fc.slot_holder_name, fg.group_name, fg.group_code,
                  fd.month_number, fd.due_date::text AS due_date,
                  fd.installment_paise, fd.amount_paid_paise, fd.status,
                  (SELECT COUNT(*)::int FROM payments p WHERE p.fixed_due_id = fd.id AND p.payment_status = 'PENDING_VERIFICATION') AS pending_verify_count
           FROM fixed_dues fd
           JOIN fixed_customers fc ON fc.id = fd.fixed_customer_id
           JOIN fixed_groups fg ON fg.id = fc.group_id
           WHERE fc.is_shared = FALSE
             AND fd.customer_id = $1
             AND fc.membership_status != 'CANCELLED'
             AND TO_CHAR(fd.due_date, 'YYYY-MM') <= $2
             AND (fd.installment_paise - fd.amount_paid_paise) > 0
           ORDER BY fd.due_date ASC, fd.id ASC
           FOR UPDATE OF fd`,
          [customerId, d.selectedMonth],
          client,
        );

        const sharedFixedDues = await pgQuery<
          CombinedAllocatableDueInput & {
            pending_verify_count: number;
            parent_installment_paise: number;
            parent_paid_paise: number;
          }
        >(
          `SELECT 'FIXED' AS chit_category, fd.id AS due_id, fc.id AS membership_id,
                  fd.fixed_customer_id, NULL::integer AS bid_member_id,
                  TRUE AS is_shared, sda.share_pct, fd.installment_paise AS shared_total_paise,
                  sda.id AS shared_due_allocation_id,
                  LEAST(fd.installment_paise - fd.amount_paid_paise, GREATEST(0, sda.allocated_paise - sda.amount_paid_paise)) AS max_collectible_paise,
                  fd.installment_paise AS parent_installment_paise, fd.amount_paid_paise AS parent_paid_paise,
                  fc.membership_code, sda.slot_holder_name, fg.group_name, fg.group_code,
                  fd.month_number, fd.due_date::text AS due_date,
                  sda.allocated_paise AS installment_paise, sda.amount_paid_paise, sda.status,
                  (SELECT COUNT(*)::int FROM payments p WHERE p.fixed_due_id = fd.id AND p.payment_status = 'PENDING_VERIFICATION') AS pending_verify_count
           FROM fixed_dues fd
           JOIN fixed_customers fc ON fc.id = fd.fixed_customer_id
           JOIN shared_due_allocations sda ON sda.fixed_due_id = fd.id
           JOIN fixed_groups fg ON fg.id = fc.group_id
           WHERE fc.is_shared = TRUE
             AND sda.customer_id = $1
             AND fc.membership_status != 'CANCELLED'
             AND TO_CHAR(fd.due_date, 'YYYY-MM') <= $2
             AND (fd.installment_paise - fd.amount_paid_paise) > 0
             AND LEAST(fd.installment_paise - fd.amount_paid_paise, GREATEST(0, sda.allocated_paise - sda.amount_paid_paise)) > 0
           ORDER BY fd.due_date ASC, fd.id ASC
           FOR UPDATE OF fd, sda`,
          [customerId, d.selectedMonth],
          client,
        );

        const singleBidDues = await pgQuery<
          CombinedAllocatableDueInput & {
            pending_verify_count: number;
            parent_installment_paise: number;
            parent_paid_paise: number;
          }
        >(
          `SELECT 'BID' AS chit_category, md.id AS due_id, bm.id AS membership_id,
                  NULL::integer AS fixed_customer_id, md.bid_member_id,
                  FALSE AS is_shared, 100::smallint AS share_pct, md.installment_paise AS shared_total_paise,
                  NULL::bigint AS shared_due_allocation_id, NULL::bigint AS max_collectible_paise,
                  md.installment_paise AS parent_installment_paise, md.amount_paid_paise AS parent_paid_paise,
                  bm.membership_code, bm.slot_holder_name, bg.group_name, bg.group_code,
                  md.month_number, md.due_date::text AS due_date,
                  md.installment_paise, md.amount_paid_paise, md.status,
                  (SELECT COUNT(*)::int FROM payments p WHERE p.member_due_id = md.id AND p.payment_status = 'PENDING_VERIFICATION') AS pending_verify_count
           FROM member_dues md
           JOIN bid_members bm ON bm.id = md.bid_member_id
           JOIN bid_group bg ON bg.id = bm.bid_group_id
           WHERE bm.is_shared = FALSE
             AND md.customer_id = $1
             AND bm.status != 'REMOVED'
             AND TO_CHAR(md.due_date, 'YYYY-MM') <= $2
             AND (md.installment_paise - md.amount_paid_paise) > 0
           ORDER BY md.due_date ASC, md.id ASC
           FOR UPDATE OF md`,
          [customerId, d.selectedMonth],
          client,
        );

        const sharedBidDues = await pgQuery<
          CombinedAllocatableDueInput & {
            pending_verify_count: number;
            parent_installment_paise: number;
            parent_paid_paise: number;
          }
        >(
          `SELECT 'BID' AS chit_category, md.id AS due_id, bm.id AS membership_id,
                  NULL::integer AS fixed_customer_id, md.bid_member_id,
                  TRUE AS is_shared, sda.share_pct, md.installment_paise AS shared_total_paise,
                  sda.id AS shared_due_allocation_id,
                  LEAST(md.installment_paise - md.amount_paid_paise, GREATEST(0, sda.allocated_paise - sda.amount_paid_paise)) AS max_collectible_paise,
                  md.installment_paise AS parent_installment_paise, md.amount_paid_paise AS parent_paid_paise,
                  bm.membership_code, sda.slot_holder_name, bg.group_name, bg.group_code,
                  md.month_number, md.due_date::text AS due_date,
                  sda.allocated_paise AS installment_paise, sda.amount_paid_paise, sda.status,
                  (SELECT COUNT(*)::int FROM payments p WHERE p.member_due_id = md.id AND p.payment_status = 'PENDING_VERIFICATION') AS pending_verify_count
           FROM member_dues md
           JOIN bid_members bm ON bm.id = md.bid_member_id
           JOIN shared_due_allocations sda ON sda.member_due_id = md.id
           JOIN bid_group bg ON bg.id = bm.bid_group_id
           WHERE bm.is_shared = TRUE
             AND sda.customer_id = $1
             AND bm.status != 'REMOVED'
             AND TO_CHAR(md.due_date, 'YYYY-MM') <= $2
             AND (md.installment_paise - md.amount_paid_paise) > 0
             AND LEAST(md.installment_paise - md.amount_paid_paise, GREATEST(0, sda.allocated_paise - sda.amount_paid_paise)) > 0
           ORDER BY md.due_date ASC, md.id ASC
           FOR UPDATE OF md, sda`,
          [customerId, d.selectedMonth],
          client,
        );

        const combinedDues = [...singleFixedDues, ...sharedFixedDues, ...singleBidDues, ...sharedBidDues];
        if (combinedDues.some((due) => Number(due.pending_verify_count || 0) > 0)) {
          throw new Error(
            'One or more pending dues have payments awaiting verification. Please verify them before recording a combined payment.',
          );
        }

        const plan = computeCombinedFifoAllocations({
          selectedMonth: d.selectedMonth,
          dues: combinedDues,
          paymentAmountPaise: d.amountPaise,
        });

        const dueMetaMap = new Map<
          string,
          CombinedAllocatableDueInput & { parent_installment_paise: number; parent_paid_paise: number }
        >();
        for (const item of combinedDues) {
          dueMetaMap.set(`${item.chit_category}:${item.due_id}`, item);
        }

        const createdPayments: Record<string, unknown>[] = [];
        const createdReceipts: Record<string, unknown>[] = [];
        const actorId = getActorUserId(req.user);

        for (let i = 0; i < plan.allocations.length; i += 1) {
          const alloc = plan.allocations[i];
          const meta = dueMetaMap.get(`${alloc.chitCategory}:${alloc.dueId}`);
          if (!meta) throw new Error('Allocated due metadata not found.');

          let remainingAfterPaise = 0;
          const isSharedAlloc = Boolean(meta.shared_due_allocation_id);
          if (alloc.chitCategory === 'FIXED') {
            if (isSharedAlloc && meta.shared_due_allocation_id) {
              await client.query(
                `UPDATE shared_due_allocations SET amount_paid_paise = $1, status = $2, updated_at = NOW() WHERE id = $3`,
                [alloc.newPaidPaise, alloc.newStatus, meta.shared_due_allocation_id],
              );
              const nextParentPaid = Number(meta.parent_paid_paise || 0) + alloc.allocatedPaise;
              const nextParentStatus = nextParentPaid >= Number(meta.parent_installment_paise) ? 'PAID' : 'PARTIALLY_PAID';
              await client.query(
                `UPDATE fixed_dues SET amount_paid_paise = $1, status = $2, updated_at = NOW() WHERE id = $3`,
                [nextParentPaid, nextParentStatus, alloc.dueId],
              );
              const remRow = await pgQueryOne<{ rem: number }>(
                `SELECT COALESCE(SUM(LEAST(fd.installment_paise - fd.amount_paid_paise, GREATEST(0, sda.allocated_paise - sda.amount_paid_paise))), 0) AS rem
                 FROM fixed_dues fd JOIN shared_due_allocations sda ON sda.fixed_due_id = fd.id
                 WHERE fd.fixed_customer_id = $1 AND sda.customer_id = $2`,
                [meta.fixed_customer_id, customerId],
                client,
              );
              remainingAfterPaise = remRow?.rem ?? 0;
            } else {
              await client.query(
                `UPDATE fixed_dues SET amount_paid_paise = $1, status = $2, updated_at = NOW() WHERE id = $3`,
                [alloc.newPaidPaise, alloc.newStatus, alloc.dueId],
              );
              const remRow = await pgQueryOne<{ rem: number }>(
                `SELECT COALESCE(SUM(installment_paise - amount_paid_paise), 0) AS rem
                 FROM fixed_dues WHERE fixed_customer_id = $1`,
                [meta.fixed_customer_id],
                client,
              );
              remainingAfterPaise = remRow?.rem ?? 0;
            }
          } else {
            if (isSharedAlloc && meta.shared_due_allocation_id) {
              await client.query(
                `UPDATE shared_due_allocations SET amount_paid_paise = $1, status = $2, updated_at = NOW() WHERE id = $3`,
                [alloc.newPaidPaise, alloc.newStatus, meta.shared_due_allocation_id],
              );
              const nextParentPaid = Number(meta.parent_paid_paise || 0) + alloc.allocatedPaise;
              const nextParentStatus = nextParentPaid >= Number(meta.parent_installment_paise) ? 'PAID' : 'PARTIALLY_PAID';
              await client.query(
                `UPDATE member_dues SET amount_paid_paise = $1, status = $2, updated_at = NOW() WHERE id = $3`,
                [nextParentPaid, nextParentStatus, alloc.dueId],
              );
              const remRow = await pgQueryOne<{ rem: number }>(
                `SELECT COALESCE(SUM(LEAST(md.installment_paise - md.amount_paid_paise, GREATEST(0, sda.allocated_paise - sda.amount_paid_paise))), 0) AS rem
                 FROM member_dues md JOIN shared_due_allocations sda ON sda.member_due_id = md.id
                 WHERE md.bid_member_id = $1 AND sda.customer_id = $2`,
                [meta.bid_member_id, customerId],
                client,
              );
              remainingAfterPaise = remRow?.rem ?? 0;
            } else {
              await client.query(
                `UPDATE member_dues SET amount_paid_paise = $1, status = $2, updated_at = NOW() WHERE id = $3`,
                [alloc.newPaidPaise, alloc.newStatus, alloc.dueId],
              );
              const remRow = await pgQueryOne<{ rem: number }>(
                `SELECT COALESCE(SUM(installment_paise - amount_paid_paise), 0) AS rem
                 FROM member_dues WHERE bid_member_id = $1`,
                [meta.bid_member_id],
                client,
              );
              remainingAfterPaise = remRow?.rem ?? 0;
            }
          }

          const paymentId = await nextPgSequenceId('payments', 'id', client);
          const paymentCode = `PAY-${String(paymentId).padStart(5, '0')}`;
          const rowIdemKey = d.idempotencyKey
            ? plan.allocations.length === 1
              ? d.idempotencyKey
              : `${d.idempotencyKey}:${i + 1}`
            : null;
          const rowRef = trimmedRef
            ? plan.allocations.length === 1
              ? trimmedRef
              : `${trimmedRef} (#${i + 1}/${plan.allocations.length})`
            : null;

          const paymentRow = await pgQueryOne<Record<string, unknown>>(
            `INSERT INTO payments (
              id, payment_code, idempotency_key, customer_id, chit_category,
              fixed_customer_id, fixed_due_id, bid_member_id, member_due_id, shared_due_allocation_id,
              month_number, amount_paise, payment_method, payment_status,
              payment_date, transaction_ref, notes, recorded_by, verified_by
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 'COMPLETED', $14, $15, $16, $17, $18)
            RETURNING *`,
            [
              paymentId,
              paymentCode,
              rowIdemKey,
              customerId,
              alloc.chitCategory,
              alloc.chitCategory === 'FIXED' ? meta.fixed_customer_id : null,
              alloc.chitCategory === 'FIXED' ? alloc.dueId : null,
              alloc.chitCategory === 'BID' ? meta.bid_member_id : null,
              alloc.chitCategory === 'BID' ? alloc.dueId : null,
              meta.shared_due_allocation_id ?? null,
              alloc.monthNumber,
              alloc.allocatedPaise,
              d.paymentMethod,
              d.paymentDate,
              rowRef,
              d.notes ? d.notes.trim() : null,
              actorId,
              actorId,
            ],
            client,
          );
          if (paymentRow) createdPayments.push(paymentRow);

          const receipt = await createReceiptForPayment(
            {
              paymentId,
              customerId,
              chitCategory: alloc.chitCategory,
              groupName: alloc.groupName,
              monthNumber: alloc.monthNumber,
              amountPaise: alloc.allocatedPaise,
              remainingOutstandingPaise: remainingAfterPaise,
              paymentMethod: d.paymentMethod,
              transactionRef: rowRef,
              issuedDate: d.paymentDate,
              issuedBy: actorId,
              isShared: isSharedAlloc,
              sharePct: meta.share_pct ?? null,
              holderSharePaise: isSharedAlloc ? meta.installment_paise : null,
              sharedTotalPaise: isSharedAlloc ? (meta.shared_total_paise ?? null) : null,
              slotHolderName: meta.slot_holder_name ?? null,
            },
            client,
          );
          if (receipt) createdReceipts.push(receipt as Record<string, unknown>);
        }

        const firstPaymentId = Number((createdPayments[0] as { id?: number } | undefined)?.id || 0);
        await client.query(
          `INSERT INTO notifications (type, title, message, severity, related_entity_type, related_entity_id)
           VALUES ('PAYMENT_CONFIRMATION', $1, $2, 'SUCCESS', 'payments', $3)`,
          [
            `Combined Dues Settled (${d.selectedMonth})`,
            `${customer.full_name} paid ₹${(d.amountPaise / 100).toLocaleString('en-IN')} across ${plan.allocations.length} installment(s).`,
            firstPaymentId || null,
          ],
        );

        await recordAuditLog(
          {
            user: req.user,
            action: 'COMBINED_MONTHLY_PAYMENT_SETTLED',
            entityType: 'customers',
            entityId: customerId,
            details: {
              selectedMonth: d.selectedMonth,
              totalAllocatedPaise: d.amountPaise,
              remainingPendingPaise: Math.max(0, plan.totalPendingPaise - d.amountPaise),
              allocations: plan.allocations.map((a) => ({
                chitCategory: a.chitCategory,
                dueId: a.dueId,
                groupName: a.groupName,
                dueYearMonth: a.dueYearMonth,
                allocatedPaise: a.allocatedPaise,
              })),
            },
            ipAddress: req.ip,
          },
          client,
        );

        return {
          payments: createdPayments,
          receipts: createdReceipts,
          allocations: plan.allocations,
          totalAllocatedPaise: d.amountPaise,
          remainingPendingPaise: Math.max(0, plan.totalPendingPaise - d.amountPaise),
        };
      });

      if ('conflictError' in outcome && outcome.conflictError) {
        res.status(409).json({ error: outcome.conflictError });
        return;
      }

      res.status(201).json(outcome);
    } catch (err) {
      const code = (err as { code?: string }).code;
      if (code === '23505') {
        res.status(409).json({ error: 'Duplicate payment or transaction reference prevented.' });
        return;
      }
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to settle combined dues.' });
    }
  },
);

paymentRouter.delete(
  '/:id',
  requireAuth,
  requirePermission('payments.reverse'),
  async (req: AuthenticatedRequest, res) => {
    const paymentId = Number(req.params.id);
    if (!Number.isSafeInteger(paymentId) || paymentId <= 0) {
      res.status(400).json({ error: 'Invalid payment ID.' });
      return;
    }

    const outcome = await runPgTransaction(async (client) => {
      const payment = await pgQueryOne<{
        id: number;
        payment_code: string;
        payment_status: string;
        amount_paise: number;
      }>('SELECT id, payment_code, payment_status, amount_paise FROM payments WHERE id = $1 FOR UPDATE', [paymentId], client);

      if (!payment) {
        return { errorStatus: 404, error: 'Payment not found.' };
      }

      const receipt = await pgQueryOne<{ id: number; receipt_number: string }>(
        'SELECT id, receipt_number FROM receipts WHERE payment_id = $1',
        [paymentId],
        client,
      );

      if (payment.payment_status === 'COMPLETED' || receipt) {
        return {
          errorStatus: 409,
          error: `Cannot delete payment ${payment.payment_code}${receipt ? ` because official receipt ${receipt.receipt_number} exists` : ''}. Reverse the payment instead to preserve financial audit history.`,
        };
      }

      await client.query('DELETE FROM payments WHERE id = $1', [paymentId]);

      await recordAuditLog(
        {
          user: req.user,
          action: 'PAYMENT_RECORD_DELETED',
          entityType: 'payments',
          entityId: paymentId,
          details: {
            paymentCode: payment.payment_code,
            previousStatus: payment.payment_status,
            amountPaise: payment.amount_paise,
          },
          ipAddress: req.ip,
        },
        client,
      );

      return { deleted: true, payment };
    });

    if ('error' in outcome) {
      res.status(outcome.errorStatus!).json({ error: outcome.error });
      return;
    }
    res.json({ ok: true, deletedPayment: outcome.payment });
  },
);
