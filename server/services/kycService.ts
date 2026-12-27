import type { PoolClient } from 'pg';
import { pgExecute, pgQuery, pgQueryOne, runPgTransaction } from '../db/postgres';
import {
  evaluateCustomerKycStatus,
  maskAadhaarNumber,
  maskGenericIdNumber,
  maskPanNumber,
  type KycEvaluationResult,
} from '../../shared/kycEngine';
import type {
  AuthUser,
  CustomerKycStatus,
  KycDocumentCategory,
  KycIdentityMode,
  KycVerificationStatus,
  SimpleKycStatus,
} from '../../shared/types';
import { getActorUserId, recordAuditLog } from '../security/auth';
import { deletePrivateKycFile } from './kycStorageService';

export async function loadKycCategories(client?: PoolClient): Promise<KycDocumentCategory[]> {
  // Ensure Gas Cylinder Bill is active & mandatory and PAN Card is optional without needing new migrations.
  await pgExecute(
    `INSERT INTO kyc_document_categories (code, label, description, is_mandatory_by_default, is_alternative_id, is_active, sort_order)
     VALUES ('GAS_CYLINDER_BILL', 'Gas Cylinder Bill', 'Mandatory LPG / gas cylinder bill used to verify and auto-fill residential address.', TRUE, FALSE, TRUE, 2)
     ON CONFLICT (code) DO UPDATE
     SET label = EXCLUDED.label,
         is_mandatory_by_default = TRUE,
         is_active = TRUE,
         sort_order = 2`,
    [],
    client,
  );
  await pgExecute(
    `UPDATE kyc_document_categories
     SET is_mandatory_by_default = FALSE,
         description = 'Optional Permanent Account Number (PAN) card.',
         sort_order = 3
     WHERE code = 'PAN_CARD' AND is_mandatory_by_default = TRUE`,
    [],
    client,
  );

  const rows = await pgQuery<{
    id: number;
    code: string;
    label: string;
    description: string;
    is_mandatory_by_default: boolean | number;
    is_alternative_id: boolean | number;
    is_active: boolean | number;
    sort_order: number;
  }>(
    `SELECT id, code, label, description, is_mandatory_by_default, is_alternative_id, is_active, sort_order
     FROM kyc_document_categories
     ORDER BY sort_order ASC, id ASC`,
    [],
    client,
  );

  return rows.map((r) => ({
    id: r.id,
    code: r.code,
    label: r.label,
    description: r.description,
    isMandatoryByDefault: Boolean(r.is_mandatory_by_default),
    isAlternativeId: Boolean(r.is_alternative_id),
    isActive: Boolean(r.is_active),
    sortOrder: r.sort_order,
  }));
}

export function maskOptionalIdForDocument(documentType: string, rawNumber?: string | null): string | null {
  if (!rawNumber || !rawNumber.trim()) return null;
  if (documentType === 'AADHAAR_FRONT' || documentType === 'AADHAAR_BACK') {
    return maskAadhaarNumber(rawNumber);
  }
  if (documentType === 'PAN_CARD') {
    return maskPanNumber(rawNumber);
  }
  return maskGenericIdNumber(rawNumber);
}

export async function recordKycAudit(
  params: {
    customerId: number;
    documentId?: number | null;
    adminId?: number | null;
    action: string;
    description: string;
    user?: AuthUser | null;
    ipAddress?: string | null;
  },
  client?: PoolClient,
): Promise<void> {
  await pgExecute(
    `INSERT INTO kyc_audit_logs (customer_id, document_id, admin_id, action, description)
     VALUES ($1, $2, $3, $4, $5)`,
    [
      params.customerId,
      params.documentId ?? null,
      params.adminId !== undefined
        ? params.adminId && params.adminId > 0
          ? params.adminId
          : null
        : getActorUserId(params.user),
      params.action,
      params.description,
    ],
    client,
  );

  // Never log raw Aadhaar/PAN numbers in application logs
  await recordAuditLog(
    {
      user: params.user,
      action: params.action,
      entityType: 'customer_documents',
      entityId: params.documentId ?? params.customerId,
      details: { customerId: params.customerId, summary: params.description },
      ipAddress: params.ipAddress,
    },
    client,
  );
}

function docVerificationToSimpleStatus(status?: string | null): SimpleKycStatus {
  if (status === 'APPROVED') return 'VERIFIED';
  if (status === 'REJECTED') return 'REJECTED';
  if (status === 'PENDING' || status === 'UNDER_REVIEW') return 'PENDING_VERIFICATION';
  return 'NOT_SUBMITTED';
}

