import { Router } from 'express';
import { z } from 'zod';
import { pgExecute, pgQueryOne, runPgTransaction } from '../db/postgres';
import {
  clearSessionCookie,
  createSessionToken,
  hashPassword,
  hashTemporaryPassword,
  loadUserById,
  recordAuditLog,
  requireAuth,
  requirePermission,
  setSessionCookie,
  verifyPassword,
  type AuthenticatedRequest,
} from '../security/auth';
import { createPgRateLimiter } from '../security/rateLimiter';

export const authRouter = Router();

const setupRateLimiter = createPgRateLimiter([
  { namespace: 'auth_setup_ip', windowSeconds: 900, maxRequests: 10 },
]);

const loginRateLimiter = createPgRateLimiter([
  {
    namespace: 'auth_login_id',
    windowSeconds: 900,
    maxRequests: 15,
    keyParts: (req) => [typeof req.body?.identifier === 'string' ? req.body.identifier : ''],
  },
  { namespace: 'auth_login_ip', windowSeconds: 900, maxRequests: 40 },
]);

const passwordChangeRateLimiter = createPgRateLimiter([
  {
    namespace: 'auth_change_pw',
    windowSeconds: 900,
    maxRequests: 10,
    keyParts: (req) => [(req as AuthenticatedRequest).user?.id],
  },
]);

const passwordResetRateLimiter = createPgRateLimiter([
  {
    namespace: 'auth_reset_pw',
    windowSeconds: 900,
    maxRequests: 10,
    keyParts: (req) => [(req as AuthenticatedRequest).user?.id],
  },
]);

const setupSchema = z.object({
  superAdmin: z.object({
    fullName: z.string().min(2).max(150),
    username: z.string().min(3).max(60).regex(/^[a-zA-Z0-9_.-]+$/),
    email: z.string().email(),
    password: z.string().min(8).max(128),
  }),
  secondAdmin: z
    .object({
      fullName: z.string().min(2).max(150),
      username: z.string().min(3).max(60).regex(/^[a-zA-Z0-9_.-]+$/),
      email: z.string().email(),
      password: z.string().min(8).max(128),
    })
    .optional(),
});

const loginSchema = z.object({
  identifier: z.string().min(1),
  password: z.string().min(1),
});

authRouter.get('/status', async (_req, res) => {
  const row = await pgQueryOne<{ cnt: number }>('SELECT COUNT(*) as cnt FROM users');
  res.json({ needsInitialSetup: (row?.cnt ?? 0) === 0 });
});

authRouter.post('/setup', setupRateLimiter, async (req, res) => {
  const parsed = setupSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Invalid setup details', issues: parsed.error.issues });
    return;
  }

  const { superAdmin, secondAdmin } = parsed.data;
  if (
    secondAdmin &&
    (secondAdmin.username.toLowerCase() === superAdmin.username.toLowerCase() ||
      secondAdmin.email.toLowerCase() === superAdmin.email.toLowerCase())
  ) {
    res.status(400).json({ error: 'Super Admin and Second Admin must have distinct usernames and emails.' });
    return;
  }

  const setupResult = await runPgTransaction(async (client) => {
    // Lock seeded roles to serialize initial setup safely across concurrent requests.
    const roles = await client.query<{ id: number; name: string }>(
      `SELECT id, name FROM user_roles WHERE name IN ('SUPER_ADMIN', 'ADMIN') ORDER BY id FOR UPDATE`,
    );
    const superRole = roles.rows.find((r) => r.name === 'SUPER_ADMIN');
    const adminRole = roles.rows.find((r) => r.name === 'ADMIN');
    if (!superRole || !adminRole) {
      throw new Error('Required user_roles seed rows (SUPER_ADMIN, ADMIN) are missing.');
    }

    const existing = await pgQueryOne<{ cnt: number }>('SELECT COUNT(*) as cnt FROM users', [], client);
    if ((existing?.cnt ?? 0) > 0) {
      return { alreadySetup: true as const };
    }

    const created1 = await pgQueryOne<{ id: number }>(
      `INSERT INTO users (username, full_name, email, password_hash, role_id, is_active, last_login_at)
       VALUES ($1, $2, $3, $4, $5, TRUE, NOW())
       RETURNING id`,
      [
        superAdmin.username.trim().toLowerCase(),
        superAdmin.fullName.trim(),
        superAdmin.email.trim().toLowerCase(),
        hashPassword(superAdmin.password),
        superRole.id,
      ],
      client,
    );
    if (!created1) {
      throw new Error('Failed to insert initial super administrator.');
    }

    if (secondAdmin) {
      await pgExecute(
        `INSERT INTO users (username, full_name, email, password_hash, role_id, is_active)
         VALUES ($1, $2, $3, $4, $5, TRUE)`,
        [
          secondAdmin.username.trim().toLowerCase(),
          secondAdmin.fullName.trim(),
          secondAdmin.email.trim().toLowerCase(),
          hashPassword(secondAdmin.password),
          adminRole.id,
        ],
        client,
      );
    }

    const user = await loadUserById(created1.id, client);
    if (!user) {
      throw new Error('Failed to load created initial administrator.');
    }

    await recordAuditLog(
      {
        user,
        action: 'INITIAL_ADMIN_SETUP',
        entityType: 'users',
        entityId: user.id,
        details: { createdSecondAdmin: Boolean(secondAdmin) },
        ipAddress: req.ip,
      },
      client,
    );

    return { alreadySetup: false as const, user };
  });

  if (setupResult.alreadySetup) {
    res.status(409).json({ error: 'Initial setup has already been completed.' });
    return;
  }

  const token = createSessionToken(setupResult.user.id);
  setSessionCookie(res, token);
  res.status(201).json({ user: setupResult.user });
});

