import {
  FIXED_CAPACITY,
  sortFixedGroupsNaturally,
  unusedGroupName,
} from '../../shared/fixedGroups';
import { businessNow } from '../../shared/businessDate';
import { Router } from 'express';
import type { PoolClient } from 'pg';
import { z } from 'zod';
import {
  nextPgSequenceId,
  pgQuery,
  pgQueryOne,
  runPgTransaction,
} from '../db/postgres';
import {
  computeMonthlyDueDate15th,
  generateFixedRegistrationPreview,
  validateSeriesMultiplierConsistency,
} from '../../shared/fixedChitEngine';
import type { FixedScheduleRow, FixedSeriesCode } from '../../shared/types';
import {
  getActorUserId,
  recordAuditLog,
  requireAuth,
  requirePermission,
  type AuthenticatedRequest,
} from '../security/auth';
import {
  EnrollmentValidationError,
  getCachedIdempotentResponse,
  inlineCustomerSchema,
  resolveIndirectSlotHolderInTx,
  resolveOrCreateCustomerInTx,
  storeIdempotentResponse,
} from '../services/customerEnrollmentService';
import {
  loadSharedAllocationsMap,
  recordSharedPayoutAllocationsInTx,
  resolveSharedMembershipSetupInTx,
  updateSharedMembershipPctInTx,
  upsertSharedDueAllocationsInTx,
} from '../services/sharedMembershipService';

export const fixedChitRouter = Router();

async function loadScheduleFromDb(client?: PoolClient): Promise<FixedScheduleRow[]> {
  const rows = await pgQuery<{
    id: number;
    series_code: FixedSeriesCode;
    month_number: number;
    before_amount_paise: number;
    after_amount_paise: number;
  }>(
    `SELECT id, series_code, month_number, before_amount_paise, after_amount_paise
     FROM fixed_schedule ORDER BY series_code ASC, month_number ASC`,
    [],
    client,
  );

  return rows.map((r) => ({
    id: r.id,
    seriesCode: r.series_code,
    monthNumber: r.month_number,
    beforeAmountPaise: r.before_amount_paise,
    afterAmountPaise: r.after_amount_paise,
  }));
}

fixedChitRouter.get('/series', requireAuth, requirePermission('fixed_chit.view'), async (_req, res) => {
  const series = await pgQuery('SELECT * FROM fixed_series ORDER BY multiplier_from_a ASC');
  const schedule = await loadScheduleFromDb();
  const consistency = validateSeriesMultiplierConsistency(schedule);
  res.json({ series, schedule, consistency });
});

fixedChitRouter.get('/groups', requireAuth, requirePermission('fixed_chit.view'), async (_req, res) => {
  const rawGroups = await pgQuery<{ group_name: string } & Record<string, unknown>>(
    `SELECT fg.*, fs.name as series_name, fs.chit_value_paise, fs.payout_paise, fs.company_cut_paise,
            (SELECT COUNT(*) FROM fixed_customers fc WHERE fc.group_id = fg.id AND fc.membership_status != 'CANCELLED') as member_count,
            (SELECT COUNT(*) FROM fixed_customers fc WHERE fc.group_id = fg.id AND fc.membership_status = 'ACTIVE') as active_members,
            (SELECT COUNT(*) FROM fixed_customers fc WHERE fc.group_id = fg.id AND fc.membership_status = 'COMPLETED') as completed_members,
            (SELECT STRING_AGG(fc.withdrawal_month::text, ',' ORDER BY fc.id) FROM fixed_customers fc WHERE fc.group_id = fg.id AND fc.membership_status != 'CANCELLED') as taken_months_csv
     FROM fixed_groups fg
     JOIN fixed_series fs ON fs.series_code = fg.series_code
     ORDER BY fg.id DESC`,
  );

  res.json({ groups: sortFixedGroupsNaturally(rawGroups) });
});