function simpleStatusToDocVerification(status: SimpleKycStatus): KycVerificationStatus {
  if (status === 'VERIFIED') return 'APPROVED';
  if (status === 'REJECTED') return 'REJECTED';
  return 'PENDING';
}

/**
 * Keeps customers.aadhaar_kyc_status and customers.pan_kyc_status aligned with active documents.
 */
async function syncSimpleKycColumnsFromDocs(customerId: number, client?: PoolClient): Promise<void> {
  const docs = await pgQuery<{
    document_type: string;
    verification_status: KycVerificationStatus;
    rejection_reason: string | null;
    masked_id_number: string | null;
    verified_by: number | null;
    last_updated: string | null;
  }>(
    `SELECT document_type, verification_status, rejection_reason, masked_id_number, verified_by,
            COALESCE(verified_at, updated_at, uploaded_at) as last_updated
     FROM customer_documents
     WHERE customer_id = $1 AND is_current = TRUE AND upload_status != 'REMOVED'`,
    [customerId],
    client,
  );

  const aadhaarFront = docs.find((d) => d.document_type === 'AADHAAR_FRONT');
  const aadhaarBack = docs.find((d) => d.document_type === 'AADHAAR_BACK');
  if (aadhaarFront || aadhaarBack) {
    let status: SimpleKycStatus = 'PENDING_VERIFICATION';
    let rejectionReason: string | null = null;
    if (aadhaarFront?.verification_status === 'REJECTED' || aadhaarBack?.verification_status === 'REJECTED') {
      status = 'REJECTED';
      rejectionReason = aadhaarFront?.rejection_reason || aadhaarBack?.rejection_reason || null;
    } else if (
      aadhaarFront?.verification_status === 'APPROVED' &&
      (!aadhaarBack || aadhaarBack.verification_status === 'APPROVED')
    ) {
      status = 'VERIFIED';
    } else if (!aadhaarFront && aadhaarBack) {
      status = docVerificationToSimpleStatus(aadhaarBack.verification_status);
      rejectionReason = aadhaarBack.rejection_reason;
    }
    const primary = aadhaarFront || aadhaarBack!;
    await pgExecute(
      `UPDATE customers
       SET aadhaar_kyc_status = $1,
           aadhaar_masked_number = COALESCE($2, aadhaar_masked_number),
           aadhaar_rejection_reason = $3,
           aadhaar_updated_at = COALESCE($4::timestamptz, NOW()),
           aadhaar_verified_by = $5
       WHERE id = $6`,
      [
        status,
        primary.masked_id_number,
        rejectionReason,
        primary.last_updated,
        primary.verified_by,
        customerId,
      ],
      client,
    );
  }

  const panDoc = docs.find((d) => d.document_type === 'PAN_CARD');
  if (panDoc) {
    const status = docVerificationToSimpleStatus(panDoc.verification_status);
    await pgExecute(
      `UPDATE customers
       SET pan_kyc_status = $1,
           pan_masked_number = COALESCE($2, pan_masked_number),
           pan_rejection_reason = $3,
           pan_updated_at = COALESCE($4::timestamptz, NOW()),
           pan_verified_by = $5
       WHERE id = $6`,
      [
        status,
        panDoc.masked_id_number,
        status === 'REJECTED' ? panDoc.rejection_reason : null,
        panDoc.last_updated,
        panDoc.verified_by,
        customerId,
      ],
      client,
    );
  }
}

/**
 * Re-evaluates and persists customers.kyc_status from current non-removed documents
 * and per-document Aadhaar/PAN statuses.
 */
