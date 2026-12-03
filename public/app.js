'use strict';
{
/* ================= utilities ================= */
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const nl = s => esc(s).replace(/\n/g, '<br>');
const p2 = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}`;
const pd = s => { const [a, b, c] = String(s).split('-').map(Number); return new Date(a, b - 1, c); };
const addD = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const today = () => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate()); };
const MS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const round2 = n => Math.round((+n || 0) * 100) / 100;
let ME = null, S = null, CFG = null;
const cur = () => (S && S.invoice.currency) || '৳';
const money = (n, dec = 2) => (n < 0 ? '-' : '') + cur() + Math.abs(+n || 0).toLocaleString('en-US', { minimumFractionDigits: dec, maximumFractionDigits: 2 });
const money0 = n => money(n, 0);
function fdate(s) {
  if (!s) return '—'; const d = pd(s), f = (S && S.invoice.dateFormat) || 'DD/MM/YYYY';
  if (f === 'MM/DD/YYYY') return `${p2(d.getMonth() + 1)}/${p2(d.getDate())}/${d.getFullYear()}`;
  if (f === 'D MMM YYYY') return `${d.getDate()} ${MS[d.getMonth()]} ${d.getFullYear()}`;
  return `${p2(d.getDate())}/${p2(d.getMonth() + 1)}/${d.getFullYear()}`;
}
const I = {
  inv: '<path d="M7 3h8l4 4v14H7a2 2 0 01-2-2V5a2 2 0 012-2z" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M9 11h7M9 15h7M9 7h4" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  est: '<rect x="4" y="3" width="16" height="18" rx="3" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M8 8h3M9.5 6.5v3M13 8h3M8 15l3 3M11 15l-3 3M13 15.5h3M13 17.5h3" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>',
  cli: '<circle cx="12" cy="9" r="4" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M4 20c1.5-3.5 4.5-5 8-5s6.5 1.5 8 5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  item: '<rect x="5" y="4" width="14" height="17" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M9 4V3h6v1M9 10h6M9 14h6M9 18h3" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  more: '<circle cx="12" cy="12" r="9" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="8" cy="12" r="1.3" fill="currentColor"/><circle cx="12" cy="12" r="1.3" fill="currentColor"/><circle cx="16" cy="12" r="1.3" fill="currentColor"/>',
  rep: '<rect x="4" y="4" width="16" height="16" rx="3" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M9 16v-3M12 16V9M15 16v-5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  team: '<circle cx="9" cy="9" r="3.2" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="17" cy="10" r="2.4" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M3 19c1-3 3.3-4.5 6-4.5s5 1.5 6 4.5M15.5 14.6c2.3-.4 4.3.8 5.2 3.4" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/>',
  set: '<path d="M8.2 4.5h7.6L19.6 12l-3.8 7.5H8.2L4.4 12z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><circle cx="12" cy="12" r="2.6" fill="none" stroke="currentColor" stroke-width="1.8"/>',
  act: '<path d="M4 12a8 8 0 108-8 8 8 0 00-6 2.7M4 4v3.5h3.5M12 8v4l3 2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
  plus: '<path d="M12 5v14M5 12h14" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/>',
  back: '<path d="M15 5l-7 7 7 7" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>',
  search: '<circle cx="11" cy="11" r="6.5" fill="none" stroke="currentColor" stroke-width="1.9"/><path d="M16 16l4 4" stroke="currentColor" stroke-width="1.9" stroke-linecap="round"/>',
  print: '<path d="M7 9V4h10v5M7 17H5a1 1 0 01-1-1v-5a2 2 0 012-2h12a2 2 0 012 2v5a1 1 0 01-1 1h-2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><rect x="7" y="14" width="10" height="6" rx="1" fill="none" stroke="currentColor" stroke-width="1.8"/>',
  edit: '<path d="M4 20h4L19 9l-4-4L4 16z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>',
  wa: '<path d="M5 19l1.2-3.6A7.5 7.5 0 1112 19.5a7.4 7.4 0 01-3.4-.8z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M9.5 9.5c.3 2 2 3.8 4 4.2l1-1 1.5.7-.5 1.4c-3 .3-6.3-2.8-6.3-6l1.4-.5.7 1.5z" fill="currentColor"/>',
  bill: '<rect x="3.5" y="6" width="17" height="12" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.8"/><circle cx="15" cy="12" r="2" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M7 10h4M7 13h3" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>',
  card: '<rect x="3.5" y="6" width="17" height="12" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.8"/><path d="M3.5 10h17M14 14.5h3" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  sign: '<path d="M4 20l2.5-1L18 7.5 16.5 6 5 17.5zM14.5 8l1.5 1.5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M12 20h8" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  note: '<path d="M6 3h9l4 4v14H6z" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M9 12h7M9 16h5" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  clip: '<path d="M16.5 7.5l-7.8 7.8a2 2 0 002.8 2.8l8-8a4 4 0 00-5.6-5.6l-8 8a6 6 0 008.4 8.4l6.2-6.2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"/>',
  flag: '<path d="M6 21V4h11l-2 4 2 4H6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/>',
  stamp: '<path d="M9 13V9a3 3 0 116 0v4M5 13h14v4H5zM7 21h10" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round" stroke-linecap="round"/>',
  out: '<path d="M10 4H6a2 2 0 00-2 2v12a2 2 0 002 2h4M15 8l4 4-4 4M19 12H9" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>'
};
const ic = (k, extra = '') => `<svg viewBox="0 0 24 24" ${extra}>${I[k]}</svg>`;

async function api(method, url, body) {
  const r = await fetch(url, { method, headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'fetch' }, body: body ? JSON.stringify(body) : undefined, credentials: 'same-origin' });
  let data = null; try { data = await r.json(); } catch {}
  if (r.status === 401 && !url.startsWith('/api/auth')) { ME = null; showLogin(); throw new Error('Please sign in'); }
  if (!r.ok) throw new Error((data && data.error) || 'Something went wrong');
  return data;
}
function toast(msg) { const t = document.createElement('div'); t.className = 'toast'; t.textContent = msg; document.body.append(t); setTimeout(() => t.remove(), 2400); }
const fail = e => toast(e.message || String(e));
function modal(html) {
  const ov = document.createElement('div'); ov.className = 'ov'; ov.innerHTML = `<div class="dlg" role="dialog" aria-modal="true">${html}</div>`;
  document.body.append(ov); const dlg = $('.dlg', ov);
  const close = () => { ov.remove(); document.removeEventListener('keydown', key); };
  const key = e => { if (e.key === 'Escape') close(); };
  ov.addEventListener('mousedown', e => { if (e.target === ov) close(); });
  document.addEventListener('keydown', key);
  dlg.close = close; setTimeout(() => { const f = $('input:not([type=hidden]),select,textarea', dlg); if (f && window.innerWidth > 700) f.focus(); }, 30);
  return dlg;
}
function confirmBox(title, text, okLabel = 'Delete', danger = true) {
  return new Promise(res => {
    const d = modal(`<h2>${esc(title)}</h2><p style="color:var(--mut);margin:0">${esc(text)}</p><div class="acts"><button class="btn" data-x>Cancel</button><button class="btn ${danger ? 'red' : 'pri'}" data-ok>${esc(okLabel)}</button></div>`);
    $('[data-x]', d).onclick = () => { d.close(); res(false); };
    $('[data-ok]', d).onclick = () => { d.close(); res(true); };
  });
}
const role = r => ME && (Array.isArray(r) ? r.includes(ME.role) : ME.role === r);
const isMgr = () => role(['admin', 'moderator']);

/* ================= date ranges (reports, lists) ================= */
const RANGES = [['all', 'All time'], ['today', 'Today'], ['last7', 'Last 7 days'], ['last30', 'Last 30 days'], ['thismonth', 'This month'], ['lastmonth', 'Last month'], ['thisyear', 'This year'], ['lastyear', 'Last year'], ['custom', 'Custom…']];
function rangeOf(k, from, to) {
  const t = today(), y = t.getFullYear(), m = t.getMonth();
  const r = { today: [t, t], last7: [addD(t, -6), t], last30: [addD(t, -29), t], thismonth: [new Date(y, m, 1), new Date(y, m + 1, 0)], lastmonth: [new Date(y, m - 1, 1), new Date(y, m, 0)], thisyear: [new Date(y, 0, 1), new Date(y, 11, 31)], lastyear: [new Date(y - 1, 0, 1), new Date(y - 1, 11, 31)] }[k];
  if (k === 'custom' && from && to) return [from, to];
  return r ? [ymd(r[0]), ymd(r[1])] : ['', ''];
}

/* ================= shell ================= */
const NAV = [['invoices', 'Invoices', 'inv'], ['estimates', 'Estimates', 'est'], ['clients', 'Clients', 'cli'], ['items', 'Items', 'item'], ['reports', 'Reports', 'rep', isMgr], ['team', 'Team', 'team', () => role('admin')], ['settings', 'Settings', 'set', () => role('admin')], ['activity', 'Activity log', 'act', () => role('admin')]];
function shell() {
  const app = $('#app');
  app.innerHTML = `<div class="shell"><aside class="side"><div class="brand">${S.business.logo ? `<img src="${esc(S.business.logo)}" alt="${esc(S.business.name)}">` : `<b style="font-size:20px">${esc(S.business.name)}</b>`}<span>INVOICE STUDIO</span></div>
   ${NAV.filter(n => !n[3] || n[3]()).map(n => `<a class="nav" href="#/${n[0]}" data-nav="${n[0]}">${ic(n[2])}${n[1]}</a>`).join('')}
   <div class="grow"></div><div class="me">${ME.picture ? `<img src="${esc(ME.picture)}" alt="" referrerpolicy="no-referrer">` : `<span class="av">${esc((ME.name || ME.email)[0].toUpperCase())}</span>`}<div style="flex:1;min-width:0"><b>${esc(ME.name || ME.email)}</b><small>${esc(ME.role)}</small></div><button class="btn ghost sm" id="logout" title="Sign out" aria-label="Sign out">${ic('out')}</button></div></aside>
   <div><div class="mtop">${S.business.logo ? `<img src="${esc(S.business.logo)}" alt="${esc(S.business.name)}">` : `<b>${esc(S.business.name)}</b>`}<span class="pill ${esc(ME.role)}">${esc(ME.role)}</span></div><main class="main" id="view"></main></div></div>
   <nav class="bnav">${[['invoices', 'Invoices', 'inv'], ['estimates', 'Estimates', 'est'], ['clients', 'Clients', 'cli'], ['items', 'Items', 'item'], ['more', 'More', 'more']].map(n => `<a href="#/${n[0]}" data-nav="${n[0]}">${ic(n[2])}${n[1]}</a>`).join('')}</nav>`;
  $('#logout').onclick = logout;
}
async function logout() { await api('POST', '/api/auth/logout').catch(() => {}); location.hash = ''; location.reload(); }
function setNav(k) { $$('[data-nav]').forEach(a => a.classList.toggle('on', a.dataset.nav === k)); }
const V = () => $('#view');
const topbar = (title, right = '', backTo = '') => `<div class="top">${backTo ? `<a class="back" href="${backTo}" aria-label="Back">${ic('back')}</a>` : ''}<h1>${title}</h1>${right}</div>`;

/* ================= login ================= */
function showLogin(msg) {
  const b = (CFG && CFG.business) || {};
  $('#app').innerHTML = `<div class="login"><div class="box">${b.logo ? `<img src="${esc(b.logo)}" alt="${esc(b.name || '')}">` : `<h1>${esc(b.name || 'Invoice')}</h1>`}<div class="tag">${esc((b.tagline || '').toUpperCase())}</div>
  <div class="card"><h1>Sign in</h1><p>Use the Google account your admin gave access to.</p><div class="gbtn" id="gbtn"></div>
  ${CFG && CFG.devLogin ? `<div style="margin-top:18px;text-align:left"><label class="l">Developer login (testing only)</label><div style="display:flex;gap:8px"><input class="fld" id="devmail" placeholder="email"><button class="btn pri" id="devgo">Go</button></div></div>` : ''}
  ${!CFG || (!CFG.googleClientId && !CFG.demo) ? `<div class="err">Google login is not set up yet. Add GOOGLE_CLIENT_ID on the server.</div>` : ''}
  <div class="err ${msg ? '' : 'hidden'}" id="lerr">${esc(msg || '')}</div></div></div></div>`;
  if (CFG && CFG.googleClientId) {
    const init = () => { google.accounts.id.initialize({ client_id: CFG.googleClientId, callback: onGoogle, ux_mode: 'popup' }); google.accounts.id.renderButton($('#gbtn'), { theme: 'filled_black', size: 'large', shape: 'pill', text: 'continue_with', width: 280 }); };
    if (window.google && google.accounts) init();
    else { const s = document.createElement('script'); s.src = 'https://accounts.google.com/gsi/client'; s.async = true; s.onload = init; document.head.append(s); }
  }
  if (CFG && CFG.demo) { $('#gbtn').innerHTML = `<div style="display:grid;gap:8px;width:100%">${CFG.demo.map(d => `<button class="btn ${d.role === 'admin' ? 'pri' : ''}" data-demo="${esc(d.email)}" style="width:100%">Continue as ${esc(d.label)}</button>`).join('')}</div>`; $$('[data-demo]').forEach(x => x.onclick = async () => { await api('POST', '/api/auth/dev', { email: x.dataset.demo }); boot(); }); }
  const dg = $('#devgo'); if (dg) dg.onclick = async () => { try { await api('POST', '/api/auth/dev', { email: $('#devmail').value }); boot(); } catch (e) { lerr(e.message); } };
}
const lerr = m => { const e = $('#lerr'); if (e) { e.textContent = m; e.classList.remove('hidden'); } };
async function onGoogle(r) { try { await api('POST', '/api/auth/google', { credential: r.credential }); boot(); } catch (e) { lerr(e.message); } }

/* ================= data cache ================= */
const C = { clients: null, items: null };
async function clients(force) { if (force || !C.clients) C.clients = await api('GET', '/api/clients'); return C.clients; }
async function items(force) { if (force || !C.items) C.items = await api('GET', '/api/items'); return C.items; }

/* ================= invoice list ================= */
const listState = { invoice: { status: 'all', q: '', range: 'all' }, estimate: { status: 'all', q: '', range: 'all' } };
async function viewList(kind) {
  const ls = listState[kind], word = kind === 'estimate' ? 'Estimates' : 'Invoices', base = kind === 'estimate' ? 'estimates' : 'invoices';
  V().innerHTML = topbar(word, `<a class="btn red hide-m" href="#/${base}/new">${ic('plus')}New ${kind}</a>`) + `<div id="lst"><div class="empty">Loading…</div></div><a class="fab" href="#/${base}/new" aria-label="New ${kind}">${ic('plus')}</a>`;
  const all = await api('GET', '/api/invoices?kind=' + kind);
  const draw = () => {
    const [f, t] = rangeOf(ls.range, ls.from, ls.to);
    const inR = all.filter(i => (!f || i.date >= f) && (!t || i.date <= t));
    const ql = ls.q.toLowerCase();
    const rows = inR.filter(i => (ls.status === 'all' || i.status === ls.status || (ls.status === 'unpaid' && i.status === 'partial')) && (!ql || (i.number + ' ' + (i.client.name || '') + ' ' + (i.client.phone || '')).toLowerCase().includes(ql)));
    const sum = st => inR.filter(st).reduce((a, i) => a + (kind === 'invoice' ? i.balance : i.total), 0);
    const stats = kind === 'invoice'
      ? [['Total billed', inR.reduce((a, i) => a + i.total, 0), '#111', inR.length + ' invoices'], ['Received', inR.reduce((a, i) => a + i.paid, 0), 'var(--grn)', ''], ['Unpaid', sum(i => i.status === 'unpaid' || i.status === 'partial'), 'var(--blue)', inR.filter(i => i.status === 'unpaid' || i.status === 'partial').length + ' invoices'], ['Overdue', sum(i => i.status === 'overdue'), 'var(--red)', inR.filter(i => i.status === 'overdue').length + ' invoices']]
      : [['Total quoted', inR.reduce((a, i) => a + i.total, 0), '#111', inR.length + ' estimates'], ['Open', sum(i => i.status === 'open'), 'var(--blue)', ''], ['Accepted', sum(i => i.status === 'accepted'), 'var(--grn)', ''], ['Converted', sum(i => i.status === 'converted'), 'var(--amb)', '']];
    const sts = kind === 'invoice' ? [['all', 'All'], ['unpaid', 'Unpaid'], ['overdue', 'Overdue'], ['paid', 'Paid']] : [['all', 'All'], ['open', 'Open'], ['accepted', 'Accepted'], ['converted', 'Converted'], ['declined', 'Declined']];
    $('#lst').innerHTML = `<div class="stats">${stats.map(s => `<div class="stat"><span><i class="dot" style="background:${s[2]}"></i>${s[0]}</span><b class="num">${money(s[1])}</b><small>${s[3]}</small></div>`).join('')}</div>
     <div style="display:flex;gap:10px;flex-wrap:wrap;margin-bottom:10px"><div class="search">${ic('search')}<input class="fld" id="q" placeholder="Search number, client or phone" value="${esc(ls.q)}"></div>
     <select class="fld" id="rg" style="width:auto">${RANGES.map(r => `<option value="${r[0]}" ${ls.range === r[0] ? 'selected' : ''}>${r[1]}</option>`).join('')}</select></div>
     <div class="chips" style="margin-bottom:12px">${sts.map(s => `<button class="chip ${ls.status === s[0] ? 'on' : ''}" data-st="${s[0]}">${s[1]}</button>`).join('')}</div>
     <div class="list">${rows.length ? rows.map(i => `<a class="row" href="#/${base}/${i.id}"><span class="t"><b>${esc(i.client.name || 'No client')}</b><span>${esc(i.number)} · ${fdate(i.date)}${i.created_by_name ? ' · by ' + esc(i.created_by_name) : ''}</span></span><span class="r"><b class="num">${money(i.total)}</b><span class="pill ${i.status}">${i.status}</span></span></a>`).join('')
      : `<div class="empty"><b>No ${word.toLowerCase()} here</b>${all.length ? 'Try another filter or period.' : `Tap “New ${kind}” to create your first one.`}</div>`}</div>`;
    const qi = $('#q'); qi.oninput = () => { ls.q = qi.value; const pos = qi.selectionStart; draw(); const n = $('#q'); n.focus(); n.setSelectionRange(pos, pos); };
    $('#rg').onchange = async e => { if (e.target.value === 'custom') { const r = await pickRange(ls.from, ls.to); if (!r) return draw(); ls.from = r[0]; ls.to = r[1]; } ls.range = e.target.value; draw(); };
    $$('[data-st]').forEach(b => b.onclick = () => { ls.status = b.dataset.st; draw(); });
  };
  draw();
}
function pickRange(f, t) {
  return new Promise(res => {
    const d = modal(`<h2>Custom period</h2><div class="g2"><div><label class="l">From</label><input type="date" class="fld" id="rf" value="${esc(f || ymd(addD(today(), -30)))}"></div><div><label class="l">To</label><input type="date" class="fld" id="rt" value="${esc(t || ymd(today()))}"></div></div><div class="acts"><button class="btn" data-x>Cancel</button><button class="btn pri" data-ok>Apply</button></div>`);
    $('[data-x]', d).onclick = () => { d.close(); res(null); };
    $('[data-ok]', d).onclick = () => { const a = $('#rf', d).value, b = $('#rt', d).value; d.close(); res(a && b ? (a <= b ? [a, b] : [b, a]) : null); };
  });
}

/* ================= invoice paper (templates) ================= */
const TEMPLATES = [['classic', 'Classic'], ['bold', 'Bold'], ['minimal', 'Minimal'], ['ivory', 'Signature']];
const PAPER_CSS = `
.paper{--ac:#A60002;padding:56px 60px 70px}
.paper .hd{display:flex;justify-content:space-between;gap:24px;align-items:flex-start}
.paper .biz{display:flex;gap:22px;align-items:flex-start}
.paper .biz img{max-height:46px;max-width:200px;margin-top:4px}
.paper .biz b{display:block;font-size:17px;color:#111}
.paper .biz div{color:#444;font-size:12.5px;line-height:1.6}
.paper .ttl{font:900 52px/0.9 Inter,Arial,sans-serif;letter-spacing:-.02em;color:#111;text-align:right}
.paper hr{border:0;border-top:1px solid #ddd;margin:26px 0}
.paper .mid{display:grid;grid-template-columns:1.25fr 1fr;gap:30px}
.paper .lb{font-weight:800;font-size:13px;color:#111;text-transform:uppercase;letter-spacing:.02em}
.paper .bill b{display:block;font-size:15px;margin:2px 0}
.paper .bill div{color:#444;font-size:12.5px;line-height:1.6}
.paper .meta{display:grid;grid-template-columns:auto 1fr;gap:4px 12px;align-self:start}
.paper .meta span{font-weight:800;font-size:13px;text-transform:uppercase}
.paper .meta em{font-style:normal;text-align:right;color:#333}
.paper table{width:100%;border-collapse:collapse;margin-top:28px;font-size:13px}
.paper th{background:var(--ac);color:#fff;text-align:left;padding:10px 12px;font-weight:700}
.paper td{padding:10px 12px;border:1px solid color-mix(in srgb,var(--ac) 22%,#fff);vertical-align:top}
.paper tbody tr:nth-child(even) td{background:color-mix(in srgb,var(--ac) 7%,#fff)}
.paper td small{display:block;color:#777;font-size:11.5px}
.paper .n{text-align:right;white-space:nowrap}.paper .c{text-align:center}
.paper .low{display:grid;grid-template-columns:1fr 300px;gap:30px;margin-top:18px}
.paper .tots .tr{display:flex;justify-content:space-between;padding:7px 10px;border-bottom:1px solid color-mix(in srgb,var(--ac) 12%,#fff)}
.paper .tots .tr b{font-weight:600}
.paper .due{display:flex;justify-content:space-between;background:var(--ac);color:#fff;padding:11px 12px;font-weight:800;font-size:15px;margin-top:12px}
.paper .info{font-size:12px;color:#444;line-height:1.6}.paper .info .lb{margin:0 0 3px}.paper .info+.info{margin-top:16px}
.paper .sig{margin-top:44px;text-align:right}.paper .sig img{max-height:56px;max-width:200px}.paper .sig div{border-top:1px solid #999;display:inline-block;padding-top:4px;min-width:180px;text-align:center;font-size:12px;color:#444}
.paper .foot{position:absolute;left:60px;right:60px;bottom:26px;display:flex;justify-content:space-between;font-size:10.5px;color:#888;letter-spacing:.06em}
.paper .stamp{position:absolute;left:96px;bottom:120px;width:190px;height:190px;transform:rotate(-14deg);opacity:.85;mix-blend-mode:multiply;pointer-events:none}
/* bold */
.paper.bold{padding-top:0}
.paper.bold .band{margin:0 -60px 34px;padding:36px 60px;background:#111;color:#fff;display:flex;justify-content:space-between;align-items:center;gap:20px;border-bottom:6px solid var(--ac)}
.paper.bold .band .chipl{background:#fff;border-radius:10px;padding:10px 14px;display:inline-block}
.paper.bold .band img{max-height:40px;max-width:180px;display:block}
.paper.bold .band .bi{font-size:12px;line-height:1.6;color:#ddd;margin-left:20px}
.paper.bold .band .bi b{color:#fff;font-size:15px;display:block}
.paper.bold .ttl{color:#fff;font-size:46px}
.paper.bold th{background:#111}.paper.bold .due{background:#111;border-left:6px solid var(--ac)}
/* minimal */
.paper.minimal .ttl{font-weight:300;font-size:40px;letter-spacing:.18em}
.paper.minimal th{background:none;color:#111;border-bottom:2px solid #111;padding-left:0}
.paper.minimal td{border:0;border-bottom:1px solid #e6e6e6;padding-left:0}
.paper.minimal tbody tr:nth-child(even) td{background:none}
.paper.minimal .due{background:none;color:#111;border-top:2px solid #111;padding:12px 0}
.paper.minimal .tots .tr{padding:7px 0;border-color:#eee}
/* ivory / signature */
.paper.ivory{background:#fff;padding-top:0}
.paper.ivory .band{margin:0 -60px 30px;padding:40px 60px 30px;background:#F5F1EA;display:flex;justify-content:space-between;align-items:flex-end;gap:20px}
.paper.ivory .ttl{color:var(--ac);font-size:44px;letter-spacing:.06em}
.paper.ivory th{background:#111}
.paper.ivory td{border-color:#ece6dc}.paper.ivory tbody tr:nth-child(even) td{background:#FAF8F4}
.paper.ivory .foot{justify-content:center;color:var(--ac);font-weight:700;letter-spacing:.32em}
`;
function paperHTML(inv) {
  const B = S.business, IV = S.invoice, tpl = inv.template || IV.template || 'classic', est = inv.kind === 'estimate';
  const m = n => money(n);
  const lines = inv.lines || [];
  const cl = inv.client || {};
  const biz = `<div class="biz">${B.logo && tpl !== 'bold' ? `<img src="${esc(B.logo)}" alt="">` : ''}<div><b>${esc(B.name)}</b>${nl(B.address)}${B.phone ? '<br>' + esc(B.phone) : ''}${B.email ? '<br>' + esc(B.email) : ''}${B.website ? '<br>' + esc(B.website) : ''}</div></div>`;
  const title = est ? 'ESTIMATE' : 'INVOICE';
  let head;
  if (tpl === 'bold') head = `<div class="band"><div style="display:flex;align-items:center">${B.logo ? `<span class="chipl"><img src="${esc(B.logo)}" alt=""></span>` : ''}<div class="bi"><b>${esc(B.name)}</b>${nl(B.address)}${B.phone ? '<br>' + esc(B.phone) : ''}${B.email ? ' · ' + esc(B.email) : ''}</div></div><div class="ttl">${title}</div></div>`;
  else if (tpl === 'ivory') head = `<div class="band">${biz}<div class="ttl">${title}</div></div>`;
  else head = `<div class="hd">${biz}<div class="ttl">${title}</div></div><hr>`;
  const dueLabel = est ? 'Valid until' : 'Due date';
  const dueVal = !est && inv.terms === 'receipt' ? 'On receipt' : fdate(inv.due_date);
  const rows = lines.map(l => `<tr><td>${esc(l.name)}${l.desc ? `<small>${esc(l.desc)}</small>` : ''}</td><td class="c">${esc(l.qty)}${l.unit ? ' ' + esc(l.unit) : ''}</td><td class="n">${m(l.price)}</td><td class="n">${m(l.qty * l.price)}</td></tr>`).join('');
  const tr = (a, b) => `<div class="tr"><b>${a}</b><span>${b}</span></div>`;
  const tots = tr('Subtotal', m(inv.subtotal)) + (inv.discount ? tr('Discount' + (inv.discount_type === 'percent' ? ` (${inv.discount_value}%)` : ''), '-' + m(inv.discount)) : '') + (inv.tax ? tr(`Tax (${inv.tax_rate}%)`, m(inv.tax)) : '') + (inv.shipping ? tr('Delivery charge', m(inv.shipping)) : '') + tr('Total', m(inv.total)) + (!est ? tr('Paid', m(inv.paid || 0)) : '');
  const due = est ? `<div class="due"><span>ESTIMATE TOTAL</span><span>${m(inv.total)}</span></div>` : `<div class="due"><span>BALANCE DUE</span><span>${m(inv.balance ?? inv.total)}</span></div>`;
  const payInfo = inv.payment_info != null ? inv.payment_info : IV.paymentInfo;
  const left = (payInfo && !est ? `<div class="info"><div class="lb">Payment method</div>${nl(payInfo)}</div>` : '') + (inv.notes ? `<div class="info"><div class="lb">Terms &amp; notes</div>${nl(inv.notes)}</div>` : '');
  const sig = inv.show_signature !== 0 && (IV.signature || IV.signName) ? `<div class="sig">${IV.signature ? `<img src="${esc(IV.signature)}" alt=""><br>` : ''}<div>${esc(IV.signName || 'Authorised signature')}</div></div>` : '';
  const foot = tpl === 'ivory' ? `<div class="foot">${esc((B.tagline || '').toUpperCase())}</div>` : `<div class="foot"><span>${esc(B.name)}${B.tagline ? ' · ' + esc(B.tagline) : ''}</span><span>${esc(inv.number)}</span></div>`;
  return `<div class="paper ${esc(tpl)}" style="--ac:${esc(IV.accent || '#A60002')}">${head}
   <div class="mid"><div class="bill"><div class="lb">Bill to</div><b>${esc(cl.name || '—')}</b><div>${nl(cl.address)}${cl.phone ? '<br>' + esc(cl.phone) : ''}${cl.email ? '<br>' + esc(cl.email) : ''}</div></div>
   <div class="meta"><span>${est ? 'Estimate #' : 'Invoice #'}</span><em>${esc(inv.number)}</em><span>Date</span><em>${fdate(inv.date)}</em><span>${dueLabel}</span><em>${dueVal}</em></div></div>
   <table><thead><tr><th>Description</th><th class="c" style="width:70px">Qty</th><th class="n" style="width:130px">Price</th><th class="n" style="width:140px">Amount</th></tr></thead><tbody>${rows || '<tr><td colspan="4" style="color:#999">No items</td></tr>'}</tbody></table>
   <div class="low"><div>${left}</div><div class="tots">${tots}${due}${sig}</div></div>
   ${!est && inv.status === 'paid' && inv.show_stamp !== 0 ? stampSVG(B.name, (inv.payments && inv.payments.length ? inv.payments[inv.payments.length - 1].date : '') || inv.date) : ''}${foot}</div>`;
}
function stampSVG(name, date) {
  const top = String(name || '').toUpperCase().slice(0, 22);
  return `<svg class="stamp" viewBox="0 0 200 200" aria-label="Paid"><defs><path id="stT" d="M32.4,82 A70,70 0 0,1 167.6,82"/><path id="stB" d="M30.7,124 A73,73 0 0,0 169.3,124"/><filter id="rough"><feTurbulence type="fractalNoise" baseFrequency=".9" numOctaves="2" seed="3"/><feDisplacementMap in="SourceGraphic" scale="2.2"/></filter></defs>
   <g filter="url(#rough)" fill="none" stroke="#17804F"><circle cx="100" cy="100" r="93" stroke-width="5"/><circle cx="100" cy="100" r="84" stroke-width="1.6"/><circle cx="100" cy="100" r="56" stroke-width="1.6"/>
   <g fill="#17804F" stroke="none" font-family="Inter,Arial,sans-serif" font-weight="800" letter-spacing="1.5">
    <text font-size="14"><textPath href="#stT" startOffset="50%" text-anchor="middle">★ ${esc(top)} ★</textPath></text>
    <text font-size="11.5"><textPath href="#stB" startOffset="50%" text-anchor="middle">PAYMENT RECEIVED</textPath></text></g>
   <rect x="12" y="78" width="176" height="44" rx="5" fill="#fff" stroke-width="4.5"/><text x="100" y="112" text-anchor="middle" fill="#17804F" stroke="none" font-family="Inter,Arial,sans-serif" font-weight="900" font-size="36" letter-spacing="9">PAID</text>
   <text x="100" y="139" text-anchor="middle" fill="#17804F" stroke="none" font-family="Inter,Arial,sans-serif" font-weight="700" font-size="11" letter-spacing="1">${esc(fdate(date))}</text></g></svg>`;
}
function ensurePaperCSS() { if (!$('#papercss')) { const s = document.createElement('style'); s.id = 'papercss'; s.textContent = PAPER_CSS; document.head.append(s); } }
function mountPaper(host, inv) {
  ensurePaperCSS();
  host.innerHTML = `<div class="paperwrap"><div class="paperscale">${paperHTML(inv)}</div></div>`;
  const wrap = $('.paperwrap', host), sc = $('.paperscale', host), fit = () => { const w = wrap.clientWidth - 32, k = Math.min(1, w / 794); sc.style.transform = `scale(${k})`; sc.style.height = (1123 * k) + 'px'; sc.style.width = (794 * k) + 'px'; };
  fit(); new ResizeObserver(fit).observe(wrap);
}
function printInv(inv) {
  ensurePaperCSS();
  let r = $('#printroot'); if (!r) { r = document.createElement('div'); r.id = 'printroot'; document.body.append(r); }
  r.innerHTML = paperHTML(inv);
  const t = document.title; document.title = `${inv.number} - ${inv.client.name || ''}`.trim();
  const imgs = $$('img', r).filter(i => !i.complete);
  Promise.all(imgs.map(i => new Promise(ok => { i.onload = i.onerror = ok; }))).then(() => { window.print(); document.title = t; });
}

/* ================= invoice view ================= */
async function viewInvoice(kind, id) {
  const base = kind === 'estimate' ? 'estimates' : 'invoices';
  V().innerHTML = '<div class="empty">Loading…</div>';
  const inv = await api('GET', '/api/invoices/' + id);
  const canEdit = role(['admin', 'moderator']) || inv.created_by === ME.id;
  const phone = (inv.client.phone || '').replace(/\D/g, '').replace(/^0/, '880');
  const waText = encodeURIComponent(`${S.business.name}\n${kind === 'estimate' ? 'Estimate' : 'Invoice'} ${inv.number}\nDate: ${fdate(inv.date)}\nTotal: ${money(inv.total)}${kind === 'invoice' ? `\nPaid: ${money(inv.paid)}\nBalance due: ${money(inv.balance)}` : ''}\n\nThank you!`);
  V().innerHTML = topbar(`${esc(inv.number)} <span class="pill ${inv.status}" style="font-size:13px;vertical-align:middle">${inv.status}</span>`, '', '#/' + base) + `
  <div class="edit"><div id="paper"></div><div>
   <div class="card"><div style="display:grid;grid-template-columns:1fr 1fr;gap:8px">
     <button class="btn pri" id="pr">${ic('print')}Print / PDF</button>${canEdit ? `<a class="btn" href="#/${base}/${inv.id}/edit">${ic('edit')}Edit</a>` : '<span></span>'}
     <a class="btn" target="_blank" rel="noopener" href="https://wa.me/${phone.length >= 12 ? phone : ''}?text=${waText}">${ic('wa')}WhatsApp</a><button class="btn" id="dup">Duplicate</button>
     ${kind === 'estimate' && inv.status !== 'converted' ? '<button class="btn red" id="conv" style="grid-column:1/-1">Convert to invoice</button>' : ''}
   </div>
   <label class="l">Template</label><div class="seg" style="display:grid;grid-template-columns:repeat(4,1fr)">${TEMPLATES.map(t => `<button data-tpl="${t[0]}" class="${(inv.template || S.invoice.template) === t[0] ? 'on' : ''}">${t[1]}</button>`).join('')}</div>
   </div>
   <div class="card"><h3>${esc(inv.client.name || 'No client')}</h3><div class="kv"><span>Total</span><b class="num">${money(inv.total)}</b>${kind === 'invoice' ? `<span>Paid</span><b class="num" style="color:var(--grn)">${money(inv.paid)}</b><span>Balance</span><b class="num" style="color:${inv.balance > 0 ? 'var(--red)' : 'var(--grn)'}">${money(inv.balance)}</b>` : ''}<span>Created by</span><span style="color:var(--ink)">${esc(inv.created_by_name || '—')}</span></div></div>
   ${kind === 'invoice' ? `<div class="card"><div style="display:flex;justify-content:space-between;align-items:center"><h3 style="margin:0">Payments</h3>${inv.balance > 0 ? '<button class="btn sm pri" id="pay">+ Record payment</button>' : ''}</div>
     ${inv.payments.length ? inv.payments.map(p => `<div class="line"><span class="t"><b class="num">${money(p.amount)}</b><span>${fdate(p.date)}${p.method ? ' · ' + esc(p.method) : ''}${p.by_name || p.by_email ? ' · ' + esc(p.by_name || p.by_email) : ''}${p.note ? ' · ' + esc(p.note) : ''}</span></span>${isMgr() ? `<button class="btn ghost sm danger" data-delpay="${p.id}">Remove</button>` : ''}</div>`).join('') : '<p style="color:var(--mut);margin:8px 0 0;font-size:14px">No payments yet.</p>'}</div>`
     : `<div class="card"><h3>Estimate status</h3><div class="seg" style="display:grid;grid-template-columns:repeat(3,1fr)">${['open', 'accepted', 'declined'].map(s => `<button data-es="${s}" class="${inv.status === s ? 'on' : ''}" ${inv.status === 'converted' ? 'disabled' : ''} style="text-transform:capitalize">${s}</button>`).join('')}</div>${inv.converted_to ? `<p style="margin:10px 0 0"><a href="#/invoices/${inv.converted_to}">Open the invoice →</a></p>` : ''}</div>`}
   ${inv.attachments && inv.attachments.length ? `<div class="card"><h3>Attachments</h3>${inv.attachments.map(a => `<a class="line" href="/api/attachments/${a.id}" target="_blank" rel="noopener" style="text-decoration:none">${ic('clip', 'style="width:18px;height:18px;flex:none"')}<span class="t"><b>${esc(a.name)}</b><span>${Math.round(a.size / 1024)} KB</span></span><span style="color:var(--mut)">Open ›</span></a>`).join('')}</div>` : ''}
   ${isMgr() ? `<button class="btn ghost danger" id="del" style="width:100%;margin-top:12px">Delete ${kind}</button>` : ''}
  </div></div>`;
  mountPaper($('#paper'), inv);
  $('#pr').onclick = () => printInv(inv);
  $('#dup').onclick = async () => { try { const n = await api('POST', `/api/invoices/${inv.id}/duplicate`); toast('Copied as ' + n.number); location.hash = `#/${base}/${n.id}/edit`; } catch (e) { fail(e); } };
  $$('[data-tpl]').forEach(b => b.onclick = async () => {
    if (!canEdit) { inv.template = b.dataset.tpl; mountPaper($('#paper'), inv); $$('[data-tpl]').forEach(x => x.classList.toggle('on', x === b)); return; }
    try { const n = await api('PUT', '/api/invoices/' + inv.id, { ...inv, template: b.dataset.tpl }); Object.assign(inv, n); mountPaper($('#paper'), inv); $$('[data-tpl]').forEach(x => x.classList.toggle('on', x === b)); } catch (e) { fail(e); }
  });
  const cv = $('#conv'); if (cv) cv.onclick = async () => { try { const n = await api('POST', `/api/invoices/${inv.id}/convert`); toast('Invoice ' + n.number + ' created'); location.hash = '#/invoices/' + n.id; } catch (e) { fail(e); } };
  $$('[data-es]').forEach(b => b.onclick = async () => { try { await api('POST', `/api/invoices/${inv.id}/estimate-status`, { status: b.dataset.es }); viewInvoice(kind, id); } catch (e) { fail(e); } });
  const pay = $('#pay'); if (pay) pay.onclick = () => paymentDialog(inv, () => viewInvoice(kind, id));
  $$('[data-delpay]').forEach(b => b.onclick = async () => { if (await confirmBox('Remove payment?', 'The balance due will go back up.', 'Remove')) { try { await api('DELETE', '/api/payments/' + b.dataset.delpay); viewInvoice(kind, id); } catch (e) { fail(e); } } });
  const del = $('#del'); if (del) del.onclick = async () => { if (await confirmBox(`Delete ${inv.number}?`, 'This cannot be undone.')) { try { await api('DELETE', '/api/invoices/' + inv.id); toast('Deleted'); location.hash = '#/' + base; } catch (e) { fail(e); } } };
}
const METHODS = ['Cash', 'bKash', 'Nagad', 'Rocket', 'Bank transfer', 'Card', 'Cheque', 'Cash on delivery'];
function paymentDialog(inv, done) {
  const d = modal(`<h2>Record payment</h2><p style="color:var(--mut);margin:0">${esc(inv.number)} · balance ${money(inv.balance)}</p>
   <label class="l">Amount</label><input class="fld" id="pa" inputmode="decimal" value="${inv.balance}">
   <div class="g2"><div><label class="l">Date</label><input type="date" class="fld" id="pd" value="${ymd(today())}"></div><div><label class="l">Method</label><select class="fld" id="pm">${METHODS.map(m => `<option>${m}</option>`).join('')}</select></div></div>
   <label class="l">Note (optional)</label><input class="fld" id="pn" placeholder="e.g. TrxID">
   <div class="acts"><button class="btn" data-x>Cancel</button><button class="btn pri" data-ok>Save payment</button></div>`);
  $('[data-x]', d).onclick = d.close;
  $('[data-ok]', d).onclick = async () => { try { await api('POST', `/api/invoices/${inv.id}/payments`, { amount: +$('#pa', d).value.replace(/,/g, ''), date: $('#pd', d).value, method: $('#pm', d).value, note: $('#pn', d).value }); d.close(); toast('Payment saved'); done(); } catch (e) { fail(e); } };
}

/* ================= invoice editor ================= */
const TERMS = [['receipt', 'Due on receipt', 0], ['7', 'Net 7 days', 7], ['15', 'Net 15 days', 15], ['30', 'Net 30 days', 30], ['45', 'Net 45 days', 45], ['custom', 'Pick a date', null]];
const UNITS = ['', 'pcs', 'pair', 'set', 'box', 'dozen', 'carton', 'kg', 'meter'];
const sw = (id, on, label) => `<button class="tg ${on ? 'on' : ''}" id="${id}" role="switch" aria-checked="${on ? 'true' : 'false'}" aria-label="${esc(label)}"><i></i></button>`;
const srow = (id, icon, label, right, sub = '') => `<button class="srow" id="${id}">${ic(icon)}<span class="t"><b>${label}</b>${sub ? `<span>${sub}</span>` : ''}</span><span class="v">${right}</span><span class="chev">›</span></button>`;
function textDialog(title, value, ph, cb) {
  const d = modal(`<h2>${esc(title)}</h2><textarea class="fld" id="tx" style="min-height:150px;margin-top:10px" placeholder="${esc(ph)}">${esc(value)}</textarea><div class="acts"><button class="btn" data-x>Cancel</button><button class="btn pri" data-ok>Done</button></div>`);
  $('[data-x]', d).onclick = d.close; $('[data-ok]', d).onclick = () => { cb($('#tx', d).value); d.close(); };
}
const readFile = f => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = no; r.readAsDataURL(f); });
async function viewEditor(kind, id, presetClient) {
  const base = kind === 'estimate' ? 'estimates' : 'invoices', word = kind === 'estimate' ? 'Estimate' : 'Invoice', isInv = kind === 'invoice';
  V().innerHTML = '<div class="empty">Loading…</div>';
  const [cls, its] = await Promise.all([clients(), items()]);
  let E;
  if (id) { const x = await api('GET', '/api/invoices/' + id); E = { ...x, newAtt: [], delAtt: [], mark: '', mark_method: 'Cash' }; if (E.payment_info == null) E.payment_info = S.invoice.paymentInfo || ''; }
  else {
    const { number } = await api('GET', '/api/invoices/next-number?kind=' + kind), t = ymd(today());
    E = { kind, number, date: t, terms: kind === 'estimate' ? '15' : (S.invoice.terms || 'receipt'), due_date: t, client_id: null, client: {}, lines: [], discount_type: 'flat', discount_value: 0, tax_rate: +S.invoice.taxRate || 0, shipping: 0,
      notes: S.invoice.notes || '', template: S.invoice.template, paid_now: 0, paid_method: 'Cash', payment_info: S.invoice.paymentInfo || '', show_stamp: 1, show_signature: 1, attachments: [], payments: [], newAtt: [], delAtt: [], mark: '', mark_method: 'Cash' };
  }
  if (!id && presetClient) { const c = cls.find(x => x.id === +presetClient); if (c) { E.client_id = c.id; E.client = { name: c.name, phone: c.phone, email: c.email, address: c.address }; } }
  const setDue = () => { const t = TERMS.find(x => x[0] === E.terms); if (t && t[2] != null) E.due_date = ymd(addD(pd(E.date), t[2])); };
  if (!id) setDue();
  const totals = () => {
    const sub = round2(E.lines.reduce((a, l) => a + (+l.qty || 0) * (+l.price || 0), 0));
    const dv = Math.max(0, +E.discount_value || 0), disc = round2(E.discount_type === 'percent' ? sub * Math.min(dv, 100) / 100 : Math.min(dv, sub));
    const tax = round2((sub - disc) * (+E.tax_rate || 0) / 100), ship = Math.max(0, +E.shipping || 0), total = round2(sub - disc + tax + ship);
    let paid = id ? (+E.paid || 0) : (+E.paid_now || 0);
    if (E.mark === 'paid') paid = Math.max(paid, total); if (E.mark === 'unpaid') paid = 0;
    return { sub, disc, tax, ship, total, paid: round2(paid), due: round2(total - paid) };
  };
  const preview = () => { const T = totals(); return { ...E, subtotal: T.sub, discount: T.disc, tax: T.tax, shipping: T.ship, total: T.total, paid: T.paid, balance: T.due, status: T.due <= 0 && T.total > 0 ? 'paid' : 'unpaid' }; };
  const draw = () => {
    const T = totals(), attCount = E.attachments.filter(a => !E.delAtt.includes(a.id)).length + E.newAtt.length;
    const markLabel = E.mark === 'paid' ? 'Paid' : E.mark === 'unpaid' ? 'Unpaid' : (T.due <= 0 && T.total > 0 ? 'Paid' : T.paid > 0 ? 'Partly paid' : 'Unpaid');
    const firstLine = s => esc(String(s || '').split('\n')[0].slice(0, 40)) || '<span style="color:var(--mut)">None</span>';
    V().innerHTML = topbar(id ? `Edit ${esc(E.number)}` : `New ${kind}`, '', id ? `#/${base}/${id}` : '#/' + base) + `
    <div class="edit"><div>
     <div class="card"><div class="g3"><div><label class="l" style="margin-top:0">${word} #</label><input class="fld" id="enum" value="${esc(E.number)}"></div>
      <div><label class="l" style="margin-top:0">Date</label><input type="date" class="fld" id="edate" value="${esc(E.date)}"></div>
      <div><label class="l" style="margin-top:0">${isInv ? 'Payment terms' : 'Valid for'}</label><select class="fld" id="eterms">${TERMS.map(t => `<option value="${t[0]}" ${E.terms === t[0] ? 'selected' : ''}>${t[1]}</option>`).join('')}</select></div></div>
      <div class="${E.terms === 'custom' ? '' : 'hidden'}"><label class="l">${isInv ? 'Due date' : 'Valid until'}</label><input type="date" class="fld" id="edue" value="${esc(E.due_date)}"></div></div>
     <div class="card"><button class="pick" id="eclient"><span class="ic" style="background:#FFF1E6;color:#c2620f">${ic('cli')}</span><span class="t"><span>Bill to</span><b>${esc(E.client.name || 'Choose client')}</b>${E.client.phone ? `<span>${esc(E.client.phone)}</span>` : ''}</span><span style="color:var(--mut)">›</span></button></div>
     <div class="card"><div style="display:flex;align-items:center;justify-content:space-between"><h3 style="margin:0">Items</h3><button class="btn sm pri" id="eadd">${ic('plus')}Add item</button></div>
      <div>${E.lines.length ? E.lines.map((l, i) => `<button class="line" data-line="${i}"><span class="t"><b>${esc(l.name)}</b><span class="num">${esc(l.qty)}${l.unit ? ' ' + esc(l.unit) : ''} × ${money(l.price)}${l.desc ? ' · ' + esc(l.desc) : ''}</span></span><b class="num">${money((+l.qty || 0) * (+l.price || 0))}</b></button>`).join('') : '<p style="color:var(--mut);margin:12px 0 0">No items yet. Tap “Add item”.</p>'}</div>
      <div class="tot" style="border-top:1px solid var(--line);margin-top:10px;padding-top:12px"><b>Subtotal</b><b class="num">${money(T.sub)}</b></div></div>
     <div class="card"><h3>Adjustments</h3><div class="g3">
      <div><label class="l" style="margin-top:0">Discount</label><div style="display:flex;gap:6px"><input class="fld" id="edv" inputmode="decimal" value="${E.discount_value || ''}" placeholder="0"><select class="fld" id="edt" style="width:78px"><option value="flat" ${E.discount_type !== 'percent' ? 'selected' : ''}>${esc(cur())}</option><option value="percent" ${E.discount_type === 'percent' ? 'selected' : ''}>%</option></select></div></div>
      <div><label class="l" style="margin-top:0">Delivery charge</label><input class="fld" id="esh" inputmode="decimal" value="${E.shipping || ''}" placeholder="0"></div>
      <div><label class="l" style="margin-top:0">Tax / VAT %</label><input class="fld" id="etx" inputmode="decimal" value="${E.tax_rate || ''}" placeholder="0"></div></div>
      <div class="tot big"><span>Total</span><span class="num">${money(T.total)}</span></div></div>
     ${isInv ? `<div class="card sgroup">${srow('epay', 'bill', 'Payments', `<span class="num">${money(T.paid)}</span>`, id ? `${(E.payments || []).length} recorded` : (E.paid_now ? esc(E.paid_method) : 'Tap to add payment received'))}
       <div class="srow static"><span class="t"><b style="font-size:17px">Balance Due</b></span><span class="v num" style="font-weight:800;font-size:18px;color:${T.due > 0 ? 'var(--red)' : 'var(--grn)'}">${money(T.due)}</span></div></div>` : ''}
     <div class="card sgroup">
       ${isInv ? srow('epm', 'card', 'Payment Method', firstLine(E.payment_info)) : ''}
       <div class="srow static">${ic('sign')}<span class="t"><b>Signature</b><span>${S.invoice.signature ? 'Show your signature on this ' + kind : S.invoice.signName ? 'Shows “' + esc(S.invoice.signName) + '”' : 'Add a signature in Settings'}</span></span>${sw('esig', E.show_signature !== 0, 'Show signature')}</div>
       ${srow('enote', 'note', 'Terms or Notes', firstLine(E.notes))}
     </div>
     <div class="card sgroup">${srow('eatt', 'clip', 'Attachments', attCount ? attCount + ' file' + (attCount > 1 ? 's' : '') : '')}</div>
     ${isInv ? `<div class="card sgroup">${srow('emark', 'flag', 'Mark as', `<span class="pill ${markLabel === 'Paid' ? 'paid' : markLabel === 'Partly paid' ? 'partial' : 'unpaid'}">${markLabel}</span>`, E.mark ? 'Applies when you save' : '')}
       <div class="srow static">${ic('stamp')}<span class="t"><b>Show ‘PAID’ stamp on invoice</b><span>Appears when the invoice is fully paid</span></span>${sw('estamp', E.show_stamp !== 0, 'Show PAID stamp')}</div></div>` : ''}
    </div><div style="position:sticky;top:20px">
     <div class="card"><h3>Summary</h3>
      <div class="tot"><span>Subtotal</span><span class="num">${money(T.sub)}</span></div>${T.disc ? `<div class="tot"><span>Discount</span><span class="num">-${money(T.disc)}</span></div>` : ''}${T.tax ? `<div class="tot"><span>Tax (${E.tax_rate}%)</span><span class="num">${money(T.tax)}</span></div>` : ''}${T.ship ? `<div class="tot"><span>Delivery</span><span class="num">${money(T.ship)}</span></div>` : ''}
      <div class="tot big"><span>Total</span><span class="num">${money(T.total)}</span></div>
      ${isInv ? `<div class="tot"><span>Paid</span><span class="num" style="color:var(--grn)">${money(T.paid)}</span></div><div class="tot" style="font-weight:700"><span>Balance due</span><span class="num">${money(T.due)}</span></div>` : ''}
      <label class="l">Template</label><div class="tpls">${TEMPLATES.map(t => `<button class="tpl ${E.template === t[0] ? 'on' : ''}" data-tpl="${t[0]}"><i style="${tplThumb(t[0])}"></i>${t[1]}</button>`).join('')}</div></div>
     <div class="bar"><button class="btn" id="eprev">Preview</button><button class="btn pri" id="esave">Save</button></div>
    </div></div>`;
    const bind = (sel, key, fn = v => v) => { const el = $(sel); if (el) el.onchange = () => { E[key] = fn(el.value); draw(); }; };
    const num = v => +String(v).replace(/,/g, '') || 0;
    bind('#enum', 'number'); bind('#edue', 'due_date');
    $('#edate').onchange = e => { E.date = e.target.value || ymd(today()); setDue(); draw(); };
    $('#eterms').onchange = e => { E.terms = e.target.value; setDue(); draw(); };
    bind('#edv', 'discount_value', num); bind('#edt', 'discount_type'); bind('#esh', 'shipping', num); bind('#etx', 'tax_rate', num);
    $('#eclient').onclick = () => pickClient(cls, c => { E.client_id = c.id; E.client = { name: c.name, phone: c.phone, email: c.email, address: c.address }; draw(); });
    $('#eadd').onclick = () => lineDialog(its, null, l => { E.lines.push(l); draw(); });
    $$('[data-line]').forEach(b => b.onclick = () => { const i = +b.dataset.line; lineDialog(its, E.lines[i], l => { if (l) E.lines[i] = l; else E.lines.splice(i, 1); draw(); }); });
    $$('[data-tpl]').forEach(b => b.onclick = () => { E.template = b.dataset.tpl; draw(); });
    $('#esig').onclick = () => { E.show_signature = E.show_signature === 0 ? 1 : 0; draw(); };
    const st = $('#estamp'); if (st) st.onclick = () => { E.show_stamp = E.show_stamp === 0 ? 1 : 0; draw(); };
    $('#enote').onclick = () => textDialog('Terms or Notes', E.notes, 'e.g. 15-day replacement guarantee. Goods once sold…', v => { E.notes = v; draw(); });
    const pm = $('#epm'); if (pm) pm.onclick = () => textDialog('Payment Method', E.payment_info, 'bKash Merchant: 01XXXXXXXXX\nNagad: 01XXXXXXXXX\nBank: … A/C …', v => { E.payment_info = v; draw(); });
    const pay = $('#epay'); if (pay) pay.onclick = () => id ? paymentsDialog() : newPaymentDialog();
    $('#eatt').onclick = attachDialog;
    const mk = $('#emark'); if (mk) mk.onclick = markDialog;
    $('#eprev').onclick = () => { const d = modal(`<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px"><h2 style="margin:0">Preview</h2><button class="btn sm" data-x>Close</button></div><div id="pvp"></div>`); d.style.width = 'min(860px,100%)'; $('[data-x]', d).onclick = d.close; mountPaper($('#pvp', d), preview()); };
    $('#esave').onclick = save;
  };
  function newPaymentDialog() {
    const T = totals();
    const d = modal(`<h2>Payment received</h2><p style="color:var(--mut);margin:0">Total ${money(T.total)}</p><label class="l">Amount</label><div style="display:flex;gap:8px"><input class="fld" id="pa" inputmode="decimal" value="${E.paid_now || ''}" placeholder="0"><button class="btn sm" id="full" style="height:46px">Full</button></div>
     <label class="l">Method</label><select class="fld" id="pm">${METHODS.map(m => `<option ${E.paid_method === m ? 'selected' : ''}>${m}</option>`).join('')}</select><div class="acts"><button class="btn" data-x>Cancel</button><button class="btn pri" data-ok>Done</button></div>`);
    $('#full', d).onclick = () => { $('#pa', d).value = T.total; };
    $('[data-x]', d).onclick = d.close; $('[data-ok]', d).onclick = () => { E.paid_now = Math.min(T.total, +$('#pa', d).value.replace(/,/g, '') || 0); E.paid_method = $('#pm', d).value; E.mark = ''; d.close(); draw(); };
  }
  function paymentsDialog() {
    const d = modal(`<h2>Payments</h2><div id="pl"></div><div class="acts"><button class="btn" data-x>Close</button><button class="btn pri" data-add>+ Record payment</button></div>`);
    const fill = () => { $('#pl', d).innerHTML = (E.payments || []).length ? E.payments.map(p => `<div class="line"><span class="t"><b class="num">${money(p.amount)}</b><span>${fdate(p.date)}${p.method ? ' · ' + esc(p.method) : ''}${p.note ? ' · ' + esc(p.note) : ''}</span></span>${isMgr() ? `<button class="btn ghost sm danger" data-rp="${p.id}">Remove</button>` : ''}</div>`).join('') : '<p style="color:var(--mut)">No payments yet.</p>';
      $$('[data-rp]', d).forEach(b => b.onclick = async () => { try { const n = await api('DELETE', '/api/payments/' + b.dataset.rp); E.payments = n.payments; E.paid = n.paid; fill(); draw(); } catch (e) { fail(e); } }); };
    fill(); $('[data-x]', d).onclick = d.close;
    $('[data-add]', d).onclick = () => { d.close(); paymentDialog({ ...E, balance: totals().due }, async () => { const n = await api('GET', '/api/invoices/' + id); E.payments = n.payments; E.paid = n.paid; draw(); }); };
  }
  function markDialog() {
    const T = totals();
    const d = modal(`<h2>Mark as</h2><div style="display:grid;gap:8px;margin-top:10px"><button class="row" data-m="unpaid"><span class="pill unpaid">Unpaid</span><span class="t"><span>Remove recorded payments</span></span></button><button class="row" data-m="paid"><span class="pill paid">Paid</span><span class="t"><span>Record the remaining ${money(Math.max(0, T.total - (id ? +E.paid || 0 : +E.paid_now || 0)))} as received</span></span></button></div>
      <label class="l">Received via (for Paid)</label><select class="fld" id="mm">${METHODS.map(m => `<option ${E.mark_method === m ? 'selected' : ''}>${m}</option>`).join('')}</select><div class="acts"><button class="btn" data-x>Cancel</button></div>`);
    $('[data-x]', d).onclick = d.close;
    $$('[data-m]', d).forEach(b => b.onclick = () => { const m = b.dataset.m;
      if (m === 'unpaid' && id && (+E.paid || 0) > 0 && !isMgr()) return toast('Only admin or moderator can undo payments');
      if (!id) { if (m === 'paid') { E.paid_now = T.total; E.paid_method = $('#mm', d).value; } else E.paid_now = 0; E.mark = ''; }
      else { E.mark = m; E.mark_method = $('#mm', d).value; }
      d.close(); draw(); });
  }
  function attachDialog() {
    const d = modal(`<h2>Attachments</h2><p style="color:var(--mut);margin:0 0 10px;font-size:14px">Photos or PDF, up to 3 MB each — e.g. payment screenshot, courier slip.</p><div id="al" class="list"></div>
      <label class="btn" style="width:100%;margin-top:12px">${ic('plus')}Add file<input type="file" id="af" accept="image/*,application/pdf" multiple hidden></label><div class="acts"><button class="btn pri" data-x>Done</button></div>`);
    const fill = () => { const old = E.attachments.filter(a => !E.delAtt.includes(a.id));
      $('#al', d).innerHTML = old.map(a => `<div class="row" style="padding:10px 14px">${ic('clip', 'style="width:20px;height:20px;flex:none"')}<span class="t"><b>${esc(a.name)}</b><span>${Math.round(a.size / 1024)} KB</span></span><a class="btn sm" href="/api/attachments/${a.id}" target="_blank" rel="noopener">Open</a><button class="btn sm ghost danger" data-ra="${a.id}">Remove</button></div>`).join('')
        + E.newAtt.map((a, i) => `<div class="row" style="padding:10px 14px">${ic('clip', 'style="width:20px;height:20px;flex:none"')}<span class="t"><b>${esc(a.name)}</b><span>New — uploads when you save</span></span><button class="btn sm ghost danger" data-rn="${i}">Remove</button></div>`).join('') || '<p style="color:var(--mut);margin:0">No files yet.</p>';
      $$('[data-ra]', d).forEach(b => b.onclick = () => { E.delAtt.push(+b.dataset.ra); fill(); draw(); });
      $$('[data-rn]', d).forEach(b => b.onclick = () => { E.newAtt.splice(+b.dataset.rn, 1); fill(); draw(); }); };
    fill(); $('[data-x]', d).onclick = d.close;
    $('#af', d).onchange = async e => { for (const f of e.target.files) { if (f.size > 3 * 1024 * 1024) { toast(f.name + ' is larger than 3 MB'); continue; } E.newAtt.push({ name: f.name, data: await readFile(f) }); } e.target.value = ''; fill(); draw(); };
  }
  async function save() {
    E.number = $('#enum').value;
    if (!E.client_id && !E.client.name) return toast('Choose a client first');
    if (!E.lines.length) return toast('Add at least one item');
    const btn = $('#esave'); btn.disabled = true; btn.textContent = 'Saving…';
    try {
      const body = { ...E }; delete body.newAtt; delete body.attachments; delete body.payments;
      const r = await api(id ? 'PUT' : 'POST', id ? '/api/invoices/' + id : '/api/invoices', body);
      for (const a of E.delAtt) await api('DELETE', '/api/attachments/' + a).catch(() => {});
      for (const a of E.newAtt) await api('POST', `/api/invoices/${r.id}/attachments`, a).catch(e => toast(a.name + ': ' + e.message));
      toast(`${word} ${r.number} saved`); location.hash = `#/${base}/${r.id}`;
    } catch (e) { btn.disabled = false; btn.textContent = 'Save'; fail(e); }
  }
  draw();
}
function tplThumb(t) {
  const a = S.invoice.accent || '#A60002';
  if (t === 'bold') return `background:linear-gradient(#111 0 34%,${a} 34% 40%,#fff 40%)`;
  if (t === 'ivory') return `background:linear-gradient(#F5F1EA 0 34%,#fff 34% 52%,#111 52% 60%,#fff 60%)`;
  if (t === 'minimal') return `background:linear-gradient(#fff 0 44%,#111 44% 47%,#fff 47% 62%,#ddd 62% 64%,#fff 64%)`;
  return `background:linear-gradient(#fff 0 40%,${a} 40% 52%,#fff 52% 62%,color-mix(in srgb,${a} 10%,#fff) 62% 74%,#fff 74%)`;
}
function pickClient(list, cb) {
  const d = modal(`<h2>Bill to</h2><div class="search" style="margin:10px 0">${ic('search')}<input class="fld" id="cq" placeholder="Search clients"></div><button class="btn pri" id="cnew" style="width:100%;margin-bottom:10px">${ic('plus')}New client</button><div class="list" id="cl"></div>`);
  const draw = () => { const q = $('#cq', d).value.toLowerCase(); const r = list.filter(c => !q || (c.name + ' ' + c.phone).toLowerCase().includes(q)).slice(0, 100);
    $('#cl', d).innerHTML = r.length ? r.map(c => `<button class="row" data-c="${c.id}"><span class="t"><b>${esc(c.name)}</b><span>${esc(c.phone || c.email || c.address || '')}</span></span></button>`).join('') : '<div class="empty">No clients found.</div>';
    $$('[data-c]', d).forEach(b => b.onclick = () => { d.close(); cb(list.find(c => c.id === +b.dataset.c)); }); };
  $('#cq', d).oninput = draw; draw();
  $('#cnew', d).onclick = () => { d.close(); clientDialog(null, c => { list.push(c); cb(c); }); };
}
function lineDialog(list, line, cb) {
  const L = line ? { ...line } : { name: '', desc: '', qty: 1, unit: '', price: 0, item_id: null };
  const d = modal(`<h2>${line ? 'Edit item' : 'Add item'}</h2>
   ${line ? '' : `<div class="search" style="margin:10px 0 4px">${ic('search')}<input class="fld" id="iq" placeholder="Search your items"></div><div class="list" id="il" style="max-height:220px;overflow:auto;margin-bottom:6px"></div>`}
   <label class="l">Item name</label><input class="fld" id="ln" value="${esc(L.name)}" placeholder="e.g. REENLO CARGO BLUE">
   <label class="l">Description (optional)</label><input class="fld" id="ld" value="${esc(L.desc)}" placeholder="Colour, size…">
   <div class="g3"><div><label class="l">Quantity</label><input class="fld" id="lq" inputmode="decimal" value="${L.qty}"></div><div><label class="l">Unit</label><select class="fld" id="lu">${UNITS.map(u => `<option value="${u}" ${L.unit === u ? 'selected' : ''}>${u || '—'}</option>`).join('')}</select></div><div><label class="l">Unit price</label><input class="fld" id="lp" inputmode="decimal" value="${L.price || ''}"></div></div>
   <div id="lw" style="margin-top:8px"></div>
   <div class="acts">${line ? '<button class="btn danger" data-rm>Remove</button>' : '<button class="btn" data-x>Cancel</button>'}<button class="btn pri" data-ok>${line ? 'Update' : 'Add to invoice'}</button></div>`);
  const pickItem = it => { L.item_id = it.id; L.unit = it.unit || ''; $('#ln', d).value = it.name; $('#lp', d).value = it.price; if (it.description && !$('#ld', d).value) $('#ld', d).value = it.description.split('\n')[0].slice(0, 200); $('#lu', d).value = L.unit; $('#lw', d).innerHTML = it.wholesale_price != null ? `<div class="seg"><button class="on" data-pr="${it.price}">Retail ${money(it.price)}</button><button data-pr="${it.wholesale_price}">Wholesale ${money(it.wholesale_price)}</button></div>` : '';
    $$('[data-pr]', d).forEach(b => b.onclick = () => { $('#lp', d).value = b.dataset.pr; $$('[data-pr]', d).forEach(x => x.classList.toggle('on', x === b)); }); $('#lq', d).focus(); $('#lq', d).select(); };
  if (!line) { const draw = () => { const q = $('#iq', d).value.toLowerCase(); const r = list.filter(i => !q || (i.name + ' ' + i.sku).toLowerCase().includes(q)).slice(0, 50);
    $('#il', d).innerHTML = r.map(i => `<button class="row" data-i="${i.id}" style="padding:10px 14px"><span class="t"><b>${esc(i.name)}</b>${i.description || i.sku ? `<span>${esc(i.description || i.sku)}</span>` : ''}</span><b class="num">${money(i.price)}${i.unit ? `<small style="font-weight:500;color:var(--mut)"> /${esc(i.unit)}</small>` : ''}</b></button>`).join('') || (list.length ? '<div class="empty" style="padding:12px">No match — type the item below.</div>' : '');
    $$('[data-i]', d).forEach(b => b.onclick = () => pickItem(list.find(i => i.id === +b.dataset.i))); }; $('#iq', d).oninput = draw; draw(); }
  const x = $('[data-x]', d); if (x) x.onclick = d.close;
  const rm = $('[data-rm]', d); if (rm) rm.onclick = () => { d.close(); cb(null); };
  $('[data-ok]', d).onclick = () => { const name = $('#ln', d).value.trim(), qty = +$('#lq', d).value.replace(/,/g, ''), price = +$('#lp', d).value.replace(/,/g, '');
    if (!name) return toast('Enter the item name'); if (!(qty > 0)) return toast('Enter a quantity'); if (!(price >= 0)) return toast('Enter a price');
    d.close(); cb({ ...L, name, desc: $('#ld', d).value.trim(), qty, unit: $('#lu', d).value, price }); };
}

/* ================= clients ================= */
function clientDialog(c, done) {
  const d = modal(`<h2>${c ? 'Edit client' : 'New client'}</h2><label class="l">Name / business</label><input class="fld" id="cn" value="${esc(c?.name)}">
   <div class="g2"><div><label class="l">Phone</label><input class="fld" id="cp" inputmode="tel" value="${esc(c?.phone)}"></div><div><label class="l">Email</label><input class="fld" id="ce" inputmode="email" value="${esc(c?.email)}"></div></div>
   <label class="l">Address</label><textarea class="fld" id="ca" rows="2" style="min-height:70px">${esc(c?.address)}</textarea><label class="l">Notes (private)</label><input class="fld" id="cno" value="${esc(c?.notes)}">
   <div class="acts"><button class="btn" data-x>Cancel</button><button class="btn pri" data-ok>Save client</button></div>`);
  $('[data-x]', d).onclick = d.close;
  $('[data-ok]', d).onclick = async () => { try { const body = { name: $('#cn', d).value, phone: $('#cp', d).value, email: $('#ce', d).value, address: $('#ca', d).value, notes: $('#cno', d).value };
    const r = await api(c ? 'PUT' : 'POST', c ? '/api/clients/' + c.id : '/api/clients', body); C.clients = null; d.close(); toast('Client saved'); done(r); } catch (e) { fail(e); } };
}
async function viewClients() {
  V().innerHTML = topbar('Clients', `<button class="btn hide-m" id="cimp">Import CSV</button><button class="btn red hide-m" id="cadd">${ic('plus')}New client</button>`) + `<div class="search" style="margin-bottom:12px">${ic('search')}<input class="fld" id="q" placeholder="Search name or phone"></div><div class="list" id="cl"><div class="empty">Loading…</div></div><button class="fab" id="cfab" aria-label="New client">${ic('plus')}</button>`;
  const list = await clients(true);
  const draw = () => { const q = $('#q').value.toLowerCase(); const r = list.filter(c => !q || (c.name + ' ' + c.phone + ' ' + c.email).toLowerCase().includes(q));
    $('#cl').innerHTML = r.length ? r.map(c => { const due = round2(c.billed - c.paid); return `<a class="row" href="#/clients/${c.id}"><span class="av">${esc(c.name[0] || '?').toUpperCase()}</span><span class="t"><b>${esc(c.name)}</b><span>${esc(c.phone || c.email || '')} · ${c.invoice_count} invoices</span></span><span class="r"><b class="num" style="color:${due > 0 ? 'var(--red)' : 'var(--ink)'}">${money(due)}</b><span style="font-size:12px;color:var(--mut)">due</span></span></a>`; }).join('') : `<div class="empty"><b>No clients yet</b>Add your first client or import a CSV.</div>`; };
  $('#q').oninput = draw; draw();
  const add = () => clientDialog(null, () => viewClients());
  $('#cadd').onclick = add; $('#cfab').onclick = add; $('#cimp').onclick = () => csvDialog('clients');
}
async function viewClient(id) {
  const [list, invs] = await Promise.all([clients(true), api('GET', '/api/invoices?kind=invoice')]);
  const c = list.find(x => x.id === +id); if (!c) { V().innerHTML = '<div class="empty"><b>Client not found</b></div>'; return; }
  const mine = invs.filter(i => i.client_id === c.id), due = round2(c.billed - c.paid);
  V().innerHTML = topbar(esc(c.name), '', '#/clients') + `<div class="stats" style="grid-template-columns:repeat(3,minmax(0,1fr))"><div class="stat"><span>Billed</span><b class="num">${money(c.billed)}</b></div><div class="stat"><span>Received</span><b class="num" style="color:var(--grn)">${money(c.paid)}</b></div><div class="stat"><span>Balance due</span><b class="num" style="color:${due > 0 ? 'var(--red)' : 'var(--ink)'}">${money(due)}</b></div></div>
  <div class="card"><div class="kv"><span>Phone</span><span>${esc(c.phone || '—')}</span><span>Email</span><span>${esc(c.email || '—')}</span><span>Address</span><span>${nl(c.address || '—')}</span>${c.notes ? `<span>Notes</span><span>${esc(c.notes)}</span>` : ''}</div>
  <div style="display:flex;gap:8px;margin-top:14px;flex-wrap:wrap"><button class="btn" id="ced">${ic('edit')}Edit</button><a class="btn pri" href="#/invoices/new?client=${c.id}">${ic('plus')}New invoice</a>${isMgr() ? '<button class="btn ghost danger" id="cdel">Delete</button>' : ''}</div></div>
  <h3 style="margin:22px 0 10px">Invoices</h3><div class="list">${mine.length ? mine.map(i => `<a class="row" href="#/invoices/${i.id}"><span class="t"><b>${esc(i.number)}</b><span>${fdate(i.date)}</span></span><span class="r"><b class="num">${money(i.total)}</b><span class="pill ${i.status}">${i.status}</span></span></a>`).join('') : '<div class="empty">No invoices for this client yet.</div>'}</div>`;
  $('#ced').onclick = () => clientDialog(c, () => viewClient(id));
  const del = $('#cdel'); if (del) del.onclick = async () => { if (await confirmBox(`Delete ${c.name}?`, 'Their old invoices stay, but are no longer linked to this client.')) { try { await api('DELETE', '/api/clients/' + c.id); C.clients = null; location.hash = '#/clients'; } catch (e) { fail(e); } } };
}

/* ================= items ================= */
function itemDialog(it, done) {
  const more = !!(it && (it.wholesale_price != null || it.sku));
  const d = modal(`<div style="display:flex;align-items:center;justify-content:space-between;gap:10px"><h2 style="margin:0">${it ? 'Edit item' : 'Create item'}</h2><button class="btn pri" data-ok disabled>Save</button></div>
   <div class="card" style="margin-top:14px"><label class="l" style="margin-top:0">Item name <span style="color:var(--red)">*</span></label><input class="fld" id="in" value="${esc(it?.name)}" placeholder="Enter item name here" maxlength="300">
    <label class="l">Description</label><textarea class="fld" id="idesc" maxlength="1000" placeholder="Add item description or note" style="min-height:96px">${esc(it?.description)}</textarea><div style="text-align:right;font-size:12px;color:var(--mut)" id="icnt">0/1000</div></div>
   <div class="card"><label class="l" style="margin-top:0">Price <span style="color:var(--red)">*</span></label><input class="fld" id="ip" inputmode="decimal" value="${it ? it.price : ''}" placeholder="${esc(cur())}0.00"></div>
   <div class="card"><label class="l" style="margin-top:0">Unit of measure</label><select class="fld" id="iu">${UNITS.map(u => `<option value="${u}" ${(it?.unit || '') === u ? 'selected' : ''}>${u || 'Optional'}</option>`).join('')}</select></div>
   <div id="imore" class="card ${more ? '' : 'hidden'}"><div class="g2"><div><label class="l" style="margin-top:0">Wholesale price</label><input class="fld" id="iw" inputmode="decimal" value="${it?.wholesale_price ?? ''}" placeholder="Optional"></div><div><label class="l" style="margin-top:0">SKU / code</label><input class="fld" id="is" value="${esc(it?.sku)}" placeholder="Optional"></div></div></div>
   <button class="btn ghost" id="itog" style="width:100%;margin-top:6px">${more ? '︽ Show less fields' : '︾ Show more fields'}</button>
   ${it && isMgr() ? '<button class="btn ghost danger" data-rm style="width:100%">Delete item</button>' : ''}`);
  const ok = $('[data-ok]', d), chk = () => { ok.disabled = !($('#in', d).value.trim() && $('#ip', d).value.trim() !== '' && +$('#ip', d).value.replace(/,/g, '') >= 0); $('#icnt', d).textContent = $('#idesc', d).value.length + '/1000'; };
  ['#in', '#ip', '#idesc'].forEach(s => $(s, d).oninput = chk); chk();
  $('#itog', d).onclick = () => { const m = $('#imore', d); m.classList.toggle('hidden'); $('#itog', d).textContent = m.classList.contains('hidden') ? '︾ Show more fields' : '︽ Show less fields'; };
  const rm = $('[data-rm]', d); if (rm) rm.onclick = async () => { d.close(); if (await confirmBox(`Delete ${it.name}?`, 'Old invoices keep this item.')) { try { await api('DELETE', '/api/items/' + it.id); C.items = null; done(); } catch (e) { fail(e); } } };
  ok.onclick = async () => { try { const w = $('#iw', d).value.trim(); ok.disabled = true;
    await api(it ? 'PUT' : 'POST', it ? '/api/items/' + it.id : '/api/items', { name: $('#in', d).value, description: $('#idesc', d).value, price: +$('#ip', d).value.replace(/,/g, '') || 0, unit: $('#iu', d).value, wholesale_price: w === '' ? '' : +w.replace(/,/g, ''), sku: $('#is', d).value });
    C.items = null; d.close(); toast('Item saved'); done(); } catch (e) { ok.disabled = false; fail(e); } };
}
async function viewItems() {
  V().innerHTML = topbar('Items', `<button class="btn hide-m" id="iimp">Import CSV</button><button class="btn red hide-m" id="iadd">${ic('plus')}New item</button>`) + `<div class="search" style="margin-bottom:12px">${ic('search')}<input class="fld" id="q" placeholder="Search items"></div><div class="list" id="il"><div class="empty">Loading…</div></div><button class="fab" id="ifab" aria-label="New item">${ic('plus')}</button>`;
  const list = await items(true);
  const draw = () => { const q = $('#q').value.toLowerCase(); const r = list.filter(i => !q || (i.name + ' ' + i.sku).toLowerCase().includes(q));
    $('#il').innerHTML = r.length ? r.map(i => `<button class="row" data-i="${i.id}"><span class="t"><b>${esc(i.name)}</b><span>${[i.description, i.unit ? 'per ' + i.unit : '', i.wholesale_price != null ? 'Wholesale ' + money(i.wholesale_price) : '', i.sku].filter(Boolean).map(esc).join(' · ') || 'Tap to edit'}</span></span><b class="num">${money(i.price)}</b></button>`).join('') : `<div class="empty"><b>No items yet</b>Add your products once — then pick them in any invoice.</div>`;
    $$('[data-i]').forEach(b => b.onclick = () => itemDialog(list.find(i => i.id === +b.dataset.i), viewItems)); };
  $('#q').oninput = draw; draw();
  const add = () => itemDialog(null, viewItems); $('#iadd').onclick = add; $('#ifab').onclick = add; $('#iimp').onclick = () => csvDialog('items');
}
function parseCSV(text) {
  const rows = []; let row = [], f = '', q = false;
  for (let i = 0; i < text.length; i++) { const ch = text[i];
    if (q) { if (ch === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += ch; }
    else if (ch === '"') q = true; else if (ch === ',') { row.push(f); f = ''; } else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(f); rows.push(row); row = []; f = ''; } else f += ch; }
  if (f || row.length) { row.push(f); rows.push(row); }
  return rows.filter(r => r.some(c => c.trim()));
}
function csvDialog(kind) {
  const cols = kind === 'items' ? 'name, price, wholesale_price, sku' : 'name, phone, email, address';
  const d = modal(`<h2>Import ${kind}</h2><p style="color:var(--mut);margin:0 0 8px;font-size:14px">Choose a CSV file (or paste rows). Columns in this order: <b>${cols}</b>. A header row is fine.</p>
   <input type="file" accept=".csv,text/csv" id="cf" class="fld" style="padding-top:10px"><textarea class="fld" id="ct" style="margin-top:10px" placeholder="${kind === 'items' ? 'REENLO CARGO BLUE, 950, 800, RC-01' : 'SARA Lifestyle, 01885998899, ops@sara.com, Mirpur DOHS'}"></textarea>
   <div class="acts"><button class="btn" data-x>Cancel</button><button class="btn pri" data-ok>Import</button></div>`);
  $('#cf', d).onchange = async e => { const f = e.target.files[0]; if (f) $('#ct', d).value = await f.text(); };
  $('[data-x]', d).onclick = d.close;
  $('[data-ok]', d).onclick = async () => {
    let rows = parseCSV($('#ct', d).value); if (rows.length && /name/i.test(rows[0][0])) rows = rows.slice(1);
    if (!rows.length) return toast('Nothing to import');
    try {
      if (kind === 'items') { const r = await api('POST', '/api/items', { items: rows.map(r => ({ name: r[0], price: +String(r[1] || '').replace(/[^\d.]/g, '') || 0, wholesale_price: r[2] ? +String(r[2]).replace(/[^\d.]/g, '') : '', sku: r[3] || '' })) }); toast(`${r.added || 1} items imported`); C.items = null; d.close(); viewItems(); }
      else { let n = 0; for (const r of rows) { if (!r[0]) continue; await api('POST', '/api/clients', { name: r[0], phone: r[1] || '', email: r[2] || '', address: r[3] || '' }); n++; } toast(`${n} clients imported`); C.clients = null; d.close(); viewClients(); }
    } catch (e) { fail(e); }
  };
}

/* ================= reports ================= */
const rep = { range: 'thismonth', client: '', item: '', staff: '' };
async function viewReports() {
  V().innerHTML = topbar('Report') + '<div id="rp"><div class="empty">Loading…</div></div>';
  const [invs, cls, its] = await Promise.all([api('GET', '/api/invoices?kind=invoice'), clients(), items()]);
  const staff = [...new Map(invs.map(i => [i.created_by, i.created_by_name])).entries()];
  const draw = () => {
    const [f, t] = rangeOf(rep.range, rep.from, rep.to);
    let L = invs.filter(i => (!f || i.date >= f) && (!t || i.date <= t) && (!rep.client || i.client_id === +rep.client) && (!rep.staff || i.created_by === +rep.staff));
    const itemName = rep.item ? (its.find(x => x.id === +rep.item) || {}).name : '';
    if (rep.item) L = L.filter(i => i.lines.some(l => l.item_id === +rep.item || l.name === itemName));
    const total = L.reduce((a, i) => a + i.total, 0), by = s => L.filter(i => s.includes(i.status)), sm = a => a.reduce((x, i) => x + i.balance, 0);
    const paidAmt = L.reduce((a, i) => a + i.paid, 0), unp = sm(by(['unpaid', 'partial'])), ovd = sm(by(['overdue']));
    // previous period comparison
    let delta = '';
    if (f && t) { const days = Math.round((pd(t) - pd(f)) / 864e5) + 1, pf = ymd(addD(pd(f), -days)), pt = ymd(addD(pd(f), -1)); const prev = invs.filter(i => i.date >= pf && i.date <= pt && (!rep.client || i.client_id === +rep.client) && (!rep.staff || i.created_by === +rep.staff)).reduce((a, i) => a + i.total, 0);
      if (prev) { const ch = Math.round((total - prev) / prev * 100); delta = `<span class="pill ${ch >= 0 ? 'paid' : 'overdue'}" style="margin-left:8px;text-transform:none">${ch >= 0 ? '↑' : '↓'} ${Math.abs(ch)}% vs previous</span>`; } }
    // trend
    const start = f ? pd(f) : (L.length ? pd(L[L.length - 1].date) : today()), end = t ? pd(t) : today();
    const spanDays = Math.round((end - start) / 864e5) + 1, byMonth = spanDays > 62, buckets = [];
    if (byMonth) { for (let d = new Date(start.getFullYear(), start.getMonth(), 1); d <= end; d = new Date(d.getFullYear(), d.getMonth() + 1, 1)) buckets.push({ k: ymd(d).slice(0, 7), lb: MS[d.getMonth()] + (d.getMonth() === 0 ? ' ' + String(d.getFullYear()).slice(2) : ''), v: 0 }); }
    else for (let d = start; d <= end; d = addD(d, 1)) buckets.push({ k: ymd(d), lb: d.getDate() + ' ' + MS[d.getMonth()], v: 0 });
    L.forEach(i => { const b = buckets.find(x => x.k === (byMonth ? i.date.slice(0, 7) : i.date)); if (b) b.v += i.total; });
    const mx = Math.max(1, ...buckets.map(b => b.v));
    // top items/clients/staff
    const itm = {}; L.forEach(i => i.lines.forEach(l => { if (rep.item && !(l.item_id === +rep.item || l.name === itemName)) return; const k = l.name; itm[k] = itm[k] || { q: 0, a: 0 }; itm[k].q += +l.qty; itm[k].a += l.qty * l.price; }));
    const topI = Object.entries(itm).sort((a, b) => b[1].a - a[1].a).slice(0, 10);
    const cli = {}; L.forEach(i => { const k = i.client.name || '—'; cli[k] = cli[k] || { n: 0, a: 0, d: 0 }; cli[k].n++; cli[k].a += i.total; cli[k].d += i.balance; });
    const topC = Object.entries(cli).sort((a, b) => b[1].a - a[1].a).slice(0, 10);
    const stf = {}; L.forEach(i => { const k = i.created_by_name || '—'; stf[k] = stf[k] || { n: 0, a: 0 }; stf[k].n++; stf[k].a += i.total; });
    const pc = v => total ? Math.round(v / total * 100) : 0;
    $('#rp').innerHTML = `<div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:14px">
      <select class="fld" id="rr" style="width:auto">${RANGES.map(r => `<option value="${r[0]}" ${rep.range === r[0] ? 'selected' : ''}>${r[0] === 'custom' && rep.range === 'custom' ? fdate(f) + ' – ' + fdate(t) : r[1]}</option>`).join('')}</select>
      <select class="fld" id="rc" style="width:auto;max-width:220px"><option value="">All clients</option>${cls.map(c => `<option value="${c.id}" ${rep.client == c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>
      <select class="fld" id="ri" style="width:auto;max-width:220px"><option value="">All items</option>${its.map(c => `<option value="${c.id}" ${rep.item == c.id ? 'selected' : ''}>${esc(c.name)}</option>`).join('')}</select>
      <select class="fld" id="rs" style="width:auto"><option value="">All staff</option>${staff.map(([id, n]) => `<option value="${id}" ${rep.staff == id ? 'selected' : ''}>${esc(n || '—')}</option>`).join('')}</select></div>
     <div class="card"><div style="font-weight:700">Total revenue ${delta}</div><div class="num" style="font-size:clamp(30px,5vw,40px);font-weight:800;letter-spacing:-.02em;margin:4px 0 12px">${money(total)}</div>
      <div class="hbar"><i style="width:${pc(paidAmt)}%;background:var(--grn)"></i><i style="width:${pc(unp)}%;background:var(--blue)"></i><i style="width:${pc(ovd)}%;background:var(--red)"></i></div>
      ${[['Received', paidAmt, 'var(--grn)', L.filter(i => i.paid > 0).length], ['Unpaid', unp, 'var(--blue)', by(['unpaid', 'partial']).length], ['Overdue', ovd, 'var(--red)', by(['overdue']).length]].map(r => `<div class="line"><i class="dot" style="background:${r[2]};width:10px;height:10px"></i><span class="t"><b>${r[0]}</b><span>${pc(r[1])}% · ${r[3]} invoices</span></span><b class="num">${money(r[1])}</b></div>`).join('')}</div>
     <div class="card"><h3>Trend ${byMonth ? '(by month)' : '(by day)'}</h3>${buckets.length ? `<div class="bars">${buckets.map(b => `<div class="${b.v ? '' : 'z'}" style="height:${Math.max(1, b.v / mx * 100)}%" title="${esc(b.lb)}: ${money(b.v)}"></div>`).join('')}</div><div class="axis"><span>${esc(buckets[0].lb)}</span><span>Peak ${money0(mx)}</span><span>${esc(buckets[buckets.length - 1].lb)}</span></div>` : '<p style="color:var(--mut)">No data</p>'}</div>
     <div class="two" style="margin-top:12px">
      <div class="card" style="margin:0"><h3>Top items</h3><table class="t"><thead><tr><th>Item</th><th class="n">Qty</th><th class="n">Amount</th></tr></thead><tbody>${topI.map(([n, v]) => `<tr><td>${esc(n)}</td><td class="n num">${v.q}</td><td class="n num">${money0(v.a)}</td></tr>`).join('') || '<tr><td colspan="3" style="color:var(--mut)">No sales</td></tr>'}</tbody></table></div>
      <div class="card" style="margin:0"><h3>Top clients</h3><table class="t"><thead><tr><th>Client</th><th class="n">Billed</th><th class="n">Due</th></tr></thead><tbody>${topC.map(([n, v]) => `<tr><td>${esc(n)}</td><td class="n num">${money0(v.a)}</td><td class="n num" style="color:${v.d > 0 ? 'var(--red)' : 'inherit'}">${money0(v.d)}</td></tr>`).join('') || '<tr><td colspan="3" style="color:var(--mut)">No clients</td></tr>'}</tbody></table></div></div>
     <div class="card"><h3>By team member</h3><table class="t"><thead><tr><th>Created by</th><th class="n">Invoices</th><th class="n">Amount</th></tr></thead><tbody>${Object.entries(stf).map(([n, v]) => `<tr><td>${esc(n)}</td><td class="n">${v.n}</td><td class="n num">${money0(v.a)}</td></tr>`).join('') || '<tr><td colspan="3" style="color:var(--mut)">—</td></tr>'}</tbody></table></div>`;
    $('#rr').onchange = async e => { if (e.target.value === 'custom') { const r = await pickRange(rep.from, rep.to); if (!r) return draw(); rep.from = r[0]; rep.to = r[1]; } rep.range = e.target.value; draw(); };
    $('#rc').onchange = e => { rep.client = e.target.value; draw(); }; $('#ri').onchange = e => { rep.item = e.target.value; draw(); }; $('#rs').onchange = e => { rep.staff = e.target.value; draw(); };
  };
  draw();
}

/* ================= team ================= */
const ROLE_INFO = { admin: 'Everything: team, settings, reports, delete.', moderator: 'All invoices, clients and items, reports, can delete. No team or settings.', staff: 'Create invoices and edit their own. Add clients and items. No delete, no reports.' };
async function viewTeam() {
  const list = await api('GET', '/api/users');
  V().innerHTML = topbar('Team', `<button class="btn red" id="tadd">${ic('plus')}Add member</button>`) + `
   <div class="card" style="margin-bottom:14px"><h3>Who can do what</h3>${Object.entries(ROLE_INFO).map(([r, t]) => `<div class="line"><span class="pill ${r}" style="width:92px;text-align:center">${r}</span><span class="t" style="font-size:14px">${t}</span></div>`).join('')}
   <p style="color:var(--mut);font-size:13px;margin:10px 0 0">Members sign in with “Continue with Google” using the exact email you add here.</p></div>
   <div class="list">${list.map(u => `<div class="row"><span class="av">${esc((u.name || u.email)[0].toUpperCase())}</span><span class="t"><b>${esc(u.name || u.email)}</b><span>${esc(u.email)} · ${u.last_login ? 'last seen ' + fdate(u.last_login.slice(0, 10)) : 'never signed in'}</span></span>
     <span class="pill ${u.active ? u.role : 'off'}">${u.active ? u.role : 'disabled'}</span>${u.id !== ME.id ? `<button class="btn sm" data-u="${u.id}">Manage</button>` : ''}</div>`).join('')}</div>`;
  $('#tadd').onclick = () => memberDialog(null);
  $$('[data-u]').forEach(b => b.onclick = () => memberDialog(list.find(u => u.id === +b.dataset.u)));
}
function memberDialog(u) {
  const d = modal(`<h2>${u ? 'Manage member' : 'Add team member'}</h2>
   <label class="l">Google email</label><input class="fld" id="me" inputmode="email" value="${esc(u?.email)}" ${u ? 'disabled' : ''} placeholder="name@gmail.com">
   <label class="l">Name</label><input class="fld" id="mn" value="${esc(u?.name)}">
   <label class="l">Role</label><select class="fld" id="mr">${['staff', 'moderator', 'admin'].map(r => `<option value="${r}" ${(u?.role || 'staff') === r ? 'selected' : ''}>${r[0].toUpperCase() + r.slice(1)} — ${ROLE_INFO[r]}</option>`).join('')}</select>
   ${u ? `<label class="l">Access</label><div class="seg"><button data-a="1" class="${u.active ? 'on' : ''}">Active</button><button data-a="0" class="${u.active ? '' : 'on'}">Disabled</button></div>` : ''}
   <div class="acts">${u ? '<button class="btn danger" data-rm>Remove</button>' : '<button class="btn" data-x>Cancel</button>'}<button class="btn pri" data-ok>${u ? 'Save' : 'Add member'}</button></div>`);
  let active = u ? u.active : true;
  $$('[data-a]', d).forEach(b => b.onclick = () => { active = b.dataset.a === '1'; $$('[data-a]', d).forEach(x => x.classList.toggle('on', x === b)); });
  const x = $('[data-x]', d); if (x) x.onclick = d.close;
  const rm = $('[data-rm]', d); if (rm) rm.onclick = async () => { d.close(); if (await confirmBox(`Remove ${u.email}?`, 'They will be signed out and lose access. Their invoices stay.', 'Remove')) { try { await api('DELETE', '/api/users/' + u.id); viewTeam(); } catch (e) { fail(e); } } };
  $('[data-ok]', d).onclick = async () => { try {
    if (u) await api('PUT', '/api/users/' + u.id, { name: $('#mn', d).value, role: $('#mr', d).value, active });
    else await api('POST', '/api/users', { email: $('#me', d).value, name: $('#mn', d).value, role: $('#mr', d).value });
    d.close(); toast(u ? 'Saved' : 'Member added — they can sign in now'); viewTeam(); } catch (e) { fail(e); } };
}

/* ================= settings ================= */
function fileToDataURL(file, max = 600) {
  return new Promise((ok, no) => { const img = new Image(), r = new FileReader();
    r.onload = () => { img.onload = () => { const k = Math.min(1, max / Math.max(img.width, img.height)), c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k); c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); ok(c.toDataURL('image/png')); }; img.onerror = no; img.src = r.result; };
    r.onerror = no; r.readAsDataURL(file); });
}
async function viewSettings() {
  const st = await api('GET', '/api/settings'), B = st.business, IV = st.invoice;
  const f = (id, label, val, attrs = '') => `<div><label class="l">${label}</label><input class="fld" id="${id}" value="${esc(val)}" ${attrs}></div>`;
  V().innerHTML = topbar('Settings') + `
   <div class="card"><h3>Business</h3>
    <label class="l" style="margin-top:0">Logo</label><div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap"><div style="background:#fff;border:1px solid var(--line);border-radius:12px;padding:10px 14px;min-width:120px;min-height:56px;display:grid;place-items:center" id="lgp">${B.logo ? `<img src="${esc(B.logo)}" style="max-height:40px;max-width:200px" alt="">` : '<span style="color:var(--mut)">No logo</span>'}</div><label class="btn sm">Upload logo<input type="file" accept="image/*" id="lgf" hidden></label>${B.logo ? '<button class="btn sm ghost danger" id="lgx">Remove</button>' : ''}</div>
    <div class="g2">${f('bn', 'Business name', B.name)}${f('bt', 'Tagline', B.tagline)}${f('bp', 'Phone', B.phone)}${f('be', 'Email', B.email)}${f('bw', 'Website', B.website)}</div>
    <label class="l">Address</label><textarea class="fld" id="ba" style="min-height:64px">${esc(B.address)}</textarea></div>
   <div class="card"><h3>Invoice</h3><div class="g3">${f('ip', 'Invoice prefix', IV.prefix)}${f('inx', 'Next invoice number', IV.next, 'inputmode="numeric"')}${f('ipad', 'Number digits', IV.pad, 'inputmode="numeric"')}${f('ep', 'Estimate prefix', IV.estPrefix)}${f('enx', 'Next estimate number', IV.estNext, 'inputmode="numeric"')}${f('cu', 'Currency symbol', IV.currency)}</div>
    <div class="g3"><div><label class="l">Default terms</label><select class="fld" id="tm">${TERMS.filter(t => t[0] !== 'custom').map(t => `<option value="${t[0]}" ${IV.terms === t[0] ? 'selected' : ''}>${t[1]}</option>`).join('')}</select></div>${f('tx', 'Default tax / VAT %', IV.taxRate, 'inputmode="decimal"')}
     <div><label class="l">Date format</label><select class="fld" id="df">${['DD/MM/YYYY', 'MM/DD/YYYY', 'D MMM YYYY'].map(x => `<option ${IV.dateFormat === x ? 'selected' : ''}>${x}</option>`).join('')}</select></div></div>
    <div class="g2"><div><label class="l">Default template</label><select class="fld" id="tp">${TEMPLATES.map(t => `<option value="${t[0]}" ${IV.template === t[0] ? 'selected' : ''}>${t[1]}</option>`).join('')}</select></div><div><label class="l">Accent colour</label><input type="color" class="fld" id="ac" value="${esc(IV.accent)}" style="padding:4px 8px"></div></div>
    <label class="l">Payment method text (bKash / Nagad / bank)</label><textarea class="fld" id="pi" placeholder="bKash Merchant: 01XXXXXXXXX&#10;Bank: … A/C …">${esc(IV.paymentInfo)}</textarea>
    <label class="l">Default terms &amp; notes</label><textarea class="fld" id="nt">${esc(IV.notes)}</textarea>
    <label class="l">Signature</label><div style="display:flex;align-items:center;gap:14px;flex-wrap:wrap"><div style="background:#fff;border:1px solid var(--line);border-radius:12px;padding:8px 14px;min-width:120px;min-height:56px;display:grid;place-items:center" id="sgp">${IV.signature ? `<img src="${esc(IV.signature)}" style="max-height:44px" alt="">` : '<span style="color:var(--mut)">None</span>'}</div><label class="btn sm">Upload signature<input type="file" accept="image/*" id="sgf" hidden></label>${IV.signature ? '<button class="btn sm ghost danger" id="sgx">Remove</button>' : ''}</div>
    ${f('sn', 'Name under signature', IV.signName, 'placeholder="e.g. Asaduzzaman Al Amin, REENLO"')}</div>
   <div class="card"><h3>Backup</h3><p style="color:var(--mut);margin:0 0 10px;font-size:14px">Download everything (clients, items, invoices, payments) as one file. Keep a copy every week.</p><a class="btn" href="/api/backup" download>Download backup</a></div>
   <div class="bar"><button class="btn pri" id="ssave">Save settings</button></div>`;
  let logo = B.logo, sig = IV.signature;
  $('#lgf').onchange = async e => { try { logo = await fileToDataURL(e.target.files[0], 600); $('#lgp').innerHTML = `<img src="${logo}" style="max-height:40px;max-width:200px" alt="">`; } catch { toast('Could not read that image'); } };
  $('#sgf').onchange = async e => { try { sig = await fileToDataURL(e.target.files[0], 500); $('#sgp').innerHTML = `<img src="${sig}" style="max-height:44px" alt="">`; } catch { toast('Could not read that image'); } };
  const lx = $('#lgx'); if (lx) lx.onclick = () => { logo = ''; $('#lgp').innerHTML = '<span style="color:var(--mut)">No logo</span>'; };
  const sx = $('#sgx'); if (sx) sx.onclick = () => { sig = ''; $('#sgp').innerHTML = '<span style="color:var(--mut)">None</span>'; };
  $('#ssave').onclick = async () => { const v = id => $('#' + id).value, n = id => Math.max(1, parseInt(v(id), 10) || 1);
    try { S = await api('PUT', '/api/settings', { business: { name: v('bn'), tagline: v('bt'), phone: v('bp'), email: v('be'), website: v('bw'), address: v('ba'), logo },
      invoice: { prefix: v('ip'), next: n('inx'), pad: Math.min(8, n('ipad')), estPrefix: v('ep'), estNext: n('enx'), currency: v('cu') || '৳', terms: v('tm'), taxRate: +v('tx') || 0, dateFormat: v('df'), template: v('tp'), accent: v('ac'), paymentInfo: v('pi'), notes: v('nt'), signature: sig, signName: v('sn') } });
      toast('Settings saved'); shell(); route(); } catch (e) { fail(e); } };
}
async function viewActivity() {
  const list = await api('GET', '/api/activity');
  V().innerHTML = topbar('Activity log') + `<div class="card"><table class="t"><thead><tr><th>When</th><th>Who</th><th>What</th></tr></thead><tbody>${list.map(a => `<tr><td class="num" style="color:var(--mut);font-size:13px">${esc(new Date(a.at).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }))}</td><td>${esc(a.name || a.email || '—')}</td><td>${esc(a.action)} ${esc(a.entity)} ${a.detail ? '· ' + esc(a.detail) : ''}</td></tr>`).join('') || '<tr><td colspan="3">Nothing yet</td></tr>'}</tbody></table></div>`;
}
function viewMore() {
  const items = [['reports', 'Reports', 'rep', isMgr()], ['team', 'Team & access', 'team', role('admin')], ['settings', 'Business & invoice settings', 'set', role('admin')], ['activity', 'Activity log', 'act', role('admin')]].filter(x => x[3]);
  V().innerHTML = topbar('More') + `<div class="card" style="display:flex;align-items:center;gap:12px">${ME.picture ? `<img src="${esc(ME.picture)}" class="av" alt="" referrerpolicy="no-referrer">` : `<span class="av">${esc((ME.name || ME.email)[0].toUpperCase())}</span>`}<span style="flex:1"><b>${esc(ME.name || ME.email)}</b><br><span style="color:var(--mut);font-size:13px">${esc(ME.email)}</span></span><span class="pill ${esc(ME.role)}">${esc(ME.role)}</span></div>
  <div class="list" style="margin-top:12px">${items.map(x => `<a class="row" href="#/${x[0]}">${ic(x[2], 'style="width:22px;height:22px"')}<span class="t"><b>${x[1]}</b></span><span style="color:var(--mut)">›</span></a>`).join('')}
  <button class="row" id="mlo">${ic('out', 'style="width:22px;height:22px"')}<span class="t"><b>Sign out</b></span></button></div>`;
  $('#mlo').onclick = logout;
}

/* ================= router ================= */
async function route() {
  if (!ME) return;
  const h = location.hash.replace(/^#\/?/, '') || 'invoices';
  const [path, qs] = h.split('?'), parts = path.split('/');
  const sect = parts[0], kind = sect === 'estimates' ? 'estimate' : 'invoice';
  setNav(['reports', 'team', 'settings', 'activity'].includes(sect) && innerWidth <= 900 ? 'more' : sect);
  window.scrollTo(0, 0);
  try {
    if (sect === 'invoices' || sect === 'estimates') {
      if (!parts[1]) return await viewList(kind);
      if (parts[1] === 'new') return await viewEditor(kind, null, new URLSearchParams(qs || '').get('client'));
      if (parts[2] === 'edit') return await viewEditor(kind, parts[1]);
      return await viewInvoice(kind, parts[1]);
    }
    if (sect === 'clients') return parts[1] ? await viewClient(parts[1]) : await viewClients();
    if (sect === 'items') return await viewItems();
    if (sect === 'reports' && isMgr()) return await viewReports();
    if (sect === 'team' && role('admin')) return await viewTeam();
    if (sect === 'settings' && role('admin')) return await viewSettings();
    if (sect === 'activity' && role('admin')) return await viewActivity();
    if (sect === 'more') return viewMore();
    location.hash = '#/invoices';
  } catch (e) { if (ME) V().innerHTML = `<div class="empty"><b>Could not load this page</b>${esc(e.message)}</div>`; }
}
window.addEventListener('hashchange', route);

async function boot() {
  try { CFG = await api('GET', '/api/config'); } catch { CFG = null; }
  try { const r = await fetch('/api/me', { credentials: 'same-origin' }); if (!r.ok) throw 0; const d = await r.json(); ME = d.user; S = d.settings; }
  catch { ME = null; return showLogin(); }
  shell(); route();
}
boot();
}
