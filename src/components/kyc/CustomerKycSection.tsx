import { t as tr } from '@/lib/language';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  CircleMinus,
  Clock,
  CreditCard,
  Eye,
  FileText,
  Fingerprint,
  Flame,
  History,
  Image as ImageIcon,
  ShieldCheck,
  Trash2,
  UploadCloud,
} from 'lucide-react';
import { formatDateTimeDDMMYYYY } from '@shared/businessDate';
import { extractAddressFromGasBillFile, extractIdNumberFromKycFile } from '@/lib/gasBillExtractor';
import { compressDocumentToMaxBytes } from '@/lib/documentCompressor';
import { api, isApiPreviewMode } from '@/lib/api';
import {
  Badge,
  Button,
  ConfirmDialog,
  ErrorBanner,
  InputField,
  LoadingState,
  Modal,
  SelectField,
  type BadgeTone,
} from '@/components/ui/Primitives';
import { useAuth } from '@/context/AuthContext';
import type {
  CustomerKycStatus,
  KycDocumentCategory,
  KycIdentityMode,
  KycVerificationStatus,
  SimpleKycStatus,
} from '@shared/types';
import {
  KYC_ALLOWED_MIME_TYPES,
  KYC_MAX_FILE_SIZE_BYTES,
  type KycEvaluationResult,
} from '@shared/kycEngine';

export interface SimpleKycItemSummary {
  status: SimpleKycStatus;
  maskedNumber: string | null;
  rejectionReason: string | null;
  updatedAt: string | null;
  verifiedByName: string | null;
  documentAvailable: boolean;
  document: CustomerKycSummaryResponse['documents'][number] | null;
}

export interface CustomerKycSummaryResponse {
  customer: {
    id: number;
    customerCode: string;
    fullName: string;
    address?: string;
    pinCode?: string | null;
    kycStatus: CustomerKycStatus;
    identityMode: KycIdentityMode;
    alternativeIdType: string | null;
    consentGiven: boolean;
    consentAt: string | null;
  };
  aadhaar: SimpleKycItemSummary;
  gasBill?: SimpleKycItemSummary;
  pan: SimpleKycItemSummary;
  evaluation: KycEvaluationResult;
  categories: KycDocumentCategory[];
  documents: Array<{
    id: number;
    customer_id: number;
    document_type: string;
    file_name: string;
    file_type: string;
    file_size: number;
    upload_status: 'UPLOADED' | 'SUBMITTED' | 'REPLACED' | 'REMOVED';
    verification_status: KycVerificationStatus;
    rejection_reason: string | null;
    uploaded_at: string;
    verified_by_name: string | null;
    verified_at: string | null;
    version_number: number;
    masked_id_number: string | null;
    consent_recorded: number;
  }>;
  versionHistory: Array<{
    id: number;
    document_type: string;
    file_name: string;
    file_type: string;
    file_size: number;
    upload_status: string;
    verification_status: KycVerificationStatus;
    rejection_reason: string | null;
    uploaded_at: string;
    verified_at: string | null;
    version_number: number;
    is_current: number;
    verified_by_name: string | null;
  }>;
  auditLogs: Array<{
    id: number;
    customer_id: number;
    document_id: number | null;
    admin_username: string | null;
    admin_name: string | null;
    action: string;
    description: string;
    created_at: string;
  }>;
}

const SIMPLE_STATUS_LABELS: Record<string, string> = {
  NOT_SUBMITTED: 'Not Submitted',
  INCOMPLETE: 'Pending Verification',
  PENDING_VERIFICATION: 'Pending Verification',
  PENDING: 'Pending Verification',
  UNDER_REVIEW: 'Pending Verification',
  VERIFIED: 'Verified',
  APPROVED: 'Verified',
  REJECTED: 'Rejected',
};

export function kycStatusBadge(status: string) {
  const s = (status || 'NOT_SUBMITTED').toUpperCase();
  const toneMap: Record<string, BadgeTone> = {
    VERIFIED: 'success',
    APPROVED: 'success',
    PENDING_VERIFICATION: 'warning',
    PENDING: 'warning',
    UNDER_REVIEW: 'warning',
    INCOMPLETE: 'warning',
    REJECTED: 'danger',
    NOT_SUBMITTED: 'neutral',
  };
  const icon =
    s === 'VERIFIED' || s === 'APPROVED' ? (
      <CheckCircle2 className="w-3.5 h-3.5 text-[#16865C]" aria-hidden="true" />
    ) : s === 'REJECTED' ? (
      <AlertCircle className="w-3.5 h-3.5 text-[#D94B4B]" aria-hidden="true" />
    ) : s === 'NOT_SUBMITTED' ? (
      <CircleMinus className="w-3.5 h-3.5 text-[#64748B]" aria-hidden="true" />
    ) : (
      <Clock className="w-3.5 h-3.5 text-[#B45309]" aria-hidden="true" />
    );
  return (
    <Badge tone={toneMap[s] || 'neutral'}>
      {icon}
      <span>{tr(SIMPLE_STATUS_LABELS[s] || s.replace(/_/g, ' '))}</span>
    </Badge>
  );
}

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatDateTime(value: string | null | undefined): string {
  return formatDateTimeDDMMYYYY(value, tr('Not Available'));
}