export async function recalculateAndSyncCustomerKyc(
  customerId: number,
  client?: PoolClient,
): Promise<KycEvaluationResult> {
  const customer = await pgQueryOne<{
    id: number;
    kyc_identity_mode: KycIdentityMode;
    kyc_alternative_id_type: string | null;
    aadhaar_kyc_status: SimpleKycStatus;
    pan_kyc_status: SimpleKycStatus;
  }>(
    `SELECT id, kyc_identity_mode, kyc_alternative_id_type, aadhaar_kyc_status, pan_kyc_status
     FROM customers WHERE id = $1`,
    [customerId],
    client,
  );

  if (!customer) {
    throw new Error('Customer not found');
  }

  const categories = await loadKycCategories(client);
  const docs = await pgQuery<{
    document_type: string;
    verification_status: KycVerificationStatus;
    upload_status: 'UPLOADED' | 'SUBMITTED' | 'REPLACED' | 'REMOVED';
  }>(
    `SELECT document_type, verification_status, upload_status
     FROM customer_documents
     WHERE customer_id = $1 AND is_current = TRUE AND upload_status != 'REMOVED'`,
    [customerId],
    client,
  );

  const currentDocuments = docs.map((d) => ({
    documentType: d.document_type,
    verificationStatus: d.verification_status,
    uploadStatus: d.upload_status,
  }));

  if (
    customer.aadhaar_kyc_status &&
    customer.aadhaar_kyc_status !== 'NOT_SUBMITTED' &&
    !currentDocuments.some((d) => d.documentType === 'AADHAAR_FRONT' || d.documentType === 'AADHAAR_BACK')
  ) {
    currentDocuments.push({
      documentType: 'AADHAAR_FRONT',
      verificationStatus: simpleStatusToDocVerification(customer.aadhaar_kyc_status),
      uploadStatus: 'SUBMITTED',
    });
  }
  if (
    customer.pan_kyc_status &&
    customer.pan_kyc_status !== 'NOT_SUBMITTED' &&
    !currentDocuments.some((d) => d.documentType === 'PAN_CARD')
  ) {
    currentDocuments.push({
      documentType: 'PAN_CARD',
      verificationStatus: simpleStatusToDocVerification(customer.pan_kyc_status),
      uploadStatus: 'SUBMITTED',
    });
  }

  const evaluation = evaluateCustomerKycStatus({
    identityMode: customer.kyc_identity_mode || 'AADHAAR_AND_PAN',
    alternativeIdType: customer.kyc_alternative_id_type,
    categories,
    currentDocuments,
  });

  await pgExecute(
    `UPDATE customers SET kyc_status = $1, updated_at = NOW() WHERE id = $2`,
    [evaluation.overallStatus, customerId],
    client,
  );

  return evaluation;
}