fixedChitRouter.post(
  '/groups',
  requireAuth,
  requirePermission('fixed_chit.manage'),
  async (req: AuthenticatedRequest, res) => {
    const schema = z.object({
      seriesCode: z.enum(['A', 'B', 'C', 'D']),
      groupNumber: z.number().int().positive().optional(),
      startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      enforceUniqueWithdrawalMonth: z.boolean().default(false),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid Fixed Chit group details', issues: parsed.error.issues });
      return;
    }

    const d = parsed.data;
    const group = await runPgTransaction(async (client) => {
      // Lock the series row to serialize group-slot allocation cleanly within the series.
      await pgQueryOne(
        'SELECT id FROM fixed_series WHERE series_code = $1 FOR UPDATE',
        [d.seriesCode],
        client,
      );

      const rows = await pgQuery<{ group_name: string }>(
        'SELECT group_name FROM fixed_groups WHERE series_code = $1',
        [d.seriesCode],
        client,
      );
      const names = rows.map((row) => row.group_name);
      const name =
        d.groupNumber === undefined ? unusedGroupName(d.seriesCode, names) : d.seriesCode + d.groupNumber;
      if (names.includes(name)) return null;

      const createdId = await nextPgSequenceId('fixed_groups', 'id', client);
      const groupCode = `FX-${d.seriesCode}-${String(createdId).padStart(3, '0')}`;

      const created = await pgQueryOne(
        `INSERT INTO fixed_groups (id, group_code, group_name, series_code, start_date, enforce_unique_withdrawal_month)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING *`,
        [createdId, groupCode, name, d.seriesCode, d.startDate, d.enforceUniqueWithdrawalMonth],
        client,
      );

      await recordAuditLog(
        {
          user: req.user,
          action: 'FIXED_GROUP_CREATED',
          entityType: 'fixed_groups',
          entityId: createdId,
          details: { groupCode, seriesCode: d.seriesCode, groupName: name },
          ipAddress: req.ip,
        },
        client,
      );
      return created;
    });

    if (!group) {
      res.status(409).json({
        error: 'This group number is unavailable. Refresh the group list and choose another number.',
      });
      return;
    }
    res.status(201).json({ group });
  },
);

fixedChitRouter.get('/groups/:id/dues', requireAuth, requirePermission('fixed_chit.view'), async (req, res) => {
  const dues = await pgQuery(
    `SELECT d.id, d.fixed_customer_id, d.month_number, d.due_date,
            d.installment_paise, d.amount_paid_paise, d.installment_paise - d.amount_paid_paise AS balance_paise,
            p.payment_date AS paid_date, p.amount_paise AS receipt_amount, r.id AS receipt_id, r.receipt_number,
            EXISTS (SELECT 1 FROM payments v WHERE v.fixed_due_id = d.id
                    AND v.payment_status = 'PENDING_VERIFICATION') AS awaiting_verification
     FROM fixed_customers c
     JOIN fixed_dues d ON d.fixed_customer_id = c.id
     LEFT JOIN payments p ON p.id = (
       SELECT MAX(last.id) FROM payments last
       WHERE last.fixed_due_id = d.id AND last.payment_status = 'COMPLETED'
     )
     LEFT JOIN receipts r ON r.payment_id = p.id
     WHERE c.group_id = $1 AND c.membership_status != 'CANCELLED'
     ORDER BY d.month_number`,
    [Number(req.params.id)],
  );
  res.json({ dues });
});

fixedChitRouter.get('/preview', requireAuth, requirePermission('fixed_chit.view'), async (req, res) => {
  const seriesCode = String(req.query.seriesCode || 'A') as FixedSeriesCode;
  const rawMonth = req.query.withdrawalMonth;
  const withdrawalMonth =
    rawMonth === undefined || rawMonth === '' || rawMonth === 'null' ? null : Number(rawMonth);
  const startDate = String(req.query.startDate || businessNow().date);

  try {
    const scheduleDb = await loadScheduleFromDb();
    const preview = generateFixedRegistrationPreview(seriesCode, withdrawalMonth, scheduleDb);
    const datedSchedule = preview.schedule.map((row) => ({
      ...row,
      dueDate: computeMonthlyDueDate15th(startDate, row.monthNumber),
    }));
    res.json({ preview: { ...preview, schedule: datedSchedule } });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Preview calculation failed' });
  }
});

fixedChitRouter.get('/memberships', requireAuth, requirePermission('fixed_chit.view'), async (req, res) => {
  const groupId = req.query.groupId ? Number(req.query.groupId) : null;
  const seriesCode = req.query.seriesCode ? String(req.query.seriesCode) : null;

  const today = businessNow().date;
  const params: (string | number)[] = [today];
  let where = 'WHERE 1=1';

  if (groupId) {
    params.push(groupId);
    where += ` AND fc.group_id = $${params.length}`;
  }
  if (seriesCode && seriesCode !== 'ALL') {
    params.push(seriesCode);
    where += ` AND fc.series_code = $${params.length}`;
  }

  const rows = await pgQuery<
    Record<string, unknown> & {
      remaining_paise: number;
      overdue_installments: number;
    }
  >(
    `SELECT fc.*, COALESCE(fc.slot_holder_name, c.full_name) as customer_name, c.full_name as direct_customer_name, c.customer_code, c.mobile as customer_mobile,
            COALESCE(fc.secondary_slot_holder_name, c2.full_name) as secondary_customer_name,
            c2.customer_code as secondary_customer_code, c2.mobile as secondary_customer_mobile,
            fg.group_name, fg.group_code, fs.chit_value_paise,
            COALESCE((SELECT SUM(fd.amount_paid_paise) FROM fixed_dues fd WHERE fd.fixed_customer_id = fc.id), 0) as total_paid_paise,
            COALESCE((SELECT SUM(fd.installment_paise - fd.amount_paid_paise) FROM fixed_dues fd WHERE fd.fixed_customer_id = fc.id), 0) as remaining_paise,
            COALESCE((SELECT COUNT(*) FROM fixed_dues fd WHERE fd.fixed_customer_id = fc.id AND fd.status = 'PAID'), 0) as paid_installments,
            COALESCE((SELECT COUNT(*) FROM fixed_dues fd WHERE fd.fixed_customer_id = fc.id AND fd.status != 'PAID' AND fd.installment_paise > fd.amount_paid_paise), 0) as pending_installments,
            COALESCE((SELECT COUNT(*) FROM fixed_dues fd WHERE fd.fixed_customer_id = fc.id AND fd.status != 'PAID' AND fd.installment_paise > fd.amount_paid_paise AND (fd.status = 'OVERDUE' OR fd.due_date < $1)), 0) as overdue_installments
     FROM fixed_customers fc
     JOIN customers c ON c.id = fc.customer_id
     LEFT JOIN customers c2 ON c2.id = fc.secondary_customer_id
     JOIN fixed_groups fg ON fg.id = fc.group_id
     JOIN fixed_series fs ON fs.series_code = fc.series_code
     ${where}
     ORDER BY fc.id DESC`,
    params,
  );

  const memberships = rows.map((m) => ({
    ...m,
    payment_status:
      m.source_installment_paise && !m.paid_installments && !m.pending_installments
        ? 'UNCONFIRMED'
        : Number(m.overdue_installments || 0) > 0
          ? 'UNPAID'
          : Number(m.remaining_paise || 0) <= 0
            ? 'PAID'
            : 'PENDING',
  }));

  res.json({ memberships });
});

fixedChitRouter.post(
  '/memberships',
  requireAuth,
  requirePermission('fixed_chit.manage'),
  async (req: AuthenticatedRequest, res) => {
    const schema = z.object({
      customerId: z.number().int().positive().optional(),
      customerDetails: inlineCustomerSchema.optional(),
      indirectCustomerId: z.string().trim().max(100).optional().nullable(),
      indirectName: z.string().trim().max(120).optional().nullable(),
      isShared: z.boolean().default(false),
      secondaryCustomerId: z.number().int().positive().nullable().optional(),
      secondaryIndirectCustomerId: z.string().trim().max(100).optional().nullable(),
      secondaryIndirectName: z.string().trim().max(120).optional().nullable(),
      primarySharePct: z.number().int().min(1).max(99).nullable().optional(),
      groupId: z.number().int().positive(),
      confirmSharedMonth: z.boolean().default(false),
      withdrawalMonth: z
        .number()
        .int()
        .min(2, 'Month 1 is reserved for the company. Choose Month 2–20 or leave unassigned.')
        .max(20)
        .nullable()
        .optional(),
      registrationDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      idempotencyKey: z.string().max(120).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid registration fields',
        issues: parsed.error.issues,
      });
      return;
    }

    const d = parsed.data;
    if (!d.customerId && !d.customerDetails) {
      res.status(400).json({ error: 'Customer details or customer ID are required.' });
      return;
    }

    const idemKey = d.idempotencyKey ? `FX:${d.idempotencyKey}` : null;
    const cached = await getCachedIdempotentResponse(idemKey, 'FIXED');
    if (cached) {
      res.status(cached.status).json(cached.body);
      return;
    }

    try {
      const outcome = await runPgTransaction(async (client) => {
        // Re-check durable idempotency inside TX after locking group row
        const group = await pgQueryOne<{
          id: number;
          group_code: string;
          group_name: string;
          series_code: FixedSeriesCode;
          start_date: string;
          enforce_unique_withdrawal_month: boolean | number;
          status: string;
        }>('SELECT * FROM fixed_groups WHERE id = $1 FOR UPDATE', [d.groupId], client);

        if (!group) {
          throw new EnrollmentValidationError('Fixed Chit group not found', 404);
        }

        const txReplay = await getCachedIdempotentResponse(idemKey, 'FIXED', client);
        if (txReplay) {
          return { replay: txReplay };
        }

        if (group.status !== 'ACTIVE') {
          throw new EnrollmentValidationError('Fixed Chit group is not active.', 400);
        }

        const seats = await pgQueryOne<{ used: number }>(
          `SELECT COUNT(*) AS used
           FROM fixed_customers WHERE group_id = $1 AND membership_status != 'CANCELLED'`,
          [group.id],
          client,
        );
        const usedSeats = seats?.used ?? 0;

        if (usedSeats >= FIXED_CAPACITY) {
          throw new EnrollmentValidationError(
            group.group_name + ' is full. Open the next group in this series.',
            409,
          );
        }

        const withdrawalMonth = d.withdrawalMonth ?? null;

        const resolvedCustomer = await resolveOrCreateCustomerInTx({
          client,
          customerId: d.customerId,
          customerDetails: d.customerDetails,
          registrationDate: d.registrationDate,
          user: req.user,
          ipAddress: req.ip,
        });

        const { slotHolderName } = await resolveIndirectSlotHolderInTx({
          client,
          customerId: resolvedCustomer.id,
          directCustomerName: resolvedCustomer.full_name,
          indirectCustomerId: d.indirectCustomerId,
          indirectName: d.indirectName,
        });

        const sharedSetup = await resolveSharedMembershipSetupInTx({
          client,
          primaryCustomer: resolvedCustomer,
          isShared: d.isShared,
          secondaryCustomerId: d.secondaryCustomerId,
          secondaryIndirectCustomerId: d.secondaryIndirectCustomerId,
          secondaryIndirectName: d.secondaryIndirectName,
          primarySharePct: d.primarySharePct,
          registrationDate: d.registrationDate,
          user: req.user,
          ipAddress: req.ip,
        });

        const scheduleDb = await loadScheduleFromDb(client);
        const preview = generateFixedRegistrationPreview(group.series_code, withdrawalMonth, scheduleDb);

        const fcId = await nextPgSequenceId('fixed_customers', 'id', client);
        const membershipCode = `FXM-${group.series_code}-${String(fcId).padStart(4, '0')}`;

        const created = await pgQueryOne(
          `INSERT INTO fixed_customers (
            id, membership_code, customer_id, group_id, series_code, withdrawal_month,
            registration_date, payout_amount_paise, total_payable_paise, payout_status, membership_status,
            slot_holder_name, is_shared, secondary_customer_id, secondary_slot_holder_name,
            primary_share_pct, secondary_share_pct
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'PENDING', 'ACTIVE', $10, $11, $12, $13, $14, $15)
          RETURNING *`,
          [
            fcId,
            membershipCode,
            resolvedCustomer.id,
            group.id,
            group.series_code,
            withdrawalMonth,
            d.registrationDate,
            preview.payoutPaise,
            preview.totalPayablePaise,
            slotHolderName,
            sharedSetup.isShared,
            sharedSetup.secondaryCustomer?.id ?? null,
            sharedSetup.secondarySlotHolderName,
            sharedSetup.primarySharePct,
            sharedSetup.secondarySharePct,
          ],
          client,
        );

        for (const row of preview.schedule) {
          const dueDate = computeMonthlyDueDate15th(group.start_date, row.monthNumber);
          const insertedDue = await pgQueryOne<{ id: number }>(
            `INSERT INTO fixed_dues (
              fixed_customer_id, customer_id, series_code, month_number, due_date,
              installment_type, installment_paise, amount_paid_paise, status, is_withdrawal_month
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, 0, 'PENDING', $8)
            RETURNING id`,
            [
              fcId,
              resolvedCustomer.id,
              group.series_code,
              row.monthNumber,
              dueDate,
              row.installmentType,
              row.installmentPaise,
              Boolean(row.isWithdrawalMonth),
            ],
            client,
          );

          if (sharedSetup.isShared && sharedSetup.secondaryCustomer && insertedDue) {
            await upsertSharedDueAllocationsInTx({
              client,
              chitCategory: 'FIXED',
              dueId: insertedDue.id,
              totalInstallmentPaise: row.installmentPaise,
              primaryCustomerId: resolvedCustomer.id,
              primarySlotHolderName: slotHolderName,
              secondaryCustomerId: sharedSetup.secondaryCustomer.id,
              secondarySlotHolderName: sharedSetup.secondarySlotHolderName,
              primarySharePct: sharedSetup.primarySharePct,
              status: 'PENDING',
            });
          }
        }

        await recordAuditLog(
          {
            user: req.user,
            action: 'FIXED_MEMBER_REGISTERED',
            entityType: 'fixed_customers',
            entityId: fcId,
            details: {
              customerId: resolvedCustomer.id,
              customerCode: resolvedCustomer.customer_code,
              customerName: resolvedCustomer.full_name,
              groupId: group.id,
              seriesCode: group.series_code,
              withdrawalMonth,
              confirmSharedMonth: d.confirmSharedMonth,
              totalPayablePaise: preview.totalPayablePaise,
              isShared: sharedSetup.isShared,
              secondaryCustomerId: sharedSetup.secondaryCustomer?.id ?? null,
              primarySharePct: sharedSetup.primarySharePct,
              secondarySharePct: sharedSetup.secondarySharePct,
            },
            ipAddress: req.ip,
          },
          client,
        );

        const responseBody = {
          membership: created,
          customer: resolvedCustomer,
          group: {
            id: group.id,
            group_name: group.group_name,
            group_code: group.group_code,
            series_code: group.series_code,
          },
        };

        await storeIdempotentResponse(idemKey, 'FIXED', 201, responseBody, client);
        return { responseBody };
      });

      if ('replay' in outcome && outcome.replay) {
        res.status(outcome.replay.status).json(outcome.replay.body);
        return;
      }

      res.status(201).json(outcome.responseBody);
    } catch (err) {
      if (err instanceof EnrollmentValidationError) {
        res.status(err.statusCode).json({
          error: err.message,
          ...(err.existingCustomers ? { existingCustomers: err.existingCustomers } : {}),
        });
        return;
      }
      res.status(400).json({ error: err instanceof Error ? err.message : 'Enrollment failed' });
    }
  },
);

