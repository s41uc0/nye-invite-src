#!/usr/bin/env node
// Walks through the invite rules and prints what happens.
//   node test/invites.js                                      starts its own throwaway server (nothing of yours is touched)
//   node test/invites.js --seed --url http://localhost:8080  adds a few demo guests ("... (demo)") to a running server so you can try the rules by hand
//   node test/invites.js --unseed --url http://localhost:8080 --admin-key KEY   removes them again
//   node test/invites.js --url http://localhost:8080 --admin-key KEY
//                                                             runs against a running server; the TEST guests it adds are deleted again
// A group is a top person (invited by a host) plus everyone below them, at most 3 people.
const { spawn } = require('child_process');
const os = require('os'), fs = require('fs'), path = require('path'), crypto = require('crypto');
const arg = n => { const i = process.argv.indexOf(n); return i > 0 ? process.argv[i + 1] : ''; };
let base = arg('--url').replace(/\/+$/, ''), key = arg('--admin-key'), child = null, tmp = null;
const made = [];            // ids of the guests this script created
let bad = 0;

const post = async (p, body, headers = {}) => {
  const r = await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
  return { status: r.status, json: await r.json().catch(() => ({})) };
};
const ask = async q => (await post('/api/invite', { q })).json;
const expect = (label, ok, extra = '') => { if (!ok) bad++; console.log(`  ${ok ? '✓' : '✗'} ${label}${extra ? '  ' + extra : ''}`); };

// someone signs up, invited by `who` (a host name, or the name of a guest who is on the list)
async function join(name, who, plain) {
  const inv = await ask(who);
  if (!inv.ok) return { ok: false, why: inv.full ? 'their invites are used up' : 'unknown inviter' };
  const id = crypto.randomBytes(16).toString('hex');
  await post('/api/pay', { id }).catch(() => {});                 // with a plain payment link the sign-up needs the link to have been opened first
  const r = await post('/api/guest', { id, ref: inv.ref, name: plain ? name : 'TEST ' + name, alc: 'no', weed: 'no', sleep: 'yes', bring: ['pillow', 'bogus'] });
  if (r.status === 200) { made.push(id); return { ok: true }; }
  return { ok: false, why: r.json.error || 'HTTP ' + r.status };
}
const canInvite = async name => !!(await ask('TEST ' + name)).ok;