export async function getCustomerKycSummary(customerId: number, client?: PoolClient) {
  const customer = await pgQueryOne<{
    id: number;
    customer_code: string;
    full_name: string;
    address: string;
    pin_code: string | null;
    kyc_status: CustomerKycStatus;
    kyc_identity_mode: KycIdentityMode;
    kyc_alternative_id_type: string | null;
    kyc_consent_given: boolean | number;
    kyc_consent_at: string | null;
    aadhaar_kyc_status: SimpleKycStatus;
    aadhaar_masked_number: string | null;
    aadhaar_rejection_reason: string | null;
    aadhaar_updated_at: string | null;
    aadhaar_verified_by_name: string | null;
    pan_kyc_status: SimpleKycStatus;
    pan_masked_number: string | null;
    pan_rejection_reason: string | null;
    pan_updated_at: string | null;
    pan_verified_by_name: string | null;
  }>(
    `SELECT c.id, c.customer_code, c.full_name, c.address, c.pin_code, c.kyc_status, c.kyc_identity_mode,
            c.kyc_alternative_id_type, c.kyc_consent_given, c.kyc_consent_at,
            c.aadhaar_kyc_status, c.aadhaar_masked_number, c.aadhaar_rejection_reason,
            c.aadhaar_updated_at, ua.full_name as aadhaar_verified_by_name,
            c.pan_kyc_status, c.pan_masked_number, c.pan_rejection_reason,
            c.pan_updated_at, up.full_name as pan_verified_by_name
     FROM customers c
     LEFT JOIN users ua ON ua.id = c.aadhaar_verified_by
     LEFT JOIN users up ON up.id = c.pan_verified_by
     WHERE c.id = $1`,
    [customerId],
    client,
  );

  if (!customer) throw new Error('Customer not found');

  const categories = await loadKycCategories(client);
  const currentDocs = await pgQuery<{
    id: number;
    customer_id: number;
    document_type: string;
    file_name: string;
    file_type: string;
    file_size: number;
    upload_status: string;
    verification_status: KycVerificationStatus;
    rejection_reason: string | null;
    uploaded_at: string;
    verified_by_name: string | null;
    verified_at: string | null;
    version_number: number;
    masked_id_number: string | null;
    consent_recorded: boolean | number;
  }>(
    `SELECT cd.id, cd.customer_id, cd.document_type, cd.file_name, cd.file_type, cd.file_size,
            cd.upload_status, cd.verification_status, cd.rejection_reason,
            cd.uploaded_at, cd.uploaded_by, cd.verified_by, cd.verified_at,
            cd.version_number, cd.is_current, cd.masked_id_number, cd.consent_recorded,
            u.full_name as verified_by_name
     FROM customer_documents cd
     LEFT JOIN users u ON u.id = cd.verified_by
     WHERE cd.customer_id = $1 AND cd.is_current = TRUE AND cd.upload_status != 'REMOVED'
     ORDER BY cd.id DESC`,
    [customerId],
    client,
  );

  const versionHistory = await pgQuery(
    `SELECT cd.id, cd.document_type, cd.file_name, cd.file_type, cd.file_size,
            cd.upload_status, cd.verification_status, cd.rejection_reason,
            cd.uploaded_at, cd.verified_at, cd.version_number, cd.is_current,
            u.full_name as verified_by_name
     FROM customer_documents cd
     LEFT JOIN users u ON u.id = cd.verified_by
     WHERE cd.customer_id = $1
     ORDER BY cd.document_type ASC, cd.version_number DESC`,
    [customerId],
    client,
  );

  const auditLogs = await pgQuery(
    `SELECT kl.*, u.username as admin_username, u.full_name as admin_name
     FROM kyc_audit_logs kl
     LEFT JOIN users u ON u.id = kl.admin_id
     WHERE kl.customer_id = $1
     ORDER BY kl.id DESC
     LIMIT 60`,
    [customerId],
    client,
  );

  const evaluation = await recalculateAndSyncCustomerKyc(customerId, client);

  const aadhaarDoc = currentDocs.find((d) => d.document_type === 'AADHAAR_FRONT') || null;
  const gasBillDoc = currentDocs.find((d) => d.document_type === 'GAS_CYLINDER_BILL') || null;
  const panDoc = currentDocs.find((d) => d.document_type === 'PAN_CARD') || null;

  return {
    customer: {
      id: customer.id,
      customerCode: customer.customer_code,
      fullName: customer.full_name,
      address: customer.address,
      pinCode: customer.pin_code,
      kycStatus: evaluation.overallStatus,
      identityMode: customer.kyc_identity_mode,
      alternativeIdType: customer.kyc_alternative_id_type,
      consentGiven: Boolean(customer.kyc_consent_given),
      consentAt: customer.kyc_consent_at,
    },
    aadhaar: {
      status: customer.aadhaar_kyc_status || 'NOT_SUBMITTED',
      maskedNumber: customer.aadhaar_masked_number || aadhaarDoc?.masked_id_number || null,
      rejectionReason: customer.aadhaar_rejection_reason || aadhaarDoc?.rejection_reason || null,
      updatedAt: customer.aadhaar_updated_at || aadhaarDoc?.verified_at || aadhaarDoc?.uploaded_at || null,
      verifiedByName: customer.aadhaar_verified_by_name || aadhaarDoc?.verified_by_name || null,
      documentAvailable: Boolean(aadhaarDoc),
      document: aadhaarDoc,
    },
    gasBill: {
      status: docVerificationToSimpleStatus(gasBillDoc?.verification_status),
      maskedNumber: gasBillDoc?.masked_id_number || null,
      rejectionReason: gasBillDoc?.rejection_reason || null,
      updatedAt: gasBillDoc?.verified_at || gasBillDoc?.uploaded_at || null,
      verifiedByName: gasBillDoc?.verified_by_name || null,
      documentAvailable: Boolean(gasBillDoc),
      document: gasBillDoc,
    },
    pan: {
      status: customer.pan_kyc_status || 'NOT_SUBMITTED',
      maskedNumber: customer.pan_masked_number || panDoc?.masked_id_number || null,
      rejectionReason: customer.pan_rejection_reason || panDoc?.rejection_reason || null,
      updatedAt: customer.pan_updated_at || panDoc?.verified_at || panDoc?.uploaded_at || null,
      verifiedByName: customer.pan_verified_by_name || panDoc?.verified_by_name || null,
      documentAvailable: Boolean(panDoc),
      document: panDoc,
    },
    evaluation,
    categories,
    documents: currentDocs,
    versionHistory,
    auditLogs,
  };
}

