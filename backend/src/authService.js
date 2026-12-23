import crypto from 'node:crypto';
import { AppError } from './accountService.js';

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;

function normalizeUserId(rawUserId) {
  const trimmed = typeof rawUserId === 'string' ? rawUserId.trim() : '';
  if (!/^[a-zA-Z0-9._-]{3,40}$/.test(trimmed)) {
    throw new AppError(
      'User ID must be 3-40 characters using letters, numbers, ".", "_", or "-".',
      400
    );
  }
  return trimmed.toLowerCase();
}

function validatePassword(rawPassword) {
  if (typeof rawPassword !== 'string' || rawPassword.length < 4 || rawPassword.length > 128) {
    throw new AppError('Password must be between 4 and 128 characters.', 400);
  }
  return rawPassword;
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPassword(password, storedHash) {
  const parts = typeof storedHash === 'string' ? storedHash.split(':') : [];
  if (parts.length !== 2) return false;
  const [salt, expectedHex] = parts;
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  const actualBuf = crypto.scryptSync(password, salt, 64);
  if (expectedBuf.length !== actualBuf.length) return false;
  return crypto.timingSafeEqual(expectedBuf, actualBuf);
}

function mapUser(row) {
  return {
    id: Number(row.id),
    userId: String(row.user_id),
    createdAt: String(row.created_at),
  };
}

export function createAuthService(db) {
  async function createSession(executor, userPk) {
    const token = crypto.randomBytes(32).toString('hex');
    const expiresAt = new Date(Date.now() + SESSION_TTL_MS).toISOString();
    await executor.execute({
      sql: 'INSERT INTO sessions (token, user_pk, expires_at) VALUES (?, ?, ?)',
      args: [token, userPk, expiresAt],
    });
    return token;
  }

  async function register(rawUserId, rawPassword) {
    const userId = normalizeUserId(rawUserId);
    const password = validatePassword(rawPassword);
    const passwordHash = hashPassword(password);

    const tx = await db.transaction('write');
    try {
      const existing = await tx.execute({
        sql: 'SELECT id FROM users WHERE user_id = ?',
        args: [userId],
      });
      if (existing.rows.length > 0) {
        throw new AppError('User ID is already taken.', 409);
      }

      const userRes = await tx.execute({
        sql: 'INSERT INTO users (user_id, password_hash) VALUES (?, ?) RETURNING id, user_id, created_at',
        args: [userId, passwordHash],
      });
      const user = mapUser(userRes.rows[0]);

      await tx.execute({
        sql: 'INSERT INTO accounts (user_pk, name, currency, balance_cents) VALUES (?, ?, ?, 0)',
        args: [user.id, 'Main Account', 'USD'],
      });

      const token = await createSession(tx, user.id);
      await tx.commit();
      return { token, user };
    } catch (err) {
      await tx.rollback().catch(() => {});
      throw err;
    } finally {
      tx.close();
    }
  }

  async function login(rawUserId, rawPassword) {
    const userId = normalizeUserId(rawUserId);
    const password = validatePassword(rawPassword);

    const userRes = await db.execute({
      sql: 'SELECT id, user_id, password_hash, created_at FROM users WHERE user_id = ?',
      args: [userId],
    });

    if (userRes.rows.length === 0) {
      throw new AppError('Invalid User ID or password.', 401);
    }

    const row = userRes.rows[0];
    if (!verifyPassword(password, String(row.password_hash))) {
      throw new AppError('Invalid User ID or password.', 401);
    }

    const user = mapUser(row);
    const token = await createSession(db, user.id);
    return { token, user };
  }

  async function authenticate(token) {
    if (!token || typeof token !== 'string') {
      return null;
    }
    const nowIso = new Date().toISOString();
    const res = await db.execute({
      sql: `SELECT u.id, u.user_id, u.created_at, s.expires_at
            FROM sessions s
            JOIN users u ON u.id = s.user_pk
            WHERE s.token = ?`,
      args: [token],
    });

    if (res.rows.length === 0) {
      return null;
    }

    const row = res.rows[0];
    if (String(row.expires_at) <= nowIso) {
      await db.execute({ sql: 'DELETE FROM sessions WHERE token = ?', args: [token] }).catch(() => {});
      return null;
    }

    return mapUser(row);
  }

  async function logout(token) {
    if (!token || typeof token !== 'string') return;
    await db.execute({
      sql: 'DELETE FROM sessions WHERE token = ?',
      args: [token],
    });
  }

  async function deleteUser(userPk, rawPassword) {
    const password = validatePassword(rawPassword);

    const tx = await db.transaction('write');
    try {
      const userRes = await tx.execute({
        sql: 'SELECT id, password_hash FROM users WHERE id = ?',
        args: [userPk],
      });
      if (userRes.rows.length === 0) {
        throw new AppError('User not found.', 404);
      }

      if (!verifyPassword(password, String(userRes.rows[0].password_hash))) {
        throw new AppError('Incorrect password.', 401);
      }

      await tx.execute({
        sql: 'DELETE FROM transactions WHERE account_id IN (SELECT id FROM accounts WHERE user_pk = ?)',
        args: [userPk],
      });
      await tx.execute({
        sql: 'DELETE FROM accounts WHERE user_pk = ?',
        args: [userPk],
      });
      await tx.execute({
        sql: 'DELETE FROM sessions WHERE user_pk = ?',
        args: [userPk],
      });
      await tx.execute({
        sql: 'DELETE FROM users WHERE id = ?',
        args: [userPk],
      });

      await tx.commit();
    } catch (err) {
      await tx.rollback().catch(() => {});
      throw err;
    } finally {
      tx.close();
    }
  }

  return {
    register,
    login,
    authenticate,
    logout,
    deleteUser,
  };
}
