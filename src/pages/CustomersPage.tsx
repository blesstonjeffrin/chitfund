import { CustomerMonthlyPayments, type ScheduledDue } from '@/components/CustomerMonthlyPayments';
import { PaymentLabel, installmentStatus } from '@/components/PaymentStatusFilter';
import { WhatsAppShareButton } from '@/components/ReceiptWhatsAppActions';
import { businessNow, formatDateDDMMYYYY } from '@shared/businessDate';
import { formatDirectIndirectName, type IndirectCustomerEntry } from '@shared/indirectCustomers';
import { formatSharedGroupName } from '@shared/sharedMembership';
import {
  normalizeOptionalUppercaseText,
  normalizeUppercaseText,
  toUppercaseInput,
} from '@shared/textNormalization';
import { extractAddressFromGasBillFile, extractIdNumberFromKycFile } from '@/lib/gasBillExtractor';
import { compressDocumentToMaxBytes } from '@/lib/documentCompressor';
import { KYC_MAX_FILE_SIZE_BYTES } from '@shared/kycEngine';
import { t as tr } from '@/lib/language';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  CalendarDays,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  Download,
  Edit2,
  ExternalLink,
  Eye,
  FileSpreadsheet,
  Fingerprint,
  Gavel,
  LayoutDashboard,
  Mail,
  MapPin,
  Pencil,
  Phone,
  Plus,
  ReceiptText,
  RotateCcw,
  Search,
  ShieldCheck,
  Trash2,
  UserCheck,
  UserRound,
  Users,
  UsersRound,
  Wallet,
} from 'lucide-react';
import { api } from '@/lib/api';
import {
  Badge,
  Button,
  Card,
  CurrencyText,
  DataTable,
  ErrorBanner,
  InputField,
  LoadingState,
  Modal,
  SelectField,
  statusBadge,
  type ColumnDef,
} from '@/components/ui/Primitives';
import { useAuth } from '@/context/AuthContext';
import type { CustomerKycStatus, CustomerStatus, SimpleKycStatus } from '@shared/types';
import {
  CustomerKycSection,
  kycStatusBadge,
  type CustomerKycSummaryResponse,
} from '@/components/kyc/CustomerKycSection';
import { downloadCsv } from '@/lib/csvExport';
import type { CustomerExportPayload } from '@/lib/pdfGenerator';
import { formatINR } from '@shared/money';
import { buildPaymentReceiptWhatsAppLink, isDemoContactMobile } from '@shared/reminders';

interface AssociatedGroupSummary {
  chitCategory: 'FIXED' | 'BID';
  groupId: number;
  groupCode: string;
  groupName: string;
  membershipStatus: string;
  groupStatus: string;
  isShared?: boolean;
  sharePct?: number;
}

interface CustomerRow {
  id: number;
  customer_code: string;
  full_name: string;
  father_husband_name?: string | null;
  gender?: string | null;
  mobile: string;
  alternate_mobile?: string | null;
  email: string | null;
  address: string;
  city?: string | null;
  district?: string | null;
  state?: string | null;
  pin_code?: string | null;
  date_of_birth: string | null;
  government_id_ref: string | null;
  registration_date: string;
  status: CustomerStatus;
  kyc_status: CustomerKycStatus;
  aadhaar_kyc_status?: SimpleKycStatus;
  pan_kyc_status?: SimpleKycStatus;
  notes: string | null;
  is_demo: number;
  active_memberships: number;
  total_paid_paise: number;
  outstanding_paise: number;
  associated_groups?: AssociatedGroupSummary[];
  indirect_customers?: IndirectCustomerEntry[];
  missing_mandatory_kyc?: string[];
}

interface FilterOptions {
  fixedGroups: Array<{ id: number; group_code: string; group_name: string; series_code: string; status: string }>;
  bidGroups: Array<{ id: number; group_code: string; group_name: string; status: string }>;
}

interface CustomerProfileData {
  billing?: { address: string; phone: string };
  customer: CustomerRow;
  indirectCustomers?: IndirectCustomerEntry[];
  fixedMemberships: Array<{
    id: number;
    group_id: number;
    membership_code: string;
    slot_holder_name?: string | null;
    group_name: string;
    group_code: string;
    group_status: string;
    series_code: string;
    series_name?: string;
    chit_value_paise: number;
    duration_months: number;
    joined_date: string;
    registration_date: string;
    withdrawal_month: number;
    payout_amount_paise: number;
    total_payable_paise: number;
    total_paid_paise: number;
    outstanding_paise: number;
    min_installment_paise: number;
    source_installment_paise?: number;
    max_installment_paise: number;
    payout_status: string;
    membership_status: string;
    current_payment_status: string;
    is_shared?: boolean;
    share_pct?: number;
    shared_role?: 'PRIMARY' | 'SECONDARY';
    partner_name?: string | null;
    partner_customer_code?: string | null;
  }>;
  bidMemberships: Array<{
    id: number;
    group_id: number;
    membership_code: string;
    slot_holder_name?: string | null;
    group_name: string;
    group_code: string;
    group_status: string;
    scheme_name: string;
    chit_value_paise: number;
    base_installment_paise: number;
    latest_installment_paise: number;
    duration_months: number;
    joined_date: string;
    slot_number: number;
    has_won: number;
    won_month: number | null;
    total_paid_paise: number;
    outstanding_paise: number;
    status: string;
    current_payment_status: string;
    is_shared?: boolean;
    share_pct?: number;
    shared_role?: 'PRIMARY' | 'SECONDARY';
    partner_name?: string | null;
    partner_customer_code?: string | null;
  }>;
  payments: Array<{
    id: number;
    payment_code: string;
    fixed_due_id?: number | null;
    member_due_id?: number | null;
    chit_category: 'FIXED' | 'BID';
    group_id?: number | null;
    group_name?: string | null;
    group_code?: string | null;
    month_number: number;
    amount_due_paise?: number;
    amount_paise: number;
    payment_method: string;
    payment_status: string;
    payment_date: string;
    receipt_id?: number | null;
    receipt_number?: string | null;
    transaction_ref: string | null;
    is_shared?: boolean;
    share_pct?: number | null;
  }>;
  outstandingDues: Array<{
    chit_category: 'FIXED' | 'BID';
    due_id: number;
    group_id?: number;
    group_name: string;
    group_code?: string;
    month_number: number;
    due_date: string;
    installment_paise: number;
    amount_paid_paise: number;
    balance_paise: number;
    status: string;
    is_shared?: boolean;
    share_pct?: number | null;
    shared_total_paise?: number | null;
  }>;
  installmentSchedule?: Omit<ScheduledDue, 'membership_code'>[];
  receipts: Array<{
    id: number;
    receipt_number: string;
    group_name: string;
    month_number: number;
    amount_paise: number;
    issued_date: string;
    payment_status: string;
  }>;
  activityLogs: Array<{
    id: number;
    username: string;
    action: string;
    entity_type: string;
    created_at: string;
    details_json: string;
  }>;
  kycSummary: CustomerKycSummaryResponse;
  financialSummary?: {
    totalPaidPaise: number;
    totalPendingPaise: number;
    paidInstallmentsCount: number;
    pendingInstallmentsCount: number;
    overdueInstallmentsCount: number;
  };
}

interface LedgerRow {
  rowKey: string;
  date: string;
  groupName: string;
  groupKey: string;
  chitCategory: 'FIXED' | 'BID';
  monthNumber: number;
  amountDuePaise: number;
  amountPaidPaise: number;
  displayStatus: string;
  filterBucket: 'PAID' | 'UNPAID' | 'OTHER';
  paymentMethod: string;
  receiptId: number | null;
  receiptNumber: string;
  transactionRef: string;
  isShared?: boolean;
  sharePct?: number | null;
}

export function buildCustomerFormValues(c: {
  full_name?: string | null;
  father_husband_name?: string | null;
  gender?: string | null;
  mobile?: string | null;
  alternate_mobile?: string | null;
  email?: string | null;
  address?: string | null;
  city?: string | null;
  district?: string | null;
  state?: string | null;
  pin_code?: string | null;
  date_of_birth?: string | null;
  registration_date?: string | null;
  status?: CustomerStatus;
  notes?: string | null;
}) {
  return {
    fullName: (c.full_name || '').toUpperCase(),
    fatherHusbandName: (c.father_husband_name || '').toUpperCase(),
    gender: (c.gender || '').toUpperCase(),
    mobile: c.mobile || '',
    alternateMobile: c.alternate_mobile || '',
    email: c.email || '',
    address: (c.address || '').toUpperCase(),
    city: (c.city || '').toUpperCase(),
    district: (c.district || '').toUpperCase(),
    state: (c.state || '').toUpperCase(),
    pinCode: c.pin_code || '',
    dateOfBirth: c.date_of_birth || '',
    registrationDate: c.registration_date || businessNow().date,
    status: c.status || ('ACTIVE' as CustomerStatus),
    notes: (c.notes || '').toUpperCase(),
  };
}

const EMPTY_FORM = buildCustomerFormValues({});

function formatTelHref(phone: string): string {
  const cleaned = (phone || '').replace(/[^\d+]/g, '');
  if (!cleaned) return '#';
  if (cleaned.startsWith('+')) return `tel:${cleaned}`;
  if (cleaned.length === 10) return `tel:+91${cleaned}`;
  if (cleaned.length === 12 && cleaned.startsWith('91')) return `tel:+${cleaned}`;
  return `tel:${cleaned}`;
}

function displayOrNotProvided(val: string | null | undefined): string {
  if (!val || !val.trim()) return tr('Not Provided');
  return val.trim();
}

