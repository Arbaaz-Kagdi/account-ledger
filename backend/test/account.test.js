import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { initDb } from '../src/db.js';
import { createAccountService, parseAmountToCents } from '../src/accountService.js';
import { createAuthService } from '../src/authService.js';
import { createApp } from '../src/app.js';

describe('Auth, Account Service & SQLite Constraints', () => {
  let db;
  let auth;
  let service;
  let userA;

  beforeEach(async () => {
    db = await initDb(':memory:');
    auth = createAuthService(db);
    service = createAccountService(db);
    const reg = await auth.register('alice_01', 'secret123');
    userA = reg.user;
  });

  afterEach(() => {
    db.close();
  });

  it('registers a user with hashed password, session token, and default Main Account', async () => {
    const row = await db.execute({
      sql: 'SELECT user_id, password_hash FROM users WHERE id = ?',
      args: [userA.id],
    });
    assert.equal(row.rows[0].user_id, 'alice_01');
    assert.notEqual(row.rows[0].password_hash, 'secret123');
    assert.match(String(row.rows[0].password_hash), /^[0-9a-f]+:[0-9a-f]+$/);

    const accounts = await service.listAccounts(userA.id);
    assert.equal(accounts.length, 1);
    assert.equal(accounts[0].name, 'Main Account');
    assert.equal(accounts[0].currency, 'USD');
    assert.equal(accounts[0].balance, 0);

    const history = await service.getTransactions(userA.id, accounts[0].id);
    assert.deepEqual(history, []);
  });

  it('rejects duplicate user IDs and invalid login credentials', async () => {
    await assert.rejects(
      () => auth.register('ALICE_01', 'anotherpass'),
      (err) => err.statusCode === 409
    );

    await assert.rejects(
      () => auth.login('alice_01', 'wrongpass'),
      (err) => err.statusCode === 401
    );

    const loginRes = await auth.login('alice_01', 'secret123');
    assert.equal(loginRes.user.id, userA.id);
    assert.ok(loginRes.token.length > 20);
  });

  it('supports multiple accounts per user and isolates them from other users', async () => {
    const savings = await service.createAccount(userA.id, 'Savings', 'EUR');
    assert.equal(savings.currency, 'EUR');
    const aliceAccounts = await service.listAccounts(userA.id);
    assert.equal(aliceAccounts.length, 2);

    await service.creditAccount(userA.id, savings.id, '150.00', 'Bonus');

    const { user: userB } = await auth.register('bob_02', 'bobpass1');
    const bobAccounts = await service.listAccounts(userB.id);
    assert.equal(bobAccounts.length, 1);
    assert.notEqual(bobAccounts[0].id, savings.id);

    await assert.rejects(
      () => service.getAccount(userB.id, savings.id),
      (err) => err.statusCode === 404
    );
    await assert.rejects(
      () => service.debitAccount(userB.id, savings.id, 10, 'Unauthorized'),
      (err) => err.statusCode === 404
    );
  });

  it('credits and debits an account accurately in cents and blocks overdrafts', async () => {
    const [main] = await service.listAccounts(userA.id);

    const creditRes = await service.creditAccount(userA.id, main.id, '100.50', 'Initial deposit');
    assert.equal(creditRes.account.balance, 100.5);

    const debitRes = await service.debitAccount(userA.id, main.id, '25.25', 'Coffee & lunch');
    assert.equal(debitRes.account.balance, 75.25);

    await assert.rejects(
      () => service.debitAccount(userA.id, main.id, 75.26, 'Overdraft attempt'),
      (err) => err.statusCode === 400 && /insufficient funds/i.test(err.message)
    );

    const history = await service.getTransactions(userA.id, main.id);
    assert.equal(history.length, 2);
    assert.equal(history[0].type, 'debit');
    assert.equal(history[1].type, 'credit');
  });

  it('enforces non-negative balance at the SQLite schema level and rejects invalid amounts', async () => {
    const [main] = await service.listAccounts(userA.id);
    await assert.rejects(
      () =>
        db.execute({
          sql: 'UPDATE accounts SET balance_cents = -1 WHERE id = ?',
          args: [main.id],
        }),
      /CHECK constraint failed/i
    );

    for (const bad of [0, -10, 'abc', '10.123', '', null, undefined]) {
      assert.throws(() => parseAmountToCents(bad));
    }
  });

  it('migrates an existing accounts table without user_pk cleanly', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const { createClient } = await import('@libsql/client');
    const { pathToFileURL } = await import('node:url');

    const tmpFile = path.join(os.tmpdir(), `ledger-migrate-${Date.now()}.sqlite`);
    const legacy = createClient({ url: pathToFileURL(tmpFile).href });
    await legacy.executeMultiple(`
      CREATE TABLE accounts (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        balance_cents INTEGER NOT NULL DEFAULT 0 CHECK (balance_cents >= 0),
        created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
      );
      INSERT INTO accounts (name, balance_cents) VALUES ('Legacy Account', 500);
    `);
    legacy.close();

    const migrated = await initDb(tmpFile);
    try {
      const info = await migrated.execute('PRAGMA table_info(accounts)');
      assert.ok(info.rows.some((r) => String(r.name) === 'user_pk'));
      assert.ok(info.rows.some((r) => String(r.name) === 'currency'));
    } finally {
      migrated.close();
      for (const ext of ['', '-wal', '-shm']) {
        try {
          fs.unlinkSync(tmpFile + ext);
        } catch {}
      }
    }
  });
});

