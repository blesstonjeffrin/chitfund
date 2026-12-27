import fs from 'node:fs';
import path from 'node:path';
import type { PoolClient } from 'pg';
import {
  getPgTargetInfo,
  isTestRuntime,
  parseJsonValue,
  pgExecute,
  pgQuery,
  pgQueryOne,
  runPgTransaction,
} from '../db/postgres';
import { EXPECTED_SUPABASE_PROJECT_REF } from '../db/supabaseClient';
import { DEVELOPER_ADMIN_EMAIL } from '../db/constants';
import { isProductionRuntime, isVerifiedDeveloperAdmin, recordAuditLog } from '../security/auth';
import { deletePrivateKycFile } from './kycStorageService';
import type { AuthUser } from '../../shared/types';

export const DEMO_ENVIRONMENT_MARKER = 'ALAIAMMAN_ISOLATED_DEMO_DB';
export const EXPECTED_DEMO_DB_NAME = 'alaiammanchitfund_demo';
export const REQUIRED_BULK_DELETE_PHRASE = 'DELETE ALL DEMO DATA';
export const REQUIRED_WORKSPACE_DELETE_PHRASE = 'DELETE ALL DATA';
const LOCAL_DEMO_KYC_DIR = path.resolve(process.cwd(), 'private_storage', 'demo_kyc');

export interface DemoDeletionCounts {
  customers: number;
  fixedGroups: number;
  fixedMemberships: number;
  fixedDues: number;
  bidGroups: number;
  bidMemberships: number;
  bidMonths: number;
  bidDues: number;
  payments: number;
  receipts: number;
  payouts: number;
  kycDocuments: number;
  kycAuditLogs: number;
  notifications: number;
  idempotencyKeys: number;
  localKycFiles: number;
  totalRecords: number;
}

export class DemoResetGuardError extends Error {
  statusCode: number;
  constructor(message: string, statusCode = 403) {
    super(message);
    this.statusCode = statusCode;
  }
}

function countFilesRecursively(dir: string): number {
  if (!fs.existsSync(dir)) return 0;
  let total = 0;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) total += countFilesRecursively(abs);
    else if (entry.isFile()) total += 1;
  }
  return total;
}

/**
 * Multi-layer fail-closed verification ensuring bulk demo deletion can NEVER
 * target production Supabase (dxbthtswkzqzekgwyyqx), non-local hosts, or unverified DBs.
 */
