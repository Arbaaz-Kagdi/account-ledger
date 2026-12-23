export class AppError extends Error {
  constructor(message, statusCode = 400) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
  }
}

/**
 * Parse a monetary amount (number or numeric string) into positive integer cents.
 * Rejects zero, negative, non-finite, or >2 decimal place values.
 * @param {number|string} rawAmount
 * @returns {number}
 */
export function parseAmountToCents(rawAmount) {
  if (rawAmount === null || rawAmount === undefined || rawAmount === '') {
    throw new AppError('Amount is required.', 400);
  }

  if (typeof rawAmount === 'boolean') {
    throw new AppError('Amount must be a valid positive number.', 400);
  }

  const str = String(rawAmount).trim();
  if (!/^\d+(\.\d{1,2})?$/.test(str)) {
    throw new AppError('Amount must be a positive number with at most 2 decimal places.', 400);
  }

  const num = Number(str);
  if (!Number.isFinite(num) || num <= 0) {
    throw new AppError('Amount must be greater than zero.', 400);
  }

  const [whole, frac = ''] = str.split('.');
  const cents = Number(whole) * 100 + Number(frac.padEnd(2, '0'));
  if (!Number.isSafeInteger(cents) || cents <= 0) {
    throw new AppError('Amount is out of valid range.', 400);
  }

  return cents;
}

function formatCents(cents) {
  return Number((cents / 100).toFixed(2));
}

function normalizeCurrency(rawCurrency) {
  const currency = typeof rawCurrency === 'string' ? rawCurrency.trim().toUpperCase() : '';
  if (!/^[A-Z]{3}$/.test(currency)) {
    throw new AppError('Currency must be a valid 3-letter ISO 4217 code.', 400);
  }
  return currency;
}

function mapAccount(row) {
  const balanceCents = Number(row.balance_cents);
  return {
    id: Number(row.id),
    userId: Number(row.user_pk),
    name: String(row.name),
    currency: String(row.currency || 'USD').toUpperCase(),
    balanceCents,
    balance: formatCents(balanceCents),
    createdAt: String(row.created_at),
  };
}

function mapTransaction(row) {
  const amountCents = Number(row.amount_cents);
  const balanceAfterCents = Number(row.balance_after_cents);
  return {
    id: Number(row.id),
    accountId: Number(row.account_id),
    type: String(row.type),
    amountCents,
    amount: formatCents(amountCents),
    balanceAfterCents,
    balanceAfter: formatCents(balanceAfterCents),
    description: String(row.description),
    createdAt: String(row.created_at),
  };
}

function parsePositiveId(rawId, label = 'id') {
  const id = Number(rawId);
  if (!Number.isInteger(id) || id <= 0) {
    throw new AppError(`Invalid ${label}.`, 400);
  }
  return id;
}

/**
 * Execute a callback inside a write SQLite/libSQL transaction for atomic balance updates.
 */
async function runInTransaction(db, fn) {
  const tx = await db.transaction('write');
  try {
    const result = await fn(tx);
    await tx.commit();
    return result;
  } catch (err) {
    await tx.rollback().catch(() => {});
    throw err;
  } finally {
    tx.close();
  }
}

