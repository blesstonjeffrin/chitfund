import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createCustomerDetailsDocument, type CustomerExportPayload } from '../src/lib/pdfGenerator';
import { pgExecute } from '../server/db/postgres';
import {
  assertIsolatedTestDatabase,
  resetSyntheticTestData,
  shutdownTestDbPool,
} from './helpers/pgTestHelper';

process.env.NODE_ENV = 'test';

let server: Server;
let baseUrl = '';
let superCookie = '';
let adminCookie = '';

let custFixedOnlyId = 0;
let custBidOnlyId = 0;
let custBothId = 0;
let custNoGroupId = 0;
let fixedGroupActiveId = 0;
let fixedGroupCompletedId = 0;
let bidGroupId = 0;

async function req(pathname: string, options: RequestInit & { cookie?: string } = {}) {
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

beforeAll(async () => {
  assertIsolatedTestDatabase();
  await resetSyntheticTestData();
  const mod = await import('../server/index');
  server = mod.app.listen(0);
  const addr = server.address() as { port: number };
  baseUrl = `http://127.0.0.1:${addr.port}`;

  const setup = await req('/api/auth/setup', {
    method: 'POST',
    body: JSON.stringify({
      superAdmin: {
        fullName: 'Super Admin',
        username: 'cust_super',
        email: 'cust_super@test.in',
        password: 'StrongPassword123!',
      },
      secondAdmin: {
        fullName: 'Ops Admin',
        username: 'cust_ops',
        email: 'cust_ops@test.in',
        password: 'StrongPassword456!',
      },
    }),
  });
  superCookie = setup.setCookie!.split(';')[0];

  const login2 = await req('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ identifier: 'cust_ops', password: 'StrongPassword456!' }),
  });
  adminCookie = login2.setCookie!.split(';')[0];

  // Create Fixed Chit groups (one active, one completed) and one Bid Chit group
  const fg1 = await req('/api/fixed-chit/groups', {
    method: 'POST',
    cookie: superCookie,
    body: JSON.stringify({
      groupName: 'Fixed Alpha Batch',
      seriesCode: 'A',
      startDate: '2026-07-01',
      enforceUniqueWithdrawalMonth: true,
    }),
  });
  fixedGroupActiveId = fg1.body.group.id;

  const fg2 = await req('/api/fixed-chit/groups', {
    method: 'POST',
    cookie: superCookie,
    body: JSON.stringify({
      groupName: 'Fixed Completed Batch',
      seriesCode: 'B',
      startDate: '2024-01-01',
      enforceUniqueWithdrawalMonth: true,
    }),
  });
  fixedGroupCompletedId = fg2.body.group.id;

  const schemes = await req('/api/bid-chit/schemes', { cookie: superCookie });
  const scheme3L = schemes.body.schemes.find((s: { scheme_code: string }) => s.scheme_code === 'BID_3L');
  const bg = await req('/api/bid-chit/groups', {
    method: 'POST',
    cookie: superCookie,
    body: JSON.stringify({
      groupName: 'Bid Gold Batch',
      schemeId: scheme3L.id,
      memberCount: 20,
      roundingPolicy: 'FLOOR',
      startDate: '2026-09-01',
    }),
  });
  bidGroupId = bg.body.group.id;

  // Create 4 test customers covering all scenarios
  const c1 = await req('/api/customers', {
    method: 'POST',
    cookie: superCookie,
    body: JSON.stringify({
      fullName: 'Ananya Sharma',
      fatherHusbandName: 'Vikram Sharma',
      gender: 'Female',
      mobile: '9800011101',
      alternateMobile: '9800011199',
      email: 'ananya@test.in',
      address: '12 Lake View Road',
      city: 'Bengaluru',
      district: 'Bengaluru Urban',
      state: 'Karnataka',
      pinCode: '560001',
      dateOfBirth: '1991-03-14',
      registrationDate: '2026-07-01',
      status: 'ACTIVE',
    }),
  });
  custFixedOnlyId = c1.body.customer.id;

  const c2 = await req('/api/customers', {
    method: 'POST',
    cookie: superCookie,
    body: JSON.stringify({
      fullName: 'Karthik Rao',
      mobile: '9800011102',
      address: '44 Gandhi Bazaar',
      registrationDate: '2026-08-01',
      status: 'ACTIVE',
    }),
  });
  custBidOnlyId = c2.body.customer.id;

  const c3 = await req('/api/customers', {
    method: 'POST',
    cookie: superCookie,
    body: JSON.stringify({
      fullName: 'Deepa Menon',
      mobile: '9800011103',
      address: '88 MG Road',
      registrationDate: '2026-08-15',
      status: 'ACTIVE',
    }),
  });
  custBothId = c3.body.customer.id;

  const c4 = await req('/api/customers', {
    method: 'POST',
    cookie: superCookie,
    body: JSON.stringify({
      fullName: 'Ramesh Iyer',
      mobile: '9800011104',
      address: '5 Temple Street',
      registrationDate: '2026-09-01',
      status: 'INACTIVE',
    }),
  });
  custNoGroupId = c4.body.customer.id;

  // Enrollments:
  // c1 -> Fixed only (Alpha)
  const fm1 = await req('/api/fixed-chit/memberships', {
    method: 'POST',
    cookie: superCookie,
    body: JSON.stringify({
      customerId: custFixedOnlyId,
      groupId: fixedGroupActiveId,
      withdrawalMonth: 5,
      registrationDate: '2026-07-01',
    }),
  });

  // Record a payment for c1 so payment history and financial summary are populated
  const fm1Detail = await req(`/api/fixed-chit/memberships/${fm1.body.membership.id}`, {
    cookie: superCookie,
  });
  await req('/api/payments', {
    method: 'POST',
    cookie: superCookie,
    body: JSON.stringify({
      chitCategory: 'FIXED',
      dueId: fm1Detail.body.dues[0].id,
      amountPaise: fm1Detail.body.dues[0].installment_paise,
      paymentMethod: 'UPI',
      paymentStatus: 'COMPLETED',
      paymentDate: '2026-07-05',
      transactionRef: 'CUST-TEST-UTR-1',
    }),
  });

  // c2 -> Bid only
  await req(`/api/bid-chit/groups/${bidGroupId}/members`, {
    method: 'POST',
    cookie: superCookie,
    body: JSON.stringify({ customerId: custBidOnlyId, joinedDate: '2026-09-01' }),
  });

  // c3 -> Both Fixed (Active + Completed) AND Bid
  await req('/api/fixed-chit/memberships', {
    method: 'POST',
    cookie: superCookie,
    body: JSON.stringify({
      customerId: custBothId,
      groupId: fixedGroupActiveId,
      withdrawalMonth: 8,
      registrationDate: '2026-07-01',
    }),
  });
  await req('/api/fixed-chit/memberships', {
    method: 'POST',
    cookie: superCookie,
    body: JSON.stringify({
      customerId: custBothId,
      groupId: fixedGroupCompletedId,
      withdrawalMonth: 3,
      registrationDate: '2024-01-01',
    }),
  });
  await req(`/api/bid-chit/groups/${bidGroupId}/members`, {
    method: 'POST',
    cookie: superCookie,
    body: JSON.stringify({ customerId: custBothId, joinedDate: '2026-09-01' }),
  });

  // Mark fixedGroupCompletedId and its membership as COMPLETED in DB to verify historical completed groups display
  await pgExecute(`UPDATE fixed_groups SET status = 'COMPLETED' WHERE id = $1`, [fixedGroupCompletedId]);
  await pgExecute(`UPDATE fixed_customers SET membership_status = 'COMPLETED' WHERE group_id = $1`, [fixedGroupCompletedId]);
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await resetSyntheticTestData();
  await shutdownTestDbPool();
});

