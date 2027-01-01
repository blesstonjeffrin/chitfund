import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  DEFAULT_KYC_CATEGORIES,
  evaluateCustomerKycStatus,
  extractAadhaarNumberFromText,
  extractAddressFromGasBillText,
  extractPanNumberFromText,
  maskAadhaarNumber,
  maskPanNumber,
} from '@shared/kycEngine';
import { formatDateDDMMYYYY } from '@shared/businessDate';
import { computeMonthlyDueDate15th } from '@shared/fixedChitEngine';
import { resetMockKycStorageForTests } from '../server/services/kycStorageService';
import {
  assertIsolatedTestDatabase,
  makeTestGasBillPdf,
  registerTestCustomerWithKyc,
  resetSyntheticTestData,
  shutdownTestDbPool,
  TEST_VALID_JPEG,
} from './helpers/pgTestHelper';

process.env.NODE_ENV = 'test';

let server: Server;
let baseUrl = '';
let superCookie = '';
let secondAdminCookie = '';
let customerId = 0;

// Minimal valid magic-byte buffers for JPEG, PNG, and PDF (with readable gas bill text stream)
const VALID_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const VALID_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
const VALID_PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj\n<<>>\nendobj\n2 0 obj\n<< /Length 120 >>\nstream\nBT\n(INDANE GAS CYLINDER BILL) Tj\n(Address: 42 Anna Salai, Tambaram, Chennai - 600045) Tj\nET\nendstream\nendobj\ntrailer\n<<>>\n%%EOF',
);

async function jsonReq(pathname: string, options: RequestInit & { cookie?: string } = {}) {
  const { cookie, ...init } = options;
  const res = await fetch(`${baseUrl}${pathname}`, {
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(cookie ? { Cookie: cookie } : {}),
      ...(init.headers || {}),
    },
  });
  const setCookie = res.headers.get('set-cookie');
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body, setCookie };
}

async function uploadDoc(params: {
  custId: number;
  cookie?: string;
  documentType: string;
  fileName: string;
  mimeType: string;
  buffer: Buffer;
  consentGiven?: boolean;
  idNumber?: string;
}) {
  const form = new FormData();
  const blob = new Blob([new Uint8Array(params.buffer)], { type: params.mimeType });
  form.append('file', blob, params.fileName);
  form.append('documentType', params.documentType);
  form.append('consentGiven', String(params.consentGiven ?? true));
  if (params.idNumber) form.append('idNumber', params.idNumber);

  const res = await fetch(`${baseUrl}/api/kyc/customers/${params.custId}/documents`, {
    method: 'POST',
    headers: params.cookie ? { Cookie: params.cookie } : undefined,
    body: form,
  });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}

beforeAll(async () => {
  assertIsolatedTestDatabase();
  await resetSyntheticTestData();
  resetMockKycStorageForTests();
  const mod = await import('../server/index');
  server = mod.app.listen(0);
  const addr = server.address() as { port: number };
  baseUrl = `http://127.0.0.1:${addr.port}`;

  const setup = await jsonReq('/api/auth/setup', {
    method: 'POST',
    body: JSON.stringify({
      superAdmin: {
        fullName: 'KYC Super Admin',
        username: 'kyc_super',
        email: 'kyc_super@test.in',
        password: 'StrongPassword123!',
      },
      secondAdmin: {
        fullName: 'KYC Ops Admin',
        username: 'kyc_ops',
        email: 'kyc_ops@test.in',
        password: 'StrongPassword456!',
      },
    }),
  });
  superCookie = setup.setCookie!.split(';')[0];

  const login2 = await jsonReq('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ identifier: 'kyc_ops', password: 'StrongPassword456!' }),
  });
  secondAdminCookie = login2.setCookie!.split(';')[0];

  // Unverified direct JSON active creation must be rejected (Requirement 3 anti-bypass)
  const blockedActiveJson = await jsonReq('/api/customers', {
    method: 'POST',
    cookie: superCookie,
    body: JSON.stringify({
      fullName: 'Bypass Attempt',
      mobile: '9888777665',
      address: 'Bypass Road',
      status: 'ACTIVE',
    }),
  });
  expect(blockedActiveJson.status).toBe(400);

  const custRes = await jsonReq('/api/customers', {
    method: 'POST',
    cookie: superCookie,
    body: JSON.stringify({
      registrationMode: 'DRAFT',
      fullName: 'KYC Test Customer',
      mobile: '9888777666',
      email: 'kyc.cust@test.in',
      address: '100 Brigade Road, Bengaluru',
      registrationDate: '2026-12-01',
      governmentIdRef: '123456789012',
    }),
  });
  expect(custRes.status).toBe(201);
  customerId = custRes.body.customer.id;
  // Verify governmentIdRef was automatically masked on save and draft starts INACTIVE
  expect(custRes.body.customer.government_id_ref).toBe('XXXX-XXXX-9012');
  expect(custRes.body.customer.status).toBe('INACTIVE');
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await resetSyntheticTestData();
  resetMockKycStorageForTests();
  await shutdownTestDbPool();
});

