import tls from 'node:tls';
import { Pool, types, type PoolClient, type QueryResultRow } from 'pg';
import { EXPECTED_SUPABASE_PROJECT_REF } from './supabaseClient';
import { SUPABASE_ROOT_2021_CA_PEM } from './supabaseCa';

if (typeof window !== 'undefined') {
  throw new Error('server/db/postgres.ts must never be imported in browser/frontend code.');
}

// Configure deterministic PostgreSQL wire-type parsers so numeric sums, IDs,
// calendar DATEs, and timestamps preserve exact compatibility across Node & React.
let typeParsersConfigured = false;
function configurePgTypeParsers(): void {
  if (typeParsersConfigured) return;
  typeParsersConfigured = true;

  // OID 20: int8 / BIGINT (IDs, integer paise amounts, COUNT(*))
  types.setTypeParser(20, (val: string) => {
    const parsed = Number(val);
    if (!Number.isSafeInteger(parsed)) {
      throw new Error(`PostgreSQL BIGINT value exceeds JS safe integer range: ${val}`);
    }
    return parsed;
  });

  // OID 1700: NUMERIC (e.g. SUM(BIGINT) aggregate results)
  types.setTypeParser(1700, (val: string) => {
    const parsed = Number(val);
    if (!Number.isFinite(parsed)) {
      throw new Error(`PostgreSQL NUMERIC value could not be converted cleanly: ${val}`);
    }
    return parsed;
  });

  // OID 1082: DATE -> preserve exact YYYY-MM-DD calendar string without timezone shift
  types.setTypeParser(1082, (val: string) => val);

  // OID 1114 / 1184: TIMESTAMP / TIMESTAMPTZ -> consistent ISO-8601 UTC string
  types.setTypeParser(1114, (val: string) => new Date(`${val.replace(' ', 'T')}Z`).toISOString());
  types.setTypeParser(1184, (val: string) => new Date(val).toISOString());
}

configurePgTypeParsers();

let cachedPool: Pool | null = null;
let cachedPoolKey: string | null = null;
let initPromise: Promise<void> | null = null;
let initKey: string | null = null;

export function isTestRuntime(): boolean {
  return process.env.NODE_ENV === 'test' || Boolean(process.env.VITEST);
}

export function validateDatabaseUrl(rawUrl: string, options: { requireIsolatedTestTarget?: boolean } = {}): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Invalid PostgreSQL connection string format.');
  }
  if (!['postgres:', 'postgresql:'].includes(parsed.protocol)) {
    throw new Error('PostgreSQL connection URL must use postgres:// or postgresql://.');
  }
  const dbName = parsed.pathname.replace(/^\/+/, '');
  if (!dbName) {
    throw new Error('PostgreSQL connection URL must specify a database name.');
  }

  const host = parsed.hostname.toLowerCase();
  const user = decodeURIComponent(parsed.username || '').toLowerCase();

  if (options.requireIsolatedTestTarget) {
    const prodUrl = process.env.DATABASE_URL?.trim();
    if (prodUrl && rawUrl.trim() === prodUrl) {
      throw new Error('Security violation: TEST_DATABASE_URL must never match production DATABASE_URL.');
    }
    if (
      host.includes('supabase.co') ||
      host.includes('supabase.com') ||
      host.includes(EXPECTED_SUPABASE_PROJECT_REF) ||
      user.includes(EXPECTED_SUPABASE_PROJECT_REF) ||
      host.includes('vilvah') ||
      dbName.toLowerCase().includes('vilvah')
    ) {
      throw new Error(
        'Security violation: Test runtime refused connection targeting Supabase/production/external host.',
      );
    }
    if (host !== '127.0.0.1' && host !== 'localhost') {
      throw new Error(
        `Security violation: Isolated test database must bind strictly to 127.0.0.1 or localhost (got "${host}").`,
      );
    }
    return parsed;
  }

  // Runtime mode: fail closed if a Supabase project ref is present and does not match dxbthtswkzqzekgwyyqx.
  const hostRefMatch = host.match(/^(?:db\.)?([a-z]{20})\.supabase\.co$/);
  const userRefMatch = user.match(/^postgres\.([a-z]{20})$/);
  const detectedRef = hostRefMatch?.[1] || userRefMatch?.[1] || null;
  if (detectedRef && detectedRef !== EXPECTED_SUPABASE_PROJECT_REF) {
    throw new Error(
      `DATABASE_URL targets project "${detectedRef}" instead of "${EXPECTED_SUPABASE_PROJECT_REF}". Refusing cross-project connection.`,
    );
  }
  if (host.includes('vilvah') || dbName.toLowerCase().includes('vilvah')) {
    throw new Error('Security violation: Refusing connection to unrelated project database.');
  }
  return parsed;
}