export async function saveUploadedCustomerDocumentInTx(
  params: {
    customerId: number;
    documentType: string;
    storagePath: string;
    fileName: string;
    fileType: string;
    fileSize: number;
    maskedIdNumber: string | null;
    consentRecorded: boolean;
    extractedAddress?: string | null;
    extractedPinCode?: string | null;
    user: AuthUser;
    ipAddress?: string | null;
  },
  client: PoolClient,
) {
    await pgQueryOne('SELECT id FROM customers WHERE id = $1 FOR UPDATE', [params.customerId], client);

    const existingCurrent = await pgQueryOne<{
      id: number;
      version_number: number;
      verification_status: string;
      storage_path: string;
    }>(
      `SELECT id, version_number, verification_status, storage_path
       FROM customer_documents
       WHERE customer_id = $1 AND document_type = $2 AND is_current = TRUE
       ORDER BY version_number DESC LIMIT 1
       FOR UPDATE`,
      [params.customerId, params.documentType],
      client,
    );

    const nextVersion = existingCurrent ? existingCurrent.version_number + 1 : 1;

    if (existingCurrent) {
      await pgExecute(
        `UPDATE customer_documents
         SET is_current = FALSE, upload_status = 'REPLACED', updated_at = NOW()
         WHERE id = $1`,
        [existingCurrent.id],
        client,
      );
    }

    const inserted = await pgQueryOne<{ id: number }>(
      `INSERT INTO customer_documents (
        customer_id, document_type, storage_path, file_name, file_type, file_size,
        upload_status, verification_status, uploaded_by, version_number, is_current,
        masked_id_number, consent_recorded
      ) VALUES ($1, $2, $3, $4, $5, $6, 'SUBMITTED', 'PENDING', $7, $8, TRUE, $9, $10)
      RETURNING id`,
      [
        params.customerId,
        params.documentType,
        params.storagePath,
        params.fileName,
        params.fileType,
        params.fileSize,
        getActorUserId(params.user),
        nextVersion,
        params.maskedIdNumber,
        Boolean(params.consentRecorded),
      ],
      client,
    );
    if (!inserted) {
      throw new Error('Failed to record uploaded KYC document metadata.');
    }

    if (params.consentRecorded) {
      await pgExecute(
        `UPDATE customers
         SET kyc_consent_given = TRUE, kyc_consent_at = COALESCE(kyc_consent_at, NOW())
         WHERE id = $1`,
        [params.customerId],
        client,
      );
    }

    await syncSimpleKycColumnsFromDocs(params.customerId, client);

    let updatedAddress: string | null = null;
    if (params.documentType === 'GAS_CYLINDER_BILL' && params.extractedAddress?.trim()) {
      const cleanAddr = params.extractedAddress.trim().slice(0, 400);
      const cleanPin =
        params.extractedPinCode && /^\d{6}$/.test(params.extractedPinCode.trim())
          ? params.extractedPinCode.trim()
          : null;
      await pgExecute(
        `UPDATE customers
         SET address = $1,
             pin_code = COALESCE($2, pin_code),
             updated_at = NOW()
         WHERE id = $3`,
        [cleanAddr, cleanPin, params.customerId],
        client,
      );
      updatedAddress = cleanAddr;
      await recordKycAudit(
        {
          customerId: params.customerId,
          documentId: inserted.id,
          user: params.user,
          action: 'ADDRESS_AUTO_FILLED_FROM_GAS_BILL',
          description: `Customer residential address updated automatically from uploaded Gas Cylinder Bill (${params.fileName}).`,
          ipAddress: params.ipAddress,
        },
        client,
      );
    }

    const evaluation = await recalculateAndSyncCustomerKyc(params.customerId, client);

    await recordKycAudit(
      {
        customerId: params.customerId,
        documentId: inserted.id,
        user: params.user,
        action: existingCurrent ? 'KYC_DOCUMENT_REPLACED' : 'KYC_DOCUMENT_UPLOADED',
        description: existingCurrent
          ? `Replaced ${params.documentType} with version v${nextVersion} (${params.fileName}) for verification.`
          : `Uploaded ${params.documentType} v1 (${params.fileName}) for verification.`,
        ipAddress: params.ipAddress,
      },
      client,
    );

    return { documentId: inserted.id, evaluation, updatedAddress };
}

export async function saveUploadedCustomerDocument(params: {
  customerId: number;
  documentType: string;
  storagePath: string;
  fileName: string;
  fileType: string;
  fileSize: number;
  maskedIdNumber: string | null;
  consentRecorded: boolean;
  extractedAddress?: string | null;
  extractedPinCode?: string | null;
  user: AuthUser;
  ipAddress?: string | null;
}) {
  return runPgTransaction(async (client) => saveUploadedCustomerDocumentInTx(params, client));
}

export function computeMissingMandatoryKycDocs(present: Iterable<string>): string[] {
  const presentSet = present instanceof Set ? present : new Set(present);
  const missing: string[] = [];
  if (!presentSet.has('AADHAAR_FRONT') && !presentSet.has('AADHAAR_BACK')) {
    missing.push('AADHAAR_FRONT');
  }
  if (!presentSet.has('GAS_CYLINDER_BILL')) {
    missing.push('GAS_CYLINDER_BILL');
  }
  return missing;
}

export async function getMissingMandatoryKycDocs(
  customerId: number,
  client?: PoolClient,
): Promise<string[]> {
  const rows = await pgQuery<{ document_type: string }>(
    `SELECT document_type
     FROM customer_documents
     WHERE customer_id = $1 AND is_current = TRUE AND upload_status != 'REMOVED'`,
    [customerId],
    client,
  );
  return computeMissingMandatoryKycDocs(rows.map((r) => r.document_type));
}

