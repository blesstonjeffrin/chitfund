import type { Server } from 'node:http';
import express from 'express';
import cookieParser from 'cookie-parser';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { authRouter } from '../server/routes/authRoutes';
import { customerRouter } from '../server/routes/customerRoutes';
import { kycRouter } from '../server/routes/kycRoutes';
import { adminRouter } from '../server/routes/adminRoutes';
import {
  findCustomersByMobile,
  getCachedIdempotentResponse,
  resolveOrCreateCustomerInTx,
  storeIdempotentResponse,
} from '../server/services/customerEnrollmentService';
import {
  createSignedDocumentToken,
  detectVerifiedMimeType,
  getKycSigningKey,
  resetMockKycStorageForTests,
  validateSafeStoragePath,
} from '../server/services/kycStorageService';
import { runPgTransaction } from '../server/db/postgres';
import {
  apiReq,
  assertIsolatedTestDatabase,
  registerTestCustomerWithKyc,
  resetSyntheticTestData,
  shutdownTestDbPool,
} from './helpers/pgTestHelper';

function buildCustomerKycApp() {
  const testApp = express();
  testApp.use(express.json());
  testApp.use(cookieParser());
  testApp.use('/api/auth', authRouter);
  testApp.use('/api/customers', customerRouter);
  testApp.use('/api/kyc', kycRouter);
  testApp.use('/api/admin', adminRouter);
  return testApp;
}

const VALID_JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const VALID_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
const SPOOFED_JPEG = Buffer.from('MZ\x90\x00not-really-a-jpeg', 'utf8');