export async function assertSafeDemoResetContext(
  user: AuthUser | undefined,
  client?: PoolClient,
): Promise<{
  environment: string;
  databaseName: string;
  host: string;
  markerVerified: boolean;
}> {
  if (!user) {
    throw new DemoResetGuardError('Authentication required.', 401);
  }
  if (!isVerifiedDeveloperAdmin(user)) {
    throw new DemoResetGuardError(
      'Forbidden: Only the authorized developer_admin account may inspect or execute demo dataset resets.',
      403,
    );
  }

  if (isProductionRuntime()) {
    throw new DemoResetGuardError(
      'Refused: Bulk demonstration data reset is strictly prohibited in production or Vercel runtimes.',
      403,
    );
  }

  const target = getPgTargetInfo();
  if (!target.isLocal || !['127.0.0.1', 'localhost'].includes(target.host)) {
    throw new DemoResetGuardError(
      `Refused: Bulk demonstration reset blocked for non-local database host "${target.host}".`,
      403,
    );
  }
  if (
    target.host.includes('supabase') ||
    target.host.includes(EXPECTED_SUPABASE_PROJECT_REF) ||
    target.host.includes('vilvah')
  ) {
    throw new DemoResetGuardError(
      'Refused: Production Supabase or external database targets cannot be used for demo data reset.',
      403,
    );
  }

  const allowedDbNames = isTestRuntime()
    ? [EXPECTED_DEMO_DB_NAME, 'alaiammanchitfund_test']
    : [EXPECTED_DEMO_DB_NAME];
  if (!allowedDbNames.includes(target.database)) {
    throw new DemoResetGuardError(
      `Refused: Expected isolated demonstration database "${EXPECTED_DEMO_DB_NAME}", got "${target.database}".`,
      403,
    );
  }

  const dbIdentity = await pgQueryOne<{ db_name: string }>(
    'SELECT current_database() AS db_name',
    [],
    client,
  );
  if (!dbIdentity || !allowedDbNames.includes(dbIdentity.db_name)) {
    throw new DemoResetGuardError(
      `Refused: Connected PostgreSQL current_database() "${dbIdentity?.db_name}" does not match expected demo database.`,
      403,
    );
  }

  const settings = await pgQueryOne<{ client_confirmations_json: unknown }>(
    'SELECT client_confirmations_json FROM company_settings ORDER BY id LIMIT 1',
    [],
    client,
  );
  const parsed = parseJsonValue<Record<string, unknown>>(settings?.client_confirmations_json, {});
  const marker = parsed.__demoEnvironmentMarker;
  const hasDemoRows = await pgQueryOne<{ cnt: number }>(
    `SELECT (
       (SELECT COUNT(*) FROM customers WHERE is_demo = TRUE) +
       (SELECT COUNT(*) FROM fixed_groups WHERE is_demo = TRUE) +
       (SELECT COUNT(*) FROM bid_group WHERE is_demo = TRUE)
     ) AS cnt`,
    [],
    client,
  );

  const markerOk = marker === DEMO_ENVIRONMENT_MARKER || (isTestRuntime() && (hasDemoRows?.cnt ?? 0) > 0);
  if (!markerOk) {
    throw new DemoResetGuardError(
      'Refused: Expected isolated demonstration database marker (__demoEnvironmentMarker) was not found in company_settings.',
      403,
    );
  }

  return {
    environment: isTestRuntime() ? 'test' : process.env.NODE_ENV || 'development',
    databaseName: dbIdentity.db_name,
    host: target.host,
    markerVerified: true,
  };
}