fixedChitRouter.get('/memberships/:id', requireAuth, requirePermission('fixed_chit.view'), async (req, res) => {
  const id = Number(req.params.id);
  const membership = await pgQueryOne(
    `SELECT fc.*, COALESCE(fc.slot_holder_name, c.full_name) as customer_name, c.full_name as direct_customer_name, c.customer_code, c.mobile as customer_mobile,
            COALESCE(fc.secondary_slot_holder_name, c2.full_name) as secondary_customer_name,
            c2.customer_code as secondary_customer_code, c2.mobile as secondary_customer_mobile,
            fg.group_name, fg.group_code, fs.chit_value_paise, fs.company_cut_paise,
            COALESCE((SELECT SUM(fd.amount_paid_paise) FROM fixed_dues fd WHERE fd.fixed_customer_id = fc.id), 0) as total_paid_paise,
            COALESCE((SELECT SUM(fd.installment_paise - fd.amount_paid_paise) FROM fixed_dues fd WHERE fd.fixed_customer_id = fc.id), 0) as remaining_paise
     FROM fixed_customers fc
     JOIN customers c ON c.id = fc.customer_id
     LEFT JOIN customers c2 ON c2.id = fc.secondary_customer_id
     JOIN fixed_groups fg ON fg.id = fc.group_id
     JOIN fixed_series fs ON fs.series_code = fc.series_code
     WHERE fc.id = $1`,
    [id],
  );

  if (!membership) {
    res.status(404).json({ error: 'Fixed Chit membership not found' });
    return;
  }

  const rawDues = await pgQuery<{ id: number } & Record<string, unknown>>(
    `SELECT fd.*, (fd.installment_paise - fd.amount_paid_paise) as balance_paise,
            (SELECT p.id FROM payments p WHERE p.fixed_due_id = fd.id AND p.payment_status = 'COMPLETED' ORDER BY p.id DESC LIMIT 1) as latest_payment_id,
            (SELECT p.payment_date FROM payments p WHERE p.fixed_due_id = fd.id AND p.payment_status = 'COMPLETED' ORDER BY p.id DESC LIMIT 1) as paid_date,
            (SELECT p.payment_method FROM payments p WHERE p.fixed_due_id = fd.id AND p.payment_status = 'COMPLETED' ORDER BY p.id DESC LIMIT 1) as payment_method,
            (SELECT p.transaction_ref FROM payments p WHERE p.fixed_due_id = fd.id AND p.payment_status = 'COMPLETED' ORDER BY p.id DESC LIMIT 1) as transaction_ref,
            (SELECT u.full_name FROM payments p LEFT JOIN users u ON u.id = p.recorded_by WHERE p.fixed_due_id = fd.id AND p.payment_status = 'COMPLETED' ORDER BY p.id DESC LIMIT 1) as recorded_by_name,
            (SELECT r.id FROM payments p JOIN receipts r ON r.payment_id = p.id WHERE p.fixed_due_id = fd.id AND p.payment_status = 'COMPLETED' ORDER BY p.id DESC LIMIT 1) as receipt_id,
            (SELECT r.receipt_number FROM payments p JOIN receipts r ON r.payment_id = p.id WHERE p.fixed_due_id = fd.id AND p.payment_status = 'COMPLETED' ORDER BY p.id DESC LIMIT 1) as receipt_number
     FROM fixed_dues fd
     WHERE fd.fixed_customer_id = $1
     ORDER BY fd.month_number ASC`,
    [id],
  );

  const allocMap = await loadSharedAllocationsMap(
    'FIXED',
    rawDues.map((d) => Number(d.id)),
  );
  const dues = rawDues.map((d) => ({
    ...d,
    holder_allocations: allocMap.get(Number(d.id)) ?? [],
  }));

  const payout = await pgQueryOne<{ id: number } & Record<string, unknown>>(
    'SELECT * FROM payouts WHERE fixed_customer_id = $1',
    [id],
  );
  const payoutAllocations = payout
    ? await pgQuery(
        `SELECT spa.*, COALESCE(spa.slot_holder_name, c.full_name) as customer_name, c.customer_code
         FROM shared_payout_allocations spa
         JOIN customers c ON c.id = spa.customer_id
         WHERE spa.payout_id = $1
         ORDER BY spa.holder_position ASC`,
        [payout.id],
      )
    : [];

  const shareHistory = await pgQuery(
    `SELECT h.*, u.full_name as changed_by_name
     FROM shared_membership_share_history h
     LEFT JOIN users u ON u.id = h.changed_by
     WHERE h.chit_category = 'FIXED' AND h.fixed_customer_id = $1
     ORDER BY h.id DESC`,
    [id],
  );

  res.json({ membership, dues, payout, payoutAllocations, shareHistory });
});