export function resolveActiveDatabaseUrl(): { rawUrl: string; parsed: URL; mode: 'test' | 'runtime' } {
  const testMode = isTestRuntime();
  if (testMode) {
    const rawTestUrl = process.env.TEST_DATABASE_URL?.trim();
    if (!rawTestUrl) {
      throw new Error(
        'Missing TEST_DATABASE_URL in test runtime. Refusing to fall back to production DATABASE_URL.',
      );
    }
    const parsed = validateDatabaseUrl(rawTestUrl, { requireIsolatedTestTarget: true });
    return { rawUrl: rawTestUrl, parsed, mode: 'test' };
  }

  const rawUrl = process.env.DATABASE_URL?.trim();
  if (!rawUrl) {
    throw new Error('Missing server environment variable DATABASE_URL.');
  }
  const parsed = validateDatabaseUrl(rawUrl, { requireIsolatedTestTarget: false });
  return { rawUrl, parsed, mode: 'runtime' };
}

export function getPgTargetInfo(): {
  mode: 'test' | 'runtime';
  host: string;
  port: number;
  database: string;
  isLocal: boolean;
} {
  const { parsed, mode } = resolveActiveDatabaseUrl();
  const host = parsed.hostname.toLowerCase();
  return {
    mode,
    host,
    port: parsed.port ? Number(parsed.port) : 5432,
    database: parsed.pathname.replace(/^\/+/, ''),
    isLocal: host === 'localhost' || host === '127.0.0.1',
  };
}

export function getPgSslOptions(parsed: URL): false | { rejectUnauthorized: true; ca: string[] } {
  const host = parsed.hostname.toLowerCase();
  const isLocal = host === 'localhost' || host === '127.0.0.1';
  if (isLocal) {
    return false;
  }

  const caBundle: string[] = [...tls.rootCertificates, SUPABASE_ROOT_2021_CA_PEM];
  const extraCa = process.env.PG_SSL_CA_PEM?.trim();
  if (extraCa) {
    caBundle.push(extraCa.replace(/\\n/g, '\n'));
  }

  return {
    rejectUnauthorized: true,
    ca: caBundle,
  };
}

export function isPoolExhaustedError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: string; message?: string };
  const msg = String(e.message || '');
  return (
    e.code === '53300' ||
    /EMAXCONNSESSION|max clients reached|remaining connection slots are reserved|too many clients already/i.test(
      msg,
    )
  );
}

function isTransientConnectionAcquireError(err: unknown): boolean {
  if (isPoolExhaustedError(err)) return true;
  if (!err || typeof err !== 'object') return false;
  const e = err as { code?: string; message?: string };
  const msg = String(e.message || '');
  return (
    e.code === 'ECONNRESET' ||
    /Connection terminated unexpectedly|timeout exceeded when trying to connect/i.test(msg)
  );
}