async function queryDemoCounts(client?: PoolClient): Promise<DemoDeletionCounts> {
  const row = await pgQueryOne<{
    customers: number;
    fixed_groups: number;
    fixed_memberships: number;
    fixed_dues: number;
    bid_groups: number;
    bid_memberships: number;
    bid_months: number;
    bid_dues: number;
    payments: number;
    receipts: number;
    payouts: number;
    kyc_documents: number;
    kyc_audit_logs: number;
    notifications: number;
    idempotency_keys: number;
  }>(
    `SELECT
      (SELECT COUNT(*) FROM customers WHERE is_demo = TRUE) AS customers,
      (SELECT COUNT(*) FROM fixed_groups WHERE is_demo = TRUE) AS fixed_groups,
      (SELECT COUNT(*) FROM fixed_customers WHERE is_demo = TRUE OR customer_id IN (SELECT id FROM customers WHERE is_demo = TRUE) OR group_id IN (SELECT id FROM fixed_groups WHERE is_demo = TRUE)) AS fixed_memberships,
      (SELECT COUNT(*) FROM fixed_dues WHERE fixed_customer_id IN (
        SELECT id FROM fixed_customers WHERE is_demo = TRUE OR customer_id IN (SELECT id FROM customers WHERE is_demo = TRUE) OR group_id IN (SELECT id FROM fixed_groups WHERE is_demo = TRUE)
      )) AS fixed_dues,
      (SELECT COUNT(*) FROM bid_group WHERE is_demo = TRUE) AS bid_groups,
      (SELECT COUNT(*) FROM bid_members WHERE is_demo = TRUE OR customer_id IN (SELECT id FROM customers WHERE is_demo = TRUE) OR bid_group_id IN (SELECT id FROM bid_group WHERE is_demo = TRUE)) AS bid_memberships,
      (SELECT COUNT(*) FROM bid_month WHERE bid_group_id IN (SELECT id FROM bid_group WHERE is_demo = TRUE)) AS bid_months,
      (SELECT COUNT(*) FROM member_dues WHERE bid_group_id IN (SELECT id FROM bid_group WHERE is_demo = TRUE) OR customer_id IN (SELECT id FROM customers WHERE is_demo = TRUE)) AS bid_dues,
      (SELECT COUNT(*) FROM payments WHERE is_demo = TRUE OR customer_id IN (SELECT id FROM customers WHERE is_demo = TRUE)) AS payments,
      (SELECT COUNT(*) FROM receipts WHERE customer_id IN (SELECT id FROM customers WHERE is_demo = TRUE) OR payment_id IN (
        SELECT id FROM payments WHERE is_demo = TRUE OR customer_id IN (SELECT id FROM customers WHERE is_demo = TRUE)
      )) AS receipts,
      (SELECT COUNT(*) FROM payouts WHERE is_demo = TRUE OR customer_id IN (SELECT id FROM customers WHERE is_demo = TRUE)) AS payouts,
      (SELECT COUNT(*) FROM customer_documents WHERE customer_id IN (SELECT id FROM customers WHERE is_demo = TRUE)) AS kyc_documents,
      (SELECT COUNT(*) FROM kyc_audit_logs WHERE customer_id IN (SELECT id FROM customers WHERE is_demo = TRUE)) AS kyc_audit_logs,
      (SELECT COUNT(*) FROM notifications WHERE
        (related_entity_type = 'customers' AND related_entity_id IN (SELECT id FROM customers WHERE is_demo = TRUE))
        OR (related_entity_type = 'payouts' AND related_entity_id IN (SELECT id FROM payouts WHERE is_demo = TRUE OR customer_id IN (SELECT id FROM customers WHERE is_demo = TRUE)))
        OR (related_entity_type IS NULL AND type = 'SYSTEM' AND title IN ('Demo Dataset Loaded', 'Client Demonstration Environment Ready', 'Account Register Ready'))
      ) AS notifications,
      (SELECT COUNT(*) FROM enrollment_idempotency_keys
       WHERE expires_at < NOW()
          OR response_body->'customer'->>'id' IN (SELECT id::text FROM customers WHERE is_demo = TRUE)) AS idempotency_keys`,
    [],
    client,
  );

  const localKycFiles = countFilesRecursively(LOCAL_DEMO_KYC_DIR);
  const counts: DemoDeletionCounts = {
    customers: row?.customers ?? 0,
    fixedGroups: row?.fixed_groups ?? 0,
    fixedMemberships: row?.fixed_memberships ?? 0,
    fixedDues: row?.fixed_dues ?? 0,
    bidGroups: row?.bid_groups ?? 0,
    bidMemberships: row?.bid_memberships ?? 0,
    bidMonths: row?.bid_months ?? 0,
    bidDues: row?.bid_dues ?? 0,
    payments: row?.payments ?? 0,
    receipts: row?.receipts ?? 0,
    payouts: row?.payouts ?? 0,
    kycDocuments: row?.kyc_documents ?? 0,
    kycAuditLogs: row?.kyc_audit_logs ?? 0,
    notifications: row?.notifications ?? 0,
    idempotencyKeys: row?.idempotency_keys ?? 0,
    localKycFiles,
    totalRecords: 0,
  };
  counts.totalRecords =
    counts.customers +
    counts.fixedGroups +
    counts.fixedMemberships +
    counts.fixedDues +
    counts.bidGroups +
    counts.bidMemberships +
    counts.bidMonths +
    counts.bidDues +
    counts.payments +
    counts.receipts +
    counts.payouts +
    counts.kycDocuments +
    counts.kycAuditLogs +
    counts.notifications +
    counts.idempotencyKeys +
    counts.localKycFiles;
  return counts;
}

export async function previewDemoDataReset(user: AuthUser | undefined): Promise<{
  context: {
    environment: string;
    databaseName: string;
    host: string;
    markerVerified: boolean;
    developerEmail: string;
  };
  counts: DemoDeletionCounts;
  alreadyEmpty: boolean;
}> {
  const ctx = await assertSafeDemoResetContext(user);
  const counts = await queryDemoCounts();
  return {
    context: { ...ctx, developerEmail: DEVELOPER_ADMIN_EMAIL },
    counts,
    alreadyEmpty: counts.totalRecords === 0,
  };
}

