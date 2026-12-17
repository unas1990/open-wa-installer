require('dotenv').config();
const express = require('express');
const session = require('express-session');
const { createProxyMiddleware } = require('http-proxy-middleware');
const path = require('path');
const auth = require('./auth');
const db = require('./db');
const openwa = require('./openwa');
const accounts = require('./accounts');

const app = express();
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, '..', 'views'));

app.use(
  session({
    secret: process.env.SESSION_SECRET || 'change-me',
    resave: false,
    saveUninitialized: false,
    cookie: { maxAge: 1000 * 60 * 60 * 8 },
  }),
);

app.use((req, res, next) => {
  if (req.session && req.session.userId) {
    const u = db.prepare('SELECT id,username,role FROM users WHERE id=?').get(req.session.userId);
    req.session.user = u || null;
  }
  next();
});

const urlencoded = express.urlencoded({ extended: true });

// Every route below talks to OpenWA over the network; a rejection becomes a
// readable error page instead of an unhandled promise.
const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

app.get('/login', (req, res) => res.render('login', { error: null, needsSetup: !auth.hasUsers() }));

// First run: no account exists yet, so the visitor creates the admin one.
// Nothing is pre-created from .env, and the form disappears once a user exists.
app.post('/setup', urlencoded, (req, res) => {
  if (auth.hasUsers()) return res.redirect('/login');
  const username = (req.body.username || '').trim();
  const password = req.body.password || '';
  const confirm = req.body.confirm || '';
  const fail = error => res.status(400).render('login', { error, needsSetup: true });
  if (!/^[a-zA-Z0-9._-]{3,64}$/.test(username)) {
    return fail('Username 3-64 karakter: huruf, angka, titik, dash, atau underscore');
  }
  if (password.length < 8) return fail('Password minimal 8 karakter');
  if (password !== confirm) return fail('Password tidak cocok');
  auth.createUser(username, password, 'admin');
  const u = auth.getUser(username);
  req.session.userId = u.id;
  req.session.user = { id: u.id, username: u.username, role: u.role };
  res.redirect('/auto-login');
});

app.post('/login', urlencoded, (req, res) => {
  const u = auth.getUser(req.body.username);
  if (!u || !auth.checkPassword(req.body.password, u.password_hash)) {
    return res.render('login', { error: 'Invalid credentials', needsSetup: false });
  }
  req.session.userId = u.id;
  req.session.user = { id: u.id, username: u.username, role: u.role };
  res.redirect('/auto-login');
});
app.post('/logout', (req, res) => {
  req.session.destroy(() => res.redirect('/login'));
});

// Exchange the portal user's own OpenWA key for the dashboard's HttpOnly
// session cookie, then hand the browser to the dashboard.
app.get(
  '/auto-login',
  auth.requireAuth,
  wrap(async (req, res) => {
    let user = auth.getUserById(req.session.user.id);
    user = await accounts.syncUserKey(user);
    const cookies = await openwa.exchangeSessionCookie(user.openwa_key, req.headers.cookie);
    if (cookies.length) res.setHeader('Set-Cookie', cookies);
    res.redirect('/');
  }),
);

// Every portal page lives under /portal so it never shadows a dashboard SPA
// route (/sessions, /chats, ...): reloading those must reach OpenWA, not us.

// change password
app.get('/portal/password', auth.requireAuth, (req, res) =>
  res.render('password', { user: req.session.user, error: null }),
);
app.post('/portal/password', auth.requireAuth, urlencoded, (req, res) => {
  const u = db.prepare('SELECT * FROM users WHERE id=?').get(req.session.userId);
  if (!u || !auth.checkPassword(req.body.old || '', u.password_hash)) {
    return res.render('password', { user: req.session.user, error: 'Password lama salah' });
  }
  if (!req.body.new || req.body.new.length < 6) {
    return res.render('password', { user: req.session.user, error: 'Password baru minimal 6 karakter' });
  }
  auth.updatePassword(req.session.userId, req.body.new);
  res.redirect('/');
});

// ---- admin: portal users ----------------------------------------------------
app.get('/portal/users', auth.requireRole('admin'), (req, res) => {
  res.render('users', { user: req.session.user, users: auth.listUsers(), roles: auth.ROLES, error: req.query.error || null });
});

app.post('/portal/users/create', auth.requireRole('admin'), urlencoded, (req, res) => {
  try {
    auth.createUser(req.body.username, req.body.password, req.body.role);
  } catch (e) {
    return res.redirect('/portal/users?error=' + encodeURIComponent(e.message));
  }
  res.redirect('/portal/users');
});

app.post(
  '/portal/users/:id/role',
  auth.requireRole('admin'),
  urlencoded,
  wrap(async (req, res) => {
    auth.updateUserRole(req.params.id, req.body.role);
    const u = auth.getUserById(req.params.id);
    if (u && u.openwa_key_id) await accounts.syncUserKey(u);
    res.redirect('/portal/users');
  }),
);

app.post('/portal/users/:id/can-create', auth.requireRole('admin'), urlencoded, (req, res) => {
  auth.setCanCreateSessions(req.params.id, req.body.allowed === '1');
  res.redirect('/portal/users');
});

app.post(
  '/portal/users/:id/key/regenerate',
  auth.requireRole('admin'),
  wrap(async (req, res) => {
    const u = auth.getUserById(req.params.id);
    if (u) await accounts.regenerateUserKey(u);
    res.redirect('/portal/users');
  }),
);

