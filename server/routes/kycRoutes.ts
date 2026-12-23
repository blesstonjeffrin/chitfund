import { Router } from 'express';
import multer from 'multer';
import { z } from 'zod';
import { pgExecute, pgQuery, pgQueryOne } from '../db/postgres';
import { KYC_MAX_FILE_SIZE_BYTES, KYC_MAX_INPUT_FILE_SIZE_BYTES } from '../../shared/kycEngine';
import {
  requireAuth,
  requirePermission,
  type AuthenticatedRequest,
} from '../security/auth';
import { createPgRateLimiter } from '../security/rateLimiter';
import {
  createSignedDocumentToken,
  deletePrivateKycFile,
  detectVerifiedMimeType,
  readPrivateKycFile,
  savePrivateKycFile,
  verifySignedDocumentToken,
} from '../services/kycStorageService';
import {
  getCustomerKycSummary,
  loadKycCategories,
  maskOptionalIdForDocument,
  recalculateAndSyncCustomerKyc,
  recordKycAudit,
  removePendingCustomerDocument,
  reviewCustomerDocument,
  saveUploadedCustomerDocument,
  updateSimpleCustomerKycStatus,
} from '../services/kycService';
import {
  extractAddressFromGasBillPdfBuffer,
  extractIdNumberFromPdfBuffer,
} from '../services/gasBillParser';
import { prepareCompressedDocumentBuffer } from '../services/documentCompressionService';

export const kycRouter = Router();

async function getConfiguredMaxFileSize(): Promise<number> {
  const row = await pgQueryOne<{ kyc_max_file_size_bytes?: number }>(
    'SELECT kyc_max_file_size_bytes FROM company_settings LIMIT 1',
  );
  const configured =
    row?.kyc_max_file_size_bytes && row.kyc_max_file_size_bytes > 0
      ? Number(row.kyc_max_file_size_bytes)
      : KYC_MAX_FILE_SIZE_BYTES;
  return Math.min(configured, KYC_MAX_FILE_SIZE_BYTES);
}

const uploadMiddleware = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: KYC_MAX_INPUT_FILE_SIZE_BYTES, // Accept up to 25 MB intake; compressed & capped at 2 MB before storage
    files: 1,
  },
});

kycRouter.get('/categories', requireAuth, requirePermission('kyc.view'), async (_req, res) => {
  res.json({
    categories: await loadKycCategories(),
    maxFileSizeBytes: await getConfiguredMaxFileSize(),
  });
});