export async function executeDemoDataReset(params: {
  user: AuthUser | undefined;
  confirmationPhrase: string;
  ipAddress?: string | null;
}): Promise<{
  deleted: boolean;
  alreadyEmpty: boolean;
  message: string;
  deletedCounts: DemoDeletionCounts;
  preserved: {
    adminUsers: number;
    auditLogs: number;
    settingsPreserved: boolean;
  };
  context: {
    environment: string;
    databaseName: string;
  };
}> {
  if (params.confirmationPhrase !== REQUIRED_BULK_DELETE_PHRASE) {
    await assertSafeDemoResetContext(params.user);
    throw new DemoResetGuardError(
      `Invalid confirmation phrase. Type exactly "${REQUIRED_BULK_DELETE_PHRASE}" to confirm.`,
      400,
    );
  }

  let deletedFilesCount = 0;

  const outcome = await runPgTransaction(async (client) => {
    const ctx = await assertSafeDemoResetContext(params.user, client);

    const beforeCounts = await queryDemoCounts(client);
    if (beforeCounts.totalRecords === 0) {
      await recordAuditLog(
        {
          user: params.user,
          action: 'DEMO_DATA_BULK_RESET_SKIPPED_EMPTY',
          entityType: 'demo_dataset',
          details: {
            environment: ctx.environment,
            databaseName: ctx.databaseName,
            developerEmail: params.user!.email,
            result: 'ALREADY_EMPTY',
          },
          ipAddress: params.ipAddress,
        },
        client,
      );
      const preserved = await pgQueryOne<{ users_cnt: number; audit_cnt: number }>(
        `SELECT (SELECT COUNT(*) FROM users) AS users_cnt, (SELECT COUNT(*) FROM audit_logs) AS audit_cnt`,
        [],
        client,
      );
      return {
        deleted: false,
        alreadyEmpty: true,
        message: 'No demonstration records remain to delete.',
        deletedCounts: beforeCounts,
        preserved: {
          adminUsers: preserved?.users_cnt ?? 0,
          auditLogs: preserved?.audit_cnt ?? 0,
          settingsPreserved: true,
        },
        context: { environment: ctx.environment, databaseName: ctx.databaseName },
      };
    }

    // Delete ONLY is_demo = TRUE data and its FK-linked descendants; preserve users, user_roles,
    // company_settings, reference seeds, non-demo records, and audit_logs.
    await pgExecute(
      `DELETE FROM receipts WHERE customer_id IN (SELECT id FROM customers WHERE is_demo = TRUE)
       OR payment_id IN (SELECT id FROM payments WHERE is_demo = TRUE OR customer_id IN (SELECT id FROM customers WHERE is_demo = TRUE))`,
      [],
      client,
    );
    await pgExecute(
      `DELETE FROM payments WHERE is_demo = TRUE OR customer_id IN (SELECT id FROM customers WHERE is_demo = TRUE)`,
      [],
      client,
    );
    await pgExecute(
      `DELETE FROM shared_payout_allocations WHERE customer_id IN (SELECT id FROM customers WHERE is_demo = TRUE)
       OR payout_id IN (SELECT id FROM payouts WHERE is_demo = TRUE OR customer_id IN (SELECT id FROM customers WHERE is_demo = TRUE))`,
      [],
      client,
    );
    await pgExecute(
      `DELETE FROM payouts WHERE is_demo = TRUE OR customer_id IN (SELECT id FROM customers WHERE is_demo = TRUE)`,
      [],
      client,
    );
    await pgExecute(
      `DELETE FROM shared_due_allocations WHERE customer_id IN (SELECT id FROM customers WHERE is_demo = TRUE)
       OR fixed_due_id IN (SELECT id FROM fixed_dues WHERE fixed_customer_id IN (SELECT id FROM fixed_customers WHERE is_demo = TRUE OR customer_id IN (SELECT id FROM customers WHERE is_demo = TRUE) OR group_id IN (SELECT id FROM fixed_groups WHERE is_demo = TRUE)))
       OR member_due_id IN (SELECT id FROM member_dues WHERE bid_group_id IN (SELECT id FROM bid_group WHERE is_demo = TRUE) OR customer_id IN (SELECT id FROM customers WHERE is_demo = TRUE))`,
      [],
      client,
    );
    await pgExecute(
      `DELETE FROM shared_membership_share_history
       WHERE fixed_customer_id IN (SELECT id FROM fixed_customers WHERE is_demo = TRUE OR customer_id IN (SELECT id FROM customers WHERE is_demo = TRUE) OR group_id IN (SELECT id FROM fixed_groups WHERE is_demo = TRUE))
          OR bid_member_id IN (SELECT id FROM bid_members WHERE is_demo = TRUE OR customer_id IN (SELECT id FROM customers WHERE is_demo = TRUE) OR bid_group_id IN (SELECT id FROM bid_group WHERE is_demo = TRUE))`,
      [],
      client,
    );
    await pgExecute(
      `DELETE FROM member_dues WHERE bid_group_id IN (SELECT id FROM bid_group WHERE is_demo = TRUE)
       OR customer_id IN (SELECT id FROM customers WHERE is_demo = TRUE)`,
      [],
      client,
    );
    await pgExecute(
      `DELETE FROM bid_month WHERE bid_group_id IN (SELECT id FROM bid_group WHERE is_demo = TRUE)`,
      [],
      client,
    );
    await pgExecute(
      `DELETE FROM bid_members WHERE is_demo = TRUE
       OR customer_id IN (SELECT id FROM customers WHERE is_demo = TRUE)
       OR bid_group_id IN (SELECT id FROM bid_group WHERE is_demo = TRUE)`,
      [],
      client,
    );
    await pgExecute(`DELETE FROM bid_group WHERE is_demo = TRUE`, [], client);
    await pgExecute(
      `DELETE FROM fixed_dues WHERE fixed_customer_id IN (
        SELECT id FROM fixed_customers WHERE is_demo = TRUE OR customer_id IN (SELECT id FROM customers WHERE is_demo = TRUE) OR group_id IN (SELECT id FROM fixed_groups WHERE is_demo = TRUE)
      )`,
      [],
      client,
    );
    await pgExecute(
      `DELETE FROM fixed_customers WHERE is_demo = TRUE
       OR customer_id IN (SELECT id FROM customers WHERE is_demo = TRUE)
       OR group_id IN (SELECT id FROM fixed_groups WHERE is_demo = TRUE)`,
      [],
      client,
    );
    await pgExecute(
      `DELETE FROM fixed_group_extension_logs WHERE fixed_group_id IN (SELECT id FROM fixed_groups WHERE is_demo = TRUE)`,
      [],
      client,
    );
    await pgExecute(
      `DELETE FROM fixed_group_schedule WHERE fixed_group_id IN (SELECT id FROM fixed_groups WHERE is_demo = TRUE)`,
      [],
      client,
    );
    await pgExecute(`DELETE FROM fixed_groups WHERE is_demo = TRUE`, [], client);
    await pgExecute(
      `DELETE FROM enrollment_idempotency_keys
       WHERE expires_at < NOW()
          OR response_body->'customer'->>'id' IN (SELECT id::text FROM customers WHERE is_demo = TRUE)`,
      [],
      client,
    );
    await pgExecute(
      `DELETE FROM notifications WHERE
       (related_entity_type = 'customers' AND related_entity_id IN (SELECT id FROM customers WHERE is_demo = TRUE))
       OR (related_entity_type = 'payouts' AND related_entity_id IN (SELECT id FROM payouts WHERE is_demo = TRUE))
       OR (related_entity_type IS NULL AND type = 'SYSTEM' AND title IN ('Demo Dataset Loaded', 'Client Demonstration Environment Ready', 'Account Register Ready'))`,
      [],
      client,
    );
    await pgExecute(
      `DELETE FROM kyc_audit_logs WHERE customer_id IN (SELECT id FROM customers WHERE is_demo = TRUE)`,
      [],
      client,
    );
    await pgExecute(
      `DELETE FROM customer_documents WHERE customer_id IN (SELECT id FROM customers WHERE is_demo = TRUE)`,
      [],
      client,
    );
    await pgExecute(`DELETE FROM customers WHERE is_demo = TRUE`, [], client);

    await recordAuditLog(
      {
        user: params.user,
        action: 'DEMO_DATA_BULK_DELETED',
        entityType: 'demo_dataset',
        details: {
          developerEmail: params.user!.email,
          roleName: params.user!.roleName,
          environment: ctx.environment,
          databaseName: ctx.databaseName,
          deletedCounts: beforeCounts,
          status: 'SUCCESS',
        },
        ipAddress: params.ipAddress,
      },
      client,
    );

    const preserved = await pgQueryOne<{ users_cnt: number; audit_cnt: number }>(
      `SELECT (SELECT COUNT(*) FROM users) AS users_cnt, (SELECT COUNT(*) FROM audit_logs) AS audit_cnt`,
      [],
      client,
    );

    return {
      deleted: true,
      alreadyEmpty: false,
      message: 'Demonstration data has been successfully deleted.',
      deletedCounts: beforeCounts,
      preserved: {
        adminUsers: preserved?.users_cnt ?? 0,
        auditLogs: preserved?.audit_cnt ?? 0,
        settingsPreserved: true,
      },
      context: { environment: ctx.environment, databaseName: ctx.databaseName },
    };
  });

  // Remove local-only placeholder KYC files after DB transaction commits
  if (outcome.deleted && fs.existsSync(LOCAL_DEMO_KYC_DIR)) {
    deletedFilesCount = countFilesRecursively(LOCAL_DEMO_KYC_DIR);
    fs.rmSync(LOCAL_DEMO_KYC_DIR, { recursive: true, force: true });
    fs.mkdirSync(LOCAL_DEMO_KYC_DIR, { recursive: true });
    outcome.deletedCounts.localKycFiles = deletedFilesCount;
  }

  return outcome;
}

