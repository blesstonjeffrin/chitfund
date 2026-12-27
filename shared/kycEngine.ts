import type {
  CustomerKycStatus,
  KycDocumentCategory,
  KycIdentityMode,
  KycVerificationStatus,
} from './types';

export const KYC_MAX_FILE_SIZE_BYTES = 2 * 1024 * 1024; // 2 MB compressed storage target
export const KYC_MAX_INPUT_FILE_SIZE_BYTES = 25 * 1024 * 1024; // Accept up to 25 MB input before compression
export const KYC_ALLOWED_MIME_TYPES = ['image/jpeg', 'image/png', 'application/pdf'] as const;
export const KYC_ALLOWED_EXTENSIONS = ['.jpg', '.jpeg', '.png', '.pdf'] as const;

export const DEFAULT_KYC_CATEGORIES: Array<Omit<KycDocumentCategory, 'id'>> = [
  {
    code: 'AADHAAR_FRONT',
    label: 'Aadhaar Card',
    description: 'Optional front image or PDF of Aadhaar card.',
    isMandatoryByDefault: false,
    isAlternativeId: false,
    isActive: true,
    sortOrder: 1,
  },
  {
    code: 'GAS_CYLINDER_BILL',
    label: 'Gas Cylinder Bill',
    description: 'Optional LPG / gas cylinder bill used to auto-fill residential address.',
    isMandatoryByDefault: false,
    isAlternativeId: false,
    isActive: true,
    sortOrder: 2,
  },
  {
    code: 'PAN_CARD',
    label: 'PAN Card',
    description: 'Optional Permanent Account Number (PAN) card.',
    isMandatoryByDefault: false,
    isAlternativeId: false,
    isActive: true,
    sortOrder: 3,
  },
  {
    code: 'AADHAAR_BACK',
    label: 'Aadhaar Card – Back',
    description: 'Optional back image or PDF of Aadhaar card.',
    isMandatoryByDefault: false,
    isAlternativeId: false,
    isActive: true,
    sortOrder: 4,
  },
  {
    code: 'PASSPORT',
    label: 'Passport (Alternative ID)',
    description: 'Accepted statutory identity & address document when Aadhaar is not provided.',
    isMandatoryByDefault: false,
    isAlternativeId: true,
    isActive: true,
    sortOrder: 5,
  },
  {
    code: 'VOTER_ID',
    label: 'Voter ID / EPIC (Alternative ID)',
    description: 'Accepted government identity document when Aadhaar is not provided.',
    isMandatoryByDefault: false,
    isAlternativeId: true,
    isActive: true,
    sortOrder: 6,
  },
  {
    code: 'DRIVING_LICENSE',
    label: 'Driving License (Alternative ID)',
    description: 'Accepted government photo ID when Aadhaar is not provided.',
    isMandatoryByDefault: false,
    isAlternativeId: true,
    isActive: true,
    sortOrder: 7,
  },
  {
    code: 'ADDRESS_PROOF',
    label: 'Utility Bill / Address Proof',
    description: 'Optional supplementary proof of current residence.',
    isMandatoryByDefault: false,
    isAlternativeId: false,
    isActive: true,
    sortOrder: 8,
  },
  {
    code: 'BANK_PASSBOOK',
    label: 'Bank Passbook / Cancelled Cheque',
    description: 'Optional bank account verification for payouts.',
    isMandatoryByDefault: false,
    isAlternativeId: false,
    isActive: true,
    sortOrder: 9,
  },
];

/**
 * Masks an Aadhaar number so only the last 4 digits are retained/shown (XXXX-XXXX-1234).
 */
export function maskAadhaarNumber(input: string): string {
  const digits = input.replace(/\D/g, '');
  if (digits.length !== 12) {
    throw new Error('Aadhaar number must contain exactly 12 digits.');
  }
  return `XXXX-XXXX-${digits.slice(-4)}`;
}

/**
 * Masks a PAN number (e.g., ABCDE1234F -> ABXXX1234F) after format validation.
 */
