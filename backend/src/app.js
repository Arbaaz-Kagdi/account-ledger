import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import cors from 'cors';
import { AppError, createAccountService } from './accountService.js';
import { createAuthService } from './authService.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FRONTEND_DIST = path.resolve(__dirname, '../../frontend/dist');

function extractBearerToken(req) {
  const header = req.headers.authorization || '';
  const match = /^Bearer\s+(.+)$/i.exec(header);
  return match ? match[1].trim() : '';
}

export function createApp(db) {
  const app = express();
  const service = createAccountService(db);
  const auth = createAuthService(db);

  app.use(cors());
  app.use(express.json());

  async function requireAuth(req, _res, next) {
    const token = extractBearerToken(req);
    const user = await auth.authenticate(token);
    if (!user) {
      throw new AppError('Authentication required.', 401);
    }
    req.user = user;
    req.authToken = token;
    next();
  }

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      storage: db.storageMode || 'unknown',
    });
  });

  app.post('/api/auth/register', async (req, res) => {
    const { userId, password } = req.body ?? {};
    const result = await auth.register(userId, password);
    res.status(201).json(result);
  });

  app.post('/api/auth/login', async (req, res) => {
    const { userId, password } = req.body ?? {};
    const result = await auth.login(userId, password);
    res.json(result);
  });

  app.get('/api/auth/me', requireAuth, (req, res) => {
    res.json({ user: req.user });
  });

  app.post('/api/auth/logout', requireAuth, async (req, res) => {
    await auth.logout(req.authToken);
    res.json({ ok: true });
  });

  app.delete('/api/auth/me', requireAuth, async (req, res) => {
    await auth.deleteUser(req.user.id, req.body?.password);
    res.json({ ok: true });
  });

  app.get('/api/accounts', requireAuth, async (req, res) => {
    const accounts = await service.listAccounts(req.user.id);
    res.json({ accounts });
  });

  app.post('/api/accounts', requireAuth, async (req, res) => {
    const account = await service.createAccount(req.user.id, req.body?.name, req.body?.currency);
    res.status(201).json({ account });
  });

  app.get('/api/accounts/:id', requireAuth, async (req, res) => {
    const account = await service.getAccount(req.user.id, req.params.id);
    res.json({ account });
  });

  app.get('/api/accounts/:id/transactions', requireAuth, async (req, res) => {
    const transactions = await service.getTransactions(req.user.id, req.params.id);
    res.json({ transactions });
  });

  app.post('/api/accounts/:id/credit', requireAuth, async (req, res) => {
    const { amount, description } = req.body ?? {};
    const result = await service.creditAccount(req.user.id, req.params.id, amount, description);
    res.status(201).json(result);
  });

  app.post('/api/accounts/:id/debit', requireAuth, async (req, res) => {
    const { amount, description } = req.body ?? {};
    const result = await service.debitAccount(req.user.id, req.params.id, amount, description);
    res.status(201).json(result);
  });

  app.delete('/api/accounts/:id', requireAuth, async (req, res) => {
    const result = await service.deleteAccount(req.user.id, req.params.id);
    res.json(result);
  });

  if (!process.env.VERCEL && fs.existsSync(FRONTEND_DIST)) {
    app.use(express.static(FRONTEND_DIST));
    app.get(/^(?!\/api(?:\/|$)).*/, (_req, res) => {
      res.sendFile(path.join(FRONTEND_DIST, 'index.html'));
    });
  }

  app.use((err, _req, res, _next) => {
    if (err instanceof AppError) {
      return res.status(err.statusCode).json({ error: err.message });
    }
    if (err?.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'Invalid JSON request body.' });
    }
    console.error('Unexpected error:', err);
    return res.status(500).json({ error: 'Internal server error.' });
  });

  return app;
}