describe('KYC Pure Engine & Masking Unit Rules', () => {
  it('masks Aadhaar and PAN strictly without retaining full digits', () => {
    expect(maskAadhaarNumber('1234 5678 9012')).toBe('XXXX-XXXX-9012');
    expect(() => maskAadhaarNumber('12345')).toThrow();
    expect(maskPanNumber('abcde1234f')).toBe('ABXXX1234F');
    expect(() => maskPanNumber('INVALID')).toThrow();
  });

  it('calculates KYC statuses accurately with Aadhaar, Gas Cylinder Bill, and PAN optional', () => {
    const categories = DEFAULT_KYC_CATEGORIES.map((c, idx) => ({ ...c, id: idx + 1 }));

    // 0 docs -> NOT_SUBMITTED
    expect(
      evaluateCustomerKycStatus({
        identityMode: 'AADHAAR_AND_PAN',
        categories,
        currentDocuments: [],
      }).overallStatus,
    ).toBe('NOT_SUBMITTED');

    // 1 doc (Aadhaar only, approved) -> VERIFIED (Gas Cylinder Bill and PAN are optional)
    const aadhaarOnlyApproved = evaluateCustomerKycStatus({
      identityMode: 'AADHAAR_AND_PAN',
      categories,
      currentDocuments: [
        { documentType: 'AADHAAR_FRONT', verificationStatus: 'APPROVED', uploadStatus: 'SUBMITTED' },
      ],
    });
    expect(aadhaarOnlyApproved.overallStatus).toBe('VERIFIED');
    expect(aadhaarOnlyApproved.completionPercentage).toBe(100);
    expect(aadhaarOnlyApproved.pendingDocuments).toEqual([]);

    // Aadhaar + Gas Cylinder Bill approved -> VERIFIED even without PAN Card
    const verified = evaluateCustomerKycStatus({
      identityMode: 'AADHAAR_AND_PAN',
      categories,
      currentDocuments: [
        { documentType: 'AADHAAR_FRONT', verificationStatus: 'APPROVED', uploadStatus: 'SUBMITTED' },
        { documentType: 'GAS_CYLINDER_BILL', verificationStatus: 'APPROVED', uploadStatus: 'SUBMITTED' },
      ],
    });
    expect(verified.overallStatus).toBe('VERIFIED');
    expect(verified.completionPercentage).toBe(100);
    expect(verified.pendingDocuments).toEqual([]);

    // Alternative ID mode: Passport approved (Gas Cylinder Bill and PAN optional) -> VERIFIED
    const altVerified = evaluateCustomerKycStatus({
      identityMode: 'ALTERNATIVE_ID_AND_PAN',
      alternativeIdType: 'PASSPORT',
      categories,
      currentDocuments: [
        { documentType: 'PASSPORT', verificationStatus: 'APPROVED', uploadStatus: 'SUBMITTED' },
        { documentType: 'GAS_CYLINDER_BILL', verificationStatus: 'APPROVED', uploadStatus: 'SUBMITTED' },
      ],
    });
    expect(altVerified.overallStatus).toBe('VERIFIED');
    expect(altVerified.completionPercentage).toBe(100);
  });

  it('formats dates as DD/MM/YYYY, schedules due dates on 15th, and extracts gas bill addresses', () => {
    expect(formatDateDDMMYYYY('2026-12-01')).toBe('01/12/2026');
    expect(formatDateDDMMYYYY('2026-12-15T10:30:00Z')).toBe('15/12/2026');
    expect(computeMonthlyDueDate15th('2026-12-01', 1)).toBe('2026-12-15');
    expect(computeMonthlyDueDate15th('2026-12-01', 2)).toBe('2027-01-15');

    const extracted = extractAddressFromGasBillText(
      'INDANE GAS\nConsumer No: 12345\nAddress: 42 Anna Salai, Tambaram, Chennai - 600045\nAmount Rs. 905.00',
    );
    expect(extracted).not.toBeNull();
    expect(extracted?.address).toContain('42 Anna Salai');
    expect(extracted?.pinCode).toBe('600045');

    expect(extractAadhaarNumberFromText('VID: 9123 4567 8901 2345\nYour Aadhaar No: 2345 6789 0123')).toBe(
      '234567890123',
    );
    expect(extractPanNumberFromText('INCOME TAX DEPARTMENT\nPermanent Account Number\nBNZPM2501F')).toBe(
      'BNZPM2501F',
    );
  });
});