describe('Phase 6B.3 & 6B.4 PostgreSQL Customers, Idempotency & Private KYC Storage', () => {
  let server: Server;
  let baseUrl = '';
  let superCookie = '';
  let adminCookie = '';

  beforeAll(() => {
    assertIsolatedTestDatabase();
    server = buildCustomerKycApp().listen(0);
    const addr = server.address() as { port: number };
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  beforeEach(async () => {
    await resetSyntheticTestData();
    resetMockKycStorageForTests();

    const setup = await apiReq(baseUrl, '/api/auth/setup', {
      method: 'POST',
      body: JSON.stringify({
        superAdmin: {
          fullName: 'Synthetic Super',
          username: 'kyc_super',
          email: 'kyc_super@example.test',
          password: 'SuperPassword#123',
        },
        secondAdmin: {
          fullName: 'Synthetic Reviewer',
          username: 'kyc_admin',
          email: 'kyc_admin@example.test',
          password: 'AdminPassword#123',
        },
      }),
    });
    superCookie = setup.setCookie!.split(';')[0];

    const loginAdmin = await apiReq(baseUrl, '/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ identifier: 'kyc_admin', password: 'AdminPassword#123' }),
    });
    adminCookie = loginAdmin.setCookie!.split(';')[0];
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await resetSyntheticTestData();
    resetMockKycStorageForTests();
    await shutdownTestDbPool();
  });

  it('fails closed in production when KYC_SIGNING_SECRET is missing and rejects unsafe paths/MIME spoofing', () => {
    const prevNodeEnv = process.env.NODE_ENV;
    const prevKycSecret = process.env.KYC_SIGNING_SECRET;
    try {
      process.env.NODE_ENV = 'production';
      delete process.env.KYC_SIGNING_SECRET;
      expect(() => getKycSigningKey()).toThrow(/KYC_SIGNING_SECRET must be configured/i);
    } finally {
      process.env.NODE_ENV = prevNodeEnv;
      if (prevKycSecret !== undefined) process.env.KYC_SIGNING_SECRET = prevKycSecret;
      else delete process.env.KYC_SIGNING_SECRET;
    }

    expect(() => validateSafeStoragePath('../etc/passwd')).toThrow(/traversal/i);
    expect(() => validateSafeStoragePath('/absolute/path.jpg')).toThrow(/traversal/i);
    expect(() => detectVerifiedMimeType(SPOOFED_JPEG, 'image/jpeg', 'fake.jpg')).toThrow(/signature/i);
    expect(detectVerifiedMimeType(VALID_JPEG, 'image/jpeg', 'doc.jpg')).toBe('image/jpeg');
  });

  it('creates, searches, looks up, edits customers and persists enrollment idempotency in PostgreSQL', async () => {
    const createRes = await registerTestCustomerWithKyc(baseUrl, superCookie, {
      fullName: 'Synthetic Aravind',
      mobile: '+91 90000 11111',
      address: '10 Synthetic Street, Madurai',
      registrationDate: '2026-12-18',
    });
    expect(createRes.status).toBe(201);
    const cId = createRes.body.customer.id;
    expect(createRes.body.customer.customer_code).toBe('CUS-0001');
    expect(createRes.body.customer.registration_date).toBe('2026-12-18');

    // Duplicate mobile rejected
    const dupRes = await registerTestCustomerWithKyc(baseUrl, superCookie, {
      fullName: 'Duplicate Person',
      mobile: '+919000011111',
      address: '12 Other Street',
      registrationDate: '2026-12-18',
    });
    expect(dupRes.status).toBe(409);

    // Lookup & list & profile & update
    const lookupRes = await apiReq(baseUrl, '/api/customers/lookup?mobile=9000011111', {
      cookie: superCookie,
    });
    expect(lookupRes.status).toBe(200);
    expect(lookupRes.body.matches).toHaveLength(1);
    expect(lookupRes.body.matches[0].matchType).toBe('PRIMARY_MOBILE');

    const profileRes = await apiReq(baseUrl, `/api/customers/${cId}`, { cookie: superCookie });
    expect(profileRes.status).toBe(200);
    expect(profileRes.body.customer.id).toBe(cId);
    expect(profileRes.body.kycSummary.customer.consentGiven).toBe(true);

    const updateRes = await apiReq(baseUrl, `/api/customers/${cId}`, {
      method: 'PUT',
      cookie: superCookie,
      body: JSON.stringify({
        fullName: 'Synthetic Aravind Updated',
        mobile: '+919000011111',
        address: '10 Synthetic Street, Madurai',
        registrationDate: '2026-12-18',
        status: 'ACTIVE',
      }),
    });
    expect(updateRes.status).toBe(200);
    expect(updateRes.body.customer.full_name).toBe('Synthetic Aravind Updated');

    // Unverified inline customerDetails bypass is blocked in resolveOrCreateCustomerInTx
    await expect(
      runPgTransaction(async (client) => {
        return resolveOrCreateCustomerInTx({
          client,
          customerDetails: {
            fullName: 'Synthetic Inline',
            mobile: '9000022222',
            address: '20 Inline Road',
          },
          registrationDate: '2026-12-18',
        });
      }),
    ).rejects.toThrow(/mandatory KYC registration/i);
    expect((await findCustomersByMobile('9000022222')).length).toBe(0);

    await storeIdempotentResponse('enroll-idem-1', 'FIXED', 201, { membershipId: 99 });
    const replay = await getCachedIdempotentResponse('enroll-idem-1', 'FIXED');
    expect(replay).toEqual({ status: 201, body: { membershipId: 99 } });
  });

  it('uploads, masks, previews via user-bound signed URL, reviews, and removes pending KYC docs cleanly', async () => {
    const createRes = await apiReq(baseUrl, '/api/customers', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        registrationMode: 'DRAFT',
        fullName: 'Synthetic Meena',
        mobile: '9000033333',
        address: '30 Synthetic Colony',
        registrationDate: '2026-12-18',
      }),
    });
    expect(createRes.status).toBe(201);
    const customerId = createRes.body.customer.id;

    // Upload spoofed executable disguised as JPG -> rejected
    const badForm = new FormData();
    badForm.append('documentType', 'AADHAAR_FRONT');
    badForm.append('consentGiven', 'true');
    badForm.append('file', new Blob([SPOOFED_JPEG], { type: 'image/jpeg' }), 'aadhaar.jpg');
    const badUpload = await fetch(`${baseUrl}/api/kyc/customers/${customerId}/documents`, {
      method: 'POST',
      headers: { Cookie: superCookie },
      body: badForm,
    });
    expect(badUpload.status).toBe(400);

    // Valid Aadhaar front upload with raw number -> masked automatically
    const goodForm = new FormData();
    goodForm.append('documentType', 'AADHAAR_FRONT');
    goodForm.append('consentGiven', 'true');
    goodForm.append('idNumber', '123456789012');
    goodForm.append('file', new Blob([VALID_JPEG], { type: 'image/jpeg' }), 'aadhaar-front.jpg');
    const uploadRes = await fetch(`${baseUrl}/api/kyc/customers/${customerId}/documents`, {
      method: 'POST',
      headers: { Cookie: superCookie },
      body: goodForm,
    });
    expect(uploadRes.status).toBe(201);
    const uploadBody = (await uploadRes.json()) as { documentId: number };
    const docId = uploadBody.documentId;

    // Signed preview URL & authenticated download bound to requesting user
    const signedRes = await apiReq(baseUrl, `/api/kyc/documents/${docId}/signed-url`, {
      method: 'POST',
      cookie: superCookie,
    });
    expect(signedRes.status).toBe(200);

    // Unauthenticated fetch rejected
    const unauthDownload = await fetch(`${baseUrl}${signedRes.body.signedUrl}`);
    expect(unauthDownload.status).toBe(401);

    // Wrong admin session cannot use superAdmin's signed URL token
    const otherAdminDownload = await fetch(`${baseUrl}${signedRes.body.signedUrl}`, {
      headers: { Cookie: adminCookie },
    });
    expect(otherAdminDownload.status).toBe(403);

    // Owner session succeeds
    const okDownload = await fetch(`${baseUrl}${signedRes.body.signedUrl}`, {
      headers: { Cookie: superCookie },
    });
    expect(okDownload.status).toBe(200);
    expect(Buffer.from(await okDownload.arrayBuffer())).toEqual(VALID_JPEG);

    // Expired signed token rejected
    const expired = createSignedDocumentToken(docId, 1, -1_000);
    const expDownload = await fetch(
      `${baseUrl}/api/kyc/documents/${docId}/file?token=${encodeURIComponent(expired.token)}`,
      { headers: { Cookie: superCookie } },
    );
    expect(expDownload.status).toBe(403);

    // Verify masking & queue output
    const summaryRes = await apiReq(baseUrl, `/api/kyc/customers/${customerId}`, {
      cookie: superCookie,
    });
    expect(summaryRes.status).toBe(200);
    expect(summaryRes.body.aadhaar.maskedNumber).toBe('XXXX-XXXX-9012');
    expect(JSON.stringify(summaryRes.body.auditLogs)).not.toContain('123456789012');

    // Approve Aadhaar, upload & remove pending PAN
    const approveRes = await apiReq(baseUrl, `/api/kyc/documents/${docId}/review`, {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({ decision: 'APPROVED' }),
    });
    expect(approveRes.status, JSON.stringify(approveRes.body)).toBe(200);

    const panForm = new FormData();
    panForm.append('documentType', 'PAN_CARD');
    panForm.append('consentGiven', 'true');
    panForm.append('file', new Blob([VALID_PNG], { type: 'image/png' }), 'pan.png');
    const panUpload = await fetch(`${baseUrl}/api/kyc/customers/${customerId}/documents`, {
      method: 'POST',
      headers: { Cookie: superCookie },
      body: panForm,
    });
    expect(panUpload.status).toBe(201);
    const panBody = (await panUpload.json()) as { documentId: number };

    const queueRes = await apiReq(baseUrl, '/api/kyc/queue', { cookie: superCookie });
    expect(queueRes.status).toBe(200);
    expect(queueRes.body.queue).toHaveLength(1);
    expect(queueRes.body.queue[0].document_types).toContain('AADHAAR_FRONT');

    const delPan = await apiReq(baseUrl, `/api/kyc/documents/${panBody.documentId}`, {
      method: 'DELETE',
      cookie: superCookie,
    });
    expect(delPan.status).toBe(200);

    // Draft customer cannot complete registration without Gas Cylinder Bill, succeeds once uploaded (PAN remains optional)
    const prematureComplete = await apiReq(baseUrl, `/api/customers/${customerId}/complete-registration`, {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({}),
    });
    expect(prematureComplete.status).toBe(400);

    const gasForm = new FormData();
    gasForm.append('documentType', 'GAS_CYLINDER_BILL');
    gasForm.append('consentGiven', 'true');
    gasForm.append(
      'file',
      new Blob(
        [Buffer.from('%PDF-1.4\n(Address: 99 Draft Completion Street, Madurai - 625002)\n%%EOF')],
        { type: 'application/pdf' },
      ),
      'gas-bill.pdf',
    );
    const gasUpload = await fetch(`${baseUrl}/api/kyc/customers/${customerId}/documents`, {
      method: 'POST',
      headers: { Cookie: superCookie },
      body: gasForm,
    });
    expect(gasUpload.status).toBe(201);

    const completeOk = await apiReq(baseUrl, `/api/customers/${customerId}/complete-registration`, {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({}),
    });
    expect(completeOk.status).toBe(200);
    expect(completeOk.body.customer.status).toBe('ACTIVE');
  });
});
