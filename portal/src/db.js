const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs');
const dbPath = process.env.DB_PATH || './data/portal.db';
const dir = path.dirname(dbPath);
if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
const db = new Database(dbPath);
db.pragma('journal_mode = WAL');
db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT UNIQUE NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'viewer',
  created_at TEXT DEFAULT (datetime('now'))
);
`);

// Older installs predate per-user OpenWA credentials and session ownership.
// Add the columns in place so upgrades keep their users.
const columns = new Set(db.prepare('PRAGMA table_info(users)').all().map(c => c.name));
const addColumn = (name, ddl) => {
  if (!columns.has(name)) db.exec(`ALTER TABLE users ADD COLUMN ${ddl}`);
};
addColumn('openwa_key_id', 'openwa_key_id TEXT');
addColumn('openwa_key', 'openwa_key TEXT');
addColumn('can_create_sessions', 'can_create_sessions INTEGER NOT NULL DEFAULT 1');

// One row per WhatsApp session owned by a portal user. session_id is the
// OpenWA session UUID, so a session belongs to at most one user.
db.exec(`
CREATE TABLE IF NOT EXISTS user_sessions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  session_id TEXT NOT NULL UNIQUE,
  created_at TEXT DEFAULT (datetime('now'))
);
`);
db.exec(`CREATE INDEX IF NOT EXISTS IDX_user_sessions_user ON user_sessions(user_id)`);

module.exports = db;
