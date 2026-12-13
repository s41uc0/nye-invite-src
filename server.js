'use strict';
/* NYE sign-up server. No dependencies, Node 20+.  Run:  node server.js
 *
 * Env (all optional; a .env file next to this file is read too):
 *   PORT=3000  HOST=127.0.0.1 (use 0.0.0.0 to listen on the network)  TRUST_PROXY=1 (behind nginx/cloudflared)
 *   DATA_FILE=./data/guests.json
 *   HOSTS=Scott,Didier                  the hosts: always accepted on "who invited you?", no limit on how many they bring
 *   INGRESS=1                           Home Assistant app: requests coming through HA (172.30.32.2) are admin, and open the guest list at /
 *   INVITERS=DJ,kiz,...                 extra names accepted on "who invited you?" (hosts Scott and Didier and everyone on the list always are)
 *   ADMIN_KEY=<long random string>      enables /admin?key=...  (guest list, totals, CSV, delete)
 *   PRICE=10.00
 *   MOLLIE_API_KEY=test_...|live_...    iDEAL via Mollie (needs PUBLIC_URL)
 *   PUBLIC_URL=https://your.domain      where guests reach this server (used for Mollie redirect + webhook)
 *   PAYMENT_URL=https://...             alternative: a fixed payment link (Tikkie / Mollie payment link)
 */
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');

// ---- command line flags (win over .env and the environment) ----
const FLAGS = {
  '--port': 'PORT', '--host': 'HOST', '--data-file': 'DATA_FILE', '--admin-key': 'ADMIN_KEY', '--price': 'PRICE',
  '--mollie-key': 'MOLLIE_API_KEY', '--public-url': 'PUBLIC_URL', '--payment-url': 'PAYMENT_URL', '--chat-url': 'CHAT_URL'
};
const HELP = `Usage: ./make.sh [options]   (or: node server.js [options])

  --port <n>           port to listen on                       (default 3000)
  --host <addr>        address to listen on; 0.0.0.0 = network (default 127.0.0.1)
  --public            shortcut for --host 0.0.0.0
  --trust-proxy        believe X-Forwarded-For (behind nginx / a tunnel)
  --data-file <path>   where guests are stored                 (default ./data/guests.json)
  --admin-key <key>    enables /admin?key=<key>
  --price <eur>        price shown and charged                 (default 10.00)
  --mollie-key <key>   Mollie API key for iDEAL (needs --public-url)
  --public-url <url>   address guests use, e.g. https://nye.example.com
  --payment-url <url>  fixed payment link instead of Mollie
  -h, --help           this text

Flags override .env and environment variables. Keys given as flags show up in "ps"; prefer .env for secrets.`;
(function parseArgs(argv) {
  for (let i = 0; i < argv.length; i++) {
    let [flag, val] = argv[i].split(/=(.*)/s);
    if (flag === '-h' || flag === '--help') { console.log(HELP); process.exit(0); }
    if (flag === '--public') { process.env.HOST = '0.0.0.0'; continue; }
    if (flag === '--trust-proxy') { process.env.TRUST_PROXY = '1'; continue; }
    if (!FLAGS[flag]) { console.error(`Unknown option: ${argv[i]}\n\n${HELP}`); process.exit(2); }
    if (val === undefined) val = argv[++i];
    if (val === undefined || val === '' || val.startsWith('--')) { console.error(`${flag} needs a value`); process.exit(2); }
    process.env[FLAGS[flag]] = val;
  }
  if (process.env.PORT && !(+process.env.PORT > 0 && +process.env.PORT < 65536)) { console.error('--port must be 1-65535'); process.exit(2); }
})(process.argv.slice(2));

