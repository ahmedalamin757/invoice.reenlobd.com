// DEMO ONLY — replaces the server with an in-browser copy holding sample data. Nothing is saved.
(() => {
  const p2 = n => String(n).padStart(2, '0');
  const ymd = d => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
  const T = new Date(), day = n => ymd(new Date(T.getFullYear(), T.getMonth(), T.getDate() + n));
  const now = () => new Date().toISOString();
  const r2 = n => Math.round((+n || 0) * 100) / 100;
  const LOGO = window.__LOGO__;
  const D = {
    users: [
      { id: 1, email: 'owner@reenlo.com', name: 'Asaduzzaman Al Amin', role: 'admin', active: 1, last_login: now(), created_at: now() },
      { id: 2, email: 'moderator@reenlo.com', name: 'Office Manager', role: 'moderator', active: 1, last_login: now(), created_at: now() },
      { id: 3, email: 'staff@reenlo.com', name: 'Sales Staff', role: 'staff', active: 1, last_login: null, created_at: now() }
    ],
    settings: {
      business: { name: 'REENLO', tagline: 'Carry Your Confidence', address: '41/37C Chanmia Housing, Mohammadpur, Dhaka', phone: '01893907333', email: 'reenlobd@gmail.com', website: 'https://reenlo.com/', logo: LOGO },
      invoice: { prefix: 'INV', next: 1, pad: 4, estPrefix: 'EST', estNext: 1, terms: 'receipt', taxRate: 0, currency: '৳', dateFormat: 'DD/MM/YYYY', template: 'classic', accent: '#A60002', notes: 'Thank you for shopping with REENLO.', paymentInfo: 'bKash Merchant: 01XXXXXXXXX\nNagad: 01XXXXXXXXX', signature: '', signName: 'REENLO Accounts' }
    },
    clients: [], items: [], att: [], invoices: [], payments: [], activity: [], seq: 100
  };
  const id = () => ++D.seq;
  // sample items (prices as shown in your current invoice app — sample data)
  [['REENLO ASTRA GRAY', 680, 600], ['REENLO CARGO BLUE', 950, 820], ['REENLO CARGO BLACK', 950, 820], ['Reenlo fashion backpack black', 520, 450], ['reenlo Velox 3D backpack', 1350, 1180], ['REENLO classic backpack', 720, 630], ['Flexpro duffel bag', 750, 660], ['Ultra lightweight backpack', 420, 360]]
    .forEach(([name, price, w]) => D.items.push({ id: id(), name, price, wholesale_price: w, sku: '', unit: 'pcs', description: '', created_at: now() }));
  [['SARA Lifestyle Marketplace', '01885998899', 'operation@saralifestyle.com', 'House-966, Avenue-2, Mirpur DOHS, Dhaka - 1216'], ['Sample Retail Shop', '01700000001', '', 'Dhanmondi, Dhaka'], ['Sample Online Seller', '01800000002', '', 'Uttara, Dhaka'], ['Walk-in Customer', '', '', '']]
    .forEach(([name, phone, email, address]) => D.clients.push({ id: id(), name, phone, email, address, notes: '', created_by: 1, created_at: now() }));
  const it = n => D.items.find(i => i.name.toLowerCase().includes(n.toLowerCase()));
  const L = (n, q, wh) => { const i = it(n); return { name: i.name, desc: '', qty: q, price: wh ? i.wholesale_price : i.price, item_id: i.id }; };

  function calc(b) {
    const lines = (b.lines || []).map(l => ({ name: String(l.name || ''), desc: String(l.desc || ''), qty: r2(l.qty), unit: String(l.unit || ''), price: r2(l.price), item_id: l.item_id || null }));
    const subtotal = r2(lines.reduce((a, l) => a + l.qty * l.price, 0)), dt = b.discount_type === 'percent' ? 'percent' : 'flat', dv = Math.max(0, r2(b.discount_value));
    const discount = r2(dt === 'percent' ? subtotal * Math.min(dv, 100) / 100 : Math.min(dv, subtotal)), tax_rate = Math.max(0, r2(b.tax_rate)), tax = r2((subtotal - discount) * tax_rate / 100), shipping = Math.max(0, r2(b.shipping));
    return { lines, subtotal, discount_type: dt, discount_value: dv, discount, tax_rate, tax, shipping, total: r2(subtotal - discount + tax + shipping) };
  }
  function nextNumber(kind) { const s = D.settings.invoice, pre = kind === 'estimate' ? s.estPrefix : s.prefix; let n = kind === 'estimate' ? s.estNext : s.next; const f = n => pre + String(n).padStart(s.pad || 4, '0'); while (D.invoices.some(i => i.kind === kind && i.number === f(n))) n++; return { number: f(n), n }; }
  function shape(inv, withP) {
    const pays = D.payments.filter(p => p.invoice_id === inv.id), paid = r2(pays.reduce((a, p) => a + p.amount, 0)), bal = r2(inv.total - paid), t = ymd(new Date());
    const status = inv.kind === 'estimate' ? inv.estimate_status : bal <= 0 ? 'paid' : inv.due_date && inv.due_date < t ? 'overdue' : paid > 0 ? 'partial' : 'unpaid';
    const cu = D.users.find(u => u.id === inv.created_by);
    const o = JSON.parse(JSON.stringify({ ...inv, paid, balance: bal, status, created_by_name: cu ? cu.name : '' }));
    if (withP) o.attachments = D.att.filter(a => a.invoice_id === inv.id).map(({ data, ...a }) => a);
    if (withP) o.payments = pays.map(p => { const u = D.users.find(x => x.id === p.created_by); return { ...p, by_name: u && u.name }; });
    return o;
  }
  function save(u, b, ex) {
    const c = calc(b), kind = ex ? ex.kind : (b.kind === 'estimate' ? 'estimate' : 'invoice');
    const cl = b.client_id ? D.clients.find(x => x.id === +b.client_id) : null;
    const f = { client_id: cl ? cl.id : null, client: cl ? { name: cl.name, phone: cl.phone, email: cl.email, address: cl.address } : (b.client || {}), date: b.date, due_date: b.due_date, terms: b.terms, notes: b.notes || '', template: b.template || '', show_stamp: b.show_stamp === 0 || b.show_stamp === false ? 0 : 1, show_signature: b.show_signature === 0 || b.show_signature === false ? 0 : 1, payment_info: b.payment_info == null ? null : String(b.payment_info) };
    if (ex) { Object.assign(ex, f, c, { number: b.number || ex.number, updated_by: u.id }); log(u, 'updated', kind, ex.number); return ex.id; }
    let { number, n } = nextNumber(kind); if (b.number && b.number !== number) { number = b.number; n = null; }
    const inv = { id: id(), kind, number, ...f, ...c, estimate_status: 'open', converted_to: null, created_by: u.id, created_at: now() };
    D.invoices.push(inv); if (n) { if (kind === 'estimate') D.settings.invoice.estNext = n + 1; else D.settings.invoice.next = n + 1; }
    if (b.paid_now > 0 && kind === 'invoice') D.payments.push({ id: id(), invoice_id: inv.id, amount: r2(b.paid_now), date: inv.date, method: b.paid_method || '', note: '', created_by: u.id });
    log(u, 'created', kind, number); return inv.id;
  }
  const mark = (u, id, b) => { const inv = D.invoices.find(i => i.id === id); if (!inv || inv.kind !== 'invoice') return; const s = shape(inv); if (b.mark === 'paid' && s.balance > 0) D.payments.push({ id: ++D.seq, invoice_id: id, amount: s.balance, date: ymd(new Date()), method: b.mark_method || 'Cash', note: 'Marked as paid', created_by: u.id }); if (b.mark === 'unpaid') { if (u.role === 'staff' && s.paid > 0) E(403, 'Only admin or moderator can mark a paid invoice as unpaid'); D.payments = D.payments.filter(p => p.invoice_id !== id); } };
  const log = (u, action, entity, detail) => D.activity.unshift({ id: id(), user_id: u.id, name: u.name, email: u.email, action, entity, detail: detail || '', at: now() });
  // sample invoices across the last two months
  const mkInv = (who, cIdx, dOff, terms, lines, extra = {}, pays = []) => { const u = D.users[who]; const iid = save(u, { kind: extra.kind || 'invoice', client_id: D.clients[cIdx].id, date: day(dOff), due_date: day(dOff + (terms === 'receipt' ? 0 : +terms)), terms, lines, template: extra.template, notes: D.settings.invoice.notes, shipping: extra.ship || 0, discount_type: 'flat', discount_value: extra.disc || 0 }); pays.forEach(([a, m, off]) => D.payments.push({ id: id(), invoice_id: iid, amount: a, date: day(dOff + (off || 0)), method: m, note: '', created_by: u.id })); return iid; };
  mkInv(0, 0, -50, '15', [L('fashion', 10, 1), L('Ultra', 10, 1), L('Flexpro', 5, 1)], {}, [[12000, 'Bank transfer', 10]]);
  mkInv(1, 1, -42, 'receipt', [L('CARGO BLUE', 2), L('ASTRA', 1)], { ship: 120 }, [[2700, 'bKash']]);
  mkInv(2, 3, -35, 'receipt', [L('Velox', 1)], { ship: 60 }, [[1410, 'Cash']]);
  mkInv(0, 2, -28, '7', [L('classic', 6, 1), L('CARGO BLACK', 4, 1)], { disc: 200 }, [[4000, 'Nagad', 3]]);
  mkInv(1, 0, -20, '15', [L('Flexpro', 8, 1), L('Velox', 4, 1)], { template: 'bold' });
  mkInv(2, 3, -14, 'receipt', [L('fashion', 1), L('Ultra', 1)], {}, [[940, 'bKash']]);
  mkInv(0, 1, -9, '15', [L('CARGO BLUE', 5, 1), L('CARGO BLACK', 5, 1)], {}, [[3000, 'Cash']]);
  mkInv(2, 2, -5, '7', [L('ASTRA', 3), L('classic', 2)], { ship: 100 });
  mkInv(1, 3, -2, 'receipt', [L('Velox', 2)], { ship: 60 }, [[2760, 'Cash on delivery']]);
  mkInv(0, 0, -1, '15', [L('fashion', 1), L('Ultra', 2), L('Flexpro', 1), L('CARGO BLUE', 1)], {});
  mkInv(0, 0, -3, '15', [L('Velox', 20, 1), L('classic', 20, 1)], { kind: 'estimate' });
  mkInv(1, 1, -12, '15', [L('ASTRA', 10, 1)], { kind: 'estimate' });
  D.invoices.filter(i => i.kind === 'estimate')[1].estimate_status = 'accepted';

  let me = null;
  const can = { team: u => u.role === 'admin', del: u => u.role !== 'staff', rep: u => u.role !== 'staff' };
  const pub = u => ({ id: u.id, email: u.email, name: u.name, picture: '', role: u.role, active: !!u.active, last_login: u.last_login, created_at: u.created_at });
  const routes = [];
  const on = (m, p, fn) => routes.push({ m, re: new RegExp('^' + p.replace(/:(\w+)/g, '(?<$1>[^/]+)') + '$'), fn });
  const E = (s, msg) => { const e = new Error(msg); e.status = s; throw e; };
  const need = c => { if (!me) E(401, 'Please sign in'); if (c && !c(me)) E(403, 'You do not have permission for this'); return me; };
  on('GET', '/api/config', () => ({ googleClientId: '', devLogin: false, demo: [{ email: 'owner@reenlo.com', label: 'Admin (you)', role: 'admin' }, { email: 'moderator@reenlo.com', label: 'Moderator', role: 'moderator' }, { email: 'staff@reenlo.com', label: 'Staff', role: 'staff' }], business: D.settings.business }));
  on('POST', '/api/auth/dev', (q, b) => { const u = D.users.find(x => x.email === b.email && x.active); if (!u) E(403, 'No access'); me = u; u.last_login = now(); return { user: pub(u) }; });
  on('POST', '/api/auth/logout', () => { me = null; return { ok: true }; });
  on('GET', '/api/me', () => { need(); return { user: pub(me), settings: D.settings }; });
  on('GET', '/api/users', () => { need(can.team); return D.users.map(pub); });
  on('POST', '/api/users', (q, b) => { const u = need(can.team); const email = String(b.email || '').toLowerCase().trim(); if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) E(400, 'Enter a valid email'); if (D.users.some(x => x.email === email)) E(409, 'This email is already on the team'); const n = { id: id(), email, name: b.name || '', role: b.role || 'staff', active: 1, last_login: null, created_at: now() }; D.users.push(n); log(u, 'added', 'user', email); return pub(n); });
  on('PUT', '/api/users/:id', (q, b, p) => { need(can.team); const t = D.users.find(x => x.id === +p.id); if (t.id === 1) E(400, 'The owner account always stays an active admin'); Object.assign(t, { name: b.name, role: b.role, active: b.active === false ? 0 : 1 }); return pub(t); });
  on('DELETE', '/api/users/:id', (q, b, p) => { need(can.team); if (+p.id === 1) E(400, 'You cannot remove this account'); D.users = D.users.filter(x => x.id !== +p.id); return { ok: true }; });
  on('GET', '/api/clients', () => { need(); return D.clients.map(c => { const inv = D.invoices.filter(i => i.client_id === c.id && i.kind === 'invoice'); return { ...c, invoice_count: inv.length, billed: inv.reduce((a, i) => a + i.total, 0), paid: D.payments.filter(p => inv.some(i => i.id === p.invoice_id)).reduce((a, p) => a + p.amount, 0) }; }).sort((a, b) => a.name.localeCompare(b.name)); });
  on('POST', '/api/clients', (q, b) => { const u = need(); if (!String(b.name || '').trim()) E(400, 'Client name is required'); const c = { id: id(), name: b.name.trim(), phone: b.phone || '', email: b.email || '', address: b.address || '', notes: b.notes || '', created_by: u.id }; D.clients.push(c); log(u, 'created', 'client', c.name); return c; });
  on('PUT', '/api/clients/:id', (q, b, p) => { need(); const c = D.clients.find(x => x.id === +p.id); Object.assign(c, { name: b.name, phone: b.phone, email: b.email, address: b.address, notes: b.notes }); return c; });
  on('DELETE', '/api/clients/:id', (q, b, p) => { need(can.del); D.clients = D.clients.filter(x => x.id !== +p.id); D.invoices.forEach(i => { if (i.client_id === +p.id) i.client_id = null; }); return { ok: true }; });
  on('GET', '/api/items', () => { need(); return [...D.items].sort((a, b) => a.name.localeCompare(b.name)); });
  on('POST', '/api/items', (q, b) => { const u = need(); const list = b.items || [b]; let last; list.forEach(x => { if (!String(x.name || '').trim()) return; last = { id: id(), name: x.name.trim(), description: x.description || '', unit: x.unit || '', price: r2(x.price), wholesale_price: x.wholesale_price === '' || x.wholesale_price == null ? null : r2(x.wholesale_price), sku: x.sku || '' }; D.items.push(last); }); if (!last) E(400, 'Item name is required'); log(u, 'created', 'item', last.name); return list.length > 1 ? { added: list.length } : last; });
  on('PUT', '/api/items/:id', (q, b, p) => { need(); const i = D.items.find(x => x.id === +p.id); Object.assign(i, { name: b.name, description: b.description || '', unit: b.unit || '', price: r2(b.price), wholesale_price: b.wholesale_price === '' ? null : r2(b.wholesale_price), sku: b.sku }); return i; });
  on('DELETE', '/api/items/:id', (q, b, p) => { need(can.del); D.items = D.items.filter(x => x.id !== +p.id); return { ok: true }; });
  on('GET', '/api/invoices', q => { need(); const kind = q.get('kind') === 'estimate' ? 'estimate' : 'invoice'; return D.invoices.filter(i => i.kind === kind).sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id).map(i => shape(i)); });
  on('GET', '/api/invoices/next-number', q => { need(); return { number: nextNumber(q.get('kind') === 'estimate' ? 'estimate' : 'invoice').number }; });
  on('GET', '/api/invoices/:id', (q, b, p) => { need(); const i = D.invoices.find(x => x.id === +p.id); if (!i) E(404, 'Not found'); return shape(i, true); });
  on('POST', '/api/invoices', (q, b) => { const u = need(), nid = save(u, b); mark(u, nid, b); return shape(D.invoices.find(i => i.id === nid), true); });
  on('PUT', '/api/invoices/:id', (q, b, p) => { const u = need(), i = D.invoices.find(x => x.id === +p.id); if (u.role === 'staff' && i.created_by !== u.id) E(403, 'Staff can only edit their own invoices'); save(u, b, i); mark(u, i.id, b); return shape(i, true); });
  on('DELETE', '/api/invoices/:id', (q, b, p) => { need(can.del); D.invoices = D.invoices.filter(x => x.id !== +p.id); return { ok: true }; });
  on('POST', '/api/invoices/:id/duplicate', (q, b, p) => { const u = need(), i = shape(D.invoices.find(x => x.id === +p.id)); return shape(D.invoices.find(x => x.id === save(u, { ...i, number: '', date: day(0), due_date: day(0) })), true); });
  on('POST', '/api/invoices/:id/convert', (q, b, p) => { const u = need(), e = D.invoices.find(x => x.id === +p.id), s = shape(e); const nid = save(u, { ...s, kind: 'invoice', number: '', date: day(0), due_date: day(0), terms: 'receipt' }); e.estimate_status = 'converted'; e.converted_to = nid; return shape(D.invoices.find(x => x.id === nid), true); });
  on('POST', '/api/invoices/:id/estimate-status', (q, b, p) => { need(); const e = D.invoices.find(x => x.id === +p.id); e.estimate_status = b.status; return shape(e, true); });
  on('POST', '/api/invoices/:id/payments', (q, b, p) => { const u = need(), i = D.invoices.find(x => x.id === +p.id); if (!(b.amount > 0)) E(400, 'Enter an amount'); D.payments.push({ id: id(), invoice_id: i.id, amount: r2(b.amount), date: b.date, method: b.method, note: b.note, created_by: u.id }); log(u, 'payment', 'invoice', i.number + ': ' + b.amount); return shape(i, true); });
  on('DELETE', '/api/payments/:id', (q, b, p) => { need(can.del); const pay = D.payments.find(x => x.id === +p.id); D.payments = D.payments.filter(x => x !== pay); return shape(D.invoices.find(i => i.id === pay.invoice_id), true); });
  on('POST', '/api/invoices/:id/attachments', (q, b, p) => { const u = need(); const m = /^data:([^;]+);base64,/.exec(b.data || ''); if (!m) E(400, 'Bad file'); const a = { id: id(), invoice_id: +p.id, name: b.name, type: m[1], size: Math.round((b.data.length - m[0].length) * .75), data: b.data, created_by: u.id }; D.att.push(a); return { id: a.id }; });
  on('DELETE', '/api/attachments/:id', (q, b, p) => { need(); D.att = D.att.filter(a => a.id !== +p.id); return { ok: true }; });
  on('GET', '/api/settings', () => { need(); return D.settings; });
  on('PUT', '/api/settings', (q, b) => { const u = need(can.team); Object.assign(D.settings.business, b.business || {}); Object.assign(D.settings.invoice, b.invoice || {}); log(u, 'updated', 'settings'); return D.settings; });
  on('GET', '/api/activity', () => { need(can.team); return D.activity.slice(0, 300); });

  const realFetch = window.fetch.bind(window);
  window.fetch = async (url, opt = {}) => {
    const u = new URL(url, location.href);
    if (!u.pathname.startsWith('/api/')) return realFetch(url, opt);
    const m = (opt.method || 'GET').toUpperCase(), body = opt.body ? JSON.parse(opt.body) : {};
    await new Promise(r => setTimeout(r, 60));
    try {
      for (const r of routes) { if (r.m !== m) continue; const mm = u.pathname.match(r.re); if (mm) return new Response(JSON.stringify(r.fn(u.searchParams, body, mm.groups || {}) ?? {}), { status: 200, headers: { 'Content-Type': 'application/json' } }); }
      return new Response('{"error":"Not found"}', { status: 404 });
    } catch (e) { return new Response(JSON.stringify({ error: e.message }), { status: e.status || 500 }); }
  };
  document.addEventListener('click', e => { const a = e.target.closest('a[href^="/api/attachments/"]'); if (a) { e.preventDefault(); const t = document.createElement('div'); t.className = 'toast'; t.textContent = 'Opening files works on the live website'; document.body.append(t); setTimeout(() => t.remove(), 2400); } }, true);
  // printing is blocked inside the preview frame — explain instead of failing silently
  window.print = () => { const t = document.createElement('div'); t.className = 'toast'; t.textContent = 'Print / PDF works on the live website'; document.body.append(t); setTimeout(() => t.remove(), 2600); };
})();
