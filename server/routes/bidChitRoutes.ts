import { bidMemberPaymentStatus } from '../../shared/bidMemberPayment';
import { businessNow } from '../../shared/businessDate';
import { Router } from 'express';
import type { PoolClient } from 'pg';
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
import { calculateBidMonth } from '../../shared/bidChitEngine';
import { getBidMinimumMemberCount } from '../../shared/bidChitData';
import { computeMonthlyDueDate15th } from '../../shared/fixedChitEngine';
import type { RoundingPolicy } from '../../shared/money';
import type { BidMethod, BidScheme, BidStandardScheduleRow } from '../../shared/types';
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

export const bidChitRouter = Router();

async function nextBidGroupNamePg(client?: PoolClient): Promise<string> {
  const row = await pgQueryOne<{ last: number }>(
    `SELECT COALESCE(MAX(CASE WHEN group_name ~ '^BID[0-9]+$' THEN SUBSTRING(group_name FROM 4)::integer ELSE 0 END), 0) AS last
     FROM bid_group`,
    [],
    client,
  );
  return 'BID' + ((row?.last ?? 0) + 1);
}

async function loadBidSchemeById(schemeId: number, client?: PoolClient): Promise<BidScheme> {
  const row = await pgQueryOne<{
    id: number;
    scheme_code: string;
    name: string;
    chit_value_paise: number;
    duration_months: number;
    base_installment_paise: number;
    bid_method: BidMethod;
    commission_bps: number;
    reserved_months_json: unknown;
  }>('SELECT * FROM bid_scheme WHERE id = $1', [schemeId], client);
  if (!row) throw new Error('Bid scheme not found');
  return {
    id: row.id,
    schemeCode: row.scheme_code,
    name: row.name,
    chitValuePaise: row.chit_value_paise,
    durationMonths: row.duration_months,
    baseInstallmentPaise: row.base_installment_paise,
    bidMethod: row.bid_method,
    commissionBps: row.commission_bps,
    reservedMonths: parseJsonValue<number[]>(row.reserved_months_json, []),
  };
}

async function loadStandardSchedule(schemeId: number, client?: PoolClient): Promise<BidStandardScheduleRow[]> {
  const rows = await pgQuery<{
    month_number: number;
    standard_bid_paise: number | null;
    is_reserved: boolean | number;
    notes: string | null;
  }>(
    `SELECT month_number, standard_bid_paise, is_reserved, notes
     FROM bid_standard_schedule
     WHERE scheme_id = $1
     ORDER BY month_number ASC`,
    [schemeId],
    client,
  );

  return rows.map((r) => ({
    monthNumber: r.month_number,
    standardBidPaise: r.standard_bid_paise,
    isReserved: Boolean(r.is_reserved),
    notes: r.notes,
  }));
}

bidChitRouter.get('/schemes', requireAuth, requirePermission('bid_chit.view'), async (_req, res) => {
  const schemes = (await pgQuery<Record<string, unknown>>('SELECT * FROM bid_scheme ORDER BY chit_value_paise ASC')).map(
    (s) => ({
      ...s,
      min_members: getBidMinimumMemberCount(s),
      reserved_months_json: toJsonString(s.reserved_months_json, '[]'),
    }),
  );
  const bid1L = await pgQueryOne<{ id: number }>(
    `SELECT id FROM bid_scheme WHERE scheme_code = 'BID_1L'`,
  );
  const standardSchedule = bid1L ? await loadStandardSchedule(bid1L.id) : [];
  res.json({ schemes, standardSchedule });
});

bidChitRouter.get('/groups', requireAuth, requirePermission('bid_chit.view'), async (_req, res) => {
  const rawGroups = await pgQuery<{
    scheme_code: string;
    chit_value_paise: number;
    duration_months: number;
    active_members: number;
  } & Record<string, unknown>>(
    `SELECT bg.*, bs.scheme_code, bs.name as scheme_name, bs.chit_value_paise,
            bs.duration_months, bs.base_installment_paise, bs.bid_method, bs.commission_bps,
            (SELECT COUNT(*) FROM bid_members bm WHERE bm.bid_group_id = bg.id AND bm.status != 'REMOVED') as enrolled_members,
            (SELECT COUNT(*) FROM bid_members bm WHERE bm.bid_group_id = bg.id AND bm.status = 'ACTIVE') as active_members,
            (SELECT COUNT(*) FROM bid_members bm WHERE bm.bid_group_id = bg.id AND bm.status = 'COMPLETED') as completed_members,
            (SELECT COUNT(*) FROM bid_month bmo WHERE bmo.bid_group_id = bg.id AND bmo.status = 'FINALIZED') as finalized_months
     FROM bid_group bg
     JOIN bid_scheme bs ON bs.id = bg.scheme_id
     ORDER BY bg.id DESC`,
  );

  const groups = rawGroups.map((g) => {
    const minMembers = getBidMinimumMemberCount(g);
    return {
      ...g,
      min_members: minMembers,
      minimum_requirement_met: Number(g.active_members ?? 0) >= minMembers,
    };
  });

  res.json({ groups, nextGroupName: await nextBidGroupNamePg() });
});

bidChitRouter.post(
  '/groups',
  requireAuth,
  requirePermission('bid_chit.manage'),
  async (req: AuthenticatedRequest, res) => {
    const schema = z.object({
      schemeId: z.number().int().positive(),
      memberCount: z.number().int().positive().optional(),
      roundingPolicy: z.enum(['FLOOR', 'ROUND_HALF_UP', 'CEIL']).default('FLOOR'),
      winnerReceivesDividend: z.boolean().default(true),
      allowDuplicateWinners: z.boolean().default(false),
      maxBidBps: z.number().int().min(300).max(9000).default(4500),
      startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: parsed.error.issues[0]?.message || 'Invalid Bid Chit group configuration', issues: parsed.error.issues });
      return;
    }

    const d = parsed.data;
    let scheme: BidScheme;
    try {
      scheme = await loadBidSchemeById(d.schemeId);
    } catch {
      res.status(404).json({ error: 'Bid scheme not found' });
      return;
    }

    const minMembers = getBidMinimumMemberCount(scheme);
    const configuredCapacity = d.memberCount ?? Math.max(minMembers, scheme.durationMonths);
    if (configuredCapacity < minMembers) {
      res.status(400).json({
        error: `Minimum membership requirement for ${scheme.name} is ${minMembers} memberships (received ${configuredCapacity}).`,
      });
      return;
    }

    const created = await runPgTransaction(async (client) => {
      // Lock bid_scheme rows cleanly to serialize BID<N> name allocation across schemes
      await client.query(`SELECT id FROM bid_scheme ORDER BY id FOR UPDATE`);

      const newGroupId = await nextPgSequenceId('bid_group', 'id', client);
      const groupCode = `BD-${scheme.schemeCode.replace('BID_', '')}-${String(newGroupId).padStart(3, '0')}`;
      const groupName = await nextBidGroupNamePg(client);

      const groupRow = await pgQueryOne<{ id: number; group_name: string } & Record<string, unknown>>(
        `INSERT INTO bid_group (
          id, group_code, group_name, scheme_id, member_count, rounding_policy,
          winner_receives_dividend, allow_duplicate_winners, max_bid_bps, start_date
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
        RETURNING *`,
        [
          newGroupId,
          groupCode,
          groupName,
          scheme.id,
          configuredCapacity,
          d.roundingPolicy,
          d.winnerReceivesDividend,
          d.allowDuplicateWinners,
          d.maxBidBps,
          d.startDate,
        ],
        client,
      );

      for (let m = 1; m <= scheme.durationMonths; m += 1) {
        const isReserved = m === 2 || m === scheme.durationMonths;
        const dueDate = computeMonthlyDueDate15th(d.startDate, m);
        await client.query(
          `INSERT INTO bid_month (
            bid_group_id, month_number, due_date, is_reserved, installment_paise, status
          ) VALUES ($1, $2, $3, $4, $5, 'PENDING')`,
          [newGroupId, m, dueDate, isReserved, scheme.baseInstallmentPaise],
        );
      }

      await recordAuditLog(
        {
          user: req.user,
          action: 'BID_GROUP_CREATED',
          entityType: 'bid_group',
          entityId: newGroupId,
          details: { groupName, schemeCode: scheme.schemeCode, memberCount: configuredCapacity },
          ipAddress: req.ip,
        },
        client,
      );

      return groupRow;
    });

    res.status(201).json({ group: created });
  },
);