export async function getMissingMandatoryKycDocsMap(
  customerIds: number[],
  client?: PoolClient,
): Promise<Map<number, string[]>> {
  const result = new Map<number, string[]>();
  const uniqueIds = Array.from(new Set(customerIds.filter((id) => Number.isFinite(id) && id > 0)));
  if (uniqueIds.length === 0) return result;

  const docsByCustomer = new Map<number, Set<string>>();
  for (const id of uniqueIds) {
    docsByCustomer.set(id, new Set<string>());
  }

  const rows = await pgQuery<{ customer_id: number; document_type: string }>(
    `SELECT DISTINCT customer_id, document_type
     FROM customer_documents
     WHERE customer_id = ANY($1::bigint[]) AND is_current = TRUE AND upload_status != 'REMOVED'`,
    [uniqueIds],
    client,
  );

  for (const r of rows) {
    docsByCustomer.get(r.customer_id)?.add(r.document_type);
  }
  for (const id of uniqueIds) {
    result.set(id, computeMissingMandatoryKycDocs(docsByCustomer.get(id) ?? []));
  }
  return result;
}

export async function removePendingCustomerDocument(params: {
  documentId: number;
  user: AuthUser;
  ipAddress?: string | null;
}) {
  const outcome = await runPgTransaction(async (client) => {
    const doc = await pgQueryOne<{
      id: number;
      customer_id: number;
      document_type: string;
      file_name: string;
      storage_path: string;
      verification_status: string;
      is_current: boolean | number;
    }>(
      `SELECT id, customer_id, document_type, file_name, storage_path, verification_status, is_current
       FROM customer_documents WHERE id = $1 FOR UPDATE`,
      [params.documentId],
      client,
    );

    if (!doc) throw new Error('Document not found');
    if (doc.verification_status === 'APPROVED') {
      throw new Error('Approved KYC documents cannot be deleted. Upload a replacement version instead.');
    }

    await pgExecute(
      `UPDATE customer_documents
       SET is_current = FALSE, upload_status = 'REMOVED', updated_at = NOW()
       WHERE id = $1`,
      [doc.id],
      client,
    );

    if (doc.document_type === 'AADHAAR_FRONT' || doc.document_type === 'AADHAAR_BACK') {
      const remaining = await pgQueryOne<{ id: number }>(
        `SELECT id FROM customer_documents
         WHERE customer_id = $1 AND document_type IN ('AADHAAR_FRONT','AADHAAR_BACK')
           AND is_current = TRUE AND upload_status != 'REMOVED'`,
        [doc.customer_id],
        client,
      );
      if (!remaining) {
        await pgExecute(
          `UPDATE customers
           SET aadhaar_kyc_status = 'NOT_SUBMITTED', aadhaar_rejection_reason = NULL,
               aadhaar_updated_at = NOW(), aadhaar_verified_by = NULL
           WHERE id = $1`,
          [doc.customer_id],
          client,
        );
      } else {
        await syncSimpleKycColumnsFromDocs(doc.customer_id, client);
      }
    } else if (doc.document_type === 'PAN_CARD') {
      await pgExecute(
        `UPDATE customers
         SET pan_kyc_status = 'NOT_SUBMITTED', pan_rejection_reason = NULL,
             pan_updated_at = NOW(), pan_verified_by = NULL
         WHERE id = $1`,
        [doc.customer_id],
        client,
      );
    }

    const evaluation = await recalculateAndSyncCustomerKyc(doc.customer_id, client);

    await recordKycAudit(
      {
        customerId: doc.customer_id,
        documentId: doc.id,
        user: params.user,
        action: 'KYC_DOCUMENT_REMOVED',
        description: `Removed unapproved ${doc.document_type} (${doc.file_name}).`,
        ipAddress: params.ipAddress,
      },
      client,
    );

    return { evaluation, storagePath: doc.storage_path };
  });

  // Delete binary from private storage ONLY after the database transaction commits.
  try {
    await deletePrivateKycFile(outcome.storagePath);
  } catch {
    // Ignore if file already absent
  }

  return { evaluation: outcome.evaluation };
}