// ---- tiny .env loader ----
try {
  for (const line of fs.readFileSync(path.join(__dirname, '.env'), 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
} catch (e) { /* no .env */ }

const E = process.env;
const PORT = +E.PORT || 3000, HOST = E.HOST || '127.0.0.1';
const PUBLIC_DIR = path.resolve(E.PUBLIC_DIR || path.join(__dirname, 'public'));
const DATA_FILE = path.resolve(E.DATA_FILE || path.join(__dirname, 'data', 'guests.json'));
const ADMIN_KEY = E.ADMIN_KEY || '';
const PRICE = E.PRICE || '10.00';
const MOLLIE_KEY = E.MOLLIE_API_KEY || '', MOLLIE_BASE = E.MOLLIE_API_BASE || 'https://api.mollie.com/v2';
const PUBLIC_URL = (E.PUBLIC_URL || '').replace(/\/+$/, '');
const PAYMENT_URL = /^https:\/\//.test(E.PAYMENT_URL || '') ? E.PAYMENT_URL : '';
const LINK_MODE = () => !!PAYMENT_URL && !(MOLLIE_KEY && PUBLIC_URL);   // plain payment link (Tikkie): guests must have opened it before they can get on the list
const CHAT_URL = /^https:\/\//.test(E.CHAT_URL || '') ? E.CHAT_URL : '';                  // the group chat: only handed to guests who are on the list (never in the public /api/state)
const ALT_PAY = String(E.ALT_PAY_TEXT || '').replace(/\s+/g, ' ').trim().slice(0, 400);   // shown to guests who can't use Tikkie (for example from the UK): how else to pay you
const altIds = new Set();                                              // guest ids that picked "another way"
const clicks = new Map();                                              // guest id -> when they opened the link
const MAX_GUESTS = 500, KINDS = ['alcohol', 'soft', 'food'];
// "Who invited you?": a soft gate on the first page. Accepted: the hosts, a whitelist (INVITERS, comma separated) and anyone already on the list.
// Names are matched leniently (case, accents, punctuation, small typos) here on the server, so the guest list never leaves it.
const HOSTS = (E.HOSTS ? E.HOSTS.split(',') : ['Scott', 'Didier']).map(x => x.trim()).filter(Boolean);
const INVITERS = (E.INVITERS ? E.INVITERS.split(',') : ['DJ', 'kiz', 'diedjee', 'dj', 'kiznear']).map(x => x.trim()).filter(Boolean);

// ---- storage: a Map persisted to one JSON file (atomic rename) ----
const guests = new Map();
try { for (const g of JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'))) guests.set(g.id, g); } catch (e) { /* first run */ }
function persist() {
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  const tmp = DATA_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify([...guests.values()], null, 1));
  fs.renameSync(tmp, DATA_FILE);
}

// ---- validation: never trust the client ----
const ID_RE = /^[a-f0-9]{32}$/;
const clean = (s, n) => String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f<>]/g, '').replace(/\s+/g, ' ').trim().slice(0, n);
function cleanItems(a) {
  if (!Array.isArray(a)) return [];
  const seen = new Set(), out = [];
  for (const it of a.slice(0, 40)) {
    if (!it || typeof it !== 'object') continue;
    const k = clean(it.k, 60).toLowerCase(), l = clean(it.l, 60);
    if (!k || !l || seen.has(k)) continue;
    seen.add(k); out.push({ k, l });
  }
  return out;
}
const yn = v => (v === 'yes' || v === 'no') ? v : null;

// public numbers only: counts per item and head count. Names and answers stay private.
function publicState() {
  const items = {};
  for (const kind of KINDS) {
    const m = new Map();
    for (const g of guests.values()) for (const it of g[kind] || []) {
      const e = m.get(it.k) || { k: it.k, n: 0, ls: new Map() };
      e.n++; e.ls.set(it.l, (e.ls.get(it.l) || 0) + 1); m.set(it.k, e);
    }
    items[kind] = [...m.values()].map(e => {
      let l = '', best = 0; for (const [x, c] of e.ls) if (c > best) { l = x; best = c; }
      return { k: e.k, l, n: e.n };
    });
  }
  return { count: guests.size, items, pay: !!(MOLLIE_KEY && PUBLIC_URL) || !!PAYMENT_URL, price: PRICE, payFirst: LINK_MODE(), payUrl: LINK_MODE() ? PAYMENT_URL : '', altOn: LINK_MODE(), altText: LINK_MODE() ? ALT_PAY : '' };
}
const ownView = g => ({ id: g.id, name: g.name, alc: g.alc, weed: g.weed, alcohol: g.alcohol, soft: g.soft, food: g.food, paid: !!(g.paid || g.claimed), chatUrl: CHAT_URL });

// ---- Mollie (iDEAL) ----
async function mollie(p, opts = {}) {
  const r = await fetch(MOLLIE_BASE + p, { ...opts, headers: { authorization: 'Bearer ' + MOLLIE_KEY, 'content-type': 'application/json' } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.detail || ('Mollie HTTP ' + r.status));
  return j;
}
async function createPayment(g) {
  const body = {
    amount: { currency: 'EUR', value: PRICE }, description: 'New Year\'s Eve', method: 'ideal',
    redirectUrl: PUBLIC_URL + '/?paid=1', metadata: { guestId: g.id }
  };
  if (/^https:\/\//.test(PUBLIC_URL)) body.webhookUrl = PUBLIC_URL + '/api/mollie-webhook';
  const p = await mollie('/payments', { method: 'POST', body: JSON.stringify(body) });
  g.paymentId = p.id; persist();
  return p._links.checkout.href;
}
async function refreshPayment(g) { // ask Mollie, so it works even if the webhook never reaches us
  if (!MOLLIE_KEY || !g.paymentId || g.paid) return;
  try { const p = await mollie('/payments/' + encodeURIComponent(g.paymentId)); if (p.status === 'paid') { g.paid = true; persist(); } } catch (e) { /* try next time */ }
}

// ---- http helpers ----
const MIME = { '.html': 'text/html; charset=utf-8', '.png': 'image/png', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8' };
function send(res, code, body, headers = {}) {
  res.writeHead(code, { 'cache-control': 'no-store', ...headers });
  res.end(body);
}
const json = (res, code, obj) => send(res, code, JSON.stringify(obj), { 'content-type': 'application/json; charset=utf-8' });
function readBody(req, limit = 16384) {
  return new Promise((resolve, reject) => {
    let n = 0; const chunks = [];
    req.on('data', c => { n += c.length; if (n > limit) { reject(Object.assign(new Error('too large'), { code: 413 })); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}
async function readJson(req) { try { return JSON.parse(await readBody(req) || '{}'); } catch (e) { throw Object.assign(new Error('bad json'), { code: e.code || 400 }); } }
const hits = new Map();
function limited(ip) {
  const now = Date.now(), w = (hits.get(ip) || []).filter(t => now - t < 60000); w.push(now); hits.set(ip, w); return w.length > 90;
}
setInterval(() => { const now = Date.now(); for (const [ip, w] of hits) if (!w.some(t => now - t < 60000)) hits.delete(ip); }, 60000).unref();
const clientIp = req => (E.TRUST_PROXY === '1' && String(req.headers['x-forwarded-for'] || '').split(',')[0].trim()) || req.socket.remoteAddress || '?';
const eqKey = (a, b) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y); };
// Inside Home Assistant, the panel (ingress) is reached through HA's own login, so those requests need no key. Only the ingress gateway address counts,
// not a header a guest could send themselves.
const viaIngress = req => E.INGRESS === '1' && /(^|:)172\.30\.32\.2$/.test(req.socket.remoteAddress || '');
const isAdmin = (req, url) => viaIngress(req) || ADMIN_KEY && eqKey(req.headers['x-admin-key'] || url.searchParams.get('key') || '', ADMIN_KEY);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function secure(res) {
  res.setHeader('x-content-type-options', 'nosniff');
  res.setHeader('referrer-policy', 'no-referrer');
  res.setHeader('x-frame-options', 'DENY');
  res.setHeader('content-security-policy', "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
}
function serveStatic(res, pathname) {
  let rel; try { rel = decodeURIComponent(pathname); } catch (e) { return send(res, 400, 'bad path'); }
  const file = path.normalize(path.join(PUBLIC_DIR, rel === '/' ? 'index.html' : rel));
  if (!file.startsWith(PUBLIC_DIR + path.sep)) return send(res, 403, 'forbidden');
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) return send(res, 404, 'not found', { 'content-type': 'text/plain' });
    const ext = path.extname(file);
    res.writeHead(200, { 'content-type': MIME[ext] || 'application/octet-stream', 'cache-control': ext === '.png' || ext === '.woff2' ? 'public, max-age=86400' : 'no-cache' });
    fs.createReadStream(file).pipe(res);
  });
}

// ---- admin ----
const rootName = g => { const r = g.rootId && guests.get(g.rootId); return r && r.id !== g.invitedById ? r.name : ''; };   // only shown when it differs from who invited them
function adminPage(key) {
  const st = publicState();
  const rows = [...guests.values()].sort((a, b) => a.at - b.at).map(g => `<tr><td>${esc(g.name)}</td><td>${esc(g.invitedBy || '')}</td><td>${esc(rootName(g))}</td><td>${g.alc === 'yes' ? esc((g.alcohol || []).map(i => i.l).join(', ')) : '<i>no alcohol</i>'}</td><td>${esc((g.soft || []).map(i => i.l).join(', '))}</td><td>${esc((g.food || []).map(i => i.l).join(', '))}</td><td>${g.weed === 'yes' ? '🌿' : ''}</td><td>${g.paid ? '✅' : g.claimed ? `🔗 ${g.alt ? 'pays another way' : 'clicked'} <button data-ok="${esc(g.id)}">verified</button>` : ''}</td><td><button data-id="${esc(g.id)}">delete</button></td></tr>`).join('');
  const tot = kind => st.items[kind].sort((a, b) => b.n - a.n).map(i => `${esc(i.l)} <b>${i.n}</b>`).join(' · ') || '-';
  return `<!doctype html><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>NYE admin</title>
<style>body{font:15px system-ui;margin:1.5rem;background:#111;color:#eee}table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid #333;padding:.4rem .6rem;text-align:left;vertical-align:top}a{color:#6cf}button{cursor:pointer}</style>
<h1>${st.count} guests · ${[...guests.values()].filter(g => g.paid).length} verified · ${[...guests.values()].filter(g => !g.paid && g.claimed).length} clicked the link · ${[...guests.values()].filter(g => g.weed === 'yes').length} 🌿</h1>
<p><b>Alcohol:</b> ${tot('alcohol')}</p><p><b>Soft:</b> ${tot('soft')}</p><p><b>Food:</b> ${tot('food')}</p>
<p><a href="admin.csv?key=${encodeURIComponent(key)}">download CSV</a> · <a href="index.html">guest page</a></p>
<table><tr><th>Name<th>Invited by<th>Counts against<th>Alcohol<th>Soft<th>Food<th>Weed<th>Paid<th></tr>${rows}</table>
<script>document.querySelectorAll('button[data-ok]').forEach(b=>b.onclick=async()=>{await fetch('api/admin/verify',{method:'POST',headers:{'content-type':'application/json','x-admin-key':new URLSearchParams(location.search).get('key')||''},body:JSON.stringify({id:b.dataset.ok})});location.reload()});
document.querySelectorAll('button[data-id]').forEach(b=>b.onclick=async()=>{if(!confirm('Delete this guest?'))return;
await fetch('api/admin/delete',{method:'POST',headers:{'content-type':'application/json','x-admin-key':new URLSearchParams(location.search).get('key')||''},body:JSON.stringify({id:b.dataset.id})});location.reload()})</script>`;
}
function csv() {
  const q = v => '"' + String(v).replace(/"/g, '""') + '"';
  return ['name,invited_by,counts_against,alcohol,soft,food,weed,paid', ...[...guests.values()].sort((a, b) => a.at - b.at).map(g =>
    [g.name, g.invitedBy || '', rootName(g), (g.alcohol || []).map(i => i.l).join('; '), (g.soft || []).map(i => i.l).join('; '), (g.food || []).map(i => i.l).join('; '), g.weed, g.paid ? 'yes' : g.claimed ? (g.alt ? 'other way' : 'clicked') : 'no'].map(q).join(','))].join('\n');
}

// ---- who invited you ----
const nn = s => String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
function lev(a, b) {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++)
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}
const tolerance = n => n <= 2 ? 0 : n <= 5 ? 1 : n <= 9 ? 2 : 3;      // typos allowed, by length of the name it is compared with
// Everyone on the list can vouch for at most MAX_INVITES people. The hosts and the whitelist have no limit. Each guest remembers who invited them.
const MAX_INVITES = 2;
const pubId = g => crypto.createHash('sha256').update(g.id).digest('hex').slice(0, 12);      // a public handle: the real id is a secret and never leaves the server
// Invites are counted per top person, the one who came in through a host or the whitelist. A +1 they bring, and anyone that +1 brings in turn, all count against that top person.
const rootOf = g => g.rootId || g.id;
const invitees = g => { const r = rootOf(g); let n = 0; for (const x of guests.values()) if (x.rootId === r) n++; return n; };
function inviterCands() {
  const out = [];
  for (const h of HOSTS) out.push({ key: nn(h), name: h, ref: 'h:' + h });
  for (const w of INVITERS) out.push({ key: nn(w), name: w, ref: 'h:' + w });
  out.push({ key: 'deejay', name: 'DJ', ref: 'h:DJ' });
  for (const g of guests.values()) {
    const add = k => { if (k) out.push({ key: k, name: g.name, ref: 'g:' + pubId(g), g }); };
    add(nn(g.name)); for (const t of String(g.name).split(/\s+/)) if (nn(t).length >= 3) add(nn(t));
  }
  return out;
}
function matchInviter(q) {                                              // -> { c } (a usable inviter), { full: true }, or null
  const raw = String(q || '').slice(0, 80), whole = nn(raw);
  if (whole.length < 2) return null;
  const toks = raw.split(/[\s,;&/+]+/).map(nn).filter(t => t.length >= 2);
  const cands = inviterCands();
  // best match wins: a whole name ("Mia (demo)") before single words, and the smallest number of typos before looser matches.
  // Among equally good matches (two guests called John) the first one that still has room is used; if the best ones are all full, it is full.
  const find = terms => {
    let best = 9, hits = new Map();
    for (const c of cands) for (const t of terms) {
      const d = lev(t, c.key); if (d > tolerance(c.key.length)) continue;
      if (d < best) { best = d; hits = new Map(); }
      if (d === best) hits.set(c.ref, c);
    }
    return hits;
  };
  for (const terms of [[whole], toks]) {
    const hits = find(terms);
    if (!hits.size) continue;
    for (const c of hits.values()) if (!c.g || invitees(c.g) < MAX_INVITES) return { c };
    return { full: true };
  }
  return null;
}
function resolveRef(ref, selfId) {                                       // re-checked when someone actually signs up, so two people cannot both take the last slot
  ref = String(ref || '');
  if (ref.startsWith('h:')) { const n = ref.slice(2); return [...HOSTS, ...INVITERS, 'DJ'].includes(n) ? { name: n, id: null, rootId: null } : null; }
  if (ref.startsWith('g:')) { for (const g of guests.values()) if (pubId(g) === ref.slice(2) && g.id !== selfId && invitees(g) < MAX_INVITES) return { name: g.name, id: g.id, rootId: rootOf(g) }; }
  return null;
}

// ---- routes ----
const server = http.createServer(async (req, res) => {
  try {
    secure(res);
    const url = new URL(req.url, 'http://localhost'), p = url.pathname, m = req.method;
    if (p.startsWith('/api/') && limited(clientIp(req))) return json(res, 429, { error: 'slow down' });

    if (p === '/api/state' && m === 'GET') return json(res, 200, publicState());

    if (p === '/api/invite' && m === 'POST') {
      const b = await readJson(req);
      const m = matchInviter(b.q);
      return json(res, 200, m && m.c ? { ok: true, ref: m.c.ref } : { ok: false, full: !!(m && m.full) });
    }

    if (p === '/api/me' && m === 'GET') {
      const id = url.searchParams.get('id') || '';
      const g = ID_RE.test(id) && guests.get(id);
      if (!g) return json(res, 404, { error: 'not found' });
      await refreshPayment(g);
      return json(res, 200, ownView(g));
    }

    if (p === '/api/guest' && m === 'POST') {
      const b = await readJson(req);
      const id = String(b.id || '');
      if (!ID_RE.test(id)) return json(res, 400, { error: 'bad id' });
      const name = clean(b.name, 60), alc = yn(b.alc), weed = yn(b.weed);
      if (!name || !alc || !weed) return json(res, 400, { error: 'name, alc and weed are required' });
      const prev = guests.get(id);
      const inv = prev ? null : resolveRef(b.ref, id);
      if (!prev && !inv) return json(res, 403, { error: 'invite' });
      if (!prev && LINK_MODE() && !clicks.has(id)) return json(res, 402, { error: 'pay first' });
      if (!prev && guests.size >= MAX_GUESTS) return json(res, 409, { error: 'full' });
      const g = {
        ...(prev || {}), ...(inv ? { invitedBy: inv.name, invitedById: inv.id, rootId: inv.rootId } : {}), ...(clicks.has(id) && !(prev && prev.claimed) ? { claimed: clicks.get(id) } : {}), ...(altIds.has(id) ? { alt: true } : {}), id, name, alc, weed, at: prev ? prev.at : Date.now(),
        alcohol: alc === 'yes' ? cleanItems(b.alcohol) : [], soft: cleanItems(b.soft), food: cleanItems(b.food)
      };
      guests.set(id, g); persist();
      return json(res, 200, ownView(g));
    }

    if (p === '/api/pay' && m === 'POST') {
      const b = await readJson(req);
      if (LINK_MODE() && ID_RE.test(String(b.id || ''))) {                 // link mode: payment comes first, before the guest exists
        const at = clicks.get(b.id) || Date.now(); clicks.set(b.id, at);
        if (b.alt === true) altIds.add(b.id);                              // "can't use Tikkie": same good-faith rule, but flagged so you know to sort it out
        const g0 = guests.get(b.id); if (g0 && !g0.claimed) { g0.claimed = at; if (altIds.has(b.id)) g0.alt = true; persist(); }
        return json(res, 200, { url: b.alt === true ? '' : PAYMENT_URL });
      }
      const g = ID_RE.test(String(b.id || '')) && guests.get(b.id);
      if (!g) return json(res, 404, { error: 'sign up first' });
      if (g.paid) return json(res, 200, { paid: true });
      if (MOLLIE_KEY && PUBLIC_URL) { try { return json(res, 200, { url: await createPayment(g) }); } catch (e) { console.error('mollie:', e.message); return json(res, 502, { error: 'payment provider error' }); } }
      if (PAYMENT_URL) { if (!g.claimed) { g.claimed = Date.now(); persist(); } return json(res, 200, { url: PAYMENT_URL }); }   // good faith: opening the link counts as paid, you verify in /admin
      return json(res, 404, { error: 'payments not configured' });
    }

    if (p === '/api/mollie-webhook' && m === 'POST') { // Mollie posts "id=tr_xxx"; we re-fetch the payment from Mollie, never trust the body
      const id = new URLSearchParams(await readBody(req)).get('id') || '';
      const g = [...guests.values()].find(x => x.paymentId === id);
      if (g) await refreshPayment(g);
      return send(res, 200, 'ok');
    }

    if (p === '/api/admin/verify' && m === 'POST') {
      if (!isAdmin(req, url)) return json(res, 401, { error: 'no' });
      const b = await readJson(req), g = guests.get(String(b.id || ''));
      if (g) { g.paid = true; persist(); }
      return json(res, 200, { ok: !!g });
    }

    if (p === '/api/admin/delete' && m === 'POST') {
      if (!isAdmin(req, url)) return json(res, 401, { error: 'no' });
      const b = await readJson(req); const ok = guests.delete(String(b.id || '')); persist();
      return json(res, 200, { ok });
    }
    if (p === '/' && m === 'GET' && viaIngress(req)) return send(res, 200, adminPage(''), { 'content-type': 'text/html; charset=utf-8' });   // the Home Assistant panel shows the guest list
    if (p === '/admin' && m === 'GET') { if (!isAdmin(req, url)) return send(res, 404, 'not found'); return send(res, 200, adminPage(url.searchParams.get('key') || ''), { 'content-type': 'text/html; charset=utf-8' }); }
    if (p === '/admin.csv' && m === 'GET') { if (!isAdmin(req, url)) return send(res, 404, 'not found'); return send(res, 200, csv(), { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': 'attachment; filename="nye-guests.csv"' }); }

    if (p.startsWith('/api/')) return json(res, 404, { error: 'no such endpoint' });
    if (m !== 'GET' && m !== 'HEAD') return send(res, 405, 'method not allowed');
    return serveStatic(res, p);
  } catch (e) {
    if (e.code === 413) return json(res, 413, { error: 'too large' });
    if (e.code === 400) return json(res, 400, { error: 'bad request' });
    console.error(e); json(res, 500, { error: 'server error' });
  }
});
server.listen(PORT, HOST, () => console.log(`NYE form on http://${HOST}:${PORT}  guests=${guests.size}  admin=${ADMIN_KEY ? 'on' : 'off'}  pay=${MOLLIE_KEY && PUBLIC_URL ? 'mollie' : PAYMENT_URL ? 'link' : 'off'}`));
module.exports = server;