bidChitRouter.get('/groups/:id', requireAuth, requirePermission('bid_chit.view'), async (req, res) => {
  const id = Number(req.params.id);
  const group = await pgQueryOne(
    `SELECT bg.*, bs.scheme_code, bs.name as scheme_name, bs.chit_value_paise,
            bs.duration_months, bs.base_installment_paise, bs.bid_method, bs.commission_bps
     FROM bid_group bg
     JOIN bid_scheme bs ON bs.id = bg.scheme_id
     WHERE bg.id = $1`,
    [id],
  );

  if (!group) {
    res.status(404).json({ error: 'Bid Chit group not found' });
    return;
  }

  const today = businessNow().date;
  const memberRows = await pgQuery<
    Record<string, unknown> & {
      outstanding_paise: number;
      total_paid_paise: number;
      overdue_installments: number;
      paid_installments: number;
    }
  >(
    `SELECT bm.*, COALESCE(bm.slot_holder_name, c.full_name) as customer_name, c.full_name as direct_customer_name, c.customer_code, c.mobile as customer_mobile,
            COALESCE(bm.secondary_slot_holder_name, c2.full_name) as secondary_customer_name,
            c2.customer_code as secondary_customer_code, c2.mobile as secondary_customer_mobile,
            COALESCE((SELECT SUM(md.amount_paid_paise) FROM member_dues md WHERE md.bid_member_id = bm.id), 0) as total_paid_paise,
            COALESCE((SELECT SUM(md.installment_paise - md.amount_paid_paise) FROM member_dues md WHERE md.bid_member_id = bm.id AND md.status != 'PAID'), 0) as outstanding_paise,
            COALESCE((SELECT COUNT(*) FROM member_dues md WHERE md.bid_member_id = bm.id AND md.status = 'PAID'), 0) as paid_installments,
            COALESCE((SELECT COUNT(*) FROM member_dues md WHERE md.bid_member_id = bm.id AND md.status != 'PAID' AND md.installment_paise > md.amount_paid_paise), 0) as pending_installments,
            COALESCE((SELECT COUNT(*) FROM member_dues md WHERE md.bid_member_id = bm.id AND md.status != 'PAID' AND md.installment_paise > md.amount_paid_paise AND (md.status = 'OVERDUE' OR md.due_date < $1)), 0) as overdue_installments
     FROM bid_members bm
     JOIN customers c ON c.id = bm.customer_id
     LEFT JOIN customers c2 ON c2.id = bm.secondary_customer_id
     WHERE bm.bid_group_id = $2
     ORDER BY bm.slot_number ASC`,
    [today, id],
  );

  const members = memberRows.map((m) => ({
    ...m,
    has_won: m.has_won ? 1 : 0,
    payment_status: bidMemberPaymentStatus(m),
  }));

  const monthRows = await pgQuery<
    Record<string, unknown> & {
      month_number: number;
      due_date: string;
      is_reserved: boolean | number;
      status: string;
      winner_customer_name: string | null;
      payout_record_id: number | null;
      paid_members_count: number;
      unpaid_members_count: number;
      overdue_members_count: number;
      collected_paise: number;
      snapshot_json: unknown;
    }
  >(
    `SELECT bmo.*,
            (bmo.snapshot_json->>'memberCount')::integer as finalized_member_count,
            COALESCE(wbm.slot_holder_name, c.full_name) as winner_customer_name, c.customer_code as winner_customer_code,
            c.mobile as winner_customer_mobile,
            po.id as payout_record_id, po.payout_code, po.payout_date, po.status as payout_record_status,
            COALESCE((SELECT COUNT(*) FROM member_dues md WHERE md.bid_month_id = bmo.id AND (md.status = 'PAID' OR md.amount_paid_paise >= md.installment_paise)), 0) as paid_members_count,
            COALESCE((SELECT COUNT(*) FROM member_dues md WHERE md.bid_month_id = bmo.id AND md.status != 'PAID' AND md.installment_paise > md.amount_paid_paise), 0) as unpaid_members_count,
            COALESCE((SELECT COUNT(*) FROM member_dues md WHERE md.bid_month_id = bmo.id AND md.status != 'PAID' AND md.installment_paise > md.amount_paid_paise AND (md.status = 'OVERDUE' OR md.due_date < $1)), 0) as overdue_members_count,
            COALESCE((SELECT SUM(md.amount_paid_paise) FROM member_dues md WHERE md.bid_month_id = bmo.id), 0) as collected_paise,
            COALESCE((SELECT SUM(md.installment_paise - md.amount_paid_paise) FROM member_dues md WHERE md.bid_month_id = bmo.id AND md.status != 'PAID' AND md.installment_paise > md.amount_paid_paise), 0) as remaining_paise,
            COALESCE((SELECT SUM(md.installment_paise) FROM member_dues md WHERE md.bid_month_id = bmo.id), 0) as total_due_paise
     FROM bid_month bmo
     LEFT JOIN bid_members wbm ON wbm.id = bmo.winner_member_id
     LEFT JOIN customers c ON c.id = bmo.winner_customer_id
     LEFT JOIN LATERAL (
       SELECT id, payout_code, payout_date, status
       FROM payouts
       WHERE bid_month_id = bmo.id
       ORDER BY id ASC
       LIMIT 1
     ) po ON TRUE
     WHERE bmo.bid_group_id = $2
     ORDER BY bmo.month_number ASC`,
    [today, id],
  );

  const monthPayoutRows = await pgQuery<{
    id: number;
    payout_code: string;
    bid_month_id: number;
    bid_member_id: number | null;
    customer_id: number;
    customer_name: string;
    customer_code: string;
    membership_code: string | null;
    payout_amount_paise: number;
    payout_date: string;
    payment_method: string;
    status: string;
  }>(
    `SELECT po.id, po.payout_code, po.bid_month_id, po.bid_member_id, po.customer_id,
            COALESCE(bm.slot_holder_name, c.full_name) as customer_name, c.customer_code, bm.membership_code,
            po.payout_amount_paise, po.payout_date, po.payment_method, po.status
     FROM payouts po
     JOIN bid_month bmo ON bmo.id = po.bid_month_id
     JOIN customers c ON c.id = po.customer_id
     LEFT JOIN bid_members bm ON bm.id = po.bid_member_id
     WHERE bmo.bid_group_id = $1
     ORDER BY po.id ASC`,
    [id],
  );

  const payoutsByMonthId = new Map<number, typeof monthPayoutRows>();
  for (const p of monthPayoutRows) {
    const arr = payoutsByMonthId.get(p.bid_month_id) ?? [];
    arr.push(p);
    payoutsByMonthId.set(p.bid_month_id, arr);
  }

  const firstPendingMonth = monthRows.find((m) => m.status !== 'FINALIZED')?.month_number ?? null;

  const months = monthRows.map((m) => {
    const isPastDue = m.due_date < today;
    const isFuture = m.due_date > today;
    let displayStatus:
      | 'COMPLETED'
      | 'UNPAID'
      | 'PAYMENT_PENDING'
      | 'WINNER_SELECTED'
      | 'COMPANY_RESERVED'
      | 'AUCTION_PENDING'
      | 'UPCOMING';

    if (m.status === 'FINALIZED') {
      if (
        !isFuture &&
        (Number(m.overdue_members_count || 0) > 0 || (isPastDue && Number(m.unpaid_members_count || 0) > 0))
      ) {
        displayStatus = 'UNPAID';
      } else if (Number(m.unpaid_members_count || 0) > 0) {
        if (!m.is_reserved && m.winner_customer_name && Number(m.collected_paise || 0) === 0 && !m.payout_record_id) {
          displayStatus = 'WINNER_SELECTED';
        } else {
          displayStatus = 'PAYMENT_PENDING';
        }
      } else {
        displayStatus = 'COMPLETED';
      }
    } else if (isPastDue) {
      displayStatus = 'UNPAID';
    } else if (m.is_reserved) {
      displayStatus = 'COMPANY_RESERVED';
    } else if (m.due_date === today || m.month_number === firstPendingMonth) {
      displayStatus = 'AUCTION_PENDING';
    } else {
      displayStatus = 'UPCOMING';
    }

    const monthPayouts = payoutsByMonthId.get(Number(m.id)) ?? [];

    return {
      ...m,
      payouts: monthPayouts,
      payout_count: monthPayouts.length,
      snapshot_json: toJsonString(m.snapshot_json, '{}'),
      display_status: displayStatus,
    };
  });

  const rawMonthDues = await pgQuery<{ due_id: number } & Record<string, unknown>>(
    `SELECT md.id as due_id, md.bid_month_id, md.bid_member_id, md.customer_id,
            md.month_number, md.due_date, md.installment_paise, md.amount_paid_paise,
            (md.installment_paise - md.amount_paid_paise) as balance_paise,
            md.status as raw_status,
            bm.membership_code, bm.slot_number, bm.is_shared, bm.primary_share_pct, bm.secondary_share_pct,
            COALESCE(bm.slot_holder_name, c.full_name) as customer_name, c.full_name as direct_customer_name, bm.slot_holder_name, c.customer_code, c.mobile as customer_mobile,
            COALESCE(bm.secondary_slot_holder_name, c2.full_name) as secondary_customer_name, c2.customer_code as secondary_customer_code, c2.mobile as secondary_customer_mobile,
            (SELECT p.payment_date FROM payments p WHERE p.member_due_id = md.id AND p.payment_status = 'COMPLETED' ORDER BY p.id DESC LIMIT 1) as paid_date,
            (SELECT p.transaction_ref FROM payments p WHERE p.member_due_id = md.id AND p.payment_status = 'COMPLETED' ORDER BY p.id DESC LIMIT 1) as transaction_ref,
            (SELECT r.id FROM payments p JOIN receipts r ON r.payment_id = p.id WHERE p.member_due_id = md.id AND p.payment_status = 'COMPLETED' ORDER BY p.id DESC LIMIT 1) as receipt_id,
            (SELECT r.receipt_number FROM payments p JOIN receipts r ON r.payment_id = p.id WHERE p.member_due_id = md.id AND p.payment_status = 'COMPLETED' ORDER BY p.id DESC LIMIT 1) as receipt_number
     FROM member_dues md
     JOIN bid_members bm ON bm.id = md.bid_member_id
     JOIN customers c ON c.id = bm.customer_id
     LEFT JOIN customers c2 ON c2.id = bm.secondary_customer_id
     WHERE md.bid_group_id = $1
     ORDER BY md.month_number ASC, bm.slot_number ASC`,
    [id],
  );

  const monthDueAllocMap = await loadSharedAllocationsMap(
    'BID',
    rawMonthDues.map((d) => Number(d.due_id)),
  );
  const monthDues = rawMonthDues.map((d) => {
    const dueBalancePaise = Math.max(0, Number((d as { balance_paise?: number }).balance_paise ?? 0));
    return {
      ...d,
      holder_allocations: (monthDueAllocMap.get(Number(d.due_id)) ?? []).map((a) => ({
        ...a,
        balance_paise: Math.min(dueBalancePaise, Math.max(0, Number(a.balance_paise))),
      })),
    };
  });

  const minMembers = getBidMinimumMemberCount(group as Record<string, unknown>);
  const activeMembers = members.filter((m: Record<string, unknown>) => m.status === 'ACTIVE').length;

  res.json({
    group: {
      ...group,
      min_members: minMembers,
      active_members: activeMembers,
      minimum_requirement_met: activeMembers >= minMembers,
    },
    members,
    months,
    monthDues,
  });
});