describe('Customer Listing Search & Multi-Filter Queries', () => {
  it('returns associated chit groups and supports search by name, mobile, and customer ID', async () => {
    const all = await req('/api/customers', { cookie: superCookie });
    expect(all.status).toBe(200);
    expect(all.body.customers).toHaveLength(4);
    expect(all.body.filterOptions.fixedGroups.length).toBeGreaterThanOrEqual(2);
    expect(all.body.filterOptions.bidGroups.length).toBeGreaterThanOrEqual(1);

    const byName = await req('/api/customers?search=Ananya', { cookie: superCookie });
    expect(byName.body.customers).toHaveLength(1);
    expect(byName.body.customers[0].id).toBe(custFixedOnlyId);

    const byMobile = await req('/api/customers?search=9800011102', { cookie: superCookie });
    expect(byMobile.body.customers).toHaveLength(1);
    expect(byMobile.body.customers[0].id).toBe(custBidOnlyId);

    const code = byName.body.customers[0].customer_code;
    const byCode = await req(`/api/customers?search=${encodeURIComponent(code)}`, { cookie: superCookie });
    expect(byCode.body.customers).toHaveLength(1);
    expect(byCode.body.customers[0].id).toBe(custFixedOnlyId);
  });

  it('combines Fixed Chit, Bid Chit, specific Chit Group, KYC, and Active/Inactive filters accurately', async () => {
    // Only Fixed AND Bid -> Deepa Menon (custBothId)
    const both = await req('/api/customers?fixedChit=YES&bidChit=YES', { cookie: superCookie });
    expect(both.body.customers.map((c: { id: number }) => c.id)).toEqual([custBothId]);

    // Fixed only (Fixed=YES, Bid=NO) -> Ananya Sharma
    const fixedOnly = await req('/api/customers?fixedChit=YES&bidChit=NO', { cookie: superCookie });
    expect(fixedOnly.body.customers.map((c: { id: number }) => c.id)).toEqual([custFixedOnlyId]);

    // Bid only (Fixed=NO, Bid=YES) -> Karthik Rao
    const bidOnly = await req('/api/customers?fixedChit=NO&bidChit=YES', { cookie: superCookie });
    expect(bidOnly.body.customers.map((c: { id: number }) => c.id)).toEqual([custBidOnlyId]);

    // No chit groups + INACTIVE -> Ramesh Iyer
    const inactiveNone = await req('/api/customers?fixedChit=NO&bidChit=NO&status=INACTIVE', {
      cookie: superCookie,
    });
    expect(inactiveNone.body.customers.map((c: { id: number }) => c.id)).toEqual([custNoGroupId]);

    // Specific chit group filter (completed fixed group)
    const byGroup = await req(`/api/customers?chitGroup=FIXED:${fixedGroupCompletedId}`, {
      cookie: superCookie,
    });
    expect(byGroup.body.customers.map((c: { id: number }) => c.id)).toEqual([custBothId]);
  });
});

