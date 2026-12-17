// Per-user OpenWA credentials: one API key per portal user, scoped to the
// WhatsApp sessions the user owns. The portal's root admin key stays on the
// server and is only used by this module.
const auth = require('./auth');
const openwa = require('./openwa');

// OpenWA treats an empty allowedSessions as "every session". A user who owns no
// session yet must therefore be scoped to an id that can never exist, not to [].
const NO_SESSIONS = '00000000-0000-0000-0000-000000000000';
const KEY_ROLE = { admin: 'admin', operator: 'operator', viewer: 'viewer' };

function desiredScope(user) {
  if (user.role === 'admin') return null;
  const ids = auth.assignedSessionIds(user.id);
  return ids.length ? ids : [NO_SESSIONS];
}

function sameList(a, b) {
  const x = [...(a || [])].sort();
  const y = [...(b || [])].sort();
  return x.length === y.length && x.every((v, i) => v === y[i]);
}

async function createKeyFor(user) {
  const created = await openwa.createKey(`portal:${user.username}`, KEY_ROLE[user.role] || 'viewer', desiredScope(user));
  auth.saveUserKey(user.id, created.id, created.apiKey);
  return auth.getUserById(user.id);
}

/**
 * Make the user's OpenWA key match their portal role and assigned sessions.
 * Creates the key on first use, recreates it if it was deleted in OpenWA.
 */
async function syncUserKey(user) {
  if (!user.openwa_key_id || !user.openwa_key) return createKeyFor(user);
  let key;
  try {
    key = await openwa.api(`/api/auth/api-keys/${encodeURIComponent(user.openwa_key_id)}`);
  } catch (err) {
    if (err.status === 404) return createKeyFor(user);
    throw err;
  }
  const scope = desiredScope(user);
  const patch = {};
  const role = KEY_ROLE[user.role] || 'viewer';
  if (key.role !== role) patch.role = role;
  if (scope === null) {
    if ((key.allowedSessions || []).length) patch.allowedSessions = [];
  } else if (!sameList(key.allowedSessions, scope)) {
    patch.allowedSessions = scope;
  }
  if (Object.keys(patch).length) await openwa.updateKey(user.openwa_key_id, patch);
  return user;
}

/** Throw away a user's key and mint a new one (the old one stops working at once). */
async function regenerateUserKey(user) {
  if (user.openwa_key_id) {
    try {
      await openwa.deleteKey(user.openwa_key_id);
    } catch (err) {
      if (err.status !== 404) throw err;
    }
  }
  auth.clearUserKey(user.id);
  return createKeyFor(auth.getUserById(user.id));
}

/** OpenWA accepts 3-50 chars, letters/digits/hyphen only. */
function sessionName(user, requested) {
  const clean = (requested || '').trim();
  if (clean) {
    if (!/^[a-zA-Z0-9-]{3,50}$/.test(clean)) {
      const err = new Error('Nama sesi harus 3-50 karakter: huruf, angka, dan tanda hubung saja');
      err.status = 400;
      throw err;
    }
    return clean;
  }
  const base = user.username.replace(/[^a-zA-Z0-9-]/g, '-').slice(0, 30) || 'user';
  return `${base}-${Date.now().toString(36)}`.slice(0, 50);
}

/** Create a WhatsApp session with the root key and give it to the user. */
async function createSessionFor(user, name) {
  await syncUserKey(user);
  const session = await openwa.createSession(sessionName(user, name));
  auth.assignSession(user.id, session.id);
  await syncUserKey(auth.getUserById(user.id));
  return session;
}

/** Drop a session assignment (the OpenWA session itself is left running). */
async function unassignSession(userId, sessionId) {
  auth.unassignSession(sessionId);
  const user = auth.getUserById(userId);
  if (user) await syncUserKey(user);
}

module.exports = {
  NO_SESSIONS,
  sessionName,
  syncUserKey,
  regenerateUserKey,
  createSessionFor,
  unassignSession,
};
