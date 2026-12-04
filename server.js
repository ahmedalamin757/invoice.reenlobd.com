// REENLO shop — storefront + admin backend. Node.js 22.13+, no npm packages, SQLite in DATA_DIR.
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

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
const get = (col, id) => { const r = db.prepare('SELECT data FROM docs WHERE col=? AND id=?').get(col, +id); return r ? J(r.data) : null; };
const put = (col, o) => { db.prepare('INSERT INTO docs(col,id,data) VALUES(?,?,?) ON CONFLICT(col,id) DO UPDATE SET data=excluded.data').run(col, +o.id, JSON.stringify(o)); return o; };
const del = (col, id) => db.prepare('DELETE FROM docs WHERE col=? AND id=?').run(col, +id);
const nextId = (col, start = 1) => { const r = db.prepare('SELECT MAX(id) m FROM docs WHERE col=?').get(col); return Math.max(start, (r.m || 0) + 1); };
const kget = (k, d) => { const r = db.prepare('SELECT v FROM kv WHERE k=?').get(k); return r ? J(r.v) : d; };
const kset = (k, v) => db.prepare('INSERT INTO kv(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v').run(k, JSON.stringify(v));
const str = (v, n = 300) => String(v ?? '').trim().slice(0, n);
const num = v => (Number.isFinite(+v) ? +v : 0);
const ALLOWED = new Set(['p', 'br', 'b', 'strong', 'i', 'em', 'u', 'h2', 'h3', 'h4', 'ul', 'ol', 'li', 'blockquote', 'hr']);
const cleanHtml = h => String(h || '').slice(0, 20000).replace(/<!--[\s\S]*?-->/g, '').replace(/<(script|style|iframe|object|embed|svg|math)[\s\S]*?<\/\1\s*>/gi, '')
  .replace(/<\/?([a-zA-Z0-9]+)\b[^>]*>/g, (m, t) => { t = t.toLowerCase(); if (t === 'div') t = 'p'; if (!ALLOWED.has(t)) return ''; return m[1] === '/' ? `</${t}>` : (t === 'br' || t === 'hr' ? `<${t}>` : `<${t}>`); })
  .replace(/<(?![\/a-z])/gi, '&lt;');
const htmlText = h => String(h || '').replace(/<br>|<\/(p|li|h\d)>/g, '\n').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/\n{3,}/g, '\n\n').trim();
const phoneOk = p => /^01[3-9]\d{8}$/.test(p);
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
const ROLES = { admin: '*', manager: ['orders', 'catalog', 'customers', 'marketing', 'finance', 'content'], call: ['orders', 'customers'], inventory: ['catalog'], accountant: ['finance', 'orders'] };
const can = (u, area) => u && (ROLES[u.role] === '*' || (ROLES[u.role] || []).includes(area));
const cookies = req => Object.fromEntries((req.headers.cookie || '').split(';').map(c => c.trim().split('=')).filter(x => x[0]).map(([k, ...v]) => [k, decodeURIComponent(v.join('='))]));
function userOf(req) {
  const t = cookies(req).rs; if (!t) return null;
  const s = db.prepare('SELECT uid,expires FROM sessions WHERE token=?').get(t); if (!s || s.expires < Date.now()) return null;
  const u = db.prepare('SELECT id,email,name,role,active FROM users WHERE id=?').get(s.uid); return u && u.active ? u : null;
}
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
const LP_RESERVED = ['product', 'category', 'shop', 'checkout', 'track-order', 'order-received', 'privacy-policy', 'refund-and-returns-policy', 'terms-and-conditions', 'contact', 'admin', 'api', 'uploads', 'banners', 'wp-content', 'wp-admin', 'health', 'cart', 'my-account', 'product-category', 'index-html'];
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
  agree: '', font: 'Baloo Da 2', showPolicy: false, policyTitle: 'রিফান্ড, রিটার্ন ও রিপ্লেসমেন্ট পলিসি', helpTitle: 'Order Cannot Be Placed', helpPhone: '01893907333' };
