import 'dotenv/config';
import path from 'node:path';
import fs from 'node:fs';
import express from 'express';
import cors from 'cors';
import cookieParser from 'cookie-parser';
import { ensurePgInitialized, isPoolExhaustedError, pgQuery } from './db/postgres';
import { authRouter } from './routes/authRoutes';
import { dashboardRouter } from './routes/dashboardRoutes';
import { customerRouter } from './routes/customerRoutes';
import { fixedChitRouter } from './routes/fixedChitRoutes';
import { bidChitRouter } from './routes/bidChitRoutes';
import { paymentRouter } from './routes/paymentRoutes';
import { reportRouter } from './routes/reportRoutes';
import { adminRouter } from './routes/adminRoutes';
import { kycRouter } from './routes/kycRoutes';
import { isProductionRuntime, requireAuth } from './security/auth';

const DEFAULT_PROD_ORIGINS = ['https://chitfund-sandy.vercel.app'];
const DEFAULT_DEV_ORIGINS = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:3000',
  'http://127.0.0.1:3000',
];

export function normalizeOrigin(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '*' || trimmed.toLowerCase() === 'null') return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    if (isProductionRuntime() && parsed.protocol !== 'https:') return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

export function getAllowedCorsOrigins(): string[] {
  const allowed = new Set<string>(DEFAULT_PROD_ORIGINS);

  const addHostAsHttps = (host?: string) => {
    const clean = (host || '').trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '');
    if (!clean) return;
    const normalized = normalizeOrigin(`https://${clean}`);
    if (normalized) allowed.add(normalized);
  };

  addHostAsHttps(process.env.VERCEL_URL);
  addHostAsHttps(process.env.VERCEL_BRANCH_URL);
  addHostAsHttps(process.env.VERCEL_PROJECT_PRODUCTION_URL);

  for (const entry of (process.env.CORS_ALLOWED_ORIGINS || '').split(',')) {
    const normalized = normalizeOrigin(entry);
    if (normalized) allowed.add(normalized);
  }

  if (!isProductionRuntime()) {
    for (const devOrigin of DEFAULT_DEV_ORIGINS) {
      allowed.add(devOrigin);
    }
  }

  return Array.from(allowed);
}

export function isOriginAllowed(origin: string, requestHost?: string): boolean {
  const normalized = normalizeOrigin(origin);
  if (!normalized) return false;
  if (getAllowedCorsOrigins().includes(normalized)) return true;
  if (!isProductionRuntime() && requestHost) {
    const localOrigin = normalizeOrigin(`http://${requestHost}`);
    if (localOrigin === normalized && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(localOrigin)) {
      return true;
    }
  }
  return false;
}

export const app = express();
app.disable('x-powered-by');
app.set('trust proxy', 1);
// Older databases can still contain the previous due status and reminder titles.
app.set('json replacer', (key: string, value: unknown) => {
  if (value == null && (key === 'mobile' || key === 'customer_mobile')) return '';
  if (value === 'OVERDUE' && /status$/i.test(key)) return 'UNPAID';
  if (key === 'type' && value === 'OVERDUE_ALERT') return 'DUE_REMINDER';
  if (key === 'title' && typeof value === 'string') {
    return value.replace(/^Overdue Fixed Chit Due/, 'Unpaid Fixed Chit Due');
  }
  return value;
});

// Security response headers across all Express-served endpoints and pages
app.use((_req, res, next) => {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'SAMEORIGIN');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  const connectSrc = isProductionRuntime() ? "'self'" : "'self' ws: wss:";
  res.setHeader(
    'Content-Security-Policy',
    [
      "default-src 'self'",
      "script-src 'self'",
      "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
      "font-src 'self' data: https://fonts.gstatic.com",
      "img-src 'self' data: blob:",
      `connect-src ${connectSrc}`,
      "worker-src 'self' blob:",
      "frame-src 'self' blob:",
      "object-src 'self' blob:",
      "frame-ancestors 'self'",
      "base-uri 'self'",
      "form-action 'self'",
    ].join('; '),
  );
  next();
});