function uploadFileWithProgress(
  customerId: number,
  formData: FormData,
  onProgress: (pct: number) => void,
): Promise<unknown> {
  if (isApiPreviewMode() && !import.meta.env.DEV) {
    return Promise.reject(
      new Error(tr('Read-only preview mode: Sign in with administrator credentials to upload documents.')),
    );
  }
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/kyc/customers/${customerId}/documents`);
    xhr.withCredentials = true;
    if (import.meta.env.DEV && isApiPreviewMode()) {
      xhr.setRequestHeader('X-Dev-Preview', '1');
    }

    xhr.upload.onprogress = (evt) => {
      if (evt.lengthComputable) {
        onProgress(Math.round((evt.loaded / evt.total) * 100));
      }
    };

    xhr.onload = () => {
      try {
        const body = JSON.parse(xhr.responseText || '{}');
        if (xhr.status >= 200 && xhr.status < 300) {
          resolve(body);
        } else {
          reject(new Error(body.error || `Upload failed (${xhr.status})`));
        }
      } catch {
        reject(new Error(`Upload failed (${xhr.status})`));
      }
    };

    xhr.onerror = () => reject(new Error(tr('Network error during document upload.')));
    xhr.send(formData);
  });
}

export function CustomerKycSection({
  customerId,
  onStatusChanged,
  compact = false,
}: {
  customerId: number;
  onStatusChanged?: () => void;
  compact?: boolean;
}) {
  const { hasPermission } = useAuth();
  const [data, setData] = useState<CustomerKycSummaryResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);
  const [maxFileBytes, setMaxFileBytes] = useState(KYC_MAX_FILE_SIZE_BYTES);

  // Independent status update controls for Aadhaar, Gas Cylinder Bill, and PAN
  const [aadhaarDraftStatus, setAadhaarDraftStatus] = useState<SimpleKycStatus>('NOT_SUBMITTED');
  const [aadhaarRejectReason, setAadhaarRejectReason] = useState('');
  const [aadhaarIdInput, setAadhaarIdInput] = useState('');
  const [savingAadhaar, setSavingAadhaar] = useState(false);

  const [gasDraftStatus, setGasDraftStatus] = useState<SimpleKycStatus>('NOT_SUBMITTED');
  const [gasRejectReason, setGasRejectReason] = useState('');
  const [gasIdInput, setGasIdInput] = useState('');
  const [savingGas, setSavingGas] = useState(false);

  const [panDraftStatus, setPanDraftStatus] = useState<SimpleKycStatus>('NOT_SUBMITTED');
  const [panRejectReason, setPanRejectReason] = useState('');
  const [panIdInput, setPanIdInput] = useState('');
  const [savingPan, setSavingPan] = useState(false);

  // Upload Modal state (Aadhaar Card, Gas Cylinder Bill, or optional PAN Card)
  const [uploadTarget, setUploadTarget] = useState<'AADHAAR_FRONT' | 'GAS_CYLINDER_BILL' | 'PAN_CARD' | null>(null);
  const [uploadIdNumber, setUploadIdNumber] = useState('');
  const [extractingIdNumber, setExtractingIdNumber] = useState(false);
  const [idExtractionNote, setIdExtractionNote] = useState<string | null>(null);
  const [billAddressInput, setBillAddressInput] = useState('');
  const [billPinInput, setBillPinInput] = useState('');
  const [extractingBillAddress, setExtractingBillAddress] = useState(false);
  const [billExtractionNote, setBillExtractionNote] = useState<string | null>(null);
  const [consentChecked, setConsentChecked] = useState(true);
  const [queuedFile, setQueuedFile] = useState<File | null>(null);
  const [compressingFile, setCompressingFile] = useState(false);
  const [compressionNote, setCompressionNote] = useState<string | null>(null);
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Secure preview state
  const [previewDoc, setPreviewDoc] = useState<{
    id: number;
    fileName: string;
    documentLabel: string;
    fileType: string;
    signedUrl: string;
    expiresAt: string;
    verificationStatus: KycVerificationStatus;
    maskedIdNumber: string | null;
  } | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);

  // Delete confirmation
  const [deleteDocId, setDeleteDocId] = useState<number | null>(null);
  const [deleting, setDeleting] = useState(false);

  const [showAudit, setShowAudit] = useState(false);

  const loadKyc = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [summary, catRes] = await Promise.all([
        api.get<CustomerKycSummaryResponse>(`/api/kyc/customers/${customerId}`),
        api.get<{ maxFileSizeBytes: number }>('/api/kyc/categories'),
      ]);
      setData(summary);
      setAadhaarDraftStatus(summary.aadhaar?.status || 'NOT_SUBMITTED');
      setAadhaarRejectReason(summary.aadhaar?.rejectionReason || '');
      setGasDraftStatus(summary.gasBill?.status || 'NOT_SUBMITTED');
      setGasRejectReason(summary.gasBill?.rejectionReason || '');
      setPanDraftStatus(summary.pan?.status || 'NOT_SUBMITTED');
      setPanRejectReason(summary.pan?.rejectionReason || '');
      setMaxFileBytes(catRes.maxFileSizeBytes || KYC_MAX_FILE_SIZE_BYTES);
    } catch (err) {
      setError(err instanceof Error ? err.message : tr('Failed to load KYC data'));
    } finally {
      setLoading(false);
    }
  }, [customerId]);

  useEffect(() => {
    void loadKyc();
  }, [loadKyc]);

  useEffect(() => {
    const url = previewDoc?.signedUrl;
    return () => {
      if (url?.startsWith('blob:')) URL.revokeObjectURL(url);
    };
  }, [previewDoc?.signedUrl]);

  const handleSaveSimpleStatus = async (category: 'AADHAAR' | 'GAS_BILL' | 'PAN') => {
    setError(null);
    setSuccessMsg(null);
    const status =
      category === 'AADHAAR'
        ? aadhaarDraftStatus
        : category === 'GAS_BILL'
          ? gasDraftStatus
          : panDraftStatus;
    const rejectionReason =
      category === 'AADHAAR'
        ? aadhaarRejectReason
        : category === 'GAS_BILL'
          ? gasRejectReason
          : panRejectReason;
    const idNumber =
      category === 'AADHAAR' ? aadhaarIdInput : category === 'GAS_BILL' ? gasIdInput : panIdInput;
    const categoryLabel =
      category === 'AADHAAR'
        ? tr('Aadhaar Card')
        : category === 'GAS_BILL'
          ? tr('Gas Cylinder Bill')
          : tr('PAN Card');

    if (category === 'AADHAAR') setSavingAadhaar(true);
    else if (category === 'GAS_BILL') setSavingGas(true);
    else setSavingPan(true);

    try {
      const updated = await api.patch<CustomerKycSummaryResponse>(
        `/api/kyc/customers/${customerId}/status`,
        {
          documentCategory: category,
          status,
          rejectionReason: status === 'REJECTED' ? rejectionReason.trim() || null : null,
          idNumber: idNumber.trim() || null,
        },
      );
      setData(updated);
      if (category === 'AADHAAR') setAadhaarIdInput('');
      else if (category === 'GAS_BILL') setGasIdInput('');
      else setPanIdInput('');
      setSuccessMsg(`${categoryLabel} ${tr('KYC status updated successfully.')}`);
      onStatusChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : tr('Failed to update KYC status'));
    } finally {
      if (category === 'AADHAAR') setSavingAadhaar(false);
      else if (category === 'GAS_BILL') setSavingGas(false);
      else setSavingPan(false);
    }
  };

  const validateAndQueueFile = (file: File) => {
    setUploadError(null);
    setBillExtractionNote(null);
    setIdExtractionNote(null);
    setCompressionNote(null);
    setQueuedFile(null);

    const lowerName = file.name.toLowerCase();
    const isAllowedExt =
      lowerName.endsWith('.jpg') ||
      lowerName.endsWith('.jpeg') ||
      lowerName.endsWith('.png') ||
      lowerName.endsWith('.webp') ||
      lowerName.endsWith('.pdf');
    if (
      !isAllowedExt &&
      !KYC_ALLOWED_MIME_TYPES.includes(file.type as (typeof KYC_ALLOWED_MIME_TYPES)[number]) &&
      file.type !== 'image/webp'
    ) {
      setUploadError(tr('Invalid file format. Only JPG, JPEG, PNG, WebP, and PDF files are permitted.'));
      return;
    }

    if (uploadTarget === 'GAS_CYLINDER_BILL') {
      setExtractingBillAddress(true);
      void extractAddressFromGasBillFile(file)
        .then((res) => {
          if (res.parsed?.address) {
            setBillAddressInput(res.parsed.address);
            if (res.parsed.pinCode) setBillPinInput(res.parsed.pinCode);
            setBillExtractionNote(tr('Address extracted automatically from Gas Cylinder Bill.'));
          } else {
            setBillExtractionNote(
              tr('Could not detect a clear address from this scan automatically; enter or review below if needed.'),
            );
          }
        })
        .catch(() => {
          setBillExtractionNote(
            tr('Unable to auto-read text from this file; enter or review the bill address below.'),
          );
        })
        .finally(() => setExtractingBillAddress(false));
    } else if (uploadTarget === 'AADHAAR_FRONT' || uploadTarget === 'PAN_CARD') {
      const targetType = uploadTarget;
      setExtractingIdNumber(true);
      void extractIdNumberFromKycFile(file, targetType)
        .then((res) => {
          if (res.idNumber) {
            setUploadIdNumber(res.idNumber);
            setIdExtractionNote(
              targetType === 'PAN_CARD'
                ? tr('PAN number detected and auto-filled from document.')
                : tr('Aadhaar number detected and auto-filled from document.'),
            );
          } else {
            setIdExtractionNote(
              tr('Could not detect a clear ID number from this scan automatically; you can type it manually below.'),
            );
          }
        })
        .catch(() => {
          setIdExtractionNote(
            tr('Unable to auto-read ID number from this file; you can enter it manually below.'),
          );
        })
        .finally(() => setExtractingIdNumber(false));
    }

    const effectiveMax = Math.min(maxFileBytes, KYC_MAX_FILE_SIZE_BYTES);
    setCompressingFile(true);
    void compressDocumentToMaxBytes(file, effectiveMax)
      .then((res) => {
        setQueuedFile(res.file);
        if (res.wasCompressed) {
          setCompressionNote(
            `Compressed ${formatFileSize(res.originalSize)} → ${formatFileSize(res.compressedSize)} (within 2 MB storage limit).`,
          );
        } else {
          setCompressionNote(
            `${formatFileSize(res.compressedSize)} · ${tr('Within 2 MB storage limit')}.`,
          );
        }
      })
      .catch((err) => {
        setUploadError(err instanceof Error ? err.message : tr('Unable to compress file under 2 MB.'));
      })
      .finally(() => setCompressingFile(false));
  };

  const handleUploadSubmit = async () => {
    if (!uploadTarget) return;
    if (!queuedFile) {
      setUploadError(tr('Select a document file first.'));
      return;
    }
    if (!consentChecked) {
      setUploadError(tr('Please confirm customer KYC consent before uploading identity documents.'));
      return;
    }

    setUploadError(null);
    setUploadProgress(0);
    try {
      const formData = new FormData();
      formData.append('file', queuedFile);
      formData.append('documentType', uploadTarget);
      formData.append('consentGiven', String(consentChecked));
      if (uploadIdNumber.trim()) {
        formData.append('idNumber', uploadIdNumber.trim());
      }
      if (uploadTarget === 'GAS_CYLINDER_BILL' && billAddressInput.trim()) {
        formData.append('extractedAddress', billAddressInput.trim());
        if (billPinInput.trim()) {
          formData.append('extractedPinCode', billPinInput.trim());
        }
      }

      const uploadOutcome = (await uploadFileWithProgress(customerId, formData, setUploadProgress)) as {
        updatedAddress?: string | null;
        detectedIdNumber?: string | null;
      };
      setQueuedFile(null);
      setUploadIdNumber('');
      setIdExtractionNote(null);
      setBillAddressInput('');
      setBillPinInput('');
      setBillExtractionNote(null);
      setUploadProgress(null);
      setUploadTarget(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      setSuccessMsg(
        uploadOutcome?.updatedAddress
          ? tr('Document uploaded and customer address automatically updated from Gas Cylinder Bill.')
          : uploadOutcome?.detectedIdNumber
            ? `${tr('Document uploaded and ID number automatically filled:')} ${uploadOutcome.detectedIdNumber}`
            : tr('Document uploaded to private storage and marked Pending Verification.'),
      );
      await loadKyc();
      onStatusChanged?.();
    } catch (err) {
      setUploadProgress(null);
      setUploadError(err instanceof Error ? err.message : tr('Upload failed'));
    }
  };

  const handleOpenPreview = async (doc: CustomerKycSummaryResponse['documents'][number]) => {
    setPreviewLoading(true);
    setError(null);
    try {
      const res = await api.post<{ signedUrl: string; expiresAt: string; fileType: string }>(
        `/api/kyc/documents/${doc.id}/signed-url`,
      );
      const label =
        doc.document_type === 'PAN_CARD'
          ? tr('PAN Card')
          : doc.document_type === 'GAS_CYLINDER_BILL'
            ? tr('Gas Cylinder Bill')
            : tr('Aadhaar Card');
      let previewUrl = res.signedUrl;
      if (import.meta.env.DEV && isApiPreviewMode()) {
        const file = await fetch(previewUrl, {
          headers: { 'X-Dev-Preview': '1' },
          mode: 'same-origin',
        });
        if (!file.ok) throw new Error(tr('Unable to load the document. Please reopen the preview.'));
        previewUrl = URL.createObjectURL(await file.blob());
      }
      setPreviewDoc({
        id: doc.id,
        fileName: doc.file_name,
        documentLabel: label,
        fileType: res.fileType,
        signedUrl: previewUrl,
        expiresAt: res.expiresAt,
        verificationStatus: doc.verification_status,
        maskedIdNumber: doc.masked_id_number,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : tr('Unable to generate secure preview link'));
    } finally {
      setPreviewLoading(false);
    }
  };

  const handleDeleteDocument = async () => {
    if (!deleteDocId) return;
    setDeleting(true);
    try {
      await api.delete(`/api/kyc/documents/${deleteDocId}`);
      setDeleteDocId(null);
      await loadKyc();
      onStatusChanged?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : tr('Failed to remove document'));
    } finally {
      setDeleting(false);
    }
  };

  if (loading) return <LoadingState label={tr('Loading KYC details...')} />;
  if (!data) return <ErrorBanner message={error || tr('Unable to load KYC')} onRetry={loadKyc} />;

  const { aadhaar, pan, evaluation, auditLogs } = data;
  const gasBill: SimpleKycItemSummary = data.gasBill || {
    status: 'NOT_SUBMITTED',
    maskedNumber: null,
    rejectionReason: null,
    updatedAt: null,
    verifiedByName: null,
    documentAvailable: false,
    document: null,
  };
  const canManage = hasPermission('customers.manage');
  const canVerify = hasPermission('kyc.verify');

  const renderKycCard = (params: {
    key: 'AADHAAR' | 'GAS_BILL' | 'PAN';
    title: string;
    subtitle: string;
    requirementLabel: string;
    isOptional?: boolean;
    item: SimpleKycItemSummary;
    draftStatus: SimpleKycStatus;
    setDraftStatus: (s: SimpleKycStatus) => void;
    rejectReason: string;
    setRejectReason: (r: string) => void;
    idInput: string;
    setIdInput: (v: string) => void;
    idPlaceholder: string;
    saving: boolean;
    docTypeCode: 'AADHAAR_FRONT' | 'GAS_CYLINDER_BILL' | 'PAN_CARD';
  }) => {
    const doc = params.item.document;
    const CardIcon =
      params.key === 'AADHAAR' ? Fingerprint : params.key === 'GAS_BILL' ? Flame : CreditCard;
    return (
      <div className="border border-[#E2E8F0] rounded-lg p-4 bg-white flex flex-col justify-between gap-3.5">
        <div className="space-y-3">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-center gap-2.5">
              <div className="w-8 h-8 rounded-lg bg-[#14243A]/8 text-[#14243A] flex items-center justify-center shrink-0">
                <CardIcon className="w-4 h-4" />
              </div>
              <div>
                <div className="flex items-center gap-1.5 flex-wrap">
                  <h4 className="text-sm font-bold text-[#14243A]">{params.title}</h4>
                  <Badge tone={params.isOptional ? 'neutral' : 'info'}>
                    {params.requirementLabel}
                  </Badge>
                </div>
                <p className="text-[11px] text-[#758195]">{params.subtitle}</p>
              </div>
            </div>
            {kycStatusBadge(params.item.status)}
          </div>

          {params.item.status === 'NOT_SUBMITTED' && !doc && (
            <div className="px-3 py-2 rounded-md bg-[#F8FAFC] border border-[#E2E8F0] text-xs text-[#64748B] flex items-center gap-2">
              <CircleMinus className="w-3.5 h-3.5 shrink-0" />
              <span>
                {params.key === 'AADHAAR'
                  ? tr('Aadhaar verification has not been submitted.')
                  : params.key === 'GAS_BILL'
                    ? tr('Gas Cylinder Bill has not been uploaded.')
                    : tr('PAN verification is optional and has not been submitted.')}
              </span>
            </div>
          )}

          <div className="p-3 rounded-md bg-[#F8FAFC] border border-[#E2E8F0] text-xs space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[#758195]">{tr('Verification Status')}</span>
              <span className="font-semibold text-[#182230]">
                {tr(SIMPLE_STATUS_LABELS[params.item.status] || params.item.status)}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[#758195]">{tr('Masked Number')}</span>
              <span className="font-mono font-medium text-[#14243A]">
                {params.item.maskedNumber || tr('Not Provided')}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[#758195]">{tr('Document Availability')}</span>
              <span className="font-medium text-[#182230]">
                {doc ? (
                  <span className="inline-flex items-center gap-1 text-[#16865C]">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    {tr('Uploaded (Private Storage)')}
                  </span>
                ) : (
                  <span className="text-[#758195]">{tr('No document uploaded')}</span>
                )}
              </span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <span className="text-[#758195]">{tr('Last Updated')}</span>
              <span className="text-[#182230]">{formatDateTime(params.item.updatedAt)}</span>
            </div>
            {params.item.verifiedByName && (
              <div className="flex items-center justify-between gap-2">
                <span className="text-[#758195]">{tr('Reviewed By')}</span>
                <span className="text-[#182230]">{params.item.verifiedByName}</span>
              </div>
            )}
            {params.item.status === 'REJECTED' && params.item.rejectionReason && (
              <div className="mt-1.5 p-2 rounded bg-[#D94B4B]/10 text-[#B91C1C] font-medium">
                {tr('Rejection Reason:')} {params.item.rejectionReason}
              </div>
            )}
          </div>

          {/* Document File Box */}
          {doc && (
            <div className="p-2.5 rounded-md border border-[#E2E8F0] bg-white flex items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 min-w-0">
                {doc.file_type === 'application/pdf' ? (
                  <FileText className="w-4 h-4 text-[#D94B4B] shrink-0" />
                ) : (
                  <ImageIcon className="w-4 h-4 text-[#3676B8] shrink-0" />
                )}
                <div className="min-w-0">
                  <div className="font-medium text-[#182230] truncate">{doc.file_name}</div>
                  <div className="text-[11px] text-[#758195]">
                    {formatFileSize(doc.file_size)} · v{doc.version_number}
                  </div>
                </div>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <Button
                  size="sm"
                  variant="secondary"
                  loading={previewLoading}
                  icon={<Eye className="w-3.5 h-3.5" />}
                  onClick={() => handleOpenPreview(doc)}
                >
                  {tr('View')}
                </Button>
                {canManage && doc.verification_status !== 'APPROVED' && (
                  <Button
                    size="sm"
                    variant="ghost"
                    title={tr('Remove unapproved document')}
                    onClick={() => setDeleteDocId(doc.id)}
                  >
                    <Trash2 className="w-3.5 h-3.5 text-[#D94B4B]" />
                  </Button>
                )}
              </div>
            </div>
          )}

          {canManage && (
            <div>
              <Button
                size="sm"
                variant="secondary"
                icon={<UploadCloud className="w-3.5 h-3.5" />}
                onClick={() => {
                  setUploadTarget(params.docTypeCode);
                  setQueuedFile(null);
                  setCompressionNote(null);
                  setUploadIdNumber('');
                  setIdExtractionNote(null);
                  setBillAddressInput(params.docTypeCode === 'GAS_CYLINDER_BILL' ? data.customer.address || '' : '');
                  setBillPinInput(params.docTypeCode === 'GAS_CYLINDER_BILL' ? data.customer.pinCode || '' : '');
                  setBillExtractionNote(null);
                  setUploadError(null);
                }}
              >
                {doc ? tr('Replace Document File') : tr('Upload Document File')}
              </Button>
            </div>
          )}
        </div>

        {/* Independent Admin Status Update Control */}
        {canVerify && (
          <div className="pt-3 border-t border-[#E2E8F0] space-y-2.5">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-[#758195]">
              {tr('Update Verification Status')}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <SelectField
                label={tr('Status')}
                value={params.draftStatus}
                onChange={(e) => params.setDraftStatus(e.target.value as SimpleKycStatus)}
              >
                <option value="NOT_SUBMITTED">{tr('Not Submitted')}</option>
                <option value="PENDING_VERIFICATION">{tr('Pending Verification')}</option>
                <option value="VERIFIED">{tr('Verified')}</option>
                <option value="REJECTED">{tr('Rejected')}</option>
              </SelectField>
              <InputField
                label={tr('ID Number (Optional, Auto-Masked)')}
                value={params.idInput}
                onChange={(e) => params.setIdInput(e.target.value)}
                placeholder={
                  params.item.maskedNumber
                    ? `${params.item.maskedNumber} (${tr('Auto-filled')})`
                    : params.idPlaceholder
                }
              />
            </div>

            {params.draftStatus === 'REJECTED' && (
              <InputField
                label={tr('Rejection Reason (Optional)')}
                value={params.rejectReason}
                onChange={(e) => params.setRejectReason(e.target.value)}
                placeholder={tr('e.g. Blurry copy or name mismatch')}
              />
            )}

            <div className="flex justify-end">
              <Button
                size="sm"
                loading={params.saving}
                icon={<ShieldCheck className="w-3.5 h-3.5" />}
                onClick={() => void handleSaveSimpleStatus(params.key)}
              >
                {tr('Update KYC')}
              </Button>
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="space-y-4">
      {error && <ErrorBanner message={error} />}
      {successMsg && (
        <div className="p-3 rounded-lg bg-[#16865C]/10 border border-[#16865C]/25 text-xs text-[#106344] font-medium">
          {successMsg}
        </div>
      )}

      {/* Overall KYC Summary Banner */}
      <div className="p-3.5 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] flex flex-col sm:flex-row sm:items-center justify-between gap-2">
        <div className="flex items-center gap-2.5">
          <ShieldCheck className="w-5 h-5 text-[#14243A]" />
          <div>
            <div className="flex items-center gap-2">
              <span className="text-sm font-bold text-[#182230]">{tr('Overall KYC Status')}</span>
              {kycStatusBadge(evaluation.overallStatus)}
            </div>
            <p className="text-[11px] text-[#758195] mt-0.5">
              {evaluation.overallStatus === 'NOT_SUBMITTED'
                ? tr('No KYC documents have been uploaded yet (Aadhaar Card, Gas Cylinder Bill, and PAN Card are optional).')
                : tr('KYC Documents: Aadhaar Card, Gas Cylinder Bill (auto-fills address), and PAN Card are optional.')}
            </p>
          </div>
        </div>
      </div>

      {/* Aadhaar Card (Optional), Gas Cylinder Bill (Optional), PAN Card (Optional) */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {renderKycCard({
          key: 'AADHAAR',
          title: tr('Aadhaar Card'),
          subtitle: tr('Primary Identity Proof'),
          requirementLabel: tr('Optional'),
          isOptional: true,
          item: aadhaar,
          draftStatus: aadhaarDraftStatus,
          setDraftStatus: setAadhaarDraftStatus,
          rejectReason: aadhaarRejectReason,
          setRejectReason: setAadhaarRejectReason,
          idInput: aadhaarIdInput,
          setIdInput: setAadhaarIdInput,
          idPlaceholder: tr('12-digit Aadhaar (auto-masked)'),
          saving: savingAadhaar,
          docTypeCode: 'AADHAAR_FRONT',
        })}

        {renderKycCard({
          key: 'GAS_BILL',
          title: tr('Gas Cylinder Bill'),
          subtitle: tr('Address Proof & Auto-Fill'),
          requirementLabel: tr('Optional'),
          isOptional: true,
          item: gasBill,
          draftStatus: gasDraftStatus,
          setDraftStatus: setGasDraftStatus,
          rejectReason: gasRejectReason,
          setRejectReason: setGasRejectReason,
          idInput: gasIdInput,
          setIdInput: setGasIdInput,
          idPlaceholder: tr('Consumer / Bill Ref (Optional)'),
          saving: savingGas,
          docTypeCode: 'GAS_CYLINDER_BILL',
        })}

        {renderKycCard({
          key: 'PAN',
          title: tr('PAN Card'),
          subtitle: tr('Permanent Account Number'),
          requirementLabel: tr('Optional'),
          isOptional: true,
          item: pan,
          draftStatus: panDraftStatus,
          setDraftStatus: setPanDraftStatus,
          rejectReason: panRejectReason,
          setRejectReason: setPanRejectReason,
          idInput: panIdInput,
          setIdInput: setPanIdInput,
          idPlaceholder: tr('10-char PAN (auto-masked)'),
          saving: savingPan,
          docTypeCode: 'PAN_CARD',
        })}
      </div>

      {/* KYC Audit Trail (Collapsible) */}
      {!compact && auditLogs.length > 0 && (
        <div className="border border-[#E2E8F0] rounded-lg bg-white overflow-hidden">
          <button
            type="button"
            onClick={() => setShowAudit((s) => !s)}
            className="w-full px-4 py-2.5 flex items-center justify-between text-xs font-semibold text-[#14243A] hover:bg-[#F8FAFC] cursor-pointer"
          >
            <span className="flex items-center gap-2">
              <History className="w-4 h-4 text-[#3676B8]" />
              {tr('KYC Activity Log')} ({auditLogs.length})
            </span>
            <span className="text-[#758195]">{showAudit ? tr('Hide') : tr('Show')}</span>
          </button>

          {showAudit && (
            <div className="p-4 border-t border-[#E2E8F0] space-y-2 max-h-60 overflow-y-auto text-xs">
              {auditLogs.map((log) => (
                <div key={log.id} className="p-2.5 rounded border border-[#E2E8F0] bg-[#F8FAFC]">
                  <div className="flex items-center justify-between">
                    <span className="font-semibold text-[#14243A]">
                      {log.action.replace(/_/g, ' ')}
                    </span>
                    <span className="text-[10px] text-[#758195]">{formatDateTimeDDMMYYYY(log.created_at)}</span>
                  </div>
                  <p className="text-[11px] text-[#475569] mt-0.5">{log.description}</p>
                  <div className="text-[10px] text-[#758195] mt-0.5">
                    {tr('Admin:')} {log.admin_name || log.admin_username || 'SYSTEM'}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Upload Document Modal */}
      <Modal
        open={Boolean(uploadTarget)}
        onClose={() => setUploadTarget(null)}
        title={
          uploadTarget === 'PAN_CARD'
            ? tr('Upload PAN Card Document (Optional)')
            : uploadTarget === 'GAS_CYLINDER_BILL'
              ? tr('Upload Gas Cylinder Bill (Optional)')
              : tr('Upload Aadhaar Card Document (Optional)')
        }
        subtitle={tr('Files are stored securely in private storage. Never exposed publicly.')}
        size="md"
      >
        <div className="space-y-4">
          {uploadError && <ErrorBanner message={uploadError} />}
          <div
            onClick={() => fileInputRef.current?.click()}
            className="border-2 border-dashed border-[#CBD5E1] hover:border-[#3676B8] rounded-lg p-5 text-center cursor-pointer bg-[#F8FAFC]"
          >
            <input
              ref={fileInputRef}
              type="file"
              accept=".jpg,.jpeg,.png,.webp,.pdf,image/jpeg,image/png,image/webp,application/pdf"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) validateAndQueueFile(f);
              }}
            />
            <UploadCloud className="w-7 h-7 text-[#3676B8] mx-auto mb-2" />
            {compressingFile ? (
              <div>
                <p className="text-xs font-semibold text-[#3676B8]">{tr('Compressing document to fit 2 MB storage...')}</p>
              </div>
            ) : queuedFile ? (
              <div>
                <p className="text-xs font-semibold text-[#182230]">{queuedFile.name}</p>
                <p className="text-[11px] text-[#16865C] mt-0.5">
                  {compressionNote || `${formatFileSize(queuedFile.size)} · ${tr('Ready to upload')}`}
                </p>
              </div>
            ) : (
              <div>
                <p className="text-xs font-semibold text-[#182230]">
                  <span className="text-[#3676B8] underline">{tr('Choose a file')}</span>
                </p>
                <p className="text-[11px] text-[#758195] mt-1">
                  JPG, JPEG, PNG, WebP, or PDF ({tr('Any size accepted · automatically compressed & stored ≤ 2 MB')})
                </p>
              </div>
            )}
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] text-[#475569]">
                {extractingIdNumber ? tr('Reading ID number from document...') : idExtractionNote || ''}
              </span>
            </div>
            <InputField
              label={
                uploadTarget === 'PAN_CARD'
                  ? tr('PAN Number (Auto-Filled & Auto-Masked)')
                  : uploadTarget === 'GAS_CYLINDER_BILL'
                    ? tr('LPG Consumer / Bill Number (Optional, Auto-Masked)')
                    : tr('Aadhaar Number (Auto-Filled & Auto-Masked)')
              }
              value={uploadIdNumber}
              onChange={(e) => setUploadIdNumber(e.target.value)}
              placeholder={
                uploadTarget === 'PAN_CARD'
                  ? tr('e.g. ABCDE1234F (auto-detected from file)')
                  : uploadTarget === 'GAS_CYLINDER_BILL'
                    ? tr('Optional consumer number or cash memo ID')
                    : tr('12 digits (auto-detected from file)')
              }
            />
          </div>

          {uploadTarget === 'GAS_CYLINDER_BILL' && (
            <div className="p-3 rounded-lg bg-[#F8FAFC] border border-[#E2E8F0] space-y-2.5">
              <div className="flex items-center justify-between gap-2 text-xs font-semibold text-[#14243A]">
                <span>{tr('Address from Gas Cylinder Bill (Auto-fills Customer Profile)')}</span>
                {extractingBillAddress && (
                  <span className="text-[11px] text-[#3676B8]">{tr('Reading bill...')}</span>
                )}
              </div>
              {billExtractionNote && (
                <p className="text-[11px] text-[#475569]">{billExtractionNote}</p>
              )}
              <InputField
                label={tr('Detected Residential Address')}
                value={billAddressInput}
                onChange={(e) => setBillAddressInput(e.target.value)}
                placeholder={tr('Auto-filled once you select the Gas Cylinder Bill')}
              />
              <InputField
                label={tr('Detected PIN Code (Optional)')}
                value={billPinInput}
                onChange={(e) => setBillPinInput(e.target.value)}
                placeholder={tr('e.g. 600018')}
              />
            </div>
          )}

          {uploadProgress !== null && (
            <div className="space-y-1">
              <div className="flex justify-between text-[11px] text-[#244A73] font-medium">
                <span>{tr('Uploading…')}</span>
                <span>{uploadProgress}%</span>
              </div>
              <div className="h-1.5 bg-[#E2E8F0] rounded-full overflow-hidden">
                <div
                  className="h-full bg-[#3676B8] transition-all"
                  style={{ width: `${uploadProgress}%` }}
                />
              </div>
            </div>
          )}

          <label className="flex items-start gap-2 text-xs text-[#475569] cursor-pointer">
            <input
              type="checkbox"
              checked={consentChecked}
              onChange={(e) => setConsentChecked(e.target.checked)}
              className="mt-0.5 rounded border-[#CBD5E1]"
            />
            <span>{tr('The customer agrees to share this document for KYC verification.')}</span>
          </label>

          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setUploadTarget(null)}>
              {tr('Cancel')}
            </Button>
            <Button
              type="button"
              disabled={!queuedFile || compressingFile || extractingIdNumber || uploadProgress !== null}
              loading={uploadProgress !== null}
              icon={<UploadCloud className="w-4 h-4" />}
              onClick={() => void handleUploadSubmit()}
            >
              {tr('Upload Document')}
            </Button>
          </div>
        </div>
      </Modal>

      {/* Secure Document Preview Modal */}
      <Modal
        open={Boolean(previewDoc)}
        onClose={() => setPreviewDoc(null)}
        title={previewDoc ? `${tr('Preview')} — ${previewDoc.documentLabel}` : ''}
        subtitle={
          previewDoc
            ? `${tr('Link expires at')} ${new Date(previewDoc.expiresAt).toLocaleTimeString()}`
            : undefined
        }
        size="xl"
      >
        {previewDoc && (
          <div className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs bg-[#F8FAFC] p-3 rounded-lg border border-[#E2E8F0]">
              <div className="flex items-center gap-2">
                <span className="font-semibold">{previewDoc.fileName}</span>
                {kycStatusBadge(previewDoc.verificationStatus)}
                {previewDoc.maskedIdNumber && (
                  <Badge tone="navy">{tr('Ref:')} {previewDoc.maskedIdNumber}</Badge>
                )}
              </div>
            </div>

            <div className="border border-[#E2E8F0] rounded-lg bg-[#0F1B2C]/5 min-h-[420px] flex items-center justify-center overflow-hidden">
              {previewDoc.fileType === 'application/pdf' ? (
                <iframe
                  title={previewDoc.fileName}
                  src={previewDoc.signedUrl}
                  className="w-full h-[520px] bg-white"
                />
              ) : (
                <img
                  src={previewDoc.signedUrl}
                  alt={previewDoc.fileName}
                  className="max-h-[520px] max-w-full object-contain"
                />
              )}
            </div>
          </div>
        )}
      </Modal>

      <ConfirmDialog
        open={Boolean(deleteDocId)}
        onClose={() => setDeleteDocId(null)}
        onConfirm={handleDeleteDocument}
        title={tr('Remove document?')}
        message={tr('This removes the pending file. Approved documents stay on record.')}
        confirmLabel={tr('Remove Document')}
        tone="danger"
        loading={deleting}
      />
    </div>
  );
}