describe('KYC Upload, Validation, Versioning, Approval/Rejection & Storage Security', () => {
  let aadhaarFrontId = 0;
  let aadhaarBackId = 0;
  let gasBillDocId = 0;
  let panDocId = 0;

  it('rejects unauthenticated uploads, missing consent, invalid file signatures, and oversized files', async () => {
    // 1. Unauthenticated upload blocked
    const unauth = await uploadDoc({
      custId: customerId,
      documentType: 'AADHAAR_FRONT',
      fileName: 'front.jpg',
      mimeType: 'image/jpeg',
      buffer: VALID_JPEG,
    });
    expect(unauth.status).toBe(401);

    // 2. Missing consent rejected
    const noConsent = await uploadDoc({
      custId: customerId,
      cookie: superCookie,
      documentType: 'AADHAAR_FRONT',
      fileName: 'front.jpg',
      mimeType: 'image/jpeg',
      buffer: VALID_JPEG,
      consentGiven: false,
    });
    expect(noConsent.status).toBe(400);
    expect(noConsent.body.error).toMatch(/consent/i);

    // 3. Spoofed file signature rejected (EXE/text renamed to .jpg)
    const invalidSig = await uploadDoc({
      custId: customerId,
      cookie: superCookie,
      documentType: 'AADHAAR_FRONT',
      fileName: 'malicious.jpg',
      mimeType: 'image/jpeg',
      buffer: Buffer.from('MZ_FAKE_EXECUTABLE_PAYLOAD'),
      consentGiven: true,
    });
    expect(invalidSig.status).toBe(400);
    expect(invalidSig.body.error).toMatch(/signature/i);

    // 4. Uncompressible oversized file (>2 MB after compression) rejected; large compressible PDF (>2 MB raw) compressed <= 2 MB and stored
    const compressibleBody = 'INDANE GAS CYLINDER BILL\nAddress: 18 South Masi Street, Madurai - 625001\n'.repeat(30_000);
    const compressiblePdf = Buffer.from(
      `%PDF-1.4\n1 0 obj\n<<>>\nendobj\n2 0 obj\n<< /Length ${compressibleBody.length} >>\nstream\n${compressibleBody}\nendstream\nendobj\ntrailer\n<<>>\n%%EOF`,
    );
    expect(compressiblePdf.length).toBeGreaterThan(2 * 1024 * 1024);
    const compressedUpload = await uploadDoc({
      custId: customerId,
      cookie: superCookie,
      documentType: 'ADDRESS_PROOF',
      fileName: 'large_compressible.pdf',
      mimeType: 'application/pdf',
      buffer: compressiblePdf,
      consentGiven: true,
    });
    expect(compressedUpload.status).toBe(201);
    const kycCompressedCheck = await jsonReq(`/api/kyc/customers/${customerId}`, { cookie: superCookie });
    const storedDoc = kycCompressedCheck.body.documents.find(
      (d: { id: number }) => d.id === compressedUpload.body.documentId,
    );
    expect(storedDoc.file_size).toBeLessThanOrEqual(2 * 1024 * 1024);

    // Clean up temporary ADDRESS_PROOF doc so doc count expectations remain intact
    await jsonReq(`/api/kyc/documents/${compressedUpload.body.documentId}`, {
      method: 'DELETE',
      cookie: superCookie,
    });

    const oversized = await uploadDoc({
      custId: customerId,
      cookie: superCookie,
      documentType: 'AADHAAR_FRONT',
      fileName: 'huge.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.concat([VALID_PDF, Buffer.alloc(3 * 1024 * 1024)]),
      consentGiven: true,
    });
    expect(oversized.status).toBe(400);
    expect(oversized.body.error).toMatch(/exceeds the maximum 2 MB limit/i);
  });

  it('uploads Aadhaar Front (JPEG), Aadhaar Back (PNG), and Gas Cylinder Bill (PDF) and auto-fills address', async () => {
    const fRes = await uploadDoc({
      custId: customerId,
      cookie: superCookie,
      documentType: 'AADHAAR_FRONT',
      fileName: 'aadhaar_front.jpg',
      mimeType: 'image/jpeg',
      buffer: VALID_JPEG,
      idNumber: '111122223333',
    });
    expect(fRes.status).toBe(201);
    aadhaarFrontId = fRes.body.documentId;
    expect(fRes.body.evaluation.overallStatus).toBe('PENDING_VERIFICATION');

    const bRes = await uploadDoc({
      custId: customerId,
      cookie: superCookie,
      documentType: 'AADHAAR_BACK',
      fileName: 'aadhaar_back.png',
      mimeType: 'image/png',
      buffer: VALID_PNG,
    });
    expect(bRes.status).toBe(201);
    aadhaarBackId = bRes.body.documentId;
    expect(bRes.body.evaluation.overallStatus).toBe('PENDING_VERIFICATION');

    const gRes = await uploadDoc({
      custId: customerId,
      cookie: superCookie,
      documentType: 'GAS_CYLINDER_BILL',
      fileName: 'gas_bill.pdf',
      mimeType: 'application/pdf',
      buffer: VALID_PDF,
    });
    expect(gRes.status).toBe(201);
    gasBillDocId = gRes.body.documentId;
    expect(gRes.body.evaluation.overallStatus).toBe('PENDING_VERIFICATION');
    expect(gRes.body.updatedAddress).toContain('42 ANNA SALAI');

    // Upload optional PAN Card WITHOUT manual idNumber -> server extracts PAN from PDF and auto-fills masked ID
    const panPdf = Buffer.from(
      '%PDF-1.4\n1 0 obj\n<<>>\nendobj\n2 0 obj\n<< /Length 90 >>\nstream\nBT\n(INCOME TAX DEPARTMENT) Tj\n(Permanent Account Number: ABCDE1234F) Tj\nET\nendstream\nendobj\ntrailer\n<<>>\n%%EOF',
    );
    const pRes = await uploadDoc({
      custId: customerId,
      cookie: superCookie,
      documentType: 'PAN_CARD',
      fileName: 'pan_card.pdf',
      mimeType: 'application/pdf',
      buffer: panPdf,
    });
    expect(pRes.status).toBe(201);
    expect(pRes.body.detectedIdNumber).toBe('ABXXX1234F');
    panDocId = pRes.body.documentId;

    // Verify metadata never leaks storage_path or raw Aadhaar/PAN, and address auto-filled
    const kycInfo = await jsonReq(`/api/kyc/customers/${customerId}`, { cookie: superCookie });
    expect(kycInfo.status).toBe(200);
    expect(kycInfo.body.documents).toHaveLength(4);
    expect(kycInfo.body.customer.address).toContain('42 ANNA SALAI');
    expect(kycInfo.body.customer.pinCode).toBe('600045');
    for (const d of kycInfo.body.documents) {
      expect(d.storage_path).toBeUndefined();
    }
    const panDoc = kycInfo.body.documents.find((d: { id: number }) => d.id === panDocId);
    expect(panDoc.masked_id_number).toBe('ABXXX1234F');
  });

  it('enforces short-lived signed URLs and blocks unauthorized/cross-admin file retrieval', async () => {
    // Direct file retrieval without signed token blocked
    const noToken = await fetch(`${baseUrl}/api/kyc/documents/${gasBillDocId}/file`, {
      headers: { Cookie: superCookie },
    });
    expect(noToken.status).toBe(403);

    // Generate short-lived signed URL for Super Admin
    const signedRes = await jsonReq(`/api/kyc/documents/${gasBillDocId}/signed-url`, {
      method: 'POST',
      cookie: superCookie,
    });
    expect(signedRes.status).toBe(200);
    expect(signedRes.body.signedUrl).toContain('token=');

    // Second admin trying to reuse Super Admin's signed URL token is blocked (403)
    const crossAdmin = await fetch(`${baseUrl}${signedRes.body.signedUrl}`, {
      headers: { Cookie: secondAdminCookie },
    });
    expect(crossAdmin.status).toBe(403);

    // Unauthenticated request with signed token is also blocked (401)
    const noAuth = await fetch(`${baseUrl}${signedRes.body.signedUrl}`);
    expect(noAuth.status).toBe(401);

    // Authorized owner of signed URL retrieves PDF securely with private no-store headers
    const validFetch = await fetch(`${baseUrl}${signedRes.body.signedUrl}`, {
      headers: { Cookie: superCookie },
    });
    expect(validFetch.status).toBe(200);
    expect(validFetch.headers.get('content-type')).toBe('application/pdf');
    expect(validFetch.headers.get('cache-control')).toContain('no-store');
    const fetchedBuf = Buffer.from(await validFetch.arrayBuffer());
    expect(fetchedBuf.length).toBeGreaterThan(0);
  });

  it('handles Under Review, Rejection with reason, Re-upload versioning, Approval without PAN, and Verification RBAC', async () => {
    // 1. Mark Aadhaar Front as UNDER_REVIEW -> customer KYC becomes UNDER_REVIEW
    const reviewRes = await jsonReq(`/api/kyc/documents/${aadhaarFrontId}/review`, {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({ decision: 'UNDER_REVIEW' }),
    });
    expect(reviewRes.status).toBe(200);
    expect(reviewRes.body.evaluation.overallStatus).toBe('UNDER_REVIEW');

    // 2. Reject without reason fails (400)
    const badReject = await jsonReq(`/api/kyc/documents/${aadhaarBackId}/review`, {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({ decision: 'REJECTED', rejectionReason: '' }),
    });
    expect(badReject.status).toBe(400);

    // 3. Reject Aadhaar Back with valid reason & request re-upload -> customer KYC becomes REJECTED
    const rejectRes = await jsonReq(`/api/kyc/documents/${aadhaarBackId}/review`, {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        decision: 'REJECTED',
        rejectionReason: 'Address side is cropped and unreadable',
        requestReupload: true,
      }),
    });
    expect(rejectRes.status).toBe(200);
    expect(rejectRes.body.evaluation.overallStatus).toBe('REJECTED');

    // 4. Replace rejected Aadhaar Back -> v2 created, v1 preserved in history, overall status returns to UNDER_REVIEW
    const replaceRes = await uploadDoc({
      custId: customerId,
      cookie: superCookie,
      documentType: 'AADHAAR_BACK',
      fileName: 'aadhaar_back_clear.png',
      mimeType: 'image/png',
      buffer: VALID_PNG,
    });
    expect(replaceRes.status).toBe(201);
    const newBackId = replaceRes.body.documentId;
    expect(newBackId).not.toBe(aadhaarBackId);
    expect(replaceRes.body.evaluation.overallStatus).toBe('UNDER_REVIEW');

    // Verify version history preserved v1 + v2
    const kycCheck = await jsonReq(`/api/kyc/customers/${customerId}`, { cookie: superCookie });
    const backVersions = kycCheck.body.versionHistory.filter(
      (v: { document_type: string }) => v.document_type === 'AADHAAR_BACK',
    );
    expect(backVersions).toHaveLength(2);
    expect(backVersions[0].version_number).toBe(2);
    expect(backVersions[1].version_number).toBe(1);

    // 5. Approve Aadhaar Front, Aadhaar Back, and Gas Cylinder Bill -> VERIFIED even with PAN pending!
    await jsonReq(`/api/kyc/documents/${aadhaarFrontId}/review`, {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({ decision: 'APPROVED' }),
    });
    await jsonReq(`/api/kyc/documents/${newBackId}/review`, {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({ decision: 'APPROVED' }),
    });
    const finalApprove = await jsonReq(`/api/kyc/documents/${gasBillDocId}/review`, {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({ decision: 'APPROVED' }),
    });
    expect(finalApprove.status).toBe(200);
    expect(finalApprove.body.evaluation.overallStatus).toBe('VERIFIED');
    expect(finalApprove.body.evaluation.completionPercentage).toBe(100);

    // 6. Approved documents cannot be deleted
    const delApproved = await jsonReq(`/api/kyc/documents/${gasBillDocId}`, {
      method: 'DELETE',
      cookie: superCookie,
    });
    expect(delApproved.status).toBe(400);

    // 7. Verify dashboard KYC summary & queue filters reflect real DB counts
    const dash = await jsonReq('/api/dashboard/summary', { cookie: superCookie });
    expect(dash.status).toBe(200);
    expect(dash.body.kyc.summary.verifiedCount).toBe(1);

    const queueApproved = await jsonReq('/api/kyc/queue?status=APPROVED', { cookie: superCookie });
    expect(queueApproved.status).toBe(200);
    expect(queueApproved.body.queue).toHaveLength(1);
    expect(queueApproved.body.queue[0].customer_id).toBe(customerId);

    // 8. Verify permission restriction when kyc.verify is removed from ADMIN role
    const usersRes = await jsonReq('/api/admin/users', { cookie: superCookie });
    const adminRole = usersRes.body.roles.find((r: { name: string }) => r.name === 'ADMIN');
    await jsonReq(`/api/admin/roles/${adminRole.id}/permissions`, {
      method: 'PUT',
      cookie: superCookie,
      body: JSON.stringify({
        permissions: adminRole.permissions.filter((p: string) => p !== 'kyc.verify'),
      }),
    });

    const forbiddenVerify = await jsonReq(`/api/kyc/documents/${panDocId}/review`, {
      method: 'POST',
      cookie: secondAdminCookie,
      body: JSON.stringify({ decision: 'APPROVED' }),
    });
    expect(forbiddenVerify.status).toBe(403);
  });

  it('allows optional Aadhaar & Gas Cylinder Bill on /api/customers/register, keeps PAN optional, and auto-fills address from PDF', async () => {
    // 1. Missing Aadhaar allowed -> 201 ACTIVE
    const noAadhaar = new FormData();
    noAadhaar.append('fullName', 'No Aadhaar Customer');
    noAadhaar.append('mobile', '9777700001');
    noAadhaar.append('address', 'Manual Address');
    noAadhaar.append('gasCylinderBillFile', new Blob([VALID_PDF], { type: 'application/pdf' }), 'gas.pdf');
    const noAadhaarRes = await fetch(`${baseUrl}/api/customers/register`, {
      method: 'POST',
      headers: { Cookie: superCookie },
      body: noAadhaar,
    });
    expect(noAadhaarRes.status).toBe(201);

    // 2. Missing Gas Cylinder Bill allowed -> 201 ACTIVE
    const noGas = new FormData();
    noGas.append('fullName', 'No Gas Customer');
    noGas.append('mobile', '9777700002');
    noGas.append('address', 'Manual Address');
    noGas.append('aadhaarFile', new Blob([TEST_VALID_JPEG], { type: 'image/jpeg' }), 'aadhaar.jpg');
    const noGasRes = await fetch(`${baseUrl}/api/customers/register`, {
      method: 'POST',
      headers: { Cookie: superCookie },
      body: noGas,
    });
    expect(noGasRes.status).toBe(201);

    // 3. Neither Aadhaar nor Gas Cylinder Bill allowed -> 201 ACTIVE (NOT_SUBMITTED KYC)
    const noDocs = new FormData();
    noDocs.append('fullName', 'No Docs Customer');
    noDocs.append('mobile', '9777700005');
    noDocs.append('address', '100 Bazaar Street, Chennai');
    const noDocsRes = await fetch(`${baseUrl}/api/customers/register`, {
      method: 'POST',
      headers: { Cookie: superCookie },
      body: noDocs,
    });
    expect(noDocsRes.status).toBe(201);
    const noDocsBody = (await noDocsRes.json()) as { customer: { kyc_status: string; status: string } };
    expect(noDocsBody.customer.status).toBe('ACTIVE');
    expect(noDocsBody.customer.kyc_status).toBe('NOT_SUBMITTED');

    // 4. Backend bypass with oversized >2MB JPEG rejected with standard 2MB message
    const hugeImg = Buffer.concat([TEST_VALID_JPEG, Buffer.alloc(2 * 1024 * 1024 + 512)]);
    const overRes = await registerTestCustomerWithKyc(baseUrl, superCookie, {
      fullName: 'Huge Doc Customer',
      mobile: '9777700003',
      address: 'Large Street',
      aadhaarBuffer: hugeImg,
    });
    expect(overRes.status).toBe(400);
    expect(overRes.body.error).toContain('2 MB limit');

    // 5. Register WITH Aadhaar + Gas Bill PDF (no manual address & NO PAN) -> 201 ACTIVE with auto-filled address
    const validReg = await registerTestCustomerWithKyc(baseUrl, superCookie, {
      fullName: 'Auto Address No PAN',
      mobile: '9777700004',
      gasBillBuffer: makeTestGasBillPdf('Address: 77 Gandhi Road, Salem - 636001'),
    });
    expect(validReg.status, JSON.stringify(validReg.body)).toBe(201);
    expect(validReg.body.customer.status).toBe('ACTIVE');
    expect(validReg.body.customer.address).toContain('77 GANDHI ROAD');
    expect(validReg.body.customer.pin_code).toBe('636001');
  });
});