export function CustomersPage({
  initialCustomerId,
  initialTab = 'overview',
  onClearInitialCustomer,
  onNavigateToFixed,
  onNavigateToBid,
}: {
  initialCustomerId?: number | null;
  initialTab?: 'overview' | 'kyc';
  onClearInitialCustomer?: () => void;
  onNavigateToFixed?: () => void;
  onNavigateToBid?: () => void;
}) {
  const { hasPermission } = useAuth();
  const [customers, setCustomers] = useState<CustomerRow[]>([]);
  const [filterOptions, setFilterOptions] = useState<FilterOptions>({ fixedGroups: [], bidGroups: [] });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [bannerSuccess, setBannerSuccess] = useState<string | null>(null);

  // Listing search & multi-filter state
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [kycFilter, setKycFilter] = useState('ALL');
  const [enrolledOnly, setEnrolledOnly] = useState(false);
  const [fixedChitFilter, setFixedChitFilter] = useState('ALL');
  const [bidChitFilter, setBidChitFilter] = useState('ALL');
  const [chitGroupFilter, setChitGroupFilter] = useState('ALL');

  // Create / Edit modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [editingCustomer, setEditingCustomer] = useState<CustomerRow | null>(null);
  const editingCustomerIdRef = React.useRef<number | null>(null);
  const [editHydrating, setEditHydrating] = useState(false);
  const [regStep, setRegStep] = useState<'details' | 'kyc'>('details');
  const [newlyCreatedCustomerId, setNewlyCreatedCustomerId] = useState<number | null>(null);
  const [form, setForm] = useState(EMPTY_FORM);
  const [formError, setFormError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [billFillBusy, setBillFillBusy] = useState(false);
  const [billFillNotice, setBillFillNotice] = useState<string | null>(null);
  const [billFillWarning, setBillFillWarning] = useState(false);
  const billFileInputRef = React.useRef<HTMLInputElement | null>(null);
  const aadhaarFileInputRef = React.useRef<HTMLInputElement | null>(null);
  const panFileInputRef = React.useRef<HTMLInputElement | null>(null);
  const [aadhaarUploadFile, setAadhaarUploadFile] = useState<File | null>(null);
  const [aadhaarUploadNote, setAadhaarUploadNote] = useState<string | null>(null);
  const [aadhaarNumberInput, setAadhaarNumberInput] = useState('');
  const [aadhaarBusy, setAadhaarBusy] = useState(false);
  const [gasBillUploadFile, setGasBillUploadFile] = useState<File | null>(null);
  const [gasBillCompressionNote, setGasBillCompressionNote] = useState<string | null>(null);
  const [panUploadFile, setPanUploadFile] = useState<File | null>(null);
  const [panUploadNote, setPanUploadNote] = useState<string | null>(null);
  const [panNumberInput, setPanNumberInput] = useState('');
  const [panBusy, setPanBusy] = useState(false);

  // Selected customer profile state
  const [selectedId, setSelectedId] = useState<number | null>(initialCustomerId || null);
  const [profile, setProfile] = useState<CustomerProfileData | null>(null);
  const [profileLoading, setProfileLoading] = useState(false);
  const [exportingPdf, setExportingPdf] = useState(false);
  const [profileSection, setProfileSection] = useState<
    'overview' | 'personal' | 'kyc' | 'groups' | 'payments'
  >(initialTab === 'kyc' ? 'kyc' : 'overview');
  const [fixedGroupPage, setFixedGroupPage] = useState(1);
  const [bidGroupPage, setBidGroupPage] = useState(1);

  // Payment history filters inside profile
  const [paySearch, setPaySearch] = useState('');
  const [payGroupFilter, setPayGroupFilter] = useState('ALL');
  const [payDateFrom, setPayDateFrom] = useState('');
  const [payDateTo, setPayDateTo] = useState('');
  const [receiptActionError, setReceiptActionError] = useState<string | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [newIndirectName, setNewIndirectName] = useState('');
  const [indirectSaving, setIndirectSaving] = useState(false);
  const [indirectError, setIndirectError] = useState<string | null>(null);
  const [indirectRemovingId, setIndirectRemovingId] = useState<string | null>(null);

  const loadCustomers = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (search.trim()) qs.set('search', search.trim());
      if (statusFilter !== 'ALL') qs.set('status', statusFilter);
      if (kycFilter !== 'ALL') qs.set('kycStatus', kycFilter);
      if (fixedChitFilter !== 'ALL') qs.set('fixedChit', fixedChitFilter);
      if (bidChitFilter !== 'ALL') qs.set('bidChit', bidChitFilter);
      if (chitGroupFilter !== 'ALL') qs.set('chitGroup', chitGroupFilter);

      const res = await api.get<{ customers: CustomerRow[]; filterOptions?: FilterOptions }>(
        `/api/customers?${qs.toString()}`,
      );
      setCustomers(res.customers);
      if (res.filterOptions) {
        setFilterOptions(res.filterOptions);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : tr('Failed to load customers'));
    } finally {
      setLoading(false);
    }
  }, [search, statusFilter, kycFilter, fixedChitFilter, bidChitFilter, chitGroupFilter]);

  useEffect(() => {
    void loadCustomers();
  }, [loadCustomers]);

  const loadProfile = useCallback(async (id: number) => {
    setProfileLoading(true);
    setError(null);
    try {
      const res = await api.get<CustomerProfileData>(`/api/customers/${id}`);
      setProfile(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : tr('Failed to load customer profile'));
    } finally {
      setProfileLoading(false);
    }
  }, []);

  useEffect(() => {
    if (selectedId) {
      if (typeof window !== 'undefined' && typeof window.scrollTo === 'function') {
        window.scrollTo({ top: 0, behavior: 'auto' });
      }
      setPaySearch('');
      setPayGroupFilter('ALL');
      setPayDateFrom('');
      setPayDateTo('');
      setFixedGroupPage(1);
      setBidGroupPage(1);
      setNewIndirectName('');
      setIndirectError(null);
      setProfileSection(initialTab === 'kyc' ? 'kyc' : 'overview');
      void loadProfile(selectedId);
    }
  }, [selectedId, initialTab, loadProfile]);

  const handleAddIndirectCustomer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!profile?.customer || indirectSaving) return;
    const clean = newIndirectName.trim();
    if (clean.length < 2) {
      setIndirectError(tr('Indirect customer name must be at least 2 characters.'));
      return;
    }
    setIndirectSaving(true);
    setIndirectError(null);
    try {
      await api.post(`/api/customers/${profile.customer.id}/indirect`, {
        indirectName: clean,
      });
      setNewIndirectName('');
      await Promise.all([loadProfile(profile.customer.id), loadCustomers()]);
    } catch (err) {
      setIndirectError(err instanceof Error ? err.message : tr('Unable to add indirect customer'));
    } finally {
      setIndirectSaving(false);
    }
  };

  const handleDeleteIndirectCustomer = async (indirectId: string) => {
    if (!profile?.customer || indirectRemovingId) return;
    setIndirectRemovingId(indirectId);
    setIndirectError(null);
    try {
      await api.delete(`/api/customers/${profile.customer.id}/indirect/${encodeURIComponent(indirectId)}`);
      await Promise.all([loadProfile(profile.customer.id), loadCustomers()]);
    } catch (err) {
      setIndirectError(err instanceof Error ? err.message : tr('Unable to remove indirect customer'));
    } finally {
      setIndirectRemovingId(null);
    }
  };

  useEffect(() => {
    if (initialCustomerId) {
      setSelectedId(initialCustomerId);
      setProfileSection(initialTab === 'kyc' ? 'kyc' : 'overview');
    }
  }, [initialCustomerId, initialTab]);

  const hasActiveListingFilters = enrolledOnly ||
    Boolean(search.trim()) ||
    statusFilter !== 'ALL' ||
    kycFilter !== 'ALL' ||
    fixedChitFilter !== 'ALL' ||
    bidChitFilter !== 'ALL' ||
    chitGroupFilter !== 'ALL';

  const resetListingFilters = () => {
    setSearch('');
    setStatusFilter('ALL');
    setKycFilter('ALL');
    setEnrolledOnly(false);
    setFixedChitFilter('ALL');
    setBidChitFilter('ALL');
    setChitGroupFilter('ALL');
  };

  const closeCustomerModal = () => {
    editingCustomerIdRef.current = null;
    setEditHydrating(false);
    setModalOpen(false);
  };

  const openCreateModal = () => {
    editingCustomerIdRef.current = null;
    setEditHydrating(false);
    setEditingCustomer(null);
    setRegStep('details');
    setNewlyCreatedCustomerId(null);
    setForm(EMPTY_FORM);
    setFormError(null);
    setBillFillNotice(null);
    setBillFillWarning(false);
    setAadhaarUploadFile(null);
    setAadhaarUploadNote(null);
    setAadhaarNumberInput('');
    setGasBillUploadFile(null);
    setGasBillCompressionNote(null);
    setPanUploadFile(null);
    setPanUploadNote(null);
    setPanNumberInput('');
    setModalOpen(true);
  };

  const openEditModal = (c: CustomerRow) => {
    const preloadedSource =
      profile?.customer?.id === c.id && typeof profile.customer.address === 'string'
        ? profile.customer
        : c;
    const needsHydration = typeof preloadedSource.address !== 'string';

    editingCustomerIdRef.current = c.id;
    setEditingCustomer(preloadedSource);
    setRegStep('details');
    setNewlyCreatedCustomerId(null);
    setForm(buildCustomerFormValues(preloadedSource));
    setFormError(null);
    setBillFillNotice(null);
    setBillFillWarning(false);
    setGasBillUploadFile(null);
    setGasBillCompressionNote(null);
    setEditHydrating(needsHydration);
    setModalOpen(true);

    if (needsHydration) {
      void api
        .get<CustomerProfileData>(`/api/customers/${c.id}`)
        .then((res) => {
          if (editingCustomerIdRef.current !== c.id || !res?.customer) return;
          setEditingCustomer(res.customer);
          setForm(buildCustomerFormValues(res.customer));
          setCustomers((prev) =>
            prev.map((row) => (row.id === res.customer.id ? { ...row, ...res.customer } : row)),
          );
        })
        .catch((err) => {
          if (editingCustomerIdRef.current !== c.id) return;
          setFormError(
            err instanceof Error ? err.message : tr('Unable to load full saved customer details.'),
          );
        })
        .finally(() => {
          if (editingCustomerIdRef.current === c.id) {
            setEditHydrating(false);
          }
        });
    }
  };

  const validateCustomerForm = (): string | null => {
    if (form.fullName.trim().length < 2) return tr('Full Name is required (minimum 2 characters).');
    if (!/^[0-9+\-\s]{10,15}$/.test(form.mobile.trim())) {
      return tr('Enter a valid 10-15 digit primary mobile number.');
    }
    if (form.alternateMobile.trim() && !/^[0-9+\-\s]{10,15}$/.test(form.alternateMobile.trim())) {
      return tr('Enter a valid 10-15 digit alternate mobile number.');
    }
    const normPrimary = form.mobile.replace(/[\s-]/g, '');
    const normAlt = form.alternateMobile.replace(/[\s-]/g, '');
    if (normAlt && normAlt === normPrimary) {
      return tr('Alternate mobile number must be different from primary mobile number.');
    }
    if (form.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(form.email.trim())) {
      return tr('Enter a valid email address.');
    }
    if (form.address.trim().length < 3) return tr('Residential address is required.');
    if (form.pinCode.trim() && !/^\d{6}$/.test(form.pinCode.trim())) {
      return tr('PIN code must be exactly 6 digits.');
    }
    if (!editingCustomer) {
      const cleanAadhaar = aadhaarNumberInput.replace(/\D/g, '');
      if (aadhaarNumberInput.trim() && cleanAadhaar.length !== 12) {
        return tr('Aadhaar number must contain 12 digits when provided.');
      }
      const cleanPan = panNumberInput.trim().toUpperCase();
      if (cleanPan && !/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(cleanPan)) {
        return tr('PAN must match standard 10-character format (e.g. ABCDE1234F).');
      }
    }
    return null;
  };

  const handleSelectAadhaarFile = async (f: File) => {
    setAadhaarBusy(true);
    setAadhaarUploadNote(null);
    setFormError(null);
    try {
      const compressed = await compressDocumentToMaxBytes(f, KYC_MAX_FILE_SIZE_BYTES);
      setAadhaarUploadFile(compressed.file);
      const sizeKb = (compressed.compressedSize / 1024).toFixed(0);
      setAadhaarUploadNote(
        compressed.wasCompressed
          ? `${compressed.file.name} · Compressed ${(compressed.originalSize / (1024 * 1024)).toFixed(2)} MB → ${sizeKb} KB`
          : `${compressed.file.name} · ${sizeKb} KB (<= 2 MB)`,
      );
      const extracted = await extractIdNumberFromKycFile(f, 'AADHAAR_FRONT').catch(() => null);
      if (extracted?.idNumber && !aadhaarNumberInput.trim()) {
        setAadhaarNumberInput(extracted.idNumber);
      }
    } catch (err) {
      setAadhaarUploadFile(null);
      setFormError(err instanceof Error ? err.message : tr('Unable to process Aadhaar Card document.'));
    } finally {
      setAadhaarBusy(false);
    }
  };

  const handleSelectGasBillFile = async (f: File) => {
    setBillFillBusy(true);
    setBillFillNotice(null);
    setBillFillWarning(false);
    setGasBillCompressionNote(null);
    setFormError(null);
    try {
      const compressed = await compressDocumentToMaxBytes(f, KYC_MAX_FILE_SIZE_BYTES);
      setGasBillUploadFile(compressed.file);
      const sizeKb = (compressed.compressedSize / 1024).toFixed(0);
      setGasBillCompressionNote(
        compressed.wasCompressed
          ? `${compressed.file.name} · Compressed ${(compressed.originalSize / (1024 * 1024)).toFixed(2)} MB → ${sizeKb} KB`
          : `${compressed.file.name} · ${sizeKb} KB (<= 2 MB)`,
      );
      const res = await extractAddressFromGasBillFile(f).catch(() => null);
      if (res?.parsed?.address) {
        setForm((prev) => ({
          ...prev,
          address: toUppercaseInput(res.parsed!.address),
          pinCode: res.parsed!.pinCode || prev.pinCode,
        }));
        setBillFillNotice(tr('Address auto-filled from Gas Cylinder Bill. Review or edit below if needed.'));
      } else {
        setBillFillWarning(true);
        setBillFillNotice(
          tr('Low OCR confidence: could not auto-extract address from this bill. The file is attached; please type or verify the address manually below.'),
        );
      }
    } catch (err) {
      setGasBillUploadFile(null);
      setFormError(err instanceof Error ? err.message : tr('Unable to process Gas Cylinder Bill document.'));
    } finally {
      setBillFillBusy(false);
    }
  };

  const handleSelectPanFile = async (f: File) => {
    setPanBusy(true);
    setPanUploadNote(null);
    setFormError(null);
    try {
      const compressed = await compressDocumentToMaxBytes(f, KYC_MAX_FILE_SIZE_BYTES);
      setPanUploadFile(compressed.file);
      const sizeKb = (compressed.compressedSize / 1024).toFixed(0);
      setPanUploadNote(
        compressed.wasCompressed
          ? `${compressed.file.name} · Compressed ${(compressed.originalSize / (1024 * 1024)).toFixed(2)} MB → ${sizeKb} KB`
          : `${compressed.file.name} · ${sizeKb} KB (<= 2 MB)`,
      );
      const extracted = await extractIdNumberFromKycFile(f, 'PAN_CARD').catch(() => null);
      if (extracted?.idNumber && !panNumberInput.trim()) {
        setPanNumberInput(extracted.idNumber);
      }
    } catch (err) {
      setPanUploadFile(null);
      setFormError(err instanceof Error ? err.message : tr('Unable to process PAN Card document.'));
    } finally {
      setPanBusy(false);
    }
  };

  const saveCustomerRecord = async (continueToKyc: boolean) => {
    if (saving || editHydrating) return;
    const validationErr = validateCustomerForm();
    if (validationErr) {
      setFormError(validationErr);
      return;
    }

    setFormError(null);
    setBannerSuccess(null);
    setSaving(true);
    try {
      if (editingCustomer) {
        const payload = {
          fullName: normalizeUppercaseText(form.fullName),
          fatherHusbandName: normalizeOptionalUppercaseText(form.fatherHusbandName),
          gender: normalizeOptionalUppercaseText(form.gender),
          mobile: form.mobile.trim(),
          alternateMobile: form.alternateMobile.trim() || null,
          email: form.email.trim() || null,
          address: normalizeUppercaseText(form.address),
          city: normalizeOptionalUppercaseText(form.city),
          district: normalizeOptionalUppercaseText(form.district),
          state: normalizeOptionalUppercaseText(form.state),
          pinCode: form.pinCode.trim() || null,
          dateOfBirth: form.dateOfBirth || null,
          registrationDate: form.registrationDate,
          status: form.status,
          notes: normalizeOptionalUppercaseText(form.notes),
        };
        const updatedRes = await api.put<{ customer?: CustomerRow }>(
          `/api/customers/${editingCustomer.id}`,
          payload,
        );
        const updatedCustomer = updatedRes?.customer;
        if (updatedCustomer) {
          setCustomers((prev) =>
            prev.map((row) => (row.id === updatedCustomer.id ? { ...row, ...updatedCustomer } : row)),
          );
          setProfile((prev) =>
            prev && prev.customer.id === updatedCustomer.id
              ? { ...prev, customer: { ...prev.customer, ...updatedCustomer } }
              : prev,
          );
        }
        closeCustomerModal();
        setBannerSuccess(tr('Customer profile updated successfully.'));
        await loadCustomers();
        if (selectedId && editingCustomer.id === selectedId) {
          await loadProfile(selectedId);
        }
      } else {
        const fd = new FormData();
        fd.append('fullName', normalizeUppercaseText(form.fullName));
        fd.append('fatherHusbandName', normalizeUppercaseText(form.fatherHusbandName));
        fd.append('gender', normalizeUppercaseText(form.gender));
        fd.append('mobile', form.mobile.trim());
        fd.append('alternateMobile', form.alternateMobile.trim());
        fd.append('email', form.email.trim());
        fd.append('address', normalizeUppercaseText(form.address));
        fd.append('city', normalizeUppercaseText(form.city));
        fd.append('district', normalizeUppercaseText(form.district));
        fd.append('state', normalizeUppercaseText(form.state));
        fd.append('pinCode', form.pinCode.trim());
        fd.append('dateOfBirth', form.dateOfBirth);
        fd.append('registrationDate', form.registrationDate);
        fd.append('notes', normalizeUppercaseText(form.notes));
        if (aadhaarNumberInput.trim()) fd.append('aadhaarNumber', aadhaarNumberInput.trim());
        if (panNumberInput.trim()) fd.append('panNumber', panNumberInput.trim().toUpperCase());
        if (aadhaarUploadFile) fd.append('aadhaarFile', aadhaarUploadFile);
        if (gasBillUploadFile) fd.append('gasCylinderBillFile', gasBillUploadFile);
        if (panUploadFile) fd.append('panFile', panUploadFile);

        const res = await api.postForm<{ customer: CustomerRow }>('/api/customers/register', fd);
        resetListingFilters();
        await loadCustomers();
        if (continueToKyc) {
          setNewlyCreatedCustomerId(res.customer.id);
          setRegStep('kyc');
        } else {
          setModalOpen(false);
          setBannerSuccess(tr('Customer registered successfully. Optional KYC documents can be uploaded anytime from the customer profile.'));
        }
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : tr('Failed to save customer'));
    } finally {
      setSaving(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    await saveCustomerRecord(false);
  };

  const handleDownloadCustomerPdf = async () => {
    if (!profile) return;
    setExportingPdf(true);
    setError(null);
    try {
      const [exportData, { downloadCustomerDetailsPdf }] = await Promise.all([
        api.get<CustomerExportPayload>(`/api/customers/${profile.customer.id}/export`),
        import('@/lib/pdfGenerator'),
      ]);
      downloadCustomerDetailsPdf(exportData);
    } catch (err) {
      setError(err instanceof Error ? err.message : tr('Failed to download customer report'));
    } finally {
      setExportingPdf(false);
    }
  };

  // Build unified payment & collection ledger rows from actual DB payments + unpaid dues
  const paymentLedgerRows: LedgerRow[] = useMemo(() => {
    if (!profile) return [];

    const rows: LedgerRow[] = [];

    for (const p of profile.payments) {
      const groupKey = p.group_id ? `${p.chit_category}:${p.group_id}` : p.chit_category;
      const bucket: LedgerRow['filterBucket'] =
        p.payment_status === 'COMPLETED'
          ? 'PAID'
          : p.payment_status === 'PENDING_VERIFICATION'
            ? 'UNPAID'
            : 'OTHER';
      rows.push({
        rowKey: `pay-${p.id}`,
        date: p.payment_date,
        groupName: p.group_name || (p.chit_category === 'FIXED' ? 'Fixed Chit' : 'Bid Chit'),
        groupKey,
        chitCategory: p.chit_category,
        monthNumber: p.month_number,
        amountDuePaise: p.amount_due_paise ?? p.amount_paise,
        amountPaidPaise: p.amount_paise,
        displayStatus: p.payment_status === 'COMPLETED' ? 'PAID' : p.payment_status,
        filterBucket: bucket,
        paymentMethod: p.payment_method.replace(/_/g, ' '),
        receiptId: p.receipt_id ?? null,
        receiptNumber: p.receipt_number || '—',
        transactionRef: p.transaction_ref || '—',
        isShared: Boolean(p.is_shared),
        sharePct: p.share_pct ?? null,
      });
    }

    for (const d of profile.outstandingDues) {
      const groupKey = d.group_id ? `${d.chit_category}:${d.group_id}` : d.chit_category;
      rows.push({
        rowKey: `due-${d.chit_category}-${d.due_id}`,
        date: d.due_date,
        groupName: d.group_name,
        groupKey,
        chitCategory: d.chit_category,
        monthNumber: d.month_number,
        amountDuePaise: d.installment_paise,
        amountPaidPaise: d.amount_paid_paise,
        displayStatus: d.status,
        filterBucket: 'UNPAID',
        paymentMethod: '—',
        receiptId: null,
        receiptNumber: '—',
        transactionRef: '—',
        isShared: Boolean(d.is_shared),
        sharePct: d.share_pct ?? null,
      });
    }

    return rows.sort((a, b) => b.date.localeCompare(a.date));
  }, [profile]);

  const filteredPaymentRows = useMemo(() => {
    const q = paySearch.trim().toLowerCase();
    return paymentLedgerRows.filter((row) => {
      if (payGroupFilter !== 'ALL' && row.groupKey !== payGroupFilter) return false;
      if (payDateFrom && row.date < payDateFrom) return false;
      if (payDateTo && row.date > payDateTo) return false;
      if (
        q &&
        !row.groupName.toLowerCase().includes(q) &&
        !row.receiptNumber.toLowerCase().includes(q) &&
        !row.transactionRef.toLowerCase().includes(q) &&
        !`month ${row.monthNumber}`.includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [paymentLedgerRows, paySearch, payGroupFilter, payDateFrom, payDateTo]);

  const customerGroupFilterOptions = useMemo(() => {
    if (!profile) return [];
    const seen = new Map<string, string>();
    for (const fm of profile.fixedMemberships) {
      seen.set(`FIXED:${fm.group_id}`, `${fm.group_name} (Fixed)`);
    }
    for (const bm of profile.bidMemberships) {
      seen.set(`BID:${bm.group_id}`, `${bm.group_name} (Bid)`);
    }
    return Array.from(seen.entries()).map(([key, label]) => ({ key, label }));
  }, [profile]);

  // Simplified 6-column customer listing table
  const columns: ColumnDef<CustomerRow>[] = [
    {
      key: 'name',
      header: tr('Customer Name'),
      sortValue: (r) => r.full_name,
      render: (r) => (
        <div>
          <div className="font-semibold text-[#182230] flex items-center gap-1.5 flex-wrap">
            <span>{r.full_name}</span>
            {r.indirect_customers && r.indirect_customers.length > 0 && (
              <span className="inline-flex items-center rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-semibold text-blue-700 border border-blue-200">
                +{r.indirect_customers.length} {tr('Indirect')}
              </span>
            )}
            {r.missing_mandatory_kyc && r.missing_mandatory_kyc.length > 0 && (
              <span className="inline-flex items-center rounded bg-amber-50 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800 border border-amber-200">
                {tr('Missing KYC')}
              </span>
            )}
          </div>
          <div className="text-[11px] font-medium text-[#758195]">{r.customer_code}</div>
        </div>
      ),
    },
    {
      key: 'mobile',
      header: tr('Mobile Number'),
      render: (r) => (
        <div className="inline-flex items-center gap-2" onClick={(e) => e.stopPropagation()}>
          {isDemoContactMobile(r.mobile) ? (
            <>
              <span className="tabular-nums font-medium text-[#475569]">{r.mobile}</span>
              <span
                title={tr('Outbound calling unavailable for this contact number')}
                className="inline-flex items-center justify-center w-7 h-7 rounded-full bg-slate-100 text-slate-500"
              >
                <Phone className="w-3.5 h-3.5" />
              </span>
            </>
          ) : (
            <>
              <a
                href={formatTelHref(r.mobile)}
                className="tabular-nums font-medium text-[#182230] hover:text-[#3676B8] hover:underline"
                title={tr('Call customer')}
              >
                {r.mobile}
              </a>
              <a
                href={formatTelHref(r.mobile)}
                aria-label={`${tr('Call')} ${r.full_name}`}
                title={`${tr('Call')} ${r.mobile}`}
                className="inline-flex items-center justify-center w-7 h-7 rounded-full bg-[#16865C]/10 text-[#16865C] hover:bg-[#16865C] hover:text-white transition-colors"
              >
                <Phone className="w-3.5 h-3.5" />
              </a>
            </>
          )}
        </div>
      ),
    },
    {
      key: 'groups',
      header: tr('Associated Chit Groups'),
      render: (r) => {
        const groups = r.associated_groups || [];
        if (groups.length === 0) {
          return <span className="text-xs text-[#758195]">{tr('None')}</span>;
        }
        const visible = groups.slice(0, 2);
        const extra = groups.length - visible.length;
        return (
          <div className="flex flex-wrap items-center gap-1 max-w-[260px]">
            {visible.map((g, idx) => (
              <Badge key={`${g.chitCategory}-${g.groupId}-${idx}`} tone={g.chitCategory === 'FIXED' ? 'navy' : 'info'}>
                {g.chitCategory === 'FIXED' ? 'Fixed' : 'Bid'}: {formatSharedGroupName(g.groupName, g.isShared)}
              </Badge>
            ))}
            {extra > 0 && <Badge tone="neutral">+{extra}</Badge>}
          </div>
        );
      },
    },
    {
      key: 'kyc',
      header: tr('KYC Status'),
      sortValue: (r) => r.kyc_status || 'NOT_SUBMITTED',
      render: (r) => kycStatusBadge(r.kyc_status || 'NOT_SUBMITTED'),
    },
    {
      key: 'status',
      header: tr('Customer Status'),
      sortValue: (r) => r.status,
      render: (r) => statusBadge(r.status),
    },
    {
      key: 'actions',
      header: tr('Action'),
      align: 'right',
      render: (r) => (
        <div className="inline-flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
          <Button
            size="sm"
            variant="secondary"
            icon={<Eye className="w-3.5 h-3.5" />}
            onClick={() => setSelectedId(r.id)}
          >
            {tr('View Details')}
          </Button>
          {hasPermission('customers.manage') && (
            <Button
              size="sm"
              variant="ghost"
              icon={<Edit2 className="w-3.5 h-3.5" />}
              onClick={() => openEditModal(r)}
            >
              {tr('Edit')}
            </Button>
          )}
        </div>
      ),
    },
  ];

  // =========================================================
  // DEDICATED CUSTOMER PROFILE VIEW (COMPACT 5-SECTION LAYOUT)
  // =========================================================
  const renderProfileView = () => {
    const c = profile?.customer;
    const fin = profile?.financialSummary || {
      totalPaidPaise:
        profile?.payments
          .filter((p) => p.payment_status === 'COMPLETED')
          .reduce((s, p) => s + p.amount_paise, 0) || 0,
      totalPendingPaise:
        profile?.outstandingDues.reduce((s, d) => s + d.balance_paise, 0) || 0,
      paidInstallmentsCount: 0,
      pendingInstallmentsCount: profile?.outstandingDues.length || 0,
      overdueInstallmentsCount:
        profile?.outstandingDues.filter((d) => d.status === 'OVERDUE').length || 0,
    };

    const totalGroupsCount =
      (profile?.fixedMemberships.length || 0) + (profile?.bidMemberships.length || 0);
    const hasAnyGroup = totalGroupsCount > 0;
    const overallKycStatus = profile?.kycSummary?.evaluation.overallStatus || c?.kyc_status || 'NOT_SUBMITTED';

    const GROUP_PAGE_SIZE = 5;
    const fixedTotalPages = Math.max(1, Math.ceil((profile?.fixedMemberships.length || 0) / GROUP_PAGE_SIZE));
    const safeFixedPage = Math.min(fixedGroupPage, fixedTotalPages);
    const pagedFixedMemberships = (profile?.fixedMemberships || []).slice(
      (safeFixedPage - 1) * GROUP_PAGE_SIZE,
      safeFixedPage * GROUP_PAGE_SIZE,
    );

    const bidTotalPages = Math.max(1, Math.ceil((profile?.bidMemberships.length || 0) / GROUP_PAGE_SIZE));
    const safeBidPage = Math.min(bidGroupPage, bidTotalPages);
    const pagedBidMemberships = (profile?.bidMemberships || []).slice(
      (safeBidPage - 1) * GROUP_PAGE_SIZE,
      safeBidPage * GROUP_PAGE_SIZE,
    );

    const navSections: Array<{
      id: 'overview' | 'personal' | 'kyc' | 'groups' | 'payments';
      label: string;
      icon: React.ComponentType<{ className?: string }>;
      count?: number;
    }> = [
      { id: 'overview', label: tr('Overview'), icon: LayoutDashboard },
      { id: 'personal', label: tr('Personal Details'), icon: UserRound },
      { id: 'kyc', label: tr('KYC Documents'), icon: ShieldCheck },
      { id: 'groups', label: tr('Chit Groups'), icon: UsersRound, count: totalGroupsCount },
      { id: 'payments', label: tr('Payments'), icon: ReceiptText },
    ];

    const activeProfileId = selectedId;
    if (!activeProfileId) return null;

    return (
      <div className="space-y-4">
        {/* Back Button */}
        <div className="flex items-center justify-between gap-3">
          <Button
            variant="secondary"
            size="sm"
            icon={<ArrowLeft className="w-4 h-4" />}
            onClick={() => {
              setSelectedId(null);
              setProfile(null);
              setBannerSuccess(null);
              onClearInitialCustomer?.();
            }}
          >
            {tr('Back to Customers')}
          </Button>
        </div>

        {error && <ErrorBanner message={error} onRetry={() => loadProfile(activeProfileId)} />}
        {bannerSuccess && (
          <div className="p-3 rounded-lg bg-[#16865C]/10 border border-[#16865C]/25 text-xs text-[#106344] font-medium flex items-center gap-2">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>{bannerSuccess}</span>
          </div>
        )}

        {profileLoading || !profile || !c ? (
          <LoadingState label={tr('Loading customer profile...')} />
        ) : (
          <>
            {/* COMPACT CUSTOMER HEADER */}
            <Card>
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div className="flex items-start gap-3.5 min-w-0">
                  <div
                    className="w-12 h-12 rounded-lg bg-[#14243A] text-white flex items-center justify-center shrink-0"
                    aria-hidden="true"
                  >
                    <UserRound className="w-6 h-6" />
                  </div>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <h2 className="text-lg font-bold text-[#182230] truncate">{c.full_name}</h2>
                      <Badge tone="navy">
                        <Fingerprint className="w-3.5 h-3.5" aria-hidden="true" />
                        <span>{c.customer_code}</span>
                      </Badge>
                      {statusBadge(c.status)}
                    </div>

                    <div className="flex flex-wrap items-center gap-2.5 text-xs text-[#475569] mt-1.5">
                      {isDemoContactMobile(c.mobile) ? (
                        <>
                          <span className="font-semibold text-[#475569] tabular-nums inline-flex items-center gap-1">
                            <Phone className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
                            <span>{c.mobile}</span>
                          </span>
                        </>
                      ) : (
                        <>
                          <a
                            href={formatTelHref(c.mobile)}
                            className="font-semibold text-[#14243A] hover:text-[#3676B8] hover:underline tabular-nums inline-flex items-center gap-1"
                            title={c.mobile || undefined}
                          >
                            <Phone className="w-3.5 h-3.5 text-[#16865C]" aria-hidden="true" />
                            <span>{c.mobile}</span>
                          </a>
                          <a
                            href={formatTelHref(c.mobile)}
                            title={c.mobile || undefined}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#16865C]/12 text-[#106344] hover:bg-[#16865C] hover:text-white font-semibold transition-colors"
                          >
                            <Phone className="w-3.5 h-3.5" aria-hidden="true" />
                            <span>{tr('Call Customer')}</span>
                          </a>
                        </>
                      )}
                    </div>
                  </div>
                </div>

                {/* Primary Header Actions */}
                <div className="flex flex-wrap items-center gap-2 shrink-0">
                  {hasPermission('customers.manage') && (
                    <Button
                      size="sm"
                      icon={<Pencil className="w-3.5 h-3.5" />}
                      title={tr('Edit Customer Details')}
                      onClick={() => openEditModal(profile.customer)}
                    >
                      {tr('Edit Details')}
                    </Button>
                  )}
                  {hasPermission('reports.export') && (
                    <Button
                      size="sm"
                      variant="secondary"
                      loading={exportingPdf}
                      icon={<Download className="w-3.5 h-3.5" />}
                      title={tr('Download Complete Customer PDF Report')}
                      onClick={() => void handleDownloadCustomerPdf()}
                    >
                      {tr('Download Details')}
                    </Button>
                  )}
                  {hasPermission('customers.manage') && (
                    <Button
                      size="sm"
                      variant="danger"
                      icon={<Trash2 className="w-3.5 h-3.5" />}
                      title={tr('Delete Customer')}
                      onClick={() => {
                        setDeleteError(null);
                        setDeleteOpen(true);
                      }}
                    >
                      {tr('Delete')}
                    </Button>
                  )}
                </div>
              </div>
            </Card>

            {/* ICON-BASED 5-SECTION HORIZONTAL NAVIGATION */}
            <div className="bg-white border border-[#E2E8F0] rounded-lg shadow-card px-2 sm:px-4">
              <nav
                aria-label={tr('Customer Profile Sections')}
                className="flex items-center gap-1 overflow-x-auto no-scrollbar"
              >
                {navSections.map((sec) => {
                  const Icon = sec.icon;
                  const isActive = profileSection === sec.id;
                  return (
                    <button
                      key={sec.id}
                      type="button"
                      aria-current={isActive ? 'page' : undefined}
                      onClick={() => setProfileSection(sec.id)}
                      className={`min-h-11 px-3 py-2.5 text-xs sm:text-sm font-semibold border-b-2 whitespace-nowrap inline-flex items-center gap-2 transition-colors cursor-pointer shrink-0 ${
                        isActive
                          ? 'border-[#14243A] text-[#14243A] bg-[#F8FAFC]'
                          : 'border-transparent text-[#475569] hover:text-[#182230] hover:bg-[#F8FAFC]/60'
                      }`}
                    >
                      <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                      <span>{sec.label}</span>
                      {sec.count !== undefined && (
                        <span
                          className={`px-1.5 py-0.5 text-[10px] rounded-full ${
                            isActive ? 'bg-[#14243A] text-white' : 'bg-[#F1F5F9] text-[#475569]'
                          }`}
                        >
                          {sec.count}
                        </span>
                      )}
                    </button>
                  );
                })}
              </nav>
            </div>

            {/* ========================================================= */}
            {/* SECTION 1: OVERVIEW (DEFAULT)                             */}
            {/* ========================================================= */}
            {profileSection === 'overview' && (
              <div className="space-y-4">
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
                  {/* Customer Status */}
                  <Card>
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <div className="text-xs text-[#758195] font-medium">{tr('Customer Status')}</div>
                        <div className="mt-1.5">{statusBadge(c.status)}</div>
                        <div className="text-[11px] text-[#758195] mt-1">
                          {tr('Joined')}: {formatDateDDMMYYYY(c.registration_date)}
                        </div>
                      </div>
                      <div className="w-10 h-10 rounded-lg bg-[#16865C]/10 text-[#16865C] flex items-center justify-center shrink-0">
                        <UserCheck className="w-5 h-5" />
                      </div>
                    </div>
                  </Card>

                  {/* KYC Status */}
                  <Card>
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <div className="text-xs text-[#758195] font-medium">{tr('KYC Status')}</div>
                        <div className="mt-1.5">{kycStatusBadge(overallKycStatus)}</div>
                        <div className="text-[11px] text-[#758195] mt-1">
                          {tr('Aadhaar')}: {profile.kycSummary.aadhaar.status.replace(/_/g, ' ')} ·{' '}
                          {tr('PAN')}: {profile.kycSummary.pan.status.replace(/_/g, ' ')}
                        </div>
                      </div>
                      <div className="w-10 h-10 rounded-lg bg-[#3676B8]/10 text-[#3676B8] flex items-center justify-center shrink-0">
                        <ShieldCheck className="w-5 h-5" />
                      </div>
                    </div>
                  </Card>

                  {/* Associated Chit Groups */}
                  <Card>
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <div className="text-xs text-[#758195] font-medium">
                          {tr('Associated Chit Groups')}
                        </div>
                        <div className="text-xl font-bold text-[#14243A] mt-1">
                          {totalGroupsCount}
                        </div>
                        <div className="text-[11px] text-[#758195] mt-0.5">
                          {profile.fixedMemberships.length} {tr('Fixed')} ·{' '}
                          {profile.bidMemberships.length} {tr('Bid')}
                        </div>
                      </div>
                      <div className="w-10 h-10 rounded-lg bg-[#14243A]/10 text-[#14243A] flex items-center justify-center shrink-0">
                        <Users className="w-5 h-5" />
                      </div>
                    </div>
                  </Card>

                  {/* Total Amount Paid */}
                  <Card>
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <div className="text-xs text-[#758195] font-medium">{tr('Total Amount Paid')}</div>
                        <div className="text-xl font-bold text-[#16865C] mt-1">
                          <CurrencyText paise={fin.totalPaidPaise} />
                        </div>
                        <div className="text-[11px] text-[#758195] mt-0.5">
                          {fin.paidInstallmentsCount} {tr('installments paid')}
                        </div>
                      </div>
                      <div className="w-10 h-10 rounded-lg bg-[#16865C]/10 text-[#16865C] flex items-center justify-center shrink-0">
                        <Wallet className="w-5 h-5" />
                      </div>
                    </div>
                  </Card>

                  {/* Pending Amount */}
                  <Card>
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <div className="text-xs text-[#758195] font-medium">{tr('Pending Amount')}</div>
                        <div
                          className={`text-xl font-bold mt-1 ${
                            fin.totalPendingPaise > 0 ? 'text-[#D94B4B]' : 'text-[#182230]'
                          }`}
                        >
                          <CurrencyText paise={fin.totalPendingPaise} />
                        </div>
                        <div className="text-[11px] text-[#758195] mt-0.5">
                          {tr('Across active chit groups')}
                        </div>
                      </div>
                      <div className="w-10 h-10 rounded-lg bg-[#D94B4B]/10 text-[#D94B4B] flex items-center justify-center shrink-0">
                        <Clock className="w-5 h-5" />
                      </div>
                    </div>
                  </Card>

                  {/* Pending Installments */}
                  <Card>
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <div className="text-xs text-[#758195] font-medium">
                          {tr('Pending Installments')}
                        </div>
                        <div className="flex items-center gap-2 mt-1">
                          <span className="text-xl font-bold text-[#14243A]">
                            {fin.pendingInstallmentsCount}
                          </span>
                        </div>
                        <div className="text-[11px] text-[#758195] mt-0.5">
                          {tr('Remaining scheduled dues')}
                        </div>
                      </div>
                      <div className="w-10 h-10 rounded-lg bg-[#D99A28]/12 text-[#805500] flex items-center justify-center shrink-0">
                        <CalendarDays className="w-5 h-5" />
                      </div>
                    </div>
                  </Card>
                </div>

                {/* Compact Customer Information Summary */}
                <Card
                  title={tr('Quick Summary')}
                  subtitle={tr('Key customer snapshot and quick actions')}
                >
                  <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 text-xs flex-1">
                      <div>
                        <div className="text-[#758195]">{tr('Customer ID & Name')}</div>
                        <div className="font-semibold text-[#182230] mt-0.5">
                          {c.full_name} ({c.customer_code})
                        </div>
                      </div>
                      <div>
                        <div className="text-[#758195]">{tr('Primary Contact')}</div>
                        <div className="font-semibold text-[#14243A] mt-0.5 tabular-nums">
                          {c.mobile}
                          {c.email ? ` · ${c.email}` : ''}
                        </div>
                      </div>
                      <div>
                        <div className="text-[#758195]">{tr('Location')}</div>
                        <div className="font-medium text-[#182230] mt-0.5 truncate">
                          {[c.city, c.state].filter(Boolean).join(', ') || c.address}
                        </div>
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2 shrink-0">
                      <Button
                        size="sm"
                        variant="secondary"
                        icon={<UserRound className="w-3.5 h-3.5" />}
                        onClick={() => setProfileSection('personal')}
                      >
                        {tr('View Details')}
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        icon={<ShieldCheck className="w-3.5 h-3.5" />}
                        onClick={() => setProfileSection('kyc')}
                      >
                        {tr('Update KYC')}
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        icon={<UsersRound className="w-3.5 h-3.5" />}
                        onClick={() => setProfileSection('groups')}
                      >
                        {tr('View Chit Groups')}
                      </Button>
                      <Button
                        size="sm"
                        variant="secondary"
                        icon={<ReceiptText className="w-3.5 h-3.5" />}
                        onClick={() => setProfileSection('payments')}
                      >
                        {tr('Payments')}
                      </Button>
                    </div>
                  </div>
                </Card>

                {/* Indirect Customers (Bridge Holders) */}
                <Card
                  title={tr('Indirect Customers')}
                  subtitle={`${tr('Bridge customers represented under')} ${c.full_name} (${tr('Direct Name / Indirect Name')})`}
                >
                  <div className="space-y-3 text-xs">
                    {indirectError && <ErrorBanner message={indirectError} />}
                    {hasPermission('customers.manage') && (
                      <form onSubmit={handleAddIndirectCustomer} className="flex flex-col sm:flex-row gap-2 items-stretch sm:items-end">
                        <div className="flex-1 space-y-1">
                          <label className="block font-semibold text-[#182230]">
                            {tr('Add Indirect Customer under')} {c.full_name}
                          </label>
                          <input
                            type="text"
                            value={newIndirectName}
                            onChange={(e) => { setNewIndirectName(toUppercaseInput(e.target.value)); setIndirectError(null); }}
                            placeholder={tr('Enter indirect customer name (e.g., Nithya)')}
                            className="w-full px-3 py-2 text-xs bg-white border border-[#CBD5E1] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#3676B8]/25 focus:border-[#3676B8]"
                          />
                          {newIndirectName.trim().length > 0 && (
                            <div className="text-[11px] text-blue-800 bg-blue-50 border border-blue-200 rounded px-2 py-1">
                              {tr('Will save as:')}{' '}
                              <strong>{formatDirectIndirectName(c.full_name, newIndirectName)}</strong>
                            </div>
                          )}
                        </div>
                        <Button type="submit" size="sm" icon={<Plus className="w-3.5 h-3.5" />} loading={indirectSaving}>
                          {tr('Add Indirect Customer')}
                        </Button>
                      </form>
                    )}

                    {(profile.indirectCustomers || c.indirect_customers || []).length === 0 ? (
                      <p className="text-[#758195] py-1">
                        {tr('No indirect customers linked under this direct customer yet.')}
                      </p>
                    ) : (
                      <div className="divide-y divide-[#E2E8F0] border border-[#E2E8F0] rounded-lg bg-[#F8FAFC]/50">
                        {(profile.indirectCustomers || c.indirect_customers || []).map((ic) => (
                          <div key={ic.id} className="flex items-center justify-between gap-3 px-3 py-2.5">
                            <div>
                              <div className="font-semibold text-[#182230]">{ic.fullName}</div>
                              <div className="text-[11px] text-[#758195]">
                                {tr('Direct bridge')}: {c.full_name} · {tr('Indirect')}: {ic.indirectName}
                              </div>
                            </div>
                            {hasPermission('customers.manage') && (
                              <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                loading={indirectRemovingId === ic.id}
                                icon={<Trash2 className="w-3.5 h-3.5 text-red-600" />}
                                onClick={() => void handleDeleteIndirectCustomer(ic.id)}
                              >
                                {tr('Remove')}
                              </Button>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </Card>
              </div>
            )}

            {/* ========================================================= */}
            {/* SECTION 2: PERSONAL DETAILS                               */}
            {/* ========================================================= */}
            {profileSection === 'personal' && (
              <Card
                title={tr('Personal Details')}
                subtitle={tr('Grouped customer identity, contact, and address records')}
                action={
                  hasPermission('customers.manage') && (
                    <Button
                      size="sm"
                      icon={<Pencil className="w-3.5 h-3.5" />}
                      onClick={() => openEditModal(profile.customer)}
                    >
                      {tr('Edit Details')}
                    </Button>
                  )
                }
              >
                <div className="grid grid-cols-1 md:grid-cols-2 gap-5 text-xs">
                  {/* A. Basic Information */}
                  <div className="border border-[#E2E8F0] rounded-lg p-4 bg-[#F8FAFC]/50 space-y-2">
                    <h4 className="text-xs font-bold text-[#14243A] uppercase tracking-wider flex items-center gap-2 pb-2 border-b border-[#E2E8F0]">
                      <UserRound className="w-4 h-4 text-[#3676B8]" />
                      <span>{tr('A. Basic Information')}</span>
                    </h4>
                    <div className="flex items-center justify-between py-1.5 border-b border-[#F1F5F9]">
                      <span className="text-[#758195]">{tr('Customer Name')}</span>
                      <span className="font-semibold text-[#182230]">{c.full_name}</span>
                    </div>
                    <div className="flex items-center justify-between py-1.5 border-b border-[#F1F5F9]">
                      <span className="text-[#758195] inline-flex items-center gap-1">
                        <Fingerprint className="w-3.5 h-3.5" />
                        <span>{tr('Customer ID')}</span>
                      </span>
                      <span className="font-semibold text-[#14243A]">{c.customer_code}</span>
                    </div>
                    <div className="flex items-center justify-between py-1.5 border-b border-[#F1F5F9]">
                      <span className="text-[#758195] inline-flex items-center gap-1">
                        <CalendarDays className="w-3.5 h-3.5" />
                        <span>{tr('Date of Birth')}</span>
                      </span>
                      <span className="text-[#182230]">
                        {c.date_of_birth ? formatDateDDMMYYYY(c.date_of_birth) : tr('Not Provided')}
                      </span>
                    </div>
                    <div className="flex items-center justify-between py-1.5 border-b border-[#F1F5F9]">
                      <span className="text-[#758195]">{tr('Gender')}</span>
                      <span className="text-[#182230]">{displayOrNotProvided(c.gender)}</span>
                    </div>
                    <div className="flex items-center justify-between py-1.5 border-b border-[#F1F5F9]">
                      <span className="text-[#758195]">{tr("Father's / Husband's Name")}</span>
                      <span className="text-[#182230]">{displayOrNotProvided(c.father_husband_name)}</span>
                    </div>
                    <div className="flex items-center justify-between py-1.5">
                      <span className="text-[#758195]">{tr('Registration Date')}</span>
                      <span className="text-[#182230]">{formatDateDDMMYYYY(c.registration_date)}</span>
                    </div>
                  </div>

                  {/* B. Contact Information */}
                  <div className="border border-[#E2E8F0] rounded-lg p-4 bg-[#F8FAFC]/50 space-y-2">
                    <h4 className="text-xs font-bold text-[#14243A] uppercase tracking-wider flex items-center gap-2 pb-2 border-b border-[#E2E8F0]">
                      <Phone className="w-4 h-4 text-[#16865C]" />
                      <span>{tr('B. Contact Information')}</span>
                    </h4>
                    <div className="flex items-center justify-between gap-2 py-1.5 border-b border-[#F1F5F9]">
                      <span className="text-[#758195]">{tr('Primary Mobile')}</span>
                      <div className="flex items-center gap-2">
                        {isDemoContactMobile(c.mobile) ? (
                          <span className="font-semibold text-[#475569] tabular-nums">{c.mobile}</span>
                        ) : (
                          <>
                            <a
                              href={formatTelHref(c.mobile)}
                              className="font-semibold text-[#14243A] hover:text-[#3676B8] hover:underline tabular-nums"
                            >
                              {c.mobile}
                            </a>
                            <a
                              href={formatTelHref(c.mobile)}
                              title={c.mobile || undefined}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#16865C]/12 text-[#106344] hover:bg-[#16865C] hover:text-white font-semibold transition-colors"
                            >
                              <Phone className="w-3 h-3" />
                              <span>{tr('Call')}</span>
                            </a>
                          </>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center justify-between gap-2 py-1.5 border-b border-[#F1F5F9]">
                      <span className="text-[#758195]">{tr('Alternate Mobile')}</span>
                      {c.alternate_mobile ? (
                        <div className="flex items-center gap-2">
                          <a
                            href={formatTelHref(c.alternate_mobile)}
                            className="font-semibold text-[#14243A] hover:text-[#3676B8] hover:underline tabular-nums"
                          >
                            {c.alternate_mobile}
                          </a>
                          <a
                            href={formatTelHref(c.alternate_mobile)}
                            title={`${tr('Call Customer')}: ${c.alternate_mobile}`}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[#16865C]/12 text-[#106344] hover:bg-[#16865C] hover:text-white font-semibold transition-colors"
                          >
                            <Phone className="w-3 h-3" />
                            <span>{tr('Call')}</span>
                          </a>
                        </div>
                      ) : (
                        <span className="text-[#758195]">{tr('Not Provided')}</span>
                      )}
                    </div>
                    <div className="flex items-center justify-between gap-2 py-1.5 border-b border-[#F1F5F9]">
                      <span className="text-[#758195] inline-flex items-center gap-1">
                        <Mail className="w-3.5 h-3.5" />
                        <span>{tr('Email Address')}</span>
                      </span>
                      <span className="text-[#182230]">{displayOrNotProvided(c.email)}</span>
                    </div>
                    <div className="flex items-center justify-between py-1.5">
                      <span className="text-[#758195]">{tr('Customer Status')}</span>
                      <span>{statusBadge(c.status)}</span>
                    </div>
                  </div>

                  {/* C. Address Information */}
                  <div className="md:col-span-2 border border-[#E2E8F0] rounded-lg p-4 bg-[#F8FAFC]/50 space-y-2">
                    <h4 className="text-xs font-bold text-[#14243A] uppercase tracking-wider flex items-center gap-2 pb-2 border-b border-[#E2E8F0]">
                      <MapPin className="w-4 h-4 text-[#3676B8]" />
                      <span>{tr('C. Address Information')}</span>
                    </h4>
                    <div className="py-1.5 border-b border-[#F1F5F9] flex flex-col sm:flex-row sm:justify-between gap-1">
                      <span className="text-[#758195]">{tr('Full Address')}</span>
                      <span className="text-[#182230] font-medium sm:text-right">
                        {displayOrNotProvided(c.address)}
                      </span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 pt-1">
                      <div>
                        <div className="text-[#758195]">{tr('City')}</div>
                        <div className="font-medium text-[#182230] mt-0.5">{displayOrNotProvided(c.city)}</div>
                      </div>
                      <div>
                        <div className="text-[#758195]">{tr('District')}</div>
                        <div className="font-medium text-[#182230] mt-0.5">{displayOrNotProvided(c.district)}</div>
                      </div>
                      <div>
                        <div className="text-[#758195]">{tr('State')}</div>
                        <div className="font-medium text-[#182230] mt-0.5">{displayOrNotProvided(c.state)}</div>
                      </div>
                      <div>
                        <div className="text-[#758195]">{tr('PIN Code')}</div>
                        <div className="font-medium text-[#182230] mt-0.5">{displayOrNotProvided(c.pin_code)}</div>
                      </div>
                    </div>
                    {c.notes && (
                      <div className="pt-2 border-t border-[#E2E8F0] flex flex-col sm:flex-row sm:justify-between gap-1">
                        <span className="text-[#758195]">{tr('Notes')}</span>
                        <span className="text-[#475569]">{c.notes}</span>
                      </div>
                    )}
                  </div>
                </div>
              </Card>
            )}

            {/* ========================================================= */}
            {/* SECTION 3: KYC DOCUMENTS                                  */}
            {/* ========================================================= */}
            {profileSection === 'kyc' && (
              <Card
                title={tr('KYC Documents')}
                subtitle={tr('Aadhaar Card, Gas Cylinder Bill, and PAN Card are optional')}
                action={<ShieldCheck className="w-4 h-4 text-[#3676B8]" />}
              >
                <CustomerKycSection
                  customerId={c.id}
                  onStatusChanged={() => {
                    void loadProfile(c.id);
                    void loadCustomers();
                  }}
                />
              </Card>
            )}

            {/* ========================================================= */}
            {/* SECTION 4: CHIT GROUPS                                    */}
            {/* ========================================================= */}
            {profileSection === 'groups' && (
              <Card
                title={tr('Associated Chit Groups')}
                subtitle={tr('Fixed Chit and Bid Chit memberships')}
                action={
                  <div className="flex flex-wrap items-center gap-2">
                    {onNavigateToFixed && (
                      <Button
                        size="sm"
                        variant="secondary"
                        icon={<CalendarDays className="w-3.5 h-3.5" />}
                        onClick={onNavigateToFixed}
                      >
                        {tr('Fixed Chit')}
                      </Button>
                    )}
                    {onNavigateToBid && (
                      <Button
                        size="sm"
                        variant="secondary"
                        icon={<Gavel className="w-3.5 h-3.5" />}
                        onClick={onNavigateToBid}
                      >
                        {tr('Bid Chit')}
                      </Button>
                    )}
                  </div>
                }
              >
                {!hasAnyGroup ? (
                  <div className="py-10 text-center space-y-2">
                    <UsersRound className="w-8 h-8 text-[#94A3B8] mx-auto" />
                    <p className="text-sm font-medium text-[#475569]">
                      {tr('This customer has not joined any chit groups yet.')}
                    </p>
                  </div>
                ) : (
                  <div className="space-y-6">
                    {/* A. Fixed Chit Groups */}
                    <div>
                      <h4 className="text-xs font-bold uppercase tracking-wider text-[#14243A] mb-2.5 flex items-center gap-2">
                        <CalendarDays className="w-4 h-4 text-[#14243A]" />
                        <span>
                          {tr('A. Fixed Chit Groups')} ({profile.fixedMemberships.length})
                        </span>
                      </h4>
                      {profile.fixedMemberships.length === 0 ? (
                        <p className="text-xs text-[#758195]">
                          {tr('No Fixed Chit groups associated.')}
                        </p>
                      ) : (
                        <div className="border border-[#E2E8F0] rounded-lg overflow-hidden">
                          <div className="overflow-x-auto">
                            <table className="w-full text-xs text-left">
                              <thead className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[#475569]">
                                <tr>
                                  <th className="px-3 py-2.5">{tr('Group Name & ID')}</th>
                                  <th className="px-3 py-2.5 text-right">{tr('Chit Value')}</th>
                                  <th className="px-3 py-2.5 text-right">{tr('Monthly Installment')}</th>
                                  <th className="px-3 py-2.5">{tr('Member #')}</th>
                                  <th className="px-3 py-2.5">{tr('Joined Date')}</th>
                                  <th className="px-3 py-2.5">{tr('Group Status')}</th>
                                  <th className="px-3 py-2.5">{tr('Payment Status')}</th>
                                  <th className="px-3 py-2.5 text-right">{tr('Action')}</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-[#E2E8F0]">
                                {pagedFixedMemberships.map((fm) => (
                                  <tr key={fm.id} className="hover:bg-[#F8FAFC]">
                                    <td className="px-3 py-2.5">
                                      <div className="font-semibold text-[#182230]">
                                        {formatSharedGroupName(fm.group_name, fm.is_shared)}
                                      </div>
                                      <div className="text-[11px] text-[#758195]">
                                        {fm.group_code} · Series {fm.series_code}
                                      </div>
                                      {fm.is_shared && (
                                        <div className="text-[11px] font-semibold text-indigo-700 mt-0.5">
                                          {tr('Your Share')}: {fm.share_pct ?? 50}%
                                          {fm.partner_name ? ` · ${tr('Co-Holder')}: ${fm.partner_name}` : ''}
                                        </div>
                                      )}
                                      {fm.slot_holder_name && fm.slot_holder_name !== c.full_name && (
                                        <div className="text-[11px] font-semibold text-blue-700 mt-0.5">
                                          {fm.slot_holder_name}
                                        </div>
                                      )}
                                    </td>
                                    <td className="px-3 py-2.5 text-right font-semibold">
                                      <CurrencyText paise={fm.chit_value_paise} />
                                    </td>
                                    <td className="px-3 py-2.5 text-right tabular-nums">
                                      {fm.min_installment_paise === fm.max_installment_paise ? (
                                        <CurrencyText paise={fm.min_installment_paise || fm.source_installment_paise || 0} />
                                      ) : (
                                        <span>
                                          <CurrencyText paise={fm.min_installment_paise} /> –{' '}
                                          <CurrencyText paise={fm.max_installment_paise} />
                                        </span>
                                      )}
                                    </td>
                                    <td className="px-3 py-2.5">
                                      <div className="font-semibold">{fm.membership_code}</div>
                                      <div className="text-[11px] text-[#758195]">
                                        {fm.withdrawal_month ? 'M' + fm.withdrawal_month : ''}
                                      </div>
                                    </td>
                                    <td className="px-3 py-2.5 tabular-nums">
                                      {formatDateDDMMYYYY(fm.joined_date || fm.registration_date)}
                                    </td>
                                    <td className="px-3 py-2.5">
                                      {statusBadge(fm.group_status || fm.membership_status)}
                                    </td>
                                    <td className="px-3 py-2.5">
                                      {statusBadge(fm.current_payment_status)}
                                    </td>
                                    <td className="px-3 py-2.5 text-right">
                                      {onNavigateToFixed && (
                                        <Button
                                          size="sm"
                                          variant="ghost"
                                          icon={<ExternalLink className="w-3.5 h-3.5" />}
                                          onClick={onNavigateToFixed}
                                        >
                                          {tr('View Group Details')}
                                        </Button>
                                      )}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                          {fixedTotalPages > 1 && (
                            <div className="px-3 py-2 bg-[#F8FAFC] border-t border-[#E2E8F0] flex items-center justify-between text-xs text-[#758195]">
                              <span>
                                {tr('Page')} {safeFixedPage} / {fixedTotalPages}
                              </span>
                              <div className="flex items-center gap-1">
                                <button
                                  type="button"
                                  disabled={safeFixedPage === 1}
                                  onClick={() => setFixedGroupPage((p) => Math.max(1, p - 1))}
                                  className="p-1.5 rounded border border-[#CBD5E1] bg-white disabled:opacity-40 cursor-pointer"
                                >
                                  <ChevronLeft className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  disabled={safeFixedPage === fixedTotalPages}
                                  onClick={() =>
                                    setFixedGroupPage((p) => Math.min(fixedTotalPages, p + 1))
                                  }
                                  className="p-1.5 rounded border border-[#CBD5E1] bg-white disabled:opacity-40 cursor-pointer"
                                >
                                  <ChevronRight className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </div>

                    {/* B. Bid Chit Groups */}
                    <div>
                      <h4 className="text-xs font-bold uppercase tracking-wider text-[#14243A] mb-2.5 flex items-center gap-2">
                        <Gavel className="w-4 h-4 text-[#3676B8]" />
                        <span>
                          {tr('B. Bid Chit Groups')} ({profile.bidMemberships.length})
                        </span>
                      </h4>
                      {profile.bidMemberships.length === 0 ? (
                        <p className="text-xs text-[#758195]">{tr('No Bid Chit groups associated.')}</p>
                      ) : (
                        <div className="border border-[#E2E8F0] rounded-lg overflow-hidden">
                          <div className="overflow-x-auto">
                            <table className="w-full text-xs text-left">
                              <thead className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[#475569]">
                                <tr>
                                  <th className="px-3 py-2.5">{tr('Group Name & ID')}</th>
                                  <th className="px-3 py-2.5 text-right">{tr('Chit Value')}</th>
                                  <th className="px-3 py-2.5 text-right">{tr('Monthly Installment')}</th>
                                  <th className="px-3 py-2.5">{tr('Member #')}</th>
                                  <th className="px-3 py-2.5">{tr('Joined Date')}</th>
                                  <th className="px-3 py-2.5">{tr('Group Status')}</th>
                                  <th className="px-3 py-2.5">{tr('Payment Status')}</th>
                                  <th className="px-3 py-2.5 text-right">{tr('Action')}</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-[#E2E8F0]">
                                {pagedBidMemberships.map((bm) => (
                                  <tr key={bm.id} className="hover:bg-[#F8FAFC]">
                                    <td className="px-3 py-2.5">
                                      <div className="font-semibold text-[#182230]">
                                        {formatSharedGroupName(bm.group_name, bm.is_shared)}
                                      </div>
                                      <div className="text-[11px] text-[#758195]">
                                        {bm.group_code} · {bm.scheme_name}
                                      </div>
                                      {bm.is_shared && (
                                        <div className="text-[11px] font-semibold text-indigo-700 mt-0.5">
                                          {tr('Your Share')}: {bm.share_pct ?? 50}%
                                          {bm.partner_name ? ` · ${tr('Co-Holder')}: ${bm.partner_name}` : ''}
                                        </div>
                                      )}
                                      {bm.slot_holder_name && bm.slot_holder_name !== c.full_name && (
                                        <div className="text-[11px] font-semibold text-blue-700 mt-0.5">
                                          {bm.slot_holder_name}
                                        </div>
                                      )}
                                    </td>
                                    <td className="px-3 py-2.5 text-right font-semibold">
                                      <CurrencyText paise={bm.chit_value_paise} />
                                    </td>
                                    <td className="px-3 py-2.5 text-right tabular-nums">
                                      <CurrencyText
                                        paise={bm.latest_installment_paise || bm.base_installment_paise}
                                      />
                                    </td>
                                    <td className="px-3 py-2.5">
                                      <div className="font-semibold">{bm.membership_code}</div>
                                      <div className="text-[11px] text-[#758195]">
                                        {tr('Slot')} #{bm.slot_number}
                                        {bm.has_won ? ` · ${tr('Won M')}${bm.won_month}` : ''}
                                      </div>
                                    </td>
                                    <td className="px-3 py-2.5 tabular-nums">{formatDateDDMMYYYY(bm.joined_date)}</td>
                                    <td className="px-3 py-2.5">
                                      {statusBadge(bm.group_status || bm.status)}
                                    </td>
                                    <td className="px-3 py-2.5">
                                      {statusBadge(bm.current_payment_status)}
                                    </td>
                                    <td className="px-3 py-2.5 text-right">
                                      {onNavigateToBid && (
                                        <Button
                                          size="sm"
                                          variant="ghost"
                                          icon={<ExternalLink className="w-3.5 h-3.5" />}
                                          onClick={onNavigateToBid}
                                        >
                                          {tr('View Group Details')}
                                        </Button>
                                      )}
                                    </td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                          {bidTotalPages > 1 && (
                            <div className="px-3 py-2 bg-[#F8FAFC] border-t border-[#E2E8F0] flex items-center justify-between text-xs text-[#758195]">
                              <span>
                                {tr('Page')} {safeBidPage} / {bidTotalPages}
                              </span>
                              <div className="flex items-center gap-1">
                                <button
                                  type="button"
                                  disabled={safeBidPage === 1}
                                  onClick={() => setBidGroupPage((p) => Math.max(1, p - 1))}
                                  className="p-1.5 rounded border border-[#CBD5E1] bg-white disabled:opacity-40 cursor-pointer"
                                >
                                  <ChevronLeft className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  disabled={safeBidPage === bidTotalPages}
                                  onClick={() =>
                                    setBidGroupPage((p) => Math.min(bidTotalPages, p + 1))
                                  }
                                  className="p-1.5 rounded border border-[#CBD5E1] bg-white disabled:opacity-40 cursor-pointer"
                                >
                                  <ChevronRight className="w-3.5 h-3.5" />
                                </button>
                              </div>
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                )}
              </Card>
            )}

            {/* ========================================================= */}
            {/* SECTION 5: PAYMENT HISTORY                                */}
            {/* ========================================================= */}
            {profileSection === 'payments' && (
              <div className="space-y-4">
                <CustomerMonthlyPayments
                  key={c.id}
                  customer={c}
                  contact={profile.billing}
                  payments={profile.payments}
                  canDownload={hasPermission('receipts.view')}
                  canRecordPayment={hasPermission('payments.record')}
                  onPaymentRecorded={() => {
                    void loadProfile(c.id);
                  }}
                  memberships={[
                    ...profile.fixedMemberships.map(m => ({ ...m, category: 'FIXED' as const })),
                    ...profile.bidMemberships.map(m => ({ ...m, category: 'BID' as const })),
                  ]}
                  schedule={(profile.installmentSchedule ?? []).map(d => ({
                    ...d,
                    membership_code: (d.chit_category === 'FIXED' ? profile.fixedMemberships : profile.bidMemberships)
                      .find(m => m.id === d.membership_id)?.membership_code ?? '#' + d.membership_id,
                  }))}
                />
                <details open className="space-y-4">
                  <summary className="cursor-pointer text-sm font-semibold text-blue-900 py-2">{tr('Payment History')} · {tr('All months')}</summary>
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                  <Card>
                    <div className="flex items-center gap-3">
                      <div className="w-8 h-8 rounded-lg bg-[#16865C]/10 text-[#16865C] flex items-center justify-center shrink-0">
                        <Wallet className="w-4 h-4" />
                      </div>
                      <div>
                        <div className="text-[11px] text-[#758195]">{tr('Total Paid')}</div>
                        <div className="text-sm font-bold text-[#16865C]">
                          <CurrencyText paise={fin.totalPaidPaise} />
                        </div>
                      </div>
                    </div>
                  </Card>

                  <Card>
                    <div className="flex items-center gap-3">
                      <div className="w-8 h-8 rounded-lg bg-[#D94B4B]/10 text-[#D94B4B] flex items-center justify-center shrink-0">
                        <Clock className="w-4 h-4" />
                      </div>
                      <div>
                        <div className="text-[11px] text-[#758195]">{tr('Total Pending')}</div>
                        <div className="text-sm font-bold text-[#D94B4B]">
                          <CurrencyText paise={fin.totalPendingPaise} />
                        </div>
                      </div>
                    </div>
                  </Card>

                  <Card>
                    <div className="flex items-center gap-3">
                      <div className="w-8 h-8 rounded-lg bg-[#3676B8]/10 text-[#3676B8] flex items-center justify-center shrink-0">
                        <CheckCircle2 className="w-4 h-4" />
                      </div>
                      <div>
                        <div className="text-[11px] text-[#758195]">{tr('Paid Installments')}</div>
                        <div className="text-sm font-bold text-[#14243A]">
                          {fin.paidInstallmentsCount}
                        </div>
                      </div>
                    </div>
                  </Card>

                  <Card>
                    <div className="flex items-center gap-3">
                      <div className="w-8 h-8 rounded-lg bg-[#D99A28]/12 text-[#805500] flex items-center justify-center shrink-0">
                        <CalendarDays className="w-4 h-4" />
                      </div>
                      <div>
                        <div className="text-[11px] text-[#758195]">{tr('Pending Installments')}</div>
                        <div className="text-sm font-bold text-[#14243A]">
                          {fin.pendingInstallmentsCount}
                        </div>
                      </div>
                    </div>
                  </Card>
                </div>

                <Card
                  title={tr('Payment History')}
                  subtitle={tr('Installment transactions and pending dues across chit groups')}
                  action={
                    hasPermission('reports.export') && (
                      <Button
                        size="sm"
                        variant="secondary"
                        icon={<FileSpreadsheet className="w-3.5 h-3.5" />}
                        onClick={() => {
                          downloadCsv(
                            [
                              'Date',
                              'Chit Group',
                              'Chit Type',
                              'Installment',
                              'Amount Due (INR)',
                              'Amount Paid (INR)',
                              'Status',
                              'Receipt #',
                              'Method',
                            ],
                            filteredPaymentRows.map((r) => [
                              formatDateDDMMYYYY(r.date),
                              r.groupName,
                              r.chitCategory,
                              `Month ${r.monthNumber}`,
                              (r.amountDuePaise / 100).toFixed(2),
                              (r.amountPaidPaise / 100).toFixed(2),
                              r.displayStatus,
                              r.receiptNumber,
                              r.paymentMethod,
                            ]),
                            `${c.customer_code}_payment_history`,
                          );
                        }}
                      >
                        {tr('Export CSV')}
                      </Button>
                    )
                  }
                >
                  <div className="space-y-4">
                    {receiptActionError && (
                      <ErrorBanner message={receiptActionError} onRetry={() => setReceiptActionError(null)} />
                    )}
                    {/* Simple Status Pills + Search + Date + Group Filters */}
                    <div className="p-3 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] space-y-3">

                      <div className="flex flex-wrap items-end gap-2.5">
                        <div className="relative flex-1 min-w-[180px]">
                          <Search className="w-3.5 h-3.5 text-[#758195] absolute left-2.5 top-1/2 -translate-y-1/2" />
                          <input
                            type="text"
                            value={paySearch}
                            onChange={(e) => setPaySearch(e.target.value)}
                            placeholder={tr('Search group, receipt #, or month...')}
                            className="w-full pl-8 pr-3 py-1.5 text-xs bg-white border border-[#CBD5E1] rounded-md text-[#182230]"
                          />
                        </div>

                        <select
                          aria-label={tr('Filter by Chit Group')}
                          value={payGroupFilter}
                          onChange={(e) => setPayGroupFilter(e.target.value)}
                          className="px-2.5 py-1.5 text-xs bg-white border border-[#CBD5E1] rounded-md text-[#182230]"
                        >
                          <option value="ALL">{tr('All Chit Groups')}</option>
                          {customerGroupFilterOptions.map((opt) => (
                            <option key={opt.key} value={opt.key}>
                              {opt.label}
                            </option>
                          ))}
                        </select>

                        <input
                          type="date"
                          aria-label={tr('From Date')}
                          value={payDateFrom}
                          onChange={(e) => setPayDateFrom(e.target.value)}
                          className="px-2.5 py-1.5 text-xs bg-white border border-[#CBD5E1] rounded-md text-[#182230]"
                        />

                        <input
                          type="date"
                          aria-label={tr('To Date')}
                          value={payDateTo}
                          onChange={(e) => setPayDateTo(e.target.value)}
                          className="px-2.5 py-1.5 text-xs bg-white border border-[#CBD5E1] rounded-md text-[#182230]"
                        />

                        {(paySearch.trim() ||
                          payGroupFilter !== 'ALL' ||
                          payDateFrom ||
                          payDateTo) && (
                          <Button
                            size="sm"
                            variant="ghost"
                            icon={<RotateCcw className="w-3.5 h-3.5" />}
                            onClick={() => {
                              setPaySearch('');
                              setPayGroupFilter('ALL');
                              setPayDateFrom('');
                              setPayDateTo('');
                            }}
                          >
                            {tr('Reset')}
                          </Button>
                        )}
                      </div>
                    </div>

                    <DataTable
                      rows={filteredPaymentRows}
                      keyExtractor={(r) => r.rowKey}
                      pageSize={8}
                      columns={[
                        {
                          key: 'date',
                          header: tr('Date'),
                          sortValue: (r) => r.date,
                          render: (r) => <span className="tabular-nums">{formatDateDDMMYYYY(r.date)}</span>,
                        },
                        {
                          key: 'group',
                          header: tr('Chit Group'),
                          render: (r) => (
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-medium text-[#182230]">
                                {formatSharedGroupName(r.groupName, r.isShared)}
                              </span>
                              <Badge tone={r.chitCategory === 'FIXED' ? 'navy' : 'info'}>
                                {r.chitCategory === 'FIXED' ? 'Fixed' : 'Bid'}
                              </Badge>
                              {r.isShared && r.sharePct != null && (
                                <Badge tone="neutral">{r.sharePct}%</Badge>
                              )}
                            </div>
                          ),
                        },
                        {
                          key: 'inst',
                          header: tr('Installment'),
                          sortValue: (r) => r.monthNumber,
                          render: (r) => `${tr('Month')} ${r.monthNumber}`,
                        },
                        {
                          key: 'amount',
                          header: tr('Amount'),
                          align: 'right',
                          render: (r) => (
                            <div className="text-right">
                              <CurrencyText
                                paise={r.filterBucket === 'PAID' ? r.amountPaidPaise : r.amountDuePaise}
                                className={
                                  r.filterBucket === 'PAID'
                                    ? 'font-semibold text-[#16865C]'
                                    : 'font-semibold text-[#182230]'
                                }
                              />
                              {r.filterBucket !== 'PAID' && r.amountPaidPaise > 0 && (
                                <div className="text-[10px] text-[#758195]">
                                  {tr('Paid')}: {formatINR(r.amountPaidPaise)}
                                </div>
                              )}
                            </div>
                          ),
                        },
                        {
                          key: 'status',
                          header: tr('Status'),
                          render: (r) => r.rowKey.startsWith('due-')
                            ? <PaymentLabel status={installmentStatus(r.amountDuePaise - r.amountPaidPaise, r.amountPaidPaise)}
                                balance={r.amountDuePaise - r.amountPaidPaise}/>
                            : statusBadge(r.displayStatus),
                        },
                        {
                          key: 'receipt',
                          header: tr('Receipt'),
                          render: (r) => (
                            <div className="flex flex-col gap-1.5" title={r.transactionRef !== '—' ? `Ref: ${r.transactionRef}` : undefined}>
                              <div>
                                <span className="font-mono text-xs">{r.receiptNumber}</span>
                                {r.paymentMethod !== '—' && (
                                  <div className="text-[10px] text-[#758195]">{r.paymentMethod}</div>
                                )}
                              </div>
                              {r.receiptId && hasPermission('receipts.view') && (
                                <WhatsAppShareButton
                                  compact
                                  result={buildPaymentReceiptWhatsAppLink({
                                    customerName: c.full_name,
                                    customerMobile: c.mobile,
                                    amountPaise: r.amountPaidPaise,
                                    paymentDate: r.date,
                                    receiptNumber: r.receiptNumber !== '—' ? r.receiptNumber : null,
                                    groupName: formatSharedGroupName(r.groupName, r.isShared),
                                    monthNumber: r.monthNumber,
                                    transactionRef: r.transactionRef !== '—' ? r.transactionRef : null,
                                  })}
                                  onError={(msg) => setReceiptActionError(msg)}
                                  onSuccess={() => setReceiptActionError(null)}
                                />
                              )}
                            </div>
                          ),
                        },
                      ]}
                      emptyTitle={
                        paymentLedgerRows.length === 0
                          ? tr('No payment records available.')
                          : tr('No payment records match your filters.')
                      }
                    />
                  </div>
                </Card>
                </details>
              </div>
            )}
          </>
        )}
      </div>
    );
  };

  // =========================================================
  // SIMPLIFIED CUSTOMER LISTING VIEW
  // =========================================================
  const renderListingView = () => (
    <div className="space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <p className="text-xs text-[#758195]">
            {tr('Click any customer to view complete personal details, KYC, chit groups, and payment history.')}
          </p>
        </div>
        {hasPermission('customers.manage') && (
          <Button icon={<Plus className="w-4 h-4" />} onClick={openCreateModal}>
            {tr('Enroll Customer')}
          </Button>
        )}
      </div>

      {bannerSuccess && (
        <div className="p-3 rounded-lg bg-[#16865C]/10 border border-[#16865C]/25 text-xs text-[#106344] font-medium flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{bannerSuccess}</span>
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        <Button variant={enrolledOnly ? 'secondary' : 'primary'} aria-pressed={!enrolledOnly}
          onClick={() => setEnrolledOnly(false)}>{tr('All Customers')}</Button>
        <Button variant={enrolledOnly ? 'primary' : 'secondary'} aria-pressed={enrolledOnly}
          onClick={() => setEnrolledOnly(true)}>{tr('Enrolled Customers')}</Button>
      </div>
      <DataTable
        rows={enrolledOnly ? customers.filter(c => c.active_memberships > 0 || c.associated_groups?.length) : customers}
        columns={columns}
        keyExtractor={(r) => r.id}
        loading={loading}
        error={error}
        onRetry={loadCustomers}
        searchValue={search}
        onSearchChange={setSearch}
        searchPlaceholder={tr('Search by name, mobile, or customer ID...')}
        onRowClick={(r) => setSelectedId(r.id)}
        filterSlot={
          <div className="grid grid-cols-1 sm:flex sm:flex-wrap items-center gap-2 w-full sm:w-auto">
            <select
              aria-label={tr('Filter by Fixed Chit')}
              value={fixedChitFilter}
              onChange={(e) => setFixedChitFilter(e.target.value)}
              className="w-full sm:w-auto min-h-10 sm:min-h-9 px-2.5 py-1.5 text-xs bg-white border border-[#CBD5E1] rounded-md text-[#182230]"
            >
              <option value="ALL">{tr('Fixed Chit: All')}</option>
              <option value="YES">{tr('In Fixed Chit')}</option>
              <option value="NO">{tr('Not in Fixed Chit')}</option>
            </select>

            <select
              aria-label={tr('Filter by Bid Chit')}
              value={bidChitFilter}
              onChange={(e) => setBidChitFilter(e.target.value)}
              className="w-full sm:w-auto min-h-10 sm:min-h-9 px-2.5 py-1.5 text-xs bg-white border border-[#CBD5E1] rounded-md text-[#182230]"
            >
              <option value="ALL">{tr('Bid Chit: All')}</option>
              <option value="YES">{tr('In Bid Chit')}</option>
              <option value="NO">{tr('Not in Bid Chit')}</option>
            </select>

            <select
              aria-label={tr('Filter by Chit Group')}
              value={chitGroupFilter}
              onChange={(e) => setChitGroupFilter(e.target.value)}
              className="w-full sm:w-auto min-h-10 sm:min-h-9 px-2.5 py-1.5 text-xs bg-white border border-[#CBD5E1] rounded-md text-[#182230] sm:max-w-[200px]"
            >
              <option value="ALL">{tr('All Chit Groups')}</option>
              {filterOptions.fixedGroups.length > 0 && (
                <optgroup label={tr('Fixed Chit Groups')}>
                  {filterOptions.fixedGroups.map((g) => (
                    <option key={`FIXED:${g.id}`} value={`FIXED:${g.id}`}>
                      {g.group_name} ({g.group_code})
                    </option>
                  ))}
                </optgroup>
              )}
              {filterOptions.bidGroups.length > 0 && (
                <optgroup label={tr('Bid Chit Groups')}>
                  {filterOptions.bidGroups.map((g) => (
                    <option key={`BID:${g.id}`} value={`BID:${g.id}`}>
                      {g.group_name} ({g.group_code})
                    </option>
                  ))}
                </optgroup>
              )}
            </select>

            <select
              aria-label={tr('Filter by KYC Status')}
              value={kycFilter}
              onChange={(e) => setKycFilter(e.target.value)}
              className="w-full sm:w-auto min-h-10 sm:min-h-9 px-2.5 py-1.5 text-xs bg-white border border-[#CBD5E1] rounded-md text-[#182230]"
            >
              <option value="ALL">{tr('All KYC Statuses')}</option>
              <option value="NOT_SUBMITTED">{tr('Not Submitted')}</option>
              <option value="PENDING_VERIFICATION">{tr('Pending Verification')}</option>
              <option value="VERIFIED">{tr('Verified')}</option>
              <option value="REJECTED">{tr('Rejected')}</option>
            </select>

            <select
              aria-label={tr('Filter by Customer Status')}
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="w-full sm:w-auto min-h-10 sm:min-h-9 px-2.5 py-1.5 text-xs bg-white border border-[#CBD5E1] rounded-md text-[#182230]"
            >
              <option value="ALL">{tr('All Statuses')}</option>
              <option value="ACTIVE">{tr('Active')}</option>
              <option value="INACTIVE">{tr('Inactive')}</option>
              <option value="CLOSED">{tr('Closed')}</option>
              <option value="BLACKLISTED">{tr('Blacklisted')}</option>
            </select>

            {hasActiveListingFilters && (
              <Button
                size="sm"
                variant="ghost"
                icon={<RotateCcw className="w-3.5 h-3.5" />}
                onClick={resetListingFilters}
              >
                {tr('Reset Filters')}
              </Button>
            )}
          </div>
        }
        emptyTitle={
          hasActiveListingFilters ? tr('No matching customers found') : tr('No customers registered')
        }
        emptyDescription={
          hasActiveListingFilters
            ? tr('Try clearing or adjusting your search and filter criteria.')
            : undefined
        }
      />
    </div>
  );

  return (
    <>
      {selectedId ? renderProfileView() : renderListingView()}

      {/* CREATE / EDIT CUSTOMER MODAL */}
      <Modal
        open={modalOpen}
        onClose={closeCustomerModal}
        title={
          editingCustomer
            ? `${tr('Edit Customer')} (${editingCustomer.customer_code})`
            : regStep === 'kyc'
              ? tr('Upload KYC Documents')
              : tr('Enroll Customer')
        }
        size={regStep === 'kyc' ? 'xl' : 'lg'}
      >
        {regStep === 'kyc' && newlyCreatedCustomerId ? (
          <div className="space-y-4">
            <div className="p-3 rounded-lg bg-[#16865C]/10 border border-[#16865C]/25 text-xs text-[#16865C] font-medium">
              {tr('Customer saved. Upload Aadhaar Card, Gas Cylinder Bill, or PAN Card (all optional) now or later from the customer profile.')}
            </div>
            <CustomerKycSection
              customerId={newlyCreatedCustomerId}
              compact
              onStatusChanged={() => void loadCustomers()}
            />
            <div className="flex flex-wrap justify-end gap-2.5 pt-2 border-t border-[#E2E8F0]">
              <Button
                variant="secondary"
                onClick={() => {
                  setModalOpen(false);
                  setSelectedId(newlyCreatedCustomerId);
                }}
              >
                {tr('View Profile')}
              </Button>
              <Button onClick={() => setModalOpen(false)}>{tr('Done')}</Button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSave} className="space-y-4">
            {formError && <ErrorBanner message={formError} />}

            {editHydrating && (
              <LoadingState label={tr('Loading saved customer details...')} />
            )}

            {editingCustomer && (
              <div className="p-2.5 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] flex items-center justify-between text-xs">
                <span className="text-[#758195]">{tr('Customer ID (Locked)')}</span>
                <Badge tone="navy">{editingCustomer.customer_code}</Badge>
              </div>
            )}

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <InputField
                label={tr('Full Name')}
                required
                value={form.fullName}
                onChange={(e) => setForm({ ...form, fullName: toUppercaseInput(e.target.value) })}
                placeholder={tr('e.g. Rajesh Kumar')}
              />
              <InputField
                label={tr("Father's / Husband's Name")}
                value={form.fatherHusbandName}
                onChange={(e) => setForm({ ...form, fatherHusbandName: toUppercaseInput(e.target.value) })}
                placeholder={tr('Optional')}
              />
              <InputField
                label={tr('Mobile Number')}
                required
                value={form.mobile}
                onChange={(e) => setForm({ ...form, mobile: e.target.value })}
                placeholder={tr('10-digit mobile number')}
              />
              <InputField
                label={tr('Alternate Mobile Number')}
                value={form.alternateMobile}
                onChange={(e) => setForm({ ...form, alternateMobile: e.target.value })}
                placeholder={tr('Optional 10-digit number')}
              />
              <InputField
                label={tr('Email Address')}
                type="email"
                value={form.email}
                onChange={(e) => setForm({ ...form, email: e.target.value })}
                placeholder="optional@email.com"
              />
              <InputField
                label={tr('Date of Birth')}
                type="date"
                value={form.dateOfBirth}
                onChange={(e) => setForm({ ...form, dateOfBirth: e.target.value })}
              />
              <SelectField
                label={tr('Gender')}
                value={form.gender.toUpperCase()}
                onChange={(e) => setForm({ ...form, gender: toUppercaseInput(e.target.value) })}
              >
                <option value="">{tr('Not Provided')}</option>
                <option value="MALE">{tr('Male')}</option>
                <option value="FEMALE">{tr('Female')}</option>
                <option value="OTHER">{tr('Other')}</option>
              </SelectField>
              <InputField
                label={tr('Registration Date')}
                type="date"
                required
                value={form.registrationDate}
                onChange={(e) => setForm({ ...form, registrationDate: e.target.value })}
              />
              <SelectField
                label={tr('Customer Status')}
                value={form.status}
                onChange={(e) => setForm({ ...form, status: e.target.value as CustomerStatus })}
              >
                <option value="ACTIVE">{tr('Active')}</option>
                <option value="INACTIVE">{tr('Inactive')}</option>
                <option value="CLOSED">{tr('Closed')}</option>
                <option value="BLACKLISTED">{tr('Blacklisted')}</option>
              </SelectField>
            </div>

            {!editingCustomer && (
              <div className="space-y-3 rounded-lg border border-[#CBD5E1] bg-[#F8FAFC] p-3.5">
                <div className="text-xs font-bold text-[#14243A]">
                  {tr('KYC Documents (Optional · Max 2 MB compressed)')}
                </div>

                {/* 1. Aadhaar Card (Optional) */}
                <div className="rounded-md border border-[#E2E8F0] bg-white p-3 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[#182230]">
                      {tr('Aadhaar Card Document')} <span className="font-normal text-[#758195]">({tr('Optional')})</span>
                    </span>
                    <input
                      ref={aadhaarFileInputRef}
                      type="file"
                      accept=".jpg,.jpeg,.png,.webp,.pdf,image/jpeg,image/png,image/webp,application/pdf"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) void handleSelectAadhaarFile(f);
                        if (aadhaarFileInputRef.current) aadhaarFileInputRef.current.value = '';
                      }}
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      loading={aadhaarBusy}
                      onClick={() => aadhaarFileInputRef.current?.click()}
                    >
                      {aadhaarUploadFile ? tr('Replace Aadhaar') : tr('Upload Aadhaar (Optional)')}
                    </Button>
                  </div>
                  {aadhaarUploadNote && <p className="text-[11px] text-[#16865C] font-medium">{aadhaarUploadNote}</p>}
                  <InputField
                    label={tr('Aadhaar Number (Optional · Auto-filled if readable)')}
                    value={aadhaarNumberInput}
                    onChange={(e) => setAadhaarNumberInput(e.target.value)}
                    placeholder={tr('12-digit Aadhaar number')}
                  />
                </div>

                {/* 2. House Gas Cylinder Bill (Optional + Address Auto-Fill) */}
                <div className="rounded-md border border-[#E2E8F0] bg-white p-3 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[#182230]">
                      {tr('House Gas Cylinder Bill')} <span className="font-normal text-[#758195]">({tr('Optional · Auto-fills address below')})</span>
                    </span>
                    <input
                      ref={billFileInputRef}
                      type="file"
                      accept=".jpg,.jpeg,.png,.webp,.pdf,image/jpeg,image/png,image/webp,application/pdf"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) void handleSelectGasBillFile(f);
                        if (billFileInputRef.current) billFileInputRef.current.value = '';
                      }}
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      loading={billFillBusy}
                      onClick={() => billFileInputRef.current?.click()}
                    >
                      {gasBillUploadFile ? tr('Replace Cylinder Bill') : tr('Upload Cylinder Bill (Optional)')}
                    </Button>
                  </div>
                  {gasBillCompressionNote && (
                    <p className="text-[11px] text-[#16865C] font-medium">{gasBillCompressionNote}</p>
                  )}
                  {billFillNotice && (
                    <p className={`text-[11px] ${billFillWarning ? 'text-amber-800 font-medium' : 'text-[#475569]'}`}>
                      {billFillNotice}
                    </p>
                  )}
                </div>

                {/* 3. PAN Card (Optional) */}
                <div className="rounded-md border border-[#E2E8F0] bg-white p-3 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[#182230]">
                      {tr('PAN Card')} <span className="font-normal text-[#758195]">({tr('Optional')})</span>
                    </span>
                    <input
                      ref={panFileInputRef}
                      type="file"
                      accept=".jpg,.jpeg,.png,.webp,.pdf,image/jpeg,image/png,image/webp,application/pdf"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) void handleSelectPanFile(f);
                        if (panFileInputRef.current) panFileInputRef.current.value = '';
                      }}
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="secondary"
                      loading={panBusy}
                      onClick={() => panFileInputRef.current?.click()}
                    >
                      {panUploadFile ? tr('Replace PAN') : tr('Upload PAN (Optional)')}
                    </Button>
                  </div>
                  {panUploadNote && <p className="text-[11px] text-[#16865C] font-medium">{panUploadNote}</p>}
                  <InputField
                    label={tr('PAN Number (Optional)')}
                    value={panNumberInput}
                    onChange={(e) => setPanNumberInput(e.target.value.toUpperCase())}
                    placeholder={tr('e.g. ABCDE1234F (optional)')}
                    maxLength={10}
                  />
                </div>
              </div>
            )}

            {editingCustomer && (
              <div className="p-3 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-semibold text-[#14243A]">
                    {tr('Auto-fill Address from Gas Cylinder Bill')}
                  </span>
                  <input
                    ref={billFileInputRef}
                    type="file"
                    accept=".jpg,.jpeg,.png,.webp,.pdf,image/jpeg,image/png,image/webp,application/pdf"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) void handleSelectGasBillFile(f);
                      if (billFileInputRef.current) billFileInputRef.current.value = '';
                    }}
                  />
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    loading={billFillBusy}
                    onClick={() => billFileInputRef.current?.click()}
                  >
                    {tr('Read Gas Cylinder Bill')}
                  </Button>
                </div>
                {billFillNotice && (
                  <p className={`text-[11px] ${billFillWarning ? 'text-amber-800' : 'text-[#475569]'}`}>
                    {billFillNotice}
                  </p>
                )}
              </div>
            )}

            <InputField
              label={tr('Residential Address')}
              required
              value={form.address}
              onChange={(e) => setForm({ ...form, address: toUppercaseInput(e.target.value) })}
              placeholder={tr('Door No, Street, Locality')}
            />

            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
              <InputField
                label={tr('City')}
                value={form.city}
                onChange={(e) => setForm({ ...form, city: toUppercaseInput(e.target.value) })}
                placeholder={tr('City / Town')}
              />
              <InputField
                label={tr('District')}
                value={form.district}
                onChange={(e) => setForm({ ...form, district: toUppercaseInput(e.target.value) })}
                placeholder={tr('District')}
              />
              <InputField
                label={tr('State')}
                value={form.state}
                onChange={(e) => setForm({ ...form, state: toUppercaseInput(e.target.value) })}
                placeholder={tr('State')}
              />
              <InputField
                label={tr('PIN Code')}
                value={form.pinCode}
                onChange={(e) => setForm({ ...form, pinCode: e.target.value })}
                placeholder={tr('6-digit PIN')}
                maxLength={6}
              />
            </div>

            <div>
              <label className="block text-sm font-semibold text-[#182230] mb-1.5">{tr('Notes')}</label>
              <textarea
                rows={2}
                value={form.notes}
                onChange={(e) => setForm({ ...form, notes: toUppercaseInput(e.target.value) })}
                className="w-full px-3 py-2 text-sm bg-white border border-[#CBD5E1] rounded-lg focus:outline-none focus:ring-2 focus:ring-[#3676B8]/25 focus:border-[#3676B8]"
                placeholder={tr('Optional reference notes')}
              />
            </div>

            <div className="flex flex-wrap justify-end gap-2.5 pt-2">
              <Button type="button" variant="secondary" onClick={closeCustomerModal}>
                {tr('Cancel')}
              </Button>
              {!editingCustomer && (
                <Button
                  type="button"
                  variant="secondary"
                  loading={saving}
                  onClick={() => void saveCustomerRecord(true)}
                >
                  {tr('Save & add KYC')}
                </Button>
              )}
              <Button type="submit" loading={saving} disabled={editHydrating} icon={<UserCheck className="w-4 h-4" />}>
                {editingCustomer ? tr('Save Changes') : tr('Save Customer')}
              </Button>
            </div>
          </form>
        )}
      </Modal>

      <Modal
        open={deleteOpen && Boolean(profile?.customer)}
        onClose={() => { if (!deleting) setDeleteOpen(false); }}
        title={tr('Delete Customer?')}
        subtitle={profile?.customer ? `${profile.customer.full_name} (${profile.customer.customer_code})` : undefined}
        size="sm"
      >
        <div className="space-y-4 text-xs">
          {deleteError && <ErrorBanner message={deleteError} />}
          <p className="text-[#475569]">
            {tr('Are you sure you want to delete [Customer Name]? This action cannot be undone.').replace(
              '[Customer Name]',
              profile?.customer?.full_name || '',
            )}
          </p>
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="secondary" disabled={deleting} onClick={() => setDeleteOpen(false)}>
              {tr('Cancel')}
            </Button>
            <Button
              type="button"
              variant="danger"
              loading={deleting}
              disabled={deleting}
              icon={<Trash2 className="w-3.5 h-3.5" />}
              onClick={async () => {
                if (!profile?.customer || deleting) return;
                setDeleting(true);
                setDeleteError(null);
                try {
                  await api.delete(`/api/customers/${profile.customer.id}`);
                  setDeleteOpen(false);
                  setSelectedId(null);
                  setProfile(null);
                  await loadCustomers();
                  setBannerSuccess(tr('Customer deleted successfully.'));
                } catch (err) {
                  setDeleteError(err instanceof Error ? err.message : tr('Unable to delete customer.'));
                } finally {
                  setDeleting(false);
                }
              }}
            >
              {tr('Delete Customer')}
            </Button>
          </div>
        </div>
      </Modal>
    </>
  );
}
