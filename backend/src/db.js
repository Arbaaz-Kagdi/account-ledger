import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCHEMA_SQL = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');

function resolveDbConfig(dbPathArg) {
  const remoteUrl = process.env.TURSO_DATABASE_URL || process.env.LIBSQL_URL;
  const authToken = process.env.TURSO_AUTH_TOKEN || process.env.LIBSQL_AUTH_TOKEN;

  if (!dbPathArg && remoteUrl) {
    return {
      url: remoteUrl,
      authToken,
      storageMode: 'turso',
    };
  }

  const target = dbPathArg || process.env.DB_PATH;

  if (target === ':memory:') {
    return {
      url: pathToFileURL(path.join(os.tmpdir(), `ledger-test-${randomUUID()}.sqlite`)).href,
      storageMode: 'memory',
    };
  }

  if (
    target &&
    (target.startsWith('libsql://') ||
      target.startsWith('https://') ||
      target.startsWith('http://') ||
      target.startsWith('file:'))
  ) {
    return {
      url: target,
      authToken,
      storageMode: target.startsWith('file:') ? 'local-file' : 'turso',
    };
  }

  const resolvedFile =
    target ||
    (process.env.VERCEL
      ? path.join('/tmp', 'ledger.sqlite')
      : path.join(__dirname, '..', 'data', 'ledger.sqlite'));

  fs.mkdirSync(path.dirname(resolvedFile), { recursive: true });

  return {
    url: pathToFileURL(path.resolve(resolvedFile)).href,
    storageMode: process.env.VERCEL && !remoteUrl ? 'ephemeral-tmp' : 'local-file',
  };
}

/**
 * Ensure older databases (e.g. an already-deployed Turso DB) get the user_pk column on accounts.
 */
async function ensureAccountsUserColumn(client) {
  const tableInfo = await client.execute('PRAGMA table_info(accounts)');
  const hasUserPk = tableInfo.rows.some((col) => String(col.name) === 'user_pk');
  if (!hasUserPk) {
    await client.execute(
      'ALTER TABLE accounts ADD COLUMN user_pk INTEGER REFERENCES users(id) ON DELETE CASCADE'
    );
  }
  const hasCurrency = tableInfo.rows.some((col) => String(col.name) === 'currency');
  if (!hasCurrency) {
    await client.execute(
      "ALTER TABLE accounts ADD COLUMN currency TEXT NOT NULL DEFAULT 'USD'"
    );
  }
  await client.execute(
    'CREATE INDEX IF NOT EXISTS idx_accounts_user_pk ON accounts (user_pk, id ASC)'
  );
}

/**
 * Initialize SQLite/libSQL database, apply schema.sql, and migrate columns if needed.
 * @param {string} [dbPath] - Optional path (':memory:', local file path, or libsql/https URL).
 */
export async function initDb(dbPath) {
  const config = resolveDbConfig(dbPath);
  const { createClient } =
    config.storageMode === 'turso'
      ? await import('@libsql/client/web')
      : await import('@libsql/client');
  const client = createClient({
    url: config.url,
    ...(config.authToken ? { authToken: config.authToken } : {}),
  });

  if (config.storageMode === 'local-file' || config.storageMode === 'ephemeral-tmp') {
    await client.execute('PRAGMA journal_mode = WAL;');
  }

  await client.executeMultiple(SCHEMA_SQL);
  await ensureAccountsUserColumn(client);

  client.storageMode = config.storageMode;
  return client;
}