export function maskPanNumber(input: string): string {
  const normalized = input.trim().toUpperCase();
  if (!/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(normalized)) {
    throw new Error('PAN must match standard 10-character format (e.g., ABCDE1234F).');
  }
  return `${normalized.slice(0, 2)}XXX${normalized.slice(5)}`;
}

/**
 * Masks generic government document reference numbers keeping only the last 4 characters.
 */
export function maskGenericIdNumber(input: string): string {
  const cleaned = input.trim().replace(/\s+/g, '');
  if (cleaned.length <= 4) return 'XXXX';
  return `${'X'.repeat(Math.min(8, cleaned.length - 4))}${cleaned.slice(-4)}`;
}

export interface KycStatusDocInput {
  documentType: string;
  verificationStatus: KycVerificationStatus;
  uploadStatus: 'UPLOADED' | 'SUBMITTED' | 'REPLACED' | 'REMOVED';
}

export interface KycEvaluationResult {
  overallStatus: CustomerKycStatus;
  requiredDocumentCodes: string[];
  approvedRequiredCount: number;
  uploadedRequiredCount: number;
  completionPercentage: number;
  pendingDocuments: string[];
  rejectedDocuments: string[];
}

/**
 * Determines required documents for a customer:
 * Aadhaar Card, Gas Cylinder Bill, and PAN Card are optional.
 */
export function getRequiredDocumentCodes(params: {
  identityMode: KycIdentityMode;
  alternativeIdType?: string | null;
  categories: Array<{ code: string; isMandatoryByDefault: boolean; isAlternativeId: boolean; isActive: boolean }>;
}): string[] {
  const active = params.categories.filter((c) => c.isActive);
  const optionalCodes = new Set(['AADHAAR_FRONT', 'AADHAAR_BACK', 'GAS_CYLINDER_BILL', 'PAN_CARD']);
  const required = new Set<string>();

  if (params.identityMode === 'ALTERNATIVE_ID_AND_PAN') {
    const altCode =
      params.alternativeIdType && active.some((c) => c.code === params.alternativeIdType && c.isAlternativeId)
        ? params.alternativeIdType
        : 'PASSPORT';
    required.add(altCode);
  }
  for (const cat of active) {
    if (cat.isMandatoryByDefault && !optionalCodes.has(cat.code)) {
      required.add(cat.code);
    }
  }

  return Array.from(required);
}

export interface ParsedGasBillAddress {
  address: string;
  pinCode?: string;
}

/**
 * Extracts a 12-digit Indian Aadhaar number from OCR or PDF text, ignoring 16-digit VIDs and masked values.
 */
export function extractAadhaarNumberFromText(rawText: string): string | null {
  const normalized = rawText.replace(/\r/g, '\n').trim();
  if (!normalized) return null;

  const lines = normalized.split('\n');
  let bestDigits: string | null = null;
  let bestScore = -1;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (/\b(?:vid|virtual\s*id|enrol(?:lment)?|ack(?:nowledgement)?)\b/i.test(line)) {
      continue;
    }

    const regex = /(?:^|[^\d])([2-9]\d{3}[\s-]?\d{4}[\s-]?\d{4})(?=$|[^\d])/g;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(line)) !== null) {
      const digits = match[1].replace(/\D/g, '');
      if (digits.length !== 12) continue;

      const context = `${lines[i - 1] || ''} ${line} ${lines[i + 1] || ''}`;
      let score = 1;
      if (/\b(?:aadhaar|uidai|unique\s*identification|your\s*aadhaar)\b/i.test(context)) {
        score += 10;
      }
      if (/[\s-]/.test(match[1])) {
        score += 3;
      }
      if (score > bestScore) {
        bestScore = score;
        bestDigits = digits;
      }
    }
  }

  return bestDigits;
}

/**
 * Extracts a 10-character Indian PAN number (e.g., ABCDE1234F) from OCR or PDF text.
 */