bidChitRouter.get('/members/:memberId', requireAuth, requirePermission('bid_chit.view'), async (req, res) => {
  const memberId = Number(req.params.memberId);
  const member = await pgQueryOne<{ id: number; bid_group_id: number } & Record<string, unknown>>(
    `SELECT bm.*, COALESCE(bm.slot_holder_name, c.full_name) as customer_name, c.full_name as direct_customer_name, c.customer_code, c.mobile as customer_mobile,
            COALESCE(bm.secondary_slot_holder_name, c2.full_name) as secondary_customer_name,
            c2.customer_code as secondary_customer_code, c2.mobile as secondary_customer_mobile,
            bg.group_name, bg.group_code, bg.status as group_status, bg.member_count,
            bs.name as scheme_name, bs.scheme_code, bs.chit_value_paise, bs.duration_months,
            bs.base_installment_paise, bs.bid_method,
            COALESCE((SELECT SUM(md.installment_paise) FROM member_dues md WHERE md.bid_member_id = bm.id), 0) as total_due_paise,
            COALESCE((SELECT SUM(md.amount_paid_paise) FROM member_dues md WHERE md.bid_member_id = bm.id), 0) as total_paid_paise,
            COALESCE((SELECT SUM(md.installment_paise - md.amount_paid_paise) FROM member_dues md WHERE md.bid_member_id = bm.id AND md.status != 'PAID'), 0) as remaining_paise
     FROM bid_members bm
     JOIN customers c ON c.id = bm.customer_id
     LEFT JOIN customers c2 ON c2.id = bm.secondary_customer_id
     JOIN bid_group bg ON bg.id = bm.bid_group_id
     JOIN bid_scheme bs ON bs.id = bg.scheme_id
     WHERE bm.id = $1`,
    [memberId],
  );

  if (!member) {
    res.status(404).json({ error: 'Bid Chit membership not found' });
    return;
  }

  const rawDues = await pgQuery<{ id: number } & Record<string, unknown>>(
    `SELECT md.*, (md.installment_paise - md.amount_paid_paise) as balance_paise,
            bmo.auction_date, bmo.applied_bid_paise, bmo.individual_dividend_paise, bmo.is_reserved,
            bmo.payout_paise as month_payout_paise, bmo.winner_customer_id,
            (SELECT p.id FROM payments p WHERE p.member_due_id = md.id AND p.payment_status = 'COMPLETED' ORDER BY p.id DESC LIMIT 1) as latest_payment_id,
            (SELECT p.payment_date FROM payments p WHERE p.member_due_id = md.id AND p.payment_status = 'COMPLETED' ORDER BY p.id DESC LIMIT 1) as paid_date,
            (SELECT p.payment_method FROM payments p WHERE p.member_due_id = md.id AND p.payment_status = 'COMPLETED' ORDER BY p.id DESC LIMIT 1) as payment_method,
            (SELECT p.transaction_ref FROM payments p WHERE p.member_due_id = md.id AND p.payment_status = 'COMPLETED' ORDER BY p.id DESC LIMIT 1) as transaction_ref,
            (SELECT u.full_name FROM payments p LEFT JOIN users u ON u.id = p.recorded_by WHERE p.member_due_id = md.id AND p.payment_status = 'COMPLETED' ORDER BY p.id DESC LIMIT 1) as recorded_by_name,
            (SELECT r.id FROM payments p JOIN receipts r ON r.payment_id = p.id WHERE p.member_due_id = md.id AND p.payment_status = 'COMPLETED' ORDER BY p.id DESC LIMIT 1) as receipt_id,
            (SELECT r.receipt_number FROM payments p JOIN receipts r ON r.payment_id = p.id WHERE p.member_due_id = md.id AND p.payment_status = 'COMPLETED' ORDER BY p.id DESC LIMIT 1) as receipt_number
     FROM member_dues md
     JOIN bid_month bmo ON bmo.id = md.bid_month_id
     WHERE md.bid_member_id = $1
     ORDER BY md.month_number ASC`,
    [memberId],
  );

  const allocMap = await loadSharedAllocationsMap(
    'BID',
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

  const payoutAllocations = await pgQuery(
    `SELECT spa.*, po.payout_code, po.payout_date, po.payment_method,
            COALESCE(spa.slot_holder_name, c.full_name) as customer_name, c.customer_code
     FROM payouts po
     JOIN shared_payout_allocations spa ON spa.payout_id = po.id
     JOIN customers c ON c.id = spa.customer_id
     WHERE po.bid_member_id = $1
     ORDER BY po.id ASC, spa.holder_position ASC`,
    [memberId],
  );

  const shareHistory = await pgQuery(
    `SELECT h.*, u.full_name as changed_by_name
     FROM shared_membership_share_history h
     LEFT JOIN users u ON u.id = h.changed_by
     WHERE h.chit_category = 'BID' AND h.bid_member_id = $1
     ORDER BY h.id DESC`,
    [memberId],
  );

  const upcomingMonths = await pgQuery(
    `SELECT month_number, due_date, auction_date, is_reserved, installment_paise, status
     FROM bid_month
     WHERE bid_group_id = $1 AND status != 'FINALIZED'
     ORDER BY month_number ASC`,
    [member.bid_group_id],
  );

  res.json({
    member: { ...member, has_won: member.has_won ? 1 : 0 },
    dues,
    upcomingMonths,
    payoutAllocations,
    shareHistory,
  });
});

bidChitRouter.post(
  '/groups/:id/members',
  requireAuth,
  requirePermission('bid_chit.manage'),
  async (req: AuthenticatedRequest, res) => {
    const groupId = Number(req.params.id);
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
      joinedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      withdrawalMonth: z.number().int().positive().nullable().optional(),
      idempotencyKey: z.string().max(120).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid member registration payload',
        issues: parsed.error.issues,
      });
      return;
    }

    const d = parsed.data;
    if (!d.customerId && !d.customerDetails) {
      res.status(400).json({ error: 'Customer details or customer ID are required.' });
      return;
    }

    const idemKey = d.idempotencyKey ? `BD:${groupId}:${d.idempotencyKey}` : null;
    const cached = await getCachedIdempotentResponse(idemKey, 'BID');
    if (cached) {
      res.status(cached.status).json(cached.body);
      return;
    }

    try {
      const outcome = await runPgTransaction(async (client) => {
        const group = await pgQueryOne<{
          id: number;
          group_code: string;
          group_name: string;
          member_count: number;
          status: string;
          duration_months: number;
        }>(
          `SELECT bg.*, bs.duration_months
           FROM bid_group bg
           JOIN bid_scheme bs ON bs.id = bg.scheme_id
           WHERE bg.id = $1 FOR UPDATE OF bg`,
          [groupId],
          client,
        );

        if (!group) {
          throw new EnrollmentValidationError('Bid group not found', 404);
        }

        const txReplay = await getCachedIdempotentResponse(idemKey, 'BID', client);
        if (txReplay) {
          return { replay: txReplay };
        }

        if (group.status !== 'ACTIVE') {
          throw new EnrollmentValidationError('Bid Chit group is not active.', 400);
        }

        const requestedWonMonth = d.withdrawalMonth ?? null;
        if (requestedWonMonth !== null) {
          if (requestedWonMonth > group.duration_months) {
            throw new EnrollmentValidationError(
              `Withdrawal month must be between 1 and ${group.duration_months}.`,
              400,
            );
          }
          if (requestedWonMonth === 2 || requestedWonMonth === group.duration_months) {
            throw new EnrollmentValidationError(
              `Month 2 and ending Month ${group.duration_months} are reserved for the company.`,
              400,
            );
          }
        }

        const currentCountRow = await pgQueryOne<{ cnt: number }>(
          `SELECT COUNT(*) as cnt FROM bid_members WHERE bid_group_id = $1 AND status != 'REMOVED'`,
          [groupId],
          client,
        );
        const currentCount = currentCountRow?.cnt ?? 0;
        const maxCapacity = group.member_count || group.duration_months;
        if (currentCount >= maxCapacity) {
          throw new EnrollmentValidationError(
            'This chit group has reached its maximum member capacity.',
            409,
          );
        }

        const resolvedCustomer = await resolveOrCreateCustomerInTx({
          client,
          customerId: d.customerId,
          customerDetails: d.customerDetails,
          registrationDate: d.joinedDate,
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
          registrationDate: d.joinedDate,
          user: req.user,
          ipAddress: req.ip,
        });

        const nextSlotRow = await pgQueryOne<{ max_slot: number }>(
          'SELECT COALESCE(MAX(slot_number), 0) as max_slot FROM bid_members WHERE bid_group_id = $1',
          [groupId],
          client,
        );
        const slotNumber = (nextSlotRow?.max_slot ?? 0) + 1;

        const newMemberId = await nextPgSequenceId('bid_members', 'id', client);
        const membershipCode = `BDM-${String(newMemberId).padStart(4, '0')}`;

        const created = await pgQueryOne(
          `INSERT INTO bid_members (
            id, membership_code, bid_group_id, customer_id, slot_number, has_won, won_month,
            joined_date, slot_holder_name, is_shared, secondary_customer_id, secondary_slot_holder_name,
            primary_share_pct, secondary_share_pct
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
           RETURNING *`,
          [
            newMemberId,
            membershipCode,
            groupId,
            resolvedCustomer.id,
            slotNumber,
            requestedWonMonth !== null,
            requestedWonMonth,
            d.joinedDate,
            slotHolderName,
            sharedSetup.isShared,
            sharedSetup.secondaryCustomer?.id ?? null,
            sharedSetup.secondarySlotHolderName,
            sharedSetup.primarySharePct,
            sharedSetup.secondarySharePct,
          ],
          client,
        );

        const finalizedMonths = await pgQuery<{
          id: number;
          month_number: number;
          due_date: string;
          is_reserved: boolean | number;
          installment_paise: number;
        }>(`SELECT * FROM bid_month WHERE bid_group_id = $1 AND status = 'FINALIZED'`, [groupId], client);

        for (const fm of finalizedMonths) {
          const insertedDue = await pgQueryOne<{ id: number }>(
            `INSERT INTO member_dues (
              bid_month_id, bid_group_id, bid_member_id, customer_id, month_number, due_date, installment_paise, amount_paid_paise, status
            ) VALUES ($1, $2, $3, $4, $5, $6, $7, 0, $8)
            ON CONFLICT (bid_month_id, bid_member_id) DO NOTHING
            RETURNING id`,
            [
              fm.id,
              groupId,
              newMemberId,
              resolvedCustomer.id,
              fm.month_number,
              fm.due_date,
              fm.installment_paise,
              fm.is_reserved ? 'COMPANY_RESERVED' : 'PENDING',
            ],
            client,
          );
          if (sharedSetup.isShared && sharedSetup.secondaryCustomer && insertedDue) {
            await upsertSharedDueAllocationsInTx({
              client,
              chitCategory: 'BID',
              dueId: insertedDue.id,
              totalInstallmentPaise: fm.installment_paise,
              primaryCustomerId: resolvedCustomer.id,
              primarySlotHolderName: slotHolderName,
              secondaryCustomerId: sharedSetup.secondaryCustomer.id,
              secondarySlotHolderName: sharedSetup.secondarySlotHolderName,
              primarySharePct: sharedSetup.primarySharePct,
              status: fm.is_reserved ? 'COMPANY_RESERVED' : 'PENDING',
            });
          }
        }

        await recordAuditLog(
          {
            user: req.user,
            action: 'BID_MEMBER_ADDED',
            entityType: 'bid_members',
            entityId: newMemberId,
            details: {
              bidGroupId: groupId,
              customerId: resolvedCustomer.id,
              customerCode: resolvedCustomer.customer_code,
              customerName: resolvedCustomer.full_name,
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
          member: created,
          customer: resolvedCustomer,
          group: {
            id: group.id,
            group_name: group.group_name,
            group_code: group.group_code,
          },
        };
        await storeIdempotentResponse(idemKey, 'BID', 201, responseBody, client);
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
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to enroll member' });
    }
  },
);

bidChitRouter.delete(
  '/groups/:id',
  requireAuth,
  requirePermission('bid_chit.manage'),
  async (req: AuthenticatedRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid Bid Chit group ID.' });
      return;
    }

    const outcome = await runPgTransaction(async (client) => {
      const group = await pgQueryOne<{ id: number; group_code: string; group_name: string }>(
        'SELECT id, group_code, group_name FROM bid_group WHERE id = $1 FOR UPDATE',
        [id],
        client,
      );
      if (!group) {
        return { errorStatus: 404, error: 'Bid Chit group not found.' };
      }

      const deps = await pgQueryOne<{ mem_cnt: number; finalized_cnt: number; pay_cnt: number }>(
        `SELECT
          (SELECT COUNT(*) FROM bid_members WHERE bid_group_id = $1) AS mem_cnt,
          (SELECT COUNT(*) FROM bid_month WHERE bid_group_id = $1 AND status = 'FINALIZED') AS finalized_cnt,
          (SELECT COUNT(*) FROM payments p JOIN bid_members bm ON bm.id = p.bid_member_id WHERE bm.bid_group_id = $1) AS pay_cnt`,
        [id],
        client,
      );
      if ((deps?.mem_cnt ?? 0) > 0 || (deps?.finalized_cnt ?? 0) > 0 || (deps?.pay_cnt ?? 0) > 0) {
        return {
          errorStatus: 409,
          error: `Cannot delete Bid Chit group ${group.group_name} because ${deps?.mem_cnt ?? 0} member(s), ${deps?.finalized_cnt ?? 0} finalized auction(s), and ${deps?.pay_cnt ?? 0} payment(s) exist.`,
        };
      }

      await client.query('DELETE FROM bid_month WHERE bid_group_id = $1', [id]);
      await client.query('DELETE FROM bid_group WHERE id = $1', [id]);

      await recordAuditLog(
        {
          user: req.user,
          action: 'BID_GROUP_DELETED',
          entityType: 'bid_group',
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

bidChitRouter.patch(
  '/groups/:id/capacity',
  requireAuth,
  requirePermission('bid_chit.manage'),
  async (req: AuthenticatedRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid Bid Chit group ID.' });
      return;
    }
    const schema = z.object({
      memberCount: z.number().int().positive(),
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
        member_count: number;
        scheme_code: string;
        chit_value_paise: number;
        duration_months: number;
      }>(
        `SELECT bg.id, bg.group_code, bg.group_name, bg.member_count,
                bs.scheme_code, bs.chit_value_paise, bs.duration_months
         FROM bid_group bg
         JOIN bid_scheme bs ON bs.id = bg.scheme_id
         WHERE bg.id = $1 FOR UPDATE OF bg`,
        [id],
        client,
      );
      if (!group) {
        return { errorStatus: 404, error: 'Bid Chit group not found.' };
      }

      const minMembers = getBidMinimumMemberCount(group);
      if (parsed.data.memberCount < minMembers) {
        return {
          errorStatus: 400,
          error: `Minimum membership requirement for ${group.group_name} is ${minMembers} memberships.`,
        };
      }

      const usedRow = await pgQueryOne<{ cnt: number }>(
        `SELECT COUNT(*) AS cnt FROM bid_members WHERE bid_group_id = $1 AND status != 'REMOVED'`,
        [id],
        client,
      );
      const currentCount = usedRow?.cnt ?? 0;
      if (parsed.data.memberCount < currentCount) {
        return {
          errorStatus: 409,
          error: `Cannot reduce capacity to ${parsed.data.memberCount} because ${currentCount} memberships are already enrolled.`,
        };
      }

      const updated = await pgQueryOne(
        `UPDATE bid_group SET member_count = $1, updated_at = NOW() WHERE id = $2 RETURNING *`,
        [parsed.data.memberCount, id],
        client,
      );
      await recordAuditLog(
        {
          user: req.user,
          action: 'BID_GROUP_CAPACITY_UPDATED',
          entityType: 'bid_group',
          entityId: id,
          details: {
            groupCode: group.group_code,
            previousMemberCount: group.member_count,
            newMemberCount: parsed.data.memberCount,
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

bidChitRouter.patch(
  '/groups/:id/status',
  requireAuth,
  requirePermission('bid_chit.manage'),
  async (req: AuthenticatedRequest, res) => {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid Bid Chit group ID.' });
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
        status: string;
        scheme_code: string;
        chit_value_paise: number;
        duration_months: number;
      }>(
        `SELECT bg.id, bg.group_code, bg.group_name, bg.status,
                bs.scheme_code, bs.chit_value_paise, bs.duration_months
         FROM bid_group bg
         JOIN bid_scheme bs ON bs.id = bg.scheme_id
         WHERE bg.id = $1 FOR UPDATE OF bg`,
        [id],
        client,
      );
      if (!group) {
        return { errorStatus: 404, error: 'Bid Chit group not found.' };
      }

      const minMembers = getBidMinimumMemberCount(group);
      const countRow = await pgQueryOne<{ cnt: number }>(
        `SELECT COUNT(*) AS cnt FROM bid_members WHERE bid_group_id = $1 AND status != 'REMOVED'`,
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
        `UPDATE bid_group SET status = $1, updated_at = NOW() WHERE id = $2 RETURNING *`,
        [parsed.data.status, id],
        client,
      );
      await recordAuditLog(
        {
          user: req.user,
          action: 'BID_GROUP_STATUS_UPDATED',
          entityType: 'bid_group',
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

bidChitRouter.delete(
  '/members/:memberId',
  requireAuth,
  requirePermission('bid_chit.manage'),
  async (req: AuthenticatedRequest, res) => {
    const memberId = Number(req.params.memberId);
    if (!Number.isSafeInteger(memberId) || memberId <= 0) {
      res.status(400).json({ error: 'Invalid Bid Chit member ID.' });
      return;
    }

    const outcome = await runPgTransaction(async (client) => {
      const member = await pgQueryOne<{
        id: number;
        membership_code: string;
        bid_group_id: number;
        has_won: boolean | number;
      }>('SELECT id, membership_code, bid_group_id, has_won FROM bid_members WHERE id = $1 FOR UPDATE', [memberId], client);

      if (!member) {
        return { errorStatus: 404, error: 'Bid Chit member not found.' };
      }
      if (member.has_won) {
        return {
          errorStatus: 409,
          error: `Cannot remove member ${member.membership_code} because they have already won an auction in this group.`,
        };
      }

      const deps = await pgQueryOne<{ pay_cnt: number; win_cnt: number }>(
        `SELECT
          (SELECT COUNT(*) FROM payments WHERE bid_member_id = $1) AS pay_cnt,
          (SELECT COUNT(*) FROM bid_month WHERE winner_member_id = $1) AS win_cnt`,
        [memberId],
        client,
      );
      if ((deps?.pay_cnt ?? 0) > 0 || (deps?.win_cnt ?? 0) > 0) {
        return {
          errorStatus: 409,
          error: `Cannot remove member ${member.membership_code} because linked payments or auction records exist.`,
        };
      }

      await client.query(
        `DELETE FROM shared_due_allocations
         WHERE chit_category = 'BID'
           AND member_due_id IN (SELECT id FROM member_dues WHERE bid_member_id = $1)`,
        [memberId],
      );
      await client.query(
        `DELETE FROM shared_membership_share_history
         WHERE chit_category = 'BID' AND bid_member_id = $1`,
        [memberId],
      );
      await client.query('DELETE FROM member_dues WHERE bid_member_id = $1', [memberId]);
      await client.query('DELETE FROM bid_members WHERE id = $1', [memberId]);

      await recordAuditLog(
        {
          user: req.user,
          action: 'BID_MEMBER_DELETED',
          entityType: 'bid_members',
          entityId: memberId,
          details: { membershipCode: member.membership_code, bidGroupId: member.bid_group_id },
          ipAddress: req.ip,
        },
        client,
      );
      return { deleted: true, member };
    });

    if ('error' in outcome) {
      res.status(outcome.errorStatus!).json({ error: outcome.error });
      return;
    }
    res.json({ ok: true, deletedMember: outcome.member });
  },
);

bidChitRouter.post('/auctions/preview', requireAuth, requirePermission('bid_chit.view'), async (req, res) => {
  const schema = z.object({
    bidGroupId: z.number().int().positive(),
    monthNumber: z.number().int().min(1),
    bidAmountPaise: z
      .number()
      .int()
      .nonnegative()
      .refine((v) => v % 100 === 0, {
        message: 'Decimal bid values are not allowed. Enter a whole-number rupee amount.',
      })
      .nullable()
      .optional(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({
      error: parsed.error.issues[0]?.message || 'Invalid preview request',
      issues: parsed.error.issues,
    });
    return;
  }

  const group = await pgQueryOne<{
    id: number;
    scheme_id: number;
    member_count: number;
    rounding_policy: RoundingPolicy;
    max_bid_bps: number;
  }>('SELECT * FROM bid_group WHERE id = $1', [parsed.data.bidGroupId]);
  if (!group) {
    res.status(404).json({ error: 'Bid group not found' });
    return;
  }

  try {
    const scheme = await loadBidSchemeById(group.scheme_id);
    const stdSchedule = await loadStandardSchedule(scheme.id);
    const countRow = await pgQueryOne<{ n: number }>(
      `SELECT COUNT(*) as n FROM bid_members WHERE bid_group_id = $1 AND status = 'ACTIVE'`,
      [group.id],
    );
    const activeCount = countRow?.n ?? 0;
    if (!activeCount) throw new Error('No members are enrolled in this chit group.');
    const result = calculateBidMonth({
      scheme,
      monthNumber: parsed.data.monthNumber,
      memberCount: activeCount,
      bidAmountPaise: parsed.data.bidAmountPaise,
      roundingPolicy: group.rounding_policy,
      maxBidBps: group.max_bid_bps,
      standardSchedule: stdSchedule,
    });
    res.json({ calculation: result, scheme });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : 'Bid calculation error' });
  }
});

bidChitRouter.post(
  '/auctions/schedule',
  requireAuth,
  requirePermission('bid_chit.auction'),
  async (req: AuthenticatedRequest, res) => {
    const parsed = z
      .object({
        bidGroupId: z.number().int().positive(),
        monthNumber: z.number().int().positive(),
        auctionDate: z.iso.date(),
        auctionTime: z.iso.time({ precision: -1 }).nullable().optional(),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Choose a valid auction date and time.' });
      return;
    }
    const { bidGroupId, monthNumber, auctionDate, auctionTime } = parsed.data;
    const month = await pgQueryOne<{
      id: number;
      status: string;
      is_reserved: boolean | number;
      bid_method: string;
      start_date: string;
    }>(
      `SELECT m.id, m.status, m.is_reserved, s.bid_method, g.start_date
       FROM bid_month m JOIN bid_group g ON g.id = m.bid_group_id
       JOIN bid_scheme s ON s.id = g.scheme_id WHERE g.id = $1 AND m.month_number = $2`,
      [bidGroupId, monthNumber],
    );
    if (!month || month.is_reserved || month.bid_method !== 'LIVE_AUCTION') {
      res.status(400).json({ error: 'Only live auction months can be scheduled.' });
      return;
    }
    const now = businessNow();
    if (
      auctionDate < month.start_date ||
      auctionDate < now.date ||
      (auctionDate === now.date && auctionTime && auctionTime < now.time)
    ) {
      res.status(400).json({ error: 'Choose a current or future time on or after the group start date.' });
      return;
    }
    const result = await pgExecute(
      `UPDATE bid_month SET auction_date = $1, auction_time = $2, updated_at = NOW()
       WHERE id = $3 AND status != 'FINALIZED'`,
      [auctionDate, auctionTime ?? null, month.id],
    );
    if (!result.rowCount) {
      res.status(409).json({ error: 'Finalized months are locked.' });
      return;
    }
    await recordAuditLog({
      user: req.user,
      action: 'BID_AUCTION_SCHEDULED',
      entityType: 'bid_month',
      entityId: month.id,
      details: parsed.data,
      ipAddress: req.ip,
    });
    res.json({ auctionDate, auctionTime: auctionTime ?? null });
  },
);

bidChitRouter.get('/auctions/calendar', requireAuth, requirePermission('bid_chit.view'), async (_req, res) => {
  const auctions = await pgQuery(
    `SELECT m.id, m.bid_group_id, g.group_name, m.month_number, m.auction_date,
            m.auction_time, m.status
     FROM bid_month m
     JOIN bid_group g ON g.id = m.bid_group_id
     JOIN bid_scheme s ON s.id = g.scheme_id
     WHERE s.bid_method = 'LIVE_AUCTION' AND m.is_reserved = FALSE AND m.auction_date IS NOT NULL
     ORDER BY m.auction_date, m.auction_time, m.id`,
  );
  res.json({ auctions });
});

bidChitRouter.post(
  ['/auctions/finalize', '/months/process'],
  requireAuth,
  requirePermission('bid_chit.auction'),
  async (req: AuthenticatedRequest, res) => {
    const schema = z.object({
      bidGroupId: z.number().int().positive(),
      monthNumber: z.number().int().min(1),
      auctionDate: z.iso.date().optional(),
      expectedMemberCount: z.number().int().positive().optional(),
      winnerMemberId: z.number().int().positive().nullable().optional(),
      bidAmountPaise: z
        .number()
        .int()
        .nonnegative()
        .refine((v) => v % 100 === 0, {
          message: 'Decimal bid values are not allowed. Enter a whole-number rupee amount.',
        })
        .nullable()
        .optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: parsed.error.issues[0]?.message || 'Invalid auction payload',
        issues: parsed.error.issues,
      });
      return;
    }

    const d = parsed.data;
    const now = businessNow();

    const outcome = await runPgTransaction(async (client) => {
      const group = await pgQueryOne<{
        id: number;
        group_name: string;
        scheme_id: number;
        member_count: number;
        rounding_policy: RoundingPolicy;
        winner_receives_dividend: boolean | number;
        allow_duplicate_winners: boolean | number;
        max_bid_bps: number;
      }>('SELECT * FROM bid_group WHERE id = $1 FOR UPDATE', [d.bidGroupId], client);

      if (!group) {
        return { errorStatus: 404, error: 'Bid group not found' };
      }

      const scheme = await loadBidSchemeById(group.scheme_id, client);
      const stdSchedule = await loadStandardSchedule(scheme.id, client);

      const monthRecord = await pgQueryOne<{
        id: number;
        due_date: string;
        status: string;
        winner_member_id: number | null;
        auction_date: string | null;
        auction_time: string | null;
      }>(
        'SELECT * FROM bid_month WHERE bid_group_id = $1 AND month_number = $2 FOR UPDATE',
        [group.id, d.monthNumber],
        client,
      );

      if (!monthRecord) {
        return {
          errorStatus: 404,
          error: `Month ${d.monthNumber} record not found in this group.`,
        };
      }
      if (monthRecord.status === 'FINALIZED') {
        return {
          errorStatus: 409,
          error: `Month ${d.monthNumber} has already been finalized. Use controlled reversal if correction is required.`,
        };
      }

      const reserved = d.monthNumber === 2 || d.monthNumber === scheme.durationMonths;
      const live = !reserved && scheme.bidMethod === 'LIVE_AUCTION';
      const auctionDate = live ? (monthRecord.auction_date ?? d.auctionDate ?? null) : null;

      if (live && (req.path === '/months/process' || !auctionDate)) {
        return { errorStatus: 400, error: 'Enter the live auction date and result.' };
      }
      if (live && monthRecord.auction_date && d.auctionDate && monthRecord.auction_date !== d.auctionDate) {
        return {
          errorStatus: 409,
          error: 'The saved date differs. Refresh or reschedule the auction first.',
        };
      }
      if (
        auctionDate &&
        (auctionDate > now.date ||
          (auctionDate === now.date && monthRecord.auction_time && monthRecord.auction_time > now.time))
      ) {
        return { errorStatus: 400, error: 'Wait until the scheduled auction time.' };
      }
      if (!live && (d.bidAmountPaise != null || (reserved && d.winnerMemberId != null))) {
        return {
          errorStatus: 400,
          error: 'This month uses automatic dues. Do not enter a bid or a reserved-month winner.',
        };
      }

      const activeMembers = await pgQuery<{
        id: number;
        customer_id: number;
        slot_holder_name: string | null;
        is_shared: boolean;
        secondary_customer_id: number | null;
        secondary_slot_holder_name: string | null;
        primary_share_pct: number;
      }>(
        `SELECT id, customer_id, slot_holder_name, is_shared, secondary_customer_id, secondary_slot_holder_name, primary_share_pct
         FROM bid_members WHERE bid_group_id = $1 AND status = 'ACTIVE'`,
        [group.id],
        client,
      );

      if (d.expectedMemberCount != null && d.expectedMemberCount !== activeMembers.length) {
        return {
          errorStatus: 409,
          error: 'Group membership changed. Reopen the calculator before confirming.',
        };
      }
      if (!activeMembers.length) {
        return { errorStatus: 400, error: 'No members are enrolled in this chit group.' };
      }

      let calc;
      try {
        calc = calculateBidMonth({
          scheme,
          monthNumber: d.monthNumber,
          memberCount: activeMembers.length,
          bidAmountPaise: d.bidAmountPaise,
          roundingPolicy: group.rounding_policy,
          maxBidBps: group.max_bid_bps,
          standardSchedule: stdSchedule,
        });
      } catch (err) {
        return {
          errorStatus: 400,
          error: err instanceof Error ? err.message : 'Bid calculation failed',
        };
      }

      let winnerMember:
        | { id: number; customer_id: number; has_won: boolean | number; customer_name: string }
        | undefined;
      const requestedWinnerMemberId = d.winnerMemberId ?? monthRecord.winner_member_id ?? null;

      if (!calc.isReserved) {
        if (scheme.bidMethod === 'LIVE_AUCTION' && !requestedWinnerMemberId) {
          return {
            errorStatus: 400,
            error: 'Winning member selection is required for live auctions.',
          };
        }

        if (requestedWinnerMemberId) {
          winnerMember = await pgQueryOne<{
            id: number;
            customer_id: number;
            has_won: boolean | number;
            customer_name: string;
          }>(
            `SELECT bm.id, bm.customer_id, bm.has_won, COALESCE(bm.slot_holder_name, c.full_name) as customer_name
             FROM bid_members bm
             JOIN customers c ON c.id = bm.customer_id
             WHERE bm.id = $1 AND bm.bid_group_id = $2 AND bm.status = 'ACTIVE'
             FOR UPDATE OF bm`,
            [requestedWinnerMemberId, group.id],
            client,
          );

          if (!winnerMember) {
            return {
              errorStatus: 404,
              error: 'Selected winner is not an active member of this group.',
            };
          }
          if (
            winnerMember.id !== monthRecord.winner_member_id &&
            winnerMember.has_won &&
            !group.allow_duplicate_winners
          ) {
            return {
              errorStatus: 409,
              error: `${winnerMember.customer_name} has already won a previous auction in this group.`,
            };
          }
        }
      }

      const snapshot = {
        ...calc,
        groupConfig: {
          memberCount: activeMembers.length,
          maxCapacity: group.member_count || scheme.durationMonths,
          roundingPolicy: group.rounding_policy,
          winnerReceivesDividend: Boolean(group.winner_receives_dividend),
          allowDuplicateWinners: Boolean(group.allow_duplicate_winners),
          maxBidBps: group.max_bid_bps,
        },
        winnerMemberId: winnerMember?.id ?? null,
        winnerCustomerId: winnerMember?.customer_id ?? null,
        winnerCustomerName: winnerMember?.customer_name ?? null,
        auctionDate,
        auctionTime: live ? monthRecord.auction_time : null,
        finalizedAt: new Date().toISOString(),
      };

      const updated = await pgQueryOne<Record<string, unknown>>(
        `UPDATE bid_month
         SET auction_date = $1, is_reserved = $2, winner_member_id = $3, winner_customer_id = $4,
             applied_bid_paise = $5, payout_paise = $6, commission_paise = $7,
             dividend_pool_paise = $8, individual_dividend_paise = $9, installment_paise = $10,
             status = 'FINALIZED', snapshot_json = $11::jsonb, finalized_by = $12, finalized_at = NOW(),
             updated_at = NOW()
         WHERE id = $13
         RETURNING *`,
        [
          auctionDate,
          Boolean(calc.isReserved),
          winnerMember?.id ?? null,
          winnerMember?.customer_id ?? null,
          calc.appliedBidPaise,
          calc.payoutPaise,
          calc.commissionPaise,
          calc.dividendPoolPaise,
          calc.individualDividendPaise,
          calc.installmentPaise,
          JSON.stringify(snapshot),
          getActorUserId(req.user),
          monthRecord.id,
        ],
        client,
      );

      if (monthRecord.winner_member_id && monthRecord.winner_member_id !== winnerMember?.id) {
        const otherWin = await pgQueryOne<{ month_number: number }>(
          `SELECT month_number FROM bid_month
           WHERE bid_group_id = $1 AND winner_member_id = $2 AND id != $3
           ORDER BY month_number ASC LIMIT 1`,
          [group.id, monthRecord.winner_member_id, monthRecord.id],
          client,
        );
        if (otherWin) {
          await client.query(
            `UPDATE bid_members SET has_won = TRUE, won_month = $1, updated_at = NOW() WHERE id = $2`,
            [otherWin.month_number, monthRecord.winner_member_id],
          );
        } else {
          await client.query(
            `UPDATE bid_members SET has_won = FALSE, won_month = NULL, updated_at = NOW() WHERE id = $1`,
            [monthRecord.winner_member_id],
          );
        }
      }

      if (winnerMember) {
        await client.query(
          `UPDATE bid_members SET has_won = TRUE, won_month = $1, updated_at = NOW() WHERE id = $2`,
          [d.monthNumber, winnerMember.id],
        );
      }

      for (const m of activeMembers) {
        const memberInstallment =
          !calc.isReserved && winnerMember && m.id === winnerMember.id && !group.winner_receives_dividend
            ? scheme.baseInstallmentPaise
            : calc.installmentPaise;

        const insertedDue = await pgQueryOne<{ id: number }>(
          `INSERT INTO member_dues (
            bid_month_id, bid_group_id, bid_member_id, customer_id, month_number, due_date, installment_paise, amount_paid_paise, status
          ) VALUES ($1, $2, $3, $4, $5, $6, $7, 0, $8)
          ON CONFLICT (bid_month_id, bid_member_id) DO UPDATE SET
            installment_paise = EXCLUDED.installment_paise,
            status = EXCLUDED.status,
            updated_at = NOW()
          RETURNING id`,
          [
            monthRecord.id,
            group.id,
            m.id,
            m.customer_id,
            d.monthNumber,
            monthRecord.due_date,
            memberInstallment,
            calc.isReserved ? 'COMPANY_RESERVED' : 'PENDING',
          ],
          client,
        );
        if (m.is_shared && m.secondary_customer_id && insertedDue) {
          await upsertSharedDueAllocationsInTx({
            client,
            chitCategory: 'BID',
            dueId: insertedDue.id,
            totalInstallmentPaise: memberInstallment,
            primaryCustomerId: m.customer_id,
            primarySlotHolderName: m.slot_holder_name,
            secondaryCustomerId: m.secondary_customer_id,
            secondarySlotHolderName: m.secondary_slot_holder_name,
            primarySharePct: m.primary_share_pct,
            status: calc.isReserved ? 'COMPANY_RESERVED' : 'PENDING',
          });
        }
      }

      await client.query(
        `INSERT INTO notifications (type, title, message, severity, related_entity_type, related_entity_id)
         VALUES ('AUCTION_REMINDER', $1, $2, 'INFO', 'bid_month', $3)`,
        [
          `${group.group_name} — Month ${d.monthNumber} Finalized`,
          calc.isReserved
            ? `Company-reserved month finalized. Full base installment ₹${calc.installmentPaise / 100} generated for ${activeMembers.length} members.`
            : `Finalized with bid ₹${calc.appliedBidPaise / 100}. Installment set to ₹${calc.installmentPaise / 100}.`,
          monthRecord.id,
        ],
      );

      await recordAuditLog(
        {
          user: req.user,
          action: 'BID_MONTH_FINALIZED',
          entityType: 'bid_month',
          entityId: monthRecord.id,
          details: {
            bidGroupId: group.id,
            monthNumber: d.monthNumber,
            isReserved: calc.isReserved,
            appliedBidPaise: calc.appliedBidPaise,
            installmentPaise: calc.installmentPaise,
            winnerMemberId: winnerMember?.id ?? null,
          },
          ipAddress: req.ip,
        },
        client,
      );

      return {
        bidMonth: updated
          ? { ...updated, snapshot_json: toJsonString(updated.snapshot_json, '{}') }
          : updated,
        calculation: calc,
      };
    });

    if ('error' in outcome) {
      res.status(outcome.errorStatus!).json({ error: outcome.error });
      return;
    }

    res.json({ bidMonth: outcome.bidMonth, calculation: outcome.calculation });
  },
);

bidChitRouter.post(
  '/auctions/:bidMonthId/reverse',
  requireAuth,
  requirePermission('payments.reverse'),
  async (req: AuthenticatedRequest, res) => {
    const bidMonthId = Number(req.params.bidMonthId);
    const schema = z.object({ reason: z.string().min(5).max(500) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'A detailed reversal reason (min 5 chars) is required.' });
      return;
    }

    const outcome = await runPgTransaction(async (client) => {
      const month = await pgQueryOne<{
        id: number;
        bid_group_id: number;
        month_number: number;
        winner_member_id: number | null;
        status: string;
      }>('SELECT * FROM bid_month WHERE id = $1 FOR UPDATE', [bidMonthId], client);

      if (!month) {
        return { errorStatus: 404, error: 'Bid month record not found' };
      }
      if (month.status !== 'FINALIZED') {
        return { errorStatus: 400, error: 'Only finalized bid months can be reversed.' };
      }

      const paidRow = await pgQueryOne<{ cnt: number }>(
        `SELECT COUNT(*) as cnt FROM member_dues WHERE bid_month_id = $1 AND amount_paid_paise > 0`,
        [bidMonthId],
        client,
      );
      if ((paidRow?.cnt ?? 0) > 0) {
        return {
          errorStatus: 409,
          error: 'Cannot reverse this auction because member payments have already been recorded. Reverse those payments first.',
        };
      }

      const payoutExists = await pgQueryOne<{ id: number }>(
        `SELECT id FROM payouts WHERE bid_month_id = $1 AND status = 'PAID'`,
        [bidMonthId],
        client,
      );
      if (payoutExists) {
        return {
          errorStatus: 409,
          error: 'Cannot reverse because winner payout has already been disbursed.',
        };
      }

      await client.query(
        `DELETE FROM shared_due_allocations
         WHERE chit_category = 'BID'
           AND member_due_id IN (SELECT id FROM member_dues WHERE bid_month_id = $1)`,
        [bidMonthId],
      );
      await client.query('DELETE FROM member_dues WHERE bid_month_id = $1', [bidMonthId]);
      if (month.winner_member_id) {
        await client.query(
          `UPDATE bid_members SET has_won = FALSE, won_month = NULL, updated_at = NOW() WHERE id = $1`,
          [month.winner_member_id],
        );
      }
      await client.query(
        `UPDATE bid_month
         SET status = 'PENDING', winner_member_id = NULL, winner_customer_id = NULL,
             applied_bid_paise = 0, payout_paise = 0, commission_paise = 0,
             dividend_pool_paise = 0, individual_dividend_paise = 0,
             snapshot_json = '{}'::jsonb, finalized_by = NULL, finalized_at = NULL, updated_at = NOW()
         WHERE id = $1`,
        [bidMonthId],
      );

      await recordAuditLog(
        {
          user: req.user,
          action: 'BID_MONTH_REVERSED',
          entityType: 'bid_month',
          entityId: bidMonthId,
          details: { reason: parsed.data.reason, monthNumber: month.month_number },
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

bidChitRouter.patch(
  '/months/:monthId/winner',
  requireAuth,
  requirePermission('bid_chit.auction'),
  async (req: AuthenticatedRequest, res) => {
    const monthId = Number(req.params.monthId);
    const parsed = z
      .object({
        winnerMemberId: z.number().int().positive(),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Please select a valid winning member.' });
      return;
    }

    const outcome = await runPgTransaction(async (client) => {
      const month = await pgQueryOne<{
        id: number;
        bid_group_id: number;
        month_number: number;
        is_reserved: boolean | number;
        winner_member_id: number | null;
        allow_duplicate_winners: boolean | number;
      }>(
        `SELECT bmo.id, bmo.bid_group_id, bmo.month_number, bmo.is_reserved, bmo.winner_member_id,
                bg.allow_duplicate_winners
         FROM bid_month bmo
         JOIN bid_group bg ON bg.id = bmo.bid_group_id
         WHERE bmo.id = $1
         FOR UPDATE OF bmo`,
        [monthId],
        client,
      );

      if (!month) {
        return { errorStatus: 404, error: 'Bid month record not found.' };
      }
      if (month.is_reserved) {
        return {
          errorStatus: 400,
          error: 'Company Reserved months cannot have an ordinary customer winner.',
        };
      }

      const payoutExists = await pgQueryOne<{ id: number }>(
        `SELECT id FROM payouts WHERE bid_month_id = $1 AND status = 'PAID'`,
        [monthId],
        client,
      );
      if (payoutExists) {
        return {
          errorStatus: 409,
          error: 'Winner cannot be changed after payout has already been disbursed for this month.',
        };
      }

      const member = await pgQueryOne<{
        id: number;
        customer_id: number;
        has_won: boolean | number;
        won_month: number | null;
        customer_name: string;
        customer_code: string;
        customer_mobile: string;
      }>(
        `SELECT bm.id, bm.customer_id, bm.has_won, bm.won_month,
                COALESCE(bm.slot_holder_name, c.full_name) as customer_name, c.customer_code, c.mobile as customer_mobile
         FROM bid_members bm
         JOIN customers c ON c.id = bm.customer_id
         WHERE bm.id = $1 AND bm.bid_group_id = $2 AND bm.status = 'ACTIVE'
         FOR UPDATE OF bm`,
        [parsed.data.winnerMemberId, month.bid_group_id],
        client,
      );

      if (!member) {
        return {
          errorStatus: 404,
          error: 'Selected customer is not an active member of this Bid Chit group.',
        };
      }

      if (member.id !== month.winner_member_id && !month.allow_duplicate_winners && member.has_won) {
        return {
          errorStatus: 409,
          error: `${member.customer_name} has already won Month ${member.won_month} in this group.`,
        };
      }

      if (month.winner_member_id && month.winner_member_id !== member.id) {
        const otherWins = await pgQueryOne<{ month_number: number }>(
          `SELECT month_number FROM bid_month
           WHERE bid_group_id = $1 AND winner_member_id = $2 AND id != $3
           ORDER BY month_number ASC LIMIT 1`,
          [month.bid_group_id, month.winner_member_id, month.id],
          client,
        );
        if (otherWins) {
          await client.query(
            `UPDATE bid_members SET has_won = TRUE, won_month = $1, updated_at = NOW() WHERE id = $2`,
            [otherWins.month_number, month.winner_member_id],
          );
        } else {
          await client.query(
            `UPDATE bid_members SET has_won = FALSE, won_month = NULL, updated_at = NOW() WHERE id = $1`,
            [month.winner_member_id],
          );
        }
      }

      await client.query(
        `UPDATE bid_month
         SET winner_member_id = $1, winner_customer_id = $2, updated_at = NOW()
         WHERE id = $3`,
        [member.id, member.customer_id, month.id],
      );

      await client.query(
        `UPDATE bid_members
         SET has_won = TRUE, won_month = $1, updated_at = NOW()
         WHERE id = $2`,
        [month.month_number, member.id],
      );

      await recordAuditLog(
        {
          user: req.user,
          action: 'BID_MONTH_WINNER_SELECTED',
          entityType: 'bid_month',
          entityId: month.id,
          details: {
            bidGroupId: month.bid_group_id,
            monthNumber: month.month_number,
            winnerMemberId: member.id,
            winnerCustomerId: member.customer_id,
            previousWinnerMemberId: month.winner_member_id,
          },
          ipAddress: req.ip,
        },
        client,
      );

      return {
        winner: {
          winner_member_id: member.id,
          winner_customer_id: member.customer_id,
          winner_customer_name: member.customer_name,
          winner_customer_code: member.customer_code,
          winner_customer_mobile: member.customer_mobile,
          month_number: month.month_number,
        },
      };
    });

    if ('error' in outcome) {
      res.status(outcome.errorStatus!).json({ error: outcome.error });
      return;
    }

    res.json({ winner: outcome.winner });
  },
);

bidChitRouter.patch(
  '/members/:memberId/withdrawal-month',
  requireAuth,
  requirePermission('bid_chit.manage'),
  async (req: AuthenticatedRequest, res) => {
    const memberId = Number(req.params.memberId);
    if (!Number.isSafeInteger(memberId) || memberId <= 0) {
      res.status(400).json({ error: 'Invalid Bid Chit member ID.' });
      return;
    }

    const schema = z.object({
      withdrawalMonth: z.number().int().positive().nullable(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid withdrawal month value.' });
      return;
    }

    const nextMonth = parsed.data.withdrawalMonth;
    const outcome = await runPgTransaction(async (client) => {
      const member = await pgQueryOne<{
        id: number;
        membership_code: string;
        bid_group_id: number;
        customer_id: number;
        won_month: number | null;
        duration_months: number;
      }>(
        `SELECT bm.id, bm.membership_code, bm.bid_group_id, bm.customer_id, bm.won_month, bs.duration_months
         FROM bid_members bm
         JOIN bid_group bg ON bg.id = bm.bid_group_id
         JOIN bid_scheme bs ON bs.id = bg.scheme_id
         WHERE bm.id = $1
         FOR UPDATE OF bm`,
        [memberId],
        client,
      );

      if (!member) {
        return { errorStatus: 404, error: 'Bid Chit member not found.' };
      }

      if (nextMonth !== null) {
        if (nextMonth > member.duration_months) {
          return {
            errorStatus: 400,
            error: `Withdrawal month must be between 1 and ${member.duration_months}.`,
          };
        }
        if (nextMonth === 2 || nextMonth === member.duration_months) {
          return {
            errorStatus: 400,
            error: `Month 2 and ending Month ${member.duration_months} are reserved for the company.`,
          };
        }
      }

      const paidOut = await pgQueryOne<{ id: number }>(
        `SELECT id FROM payouts WHERE bid_member_id = $1 AND status = 'PAID' LIMIT 1`,
        [memberId],
        client,
      );
      if (paidOut) {
        return {
          errorStatus: 409,
          error: 'Cannot change withdrawal month after payout has already been disbursed for this member.',
        };
      }

      const updated = await pgQueryOne(
        `UPDATE bid_members
         SET has_won = $1, won_month = $2, updated_at = NOW()
         WHERE id = $3
         RETURNING *`,
        [nextMonth !== null, nextMonth, memberId],
        client,
      );

      await recordAuditLog(
        {
          user: req.user,
          action: 'BID_WITHDRAWAL_MONTH_UPDATED',
          entityType: 'bid_members',
          entityId: memberId,
          details: {
            membershipCode: member.membership_code,
            bidGroupId: member.bid_group_id,
            previousWonMonth: member.won_month,
            newWonMonth: nextMonth,
          },
          ipAddress: req.ip,
        },
        client,
      );

      return { member: updated };
    });

    if ('error' in outcome) {
      res.status(outcome.errorStatus!).json({ error: outcome.error });
      return;
    }

    res.json({ member: outcome.member });
  },
);

bidChitRouter.patch(
  '/members/:memberId/shared-percentage',
  requireAuth,
  requirePermission('bid_chit.manage'),
  async (req: AuthenticatedRequest, res) => {
    const memberId = Number(req.params.memberId);
    if (!Number.isSafeInteger(memberId) || memberId <= 0) {
      res.status(400).json({ error: 'Invalid Bid Chit member ID.' });
      return;
    }

    const schema = z.object({
      primarySharePct: z.number().int().min(1).max(99),
      effectiveFromMonth: z.number().int().min(1).max(40),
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
        chitCategory: 'BID',
        membershipId: memberId,
        newPrimaryPct: parsed.data.primarySharePct,
        effectiveFromMonth: parsed.data.effectiveFromMonth,
        reason: parsed.data.reason,
        actorUserId: getActorUserId(req.user),
      });
      if (!updated.ok) return updated;

      await recordAuditLog(
        {
          user: req.user,
          action: 'BID_SHARED_PERCENTAGE_UPDATED',
          entityType: 'bid_members',
          entityId: memberId,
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

bidChitRouter.post(
  '/auctions/:bidMonthId/payout',
  requireAuth,
  requirePermission('payouts.manage'),
  async (req: AuthenticatedRequest, res) => {
    const bidMonthId = Number(req.params.bidMonthId);
    const schema = z.object({
      payoutDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
      paymentMethod: z.enum(['CASH', 'UPI', 'BANK_TRANSFER', 'CHEQUE', 'OTHER']),
      bidMemberId: z.number().int().positive().optional().nullable(),
      transactionRef: z.string().max(120).optional().nullable(),
      notes: z.string().max(500).optional().nullable(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid payout payload', issues: parsed.error.issues });
      return;
    }

    const d = parsed.data;
    const outcome = await runPgTransaction(async (client) => {
      const month = await pgQueryOne<{
        id: number;
        bid_group_id: number;
        month_number: number;
        is_reserved: boolean | number;
        winner_member_id: number | null;
        winner_customer_id: number | null;
        payout_paise: number;
        status: string;
      }>('SELECT * FROM bid_month WHERE id = $1 FOR UPDATE', [bidMonthId], client);

      if (!month) {
        return { errorStatus: 404, error: 'Bid month not found' };
      }
      if (month.status !== 'FINALIZED' || month.is_reserved || month.payout_paise <= 0) {
        return {
          errorStatus: 400,
          error: 'Payout is only available for finalized non-company months.',
        };
      }

      let targetMemberId: number | null = d.bidMemberId ?? month.winner_member_id ?? null;
      let targetCustomerId: number | null = month.winner_customer_id ?? null;

      if (d.bidMemberId) {
        const chosenMember = await pgQueryOne<{ id: number; customer_id: number }>(
          `SELECT id, customer_id FROM bid_members
           WHERE id = $1 AND bid_group_id = $2 AND status = 'ACTIVE'`,
          [d.bidMemberId, month.bid_group_id],
          client,
        );
        if (!chosenMember) {
          return {
            errorStatus: 404,
            error: 'Selected member is not an active member of this Bid Chit group.',
          };
        }
        targetMemberId = chosenMember.id;
        targetCustomerId = chosenMember.customer_id;
      }

      if (!targetCustomerId) {
        return {
          errorStatus: 400,
          error: 'Select a customer/member receiving payout for this month.',
        };
      }

      const existing = await pgQueryOne<{ id: number }>(
        `SELECT id FROM payouts
         WHERE bid_month_id = $1
           AND (
             ($2::bigint IS NOT NULL AND bid_member_id = $2)
             OR (bid_member_id IS NULL AND customer_id = $3)
           )`,
        [bidMonthId, targetMemberId, targetCustomerId],
        client,
      );
      if (existing) {
        return {
          errorStatus: 409,
          error: 'Payout has already been recorded for this member in this month.',
        };
      }

      const kycPayoutPolicy = await pgQueryOne<{ kyc_require_before_payout?: boolean | number }>(
        'SELECT kyc_require_before_payout FROM company_settings LIMIT 1',
        [],
        client,
      );
      if (kycPayoutPolicy?.kyc_require_before_payout) {
        const custKyc = await pgQueryOne<{ kyc_status: string }>(
          'SELECT kyc_status FROM customers WHERE id = $1',
          [targetCustomerId],
          client,
        );
        if (custKyc && custKyc.kyc_status !== 'VERIFIED') {
          return {
            errorStatus: 403,
            error: `Customer KYC must be VERIFIED before payout disbursement (current: ${custKyc.kyc_status}).`,
          };
        }
      }

      const payoutId = await nextPgSequenceId('payouts', 'id', client);
      const payoutCode = `PAYOUT-BD-${String(payoutId).padStart(5, '0')}`;

      const payout = await pgQueryOne(
        `INSERT INTO payouts (
          id, payout_code, chit_category, customer_id, bid_month_id, bid_member_id, month_number,
          payout_amount_paise, payout_date, payment_method, transaction_ref, status, notes, recorded_by
        ) VALUES ($1, $2, 'BID', $3, $4, $5, $6, $7, $8, $9, $10, 'PAID', $11, $12)
        RETURNING *`,
        [
          payoutId,
          payoutCode,
          targetCustomerId,
          month.id,
          targetMemberId,
          month.month_number,
          month.payout_paise,
          d.payoutDate,
          d.paymentMethod,
          d.transactionRef || null,
          d.notes || null,
          getActorUserId(req.user),
        ],
        client,
      );

      if (targetMemberId) {
        const winMember = await pgQueryOne<{
          is_shared: boolean;
          customer_id: number;
          slot_holder_name: string | null;
          secondary_customer_id: number | null;
          secondary_slot_holder_name: string | null;
          primary_share_pct: number;
        }>(
          `SELECT is_shared, customer_id, slot_holder_name, secondary_customer_id, secondary_slot_holder_name, primary_share_pct
           FROM bid_members WHERE id = $1`,
          [targetMemberId],
          client,
        );
        if (kycPayoutPolicy?.kyc_require_before_payout && winMember?.is_shared && winMember.secondary_customer_id) {
          const secKyc = await pgQueryOne<{ kyc_status: string }>(
            'SELECT kyc_status FROM customers WHERE id = $1',
            [winMember.secondary_customer_id],
            client,
          );
          if (secKyc && secKyc.kyc_status !== 'VERIFIED') {
            return {
              errorStatus: 403,
              error: `Second holder KYC must be VERIFIED before payout disbursement (current: ${secKyc.kyc_status}).`,
            };
          }
        }
        if (winMember?.is_shared && winMember.secondary_customer_id) {
          await recordSharedPayoutAllocationsInTx({
            client,
            payoutId,
            totalPayoutPaise: month.payout_paise,
            primaryCustomerId: winMember.customer_id,
            primarySlotHolderName: winMember.slot_holder_name,
            secondaryCustomerId: winMember.secondary_customer_id,
            secondarySlotHolderName: winMember.secondary_slot_holder_name,
            primarySharePct: winMember.primary_share_pct,
          });
        }

        await client.query(
          `UPDATE bid_members
           SET has_won = TRUE, won_month = COALESCE(won_month, $1), updated_at = NOW()
           WHERE id = $2`,
          [month.month_number, targetMemberId],
        );
      }

      await recordAuditLog(
        {
          user: req.user,
          action: 'BID_PAYOUT_DISBURSED',
          entityType: 'payouts',
          entityId: payoutId,
          details: {
            bidMonthId,
            bidMemberId: targetMemberId,
            customerId: targetCustomerId,
            payoutPaise: month.payout_paise,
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
