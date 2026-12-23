const API_BASE = '/api';
const TOKEN_STORAGE_KEY = 'ledger_auth_token';

export class ApiError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

export function getStoredToken() {
  try {
    return window.localStorage.getItem(TOKEN_STORAGE_KEY) || '';
  } catch {
    return '';
  }
}

export function setStoredToken(token) {
  try {
    if (token) {
      window.localStorage.setItem(TOKEN_STORAGE_KEY, token);
    } else {
      window.localStorage.removeItem(TOKEN_STORAGE_KEY);
    }
  } catch {
    // Ignore storage failures in restricted contexts
  }
}

export function clearStoredToken() {
  setStoredToken('');
}

async function request(path, options = {}) {
  const token = getStoredToken();
  const res = await fetch(`${API_BASE}${path}`, {
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(options.headers || {}),
    },
    ...options,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError(data.error || `Request failed (${res.status})`, res.status);
  }
  return data;
}

export function registerUser(userId, password) {
  return request('/auth/register', {
    method: 'POST',
    body: JSON.stringify({ userId, password }),
  });
}

export function loginUser(userId, password) {
  return request('/auth/login', {
    method: 'POST',
    body: JSON.stringify({ userId, password }),
  });
}

export function fetchCurrentUser() {
  return request('/auth/me');
}

export function logoutUser() {
  return request('/auth/logout', {
    method: 'POST',
  });
}

export function deleteCurrentUser(password) {
  return request('/auth/me', {
    method: 'DELETE',
    body: JSON.stringify({ password }),
  });
}

export function fetchAccounts() {
  return request('/accounts');
}

export function createAccount(name, currency = 'USD') {
  return request('/accounts', {
    method: 'POST',
    body: JSON.stringify({ name, currency }),
  });
}

export function fetchAccount(accountId) {
  return request(`/accounts/${accountId}`);
}

export function fetchTransactions(accountId) {
  return request(`/accounts/${accountId}/transactions`);
}

export function creditAccount(accountId, amount, description) {
  return request(`/accounts/${accountId}/credit`, {
    method: 'POST',
    body: JSON.stringify({ amount, description }),
  });
}

export function debitAccount(accountId, amount, description) {
  return request(`/accounts/${accountId}/debit`, {
    method: 'POST',
    body: JSON.stringify({ amount, description }),
  });
}

export function deleteAccount(accountId) {
  return request(`/accounts/${accountId}`, {
    method: 'DELETE',
  });
}