fixedChitRouter.patch(
  '/memberships/:id/withdrawal-month',
  requireAuth,
  requirePermission('fixed_chit.manage'),
  async (req: AuthenticatedRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid Fixed Chit membership ID.' });
      return;
    }

    const schema = z.object({
      withdrawalMonth: z
        .number()
        .int()
        .min(2, 'Month 1 is reserved for the company. Choose Month 2–20 or leave unassigned.')
        .max(20)
        .nullable(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Withdrawal month must be Month 2–20 or unassigned.',
      });
      return;
    }

    const nextMonth = parsed.data.withdrawalMonth;
    const outcome = await runPgTransaction(async (client) => {
      const membership = await pgQueryOne<{
        id: number;
        customer_id: number;
        slot_holder_name: string | null;
        secondary_customer_id: number | null;
        secondary_slot_holder_name: string | null;
        is_shared: boolean;
        primary_share_pct: number;
        series_code: FixedSeriesCode;
        withdrawal_month: number | null;
        payout_status: string;
        membership_code: string;
      }>('SELECT * FROM fixed_customers WHERE id = $1 FOR UPDATE', [id], client);

      if (!membership) {
        return { errorStatus: 404, error: 'Fixed Chit membership not found.' };
      }
      if (membership.payout_status === 'PAID') {
        return {
          errorStatus: 409,
          error: 'Cannot edit withdrawal month after payout has already been disbursed.',
        };
      }

      const scheduleDb = await loadScheduleFromDb(client);
      const preview = generateFixedRegistrationPreview(membership.series_code, nextMonth, scheduleDb);

      const existingDues = await pgQuery<{
        id: number;
        month_number: number;
        due_date: string;
        amount_paid_paise: number;
      }>(
        'SELECT id, month_number, due_date, amount_paid_paise FROM fixed_dues WHERE fixed_customer_id = $1 FOR UPDATE',
        [id],
        client,
      );
      const dueByMonth = new Map(existingDues.map((row) => [row.month_number, row]));

      for (const row of preview.schedule) {
        const existing = dueByMonth.get(row.monthNumber);
        if (!existing) continue;
        if (existing.amount_paid_paise > row.installmentPaise) {
          return {
            errorStatus: 409,
            error: `Cannot switch to ${nextMonth ? `Month ${nextMonth}` : 'Unassigned'} because Month ${row.monthNumber} already has ₹${(existing.amount_paid_paise / 100).toLocaleString('en-IN')} collected, exceeding the updated installment ₹${(row.installmentPaise / 100).toLocaleString('en-IN')}.`,
          };
        }
      }

      for (const row of preview.schedule) {
        const existing = dueByMonth.get(row.monthNumber);
        if (!existing) continue;
        const paid = existing.amount_paid_paise;
        const nextStatus =
          paid >= row.installmentPaise ? 'PAID' : paid > 0 ? 'PARTIALLY_PAID' : 'PENDING';
        await client.query(
          `UPDATE fixed_dues
           SET installment_type = $1,
               installment_paise = $2,
               is_withdrawal_month = $3,
               status = $4,
               updated_at = NOW()
           WHERE id = $5`,
          [row.installmentType, row.installmentPaise, Boolean(row.isWithdrawalMonth), nextStatus, existing.id],
        );
        if (membership.is_shared && membership.secondary_customer_id && paid === 0) {
          await upsertSharedDueAllocationsInTx({
            client,
            chitCategory: 'FIXED',
            dueId: existing.id,
            totalInstallmentPaise: row.installmentPaise,
            primaryCustomerId: membership.customer_id,
            primarySlotHolderName: membership.slot_holder_name,
            secondaryCustomerId: membership.secondary_customer_id,
            secondarySlotHolderName: membership.secondary_slot_holder_name,
            primarySharePct: membership.primary_share_pct,
            status: nextStatus,
          });
        }
      }

      const updatedMembership = await pgQueryOne(
        `UPDATE fixed_customers
         SET withdrawal_month = $1,
             total_payable_paise = $2,
             updated_at = NOW()
         WHERE id = $3
         RETURNING *`,
        [nextMonth, preview.totalPayablePaise, id],
        client,
      );

      await recordAuditLog(
        {
          user: req.user,
          action: 'FIXED_WITHDRAWAL_MONTH_UPDATED',
          entityType: 'fixed_customers',
          entityId: id,
          details: {
            membershipCode: membership.membership_code,
            previousWithdrawalMonth: membership.withdrawal_month,
            newWithdrawalMonth: nextMonth,
          },
          ipAddress: req.ip,
        },
        client,
      );

      return { membership: updatedMembership };
    });

    if ('error' in outcome) {
      res.status(outcome.errorStatus!).json({ error: outcome.error });
      return;
    }

    res.json({ membership: outcome.membership });
  },
);