async function seed() {
  const probe = await ask('Scott');
  if (!probe.ref) { console.error('That server is running an older version of the code (it does not know the invite groups yet). Restart it first, then run this again.'); process.exit(3); }
  console.log('Seeding ' + base + '\n');
  const rows = [['Lotte (demo)', 'Scott'], ['Bram (demo)', 'Lotte (demo)'], ['Mila (demo)', 'Didier'], ['Noor (demo)', 'Mila (demo)'], ['Omar (demo)', 'Mila (demo)']];
  for (const [name, who] of rows) { const r = await join(name.replace(/^TEST /, ''), who, true); console.log(`  ${r.ok ? '✓' : '✗'} ${name}, invited by ${who}${r.ok ? '' : '  (' + r.why + ')'}`); }
  console.log('\nTry it on the invite page:\n  "lotte" or "bram"   works: that group has 2 of 3, so there is room for one more\n  "mila", "noor" or "omar"   refused: that group is full (3 of 3)\n  "scott" or "didier"   always works (hosts)\n  "scot", "mari"...   spelling mistakes are forgiven\nThe demo guests count in the totals. Remove them with: node test/invites.js --unseed --url ' + base + ' --admin-key YOUR_KEY');
}
async function unseed() {
  const html = await (await fetch(base + '/admin?key=' + encodeURIComponent(key))).text();
  const rows = [...html.matchAll(/<tr><td>([^<]*)<\/td>.*?data-id="([^"]+)"/g)].filter(m => /\(demo\)$/.test(m[1]));
  for (const m of rows) { await post('/api/admin/delete', { id: m[2] }, { 'x-admin-key': key }); console.log('  removed ' + m[1]); }
  console.log(rows.length ? '\nDone.' : 'No demo guests found.');
}
async function main() {
  if (base && !process.argv.includes('--unseed') && !process.argv.includes('--seed') && !(await ask('Scott')).ref) { console.error('That server is running an older version of the code. Restart it first, then run this again.'); process.exit(3); }
  if (process.argv.includes('--seed')) { if (!base) { console.error('Give the server with --url'); process.exit(2); } return seed(); }
  if (process.argv.includes('--unseed')) { if (!base || !key) { console.error('Needs --url and --admin-key'); process.exit(2); } return unseed(); }
  if (!base) {                                                    // throwaway server
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nye-test-'));
    const port = 34000 + Math.floor(Math.random() * 900);
    key = 'test-key'; base = 'http://127.0.0.1:' + port;
    child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT: String(port), HOST: '127.0.0.1', DATA_FILE: path.join(tmp, 'g.json'), ADMIN_KEY: key, MOLLIE_API_KEY: '', PAYMENT_URL: '' }, stdio: 'ignore' });
    for (let i = 0; i < 40; i++) { try { await fetch(base + '/api/state'); break; } catch (e) { await new Promise(r => setTimeout(r, 100)); } }
    console.log('Using a throwaway server on ' + base + '\n');
  } else {
    if (!key) { console.error('Against a running server I need --admin-key, so the test guests can be removed afterwards.'); process.exit(2); }
    console.log('Using ' + base + ' (test guests are called "TEST ..." and are deleted at the end)\n');
  }

  console.log('1. A chain: host > John > Abe > Sarah');
  expect('John joins, invited by Scott (a host)', (await join('John', 'Scott')).ok);
  expect('John can still invite', await canInvite('John'));
  expect('Abe joins, invited by John', (await join('Abe', 'TEST John')).ok);
  expect('Abe can still invite', await canInvite('Abe'));
  expect('Sarah joins, invited by Abe', (await join('Sarah', 'TEST Abe')).ok, '(John + Abe + Sarah = a full group of 3)');
  for (const n of ['John', 'Abe', 'Sarah']) expect(n + ' can not invite anyone any more', !(await canInvite(n)));
  const late = await join('Late', 'TEST Sarah');
  expect('someone trying to join through Sarah is refused', !late.ok, late.why ? '(' + late.why + ')' : '');

  console.log('\n2. A fan: host > Mia > Noor and Omar');
  expect('Mia joins (invited by Didier, a host)', (await join('Mia', 'Didier')).ok);
  expect('Noor joins, invited by Mia', (await join('Noor', 'TEST Mia')).ok);
  expect('Omar joins, invited by Mia', (await join('Omar', 'TEST Mia')).ok);
  for (const n of ['Mia', 'Noor', 'Omar']) expect(n + ' can not invite anyone any more', !(await canInvite(n)));

  console.log('\n3. A group that is not full: host > Pim > Quin');
  expect('Pim joins', (await join('Pim', 'Scott')).ok);
  expect('Quin joins, invited by Pim', (await join('Quin', 'TEST Pim')).ok);
  expect('Pim and Quin can still bring one more', (await canInvite('Pim')) && (await canInvite('Quin')));

  console.log('\n4. Hosts and the whitelist have no limit');
  let n = 0; for (const who of ['Scott', 'Scott', 'Scott', 'Didier', 'Didier', 'DJ', 'kiz']) if ((await join('Free' + ++n, who)).ok) n += 0; else n = -99;
  expect('seven people join through hosts and the whitelist', n === 7);

  console.log('\n5. Spelling mistakes are fine');
  expect('"scot" is accepted as Scott', (await ask('scot')).ok);
  expect('"test pimm" finds Pim', (await ask('test pimm')).ok);
  expect('a stranger is turned away', !(await ask('Napoleon')).ok);

  if (key) {                                                      // show the saved tree, then clean up
    const csv = await (await fetch(base + '/admin.csv?key=' + encodeURIComponent(key))).text();
    console.log('\nWhat the server saved (name, invited by, counts against):');
    for (const l of csv.split('\n').slice(1)) { const c = l.match(/"([^"]*)"/g); if (c && /^"TEST /.test(c[0])) console.log('  ' + c.slice(0, 3).map(x => x.replace(/"/g, '') || '-').join('  |  ')); }
  }
}

(async () => {
  try { await main(); } catch (e) { console.error(e); bad++; }
  if (key && !process.argv.includes('--unseed') && !process.argv.includes('--seed')) {
    // delete what we made (against a running server too)
    const guestIds = made.slice();
    for (const id of guestIds) await post('/api/admin/delete', { id }, { 'x-admin-key': key }).catch(() => {});
  }
  if (child) child.kill();
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
  console.log(bad ? `\n${bad} check(s) failed` : '\nAll checks passed');
  process.exit(bad ? 1 : 0);
})();
