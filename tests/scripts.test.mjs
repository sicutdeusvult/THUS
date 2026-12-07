// The operator scripts, where no chain is needed: what they say when the address they are given is not a running THUS server. These run on
// every platform (the chain tests, which run the same scripts against Meteora's programs, need the local chain and skip on Windows).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Keypair } from '@solana/web3.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const run = (script, argv) => new Promise(resolve => { const c = spawn(process.execPath, [path.join(ROOT, 'scripts', script), ...argv], { cwd: ROOT, env: { ...process.env, THUS_PAUSE_MS: '1' } }); let out = ''; c.stdout.on('data', d => { out += d; }); c.stderr.on('data', d => { out += d; }); c.on('close', code => resolve({ code, out })); });
const serve = handler => new Promise(resolve => { const s = http.createServer(handler); s.listen(0, '127.0.0.1', () => resolve({ url: `http://127.0.0.1:${s.address().port}`, close: () => new Promise(r => s.close(r)) })); });
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'thus-scripts-')); const keyFile = path.join(dir, 'payer.json'); const payer = Keypair.generate(); fs.writeFileSync(keyFile, JSON.stringify([...payer.secretKey]));
const address = payer.publicKey.toBase58();
/* every script, as an operator would first try it */
const tries = url => [['create-configs.mjs', ['--url', url, '--payer', address, '--dry']], ['create-configs.mjs', ['--url', url, '--keypair', keyFile, '--mainnet']], ['rehearse.mjs', ['--url', url, '--keypair', keyFile]], ['claim-fees.mjs', ['--url', url, '--keypair', keyFile, '--dry']]];

test('a script pointed at an address where something else answers says so in words, and signs nothing', async () => {
  /* a placeholder site: a page for every path, as a parked domain or a host's own page gives */
  const page = await serve((_req, res) => { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end('<!doctype html><title>Coming soon</title>'); });
  /* a site that answers 404 with a page of its own */
  const missing = await serve((_req, res) => { res.writeHead(404, { 'content-type': 'text/html' }); res.end('<h1>Not found</h1>'); });
  try {
    for (const site of [page, missing]) for (const [script, argv] of tries(site.url)) {
      const r = await run(script, argv); assert.equal(r.code, 1, `${script}: ${r.out}`);
      assert.match(r.out, /answered( 404)?, but not the way a THUS server does: \/api\/(config|fees) is not JSON there\. THUS is not running at that address/, `${script}: ${r.out}`);
      assert.doesNotMatch(r.out, /TypeError|at file:|Cannot read properties/, `${script} must not fall over: ${r.out}`);
    }
  } finally { await page.close(); await missing.close(); }
});

test('a script pointed at an older THUS, or at nothing at all, says which', async () => {
  /* a THUS 0.1 preview answered /api/config in JSON, and did not say whether it was on chain */
  const old = await serve((req, res) => { res.writeHead(req.url.startsWith('/api/config') ? 200 : 404, { 'content-type': 'application/json' }); res.end(JSON.stringify(req.url.startsWith('/api/config') ? { menu: { taxMenu: [100] }, kernel: { backend: 'mirror' } } : { error: 'not found' })); });
  try {
    for (const [script, argv] of tries(old.url).slice(0, 3)) { const r = await run(script, argv); assert.equal(r.code, 1, r.out); assert.match(r.out, /is not a THUS 0\.2 server/, `${script}: ${r.out}`); assert.doesNotMatch(r.out, /TypeError/); }
    const fees = await run('claim-fees.mjs', ['--url', old.url, '--keypair', keyFile, '--dry']); assert.equal(fees.code, 1); assert.match(fees.out, /not found/);
  } finally { await old.close(); }
  for (const [script, argv] of tries('http://127.0.0.1:9')) { const r = await run(script, argv); assert.equal(r.code, 1, r.out); assert.match(r.out, /http:\/\/127\.0\.0\.1:9 did not answer \(.*\)\. Is the THUS server running there\?/, `${script}: ${r.out}`); assert.doesNotMatch(r.out, /TypeError/); }
  /* and with no address at all, how to call it */
  for (const script of ['create-configs.mjs', 'rehearse.mjs', 'claim-fees.mjs']) { const r = await run(script, []); assert.equal(r.code, 1); assert.match(r.out, /name the THUS server: --url https:\/\/your-site/, `${script}: ${r.out}`); }
});

test('a new keypair file: written once, never over another, and what it says fits any cluster', async () => {
  const out = path.join(dir, 'new.json'); const r = await run('new-keypair.mjs', ['--out', out]); assert.equal(r.code, 0, r.out);
  const key = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(fs.readFileSync(out, 'utf8')))); assert.match(r.out, new RegExp(`Address: ${key.publicKey.toBase58()}`));
  assert.match(r.out, /nothing in it, on every cluster/); assert.match(r.out, /create-configs\.mjs --url <your THUS server> --payer <an address holding 0\.05 SOL> --dry/); assert.match(r.out, /it is the wallet/);
  assert.equal(r.out.includes(JSON.stringify([...key.secretKey]).slice(1, 40)), false, 'the key itself is never printed');
  const again = await run('new-keypair.mjs', ['--out', out]); assert.equal(again.code, 1); assert.match(again.out, /is there already, and a keypair file is never written over/);
  assert.equal((await run('new-keypair.mjs', [])).code, 1);
});
