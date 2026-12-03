// REENLO Invoice — zero-dependency Node.js server (Node 22.13+ / 24)
// Storage: SQLite (node:sqlite). Auth: Google Sign-In (ID token) + session cookie.
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const PORT = +process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '';
const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || '').trim().toLowerCase();
const DEV_LOGIN = process.env.DEV_LOGIN === '1'; // local testing only — never enable on the live server
const PUBLIC = path.join(__dirname, 'public');
const SESSION_DAYS = 30;

fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new DatabaseSync(path.join(DATA_DIR, 'invoice.db'));
db.exec(`
PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT DEFAULT '', picture TEXT DEFAULT '', role TEXT NOT NULL DEFAULT 'staff', active INTEGER NOT NULL DEFAULT 1, created_at TEXT, last_login TEXT);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, user_id INTEGER NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS clients(id INTEGER PRIMARY KEY, name TEXT NOT NULL, phone TEXT DEFAULT '', email TEXT DEFAULT '', address TEXT DEFAULT '', notes TEXT DEFAULT '', created_by INTEGER, created_at TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS items(id INTEGER PRIMARY KEY, name TEXT NOT NULL, price REAL NOT NULL DEFAULT 0, wholesale_price REAL, sku TEXT DEFAULT '', unit TEXT DEFAULT '', created_at TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS invoices(id INTEGER PRIMARY KEY, kind TEXT NOT NULL DEFAULT 'invoice', number TEXT NOT NULL, client_id INTEGER, client TEXT, date TEXT, due_date TEXT, terms TEXT, lines TEXT, discount_type TEXT DEFAULT 'flat', discount_value REAL DEFAULT 0, tax_rate REAL DEFAULT 0, shipping REAL DEFAULT 0, subtotal REAL DEFAULT 0, discount REAL DEFAULT 0, tax REAL DEFAULT 0, total REAL DEFAULT 0, notes TEXT DEFAULT '', template TEXT DEFAULT '', estimate_status TEXT DEFAULT 'open', converted_to INTEGER, created_by INTEGER, updated_by INTEGER, created_at TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS payments(id INTEGER PRIMARY KEY, invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE, amount REAL NOT NULL, date TEXT, method TEXT DEFAULT '', note TEXT DEFAULT '', created_by INTEGER, created_at TEXT);
CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT);
CREATE TABLE IF NOT EXISTS activity(id INTEGER PRIMARY KEY, user_id INTEGER, action TEXT, entity TEXT, entity_id INTEGER, detail TEXT, at TEXT);
CREATE INDEX IF NOT EXISTS inv_kind_date ON invoices(kind, date);
CREATE INDEX IF NOT EXISTS pay_inv ON payments(invoice_id);
`);

const now = () => new Date().toISOString();
// --- schema upgrades (safe to run on every start) ---
const cols = t => db.prepare(`PRAGMA table_info(${t})`).all().map(c => c.name);
const addCol = (t, c, def) => { if (!cols(t).includes(c)) db.exec(`ALTER TABLE ${t} ADD COLUMN ${c} ${def}`); };
addCol('invoices', 'show_stamp', 'INTEGER DEFAULT 1');
addCol('invoices', 'show_signature', 'INTEGER DEFAULT 1');
addCol('invoices', 'payment_info', 'TEXT');
addCol('items', 'description', "TEXT DEFAULT ''");
db.exec(`CREATE TABLE IF NOT EXISTS attachments(id INTEGER PRIMARY KEY, invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE, name TEXT, type TEXT, size INTEGER, data BLOB, created_by INTEGER, created_at TEXT);
CREATE INDEX IF NOT EXISTS att_inv ON attachments(invoice_id);`);
const today = () => new Date(Date.now() + 6 * 3600e3).toISOString().slice(0, 10); // Dhaka date
const q = (sql, ...a) => db.prepare(sql).all(...a);
const q1 = (sql, ...a) => db.prepare(sql).get(...a);
const run = (sql, ...a) => db.prepare(sql).run(...a);

/* ---------- settings ---------- */
const DEFAULT_SETTINGS = {
  business: { name: 'REENLO', tagline: 'Carry Your Confidence', address: '41/37C Chanmia Housing, Mohammadpur, Dhaka', phone: '01893907333', email: 'reenlobd@gmail.com', website: 'https://reenlo.com/', logo: '/logo.png' },
  invoice: { prefix: 'INV', next: 1, pad: 4, estPrefix: 'EST', estNext: 1, terms: 'receipt', taxRate: 0, currency: '৳', dateFormat: 'DD/MM/YYYY', template: 'classic', accent: '#A60002',
    notes: 'Thank you for shopping with REENLO.', paymentInfo: '', signature: '', signName: '' }
};
function getSettings() {
  const out = JSON.parse(JSON.stringify(DEFAULT_SETTINGS));
  for (const r of q('SELECT key,value FROM settings')) { try { Object.assign(out[r.key] || (out[r.key] = {}), JSON.parse(r.value)); } catch {} }
  return out;
}
function saveSettings(key, val) { run('INSERT INTO settings(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value', key, JSON.stringify(val)); }