export async function reviewCustomerDocument(params: {
  documentId: number;
  decision: 'UNDER_REVIEW' | 'APPROVED' | 'REJECTED';
  rejectionReason?: string | null;
  requestReupload?: boolean;
  user: AuthUser;
  ipAddress?: string | null;
}) {
  return runPgTransaction(async (client) => {
    const doc = await pgQueryOne<{
      id: number;
      customer_id: number;
      customer_name: string;
      document_type: string;
      version_number: number;
      upload_status: string;
    }>(
      `SELECT cd.*, c.full_name as customer_name
       FROM customer_documents cd
       JOIN customers c ON c.id = cd.customer_id
       WHERE cd.id = $1 AND cd.is_current = TRUE
       FOR UPDATE OF cd`,
      [params.documentId],
      client,
    );

    if (!doc || doc.upload_status === 'REMOVED') {
      throw new Error('Active KYC document not found.');
    }

    if (params.decision === 'REJECTED' && (!params.rejectionReason || params.rejectionReason.trim().length < 5)) {
      throw new Error('A clear rejection reason (minimum 5 characters) is required.');
    }

    const reasonText =
      params.decision === 'REJECTED'
        ? `${params.rejectionReason!.trim()}${params.requestReupload ? ' (Re-upload requested)' : ''}`
        : null;

    const stampVerifiedAt = params.decision === 'APPROVED' || params.decision === 'REJECTED';
    await pgExecute(
      `UPDATE customer_documents
       SET verification_status = $1, rejection_reason = $2,
           verified_by = $3,
           verified_at = CASE WHEN $5::boolean THEN NOW() ELSE verified_at END,
           updated_at = NOW()
       WHERE id = $4`,
      [params.decision, reasonText, getActorUserId(params.user), doc.id, stampVerifiedAt],
      client,
    );

    await syncSimpleKycColumnsFromDocs(doc.customer_id, client);
    const evaluation = await recalculateAndSyncCustomerKyc(doc.customer_id, client);

    const action =
      params.decision === 'APPROVED'
        ? 'KYC_DOCUMENT_APPROVED'
        : params.decision === 'REJECTED'
          ? params.requestReupload
            ? 'KYC_REUPLOAD_REQUESTED'
            : 'KYC_DOCUMENT_REJECTED'
          : 'KYC_DOCUMENT_UNDER_REVIEW';

    const description =
      params.decision === 'APPROVED'
        ? `Approved ${doc.document_type} (v${doc.version_number}). Customer KYC status: ${evaluation.overallStatus}.`
        : params.decision === 'REJECTED'
          ? `Rejected ${doc.document_type} (v${doc.version_number}). Reason: ${reasonText}`
          : `Marked ${doc.document_type} (v${doc.version_number}) as Under Review.`;

    await recordKycAudit(
      {
        customerId: doc.customer_id,
        documentId: doc.id,
        user: params.user,
        action,
        description,
        ipAddress: params.ipAddress,
      },
      client,
    );

    if (params.decision === 'REJECTED' || evaluation.overallStatus === 'VERIFIED') {
      await pgExecute(
        `INSERT INTO notifications (type, title, message, severity, related_entity_type, related_entity_id)
         VALUES ('SYSTEM', $1, $2, $3, 'customers', $4)`,
        [
          evaluation.overallStatus === 'VERIFIED'
            ? `KYC Verified — ${doc.customer_name}`
            : `KYC Document Rejected — ${doc.customer_name}`,
          description,
          evaluation.overallStatus === 'VERIFIED' ? 'SUCCESS' : 'WARNING',
          doc.customer_id,
        ],
        client,
      );
    }

    return { evaluation };
  });
}

