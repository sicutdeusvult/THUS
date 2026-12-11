// The server's routes, against a server started for the test with its own empty data directory.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server.mjs';
import { isWallet, base58Decode } from '../server/store.mjs';

let base, app, dir;
const get = async p => { const r = await fetch(base + p); return { status: r.status, body: r.headers.get('content-type')?.includes('json') ? await r.json() : await r.text(), headers: r.headers }; };
const post = async (p, body) => { const r = await fetch(base + p, { method: 'POST', headers: { 'content-type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) }); return { status: r.status, body: await r.json() }; };
const WALLET_A = '7xKXtg2CW87d97TXJSDpbD5jBkheTqA83TZRuJosgAsU', WALLET_B = '9WzDXwBbmkg8ZTbNMqUxvQRAyrZzDsGYdLVL9zYtAWWM';
const launch = (over = {}) => ({ name: 'Test Coin', ticker: 'TEST', tax: 200, shield: 10, guard: 200, shares: [{ wallet: WALLET_A, weight: 3 }, { wallet: WALLET_B, weight: 1 }], creator: WALLET_A, description: 'A coin made by a test.', ...over });

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'thus-data-'));
  app = await createApp({ env: { ...process.env, THUS_CHAIN: 'preview', THUS_DATA_DIR: dir, THUS_SAMPLES: '1', THUS_LINK_X: 'https://x.com/example', THUS_LINK_GITHUB: 'javascript:alert(1)' } });
  await new Promise(r => app.server.listen(0, r)); base = `http://127.0.0.1:${app.server.address().port}`;
});
after(() => { app.server.close(); });

test('an address is base58 for exactly 32 bytes', () => {
  assert.equal(isWallet(WALLET_A), true); assert.equal(isWallet('So11111111111111111111111111111111111111112'), true);
  assert.equal(isWallet('not-a-wallet'), false); assert.equal(isWallet('1111'), false); assert.equal(base58Decode('0OIl'), null);
});

test('config: preview mode, the menus from Lean, the kernel that answers, and only https links', async () => {
  const { status, body } = await get('/api/config'); assert.equal(status, 200);
  assert.equal(body.mode, 'preview'); assert.equal(body.menu.block0Bps, 8800); assert.equal(body.creatorSideBps, 8000);
  assert.ok(['lean', 'mirror'].includes(body.kernel.backend)); assert.equal(body.proofs.counts.proven, body.proofs.counts.theorems);
  assert.deepEqual(body.links, { x: 'https://x.com/example', github: '', telegram: '' });
});

test('check: a launch stated well comes back with its plan, its numbers and its certificate', async () => {
  const { status, body } = await post('/api/check', launch()); assert.equal(status, 200); assert.equal(body.ok, true);
  assert.deepEqual(body.launch.shares, [3, 1]); assert.deepEqual(body.plan.shares, [7500, 2500]); assert.equal(body.plan.schedule[0], 880_000_000);
  assert.equal(body.plan.guardCap, 20_000_000_000_000); assert.match(body.certificate, /theorem proven : Promises launch := thus launch stated/);
  const bad = await post('/api/check', launch({ tax: 123 })); assert.equal(bad.body.ok, false); assert.equal(bad.body.certificate, undefined);
});

test('check: what is not a launch is refused in words', async () => {
  assert.equal((await post('/api/check', '{not json')).status, 400); assert.equal((await post('/api/check', '[1,2]')).status, 400);
  assert.equal((await post('/api/check', launch({ tax: -1 }))).status, 400); assert.equal((await post('/api/check', launch({ shares: Array(40).fill(1) }))).status, 400);
  assert.equal((await post('/api/check', { big: 'x'.repeat(40_000) })).status, 413);
});

test('launch: listed only when the check passes, then read back whole', async () => {
  const made = await post('/api/coins', launch()); assert.equal(made.status, 201); const c = made.body;
  assert.match(c.id, /^test-[a-z0-9]{6}$/); assert.equal(c.mode, 'preview'); assert.equal(c.creator, WALLET_A); assert.deepEqual(c.wallets, [WALLET_A, WALLET_B]);
  const one = await get(`/api/coins/${c.id}`); assert.equal(one.status, 200); assert.deepEqual(one.body, c);
  const cert = await get(`/api/coins/${c.id}/certificate.lean`); assert.equal(cert.status, 200); assert.equal(cert.body, c.certificate); assert.match(cert.headers.get('content-disposition'), /TEST\.lean/);
  const list = await get('/api/coins?q=test'); assert.equal(list.body.coins.length, 1); assert.equal(list.body.coins[0].id, c.id);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'coins.json'), 'utf8')).coins.length, 1);
});

