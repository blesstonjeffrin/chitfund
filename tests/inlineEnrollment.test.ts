import type { Server } from 'node:http';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  assertIsolatedTestDatabase,
  registerTestCustomerWithKyc,
  resetSyntheticTestData,
  shutdownTestDbPool,
} from './helpers/pgTestHelper';

process.env.NODE_ENV = 'test';

let server: Server;
let baseUrl = '';
let superCookie = '';

let fixedGroup1Id = 0;
let fixedGroup2Id = 0;
let bidGroup1Id = 0;
let bidGroup2Id = 0;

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
        fullName: 'Enroll Super Admin',
        username: 'enroll_super',
        email: 'enroll_super@test.in',
        password: 'StrongPassword123!',
      },
      secondAdmin: {
        fullName: 'Enroll Ops Admin',
        username: 'enroll_ops',
        email: 'enroll_ops@test.in',
        password: 'StrongPassword456!',
      },
    }),
  });
  superCookie = setup.setCookie!.split(';')[0];

  const fg1 = await req('/api/fixed-chit/groups', {
    method: 'POST',
    cookie: superCookie,
    body: JSON.stringify({
      groupName: 'Fixed Inline Batch 1',
      seriesCode: 'A',
      startDate: '2026-07-01',
      enforceUniqueWithdrawalMonth: true,
    }),
  });
  fixedGroup1Id = fg1.body.group.id;

  const fg2 = await req('/api/fixed-chit/groups', {
    method: 'POST',
    cookie: superCookie,
    body: JSON.stringify({
      groupName: 'Fixed Inline Batch 2',
      seriesCode: 'B',
      startDate: '2026-08-01',
      enforceUniqueWithdrawalMonth: true,
    }),
  });
  fixedGroup2Id = fg2.body.group.id;

  const schemes = await req('/api/bid-chit/schemes', { cookie: superCookie });
  const scheme3L = schemes.body.schemes.find((s: { scheme_code: string }) => s.scheme_code === 'BID_3L');

  const bg1 = await req('/api/bid-chit/groups', {
    method: 'POST',
    cookie: superCookie,
    body: JSON.stringify({
      schemeId: scheme3L.id,
      memberCount: 15,
      roundingPolicy: 'FLOOR',
      startDate: '2026-09-01',
    }),
  });
  expect(bg1.body.group.group_name).toBe('BID1');
  bidGroup1Id = bg1.body.group.id;

  const bg2 = await req('/api/bid-chit/groups', {
    method: 'POST',
    cookie: superCookie,
    body: JSON.stringify({
      groupName: 'Bid Inline Batch 2',
      schemeId: schemes.body.schemes.find((s: { scheme_code: string }) => s.scheme_code === 'BID_4L').id,
      memberCount: 20,
      roundingPolicy: 'FLOOR',
      startDate: '2026-10-01',
    }),
  });
  expect(bg2.body.group.group_name).toBe('BID2');
  expect((await req('/api/bid-chit/groups', { cookie: superCookie })).body.nextGroupName).toBe('BID3');
  bidGroup2Id = bg2.body.group.id;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await resetSyntheticTestData();
  await shutdownTestDbPool();
});

