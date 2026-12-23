import { Router } from 'express';
import { z } from 'zod';
import { parseJsonValue, pgExecute, pgQuery, pgQueryOne, runPgTransaction, toJsonString } from '../db/postgres';
import { businessNow, formatDateDDMMYYYY } from '../../shared/businessDate';
import {
  hashPassword,
  recordAuditLog,
  requireAuth,
  requireDeveloperAdmin,
  requirePermission,
  type AuthenticatedRequest,
} from '../security/auth';
import {
  DemoResetGuardError,
  executeDemoDataReset,
  executeWorkspaceDataReset,
  previewDemoDataReset,
  previewWorkspaceDataReset,
} from '../services/demoResetService';
import type { PermissionKey } from '../../shared/types';

export const adminRouter = Router();

// --- Notifications ---
adminRouter.get('/notifications', requireAuth, requirePermission('notifications.view'), async (_req, res) => {
  const notifications = await pgQuery(
    'SELECT * FROM notifications ORDER BY is_read ASC, id DESC LIMIT 100',
  );
  const unreadRow = await pgQueryOne<{ cnt: number }>(
    'SELECT COUNT(*) as cnt FROM notifications WHERE is_read = FALSE',
  );
  res.json({ notifications, unreadCount: unreadRow?.cnt ?? 0 });
});

adminRouter.post(
  '/notifications/generate-reminders',
  requireAuth,
  requirePermission('notifications.manage'),
  async (req: AuthenticatedRequest, res) => {
    const today = businessNow().date;
    const created = await runPgTransaction(async (client) => {
      const overdueFixed = await pgQuery<{
        id: number;
        month_number: number;
        due_date: string;
        bal: number;
        full_name: string;
      }>(
        `SELECT fd.id, fd.month_number, fd.due_date, (fd.installment_paise - fd.amount_paid_paise) as bal, c.full_name
         FROM fixed_dues fd
         JOIN customers c ON c.id = fd.customer_id
         WHERE fd.status IN ('PENDING', 'PARTIALLY_PAID', 'OVERDUE') AND fd.due_date <= $1
         LIMIT 20`,
        [today],
        client,
      );

      let count = 0;
      for (const row of overdueFixed) {
        const exists = await pgQueryOne<{ id: number }>(
          `SELECT id FROM notifications WHERE related_entity_type = 'fixed_dues' AND related_entity_id = $1 AND is_read = FALSE`,
          [row.id],
          client,
        );
        if (!exists) {
          await pgExecute(
            `INSERT INTO notifications (type, title, message, severity, related_entity_type, related_entity_id)
             VALUES ('DUE_REMINDER', $1, $2, 'WARNING', 'fixed_dues', $3)`,
            [
              `Unpaid Fixed Chit Due — ${row.full_name}`,
              `Month ${row.month_number} due on ${formatDateDDMMYYYY(row.due_date)} has ₹${(row.bal / 100).toLocaleString('en-IN')} pending.`,
              row.id,
            ],
            client,
          );
          count += 1;
        }
      }

      await recordAuditLog(
        {
          user: req.user,
          action: 'NOTIFICATIONS_GENERATED',
          entityType: 'notifications',
          details: { createdCount: count },
          ipAddress: req.ip,
        },
        client,
      );
      return count;
    });

    res.json({ created });
  },
);

adminRouter.patch(
  '/notifications/:id/read',
  requireAuth,
  requirePermission('notifications.view'),
  async (req, res) => {
    const rawId = String(req.params.id ?? '').trim();
    const id = Number(rawId);
    if (!/^\d+$/.test(rawId) || !Number.isSafeInteger(id) || id <= 0) {
      res.status(400).json({ error: 'Invalid notification ID.' });
      return;
    }
    await pgExecute('UPDATE notifications SET is_read = TRUE WHERE id = $1', [id]);
    res.json({ ok: true });
  },
);

