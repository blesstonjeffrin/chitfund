import { billingContact } from '../../shared/billing';
import { BID_1L_STANDARD_SCHEDULE, BID_SCHEMES_DATA } from '@shared/bidChitData';
import { FIXED_E_PLAN_LIST, FIXED_E_PLANS, FIXED_E_SERIES_META, FIXED_SCHEDULE_DATA, FIXED_SERIES_DATA } from '@shared/fixedChitData';
import { generateFixedRegistrationPreview } from '@shared/fixedChitEngine';
import { DEFAULT_KYC_CATEGORIES, evaluateCustomerKycStatus } from '@shared/kycEngine';

const SAMPLE_CUSTOMERS = [
  {
    id: 1,
    customer_code: 'CUS-0001',
    full_name: 'Raghavendra Kulkarni',
    mobile: '9845011201',
    email: 'raghav.k@example.com',
    address: '42 Jayanagar 4th Block, Bengaluru',
    date_of_birth: '1986-04-12',
    government_id_ref: 'XXXX-XXXX-1201',
    registration_date: '2026-06-01',
    status: 'ACTIVE',
    kyc_status: 'VERIFIED',
    kyc_identity_mode: 'AADHAAR_AND_PAN',
    kyc_consent_given: 1,
    notes: 'Development preview sample customer',
    is_demo: 1,
    active_memberships: 2,
    total_paid_paise: 3250000,
    outstanding_paise: 500000,
  },
  {
    id: 2,
    customer_code: 'CUS-0002',
    full_name: 'Meenakshi Sundaram',
    mobile: '9845011202',
    email: 'meenakshi.s@example.com',
    address: '18 Indiranagar 100ft Rd, Bengaluru',
    date_of_birth: '1990-08-24',
    government_id_ref: 'XXXX-XXXX-1202',
    registration_date: '2026-06-02',
    status: 'ACTIVE',
    kyc_status: 'PENDING_VERIFICATION',
    kyc_identity_mode: 'AADHAAR_AND_PAN',
    kyc_consent_given: 1,
    notes: 'Development preview sample customer',
    is_demo: 1,
    active_memberships: 1,
    total_paid_paise: 2400000,
    outstanding_paise: 0,
  },
  {
    id: 3,
    customer_code: 'CUS-0003',
    full_name: 'Arjun Deshmukh',
    mobile: '9845011203',
    email: 'arjun.d@example.com',
    address: '7 Malleswaram 8th Cross, Bengaluru',
    date_of_birth: '1988-01-19',
    government_id_ref: 'XXXX-XXXX-1203',
    registration_date: '2026-06-03',
    status: 'ACTIVE',
    kyc_status: 'UNDER_REVIEW',
    kyc_identity_mode: 'AADHAAR_AND_PAN',
    kyc_consent_given: 1,
    notes: 'Development preview sample customer',
    is_demo: 1,
    active_memberships: 2,
    total_paid_paise: 4100000,
    outstanding_paise: 1200000,
  },
  {
    id: 4,
    customer_code: 'CUS-0004',
    full_name: 'Priya Venkatesh',
    mobile: '9845011204',
    email: 'priya.v@example.com',
    address: '91 Koramangala 6th Block, Bengaluru',
    date_of_birth: '1992-11-05',
    government_id_ref: 'XXXX-XXXX-1204',
    registration_date: '2026-06-05',
    status: 'ACTIVE',
    kyc_status: 'VERIFIED',
    kyc_identity_mode: 'AADHAAR_AND_PAN',
    kyc_consent_given: 1,
    notes: 'Development preview sample customer',
    is_demo: 1,
    active_memberships: 1,
    total_paid_paise: 1950000,
    outstanding_paise: 0,
  },
];

const SAMPLE_FIXED_GROUPS = [
  {
    id: 1,
    group_code: 'FX-A-001',
    group_name: 'A1',
    series_code: 'A',
    series_name: 'Series A — ₹1 Lakh',
    chit_value_paise: 10000000,
    payout_paise: 9600000,
    start_date: '2026-07-01',
    enforce_unique_withdrawal_month: 1,
    status: 'ACTIVE',
    member_count: 2,
    active_members: 2,
    completed_members: 0,
    taken_months_csv: '2,7',
  },
  {
    id: 2,
    group_code: 'FX-B-002',
    group_name: 'B1',
    series_code: 'B',
    series_name: 'Series B — ₹2 Lakh',
    chit_value_paise: 20000000,
    payout_paise: 19200000,
    start_date: '2026-08-01',
    enforce_unique_withdrawal_month: 1,
    status: 'ACTIVE',
    member_count: 1,
    active_members: 1,
    completed_members: 0,
    taken_months_csv: '12',
  },
];