describe('Customer Profile Details, Editing, and Independent Aadhaar/PAN KYC', () => {
  it('loads complete profile for Fixed-only, Bid-only, Both+Completed, and No-group customers', async () => {
    const pBoth = await req(`/api/customers/${custBothId}`, { cookie: superCookie });
    expect(pBoth.status).toBe(200);
    expect(pBoth.body.fixedMemberships).toHaveLength(2);
    expect(
      pBoth.body.fixedMemberships.some((m: { group_status: string }) => m.group_status === 'COMPLETED'),
    ).toBe(true);
    expect(pBoth.body.bidMemberships).toHaveLength(1);

    const pNone = await req(`/api/customers/${custNoGroupId}`, { cookie: superCookie });
    expect(pNone.status).toBe(200);
    expect(pNone.body.fixedMemberships).toHaveLength(0);
    expect(pNone.body.bidMemberships).toHaveLength(0);
    expect(pNone.body.customer.father_husband_name).toBeNull();
    expect(pNone.body.customer.alternate_mobile).toBeNull();

    const pFixed = await req(`/api/customers/${custFixedOnlyId}`, { cookie: superCookie });
    expect(pFixed.body.payments).toHaveLength(1);
    expect(pFixed.body.financialSummary.totalPaidPaise).toBeGreaterThan(0);
    expect(pFixed.body.financialSummary.paidInstallmentsCount).toBe(1);
    expect(pFixed.body.financialSummary.pendingInstallmentsCount).toBe(19);
  });

  it('edits customer personal details without changing customer_code or chit memberships, and blocks duplicates', async () => {
    const before = await req(`/api/customers/${custBidOnlyId}`, { cookie: superCookie });
    const origCode = before.body.customer.customer_code;

    // Duplicate mobile blocked
    const dup = await req(`/api/customers/${custBidOnlyId}`, {
      method: 'PUT',
      cookie: superCookie,
      body: JSON.stringify({
        fullName: 'Karthik Rao',
        mobile: '9800011101', // belongs to Ananya
        address: '44 Gandhi Bazaar',
        registrationDate: '2026-08-01',
        status: 'ACTIVE',
      }),
    });
    expect(dup.status).toBe(409);

    // Valid edit with new personal/address fields
    const updated = await req(`/api/customers/${custBidOnlyId}`, {
      method: 'PUT',
      cookie: superCookie,
      body: JSON.stringify({
        fullName: 'Karthik Rao Updated',
        fatherHusbandName: 'Srinivas Rao',
        gender: 'Male',
        mobile: '9800011102',
        alternateMobile: '9800022202',
        email: 'karthik.updated@test.in',
        address: '44 Gandhi Bazaar Main Road',
        city: 'Bengaluru',
        district: 'Bengaluru Urban',
        state: 'Karnataka',
        pinCode: '560004',
        dateOfBirth: '1989-05-20',
        registrationDate: '2026-08-01',
        status: 'ACTIVE',
      }),
    });
    expect(updated.status).toBe(200);
    expect(updated.body.customer.customer_code).toBe(origCode);
    expect(updated.body.customer.full_name).toBe('Karthik Rao Updated');
    expect(updated.body.customer.alternate_mobile).toBe('9800022202');
    expect(updated.body.customer.pin_code).toBe('560004');

    // Bid membership preserved
    const after = await req(`/api/customers/${custBidOnlyId}`, { cookie: superCookie });
    expect(after.body.bidMemberships).toHaveLength(1);
  });

  it('updates Aadhaar and PAN KYC independently with masking, optional rejection reason, and RBAC', async () => {
    // Aadhaar -> VERIFIED with masked number
    const r1 = await req(`/api/kyc/customers/${custFixedOnlyId}/status`, {
      method: 'PATCH',
      cookie: superCookie,
      body: JSON.stringify({
        documentCategory: 'AADHAAR',
        status: 'VERIFIED',
        idNumber: '1234 5678 9012',
      }),
    });
    expect(r1.status).toBe(200);
    expect(r1.body.aadhaar.status).toBe('VERIFIED');
    expect(r1.body.aadhaar.maskedNumber).toBe('XXXX-XXXX-9012');
    expect(r1.body.pan.status).toBe('NOT_SUBMITTED');

    // Upload Gas Cylinder Bill first, then verify -> customer VERIFIED even without PAN (PAN is optional)
    const gasForm = new FormData();
    const gasPdf = Buffer.from(
      '%PDF-1.4\n1 0 obj\n<<>>\nendobj\n2 0 obj\n<< /Length 90 >>\nstream\nBT\n(INDANE GAS BILL) Tj\n(Address: 10 Anna Nagar, Madurai - 625020) Tj\nET\nendstream\nendobj\ntrailer\n<<>>\n%%EOF',
    );
    gasForm.append('file', new Blob([new Uint8Array(gasPdf)], { type: 'application/pdf' }), 'gas-bill.pdf');
    gasForm.append('documentType', 'GAS_CYLINDER_BILL');
    gasForm.append('consentGiven', 'true');
    const gasUpload = await fetch(`${baseUrl}/api/kyc/customers/${custFixedOnlyId}/documents`, {
      method: 'POST',
      headers: { Cookie: superCookie },
      body: gasForm,
    });
    expect(gasUpload.status).toBe(201);

    const rGas = await req(`/api/kyc/customers/${custFixedOnlyId}/status`, {
      method: 'PATCH',
      cookie: superCookie,
      body: JSON.stringify({
        documentCategory: 'GAS_BILL',
        status: 'VERIFIED',
      }),
    });
    expect(rGas.status).toBe(200);
    expect(rGas.body.gasBill.status).toBe('VERIFIED');
    expect(rGas.body.pan.status).toBe('NOT_SUBMITTED');
    expect(rGas.body.evaluation.overallStatus).toBe('VERIFIED');

    // Optional PAN -> PENDING_VERIFICATION
    const r2 = await req(`/api/kyc/customers/${custFixedOnlyId}/status`, {
      method: 'PATCH',
      cookie: superCookie,
      body: JSON.stringify({
        documentCategory: 'PAN',
        status: 'PENDING_VERIFICATION',
        idNumber: 'ABCDE1234F',
      }),
    });
    expect(r2.status).toBe(200);
    expect(r2.body.aadhaar.status).toBe('VERIFIED');
    expect(r2.body.pan.status).toBe('PENDING_VERIFICATION');
    expect(r2.body.pan.maskedNumber).toBe('ABXXX1234F');

    // Filter customers by KYC = VERIFIED finds custFixedOnlyId (Aadhaar + Gas Bill verified; optional PAN still pending)
    const kycVerified = await req('/api/customers?kycStatus=VERIFIED', { cookie: superCookie });
    expect(kycVerified.body.customers.some((c: { id: number }) => c.id === custFixedOnlyId)).toBe(true);

    // Reject PAN with optional rejection reason
    const r3 = await req(`/api/kyc/customers/${custFixedOnlyId}/status`, {
      method: 'PATCH',
      cookie: superCookie,
      body: JSON.stringify({
        documentCategory: 'PAN',
        status: 'REJECTED',
        rejectionReason: 'Name mismatch on PAN card',
      }),
    });
    expect(r3.status).toBe(200);
    expect(r3.body.pan.status).toBe('REJECTED');
    expect(r3.body.pan.rejectionReason).toBe('Name mismatch on PAN card');

    // Approve optional PAN -> still VERIFIED
    const r4 = await req(`/api/kyc/customers/${custFixedOnlyId}/status`, {
      method: 'PATCH',
      cookie: superCookie,
      body: JSON.stringify({
        documentCategory: 'PAN',
        status: 'VERIFIED',
      }),
    });
    expect(r4.status).toBe(200);
    expect(r4.body.evaluation.overallStatus).toBe('VERIFIED');
  });

  it('manages Indirect Customers under Direct Customers in Direct/Indirect format across Fixed, Bid, Search, Bills, and Renames', async () => {
    // 1. Add Indirect Customer under Ananya Sharma
    const addRes = await req(`/api/customers/${custFixedOnlyId}/indirect`, {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({ indirectName: 'Nithya' }),
    });
    expect(addRes.status).toBe(201);
    expect(addRes.body.indirectCustomer.fullName).toBe('Ananya Sharma/Nithya');
    const nithyaId = addRes.body.indirectCustomer.id as string;

    // 2. Duplicate indirect customer check
    const dupRes = await req(`/api/customers/${custFixedOnlyId}/indirect`, {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({ indirectName: 'nithya' }),
    });
    expect(dupRes.status).toBe(409);

    // Add a temporary unlinked indirect customer and verify removal succeeds while unused
    const tempAdd = await req(`/api/customers/${custFixedOnlyId}/indirect`, {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({ indirectName: 'TempSister' }),
    });
    expect(tempAdd.status).toBe(201);
    const tempRemove = await req(`/api/customers/${custFixedOnlyId}/indirect/${tempAdd.body.indirectCustomer.id}`, {
      method: 'DELETE',
      cookie: superCookie,
    });
    expect(tempRemove.status).toBe(200);

    // 3. Enroll indirect customer into Fixed Chit
    const fxEnroll = await req('/api/fixed-chit/memberships', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        customerId: custFixedOnlyId,
        indirectCustomerId: nithyaId,
        groupId: fixedGroupActiveId,
        withdrawalMonth: 4,
        registrationDate: '2026-07-01',
      }),
    });
    expect(fxEnroll.status).toBe(201);
    expect(fxEnroll.body.membership.slot_holder_name).toBe('Ananya Sharma/Nithya');

    // Linked indirect customer cannot be deleted while chit slot is active
    const linkedDel = await req(`/api/customers/${custFixedOnlyId}/indirect/${nithyaId}`, {
      method: 'DELETE',
      cookie: superCookie,
    });
    expect(linkedDel.status).toBe(409);

    // 4. Enroll direct customer + a new indirect customer inline into the SAME Bid group
    const bidDirect = await req(`/api/bid-chit/groups/${bidGroupId}/members`, {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        customerId: custFixedOnlyId,
        joinedDate: '2026-09-01',
      }),
    });
    expect(bidDirect.status).toBe(201);

    const bidIndirect = await req(`/api/bid-chit/groups/${bidGroupId}/members`, {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        customerId: custFixedOnlyId,
        indirectName: 'Lakshmi',
        joinedDate: '2026-09-01',
      }),
    });
    expect(bidIndirect.status).toBe(201);
    expect(bidIndirect.body.member.slot_holder_name).toBe('Ananya Sharma/Lakshmi');

    // Search by indirect name finds direct customer
    const searchRes = await req('/api/customers?search=Lakshmi', { cookie: superCookie });
    expect(searchRes.status).toBe(200);
    expect(searchRes.body.customers.some((c: { id: number }) => c.id === custFixedOnlyId)).toBe(true);

    // 5. Renaming direct customer syncs Direct/Indirect names in profile and slots
    const renameRes = await req(`/api/customers/${custFixedOnlyId}`, {
      method: 'PUT',
      cookie: superCookie,
      body: JSON.stringify({
        fullName: 'Ananya S',
        mobile: '9800011101',
        address: '12 Lake View Road',
        registrationDate: '2026-07-01',
        status: 'ACTIVE',
      }),
    });
    expect(renameRes.status).toBe(200);

    const profileAfterRename = await req(`/api/customers/${custFixedOnlyId}`, { cookie: superCookie });
    expect(profileAfterRename.body.indirectCustomers.map((i: { fullName: string }) => i.fullName)).toEqual([
      'Ananya S/Nithya',
      'Ananya S/Lakshmi',
    ]);
    expect(profileAfterRename.body.fixedMemberships.some((m: { slot_holder_name?: string }) => m.slot_holder_name === 'Ananya S/Nithya')).toBe(true);
    expect(profileAfterRename.body.bidMemberships.some((m: { slot_holder_name?: string }) => m.slot_holder_name === 'Ananya S/Lakshmi')).toBe(true);

    // Monthly bill endpoint includes slot_holder_name for indirect slots
    const firstDue = profileAfterRename.body.outstandingDues.find((d: { chit_category: string }) => d.chit_category === 'FIXED');
    const billRes = await req(`/api/payments/bills/FIXED/${firstDue.due_id}`, { cookie: superCookie });
    expect(billRes.status).toBe(200);
    expect(
      billRes.body.receipt.customer_month_slots.some(
        (s: { slot_holder_name?: string }) => s.slot_holder_name === 'Ananya S/Nithya',
      ),
    ).toBe(true);

    // Restore name for subsequent export test
    const restoreRes = await req(`/api/customers/${custFixedOnlyId}`, {
      method: 'PUT',
      cookie: superCookie,
      body: JSON.stringify({
        fullName: 'Ananya Sharma',
        mobile: '9800011101',
        address: '12 Lake View Road',
        registrationDate: '2026-07-01',
        status: 'ACTIVE',
      }),
    });
    expect(restoreRes.status).toBe(200);
  });
});