/* ---------- helpers ---------- */
const round2 = n => Math.round((+n || 0) * 100) / 100;
const str = (v, max = 2000) => String(v ?? '').slice(0, max);
function log(user, action, entity, id, detail = '') { run('INSERT INTO activity(user_id,action,entity,entity_id,detail,at) VALUES(?,?,?,?,?,?)', user?.id ?? null, action, entity, id ?? null, str(detail, 300), now()); }
function send(res, code, body, headers = {}) {
  const isBuf = Buffer.isBuffer(body) || typeof body === 'string';
  res.writeHead(code, { 'Content-Type': isBuf ? 'text/plain; charset=utf-8' : 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(isBuf ? body : JSON.stringify(body));
}
const fail = (res, code, msg) => send(res, code, { error: msg });
function readBody(req, limit = 6e6) {
  return new Promise((ok, no) => {
    let n = 0; const chunks = [];
    req.on('data', c => { n += c.length; if (n > limit) { no(Object.assign(new Error('Too large'), { status: 413 })); req.destroy(); } else chunks.push(c); });
    req.on('end', () => { if (!n) return ok({}); try { ok(JSON.parse(Buffer.concat(chunks).toString('utf8'))); } catch { no(Object.assign(new Error('Bad JSON'), { status: 400 })); } });
    req.on('error', no);
  });
}
function cookies(req) { const o = {}; (req.headers.cookie || '').split(';').forEach(p => { const i = p.indexOf('='); if (i > 0) o[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); }); return o; }
function isHttps(req) { return req.headers['x-forwarded-proto'] === 'https'; }

/* ---------- auth ---------- */
const ROLES = ['admin', 'moderator', 'staff'];
const can = {
  manageTeam: u => u.role === 'admin',
  settings: u => u.role === 'admin',
  deleteAny: u => u.role === 'admin' || u.role === 'moderator',
  reports: u => u.role === 'admin' || u.role === 'moderator',
  editInvoice: (u, inv) => u.role !== 'staff' || inv.created_by === u.id,
};
function currentUser(req) {
  const t = cookies(req).sid; if (!t) return null;
  const s = q1('SELECT * FROM sessions WHERE token=?', t);
  if (!s || s.expires < Date.now()) return null;
  const u = q1('SELECT * FROM users WHERE id=?', s.user_id);
  return u && u.active ? u : null;
}
function startSession(res, req, user) {
  const token = crypto.randomBytes(32).toString('hex');
  run('INSERT INTO sessions(token,user_id,expires) VALUES(?,?,?)', token, user.id, Date.now() + SESSION_DAYS * 864e5);
  run('DELETE FROM sessions WHERE expires<?', Date.now());
  res.setHeader('Set-Cookie', `sid=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${SESSION_DAYS * 86400}${isHttps(req) ? '; Secure' : ''}`);
}
function loginEmail(email, name, picture) {
  email = email.toLowerCase();
  let u = q1('SELECT * FROM users WHERE email=?', email);
  if (!u && ADMIN_EMAIL && email === ADMIN_EMAIL) {
    run('INSERT INTO users(email,name,picture,role,active,created_at) VALUES(?,?,?,?,1,?)', email, name || '', picture || '', 'admin', now());
    u = q1('SELECT * FROM users WHERE email=?', email);
  }
  if (!u || !u.active) return null;
  if (email === ADMIN_EMAIL && u.role !== 'admin') run('UPDATE users SET role=? WHERE id=?', 'admin', u.id); // owner can never be locked out
  run("UPDATE users SET name=CASE WHEN name='' THEN ? ELSE name END, picture=?, last_login=? WHERE id=?", name || '', picture || '', now(), u.id);
  return q1('SELECT * FROM users WHERE id=?', u.id);
}
async function verifyGoogle(credential) {
  const r = await fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(credential));
  if (!r.ok) return null;
  const t = await r.json();
  if (t.aud !== GOOGLE_CLIENT_ID) return null;
  if (!['accounts.google.com', 'https://accounts.google.com'].includes(t.iss)) return null;
  if (String(t.email_verified) !== 'true' || +t.exp * 1000 < Date.now()) return null;
  return t;
}
const pubUser = u => ({ id: u.id, email: u.email, name: u.name, picture: u.picture, role: u.role, active: !!u.active, last_login: u.last_login, created_at: u.created_at });

/* ---------- invoices ---------- */
function calc(b) {
  const lines = (Array.isArray(b.lines) ? b.lines : []).slice(0, 200).map(l => ({ name: str(l.name, 300), desc: str(l.desc, 500), qty: round2(l.qty), unit: str(l.unit, 20), price: round2(l.price), item_id: l.item_id ? +l.item_id : null }))
    .filter(l => l.name || l.price);
  const subtotal = round2(lines.reduce((a, l) => a + l.qty * l.price, 0));
  const dt = b.discount_type === 'percent' ? 'percent' : 'flat', dv = Math.max(0, round2(b.discount_value));
  const discount = round2(dt === 'percent' ? subtotal * Math.min(dv, 100) / 100 : Math.min(dv, subtotal));
  const tax_rate = Math.max(0, round2(b.tax_rate));
  const tax = round2((subtotal - discount) * tax_rate / 100);
  const shipping = Math.max(0, round2(b.shipping));
  return { lines, subtotal, discount_type: dt, discount_value: dv, discount, tax_rate, tax, shipping, total: round2(subtotal - discount + tax + shipping) };
}
function nextNumber(kind) {
  const s = getSettings().invoice, pre = kind === 'estimate' ? s.estPrefix : s.prefix;
  let n = kind === 'estimate' ? +s.estNext || 1 : +s.next || 1;
  // never reuse a number that already exists
  while (q1('SELECT 1 FROM invoices WHERE kind=? AND number=?', kind, pre + String(n).padStart(+s.pad || 4, '0'))) n++;
  return { number: pre + String(n).padStart(+s.pad || 4, '0'), n };
}
function bumpNumber(kind, n) { const s = getSettings(); if (kind === 'estimate') s.invoice.estNext = n + 1; else s.invoice.next = n + 1; saveSettings('invoice', s.invoice); }
function shape(inv, withPayments) {
  if (!inv) return null;
  const paid = round2(q1('SELECT COALESCE(SUM(amount),0) s FROM payments WHERE invoice_id=?', inv.id).s);
  const today = new Date(Date.now() + 6 * 3600e3).toISOString().slice(0, 10); // Dhaka date
  const balance = round2(inv.total - paid);
  let status = inv.kind === 'estimate' ? inv.estimate_status : balance <= 0 ? 'paid' : inv.due_date && inv.due_date < today ? 'overdue' : paid > 0 ? 'partial' : 'unpaid';
  const o = { ...inv, lines: JSON.parse(inv.lines || '[]'), client: JSON.parse(inv.client || '{}'), paid, balance, status };
  const cu = q1('SELECT name,email FROM users WHERE id=?', inv.created_by); o.created_by_name = cu ? (cu.name || cu.email) : '';
  if (withPayments) o.attachments = q('SELECT id,name,type,size FROM attachments WHERE invoice_id=? ORDER BY id', inv.id);
  if (withPayments) o.payments = q('SELECT p.*, u.name by_name, u.email by_email FROM payments p LEFT JOIN users u ON u.id=p.created_by WHERE invoice_id=? ORDER BY date,id', inv.id);
  return o;
}
function clientSnapshot(id, fallback) {
  const c = id ? q1('SELECT name,phone,email,address FROM clients WHERE id=?', id) : null;
  return JSON.stringify(c || { name: str(fallback?.name, 200), phone: str(fallback?.phone, 50), email: str(fallback?.email, 200), address: str(fallback?.address, 500) });
}
function saveInvoice(u, b, existing) {
  const c = calc(b), kind = existing ? existing.kind : (b.kind === 'estimate' ? 'estimate' : 'invoice');
  const f = { client_id: b.client_id ? +b.client_id : null, date: str(b.date, 10), due_date: str(b.due_date, 10), terms: str(b.terms, 20), notes: str(b.notes, 3000), template: str(b.template, 30),
    show_stamp: b.show_stamp === false || b.show_stamp === 0 ? 0 : 1, show_signature: b.show_signature === false || b.show_signature === 0 ? 0 : 1, payment_info: b.payment_info == null ? null : str(b.payment_info, 2000) };
  const client = clientSnapshot(f.client_id, b.client);
  if (existing) {
    const number = str(b.number, 40).trim() || existing.number;
    if (number !== existing.number && q1('SELECT 1 FROM invoices WHERE kind=? AND number=? AND id<>?', kind, number, existing.id)) throw Object.assign(new Error('That number is already used'), { status: 409 });
    run(`UPDATE invoices SET number=?,client_id=?,client=?,date=?,due_date=?,terms=?,lines=?,discount_type=?,discount_value=?,tax_rate=?,shipping=?,subtotal=?,discount=?,tax=?,total=?,notes=?,template=?,show_stamp=?,show_signature=?,payment_info=?,updated_by=?,updated_at=? WHERE id=?`,
      number, f.client_id, client, f.date, f.due_date, f.terms, JSON.stringify(c.lines), c.discount_type, c.discount_value, c.tax_rate, c.shipping, c.subtotal, c.discount, c.tax, c.total, f.notes, f.template, f.show_stamp, f.show_signature, f.payment_info, u.id, now(), existing.id);
    log(u, 'updated', kind, existing.id, number);
    return existing.id;
  }
  let { number, n } = nextNumber(kind);
  const custom = str(b.number, 40).trim();
  if (custom && custom !== number) { if (q1('SELECT 1 FROM invoices WHERE kind=? AND number=?', kind, custom)) throw Object.assign(new Error('That number is already used'), { status: 409 }); number = custom; n = null; }
  const r = run(`INSERT INTO invoices(kind,number,client_id,client,date,due_date,terms,lines,discount_type,discount_value,tax_rate,shipping,subtotal,discount,tax,total,notes,template,show_stamp,show_signature,payment_info,created_by,updated_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    kind, number, f.client_id, client, f.date, f.due_date, f.terms, JSON.stringify(c.lines), c.discount_type, c.discount_value, c.tax_rate, c.shipping, c.subtotal, c.discount, c.tax, c.total, f.notes, f.template, f.show_stamp, f.show_signature, f.payment_info, u.id, u.id, now(), now());
  if (n) bumpNumber(kind, n);
  const id = Number(r.lastInsertRowid);
  log(u, 'created', kind, id, number);
  if (b.paid_now > 0 && kind === 'invoice') run('INSERT INTO payments(invoice_id,amount,date,method,note,created_by,created_at) VALUES(?,?,?,?,?,?,?)', id, round2(b.paid_now), f.date, str(b.paid_method, 40), '', u.id, now());
  return id;
}

function applyMark(u, id, b) {
  const inv = q1("SELECT * FROM invoices WHERE id=? AND kind='invoice'", id); if (!inv) return;
  const paid = round2(q1('SELECT COALESCE(SUM(amount),0) s FROM payments WHERE invoice_id=?', id).s), bal = round2(inv.total - paid);
  if (b.mark === 'paid' && bal > 0) { run('INSERT INTO payments(invoice_id,amount,date,method,note,created_by,created_at) VALUES(?,?,?,?,?,?,?)', id, bal, today(), str(b.mark_method, 40) || 'Cash', 'Marked as paid', u.id, now()); log(u, 'marked paid', 'invoice', id, inv.number); }
  if (b.mark === 'unpaid' && paid > 0) { if (!can.deleteAny(u)) throw Object.assign(new Error('Only admin or moderator can mark a paid invoice as unpaid'), { status: 403 }); run('DELETE FROM payments WHERE invoice_id=?', id); log(u, 'marked unpaid', 'invoice', id, inv.number); }
}

/* ---------- router ---------- */
const routes = [];
const on = (method, pattern, fn) => routes.push({ method, re: new RegExp('^' + pattern.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), fn });

on('GET', '/api/config', (req, res) => send(res, 200, { googleClientId: GOOGLE_CLIENT_ID, devLogin: DEV_LOGIN, business: getSettings().business }));
on('POST', '/api/auth/google', async (req, res, { body }) => {
  if (!GOOGLE_CLIENT_ID) return fail(res, 500, 'Google login is not configured on the server');
  const t = await verifyGoogle(str(body.credential, 5000)).catch(() => null);
  if (!t) return fail(res, 401, 'Google sign-in could not be verified');
  const u = loginEmail(t.email, t.name, t.picture);
  if (!u) return fail(res, 403, `${t.email} does not have access yet. Ask the admin to add this email.`);
  startSession(res, req, u); log(u, 'login', 'user', u.id);
  send(res, 200, { user: pubUser(u) });
});
on('POST', '/api/auth/dev', (req, res, { body }) => {
  if (!DEV_LOGIN) return fail(res, 404, 'Not found');
  const u = loginEmail(str(body.email, 200), str(body.email, 200).split('@')[0], '');
  if (!u) return fail(res, 403, 'No access');
  startSession(res, req, u); send(res, 200, { user: pubUser(u) });
});
on('POST', '/api/auth/logout', (req, res) => { const t = cookies(req).sid; if (t) run('DELETE FROM sessions WHERE token=?', t); send(res, 200, { ok: true }, { 'Set-Cookie': 'sid=; Path=/; Max-Age=0' }); });

// everything below requires login
const authed = fn => (req, res, ctx) => { const u = currentUser(req); if (!u) return fail(res, 401, 'Please sign in'); return fn(req, res, { ...ctx, u }); };
const only = (check, fn) => authed((req, res, ctx) => check(ctx.u) ? fn(req, res, ctx) : fail(res, 403, 'You do not have permission for this'));

on('GET', '/api/me', authed((req, res, { u }) => send(res, 200, { user: pubUser(u), settings: getSettings() })));

// team
on('GET', '/api/users', only(can.manageTeam, (req, res) => send(res, 200, q('SELECT * FROM users ORDER BY role, email').map(pubUser))));
on('POST', '/api/users', only(can.manageTeam, (req, res, { u, body }) => {
  const email = str(body.email, 200).trim().toLowerCase(), role = ROLES.includes(body.role) ? body.role : 'staff';
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return fail(res, 400, 'Enter a valid email');
  if (q1('SELECT 1 FROM users WHERE email=?', email)) return fail(res, 409, 'This email is already on the team');
  const r = run('INSERT INTO users(email,name,role,active,created_at) VALUES(?,?,?,1,?)', email, str(body.name, 100), role, now());
  log(u, 'added', 'user', Number(r.lastInsertRowid), `${email} as ${role}`);
  send(res, 200, pubUser(q1('SELECT * FROM users WHERE id=?', r.lastInsertRowid)));
}));
on('PUT', '/api/users/:id', only(can.manageTeam, (req, res, { u, body, p }) => {
  const t = q1('SELECT * FROM users WHERE id=?', +p.id); if (!t) return fail(res, 404, 'Not found');
  if (t.email === ADMIN_EMAIL && (body.role !== 'admin' || body.active === false)) return fail(res, 400, 'The owner account always stays an active admin');
  const role = ROLES.includes(body.role) ? body.role : t.role, active = body.active === false ? 0 : 1;
  run('UPDATE users SET name=?,role=?,active=? WHERE id=?', str(body.name ?? t.name, 100), role, active, t.id);
  if (!active) run('DELETE FROM sessions WHERE user_id=?', t.id);
  log(u, 'changed', 'user', t.id, `${t.email}: ${role}${active ? '' : ', disabled'}`);
  send(res, 200, pubUser(q1('SELECT * FROM users WHERE id=?', t.id)));
}));
on('DELETE', '/api/users/:id', only(can.manageTeam, (req, res, { u, p }) => {
  const t = q1('SELECT * FROM users WHERE id=?', +p.id); if (!t) return fail(res, 404, 'Not found');
  if (t.email === ADMIN_EMAIL || t.id === u.id) return fail(res, 400, 'You cannot remove this account');
  run('DELETE FROM sessions WHERE user_id=?', t.id); run('DELETE FROM users WHERE id=?', t.id);
  log(u, 'removed', 'user', t.id, t.email); send(res, 200, { ok: true });
}));

// clients
on('GET', '/api/clients', authed((req, res) => send(res, 200, q(`SELECT c.*, (SELECT COUNT(*) FROM invoices i WHERE i.client_id=c.id AND i.kind='invoice') invoice_count,
  (SELECT COALESCE(SUM(i.total),0) FROM invoices i WHERE i.client_id=c.id AND i.kind='invoice') billed,
  (SELECT COALESCE(SUM(p.amount),0) FROM payments p JOIN invoices i ON i.id=p.invoice_id WHERE i.client_id=c.id) paid FROM clients c ORDER BY c.name COLLATE NOCASE`))));
const clientFields = b => [str(b.name, 200).trim(), str(b.phone, 50), str(b.email, 200), str(b.address, 500), str(b.notes, 1000)];
on('POST', '/api/clients', authed((req, res, { u, body }) => {
  const f = clientFields(body); if (!f[0]) return fail(res, 400, 'Client name is required');
  const r = run('INSERT INTO clients(name,phone,email,address,notes,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)', ...f, u.id, now(), now());
  log(u, 'created', 'client', Number(r.lastInsertRowid), f[0]); send(res, 200, q1('SELECT * FROM clients WHERE id=?', r.lastInsertRowid));
}));
on('PUT', '/api/clients/:id', authed((req, res, { u, body, p }) => {
  const f = clientFields(body); if (!f[0]) return fail(res, 400, 'Client name is required');
  run('UPDATE clients SET name=?,phone=?,email=?,address=?,notes=?,updated_at=? WHERE id=?', ...f, now(), +p.id);
  log(u, 'updated', 'client', +p.id, f[0]); send(res, 200, q1('SELECT * FROM clients WHERE id=?', +p.id));
}));
on('DELETE', '/api/clients/:id', only(can.deleteAny, (req, res, { u, p }) => {
  const c = q1('SELECT name FROM clients WHERE id=?', +p.id);
  run('UPDATE invoices SET client_id=NULL WHERE client_id=?', +p.id); run('DELETE FROM clients WHERE id=?', +p.id);
  log(u, 'deleted', 'client', +p.id, c?.name); send(res, 200, { ok: true });
}));

// items
on('GET', '/api/items', authed((req, res) => send(res, 200, q('SELECT * FROM items ORDER BY name COLLATE NOCASE'))));
const itemFields = b => [str(b.name, 300).trim(), round2(b.price), b.wholesale_price === '' || b.wholesale_price == null ? null : round2(b.wholesale_price), str(b.sku, 60), str(b.unit, 30), str(b.description, 1000)];
on('POST', '/api/items', authed((req, res, { u, body }) => {
  const list = Array.isArray(body.items) ? body.items : [body]; let added = 0, last;
  for (const b of list.slice(0, 2000)) { const f = itemFields(b); if (!f[0]) continue; last = run('INSERT INTO items(name,price,wholesale_price,sku,unit,description,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)', ...f, now(), now()); added++; }
  if (!added) return fail(res, 400, 'Item name is required');
  log(u, 'created', 'item', last ? Number(last.lastInsertRowid) : null, added > 1 ? `${added} items imported` : list[0].name);
  send(res, 200, added > 1 ? { added } : q1('SELECT * FROM items WHERE id=?', last.lastInsertRowid));
}));
on('PUT', '/api/items/:id', authed((req, res, { u, body, p }) => {
  const f = itemFields(body); if (!f[0]) return fail(res, 400, 'Item name is required');
  run('UPDATE items SET name=?,price=?,wholesale_price=?,sku=?,unit=?,description=?,updated_at=? WHERE id=?', ...f, now(), +p.id);
  log(u, 'updated', 'item', +p.id, f[0]); send(res, 200, q1('SELECT * FROM items WHERE id=?', +p.id));
}));
on('DELETE', '/api/items/:id', only(can.deleteAny, (req, res, { u, p }) => { const it = q1('SELECT name FROM items WHERE id=?', +p.id); run('DELETE FROM items WHERE id=?', +p.id); log(u, 'deleted', 'item', +p.id, it?.name); send(res, 200, { ok: true }); }));

// invoices & estimates
on('GET', '/api/invoices', authed((req, res, { url }) => {
  const kind = url.searchParams.get('kind') === 'estimate' ? 'estimate' : 'invoice';
  const from = url.searchParams.get('from'), to = url.searchParams.get('to');
  let sql = 'SELECT * FROM invoices WHERE kind=?'; const a = [kind];
  if (from) { sql += ' AND date>=?'; a.push(from); } if (to) { sql += ' AND date<=?'; a.push(to); }
  sql += ' ORDER BY date DESC, id DESC LIMIT 5000';
  send(res, 200, q(sql, ...a).map(i => shape(i)));
}));
on('GET', '/api/invoices/next-number', authed((req, res, { url }) => send(res, 200, { number: nextNumber(url.searchParams.get('kind') === 'estimate' ? 'estimate' : 'invoice').number })));
on('GET', '/api/invoices/:id', authed((req, res, { p }) => { const i = q1('SELECT * FROM invoices WHERE id=?', +p.id); i ? send(res, 200, shape(i, true)) : fail(res, 404, 'Not found'); }));
on('POST', '/api/invoices', authed((req, res, { u, body }) => { const id = saveInvoice(u, body); applyMark(u, id, body); send(res, 200, shape(q1('SELECT * FROM invoices WHERE id=?', id), true)); }));
on('PUT', '/api/invoices/:id', authed((req, res, { u, body, p }) => {
  const i = q1('SELECT * FROM invoices WHERE id=?', +p.id); if (!i) return fail(res, 404, 'Not found');
  if (!can.editInvoice(u, i)) return fail(res, 403, 'Staff can only edit their own invoices');
  saveInvoice(u, body, i); applyMark(u, i.id, body); send(res, 200, shape(q1('SELECT * FROM invoices WHERE id=?', i.id), true));
}));
on('DELETE', '/api/invoices/:id', only(can.deleteAny, (req, res, { u, p }) => { const i = q1('SELECT kind,number FROM invoices WHERE id=?', +p.id); run('DELETE FROM invoices WHERE id=?', +p.id); log(u, 'deleted', i?.kind || 'invoice', +p.id, i?.number); send(res, 200, { ok: true }); }));
on('POST', '/api/invoices/:id/duplicate', authed((req, res, { u, p }) => {
  const i = q1('SELECT * FROM invoices WHERE id=?', +p.id); if (!i) return fail(res, 404, 'Not found');
  const s = shape(i), today = new Date(Date.now() + 6 * 3600e3).toISOString().slice(0, 10);
  const id = saveInvoice(u, { ...s, kind: i.kind, number: '', date: today, due_date: s.terms === 'receipt' ? today : s.due_date });
  send(res, 200, shape(q1('SELECT * FROM invoices WHERE id=?', id), true));
}));
on('POST', '/api/invoices/:id/convert', authed((req, res, { u, p }) => {
  const e = q1("SELECT * FROM invoices WHERE id=? AND kind='estimate'", +p.id); if (!e) return fail(res, 404, 'Estimate not found');
  const s = shape(e), today = new Date(Date.now() + 6 * 3600e3).toISOString().slice(0, 10);
  const id = saveInvoice(u, { ...s, kind: 'invoice', number: '', date: today, due_date: today, terms: 'receipt' });
  run("UPDATE invoices SET estimate_status='converted', converted_to=? WHERE id=?", id, e.id);
  send(res, 200, shape(q1('SELECT * FROM invoices WHERE id=?', id), true));
}));
on('POST', '/api/invoices/:id/estimate-status', authed((req, res, { u, body, p }) => {
  const st = ['open', 'accepted', 'declined'].includes(body.status) ? body.status : 'open';
  run("UPDATE invoices SET estimate_status=? WHERE id=? AND kind='estimate'", st, +p.id); log(u, 'marked ' + st, 'estimate', +p.id);
  send(res, 200, shape(q1('SELECT * FROM invoices WHERE id=?', +p.id), true));
}));
on('POST', '/api/invoices/:id/payments', authed((req, res, { u, body, p }) => {
  const i = q1("SELECT * FROM invoices WHERE id=? AND kind='invoice'", +p.id); if (!i) return fail(res, 404, 'Not found');
  const amt = round2(body.amount); if (!(amt > 0)) return fail(res, 400, 'Enter an amount');
  run('INSERT INTO payments(invoice_id,amount,date,method,note,created_by,created_at) VALUES(?,?,?,?,?,?,?)', i.id, amt, str(body.date, 10), str(body.method, 40), str(body.note, 300), u.id, now());
  log(u, 'payment', 'invoice', i.id, `${i.number}: ${amt}`); send(res, 200, shape(q1('SELECT * FROM invoices WHERE id=?', i.id), true));
}));
on('DELETE', '/api/payments/:id', only(can.deleteAny, (req, res, { u, p }) => {
  const pay = q1('SELECT * FROM payments WHERE id=?', +p.id); if (!pay) return fail(res, 404, 'Not found');
  run('DELETE FROM payments WHERE id=?', pay.id); log(u, 'removed payment', 'invoice', pay.invoice_id, String(pay.amount));
  send(res, 200, shape(q1('SELECT * FROM invoices WHERE id=?', pay.invoice_id), true));
}));

// attachments (images / PDF, max 3 MB each)
on('POST', '/api/invoices/:id/attachments', authed((req, res, { u, body, p }) => {
  const i = q1('SELECT id,number FROM invoices WHERE id=?', +p.id); if (!i) return fail(res, 404, 'Not found');
  const m = /^data:([\w/+.-]+);base64,(.+)$/.exec(String(body.data || '')); if (!m) return fail(res, 400, 'Bad file');
  if (!/^(image\/(png|jpeg|webp|gif)|application\/pdf)$/.test(m[1])) return fail(res, 400, 'Only images or PDF');
  const buf = Buffer.from(m[2], 'base64'); if (buf.length > 3 * 1024 * 1024) return fail(res, 413, 'File is larger than 3 MB');
  if (q1('SELECT COUNT(*) n FROM attachments WHERE invoice_id=?', i.id).n >= 10) return fail(res, 400, 'Maximum 10 files per invoice');
  const r = run('INSERT INTO attachments(invoice_id,name,type,size,data,created_by,created_at) VALUES(?,?,?,?,?,?,?)', i.id, str(body.name, 120) || 'file', m[1], buf.length, buf, u.id, now());
  log(u, 'attached file', 'invoice', i.id, i.number); send(res, 200, { id: Number(r.lastInsertRowid) });
}));
on('GET', '/api/attachments/:id', authed((req, res, { p }) => {
  const a = q1('SELECT * FROM attachments WHERE id=?', +p.id); if (!a) return fail(res, 404, 'Not found');
  res.writeHead(200, { 'Content-Type': a.type, 'Content-Length': a.data.length, 'Content-Disposition': `inline; filename="${encodeURIComponent(a.name)}"`, 'Cache-Control': 'private, max-age=3600' });
  res.end(Buffer.from(a.data));
}));
on('DELETE', '/api/attachments/:id', authed((req, res, { u, p }) => {
  const a = q1('SELECT id,invoice_id,created_by FROM attachments WHERE id=?', +p.id); if (!a) return fail(res, 404, 'Not found');
  if (!can.deleteAny(u) && a.created_by !== u.id) return fail(res, 403, 'You can only remove files you added');
  run('DELETE FROM attachments WHERE id=?', a.id); log(u, 'removed file', 'invoice', a.invoice_id); send(res, 200, { ok: true });
}));

// settings, activity, backup
on('GET', '/api/settings', authed((req, res) => send(res, 200, getSettings())));
on('PUT', '/api/settings', only(can.settings, (req, res, { u, body }) => {
  const cur = getSettings();
  for (const k of ['business', 'invoice']) if (body[k] && typeof body[k] === 'object') {
    const v = {}; for (const [kk, vv] of Object.entries(body[k])) if (kk in DEFAULT_SETTINGS[k]) v[kk] = typeof vv === 'number' ? vv : str(vv, kk === 'logo' || kk === 'signature' ? 1.5e6 : 3000);
    saveSettings(k, { ...cur[k], ...v });
  }
  log(u, 'updated', 'settings', null); send(res, 200, getSettings());
}));
on('GET', '/api/activity', only(can.manageTeam, (req, res) => send(res, 200, q('SELECT a.*, u.email, u.name FROM activity a LEFT JOIN users u ON u.id=a.user_id ORDER BY a.id DESC LIMIT 300'))));
on('GET', '/api/backup', only(can.manageTeam, (req, res) => {
  const data = { exported: now(), settings: getSettings(), users: q('SELECT * FROM users').map(pubUser), clients: q('SELECT * FROM clients'), items: q('SELECT * FROM items'), invoices: q('SELECT * FROM invoices'), payments: q('SELECT * FROM payments') };
  send(res, 200, JSON.stringify(data, null, 1), { 'Content-Type': 'application/json', 'Content-Disposition': `attachment; filename="reenlo-invoice-backup-${now().slice(0, 10)}.json"` });
}));

/* ---------- static ---------- */
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };
function serveStatic(req, res, pathname) {
  let f = path.normalize(path.join(PUBLIC, decodeURIComponent(pathname)));
  if (!f.startsWith(PUBLIC)) return fail(res, 403, 'Forbidden');
  if (!fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(PUBLIC, 'index.html');
  res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream', 'Cache-Control': f.endsWith('index.html') ? 'no-cache' : 'public, max-age=3600' });
  fs.createReadStream(f).pipe(res);
}

const SECURITY = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'X-Frame-Options': 'SAMEORIGIN', 'Cross-Origin-Opener-Policy': 'same-origin-allow-popups' };
http.createServer(async (req, res) => {
  for (const [k, v] of Object.entries(SECURITY)) res.setHeader(k, v);
  const url = new URL(req.url, 'http://x');
  if (!url.pathname.startsWith('/api/')) return serveStatic(req, res, url.pathname);
  try {
    if (req.method !== 'GET' && req.headers['x-requested-with'] !== 'fetch') return fail(res, 403, 'Bad request');
    for (const r of routes) {
      if (r.method !== req.method) continue;
      const m = url.pathname.match(r.re); if (!m) continue;
      const body = req.method === 'GET' ? {} : await readBody(req);
      return await r.fn(req, res, { url, body, p: m.groups || {} });
    }
    fail(res, 404, 'Not found');
  } catch (e) {
    if (!e.status) console.error(e);
    if (!res.headersSent) fail(res, e.status || 500, e.status ? e.message : 'Server error');
  }
}).listen(PORT, () => console.log(`REENLO Invoice running on :${PORT}${DEV_LOGIN ? ' (DEV LOGIN ON)' : ''}`));
