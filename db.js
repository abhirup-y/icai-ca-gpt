// SQLite store using node:sqlite (built into Node). Single file: data/app.db
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');

const APP_DIR = __dirname;
const DB_FILE = process.env.DB_FILE || path.join(APP_DIR, 'data', 'app.db');
const DATA_DIR = path.dirname(DB_FILE);
const CRED_FILE = process.env.CRED_FILE || path.join(APP_DIR, 'credentials.json');
fs.mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });

const db = new DatabaseSync(DB_FILE);
// busy_timeout: under many parallel chats, a write waits up to 5 s for the lock instead of failing at once.
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  username TEXT UNIQUE NOT NULL,
  name TEXT NOT NULL,
  email TEXT UNIQUE,
  email_verified INTEGER NOT NULL DEFAULT 0,
  pw_hash TEXT NOT NULL,
  pw_salt TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user',
  active INTEGER NOT NULL DEFAULT 1,
  must_change INTEGER NOT NULL DEFAULT 0,
  extra TEXT NOT NULL DEFAULT '{}',
  created INTEGER NOT NULL,
  last_login INTEGER
);
CREATE TABLE IF NOT EXISTS groups (
  id INTEGER PRIMARY KEY,
  name TEXT UNIQUE NOT NULL
);
CREATE TABLE IF NOT EXISTS user_groups (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  group_id INTEGER NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  PRIMARY KEY (user_id, group_id)
);
CREATE TABLE IF NOT EXISTS audit (
  id INTEGER PRIMARY KEY,
  ts INTEGER NOT NULL,
  actor TEXT,
  action TEXT NOT NULL,
  target TEXT,
  detail TEXT
);
CREATE TABLE IF NOT EXISTS sessions (
  sid TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created INTEGER NOT NULL,
  expires INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  ip TEXT,
  agent TEXT
);
CREATE TABLE IF NOT EXISTS usage_events (
  id INTEGER PRIMARY KEY,
  ts INTEGER NOT NULL,
  user_id INTEGER,
  username TEXT,
  kind TEXT NOT NULL,
  model TEXT,
  prompt_tokens INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0,
  latency_ms INTEGER NOT NULL DEFAULT 0,
  ttft_ms INTEGER,
  status TEXT NOT NULL DEFAULT 'ok',
  kb_used INTEGER NOT NULL DEFAULT 0,
  ocr_used INTEGER NOT NULL DEFAULT 0,
  detail TEXT
);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated INTEGER NOT NULL,
  updated_by TEXT
);
CREATE TABLE IF NOT EXISTS chats (
  id TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  created INTEGER NOT NULL,
  updated INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
  id INTEGER PRIMARY KEY,
  chat_id TEXT NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  content TEXT NOT NULL,
  attachment TEXT,
  ts INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS kb_docs (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  scope TEXT NOT NULL DEFAULT 'user',
  owner_id INTEGER,
  added INTEGER NOT NULL,
  added_by TEXT,
  chunks INTEGER NOT NULL DEFAULT 0,
  ocr INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS kb_chunks (
  id INTEGER PRIMARY KEY,
  doc_id TEXT NOT NULL REFERENCES kb_docs(id) ON DELETE CASCADE,
  idx INTEGER NOT NULL,
  text TEXT NOT NULL,
  vec TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS otp_codes (
  id INTEGER PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  pending_hash TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  purpose TEXT NOT NULL DEFAULT 'login',
  created INTEGER NOT NULL,
  expires INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  used INTEGER NOT NULL DEFAULT 0,
  ip TEXT
);
CREATE TABLE IF NOT EXISTS reset_tokens (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created INTEGER NOT NULL,
  expires INTEGER NOT NULL,
  used INTEGER NOT NULL DEFAULT 0,
  ip TEXT
);
CREATE INDEX IF NOT EXISTS idx_otp_pending ON otp_codes(pending_hash);
CREATE INDEX IF NOT EXISTS idx_chats_user ON chats(user_id, updated);
CREATE INDEX IF NOT EXISTS idx_messages_chat ON messages(chat_id, id);
CREATE INDEX IF NOT EXISTS idx_kb_scope ON kb_docs(scope, owner_id);
CREATE INDEX IF NOT EXISTS idx_kb_chunks_doc ON kb_chunks(doc_id);
CREATE INDEX IF NOT EXISTS idx_usage_ts ON usage_events(ts);
CREATE INDEX IF NOT EXISTS idx_usage_user ON usage_events(user_id, ts);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit(ts);
`);

// Add columns introduced after the first release.
function addColumn(table, name, decl) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map(c => c.name);
  if (!cols.includes(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${decl}`);
}
addColumn('users', 'employee_id', 'TEXT');
addColumn('users', 'deleted_at', 'INTEGER');
addColumn('users', 'last_active', 'INTEGER');
addColumn('users', 'quota_daily_messages', 'INTEGER');
addColumn('users', 'quota_monthly_tokens', 'INTEGER');
addColumn('users', 'perms', "TEXT NOT NULL DEFAULT '{}'");
addColumn('groups', 'description', 'TEXT');
addColumn('groups', 'created', 'INTEGER');
addColumn('users', 'mrn', 'TEXT');
// RAG v2: page and section for citations, and the embedding model each chunk was made with.
addColumn('kb_chunks', 'page', 'INTEGER');
addColumn('kb_chunks', 'section', 'TEXT');
addColumn('kb_chunks', 'model', 'TEXT');
addColumn('kb_docs', 'embed_model', 'TEXT');
addColumn('users', 'signup_pending', 'INTEGER NOT NULL DEFAULT 0');
// Google account id for users who sign in with Google. Null for password-only accounts.
addColumn('users', 'google_sub', 'TEXT');
// 1 while an account has no password the person chose, which is the case after a Google sign-up.
addColumn('users', 'pw_unset', 'INTEGER NOT NULL DEFAULT 0');
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_mrn ON users(mrn) WHERE mrn IS NOT NULL');

const S = {};
const prep = (name, sql) => { S[name] = db.prepare(sql); };
const LIVE = 'deleted_at IS NULL';
prep('byLogin', `SELECT * FROM users WHERE (username = ? OR email = ?) AND ${LIVE}`);
prep('byId', `SELECT * FROM users WHERE id = ? AND ${LIVE}`);
prep('usernameExists', 'SELECT 1 AS x FROM users WHERE username = ?');
prep('emailTaken', `SELECT id FROM users WHERE email = ? AND id != ? AND ${LIVE}`);
prep('insertUser', 'INSERT INTO users (username, name, email, employee_id, pw_hash, pw_salt, role, active, must_change, extra, perms, created) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)');
prep('allUsers', `SELECT id, username, name, email, employee_id, mrn, signup_pending, role, active, must_change, extra, perms, quota_daily_messages, quota_monthly_tokens, created, last_login, last_active FROM users WHERE ${LIVE} ORDER BY id`);
prep('allUG', 'SELECT ug.user_id AS uid, g.name AS name FROM user_groups ug JOIN groups g ON g.id = ug.group_id ORDER BY g.name');
prep('userGroups', 'SELECT g.name FROM user_groups ug JOIN groups g ON g.id = ug.group_id WHERE ug.user_id = ? ORDER BY g.name');
prep('countUsers', 'SELECT COUNT(*) AS n FROM users');
prep('countActiveAdmins', `SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1 AND id != ? AND ${LIVE}`);
prep('touchLogin', 'UPDATE users SET last_login = ?, last_active = ? WHERE id = ?');
prep('touchActive', 'UPDATE users SET last_active = ? WHERE id = ?');
prep('setPw', 'UPDATE users SET pw_hash = ?, pw_salt = ?, must_change = ? WHERE id = ?');
prep('softDelete', 'UPDATE users SET deleted_at = ?, active = 0 WHERE id = ?');
prep('insertGroup', 'INSERT OR IGNORE INTO groups (name, description, created) VALUES (?, ?, ?)');
prep('groupId', 'SELECT id FROM groups WHERE name = ?');
prep('clearUG', 'DELETE FROM user_groups WHERE user_id = ?');
prep('addUG', 'INSERT OR IGNORE INTO user_groups (user_id, group_id) VALUES (?, ?)');
prep('listGroups', `SELECT g.id, g.name, g.description, g.created, COUNT(u.id) AS members
  FROM groups g LEFT JOIN user_groups ug ON ug.group_id = g.id
  LEFT JOIN users u ON u.id = ug.user_id AND u.deleted_at IS NULL
  GROUP BY g.id ORDER BY g.name`);
prep('deleteGroup', 'DELETE FROM groups WHERE id = ?');
prep('audit', 'INSERT INTO audit (ts, actor, action, target, detail) VALUES (?, ?, ?, ?, ?)');
prep('listAudit', 'SELECT ts, actor, action, target, detail FROM audit ORDER BY id DESC LIMIT ?');
// Sessions
prep('putSession', 'INSERT OR REPLACE INTO sessions (sid, user_id, created, expires, last_seen, ip, agent) VALUES (?, ?, ?, ?, ?, ?, ?)');
prep('getSession', 'SELECT * FROM sessions WHERE sid = ?');
prep('seenSession', 'UPDATE sessions SET last_seen = ? WHERE sid = ?');
prep('dropSession', 'DELETE FROM sessions WHERE sid = ?');
prep('dropUserSessions', 'DELETE FROM sessions WHERE user_id = ?');
prep('purgeSessions', 'DELETE FROM sessions WHERE expires < ?');
prep('countSessions', 'SELECT COUNT(*) AS n FROM sessions WHERE expires > ?');
prep('countSessionUsers', 'SELECT COUNT(DISTINCT user_id) AS n FROM sessions WHERE expires > ?');
prep('userSessions', 'SELECT sid, created, last_seen, expires, ip, agent FROM sessions WHERE user_id = ? AND expires > ? ORDER BY last_seen DESC');
// Usage
prep('addUsage', 'INSERT INTO usage_events (ts, user_id, username, kind, model, prompt_tokens, completion_tokens, latency_ms, ttft_ms, status, kb_used, ocr_used, detail) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
prep('usageSince', `SELECT COUNT(*) AS requests,
    COALESCE(SUM(prompt_tokens), 0) AS prompt_tokens,
    COALESCE(SUM(completion_tokens), 0) AS completion_tokens,
    COALESCE(SUM(CASE WHEN status != 'ok' THEN 1 ELSE 0 END), 0) AS failed,
    COALESCE(SUM(kb_used), 0) AS kb_used,
    COALESCE(SUM(ocr_used), 0) AS ocr_used,
    COUNT(DISTINCT user_id) AS users
  FROM usage_events WHERE ts >= ? AND kind = 'chat'`);
prep('usageKindSince', "SELECT COUNT(*) AS n FROM usage_events WHERE ts >= ? AND kind = ?");
prep('latencySince', "SELECT latency_ms FROM usage_events WHERE ts >= ? AND kind = 'chat' AND status = 'ok' ORDER BY latency_ms");
prep('userDailyCount', "SELECT COUNT(*) AS n FROM usage_events WHERE user_id = ? AND kind = 'chat' AND ts >= ?");
prep('userMonthlyTokens', "SELECT COALESCE(SUM(prompt_tokens + completion_tokens), 0) AS n FROM usage_events WHERE user_id = ? AND kind = 'chat' AND ts >= ?");
prep('topUsers', `SELECT u.id, u.name, u.username, COUNT(e.id) AS requests,
    COALESCE(SUM(e.prompt_tokens + e.completion_tokens), 0) AS tokens
  FROM usage_events e JOIN users u ON u.id = e.user_id
  WHERE e.ts >= ? AND e.kind = 'chat' GROUP BY u.id ORDER BY requests DESC LIMIT ?`);
prep('usageByDay', `SELECT CAST(ts / 86400000 AS INTEGER) AS day, COUNT(*) AS requests,
    COALESCE(SUM(prompt_tokens + completion_tokens), 0) AS tokens
  FROM usage_events WHERE ts >= ? AND kind = 'chat' GROUP BY day ORDER BY day`);
// Chats (always scoped to the owning user)
prep('newChat', 'INSERT INTO chats (id, user_id, title, created, updated) VALUES (?, ?, ?, ?, ?)');
prep('chatOwned', 'SELECT * FROM chats WHERE id = ? AND user_id = ?');
prep('listChats', 'SELECT id, title, created, updated FROM chats WHERE user_id = ? ORDER BY updated DESC LIMIT ?');
prep('touchChat', 'UPDATE chats SET updated = ? WHERE id = ?');
prep('renameChat', 'UPDATE chats SET title = ?, updated = ? WHERE id = ? AND user_id = ?');
prep('deleteChat', 'DELETE FROM chats WHERE id = ? AND user_id = ?');
prep('deleteUserChats', 'DELETE FROM chats WHERE user_id = ?');
prep('addMessage', 'INSERT INTO messages (chat_id, role, content, attachment, ts) VALUES (?, ?, ?, ?, ?)');
prep('chatMessages', 'SELECT role, content, attachment, ts FROM messages WHERE chat_id = ? ORDER BY id');
prep('chatTail', 'SELECT role, content FROM messages WHERE chat_id = ? ORDER BY id DESC LIMIT ?');
prep('countChats', 'SELECT COUNT(*) AS n FROM chats');
prep('countMessages', 'SELECT COUNT(*) AS n FROM messages');
// Knowledge base
prep('kbInsertDoc', 'INSERT INTO kb_docs (id, name, scope, owner_id, added, added_by, chunks, ocr, embed_model) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)');
prep('kbInsertChunk', 'INSERT INTO kb_chunks (doc_id, idx, text, vec, page, section, model) VALUES (?, ?, ?, ?, ?, ?, ?)');
prep('kbAllDocs', 'SELECT * FROM kb_docs ORDER BY added DESC');
prep('kbDoc', 'SELECT * FROM kb_docs WHERE id = ?');
prep('kbChunks', 'SELECT doc_id, idx, text, vec, page, section FROM kb_chunks ORDER BY doc_id, idx');
prep('kbChunksOfDoc', 'SELECT text FROM kb_chunks WHERE doc_id = ? ORDER BY idx');
prep('kbDeleteChunks', 'DELETE FROM kb_chunks WHERE doc_id = ?');
prep('kbSetDocChunks', 'UPDATE kb_docs SET chunks = ?, embed_model = ? WHERE id = ?');
prep('kbDeleteDoc', 'DELETE FROM kb_docs WHERE id = ?');
prep('kbCount', 'SELECT COUNT(*) AS docs, COALESCE(SUM(chunks), 0) AS chunks FROM kb_docs WHERE scope = ?');
// One-time codes and password reset links
prep('otpInsert', 'INSERT INTO otp_codes (user_id, pending_hash, code_hash, purpose, created, expires, ip) VALUES (?, ?, ?, ?, ?, ?, ?)');
prep('otpByPending', 'SELECT * FROM otp_codes WHERE pending_hash = ?');
prep('otpAttempt', 'UPDATE otp_codes SET attempts = attempts + 1 WHERE id = ?');
prep('otpUse', 'UPDATE otp_codes SET used = 1 WHERE id = ?');
prep('otpPurge', 'DELETE FROM otp_codes WHERE expires < ?');
prep('otpRecent', "SELECT created FROM otp_codes WHERE user_id = ? AND purpose = ? ORDER BY id DESC LIMIT 1");
prep('resetInsert', 'INSERT INTO reset_tokens (token_hash, user_id, created, expires, ip) VALUES (?, ?, ?, ?, ?)');
prep('resetByHash', 'SELECT * FROM reset_tokens WHERE token_hash = ?');
prep('resetUse', 'UPDATE reset_tokens SET used = 1 WHERE token_hash = ?');
prep('resetPurge', 'DELETE FROM reset_tokens WHERE expires < ?');
// Settings
prep('getSetting', 'SELECT value FROM settings WHERE key = ?');
prep('putSetting', 'INSERT OR REPLACE INTO settings (key, value, updated, updated_by) VALUES (?, ?, ?, ?)');

const now = () => Date.now();
const newSalt = () => crypto.randomBytes(16).toString('hex');
const hashPw = (pw, salt) => crypto.scryptSync(String(pw), salt, 64).toString('hex');
const tempPassword = () => crypto.randomBytes(9).toString('base64url');
const safeJson = s => { try { return JSON.parse(s); } catch { return {}; } };

function verifyPw(user, pw) {
  if (!user || !pw) return false;
  const a = Buffer.from(hashPw(pw, user.pw_salt), 'hex');
  const b = Buffer.from(user.pw_hash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function bootstrap() {
  if (S.countUsers.get().n > 0) return;
  if (fs.existsSync(CRED_FILE)) {
    const c = JSON.parse(fs.readFileSync(CRED_FILE, 'utf8'));
    S.insertUser.run(c.user || 'admin', 'Administrator', null, null, c.hash, c.salt, 'admin', 0, '{}', '{}', now());
    console.log('Migrated existing admin login into app.db');
    return;
  }
  const pw = tempPassword();
  const salt = newSalt();
  S.insertUser.run('admin', 'Administrator', null, null, hashPw(pw, salt), salt, 'admin', 1, '{}', '{}', now());
  fs.writeFileSync(path.join(DATA_DIR, 'INITIAL_PASSWORD.txt'),
    `ICAI CA GPT admin\nuser: admin\npassword: ${pw}\n\nLogin, change it, then delete this file.\n`, { mode: 0o600 });
  console.log('Created admin; password written to INITIAL_PASSWORD.txt');
}

prep('byGoogleSub', 'SELECT * FROM users WHERE google_sub = ?');
prep('setGoogleSub', 'UPDATE users SET google_sub = ?, email_verified = 1 WHERE id = ?');
const findLogin = v => S.byLogin.get(v, v);
const userByGoogleSub = sub => S.byGoogleSub.get(sub);
const linkGoogle = (id, sub) => S.setGoogleSub.run(sub, id);
const setPwUnset = (id, v) => db.prepare('UPDATE users SET pw_unset = ? WHERE id = ?').run(v ? 1 : 0, id);
// Counts one person's recent actions, used to hold each account to its own daily share.
const countAuditSince = (actor, action, since) =>
  db.prepare('SELECT COUNT(*) AS n FROM audit WHERE actor = ? AND action = ? AND ts > ?').get(actor, action, since).n;
const getUserById = id => S.byId.get(id);
const emailTaken = (email, id) => !!S.emailTaken.get(email, id);

// Soft-deleted accounts keep their row (for history) but must not block new accounts.
// Their email and username are moved aside so the unique columns are free again.
const freeDeletedEmail = db.prepare('UPDATE users SET email = NULL WHERE email = ? AND deleted_at IS NOT NULL');
const freeDeletedUsername = db.prepare('UPDATE users SET username = username || \'~\' || id WHERE username = ? AND deleted_at IS NOT NULL');

function makeUsername(given, email, name) {
  if (given) {
    const g = String(given).trim().toLowerCase();
    if (!/^[a-z0-9._-]{3,30}$/.test(g)) throw new Error('Username must be 3-30 characters: a-z, 0-9, . _ -');
    freeDeletedUsername.run(g);
    if (S.usernameExists.get(g)) throw new Error('Username already exists');
    return g;
  }
  const base = (email ? email.split('@')[0] : String(name)).toLowerCase().replace(/[^a-z0-9._-]/g, '').slice(0, 28) || 'user';
  let u = base, i = 1;
  freeDeletedUsername.run(u);
  while (S.usernameExists.get(u)) { u = base + (++i); freeDeletedUsername.run(u); }
  return u;
}

function setGroups(uid, names) {
  S.clearUG.run(uid);
  for (const n of new Set((names || []).map(s => String(s).trim()).filter(Boolean))) {
    S.insertGroup.run(n, null, now());
    S.addUG.run(uid, S.groupId.get(n).id);
  }
}

function createUser(opts) {
  const { name, username, employeeId, role = 'user', groups = [], extra = {}, perms = {} } = opts;
  const givenPw = opts.password;
  if (opts.mrn && mrnTaken(String(opts.mrn).trim().toUpperCase())) throw new Error('This MRN is already registered');
  let email = opts.email;
  email = email ? String(email).trim().toLowerCase() : null;
  if (email) freeDeletedEmail.run(email);
  if (email && findLogin(email)) throw new Error('Email already exists');
  const uname = makeUsername(username, email, name);
  const temp = !givenPw;
  const pw = givenPw || tempPassword();
  const salt = newSalt();
  const info = S.insertUser.run(uname, name, email, employeeId || null, hashPw(pw, salt), salt, role, temp ? 1 : 0, JSON.stringify(extra), JSON.stringify(perms), now());
  const id = Number(info.lastInsertRowid);
  if (opts.mrn) db.prepare('UPDATE users SET mrn = ? WHERE id = ?').run(String(opts.mrn).trim().toUpperCase(), id);
  if (opts.pending) db.prepare('UPDATE users SET signup_pending = 1, active = 0 WHERE id = ?').run(id);
  setGroups(id, groups);
  return { id, username: uname, tempPassword: temp ? pw : null };
}

function listUsers() {
  const gm = new Map();
  for (const r of S.allUG.all()) {
    if (!gm.has(r.uid)) gm.set(r.uid, []);
    gm.get(r.uid).push(r.name);
  }
  return S.allUsers.all().map(u => ({ ...u, extra: safeJson(u.extra), perms: safeJson(u.perms), groups: gm.get(u.id) || [] }));
}

function updateUser(id, patch) {
  const sets = [], vals = [];
  for (const k of ['name', 'email', 'role', 'active', 'employee_id', 'quota_daily_messages', 'quota_monthly_tokens']) {
    if (patch[k] !== undefined) { sets.push(`${k} = ?`); vals.push(patch[k]); }
  }
  if (patch.perms !== undefined) { sets.push('perms = ?'); vals.push(JSON.stringify(patch.perms)); }
  if (!sets.length) return;
  db.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).run(...vals, id);
}

function softDeleteUser(id) {
  S.softDelete.run(now(), id);
  S.dropUserSessions.run(id);
}

function resetPassword(id) {
  const pw = tempPassword();
  const salt = newSalt();
  S.setPw.run(hashPw(pw, salt), salt, 1, id);
  return pw;
}

function changePassword(id, pw) {
  const salt = newSalt();
  S.setPw.run(hashPw(pw, salt), salt, 0, id);
}

const userGroupNames = id => S.userGroups.all(id).map(r => r.name);
const touchLogin = id => S.touchLogin.run(now(), now(), id);
const touchActive = id => S.touchActive.run(now(), id);
const countActiveAdmins = excludeId => S.countActiveAdmins.get(excludeId).n;

function createGroup(name, description) {
  const r = S.insertGroup.run(name, description || null, now());
  if (r.changes === 0) throw new Error('Group already exists');
}
const deleteGroup = id => S.deleteGroup.run(id);
const listGroups = () => S.listGroups.all();

const audit = (actor, action, target, detail) =>
  S.audit.run(now(), String(actor || ''), action, String(target || ''), String(detail || ''));
const listAudit = limit => S.listAudit.all(limit);

// ---- Sessions (stored so restarts keep logins and admins can revoke) ----
const putSession = (sid, uid, expires, ip, agent) => S.putSession.run(sid, uid, now(), expires, now(), ip || '', (agent || '').slice(0, 200));
const readSession = sid => S.getSession.get(sid);
const seenSession = sid => S.seenSession.run(now(), sid);
const dropSession = sid => S.dropSession.run(sid);
const dropUserSessions = uid => S.dropUserSessions.run(uid);
const purgeSessions = () => S.purgeSessions.run(now());
const countSessions = () => S.countSessions.get(now()).n;
const countSessionUsers = () => S.countSessionUsers.get(now()).n;
const userSessions = uid => S.userSessions.all(uid, now());

// ---- Usage ----
function addUsage(e) {
  S.addUsage.run(now(), e.userId || null, e.username || null, e.kind, e.model || null,
    e.promptTokens || 0, e.completionTokens || 0, e.latencyMs || 0, e.ttftMs ?? null,
    e.status || 'ok', e.kbUsed ? 1 : 0, e.ocrUsed ? 1 : 0, e.detail || null);
}
const usageSince = ts => S.usageSince.get(ts);
const usageKindSince = (ts, kind) => S.usageKindSince.get(ts, kind).n;
const topUsers = (ts, limit) => S.topUsers.all(ts, limit);
const usageByDay = ts => S.usageByDay.all(ts);
const userDailyCount = (uid, ts) => S.userDailyCount.get(uid, ts).n;
const userMonthlyTokens = (uid, ts) => S.userMonthlyTokens.get(uid, ts).n;

function latencyStats(ts) {
  const rows = S.latencySince.all(ts).map(r => r.latency_ms);
  if (!rows.length) return { count: 0, avg: 0, p50: 0, p95: 0, p99: 0 };
  const at = p => rows[Math.min(rows.length - 1, Math.floor(p * rows.length))];
  return {
    count: rows.length,
    avg: Math.round(rows.reduce((a, b) => a + b, 0) / rows.length),
    p50: at(0.5), p95: at(0.95), p99: at(0.99),
  };
}

// ---- Settings ----
// ---- Chats ----
function createChat(userId, title) {
  const id = 'c' + crypto.randomBytes(9).toString('hex');
  S.newChat.run(id, userId, String(title || 'New chat').slice(0, 120), now(), now());
  return id;
}
const ownedChat = (id, userId) => S.chatOwned.get(id, userId);
const listChats = (userId, limit = 200) => S.listChats.all(userId, limit);
const chatMessages = id => S.chatMessages.all(id);
const chatTail = (id, limit = 20) => S.chatTail.all(id, limit).reverse();
const renameChat = (id, userId, title) => S.renameChat.run(String(title).slice(0, 120), now(), id, userId);
const deleteChat = (id, userId) => S.deleteChat.run(id, userId).changes;
const deleteUserChats = userId => S.deleteUserChats.run(userId).changes;
// A chat can be deleted while its answer is still streaming. In that case the answer has nowhere
// to go, so it is dropped instead of crashing the request with a foreign-key error.
function addMessage(chatId, role, content, attachment) {
  const exists = db.prepare('SELECT 1 FROM chats WHERE id = ?').get(chatId);
  if (!exists) return false;
  S.addMessage.run(chatId, role, String(content), attachment || null, now());
  S.touchChat.run(now(), chatId);
  return true;
}
const countChats = () => S.countChats.get().n;
const countMessages = () => S.countMessages.get().n;

// ---- Knowledge base ----
function kbAddDoc(doc, chunks) {
  S.kbInsertDoc.run(doc.id, doc.name, doc.scope, doc.ownerId || null, now(), doc.addedBy || '', chunks.length, doc.ocr ? 1 : 0, doc.embedModel || null);
  for (let i = 0; i < chunks.length; i++) {
    S.kbInsertChunk.run(doc.id, i, chunks[i].t, JSON.stringify(chunks[i].v), chunks[i].page ?? null, chunks[i].section ?? null, doc.embedModel || null);
  }
}
const kbAllDocs = () => S.kbAllDocs.all();
const kbGetDoc = id => S.kbDoc.get(id);
const kbAllChunks = () => S.kbChunks.all();
const kbChunksOfDoc = id => S.kbChunksOfDoc.all(id);
// Swaps a document's chunks for a rebuilt set in one transaction.
function kbReplaceChunks(docId, chunks, embedModel) {
  db.exec('BEGIN');
  try {
    S.kbDeleteChunks.run(docId);
    for (let i = 0; i < chunks.length; i++) {
      S.kbInsertChunk.run(docId, i, chunks[i].t, JSON.stringify(chunks[i].v), chunks[i].page ?? null, chunks[i].section ?? null, embedModel);
    }
    S.kbSetDocChunks.run(chunks.length, embedModel, docId);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
}
const kbDeleteDoc = id => S.kbDeleteDoc.run(id).changes;
const kbCount = scope => S.kbCount.get(scope);

// ---- One-time codes ----
const sha = v => crypto.createHash('sha256').update(String(v)).digest('hex');

function createOtp(userId, purpose, ttlMs, ip) {
  const code = String(crypto.randomInt(0, 1000000)).padStart(6, '0');
  const pending = crypto.randomBytes(32).toString('hex');
  S.otpInsert.run(userId, sha(pending), sha(code), purpose, now(), now() + ttlMs, ip || '');
  return { code, pending };
}
const otpByPending = pending => S.otpByPending.get(sha(pending));
const otpMatches = (row, code) => row.code_hash === sha(code);
const otpAttempt = id => S.otpAttempt.run(id);
const otpUse = id => S.otpUse.run(id);
const otpLastSent = (userId, purpose) => (S.otpRecent.get(userId, purpose) || {}).created || 0;

function createResetToken(userId, ttlMs, ip) {
  const token = crypto.randomBytes(32).toString('hex');
  S.resetInsert.run(sha(token), userId, now(), now() + ttlMs, ip || '');
  return token;
}
const resetByToken = token => S.resetByHash.get(sha(token));
const useResetToken = token => S.resetUse.run(sha(token));
function purgeExpired() {
  S.otpPurge.run(now());
  S.resetPurge.run(now());
}

function getSetting(key, fallback) {
  const r = S.getSetting.get(key);
  return r ? safeJson(r.value).v : fallback;
}
const putSetting = (key, value, by) => S.putSetting.run(key, JSON.stringify({ v: value }), now(), by || '');

// ---- Public sign-up ----
// A sign-up stays inactive (signup_pending = 1) until its email code is verified.
const mrnTakenStmt = db.prepare('SELECT id FROM users WHERE mrn = ? AND deleted_at IS NULL');
const freeDeletedMrn = db.prepare("UPDATE users SET mrn = mrn || '~' || id WHERE mrn = ? AND deleted_at IS NOT NULL");
const pendingConflictStmt = db.prepare('SELECT id FROM users WHERE signup_pending = 1 AND (email = ? OR username = ?)');
const hardDeleteStmt = db.prepare('DELETE FROM users WHERE id = ?');
const activateStmt = db.prepare('UPDATE users SET active = 1, signup_pending = 0 WHERE id = ?');
const purgeStaleStmt = db.prepare('DELETE FROM users WHERE signup_pending = 1 AND created < ?');
function mrnTaken(mrn) {
  freeDeletedMrn.run(mrn);
  return !!mrnTakenStmt.get(mrn);
}
const pendingConflicts = (email, username) => pendingConflictStmt.all(email, username);
const dropPending = id => hardDeleteStmt.run(id);
const activateUser = id => activateStmt.run(id);
const purgeOldPending = () => purgeStaleStmt.run(Date.now() - 24 * 60 * 60 * 1000);

bootstrap();
purgeSessions();

module.exports = {
  db, findLogin, getUserById, emailTaken, createUser, listUsers, updateUser, softDeleteUser, setGroups,
  userByGoogleSub, linkGoogle, setPwUnset, countAuditSince,
  resetPassword, changePassword, verifyPw, touchLogin, touchActive, countActiveAdmins,
  createGroup, deleteGroup, listGroups, userGroupNames, audit, listAudit,
  putSession, readSession, seenSession, dropSession, dropUserSessions, purgeSessions,
  countSessions, countSessionUsers, userSessions,
  addUsage, usageSince, usageKindSince, topUsers, usageByDay, latencyStats, userDailyCount, userMonthlyTokens,
  getSetting, putSetting,
  createChat, ownedChat, listChats, chatMessages, chatTail, renameChat, deleteChat, deleteUserChats,
  addMessage, countChats, countMessages,
  kbAddDoc, kbAllDocs, kbGetDoc, kbAllChunks, kbDeleteDoc, kbCount, kbChunksOfDoc, kbReplaceChunks,
  createOtp, otpByPending, otpMatches, otpAttempt, otpUse, otpLastSent,
  createResetToken, resetByToken, useResetToken, purgeExpired,
  mrnTaken, pendingConflicts, dropPending, activateUser, purgeOldPending,
};
