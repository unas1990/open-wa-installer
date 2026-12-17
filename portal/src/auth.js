const bcrypt = require('bcryptjs');
const db = require('./db');
const ROLES = ['admin', 'operator', 'viewer'];
const RANK = { viewer: 1, operator: 2, admin: 3 };
function hashPassword(p) {
  return bcrypt.hashSync(p, 10);
}
function checkPassword(p, h) {
  return bcrypt.compareSync(p, h);
}
function getUser(username) {
  return db.prepare('SELECT * FROM users WHERE username=?').get(username);
}
function getUserById(id) {
  return db.prepare('SELECT * FROM users WHERE id=?').get(id);
}
function createUser(username, password, role = 'viewer') {
  if (!ROLES.includes(role)) throw new Error('bad role');
  return db
    .prepare('INSERT INTO users (username,password_hash,role) VALUES (?,?,?)')
    .run(username, hashPassword(password), role);
}
function updateUserRole(id, role) {
  if (!ROLES.includes(role)) throw new Error('bad role');
  db.prepare('UPDATE users SET role=? WHERE id=?').run(role, id);
}
function updatePassword(id, password) {
  db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(hashPassword(password), id);
}
function deleteUser(id) {
  db.prepare('DELETE FROM user_sessions WHERE user_id=?').run(id);
  db.prepare('DELETE FROM users WHERE id=?').run(id);
}
function listUsers() {
  return db
    .prepare(
      `SELECT u.id,u.username,u.role,u.created_at,u.openwa_key_id,u.openwa_key,u.can_create_sessions,
              (SELECT COUNT(*) FROM user_sessions s WHERE s.user_id=u.id) AS session_count
         FROM users u ORDER BY u.id`,
    )
    .all();
}
function ensureAdmin() {
  const count = db.prepare('SELECT COUNT(*) c FROM users').get().c;
  if (count === 0) {
    const u = process.env.ADMIN_USER || 'admin';
    const p = process.env.ADMIN_PASS || 'change-me';
    createUser(u, p, 'admin');
    console.log('Created default portal admin:', u);
  }
}
function requireAuth(req, res, next) {
  if (!req.session || !req.session.user) return res.redirect('/login');
  next();
}
function requireRole(min) {
  return (req, res, next) => {
    if (!req.session || !req.session.user) return res.redirect('/login');
    if (RANK[req.session.user.role] < RANK[min]) return res.status(403).send('Forbidden');
    next();
  };
}

// ---- per-user OpenWA credential bookkeeping ---------------------------------

function saveUserKey(userId, keyId, rawKey) {
  db.prepare('UPDATE users SET openwa_key_id=?, openwa_key=? WHERE id=?').run(keyId, rawKey, userId);
}
function clearUserKey(userId) {
  db.prepare('UPDATE users SET openwa_key_id=NULL, openwa_key=NULL WHERE id=?').run(userId);
}
function setCanCreateSessions(userId, allowed) {
  db.prepare('UPDATE users SET can_create_sessions=? WHERE id=?').run(allowed ? 1 : 0, userId);
}
function assignedSessionIds(userId) {
  return db
    .prepare('SELECT session_id FROM user_sessions WHERE user_id=? ORDER BY id')
    .all(userId)
    .map(r => r.session_id);
}
function sessionOwner(sessionId) {
  return db
    .prepare('SELECT u.id,u.username FROM user_sessions s JOIN users u ON u.id=s.user_id WHERE s.session_id=?')
    .get(sessionId);
}
function assignSession(userId, sessionId) {
  db.prepare('DELETE FROM user_sessions WHERE session_id=?').run(sessionId);
  db.prepare('INSERT INTO user_sessions (user_id,session_id) VALUES (?,?)').run(userId, sessionId);
}
function unassignSession(sessionId) {
  db.prepare('DELETE FROM user_sessions WHERE session_id=?').run(sessionId);
}

module.exports = {
  ROLES,
  hashPassword,
  checkPassword,
  getUser,
  getUserById,
  createUser,
  updateUserRole,
  updatePassword,
  deleteUser,
  listUsers,
  ensureAdmin,
  requireAuth,
  requireRole,
  saveUserKey,
  clearUserKey,
  setCanCreateSessions,
  assignedSessionIds,
  sessionOwner,
  assignSession,
  unassignSession,
};
