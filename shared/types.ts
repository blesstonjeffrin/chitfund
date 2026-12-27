import type { RoundingPolicy } from './money';

export type FixedSeriesCode = 'A' | 'B' | 'C' | 'D' | 'E';

export type FixedPlanCode = 'STANDARD_20' | 'E20' | 'E25';

export type UserRoleName = 'SUPER_ADMIN' | 'ADMIN' | 'developer_admin' | 'client_admin';

export type PermissionKey =
  | 'customers.view'
  | 'customers.manage'
  | 'kyc.view'
  | 'kyc.verify'
  | 'fixed_chit.view'
  | 'fixed_chit.manage'
  | 'bid_chit.view'
  | 'bid_chit.manage'
  | 'bid_chit.auction'
  | 'payments.view'
  | 'payments.record'
  | 'payments.verify'
  | 'payments.reverse'
  | 'payouts.manage'
  | 'receipts.view'
  | 'reports.view'
  | 'reports.export'
  | 'notifications.view'
  | 'notifications.manage'
  | 'users.manage'
  | 'audit.view'
  | 'settings.manage'
  | 'demo.reset';

export type CustomerStatus = 'ACTIVE' | 'INACTIVE' | 'CLOSED' | 'BLACKLISTED';
export type PaymentMethod = 'CASH' | 'UPI' | 'BANK_TRANSFER' | 'CHEQUE' | 'OTHER';
export type PaymentStatus = 'COMPLETED' | 'PENDING_VERIFICATION' | 'FAILED' | 'REVERSED';
export type DueStatus =
  | 'PAID'
  | 'PENDING'
  | 'PARTIALLY_PAID'
  | 'OVERDUE'
  | 'COMPANY_RESERVED'
  | 'PAYOUT_COMPLETED';

export type ChitCategory = 'FIXED' | 'BID';

export interface UserRole {
  id: number;
  name: UserRoleName;
  displayName: string;
  description: string;
  permissions: PermissionKey[];
}

export interface AuthUser {
  id: number;
  username: string;
  fullName: string;
  email: string;
  roleId: number;
  roleName: UserRoleName;
  roleDisplayName: string;
  permissions: PermissionKey[];
  isActive: boolean;
  mustChangePassword?: boolean;
  lastLoginAt: string | null;
  createdAt: string;
}

export type KycVerificationStatus = 'PENDING' | 'UNDER_REVIEW' | 'APPROVED' | 'REJECTED';

export type CustomerKycStatus =
  | 'NOT_SUBMITTED'
  | 'INCOMPLETE'
  | 'PENDING_VERIFICATION'
  | 'UNDER_REVIEW'
  | 'VERIFIED'
  | 'REJECTED';

export type KycIdentityMode = 'AADHAAR_AND_PAN' | 'ALTERNATIVE_ID_AND_PAN';

export interface KycDocumentCategory {
  id: number;
  code: string;
  label: string;
  description: string;
  isMandatoryByDefault: boolean;
  isAlternativeId: boolean;
  isActive: boolean;
  sortOrder: number;
}

export interface CustomerDocumentRecord {
  id: number;
  customerId: number;
  documentType: string;
  documentLabel?: string;
  fileName: string;
  fileType: string;
  fileSize: number;
  uploadStatus: 'UPLOADED' | 'SUBMITTED' | 'REPLACED' | 'REMOVED';
  verificationStatus: KycVerificationStatus;
  rejectionReason: string | null;
  uploadedAt: string;
  uploadedBy: number | null;
  verifiedBy: number | null;
  verifiedByName?: string | null;
  verifiedAt: string | null;
  versionNumber: number;
  isCurrent: boolean;
  maskedIdNumber?: string | null;
  consentRecorded: boolean;
}

export interface KycAuditLogRecord {
  id: number;
  customerId: number;
  documentId: number | null;
  adminId: number | null;
  adminUsername?: string | null;
  action: string;
  description: string;
  createdAt: string;
}

export type SimpleKycStatus = 'NOT_SUBMITTED' | 'PENDING_VERIFICATION' | 'VERIFIED' | 'REJECTED';

export type CustomerGender = 'MALE' | 'FEMALE' | 'OTHER';

