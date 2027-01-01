import {
  FIXED_CAPACITY,
  getMinimumPlanCapacity,
  getMinimumPlanDuration,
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
import { FIXED_E_PLAN_LIST, FIXED_E_PLANS, FIXED_E_SERIES_META } from '../../shared/fixedChitData';
import {
  computeMonthlyDueDate15th,
  generateFixedRegistrationPreview,
  validateSeriesMultiplierConsistency,
} from '../../shared/fixedChitEngine';
import type { FixedPlanCode, FixedScheduleRow, FixedSeriesCode } from '../../shared/types';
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

async function loadGroupScheduleFromDb(
  groupId: number,
  seriesCode: FixedSeriesCode,
  planCode: FixedPlanCode,
  client?: PoolClient,
): Promise<FixedScheduleRow[]> {
  if (seriesCode !== 'E') {
    return loadScheduleFromDb(client);
  }
  const rows = await pgQuery<{
    id: number;
    month_number: number;
    before_amount_paise: number;
    after_amount_paise: number;
    payout_amount_paise: number;
    is_extension: boolean;
  }>(
    `SELECT id, month_number, before_amount_paise, after_amount_paise, payout_amount_paise, is_extension
     FROM fixed_group_schedule
     WHERE fixed_group_id = $1
     ORDER BY month_number ASC`,
    [groupId],
    client,
  );
  if (rows.length > 0) {
    return rows.map((r) => ({
      id: r.id,
      seriesCode: 'E',
      monthNumber: r.month_number,
      beforeAmountPaise: Number(r.before_amount_paise),
      afterAmountPaise: Number(r.after_amount_paise),
      payoutAmountPaise: Number(r.payout_amount_paise),
      isExtension: Boolean(r.is_extension),
    }));
  }
  const plan = FIXED_E_PLANS[planCode === 'E25' ? 'E25' : 'E20'];
  return plan.initialSchedule.map((row) => ({ ...row, seriesCode: 'E' as const }));
}

const extensionScheduleItemSchema = z.object({
  monthNumber: z.number().int().min(21),
  beforeAmountPaise: z.number().int().positive().refine((v) => v % 100 === 0, {
    message: 'Before-lift amount must be in whole rupees.',
  }),
  afterAmountPaise: z.number().int().positive().refine((v) => v % 100 === 0, {
    message: 'After-lift amount must be in whole rupees.',
  }),
  payoutAmountPaise: z.number().int().positive().refine((v) => v % 100 === 0, {
    message: 'Payout (Sum Assured / Bid Amount) must be in whole rupees.',
  }),
  notes: z.string().trim().max(300).optional().nullable(),
});

fixedChitRouter.get('/series', requireAuth, requirePermission('fixed_chit.view'), async (_req, res) => {
  const series = await pgQuery('SELECT * FROM fixed_series ORDER BY multiplier_from_a ASC');
  const schedule = await loadScheduleFromDb();
  const consistency = validateSeriesMultiplierConsistency(schedule);
  res.json({
    series,
    schedule,
    consistency,
    eSeriesMeta: FIXED_E_SERIES_META,
    eSeriesPlans: FIXED_E_PLAN_LIST,
  });
});

fixedChitRouter.get('/groups', requireAuth, requirePermission('fixed_chit.view'), async (_req, res) => {
  const rawGroups = await pgQuery<{ group_name: string; active_members: number; plan_code?: string } & Record<string, unknown>>(
    `SELECT fg.*, fs.name as series_name, fs.chit_value_paise, fs.payout_paise, fs.company_cut_paise,
            (SELECT COUNT(*) FROM fixed_customers fc WHERE fc.group_id = fg.id AND fc.membership_status != 'CANCELLED') as member_count,
            (SELECT COUNT(*) FROM fixed_customers fc WHERE fc.group_id = fg.id AND fc.membership_status = 'ACTIVE') as active_members,
            (SELECT COUNT(*) FROM fixed_customers fc WHERE fc.group_id = fg.id AND fc.membership_status = 'COMPLETED') as completed_members,
            (SELECT STRING_AGG(fc.withdrawal_month::text, ',' ORDER BY fc.id) FROM fixed_customers fc WHERE fc.group_id = fg.id AND fc.membership_status != 'CANCELLED') as taken_months_csv
     FROM fixed_groups fg
     JOIN fixed_series fs ON fs.series_code = fg.series_code
     ORDER BY fg.id DESC`,
  );

  const enriched = rawGroups.map((g) => {
    const minMembers = getMinimumPlanCapacity((g.plan_code as FixedPlanCode | undefined) ?? 'STANDARD_20');
    const activeMembers = Number(g.active_members ?? 0);
    return {
      ...g,
      min_members: minMembers,
      minimum_requirement_met: activeMembers >= minMembers,
    };
  });

  res.json({ groups: sortFixedGroupsNaturally(enriched) });
});

fixedChitRouter.post(
  '/groups',
  requireAuth,
  requirePermission('fixed_chit.manage'),
  async (req: AuthenticatedRequest, res) => {
    const schema = z.object({
      seriesCode: z.enum(['A', 'B', 'C', 'D', 'E']),
      planCode: z.enum(['STANDARD_20', 'E20', 'E25']).optional(),
      groupNumber: z.number().int().positive().optional(),
      startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      enforceUniqueWithdrawalMonth: z.boolean().default(false),
      durationMonths: z.number().int().min(20).optional(),
      memberCapacity: z.number().int().min(20).optional(),
      extensionReason: z.string().trim().max(500).optional(),
      extensionSchedules: z.array(extensionScheduleItemSchema).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid Fixed Chit group details', issues: parsed.error.issues });
      return;
    }

    const d = parsed.data;
    const planCode: FixedPlanCode = d.seriesCode === 'E' ? (d.planCode as FixedPlanCode) : 'STANDARD_20';
    if (d.seriesCode === 'E' && planCode !== 'E20' && planCode !== 'E25') {
      res.status(400).json({ error: 'Series E requires selecting planCode E20 or E25.' });
      return;
    }
    if (d.seriesCode !== 'E' && d.planCode && d.planCode !== 'STANDARD_20') {
      res.status(400).json({ error: `Series ${d.seriesCode} uses STANDARD_20 plan only.` });
      return;
    }

    const minDuration = getMinimumPlanDuration(planCode);
    const minCapacity = getMinimumPlanCapacity(planCode);
    const durationMonths = d.durationMonths ?? minDuration;
    const memberCapacity = d.memberCapacity ?? minCapacity;

    if (d.seriesCode !== 'E' && durationMonths !== 20) {
      res.status(400).json({ error: `Series ${d.seriesCode} has a fixed 20-month schedule duration.` });
      return;
    }
    if (durationMonths < minDuration) {
      res.status(400).json({ error: `${planCode} requires at least ${minDuration} months.` });
      return;
    }
    if (memberCapacity < minCapacity) {
      res.status(400).json({
        error: `Minimum membership requirement for Series ${d.seriesCode} (${planCode}) is ${minCapacity} members (received ${memberCapacity}).`,
      });
      return;
    }

    const extMap = new Map<number, z.infer<typeof extensionScheduleItemSchema>>();
    for (const item of d.extensionSchedules ?? []) {
      if (extMap.has(item.monthNumber)) {
        res.status(400).json({ error: `Duplicate schedule entry for Month ${item.monthNumber}.` });
        return;
      }
      extMap.set(item.monthNumber, item);
    }

    if (durationMonths > minDuration) {
      for (let m = minDuration + 1; m <= durationMonths; m++) {
        if (!extMap.has(m)) {
          res.status(400).json({
            error: `Explicit monthly installment and payout configuration is required for Month ${m}. Extended months never auto-copy the previous final month.`,
          });
          return;
        }
      }
    }

    const actorUserId = getActorUserId(req.user);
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
        `INSERT INTO fixed_groups (
          id, group_code, group_name, series_code, plan_code, duration_months, member_capacity, start_date, enforce_unique_withdrawal_month
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
        RETURNING *`,
        [
          createdId,
          groupCode,
          name,
          d.seriesCode,
          planCode,
          durationMonths,
          memberCapacity,
          d.startDate,
          d.enforceUniqueWithdrawalMonth,
        ],
        client,
      );

      if (d.seriesCode === 'E') {
        const basePlan = FIXED_E_PLANS[planCode === 'E25' ? 'E25' : 'E20'];
        for (const baseRow of basePlan.initialSchedule) {
          await client.query(
            `INSERT INTO fixed_group_schedule (
              fixed_group_id, month_number, before_amount_paise, after_amount_paise, payout_amount_paise, is_extension, notes, created_by
            ) VALUES ($1, $2, $3, $4, $5, FALSE, $6, $7)`,
            [
              createdId,
              baseRow.monthNumber,
              baseRow.beforeAmountPaise,
              baseRow.afterAmountPaise,
              baseRow.payoutAmountPaise ?? 0,
              `${planCode} standard schedule`,
              actorUserId,
            ],
          );
        }
        for (let m = minDuration + 1; m <= durationMonths; m++) {
          const ext = extMap.get(m)!;
          await client.query(
            `INSERT INTO fixed_group_schedule (
              fixed_group_id, month_number, before_amount_paise, after_amount_paise, payout_amount_paise, is_extension, notes, created_by
            ) VALUES ($1, $2, $3, $4, $5, TRUE, $6, $7)`,
            [
              createdId,
              m,
              ext.beforeAmountPaise,
              ext.afterAmountPaise,
              ext.payoutAmountPaise,
              ext.notes ?? d.extensionReason ?? 'Initial extended month schedule',
              actorUserId,
            ],
          );
          await client.query(
            `INSERT INTO fixed_group_extension_logs (
              fixed_group_id, action_type, previous_duration_months, new_duration_months,
              previous_capacity, new_capacity, month_number, before_amount_paise,
              after_amount_paise, payout_amount_paise, reason, changed_by
            ) VALUES ($1, 'EXTEND_MONTH', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
            [
              createdId,
              minDuration,
              durationMonths,
              minCapacity,
              memberCapacity,
              m,
              ext.beforeAmountPaise,
              ext.afterAmountPaise,
              ext.payoutAmountPaise,
              d.extensionReason || `Initial group creation with Month ${m}`,
              actorUserId,
            ],
          );
        }
        if (durationMonths === minDuration && memberCapacity > minCapacity) {
          await client.query(
            `INSERT INTO fixed_group_extension_logs (
              fixed_group_id, action_type, previous_duration_months, new_duration_months,
              previous_capacity, new_capacity, reason, changed_by
            ) VALUES ($1, 'EXTEND_CAPACITY', $2, $3, $4, $5, $6, $7)`,
            [
              createdId,
              minDuration,
              durationMonths,
              minCapacity,
              memberCapacity,
              d.extensionReason || `Initial group creation with ${memberCapacity} member capacity`,
              actorUserId,
            ],
          );
        }
      }

      await recordAuditLog(
        {
          user: req.user,
          action: 'FIXED_GROUP_CREATED',
          entityType: 'fixed_groups',
          entityId: createdId,
          details: {
            groupCode,
            seriesCode: d.seriesCode,
            planCode,
            durationMonths,
            memberCapacity,
            groupName: name,
          },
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

fixedChitRouter.get('/groups/:id/schedule', requireAuth, requirePermission('fixed_chit.view'), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id <= 0) {
    res.status(400).json({ error: 'Invalid Fixed Chit group ID.' });
    return;
  }

  const group = await pgQueryOne<{
    id: number;
    group_code: string;
    group_name: string;
    series_code: FixedSeriesCode;
    plan_code: FixedPlanCode;
    duration_months: number;
    member_capacity: number;
    start_date: string;
    status: string;
  }>(
    `SELECT fg.*, fs.name as series_name, fs.chit_value_paise
     FROM fixed_groups fg
     JOIN fixed_series fs ON fs.series_code = fg.series_code
     WHERE fg.id = $1`,
    [id],
  );

  if (!group) {
    res.status(404).json({ error: 'Fixed Chit group not found.' });
    return;
  }

  if (group.series_code === 'E') {
    const schedule = await loadGroupScheduleFromDb(group.id, 'E', group.plan_code);
    const extensionLogs = await pgQuery(
      `SELECT l.*, u.full_name as changed_by_name
       FROM fixed_group_extension_logs l
       LEFT JOIN users u ON u.id = l.changed_by
       WHERE l.fixed_group_id = $1
       ORDER BY l.id DESC`,
      [id],
    );
    res.json({
      group,
      plan: FIXED_E_PLANS[group.plan_code === 'E25' ? 'E25' : 'E20'],
      schedule,
      extensionLogs,
    });
    return;
  }

  const allSchedule = await loadScheduleFromDb();
  const schedule = allSchedule.filter((r) => r.seriesCode === group.series_code);
  res.json({ group, plan: null, schedule, extensionLogs: [] });
});

fixedChitRouter.post(
  '/groups/:id/extend',
  requireAuth,
  requirePermission('fixed_chit.manage'),
  async (req: AuthenticatedRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid Fixed Chit group ID.' });
      return;
    }

    const schema = z.object({
      newDurationMonths: z.number().int().min(20).optional(),
      newMemberCapacity: z.number().int().min(20).optional(),
      extensionSchedules: z.array(extensionScheduleItemSchema).optional(),
      applyToExistingActiveMembers: z.boolean().default(false),
      reason: z.string().trim().min(5, 'Enter an audit reason (min 5 characters) for this extension.').max(500),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid extension details.' });
      return;
    }

    const d = parsed.data;
    const actorUserId = getActorUserId(req.user);

    const outcome = await runPgTransaction(async (client) => {
      const group = await pgQueryOne<{
        id: number;
        group_code: string;
        group_name: string;
        series_code: FixedSeriesCode;
        plan_code: FixedPlanCode;
        duration_months: number;
        member_capacity: number;
        start_date: string;
      }>('SELECT * FROM fixed_groups WHERE id = $1 FOR UPDATE', [id], client);

      if (!group) {
        return { errorStatus: 404, error: 'Fixed Chit group not found.' };
      }
      if (group.series_code !== 'E') {
        return { errorStatus: 400, error: 'Only Series E groups (E-20 and E-25) support duration and capacity expansion.' };
      }

      const prevDuration = Number(group.duration_months);
      const prevCapacity = Number(group.member_capacity);
      const nextDuration = d.newDurationMonths ?? prevDuration;
      const nextCapacity = d.newMemberCapacity ?? prevCapacity;

      if (nextDuration < prevDuration) {
        return { errorStatus: 400, error: `Duration cannot be reduced below current ${prevDuration} months.` };
      }
      if (nextCapacity < prevCapacity) {
        return { errorStatus: 400, error: `Member capacity cannot be reduced below current ${prevCapacity} members.` };
      }
      if (nextDuration === prevDuration && nextCapacity === prevCapacity) {
        return { errorStatus: 400, error: 'Specify a higher duration or higher member capacity to expand this group.' };
      }

      const extMap = new Map<number, z.infer<typeof extensionScheduleItemSchema>>();
      for (const item of d.extensionSchedules ?? []) {
        if (item.monthNumber <= prevDuration || item.monthNumber > nextDuration) {
          return {
            errorStatus: 400,
            error: `Extension schedule Month ${item.monthNumber} is outside newly added months ${prevDuration + 1}..${nextDuration}.`,
          };
        }
        if (extMap.has(item.monthNumber)) {
          return { errorStatus: 400, error: `Duplicate schedule entry for Month ${item.monthNumber}.` };
        }
        extMap.set(item.monthNumber, item);
      }

      if (nextDuration > prevDuration) {
        for (let m = prevDuration + 1; m <= nextDuration; m++) {
          if (!extMap.has(m)) {
            return {
              errorStatus: 400,
              error: `Explicit before/after installment and payout figures are required for added Month ${m}. Never auto-copy the previous final month.`,
            };
          }
        }
      }

      const updatedGroup = await pgQueryOne(
        `UPDATE fixed_groups
         SET duration_months = $1,
             member_capacity = $2,
             updated_at = NOW()
         WHERE id = $3
         RETURNING *`,
        [nextDuration, nextCapacity, id],
        client,
      );

      for (let m = prevDuration + 1; m <= nextDuration; m++) {
        const ext = extMap.get(m)!;
        await client.query(
          `INSERT INTO fixed_group_schedule (
            fixed_group_id, month_number, before_amount_paise, after_amount_paise, payout_amount_paise, is_extension, notes, created_by
          ) VALUES ($1, $2, $3, $4, $5, TRUE, $6, $7)`,
          [
            id,
            m,
            ext.beforeAmountPaise,
            ext.afterAmountPaise,
            ext.payoutAmountPaise,
            ext.notes ?? d.reason,
            actorUserId,
          ],
        );

        await client.query(
          `INSERT INTO fixed_group_extension_logs (
            fixed_group_id, action_type, previous_duration_months, new_duration_months,
            previous_capacity, new_capacity, month_number, before_amount_paise,
            after_amount_paise, payout_amount_paise, reason, changed_by
          ) VALUES ($1, 'EXTEND_MONTH', $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
          [
            id,
            prevDuration,
            nextDuration,
            prevCapacity,
            nextCapacity,
            m,
            ext.beforeAmountPaise,
            ext.afterAmountPaise,
            ext.payoutAmountPaise,
            d.reason,
            actorUserId,
          ],
        );
      }

      if (nextCapacity > prevCapacity) {
        await client.query(
          `INSERT INTO fixed_group_extension_logs (
            fixed_group_id, action_type, previous_duration_months, new_duration_months,
            previous_capacity, new_capacity, reason, changed_by
          ) VALUES ($1, 'EXTEND_CAPACITY', $2, $3, $4, $5, $6, $7)`,
          [id, prevDuration, nextDuration, prevCapacity, nextCapacity, d.reason, actorUserId],
        );
      }

      let updatedActiveMembersCount = 0;
      if (nextDuration > prevDuration && d.applyToExistingActiveMembers) {
        const activeMembers = await pgQuery<{
          id: number;
          customer_id: number;
          slot_holder_name: string | null;
          secondary_customer_id: number | null;
          secondary_slot_holder_name: string | null;
          is_shared: boolean;
          primary_share_pct: number;
          withdrawal_month: number | null;
          total_payable_paise: number;
        }>(
          `SELECT id, customer_id, slot_holder_name, secondary_customer_id, secondary_slot_holder_name,
                  is_shared, primary_share_pct, withdrawal_month, total_payable_paise
           FROM fixed_customers
           WHERE group_id = $1 AND membership_status = 'ACTIVE'
           FOR UPDATE`,
          [id],
          client,
        );

        for (const mem of activeMembers) {
          let addedPaise = 0;
          for (let m = prevDuration + 1; m <= nextDuration; m++) {
            const existsDue = await pgQueryOne<{ id: number }>(
              'SELECT id FROM fixed_dues WHERE fixed_customer_id = $1 AND month_number = $2',
              [mem.id, m],
              client,
            );
            if (existsDue) continue;
            const ext = extMap.get(m)!;
            const isAfter = mem.withdrawal_month !== null && m >= mem.withdrawal_month;
            const installmentPaise = isAfter ? ext.afterAmountPaise : ext.beforeAmountPaise;
            const installmentType = isAfter ? 'AFTER' : 'BEFORE';
            const dueDate = computeMonthlyDueDate15th(group.start_date, m);
            const insertedDue = await pgQueryOne<{ id: number }>(
              `INSERT INTO fixed_dues (
                fixed_customer_id, customer_id, series_code, month_number, due_date,
                installment_type, installment_paise, amount_paid_paise, status, is_withdrawal_month
              ) VALUES ($1, $2, $3, $4, $5, $6, $7, 0, 'PENDING', $8)
              RETURNING id`,
              [
                mem.id,
                mem.customer_id,
                group.series_code,
                m,
                dueDate,
                installmentType,
                installmentPaise,
                mem.withdrawal_month === m,
              ],
              client,
            );
            if (mem.is_shared && mem.secondary_customer_id && insertedDue) {
              await upsertSharedDueAllocationsInTx({
                client,
                chitCategory: 'FIXED',
                dueId: insertedDue.id,
                totalInstallmentPaise: installmentPaise,
                primaryCustomerId: mem.customer_id,
                primarySlotHolderName: mem.slot_holder_name,
                secondaryCustomerId: mem.secondary_customer_id,
                secondarySlotHolderName: mem.secondary_slot_holder_name,
                primarySharePct: mem.primary_share_pct,
                status: 'PENDING',
              });
            }
            addedPaise += installmentPaise;
          }
          if (addedPaise > 0) {
            await client.query(
              `UPDATE fixed_customers SET total_payable_paise = total_payable_paise + $1, updated_at = NOW() WHERE id = $2`,
              [addedPaise, mem.id],
            );
            updatedActiveMembersCount += 1;
          }
        }
      }

      await recordAuditLog(
        {
          user: req.user,
          action: 'FIXED_GROUP_EXTENDED',
          entityType: 'fixed_groups',
          entityId: id,
          details: {
            groupCode: group.group_code,
            planCode: group.plan_code,
            previousDurationMonths: prevDuration,
            newDurationMonths: nextDuration,
            previousCapacity: prevCapacity,
            newCapacity: nextCapacity,
            applyToExistingActiveMembers: d.applyToExistingActiveMembers,
            updatedActiveMembersCount,
            reason: d.reason,
          },
          ipAddress: req.ip,
        },
        client,
      );

      const schedule = await loadGroupScheduleFromDb(id, 'E', group.plan_code, client);
      return { group: updatedGroup, schedule, updatedActiveMembersCount };
    });

    if ('error' in outcome) {
      res.status(outcome.errorStatus!).json({ error: outcome.error });
      return;
    }
    res.json(outcome);
  },
);

fixedChitRouter.patch(
  '/groups/:id/schedule/:monthNumber',
  requireAuth,
  requirePermission('fixed_chit.manage'),
  async (req: AuthenticatedRequest, res) => {
    const id = Number(req.params.id);
    const monthNumber = Number(req.params.monthNumber);
    if (!Number.isSafeInteger(id) || id <= 0 || !Number.isSafeInteger(monthNumber) || monthNumber < 21) {
      res.status(400).json({ error: 'Invalid group ID or extension month number.' });
      return;
    }

    const schema = z.object({
      beforeAmountPaise: z.number().int().positive().refine((v) => v % 100 === 0, {
        message: 'Before-lift amount must be in whole rupees.',
      }),
      afterAmountPaise: z.number().int().positive().refine((v) => v % 100 === 0, {
        message: 'After-lift amount must be in whole rupees.',
      }),
      payoutAmountPaise: z.number().int().positive().refine((v) => v % 100 === 0, {
        message: 'Payout amount must be in whole rupees.',
      }),
      reason: z.string().trim().min(5, 'Enter an audit reason (min 5 characters).').max(500),
      notes: z.string().trim().max(300).optional().nullable(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid extension schedule details.' });
      return;
    }

    const d = parsed.data;
    const actorUserId = getActorUserId(req.user);

    const outcome = await runPgTransaction(async (client) => {
      const group = await pgQueryOne<{
        id: number;
        series_code: FixedSeriesCode;
        plan_code: FixedPlanCode;
        duration_months: number;
        member_capacity: number;
      }>('SELECT id, series_code, plan_code, duration_months, member_capacity FROM fixed_groups WHERE id = $1 FOR UPDATE', [id], client);

      if (!group) {
        return { errorStatus: 404, error: 'Fixed Chit group not found.' };
      }
      if (group.series_code !== 'E') {
        return { errorStatus: 400, error: 'Only Series E extension schedules can be edited.' };
      }

      const scheduleRow = await pgQueryOne<{ id: number; is_extension: boolean }>(
        'SELECT id, is_extension FROM fixed_group_schedule WHERE fixed_group_id = $1 AND month_number = $2 FOR UPDATE',
        [id, monthNumber],
        client,
      );
      if (!scheduleRow) {
        return { errorStatus: 404, error: `Schedule entry for Month ${monthNumber} not found.` };
      }
      if (!scheduleRow.is_extension) {
        return { errorStatus: 400, error: 'Standard initial plan months cannot be altered; only added extension months can be edited.' };
      }

      const paidPayoutConflict = await pgQueryOne<{ cnt: number }>(
        `SELECT COUNT(*) AS cnt FROM fixed_customers
         WHERE group_id = $1 AND withdrawal_month = $2 AND payout_status = 'PAID'`,
        [id, monthNumber],
        client,
      );
      if ((paidPayoutConflict?.cnt ?? 0) > 0) {
        return {
          errorStatus: 409,
          error: `Cannot alter Month ${monthNumber} payout schedule because a payout for Month ${monthNumber} has already been disbursed.`,
        };
      }

      const affectedDues = await pgQuery<{
        id: number;
        fixed_customer_id: number;
        customer_id: number;
        installment_type: string;
        installment_paise: number;
        amount_paid_paise: number;
        slot_holder_name: string | null;
        secondary_customer_id: number | null;
        secondary_slot_holder_name: string | null;
        is_shared: boolean;
        primary_share_pct: number;
      }>(
        `SELECT fd.id, fd.fixed_customer_id, fd.customer_id, fd.installment_type, fd.installment_paise, fd.amount_paid_paise,
                fc.slot_holder_name, fc.secondary_customer_id, fc.secondary_slot_holder_name, fc.is_shared, fc.primary_share_pct
         FROM fixed_dues fd
         JOIN fixed_customers fc ON fc.id = fd.fixed_customer_id
         WHERE fc.group_id = $1 AND fd.month_number = $2
         FOR UPDATE`,
        [id, monthNumber],
        client,
      );

      for (const due of affectedDues) {
        const nextInst = due.installment_type === 'AFTER' ? d.afterAmountPaise : d.beforeAmountPaise;
        if (due.amount_paid_paise > nextInst) {
          return {
            errorStatus: 409,
            error: `Cannot reduce Month ${monthNumber} installment below ₹${(due.amount_paid_paise / 100).toLocaleString('en-IN')} already collected.`,
          };
        }
      }

      await client.query(
        `UPDATE fixed_group_schedule
         SET before_amount_paise = $1,
             after_amount_paise = $2,
             payout_amount_paise = $3,
             notes = COALESCE($4, notes),
             updated_at = NOW()
         WHERE id = $5`,
        [d.beforeAmountPaise, d.afterAmountPaise, d.payoutAmountPaise, d.notes ?? null, scheduleRow.id],
      );

      for (const due of affectedDues) {
        const nextInst = due.installment_type === 'AFTER' ? d.afterAmountPaise : d.beforeAmountPaise;
        const delta = nextInst - Number(due.installment_paise);
        const nextStatus = due.amount_paid_paise >= nextInst ? 'PAID' : due.amount_paid_paise > 0 ? 'PARTIALLY_PAID' : 'PENDING';
        await client.query(
          `UPDATE fixed_dues SET installment_paise = $1, status = $2, updated_at = NOW() WHERE id = $3`,
          [nextInst, nextStatus, due.id],
        );
        if (due.is_shared && due.secondary_customer_id && due.amount_paid_paise === 0) {
          await upsertSharedDueAllocationsInTx({
            client,
            chitCategory: 'FIXED',
            dueId: due.id,
            totalInstallmentPaise: nextInst,
            primaryCustomerId: due.customer_id,
            primarySlotHolderName: due.slot_holder_name,
            secondaryCustomerId: due.secondary_customer_id,
            secondarySlotHolderName: due.secondary_slot_holder_name,
            primarySharePct: due.primary_share_pct,
            status: nextStatus,
          });
        }
        if (delta !== 0) {
          await client.query(
            `UPDATE fixed_customers SET total_payable_paise = total_payable_paise + $1, updated_at = NOW() WHERE id = $2`,
            [delta, due.fixed_customer_id],
          );
        }
      }

      await client.query(
        `UPDATE fixed_customers
         SET payout_amount_paise = $1, updated_at = NOW()
         WHERE group_id = $2 AND withdrawal_month = $3 AND payout_status != 'PAID'`,
        [d.payoutAmountPaise, id, monthNumber],
      );

      await client.query(
        `INSERT INTO fixed_group_extension_logs (
          fixed_group_id, action_type, previous_duration_months, new_duration_months,
          previous_capacity, new_capacity, month_number, before_amount_paise,
          after_amount_paise, payout_amount_paise, reason, changed_by
        ) VALUES ($1, 'UPDATE_EXTENSION_SCHEDULE', $2, $2, $3, $3, $4, $5, $6, $7, $8, $9)`,
        [
          id,
          group.duration_months,
          group.member_capacity,
          monthNumber,
          d.beforeAmountPaise,
          d.afterAmountPaise,
          d.payoutAmountPaise,
          d.reason,
          actorUserId,
        ],
      );

      await recordAuditLog(
        {
          user: req.user,
          action: 'FIXED_GROUP_EXTENSION_SCHEDULE_UPDATED',
          entityType: 'fixed_group_schedule',
          entityId: scheduleRow.id,
          details: {
            groupId: id,
            monthNumber,
            beforeAmountPaise: d.beforeAmountPaise,
            afterAmountPaise: d.afterAmountPaise,
            payoutAmountPaise: d.payoutAmountPaise,
            reason: d.reason,
          },
          ipAddress: req.ip,
        },
        client,
      );

      const schedule = await loadGroupScheduleFromDb(id, 'E', group.plan_code, client);
      return { schedule };
    });

    if ('error' in outcome) {
      res.status(outcome.errorStatus!).json({ error: outcome.error });
      return;
    }
    res.json(outcome);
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
  const planCode = req.query.planCode ? (String(req.query.planCode) as FixedPlanCode) : undefined;
  const groupId = req.query.groupId ? Number(req.query.groupId) : null;
  const rawMonth = req.query.withdrawalMonth;
  const withdrawalMonth =
    rawMonth === undefined || rawMonth === '' || rawMonth === 'null' ? null : Number(rawMonth);
  const startDate = String(req.query.startDate || businessNow().date);

  try {
    let scheduleDb: FixedScheduleRow[];
    let durationMonths: number | undefined;
    let resolvedSeries = seriesCode;
    let resolvedPlan = planCode;

    if (groupId && Number.isSafeInteger(groupId) && groupId > 0) {
      const group = await pgQueryOne<{
        id: number;
        series_code: FixedSeriesCode;
        plan_code: FixedPlanCode;
        duration_months: number;
      }>('SELECT id, series_code, plan_code, duration_months FROM fixed_groups WHERE id = $1', [groupId]);
      if (!group) {
        res.status(404).json({ error: 'Fixed Chit group not found' });
        return;
      }
      resolvedSeries = group.series_code;
      resolvedPlan = group.plan_code;
      durationMonths = Number(group.duration_months);
      scheduleDb = await loadGroupScheduleFromDb(group.id, group.series_code, group.plan_code);
    } else if (seriesCode === 'E') {
      const selectedPlan = planCode === 'E25' ? 'E25' : 'E20';
      resolvedPlan = selectedPlan;
      durationMonths = req.query.durationMonths ? Number(req.query.durationMonths) : getMinimumPlanDuration(selectedPlan);
      scheduleDb = FIXED_E_PLANS[selectedPlan].initialSchedule.map((r) => ({ ...r, seriesCode: 'E' as const }));
    } else {
      scheduleDb = await loadScheduleFromDb();
    }

    const preview = generateFixedRegistrationPreview(resolvedSeries, withdrawalMonth, scheduleDb, {
      durationMonths,
      planCode: resolvedPlan,
    });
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
            fg.group_name, fg.group_code, fg.plan_code, fg.duration_months, fg.member_capacity, fs.chit_value_paise,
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
        .min(2, 'Month 1 is reserved for the company. Choose Month 2+ or leave unassigned.')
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
          plan_code: FixedPlanCode;
          duration_months: number;
          member_capacity: number;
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

        const groupCapacity = Number(group.member_capacity || FIXED_CAPACITY);
        const groupDuration = Number(group.duration_months || 20);
        const seats = await pgQueryOne<{ used: number }>(
          `SELECT COUNT(*) AS used
           FROM fixed_customers WHERE group_id = $1 AND membership_status != 'CANCELLED'`,
          [group.id],
          client,
        );
        const usedSeats = seats?.used ?? 0;

        if (usedSeats >= groupCapacity) {
          throw new EnrollmentValidationError(
            `${group.group_name} is full (${usedSeats}/${groupCapacity} members). Expand member capacity or open another group.`,
            409,
          );
        }

        const withdrawalMonth = d.withdrawalMonth ?? null;
        if (withdrawalMonth !== null && (withdrawalMonth < 2 || withdrawalMonth > groupDuration)) {
          throw new EnrollmentValidationError(
            `Month 1 is reserved for the company. Choose Month 2–${groupDuration} or leave unassigned.`,
            400,
          );
        }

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

        const scheduleDb = await loadGroupScheduleFromDb(group.id, group.series_code, group.plan_code, client);
        const preview = generateFixedRegistrationPreview(group.series_code, withdrawalMonth, scheduleDb, {
          durationMonths: groupDuration,
          planCode: group.plan_code,
        });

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
            plan_code: group.plan_code,
            duration_months: groupDuration,
            member_capacity: groupCapacity,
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
            fg.group_name, fg.group_code, fg.plan_code, fg.duration_months, fg.member_capacity, fs.chit_value_paise, fs.company_cut_paise,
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
  const dues = rawDues.map((d) => {
    const dueBalancePaise = Math.max(0, Number((d as { balance_paise?: number }).balance_paise ?? 0));
    return {
      ...d,
      holder_allocations: (allocMap.get(Number(d.id)) ?? []).map((a) => ({
        ...a,
        balance_paise: Math.min(dueBalancePaise, Math.max(0, Number(a.balance_paise))),
      })),
    };
  });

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
        .min(2, 'Month 1 is reserved for the company. Choose Month 2+ or leave unassigned.')
        .nullable(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Withdrawal month must be Month 2 or later, or unassigned.',
      });
      return;
    }

    const nextMonth = parsed.data.withdrawalMonth;
    const outcome = await runPgTransaction(async (client) => {
      const membership = await pgQueryOne<{
        id: number;
        group_id: number;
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

      const group = await pgQueryOne<{
        id: number;
        series_code: FixedSeriesCode;
        plan_code: FixedPlanCode;
        duration_months: number;
      }>('SELECT id, series_code, plan_code, duration_months FROM fixed_groups WHERE id = $1', [membership.group_id], client);

      const durationMonths = Number(group?.duration_months || 20);
      if (nextMonth !== null && nextMonth > durationMonths) {
        return {
          errorStatus: 400,
          error: `Month 1 is reserved for the company. Choose Month 2–${durationMonths} or leave unassigned.`,
        };
      }

      const scheduleDb = await loadGroupScheduleFromDb(
        membership.group_id,
        membership.series_code,
        group?.plan_code || 'STANDARD_20',
        client,
      );
      const preview = generateFixedRegistrationPreview(membership.series_code, nextMonth, scheduleDb, {
        durationMonths,
        planCode: group?.plan_code,
      });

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

      let recomputedTotalPayablePaise = 0;
      for (const existing of existingDues) {
        const matched = preview.schedule.find((r) => r.monthNumber === existing.month_number);
        recomputedTotalPayablePaise += matched ? matched.installmentPaise : 0;
      }

      const updatedMembership = await pgQueryOne(
        `UPDATE fixed_customers
         SET withdrawal_month = $1,
             payout_amount_paise = $2,
             total_payable_paise = $3,
             updated_at = NOW()
         WHERE id = $4
         RETURNING *`,
        [nextMonth, preview.payoutPaise, recomputedTotalPayablePaise || preview.totalPayablePaise, id],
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
      effectiveFromMonth: z.number().int().min(1),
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

      await client.query('DELETE FROM fixed_group_extension_logs WHERE fixed_group_id = $1', [id]);
      await client.query('DELETE FROM fixed_group_schedule WHERE fixed_group_id = $1', [id]);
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

fixedChitRouter.patch(
  '/groups/:id/capacity',
  requireAuth,
  requirePermission('fixed_chit.manage'),
  async (req: AuthenticatedRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid Fixed Chit group ID.' });
      return;
    }
    const schema = z.object({
      memberCapacity: z.number().int().positive(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Enter a valid whole-number membership capacity.' });
      return;
    }

    const outcome = await runPgTransaction(async (client) => {
      const group = await pgQueryOne<{
        id: number;
        group_code: string;
        group_name: string;
        series_code: FixedSeriesCode;
        plan_code: FixedPlanCode;
        member_capacity: number;
      }>(
        'SELECT id, group_code, group_name, series_code, plan_code, member_capacity FROM fixed_groups WHERE id = $1 FOR UPDATE',
        [id],
        client,
      );
      if (!group) {
        return { errorStatus: 404, error: 'Fixed Chit group not found.' };
      }

      const minCapacity = getMinimumPlanCapacity(group.plan_code);
      if (parsed.data.memberCapacity < minCapacity) {
        return {
          errorStatus: 400,
          error: `Minimum membership capacity for ${group.group_name} (${group.series_code}) is ${minCapacity} members.`,
        };
      }

      const usedRow = await pgQueryOne<{ used: number }>(
        `SELECT COUNT(*) AS used FROM fixed_customers WHERE group_id = $1 AND membership_status != 'CANCELLED'`,
        [id],
        client,
      );
      const usedSeats = usedRow?.used ?? 0;
      if (parsed.data.memberCapacity < usedSeats) {
        return {
          errorStatus: 409,
          error: `Cannot reduce capacity to ${parsed.data.memberCapacity} because ${usedSeats} memberships are already enrolled.`,
        };
      }

      const updated = await pgQueryOne(
        `UPDATE fixed_groups SET member_capacity = $1, updated_at = NOW() WHERE id = $2 RETURNING *`,
        [parsed.data.memberCapacity, id],
        client,
      );
      await recordAuditLog(
        {
          user: req.user,
          action: 'FIXED_GROUP_CAPACITY_UPDATED',
          entityType: 'fixed_groups',
          entityId: id,
          details: {
            groupCode: group.group_code,
            previousCapacity: group.member_capacity,
            newCapacity: parsed.data.memberCapacity,
          },
          ipAddress: req.ip,
        },
        client,
      );
      return { group: updated };
    });

    if ('error' in outcome) {
      res.status(outcome.errorStatus!).json({ error: outcome.error });
      return;
    }
    res.json(outcome);
  },
);

fixedChitRouter.patch(
  '/groups/:id/status',
  requireAuth,
  requirePermission('fixed_chit.manage'),
  async (req: AuthenticatedRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid Fixed Chit group ID.' });
      return;
    }
    const schema = z.object({
      status: z.enum(['ACTIVE', 'COMPLETED', 'ARCHIVED']),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid group status.' });
      return;
    }

    const outcome = await runPgTransaction(async (client) => {
      const group = await pgQueryOne<{
        id: number;
        group_code: string;
        group_name: string;
        plan_code: FixedPlanCode;
        status: string;
      }>('SELECT id, group_code, group_name, plan_code, status FROM fixed_groups WHERE id = $1 FOR UPDATE', [id], client);
      if (!group) {
        return { errorStatus: 404, error: 'Fixed Chit group not found.' };
      }

      const minMembers = getMinimumPlanCapacity(group.plan_code);
      const countRow = await pgQueryOne<{ cnt: number }>(
        `SELECT COUNT(*) AS cnt FROM fixed_customers WHERE group_id = $1 AND membership_status != 'CANCELLED'`,
        [id],
        client,
      );
      const currentCount = countRow?.cnt ?? 0;

      if (parsed.data.status === 'COMPLETED' && currentCount < minMembers) {
        return {
          errorStatus: 409,
          error: `Minimum membership requirement not met for ${group.group_name}: current ${currentCount}, required minimum ${minMembers}.`,
        };
      }

      const updated = await pgQueryOne(
        `UPDATE fixed_groups SET status = $1, updated_at = NOW() WHERE id = $2 RETURNING *`,
        [parsed.data.status, id],
        client,
      );
      await recordAuditLog(
        {
          user: req.user,
          action: 'FIXED_GROUP_STATUS_UPDATED',
          entityType: 'fixed_groups',
          entityId: id,
          details: { groupCode: group.group_code, previousStatus: group.status, status: parsed.data.status },
          ipAddress: req.ip,
        },
        client,
      );
      return { group: updated };
    });

    if ('error' in outcome) {
      res.status(outcome.errorStatus!).json({ error: outcome.error });
      return;
    }
    res.json(outcome);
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