authRouter.post('/login', loginRateLimiter, async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'Username/email and password are required.' });
    return;
  }

  const identifier = parsed.data.identifier.trim().toLowerCase();
  const userRow = await pgQueryOne<{ id: number; password_hash: string; is_active: boolean | number }>(
    `SELECT id, password_hash, is_active FROM users WHERE LOWER(username) = $1 OR LOWER(email) = $1`,
    [identifier],
  );

  if (!userRow || !verifyPassword(parsed.data.password, userRow.password_hash)) {
    res.status(401).json({ error: 'Invalid credentials.' });
    return;
  }

  if (!userRow.is_active) {
    res.status(403).json({ error: 'Your administrator account is currently deactivated.' });
    return;
  }

  await pgExecute(`UPDATE users SET last_login_at = NOW(), updated_at = NOW() WHERE id = $1`, [
    userRow.id,
  ]);
  const user = await loadUserById(userRow.id);
  if (!user) {
    res.status(401).json({ error: 'Account not available.' });
    return;
  }

  await recordAuditLog({
    user,
    action: 'USER_LOGIN',
    entityType: 'users',
    entityId: user.id,
    ipAddress: req.ip,
  });

  const token = createSessionToken(user.id);
  setSessionCookie(res, token);
  res.json({ user });
});

authRouter.post('/logout', requireAuth, async (req: AuthenticatedRequest, res) => {
  await recordAuditLog({
    user: req.user,
    action: 'USER_LOGOUT',
    entityType: 'users',
    entityId: req.user?.id,
    ipAddress: req.ip,
  });
  clearSessionCookie(res);
  res.json({ ok: true });
});

authRouter.get('/me', requireAuth, (req: AuthenticatedRequest, res) => {
  res.json({ user: req.user });
});

authRouter.post('/change-password', requireAuth, passwordChangeRateLimiter, async (req: AuthenticatedRequest, res) => {
  const schema = z.object({
    currentPassword: z.string().min(1),
    newPassword: z.string().min(8).max(128),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) {
    res.status(400).json({ error: 'New password must be at least 8 characters.' });
    return;
  }

  const row = await pgQueryOne<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = $1', [
    req.user!.id,
  ]);
  if (!row || !verifyPassword(parsed.data.currentPassword, row.password_hash)) {
    res.status(400).json({ error: 'Current password is incorrect.' });
    return;
  }
  if (parsed.data.currentPassword === parsed.data.newPassword) {
    res.status(400).json({ error: 'New password must be different from your current password.' });
    return;
  }

  await pgExecute(`UPDATE users SET password_hash = $1, updated_at = NOW() WHERE id = $2`, [
    hashPassword(parsed.data.newPassword),
    req.user!.id,
  ]);

  await recordAuditLog({
    user: req.user,
    action: 'PASSWORD_CHANGED',
    entityType: 'users',
    entityId: req.user!.id,
    ipAddress: req.ip,
  });

  const updatedUser = await loadUserById(req.user!.id);
  res.json({ ok: true, user: updatedUser });
});

authRouter.post(
  '/reset-user-password',
  requireAuth,
  requirePermission('users.manage'),
  passwordResetRateLimiter,
  async (req: AuthenticatedRequest, res) => {
    const schema = z.object({
      userId: z.number().int().positive(),
      newPassword: z.string().min(8).max(128),
      requireChangeOnNextLogin: z.boolean().optional().default(true),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'Valid userId and new password (min 8 chars) required.' });
      return;
    }

    const target = await pgQueryOne<{ id: number; username: string }>(
      'SELECT id, username FROM users WHERE id = $1',
      [parsed.data.userId],
    );
    if (!target) {
      res.status(404).json({ error: 'User not found.' });
      return;
    }

    const nextHash = parsed.data.requireChangeOnNextLogin
      ? hashTemporaryPassword(parsed.data.newPassword)
      : hashPassword(parsed.data.newPassword);

    await pgExecute(`UPDATE users SET password_hash = $1, updated_at = NOW() WHERE id = $2`, [
      nextHash,
      target.id,
    ]);

    await recordAuditLog({
      user: req.user,
      action: 'ADMIN_PASSWORD_RESET',
      entityType: 'users',
      entityId: target.id,
      details: {
        targetUsername: target.username,
        requireChangeOnNextLogin: parsed.data.requireChangeOnNextLogin,
      },
      ipAddress: req.ip,
    });

    res.json({ ok: true });
  },
);
