import type { PoolClient } from 'pg';
import { pgExecute, pgQuery, pgQueryOne } from '../db/postgres';
import {
  splitAmountBySharePct,
  validateSharedMembershipInput,
} from '../../shared/sharedMembership';
import { businessNow } from '../../shared/businessDate';
import type { AuthUser } from '../../shared/types';
import {
  EnrollmentValidationError,
  resolveIndirectSlotHolderInTx,
  resolveOrCreateCustomerInTx,
  type ResolvedCustomer,
} from './customerEnrollmentService';

export interface ResolvedSharedMembershipSetup {
  isShared: boolean;
  secondaryCustomer: ResolvedCustomer | null;
  secondarySlotHolderName: string | null;
  primarySharePct: number;
  secondarySharePct: number;
}

export interface SharedDueAllocationRecord {
  id: number;
  chit_category: 'FIXED' | 'BID';
  fixed_due_id: number | null;
  member_due_id: number | null;
  holder_position: 1 | 2;
  holder_role: 'PRIMARY' | 'SECONDARY';
  customer_id: number;
  slot_holder_name: string | null;
  customer_name: string;
  customer_code: string;
  customer_mobile: string;
  share_pct: number;
  allocated_paise: number;
  amount_paid_paise: number;
  balance_paise: number;
  status: string;
}

/**
 * Validates and resolves secondary holder + share percentages inside an enrollment transaction.
 */
export async function resolveSharedMembershipSetupInTx(params: {
  client: PoolClient;
  primaryCustomer: ResolvedCustomer;
  isShared?: boolean;
  secondaryCustomerId?: number | null;
  secondaryIndirectCustomerId?: string | null;
  secondaryIndirectName?: string | null;
  primarySharePct?: number | null;
  registrationDate: string;
  user?: AuthUser | null;
  ipAddress?: string | null;
}): Promise<ResolvedSharedMembershipSetup> {
  if (!params.isShared) {
    return {
      isShared: false,
      secondaryCustomer: null,
      secondarySlotHolderName: null,
      primarySharePct: 100,
      secondarySharePct: 0,
    };
  }

  const check = validateSharedMembershipInput({
    isShared: true,
    primaryCustomerId: params.primaryCustomer.id,
    secondaryCustomerId: params.secondaryCustomerId ?? null,
    firstSharePctInput: params.primarySharePct ?? null,
  });
  if (!check.ok) {
    throw new EnrollmentValidationError(check.error, 400);
  }

  const secondaryCustomer = await resolveOrCreateCustomerInTx({
    client: params.client,
    customerId: params.secondaryCustomerId,
    registrationDate: params.registrationDate,
    user: params.user,
    ipAddress: params.ipAddress,
  });

  const { slotHolderName } = await resolveIndirectSlotHolderInTx({
    client: params.client,
    customerId: secondaryCustomer.id,
    directCustomerName: secondaryCustomer.full_name,
    indirectCustomerId: params.secondaryIndirectCustomerId,
    indirectName: params.secondaryIndirectName,
  });

  return {
    isShared: true,
    secondaryCustomer,
    secondarySlotHolderName: slotHolderName,
    primarySharePct: check.firstPct,
    secondarySharePct: check.secondPct,
  };
}

/**
 * Inserts or updates the two holder allocation rows for a single Fixed or Bid due.
 */