export function extractPanNumberFromText(rawText: string): string | null {
  const upper = rawText.replace(/\r/g, '\n').toUpperCase().trim();
  if (!upper) return null;

  const lines = upper.split('\n');
  let bestPan: string | null = null;
  let bestScore = -1;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const regex = /(?:^|[^A-Z0-9])([A-Z]{5}\s*[0-9]{4}\s*[A-Z])(?=$|[^A-Z0-9])/g;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(line)) !== null) {
      const candidate = match[1].replace(/\s+/g, '');
      if (!/^[A-Z]{5}[0-9]{4}[A-Z]$/.test(candidate)) continue;

      const context = `${lines[i - 1] || ''} ${line} ${lines[i + 1] || ''}`;
      let score = 1;
      if (/[PCHFATBLJG]/.test(candidate[3])) score += 4;
      if (/\b(?:pan|permanent\s*account|income\s*tax)\b/i.test(context)) score += 10;

      if (score > bestScore) {
        bestScore = score;
        bestPan = candidate;
      }
    }
  }

  return bestPan;
}

const GAS_BILL_STOP_LABELS = /^(?:mobile|phone|tel|email|gstin|sv\s*no|cash\s*memo|invoice|bill\s*(?:no|date)|order|refill|cylinder|qty|amount|total|rs\.?|inr|cgst|sgst|distributor|agency|consumer\s*(?:no|id|number)|lpg\s*id|aadhaar|pan\b)/i;

/**
 * Extracts residential address (and optional 6-digit PIN code) from Gas Cylinder Bill text.
 */
