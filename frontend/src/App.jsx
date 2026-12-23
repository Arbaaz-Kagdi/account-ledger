import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  clearStoredToken,
  createAccount,
  creditAccount,
  debitAccount,
  deleteAccount,
  deleteCurrentUser,
  fetchAccount,
  fetchAccounts,
  fetchCurrentUser,
  fetchTransactions,
  getStoredToken,
  loginUser,
  logoutUser,
  registerUser,
  setStoredToken,
} from './api.js';
import { CURRENCY_CODES } from './currencies.js';

function formatCurrency(amount, currency = 'USD') {
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: currency || 'USD',
    }).format(amount ?? 0);
  } catch {
    return `${currency || 'USD'} ${(amount ?? 0).toFixed(2)}`;
  }
}

function formatDate(isoString) {
  if (!isoString) return '';
  return new Date(isoString).toLocaleString();
}

function AuthModal({ onAuthenticated }) {
  const [mode, setMode] = useState('login');
  const [userId, setUserId] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [authError, setAuthError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  function switchMode(nextMode) {
    setMode(nextMode);
    setAuthError('');
    setPassword('');
    setConfirmPassword('');
  }

  async function handleSubmit(e) {
    e.preventDefault();
    setAuthError('');

    if (mode === 'register' && password !== confirmPassword) {
      setAuthError('Passwords do not match.');
      return;
    }

    setSubmitting(true);
    try {
      const res =
        mode === 'register'
          ? await registerUser(userId, password)
          : await loginUser(userId, password);
      setStoredToken(res.token);
      onAuthenticated(res.user);
    } catch (err) {
      setAuthError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="auth-modal-title">
      <div className="modal-card">
        <h1 id="auth-modal-title" className="modal-title">
          Account Ledger
        </h1>
        <p className="subtitle">Sign in or create a User ID to manage your accounts.</p>

        <div className="auth-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'login'}
            className={`auth-tab ${mode === 'login' ? 'active' : ''}`}
            onClick={() => switchMode('login')}
            disabled={submitting}
          >
            Sign In
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'register'}
            className={`auth-tab ${mode === 'register' ? 'active' : ''}`}
            onClick={() => switchMode('register')}
            disabled={submitting}
          >
            Create User ID
          </button>
        </div>

        {authError && (
          <div className="alert alert-error" role="alert">
            {authError}
          </div>
        )}

        <form onSubmit={handleSubmit}>
          <div className="field">
            <label htmlFor="auth-user-id">User ID</label>
            <input
              id="auth-user-id"
              type="text"
              placeholder="Enter User ID"
              autoComplete="username"
              value={userId}
              onChange={(e) => setUserId(e.target.value)}
              required
              disabled={submitting}
            />
          </div>

          <div className="field">
            <label htmlFor="auth-password">Password</label>
            <input
              id="auth-password"
              type="password"
              placeholder={mode === 'register' ? 'At least 4 characters' : 'Enter password'}
              autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              disabled={submitting}
            />
          </div>

          {mode === 'register' && (
            <div className="field">
              <label htmlFor="auth-confirm-password">Confirm Password</label>
              <input
                id="auth-confirm-password"
                type="password"
                placeholder="Re-enter password"
                autoComplete="new-password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                required
                disabled={submitting}
              />
            </div>
          )}

          <button type="submit" className="btn-primary btn-full" disabled={submitting}>
            {submitting
              ? 'Please wait...'
              : mode === 'register'
                ? 'Create Account & Sign In'
                : 'Sign In'}
          </button>
        </form>
      </div>
    </div>
  );
}

function DeleteUserModal({ userId, onCancel, onDeleted }) {
  const [password, setPassword] = useState('');
  const [deleteError, setDeleteError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [holdingDelete, setHoldingDelete] = useState(false);
  const deleteHoldTimer = useRef(null);

  useEffect(() => {
    return () => {
      if (deleteHoldTimer.current) {
        clearTimeout(deleteHoldTimer.current);
      }
    };
  }, []);

  function cancelDeleteHold() {
    if (deleteHoldTimer.current) {
      clearTimeout(deleteHoldTimer.current);
      deleteHoldTimer.current = null;
    }
    setHoldingDelete(false);
  }

  async function handleConfirm(e) {
    e?.preventDefault();
    setDeleteError('');
    setSubmitting(true);
    try {
      await deleteCurrentUser(password);
      onDeleted();
    } catch (err) {
      setDeleteError(err.message);
    } finally {
      setSubmitting(false);
    }
  }

  function startDeleteHold() {
    if (submitting || !password) return;
    setHoldingDelete(true);
    deleteHoldTimer.current = setTimeout(() => {
      deleteHoldTimer.current = null;
      setHoldingDelete(false);
      handleConfirm();
    }, 900);
  }

  return (
    <div className="modal-backdrop modal-overlay" role="dialog" aria-modal="true" aria-labelledby="delete-user-title">
      <div className="modal-card">
        <h2 id="delete-user-title" className="modal-title">
          Delete User ID
        </h2>
        <p className="subtitle">
          This will permanently delete <strong>{userId}</strong> and all of your accounts and transaction history.
        </p>

        {deleteError && (
          <div className="alert alert-error" role="alert" style={{ marginTop: 12 }}>
            {deleteError}
          </div>
        )}

        <form onSubmit={(e) => e.preventDefault()} style={{ marginTop: 16 }}>
          <div className="field">
            <label htmlFor="delete-user-password">Confirm Password</label>
            <input
              id="delete-user-password"
              type="password"
              placeholder="Enter your password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              disabled={submitting}
            />
          </div>
          <div className="modal-actions">
            <button type="button" className="btn-secondary" onClick={onCancel} disabled={submitting}>
              Cancel
            </button>
            <button
              type="button"
              className={`btn-outline-danger hold-delete${holdingDelete ? ' is-holding' : ''}`}
              onPointerDown={(e) => {
                e.preventDefault();
                startDeleteHold();
              }}
              onPointerUp={cancelDeleteHold}
              onPointerLeave={cancelDeleteHold}
              onPointerCancel={cancelDeleteHold}
              onContextMenu={(e) => e.preventDefault()}
              onKeyDown={(e) => {
                if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) {
                  e.preventDefault();
                  startDeleteHold();
                }
              }}
              onKeyUp={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  cancelDeleteHold();
                }
              }}
              disabled={submitting}
            >
              {submitting ? 'Deleting...' : 'Confirm'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export default function App() {
  const [user, setUser] = useState(null);
  const [authChecking, setAuthChecking] = useState(true);

  const [accounts, setAccounts] = useState([]);
  const [selectedAccountId, setSelectedAccountId] = useState(null);
  const [account, setAccount] = useState(null);
  const [transactions, setTransactions] = useState([]);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  const [creditAmount, setCreditAmount] = useState('');
  const [creditDescription, setCreditDescription] = useState('');

  const [debitAmount, setDebitAmount] = useState('');
  const [debitDescription, setDebitDescription] = useState('');

  const [newAccountName, setNewAccountName] = useState('');
  const [newAccountCurrency, setNewAccountCurrency] = useState('USD');
  const [holdingDeleteAccount, setHoldingDeleteAccount] = useState(false);
  const [showDeleteUserModal, setShowDeleteUserModal] = useState(false);
  const deleteAccountHoldTimer = useRef(null);

  const resetLedgerState = useCallback(() => {
    setAccounts([]);
    setSelectedAccountId(null);
    setAccount(null);
    setTransactions([]);
    setError('');
    setNotice('');
    setCreditAmount('');
    setCreditDescription('');
    setDebitAmount('');
    setDebitDescription('');
    setNewAccountName('');
    setNewAccountCurrency('USD');
    setHoldingDeleteAccount(false);
    setShowDeleteUserModal(false);
    if (deleteAccountHoldTimer.current) {
      clearTimeout(deleteAccountHoldTimer.current);
      deleteAccountHoldTimer.current = null;
    }
  }, []);

  const handleApiError = useCallback(
    (err) => {
      if (err?.status === 401) {
        clearStoredToken();
        setUser(null);
        resetLedgerState();
        return;
      }
      setError(err.message);
    },
    [resetLedgerState]
  );

  const loadAccountDetails = useCallback(async (accountId) => {
    if (!accountId) return;
    const [accRes, txRes] = await Promise.all([
      fetchAccount(accountId),
      fetchTransactions(accountId),
    ]);
    setAccount(accRes.account);
    setTransactions(txRes.transactions);
  }, []);

  const loadUserAccounts = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      const { accounts: list } = await fetchAccounts();
      setAccounts(list);
      if (list.length > 0) {
        const firstId = list[0].id;
        setSelectedAccountId(firstId);
        await loadAccountDetails(firstId);
      } else {
        setSelectedAccountId(null);
        setAccount(null);
        setTransactions([]);
      }
    } catch (err) {
      handleApiError(err);
    } finally {
      setLoading(false);
    }
  }, [handleApiError, loadAccountDetails]);

  useEffect(() => {
    let active = true;
    async function restoreSession() {
      const token = getStoredToken();
      if (!token) {
        if (active) setAuthChecking(false);
        return;
      }
      try {
        const { user: currentUser } = await fetchCurrentUser();
        if (active) {
          setUser(currentUser);
        }
      } catch {
        clearStoredToken();
      } finally {
        if (active) setAuthChecking(false);
      }
    }
    restoreSession();
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (user) {
      loadUserAccounts();
    }
  }, [user, loadUserAccounts]);

  function handleAuthenticated(loggedInUser) {
    resetLedgerState();
    setUser(loggedInUser);
  }

  async function handleLogout() {
    try {
      await logoutUser();
    } catch {
      // Ignore logout network errors and clear local session anyway
    }
    clearStoredToken();
    setUser(null);
    resetLedgerState();
  }

  async function handleSelectAccount(e) {
    const id = Number(e.target.value);
    setSelectedAccountId(id);
    cancelDeleteAccountHold();
    setError('');
    setNotice('');
    try {
      await loadAccountDetails(id);
    } catch (err) {
      handleApiError(err);
    }
  }

  async function handleCreateAccount(e) {
    e.preventDefault();
    if (!newAccountName.trim()) {
      setError('Please enter an account name.');
      return;
    }
    setSubmitting(true);
    setError('');
    setNotice('');
    try {
      const { account: created } = await createAccount(newAccountName.trim(), newAccountCurrency);
      const { accounts: list } = await fetchAccounts();
      setAccounts(list);
      setSelectedAccountId(created.id);
      await loadAccountDetails(created.id);
      setNewAccountName('');
      setNewAccountCurrency('USD');
      setNotice(`Created account "${created.name}".`);
    } catch (err) {
      handleApiError(err);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCredit(e) {
    e.preventDefault();
    if (!selectedAccountId) return;
    setSubmitting(true);
    setError('');
    setNotice('');
    try {
      const res = await creditAccount(selectedAccountId, creditAmount, creditDescription);
      setAccount(res.account);
      setAccounts((prev) => prev.map((a) => (a.id === res.account.id ? res.account : a)));
      await loadAccountDetails(selectedAccountId);
      setCreditAmount('');
      setCreditDescription('');
      setNotice(`Credited ${formatCurrency(res.transaction.amount, res.account.currency)}.`);
    } catch (err) {
      handleApiError(err);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleDebit(e) {
    e.preventDefault();
    if (!selectedAccountId) return;
    setSubmitting(true);
    setError('');
    setNotice('');
    try {
      const res = await debitAccount(selectedAccountId, debitAmount, debitDescription);
      setAccount(res.account);
      setAccounts((prev) => prev.map((a) => (a.id === res.account.id ? res.account : a)));
      await loadAccountDetails(selectedAccountId);
      setDebitAmount('');
      setDebitDescription('');
      setNotice(`Debited ${formatCurrency(res.transaction.amount, res.account.currency)}.`);
    } catch (err) {
      handleApiError(err);
    } finally {
      setSubmitting(false);
    }
  }

  async function handleRefresh() {
    if (!selectedAccountId) return;
    setError('');
    setNotice('');
    try {
      await loadAccountDetails(selectedAccountId);
    } catch (err) {
      handleApiError(err);
    }
  }

  function cancelDeleteAccountHold() {
    if (deleteAccountHoldTimer.current) {
      clearTimeout(deleteAccountHoldTimer.current);
      deleteAccountHoldTimer.current = null;
    }
    setHoldingDeleteAccount(false);
  }

  function startDeleteAccountHold() {
    if (!selectedAccountId || submitting || loading) return;
    setHoldingDeleteAccount(true);
    deleteAccountHoldTimer.current = setTimeout(() => {
      deleteAccountHoldTimer.current = null;
      setHoldingDeleteAccount(false);
      handleDeleteSelectedAccount();
    }, 900);
  }

  function handleDeleteHoldKeyDown(e) {
    if ((e.key === 'Enter' || e.key === ' ') && !e.repeat) {
      e.preventDefault();
      startDeleteAccountHold();
    }
  }

  function handleDeleteHoldKeyUp(e) {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      cancelDeleteAccountHold();
    }
  }

  async function handleDeleteSelectedAccount() {
    if (!selectedAccountId) return;
    cancelDeleteAccountHold();
    setSubmitting(true);
    setError('');
    setNotice('');
    try {
      const deleted = await deleteAccount(selectedAccountId);
      const { accounts: remaining } = await fetchAccounts();
      setAccounts(remaining);
      if (remaining.length > 0) {
        const nextId = remaining[0].id;
        setSelectedAccountId(nextId);
        await loadAccountDetails(nextId);
      } else {
        setSelectedAccountId(null);
        setAccount(null);
        setTransactions([]);
      }
      setNotice(`Deleted account "${deleted.name}".`);
    } catch (err) {
      handleApiError(err);
    } finally {
      setSubmitting(false);
    }
  }

  function handleUserDeleted() {
    clearStoredToken();
    setUser(null);
    resetLedgerState();
  }

  if (authChecking) {
    return (
      <main className="container">
        <div className="card">Checking session...</div>
      </main>
    );
  }

  if (!user) {
    return <AuthModal onAuthenticated={handleAuthenticated} />;
  }

  return (
    <main className="container">
      <header className="header header-row">
        <div>
          <h1>Account Ledger</h1>
          <p className="subtitle">Credit, debit, check balance, and inspect transaction history.</p>
        </div>
        <div className="user-bar">
          <span className="user-pill">
            Signed in as <strong>{user.userId}</strong>
          </span>
          <button type="button" className="btn-secondary" onClick={handleLogout}>
            Sign Out
          </button>
          <button
            type="button"
            className="btn-outline-danger"
            onClick={() => setShowDeleteUserModal(true)}
          >
            Delete User ID
          </button>
        </div>
      </header>

      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}
      {notice && (
        <div className="alert alert-success" role="status">
          {notice}
        </div>
      )}

      <section className="card account-bar">
        <div className="field-group">
          <label htmlFor="account-select">Your Accounts ({accounts.length})</label>
          <select
            id="account-select"
            value={selectedAccountId ?? ''}
            onChange={handleSelectAccount}
            disabled={loading || accounts.length === 0}
          >
            {accounts.map((acc) => (
              <option key={acc.id} value={acc.id}>
                {acc.name} ({acc.currency || 'USD'})
              </option>
            ))}
          </select>
        </div>

        <form className="inline-form" onSubmit={handleCreateAccount}>
          <label htmlFor="new-account-name" className="sr-only">
            New account name
          </label>
          <input
            id="new-account-name"
            type="text"
            placeholder="New account name"
            value={newAccountName}
            onChange={(e) => setNewAccountName(e.target.value)}
            disabled={submitting}
          />
          <label htmlFor="new-account-currency" className="sr-only">
            Account currency
          </label>
          <select
            id="new-account-currency"
            value={newAccountCurrency}
            onChange={(e) => setNewAccountCurrency(e.target.value)}
            disabled={submitting}
            aria-label="Account currency"
          >
            {CURRENCY_CODES.map((code) => (
              <option key={code} value={code}>{code}</option>
            ))}
          </select>
          <button type="submit" className="btn-secondary" disabled={submitting}>
            Add Account
          </button>
        </form>
      </section>

      <section className="card balance-card">
        <div>
          <span className="label">Current Balance</span>
          <div className="balance-value" data-testid="account-balance">
            {loading
              ? 'Loading...'
              : formatCurrency(account?.balance ?? 0, account?.currency)}
          </div>
          {account ? (
            <div className="muted">Account: {account.name}</div>
          ) : (
            <div className="muted">No accounts yet. Add an account above to get started.</div>
          )}
        </div>
        <div className="balance-actions">
          <button
            type="button"
            className="btn-secondary"
            onClick={handleRefresh}
            disabled={loading || !account}
          >
            Refresh
          </button>
          {account && (
            <button
              type="button"
              className={`btn-outline-danger hold-delete${holdingDeleteAccount ? ' is-holding' : ''}`}
              onPointerDown={(e) => {
                e.preventDefault();
                startDeleteAccountHold();
              }}
              onPointerUp={cancelDeleteAccountHold}
              onPointerLeave={cancelDeleteAccountHold}
              onPointerCancel={cancelDeleteAccountHold}
              onKeyDown={handleDeleteHoldKeyDown}
              onKeyUp={handleDeleteHoldKeyUp}
              onContextMenu={(e) => e.preventDefault()}
              disabled={submitting || loading}
            >
              Delete Account
            </button>
          )}
        </div>
      </section>

      <section className="actions-grid">
        <form className="card" onSubmit={handleCredit}>
          <h2>Credit Account</h2>
          <div className="field">
            <label htmlFor="credit-amount">Amount ({account?.currency || 'USD'})</label>
            <input
              id="credit-amount"
              type="number"
              step="0.01"
              min="0.01"
              placeholder="0.00"
              value={creditAmount}
              onChange={(e) => setCreditAmount(e.target.value)}
              required
              disabled={submitting}
            />
          </div>
          <div className="field">
            <label htmlFor="credit-description">Description (optional)</label>
            <input
              id="credit-description"
              type="text"
              placeholder="e.g. Deposit"
              value={creditDescription}
              onChange={(e) => setCreditDescription(e.target.value)}
              disabled={submitting}
            />
          </div>
          <button type="submit" className="btn-credit" disabled={submitting || !account}>
            Credit
          </button>
        </form>

        <form className="card" onSubmit={handleDebit}>
          <h2>Debit Account</h2>
          <div className="field">
            <label htmlFor="debit-amount">Amount ({account?.currency || 'USD'})</label>
            <input
              id="debit-amount"
              type="number"
              step="0.01"
              min="0.01"
              placeholder="0.00"
              value={debitAmount}
              onChange={(e) => setDebitAmount(e.target.value)}
              required
              disabled={submitting}
            />
          </div>
          <div className="field">
            <label htmlFor="debit-description">Description (optional)</label>
            <input
              id="debit-description"
              type="text"
              placeholder="e.g. Withdrawal"
              value={debitDescription}
              onChange={(e) => setDebitDescription(e.target.value)}
              disabled={submitting}
            />
          </div>
          <button type="submit" className="btn-danger" disabled={submitting || !account}>
            Debit
          </button>
        </form>
      </section>

      <section className="card">
        <h2>Transaction History</h2>
        {transactions.length === 0 ? (
          <p className="muted">No transactions recorded yet.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>ID</th>
                  <th>Date</th>
                  <th>Type</th>
                  <th>Description</th>
                  <th className="num">Amount</th>
                  <th className="num">Balance After</th>
                </tr>
              </thead>
              <tbody>
                {transactions.map((tx) => (
                  <tr key={tx.id}>
                    <td>#{tx.id}</td>
                    <td>{formatDate(tx.createdAt)}</td>
                    <td>
                      <span className={`badge badge-${tx.type}`}>{tx.type}</span>
                    </td>
                    <td>{tx.description || '-'}</td>
                    <td className={`num amount-${tx.type}`}>
                      {tx.type === 'credit' ? '+' : '-'}
                      {formatCurrency(tx.amount, account?.currency)}
                    </td>
                    <td className="num">{formatCurrency(tx.balanceAfter, account?.currency)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      {showDeleteUserModal && (
        <DeleteUserModal
          userId={user.userId}
          onCancel={() => setShowDeleteUserModal(false)}
          onDeleted={handleUserDeleted}
        />
      )}
    </main>
  );
}