export async function upsertSharedDueAllocationsInTx(params: {
  client: PoolClient;
  chitCategory: 'FIXED' | 'BID';
  dueId: number;
  totalInstallmentPaise: number;
  primaryCustomerId: number;
  primarySlotHolderName: string | null;
  secondaryCustomerId: number;
  secondarySlotHolderName: string | null;
  primarySharePct: number;
  status?: string;
}): Promise<void> {
  const split = splitAmountBySharePct(params.totalInstallmentPaise, params.primarySharePct);
  const status = params.status || 'PENDING';
  const fixedDueId = params.chitCategory === 'FIXED' ? params.dueId : null;
  const memberDueId = params.chitCategory === 'BID' ? params.dueId : null;

  const conflictCol = params.chitCategory === 'FIXED' ? 'fixed_due_id' : 'member_due_id';
  const holders: Array<{
    pos: 1 | 2;
    customerId: number;
    slotHolderName: string | null;
    sharePct: number;
    allocatedPaise: number;
  }> = [
    {
      pos: 1,
      customerId: params.primaryCustomerId,
      slotHolderName: params.primarySlotHolderName,
      sharePct: split.firstPct,
      allocatedPaise: split.firstPaise,
    },
    {
      pos: 2,
      customerId: params.secondaryCustomerId,
      slotHolderName: params.secondarySlotHolderName,
      sharePct: split.secondPct,
      allocatedPaise: split.secondPaise,
    },
  ];

  for (const h of holders) {
    await params.client.query(
      `INSERT INTO shared_due_allocations (
        chit_category, fixed_due_id, member_due_id, holder_position,
        customer_id, slot_holder_name, share_pct, allocated_paise, amount_paid_paise, status
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 0, $9)
      ON CONFLICT (${conflictCol}, holder_position) WHERE ${conflictCol} IS NOT NULL
      DO UPDATE SET
        customer_id = EXCLUDED.customer_id,
        slot_holder_name = EXCLUDED.slot_holder_name,
        share_pct = EXCLUDED.share_pct,
        allocated_paise = EXCLUDED.allocated_paise,
        status = CASE
          WHEN shared_due_allocations.amount_paid_paise >= EXCLUDED.allocated_paise THEN 'PAID'
          WHEN shared_due_allocations.amount_paid_paise > 0 THEN 'PARTIALLY_PAID'
          ELSE EXCLUDED.status
        END,
        updated_at = NOW()`,
      [
        params.chitCategory,
        fixedDueId,
        memberDueId,
        h.pos,
        h.customerId,
        h.slotHolderName,
        h.sharePct,
        h.allocatedPaise,
        status,
      ],
    );
  }
}

export async function loadSharedAllocationsMap(
  chitCategory: 'FIXED' | 'BID',
  dueIds: number[],
  client?: PoolClient,
): Promise<Map<number, SharedDueAllocationRecord[]>> {
  const result = new Map<number, SharedDueAllocationRecord[]>();
  if (dueIds.length === 0) return result;

  const col = chitCategory === 'FIXED' ? 'fixed_due_id' : 'member_due_id';
  const rows = await pgQuery<SharedDueAllocationRecord>(
    `SELECT sda.*,
            CASE WHEN sda.holder_position = 1 THEN 'PRIMARY' ELSE 'SECONDARY' END AS holder_role,
            GREATEST(0, sda.allocated_paise - sda.amount_paid_paise) AS balance_paise,
            COALESCE(sda.slot_holder_name, c.full_name) AS customer_name,
            c.customer_code, c.mobile AS customer_mobile
     FROM shared_due_allocations sda
     JOIN customers c ON c.id = sda.customer_id
     WHERE sda.chit_category = $1 AND sda.${col} = ANY($2::bigint[])
     ORDER BY sda.${col} ASC, sda.holder_position ASC`,
    [chitCategory, dueIds],
    client,
  );

  for (const row of rows) {
    const key = Number(chitCategory === 'FIXED' ? row.fixed_due_id : row.member_due_id);
    const list = result.get(key) || [];
    const allocatedPaise = Number(row.allocated_paise);
    const paidPaise = Number(row.amount_paid_paise);
    list.push({
      ...row,
      allocated_paise: allocatedPaise,
      amount_paid_paise: paidPaise,
      balance_paise: Math.max(0, allocatedPaise - paidPaise),
    });
    result.set(key, list);
  }
  return result;
}

export async function recordSharedPayoutAllocationsInTx(params: {
  client: PoolClient;
  payoutId: number;
  totalPayoutPaise: number;
  primaryCustomerId: number;
  primarySlotHolderName: string | null;
  secondaryCustomerId: number;
  secondarySlotHolderName: string | null;
  primarySharePct: number;
}): Promise<void> {
  const split = splitAmountBySharePct(params.totalPayoutPaise, params.primarySharePct);
  const rows = [
    {
      pos: 1,
      customerId: params.primaryCustomerId,
      slotName: params.primarySlotHolderName,
      pct: split.firstPct,
      paise: split.firstPaise,
    },
    {
      pos: 2,
      customerId: params.secondaryCustomerId,
      slotName: params.secondarySlotHolderName,
      pct: split.secondPct,
      paise: split.secondPaise,
    },
  ];
  for (const row of rows) {
    await params.client.query(
      `INSERT INTO shared_payout_allocations (
        payout_id, holder_position, customer_id, slot_holder_name, share_pct, entitlement_paise
      ) VALUES ($1, $2, $3, $4, $5, $6)`,
      [params.payoutId, row.pos, row.customerId, row.slotName, row.pct, row.paise],
    );
  }
}