async function sleepMs(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function withTransientPoolRetry<T>(operation: () => Promise<T>): Promise<T> {
  const delays = [120, 300, 600];
  let attempt = 0;
  while (true) {
    try {
      return await operation();
    } catch (err) {
      if (attempt >= delays.length || !isTransientConnectionAcquireError(err)) {
        throw err;
      }
      const jitter = Math.floor(Math.random() * 60);
      await sleepMs(delays[attempt] + jitter);
      attempt += 1;
    }
  }
}

/**
 * In serverless Vercel runtimes, Supabase Supavisor Session Mode (port 5432) is
 * strictly capped at 15 total client sessions across all frozen/warm containers
 * and throws EMAXCONNSESSION under concurrency. Upgrading `.pooler.supabase.com:5432`
 * to Supavisor Transaction Mode (`:6543`) enables 200+ multiplexed serverless clients
 * without altering credentials or project routing.
 */
export function resolvePoolConnectionUrl(parsed: URL, rawUrl: string, isServerless: boolean): {
  connectionString: string;
  targetUrl: URL;
} {
  const host = parsed.hostname.toLowerCase();
  if (
    isServerless &&
    host.endsWith('.pooler.supabase.com') &&
    (!parsed.port || parsed.port === '5432')
  ) {
    const upgraded = new URL(parsed.toString());
    upgraded.port = '6543';
    return { connectionString: upgraded.toString(), targetUrl: upgraded };
  }
  return { connectionString: rawUrl, targetUrl: parsed };
}

export function getPgPool(): Pool {
  const { rawUrl, parsed, mode } = resolveActiveDatabaseUrl();
  const isVercel = Boolean(process.env.VERCEL);
  const { connectionString, targetUrl } = resolvePoolConnectionUrl(
    parsed,
    rawUrl,
    mode === 'runtime' && isVercel,
  );
  const activeKey = `${mode}:${connectionString}`;
  if (cachedPool && cachedPoolKey === activeKey) return cachedPool;

  if (cachedPool && cachedPoolKey !== activeKey) {
    void cachedPool.end().catch(() => {});
    cachedPool = null;
    initPromise = null;
  }

  cachedPool = new Pool({
    connectionString,
    max: mode === 'test' ? 6 : isVercel ? 3 : 10,
    idleTimeoutMillis: isVercel ? 1_000 : 30_000,
    allowExitOnIdle: isVercel,
    connectionTimeoutMillis: 10_000,
    statement_timeout: 30_000,
    query_timeout: 30_000,
    ssl: getPgSslOptions(parsed),
  });
  cachedPoolKey = activeKey;

  cachedPool.on('error', (err) => {
    console.error('Unexpected PostgreSQL pool error:', err.message);
  });

  return cachedPool;
}

export async function pgQuery<T extends QueryResultRow = Record<string, unknown>>(
  sql: string,
  params: unknown[] = [],
  client?: PoolClient,
): Promise<T[]> {
  if (client) {
    const result = await client.query<T>(sql, params);
    return result.rows;
  }
  return withTransientPoolRetry(async () => {
    const result = await getPgPool().query<T>(sql, params);
    return result.rows;
  });
}

export async function pgQueryOne<T extends QueryResultRow = Record<string, unknown>>(
  sql: string,
  params: unknown[] = [],
  client?: PoolClient,
): Promise<T | undefined> {
  const rows = await pgQuery<T>(sql, params, client);
  return rows[0];
}

export async function pgExecute(
  sql: string,
  params: unknown[] = [],
  client?: PoolClient,
): Promise<{ rowCount: number }> {
  if (client) {
    const result = await client.query(sql, params);
    return { rowCount: result.rowCount ?? 0 };
  }
  return withTransientPoolRetry(async () => {
    const result = await getPgPool().query(sql, params);
    return { rowCount: result.rowCount ?? 0 };
  });
}

export async function runPgTransaction<T>(fn: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await withTransientPoolRetry(() => getPgPool().connect());
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    try {
      await client.query('ROLLBACK');
    } catch {
      // Preserve original transaction error
    }
    throw err;
  } finally {
    client.release();
  }
}

export async function nextPgSequenceId(
  tableName: string,
  columnName = 'id',
  client?: PoolClient,
): Promise<number> {
  const row = await pgQueryOne<{ next_id: number }>(
    `SELECT nextval(pg_get_serial_sequence($1, $2)) AS next_id`,
    [tableName, columnName],
    client,
  );
  if (!row || typeof row.next_id !== 'number') {
    throw new Error(`Unable to allocate next sequence value for ${tableName}.${columnName}`);
  }
  return row.next_id;
}

export function toJsonString(value: unknown, fallback = '[]'): string {
  if (typeof value === 'string') return value;
  if (value === null || value === undefined) return fallback;
  return JSON.stringify(value);
}

export function parseJsonValue<T>(value: unknown, fallback: T): T {
  if (value === null || value === undefined) return fallback;
  if (typeof value === 'string') {
    try {
      return JSON.parse(value) as T;
    } catch {
      return fallback;
    }
  }
  return value as T;
}