describe('Express API Authentication & Ledger Endpoints', () => {
  let db;
  let server;
  let baseUrl;

  beforeEach(async () => {
    db = await initDb(':memory:');
    const app = createApp(db);
    await new Promise((resolve) => {
      server = app.listen(0, () => {
        const { port } = server.address();
        baseUrl = `http://127.0.0.1:${port}`;
        resolve();
      });
    });
  });

  afterEach(async () => {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  });

  it('requires authentication for account endpoints and supports register/login/logout', async () => {
    const unauth = await fetch(`${baseUrl}/api/accounts`);
    assert.equal(unauth.status, 401);

    const regRes = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: 'jane_doe', password: 'password123' }),
    });
    assert.equal(regRes.status, 201);
    const { token, user } = await regRes.json();
    assert.equal(user.userId, 'jane_doe');

    const meRes = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(meRes.status, 200);

    const listRes = await fetch(`${baseUrl}/api/accounts`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const { accounts } = await listRes.json();
    assert.equal(accounts.length, 1);
    const accountId = accounts[0].id;

    const creditRes = await fetch(`${baseUrl}/api/accounts/${accountId}/credit`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ amount: 200, description: 'Paycheck' }),
    });
    assert.equal(creditRes.status, 201);
    assert.equal((await creditRes.json()).account.balance, 200);

    const createRes = await fetch(`${baseUrl}/api/accounts`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ name: 'Savings', currency: 'GBP' }),
    });
    assert.equal(createRes.status, 201);
    const createdAccount = (await createRes.json()).account;
    const secondId = createdAccount.id;
    assert.equal(createdAccount.currency, 'GBP');
    assert.notEqual(secondId, accountId);

    const debitRes = await fetch(`${baseUrl}/api/accounts/${accountId}/debit`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ amount: 75.5, description: 'Groceries' }),
    });
    assert.equal(debitRes.status, 201);
    assert.equal((await debitRes.json()).account.balance, 124.5);

    const overdraftRes = await fetch(`${baseUrl}/api/accounts/${accountId}/debit`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ amount: 500 }),
    });
    assert.equal(overdraftRes.status, 400);

    const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(logoutRes.status, 200);

    const afterLogout = await fetch(`${baseUrl}/api/accounts`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(afterLogout.status, 401);
  });

  it('allows deleting own accounts and deleting User ID with password confirmation', async () => {
    const regA = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: 'owner_user', password: 'mypassword' }),
    }).then((r) => r.json());

    const createdAcc = await fetch(`${baseUrl}/api/accounts`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${regA.token}`,
      },
      body: JSON.stringify({ name: 'Travel Fund' }),
    }).then((r) => r.json());

    await fetch(`${baseUrl}/api/accounts/${createdAcc.account.id}/credit`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${regA.token}`,
      },
      body: JSON.stringify({ amount: 100, description: 'Trip savings' }),
    });

    const regB = await fetch(`${baseUrl}/api/auth/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: 'other_user', password: 'otherpass' }),
    }).then((r) => r.json());

    const forbiddenDelete = await fetch(`${baseUrl}/api/accounts/${createdAcc.account.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${regB.token}` },
    });
    assert.equal(forbiddenDelete.status, 404);

    const deleteAccRes = await fetch(`${baseUrl}/api/accounts/${createdAcc.account.id}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${regA.token}` },
    });
    assert.equal(deleteAccRes.status, 200);

    const remaining = await fetch(`${baseUrl}/api/accounts`, {
      headers: { Authorization: `Bearer ${regA.token}` },
    }).then((r) => r.json());
    assert.equal(remaining.accounts.length, 1);

    const badPassDeleteUser = await fetch(`${baseUrl}/api/auth/me`, {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${regA.token}`,
      },
      body: JSON.stringify({ password: 'wrongpassword' }),
    });
    assert.equal(badPassDeleteUser.status, 401);

    const deleteUserRes = await fetch(`${baseUrl}/api/auth/me`, {
      method: 'DELETE',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${regA.token}`,
      },
      body: JSON.stringify({ password: 'mypassword' }),
    });
    assert.equal(deleteUserRes.status, 200);

    const afterDeleteMe = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Authorization: `Bearer ${regA.token}` },
    });
    assert.equal(afterDeleteMe.status, 401);

    const loginDeleted = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ userId: 'owner_user', password: 'mypassword' }),
    });
    assert.equal(loginDeleted.status, 401);
  });
});

describe('Vercel Express Service Entrypoint', () => {
  it('handles authenticated requests via backend/src/index.js without calling app.listen()', async () => {
    const prevDbPath = process.env.DB_PATH;
    process.env.DB_PATH = ':memory:';
    const { default: app } = await import('../src/index.js');

    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    const { port } = server.address();
    const baseUrl = `http://127.0.0.1:${port}`;

    try {
      const health = await fetch(`${baseUrl}/api/health`).then((r) => r.json());
      assert.equal(health.status, 'ok');

      const regRes = await fetch(`${baseUrl}/api/auth/register`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: 'vercel_user', password: 'password123' }),
      });
      assert.equal(regRes.status, 201);
      const { token } = await regRes.json();

      const accountsRes = await fetch(`${baseUrl}/api/accounts`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      const { accounts } = await accountsRes.json();
      assert.equal(accounts.length, 1);

      const creditRes = await fetch(`${baseUrl}/api/accounts/${accounts[0].id}/credit`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ amount: 50, description: 'Vercel test' }),
      });
      assert.equal(creditRes.status, 201);
      assert.equal((await creditRes.json()).account.balance, 50);
    } finally {
      await new Promise((resolve) => server.close(resolve));
      if (prevDbPath === undefined) {
        delete process.env.DB_PATH;
      } else {
        process.env.DB_PATH = prevDbPath;
      }
    }
  });
});