adminRouter.post(
  '/notifications/read-all',
  requireAuth,
  requirePermission('notifications.view'),
  async (_req, res) => {
    await pgExecute('UPDATE notifications SET is_read = TRUE WHERE is_read = FALSE');
    res.json({ ok: true });
  },
);

// --- User Management & Role Permissions ---
adminRouter.get('/users', requireAuth, requirePermission('users.manage'), async (_req, res) => {
  const users = await pgQuery(
    `SELECT u.id, u.username, u.full_name, u.email, u.role_id, u.is_active, u.last_login_at, u.created_at,
            r.name as role_name, r.display_name as role_display_name
     FROM users u
     JOIN user_roles r ON r.id = u.role_id
     ORDER BY u.id ASC`,
  );

  const roles = await pgQuery<{
    id: number;
    name: string;
    display_name: string;
    description: string;
    permissions_json: unknown;
  }>('SELECT * FROM user_roles ORDER BY id ASC');

  res.json({
    users,
    roles: roles.map((r) => ({
      ...r,
      permissions_json: toJsonString(r.permissions_json, '[]'),
      permissions: parseJsonValue<PermissionKey[]>(r.permissions_json, []),
    })),
  });
});

adminRouter.post('/users', requireAuth, requirePermission('users.manage'), async (req: AuthenticatedRequest, res) => {
  const schema = z.object({
    fullName: z.string().min(2).max(150),
    username: z.string().min(3).max(60).regex(/^[a-zA-Z0-9_.-]+$/),
    email: z.string().email(),
    password: z.string().min(8).max(128),
    roleId: z.number().int().positive(),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid user payload', issues: parsed.error.issues });
    return;
  }

  const d = parsed.data;
  const targetRole = await pgQueryOne<{ name: string }>('SELECT name FROM user_roles WHERE id = $1', [
    d.roleId,
  ]);
  if (!targetRole) {
    res.status(404).json({ error: 'Selected role not found.' });
    return;
  }
  if (targetRole.name === 'developer_admin') {
    res.status(403).json({
      error: 'The developer_admin role is restricted exclusively to the authorized developer identity.',
    });
    return;
  }

  const dup = await pgQueryOne<{ id: number }>(
    'SELECT id FROM users WHERE LOWER(username) = $1 OR LOWER(email) = $2',
    [d.username.trim().toLowerCase(), d.email.trim().toLowerCase()],
  );
  if (dup) {
    res.status(409).json({ error: 'Username or email is already registered.' });
    return;
  }

  const created = await pgQueryOne<{ id: number }>(
    `INSERT INTO users (username, full_name, email, password_hash, role_id, is_active)
     VALUES ($1, $2, $3, $4, $5, TRUE)
     RETURNING id`,
    [
      d.username.trim().toLowerCase(),
      d.fullName.trim(),
      d.email.trim().toLowerCase(),
      hashPassword(d.password),
      d.roleId,
    ],
  );
  if (!created) {
    res.status(500).json({ error: 'Failed to create user.' });
    return;
  }

  await recordAuditLog({
    user: req.user,
    action: 'ADMIN_USER_CREATED',
    entityType: 'users',
    entityId: created.id,
    details: { username: d.username.trim().toLowerCase(), roleId: d.roleId },
    ipAddress: req.ip,
  });

  res.status(201).json({ id: created.id });
});

adminRouter.patch(
  '/users/:id/status',
  requireAuth,
  requirePermission('users.manage'),
  async (req: AuthenticatedRequest, res) => {
    const id = Number(req.params.id);
    if (id === req.user!.id) {
      res.status(400).json({ error: 'You cannot deactivate your own active session account.' });
      return;
    }
    const schema = z.object({ isActive: z.boolean() });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid status' });
      return;
    }

    await pgExecute(`UPDATE users SET is_active = $1, updated_at = NOW() WHERE id = $2`, [
      parsed.data.isActive,
      id,
    ]);

    await recordAuditLog({
      user: req.user,
      action: 'ADMIN_USER_STATUS_CHANGED',
      entityType: 'users',
      entityId: id,
      details: { isActive: parsed.data.isActive },
      ipAddress: req.ip,
    });

    res.json({ ok: true });
  },
);