export function extractAddressFromGasBillText(rawText: string): ParsedGasBillAddress | null {
  const normalized = rawText
    .replace(/\r/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .trim();
  if (!normalized) return null;

  const lines = normalized
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

  // Strategy 1: Explicit Address / Delivery Address / Consumer Address label
  for (let i = 0; i < lines.length; i += 1) {
    const labelMatch = lines[i].match(
      /^(?:delivery\s+address|consumer\s+address|customer\s+address|billing\s+address|res(?:idential)?\.?\s*address|address(?:\s*&\s*phone)?)\s*[:\-–]\s*(.*)$/i,
    );
    if (!labelMatch) continue;

    const collected: string[] = [];
    const inlineRest = labelMatch[1].trim();
    if (inlineRest) {
      const strippedInline = inlineRest.replace(/\b(?:mob(?:ile)?|ph(?:one)?|tel)\b.*$/i, '').trim();
      if (strippedInline) collected.push(strippedInline);
    }

    for (let j = i + 1; j < Math.min(lines.length, i + 6); j += 1) {
      const nextLine = lines[j];
      if (GAS_BILL_STOP_LABELS.test(nextLine)) break;
      const cleaned = nextLine.replace(/\b(?:mob(?:ile)?|ph(?:one)?|tel)\s*[:\-]?\s*\+?[\d\s-]{8,}.*$/i, '').trim();
      if (cleaned) collected.push(cleaned);
      if (/\b[1-9]\d{5}\b/.test(cleaned)) break;
    }

    const combined = collected.join(', ').replace(/\s*,\s*,+/g, ', ').replace(/^,\s*|,\s*$/g, '').trim();
    if (combined.length >= 6) {
      const pinMatch = combined.match(/\b([1-9]\d{5})\b/);
      return { address: combined.slice(0, 400), pinCode: pinMatch?.[1] };
    }
  }

  // Strategy 2: Pin-code window fallback for bills without explicit "Address:" prefix
  const pinIdx = lines.findIndex((l) => /\b[1-9]\d{5}\b/.test(l) && !/^(?:gstin|hsn|sac|order|invoice|cash\s*memo)/i.test(l));
  if (pinIdx >= 0) {
    const sliceStart = Math.max(0, pinIdx - 2);
    const candidateLines = lines
      .slice(sliceStart, pinIdx + 1)
      .filter((l) => !GAS_BILL_STOP_LABELS.test(l) && !/^(?:indane|bharat\s*gas|hp\s*gas|indian\s*oil|tax\s*invoice|cash\s*memo)/i.test(l));
    const combined = candidateLines.join(', ').replace(/\s*,\s*,+/g, ', ').trim();
    if (combined.length >= 8) {
      const pinMatch = combined.match(/\b([1-9]\d{5})\b/);
      return { address: combined.slice(0, 400), pinCode: pinMatch?.[1] };
    }
  }

  return null;
}

/**
 * Computes overall Customer KYC Status & completion percentage deterministically.
 * Only marks VERIFIED when ALL required and applicable documents are APPROVED.
 */
export function evaluateCustomerKycStatus(params: {
  identityMode: KycIdentityMode;
  alternativeIdType?: string | null;
  categories: Array<{ code: string; isMandatoryByDefault: boolean; isAlternativeId: boolean; isActive: boolean }>;
  currentDocuments: KycStatusDocInput[];
}): KycEvaluationResult {
  const requiredCodes = getRequiredDocumentCodes(params);
  const activeDocs = params.currentDocuments.filter((d) => d.uploadStatus !== 'REMOVED');
  const docByType = new Map<string, KycStatusDocInput>();
  for (const d of activeDocs) {
    docByType.set(d.documentType, d);
  }

  const requiredCount = requiredCodes.length || 1;
  let uploadedRequiredCount = 0;
  let approvedRequiredCount = 0;
  const pendingDocuments: string[] = [];
  const rejectedDocuments: string[] = [];

  for (const code of requiredCodes) {
    const doc = docByType.get(code);
    if (!doc) {
      pendingDocuments.push(code);
    } else {
      uploadedRequiredCount += 1;
      if (doc.verificationStatus === 'APPROVED') {
        approvedRequiredCount += 1;
      } else if (doc.verificationStatus === 'REJECTED') {
        rejectedDocuments.push(code);
        pendingDocuments.push(code);
      } else {
        pendingDocuments.push(code);
      }
    }
  }

  // Also check if any optional uploaded document was rejected
  for (const d of activeDocs) {
    if (!requiredCodes.includes(d.documentType) && d.verificationStatus === 'REJECTED') {
      rejectedDocuments.push(d.documentType);
    }
  }

  let completionPercentage = 0;
  let overallStatus: CustomerKycStatus;

  if (activeDocs.length === 0) {
    overallStatus = 'NOT_SUBMITTED';
    completionPercentage = 0;
  } else if (rejectedDocuments.length > 0) {
    overallStatus = 'REJECTED';
    completionPercentage =
      requiredCodes.length > 0 ? Math.round((approvedRequiredCount / requiredCount) * 100) : 0;
  } else if (requiredCodes.length === 0) {
    const primaryDocs = activeDocs.filter((d) => d.documentType !== 'PAN_CARD');
    const docsForVerification = primaryDocs.length > 0 ? primaryDocs : activeDocs;
    const approvedCount = docsForVerification.filter(
      (d) => d.verificationStatus === 'APPROVED',
    ).length;
    completionPercentage = Math.round((approvedCount / docsForVerification.length) * 100);
    if (approvedCount === docsForVerification.length) {
      overallStatus = 'VERIFIED';
    } else if (docsForVerification.some((d) => d.verificationStatus === 'UNDER_REVIEW')) {
      overallStatus = 'UNDER_REVIEW';
    } else {
      overallStatus = 'PENDING_VERIFICATION';
    }
  } else if (approvedRequiredCount === requiredCodes.length) {
    completionPercentage = 100;
    overallStatus = 'VERIFIED';
  } else if (uploadedRequiredCount < requiredCodes.length) {
    completionPercentage = Math.round((approvedRequiredCount / requiredCount) * 100);
    overallStatus = 'INCOMPLETE';
  } else {
    completionPercentage = Math.round((approvedRequiredCount / requiredCount) * 100);
    const hasUnderReview = requiredCodes.some(
      (code) => docByType.get(code)?.verificationStatus === 'UNDER_REVIEW',
    );
    overallStatus = hasUnderReview ? 'UNDER_REVIEW' : 'PENDING_VERIFICATION';
  }

  return {
    overallStatus,
    requiredDocumentCodes: requiredCodes,
    approvedRequiredCount,
    uploadedRequiredCount,
    completionPercentage,
    pendingDocuments,
    rejectedDocuments,
  };
}