export async function ensurePgInitialized(): Promise<void> {
  const { rawUrl, mode } = resolveActiveDatabaseUrl();
  const activeKey = `${mode}:${rawUrl}`;
  if (initPromise && initKey === activeKey) {
    return initPromise;
  }

  initKey = activeKey;
  initPromise = (async () => {
    const check = await pgQueryOne<{
      ok: number;
      user_roles_count: number;
      settings_count: number;
      schema_ready: boolean;
    }>(`
      SELECT
        1 AS ok,
        (SELECT COUNT(*) FROM user_roles) AS user_roles_count,
        (SELECT COUNT(*) FROM company_settings) AS settings_count,
        (
          to_regclass('public.api_rate_limits') IS NOT NULL
          AND EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'customers' AND column_name = 'indirect_customers_json'
          )
          AND EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'fixed_customers' AND column_name = 'slot_holder_name'
          )
          AND EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'bid_members' AND column_name = 'slot_holder_name'
          )
          AND EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'payouts' AND column_name = 'bid_member_id'
          )
        ) AS schema_ready
    `);
    if (!check || check.ok !== 1) {
      throw new Error('PostgreSQL startup health check failed.');
    }
    if (check.user_roles_count < 2 || check.settings_count < 1) {
      throw new Error(
        'PostgreSQL schema appears unseeded (missing user_roles or company_settings). Apply migrations 001–005 first.',
      );
    }

    if (check.schema_ready) {
      return;
    }

    // Fallback for unpatched test/legacy schemas only; skipped on already-migrated production DB.
    await pgExecute(`
      DO $$
      BEGIN
        BEGIN
          ALTER TABLE fixed_customers ALTER COLUMN withdrawal_month DROP NOT NULL;
          ALTER TABLE fixed_customers DROP CONSTRAINT IF EXISTS fixed_customers_withdrawal_month_check;
          ALTER TABLE fixed_customers ADD CONSTRAINT fixed_customers_withdrawal_month_check
            CHECK (withdrawal_month IS NULL OR (withdrawal_month BETWEEN 2 AND 20));
        EXCEPTION WHEN OTHERS THEN NULL;
        END;

        BEGIN
          ALTER TABLE payouts DROP CONSTRAINT IF EXISTS payouts_bid_month_id_key;
          ALTER TABLE payouts ADD COLUMN IF NOT EXISTS bid_member_id BIGINT REFERENCES bid_members(id);
          CREATE UNIQUE INDEX IF NOT EXISTS ux_payouts_bid_month_member
            ON payouts(bid_month_id, bid_member_id)
            WHERE bid_member_id IS NOT NULL;
        EXCEPTION WHEN OTHERS THEN NULL;
        END;

        BEGIN
          ALTER TABLE customers ADD COLUMN IF NOT EXISTS indirect_customers_json JSONB NOT NULL DEFAULT '[]'::jsonb;
          ALTER TABLE fixed_customers ADD COLUMN IF NOT EXISTS slot_holder_name VARCHAR(250);
          ALTER TABLE bid_members ADD COLUMN IF NOT EXISTS slot_holder_name VARCHAR(250);
          DROP INDEX IF EXISTS ux_bid_members_active_customer;
          DROP INDEX IF EXISTS ux_bid_members_active_customer_slot;
        EXCEPTION WHEN OTHERS THEN NULL;
        END;

        BEGIN
          ALTER TABLE bid_month DROP CONSTRAINT IF EXISTS bid_month_whole_rupee_amounts_check;
          ALTER TABLE bid_month ADD CONSTRAINT bid_month_whole_rupee_amounts_check
            CHECK (applied_bid_paise % 100 = 0 AND installment_paise % 100 = 0);
          ALTER TABLE member_dues DROP CONSTRAINT IF EXISTS member_dues_whole_rupee_installment_check;
          ALTER TABLE member_dues ADD CONSTRAINT member_dues_whole_rupee_installment_check
            CHECK (installment_paise % 100 = 0);
        EXCEPTION WHEN OTHERS THEN NULL;
        END;

        BEGIN
          UPDATE company_settings
          SET kyc_max_file_size_bytes = 2097152
          WHERE kyc_max_file_size_bytes > 2097152;
        EXCEPTION WHEN OTHERS THEN NULL;
        END;

        BEGIN
          CREATE TABLE IF NOT EXISTS api_rate_limits (
            rate_key TEXT PRIMARY KEY,
            hits INTEGER NOT NULL DEFAULT 1,
            window_start TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            reset_at TIMESTAMPTZ NOT NULL
          );
          ALTER TABLE api_rate_limits ENABLE ROW LEVEL SECURITY;
          REVOKE ALL ON TABLE api_rate_limits FROM PUBLIC, anon, authenticated;
        EXCEPTION WHEN OTHERS THEN NULL;
        END;
      END $$;
    `);
  })().catch((err) => {
    initPromise = null;
    initKey = null;
    throw err;
  });

  return initPromise;
}