const SAMPLE_FIXED_MEMBERSHIPS = [
  {
    id: 1,
    membership_code: 'FXM-A-0001',
    customer_id: 1,
    customer_name: 'Raghavendra Kulkarni',
    customer_code: 'CUS-0001',
    customer_mobile: '9845011223',
    group_id: 1,
    group_code: 'FX-A-001',
    group_name: 'A1',
    series_code: 'A',
    chit_value_paise: 10000000,
    withdrawal_month: 7,
    payout_amount_paise: 9600000,
    total_payable_paise: 10300000,
    total_paid_paise: 2000000,
    remaining_paise: 8300000,
    payout_status: 'PENDING',
    membership_status: 'ACTIVE',
    registration_date: '2026-07-01',
    paid_installments: 5,
    pending_installments: 15,
    overdue_installments: 0,
    payment_status: 'PENDING',
  },
  {
    id: 2,
    membership_code: 'FXM-A-0002',
    customer_id: 2,
    customer_name: 'Meenakshi Sundaram',
    customer_code: 'CUS-0002',
    customer_mobile: '9840022334',
    group_id: 1,
    group_code: 'FX-A-001',
    group_name: 'A1',
    series_code: 'A',
    chit_value_paise: 10000000,
    withdrawal_month: 2,
    payout_amount_paise: 9600000,
    total_payable_paise: 11200000,
    total_paid_paise: 2400000,
    remaining_paise: 8800000,
    payout_status: 'PAID',
    membership_status: 'ACTIVE',
    registration_date: '2026-07-01',
    paid_installments: 5,
    pending_installments: 15,
    overdue_installments: 0,
    payment_status: 'PENDING',
  },
];

const SAMPLE_BID_GROUPS = [
  {
    id: 1,
    group_code: 'BD-3L-001',
    group_name: 'BID1',
    scheme_id: 2,
    scheme_code: 'BID_3L',
    scheme_name: '₹3 Lakh Live Auction Chit',
    chit_value_paise: 30000000,
    duration_months: 20,
    base_installment_paise: 1500000,
    bid_method: 'LIVE_AUCTION',
    member_count: 20,
    rounding_policy: 'FLOOR',
    winner_receives_dividend: 1,
    allow_duplicate_winners: 0,
    max_bid_bps: 4500,
    start_date: '2026-09-01',
    status: 'ACTIVE',
    enrolled_members: 4,
    active_members: 4,
    completed_members: 0,
    finalized_months: 2,
  },
];

const SAMPLE_PAYMENTS = [
  {
    id: 1,
    payment_code: 'PAY-00001',
    customer_id: 1,
    customer_name: 'Raghavendra Kulkarni',
    customer_code: 'CUS-0001',
    chit_category: 'FIXED',
    month_number: 5,
    amount_paise: 400000,
    payment_method: 'UPI',
    payment_status: 'COMPLETED',
    payment_date: '2026-11-05',
    transaction_ref: 'PREVIEW-UPI-001',
    group_name: 'A1',
    receipt_id: 1,
    receipt_number: 'RCP-2026-00001',
    recorded_by_name: 'Development Preview Admin',
    is_demo: 1,
  },
  {
    id: 2,
    payment_code: 'PAY-00002',
    customer_id: 4,
    customer_name: 'Priya Venkatesh',
    customer_code: 'CUS-0004',
    chit_category: 'BID',
    month_number: 1,
    amount_paise: 1295000,
    payment_method: 'BANK_TRANSFER',
    payment_status: 'COMPLETED',
    payment_date: '2026-11-10',
    transaction_ref: 'PREVIEW-NEFT-002',
    group_name: 'BID1',
    receipt_id: 2,
    receipt_number: 'RCP-2026-00002',
    recorded_by_name: 'Development Preview Admin',
    is_demo: 1,
  },
  {
    id: 3,
    payment_code: 'PAY-00003',
    customer_id: 3,
    customer_name: 'Arjun Deshmukh',
    customer_code: 'CUS-0003',
    chit_category: 'FIXED',
    month_number: 4,
    amount_paise: 800000,
    payment_method: 'CHEQUE',
    payment_status: 'PENDING_VERIFICATION',
    payment_date: '2026-12-02',
    transaction_ref: 'CHQ-771204',
    group_name: 'B1',
    receipt_id: null,
    receipt_number: null,
    recorded_by_name: 'Development Preview Admin',
    is_demo: 1,
  },
];

const SAMPLE_OPEN_DUES = [
  {
    chit_category: 'FIXED',
    due_id: 101,
    membership_id: 1,
    membership_code: 'FXM-A-0001',
    group_name: 'A1',
    series_code: 'A',
    month_number: 6,
    due_date: '2026-12-01',
    installment_paise: 400000,
    amount_paid_paise: 0,
    balance_paise: 400000,
    status: 'UNPAID',
    customer_id: 1,
    customer_name: 'Raghavendra Kulkarni',
    customer_code: 'CUS-0001',
    customer_mobile: '9845011201',
  },
  {
    chit_category: 'BID',
    due_id: 201,
    membership_id: 3,
    membership_code: 'BDM-0003',
    group_name: 'BID1',
    series_code: 'BID_3L',
    month_number: 1,
    due_date: '2026-09-01',
    installment_paise: 1295000,
    amount_paid_paise: 95000,
    balance_paise: 1200000,
    status: 'PARTIALLY_PAID',
    customer_id: 3,
    customer_name: 'Arjun Deshmukh',
    customer_code: 'CUS-0003',
    customer_mobile: '9845011203',
  },
];

const SAMPLE_RECEIPTS = [
  {
    id: 1,
    receipt_number: 'RCP-2026-00001',
    payment_id: 1,
    payment_code: 'PAY-00001',
    customer_name: 'Raghavendra Kulkarni',
    customer_code: 'CUS-0001',
    chit_category: 'FIXED',
    group_name: 'A1',
    month_number: 5,
    amount_paise: 400000,
    remaining_outstanding_paise: 8300000,
    payment_method: 'UPI',
    transaction_ref: 'PREVIEW-UPI-001',
    issued_date: '2026-11-05',
  },
  {
    id: 2,
    receipt_number: 'RCP-2026-00002',
    payment_id: 2,
    payment_code: 'PAY-00002',
    customer_name: 'Priya Venkatesh',
    customer_code: 'CUS-0004',
    chit_category: 'BID',
    group_name: 'BID1',
    month_number: 1,
    amount_paise: 1295000,
    remaining_outstanding_paise: 0,
    payment_method: 'BANK_TRANSFER',
    transaction_ref: 'PREVIEW-NEFT-002',
    issued_date: '2026-11-10',
  },
];