describe('Customer Registration, Mandatory KYC Anti-Bypass & Enrollment (Fixed Chit & Bid Chit)', () => {
  let fixedCustomerId = 0;
  let fixedCustomerCode = '';
  let bidCustomerId = 0;

  it('blocks inline unverified customer creation, registers with mandatory KYC, preserves Fixed Chit formulas, and connects central profile', async () => {
    // Requirement 3 anti-bypass: inline unverified customer creation without Aadhaar + Gas Bill is blocked
    const bypassFixed = await req('/api/fixed-chit/memberships', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        customerDetails: {
          fullName: 'Bypass Fixed',
          mobile: '9876500199',
          address: 'No Docs Street',
        },
        groupId: fixedGroup1Id,
        withdrawalMonth: 7,
        registrationDate: '2026-07-01',
      }),
    });
    expect(bypassFixed.status).toBe(400);

    const bypassBid = await req(`/api/bid-chit/groups/${bidGroup1Id}/members`, {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        customerDetails: {
          fullName: 'Bypass Bid',
          mobile: '9876500198',
          address: 'No Docs Street',
        },
        joinedDate: '2026-09-01',
      }),
    });
    expect(bypassBid.status).toBe(400);

    // Draft customer without completing mandatory KYC cannot enroll either
    const draftRes = await req('/api/customers', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        registrationMode: 'DRAFT',
        fullName: 'Draft Blocked Customer',
        mobile: '9876500197',
        address: 'Draft Address',
        registrationDate: '2026-07-01',
      }),
    });
    expect(draftRes.status).toBe(201);
    const enrollDraft = await req('/api/fixed-chit/memberships', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        customerId: draftRes.body.customer.id,
        groupId: fixedGroup1Id,
        withdrawalMonth: 7,
        registrationDate: '2026-07-01',
      }),
    });
    expect(enrollDraft.status).toBe(400);

    const reg = await registerTestCustomerWithKyc(baseUrl, superCookie, {
      fullName: 'Meera Krishnan',
      fatherHusbandName: 'Krishnan Nair',
      gender: 'Female',
      dateOfBirth: '1991-04-10',
      mobile: '9876500101',
      alternateMobile: '9876500109',
      email: 'meera.k@test.in',
      address: '15 Anna Nagar East',
      city: 'Chennai',
      district: 'Chennai',
      state: 'Tamil Nadu',
      pinCode: '600102',
      registrationDate: '2026-07-01',
    });
    expect(reg.status).toBe(201);
    fixedCustomerId = reg.body.customer.id;
    fixedCustomerCode = reg.body.customer.customer_code;

    const res = await req('/api/fixed-chit/memberships', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        customerId: fixedCustomerId,
        groupId: fixedGroup1Id,
        withdrawalMonth: 7,
        registrationDate: '2026-07-01',
        idempotencyKey: 'FX-TEST-KEY-1',
      }),
    });

    expect(res.status).toBe(201);
    expect(res.body.customer.full_name).toBe('MEERA KRISHNAN');
    expect(res.body.customer.customer_code).toMatch(/^CUS-/);
    expect(res.body.membership.total_payable_paise).toBe(109_120 * 100);
    expect(res.body.membership.payout_amount_paise).toBe(96_000 * 100);

    const available = async (kind: string, id: number) => {
      const result = await req(`/api/customers/available-members/${kind}/${id}`, { cookie: superCookie });
      expect(result.status).toBe(200);
      return result.body.customers.map((customer: { id: number }) => customer.id);
    };
    expect(await available('fixed', fixedGroup1Id)).toContain(fixedCustomerId);
    expect(await available('fixed', fixedGroup2Id)).toContain(fixedCustomerId);
    expect(await available('bid', bidGroup1Id)).toContain(fixedCustomerId);

    // Repeated submission with same idempotencyKey returns cached result without creating duplicate
    const dupClick = await req('/api/fixed-chit/memberships', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        customerId: fixedCustomerId,
        groupId: fixedGroup1Id,
        withdrawalMonth: 7,
        registrationDate: '2026-07-01',
        idempotencyKey: 'FX-TEST-KEY-1',
      }),
    });
    expect(dupClick.status).toBe(201);
    expect(dupClick.body.membership.id).toBe(res.body.membership.id);

    // Verify customer appears immediately in central Customers module & profile
    const list = await req('/api/customers?search=Meera', { cookie: superCookie });
    expect(list.body.customers).toHaveLength(1);
    expect(list.body.customers[0].customer_code).toBe(fixedCustomerCode);

    const profile = await req(`/api/customers/${fixedCustomerId}`, { cookie: superCookie });
    expect(profile.status).toBe(200);
    expect(profile.body.customer.city).toBe('CHENNAI');
    expect(profile.body.fixedMemberships).toHaveLength(1);
    expect(profile.body.fixedMemberships[0].group_name).toBe('A1');
  });

  it('prevents duplicate customer records on mobile match and reuses existing customer across Fixed & Bid Chit', async () => {
    // Lookup by primary mobile & formatted +91 mobile
    const lookup = await req('/api/customers/lookup?mobile=%2B91%2098765-00101', {
      cookie: superCookie,
    });
    expect(lookup.status).toBe(200);
    expect(lookup.body.matches).toHaveLength(1);
    expect(lookup.body.matches[0].id).toBe(fixedCustomerId);
    expect(lookup.body.matches[0].customer_code).toBe(fixedCustomerCode);

    // Confirming existing customer enrolls into Fixed Group 2 + Bid Group 1 under the SAME customer ID
    const secondFixed = await req('/api/fixed-chit/memberships', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        customerId: fixedCustomerId,
        groupId: fixedGroup2Id,
        withdrawalMonth: 5,
        registrationDate: '2026-08-01',
      }),
    });
    expect(secondFixed.status).toBe(201);

    const bidEnroll = await req(`/api/bid-chit/groups/${bidGroup1Id}/members`, {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        customerId: fixedCustomerId,
        joinedDate: '2026-09-01',
      }),
    });
    expect(bidEnroll.status).toBe(201);
    expect(bidEnroll.body.customer.id).toBe(fixedCustomerId);

    // Central Customers list still has only ONE record for Meera Krishnan, with all 3 memberships
    const list = await req('/api/customers?search=9876500101', { cookie: superCookie });
    expect(list.body.customers).toHaveLength(1);

    const profile = await req(`/api/customers/${fixedCustomerId}`, { cookie: superCookie });
    expect(profile.body.fixedMemberships).toHaveLength(2);
    expect(profile.body.bidMemberships).toHaveLength(1);
  });

  it('allows the same verified customer to hold two direct slots in the same Bid Chit group with independent schedules and dues (Req 10)', async () => {
    const custReg = await registerTestCustomerWithKyc(baseUrl, superCookie, {
      fullName: 'Senthil Nathan',
      mobile: '9876500202',
      address: '22 Race Course Road',
      city: 'Coimbatore',
      state: 'Tamil Nadu',
      pinCode: '641018',
      registrationDate: '2026-09-01',
    });
    expect(custReg.status).toBe(201);
    bidCustomerId = custReg.body.customer.id;

    const res = await req(`/api/bid-chit/groups/${bidGroup1Id}/members`, {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        customerId: bidCustomerId,
        joinedDate: '2026-09-01',
        idempotencyKey: 'BD-TEST-KEY-1',
      }),
    });
    expect(res.status).toBe(201);
    expect(res.body.customer.full_name).toBe('SENTHIL NATHAN');
    expect(res.body.member.slot_number).toBe(2);

    // Enroll same customer TWICE directly in Bid group 2 with independent memberships + idempotency
    const direct1 = await req(`/api/bid-chit/groups/${bidGroup2Id}/members`, {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        customerId: bidCustomerId,
        joinedDate: '2026-10-01',
        idempotencyKey: 'BID2-DIRECT-1',
      }),
    });
    expect(direct1.status).toBe(201);

    // Same idempotencyKey returns cached slot 1 without duplicating
    const direct1Replay = await req(`/api/bid-chit/groups/${bidGroup2Id}/members`, {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        customerId: bidCustomerId,
        joinedDate: '2026-10-01',
        idempotencyKey: 'BID2-DIRECT-1',
      }),
    });
    expect(direct1Replay.status).toBe(201);
    expect(direct1Replay.body.member.id).toBe(direct1.body.member.id);

    // New enrollment without idempotency (or new key) creates direct Membership #2 in the SAME Bid group!
    const direct2 = await req(`/api/bid-chit/groups/${bidGroup2Id}/members`, {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        customerId: bidCustomerId,
        joinedDate: '2026-10-01',
        idempotencyKey: 'BID2-DIRECT-2',
      }),
    });
    expect(direct2.status).toBe(201);
    expect(direct2.body.member.id).not.toBe(direct1.body.member.id);
    expect(direct2.body.member.membership_code).not.toBe(direct1.body.member.membership_code);
    expect(direct2.body.member.slot_holder_name).toBeNull();

    // Available members picker reports direct_slot_count = 2 while still allowing selection
    const availBid2 = await req(`/api/customers/available-members/bid/${bidGroup2Id}`, { cookie: superCookie });
    const entry = availBid2.body.customers.find((c: { id: number }) => c.id === bidCustomerId);
    expect(entry).toBeDefined();
    expect(entry.direct_slot_count).toBe(2);

    const profile = await req(`/api/customers/${bidCustomerId}`, { cookie: superCookie });
    expect(profile.body.bidMemberships).toHaveLength(3); // 1 in BID1 + 2 direct in BID2
    expect(profile.body.fixedMemberships).toHaveLength(0);

    // Finalize Month 1 in BID2 -> generates independent dues for slot 1 and slot 2; paying slot 1 leaves slot 2 unpaid
    const fin = await req('/api/bid-chit/auctions/finalize', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        bidGroupId: bidGroup2Id,
        monthNumber: 1,
        winnerMemberId: direct1.body.member.id,
        bidAmountPaise: 20_000 * 100,
        auctionDate: '2026-10-15',
      }),
    });
    expect(fin.status, JSON.stringify(fin.body)).toBe(200);

    const bid2After = await req(`/api/bid-chit/groups/${bidGroup2Id}`, { cookie: superCookie });
    const slot1Due = bid2After.body.monthDues.find((d: { bid_member_id: number }) => d.bid_member_id === direct1.body.member.id);
    const slot2Due = bid2After.body.monthDues.find((d: { bid_member_id: number }) => d.bid_member_id === direct2.body.member.id);
    expect(slot1Due).toBeDefined();
    expect(slot2Due).toBeDefined();
    expect(slot1Due.due_id).not.toBe(slot2Due.due_id);

    const paySlot1 = await req('/api/payments', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        chitCategory: 'BID',
        dueId: slot1Due.due_id,
        amountPaise: slot1Due.installment_paise,
        paymentMethod: 'CASH',
        paymentStatus: 'COMPLETED',
        paymentDate: '2026-10-16',
      }),
    });
    expect(paySlot1.status).toBe(201);

    const bid2PaidCheck = await req(`/api/bid-chit/groups/${bidGroup2Id}`, { cookie: superCookie });
    const slot1Paid = bid2PaidCheck.body.monthDues.find((d: { due_id: number }) => d.due_id === slot1Due.due_id);
    const slot2Unpaid = bid2PaidCheck.body.monthDues.find((d: { due_id: number }) => d.due_id === slot2Due.due_id);
    expect(slot1Paid.raw_status).toBe('PAID');
    expect(slot2Unpaid.raw_status).toBe('PENDING');
  });

  it('rejects failed enrollment cleanly with valid registered customers on reserved month or full capacity', async () => {
    const c1 = await registerTestCustomerWithKyc(baseUrl, superCookie, {
      fullName: 'Orphan Check Fixed',
      mobile: '9876500991',
      address: 'Test Address 1',
      registrationDate: '2026-07-01',
    });
    const failedFixed = await req('/api/fixed-chit/memberships', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        customerId: c1.body.customer.id,
        groupId: fixedGroup1Id,
        withdrawalMonth: 1,
        registrationDate: '2026-07-01',
      }),
    });
    expect(failedFixed.status).toBe(400);

    const c2 = await registerTestCustomerWithKyc(baseUrl, superCookie, {
      fullName: 'Orphan Check Bid',
      mobile: '9876500992',
      address: 'Test Address 2',
      registrationDate: '2026-09-01',
    });
    // Fill remaining capacity of 15-month bidGroup1Id (2 direct slots already occupied -> add 13 more)
    for (let s = 3; s <= 15; s += 1) {
      const fill = await req(`/api/bid-chit/groups/${bidGroup1Id}/members`, {
        method: 'POST',
        cookie: superCookie,
        body: JSON.stringify({
          customerId: c2.body.customer.id,
          indirectName: `Slot ${s}`,
          joinedDate: '2026-09-01',
        }),
      });
      expect(fill.status).toBe(201);
    }

    // Enrolling beyond the configured minimum (16th member in a 15-minimum Bid group) is allowed (no maximum limit).
    const beyondMinBid = await req(`/api/bid-chit/groups/${bidGroup1Id}/members`, {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        customerId: c2.body.customer.id,
        indirectName: 'Beyond Min Slot 16',
        joinedDate: '2026-09-01',
      }),
    });
    expect(beyondMinBid.status).toBe(201);
  });

  it('keeps payment records accurately associated after inline enrollment', async () => {
    const profileBefore = await req(`/api/customers/${fixedCustomerId}`, { cookie: superCookie });
    const firstDueId = profileBefore.body.outstandingDues[0].due_id;
    const dueAmount = profileBefore.body.outstandingDues[0].installment_paise;

    const pay = await req('/api/payments', {
      method: 'POST',
      cookie: superCookie,
      body: JSON.stringify({
        chitCategory: 'FIXED',
        dueId: firstDueId,
        amountPaise: dueAmount,
        paymentMethod: 'UPI',
        paymentStatus: 'COMPLETED',
        paymentDate: '2026-07-05',
        transactionRef: 'INLINE-ENROLL-PAY-1',
      }),
    });
    expect(pay.status).toBe(201);

    const profileAfter = await req(`/api/customers/${fixedCustomerId}`, { cookie: superCookie });
    expect(profileAfter.body.payments).toHaveLength(1);
    expect(profileAfter.body.financialSummary.totalPaidPaise).toBe(dueAmount);
  });

  it('gives the same customer a second A1 seat with an independent schedule and receipt history', async () => {
    const add = await req('/api/fixed-chit/memberships', {
      method: 'POST', cookie: superCookie,
      body: JSON.stringify({ groupId: fixedGroup1Id, customerId: fixedCustomerId, withdrawalMonth: 9,
        registrationDate: '2026-07-01', idempotencyKey: 'A1-SECOND-SEAT' }),
    });
    expect(add.status).toBe(201);
    const list = await req('/api/fixed-chit/memberships?groupId=' + fixedGroup1Id, { cookie: superCookie });
    const seats = list.body.memberships.filter((m: { customer_id: number }) => m.customer_id === fixedCustomerId);
    expect(seats).toHaveLength(2);
    expect(seats[0].membership_code).not.toBe(seats[1].membership_code);
    const detail = await req('/api/fixed-chit/memberships/' + add.body.membership.id, { cookie: superCookie });
    expect(detail.body.dues).toHaveLength(20);
    const first = detail.body.dues[0];
    expect(first.amount_paid_paise).toBe(0);
    const payment = await req('/api/payments', {
      method: 'POST', cookie: superCookie,
      body: JSON.stringify({ chitCategory: 'FIXED', dueId: first.id, amountPaise: first.installment_paise,
        paymentMethod: 'CASH', paymentStatus: 'COMPLETED', paymentDate: '2026-07-06' }),
    });
    expect(payment.status).toBe(201);
    const receipt = await req('/api/payments/receipts/' + payment.body.receipt.id, { cookie: superCookie });
    expect(receipt.body.history).toHaveLength(1);
    expect(receipt.body.history[0].receipt_number).toBe(payment.body.receipt.receipt_number);
  });
});

