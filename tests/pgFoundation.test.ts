import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  verifyPostgresConnection,
  validateDatabaseUrl,
  pgQueryOne,
  pgQuery,
  runPgTransaction,
  nextPgSequenceId,
  toJsonString,
  parseJsonValue,
  ensurePgInitialized,
  getPgTargetInfo,
} from '../server/db/postgres';
import {
  assertIsolatedTestDatabase,
  resetSyntheticTestData,
  shutdownTestDbPool,
} from './helpers/pgTestHelper';

describe('Phase 6B.1 PostgreSQL Foundation & Test Isolation', () => {
  beforeAll(async () => {
    assertIsolatedTestDatabase();
    await ensurePgInitialized();
  });

  afterAll(async () => {
    await resetSyntheticTestData();
    await shutdownTestDbPool();
  });

  it('connects exclusively to the isolated local PostgreSQL test database', async () => {
    const target = getPgTargetInfo();
    expect(target.mode).toBe('test');
    expect(target.isLocal).toBe(true);
    expect(['127.0.0.1', 'localhost']).toContain(target.host);
    expect(target.database).toBe('alaiammanchitfund_test');

    const status = await verifyPostgresConnection();
    expect(status.ok).toBe(true);
    expect(status.database).toBe('alaiammanchitfund_test');
    expect(status.publicTableCount).toBe(30);
    expect(status.rlsTablesCount).toBe(30);
    expect(status.appliedMigrations.map((m) => m.name)).toEqual([
      '001_initial_schema',
      '002_kyc_documents',
      '003_customer_profile_enhancements',
      '004_schema_alignment_and_security',
      '005_reference_seed_data',
      '006_final_seven_requirements_alignment',
      '009_shared_memberships',
      '010_expandable_e_series_fixed_chit',
    ]);
    expect(status.userRolesCount).toBe(2);
    expect(status.fixedSeriesCount).toBe(5);
    expect(status.fixedScheduleCount).toBe(80);
    expect(status.bidSchemeCount).toBe(4);
    expect(status.bidStandardScheduleCount).toBe(10);
    expect(status.kycCategoriesCount).toBe(9);
    expect(status.companySettingsCount).toBe(1);
  });

  it('fails closed when test runtime URL targets production, Supabase, VILVAH, or remote host', () => {
    const prodUrl = process.env.DATABASE_URL?.trim();
    if (prodUrl) {
      expect(() => validateDatabaseUrl(prodUrl, { requireIsolatedTestTarget: true })).toThrow(/Security violation/i);
    }
    expect(() =>
      validateDatabaseUrl('postgresql://postgres.dxbthtswkzqzekgwyyqx:pw@aws-0-eu-west-1.pooler.supabase.com:5432/postgres', {
        requireIsolatedTestTarget: true,
      }),
    ).toThrow(/Security violation/i);
    expect(() =>
      validateDatabaseUrl('postgresql://postgres:pw@db.vilvah.example.com:5432/vilvah', {
        requireIsolatedTestTarget: true,
      }),
    ).toThrow(/Security violation/i);
    expect(() =>
      validateDatabaseUrl('postgresql://postgres:pw@10.0.0.5:5432/testdb', {
        requireIsolatedTestTarget: true,
      }),
    ).toThrow(/127\.0\.0\.1 or localhost/i);
  });

  it('parses BIGINT, NUMERIC SUMs, DATEs (no timezone shift), TIMESTAMPTZ, UUID, and JSONB accurately', async () => {
    const row = await pgQueryOne<{
      big_id: number;
      num_sum: number;
      cal_date: string;
      ts_val: string;
      uuid_val: string;
      json_val: unknown;
      bool_val: boolean;
    }>(
      `SELECT
        987654321012::bigint AS big_id,
        SUM(amount)::numeric AS num_sum,
        DATE '2026-11-01' AS cal_date,
        TIMESTAMPTZ '2026-12-18T12:00:00Z' AS ts_val,
        gen_random_uuid()::text AS uuid_val,
        '["customers.view","payments.record"]'::jsonb AS json_val,
        TRUE AS bool_val
      FROM (VALUES (125000::bigint), (250000::bigint)) AS t(amount)`,
    );

    expect(typeof row?.big_id).toBe('number');
    expect(row?.big_id).toBe(987654321012);
    expect(typeof row?.num_sum).toBe('number');
    expect(row?.num_sum).toBe(375000);
    expect(row?.cal_date).toBe('2026-11-01');
    expect(typeof row?.ts_val).toBe('string');
    expect(row?.ts_val).toBe('2026-12-18T12:00:00.000Z');
    expect(row?.uuid_val).toMatch(/^[0-9a-f-]{36}$/);
    expect(toJsonString(row?.json_val)).toBe('["customers.view","payments.record"]');
    expect(parseJsonValue<string[]>(row?.json_val, [])).toEqual(['customers.view', 'payments.record']);
    expect(row?.bool_val).toBe(true);
  });

  it('commits atomic transactions, allocates unique sequence IDs, and rolls back cleanly on error', async () => {
    await resetSyntheticTestData();

    const allocated = await runPgTransaction(async (client) => {
      const seqId = await nextPgSequenceId('customers', 'id', client);
      const code = `CUST-${String(seqId).padStart(4, '0')}`;
      const inserted = await pgQueryOne<{ id: number; customer_code: string; registration_date: string }>(
        `INSERT INTO customers (id, customer_code, full_name, mobile, address, registration_date)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id, customer_code, registration_date`,
        [seqId, code, 'Synthetic Test Member', '9000000001', 'Synthetic Address', '2026-12-18'],
        client,
      );
      return inserted;
    });

    expect(allocated?.id).toBe(1);
    expect(allocated?.customer_code).toBe('CUST-0001');
    expect(allocated?.registration_date).toBe('2026-12-18');

    // Enforce unique constraint rejection & full rollback
    await expect(
      runPgTransaction(async (client) => {
        const seqId = await nextPgSequenceId('customers', 'id', client);
        await client.query(
          `INSERT INTO customers (id, customer_code, full_name, mobile, address, registration_date)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [seqId, `CUST-${String(seqId).padStart(4, '0')}`, 'Synthetic Valid Row', '9000000002', 'Addr 2', '2026-12-18'],
        );
        // Trigger duplicate mobile constraint failure
        const dupId = await nextPgSequenceId('customers', 'id', client);
        await client.query(
          `INSERT INTO customers (id, customer_code, full_name, mobile, address, registration_date)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [dupId, `CUST-${String(dupId).padStart(4, '0')}`, 'Synthetic Duplicate Mobile', '9000000001', 'Addr 3', '2026-12-18'],
        );
      }),
    ).rejects.toThrow();

    // Verify rollback left only the first committed row
    const rows = await pgQuery<{ id: number }>(`SELECT id FROM customers ORDER BY id`);
    expect(rows).toEqual([{ id: 1 }]);
  });
});
