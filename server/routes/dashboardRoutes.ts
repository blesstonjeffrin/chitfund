import { Router } from 'express';
import { pgQuery, pgQueryOne } from '../db/postgres';
import { requireAuth, type AuthenticatedRequest } from '../security/auth';

export const dashboardRouter = Router();

dashboardRouter.get('/summary', requireAuth, async (_req: AuthenticatedRequest, res) => {
  const counts = await pgQueryOne<{
    total_customers: number;
    active_fixed_groups: number;
    active_bid_groups: number;
    total_collection: number;
    fixed_outstanding: number;
    bid_outstanding: number;
    total_payouts: number;
    fixed_pending_count: number;
    bid_pending_count: number;
    fixed_members_count: number;
    fixed_total_members_count: number;
    bid_members_count: number;
    bid_total_members_count: number;
    fixed_collected: number;
    bid_collected: number;
    demo_count: number;
    kyc_verified_count: number;
    kyc_pending_count: number;
    kyc_rejected_docs_count: number;
    kyc_incomplete_count: number;
  }>(`
    SELECT
      (SELECT COUNT(*) FROM customers WHERE status != 'CLOSED') AS total_customers,
      (SELECT COUNT(*) FROM fixed_groups WHERE status = 'ACTIVE') AS active_fixed_groups,
      (SELECT COUNT(*) FROM bid_group WHERE status = 'ACTIVE') AS active_bid_groups,
      (SELECT COALESCE(SUM(amount_paise), 0) FROM payments WHERE payment_status = 'COMPLETED') AS total_collection,
      (SELECT COALESCE(SUM(CASE WHEN installment_paise > amount_paid_paise THEN installment_paise - amount_paid_paise ELSE 0 END), 0)
       FROM fixed_dues WHERE status IN ('PENDING', 'PARTIALLY_PAID', 'OVERDUE')) AS fixed_outstanding,
      (SELECT COALESCE(SUM(CASE WHEN installment_paise > amount_paid_paise THEN installment_paise - amount_paid_paise ELSE 0 END), 0)
       FROM member_dues WHERE status != 'PAID' AND installment_paise > amount_paid_paise) AS bid_outstanding,
      (SELECT COALESCE(SUM(payout_amount_paise), 0) FROM payouts WHERE status = 'PAID') AS total_payouts,
      (SELECT COUNT(*) FROM fixed_dues WHERE status IN ('PENDING', 'PARTIALLY_PAID', 'OVERDUE')) AS fixed_pending_count,
      (SELECT COUNT(*) FROM member_dues WHERE status != 'PAID' AND installment_paise > amount_paid_paise) AS bid_pending_count,
      (SELECT COUNT(*) FROM fixed_customers WHERE membership_status = 'ACTIVE') AS fixed_members_count,
      (SELECT COUNT(*) FROM fixed_customers WHERE membership_status != 'CANCELLED') AS fixed_total_members_count,
      (SELECT COUNT(*) FROM bid_members WHERE status = 'ACTIVE') AS bid_members_count,
      (SELECT COUNT(*) FROM bid_members WHERE status != 'REMOVED') AS bid_total_members_count,
      (SELECT COALESCE(SUM(amount_paise), 0) FROM payments WHERE payment_status = 'COMPLETED' AND chit_category = 'FIXED') AS fixed_collected,
      (SELECT COALESCE(SUM(amount_paise), 0) FROM payments WHERE payment_status = 'COMPLETED' AND chit_category = 'BID') AS bid_collected,
      ((SELECT COUNT(*) FROM customers WHERE is_demo = TRUE) +
       (SELECT COUNT(*) FROM fixed_groups WHERE is_demo = TRUE) +
       (SELECT COUNT(*) FROM bid_group WHERE is_demo = TRUE)) AS demo_count,
      (SELECT COUNT(*) FROM customers WHERE kyc_status = 'VERIFIED') AS kyc_verified_count,
      (SELECT COUNT(*) FROM customers WHERE kyc_status IN ('PENDING_VERIFICATION', 'UNDER_REVIEW')) AS kyc_pending_count,
      (SELECT COUNT(*) FROM customer_documents WHERE is_current = TRUE AND upload_status != 'REMOVED' AND verification_status = 'REJECTED') AS kyc_rejected_docs_count,
      (SELECT COUNT(*) FROM customers WHERE kyc_status IN ('NOT_SUBMITTED', 'INCOMPLETE')) AS kyc_incomplete_count
  `);

  const monthlyCollection = await pgQuery(
    `SELECT TO_CHAR(payment_date, 'YYYY-MM') as month,
            COALESCE(SUM(CASE WHEN chit_category = 'FIXED' THEN amount_paise ELSE 0 END), 0) as fixed_paise,
            COALESCE(SUM(CASE WHEN chit_category = 'BID' THEN amount_paise ELSE 0 END), 0) as bid_paise,
            COALESCE(SUM(amount_paise), 0) as total_paise
     FROM payments
     WHERE payment_status = 'COMPLETED'
     GROUP BY TO_CHAR(payment_date, 'YYYY-MM')
     ORDER BY month ASC
     LIMIT 12`,
  );

  const monthlyPayouts = await pgQuery(
    `SELECT TO_CHAR(payout_date, 'YYYY-MM') as month,
            COALESCE(SUM(payout_amount_paise), 0) as total_paise
     FROM payouts
     WHERE status = 'PAID'
     GROUP BY TO_CHAR(payout_date, 'YYYY-MM')
     ORDER BY month ASC
     LIMIT 12`,
  );

  const paymentStatusDistribution = await pgQuery(
    `SELECT payment_status as status, COUNT(*) as count, COALESCE(SUM(amount_paise), 0) as total_paise
     FROM payments
     GROUP BY payment_status`,
  );

  const recentPayments = await pgQuery(
    `SELECT p.id, p.payment_code, p.chit_category, p.month_number, p.amount_paise,
            p.payment_method, p.payment_status, p.payment_date, p.transaction_ref, p.is_demo,
            COALESCE(sda.slot_holder_name, CASE WHEN p.shared_due_allocation_id IS NULL THEN COALESCE(fc.slot_holder_name, bm.slot_holder_name) END, c.full_name) as customer_name,
            c.customer_code, c.mobile as customer_mobile,
            COALESCE(fc.is_shared, bm.is_shared, FALSE) as is_shared,
            sda.share_pct,
            COALESCE(fg.group_name, bg.group_name) as group_name,
            r.id as receipt_id, r.receipt_number
     FROM payments p
     JOIN customers c ON c.id = p.customer_id
     LEFT JOIN receipts r ON r.payment_id = p.id
     LEFT JOIN shared_due_allocations sda ON sda.id = p.shared_due_allocation_id
     LEFT JOIN fixed_customers fc ON fc.id = p.fixed_customer_id
     LEFT JOIN fixed_groups fg ON fg.id = fc.group_id
     LEFT JOIN bid_members bm ON bm.id = p.bid_member_id
     LEFT JOIN bid_group bg ON bg.id = bm.bid_group_id
     ORDER BY p.payment_date DESC, p.id DESC
     LIMIT 6`,
  );

  const upcomingPayouts = await pgQuery(
    `SELECT fc.id, fc.membership_code, fc.series_code, fc.withdrawal_month, fc.payout_amount_paise,
            fc.payout_status, c.full_name as customer_name, c.customer_code, fg.group_name,
            fd.due_date as expected_payout_date
     FROM fixed_customers fc
     JOIN customers c ON c.id = fc.customer_id
     JOIN fixed_groups fg ON fg.id = fc.group_id
     LEFT JOIN fixed_dues fd ON fd.fixed_customer_id = fc.id AND fd.month_number = fc.withdrawal_month
     WHERE fc.payout_status = 'PENDING' AND fc.membership_status = 'ACTIVE' AND fc.withdrawal_month IS NOT NULL
     ORDER BY fd.due_date ASC
     LIMIT 6`,
  );

  const recentCustomers = await pgQuery(
    `SELECT id, customer_code, full_name, mobile, registration_date, status, is_demo
     FROM customers
     ORDER BY id DESC
     LIMIT 5`,
  );

  const pendingPaymentAlerts = await pgQuery(
    `SELECT 'FIXED' as chit_category, fd.id as due_id, fd.month_number, fd.due_date,
            (fd.installment_paise - fd.amount_paid_paise) as balance_paise, fd.status,
            c.id as customer_id, c.full_name as customer_name, c.customer_code, fg.group_name
     FROM fixed_dues fd
     JOIN fixed_customers fc ON fc.id = fd.fixed_customer_id
     JOIN fixed_groups fg ON fg.id = fc.group_id
     JOIN customers c ON c.id = fd.customer_id
     WHERE fd.status IN ('OVERDUE', 'PARTIALLY_PAID', 'PENDING')
     UNION ALL
     SELECT 'BID' as chit_category, md.id as due_id, md.month_number, md.due_date,
            (md.installment_paise - md.amount_paid_paise) as balance_paise, md.status,
            c.id as customer_id, c.full_name as customer_name, c.customer_code, bg.group_name
     FROM member_dues md
     JOIN bid_group bg ON bg.id = md.bid_group_id
     JOIN customers c ON c.id = md.customer_id
     WHERE md.status != 'PAID' AND md.installment_paise > md.amount_paid_paise
     ORDER BY due_date ASC
     LIMIT 6`,
  );

  const recentActivities = await pgQuery(
    `SELECT id, username, action, entity_type, entity_id, created_at
     FROM audit_logs
     ORDER BY id DESC
     LIMIT 8`,
  );

  const kycPendingQueue = await pgQuery(
    `SELECT c.id as customer_id, c.customer_code, c.full_name as customer_name, c.kyc_status,
            MAX(cd.uploaded_at) as submitted_date,
            COUNT(cd.id) as document_count,
            SUM(CASE WHEN cd.verification_status = 'APPROVED' THEN 1 ELSE 0 END) as approved_count,
            SUM(CASE WHEN cd.verification_status = 'REJECTED' THEN 1 ELSE 0 END) as rejected_count,
            STRING_AGG(cd.document_type, ', ') as document_types
     FROM customers c
     JOIN customer_documents cd ON cd.customer_id = c.id AND cd.is_current = TRUE AND cd.upload_status != 'REMOVED'
     GROUP BY c.id, c.customer_code, c.full_name, c.kyc_status
     ORDER BY MAX(cd.uploaded_at) DESC
     LIMIT 20`,
  );

  const activeFixedGroups = counts?.active_fixed_groups ?? 0;
  const activeBidGroups = counts?.active_bid_groups ?? 0;

  res.json({
    metrics: {
      totalCustomers: counts?.total_customers ?? 0,
      activeMembersCount: (counts?.fixed_members_count ?? 0) + (counts?.bid_members_count ?? 0),
      totalMembersCount: (counts?.fixed_total_members_count ?? 0) + (counts?.bid_total_members_count ?? 0),
      activeChitGroups: activeFixedGroups + activeBidGroups,
      activeFixedGroups,
      activeBidGroups,
      totalCollectionPaise: counts?.total_collection ?? 0,
      totalOutstandingPaise: (counts?.fixed_outstanding ?? 0) + (counts?.bid_outstanding ?? 0),
      totalPayoutsPaise: counts?.total_payouts ?? 0,
      pendingPaymentsCount: (counts?.fixed_pending_count ?? 0) + (counts?.bid_pending_count ?? 0),
    },
    charts: {
      monthlyCollection,
      monthlyPayouts,
      paymentStatusDistribution,
      chitComparison: {
        fixed: {
          members: counts?.fixed_members_count ?? 0,
          totalMembers: counts?.fixed_total_members_count ?? 0,
          collectedPaise: counts?.fixed_collected ?? 0,
          groups: activeFixedGroups,
        },
        bid: {
          members: counts?.bid_members_count ?? 0,
          totalMembers: counts?.bid_total_members_count ?? 0,
          collectedPaise: counts?.bid_collected ?? 0,
          groups: activeBidGroups,
        },
      },
    },
    lists: {
      recentPayments,
      upcomingPayouts,
      recentCustomers,
      pendingPaymentAlerts,
      recentActivities,
    },
    kyc: {
      summary: {
        verifiedCount: counts?.kyc_verified_count ?? 0,
        pendingVerificationCount: counts?.kyc_pending_count ?? 0,
        rejectedDocumentsCount: counts?.kyc_rejected_docs_count ?? 0,
        incompleteCount: counts?.kyc_incomplete_count ?? 0,
      },
      queue: kycPendingQueue,
    },
    hasDemoData: (counts?.demo_count ?? 0) > 0,
  });
});