fixedChitRouter.patch(
  '/memberships/:id/shared-percentage',
  requireAuth,
  requirePermission('fixed_chit.manage'),
  async (req: AuthenticatedRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid Fixed Chit membership ID.' });
      return;
    }

    const schema = z.object({
      primarySharePct: z.number().int().min(1).max(99),
      effectiveFromMonth: z.number().int().min(1).max(20),
      reason: z.string().trim().min(5, 'Enter a short reason (min 5 characters) for the audit trail.').max(500),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid shared percentage update payload.',
      });
      return;
    }

    const outcome = await runPgTransaction(async (client) => {
      const updated = await updateSharedMembershipPctInTx({
        client,
        chitCategory: 'FIXED',
        membershipId: id,
        newPrimaryPct: parsed.data.primarySharePct,
        effectiveFromMonth: parsed.data.effectiveFromMonth,
        reason: parsed.data.reason,
        actorUserId: getActorUserId(req.user),
      });
      if (!updated.ok) return updated;

      await recordAuditLog(
        {
          user: req.user,
          action: 'FIXED_SHARED_PERCENTAGE_UPDATED',
          entityType: 'fixed_customers',
          entityId: id,
          details: {
            effectiveFromMonth: parsed.data.effectiveFromMonth,
            previousPrimaryPct: updated.previousPrimaryPct,
            previousSecondaryPct: updated.previousSecondaryPct,
            newPrimaryPct: updated.newPrimaryPct,
            newSecondaryPct: updated.newSecondaryPct,
            reason: parsed.data.reason,
          },
          ipAddress: req.ip,
        },
        client,
      );
      return updated;
    });

    if (!outcome.ok) {
      res.status(outcome.statusCode).json({ error: outcome.error });
      return;
    }
    res.json(outcome);
  },
);