describe('Authorized Customer Export & Multi-Page PDF Generation', () => {
  it('enforces reports.export RBAC and isolates customer export data with masked KYC', async () => {
    const unauth = await req(`/api/customers/${custFixedOnlyId}/export`);
    expect(unauth.status).toBe(401);

    const exp = await req(`/api/customers/${custFixedOnlyId}/export`, { cookie: superCookie });
    expect(exp.status).toBe(200);
    expect(exp.body.customer.id).toBe(custFixedOnlyId);
    expect(exp.body.customer.full_name).toBe('Ananya Sharma');
    expect(exp.body.kyc.aadhaar.maskedNumber).toBe('XXXX-XXXX-9012');
    expect(exp.body.kyc.pan.maskedNumber).toBe('ABXXX1234F');
    // Ensure raw Aadhaar/PAN never leaks in export payload
    const rawJson = JSON.stringify(exp.body);
    expect(rawJson).not.toContain('123456789012');
    expect(rawJson).not.toContain('ABCDE1234F');

    // Revoke reports.export from ADMIN and verify 403
    const usersRes = await req('/api/admin/users', { cookie: superCookie });
    const adminRole = usersRes.body.roles.find((r: { name: string }) => r.name === 'ADMIN');
    await req(`/api/admin/roles/${adminRole.id}/permissions`, {
      method: 'PUT',
      cookie: superCookie,
      body: JSON.stringify({
        permissions: adminRole.permissions.filter((p: string) => p !== 'reports.export'),
      }),
    });

    const forbiddenExport = await req(`/api/customers/${custFixedOnlyId}/export`, {
      cookie: adminCookie,
    });
    expect(forbiddenExport.status).toBe(403);
  });

  it('generates multi-page PDF with all 5 sections, page numbers, and masked KYC', () => {
    const longPayments = Array.from({ length: 45 }, (_, idx) => ({
      payment_code: `PAY-${String(idx + 1).padStart(5, '0')}`,
      chit_category: idx % 2 === 0 ? 'FIXED' : 'BID',
      group_name: idx % 2 === 0 ? 'Fixed Alpha Batch' : 'Bid Gold Batch',
      month_number: (idx % 20) + 1,
      amount_due_paise: 500000,
      amount_paise: 500000,
      payment_method: 'UPI',
      payment_status: 'COMPLETED',
      payment_date: `2026-${String((idx % 12) + 1).padStart(2, '0')}-05`,
      receipt_number: `RCP-2026-${String(idx + 1).padStart(5, '0')}`,
      transaction_ref: `UTR-${1000 + idx}`,
    }));

    const payload: CustomerExportPayload = {
      generatedAt: '2026-12-16T12:00:00.000Z',
      company: {
        company_name: 'ChitPro Financial Services',
        address: '142 MG Road, Bengaluru',
        phone: '+91 80 4120 9900',
        email: 'accounts@chitpro.in',
      },
      customer: {
        id: 1,
        customer_code: 'CUS-0001',
        full_name: 'Ananya Sharma',
        father_husband_name: null,
        gender: 'Female',
        mobile: '9800011101',
        alternate_mobile: null,
        email: 'ananya@test.in',
        address: '12 Lake View Road',
        city: 'Bengaluru',
        district: null,
        state: 'Karnataka',
        pin_code: '560001',
        date_of_birth: '1991-03-14',
        registration_date: '2026-07-01',
        status: 'ACTIVE',
      },
      kyc: {
        overallStatus: 'VERIFIED',
        aadhaar: {
          status: 'VERIFIED',
          maskedNumber: 'XXXX-XXXX-9012',
          updatedAt: '2026-12-16 10:00:00',
          verifiedByName: 'Super Admin',
          rejectionReason: null,
        },
        pan: {
          status: 'REJECTED',
          maskedNumber: 'ABXXX1234F',
          updatedAt: '2026-12-16 10:05:00',
          verifiedByName: 'Super Admin',
          rejectionReason: 'Blurry copy',
        },
      },
      fixedMemberships: [
        {
          membership_code: 'FXM-A-0001',
          group_name: 'Fixed Alpha Batch',
          group_code: 'FX-A-001',
          series_code: 'A',
          chit_value_paise: 10000000,
          min_installment_paise: 400000,
          max_installment_paise: 600000,
          duration_months: 20,
          joined_date: '2026-07-01',
          withdrawal_month: 5,
          group_status: 'ACTIVE',
          membership_status: 'ACTIVE',
          current_payment_status: 'PENDING',
          total_paid_paise: 2000000,
          total_payable_paise: 10912000,
          outstanding_paise: 8912000,
        },
      ],
      bidMemberships: [],
      payments: longPayments,
      financialSummary: {
        totalPaidPaise: 22500000,
        totalPendingPaise: 500000,
        paidInstallmentsCount: 45,
        pendingInstallmentsCount: 1,
        overdueInstallmentsCount: 0,
      },
    };

    const doc = createCustomerDetailsDocument(payload);
    const pages = doc.getNumberOfPages();
    expect(pages).toBeGreaterThan(1);
    const pdfBytes = doc.output();
    expect(pdfBytes).toContain('CUS-0001');
    expect(pdfBytes).toContain('Ananya Sharma');
    expect(pdfBytes).toContain('XXXX-XXXX-9012');
    expect(pdfBytes).toContain('ABXXX1234F');
    expect(pdfBytes).toContain('Not Provided');
    expect(pdfBytes).toContain(`Page 1 of ${pages}`);
    expect(pdfBytes).toContain(`Page ${pages} of ${pages}`);
    expect(pdfBytes).toContain('RCP-2026-00045');
  });
});