test('launch: refused when it is not stated well, or names a wallet that is not one, or names one twice', async () => {
  const bad = await post('/api/coins', launch({ guard: 300 })); assert.equal(bad.status, 422); assert.equal(bad.body.check.ok, false);
  assert.equal((await post('/api/coins', launch({ shares: [{ wallet: 'nope', weight: 1 }] }))).status, 400);
  assert.equal((await post('/api/coins', launch({ shares: [{ wallet: WALLET_A, weight: 1 }, { wallet: WALLET_A, weight: 1 }] }))).status, 400);
  assert.equal((await post('/api/coins', launch({ creator: 'nope' }))).status, 400);
  assert.equal((await get('/api/coins?q=test')).body.coins.length, 1);
});

test('the samples are real checks, marked as samples, and never written to the list', async () => {
  const { body } = await get('/api/coins'); const samples = body.coins.filter(c => c.sample); assert.equal(samples.length, 4);
  const one = await get(`/api/coins/${samples[0].id}`); assert.equal(one.body.sample, true); assert.match(one.body.certificate, /import Thus/);
  assert.ok(!fs.readFileSync(path.join(dir, 'coins.json'), 'utf8').includes('Sample Coin'));
});

test('proofs: the modules, the promises and a source, and no file outside the list', async () => {
  const { body } = await get('/api/proofs'); assert.ok(body.checked); assert.equal(body.modules[0].id, 'block0'); assert.ok(body.promises.length >= 20);
  /* which Lean checked, the official one behind it, and whether a certificate is checked by that toolchain alone: the site prints its lines from these, and the config carries the same */
  assert.match(body.checked.toolchain, /^[\w-]+\/[\w-]+:v\d/); assert.ok(body.checked.official === null || /^leanprover\/lean4:v\d/.test(body.checked.official)); assert.ok(body.checked.library === null || typeof body.checked.library.inToolchain === 'boolean');
  assert.equal(body.counts.theorems, body.modules.reduce((n, m) => n + m.theorems.length, 0)); assert.ok(body.modules.find(m => m.id === 'basic').theorems.some(t => t.short === 'sumTo_zero' && t.proven && t.words === ''));
  assert.deepEqual((await get('/api/config')).body.proofs.checked, body.checked);
  const src = await get('/api/proofs/source?file=Thus/Launch.lean'); assert.match(src.body.text, /theorem thus/);
  assert.equal((await get('/api/proofs/source?file=../server.mjs')).status, 404);
});

test('unknown routes answer in JSON, and the site falls back to its index', async () => {
  assert.equal((await get('/api/nothing')).status, 404); assert.equal((await get('/api/coins/none-aaaaaa')).status, 404);
  const page = await get('/coin/whatever'); assert.ok([200, 503].includes(page.status)); assert.equal(page.headers.get('x-frame-options'), 'DENY');
  /* the page of a Lean source is the app, although its address ends like a file's; a file that is not there is not */
  assert.equal((await get('/proofs/source/Thus/Launch.lean')).status, page.status);
  if (page.status === 200) assert.equal((await get('/assets/nothing.js')).status, 404);
  assert.equal((await get('/%E0%A4%A')).status, page.status === 200 ? 400 : 503);
});

test('a preview launches nothing on a chain, so it watches no programs and keeps no nightly record', async () => {
  const programs = await get('/api/programs'); assert.equal(programs.status, 404); assert.match(programs.body.error, /preview/);
  assert.deepEqual((await get('/api/nightly')).body, { enabled: false, latest: null, nights: [] });
  const handed = await fetch(`${base}/api/nightly`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer a-token-of-more-than-24-characters' }, body: '{"v":1}' }); assert.equal(handed.status, 404);
  assert.equal((await get('/api/certificates/' + '0'.repeat(64) + '.lean')).status, 404); assert.equal((await get('/api/config')).body.chain, null);
});

test('Farm status is unavailable in preview and exposes no POST route', async () => {
  const response = await get('/api/farm/status');
  assert.equal(response.status, 503);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(response.body, { depositsEnabled: false, error: 'Farm status unavailable' });
  assert.equal((await post('/api/farm/status', {})).status, 404);
  for (const action of ['position','prepare','submit','receipt','bootstrap']) {
    assert.equal((await post('/api/farm/' + action, {})).status, 404);
    assert.equal((await get('/api/farm/' + action)).status, 404);
  }
});