adminRouter.put(
  '/roles/:id/permissions',
  requireAuth,
  requirePermission('users.manage'),
  async (req: AuthenticatedRequest, res) => {
    const roleId = Number(req.params.id);
    const role = await pgQueryOne<{ id: number; name: string }>(
      'SELECT id, name FROM user_roles WHERE id = $1',
      [roleId],
    );
    if (!role) {
      res.status(404).json({ error: 'Role not found' });
      return;
    }
    if (role.name === 'SUPER_ADMIN' || role.name === 'developer_admin') {
      res.status(400).json({ error: `${role.name} role retains fixed system privileges.` });
      return;
    }

    const schema = z.object({ permissions: z.array(z.string()).min(1) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Permissions list required' });
      return;
    }

    if (parsed.data.permissions.includes('demo.reset')) {
      res.status(403).json({
        error: 'Forbidden: demo.reset permission cannot be granted via role permissions.',
      });
      return;
    }
    if (role.name === 'client_admin' && parsed.data.permissions.includes('users.manage')) {
      res.status(403).json({
        error: 'Forbidden: client_admin role cannot be granted administrator user-management privileges.',
      });
      return;
    }

    const sanitizedPermissions = parsed.data.permissions;

    await pgExecute(
      `UPDATE user_roles SET permissions_json = $1::jsonb, updated_at = NOW() WHERE id = $2`,
      [JSON.stringify(sanitizedPermissions), roleId],
    );

    await recordAuditLog({
      user: req.user,
      action: 'ROLE_PERMISSIONS_UPDATED',
      entityType: 'user_roles',
      entityId: roleId,
      details: { permissionsCount: sanitizedPermissions.length },
      ipAddress: req.ip,
    });

    res.json({ ok: true });
  },
);

// --- Audit Logs ---
adminRouter.get('/audit-logs', requireAuth, requirePermission('audit.view'), async (req, res) => {
  const action = String(req.query.action || '').trim();
  const limit = Math.min(200, Math.max(20, Number(req.query.limit || 100)));

  let where = 'WHERE 1=1';
  const params: (string | number)[] = [];
  if (action) {
    params.push(`%${action}%`);
    where += ` AND action ILIKE $${params.length}`;
  }
  params.push(limit);

  const logs = await pgQuery<{ details_json: unknown } & Record<string, unknown>>(
    `SELECT * FROM audit_logs ${where} ORDER BY id DESC LIMIT $${params.length}`,
    params,
  );
  res.json({
    logs: logs.map((row) => ({
      ...row,
      details_json: toJsonString(row.details_json, '{}'),
    })),
  });
});

// --- Company & Financial Settings ---
function normalizeSettingsRow(row: Record<string, unknown> | undefined) {
  if (!row) return row;
  return {
    ...row,
    client_confirmations_json: toJsonString(row.client_confirmations_json, '{}'),
  };
}

adminRouter.get('/settings', requireAuth, async (_req, res) => {
  const settings = await pgQueryOne<Record<string, unknown>>('SELECT * FROM company_settings LIMIT 1');
  res.json({ settings: normalizeSettingsRow(settings) });
});

adminRouter.put(
  '/settings',
  requireAuth,
  requirePermission('settings.manage'),
  async (req: AuthenticatedRequest, res) => {
    const schema = z.object({
      companyName: z.string().min(2).max(180),
      companyLogoUrl: z.string().max(150000).optional().nullable(),
      address: z.string().min(2).max(400),
      phone: z.string().min(4).max(40),
      email: z.string().email(),
      dateFormat: z.enum(['DD-MM-YYYY', 'DD/MM/YYYY', 'YYYY-MM-DD', 'DD-MMM-YYYY']),
      receiptPrefix: z.string().min(2).max(15),
      receiptFooterNote: z.string().max(500),
      defaultMemberCount: z.number().int().min(2).max(100),
      defaultRoundingPolicy: z.enum(['FLOOR', 'ROUND_HALF_UP', 'CEIL']),
      defaultCommissionBps: z.number().int().min(0).max(2000),
      defaultMaxBidBps: z.number().int().min(300).max(9000),
      enforceUniqueFixedWithdrawalMonth: z.boolean(),
      winnerReceivesDividend: z.boolean(),
      allowDuplicateBidWinners: z.boolean(),
      allowWithdrawalMonthChanges: z.boolean(),
      gstEnabled: z.boolean(),
      gstRateBps: z.number().int().min(0).max(2800),
      lateFeeEnabled: z.boolean(),
      lateFeeDescription: z.string().max(300),
      kycRequireBeforeChitEnrollment: z.boolean().optional(),
      kycRequireBeforePayout: z.boolean().optional(),
      kycMaxFileSizeBytes: z.number().int().min(524288).max(15728640).optional(),
      clientConfirmationsJson: z.string().optional(),
    });

    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Invalid settings payload', issues: parsed.error.issues });
      return;
    }

    const d = parsed.data;
    let mergedConfirmationsJson: string | null = null;
    if (d.clientConfirmationsJson !== undefined) {
      try {
        const incoming = JSON.parse(d.clientConfirmationsJson) as Record<string, unknown>;
        const existingRow = await pgQueryOne<{ client_confirmations_json: unknown }>(
          'SELECT client_confirmations_json FROM company_settings LIMIT 1',
        );
        const existingParsed = parseJsonValue<Record<string, unknown>>(
          existingRow?.client_confirmations_json,
          {},
        );
        const merged: Record<string, unknown> = { ...incoming };
        for (const [k, v] of Object.entries(existingParsed)) {
          if (k.startsWith('__')) {
            merged[k] = v;
          }
        }
        mergedConfirmationsJson = JSON.stringify(merged);
      } catch {
        res.status(400).json({ error: 'clientConfirmationsJson must be valid JSON' });
        return;
      }
    }

    await pgExecute(
      `UPDATE company_settings
       SET company_name = $1, company_logo_url = $2, address = $3, phone = $4, email = $5,
           date_format = $6, receipt_prefix = $7, receipt_footer_note = $8,
           default_member_count = $9, default_rounding_policy = $10, default_commission_bps = $11,
           default_max_bid_bps = $12, enforce_unique_fixed_withdrawal_month = $13,
           winner_receives_dividend = $14, allow_duplicate_bid_winners = $15,
           allow_withdrawal_month_changes = $16, gst_enabled = $17, gst_rate_bps = $18,
           late_fee_enabled = $19, late_fee_description = $20,
           kyc_require_before_chit_enrollment = COALESCE($21::boolean, kyc_require_before_chit_enrollment),
           kyc_require_before_payout = COALESCE($22::boolean, kyc_require_before_payout),
           kyc_max_file_size_bytes = COALESCE($23::bigint, kyc_max_file_size_bytes),
           client_confirmations_json = COALESCE($24::jsonb, client_confirmations_json),
           updated_at = NOW()
       WHERE id = (SELECT id FROM company_settings LIMIT 1)`,
      [
        d.companyName.trim(),
        d.companyLogoUrl || null,
        d.address.trim(),
        d.phone.trim(),
        d.email.trim(),
        d.dateFormat,
        d.receiptPrefix.trim().toUpperCase(),
        d.receiptFooterNote.trim(),
        d.defaultMemberCount,
        d.defaultRoundingPolicy,
        d.defaultCommissionBps,
        d.defaultMaxBidBps,
        d.enforceUniqueFixedWithdrawalMonth,
        d.winnerReceivesDividend,
        d.allowDuplicateBidWinners,
        d.allowWithdrawalMonthChanges,
        d.gstEnabled,
        d.gstRateBps,
        d.lateFeeEnabled,
        d.lateFeeDescription.trim(),
        d.kycRequireBeforeChitEnrollment ?? null,
        d.kycRequireBeforePayout ?? null,
        d.kycMaxFileSizeBytes ?? null,
        mergedConfirmationsJson,
      ],
    );

    await recordAuditLog({
      user: req.user,
      action: 'SETTINGS_UPDATED',
      entityType: 'company_settings',
      details: { companyName: d.companyName, defaultMemberCount: d.defaultMemberCount },
      ipAddress: req.ip,
    });

    const settings = await pgQueryOne<Record<string, unknown>>('SELECT * FROM company_settings LIMIT 1');
    res.json({ settings: normalizeSettingsRow(settings) });
  },
);