const lpClean = (b, old) => { const o = { ...LP_DEF, ...(old || {}) }; for (const k of Object.keys(LP_DEF)) { if (!(k in b)) continue; const d = LP_DEF[k];
    if (typeof d === 'boolean') o[k] = !!b[k]; else if (typeof d === 'number') o[k] = Math.max(0, Math.round(num(b[k])) || 0);
    else if (Array.isArray(d)) o[k] = (Array.isArray(b[k]) ? b[k] : String(b[k] || '').split('\n')).map(x => k === 'pids' ? Math.round(num(x)) : str(x, 400)).filter(x => k === 'pids' ? x > 0 : /^(\/uploads\/|\/banners\/|https:\/\/)[^\s"'<>]+$/.test(x)).slice(0, 30);
    else if (k === 'heroImg' || k === 'logoImg') { const v = str(b[k], 400); o[k] = /^(\/uploads\/|\/banners\/|https:\/\/)[^\s"'<>]+$/.test(v) ? v : ''; }
    else o[k] = str(b[k], k === 'features' || k === 'why' || k === 'offers' ? 3000 : 600); }
  o.style = o.style === 'modern' ? 'modern' : 'classic'; if (!LP_FONTS.includes(o.font)) o.font = 'Baloo Da 2'; o.slug = slugify(o.slug).slice(0, 60); return o; };
const landings = () => { let L = kget('landings', null); if (!L) { L = [LP_DEF]; kset('landings', L); } if (!kget('lp_cf_v1', 0)) { kset('lp_cf_v1', 1); L = [LP_DEF, ...L.filter(x => x.slug !== LP_DEF.slug)]; kset('landings', L); } if (!kget('lp_cf_v2', 0)) { kset('lp_cf_v2', 1); L = L.map(x => x.slug === 'travel-bag' ? { ...x, agree: '', font: 'Baloo Da 2' } : x); kset('landings', L); } return L.map(x => ({ ...LP_DEF, ...x })); };
const landingBy = slug => landings().find(x => x.slug === slug && x.on);
const thxClean = (b, old) => { const o = { ...THX_DEF, ...(old || {}) }; for (const k of Object.keys(THX_DEF)) { if (!(k in b)) continue; const d = THX_DEF[k];
  if (typeof d === 'boolean') o[k] = !!b[k]; else if (typeof d === 'number') o[k] = Math.max(0, Math.min(12, Math.round(num(b[k])) || 0)); else o[k] = str(b[k], k === 'steps' ? 300 : 400); }
  const w = String(o.wa || '').replace(/\D/g, '').replace(/^0(1\d{9})$/, '880$1').replace(/^(1\d{9})$/, '880$1'); o.wa = /^8801\d{9}$/.test(w) ? w : ''; o.code = String(o.code || '').toUpperCase().trim(); return o; };
const thanksPublic = () => { const t = { ...THX_DEF, ...(kget('thanks', {}) || {}) }; const c = t.code && all('coupons').find(x => x.code === t.code && x.on); return { ...t, code: c ? c.code : '' }; };
const settingsPublic = () => ({ landings: landings().filter(x => x.on), thanks: thanksPublic(), promise: kget('promise', []), catSpin: kget('catSpin', 1), catSpeed: kget('catSpeed', 18), footer: kget('footer', {}), pages: kget('pages', {}), ann: kget('ann'), ship: kget('ship'), trust: kget('trust'), hero: kget('hero'), cats: kget('cats'), pay: { cod: kget('pay').cod, ssl: kget('pay').ssl && !!kget('ssl').store_id } });
const productPublic = p => { const { cost, ...rest } = p; rest.vars = (p.vars || []).map(({ cost, ...v }) => v); return rest; };
const orderTotal = o => o.items.reduce((a, c) => a + c.price * c.qty, 0) + o.ship - (o.disc || 0);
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
async function sfCall(method, p, body) {
  const k = kget('steadfast'); if (!k.key || !k.secret) throw new Error('Add your Steadfast API key and secret in Courier Integration first.');
  const r = await fetch(SF + p, { method, headers: { 'Api-Key': k.key, 'Secret-Key': k.secret, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(20000) });
  const j = await r.json().catch(() => ({})); if (!r.ok || (j.status && j.status !== 200)) throw new Error('Steadfast: ' + (j.message || j.errors && JSON.stringify(j.errors) || r.status)); return j;
}
async function sfSend(o, who) {
  if (o.cn) return o;
  const j = await sfCall('POST', '/create_order', { invoice: 'RN' + o.id, recipient_name: o.name, recipient_phone: o.phone, recipient_address: o.addr, cod_amount: o.pay === 'cod' || !o.paid ? Math.max(0, orderTotal(o) - (o.adv || 0)) : 0, note: [o.note, o.snote].filter(Boolean).join(' | ') });
  o.cn = String(j.consignment?.consignment_id || ''); o.track = j.consignment?.tracking_code || ''; o.sentAt = bdNow(); if (o.list === 'web') { o.list = 'main'; o.approvedAt = bdNow(); o.approvedBy = who; } o.status = 'Shipped'; o.log.push(bdNow() + ' Sent to Steadfast ' + o.cn + ' (' + who + ')'); put('orders', o); return o;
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
async function fxCheck(phone, fresh) { const c = fxCfg(); if (!c.on || !c.key) throw new Error('Fraud check API is not set up. Add the API key in Courier Integration.');
  const cache = kget('fraudcache', {}) || {}; const hit = cache[phone]; if (!fresh && hit && Date.now() - hit.t < (c.hours || 24) * 3600e3) return { ...hit.d, at: hit.at, cached: 1 };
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
  try { const cs = await mPaged(a, 'act_' + a.id + '/campaigns', { fields: 'id,name,effective_status,daily_budget,lifetime_budget', limit: '500' }, 10);
    kset('mc:' + a.id, Object.fromEntries(cs.map(c => [c.id, { n: c.name, s: c.effective_status, b: +(c.daily_budget || c.lifetime_budget || 0) / 100 }]))); } catch (e) { }
  try { const inf = await mGet(a, 'act_' + a.id, { fields: 'name,currency,account_status,amount_spent,balance,spend_cap,is_prepay_account,timezone_name' }); kset('mai:' + a.id, { ...inf, at: bdNow() }); } catch (e) { }
  return rows.length; }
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
  google: { n: 'Google', acc: () => gacc(), pub: () => gacc(), mi: 'gi:', mc: 'gc:', mai: 'gai:', sync: 'gsync', busy: () => !!ADBUSY.google, ready: () => { const c = gcfg(); return !!(c.refresh && c.devToken && c.clientId); }, run: (f, t, o) => platSync('google', f, t, o), syncAcc: (a, f, t) => gSyncAcc(a, f, t) },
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
function platData(pk, from, to, acc) { const P = PLAT[pk]; const ads = {}, daily = {}; const accs = P.acc().filter(a => !acc || a.id === acc);
  for (const a of accs) { const rate = +a.rate || 130; const cur = (kget(P.mai + a.id, {}) || {}).currency || 'USD'; const k = cur === 'BDT' ? 1 : rate; const cs = kget(P.mc + a.id, {}) || {};
    for (const r of kvRange.all(P.mi + a.id + '|' + from, P.mi + a.id + '|' + to)) { const d = r.k.split('|')[1]; const dd = daily[d] = daily[d] || { date: d, spend: 0, pur: 0, pval: 0, clk: 0, impr: 0 };
      for (const x of J(r.v) || []) { const key = a.id + ':' + (x[4] || (x[2] ? 's' + x[2] : 'c' + x[0])); const o = ads[key] = ads[key] || { acc: a.id, accName: a.name, cid: x[0], cn: x[1], sid: x[2], sn: x[3], aid: x[4], an: x[5], st: (cs[x[0]] || {}).s || '', bud: (cs[x[0]] || {}).b || 0, spend: 0, impr: 0, clk: 0, lclk: 0, lpv: 0, atc: 0, ic: 0, pur: 0, pval: 0, msg: 0 };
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
const GV_LIST = ['v22', 'v23', 'v21', 'v24', 'v20'];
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
async function gReq(path, bodyObj, login) { const c = gcfg(); if (!c.devToken) throw new Error('Add your Google Ads developer token in Google Ads → Settings.'); const t = await gAccess();
  const h = { Authorization: 'Bearer ' + t, 'developer-token': c.devToken, 'Content-Type': 'application/json' }; const lc = gId(login === undefined ? c.loginCid : login); if (lc) h['login-customer-id'] = lc;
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
/* ---------- SSLCommerz ---------- */
const sslBase = () => kget('ssl').live ? 'https://securepay.sslcommerz.com' : 'https://sandbox.sslcommerz.com';
async function sslInit(o, origin) {
  const s = kget('ssl'); const tran = 'RN' + o.id + '-' + crypto.randomBytes(3).toString('hex');
  const f = new URLSearchParams({ store_id: s.store_id, store_passwd: s.store_pass, total_amount: String(orderTotal(o)), currency: 'BDT', tran_id: tran,
    success_url: origin + '/api/ssl/success', fail_url: origin + '/api/ssl/fail', cancel_url: origin + '/api/ssl/cancel', ipn_url: origin + '/api/ssl/ipn',
    cus_name: o.name, cus_email: 'customer@reenlobd.com', cus_add1: o.addr.slice(0, 100), cus_city: o.zone === 'in' ? 'Dhaka' : 'Bangladesh', cus_country: 'Bangladesh', cus_phone: o.phone,
    shipping_method: 'NO', product_name: o.items.map(i => i.name).join(', ').slice(0, 250), product_category: 'Bags', product_profile: 'physical-goods', num_of_item: String(o.items.reduce((a, i) => a + i.qty, 0)), value_a: String(o.id) });
  const r = await fetch(sslBase() + '/gwprocess/v4/api.php', { method: 'POST', body: f, signal: AbortSignal.timeout(20000) }); const j = await r.json().catch(() => ({}));
  if (j.status !== 'SUCCESS' || !j.GatewayPageURL) throw new Error('Online payment is not available right now. Please choose Cash on Delivery.');
  o.tran = tran; put('orders', o); return j.GatewayPageURL;
}
async function sslValidate(valId) {
  const s = kget('ssl'); const r = await fetch(sslBase() + '/validator/api/validationserverAPI.php?' + new URLSearchParams({ val_id: valId, store_id: s.store_id, store_passwd: s.store_pass, format: 'json' }), { signal: AbortSignal.timeout(20000) });
  return r.json().catch(() => ({}));
}
async function sslFinish(b) {
  const id = +String(b.value_a || b.tran_id || '').replace(/^RN/, '').split('-')[0]; const o = get('orders', id); if (!o) return null;
  if (b.val_id && !o.paid) { const v = await sslValidate(b.val_id);
    if ((v.status === 'VALID' || v.status === 'VALIDATED') && v.tran_id === o.tran && Math.abs(num(v.amount) - orderTotal(o)) < 1) { o.paid = 1; o.payRef = v.bank_tran_id || b.val_id; o.log.push(bdNow() + ' Paid online via SSLCommerz (' + (v.card_type || '') + ')'); put('orders', o); } }
  return o;
}

/* ---------- http ---------- */
function send(res, code, obj, headers = {}) { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers }); res.end(JSON.stringify(obj)); }
function body(req, max = 1e6) { return new Promise((ok, no) => { let b = ''; req.on('data', c => { b += c; if (b.length > max) { no(new Error('Too large')); req.destroy(); } }); req.on('end', () => { try { const t = req.headers['content-type'] || ''; ok(!b ? {} : t.includes('json') ? JSON.parse(b) : Object.fromEntries(new URLSearchParams(b))); } catch (e) { no(new Error('Bad request')); } }); }); }
const ipOf = req => { const xs = String(req.headers['x-forwarded-for'] || '').split(',').map(x => x.trim()).filter(Boolean); return xs.length ? xs[xs.length - 1] : String(req.socket.remoteAddress || ''); };
const originOf = req => { const h = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim().toLowerCase(); return 'https://' + (HOSTS_OK.includes(h) ? h : (kget('mainDomain', '') || process.env.DOMAIN || 'reenlobd.com')); };
const HOSTS_OK = ['reenlobd.com', 'www.reenlobd.com', 'reenlo.com', 'www.reenlo.com'];
const PAGES = { '/': 'index.html', '/index.html': 'index.html', '/admin': 'admin.html', '/admin/': 'admin.html' };
const SEC = { 'strict-transport-security': 'max-age=31536000', 'permissions-policy': 'camera=(), microphone=(), geolocation=()', 'x-content-type-options': 'nosniff', 'referrer-policy': 'strict-origin-when-cross-origin', 'x-frame-options': 'SAMEORIGIN' };

async function api(req, res, url) {
  const m = req.method, p = url.pathname, q = url.searchParams;
  /* ----- public ----- */
  if (p === '/health' || p === '/api/config') return send(res, 200, { ok: true });
  if (m === 'GET' && (p === '/api/oauth/tiktok' || p === '/api/oauth/google')) return await oauthCallback(p.split('/')[3], q, res);
  if (p === '/api/store' && m === 'GET') { return send(res, 200, { settings: settingsPublic(), products: all('products').filter(x => x.active && x.pub !== 0).map(productPublic), reviews: all('reviews').filter(r => r.ok).map(({ phone, ...r }) => r) }); }
  if (p === '/api/orders' && m === 'POST') {
    if (limited('order:' + ipOf(req), 15)) return send(res, 429, { error: 'Too many orders from this connection. Please call 09643221188.' });
    const b = await body(req); const name = str(b.name, 80), phone = str(b.phone, 11), addr = str(b.addr, 300);
    if (!name || !phoneOk(phone) || addr.length < 6) return send(res, 400, { error: 'Please check your name, phone and address.' });
    if (kget('blocked', []).includes(phone)) return send(res, 403, { error: 'We could not place this order. Please call 09643221188.' });
    if ((kget('blockedIp', []) || []).includes(ipOf(req))) return send(res, 403, { error: 'We could not place this order. Please call 09643221188.' });
    const todayCount = all('orders').filter(o => o.phone === phone && o.date.startsWith(bdToday())).length;
    if (todayCount >= (kget('rules').maxPerDay || 3)) return send(res, 429, { error: 'Too many orders from this number today. Please call 09643221188.' });
    let items; try { items = priceItems(b.items); if (items.some(i => get('products', i.pid).pub === 0)) throw new Error('A product in your cart is no longer available.'); } catch (e) { return send(res, 400, { error: e.message }); }
    for (const it of items) { const v = get('products', it.pid).vars.find(x => x.n === it.v); if (!v || (v.stock != null && v.stock < it.qty && !v.back)) return send(res, 409, { error: `${it.name} (${it.v}) is out of stock.` }); }
    const sh = kget('ship'), zone = b.zone === 'out' ? 'out' : 'in', sub = items.reduce((a, c) => a + c.price * c.qty, 0);
    let ship = zone === 'in' ? sh.in : sh.out; if ((sh.free && sub >= sh.free) || items.some(i => i.free)) ship = 0;
    const cc = couponCheck(b.coupon, sub, ship, phone); if (b.coupon && cc.error) return send(res, 400, { error: cc.error }); const disc = cc.disc || 0; const pay = b.pay === 'ssl' && settingsPublic().pay.ssl ? 'ssl' : 'cod';
    if (b.pay === 'ssl' && pay !== 'ssl') return send(res, 400, { error: 'Online payment is not available right now. Please choose Cash on Delivery.' });
    const o = { id: nextId('orders', 1001), date: bdNow(), name, phone, addr, zone, pay, paid: 0, note: str(b.note, 300), items, ship, disc, coupon: disc ? str(b.coupon, 30).toUpperCase() : '', status: 'Pending', list: 'web', meta: (() => { const m = b.meta && typeof b.meta === 'object' ? b.meta : {}; const ua = String(req.headers['user-agent'] || ''); return { ref: str(m.ref, 300), entry: str(m.entry, 300), us: str(m.us, 60), um: str(m.um, 60), uc: str(m.uc, 100), ut: str(m.ut, 100), uct: str(m.uct, 100), fbp: str(m.fbp, 80), fbc: str(m.fbc, 200), dev: /Mobi|Android|iPhone/i.test(ua) ? 'Mobile' : /iPad|Tablet/i.test(ua) ? 'Tablet' : 'Desktop', ua: str(ua, 200) }; })(), src: 'Website', camp: str(b.utm, 100), staff: 0, cn: '', notes: [], log: [bdNow() + ' Order placed on website'], ip: ipOf(req) };
    put('orders', o); moveStock(items, -1, 'Order #' + o.id, 'Website');
    if (o.coupon) { const c = all('coupons').find(x => x.code === o.coupon); if (c) { c.used++; put('coupons', c); } }
    db.prepare("DELETE FROM docs WHERE col='incomplete' AND json_extract(data,'$.phone')=? AND json_extract(data,'$.st')='New'").run(phone);
    if (pay === 'ssl') { try { return send(res, 200, { id: o.id, total: orderTotal(o), gateway: await sslInit(o, originOf(req)) }); } catch (e) { o.pay = 'cod'; o.log.push(bdNow() + ' Online payment failed to start — switched to COD'); put('orders', o); return send(res, 200, { id: o.id, total: orderTotal(o), warn: e.message }); } }
    { const fc = fxCfg(); if (fc.on && fc.key && fc.auto) fxCheck(o.phone).catch(() => {}); }
    return send(res, 200, { id: o.id, total: orderTotal(o) });
  }
  if (p === '/api/incomplete' && m === 'POST') {
    const b = await body(req); const phone = str(b.phone, 11); if (!phoneOk(phone)) return send(res, 400, { error: 'phone' });
    const ex = all('incomplete').find(i => i.phone === phone && i.st === 'New'); const items = (Array.isArray(b.items) ? b.items : []).slice(0, 10).map(i => ({ pid: +i.pid, v: str(i.v, 30), qty: Math.max(1, Math.min(20, num(i.qty))) }));
    const mt = b.meta && typeof b.meta === 'object' ? b.meta : {}; const ua = String(req.headers['user-agent'] || '');
    put('incomplete', { ...(ex || { id: nextId('incomplete'), st: 'New', first: bdNow() }), date: bdNow(), phone, name: str(b.name, 80), addr: str(b.addr, 300), items, ip: ipOf(req), meta: { ref: str(mt.ref, 300), entry: str(mt.entry, 300), us: str(mt.us, 60), um: str(mt.um, 60), uc: str(mt.uc, 100), fbp: str(mt.fbp, 80), dev: /Mobi|Android|iPhone/i.test(ua) ? 'Mobile' : 'Desktop' } }); return send(res, 200, { ok: 1 });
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
  const cwh = p.match(/^\/api\/courier\/([a-z]+)\/webhook\/?$/);
  if (cwh && CR[cwh[1]] && (m === 'POST' || m === 'GET')) { const slug = cwh[1]; const c = crAll(); const x = c[slug];
    const tok = (req.headers.authorization || '').replace(/^Bearer\s+/i, '') || req.headers['x-pathao-signature'] || req.headers['x-api-key'] || req.headers['x-webhook-token'] || q.get('token') || '';
    const extra = slug === 'pathao' ? { 'X-Pathao-Merchant-Webhook-Integration-Secret': 'f3992ecc-59da-4cbe-a049-a13da2018d51' } : {};
    if (!tok || tok !== x.webhook) return send(res, 401, { error: 'unauthorized' });
    if (m === 'GET') return send(res, 200, { ok: 1, courier: CR[slug].name }, extra);
    const b = await body(req); const r = crFind(b);
    if (/integration|webhook_integration|test/i.test(String(b.event || b.type || '')) && !r.o) { x.log = [...(x.log || []), { at: bdNow(), ok: 1, msg: 'Webhook verified' }].slice(-30); x.lastAt = bdNow(); kset('couriers', c); return send(res, 202, { status: 'success' }, extra); }
    let msg; if (r.o) { if (!r.o.cour || r.o.cour === 'Self delivery') r.o.cour = CR[slug].name; if (r.cn && !r.o.cn) r.o.cn = r.cn; const n = crApply(r.o, slug, r.st, 'webhook'); if (!n) put('orders', r.o); msg = 'R' + r.o.id + ': ' + (r.st || '—') + (n ? ' → ' + r.o.status : ' (no change)'); } else msg = 'No matching order for ' + (r.cn || r.inv || 'payload') + (r.st ? ' · ' + r.st : '');
    x.log = [...(x.log || []), { at: bdNow(), ok: r.o ? 1 : 0, msg: msg.slice(0, 160) }].slice(-30); x.lastAt = bdNow(); kset('couriers', c);
    return send(res, slug === 'pathao' ? 202 : 200, { status: 'success' }, extra); }
  if (p === '/api/steadfast/webhook' && m === 'POST') {
    const tok = (req.headers.authorization || '').replace(/^Bearer\s+/i, ''); if (!tok || tok !== kget('steadfast').webhook) return send(res, 401, { error: 'unauthorized' });
    const b = await body(req); const o = all('orders').find(x => x.cn && (x.cn === String(b.consignment_id) || x.id === +String(b.invoice || '').replace(/^RN/, '')));
    if (o) sfApply(o, String(b.status || b.delivery_status || '').toLowerCase(), 'webhook'); return send(res, 200, { status: 'success' });
  }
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
    newSession(res, req, u.id); logAct(u.name, 'Logged in'); return send(res, 200, { ok: 1 });
  }
  if (p === '/api/logout' && m === 'POST') { const t = cookies(req).rs; if (t) db.prepare('DELETE FROM sessions WHERE token=?').run(t); return send(res, 200, { ok: 1 }, { 'Set-Cookie': 'rs=; Path=/; Max-Age=0' }); }
  /* ----- admin ----- */
  if (!p.startsWith('/api/admin/')) return send(res, 404, { error: 'Not found' });
  const u = userOf(req); if (!u) return send(res, 401, { error: 'Please log in.' });
  const need = area => { if (!can(u, area)) { send(res, 403, { error: 'Your role cannot do this.' }); return false; } return true; };
  const who = u.name || u.email; const parts = p.slice(11).split('/'); const b = m === 'POST' ? await body(req, parts[0] === 'upload' ? 12e6 : 1e6) : {};

  if (parts[0] === 'data') {
    const showCost = can(u, 'catalog') || can(u, 'finance'); const strip = o => showCost ? o : { ...o, items: o.items.map(({ cost, ...i }) => i) };
    const sf = kget('steadfast'), ssl = kget('ssl');
    return send(res, 200, { me: u, perms: ROLES[u.role], orders: can(u, 'orders') ? all('orders').map(strip) : [], incomplete: can(u, 'orders') ? all('incomplete') : [],
      products: all('products').map(x => showCost ? x : productPublic(x)), reviews: all('reviews'), coupons: all('coupons'), expenses: can(u, 'finance') ? all('expenses') : [], adDaily: can(u, 'finance') || can(u, 'marketing') ? allAdDaily('2000-01-01', '2999-12-31') : [], metaAccs: can(u, 'marketing') ? macc().map(a => ({ id: a.id, name: a.name, active: a.active, rate: a.rate })) : [], ttAccs: can(u, 'marketing') ? tacc().map(a => ({ id: a.id, name: a.name, active: a.active, rate: a.rate })) : [], gAccs: can(u, 'marketing') ? gacc().map(a => ({ id: a.id, name: a.name, active: a.active, rate: a.rate })) : [],
      stocklog: all('stocklog').slice(-200), activity: u.role === 'admin' ? all('activity').slice(-150).reverse() : [], users: u.role === 'admin' ? db.prepare('SELECT id,email,name,role,active FROM users').all() : [],
      settings: { ...settingsPublic(), landingsAll: landings(), thanksRaw: { ...THX_DEF, ...(kget('thanks', {}) || {}) }, payRaw: kget('pay'), rate: kget('rate'), rules: kget('rules'), blocked: kget('blocked', []), blockedIp: kget('blockedIp', []) || [],
        favs: kget('favs', []) || [], fraudApi: (() => { const c = fxCfg(); return c.on && c.key ? 1 : 0; })(), couriersOn: Object.entries(crAll()).filter(([k, x]) => x.on).map(([k, x]) => ({ slug: k, name: crName(k), def: x.def ? 1 : 0 })), steadfast: u.role === 'admin' ? { key: sf.key ? '••••' + sf.key.slice(-4) : '', secret: sf.secret ? '••••' : '', webhook: sf.webhook } : {},
        ssl: u.role === 'admin' ? { store_id: ssl.store_id, store_pass: ssl.store_pass ? '••••' : '', live: ssl.live } : {} } });
  }
  if (parts[0] === 'orders') {
    if (!need('orders')) return;
    if (parts[1] === 'new') { let items; try { items = priceItems(b.items, true); } catch (e) { return send(res, 400, { error: e.message }); } if (!phoneOk(str(b.phone, 11))) return send(res, 400, { error: 'Invalid phone number.' });
      if (!str(b.name, 80)) return send(res, 400, { error: 'Please enter the customer name.' }); if (str(b.addr, 300).length < 4) return send(res, 400, { error: 'Please enter the address.' });
      const sh = kget('ship'), zone = b.zone === 'out' ? 'out' : 'in'; const inc = b.incId ? get('incomplete', b.incId) : null;
      const ship = b.ship !== undefined && b.ship !== '' ? Math.max(0, Math.round(num(b.ship))) : items.some(i => i.free) ? 0 : zone === 'in' ? sh.in : sh.out;
      const o = { id: nextId('orders', 1001), date: bdNow(), name: str(b.name, 80), phone: str(b.phone, 11), addr: str(b.addr, 300), zone, pay: 'cod', paid: 0, note: str(b.note, 300), snote: str(b.snote, 350), items, ship, disc: Math.max(0, num(b.disc)), adv: Math.max(0, num(b.adv)), cour: str(b.cour, 30) || 'Steadfast', pre: b.otype === 'pre' || b.pre ? 1 : 0, cross: b.cross ? 1 : 0, email: str(b.email, 120), ref: str(b.ref, 300), tran: str(b.tran, 60), pm: str(b.pm, 30), tags: Array.isArray(b.tags) ? b.tags.map(t => str(t, 24)).filter(Boolean).slice(0, 8) : [],
        status: b.otype === 'manual' ? 'Pending' : 'Confirmed', list: b.otype === 'manual' ? 'web' : 'main', src: inc ? 'Incomplete' : (str(b.src, 30) || 'Phone'), camp: '', staff: u.id, cn: '', notes: str(b.inote, 300) ? [bdNow() + ' ' + who + ': ' + str(b.inote, 300)] : [], log: [bdNow() + (inc ? ' Created from incomplete checkout by ' : ' Manual order by ') + who] };
      put('orders', o); moveStock(items, -1, 'Order #' + o.id, who); if (inc) { inc.st = 'Converted'; inc.order = o.id; put('incomplete', inc); } logAct(who, (inc ? 'Recovered incomplete → #' : 'Created manual order #') + o.id); return send(res, 200, o); }
    if (parts[1] === 'bulk') { const ids = (b.ids || []).map(Number); let n = 0; for (const id of ids) { const o = get('orders', id); if (!o) continue;
        if (b.status && o.status !== b.status) { setStatus(o, b.status, who); n++; } if (b.pre !== undefined && !!o.pre !== !!b.pre) { o.pre = b.pre ? 1 : 0; o.log.push(bdNow() + (o.pre ? ' Marked as preorder' : ' Removed from preorder') + ' (' + who + ')'); n++; } if (b.staff !== undefined) { o.staff = +b.staff; o.log.push(bdNow() + ' Assigned by ' + who); } if (b.tag) { o.tags = [...new Set([...(o.tags || []), str(b.tag, 24)])].slice(0, 8); } if (b.printed) { o.printed = 1; o.log.push(bdNow() + ' Invoice printed by ' + who); } put('orders', o); }
      logAct(who, 'Bulk update of ' + ids.length + ' orders'); return send(res, 200, { ok: n }); }
    if (parts[1] === 'steadfast') { const ids = (b.ids || []).map(Number); const done = [], fail = [];
      for (const id of ids) { const o = get('orders', id); if (!o) continue; try { await sfSend(o, who); done.push(id); } catch (e) { fail.push('#' + id + ': ' + e.message); if (/Settings/.test(e.message)) break; } }
      if (done.length) logAct(who, 'Sent ' + done.length + ' orders to Steadfast'); return send(res, 200, { done, fail }); }
    if (parts[1] === 'sync') { let n = 0; const errs = []; for (const o of all('orders').filter(x => x.cn && ['Shipped', 'On Hold'].includes(x.status)).slice(0, 60)) {
        try { const j = await sfCall('GET', '/status_by_cid/' + o.cn); n += sfApply(o, String(j.delivery_status || ''), 'sync'); } catch (e) { errs.push(e.message); break; } }
      return send(res, 200, { updated: n, error: errs[0] }); }
    const o = get('orders', parts[1]); if (!o) return send(res, 404, { error: 'Order not found' });
    if (b.status && b.status !== o.status) setStatus(o, b.status, who);
    if (b.staff !== undefined) { o.staff = +b.staff; o.log.push(bdNow() + ' Assigned by ' + who); }
    if (['talked', 'noans', 'busy', 'off'].includes(b.call)) { o.calls = o.calls || []; o.calls.push({ at: bdNow(), by: who, r: b.call }); o.log.push(bdNow() + ' Call: ' + ({ talked: 'talked', noans: 'no answer', busy: 'busy', off: 'phone off' })[b.call] + ' (' + who + ')'); }
    if (Array.isArray(b.tags)) o.tags = [...new Set(b.tags.map(t => str(t, 24)).filter(Boolean))].slice(0, 8);
    if (b.lock) { o.lock = { by: who, uid: u.id, at: Date.now() }; put('orders', o); return send(res, 200, o); }
    if (b.note) { o.notes.push(bdNow() + ' ' + who + ': ' + str(b.note, 300)); }
    for (const k of ['name', 'addr']) if (b[k] !== undefined) o[k] = str(b[k], 300);
    if (b.phone !== undefined && phoneOk(str(b.phone, 11))) o.phone = str(b.phone, 11);
    if (b.zone) { o.zone = b.zone === 'out' ? 'out' : 'in'; o.ship = o.items.some(i => i.free) ? 0 : kget('ship')[o.zone]; }
    if (Array.isArray(b.items)) { let items; try { items = b.items.length ? priceItems(b.items, true) : []; } catch (e) { return send(res, 400, { error: e.message }); }
      if (!items.length) return send(res, 400, { error: 'An order needs at least one item.' }); const keep = !['Cancelled', 'Returned'].includes(o.status);
      if (keep) moveStock(o.items, +1, 'Edit #' + o.id, who); o.items = items; if (keep) moveStock(o.items, -1, 'Edit #' + o.id, who); o.log.push(bdNow() + ' Items edited by ' + who); }
    if (b.disc !== undefined) o.disc = Math.max(0, num(b.disc));
    if (b.adv !== undefined) o.adv = Math.max(0, num(b.adv));
    if (b.ship !== undefined && b.ship !== '') o.ship = Math.max(0, Math.round(num(b.ship)));
    for (const k of ['cour', 'src']) if (b[k] !== undefined) o[k] = str(b[k], 30) || o[k];
    if (b.creason) { o.creason = str(b.creason, 60); o.cnote = str(b.cnote, 300); o.log.push(bdNow() + ' Cancel reason: ' + o.creason + (o.cnote ? ' — ' + o.cnote : '') + ' (' + who + ')'); }
    if (b.snote !== undefined) o.snote = str(b.snote, 350);
    for (const [k, n] of [['email', 120], ['ref', 300], ['tran', 60], ['pm', 30]]) if (b[k] !== undefined) o[k] = str(b[k], n);
    if (b.pre !== undefined) o.pre = b.pre ? 1 : 0; if (b.cross !== undefined) o.cross = b.cross ? 1 : 0;
    if (b.save) o.log.push(bdNow() + ' Order details saved by ' + who);
    put('orders', o); return send(res, 200, o);
  }
  if (parts[0] === 'incomplete') { if (!need('orders')) return; const i = get('incomplete', parts[1]); if (!i) return send(res, 404, { error: 'Not found' });
    if (parts[2] === 'convert') { let items; try { items = priceItems(i.items); } catch (e) { return send(res, 400, { error: e.message }); }
      const sh = kget('ship'); const o = { id: nextId('orders', 1001), date: bdNow(), name: i.name || 'Customer', phone: i.phone, addr: i.addr || '(collect on call)', zone: 'in', pay: 'cod', paid: 0, note: '', items, ship: items.some(i => i.free) ? 0 : sh.in, disc: 0, status: 'Confirmed', list: 'main', src: 'Incomplete', camp: '', staff: u.id, cn: '', notes: [], log: [bdNow() + ' Recovered from incomplete checkout by ' + who] };
      put('orders', o); moveStock(items, -1, 'Order #' + o.id, who); i.st = 'Converted'; put('incomplete', i); logAct(who, 'Recovered incomplete checkout → #' + o.id); return send(res, 200, o); }
    if (b.st) i.st = str(b.st, 20); if (b.creason) { i.creason = str(b.creason, 60); i.cnote = str(b.cnote, 300); i.notes = i.notes || []; i.notes.push(bdNow() + ' ' + who + ': Cancelled — ' + i.creason + (i.cnote ? ' — ' + i.cnote : '')); }
    if (['talked', 'noans', 'busy', 'off'].includes(b.call)) { i.calls = i.calls || []; i.calls.push({ at: bdNow(), by: who, r: b.call }); if (i.st === 'New') i.st = 'Called'; }
    if (Array.isArray(b.tags)) i.tags = [...new Set(b.tags.map(t => str(t, 24)).filter(Boolean))].slice(0, 8);
    if (b.note) { i.notes = i.notes || []; i.notes.push(bdNow() + ' ' + who + ': ' + str(b.note, 300)); }
    if (b.del) { del('incomplete', i.id); logAct(who, 'Deleted incomplete #' + i.id); return send(res, 200, { ok: 1 }); }
    i.upd = bdNow(); put('incomplete', i); return send(res, 200, i); }
  if (parts[0] === 'fraudapi') { if (u.role !== 'admin') return send(res, 403, { error: 'Only admins can change this' }); const c = fxCfg();
    const pub = () => { const x = fxCfg(); return { ...x, key: x.key ? '••••' + x.key.slice(-4) : '', cached: Object.keys(kget('fraudcache', {}) || {}).length }; };
    if (parts[1] === 'clear') { kset('fraudcache', {}); return send(res, 200, pub()); }
    if (m === 'POST' && Object.keys(b).length) { if (b.key !== undefined && !String(b.key).startsWith('••')) c.key = str(b.key, 400).trim();
      for (const k of ['provider', 'url', 'header', 'prefix', 'phoneField']) if (b[k] !== undefined) c[k] = str(b[k], 300);
      if (b.on !== undefined) c.on = b.on ? 1 : 0; if (b.auto !== undefined) c.auto = b.auto ? 1 : 0; if (b.hours !== undefined) c.hours = Math.min(720, Math.max(1, num(b.hours) || 24));
      if (!['bdcourier', 'hoorin', 'custom'].includes(c.provider)) c.provider = 'bdcourier'; kset('fraudapi', c); logAct(who, 'Updated fraud check API'); }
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
  if (parts[0] === 'favs') { if (!need('orders')) return; const k = str(b.key, 80); let f = kget('favs', []) || []; f = f.includes(k) ? f.filter(x => x !== k) : [...f, k].slice(-200); kset('favs', f); return send(res, 200, f); }
  if (parts[0] === 'fraudlist') { if (!need('orders')) return; const c = fxCfg(); const ph = [...new Set((b.phones || []).map(x => String(x)).filter(x => /^01[3-9]\d{8}$/.test(x)))].slice(0, 60);
    const cache = kget('fraudcache', {}) || {}; const out = {}; const miss = [];
    for (const x of ph) { const h = cache[x]; if (h) out[x] = h.d.summary; else miss.push(x); }
    if (b.fetch && c.on && c.key) { const todo = miss.slice(0, 20); let i = 0; const run = async () => { while (i < todo.length) { const x = todo[i++]; try { out[x] = (await fxCheck(x)).summary; } catch (e) { out[x] = { error: e.message }; } } };
      await Promise.all([run(), run(), run()]); }
    return send(res, 200, out); }
  if (parts[0] === 'fraudcheck') { if (!need('orders')) return; const ph = String(b.phone || '').replace(/\D/g, '').slice(-11);
    if (!/^01[3-9]\d{8}$/.test(ph)) return send(res, 400, { error: 'Enter a valid 11-digit number' });
    if (b.cacheOnly) return send(res, 200, fxCached(ph) || { none: 1 });
    try { return send(res, 200, await fxCheck(ph, !!b.fresh)); } catch (e) { const h = fxCached(ph); return send(res, 200, h ? { ...h, stale: 1, error: e.message } : { error: e.message }); } }
  if (parts[0] === 'couriers') { if (u.role !== 'admin') return send(res, 403, { error: 'Only admins can change courier settings' });
    const slug = parts[1]; if (slug && !CR[slug]) return send(res, 404, { error: 'Unknown courier' }); const c = crAll();
    if (!slug) return send(res, 200, crPublic());
    const x = c[slug];
    if (parts[2] === 'regen') { x.webhook = crypto.randomBytes(14).toString('hex'); if (slug === 'steadfast') { const sf = kget('steadfast'); sf.webhook = x.webhook; kset('steadfast', sf); } kset('couriers', c); logAct(who, 'New webhook token for ' + crName(slug)); return send(res, 200, crPublic()); }
    if (parts[2] === 'clearlog') { x.log = []; kset('couriers', c); return send(res, 200, crPublic()); }
    if (parts[2] === 'test') { if (slug !== 'steadfast') return send(res, 200, { ok: 0, msg: 'Credentials are saved. Live test is available for Steadfast; for ' + crName(slug) + ' use the webhook test from their panel.' });
      try { const j = await sfCall('GET', '/get_balance'); return send(res, 200, { ok: 1, msg: 'Connected · balance ৳' + (j.current_balance ?? '—') }); } catch (e) { return send(res, 200, { ok: 0, msg: e.message }); } }
    if (b.on !== undefined) x.on = b.on ? 1 : 0; if (b.mode) x.mode = b.mode === 'sandbox' ? 'sandbox' : 'live';
    if (b.def) { for (const k of Object.keys(c)) c[k].def = 0; x.def = 1; x.on = 1; }
    if (b.cred) { const tgt = slug === 'steadfast' ? kget('steadfast') : (x.cred = x.cred || {});
      for (const [f] of CR[slug].fields) { const v = b.cred[f]; if (v === undefined) continue; const sv = str(v, 300).trim(); if (sv.startsWith('••')) continue; tgt[f] = sv; }
      if (slug === 'steadfast') kset('steadfast', tgt); }
    kset('couriers', c); logAct(who, 'Updated courier ' + crName(slug)); return send(res, 200, crPublic()); }
  if (parts[0] === 'products') { if (!need('catalog')) return;
    if (parts[2] === 'delete') { const x = get('products', parts[1]); if (x) { x.active = 0; put('products', x); logAct(who, 'Archived product ' + x.name); } return send(res, 200, { ok: 1 }); }
    if (parts[2] === 'flags') { const x = get('products', parts[1]); if (!x) return send(res, 404, { error: 'Not found' }); if (b.pub !== undefined) x.pub = b.pub ? 1 : 0; if (b.feat !== undefined) x.feat = b.feat ? 1 : 0; put('products', x); logAct(who, 'Updated product ' + x.name); return send(res, 200, x); }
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
      regular, sale: saleIn && saleIn < regular ? saleIn : 0, price: cheapest.price, cmp: cheapest.cmp, cost: cheapest.cost, costBase: Math.max(0, num(b.cost)), feat: b.feat ? 1 : 0, freeShip: b.freeShip ? 1 : 0, protect: b.protect ? 1 : 0,
      img, gallery, sku, manage, status, backorder, colors, sizes, combos: Object.fromEntries(Object.entries(combos).slice(0, 300).map(([k, c]) => [str(k, 70), { on: c.on === 0 || c.on === false ? 0 : 1 }])), vars, spec };
    put('products', x); logAct(who, (old.id ? 'Edited' : 'Added') + ' product ' + x.name); return send(res, 200, x); }
  if (parts[0] === 'reviews') { if (!need('catalog')) return; if (parts[2] === 'delete') { del('reviews', parts[1]); return send(res, 200, { ok: 1 }); } const r = get('reviews', parts[1]); if (!r) return send(res, 404, { error: 'Not found' }); r.ok = b.ok ? 1 : 0; put('reviews', r); return send(res, 200, r); }
  if (parts[0] === 'coupons') { if (!need('marketing')) return; const ex = all('coupons').find(c => c.code === str(b.code, 30).toUpperCase());
    const c = { ...(ex || { id: nextId('coupons'), used: 0 }), code: str(b.code, 30).toUpperCase(), type: ['%', '৳', 'ship'].includes(b.type) ? b.type : '%', val: Math.max(0, num(b.val)), min: Math.max(0, num(b.min)), lim: Math.max(0, num(b.lim)), ret: b.ret ? 1 : 0, once: b.once ? 1 : 0, on: b.on ? 1 : 0 };
    if (!c.code) return send(res, 400, { error: 'Code needed' }); put('coupons', c); return send(res, 200, c); }
  if (parts[0] === 'expenses') { if (!need('finance')) return; if (parts[2] === 'delete') { del('expenses', parts[1]); return send(res, 200, { ok: 1 }); }
    const e = { id: nextId('expenses'), date: /^\d{4}-\d{2}-\d{2}$/.test(b.date) ? b.date : bdToday(), cat: str(b.cat, 40), src: str(b.src, 120), usd: num(b.usd) || 0, bdt: num(b.bdt) || 0, by: who }; put('expenses', e); logAct(who, 'Added expense ' + e.cat); return send(res, 200, e); }
  if (parts[0] === 'blockip') { if (!need('orders')) return; const ip = str(b.ip, 60); let l = kget('blockedIp', []) || []; l = l.includes(ip) ? l.filter(x => x !== ip) : [...l, ip]; kset('blockedIp', l); logAct(who, (l.includes(ip) ? 'Blocked IP ' : 'Unblocked IP ') + ip); return send(res, 200, l); }
  if (parts[0] === 'blocked') { if (!need('orders')) return; const ph = str(b.phone, 11); let l = kget('blocked', []); l = l.includes(ph) ? l.filter(x => x !== ph) : [...l, ph]; kset('blocked', l); logAct(who, (l.includes(ph) ? 'Blocked ' : 'Unblocked ') + ph); return send(res, 200, l); }
  if (parts[0] === 'upload') { if (!(can(u, 'content') || can(u, 'catalog'))) return send(res, 403, { error: 'Your role cannot upload.' });
    const m2 = String(b.data || '').match(/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/); if (!m2) return send(res, 400, { error: 'Please choose a JPG, PNG or WEBP image.' });
    const buf = Buffer.from(m2[2], 'base64'); if (buf.length > 8e6) return send(res, 400, { error: 'Image is too large (max 8 MB).' });
    const ext = m2[1] === 'jpeg' ? 'jpg' : m2[1]; const name = Date.now().toString(36) + crypto.randomBytes(4).toString('hex') + '.' + ext;
    fs.mkdirSync(path.join(DATA_DIR, 'uploads'), { recursive: true }); fs.writeFileSync(path.join(DATA_DIR, 'uploads', name), buf); logAct(who, 'Uploaded image ' + name);
    return send(res, 200, { url: '/uploads/' + name }); }
  if (parts[0] === 'content') { if (!need('content')) return;
    if (b.ann) kset('ann', { show: b.ann.show ? 1 : 0, items: (b.ann.items || []).map(x => str(x, 80)).filter(Boolean).slice(0, 12), speed: Math.max(5, Math.min(90, num(b.ann.speed) || 25)), bg: str(b.ann.bg, 9), fg: str(b.ann.fg, 9), pause: b.ann.pause ? 1 : 0 });
    if (b.thanks && typeof b.thanks === 'object') kset('thanks', thxClean(b.thanks, kget('thanks', {})));
    if (Array.isArray(b.promise)) kset('promise', b.promise.slice(0, 6).map(x => ({ icon: ['truck', 'thumb', 'return', 'shield', 'cod', 'bolt', 'swap', 'star'].includes(x && x.icon) ? x.icon : 'star', t: str(x && x.t, 60), d: str(x && x.d, 220) })).filter(x => x.t));
    if (b.trust) kset('trust', b.trust.map(x => str(x, 140)).filter(Boolean).slice(0, 8));
    if (b.hero) kset('hero', b.hero.slice(0, 8).map(h => ({ img: /^(\/uploads\/|\/banners\/|https:\/\/)[^\s"'<>]+$/.test(str(h.img, 300)) ? str(h.img, 300) : '', h: str(h.h, 80), p: str(h.p, 200), b: str(h.b, 30), tag: str(h.tag, 60), bg: str(h.bg, 9) || '#A60002', t: str(h.t, 10) || 'backpack', c: str(h.c, 9) || '#111111', cat: str(h.cat, 30), pid: Math.max(0, Math.round(num(h.pid))) })));
    const imgOk = v => /^(\/uploads\/|\/banners\/|https:\/\/)[^\s"'<>]+$/.test(str(v, 300)) ? str(v, 300) : '';
    const linkOk = v => /^https:\/\/[^\s"'<>]+$/.test(str(v, 300)) ? str(v, 300) : '';
    if (b.cats) { const list = b.cats.slice(0, 60).map(c => ({ id: str(c.id, 30).toLowerCase().replace(/[^a-z0-9-]/g, '-'), name: str(c.name, 40), parent: str(c.parent, 30), hero: c.hero ? 1 : 0, c: str(c.c, 9) || '#333333', img: imgOk(c.img) })).filter(c => c.id && c.name); const ids = new Set(list.map(c => c.id)); list.forEach(c => { if (!ids.has(c.parent) || c.parent === c.id || (list.find(x => x.id === c.parent) || {}).parent) c.parent = ''; }); kset('cats', list); }
    if (b.catSpin !== undefined) kset('catSpin', b.catSpin ? 1 : 0);
    if (b.catSpeed !== undefined) kset('catSpeed', Math.max(4, Math.min(90, Math.round(num(b.catSpeed)) || 18)));
    if (b.footer) { const f = b.footer; kset('footer', { logo: imgOk(f.logo), tagline: str(f.tagline, 80), about: str(f.about, 400), phone: str(f.phone, 40), email: str(f.email, 120), addr: str(f.addr, 200), fb: linkOk(f.fb), ig: linkOk(f.ig), tt: linkOk(f.tt), copy: str(f.copy, 300) }); }
    if (b.pages) { const cur = kget('pages', {}); for (const k of ['privacy', 'refund', 'terms', 'contact']) if (b.pages[k]) cur[k] = { title: str(b.pages[k].title, 80) || (cur[k] || {}).title || k, body: str(b.pages[k].body, 20000) }; kset('pages', cur); }
    logAct(who, 'Updated website content'); return send(res, 200, { ok: 1 }); }
  if (parts[0] === 'landings') { if (!need('content')) return; const L = landings();
    if (parts[1] === 'delete') { kset('landings', L.filter(x => x.slug !== b.slug)); logAct(who, 'Deleted landing page /' + b.slug); return send(res, 200, { ok: 1 }); }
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
    if (b.steadfast) { const s = kget('steadfast'); if (b.steadfast.key && !b.steadfast.key.startsWith('••')) s.key = str(b.steadfast.key, 200); if (b.steadfast.secret && !b.steadfast.secret.startsWith('••')) s.secret = str(b.steadfast.secret, 200); kset('steadfast', s); }
    if (b.ssl) { const s = kget('ssl'); s.store_id = str(b.ssl.store_id, 100); if (b.ssl.store_pass && !b.ssl.store_pass.startsWith('••')) s.store_pass = str(b.ssl.store_pass, 200); s.live = b.ssl.live ? 1 : 0; kset('ssl', s); }
    logAct(who, 'Updated settings'); return send(res, 200, { ok: 1 }); }
  if (parts[0] === 'users') { if (u.role !== 'admin') return send(res, 403, { error: 'Only the admin can manage staff.' });
    if (parts[1] === 'new') { const email = str(b.email, 120).toLowerCase(); if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || String(b.password || '').length < 8 || !ROLES[b.role]) return send(res, 400, { error: 'Email, role and a password of at least 8 characters are needed.' });
      try { db.prepare('INSERT INTO users(email,name,role,hash) VALUES(?,?,?,?)').run(email, str(b.name, 60), b.role, hashPw(String(b.password))); } catch (e) { return send(res, 400, { error: 'That email already has an account.' }); }
      logAct(who, 'Added staff ' + email + ' (' + b.role + ')'); return send(res, 200, { ok: 1 }); }
    const t = db.prepare('SELECT * FROM users WHERE id=?').get(+parts[1]); if (!t) return send(res, 404, { error: 'Not found' });
    if (t.id === u.id && (b.active === 0 || (b.role && b.role !== 'admin'))) return send(res, 400, { error: 'You cannot remove your own admin access.' });
    if (b.role && ROLES[b.role]) db.prepare('UPDATE users SET role=? WHERE id=?').run(b.role, t.id);
    if (b.active !== undefined) { db.prepare('UPDATE users SET active=? WHERE id=?').run(b.active ? 1 : 0, t.id); if (!b.active) db.prepare('DELETE FROM sessions WHERE uid=?').run(t.id); }
    if (b.password) { if (String(b.password).length < 8) return send(res, 400, { error: 'Password must be at least 8 characters.' }); db.prepare('UPDATE users SET hash=? WHERE id=?').run(hashPw(String(b.password)), t.id); db.prepare('DELETE FROM sessions WHERE uid=? AND token<>?').run(t.id, cookies(req).rs || ''); }
    logAct(who, 'Updated staff ' + t.email); return send(res, 200, { ok: 1 }); }
  return send(res, 404, { error: 'Not found' });
}
function setStatus(o, s, who) {
  const S = ['Pending', 'Confirmed', 'Processing', 'Packed', 'Shipped', 'Delivered', 'Partial', 'Cancelled', 'Returned', 'On Hold', 'No Answer', 'Good No Response', 'Advance Payment', 'Pending Return', 'Pending Cancel', 'Lost']; if (!S.includes(s)) return;
  const wasOut = ['Cancelled', 'Returned', 'Lost'].includes(o.status), nowOut = ['Cancelled', 'Returned', 'Lost'].includes(s);
  if (!wasOut && nowOut) moveStock(o.items, +1, s + ' #' + o.id, who); if (wasOut && !nowOut) moveStock(o.items, -1, 'Reopened #' + o.id, who);
  o.log.push(bdNow() + ' ' + o.status + ' → ' + s + ' (' + who + ')'); o.status = s; logAct(who, 'Order #' + o.id + ' → ' + s);
  if (o.list === 'web' && APPROVED_ST.includes(s)) { o.list = 'main'; o.approvedAt = bdNow(); o.approvedBy = who; o.log.push(bdNow() + ' Moved from Web Orders to Order List (' + who + ')'); }
}
const APPROVED_ST = ['Confirmed', 'Processing', 'Packed', 'Shipped', 'Delivered', 'Partial'];

const escH = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function pageMeta(p, req) {
  let title = 'REENLO — Carry Your Confidence', desc = 'Premium bags and lifestyle accessories from REENLO. Cash on delivery all over Bangladesh, 15-day replacement guarantee.', img = '';
  const pu = p.match(/^\/product\/([a-z0-9-]+)\/?$/); const m = p.match(/^\/product\/.*?(\d+)\/?$/); const prod = (pu && all('products').find(x => x.active && x.url === pu[1])) || (m && get('products', m[1]));
  const lpx = (p.match(/^\/([a-z0-9-]+)\/?$/) || [])[1]; const lp = lpx && !LP_RESERVED.includes(lpx) && landingBy(lpx);
  if (lp) { title = lp.metaTitle || title; desc = lp.metaDesc || desc; img = lp.heroImg || (lp.gallery || [])[0] || ''; }
  else if (prod && prod.active) { title = prod.name + ' | REENLO'; desc = '৳' + prod.price + ' · ' + String(prod.desc || desc).replace(/\s+/g, ' ').slice(0, 160); img = ((prod.vars.find(v => v.imgs && v.imgs.length) || {}).imgs || [])[0] || ''; }
  else { const c = p.match(/^\/category\/([\w-]+)/); const cat = c && (kget('cats', []) || []).find(x => x.id === c[1]); if (cat) title = cat.name + ' | REENLO'; }
  const u = originOf(req) + p;
  return `<title>${escH(title)}</title><meta name="description" content="${escH(desc)}"><meta property="og:type" content="${prod ? 'product' : 'website'}"><meta property="og:title" content="${escH(title)}"><meta property="og:description" content="${escH(desc)}"><meta property="og:url" content="${escH(u)}"><link rel="canonical" href="${escH(u)}">${img ? `<meta property="og:image" content="${escH(img)}">` : ''}`;
}

/* ---------- migration: domains, old WooCommerce links, images ---------- */
const HOSTS = ['reenlobd.com', 'www.reenlobd.com', 'reenlo.com', 'www.reenlo.com'];
const mainDomain = () => { const d = kget('mainDomain', ''); return HOSTS.includes(d) ? d : ''; };
const slugify = t => String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const wpFile = rel => 'wp-' + String(rel).replace(/^\/+/, '').replace(/[^a-zA-Z0-9._-]+/g, '-').replace(/-+/g, '-').slice(-140);
const purlS = x => '/product/' + (x.url || slugify(x.name) + '-' + x.id);
function oldLink(pathname) { // returns a new path for an old WooCommerce/WordPress link, or null
  const pth = pathname.replace(/\/+$/, '') || '/';
  let m = pth.match(/^\/product\/([^/]+)$/);
  if (m) { const sl = decodeURIComponent(m[1]).toLowerCase(); const ps = all('products').filter(x => x.active && x.pub !== 0);
    if (ps.some(x => x.url === sl) || /\d+$/.test(sl) && ps.some(x => String(x.id) === sl.match(/(\d+)$/)[1] && sl === slugify(x.name) + '-' + x.id)) return null;
    const hit = ps.find(x => x.url === sl) || ps.find(x => slugify(x.name) === sl) || ps.find(x => slugify(x.name).startsWith(sl) || sl.startsWith(slugify(x.name)));
    if (hit) return purlS(hit); const idm = sl.match(/(\d+)$/); return idm && get('products', idm[1]) ? null : '/shop'; }
  m = pth.match(/^\/product-category\/(?:[^/]+\/)*([^/]+)$/); if (m) { const c = (kget('cats', []) || []).find(x => x.id === m[1] || slugify(x.name) === m[1]); return c ? '/category/' + c.id : '/shop'; }
  if (/^\/(cart|basket)$/.test(pth)) return '/checkout';
  if (/^\/checkout\/order-received/.test(pth)) return '/';
  if (/^\/(my-account|account)(\/|$)/.test(pth)) return '/track-order';
  if (/^\/(refund_returns|refund-returns|return-policy|refund-policy)$/.test(pth)) return '/refund-and-returns-policy';
  if (/^\/(terms|terms-of-service)$/.test(pth)) return '/terms-and-conditions';
  if (/^\/(contact-us|about|about-us)$/.test(pth)) return '/contact';
  if (/^\/(wp-admin|wp-login\.php)/.test(pth)) return '/admin';
  return null; }
const imgRefs = () => { const urls = new Set(); const add = v => { if (typeof v === 'string' && /^https?:\/\//i.test(v) && /\.(jpe?g|png|webp)(\?.*)?$/i.test(v)) urls.add(v); };
  for (const x of all('products')) { add(x.img); (x.gallery || []).forEach(add); (x.vars || []).forEach(v => (v.imgs || []).forEach(add)); (x.colors || []).forEach(c => add(c.img)); }
  for (const h of kget('hero', []) || []) { add(h.img); add(h.imgM); } for (const c of kget('cats', []) || []) add(c.img); add((kget('footer', {}) || {}).logo); for (const l of landings()) { (l.gallery || []).forEach(add); (l.banners || []).forEach(add); add(l.heroImg); add(l.logoImg); } return [...urls]; };
let imgJob = null;
async function moveImages() {
  const urls = imgRefs(); const map = kget('imgmap', {}) || {}; imgJob = { state: 'running', total: urls.length, done: 0, ok: 0, fail: [] };
  fs.mkdirSync(path.join(DATA_DIR, 'uploads'), { recursive: true });
  for (const u of urls) {
    try { if (!map[u]) { const rel = (u.match(/\/wp-content\/uploads\/(.+?)(\?.*)?$/i) || [])[1] || new URL(u).pathname; let dr = rel; try { dr = decodeURIComponent(rel); } catch (e) {} const fn = wpFile(dr);
        const r = await fetch(u, { signal: AbortSignal.timeout(30000), headers: { 'user-agent': 'REENLO-migrate/1.0' } }); if (!r.ok) throw new Error('HTTP ' + r.status);
        const buf = Buffer.from(await r.arrayBuffer()); const sig = buf.subarray(0, 12).toString('hex');
        if (!(sig.startsWith('ffd8ff') || sig.startsWith('89504e47') || (sig.startsWith('52494646') && buf.subarray(8, 12).toString() === 'WEBP'))) throw new Error('not an image');
        fs.writeFileSync(path.join(DATA_DIR, 'uploads', fn), buf); map[u] = '/uploads/' + fn; kset('imgmap', map); }
      imgJob.ok++; } catch (e) { imgJob.fail.push(u + ' — ' + e.message); }
    imgJob.done++; }
  const sw = v => (typeof v === 'string' && map[v]) ? map[v] : v;
  for (const x of all('products')) { const before = JSON.stringify(x); x.img = sw(x.img); x.gallery = (x.gallery || []).map(sw); (x.vars || []).forEach(v => { v.imgs = (v.imgs || []).map(sw); }); (x.colors || []).forEach(c => { c.img = sw(c.img); }); if (JSON.stringify(x) !== before) put('products', x); }
  kset('hero', (kget('hero', []) || []).map(h => ({ ...h, img: sw(h.img), ...(h.imgM ? { imgM: sw(h.imgM) } : {}) }))); kset('cats', (kget('cats', []) || []).map(c => ({ ...c, img: sw(c.img) })));
  const f = kget('footer', {}) || {}; if (f.logo) kset('footer', { ...f, logo: sw(f.logo) });
  kset('landings', landings().map(l => ({ ...l, gallery: (l.gallery || []).map(sw), banners: (l.banners || []).map(sw), heroImg: sw(l.heroImg), logoImg: sw(l.logoImg) })));
  imgJob.state = 'done'; imgJob.finished = bdNow(); kset('imgjob_last', imgJob); }
http.createServer(async (req, res) => {
  for (const [k, v] of Object.entries(SEC)) res.setHeader(k, v);
  let url; try { url = new URL(req.url || '/', 'http://x'); } catch (e) { res.writeHead(400); return res.end(); }
  try {
    const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim().toLowerCase().replace(/:\d+$/, ''); const md = mainDomain();
    if (md && HOSTS.includes(host) && host !== md && !url.pathname.startsWith('/api/') && !url.pathname.startsWith('/admin')) { res.writeHead(301, { location: 'https://' + md + url.pathname + url.search }); return res.end(); }
    if (url.pathname.startsWith('/api/') || url.pathname === '/health') return await api(req, res, url);
    const wpm = url.pathname.match(/^\/wp-content\/uploads\/(.+)$/i);
    if (wpm) { const fn = wpFile(decodeURIComponent(wpm[1])); return fs.readFile(path.join(DATA_DIR, 'uploads', fn), (err, buf) => { if (err) { res.writeHead(404); return res.end('Not found'); }
        res.writeHead(200, { 'content-type': /\.png$/i.test(fn) ? 'image/png' : /\.webp$/i.test(fn) ? 'image/webp' : 'image/jpeg', 'cache-control': 'public, max-age=604800' }); res.end(buf); }); }
    const ol = oldLink(url.pathname); if (ol && ol !== url.pathname) { res.writeHead(301, { location: ol }); return res.end(); }
    const sm = url.pathname.match(/^\/(banners|uploads)\/([a-z0-9][a-z0-9._-]*\.(jpg|jpeg|png|webp))$/i);
    if (sm) { const dir = sm[1] === 'banners' ? path.join(PUB, 'banners') : path.join(DATA_DIR, 'uploads');
      return fs.readFile(path.join(dir, sm[2]), (err, buf) => { if (err) { res.writeHead(404); return res.end('Not found'); }
        res.writeHead(200, { 'content-type': { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' }[sm[3].toLowerCase()], 'cache-control': 'public, max-age=604800' }); res.end(buf); }); }
    const SHOP = /^\/(product\/[^/]+|category\/[\w-]+|shop|checkout|track-order|order-received|privacy-policy|refund-and-returns-policy|terms-and-conditions|contact)\/?$/;
    const lpm = url.pathname.match(/^\/([a-z0-9-]+)\/?$/); const isLp = lpm && !LP_RESERVED.includes(lpm[1]) && landingBy(lpm[1]);
    const file = PAGES[url.pathname] || (SHOP.test(url.pathname) || isLp ? 'index.html' : null);
    if (!file) { res.writeHead(302, { location: '/' }); return res.end(); }
    fs.readFile(path.join(PUB, file), 'utf8', (err, html) => {
      if (err) { res.writeHead(500); return res.end('Error'); }
      if (file === 'index.html') html = html.replace(/<title>[^<]*<\/title>/, pageMeta(url.pathname, req));
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' }); res.end(html);
    });
  } catch (e) { console.error(e); if (!res.headersSent) send(res, 500, { error: e.message || 'Server error' }); }
}).listen(PORT, () => console.log(`REENLO shop running on :${PORT}`));