kycRouter.post(
  '/categories',
  requireAuth,
  requirePermission('settings.manage'),
  async (req: AuthenticatedRequest, res) => {
    const schema = z.object({
      code: z
        .string()
        .trim()
        .min(2)
        .max(40)
        .regex(/^[A-Z0-9_]+$/),
      label: z.string().trim().min(2).max(120),
      description: z.string().max(300).default(''),
      isMandatoryByDefault: z.boolean().default(false),
      isAlternativeId: z.boolean().default(false),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid category payload', issues: parsed.error.issues });
      return;
    }

    const d = parsed.data;
    const dup = await pgQueryOne<{ id: number }>(
      'SELECT id FROM kyc_document_categories WHERE code = $1',
      [d.code],
    );
    if (dup) {
      res.status(409).json({ error: `Document category code "${d.code}" already exists.` });
      return;
    }

    const maxSortRow = await pgQueryOne<{ m: number }>(
      'SELECT COALESCE(MAX(sort_order), 0) as m FROM kyc_document_categories',
    );
    const maxSort = maxSortRow?.m ?? 0;

    const inserted = await pgQueryOne<{ id: number }>(
      `INSERT INTO kyc_document_categories (code, label, description, is_mandatory_by_default, is_alternative_id, is_active, sort_order)
       VALUES ($1, $2, $3, $4, $5, TRUE, $6)
       RETURNING id`,
      [d.code, d.label, d.description, d.isMandatoryByDefault, d.isAlternativeId, maxSort + 1],
    );

    res.status(201).json({ id: inserted?.id, categories: await loadKycCategories() });
  },
);

kycRouter.patch(
  '/categories/:id',
  requireAuth,
  requirePermission('settings.manage'),
  async (req, res) => {
    const id = Number(req.params.id);
    const schema = z.object({
      isMandatoryByDefault: z.boolean().optional(),
      isActive: z.boolean().optional(),
      label: z.string().min(2).max(120).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid category update' });
      return;
    }

    const existing = await pgQueryOne<{
      id: number;
      label: string;
      is_mandatory_by_default: boolean;
      is_active: boolean;
    }>('SELECT * FROM kyc_document_categories WHERE id = $1', [id]);
    if (!existing) {
      res.status(404).json({ error: 'Category not found' });
      return;
    }

    await pgExecute(
      `UPDATE kyc_document_categories
       SET label = $1, is_mandatory_by_default = $2, is_active = $3, updated_at = NOW()
       WHERE id = $4`,
      [
        parsed.data.label ?? existing.label,
        parsed.data.isMandatoryByDefault !== undefined
          ? parsed.data.isMandatoryByDefault
          : existing.is_mandatory_by_default,
        parsed.data.isActive !== undefined ? parsed.data.isActive : existing.is_active,
        id,
      ],
    );

    res.json({ categories: await loadKycCategories() });
  },
);

kycRouter.get(
  '/customers/:customerId',
  requireAuth,
  requirePermission('kyc.view'),
  async (req, res) => {
    const customerId = Number(req.params.customerId);
    try {
      const summary = await getCustomerKycSummary(customerId);
      res.json(summary);
    } catch (err) {
      res.status(404).json({ error: err instanceof Error ? err.message : 'Customer not found' });
    }
  },
);

kycRouter.patch(
  '/customers/:customerId/preferences',
  requireAuth,
  requirePermission('customers.manage'),
  async (req: AuthenticatedRequest, res) => {
    const customerId = Number(req.params.customerId);
    const schema = z.object({
      identityMode: z.enum(['AADHAAR_AND_PAN', 'ALTERNATIVE_ID_AND_PAN']),
      alternativeIdType: z.string().max(40).optional().nullable(),
      consentGiven: z.boolean().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid KYC identity preference', issues: parsed.error.issues });
      return;
    }

    const customer = await pgQueryOne<{ id: number }>('SELECT id FROM customers WHERE id = $1', [
      customerId,
    ]);
    if (!customer) {
      res.status(404).json({ error: 'Customer not found' });
      return;
    }

    const d = parsed.data;
    await pgExecute(
      `UPDATE customers
       SET kyc_identity_mode = $1, kyc_alternative_id_type = $2,
           kyc_consent_given = COALESCE($3::boolean, kyc_consent_given),
           kyc_consent_at = CASE WHEN $4::boolean AND kyc_consent_at IS NULL THEN NOW() ELSE kyc_consent_at END,
           updated_at = NOW()
       WHERE id = $5`,
      [
        d.identityMode,
        d.identityMode === 'ALTERNATIVE_ID_AND_PAN' ? d.alternativeIdType || 'PASSPORT' : null,
        d.consentGiven ?? null,
        Boolean(d.consentGiven),
        customerId,
      ],
    );

    const evaluation = await recalculateAndSyncCustomerKyc(customerId);
    await recordKycAudit({
      customerId,
      user: req.user,
      action: 'KYC_PREFERENCES_UPDATED',
      description: `Identity verification mode set to ${d.identityMode}${
        d.identityMode === 'ALTERNATIVE_ID_AND_PAN'
          ? ` (${d.alternativeIdType || 'PASSPORT'})`
          : ''
      }.`,
      ipAddress: req.ip,
    });

    res.json({ evaluation });
  },
);

kycRouter.patch(
  '/customers/:customerId/status',
  requireAuth,
  requirePermission('kyc.verify'),
  async (req: AuthenticatedRequest, res) => {
    const customerId = Number(req.params.customerId);
    const schema = z.object({
      documentCategory: z.enum(['AADHAAR', 'GAS_BILL', 'PAN']),
      status: z.enum(['NOT_SUBMITTED', 'PENDING_VERIFICATION', 'VERIFIED', 'REJECTED']),
      rejectionReason: z.string().max(500).optional().nullable(),
      idNumber: z.string().max(40).optional().nullable(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid KYC status update payload', issues: parsed.error.issues });
      return;
    }

    try {
      const summary = await updateSimpleCustomerKycStatus({
        customerId,
        documentCategory: parsed.data.documentCategory,
        status: parsed.data.status,
        rejectionReason: parsed.data.rejectionReason,
        idNumber: parsed.data.idNumber,
        user: req.user!,
        ipAddress: req.ip,
      });
      res.json(summary);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to update KYC status';
      res.status(message === 'Customer not found' ? 404 : 400).json({ error: message });
    }
  },
);

kycRouter.post(
  '/customers/:customerId/documents',
  requireAuth,
  requirePermission('customers.manage'),
  uploadMiddleware.single('file'),
  async (req: AuthenticatedRequest, res) => {
    const customerId = Number(req.params.customerId);
    const customer = await pgQueryOne<{ id: number }>('SELECT id FROM customers WHERE id = $1', [
      customerId,
    ]);
    if (!customer) {
      res.status(404).json({ error: 'Customer not found' });
      return;
    }

    if (!req.file) {
      res.status(400).json({ error: 'Document file is required.' });
      return;
    }

    const maxBytes = await getConfiguredMaxFileSize();
    const documentType = String(req.body.documentType || '').trim().toUpperCase();
    const consentRecorded =
      req.body.consentGiven === 'true' || req.body.consentGiven === true || req.body.consentGiven === '1';
    const rawIdNumber = req.body.idNumber ? String(req.body.idNumber) : null;
    const rawExtractedAddress = req.body.extractedAddress ? String(req.body.extractedAddress).trim() : '';
    const rawExtractedPin = req.body.extractedPinCode ? String(req.body.extractedPinCode).trim() : '';

    if (!consentRecorded) {
      res.status(400).json({
        error: 'Customer consent must be confirmed before collecting and storing identity documents.',
      });
      return;
    }

    const categories = await loadKycCategories();
    if (!categories.some((c) => c.code === documentType && c.isActive)) {
      res.status(400).json({ error: `Unsupported or inactive document category: ${documentType}` });
      return;
    }

    let uploadedStoragePath: string | null = null;
    try {
      const verifiedMime = detectVerifiedMimeType(
        req.file.buffer,
        req.file.mimetype,
        req.file.originalname,
      );

      let resolvedRawIdNumber = rawIdNumber?.trim() || null;
      if (
        !resolvedRawIdNumber &&
        verifiedMime === 'application/pdf' &&
        (documentType === 'AADHAAR_FRONT' || documentType === 'AADHAAR_BACK' || documentType === 'PAN_CARD')
      ) {
        resolvedRawIdNumber = extractIdNumberFromPdfBuffer(req.file.buffer, documentType);
      }
      const maskedIdNumber = maskOptionalIdForDocument(documentType, resolvedRawIdNumber);

      let resolvedBillAddress = rawExtractedAddress || null;
      let resolvedBillPin = rawExtractedPin || null;
      if (documentType === 'GAS_CYLINDER_BILL' && !resolvedBillAddress && verifiedMime === 'application/pdf') {
        const parsedPdf = extractAddressFromGasBillPdfBuffer(req.file.buffer);
        if (parsedPdf?.address) {
          resolvedBillAddress = parsedPdf.address;
          resolvedBillPin = resolvedBillPin || parsedPdf.pinCode || null;
        }
      }

      const compressed = prepareCompressedDocumentBuffer({
        buffer: req.file.buffer,
        mimeType: verifiedMime,
        maxBytes,
      });

      uploadedStoragePath = await savePrivateKycFile({
        customerId,
        documentType,
        mimeType: verifiedMime,
        buffer: compressed.buffer,
      });

      const outcome = await saveUploadedCustomerDocument({
        customerId,
        documentType,
        storagePath: uploadedStoragePath,
        fileName: req.file.originalname.replace(/[^\w.\-\s()]/g, '_').slice(0, 180),
        fileType: verifiedMime,
        fileSize: compressed.buffer.length,
        maskedIdNumber,
        consentRecorded,
        extractedAddress: resolvedBillAddress,
        extractedPinCode: resolvedBillPin,
        user: req.user!,
        ipAddress: req.ip,
      });

      res.status(201).json({ ...outcome, detectedIdNumber: maskedIdNumber });
    } catch (err) {
      // Safe compensating cleanup: only delete the newly created object key if DB metadata failed.
      if (uploadedStoragePath) {
        try {
          await deletePrivateKycFile(uploadedStoragePath);
        } catch {
          // Best-effort cleanup
        }
      }
      res.status(400).json({ error: err instanceof Error ? err.message : 'Document upload failed.' });
    }
  },
);

kycRouter.delete(
  '/documents/:documentId',
  requireAuth,
  requirePermission('customers.manage'),
  async (req: AuthenticatedRequest, res) => {
    const documentId = Number(req.params.documentId);
    try {
      const outcome = await removePendingCustomerDocument({
        documentId,
        user: req.user!,
        ipAddress: req.ip,
      });
      res.json(outcome);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to remove document.' });
    }
  },
);

kycRouter.post(
  '/documents/:documentId/review',
  requireAuth,
  requirePermission('kyc.verify'),
  async (req: AuthenticatedRequest, res) => {
    const documentId = Number(req.params.documentId);
    const schema = z.object({
      decision: z.enum(['UNDER_REVIEW', 'APPROVED', 'REJECTED']),
      rejectionReason: z.string().max(500).optional().nullable(),
      requestReupload: z.boolean().optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid verification decision', issues: parsed.error.issues });
      return;
    }

    try {
      const outcome = await reviewCustomerDocument({
        documentId,
        decision: parsed.data.decision,
        rejectionReason: parsed.data.rejectionReason,
        requestReupload: parsed.data.requestReupload,
        user: req.user!,
        ipAddress: req.ip,
      });
      res.json(outcome);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Verification failed' });
    }
  },
);

kycRouter.post(
  '/documents/:documentId/signed-url',
  requireAuth,
  requirePermission('kyc.view'),
  async (req: AuthenticatedRequest, res) => {
    const documentId = Number(req.params.documentId);
    const doc = await pgQueryOne<{
      id: number;
      customer_id: number;
      document_type: string;
      file_type: string;
      upload_status: string;
    }>(
      `SELECT id, customer_id, document_type, file_type, upload_status
       FROM customer_documents WHERE id = $1 AND upload_status != 'REMOVED'`,
      [documentId],
    );

    if (!doc) {
      res.status(404).json({ error: 'Document not found' });
      return;
    }

    const { token, expiresAt } = createSignedDocumentToken(doc.id, req.user!.id);

    await recordKycAudit({
      customerId: doc.customer_id,
      documentId: doc.id,
      user: req.user,
      action: 'KYC_DOCUMENT_PREVIEWED',
      description: `Generated short-lived signed preview URL for ${doc.document_type}.`,
      ipAddress: req.ip,
    });

    res.json({
      signedUrl: `/api/kyc/documents/${doc.id}/file?token=${encodeURIComponent(token)}`,
      expiresAt,
      fileType: doc.file_type,
    });
  },
);

const kycFileAccessRateLimiter = createPgRateLimiter([
  {
    namespace: 'kyc_file_stream',
    windowSeconds: 300,
    maxRequests: 60,
    keyParts: (req) => [(req as AuthenticatedRequest).user?.id],
  },
]);

kycRouter.get(
  '/documents/:documentId/file',
  requireAuth,
  requirePermission('kyc.view'),
  kycFileAccessRateLimiter,
  async (req: AuthenticatedRequest, res) => {
    const documentId = Number(req.params.documentId);
    const token = String(req.query.token || '');
    if (!token) {
      res.status(403).json({ error: 'Signed access token is required to retrieve private documents.' });
      return;
    }

    try {
      const payload = verifySignedDocumentToken(token, documentId);
      if (payload.userId !== req.user!.id) {
        res.status(403).json({ error: 'Signed token does not belong to the active administrator session.' });
        return;
      }

      const doc = await pgQueryOne<{
        id: number;
        storage_path: string;
        file_name: string;
        file_type: string;
        upload_status: string;
      }>(
        `SELECT id, storage_path, file_name, file_type, upload_status
         FROM customer_documents WHERE id = $1 AND upload_status != 'REMOVED'`,
        [documentId],
      );

      if (!doc) {
        res.status(404).json({ error: 'Document not found' });
        return;
      }

      const buffer = await readPrivateKycFile(doc.storage_path);
      res.setHeader('Content-Type', doc.file_type);
      res.setHeader('Content-Length', String(buffer.length));
      res.setHeader('Content-Disposition', `inline; filename="${doc.file_name}"`);
      res.setHeader('Cache-Control', 'private, no-store, no-cache, must-revalidate');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('X-Frame-Options', 'SAMEORIGIN');
      res.setHeader('Content-Security-Policy', "frame-ancestors 'self'");
      res.send(buffer);
    } catch (err) {
      res.status(403).json({ error: err instanceof Error ? err.message : 'Unauthorized document access' });
    }
  },
);

kycRouter.get('/queue', requireAuth, requirePermission('kyc.view'), async (req, res) => {
  const filter = String(req.query.status || 'ALL').toUpperCase();

  const summaryRow = await pgQueryOne<{
    verified_count: number;
    pending_verification_count: number;
    rejected_documents_count: number;
    incomplete_count: number;
  }>(`
    SELECT
      (SELECT COUNT(*) FROM customers WHERE kyc_status = 'VERIFIED') AS verified_count,
      (SELECT COUNT(*) FROM customers WHERE kyc_status IN ('PENDING_VERIFICATION', 'UNDER_REVIEW')) AS pending_verification_count,
      (SELECT COUNT(*) FROM customer_documents WHERE is_current = TRUE AND upload_status != 'REMOVED' AND verification_status = 'REJECTED') AS rejected_documents_count,
      (SELECT COUNT(*) FROM customers WHERE kyc_status IN ('NOT_SUBMITTED', 'INCOMPLETE')) AS incomplete_count
  `);

  const summary = {
    verifiedCount: summaryRow?.verified_count ?? 0,
    pendingVerificationCount: summaryRow?.pending_verification_count ?? 0,
    rejectedDocumentsCount: summaryRow?.rejected_documents_count ?? 0,
    incompleteCount: summaryRow?.incomplete_count ?? 0,
  };

  let statusWhere = `WHERE EXISTS (SELECT 1 FROM customer_documents cd2 WHERE cd2.customer_id = c.id AND cd2.is_current = TRUE AND cd2.upload_status != 'REMOVED')`;

  if (filter === 'PENDING') {
    statusWhere += ` AND c.kyc_status = 'PENDING_VERIFICATION'`;
  } else if (filter === 'UNDER_REVIEW') {
    statusWhere += ` AND c.kyc_status = 'UNDER_REVIEW'`;
  } else if (filter === 'APPROVED') {
    statusWhere += ` AND c.kyc_status = 'VERIFIED'`;
  } else if (filter === 'REJECTED') {
    statusWhere += ` AND c.kyc_status = 'REJECTED'`;
  }

  const rows = await pgQuery(
    `SELECT c.id as customer_id, c.customer_code, c.full_name as customer_name, c.kyc_status,
            MAX(cd.uploaded_at) as submitted_date,
            COUNT(cd.id) as document_count,
            SUM(CASE WHEN cd.verification_status = 'APPROVED' THEN 1 ELSE 0 END) as approved_count,
            SUM(CASE WHEN cd.verification_status = 'REJECTED' THEN 1 ELSE 0 END) as rejected_count,
            STRING_AGG(cd.document_type, ', ') as document_types
     FROM customers c
     JOIN customer_documents cd ON cd.customer_id = c.id AND cd.is_current = TRUE AND cd.upload_status != 'REMOVED'
     ${statusWhere}
     GROUP BY c.id, c.customer_code, c.full_name, c.kyc_status
     ORDER BY MAX(cd.uploaded_at) DESC`,
  );

  res.json({ summary, queue: rows });
});