fixedChitRouter.post(
  '/memberships/:id/payout',
  requireAuth,
  requirePermission('payouts.manage'),
  async (req: AuthenticatedRequest, res) => {
    const id = Number(req.params.id);
    const schema = z.object({
      payoutDate: z.iso.date(),
      paymentMethod: z.enum(['CASH', 'UPI', 'BANK_TRANSFER', 'CHEQUE', 'OTHER']),
      transactionRef: z.string().max(120).optional().nullable(),
      notes: z.string().max(500).optional().nullable(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid payout payload', issues: parsed.error.issues });
      return;
    }

    const d = parsed.data;
    const today = businessNow().date;

    const outcome = await runPgTransaction(async (client) => {
      const membership = await pgQueryOne<{
        id: number;
        customer_id: number;
        slot_holder_name: string | null;
        secondary_customer_id: number | null;
        secondary_slot_holder_name: string | null;
        is_shared: boolean;
        primary_share_pct: number;
        withdrawal_month: number | null;
        payout_amount_paise: number;
        payout_status: string;
      }>('SELECT * FROM fixed_customers WHERE id = $1 FOR UPDATE', [id], client);

      if (!membership) {
        return { errorStatus: 404, error: 'Fixed Chit membership not found' };
      }
      if (membership.payout_status === 'PAID') {
        return { errorStatus: 409, error: 'Payout has already been disbursed for this membership.' };
      }
      if (membership.withdrawal_month === null || membership.withdrawal_month < 2) {
        return {
          errorStatus: 400,
          error: 'Assign a withdrawal month (Month 2–20) before recording a payout.',
        };
      }

      const withdrawal = await pgQueryOne<{ due_date: string }>(
        `SELECT due_date FROM fixed_dues
         WHERE fixed_customer_id = $1 AND month_number = $2 AND is_withdrawal_month = TRUE`,
        [id, membership.withdrawal_month],
        client,
      );
      if (!withdrawal) {
        return { errorStatus: 409, error: 'Check the withdrawal schedule before recording a payout.' };
      }
      if (today < withdrawal.due_date || d.payoutDate < withdrawal.due_date) {
        return { errorStatus: 400, error: 'Payouts start on ' + withdrawal.due_date + '.' };
      }
      if (d.payoutDate > today) {
        return { errorStatus: 400, error: 'The payout date cannot be in the future.' };
      }

      const kycPayoutPolicy = await pgQueryOne<{ kyc_require_before_payout?: boolean | number }>(
        'SELECT kyc_require_before_payout FROM company_settings LIMIT 1',
        [],
        client,
      );
      if (kycPayoutPolicy?.kyc_require_before_payout) {
        const custKyc = await pgQueryOne<{ kyc_status: string }>(
          'SELECT kyc_status FROM customers WHERE id = $1',
          [membership.customer_id],
          client,
        );
        if (custKyc && custKyc.kyc_status !== 'VERIFIED') {
          return {
            errorStatus: 403,
            error: `Customer KYC must be VERIFIED before payout disbursement (current: ${custKyc.kyc_status}).`,
          };
        }
        if (membership.is_shared && membership.secondary_customer_id) {
          const secKyc = await pgQueryOne<{ kyc_status: string }>(
            'SELECT kyc_status FROM customers WHERE id = $1',
            [membership.secondary_customer_id],
            client,
          );
          if (secKyc && secKyc.kyc_status !== 'VERIFIED') {
            return {
              errorStatus: 403,
              error: `Second holder KYC must be VERIFIED before payout disbursement (current: ${secKyc.kyc_status}).`,
            };
          }
        }
      }

      const existingPayout = await pgQueryOne<{ id: number }>(
        'SELECT id FROM payouts WHERE fixed_customer_id = $1',
        [id],
        client,
      );
      if (existingPayout) {
        return { errorStatus: 409, error: 'Duplicate payout prevented.' };
      }

      const payoutId = await nextPgSequenceId('payouts', 'id', client);
      const payoutCode = `PAYOUT-FX-${String(payoutId).padStart(5, '0')}`;

      const payout = await pgQueryOne(
        `INSERT INTO payouts (
          id, payout_code, chit_category, customer_id, fixed_customer_id, month_number,
          payout_amount_paise, payout_date, payment_method, transaction_ref, status, notes, recorded_by
        ) VALUES ($1, $2, 'FIXED', $3, $4, $5, $6, $7, $8, $9, 'PAID', $10, $11)
        RETURNING *`,
        [
          payoutId,
          payoutCode,
          membership.customer_id,
          membership.id,
          membership.withdrawal_month,
          membership.payout_amount_paise,
          d.payoutDate,
          d.paymentMethod,
          d.transactionRef || null,
          d.notes || null,
          getActorUserId(req.user),
        ],
        client,
      );

      if (membership.is_shared && membership.secondary_customer_id) {
        await recordSharedPayoutAllocationsInTx({
          client,
          payoutId,
          totalPayoutPaise: membership.payout_amount_paise,
          primaryCustomerId: membership.customer_id,
          primarySlotHolderName: membership.slot_holder_name,
          secondaryCustomerId: membership.secondary_customer_id,
          secondarySlotHolderName: membership.secondary_slot_holder_name,
          primarySharePct: membership.primary_share_pct,
        });
      }

      await client.query(
        `UPDATE fixed_customers
         SET payout_status = 'PAID', payout_paid_date = $1, updated_at = NOW()
         WHERE id = $2`,
        [d.payoutDate, membership.id],
      );

      await client.query(
        `INSERT INTO notifications (type, title, message, severity, related_entity_type, related_entity_id)
         VALUES ('PAYOUT_REMINDER', $1, $2, 'SUCCESS', 'payouts', $3)`,
        [
          `Fixed Chit Payout Completed (${payoutCode})`,
          `Disbursed ₹${(membership.payout_amount_paise / 100).toLocaleString('en-IN')} for Month ${membership.withdrawal_month}.`,
          payoutId,
        ],
      );

      await recordAuditLog(
        {
          user: req.user,
          action: 'FIXED_PAYOUT_DISBURSED',
          entityType: 'payouts',
          entityId: payoutId,
          details: {
            fixedCustomerId: id,
            customerId: membership.customer_id,
            payoutAmountPaise: membership.payout_amount_paise,
            withdrawalMonth: membership.withdrawal_month,
          },
          ipAddress: req.ip,
        },
        client,
      );

      return { payout };
    });

    if ('error' in outcome) {
      res.status(outcome.errorStatus!).json({ error: outcome.error });
      return;
    }

    res.status(201).json({ payout: outcome.payout });
  },
);

fixedChitRouter.delete(
  '/groups/:id',
  requireAuth,
  requirePermission('fixed_chit.manage'),
  async (req: AuthenticatedRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid Fixed Chit group ID.' });
      return;
    }

    const outcome = await runPgTransaction(async (client) => {
      const group = await pgQueryOne<{ id: number; group_code: string; group_name: string }>(
        'SELECT id, group_code, group_name FROM fixed_groups WHERE id = $1 FOR UPDATE',
        [id],
        client,
      );
      if (!group) {
        return { errorStatus: 404, error: 'Fixed Chit group not found.' };
      }

      const memCnt = await pgQueryOne<{ cnt: number }>(
        'SELECT COUNT(*) AS cnt FROM fixed_customers WHERE group_id = $1',
        [id],
        client,
      );
      if ((memCnt?.cnt ?? 0) > 0) {
        return {
          errorStatus: 409,
          error: `Cannot delete Fixed Chit group ${group.group_name} because ${memCnt!.cnt} member record(s) exist. Remove eligible unpaid memberships first.`,
        };
      }

      await client.query('DELETE FROM fixed_groups WHERE id = $1', [id]);
      await recordAuditLog(
        {
          user: req.user,
          action: 'FIXED_GROUP_DELETED',
          entityType: 'fixed_groups',
          entityId: id,
          details: { groupCode: group.group_code, groupName: group.group_name },
          ipAddress: req.ip,
        },
        client,
      );

      return { deleted: true, group };
    });

    if ('error' in outcome) {
      res.status(outcome.errorStatus!).json({ error: outcome.error });
      return;
    }
    res.json({ ok: true, deletedGroup: outcome.group });
  },
);

fixedChitRouter.delete(
  '/memberships/:id',
  requireAuth,
  requirePermission('fixed_chit.manage'),
  async (req: AuthenticatedRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid membership ID.' });
      return;
    }

    const outcome = await runPgTransaction(async (client) => {
      const membership = await pgQueryOne<{
        id: number;
        membership_code: string;
        customer_id: number;
        group_id: number;
      }>('SELECT id, membership_code, customer_id, group_id FROM fixed_customers WHERE id = $1 FOR UPDATE', [id], client);
      if (!membership) {
        return { errorStatus: 404, error: 'Fixed Chit membership not found.' };
      }

      const deps = await pgQueryOne<{ pay_cnt: number; payout_cnt: number }>(
        `SELECT
          (SELECT COUNT(*) FROM payments WHERE fixed_customer_id = $1) AS pay_cnt,
          (SELECT COUNT(*) FROM payouts WHERE fixed_customer_id = $1) AS payout_cnt`,
        [id],
        client,
      );
      if ((deps?.pay_cnt ?? 0) > 0 || (deps?.payout_cnt ?? 0) > 0) {
        return {
          errorStatus: 409,
          error: `Cannot remove membership ${membership.membership_code} because ${deps?.pay_cnt ?? 0} payment(s) and ${deps?.payout_cnt ?? 0} payout(s) exist for accounting integrity.`,
        };
      }

      await client.query(
        `DELETE FROM shared_due_allocations
         WHERE chit_category = 'FIXED'
           AND fixed_due_id IN (SELECT id FROM fixed_dues WHERE fixed_customer_id = $1)`,
        [id],
      );
      await client.query(
        `DELETE FROM shared_membership_share_history
         WHERE chit_category = 'FIXED' AND fixed_customer_id = $1`,
        [id],
      );
      await client.query('DELETE FROM fixed_dues WHERE fixed_customer_id = $1', [id]);
      await client.query('DELETE FROM fixed_customers WHERE id = $1', [id]);

      await recordAuditLog(
        {
          user: req.user,
          action: 'FIXED_MEMBER_DELETED',
          entityType: 'fixed_customers',
          entityId: id,
          details: { membershipCode: membership.membership_code, groupId: membership.group_id },
          ipAddress: req.ip,
        },
        client,
      );

      return { deleted: true, membership };
    });

    if ('error' in outcome) {
      res.status(outcome.errorStatus!).json({ error: outcome.error });
      return;
    }
    res.json({ ok: true, deletedMembership: outcome.membership });
  },
);
