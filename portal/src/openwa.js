// Thin client for the OpenWA backend, reached over localhost. The portal owns
// one root admin key (the bootstrap key on disk); every portal user gets their
// own OpenWA API key so the dashboard can scope them to their own sessions.
const { execSync } = require('child_process');

const BASE = (process.env.BACKEND_URL || 'http://127.0.0.1:2786').replace(/\/+$/, '');
const KEY_FILE = process.env.OPENWA_KEY_FILE || '/app/data/.api-key';

let cachedAdminKey = '';
function adminKey() {
  if (process.env.OPENWA_ADMIN_KEY) return process.env.OPENWA_ADMIN_KEY.trim();
  if (cachedAdminKey) return cachedAdminKey;
  cachedAdminKey = execSync(`docker exec openwa-api cat ${KEY_FILE}`, { encoding: 'utf8', timeout: 5000 }).trim();
  return cachedAdminKey;
}

async function api(path, { method = 'GET', key, body } = {}) {
  const headers = { 'X-API-Key': key || adminKey() };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const res = await fetch(BASE + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = text;
  }
  if (!res.ok) {
    const message = data && typeof data.message === 'string' ? data.message : `OpenWA error ${res.status}`;
    const err = new Error(message);
    err.status = res.status;
    throw err;
  }
  return data;
}

/** Exchange an API key for the dashboard's HttpOnly browser session cookie. */
async function exchangeSessionCookie(key, priorCookie) {
  const headers = { 'X-API-Key': key };
  // Passing the browser's current cookie lets OpenWA revoke the superseded
  // session on login instead of leaving an orphaned row behind.
  if (priorCookie) headers.Cookie = priorCookie;
  const res = await fetch(BASE + '/api/auth/session', { method: 'POST', headers });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    const err = new Error(`OpenWA menolak API key (${res.status}) ${text}`.trim());
    err.status = res.status;
    throw err;
  }
  const cookies = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : [];
  if (cookies.length === 0) {
    const single = res.headers.get('set-cookie');
    if (single) cookies.push(single);
  }
  await res.body?.cancel();
  return cookies;
}

function listSessions(key) {
  return api('/api/sessions', { key });
}

function createSession(name) {
  return api('/api/sessions', { method: 'POST', body: { name } });
}

function deleteSession(sessionId) {
  return api(`/api/sessions/${encodeURIComponent(sessionId)}`, { method: 'DELETE' });
}

function createKey(name, role, allowedSessions) {
  const body = { name, role };
  if (allowedSessions && allowedSessions.length) body.allowedSessions = allowedSessions;
  return api('/api/auth/api-keys', { method: 'POST', body });
}

function updateKey(keyId, patch) {
  return api(`/api/auth/api-keys/${encodeURIComponent(keyId)}`, { method: 'PUT', body: patch });
}

function deleteKey(keyId) {
  return api(`/api/auth/api-keys/${encodeURIComponent(keyId)}`, { method: 'DELETE' });
}

module.exports = {
  adminKey,
  api,
  exchangeSessionCookie,
  listSessions,
  createSession,
  deleteSession,
  createKey,
  updateKey,
  deleteKey,
};