export async function updateSimpleCustomerKycStatus(params: {
  customerId: number;
  documentCategory: 'AADHAAR' | 'GAS_BILL' | 'PAN';
  status: SimpleKycStatus;
  rejectionReason?: string | null;
  idNumber?: string | null;
  user: AuthUser;
  ipAddress?: string | null;
}) {
  return runPgTransaction(async (client) => {
    const customer = await pgQueryOne<{ id: number; full_name: string }>(
      'SELECT id, full_name FROM customers WHERE id = $1 FOR UPDATE',
      [params.customerId],
      client,
    );
    if (!customer) {
      throw new Error('Customer not found');
    }

    const masked = params.idNumber?.trim()
      ? params.documentCategory === 'AADHAAR'
        ? maskAadhaarNumber(params.idNumber)
        : params.documentCategory === 'PAN'
          ? maskPanNumber(params.idNumber)
          : maskOptionalIdForDocument('GAS_CYLINDER_BILL', params.idNumber)
      : null;

    const actorId = getActorUserId(params.user);
    const cleanReason =
      params.status === 'REJECTED' && params.rejectionReason && params.rejectionReason.trim()
        ? params.rejectionReason.trim()
        : null;

    if (params.documentCategory === 'AADHAAR') {
      await pgExecute(
        `UPDATE customers
         SET aadhaar_kyc_status = $1,
             aadhaar_masked_number = COALESCE($2, aadhaar_masked_number),
             aadhaar_rejection_reason = $3,
             aadhaar_updated_at = NOW(),
             aadhaar_verified_by = $4
         WHERE id = $5`,
        [
          params.status,
          masked,
          cleanReason,
          params.status === 'NOT_SUBMITTED' ? null : actorId,
          params.customerId,
        ],
        client,
      );

      if (params.status !== 'NOT_SUBMITTED') {
        const docStatus = simpleStatusToDocVerification(params.status);
        const stampVerifiedAt = docStatus === 'APPROVED' || docStatus === 'REJECTED';
        await pgExecute(
          `UPDATE customer_documents
           SET verification_status = $1,
               rejection_reason = $2,
               verified_by = $3,
               verified_at = CASE WHEN $6::boolean THEN NOW() ELSE verified_at END,
               masked_id_number = COALESCE($4, masked_id_number),
               updated_at = NOW()
           WHERE customer_id = $5 AND document_type IN ('AADHAAR_FRONT', 'AADHAAR_BACK')
             AND is_current = TRUE AND upload_status != 'REMOVED'`,
          [docStatus, cleanReason, actorId, masked, params.customerId, stampVerifiedAt],
          client,
        );
      }
    } else if (params.documentCategory === 'GAS_BILL') {
      const existingGas = await pgQueryOne<{ id: number }>(
        `SELECT id FROM customer_documents
         WHERE customer_id = $1 AND document_type = 'GAS_CYLINDER_BILL'
           AND is_current = TRUE AND upload_status != 'REMOVED'
         LIMIT 1`,
        [params.customerId],
        client,
      );
      if (!existingGas && params.status !== 'NOT_SUBMITTED') {
        throw new Error('Please upload the Gas Cylinder Bill document before updating its verification status.');
      }
      if (existingGas && params.status !== 'NOT_SUBMITTED') {
        const docStatus = simpleStatusToDocVerification(params.status);
        const stampVerifiedAt = docStatus === 'APPROVED' || docStatus === 'REJECTED';
        await pgExecute(
          `UPDATE customer_documents
           SET verification_status = $1,
               rejection_reason = $2,
               verified_by = $3,
               verified_at = CASE WHEN $6::boolean THEN NOW() ELSE verified_at END,
               masked_id_number = COALESCE($4, masked_id_number),
               updated_at = NOW()
           WHERE id = $5`,
          [docStatus, cleanReason, actorId, masked, existingGas.id, stampVerifiedAt],
          client,
        );
      }
    } else {
      await pgExecute(
        `UPDATE customers
         SET pan_kyc_status = $1,
             pan_masked_number = COALESCE($2, pan_masked_number),
             pan_rejection_reason = $3,
             pan_updated_at = NOW(),
             pan_verified_by = $4
         WHERE id = $5`,
        [
          params.status,
          masked,
          cleanReason,
          params.status === 'NOT_SUBMITTED' ? null : actorId,
          params.customerId,
        ],
        client,
      );

      if (params.status !== 'NOT_SUBMITTED') {
        const docStatus = simpleStatusToDocVerification(params.status);
        const stampVerifiedAt = docStatus === 'APPROVED' || docStatus === 'REJECTED';
        await pgExecute(
          `UPDATE customer_documents
           SET verification_status = $1,
               rejection_reason = $2,
               verified_by = $3,
               verified_at = CASE WHEN $6::boolean THEN NOW() ELSE verified_at END,
               masked_id_number = COALESCE($4, masked_id_number),
               updated_at = NOW()
           WHERE customer_id = $5 AND document_type = 'PAN_CARD'
             AND is_current = TRUE AND upload_status != 'REMOVED'`,
          [docStatus, cleanReason, actorId, masked, params.customerId, stampVerifiedAt],
          client,
        );
      }
    }

    const evaluation = await recalculateAndSyncCustomerKyc(params.customerId, client);

    const categoryLabel =
      params.documentCategory === 'AADHAAR'
        ? 'Aadhaar Card'
        : params.documentCategory === 'GAS_BILL'
          ? 'Gas Cylinder Bill'
          : 'PAN Card';

    await recordKycAudit(
      {
        customerId: params.customerId,
        user: params.user,
        action: `KYC_${params.documentCategory}_${params.status}`,
        description: `Updated ${categoryLabel} KYC status to ${params.status.replace(/_/g, ' ')}${cleanReason ? ` (Reason: ${cleanReason})` : ''}. Overall KYC: ${evaluation.overallStatus}.`,
        ipAddress: params.ipAddress,
      },
      client,
    );

    return getCustomerKycSummary(params.customerId, client);
  });
}