export function createAccountService(db) {
  async function listAccounts(rawUserPk) {
    const userPk = parsePositiveId(rawUserPk, 'user id');
    const res = await db.execute({
      sql: 'SELECT id, user_pk, name, currency, balance_cents, created_at FROM accounts WHERE user_pk = ? ORDER BY id ASC',
      args: [userPk],
    });
    return res.rows.map(mapAccount);
  }

  async function createAccount(rawUserPk, rawName, rawCurrency = 'USD') {
    const userPk = parsePositiveId(rawUserPk, 'user id');
    const name = typeof rawName === 'string' ? rawName.trim() : '';
    const currency = normalizeCurrency(rawCurrency);
    if (!name) {
      throw new AppError('Account name is required.', 400);
    }
    if (name.length > 80) {
      throw new AppError('Account name must be 80 characters or fewer.', 400);
    }
    const res = await db.execute({
      sql: 'INSERT INTO accounts (user_pk, name, currency, balance_cents) VALUES (?, ?, ?, 0) RETURNING id, user_pk, name, currency, balance_cents, created_at',
      args: [userPk, name, currency],
    });
    return mapAccount(res.rows[0]);
  }

  async function getAccount(rawUserPk, rawAccountId) {
    const userPk = parsePositiveId(rawUserPk, 'user id');
    const accountId = parsePositiveId(rawAccountId, 'account id');
    const res = await db.execute({
      sql: 'SELECT id, user_pk, name, currency, balance_cents, created_at FROM accounts WHERE id = ? AND user_pk = ?',
      args: [accountId, userPk],
    });
    if (res.rows.length === 0) {
      throw new AppError('Account not found.', 404);
    }
    return mapAccount(res.rows[0]);
  }

  async function getTransactions(rawUserPk, rawAccountId) {
    const userPk = parsePositiveId(rawUserPk, 'user id');
    const accountId = parsePositiveId(rawAccountId, 'account id');
    const accRes = await db.execute({
      sql: 'SELECT id FROM accounts WHERE id = ? AND user_pk = ?',
      args: [accountId, userPk],
    });
    if (accRes.rows.length === 0) {
      throw new AppError('Account not found.', 404);
    }
    const txRes = await db.execute({
      sql: `SELECT id, account_id, type, amount_cents, balance_after_cents, description, created_at
            FROM transactions
            WHERE account_id = ?
            ORDER BY id DESC`,
      args: [accountId],
    });
    return txRes.rows.map(mapTransaction);
  }

  async function applyTransaction(rawUserPk, rawAccountId, type, rawAmount, rawDescription = '') {
    const userPk = parsePositiveId(rawUserPk, 'user id');
    const accountId = parsePositiveId(rawAccountId, 'account id');
    const amountCents = parseAmountToCents(rawAmount);
    const description = typeof rawDescription === 'string' ? rawDescription.trim().slice(0, 200) : '';

    return runInTransaction(db, async (tx) => {
      const existingRes = await tx.execute({
        sql: 'SELECT id FROM accounts WHERE id = ? AND user_pk = ?',
        args: [accountId, userPk],
      });
      if (existingRes.rows.length === 0) {
        throw new AppError('Account not found.', 404);
      }

      const updateRes =
        type === 'credit'
          ? await tx.execute({
              sql: 'UPDATE accounts SET balance_cents = balance_cents + ? WHERE id = ? AND user_pk = ? RETURNING id, user_pk, name, currency, balance_cents, created_at',
              args: [amountCents, accountId, userPk],
            })
          : await tx.execute({
              sql: 'UPDATE accounts SET balance_cents = balance_cents - ? WHERE id = ? AND user_pk = ? AND balance_cents >= ? RETURNING id, user_pk, name, currency, balance_cents, created_at',
              args: [amountCents, accountId, userPk, amountCents],
            });

      if (updateRes.rows.length === 0) {
        throw new AppError('Insufficient funds: account balance cannot be negative.', 400);
      }

      const updatedRow = updateRes.rows[0];
      const txInsertRes = await tx.execute({
        sql: `INSERT INTO transactions (account_id, type, amount_cents, balance_after_cents, description)
              VALUES (?, ?, ?, ?, ?)
              RETURNING id, account_id, type, amount_cents, balance_after_cents, description, created_at`,
        args: [accountId, type, amountCents, Number(updatedRow.balance_cents), description],
      });

      return {
        account: mapAccount(updatedRow),
        transaction: mapTransaction(txInsertRes.rows[0]),
      };
    });
  }

  function creditAccount(rawUserPk, rawAccountId, rawAmount, rawDescription = '') {
    return applyTransaction(rawUserPk, rawAccountId, 'credit', rawAmount, rawDescription);
  }

  function debitAccount(rawUserPk, rawAccountId, rawAmount, rawDescription = '') {
    return applyTransaction(rawUserPk, rawAccountId, 'debit', rawAmount, rawDescription);
  }

  async function deleteAccount(rawUserPk, rawAccountId) {
    const userPk = parsePositiveId(rawUserPk, 'user id');
    const accountId = parsePositiveId(rawAccountId, 'account id');

    return runInTransaction(db, async (tx) => {
      const existingRes = await tx.execute({
        sql: 'SELECT id, name FROM accounts WHERE id = ? AND user_pk = ?',
        args: [accountId, userPk],
      });
      if (existingRes.rows.length === 0) {
        throw new AppError('Account not found.', 404);
      }

      await tx.execute({
        sql: 'DELETE FROM transactions WHERE account_id = ?',
        args: [accountId],
      });
      await tx.execute({
        sql: 'DELETE FROM accounts WHERE id = ? AND user_pk = ?',
        args: [accountId, userPk],
      });

      return {
        deletedAccountId: accountId,
        name: String(existingRes.rows[0].name),
      };
    });
  }

  return {
    listAccounts,
    createAccount,
    getAccount,
    getTransactions,
    creditAccount,
    debitAccount,
    deleteAccount,
  };
}