export async function resetPgStateForTests(): Promise<void> {
  if (!isTestRuntime()) {
    throw new Error('resetPgStateForTests() is strictly prohibited outside test runtime.');
  }
  initPromise = null;
  initKey = null;
  await closePgPool();
}

export async function verifyPostgresConnection(): Promise<{
  ok: boolean;
  database: string;
  currentUser: string;
  postgresVersion: string;
  connectionTime: string;
  publicTableCount: number;
  rlsTablesCount: number;
  appliedMigrations: Array<{ version: string; name: string }>;
  fixedSeriesCount: number;
  fixedScheduleCount: number;
  bidSchemeCount: number;
  bidStandardScheduleCount: number;
  kycCategoriesCount: number;
  companySettingsCount: number;
  userRolesCount: number;
}> {
  const meta = await pgQueryOne<{
    db_name: string;
    db_user: string;
    pg_ver: string;
    conn_time: string;
  }>(
    `SELECT current_database() AS db_name, current_user AS db_user, version() AS pg_ver, current_timestamp::text AS conn_time`,
  );
  const counts = await pgQueryOne<{
    public_tables: number;
    rls_tables: number;
    fixed_series: number;
    fixed_schedule: number;
    bid_scheme: number;
    bid_std_schedule: number;
    kyc_categories: number;
    company_settings: number;
    user_roles: number;
  }>(`
    SELECT
      (SELECT COUNT(*) FROM pg_tables WHERE schemaname = 'public') AS public_tables,
      (SELECT COUNT(*) FROM pg_tables WHERE schemaname = 'public' AND rowsecurity = TRUE) AS rls_tables,
      (SELECT COUNT(*) FROM fixed_series) AS fixed_series,
      (SELECT COUNT(*) FROM fixed_schedule) AS fixed_schedule,
      (SELECT COUNT(*) FROM bid_scheme) AS bid_scheme,
      (SELECT COUNT(*) FROM bid_standard_schedule) AS bid_std_schedule,
      (SELECT COUNT(*) FROM kyc_document_categories) AS kyc_categories,
      (SELECT COUNT(*) FROM company_settings) AS company_settings,
      (SELECT COUNT(*) FROM user_roles) AS user_roles
  `);
  const appliedMigrations = await pgQuery<{ version: string; name: string }>(
    `SELECT version, name FROM supabase_migrations.schema_migrations ORDER BY version`,
  );

  return {
    ok: true,
    database: meta?.db_name || '',
    currentUser: meta?.db_user || '',
    postgresVersion: meta?.pg_ver || '',
    connectionTime: meta?.conn_time || '',
    publicTableCount: Number(counts?.public_tables || 0),
    rlsTablesCount: Number(counts?.rls_tables || 0),
    appliedMigrations,
    fixedSeriesCount: Number(counts?.fixed_series || 0),
    fixedScheduleCount: Number(counts?.fixed_schedule || 0),
    bidSchemeCount: Number(counts?.bid_scheme || 0),
    bidStandardScheduleCount: Number(counts?.bid_std_schedule || 0),
    kycCategoriesCount: Number(counts?.kyc_categories || 0),
    companySettingsCount: Number(counts?.company_settings || 0),
    userRolesCount: Number(counts?.user_roles || 0),
  };
}

export async function closePgPool(): Promise<void> {
  if (cachedPool) {
    await cachedPool.end();
    cachedPool = null;
    cachedPoolKey = null;
  }
}