const SAMPLE_NOTIFICATIONS = [
  {
    id: 1,
    type: 'DUE_REMINDER',
    title: 'Unpaid Fixed Chit Due — Raghavendra Kulkarni',
    message: 'Month 6 installment (₹4,000) is awaiting payment in A1.',
    severity: 'WARNING',
    is_read: 0,
    created_at: '2026-12-11 09:30:00',
  },
  {
    id: 2,
    type: 'SYSTEM',
    title: 'Development Preview Fallback Active',
    message: 'Showing sample preview data because the local backend/database is unavailable.',
    severity: 'INFO',
    is_read: 0,
    created_at: '2026-12-11 09:00:00',
  },
];

const SAMPLE_COMPANY = {
  id: 1,
  company_name: billingContact.name,
  company_logo_url: null,
  address: billingContact.address,
  phone: billingContact.phone,
  email: 'accounts@chitflow.in',
  currency_code: 'INR',
  date_format: 'DD/MM/YYYY',
  receipt_prefix: 'RCP',
  receipt_footer_note: 'Development preview sample receipt footer.',
  default_member_count: 20,
  default_rounding_policy: 'FLOOR',
  default_commission_bps: 300,
  default_max_bid_bps: 4500,
  enforce_unique_fixed_withdrawal_month: 1,
  winner_receives_dividend: 1,
  allow_duplicate_bid_winners: 0,
  allow_withdrawal_month_changes: 0,
  gst_enabled: 0,
  gst_rate_bps: 0,
  late_fee_enabled: 0,
  late_fee_description: 'Awaiting client confirmation on late payment penalty structure.',
  kyc_require_before_chit_enrollment: 0,
  kyc_require_before_payout: 0,
  kyc_max_file_size_bytes: 5242880,
  client_confirmations_json: '{}',
};

const SAMPLE_KYC_QUEUE = [
  {
    customer_id: 2,
    customer_code: 'CUS-0002',
    customer_name: 'Meenakshi Sundaram',
    kyc_status: 'PENDING_VERIFICATION',
    submitted_date: '2026-12-08',
    document_count: 2,
    approved_count: 1,
    rejected_count: 0,
    document_types: 'AADHAAR_FRONT, PAN_CARD',
  },
  {
    customer_id: 3,
    customer_code: 'CUS-0003',
    customer_name: 'Arjun Deshmukh',
    kyc_status: 'UNDER_REVIEW',
    submitted_date: '2026-12-09',
    document_count: 3,
    approved_count: 1,
    rejected_count: 0,
    document_types: 'AADHAAR_FRONT, AADHAAR_BACK, PAN_CARD',
  },
];