/**
 * Safely updates shared membership percentages starting from `effectiveFromMonth`,
 * refusing to alter finalized auctions, paid/partially paid periods, or disbursed payouts.
 */
export async function updateSharedMembershipPctInTx(params: {
  client: PoolClient;
  chitCategory: 'FIXED' | 'BID';
  membershipId: number;
  newPrimaryPct: number;
  effectiveFromMonth: number;
  reason: string;
  actorUserId: number | null;
}): Promise<
  | {
      ok: true;
      previousPrimaryPct: number;
      previousSecondaryPct: number;
      newPrimaryPct: number;
      newSecondaryPct: number;
      updatedDueCount: number;
    }
  | { ok: false; statusCode: number; error: string }
> {
  const { client, chitCategory, membershipId, newPrimaryPct, effectiveFromMonth } = params;
  if (!Number.isInteger(newPrimaryPct) || newPrimaryPct < 1 || newPrimaryPct > 99) {
    return {
      ok: false,
      statusCode: 400,
      error: 'First Member Share must be a whole integer between 1% and 99%.',
    };
  }
  const newSecondaryPct = 100 - newPrimaryPct;

  if (chitCategory === 'FIXED') {
    const fc = await pgQueryOne<{
      id: number;
      customer_id: number;
      slot_holder_name: string | null;
      secondary_customer_id: number | null;
      secondary_slot_holder_name: string | null;
      is_shared: boolean;
      primary_share_pct: number;
      secondary_share_pct: number;
      payout_status: string;
    }>('SELECT * FROM fixed_customers WHERE id = $1 FOR UPDATE', [membershipId], client);

    if (!fc) return { ok: false, statusCode: 404, error: 'Fixed Chit membership not found.' };
    if (!fc.is_shared || !fc.secondary_customer_id) {
      return { ok: false, statusCode: 400, error: 'This membership is not a Shared Membership.' };
    }
    if (fc.payout_status === 'PAID') {
      return {
        ok: false,
        statusCode: 409,
        error: 'Cannot change sharing percentages after payout has already been disbursed.',
      };
    }

    const blockedDues = await pgQuery<{ month_number: number }>(
      `SELECT month_number FROM fixed_dues
       WHERE fixed_customer_id = $1
         AND month_number >= $2
         AND amount_paid_paise > 0
       ORDER BY month_number ASC`,
      [membershipId, effectiveFromMonth],
      client,
    );
    if (blockedDues.length > 0) {
      return {
        ok: false,
        statusCode: 409,
        error: `Payments already exist from Month ${blockedDues[0].month_number} onward. Choose a future month after all existing payments to preserve finalized history.`,
      };
    }

    const targetDues = await pgQuery<{
      id: number;
      installment_paise: number;
      status: string;
    }>(
      `SELECT id, installment_paise, status
       FROM fixed_dues
       WHERE fixed_customer_id = $1 AND month_number >= $2
       FOR UPDATE`,
      [membershipId, effectiveFromMonth],
      client,
    );

    for (const d of targetDues) {
      await upsertSharedDueAllocationsInTx({
        client,
        chitCategory: 'FIXED',
        dueId: d.id,
        totalInstallmentPaise: d.installment_paise,
        primaryCustomerId: fc.customer_id,
        primarySlotHolderName: fc.slot_holder_name,
        secondaryCustomerId: fc.secondary_customer_id,
        secondarySlotHolderName: fc.secondary_slot_holder_name,
        primarySharePct: newPrimaryPct,
        status: d.status,
      });
    }

    await pgExecute(
      `UPDATE fixed_customers
       SET primary_share_pct = $1, secondary_share_pct = $2, updated_at = NOW()
       WHERE id = $3`,
      [newPrimaryPct, newSecondaryPct, membershipId],
      client,
    );

    await client.query(
      `INSERT INTO shared_membership_share_history (
        chit_category, fixed_customer_id, bid_member_id, effective_from_month, effective_date,
        previous_primary_pct, previous_secondary_pct, new_primary_pct, new_secondary_pct, reason, changed_by
      ) VALUES ('FIXED', $1, NULL, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        membershipId,
        effectiveFromMonth,
        businessNow().date,
        fc.primary_share_pct,
        fc.secondary_share_pct,
        newPrimaryPct,
        newSecondaryPct,
        params.reason.trim(),
        params.actorUserId,
      ],
    );

    return {
      ok: true,
      previousPrimaryPct: fc.primary_share_pct,
      previousSecondaryPct: fc.secondary_share_pct,
      newPrimaryPct,
      newSecondaryPct,
      updatedDueCount: targetDues.length,
    };
  }

  // BID CHIT
  const bm = await pgQueryOne<{
    id: number;
    bid_group_id: number;
    customer_id: number;
    slot_holder_name: string | null;
    secondary_customer_id: number | null;
    secondary_slot_holder_name: string | null;
    is_shared: boolean;
    primary_share_pct: number;
    secondary_share_pct: number;
  }>('SELECT * FROM bid_members WHERE id = $1 FOR UPDATE', [membershipId], client);

  if (!bm) return { ok: false, statusCode: 404, error: 'Bid Chit membership not found.' };
  if (!bm.is_shared || !bm.secondary_customer_id) {
    return { ok: false, statusCode: 400, error: 'This membership is not a Shared Membership.' };
  }

  const paidOut = await pgQueryOne<{ id: number }>(
    `SELECT id FROM payouts WHERE bid_member_id = $1 AND status = 'PAID' LIMIT 1`,
    [membershipId],
    client,
  );
  if (paidOut) {
    return {
      ok: false,
      statusCode: 409,
      error: 'Cannot change sharing percentages after payout has already been disbursed.',
    };
  }

  const blockedMonths = await pgQuery<{ month_number: number }>(
    `SELECT DISTINCT md.month_number
     FROM member_dues md
     JOIN bid_month bmo ON bmo.id = md.bid_month_id
     WHERE md.bid_member_id = $1
       AND md.month_number >= $2
       AND (md.amount_paid_paise > 0 OR bmo.status = 'FINALIZED')
     ORDER BY md.month_number ASC`,
    [membershipId, effectiveFromMonth],
    client,
  );
  if (blockedMonths.length > 0) {
    return {
      ok: false,
      statusCode: 409,
      error: `Finalized bills or payments already exist for Month ${blockedMonths[0].month_number} onward. Choose a future unfinalized month.`,
    };
  }

  const targetDues = await pgQuery<{ id: number; installment_paise: number; status: string }>(
    `SELECT id, installment_paise, status
     FROM member_dues
     WHERE bid_member_id = $1 AND month_number >= $2
     FOR UPDATE`,
    [membershipId, effectiveFromMonth],
    client,
  );

  for (const d of targetDues) {
    await upsertSharedDueAllocationsInTx({
      client,
      chitCategory: 'BID',
      dueId: d.id,
      totalInstallmentPaise: d.installment_paise,
      primaryCustomerId: bm.customer_id,
      primarySlotHolderName: bm.slot_holder_name,
      secondaryCustomerId: bm.secondary_customer_id,
      secondarySlotHolderName: bm.secondary_slot_holder_name,
      primarySharePct: newPrimaryPct,
      status: d.status,
    });
  }

  await pgExecute(
    `UPDATE bid_members
     SET primary_share_pct = $1, secondary_share_pct = $2, updated_at = NOW()
     WHERE id = $3`,
    [newPrimaryPct, newSecondaryPct, membershipId],
    client,
  );

  await client.query(
    `INSERT INTO shared_membership_share_history (
      chit_category, fixed_customer_id, bid_member_id, effective_from_month, effective_date,
      previous_primary_pct, previous_secondary_pct, new_primary_pct, new_secondary_pct, reason, changed_by
    ) VALUES ('BID', NULL, $1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [
      membershipId,
      effectiveFromMonth,
      businessNow().date,
      bm.primary_share_pct,
      bm.secondary_share_pct,
      newPrimaryPct,
      newSecondaryPct,
      params.reason.trim(),
      params.actorUserId,
    ],
  );

  return {
    ok: true,
    previousPrimaryPct: bm.primary_share_pct,
    previousSecondaryPct: bm.secondary_share_pct,
    newPrimaryPct,
    newSecondaryPct,
    updatedDueCount: targetDues.length,
  };
}