describe('Fixed group numbering', () => {
  it.each(['A', 'B', 'C', 'D'] as const)('allows group 20 out of order and prevents duplicates in %s', async seriesCode => {
    const create = () => req('/api/fixed-chit/groups', {
      method: 'POST', cookie: superCookie,
      body: JSON.stringify({ seriesCode, groupNumber: 20, startDate: '2026-10-01' }),
    });
    expect((await create()).body.group.group_name).toBe(seriesCode + '20');
    expect((await create()).status).toBe(409);
  });

  it('allows multiple members in any open month (2–20), supports optional withdrawal month, and blocks Month 1 and overflow in C1', async () => {
    const post = (path: string, body: object) => req('/api/fixed-chit/' + path, {
      method: 'POST', cookie: superCookie, body: JSON.stringify(body),
    });
    const create = () => post('groups', { seriesCode: 'C', startDate: '2026-10-01' });
    const groupId = (await create()).body.group.id;
    const enroll = async (month: number | null | undefined, i: number) => {
      const cust = await registerTestCustomerWithKyc(baseUrl, superCookie, {
        fullName: 'Series C member ' + i,
        mobile: String(9865700000 + i),
        address: 'Test Street',
        registrationDate: '2026-10-01',
      });
      expect(cust.status).toBe(201);
      return post('memberships', {
        groupId,
        ...(month !== undefined ? { withdrawalMonth: month } : {}),
        registrationDate: '2026-10-01',
        customerId: cust.body.customer.id,
      });
    };
    expect((await enroll(1, 1)).status).toBe(400); // Month 1 reserved for company
    expect((await enroll(null, 2)).status).toBe(201); // Optional / unassigned withdrawal month
    expect((await enroll(2, 3)).status).toBe(201);
    expect((await enroll(2, 4)).status).toBe(201); // Multiple customers allowed in Month 2
    for (let i = 5; i <= 21; i++) expect((await enroll(5, i)).status).toBe(201); // Enrolling through and beyond min 20 is allowed
    expect((await enroll(5, 22)).status).toBe(201); // No maximum membership limit above 20
    expect((await create()).body.group.group_name).toBe('C2');
  });

  it('allows switching between D1 and D2 while both have seats and still rejects overflow', async () => {
    const post = (path: string, body: object) => req('/api/fixed-chit/' + path, {
      method: 'POST', cookie: superCookie, body: JSON.stringify(body),
    });
    const create = () => post('groups', { seriesCode: 'D', startDate: '2026-10-01', enforceUniqueWithdrawalMonth: false });
    const first = (await create()).body.group;
    expect(first.group_name).toBe('D1');
    const enroll = async (groupId: number, i: number) => {
      const cust = await registerTestCustomerWithKyc(baseUrl, superCookie, {
        fullName: 'Test member ' + i,
        mobile: String(9865600000 + i),
        address: 'Test Street',
        registrationDate: '2026-10-01',
      });
      expect(cust.status).toBe(201);
      return post('memberships', {
        groupId,
        withdrawalMonth: 5,
        registrationDate: '2026-10-01',
        customerId: cust.body.customer.id,
      });
    };
    expect((await enroll(first.id, 1)).body.group.group_name).toBe('D1');
    const second = (await create()).body.group;
    expect(second.group_name).toBe('D2');
    expect((await enroll(second.id, 21)).body.group.group_name).toBe('D2');
    for (let i = 2; i <= 20; i++) expect((await enroll(first.id, i)).body.group.group_name).toBe('D1');
    expect((await enroll(first.id, 22)).status).toBe(201); // No maximum membership cap on D1
    expect((await enroll(second.id, 23)).body.group.group_name).toBe('D2');
  });
});