// --- Developer-Only Isolated Demo Dataset Reset ---
adminRouter.get(
  '/demo-reset/preview',
  requireAuth,
  requireDeveloperAdmin,
  requirePermission('demo.reset'),
  async (req: AuthenticatedRequest, res) => {
    try {
      const preview = await previewDemoDataReset(req.user);
      res.json(preview);
    } catch (err) {
      if (err instanceof DemoResetGuardError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to inspect demonstration data counts.',
      });
    }
  },
);

adminRouter.post(
  '/demo-reset/execute',
  requireAuth,
  requireDeveloperAdmin,
  requirePermission('demo.reset'),
  async (req: AuthenticatedRequest, res) => {
    const schema = z.object({
      confirmationPhrase: z.string().min(1),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Confirmation phrase is required.' });
      return;
    }

    try {
      const result = await executeDemoDataReset({
        user: req.user,
        confirmationPhrase: parsed.data.confirmationPhrase,
        ipAddress: req.ip,
      });
      res.json(result);
    } catch (err) {
      if (err instanceof DemoResetGuardError) {
        await recordAuditLog({
          user: req.user,
          action: 'DEMO_DATA_BULK_RESET_REFUSED',
          entityType: 'demo_dataset',
          details: { reason: err.message, statusCode: err.statusCode },
          ipAddress: req.ip,
        }).catch(() => {});
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Bulk demonstration data deletion failed.',
      });
    }
  },
);

