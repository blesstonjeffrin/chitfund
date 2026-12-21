import { unusedGroupName } from '../../shared/fixedGroups';
import {
  nextPgSequenceId,
  pgExecute,
  pgQuery,
  pgQueryOne,
  runPgTransaction,
} from '../db/postgres';
import { computeMonthlyDueDate15th, generateFixedRegistrationPreview } from '../../shared/fixedChitEngine';
import { calculateBidMonth, getBidSchemeByCode } from '../../shared/bidChitEngine';
import { FIXED_SCHEDULE_DATA } from '../../shared/fixedChitData';
import { BID_1L_STANDARD_SCHEDULE } from '../../shared/bidChitData';

/**
 * Seeds clearly labeled demo records (`is_demo = TRUE`) into the isolated database
 * during local evaluation or synthetic testing only. Prohibited in production.
 */
export async function seedDemoData(userId: number | null): Promise<{ created: boolean; message: string }> {
  if (process.env.NODE_ENV === 'production' || process.env.VERCEL || process.env.VERCEL_ENV) {
    throw new Error('Demo dataset seeding is strictly disabled in production environments.');
  }

  const actorUserId = userId && userId > 0 ? userId : null;
  const existing = await pgQueryOne<{ cnt: number }>('SELECT COUNT(*) as cnt FROM customers WHERE is_demo = TRUE');
  if ((existing?.cnt ?? 0) > 0) {
    return { created: false, message: 'Demo dataset is already loaded.' };
  }

  return runPgTransaction(async (client) => {
    const baseCustomers = [
      { name: 'Raghavendra Kulkarni', mobile: '9845011201', email: 'raghav.k@example.com', address: '42 Jayanagar 4th Block, Bengaluru', reg: '2026-06-01' },
      { name: 'Meenakshi Sundaram', mobile: '9845011202', email: 'meenakshi.s@example.com', address: '18 Indiranagar 100ft Rd, Bengaluru', reg: '2026-06-02' },
      { name: 'Arjun Deshmukh', mobile: '9845011203', email: 'arjun.d@example.com', address: '7 Malleswaram 8th Cross, Bengaluru', reg: '2026-06-03' },
      { name: 'Priya Venkatesh', mobile: '9845011204', email: 'priya.v@example.com', address: '91 Koramangala 6th Block, Bengaluru', reg: '2026-06-05' },
      { name: 'Suresh Babu Nair', mobile: '9845011205', email: 'suresh.n@example.com', address: '12 Rajajinagar 2nd Stage, Bengaluru', reg: '2026-06-06' },
      { name: 'Kavitha Krishnan', mobile: '9845011206', email: 'kavitha.k@example.com', address: '55 Sadashivanagar, Bengaluru', reg: '2026-06-08' },
    ];

    const customerIds: number[] = [];
    for (const c of baseCustomers) {
      const id = await nextPgSequenceId('customers', 'id', client);
      const code = `CUS-${String(id).padStart(4, '0')}`;
      await pgExecute(
        `INSERT INTO customers (id, customer_code, full_name, mobile, email, address, registration_date, status, notes, is_demo)
         VALUES ($1, $2, $3, $4, $5, $6, $7, 'ACTIVE', 'Sample demo customer record', TRUE)`,
        [id, code, c.name, c.mobile, c.email, c.address, c.reg],
        client,
      );
      customerIds.push(id);
    }

    const existingGroupNames = (
      await pgQuery<{ group_name: string }>('SELECT group_name FROM fixed_groups', [], client)
    ).map((g) => g.group_name);
    const labelA = unusedGroupName('A', existingGroupNames);
    const labelB = unusedGroupName('B', [...existingGroupNames, labelA]);
    const labels = { A: labelA, B: labelB };

    const fgAId = await nextPgSequenceId('fixed_groups', 'id', client);
    await pgExecute(
      `INSERT INTO fixed_groups (id, group_code, group_name, series_code, start_date, enforce_unique_withdrawal_month, status, is_demo)
       VALUES ($1, $2, $3, 'A', '2026-07-01', TRUE, 'ACTIVE', TRUE)`,
      [fgAId, `FX-A-${String(fgAId).padStart(3, '0')}`, labels.A],
      client,
    );

    const fgBId = await nextPgSequenceId('fixed_groups', 'id', client);
    await pgExecute(
      `INSERT INTO fixed_groups (id, group_code, group_name, series_code, start_date, enforce_unique_withdrawal_month, status, is_demo)
       VALUES ($1, $2, $3, 'B', '2026-08-01', TRUE, 'ACTIVE', TRUE)`,
      [fgBId, `FX-B-${String(fgBId).padStart(3, '0')}`, labels.B],
      client,
    );

    const enrollFixed = async (
      customerId: number,
      groupId: number,
      seriesCode: 'A' | 'B',
      startDate: string,
      withdrawalMonth: number,
      paidUpToMonth: number,
    ) => {
      const preview = generateFixedRegistrationPreview(seriesCode, withdrawalMonth, FIXED_SCHEDULE_DATA);
      const fcId = await nextPgSequenceId('fixed_customers', 'id', client);
      const mCode = `FXM-${seriesCode}-${String(fcId).padStart(4, '0')}`;
      await pgExecute(
        `INSERT INTO fixed_customers (id, membership_code, customer_id, group_id, series_code, withdrawal_month, registration_date, payout_amount_paise, total_payable_paise, payout_status, membership_status, is_demo)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'PENDING', 'ACTIVE', TRUE)`,
        [
          fcId,
          mCode,
          customerId,
          groupId,
          seriesCode,
          withdrawalMonth,
          startDate,
          preview.payoutPaise,
          preview.totalPayablePaise,
        ],
        client,
      );

      for (const row of preview.schedule) {
        const dueDate = computeMonthlyDueDate15th(startDate, row.monthNumber);
        const isPaid = row.monthNumber <= paidUpToMonth;
        const status = isPaid ? 'PAID' : 'PENDING';

        const dueRow = await pgQueryOne<{ id: number }>(
          `INSERT INTO fixed_dues (fixed_customer_id, customer_id, series_code, month_number, due_date, installment_type, installment_paise, amount_paid_paise, status, is_withdrawal_month)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
           RETURNING id`,
          [
            fcId,
            customerId,
            seriesCode,
            row.monthNumber,
            dueDate,
            row.installmentType,
            row.installmentPaise,
            isPaid ? row.installmentPaise : 0,
            status,
            Boolean(row.isWithdrawalMonth),
          ],
          client,
        );

        if (isPaid && dueRow) {
          const payId = await nextPgSequenceId('payments', 'id', client);
          const pCode = `PAY-${String(payId).padStart(5, '0')}`;
          await pgExecute(
            `INSERT INTO payments (id, payment_code, customer_id, chit_category, fixed_customer_id, fixed_due_id, month_number, amount_paise, payment_method, payment_status, payment_date, transaction_ref, recorded_by, verified_by, is_demo)
             VALUES ($1, $2, $3, 'FIXED', $4, $5, $6, $7, 'UPI', 'COMPLETED', $8, $9, $10, $11, TRUE)`,
            [
              payId,
              pCode,
              customerId,
              fcId,
              dueRow.id,
              row.monthNumber,
              row.installmentPaise,
              dueDate,
              `DEMO-UPI-${pCode}`,
              actorUserId,
              actorUserId,
            ],
            client,
          );
          const rcpId = await nextPgSequenceId('receipts', 'id', client);
          await pgExecute(
            `INSERT INTO receipts (id, receipt_number, payment_id, customer_id, chit_category, group_name, month_number, amount_paise, remaining_outstanding_paise, payment_method, transaction_ref, issued_date, issued_by)
             VALUES ($1, $2, $3, $4, 'FIXED', $5, $6, $7, 0, 'UPI', $8, $9, $10)`,
            [
              rcpId,
              `RCP-2026-${String(rcpId).padStart(5, '0')}`,
              payId,
              customerId,
              labels[seriesCode],
              row.monthNumber,
              row.installmentPaise,
              `DEMO-UPI-${pCode}`,
              dueDate,
              actorUserId,
            ],
            client,
          );
        }
      }
      return fcId;
    };

    await enrollFixed(customerIds[0], fgAId, 'A', '2026-07-01', 7, 5);
    const fc2Id = await enrollFixed(customerIds[1], fgAId, 'A', '2026-07-01', 2, 5);
    await enrollFixed(customerIds[2], fgBId, 'B', '2026-08-01', 12, 4);

    const poId1 = await nextPgSequenceId('payouts', 'id', client);
    await pgExecute(
      `INSERT INTO payouts (id, payout_code, chit_category, customer_id, fixed_customer_id, month_number, payout_amount_paise, payout_date, payment_method, transaction_ref, status, notes, recorded_by, is_demo)
       VALUES ($1, $2, 'FIXED', $3, $4, 2, 9600000, '2026-08-05', 'BANK_TRANSFER', 'DEMO-NEFT-001', 'PAID', 'Demo Month 2 Fixed Chit Payout', $5, TRUE)`,
      [poId1, `PAYOUT-FX-${String(poId1).padStart(5, '0')}`, customerIds[1], fc2Id, actorUserId],
      client,
    );
    await pgExecute(
      `UPDATE fixed_customers SET payout_status = 'PAID', payout_paid_date = '2026-08-05' WHERE id = $1`,
      [fc2Id],
      client,
    );

    const scheme3L = getBidSchemeByCode('BID_3L');
    const schemeDb3L = await pgQueryOne<{ id: number }>(
      `SELECT id FROM bid_scheme WHERE scheme_code = 'BID_3L'`,
      [],
      client,
    );
    const bgId = await nextPgSequenceId('bid_group', 'id', client);
    const maxBgNameRow = await pgQueryOne<{ last: number }>(
      `SELECT COALESCE(MAX(CASE WHEN group_name ~ '^BID[0-9]+$' THEN SUBSTRING(group_name FROM 4)::integer ELSE 0 END), 0) AS last FROM bid_group`,
      [],
      client,
    );
    await pgExecute(
      `INSERT INTO bid_group (id, group_code, group_name, scheme_id, member_count, rounding_policy, winner_receives_dividend, allow_duplicate_winners, max_bid_bps, start_date, status, is_demo)
       VALUES ($1, $2, $3, $4, 20, 'FLOOR', TRUE, FALSE, 4500, '2026-09-01', 'ACTIVE', TRUE)`,
      [bgId, `BD-3L-${String(bgId).padStart(3, '0')}`, `BID${(maxBgNameRow?.last ?? 0) + 1}`, schemeDb3L!.id],
      client,
    );

    const bidMemberIds: number[] = [];
    for (let i = 0; i < customerIds.length; i += 1) {
      const bmId = await nextPgSequenceId('bid_members', 'id', client);
      await pgExecute(
        `INSERT INTO bid_members (id, membership_code, bid_group_id, customer_id, slot_number, joined_date, status, is_demo)
         VALUES ($1, $2, $3, $4, $5, '2026-09-01', 'ACTIVE', TRUE)`,
        [bmId, `BDM-${String(bmId).padStart(4, '0')}`, bgId, customerIds[i], i + 1],
        client,
      );
      bidMemberIds.push(bmId);
    }

    for (let m = 1; m <= scheme3L.durationMonths; m += 1) {
      const dueDate = computeMonthlyDueDate15th('2026-09-01', m);
      const isReserved = m === 2 || m === scheme3L.durationMonths;
      if (m === 1) {
        const calc = calculateBidMonth({
          scheme: scheme3L,
          monthNumber: 1,
          memberCount: 20,
          bidAmountPaise: 50000 * 100,
          roundingPolicy: 'FLOOR',
          standardSchedule: BID_1L_STANDARD_SCHEDULE,
        });
        const bmMonth = await pgQueryOne<{ id: number }>(
          `INSERT INTO bid_month (bid_group_id, month_number, due_date, auction_date, is_reserved, winner_member_id, winner_customer_id, applied_bid_paise, payout_paise, commission_paise, dividend_pool_paise, individual_dividend_paise, installment_paise, status, snapshot_json, finalized_by, finalized_at)
           VALUES ($1, 1, $2, '2026-09-05', FALSE, $3, $4, $5, $6, $7, $8, $9, $10, 'FINALIZED', $11::jsonb, $12, NOW())
           RETURNING id`,
          [
            bgId,
            dueDate,
            bidMemberIds[3],
            customerIds[3],
            calc.appliedBidPaise,
            calc.payoutPaise,
            calc.commissionPaise,
            calc.dividendPoolPaise,
            calc.individualDividendPaise,
            calc.installmentPaise,
            JSON.stringify(calc),
            actorUserId,
          ],
          client,
        );
        const bidMonthId = bmMonth!.id;
        await pgExecute(`UPDATE bid_members SET has_won = TRUE, won_month = 1 WHERE id = $1`, [bidMemberIds[3]], client);
        for (let idx = 0; idx < bidMemberIds.length; idx += 1) {
          await pgExecute(
            `INSERT INTO member_dues (bid_month_id, bid_group_id, bid_member_id, customer_id, month_number, due_date, installment_paise, amount_paid_paise, status)
             VALUES ($1, $2, $3, $4, 1, $5, $6, $7, $8)`,
            [
              bidMonthId,
              bgId,
              bidMemberIds[idx],
              customerIds[idx],
              dueDate,
              calc.installmentPaise,
              idx < 4 ? calc.installmentPaise : 0,
              idx < 4 ? 'PAID' : 'PENDING',
            ],
            client,
          );
        }
        const poId2 = await nextPgSequenceId('payouts', 'id', client);
        await pgExecute(
          `INSERT INTO payouts (id, payout_code, chit_category, customer_id, bid_month_id, month_number, payout_amount_paise, payout_date, payment_method, transaction_ref, status, notes, recorded_by, is_demo)
           VALUES ($1, $2, 'BID', $3, $4, 1, $5, '2026-09-07', 'BANK_TRANSFER', 'DEMO-NEFT-BD01', 'PAID', 'Demo Month 1 Bid Chit Winner Payout', $6, TRUE)`,
          [poId2, `PAYOUT-BD-${String(poId2).padStart(5, '0')}`, customerIds[3], bidMonthId, calc.payoutPaise, actorUserId],
          client,
        );
      } else if (m === 2) {
        const calc = calculateBidMonth({
          scheme: scheme3L,
          monthNumber: 2,
          memberCount: 20,
        });
        const bmMonth = await pgQueryOne<{ id: number }>(
          `INSERT INTO bid_month (bid_group_id, month_number, due_date, auction_date, is_reserved, installment_paise, status, snapshot_json, finalized_by, finalized_at)
           VALUES ($1, 2, $2, '2026-10-05', TRUE, $3, 'FINALIZED', $4::jsonb, $5, NOW())
           RETURNING id`,
          [bgId, dueDate, calc.installmentPaise, JSON.stringify(calc), actorUserId],
          client,
        );
        const bidMonthId = bmMonth!.id;
        for (let idx = 0; idx < bidMemberIds.length; idx += 1) {
          await pgExecute(
            `INSERT INTO member_dues (bid_month_id, bid_group_id, bid_member_id, customer_id, month_number, due_date, installment_paise, amount_paid_paise, status)
             VALUES ($1, $2, $3, $4, 2, $5, $6, 0, 'COMPANY_RESERVED')`,
            [bidMonthId, bgId, bidMemberIds[idx], customerIds[idx], dueDate, calc.installmentPaise],
            client,
          );
        }
      } else {
        await pgExecute(
          `INSERT INTO bid_month (bid_group_id, month_number, due_date, is_reserved, installment_paise, status)
           VALUES ($1, $2, $3, $4, $5, 'PENDING')`,
          [bgId, m, dueDate, isReserved, scheme3L.baseInstallmentPaise],
          client,
        );
      }
    }

    await pgExecute(
      `INSERT INTO notifications (type, title, message, severity)
       VALUES ('SYSTEM', 'Demo Dataset Loaded', 'Sample customers, Fixed Chit Series A & B, and Bid Chit ₹3L records have been loaded for testing.', 'INFO')`,
      [],
      client,
    );

    return { created: true, message: 'Sample demo data loaded successfully.' };
  });
}