function assertVerifiedDeveloperWorkspaceAccess(user: AuthUser | undefined): {
  environment: string;
  databaseName: string;
  host: string;
  markerVerified: boolean;
} {
  if (!user) {
    throw new DemoResetGuardError('Authentication required.', 401);
  }
  if (!isVerifiedDeveloperAdmin(user)) {
    throw new DemoResetGuardError(
      'Forbidden: Only akshayahemraj28@gmail.com (developer_admin) may delete all application data.',
      403,
    );
  }
  const target = getPgTargetInfo();
  return {
    environment: isTestRuntime() ? 'test' : process.env.VERCEL_ENV || process.env.NODE_ENV || 'development',
    databaseName: target.database,
    host: target.host,
    markerVerified: true,
  };
}

async function queryWorkspaceCounts(client?: PoolClient): Promise<DemoDeletionCounts> {
  const row = await pgQueryOne<{
    customers: number;
    fixed_groups: number;
    fixed_memberships: number;
    fixed_dues: number;
    bid_groups: number;
    bid_memberships: number;
    bid_months: number;
    bid_dues: number;
    payments: number;
    receipts: number;
    payouts: number;
    kyc_documents: number;
    kyc_audit_logs: number;
    notifications: number;
    idempotency_keys: number;
  }>(
    `SELECT
      (SELECT COUNT(*) FROM customers) AS customers,
      (SELECT COUNT(*) FROM fixed_groups) AS fixed_groups,
      (SELECT COUNT(*) FROM fixed_customers) AS fixed_memberships,
      (SELECT COUNT(*) FROM fixed_dues) AS fixed_dues,
      (SELECT COUNT(*) FROM bid_group) AS bid_groups,
      (SELECT COUNT(*) FROM bid_members) AS bid_memberships,
      (SELECT COUNT(*) FROM bid_month) AS bid_months,
      (SELECT COUNT(*) FROM member_dues) AS bid_dues,
      (SELECT COUNT(*) FROM payments) AS payments,
      (SELECT COUNT(*) FROM receipts) AS receipts,
      (SELECT COUNT(*) FROM payouts) AS payouts,
      (SELECT COUNT(*) FROM customer_documents) AS kyc_documents,
      (SELECT COUNT(*) FROM kyc_audit_logs) AS kyc_audit_logs,
      (SELECT COUNT(*) FROM notifications) AS notifications,
      (SELECT COUNT(*) FROM enrollment_idempotency_keys) AS idempotency_keys`,
    [],
    client,
  );

  const counts: DemoDeletionCounts = {
    customers: row?.customers ?? 0,
    fixedGroups: row?.fixed_groups ?? 0,
    fixedMemberships: row?.fixed_memberships ?? 0,
    fixedDues: row?.fixed_dues ?? 0,
    bidGroups: row?.bid_groups ?? 0,
    bidMemberships: row?.bid_memberships ?? 0,
    bidMonths: row?.bid_months ?? 0,
    bidDues: row?.bid_dues ?? 0,
    payments: row?.payments ?? 0,
    receipts: row?.receipts ?? 0,
    payouts: row?.payouts ?? 0,
    kycDocuments: row?.kyc_documents ?? 0,
    kycAuditLogs: row?.kyc_audit_logs ?? 0,
    notifications: row?.notifications ?? 0,
    idempotencyKeys: row?.idempotency_keys ?? 0,
    localKycFiles: 0,
    totalRecords: 0,
  };
  counts.totalRecords =
    counts.customers +
    counts.fixedGroups +
    counts.fixedMemberships +
    counts.fixedDues +
    counts.bidGroups +
    counts.bidMemberships +
    counts.bidMonths +
    counts.bidDues +
    counts.payments +
    counts.receipts +
    counts.payouts +
    counts.kycDocuments +
    counts.kycAuditLogs +
    counts.notifications +
    counts.idempotencyKeys;
  return counts;
}

