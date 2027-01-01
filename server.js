// REENLO shop — storefront + admin backend. Node.js 22.13+, no npm packages, SQLite in DATA_DIR.
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const dns = require('node:dns').promises;
const net = require('node:net');

const PORT = +process.env.PORT || 3000;
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const PUB = path.join(__dirname, 'public');
fs.mkdirSync(DATA_DIR, { recursive: true });
const db = new DatabaseSync(path.join(DATA_DIR, 'reenlo-shop.db'));
db.exec(`PRAGMA journal_mode=WAL;
CREATE TABLE IF NOT EXISTS docs(col TEXT NOT NULL, id INTEGER NOT NULL, data TEXT NOT NULL, PRIMARY KEY(col,id));
CREATE TABLE IF NOT EXISTS kv(k TEXT PRIMARY KEY, v TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS users(id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT, role TEXT NOT NULL, hash TEXT NOT NULL, active INTEGER DEFAULT 1);
CREATE TABLE IF NOT EXISTS sessions(token TEXT PRIMARY KEY, uid INTEGER NOT NULL, expires INTEGER NOT NULL);`);

/* ---------- helpers ---------- */
const bdNow = () => new Date(Date.now() + 6 * 3600e3).toISOString().slice(0, 16).replace('T', ' ');
const bdToday = () => bdNow().slice(0, 10);
const J = s => JSON.parse(s);
const all = col => db.prepare('SELECT data FROM docs WHERE col=? ORDER BY id').all(col).map(r => J(r.data));
const get = (col, id) => { const r = db.prepare('SELECT data FROM docs WHERE col=? AND id=?').get(col, +id); if (!r) return null; const x = J(r.data); if (x && col === 'orders') for (const k of ['notes', 'log', 'tags', 'items']) if (!Array.isArray(x[k])) x[k] = []; return x; };
/* Order change tracking for the admin's quick refresh: every saved or removed order gets a new revision number, so an open
   admin asks only for the orders changed since its last load instead of all of them. Kept in memory: a restart starts a new
   "epoch" and every admin simply loads everything once. Changes that alter many orders at once also start a new epoch. */
const OREV = { n: 0, ep: Date.now().toString(36) + Math.random().toString(36).slice(2, 8), m: new Map(), gone: new Set() };
const orevBump = id => { OREV.n++; OREV.m.set(+id, OREV.n); };
const orevReset = () => { OREV.ep = Date.now().toString(36) + Math.random().toString(36).slice(2, 8); OREV.m.clear(); OREV.gone.clear(); };
const put = (col, o) => { db.prepare('INSERT INTO docs(col,id,data) VALUES(?,?,?) ON CONFLICT(col,id) DO UPDATE SET data=excluded.data').run(col, +o.id, JSON.stringify(o)); if (col === 'orders') { orevBump(o.id); OREV.gone.delete(+o.id); } else if (col === 'ocust') OREV.dirty = 1; return o; };
const del = (col, id) => { const r = db.prepare('DELETE FROM docs WHERE col=? AND id=?').run(col, +id); if (col === 'orders') { orevBump(id); OREV.gone.add(+id); } else if (col === 'ocust') OREV.dirty = 1; return r; };
const nextId = (col, start = 1) => { const r = db.prepare('SELECT MAX(id) m FROM docs WHERE col=?').get(col); const v = Math.max(start, (r.m || 0) + 1); if (col !== 'orders') return v; const s = db.prepare("SELECT v FROM kv WHERE k='ordSeq'").get(); const n = Math.max(v, (s ? +JSON.parse(s.v) : 0) + 1); db.prepare("INSERT INTO kv(k,v) VALUES('ordSeq',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").run(JSON.stringify(n)); return n; };
const kget = (k, d) => { const r = db.prepare('SELECT v FROM kv WHERE k=?').get(k); return r ? J(r.v) : d; };
const kset = (k, v) => db.prepare('INSERT INTO kv(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(k, JSON.stringify(v));
const str = (v, n = 300) => String(v ?? '').trim().slice(0, n);
const num = v => (Number.isFinite(+v) ? +v : 0);
const ALLOWED = new Set(['p', 'br', 'b', 'strong', 'i', 'em', 'u', 'h2', 'h3', 'h4', 'ul', 'ol', 'li', 'blockquote', 'hr']);
const cleanHtml = h => String(h || '').slice(0, 20000).replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style|iframe|object|embed|svg|math)[\s\S]*?<\/\1\s*>/gi, '')
  .replace(/<\/?([a-zA-Z0-9]+)\b[^>]*>/g, (m, t) => { t = t.toLowerCase(); if (t === 'div') t = 'p'; if (!ALLOWED.has(t)) return ''; return m[1] === '/' ? `</${t}>` : (t === 'br' || t === 'hr' ? `<${t}>` : `<${t}>`); })
  .replace(/<(?![\/a-z])/gi, '&lt;');
const htmlText = h => String(h || '').replace(/<br>|<\/(p|li|h\d)>/g, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\n{3,}/g, '\n\n').trim();
/* 64 districts → division (used by the Meta-optimized checkout and CAPI st/ct) */
const BD_DIST = {"Dhaka": ["Dhaka", "Faridpur", "Gazipur", "Gopalganj", "Kishoreganj", "Madaripur", "Manikganj", "Munshiganj", "Narayanganj", "Narsingdi", "Rajbari", "Shariatpur", "Tangail"], "Chattogram": ["Bandarban", "Brahmanbaria", "Chandpur", "Chattogram", "Cox's Bazar", "Cumilla", "Feni", "Khagrachhari", "Lakshmipur", "Noakhali", "Rangamati"], "Rajshahi": ["Bogura", "Chapainawabganj", "Joypurhat", "Naogaon", "Natore", "Pabna", "Rajshahi", "Sirajganj"], "Khulna": ["Bagerhat", "Chuadanga", "Jashore", "Jhenaidah", "Khulna", "Kushtia", "Magura", "Meherpur", "Narail", "Satkhira"], "Barishal": ["Barguna", "Barishal", "Bhola", "Jhalokati", "Patuakhali", "Pirojpur"], "Sylhet": ["Habiganj", "Moulvibazar", "Sunamganj", "Sylhet"], "Rangpur": ["Dinajpur", "Gaibandha", "Kurigram", "Lalmonirhat", "Nilphamari", "Panchagarh", "Rangpur", "Thakurgaon"], "Mymensingh": ["Jamalpur", "Mymensingh", "Netrokona", "Sherpur"]};
const BD_DIV = Object.fromEntries(Object.entries(BD_DIST).flatMap(([dv, L]) => L.map(d => [d, dv])));
const phoneOk = p => /^01[3-9]\d{8}$/.test(p);
/* Website checkout: Bangla digits, spaces, dashes, +880 / 880 / 00880 are all accepted and turned into 01XXXXXXXXX when possible; anything else is kept as typed. */
const phoneNorm = v => { const s = String(v || '').replace(/[০-৯]/g, d => String('০১২৩৪৫৬৭৮৯'.indexOf(d))).trim(); let d = s.replace(/\D/g, ''); if (/^00880/.test(d)) d = d.slice(2); if (/^880\d{10}$/.test(d)) d = '0' + d.slice(3); else if (/^1[3-9]\d{8}$/.test(d)) d = '0' + d; return phoneOk(d) ? d : s.replace(/\s+/g, ' ').slice(0, 24); };
function logAct(who, what) { const id = nextId('activity'); put('activity', { id, at: bdNow(), who, what }); if (id % 50 === 0) db.prepare("DELETE FROM docs WHERE col='activity' AND id<?").run(id - 2000); }

/* ---------- first-run seed ---------- */
if (!kget('seeded', false)) {
  const V = (n, hex, stock) => ({ n, hex, stock });
  const P = [
    [1, 'Urban Commuter Backpack', 'backpack', 'backpack', 2450, 2990, 1350, 1, [V('Black', '#111111', 14), V('Navy', '#2f3a46', 6), V('Brown', '#7a5c45', 4)], { Capacity: '25 L', Laptop: 'Fits up to 15.6"', Material: 'Water-resistant polyester', Compartments: '3 main + 4 pockets', Weight: '0.8 kg' }],
    [2, 'Campus Pro Backpack', 'backpack', 'backpack', 1890, 2290, 1000, 0, [V('Blue', '#1f4e79', 20), V('Black', '#111111', 12), V('Red', '#A60002', 8)], { Capacity: '22 L', Laptop: 'Fits up to 14"', Material: 'Oxford fabric', Weight: '0.6 kg' }],
    [3, 'Voyager Cabin Trolley 20"', 'travel', 'travel', 6490, 7490, 3900, 1, [V('Red', '#A60002', 5), V('Black', '#111111', 3), V('Silver', '#9a9a9a', 0)], { Size: '20 inch cabin', Wheels: '360° spinner', Lock: 'TSA number lock', Material: 'Polycarbonate', Weight: '2.6 kg' }],
    [4, 'Velox Duffel', 'gym', 'gym', 2190, 2590, 1150, 1, [V('Black', '#111111', 2), V('Brown', '#7a5c45', 1)], { Capacity: '35 L', Feature: 'Separate shoe pocket', Material: 'Water-resistant fabric', Weight: '0.9 kg' }],
    [5, 'Metro Sling Cross Bag', 'cross', 'cross', 1290, 1590, 650, 0, [V('Brown', '#7a5c45', 18), V('Black', '#111111', 12)], { Size: 'Fits 7.9" tablet', Material: 'PU leather', Weight: '0.35 kg' }],
    [6, 'Core Gym Duffel', 'gym', 'gym', 1690, 1990, 880, 0, [V('Slate', '#2f3a46', 10), V('Red', '#A60002', 8)], { Capacity: '30 L', Feature: 'Wet pocket', Material: 'Polyester', Weight: '0.7 kg' }],
    [7, 'Nomad Weekender', 'travel', 'gym', 3290, 3890, 1800, 0, [V('Brown', '#7a5c45', 7), V('Black', '#111111', 5)], { Capacity: '45 L', Feature: 'Trolley sleeve', Material: 'Canvas + PU trim', Weight: '1.1 kg' }],
    [8, 'Executive Office Backpack', 'office', 'backpack', 2890, 3390, 1600, 0, [V('Charcoal', '#333333', 9), V('Black', '#111111', 6)], { Capacity: '24 L', Laptop: 'Fits up to 16"', Material: 'Ballistic nylon', Weight: '0.95 kg' }],
  ];
  P.forEach(([id, name, cat, t, price, cmp, cost, feat, vars, spec]) => put('products', { id, name, cat, t, price, cmp, cost, feat, vars, spec, active: 1, sample: 1 }));
  kset('cats', [{ id: 'backpack', name: 'Backpack', hero: 1, c: '#111111' }, { id: 'travel', name: 'Travel Bag', hero: 1, c: '#A60002' }, { id: 'cross', name: 'Cross Bag', hero: 1, c: '#7a5c45' }, { id: 'gym', name: 'Gym Bag', hero: 1, c: '#2f3a46' }, { id: 'office', name: 'Office Bag', hero: 0, c: '#333333' }]);
  kset('ann', { show: 1, items: ['Cash on Delivery', '15-Day Replacement Guarantee', 'Delivery All Over Bangladesh', 'Fast Delivery', 'Worry-Free Shopping'], speed: 25, bg: '#A60002', fg: '#FFFFFF', pause: 1 });
  kset('ship', { in: 60, out: 130, free: 0 });
  kset('trust', ['Cash on Delivery available', '15-Day Replacement Guarantee', 'Check the product at your door before paying', 'Delivery all over Bangladesh — Inside Dhaka 1–2 days, Outside Dhaka 2–4 days', '100% genuine REENLO product', 'Need help? Call 09643221188']);
  kset('hero', [{ h: 'Carry Your Confidence', p: 'Premium bags built for the way Bangladesh moves — office, campus, travel and gym.', b: 'Shop Now', bg: '#A60002', t: 'backpack', c: '#111111', cat: '' }, { h: 'Travel Light. Travel Right.', p: 'Cabin-ready travel bags with smooth wheels and smart compartments.', b: 'Explore Travel', bg: '#111111', t: 'travel', c: '#A60002', cat: 'travel' }, { h: 'Built for the Grind', p: 'Gym duffels with separate shoe pockets and tough water-resistant fabric.', b: 'Shop Gym Bags', bg: '#7a5c45', t: 'gym', c: '#111111', cat: 'gym' }]);
  kset('pay', { cod: 1, ssl: 0 });
  kset('ssl', { store_id: '', store_pass: '', live: 0 });
  kset('steadfast', { key: '', secret: '', webhook: crypto.randomBytes(12).toString('hex') });
  kset('rules', { maxPerDay: 3 });
  kset('rate', 122);
  kset('blocked', []);
  put('coupons', { id: 1, code: 'REENLO10', type: '%', val: 10, min: 1500, lim: 0, used: 0, on: 1 });
  kset('seeded', true);
}
/* one-time import of the WooCommerce catalog (Dec 2026) */
if (!kget('import_wc_2026_12_v2', false)) {
  try {
    const items = J(fs.readFileSync(path.join(__dirname, 'catalog-import.json'), 'utf8'));
    // hide the sample products and the earlier grouped import (ids 101-116); each WooCommerce product is now its own product
    for (const p of all('products')) if ((p.sample || (p.id >= 101 && p.id <= 116)) && p.active) { p.active = 0; put('products', p); }
    for (const p of items) if (!get('products', p.id)) put('products', { ...p, sample: 0 });
    kset('import_wc_2026_12', true); kset('import_wc_2026_12_v2', true); console.log('Imported ' + items.length + ' products from catalog-import.json');
  } catch (e) { console.error('Catalog import failed:', e.message); }
}
/* hero banners with real product photos (Dec 2026) — only replaces the untouched original slides */
if (!kget('hero_v2', false)) {
  const h = kget('hero', []);
  if (!h.length || (h[0].h === 'Carry Your Confidence' && !h.some(x => x.pid))) kset('hero', [
    { h: 'Carry Your Confidence', p: 'The AURORA Premium Duffel — 29 litres of space for the gym, weekend trips and everything in between.', b: 'Shop AURORA', tag: '29L · Water-resistant · 6 colours', bg: '#A60002', t: 'gym', c: '#111111', cat: '', pid: 229 },
    { h: 'Built for the Grind', p: 'VELOX Duffel in premium PU leather, with a separate shoe compartment that keeps your kit clean.', b: 'Order VELOX', tag: 'Separate shoe compartment', bg: '#111111', t: 'gym', c: '#A60002', cat: '', pid: 215 },
    { h: 'Ready for Every Journey', p: 'REENLO CARGO — 7 smart compartments and a built-in combination lock for office, campus and travel.', b: 'Shop Backpacks', tag: '7 compartments · Built-in lock', bg: '#F5F1EA', t: 'backpack', c: '#111111', cat: 'backpack', pid: 218 }]);
  kset('hero_v2', true);
}
/* editable footer and policy pages */
if (!kget('promise', null)) kset('promise', [{ icon: 'truck', t: 'Cash on Delivery', d: 'Pay when the product reaches your hands, so you can shop with complete peace of mind.' }, { icon: 'thumb', t: 'Best Quality', d: 'We check the quality of every product, so you always get the best experience.' }, { icon: 'return', t: 'Free Return', d: 'If there is any problem with the product, you can return it easily and free of charge.' }]);
if (!kget('footer', null)) kset('footer', { logo: '', tagline: 'Carry Your Confidence', about: 'Premium bags and lifestyle accessories, delivered all over Bangladesh.', phone: '09643221188', email: 'reenlobd@gmail.com', addr: '41/37C Chanmia Housing, Mohammadpur, Dhaka', fb: 'https://facebook.com/reenlobd', ig: 'https://instagram.com/reenlo.com.bd', tt: '', copy: 'Copyright @REENLO 2026 – All Rights Reserved | Trade License No.TRAD/DNCC/040312/2025' });
if (!kget('pages', null)) kset('pages', {
  privacy: { title: 'Privacy Policy', body: 'We collect only the information needed to process and deliver your order — your name, phone number and address. We never sell your data.\n\nPayment information for online payments is processed securely by SSLCommerz; we do not store card details.\n\nYou can ask us to delete your information at any time by emailing reenlobd@gmail.com.' },
  refund: { title: 'Refund and Returns Policy', body: 'Every REENLO product comes with a 15-day replacement guarantee.\n\nYou can check the product at your door while the delivery person waits, and return it then if it is not as described.\n\nFor replacements within 15 days, call 09643221188 or email reenlobd@gmail.com with your order number. The product must be unused and in its original packaging.' },
  terms: { title: 'Terms & Conditions', body: 'By placing an order on reenlobd.com you agree to provide accurate delivery information.\n\nPrices and availability may change without notice. Delivery charges for Inside Dhaka and Outside Dhaka are shown at checkout.\n\nREENLO reserves the right to cancel orders that appear fraudulent.' },
  contact: { title: 'Contact Us', body: 'Phone: 09643221188\nEmail: reenlobd@gmail.com\nAddress: 41/37C Chanmia Housing, Mohammadpur, Dhaka\n\nWe also reply on Facebook (/reenlobd) and Instagram.' } });
/* hero v3: the owner's own designed cover images (Dec 2026) */
if (!kget('orders_list_v1', false)) {
  for (const o of all('orders')) { if (o.list) continue; const ever = ['Confirmed', 'Processing', 'Packed', 'Shipped', 'Delivered', 'Partial', 'Returned'].includes(o.status) || (o.log || []).some(l => /→ (Confirmed|Processing|Packed|Shipped|Delivered)|Sent to Steadfast/.test(l));
    o.list = o.src === 'Website' && !ever ? 'web' : 'main'; put('orders', o); }
  kset('orders_list_v1', true);
}
if (!kget('hero_v3', false)) {
  kset('hero', [
    { img: '/banners/aurora-premium-duffel.jpg', h: 'AURORA Premium Duffel Bag', cat: 'travel', pid: 0, link: '' },
    { img: '/banners/fashion-backpack.jpg', h: 'REENLO Fashion Backpack', cat: '', pid: 214, link: '' }]);
  kset('hero_v3', true);
}
/* setup code for the very first admin account */
let SETUP_CODE = null;
if (!db.prepare('SELECT COUNT(*) c FROM users').get().c) {
  SETUP_CODE = crypto.randomBytes(4).toString('hex').toUpperCase();
  fs.writeFileSync(path.join(DATA_DIR, 'shop-setup-code.txt'), SETUP_CODE + '\n');
  console.log('First-time admin setup code: ' + SETUP_CODE);
}

/* ---------- auth ---------- */
const hashPw = pw => { const s = crypto.randomBytes(16).toString('hex'); return s + ':' + crypto.scryptSync(pw, s, 64).toString('hex'); };
const checkPw = (pw, h) => { const [s, k] = String(h).split(':'); if (!s || !k) return false; const a = crypto.scryptSync(pw, s, 64), b = Buffer.from(k, 'hex'); return a.length === b.length && crypto.timingSafeEqual(a, b); };
const ROLES = { admin: '*', user: [], manager: ['orders', 'catalog', 'customers', 'marketing', 'finance', 'content', 'wsale'], call: ['orders', 'customers'], inventory: ['catalog'], accountant: ['finance', 'orders'] };
const can = (u, area) => !!u && (u.role === 'admin' || (u.P instanceof Set && [...u.P].some(k => PERM_AREA[k] === area)));
/* ---------- per-user permissions ---------- */
const PERM_DEF = [
  ['Orders & Operations', 'orders', [['dash', 'Dashboard', 'Home dashboard with today’s numbers'], ['overview', 'Store overview', ''], ['search', 'Search', 'Search orders by phone, name or invoice'], ['neworder', 'New Order', 'Create orders by hand'], ['orders', 'Order List', ''], ['webo', 'Web Order List', 'Website orders waiting for a call'], ['inc', 'Incomplete Orders', ''], ['inbox', 'Inbox', 'Messenger and WhatsApp conversations'], ['aibot', 'AI Assistant', ''], ['fraud', 'Fraud Check', ''], ['courier', 'Courier page', 'Steadfast parcels and status'], ['couri', 'Courier Integration settings', 'Delivery methods, API keys, rules and the courier report'], ['guard', 'Order Protection', 'Fraud and spam rules']]],
  ['Employee Report', 'orders', [['erep', 'Employee Report', 'See own performance numbers'], ['erep.all', 'See every employee', 'Everyone’s numbers and commission, not only own']]],
  ['Order Queues', 'orders', [['q.pending', 'Pending'], ['q.rts', 'RTS'], ['q.shipped', 'Shipped'], ['q.delivered', 'Delivered'], ['q.preturn', 'Pending Return'], ['q.returned', 'Returned'], ['q.partial', 'Partial'], ['q.cancelled', 'Cancelled'], ['q.pcancel', 'Pending Cancel'], ['q.preorder', 'Preorder'], ['q.lost', 'Lost']]],
  ['Order Actions', 'orders', [['a.edit', 'Edit Order', 'Name, phone, address, items, courier'], ['a.price', 'Change prices', 'Item price, discount, advance and delivery charge'], ['a.callst', 'Call statuses', 'No answer, on hold, advance payment'], ['a.confirm', 'Confirm Order', 'Move to Pending (confirmed)'], ['a.rts', 'Pending to RTS'], ['a.unrts', 'RTS to Pending'], ['a.upload', 'Upload to courier'], ['a.scan', 'Scan to Ship'], ['a.ship', 'Ship Order', 'Mark as Shipped by hand'], ['a.deliver', 'Deliver Order', 'Mark as Delivered or Partial by hand'], ['a.return', 'Return Order', 'Pending Return and Returned'], ['a.cancel', 'Cancel Order'], ['a.lost', 'Mark as Lost'], ['a.bulk', 'Bulk Status Update', 'Change many orders at once'], ['a.print', 'Print invoices and stickers'], ['a.parcel', 'Add or remove parcel ID'], ['a.incdel', 'Delete Incomplete Order'], ['a.block', 'Block numbers and IPs'], ['a.super', 'Super Edit', 'Move an order to any status (high risk)']]],
  ['Products & Stock', 'catalog', [['products', 'Products', 'See the product list'], ['a.prodedit', 'Add and edit products'], ['a.prodprice', 'Change product prices'], ['a.proddel', 'Remove products'], ['inv', 'Inventory', ''], ['cats', 'Categories', 'Add and edit product categories'], ['a.stock', 'Adjust Stock'], ['a.restock', 'Supplier and restock setup'], ['rev', 'Reviews', 'See and approve reviews']]],
  ['Customers', 'customers', [['cust', 'Customers', ''], ['crep', 'Customer Report', 'Segments, profit, risk, follow-ups'], ['d.phone', 'See full phone numbers', 'When off, numbers show as 017*****678'], ['d.export', 'Download Excel / CSV', 'Order, customer and report downloads']]],
  ['Reports & Analytics', 'finance', [['rpl', 'Profit & Loss', ''], ['rord', 'Order Report', ''], ['rprod', 'Product Report', ''], ['rpp', 'Actual Product-wise Profit', 'Profit per product from delivered, partial and returned orders'], ['rvis', 'Visitors', 'Visitor and traffic source report'], ['reports', 'Quick breakdown', ''], ['d.cost', 'See cost and profit', 'Product cost, profit and margins everywhere']]],
  ['Marketing & Ads', 'marketing', [['adsdash', 'Ads Dashboard'], ['meta', 'Meta Ads'], ['tiktok', 'TikTok Ads'], ['google', 'Google Ads'], ['adrec', 'Record Ad Spend'], ['adprofit', 'Ad Profit Analysis'], ['convt', 'Conversion Tracking'], ['catfeed', 'Product Catalog feed'], ['mkt', 'Coupons'], ['mkqr', 'WhatsApp QR'], ['mkwa', 'WhatsApp API'], ['mksms', 'SMS Gateway'], ['mkset', 'Message Settings'], ['mktpl', 'Message Templates'], ['mkauto', 'Follow-ups'], ['mkcamp', 'Campaigns'], ['mkaud', 'Audience'], ['mkrep', 'Marketing Reports']]],
  ['Finance', 'finance', [['acc', 'Finance Dashboard'], ['fbank', 'Accounts & Bank'], ['fexp', 'Income & Expense'], ['a.expdel', 'Delete income / expense entries'], ['fset', 'Courier Settlement'], ['fcash', 'Cash Flow'], ['fasset', 'Assets']]],
  ['Wholesale Invoices', 'wsale', [['wsale', 'Invoices', 'Wholesale and corporate clients, items and invoices'], ['a.wsedit', 'Create and edit invoices', 'Clients, items and invoices'], ['a.wspay', 'Record payments'], ['a.wsdel', 'Delete invoices, clients and items'], ['a.wsset', 'Invoice settings']]],
  ['Website', 'content', [['web', 'Website Content', 'Banners, pages, menus and landing pages'], ['blog', 'Blog', 'Write and publish blog posts']]],
  ['Human Resources', 'hr', [['hr', 'HR Manager', 'Attendance, employees, shifts, payroll and HR settings']]]];
const PERM_AREA = {}; const PERM_KEYS = []; PERM_DEF.forEach(([g, area, items]) => items.forEach(([k]) => { PERM_AREA[k] = area; PERM_KEYS.push(k); }));
const PQ_ALL = PERM_DEF.find(g => g[0] === 'Order Queues')[2].map(x => x[0]);
const PERM_PRESETS = {
  manager: { name: 'Manager', keys: PERM_KEYS.filter(k => !['a.super', 'a.expdel', 'hr'].includes(k)) },
  call: { name: 'Call Center', keys: ['erep', 'dash', 'search', 'neworder', 'orders', 'webo', 'inc', 'inbox', 'aibot', 'fraud', 'q.pending', 'q.cancelled', 'q.pcancel', 'q.preorder', 'a.edit', 'a.callst', 'a.confirm', 'a.cancel', 'cust', 'd.phone'] },
  pack: { name: 'Packing & Shipping', keys: ['dash', 'search', 'orders', 'courier', 'q.pending', 'q.rts', 'q.shipped', 'a.rts', 'a.unrts', 'a.upload', 'a.scan', 'a.ship', 'a.print', 'a.parcel', 'a.bulk', 'd.phone'] },
  ret: { name: 'Returns', keys: ['dash', 'search', 'orders', 'courier', 'q.shipped', 'q.preturn', 'q.returned', 'q.partial', 'q.lost', 'a.return', 'a.print', 'd.phone'] },
  inventory: { name: 'Inventory', keys: ['dash', 'products', 'a.prodedit', 'inv', 'cats', 'a.stock', 'a.restock', 'rev', 'rprod', 'd.cost'] },
  marketing: { name: 'Marketing & Ads', keys: ['dash', 'overview', 'rvis', 'adsdash', 'meta', 'tiktok', 'google', 'adrec', 'adprofit', 'convt', 'catfeed', 'mkt', 'mkqr', 'mkwa', 'mksms', 'mkset', 'mktpl', 'mkauto', 'mkcamp', 'mkaud', 'mkrep', 'web', 'blog', 'products'] },
  accountant: { name: 'Accountant', keys: ['dash', 'overview', 'search', 'orders', ...PQ_ALL, 'rpl', 'rord', 'rprod', 'rpp', 'reports', 'd.cost', 'd.export', 'acc', 'fbank', 'fexp', 'fset', 'fcash', 'fasset', 'adrec', 'wsale', 'a.wspay'] } };
try { db.exec("ALTER TABLE users ADD COLUMN perms TEXT DEFAULT ''"); } catch (e) { } try { db.exec("ALTER TABLE users ADD COLUMN dept TEXT DEFAULT ''"); } catch (e) { } try { db.exec('ALTER TABLE users ADD COLUMN gone INTEGER DEFAULT 0'); } catch (e) { }
const founderId = () => { const r = db.prepare("SELECT MIN(id) id FROM users WHERE role='admin'").get(); return r && r.id; };
function permsOf(u) { if (!u) return new Set(); if (u.role === 'admin') return '*'; let a = null; try { a = u.perms ? JSON.parse(u.perms) : null; } catch (e) { } if (!Array.isArray(a)) a = (PERM_PRESETS[u.role] || { keys: ['dash'] }).keys; return new Set(a.filter(k => PERM_KEYS.includes(k))); }
const has = (u, k) => !!u && (u.role === 'admin' || (u.P instanceof Set && u.P.has(k)));
const ST_PERM = s => ({ Confirmed: 'a.confirm', Processing: 'a.confirm', Pending: 'a.callst', 'No Answer': 'a.callst', 'Good No Response': 'a.callst', 'Advance Payment': 'a.callst', 'On Hold': 'a.callst', Packed: 'a.rts', Shipped: 'a.ship', Delivered: 'a.deliver', Partial: 'a.deliver', 'Pending Return': 'a.return', Returned: 'a.return', Cancelled: 'a.cancel', 'Pending Cancel': 'a.cancel', Lost: 'a.lost' })[s] || 'a.super';
function stAllowed(u, from, to) { if (has(u, 'a.super')) return true; if (from === 'Packed' && ['Confirmed', 'Processing'].includes(to)) return has(u, 'a.unrts'); return has(u, ST_PERM(to)); }
const maskPhone = p => { p = String(p || ''); return p.length > 6 ? p.slice(0, 3) + '*****' + p.slice(-3) : p; };
const cookies = req => Object.fromEntries((req.headers.cookie || '').split(';').map(c => c.trim().split('=')).filter(x => x[0]).map(([k, ...v]) => [k, decodeURIComponent(v.join('='))]));
function userOf(req) {
  const t = cookies(req).rs; if (!t) return null;
  const s = db.prepare('SELECT uid,expires FROM sessions WHERE token=?').get(t); if (!s || s.expires < Date.now()) return null;
  const u = db.prepare('SELECT id,email,name,role,active,perms,dept,gone FROM users WHERE id=?').get(s.uid); if (!u || !u.active || u.gone) return null; u.P = permsOf(u); return u;
}

/* ---------- two-step verification (founder only) ---------- */
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const b32enc = buf => { let bits = '', out = ''; for (const b of buf) bits += b.toString(2).padStart(8, '0'); for (let i = 0; i < bits.length; i += 5) out += B32[parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)]; return out; };
const b32dec = str => { let bits = ''; for (const c of String(str).toUpperCase().replace(/[^A-Z2-7]/g, '')) bits += B32.indexOf(c).toString(2).padStart(5, '0'); const out = []; for (let i = 0; i + 8 <= bits.length; i += 8) out.push(parseInt(bits.slice(i, i + 8), 2)); return Buffer.from(out); };
const totpAt = (secret, step) => { const k = b32dec(secret); const m = Buffer.alloc(8); m.writeBigUInt64BE(BigInt(step)); const h = crypto.createHmac('sha1', k).update(m).digest(); const o = h[h.length - 1] & 15; return String(((h.readUInt32BE(o) & 0x7fffffff) % 1e6)).padStart(6, '0'); };
const totpOk = (secret, code) => { code = String(code || '').replace(/\D/g, ''); if (code.length !== 6 || !secret) return false; const st = Math.floor(Date.now() / 30000); for (const d of [-1, 0, 1]) { const t = totpAt(secret, st + d); if (crypto.timingSafeEqual(Buffer.from(t), Buffer.from(code))) return true; } return false; };
const sha2 = t => crypto.createHash('sha256').update(String(t)).digest('hex');
const tfaGet = () => kget('tfa', { on: 0 }) || { on: 0 };
function tfaCheck(code) { const t = tfaGet(); if (!t.on) return ''; const c = String(code || '').trim(); if (totpOk(decS(t.secret), c)) return 'code';
  const h = sha2(c.toUpperCase().replace(/[^A-Z0-9]/g, '')); const i = (t.codes || []).indexOf(h); if (i >= 0) { t.codes.splice(i, 1); kset('tfa', t); return 'backup'; } return ''; }
function tfaLog(req, how) { const L = kget('tfa_log', []) || []; L.unshift({ at: bdNow(), ip: ipOf(req), ua: String(req.headers['user-agent'] || '').slice(0, 160), how }); kset('tfa_log', L.slice(0, 20)); }
const tfaCodes = () => Array.from({ length: 10 }, () => { const r = crypto.randomBytes(5).toString('hex').toUpperCase(); return r.slice(0, 5) + '-' + r.slice(5); });
if (process.argv.includes('--reset-2fa')) { kset('tfa', { on: 0 }); kset('tfa_log', []); console.log('Two-step verification for the founder is now OFF. Log in with email and password, then turn it on again in Settings → Security.'); process.exit(0); }
function newSession(res, req, uid) {
  const t = crypto.randomBytes(32).toString('hex'); db.prepare('INSERT INTO sessions VALUES(?,?,?)').run(t, uid, Date.now() + 30 * 864e5);
  db.prepare('DELETE FROM sessions WHERE expires<?').run(Date.now());
  const secure = (req.headers['x-forwarded-proto'] || '').includes('https') ? '; Secure' : '';
  res.setHeader('Set-Cookie', `rs=${t}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${30 * 86400}${secure}`);
}
const tries = new Map();
function limited(ip, max = 10) { const now = Date.now(), t = (tries.get(ip) || []).filter(x => now - x < 15 * 60e3); t.push(now); tries.set(ip, t); if (tries.size > 5000) tries.clear(); return t.length > max; }

/* ---------- order math ---------- */
const THX_DEF = {
  heroTitle: 'Thank you, {name}!', heroSub: "Your order is confirmed. We're getting it ready for you.", confetti: true, orderLabel: 'Order',
  badTitle: 'Payment not completed', badText: "Your order is saved. The online payment didn't go through — don't worry, our team will call you and you can pay Cash on Delivery.",
  showSteps: true, steps: 'Order placed\nConfirmation call\nPacked\nShipped\nDelivered',
  callTitle: "We'll call you within 24 hours to confirm your order.", callText: 'Please keep your phone ({phone}) nearby. Your parcel is sent after confirmation and usually arrives in {eta}.',
  etaIn: '1–2 days inside Dhaka', etaOut: '2–3 days outside Dhaka',
  summaryTitle: 'Order summary', codNote: 'Cash on Delivery — please keep {total} ready when the parcel arrives.', paidNote: 'Paid ✓ — paid online via SSLCommerz.',
  deliveryTitle: 'Delivery details', helpText: 'Something wrong? Call us now at', helpPhone: '09643221188',
  showTrack: true, btnTrack: 'Track Order', showShop: true, btnShop: 'Continue Shopping',
  wa: '', btnWa: 'WhatsApp us', waMsg: 'Hi REENLO, my order number is #{order}.', showReceipt: true, btnReceipt: 'View receipt',
  code: '', couponTitle: 'A gift for your next order', note: 'Get ৳100 off your next order', couponRule: 'Use it with this same phone number after your current order is delivered. One use per number.', couponBtn: 'Copy code',
  showRel: true, relTitle: 'Complete your look', relCount: 4,
  rcTitle: 'INVOICE', rcCompany: 'REENLO', rcAddr: '41/37C Chanmia Housing, Mohammadpur, Dhaka', rcPhone: '09643221188', rcEmail: 'reenlobd@gmail.com', rcWeb: 'https://reenlobd.com',
  rcBillTo: 'BILL TO', rcNoLabel: 'INVOICE #', rcDateLabel: 'DATE', rcDueLabel: 'DUE DATE', rcDue: 'On delivery', rcPaidLabel: 'Paid', rcDueBar: 'BALANCE DUE', rcPaidBar: 'PAID IN FULL',
  rcNote: 'Thank you for shopping with REENLO — Carry Your Confidence.', rcWaves: true, btnDownload: 'Download / Print',
};
const LP_RESERVED = ['product', 'category', 'shop', 'checkout', 'track-order', 'order-received', 'privacy-policy', 'refund-and-returns-policy', 'terms-and-conditions', 'contact', 'about-us', 'blog', 'admin', 'api', 'uploads', 'banners', 'wp-content', 'wp-admin', 'health', 'cart', 'my-account', 'product-category', 'index-html'];
const LP_FONTS = ['Baloo Da 2', 'Noto Sans Bengali', 'Anek Bangla', 'Hind Siliguri', 'Tiro Bangla'];
const LP_DEF = { slug: 'travel-bag', on: true, style: 'classic', metaTitle: 'প্রিমিয়াম ট্রাভেল ব্যাগ | REENLO', metaDesc: '২৪ ইঞ্চি প্রিমিয়াম ট্রাভেল ব্যাগ — ডেলিভারি চার্জ ফ্রি, ১৫ দিনের রিপ্লেসমেন্ট, ডেলিভারির সময় পেমেন্ট।',
  logoImg: 'https://reenlo.com/wp-content/uploads/2025/12/f564d362-1e07-4f3e-b4d4-f442079156c5-removebg-preview.png',
  badge: '', headline: '"*প্রিমিয়াম* ট্রাভেল ব্যাগ – স্টাইল, স্ট্রেংথ আর *কমফোর্ট একসাথে"*', sub: '',
  heroImg: 'https://reenlo.com/wp-content/uploads/2026/01/524146702_122143871120794310_6947335581734909191_n-1.jpg',
  oldLabel: '২৪ ইঞ্চি ট্রাভেল ব্যাগ এর আগের মূল্য', oldPrice: 1650, offerLabel: 'বর্তমান অফার মূল্য', priceLabel: '',
  offers: 'ডেলিভারি চার্জ সম্পূর্ন ফ্রী!!\n🔄 15দিনের রিপ্লেসমেন্ট\n🚚 সারা বাংলাদেশে দ্রুত ডেলিভারি\n💵 ডেলিভারির সময় পেমেন্ট সুবিধা',
  gallery: ['https://reenlo.com/wp-content/uploads/2025/12/MAROON-1.webp', 'https://reenlo.com/wp-content/uploads/2025/12/MAROON2.webp', 'https://reenlo.com/wp-content/uploads/2025/12/MAROON3.webp'],
  cta: 'এখনি অর্ডার করুন',
  banners: ['https://reenlo.com/wp-content/uploads/2025/12/Product-Banner-Design-01-scaled-1.webp', 'https://reenlo.com/wp-content/uploads/2025/12/Product-Banner-Design-05-scaled-1.webp', 'https://reenlo.com/wp-content/uploads/2025/12/Product-Banner-Design-04-scaled-1.webp', 'https://reenlo.com/wp-content/uploads/2025/12/Product-Banner-Design-02-scaled-1.webp', 'https://reenlo.com/wp-content/uploads/2025/12/Product-Banner-Design-07-1-scaled-1.webp', 'https://reenlo.com/wp-content/uploads/2025/12/Photoroom-20250511_022802.webp'],
  ctaEvery: 3, featTitle: 'আমাদের ট্রাভেল ব্যাগ এর বৈশিষ্ট্য',
  features: 'বড় ক্যাপাসিটি | অনেক জিনিস সহজেই রাখা যায়।\nসহজে বহনযোগ্য | ভ্রমণ বা দৈনন্দিন ব্যবহারের জন্য আরামদায়ক।\nটেকসই ও মজবুত | দীর্ঘদিন নিশ্চিন্তে ব্যবহার করা যাবে।\nস্মার্ট সাইজ ডিজাইন | ব্যাগের সাইজ ২৪ ইঞ্চি, ফোল্ডিং ওপেন করলে ২৮ ইঞ্চি হয়ে যায়।\nএডজাস্টেবল সাইজ | প্রয়োজন অনুযায়ী ছোট বা বড় করে ব্যবহার করা যায়।\nওয়াটার রেসিস্টেন্ট ম্যাটেরিয়াল | হালকা পানি বা বৃষ্টিতে জিনিস নিরাপদ থাকবে।',
  whyTitle: 'কেন কিনবেন আমাদের কাছে থেকে?', why: '', cta2: 'অর্ডার করতে চাই',
  formTitle: 'নিচের ফর্মটি পূরণ করে অর্ডার করুন', formSub: '',
  pids: [201, 202, 203], defPid: 202, nameLabel: 'আপনার নাম লিখুন', phoneLabel: 'আপনার মোবাইল নাম্বার', addrLabel: 'আপনার ঠিকানা এলাকা,থানা,জেলা লিখুন',
  payNote: 'ক্যাশ অন ডেলিভারি — ব্যাগ হাতে পেয়ে মূল্য পরিশোধ করুন', btn: 'Place Order', confirmNote: 'উপরের বাটনে ক্লিক করলে আপনার অর্ডারটি সাথে সাথে কনফার্ম হয়ে যাবে !',
  agree: '', font: 'Baloo Da 2', showPolicy: false, policyTitle: 'রিফান্ড, রিটার্ন ও রিপ্লেসমেন্ট পলিসি', helpTitle: 'Order Cannot Be Placed', helpPhone: '01893907333', freeShip: false, layout: '', skin: '', sticky: false, ctaBtns: false };
const lpClean = (b, old) => { const o = { ...LP_DEF, ...(old || {}) }; for (const k of Object.keys(LP_DEF)) { if (!(k in b)) continue; const d = LP_DEF[k];
    if (typeof d === 'boolean') o[k] = !!b[k]; else if (typeof d === 'number') o[k] = Math.max(0, Math.round(num(b[k])) || 0);
    else if (Array.isArray(d)) o[k] = (Array.isArray(b[k]) ? b[k] : String(b[k] || '').split('\n')).map(x => k === 'pids' ? Math.round(num(x)) : str(x, 400)).filter(x => k === 'pids' ? x > 0 : /^(\/uploads\/|\/banners\/|https:\/\/)[^\s"'<>]+$/.test(x)).slice(0, 30);
    else if (k === 'heroImg' || k === 'logoImg') { const v = str(b[k], 400); o[k] = /^(\/uploads\/|\/banners\/|https:\/\/)[^\s"'<>]+$/.test(v) ? v : ''; }
    else o[k] = str(b[k], k === 'layout' ? 30000 : k === 'features' || k === 'why' || k === 'offers' ? 3000 : 600); }
  o.style = ['modern', 'blocks', 'signature'].includes(o.style) ? o.style : 'classic'; o.skin = ['premium', 'classy'].includes(o.skin) ? o.skin : ''; if (!LP_FONTS.includes(o.font)) o.font = 'Baloo Da 2'; o.slug = slugify(o.slug).slice(0, 60); return o; };
const LP_ASTRA = {"style": "blocks", "font": "Anek Bangla", "metaTitle": "ASTRA BACKPACK – REENLO", "metaDesc": "\"প্রিমিয়াম ব্যাকপ্যাক – স্টাইল, স্ট্রেংথ আর কমফোর্ট একসাথে\" — 🔄 15দিনের রিপ্লেসমেন্ট · 🚚 সারা বাংলাদেশে দ্রুত ডেলিভারি · 💵 ডেলিভারির সময় পেমেন্ট সুবিধা", "layout": "logo: https://reenlo.com/wp-content/uploads/2025/12/f564d362-1e07-4f3e-b4d4-f442079156c5-removebg-preview.png\nh1: *\"প্রিমিয়াম* ব্যাকপ্যাক – স্টাইল, স্ট্রেংথ আর *কমফোর্ট একসাথে\"*\nbtn: অর্ডার করুন\nimg: https://reenlo.com/wp-content/uploads/2026/09/file_0000000058b481fd84c55e0b7339bde8.png\nold: ব্যাকপ্যাকের আগের মূল্য | 1690\noffer: বর্তমান অফার মূল্য\nlist: 🔄 15দিনের রিপ্লেসমেন্ট ;; 🚚 সারা বাংলাদেশে দ্রুত ডেলিভারি ;; 💵 ডেলিভারির সময় পেমেন্ট সুবিধা ;; ডেলিভারি চার্জ সম্পূর্ন ফ্রী!!\nbtn: অর্ডার করুন\nimg: https://reenlo.com/wp-content/uploads/2026/09/file_00000000df9481fd990c0f7aa64d5ef4.png\nimg: https://reenlo.com/wp-content/uploads/2026/09/file_0000000094dc8209944d0b59777218ad.png\n---\nimg: https://reenlo.com/wp-content/uploads/2026/05/ChatGPT-Image-May-5-2026-04_41_44-PM.png\nbtn: অর্ডার করুন\nrows: ✅ Long-Lasting Durability – দীর্ঘদিন ব্যবহারেও থাকবে নতুনের মতো ;; ✅ 100% Premium Quality Material – হাই-গ্রেড ফিনিশ ও বিল্ড ;; ✅ Waterproof & Dustproof Protection – যেকোনো আবহাওয়ায় সুরক্ষা ;; ✅ Dedicated Laptop Compartment (Safety Belt Included) – আপনার ল্যাপটপ থাকবে সম্পূর্ণ সেফ ;; ✅ Ultra-Smooth Premium Zippers – ঝামেলাহীন ও স্মুথ ব্যবহার ;; ✅ Luggage Strap Support – ট্রাভেলে সহজ ও কমফোর্টেবল বহন ;; ✅ Large Storage Capacity – সবকিছু এক ব্যাগেই অর্গানাইজড রাখা যায় ;; ✅ High-Quality Imported Fabric – টেকসই ও প্রিমিয়াম লুক ;; ✅ Lightweight & Comfortable Design – সারাদিন ব্যবহারেও আরামদায়ক ;; 📐 Dimensions: 18” (H) × 12” (W)", "logoImg": "https://reenlo.com/wp-content/uploads/2025/12/f564d362-1e07-4f3e-b4d4-f442079156c5-removebg-preview.png", "headline": "*\"প্রিমিয়াম* ব্যাকপ্যাক – স্টাইল, স্ট্রেংথ আর *কমফোর্ট একসাথে\"*", "heroImg": "https://reenlo.com/wp-content/uploads/2026/09/file_0000000058b481fd84c55e0b7339bde8.png", "oldLabel": "ব্যাকপ্যাকের আগের মূল্য", "oldPrice": 1690, "offerLabel": "বর্তমান অফার মূল্য", "offers": "🔄 15দিনের রিপ্লেসমেন্ট\n🚚 সারা বাংলাদেশে দ্রুত ডেলিভারি\n💵 ডেলিভারির সময় পেমেন্ট সুবিধা\nডেলিভারি চার্জ সম্পূর্ন ফ্রী!!", "gallery": ["https://reenlo.com/wp-content/uploads/2026/09/file_00000000df9481fd990c0f7aa64d5ef4.png", "https://reenlo.com/wp-content/uploads/2026/09/file_0000000094dc8209944d0b59777218ad.png"], "cta": "অর্ডার করুন", "badge": "", "sub": "", "priceLabel": "", "banners": ["https://reenlo.com/wp-content/uploads/2026/05/ChatGPT-Image-May-5-2026-04_41_44-PM.png"], "ctaEvery": 3, "featTitle": "প্রোডাক্টের বৈশিষ্ট্য", "features": "Long-Lasting Durability | দীর্ঘদিন ব্যবহারেও থাকবে নতুনের মতো\n100% Premium Quality Material | হাই-গ্রেড ফিনিশ ও বিল্ড\nWaterproof & Dustproof Protection | যেকোনো আবহাওয়ায় সুরক্ষা\nDedicated Laptop Compartment (Safety Belt Included) | আপনার ল্যাপটপ থাকবে সম্পূর্ণ সেফ\nUltra-Smooth Premium Zippers | ঝামেলাহীন ও স্মুথ ব্যবহার\nLuggage Strap Support | ট্রাভেলে সহজ ও কমফোর্টেবল বহন\nLarge Storage Capacity | সবকিছু এক ব্যাগেই অর্গানাইজড রাখা যায়\nHigh-Quality Imported Fabric | টেকসই ও প্রিমিয়াম লুক\nLightweight & Comfortable Design | সারাদিন ব্যবহারেও আরামদায়ক\n📐 Dimensions: 18” (H) × 12” (W)", "whyTitle": "", "why": "", "cta2": "অর্ডার করুন", "formTitle": "নিচের ফর্মটি পূরণ করে অর্ডার করুন", "formSub": "", "nameLabel": "আপনার নাম লিখুন", "phoneLabel": "আপনার মোবাইল নাম্বার", "addrLabel": "আপনার ঠিকানা এলাকা, থানা, লিখুন", "freeShip": true, "payNote": "ব্যাগ হাতে পেয়ে মূল্য পরিশোধ করুন", "agree": "", "btn": "আপনার অর্ডার কনফার্ম করতে ক্লিক করুন", "confirmNote": "উপরের বাটনে ক্লিক করলে আপনার অর্ডারটি সাথে সাথে কনফার্ম হয়ে যাবে !", "showPolicy": false, "policyTitle": "রিফান্ড, রিটার্ন ও রিপ্লেসমেন্ট পলিসি", "helpTitle": "Order Cannot Be Placed", "helpPhone": "01893907333"};
const lpAstraMigrate = L => { kset('lp_astra_v1', 1); const P = all('products').filter(p => p.active && /astra/i.test(p.name)).sort((a, b) => /black/i.test(a.name) ? -1 : /black/i.test(b.name) ? 1 : 0).map(p => p.id);
  const i = L.findIndex(x => /astra/i.test(x.slug || '')) >= 0 ? L.findIndex(x => /astra/i.test(x.slug || '')) : L.findIndex(x => /astra|অ্যাস্ট্রা/i.test((x.headline || '') + ' ' + (x.metaTitle || '')));
  if (i >= 0) { const o = L[i]; const pids = (o.pids || []).length ? o.pids : P; L[i] = { ...LP_DEF, ...o, ...LP_ASTRA, slug: o.slug, on: o.on !== false, pids, defPid: pids.includes(o.defPid) ? o.defPid : pids[0] }; }
  else L.push({ ...LP_DEF, ...LP_ASTRA, slug: 'astra-backpack', on: true, pids: P, defPid: P[0] });
  kset('landings', L); setTimeout(lpAstraImgs, 4000); return L; };
const lpAstraSig = L => { kset('lp_astra_sig_v1', 1); if (L.some(x => x.slug === 'astra-bag')) return L; const P = all('products').filter(p => p.active && /astra/i.test(p.name)).sort((a, b) => /black/i.test(a.name) ? -1 : /black/i.test(b.name) ? 1 : 0).map(p => p.id);
  const x = { ...LP_DEF, ...LP_ASTRA, slug: 'astra-bag', on: true, style: 'signature', layout: '', pids: P, defPid: P[0],
    metaTitle: 'REENLO ASTRA Backpack — Carry Your Confidence', badge: 'REENLO ASTRA BACKPACK',
    headline: '*প্রিমিয়াম* ব্যাকপ্যাক — স্টাইল, স্ট্রেংথ আর *কমফোর্ট* একসাথে', sub: 'ল্যাপটপ কম্পার্টমেন্ট, ওয়াটারপ্রুফ ফ্যাব্রিক আর স্মুথ জিপার — প্রতিদিনের পথচলায় আত্মবিশ্বাসের সঙ্গী।',
    offers: '১৫ দিনের রিপ্লেসমেন্ট\nসারা বাংলাদেশে দ্রুত ডেলিভারি\nডেলিভারির সময় পেমেন্ট\nডেলিভারি চার্জ সম্পূর্ণ ফ্রি', cta: 'এখনই অর্ডার করুন',
    featTitle: 'কেন ASTRA ব্যাকপ্যাক?', whyTitle: 'REENLO-র প্রতিশ্রুতি', why: '১৫ দিনের রিপ্লেসমেন্ট গ্যারান্টি\n১ বছরের স্টিচিং ও জিপার ওয়ারেন্টি\nপণ্য হাতে পেয়ে মূল্য পরিশোধ\nসারা দেশে ফ্রি ডেলিভারি', freeShip: true, showPolicy: true };
  L = [...L, x]; kset('landings', L); setTimeout(lpAstraImgs, 6000); return L; };
async function lpAstraImgs() { try { const RX = /https:\/\/reenlo\.com\/wp-content\/[^\s"'<>]+/g; const pick = l => [...(String(l.layout || '').match(RX) || []), ...[l.logoImg, l.heroImg, ...(l.gallery || []), ...(l.banners || [])].filter(u => /^https:\/\/reenlo\.com\/wp-content\//.test(u || ''))];
  const urls = [...new Set((kget('landings', []) || []).flatMap(pick))]; if (!urls.length) return; const r = await lpFetchImgs(urls, ''); const sw = u => r.map[u] || u; if (!Object.keys(r.map).length) return;
  kset('landings', (kget('landings', []) || []).map(l => pick(l).length ? { ...l, layout: String(l.layout || '').replace(RX, sw), logoImg: sw(l.logoImg), heroImg: sw(l.heroImg), gallery: (l.gallery || []).map(sw), banners: (l.banners || []).map(sw) } : l));
  console.log('landing pictures: copied', Object.keys(r.map).length, r.fail.length ? 'failed ' + r.fail.length : ''); } catch (e) { console.error('landing images', e.message); } }
const landings = () => { let L = kget('landings', null); if (!L) { L = [LP_DEF]; kset('landings', L); } if (!kget('lp_astra_v1', 0)) L = lpAstraMigrate(L); if (!kget('cat_velox_v1', 0)) { kset('cat_velox_v1', 1); const C = kget('cats', []) || []; let m = C.find(x => x.slug === 'duffels-gym-bags-bags'); if (!m) { let id = 'duffel-gym-bag', k = 2; while (C.some(x => x.id === id)) id = 'duffel-gym-bag-' + k++; m = { id, name: 'Duffel & Gym Bag', parent: '', hero: 0, c: '#333333', img: '', slug: 'duffels-gym-bags-bags', oldSlugs: [] }; C.push(m); } if (!C.some(x => x.slug === 'velox-duffel')) { let id = 'velox-duffel', k = 2; while (C.some(x => x.id === id)) id = 'velox-duffel-' + k++; C.push({ id, name: 'Velox Duffel', parent: m.id, hero: 0, c: '#333333', img: '', slug: 'velox-duffel', oldSlugs: [] }); } kset('cats', C); }
 if (!kget('lp_zebra_nopol_v1', 0)) { kset('lp_zebra_nopol_v1', 1); L = L.map(x => /zebra/i.test(x.slug || '') ? { ...x, showPolicy: false, agree: '' } : x); kset('landings', L); } if (!kget('lp_astra_nopol_v1', 0)) { kset('lp_astra_nopol_v1', 1); kset('lp_astra_sig_v1', 1); L = L.map(x => /astra/i.test(x.slug || '') ? (x.slug === 'astra-bag' && x.style === 'signature' ? { ...x, on: false } : { ...x, showPolicy: false, agree: '' }) : x); kset('landings', L); } if (!kget('lp_cf_v1', 0)) { kset('lp_cf_v1', 1); L = [LP_DEF, ...L.filter(x => x.slug !== LP_DEF.slug)]; kset('landings', L); } if (!kget('lp_cf_v2', 0)) { kset('lp_cf_v2', 1); L = L.map(x => x.slug === 'travel-bag' ? { ...x, agree: '', font: 'Baloo Da 2' } : x); kset('landings', L); } return L.map(x => { const o = { ...LP_DEF, ...x }; for (const k of ['gallery', 'banners', 'pids']) if (!Array.isArray(o[k])) o[k] = String(o[k] || '').split('\n').map(y => y.trim()).filter(Boolean).map(y => k === 'pids' ? +y : y); for (const k of ['oldPrice', 'ctaEvery', 'defPid']) if (typeof o[k] === 'string') o[k] = Math.round(num(o[k])) || 0; return o; }); };
const landingBy = slug => landings().find(x => x.slug === slug && x.on);
const thxClean = (b, old) => { const o = { ...THX_DEF, ...(old || {}) }; for (const k of Object.keys(THX_DEF)) { if (!(k in b)) continue; const d = THX_DEF[k];
  if (typeof d === 'boolean') o[k] = !!b[k]; else if (typeof d === 'number') o[k] = Math.max(0, Math.min(12, Math.round(num(b[k])) || 0)); else o[k] = str(b[k], k === 'steps' ? 300 : 400); }
  const w = String(o.wa || '').replace(/\D/g, '').replace(/^0(1\d{9})$/, '880$1').replace(/^(1\d{9})$/, '880$1'); o.wa = /^8801\d{9}$/.test(w) ? w : ''; o.code = String(o.code || '').toUpperCase().trim(); return o; };
/* After-purchase offer: on the thank-you page the customer can add a product to the same order (one parcel, no delivery charge) for a few minutes. */
const UPS_DEF = { on: 0, mins: 10, dOn: 0, dType: 'amt', dVal: 0, max: 3, rules: {} };
const upsCfg = () => ({ ...UPS_DEF, ...(kget('upsell', {}) || {}) });
const upsClean = b => { const r = {}; for (const [k, v] of Object.entries(b.rules && typeof b.rules === 'object' ? b.rules : {}).slice(0, 60)) { const id = str(k, 60); const L = (Array.isArray(v) ? v : []).map(x => str(x, 60)).filter(Boolean).slice(0, 20); if (id && L.length) r[id] = L; }
  return { on: b.on ? 1 : 0, mins: Math.max(1, Math.min(60, Math.round(num(b.mins)) || 10)), dOn: b.dOn ? 1 : 0, dType: b.dType === 'pct' ? 'pct' : 'amt', dVal: Math.max(0, Math.min(b.dType === 'pct' ? 90 : 100000, Math.round(num(b.dVal)) || 0)), max: 3, rules: r }; };
const upsDisc = (c, price) => !c.dOn || !c.dVal ? 0 : Math.min(price - 1, c.dType === 'pct' ? Math.round(price * c.dVal / 100) : c.dVal);
const thanksPublic = () => { const t = { ...THX_DEF, ...(kget('thanks', {}) || {}) }; const c = t.code && all('coupons').find(x => x.code === t.code && x.on); return { ...t, code: c ? c.code : '' }; };
/* ---------- Brand: logos, favicon, share picture, colours, app icon (Website Content → Logo & Icon) ---------- */
const BRAND_DEF = { name: 'REENLO', tagline: 'Carry Your Confidence', logo: '', logoW: 0, logoH: 0, lh: 26, lhm: 26, icon: '', share: '', theme: '#A60002', app: 1, appName: 'REENLO', appShort: 'REENLO', bootLogo: 0, invLogo: '', lpLogo: '', adminLogo: '', loginLogo: '' };
const brandCfg = () => ({ ...BRAND_DEF, ...(kget('brand', {}) || {}) });
const brandVer = () => { const b = brandCfg(); return crypto.createHash('sha1').update([b.icon, b.theme, b.appName, b.appShort, b.app].join('|')).digest('hex').slice(0, 8); };
const PFEAT_DEF = [{ t: '1-Year Warranty', d: 'Reliable protection and peace of mind for your purchase.' }, { t: '100% Original', d: 'We provide only authentic and quality-verified products.' }, { t: '24/7 Support', d: 'Get assistance whenever you need it.' }, { t: 'Product Check', d: 'Check your product carefully before accepting delivery.' }, { t: '15-Day Replacement', d: 'Easy replacement within 15 days.' }, { t: 'Fast Delivery', d: 'Fast and secure delivery across Bangladesh.' }];
const settingsPublic = () => ({ brand: brandCfg(), fchat: (() => { const c = kget('fchat', {}) || {}; return c.on ? c : { on: 0 }; })(), landings: landings().filter(x => x.on), thanks: thanksPublic(), upsell: (() => { const c = upsCfg(); return { on: c.on, mins: c.mins, dOn: c.dOn, dType: c.dType, dVal: c.dVal, max: c.max, rules: c.rules }; })(), promise: kget('promise', []), coDesign: kget('codesign', 'std') === 'meta' ? 'meta' : 'std', flb: (() => { const f = kget('flb', null) || {}; return { prod: f.prod === 0 ? 0 : 1, co: f.co === 0 ? 0 : 1 }; })(), catSpin: kget('catSpin', 1), catSpeed: kget('catSpeed', 18), footer: kget('footer', {}), pages: kget('pages', {}), ann: kget('ann'), ship: kget('ship'), trust: kget('trust'), pfeat: (() => { const t = kget('pfeat', null); return Array.isArray(t) && t.length ? t : PFEAT_DEF; })(), tbox: (() => { const t = kget('tbox', null); return Array.isArray(t) && t.length ? t : ['15-Day Replacement', 'Check at door before paying', '100% genuine product', '{phone}']; })(), hero: kget('hero'), cats: kget('cats'), pay: { cod: kget('pay').cod, ssl: kget('pay').ssl && !!kget('ssl').store_id }, track: (() => { const c = cvcfg(); const g = c.mode === 'gtm' && /^GTM-[A-Z0-9]{4,12}$/.test(c.gtm); return { mode: g ? 'gtm' : 'builtin', gtm: g ? c.gtm : '', fb: !g && c.meta.on && c.meta.browser && /^\d{8,20}$/.test(c.meta.pixel) ? c.meta.pixel : '', tt: !g && c.tiktok.on && c.tiktok.browser && c.tiktok.pixel ? c.tiktok.pixel : '', ga: !g && c.ga4.on && c.ga4.browser && c.ga4.mid ? c.ga4.mid : '', aw: !g && c.gads.on && /^AW-\d+$/.test(c.gads.aw) ? c.gads.aw : '', awl: !g && c.gads.on ? c.gads.label : '', ev: c.ev, pur: c.trigger === 'Placed' && (g || c.ev.purchase) ? 1 : 0, srv: ['meta', 'tiktok'].some(k => cvReady(k, c[k])) ? 1 : 0 }; })() });
const productPublic = p => { const { cost, costBase, ...rest } = p; rest.vars = (p.vars || []).map(({ cost, ...v }) => v); if (rest.combos && typeof rest.combos === 'object') rest.combos = Object.fromEntries(Object.entries(rest.combos).map(([k, c]) => { const { cost, ...x } = c || {}; return [k, x]; })); return rest; };
/* What website visitors may see: never cost price, supplier/restock details or other internal fields. */
const storeData = () => ({ settings: settingsPublic(), products: all('products').filter(x => x.active && x.pub !== 0).map(productStore), reviews: all('reviews').filter(r => r.ok).map(({ phone, ...r }) => r), dims: kget('imgdim', {}) || {} });
const productStore = p => { const { rs, notes, log, ...rest } = productPublic(p); return rest; };
const exCr = o => o && o.ex ? Math.max(0, +o.ex.cr || 0) : 0;
const orderTotal = o => o.items.reduce((a, c) => a + c.price * c.qty, 0) + o.ship - (o.disc || 0) - exCr(o);
/* Exchange: the new order carries o.ex = { of: original order id, back: items coming back, why, cr: their value (credited), rcv, good }. */
const EX_WHY = ['Size', 'Colour', 'Defect / damaged', 'Did not like it', 'Wrong item sent', 'Other'];
function exSet(o, b, who) { if (b.ex === undefined && (b.src === undefined || str(b.src, 40) === 'Exchange')) return null; const want = (b.src !== undefined ? str(b.src, 40) : o.src) === 'Exchange' && b.ex && b.ex.of;
  if (!want) { if (o.ex && !o.ex.rcv) { const og = get('orders', o.ex.of); if (og) { og.exTo = (og.exTo || []).filter(x => x !== o.id); og.log.push(bdNow() + ' Exchange #' + o.id + ' unlinked (' + who + ')'); put('orders', og); } delete o.ex; } return null; }
  if (o.ex && o.ex.rcv) return null; const og = get('orders', +b.ex.of); if (!og || og.id === o.id) return 'Original order #' + b.ex.of + ' was not found.'; if (og.ex) return 'Order #' + og.id + ' is itself an exchange — link the first order instead.';
  const back = []; for (const r of Array.isArray(b.ex.back) ? b.ex.back : []) { const it = og.items.find(i => (r.pid ? i.pid === +r.pid : i.name === r.name) && String(i.v || '') === String(r.v || '')); const q = Math.min(Math.max(0, Math.round(num(r.qty))), it ? it.qty : 0); if (it && q) back.push({ pid: it.pid, v: it.v, name: it.name, img: it.img || '', qty: q, price: +it.price || 0, cost: +(it.cost ?? 0) || 0 }); }
  if (!back.length) return 'Choose at least one item the customer is sending back.';
  const sub = o.items.reduce((s, c) => s + c.price * c.qty, 0); const val = back.reduce((s, x) => s + x.price * x.qty, 0);
  const prev = o.ex && o.ex.of === og.id ? o.ex : null; o.ex = { of: og.id, back, why: EX_WHY.includes(b.ex.why) ? b.ex.why : 'Other', cr: Math.min(val, sub), val, at: prev ? prev.at : bdNow(), by: prev ? prev.by : who };
  if (!prev) { if (o.exOf && o.exOf !== og.id) { const old = get('orders', o.exOf); if (old) { old.exTo = (old.exTo || []).filter(x => x !== o.id); put('orders', old); } } o.exOf = og.id; og.exTo = [...new Set([...(og.exTo || []), o.id])]; og.log.push(bdNow() + ' 🔁 Exchanged — new order #' + o.id + ' (' + who + ')'); put('orders', og);
    const line = 'এক্সচেঞ্জ: পুরোনো পণ্য ফেরত আনবেন — ' + back.map(x => x.name + ' x' + x.qty).join(', '); if (!o.cn && !/এক্সচেঞ্জ/.test(o.snote || '')) o.snote = (line + (o.snote ? ' | ' + o.snote : '')).slice(0, 350); }
  return null; }
function priceItems(items, admin) {
  const out = [];
  for (const it of (Array.isArray(items) ? items : []).slice(0, 20)) {
    if (admin && it.custom) { const qty = Math.max(1, Math.min(999, Math.floor(num(it.qty)) || 1)); out.push({ pid: 0, custom: 1, name: str(it.name, 120) || 'Custom product', v: str(it.v, 40) || 'Custom', hex: '', img: '', sku: str(it.sku, 40), qty, price: Math.max(0, Math.round(num(it.price))), cost: Math.max(0, Math.round(num(it.cost))), free: 0 }); continue; }
    const p = get('products', it.pid); if (!p || !p.active) throw new Error('A product in your cart is no longer available.');
    const v = p.vars.find(x => x.n === it.v) || p.vars[0]; const qty = Math.max(1, Math.min(20, Math.floor(num(it.qty))));
    out.push({ pid: p.id, name: p.name, v: v.n, hex: v.hex, img: (v.imgs || [])[0] || '', qty, price: admin && it.price != null && it.price !== '' && num(it.price) >= 0 ? Math.round(num(it.price)) : v.price != null ? v.price : p.price, cost: v.cost != null ? v.cost : p.cost, free: p.freeShip ? 1 : 0 });
  }
  if (!out.length) throw new Error('Your cart is empty.');
  return out;
}
function couponCheck(code, sub, ship, phone) {
  if (!code) return { disc: 0 }; const c = all('coupons').find(x => x.code === String(code).toUpperCase().trim() && x.on);
  if (!c) return { error: 'This coupon code is not valid.' };
  if (c.lim && c.used >= c.lim) return { error: 'This coupon has reached its usage limit.' };
  if (sub < c.min) return { error: `This coupon needs a minimum order of ৳${c.min}.` };
  if (c.ret || c.once) { if (!phoneOk(String(phone || ''))) return { error: 'Please enter your phone number first — this coupon is linked to your number.' };
    const mine = all('orders').filter(o => o.phone === phone);
    if (c.ret && !mine.some(o => o.status === 'Delivered')) return { error: 'This coupon is for returning customers — it works on a number that has received an earlier order.' };
    if (c.once && mine.some(o => o.coupon === c.code && !['Cancelled', 'Returned'].includes(o.status))) return { error: 'This coupon has already been used with this phone number.' }; }
  return { disc: c.type === '%' ? Math.round(sub * c.val / 100) : c.type === 'ship' ? ship : Math.min(sub, c.val) };
}
const couponDisc = (code, sub, ship, phone) => couponCheck(code, sub, ship, phone).disc || 0;
function moveStock(items, sign, why, who) {
  for (const it of items) { const p = get('products', it.pid); if (!p) continue; const v = p.vars.find(x => x.n === it.v); if (!v || v.stock == null) continue; v.stock = Math.max(0, v.stock + sign * it.qty); put('products', p);
    put('stocklog', { id: nextId('stocklog'), at: bdNow(), pid: p.id, name: p.name, v: v.n, qty: sign * it.qty, why, who }); }
}

/* ---------- Steadfast ---------- */
const SF = 'https://portal.packzy.com/api/v1';
async function sfCall(method, p, body, dm) {
  const m = dm || dmSf(); const k = (m && m.cred) || {}; if (!k.key || !k.secret) throw new Error('Add the Steadfast API key and secret for ' + (m ? m.name : 'Steadfast') + ' in Courier Integration first.');
  const r = await fetch(SF + p, { method, headers: { 'Api-Key': k.key, 'Secret-Key': k.secret, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20000) });
  const j = await r.json().catch(() => ({})); if (!r.ok || (typeof j.status === 'number' && j.status !== 200)) throw new Error('Steadfast: ' + (j.message || j.errors && JSON.stringify(j.errors) || r.status)); return j;
}
async function sfSend(o, who) {
  if (o.cn) return o; const m = dmPick(o); if (!m) throw new Error('Add a delivery method in Courier Integration first.');
  if (m.slug !== 'steadfast') throw new Error(m.name + ' has no booking API here — book it in the ' + crName(m.slug) + ' panel and add the parcel ID.');
  const names = m.names ? o.items.map(i => i.name + (i.v && !/^(standard|default)$/i.test(i.v) && !String(i.name).toLowerCase().includes(String(i.v).toLowerCase()) ? ' (' + i.v + ')' : '') + ' x' + i.qty).join(', ') : '';
  const j = await sfCall('POST', '/create_order', { invoice: 'RN' + o.id, recipient_name: o.name, recipient_phone: o.phone, recipient_address: o.addr, cod_amount: o.pay === 'cod' || !o.paid ? Math.max(0, orderTotal(o) - (o.adv || 0)) : 0, note: String(o.snote || '').trim().slice(0, 500), ...(names ? { item_description: names.slice(0, 250) } : {}) }, m);
  o.dm = m.id; o.cour = m.name;
  o.cn = String(j.consignment?.consignment_id || ''); o.track = j.consignment?.tracking_code || ''; o.tlink = /^https:\/\/[^\s"'<>]+$/.test(String(j.consignment?.tracking_link || j.consignment?.tracking_url || '')) ? String(j.consignment.tracking_link || j.consignment.tracking_url) : ''; o.sentAt = bdNow(); if (o.list === 'web') { o.list = 'main'; o.approvedAt = bdNow(); o.approvedBy = who; } o.log.push(bdNow() + ' Sent to ' + m.name + ' ' + o.cn + ' (' + who + ')'); if (!['Confirmed', 'Processing', 'On Hold', 'Packed', 'Shipped', 'Delivered', 'Partial', 'Returned', 'Pending Return', 'Lost', 'Cancelled', 'Pending Cancel'].includes(o.status)) setStatus(o, 'Confirmed', who); put('orders', o); return o;
}
const SF_MAP = { delivered: 'Delivered', delivered_approval_pending: 'Delivered', partial_delivered: 'Partial', partial_delivered_approval_pending: 'Partial', cancelled: 'Pending Return', cancelled_approval_pending: 'Pending Return', hold: 'On Hold' };
// Courier returns always land in Pending Return; staff confirm receipt → Returned (stock comes back then).
const courierOk = (o, ns) => !(o.status === 'Returned' && ns === 'Pending Return') && !(['Delivered', 'Partial', 'Returned', 'Lost'].includes(o.status) && ['Shipped', 'On Hold'].includes(ns));
function sfApply(o, st, who) { const ns = SF_MAP[st]; if (ns && o.status !== ns && courierOk(o, ns)) { o.log.push(bdNow() + ' Steadfast: ' + st + ' → ' + ns + ' (' + who + ')'); if (ns === 'Returned') moveStock(o.items, +1, 'Returned #' + o.id, 'Steadfast'); o.status = ns; put('orders', o); return 1; } return 0; }


/* ---------- Courier integrations ---------- */
const CR = {
  steadfast: { name: 'Steadfast', fields: [['key', 'API Key'], ['secret', 'Secret Key', 1]] },
  pathao: { name: 'Pathao', fields: [['client_id', 'Client ID'], ['client_secret', 'Client Secret', 1], ['username', 'Merchant email'], ['password', 'Merchant password', 1], ['store_id', 'Store ID']], sandbox: 1 },
  redx: { name: 'RedX', fields: [['token', 'API Access Token', 1], ['store_id', 'Pickup Store ID']], sandbox: 1 },
  carrybee: { name: 'CarryBee', fields: [['client_id', 'Client ID'], ['client_secret', 'Client Secret', 1], ['client_context', 'Client Context'], ['store_id', 'Store ID']], sandbox: 1 },
  paperfly: { name: 'Paperfly', fields: [['username', 'Username'], ['password', 'Password', 1], ['api_key', 'Paperfly Key', 1]] },
  ecourier: { name: 'eCourier', fields: [['user_id', 'User ID'], ['api_key', 'API Key', 1], ['api_secret', 'API Secret', 1]], sandbox: 1 },
  deliverytiger: { name: 'Delivery Tiger', fields: [['merchant_id', 'Merchant ID'], ['api_key', 'API Key', 1]] },
  sundarban: { name: 'Sundarban Courier', fields: [['account', 'Account / Merchant ID'], ['api_key', 'API Key', 1]] },
  sa: { name: 'SA Paribahan', fields: [['account', 'Account / Merchant ID'], ['api_key', 'API Key', 1]] },
  karatoa: { name: 'Karatoa (KCS)', fields: [['account', 'Account / Merchant ID'], ['api_key', 'API Key', 1]] },
  janani: { name: 'Janani Express', fields: [['account', 'Account / Merchant ID'], ['api_key', 'API Key', 1]] },
};
const crName = slug => (CR[slug] || {}).name || slug;
function crAll() { const c = kget('couriers', {}) || {}; let ch = false;
  for (const k of Object.keys(CR)) { if (!c[k]) { c[k] = { on: k === 'steadfast' ? 1 : 0, mode: 'live', cred: {}, webhook: crypto.randomBytes(14).toString('hex'), log: [] }; ch = true; } }
  const sf = kget('steadfast') || {}; if (sf.webhook && c.steadfast.webhook !== sf.webhook) { c.steadfast.webhook = sf.webhook; ch = true; }
  if (ch) kset('couriers', c); return c; }
function crPublic() { const c = crAll(), sf = kget('steadfast') || {}; const out = {};
  for (const [k, d] of Object.entries(CR)) { const x = c[k]; const cred = k === 'steadfast' ? { key: sf.key, secret: sf.secret } : (x.cred || {});
    out[k] = { name: d.name, on: x.on ? 1 : 0, mode: x.mode || 'live', sandbox: d.sandbox ? 1 : 0, webhook: x.webhook, def: x.def ? 1 : 0,
      fields: d.fields.map(([f, l, sec]) => ({ f, l, sec: sec ? 1 : 0, v: cred[f] ? (sec ? '••••' + String(cred[f]).slice(-3) : cred[f]) : '' })),
      connected: d.fields.every(([f]) => cred[f]) ? 1 : 0, log: (x.log || []).slice(-15).reverse(), lastAt: x.lastAt || '' }; }
  return out; }
function crMap(st) { st = String(st || '').toLowerCase().replace(/[\s-]+/g, '_');
  if (/partial/.test(st)) return 'Partial';
  if (/cancel|return|fail|reject|undeliver/.test(st)) return 'Pending Return';
  if (/hold|reschedul/.test(st)) return 'On Hold';
  if (/deliver/.test(st) && !/out_?for|pending|attempt/.test(st)) return 'Delivered';
  if (/pick|transit|hub|sort|assign|out_?for|ship|dispatch|received|in_?review|approved|on_?the_?way/.test(st)) return 'Shipped';
  return ''; }
function crApply(o, slug, st, who) { const ns = slug === 'steadfast' ? (SF_MAP[st] || crMap(st)) : crMap(st); if (!ns || o.status === ns) return 0;
  if (!courierOk(o, ns)) return 0;
  o.log.push(bdNow() + ' ' + crName(slug) + ': ' + st + ' → ' + ns + ' (' + who + ')'); setStatus(o, ns, crName(slug)); put('orders', o); return 1; }
function crFind(b) { const pick = (...k) => { for (const x of k) { const v = x.split('.').reduce((a, y) => a && a[y], b); if (v != null && v !== '') return String(v); } return ''; };
  const cn = pick('consignment_id', 'consignmentId', 'tracking_id', 'trackingId', 'tracking_code', 'tracking_number', 'parcel_id', 'order_id', 'data.consignment_id', 'data.tracking_id', 'ID', 'id');
  const inv = pick('merchant_order_id', 'invoice', 'invoice_id', 'merchant_invoice_id', 'reference', 'ref', 'customer_order_id', 'data.merchant_order_id', 'data.invoice');
  const L = all('orders'); const n = +String(inv).replace(/^\D+/, '');
  return { o: (cn && L.find(x => x.cn && String(x.cn) === cn)) || (n && L.find(x => x.id === n)) || null, cn, inv,
    st: pick('status', 'delivery_status', 'order_status', 'event', 'current_status', 'parcel_status', 'data.status', 'data.order_status') }; }

/* ---------- Delivery methods: several accounts per courier, rules, live check, Steadfast login ---------- */
const SECKEY = (() => { const f = path.join(DATA_DIR, 'secret.key'); try { const k = fs.readFileSync(f); if (k.length === 32) return k; } catch (e) { } const k = crypto.randomBytes(32); try { fs.writeFileSync(f, k, { mode: 0o600 }); } catch (e) { } return k; })();
const encS = t => { if (!t) return ''; const iv = crypto.randomBytes(12); const c = crypto.createCipheriv('aes-256-gcm', SECKEY, iv); const e = Buffer.concat([c.update(String(t), 'utf8'), c.final()]); return 'v1:' + Buffer.concat([iv, c.getAuthTag(), e]).toString('base64'); };
const decS = t => { try { if (!t || !String(t).startsWith('v1:')) return ''; const b = Buffer.from(String(t).slice(3), 'base64'); const d = crypto.createDecipheriv('aes-256-gcm', SECKEY, b.subarray(0, 12)); d.setAuthTag(b.subarray(12, 28)); return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8'); } catch (e) { return ''; } };
const DM_ADV = { limit: 0, chIn: 0, chOut: 0, codPct: 0, alertH: 12 };
function dmAll() { let D = kget('dmethods', null);
  if (!D || !Array.isArray(D.list)) { const c = crAll(), sf = kget('steadfast') || {}; D = { list: [], rules: [], rr: 0, seq: 0 };
    for (const k of Object.keys(CR)) { const x = c[k]; const cred = k === 'steadfast' ? { key: sf.key || '', secret: sf.secret || '' } : (x.cred || {}); const has = Object.values(cred).some(Boolean);
      if (!(x.on || has || k === 'steadfast')) continue;
      D.list.push({ id: ++D.seq, name: crName(k), slug: k, on: x.on ? 1 : 0, pref: x.def ? 1 : 0, mode: x.mode || 'live', cred, webhook: x.webhook || crypto.randomBytes(14).toString('hex'), sfTok: '', login: { email: '', pw: '' }, note: '', names: 0, ...DM_ADV, log: x.log || [], lastAt: x.lastAt || '', check: null, legacy: 1 }); }
    if (!D.list.some(m => m.pref)) { const s = D.list.find(m => m.slug === 'steadfast' && m.on) || D.list[0]; if (s) s.pref = 1; }
    kset('dmethods', D); }
  return D; }
const dmSave = D => kset('dmethods', D);
const dmGet = id => dmAll().list.find(m => m.id === +id);
const dmSf = () => { const L = dmAll().list.filter(m => m.slug === 'steadfast' && m.on); return L.find(m => m.pref) || L[0] || null; };
const dmByName = n => dmAll().list.find(m => m.on && m.name === n);
const dmToday = id => { const d = bdToday(); return all('orders').filter(o => o.dm === id && String(o.sentAt || '').startsWith(d)).length; };
const dmFree = m => m && m.on && (!(+m.limit > 0) || dmToday(m.id) < +m.limit);
function dmRule(o) { const D = dmAll(); const cod = Math.max(0, orderTotal(o) - (o.adv || 0)); const addr = String(o.addr || '').toLowerCase();
  for (const r of D.rules || []) { if (r.zone && r.zone !== (o.zone || 'out')) continue; if (+r.codMin > 0 && cod < +r.codMin) continue; if (+r.codMax > 0 && cod > +r.codMax) continue;
    if (r.kw && !String(r.kw).toLowerCase().split(',').map(s => s.trim()).filter(Boolean).some(k => addr.includes(k))) continue;
    if (r.dm === 'rotate') { const L = D.list.filter(m => m.slug === 'steadfast' && dmFree(m)); if (!L.length) continue; D.rr = ((D.rr || 0) + 1) % L.length; dmSave(D); return L[D.rr]; }
    const m = D.list.find(x => x.id === +r.dm); if (m && m.on) return m; }
  return null; }
function dmPick(o) { let m = (o.dm && dmGet(o.dm)) || null; if (m && !m.on) m = null;
  if (!m) m = dmRule(o); if (!m && o.cour) m = dmByName(o.cour); if (!m) m = dmAll().list.find(x => x.on && x.pref) || dmSf();
  if (m && m.slug === 'steadfast' && !dmFree(m)) { const alt = dmAll().list.filter(x => x.slug === 'steadfast' && x.id !== m.id && dmFree(x)).sort((a, b) => b.pref - a.pref)[0]; if (!alt) throw new Error(m.name + ' reached its daily limit (' + m.limit + ') and no other Steadfast account is free.'); m = alt; }
  return m; }
function dmPublic() { const D = dmAll(); const now = Date.now();
  const list = D.list.map(m => { const d = CR[m.slug] || { name: m.slug, fields: [] }; const cred = m.cred || {};
    return { id: m.id, name: m.name, slug: m.slug, type: d.name, on: m.on ? 1 : 0, pref: m.pref ? 1 : 0, mode: m.mode || 'live', sandbox: d.sandbox ? 1 : 0, webhook: m.webhook, sfTok: m.sfTok ? '••••' + String(m.sfTok).slice(-3) : '',
      fields: d.fields.map(([f, l, sec]) => ({ f, l, sec: sec ? 1 : 0, v: cred[f] ? (sec ? '••••' + String(cred[f]).slice(-3) : cred[f]) : '' })), connected: d.fields.length && d.fields.every(([f]) => cred[f]) ? 1 : 0,
      login: { email: (m.login || {}).email || '', pw: (m.login || {}).pw ? 1 : 0 }, note: m.note || '', names: m.names ? 1 : 0, limit: +m.limit || 0, chIn: +m.chIn || 0, chOut: +m.chOut || 0, codPct: +m.codPct || 0, alertH: +m.alertH || 12,
      log: (m.log || []).slice(-15).reverse(), lastAt: m.lastAt || '', check: m.check || null, today: dmToday(m.id), legacy: m.legacy ? 1 : 0 }; });
  return { list, rules: D.rules || [], types: Object.entries(CR).map(([k, d]) => ({ slug: k, name: d.name, api: k === 'steadfast' ? 1 : 0, sandbox: d.sandbox ? 1 : 0 })), alerts: dmAlerts() }; }
/* shipped parcels for the courier alert: read only Shipped orders, and reuse the list until an order changes (or a minute passes) */
let dmShipC = { k: '', L: [] };
const dmShipped = () => { const k = OREV.ep + ':' + OREV.n + ':' + Math.floor(Date.now() / 60000); if (dmShipC.k !== k) dmShipC = { k, L: db.prepare("SELECT data FROM docs WHERE col='orders' AND json_extract(data,'$.status')='Shipped'").all().map(r => J(r.data)).filter(o => o && o.cn) }; return dmShipC.L; };
function dmAlerts() { const D = dmAll(); const out = []; const O = dmShipped().filter(o => gAgeMin(o.sentAt || o.date) < 5 * 1440);
  for (const m of D.list.filter(x => x.on)) { const n = O.filter(o => o.dm ? o.dm === m.id : (m.pref && m.slug === 'steadfast') || o.cour === m.name).length; if (!n) continue;
    const h = m.lastAt ? gAgeMin(m.lastAt) / 60 : Infinity; if (h > (+m.alertH || 12)) out.push({ id: m.id, name: m.name, parcels: n, hours: isFinite(h) ? Math.round(h) : null }); }
  return out; }
function dmLog(m, ok, msg) { m.log = [...(m.log || []), { at: bdNow(), ok: ok ? 1 : 0, msg: String(msg).slice(0, 160) }].slice(-30); m.lastAt = bdNow(); }
function dmHook(m, b) { const r = crFind(b); const D = dmAll(); const mm = D.list.find(x => x.id === m.id) || m;
  if (/integration|webhook_integration|test/i.test(String(b.event || b.type || b.notification_type || '')) && !r.o) { dmLog(mm, 1, 'Webhook verified'); dmSave(D); return; }
  let msg; if (r.o) { const o = r.o; if (!o.cour || o.cour === 'Self delivery') o.cour = mm.name; if (!o.dm) o.dm = mm.id; if (r.cn && !o.cn) o.cn = r.cn;
    const ch = +(b.delivery_charge ?? b.deliveryCharge ?? (b.data || {}).delivery_charge); if (isFinite(ch) && ch > 0) o.cchg = Math.round(ch);
    { const sst = String(b.status || b.delivery_status || r.st || '').toLowerCase(), ca = +(b.cod_amount ?? (b.data || {}).cod_amount); if (/partial/.test(sst) && isFinite(ca) && ca >= 0 && o.pcol === undefined) o.pcol = Math.round(ca); }
    const st = mm.slug === 'steadfast' ? String(b.status || b.delivery_status || r.st || '').toLowerCase() : r.st; const n = crApply(o, mm.slug, st, 'webhook'); if (!n) put('orders', o); msg = 'R' + o.id + ': ' + (st || '—') + (n ? ' → ' + o.status : ' (no change)'); }
  else msg = 'No matching order for ' + (r.cn || r.inv || 'payload') + (r.st ? ' · ' + r.st : '');
  dmLog(mm, !!r.o, msg); dmSave(D); }
/* Steadfast merchant-panel login (not an official API — used only for the customer rating) */
const SFJAR = new Map();
function sfCookies(res, jar) { const sc = typeof res.headers.getSetCookie === 'function' ? res.headers.getSetCookie() : String(res.headers.get('set-cookie') || '').split(/,(?=\s*[\w-]+=)/); for (const c of sc) { const kv = String(c).split(';')[0]; const i = kv.indexOf('='); if (i > 0) jar[kv.slice(0, i).trim()] = kv.slice(i + 1).trim(); } }
const jarH = jar => Object.entries(jar).map(([k, v]) => k + '=' + v).join('; ');
const SFU = 'https://steadfast.com.bd';
const SFUA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
async function sfGet(url, jar, extra) { let u = url; for (let i = 0; i < 6; i++) { const r = await fetch(u, { redirect: 'manual', headers: { 'User-Agent': SFUA, Accept: 'text/html,application/json;q=0.9,*/*;q=0.8', Cookie: jarH(jar), ...(extra || {}) }, signal: AbortSignal.timeout(20000) }); sfCookies(r, jar);
    const loc = r.headers.get('location'); if (r.status >= 300 && r.status < 400 && loc) { u = new URL(loc, u).href; continue; } return { r, url: u }; } throw new Error('Steadfast redirected too many times.'); }
const sfWhy = (r, h, url) => /just a moment|cf-chl|cloudflare/i.test(h) ? 'Steadfast blocked the server with a security check (Cloudflare, HTTP ' + r.status + ')' : 'HTTP ' + r.status + ' at ' + url.replace(SFU, '');
async function sfLogin(m, force) { const L = m.login || {}; const pw = decS(L.pw); if (!L.email || !pw) throw new Error('Add the Steadfast login email and password to ' + m.name + ' first.');
  const c = SFJAR.get(m.id); if (c && !force && Date.now() - c.t < 50 * 60e3) return c.jar; const jar = {};
  const { r, url } = await sfGet(SFU + '/login', jar); const h = await r.text();
  const tk = (h.match(/<input[^>]*name=["']_token["'][^>]*value=["']([^"']+)["']/i) || h.match(/<input[^>]*value=["']([^"']+)["'][^>]*name=["']_token["']/i) || h.match(/<meta[^>]*name=["']csrf-token["'][^>]*content=["']([^"']+)["']/i) || [])[1];
  const xs = jar['XSRF-TOKEN'] ? decodeURIComponent(jar['XSRF-TOKEN']) : '';
  if (!tk && !xs) throw new Error('Steadfast login page did not load as expected (' + sfWhy(r, h, url) + ').');
  const act = (h.match(/<form[^>]*action=["']([^"']*login[^"']*)["']/i) || [])[1]; const post = act ? new URL(act.replace(/&amp;/g, '&'), url).href : url;
  const pr = await fetch(post, { method: 'POST', redirect: 'manual', headers: { 'User-Agent': SFUA, 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'text/html,application/json', Cookie: jarH(jar), Referer: url, Origin: SFU, ...(xs ? { 'X-XSRF-TOKEN': xs } : {}) }, body: new URLSearchParams({ ...(tk ? { _token: tk } : {}), email: L.email, password: pw, remember: 'on' }).toString(), signal: AbortSignal.timeout(20000) }); sfCookies(pr, jar);
  const loc = String(pr.headers.get('location') || ''); let bad = pr.status >= 400 || /\/login/.test(loc);
  if (!bad && pr.status === 200) { const t = await pr.text(); bad = /name=["']password["']/i.test(t) && !/logout/i.test(t); }
  if (bad) throw new Error(pr.status === 419 ? 'Steadfast refused the login form (session expired, HTTP 419) — try Re-check again.' : pr.status === 429 ? 'Steadfast says too many login tries — wait a few minutes.' : 'Steadfast did not accept the login email or password (HTTP ' + pr.status + ').');
  SFJAR.set(m.id, { t: Date.now(), jar }); return jar; }
async function sfLoginFraud(phone) { const m = dmAll().list.find(x => x.slug === 'steadfast' && x.on && (x.login || {}).pw && x.pref) || dmAll().list.find(x => x.slug === 'steadfast' && x.on && (x.login || {}).pw); if (!m) throw new Error('No active Steadfast delivery method has a login saved.');
  const get = async jar => { const { r, url } = await sfGet(SFU + '/user/frauds/check/' + phone, jar, { Accept: 'application/json', 'X-Requested-With': 'XMLHttpRequest' }); const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch (e) { } return { r, url, t, j }; };
  let x = await get(await sfLogin(m)); if (!x.j || /\/login/.test(x.url)) x = await get(await sfLogin(m, true));
  const j = x.j; if (!j || typeof j !== 'object') throw new Error('Steadfast did not return rating data (' + (/\/login/.test(x.url) ? 'it asked to log in again' : sfWhy(x.r, x.t, x.url)) + ').');
  const n = v => { const k = +v; return isFinite(k) ? k : 0; }; const d = n(j.total_delivered ?? j.delivered ?? j.success ?? (j.data || {}).total_delivered), c = n(j.total_cancelled ?? j.cancelled ?? j.cancel ?? (j.data || {}).total_cancelled), t = d + c;
  const fr = Array.isArray(j.frauds) ? j.frauds : Array.isArray(j.total_fraud_reports) ? j.total_fraud_reports : []; const rep = fr.slice(0, 20).map(x => String((x && (x.details || x.comment || x.name)) || '').slice(0, 200)).filter(Boolean);
  const s = { total: t, success: d, cancel: c, ratio: t ? Math.round(d / t * 100) : null }; return { couriers: [{ key: 'steadfast', name: 'Steadfast', ...s }], summary: s, reports: rep }; }
/* ---------- External fraud check (BD Courier etc.) ---------- */
const FX_DEF = { provider: 'bdcourier', key: '', on: 0, auto: 1, hours: 24, url: '', header: 'Authorization', prefix: 'Bearer ', phoneField: 'phone', count: 0, day: '', today: 0, lastErr: '' };
const fxCfg = () => ({ ...FX_DEF, ...(kget('fraudapi', {}) || {}) });
const FX_N = { pathao: 'Pathao', steadfast: 'Steadfast', redx: 'RedX', paperfly: 'Paperfly', parceldex: 'Parceldex', carrybee: 'CarryBee', ecourier: 'eCourier', deliverytiger: 'Delivery Tiger', sundarban: 'Sundarban', sa: 'SA Paribahan', karatoa: 'Karatoa', janani: 'Janani', ahmed: 'Ahmed', leopard: 'Leopard', bahok: 'Bahok', 'e-desh': 'E-Desh', pidex: 'Pidex', delivery_tiger: 'Delivery Tiger' };
function fxNorm(j) { // tolerant parser: finds per-courier {total, success, cancel} objects anywhere in the JSON
  const num = v => { const n = +v; return isFinite(n) ? n : 0; };
  const rec = x => { if (!x || typeof x !== 'object' || Array.isArray(x)) return null; const t = x.total_parcel ?? x.total_parcels ?? x.total ?? x.total_order ?? x.totalOrders ?? x.total_delivery; const sc = x.success_parcel ?? x.success_parcels ?? x.success ?? x.delivered ?? x.success_delivery ?? x.successOrders; const c = x.cancelled_parcel ?? x.cancel_parcel ?? x.cancelled_parcels ?? x.cancel ?? x.cancelled ?? x.returned ?? x.return ?? x.cancelOrders;
    if (t == null && sc == null) return null; const tt = t != null ? num(t) : num(sc) + num(c); const ss = num(sc), cc = c != null ? num(c) : Math.max(0, tt - ss); return { total: tt, success: ss, cancel: cc, ratio: tt ? Math.round(ss / tt * 100) : null, logo: typeof x.logo === 'string' ? x.logo : '', label: x.name || '' }; };
  let couriers = [], summary = null, reports = [];
  const walk = (o, depth) => { if (!o || typeof o !== 'object' || depth > 4) return; if (Array.isArray(o)) { o.forEach(v => walk(v, depth + 1)); return; }
    for (const [k, v] of Object.entries(o)) { if (v && typeof v === 'object' && !Array.isArray(v)) { const r = rec(v) || (v.data && !/^(data|result|response)$/i.test(k) ? rec(v.data) : null); const kl = k.toLowerCase();
      if (r && /summary|overall|total/.test(kl)) summary = r; else if (r && !/^(data|result|courier_?data|couriers|response)$/.test(kl)) couriers.push({ key: kl, name: r.label || FX_N[kl] || k.replace(/_/g, ' ').replace(/\b\w/g, m => m.toUpperCase()), ...r }); else walk(v, depth + 1); }
      else if (Array.isArray(v) && /report/i.test(k)) reports = v.slice(0, 20).map(x => typeof x === 'string' ? x : (x.details || x.comment || x.message || x.note || JSON.stringify(x)).toString().slice(0, 200)); else if (Array.isArray(v)) walk(v, depth + 1); } };
  walk(j, 0); const seen = new Set(); couriers = couriers.filter(c => !seen.has(c.name) && seen.add(c.name));
  if (!summary) { const t = couriers.reduce((a, c) => a + c.total, 0), sc = couriers.reduce((a, c) => a + c.success, 0); summary = { total: t, success: sc, cancel: couriers.reduce((a, c) => a + c.cancel, 0), ratio: t ? Math.round(sc / t * 100) : null }; }
  return { couriers: couriers.sort((a, b) => b.total - a.total), summary, reports }; }
function fxHoorin(j) { const C = j.couriers || {}; const couriers = Object.entries(C).map(([k, x]) => { x = x || {}; const nm = FX_N[k] || k.replace(/\b\w/g, m => m.toUpperCase());
    const rate = x.delivery_rate == null ? null : Math.round(+x.delivery_rate); const note = x.status === 'disabled' ? 'Under maintenance' : x.status === 'temporarily_busy' ? 'Busy — try again' : x.status === 'no_data' ? 'No history' : (Array.isArray(x.details) && x.details[0] ? String(x.details[0]).slice(0, 120) : '');
    if (x.type === 'count') { const t = +x.total_parcels || 0; return { key: k, name: nm, total: t, success: +x.delivered_parcels || 0, cancel: +x.cancelled_parcels || 0, ratio: t ? (rate ?? Math.round((+x.delivered_parcels || 0) / t * 100)) : null, note, status: x.status }; }
    return { key: k, name: nm, rateOnly: 1, total: null, success: null, cancel: null, ratio: x.status === 'success' ? rate : null, cancelRate: x.cancellation_rate == null ? null : Math.round(+x.cancellation_rate), note, status: x.status }; });
  const o = j.overall || {}; const summary = { total: +o.verified_total_parcels || 0, success: +o.verified_delivered_parcels || 0, cancel: +o.verified_cancelled_parcels || 0, ratio: o.overall_score == null ? null : Math.round(+o.overall_score), label: o.summary_text || '' };
  const order = c => c.status === 'success' ? 0 : c.status === 'no_data' ? 1 : 2;
  return { couriers: couriers.sort((a, b) => order(a) - order(b) || (b.total || 0) - (a.total || 0)), summary, reports: [] }; }
const fxReady = c => !!(c.on && (c.key || c.provider === 'sflogin'));
async function fxCheck(phone, fresh) { const c = fxCfg(); if (!fxReady(c)) throw new Error('Fraud check API is not set up. Add the API key in Courier Integration.');
  const cache = kget('fraudcache', {}) || {}; const hit = cache[phone]; if (!fresh && hit && Date.now() - hit.t < (c.hours || 24) * 3600e3) return { ...hit.d, at: hit.at, cached: 1 };
  if (c.provider === 'sflogin') { const cfg = fxCfg(); const day = bdToday(); if (cfg.day !== day) { cfg.day = day; cfg.today = 0; } cfg.today++; cfg.count++; try { const d = await sfLoginFraud(phone); cfg.lastErr = ''; kset('fraudapi', cfg); return fxStore(phone, d); } catch (e) { cfg.lastErr = 'Steadfast login: ' + e.message; kset('fraudapi', cfg); throw new Error(cfg.lastErr); } }
  if (c.provider === 'hoorin') { let r; try { r = await fetch('https://plugin.hoorin.com/courier/api/v1/search?apiKey=' + encodeURIComponent(c.key) + '&searchTerm=' + phone + (fresh ? '&cache=off' : ''), { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(25000) }); } catch (e) { throw new Error('Could not reach Hoorin (' + (e.name === 'TimeoutError' ? 'timed out' : 'network error') + '). Try again.'); }
    const j = await r.json().catch(() => ({})); const cfg = fxCfg(); const day = bdToday(); if (cfg.day !== day) { cfg.day = day; cfg.today = 0; } cfg.today++; cfg.count++;
    if (!r.ok || j.success === false) { cfg.lastErr = 'Hoorin: ' + String(j.error || j.message || ('HTTP ' + r.status)).slice(0, 200); kset('fraudapi', cfg); throw new Error(cfg.lastErr === 'Hoorin: Invalid Key' ? 'Hoorin: Invalid API key' : cfg.lastErr); }
    cfg.lastErr = ''; kset('fraudapi', cfg); return fxStore(phone, fxHoorin(j)); }
  const url = c.provider === 'custom' ? c.url : 'https://api.bdcourier.com/courier-check'; if (!/^https:\/\//.test(url)) throw new Error('Custom API URL must start with https://');
  const h = { 'Content-Type': 'application/json', Accept: 'application/json' }; h[c.provider === 'custom' ? (c.header || 'Authorization') : 'Authorization'] = (c.provider === 'custom' ? (c.prefix ?? '') : 'Bearer ') + c.key;
  let r; try { r = await fetch(url, { method: 'POST', headers: h, body: JSON.stringify({ [c.provider === 'custom' ? (c.phoneField || 'phone') : 'phone']: phone }), signal: AbortSignal.timeout(15000) }); } catch (e) { throw new Error('Could not reach the fraud check service (' + (e.name === 'TimeoutError' ? 'timed out' : 'network error') + '). Try again.'); }
  const j = await r.json().catch(() => ({})); const cfg = fxCfg(); const day = bdToday(); if (cfg.day !== day) { cfg.day = day; cfg.today = 0; } cfg.today++; cfg.count++;
  if (!r.ok || j.status === 'error' || j.success === false) { cfg.lastErr = String(j.message || j.error || ('HTTP ' + r.status)).slice(0, 200); kset('fraudapi', cfg); throw new Error('Fraud API: ' + cfg.lastErr); }
  cfg.lastErr = ''; kset('fraudapi', cfg); return fxStore(phone, fxNorm(j)); }
function fxStore(phone, d) { const cache = kget('fraudcache', {}) || {}; const at = bdNow(); cache[phone] = { t: Date.now(), at, d }; const ks = Object.keys(cache); if (ks.length > 4000) ks.sort((a, b) => cache[a].t - cache[b].t).slice(0, ks.length - 4000).forEach(k => delete cache[k]); kset('fraudcache', cache); return { ...d, at, cached: 0 }; }
function fxCached(phone) { const h = (kget('fraudcache', {}) || {})[phone]; return h ? { ...h.d, at: h.at, cached: 1 } : null; }

/* ---------- Meta Ads (Marketing API) ---------- */
const MV_LIST = ['v24.0', 'v25.0', 'v23.0', 'v26.0', 'v22.0'];
const macc = () => kget('macc', []) || [];
const maccPub = () => macc().map(a => ({ ...a, token: a.token ? '••••' + a.token.slice(-4) : '', secret: a.secret ? '••••' : '' }));
const actNum = x => String(x || '').replace(/^act_/, '').replace(/\D/g, '');
async function mGet(a, path, params) {
  const q = new URLSearchParams(Object.entries({ ...(params || {}), access_token: a.token }).filter(([k, v]) => v !== undefined && v !== null && k !== 'appsecret_proof'));
  if (a.secret) q.set('appsecret_proof', crypto.createHmac('sha256', a.secret).update(a.token).digest('hex'));
  let vers = [kget('metaVer', MV_LIST[0]), ...MV_LIST.filter(v => v !== kget('metaVer', MV_LIST[0]))], last;
  for (const v of vers) {
    let r; try { r = await fetch('https://graph.facebook.com/' + v + '/' + path + '?' + q, { signal: AbortSignal.timeout(30000) }); } catch (e) { throw new Error('Could not reach Meta (' + (e.name === 'TimeoutError' ? 'timed out' : 'network error') + ')'); }
    const j = await r.json().catch(() => ({}));
    if (j.error) { last = j.error; if (/version|deprecated/i.test(j.error.message || '') || j.error.code === 2635) continue; const m = j.error.error_user_msg || j.error.message || 'Meta error'; throw new Error(j.error.code === 190 ? 'Access token is invalid or expired — create a new System User token.' : m); }
    if (v !== kget('metaVer', MV_LIST[0])) kset('metaVer', v); return j;
  }
  throw new Error((last && last.message) || 'Meta API version not available');
}
async function mPaged(a, path, params, max) { let out = [], j = await mGet(a, path, params), n = 0;
  while (j) { out = out.concat(j.data || []); if (!j.paging || !j.paging.next || ++n > (max || 40)) break; const u = new URL(j.paging.next); j = await mGet(a, path, { ...Object.fromEntries(u.searchParams), access_token: undefined, appsecret_proof: undefined }); }
  return out; }
const mAct = (arr, types) => { if (!Array.isArray(arr)) return 0; let best = 0; for (const t of types) { const f = arr.find(x => x.action_type === t); if (f) best = Math.max(best, +f.value || 0); } return best; };
const PUR = ['omni_purchase', 'purchase', 'offsite_conversion.fb_pixel_purchase', 'onsite_web_purchase'];
const mDays = (from, to) => { const out = []; const d = new Date(from + 'T00:00:00Z'), e = new Date(to + 'T00:00:00Z'); while (d <= e && out.length < 400) { out.push(d.toISOString().slice(0, 10)); d.setUTCDate(d.getUTCDate() + 1); } return out; };
const kvRange = db.prepare('SELECT k,v FROM kv WHERE k>=? AND k<=?');
async function metaSyncAcc(a, from, to) {
  const rows = await mPaged(a, 'act_' + a.id + '/insights', { level: 'ad', time_increment: '1', time_range: JSON.stringify({ since: from, until: to }), limit: '500',
    fields: 'campaign_id,campaign_name,adset_id,adset_name,ad_id,ad_name,spend,impressions,clicks,inline_link_clicks,actions,action_values' }, 200);
  const byDay = {}; for (const d of mDays(from, to)) byDay[d] = [];
  for (const r of rows) { const d = r.date_start; if (!byDay[d]) byDay[d] = [];
    byDay[d].push([r.campaign_id, r.campaign_name, r.adset_id, r.adset_name, r.ad_id, r.ad_name, +r.spend || 0, +r.impressions || 0, +r.clicks || 0, +r.inline_link_clicks || 0,
      mAct(r.actions, ['landing_page_view', 'omni_landing_page_view']), mAct(r.actions, ['omni_add_to_cart', 'add_to_cart', 'offsite_conversion.fb_pixel_add_to_cart']), mAct(r.actions, ['omni_initiated_checkout', 'initiate_checkout', 'offsite_conversion.fb_pixel_initiate_checkout']),
      mAct(r.actions, PUR), mAct(r.action_values, PUR), mAct(r.actions, ['onsite_conversion.messaging_conversation_started_7d'])]); }
  for (const [d, list] of Object.entries(byDay)) kset('mi:' + a.id + '|' + d, list);
  adIdxC.at = 0;
  try { const cs = await mPaged(a, 'act_' + a.id + '/campaigns', { fields: 'id,name,effective_status,daily_budget,lifetime_budget', limit: '500' }, 10);
    kset('mc:' + a.id, Object.fromEntries(cs.map(c => [c.id, { n: c.name, s: c.effective_status, b: +(c.daily_budget || c.lifetime_budget || 0) / 100 }]))); } catch (e) { }
  try { const inf = await mGet(a, 'act_' + a.id, { fields: 'name,currency,account_status,amount_spent,balance,spend_cap,is_prepay_account,timezone_name' }); kset('mai:' + a.id, { ...inf, at: bdNow() }); } catch (e) { }
  return rows.length; }
/* Names for Meta ad IDs (account, campaign, ad set, ad) from the data already synced — used to show where each order came from. */
let adIdxC = { at: 0, v: null };
function adIdx() { if (adIdxC.v && Date.now() - adIdxC.at < 10 * 60e3) return adIdxC.v; const c = {}, s = {}, a = {}, acc = {};
  for (const ac of macc()) { const inf = kget('mai:' + ac.id, {}) || {}; acc[ac.id] = ac.name || inf.name || ac.id;
    for (const [id, x] of Object.entries(kget('mc:' + ac.id, {}) || {})) c[id] = [x.n || '', ac.id];
    for (const r of kvRange.all('mi:' + ac.id + '|', 'mi:' + ac.id + '|~')) { let L; try { L = JSON.parse(r.v); } catch (e) { continue; } if (!Array.isArray(L)) continue;
      for (const x of L) { if (x[0]) c[x[0]] = [x[1] || (c[x[0]] || [])[0] || '', ac.id]; if (x[2]) s[x[2]] = [x[3] || '', x[0] || '']; if (x[4]) a[x[4]] = [x[5] || '', x[2] || '']; } } }
  adIdxC = { at: Date.now(), v: { c, s, a, acc } }; return adIdxC.v; }
let metaBusy = false;
async function metaSync(from, to, only) { if (metaBusy) throw new Error('A sync is already running — try again in a minute.'); metaBusy = true; const log = { at: bdNow(), from, to, res: [] };
  try { for (const a of macc().filter(x => x.active && x.token && (!only || x.id === only))) { try { const n = await metaSyncAcc(a, from, to); log.res.push({ id: a.id, name: a.name, ok: 1, n }); } catch (e) { log.res.push({ id: a.id, name: a.name, ok: 0, msg: e.message }); } } }
  finally { metaBusy = false; kset('msync', log); } return log; }
/* ---------- Ad platforms: shared storage (rows per account per day) ---------- */
// row: [cid, cname, setId, setName, adId, adName, spend, impr, clicks, linkClicks, lpv, atc, checkout, purchases, purchaseValue, messages]
const ADBUSY = {};
const PLAT = {
  meta: { n: 'Meta', acc: () => macc(), pub: () => maccPub(), mi: 'mi:', mc: 'mc:', mai: 'mai:', sync: 'msync', busy: () => metaBusy, ready: a => !!a.token, run: (f, t, o) => metaSync(f, t, o) },
  tiktok: { n: 'TikTok', acc: () => tacc(), pub: () => tacc(), mi: 'ti:', mc: 'tc:', mai: 'tai:', sync: 'tsync', busy: () => !!ADBUSY.tiktok, ready: a => !!ttTok(a), run: (f, t, o) => platSync('tiktok', f, t, o), syncAcc: (a, f, t) => ttSyncAcc(a, f, t) },
  google: { n: 'Google', acc: () => gacc(), pub: () => gacc(), mi: 'gi:', mc: 'gc:', mai: 'gai:', sync: 'gsync', busy: () => !!ADBUSY.google, ready: () => { const c = gcfg(); return !!(c.refresh && c.clientId); }, run: (f, t, o) => platSync('google', f, t, o), syncAcc: (a, f, t) => gSyncAcc(a, f, t) },
};
const addD = (d, n) => { const x = new Date(d + 'T00:00:00Z'); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
async function platSync(pk, from, to, only) { const P = PLAT[pk]; if (ADBUSY[pk]) throw new Error('A sync is already running — try again in a minute.'); ADBUSY[pk] = true; const log = { at: bdNow(), from, to, res: [] };
  try { for (const a of P.acc().filter(x => x.active && P.ready(x) && (!only || x.id === only))) { try { const n = await P.syncAcc(a, from, to); log.res.push({ id: a.id, name: a.name, ok: 1, n }); } catch (e) { log.res.push({ id: a.id, name: a.name, ok: 0, msg: e.message }); } } }
  finally { ADBUSY[pk] = false; kset(P.sync, log); } return log; }
function saveDays(P, id, from, to, byDay) { for (const d of mDays(from, to)) kset(P.mi + id + '|' + d, byDay[d] || []); }
function platDaily(pk, from, to) { const P = PLAT[pk]; const out = []; for (const a of P.acc()) { const rate = +a.rate || 130; const cur = (kget(P.mai + a.id, {}) || {}).currency || 'USD';
  for (const r of kvRange.all(P.mi + a.id + '|' + from, P.mi + a.id + '|' + to)) { const list = J(r.v) || []; const sp = list.reduce((x, y) => x + y[6], 0); if (!sp) continue;
    const usd = cur === 'BDT' ? sp / rate : sp; out.push({ plat: pk, date: r.k.split('|')[1], acc: a.id, name: a.name, usd: Math.round(usd * 100) / 100, rate, bdt: Math.round((cur === 'BDT' ? sp : sp * rate) * 100) / 100 }); } }
  return out; }
const metaDaily = (from, to) => platDaily('meta', from, to).sort((x, y) => y.date.localeCompare(x.date) || x.name.localeCompare(y.name));
const allAdDaily = (from, to) => Object.keys(PLAT).flatMap(k => platDaily(k, from, to)).sort((x, y) => y.date.localeCompare(x.date) || x.name.localeCompare(y.name));
function geoSimplify(j) { const F = (j && j.features) || []; let x0 = 1e9, x1 = -1e9, y0 = 1e9, y1 = -1e9; const sc = Math.cos(23.7 * Math.PI / 180); const P = ([lo, la]) => [(lo - 88) * sc * 100, (26.7 - la) * 100];
  const out = []; for (const f of F) { const g = f.geometry || {}; const polys = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : []; let d = '';
    for (const poly of polys) for (const ring of poly || []) { const pts = []; let lx = null, ly = null; for (const c of ring || []) { if (!Array.isArray(c) || c.length < 2) continue; const [x, y] = P(c); if (lx !== null && Math.hypot(x - lx, y - ly) < 0.6) continue; pts.push([x, y]); lx = x; ly = y; } if (pts.length < 3) continue; for (const [x, y] of pts) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); } d += 'M' + pts.map(p => p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join('L') + 'Z'; }
    if (!d) continue; const pr = f.properties || {}; const n = String(pr.ADM2_EN || pr.NAME_2 || pr.ADM2_NAME || pr.district || pr.District || pr.DISTRICT || pr.shapeName || pr.name || pr.NAME || Object.values(pr).filter(v => typeof v === 'string').join(' | ')).slice(0, 120); out.push({ n, d }); }
  return { f: out, vb: out.length ? [x0 - 4, y0 - 4, x1 - x0 + 8, y1 - y0 + 8].map(v => v.toFixed(1)).join(' ') : '0 0 10 10' }; }
function platData(pk, from, to, acc) { const P = PLAT[pk]; const ads = {}, daily = {}; const accs = P.acc().filter(a => !acc || a.id === acc);
  for (const a of accs) { const rate = +a.rate || 130; const cur = (kget(P.mai + a.id, {}) || {}).currency || 'USD'; const k = cur === 'BDT' ? 1 : rate; const cs = kget(P.mc + a.id, {}) || {};
    for (const r of kvRange.all(P.mi + a.id + '|' + from, P.mi + a.id + '|' + to)) { const d = r.k.split('|')[1]; const dd = daily[d] = daily[d] || { date: d, spend: 0, pur: 0, pval: 0, clk: 0, impr: 0 };
      for (const x of J(r.v) || []) { const key = a.id + ':' + (x[4] || (x[2] ? 's' + x[2] : 'c' + x[0])); const o = ads[key] = ads[key] || { acc: a.id, accName: a.name, cid: x[0], cn: x[1], sid: x[2], sn: x[3], aid: x[4], an: x[5], st: (cs[x[0]] || {}).s || '', bud: ((cs[x[0]] || {}).b || 0) * k, spend: 0, impr: 0, clk: 0, lclk: 0, lpv: 0, atc: 0, ic: 0, pur: 0, pval: 0, msg: 0 };
        o.spend += x[6] * k; o.impr += x[7]; o.clk += x[8]; o.lclk += x[9]; o.lpv += x[10]; o.atc += x[11]; o.ic += x[12]; o.pur += x[13]; o.pval += x[14] * k; o.msg += x[15] || 0;
        dd.spend += x[6] * k; dd.pur += x[13]; dd.pval += x[14] * k; dd.clk += x[8]; dd.impr += x[7]; } } }
  return { plat: pk, ads: Object.values(ads), daily: Object.values(daily).sort((x, y) => x.date.localeCompare(y.date)), accounts: P.pub().map(a => ({ ...a, info: kget(P.mai + a.id, null) })), sync: kget(P.sync, null), busy: P.busy() }; }
const metaData = (from, to, acc) => platData('meta', from, to, acc);

/* ---------- TikTok Ads (TikTok API for Business v1.3) ---------- */
const TT_API = 'https://business-api.tiktok.com/open_api/v1.3/';
const tcfg = () => kget('tcfg', {}) || {};
const tacc = () => kget('tacc', []) || [];
const ttTok = a => (a && a.token) || tcfg().token || '';
const ttId = x => String(x || '').replace(/\D/g, '');
async function tReq(token, path, params, post) {
  const q = new URLSearchParams(); if (!post) for (const [k, v] of Object.entries(params || {})) if (v !== undefined && v !== null) q.set(k, typeof v === 'object' ? JSON.stringify(v) : String(v));
  let r; try { r = await fetch(TT_API + path + (post ? '' : '?' + q), { method: post ? 'POST' : 'GET', headers: { 'Access-Token': token || '', 'Content-Type': 'application/json' }, body: post ? JSON.stringify(params) : undefined, signal: AbortSignal.timeout(30000) }); }
  catch (e) { throw new Error('Could not reach TikTok (' + (e.name === 'TimeoutError' ? 'timed out' : 'network error') + ')'); }
  const j = await r.json().catch(() => ({}));
  if (j.code !== 0) { const c = j.code, msg = String(j.message || ('HTTP ' + r.status));
    if ([40100, 40102, 40104, 40105].includes(c) || /access.?token/i.test(msg) && /invalid|expire|empty/i.test(msg)) throw new Error('TikTok access token is invalid or expired — press “Connect TikTok” again.');
    if (/permission|not authorized|no access/i.test(msg)) throw new Error('TikTok: this login has no access to the advertiser. Re-connect and tick this ad account. (' + msg + ')');
    throw new Error('TikTok: ' + msg); }
  return j.data || {}; }
const TT_BASE = ['campaign_id', 'campaign_name', 'adgroup_id', 'adgroup_name', 'ad_name', 'spend', 'impressions', 'clicks'];
const TT_EXTRA = ['complete_payment', 'value_per_complete_payment', 'initiate_checkout'];
async function ttReport(a, from, to) { let out = [], metrics = [...TT_BASE, ...TT_EXTRA];
  for (let s = from; s <= to;) { const e = addD(s, 29) < to ? addD(s, 29) : to; let page = 1, tp = 1;
    while (page <= tp && page <= 50) { let d;
      try { d = await tReq(ttTok(a), 'report/integrated/get/', { advertiser_id: a.id, report_type: 'BASIC', data_level: 'AUCTION_AD', dimensions: ['ad_id', 'stat_time_day'], metrics, start_date: s, end_date: e, page, page_size: 1000 }); }
      catch (err) { if (metrics.length > TT_BASE.length && /metric|field|param/i.test(err.message)) { metrics = TT_BASE; continue; } throw err; }
      out = out.concat(d.list || []); tp = (d.page_info || {}).total_page || 1; page++; }
    s = addD(e, 1); }
  return out; }
async function ttSyncAcc(a, from, to) { const P = PLAT.tiktok; const rows = await ttReport(a, from, to); const byDay = {};
  for (const r of rows) { const dm = r.dimensions || {}, m = r.metrics || {}; const d = String(dm.stat_time_day || '').slice(0, 10); if (!d) continue; const sp = +m.spend || 0, im = +m.impressions || 0; if (!sp && !im) continue;
    const pur = +m.complete_payment || 0; (byDay[d] = byDay[d] || []).push([String(m.campaign_id || ''), m.campaign_name || '', String(m.adgroup_id || ''), m.adgroup_name || '', String(dm.ad_id || ''), m.ad_name || '', sp, im, +m.clicks || 0, +m.clicks || 0, 0, 0, +m.initiate_checkout || 0, pur, pur * (+m.value_per_complete_payment || 0), 0]); }
  saveDays(P, a.id, from, to, byDay);
  try { let page = 1, tp = 1, cs = []; while (page <= tp && page <= 10) { const d = await tReq(ttTok(a), 'campaign/get/', { advertiser_id: a.id, page, page_size: 1000 }); cs = cs.concat(d.list || []); tp = (d.page_info || {}).total_page || 1; page++; }
    kset(P.mc + a.id, Object.fromEntries(cs.map(c => [String(c.campaign_id), { n: c.campaign_name, s: c.operation_status === 'ENABLE' ? 'ACTIVE' : (c.operation_status === 'DISABLE' ? 'PAUSED' : String(c.secondary_status || c.operation_status || '').replace(/^CAMPAIGN_STATUS_/, '')), b: c.budget_mode === 'BUDGET_MODE_INFINITE' ? 0 : +c.budget || 0 }]))); } catch (e) { }
  try { await ttInfo(a); } catch (e) { }
  return rows.length; }
async function ttInfo(a) { const d = await tReq(ttTok(a), 'advertiser/info/', { advertiser_ids: [a.id] }); const x = (d.list || [])[0]; if (!x) throw new Error('TikTok did not return this advertiser — check the Advertiser ID.');
  const inf = { name: x.name, currency: x.currency, status: x.status, balance: +x.balance || 0, timezone: x.timezone || x.display_timezone, at: bdNow() }; kset(PLAT.tiktok.mai + a.id, inf); return inf; }

/* ---------- Google Ads (Google Ads API, REST) ---------- */
const GV_LIST = ['v24', 'v25', 'v26', 'v23', 'v22'];
const gcfg = () => kget('gcfg', {}) || {};
const gacc = () => kget('gacc', []) || [];
const gId = x => String(x || '').replace(/\D/g, '');
let gTok = { t: '', exp: 0, rt: '' };
async function gAccess() { const c = gcfg(); if (!c.clientId || !c.clientSecret) throw new Error('Add the Google OAuth Client ID and Secret in Google Ads → Settings.'); if (!c.refresh) throw new Error('Press “Connect with Google” in Google Ads → Settings first.');
  if (gTok.t && gTok.exp > Date.now() + 60e3 && gTok.rt === c.refresh) return gTok.t;
  let r; try { r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ client_id: c.clientId, client_secret: c.clientSecret, refresh_token: c.refresh, grant_type: 'refresh_token' }), signal: AbortSignal.timeout(20000) }); }
  catch (e) { throw new Error('Could not reach Google (' + (e.name === 'TimeoutError' ? 'timed out' : 'network error') + ')'); }
  const j = await r.json().catch(() => ({})); if (!j.access_token) throw new Error(j.error === 'invalid_grant' ? 'Google sign-in expired or was removed — press “Connect with Google” again.' : j.error === 'invalid_client' ? 'Google Client ID or Client Secret is wrong.' : 'Google sign-in failed: ' + (j.error_description || j.error || ('HTTP ' + r.status)));
  gTok = { t: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000, rt: c.refresh }; return gTok.t; }
function gErr(err, status) { const s = JSON.stringify(err || {});
  if (/DEVELOPER_TOKEN_NOT_APPROVED/.test(s)) return 'Your developer token has Test access only. In Google Ads → Tools → API Center, apply for Basic (or Explorer) access.';
  if (/DEVELOPER_TOKEN_INVALID|DEVELOPER_TOKEN_PROHIBITED/.test(s)) return 'The Google Ads developer token is wrong — copy it again from API Center.';
  if (/USER_PERMISSION_DENIED/.test(s)) return 'This Google login can’t open the account. If it sits under a manager (MCC) account, set that manager ID as “Login customer ID”.';
  if (/CUSTOMER_NOT_ENABLED|CUSTOMER_NOT_ACTIVE/.test(s)) return 'This Google Ads account isn’t active yet (not set up, suspended or cancelled).';
  if (/CUSTOMER_NOT_FOUND|INVALID_CUSTOMER_ID/.test(s)) return 'Google Ads account not found — check the 10-digit Customer ID.';
  if (/NOT_ADS_USER/.test(s)) return 'The Google login you connected has no Google Ads account.';
  if (/SERVICE_DISABLED|has not been used in project|accessNotConfigured/.test(s)) return 'Turn on the “Google Ads API” in your Google Cloud project (APIs & Services → Library), then try again.';
  if (/OAUTH_TOKEN|UNAUTHENTICATED|invalid authentication/i.test(s)) return 'Google sign-in expired — press “Connect with Google” again.';
  const m = (((err || {}).details || []).flatMap(d => d.errors || []).map(e => e.message).filter(Boolean)[0]) || (err && err.message) || ('HTTP ' + status); return 'Google Ads: ' + String(m).slice(0, 220); }
async function gReq(path, bodyObj, login) { const c = gcfg(); const t = await gAccess(); // Google retired developer tokens on 9 Sep 2026: access now comes from the Cloud project, so the header is only sent when an old token is saved
  const h = { Authorization: 'Bearer ' + t, 'Content-Type': 'application/json' }; if (c.devToken) h['developer-token'] = c.devToken; const lc = gId(login === undefined ? c.loginCid : login); if (lc) h['login-customer-id'] = lc;
  const cur = kget('gadsVer', GV_LIST[0]); let last;
  for (const v of [cur, ...GV_LIST.filter(x => x !== cur)]) {
    let r; try { r = await fetch('https://googleads.googleapis.com/' + v + '/' + path, { method: bodyObj ? 'POST' : 'GET', headers: h, body: bodyObj ? JSON.stringify(bodyObj) : undefined, signal: AbortSignal.timeout(60000) }); }
    catch (e) { throw new Error('Could not reach Google Ads (' + (e.name === 'TimeoutError' ? 'timed out' : 'network error') + ')'); }
    const txt = await r.text(); let j = null; try { j = JSON.parse(txt); } catch (e) { }
    if (r.status === 404 && (!j || /version|deprecated|sunset/i.test(txt.slice(0, 2000)))) { last = 'Google Ads API ' + v + ' is not available'; continue; }
    const err = j && (Array.isArray(j) ? (j.find(x => x && x.error) || {}).error : j.error);
    if (!r.ok || err) throw new Error(gErr(err, r.status));
    if (v !== cur) kset('gadsVer', v); return j; }
  throw new Error(last || 'Google Ads API version not available'); }
async function gQuery(a, query) { const j = await gReq('customers/' + a.id + '/googleAds:searchStream', { query }, a.login || undefined); return (Array.isArray(j) ? j : [j]).flatMap(b => (b && b.results) || []); }
async function gSyncAcc(a, from, to) { const P = PLAT.google; const W = `segments.date BETWEEN '${from}' AND '${to}'`;
  const M = 'metrics.cost_micros, metrics.impressions, metrics.clicks, metrics.conversions, metrics.conversions_value';
  const ag = await gQuery(a, `SELECT campaign.id, campaign.name, ad_group.id, ad_group.name, segments.date, ${M} FROM ad_group WHERE ${W}`);
  const cp = await gQuery(a, `SELECT campaign.id, campaign.name, segments.date, ${M} FROM campaign WHERE ${W}`);
  const mv = r => { const m = r.metrics || {}; return [(+m.costMicros || 0) / 1e6, +m.impressions || 0, +m.clicks || 0, +m.conversions || 0, +m.conversionsValue || 0]; };
  const byDay = {}, sum = {};
  for (const r of ag) { const d = (r.segments || {}).date; const [sp, im, ck, cv, vv] = mv(r); if (!d || (!sp && !im)) continue; const cid = String(r.campaign.id);
    (byDay[d] = byDay[d] || []).push([cid, r.campaign.name, String(r.adGroup.id), r.adGroup.name, '', '', sp, im, ck, ck, 0, 0, 0, cv, vv, 0]);
    const s = sum[cid + '|' + d] = sum[cid + '|' + d] || [0, 0, 0, 0, 0]; s[0] += sp; s[1] += im; s[2] += ck; s[3] += cv; s[4] += vv; }
  for (const r of cp) { const d = (r.segments || {}).date; if (!d) continue; const cid = String(r.campaign.id); const v = mv(r), s = sum[cid + '|' + d] || [0, 0, 0, 0, 0]; const rest = v.map((x, i) => Math.max(0, x - s[i]));
    if (rest[0] > 0.009 || rest[1] > 0) (byDay[d] = byDay[d] || []).push([cid, r.campaign.name, '', 'Campaign-level (no ad groups — e.g. Performance Max)', '', '', rest[0], rest[1], rest[2], rest[2], 0, 0, 0, rest[3], rest[4], 0]); }
  saveDays(P, a.id, from, to, byDay);
  try { const cs = await gQuery(a, "SELECT campaign.id, campaign.name, campaign.status, campaign.advertising_channel_type, campaign_budget.amount_micros FROM campaign WHERE campaign.status != 'REMOVED'");
    kset(P.mc + a.id, Object.fromEntries(cs.map(r => [String(r.campaign.id), { n: r.campaign.name, s: r.campaign.status === 'ENABLED' ? 'ACTIVE' : String(r.campaign.status || ''), t: r.campaign.advertisingChannelType || '', b: (+((r.campaignBudget || {}).amountMicros) || 0) / 1e6 }]))); } catch (e) { }
  try { await gInfo(a); } catch (e) { }
  return ag.length + cp.length; }
async function gInfo(a) { const r = (await gQuery(a, 'SELECT customer.descriptive_name, customer.currency_code, customer.time_zone, customer.manager, customer.status FROM customer LIMIT 1'))[0] || {}; const c = r.customer || {};
  const inf = { name: c.descriptiveName || '', currency: c.currencyCode || 'USD', timezone: c.timeZone || '', manager: !!c.manager, status: c.status || '', at: bdNow() }; kset(PLAT.google.mai + a.id, inf); return inf; }
async function gFind() { const j = await gReq('customers:listAccessibleCustomers', null, ''); const ids = (j.resourceNames || []).map(x => x.split('/')[1]).slice(0, 20); const out = [], seen = new Set();
  for (const id of ids) { try { const inf = await gInfo({ id, login: id }); if (!inf.manager) { if (!seen.has(id)) { seen.add(id); out.push({ id, name: inf.name, currency: inf.currency, login: '' }); } continue; }
      const kids = await gQuery({ id, login: id }, 'SELECT customer_client.id, customer_client.descriptive_name, customer_client.currency_code, customer_client.manager, customer_client.status FROM customer_client WHERE customer_client.level <= 1');
      for (const k of kids) { const cc = k.customerClient || {}; const cid = String(cc.id || ''); if (!cid || cc.manager || seen.has(cid)) continue; seen.add(cid); out.push({ id: cid, name: cc.descriptiveName || cid, currency: cc.currencyCode || '', login: id, status: cc.status || '' }); } }
    catch (e) { out.push({ id, name: '(' + e.message + ')', err: 1 }); } }
  return out; }

/* ---------- OAuth for TikTok & Google ---------- */
function oauthStart(pk, req) { const s = crypto.randomBytes(18).toString('hex'); const redirect = originOf(req) + '/api/oauth/' + pk; kset('oauth:' + pk, { s, t: Date.now(), redirect }); return { s, redirect }; }
function oauthPage(res, ok, msg) { const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>REENLO</title><body style="font-family:system-ui,sans-serif;display:grid;place-items:center;min-height:90vh;margin:0;background:#f8f5f5"><div style="background:#fff;padding:28px 32px;border-radius:14px;max-width:420px;text-align:center;box-shadow:0 4px 24px #0001"><div style="font-size:40px">${ok ? '✅' : '⚠️'}</div><h2 style="color:#A60002;margin:8px 0">${ok ? 'Connected' : 'Could not connect'}</h2><p style="color:#444">${String(msg).replace(/[<>&]/g, '')}</p><a href="/admin" style="display:inline-block;margin-top:10px;background:#A60002;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">Back to REENLO admin</a></div></body>`;
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' }); res.end(html); }
async function oauthCallback(pk, q, res) { const st = kget('oauth:' + pk, null); if (!st || st.s !== q.get('state') || Date.now() - st.t > 30 * 60e3) return oauthPage(res, 0, 'This sign-in link expired. Go back to the admin and press Connect again.');
  kset('oauth:' + pk, null);
  try {
    if (pk === 'tiktok') { const c = tcfg(); const code = q.get('auth_code') || q.get('code'); if (!code) throw new Error('TikTok did not send an authorization code.');
      const d = await tReq('', 'oauth2/access_token/', { app_id: c.appId, secret: c.secret, auth_code: code }, true); if (!d.access_token) throw new Error('TikTok did not return an access token.');
      c.token = d.access_token; c.connectedAt = bdNow(); kset('tcfg', c); const L = tacc(); let added = 0;
      for (const id of (d.advertiser_ids || []).map(ttId)) { if (L.some(x => x.id === id)) continue; let name = 'TikTok ' + id; try { const inf = await ttInfo({ id, token: c.token }); name = inf.name || name; } catch (e) { } L.push({ id, name, rate: 130, active: 1, added: bdNow() }); added++; }
      kset('tacc', L); logAct('TikTok', 'Connected TikTok Ads (' + (d.advertiser_ids || []).length + ' ad accounts)');
      return oauthPage(res, 1, 'TikTok Ads is connected' + (added ? ' and ' + added + ' ad account' + (added > 1 ? 's were' : ' was') + ' added' : '') + '. Open TikTok Ads in the admin and press “Sync from TikTok”.'); }
    if (pk === 'google') { const c = gcfg(); const code = q.get('code'); if (!code) throw new Error(q.get('error') === 'access_denied' ? 'Access was not allowed on the Google screen.' : 'Google did not send an authorization code.');
      const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ code, client_id: c.clientId, client_secret: c.clientSecret, redirect_uri: st.redirect, grant_type: 'authorization_code' }), signal: AbortSignal.timeout(20000) });
      const j = await r.json().catch(() => ({})); if (!j.refresh_token) throw new Error(j.error_description || j.error || 'Google did not return a refresh token. Remove REENLO from myaccount.google.com → Security → Third-party access, then connect again.');
      c.refresh = j.refresh_token; c.connectedAt = bdNow(); kset('gcfg', c); gTok = { t: '', exp: 0, rt: '' }; logAct('Google', 'Connected Google Ads');
      return oauthPage(res, 1, 'Google Ads is connected. In the admin, open Google Ads → Settings → “Find my accounts” to add your ad accounts.'); }
  } catch (e) { return oauthPage(res, 0, e.message); }
  return oauthPage(res, 0, 'Unknown platform'); }

setInterval(() => { const t = bdToday(); const f = new Date(Date.now() + 6 * 3600e3 - 2 * 864e5).toISOString().slice(0, 10);
  for (const [k, P] of Object.entries(PLAT)) if (P.acc().some(a => a.active && P.ready(a))) P.run(f, t).catch(() => { }); }, 3 * 3600e3);
/* ---------- Marketing: WhatsApp API · WhatsApp QR · SMS · templates · automation · campaigns ---------- */
db.exec('CREATE TABLE IF NOT EXISTS msent (k TEXT PRIMARY KEY, at TEXT)');
db.exec('CREATE TABLE IF NOT EXISTS mq (id INTEGER PRIMARY KEY AUTOINCREMENT, due INTEGER, data TEXT)');
const MK_DEF = { order: ['wa', 'qr', 'sms'], quiet: { on: 1, from: 22, to: 8, orders: 0 }, bkash: '', eta: '২–৩ দিনের', hotline: '09643221188', review: '', skip: ['Duplicate Order', 'Fraudulent Order', 'Wrong Number'],
  wa: { on: 0, token: '', phoneId: '', wabaId: '', lang: 'bn', verify: '' }, qr: { on: 0, send: 1, gap: 12 }, sms: { on: 0, fb: 1, provider: 'bulksmsbd', key: '', sender: '', url: '', method: 'GET', body: '', ok: '' },
  cost: { sms: 0.35, waU: 0.5, waM: 9 } };
const D_ME = u => String(u.name || 'আপনি').split(/\s+/)[0];
const mcfg = () => { const c = kget('mkt', {}) || {}; const o = { ...MK_DEF, ...c }; for (const k of ['wa', 'qr', 'sms', 'quiet', 'cost']) o[k] = { ...MK_DEF[k], ...(c[k] || {}) }; if (!o.wa.verify) { o.wa.verify = crypto.randomBytes(9).toString('hex'); kset('mkt', o); } return o; };
const MK_V = ['product', 'price', 'name', 'id', 'total', 'cod', 'items', 'courier', 'tracking', 'track_link', 'reason', 'advance', 'bkash', 'eta', 'date', 'review_link', 'kept_items', 'link', 'hotline', 'last_product'];
const MK_TPL = [
  ['new', 'Order received', 'order', 'প্রিয় {name}, REENLO-তে অর্ডারের জন্য ধন্যবাদ! আপনার অর্ডার #{id} আমরা পেয়েছি, মোট ৳{total}। কনফার্ম করতে আমাদের প্রতিনিধি শিগগিরই আপনাকে কল করবেন।', 'REENLO: অর্ডার #{id} পেয়েছি, মোট ৳{total}। কনফার্মের জন্য কল করা হবে।'],
  ['noans', 'Call not answered', 'order', 'প্রিয় {name}, আপনার অর্ডার #{id} কনফার্ম করতে আমরা কল করেছিলাম কিন্তু পাইনি। অনুগ্রহ করে {hotline} নম্বরে কল দিন বা এই মেসেজের রিপ্লাই দিন।', 'REENLO: কল করে পাইনি। অর্ডার #{id} কনফার্ম করতে {hotline}-এ কল দিন।'],
  ['advance', 'Advance payment needed', 'order', 'প্রিয় {name}, অর্ডার #{id} কনফার্ম করতে ৳{advance} অগ্রিম প্রয়োজন। bKash ({bkash}) নম্বরে Send Money করে Transaction ID রিপ্লাই দিন। ধন্যবাদ।', 'REENLO: অর্ডার #{id}-এ ৳{advance} অগ্রিম bKash {bkash}-এ পাঠান।'],
  ['hold', 'Order on hold', 'order', 'প্রিয় {name}, আপনার অনুরোধে অর্ডার #{id} আপাতত হোল্ডে রাখা হয়েছে। পাঠাতে চাইলে {hotline} নম্বরে জানাবেন।', 'REENLO: অর্ডার #{id} হোল্ডে রাখা হয়েছে। পাঠাতে চাইলে {hotline}-এ জানান।'],
  ['confirmed', 'Order confirmed', 'order', 'প্রিয় {name}, আপনার অর্ডার #{id} কনফার্ম হয়েছে ✅ পণ্য: {items}। ডেলিভারির সময় পরিশোধ করবেন ৳{cod}। আনুমানিক {eta} মধ্যে পৌঁছে যাবে। ধন্যবাদ।', 'REENLO: অর্ডার #{id} কনফার্ম। ডেলিভারিতে ৳{cod}। ধন্যবাদ!'],
  ['preorder', 'Pre-order confirmed', 'order', 'প্রিয় {name}, আপনার প্রি-অর্ডার #{id} নেওয়া হয়েছে। স্টকে আসামাত্র পাঠিয়ে দেব, সম্ভাব্য সময় {date}। ধন্যবাদ।', 'REENLO: প্রি-অর্ডার #{id} নেওয়া হয়েছে। স্টকে এলেই পাঠাব।'],
  ['rts', 'Packed (RTS)', 'order', 'প্রিয় {name}, আপনার অর্ডার #{id}-এর পার্সেল প্যাক হয়ে গেছে 📦 শিগগিরই কুরিয়ারে দেওয়া হবে।', 'REENLO: অর্ডার #{id} প্যাক হয়েছে, শিগগির কুরিয়ারে যাবে।'],
  ['shipped', 'Handed to courier', 'order', 'প্রিয় {name}, আপনার পার্সেল #{id} {courier}-এ দেওয়া হয়েছে 🚚 ট্র্যাকিং: {track_link} । ডেলিভারিম্যান কল দিলে ধরবেন, ৳{cod} রেডি রাখুন।', 'REENLO: পার্সেল {courier}-এ, কোড {tracking}। ৳{cod} রেডি রাখুন।'],
  ['delivered', 'Delivered', 'order', 'প্রিয় {name}, আপনার পার্সেল পৌঁছে গেছে ✅ REENLO বেছে নেওয়ার জন্য ধন্যবাদ। Carry Your Confidence. আপনার মতামত দিন: {review_link} ।', 'REENLO: পার্সেল পৌঁছে গেছে। ধন্যবাদ! Carry Your Confidence.'],
  ['partial', 'Partly delivered', 'order', 'প্রিয় {name}, আপনি {kept_items} রেখেছেন, বাকি পণ্য ফেরত এসেছে। কোনো সমস্যা হলে {hotline} নম্বরে জানাবেন।', 'REENLO: আংশিক ডেলিভারি হয়েছে। সমস্যা হলে {hotline}-এ জানান।'],
  ['preturn', 'Coming back (return)', 'order', 'প্রিয় {name}, পার্সেল #{id} ডেলিভারি করা যায়নি, তাই ফেরত আসছে। ভুল হয়ে থাকলে ২৪ ঘণ্টার মধ্যে {hotline} নম্বরে কল দিন, আবার পাঠিয়ে দেব।', 'REENLO: পার্সেল #{id} ফেরত আসছে। ভুল হলে {hotline}-এ কল দিন।'],
  ['cancelled', 'Order cancelled', 'order', 'প্রিয় {name}, আপনার অর্ডার #{id} বাতিল করা হয়েছে। কারণ: {reason}। আবার অর্ডার করতে ভিজিট করুন: {link} ।', 'REENLO: অর্ডার #{id} বাতিল হয়েছে। কারণ: {reason}।'],
  ['abandoned', 'Incomplete checkout', 'promo', 'প্রিয় {name}, আপনার কার্টে {items} রয়ে গেছে 🛍️ অর্ডার শেষ করতে এখানে যান: {link} । প্রশ্ন থাকলে {hotline}।', 'REENLO: কার্টে {items} রয়ে গেছে। অর্ডার করুন: {link}'],
  ['review', 'Ask for a review', 'order', 'প্রিয় {name}, REENLO-র পণ্যটি কেমন লাগছে? ১ মিনিটে আপনার মতামত দিন: {review_link} । ধন্যবাদ!', 'REENLO: পণ্যটি কেমন লাগছে? মতামত দিন: {review_link}'],
  ['rebuy', 'Come back offer', 'promo', 'প্রিয় {name}, আবার আপনাকে পেলে খুশি হব! নতুন কালেকশন দেখুন: {link} । Carry Your Confidence.', 'REENLO: নতুন কালেকশন এসেছে! দেখুন: {link}'],
  ['offer', 'Offer / discount', 'promo', 'প্রিয় {name}, শুধু আপনার জন্য REENLO-তে বিশেষ ছাড় 🎉 অফার দেখুন: {link} । সীমিত সময়ের জন্য।', 'REENLO: বিশেষ ছাড় চলছে! দেখুন: {link}'],
  ['newarrival', 'New arrival', 'promo', 'প্রিয় {name}, REENLO-তে এসেছে নতুন কালেকশন 👜 সবার আগে দেখুন: {link} । Carry Your Confidence.', 'REENLO: নতুন কালেকশন এসেছে! দেখুন: {link}'],
  ['wo_noans', 'Web order · Can’t reach on phone', 'order', 'আসসালামু আলাইকুম {name}, REENLO থেকে বলছি। আপনি {days} আগে ({order_date}) আমাদের কাছে একটি অর্ডার করেছেন।\nঅর্ডার নম্বর: #{id}\nপণ্য: {items}\nমোট: ৳{total} (ক্যাশ অন ডেলিভারি)\nঅর্ডারটি কনফার্ম করতে কয়েকবার কল করেও আপনাকে পাইনি, তাই WhatsApp-এ মেসেজ করলাম। অর্ডারটি পাঠাব কি না, এখানে রিপ্লাই দিয়ে জানালে খুশি হব। ধন্যবাদ।', 'REENLO: অর্ডার #{id} ({items}, ৳{total}) কনফার্ম করতে কল করে পাইনি। পাঠাব কি না জানাতে কল বা রিপ্লাই দিন: {hotline}'],
  ['wo_last', 'Web order · Last reminder', 'order', 'প্রিয় {name}, আপনার অর্ডার #{id} ({items}, ৳{total}) এখনো কনফার্ম হয়নি। আজকের মধ্যে উত্তর না পেলে অর্ডারটি বাতিল হয়ে যাবে। পণ্যটি নিতে চাইলে শুধু "হ্যাঁ" লিখে পাঠান। ধন্যবাদ — REENLO', 'REENLO: অর্ডার #{id} আজ কনফার্ম না করলে বাতিল হবে। নিতে চাইলে রিপ্লাই/কল করুন: {hotline}'],
  ['wo_advdel', 'Web order · Advance (delivery charge)', 'order', 'প্রিয় {name}, আপনার অর্ডার #{id} ({items}, মোট ৳{total}) কনফার্ম করতে শুধু ডেলিভারি চার্জ ৳{delivery} অগ্রিম পাঠাতে অনুরোধ করছি।\nbKash/Nagad: {bkash}\nপাঠিয়ে Transaction ID বা স্ক্রিনশট এখানে দিন। বাকি টাকা পণ্য হাতে পেয়ে দেবেন। ধন্যবাদ — REENLO', 'REENLO: অর্ডার #{id} কনফার্ম করতে ডেলিভারি চার্জ ৳{delivery} অগ্রিম পাঠান। bKash/Nagad: {bkash}'],
  ['wo_advamt', 'Web order · Advance (amount)', 'order', 'প্রিয় {name}, আপনার অর্ডার #{id} ({items}, মোট ৳{total}) কনফার্ম করতে ৳{advance} অগ্রিম প্রয়োজন।\nbKash/Nagad: {bkash}\nপাঠিয়ে Transaction ID বা স্ক্রিনশট এখানে দিন। বাকি টাকা পণ্য হাতে পেয়ে দেবেন। ধন্যবাদ — REENLO', 'REENLO: অর্ডার #{id} কনফার্ম করতে ৳{advance} অগ্রিম পাঠান। bKash/Nagad: {bkash}'],
  ['wo_addr', 'Web order · Full address needed', 'order', 'প্রিয় {name}, আপনার অর্ডার #{id} ({items}) পাঠাতে পুরো ঠিকানা দরকার — বাসা/রোড, এলাকা, থানা ও জেলা। অনুগ্রহ করে এখানে লিখে পাঠান। ধন্যবাদ — REENLO', 'REENLO: অর্ডার #{id} পাঠাতে পুরো ঠিকানা (এলাকা, থানা, জেলা) রিপ্লাই করুন।'],
  ['wo_variant', 'Web order · Check colour / size', 'order', 'প্রিয় {name}, আপনার অর্ডার #{id}-এ আপনি নিয়েছেন: {items}। রং ও সাইজ ঠিক আছে কি না একবার নিশ্চিত করবেন? চাইলে বদলেও দিতে পারি। ধন্যবাদ — REENLO', 'REENLO: অর্ডার #{id} ({items}) — রং/সাইজ ঠিক আছে কি না জানান।'],
  ['wo_nostock', 'Web order · Out of stock', 'order', 'প্রিয় {name}, দুঃখিত — আপনার অর্ডার #{id}-এর {items} এই মুহূর্তে স্টকে নেই। একই রকম আরেকটি মডেল পাঠাতে পারি, অথবা স্টকে এলে পাঠাব। কোনটা চান জানাবেন। — REENLO', 'REENLO: দুঃখিত, {items} এখন স্টকে নেই। বিকল্প চাইলে জানান: {hotline}'],
  ['wo_confirm', 'Web order · Confirmed', 'order', 'প্রিয় {name}, আপনার অর্ডার #{id} কনফার্ম হয়েছে ✅\nপণ্য: {items}\nমোট: ৳{total}\n২–৩ দিনের মধ্যে ডেলিভারি পাবেন। Carry Your Confidence — REENLO', 'REENLO: অর্ডার #{id} কনফার্ম হয়েছে। মোট ৳{total}। শিগগিরই ডেলিভারি পাবেন।'],
  ['wo_dup', 'Web order · Two orders from one number', 'order', 'প্রিয় {name}, আপনার নম্বর থেকে আমাদের কাছে দুটি অর্ডার এসেছে। দুটোই রাখবেন, নাকি একটা? জানালে সেই অনুযায়ী পাঠাব। ধন্যবাদ — REENLO', 'REENLO: আপনার নম্বর থেকে দুটি অর্ডার এসেছে। দুটোই রাখবেন কি না জানান।'],
  ['wi_left', 'Incomplete · Order not finished', 'order', 'প্রিয় {name}, আপনি REENLO-তে {items} বেছে রেখেছিলেন (৳{total}), কিন্তু অর্ডারটি শেষ হয়নি। এখনই নিতে চাইলে এখানে "হ্যাঁ" লিখুন — আমরা নিজেরাই অর্ডার করে দেব। অথবা এখানে অর্ডার করুন: {link}', 'REENLO: আপনার বেছে রাখা {items} এখনো আছে। অর্ডার করুন: {link}'],
  ['wi_help', 'Incomplete · Need help?', 'order', 'প্রিয় {name}, REENLO-তে অর্ডার করতে কোনো সমস্যা হয়েছে? সাইজ, দাম বা ডেলিভারি নিয়ে কিছু জানার থাকলে এখানে লিখুন — আমরা সাহায্য করব।', 'REENLO: অর্ডার করতে সমস্যা হলে কল/রিপ্লাই করুন: {hotline}'],
  ['wi_offer', 'Incomplete · Small offer', 'order', 'প্রিয় {name}, আপনার বেছে রাখা {items} এখনো আছে 🛍️ আজ অর্ডার করলে আপনার জন্য বিশেষ ছাড় দেব। নিতে চাইলে এখানে "হ্যাঁ" লিখুন, অথবা অর্ডার করুন: {link}', 'REENLO: আজ অর্ডার করলে বিশেষ ছাড়! {items} — {link}'],
  ['eid', 'Eid / festival wish', 'promo', 'প্রিয় {name}, REENLO পরিবারের পক্ষ থেকে আপনাকে ঈদ মোবারক 🌙 উৎসবের বিশেষ অফার দেখুন: {link} ।', 'REENLO: ঈদ মোবারক! উৎসবের অফার দেখুন: {link}'],
].map(([key, name, cat, wa, sms]) => ({ key, name, cat, wa, sms, sys: 1 }));
const MK_TRIG = { new: 'Website order placed (Processing)', noans: 'No Response', advance: 'Advance Payment', hold: 'On Hold', confirmed: 'Confirmed → Pending', preorder: 'Confirmed as pre-order', rts: 'RTS (packed)', shipped: 'Shipped', delivered: 'Delivered', partial: 'Partial delivery', preturn: 'Pending Return', cancelled: 'Cancelled', abandoned: 'Incomplete checkout (after delay)', review: 'Days after delivery', rebuy: 'Days after delivery' };
const MK_AUTO_DEF = { new: 1, noans: 1, advance: 1, hold: 1, confirmed: 1, preorder: 1, rts: 1, shipped: 1, delivered: 1, partial: 1, preturn: 1, cancelled: 1, abandoned: 0, review: 0, rebuy: 0 };
function mtpls() { const saved = kget('mtpl', []) || []; const hide = kget('mtplHide', []) || []; const out = MK_TPL.filter(t => !hide.includes(t.key)).map(t => ({ ...t, ...(saved.find(x => x.key === t.key) || {}), sys: 1 })); return out.concat(saved.filter(x => !MK_TPL.some(t => t.key === x.key))); }
const mtpl = k => mtpls().find(t => t.key === k);
function mauto() { const a = kget('mauto', {}) || {}; const o = {}; for (const k of Object.keys(MK_TRIG)) o[k] = { on: k in MK_AUTO_DEF ? MK_AUTO_DEF[k] : 0, ch: 'auto', ...(a[k] || {}) }; o._delay = { abandoned: 60, review: 7, rebuy: 60, ...(a._delay || {}) }; return o; }
const SHOP_HOST = () => kget('mainDomain', '') || String(process.env.DOMAIN || '').replace(/^(invoice|admin|www)\./i, '') || 'reenlobd.com';
const SITE = () => 'https://' + SHOP_HOST();
const mLink = (tag) => SITE() + '/?utm_source=reenlo_msg&utm_medium=message&utm_campaign=' + encodeURIComponent(tag || 'auto');
const itemTxt = items => (items || []).map(i => (i.name || ((get('products', i.pid) || {}).name) || 'Item') + (i.v && !/^(default|standard)$/i.test(i.v) && !String(i.name || '').toLowerCase().includes(String(i.v).toLowerCase()) ? ' (' + i.v + ')' : '') + (i.qty > 1 ? ' ×' + i.qty : '')).join(', ');
function mAgo(o) { const d = String(o.date || o.at || '').slice(0, 10); if (!/^\d{4}-\d{2}-\d{2}$/.test(d)) return { days: 'কিছুদিন', order_date: '' }; const n = Math.max(0, Math.round((Date.parse(bdNow().slice(0, 10) + 'T00:00:00Z') - Date.parse(d + 'T00:00:00Z')) / 864e5)); const bn = x => String(x).replace(/\d/g, k => '০১২৩৪৫৬৭৮৯'[k]); const M = ['জানুয়ারি', 'ফেব্রুয়ারি', 'মার্চ', 'এপ্রিল', 'মে', 'জুন', 'জুলাই', 'আগস্ট', 'সেপ্টেম্বর', 'অক্টোবর', 'নভেম্বর', 'ডিসেম্বর'];
  return { days: n === 0 ? 'আজ' : n === 1 ? 'গতকাল' : bn(n) + ' দিন', order_date: bn(+d.slice(8, 10)) + ' ' + M[+d.slice(5, 7) - 1] }; }
function mVars(o, tag) { const c = mcfg(); let tot = 0; try { tot = o.items && o.items[0] && o.items[0].price !== undefined ? orderTotal(o) : priceItems(o.items || []).reduce((a, i) => a + i.price * i.qty, 0); } catch (e) { }
  const cod = Math.max(0, tot - (o.adv || 0) - (o.pay === 'ssl' && o.paid ? tot : 0)); const tr = o.track || o.cn || '';
  const kept = (o.items || []).filter(i => !i.ret).length < (o.items || []).length ? itemTxt((o.items || []).filter(i => !i.ret)) : itemTxt(o.items);
  return { name: String(o.name || 'গ্রাহক').trim().split(/\s+/).slice(0, 2).join(' '), id: o.id || '', total: Math.round(tot).toLocaleString('en-IN'), cod: Math.round(cod).toLocaleString('en-IN'), items: itemTxt(o.items) || 'আপনার পণ্য',
    courier: o.cour && o.cour !== 'Self delivery' ? o.cour : 'কুরিয়ার', tracking: tr || '—', track_link: o.track ? 'https://steadfast.com.bd/t/' + o.track : (tr || '—'), reason: o.creason || 'আপনার অনুরোধে', advance: Math.round(o.adv || 0) || 200,
    bkash: c.bkash || c.hotline, eta: c.eta, ...mAgo(o), delivery: Math.round(o.ship != null ? +o.ship : (+((kget('ship') || {})[o.zone === 'in' ? 'in' : 'out']) || 0)).toLocaleString('en-IN'), date: o.preDate || 'শিগগিরই', review_link: c.review || SITE(), kept_items: kept || 'কিছু পণ্য', link: mLink(tag), hotline: c.hotline, last_product: itemTxt((o.items || []).slice(0, 1)) || 'REENLO', ...Object.fromEntries((c.vars || []).map(x => [x.k, x.v])) }; }
const mFill = (t, v) => String(t || '').replace(/\{([a-z_]+)\}/g, (m, k) => (v[k] !== undefined && v[k] !== '' ? String(v[k]) : m));
const mOrderVars = t => [...new Set((String(t).match(/\{([a-z_]+)\}/g) || []).map(x => x.slice(1, -1)))];
const segs = t => { const s = String(t || ''); const u = /[^\x00-\x7F]/.test(s); const n = [...s].length; return u ? (n <= 70 ? 1 : Math.ceil(n / 67)) : (n <= 160 ? 1 : Math.ceil(n / 153)); };
const sentKey = (k) => !!db.prepare('SELECT 1 FROM msent WHERE k=?').get(k);
const markKey = (k) => { try { db.prepare('INSERT OR IGNORE INTO msent(k,at) VALUES(?,?)').run(k, bdNow()); } catch (e) { } };
const optouts = () => kget('optout', []) || [];
function optAdd(ph, why) { const L = optouts(); if (!L.some(x => x.p === ph)) { L.push({ p: ph, at: bdNow(), why: why || '' }); kset('optout', L.slice(-20000)); } }
function mEnqueue(it, due) { db.prepare('INSERT INTO mq(due,data) VALUES(?,?)').run(due || Date.now(), JSON.stringify(it)); }
function mQueueTpl(key, o, opt) { opt = opt || {}; const t = mtpl(key); if (!t || !/^01[3-9]\d{8}$/.test(String(o.phone || ''))) return 0; const v = mVars(o, opt.tag || key);
  const st2 = opt.smsTpl ? mtpl(opt.smsTpl) : null; mEnqueue({ phone: o.phone, name: o.name || '', ch: opt.ch || 'auto', fb: opt.fb || '', tpl: key, promo: t.cat === 'promo' ? 1 : 0, wa: mFill(t.wa, v), sms: mFill(st2 ? (st2.sms || st2.wa) : (t.sms || t.wa), v), vals: mOrderVars(t.wa).map(k => String(v[k] ?? '-')), oid: o.id || 0, inc: opt.inc || 0, camp: opt.camp || 0, k: opt.k || '', need: opt.need || null }, opt.due); return 1; }
const CH_EV = [['new', 'new', 1, 1], ['No Answer', 'noans', 1, 1], ['Good No Response', 'noans', 0, 0], ['Advance Payment', 'advance', 1, 1], ['On Hold', 'hold', 1, 1], ['Confirmed', 'confirmed', 1, 1], ['pre', 'preorder', 1, 1], ['Packed', 'rts', 1, 0], ['Shipped', 'shipped', 1, 1], ['Delivered', 'delivered', 1, 1], ['Partial', 'partial', 1, 1], ['Pending Return', 'preturn', 1, 1], ['Returned', '', 0, 0], ['Pending Cancel', '', 0, 0], ['Cancelled', 'cancelled', 1, 1], ['Lost', '', 0, 0]];
function chEv(ch, c) { c = c || mcfg(); const saved = (c[ch] || {}).ev || {}; return Object.fromEntries(CH_EV.map(([k, tpl, on, smsOn]) => [k, { on: ch === 'sms' ? smsOn : on, tpl, ...(saved[k] || {}) }])); }
const chReady = (ch, c) => ch === 'wa' ? !!(c.wa.on && c.wa.token && c.wa.phoneId) : ch === 'qr' ? !!(c.qr.on && c.qr.send) : !!(c.sms.on && (c.sms.key || c.sms.url));
const MK_EV = { new: 'Website order placed (Processing)', 'No Answer': 'No Response', 'Good No Response': 'Good But No Response', 'Advance Payment': 'Advance Payment', 'On Hold': 'On Hold', Confirmed: 'Confirmed → Pending', pre: 'Confirmed as pre-order', Packed: 'RTS (packed)', Shipped: 'Shipped', Delivered: 'Delivered', Partial: 'Partial delivery', 'Pending Return': 'Pending Return', Returned: 'Returned (received back)', 'Pending Cancel': 'Pending Cancel', Cancelled: 'Cancelled', Lost: 'Lost', abandoned: 'Incomplete checkout', after_delivery: 'After delivery' };
function mrules() { const FU = ['abandoned', 'after_delivery']; let R = kget('mrules', null); if (Array.isArray(R)) { if (!kget('mrulesV2', 0)) { R = R.filter(r => FU.includes(r.ev) || +r.delay > 0); kset('mrules', R); kset('mrulesV2', 1); } return R; }
  if (true) { const A = mauto(); return [{ id: 14, ev: 'abandoned', tpl: 'abandoned', ch: A.abandoned.ch, on: A.abandoned.on ? 1 : 0, delay: +A._delay.abandoned }, { id: 15, ev: 'after_delivery', tpl: 'review', ch: A.review.ch, on: A.review.on ? 1 : 0, delay: A._delay.review * 1440 }, { id: 16, ev: 'after_delivery', tpl: 'rebuy', ch: A.rebuy.ch, on: A.rebuy.on ? 1 : 0, delay: A._delay.rebuy * 1440 }]; } const A = mauto(); const map = { new: 'new', noans: 'No Answer', advance: 'Advance Payment', hold: 'On Hold', confirmed: 'Confirmed', preorder: 'pre', rts: 'Packed', shipped: 'Shipped', delivered: 'Delivered', partial: 'Partial', preturn: 'Pending Return', cancelled: 'Cancelled', abandoned: 'abandoned', review: 'after_delivery', rebuy: 'after_delivery' };
  let id = 0; const out = []; for (const [k, ev] of Object.entries(map)) { out.push({ id: ++id, ev, tpl: k, ch: A[k].ch, on: A[k].on ? 1 : 0, delay: k === 'abandoned' ? +A._delay.abandoned : k === 'review' ? A._delay.review * 1440 : k === 'rebuy' ? A._delay.rebuy * 1440 : 0 }); if (k === 'noans') out.push({ id: ++id, ev: 'Good No Response', tpl: 'noans', ch: A[k].ch, on: A[k].on ? 1 : 0, delay: 0 }); }
  return out; }
function mktFire(kind, id, status) { setTimeout(() => { try { const c = mcfg(); const R = mrules().filter(r => r.on); const inc = kind === 'i'; let rec, ev;
  if (!inc) { rec = get('orders', id); if (!rec) return; if (status !== '_new' && rec.status !== status) return; ev = status === '_new' ? 'new' : status; if (ev === 'Confirmed' && rec.pre) ev = 'pre'; }
  else { rec = get('incomplete', id); if (!rec || rec.st !== status) return; ev = status === 'Not Interested' ? 'Cancelled' : status; }
  if (ev === 'Cancelled' && (c.skip || []).includes(rec.creason)) return;
  { const o2 = inc ? { ...rec, id: 'C' + rec.id } : rec; const items = [];
    for (const ch of ['wa', 'qr', 'sms']) { if (!chReady(ch, c)) continue; const E = chEv(ch, c); let e = E[ev]; if (ev === 'pre' && !(e && e.on)) e = E.Confirmed; if (!e || !e.on || !e.tpl || !mtpl(e.tpl)) continue; items.push({ ch, tpl: e.tpl }); }
    const smsI = items.find(x => x.ch === 'sms'), waI = items.find(x => x.ch !== 'sms');
    for (const x of items) { if (x === smsI && c.sms.fb && waI) continue; const k = (inc ? 'i' : 'o') + rec.id + ':' + x.ch + ':' + ev; if (sentKey(k)) continue; markKey(k);
      mQueueTpl(x.tpl, o2, { ch: x.ch, k, inc: inc ? rec.id : 0, fb: x === waI && smsI && c.sms.fb ? 'sms' : '', smsTpl: x === waI && smsI && c.sms.fb ? smsI.tpl : '' }); } }
  for (const r of R.filter(x => x.ev === ev)) { const k = (inc ? 'i' : 'o') + rec.id + ':r' + r.id; if (sentKey(k)) continue; markKey(k);
    mQueueTpl(r.tpl, inc ? { ...rec, id: 'C' + rec.id } : rec, { ch: r.ch, k: k + ':' + r.ch, inc: inc ? rec.id : 0, due: r.delay > 0 ? Date.now() + r.delay * 60e3 : 0, need: r.delay > 0 && status !== '_new' ? { kind, id: rec.id, st: status } : null }); }
} catch (e) { console.error('marketing', e.message); } }, 1500); }

/* senders */
const WA_V = 'v22.0';
async function waCall(path, method, bodyObj) { const c = mcfg().wa; if (!c.token) throw new Error('WhatsApp API token is missing (Marketing → Channels).');
  let r; try { r = await fetch('https://graph.facebook.com/' + WA_V + '/' + path, { method: method || 'GET', headers: { Authorization: 'Bearer ' + c.token, 'Content-Type': 'application/json' }, body: bodyObj ? JSON.stringify(bodyObj) : undefined, signal: AbortSignal.timeout(25000) }); }
  catch (e) { throw new Error('Could not reach WhatsApp (' + (e.name === 'TimeoutError' ? 'timed out' : 'network error') + ')'); }
  const j = await r.json().catch(() => ({})); if (j.error) { const e = j.error; throw new Error(e.code === 190 ? 'WhatsApp token is invalid or expired.' : e.code === 131026 ? 'Number is not on WhatsApp' : 'WhatsApp: ' + (e.error_data && e.error_data.details || e.error_user_msg || e.message)); } return j; }
const waName = t => 'reenlo_' + String(t.key).toLowerCase().replace(/[^a-z0-9]+/g, '_').slice(0, 40);
async function waSend(it) { const c = mcfg().wa; const t = mtpl(it.tpl); if (!t || t.waSt !== 'APPROVED') throw new Error('No approved WhatsApp template for “' + (t ? t.name : it.tpl) + '”');
  const j = await waCall(c.phoneId + '/messages', 'POST', { messaging_product: 'whatsapp', to: '88' + it.phone, type: 'template', template: { name: t.waName || waName(t), language: { code: t.waLang || c.lang || 'bn' }, components: it.vals && it.vals.length ? [{ type: 'body', parameters: it.vals.map(v => ({ type: 'text', text: String(v || '-').slice(0, 900) })) }] : [] } });
  return { wid: ((j.messages || [])[0] || {}).id || '', cost: t.cat === 'promo' ? mcfg().cost.waM : mcfg().cost.waU }; }
async function waSubmit(t) { const c = mcfg().wa; if (!c.wabaId) throw new Error('Add the WhatsApp Business Account ID first.'); const vars = mOrderVars(t.wa); let n = 0; const body = t.wa.replace(/\{([a-z_]+)\}/g, (m, k) => '{{' + (vars.indexOf(k) + 1) + '}}');
  const sample = mVars({ name: 'রহিম', id: 1234, items: [{ name: 'Velox Duffel', v: 'Black', qty: 1, price: 2450 }], cour: 'Steadfast', track: 'SFR12345', adv: 200 }, 'sample'); n = vars.length;
  const j = await waCall(c.wabaId + '/message_templates', 'POST', { name: waName(t), language: c.lang || 'bn', category: t.cat === 'promo' ? 'MARKETING' : 'UTILITY', components: [{ type: 'BODY', text: body, ...(n ? { example: { body_text: [vars.map(k => String(sample[k] ?? 'REENLO'))] } } : {}) }] });
  return { waName: waName(t), waSt: j.status || 'PENDING', waCat: j.category || '', waLang: c.lang || 'bn', waAt: bdNow() }; }
/* WhatsApp QR (linked device, via Baileys) */
const QR = { sock: null, st: 'off', qr: '', me: '', err: '', tries: 0, starting: 0 };
const QR_DIR = path.join(DATA_DIR, 'wa-session');
const SILENT = { level: 'silent', child() { return SILENT; }, trace() { }, debug() { }, info() { }, warn() { }, error() { }, fatal() { } };
async function qrStart() { if (QR.sock || QR.starting) return; QR.starting = 1; QR.err = '';
  try { let B; try { B = await import('@whiskeysockets/baileys'); } catch (e) { QR.st = 'missing'; QR.err = 'The WhatsApp QR module is not installed on the server yet. Re-deploy with the latest code (docker compose up -d --build app).'; return; }
    const mk = typeof B.makeWASocket === 'function' ? B.makeWASocket : typeof B.default === 'function' ? B.default : B.default && (B.default.makeWASocket || B.default.default);
    const { state, saveCreds } = await (B.useMultiFileAuthState || B.default.useMultiFileAuthState)(QR_DIR);
    let version; try { version = (await (B.fetchLatestBaileysVersion || B.default.fetchLatestBaileysVersion)()).version; } catch (e) { }
    const Br = B.Browsers || (B.default && B.default.Browsers); const DR = B.DisconnectReason || (B.default && B.default.DisconnectReason) || {};
    const sock = mk({ auth: state, logger: SILENT, printQRInTerminal: false, browser: Br ? Br.macOS('Desktop') : ['REENLO', 'Chrome', '120.0'], markOnlineOnConnect: false, syncFullHistory: false, ...(version ? { version } : {}) });
    QR.sock = sock; QR.st = 'connecting';
    sock.ev.on('creds.update', saveCreds);
    sock.ev.on('connection.update', u => { if (u.qr) { QR.qr = u.qr; QR.st = 'qr'; QR.tries++; if (QR.tries > 6) { QR.err = 'The QR expired. Press “Connect WhatsApp” to get a new one.'; qrStop(false); } }
      if (u.connection === 'open') { QR.st = 'open'; QR.qr = ''; QR.tries = 0; QR.me = String((sock.user || {}).id || '').split(':')[0].split('@')[0]; QR.err = ''; logAct('WhatsApp', 'WhatsApp QR connected (+' + QR.me + ')'); }
      if (u.connection === 'close') { const code = (((u.lastDisconnect || {}).error || {}).output || {}).statusCode; QR.sock = null; QR.qr = '';
        if (code === 401 || code === DR.loggedOut) { QR.st = 'off'; QR.me = ''; try { fs.rmSync(QR_DIR, { recursive: true, force: true }); } catch (e) { } QR.err = 'WhatsApp was logged out from the phone. Scan the QR again to reconnect.'; }
        else if (QR.st !== 'off') { QR.st = 'reconnecting'; setTimeout(() => { if (mcfg().qr.on && !QR.sock) qrStart(); }, 5000); } } });
    sock.ev.on('messages.upsert', ({ messages, type }) => { for (const m of messages || []) { const ts = +(m.messageTimestamp && (m.messageTimestamp.low ?? m.messageTimestamp)) || 0; if ((type === 'notify' || type === 'append') && (!ts || Date.now() / 1000 - ts < 300)) qrIncoming(m); } });
    sock.ev.on('messages.upsert', ({ messages }) => { for (const m of messages || []) { try { if (!m.key || m.key.fromMe) continue; const t = String((m.message || {}).conversation || ((m.message || {}).extendedTextMessage || {}).text || '').trim(); const ph = '0' + String(m.key.remoteJid || '').split('@')[0].replace(/^880/, ''); if (/^01[3-9]\d{8}$/.test(ph) && /^(stop|unsubscribe|বন্ধ)$/i.test(t)) optAdd(ph, 'Replied STOP on WhatsApp'); } catch (e) { } } });
  } catch (e) { QR.st = 'off'; QR.sock = null; QR.err = 'WhatsApp QR error: ' + e.message; } finally { QR.starting = 0; } }
function qrStop(logout) { const s = QR.sock; QR.sock = null; QR.st = 'off'; QR.qr = ''; try { if (s) { if (logout) s.logout().catch(() => { }); else s.end && s.end(); } } catch (e) { } if (logout) { QR.me = ''; try { fs.rmSync(QR_DIR, { recursive: true, force: true }); } catch (e) { } } }
async function qrSend(it) { if (QR.st !== 'open' || !QR.sock) throw new Error('WhatsApp QR is not connected'); const jid = '88' + it.phone + '@s.whatsapp.net';
  let to = jid; try { const r = await QR.sock.onWhatsApp(jid); const x = (r || [])[0]; if (!x || !x.exists) { const e = new Error('Number is not on WhatsApp'); e.nowa = 1; throw e; } to = x.jid || jid; } catch (e) { if (e.nowa) throw e; }
  const m = await QR.sock.sendMessage(to, { text: it.wa || it.sms }); return { wid: ((m || {}).key || {}).id || '', cost: 0 }; }
setTimeout(() => { if (mcfg().qr.on && fs.existsSync(QR_DIR)) qrStart(); }, 3000);
/* ===== Inbox (Messenger / WhatsApp API / WhatsApp QR) + AI assistant ===== */
try { db.exec("CREATE INDEX IF NOT EXISTS docs_cmsg ON docs(json_extract(data,'$.c')) WHERE col='cmsg'"); } catch (e) { } try { db.exec("CREATE INDEX IF NOT EXISTS docs_ophone ON docs(json_extract(data,'$.phone')) WHERE col='orders'"); } catch (e) { }
const AI_PERSONA = 'আপনি REENLO-এর অনলাইন সেলস ও কাস্টমার সাপোর্ট সহকারী। REENLO বাংলাদেশের একটি ব্যাগ ব্র্যান্ড — ট্যাগলাইন "Carry Your Confidence"। কাস্টমারকে "আপনি" বলে সম্মান দিয়ে, আন্তরিক ও বন্ধুত্বপূর্ণভাবে কথা বলবেন। প্রথম মেসেজে সালাম দেবেন। কাস্টমার বাংলায় লিখলে বাংলায়, ইংরেজিতে লিখলে ইংরেজিতে উত্তর দেবেন। ছোট ছোট মেসেজ দেবেন, প্রয়োজনে ১–২টা ইমোজি।';
const AI_RULES = '- দাম, রং, স্টক শুধু দেওয়া তালিকা থেকে বলবেন; বানিয়ে কিছু বলবেন না।\n- কাস্টমার কোনো প্রোডাক্টে আগ্রহ দেখালে ছবি পাঠাবেন এবং অর্ডার করতে উৎসাহ দেবেন।\n- অর্ডারের জন্য নাম, মোবাইল নম্বর, পুরো ঠিকানা (এলাকা, থানা, জেলা), প্রোডাক্ট, রং ও পরিমাণ নেবেন।\n- স্টকে না থাকলে কাছাকাছি অন্য প্রোডাক্ট বা রং দেখাবেন।\n- রিফান্ড, অভিযোগ বা জটিল কিছু হলে মানুষের কাছে পাঠাবেন।';
const AI_KNOW = 'ডেলিভারি: ঢাকার ভিতরে ১–২ দিন, ঢাকার বাইরে ২–৪ দিন।\nপেমেন্ট: ক্যাশ অন ডেলিভারি — প্রোডাক্ট হাতে পেয়ে টাকা দেবেন।\n১৫ দিনের রিপ্লেসমেন্ট গ্যারান্টি।\nঅর্ডার কনফার্ম করতে আমাদের টিম কল করবে।';
const AI_DEF = { provider: 'anthropic', key: '', model: 'claude-haiku-5-5', okey: '', omodel: '', gkey: '', gmodel: 'gemini-3.5-flash-lite', ch: { fb: { on: 0, ai: 'suggest' }, qr: { on: 0, ai: 'suggest' }, wa: { on: 0, ai: 'off' } },
  fb: { page: '', name: '', token: '', secret: '', verify: '' }, persona: AI_PERSONA, rules: AI_RULES, know: AI_KNOW, examples: [], order: 1, maxDisc: 0, delay: 6, pause: 0, photos: 1 };
function aicfg() { let c = kget('aibot', {}) || {}; if (!c.pauseV2) { c = { ...c, pause: 0, pauseV2: 1 }; kset('aibot', c); } const o = { ...AI_DEF, ...c }; o.ch = {}; for (const k of ['fb', 'qr', 'wa']) o.ch[k] = { ...AI_DEF.ch[k], ...((c.ch || {})[k] || {}) }; o.fb = { ...AI_DEF.fb, ...(c.fb || {}) }; o.examples = Array.isArray(c.examples) ? c.examples : []; if (!o.fb.verify) { o.fb.verify = 'reenlo-' + crypto.randomBytes(6).toString('hex'); kset('aibot', { ...c, fb: o.fb }); } return o; }
const CH_NAME = { fb: 'Messenger', wa: 'WhatsApp', qr: 'WhatsApp', test: 'Test' };
const GRAPH = () => process.env.GRAPH_BASE || 'https://graph.facebook.com';
const bnDigits = s => String(s || '').replace(/[০-৯]/g, d => '০১২৩৪৫৬৭৮৯'.indexOf(d));
const phoneFrom = s => { const m = bnDigits(s).replace(/[\s-]/g, '').match(/(?:\+?88)?(01[3-9]\d{8})/); return m ? m[1] : ''; };
const chatRev = () => kset('chatRev', (kget('chatRev', 0) || 0) + 1);
function chatFind(ch, ext) { const r = db.prepare("SELECT data FROM docs WHERE col='chats' AND json_extract(data,'$.ch')=? AND json_extract(data,'$.ext')=?").get(ch, String(ext)); return r ? J(r.data) : null; }
function cmsgAdd(c, d, by, t, extra) { const m = { id: nextId('cmsg'), c: c.id, d, by, t: String(t || '').slice(0, 4000), at: Date.now(), ...(extra || {}) }; put('cmsg', m); return m; }
function cmsgs(cid, n) { return db.prepare("SELECT data FROM docs WHERE col='cmsg' AND json_extract(data,'$.c')=? ORDER BY id DESC LIMIT ?").all(+cid, n || 60).map(r => J(r.data)).reverse(); }
function inboxIn(x) { const C = aicfg(); if (!C.ch[x.ch] || !C.ch[x.ch].on) return null;
  let c = chatFind(x.ch, x.ext); const now = Date.now();
  if (!c) c = { id: nextId('chats'), ch: x.ch, ext: String(x.ext), name: '', phone: '', mode: '', human: 0, unread: 0, orders: [], created: now, staffAt: 0, sug: '' };
  if (x.name && !c.name) c.name = String(x.name).slice(0, 80); const ph = x.phone || phoneFrom(x.text); if (ph && !c.phone) c.phone = ph;
  if (x.mid && db.prepare("SELECT 1 FROM docs WHERE col='cmsg' AND json_extract(data,'$.mid')=?").get(String(x.mid))) return c;
  put('chats', c); const m = cmsgAdd(c, x.d || 'in', x.by || 'customer', x.text, { img: x.img || '', mid: x.mid ? String(x.mid) : undefined });
  if ((x.d || 'in') === 'in') { c.unread = (c.unread || 0) + 1; c.win = now; c.sug = ''; } else c.staffAt = now;
  c.at = now; c.last = (x.d === 'out' ? '↩ ' : '') + (x.text || (x.img ? '📷 Photo' : '')).slice(0, 90); put('chats', c); chatRev();
  if ((x.d || 'in') === 'in') aiSchedule(c.id); return c; }
const AIT = {}, AIBUSY = {};
const AIRETRY = {};
function aiSchedule(id, ms) { clearTimeout(AIT[id]); AIT[id] = setTimeout(() => { delete AIT[id]; aiRun(id, 'auto').then(() => { delete AIRETRY[id]; }).catch(e => { console.error('ai', e.message); if (/429|limit|timed out|network|503|500|overloaded/i.test(e.message) && (AIRETRY[id] = (AIRETRY[id] || 0) + 1) <= 4) aiSchedule(id, 90e3 * AIRETRY[id]); }); }, ms || Math.max(2, Math.min(60, +aicfg().delay || 6)) * 1000); }
const aiMode = (c, C) => c.mode || ((C.ch[c.ch] || {}).ai) || 'off';
const aiReady = C => C.provider === 'openai' ? !!(C.okey && C.omodel) : C.provider === 'gemini' ? !!(C.gkey && C.gmodel) : !!C.key;
async function aiRun(id, kind) { const C = aicfg(); let c = get('chats', id); if (!c || AIBUSY[id]) return null; const mode = aiMode(c, C);
  if (!aiReady(C)) return null; const L = cmsgs(id, 40); const last = L[L.length - 1];
  if (kind === 'auto') { if (mode === 'off' || !last || last.d !== 'in') return null; if (mode === 'auto' && +C.pause > 0 && c.staffAt && Date.now() - c.staffAt < +C.pause * 60e3) kind = 'suggest'; else if (mode !== 'auto') kind = 'suggest'; }
  AIBUSY[id] = 1; try { const r = await aiReply(C, c, L, kind === 'auto' ? 'auto' : 'suggest'); c = get('chats', id);
    if (!r.text) return r;
    if (kind === 'auto') { const lin = cmsgs(id, 12).filter(x => x.d === 'in').pop(); if (lin && lin.id !== last.id) { aiSchedule(id); return r; } if (c.aiErr) { c.aiErr = ''; put('chats', c); } await chSend(c, { text: r.text }, 'AI'); }
    else { c.sug = r.text; put('chats', c); chatRev(); }
    return r; } catch (e) { const c2 = get('chats', id); if (c2) { c2.aiErr = e.message.slice(0, 200); put('chats', c2); chatRev(); } throw e; } finally { delete AIBUSY[id]; } }
/* sending */
const QRSENT = new Set();
async function chSend(c, msg, by) { const t = String(msg.text || '').slice(0, 1900); let mid = '';
  try {
    if (c.ch === 'fb') { const C = aicfg(); if (!C.fb.token) throw new Error('Facebook Page token is missing (AI Assistant → Setup).');
      const body = { recipient: { id: c.ext }, messaging_type: 'RESPONSE', message: msg.img ? { attachment: { type: 'image', payload: { url: msg.img, is_reusable: true } } } : { text: t } };
      let r; try { r = await fetch(GRAPH() + '/v22.0/me/messages?access_token=' + encodeURIComponent(C.fb.token), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(25000) }); } catch (e) { throw new Error('Could not reach Facebook (' + (e.name === 'TimeoutError' ? 'timed out' : 'network error') + ')'); }
      const j = await r.json().catch(() => ({})); if (j.error) throw new Error(j.error.code === 10 || j.error.error_subcode === 2018278 ? 'Facebook allows replies only within 24 hours of the customer’s last message.' : j.error.code === 190 ? 'Facebook Page token is invalid or expired.' : 'Facebook: ' + (j.error.message || 'error')); mid = j.message_id || ''; }
    else if (c.ch === 'wa') { const pid = mcfg().wa.phoneId; if (!pid) throw new Error('WhatsApp API is not set up (Marketing → WhatsApp API).');
      const j = await waCall(pid + '/messages', 'POST', msg.img ? { messaging_product: 'whatsapp', to: c.ext, type: 'image', image: { link: msg.img, ...(t ? { caption: t } : {}) } } : { messaging_product: 'whatsapp', to: c.ext, type: 'text', text: { body: t } }); mid = ((j.messages || [])[0] || {}).id || ''; }
    else if (c.ch === 'qr') { if (QR.st !== 'open' || !QR.sock) throw new Error('WhatsApp QR is not connected (Marketing → WhatsApp QR).');
      const r = await QR.sock.sendMessage(c.ext, msg.img ? { image: { url: msg.img }, ...(t ? { caption: t } : {}) } : { text: t }); mid = ((r || {}).key || {}).id || ''; if (mid) QRSENT.add(mid); if (QRSENT.size > 5000) QRSENT.clear(); }
    else if (c.ch !== 'test') throw new Error('Unknown channel');
  } catch (e) { const m = cmsgAdd(c, 'out', by, t, { img: msg.img || '', st: 'failed', err: e.message.slice(0, 200) }); c.at = Date.now(); put('chats', c); chatRev(); throw e; }
  const m = cmsgAdd(c, 'out', by, t, { img: msg.img || '', st: 'sent', mid: mid || undefined }); const c2 = get('chats', c.id) || c; c2.at = Date.now(); c2.last = '↩ ' + (t || '📷 Photo').slice(0, 90); c2.sug = ''; if (by !== 'AI') { c2.staffAt = Date.now(); c2.unread = 0; } put('chats', c2); chatRev(); return m; }
/* AI brain */
const GEM_BASE = () => process.env.GEMINI_BASE || 'https://generativelanguage.googleapis.com';
const AI_URL = { anthropic: () => (process.env.ANTHROPIC_BASE || 'https://api.anthropic.com') + '/v1/messages', openai: () => (process.env.OPENAI_BASE || 'https://api.openai.com') + '/v1/chat/completions', gemini: () => GEM_BASE() + '/v1beta/openai/chat/completions' };
const absUrl = u => !u ? '' : /^https?:/i.test(u) ? u : SITE() + (u.startsWith('/') ? '' : '/') + u;
const pUrl = p => SITE() + '/product/' + (p.url || String(p.name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') + '-' + p.id);
const stockTxt = v => v.stock == null ? 'available' : v.stock > 0 ? v.stock + ' in stock' : v.back ? 'pre-order' : 'OUT OF STOCK';
function aiCatalog() { return all('products').filter(p => p.active && p.pub !== 0).map(p => { const vs = p.vars || []; const pr = [...new Set(vs.map(v => v.price != null ? v.price : p.price))];
  return `${p.id} | ${p.name} | ৳${pr.join('/')}${p.cmp && +p.cmp > +p.price ? ' (regular ৳' + p.cmp + ')' : ''} | ${vs.map(v => v.n + ': ' + stockTxt(v)).join(', ')}`; }).join('\n'); }
function aiSystem(C, c, kind) { const sh = kget('ship') || {}; const mk = mcfg(); const own = c.phone ? all('orders').filter(o => o.phone === c.phone).slice(-5) : [];
  const ex = (C.examples || []).filter(x => x && x.q && x.a).slice(-15).map(x => 'কাস্টমার: ' + x.q + '\nআপনি: ' + x.a).join('\n\n');
  return `${C.persona}

## নিয়ম
${C.rules}

## ব্যবসার তথ্য
${C.know}

## স্টোরের লাইভ তথ্য
- ডেলিভারি চার্জ: ঢাকার ভিতরে ৳${sh.in ?? 60}, ঢাকার বাইরে ৳${sh.out ?? 130}${sh.free ? `; ৳${sh.free}+ অর্ডারে ডেলিভারি ফ্রি` : ''}। কিছু প্রোডাক্টে ডেলিভারি ফ্রি থাকতে পারে — create_order এর ফলাফলে আসল মোট টাকা আসবে।
- হটলাইন: ${mk.hotline || ''}
- ওয়েবসাইট: ${SITE()}
- আজকের তারিখ: ${bdToday()}

## প্রোডাক্ট তালিকা (id | নাম | দাম | রং: স্টক)
${aiCatalog()}

## এই কাস্টমার
- চ্যানেল: ${CH_NAME[c.ch] || c.ch}; নাম: ${c.name || 'জানা নেই'}; মোবাইল: ${c.phone || 'জানা নেই'}
${own.length ? '- আগের অর্ডার: ' + own.map(o => '#' + o.id + ' ' + o.status + ' (' + o.items.map(i => i.name + ' ' + i.v + ' ×' + i.qty).join(', ') + ')').join('; ') : '- আগের কোনো অর্ডার নেই'}
${ex ? '\n## উদাহরণ — এভাবে উত্তর দেবেন\n' + ex + '\n' : ''}
## সবসময় মানবেন
- এটা ${CH_NAME[c.ch] || 'চ্যাট'} মেসেজ: ছোট, স্বাভাবিক ভাষায় লিখবেন। markdown (**, #, টেবিল) ব্যবহার করবেন না।
- দাম/স্টক/রং শুধু উপরের তালিকা বা product_details থেকে বলবেন। তালিকায় নেই এমন কিছু প্রতিশ্রুতি দেবেন না।
- ${kind === 'auto' && C.order ? 'অর্ডার নেওয়ার আগে নাম, ১১ ডিজিটের মোবাইল নম্বর, পুরো ঠিকানা, ঢাকার ভিতরে না বাইরে, প্রোডাক্ট, রং ও পরিমাণ নিশ্চিত করবেন। তারপর মোট টাকাসহ সারাংশ দেখিয়ে কাস্টমার "হ্যাঁ/কনফার্ম" বললে তবেই create_order ডাকবেন। অর্ডার হলে অর্ডার নম্বর জানিয়ে বলবেন আমাদের টিম কল করে কনফার্ম করবে।' : 'আপনি নিজে অর্ডার তৈরি করতে পারবেন না; কাস্টমারের তথ্য নিয়ে বলবেন অর্ডারটি নেওয়া হচ্ছে।'}
- ডিসকাউন্ট: ${+C.maxDisc > 0 ? 'প্রয়োজনে সর্বোচ্চ ৳' + (+C.maxDisc) + ' পর্যন্ত, এর বেশি নয়।' : 'কোনো ডিসকাউন্ট দেবেন না।'}
- উত্তর জানা না থাকলে, কাস্টমার মানুষের সাথে কথা বলতে চাইলে, বা অভিযোগ/রিফান্ড হলে handoff_to_human ডাকবেন এবং বলবেন একজন প্রতিনিধি শিগগির উত্তর দেবেন।
- কাস্টমার ছবি পাঠালে "[ছবি]" দেখবেন — ছবিটা আপনি দেখতে পান না; কোন প্রোডাক্ট জানতে চাইবেন।
${kind === 'auto' && C.photos ? '- আপনি send_product_photos টুল দিয়ে এই চ্যাটেই প্রোডাক্টের আসল ছবি পাঠাতে পারেন। কাস্টমার ছবি দেখতে চাইলে বা কোনো প্রোডাক্টে আগ্রহ দেখালে অবশ্যই টুলটি ডেকে ছবি পাঠাবেন (নির্দিষ্ট রং চাইলে color দেবেন)। কখনো বলবেন না যে আপনি ছবি পাঠাতে পারেন না, আর ছবির বদলে শুধু লিংক দেবেন না।' : ''}
- ওয়েবসাইটের লিংক দিলে শুধু ' + SITE() + ' বা product_details-এর link দেবেন; অন্য কোনো ঠিকানা দেবেন না।`; }
function aiTools(C, kind) { const T = [
  { name: 'product_details', description: 'Full details of one product: description, colours with price and stock, photo count, link.', schema: { type: 'object', properties: { product_id: { type: 'string' } }, required: ['product_id'] } },
  { name: 'order_status', description: 'Recent orders, status and tracking for a mobile number.', schema: { type: 'object', properties: { phone: { type: 'string', description: '11-digit number 01XXXXXXXXX' } }, required: ['phone'] } }];
  if (kind === 'auto') {
    if (C.photos) T.push({ name: 'send_product_photos', description: 'Send up to 3 real photos of a product (optionally one colour) to the customer in this chat. Use the product being discussed; if none was discussed, the one the customer is asking about.', schema: { type: 'object', properties: { product_id: { type: 'string' }, color: { type: 'string' } }, required: ['product_id'] } });
    if (C.order) T.push({ name: 'create_order', description: 'Create a cash-on-delivery order after the customer confirmed the summary.', schema: { type: 'object', properties: { name: { type: 'string' }, phone: { type: 'string' }, address: { type: 'string' }, area: { type: 'string', enum: ['inside_dhaka', 'outside_dhaka'] }, items: { type: 'array', items: { type: 'object', properties: { product_id: { type: 'string' }, color: { type: 'string' }, qty: { type: 'integer' } }, required: ['product_id', 'qty'] } }, discount: { type: 'integer' }, note: { type: 'string' } }, required: ['name', 'phone', 'address', 'area', 'items'] } });
    T.push({ name: 'handoff_to_human', description: 'Ask a staff member to take over this chat.', schema: { type: 'object', properties: { reason: { type: 'string' } }, required: ['reason'] } }); }
  return T; }
async function aiTool(C, c, name, a, dry) { a = a || {};
  if (name === 'product_details') { const p = get('products', a.product_id); if (!p || !p.active) return { error: 'No such product' };
    return { id: p.id, name: p.name, price: p.price, regular: p.cmp || null, free_delivery: !!p.freeShip, description: String(p.desc || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 900), spec: p.spec || {}, colors: (p.vars || []).map(v => ({ color: v.n, price: v.price != null ? v.price : p.price, stock: stockTxt(v), photos: (v.imgs || []).length })), link: pUrl(p) }; }
  if (name === 'order_status') { const ph = phoneFrom(a.phone); if (!ph) return { error: 'Invalid phone' }; const L = all('orders').filter(o => o.phone === ph).slice(-5).reverse();
    return L.length ? L.map(o => ({ order: o.id, date: o.date, status: o.status === 'Pending' ? 'Received, waiting for confirmation call' : o.status, items: o.items.map(i => i.name + ' (' + i.v + ') ×' + i.qty).join(', '), total: orderTotal(o), courier: o.cn ? (o.cour || 'Steadfast') : '', tracking: o.track || o.cn || '' })) : { result: 'No orders for this number' }; }
  if (name === 'send_product_photos') { const p = get('products', a.product_id); if (!p) return { error: 'No such product' }; const v = (p.vars || []).find(x => String(x.n).toLowerCase() === String(a.color || '').toLowerCase()) || null;
    let imgs = v ? v.imgs || [] : [...(p.vars || []).flatMap(x => (x.imgs || []).slice(0, 1)), ...(p.vars || []).flatMap(x => x.imgs || [])]; if (!imgs.length) imgs = [p.img, ...(p.gallery || [])].filter(Boolean); imgs = [...new Set(imgs)].slice(0, 3).map(absUrl);
    if (!imgs.length) return { error: 'This product has no photos' }; if (dry) return { sent: imgs.length, note: 'test mode — not sent' };
    let n = 0; for (const u of imgs) { try { await chSend(c, { img: u }, 'AI'); n++; } catch (e) { return { sent: n, error: e.message }; } } return { sent: n }; }
  if (name === 'handoff_to_human') { if (!dry) { const x = get('chats', c.id); if (x) { x.human = 1; x.hreason = str(a.reason, 200); put('chats', x); chatRev(); } } return { ok: true }; }
  if (name === 'create_order') return aiOrder(C, c, a, dry);
  return { error: 'Unknown tool' }; }
function aiOrder(C, c, a, dry) { const phone = phoneFrom(a.phone); const name = str(a.name, 80), addr = str(a.address, 300);
  if (!phone) return { error: 'Need a valid 11-digit mobile number (01XXXXXXXXX)' }; if (!name || addr.length < 6) return { error: 'Need the customer name and full address' };
  if ((kget('blocked', []) || []).includes(phone)) return { error: 'This number cannot order online. Ask the customer to call ' + (mcfg().hotline || 'our hotline') + '.' };
  if (!dry && (c.orders || []).filter(id => { const o = get('orders', id); return o && o.date.startsWith(bdToday()); }).length >= 3) return { error: 'Too many orders from this chat today — hand off to a human.' };
  let items; try { items = priceItems((Array.isArray(a.items) ? a.items : []).map(i => { const p = get('products', i.product_id); const v = p && (p.vars || []).find(x => String(x.n).toLowerCase() === String(i.color || '').toLowerCase().trim()); return { pid: i.product_id, v: v ? v.n : '', qty: i.qty }; })); } catch (e) { return { error: e.message }; }
  for (const it of items) { const v = get('products', it.pid).vars.find(x => x.n === it.v); if (!v || (v.stock != null && v.stock < it.qty && !v.back)) return { error: it.name + ' (' + it.v + ') is out of stock' }; }
  const sh = kget('ship') || {}, zone = a.area === 'inside_dhaka' ? 'in' : 'out', sub = items.reduce((s, i) => s + i.price * i.qty, 0); let ship = zone === 'in' ? sh.in : sh.out; if ((sh.free && sub >= sh.free) || items.some(i => i.free)) ship = 0;
  const disc = Math.max(0, Math.min(+C.maxDisc || 0, Math.round(num(a.discount)))); const total = Math.max(0, sub + ship - disc);
  const summary = { items: items.map(i => i.name + ' (' + i.v + ') ×' + i.qty + ' = ৳' + i.price * i.qty).join(', '), delivery: ship, discount: disc, total };
  if (dry) return { ok: true, order_id: 'TEST', ...summary, note: 'test mode — no order created' };
  const src = CH_NAME[c.ch] || 'Messenger'; const note = str(a.note, 200);
  const t = mTarget(phone); let id;
  if (t) { id = nextId('orders', 1001); t.alias = [...(t.alias || []), id]; const extra = mergeInto(t, items, { ref: src + ' order #' + id + ' (AI)', name, addr, note, zone }); if (extra.length) { moveStock(extra, -1, 'Order #' + t.id + ' (merged)', 'AI'); } }
  else { const o = { id: nextId('orders', 1001), date: bdNow(), name, phone, addr, zone, pay: 'cod', paid: 0, note, items, ship, disc, coupon: '', status: 'Pending', list: 'web', meta: { ref: '', entry: '', us: src.toLowerCase(), um: 'chat', uc: '', dev: '', ua: '' }, ip: '', did: '', src, camp: 'ai-chat', staff: 0, cn: '', notes: [], chat: c.id, log: [bdNow() + ' Order created by the AI assistant from a ' + src + ' chat'] };
    put('orders', o); moveStock(items, -1, 'Order #' + o.id, 'AI'); mktFire('o', o.id, '_new'); id = o.id; }
  incDone(phone, '');
  const x = get('chats', c.id); if (x) { x.orders = [...(x.orders || []), id]; if (!x.phone) x.phone = phone; if (!x.name) x.name = name; put('chats', x); chatRev(); }
  logAct('AI assistant', 'Created order #' + id + ' from a ' + src + ' chat'); return { ok: true, order_id: id, ...summary }; }
function aiHist(L) { const out = []; for (const m of L) { const role = m.d === 'in' ? 'user' : 'assistant'; let t = m.t || ''; if (m.img && !t) t = m.d === 'in' ? '[ছবি]' : '[প্রোডাক্টের ছবি পাঠানো হয়েছে]'; else if (m.img) t = '[ছবি] ' + t; if (m.st === 'failed') continue; if (!t) continue;
    if (out.length && out[out.length - 1].role === role) out[out.length - 1].content += '\n' + t; else out.push({ role, content: t }); }
  while (out.length && out[0].role !== 'user') out.shift(); return out; }
async function aiPost(C, body) { const pv = ['openai', 'gemini'].includes(C.provider) ? C.provider : 'anthropic'; const oa = pv !== 'anthropic'; let r;
  try { r = await fetch(AI_URL[pv](), { method: 'POST', headers: oa ? { Authorization: 'Bearer ' + (pv === 'gemini' ? C.gkey : C.okey), 'Content-Type': 'application/json' } : { 'x-api-key': C.key, 'anthropic-version': '2023-06-01', 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(60000) }); }
  catch (e) { throw new Error('Could not reach the AI (' + (e.name === 'TimeoutError' ? 'timed out' : 'network error') + ')'); }
  let j = await r.json().catch(() => ({})); const er = Array.isArray(j) ? (j[0] || {}).error : j.error; if (Array.isArray(j) && !er) j = j[0] || {};
  if (!r.ok || er) { const msg = (er && (er.message || er.type || er.status)) || 'HTTP ' + r.status; throw new Error(r.status === 401 || r.status === 403 && /key/i.test(msg) ? 'AI key is wrong (' + r.status + ').' : r.status === 429 ? 'AI limit reached for now (429) — ' + msg.slice(0, 160) : 'AI: ' + msg.slice(0, 300)); } return j; }
const PIC_RX = /ছবি|ফটো|পিক|picture|photo|pic\b|pics|image|img/i;
async function aiReply(C, c, L, kind, dry) { const sys = aiSystem(C, c, kind); const H = aiHist(L); if (!H.length) return { text: '' };
  const lastIn = [...L].reverse().find(m => m.d === 'in'); const wantPic = kind === 'auto' && C.photos && lastIn && PIC_RX.test(lastIn.t || '') && !(L[L.length - 1] && L[L.length - 1].d === 'out' && L[L.length - 1].img);
  if (H[H.length - 1].role !== 'user') H.push({ role: 'user', content: '(স্টাফের জন্য নোট: কাস্টমার নতুন কিছু লেখেননি। কথোপকথন এগিয়ে নিতে পরের ফলো-আপ মেসেজটি লিখুন।)' });
  const tools = aiTools(C, kind); const used = [];
  if (C.provider === 'openai' || C.provider === 'gemini') { const gm = C.provider === 'gemini'; const msgs = [{ role: 'system', content: sys }, ...H];
    for (let i = 0; i < 6; i++) { const force = wantPic && i === 0 && !used.some(u => u.name === 'send_product_photos'); const j = await aiPost(C, { model: gm ? C.gmodel : C.omodel, messages: msgs, tools: tools.filter(t => !force || t.name === 'send_product_photos').map(t => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.schema } })), ...(force ? { tool_choice: 'required' } : {}), ...(gm ? { max_tokens: 1200 } : { max_completion_tokens: 900 }) });
      const mm = ((j.choices || [])[0] || {}).message || {}; if (mm.tool_calls && mm.tool_calls.length) { msgs.push(mm);
        for (const tc of mm.tool_calls) { let a = {}; try { a = JSON.parse(tc.function.arguments || '{}'); } catch (e) { } const out = await aiTool(C, c, tc.function.name, a, dry); used.push({ name: tc.function.name, input: a, out }); msgs.push({ role: 'tool', tool_call_id: tc.id, content: JSON.stringify(out) }); } continue; }
      return { text: aiFix(aiClean(mm.content || '')), used }; } return { text: '', used }; }
  const msgs = H.map(x => ({ role: x.role, content: x.content }));
  for (let i = 0; i < 6; i++) { const force = wantPic && i === 0; const j = await aiPost(C, { model: C.model || 'claude-haiku-5-5', max_tokens: 900, system: sys, messages: msgs, tools: tools.map(t => ({ name: t.name, description: t.description, input_schema: t.schema })), ...(force ? { tool_choice: { type: 'tool', name: 'send_product_photos' } } : {}) });
    const blocks = j.content || []; const tus = blocks.filter(b => b.type === 'tool_use');
    if (j.stop_reason === 'tool_use' && tus.length) { msgs.push({ role: 'assistant', content: blocks }); const res = [];
      for (const b of tus) { const out = await aiTool(C, c, b.name, b.input, dry); used.push({ name: b.name, input: b.input, out }); res.push({ type: 'tool_result', tool_use_id: b.id, content: JSON.stringify(out) }); }
      msgs.push({ role: 'user', content: res }); continue; }
    return { text: aiFix(aiClean(blocks.filter(b => b.type === 'text').map(b => b.text).join('\n'))), used }; }
  return { text: '', used }; }
const aiFix = t => String(t || '').replace(/https?:\/\/(invoice|admin)\.reenlobd\.com/gi, SITE());
const aiClean = t => String(t || '').replace(/\*\*(.+?)\*\*/g, '$1').replace(/^#+\s*/gm, '').trim();
async function fbProfile(psid) { const C = aicfg(); if (!C.fb.token) return ''; try { const r = await fetch(GRAPH() + '/v22.0/' + encodeURIComponent(psid) + '?fields=first_name,last_name,name&access_token=' + encodeURIComponent(C.fb.token), { signal: AbortSignal.timeout(8000) }); const j = await r.json(); return j.name || [j.first_name, j.last_name].filter(Boolean).join(' '); } catch (e) { return ''; } }
function qrIncoming(m) { try { if (!m || !m.key) return; const jid = String(m.key.remoteJid || ''); if (!jid || /@(g\.us|broadcast|newsletter)$/.test(jid) || jid === 'status@broadcast') return;
    const mm = m.message || {}; const inner = mm.ephemeralMessage ? mm.ephemeralMessage.message || {} : mm.viewOnceMessage ? mm.viewOnceMessage.message || {} : mm;
    const img = inner.imageMessage; const t = String(inner.conversation || (inner.extendedTextMessage || {}).text || (img || {}).caption || (inner.videoMessage || {}).caption || '').trim();
    const kind = img ? '[ছবি]' : inner.videoMessage ? '[ভিডিও]' : inner.audioMessage ? '[ভয়েস মেসেজ]' : inner.stickerMessage ? '[স্টিকার]' : inner.documentMessage ? '[ফাইল]' : '';
    if (!t && !kind) return; const pn = String(m.key.senderPn || m.key.remoteJidAlt || (jid.endsWith('@s.whatsapp.net') ? jid : '')).split('@')[0]; const phone = pn ? phoneFrom('+' + pn) : '';
    if (m.key.fromMe) { if (QRSENT.has(m.key.id)) return; inboxIn({ ch: 'qr', ext: jid, d: 'out', by: 'WhatsApp phone', text: t || kind, mid: m.key.id }); return; }
    inboxIn({ ch: 'qr', ext: jid, name: m.pushName || '', phone, text: t ? (kind && kind !== '[ছবি]' ? kind + ' ' + t : t) : kind, img: '', mid: m.key.id }); } catch (e) { console.error('qr in', e.message); } }
/* ===== HRM: attendance, shifts, leave, performance, payroll, SOP, tasks ===== */
const HR_DEF = { req: 0, blockBreak: 1, autoOut: 1, idle: 20, autoBreak: 0, proof: { selfie: 0, geo: 0, lat: 0, lng: 0, radius: 200, wifi: 0, ips: [] },
  in: '09:00', out: '18:00', off: [4, 5], grace: 15, maxBreak: 60, approval: 0, holidays: [],
  cut: { absent: 1, lateN: 3 }, inc: { perConf: 0, perDel: 0, retCut: 0, rate: 0, bonus: 0 }, alerts: { late: 1, absent: 1, overBreak: 1 }, sum: { on: 0, phone: '', time: '22:00' }, assign: { on: 0, roles: ['call'] } };
function hcfg() { const c = kget('hr', {}) || {}; const o = { ...HR_DEF, ...c }; for (const k of ['proof', 'cut', 'inc', 'alerts', 'sum', 'assign']) o[k] = { ...HR_DEF[k], ...(c[k] || {}) }; o.holidays = Array.isArray(c.holidays) ? c.holidays : []; o.off = Array.isArray(c.off) ? c.off : HR_DEF.off; return o; }
const bdT = ms => new Date((ms || Date.now()) + 6 * 3600e3);
const dOf = ms => bdT(ms).toISOString().slice(0, 10);
const hmOf = ms => bdT(ms).toISOString().slice(11, 16);
const toMin = s => { const m = String(s || '').match(/^(\d{1,2}):(\d{2})/); return m ? +m[1] * 60 + +m[2] : 0; };
const msAt = (d, hm) => Date.parse(d + 'T' + (hm || '00:00') + ':00Z') - 6 * 3600e3;
const dowOf = d => new Date(d + 'T00:00:00Z').getUTCDay();
function hrSeed() { if (kget('hrSeeded', 0)) return; kset('hrSeeded', 1); if (!kget('hrStart', '')) kset('hrStart', bdToday());
  [['Operations', '#4f46e5'], ['Customer Support', '#d97706'], ['Marketing', '#db2777'], ['Inventory', '#0891b2'], ['Accounts', '#059669']].forEach(([n, c]) => put('depts', { id: nextId('depts'), name: n, head: 0, color: c }));
  [['Daily order processing', [['All Processing web orders called (older than 2 hours)', 'calls'], ['Incomplete checkouts from today called', 'inc'], ['Confirmed orders packed and marked RTS', '']]],
   ['Courier handover', [['Every RTS order sent to the courier', 'rts'], ['Parcels counted and handed to the rider', ''], ['Courier receipt photo saved', '']]],
   ['Customer messages', [['No customer message waiting more than 30 minutes', 'inbox'], ['Complaints handed to a manager', '']]],
   ['Daily stock check', [['Low-stock products checked', ''], ['Returned parcels opened and stock updated', '']]],
   ['End of day closing', [['Cash counted and noted in Accounting', ''], ['Tomorrow’s problem orders noted', '']]]].forEach(([n, st]) => put('sops', { id: nextId('sops'), name: n, dept: 0, on: 1, steps: st.map(([t, a]) => ({ t, auto: a })) })); }
function hrEmps() { hrSeed(); if (!kget('hrStart', '')) kset('hrStart', bdToday()); const E = all('emps'); const users = db.prepare('SELECT id,email,name,role,active FROM users').all(); let ch = 0;
  for (const u of users) { let e = E.find(x => x.uid === u.id); if (!e) { e = { id: nextId('emps'), uid: u.id, name: u.name || u.email, phone: '', dept: 0, shift: 0, salary: 0, joined: '', active: 1, incent: 1 }; put('emps', e); E.push(e); ch = 1; } const nm = u.name || u.email; if (e.name !== nm || e.role !== u.role || e.uactive !== (u.active ? 1 : 0)) { e.name = nm; e.role = u.role; e.uactive = u.active ? 1 : 0; put('emps', e); } }
  return E.filter(e => e.uid ? e.uactive !== 0 : true); }
const empOfU = uid => all('emps').find(e => e.uid === uid) || null;
function hrShift(e, C) { C = C || hcfg(); const s = e && e.shift ? get('shifts', e.shift) : null; const x = s && s.active !== 0 ? s : null;
  return { name: x ? x.name : 'Default', in: (x && x.in) || C.in, out: (x && x.out) || C.out, off: x && Array.isArray(x.off) && x.off.length ? x.off : C.off, grace: x && x.grace !== '' && x.grace != null ? +x.grace : +C.grace, maxBreak: x && x.maxBreak !== '' && x.maxBreak != null ? +x.maxBreak : +C.maxBreak }; }
const attKey = (emp, d) => db.prepare("SELECT data FROM docs WHERE col='att' AND json_extract(data,'$.emp')=? AND json_extract(data,'$.d')=?").get(emp, d);
const attGet = (emp, d) => { const r = attKey(emp, d); return r ? J(r.data) : null; };
function attRange(from, to) { return db.prepare("SELECT data FROM docs WHERE col='att' AND json_extract(data,'$.d')>=? AND json_extract(data,'$.d')<=?").all(from, to).map(r => J(r.data)); }
const brkMin = (a, now) => (a.breaks || []).reduce((s, b) => s + Math.max(0, ((b.e || (a.out || now || Date.now())) - b.s) / 6e4), 0);
const workMin = (a, now) => a && a.in ? Math.max(0, ((a.out || now || Date.now()) - a.in) / 6e4 - brkMin(a, now)) : 0;
const onBreak = a => !!(a && !a.out && (a.breaks || []).some(b => !b.e));
const holOf = (d, C) => (C.holidays || []).find(h => h.d === d);
function leaveOn(emp, d) { return all('hrreq').find(r => r.kind === 'leave' && r.emp === emp && r.st === 'approved' && r.from <= d && r.to >= d) || null; }
function dayStatus(e, d, C, a, now) { C = C || hcfg(); const sh = hrShift(e, C); a = a === undefined ? attGet(e.id, d) : a; const today = dOf(now);
  if ((e.joined && d < e.joined) || d < (kget('hrStart', '') || '')) return { st: 'na' };
  if (a && a.in) { const late = Math.max(0, toMin(hmOf(a.in)) - toMin(sh.in)); const br = brkMin(a, now); return { st: 'present', late: late > sh.grace ? late : 0, br: Math.round(br), over: br > sh.maxBreak ? Math.round(br - sh.maxBreak) : 0, work: Math.round(workMin(a, now)), a }; }
  const lv = leaveOn(e.id, d); if (lv) return { st: 'leave', type: lv.type };
  const h = holOf(d, C); if (h) return { st: 'holiday', name: h.name };
  if (sh.off.includes(dowOf(d))) return { st: 'off' };
  if (d > today) return { st: 'future' };
  if (d === today && Date.now() < msAt(d, sh.in) + 60 * 6e4) return { st: 'pending' };
  return { st: 'absent' }; }
const HRACT = {};
function hrMe(u) { if (!u) return null; const C = hcfg(); const e = empOfU(u.id) || (hrEmps(), empOfU(u.id)); if (!e) return null; const d = bdToday(); const a = attGet(e.id, d); const sh = hrShift(e, C);
  const working = !!(a && a.in && !a.out && !onBreak(a)); const gate = !!(C.req && u.role !== 'admin' && (!a || !a.in || a.out || (C.blockBreak && onBreak(a))));
  return { emp: e.id, name: e.name, shift: sh, att: a, working, onBreak: onBreak(a), gate, proof: { selfie: C.proof.selfie, geo: C.proof.geo, wifi: C.proof.wifi }, tasks: all('tasks').filter(t => t.emp === e.id && t.st !== 'done').length }; }
function hrGateBlocks(u, part) { if (!u || u.role === 'admin') return false; const C = hcfg(); if (!C.req) return false; if (['hr', 'data', 'pulse', 'logout'].includes(part)) return false; const me = hrMe(u); return !!(me && me.gate); }
const hrAlert = (kind, emp, text) => { const L = kget('hralerts', []) || []; const k = kind + ':' + emp + ':' + bdToday(); if (L.some(x => x.k === k)) return; L.push({ id: (L.length ? L[L.length - 1].id : 0) + 1, k, kind, emp, text, at: Date.now() }); kset('hralerts', L.slice(-200)); };
async function hrNotify(phone, text) { const ph = phoneFrom(phone); if (!ph) throw new Error('Add a valid owner phone number.'); if (QR.st === 'open' && QR.sock) return qrSend({ phone: ph, wa: text }); const s = mcfg().sms; if (s.on && (s.key || s.url)) return smsSend({ phone: ph, sms: text }); throw new Error('Connect WhatsApp QR or an SMS gateway to send the summary.'); }
/* performance from real work */
function hrPerf(from, to) { const E = hrEmps(); const R = {}; for (const e of E) R[e.id] = { emp: e.id, name: e.name, calls: 0, conf: 0, del: 0, ret: 0, can: 0, replies: 0, resp: [], work: 0, days: 0, late: 0, tasks: 0 };
  const byName = {}; for (const e of E) byName[e.name] = R[e.id]; const inR = s => { const d = String(s || '').slice(0, 10); return d >= from && d <= to; };
  for (const o of all('orders')) { for (const c of o.calls || []) if (byName[c.by] && inR(c.at)) byName[c.by].calls++;
    const x = byName[o.approvedBy]; if (x && inR(o.approvedAt)) { x.conf++; if (['Delivered', 'Partial'].includes(o.status)) x.del++; if (['Returned', 'Pending Return', 'Lost'].includes(o.status)) x.ret++; if (['Cancelled', 'Pending Cancel'].includes(o.status)) x.can++; } }
  for (const i of all('incomplete')) for (const c of i.calls || []) if (byName[c.by] && inR(c.at)) byName[c.by].calls++;
  const f = msAt(from, '00:00'), t = msAt(to, '23:59') + 6e4; const M = db.prepare("SELECT data FROM docs WHERE col='cmsg' AND json_extract(data,'$.at')>=? AND json_extract(data,'$.at')<? ORDER BY id").all(f - 864e5, t).map(r => J(r.data)); const wait = {};
  for (const m of M) { if (m.d === 'in') { if (!wait[m.c]) wait[m.c] = m.at; continue; } const x = byName[m.by]; if (x && m.at >= f) { x.replies++; if (wait[m.c]) x.resp.push((m.at - wait[m.c]) / 6e4); } wait[m.c] = 0; }
  const C = hcfg(); for (const a of attRange(from, to)) { const x = R[a.emp]; if (!x || !a.in) continue; const e = E.find(y => y.id === a.emp); const s = dayStatus(e, a.d, C, a); x.days++; x.work += s.work || 0; if (s.late) x.late++; }
  for (const tk of all('tasks')) if (tk.st === 'done' && R[tk.emp] && inR(tk.doneAt)) R[tk.emp].tasks++;
  return Object.values(R).map(x => { const resp = x.resp.length ? Math.round(x.resp.reduce((a, b) => a + b, 0) / x.resp.length) : null; const dr = x.del + x.ret ? Math.round(x.del / (x.del + x.ret) * 100) : null;
    const score = Math.round(x.conf * 2 + x.del * 3 - x.ret * 3 + x.calls * 0.5 + x.replies * 0.3 + x.tasks * 2 + x.days * 2 - x.late * 2); const { resp: _r, ...rest } = x; return { ...rest, respMin: resp, delRate: dr, hours: Math.round(x.work / 6) / 10, score }; }).sort((a, b) => b.score - a.score); }
/* payroll */
function monthDays(mo) { const [y, m] = mo.split('-').map(Number); const n = new Date(Date.UTC(y, m, 0)).getUTCDate(); return Array.from({ length: n }, (_, i) => mo + '-' + String(i + 1).padStart(2, '0')); }
function payCalc(mo, prev) { const C = hcfg(); const E = hrEmps().filter(e => e.active !== 0); const days = monthDays(mo); const today = bdToday(); const P = Object.fromEntries(hrPerf(days[0], days[days.length - 1]).map(x => [x.emp, x]));
  const att = attRange(days[0], days[days.length - 1]); const advs = all('hrreq').filter(r => r.kind === 'advance' && r.st === 'approved');
  return E.map(e => { const old = (prev || []).find(r => r.emp === e.id) || {}; let work = 0, present = 0, absent = 0, leave = 0, unpaid = 0, late = 0;
    for (const d of days) { const s = dayStatus(e, d, C, att.find(a => a.emp === e.id && a.d === d) || null); if (['off', 'holiday', 'na'].includes(s.st)) continue; work++; if (s.st === 'present') { present++; if (s.late) late++; } else if (s.st === 'leave') { leave++; if (s.type === 'unpaid') unpaid++; } else if (s.st === 'absent') absent++; }
    const base = Math.round(+e.salary || 0); const perDay = work ? base / work : 0; const absentCut = C.cut.absent ? Math.round(perDay * (absent + unpaid)) : 0; const lateCut = +C.cut.lateN > 0 ? Math.round(perDay * Math.floor(late / +C.cut.lateN)) : 0;
    const p = P[e.id] || {}; let incent = 0; if (e.incent !== 0) { incent = Math.round((p.conf || 0) * (+C.inc.perConf || 0) + (p.del || 0) * (+C.inc.perDel || 0) - (p.ret || 0) * (+C.inc.retCut || 0)); const cr = (p.del || 0) + (p.ret || 0) ? (p.del || 0) / ((p.del || 0) + (p.ret || 0)) * 100 : 0; if (+C.inc.rate > 0 && +C.inc.bonus > 0 && cr >= +C.inc.rate && (p.del || 0) >= 5) incent += Math.round(+C.inc.bonus); }
    const adv = advs.filter(r => r.emp === e.id && (r.dedMo || String(r.at || '').slice(0, 7)) === mo).reduce((s, r) => s + (+r.amt || 0), 0);
    const extra = Math.round(+old.extra || 0), deduct = Math.round(+old.deduct || 0); const net = Math.max(0, base - absentCut - lateCut + incent - adv + extra - deduct);
    return { emp: e.id, name: e.name, base, work, present, absent, leave, unpaid, late, absentCut, lateCut, incent, conf: p.conf || 0, del: p.del || 0, ret: p.ret || 0, adv, extra, deduct, note: old.note || '', net, paid: old.paid || 0, paidAt: old.paidAt || '', method: old.method || '', upto: mo === today.slice(0, 7) ? today : '' }; }); }
/* SOP auto checks */
function sopAuto(key) { const now = Date.now(); const ago = s => now - Date.parse(String(s).replace(' ', 'T') + ':00+06:00');
  if (key === 'calls') { const L = all('orders').filter(o => o.list === 'web' && o.status === 'Pending' && !(o.calls || []).length && ago(o.date) > 2 * 3600e3); return { ok: !L.length, n: L.length, text: L.length ? L.length + ' order(s) not called yet' : 'All called' }; }
  if (key === 'inc') { const L = all('incomplete').filter(i => i.st === 'New' && String(i.date || '').startsWith(bdToday()) && ago(i.date) > 3600e3); return { ok: !L.length, n: L.length, text: L.length ? L.length + ' incomplete checkout(s) not called' : 'All called' }; }
  if (key === 'rts') { const L = all('orders').filter(o => o.status === 'Packed' && !o.cn); return { ok: !L.length, n: L.length, text: L.length ? L.length + ' RTS order(s) not sent to the courier' : 'All sent' }; }
  if (key === 'inbox') { const L = db.prepare("SELECT data FROM docs WHERE col='chats' AND json_extract(data,'$.unread')>0").all().map(r => J(r.data)).filter(c => c.win && now - c.win > 30 * 6e4); return { ok: !L.length, n: L.length, text: L.length ? L.length + ' chat(s) waiting more than 30 min' : 'All answered' }; }
  return null; }
const SOP_AUTO = { calls: 'Processing web orders called', inc: 'Incomplete checkouts called', rts: 'RTS orders sent to courier', inbox: 'Inbox answered within 30 min' };
/* background jobs: auto-checkout, auto-break, alerts, daily summary, auto-assign */
let HRRR = 0;
setInterval(async () => { try { const C = hcfg(); const now = Date.now(); const d = dOf(now); const E = hrEmps();
  for (const e of E) { const a = attGet(e.id, d); const sh = hrShift(e, C); const s = dayStatus(e, d, C, a, now);
    if (a && a.in && !a.out) { const last = HRACT[e.uid] || a.in; const idleMs = now - last;
      if (C.autoBreak && +C.idle > 0 && idleMs > C.idle * 6e4 && !onBreak(a)) { a.breaks = [...(a.breaks || []), { s: last, auto: 1 }]; put('att', a); }
      if (C.autoOut && now > msAt(d, sh.out) + 60 * 6e4 && msAt(d, sh.out) > a.in) { const end = Math.max(a.in, Math.min(msAt(d, sh.out), last)); (a.breaks || []).forEach(b => { if (!b.e) b.e = Math.max(b.s, end); }); a.out = end; a.autoOut = 1; put('att', a); }
      if (C.alerts.overBreak && s.over > 0) hrAlert('break', e.id, e.name + ' took ' + s.br + ' min break (limit ' + sh.maxBreak + ')'); }
    if (C.alerts.late && s.st === 'present' && s.late) hrAlert('late', e.id, e.name + ' came ' + s.late + ' min late');
    if (C.alerts.absent && s.st === 'absent' && d === bdToday()) hrAlert('absent', e.id, e.name + ' has not checked in');
  }
  if (C.sum.on && C.sum.phone && hmOf(now) >= C.sum.time && kget('hrSumDay', '') !== d) { kset('hrSumDay', d); try { await hrNotify(C.sum.phone, hrSummary(d)); } catch (er) { console.error('hr summary', er.message); } }
  if (C.assign.on) { const roles = C.assign.roles && C.assign.roles.length ? C.assign.roles : ['call']; const W = E.filter(e => e.uid && (roles.includes(e.role) || (e.role === 'user' && roles.includes('call') && (() => { const x = db.prepare('SELECT role,perms FROM users WHERE id=?').get(e.uid); const P = permsOf(x); return P instanceof Set && P.has('a.confirm'); })()))).filter(e => { const a = attGet(e.id, d); return a && a.in && !a.out && !onBreak(a); });
    if (W.length) for (const o of all('orders').filter(o => o.list === 'web' && o.status === 'Pending' && !o.staff && o.date >= dOf(now - 864e5))) { const w = W[HRRR++ % W.length]; o.staff = w.uid; o.log.push(bdNow() + ' Auto-assigned to ' + w.name); put('orders', o); } }
} catch (e) { console.error('hr job', e.message); } }, 60e3);
function hrSummary(d) { const C = hcfg(); const E = hrEmps(); const S = E.map(e => ({ e, s: dayStatus(e, d, C) })); const P = hrPerf(d, d);
  const pres = S.filter(x => x.s.st === 'present'), late = pres.filter(x => x.s.late), abs = S.filter(x => x.s.st === 'absent');
  const top = P.filter(x => x.conf || x.calls || x.replies)[0]; const conf = P.reduce((a, x) => a + x.conf, 0), calls = P.reduce((a, x) => a + x.calls, 0);
  return `REENLO টিম রিপোর্ট — ${d}\nউপস্থিত: ${pres.length}/${S.filter(x => !['off', 'holiday', 'na'].includes(x.s.st)).length}${late.length ? '\nদেরি: ' + late.map(x => x.e.name + ' (' + x.s.late + 'm)').join(', ') : ''}${abs.length ? '\nঅনুপস্থিত: ' + abs.map(x => x.e.name).join(', ') : ''}\nকল: ${calls} · কনফার্ম: ${conf}${top ? '\nআজকের সেরা: ' + top.name + ' (' + top.conf + ' কনফার্ম, ' + top.calls + ' কল)' : ''}`; }
function hrSaveImg(dataUrl, prefix) { const mm = String(dataUrl || '').match(/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/); if (!mm) return ''; const buf = Buffer.from(mm[2], 'base64'); if (buf.length > 3e6 || buf.length < 100) return '';
  const fn = prefix + Date.now().toString(36) + crypto.randomBytes(4).toString('hex') + '.' + (mm[1] === 'jpeg' ? 'jpg' : mm[1]); fs.mkdirSync(path.join(DATA_DIR, 'uploads'), { recursive: true }); fs.writeFileSync(path.join(DATA_DIR, 'uploads', fn), buf); return '/uploads/' + fn; }
const geoDist = (a, b, c, d) => { const R = 6371e3, t = x => x * Math.PI / 180; const x = Math.sin(t(c - a) / 2) ** 2 + Math.cos(t(a)) * Math.cos(t(c)) * Math.sin(t(d - b) / 2) ** 2; return 2 * R * Math.asin(Math.sqrt(x)); };
function hrTouch(u) { const now = Date.now(); HRACT[u.id] = now; const e = empOfU(u.id); if (!e) return; const a = attGet(e.id, dOf(now)); if (!a || !a.in || a.out) return; const br = (a.breaks || []).find(x => !x.e); if (br && br.auto) { br.e = now; put('att', a); } }
function sopToday() { const T = kget('sopday:' + bdToday(), {}) || {}; return all('sops').map(s => { const steps = (s.steps || []).map((st, i) => { if (st.auto) { const r = sopAuto(st.auto) || {}; return { ...st, ok: !!r.ok, text: r.text || '' }; } const t = (T[s.id] || {})[i]; return { ...st, ok: !!t, by: t ? t.by : '', at: t ? t.at : '' }; }); return { ...s, steps, done: steps.filter(x => x.ok).length, total: steps.length }; }); }

/* SMS gateways */
const SMS_P = {
  bulksmsbd: { n: 'BulkSMSBD', method: 'GET', url: 'http://bulksmsbd.net/api/smsapi?api_key={key}&type=text&number={to}&senderid={sender}&message={msg}', ok: '202', bal: 'http://bulksmsbd.net/api/getBalanceApi?api_key={key}' },
  alpha: { n: 'Alpha SMS (sms.net.bd)', method: 'GET', url: 'https://api.sms.net.bd/sendsms?api_key={key}&msg={msg}&to={to}&sender_id={sender}', ok: '"error":0', bal: 'https://api.sms.net.bd/user/balance/?api_key={key}' },
  greenweb: { n: 'GreenWeb', method: 'GET', url: 'https://api.greenweb.com.bd/api.php?token={key}&to={to}&message={msg}', ok: 'Ok', bal: 'https://api.greenweb.com.bd/g_api.php?token={key}&balance' },
  custom: { n: 'Other gateway (custom URL)', method: 'GET', url: '', ok: '', bal: '' } };
function smsUrl(tpl, c, to, msg) { let u = String(tpl || ''); if (!c.sender) u = u.replace(/[?&][A-Za-z_]+=\{sender\}/g, ''); return u.replace(/\{key\}/g, encodeURIComponent(c.key || '')).replace(/\{sender\}/g, encodeURIComponent(c.sender || '')).replace(/\{to\}/g, '88' + to).replace(/\{to11\}/g, to).replace(/\{msg\}/g, encodeURIComponent(msg)); }
async function smsSend(it) { const c = mcfg().sms; const P = SMS_P[c.provider] || SMS_P.custom; const url = c.url || P.url; if (!c.key && /\{key\}/.test(url)) throw new Error('SMS API key is missing (Marketing → Channels).'); if (!url) throw new Error('Set the SMS gateway URL.');
  const msg = it.sms || it.wa; const method = c.method || P.method; let r;
  try { r = method === 'POST' ? await fetch(smsUrl(url, c, it.phone, msg), { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: smsUrl(c.body || '', c, it.phone, msg).replace(/^\?/, ''), signal: AbortSignal.timeout(20000) }) : await fetch(smsUrl(url, c, it.phone, msg), { signal: AbortSignal.timeout(20000) }); }
  catch (e) { throw new Error('Could not reach the SMS gateway (' + (e.name === 'TimeoutError' ? 'timed out' : 'network error') + ')'); }
  const txt = (await r.text()).slice(0, 400); const ok = c.ok || P.ok; if (!r.ok || (ok && !txt.includes(ok))) throw new Error('SMS gateway: ' + (txt.replace(/\s+/g, ' ').slice(0, 160) || 'HTTP ' + r.status));
  return { wid: '', cost: (+mcfg().cost.sms || 0) * segs(msg), seg: segs(msg) }; }
async function smsBalance() { const c = mcfg().sms; const P = SMS_P[c.provider] || SMS_P.custom; if (!P.bal || !c.key) return { ok: 0, msg: 'Balance check is not available for this gateway.' };
  try { const r = await fetch(smsUrl(P.bal, c, '', ''), { signal: AbortSignal.timeout(15000) }); const t = (await r.text()).slice(0, 300); const m = t.match(/"?balance"?\s*[:=]\s*"?([\d.]+)/i) || t.match(/([\d]+\.?\d*)/); return { ok: r.ok ? 1 : 0, balance: m ? +m[1] : null, raw: t.slice(0, 120) }; }
  catch (e) { return { ok: 0, msg: 'Could not reach the SMS gateway (network error)' }; } }
/* dispatcher */
const chOn = (ch, c) => ch === 'wa' ? c.wa.on && c.wa.token && c.wa.phoneId : ch === 'qr' ? c.qr.send && QR.st === 'open' : ch === 'sms' ? c.sms.on && (c.sms.key || c.sms.url) : false;
const CH_N = { wa: 'WhatsApp API', qr: 'WhatsApp QR', sms: 'SMS' };
function mLog(x) { const id = nextId('mlog'); put('mlog', { id, at: bdNow(), ...x }); if (id % 200 === 0) db.prepare("DELETE FROM docs WHERE col='mlog' AND id<?").run(id - 40000); return id; }
function campBump(id, f) { if (!id) return; const c = get('mcamp', id); if (!c) return; c[f] = (c[f] || 0) + 1; if ((c.sent || 0) + (c.failed || 0) + (c.skipped || 0) >= c.total && c.st === 'running') { c.st = 'done'; c.doneAt = bdNow(); } put('mcamp', c); }
let mBusy = false, lastQr = 0;
const dhakaHour = () => new Date(Date.now() + 6 * 3600e3).getUTCHours();
function quietUntil(c) { if (!c.quiet.on) return 0; const h = dhakaHour(), f = +c.quiet.from, t = +c.quiet.to; const inQ = f > t ? (h >= f || h < t) : (h >= f && h < t); if (!inQ) return 0;
  const d = new Date(Date.now() + 6 * 3600e3); d.setUTCMinutes(0, 0, 0); d.setUTCHours(t); if (d.getTime() <= Date.now() + 6 * 3600e3) d.setUTCDate(d.getUTCDate() + 1); return d.getTime() - 6 * 3600e3 + Math.floor(Math.random() * 20 * 60e3); }
async function mTick() { if (mBusy) return; mBusy = true; try { const c = mcfg(); const now = Date.now();
    const rows = db.prepare('SELECT id,due,data FROM mq WHERE due<=? ORDER BY due,id LIMIT 6').all(now); if (!rows.length) return;
    const q = quietUntil(c);
    for (const row of rows) { const it = J(row.data); const done = () => db.prepare('DELETE FROM mq WHERE id=?').run(row.id);
      if (q && (it.promo || it.camp || c.quiet.orders)) { db.prepare('UPDATE mq SET due=? WHERE id=?').run(q, row.id); continue; }
      if (it.camp) { const cp = get('mcamp', it.camp); if (!cp || cp.st === 'cancelled') { done(); continue; } if (cp.st === 'paused') { db.prepare('UPDATE mq SET due=? WHERE id=?').run(now + 60e3, row.id); continue; } }
      if (it.need) { const cur = it.need.kind === 'i' ? get('incomplete', it.need.id) : get('orders', it.need.id); if (!cur || (it.need.kind === 'i' ? cur.st : cur.status) !== it.need.st) { mLog({ phone: it.phone, name: it.name, ch: '', tpl: it.tpl, text: it.sms, st: 'skipped', err: 'Status changed before the wait ended', oid: it.oid }); done(); continue; } }
      if (it.promo && optouts().some(x => x.p === it.phone)) { mLog({ phone: it.phone, name: it.name, ch: '', tpl: it.tpl, text: it.sms, st: 'skipped', err: 'Opted out', oid: it.oid, camp: it.camp }); campBump(it.camp, 'skipped'); done(); continue; }
      const chain = it.ch === 'auto' ? (c.order || []).filter(x => chOn(x, c)) : [it.ch, ...(it.fb && it.fb !== it.ch ? [it.fb] : [])]; if (!chain.length) { mLog({ phone: it.phone, name: it.name, ch: it.ch === 'auto' ? '' : it.ch, tpl: it.tpl, text: it.sms, st: 'failed', err: 'No messaging channel is connected', oid: it.oid, camp: it.camp }); campBump(it.camp, 'failed'); done(); continue; }
      if (chain[0] === 'qr') { const gap = (+c.qr.gap || 12) * 1000 + Math.random() * 6000; if (now - lastQr < gap) { db.prepare('UPDATE mq SET due=? WHERE id=?').run(lastQr + gap, row.id); continue; } }
      const errs = []; let res = null, used = '';
      for (const ch of chain) { try { if (!chOn(ch, c) && it.ch !== 'auto') throw new Error(CH_N[ch] + (ch === 'qr' && c.qr.send && QR.st !== 'open' ? ' is not connected' : ch === 'qr' ? ' sending is turned off' : ' is off or not set up')); if (ch === 'qr') lastQr = Date.now(); res = ch === 'wa' ? await waSend(it) : ch === 'qr' ? await qrSend(it) : await smsSend(it); used = ch; break; } catch (e) { errs.push(CH_N[ch] + ': ' + e.message); } }
      if (res) { mLog({ phone: it.phone, name: it.name, ch: used, tpl: it.tpl, text: used === 'sms' ? it.sms : it.wa, st: 'sent', err: errs.join(' · '), wid: res.wid, cost: Math.round((res.cost || 0) * 100) / 100, seg: res.seg || 0, oid: it.oid, camp: it.camp }); campBump(it.camp, 'sent'); }
      else { mLog({ phone: it.phone, name: it.name, ch: chain[chain.length - 1], tpl: it.tpl, text: it.sms, st: 'failed', err: errs.join(' · ').slice(0, 400), oid: it.oid, camp: it.camp }); campBump(it.camp, 'failed'); }
      done(); } }
  catch (e) { console.error('marketing queue', e.message); } finally { mBusy = false; } }
setInterval(mTick, 3000);
/* timed automations: incomplete checkouts, review request, come-back offer */
const deliveredAt = o => { const l = [...(o.log || [])].reverse().find(x => /→ Delivered/.test(x)); return l ? l.slice(0, 16) : ''; };
setInterval(() => { try { const R = mrules().filter(r => r.on && ['abandoned', 'after_delivery'].includes(r.ev)); if (!R.length) return; const now = Date.now() + 6 * 3600e3; const ageMin = d => (now - Date.parse(String(d).replace(' ', 'T') + 'Z')) / 60e3;
  const orders = all('orders'); const recent = new Set(orders.filter(o => ageMin(o.date) < 4320).map(o => o.phone)); const lastId = {}; for (const o of orders) lastId[o.phone] = Math.max(lastId[o.phone] || 0, o.id);
  for (const r of R) { const d = Math.max(1, +r.delay || 0);
    if (r.ev === 'abandoned') for (const i of all('incomplete')) { if (i.st !== 'New') continue; const a = ageMin(i.date || i.first); if (a < d || a > d + 2880) continue; if (recent.has(i.phone)) continue; const k = 'i' + i.id + ':r' + r.id; if (sentKey(k)) continue; markKey(k); mQueueTpl(r.tpl, { ...i, id: 'C' + i.id }, { ch: r.ch, k, inc: i.id, tag: 'abandoned' }); }
    if (r.ev === 'after_delivery') { const t = mtpl(r.tpl); for (const o of orders) { if (o.status !== 'Delivered') continue; const dd = deliveredAt(o); if (!dd) continue; const a = ageMin(dd); if (a < d || a > d + 3 * 1440) continue; if (t && t.cat === 'promo' && lastId[o.phone] > o.id) continue; const k = 'o' + o.id + ':r' + r.id; if (sentKey(k)) continue; markKey(k); mQueueTpl(r.tpl, o, { ch: r.ch, k, tag: r.tpl }); } } }
} catch (e) { console.error('marketing timed', e.message); } }, 10 * 60e3);
/* audiences */
/* ---------- Finance: accounts, ledger, categories, recurring, assets, courier settlement ---------- */
const FIN_DEF = { start: '2026-12-06', adAcc: 1, defAcc: 1 };
const FCAT_DEF = { exp: [{ n: 'Ad spend', subs: ['Meta', 'TikTok', 'Google'] }, { n: 'Courier', subs: ['Delivery charge', 'COD charge', 'Return charge'] }, { n: 'Salary', subs: [] }, { n: 'Office rent', subs: [] }, { n: 'Packaging', subs: [] }, { n: 'Utilities', subs: ['Electricity', 'Internet', 'Mobile'] }, { n: 'Product photoshoot', subs: [] }, { n: 'Other', subs: [] }], inc: [{ n: 'Other income', subs: [] }, { n: 'Wholesale', subs: [] }, { n: 'Refund received', subs: [] }] };
const finFiles = L => (Array.isArray(L) ? L : []).slice(0, 10).filter(f => f && /^[a-z0-9]{8,40}\.(jpg|png|webp|pdf)$/.test(String(f.n || ''))).map(f => ({ n: String(f.n), name: str(f.name, 100), type: str(f.type, 5), size: Math.max(0, Math.round(+f.size || 0)) }));
const WS_DEF = { prefix: 'INV-', pad: 4, next: 1, footer: 'Thank you for your business!', payInfo: '', terms: '', bizName: 'REENLO', bizAddr: 'Dhaka, Bangladesh', bizPhone: '09643221188', bizEmail: 'reenlobd@gmail.com', signName: 'Authorised signature', showSign: 1, toFin: 1, finAcc: 0, finCat: 'Wholesale', methods: ['Cash', 'bKash', 'Nagad', 'Bank transfer', 'Cheque'], logo: '', signImg: '' };
function wsCfg() { return { ...WS_DEF, ...(kget('wsale', {}) || {}) }; }
function wsCalc(iv) { const r2 = n => Math.round(n * 100) / 100; iv.sub = r2(iv.items.reduce((a, x) => a + x.qty * x.price, 0)); const d = iv.discPct ? r2(iv.sub * Math.min(100, iv.disc) / 100) : Math.min(iv.disc, iv.sub); iv.discAmt = r2(d); iv.total = r2(iv.sub - d + (iv.ship || 0)); iv.paid = r2((iv.pays || []).reduce((a, p) => a + p.amt, 0)); iv.bal = r2(iv.total - iv.paid); iv.status = iv.paid <= 0 ? 'Unpaid' : iv.bal <= 0 ? 'Paid' : 'Partial'; wsProfit(iv); return iv; }
/* wholesale profit: total billed − (qty × production cost) − extra costs. Cost comes from the website product's cost price, saved on the line when the invoice is saved. */
const WS_XC = ['transport', 'pack', 'logo', 'comm', 'other'];
function wsProfit(iv) { const r2 = n => Math.round(n * 100) / 100; iv.cst = r2(iv.items.reduce((a, x) => a + (x.cost == null ? 0 : x.qty * x.cost), 0)); iv.miss = iv.items.filter(x => x.cost == null).length; iv.xct = r2((iv.xc || []).reduce((a, x) => a + (+x.amt || 0), 0)); iv.pft = r2(iv.total - iv.cst - iv.xct); iv.qty = iv.items.reduce((a, x) => a + x.qty, 0); return iv; }
function wsPCost(pid) { const p = pid ? get('products', +pid) : null; return p && +p.cost > 0 ? +p.cost : null; }
function wsDefCost(iid, name, items) { const L = items || all('witem'); const it = (iid && L.find(x => x.id === +iid)) || L.find(x => x.name === name); if (!it) return null; const pc = wsPCost(it.pid); if (pc != null) return pc; return it.cost != null && it.cost !== '' && Number.isFinite(+it.cost) ? +it.cost : null; }

function upFinFile(b) { const m2 = String(b.data || '').match(/^data:(image\/(?:jpeg|png|webp)|application\/pdf);base64,([A-Za-z0-9+/=]+)$/); if (!m2) return { error: 'Choose an image (JPG, PNG, WEBP) or a PDF.' };
  const buf = Buffer.from(m2[2], 'base64'); if (buf.length > 5 * 1024 * 1024) return { error: 'The file is larger than 5 MB.' }; const sg = buf.subarray(0, 12).toString('hex');
  const ext = sg.startsWith('ffd8ff') ? 'jpg' : sg.startsWith('89504e47') ? 'png' : sg.startsWith('52494646') && buf.subarray(8, 12).toString() === 'WEBP' ? 'webp' : buf.subarray(0, 5).toString() === '%PDF-' ? 'pdf' : ''; if (!ext) return { error: 'This file is not a real image or PDF.' };
  fs.mkdirSync(path.join(DATA_DIR, 'finfiles'), { recursive: true }); const n = crypto.randomBytes(12).toString('hex') + '.' + ext; fs.writeFileSync(path.join(DATA_DIR, 'finfiles', n), buf);
  return { n, name: str(b.name, 100) || ('file.' + ext), type: ext, size: buf.length }; }
function fcfg() { return { ...FIN_DEF, ...(kget('fin', {}) || {}) }; }
function fcats() { const c = kget('fcat', null); if (c) return c; const x = JSON.parse(JSON.stringify(FCAT_DEF)); for (const e of all('expenses')) if (e.cat && !/^ad spend/i.test(e.cat) && !x.exp.some(y => y.n.toLowerCase() === String(e.cat).toLowerCase())) x.exp.push({ n: e.cat, subs: [] }); return x; }
function faccs() { let L = all('facc'); if (!L.length) { put('facc', { id: 1, name: 'Bank', type: 'bank', open: 0, openDate: fcfg().start, note: '' }); L = all('facc'); } return L; }
const fRate = () => +((kget('settings', {}) || {}).rate) || 125;
const fdate = d => /^\d{4}-\d{2}-\d{2}$/.test(String(d || '')) ? String(d) : bdToday();
/* every money movement, newest last */
function fLedger() { const C = fcfg(), A = faccs(), open = Object.fromEntries(A.map(a => [a.id, a.openDate || C.start])); const E = []; const ok = (acc, d) => open[acc] && d >= open[acc];
  for (const t of all('ftx')) { if (t.kind === 'transfer') { if (ok(t.acc, t.date)) E.push({ k: 'tx' + t.id, id: t.id, date: t.date, acc: t.acc, dir: 'out', amt: t.amt, cat: 'Transfer', sub: '', desc: 'Transfer to ' + ((A.find(a => a.id === t.to) || {}).name || '?') + (t.note ? ' · ' + t.note : ''), src: 'Transfer', at: t.at || '' }); if (ok(t.to, t.date)) E.push({ k: 'tx' + t.id + 'b', id: t.id, date: t.date, acc: t.to, dir: 'in', amt: t.amt, cat: 'Transfer', sub: '', desc: 'Transfer from ' + ((A.find(a => a.id === t.acc) || {}).name || '?') + (t.note ? ' · ' + t.note : ''), src: 'Transfer', at: t.at || '' }); continue; }
    if (ok(t.acc, t.date)) E.push({ k: 'tx' + t.id, id: t.id, date: t.date, acc: t.acc, dir: t.kind === 'withdraw' ? 'out' : 'in', amt: t.amt, cat: t.cat || (t.kind === 'deposit' ? 'Deposit' : t.kind === 'withdraw' ? 'Withdrawal' : 'Income'), sub: t.sub || '', desc: t.note || '', src: { deposit: 'Deposit', withdraw: 'Withdrawal', income: 'Income' }[t.kind] || 'Manual', at: t.at || '' }); }
  for (const e of all('expenses')) { const acc = +e.acc || C.defAcc; if (!ok(acc, e.date)) continue; const amt = +e.bdt || (+e.usd || 0) * fRate(); if (amt > 0) E.push({ k: 'ex' + e.id, id: e.id, date: e.date, acc, dir: 'out', amt: Math.round(amt * 100) / 100, cat: e.cat || 'Expense', sub: e.sub || '', desc: e.src || '', src: e.payroll ? 'Payroll' : e.rec ? 'Recurring' : 'Expense', at: '' }); }
  const OV = kget('fovr', {}) || {};
  if (C.adAcc) for (const x of allAdDaily(open[C.adAcc] || C.start, '2999-12-31')) { const ov = OV['ad|' + x.date + '|' + x.plat + '|' + x.acc] || {}; if (ov.hide) continue; const amt = +x.bdt || (+x.usd || 0) * fRate(); if (amt > 0 && ok(ov.acc || C.adAcc, x.date)) E.push({ k: 'ad' + x.date + (x.plat || '') + (x.name || ''), date: x.date, acc: ov.acc || C.adAcc, dir: 'out', amt: Math.round(amt * 100) / 100, cat: 'Ad spend', sub: (x.plat || 'meta').replace(/^./, c => c.toUpperCase()), desc: x.name || '', src: 'Ads (synced)', at: '' }); }
  for (const p of all('cpay')) { const acc = +p.acc || C.defAcc; if (!ok(acc, p.date)) continue; const amt = p.recv != null && p.recv !== '' ? +p.recv : p.tot.net; if (amt) E.push({ k: 'cp' + p.id, id: p.id, date: p.date, acc, dir: amt >= 0 ? 'in' : 'out', amt: Math.abs(amt), cat: 'Courier payment', sub: p.cour || 'Steadfast', desc: (p.code || 'Payout') + ' · ' + p.tot.rows + ' parcels', src: 'Courier settlement', at: p.at || '' }); }
  for (const a of all('fasset')) { if (!a.acc || !ok(+a.acc, a.date)) continue; E.push({ k: 'as' + a.id, id: a.id, date: a.date, acc: +a.acc, dir: 'out', amt: +a.price || 0, cat: 'Asset purchase', sub: a.cat || '', desc: a.name, src: 'Asset', at: '' }); if (a.status === 'sold' && a.soldAt && +a.soldPrice > 0 && ok(+a.acc, a.soldAt)) E.push({ k: 'as' + a.id + 's', id: a.id, date: a.soldAt, acc: +a.acc, dir: 'in', amt: +a.soldPrice, cat: 'Asset sale', sub: a.cat || '', desc: a.name, src: 'Asset', at: '' }); }
  return E.sort((a, b) => (a.date + a.at).localeCompare(b.date + b.at)); }
function fBalances(E) { E = E || fLedger(); const A = faccs(); const bal = Object.fromEntries(A.map(a => [a.id, +a.open || 0])); for (const e of E) if (bal[e.acc] != null) bal[e.acc] += e.dir === 'in' ? e.amt : -e.amt; return bal; }
/* courier settlement */
const fcod = o => { const t = o.items.reduce((a, c) => a + c.price * c.qty, 0) + (+o.ship || 0) - (+o.disc || 0); return Math.max(0, t - (+o.adv || 0) - (o.pay === 'ssl' && o.paid ? t : 0)); };
const fnum = v => { const n = parseFloat(String(v ?? '').replace(/[^\d.-]/g, '')); return isFinite(n) ? n : 0; };
function cpCheck(rows, code) { const O = all('orders'); const byCn = new Map(), byTr = new Map(), byId = new Map(); for (const o of O) { if (o.cn) byCn.set(String(o.cn), o); if (o.track) byTr.set(String(o.track).toUpperCase(), o); byId.set(+o.id, o); }
  const seen = new Map(); const prev = new Map(); for (const p of all('cpay')) for (const r of p.rows || []) if (r.track) prev.set(String(r.track).toUpperCase(), p.code || ('#' + p.id));
  return rows.slice(0, 5000).map(r0 => { const r = { inv: str(r0.inv, 30).trim(), track: str(r0.track, 40).trim(), cid: str(r0.cid, 30).trim(), name: str(r0.name, 60), phone: str(r0.phone, 20), dst: str(r0.dst, 30), ast: str(r0.ast, 30), cod: fnum(r0.cod), ship: fnum(r0.ship), fee: fnum(r0.fee), when: str(r0.when, 30) };
    const canc = /cancel/i.test(r.dst), part = /partial/i.test(r.dst); r.col = canc ? 0 : r.cod; r.net = Math.round((r.col - r.ship - r.fee) * 100) / 100;
    const m = /^RN(\d+)$/i.exec(r.inv); const o = (r.cid && byCn.get(r.cid)) || (r.track && byTr.get(r.track.toUpperCase())) || (m && byId.get(+m[1])) || null; r.oid = o ? o.id : 0; const why = [];
    const key = r.track.toUpperCase(); if (key && seen.has(key)) { r.res = 'no'; why.push('Same tracking code twice in this file'); } else if (key && prev.has(key) && prev.get(key) !== code) { r.res = 'no'; why.push('Already paid in ' + prev.get(key)); }
    else if (!o) { r.res = 'ext'; why.push('Not an order on this website'); }
    else if (o.cp && o.cp.code && o.cp.code !== code) { r.res = 'no'; why.push('Order already paid in ' + o.cp.code); }
    else { const exp = fcod(o); r.exp = exp; r.ost = o.status;
      if (canc) { r.res = 'look'; why.push('Cancelled — return charge ' + r.ship); }
      else if (part) { r.res = 'look'; why.push('Partly delivered — collected ' + r.col + ' of ' + exp); }
      else if (Math.abs(r.col - exp) > 1) { r.res = 'look'; why.push((r.col < exp ? 'Collected less' : 'Collected more') + ' than the order (' + r.col + ' vs ' + exp + ')'); }
      else r.res = 'ok'; }
    if (key) seen.set(key, 1); r.why = why.join('; '); return r; }); }
function cpTotals(rows) { const t = { rows: rows.length, col: 0, ship: 0, fee: 0, net: 0, ok: 0, look: 0, no: 0, ext: 0 }; for (const r of rows) { if (r.res !== 'no') { t.col += r.col; t.ship += r.ship; t.fee += r.fee; } t[r.res] = (t[r.res] || 0) + 1; } for (const k of ['col', 'ship', 'fee']) t[k] = Math.round(t[k] * 100) / 100; t.net = Math.round((t.col - t.ship - t.fee) * 100) / 100; return t; }
function cpReceivable(C) { C = C || fcfg(); const L = []; for (const o of all('orders')) { if (!['Delivered', 'Partial'].includes(o.status) || o.cp) continue; const d = deliveredAt(o) || ''; if (!d || d.slice(0, 10) < C.start) continue; const age = Math.max(0, Math.floor((Date.parse(bdToday()) - Date.parse(d.slice(0, 10))) / 864e5)); L.push({ id: o.id, name: o.name, phone: o.phone, cour: o.cour || 'Steadfast', track: o.track || o.cn || '', dAt: d, age, cod: fcod(o), ship: +o.ship || 0, status: o.status }); } return L.sort((a, b) => b.age - a.age); }
/* recurring expenses — once a day */
setInterval(() => { try { const R = kget('frec', []) || []; if (!R.length) return; const t = bdToday(), mo = t.slice(0, 7), day = +t.slice(8, 10); let ch = 0;
  for (const r of R) { if (!r.on || r.last === mo || day < Math.min(28, +r.day || 1)) continue; put('expenses', { id: nextId('expenses'), date: t, cat: r.cat, sub: r.sub || '', src: (r.src || r.cat) + ' (monthly)', usd: 0, bdt: +r.bdt || 0, acc: +r.acc || fcfg().defAcc, rec: r.id, by: 'Auto' }); r.last = mo; ch = 1; }
  if (ch) kset('frec', R); } catch (e) { } }, 30 * 60e3);
/* ---------- Imported customers (from the old website) ---------- */
const ocPhone = v => { let d = String(v ?? '').replace(/[০-৯]/g, c => '০১২৩৪৫৬৭৮৯'.indexOf(c)).replace(/\D/g, ''); if (d.startsWith('880')) d = d.slice(2); else if (d.startsWith('88') && d.length === 13) d = d.slice(2); if (d.length === 10 && d.startsWith('1')) d = '0' + d; return /^01[3-9]\d{8}$/.test(d) ? d : ''; };
let ocCache = null; const ocAll = () => { if (!ocCache) { ocCache = new Map(); for (const r of db.prepare("SELECT data FROM docs WHERE col='ocust'").all()) { const x = J(r.data); ocCache.set(x.phone, x); } } return ocCache; };
function ocPids(names, codes) { const P = all('products'); const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9ঀ-৿]+/g, ' ').trim(); const out = new Set();
  const byName = new Map(P.map(p => [norm(p.name), p.id])); const bySku = new Map(); for (const p of P) { if (p.sku) bySku.set(norm(p.sku), p.id); for (const v of p.vars || []) if (v.sku) bySku.set(norm(v.sku), p.id); }
  for (const n of names) { const id = byName.get(norm(n)); if (id) out.add(+id); } for (const c of codes) { const id = bySku.get(norm(c)); if (id) out.add(+id); } return [...out]; }
function ocImport(rows, who, file) { let added = 0, updated = 0, bad = 0; const now = bdNow(); const split = v => String(v || '').split(/\s*,\s*/).map(x => x.trim()).filter(Boolean).slice(0, 30);
  db.exec('BEGIN'); try { for (const r of rows) { const phone = ocPhone(r.phone); if (!phone) { bad++; continue; } const id = +phone; const old = get('ocust', id);
      const names = split(r.prods), codes = split(r.codes); const last = /^\d{4}-\d{2}-\d{2}/.test(String(r.last || '')) ? String(r.last).slice(0, 10) : '';
      const x = { id, phone, name: str(r.name, 80).trim() || (old && old.name) || '', addr: str(r.addr, 300).trim() || (old && old.addr) || '', dist: str(r.dist, 40).trim() || (old && old.dist) || '', src: str(r.src, 30).trim().toUpperCase() || (old && old.src) || '',
        n: Math.max(0, Math.min(999, Math.round(num(r.n)) || 0)), prods: names.length ? names : (old && old.prods) || [], codes: codes.length ? codes : (old && old.codes) || [], last: last || (old && old.last) || '', at: (old && old.at) || now, upd: now, file: str(file, 80) };
      x.pids = ocPids(x.prods, x.codes); put('ocust', x); old ? updated++ : added++; } db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
  ocCache = null; global.__custL = null; return { added, updated, bad }; }
/* Category ids with all their parent categories, so choosing a main category also finds products in its sub-categories. */
const catUp = () => { const L = kget('cats', []) || []; const par = Object.fromEntries(L.map(c => [String(c.id), String(c.parent || '')])); return id => { const out = []; let k = String(id || ''), n = 0; while (k && n++ < 6) { out.push(k); k = par[k] || ''; } return out; }; };
const NOT_BOUGHT = ['Cancelled', 'Pending Cancel', 'Returned', 'Pending Return', 'Lost'];
// Repeat customers: for each order, how many earlier orders of the same phone were delivered.
// Customers imported from the old website count only if the import shows they bought (orders or products listed).
function repIdx(list) { const by = {}; for (const o of (list || all('orders'))) { const ph = String(o.phone || ''); if (ph) (by[ph] = by[ph] || []).push(o); } const oc = ocAll(); const R = {}; const DONE = ['Delivered', 'Partial'];
  for (const ph of new Set([...Object.keys(by)])) { const L = by[ph]; const done = L.filter(o => DONE.includes(o.status)).map(o => [String(o.date || ''), o.id]); const x = oc.get(ph); const bought = x && (+x.n > 0 || (x.prods || []).length || (x.codes || []).length); const oldN = bought ? Math.max(1, +x.n || 0) : 0; const oldAt = x ? String(x.at || '') : '';
    const doneByOld = oldN ? done.filter(([d]) => d <= oldAt).length : 0;
    for (const o of L) { const d = String(o.date || ''); const n = done.filter(([dd, id]) => id !== o.id && dd < d).length; const old = oldN && d > oldAt ? Math.max(0, oldN - doneByOld) : 0; if (n + old) R[o.id] = [n + old, old]; } }
  return R; }
function custIndex() { const C = {}; const prods = Object.fromEntries(all('products').map(p => [p.id, p])); const up = catUp();
  for (const o of all('orders')) { if (!/^01[3-9]\d{8}$/.test(String(o.phone || ''))) continue; const c = C[o.phone] = C[o.phone] || { phone: o.phone, name: o.name, addr: o.addr, zone: o.zone, n: 0, done: 0, can: 0, ret: 0, spend: 0, first: o.date, last: o.date, pids: new Set(), cats: new Set(), ords: [], lastItem: '' };
    c.ords.push([String(o.date || '').slice(0, 10), o.status || '']);
    c.n++; if (o.date > c.last) { c.last = o.date; c.name = o.name || c.name; c.addr = o.addr || c.addr; c.zone = o.zone || c.zone; c.lastItem = itemTxt((o.items || []).slice(0, 1)); } if (o.date < c.first) c.first = o.date;
    if (['Delivered', 'Partial'].includes(o.status)) { c.done++; try { c.spend += orderTotal(o); } catch (e) { } } else if (['Cancelled', 'Pending Cancel'].includes(o.status)) c.can++; else if (['Returned', 'Pending Return', 'Lost'].includes(o.status)) c.ret++;
    if (!NOT_BOUGHT.includes(o.status)) for (const i of o.items || []) { c.pids.add(+i.pid); const p = prods[i.pid]; if (p && p.cat) up(p.cat).forEach(k => c.cats.add(k)); } }
  for (const x of ocAll().values()) { let c = C[x.phone]; const d = x.last || '';
    if (!c) c = C[x.phone] = { phone: x.phone, name: x.name, addr: x.addr, zone: /dhaka|ঢাকা/i.test(x.dist || x.addr || '') ? 'in' : 'out', n: 0, done: 0, can: 0, ret: 0, spend: 0, first: d, last: d, pids: new Set(), cats: new Set(), ords: [], lastItem: (x.prods || [])[0] || '' };
    else { if (!c.name) c.name = x.name; if (!c.addr) c.addr = x.addr; if (d && d < c.first) c.first = d; if (d > c.last) c.last = d; }
    c.n += x.n || 0; c.done += x.n || 0; c.old = { n: x.n || 0, last: x.last || '', prods: x.prods || [], src: x.src || '', dist: x.dist || '' };
    if (d) c.ords.push([String(d).slice(0, 10), 'Delivered']);
    for (const pid of x.pids || []) { c.pids.add(+pid); const p = prods[pid]; if (p && p.cat) up(p.cat).forEach(k => c.cats.add(k)); } }
  return C; }
function audience(f) { f = f || {}; const blocked = new Set(kget('blocked', []) || []); const opt = new Set(optouts().map(x => x.p)); const today = Date.now() + 6 * 3600e3; const days = d => (today - Date.parse(String(d).slice(0, 10) + 'T00:00:00Z')) / 864e5;
  let L = [];
  if (f.src === 'list') { const ph = [...new Set(String(f.list || '').split(/[\s,;]+/).map(x => x.replace(/^\+?88/, '')).filter(x => /^01[3-9]\d{8}$/.test(x)))]; const P = ph.length ? crPeople() : new Map(); L = ph.map(p => { const c = P.get(p); return { phone: p, name: c ? String(c.name || '').replace(CR_NAME_RX, '') : '', last: c ? c.last : '', lastItem: c ? c.item : '' }; }); }
  else if (f.src === 'incomplete') { const ordered = new Set(all('orders').map(o => o.phone)); const seen = new Set(); for (const i of all('incomplete').sort((a, b) => String(b.date).localeCompare(String(a.date)))) { if (i.st === 'Converted' || ordered.has(i.phone) || seen.has(i.phone) || !/^01[3-9]\d{8}$/.test(i.phone || '')) continue; if (f.lastMax && days(i.date) > +f.lastMax) continue; if (f.lastMin && days(i.date) < +f.lastMin) continue; seen.add(i.phone); L.push({ phone: i.phone, name: i.name || '', last: i.date, lastItem: itemTxt((i.items || []).slice(0, 1)) }); } }
  else { const pids = (f.pids || []).map(Number), nots = (f.notPids || []).map(Number); const area = String(f.area || '').toLowerCase().trim();
    const cats = (Array.isArray(f.cats) ? f.cats : []).map(String), notCats = (Array.isArray(f.notCats) ? f.notCats : []).map(String), sts = (Array.isArray(f.sts) ? f.sts : []).map(String); const inDays = Math.max(0, Math.round(+f.inDays || 0));
    const since = inDays ? new Date(today - (inDays - 1) * 864e5).toISOString().slice(0, 10) : '';
    for (const c of Object.values(custIndex())) { const dl = days(c.last);
      if (f.lastMin && dl < +f.lastMin) continue; if (f.lastMax && dl > +f.lastMax) continue; if (f.from && String(c.last).slice(0, 10) < f.from) continue; if (f.to && String(c.last).slice(0, 10) > f.to) continue;
      if (pids.length && !pids.some(p => c.pids.has(p))) continue; if (nots.length && nots.some(p => c.pids.has(p))) continue; if (f.cat && !c.cats.has(String(f.cat))) continue;
      if (cats.length && !cats.some(k => c.cats.has(k))) continue; if (notCats.length && notCats.some(k => c.cats.has(k))) continue;
      if (inDays || sts.length) { const q = c.ords.filter(([d, st]) => (!inDays || d >= since) && (!sts.length || sts.includes(st))); if (!q.length) continue; }
      if (f.minDone && c.done < +f.minDone) continue;
      if (f.minOrders && c.n < +f.minOrders) continue; if (f.maxOrders && c.n > +f.maxOrders) continue; if (f.minSpend && c.spend < +f.minSpend) continue; if (f.maxSpend && c.spend > +f.maxSpend) continue;
      if (f.outcome === 'delivered' && !c.done) continue; if (f.outcome === 'never' && c.done) continue; if (f.exRet && c.ret >= 1 && c.ret >= c.done) continue; if (f.exCan && c.can >= 2 && !c.done) continue;
      if (f.zone && c.zone !== f.zone) continue; if (area && !String(c.addr || '').toLowerCase().includes(area)) continue;
      L.push({ phone: c.phone, name: c.name, last: c.last, n: c.n, spend: Math.round(c.spend), lastItem: c.lastItem, addr: c.addr }); } }
  const out = [], ex = { blocked: 0, optout: 0 }; for (const x of L) { if (blocked.has(x.phone)) { ex.blocked++; continue; } if (f.promo !== false && opt.has(x.phone)) { ex.optout++; continue; } out.push(x); }
  return { list: out.sort((a, b) => String(b.last || '').localeCompare(String(a.last || ''))), ex }; }
/* ---------- Personal tracked links: SITE/r/<code> → counts the click (people only, not link previews) → product page tagged with the campaign ---------- */
const LINK_KEY = () => { let k = kget('mlinkKey', ''); if (!k) { k = crypto.randomBytes(16).toString('hex'); kset('mlinkKey', k); } return k; };
const linkCode = id => id.toString(36) + crypto.createHmac('sha256', LINK_KEY()).update(String(id)).digest('hex').slice(0, 3);
const linkId = code => { const m = String(code || '').match(/^([0-9a-z]+)([0-9a-f]{3})$/); if (!m) return 0; const id = parseInt(m[1], 36); return id > 0 && linkCode(id) === code ? id : 0; };
const BOT_UA = /bot|crawl|spider|facebookexternalhit|facebot|whatsapp|telegram|slack|discord|preview|skype|linkedin|twitter|pinterest|curl|wget|python|headless|go-http|okhttp|java\/|axios|node-fetch|meta-externalagent/i;
const campTarget = cp => { const p = cp.pid ? get('products', +cp.pid) : null; return p ? purlS(p) : (/^\/[^\s]*$/.test(cp.path || '') ? cp.path : '/'); };
const prodVars = cp => { const p = cp.pid ? get('products', +cp.pid) : null; return p ? { product: p.name, price: Math.round(+(p.sale || p.price) || 0).toLocaleString('en-IN') } : {}; };
/* ---------- Customer Report: segments, automatic follow-ups, tags, saved views ---------- */
const CR_DEF = { one: [30, 60, 120, 240, 365], two: [90, 240, 365], many: [60, 180], second: [20, 45], hiRet: 30, hiMin: 2, vipN: 3, vipSpend: 5000, dormant: 60 };
const CR_SEG = { champ: 'Champions', loyal: 'Loyal Customers', potential: 'Potential Loyalists', recent: 'Recent Customers', promising: 'Promising', attention: 'Need Attention', sleep: 'About To Sleep', atrisk: 'At Risk', cantlose: "Can't Lose Them", hiber: 'Hibernating', lost: 'Lost', second: 'Second-buy window' };
function crCfg() { const c = kget('crcfg', {}) || {}; const o = { ...CR_DEF }; for (const k of Object.keys(CR_DEF)) if (c[k] !== undefined) o[k] = c[k]; o.auto = Array.isArray(c.auto) ? c.auto : []; return o; }
function crSegOf(n, d, c) { if (!n) return ''; if (n >= 3) return d <= c.many[0] ? 'champ' : d <= c.many[1] ? 'loyal' : 'cantlose';
  if (n === 2) return d <= c.two[0] ? 'potential' : d <= c.two[1] ? 'atrisk' : d <= c.two[2] ? 'hiber' : 'lost';
  const o = c.one; return d <= o[0] ? 'recent' : d <= o[1] ? 'promising' : d <= o[2] ? 'attention' : d <= o[3] ? 'sleep' : d <= o[4] ? 'hiber' : 'lost'; }
const crMerge = () => kget('cmerge', {}) || {};
/* One row per customer: successful purchases (site orders + the old-website count, without counting the same order twice) and the last purchase date. */
function crPeople() { const M = crMerge(), mp = p => M[p] || p; const C = new Map(); const g = ph => { let c = C.get(ph); if (!c) { c = { phone: ph, name: '', done: 0, last: '', item: '', dates: [] }; C.set(ph, c); } return c; };
  for (const o of all('orders')) { if (!/^01[3-9]\d{8}$/.test(String(o.phone || ''))) continue; const c = g(mp(o.phone)); const d = String(o.date || '').slice(0, 10); if (!c.name || d >= c.last) c.name = o.name || c.name;
    if (['Delivered', 'Partial'].includes(o.status)) { c.done++; c.dates.push(d); if (d > c.last) { c.last = d; c.item = itemTxt((o.items || []).slice(0, 1)); } } }
  for (const x of ocAll().values()) { const c = g(mp(x.phone)); if (!c.name) c.name = x.name || ''; const ol = String(x.last || '').slice(0, 10); const extra = Math.max(0, (x.n || 0) - c.dates.filter(d => !ol || d <= ol).length);
    if (extra) { c.done += extra; if (ol > c.last) { c.last = ol; c.item = (x.prods || [])[0] || c.item; } } }
  return C; }
function crTargets(seg, c) { c = c || crCfg(); const today = Date.parse(bdNow().slice(0, 10) + 'T00:00:00Z'); const out = [];
  for (const p of crPeople().values()) { if (!p.done || !p.last) continue; const d = Math.round((today - Date.parse(p.last + 'T00:00:00Z')) / 864e5);
    const hit = seg === 'second' ? p.done === 1 && d >= c.second[0] && d <= c.second[1] : crSegOf(p.done, d, c) === seg; if (hit) out.push(p); }
  return out; }
/* Each automatic follow-up rule sends once per customer per purchase (a new purchase starts a new cycle). Runs once a day after 11:00 (Bangladesh time). */
function crAutoRun(force, only) { const c = crCfg(); const out = []; const today = bdNow().slice(0, 10); const opt = new Set(optouts().map(x => x.p)); const blocked = new Set(kget('blocked', []) || []);
  for (const r of c.auto) { if (only && r.id !== only) continue; if (!r.on && !force) continue; const t = mtpl(r.tpl); if (!t) continue;
    const L = crTargets(r.seg, c).filter(p => !opt.has(p.phone) && !blocked.has(p.phone) && !sentKey('cra:' + r.id + ':' + p.phone + ':' + p.last)).slice(0, Math.max(1, Math.min(2000, +r.max || 300)));
    if (!L.length) { out.push({ id: r.id, n: 0 }); continue; }
    const cp = { id: nextId('mcamp'), name: 'Auto · ' + (CR_SEG[r.seg] || r.seg) + ' · ' + today, at: bdNow(), by: 'Customer Report (auto)', aud: { src: 'list', list: L.map(p => p.phone).join(' ') }, audName: CR_SEG[r.seg] || r.seg, pid: 0, kind: 'auto', cr: r.id, tpl: t.key, wa: '', sms: '', ch: r.ch || 'auto', promo: true, sched: 0, st: 'scheduled', total: 0 };
    campLaunch(cp); for (const p of L) markKey('cra:' + r.id + ':' + p.phone + ':' + p.last); r.lastRun = bdNow(); r.lastN = cp.total; out.push({ id: r.id, n: cp.total, camp: cp.id }); }
  const cc = kget('crcfg', {}) || {}; cc.auto = c.auto; kset('crcfg', cc); return out; }
setInterval(() => { try { const now = bdNow(); if (+now.slice(11, 13) < 11 || kget('crautoDay', '') === now.slice(0, 10)) return; kset('crautoDay', now.slice(0, 10)); const r = crAutoRun(false); const n = r.reduce((a, x) => a + x.n, 0); if (n) logAct('Customer Report', 'Automatic follow-ups queued for ' + n + ' customers'); } catch (e) { console.error('cr auto', e.message); } }, 10 * 60e3);
const CR_NAME_RX = /^\s*(নাম|name|nam|customer|কাস্টমার)\s*[:：\-–]\s*/i;
function campLaunch(cp) { const { list } = audience(cp.aud); const t = cp.tpl ? mtpl(cp.tpl) : null; const tag = 'c' + cp.id; let due = cp.sched && cp.sched > Date.now() ? cp.sched : Date.now();
  cp.total = list.length; cp.phones = list.map(x => x.phone); cp.st = 'running'; cp.startAt = bdNow(); cp.sent = 0; cp.failed = 0; cp.skipped = 0; put('mcamp', cp);
  const pv = prodVars(cp), target = campTarget(cp); const usesLink = /\{link\}/.test((cp.wa || (t && t.wa) || '') + (cp.sms || (t && t.sms) || ''));
  let seq = +kget('mlinkSeq', 0) || 0; db.exec('BEGIN');
  try { for (const x of list) { const v = { ...mVars({ name: x.name || 'গ্রাহক', items: [] }, tag), last_product: x.lastItem || 'REENLO', ...pv };
      if (usesLink) { seq++; put('mlink', { id: seq, c: cp.id, p: x.phone, u: target, n: 0 }); v.link = SITE() + '/r/' + linkCode(seq); }
      const wa = mFill(cp.wa || (t && t.wa) || '', v), sms = mFill(cp.sms || (t && t.sms) || cp.wa || '', v);
      mEnqueue({ phone: x.phone, name: x.name || '', ch: cp.ch, tpl: cp.tpl || '', promo: cp.promo === false ? 0 : 1, wa, sms, vals: t ? mOrderVars(t.wa).map(k => String(v[k] ?? '-')) : [], camp: cp.id }, due); due += 50; }
    db.exec('COMMIT'); } catch (e) { db.exec('ROLLBACK'); throw e; }
  kset('mlinkSeq', seq); if (!list.length) { cp.st = 'done'; cp.doneAt = bdNow(); put('mcamp', cp); } return cp; }
function linkClick(req, res, code) { const id = linkId(code); const L = id ? get('mlink', id) : null; const dest = L ? L.u : '/';
  const q = new URLSearchParams({ utm_source: 'reenlo_msg', utm_medium: 'message', utm_campaign: L ? 'c' + L.c : 'link' }); if (L) q.set('mk', code);
  if (L && req.method === 'GET' && !BOT_UA.test(String(req.headers['user-agent'] || ''))) { L.n = (L.n || 0) + 1; L.l = bdNow(); if (!L.f) L.f = L.l; put('mlink', L); }
  res.writeHead(302, { location: dest + (dest.includes('?') ? '&' : '?') + q, 'cache-control': 'no-store' }); res.end(); }
setInterval(() => { try { for (const cp of all('mcamp')) if (cp.st === 'scheduled' && cp.sched <= Date.now()) campLaunch(cp); } catch (e) { console.error('campaign', e.message); } }, 30e3);
function campStats(cp, orders) { const ph = new Set(cp.phones || []); const start = cp.startAt || cp.at; const endD = new Date(Date.parse(String(start).replace(' ', 'T') + 'Z') + 7 * 864e5).toISOString().slice(0, 16).replace('T', ' ');
  const tag = 'c' + cp.id; const bad = ['Cancelled', 'Returned', 'Pending Return', 'Lost', 'Pending Cancel']; const tv = o => { try { return orderTotal(o); } catch (e) { return 0; } };
  const os = (orders || all('orders')).filter(o => o.date >= start && (((o.meta || {}).uc === tag) || (ph.has(o.phone) && o.date <= endD)));
  let rev = 0, del = 0, direct = 0; for (const o of os) { if ((o.meta || {}).uc === tag) direct++; if (!bad.includes(o.status)) rev += tv(o); if (['Delivered', 'Partial'].includes(o.status)) del += tv(o); }
  const cost = db.prepare("SELECT COALESCE(SUM(json_extract(data,'$.cost')),0) c FROM docs WHERE col='mlog' AND json_extract(data,'$.camp')=?").get(cp.id).c;
  const lk = db.prepare("SELECT COUNT(*) n, SUM(CASE WHEN json_extract(data,'$.n')>0 THEN 1 ELSE 0 END) p, COALESCE(SUM(json_extract(data,'$.n')),0) t FROM docs WHERE col='mlink' AND json_extract(data,'$.c')=?").get(cp.id);
  return { orders: os.length, direct, influenced: os.length - direct, revenue: Math.round(rev), delivered: Math.round(del), cost: Math.round(cost * 100) / 100, links: lk.n || 0, clicked: lk.p || 0, clicks: lk.t || 0,
    queued: db.prepare("SELECT COUNT(*) n FROM mq WHERE json_extract(data,'$.camp')=?").get(cp.id).n }; }
function campPeople(cp, fullPh) { const ord = new Map(), byMk = new Map(); const start = cp.startAt || cp.at; const P = new Set(cp.phones || []); for (const o of all('orders')) if (o.date >= start && (P.has(o.phone) || (o.meta || {}).uc === 'c' + cp.id)) { const r = { id: o.id, st: o.status, d: o.date }; const a = ord.get(o.phone) || []; a.push(r); ord.set(o.phone, a); const mk = (o.meta || {}).mk; if (mk) { const b2 = byMk.get(mk) || []; b2.push(r); byMk.set(mk, b2); } }
  const rows = db.prepare("SELECT data FROM docs WHERE col='mlink' AND json_extract(data,'$.c')=? AND json_extract(data,'$.n')>0 ORDER BY json_extract(data,'$.l') DESC LIMIT 2000").all(cp.id).map(r => J(r.data));
  const cust = custIndex(); return rows.map(L => { const os = [...(ord.get(L.p) || [])]; for (const r of byMk.get(linkCode(L.id)) || []) if (!os.some(x => x.id === r.id)) os.push(r); return { phone: fullPh ? L.p : maskPhone(L.p), name: (cust[L.p] || {}).name || '', clicks: L.n, first: L.f, last: L.l, orders: os }; }); }
/* ---------- Facebook custom audiences from saved audiences (phones are SHA-256 hashed, as Meta requires) ---------- */
async function mPost(a, path, params) { const q = new URLSearchParams({ ...Object.fromEntries(Object.entries(params || {}).map(([k, v]) => [k, typeof v === 'object' ? JSON.stringify(v) : String(v)])), access_token: a.token });
  if (a.secret) q.set('appsecret_proof', crypto.createHmac('sha256', a.secret).update(a.token).digest('hex')); const v = kget('metaVer', MV_LIST[0]);
  let r; try { r = await fetch(GRAPH() + '/' + v + '/' + path, { method: 'POST', body: q, signal: AbortSignal.timeout(60000) }); } catch (e) { throw new Error('Could not reach Meta (' + (e.name === 'TimeoutError' ? 'timed out' : 'network error') + ')'); }
  const j = await r.json().catch(() => ({})); if (j.error) { const m = j.error.error_user_msg || j.error.message || 'Meta error'; throw new Error(j.error.code === 190 ? 'Access token is invalid or expired — create a new System User token.' : /terms|tos/i.test(m) ? 'Accept the Custom Audience terms in Ads Manager first (Audiences → Create → Custom audience → Customer list), then try again. Meta says: ' + m : /permission|ads_management/i.test(m) ? 'The access token needs the ads_management permission. Meta says: ' + m : m); } return j; }
const fbPhone = p => crypto.createHash('sha256').update('88' + String(p).replace(/^\+?88/, '')).digest('hex');
async function audToFb(aud, a) { const { list } = audience({ ...aud.f, promo: false }); if (!list.length) throw new Error('This audience is empty — nothing to send to Facebook.');
  aud.fb = aud.fb || {}; let fa = aud.fb[a.id];
  if (!fa || !fa.id) { const r = await mPost(a, 'act_' + actNum(a.id) + '/customaudiences', { name: 'REENLO · ' + aud.name, subtype: 'CUSTOM', description: 'Synced from the REENLO admin (Marketing → Audience)', customer_file_source: 'USER_PROVIDED_ONLY' }); fa = aud.fb[a.id] = { id: r.id }; }
  const hashes = [...new Set(list.map(x => fbPhone(x.phone)))]; const sid = Date.now() * 1000 + Math.floor(Math.random() * 1000); const B = 10000; const n = Math.ceil(hashes.length / B);
  for (let i = 0; i < n; i++) await mPost(a, fa.id + '/usersreplace', { session: { session_id: sid, batch_seq: i + 1, last_batch_flag: i === n - 1, estimated_num_total: hashes.length }, payload: { schema: ['PHONE'], data: hashes.slice(i * B, (i + 1) * B).map(h => [h]) } });
  fa.n = hashes.length; fa.at = bdNow(); fa.err = ''; return fa; }
setInterval(async () => { try { const L = kget('maud', []) || []; let ch = 0; const today = bdNow().slice(0, 10);
    for (const aud of L) if (aud.fbAuto && aud.fb) for (const a of macc().filter(x => x.active !== 0 && aud.fb[x.id] && aud.fb[x.id].id)) { if (String(aud.fb[a.id].at || '').slice(0, 10) === today) continue; try { await audToFb(aud, a); } catch (e) { aud.fb[a.id].err = e.message.slice(0, 200); } ch = 1; }
    if (ch) kset('maud', L); } catch (e) { console.error('fb audience', e.message); } }, 3 * 3600e3);
/* ---------- Order Protection: duplicate windows, block lists, fake-order shield, OTP ---------- */
const GD_MSG = 'আপনি কিছুক্ষণ আগে অর্ডার করেছেন। নতুন অর্ডার করতে চাইলে {hotline} নম্বরে কল করুন।';
const GUARD_DEF = { dup: { phone: { min: 0, msg: GD_MSG }, sku: { min: 0, msg: 'এই পণ্যটি আপনি কিছুক্ষণ আগে অর্ডার করেছেন। আবার অর্ডার করতে চাইলে {hotline} নম্বরে কল করুন।' }, ip: { min: 0, msg: GD_MSG }, dev: { min: 0, msg: 'আপনার ডিভাইস থেকে এই অর্ডার আমরা আগেই পেয়েছি। নতুন অর্ডারের জন্য {hotline} নম্বরে কল করুন।' } },
  incDays: 0, blockMsg: 'এই মুহূর্তে আপনার অর্ডারটি গ্রহণ করা যাচ্ছে না। অর্ডার করতে {hotline} নম্বরে যোগাযোগ করুন।',
  shield: { on: 0, rules: [{ id: 1, min: 10, rate: 30, act: 'block' }, { id: 2, min: 5, rate: 40, act: 'otp' }], noData: 'allow', msg: 'এই মুহূর্তে আপনার অর্ডারটি গ্রহণ করা যাচ্ছে না। অর্ডার করতে {hotline} নম্বরে যোগাযোগ করুন।' },
  otp: { on: 0, newCust: 0, max: 3, text: 'REENLO: আপনার অর্ডার যাচাই কোড {code}। কোডটি কাউকে দেবেন না।' } };
function gguard() { const g = kget('guard', {}) || {}; const o = { ...GUARD_DEF, ...g }; o.dup = {}; for (const k of ['phone', 'sku', 'ip', 'dev']) o.dup[k] = { ...GUARD_DEF.dup[k], ...((g.dup || {})[k] || {}) }; o.shield = { ...GUARD_DEF.shield, ...(g.shield || {}) }; o.otp = { ...GUARD_DEF.otp, ...(g.otp || {}) }; return o; }
const gHot = t => String(t || '').replace(/\{hotline\}/g, (kget('mkt', {}) || {}).hotline || '09643221188');
function gLog(x) { const id = nextId('guardlog'); put('guardlog', { id, at: bdNow(), ...x }); if (id % 200 === 0) db.prepare("DELETE FROM docs WHERE col='guardlog' AND id<?").run(id - 5000); }
const gAgeMin = d => (Date.now() + 6 * 3600e3 - Date.parse(String(d).slice(0, 16).replace(' ', 'T') + 'Z')) / 60e3;
const gFmt = m => m >= 1440 ? Math.round(m / 1440) + ' day' + (m >= 2880 ? 's' : '') : m >= 60 ? Math.round(m / 60) + ' hour' + (m >= 120 ? 's' : '') : m + ' min';
async function otpSend(phone, G) { const k = 'otp:' + phone; const cur = kget(k, null) || {}; const hour = (cur.sends || []).filter(t => Date.now() - t < 3600e3);
  if (hour.length >= Math.max(1, +G.otp.max || 3)) return { block: gHot('অনেকবার কোড চাওয়া হয়েছে। এক ঘণ্টা পর চেষ্টা করুন অথবা {hotline} নম্বরে কল করুন।'), reason: 'Too many OTP requests' };
  const code = String(crypto.randomInt(1000, 10000)); const text = String(G.otp.text || GUARD_DEF.otp.text).replace(/\{code\}/g, code); const c = mcfg(); let sent = '';
  const it = { phone, sms: text, wa: text };
  if (c.sms.on && (c.sms.key || c.sms.url)) { try { await smsSend(it); sent = 'sms'; } catch (e) { } }
  if (!sent && QR.st === 'open') { try { await qrSend(it); sent = 'qr'; } catch (e) { } }
  if (!sent) return { skip: 1 };
  kset(k, { h: crypto.createHash('sha256').update(code + phone).digest('hex'), exp: Date.now() + 10 * 60e3, tries: 0, sends: [...hour, Date.now()] });
  return { otp: (sent === 'sms' ? 'আপনার নম্বর ' : 'আপনার WhatsApp ') + phone + '-এ একটি ৪ সংখ্যার কোড পাঠানো হয়েছে। কোডটি লিখে অর্ডার নিশ্চিত করুন।' }; }
async function guardCheck(req, b, phone, items) { const G = gguard(); const ip = b.__ip !== undefined ? str(b.__ip, 60) : ipOf(req); const did = str(((b.meta || {}).did) || b.did, 64); const base = { phone, name: str(b.name, 80), ip, did, items: items.map(i => i.name + (i.v && i.v !== 'Standard' ? ' (' + i.v + ')' : '')).join(', ').slice(0, 200) };
  const stop = (reason, msg, code) => { gLog({ ...base, reason, act: 'blocked' }); return { block: gHot(msg), code: code || '' }; };
  if ((kget('blocked', []) || []).includes(phone)) return stop('Number is on the block list', G.blockMsg, 'bphone');
  if (ip && (kget('blockedIp', []) || []).includes(ip)) return stop('IP is on the block list', G.blockMsg, 'bip');
  if (did && (kget('blockedDev', []) || []).includes(did)) return stop('Device is on the block list', G.blockMsg, 'bdev');
  const D = G.dup; const mx = Math.max(+D.phone.min || 0, +D.sku.min || 0, +D.ip.min || 0, +D.dev.min || 0);
  if (mx > 0) { const rec = all('orders').filter(o => gAgeMin(o.date) < mx); const keys = new Set(items.map(i => i.pid + '|' + i.v));
    if (+D.phone.min > 0 && rec.some(o => o.phone === phone && gAgeMin(o.date) < +D.phone.min)) return stop('Same number ordered within ' + gFmt(+D.phone.min), D.phone.msg, 'phone');
    if (+D.sku.min > 0 && rec.some(o => o.phone === phone && gAgeMin(o.date) < +D.sku.min && (o.items || []).some(i => keys.has(i.pid + '|' + i.v)))) return stop('Same product from same number within ' + gFmt(+D.sku.min), D.sku.msg, 'sku');
    if (+D.ip.min > 0 && ip && rec.some(o => o.ip === ip && gAgeMin(o.date) < +D.ip.min)) return stop('Same IP ordered within ' + gFmt(+D.ip.min), D.ip.msg, 'ip');
    if (+D.dev.min > 0 && did && rec.some(o => o.did === did && gAgeMin(o.date) < +D.dev.min)) return stop('Same device ordered within ' + gFmt(+D.dev.min), D.dev.msg, 'dev'); }
  if (!phoneOk(phone)) { gLog({ ...base, reason: 'Phone number is not a BD mobile — fraud check and OTP skipped', act: 'allowed' }); return { ok: 1 }; }
  let need = '', why = '';
  if (G.shield.on) { const fc = fxCfg(); let s = null, err = '';
    if (fxReady(fc)) { try { s = (await Promise.race([fxCheck(phone), new Promise((_, no) => setTimeout(() => no(new Error('timeout')), 9000))])).summary; } catch (e) { err = e.message; } } else err = 'Fraud check API not set up';
    if (!s) { if (G.shield.noData === 'block') return stop('Courier data unavailable (' + err + ')', G.shield.msg, 'fraud'); if (G.shield.noData === 'otp') { need = 'otp'; why = 'Courier data unavailable'; } }
    else if (s.total > 0) { const ratio = s.ratio != null ? s.ratio : Math.round(s.success / s.total * 100);
      for (const r of (G.shield.rules || [])) { if (s.total >= +r.min && ratio <= +r.rate) { const t = 'Courier history ' + ratio + '% success of ' + s.total; if (r.act === 'block') return stop(t, G.shield.msg, 'fraud'); if (r.act === 'otp') { need = 'otp'; why = t; } break; } } } }
  if (!need && G.otp.on && G.otp.newCust && !all('orders').some(o => o.phone === phone && ['Delivered', 'Partial'].includes(o.status))) { need = 'otp'; why = 'New customer'; }
  if (need === 'otp' && G.otp.on) { const ok = kget('otpok:' + phone, null); if (ok && ok > Date.now()) return { ok: 1 };
    const code = String(b.otp || '').replace(/\D/g, '');
    if (code) { const cur = kget('otp:' + phone, null); if (!cur || cur.exp < Date.now()) { const r = await otpSend(phone, G); if (r.skip) return { ok: 1 }; return r.block ? stop(r.reason, r.block) : { otp: 'কোডের মেয়াদ শেষ। নতুন কোড পাঠানো হয়েছে। ' + r.otp }; }
      if (crypto.createHash('sha256').update(code + phone).digest('hex') === cur.h) { kset('otp:' + phone, null); kset('otpok:' + phone, Date.now() + 30 * 60e3); gLog({ ...base, reason: why + ' → OTP verified', act: 'verified' }); return { ok: 1 }; }
      cur.tries = (cur.tries || 0) + 1; kset('otp:' + phone, cur.tries >= 5 ? null : cur); return cur.tries >= 5 ? stop('Wrong OTP 5 times', 'ভুল কোড অনেকবার দেওয়া হয়েছে। আবার চেষ্টা করুন অথবা {hotline} নম্বরে কল করুন।') : { otp: 'কোডটি সঠিক নয়। আবার চেষ্টা করুন।', wrong: 1 }; }
    const r = await otpSend(phone, G); if (r.skip) { gLog({ ...base, reason: why + ' → OTP skipped (no SMS or WhatsApp connected)', act: 'allowed' }); return { ok: 1 }; }
    if (r.block) return stop(r.reason, r.block); gLog({ ...base, reason: why + ' → OTP sent', act: 'otp' }); return r; }
  return { ok: 1 }; }

/* ---------- WooCommerce sites: import products & orders ---------- */
const wsites = () => kget('woosites', []) || [];
const wsave = L => kset('woosites', L);
async function wReq(site, path, params, method, bodyObj) { const base = String(site.url || '').trim().replace(/\/+$/, ''); if (!/^https?:\/\//.test(base)) throw new Error('Store URL must start with https://');
  const q = new URLSearchParams({ ...(params || {}), consumer_key: site.ck || '', consumer_secret: site.cs || '' });
  let r; try { r = await fetch(base + '/wp-json/wc/v3/' + path + '?' + q, { method: method || 'GET', headers: { 'Content-Type': 'application/json', 'User-Agent': 'REENLO-Admin/1.0' }, body: bodyObj ? JSON.stringify(bodyObj) : undefined, signal: AbortSignal.timeout(40000) }); }
  catch (e) { throw new Error('Could not reach ' + base + ' (' + (e.name === 'TimeoutError' ? 'timed out' : 'network error') + ')'); }
  const txt = await r.text(); let j = null; try { j = JSON.parse(txt); } catch (e) { }
  if (r.status === 401 || r.status === 403) throw new Error('WooCommerce refused the keys (' + ((j && j.message) || r.status) + '). Check the Consumer key/secret and that they have Read/Write permission.');
  if (r.status === 404) throw new Error('WooCommerce REST API not found at ' + base + '. Check the Store URL, and in WordPress → Settings → Permalinks choose anything except “Plain”.');
  if (!r.ok || !j) throw new Error('WooCommerce: ' + ((j && j.message) || ('HTTP ' + r.status + ' ' + txt.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(0, 120))));
  return { j, total: +r.headers.get('x-wp-total') || 0, pages: +r.headers.get('x-wp-totalpages') || 1 }; }
const wPhone = p => { let d = String(p || '').replace(/\D/g, ''); if (d.startsWith('880')) d = d.slice(2); else if (d.startsWith('88')) d = d.slice(2); if (d.length === 10 && d[0] === '1') d = '0' + d; return d; };
const wDate = s => { const d = String(s || '').replace('T', ' ').slice(0, 16); return /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(d) ? d : bdNow(); };
const wNorm = s => String(s || '').toLowerCase().replace(/[^a-z0-9ঀ-৿]+/g, ' ').trim();
async function wImportProducts(site, create) { const map = kget('woomap:' + site.id, {}) || {}; let page = 1, pages = 1, linked = 0, made = 0, seen = 0;
  const ours = () => all('products').filter(p => p.active !== 0);
  while (page <= pages && page <= 40) { const r = await wReq(site, 'products', { per_page: 50, page, status: 'any' }); pages = r.pages;
    for (const w of r.j) { seen++; let vs = [];
      if (w.type === 'variable') { try { vs = (await wReq(site, 'products/' + w.id + '/variations', { per_page: 100 })).j; } catch (e) { } }
      const skus = [w.sku, ...vs.map(v => v.sku)].filter(Boolean).map(x => x.toUpperCase());
      let p = ours().find(x => x.woo && x.woo.s === site.id && x.woo.id === w.id) || ours().find(x => skus.length && [x.sku, ...(x.vars || []).map(v => v.sku)].filter(Boolean).some(s => skus.includes(String(s).toUpperCase()))) || ours().find(x => wNorm(x.name) === wNorm(w.name));
      const vName = v => (v.attributes || []).map(a => a.option).filter(Boolean).join(' / ') || 'Standard';
      if (!p && create) { const pr = v => { const reg = +v.regular_price || +v.price || 0, sale = +v.sale_price || 0; const price = sale && sale < reg ? sale : reg; return { price, cmp: reg > price ? reg : 0, regular: reg, sale: sale && sale < reg ? sale : 0, cost: 0 }; };
        const img = ((w.images || [])[0] || {}).src || ''; const gallery = (w.images || []).slice(1, 8).map(i => i.src).filter(x => /^https:\/\//.test(x));
        const vars = (vs.length ? vs : [w]).map(v => ({ n: vs.length ? vName(v) : 'Standard', color: '', size: '', hex: '#333333', stock: v.manage_stock ? Math.max(0, +v.stock_quantity || 0) : (v.stock_status === 'outofstock' ? 0 : null), back: v.backorders && v.backorders !== 'no' ? 1 : 0, imgs: [((v.image || {}).src) || img].filter(x => /^https:\/\//.test(x || '')), sku: v.sku || '', ...pr(v) }));
        const ch = vars.reduce((m, v) => v.price < m.price ? v : m, vars[0]);
        p = { id: nextId('products'), name: w.name, url: '', cat: 'backpack', cats: ['backpack'], t: 'backpack', desc: String(w.description || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 8000), descHtml: '', pub: 0, active: 1, sample: 0, regular: ch.regular, sale: ch.sale, price: ch.price, cmp: ch.cmp, cost: 0, costBase: 0, feat: 0, freeShip: 0, protect: 0,
          img: /^https:\/\//.test(img) ? img : '', gallery, sku: w.sku || '', manage: vars.some(v => v.stock != null) ? 1 : 0, status: 'instock', backorder: 0, colors: [], sizes: [], combos: {}, vars, spec: {}, woo: { s: site.id, id: w.id } };
        put('products', p); made++; }
      else if (p) { if (!p.woo) { p.woo = { s: site.id, id: w.id }; put('products', p); } linked++; }
      if (!p) continue;
      map[w.id] = { pid: p.id, v: (p.vars[0] || {}).n };
      for (const v of vs) { const n = vName(v); const m = p.vars.find(x => (v.sku && x.sku && x.sku.toUpperCase() === v.sku.toUpperCase())) || p.vars.find(x => wNorm(x.n) === wNorm(n)) || p.vars.find(x => wNorm(n).includes(wNorm(x.color || x.n))) || p.vars[0]; if (m) map[w.id + ':' + v.id] = { pid: p.id, v: m.n }; } }
    page++; }
  kset('woomap:' + site.id, map); return { seen, linked, made }; }
const W_ST = { pending: 'Pending', processing: 'Pending', 'on-hold': 'Pending', completed: 'Delivered', delivered: 'Delivered', partial: 'Partial', cancelled: 'Cancelled', failed: 'Cancelled', refunded: 'Returned', 'checkout-draft': '' };
const MERGE_ST = ['Pending'];
const wRefs = o => [o.woo, ...(o.wooX || [])].filter(Boolean);
function mTarget(phone, notId) { if (gguard().merge === 0 || !/^01\d{9}$/.test(phone || '')) return null; return all('orders').filter(x => x.id !== notId && x.phone === phone && MERGE_ST.includes(x.status) && !x.cn && x.pay !== 'ssl' && !x.paid).sort((a, b) => a.id - b.id)[0] || null; }
function mergeInto(t, add, f) { const extra = []; t.items = t.items || [];
  for (const it of add) { const ex = t.items.find(i => (it.pid ? i.pid === it.pid : !i.pid && i.name === it.name) && i.v === it.v);
    if (ex) { if (it.qty > ex.qty) { extra.push({ ...it, qty: it.qty - ex.qty }); ex.qty = it.qty; } } else { t.items.push({ ...it }); extra.push({ ...it }); } }
  t.merged = (t.merged || 0) + 1; t.log = t.log || []; if (!t.first) t.first = t.date; t.date = bdNow(); kset('ordRev', (kget('ordRev', 0) || 0) + 1); kset('lastMerge', { id: t.id, name: f.name || t.name, at: Date.now() });
  if (f.addr && f.addr.length > 5 && f.addr !== t.addr) { t.log.push(bdNow() + ' Address changed by the customer (was: ' + t.addr + ')'); t.addr = f.addr; if (f.zone) t.zone = f.zone; }
  if (f.name && f.name !== 'Customer') t.name = f.name; if (f.note && !String(t.note || '').includes(f.note)) { t.note = ((t.note ? t.note + ' | ' : '') + f.note).slice(0, 500); if (!t.cn && !String(t.snote || '').includes(f.note)) t.snote = ((t.snote ? t.snote + ' | ' : '') + f.note).slice(0, 350); }
  t.log.push(bdNow() + ' 🔗 Duplicate ' + f.ref + ' merged into this order' + (extra.length ? ' — added ' + extra.map(i => i.name + (i.v ? ' (' + i.v + ')' : '') + ' ×' + i.qty).join(', ') : ' — same product, nothing added'));
  put('orders', t); return extra; }
function wImportOrder(site, w, live) { if (!w || !w.id) return 0; if (all('orders').some(o => wRefs(o).some(r => r.s === site.id && r.id === w.id))) return 0;
  const st = W_ST[w.status] ?? 'Pending'; if (!st) return 0; const map = kget('woomap:' + site.id, {}) || {}; const B = w.billing || {}, Sh = w.shipping || {};
  const items = (w.line_items || []).map(li => { const m = map[li.product_id + ':' + li.variation_id] || map[li.product_id]; const p = m && get('products', m.pid); const qty = Math.max(1, Math.min(999, Math.floor(+li.quantity) || 1)); const price = Math.round((+li.total || 0) / qty) || Math.round(+li.price || 0);
    if (p) { const v = p.vars.find(x => x.n === m.v) || p.vars[0]; return { pid: p.id, name: p.name, v: v.n, hex: v.hex || '', img: (v.imgs || [])[0] || p.img || '', sku: v.sku || li.sku || '', qty, price, cost: v.cost || p.cost || 0, free: 0 }; }
    return { pid: 0, custom: 1, name: String(li.name || 'Item').slice(0, 120), v: (li.meta_data || []).filter(x => !String(x.key).startsWith('_')).map(x => x.display_value || x.value).join(' / ').slice(0, 40) || 'Standard', hex: '', img: ((li.image || {}).src) || '', sku: li.sku || '', qty, price, cost: 0, free: 0 }; });
  if (!items.length) return 0;
  const addr = [B.address_1 || Sh.address_1, B.address_2 || Sh.address_2, B.city || Sh.city, B.state || Sh.state].filter(Boolean).join(', ').slice(0, 300);
  const md = Object.fromEntries((w.meta_data || []).map(x => [x.key, x.value])); const mv = k => str(md['_wc_order_attribution_' + k] || '', 200);
  if (live && st === 'Pending') { const ph = wPhone(B.phone || Sh.phone); const t = mTarget(ph); if (t) { const ref = { s: site.id, id: w.id, n: String(w.number || w.id), st: w.status };
      if (t.woo) t.wooX = [...(t.wooX || []), ref]; else t.woo = ref; if (!t.src || t.src === 'Website') t.src = t.src || site.name || 'WooCommerce';
      const extra = mergeInto(t, items, { ref: 'Woo order #' + ref.n + ' (' + (site.name || 'WooCommerce') + ')', name: str([B.first_name, B.last_name].filter(Boolean).join(' '), 80), addr, note: str(w.customer_note, 300), zone: /dhaka|ঢাকা/i.test(addr) ? 'in' : 'out' });
      if (site.stock && extra.length) moveStock(extra.filter(i => i.pid), -1, 'Woo order #' + ref.n + ' (merged into #' + t.id + ')', site.name || 'WooCommerce');;
      incDone(ph, ''); kset('incRev', (kget('incRev', 0) || 0) + 1);
      if (site.newStatus && site.newStatus !== w.status) wReq(site, 'orders/' + w.id, {}, 'PUT', { status: site.newStatus }).catch(() => { });
      if (t.status !== 'Pending' || (t.woo && t.woo.st !== ref.st)) wSync(t, t.status, true); return 1; } }
  const o = { id: nextId('orders', 1001), date: wDate(w.date_created), name: str([B.first_name, B.last_name].filter(Boolean).join(' ') || [Sh.first_name, Sh.last_name].join(' '), 80) || 'Customer', phone: wPhone(B.phone || Sh.phone), addr: addr || '—',
    zone: /dhaka|ঢাকা/i.test(addr) ? 'in' : 'out', pay: w.payment_method === 'cod' || !w.payment_method ? 'cod' : 'ssl', paid: w.date_paid && w.payment_method !== 'cod' ? Math.round(+w.total || 0) : 0, note: str(w.customer_note, 300), snote: str(w.customer_note, 350), items,
    ship: Math.round(+w.shipping_total || 0), disc: Math.round(+w.discount_total || 0), coupon: str(((w.coupon_lines || [])[0] || {}).code || '', 30).toUpperCase(), status: st, list: st === 'Pending' ? 'web' : 'main',
    meta: { ref: mv('referrer'), entry: mv('session_entry'), us: mv('utm_source'), um: mv('utm_medium'), uc: mv('utm_campaign'), ut: mv('utm_term'), uct: mv('utm_content'), fbp: str(md._reenlo_fbp, 80), fbc: str(md._reenlo_fbc, 200), ttp: str(md._reenlo_ttp, 100), ga: str(md._reenlo_ga, 60), dev: mv('device_type'), ua: mv('user_agent') }, ip: str(w.customer_ip_address, 60), did: str(md._reenlo_did, 64),
    src: site.name || 'WooCommerce', woo: { s: site.id, id: w.id, n: String(w.number || w.id), st: w.status }, notes: [], log: [bdNow() + ' Imported from ' + (site.name || 'WooCommerce') + ' — Woo order #' + (w.number || w.id) + ' (' + w.status + ')' + (live ? '' : ' · history import')] };
  put('orders', o);
  if (live && /^01\d{9}$/.test(o.phone)) incDone(o.phone, o.did);
  if (live) { if (site.stock) moveStock(o.items.filter(i => i.pid), -1, 'Woo order #' + o.woo.n, site.name || 'WooCommerce'); if (o.status === 'Pending') { mktFire('o', o.id, '_new'); } { const fc = fxCfg(); if (fxReady(fc) && fc.auto && /^01\d{9}$/.test(o.phone)) fxCheck(o.phone).catch(() => { }); }
    if (site.newStatus && site.newStatus !== w.status) wReq(site, 'orders/' + w.id, {}, 'PUT', { status: site.newStatus }).catch(() => { }); }
  return 1; }
async function wImportOrders(site, opt) { let page = 1, pages = 1, made = 0, seen = 0; const P = { per_page: 50, orderby: 'date', order: 'asc' }; if (opt.after) { P.after = opt.after; P.dates_are_gmt = 'true'; } if (opt.before) { P.before = opt.before; P.dates_are_gmt = 'true'; } if (opt.status) P.status = opt.status;
  let last = site.last || '';
  while (page <= pages && page <= (opt.maxPages || 200)) { const r = await wReq(site, 'orders', { ...P, page }); pages = r.pages; for (const w of r.j) { seen++; made += wImportOrder(site, w, !!opt.live); if ((w.date_created_gmt || '') > last) last = w.date_created_gmt; } page++; }
  return { seen, made, last }; }
const W_OUT_P = { Confirmed: 'confirmed', Processing: 'confirmed', Packed: 'ready-to-ship', Shipped: 'shipped', Delivered: 'delivered', Partial: 'partial', Cancelled: 'cancelled', 'Pending Cancel': 'cancelled', Returned: 'returned', 'Pending Return': 'returned', Lost: 'returned', 'On Hold': 'on-hold', 'No Answer': 'on-hold', 'Good No Response': 'on-hold', 'Advance Payment': 'on-hold' };
const W_OUT = { Confirmed: 'processing', Processing: 'processing', Packed: 'processing', Shipped: 'processing', Delivered: 'completed', Partial: 'completed', Cancelled: 'cancelled', 'Pending Cancel': 'cancelled', Returned: 'cancelled', 'Pending Return': 'cancelled', Lost: 'cancelled', 'On Hold': 'on-hold', 'No Answer': 'on-hold', 'Good No Response': 'on-hold', 'Advance Payment': 'on-hold' };
function wSync(o, s, force) { for (const ref of wRefs(o)) wSync1(o, ref, s, force); }
function wSync1(o, ref, s, force) { const site = wsites().find(x => x.id === ref.s); if (!site || site.sync === 0 || !site.ck) return; let ws = (site.plugin ? W_OUT_P : W_OUT)[s]; if ((ws === 'delivered' || ws === 'partial') && !(String(site.plugin.ver || '') >= '1.0.4')) ws = 'completed'; /* older plugins don't know Delivered / Partial */ if (!ws || (ws === ref.st && !force)) return;
  setTimeout(async () => { const cur = get('orders', o.id); if (!cur || cur.status !== s) return; const note = 'REENLO: ' + s + (s === 'Shipped' && cur.track ? ' — ' + (cur.cour || 'Steadfast') + ' ' + cur.track : '') + (cur.merged ? ' (REENLO order #' + cur.id + ')' : '');
    const mine = x => wRefs(x).find(r => r.s === ref.s && r.id === ref.id);
    try { await wReq(site, 'orders/' + ref.id, {}, 'PUT', { status: ws }); wReq(site, 'orders/' + ref.id + '/notes', {}, 'POST', { note }).catch(() => { }); const x = get('orders', o.id); const r = x && mine(x); if (r) { r.st = ws; x.log.push(bdNow() + ' WooCommerce ' + site.name + ' #' + r.n + ' set to “' + ws + '”'); put('orders', x); } }
    catch (e) { const x = get('orders', o.id); if (x) { x.log.push(bdNow() + ' ⚠ Could not update WooCommerce #' + ref.n + ': ' + e.message.slice(0, 140)); put('orders', x); } } }, 1500); }
const wSig = (site, raw, sig) => { const exp = crypto.createHmac('sha256', site.secret || '').update(raw).digest('base64'); return sig && sig.length === exp.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(exp)); };
function wSeen(site, ver) { const L = wsites(); const x = L.find(y => y.id === site.id); if (!x) return; if (!x.plugin || x.plugin.ver !== ver || Date.now() - (x.plugin.t || 0) > 10 * 60e3) { x.plugin = { ...(x.plugin || {}), ver: ver || '?', t: Date.now(), at: bdNow() }; wsave(L); } }
function wItems(site, list) { const map = kget('woomap:' + site.id, {}) || {}; return (Array.isArray(list) ? list : []).slice(0, 20).map(i => { const m = map[(+i.product_id) + ':' + (+i.variation_id)] || map[+i.product_id]; const p = m && get('products', m.pid); return p ? { pid: p.id, v: m.v, name: p.name, qty: Math.max(1, Math.min(999, Math.floor(+i.qty) || 1)) } : { pid: 0, v: '', name: str(i.name, 120) || 'Item', qty: Math.max(1, Math.min(999, Math.floor(+i.qty) || 1)) }; }); }
/* tiny zip writer (stored) for the plugin download */
function zipStore(files) { const parts = [], cd = []; let off = 0; const crc = b => require('zlib').crc32(b) >>> 0;
  for (const [name, data] of files) { const nb = Buffer.from(name), db2 = Buffer.from(data); const c = crc(db2); const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(0, 8); h.writeUInt32LE(0, 10); h.writeUInt32LE(c, 14); h.writeUInt32LE(db2.length, 18); h.writeUInt32LE(db2.length, 22); h.writeUInt16LE(nb.length, 26); h.writeUInt16LE(0, 28);
    parts.push(h, nb, db2); const e = Buffer.alloc(46); e.writeUInt32LE(0x02014b50, 0); e.writeUInt16LE(20, 4); e.writeUInt16LE(20, 6); e.writeUInt16LE(0x0800, 8); e.writeUInt16LE(0, 10); e.writeUInt32LE(0, 12); e.writeUInt32LE(c, 16); e.writeUInt32LE(db2.length, 20); e.writeUInt32LE(db2.length, 24); e.writeUInt16LE(nb.length, 28); e.writeUInt32LE(0, 38); e.writeUInt32LE(off, 42); cd.push(e, nb); off += 30 + nb.length + db2.length; }
  const cdb = Buffer.concat(cd); const end = Buffer.alloc(22); end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cdb.length, 12); end.writeUInt32LE(off, 16); return Buffer.concat([...parts, cdb, end]); }
const WBUSY = {};
setInterval(async () => { for (const s of wsites().filter(x => x.auto && x.ck && x.cs)) { if (WBUSY[s.id] || Date.now() - (s.runAt || 0) < Math.max(0.25, +s.every || 0.25) * 60e3 - 3e3) continue; WBUSY[s.id] = 1;
  try { const r = await wImportOrders(s, { after: s.last || new Date(Date.now() - 3600e3).toISOString().slice(0, 19), live: 1, maxPages: 5 }); const L = wsites(); const x = L.find(y => y.id === s.id); if (x) { x.last = r.last || x.last; x.runAt = Date.now(); x.err = ''; x.lastRun = bdNow(); x.auto_n = (x.auto_n || 0) + r.made; wsave(L); } }
  catch (e) { const L = wsites(); const x = L.find(y => y.id === s.id); if (x) { x.runAt = Date.now(); x.err = e.message; x.lastRun = bdNow(); wsave(L); } } finally { WBUSY[s.id] = 0; } } }, 5e3);

/* ---------- Confirmed Purchase Tracking: Meta CAPI · TikTok Events · GA4 ---------- */
const CV_DEF = { trigger: 'Placed', mode: 'builtin', gtm: '', woo: 1, admin: 1, ev: { view: 1, cart: 1, checkout: 1, purchase: 1, delivered: 1, returned: 1 },
  meta: { on: 0, pixel: '', token: '', test: '', browser: 1 }, tiktok: { on: 0, pixel: '', token: '', test: '', browser: 1 }, ga4: { on: 0, mid: '', secret: '', browser: 1 }, gads: { on: 0, aw: '', label: '', acc: '', del: '', delName: '' } };
function cvcfg() { let c = kget('convt', {}) || {}; if (!c.v2) { c = { ...c, v2: 1, trigger: 'Placed' }; kset('convt', c); } const o = { ...CV_DEF, ...c }; o.ev = { ...CV_DEF.ev, ...(c.ev || {}) }; for (const k of ['meta', 'tiktok', 'ga4', 'gads']) o[k] = { ...CV_DEF[k], ...(c[k] || {}) }; return o; }
const sha = v => crypto.createHash('sha256').update(String(v).trim().toLowerCase()).digest('hex');
const CV_LATER = { Confirmed: ['Confirmed', 'Processing', 'Packed', 'Shipped', 'Delivered', 'Partial'], Packed: ['Packed', 'Shipped', 'Delivered', 'Partial'], Shipped: ['Shipped', 'Delivered', 'Partial'], Delivered: ['Delivered', 'Partial'] };
const CV_N = { meta: { page: 'PageView', view: 'ViewContent', cart: 'AddToCart', checkout: 'InitiateCheckout', purchase: 'Purchase', delivered: 'OrderDelivered', returned: 'OrderReturned' },
  tiktok: { view: 'ViewContent', cart: 'AddToCart', checkout: 'InitiateCheckout', purchase: 'CompletePayment', delivered: 'OrderDelivered', returned: 'OrderReturned' },
  ga4: { purchase: 'purchase', delivered: 'order_delivered', returned: 'order_returned' }, gads: { delivered: 'Order Delivered' } };
const CV_PL = ['meta', 'tiktok', 'ga4', 'gads'];
const cvReady = (k, x) => !!(x && x.on && (k === 'ga4' ? x.mid && x.secret : k === 'gads' ? x.acc && x.del : x.pixel && x.token));
function cvLog(x) { const id = nextId('convlog'); put('convlog', { id, at: bdNow(), ...x }); if (id % 200 === 0) db.prepare("DELETE FROM docs WHERE col='convlog' AND id<?").run(id - 5000); }
function cvCount(plat, ev, ok) { const k = 'cvc:' + bdToday(); const C = kget(k, {}) || {}; const p = C[plat] = C[plat] || {}; const e = p[ev] = p[ev] || [0, 0]; e[ok ? 0 : 1]++; kset(k, C); }
const prodVal = o => Math.max(0, Math.round((o.items || []).reduce((a, i) => a + (+i.price || 0) * (+i.qty || 0), 0) - (+o.disc || 0)));
const cvId = (pid, v) => 'R' + pid + '-' + (String(v || 'standard').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'v');
// Catalog / pixel IDs: products that came from the old WooCommerce site keep their old catalog IDs (p.cids keyed by variation slug),
// so the existing Meta catalog, its product sets and catalog ads keep matching. Everything else uses R<id>-<variation>.
const cvSlug = v => String(v || 'standard').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'v';
const catId = (pid, v) => { const p = get('products', String(pid)); const c = p && p.cids; if (c) { const k = cvSlug(v); if (c[k]) return String(c[k]); if ((p.vars || []).length <= 1 && c.standard) return String(c.standard); } return cvId(pid, v); };
const catGid = p => String(p.cgid || ((p.vars || []).length <= 1 && p.cids && p.cids.standard) || 'R' + p.id);
// One-time fill from the reenlo.com (WooCommerce) Meta catalog, matched by name on 29 Dec 2026.
const CID_SEED = { 249: ['METRO SLING', { standard: '71297' }], 248: ['PU LEATHER EXECUTIVE', { standard: '70846' }], 202: ['TRAVEL BAG-MAROON', { standard: '73' }], 203: ['TRAVEL BAG-BLACK', { standard: '75' }], 243: ['TRAVEL BAG-BLUE', { standard: '71' }],
  210: ['ULTRA-LIGHT BACKPACK (BLACK)', { standard: '26434' }], 211: ['ULTRA-LIGHT BACKPACK (GRAY)', { standard: '26439' }], 205: ['FLEXPRO DUFFEL', { standard: '9478' }], 220: ['FLEX DUFFLE', { standard: '45294' }],
  215: ['VELOX DUFFEL BAG (BLACK)', { standard: '27875' }], 225: ['VELOX DUFFEL BAG (BLUE)', { standard: '51696' }], 226: ['VELOX DUFFEL BAG (MAROON)', { standard: '51701' }], 224: ['VELOX DUFFEL BAG (PINK)', { standard: '51295' }],
  208: ['ASTRA BACKPACK (GRAY)', { standard: '24856' }], 209: ['ASTRA BACKPACK (BLACK)', { standard: '24862' }], 216: ['VERSATILE EVERYDAY BACKPACK', { standard: '29297' }], 217: ['CLASSIC BACKPACK', { standard: '31611' }],
  218: ['CARGO', { standard: '44925' }], 219: ['CARGO', { standard: '44927' }], 212: ['R103', { standard: '26452' }], 213: ['FASHION BACKPACK (GRAY)', { standard: '27130' }], 214: ['FASHION BACKPACK (BLACK)', { standard: '27134' }],
  221: ['R05 BACKPACK (BLACK)', { standard: '49037' }], 222: ['R05 BACKPACK (BLUE)', { standard: '49046' }], 223: ['R05 BACKPACK (ASH)', { standard: '49049' }], 244: ['R06 GYM', { standard: '69578' }],
  206: ['ELARA BACKPACK-BLACK', { standard: '10901' }], 207: ['ELARA BACKPACK-ASH', { standard: '10905' }], 204: ['VELOX 3D', { standard: '5704' }], 227: ['VELORA DUFFEL (BLACK)', { standard: '54235' }], 228: ['VELORA DUFFEL (ASH)', { standard: '54237' }],
  229: ['AURORA PREMIUM DUFFEL BAG (PURPLE)', { standard: '64467' }], 230: ['AURORA PREMIUM DUFFEL BAG (MAROON)', { standard: '64481' }], 231: ['AURORA PREMIUM DUFFEL BAG (OLIVE)', { standard: '64484' }], 232: ['AURORA PREMIUM DUFFEL BAG (BLACK)', { standard: '64486' }],
  245: ['CARGO-MALTIFUNCTIONAL', { black: '71134', blur: '71135', blue: '71135' }, '71133'], 233: ['AURORA PREMIUM DUFFEL BAG (NAVE BLUE)', { standard: '64489' }], 234: ['AURORA PREMIUM DUFFEL BAG (ROYEL BLUE)', { standard: '64492' }], 246: ['EVERYDAY MESSENGER', { black: '71019', ash: '71020' }, '71018'] };
// Old WooCommerce product links (from the reenlo.com Meta catalog) → product on this site, for links whose names changed.
const OLD_SLUGS = { 'reenlo-metro-sling-bag': 249, 'reenlo-cargo-premium-multi-compartment-backpack': 245, 'reenlo-everyday-messenger-bag': 246, 'reenlo-everyday-messenger-bag-black': 246, 'reenlo-everyday-messenger-bag-black-ash': 246,
  'reenlo-pu-leather-executive-bag': 248, 'reenlo-r06-gym-travel-bag': 244, 'reenlo-aurora-premium-duffel-bag-black': 232, 'reenlo-aurora-premium-duffel-bag-olive': 231, 'reenlo-aurora-premium-duffel-bag-royel-blue': 234,
  'reenlo-aurora-premium-duffel-bag-nave-blue': 233, 'reenlo-aurora-premium-duffel-bag-maroon': 230, 'reenlo-aurora-premium-duffel-bag-purple': 229, 'reenlo-velora-duffel-black': 227, 'reenlo-velora-duffel-ash': 228,
  'reenlo-ultra-light-waterproof-backpack': 210, 'reenlo-ultra-light-waterproof-backpack-2': 211, 'reenlo-velox-duffel-bag': 215, 'reenlo-velox-duffel-bag-maroon': 226, 'reenlo-velox-duffel-bag-pink': 224, 'reenlo-velox-duffel-bag-blue': 225,
  'multix-7-premium-multi-compartment-backpack': 218, 'reenlo-multix-7-premium-multi-compartment-backpack': 219, 'reenlo-astra-backpack-black': 209, 'reenlo-astra-backpack-gray': 208,
  'reenlo-r05-water-resistance-business-laptop-backpack-black-blue': 222, 'reenlo-r05-water-resistance-business-laptop-backpack-black': 221, 'reenlo-r05-water-resistance-business-laptop-backpack-ash': 223,
  'reenlo-elara-backpack-ash': 207, 'super-classic-backpack-black': 206, 'reenlo-flex-duffle-bag': 220, 'reenlo-fashion-backpack-black': 214, 'reenlo-fashion-backpack-gray': 213, 'reenlo-backpack-r103': 212,
  'reenlo-flexpro-duffel-bag': 205, 'classic-backpack': 217, 'versatile-everyday-backpack-for-work-study-travel': 216, 'velox-3d-bp': 204, 'travel-bag-black': 203, 'travel-bag-blue': 243, 'travel-bag-maroon': 202 };
function cidSeed() { if (kget('cidSeed1', 0)) return; let n = 0; for (const [id, [nm, cids, gid]] of Object.entries(CID_SEED)) { const p = get('products', id); if (!p || p.cids || !String(p.name || '').toUpperCase().includes(nm)) continue; p.cids = cids; if (gid) p.cgid = gid; put('products', p); n++; } kset('cidSeed1', 1); if (n) console.log('Catalog IDs filled for ' + n + ' products'); }
function cvCtx(o, ev, eid) { const m = o.meta || {}; const ph = /^01\d{9}$/.test(o.phone || '') ? '880' + o.phone.slice(1) : String(o.phone || '').replace(/\D/g, ''); const nm = String(o.name || '').trim().split(/\s+/);
  const ct = o.dist ? String(o.dist).toLowerCase().replace(/[^a-z]/g, '') : o.zone === 'in' ? 'dhaka' : (String(o.addr || '').split(/[,\s]+/).filter(Boolean).slice(-1)[0] || '').toLowerCase().replace(/[^a-z]/g, '');
  return { ev, eid: eid || ('reenlo_' + (ev === 'purchase' ? '' : ev + '_') + o.id), oid: String(o.id), value: prodVal(o), items: (o.items || []).map(i => ({ id: i.pid ? catId(i.pid, i.v) : String(i.name || 'item').slice(0, 60), name: i.name, variant: i.v || '', qty: +i.qty || 1, price: +i.price || 0 })),
    ph, fn: (o.fn || nm[0] || '').toLowerCase(), ln: (o.ln || nm.slice(1).join(' ')).toLowerCase(), ct, st: o.dist && BD_DIV[o.dist] ? BD_DIV[o.dist].toLowerCase() : '', zp: o.zip || '', em: o.email || '', m, ip: o.ip || '', ua: m.ua || '', url: m.entry || SITE() }; }
async function cvMeta(c, x, test) { const name = CV_N.meta[x.ev]; const body = { data: [{ event_name: name, event_time: Math.floor(Date.now() / 1000), event_id: x.eid, action_source: 'website', event_source_url: x.url,
    user_data: { ph: x.ph ? [sha(x.ph)] : undefined, fn: x.fn ? [sha(x.fn)] : undefined, ln: x.ln ? [sha(x.ln)] : undefined, ct: x.ct ? [sha(x.ct)] : undefined, st: x.st ? [sha(x.st)] : undefined, zp: x.zp ? [sha(x.zp)] : undefined, em: x.em ? [sha(x.em)] : undefined, country: [sha('bd')], external_id: x.ph ? [sha(x.ph)] : x.m.did ? [sha(x.m.did)] : undefined, fbp: x.m.fbp || undefined, fbc: x.m.fbc || undefined, client_ip_address: x.ip || undefined, client_user_agent: x.ua || undefined },
    custom_data: x.ev === 'page' ? undefined : { currency: 'BDT', value: x.value, ...(x.oid ? { order_id: x.oid } : {}), content_type: 'product', content_ids: x.items.map(i => i.id), contents: x.items.map(i => ({ id: i.id, quantity: i.qty, item_price: i.price })), num_items: x.items.reduce((a, i) => a + i.qty, 0) } }], access_token: c.token };
  if (test || c.test) body.test_event_code = test || c.test;
  let r; try { r = await fetch((process.env.GRAPH_BASE || 'https://graph.facebook.com') + '/v22.0/' + encodeURIComponent(c.pixel) + '/events', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) }); } catch (e) { throw new Error('Could not reach Meta (network error)'); }
  const j = await r.json().catch(() => ({})); if (j.error) throw new Error(j.error.code === 190 ? 'Meta access token is invalid or expired — paste a new one.' : 'Meta: ' + (j.error.error_user_msg || j.error.message)); return name + ' · received ' + (j.events_received ?? '?'); }
async function cvTikTok(c, x, test) { const name = CV_N.tiktok[x.ev]; const body = { event_source: 'web', event_source_id: c.pixel, ...(test || c.test ? { test_event_code: test || c.test } : {}), data: [{ event: name, event_time: Math.floor(Date.now() / 1000), event_id: x.eid,
    user: { phone: x.ph ? sha('+' + x.ph) : undefined, external_id: x.ph ? sha(x.ph) : x.m.did ? sha(x.m.did) : undefined, ttclid: x.m.ttclid || undefined, ttp: x.m.ttp || undefined, ip: x.ip || undefined, user_agent: x.ua || undefined }, page: { url: x.url },
    properties: { currency: 'BDT', value: x.value, ...(x.oid ? { order_id: x.oid } : {}), content_type: 'product', contents: x.items.map(i => ({ content_id: i.id, content_name: i.name, quantity: i.qty, price: i.price })) } }] };
  let r; try { r = await fetch((process.env.TIKTOK_BASE || 'https://business-api.tiktok.com') + '/open_api/v1.3/event/track/', { method: 'POST', headers: { 'Content-Type': 'application/json', 'Access-Token': c.token }, body: JSON.stringify(body), signal: AbortSignal.timeout(20000) }); } catch (e) { throw new Error('Could not reach TikTok (network error)'); }
  const j = await r.json().catch(() => ({})); if (j.code !== 0) throw new Error('TikTok: ' + (j.message || 'HTTP ' + r.status)); return name + ' · ok'; }
async function cvGa4(c, x) { const name = CV_N.ga4[x.ev]; const cid = String(x.m.ga || '').split('.').slice(-2).join('.') || (crypto.createHash('md5').update(x.ph || x.oid || String(Date.now())).digest('hex').slice(0, 10) + '.' + (x.oid || '1'));
  const body = { client_id: cid, ...(x.ph ? { user_id: sha(x.ph).slice(0, 32) } : {}), events: [{ name, params: { transaction_id: x.oid, value: x.value, currency: 'BDT', items: x.items.map(i => ({ item_id: i.id, item_name: i.name, item_variant: i.variant, price: i.price, quantity: i.qty })) } }] };
  let r; try { r = await fetch((process.env.GA4_BASE || 'https://www.google-analytics.com') + '/mp/collect?measurement_id=' + encodeURIComponent(c.mid) + '&api_secret=' + encodeURIComponent(c.secret), { method: 'POST', body: JSON.stringify(body), signal: AbortSignal.timeout(20000) }); } catch (e) { throw new Error('Could not reach Google Analytics (network error)'); }
  if (!r.ok) throw new Error('GA4: HTTP ' + r.status); return name + ' · accepted'; }
async function cvGads(c, x) { const gc = x.m.gclid || '', gb = x.m.gbraid || '', wb = x.m.wbraid || ''; if (!gc && !gb && !wb) return 'skipped — not from a Google ad click'; const a = gacc().find(y => gId(y.id) === gId(c.acc)); if (!a) throw new Error('Pick the Google Ads account in Conversion Tracking.');
  const conv = { conversionAction: 'customers/' + gId(a.id) + '/conversionActions/' + gId(c.del), conversionDateTime: bdNow() + ':00+06:00', conversionValue: x.value, currencyCode: 'BDT', orderId: x.oid, ...(gc ? { gclid: gc } : gb ? { gbraid: gb } : { wbraid: wb }) };
  if (x.ph) conv.userIdentifiers = [{ hashedPhoneNumber: sha('+' + x.ph) }];
  const j = await gReq('customers/' + gId(a.id) + ':uploadClickConversions', { conversions: [conv], partialFailure: true }, a.login || undefined);
  if (j && j.partialFailureError && j.partialFailureError.message) throw new Error('Google Ads: ' + String(j.partialFailureError.message).slice(0, 200)); return 'Order Delivered · uploaded'; }
const CV_FN = { meta: cvMeta, tiktok: cvTikTok, ga4: cvGa4, gads: cvGads };
const cvWants = (k, ev) => !!CV_N[k][ev];
async function cvSendX(x, opt) { opt = opt || {}; const c = cvcfg(); const out = []; if (!opt.test && x.ev !== 'page' && !c.ev[x.ev]) return out;
  for (const k of CV_PL) { if (opt.only && opt.only !== k) continue; if (!cvWants(k, x.ev)) continue; const p = c[k]; if (!opt.test && !cvReady(k, p)) continue;
    if (opt.test && !(k === 'ga4' ? p.mid && p.secret : k === 'gads' ? p.acc && p.del : p.pixel && p.token)) { out.push({ plat: k, ok: 0, err: 'Fill in the ID and token first' }); continue; }
    const key = 'cv:' + k + ':' + x.ev + ':' + x.oid; const logIt = ['purchase', 'delivered', 'returned'].includes(x.ev) || opt.test;
    if (logIt && !opt.test && x.oid) { if (sentKey(key) || (x.ev === 'purchase' && sentKey('cv:' + k + ':' + x.oid))) continue; markKey(key); }
    try { const msg = await CV_FN[k](p, x, opt.test); if (!opt.test) cvCount(k, x.ev, 1); if (logIt) cvLog({ plat: k, ev: x.ev, oid: x.oid, ok: 1, msg, test: opt.test ? 1 : 0, value: x.value }); out.push({ plat: k, ok: 1, msg }); }
    catch (e) { if (!opt.test) cvCount(k, x.ev, 0); cvLog({ plat: k, ev: x.ev, oid: x.oid || '', ok: 0, err: e.message, test: opt.test ? 1 : 0, value: x.value }); out.push({ plat: k, ok: 0, err: e.message });
      if (logIt && !opt.test && x.oid && /network|timed/.test(e.message)) { db.prepare('DELETE FROM msent WHERE k=?').run(key); if (!opt.retried) setTimeout(() => cvSendX(x, { ...opt, only: k, retried: 1 }).catch(() => { }), 5 * 60e3); } } }
  return out; }
const CV_SRC_OK = ['Website', 'Incomplete', 'Messenger', 'WhatsApp', 'Facebook', 'Instagram', 'TikTok'];
function cvPlaced(o, how) { try { if (how !== 'web') return; const c = cvcfg(); if (!o || !(o.items || []).length) return;
  { const r = get('orders', o.tid || o.id); if (r && !r.cvWeb) { r.cvWeb = 1; put('orders', r); } } if (c.trigger !== 'Placed') return;
  const x = cvCtx(o, 'purchase'); setTimeout(() => cvSendX(x).catch(() => { }), 1500); } catch (e) { } }
const cvIsWeb = o => !!(o && (o.cvWeb || (!o.woo && /Order placed on website/.test((o.log || [])[0] || ''))));
function cvFire(o, s) { try { const c = cvcfg();
  if (c.trigger !== 'Placed' && (CV_LATER[c.trigger] || CV_LATER.Confirmed).includes(s)) setTimeout(() => { const x = get('orders', o.id); if (x && cvIsWeb(x) && (CV_LATER[c.trigger] || []).includes(x.status)) cvSendX(cvCtx(x, 'purchase')).catch(() => { }); }, 2000);
  const ev = s === 'Delivered' ? 'delivered' : ['Returned', 'Partial', 'Lost'].includes(s) ? 'returned' : ''; if (!ev || !c.ev[ev]) return;
  setTimeout(() => { const x = get('orders', o.id); if (x && x.status === s && cvIsWeb(x)) cvSendX(cvCtx(x, ev)).catch(() => { }); }, 2000); } catch (e) { } }
async function cvBrowserEv(req, b) { const c = cvcfg(); const ev = ['page', 'view', 'cart', 'checkout'].includes(b.ev) ? b.ev : ''; if (!ev || (ev !== 'page' && !c.ev[ev])) return; if (ev === 'page' && c.mode === 'gtm') return; if (!['meta', 'tiktok'].some(k => cvReady(k, c[k]))) return;
  const m = b.meta && typeof b.meta === 'object' ? b.meta : {}; const items = (Array.isArray(b.items) ? b.items : []).slice(0, 20).map(i => ({ id: str(i.id, 60), name: str(i.name, 120), variant: str(i.variant, 40), qty: Math.max(1, Math.min(99, Math.round(num(i.qty)) || 1)), price: Math.max(0, Math.round(num(i.price))) })).filter(i => i.id);
  const x = { ev, eid: str(b.eid, 80) || 'reenlo_' + ev + '_' + Date.now(), oid: '', value: Math.max(0, Math.round(num(b.value))) || items.reduce((a, i) => a + i.price * i.qty, 0), items, ph: '', fn: '', ln: '', ct: '', m: { fbp: str(m.fbp, 80), fbc: str(m.fbc, 200), ttp: str(m.ttp, 100), ttclid: str(m.ttclid, 200), did: str(m.did, 64) }, ip: ipOf(req), ua: str(req.headers['user-agent'], 300), url: str(b.url, 500) || SITE() };
  await cvSendX(x, { only: undefined }); }
setInterval(() => { try { const old = new Date(Date.now() + 6 * 3600e3 - 40 * 864e5).toISOString().slice(0, 10); db.prepare("DELETE FROM kv WHERE k LIKE 'cvc:%' AND k < ?").run('cvc:' + old); } catch (e) { } }, 6 * 3600e3);
function gtmContainer(c) { let n = 0; const id = () => String(++n); const V = [], T = [], G = []; const A = { accountId: '0', containerId: '0' };
  const cst = (name, value) => { const v = { ...A, variableId: id(), name, type: 'c', parameter: [{ type: 'TEMPLATE', key: 'value', value: value || '' }] }; V.push(v); return '{{' + name + '}}'; };
  const dlv = (name, key) => { V.push({ ...A, variableId: id(), name, type: 'v', parameter: [{ type: 'INTEGER', key: 'dataLayerVersion', value: '2' }, { type: 'BOOLEAN', key: 'setDefaultValue', value: 'false' }, { type: 'TEMPLATE', key: 'name', value: key }] }); return '{{' + name + '}}'; };
  const trig = (name, rx) => { const t = { ...A, triggerId: id(), name, type: 'CUSTOM_EVENT', customEventFilter: [{ type: 'MATCH_REGEX', parameter: [{ type: 'TEMPLATE', key: 'arg0', value: '{{_event}}' }, { type: 'TEMPLATE', key: 'arg1', value: rx }] }] }; G.push(t); return t.triggerId; };
  const tag = (name, html, trigs, prio) => T.push({ ...A, tagId: id(), name, type: 'html', parameter: [{ type: 'TEMPLATE', key: 'html', value: html }, { type: 'BOOLEAN', key: 'supportDocumentWrite', value: 'false' }], firingTriggerId: trigs, tagFiringOption: 'ONCE_PER_EVENT', ...(prio ? { priority: { type: 'INTEGER', key: 'priority', value: String(prio) } } : {}) });
  const FB = cst('REENLO - Meta Pixel ID', c.meta.pixel), TT = cst('REENLO - TikTok Pixel ID', c.tiktok.pixel), GA = cst('REENLO - GA4 Measurement ID', c.ga4.mid), AW = cst('REENLO - Google Ads ID', c.gads.aw), AWL = cst('REENLO - Google Ads Purchase Label', c.gads.label);
  const EID = dlv('DLV - event_id', 'event_id'), FBE = dlv('DLV - reenlo.fb', 'reenlo.fb'), TTE = dlv('DLV - reenlo.tt', 'reenlo.tt'), GAE = dlv('DLV - reenlo.ga', 'reenlo.ga'), UD = dlv('DLV - reenlo.user', 'reenlo.user'), VAL = dlv('DLV - ecommerce.value', 'ecommerce.value'), TID = dlv('DLV - ecommerce.transaction_id', 'ecommerce.transaction_id');
  const ALL = '2147479553', PEV = trig('REENLO - shop events', '^(view_item|add_to_cart|begin_checkout|purchase)$'), PUR = trig('REENLO - purchase', '^purchase$');
  tag('REENLO - Meta Pixel base', `<script>if(${FB}){!function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,document,'script','https://connect.facebook.net/en_US/fbevents.js');fbq('init',${FB});fbq('track','PageView');}</script>`, [ALL], 10);
  tag('REENLO - Meta events', `<script>(function(){var e=${FBE},u=${UD};if(!window.fbq||!e)return;if(u&&u.ph)fbq('init',${FB},{ph:u.ph,external_id:u.ph});fbq('track',e.n,e.p,{eventID:${EID}});})();</script>`, [PEV]);
  tag('REENLO - TikTok Pixel base', `<script>if(${TT}){!function(w,d,t){w.TiktokAnalyticsObject=t;var ttq=w[t]=w[t]||[];ttq.methods=["page","track","identify","instances","debug","on","off","once","ready","alias","group","enableCookie","disableCookie"];ttq.setAndDefer=function(t,e){t[e]=function(){t.push([e].concat(Array.prototype.slice.call(arguments,0)))}};for(var i=0;i<ttq.methods.length;i++)ttq.setAndDefer(ttq,ttq.methods[i]);ttq.instance=function(t){for(var e=ttq._i[t]||[],n=0;n<ttq.methods.length;n++)ttq.setAndDefer(e,ttq.methods[n]);return e};ttq.load=function(e,n){var i="https://analytics.tiktok.com/i18n/pixel/events.js";ttq._i=ttq._i||{};ttq._i[e]=[];ttq._i[e]._u=i;ttq._t=ttq._t||{};ttq._t[e]=+new Date;ttq._o=ttq._o||{};ttq._o[e]=n||{};var o=d.createElement("script");o.type="text/javascript";o.async=!0;o.src=i+"?sdkid="+e+"&lib="+t;var a=d.getElementsByTagName("script")[0];a.parentNode.insertBefore(o,a)};ttq.load(${TT});ttq.page()}(window,document,'ttq');}</script>`, [ALL], 10);
  tag('REENLO - TikTok events', `<script>(function(){var e=${TTE},u=${UD};if(!window.ttq||!e)return;if(u&&u.ph_e164)ttq.identify({phone_number:u.ph_e164,external_id:u.ph});ttq.track(e.n,e.p,{event_id:${EID}});})();</script>`, [PEV]);
  tag('REENLO - Google tag (GA4 + Ads)', `<script>(function(){var ga=${GA},aw=${AW};if(!ga&&!aw)return;var s=document.createElement('script');s.async=1;s.src='https://www.googletagmanager.com/gtag/js?id='+(ga||aw);document.head.appendChild(s);window.dataLayer=window.dataLayer||[];window.gtag=window.gtag||function(){dataLayer.push(arguments)};gtag('js',new Date());if(ga)gtag('config',ga,{send_page_view:true});if(aw)gtag('config',aw,{allow_enhanced_conversions:true});})();</script>`, [ALL], 10);
  tag('REENLO - GA4 + Ads events', `<script>(function(){var e=${GAE},u=${UD};if(!window.gtag||!e)return;if(u&&u.ph_e164raw)gtag('set','user_data',{phone_number:u.ph_e164raw});if(${GA})gtag('event',e.n,Object.assign({send_to:${GA}},e.p));})();</script>`, [PEV]);
  tag('REENLO - Google Ads purchase', `<script>(function(){var aw=${AW},l=${AWL};if(!window.gtag||!aw||!l)return;gtag('event','conversion',{send_to:aw+'/'+l,value:${VAL},currency:'BDT',transaction_id:${TID}});})();</script>`, [PUR]);
  return { exportFormatVersion: 2, exportTime: new Date().toISOString().slice(0, 19).replace('T', ' '), containerVersion: { path: 'accounts/0/containers/0/versions/0', ...A, containerVersionId: '0', container: { path: 'accounts/0/containers/0', ...A, name: 'REENLO', publicId: c.gtm || 'GTM-XXXXXXX', usageContext: ['WEB'] }, tag: T, trigger: G, variable: V, builtInVariable: [{ ...A, type: 'EVENT', name: 'Event' }, { ...A, type: 'PAGE_URL', name: 'Page URL' }] } }; }
/* ---------- Product catalog feed (Meta / TikTok / Google) ---------- */
const CAT_DEF = { on: 1, oos: 0, excl: [], gcat: 'Luggage & Bags', catMap: {}, brand: 'REENLO', ship: 1 };
const GCATS = ['Luggage & Bags', 'Luggage & Bags > Backpacks', 'Luggage & Bags > Duffel Bags', 'Luggage & Bags > Suitcases', 'Luggage & Bags > Messenger Bags', 'Luggage & Bags > Cosmetic & Toiletry Bags', 'Luggage & Bags > Diaper Bags', 'Apparel & Accessories > Handbags, Wallets & Cases > Handbags', 'Apparel & Accessories > Handbags, Wallets & Cases > Wallets & Money Clips'];
function catcfg() { const c = { ...CAT_DEF, ...(kget('catalog', {}) || {}) }; c.excl = (c.excl || []).map(Number); c.catMap = c.catMap || {}; return c; }
function catAbs(u) { u = String(u || '').trim(); if (!u) return ''; if (/^https?:\/\//.test(u)) return u.replace(/^http:\/\//, 'https://'); return SITE() + (u.startsWith('/') ? '' : '/') + u; }
function catItems(c, withAll) { c = c || catcfg(); const sh = kget('ship', {}) || {}; const out = [], warn = [];
  for (const p of all('products')) { if (!p.active || p.pub === 0 || p.sample) continue; const off = c.excl.includes(+p.id); if (off && !withAll) continue;
    const vars = (p.vars || []).length ? p.vars : [{ n: 'Standard' }]; const multi = vars.length > 1; const desc = String(p.desc || htmlText(p.descHtml || '') || '').replace(/\s+\n/g, '\n').trim();
    const specs = Object.entries(p.spec || {}).filter(([k, v]) => v).map(([k, v]) => k + ': ' + v).join('. ');
    for (const v of vars) { const id = catId(p.id, v.n); const reg = +(v.regular || v.cmp || p.regular || p.cmp || 0), now = +(v.price != null ? v.price : p.price) || 0; const price = reg > now ? reg : now, sale = reg > now ? now : 0;
      const imgs = [...(v.imgs || []), p.img, ...(p.gallery || [])].map(catAbs).filter(Boolean).filter((u, i, a) => a.indexOf(u) === i);
      const oos = p.status === 'outofstock' || (v.stock != null && +v.stock <= 0 && !v.back && !p.backorder);
      const it = { id, gid: catGid(p), pid: p.id, title: (p.name + (multi && v.n && v.n !== 'Standard' ? ' - ' + v.n : '')).slice(0, 150), desc: (desc || specs || p.name).slice(0, 5000), link: pUrl(p), img: imgs[0] || '', more: imgs.slice(1, 11), avail: oos ? 'out of stock' : 'in stock', price, sale, color: v.color || (v.size ? '' : (v.n !== 'Standard' ? v.n : '')), size: v.size || '', type: p.cat || '', gcat: c.catMap[p.cat] || c.gcat, off: off ? 1 : 0 };
      const w = []; if (!it.img) w.push('no image'); if (!price) w.push('no price'); if (!desc) w.push('no description'); if (oos && !c.oos) w.push('out of stock — not sent');
      if (w.length) warn.push({ pid: p.id, id, name: it.title, w }); if (!it.img || !price) continue; if (oos && !c.oos) { if (withAll) out.push({ ...it, skip: 1 }); continue; } out.push(it); } }
  return { items: out, warn, ship: c.ship ? [['Inside Dhaka', +sh.in || 0], ['Outside Dhaka', +sh.out || 0]] : [] }; }
function catXml(c) { c = c || catcfg(); const { items, ship } = catItems(c); const e = escH; const m = n => n.toFixed(2) + ' BDT';
  return '<?xml version="1.0" encoding="UTF-8"?>\n<rss version="2.0" xmlns:g="http://base.google.com/ns/1.0"><channel><title>REENLO</title><link>' + e(SITE()) + '</link><description>REENLO — Carry Your Confidence</description>\n' +
    items.map(i => '<item><g:id>' + e(i.id) + '</g:id><g:item_group_id>' + e(i.gid) + '</g:item_group_id><g:title>' + e(i.title) + '</g:title><g:description>' + e(i.desc) + '</g:description><g:link>' + e(i.link) + '</g:link><g:image_link>' + e(i.img) + '</g:image_link>' + i.more.map(u => '<g:additional_image_link>' + e(u) + '</g:additional_image_link>').join('') +
      '<g:availability>' + i.avail + '</g:availability><g:condition>new</g:condition><g:price>' + m(i.price) + '</g:price>' + (i.sale ? '<g:sale_price>' + m(i.sale) + '</g:sale_price>' : '') + '<g:brand>' + e(c.brand || 'REENLO') + '</g:brand><g:identifier_exists>no</g:identifier_exists><g:google_product_category>' + e(i.gcat) + '</g:google_product_category>' + (i.type ? '<g:product_type>' + e(i.type) + '</g:product_type>' : '') +
      (i.color ? '<g:color>' + e(i.color) + '</g:color>' : '') + (i.size ? '<g:size>' + e(i.size) + '</g:size>' : '') + ship.map(([s, pr]) => '<g:shipping><g:country>BD</g:country><g:service>' + e(s) + '</g:service><g:price>' + m(pr) + '</g:price></g:shipping>').join('') + '</item>').join('\n') + '\n</channel></rss>'; }
const CAT_FEEDS = { '/feed/meta.xml': 'meta', '/feed/tiktok.xml': 'tiktok', '/feed/google.xml': 'google', '/feed/catalog.xml': 'all' };
/* ---------- SSLCommerz ---------- */
const sslBase = () => kget('ssl').live ? 'https://securepay.sslcommerz.com' : 'https://sandbox.sslcommerz.com';
async function sslInit(o, origin) {
  const s = kget('ssl'); const tran = 'RN' + o.id + '-' + crypto.randomBytes(3).toString('hex');
  const f = new URLSearchParams({ store_id: s.store_id, store_passwd: s.store_pass, total_amount: String(orderTotal(o)), currency: 'BDT', tran_id: tran,
    success_url: origin + '/api/ssl/success', fail_url: origin + '/api/ssl/fail', cancel_url: origin + '/api/ssl/cancel', ipn_url: origin + '/api/ssl/ipn',
    cus_name: String(o.name || 'Customer').slice(0, 50), cus_email: 'customer@' + (mainDomain() || 'reenlo.com'), cus_add1: String(o.addr || 'Bangladesh').slice(0, 100), cus_city: o.zone === 'in' ? 'Dhaka' : (String(o.dist || o.district || '').slice(0, 50) || 'Bangladesh'), cus_postcode: (String(o.addr || '').match(/\b\d{4}\b/) || [o.zone === 'in' ? '1000' : '1200'])[0], cus_country: 'Bangladesh', cus_phone: o.phone,
    shipping_method: 'NO', product_name: o.items.map(i => i.name).join(', ').slice(0, 250), product_category: 'Bags', product_profile: 'physical-goods', num_of_item: String(o.items.reduce((a, i) => a + i.qty, 0)), value_a: String(o.id) });
  const r = await fetch(sslBase() + '/gwprocess/v4/api.php', { method: 'POST', body: f, signal: AbortSignal.timeout(20000) }); const j = await r.json().catch(() => ({}));
  if (j.status !== 'SUCCESS' || !j.GatewayPageURL) { const why = str(j.failedreason || j.status || ('HTTP ' + r.status), 200); console.error('sslcommerz session failed:', why); const e = new Error('Online payment is not available right now. Please choose Cash on Delivery.'); e.why = why; throw e; }
  o.tran = tran; put('orders', o); return j.GatewayPageURL;
}
async function sslValidate(valId) {
  const s = kget('ssl'); const r = await fetch(sslBase() + '/validator/api/validationserverAPI.php?' + new URLSearchParams({ val_id: valId, store_id: s.store_id, store_passwd: s.store_pass, format: 'json' }), { signal: AbortSignal.timeout(20000) });
  return r.json().catch(() => ({}));
}
async function sslFinish(b) {
  const id = +String(b.value_a || b.tran_id || '').replace(/^RN/, '').split('-')[0]; const o = get('orders', id); if (!o) return null;
  if (b.val_id && !o.paid) { const v = await sslValidate(b.val_id);
    if ((v.status === 'VALID' || v.status === 'VALIDATED') && v.tran_id === o.tran && Math.abs(num(v.amount) - orderTotal(o)) < 1) { o.paid = 1; o.payRef = v.bank_tran_id || b.val_id; o.log.push(bdNow() + ' Paid online via SSLCommerz (' + (v.card_type || '') + ')');
      /* SSLCommerz marks some payments risky (risk_level 1): hold the parcel until the customer is verified */
      if (String(v.risk_level) === '1') { o.payRisk = 1; o.tags = [...new Set([...(o.tags || []), 'Verify payment'])]; o.log.push(bdNow() + ' SSLCommerz flagged this payment as risky (' + str(v.risk_title || 'risk level 1', 80) + ') — call and verify the customer before shipping'); }
      put('orders', o); } }
  return o;
}

/* ---------- http ---------- */
const zlib = require('node:zlib');
/* Send text compressed (Brotli or gzip) when the browser accepts it — pages and data become 70–85% smaller. */
function sendText(res, code, headers, body) { const buf = Buffer.isBuffer(body) ? body : Buffer.from(String(body)); const ae = String(res.__ae || ''); let out = buf, enc = '';
  if (buf.length > 1400 && code !== 204) { if (/\bbr\b/.test(ae)) { out = zlib.brotliCompressSync(buf, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: buf.length } }); enc = 'br'; } else if (/\bgzip\b/.test(ae)) { out = zlib.gzipSync(buf, { level: 6 }); enc = 'gzip'; } }
  res.writeHead(code, { ...headers, ...(enc ? { 'content-encoding': enc } : {}), vary: 'Accept-Encoding', 'content-length': out.length }); res.end(out); }
function send(res, code, obj, headers = {}) { sendText(res, code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers }, JSON.stringify(obj)); }
function body(req, max = 1e6) { return new Promise((ok, no) => { let b = ''; req.on('data', c => { b += c; if (b.length > max) { no(new Error('Too large')); req.destroy(); } }); req.on('end', () => { try { const t = req.headers['content-type'] || ''; ok(!b ? {} : t.includes('json') ? JSON.parse(b) : Object.fromEntries(new URLSearchParams(b))); } catch (e) { no(new Error('Bad request')); } }); }); }
/* Visitor IP. Behind Cloudflare the proxy sees Cloudflare's address, so then (and only then) the CF-Connecting-IP header is trusted. */
const CF_NETS = (() => { const b = new net.BlockList(); ['173.245.48.0/20', '103.21.244.0/22', '103.22.200.0/22', '103.31.4.0/22', '141.101.64.0/18', '108.162.192.0/18', '190.93.240.0/20', '188.114.96.0/20', '197.234.240.0/22', '198.41.128.0/17', '162.158.0.0/15', '104.16.0.0/13', '104.24.0.0/14', '172.64.0.0/13', '131.0.72.0/22'].forEach(c => { const [a, n] = c.split('/'); b.addSubnet(a, +n, 'ipv4'); });
  ['2400:cb00::/32', '2606:4700::/32', '2803:f800::/32', '2405:b500::/32', '2405:8100::/32', '2a06:98c0::/29', '2c0f:f248::/32'].forEach(c => { const [a, n] = c.split('/'); b.addSubnet(a, +n, 'ipv6'); }); return b; })();
const isCf = ip => { try { const x = String(ip).replace(/^::ffff:/i, ''); return net.isIPv4(x) ? CF_NETS.check(x, 'ipv4') : net.isIPv6(x) ? CF_NETS.check(x, 'ipv6') : false; } catch (e) { return false; } };
const ipOf = req => { const xs = String(req.headers['x-forwarded-for'] || '').split(',').map(x => x.trim()).filter(Boolean); const last = xs.length ? xs[xs.length - 1] : String(req.socket.remoteAddress || '');
  const cf = String(req.headers['cf-connecting-ip'] || '').trim(); return cf && net.isIP(cf) && isCf(last) ? cf : last; };
/* ---------- visitor analytics (first-party) ---------- */
db.exec(`CREATE TABLE IF NOT EXISTS vis_v(vid TEXT PRIMARY KEY, first INTEGER, last INTEGER, ns INTEGER DEFAULT 0, phone TEXT DEFAULT '');
CREATE TABLE IF NOT EXISTS vis_s(sid TEXT PRIMARY KEY, vid TEXT, day TEXT, hr INTEGER, dw INTEGER, ts0 INTEGER, ts1 INTEGER, ch TEXT, src TEXT, med TEXT, camp TEXT, adset TEXT, ad TEXT, ref TEXT, land TEXT, dev TEXT, os TEXT, br TEXT, ip TEXT, city TEXT, divn TEXT, scr TEXT, net TEXT, lang TEXT, pv INTEGER DEFAULT 0, vw INTEGER DEFAULT 0, cart INTEGER DEFAULT 0, ck INTEGER DEFAULT 0, fld INTEGER DEFAULT 0, oid INTEGER DEFAULT 0, newv INTEGER DEFAULT 0, lt INTEGER DEFAULT 0, pth TEXT, cn INTEGER DEFAULT 0);
CREATE INDEX IF NOT EXISTS vis_s_day ON vis_s(day); CREATE INDEX IF NOT EXISTS vis_s_ts1 ON vis_s(ts1); CREATE INDEX IF NOT EXISTS vis_s_vid ON vis_s(vid); CREATE INDEX IF NOT EXISTS vis_s_oid ON vis_s(oid);
CREATE TABLE IF NOT EXISTS vis_e(id INTEGER PRIMARY KEY, ts INTEGER, day TEXT, sid TEXT, vid TEXT, t TEXT, p TEXT, pid INTEGER DEFAULT 0, ms INTEGER DEFAULT 0, x TEXT DEFAULT '');
CREATE INDEX IF NOT EXISTS vis_e_day ON vis_e(day, t); CREATE INDEX IF NOT EXISTS vis_e_sid ON vis_e(sid);`);
const VIS_BOT = /bot|crawl|spider|slurp|headless|lighthouse|pagespeed|preview|facebookexternalhit|python|curl|wget|httpclient|phantom|selenium|puppeteer|playwright/i;
function visUA(ua) { ua = String(ua || ''); const dev = /iPad|Tablet/i.test(ua) || (/Android/i.test(ua) && !/Mobile/i.test(ua)) ? 'Tablet' : /Mobi|iPhone|iPod|Android/i.test(ua) ? 'Mobile' : 'Desktop';
  const os = /Android/i.test(ua) ? 'Android' : /iPhone|iPad|iPod/i.test(ua) ? 'iOS' : /Windows/i.test(ua) ? 'Windows' : /Mac OS X|Macintosh/i.test(ua) ? 'macOS' : /CrOS/i.test(ua) ? 'ChromeOS' : /Linux/i.test(ua) ? 'Linux' : 'Other';
  const br = /FBAN|FBAV|FB_IAB|FBIOS/i.test(ua) ? 'Facebook app' : /Instagram/i.test(ua) ? 'Instagram app' : /musical_ly|BytedanceWebview|TikTok/i.test(ua) ? 'TikTok app' : /SamsungBrowser/i.test(ua) ? 'Samsung Internet' : /OPR\/|Opera/i.test(ua) ? 'Opera' : /Edg\//i.test(ua) ? 'Edge' : /UCBrowser/i.test(ua) ? 'UC Browser' : /Firefox|FxiOS/i.test(ua) ? 'Firefox' : /CriOS|Chrome/i.test(ua) ? 'Chrome' : /Safari/i.test(ua) ? 'Safari' : 'Other';
  return { dev, os, br }; }
function visChannel(l, br) { const lo = x => String(x || '').toLowerCase(); let rh = ''; try { rh = l.r ? new URL(l.r).hostname.toLowerCase() : ''; } catch (e) { }
  if (rh && HOSTS_OK.includes(rh)) rh = ''; const us = lo(l.us), um = lo(l.um); const paid = /cpc|ppc|paid|^ads?$|cpm|sponsored|paid_social|paidsocial/.test(um);
  let ch;
  if (/chatgpt|openai/.test(us) || /chatgpt\.com|chat\.openai\.com/.test(rh)) ch = 'ChatGPT';
  else if (/perplexity|gemini|copilot|claude|deepseek/.test(us) || /perplexity\.ai|gemini\.google\.com|copilot\.microsoft\.com|claude\.ai|chat\.deepseek\.com/.test(rh)) ch = 'AI assistants';
  else if (l.ttclid || /tiktok/.test(us)) ch = paid || l.ttclid ? 'TikTok Ads' : 'TikTok';
  else if (l.gclid || l.gbraid || l.wbraid || (/google|adwords/.test(us) && paid)) ch = 'Google Ads';
  else if (/messenger|^msg$/.test(us) || /messenger\.com|^m\.me$/.test(rh)) ch = 'Messenger';
  else if (/^(ig|instagram)$/.test(us) || (!us && /instagram\.com/.test(rh))) ch = paid || (l.fbclid && us) ? 'Instagram Ads' : 'Instagram';
  else if (/^(fb|facebook|meta|an|audience_network)$/.test(us) || l.fbclid || /facebook\.com|fb\.com|fb\.me/.test(rh)) ch = paid || (l.fbclid && us) ? 'Facebook Ads' : 'Facebook';
  else if (/whatsapp/.test(us) || /whatsapp|wa\.me/.test(rh)) ch = 'WhatsApp';
  else if (/youtube/.test(us) || /youtube\.com|youtu\.be/.test(rh)) ch = 'YouTube';
  else if (/sms|email|mail/.test(um) || /^(sms|email)$/.test(us)) ch = 'SMS & Email';
  else if (/(^|\.)google\./.test(rh)) ch = 'Google Search';
  else if (/bing\.|yahoo\.|duckduckgo|yandex|baidu/.test(rh)) ch = 'Other search';
  else if (us) ch = 'Other campaign'; else if (rh) ch = 'Other sites'; else ch = 'Direct';
  if (ch === 'Direct' && br === 'Facebook app') ch = 'Facebook'; if (ch === 'Direct' && br === 'Instagram app') ch = 'Instagram'; if (ch === 'Direct' && br === 'TikTok app') ch = 'TikTok';
  return { ch, rh }; }
/* IP → city for Bangladesh (DB-IP Lite, CC BY 4.0), downloaded once a month by the server */
const GEO_FILE = path.join(DATA_DIR, 'bd-ip-city.json'); let GEO = null, geoBusy = false;
const ipNum = ip => { ip = String(ip || '').replace(/^::ffff:/, ''); if (/^\d+\.\d+\.\d+\.\d+$/.test(ip)) return { v: 4, n: ip.split('.').reduce((a, x) => a * 256n + BigInt(+x), 0n) }; if (ip.includes(':')) { let [h, t] = ip.split('::'); const hs = h ? h.split(':') : [], ts = t !== undefined ? (t ? t.split(':') : []) : []; const parts = t !== undefined ? [...hs, ...Array(8 - hs.length - ts.length).fill('0'), ...ts] : hs; if (parts.length !== 8) return null; return { v: 6, n: parts.reduce((a, x) => a * 65536n + BigInt(parseInt(x || '0', 16) || 0), 0n) }; } return null; };
function geoLoad() { if (GEO) return GEO; try { const j = JSON.parse(fs.readFileSync(GEO_FILE, 'utf8')); GEO = { m: j.m, r: { 4: j.r4.map(x => [BigInt(x[0]), BigInt(x[1]), x[2], x[3]]), 6: j.r6.map(x => [BigInt(x[0]), BigInt(x[1]), x[2], x[3]]) } }; } catch (e) { GEO = { m: '', r: { 4: [], 6: [] } }; } return GEO; }
function geoOf(ip) { const g = geoLoad(), x = ipNum(ip); if (!x) return null; const R = g.r[x.v]; let lo = 0, hi = R.length - 1; while (lo <= hi) { const mid = (lo + hi) >> 1, r = R[mid]; if (x.n < r[0]) hi = mid - 1; else if (x.n > r[1]) lo = mid + 1; else return { div: r[2], city: r[3] }; } return null; }
async function geoParse(stream) { const rl = require('readline').createInterface({ input: stream.pipe(require('zlib').createGunzip()), crlfDelay: Infinity }); const r4 = [], r6 = [];
  for await (const line of rl) { if (!line.includes(',BD,')) continue; const c = line.match(/("([^"]*)"|[^,]*)(,|$)/g).map(s => s.replace(/,$/, '').replace(/^"|"$/g, '')); if (c[3] !== 'BD') continue; const a = ipNum(c[0]), b = ipNum(c[1]); if (!a || !b) continue; (a.v === 4 ? r4 : r6).push([a.n.toString(), b.n.toString(), String(c[4] || '').replace(/ Division$/i, ''), c[5] || '']); }
  const so = (x, y) => (BigInt(x[0]) < BigInt(y[0]) ? -1 : 1); r4.sort(so); r6.sort(so); return { r4, r6 }; }
async function geoFetch(force) { const m = bdToday().slice(0, 7); const g = geoLoad(); if (geoBusy || (!force && g.m === m) || (!force && Date.now() - (kget('geoTry', 0) || 0) < 12 * 3600e3)) return; geoBusy = true; kset('geoTry', Date.now());
  try { for (const mm of [m, (() => { const d = new Date(m + '-01T00:00:00Z'); d.setUTCMonth(d.getUTCMonth() - 1); return d.toISOString().slice(0, 7); })()]) { const u = process.env.GEO_URL || 'https://download.db-ip.com/free/dbip-city-lite-' + mm + '.csv.gz'; const r = await fetch(u, { signal: AbortSignal.timeout(300000) }); if (!r.ok) continue;
      const { r4, r6 } = await geoParse(require('stream').Readable.fromWeb(r.body)); if (r4.length < 50) continue; fs.writeFileSync(GEO_FILE, JSON.stringify({ m, r4, r6 })); GEO = null; console.log('IP city data ready: ' + r4.length + ' IPv4 + ' + r6.length + ' IPv6 ranges'); break; } } catch (e) { console.error('geo', e.message); } geoBusy = false; }
setTimeout(() => geoFetch().catch(() => { }), 20000); setInterval(() => geoFetch().catch(() => { }), 6 * 3600e3).unref();
const visQ = {
  getS: db.prepare('SELECT * FROM vis_s WHERE sid=?'), getV: db.prepare('SELECT * FROM vis_v WHERE vid=?'),
  insV: db.prepare('INSERT INTO vis_v(vid,first,last,ns) VALUES(?,?,?,1)'), updV: db.prepare('UPDATE vis_v SET last=?, ns=ns+? WHERE vid=?'),
  insS: db.prepare('INSERT INTO vis_s(sid,vid,day,hr,dw,ts0,ts1,ch,src,med,camp,adset,ad,ref,land,dev,os,br,ip,city,divn,scr,net,lang,newv,pth) VALUES(@sid,@vid,@day,@hr,@dw,@ts0,@ts1,@ch,@src,@med,@camp,@adset,@ad,@ref,@land,@dev,@os,@br,@ip,@city,@divn,@scr,@net,@lang,@newv,@pth)'),
  updS: db.prepare('UPDATE vis_s SET ts1=MAX(ts1,@ts1), pv=pv+@pv, vw=vw+@vw, cart=cart+@cart, ck=ck+@ck, fld=fld|@fld, oid=CASE WHEN @oid>0 THEN @oid ELSE oid END, lt=CASE WHEN lt=0 THEN @lt ELSE lt END, pth=CASE WHEN @pth<>\'\' THEN @pth ELSE pth END, cn=CASE WHEN @cn>=0 THEN @cn ELSE cn END WHERE sid=@sid'),
  insE: db.prepare('INSERT INTO vis_e(ts,day,sid,vid,t,p,pid,ms,x) VALUES(?,?,?,?,?,?,?,?,?)') };
const visDay = ts => { const d = new Date(ts + 6 * 3600e3); return { day: d.toISOString().slice(0, 10), hr: d.getUTCHours(), dw: d.getUTCDay() }; };
const visTx = (...x) => { db.exec('BEGIN'); try { visTx0(...x); db.exec('COMMIT'); } catch (e) { try { db.exec('ROLLBACK'); } catch (e2) { } throw e; } };
const visTx0 = ((sid, vid, l, ua, ip, evs) => { const now = Date.now(); let s = visQ.getS.get(sid);
  if (!s) { const v = visQ.getV.get(vid); if (v) visQ.updV.run(now, 1, vid); else visQ.insV.run(vid, now, now); const u = visUA(ua); const c = visChannel(l || {}, u.br); const g = geoOf(ip) || {}; const D2 = visDay(now);
    visQ.insS.run({ sid, vid, ...D2, ts0: now, ts1: now, ch: c.ch, src: str(l.us || c.rh, 60), med: str(l.um, 60), camp: str(l.uc, 120), adset: str(l.ut, 120), ad: str(l.uct, 120), ref: str(l.r, 300), land: str(String(l.lp || '/').split('?')[0] || '/', 200), ...u, ip: str(ip, 60), city: str(g.city, 60), divn: str(g.div, 40), scr: str(l.scr, 20), net: str(l.net, 20), lang: str(l.lang, 10), newv: v ? 0 : 1, pth: str(l.lp, 200) }); s = { day: D2.day }; }
  else visQ.updV.run(now, 0, vid);
  const a = { sid, ts1: now, pv: 0, vw: 0, cart: 0, ck: 0, fld: 0, oid: 0, lt: 0, pth: '', cn: -1 }; const day = visDay(now).day;
  for (const e of evs.slice(0, 40)) { const t = String(e.t || ''); const p = str(e.p, 200); if (p) a.pth = p; if (e.c != null) a.cn = Math.max(0, Math.min(99, +e.c || 0));
    if (t === 'hb') continue; if (!['pv', 'view', 'cart', 'ck', 'buy', 'search', '404', 'fld', 'perf', 'chat'].includes(t)) continue;
    if (t === 'pv') a.pv++; if (t === 'view') a.vw++; if (t === 'cart') a.cart++; if (t === 'ck') a.ck++; if (t === 'buy') a.oid = Math.max(0, Math.floor(+e.oid || 0));
    if (t === 'fld') a.fld |= ({ name: 1, phone: 2, addr: 4 })[e.f] || 0; if (t === 'perf') a.lt = Math.max(1, Math.min(120000, Math.round(+e.ms || 0)));
    const x = t === 'search' ? JSON.stringify({ q: str(e.q, 60).toLowerCase(), n: Math.max(0, +e.n || 0) }) : t === '404' ? JSON.stringify({ r: str(e.r, 200) }) : t === 'fld' ? str(e.f, 10) : t === 'chat' ? (['wa', 'ms', 'call'].includes(e.f) ? e.f : '') : t === 'buy' ? String(a.oid) : t === 'cart' ? JSON.stringify({ q: +e.q || 1 }) : '';
    visQ.insE.run(now, day, sid, vid, t, p, Math.max(0, Math.floor(+e.pid || 0)), t === 'perf' ? a.lt : 0, x); }
  visQ.updS.run(a); });
function visCollect(req, b) { const ua = String(req.headers['user-agent'] || ''); if (!b || VIS_BOT.test(ua)) return; if (userOf(req)) return; const vid = str(b.v, 40).replace(/[^\w-]/g, ''), sid = str(b.s, 40).replace(/[^\w-]/g, ''); if (vid.length < 6 || sid.length < 6 || !Array.isArray(b.e)) return;
  try { visTx(sid, vid, b.l && typeof b.l === 'object' ? b.l : {}, ua, ipOf(req), b.e); } catch (e) { console.error('vis', e.message); } }
function visLinkOrder(o) { try { const sid = str((o.meta || {}).sid, 40), vid = str(o.did || (o.meta || {}).did, 40); if (sid) db.prepare('UPDATE vis_s SET oid=? WHERE sid=? AND oid=0').run(o.id, sid); if (vid) db.prepare('UPDATE vis_v SET phone=? WHERE vid=?').run(o.phone, vid); } catch (e) { } }
setInterval(() => { try { const n = Date.now(); db.prepare("UPDATE vis_s SET ip='' WHERE ts0<? AND oid=0 AND ip<>''").run(n - 90 * 864e5); db.prepare('DELETE FROM vis_e WHERE ts<?').run(n - 180 * 864e5); db.prepare('DELETE FROM vis_s WHERE ts0<?').run(n - 400 * 864e5); } catch (e) { } }, 6 * 3600e3).unref();
/* reports */
function visSpend(from, to) { const out = { plat: {}, camps: [] }; try { for (const pk of Object.keys(PLAT)) { const d = platData(pk, from, to); const C = {}; for (const x of d.ads) { const c = C[x.cid] = C[x.cid] || { plat: pk, cid: String(x.cid), cn: x.cn, spend: 0, as: {} }; c.spend += x.spend; if (x.an) c.as[x.an] = (c.as[x.an] || 0) + x.spend; out.plat[pk] = (out.plat[pk] || 0) + x.spend; } out.camps.push(...Object.values(C)); } } catch (e) { } return out; }
function visReport(b, admin) { const okD = x => /^\d{4}-\d{2}-\d{2}$/.test(String(x || '')); const from = okD(b.from) ? b.from : bdToday(), to = okD(b.to) ? b.to : bdToday(); const tab = String(b.tab || 'ov');
  const W = ['day BETWEEN ? AND ?'], A = [from, to]; if (b.ch) { W.push('ch=?'); A.push(str(b.ch, 40)); } if (b.dev) { W.push('dev=?'); A.push(str(b.dev, 20)); } const WH = ' WHERE ' + W.join(' AND ');
  const Q = (sql, ...x) => db.prepare(sql).all(...x), G = (sql, ...x) => db.prepare(sql).get(...x);
  const OM = new Map(all('orders').map(o => [o.id, o])); const done = o => !!o && ['Delivered', 'Partial'].includes(o.status); const tot = o => o ? orderTotal(o) : 0;
  const money = ids => { let rev = 0, drev = 0, n = 0, can = 0; for (const id of ids) { const o = OM.get(+id); if (!o) continue; n++; if (/Cancel/i.test(o.status)) { can++; continue; } rev += tot(o); if (done(o)) drev += tot(o); } return { n, rev: Math.round(rev), drev: Math.round(drev), can }; };
  const core = (wh, a) => G(`SELECT COUNT(*) s, COUNT(DISTINCT vid) v, COUNT(DISTINCT CASE WHEN newv=1 THEN vid END) nv, IFNULL(SUM(pv),0) pv, IFNULL(AVG(MIN(ts1-ts0,3600000)),0) dur, IFNULL(SUM(pv<=1 AND cart=0 AND ck=0),0) bn, IFNULL(SUM(oid>0),0) os, COUNT(DISTINCT CASE WHEN oid>0 THEN vid END) bv FROM vis_s` + wh, ...a);
  const ids = (wh, a) => Q('SELECT oid FROM vis_s' + wh + ' AND oid>0', ...a).map(r => r.oid);
  const out = { from, to, tab };
  if (tab === 'ov') { const days = Math.round((new Date(to) - new Date(from)) / 864e5) + 1; const pe = new Date(from + 'T00:00:00Z'); pe.setUTCDate(pe.getUTCDate() - 1); const pto = pe.toISOString().slice(0, 10); pe.setUTCDate(pe.getUTCDate() - days + 1); const pfrom = pe.toISOString().slice(0, 10);
    out.cur = { ...core(WH, A), ...money(ids(WH, A)) }; const A2 = [pfrom, pto, ...A.slice(2)]; out.prev = { ...core(WH, A2), ...money(ids(WH, A2)) }; out.pfrom = pfrom; out.pto = pto;
    out.chat = Q("SELECT x, COUNT(*) n, COUNT(DISTINCT sid) s FROM vis_e WHERE day>=? AND day<=? AND t='chat' GROUP BY x", from, to);
    out.daily = Q('SELECT day, COUNT(DISTINCT vid) v, COUNT(*) s, SUM(pv) pv, SUM(oid>0) o FROM vis_s' + WH + ' GROUP BY day ORDER BY day', ...A);
    out.hourly = Q('SELECT hr, COUNT(DISTINCT vid) v, COUNT(*) s, SUM(oid>0) o FROM vis_s' + WH + ' GROUP BY hr', ...A);
    out.heat = Q('SELECT dw, hr, COUNT(*) s, SUM(oid>0) o FROM vis_s' + WH + ' GROUP BY dw, hr', ...A); }
  if (tab === 'live') { const now = Date.now(); const L = Q('SELECT sid, vid, ts0, ts1, ch, dev, os, br, pth, cn, ck, pv, city, divn, ip, oid, newv FROM vis_s WHERE ts1>=? ORDER BY ts1 DESC LIMIT 300', now - 5 * 60e3);
    out.live = L.map(r => ({ ...r, ip: admin ? r.ip : '' })); out.min = Q('SELECT (? - ts1)/60000 m, COUNT(*) n FROM vis_s WHERE ts1>=? GROUP BY m', now, now - 30 * 60e3).map(r => [Math.floor(r.m), r.n]);
    out.orders = all('orders').filter(o => o.list === 'web' || o.src === 'Website').sort((a, b) => b.id - a.id).slice(0, 12).map(o => { const s = (o.meta || {}).sid ? G('SELECT ch, dev FROM vis_s WHERE sid=?', o.meta.sid) : null; return { id: o.id, date: o.date, name: o.name, total: orderTotal(o), status: o.status, ch: s ? s.ch : '', dev: s ? s.dev : '', items: o.items.map(i => i.name).slice(0, 3) }; }); out.now = now; }
  if (tab === 'src') { const R = Q('SELECT ch, COUNT(*) s, COUNT(DISTINCT vid) v, COUNT(DISTINCT CASE WHEN newv=1 THEN vid END) nv, SUM(pv<=1 AND cart=0 AND ck=0) bn, SUM(pv) pv, SUM(oid>0) os, GROUP_CONCAT(CASE WHEN oid>0 THEN oid END) ids FROM vis_s' + WH + ' GROUP BY ch ORDER BY s DESC', ...A);
    out.ch = R.map(r => ({ ...r, ids: undefined, ...money(String(r.ids || '').split(',').filter(Boolean)) }));
    out.camp = Q("SELECT ch, camp, adset, ad, COUNT(*) s, COUNT(DISTINCT vid) v, SUM(pv<=1 AND cart=0 AND ck=0) bn, SUM(oid>0) os, GROUP_CONCAT(CASE WHEN oid>0 THEN oid END) ids FROM vis_s" + WH + " AND camp<>'' GROUP BY ch, camp, adset, ad ORDER BY s DESC LIMIT 400", ...A).map(r => ({ ...r, ids: undefined, ...money(String(r.ids || '').split(',').filter(Boolean)) }));
    out.land = Q("SELECT ch, IFNULL(NULLIF(land,''),'/') land, COUNT(*) s, SUM(pv<=1 AND cart=0 AND ck=0) bn, SUM(oid>0) os, GROUP_CONCAT(CASE WHEN oid>0 THEN oid END) ids FROM vis_s" + WH + " GROUP BY ch, IFNULL(NULLIF(land,''),'/') ORDER BY s DESC LIMIT 300", ...A).map(r => ({ ...r, ids: undefined, ...money(String(r.ids || '').split(',').filter(Boolean)) }));
    out.refs = Q("SELECT src, COUNT(*) s, SUM(oid>0) os FROM vis_s" + WH + " AND ch IN ('Other sites','Other search','Other campaign') GROUP BY src ORDER BY s DESC LIMIT 50", ...A);
    const sp = visSpend(from, to); out.spend = sp.plat; out.camps = sp.camps.map(c => ({ plat: c.plat, cid: c.cid, cn: c.cn, spend: Math.round(c.spend) })); }
  if (tab === 'fun') { const step = (wh, a) => G('SELECT COUNT(*) s, SUM(vw>0) vw, SUM(cart>0) ca, SUM(ck>0) ck, SUM(oid>0) os FROM vis_s' + wh, ...a); out.all = step(WH, A);
    out.byCh = Q('SELECT ch k, COUNT(*) s, SUM(vw>0) vw, SUM(cart>0) ca, SUM(ck>0) ck, SUM(oid>0) os FROM vis_s' + WH + ' GROUP BY ch ORDER BY s DESC', ...A); out.byDev = Q('SELECT dev k, COUNT(*) s, SUM(vw>0) vw, SUM(cart>0) ca, SUM(ck>0) ck, SUM(oid>0) os FROM vis_s' + WH + ' GROUP BY dev ORDER BY s DESC', ...A);
    out.fld = G('SELECT COUNT(*) ck, SUM(fld&1>0) n, SUM(fld&2>0) p, SUM(fld&4>0) a, SUM((fld&7)=7) all3, SUM(oid>0) os FROM vis_s' + WH + ' AND ck>0', ...A); }
  const EW = ' WHERE e.day BETWEEN ? AND ?' + (b.ch || b.dev ? ' AND e.sid IN (SELECT sid FROM vis_s' + WH + ')' : ''), EA = b.ch || b.dev ? [from, to, ...A] : [from, to];
  if (tab === 'pg') { out.pages = Q("SELECT e.p p, COUNT(*) n, COUNT(DISTINCT e.sid) s FROM vis_e e" + EW + " AND e.t='pv' GROUP BY e.p ORDER BY n DESC LIMIT 100", ...EA);
    out.entry = Q('SELECT IFNULL(NULLIF(land,\'\'),\'/\') p, COUNT(*) s, SUM(pv<=1 AND cart=0 AND ck=0) bn, SUM(oid>0) os FROM vis_s' + WH + ' GROUP BY p ORDER BY s DESC LIMIT 50', ...A);
    const vw = Q("SELECT e.pid pid, COUNT(*) n, COUNT(DISTINCT e.sid) s FROM vis_e e" + EW + " AND e.t='view' AND e.pid>0 GROUP BY e.pid", ...EA), ca = Q("SELECT e.pid pid, COUNT(*) n, COUNT(DISTINCT e.sid) s FROM vis_e e" + EW + " AND e.t='cart' AND e.pid>0 GROUP BY e.pid", ...EA);
    const sids = new Set(Q('SELECT sid FROM vis_s' + WH + ' AND oid>0', ...A).map(r => r.sid)); const ob = {}; for (const o of all('orders')) { const sid = (o.meta || {}).sid; if (!sid || !sids.has(sid)) continue; for (const pid of new Set(o.items.map(i => i.pid))) { const x = ob[pid] = ob[pid] || { o: 0, q: 0 }; x.o++; x.q += o.items.filter(i => i.pid === pid).reduce((a, i) => a + i.qty, 0); } }
    const P2 = {}; for (const r of vw) P2[r.pid] = { pid: r.pid, vn: r.n, vs: r.s, cn: 0, cs: 0, o: 0, q: 0 }; for (const r of ca) { const x = P2[r.pid] = P2[r.pid] || { pid: r.pid, vn: 0, vs: 0, o: 0, q: 0 }; x.cn = r.n; x.cs = r.s; } for (const [pid, x] of Object.entries(ob)) { const y = P2[pid] = P2[pid] || { pid: +pid, vn: 0, vs: 0, cn: 0, cs: 0 }; y.o = x.o; y.q = x.q; }
    out.prods = Object.values(P2).map(x => { const p = get('products', x.pid); return { ...x, name: p ? p.name : 'Product #' + x.pid, img: p ? (((p.vars || []).find(v => v.imgs && v.imgs.length) || {}).imgs || [])[0] || p.img || '' : '', sku: p ? p.sku || ((p.vars || [])[0] || {}).sku || '' : '', stock: p ? ((p.vars || []).every(v => v.stock == null) ? null : (p.vars || []).reduce((a, v) => a + Math.max(0, +v.stock || 0), 0)) : null }; });
    out.search = Q("SELECT json_extract(e.x,'$.q') q, COUNT(*) n, MIN(json_extract(e.x,'$.n')) mn, MAX(json_extract(e.x,'$.n')) mx FROM vis_e e" + EW + " AND e.t='search' GROUP BY q ORDER BY n DESC LIMIT 100", ...EA);
    out.nf = Q("SELECT e.p p, COUNT(*) n, MAX(e.ts) last, MAX(json_extract(e.x,'$.r')) r FROM vis_e e" + EW + " AND e.t='404' GROUP BY e.p ORDER BY n DESC LIMIT 100", ...EA); }
  if (tab === 'aud') { const by = k => Q(`SELECT ${k} k, COUNT(*) s, COUNT(DISTINCT vid) v, SUM(pv<=1 AND cart=0 AND ck=0) bn, SUM(oid>0) os FROM vis_s` + WH + ` GROUP BY ${k} ORDER BY s DESC LIMIT 40`, ...A);
    out.dev = by('dev'); out.os = by('os'); out.br = by('br'); out.div = by("CASE WHEN divn='' THEN 'Unknown' ELSE divn END"); out.city = by("CASE WHEN city='' THEN 'Unknown' ELSE city END"); out.net = by("CASE WHEN net='' THEN 'Unknown' ELSE net END"); out.nv = G('SELECT SUM(newv=1) n, SUM(newv=0) r, SUM(newv=1 AND oid>0) no, SUM(newv=0 AND oid>0) ro FROM vis_s' + WH, ...A);
    out.speed = Q("SELECT CASE WHEN lt<=0 THEN 'x' WHEN lt<2000 THEN 'a' WHEN lt<4000 THEN 'b' WHEN lt<6000 THEN 'c' ELSE 'd' END k, COUNT(*) s, SUM(pv<=1 AND cart=0 AND ck=0) bn, SUM(oid>0) os, AVG(lt) ms FROM vis_s" + WH + ' GROUP BY k', ...A);
    out.speedDev = Q('SELECT dev k, AVG(lt) ms, COUNT(*) n FROM vis_s' + WH + ' AND lt>0 GROUP BY dev', ...A);
    out.slow = Q("SELECT e.p p, AVG(e.ms) ms, COUNT(*) n FROM vis_e e" + EW + " AND e.t='perf' AND e.ms>0 GROUP BY e.p HAVING n>=3 ORDER BY ms DESC LIMIT 30", ...EA); out.geo = !!(geoLoad().r[4].length); }
  if (tab === 'jr') { const q = str(b.q, 60).trim(); let rows;
    if (q) { const ph = q.replace(/\D/g, ''); const oid = /^\d{3,7}$/.test(q) ? +q : 0; const o = oid && OM.get(oid); const vids = new Set(); if (o) { if (o.did) vids.add(o.did); if ((o.meta || {}).sid) { const s = G('SELECT vid FROM vis_s WHERE sid=?', o.meta.sid); if (s) vids.add(s.vid); } } if (oid) Q('SELECT vid FROM vis_s WHERE oid=?', oid).forEach(r => vids.add(r.vid));
      if (ph.length >= 6) { Q('SELECT vid FROM vis_v WHERE phone LIKE ?', '%' + ph + '%').forEach(r => vids.add(r.vid)); for (const x of all('orders')) if (x.phone && x.phone.includes(ph) && x.did) vids.add(x.did); }
      Q('SELECT DISTINCT vid FROM vis_s WHERE vid=? OR (ip=? AND ?<>\'\') LIMIT 50', q, q, admin ? q : '').forEach(r => vids.add(r.vid)); const L = [...vids].slice(0, 200);
      rows = L.length ? Q(`SELECT s.vid, MAX(s.ts1) last, MIN(s.ts0) first, COUNT(*) ns, SUM(s.pv) pv, MAX(s.oid) oid, SUM(s.oid>0) os, v.phone FROM vis_s s LEFT JOIN vis_v v ON v.vid=s.vid WHERE s.vid IN (${L.map(() => '?').join(',')}) GROUP BY s.vid ORDER BY last DESC`, ...L) : []; }
    else { const f = String(b.jf || ''); const hv = f === 'cart' ? ' HAVING SUM(s.cart>0)>0 AND SUM(s.oid>0)=0' : f === 'buy' ? ' HAVING SUM(s.oid>0)>0' : f === 'ret' ? ' HAVING COUNT(*)>=3' : '';
      rows = Q(`SELECT s.vid, MAX(s.ts1) last, MIN(s.ts0) first, COUNT(*) ns, SUM(s.pv) pv, MAX(s.oid) oid, SUM(s.oid>0) os, v.phone FROM vis_s s LEFT JOIN vis_v v ON v.vid=s.vid` + WH.replace(/\b(day|ch|dev)\b/g, 's.$1') + ` GROUP BY s.vid${hv} ORDER BY last DESC LIMIT 300`, ...A); }
    out.list = rows.map(r => { const s = G('SELECT ch, dev, os AS osn, br, city FROM vis_s WHERE vid=? ORDER BY ts0 DESC LIMIT 1', r.vid) || {}; const o = r.oid ? OM.get(r.oid) : null; return { ...r, ...s, name: o ? o.name : '', phone: r.phone || (o ? o.phone : '') }; }); }
  if (tab === 'jv') { const vid = str(b.vid, 40); out.v = G('SELECT * FROM vis_v WHERE vid=?', vid) || null; out.ses = Q('SELECT sid, ts0, ts1, ch, src, med, camp, adset, ad, ref, land, dev, os, br, ip, city, divn, pv, vw, cart, ck, oid, newv, lt FROM vis_s WHERE vid=? ORDER BY ts0 DESC LIMIT 60', vid).map(s => ({ ...s, ip: admin ? s.ip : '' }));
    out.ev = Q('SELECT ts, sid, t, p, pid, ms, x FROM vis_e WHERE vid=? ORDER BY ts DESC LIMIT 800', vid); out.orders = all('orders').filter(o => o.did === vid || (o.meta || {}).did === vid || out.ses.some(s => s.oid === o.id)).map(o => ({ id: o.id, date: o.date, total: orderTotal(o), status: o.status, phone: o.phone, name: o.name }));
    const pids = [...new Set(out.ev.map(e => e.pid).filter(Boolean))]; out.pn = Object.fromEntries(pids.map(id => [id, (get('products', id) || {}).name || '#' + id])); }
  return out; }
const originOf = req => { const h = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim().toLowerCase(); return 'https://' + (HOSTS_OK.includes(h) ? h : (kget('mainDomain', '') || process.env.DOMAIN || 'reenlobd.com')); };
const HOSTS_OK = ['reenlobd.com', 'www.reenlobd.com', 'reenlo.com', 'www.reenlo.com'];
const PAGES = { '/': 'index.html', '/index.html': 'index.html', '/admin': 'admin.html', '/admin/': 'admin.html' };
const SEC = { 'strict-transport-security': 'max-age=31536000', 'permissions-policy': 'camera=(self), microphone=(self), geolocation=(self)', 'x-content-type-options': 'nosniff', 'referrer-policy': 'strict-origin-when-cross-origin', 'x-frame-options': 'SAMEORIGIN', 'content-security-policy': "frame-ancestors 'self'; object-src 'none'; base-uri 'self'", 'cross-origin-opener-policy': 'same-origin-allow-popups' };

async function api(req, res, url) {
  const m = req.method, p = url.pathname, q = url.searchParams;
  /* Block cross-site requests (CSRF) to login and the admin panel: another website cannot act with the staff's logged-in cookie. */
  if (m !== 'GET' && m !== 'HEAD' && (p.startsWith('/api/admin/') || p === '/api/login' || p === '/api/logout' || p === '/api/setup')) {
    const sfs = String(req.headers['sec-fetch-site'] || ''); const og = String(req.headers.origin || ''); const myH = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim().toLowerCase();
    let bad = sfs === 'cross-site'; if (!bad && og && og !== 'null') { try { const oh = new URL(og).host.toLowerCase(); bad = oh !== myH && !HOSTS.includes(oh.replace(/:\d+$/, '')); } catch (e) { bad = true; } } else if (og === 'null') bad = true;
    if (bad) return send(res, 403, { error: 'Blocked: request came from another website.' }); }
  /* ----- public ----- */
  if (p === '/health' || p === '/api/config') return send(res, 200, { ok: true });
  if (process.env.QR_TEST && p === '/api/_qrtest') { globalThis.QRT = globalThis.QRT || []; QR.st = 'open'; QR.sock = QR.sock || { sendMessage: async (jid, mm) => { QRT.push({ jid, mm }); return { key: { id: 'q' + Date.now() + Math.random() } }; } }; const b = await body(req); if (b.get) return send(res, 200, QRT); qrIncoming(b); return send(res, 200, { ok: 1 }); }
  if (p === '/api/fb/webhook') { const C = aicfg(); if (m === 'GET') { if (q.get('hub.verify_token') && q.get('hub.verify_token') === C.fb.verify) { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end(q.get('hub.challenge') || ''); } return send(res, 403, { error: 'Wrong verify token' }); }
    if (m !== 'POST') return send(res, 405, { error: 'POST only' });
    const raw = await new Promise((ok, no) => { let d = ''; req.on('data', x => { d += x; if (d.length > 3e6) { req.destroy(); no(new Error('big')); } }); req.on('end', () => ok(d)); }).catch(() => '');
    if (C.fb.secret) { const sig = String(req.headers['x-hub-signature-256'] || ''); const exp = 'sha256=' + crypto.createHmac('sha256', C.fb.secret).update(raw).digest('hex'); if (sig.length !== exp.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(exp))) return send(res, 401, { error: 'Bad signature' }); }
    let b = {}; try { b = JSON.parse(raw || '{}'); } catch (e) { } send(res, 200, { ok: 1 });
    for (const e of b.entry || []) for (const ev of e.messaging || []) { try { const msg = ev.message; if (!msg) continue; const at = (msg.attachments || []); const img = (at.find(x => x.type === 'image') || {}).payload; const kd = at.length && !img ? '[' + (at[0].type === 'audio' ? 'ভয়েস মেসেজ' : at[0].type === 'video' ? 'ভিডিও' : at[0].type === 'file' ? 'ফাইল' : 'অ্যাটাচমেন্ট') + ']' : '';
        if (msg.is_echo) { if (msg.app_id) continue; inboxIn({ ch: 'fb', ext: ev.recipient.id, d: 'out', by: 'Facebook Page', text: msg.text || kd || '', img: img ? img.url : '', mid: msg.mid }); continue; }
        const psid = ev.sender.id; let nm = ''; if (!chatFind('fb', psid)) nm = await fbProfile(psid);
        inboxIn({ ch: 'fb', ext: psid, name: nm, text: msg.text || kd || '', img: img ? img.url : '', mid: msg.mid }); } catch (er) { console.error('fb in', er.message); } }
    return; }
  if (p === '/api/wa/webhook') { const c = mcfg(); if (m === 'GET') { if (q.get('hub.verify_token') === c.wa.verify) { res.writeHead(200, { 'Content-Type': 'text/plain' }); return res.end(q.get('hub.challenge') || ''); } return send(res, 403, { error: 'Wrong verify token' }); }
    const b = await body(req); try { for (const e of b.entry || []) for (const ch of e.changes || []) { const v = ch.value || {};
      for (const st of v.statuses || []) { const row = db.prepare("SELECT data FROM docs WHERE col='mlog' AND json_extract(data,'$.wid')=?").get(st.id); if (!row) continue; const x = J(row.data); const rank = { sent: 1, delivered: 2, read: 3 };
        if (st.status === 'failed') { x.st = 'failed'; x.err = (((st.errors || [])[0] || {}).title || 'Failed') + ' (WhatsApp)'; } else if ((rank[st.status] || 0) > (rank[x.st] || 0)) x.st = st.status; put('mlog', x); }
      for (const mm of v.messages || []) { try { const nm = ((v.contacts || []).find(x => x.wa_id === mm.from) || (v.contacts || [])[0] || {}).profile || {}; const tx = String((mm.text || {}).body || (mm.image || {}).caption || (mm.button || {}).text || ((mm.interactive || {}).button_reply || {}).title || '').trim(); const kd = mm.type === 'image' ? '[ছবি]' : mm.type === 'audio' ? '[ভয়েস মেসেজ]' : mm.type === 'video' ? '[ভিডিও]' : mm.type === 'sticker' ? '[স্টিকার]' : mm.type === 'location' ? '[লোকেশন]' : '';
        if (tx || kd) inboxIn({ ch: 'wa', ext: mm.from, name: nm.name || '', phone: phoneFrom('+' + mm.from), text: tx ? (kd && kd !== '[ছবি]' ? kd + ' ' + tx : tx) : kd, mid: mm.id }); } catch (e) { }
        const ph = '0' + String(mm.from || '').replace(/^880/, ''); const t = String((mm.text || {}).body || '').trim(); if (/^01[3-9]\d{8}$/.test(ph) && /^(stop|unsubscribe|বন্ধ)$/i.test(t)) optAdd(ph, 'Replied STOP on WhatsApp'); } } } catch (e) { }
    return send(res, 200, { ok: 1 }); }
  { const pm = p.match(/^\/api\/woo\/(guard|push|inc|ping)\/([a-z0-9]{6,20})$/); if (pm && m === 'POST') { const raw = await new Promise((ok, no) => { let d = ''; req.on('data', c => { d += c; if (d.length > 3e6) { req.destroy(); no(new Error('big')); } }); req.on('end', () => ok(d)); }).catch(() => ''); const st = wsites().find(x => x.id === pm[2]);
    if (!st) return send(res, 404, { error: 'Unknown site' }); if (!wSig(st, raw, String(req.headers['x-reenlo-signature'] || ''))) return send(res, 401, { error: 'Bad signature' }); let j = {}; try { j = JSON.parse(raw) || {}; } catch (e) { } wSeen(st, str(req.headers['x-reenlo-plugin'], 12)); const act = pm[1]; { const L = wsites(); const x = L.find(y => y.id === st.id); if (x) { x.plugin = x.plugin || { ver: '?', t: Date.now(), at: bdNow() }; x.plugin[act] = bdNow(); wsave(L); } }
    if (act === 'ping') return send(res, 200, { ok: 1, name: st.name });
    if (act === 'push') { try { const n = wImportOrder(st, j, true); return send(res, 200, { ok: 1, imported: n }); } catch (e) { console.error('woo push', e.message); return send(res, 200, { ok: 0 }); } }
    const phone = wPhone(j.phone); if (!/^01[3-9]\d{8}$/.test(phone)) return send(res, 200, { ok: 1 });
    if (act === 'guard') { if (st.guard === 0) return send(res, 200, { ok: 1 }); try { const items = wItems(st, j.items).map(i => ({ ...i, name: i.name })); const g = await guardCheck(req, { name: j.name, did: j.did, otp: j.otp, __ip: j.ip || '', meta: {} }, phone, items); if (g.block) return send(res, 200, { block: 1, msg: g.block, code: g.code || '', hotline: (kget('mkt', {}) || {}).hotline || '09643221188' }); if (g.otp) return send(res, 200, { otp: 1, msg: g.otp }); return send(res, 200, { ok: 1 }); } catch (e) { return send(res, 200, { ok: 1 }); } }
    if (act === 'inc') { if (st.inc === 0) return send(res, 200, { ok: 1 }); const G = gguard(); if ((kget('blocked', []) || []).includes(phone)) return send(res, 200, { ok: 1 }); if (G.incDays > 0 && all('orders').some(o => o.phone === phone && gAgeMin(o.date) < G.incDays * 1440)) return send(res, 200, { ok: 1 });
      const ex = incFind(phone, j.did); const its = wItems(st, j.items); const items = its.filter(i => i.pid).map(i => ({ pid: i.pid, v: i.v, qty: i.qty })); const other = its.filter(i => !i.pid).map(i => i.name + ' ×' + i.qty).join(', ');
      kset('incRev', (kget('incRev', 0) || 0) + 1); put('incomplete', { ...(ex || { id: nextId('incomplete'), st: 'New', first: bdNow() }), date: bdNow(), phone, name: str(j.name, 80), addr: str(j.addr, 300), items: items.length ? items : (ex ? ex.items : []), note: other ? 'Also in cart: ' + other.slice(0, 200) : (ex && ex.note) || '', src: st.name, ip: str(j.ip, 60), did: str(j.did, 64), meta: { ref: str(j.ref, 300), entry: str(j.entry, 300), us: str(j.us, 60), um: str(j.um, 60), uc: str(j.uc, 100), ut: str(j.ut, 100), uct: str(j.uct, 100), fbp: str(j.fbp, 80), dev: /Mobi|Android|iPhone/i.test(j.ua || '') ? 'Mobile' : 'Desktop' } });
      return send(res, 200, { ok: 1 }); } } }
  if (m === 'GET' && p === '/api/admin/woo/plugin') { const u = userOf(req); if (!u || u.role !== 'admin') return send(res, 401, { error: 'Please log in as admin.' }); const st = wsites().find(x => x.id === q.get('id')); if (!st) return send(res, 404, { error: 'Site not found' });
    const php = fs.readFileSync(path.join(__dirname, 'woo-plugin.php'), 'utf8').replace('{{SERVER}}', originOf(req)).replace('{{SITE}}', st.id).replace('{{SECRET}}', st.secret || '');
    const zip = zipStore([['reenlo-connect/', ''], ['reenlo-connect/reenlo-connect.php', php]]); res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Disposition': 'attachment; filename="reenlo-connect.zip"', 'Cache-Control': 'no-store' }); return res.end(zip); }
  { const wm = p.match(/^\/api\/woo\/hook\/([a-z0-9]{6,20})$/); if (wm && m === 'POST') { const raw = await new Promise((ok, no) => { let d = ''; req.on('data', c => { d += c; if (d.length > 5e6) { req.destroy(); no(new Error('big')); } }); req.on('end', () => ok(d)); }).catch(() => ''); const st = wsites().find(x => x.id === wm[1]); if (!st) return send(res, 404, { error: 'Unknown site' });
    const sig = String(req.headers['x-wc-webhook-signature'] || ''); if (!sig) return send(res, 200, { ok: 1 }); const exp = crypto.createHmac('sha256', st.secret || '').update(raw).digest('base64'); if (sig.length !== exp.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(exp))) return send(res, 401, { error: 'Bad signature' });
    let j = null; try { j = JSON.parse(raw); } catch (e) { } if (j && j.id && /order/.test(String(req.headers['x-wc-webhook-topic'] || 'order'))) { try { wImportOrder(st, j, true); } catch (e) { console.error('woo hook', e.message); } } return send(res, 200, { ok: 1 }); } }
  if (m === 'GET' && (p === '/api/oauth/tiktok' || p === '/api/oauth/google')) return await oauthCallback(p.split('/')[3], q, res);
  if (CAT_FEEDS[p] && m === 'GET') { const c = catcfg(); if (!c.on) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('Catalog feed is off'); } res.writeHead(200, { 'Content-Type': 'application/xml; charset=utf-8', 'Cache-Control': 'public, max-age=600', 'X-Robots-Tag': 'noindex' }); return res.end(catXml(c)); }
  if (p === '/api/v' && m === 'POST') { if (limited('v:' + ipOf(req), 900)) { res.writeHead(204); return res.end(); } const b = await body(req, 32000).catch(() => null); visCollect(req, b); res.writeHead(204, { 'Cache-Control': 'no-store' }); return res.end(); }
  if (p === '/api/ev' && m === 'POST') { if (limited('ev:' + ipOf(req), 300)) return send(res, 200, { ok: 0 }); const b = await body(req).catch(() => ({})); send(res, 200, { ok: 1 }); cvBrowserEv(req, b || {}).catch(() => { }); return; }
  if (p === '/api/store' && m === 'GET') { return send(res, 200, storeData()); }
  if (p === '/api/orders' && m === 'POST') {
    if (limited('order:' + ipOf(req), 60)) return send(res, 429, { error: 'এই সংযোগ থেকে অনেকবার চেষ্টা হয়েছে। অর্ডার করতে 09643221188 নম্বরে কল করুন।' });
    const b = await body(req); const name = str(b.name, 80), phone = phoneNorm(str(b.phone, 30)), addr = str(b.addr, 300), phBad = !phoneOk(phone);
    const cx = { fn: str(b.fn, 40).trim(), ln: str(b.ln, 40).trim(), email: /^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,24}$/i.test(str(b.email, 200).trim()) ? str(b.email, 200).trim().toLowerCase() : '', dist: BD_DIV[str(b.dist, 40)] ? str(b.dist, 40) : '', thana: str(b.thana, 60).trim(), zip: str(b.zip, 8).replace(/\D/g, '').slice(0, 4) };
    if (!name) return send(res, 400, { error: 'আপনার নাম লিখুন।' }); if (!/\d/.test(phone)) return send(res, 400, { error: 'আপনার মোবাইল নম্বর লিখুন।' }); if (addr.length < 6) return send(res, 400, { error: 'আপনার পুরো ঠিকানা লিখুন (বাসা, রোড, এলাকা, জেলা)।' });
    let items; try { items = priceItems(b.items); if (items.some(i => get('products', i.pid).pub === 0)) throw new Error('আপনার কার্টের একটি পণ্য এখন আর পাওয়া যাচ্ছে না।'); } catch (e) { return send(res, 400, { error: /[\u0980-\u09FF]/.test(e.message) ? e.message : 'কার্টের পণ্যে সমস্যা হয়েছে। পেজটি রিফ্রেশ করে আবার চেষ্টা করুন।' }); }
    for (const it of items) { const v = get('products', it.pid).vars.find(x => x.n === it.v); if (!v || (v.stock != null && v.stock < it.qty && !v.back)) return send(res, 409, { error: `দুঃখিত, ${it.name} (${it.v}) এখন স্টকে নেই।` }); }
    { const g = await guardCheck(req, b, phone, items); if (g.block) return send(res, 403, { error: g.block }); if (g.otp) return send(res, 428, { error: g.otp, otp: 1, wrong: g.wrong ? 1 : 0 }); }
    const sh = kget('ship'), zone = b.zone === 'out' ? 'out' : 'in', sub = items.reduce((a, c) => a + c.price * c.qty, 0);
    let ship = zone === 'in' ? sh.in : sh.out; if ((sh.free && sub >= sh.free) || items.some(i => i.free)) ship = 0;
    { const lm = String(b.utm || '').match(/^landing:([a-z0-9-]+)$/); const lpg = lm && landingBy(lm[1]); if (lpg && lpg.freeShip) ship = 0; }
    const cc = couponCheck(b.coupon, sub, ship, phone); if (b.coupon && cc.error) return send(res, 400, { error: cc.error }); const disc = cc.disc || 0; const pay = b.pay === 'ssl' && settingsPublic().pay.ssl ? 'ssl' : 'cod';
    if (b.pay === 'ssl' && pay !== 'ssl') return send(res, 400, { error: 'অনলাইন পেমেন্ট এখন বন্ধ আছে। ক্যাশ অন ডেলিভারি বেছে নিন।' });
    { const t = pay === 'cod' && !phBad && mTarget(phone); if (t) { const nid = nextId('orders', 1001); t.alias = [...(t.alias || []), nid]; const extra = mergeInto(t, items, { ref: 'website order #' + nid, name, addr, note: str(b.note, 300), zone }); if (extra.length) { moveStock(extra, -1, 'Order #' + t.id + ' (merged)', 'Website'); const mm = b.meta && typeof b.meta === 'object' ? b.meta : {}; cvPlaced({ ...t, id: nid, tid: t.id, items: extra, disc: 0, ip: ipOf(req), meta: { ...(t.meta || {}), fbp: str(mm.fbp, 80), fbc: str(mm.fbc, 200), ttp: str(mm.ttp, 100), ttclid: str(mm.ttclid, 200), ga: str(mm.ga, 60), gclid: str(mm.gclid, 200), ua: str(req.headers['user-agent'], 200), entry: str(mm.entry, 300) } }, 'web'); }
        incDone(phone, (b.meta || {}).did); kset('incRev', (kget('incRev', 0) || 0) + 1); visLinkOrder({ id: t.id, phone, did: str((b.meta || {}).did, 64), meta: { sid: str((b.meta || {}).sid, 40) } }); { const g = get('orders', t.id); if (g && !g.cn) { g.ak = crypto.randomBytes(12).toString('hex'); g.akAt = Date.now(); put('orders', g); return send(res, 200, { id: nid, aid: g.id, ak: g.ak, total: Math.max(0, sub + ship - disc), merged: 1, added: extra.length }); } } return send(res, 200, { id: nid, total: Math.max(0, sub + ship - disc), merged: 1, added: extra.length }); } }
    const o = { id: nextId('orders', 1001), date: bdNow(), name, phone, addr, zone, pay, paid: 0, note: str(b.note, 300), snote: str(b.note, 350), items, ship, disc, coupon: disc ? str(b.coupon, 30).toUpperCase() : '', status: 'Pending', list: 'web', meta: (() => { const m = b.meta && typeof b.meta === 'object' ? b.meta : {}; const ua = String(req.headers['user-agent'] || ''); return { ref: str(m.ref, 300), entry: str(m.entry, 300), us: str(m.us, 60), um: str(m.um, 60), uc: str(m.uc, 100), ut: str(m.ut, 100), uct: str(m.uct, 100), mk: /^[0-9a-z]{4,16}$/.test(String(m.mk || '')) ? String(m.mk) : '', fbp: str(m.fbp, 80), fbc: str(m.fbc, 200), ttclid: str(m.ttclid, 200), ttp: str(m.ttp, 100), ga: str(m.ga, 60), gclid: str(m.gclid, 200), gbraid: str(m.gbraid, 200), wbraid: str(m.wbraid, 200), did: str(m.did, 64), sid: str(m.sid, 40), dev: /Mobi|Android|iPhone/i.test(ua) ? 'Mobile' : /iPad|Tablet/i.test(ua) ? 'Tablet' : 'Desktop', ua: str(ua, 200) }; })(), ip: ipOf(req), did: str((b.meta || {}).did, 64), src: 'Website', camp: str(b.utm, 100), staff: 0, cn: '', notes: [], log: [bdNow() + ' Order placed on website', ...(phBad ? [bdNow() + ' ⚠ Phone number looks wrong — check it before confirming'] : []), ...(cx.email ? [bdNow() + ' Customer email: ' + cx.email] : [])], ...Object.fromEntries(Object.entries(cx).filter(([, v]) => v)), ...(pay === 'cod' ? { ak: crypto.randomBytes(12).toString('hex'), akAt: Date.now() } : {}) };
    put('orders', o); moveStock(items, -1, 'Order #' + o.id, 'Website'); visLinkOrder(o); mktFire('o', o.id, '_new'); cvPlaced(o, 'web');
    if (o.coupon) { const c = all('coupons').find(x => x.code === o.coupon); if (c) { c.used++; put('coupons', c); } }
    incDone(phone, (b.meta || {}).did);
    if (pay === 'ssl') { try { return send(res, 200, { id: o.id, total: orderTotal(o), gateway: await sslInit(o, originOf(req)) }); } catch (e) { o.pay = 'cod'; o.log.push(bdNow() + ' Online payment failed to start — switched to COD (SSLCommerz: ' + str(e.why || e.message || 'no answer', 200) + ')'); put('orders', o); return send(res, 200, { id: o.id, total: orderTotal(o), warn: e.message }); } }
    { const fc = fxCfg(); if (fxReady(fc) && fc.auto) fxCheck(o.phone).catch(() => {}); }
    return send(res, 200, { id: o.id, total: orderTotal(o), ...(o.ak ? { ak: o.ak } : {}) });
  }
  if (p === '/api/orders/addon' && m === 'POST') {
    if (limited('addon:' + ipOf(req), 30)) return send(res, 429, { error: 'Too many requests. Please wait a minute.' });
    const b = await body(req).catch(() => ({})); const c = upsCfg(); if (!c.on) return send(res, 400, { error: 'This offer is not available right now.' });
    const o = get('orders', +b.id); if (!o || !o.ak || typeof b.ak !== 'string' || b.ak.length !== o.ak.length || !crypto.timingSafeEqual(Buffer.from(b.ak), Buffer.from(o.ak))) return send(res, 403, { error: 'This offer is not available for this order.' });
    if (Date.now() - (o.akAt || 0) > c.mins * 60e3) return send(res, 410, { error: 'Sorry, the offer time is over.' });
    if (o.status !== 'Pending' || o.cn || o.pay !== 'cod') return send(res, 409, { error: 'Your order is already being processed — please call us to add an item.' });
    if ((o.ups || []).length >= c.max) return send(res, 409, { error: 'You can add up to ' + c.max + ' items with this offer.' });
    let it; try { it = priceItems([{ pid: +b.pid, v: str(b.v, 60), qty: 1 }])[0]; } catch (e) { return send(res, 400, { error: e.message }); }
    const pr = get('products', it.pid); if (!pr || pr.pub === 0) return send(res, 400, { error: 'This product is not available.' });
    const v = pr.vars.find(x => x.n === it.v); if (!v || (v.stock != null && v.stock < 1 && !v.back)) return send(res, 409, { error: `${it.name} (${it.v}) is out of stock.` });
    const d = upsDisc(c, it.price); const line = { ...it, was: it.price, price: it.price - d, up: 1 };
    o.items.push(line); o.ups = [...(o.ups || []), { pid: it.pid, v: it.v, name: it.name, price: line.price, disc: d, at: bdNow() }];
    o.tags = [...new Set([...(o.tags || []), 'Added after order'])]; o.log.push(bdNow() + ' 🎁 Customer added ' + it.name + ' (' + it.v + ') on the thank-you page — ' + line.price + ' Tk' + (d ? ' (' + d + ' Tk off)' : '') + ', no extra delivery charge');
    put('orders', o); moveStock([line], -1, 'Order #' + o.id + ' (added after order)', 'Website');
    return send(res, 200, { ok: 1, item: { pid: line.pid, name: line.name, v: line.v, img: line.img, qty: 1, price: line.price, was: line.was }, total: orderTotal(o), left: Math.max(0, c.mins * 60e3 - (Date.now() - o.akAt)) });
  }
  if (p === '/api/incomplete' && m === 'POST') {
    if (limited('inc:' + ipOf(req), 90)) return send(res, 429, { error: 'Too many requests. Please wait a few minutes.' });
    const b = await body(req); const phone = str(b.phone, 11); if (!phoneOk(phone)) return send(res, 400, { error: 'phone' });
    { const G = gguard(); if ((kget('blocked', []) || []).includes(phone)) return send(res, 200, { ok: 1 }); if (G.incDays > 0 && all('orders').some(o => o.phone === phone && gAgeMin(o.date) < G.incDays * 1440)) return send(res, 200, { ok: 1, skip: 1 }); }
    const ex = incFind(phone, ((b.meta && typeof b.meta === 'object') ? b.meta : {}).did); const items = (Array.isArray(b.items) ? b.items : []).slice(0, 10).map(i => ({ pid: +i.pid, v: str(i.v, 30), qty: Math.max(1, Math.min(20, num(i.qty))) }));
    const mt = b.meta && typeof b.meta === 'object' ? b.meta : {}; const ua = String(req.headers['user-agent'] || '');
    kset('incRev', (kget('incRev', 0) || 0) + 1); put('incomplete', { ...(ex || { id: nextId('incomplete'), st: 'New', first: bdNow() }), date: bdNow(), phone, name: str(b.name, 80), addr: str(b.addr, 300), items, ip: ipOf(req), did: str(mt.did, 64), meta: { ref: str(mt.ref, 300), entry: str(mt.entry, 300), us: str(mt.us, 60), um: str(mt.um, 60), uc: str(mt.uc, 100), ut: str(mt.ut, 100), uct: str(mt.uct, 100), fbp: str(mt.fbp, 80), fbc: str(mt.fbc, 200), dev: /Mobi|Android|iPhone/i.test(ua) ? 'Mobile' : 'Desktop' } }); return send(res, 200, { ok: 1 });
  }
  if (p === '/api/reviews' && m === 'POST') {
    if (limited('review:' + ipOf(req), 8)) return send(res, 429, { error: 'Too many reviews from this device. Please try again later.' });
    const b = await body(req, 9e6); const pid = +b.pid, name = str(b.name, 60), text = str(b.text, 1000), r = Math.max(1, Math.min(5, Math.round(num(b.rating)))), phone = str(b.phone, 11);
    if (!get('products', pid) || !name || text.length < 3) return send(res, 400, { error: 'Please add your name and review.' });
    const photos = [];
    for (const d of (Array.isArray(b.photos) ? b.photos : []).slice(0, 3)) {
      const mm = String(d || '').match(/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/); if (!mm) continue;
      const buf = Buffer.from(mm[2], 'base64'); if (buf.length > 2.5e6 || buf.length < 100) continue;
      const magic = buf.slice(0, 12).toString('hex'); const okType = magic.startsWith('ffd8ff') || magic.startsWith('89504e47') || (magic.startsWith('52494646') && buf.slice(8, 12).toString() === 'WEBP'); if (!okType) continue;
      const ext = mm[1] === 'jpeg' ? 'jpg' : mm[1]; const fn = 'r' + Date.now().toString(36) + crypto.randomBytes(4).toString('hex') + '.' + ext;
      fs.mkdirSync(path.join(DATA_DIR, 'uploads'), { recursive: true }); fs.writeFileSync(path.join(DATA_DIR, 'uploads', fn), buf); photos.push('/uploads/' + fn);
    }
    const v = phoneOk(phone) && all('orders').some(o => o.phone === phone && o.status === 'Delivered') ? 1 : 0;
    put('reviews', { id: nextId('reviews'), pid, name, phone, r, t: text, photos, ok: 0, v, date: bdToday() }); return send(res, 200, { ok: 1 });
  }
  if (p === '/api/coupon' && m === 'GET') { if (limited('cpn:' + ipOf(req), 40)) return send(res, 429, { error: 'Too many tries. Please wait a few minutes.' }); const r = couponCheck(q.get('code'), num(q.get('sub')), num(q.get('ship')), str(q.get('phone'), 11)); return r.disc ? send(res, 200, { disc: r.disc }) : send(res, 400, { error: r.error || 'This coupon code is not valid.' }); }
  if (p === '/api/blog' && m === 'GET') return send(res, 200, { posts: postsPub().map(postCard) }, { 'cache-control': 'public, max-age=60' });
    if (p.startsWith('/api/blog/') && m === 'GET') { const x = postBy(p.slice(10).toLowerCase()); if (!x) return send(res, 404, { error: 'This post was not found.' }); return send(res, 200, { post: postFull(x), more: postsPub().filter(y => y.id !== x.id).slice(0, 3).map(postCard) }, { 'cache-control': 'public, max-age=60' }); }
    if (p === '/api/track' && m === 'GET') {
    if (limited('track:' + ipOf(req), 30)) return send(res, 429, { error: 'Too many searches. Please wait a few minutes.' });
    const phone = str(q.get('phone'), 11); if (!phoneOk(phone)) return send(res, 400, { error: 'Please enter a valid 11-digit phone number (01XXXXXXXXX).' });
    const list = all('orders').filter(o => o.phone === phone).reverse().slice(0, 20).map(o => ({ id: o.id, date: o.date, status: o.status, cn: o.cn, track: o.track || '', total: orderTotal(o), paid: o.paid ? 1 : 0, items: o.items.map(i => ({ name: i.name, v: i.v, qty: i.qty, img: i.img || '' })) }));
    if (!list.length) return send(res, 404, { error: 'No orders found for this phone number.' }); return send(res, 200, { orders: list });
  }
  if (/^\/api\/ssl\/(success|fail|cancel|ipn)$/.test(p)) {
    const kind = p.split('/').pop(); const b = await body(req).catch(() => ({})); let o = null; try { o = await sslFinish(b); } catch (e) { console.error('ssl', e.message); }
    if (kind === 'ipn') return send(res, 200, { ok: 1 });
    res.writeHead(303, { location: '/?order=' + (o ? o.id : '') + '&pay=' + (o && o.paid ? 'paid' : kind === 'success' ? 'fail' : kind) }); return res.end();
  }
  const cwh = p.match(/^\/api\/courier\/(?:m\/(\d+)|([a-z]+))\/webhook\/?$/) || (p === '/api/steadfast/webhook' ? [p, null, 'steadfast'] : null);
  if (cwh && (m === 'POST' || m === 'GET') && (cwh[1] || CR[cwh[2]])) {
    const tok = String((req.headers.authorization || '').replace(/^Bearer\s+/i, '') || req.headers['x-pathao-signature'] || req.headers['x-api-key'] || req.headers['x-webhook-token'] || q.get('token') || '');
    const slug = cwh[2] || ''; const L = dmAll().list; const ok = x => !!tok && (x.sfTok ? tok === x.sfTok : tok === x.webhook);
    const mt = cwh[1] ? L.find(x => x.id === +cwh[1]) : (L.find(x => x.slug === slug && ok(x)) || null);
    const extra = (mt ? mt.slug : slug) === 'pathao' ? { 'X-Pathao-Merchant-Webhook-Integration-Secret': 'f3992ecc-59da-4cbe-a049-a13da2018d51' } : {};
    if (!mt || !ok(mt)) return send(res, 401, { error: 'unauthorized' });
    if (m === 'GET') return send(res, 200, { ok: 1, courier: mt.name }, extra);
    const b = await body(req); dmHook(mt, b);
    return send(res, mt.slug === 'pathao' ? 202 : 200, { status: 'success' }, extra); }
  /* ----- auth ----- */
  if (p === '/api/setup' && m === 'GET') return send(res, 200, { needed: !!SETUP_CODE });
  if (p === '/api/setup' && m === 'POST') {
    if (!SETUP_CODE) return send(res, 400, { error: 'Already set up.' }); if (limited(ipOf(req))) return send(res, 429, { error: 'Too many tries. Wait 15 minutes.' });
    const b = await body(req); if (str(b.code, 20).toUpperCase() !== SETUP_CODE) return send(res, 403, { error: 'Wrong setup code.' });
    const email = str(b.email, 120).toLowerCase(), pw = String(b.password || ''); if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || pw.length < 8) return send(res, 400, { error: 'Enter a valid email and a password of at least 8 characters.' });
    const r = db.prepare('INSERT INTO users(email,name,role,hash) VALUES(?,?,?,?)').run(email, str(b.name, 60) || 'Owner', 'admin', hashPw(pw));
    SETUP_CODE = null; try { fs.unlinkSync(path.join(DATA_DIR, 'shop-setup-code.txt')); } catch (e) {}
    newSession(res, req, Number(r.lastInsertRowid)); logAct(str(b.name, 60) || 'Owner', 'Created the admin account'); return send(res, 200, { ok: 1 });
  }
  if (p === '/api/login' && m === 'POST') {
    if (limited(ipOf(req))) return send(res, 429, { error: 'Too many tries. Wait 15 minutes.' });
    const b = await body(req); const u = db.prepare('SELECT * FROM users WHERE email=?').get(str(b.email, 120).toLowerCase());
    if (!u || !u.active || !checkPw(String(b.password || ''), u.hash)) return send(res, 401, { error: 'Wrong email or password.' });
    const tf = tfaGet(); let how = '';
    if (tf.on && u.id === founderId()) { const dt = cookies(req).rtd; const tr = (tf.trusted || []).filter(x => x.exp > Date.now());
      if (dt && tr.some(x => x.h === sha2(dt))) how = 'device';
      else { if (!b.code) return send(res, 200, { tfa: 1 }); how = tfaCheck(b.code); if (!how) return send(res, 401, { error: 'Wrong code. Open Google Authenticator and type the 6-digit code for REENLO.', tfa: 1 }); }
      if (how !== 'device' && b.remember) { const tok = crypto.randomBytes(32).toString('hex'); const t2 = tfaGet(); t2.trusted = [...(t2.trusted || []).filter(x => x.exp > Date.now()), { h: sha2(tok), exp: Date.now() + 30 * 864e5, at: bdNow(), ua: String(req.headers['user-agent'] || '').slice(0, 120) }].slice(-10); kset('tfa', t2);
        const secure = (req.headers['x-forwarded-proto'] || '').includes('https') ? '; Secure' : ''; res.setHeader('Set-Cookie', [`rtd=${tok}; HttpOnly; Path=/api/login; SameSite=Strict; Max-Age=${30 * 86400}${secure}`]); }
      tfaLog(req, how); }
    const prevCk = res.getHeader('Set-Cookie'); newSession(res, req, u.id); if (prevCk) res.setHeader('Set-Cookie', [].concat(prevCk, res.getHeader('Set-Cookie'))); logAct(u.name, 'Logged in' + (how ? ' (2-step: ' + how + ')' : '')); return send(res, 200, { ok: 1 });
  }
  if (p === '/api/logout' && m === 'POST') { const t = cookies(req).rs; if (t) db.prepare('DELETE FROM sessions WHERE token=?').run(t); return send(res, 200, { ok: 1 }, { 'Set-Cookie': 'rs=; Path=/; Max-Age=0' }); }
  /* ----- admin ----- */
  if (!p.startsWith('/api/admin/')) return send(res, 404, { error: 'Not found' });
  const u = userOf(req); if (!u) return send(res, 401, { error: 'Please log in.' });
  const need = area => { if (!can(u, area)) { send(res, 403, { error: 'Your role cannot do this.' }); return false; } return true; };
  const PLBL = {}; PERM_DEF.forEach(g => g[2].forEach(([k, l]) => { PLBL[k] = l; }));
  const deny = k => { if (has(u, k)) return false; send(res, 403, { error: 'You do not have permission: ' + (PLBL[k] || k) + '. Ask the admin.' }); return true; };
  const stDeny = (from, to) => { if (stAllowed(u, from, to)) return false; send(res, 403, { error: 'You do not have permission to move an order to ' + to + '. Ask the admin.' }); return true; };
  const who = u.name || u.email; const parts = p.slice(11).split('/'); const b = m === 'POST' ? await body(req, parts[0] === 'upload' || (parts[0] === 'hr' && parts[1] === 'in') ? 12e6 : 1e6) : {};
  try { if (parts[0] !== 'pulse' || b.a) hrTouch(u); } catch (e) { }
  if (m === 'POST' && hrGateBlocks(u, parts[0])) return send(res, 423, { error: 'Please check in first (HR → My Attendance).', hr: 'checkin' });

  if (parts[0] === 'pulse') { const o = db.prepare("SELECT COUNT(*) n, COALESCE(MAX(id),0) mx FROM docs WHERE col='orders'").get(); const i = db.prepare("SELECT COUNT(*) n, COALESCE(MAX(json_extract(data,'$.date')),'') d FROM docs WHERE col='incomplete' AND json_extract(data,'$.st')='New'").get();
    const lm = kget('lastMerge', null); const cu = db.prepare("SELECT COUNT(*) n FROM docs WHERE col='chats' AND json_extract(data,'$.unread')>0").get().n; const hal = u.role === 'admin' ? ((kget('hralerts', []) || []).slice(-1)[0] || null) : null; const hm = hrMe(u); return send(res, 200, { hal, hg: hm ? (hm.gate ? 1 : 0) : 0, c: (kget('chatRev', 0) || 0), cu, o: o.n + ':' + o.mx + ':' + (kget('ordRev', 0) || 0), lm, i: i.n + ':' + i.d + ':' + (kget('incRev', 0) || 0) }); }
  if (parts[0] === 'data') {
    const showCost = has(u, 'd.cost') || has(u, 'a.prodedit'), fullPh = has(u, 'd.phone'); const strip = o => { let x = showCost ? o : { ...o, items: o.items.map(({ cost, ...i }) => i) }; if (!fullPh) x = { ...x, phone: maskPhone(x.phone) }; return x; };
    const sf = (() => { const m = dmSf(); return m ? { key: m.cred.key || '', secret: m.cred.secret || '', webhook: m.webhook } : {}; })(), ssl = kget('ssl');
    const areas = u.role === 'admin' ? '*' : [...new Set([...u.P].map(k => PERM_AREA[k]))]; const fid = founderId();
    if (OREV.dirty) { OREV.dirty = 0; orevReset(); }
    const oep = OREV.ep + '.' + (showCost ? 1 : 0) + (fullPh ? 1 : 0), since = Number(q.get('since')), oRev = OREV.n;
    const ordersOut = () => { if (!can(u, 'orders')) return { orders: [] };
      if (q.get('ep') === oep && Number.isInteger(since) && since >= 0 && since <= oRev) {
        const ids = []; for (const [id, r] of OREV.m) if (r > since) ids.push(id);
        const gone = ids.filter(id => OREV.gone.has(id)), live = ids.filter(id => !OREV.gone.has(id)).map(id => { const r = db.prepare("SELECT data FROM docs WHERE col='orders' AND id=?").get(id); return r ? J(r.data) : null; }).filter(Boolean);
        /* orders of the same customers come along, so their Repeat tags stay right */
        const phones = [...new Set(live.map(o => String(o.phone || '')).filter(Boolean))]; const seen = new Set(live.map(o => o.id)); const grp = [...live];
        for (let i = 0; i < phones.length; i += 400) { const ch = phones.slice(i, i + 400); for (const r of db.prepare(`SELECT data FROM docs WHERE col='orders' AND json_extract(data,'$.phone') IN (${ch.map(() => '?').join(',')})`).all(...ch)) { const o = J(r.data); if (o && !seen.has(o.id)) { seen.add(o.id); grp.push(o); } } }
        const R = repIdx(grp); return { odelta: 1, ogone: gone, orders: grp.sort((a, b) => a.id - b.id).map(o => { const x = strip(o); return R[o.id] ? { ...x, rep: R[o.id][0], repo: R[o.id][1] } : x; }) };
      }
      const R = repIdx(); return { odelta: 0, orders: all('orders').map(o => { const x = strip(o); return R[o.id] ? { ...x, rep: R[o.id][0], repo: R[o.id][1] } : x; }) }; };
    return send(res, 200, { orev: oRev, oep, ...ordersOut(), hr: hrMe(u), me: { id: u.id, email: u.email, name: u.name, role: u.role, dept: u.dept || '', founder: u.id === fid ? 1 : 0 }, tfa: u.id === fid ? (() => { const t = tfaGet(); return { on: t.on ? 1 : 0, codes: (t.codes || []).length, trusted: (t.trusted || []).filter(x => x.exp > Date.now()).map(x => ({ at: x.at, ua: x.ua })), log: kget('tfa_log', []) || [] }; })() : null, perms: areas, pk: u.role === 'admin' ? '*' : [...u.P], permDef: PERM_DEF, permPresets: PERM_PRESETS, incomplete: can(u, 'orders') ? all('incomplete').map(i => fullPh ? i : { ...i, phone: maskPhone(i.phone) }) : [],
      products: all('products').map(x => showCost ? x : productPublic(x)), reviews: all('reviews'), coupons: all('coupons'), expenses: can(u, 'finance') ? all('expenses') : [], finStart: fcfg().start, adDaily: can(u, 'finance') || can(u, 'marketing') ? allAdDaily('2000-01-01', '2999-12-31') : [], metaAccs: can(u, 'marketing') ? macc().map(a => ({ id: a.id, name: a.name, active: a.active, rate: a.rate })) : [], ttAccs: can(u, 'marketing') ? tacc().map(a => ({ id: a.id, name: a.name, active: a.active, rate: a.rate })) : [], gAccs: can(u, 'marketing') ? gacc().map(a => ({ id: a.id, name: a.name, active: a.active, rate: a.rate })) : [],
      adIdx: can(u, 'orders') || can(u, 'marketing') ? (() => { try { return adIdx(); } catch (e) { return null; } })() : null, stocklog: all('stocklog').slice(-200), activity: u.role === 'admin' ? all('activity').slice(-150).reverse() : [], users: u.role === 'admin' ? db.prepare('SELECT id,email,name,role,active,perms,dept,gone FROM users').all().filter(x => !x.gone).map(x => ({ ...x, founder: x.id === fid ? 1 : 0, pk: x.role === 'admin' ? '*' : [...permsOf(x)], perms: undefined })) : [],
      settings: { ...settingsPublic(), landingsAll: landings(), seoAll: seoCfg(), comm: kget('comm', { on: 0, mode: 'fixed', amt: 20, pct: 2, ret: 1, target: 0, bonus: 0, per: {} }), ppcfg: kget('ppcfg', { lim: 200 }), thanksRaw: { ...THX_DEF, ...(kget('thanks', {}) || {}) }, payRaw: kget('pay'), rate: kget('rate'), rules: kget('rules'), blocked: kget('blocked', []), blockedIp: kget('blockedIp', []) || [],
        favs: kget('favs', []) || [], fraudApi: (() => { const c = fxCfg(); return fxReady(c) ? 1 : 0; })(), fchatAll: kget('fchat', {}) || {}, couriersOn: dmAll().list.filter(x => x.on).map(x => ({ id: x.id, slug: x.slug, name: x.name, def: x.pref ? 1 : 0, api: x.slug === 'steadfast' ? 1 : 0 })), crAlerts: can(u, 'orders') ? dmAlerts() : [], steadfast: u.role === 'admin' ? { key: sf.key ? '••••' + sf.key.slice(-4) : '', secret: sf.secret ? '••••' : '', webhook: sf.webhook } : {},
        ssl: u.role === 'admin' ? { store_id: ssl.store_id, store_pass: ssl.store_pass ? '••••' : '', live: ssl.live } : {} } });
  }
  if (parts[0] === 'orders') {
    if (!need('orders')) return;
    if (parts[1] === 'new' && deny('neworder')) return;
    if (parts[1] === 'new') { if (!has(u, 'a.price') && Array.isArray(b.items)) { b.items = b.items.filter(i => !i.custom).map(i => ({ ...i, price: null })); b.disc = 0; delete b.ship; } let items; try { items = priceItems(b.items, true); } catch (e) { return send(res, 400, { error: e.message }); } if (!phoneOk(str(b.phone, 11))) return send(res, 400, { error: 'Invalid phone number.' });
      if (!str(b.name, 80)) return send(res, 400, { error: 'Please enter the customer name.' }); if (str(b.addr, 300).length < 4) return send(res, 400, { error: 'Please enter the address.' });
      const sh = kget('ship'), zone = b.zone === 'out' ? 'out' : 'in'; const inc = b.incId ? get('incomplete', b.incId) : null; if (!inc && !str(b.src, 30).trim()) return send(res, 400, { error: 'Select the order source first.' });
      const ship = b.ship !== undefined && b.ship !== '' ? Math.max(0, Math.round(num(b.ship))) : items.some(i => i.free) ? 0 : zone === 'in' ? sh.in : sh.out;
      const o = { id: nextId('orders', 1001), date: bdNow(), name: str(b.name, 80), phone: str(b.phone, 11), addr: str(b.addr, 300), zone, pay: 'cod', paid: 0, note: str(b.note, 300), snote: str(b.snote, 350), items, ship, disc: Math.max(0, num(b.disc)), adv: Math.max(0, num(b.adv)), cour: str(b.cour, 30) || 'Steadfast', pre: b.otype === 'pre' || b.pre ? 1 : 0, cross: b.cross ? 1 : 0, email: str(b.email, 120), ref: str(b.ref, 300), tran: str(b.tran, 60), pm: str(b.pm, 30), tags: Array.isArray(b.tags) ? b.tags.map(t => str(t, 24)).filter(Boolean).slice(0, 8) : [],
        status: b.otype === 'manual' ? 'Pending' : 'Confirmed', list: b.otype === 'manual' ? 'web' : 'main', src: inc ? 'Incomplete' : str(b.src, 30).trim(), camp: '', staff: u.id, cn: '', notes: str(b.inote, 300) ? [bdNow() + ' ' + who + ': ' + str(b.inote, 300)] : [], log: [bdNow() + (inc ? ' Created from incomplete checkout by ' : ' Manual order by ') + who] };
      { const dm = dmByName(o.cour); if (dm && !dm.pref) o.dm = dm.id; }
      { const er = exSet(o, b, who); if (er) return send(res, 400, { error: er }); if (o.ex) o.log.push(bdNow() + ' 🔁 Exchange for order #' + o.ex.of + ' — ' + o.ex.why); }
      put('orders', o); moveStock(items, -1, 'Order #' + o.id, who); if (inc) { inc.st = 'Converted'; inc.order = o.id; put('incomplete', inc); } logAct(who, (inc ? 'Recovered incomplete → #' : 'Created manual order #') + o.id); return send(res, 200, o); }
    if (parts[1] === 'bulk') { const ids = (b.ids || []).map(Number); if (ids.length > 1 && deny('a.bulk')) return; if (b.status) for (const id of ids) { const o = get('orders', id); if (o && o.status !== b.status && stDeny(o.status, b.status)) return; } let n = 0; for (const id of ids) { const o = get('orders', id); if (!o) continue;
        if (b.status && o.status !== b.status) { setStatus(o, b.status, who); n++; } if (b.pre !== undefined && !!o.pre !== !!b.pre) { o.pre = b.pre ? 1 : 0; o.log.push(bdNow() + (o.pre ? ' Marked as preorder' : ' Removed from preorder') + ' (' + who + ')'); n++; } if (b.staff !== undefined) { o.staff = +b.staff; o.log.push(bdNow() + ' Assigned by ' + who); } if (b.tag) { o.tags = [...new Set([...(o.tags || []), str(b.tag, 24)])].slice(0, 8); } if (b.printed) { o.printed = 1; o.log.push(bdNow() + ' Invoice printed by ' + who); } put('orders', o); }
      logAct(who, 'Bulk update of ' + ids.length + ' orders'); return send(res, 200, { ok: n }); }
    if (parts[1] === 'scanship' && deny('a.scan')) return;
    if (parts[1] === 'scanship') { const code = str(b.code, 80).trim(); if (!code) return send(res, 400, { error: 'Empty code.' }); const lc = code.toLowerCase(); const num = lc.replace(/^(rn|r|#)/, '');
      const o = all('orders').find(x => (x.cn && String(x.cn).toLowerCase() === lc) || (x.track && String(x.track).toLowerCase() === lc)) || (/^\d{1,9}$/.test(num) ? get('orders', +num) : null);
      if (!o) return send(res, 200, { ok: 0, code, err: 'No order found for this code' }); const info = { id: o.id, name: o.name, phone: o.phone, cn: o.cn || '', status: o.status };
      if (o.status === 'Shipped') return send(res, 200, { ok: 0, ...info, err: 'Already shipped' }); if (o.status !== 'Packed') return send(res, 200, { ok: 0, ...info, err: 'Not in RTS (status: ' + o.status + ')' }); if (!o.cn) return send(res, 200, { ok: 0, ...info, err: 'Not uploaded to a courier yet' });
      setStatus(o, 'Shipped', who); o.log.push(bdNow() + ' Scanned to ship (' + who + ')'); o.shipScanAt = bdNow(); put('orders', o); return send(res, 200, { ok: 1, ...info, status: 'Shipped' }); }
    if (parts[1] === 'parcel' && deny('a.parcel')) return;
    if (parts[1] === 'parcel') { const o = get('orders', +b.id); if (!o) return send(res, 404, { error: 'Order not found.' }); const cn = str(b.cn, 40).replace(/[^\w-]/g, ''); if (b.cn && !cn) return send(res, 400, { error: 'Please enter a valid parcel ID.' });
      const prev = o.cn; o.cn = cn; o.track = cn ? str(b.track, 60).replace(/[^\w-]/g, '') : ''; o.tlink = ''; if (cn && b.cour) { o.cour = str(b.cour, 40); const dm = dmByName(o.cour); if (dm) o.dm = dm.id; } if (cn && !o.sentAt) o.sentAt = bdNow();
      o.log.push(bdNow() + (cn ? ' Parcel ID set to ' + cn + (o.cour ? ' (' + o.cour + ')' : '') : ' Parcel ID ' + prev + ' removed') + ' (' + who + ')'); put('orders', o); logAct(who, 'Order #' + o.id + (cn ? ' parcel ID ' + cn : ' parcel ID removed')); return send(res, 200, o); }
    if (parts[1] === 'sfreturn') { if (deny('a.return')) return; const o = get('orders', +b.id); if (!o || !o.cn) return send(res, 400, { error: 'This order has no Steadfast parcel.' }); const dm = (o.dm && dmGet(o.dm)) || dmByName(o.cour) || dmSf(); if (!dm || dm.slug !== 'steadfast') return send(res, 400, { error: 'Return requests can be sent only for Steadfast parcels.' });
      try { const j = await sfCall('POST', '/create_return_request', { consignment_id: o.cn, reason: str(b.reason, 200) || 'Customer return' }, dm); o.rreq = { id: String((j.data || j).id || ''), at: bdNow(), st: String((j.data || j).status || 'pending') }; o.log.push(bdNow() + ' Return request sent to ' + dm.name + (o.rreq.id ? ' #' + o.rreq.id : '') + ' (' + who + ')'); put('orders', o); logAct(who, 'Order #' + o.id + ' return request sent to ' + dm.name); return send(res, 200, o); }
      catch (e) { return send(res, 400, { error: e.message }); } }
    if (parts[1] === 'steadfast' && deny('a.upload')) return;
    if (parts[1] === 'steadfast') { const ids = (b.ids || []).map(Number); const done = [], fail = [];
      for (const id of ids) { const o = get('orders', id); if (!o) continue; try { await sfSend(o, who); done.push(id); } catch (e) { fail.push('#' + id + ': ' + e.message); if (/Settings/.test(e.message)) break; } }
      if (done.length) logAct(who, 'Sent ' + done.length + ' orders to Steadfast'); return send(res, 200, { done, fail }); }
    if (parts[1] === 'sync') { let n = 0; const errs = []; for (const o of all('orders').filter(x => x.cn && ['Shipped', 'On Hold'].includes(x.status)).slice(0, 60)) {
        const dm = (o.dm && dmGet(o.dm)) || dmByName(o.cour) || dmSf(); if (!dm || dm.slug !== 'steadfast') continue; try { const j = await sfCall('GET', '/status_by_cid/' + o.cn, null, dm); n += sfApply(o, String(j.delivery_status || ''), 'sync'); } catch (e) { errs.push(dm.name + ': ' + e.message); } }
      return send(res, 200, { updated: n, error: errs[0] }); }
    const o = get('orders', parts[1]); if (!o) return send(res, 404, { error: 'Order not found' });
    if (b.status && b.status !== o.status && stDeny(o.status, b.status)) return;
    const edits = ['name', 'addr', 'phone', 'zone', 'items', 'cour', 'src', 'email', 'ref', 'tran', 'pm', 'cross'].some(k => b[k] !== undefined); if (edits && deny('a.edit')) return;
    if (['disc', 'adv'].some(k => b[k] !== undefined) || (b.ship !== undefined && b.ship !== '')) { if (deny('a.price')) return; }
    if (Array.isArray(b.items) && !has(u, 'a.price')) b.items = b.items.map(i => { const old = o.items.find(x => x.pid === i.pid && x.v === i.v && (!i.custom || x.custom)); return i.custom ? (old ? { ...i, price: old.price } : null) : { ...i, price: old ? old.price : null }; }).filter(Boolean);
    if (b.phone !== undefined && String(b.phone).includes('*')) delete b.phone;
    if (b.status && b.status !== o.status) setStatus(o, b.status, who);
    if (b.staff !== undefined) { o.staff = +b.staff; o.log.push(bdNow() + ' Assigned by ' + who); }
    if (['talked', 'noans', 'busy', 'off'].includes(b.call)) { o.calls = o.calls || []; o.calls.push({ at: bdNow(), by: who, r: b.call }); o.log.push(bdNow() + ' Call: ' + ({ talked: 'talked', noans: 'no answer', busy: 'busy', off: 'phone off' })[b.call] + ' (' + who + ')'); }
    if (Array.isArray(b.tags)) o.tags = [...new Set(b.tags.map(t => str(t, 24)).filter(Boolean))].slice(0, 8);
    if (b.lock) { o.lock = { by: who, uid: u.id, at: Date.now() }; put('orders', o); return send(res, 200, o); }
    if (b.note) { o.notes = Array.isArray(o.notes) ? o.notes : []; o.notes.push(bdNow() + ' ' + who + ': ' + str(b.note, 300)); }
    for (const k of ['name', 'addr']) if (b[k] !== undefined) o[k] = str(b[k], 300);
    if (b.phone !== undefined && phoneOk(str(b.phone, 11))) o.phone = str(b.phone, 11);
    if (b.zone) { o.zone = b.zone === 'out' ? 'out' : 'in'; o.ship = o.items.some(i => i.free) ? 0 : kget('ship')[o.zone]; }
    if (Array.isArray(b.items)) { let items; try { items = b.items.length ? priceItems(b.items, true) : []; } catch (e) { return send(res, 400, { error: e.message }); }
      if (!items.length) return send(res, 400, { error: 'An order needs at least one item.' }); const keep = !['Cancelled', 'Returned'].includes(o.status);
      if (keep) moveStock(o.items, +1, 'Edit #' + o.id, who); const sub0 = (o.items || []).reduce((a, c) => a + num(c.price) * num(c.qty), 0); o.items = items; if (keep) moveStock(o.items, -1, 'Edit #' + o.id, who); const dUp = items.reduce((a, c) => a + num(c.price) * num(c.qty), 0) - sub0; if (dUp > 0) { o.ups = Array.isArray(o.ups) ? o.ups : []; o.ups.push({ at: bdNow(), by: who, d: Math.round(dUp) }); } o.log.push(bdNow() + ' Items edited by ' + who + (dUp > 0 ? ' (+৳' + Math.round(dUp) + ')' : '')); }
    if (b.disc !== undefined) o.disc = Math.max(0, num(b.disc));
    if (b.adv !== undefined) o.adv = Math.max(0, num(b.adv));
    if (b.ship !== undefined && b.ship !== '') o.ship = Math.max(0, Math.round(num(b.ship)));
    for (const k of ['cour', 'src']) if (b[k] !== undefined) o[k] = str(b[k], 40) || o[k];
    if (b.cour !== undefined && !o.cn) { const dm = dmByName(o.cour); o.dm = dm ? dm.id : undefined; }
    if (b.creason) { o.creason = str(b.creason, 60); o.cnote = str(b.cnote, 300); o.log.push(bdNow() + ' Cancel reason: ' + o.creason + (o.cnote ? ' — ' + o.cnote : '') + ' (' + who + ')'); }
    if (b.snote !== undefined) o.snote = str(b.snote, 350);
    { const er = exSet(o, b, who); if (er) return send(res, 400, { error: er }); }
    if (b.exrcv && o.ex && !o.ex.rcv) { o.ex.rcv = bdNow(); o.ex.good = b.exrcv.good ? 1 : 0; o.ex.rby = who; if (o.ex.good) moveStock(o.ex.back, +1, 'Exchange return #' + o.id, who); o.log.push(bdNow() + ' 🔁 Old item received from the customer — ' + (o.ex.good ? 'back in stock' : 'damaged, not restocked') + ' (' + who + ')'); }
    for (const [k, n] of [['email', 120], ['ref', 300], ['tran', 60], ['pm', 30]]) if (b[k] !== undefined) o[k] = str(b[k], n);
    if (b.pre !== undefined) o.pre = b.pre ? 1 : 0; if (b.cross !== undefined) o.cross = b.cross ? 1 : 0;
    if (b.save) o.log.push(bdNow() + ' Order details saved by ' + who);
    put('orders', o); return send(res, 200, o);
  }
  if (parts[0] === 'pp') { if (!has(u, 'rpp') && !has(u, 'orders')) return send(res, 403, { error: 'Your role cannot do this.' });
    if (parts[1] === 'cfg') { if (!has(u, 'rpp')) return send(res, 403, { error: 'Your role cannot do this.' }); const lim = Math.max(0, Math.min(5000, Math.round(+b.lim || 0))); kset('ppcfg', { lim }); logAct(who, 'Set the partial-delivery check limit to ৳' + lim); return send(res, 200, { ppcfg: { lim } }); }
    if (parts[1] === 'kept') { const o = get('orders', +b.id); if (!o) return send(res, 404, { error: 'Order not found' }); if (o.status !== 'Partial') return send(res, 400, { error: 'This order is not a partial delivery.' });
      const its = o.items || []; const k = Array.isArray(b.kept) ? b.kept : []; o.pk = its.map((it, i) => Math.max(0, Math.min(+it.qty || 0, Math.round(+k[i] || 0))));
      if (b.col !== undefined && b.col !== '' && b.col !== null) { const c = +b.col; if (!isFinite(c) || c < 0) return send(res, 400, { error: 'Write the amount the customer paid.' }); o.pcol = Math.round(c); }
      const keptTxt = its.map((it, i) => o.pk[i] ? (o.pk[i] + '× ' + it.name + (it.v && !/^default$/i.test(it.v) ? ' (' + it.v + ')' : '')) : '').filter(Boolean).join(', ') || 'nothing';
      (o.log = o.log || []).push(bdNow() + ' Partial delivery checked by ' + who + ' — customer kept ' + keptTxt + (o.pcol !== undefined ? ' · paid ৳' + o.pcol : '')); put('orders', o); return send(res, 200, { order: o }); }
    return send(res, 404, { error: 'Not found' }); }
  if (parts[0] === 'qmsg') { if (!need('orders')) return; const sub = parts[1]; const kind = b.kind === 'i' ? 'i' : 'o'; if (kind === 'i' && deny('inc')) return;
    const rec = kind === 'i' ? get('incomplete', +b.id) : get('orders', +b.id); if (!rec) return send(res, 404, { error: 'Not found' });
    if (kind === 'o' && !(rec.list === 'web' && rec.status === 'Pending')) return send(res, 400, { error: 'Quick messages are for Processing web orders.' }); if (kind === 'i' && rec.st === 'Converted') return send(res, 400, { error: 'This checkout is already an order.' });
    const o = kind === 'i' ? { ...rec, id: 'C' + rec.id } : rec; const pre = kind === 'i' ? 'wi_' : 'wo_'; const L = mtpls().filter(t => t.key.startsWith(pre));
    if (sub === 'list') { const v = mVars(o, 'quick'); return send(res, 200, { list: L.map(t => ({ key: t.key, name: t.name.replace(/^(Web order|Incomplete) · /, ''), text: mFill(t.wa, v) })), phone: rec.phone || '', sent: rec.qm || [] }); }
    if (sub === 'open') { const t = L.find(x => x.key === b.tpl); if (!t) return send(res, 400, { error: 'Choose a template.' }); const nm = t.name.replace(/^(Web order|Incomplete) · /, '');
      const cur = kind === 'i' ? get('incomplete', rec.id) : get('orders', rec.id); cur.qm = [...(cur.qm || []), { at: bdNow(), tpl: t.key, name: nm, by: who, ch: 'app' }].slice(-20);
      if (kind === 'o') cur.log = [...(cur.log || []), bdNow() + ' Opened in WhatsApp: “' + nm + '” (' + who + ')']; else cur.notes = [...(cur.notes || []), bdNow() + ' ' + who + ': Opened in WhatsApp — ' + nm];
      put(kind === 'i' ? 'incomplete' : 'orders', cur); mLog({ phone: rec.phone, name: rec.name || '', ch: 'app', tpl: t.key, text: str(b.text, 1500), st: 'opened', oid: kind === 'o' ? rec.id : 0, inc: kind === 'i' ? rec.id : 0, by: who }); return send(res, 200, { ok: 1, sent: cur.qm }); }
    return send(res, 404, { error: 'Not found' }); }
  if (parts[0] === 'incomplete') { if (!need('orders')) return; if (deny('inc')) return; const i = get('incomplete', parts[1]); if (!i) return send(res, 404, { error: 'Not found' }); if (b.del && deny('a.incdel')) return;
    if (parts[2] === 'convert') { let items; try { items = priceItems(i.items); } catch (e) { return send(res, 400, { error: e.message }); }
      const sh = kget('ship'); const o = { id: nextId('orders', 1001), date: bdNow(), name: i.name || 'Customer', phone: i.phone, addr: i.addr || '(collect on call)', zone: 'in', pay: 'cod', paid: 0, note: '', items, ship: items.some(i => i.free) ? 0 : sh.in, disc: 0, status: 'Confirmed', list: 'main', src: 'Incomplete', camp: '', staff: u.id, cn: '', notes: [], log: [bdNow() + ' Recovered from incomplete checkout by ' + who] };
      put('orders', o); moveStock(items, -1, 'Order #' + o.id, who); i.st = 'Converted'; put('incomplete', i); logAct(who, 'Recovered incomplete checkout → #' + o.id); return send(res, 200, o); }
    if (b.st) { const tabOf = x => ({ 'Good No Response': 1, 'No Answer': 2, 'Advance Payment': 3, 'On Hold': 4, 'Not Interested': 5, Converted: 6 })[x] || 0; const was = tabOf(i.st); i.st = str(b.st, 20); if (tabOf(i.st) !== was) i.stAt = bdNow(); mktFire('i', i.id, i.st); } if (b.creason) { i.creason = str(b.creason, 60); i.cnote = str(b.cnote, 300); i.notes = i.notes || []; i.notes.push(bdNow() + ' ' + who + ': Cancelled — ' + i.creason + (i.cnote ? ' — ' + i.cnote : '')); }
    if (['talked', 'noans', 'busy', 'off'].includes(b.call)) { i.calls = i.calls || []; i.calls.push({ at: bdNow(), by: who, r: b.call }); if (i.st === 'New') i.st = 'Called'; }
    if (Array.isArray(b.tags)) i.tags = [...new Set(b.tags.map(t => str(t, 24)).filter(Boolean))].slice(0, 8);
    if (b.note) { i.notes = i.notes || []; i.notes.push(bdNow() + ' ' + who + ': ' + str(b.note, 300)); }
    if (b.del) { del('incomplete', i.id); logAct(who, 'Deleted incomplete #' + i.id); return send(res, 200, { ok: 1 }); }
    i.upd = bdNow(); put('incomplete', i); return send(res, 200, i); }
  if (parts[0] === 'fraudapi') { if (!has(u, 'couri')) return send(res, 403, { error: 'You do not have permission: Courier Integration settings. Ask the admin.' }); const c = fxCfg();
    const pub = () => { const x = fxCfg(); return { ...x, key: x.key ? '••••' + x.key.slice(-4) : '', cached: Object.keys(kget('fraudcache', {}) || {}).length }; };
    if (parts[1] === 'clear') { kset('fraudcache', {}); return send(res, 200, pub()); }
    if (m === 'POST' && Object.keys(b).length) { if (b.key !== undefined && !String(b.key).startsWith('••')) c.key = str(b.key, 400).trim();
      for (const k of ['provider', 'url', 'header', 'prefix', 'phoneField']) if (b[k] !== undefined) c[k] = str(b[k], 300);
      if (b.on !== undefined) c.on = b.on ? 1 : 0; if (b.auto !== undefined) c.auto = b.auto ? 1 : 0; if (b.hours !== undefined) c.hours = Math.min(720, Math.max(1, num(b.hours) || 24));
      if (!['bdcourier', 'hoorin', 'custom', 'sflogin'].includes(c.provider)) c.provider = 'bdcourier'; kset('fraudapi', c); logAct(who, 'Updated fraud check API'); }
    return send(res, 200, pub()); }
  if (parts[0] === 'meta') { if (!need('marketing')) return; const sub = parts[1];
    const okDate = x => /^\d{4}-\d{2}-\d{2}$/.test(String(x || ''));
    if (sub === 'data') { const from = okDate(b.from) ? b.from : bdToday(), to = okDate(b.to) ? b.to : bdToday(); return send(res, 200, metaData(from, to, actNum(b.acc))); }
    if (sub === 'daily') { const from = okDate(b.from) ? b.from : '2000-01-01', to = okDate(b.to) ? b.to : bdToday(); return send(res, 200, metaDaily(from, to)); }
    if (sub === 'sync') { const to = okDate(b.to) ? b.to : bdToday(); const from = okDate(b.from) ? b.from : to; if (mDays(from, to).length > 93) return send(res, 400, { error: 'Sync at most 93 days at a time.' });
      if (!macc().some(a => a.active && a.token)) return send(res, 400, { error: 'Add a Meta ad account in Settings first.' });
      try { return send(res, 200, await metaSync(from, to, actNum(b.acc))); } catch (e) { return send(res, 400, { error: e.message }); } }
    if (sub === 'hourly') { const date = okDate(b.date) ? b.date : bdToday(); const out = Array.from({ length: 24 }, (_, h) => ({ h, spend: 0, clk: 0, impr: 0, pur: 0 })); const errs = [];
      for (const a of macc().filter(x => x.active && x.token && (!b.acc || x.id === actNum(b.acc)))) { const cur = (kget('mai:' + a.id, {}) || {}).currency || 'USD';
        try { const rows = await mPaged(a, 'act_' + a.id + '/insights', { level: 'account', time_range: JSON.stringify({ since: date, until: date }), breakdowns: 'hourly_stats_aggregated_by_advertiser_time_zone', fields: 'spend,impressions,clicks,actions', limit: '100' }, 5);
          for (const r of rows) { const h = +String(r.hourly_stats_aggregated_by_advertiser_time_zone || '0').slice(0, 2); const o = out[h]; if (!o) continue; o.spend += (+r.spend || 0) * (cur === 'BDT' ? 1 / (+a.rate || 130) : 1); o.clk += +r.clicks || 0; o.impr += +r.impressions || 0; o.pur += mAct(r.actions, PUR); } }
        catch (e) { errs.push(a.name + ': ' + e.message); } }
      return send(res, 200, { date, hours: out, errors: errs, at: bdNow() }); }
    if (sub === 'limits') { const out = []; const today = bdToday(), yest = new Date(Date.now() + 6 * 3600e3 - 864e5).toISOString().slice(0, 10);
      for (const a of macc().filter(x => x.active && x.token)) { try { const inf = await mGet(a, 'act_' + a.id, { fields: 'name,currency,account_status,amount_spent,balance,spend_cap,is_prepay_account,disable_reason' }); kset('mai:' + a.id, { ...inf, at: bdNow() });
          const ins = await mGet(a, 'act_' + a.id + '/insights', { level: 'account', time_increment: '1', time_range: JSON.stringify({ since: yest, until: today }), fields: 'spend' });
          const sp = d => +(((ins.data || []).find(x => x.date_start === d) || {}).spend || 0);
          out.push({ id: a.id, name: a.name, ok: 1, cur: inf.currency, status: inf.account_status, prepay: !!inf.is_prepay_account, balance: +inf.balance / 100, spent: +inf.amount_spent / 100, cap: +inf.spend_cap / 100, today: sp(today), yest: sp(yest), at: bdNow() }); }
        catch (e) { out.push({ id: a.id, name: a.name, ok: 0, msg: e.message }); } }
      return send(res, 200, out); }
    if (u.role !== 'admin') return send(res, 403, { error: 'Only admins can change ad accounts.' });
    if (sub === 'accounts') return send(res, 200, { accounts: maccPub(), sync: kget('msync', null) });
    if (sub === 'save') { const id = actNum(b.id); if (!/^\d{5,25}$/.test(id)) return send(res, 400, { error: 'Enter the Ad Account ID (the number after act_).' });
      const L = macc(); const old = L.find(x => x.id === actNum(b.orig || id)) || {}; const a = { id, name: str(b.name, 60) || old.name || ('act_' + id), appId: str(b.appId, 40), secret: b.secret && !String(b.secret).startsWith('••') ? str(b.secret, 120) : old.secret || '', token: b.token && !String(b.token).startsWith('••') ? str(b.token, 600).trim() : old.token || '', rate: Math.max(1, Math.min(1000, num(b.rate) || 130)), active: b.active === undefined ? (old.active ?? 1) : (b.active ? 1 : 0), added: old.added || bdNow() };
      if (!a.token) return send(res, 400, { error: 'Paste the System User access token.' });
      kset('macc', [...L.filter(x => x.id !== id && x.id !== actNum(b.orig)), a]); logAct(who, 'Saved Meta ad account ' + a.name); return send(res, 200, { accounts: maccPub() }); }
    if (sub === 'toggle') { const L = macc(); const a = L.find(x => x.id === actNum(b.id)); if (a) { a.active = a.active ? 0 : 1; kset('macc', L); } return send(res, 200, { accounts: maccPub() }); }
    if (sub === 'delete') { kset('macc', macc().filter(x => x.id !== actNum(b.id))); logAct(who, 'Removed Meta ad account ' + actNum(b.id)); return send(res, 200, { accounts: maccPub() }); }
    if (sub === 'test') { const L = macc(); const old = L.find(x => x.id === actNum(b.id)) || {}; const a = { id: actNum(b.id) || old.id, token: b.token && !String(b.token).startsWith('••') ? String(b.token).trim() : old.token, secret: b.secret && !String(b.secret).startsWith('••') ? String(b.secret) : old.secret };
      if (!a.id || !a.token) return send(res, 400, { error: 'Enter the Ad Account ID and token first.' });
      try { const j = await mGet(a, 'act_' + a.id, { fields: 'name,currency,account_status,timezone_name' }); return send(res, 200, { ok: 1, msg: 'Connected · ' + j.name + ' · ' + j.currency + ' · ' + (j.account_status === 1 ? 'Active' : 'Status ' + j.account_status), name: j.name, currency: j.currency }); }
      catch (e) { return send(res, 200, { ok: 0, msg: e.message }); } }
    return send(res, 404, { error: 'Not found' }); }
  if (parts[0] === 'clienterr' && m === 'POST') { const L = kget('clienterr', []) || []; L.unshift({ at: bdNow(), who, v: str(b.v, 40), msg: str(b.msg, 300), stack: str(b.stack, 1500) }); kset('clienterr', L.slice(0, 50)); console.error('ADMIN PAGE ERROR', who, b.v, b.msg); return send(res, 200, { ok: 1 }); }
  if (parts[0] === 'tiktok' || parts[0] === 'google') { if (!need('marketing')) return; const pk = parts[0], P = PLAT[pk], sub = parts[1];
    const okDate = x => /^\d{4}-\d{2}-\d{2}$/.test(String(x || '')); const idOf = pk === 'tiktok' ? ttId : gId;
    if (sub === 'data') { const from = okDate(b.from) ? b.from : bdToday(), to = okDate(b.to) ? b.to : bdToday(); return send(res, 200, platData(pk, from, to, idOf(b.acc))); }
    if (sub === 'sync') { const to = okDate(b.to) ? b.to : bdToday(); const from = okDate(b.from) ? b.from : to; if (mDays(from, to).length > 93) return send(res, 400, { error: 'Sync at most 93 days at a time.' });
      if (!P.acc().some(a => a.active && P.ready(a))) return send(res, 400, { error: 'Connect ' + P.n + ' and add an ad account first (' + (pk === 'tiktok' ? 'Connection' : 'Settings') + ' tab).' });
      try { return send(res, 200, await P.run(from, to, idOf(b.acc))); } catch (e) { return send(res, 400, { error: e.message }); } }
    if (u.role !== 'admin') return send(res, 403, { error: 'Only admins can change ad accounts.' });
    const keyName = pk === 'tiktok' ? 'tacc' : 'gacc', cfgName = pk === 'tiktok' ? 'tcfg' : 'gcfg', cfgOf = pk === 'tiktok' ? tcfg : gcfg;
    const mask = v => v ? '••••' + String(v).slice(-4) : '';
    const pubCfg = () => { const c = cfgOf(); return pk === 'tiktok' ? { appId: c.appId || '', secret: c.secret ? '••••' : '', token: mask(c.token), connectedAt: c.connectedAt || '' } : { clientId: c.clientId || '', clientSecret: c.clientSecret ? '••••' : '', devToken: mask(c.devToken), loginCid: c.loginCid || '', connected: !!c.refresh, connectedAt: c.connectedAt || '' }; };
    const out = () => ({ cfg: pubCfg(), accounts: P.acc().map(a => ({ ...a, token: mask(a.token), info: kget(P.mai + a.id, null) })), sync: kget(P.sync, null), redirect: originOf(req) + '/api/oauth/' + pk });
    const keep = (v, old) => v === undefined || String(v).startsWith('••') ? old : str(v, 900).trim();
    if (sub === 'accounts') return send(res, 200, out());
    if (sub === 'config') { const c = cfgOf();
      if (pk === 'tiktok') { if (b.appId !== undefined) c.appId = ttId(b.appId); c.secret = keep(b.secret, c.secret); const nt = keep(b.token, c.token); if (nt !== c.token) { c.token = nt; c.connectedAt = nt ? bdNow() : ''; } }
      else { if (b.clientId !== undefined) c.clientId = str(b.clientId, 200).trim(); c.clientSecret = keep(b.clientSecret, c.clientSecret); c.devToken = keep(b.devToken, c.devToken); if (b.loginCid !== undefined) c.loginCid = gId(b.loginCid);
        const nr = keep(b.refresh, c.refresh); if (nr !== c.refresh) { c.refresh = nr; c.connectedAt = nr ? bdNow() : ''; } gTok = { t: '', exp: 0, rt: '' }; }
      kset(cfgName, c); logAct(who, 'Updated ' + P.n + ' Ads API settings'); return send(res, 200, out()); }
    if (sub === 'disconnect') { const c = cfgOf(); if (pk === 'tiktok') c.token = ''; else { c.refresh = ''; gTok = { t: '', exp: 0, rt: '' }; } c.connectedAt = ''; kset(cfgName, c); logAct(who, 'Disconnected ' + P.n + ' Ads'); return send(res, 200, out()); }
    if (sub === 'oauth') { const c = cfgOf(); const { s, redirect } = oauthStart(pk, req);
      if (pk === 'tiktok') { if (!c.appId || !c.secret) return send(res, 400, { error: 'Save the TikTok App ID and Secret first.' });
        return send(res, 200, { url: 'https://business-api.tiktok.com/portal/auth?' + new URLSearchParams({ app_id: c.appId, state: s, redirect_uri: redirect }) }); }
      if (!c.clientId || !c.clientSecret) return send(res, 400, { error: 'Save the Google Client ID and Client Secret first.' });
      return send(res, 200, { url: 'https://accounts.google.com/o/oauth2/v2/auth?' + new URLSearchParams({ client_id: c.clientId, redirect_uri: redirect, response_type: 'code', scope: 'https://www.googleapis.com/auth/adwords', access_type: 'offline', prompt: 'consent', include_granted_scopes: 'true', state: s }) }); }
    if (sub === 'find') { try {
        if (pk === 'google') return send(res, 200, { list: await gFind() });
        const c = tcfg(); if (!c.appId || !c.secret || !c.token) return send(res, 400, { error: 'Connect TikTok first (App ID, Secret and access token).' });
        const d = await tReq(c.token, 'oauth2/advertiser/get/', { app_id: c.appId, secret: c.secret }); return send(res, 200, { list: (d.list || []).map(x => ({ id: String(x.advertiser_id), name: x.advertiser_name || String(x.advertiser_id) })) }); }
      catch (e) { return send(res, 400, { error: e.message }); } }
    if (sub === 'save') { const id = idOf(b.id); if (!(pk === 'tiktok' ? /^\d{6,25}$/ : /^\d{10}$/).test(id)) return send(res, 400, { error: pk === 'tiktok' ? 'Enter the TikTok Advertiser ID (numbers only).' : 'Enter the 10-digit Google Ads Customer ID (e.g. 123-456-7890).' });
      const L = P.acc(); const old = L.find(x => x.id === idOf(b.orig || id)) || {};
      const a = { id, name: str(b.name, 60) || old.name || (P.n + ' ' + id), rate: Math.max(1, Math.min(1000, num(b.rate) || old.rate || 130)), active: b.active === undefined ? (old.active ?? 1) : (b.active ? 1 : 0), added: old.added || bdNow() };
      if (pk === 'tiktok') { const t = keep(b.token, old.token); if (t) a.token = t; } else a.login = b.login !== undefined ? gId(b.login) : (old.login || '');
      kset(keyName, [...L.filter(x => x.id !== id && x.id !== idOf(b.orig)), a]); logAct(who, 'Saved ' + P.n + ' ad account ' + a.name); return send(res, 200, out()); }
    if (sub === 'toggle') { const L = P.acc(); const a = L.find(x => x.id === idOf(b.id)); if (a) { a.active = a.active ? 0 : 1; kset(keyName, L); } return send(res, 200, out()); }
    if (sub === 'delete') { kset(keyName, P.acc().filter(x => x.id !== idOf(b.id))); logAct(who, 'Removed ' + P.n + ' ad account ' + idOf(b.id)); return send(res, 200, out()); }
    if (sub === 'test') { const old = P.acc().find(x => x.id === idOf(b.id)) || {}; const a = { ...old, id: idOf(b.id) || old.id };
      if (pk === 'tiktok') { const t = keep(b.token, old.token); if (t) a.token = t; } else if (b.login !== undefined) a.login = gId(b.login);
      if (!a.id) return send(res, 400, { error: 'Enter the account ID first.' });
      try { if (pk === 'tiktok') { if (!ttTok(a)) throw new Error('Connect TikTok first (Connection tab) or paste an access token.'); const inf = await ttInfo(a); return send(res, 200, { ok: 1, msg: 'Connected · ' + inf.name + ' · ' + inf.currency + ' · ' + String(inf.status || '').replace(/^STATUS_/, ''), name: inf.name, currency: inf.currency }); }
        const inf = await gInfo(a); if (inf.manager) return send(res, 200, { ok: 0, msg: inf.name + ' is a manager (MCC) account. Add the client ad account under it instead, and put ' + a.id + ' as Login customer ID.' });
        return send(res, 200, { ok: 1, msg: 'Connected · ' + inf.name + ' · ' + inf.currency + (inf.status && inf.status !== 'ENABLED' ? ' · ' + inf.status : ''), name: inf.name, currency: inf.currency }); }
      catch (e) { return send(res, 200, { ok: 0, msg: e.message }); } }
    return send(res, 404, { error: 'Not found' }); }
  if (parts[0] === 'mkt') { if (!need('marketing')) return; const sub = parts[1]; const c = mcfg();
    const mask = v => v ? '••••' + String(v).slice(-4) : ''; const keep = (v, old) => v === undefined || String(v).startsWith('••') ? old : str(v, 1200).trim();
    const pubCfg = () => { const x = mcfg(); return { ...x, wa: { ...x.wa, token: mask(x.wa.token) }, sms: { ...x.sms, key: mask(x.sms.key) } }; };
    const state = () => ({ cfg: pubCfg(), chev: { wa: chEv('wa'), qr: chEv('qr'), sms: chEv('sms') }, evOrder: CH_EV.map(e => e[0]), tpls: mtpls(), rules: mrules(), events: MK_EV, hidden: (kget('mtplHide', []) || []).length, trig: MK_TRIG, vars: [...MK_V, ...(mcfg().vars || []).map(x => x.k)], providers: Object.fromEntries(Object.entries(SMS_P).map(([k, v]) => [k, { n: v.n, url: v.url, ok: v.ok }])),
      qr: { st: QR.st, qr: QR.qr, me: QR.me, err: QR.err }, webhook: originOf(req) + '/api/wa/webhook', queue: db.prepare('SELECT COUNT(*) n FROM mq').get().n, auds: kget('maud', []) || [], optout: optouts().length,
      week: Object.fromEntries(db.prepare("SELECT json_extract(data,'$.tpl') t, COUNT(*) n FROM docs WHERE col='mlog' AND json_extract(data,'$.st')='sent' AND json_extract(data,'$.at')>=? GROUP BY t").all(new Date(Date.now() + 6 * 3600e3 - 7 * 864e5).toISOString().slice(0, 10)).map(r => [r.t, r.n])) });
    if (sub === 'state') return send(res, 200, state());
    if (sub === 'qr') { if (u.role !== 'admin') return send(res, 403, { error: 'Only admins can connect WhatsApp.' });
      if (b.act === 'start') { const x = mcfg(); x.qr.on = 1; kset('mkt', x); QR.tries = 0; if (!QR.sock) await qrStart(); }
      if (b.act === 'logout') { const x = mcfg(); x.qr.on = 0; kset('mkt', x); qrStop(true); logAct(who, 'Disconnected WhatsApp QR'); }
      return send(res, 200, { st: QR.st, qr: QR.qr, me: QR.me, err: QR.err }); }
    if (sub === 'balance') return send(res, 200, await smsBalance());
    if (sub === 'preview') { const t = b.tpl ? mtpl(b.tpl) : null; const v = mVars({ name: 'রহিম উদ্দিন', id: 1234, items: [{ name: 'Velox Duffel', v: 'Black', qty: 1, price: 2450 }], ship: 60, disc: 0, cour: 'Steadfast', track: 'SFR12345', adv: 200, creason: 'Customer Request' }, 'preview'); return send(res, 200, { wa: mFill(b.wa ?? (t && t.wa), v), sms: mFill(b.sms ?? (t && t.sms), v) }); }
    if (sub === 'aud') { const { list, ex } = audience(b.f || {}); const t = b.tpl ? mtpl(b.tpl) : null; const sms = b.sms || (t && t.sms) || ''; const sg = segs(mFill(sms, { ...mVars({ name: 'রহিম উদ্দিন', items: [] }, 'c0'), ...prodVars({ pid: num(b.pid) }), link: SITE() + '/r/a1b2c' }));
      return send(res, 200, { count: list.length, ex, sample: list.slice(0, 30), seg: sg, cost: { sms: Math.round(list.length * sg * (+c.cost.sms || 0)), waM: Math.round(list.length * (+c.cost.waM || 0)), waU: Math.round(list.length * (+c.cost.waU || 0)) } }); }
    if (sub === 'audcsv') { const { list } = audience(b.f || {}); return send(res, 200, list.map(x => ({ phone: x.phone, name: x.name, last: x.last || '', orders: x.n || 0, spend: x.spend || 0 }))); }
    if (sub === 'log') { const st = str(b.st, 12), ch = str(b.ch, 4), q = str(b.q, 40), camp = num(b.camp), page = Math.max(0, num(b.page)); const from = /^\d{4}-\d{2}-\d{2}$/.test(b.from || '') ? b.from : '2000-01-01';
      let L = db.prepare("SELECT data FROM docs WHERE col='mlog' AND json_extract(data,'$.at')>=? ORDER BY id DESC LIMIT 20000").all(from).map(r => J(r.data));
      const sum = { sent: 0, failed: 0, skipped: 0, delivered: 0, read: 0, cost: 0, ch: { wa: 0, qr: 0, sms: 0 } }; for (const x of L) { if (x.st === 'failed') sum.failed++; else if (x.st === 'skipped') sum.skipped++; else { sum.sent++; if (x.st === 'delivered') sum.delivered++; if (x.st === 'read') { sum.read++; sum.delivered++; } if (sum.ch[x.ch] !== undefined) sum.ch[x.ch]++; } sum.cost += +x.cost || 0; }
      if (st) L = L.filter(x => st === 'sent' ? !['failed', 'skipped'].includes(x.st) : x.st === st); if (ch) L = L.filter(x => x.ch === ch); if (camp) L = L.filter(x => x.camp === camp); if (q) L = L.filter(x => (x.phone + ' ' + x.name + ' ' + (x.oid || '')).toLowerCase().includes(q.toLowerCase()));
      return send(res, 200, { sum: { ...sum, cost: Math.round(sum.cost) }, total: L.length, rows: L.slice(page * 50, page * 50 + 50), queue: db.prepare('SELECT COUNT(*) n FROM mq').get().n }); }
    if (sub === 'camps') { const O = all('orders'); return send(res, 200, all('mcamp').sort((x, y) => y.id - x.id).slice(0, 200).map(cp => ({ ...cp, phones: undefined, stats: campStats(cp, O) }))); }
    if (sub === 'camppeople') { const cp = get('mcamp', num(b.id)); if (!cp) return send(res, 404, { error: 'Not found' }); return send(res, 200, campPeople(cp, has(u, 'd.phone'))); }
    if (sub === 'audfb') { const L = kget('maud', []) || []; const aud = L.find(x => x.id === +b.id); if (!aud) return send(res, 404, { error: 'Audience not found' }); const accs = macc().filter(x => x.active !== 0 && x.token); const a = accs.find(x => x.id === b.acc) || accs[0]; if (!a) return send(res, 400, { error: 'Connect a Meta ad account first (Ads → Settings).' });
      if (b.auto !== undefined) { aud.fbAuto = b.auto ? 1 : 0; kset('maud', L); return send(res, 200, L); }
      try { await audToFb(aud, a); } catch (e) { aud.fb = aud.fb || {}; aud.fb[a.id] = { ...(aud.fb[a.id] || {}), err: e.message.slice(0, 300) }; kset('maud', L); return send(res, 400, { error: e.message }); }
      kset('maud', L); logAct(who, 'Sent audience “' + aud.name + '” to Facebook (' + aud.fb[a.id].n + ' people)'); return send(res, 200, L); }
    if (sub === 'camp') { if (b.act) { const cp = get('mcamp', num(b.id)); if (!cp) return send(res, 404, { error: 'Not found' });
        if (b.act === 'pause' && cp.st === 'running') cp.st = 'paused'; else if (b.act === 'resume' && cp.st === 'paused') cp.st = 'running'; else if (b.act === 'cancel' && ['running', 'paused', 'scheduled'].includes(cp.st)) { cp.st = 'cancelled'; db.prepare("DELETE FROM mq WHERE json_extract(data,'$.camp')=?").run(cp.id); }
        put('mcamp', cp); logAct(who, 'Campaign “' + cp.name + '” → ' + cp.st); return send(res, 200, cp); }
      const name = str(b.name, 80) || 'Campaign ' + bdNow().slice(0, 10); const ch = ['auto', 'wa', 'qr', 'sms'].includes(b.ch) ? b.ch : 'auto'; const t = b.tpl ? mtpl(str(b.tpl, 40)) : null;
      if (!t && !str(b.sms, 1000) && !str(b.wa, 2000)) return send(res, 400, { error: 'Choose a template or write a message.' });
      if (ch === 'wa' && (!t || t.waSt !== 'APPROVED')) return send(res, 400, { error: 'WhatsApp API can only send a Meta-approved template. Pick an approved template or use WhatsApp QR / SMS.' });
      if (b.test) { const ph = str(b.test, 11); if (!/^01[3-9]\d{8}$/.test(ph)) return send(res, 400, { error: 'Enter your own number (01XXXXXXXXX) for the test.' }); const v = { ...mVars({ name: D_ME(u), items: [] }, 'test'), ...prodVars({ pid: num(b.pid) }) }; { const tp = campTarget({ pid: num(b.pid) }); v.link = SITE() + tp; }
        mEnqueue({ phone: ph, name: 'Test', ch, tpl: t ? t.key : '', promo: 0, wa: mFill(str(b.wa, 2000) || (t && t.wa), v), sms: mFill(str(b.sms, 1000) || (t && (t.sms || t.wa)), v), vals: t ? mOrderVars(t.wa).map(k => String(v[k] ?? '-')) : [], camp: 0 }); return send(res, 200, { ok: 1, msg: 'Test message queued — it arrives in a few seconds.' }); }
      const sched = b.sched ? Date.parse(String(b.sched) + ':00+06:00') : 0; if (b.sched && !(sched > Date.now() - 60e3)) return send(res, 400, { error: 'Pick a future date and time.' });
      const cp = { id: nextId('mcamp'), name, at: bdNow(), by: who, aud: b.f || {}, audName: str(b.audName, 60), pid: num(b.pid) || 0, kind: b.kind === 'arrival' ? 'arrival' : '', tpl: t ? t.key : '', wa: str(b.wa, 2000), sms: str(b.sms, 1000), ch, promo: b.promo === false ? false : true, sched: sched > Date.now() + 60e3 ? sched : 0, st: 'scheduled', total: 0 };
      if (cp.sched) { cp.total = audience(cp.aud).list.length; put('mcamp', cp); } else campLaunch(cp);
      logAct(who, 'Campaign “' + cp.name + '” ' + (cp.sched ? 'scheduled' : 'started') + ' · ' + cp.total + ' people'); return send(res, 200, { ...cp, phones: undefined }); }
    if (sub === 'optout') { let L = optouts(); if (b.add) { for (const p of String(b.add).split(/[\s,;]+/).map(x => x.replace(/^\+?88/, '')).filter(x => /^01[3-9]\d{8}$/.test(x))) optAdd(p, 'Added by ' + who); L = optouts(); } if (b.del) { L = L.filter(x => x.p !== b.del); kset('optout', L); } return send(res, 200, L.slice().reverse()); }
    if (sub === 'audsave') { const L = kget('maud', []) || []; if (b.del) { kset('maud', L.filter(x => x.id !== +b.del)); return send(res, 200, kget('maud', [])); } const nm = str(b.name, 60); if (!nm) return send(res, 400, { error: 'Name the audience.' }); const id = Math.max(0, ...L.map(x => x.id)) + 1; L.push({ id, name: nm, f: b.f || {}, at: bdNow() }); kset('maud', L); return send(res, 200, L); }
    if (u.role !== 'admin' && !['tpl', 'auto', 'rules', 'tplrestore', 'test'].includes(sub)) return send(res, 403, { error: 'Only admins can change channels.' });
    if (sub === 'cfg') { const x = mcfg();
      if (b.wa) { for (const k of ['phoneId', 'wabaId', 'lang']) if (b.wa[k] !== undefined) x.wa[k] = str(b.wa[k], 60).trim(); x.wa.token = keep(b.wa.token, x.wa.token); if (b.wa.on !== undefined) x.wa.on = b.wa.on ? 1 : 0; }
      if (b.sms) { for (const k of ['provider', 'sender', 'url', 'method', 'body', 'ok']) if (b.sms[k] !== undefined) x.sms[k] = str(b.sms[k], 600).trim(); x.sms.key = keep(b.sms.key, x.sms.key); if (b.sms.on !== undefined) x.sms.on = b.sms.on ? 1 : 0; if (!SMS_P[x.sms.provider]) x.sms.provider = 'custom'; }
      if (b.qr) { if (b.qr.gap !== undefined) x.qr.gap = Math.max(5, Math.min(120, num(b.qr.gap) || 12)); if (b.qr.send !== undefined) x.qr.send = b.qr.send ? 1 : 0; }
      if (b.sms && b.sms.fb !== undefined) x.sms.fb = b.sms.fb ? 1 : 0;
      for (const ch of ['wa', 'qr', 'sms']) if (b[ch] && b[ch].ev && typeof b[ch].ev === 'object') { const cur = { ...((x[ch] || {}).ev || {}) }; for (const [k, v] of Object.entries(b[ch].ev)) { if (!CH_EV.some(e => e[0] === k)) continue; cur[k] = { ...(cur[k] || chEv(ch, x)[k]), ...(v.on !== undefined ? { on: v.on ? 1 : 0 } : {}), ...(v.tpl !== undefined ? { tpl: str(v.tpl, 40) } : {}) }; } x[ch].ev = cur; }
      if (Array.isArray(b.order)) x.order = b.order.filter(k => ['wa', 'qr', 'sms'].includes(k)).slice(0, 3);
      if (b.quiet) x.quiet = { on: b.quiet.on ? 1 : 0, orders: b.quiet.orders ? 1 : 0, from: Math.max(0, Math.min(23, num(b.quiet.from))), to: Math.max(0, Math.min(23, num(b.quiet.to))) };
      for (const k of ['bkash', 'eta', 'hotline', 'review']) if (b[k] !== undefined) x[k] = str(b[k], 200).trim();
      if (b.cost) x.cost = { sms: Math.max(0, +b.cost.sms || 0), waU: Math.max(0, +b.cost.waU || 0), waM: Math.max(0, +b.cost.waM || 0) };
      if (Array.isArray(b.skip)) x.skip = b.skip.map(s => str(s, 60)).filter(Boolean);
      if (b.vars !== undefined) { const used = new Set(MK_V); x.vars = String(b.vars || '').split('\n').map(l => { const m = l.match(/^\s*\{?([a-z][a-z0-9_]{1,30})\}?\s*[=:]\s*(.*)$/i); return m ? { k: m[1].toLowerCase(), v: str(m[2], 300).trim() } : null; }).filter(v => v && !used.has(v.k) && used.add(v.k)).slice(0, 30); }
      kset('mkt', x); logAct(who, 'Updated marketing channels'); return send(res, 200, state()); }
    if (sub === 'tpl') { const L = kget('mtpl', []) || [];
      if (b.reset) { kset('mtpl', L.filter(x => x.key !== b.reset)); return send(res, 200, state()); }
      if (b.del) { const t = mtpl(b.del); kset('mtpl', L.filter(x => x.key !== b.del)); if (t && t.sys) kset('mtplHide', [...new Set([...(kget('mtplHide', []) || []), t.key])]); return send(res, 200, state()); }
      const key = b.key ? str(b.key, 40) : 'c' + Date.now().toString(36); const old = mtpl(key) || {}; const wa = str(b.wa, 2000), sms = str(b.sms, 1000); if (!wa && !sms) return send(res, 400, { error: 'Write the message first.' });
      const t = { key, name: str(b.name, 60) || old.name || 'Custom message', cat: b.cat === 'order' || b.cat === 'promo' ? b.cat : (old.cat || 'promo'), wa: wa || sms, sms: sms || wa };
      if (old.wa && old.wa !== t.wa && old.waSt) { t.waSt = ''; t.waName = ''; } else for (const k of ['waSt', 'waName', 'waCat', 'waLang', 'waAt']) if (old[k] !== undefined) t[k] = old[k];
      kset('mtpl', [...L.filter(x => x.key !== key), t]); return send(res, 200, state()); }
    if (sub === 'tplrestore') { kset('mtplHide', []); if (b.all) kset('mtpl', (kget('mtpl', []) || []).filter(x => !MK_TPL.some(t => t.key === x.key))); return send(res, 200, state()); }
    if (sub === 'rules') { if (!Array.isArray(b.rules)) return send(res, 400, { error: 'Bad rules' }); let mx = Math.max(0, ...mrules().map(r => r.id));
      const R2 = b.rules.slice(0, 100).map(r => ({ id: +r.id || ++mx, ev: MK_EV[r.ev] ? r.ev : 'Confirmed', tpl: str(r.tpl, 40), ch: ['auto', 'wa', 'qr', 'sms'].includes(r.ch) ? r.ch : 'auto', on: r.on ? 1 : 0, delay: Math.max(0, Math.min(365 * 1440, Math.round(+r.delay || 0))) })); kset('mrules', R2); return send(res, 200, state()); }
    if (sub === 'tplsubmit') { const t = mtpl(str(b.key, 40)); if (!t) return send(res, 404, { error: 'Template not found' });
      try { const r = await waSubmit(t); const L = kget('mtpl', []) || []; kset('mtpl', [...L.filter(x => x.key !== t.key), { ...(L.find(x => x.key === t.key) || { key: t.key, name: t.name, cat: t.cat, wa: t.wa, sms: t.sms }), ...r }]); return send(res, 200, state()); }
      catch (e) { return send(res, 400, { error: e.message }); } }
    if (sub === 'tplsync') { try { const j = await waCall(c.wa.wabaId + '/message_templates?fields=name,status,category,language&limit=200'); const L = kget('mtpl', []) || []; let n = 0;
        for (const t of mtpls()) { const m = (j.data || []).find(x => x.name === waName(t)); if (!m) continue; const cur = L.find(x => x.key === t.key) || { key: t.key, name: t.name, cat: t.cat, wa: t.wa, sms: t.sms }; Object.assign(cur, { waName: m.name, waSt: m.status, waCat: m.category, waLang: m.language }); if (!L.includes(cur)) L.push(cur); n++; }
        kset('mtpl', L); return send(res, 200, { ...state(), synced: n }); } catch (e) { return send(res, 400, { error: e.message }); } }
    if (sub === 'auto') { const a = kget('mauto', {}) || {}; for (const [k, v] of Object.entries(b.auto || {})) { if (k === '_delay') { a._delay = { ...(a._delay || {}), ...Object.fromEntries(Object.entries(v || {}).map(([x, y]) => [x, Math.max(1, Math.min(365 * 24 * 60, num(y)))])) }; continue; } if (!MK_TRIG[k]) continue; a[k] = { on: v.on ? 1 : 0, ch: ['auto', 'wa', 'qr', 'sms'].includes(v.ch) ? v.ch : 'auto' }; }
      kset('mauto', a); return send(res, 200, state()); }
    if (sub === 'test') { const ph = str(b.phone, 11); if (!/^01[3-9]\d{8}$/.test(ph)) return send(res, 400, { error: 'Enter a number like 01XXXXXXXXX.' }); const ch = ['wa', 'qr', 'sms'].includes(b.ch) ? b.ch : 'auto'; const t = mtpl(str(b.tpl, 40) || 'confirmed');
      const v = mVars({ name: D_ME(u), id: 1234, items: [{ name: 'Velox Duffel', v: 'Black', qty: 1, price: 2450 }], ship: 60, disc: 0, cour: 'Steadfast', track: 'SFR12345', adv: 200 }, 'test'); const it = { phone: ph, name: 'Test', ch, tpl: t.key, promo: 0, wa: mFill(t.wa, v), sms: mFill(t.sms, v), vals: mOrderVars(t.wa).map(k => String(v[k] ?? '-')) };
      const c2 = mcfg(); const chain = ch === 'auto' ? (c2.order || []).filter(x => chOn(x, c2)) : [ch]; if (!chain.length) return send(res, 400, { error: 'No channel is connected yet.' }); const errs = [];
      for (const x of chain) { try { const r = x === 'wa' ? await waSend(it) : x === 'qr' ? await qrSend(it) : await smsSend(it); mLog({ phone: ph, name: 'Test', ch: x, tpl: t.key, text: x === 'sms' ? it.sms : it.wa, st: 'sent', wid: r.wid, cost: r.cost || 0 }); return send(res, 200, { ok: 1, msg: 'Sent via ' + CH_N[x] + (errs.length ? ' (' + errs.join(' · ') + ')' : '') }); } catch (e) { errs.push(CH_N[x] + ': ' + e.message); } }
      return send(res, 200, { ok: 0, msg: errs.join(' · ') }); }
    return send(res, 404, { error: 'Not found' }); }
  if (parts[0] === 'hr') { const sub = parts[1]; const C = hcfg(); const today = bdToday(); const ad = u.role === 'admin' || has(u, 'hr');
    const myE = () => empOfU(u.id) || (hrEmps(), empOfU(u.id));
    const cal = (e, mo) => { const att = attRange(mo + '-01', mo + '-31').filter(a => a.emp === e.id); return monthDays(mo).map(d => { const a = att.find(x => x.d === d) || null; const s = dayStatus(e, d, C, a); return { d, st: s.st, late: s.late || 0, br: s.br || 0, over: s.over || 0, work: s.work || 0, type: s.type || '', name: s.name || '', id: a ? a.id : 0, in: a && a.in ? hmOf(a.in) : '', out: a && a.out ? hmOf(a.out) : '', auto: a && a.autoOut ? 1 : 0, appr: a ? (a.appr === 0 ? 0 : 1) : 1, selfie: a && a.selfie || '', note: a && a.note || '' }; }); };
    if (sub === 'me') { const e = myE(); if (!e) return send(res, 404, { error: 'No employee profile' }); const mo = /^\d{4}-\d{2}$/.test(b.mo) ? b.mo : today.slice(0, 7); const P = hrPerf(mo + '-01', today); const rank = P.findIndex(x => x.emp === e.id);
      const slips = all('payrolls').map(p => ({ mo: p.mo, st: p.st, row: (p.rows || []).find(r => r.emp === e.id) })).filter(x => x.row && x.st === 'final').reverse().slice(0, 12);
      return send(res, 200, { me: hrMe(u), emp: e, cal: cal(e, mo), mo, reqs: all('hrreq').filter(r => r.emp === e.id).reverse().slice(0, 30), tasks: all('tasks').filter(t => t.emp === e.id).reverse().slice(0, 50), perf: P[rank] || null, rank: rank + 1, team: P.length, slips, sops: sopToday() }); }
    if (sub === 'in' || sub === 'out' || sub === 'break') { const e = myE(); if (!e) return send(res, 404, { error: 'No employee profile' }); let a = attGet(e.id, today); const now = Date.now();
      if (sub === 'in') { if (a && a.in && !a.out) return send(res, 400, { error: 'You are already checked in.' });
        if (C.proof.wifi && (C.proof.ips || []).length && !C.proof.ips.includes(ipOf(req))) return send(res, 400, { error: 'Check in from the office Wi-Fi. Your connection (' + ipOf(req) + ') is not the office one.' });
        if (C.proof.geo && C.proof.lat) { if (b.lat == null) return send(res, 400, { error: 'Turn on location to check in.', geo: 1 }); const dist = geoDist(+C.proof.lat, +C.proof.lng, +b.lat, +b.lng); if (dist > (+C.proof.radius || 200)) return send(res, 400, { error: 'You are ' + Math.round(dist) + ' m away from the office. Check in at the office.' }); }
        let selfie = ''; if (C.proof.selfie) { selfie = hrSaveImg(b.selfie, 'att'); if (!selfie) return send(res, 400, { error: 'Take a selfie to check in.', selfie: 1 }); }
        if (a && a.out) { a.breaks = [...(a.breaks || []), { s: a.out, e: now, back: 1 }]; a.out = 0; a.autoOut = 0; }
        else a = { id: nextId('att'), emp: e.id, d: today, in: now, out: 0, breaks: [], appr: C.approval ? 0 : 1, ip: ipOf(req), lat: b.lat != null ? +b.lat : null, lng: b.lng != null ? +b.lng : null, selfie };
        put('att', a); HRACT[u.id] = now; logAct(who, 'Checked in'); return send(res, 200, { me: hrMe(u) }); }
      if (!a || !a.in || a.out) return send(res, 400, { error: 'You are not checked in.' });
      if (sub === 'out') { (a.breaks || []).forEach(x => { if (!x.e) x.e = now; }); a.out = now; put('att', a); logAct(who, 'Checked out'); return send(res, 200, { me: hrMe(u) }); }
      const open = (a.breaks || []).find(x => !x.e); if (b.on && !open) a.breaks = [...(a.breaks || []), { s: now }]; else if (!b.on && open) open.e = now; put('att', a); HRACT[u.id] = now; return send(res, 200, { me: hrMe(u) }); }
    if (sub === 'req') { const e = myE(); const kind = ['leave', 'advance', 'fix'].includes(b.kind) ? b.kind : ''; if (!e || !kind) return send(res, 400, { error: 'Bad request' }); const r = { id: nextId('hrreq'), emp: e.id, name: e.name, kind, st: 'pending', at: bdNow(), reason: str(b.reason, 300) };
      if (kind === 'leave') { if (!/^\d{4}-\d{2}-\d{2}$/.test(b.from)) return send(res, 400, { error: 'Pick the leave dates.' }); r.from = b.from; r.to = /^\d{4}-\d{2}-\d{2}$/.test(b.to) && b.to >= b.from ? b.to : b.from; r.type = ['casual', 'sick', 'unpaid'].includes(b.type) ? b.type : 'casual'; }
      if (kind === 'advance') { r.amt = Math.round(num(b.amt)); if (r.amt <= 0) return send(res, 400, { error: 'Enter the amount.' }); }
      if (kind === 'fix') { if (!/^\d{4}-\d{2}-\d{2}$/.test(b.d)) return send(res, 400, { error: 'Pick the date.' }); r.d = b.d; r.inT = /^\d{2}:\d{2}$/.test(b.inT) ? b.inT : ''; r.outT = /^\d{2}:\d{2}$/.test(b.outT) ? b.outT : ''; if (!r.inT && !r.outT) return send(res, 400, { error: 'Enter the correct check-in or check-out time.' }); }
      put('hrreq', r); hrAlert('req' + r.id, e.id, e.name + ' sent a ' + ({ leave: 'leave', advance: 'salary advance', fix: 'attendance correction' })[kind] + ' request'); return send(res, 200, { ok: 1 }); }
    if (sub === 'taskdone') { const t = get('tasks', b.id); const e = myE(); if (!t || (!ad && (!e || t.emp !== e.id))) return send(res, 404, { error: 'Task not found' }); t.st = b.done ? 'done' : 'open'; t.doneAt = b.done ? bdNow() : ''; put('tasks', t); return send(res, 200, { ok: 1 }); }
    if (sub === 'soptick') { const s = get('sops', b.id); if (!s) return send(res, 404, { error: 'Not found' }); const k = 'sopday:' + today; const T = kget(k, {}) || {}; T[s.id] = T[s.id] || {}; if (b.on) T[s.id][+b.i] = { by: who, at: hmOf(Date.now()) }; else delete T[s.id][+b.i]; kset(k, T); return send(res, 200, { sops: sopToday() }); }
    if (!ad) return send(res, 403, { error: 'Only an admin can manage HR.' });
    if (sub === 'state') { const E = hrEmps(); const now = Date.now();
      const board = E.map(e => { const a = attGet(e.id, today); const s = dayStatus(e, today, C, a, now); const la = HRACT[e.uid] || 0; const idle = a && a.in && !a.out && !onBreak(a) && la ? Math.round((now - la) / 6e4) : 0;
        return { emp: e.id, name: e.name, role: e.role || '', dept: e.dept, st: a && a.in ? (a.out ? 'left' : onBreak(a) ? 'break' : idle >= (+C.idle || 20) ? 'idle' : 'working') : s.st, in: a && a.in ? hmOf(a.in) : '', out: a && a.out ? hmOf(a.out) : '', late: s.late || 0, br: s.br || 0, over: s.over || 0, work: s.work || 0, idle, lastAct: la, selfie: a && a.selfie || '', shift: hrShift(e, C).name, tl: a ? { in: a.in, out: a.out, breaks: a.breaks || [] } : null }; });
      const al = (kget('hralerts', []) || []).filter(x => dOf(x.at) === today).reverse();
      return send(res, 200, { cfg: C, emps: E, depts: all('depts'), shifts: all('shifts'), board, alerts: al, reqs: all('hrreq').filter(r => r.st === 'pending').length, ip: ipOf(req), today, perf: hrPerf(today, today), wsQR: QR.st === 'open' }); }
    if (sub === 'att') { const e = get('emps', b.emp); if (!e) return send(res, 404, { error: 'Employee not found' }); const mo = /^\d{4}-\d{2}$/.test(b.mo) ? b.mo : today.slice(0, 7); return send(res, 200, { emp: e, mo, cal: cal(e, mo), shift: hrShift(e, C) }); }
    if (sub === 'attall') { const mo = /^\d{4}-\d{2}$/.test(b.mo) ? b.mo : today.slice(0, 7); const E = hrEmps(); return send(res, 200, { mo, rows: E.map(e => { const c = cal(e, mo); return { emp: e.id, name: e.name, present: c.filter(x => x.st === 'present').length, absent: c.filter(x => x.st === 'absent').length, leave: c.filter(x => x.st === 'leave').length, late: c.filter(x => x.late).length, lateMin: c.reduce((s, x) => s + x.late, 0), over: c.filter(x => x.over).length, hours: Math.round(c.reduce((s, x) => s + x.work, 0) / 6) / 10, pend: c.filter(x => x.id && !x.appr).length, days: c }; }) }); }
    if (sub === 'attsave') { const e = get('emps', b.emp); if (!e || !/^\d{4}-\d{2}-\d{2}$/.test(b.d)) return send(res, 400, { error: 'Bad request' }); let a = attGet(e.id, b.d);
      if (b.clear) { if (a) del('att', a.id); logAct(who, 'Cleared attendance of ' + e.name + ' on ' + b.d); return send(res, 200, { ok: 1 }); }
      if (!/^\d{2}:\d{2}$/.test(b.in || '')) return send(res, 400, { error: 'Enter the check-in time (HH:MM).' }); const tin = msAt(b.d, b.in), tout = /^\d{2}:\d{2}$/.test(b.out || '') ? msAt(b.d, b.out) : 0; if (tout && tout <= tin) return send(res, 400, { error: 'Check-out must be after check-in.' });
      a = a || { id: nextId('att'), emp: e.id, d: b.d, breaks: [] }; a.in = tin; a.out = tout; const brm = Math.max(0, Math.round(num(b.br))); a.breaks = brm ? [{ s: tin + 60 * 6e4, e: tin + 60 * 6e4 + brm * 6e4, man: 1 }] : []; a.note = str(b.note, 200); a.appr = 1; a.edited = who; put('att', a); logAct(who, 'Edited attendance of ' + e.name + ' on ' + b.d); return send(res, 200, { ok: 1 }); }
    if (sub === 'attappr') { let n = 0; for (const a of attRange(String(b.mo || '') + '-01', String(b.mo || '') + '-31')) if (a.appr === 0 && (!b.emp || a.emp === +b.emp)) { a.appr = 1; put('att', a); n++; } logAct(who, 'Approved ' + n + ' attendance records'); return send(res, 200, { n }); }
    if (sub === 'empsave') { let e = b.id ? get('emps', b.id) : null; if (b.id && !e) return send(res, 404, { error: 'Not found' }); e = e || { id: nextId('emps'), uid: 0, name: '', joined: '', active: 1, incent: 1 };
      if (!e.uid && b.name !== undefined) e.name = str(b.name, 80); if (!e.name) return send(res, 400, { error: 'Enter the name.' });
      for (const k of ['phone']) if (b[k] !== undefined) e[k] = str(b[k], 20); for (const k of ['dept', 'shift']) if (b[k] !== undefined) e[k] = +b[k] || 0; if (b.salary !== undefined) e.salary = Math.max(0, Math.round(num(b.salary))); if (/^\d{4}-\d{2}-\d{2}$/.test(b.joined || '')) e.joined = b.joined; for (const k of ['active', 'incent']) if (b[k] !== undefined) e[k] = b[k] ? 1 : 0;
      put('emps', e); logAct(who, 'Saved employee ' + e.name); return send(res, 200, { ok: 1, id: e.id }); }
    if (sub === 'empdel') { const e = get('emps', b.id); if (!e || e.uid) return send(res, 400, { error: 'Staff with a login are removed from Staff & Roles.' }); del('emps', e.id); return send(res, 200, { ok: 1 }); }
    if (sub === 'deptsave') { const x = b.id ? get('depts', b.id) || {} : { id: nextId('depts') }; x.id = x.id || nextId('depts'); x.name = str(b.name, 60); if (!x.name) return send(res, 400, { error: 'Enter the name.' }); x.head = +b.head || 0; x.color = /^#[0-9a-f]{6}$/i.test(b.color || '') ? b.color : x.color || '#4f46e5'; put('depts', x); return send(res, 200, { ok: 1 }); }
    if (sub === 'deptdel') { del('depts', b.id); for (const e of all('emps').filter(e => e.dept === +b.id)) { e.dept = 0; put('emps', e); } return send(res, 200, { ok: 1 }); }
    if (sub === 'shiftsave') { const x = b.id ? get('shifts', b.id) || {} : {}; x.id = x.id || nextId('shifts'); x.name = str(b.name, 40); if (!x.name || !/^\d{2}:\d{2}$/.test(b.in || '') || !/^\d{2}:\d{2}$/.test(b.out || '')) return send(res, 400, { error: 'Enter the shift name, check-in and check-out time.' });
      x.in = b.in; x.out = b.out; x.off = (Array.isArray(b.off) ? b.off : []).map(Number).filter(n => n >= 0 && n <= 6); x.grace = b.grace === '' || b.grace == null ? '' : Math.max(0, Math.min(120, Math.round(num(b.grace)))); x.maxBreak = b.maxBreak === '' || b.maxBreak == null ? '' : Math.max(0, Math.min(240, Math.round(num(b.maxBreak)))); x.active = b.active === 0 ? 0 : 1; put('shifts', x); return send(res, 200, { ok: 1 }); }
    if (sub === 'shiftdel') { del('shifts', b.id); for (const e of all('emps').filter(e => e.shift === +b.id)) { e.shift = 0; put('emps', e); } return send(res, 200, { ok: 1 }); }
    if (sub === 'reqs') return send(res, 200, { reqs: all('hrreq').reverse().slice(0, 300) });
    if (sub === 'reqset') { const r = get('hrreq', b.id); if (!r || r.st !== 'pending') return send(res, 400, { error: 'Request not found or already handled.' }); r.st = b.ok ? 'approved' : 'rejected'; r.by = who; r.byAt = bdNow(); r.reply = str(b.reply, 200);
      if (r.st === 'approved' && r.kind === 'advance') { r.dedMo = /^\d{4}-\d{2}$/.test(b.dedMo || '') ? b.dedMo : today.slice(0, 7); put('expenses', { id: nextId('expenses'), date: today, cat: 'Salary', src: 'Salary advance — ' + r.name, usd: 0, bdt: r.amt, by: who }); }
      if (r.st === 'approved' && r.kind === 'fix') { const e = get('emps', r.emp); let a = attGet(r.emp, r.d) || { id: nextId('att'), emp: r.emp, d: r.d, breaks: [], in: 0, out: 0 }; if (r.inT) a.in = msAt(r.d, r.inT); if (r.outT) a.out = msAt(r.d, r.outT); if (!a.in) a.in = a.out - 60 * 6e4; a.appr = 1; a.note = 'Corrected on request'; put('att', a); }
      put('hrreq', r); logAct(who, (b.ok ? 'Approved ' : 'Rejected ') + r.kind + ' request of ' + r.name); const e2 = get('emps', r.emp); if (e2 && e2.phone && phoneFrom(e2.phone)) hrNotify(e2.phone, 'REENLO: আপনার ' + ({ leave: 'ছুটির', advance: 'অগ্রিম বেতনের', fix: 'হাজিরা সংশোধনের' })[r.kind] + ' অনুরোধ ' + (b.ok ? 'অনুমোদিত হয়েছে ✅' : 'বাতিল হয়েছে') + (r.reply ? ' — ' + r.reply : '')).catch(() => { }); return send(res, 200, { ok: 1 }); }
    if (sub === 'perf') { const from = /^\d{4}-\d{2}-\d{2}$/.test(b.from) ? b.from : today, to = /^\d{4}-\d{2}-\d{2}$/.test(b.to) ? b.to : today; return send(res, 200, { from, to, rows: hrPerf(from, to) }); }
    if (sub === 'pay') { const mo = /^\d{4}-\d{2}$/.test(b.mo) ? b.mo : today.slice(0, 7); const id = +mo.replace('-', ''); let P = get('payrolls', id);
      if (b.gen || !P) { const rows = payCalc(mo, P ? P.rows : []); if (P && P.st === 'final') return send(res, 400, { error: 'This month is already final.' }); if (b.gen) { P = { id, mo, st: 'draft', rows, at: bdNow() }; put('payrolls', P); } else P = { id, mo, st: 'preview', rows }; }
      return send(res, 200, { pay: P, months: all('payrolls').map(x => ({ mo: x.mo, st: x.st })) }); }
    if (sub === 'payrow') { const P = get('payrolls', +String(b.mo || '').replace('-', '')); if (!P || P.st === 'final') return send(res, 400, { error: 'Create the payroll first (or it is already final).' }); const r = P.rows.find(x => x.emp === +b.emp); if (!r) return send(res, 404, { error: 'Not found' });
      if (b.extra !== undefined) r.extra = Math.round(num(b.extra)); if (b.deduct !== undefined) r.deduct = Math.round(num(b.deduct)); if (b.note !== undefined) r.note = str(b.note, 120); P.rows = payCalc(P.mo, P.rows); put('payrolls', P); return send(res, 200, { pay: P }); }
    if (sub === 'payfinal') { const P = get('payrolls', +String(b.mo || '').replace('-', '')); if (!P) return send(res, 404, { error: 'Not found' }); P.rows = payCalc(P.mo, P.rows); P.st = 'final'; P.finalAt = bdNow(); put('payrolls', P); logAct(who, 'Finalised payroll ' + P.mo); return send(res, 200, { pay: P }); }
    if (sub === 'payopen') { const P = get('payrolls', +String(b.mo || '').replace('-', '')); if (!P) return send(res, 404, { error: 'Not found' }); if (P.rows.some(r => r.paid)) return send(res, 400, { error: 'Someone is already marked paid — undo the payments first.' }); P.st = 'draft'; put('payrolls', P); return send(res, 200, { pay: P }); }
    if (sub === 'paypaid') { const P = get('payrolls', +String(b.mo || '').replace('-', '')); if (!P || P.st !== 'final') return send(res, 400, { error: 'Finalise the payroll first.' }); const r = P.rows.find(x => x.emp === +b.emp); if (!r) return send(res, 404, { error: 'Not found' });
      if (b.undo) { if (r.exp) del('expenses', r.exp); r.paid = 0; r.paidAt = ''; r.method = ''; r.exp = 0; }
      else if (!r.paid) { r.paid = r.net; r.paidAt = bdNow(); r.method = str(b.method, 30) || 'Cash'; const ex = { id: nextId('expenses'), date: today, cat: 'Salary', src: 'Salary ' + P.mo + ' — ' + r.name + ' (' + r.method + ')', usd: 0, bdt: r.net, by: who }; put('expenses', ex); r.exp = ex.id; }
      put('payrolls', P); return send(res, 200, { pay: P }); }
    if (sub === 'sops') return send(res, 200, { sops: sopToday(), auto: SOP_AUTO });
    if (sub === 'sopsave') { const x = b.id ? get('sops', b.id) || {} : {}; x.id = x.id || nextId('sops'); x.name = str(b.name, 80); if (!x.name) return send(res, 400, { error: 'Enter the name.' }); x.dept = +b.dept || 0; x.on = b.on === 0 ? 0 : 1; x.steps = (Array.isArray(b.steps) ? b.steps : []).slice(0, 30).map(s => ({ t: str(s.t, 160), auto: SOP_AUTO[s.auto] ? s.auto : '' })).filter(s => s.t); put('sops', x); return send(res, 200, { sops: sopToday() }); }
    if (sub === 'sopdel') { del('sops', b.id); return send(res, 200, { sops: sopToday() }); }
    if (sub === 'tasks') return send(res, 200, { tasks: all('tasks').reverse() });
    if (sub === 'tasksave') { const x = b.id ? get('tasks', b.id) || {} : { st: 'open', by: who, at: bdNow() }; x.id = x.id || nextId('tasks'); x.title = str(b.title, 200); if (!x.title) return send(res, 400, { error: 'Write the task.' }); x.note = str(b.note, 500); x.emp = +b.emp || 0; x.due = /^\d{4}-\d{2}-\d{2}$/.test(b.due || '') ? b.due : ''; put('tasks', x);
      const e = get('emps', x.emp); if (!b.id && e && e.phone && b.notify) hrNotify(e.phone, 'REENLO নতুন কাজ: ' + x.title + (x.due ? ' (শেষ সময় ' + x.due + ')' : '')).catch(() => { }); return send(res, 200, { ok: 1 }); }
    if (sub === 'taskdel') { del('tasks', b.id); return send(res, 200, { ok: 1 }); }
    if (sub === 'cfg') { const n = { ...(kget('hr', {}) || {}) }; const x = b.cfg || {};
      for (const k of ['req', 'blockBreak', 'autoOut', 'autoBreak', 'approval']) if (x[k] !== undefined) n[k] = x[k] ? 1 : 0;
      for (const [k, lo, hi] of [['idle', 0, 240], ['grace', 0, 120], ['maxBreak', 0, 300]]) if (x[k] !== undefined) n[k] = Math.max(lo, Math.min(hi, Math.round(num(x[k]))));
      for (const k of ['in', 'out']) if (/^\d{2}:\d{2}$/.test(x[k] || '')) n[k] = x[k]; if (Array.isArray(x.off)) n.off = x.off.map(Number).filter(v => v >= 0 && v <= 6);
      if (x.proof) n.proof = { ...C.proof, selfie: x.proof.selfie ? 1 : 0, geo: x.proof.geo ? 1 : 0, wifi: x.proof.wifi ? 1 : 0, lat: num(x.proof.lat), lng: num(x.proof.lng), radius: Math.max(30, Math.min(5000, Math.round(num(x.proof.radius) || 200))), ips: (Array.isArray(x.proof.ips) ? x.proof.ips : String(x.proof.ips || '').split(/[\s,]+/)).map(s => str(s, 60)).filter(Boolean).slice(0, 20) };
      if (x.cut) n.cut = { absent: x.cut.absent ? 1 : 0, lateN: Math.max(0, Math.min(30, Math.round(num(x.cut.lateN)))) };
      if (x.inc) n.inc = { perConf: Math.max(0, num(x.inc.perConf)), perDel: Math.max(0, num(x.inc.perDel)), retCut: Math.max(0, num(x.inc.retCut)), rate: Math.max(0, Math.min(100, num(x.inc.rate))), bonus: Math.max(0, num(x.inc.bonus)) };
      if (x.alerts) n.alerts = { late: x.alerts.late ? 1 : 0, absent: x.alerts.absent ? 1 : 0, overBreak: x.alerts.overBreak ? 1 : 0 };
      if (x.sum) n.sum = { on: x.sum.on ? 1 : 0, phone: str(x.sum.phone, 20), time: /^\d{2}:\d{2}$/.test(x.sum.time || '') ? x.sum.time : '22:00' };
      if (x.assign) n.assign = { on: x.assign.on ? 1 : 0, roles: (Array.isArray(x.assign.roles) ? x.assign.roles : []).filter(r => ROLES[r]) };
      if (Array.isArray(x.holidays)) n.holidays = x.holidays.filter(h => h && /^\d{4}-\d{2}-\d{2}$/.test(h.d)).map(h => ({ d: h.d, name: str(h.name, 60) || 'Holiday' })).sort((a, b) => a.d.localeCompare(b.d)).slice(0, 200);
      kset('hr', n); logAct(who, 'Updated HR settings'); return send(res, 200, { cfg: hcfg() }); }
    if (sub === 'sumtest') { try { await hrNotify(b.phone || C.sum.phone, hrSummary(today)); return send(res, 200, { ok: 1, text: hrSummary(today) }); } catch (e) { return send(res, 400, { error: e.message, text: hrSummary(today) }); } }
    return send(res, 404, { error: 'Unknown' }); }
  if (parts[0] === 'inbox') { if (!need('orders')) return; const sub = parts[1]; const C = aicfg();
    const pubChat = c => ({ id: c.id, ch: c.ch, name: c.name, phone: c.phone, at: c.at, last: c.last, unread: c.unread || 0, mode: c.mode || '', human: c.human || 0, hreason: c.hreason || '', orders: c.orders || [], sug: c.sug || '', aiErr: c.aiErr || '', win: c.win || 0, eff: aiMode(c, C) });
    if (sub === 'list') { const f = str(b.f, 10), qq = str(b.q, 60).toLowerCase(); let L = db.prepare("SELECT data FROM docs WHERE col='chats' ORDER BY json_extract(data,'$.at') DESC LIMIT 400").all().map(r => J(r.data));
      const cnt = { all: L.length, unread: L.filter(c => c.unread).length, human: L.filter(c => c.human).length };
      if (f === 'unread') L = L.filter(c => c.unread); else if (f === 'human') L = L.filter(c => c.human); else if (['fb', 'wa', 'qr'].includes(f)) L = L.filter(c => c.ch === f);
      if (qq) L = L.filter(c => ((c.name || '') + ' ' + (c.phone || '') + ' ' + (c.last || '')).toLowerCase().includes(qq));
      return send(res, 200, { chats: L.slice(0, 200).map(pubChat), cnt, ch: { fb: C.ch.fb.on, wa: C.ch.wa.on, qr: C.ch.qr.on }, ready: aiReady(C), qr: QR.st, rev: kget('chatRev', 0) || 0 }); }
    if (sub === 'example') { const q2 = str(b.q, 800), a2 = str(b.a, 1500); if (!q2 || !a2) return send(res, 400, { error: 'Nothing to save.' }); const cur = kget('aibot', {}) || {}; cur.examples = [...(Array.isArray(cur.examples) ? cur.examples : []), { q: q2, a: a2, at: bdNow() }].slice(-60); kset('aibot', cur); logAct(who, 'Saved an AI training example'); return send(res, 200, { ok: 1 }); }
    const c = get('chats', b.id); if (!c) return send(res, 404, { error: 'Chat not found' });
    if (sub === 'thread') { if (c.unread) { c.unread = 0; put('chats', c); chatRev(); } return send(res, 200, { chat: pubChat(c), msgs: cmsgs(c.id, 150), busy: !!AIBUSY[c.id] }); }
    if (sub === 'send') { const t = str(b.text, 1900); if (!t && !b.img) return send(res, 400, { error: 'Write a message first.' }); try { await chSend(c, { text: t, img: str(b.img, 500) }, b.ai ? 'AI' : who); } catch (e) { return send(res, 400, { error: e.message }); } return send(res, 200, { ok: 1 }); }
    if (sub === 'suggest') { if (!aiReady(C)) return send(res, 400, { error: 'Add the AI key first (AI Assistant → Setup).' }); try { const r = await aiRun(c.id, 'suggest'); return send(res, 200, { text: (r && r.text) || '' }); } catch (e) { return send(res, 400, { error: e.message }); } }
    if (sub === 'airun') { if (!aiReady(C)) return send(res, 400, { error: 'Add the AI key first (AI Assistant → Setup).' }); const x = get('chats', c.id); x.human = 0; x.staffAt = 0; put('chats', x); try { const r = await aiRun(c.id, 'auto'); return send(res, 200, { ok: 1, text: (r && r.text) || '' }); } catch (e) { return send(res, 400, { error: e.message }); } }
    if (sub === 'set') { if (b.mode !== undefined) c.mode = ['', 'auto', 'suggest', 'off'].includes(b.mode) ? b.mode : ''; if (b.human !== undefined) { c.human = b.human ? 1 : 0; if (!c.human) c.hreason = ''; } if (b.phone !== undefined) { const ph = phoneFrom(b.phone); if (b.phone && !ph) return send(res, 400, { error: 'Enter an 11-digit number (01XXXXXXXXX).' }); c.phone = ph; } if (b.name !== undefined) c.name = str(b.name, 80); if (b.sug !== undefined) c.sug = ''; if (b.read !== undefined) c.unread = b.read ? 0 : 1;
      c.aiErr = ''; put('chats', c); chatRev(); return send(res, 200, { chat: pubChat(c) }); }
    return send(res, 404, { error: 'Unknown' }); }
  if (parts[0] === 'aibot') { if (!need('orders')) return; const sub = parts[1];
    const state = () => { const C = aicfg(); const mk = mcfg(); return { gmodels: kget('gmodels', []) || [], cfg: { ...C, key: C.key ? '••••' + C.key.slice(-4) : '', okey: C.okey ? '••••' + C.okey.slice(-4) : '', gkey: C.gkey ? '••••' + C.gkey.slice(-4) : '', fb: { ...C.fb, token: C.fb.token ? '••••' + C.fb.token.slice(-6) : '', secret: C.fb.secret ? '••••' + C.fb.secret.slice(-4) : '' } }, hook: originOf(req) + '/api/fb/webhook', waHook: originOf(req) + '/api/wa/webhook', qr: { st: QR.st, me: QR.me }, wa: { ready: !!(mk.wa.token && mk.wa.phoneId) }, ready: aiReady(C), stats: (() => { const since = Date.now() - 7 * 864e5; const r = db.prepare("SELECT json_extract(data,'$.by') by, COUNT(*) n FROM docs WHERE col='cmsg' AND json_extract(data,'$.d')='out' AND json_extract(data,'$.at')>? GROUP BY by").all(since); const ai = r.filter(x => x.by === 'AI').reduce((a, x) => a + x.n, 0); return { ai, staff: r.reduce((a, x) => a + x.n, 0) - ai, orders: all('orders').filter(o => o.camp === 'ai-chat' && o.date >= new Date(since + 6 * 3600e3).toISOString().slice(0, 10)).length, chats: db.prepare("SELECT COUNT(*) n FROM docs WHERE col='chats' AND json_extract(data,'$.at')>?").get(since).n }; })() }; };
    if (sub === 'state') return send(res, 200, state());
    if (sub === 'test') { const C = aicfg(); if (!aiReady(C)) return send(res, 400, { error: 'Add the AI key first (Setup tab).' }); const L = (Array.isArray(b.msgs) ? b.msgs : []).slice(-30).map((x, i) => ({ id: i, d: x.d === 'out' ? 'out' : 'in', t: str(x.t, 1500), at: 0 }));
      const fake = { id: 0, ch: b.ch === 'wa' ? 'qr' : 'fb', name: str(b.name, 60), phone: phoneFrom(b.phone), orders: [] };
      try { const r = await aiReply(C, fake, L, 'auto', true); return send(res, 200, { text: r.text, used: (r.used || []).map(x => ({ name: x.name, input: x.input, out: x.out })) }); } catch (e) { return send(res, 400, { error: e.message }); } }
    if (u.role !== 'admin') return send(res, 403, { error: 'Only an admin can change the AI assistant.' });
    if (sub === 'save') { const cur = kget('aibot', {}) || {}; const C = aicfg(); const n = { ...cur };
      if (b.provider !== undefined) n.provider = ['openai', 'gemini'].includes(b.provider) ? b.provider : 'anthropic'; if (b.key) n.key = str(b.key, 300); if (b.okey) n.okey = str(b.okey, 300); if (b.gkey) n.gkey = str(b.gkey, 300); if (b.clearKey) { n.key = ''; n.okey = ''; n.gkey = ''; } if (b.gmodel !== undefined) n.gmodel = str(b.gmodel, 100).replace(/^models\//, '') || AI_DEF.gmodel;
      if (b.model !== undefined) n.model = str(b.model, 80) || AI_DEF.model; if (b.omodel !== undefined) n.omodel = str(b.omodel, 80);
      if (b.ch) { n.ch = { ...C.ch }; for (const k of ['fb', 'qr', 'wa']) if (b.ch[k]) { n.ch[k] = { ...C.ch[k] }; if (b.ch[k].on !== undefined) n.ch[k].on = b.ch[k].on ? 1 : 0; if (['off', 'suggest', 'auto'].includes(b.ch[k].ai)) n.ch[k].ai = b.ch[k].ai; } }
      if (b.fb) { n.fb = { ...C.fb }; for (const k of ['page', 'name']) if (b.fb[k] !== undefined) n.fb[k] = str(b.fb[k], 120); if (b.fb.token) n.fb.token = str(b.fb.token, 600); if (b.fb.secret) n.fb.secret = str(b.fb.secret, 120); if (b.fb.verify) n.fb.verify = str(b.fb.verify, 80); }
      for (const k of ['persona', 'rules', 'know']) if (b[k] !== undefined) n[k] = str(b[k], 8000) || AI_DEF[k];
      if (Array.isArray(b.examples)) n.examples = b.examples.slice(0, 60).map(x => ({ q: str(x.q, 800), a: str(x.a, 1500), at: str(x.at, 20) })).filter(x => x.q && x.a);
      for (const k of ['order', 'photos']) if (b[k] !== undefined) n[k] = b[k] ? 1 : 0; if (b.maxDisc !== undefined) n.maxDisc = Math.max(0, Math.min(5000, Math.round(num(b.maxDisc)))); if (b.delay !== undefined) n.delay = Math.max(2, Math.min(60, Math.round(num(b.delay)))); if (b.pause !== undefined) n.pause = Math.max(0, Math.min(1440, Math.round(num(b.pause))));
      kset('aibot', n); logAct(who, 'Updated the AI assistant'); return send(res, 200, state()); }
    if (sub === 'coach') { const C = aicfg(); if (!aiReady(C)) return send(res, 400, { error: 'Add the AI key first (Setup tab).' }); const M = (Array.isArray(b.msgs) ? b.msgs : []).slice(-20).map(x => ({ role: x.d === 'out' ? 'assistant' : 'user', content: str(x.t, 2000) })).filter(x => x.content); while (M.length && M[0].role !== 'user') M.shift(); if (!M.length) return send(res, 400, { error: 'Say something first.' });
      const sys = `You help the owner of REENLO (a Bangladeshi bag brand) train its AI sales assistant, which chats with customers on WhatsApp and Messenger. The owner gives instructions in Bangla or English, by text or voice (voice typing can have small mistakes — understand the meaning).\nYour job: understand what the owner wants the sales assistant to know or do, reply briefly in the owner's language (Bangla if they write Bangla) confirming exactly what you understood or asking one short question if it is unclear, and call save_training with the new items written clearly in Bangla so the sales assistant can follow them. Use rules for behaviour (what to do or not do), knowledge for facts about the business, examples for a sample customer message and the ideal reply, persona only if the owner wants to change the overall tone or personality (write the full new personality). Do not invent prices or facts the owner did not give. If the owner just chats or asks a question, answer without calling the tool.\n\nWhat the assistant already knows:\nPERSONALITY: ${C.persona}\nRULES:\n${C.rules}\nKNOWLEDGE:\n${C.know}\nEXAMPLES: ${(C.examples || []).length}\nProducts, prices and stock are read live from the website automatically.`;
      const tool = { name: 'save_training', description: 'Propose new training for the sales assistant (the owner will confirm).', schema: { type: 'object', properties: { rules: { type: 'array', items: { type: 'string' } }, knowledge: { type: 'array', items: { type: 'string' } }, examples: { type: 'array', items: { type: 'object', properties: { customer: { type: 'string' }, reply: { type: 'string' } }, required: ['customer', 'reply'] } }, persona: { type: 'string' } } } };
      try { let text = '', prop = null;
        if (C.provider === 'anthropic') { const j = await aiPost(C, { model: C.model || 'claude-haiku-5-5', max_tokens: 1200, system: sys, messages: M, tools: [{ name: tool.name, description: tool.description, input_schema: tool.schema }] }); for (const bl of j.content || []) { if (bl.type === 'text') text += bl.text; if (bl.type === 'tool_use') prop = bl.input; } }
        else { const gm = C.provider === 'gemini'; const j = await aiPost(C, { model: gm ? C.gmodel : C.omodel, messages: [{ role: 'system', content: sys }, ...M], tools: [{ type: 'function', function: { name: tool.name, description: tool.description, parameters: tool.schema } }], ...(gm ? { max_tokens: 1500 } : { max_completion_tokens: 1200 }) }); const mm = ((j.choices || [])[0] || {}).message || {}; text = mm.content || ''; const tc = (mm.tool_calls || [])[0]; if (tc) { try { prop = JSON.parse(tc.function.arguments || '{}'); } catch (e) { } } }
        if (prop) prop = { rules: (prop.rules || []).map(x => str(x, 400)).filter(Boolean).slice(0, 10), knowledge: (prop.knowledge || []).map(x => str(x, 600)).filter(Boolean).slice(0, 10), examples: (prop.examples || []).map(x => ({ q: str(x.customer, 600), a: str(x.reply, 1200) })).filter(x => x.q && x.a).slice(0, 10), persona: str(prop.persona, 3000) };
        if (prop && !prop.rules.length && !prop.knowledge.length && !prop.examples.length && !prop.persona) prop = null;
        if (!text) text = prop ? 'বুঝেছি — নিচের বিষয়গুলো শিখিয়ে রাখব। ঠিক থাকলে Save চাপুন।' : 'বুঝেছি।';
        return send(res, 200, { text: aiClean(text), prop }); } catch (e) { return send(res, 400, { error: e.message }); } }
    if (sub === 'coachsave') { const cur = kget('aibot', {}) || {}; const C = aicfg(); const add = (txt, L) => { const base = String(txt || '').trim(); const lines = L.map(x => '- ' + str(x, 600).replace(/^[-•]\s*/, '')).filter(x => !base.includes(x.slice(2))); return lines.length ? (base ? base + '\n' : '') + lines.join('\n') : base; };
      const rules = Array.isArray(b.rules) ? b.rules : [], know = Array.isArray(b.knowledge) ? b.knowledge : [], ex = Array.isArray(b.examples) ? b.examples : [];
      cur.rules = add(C.rules, rules).slice(0, 8000); cur.know = add(C.know, know).slice(0, 8000); if (ex.length) cur.examples = [...C.examples, ...ex.map(x => ({ q: str(x.q, 800), a: str(x.a, 1500), at: bdNow() })).filter(x => x.q && x.a)].slice(-60); if (str(b.persona, 3000)) cur.persona = str(b.persona, 3000);
      kset('aibot', cur); logAct(who, 'Trained the AI assistant by chat'); return send(res, 200, state()); }
    if (sub === 'gmodels') { const C = aicfg(); const key = str(b.gkey, 300) || C.gkey; if (!key) return send(res, 400, { error: 'Paste the Gemini API key first.' }); const out = []; let tok = '';
      try { for (let i = 0; i < 10; i++) { const r = await fetch(GEM_BASE() + '/v1beta/models?pageSize=1000' + (tok ? '&pageToken=' + encodeURIComponent(tok) : ''), { headers: { 'x-goog-api-key': key }, signal: AbortSignal.timeout(20000) }); const j = await r.json().catch(() => ({})); if (!r.ok || j.error) throw new Error((j.error && j.error.message) || 'HTTP ' + r.status);
          for (const x of j.models || []) { const id = String(x.name || '').replace(/^models\//, ''); if (!/gemini|gemma/i.test(id) || !(x.supportedGenerationMethods || []).includes('generateContent') || /tts|image|embedding|live|audio|veo|imagen|robotics|transcribe|translate|omni|lyria|aqa|computer-use/i.test(id)) continue; out.push({ id, name: x.displayName || id, desc: String(x.description || '').slice(0, 160), preview: /preview|exp/i.test(id) ? 1 : 0 }); }
          tok = j.nextPageToken || ''; if (!tok) break; } }
      catch (e) { return send(res, 400, { error: 'Could not load Gemini models: ' + (e.name === 'TimeoutError' ? 'timed out' : e.message) }); }
      out.sort((a, b) => a.preview - b.preview || b.id.localeCompare(a.id)); kset('gmodels', out); if (str(b.gkey, 300)) { const cur = kget('aibot', {}) || {}; cur.gkey = str(b.gkey, 300); cur.provider = 'gemini'; kset('aibot', cur); } return send(res, 200, { ...state(), msg: out.length + ' Gemini models found' }); }
    if (sub === 'fbtest') { const C = aicfg(); if (!C.fb.token) return send(res, 400, { error: 'Add the Page access token first.' }); try { const r = await fetch(GRAPH() + '/v22.0/me?fields=id,name&access_token=' + encodeURIComponent(C.fb.token), { signal: AbortSignal.timeout(15000) }); const j = await r.json(); if (j.error) throw new Error(j.error.message); const cur = kget('aibot', {}) || {}; cur.fb = { ...C.fb, page: j.id, name: j.name }; kset('aibot', cur); return send(res, 200, { ...state(), msg: 'Connected to the Page “' + j.name + '”' }); } catch (e) { return send(res, 400, { error: 'Facebook: ' + e.message }); } }
    return send(res, 404, { error: 'Unknown' }); }
  if (parts[0] === 'posts') { if (!need('content') || deny('blog')) return;
    if (!parts[1]) return send(res, 200, { posts: all('posts').sort((a, b) => b.id - a.id), postsUrl: CANON() + '/blog' });
    if (parts[1] === 'render') return send(res, 200, { html: blogMd(b.body) });
    if (parts[2] === 'delete') { const x = get('posts', parts[1]); if (x) { del('posts', x.id); logAct(who, 'Deleted blog post ' + x.title); } return send(res, 200, { ok: 1 }); }
    const old = parts[1] === 'new' ? null : get('posts', parts[1]); if (parts[1] !== 'new' && !old) return send(res, 404, { error: 'Not found' });
    const title = str(b.title, 140).trim(); if (!title) return send(res, 400, { error: 'Please add a title.' });
    const slug = slugify(str(b.slug, 90) || title).slice(0, 80) || ('post-' + Date.now());
    if (/^\d+$/.test(slug)) return send(res, 400, { error: 'The web address needs at least one letter.' });
    if (all('posts').some(y => y.slug === slug && (!old || y.id !== old.id))) return send(res, 400, { error: 'Another post already uses this web address. Please choose a different one.' });
    const st = b.st === 'pub' ? 'pub' : 'draft';
    const x = { ...(old || { id: nextId('posts') }), title, slug, ex: str(b.ex, 300).trim(), img: okImg(str(b.img, 300)), body: str(b.body, 60000), pids: (Array.isArray(b.pids) ? b.pids : []).map(v => Math.round(num(v))).filter(v => v > 0 && get('products', v)).slice(0, 12), seoT: str(b.seoT, 90).trim(), seoD: str(b.seoD, 200).trim(), st, date: (old && old.date && old.st === 'pub') ? old.date : (st === 'pub' ? bdToday() : (old && old.date) || ''), upd: bdToday() };
    put('posts', x); logAct(who, (old ? 'Edited' : 'Added') + ' blog post ' + x.title); return send(res, 200, x); }
  if (parts[0] === 'seo') { if (!need('content')) return; const c = seoCfg(); const o = {}; for (const k of Object.keys(SEO_DEF)) o[k] = k in b ? str(b[k], k === 'homeD' ? 220 : 160) : c[k];
    o.canon = String(o.canon || '').toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/[^a-z0-9.-]/g, ''); for (const k of ['fb', 'ig', 'yt', 'tt']) if (o[k] && !/^https:\/\//.test(o[k])) o[k] = ''; o.gsc = o.gsc.replace(/.*content="([^"]+)".*/, '$1').replace(/[^\w-]/g, ''); o.bing = o.bing.replace(/.*content="([^"]+)".*/, '$1').replace(/[^\w-]/g, '');
    kset('seo', o); logAct(who, 'Updated SEO settings'); return send(res, 200, o); }
  if (parts[0] === 'tfa') { if (u.id !== founderId()) return send(res, 403, { error: 'Only the founder can change two-step verification.' }); const t = tfaGet(); const sub = parts[1];
    if (sub === 'setup') { if (t.on) return send(res, 400, { error: 'Two-step verification is already on.' }); const sec = b32enc(crypto.randomBytes(20)); kset('tfa_pending', encS(sec)); return send(res, 200, { secret: sec, uri: 'otpauth://totp/' + encodeURIComponent('REENLO Admin:' + u.email) + '?secret=' + sec + '&issuer=' + encodeURIComponent('REENLO Admin') + '&digits=6&period=30' }); }
    if (sub === 'enable') { const sec = decS(kget('tfa_pending', '')); if (!sec) return send(res, 400, { error: 'Start again: press “Turn on” to get a new QR code.' }); if (!totpOk(sec, b.code)) return send(res, 400, { error: 'That code is not right. Type the 6-digit code shown in the app now.' });
      const codes = tfaCodes(); kset('tfa', { on: 1, secret: encS(sec), codes: codes.map(c => sha2(c.replace(/-/g, ''))), trusted: [], since: bdNow() }); kset('tfa_pending', ''); logAct(who, 'Turned on two-step verification'); return send(res, 200, { codes }); }
    if (!t.on) return send(res, 400, { error: 'Two-step verification is off.' });
    if (sub === 'disable' || sub === 'codes') { if (!checkPw(String(b.password || ''), (db.prepare('SELECT hash FROM users WHERE id=?').get(u.id) || {}).hash || '')) return send(res, 401, { error: 'Wrong password.' }); if (!tfaCheck(b.code)) return send(res, 401, { error: 'Wrong 6-digit code.' });
      if (sub === 'disable') { kset('tfa', { on: 0 }); logAct(who, 'Turned off two-step verification'); return send(res, 200, { ok: 1 }); }
      const codes = tfaCodes(); const t2 = tfaGet(); t2.codes = codes.map(c => sha2(c.replace(/-/g, ''))); kset('tfa', t2); logAct(who, 'Made new backup codes'); return send(res, 200, { codes }); }
    if (sub === 'forget') { t.trusted = []; kset('tfa', t); logAct(who, 'Signed out remembered devices (2-step)'); return send(res, 200, { ok: 1 }); }
    return send(res, 404, { error: 'Not found' }); }
  if (parts[0] === 'comm') { if (u.role !== 'admin') return send(res, 403, { error: 'Only the owner can change commission rules.' }); const per = {}; for (const [k, v] of Object.entries(b.per || {}).slice(0, 80)) { const a = num(v && v.amt), pc = num(v && v.pct); if (a > 0 || pc > 0) per[str(k, 60)] = { amt: Math.max(0, a), pct: Math.min(100, Math.max(0, pc)) }; }
    const c = { on: b.on ? 1 : 0, mode: b.mode === 'pct' ? 'pct' : 'fixed', amt: Math.max(0, num(b.amt)), pct: Math.min(100, Math.max(0, num(b.pct))), ret: b.ret ? 1 : 0, target: Math.max(0, Math.round(num(b.target))), bonus: Math.max(0, num(b.bonus)), per }; kset('comm', c); logAct(who, 'Updated commission rules'); return send(res, 200, c); }
  if (parts[0] === 'guard') { if (!need('orders')) return; const sub = parts[1];
    const lists = () => ({ phone: kget('blocked', []) || [], ip: kget('blockedIp', []) || [], dev: kget('blockedDev', []) || [] });
    const stats = () => { const since = new Date(Date.now() + 6 * 3600e3 - 7 * 864e5).toISOString().slice(0, 10); const r = db.prepare("SELECT json_extract(data,'$.act') a, COUNT(*) n FROM docs WHERE col='guardlog' AND json_extract(data,'$.at')>=? GROUP BY a").all(since); return Object.fromEntries(r.map(x => [x.a, x.n])); };
    const state = () => ({ cfg: gguard(), lists: lists(), stats: stats(), fx: { on: !!(fxCfg().on && fxCfg().key), provider: fxCfg().provider }, sms: (() => { const c = mcfg(); return !!(c.sms.on && (c.sms.key || c.sms.url)) || QR.st === 'open'; })() });
    if (sub === 'state') return send(res, 200, state());
    if (sub === 'log') { const q = str(b.q, 40).toLowerCase(), act = str(b.act, 12), page = Math.max(0, num(b.page)); let L = db.prepare("SELECT data FROM docs WHERE col='guardlog' ORDER BY id DESC LIMIT 3000").all().map(r => J(r.data));
      if (act) L = L.filter(x => x.act === act); if (q) L = L.filter(x => (x.phone + ' ' + x.name + ' ' + x.ip + ' ' + x.reason).toLowerCase().includes(q)); return send(res, 200, { total: L.length, rows: L.slice(page * 50, page * 50 + 50) }); }
    if (sub === 'list') { const t = { phone: 'blocked', ip: 'blockedIp', dev: 'blockedDev' }[b.type]; if (!t) return send(res, 400, { error: 'Bad type' }); let L = kget(t, []) || [];
      const vals = String(b.value || '').split(/[\s,;]+/).map(x => x.trim()).filter(Boolean).map(x => b.type === 'phone' ? wPhone(x) : x.slice(0, 64));
      if (b.remove) L = L.filter(x => !vals.includes(x)); else { for (const v of vals) { if (b.type === 'phone' && !/^01[3-9]\d{8}$/.test(v)) return send(res, 400, { error: v + ' is not a valid number (01XXXXXXXXX).' }); if (!L.includes(v)) L.push(v); } }
      kset(t, L.slice(-20000)); logAct(who, (b.remove ? 'Unblocked ' : 'Blocked ') + b.type + ' ' + vals.join(', ')); return send(res, 200, state()); }
    if (u.role !== 'admin') return send(res, 403, { error: 'Only admins can change order protection.' });
    if (sub === 'save') { const G = gguard(); const n = v => Math.max(0, Math.min(60 * 24 * 60, Math.round(num(v))));
      if (b.dup) for (const k of ['phone', 'sku', 'ip', 'dev']) if (b.dup[k]) { if (b.dup[k].min !== undefined) G.dup[k].min = n(b.dup[k].min); if (b.dup[k].msg !== undefined) G.dup[k].msg = str(b.dup[k].msg, 400) || GUARD_DEF.dup[k].msg; }
      if (b.incDays !== undefined) G.incDays = Math.max(0, Math.min(30, num(b.incDays))); if (b.blockMsg !== undefined) G.blockMsg = str(b.blockMsg, 400) || GUARD_DEF.blockMsg;
      if (b.shield) { const s = b.shield; if (s.on !== undefined) G.shield.on = s.on ? 1 : 0; if (['allow', 'otp', 'block'].includes(s.noData)) G.shield.noData = s.noData; if (s.msg !== undefined) G.shield.msg = str(s.msg, 400) || GUARD_DEF.shield.msg;
        if (Array.isArray(s.rules)) G.shield.rules = s.rules.slice(0, 20).map((r, i) => ({ id: i + 1, min: Math.max(1, Math.min(10000, Math.round(num(r.min)))), rate: Math.max(0, Math.min(100, Math.round(num(r.rate)))), act: ['block', 'otp', 'allow'].includes(r.act) ? r.act : 'block' })); }
      if (b.otp) { const o = b.otp; if (o.on !== undefined) G.otp.on = o.on ? 1 : 0; if (o.newCust !== undefined) G.otp.newCust = o.newCust ? 1 : 0; if (o.max !== undefined) G.otp.max = Math.max(1, Math.min(10, Math.round(num(o.max)))); if (o.text !== undefined) { const t = str(o.text, 300); G.otp.text = t.includes('{code}') ? t : GUARD_DEF.otp.text; } }
      if (b.merge !== undefined) G.merge = b.merge ? 1 : 0;
      kset('guard', G); logAct(who, 'Updated order protection'); return send(res, 200, state()); }
    if (sub === 'mergenow') { let n = 0; const groups = {}; for (const o of all('orders')) if (MERGE_ST.includes(o.status) && !o.cn && o.pay !== 'ssl' && !o.paid && /^01\d{9}$/.test(o.phone || '')) (groups[o.phone] = groups[o.phone] || []).push(o);
      for (const L of Object.values(groups)) { if (L.length < 2) continue; L.sort((a, b) => a.id - b.id); const t = get('orders', L[0].id);
        for (const d of L.slice(1)) { const site = d.woo && wsites().find(x => x.id === d.woo.s); const stk = !d.woo || (site && site.stock);
          if (stk) moveStock(d.items.filter(i => i.pid), 1, 'Order #' + d.id + ' merged into #' + t.id, who);
          t.alias = [...(t.alias || []), d.id, ...(d.alias || [])]; for (const r of wRefs(d)) { if (t.woo) t.wooX = [...(t.wooX || []), r]; else t.woo = r; }
          const extra = mergeInto(t, d.items, { ref: 'order #' + d.id + (d.woo ? ' (Woo #' + d.woo.n + ')' : ''), name: d.name, addr: d.addr, note: d.note, zone: d.zone });
          if (stk && extra.length) moveStock(extra.filter(i => i.pid), -1, 'Order #' + t.id + ' (merged)', who); del('orders', d.id); n++; } }
      logAct(who, 'Merged ' + n + ' duplicate orders'); return send(res, 200, { ...state(), mergedNow: n }); }
    return send(res, 404, { error: 'Not found' }); }
  if (parts[0] === 'woo') { if (u.role !== 'admin') return send(res, 403, { error: 'Only admins can manage WooCommerce sites.' }); const sub = parts[1];
    const pub = () => wsites().map(s => ({ ...s, cs: s.cs ? '••••' + s.cs.slice(-4) : '', ck: s.ck ? s.ck.slice(0, 7) + '…' + s.ck.slice(-4) : '', hook: originOf(req) + '/api/woo/hook/' + s.id, orders: all('orders').filter(o => o.woo && o.woo.s === s.id).length, products: all('products').filter(p => p.woo && p.woo.s === s.id).length }));
    const site = () => wsites().find(s => s.id === str(b.id, 20));
    if (sub === 'list') return send(res, 200, pub());
    if (sub === 'save') { const L = wsites(); const id = str(b.id, 20) || crypto.randomBytes(5).toString('hex'); const old = L.find(s => s.id === id) || { id, secret: crypto.randomBytes(16).toString('hex'), added: bdNow() };
      const url = b.url === undefined && old.url ? old.url : str(b.url, 200).trim().replace(/\/+$/, ''); if (b.url !== undefined && !/^https?:\/\/[^\s]+\.[a-z]{2,}/i.test(url)) return send(res, 400, { error: 'Enter the full store URL, e.g. https://reenlo.com' });
      const ck = b.ck !== undefined && !String(b.ck).includes('…') ? str(b.ck, 100).trim() : old.ck, cs = b.cs !== undefined && !String(b.cs).startsWith('••') ? str(b.cs, 100).trim() : old.cs;
      if (ck && !/^ck_/.test(ck)) return send(res, 400, { error: 'The Consumer key starts with ck_' }); if (cs && !/^cs_/.test(cs)) return send(res, 400, { error: 'The Consumer secret starts with cs_' });
      const s = { ...old, name: str(b.name, 40) || old.name || url.replace(/^https?:\/\//, ''), url, ck, cs, newStatus: ['', 'on-hold', 'processing', 'completed'].includes(b.newStatus) ? b.newStatus : (old.newStatus || ''), stock: b.stock !== undefined ? (b.stock ? 1 : 0) : (old.stock ?? 1), every: Math.max(0.25, Math.min(60, +b.every || old.every || 0.25)), sync: b.sync !== undefined ? (b.sync ? 1 : 0) : (old.sync ?? 1), guard: b.guard !== undefined ? (b.guard ? 1 : 0) : (old.guard ?? 1), inc: b.inc !== undefined ? (b.inc ? 1 : 0) : (old.inc ?? 1) };
      if (b.auto !== undefined) { s.auto = b.auto ? 1 : 0; if (s.auto && !old.auto) { s.last = new Date().toISOString().slice(0, 19); s.runAt = 0; } }
      wsave([...L.filter(x => x.id !== id), s]); logAct(who, 'Saved WooCommerce site ' + s.name); return send(res, 200, pub()); }
    if (sub === 'delete') { wsave(wsites().filter(s => s.id !== str(b.id, 20))); return send(res, 200, pub()); }
    const s = site(); if (!s) return send(res, 404, { error: 'Site not found' });
    try {
      if (sub === 'test') { const r = await wReq(s, 'orders', { per_page: 1 }); const p = await wReq(s, 'products', { per_page: 1 }); return send(res, 200, { ok: 1, msg: 'Connected · ' + r.total.toLocaleString('en-IN') + ' orders and ' + p.total.toLocaleString('en-IN') + ' products on ' + s.name }); }
      if (sub === 'products') { const r = await wImportProducts(s, b.create !== false); logAct(who, 'Imported products from ' + s.name); return send(res, 200, { ok: 1, msg: `Checked ${r.seen} products: ${r.linked} matched to your products, ${r.made} added as drafts (unpublished).`, list: pub() }); }
      if (sub === 'orders') { if (!Object.keys(kget('woomap:' + s.id, {}) || {}).length) return send(res, 400, { error: 'Import products first, so order items link to your products.' });
        const from = /^\d{4}-\d{2}-\d{2}$/.test(b.from || '') ? b.from + 'T00:00:00' : '', to = /^\d{4}-\d{2}-\d{2}$/.test(b.to || '') ? b.to + 'T23:59:59' : '';
        const r = await wImportOrders(s, { after: from ? new Date(Date.parse(from + '+06:00')).toISOString().slice(0, 19) : '', before: to ? new Date(Date.parse(to + '+06:00')).toISOString().slice(0, 19) : '', status: ['any', ''].includes(b.status) ? 'any' : str(b.status, 20), live: 0, maxPages: 200 });
        logAct(who, 'Imported ' + r.made + ' orders from ' + s.name); return send(res, 200, { ok: 1, msg: `Checked ${r.seen} orders: ${r.made} imported, ${r.seen - r.made} already here or skipped. Imported history doesn’t change stock or send messages.`, list: pub() }); }
      if (sub === 'syncnow') { const r = await wImportOrders(s, { after: s.last || new Date(Date.now() - 3600e3).toISOString().slice(0, 19), live: 1, maxPages: 10 }); const L = wsites(); const x = L.find(y => y.id === s.id); if (x) { x.last = r.last || x.last; x.lastRun = bdNow(); x.err = ''; x.runAt = Date.now(); wsave(L); } return send(res, 200, { ok: 1, msg: r.made + ' new order' + (r.made == 1 ? '' : 's') + ' imported', list: pub() }); }
    } catch (e) { return send(res, 400, { error: e.message }); }
    return send(res, 404, { error: 'Not found' }); }
  if (parts[0] === 'vis') { if (!can(u, 'marketing') && !can(u, 'finance')) return send(res, 403, { error: 'Your role cannot do this.' }); if (parts[1] === 'geo' && u.role === 'admin') { geoFetch(true).catch(() => { }); return send(res, 200, { ok: 1 }); } return send(res, 200, visReport(b, u.role === 'admin')); }
  if (parts[0] === 'rep') { if (!need('finance')) return; const sub = parts[1]; const okD = x => /^\d{4}-\d{2}-\d{2}$/.test(String(x || ''));
    if (sub === 'ads') { let from = okD(b.from) ? b.from : bdToday(), to = okD(b.to) ? b.to : bdToday(); if (to > bdToday()) to = bdToday(); if (from < '2020-01-01') from = '2020-01-01'; const camps = [], miss = [];
      const first = {}; for (const pk of Object.keys(PLAT)) { const P = PLAT[pk]; const d = platData(pk, from, to); const C = {};
        for (const x of d.ads) { const k = pk + ':' + x.cid; const c = C[k] = C[k] || { plat: pk, cid: x.cid, cn: x.cn, acc: x.accName, spend: 0, pur: 0, pval: 0, clk: 0, impr: 0, msg: 0, ads: [] }; c.spend += x.spend; c.pur += x.pur; c.pval += x.pval; c.clk += x.clk; c.impr += x.impr; c.msg += x.msg || 0; if (x.an && c.ads.length < 40) c.ads.push(x.an); }
        for (const c of Object.values(C)) { c.spend = Math.round(c.spend * 100) / 100; c.pval = Math.round(c.pval * 100) / 100; camps.push(c); }
        for (const a of P.acc().filter(x => x.active)) { const ks = kvRange.all(P.mi + a.id + '|', P.mi + a.id + '|~').map(r => r.k.split('|')[1]).filter(okD).sort(); if (!ks.length) continue; const have = new Set(ks); const st = from < ks[0] ? ks[0] : from; const m = mDays(st, to).filter(x => !have.has(x)); if (m.length) miss.push({ plat: P.n, name: a.name, days: m }); } }
      return send(res, 200, { camps, miss, grp: kget('campgrp', {}) || {}, prod: kget('campprod', {}) || {} }); }
    if (sub === 'geo') { const c = kget('bdgeo', null); if (c && c.f && c.f.length) return send(res, 200, c); const last = kget('bdgeoTry', 0) || 0; if (Date.now() - last < 6 * 3600e3 && !b.force) return send(res, 200, { f: [] }); kset('bdgeoTry', Date.now());
      const URLS = (process.env.REP_GEO_URL ? [process.env.REP_GEO_URL] : []).concat(['https://raw.githubusercontent.com/yasserius/bangladesh_geojson_shapefile/master/small/small_bangladesh_geojson_adm2_64_districts_zillas.json', 'https://cdn.jsdelivr.net/gh/yasserius/bangladesh_geojson_shapefile@master/small/small_bangladesh_geojson_adm2_64_districts_zillas.json', 'https://raw.githubusercontent.com/yasserius/bangladesh_geojson_shapefile/master/bangladesh_geojson_adm2_64_districts_zillas.json']);
      for (const u of URLS) { try { const r = await fetch(u, { signal: AbortSignal.timeout(25000) }); if (!r.ok) continue; const j = await r.json(); const g = geoSimplify(j); if (g.f.length >= 60) { kset('bdgeo', g); return send(res, 200, g); } } catch (e) { } }
      return send(res, 200, { f: [] }); }
    if (sub === 'pstock') { const pid = +b.pid; return send(res, 200, { rows: all('stocklog').filter(x => !pid || x.pid === pid).map(x => ({ at: x.at, pid: x.pid, v: x.v, qty: x.qty, why: x.why })) }); }
    if (sub === 'cmap') { const k = str(b.k, 80); if (!k) return send(res, 400, { error: 'Missing campaign.' });
      if (b.grp !== undefined) { const G = kget('campgrp', {}) || {}; const g = ['Sales Commerce', 'Message Commerce', 'Others / Manual', 'Unknown / Unallocated'].includes(b.grp) ? b.grp : ''; if (g) G[k] = g; else delete G[k]; kset('campgrp', G); }
      if (b.pids !== undefined) { const M = kget('campprod', {}) || {}; const ids = (Array.isArray(b.pids) ? b.pids : []).map(Number).filter(x => x > 0).slice(0, 50); if (ids.length) M[k] = ids; else delete M[k]; kset('campprod', M); }
      logAct(who, 'Updated campaign mapping ' + k); return send(res, 200, { grp: kget('campgrp', {}), prod: kget('campprod', {}) }); }
    if (sub === 'rebuild') { const PR = Object.fromEntries(all('products').map(p => [p.id, p])); let n = 0, o2 = 0;
      for (const o of all('orders')) { let ch = false; for (const it of o.items || []) { if (it.cost != null && it.cost !== '' && !b.force) continue; const p = PR[it.pid]; if (!p) continue; const v = (p.vars || []).find(x => x.n === it.v); const c = num(v && v.cost != null && v.cost !== '' ? v.cost : p.cost); if (!(c >= 0)) continue; if (it.cost !== c) { it.cost = c; ch = true; n++; } } if (ch) { put('orders', o); o2++; } }
      logAct(who, 'Rebuilt historical product cost on ' + o2 + ' orders'); return send(res, 200, { items: n, orders: o2 }); }
    return send(res, 404, { error: 'Not found' }); }
  if (parts[0] === 'wsale') { if (!need('wsale')) return; const sub = parts[1]; const W = wsCfg();
    const wsOut = iv => { if (has(u, 'd.cost')) return iv; const { xc, cst, xct, pft, miss, ...r } = iv; return { ...r, items: (iv.items || []).map(({ cost, ...x }) => x) }; };
    const nok = k => { if (!has(u, k)) { send(res, 403, { error: 'Your role cannot do this.' }); return true; } return false; };
    if (sub === 'file' && parts[2]) { const n = String(parts[2]); if (!/^[a-z0-9]{8,40}\.(jpg|png|webp|pdf)$/.test(n)) return send(res, 404, { error: 'Not found' });
      return fs.readFile(path.join(DATA_DIR, 'finfiles', n), (err, buf) => { if (err) return send(res, 404, { error: 'File not found' }); res.writeHead(200, { 'content-type': { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', pdf: 'application/pdf' }[n.split('.').pop()], 'content-disposition': 'inline', 'cache-control': 'private, max-age=3600', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox" }); res.end(buf); }); }
    if (sub === 'state') { const fin = can(u, 'finance') || has(u, 'a.wspay'); const seeC = has(u, 'd.cost'); const WI = all('witem');
      const inv = all('winv').map(iv => { if (!seeC) { const { xc, cst, xct, pft, miss, ...rest } = iv; return { ...rest, items: iv.items.map(({ cost, ...x }) => x) }; } let est = 0; const items = iv.items.map(x => { if (x.cost !== undefined) return x; est = 1; return { ...x, cost: wsDefCost(x.iid, x.name, WI), est: 1 }; }); const y = { ...iv, items, xc: iv.xc || [] }; if (est || iv.pft === undefined) { wsProfit(y); y.est = est; } return y; });
      const items = seeC ? WI.map(it => ({ ...it, pcost: wsPCost(it.pid) })) : WI.map(({ cost, ...it }) => it);
      return send(res, 200, { cfg: W, seeC: seeC ? 1 : 0, clients: all('wclient'), items, inv, accs: fin ? faccs().map(a => ({ id: a.id, name: a.name })) : [], defAcc: fcfg().defAcc, products: all('products').filter(p => !p.draft).map(p => ({ id: p.id, name: p.name, price: p.price, ...(seeC ? { cost: +p.cost || 0 } : {}) })).slice(0, 500) }); }
    if (sub === 'upfile') { if (nok('a.wsedit')) return; const r = upFinFile(b); return send(res, r.error ? 400 : 200, r); }
    if (sub === 'client') { if (b.del) { if (nok('a.wsdel')) return; const c = get('wclient', +b.id); if (!c) return send(res, 404, { error: 'Client not found' }); const n = all('winv').filter(i => i.client === c.id).length; if (n) return send(res, 400, { error: 'This client has ' + n + ' invoice' + (n > 1 ? 's' : '') + '. Delete those first.' }); del('wclient', c.id); logAct(who, 'Deleted invoice client ' + c.name); return send(res, 200, { ok: 1 }); }
      if (nok('a.wsedit')) return; const name = str(b.name, 100); if (!name) return send(res, 400, { error: 'Enter the client or business name.' }); const prev = b.id ? get('wclient', +b.id) : null; if (b.id && !prev) return send(res, 404, { error: 'Client not found' });
      const c = { ...(prev || { id: nextId('wclient'), at: bdNow(), by: who }), name, contact: str(b.contact, 80), phone: str(b.phone, 20), email: str(b.email, 100), addr: str(b.addr, 300), note: str(b.note, 500) }; put('wclient', c); logAct(who, (prev ? 'Edited' : 'Added') + ' invoice client ' + name); return send(res, 200, c); }
    if (sub === 'item') { if (b.del) { if (nok('a.wsdel')) return; del('witem', +b.id); return send(res, 200, { ok: 1 }); }
      if (nok('a.wsedit')) return; const name = str(b.name, 120); if (!name) return send(res, 400, { error: 'Enter the item name.' }); const prev = b.id ? get('witem', +b.id) : null; if (b.id && !prev) return send(res, 404, { error: 'Item not found' });
      const it = { ...(prev || { id: nextId('witem'), at: bdNow() }), name, sku: str(b.sku, 40), desc: str(b.desc, 300), unit: str(b.unit, 20) || 'pcs', price: Math.max(0, num(b.price)), pid: b.pid !== undefined ? +b.pid || 0 : (prev ? prev.pid || 0 : 0) }; if (has(u, 'd.cost') && b.cost !== undefined) it.cost = b.cost === '' || b.cost === null ? null : Math.max(0, num(b.cost)); put('witem', it); if (!has(u, 'd.cost')) { const { cost, ...r } = it; return send(res, 200, r); } return send(res, 200, it); }
    if (sub === 'import') { if (nok('a.wsedit')) return; const rows = (Array.isArray(b.rows) ? b.rows : []).slice(0, 2000); let n = 0;
      if (b.kind === 'items') { for (const r of rows) { const name = str(r.name, 120); if (!name) continue; put('witem', { id: nextId('witem'), at: bdNow(), name, sku: str(r.sku, 40), desc: str(r.desc, 300), unit: str(r.unit, 20) || 'pcs', price: Math.max(0, num(r.price)), pid: +r.pid || 0 }); n++; } }
      else for (const r of rows) { const name = str(r.name, 100); if (!name) continue; put('wclient', { id: nextId('wclient'), at: bdNow(), by: who, name, contact: str(r.contact, 80), phone: str(r.phone, 20), email: str(r.email, 100), addr: str(r.addr, 300), note: str(r.note, 500) }); n++; }
      logAct(who, 'Imported ' + n + ' invoice ' + (b.kind === 'items' ? 'items' : 'clients')); return send(res, 200, { n }); }
    if (sub === 'inv') { if (b.del) { if (nok('a.wsdel')) return; const iv = get('winv', +b.id); if (!iv) return send(res, 404, { error: 'Invoice not found' }); for (const p of iv.pays || []) if (p.ftx) del('ftx', p.ftx); del('winv', iv.id); logAct(who, 'Deleted invoice ' + iv.no); return send(res, 200, { ok: 1 }); }
      if (nok('a.wsedit')) return; const cl = get('wclient', +b.client); if (!cl) return send(res, 400, { error: 'Choose a client.' });
      const prev = b.id ? get('winv', +b.id) : null; if (b.id && !prev) return send(res, 404, { error: 'Invoice not found' }); const seeC = has(u, 'd.cost'); const WI = all('witem');
      const items = (Array.isArray(b.items) ? b.items : []).slice(0, 200).map(x => { const y = { iid: +x.iid || 0, name: str(x.name, 120), desc: str(x.desc, 300), unit: str(x.unit, 20), qty: Math.max(0, num(x.qty)), price: Math.max(0, num(x.price)) }; const pl = prev && (prev.items || []).find(z => z.name === y.name && (z.iid || 0) === y.iid);
        y.cost = seeC && x.cost !== undefined && x.cost !== null && x.cost !== '' && Number.isFinite(+x.cost) ? Math.max(0, +x.cost) : pl && pl.cost != null ? pl.cost : wsDefCost(y.iid, y.name, WI); return y; }).filter(x => x.name && x.qty > 0); if (!items.length) return send(res, 400, { error: 'Add at least one item with a quantity.' });
      const xc = seeC && Array.isArray(b.xc) ? b.xc.slice(0, 20).map(x => ({ k: WS_XC.includes(x.k) ? x.k : 'other', amt: Math.max(0, Math.round(num(x.amt) * 100) / 100), note: str(x.note, 100) })).filter(x => x.amt > 0) : (prev ? prev.xc || [] : []);
      let no = prev ? prev.no : ''; if (!prev) { const c2 = kget('wsale', {}) || {}; let nx = Math.max(1, +c2.next || 1); const used = new Set(all('winv').map(i => i.no)); do { no = (W.prefix || '') + String(nx).padStart(Math.max(1, Math.min(8, +W.pad || 4)), '0'); nx++; } while (used.has(no)); kset('wsale', { ...c2, next: nx }); }
      const iv = { ...(prev || { id: nextId('winv'), at: bdNow(), by: who, pays: [] }), no, client: cl.id, date: fdate(b.date), due: b.due ? fdate(b.due) : '', items, disc: Math.max(0, num(b.disc)), discPct: b.discPct ? 1 : 0, ship: Math.max(0, num(b.ship)), shipLbl: str(b.shipLbl, 40), note: str(b.note, 1000), terms: str(b.terms, 1000), files: finFiles(b.files), sign: b.sign === undefined ? (prev ? prev.sign : W.showSign) : (b.sign ? 1 : 0), ref: str(b.ref, 60), xc };
      if (prev) { iv.ed = who; iv.edAt = bdNow(); } wsCalc(iv); put('winv', iv); logAct(who, (prev ? 'Edited' : 'Created') + ' invoice ' + no + ' for ' + cl.name + ' ৳' + iv.total); return send(res, 200, wsOut(iv)); }
    if (sub === 'pay') { if (nok('a.wspay')) return; const iv = get('winv', +b.inv); if (!iv) return send(res, 404, { error: 'Invoice not found' }); iv.pays = iv.pays || [];
      if (b.del) { const p = iv.pays.find(x => x.id === +b.pid); if (!p) return send(res, 404, { error: 'Payment not found' }); if (p.ftx) del('ftx', p.ftx); iv.pays = iv.pays.filter(x => x !== p); wsCalc(iv); put('winv', iv); logAct(who, 'Removed payment ৳' + p.amt + ' from ' + iv.no); return send(res, 200, wsOut(iv)); }
      if (b.clear) { for (const p of iv.pays) if (p.ftx) del('ftx', p.ftx); iv.pays = []; wsCalc(iv); put('winv', iv); logAct(who, 'Marked ' + iv.no + ' unpaid'); return send(res, 200, wsOut(iv)); }
      const amt = Math.round(Math.abs(num(b.amt)) * 100) / 100; if (!amt) return send(res, 400, { error: 'Enter the amount received.' });
      const p = { id: iv.pays.reduce((m, x) => Math.max(m, x.id), 0) + 1, date: fdate(b.date), amt, method: str(b.method, 30) || 'Cash', note: str(b.note, 200), by: who, at: bdNow(), files: finFiles(b.files) };
      if (W.toFin) { const A = faccs(); const acc = A.some(a => a.id === +b.acc) ? +b.acc : A.some(a => a.id === +W.finAcc) ? +W.finAcc : fcfg().defAcc; p.acc = acc; const cl = get('wclient', iv.client); const cat = W.finCat || 'Wholesale';
        const fc = fcats(); if (!fc.inc.some(c => c.n === cat)) { fc.inc.push({ n: cat, subs: [] }); kset('fcat', fc); }
        const t = { id: nextId('ftx'), by: who, at: bdNow(), kind: 'income', date: p.date, acc, amt, cat, sub: cl ? str(cl.name, 40) : '', note: str(iv.no + ' · ' + p.method + (p.note ? ' · ' + p.note : ''), 300), files: p.files, ref: 'ws|' + iv.id + '|' + p.id }; put('ftx', t); p.ftx = t.id; }
      iv.pays.push(p); wsCalc(iv); put('winv', iv); logAct(who, 'Recorded payment ৳' + amt + ' on ' + iv.no); return send(res, 200, wsOut(iv)); }
    if (sub === 'cfg') { if (nok('a.wsset')) return; const c2 = kget('wsale', {}) || {}; const o = { ...c2 };
      for (const k of ['prefix']) if (b[k] !== undefined) o[k] = str(b[k], 12); if (b.pad !== undefined) o.pad = Math.max(1, Math.min(8, Math.round(num(b.pad)) || 4)); if (b.next !== undefined) o.next = Math.max(1, Math.round(num(b.next)) || 1);
      for (const k of ['footer', 'payInfo', 'terms', 'bizName', 'bizAddr', 'bizPhone', 'bizEmail', 'signName']) if (b[k] !== undefined) o[k] = str(b[k], 1000); if (b.finCat !== undefined) o.finCat = str(b.finCat, 40) || 'Wholesale';
      for (const k of ['showSign', 'toFin']) if (b[k] !== undefined) o[k] = b[k] ? 1 : 0; if (b.finAcc !== undefined) o.finAcc = +b.finAcc || 0;
      if (b.methods !== undefined) o.methods = String(b.methods).split(',').map(s => str(s, 30)).filter(Boolean).slice(0, 12);
      for (const k of ['logo', 'signImg']) if (b[k] !== undefined) o[k] = b[k] && /^[a-z0-9]{8,40}\.(jpg|png|webp)$/.test(String(b[k])) ? String(b[k]) : '';
      kset('wsale', o); logAct(who, 'Changed invoice settings'); return send(res, 200, { cfg: wsCfg() }); }
    return send(res, 404, { error: 'Not found' }); }
  if (parts[0] === 'fin') { if (!need('finance')) return; const sub = parts[1]; const ad = ['admin', 'manager'].includes(u.role); const C = fcfg();
    const accOut = () => { const E = fLedger(), bal = fBalances(E); return faccs().map(a => ({ ...a, bal: Math.round((bal[a.id] || 0) * 100) / 100 })); };
    if (sub === 'file' && parts[2]) { const n = String(parts[2]); if (!/^[a-z0-9]{8,40}\.(jpg|png|webp|pdf)$/.test(n)) return send(res, 404, { error: 'Not found' }); const fp = path.join(DATA_DIR, 'finfiles', n);
      return fs.readFile(fp, (err, buf) => { if (err) return send(res, 404, { error: 'File not found' }); res.writeHead(200, { 'content-type': { jpg: 'image/jpeg', png: 'image/png', webp: 'image/webp', pdf: 'application/pdf' }[n.split('.').pop()], 'content-disposition': 'inline', 'cache-control': 'private, max-age=3600', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox" }); res.end(buf); }); }
    if (sub === 'state') { const R = cpReceivable(C); const P = all('cpay').map(p => ({ id: p.id, code: p.code, date: p.date, cour: p.cour, file: p.file, acc: p.acc, tot: p.tot, recv: p.recv, by: p.by, at: p.at })).sort((a, b) => b.id - a.id);
      const assets = all('fasset').map(a => { const mo = Math.max(0, (Date.parse(bdToday()) - Date.parse(a.date)) / (30.44 * 864e5)); const cur = a.status !== 'active' ? 0 : +a.life > 0 ? Math.max(0, +a.price * (1 - mo / +a.life)) : +a.price; return { ...a, cur: Math.round(cur) }; });
      return send(res, 200, { cfg: C, adaccs: kget('fadacc', []) || [], accs: accOut(), cats: fcats(), ovr: kget('fovr', {}) || {}, rec: kget('frec', []) || [], payouts: P, income: all('ftx').filter(t => t.kind === 'income').sort((a, b) => b.date.localeCompare(a.date)), recv: { n: R.length, cod: R.reduce((a, r) => a + r.cod, 0), old: R.filter(r => r.age > 7).length, list: R.slice(0, 300) }, assets }); }
    if (sub === 'ledger') { const A = faccs(); const bal = Object.fromEntries(A.map(a => [a.id, +a.open || 0])); const from = /^\d{4}-\d{2}-\d{2}$/.test(b.from || '') ? b.from : '0000', to = /^\d{4}-\d{2}-\d{2}$/.test(b.to || '') ? b.to : '9999'; const q = String(b.q || '').toLowerCase();
      let openB = 0, inn = 0, out = 0; const rows = []; for (const e of fLedger()) { bal[e.acc] = (bal[e.acc] || 0) + (e.dir === 'in' ? e.amt : -e.amt); if (b.acc && +b.acc !== e.acc) continue; const tb = b.acc ? bal[e.acc] : Object.values(bal).reduce((x, y) => x + y, 0);
        if (e.date < from) { openB = tb; continue; } if (e.date > to) continue; if (b.cat && e.cat !== b.cat) continue; if (b.dir && e.dir !== b.dir) continue; if (b.src && e.src !== b.src) continue; if (q && !(e.desc + ' ' + e.cat + ' ' + e.sub + ' ' + e.amt).toLowerCase().includes(q)) continue;
        if (e.dir === 'in') inn += e.amt; else out += e.amt; rows.push({ ...e, bal: Math.round(tb * 100) / 100, accName: (A.find(a => a.id === e.acc) || {}).name || '' }); }
      if (!rows.length && from !== '0000') { const pre = fLedger().filter(e => e.date < from && (!b.acc || +b.acc === e.acc)); openB = A.filter(a => !b.acc || a.id === +b.acc).reduce((x, a) => x + (+a.open || 0), 0) + pre.reduce((x, e) => x + (e.dir === 'in' ? e.amt : -e.amt), 0); }
      else if (from === '0000') openB = A.filter(a => !b.acc || a.id === +b.acc).reduce((x, a) => x + (+a.open || 0), 0);
      return send(res, 200, { rows: rows.reverse().slice(0, 2000), open: Math.round(openB * 100) / 100, in: Math.round(inn * 100) / 100, out: Math.round(out * 100) / 100, count: rows.length }); }
    if (sub === 'diffs') { const out = []; for (const p of all('cpay').sort((a, b) => b.id - a.id)) { for (const r of p.rows || []) if (r.why && r.res !== 'ok' && r.res !== 'ext') out.push({ code: p.code, date: p.date, pid: p.id, inv: r.inv, track: r.track, name: r.name, phone: r.phone, oid: r.oid, exp: r.exp, col: r.col, ship: r.ship, res: r.res, why: r.why, type: /twice|Already paid/.test(r.why) ? 'Duplicate' : /Not an order/.test(r.why) ? 'Not on this site' : /Cancelled/.test(r.why) ? 'Return charge' : /Partly/.test(r.why) ? 'Partial delivery' : 'COD difference', sev: /twice|Already paid|less/.test(r.why) ? 'High' : /Cancelled|Partly/.test(r.why) ? 'Medium' : 'Low' });
        if (p.recv != null && Math.abs(p.recv - p.tot.net) > 1) out.push({ code: p.code, date: p.date, pid: p.id, inv: '', track: '', name: '', phone: '', oid: 0, exp: p.tot.net, col: p.recv, ship: 0, res: 'look', why: 'Received ' + p.recv + ' but the file adds up to ' + p.tot.net + ' (difference ' + Math.round((p.recv - p.tot.net) * 100) / 100 + ')', type: 'Payout total', sev: 'High' }); }
      return send(res, 200, out.slice(0, 1000)); }
    if (sub === 'income') { const L = all('ftx').filter(t => t.kind === 'income').sort((a, b) => b.date.localeCompare(a.date)); return send(res, 200, L); }
    if (!ad && !['tx', 'cpcheck'].includes(sub)) return send(res, 403, { error: 'Only an admin or manager can change finance settings.' });
    if (sub === 'acc') { if (b.del) { const id = +b.id; if (fLedger().some(e => e.acc === id)) return send(res, 400, { error: 'This account has transactions. Archive it instead.' }); if (faccs().length <= 1) return send(res, 400, { error: 'Keep at least one account.' }); del('facc', id); return send(res, 200, { accs: accOut() }); }
      const a = b.id ? get('facc', +b.id) : { id: nextId('facc'), openDate: bdToday() }; if (!a) return send(res, 404, { error: 'Account not found' }); a.name = str(b.name, 50).trim() || a.name || 'Account'; a.type = ['bank', 'cash', 'mobile', 'card'].includes(b.type) ? b.type : a.type || 'bank'; if (b.open !== undefined) a.open = num(b.open) || 0; if (b.openDate) a.openDate = fdate(b.openDate); if (b.note !== undefined) a.note = str(b.note, 120); if (b.arch !== undefined) a.arch = b.arch ? 1 : 0; put('facc', a); logAct(who, 'Saved account ' + a.name); return send(res, 200, { accs: accOut() }); }
    if (sub === 'tx') { if (b.del) { if (!ad) return send(res, 403, { error: 'Only an admin or manager can delete.' }); del('ftx', +b.id); return send(res, 200, { ok: 1 }); }
      const kind = ['deposit', 'withdraw', 'transfer', 'income'].includes(b.kind) ? b.kind : 'deposit'; const amt = Math.abs(num(b.amt) || 0); if (!amt) return send(res, 400, { error: 'Enter an amount.' }); const A = faccs(); const acc = +b.acc || C.defAcc; if (!A.some(a => a.id === acc)) return send(res, 400, { error: 'Choose an account.' });
      const prevT = b.id ? get('ftx', +b.id) : null; if (b.id && (!prevT || !ad)) return send(res, prevT ? 403 : 404, { error: prevT ? 'Only an admin or manager can edit.' : 'Entry not found' });
      const t = { ...(prevT || { id: nextId('ftx'), by: who, at: bdNow() }), kind, date: fdate(b.date), acc, amt, cat: str(b.cat, 40), sub: str(b.sub, 40), note: str(b.note, 300), files: finFiles(b.files) }; if (kind === 'transfer') { t.to = +b.to; if (!A.some(a => a.id === t.to) || t.to === acc) return send(res, 400, { error: 'Choose a different account to transfer to.' }); }
      put('ftx', t); logAct(who, 'Recorded ' + kind + ' ৳' + amt); return send(res, 200, { ok: 1, accs: accOut() }); }
    if (sub === 'upfile') { const m2 = String(b.data || '').match(/^data:(image\/(?:jpeg|png|webp)|application\/pdf);base64,([A-Za-z0-9+/=]+)$/); if (!m2) return send(res, 400, { error: 'Choose an image (JPG, PNG, WEBP) or a PDF.' });
      const buf = Buffer.from(m2[2], 'base64'); if (buf.length > 5 * 1024 * 1024) return send(res, 400, { error: 'The file is larger than 5 MB.' }); const sg = buf.subarray(0, 12).toString('hex');
      const ext = sg.startsWith('ffd8ff') ? 'jpg' : sg.startsWith('89504e47') ? 'png' : sg.startsWith('52494646') && buf.subarray(8, 12).toString() === 'WEBP' ? 'webp' : buf.subarray(0, 5).toString() === '%PDF-' ? 'pdf' : ''; if (!ext) return send(res, 400, { error: 'This file is not a real image or PDF.' });
      fs.mkdirSync(path.join(DATA_DIR, 'finfiles'), { recursive: true }); const n = crypto.randomBytes(12).toString('hex') + '.' + ext; fs.writeFileSync(path.join(DATA_DIR, 'finfiles', n), buf);
      return send(res, 200, { n, name: str(b.name, 100) || ('file.' + ext), type: ext, size: buf.length }); }
    if (sub === 'ovr') { const k = str(b.key, 120); if (!/^(ad|cpfee|cpship|cpcol)\|/.test(k)) return send(res, 400, { error: 'Unknown entry' }); const O = kget('fovr', {}) || {}; const x = O[k] || {};
      if (b.hide !== undefined) x.hide = b.hide ? 1 : 0; if (b.note !== undefined) x.note = str(b.note, 300); if (b.acc !== undefined) x.acc = +b.acc || 0; if (b.files !== undefined) x.files = finFiles(b.files);
      if (!x.hide && !x.note && !x.acc && !(x.files || []).length) delete O[k]; else O[k] = x; kset('fovr', O); logAct(who, (b.hide ? 'Hid ' : 'Updated ') + 'finance entry ' + k); return send(res, 200, { ovr: O }); }
    if (sub === 'catren') { const k = b.k === 'inc' ? 'inc' : 'exp'; const from = str(b.from, 40).trim(), to = str(b.to, 40).trim(); if (!from || !to) return send(res, 400, { error: 'Enter the new name.' }); const c = fcats();
      if (c[k].some(x => x.n.toLowerCase() === to.toLowerCase() && x.n !== from)) return send(res, 400, { error: 'A category with this name already exists.' }); const it = c[k].find(x => x.n === from); if (!it) return send(res, 404, { error: 'Category not found' });
      it.n = to; if (Array.isArray(b.subs)) it.subs = b.subs.slice(0, 30).map(y => str(y, 40).trim()).filter(Boolean); kset('fcat', c); let n = 0;
      if (from !== to) { if (k === 'exp') for (const e of all('expenses')) if (e.cat === from) { e.cat = to; put('expenses', e); n++; } if (k === 'inc') for (const t of all('ftx')) if (t.kind === 'income' && t.cat === from) { t.cat = to; put('ftx', t); n++; } }
      logAct(who, 'Renamed ' + (k === 'exp' ? 'expense' : 'income') + ' category ' + from + ' → ' + to + (n ? ' (' + n + ' entries)' : '')); return send(res, 200, { cats: c, moved: n }); }
    if (sub === 'adacc') { let L = kget('fadacc', []) || []; if (b.del) { L = L.map(x => x.id === +b.del ? { ...x, arch: 1 } : x); } else { const x = b.acc || {}; const nm = str(x.name, 60).trim(); if (!nm) return send(res, 400, { error: 'Give the ad account a name.' }); if (!['Google', 'TikTok'].includes(x.plat)) return send(res, 400, { error: 'Choose Google or TikTok.' });
        const rate = Math.round(num(x.rate) * 100) / 100; if (!(rate > 0)) return send(res, 400, { error: 'Enter the dollar rate (৳ per $1).' }); if (L.some(y => !y.arch && y.id !== +x.id && y.plat === x.plat && y.name.toLowerCase() === nm.toLowerCase())) return send(res, 400, { error: 'An account with this name already exists.' });
        const y = { id: +x.id || Math.max(0, ...L.map(z => z.id)) + 1, plat: x.plat, name: nm, rate, acc: +x.acc || 0, arch: 0 }; const i = L.findIndex(z => z.id === y.id); if (i >= 0) L[i] = y; else L.push(y); }
      kset('fadacc', L); logAct(who, b.del ? 'Removed an ad account from quick entry' : 'Saved ad account “' + str((b.acc || {}).name, 60) + '”'); return send(res, 200, { adaccs: L }); }
    if (sub === 'cats') { const clean = L => (Array.isArray(L) ? L : []).slice(0, 60).map(x => ({ n: str(x.n, 40).trim(), subs: (x.subs || []).slice(0, 30).map(y => str(y, 40).trim()).filter(Boolean), arch: x.arch ? 1 : 0 })).filter(x => x.n); kset('fcat', { exp: clean(b.exp), inc: clean(b.inc) }); return send(res, 200, { cats: fcats() }); }
    if (sub === 'rec') { const L = (Array.isArray(b.rec) ? b.rec : []).slice(0, 40).map(r => ({ id: str(r.id, 20) || Date.now().toString(36) + Math.random().toString(36).slice(2, 5), cat: str(r.cat, 40), sub: str(r.sub, 40), src: str(r.src, 100), bdt: Math.abs(num(r.bdt) || 0), day: Math.max(1, Math.min(28, Math.round(num(r.day) || 1))), acc: +r.acc || C.defAcc, on: r.on ? 1 : 0, last: str(r.last, 7) })).filter(r => r.cat && r.bdt); kset('frec', L); return send(res, 200, { rec: L }); }
    if (sub === 'cfg') { const c = fcfg(); if (b.ieTab !== undefined) c.ieTab = ['exp', 'inc'].includes(b.ieTab) ? b.ieTab : ''; if (b.colIn !== undefined) c.colIn = b.colIn ? 1 : 0; if (b.start) c.start = fdate(b.start); if (b.adAcc !== undefined) c.adAcc = +b.adAcc || 0; if (b.defAcc) c.defAcc = +b.defAcc || 1; kset('fin', c); return send(res, 200, { cfg: c }); }
    if (sub === 'asset') { if (b.del) { del('fasset', +b.id); return send(res, 200, { ok: 1 }); } const a = b.id ? get('fasset', +b.id) : { id: nextId('fasset') }; if (!a) return send(res, 404, { error: 'Asset not found' });
      Object.assign(a, { name: str(b.name, 80).trim() || 'Asset', cat: str(b.cat, 40), loc: str(b.loc, 60), serial: str(b.serial, 60), date: fdate(b.date), price: Math.abs(num(b.price) || 0), life: Math.max(0, Math.round(num(b.life) || 0)), acc: +b.acc || 0, status: ['active', 'sold', 'disposed'].includes(b.status) ? b.status : 'active', soldAt: b.soldAt ? fdate(b.soldAt) : '', soldPrice: Math.abs(num(b.soldPrice) || 0), note: str(b.note, 200) }); put('fasset', a); logAct(who, 'Saved asset ' + a.name); return send(res, 200, { ok: 1 }); }
    if (sub === 'cpcheck') { const code = str(b.code, 40).trim(); const rows = cpCheck(Array.isArray(b.rows) ? b.rows : [], code); return send(res, 200, { rows, tot: cpTotals(rows), dup: code && all('cpay').some(p => p.code === code) ? 1 : 0 }); }
    if (sub === 'cpsettle') { const code = str(b.code, 40).trim(); if (!code) return send(res, 400, { error: 'Enter the payment / invoice ID from the courier.' }); if (all('cpay').some(p => p.code === code)) return send(res, 400, { error: code + ' is already settled.' });
      const rows = cpCheck(Array.isArray(b.rows) ? b.rows : [], code); if (!rows.length) return send(res, 400, { error: 'The file has no rows.' }); const look = b.look !== 0 && b.look !== false; const stUp = b.status !== 0 && b.status !== false;
      const id = nextId('cpay'); const p = { id, code, date: fdate(b.date), cour: str(b.cour, 30) || 'Steadfast', file: str(b.file, 120), acc: +b.acc || C.defAcc, recv: b.recv === '' || b.recv == null ? null : num(b.recv), by: who, at: bdNow(), rows: [] }; let settled = 0;
      for (const r of rows) { if (r.oid && (r.res === 'ok' || (r.res === 'look' && look))) { const o = get('orders', r.oid); if (o) { o.cp = { id, code, at: p.date, col: r.col, ship: r.ship, fee: r.fee }; o.log = [...(o.log || []), bdNow() + ' ' + who + ': courier paid ' + code + ' (collected ' + r.col + ', charge ' + r.ship + ', COD fee ' + r.fee + ')']; put('orders', o); settled++; r.done = 1;
            if (stUp) { const want = /cancel/i.test(r.dst) ? (['Cancelled', 'Returned', 'Pending Return'].includes(o.status) ? '' : 'Pending Return') : /partial/i.test(r.dst) ? (o.status === 'Partial' ? '' : 'Partial') : /deliver/i.test(r.dst) && o.status !== 'Delivered' ? 'Delivered' : ''; if (want) { const o2 = get('orders', o.id); setStatus(o2, want, who + ' (courier payment)'); put('orders', o2); } } } } p.rows.push(r); }
      p.tot = cpTotals(rows); p.tot.settled = settled; put('cpay', p);
      if (p.tot.fee > 0) { /* COD fee as an expense is already netted from the deposit; record it for the P&L only */ }
      logAct(who, 'Settled courier payment ' + code + ' (' + settled + ' orders)'); return send(res, 200, { ok: 1, id, settled, tot: p.tot }); }
    if (sub === 'cpget') { const p = get('cpay', +b.id); if (!p) return send(res, 404, { error: 'Not found' }); return send(res, 200, p); }
    if (sub === 'cpundo') { if (u.role !== 'admin') return send(res, 403, { error: 'Only an admin can undo a settlement.' }); const p = get('cpay', +b.id); if (!p) return send(res, 404, { error: 'Not found' }); for (const r of p.rows || []) if (r.done && r.oid) { const o = get('orders', r.oid); if (o && o.cp && o.cp.id === p.id) { delete o.cp; o.log = [...(o.log || []), bdNow() + ' ' + who + ': courier payment ' + p.code + ' undone']; put('orders', o); } } del('cpay', p.id); logAct(who, 'Undid courier payment ' + p.code); return send(res, 200, { ok: 1 }); }
    return send(res, 404, { error: 'Not found' }); }
  if (parts[0] === 'ocust') { const sub = parts[1]; if (!need(sub === 'find' ? 'orders' : 'customers')) return;
    if (sub === 'find') { const ph = ocPhone(b.phone); const x = ph && ocAll().get(ph); return send(res, 200, { rec: x ? { name: x.name, addr: x.addr, dist: x.dist, src: x.src, n: x.n, last: x.last, prods: x.prods } : null }); }
    if (sub === 'import') { if (!['admin', 'manager'].includes(u.role)) return send(res, 403, { error: 'Only an admin or manager can import customers.' }); const rows = Array.isArray(b.rows) ? b.rows.slice(0, 3000) : [];
      if (b.dry) { const M = ocAll(); let nw = 0, ex = 0, bad = 0; for (const r of rows) { const ph = ocPhone(r.phone); if (!ph) bad++; else if (M.has(ph)) ex++; else nw++; } return send(res, 200, { new: nw, existing: ex, bad }); }
      const r = ocImport(rows, who, b.file); if (b.last) logAct(who, 'Imported customers from ' + str(b.file, 80)); return send(res, 200, { ...r, total: ocAll().size }); }
    if (sub === 'list') { const now = Date.now(); if (!global.__custL || now - global.__custL.t > 60e3 || b.fresh) { const C = Object.values(custIndex()).map(c => ({ phone: c.phone, name: c.name || '', addr: c.addr || '', n: c.n, done: c.done, spend: Math.round(c.spend), last: String(c.last || '').slice(0, 10), old: c.old ? 1 : 0, on: c.n - (c.old ? c.old.n : 0), src: c.old ? c.old.src : '', dist: c.old ? c.old.dist : '', prods: c.old ? c.old.prods.slice(0, 3) : [], item: c.lastItem || '' })); global.__custL = { t: now, C }; }
      let L = global.__custL.C; const q = String(b.q || '').trim().toLowerCase(); const qd = q.replace(/\D/g, '');
      if (q) { const qp = qd.length >= 3 ? (qd.startsWith('880') ? '0' + qd.slice(3) : qd.startsWith('88') ? qd.slice(2) : qd) : ''; L = L.filter(c => (qp && c.phone.includes(qp)) || c.name.toLowerCase().includes(q) || c.addr.toLowerCase().includes(q)); }
      if (b.f === 'repeat') L = L.filter(c => c.n > 1); else if (b.f === 'old') L = L.filter(c => c.old); else if (b.f === 'site') L = L.filter(c => c.on > 0);
      const sort = { last: (a, b) => b.last.localeCompare(a.last), orders: (a, b) => b.n - a.n || b.last.localeCompare(a.last), spend: (a, b) => b.spend - a.spend || b.n - a.n, name: (a, b) => a.name.localeCompare(b.name) }[b.sort] || ((a, b) => b.spend - a.spend || b.n - a.n || b.last.localeCompare(a.last));
      L = L.slice().sort(sort); const all2 = global.__custL.C; const stats = { total: all2.length, repeat: all2.filter(c => c.n > 1).length, old: all2.filter(c => c.old).length, site: all2.filter(c => c.on > 0).length };
      if (b.all) return send(res, 200, { rows: L.map(c => [c.name, c.phone, c.n, c.spend, c.last, c.addr]), stats });
      const per = Math.min(200, Math.max(10, +b.per || 50)), pg = Math.max(1, +b.page || 1); return send(res, 200, { list: L.slice((pg - 1) * per, pg * per), count: L.length, page: pg, per, stats }); }
    return send(res, 404, { error: 'Not found' }); }
  if (parts[0] === 'crep') { const sub = parts[1]; if (!need('customers')) return; const isMgr = ['admin', 'manager'].includes(u.role);
    const state = () => { const c = crCfg(); return { cfg: c, segs: CR_SEG, tags: kget('ctags', {}) || {}, views: kget('crviews', []) || [], merge: crMerge(), adv: kget('advreq', []) || [] }; };
    if (sub === 'state') return send(res, 200, state());
    if (sub === 'old') { const rows = []; for (const x of ocAll().values()) rows.push([x.phone, String(x.name || '').slice(0, 60), x.dist || '', x.src || '', x.n || 0, String(x.last || '').slice(0, 10), x.pids || [], x.dist ? '' : String(x.addr || '').slice(0, 80), (x.prods || [])[0] || '']); return send(res, 200, { rows }); }
    if (sub === 'cfg') { if (!isMgr) return send(res, 403, { error: 'Only an admin or manager can change these settings.' }); const cc = kget('crcfg', {}) || {}; const v = b.cfg || {};
      const arr = (a, n) => Array.isArray(a) && a.length === n && a.every((x, i) => Number.isFinite(+x) && +x > 0 && (!i || +x > +a[i - 1])) ? a.map(x => Math.round(+x)) : null;
      for (const [k, n] of [['one', 5], ['two', 3], ['many', 2], ['second', 2]]) if (v[k] !== undefined) { const a = arr(v[k], n); if (!a) return send(res, 400, { error: 'Day limits must go up from left to right.' }); cc[k] = a; }
      for (const k of ['hiRet', 'hiMin', 'vipN', 'vipSpend', 'dormant']) if (v[k] !== undefined) cc[k] = Math.max(0, Math.round(+v[k] || 0));
      kset('crcfg', cc); logAct(who, 'Changed Customer Report segment rules'); return send(res, 200, state()); }
    if (sub === 'auto') { if (!isMgr) return send(res, 403, { error: 'Only an admin or manager can change automatic follow-ups.' }); const cc = kget('crcfg', {}) || {}; let A = Array.isArray(cc.auto) ? cc.auto : [];
      if (b.del) A = A.filter(r => r.id !== +b.del);
      else if (b.rule) { const r = b.rule; if (!CR_SEG[r.seg]) return send(res, 400, { error: 'Choose a group.' }); if (!mtpl(str(r.tpl, 40))) return send(res, 400, { error: 'Choose a message template.' });
        const x = { id: +r.id || Math.max(0, ...A.map(y => y.id)) + 1, seg: r.seg, tpl: str(r.tpl, 40), ch: ['auto', 'wa', 'qr', 'sms'].includes(r.ch) ? r.ch : 'auto', on: r.on ? 1 : 0, max: Math.max(1, Math.min(2000, Math.round(+r.max || 300))) };
        const i = A.findIndex(y => y.id === x.id); if (i >= 0) A[i] = { ...A[i], ...x }; else A.push(x); }
      cc.auto = A; kset('crcfg', cc);
      if (b.run) { const r = crAutoRun(true, +b.run); logAct(who, 'Ran an automatic follow-up now (' + r.reduce((a, x) => a + x.n, 0) + ' customers)'); return send(res, 200, { ...state(), ran: r }); }
      logAct(who, 'Changed automatic follow-ups'); return send(res, 200, state()); }
    if (sub === 'preview') { const c = crCfg(); const L = crTargets(str(b.seg, 20), c); const opt = new Set(optouts().map(x => x.p)); const blocked = new Set(kget('blocked', []) || []); const r = b.rule ? +b.rule : 0;
      return send(res, 200, { total: L.length, ready: L.filter(p => !opt.has(p.phone) && !blocked.has(p.phone) && !(r && sentKey('cra:' + r + ':' + p.phone + ':' + p.last))).length }); }
    if (sub === 'tag') { const T = kget('ctags', {}) || {}; const clean = t => str(t, 30).trim(); const phones = (Array.isArray(b.phones) ? b.phones : [b.phone]).map(x => String(x || '')).filter(x => /^01[3-9]\d{8}$/.test(x)).slice(0, 50000);
      if (!phones.length) return send(res, 400, { error: 'No customers chosen.' });
      for (const ph of phones) { const x = T[ph] || { t: [], n: '' }; if (b.add) { const t = clean(b.add); if (t && !x.t.includes(t)) x.t.push(t); } if (b.rm) x.t = x.t.filter(t => t !== b.rm); if (Array.isArray(b.tags)) x.t = [...new Set(b.tags.map(clean).filter(Boolean))].slice(0, 20); if (b.note !== undefined) x.n = str(b.note, 1000);
        if (!x.t.length && !x.n) delete T[ph]; else T[ph] = x; }
      kset('ctags', T); if (phones.length > 1) logAct(who, (b.add ? 'Tagged ' : 'Changed tags of ') + phones.length + ' customers' + (b.add ? ' “' + clean(b.add) + '”' : '')); return send(res, 200, { tags: T }); }
    if (sub === 'adv') { let L = kget('advreq', []) || []; const ph = String(b.phone || ''); if (!/^01[3-9]\d{8}$/.test(ph)) return send(res, 400, { error: 'Bad number' }); L = L.includes(ph) ? L.filter(x => x !== ph) : [...L, ph]; kset('advreq', L); logAct(who, (L.includes(ph) ? 'Asked for advance payment from ' : 'Stopped asking advance from ') + ph); return send(res, 200, { adv: L }); }
    if (sub === 'views') { let V = kget('crviews', []) || []; if (b.del) V = V.filter(x => x.id !== +b.del); else { const nm = str(b.name, 60).trim(); if (!nm) return send(res, 400, { error: 'Name the view.' }); V.push({ id: Math.max(0, ...V.map(x => x.id)) + 1, name: nm, f: b.f || {}, by: who }); } kset('crviews', V); return send(res, 200, { views: V }); }
    if (sub === 'msgs') { const ph = String(b.phone || ''); const L = db.prepare("SELECT data FROM docs WHERE col='mlog' AND json_extract(data,'$.phone')=? ORDER BY id DESC LIMIT 40").all(ph).map(r => { const x = J(r.data); return { at: x.at, ch: x.ch || '', st: x.st || '', tpl: x.tpl || '', camp: x.camp || 0, text: String(x.text || x.sms || x.wa || '').slice(0, 300) }; }); return send(res, 200, { list: L }); }
    if (sub === 'merge') { if (!isMgr) return send(res, 403, { error: 'Only an admin or manager can join customers.' }); const M = crMerge(); const a = ocPhone(b.main), x = ocPhone(b.alt);
      if (b.undo) { delete M[ocPhone(b.undo)]; } else { if (!a || !x || a === x) return send(res, 400, { error: 'Enter two different numbers like 01XXXXXXXXX.' }); for (const k of Object.keys(M)) if (M[k] === x) M[k] = a; M[x] = a; delete M[a]; }
      kset('cmerge', M); global.__custL = null; logAct(who, b.undo ? 'Separated customer ' + ocPhone(b.undo) : 'Joined customer ' + x + ' into ' + a); return send(res, 200, state()); }
    if (sub === 'clean') { if (!isMgr) return send(res, 403, { error: 'Only an admin or manager can clean data.' }); let n = 0;
      for (const r of (Array.isArray(b.orders) ? b.orders : []).slice(0, 20000)) { const o = get('orders', +r.id); if (!o) continue; const nm = str(r.name, 80).trim(); if (!nm || nm === o.name) continue; o.log = [...(o.log || []), bdNow() + ' ' + who + ': name cleaned “' + o.name + '” → “' + nm + '”']; o.name = nm; put('orders', o); n++; }
      for (const r of (Array.isArray(b.old) ? b.old : []).slice(0, 50000)) { const x = get('ocust', +ocPhone(r.phone)); if (!x) continue; const nm = str(r.name, 80).trim(); if (nm && nm !== x.name) { x.name = nm; put('ocust', x); n++; } }
      if (b.cats) { const L = kget('cats', []) || []; let ch = 0; const dec = t => String(t || '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'"); for (const c of L) { const v = dec(c.name); if (v !== c.name) { c.name = v; ch++; } } if (ch) { kset('cats', L); n += ch; } }
      ocCache = null; global.__custL = null; logAct(who, 'Cleaned customer data (' + n + ' changes)'); return send(res, 200, { ok: 1, n }); }
    return send(res, 404, { error: 'Not found' }); }
  if (parts[0] === 'catalog') { if (!need('marketing')) return; const st = () => { const c = catcfg(); const r = catItems(c, true); const cats = [...new Set(all('products').filter(p => p.active && !p.sample).map(p => p.cat).filter(Boolean))];
      return { cfg: c, gcats: GCATS, cats, feeds: Object.entries(CAT_FEEDS).filter(([, k]) => k !== 'all').map(([u, k]) => ({ k, url: SITE() + u })), sent: r.items.filter(i => !i.skip && !i.off).length, groups: new Set(r.items.filter(i => !i.skip && !i.off).map(i => i.gid)).size, warn: r.warn.filter(w => !c.excl.includes(+w.pid)).slice(0, 80),
        products: all('products').filter(p => p.active && p.pub !== 0 && !p.sample).map(p => ({ id: p.id, name: p.name, cat: p.cat, img: catAbs((((p.vars || [])[0] || {}).imgs || [])[0] || p.img), vars: (p.vars || []).length || 1, ids: (p.vars || [{ n: 'Standard' }]).map(v => cvId(p.id, v.n)), on: c.excl.includes(+p.id) ? 0 : 1 })) }; };
    if (parts[1] === 'state') return send(res, 200, st());
    if (parts[1] === 'save') { if (u.role !== 'admin') return send(res, 403, { error: 'Only admins can change the catalog.' }); const c = catcfg();
      if (b.on !== undefined) c.on = b.on ? 1 : 0; if (b.oos !== undefined) c.oos = b.oos ? 1 : 0; if (b.ship !== undefined) c.ship = b.ship ? 1 : 0; if (b.brand !== undefined) c.brand = str(b.brand, 60).trim() || 'REENLO';
      if (b.gcat !== undefined && GCATS.includes(b.gcat)) c.gcat = b.gcat; if (b.catMap && typeof b.catMap === 'object') { c.catMap = {}; for (const [k, v] of Object.entries(b.catMap)) if (GCATS.includes(v)) c.catMap[str(k, 40)] = v; }
      if (b.toggle !== undefined) { const id = +b.toggle; c.excl = b.include ? c.excl.filter(x => x !== id) : [...new Set([...c.excl, id])]; }
      kset('catalog', c); logAct(who, 'Updated product catalog feed'); return send(res, 200, st()); }
    return send(res, 404, { error: 'Not found' }); }
  if (parts[0] === 'convt') { if (!need('marketing')) return; const sub = parts[1];
    const mask = v => v ? '••••' + String(v).slice(-4) : ''; const pubc = () => { const c = cvcfg(); return { ...c, meta: { ...c.meta, token: mask(c.meta.token) }, tiktok: { ...c.tiktok, token: mask(c.tiktok.token) }, ga4: { ...c.ga4, secret: mask(c.ga4.secret) } }; };
    const health = () => { const days = Array.from({ length: 7 }, (_, i) => new Date(Date.now() + 6 * 3600e3 - i * 864e5).toISOString().slice(0, 10)); const tot = {}; for (const d of days) { const C = kget('cvc:' + d, {}) || {}; for (const [pl, E] of Object.entries(C)) for (const [ev, [ok, f]] of Object.entries(E)) { const x = ((tot[pl] = tot[pl] || {})[ev] = (tot[pl] || {})[ev] || { ok: 0, fail: 0, today: 0 }); x.ok += ok; x.fail += f; if (d === days[0]) x.today += ok; } } return tot; };
    const st = () => ({ cfg: pubc(), health: health(), recent: db.prepare("SELECT data FROM docs WHERE col='convlog' ORDER BY id DESC LIMIT 50").all().map(r => J(r.data)), gaccs: gacc().map(a => ({ id: a.id, name: (kget(PLAT.google.mai + a.id, {}) || {}).name || a.name || a.id })), gactions: kget('gactions', []) || [] });
    if (sub === 'state') return send(res, 200, st());
    if (sub === 'gtm') { const c = cvcfg(); res.writeHead(200, { 'Content-Type': 'application/json', 'Content-Disposition': 'attachment; filename="reenlo-gtm-container.json"', 'Cache-Control': 'no-store' }); return res.end(JSON.stringify(gtmContainer(c), null, 2)); }
    if (u.role !== 'admin') return send(res, 403, { error: 'Only admins can change tracking.' });
    if (sub === 'save') { const c = cvcfg(); const keep = (v, old) => v === undefined || String(v).startsWith('••') ? old : str(v, 600).trim();
      if (['Placed', 'Confirmed', 'Packed', 'Shipped', 'Delivered'].includes(b.trigger)) c.trigger = b.trigger; if (['builtin', 'gtm'].includes(b.mode)) c.mode = b.mode; if (b.gtm !== undefined) { c.gtm = str(b.gtm, 20).trim().toUpperCase(); if (c.gtm && !/^GTM-[A-Z0-9]{4,12}$/.test(c.gtm)) return send(res, 400, { error: 'The GTM Container ID looks like GTM-XXXXXXX.' }); }
      if (b.ev) for (const k of Object.keys(CV_DEF.ev)) if (b.ev[k] !== undefined) c.ev[k] = b.ev[k] ? 1 : 0;
      for (const k of ['meta', 'tiktok', 'ga4']) { const x = b[k]; if (!x) continue; const t = c[k]; if (x.on !== undefined) t.on = x.on ? 1 : 0; if (x.browser !== undefined) t.browser = x.browser ? 1 : 0;
        if (k === 'ga4') { if (x.mid !== undefined) t.mid = str(x.mid, 30).trim().toUpperCase(); t.secret = keep(x.secret, t.secret); } else { if (x.pixel !== undefined) t.pixel = str(x.pixel, 40).trim(); t.token = keep(x.token, t.token); if (x.test !== undefined) t.test = str(x.test, 30).trim(); } }
      if (b.gads) { const x = b.gads, t = c.gads; if (x.on !== undefined) t.on = x.on ? 1 : 0; if (x.aw !== undefined) t.aw = str(x.aw, 30).trim().toUpperCase(); if (x.label !== undefined) t.label = str(x.label, 60).trim(); if (x.acc !== undefined) t.acc = gId(x.acc); if (x.del !== undefined) { t.del = gId(x.del); const a = (kget('gactions', []) || []).find(y => y.id === t.del); t.delName = a ? a.name : ''; }
        if (t.aw && !/^AW-\d{6,14}$/.test(t.aw)) return send(res, 400, { error: 'The Google Ads Conversion ID looks like AW-123456789.' }); }
      if (c.meta.pixel && !/^\d{8,20}$/.test(c.meta.pixel)) return send(res, 400, { error: 'The Meta Pixel / Dataset ID is a number (8–20 digits).' }); if (c.ga4.mid && !/^G-[A-Z0-9]{4,14}$/.test(c.ga4.mid)) return send(res, 400, { error: 'The GA4 Measurement ID looks like G-XXXXXXXXXX.' });
      kset('convt', c); logAct(who, 'Updated conversion tracking'); return send(res, 200, st()); }
    if (sub === 'gactions') { const a = gacc().find(y => gId(y.id) === gId(b.acc || cvcfg().gads.acc)); if (!a) return send(res, 400, { error: 'Connect a Google Ads account first (Ads → Google).' });
      try { const L = (await gQuery(a, "SELECT conversion_action.id, conversion_action.name, conversion_action.type, conversion_action.status, conversion_action.primary_for_goal FROM conversion_action WHERE conversion_action.status = 'ENABLED'")).map(r => ({ id: String(r.conversionAction.id), name: r.conversionAction.name, type: r.conversionAction.type || '', primary: r.conversionAction.primaryForGoal ? 1 : 0 })); kset('gactions', L); return send(res, 200, st()); } catch (e) { return send(res, 400, { error: e.message }); } }
    if (sub === 'test') { const plat = CV_PL.includes(b.plat) ? b.plat : 'meta'; const ev = Object.keys(CV_DEF.ev).includes(b.ev) ? b.ev : 'purchase'; const o = all('orders').filter(x => x.items && x.items.length).slice(-1)[0] || { id: 999999, name: 'Test Customer', phone: '01700000000', items: [{ pid: 1, name: 'Test bag', v: 'Black', qty: 1, price: 1500 }], ship: 60, disc: 0, meta: {} };
      if (!cvWants(plat, ev)) return send(res, 400, { error: 'This event is not sent to this platform.' });
      const code = ['ga4', 'gads'].includes(plat) ? '' : (str(b.code, 30) || cvcfg()[plat].test || (plat === 'meta' ? 'TEST' + String(Date.now()).slice(-5) : ''));
      const x = cvCtx({ ...o, id: 'test' + Date.now().toString(36) }, ev); const r = await cvSendX(x, { only: plat, test: code || 'TEST' }); const y = r[0] || { ok: 0, err: 'Nothing sent' };
      return send(res, 200, { ok: y.ok, msg: y.ok ? 'Test ' + (CV_N[plat][ev] || ev) + ' sent' + (code ? ' with test code ' + code + ' — check Test events in ' + (plat === 'meta' ? 'Events Manager' : 'TikTok Events Manager') : plat === 'ga4' ? ' — check Realtime in GA4' : '') + ' · ' + y.msg : y.err, ...st() }); }
    return send(res, 404, { error: 'Not found' }); }
  if (parts[0] === 'favs') { if (!need('orders')) return; const k = str(b.key, 80); let f = kget('favs', []) || []; f = f.includes(k) ? f.filter(x => x !== k) : [...f, k].slice(-200); kset('favs', f); return send(res, 200, f); }
  if (parts[0] === 'fraudlist') { if (!need('orders')) return; const c = fxCfg(); const ph = [...new Set((b.phones || []).map(x => String(x)).filter(x => /^01[3-9]\d{8}$/.test(x)))].slice(0, 60);
    const cache = kget('fraudcache', {}) || {}; const out = {}; const miss = [];
    for (const x of ph) { const h = cache[x]; if (h) out[x] = h.d.summary; else miss.push(x); }
    if (b.fetch && fxReady(c)) { const todo = miss.slice(0, 20); let i = 0; const run = async () => { while (i < todo.length) { const x = todo[i++]; try { out[x] = (await fxCheck(x)).summary; } catch (e) { out[x] = { error: e.message }; } } };
      await Promise.all([run(), run(), run()]); }
    return send(res, 200, out); }
  if (parts[0] === 'fraudcheck') { if (!need('orders')) return; const ph = String(b.phone || '').replace(/\D/g, '').slice(-11);
    if (!/^01[3-9]\d{8}$/.test(ph)) return send(res, 400, { error: 'Enter a valid 11-digit number' });
    if (b.cacheOnly) return send(res, 200, fxCached(ph) || { none: 1 });
    try { return send(res, 200, await fxCheck(ph, !!b.fresh)); } catch (e) { const h = fxCached(ph); return send(res, 200, h ? { ...h, stale: 1, error: e.message } : { error: e.message }); } }
  if (parts[0] === 'couriers') { if (!has(u, 'couri')) return send(res, 403, { error: 'You do not have permission: Courier Integration settings. Ask the admin.' });
    const D = dmAll(); const sub = parts[1];
    if (!sub) return send(res, 200, dmPublic());
    if (sub === 'rules') { const ids = new Set(D.list.map(m => String(m.id))); D.rules = (Array.isArray(b.rules) ? b.rules : []).slice(0, 30).map((r, i) => ({ id: i + 1, zone: ['in', 'out'].includes(r.zone) ? r.zone : '', codMin: Math.max(0, Math.round(num(r.codMin))), codMax: Math.max(0, Math.round(num(r.codMax))), kw: str(r.kw, 200), dm: r.dm === 'rotate' ? 'rotate' : ids.has(String(r.dm)) ? +r.dm : '' })).filter(r => r.dm !== '');
      dmSave(D); logAct(who, 'Updated courier rules (' + D.rules.length + ')'); return send(res, 200, dmPublic()); }
    if (sub === 'new') { const slug = CR[b.slug] ? b.slug : ''; if (!slug) return send(res, 400, { error: 'Choose a courier type.' }); const name = str(b.name, 40) || crName(slug) + (D.list.some(x => x.slug === slug) ? ' ' + (D.list.filter(x => x.slug === slug).length + 1) : '');
      if (D.list.some(x => x.name.toLowerCase() === name.toLowerCase())) return send(res, 400, { error: 'A delivery method with this name already exists.' });
      const m = { id: ++D.seq, name, slug, on: 1, pref: D.list.some(x => x.pref) ? 0 : 1, mode: 'live', cred: {}, webhook: crypto.randomBytes(14).toString('hex'), sfTok: '', login: { email: '', pw: '' }, note: '', names: 0, ...DM_ADV, log: [], lastAt: '', check: null };
      D.list.push(m); dmSave(D); logAct(who, 'Added delivery method ' + name + ' (' + crName(slug) + ')'); return send(res, 200, { ...dmPublic(), newId: m.id }); }
    const m = D.list.find(x => x.id === +sub); if (!m) return send(res, 404, { error: 'Delivery method not found.' }); const act = parts[2];
    if (act === 'delete') { if (all('orders').some(o => o.dm === m.id && o.cn && ['Packed', 'Shipped', 'On Hold'].includes(o.status))) return send(res, 400, { error: m.name + ' still has parcels on the way. Turn it off instead.' });
      D.list = D.list.filter(x => x.id !== m.id); D.rules = (D.rules || []).filter(r => r.dm !== m.id); if (m.pref && D.list[0]) (D.list.find(x => x.on) || D.list[0]).pref = 1; SFJAR.delete(m.id); dmSave(D); logAct(who, 'Deleted delivery method ' + m.name); return send(res, 200, dmPublic()); }
    if (act === 'regen') { m.webhook = crypto.randomBytes(14).toString('hex'); dmSave(D); logAct(who, 'New webhook secret for ' + m.name); return send(res, 200, dmPublic()); }
    if (act === 'clearlog') { m.log = []; dmSave(D); return send(res, 200, dmPublic()); }
    if (act === 'check') { const out = { at: bdNow() };
      if (m.slug === 'steadfast') { try { const j = await sfCall('GET', '/get_balance', null, m); out.ok = 1; out.bal = j.current_balance ?? null; out.msg = m.name + ' is connected. Parcels can be booked.'; } catch (e) { out.ok = 0; out.msg = e.message; }
        if ((m.login || {}).pw) { try { await sfLogin(m, true); out.login = 1; out.msg += ' Steadfast login works — customer rating can use it.'; } catch (e) { out.login = 0; out.msg += ' Login: ' + e.message; } } }
      else { const d = CR[m.slug]; const miss = d.fields.filter(([f]) => !(m.cred || {})[f]).map(x => x[1]); out.ok = miss.length ? 0 : 1; out.msg = miss.length ? 'Missing: ' + miss.join(', ') : 'Details are saved. ' + d.name + ' has no live test here — status updates arrive through the webhook.'; }
      m.check = out; dmSave(D); return send(res, 200, dmPublic()); }
    const ch = []; const set = (k, v) => { if (JSON.stringify(m[k]) !== JSON.stringify(v)) { m[k] = v; ch.push(k); } };
    if (b.name !== undefined) { const n = str(b.name, 40); if (!n) return send(res, 400, { error: 'Give the delivery method a name.' }); if (D.list.some(x => x.id !== m.id && x.name.toLowerCase() === n.toLowerCase())) return send(res, 400, { error: 'A delivery method with this name already exists.' });
      if (n !== m.name) { const old = m.name; for (const o of all('orders').filter(o => o.cour === old && (o.dm === m.id || !o.dm))) { o.cour = n; o.dm = m.id; put('orders', o); } set('name', n); } }
    if (b.on !== undefined) set('on', b.on ? 1 : 0); if (b.mode) set('mode', b.mode === 'sandbox' ? 'sandbox' : 'live');
    if (b.pref) { for (const x of D.list) x.pref = 0; m.pref = 1; m.on = 1; ch.push('preferred'); }
    if (b.cred && typeof b.cred === 'object') { const c = { ...(m.cred || {}) }; for (const [f] of CR[m.slug].fields) { const v = b.cred[f]; if (v === undefined) continue; const sv = str(v, 300).trim(); if (sv.startsWith('••')) continue; c[f] = sv; } set('cred', c); }
    if (b.sfTok !== undefined && !String(b.sfTok).startsWith('••')) set('sfTok', str(b.sfTok, 200).trim());
    if (b.login && typeof b.login === 'object') { const L = { ...(m.login || {}) }; if (b.login.email !== undefined) L.email = str(b.login.email, 120).trim(); if (b.login.pw && !String(b.login.pw).startsWith('••')) L.pw = encS(String(b.login.pw).slice(0, 200)); if (b.login.clear) { L.email = ''; L.pw = ''; } SFJAR.delete(m.id); set('login', L); }
    if (b.note !== undefined) set('note', str(b.note, 300)); if (b.names !== undefined) set('names', b.names ? 1 : 0);
    for (const k of ['limit', 'chIn', 'chOut', 'alertH']) if (b[k] !== undefined) set(k, Math.max(0, Math.round(num(b[k])))); if (b.codPct !== undefined) set('codPct', Math.max(0, Math.min(10, Math.round(num(b.codPct) * 100) / 100)));
    if (!m.on && m.pref) m.pref = 0;
    if (!D.list.some(x => x.pref && x.on)) { const f = D.list.find(x => x.on); if (f) f.pref = 1; }
    dmSave(D); if (ch.length) logAct(who, 'Delivery method ' + m.name + ': changed ' + ch.join(', ')); return send(res, 200, dmPublic()); }
  if (parts[0] === 'products') { if (!need('catalog')) return;
    if (parts[2] === 'delete' && deny('a.proddel')) return; if (parts[2] === 'flags' && deny('a.prodedit')) return; if (parts[2] === 'restock' && deny('a.restock')) return; if (parts[2] === 'stock' && deny('a.stock')) return; if (!parts[2] && deny('a.prodedit')) return; if (parts[2] === 'duplicate' && deny('a.prodedit')) return;
    if (parts[2] === 'delete') { const x = get('products', parts[1]); if (x) { x.active = 0; put('products', x); logAct(who, 'Archived product ' + x.name); } return send(res, 200, { ok: 1 }); }
    if (parts[2] === 'duplicate') { const x = get('products', parts[1]); if (!x || !x.active) return send(res, 404, { error: 'Not found' }); const { rs, notes, log, woo, ...base } = JSON.parse(JSON.stringify(x));
      const n = { ...base, id: nextId('products'), name: (str(x.name, 190) + ' (Copy)'), url: '', pub: 0, feat: 0, sample: 0, pos: 0, active: 1, sku: '', stock: 0, vars: (base.vars || []).map(v => ({ ...v, sku: '', stock: v.stock != null ? 0 : v.stock })) };
      put('products', n); logAct(who, 'Duplicated product ' + x.name); return send(res, 200, n); }
    if (parts[2] === 'flags') { const x = get('products', parts[1]); if (!x) return send(res, 404, { error: 'Not found' }); if (b.pub !== undefined) x.pub = b.pub ? 1 : 0; if (b.feat !== undefined) x.feat = b.feat ? 1 : 0; put('products', x); logAct(who, 'Updated product ' + x.name); return send(res, 200, x); }
    if (parts[2] === 'restock') { const x = get('products', parts[1]); if (!x) return send(res, 404, { error: 'Not found' }); const n = v => { const q = num(v); return q > 0 ? Math.round(q * 100) / 100 : 0; };
      x.rs = { sup: str(b.sup, 80), phone: str(b.phone, 30), lead: n(b.lead), safety: Math.round(n(b.safety)), low: Math.round(n(b.low)), wt: n(b.wt), moq: Math.round(n(b.moq)) }; put('products', x); logAct(who, 'Updated restock setup for ' + x.name); return send(res, 200, x); }
    if (parts[2] === 'stock') { const x = get('products', parts[1]); const v = x && x.vars[+b.vi]; if (!v) return send(res, 404, { error: 'Not found' }); const qn = Math.round(num(b.qty)); v.stock = Math.max(0, (v.stock || 0) + qn); put('products', x);
      put('stocklog', { id: nextId('stocklog'), at: bdNow(), pid: x.id, name: x.name, v: v.n, qty: qn, why: str(b.why, 100) || 'Stock adjustment', who }); logAct(who, `Stock ${qn > 0 ? '+' : ''}${qn}: ${x.name} (${v.n})`); return send(res, 200, x); }
    const id = +parts[1] || nextId('products'); const old = get('products', id) || {};
    const imgOk = v => /^(\/uploads\/|\/banners\/|https:\/\/)[^\s"'<>]+$/.test(str(v, 400)) ? str(v, 400) : '';
    const allCats = kget('cats', []).map(c => c.id); const cats = [...new Set((Array.isArray(b.cats) ? b.cats : [b.cat]).map(c => str(c, 40)).filter(c => allCats.includes(c)))].slice(0, 10);
    const name = str(b.name, 160) || 'New product', cat = cats[0] || str(b.cat, 40) || 'backpack';
    const regular = Math.max(0, num(b.regular)), saleIn = Math.max(0, num(b.sale));
    const price = saleIn > 0 && (!regular || saleIn < regular) ? saleIn : regular, cmp = regular > price ? regular : 0;
    const img = imgOk(b.img), gallery = (Array.isArray(b.gallery) ? b.gallery : []).map(imgOk).filter(Boolean).slice(0, 12);
    const manage = b.manage ? 1 : 0, status = ['instock', 'outofstock', 'onbackorder'].includes(b.status) ? b.status : 'instock', backorder = b.backorder ? 1 : 0;
    const sku = str(b.sku, 60);
    const colors = (Array.isArray(b.colors) ? b.colors : []).map(c => ({ n: str(c.n, 30), img: imgOk(c.img), hex: /^#[0-9a-f]{6}$/i.test(c.hex) ? c.hex : '#333333' })).filter(c => c.n).slice(0, 20);
    const sizes = [...new Set((Array.isArray(b.sizes) ? b.sizes : []).map(z => str(z, 20)).filter(Boolean))].slice(0, 12);
    const combos = b.combos && typeof b.combos === 'object' ? b.combos : {};
    const vprice = cb => { const r = num(cb && cb.regular) > 0 ? num(cb.regular) : regular; const sRaw = cb && cb.sale !== '' && cb.sale != null ? num(cb.sale) : (cb && num(cb.regular) > 0 ? 0 : saleIn); const sp = sRaw > 0 && sRaw < r ? sRaw : r; return { price: sp, cmp: r > sp ? r : 0, regular: r, sale: sRaw > 0 && sRaw < r ? sRaw : 0, cost: cb && cb.cost !== '' && cb.cost != null && num(cb.cost) >= 0 && String(cb.cost).trim() !== '' ? num(cb.cost) : Math.max(0, num(b.cost)) }; };
    const stockFor = c => manage ? Math.max(0, Math.round(num(c && c.stock))) : (status === 'outofstock' ? 0 : null);
    const back = (manage && backorder) || (!manage && status === 'onbackorder') ? 1 : 0;
    const vars = [];
    if (!colors.length && !sizes.length) vars.push({ n: 'Standard', hex: '#333333', stock: manage ? Math.max(0, Math.round(num(b.stock))) : stockFor(), back, imgs: [img, ...gallery].filter(Boolean), sku, ...vprice(null) });
    else for (const c of (colors.length ? colors : [null])) for (const z of (sizes.length ? sizes : [null])) {
      const key = (c ? c.n : '') + '|' + (z || ''); const cb = combos[key] || {}; if (cb.on === 0 || cb.on === false) continue;
      vars.push({ n: [c && c.n, z].filter(Boolean).join(' / '), color: c ? c.n : '', size: z || '', hex: c ? c.hex : '#333333', stock: stockFor(cb), back, imgs: [...new Set([c && c.img, img, ...gallery].filter(Boolean))], sku: str(cb.sku, 60) || [sku, c && c.n, z].filter(Boolean).join('-').toUpperCase().replace(/\s+/g, ''), ...vprice(cb) });
    }
    if (!vars.length) return send(res, 400, { error: 'Turn on at least one variation.' });
    const cheapest = vars.reduce((m, v) => (v.price < m.price ? v : m), vars[0]);
    const descHtml = cleanHtml(b.descHtml);
    const spec = typeof b.spec === 'object' && b.spec ? Object.fromEntries(Object.entries(b.spec).slice(0, 20).map(([k, v]) => [str(k, 40), str(v, 120)])) : (old.spec || {});
    const top = kget('cats', []).find(c => c.id === cat) || {}; const tcat = top.parent || cat;
    const url = String(b.url || '').toLowerCase().trim().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
    if (url && /^\d+$/.test(url)) return send(res, 400, { error: 'The custom URL needs at least one letter.' });
    if (url && all('products').some(q => q.id !== id && q.active && q.url === url)) return send(res, 400, { error: 'This URL is already used by another product. Please choose a different one.' });
    const x = { ...old, id, name, url, cat, cats: cats.length ? cats : [cat], t: { backpack: 'backpack', travel: 'travel', cross: 'cross', gym: 'gym' }[tcat] || old.t || 'backpack', desc: descHtml ? htmlText(descHtml) : str(b.desc, 8000), descHtml, pub: b.pub ? 1 : 0, active: 1, sample: 0,
      regular, sale: saleIn && saleIn < regular ? saleIn : 0, price: cheapest.price, cmp: cheapest.cmp, cost: cheapest.cost, costBase: Math.max(0, num(b.cost)), feat: b.feat ? 1 : 0, freeShip: b.freeShip ? 1 : 0, pos: Math.min(9999, Math.max(0, Math.round(num(b.pos)) || 0)), ...(b.cids && typeof b.cids === 'object' ? (() => { const c = Object.fromEntries(Object.entries(b.cids).map(([k, v]) => [cvSlug(k), str(v, 60).trim()]).filter(([k, v]) => v).slice(0, 50)); return { cids: Object.keys(c).length ? c : undefined, cgid: str(b.cgid, 60).trim() || undefined }; })() : {}), protect: b.protect ? 1 : 0,
      img, gallery, sku, manage, status, backorder, colors, sizes, combos: Object.fromEntries(Object.entries(combos).slice(0, 300).map(([k, c]) => [str(k, 70), { on: c.on === 0 || c.on === false ? 0 : 1 }])), vars, spec, seo: b.seo && typeof b.seo === 'object' ? { t: str(b.seo.t, 80), d: str(b.seo.d, 200), k: str(b.seo.k, 80), alt: str(b.seo.alt, 120) } : (old.seo || {}) };
    if (!has(u, 'a.prodprice')) { const vp = v => v.n + ':' + v.price + ':' + (v.cmp || 0); const ov = (old.vars || []).map(vp).sort().join('|'), nv = (x.vars || []).map(vp).sort().join('|');
      if (!old.id || old.regular !== x.regular || (old.sale || 0) !== (x.sale || 0) || (ov && ov !== nv && (old.vars || []).length === (x.vars || []).length)) return send(res, 403, { error: old.id ? 'You do not have permission to change product prices. Ask the admin.' : 'You do not have permission to set prices, so you cannot add new products. Ask the admin.' }); }
    put('products', x); logAct(who, (old.id ? 'Edited' : 'Added') + ' product ' + x.name); return send(res, 200, x); }
  if (parts[0] === 'reviews') { if (!need('catalog')) return; if (parts[2] === 'delete') { del('reviews', parts[1]); return send(res, 200, { ok: 1 }); } const r = get('reviews', parts[1]); if (!r) return send(res, 404, { error: 'Not found' }); if (parts[2] === 'reply') { const t = str(b.t, 1000).trim(); if (t) r.reply = { t, at: bdToday() }; else delete r.reply; put('reviews', r); logAct(who, (t ? 'Replied to' : 'Removed reply on') + ' review #' + r.id); return send(res, 200, r); } r.ok = b.ok ? 1 : 0; put('reviews', r); return send(res, 200, r); }
  if (parts[0] === 'coupons') { if (!need('marketing')) return; const ex = all('coupons').find(c => c.code === str(b.code, 30).toUpperCase());
    const c = { ...(ex || { id: nextId('coupons'), used: 0 }), code: str(b.code, 30).toUpperCase(), type: ['%', '৳', 'ship'].includes(b.type) ? b.type : '%', val: Math.max(0, num(b.val)), min: Math.max(0, num(b.min)), lim: Math.max(0, num(b.lim)), ret: b.ret ? 1 : 0, once: b.once ? 1 : 0, on: b.on ? 1 : 0 };
    if (!c.code) return send(res, 400, { error: 'Code needed' }); put('coupons', c); return send(res, 200, c); }
  if (parts[0] === 'expenses') { if (!need('finance')) return; if (parts[2] === 'delete' && deny('a.expdel')) return; if (parts[2] === 'delete') { del('expenses', parts[1]); return send(res, 200, { ok: 1 }); }
    const ex = parts[1] && parts[1] !== 'new' ? get('expenses', +parts[1]) : null; if (parts[1] && parts[1] !== 'new' && !ex) return send(res, 404, { error: 'Expense not found' }); if (ex && deny('a.expdel')) return;
    const usd = Math.abs(num(b.usd) || 0), bdt = Math.abs(num(b.bdt) || 0); if (!usd && !bdt) return send(res, 400, { error: 'Enter an amount.' }); if (!str(b.cat, 40)) return send(res, 400, { error: 'Choose a category.' });
    const e = { ...(ex || { id: nextId('expenses'), by: who, at: bdNow() }), date: /^\d{4}-\d{2}-\d{2}$/.test(b.date) ? b.date : bdToday(), cat: str(b.cat, 40), sub: str(b.sub, 40), src: str(b.src, 300), usd, bdt, acc: +b.acc || fcfg().defAcc, adacc: str(b.adacc, 60), aid: +b.aid || (ex && ex.aid) || 0, files: finFiles(b.files), ...(ex ? { ed: who, edAt: bdNow() } : {}) };
    put('expenses', e); logAct(who, (ex ? 'Edited expense ' : 'Added expense ') + e.cat + ' ৳' + (bdt || Math.round(usd * fRate()))); return send(res, 200, e); }
  if (parts[0] === 'blockip') { if (!need('orders') || deny('a.block')) return; const ip = str(b.ip, 60); let l = kget('blockedIp', []) || []; l = l.includes(ip) ? l.filter(x => x !== ip) : [...l, ip]; kset('blockedIp', l); logAct(who, (l.includes(ip) ? 'Blocked IP ' : 'Unblocked IP ') + ip); return send(res, 200, l); }
  if (parts[0] === 'blocked') { if (!need('orders') || deny('a.block')) return; const ph = str(b.phone, 11); let l = kget('blocked', []); l = l.includes(ph) ? l.filter(x => x !== ph) : [...l, ph]; kset('blocked', l); logAct(who, (l.includes(ph) ? 'Blocked ' : 'Unblocked ') + ph); return send(res, 200, l); }
  if (parts[0] === 'upload') { if (!(can(u, 'content') || can(u, 'catalog'))) return send(res, 403, { error: 'Your role cannot upload.' });
    const m2 = String(b.data || '').match(/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/); if (!m2) return send(res, 400, { error: 'Please choose a JPG, PNG or WEBP image.' });
    const buf = Buffer.from(m2[2], 'base64'); if (buf.length > 8e6) return send(res, 400, { error: 'Image is too large (max 8 MB).' });
    { const sg = buf.subarray(0, 12).toString('hex'); if (!(sg.startsWith('ffd8ff') || sg.startsWith('89504e47') || (sg.startsWith('52494646') && buf.subarray(8, 12).toString() === 'WEBP'))) return send(res, 400, { error: 'This file is not a real JPG, PNG or WEBP picture.' }); }
    const ext = m2[1] === 'jpeg' ? 'jpg' : m2[1]; const name = Date.now().toString(36) + crypto.randomBytes(4).toString('hex') + '.' + ext;
    fs.mkdirSync(path.join(DATA_DIR, 'uploads'), { recursive: true }); fs.writeFileSync(path.join(DATA_DIR, 'uploads', name), buf); logAct(who, 'Uploaded image ' + name); for (const w of IMG_W) imgVariant('uploads', name, w).catch(() => { }); setTimeout(() => imgWarm().catch(() => { }), 90e3);
    return send(res, 200, { url: '/uploads/' + name }); }
  if (parts[0] === 'content') { const catsOnly = Object.keys(b).length && Object.keys(b).every(k => k === 'cats'); if (catsOnly ? deny('cats') : !need('content')) return;
    if (b.ann) kset('ann', { show: b.ann.show ? 1 : 0, items: (b.ann.items || []).map(x => str(x, 80)).filter(Boolean).slice(0, 12), speed: Math.max(5, Math.min(90, num(b.ann.speed) || 25)), bg: str(b.ann.bg, 9), fg: str(b.ann.fg, 9), pause: b.ann.pause ? 1 : 0 });
    if (b.upsell && typeof b.upsell === 'object') kset('upsell', upsClean(b.upsell));
    if (b.thanks && typeof b.thanks === 'object') kset('thanks', thxClean(b.thanks, kget('thanks', {})));
    if (Array.isArray(b.promise)) kset('promise', b.promise.slice(0, 6).map(x => ({ icon: ['truck', 'thumb', 'return', 'shield', 'cod', 'bolt', 'swap', 'star'].includes(x && x.icon) ? x.icon : 'star', t: str(x && x.t, 60), d: str(x && x.d, 220) })).filter(x => x.t));
    if (b.trust) kset('trust', b.trust.map(x => str(x, 140)).filter(Boolean).slice(0, 8));
    if (Array.isArray(b.pfeat)) kset('pfeat', b.pfeat.map(x => ({ t: str(x && x.t, 40), d: str(x && x.d, 120) })).filter(x => x.t).slice(0, 6));
    if (Array.isArray(b.tbox)) kset('tbox', b.tbox.map(x => str(x, 60)).filter(Boolean).slice(0, 6));
    if (b.hero) kset('hero', b.hero.slice(0, 8).map(h => ({ img: /^(\/uploads\/|\/banners\/|https:\/\/)[^\s"'<>]+$/.test(str(h.img, 300)) ? str(h.img, 300) : '', h: str(h.h, 80), p: str(h.p, 200), b: str(h.b, 30), tag: str(h.tag, 60), bg: str(h.bg, 9) || '#A60002', t: str(h.t, 10) || 'backpack', c: str(h.c, 9) || '#111111', cat: str(h.cat, 30), pid: Math.max(0, Math.round(num(h.pid))) })));
    const imgOk = v => /^(\/uploads\/|\/banners\/|https:\/\/)[^\s"'<>]+$/.test(str(v, 300)) ? str(v, 300) : '';
    const linkOk = v => /^https:\/\/[^\s"'<>]+$/.test(str(v, 300)) ? str(v, 300) : '';
    if (b.cats) { const prev = kget('cats', []) || []; const list = b.cats.slice(0, 120).map(c => ({ id: str(c.id, 30).toLowerCase().replace(/[^a-z0-9-]/g, '-'), name: str(c.name, 40), parent: str(c.parent, 30), hero: c.hero ? 1 : 0, c: str(c.c, 9) || '#333333', img: imgOk(c.img), slug: slugify(str(c.slug, 80)).slice(0, 60), desc: str(c.desc, 4000), seoT: str(c.seoT, 80), seoD: str(c.seoD, 200) })).filter(c => c.id && c.name);
      const ids = new Set(list.map(c => c.id)); list.forEach(c => { if (!ids.has(c.parent) || c.parent === c.id || (list.find(x => x.id === c.parent) || {}).parent) c.parent = ''; if (c.parent) c.hero = 0; });
      const used = new Set(); for (const c of [...list.filter(x => prev.some(y => y.id === x.id)), ...list.filter(x => !prev.some(y => y.id === x.id))]) { let sl = c.slug || slugify(c.name).slice(0, 60) || c.id; const base = sl; let k = 2; while (used.has(sl) || (list.some(x => x.id === sl && x !== c))) sl = base + '-' + k++; used.add(sl); c.slug = sl;
        const o = prev.find(x => x.id === c.id); const olds = new Set((o && o.oldSlugs) || []); if (o && (o.slug || o.id) !== sl) olds.add(o.slug || o.id); olds.delete(sl); olds.delete(c.id); c.oldSlugs = [...olds].slice(-10); }
      kset('cats', list); }
    if (b.catSpin !== undefined) kset('catSpin', b.catSpin ? 1 : 0);
    if (b.coDesign !== undefined) kset('codesign', b.coDesign === 'meta' ? 'meta' : 'std');
    if (b.flb && typeof b.flb === 'object') kset('flb', { prod: b.flb.prod ? 1 : 0, co: b.flb.co ? 1 : 0 });
    if (b.catSpeed !== undefined) kset('catSpeed', Math.max(4, Math.min(90, Math.round(num(b.catSpeed)) || 18)));
    if (b.fchat && typeof b.fchat === 'object') { const f = b.fchat, ph = v => str(v, 20).replace(/[^\d+]/g, ''); kset('fchat', { on: f.on ? 1 : 0, mode: f.mode === 'one' ? 'one' : 'open', hideCk: f.hideCk === 0 ? 0 : 1, wa: { on: f.wa && f.wa.on ? 1 : 0, num: ph(f.wa && f.wa.num), msg: String((f.wa && f.wa.msg) || '').replace(/\r/g, '').slice(0, 600), gen: String((f.wa && f.wa.gen) || '').replace(/\r/g, '').slice(0, 400) }, ms: { on: f.ms && f.ms.on ? 1 : 0, page: str(f.ms && f.ms.page, 120).replace(/^https?:\/\/(www\.|m\.)?(facebook\.com|fb\.com|m\.me)\//i, '').replace(/[?#].*$/, '').replace(/\/+$/, '') }, call: { on: f.call && f.call.on ? 1 : 0, num: ph(f.call && f.call.num) } }); logAct(who, 'Updated floating chat buttons'); }
    if (b.footer) { const f = b.footer; kset('footer', { logo: imgOk(f.logo), tagline: str(f.tagline, 80), about: str(f.about, 400), phone: str(f.phone, 40), email: str(f.email, 120), addr: str(f.addr, 200), fb: linkOk(f.fb), ig: linkOk(f.ig), tt: linkOk(f.tt), copy: str(f.copy, 300),
      bg: /^#[0-9a-f]{6}$/i.test(str(f.bg, 7)) ? str(f.bg, 7) : '', wa: str(f.wa, 20).replace(/[^\d+]/g, ''),
      lLoc: str(f.lLoc, 40), lCall: str(f.lCall, 40), lMail: str(f.lMail, 40), design: ['sig', 'simple'].includes(f.design) ? f.design : 'classic', ctaS: str(f.ctaS, 120), bWa: str(f.bWa, 30), bCall: str(f.bCall, 30), bdg: str(f.bdg, 80),
      cols: [0, 1, 2].map(i => { const c = (Array.isArray(f.cols) && f.cols[i]) || {}; return { on: c.on === 0 ? 0 : 1, t: str(c.t, 40), links: String(c.links || '').split('\n').map(l => str(l, 220)).filter(l => l.includes('|') && /\|\s*(\/|https:\/\/|tel:|mailto:)/.test(l)).slice(0, 20).join('\n') }; }),
      show: { about: f.show && f.show.about === 0 ? 0 : 1, soc: f.show && f.show.soc === 0 ? 0 : 1, cards: f.show && f.show.cards === 0 ? 0 : 1, tag: f.show && f.show.tag === 0 ? 0 : 1, cta: f.show && f.show.cta === 0 ? 0 : 1, wm: f.show && f.show.wm === 0 ? 0 : 1, bdg: f.show && f.show.bdg === 0 ? 0 : 1 } }); }
    if (b.brand && typeof b.brand === 'object') { const x = b.brand, o = brandCfg(); const hx = v => /^#[0-9a-f]{6}$/i.test(str(v, 7)) ? str(v, 7) : '#A60002'; const px = (v, d) => Math.max(14, Math.min(90, Math.round(num(v)) || d));
      const nb = { name: str(x.name, 40) || 'REENLO', tagline: str(x.tagline, 80), logo: imgOk(x.logo), lh: px(x.lh, 26), lhm: px(x.lhm, 26), icon: imgOk(x.icon), share: imgOk(x.share), theme: hx(x.theme), app: x.app ? 1 : 0, appName: str(x.appName, 40) || 'REENLO', appShort: str(x.appShort, 14) || 'REENLO', bootLogo: x.bootLogo ? 1 : 0, invLogo: imgOk(x.invLogo), lpLogo: imgOk(x.lpLogo), adminLogo: imgOk(x.adminLogo), loginLogo: imgOk(x.loginLogo) };
      nb.logoW = nb.logo === o.logo ? o.logoW : 0; nb.logoH = nb.logo === o.logo ? o.logoH : 0; kset('brand', nb);
      if (x.footLogo !== undefined) kset('footer', { ...(kget('footer', {}) || {}), logo: imgOk(x.footLogo) });
      const lm = nb.logo.match(/^\/(uploads|banners)\/([a-z0-9][a-z0-9._-]*\.(?:jpe?g|png|webp))$/i);
      if (lm && !nb.logoW && IMG_TOOL.bin) imgDimRun(imgSrcPath(lm[1].toLowerCase(), lm[2])).then(d => { if (d) { const c = kget('brand', {}) || {}; if (c.logo === nb.logo) kset('brand', { ...c, logoW: d[0], logoH: d[1] }); } }).catch(() => { });
      setTimeout(() => imgWarm().catch(() => { }), 3000); }
    if (b.pages) { const cur = kget('pages', {}); if (b.pages.about) { const t = str(b.pages.about.title, 80), bd = str(b.pages.about.body, 20000); if (!t.trim() && !bd.trim()) delete cur.about; else cur.about = { title: t || 'About Us', body: bd }; }
      for (const k of ['privacy', 'refund', 'terms', 'contact']) if (b.pages[k]) cur[k] = { title: str(b.pages[k].title, 80) || (cur[k] || {}).title || k, body: str(b.pages[k].body, 20000) }; kset('pages', cur); }
    logAct(who, 'Updated website content'); return send(res, 200, { ok: 1 }); }
  if (parts[0] === 'landings') { if (!need('content')) return; const L = landings();
    if (parts[1] === 'delete') { kset('landings', L.filter(x => x.slug !== b.slug)); logAct(who, 'Deleted landing page /' + b.slug); return send(res, 200, { ok: 1 }); }
    if (parts[1] === 'fetchimgs') { const myHost = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim().toLowerCase().replace(/:\d+$/, ''); return send(res, 200, await lpFetchImgs(b.urls, myHost)); }
    const old = L.find(x => x.slug === b.orig); const x = lpClean(b, old || {}); if (!x.slug) return send(res, 400, { error: 'Please add a page address (URL).' });
    if (LP_RESERVED.includes(x.slug)) return send(res, 400, { error: 'This address is used by the website. Please choose another.' });
    if (L.some(y => y.slug === x.slug && y.slug !== b.orig)) return send(res, 400, { error: 'Another landing page already uses this address.' });
    kset('landings', old ? L.map(y => y.slug === b.orig ? x : y) : [...L, x]); logAct(who, (old ? 'Edited' : 'Created') + ' landing page /' + x.slug); return send(res, 200, x); }
  if (parts[0] === 'migrate') { if (u.role !== 'admin') return send(res, 403, { error: 'Only the admin can do this.' });
    if (parts[1] === 'status') return send(res, 200, { job: imgJob || kget('imgjob_last', null), external: imgRefs().length, main: mainDomain() });
    if (parts[1] === 'images') { if (imgJob && imgJob.state === 'running') return send(res, 409, { error: 'Already running.' }); moveImages().catch(e => { imgJob = { ...(imgJob || {}), state: 'error', error: e.message }; }); logAct(who, 'Started moving images to this server'); return send(res, 200, { ok: 1 }); }
    if (parts[1] === 'domain') { const d = String(b.main || ''); if (d && !HOSTS.includes(d)) return send(res, 400, { error: 'Unknown domain.' }); kset('mainDomain', d); logAct(who, 'Main website address set to ' + (d || 'none')); return send(res, 200, { ok: 1 }); }
    return send(res, 404, { error: 'Not found' }); }
  if (parts[0] === 'settings') { if (u.role !== 'admin') return send(res, 403, { error: 'Only the admin can change settings.' });
    if (b.ship) kset('ship', { in: num(b.ship.in), out: num(b.ship.out), free: num(b.ship.free) });
    if (b.pay) kset('pay', { cod: b.pay.cod ? 1 : 0, ssl: b.pay.ssl ? 1 : 0 });
    if (b.rate) kset('rate', num(b.rate)); if (b.rules) kset('rules', { maxPerDay: Math.max(1, num(b.rules.maxPerDay) || 3) });
    if (b.steadfast) { const D = dmAll(); const m = D.list.find(x => x.slug === 'steadfast' && x.pref) || D.list.find(x => x.slug === 'steadfast'); if (m) { if (b.steadfast.key && !b.steadfast.key.startsWith('••')) m.cred.key = str(b.steadfast.key, 200); if (b.steadfast.secret && !b.steadfast.secret.startsWith('••')) m.cred.secret = str(b.steadfast.secret, 200); dmSave(D); } }
    if (b.ssl) { const s = kget('ssl'); s.store_id = str(b.ssl.store_id, 100); if (b.ssl.store_pass && !b.ssl.store_pass.startsWith('••')) s.store_pass = str(b.ssl.store_pass, 200); s.live = b.ssl.live ? 1 : 0; kset('ssl', s); }
    logAct(who, 'Updated settings'); return send(res, 200, { ok: 1 }); }
  if (parts[0] === 'users') { if (u.role !== 'admin') return send(res, 403, { error: 'Only the admin can manage staff.' }); const fid = founderId();
    const cleanP = a => Array.isArray(a) ? [...new Set(a.filter(k => PERM_KEYS.includes(k)))] : null; const DEPTS = ['Management', 'Call Center', 'Packing & Shipping', 'Returns', 'Inventory', 'Marketing', 'Accounts', 'Showroom'];
    const deptOk = v => String(v || '').split(',').map(x => x.trim()).filter(x => DEPTS.includes(x)).join(', ');
    const roleOk = r => r === 'admin' || r === 'user' || !!PERM_PRESETS[r];
    if (parts[1] === 'new') { const email = str(b.email, 120).toLowerCase(); const role = b.role === 'admin' ? 'admin' : 'user'; if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || String(b.password || '').length < 8) return send(res, 400, { error: 'Email and a password of at least 8 characters are needed.' });
      const pk = cleanP(b.perms) || (PERM_PRESETS[b.preset] ? PERM_PRESETS[b.preset].keys : ['dash']);
      const g = db.prepare('SELECT id,gone FROM users WHERE email=?').get(email); if (g && !g.gone) return send(res, 400, { error: 'That email already has an account.' });
      if (g) db.prepare("UPDATE users SET name=?,role=?,hash=?,perms=?,dept=?,active=1,gone=0 WHERE id=?").run(str(b.name, 60), role, hashPw(String(b.password)), JSON.stringify(pk), deptOk(b.dept), g.id);
      else db.prepare('INSERT INTO users(email,name,role,hash,perms,dept) VALUES(?,?,?,?,?,?)').run(email, str(b.name, 60), role, hashPw(String(b.password)), JSON.stringify(pk), deptOk(b.dept));
      const nid = db.prepare('SELECT id FROM users WHERE email=?').get(email).id; logAct(who, 'Added user ' + email + ' (' + (role === 'admin' ? 'Admin' : 'User') + ')'); return send(res, 200, { ok: 1, id: nid }); }
    const t = db.prepare('SELECT * FROM users WHERE id=?').get(+parts[1]); if (!t || t.gone) return send(res, 404, { error: 'Not found' });
    if (t.id === fid && u.id !== fid) return send(res, 403, { error: 'Only the founder can change the founder account.' });
    if (t.id === fid && (b.active === 0 || b.remove || (b.role && b.role !== 'admin'))) return send(res, 400, { error: 'The founder account cannot be deactivated, removed or changed to a user.' });
    if (t.id === u.id && (b.active === 0 || b.remove || (b.role && b.role !== 'admin'))) return send(res, 400, { error: 'You cannot remove your own admin access.' });
    if (b.remove) { db.prepare('UPDATE users SET gone=1,active=0 WHERE id=?').run(t.id); db.prepare('DELETE FROM sessions WHERE uid=?').run(t.id); logAct(who, 'Removed user ' + t.email); return send(res, 200, { ok: 1 }); }
    if (b.role && roleOk(b.role) && b.role !== t.role) { let pk = null; if (t.role !== 'admin' && b.role === 'user' && !t.perms) pk = [...permsOf(t)]; if (t.role === 'admin' && b.role === 'user' && !t.perms) pk = PERM_PRESETS.manager.keys;
      db.prepare('UPDATE users SET role=? WHERE id=?').run(b.role === 'admin' ? 'admin' : 'user', t.id); if (pk) db.prepare('UPDATE users SET perms=? WHERE id=?').run(JSON.stringify(pk), t.id); }
    if (b.perms !== undefined) { const pk = cleanP(b.perms); if (!pk) return send(res, 400, { error: 'Bad permission list.' }); if (t.role !== 'admin' && !t.perms) db.prepare("UPDATE users SET role='user' WHERE id=?").run(t.id);
      const before = permsOf(t), add = pk.filter(k => !(before instanceof Set) || !before.has(k)), rem = before instanceof Set ? [...before].filter(k => !pk.includes(k)) : [];
      db.prepare('UPDATE users SET perms=? WHERE id=?').run(JSON.stringify(pk), t.id); if (add.length || rem.length) logAct(who, 'Permissions for ' + (t.name || t.email) + ': ' + [add.length ? '+' + add.join(', +') : '', rem.length ? '−' + rem.join(', −') : ''].filter(Boolean).join(' ').slice(0, 280)); return send(res, 200, { ok: 1 }); }
    if (b.name !== undefined) db.prepare('UPDATE users SET name=? WHERE id=?').run(str(b.name, 60), t.id);
    if (b.dept !== undefined) db.prepare('UPDATE users SET dept=? WHERE id=?').run(deptOk(b.dept), t.id);
    if (b.email !== undefined) { const e = str(b.email, 120).toLowerCase(); if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(e)) return send(res, 400, { error: 'Please enter a valid email.' }); try { db.prepare('UPDATE users SET email=? WHERE id=?').run(e, t.id); } catch (er) { return send(res, 400, { error: 'That email already has an account.' }); } }
    if (b.active !== undefined) { db.prepare('UPDATE users SET active=? WHERE id=?').run(b.active ? 1 : 0, t.id); if (!b.active) db.prepare('DELETE FROM sessions WHERE uid=?').run(t.id); }
    if (b.password) { if (String(b.password).length < 8) return send(res, 400, { error: 'Password must be at least 8 characters.' }); db.prepare('UPDATE users SET hash=? WHERE id=?').run(hashPw(String(b.password)), t.id); db.prepare('DELETE FROM sessions WHERE uid=? AND token<>?').run(t.id, cookies(req).rs || ''); }
    logAct(who, 'Updated user ' + t.email); return send(res, 200, { ok: 1 }); }
  return send(res, 404, { error: 'Not found' });
}
function setStatus(o, s, who) {
  const S = ['Pending', 'Confirmed', 'Processing', 'Packed', 'Shipped', 'Delivered', 'Partial', 'Cancelled', 'Returned', 'On Hold', 'No Answer', 'Good No Response', 'Advance Payment', 'Pending Return', 'Pending Cancel', 'Lost']; if (!S.includes(s)) return;
  const wasOut = ['Cancelled', 'Returned', 'Lost'].includes(o.status), nowOut = ['Cancelled', 'Returned', 'Lost'].includes(s);
  if (!wasOut && nowOut) moveStock(o.items, +1, s + ' #' + o.id, who); if (wasOut && !nowOut) moveStock(o.items, -1, 'Reopened #' + o.id, who);
  o.log.push(bdNow() + ' ' + o.status + ' → ' + s + ' (' + who + ')'); o.status = s; logAct(who, 'Order #' + o.id + ' → ' + s); mktFire('o', o.id, s); cvFire(o, s); wSync(o, s);
  if (o.list === 'web' && APPROVED_ST.includes(s)) { o.list = 'main'; o.approvedAt = bdNow(); o.approvedBy = who; o.log.push(bdNow() + ' Moved from Web Orders to Order List (' + who + ')'); }
}
const APPROVED_ST = ['Confirmed', 'Processing', 'Packed', 'Shipped', 'Delivered', 'Partial'];
/* An order closes its open incomplete checkout: the one with the same phone, and any from the same device in the last
   24 hours (the customer may have typed another number first). */
const INC_DEV_MIN = 24 * 60;
function incDone(phone, did) { db.prepare("DELETE FROM docs WHERE col='incomplete' AND json_extract(data,'$.phone')=? AND json_extract(data,'$.st')='New'").run(phone);
  did = String(did || ''); if (did.length < 8) return; for (const r of db.prepare("SELECT data FROM docs WHERE col='incomplete' AND json_extract(data,'$.did')=? AND json_extract(data,'$.st')='New'").all(did)) { const i = J(r.data); if (i && gAgeMin(i.date || i.first) < INC_DEV_MIN) del('incomplete', i.id); } }
/* the open incomplete checkout to update: same phone, else the same device's recent one (the customer changed the number) */
function incFind(phone, did) { const L = all('incomplete'); let ex = L.find(i => i.phone === phone && i.st === 'New'); did = String(did || '');
  if (!ex && did.length >= 8) { ex = L.filter(i => i.did === did && i.st === 'New' && gAgeMin(i.date || i.first) < INC_DEV_MIN).sort((a, b) => String(b.date).localeCompare(String(a.date)))[0];
    if (ex) ex = { ...ex, alt: [...new Set([...(ex.alt || []), ex.phone])].filter(x => x && x !== phone).slice(-5) }; }
  return ex; }

const escH = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const SEO_DEF = { canon: 'reenlo.com', homeT: 'REENLO — Premium Bags in Bangladesh | Carry Your Confidence', homeD: 'Premium backpacks, travel bags, duffel and cross bags from REENLO. Cash on delivery all over Bangladesh, 15-day replacement guarantee.', gsc: '', bing: '', org: 'REENLO', phone: '', fb: '', ig: '', yt: '', tt: '' };
const seoCfg = () => ({ ...SEO_DEF, ...(kget('seo', {}) || {}) });
const CANON = () => 'https://' + (String(seoCfg().canon || '').replace(/^https?:\/\//, '').replace(/\/.*$/, '') || SHOP_HOST());
const absU = (req, u) => !u ? '' : /^https?:\/\//.test(u) ? u : originOf(req) + u;
const ldJ = o => `<script type="application/ld+json">${JSON.stringify(o).replace(/</g, '\\u003c')}</script>`;
const cut = (t, n) => { t = String(t || '').replace(/\s+/g, ' ').trim(); return t.length > n ? t.slice(0, n - 1).replace(/\s+\S*$/, '') + '…' : t; };
/* ---------- blog: posts written in the admin (Store → Blog), shown at /blog ---------- */
const postsPub = () => all('posts').filter(x => x.st === 'pub' && x.slug).sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || b.id - a.id);
const postBy = sl => postsPub().find(x => x.slug === sl);
const mdPlain = t => String(t || '').replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/\[\[[^\]]*\]\]/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/[#*_>|`-]+/g, ' ').replace(/\s+/g, ' ').trim();
const postEx = x => x.ex || cut(mdPlain(x.body), 170);
const postCard = x => ({ id: x.id, slug: x.slug, title: x.title, ex: postEx(x), img: x.img || '', date: x.date || '', upd: x.upd || '' });
const okUrl = u => /^(https?:\/\/|\/(?!\/))[^\s"'<>]*$/.test(u) ? u : '';
const okImg = u => /^(\/uploads\/|\/banners\/|https:\/\/)[^\s"'<>]+$/.test(u) ? u : '';
// A small, safe Markdown for posts: ## / ### headings, paragraphs, - lists, 1. lists, > quotes, | tables |, ![alt](picture),
// **bold**, *italic*, [link](url), and [[product:12]] / [[products:12,13]] for product cards. Everything else is shown as text.
function blogInline(t) { let h = escH(t);
  h = h.replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<i>$2</i>');
  h = h.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, txt, u) => { const url = okUrl(u.replace(/&amp;/g, '&')); if (!url) return txt; const ext = /^https?:\/\//.test(url) && !/^https?:\/\/(www\.)?(reenlo|reenlobd)\.com/.test(url); return `<a href="${escH(url)}"${ext ? ' target="_blank" rel="noopener"' : ''}>${txt}</a>`; });
  return h; }
function blogMd(src) { const L = String(src || '').replace(/\r/g, '').split('\n'); const out = []; let i = 0;
  const isT = l => /^\s*\|.*\|\s*$/.test(l), cells = l => l.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim());
  while (i < L.length) { const l = L[i], x = l.trim(); if (!x) { i++; continue; }
    let m;
    if ((m = x.match(/^(#{2,3})\s+(.+)$/))) { out.push(`<h${m[1].length}>${blogInline(m[2])}</h${m[1].length}>`); i++; continue; }
    if ((m = x.match(/^\[\[products?:([\d,\s]+)\]\]$/))) { const ids = m[1].split(',').map(v => +v).filter(Boolean).slice(0, 8); if (ids.length) out.push(`<div class="bprods" data-pids="${ids.join(',')}"></div>`); i++; continue; }
    if ((m = x.match(/^!\[([^\]]*)\]\(([^)\s]+)\)$/))) { const u = okImg(m[2]); if (u) out.push(`<figure><img src="${escH(imgSmall(u, 900))}" alt="${escH(m[1])}" loading="lazy">${m[1] ? `<figcaption>${escH(m[1])}</figcaption>` : ''}</figure>`); i++; continue; }
    if (isT(l)) { const rows = []; while (i < L.length && isT(L[i])) rows.push(cells(L[i++])); const body = rows.filter(r => !r.every(c => /^:?-{2,}:?$/.test(c))); if (body.length) { const [hd, ...rest] = body; out.push(`<div class="btbl"><table><thead><tr>${hd.map(c => `<th>${blogInline(c)}</th>`).join('')}</tr></thead><tbody>${rest.map(r => `<tr>${r.map(c => `<td>${blogInline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`); } continue; }
    if (/^[-*•]\s+/.test(x)) { const it = []; while (i < L.length && /^\s*[-*•]\s+/.test(L[i])) it.push(L[i++].trim().replace(/^[-*•]\s+/, '')); out.push('<ul>' + it.map(t => `<li>${blogInline(t)}</li>`).join('') + '</ul>'); continue; }
    if (/^\d+[.)]\s+/.test(x)) { const it = []; while (i < L.length && /^\s*\d+[.)]\s+/.test(L[i])) it.push(L[i++].trim().replace(/^\d+[.)]\s+/, '')); out.push('<ol>' + it.map(t => `<li>${blogInline(t)}</li>`).join('') + '</ol>'); continue; }
    if (/^>\s?/.test(x)) { const it = []; while (i < L.length && /^\s*>/.test(L[i])) it.push(L[i++].trim().replace(/^>\s?/, '')); out.push(`<blockquote>${it.map(blogInline).join('<br>')}</blockquote>`); continue; }
    const para = []; while (i < L.length && L[i].trim() && !/^(#{2,3}\s|[-*•]\s|\d+[.)]\s|>|!\[|\[\[)/.test(L[i].trim()) && !isT(L[i])) para.push(blogInline(L[i++].trim()));
    if (para.length) out.push(`<p>${para.join('<br>')}</p>`); else i++; }
  return out.join(''); }
const postFull = x => ({ ...postCard(x), html: blogMd(x.body), pids: (x.pids || []).filter(id => { const p = get('products', id); return p && p.active && p.pub !== 0; }), seoT: x.seoT || '', seoD: x.seoD || '' });
const blogBoot = p => { try { const m = p.match(/^\/blog(?:\/([a-z0-9-]+))?\/?$/); if (!m) return ''; const x = m[1] && postBy(m[1]); const d = m[1] ? (x ? { post: postFull(x), more: postsPub().filter(y => y.id !== x.id).slice(0, 3).map(postCard) } : null) : { posts: postsPub().map(postCard) }; return d ? '<script id="__B" type="application/json">' + JSON.stringify(d).replace(/</g, '\\u003c') + '</script>' : ''; } catch (e) { return ''; } };
const BLOG_T = 'Blog – Bag Buying Guides & Travel Tips | REENLO', BLOG_D = 'Guides from REENLO: how to choose a backpack, travel bag or duffel, what fits in a 24 inch bag, packing tips and bag care, for buyers in Bangladesh.';
/* Google merchant-listing extras: delivery charge + time from Settings, and the 15-day replacement policy */
const SHIP_DAYS = { in: [1, 2], out: [2, 4] }; // same as the checkout page: Inside Dhaka 1–2 days, Outside Dhaka 2–4 days
const skuOk = (v, id) => { const x = String(v || '').trim().replace(/\s+/g, '-').replace(/[^A-Za-z0-9._\-\/]/g, '').slice(0, 50); return x || 'R' + id; };
const ldShip = prod => { const sh = kget('ship') || {}; const free = !!prod.freeShip; const one = (zone, dest) => { const [a, b] = SHIP_DAYS[zone]; return { '@type': 'OfferShippingDetails', shippingRate: { '@type': 'MonetaryAmount', value: free ? 0 : Math.max(0, +sh[zone] || 0), currency: 'BDT' }, shippingDestination: dest, deliveryTime: { '@type': 'ShippingDeliveryTime', handlingTime: { '@type': 'QuantitativeValue', minValue: 0, maxValue: 1, unitCode: 'DAY' }, transitTime: { '@type': 'QuantitativeValue', minValue: a, maxValue: b - 1, unitCode: 'DAY' } } }; };
  return [one('in', { '@type': 'DefinedRegion', addressCountry: 'BD', postalCodeRange: { postalCodeBegin: '1000', postalCodeEnd: '1399' } }), one('out', { '@type': 'DefinedRegion', addressCountry: 'BD' })]; };
const LD_RETURN = { '@type': 'MerchantReturnPolicy', applicableCountry: 'BD', returnPolicyCountry: 'BD', returnPolicyCategory: 'https://schema.org/MerchantReturnFiniteReturnWindow', merchantReturnDays: 15, returnMethod: 'https://schema.org/ReturnByMail', refundType: 'https://schema.org/ExchangeRefund', itemCondition: 'https://schema.org/NewCondition', returnFees: 'https://schema.org/ReturnFeesCustomerResponsibility', customerRemorseReturnFees: 'https://schema.org/ReturnFeesCustomerResponsibility', itemDefectReturnFees: 'https://schema.org/FreeReturn' };
const PG_PATH = { '/privacy-policy': 'privacy', '/refund-and-returns-policy': 'refund', '/terms-and-conditions': 'terms', '/contact': 'contact', '/about-us': 'about' };
function seoCtx(p) {
  const pu = p.match(/^\/product\/([a-z0-9-]+)\/?$/); const m = p.match(/^\/product\/.*?(\d+)\/?$/); let prod = (pu && all('products').find(x => x.active && x.url === pu[1])) || (m && get('products', m[1])); if (prod && (!prod.active || prod.pub === 0)) prod = null;
  const lpx = (p.match(/^\/([a-z0-9-]+)\/?$/) || [])[1]; const lp = lpx && !LP_RESERVED.includes(lpx) && landingBy(lpx);
  const cm = p.match(/^\/(?:product-category|category)\/(?:[\w-]+\/)*([\w-]+)\/?$/); const C = kget('cats', []) || []; const cat = cm && C.find(x => (x.slug || x.id) === cm[1]);
  const bm = p.match(/^\/blog(?:\/([a-z0-9-]+))?\/?$/); const blog = !!bm && !bm[1], post = bm && bm[1] ? postBy(bm[1]) : null;
  return { prod, lp, cat, C, home: p === '/' || p === '', blog, post };
}
const catProducts = (cat, C) => { const ids = [cat.id, ...C.filter(x => x.parent === cat.id).map(x => x.id)]; return all('products').filter(x => x.active && x.pub !== 0 && !x.sample && (ids.includes(x.cat) || (x.cats || []).some(c => ids.includes(c)))); };
const prodImg = x => x.img || ((x.vars || []).find(v => v.imgs && v.imgs.length) || {}).imgs?.[0] || '';
function pageMeta(p, req) {
  const S = seoCfg(); const { prod, lp, cat, C, home, blog, post } = seoCtx(p); let title = S.homeT, desc = S.homeD, img = '', canonPath = p.replace(/\/+$/, '') || '/', type = 'website'; const ld = [];
  const crumbs = list => ({ '@context': 'https://schema.org', '@type': 'BreadcrumbList', itemListElement: list.map(([n, u], i) => ({ '@type': 'ListItem', position: i + 1, name: n, item: CANON() + u })) });
  if (lp) { title = lp.metaTitle || title; desc = lp.metaDesc || desc; img = lp.heroImg || (lp.gallery || [])[0] || ''; canonPath = '/' + lp.slug; }
  else if (prod) { const sp = prod.seo || {}; type = 'product'; title = sp.t || prod.name + ' | REENLO'; desc = sp.d || cut('৳' + prod.price + ' · ' + String(prod.desc || S.homeD), 158); img = prodImg(prod); canonPath = purlS(prod);
    const rv = all('reviews').filter(r => r.ok && r.pid == prod.id); const stock = (prod.vars || []).some(v => v.stock == null || v.stock > 0 || v.back);
    const pc = C.find(x => x.id === prod.cat); const top = pc && pc.parent && C.find(x => x.id === pc.parent);
    ld.push({ '@context': 'https://schema.org', '@type': 'Product', name: prod.name, description: cut(prod.desc || '', 4800), image: [img, ...(prod.gallery || [])].filter(Boolean).slice(0, 8).map(u => absU(req, u)), sku: skuOk(prod.sku, prod.id), mpn: skuOk(prod.sku, prod.id), brand: { '@type': 'Brand', name: S.org || 'REENLO' }, url: CANON() + canonPath,
      offers: { '@type': 'Offer', url: CANON() + canonPath, priceCurrency: 'BDT', price: prod.price, availability: stock ? 'https://schema.org/InStock' : 'https://schema.org/OutOfStock', itemCondition: 'https://schema.org/NewCondition', seller: { '@type': 'Organization', name: S.org || 'REENLO' }, shippingDetails: ldShip(prod), hasMerchantReturnPolicy: LD_RETURN },
      ...(rv.length ? { aggregateRating: { '@type': 'AggregateRating', ratingValue: (rv.reduce((a, r) => a + (+r.r || 0), 0) / rv.length).toFixed(1), reviewCount: rv.length }, review: rv.slice(-5).map(r => ({ '@type': 'Review', author: { '@type': 'Person', name: r.name || 'Customer' }, reviewRating: { '@type': 'Rating', ratingValue: +r.r || 5 }, reviewBody: cut(r.t, 400), datePublished: r.date })) } : {}) });
    ld.push(crumbs([['Home', '/'], ...(top ? [[top.name, catPathS(top, C)]] : []), ...(pc ? [[pc.name, catPathS(pc, C)]] : []), [prod.name, canonPath]])); }
  else if (cat) { const ps = catProducts(cat, C); title = cat.seoT || cat.name + ' Price in Bangladesh | REENLO'; desc = cat.seoD || cut(cat.desc ? String(cat.desc).replace(/[#*_>\[\]()]/g, '') : 'Shop ' + cat.name + ' from REENLO — ' + ps.length + ' styles, cash on delivery all over Bangladesh, 15-day replacement guarantee.', 158); canonPath = catPathS(cat, C); img = cat.img || (ps[0] && prodImg(ps[0])) || '';
    const par = cat.parent && C.find(x => x.id === cat.parent); ld.push(crumbs([['Home', '/'], ...(par ? [[par.name, catPathS(par, C)]] : []), [cat.name, canonPath]]));
    ld.push({ '@context': 'https://schema.org', '@type': 'ItemList', itemListElement: ps.slice(0, 30).map((x, i) => ({ '@type': 'ListItem', position: i + 1, url: CANON() + purlS(x), name: x.name })) }); }
  else if (post) { type = 'article'; title = post.seoT || post.title + ' | REENLO'; desc = post.seoD || postEx(post); img = post.img || ''; canonPath = '/blog/' + post.slug;
    const org = { '@type': 'Organization', name: S.org || 'REENLO', logo: { '@type': 'ImageObject', url: absU(req, brandCfg().logo || '/icon-512.png') } };
    ld.push({ '@context': 'https://schema.org', '@type': 'BlogPosting', headline: cut(post.title, 110), description: desc, ...(img ? { image: [absU(req, img)] } : {}), datePublished: post.date || undefined, dateModified: post.upd || post.date || undefined, author: org, publisher: org, mainEntityOfPage: CANON() + canonPath, inLanguage: /[\u0980-\u09FF]/.test(post.title + post.body) ? 'bn' : 'en' });
    ld.push(crumbs([['Home', '/'], ['Blog', '/blog'], [post.title, canonPath]])); }
  else if (blog) { title = BLOG_T; desc = BLOG_D; canonPath = '/blog'; ld.push(crumbs([['Home', '/'], ['Blog', '/blog']])); }
  else if (PG_PATH[canonPath]) { const pg = (kget('pages', {}) || {})[PG_PATH[canonPath]] || {}; if (pg.title) { title = pg.title + ' | ' + (S.org || 'REENLO'); desc = cut(String(pg.body || '').replace(/[#*_>\[\]()]/g, '').replace(/\s+/g, ' ').trim() || desc, 158); } }
  else if (home) { canonPath = '/'; const same = [S.fb, S.ig, S.yt, S.tt].filter(x => /^https:\/\//.test(x || ''));
    ld.push({ '@context': 'https://schema.org', '@type': 'Organization', name: S.org || 'REENLO', url: CANON() + '/', logo: absU(req, brandCfg().logo || '/icon-512.png'), ...(S.phone ? { contactPoint: { '@type': 'ContactPoint', telephone: S.phone, contactType: 'customer service', areaServed: 'BD' } } : {}), ...(same.length ? { sameAs: same } : {}) });
    ld.push({ '@context': 'https://schema.org', '@type': 'WebSite', name: S.org || 'REENLO', url: CANON() + '/' }); }
  const BR = brandCfg(); if (!img || home) img = (home && BR.share) || img || BR.share || '';
  const u = CANON() + canonPath; const im = absU(req, img);
  return `<title>${escH(title)}</title><meta name="description" content="${escH(desc)}"><link rel="canonical" href="${escH(u)}"><meta property="og:site_name" content="${escH(BR.name || S.org || 'REENLO')}"><meta property="og:type" content="${type}"><meta property="og:title" content="${escH(title)}"><meta property="og:description" content="${escH(desc)}"><meta property="og:url" content="${escH(u)}">${im ? `<meta property="og:image" content="${escH(im)}"><meta name="twitter:card" content="summary_large_image">` : ''}${S.gsc ? `<meta name="google-site-verification" content="${escH(S.gsc)}">` : ''}${S.bing ? `<meta name="msvalidate.01" content="${escH(S.bing)}">` : ''}${ld.map(ldJ).join('')}`;
}
/* readable page content in the first HTML, so search engines see it before JavaScript runs (the app replaces it) */
function ssrBody(p, req) { try { const { prod, cat, C, home, blog, post } = seoCtx(p); const pl = x => `<li><a href="${escH(purlS(x))}">${escH(x.name)}</a> — ৳${escH(x.price)}</li>`;
  if (prod) { const sp = prod.seo || {}; const pc = C.find(x => x.id === prod.cat); const spec = Object.entries(prod.spec || {});
    return `<article class="ssr"><nav><a href="/">Home</a>${pc ? ` › <a href="${escH(catPathS(pc, C))}">${escH(pc.name)}</a>` : ''}</nav><h1>${escH(prod.name)}</h1>${prodImg(prod) ? `<img src="${escH(imgSmall(prodImg(prod), 400))}" alt="${escH(sp.alt || prod.name)}" width="400" height="400" loading="lazy">` : ''}<p><b>৳${escH(prod.price)}</b>${prod.cmp > prod.price ? ` <s>৳${escH(prod.cmp)}</s>` : ''} · Cash on delivery all over Bangladesh</p><div>${prod.descHtml ? cleanHtml(prod.descHtml) : escH(prod.desc || '').replace(/\n/g, '<br>')}</div>${spec.length ? `<ul>${spec.map(([k, v]) => `<li>${escH(k)}: ${escH(v)}</li>`).join('')}</ul>` : ''}</article>`; }
  if (cat) { const ps = catProducts(cat, C); const subs = C.filter(x => x.parent === cat.id);
    return `<section class="ssr"><nav><a href="/">Home</a> › ${escH(cat.name)}</nav><h1>${escH(cat.name)}</h1>${subs.length ? `<p>${subs.map(x => `<a href="${escH(catPathS(x, C))}">${escH(x.name)}</a>`).join(' · ')}</p>` : ''}<ul>${ps.slice(0, 60).map(pl).join('')}</ul>${cat.desc ? `<div>${escH(cat.desc).replace(/\n/g, '<br>')}</div>` : ''}</section>`; }
  if (post) return `<article class="ssr"><nav><a href="/">Home</a> › <a href="/blog">Blog</a></nav><h1>${escH(post.title)}</h1>${post.img ? `<img src="${escH(imgSmall(post.img, 900))}" alt="${escH(post.title)}" loading="lazy">` : ''}${blogMd(post.body).replace(/<div class="bprods" data-pids="([\d,]+)"><\/div>/g, (m, ids) => '<ul>' + ids.split(',').map(id => get('products', id)).filter(x => x && x.active && x.pub !== 0).map(pl).join('') + '</ul>')}</article>`;
  if (blog) return `<section class="ssr"><nav><a href="/">Home</a> › Blog</nav><h1>REENLO Blog</h1><ul>${postsPub().slice(0, 60).map(x => `<li><a href="/blog/${escH(x.slug)}">${escH(x.title)}</a> — ${escH(postEx(x))}</li>`).join('')}</ul></section>`;
  if (home) { const S = seoCfg(); const ps = all('products').filter(x => x.active && x.pub !== 0 && !x.sample).slice(-24).reverse();
    return `<section class="ssr"><h1>${escH(S.org || 'REENLO')} — Carry Your Confidence</h1><p>${escH(S.homeD)}</p><p>${C.filter(x => !x.parent).map(x => `<a href="${escH(catPathS(x, C))}">${escH(x.name)}</a>`).join(' · ')}</p><ul>${ps.map(pl).join('')}</ul></section>`; }
  { const k = PG_PATH[String(p || '').split('?')[0].replace(/\/+$/, '')]; const pg = k ? ((kget('pages', {}) || {})[k] || {}) : null; if (pg && (pg.title || pg.body)) return `<article class="ssr"><nav><a href="/">Home</a> › ${escH(pg.title || '')}</nav><h1>${escH(pg.title || '')}</h1>${blogMd(String(pg.body || ''))}</article>`; }
  return ''; } catch (e) { return ''; } }

/* ---------- migration: domains, old WooCommerce links, images ---------- */
const HOSTS = ['reenlobd.com', 'www.reenlobd.com', 'reenlo.com', 'www.reenlo.com'];
const mainDomain = () => { const d = kget('mainDomain', ''); return HOSTS.includes(d) ? d : ''; };
const catPathS = (c, C) => { const p = c.parent && C.find(y => y.id === c.parent); return '/product-category/' + (p ? (p.slug || p.id) + '/' : '') + (c.slug || c.id) + '/'; };
const slugify = t => String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
/* ---------- Fast pictures: small WebP copies (200–1400 px wide) made once with ImageMagick and kept in DATA_DIR/imgcache.
   The website asks for /i/<width>/uploads/<file>; the original file is never changed. ---------- */
const cproc = require('node:child_process');
const IMG_W = [200, 400, 640, 960, 1400];
const IMG_CACHE = path.join(DATA_DIR, 'imgcache');
const IMG_TOOL = (() => { const has = (b, a) => { try { return String(cproc.execFileSync(b, a, { timeout: 8000, stdio: ['ignore', 'pipe', 'ignore'] })); } catch (e) { return null; } };
  const bin = has('convert', ['-version']) !== null ? 'convert' : has('magick', ['-version']) !== null ? 'magick' : '';
  if (!bin) return { bin: '', fmt: '' }; const lf = has(bin, ['-list', 'format']) || ''; const webp = /^\s*WEBP\*?\s+WEBP\s+[r-]w/m.test(lf);
  const cw = !webp && has('cwebp', ['-version']) !== null; const nice = fs.existsSync('/usr/bin/nice') || fs.existsSync('/bin/nice');
  return { bin, fmt: webp ? 'webp' : cw ? 'cwebp' : 'jpg', nice }; })();
console.log('Pictures:', IMG_TOOL.bin ? 'resizing with ' + IMG_TOOL.bin + ' → ' + IMG_TOOL.fmt : 'ImageMagick not found — original pictures are sent');
const imgSrcPath = (kind, name) => kind === 'banners' ? path.join(PUB, 'banners', name) : path.join(DATA_DIR, 'uploads', name);
const imgRun = (bin, args) => new Promise((ok, no) => { const nb = IMG_TOOL.nice ? 'nice' : bin, na = IMG_TOOL.nice ? ['-n', '12', bin, ...args] : args; cproc.execFile(nb, na, { timeout: 90000, maxBuffer: 1e6 }, e => e ? no(e) : ok()); });
const imgBusy = new Map(); let imgRunning = 0; const imgWait = [];
const imgSlot = () => new Promise(ok => { if (imgRunning < 1) { imgRunning++; ok(); } else imgWait.push(ok); });
const imgFree = () => { const n = imgWait.shift(); if (n) n(); else imgRunning--; };
function imgVariant(kind, name, w) { // resolves to { file, type } or null (use the original)
  if (!IMG_TOOL.bin) return Promise.resolve(null); const src = imgSrcPath(kind, name); const ext = IMG_TOOL.fmt === 'jpg' ? '.jpg' : '.webp';
  const out = path.join(IMG_CACHE, String(w), (kind === 'banners' ? 'b-' : '') + name + ext); const type = ext === '.jpg' ? 'image/jpeg' : 'image/webp';
  let st; try { st = fs.statSync(src); } catch (e) { return Promise.resolve(null); }
  try { if (fs.statSync(out).mtimeMs >= st.mtimeMs) return Promise.resolve({ file: out, type }); } catch (e) { }
  if (imgBusy.has(out)) return imgBusy.get(out);
  const job = (async () => { await imgSlot(); try { fs.mkdirSync(path.dirname(out), { recursive: true }); const tmp = out + '.' + process.pid + '.tmp';
      const base = ['-limit', 'memory', '256MiB', '-limit', 'map', '512MiB', '-limit', 'thread', '1', src + '[0]', '-auto-orient', '-resize', w + 'x>', '-strip'];
      if (IMG_TOOL.fmt === 'webp') await imgRun(IMG_TOOL.bin, [...base, '-quality', '78', '-define', 'webp:method=4', 'webp:' + tmp]);
      else if (IMG_TOOL.fmt === 'cwebp') { const png = tmp + '.png'; await imgRun(IMG_TOOL.bin, [...base, 'png:' + png]); try { await imgRun('cwebp', ['-quiet', '-q', '78', '-m', '4', png, '-o', tmp]); } finally { try { fs.unlinkSync(png); } catch (e) { } } }
      else await imgRun(IMG_TOOL.bin, [...base, '-background', 'white', '-flatten', '-quality', '80', '-interlace', 'Plane', 'jpg:' + tmp]);
      // keep the original if it is somehow smaller (already small and well compressed)
      if (fs.statSync(tmp).size > st.size && IMG_TOOL.fmt !== 'jpg' && /\.webp$/i.test(name)) { fs.unlinkSync(tmp); fs.copyFileSync(src, out); } else fs.renameSync(tmp, out);
      return { file: out, type }; } catch (e) { console.error('picture', name, w, e.message.slice(0, 160)); return null; } finally { imgFree(); imgBusy.delete(out); } })();
  imgBusy.set(out, job); return job; }
/* Favicon / app icons in every size, made from the uploaded icon (or the default red "R"). */
const brandIconSrc = () => { const m = String(brandCfg().icon || '').match(/^\/(uploads|banners)\/([a-z0-9][a-z0-9._-]*\.(?:jpe?g|png|webp))$/i); const f = m ? imgSrcPath(m[1].toLowerCase(), m[2]) : ''; return f && fs.existsSync(f) ? f : path.join(PUB, 'banners', 'reenlo-icon-default.png'); };
const iconBusy = new Map();
function brandIcon(size, kind) { const src = brandIconSrc(); if (!IMG_TOOL.bin) return Promise.resolve({ file: src, type: 'image/png' });
  let st; try { st = fs.statSync(src); } catch (e) { return Promise.resolve(null); }
  const key = crypto.createHash('sha1').update(src + '|' + st.mtimeMs).digest('hex').slice(0, 10); const ext = kind === 'ico' ? 'ico' : 'png'; const out = path.join(IMG_CACHE, 'icons', key + '-' + size + (kind === 'flat' ? 'f' : '') + '.' + ext);
  if (fs.existsSync(out)) return Promise.resolve({ file: out, type: ext === 'ico' ? 'image/x-icon' : 'image/png' }); if (iconBusy.has(out)) return iconBusy.get(out);
  const job = (async () => { await imgSlot(); try { fs.mkdirSync(path.dirname(out), { recursive: true }); const tmp = out + '.tmp';
      const base = [src + '[0]', '-auto-orient', '-background', kind === 'flat' ? 'white' : 'none', '-resize', size + 'x' + size, '-gravity', 'center', '-extent', size + 'x' + size];
      if (kind === 'ico') await imgRun(IMG_TOOL.bin, [src + '[0]', '-background', 'none', '-resize', '256x256', '-gravity', 'center', '-extent', '256x256', '-define', 'icon:auto-resize=48,32,16', 'ico:' + tmp]);
      else await imgRun(IMG_TOOL.bin, [...base, ...(kind === 'flat' ? ['-flatten'] : []), '-strip', 'png:' + tmp]);
      fs.renameSync(tmp, out); return { file: out, type: ext === 'ico' ? 'image/x-icon' : 'image/png' }; } catch (e) { console.error('icon', size, e.message.slice(0, 120)); return { file: src, type: 'image/png' }; } finally { imgFree(); iconBusy.delete(out); } })();
  iconBusy.set(out, job); return job; }
const ICON_R = { '/favicon.ico': [48, 'ico'], '/favicon.png': [48, ''], '/favicon-16.png': [16, ''], '/favicon-32.png': [32, ''], '/favicon-48.png': [48, ''], '/apple-touch-icon.png': [180, 'flat'], '/apple-touch-icon-precomposed.png': [180, 'flat'], '/icon-192.png': [192, ''], '/icon-512.png': [512, ''], '/icon-maskable-512.png': [512, 'flat'] };
const brandHead = () => { const b = brandCfg(), v = brandVer(); return `<link rel="icon" href="/favicon.ico?v=${v}" sizes="any"><link rel="icon" type="image/png" sizes="32x32" href="/favicon-32.png?v=${v}"><link rel="icon" type="image/png" sizes="48x48" href="/favicon-48.png?v=${v}"><link rel="apple-touch-icon" href="/apple-touch-icon.png?v=${v}"><meta name="theme-color" content="${escH(b.theme)}"><style>:root{--lh:${+b.lh || 26}px;--lhm:${+b.lhm || 26}px}</style>${b.app ? `<link rel="manifest" href="/manifest.webmanifest?v=${v}"><meta name="mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-title" content="${escH(b.appShort)}">` : ''}`; };
const bootHtml = () => { const b = brandCfg(); return `<div class="boot">${b.bootLogo && b.logo ? `<img src="${escH(imgSmall(b.logo, 400))}" alt="${escH(b.name)}" style="height:${Math.max(28, b.lh + 10)}px;width:auto">` : `<b>${escH(b.name)}</b>`}<i></i><small>${escH(b.tagline)}</small></div>`; };
const imgSmall = (u, w) => { const l = String(u || '').replace(/^https?:\/\/(www\.)?(reenlobd|reenlo)\.com(?=\/(uploads|banners)\/)/i, ''); return /^\/(uploads|banners)\/[a-z0-9][a-z0-9._-]*\.(?:jpe?g|png|webp)$/i.test(l) ? '/i/' + w + l : u; };
const LOCAL_IMG = /^\/(uploads|banners)\/([a-z0-9][a-z0-9._-]*\.(?:jpe?g|png|webp))$/i;
function imgLocalRefs() { const seen = new Set(), out = []; const add = u => { const m = typeof u === 'string' && u.replace(/^https?:\/\/(www\.)?(reenlobd|reenlo)\.com(?=\/)/i, '').match(LOCAL_IMG); if (m && !seen.has(m[0])) { seen.add(m[0]); out.push([m[1].toLowerCase(), m[2]]); } };
  { const B = brandCfg(); [B.logo, B.share, B.invLogo, B.lpLogo, B.adminLogo, B.loginLogo].forEach(add); } for (const h of kget('hero', []) || []) { add(h.img); add(h.imgM); } for (const c of kget('cats', []) || []) add(c.img); add((kget('footer', {}) || {}).logo);
  for (const x of all('products').filter(x => x.active)) { add(x.img); (x.gallery || []).forEach(add); (x.vars || []).forEach(v => (v.imgs || []).forEach(add)); (x.colors || []).forEach(c => add(c && c.img)); }
  for (const l of landings()) { [l.heroImg, l.logoImg, ...(l.gallery || []), ...(l.banners || [])].forEach(add); (String(l.layout || '').match(/\/uploads\/[a-z0-9][a-z0-9._-]*\.(?:jpe?g|png|webp)/gi) || []).forEach(add); }
  return out; }
const LP_FONT_Q = { 'Baloo Da 2': 'Baloo+Da+2:wght@400;500;600;700;800', 'Noto Sans Bengali': 'Noto+Sans+Bengali:wght@400;600;700;900', 'Anek Bangla': 'Anek+Bangla:wght@400;600;700;800', 'Tiro Bangla': 'Tiro+Bangla' };
const imgSet = (u, sizes, mx = 1400) => { const l = imgSmall(u, 0); const m = String(l).match(/^\/i\/0(\/.*)$/); if (!m) return ''; return `<link rel="preload" as="image" href="/i/640${m[1]}" imagesrcset="${IMG_W.filter(w => w <= mx).map(w => '/i/' + w + m[1] + ' ' + w + 'w').join(', ')}" imagesizes="${sizes}" fetchpriority="high">`; };
function headExtra(p, lp) { let h = ''; try {
  if (lp && LP_FONT_Q[lp.font || 'Baloo Da 2']) h += `<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=${LP_FONT_Q[lp.font || 'Baloo Da 2']}&display=swap" media="print" onload="this.media='all'">`;
  if (p === '/' || p === '') { const h0 = (kget('hero', []) || [])[0]; if (h0 && h0.img) h += imgSet(h0.img, '100vw'); }
  else if (lp) { const u = lp.style === 'signature' ? lp.heroImg : (lp.style === 'blocks' ? '' : ((lp.gallery || [])[0] || '')); if (u) h += imgSet(u, lp.style === 'signature' ? '(max-width:900px) 100vw, 600px' : '(max-width:900px) 100vw, 560px'); }
} catch (e) { } return h; }
/* Picture sizes (width × height) so the page keeps the right space while pictures load — no jumping. */
const imgDimRun = f => new Promise(ok => cproc.execFile(IMG_TOOL.bin, [f + '[0]', '-format', '%w %h', 'info:'], { timeout: 30000 }, (e, out) => { const m = !e && String(out).match(/^(\d+) (\d+)/); ok(m ? [+m[1], +m[2]] : null); }));
async function imgDims(list) { const D = kget('imgdim', {}) || {}; let ch = 0; for (const [k, f] of list) { const key = '/' + k + '/' + f; if (D[key]) continue; const d = await imgDimRun(imgSrcPath(k, f)); if (d) { D[key] = d; ch++; } }
  if (ch) kset('imgdim', D); }
let imgWarmOn = false;
async function imgWarm() { if (imgWarmOn || !IMG_TOOL.bin) return; imgWarmOn = true; let n = 0; try { const L = imgLocalRefs(); await imgDims(L); for (const [k, f] of L) for (const w of IMG_W) { const r = await imgVariant(k, f, w); if (r) n++; } } finally { imgWarmOn = false; } return n; }
setTimeout(() => imgWarm().catch(() => { }), 20e3); setInterval(() => imgWarm().catch(() => { }), 3 * 3600e3);
const wpFile = rel => 'wp-' + String(rel).replace(/^\/+/, '').replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/-+/g, '-').slice(-140);
const purlS = x => '/product/' + (x.url || slugify(x.name) + '-' + x.id);
// Old WooCommerce category / tag slugs whose names changed on this site, e.g. aurora-duffel → the AURORA category.
const CAT_ALIAS = { '24tb': 'travel', 'aurora-duffel': 'aurora' };
function catFuzzy(k, C) { const sl = x => String(x.slug || x.id || '').toLowerCase(); const nm = x => slugify(x.name || '');
  for (const q of [CAT_ALIAS[k], k].filter(Boolean)) { const hit = C.find(x => sl(x) === q || nm(x) === q) || C.find(x => sl(x) && q.startsWith(sl(x) + '-')) || C.find(x => nm(x) && q.startsWith(nm(x) + '-'))
      || C.find(x => sl(x).startsWith(q + '-') || nm(x).startsWith(q + '-')); if (hit) return hit; } return null; }
function oldLink(pathname) { // returns a new path for an old WooCommerce/WordPress link, or null
  const pth = pathname.replace(/\/+$/, '') || '/';
  let m = pth.match(/^\/product\/([^/]+)$/);
  if (m) { const sl = decodeURIComponent(m[1]).toLowerCase(); const ps = all('products').filter(x => x.active && x.pub !== 0);
    if (ps.some(x => x.url === sl) || /\d+$/.test(sl) && ps.some(x => String(x.id) === sl.match(/(\d+)$/)[1] && sl === slugify(x.name) + '-' + x.id)) return null;
    const om = OLD_SLUGS[sl] && ps.find(x => String(x.id) === String(OLD_SLUGS[sl])); if (om) return purlS(om);
    const hit = ps.find(x => x.url === sl) || ps.find(x => slugify(x.name) === sl) || ps.find(x => slugify(x.name).startsWith(sl) || sl.startsWith(slugify(x.name)));
    if (hit) return purlS(hit); const idm = sl.match(/(\d+)$/); return idm && get('products', idm[1]) ? null : '/shop'; }
  m = pth.match(/^\/(?:product-category|category)\/((?:[^/]+\/)*[^/]+)$/); if (m) { const C = kget('cats', []) || []; const segs = decodeURIComponent(m[1]).toLowerCase().split('/'); const k = segs[segs.length - 1];
    const c = C.find(x => (x.slug || x.id) === k && (segs.length < 2 || !x.parent || ((C.find(y => y.id === x.parent) || {}).slug || x.parent) === segs[segs.length - 2])) || C.find(x => (x.slug || x.id) === k) || C.find(x => x.id === k || (x.oldSlugs || []).includes(k)) || C.find(x => slugify(x.name) === k);
    const cf = c || catFuzzy(k, C); return cf ? catPathS(cf, C) : '/shop'; }
  m = pth.match(/^\/product-tag\/([^/]+)$/); if (m) { const C = kget('cats', []) || []; const cf = catFuzzy(decodeURIComponent(m[1]).toLowerCase(), C); return cf ? catPathS(cf, C) : '/shop'; }
  if (/^\/(cart|basket)$/.test(pth)) return '/checkout';
  if (/^\/checkout\/order-received/.test(pth)) return '/';
  if (/^\/(my-account|account)(\/|$)/.test(pth)) return '/track-order';
  if (/^\/(refund_returns|refund-returns|return-policy|refund-policy)$/.test(pth)) return '/refund-and-returns-policy';
  if (/^\/(terms|terms-of-service|terms-conditions|terms_conditions|terms-and-condition|tos)$/.test(pth)) return '/terms-and-conditions';
  if (/^\/(privacy|privacy-policy-2|privacy_policy)$/.test(pth)) return '/privacy-policy';
  if (/^\/(contact-us)$/.test(pth)) return '/contact';
  if (/^\/(about|about-reenlo)$/.test(pth)) return (kget('pages', {}).about || {}).title ? '/about-us' : '/contact';
  if (/^\/(wp-admin|wp-login\.php)/.test(pth)) return '/admin';
  return null; }
/* Pictures from the old WordPress site (reenlo.com/wp-content/uploads/...) are copied to this server and every
   link to them anywhere in the data (products, descriptions, orders, reviews, landing pages, settings) is rewritten. */
const WP_RX = /https?:\/\/(?:www\.)?reenlo\.com\/wp-content\/uploads\/[^\s"'<>()\\]+?\.(?:jpe?g|png|webp)(?:\?[^\s"'<>()\\]*)?(?=$|[\s"'<>()\\,])/gi;
const IMG_SKIP_KV = new Set(['imgmap', 'imgjob_last', 'tfa', 'tfa_pending', 'tfa_log']);
const imgRefs = () => { const urls = new Set(); const scan = t => { if (t && /reenlo\.com\/wp-content/i.test(t)) for (const m of String(t).matchAll(WP_RX)) urls.add(m[0]); };
  for (const r of db.prepare('SELECT data FROM docs').all()) scan(r.data); for (const r of db.prepare('SELECT k,v FROM kv').all()) if (!IMG_SKIP_KV.has(r.k)) scan(r.v);
  const add = v => { if (typeof v === 'string' && /^https?:\/\//i.test(v) && /\.(jpe?g|png|webp)(\?.*)?$/i.test(v)) urls.add(v); };
  for (const h of kget('hero', []) || []) { add(h.img); add(h.imgM); } for (const c of kget('cats', []) || []) add(c.img); add((kget('footer', {}) || {}).logo); for (const l of landings()) { (l.gallery || []).forEach(add); (l.banners || []).forEach(add); add(l.heroImg); add(l.logoImg); }
  for (const x of all('products')) { add(x.img); (x.gallery || []).forEach(add); (x.vars || []).forEach(v => (v.imgs || []).forEach(add)); (x.colors || []).forEach(c => add(c.img)); }
  return [...urls]; };
/* Safe outside fetch for importing pictures: only public internet addresses (no localhost / private network), redirects checked too. */
const privIp = ip => { if (net.isIPv4(ip)) { const [a, b] = ip.split('.').map(Number); return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224; }
  const x = ip.toLowerCase(); if (x.startsWith('::ffff:')) return privIp(x.slice(7)); return x === '::1' || x === '::' || /^f[cd]/.test(x) || /^fe[89ab]/.test(x); };
async function safeFetch(u, opt = {}, hops = 0) { const h = new URL(u); if (!/^https?:$/.test(h.protocol)) throw new Error('blocked address'); const hn = h.hostname.replace(/^\[|\]$/g, '');
  const ips = net.isIP(hn) ? [hn] : (await dns.lookup(hn, { all: true })).map(a => a.address); if (!ips.length || ips.some(privIp)) throw new Error('blocked address');
  const r = await fetch(u, { ...opt, redirect: 'manual' }); if (r.status >= 300 && r.status < 400 && r.headers.get('location')) { if (hops >= 4) throw new Error('too many redirects'); return safeFetch(new URL(r.headers.get('location'), u).href, opt, hops + 1); } return r; }
async function lpFetchImgs(list, myHost) { const urls = [...new Set((Array.isArray(list) ? list : []).map(x => str(x, 600)).filter(x => /^https?:\/\/[^\s"'<>]+$/i.test(x)))].slice(0, 60);
  const map = kget('imgmap', {}) || {}; const out = {}; const fail = []; fs.mkdirSync(path.join(DATA_DIR, 'uploads'), { recursive: true });
  for (const u of urls) { try { const h = new URL(u); const hn = h.hostname.toLowerCase();
      if ((hn === myHost || HOSTS.includes(hn)) && /^\/(uploads|banners)\//.test(h.pathname)) { out[u] = h.pathname; continue; }
      if (map[u]) { out[u] = map[u]; continue; }
      const r = await safeFetch(u.replace(/^http:/i, 'https:'), { signal: AbortSignal.timeout(30000), headers: { 'user-agent': 'REENLO-import/1.0' } }); if (!r.ok) throw new Error('HTTP ' + r.status);
      const len = +(r.headers.get('content-length') || 0); if (len > 15e6) throw new Error('too large');
      const buf = Buffer.from(await r.arrayBuffer()); if (buf.length > 15e6) throw new Error('too large'); const sig = buf.subarray(0, 12).toString('hex');
      const ext = sig.startsWith('ffd8ff') ? 'jpg' : sig.startsWith('89504e47') ? 'png' : sig.startsWith('52494646') && buf.subarray(8, 12).toString() === 'WEBP' ? 'webp' : ''; if (!ext) throw new Error('not a JPG/PNG/WebP image');
      const base = (decodeURIComponent(h.pathname).split('/').pop() || 'img').replace(/\.[a-z0-9]+$/i, '').replace(/[^a-zA-Z0-9_-]+/g, '-').replace(/-+/g, '-').slice(-60);
      const fn = 'lp-' + crypto.createHash('sha1').update(buf).digest('hex').slice(0, 10) + '-' + base + '.' + ext;
      fs.writeFileSync(path.join(DATA_DIR, 'uploads', fn), buf); map[u] = '/uploads/' + fn; out[u] = map[u]; } catch (e) { fail.push(u + ' — ' + e.message); } }
  kset('imgmap', map); return { map: out, fail }; }
let imgJob = null;
async function moveImages() {
  const urls = imgRefs(); const map = kget('imgmap', {}) || {}; imgJob = { state: 'running', total: urls.length, done: 0, ok: 0, fail: [], started: bdNow() };
  fs.mkdirSync(path.join(DATA_DIR, 'uploads'), { recursive: true });
  for (const u of urls) {
    try { if (!map[u]) { const rel = (u.match(/\/wp-content\/uploads\/(.+?)(\?.*)?$/i) || [])[1] || new URL(u).pathname; let dr = rel; try { dr = decodeURIComponent(rel); } catch (e) {} const fn = wpFile(dr); const fp = path.join(DATA_DIR, 'uploads', fn);
        if (!fs.existsSync(fp)) { let buf = null, lastErr = '';
          for (const tryU of [u.replace(/^http:/i, 'https:'), u.replace(/^https?:\/\/(www\.)?/i, 'https://www.')]) { try { const r = await fetch(tryU, { signal: AbortSignal.timeout(30000), headers: { 'user-agent': 'Mozilla/5.0 REENLO-migrate/1.1' } }); if (!r.ok) throw new Error('HTTP ' + r.status); buf = Buffer.from(await r.arrayBuffer()); break; } catch (e) { lastErr = e.message; } }
          if (!buf) { const alt = [dr.replace(/-\d{2,4}x\d{2,4}(\.[a-z]+)$/i, '$1'), dr.replace(/-scaled(\.[a-z]+)$/i, '$1')].map(wpFile).find(x => x !== fn && fs.existsSync(path.join(DATA_DIR, 'uploads', x))); if (alt) { map[u] = '/uploads/' + alt; kset('imgmap', map); imgJob.ok++; imgJob.done++; continue; } throw new Error(lastErr || 'download failed'); } const sig = buf.subarray(0, 12).toString('hex');
          if (!(sig.startsWith('ffd8ff') || sig.startsWith('89504e47') || (sig.startsWith('52494646') && buf.subarray(8, 12).toString() === 'WEBP'))) throw new Error('not an image');
          fs.writeFileSync(fp, buf); }
        map[u] = '/uploads/' + fn; kset('imgmap', map); }
      imgJob.ok++; } catch (e) { imgJob.fail.push(u + ' — ' + e.message); }
    imgJob.done++; }
  // rewrite every link we now have a copy of
  const sw = t => String(t).replace(WP_RX, m => map[m] || m); let changed = 0;
  const upd = db.prepare('UPDATE docs SET data=? WHERE col=? AND id=?'); orevReset();
  for (const r of db.prepare('SELECT col,id,data FROM docs').all()) { if (!/reenlo\.com\/wp-content/i.test(r.data)) continue; const n = sw(r.data); if (n !== r.data) { upd.run(n, r.col, r.id); changed++; } }
  for (const r of db.prepare('SELECT k,v FROM kv').all()) { if (IMG_SKIP_KV.has(r.k) || !/reenlo\.com\/wp-content/i.test(r.v)) continue; const n = sw(r.v); if (n !== r.v) { db.prepare('UPDATE kv SET v=? WHERE k=?').run(n, r.k); changed++; } }
  const swv = v => (typeof v === 'string' && map[v]) ? map[v] : v;
  for (const x of all('products')) { const before = JSON.stringify(x); x.img = swv(x.img); x.gallery = (x.gallery || []).map(swv); (x.vars || []).forEach(v => { v.imgs = (v.imgs || []).map(swv); }); (x.colors || []).forEach(c => { c.img = swv(c.img); }); if (JSON.stringify(x) !== before) put('products', x); }
  kset('hero', (kget('hero', []) || []).map(h => ({ ...h, img: swv(h.img), ...(h.imgM ? { imgM: swv(h.imgM) } : {}) }))); kset('cats', (kget('cats', []) || []).map(c => ({ ...c, img: swv(c.img) })));
  const f = kget('footer', {}) || {}; if (f.logo) kset('footer', { ...f, logo: swv(f.logo) });
  kset('landings', landings().map(l => ({ ...l, gallery: (l.gallery || []).map(swv), banners: (l.banners || []).map(swv), heroImg: swv(l.heroImg), logoImg: swv(l.logoImg) })));
  imgJob.state = 'done'; imgJob.changed = changed; imgJob.left = imgRefs().length; imgJob.finished = bdNow(); kset('imgjob_last', imgJob); console.log('pictures copied from the old site:', imgJob.ok, 'ok,', imgJob.fail.length, 'failed,', imgJob.left, 'links left'); }
// copy automatically: shortly after start, then every 6 hours while old links remain
const imgAuto = () => { try { if (imgJob && imgJob.state === 'running') return; if (imgRefs().length) moveImages().catch(e => { imgJob = { ...(imgJob || {}), state: 'error', error: e.message }; }); } catch (e) { console.error('image auto copy', e.message); } };
setTimeout(imgAuto, 45e3); setInterval(imgAuto, 6 * 3600e3);
http.createServer(async (req, res) => {
  res.__ae = req.headers['accept-encoding'] || '';
  for (const [k, v] of Object.entries(SEC)) res.setHeader(k, v);
  let url; try { url = new URL(req.url || '/', 'http://x'); } catch (e) { res.writeHead(400); return res.end(); }
  try {
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim().toLowerCase().replace(/:\d+$/, ''); const md = mainDomain();
    if (md && HOSTS.includes(host) && host !== md && !url.pathname.startsWith('/api/') && !url.pathname.startsWith('/admin')) { res.writeHead(301, { location: 'https://' + md + url.pathname + url.search }); return res.end(); }
    if (url.pathname.startsWith('/api/') || url.pathname === '/health' || CAT_FEEDS[url.pathname]) return await api(req, res, url);
    const wpm = url.pathname.match(/^\/wp-content\/uploads\/(.+)$/i);
    if (wpm) { let rel = ''; try { rel = decodeURIComponent(wpm[1]); } catch (e) { rel = wpm[1]; } let fn = wpFile(rel); if (!fs.existsSync(path.join(DATA_DIR, 'uploads', fn))) { const base = rel.replace(/-\d{2,4}x\d{2,4}(\.[a-z]+)$/i, '$1'); const alt = [base, base.replace(/(\.[a-z]+)$/i, '-scaled$1'), rel.replace(/-scaled(\.[a-z]+)$/i, '$1')].map(wpFile).find(x => fs.existsSync(path.join(DATA_DIR, 'uploads', x))); if (alt) fn = alt; }
      return fs.readFile(path.join(DATA_DIR, 'uploads', fn), (err, buf) => { if (err) { res.writeHead(404); return res.end('Not found'); }
        res.writeHead(200, { 'content-type': /\.png$/i.test(fn) ? 'image/png' : /\.webp$/i.test(fn) ? 'image/webp' : 'image/jpeg', 'cache-control': 'public, max-age=31536000' }); res.end(buf); }); }
    { const bm = url.pathname.match(/^\/blog\/([^/]+)\/?$/); if (bm && !postBy(String(bm[1]).toLowerCase())) { res.writeHead(302, { location: '/blog' }); return res.end(); } } // unknown or unpublished post
    if (/^\/about-us\/?$/.test(url.pathname) && !(kget('pages', {}).about || {}).title) { res.writeHead(302, { location: '/contact' }); return res.end(); } // no About page yet
    const ol = oldLink(url.pathname); if (ol && ol !== url.pathname) { const q = new URLSearchParams(url.search); for (const k of [...q.keys()]) if (/^attribute_pa_/.test(k)) q.delete(k); const qs = q.toString(); res.writeHead(301, { location: ol + (qs ? '?' + qs : '') }); return res.end(); } // keep fbclid / utm_* so ads stay attributed
    { const rm = url.pathname.match(/^\/r\/([0-9a-z]{4,16})\/?$/); if (rm) return linkClick(req, res, rm[1]); }
    if (ICON_R[url.pathname]) { const [sz, kd] = ICON_R[url.pathname]; const r = await brandIcon(sz, kd); if (!r) { res.writeHead(404); return res.end(); }
      return fs.readFile(r.file, (err, buf) => { if (err) { res.writeHead(404); return res.end(); } res.writeHead(200, { 'content-type': r.type, 'cache-control': url.searchParams.get('v') ? 'public, max-age=31536000, immutable' : 'public, max-age=86400', 'content-length': buf.length }); res.end(buf); }); }
    if (url.pathname === '/manifest.webmanifest') { const b = brandCfg(), v = brandVer(); return sendText(res, 200, { 'content-type': 'application/manifest+json; charset=utf-8', 'cache-control': 'public, max-age=3600' }, JSON.stringify({ name: b.appName, short_name: b.appShort, description: b.tagline, start_url: '/?utm_source=homescreen', scope: '/', display: b.app ? 'standalone' : 'browser', background_color: '#ffffff', theme_color: b.theme,
      icons: [{ src: '/icon-192.png?v=' + v, sizes: '192x192', type: 'image/png' }, { src: '/icon-512.png?v=' + v, sizes: '512x512', type: 'image/png' }, { src: '/icon-maskable-512.png?v=' + v, sizes: '512x512', type: 'image/png', purpose: 'maskable' }] })); }
    const im = url.pathname.match(/^\/i\/(\d{3,4})\/(banners|uploads)\/([a-z0-9][a-z0-9._-]*\.(?:jpe?g|png|webp))$/i);
    if (im && IMG_W.includes(+im[1])) { const kind = im[2].toLowerCase(), name = im[3]; const v = await imgVariant(kind, name, +im[1]);
      const f = v ? v.file : imgSrcPath(kind, name); const type = v ? v.type : { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }[name.split('.').pop().toLowerCase()];
      return fs.readFile(f, (err, buf) => { if (err) { res.writeHead(404); return res.end('Not found'); } res.writeHead(200, { 'content-type': type, 'cache-control': v ? 'public, max-age=31536000, immutable' : 'public, max-age=3600', 'content-length': buf.length }); res.end(buf); }); }
    const sm = url.pathname.match(/^\/(banners|uploads)\/([a-z0-9][a-z0-9._-]*\.(jpg|jpeg|png|webp))$/i);
    if (sm) { const dir = sm[1] === 'banners' ? path.join(PUB, 'banners') : path.join(DATA_DIR, 'uploads');
      return fs.readFile(path.join(dir, sm[2]), (err, buf) => { if (err) { res.writeHead(404); return res.end('Not found'); }
        res.writeHead(200, { 'content-type': { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }[sm[3].toLowerCase()], 'cache-control': 'public, max-age=31536000' }); res.end(buf); }); }
    const SHOP = /^\/(product\/[^/]+|category\/[\w-]+|product-category\/[\w-]+(?:\/[\w-]+)?|shop|checkout|track-order|order-received|privacy-policy|refund-and-returns-policy|terms-and-conditions|contact|about-us|blog|blog\/[a-z0-9-]+)\/?$/;
    const lpm = url.pathname.match(/^\/([a-z0-9-]+)\/?$/); const isLp = lpm && !LP_RESERVED.includes(lpm[1]) && landingBy(lpm[1]);
    const hostNm = String(req.headers.host || '').split(':')[0].toLowerCase(); const notMain = hostNm && hostNm !== SHOP_HOST() && hostNm !== 'www.' + SHOP_HOST() && !/^(localhost|127\.|\d+\.\d+\.)/.test(hostNm);
    if (url.pathname === '/robots.txt') { res.writeHead(200, { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=3600' }); return res.end(notMain ? 'User-agent: *\nDisallow: /\n' : 'User-agent: *\nAllow: /\nDisallow: /admin\nDisallow: /api/\nDisallow: /checkout\nDisallow: /order-received\nDisallow: /track-order\n\nSitemap: ' + CANON() + '/sitemap.xml\n'); }
    if (url.pathname === '/sitemap.xml') { const day = d => String(d || '').slice(0, 10); const U = [['/', ''], ['/shop', '']].concat([...new Set(all('products').filter(x => x.active && x.pub !== 0 && !x.sample).map(x => x.cat).filter(Boolean))].map(c => { const C = kget('cats', []) || []; const x = C.find(y => y.id === c); return [x ? catPathS(x, C) : '/category/' + c, '']; })).concat(all('products').filter(x => x.active && x.pub !== 0 && !x.sample).map(x => [pUrl(x).replace(SITE(), ''), ''])).concat(landings().filter(l => l.on).map(l => ['/' + l.slug, ''])).concat(['/privacy-policy', '/refund-and-returns-policy', '/terms-and-conditions', '/contact', ...((kget('pages', {}).about || {}).title ? ['/about-us'] : [])].map(x => [x, ''])).concat(postsPub().length ? [['/blog', '']].concat(postsPub().map(x => ['/blog/' + x.slug, ''])) : []);
      return sendText(res, 200, { 'content-type': 'application/xml; charset=utf-8', 'cache-control': 'public, max-age=3600' }, '<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n' + U.map(([u]) => '<url><loc>' + escH(CANON() + u) + '</loc></url>').join('\n') + '\n</urlset>'); }
    const file = PAGES[url.pathname] || (SHOP.test(url.pathname) || isLp ? 'index.html' : null);
    if (!file) { res.writeHead(302, { location: /\.[a-z0-9]{2,5}$/i.test(url.pathname) ? '/' : '/?nf=' + encodeURIComponent(url.pathname.slice(0, 200)) }); return res.end(); }
    fs.readFile(path.join(PUB, file), 'utf8', (err, html) => {
      if (err) { res.writeHead(500); return res.end('Error'); }
      if (file === 'index.html') { html = html.replace(/<title>[^<]*<\/title>/, pageMeta(url.pathname, req)); const sb = ssrBody(url.pathname, req); if (sb) html = html.replace(/<div id="app">[\s\S]*?<\/div><\/div>/, '<div id="app">' + bootHtml() + sb + '</div>');
        html = html.replace(/<div class="boot">[\s\S]*?<\/small><\/div>/g, bootHtml());
        html = html.replace('</head>', brandHead() + headExtra(url.pathname, isLp) + '</head>').replace('<!--STORE-->', '<script id="__D" type="application/json">' + JSON.stringify(storeData()).replace(/</g, '\\u003c') + '</script>' + blogBoot(url.pathname)); }
      else html = html.replace('</head>', brandHead() + (file === 'admin.html' ? '<script id="__BR" type="application/json">' + JSON.stringify(brandCfg()).replace(/</g, '\\u003c') + '</script>' : '') + '</head>');
      sendText(res, 200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache', ...(notMain ? { 'x-robots-tag': 'noindex, nofollow' } : {}) }, html);
    });
  } catch (e) { const bad = e && (e.message === 'Bad request' || e.message === 'Too large'); if (!bad) console.error(e); if (!res.headersSent) send(res, bad ? (e.message === 'Too large' ? 413 : 400) : 500, { error: bad ? (e.message === 'Too large' ? 'The request is too large.' : 'Bad request') : (e.message || 'Server error') }); }
}).listen(PORT, () => { console.log(`REENLO shop running on :${PORT}`); try { cidSeed(); } catch (e) { console.error('cidSeed', e.message); } });
setTimeout(() => { try { if (kget('snote_from_note_v1', 0)) return; let n = 0; for (const o of all('orders')) { if (o.cn || o.snote || !String(o.note || '').trim() || /^(Cancelled|Delivered|Partial|Returned|Lost|Pending Return)$/.test(o.status || '')) continue; o.snote = str(o.note, 350); put('orders', o); n++; } kset('snote_from_note_v1', 1); if (n) console.log('shipping notes filled from customer notes:', n); } catch (e) { console.error('snote migrate', e.message); } }, 4000);