export function getDevPreviewFallbackResponse<T>(path: string, method = 'GET'): T | null {
  if (method.toUpperCase() !== 'GET') return null;

  const cleanPath = path.split('?')[0];

  if (cleanPath === '/api/dashboard/summary') {
    return {
      metrics: {
        totalCustomers: SAMPLE_CUSTOMERS.length,
        activeChitGroups: SAMPLE_FIXED_GROUPS.length + SAMPLE_BID_GROUPS.length,
        activeFixedGroups: SAMPLE_FIXED_GROUPS.length,
        activeBidGroups: SAMPLE_BID_GROUPS.length,
        totalCollectionPaise: 11700000,
        totalOutstandingPaise: 1700000,
        totalPayoutsPaise: 33700000,
        pendingPaymentsCount: SAMPLE_OPEN_DUES.length,
      },
      charts: {
        monthlyCollection: [
          { month: '2026-07', fixed_paise: 1600000, bid_paise: 0, total_paise: 1600000 },
          { month: '2026-08', fixed_paise: 2400000, bid_paise: 0, total_paise: 2400000 },
          { month: '2026-09', fixed_paise: 1600000, bid_paise: 2590000, total_paise: 4190000 },
          { month: '2026-10', fixed_paise: 1200000, bid_paise: 1295000, total_paise: 2495000 },
          { month: '2026-11', fixed_paise: 1600000, bid_paise: 1295000, total_paise: 2895000 },
        ],
        monthlyPayouts: [
          { month: '2026-08', total_paise: 9600000 },
          { month: '2026-09', total_paise: 24100000 },
        ],
        paymentStatusDistribution: [
          { status: 'COMPLETED', count: 12, total_paise: 11700000 },
          { status: 'PENDING_VERIFICATION', count: 1, total_paise: 800000 },
        ],
        chitComparison: {
          fixed: { members: 3, collectedPaise: 6520000, groups: 2 },
          bid: { members: 4, collectedPaise: 5180000, groups: 1 },
        },
      },
      lists: {
        recentPayments: SAMPLE_PAYMENTS,
        upcomingPayouts: [
          {
            id: 1,
            membership_code: 'FXM-A-0001',
            series_code: 'A',
            withdrawal_month: 7,
            payout_amount_paise: 9600000,
            customer_name: 'Raghavendra Kulkarni',
            group_name: 'A1',
            expected_payout_date: '2027-01-01',
          },
        ],
        recentCustomers: SAMPLE_CUSTOMERS,
        pendingPaymentAlerts: SAMPLE_OPEN_DUES,
        recentActivities: [
          {
            id: 1,
            username: 'dev-preview',
            action: 'PREVIEW_MODE_ACTIVE',
            entity_type: 'system',
            created_at: '2026-12-11 09:00:00',
          },
        ],
      },
      kyc: {
        summary: {
          verifiedCount: 2,
          pendingVerificationCount: 2,
          rejectedDocumentsCount: 0,
          incompleteCount: 0,
        },
        queue: SAMPLE_KYC_QUEUE,
      },
      hasDemoData: false,
    } as T;
  }

  if (cleanPath === '/api/kyc/queue') {
    const queryStr = path.split('?')[1] || '';
    const statusParam = new URLSearchParams(queryStr).get('status') || 'ALL';
    const filtered =
      statusParam === 'ALL'
        ? SAMPLE_KYC_QUEUE
        : SAMPLE_KYC_QUEUE.filter((row) =>
            statusParam === 'PENDING'
              ? row.kyc_status === 'PENDING_VERIFICATION'
              : row.kyc_status === statusParam,
          );
    return { queue: filtered } as T;
  }

  const kycCustMatch = cleanPath.match(/^\/api\/kyc\/customers\/(\d+)$/);
  if (kycCustMatch) {
    const id = Number(kycCustMatch[1]);
    const cust = SAMPLE_CUSTOMERS.find((c) => c.id === id) || SAMPLE_CUSTOMERS[0];
    const docs = [
      {
        id: 1,
        customer_id: cust.id,
        document_type: 'AADHAAR_FRONT',
        file_name: 'aadhaar_front_sample.pdf',
        file_type: 'application/pdf',
        file_size: 245760,
        upload_status: 'SUBMITTED' as const,
        verification_status: cust.kyc_status === 'VERIFIED' ? ('APPROVED' as const) : ('PENDING' as const),
        rejection_reason: null,
        uploaded_at: '2026-12-08 10:15:00',
        verified_by_name: cust.kyc_status === 'VERIFIED' ? 'Development Preview Admin' : null,
        verified_at: cust.kyc_status === 'VERIFIED' ? '2026-12-08 14:00:00' : null,
        version_number: 1,
        masked_id_number: 'XXXX-XXXX-1201',
        consent_recorded: 1,
      },
      {
        id: 2,
        customer_id: cust.id,
        document_type: 'PAN_CARD',
        file_name: 'pan_card_sample.pdf',
        file_type: 'application/pdf',
        file_size: 184320,
        upload_status: 'SUBMITTED' as const,
        verification_status: cust.kyc_status === 'VERIFIED' ? ('APPROVED' as const) : ('UNDER_REVIEW' as const),
        rejection_reason: null,
        uploaded_at: '2026-12-08 10:18:00',
        verified_by_name: cust.kyc_status === 'VERIFIED' ? 'Development Preview Admin' : null,
        verified_at: cust.kyc_status === 'VERIFIED' ? '2026-12-08 14:05:00' : null,
        version_number: 1,
        masked_id_number: 'ABCDE****F',
        consent_recorded: 1,
      },
    ];
    const categories = DEFAULT_KYC_CATEGORIES.map((c, idx) => ({ id: idx + 1, ...c }));
    const evaluation = evaluateCustomerKycStatus({
      identityMode: 'AADHAAR_AND_PAN',
      categories,
      currentDocuments: docs.map((d) => ({
        documentType: d.document_type,
        uploadStatus: d.upload_status,
        verificationStatus: d.verification_status,
      })),
    });
    return {
      customer: {
        id: cust.id,
        customerCode: cust.customer_code,
        fullName: cust.full_name,
        kycStatus: cust.kyc_status,
        identityMode: 'AADHAAR_AND_PAN',
        alternativeIdType: null,
        consentGiven: true,
        consentAt: '2026-12-08 10:15:00',
      },
      aadhaar: {
        status: cust.kyc_status === 'VERIFIED' ? 'VERIFIED' : 'PENDING_VERIFICATION',
        maskedNumber: 'XXXX-XXXX-1201',
        rejectionReason: null,
        updatedAt: cust.kyc_status === 'VERIFIED' ? '2026-12-08 14:00:00' : '2026-12-08 10:15:00',
        verifiedByName: cust.kyc_status === 'VERIFIED' ? 'Development Preview Admin' : null,
        documentAvailable: true,
        document: docs[0],
      },
      pan: {
        status: cust.kyc_status === 'VERIFIED' ? 'VERIFIED' : 'PENDING_VERIFICATION',
        maskedNumber: 'ABXXX1234F',
        rejectionReason: null,
        updatedAt: cust.kyc_status === 'VERIFIED' ? '2026-12-08 14:05:00' : '2026-12-08 10:18:00',
        verifiedByName: cust.kyc_status === 'VERIFIED' ? 'Development Preview Admin' : null,
        documentAvailable: true,
        document: docs[1],
      },
      evaluation,
      categories,
      documents: docs,
      versionHistory: docs.map((d) => ({ ...d, is_current: 1 })),
      auditLogs: [
        {
          id: 1,
          customer_id: cust.id,
          document_id: 1,
          admin_username: 'dev-preview',
          admin_name: 'Development Preview Admin',
          action: 'KYC_PREVIEW_LOADED',
          description: 'Sample KYC record loaded for preview mode.',
          created_at: '2026-12-08 10:15:00',
        },
      ],
    } as T;
  }

  if (cleanPath === '/api/kyc/categories') {
    return {
      categories: DEFAULT_KYC_CATEGORIES.map((c, idx) => ({ id: idx + 1, ...c })),
      maxFileSizeBytes: 5242880,
    } as T;
  }

  if (cleanPath.startsWith('/api/customers/available-members/fixed/')) {
    return { customers: SAMPLE_CUSTOMERS.filter(c => c.status === 'ACTIVE') } as T;
  }

  if (cleanPath === '/api/customers/lookup') {
    const queryStr = path.split('?')[1] || '';
    const mobile = (new URLSearchParams(queryStr).get('mobile') || '').replace(/\D/g, '').slice(-10);
    const matches =
      mobile.length === 10
        ? SAMPLE_CUSTOMERS.filter((c) => c.mobile.replace(/\D/g, '').slice(-10) === mobile).map((c) => ({
            ...c,
            matchType: 'PRIMARY_MOBILE',
          }))
        : [];
    return { matches } as T;
  }

  if (cleanPath === '/api/customers') {
    const queryStr = path.split('?')[1] || '';
    const params = new URLSearchParams(queryStr);
    const search = (params.get('search') || '').trim().toLowerCase();
    const status = (params.get('status') || '').trim().toUpperCase();
    const kycStatus = (params.get('kycStatus') || '').trim().toUpperCase();
    const fixedChit = (params.get('fixedChit') || '').trim().toUpperCase();
    const bidChit = (params.get('bidChit') || '').trim().toUpperCase();
    const chitGroup = (params.get('chitGroup') || '').trim().toUpperCase();

    const withGroups = SAMPLE_CUSTOMERS.map((c) => {
      const fixedAssocs = SAMPLE_FIXED_MEMBERSHIPS.filter((m) => m.customer_id === c.id).map((m) => ({
        chitCategory: 'FIXED' as const,
        groupId: m.group_id,
        groupCode: m.group_id === 1 ? 'FX-A-001' : 'FX-B-002',
        groupName: m.group_name,
        membershipStatus: m.membership_status,
        groupStatus: 'ACTIVE',
      }));
      const bidAssocs =
        c.id === 4 || c.id === 3 || c.id === 1
          ? [
              {
                chitCategory: 'BID' as const,
                groupId: 1,
                groupCode: 'BD-3L-001',
                groupName: SAMPLE_BID_GROUPS[0].group_name,
                membershipStatus: 'ACTIVE',
                groupStatus: 'ACTIVE',
              },
            ]
          : [];
      return {
        ...c,
        aadhaar_kyc_status: c.kyc_status === 'VERIFIED' ? 'VERIFIED' : 'PENDING_VERIFICATION',
        pan_kyc_status: c.kyc_status === 'VERIFIED' ? 'VERIFIED' : 'PENDING_VERIFICATION',
        associated_groups: [...fixedAssocs, ...bidAssocs],
      };
    });

    const filtered = withGroups.filter((c) => {
      if (status && status !== 'ALL' && c.status !== status) return false;
      if (kycStatus && kycStatus !== 'ALL') {
        if (kycStatus === 'PENDING_VERIFICATION') {
          if (!['PENDING_VERIFICATION', 'UNDER_REVIEW', 'INCOMPLETE'].includes(c.kyc_status)) return false;
        } else if (c.kyc_status !== kycStatus) {
          return false;
        }
      }
      const hasFixed = c.associated_groups.some((g) => g.chitCategory === 'FIXED');
      const hasBid = c.associated_groups.some((g) => g.chitCategory === 'BID');
      if (fixedChit === 'YES' && !hasFixed) return false;
      if (fixedChit === 'NO' && hasFixed) return false;
      if (bidChit === 'YES' && !hasBid) return false;
      if (bidChit === 'NO' && hasBid) return false;
      if (chitGroup && chitGroup !== 'ALL') {
        const [cat, gidStr] = chitGroup.split(':');
        if (!c.associated_groups.some((g) => g.chitCategory === cat && g.groupId === Number(gidStr))) {
          return false;
        }
      }
      if (
        search &&
        !c.full_name.toLowerCase().includes(search) &&
        !c.customer_code.toLowerCase().includes(search) &&
        !c.mobile.includes(search)
      ) {
        return false;
      }
      return true;
    });
    return {
      customers: filtered,
      filterOptions: {
        fixedGroups: SAMPLE_FIXED_GROUPS.map((g) => ({
          id: g.id,
          group_code: g.group_code,
          group_name: g.group_name,
          series_code: g.series_code,
          status: g.status,
        })),
        bidGroups: SAMPLE_BID_GROUPS.map((g) => ({
          id: g.id,
          group_code: g.group_code,
          group_name: g.group_name,
          status: g.status,
        })),
      },
    } as T;
  }

  const customerExportMatch = cleanPath.match(/^\/api\/customers\/(\d+)\/export$/);
  const customerMatch = cleanPath.match(/^\/api\/customers\/(\d+)$/);
  if (customerMatch || customerExportMatch) {
    const id = Number((customerMatch || customerExportMatch)![1]);
    const customer = SAMPLE_CUSTOMERS.find((c) => c.id === id) || SAMPLE_CUSTOMERS[0];
    const fixedMemberships = SAMPLE_FIXED_MEMBERSHIPS.filter((m) => m.customer_id === customer.id).map((m) => ({
      ...m,
      group_code: 'FX-A-001',
      group_status: 'ACTIVE',
      duration_months: 20,
      joined_date: m.registration_date,
      min_installment_paise: 400000,
      max_installment_paise: 600000,
      outstanding_paise: m.remaining_paise,
      current_payment_status: m.remaining_paise > 0 ? 'PENDING' : 'PAID',
    }));
    const payments = SAMPLE_PAYMENTS.filter((p) => p.customer_id === customer.id).map((p) => ({
      ...p,
      amount_due_paise: p.amount_paise,
    }));
    const outstandingDues = SAMPLE_OPEN_DUES.filter((d) => d.customer_id === customer.id);
    const kycSummary = getDevPreviewFallbackResponse<Record<string, unknown>>(
      `/api/kyc/customers/${customer.id}`,
      'GET',
    );
    const financialSummary = {
      totalPaidPaise: payments.filter((p) => p.payment_status === 'COMPLETED').reduce((s, p) => s + p.amount_paise, 0),
      totalPendingPaise: outstandingDues.reduce((s, d) => s + d.balance_paise, 0),
      paidInstallmentsCount: payments.filter((p) => p.payment_status === 'COMPLETED').length,
      pendingInstallmentsCount: outstandingDues.length,
      overdueInstallmentsCount: outstandingDues.filter((d) => d.status === 'UNPAID').length,
    };

    if (customerExportMatch) {
      return {
        generatedAt: new Date().toISOString(),
        company: SAMPLE_COMPANY,
        customer,
        kyc: {
          overallStatus: customer.kyc_status,
          aadhaar: (kycSummary as { aadhaar?: unknown })?.aadhaar,
          pan: (kycSummary as { pan?: unknown })?.pan,
        },
        fixedMemberships,
        bidMemberships: [],
        payments,
        installmentSchedule: outstandingDues,
        financialSummary,
      } as T;
    }

    return {
      customer,
      fixedMemberships,
      bidMemberships: [],
      payments,
      outstandingDues,
      installmentSchedule: outstandingDues,
      receipts: SAMPLE_RECEIPTS.filter((r) => r.customer_code === customer.customer_code),
      payouts: [],
      activityLogs: [],
      kycSummary,
      financialSummary,
    } as T;
  }

  if (cleanPath === '/api/fixed-chit/series') {
    return {
      series: [
        ...FIXED_SERIES_DATA.map((s) => ({
          series_code: s.seriesCode,
          name: s.name,
          chit_value_paise: s.chitValuePaise,
          payout_paise: s.payoutPaise,
          company_cut_paise: s.companyCutPaise,
          duration_months: s.durationMonths,
          multiplier_from_a: s.multiplierFromA,
        })),
        {
          series_code: FIXED_E_SERIES_META.seriesCode,
          name: FIXED_E_SERIES_META.name,
          chit_value_paise: FIXED_E_SERIES_META.chitValuePaise,
          payout_paise: FIXED_E_SERIES_META.payoutPaise,
          company_cut_paise: FIXED_E_SERIES_META.companyCutPaise,
          duration_months: FIXED_E_SERIES_META.durationMonths,
          multiplier_from_a: FIXED_E_SERIES_META.multiplierFromA,
        },
      ],
      schedule: FIXED_SCHEDULE_DATA,
      consistency: { valid: true },
      eSeriesMeta: FIXED_E_SERIES_META,
      eSeriesPlans: FIXED_E_PLAN_LIST,
    } as T;
  }

  if (cleanPath === '/api/fixed-chit/groups') {
    return { groups: SAMPLE_FIXED_GROUPS } as T;
  }

  if (cleanPath === '/api/fixed-chit/memberships') {
    return { memberships: SAMPLE_FIXED_MEMBERSHIPS } as T;
  }

  const fixedMembershipMatch = cleanPath.match(/^\/api\/fixed-chit\/memberships\/(\d+)$/);
  if (fixedMembershipMatch) {
    const id = Number(fixedMembershipMatch[1]);
    const membership =
      SAMPLE_FIXED_MEMBERSHIPS.find((m) => m.id === id) || SAMPLE_FIXED_MEMBERSHIPS[0];
    const preview = generateFixedRegistrationPreview(
      membership.series_code as 'A' | 'B' | 'C' | 'D',
      membership.withdrawal_month,
      FIXED_SCHEDULE_DATA,
    );
    return {
      membership,
      dues: preview.schedule.map((row, idx) => ({
        id: idx + 1,
        month_number: row.monthNumber,
        due_date: `2026-${String(((6 + row.monthNumber - 1) % 12) + 1).padStart(2, '0')}-01`,
        installment_type: row.installmentType,
        installment_paise: row.installmentPaise,
        amount_paid_paise: row.monthNumber <= 5 ? row.installmentPaise : 0,
        balance_paise: row.monthNumber <= 5 ? 0 : row.installmentPaise,
        status: row.monthNumber <= 5 ? 'PAID' : 'PENDING',
        is_withdrawal_month: row.isWithdrawalMonth ? 1 : 0,
        latest_payment_id: row.monthNumber <= 5 ? idx + 1 : null,
        paid_date: row.monthNumber <= 5 ? `2026-${String(((6 + row.monthNumber - 1) % 12) + 1).padStart(2, '0')}-01` : null,
        payment_method: row.monthNumber <= 5 ? 'UPI' : null,
        receipt_id: row.monthNumber <= 5 ? idx + 1 : null,
        receipt_number: row.monthNumber <= 5 ? `RCP-2026-0000${idx + 1}` : null,
      })),
      payout:
        membership.payout_status === 'PAID'
          ? { payout_code: 'PAYOUT-FX-00001', payout_date: '2026-08-05', payment_method: 'BANK_TRANSFER' }
          : null,
    } as T;
  }

  if (cleanPath === '/api/fixed-chit/preview') {
    const queryStr = path.split('?')[1] || '';
    const params = new URLSearchParams(queryStr);
    const seriesCode = (params.get('seriesCode') || 'A') as 'A' | 'B' | 'C' | 'D' | 'E';
    const planCode = params.get('planCode') === 'E25' ? 'E25' : 'E20';
    const withdrawalMonth = Number(params.get('withdrawalMonth') || 7);
    const preview = generateFixedRegistrationPreview(
      seriesCode,
      withdrawalMonth,
      seriesCode === 'E'
        ? FIXED_E_PLANS[planCode].initialSchedule.map((r) => ({ ...r, seriesCode: 'E' as const }))
        : FIXED_SCHEDULE_DATA,
      seriesCode === 'E' ? { durationMonths: FIXED_E_PLANS[planCode].minDurationMonths, planCode } : undefined,
    );
    return { preview } as T;
  }

  if (cleanPath === '/api/bid-chit/schemes') {
    return {
      schemes: BID_SCHEMES_DATA.map((s, idx) => ({
        id: idx + 1,
        scheme_code: s.schemeCode,
        name: s.name,
        chit_value_paise: s.chitValuePaise,
        duration_months: s.durationMonths,
        base_installment_paise: s.baseInstallmentPaise,
        bid_method: s.bidMethod,
        commission_bps: s.commissionBps,
        reserved_months_json: JSON.stringify(s.reservedMonths),
      })),
      standardSchedule: BID_1L_STANDARD_SCHEDULE,
    } as T;
  }

  if (cleanPath === '/api/bid-chit/groups') {
    return { groups: SAMPLE_BID_GROUPS, nextGroupName: 'BID2' } as T;
  }

  const bidGroupMatch = cleanPath.match(/^\/api\/bid-chit\/groups\/(\d+)$/);
  if (bidGroupMatch) {
    return {
      group: SAMPLE_BID_GROUPS[0],
      members: SAMPLE_CUSTOMERS.map((c, idx) => ({
        id: idx + 1,
        membership_code: `BDM-${String(idx + 1).padStart(4, '0')}`,
        customer_id: c.id,
        customer_name: c.full_name,
        customer_code: c.customer_code,
        customer_mobile: c.mobile,
        slot_number: idx + 1,
        has_won: idx === 3 ? 1 : 0,
        won_month: idx === 3 ? 1 : null,
        total_paid_paise: 1500000,
        outstanding_paise: 1295000,
        paid_installments: 1,
        pending_installments: 1,
        overdue_installments: 0,
        payment_status: 'PENDING',
        status: 'ACTIVE',
      })),
      months: [
        {
          id: 1,
          month_number: 1,
          due_date: '2026-09-01',
          auction_date: '2026-09-05',
          is_reserved: 0,
          winner_member_id: 4,
          winner_customer_name: 'Priya Venkatesh',
          applied_bid_paise: 5000000,
          payout_paise: 24100000,
          commission_paise: 900000,
          dividend_pool_paise: 4100000,
          individual_dividend_paise: 205000,
          installment_paise: 1295000,
          status: 'FINALIZED',
          display_status: 'COMPLETED',
          paid_members_count: SAMPLE_CUSTOMERS.length,
          unpaid_members_count: 0,
          overdue_members_count: 0,
          collected_paise: 1295000 * SAMPLE_CUSTOMERS.length,
          remaining_paise: 0,
          payout_code: 'PAYOUT-BD-00001',
        },
        {
          id: 2,
          month_number: 2,
          due_date: '2026-10-01',
          auction_date: '2026-10-05',
          is_reserved: 1,
          winner_member_id: null,
          winner_customer_name: null,
          applied_bid_paise: 0,
          payout_paise: 0,
          commission_paise: 0,
          dividend_pool_paise: 0,
          individual_dividend_paise: 0,
          installment_paise: 1500000,
          status: 'FINALIZED',
          display_status: 'PAYMENT_PENDING',
          paid_members_count: 0,
          unpaid_members_count: SAMPLE_CUSTOMERS.length,
          overdue_members_count: 0,
          collected_paise: 0,
          remaining_paise: 1500000 * SAMPLE_CUSTOMERS.length,
          payout_code: null,
        },
      ],
      monthDues: SAMPLE_CUSTOMERS.map((c, idx) => ({
        due_id: idx + 100,
        bid_month_id: 2,
        bid_member_id: idx + 1,
        customer_id: c.id,
        month_number: 2,
        due_date: '2026-10-01',
        installment_paise: 1500000,
        amount_paid_paise: 0,
        balance_paise: 1500000,
        raw_status: 'PENDING',
        membership_code: `BDM-${String(idx + 1).padStart(4, '0')}`,
        slot_number: idx + 1,
        customer_name: c.full_name,
        customer_code: c.customer_code,
        customer_mobile: c.mobile,
      })),
    } as T;
  }

  const bidMemberMatch = cleanPath.match(/^\/api\/bid-chit\/members\/(\d+)$/);
  if (bidMemberMatch) {
    const memberId = Number(bidMemberMatch[1]);
    const cust = SAMPLE_CUSTOMERS[(memberId - 1) % SAMPLE_CUSTOMERS.length] || SAMPLE_CUSTOMERS[0];
    const g = SAMPLE_BID_GROUPS[0];
    return {
      member: {
        id: memberId,
        membership_code: `BDM-${String(memberId).padStart(4, '0')}`,
        customer_id: cust.id,
        customer_name: cust.full_name,
        customer_code: cust.customer_code,
        customer_mobile: cust.mobile,
        group_name: g.group_name,
        group_code: g.group_code,
        chit_value_paise: g.chit_value_paise,
        joined_date: g.start_date,
        slot_number: memberId,
        has_won: memberId === 4 ? 1 : 0,
        won_month: memberId === 4 ? 1 : null,
        total_due_paise: 2795000,
        total_paid_paise: 1500000,
        remaining_paise: 1295000,
        status: 'ACTIVE',
      },
      dues: [
        {
          id: 101,
          month_number: 1,
          due_date: '2026-09-01',
          auction_date: '2026-09-05',
          applied_bid_paise: 5000000,
          individual_dividend_paise: 205000,
          is_reserved: 0,
          installment_paise: 1500000,
          amount_paid_paise: 1500000,
          balance_paise: 0,
          status: 'PAID',
          latest_payment_id: 2,
          paid_date: '2026-09-02',
          payment_method: 'UPI',
          receipt_id: 2,
          receipt_number: 'RCP-2026-00002',
        },
        {
          id: 102,
          month_number: 2,
          due_date: '2026-10-01',
          auction_date: '2026-10-05',
          applied_bid_paise: 0,
          individual_dividend_paise: 0,
          is_reserved: 1,
          installment_paise: 1295000,
          amount_paid_paise: 0,
          balance_paise: 1295000,
          status: 'PENDING',
        },
      ],
      upcomingMonths: [],
    } as T;
  }

  if (cleanPath === '/api/payments/dues/open') {
    return { dues: SAMPLE_OPEN_DUES } as T;
  }

  if (cleanPath === '/api/payments') {
    return { payments: SAMPLE_PAYMENTS } as T;
  }

  if (cleanPath === '/api/payments/receipts') {
    return { receipts: SAMPLE_RECEIPTS } as T;
  }

  const receiptDetailMatch = cleanPath.match(/^\/api\/payments\/receipts\/(\d+)$/);
  if (receiptDetailMatch) {
    const receipt =
      SAMPLE_RECEIPTS.find((r) => r.id === Number(receiptDetailMatch[1])) || SAMPLE_RECEIPTS[0];
    return {
      receipt: {
        ...receipt,
        membership_code: 'FXM-A-0001',
        issued_by_name: 'Development Preview Admin',
      },
      company: SAMPLE_COMPANY,
    } as T;
  }

  if (cleanPath === '/api/reports') {
    return {
      reportType: 'DAILY_COLLECTION',
      company: SAMPLE_COMPANY,
      rows: SAMPLE_PAYMENTS.map((p) => ({
        payment_code: p.payment_code,
        payment_date: p.payment_date,
        customer_name: p.customer_name,
        chit_category: p.chit_category,
        group_name: p.group_name,
        month_number: p.month_number,
        amount_paise: p.amount_paise,
        payment_method: p.payment_method,
        payment_status: p.payment_status,
        receipt_number: p.receipt_number || 'Pending',
      })),
      summary: {
        recordCount: SAMPLE_PAYMENTS.length,
        completedTotalPaise: 1695000,
      },
    } as T;
  }

  if (cleanPath === '/api/admin/notifications') {
    return { notifications: SAMPLE_NOTIFICATIONS, unreadCount: 2 } as T;
  }

  if (cleanPath === '/api/admin/users') {
    return {
      users: [
        {
          id: 1,
          username: 'dev-preview',
          full_name: 'Development Preview Admin',
          email: 'preview@localhost.local',
          role_id: 1,
          role_name: 'SUPER_ADMIN',
          role_display_name: 'Super Admin',
          is_active: 1,
          last_login_at: null,
        },
      ],
      roles: [
        {
          id: 1,
          name: 'SUPER_ADMIN',
          display_name: 'Super Admin',
          description: 'Full platform access (Preview Fallback).',
          permissions: ['customers.view', 'customers.manage', 'reports.view', 'settings.manage'],
        },
      ],
    } as T;
  }

  if (cleanPath === '/api/admin/settings') {
    return { settings: SAMPLE_COMPANY } as T;
  }

  if (cleanPath === '/api/admin/audit-logs') {
    return {
      logs: [
        {
          id: 1,
          username: 'dev-preview',
          action: 'DEVELOPMENT_PREVIEW_OPENED',
          entity_type: 'system',
          entity_id: null,
          details_json: '{}',
          ip_address: '127.0.0.1',
          created_at: '2026-12-11 09:00:00',
        },
      ],
    } as T;
  }

  if (cleanPath === '/api/search') {
    return {
      customers: SAMPLE_CUSTOMERS.slice(0, 3),
      groups: [
        { id: 1, group_code: 'FX-A-001', group_name: 'A1', category: 'FIXED' },
      ],
      receipts: SAMPLE_RECEIPTS,
    } as T;
  }

  return null;
}