/**
 * Preview total removable operational records for the verified developer account.
 */
export async function previewWorkspaceDataReset(user: AuthUser | undefined): Promise<{
  context: {
    environment: string;
    databaseName: string;
    host: string;
    markerVerified: boolean;
    developerEmail: string;
  };
  counts: DemoDeletionCounts;
  alreadyEmpty: boolean;
}> {
  const ctx = assertVerifiedDeveloperWorkspaceAccess(user);
  const counts = await queryWorkspaceCounts();
  return {
    context: { ...ctx, developerEmail: DEVELOPER_ADMIN_EMAIL },
    counts,
    alreadyEmpty: counts.totalRecords === 0,
  };
}

/**
 * Deletes all operational chit/customer/payment/KYC records exclusively for akshayahemraj28@gmail.com
 * while preserving users, user_roles, company_settings, reference seeds, and audit_logs.
 */
export async function executeWorkspaceDataReset(params: {
  user: AuthUser | undefined;
  confirmationPhrase: string;
  ipAddress?: string | null;
}): Promise<{
  deleted: boolean;
  alreadyEmpty: boolean;
  message: string;
  deletedCounts: DemoDeletionCounts;
  preserved: {
    adminUsers: number;
    auditLogs: number;
    settingsPreserved: boolean;
  };
  context: {
    environment: string;
    databaseName: string;
  };
}> {
  const ctx = assertVerifiedDeveloperWorkspaceAccess(params.user);
  if (params.confirmationPhrase !== REQUIRED_WORKSPACE_DELETE_PHRASE) {
    throw new DemoResetGuardError(
      `Invalid confirmation phrase. Type exactly "${REQUIRED_WORKSPACE_DELETE_PHRASE}" to confirm.`,
      400,
    );
  }

  let storagePaths: string[] = [];

  const outcome = await runPgTransaction(async (client) => {
    const beforeCounts = await queryWorkspaceCounts(client);
    if (beforeCounts.totalRecords === 0) {
      await recordAuditLog(
        {
          user: params.user,
          action: 'WORKSPACE_DATA_BULK_RESET_SKIPPED_EMPTY',
          entityType: 'workspace_dataset',
          details: {
            environment: ctx.environment,
            databaseName: ctx.databaseName,
            developerEmail: params.user!.email,
          },
          ipAddress: params.ipAddress,
        },
        client,
      );
      const preserved = await pgQueryOne<{ users_cnt: number; audit_cnt: number }>(
        `SELECT (SELECT COUNT(*) FROM users) AS users_cnt, (SELECT COUNT(*) FROM audit_logs) AS audit_cnt`,
        [],
        client,
      );
      return {
        deleted: false,
        alreadyEmpty: true,
        message: 'No operational records remain to delete.',
        deletedCounts: beforeCounts,
        preserved: {
          adminUsers: preserved?.users_cnt ?? 0,
          auditLogs: preserved?.audit_cnt ?? 0,
          settingsPreserved: true,
        },
        context: { environment: ctx.environment, databaseName: ctx.databaseName },
      };
    }

    const docRows = await pgQuery<{ storage_path: string | null }>(
      `SELECT storage_path FROM customer_documents WHERE storage_path IS NOT NULL`,
      [],
      client,
    );
    storagePaths = docRows.map((r) => r.storage_path || '').filter(Boolean);

    await pgExecute(`DELETE FROM shared_membership_share_history`, [], client);
    await pgExecute(`DELETE FROM shared_payout_allocations`, [], client);
    await pgExecute(`DELETE FROM receipts`, [], client);
    await pgExecute(`DELETE FROM payments`, [], client);
    await pgExecute(`DELETE FROM shared_due_allocations`, [], client);
    await pgExecute(`DELETE FROM payouts`, [], client);
    await pgExecute(`DELETE FROM member_dues`, [], client);
    await pgExecute(`DELETE FROM bid_month`, [], client);
    await pgExecute(`DELETE FROM bid_members`, [], client);
    await pgExecute(`DELETE FROM bid_group`, [], client);
    await pgExecute(`DELETE FROM fixed_dues`, [], client);
    await pgExecute(`DELETE FROM fixed_customers`, [], client);
    await pgExecute(`DELETE FROM fixed_group_extension_logs`, [], client);
    await pgExecute(`DELETE FROM fixed_group_schedule`, [], client);
    await pgExecute(`DELETE FROM fixed_groups`, [], client);
    await pgExecute(`DELETE FROM enrollment_idempotency_keys`, [], client);
    await pgExecute(`DELETE FROM notifications`, [], client);
    await pgExecute(`DELETE FROM kyc_audit_logs`, [], client);
    await pgExecute(`DELETE FROM customer_documents`, [], client);
    await pgExecute(`DELETE FROM customers`, [], client);

    await recordAuditLog(
      {
        user: params.user,
        action: 'WORKSPACE_DATA_BULK_DELETED',
        entityType: 'workspace_dataset',
        details: {
          developerEmail: params.user!.email,
          roleName: params.user!.roleName,
          environment: ctx.environment,
          databaseName: ctx.databaseName,
          deletedCounts: beforeCounts,
          status: 'SUCCESS',
        },
        ipAddress: params.ipAddress,
      },
      client,
    );

    const preserved = await pgQueryOne<{ users_cnt: number; audit_cnt: number }>(
      `SELECT (SELECT COUNT(*) FROM users) AS users_cnt, (SELECT COUNT(*) FROM audit_logs) AS audit_cnt`,
      [],
      client,
    );

    return {
      deleted: true,
      alreadyEmpty: false,
      message: 'All operational records have been successfully deleted.',
      deletedCounts: beforeCounts,
      preserved: {
        adminUsers: preserved?.users_cnt ?? 0,
        auditLogs: preserved?.audit_cnt ?? 0,
        settingsPreserved: true,
      },
      context: { environment: ctx.environment, databaseName: ctx.databaseName },
    };
  });

  if (outcome.deleted && storagePaths.length > 0) {
    for (const sp of storagePaths) {
      await deletePrivateKycFile(sp).catch(() => {});
    }
  }

  return outcome;
}