export async function clearDemoData(): Promise<{ cleared: boolean }> {
  return runPgTransaction(async (client) => {
    await pgExecute(`DELETE FROM receipts WHERE payment_id IN (SELECT id FROM payments WHERE is_demo = TRUE)`, [], client);
    await pgExecute(`DELETE FROM payments WHERE is_demo = TRUE`, [], client);
    await pgExecute(`DELETE FROM payouts WHERE is_demo = TRUE`, [], client);
    await pgExecute(`DELETE FROM member_dues WHERE bid_group_id IN (SELECT id FROM bid_group WHERE is_demo = TRUE)`, [], client);
    await pgExecute(`DELETE FROM bid_month WHERE bid_group_id IN (SELECT id FROM bid_group WHERE is_demo = TRUE)`, [], client);
    await pgExecute(`DELETE FROM bid_members WHERE is_demo = TRUE`, [], client);
    await pgExecute(`DELETE FROM bid_group WHERE is_demo = TRUE`, [], client);
    await pgExecute(`DELETE FROM fixed_dues WHERE fixed_customer_id IN (SELECT id FROM fixed_customers WHERE is_demo = TRUE)`, [], client);
    await pgExecute(`DELETE FROM fixed_customers WHERE is_demo = TRUE`, [], client);
    await pgExecute(`DELETE FROM fixed_groups WHERE is_demo = TRUE`, [], client);
    await pgExecute(`DELETE FROM customers WHERE is_demo = TRUE`, [], client);
    return { cleared: true };
  });
}