export interface Customer {
  id: number;
  customerCode: string;
  fullName: string;
  fatherHusbandName?: string | null;
  gender?: string | null;
  mobile: string;
  alternateMobile?: string | null;
  email: string | null;
  address: string;
  city?: string | null;
  district?: string | null;
  state?: string | null;
  pinCode?: string | null;
  dateOfBirth: string | null;
  governmentIdRef: string | null;
  registrationDate: string;
  status: CustomerStatus;
  kycStatus?: CustomerKycStatus;
  kycIdentityMode?: KycIdentityMode;
  kycAlternativeIdType?: string | null;
  kycConsentGiven?: boolean;
  kycConsentAt?: string | null;
  aadhaarKycStatus?: SimpleKycStatus;
  aadhaarMaskedNumber?: string | null;
  aadhaarRejectionReason?: string | null;
  aadhaarUpdatedAt?: string | null;
  panKycStatus?: SimpleKycStatus;
  panMaskedNumber?: string | null;
  panRejectionReason?: string | null;
  panUpdatedAt?: string | null;
  notes: string | null;
  isDemo: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface FixedSeries {
  id: number;
  seriesCode: FixedSeriesCode;
  name: string;
  chitValuePaise: number;
  payoutPaise: number;
  companyCutPaise: number;
  durationMonths: number;
  multiplierFromA: number;
}

export interface FixedScheduleRow {
  id?: number;
  seriesCode: FixedSeriesCode;
  monthNumber: number;
  beforeAmountPaise: number;
  afterAmountPaise: number;
  payoutAmountPaise?: number;
  isExtension?: boolean;
}

export interface FixedGroup {
  id: number;
  groupCode: string;
  groupName: string;
  seriesCode: FixedSeriesCode;
  planCode?: FixedPlanCode;
  durationMonths?: number;
  memberCapacity?: number;
  startDate: string;
  enforceUniqueWithdrawalMonth: boolean;
  status: 'ACTIVE' | 'COMPLETED' | 'ARCHIVED';
  isDemo: boolean;
  createdAt: string;
}

export interface FixedCustomerMembership {
  id: number;
  membershipCode: string;
  customerId: number;
  customerName?: string;
  customerCode?: string;
  groupId: number;
  groupName?: string;
  groupCode?: string;
  seriesCode: FixedSeriesCode;
  chitValuePaise: number;
  payoutAmountPaise: number;
  withdrawalMonth: number;
  registrationDate: string;
  totalPayablePaise: number;
  totalPaidPaise: number;
  remainingPaise: number;
  payoutStatus: 'PENDING' | 'PAID';
  payoutPaidDate: string | null;
  membershipStatus: 'ACTIVE' | 'COMPLETED' | 'CANCELLED';
  isDemo: boolean;
  createdAt: string;
}

export interface FixedDue {
  id: number;
  fixedCustomerId: number;
  customerId: number;
  seriesCode: FixedSeriesCode;
  monthNumber: number;
  dueDate: string;
  installmentType: 'BEFORE' | 'AFTER';
  installmentPaise: number;
  amountPaidPaise: number;
  balancePaise: number;
  status: DueStatus;
  isWithdrawalMonth: boolean;
  payoutCompleted: boolean;
}

export type BidMethod = 'STANDARDIZED' | 'LIVE_AUCTION';

export interface BidScheme {
  id: number;
  schemeCode: string;
  name: string;
  chitValuePaise: number;
  durationMonths: number;
  baseInstallmentPaise: number;
  bidMethod: BidMethod;
  commissionBps: number;
  reservedMonths: number[];
}

export interface BidStandardScheduleRow {
  monthNumber: number;
  standardBidPaise: number | null;
  isReserved: boolean;
  notes: string | null;
}

export interface BidGroup {
  id: number;
  groupCode: string;
  groupName: string;
  schemeId: number;
  schemeCode?: string;
  chitValuePaise?: number;
  durationMonths?: number;
  baseInstallmentPaise?: number;
  bidMethod?: BidMethod;
  memberCount: number;
  roundingPolicy: RoundingPolicy;
  winnerReceivesDividend: boolean;
  allowDuplicateWinners: boolean;
  maxBidBps: number;
  startDate: string;
  status: 'ACTIVE' | 'COMPLETED' | 'ARCHIVED';
  isDemo: boolean;
  createdAt: string;
}

export interface BidMonthRecord {
  id: number;
  bidGroupId: number;
  monthNumber: number;
  dueDate: string;
  auctionDate: string | null;
  isReserved: boolean;
  winnerMemberId: number | null;
  winnerCustomerId: number | null;
  winnerCustomerName?: string | null;
  appliedBidPaise: number;
  payoutPaise: number;
  commissionPaise: number;
  dividendPoolPaise: number;
  individualDividendPaise: number;
  installmentPaise: number;
  status: 'PENDING' | 'FINALIZED' | 'REVERSED';
  snapshotJson: string;
  finalizedBy: number | null;
  finalizedAt: string | null;
}

export interface CompanySettings {
  id: number;
  companyName: string;
  companyLogoUrl: string | null;
  address: string;
  phone: string;
  email: string;
  currencyCode: string;
  dateFormat: 'DD/MM/YYYY' | 'YYYY-MM-DD' | 'DD-MMM-YYYY';
  receiptPrefix: string;
  receiptFooterNote: string;
  defaultMemberCount: number;
  defaultRoundingPolicy: RoundingPolicy;
  defaultCommissionBps: number;
  defaultMaxBidBps: number;
  enforceUniqueFixedWithdrawalMonth: boolean;
  winnerReceivesDividend: boolean;
  allowDuplicateBidWinners: boolean;
  allowWithdrawalMonthChanges: boolean;
  gstEnabled: boolean;
  gstRateBps: number;
  lateFeeEnabled: boolean;
  lateFeeDescription: string;
  clientConfirmationsJson: string;
  updatedAt: string;
}