app.post(
  '/portal/users/:id/delete',
  auth.requireRole('admin'),
  wrap(async (req, res) => {
    if (String(req.params.id) !== String(req.session.user.id)) {
      const u = auth.getUserById(req.params.id);
      if (u && u.openwa_key_id) {
        try {
          await openwa.deleteKey(u.openwa_key_id);
        } catch (e) {
          if (e.status !== 404) throw e;
        }
      }
      auth.deleteUser(req.params.id);
    }
    res.redirect('/portal/users');
  }),
);

// ---- admin: WhatsApp sessions ----------------------------------------------
app.get(
  '/portal/sessions',
  auth.requireRole('admin'),
  wrap(async (req, res) => {
    const sessions = await openwa.listSessions();
    const users = auth.listUsers();
    const rows = sessions.map(s => ({ ...s, owner: auth.sessionOwner(s.id) }));
    res.render('sessions', { user: req.session.user, sessions: rows, users, error: req.query.error || null });
  }),
);

app.post(
  '/portal/sessions/create',
  auth.requireRole('admin'),
  urlencoded,
  wrap(async (req, res) => {
    const name = (req.body.name || '').trim();
    if (!/^[a-zA-Z0-9-]{3,50}$/.test(name)) {
      return res.redirect('/portal/sessions?error=' + encodeURIComponent('Nama sesi 3-50 karakter: huruf, angka, tanda hubung'));
    }
    const session = await openwa.createSession(name);
    if (req.body.user_id) {
      auth.assignSession(req.body.user_id, session.id);
      const u = auth.getUserById(req.body.user_id);
      if (u) await accounts.syncUserKey(u);
    }
    res.redirect('/portal/sessions');
  }),
);

app.post(
  '/portal/sessions/:id/assign',
  auth.requireRole('admin'),
  urlencoded,
  wrap(async (req, res) => {
    if (!req.body.user_id) {
      auth.unassignSession(req.params.id);
    } else {
      auth.assignSession(req.body.user_id, req.params.id);
    }
    for (const u of auth.listUsers()) {
      if (u.openwa_key_id) await accounts.syncUserKey(u);
    }
    res.redirect('/portal/sessions');
  }),
);

app.post(
  '/portal/sessions/:id/delete',
  auth.requireRole('admin'),
  wrap(async (req, res) => {
    try {
      await openwa.deleteSession(req.params.id);
    } catch (e) {
      if (e.status !== 404) throw e;
    }
    auth.unassignSession(req.params.id);
    res.redirect('/portal/sessions');
  }),
);

// ---- user: my sessions and my key -------------------------------------------
app.get(
  '/portal/my/sessions',
  auth.requireAuth,
  wrap(async (req, res) => {
    let user = auth.getUserById(req.session.user.id);
    user = await accounts.syncUserKey(user);
    const sessions = await openwa.listSessions(user.openwa_key);
    res.render('my-sessions', { user, sessions, error: req.query.error || null });
  }),
);

app.post(
  '/portal/my/sessions/create',
  auth.requireAuth,
  urlencoded,
  wrap(async (req, res) => {
    const user = auth.getUserById(req.session.user.id);
    if (!user.can_create_sessions) return res.status(403).send('Tidak diizinkan membuat sesi');
    const name = (req.body.name || `${user.username}-${Date.now().toString(36)}`).trim();
    try {
      await accounts.createSessionFor(user, name);
    } catch (e) {
      return res.redirect('/portal/my/sessions?error=' + encodeURIComponent(e.message));
    }
    res.redirect('/portal/my/sessions');
  }),
);

app.get(
  '/portal/my/key',
  auth.requireAuth,
  wrap(async (req, res) => {
    let user = auth.getUserById(req.session.user.id);
    user = await accounts.syncUserKey(user);
    res.render('my-key', { user });
  }),
);

app.post(
  '/portal/my/key/regenerate',
  auth.requireAuth,
  wrap(async (req, res) => {
    const user = auth.getUserById(req.session.user.id);
    await accounts.regenerateUserKey(user);
    res.redirect('/portal/my/key');
  }),
);

// show the OpenWA root admin API key (admin only)
app.get('/portal/api-key', auth.requireRole('admin'), (req, res) => {
  let key = '';
  let error = false;
  try {
    key = openwa.adminKey();
  } catch (e) {
    error = true;
  }
  res.render('apikey', { user: req.session.user, key, error });
});

// proxy to OpenWA backend
const backend = process.env.BACKEND_URL || 'http://127.0.0.1:2786';
const proxy = createProxyMiddleware({
  target: backend,
  changeOrigin: true,
  ws: true,
  xfwd: true,
  timeout: 0,
  proxyTimeout: 0,
  logLevel: 'silent',
});

// API integrations: allow direct OpenWA API key (no portal session cookie)
app.use((req, res, next) => {
  if (req.path.startsWith('/api') && (req.headers['x-api-key'] || req.headers.authorization)) {
    return proxy(req, res, next);
  }
  next();
});

app.use('/', auth.requireAuth, proxy);

// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  console.error(err);
  const status = err.status && err.status >= 400 && err.status < 600 ? err.status : 500;
  res.status(status).type('html').send(`<!DOCTYPE html><html><body style="font-family:system-ui;background:#0f172a;color:#e2e8f0;padding:32px">
<h1>Terjadi kesalahan</h1><p>${String(err.message || err).replace(/[<>&]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' })[c])}</p>
<p><a style="color:#38bdf8" href="/portal/users">Kembali</a></p></body></html>`);
});

const port = process.env.PORT || 2785;
const server = app.listen(port, () => console.log('OpenWA portal listening on', port));
server.on('upgrade', (req, socket, head) => {
  proxy.upgrade(req, socket, head);
});