// Reject unapproved cross-origin requests cleanly while preserving strict allowlisted CORS
app.use('/api', (req, res, next) => {
  res.setHeader('Cache-Control', 'private, no-store, no-cache, must-revalidate');
  res.setHeader('Pragma', 'no-cache');
  const reqOrigin = req.headers.origin;
  if (reqOrigin !== undefined) {
    if (!isOriginAllowed(reqOrigin, req.get('host'))) {
      res.status(403).json({ error: 'CORS origin not allowed.' });
      return;
    }
  }
  next();
});

app.use(
  cors({
    origin(requestOrigin, callback) {
      if (!requestOrigin) {
        callback(null, true);
        return;
      }
      callback(null, isOriginAllowed(requestOrigin));
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  }),
);
app.use(express.json({ limit: '2mb' }));
app.use(cookieParser());

app.get('/api/health', async (_req, res) => {
  try {
    await ensurePgInitialized();
    res.json({ status: 'ok', service: 'chitflow-pro-api', database: 'postgresql' });
  } catch (err) {
    res.status(503).json({
      status: 'error',
      service: 'chitflow-pro-api',
      database: 'postgresql',
      error: err instanceof Error ? err.message : 'Database unavailable',
    });
  }
});

// Lazy async PostgreSQL readiness check compatible with Vite, Node, and Vercel serverless
app.use('/api', async (_req, _res, next) => {
  try {
    await ensurePgInitialized();
    next();
  } catch (err) {
    next(err);
  }
});

app.use('/api/auth', authRouter);
app.use('/api/dashboard', dashboardRouter);
app.use('/api/customers', customerRouter);
app.use('/api/fixed-chit', fixedChitRouter);
app.use('/api/bid-chit', bidChitRouter);
app.use('/api/payments', paymentRouter);
app.use('/api/reports', reportRouter);
app.use('/api/admin', adminRouter);
app.use('/api/kyc', kycRouter);

// Global search across customers, fixed groups, bid groups, and receipts
app.get('/api/search', requireAuth, async (req, res) => {
  const q = String(req.query.q || '').trim().toLowerCase();
  if (!q || q.length < 2) {
    res.json({ customers: [], groups: [], receipts: [] });
    return;
  }
  const pat = `%${q}%`;

  const [customers, fixedGroups, bidGroups, receipts] = await Promise.all([
    pgQuery(
      `SELECT id, customer_code, full_name, mobile, status
       FROM customers
       WHERE LOWER(full_name) LIKE $1 OR LOWER(customer_code) LIKE $1 OR LOWER(mobile) LIKE $1
       LIMIT 6`,
      [pat],
    ),
    pgQuery(
      `SELECT id, group_code, group_name, series_code, 'FIXED' as category
       FROM fixed_groups
       WHERE LOWER(group_name) LIKE $1 OR LOWER(group_code) LIKE $1
       LIMIT 4`,
      [pat],
    ),
    pgQuery(
      `SELECT id, group_code, group_name, 'BID' as category
       FROM bid_group
       WHERE LOWER(group_name) LIKE $1 OR LOWER(group_code) LIKE $1
       LIMIT 4`,
      [pat],
    ),
    pgQuery(
      `SELECT r.id, r.customer_id, r.receipt_number, r.amount_paise, r.issued_date, c.full_name as customer_name
       FROM receipts r
       JOIN customers c ON c.id = r.customer_id
       WHERE LOWER(r.receipt_number) LIKE $1 OR LOWER(c.full_name) LIKE $1
       LIMIT 5`,
      [pat],
    ),
  ]);

  res.json({
    customers,
    groups: [...fixedGroups, ...bidGroups],
    receipts,
  });
});

// Serve built frontend in non-serverless production
const distPath = path.resolve(process.cwd(), 'dist');
if (!process.env.VERCEL && fs.existsSync(distPath)) {
  app.use(express.static(distPath));
  app.get('/{*splat}', (_req, res) => {
    res.sendFile(path.join(distPath, 'index.html'));
  });
}

app.use((err: Error, req: express.Request, res: express.Response, _next: express.NextFunction) => {
  const pgCode = (err as { code?: string })?.code;
  console.error('Unhandled API Error:', {
    method: req.method,
    path: req.path,
    name: err?.name || 'Error',
    code: pgCode || undefined,
    message: err?.message || 'Unknown error',
  });
  if (isPoolExhaustedError(err)) {
    res.status(503).json({
      error: 'Database service is temporarily busy. Please try again in a moment.',
    });
    return;
  }
  res.status(500).json({ error: 'Internal server error' });
});

export default app;