// --- Developer-Only Full Workspace Data Reset ---
adminRouter.get(
  '/workspace-reset/preview',
  requireAuth,
  requireDeveloperAdmin,
  requirePermission('demo.reset'),
  async (req: AuthenticatedRequest, res) => {
    try {
      const preview = await previewWorkspaceDataReset(req.user);
      res.json(preview);
    } catch (err) {
      if (err instanceof DemoResetGuardError) {
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Unable to inspect workspace data counts.',
      });
    }
  },
);

adminRouter.post(
  '/workspace-reset/execute',
  requireAuth,
  requireDeveloperAdmin,
  requirePermission('demo.reset'),
  async (req: AuthenticatedRequest, res) => {
    const schema = z.object({
      confirmationPhrase: z.string().min(1),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Confirmation phrase is required.' });
      return;
    }

    try {
      const result = await executeWorkspaceDataReset({
        user: req.user,
        confirmationPhrase: parsed.data.confirmationPhrase,
        ipAddress: req.ip,
      });
      res.json(result);
    } catch (err) {
      if (err instanceof DemoResetGuardError) {
        await recordAuditLog({
          user: req.user,
          action: 'WORKSPACE_DATA_BULK_RESET_REFUSED',
          entityType: 'workspace_dataset',
          details: { reason: err.message, statusCode: err.statusCode },
          ipAddress: req.ip,
        }).catch(() => {});
        res.status(err.statusCode).json({ error: err.message });
        return;
      }
      res.status(500).json({
        error: err instanceof Error ? err.message : 'Bulk workspace data deletion failed.',
      });
    }
  },
);
