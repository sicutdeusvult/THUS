// The three commands an operator runs, each as its own process the way a terminal runs it, against a THUS server whose chain is the local
// bank on a clock of its own: the doctor (is this machine ready?), the rehearsal (two launches, held to Lean), and the fee wallet's claims.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Keypair, SystemProgram, Transaction } from '@solana/web3.js';
import { createApp } from '../server.mjs';
import { startBank, serveBank } from './helpers/bank.mjs';
import { skip } from './helpers/chain.mjs';
import { operatorSigner, thus, loadKeypair, args, sol } from '../scripts/lib/wallet-file.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url)); const opts = { skip, timeout: 180_000 };
let B, rpc, app, base, tick, dir; const fee = Keypair.generate(), creator = Keypair.generate(); const keyFile = k => { const f = path.join(dir, `${k.publicKey.toBase58().slice(0, 8)}.json`); fs.writeFileSync(f, JSON.stringify([...k.secretKey])); return f; };
/** Run a script as its own process and collect what it prints. The bank lives in this process, so this must not block it. */
const run = (script, argv = [], env = {}) => new Promise(resolve => { const c = spawn(process.execPath, [path.join(ROOT, 'scripts', script), ...argv], { cwd: ROOT, env: { PATH: process.env.PATH, HOME: process.env.HOME, SystemRoot: process.env.SystemRoot, ...env } }); let out = ''; c.stdout.on('data', d => { out += d; }); c.stderr.on('data', d => { out += d; }); c.on('close', code => resolve({ code, out })); });

before(async () => {
  if (skip) return;
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'thus-scripts-')); B = startBank({ blockhashCheck: false, now: Math.floor(Date.now() / 1000) }); /* on this machine's time, as a cluster is: the doctor holds the two clocks to each other */ B.fund(creator.publicKey, 5); B.fund(fee.publicKey, 0.5); rpc = await serveBank(B);
  app = await createApp({ env: { THUS_DATA_DIR: path.join(dir, 'data'), THUS_CHAIN: 'mainnet', THUS_USD: '0', THUS_TAPE_RPS: '1000', THUS_FEE_WALLET: fee.publicKey.toBase58(), THUS_PUBLIC_URL: 'https://thus.example', SOLANA_RPC_URL: rpc.url }, chainOptions: { connection: B.connection, pollMs: 100, log: () => {} } });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${app.server.address().port}`; tick = setInterval(() => B.nextSlot(1), 200);
});
after(async () => { clearInterval(tick); app?.server.close(); await rpc?.close(); });

test('a keypair stays local and signing requires a trusted local preparation for the specific step', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'thus-keys-')); const me = Keypair.generate(); const file = path.join(tmp, 'me.json'); fs.writeFileSync(file, JSON.stringify([...me.secretKey]));
  assert.equal(loadKeypair(file).publicKey.toBase58(), me.publicKey.toBase58()); assert.throws(() => loadKeypair(path.join(tmp, 'none.json')), /cannot be read/); fs.writeFileSync(path.join(tmp, 'bad.json'), '[1,2,3]'); assert.throws(() => loadKeypair(path.join(tmp, 'bad.json')), /is not a keypair/); assert.throws(() => loadKeypair(undefined), /name the keypair file/);
  const hand = (payer, ...ixs) => { const tx = new Transaction().add(...ixs); tx.feePayer = payer; tx.recentBlockhash = 'GfVcyD4kkTrj4bKc7WA9sZCin9JDbdT4Zkd3EittNR1W'; return tx.serialize({ requireAllSignatures: false, verifySignatures: false }).toString('base64'); };
  const transfer = SystemProgram.transfer({ fromPubkey: me.publicKey, toPubkey: Keypair.generate().publicKey, lamports: 1_000_000_000 });
  // All messages and keys are disposable; this endpoint never accepts a submission.
  let response = { txId: 'local-fixture', transaction: hand(me.publicKey, transfer) };
  const fixture = http.createServer((req, res) => {
    req.resume();
    assert.ok(['/api/claim/prepare','/api/trade/prepare'].includes(req.url));
    res.writeHead(200, {'content-type':'application/json'}); res.end(JSON.stringify(response));
  });
  await new Promise(resolve => fixture.listen(0, '127.0.0.1', resolve));
  try {
    const api = thus('http://127.0.0.1:' + fixture.address().port);
    assert.throws(() => operatorSigner(thus('https://thus.example'), me, true), /Remote signing is disabled/);
    assert.throws(() => operatorSigner(api, me, undefined), /refusing automatic signing/);
    const sign = operatorSigner(api, me, true);
    assert.throws(() => sign(response, '/api/trade/prepare'), /not an unchanged preparation/);
    const claim = await api.post('/api/claim/prepare', {});
    assert.throws(() => sign(claim, '/api/claim/prepare'), /refusing to sign: the transaction calls 11111111111111111111111111111111/, 'a claim never moves SOL out of the wallet, so a transfer is never signed as one');
    response = { txId:'local-fixture', transaction:hand(Keypair.generate().publicKey, transfer) };
    const other = await api.post('/api/trade/prepare', {});
    assert.throws(() => sign(other, '/api/trade/prepare'), /another wallet would pay/);
    response = { txId:'local-fixture', transaction:hand(me.publicKey, transfer) };
    const prepared = await api.post('/api/trade/prepare', {});
    assert.throws(() => sign(prepared, '/api/claim/prepare'), /not an unchanged preparation/);
    assert.throws(() => sign({...prepared}, '/api/trade/prepare'), /not an unchanged preparation/);
    const id = prepared.txId; prepared.txId = 'different';
    assert.throws(() => sign(prepared, '/api/trade/prepare'), /not an unchanged preparation/);
    prepared.txId = id;
    assert.match(sign(prepared, '/api/trade/prepare').signedTransaction, /^[A-Za-z0-9+/]+=*$/);
    assert.throws(() => sign(prepared, '/api/trade/prepare'), /not an unchanged preparation/);
  } finally { await new Promise(resolve => fixture.close(resolve)); }
  assert.deepEqual(args(['--url', 'https://x', '--dry', '--keypair', 'k.json', 'stray']), { url: 'https://x', dry: true, keypair: 'k.json' });
  assert.deepEqual([sol(0), sol(1), sol(112_500_000_000), sol('880000007'), sol(-5)], ['0', '0.000000001', '112.5', '0.880000007', '-0.000000005']);
});

test('the doctor: says what is missing, and with a funded address has the cluster run two launches without sending them', opts, async () => {
  const env = { THUS_CHAIN: 'mainnet', THUS_USD: '0', THUS_TAPE_RPS: '1000', SOLANA_RPC_URL: rpc.url, THUS_FEE_WALLET: fee.publicKey.toBase58(), THUS_PUBLIC_URL: 'https://thus.example', THUS_DATA_DIR: path.join(dir, 'doctor-data') };
  const off = await run('chain-doctor.mjs', [], {}); assert.equal(off.code, 0); assert.match(off.out, /THUS_CHAIN is not set, so this server is a preview/);
  const wrong = await run('chain-doctor.mjs', [], { THUS_CHAIN: 'mainnet', THUS_USD: '0', THUS_TAPE_RPS: '1000', SOLANA_RPC_URL: rpc.url }); assert.equal(wrong.code, 1); assert.match(wrong.out, /NO\s+settings\s+THUS_FEE_WALLET is not set/); assert.match(wrong.out, /THUS_PUBLIC_URL is not set/);
  const other = await run('chain-doctor.mjs', [], { ...env, THUS_CHAIN: 'devnet' }); assert.equal(other.code, 1); assert.match(other.out, /THUS_CHAIN says devnet and the RPC endpoint is on mainnet/);
  const before = (await B.connection.getSignaturesForAddress(creator.publicKey)).length;
  const ok = await run('chain-doctor.mjs', ['--payer', creator.publicKey.toBase58()], env); assert.equal(ok.code, 0, ok.out);
  for (const line of [/ok\s+settings\s+fees to /, /ok\s+kernel\s+the Lean program 0\.2\.0/, /ok\s+proofs\s+\d+ of \d+ theorems proven, 7 of 7 promises of a coin on chain/, /ok\s+cluster\s+mainnet, through 127\.0\.0\.1/, /ok\s+dry launch\s+Block 0 alone: the cluster's pool program accepts the launch as THUS builds it \(\d+ bytes, config and pool in one transaction/, /ok\s+dry launch\s+with a 20 minute Shield/, /Ready\. Rehearse on devnet first/]) assert.match(ok.out, line);
  assert.equal((await B.connection.getSignaturesForAddress(creator.publicKey)).length, before, 'the doctor sent nothing');
  assert.match(ok.out, /graduation\s+a curve from 50 to 450 SOL raises 112\.5 SOL\. Meteora's keeper graduates such a curve by itself/);
  const poor = await run('chain-doctor.mjs', ['--payer', Keypair.generate().publicKey.toBase58()], env); assert.equal(poor.code, 0); assert.match(poor.out, /dry launch\s+skipped: .* holds 0 SOL/);
  /* a curve that raises less than Meteora's keeper asks for is said so, and is not an error */
  const small = await run('chain-doctor.mjs', [], { ...env, THUS_OPEN_CAP_SOL: '2', THUS_GRAD_CAP_SOL: '20' }); assert.equal(small.code, 0, small.out); assert.match(small.out, /graduation\s+a curve from 2 to 20 SOL raises [\d.]+ SOL\. That is under the 10 SOL Meteora's keeper asks for/);
});

let coins = [];
test('the rehearsal: two launches signed from a keypair file, and the pool charges what Lean says', opts, async () => {
  const preview = await createApp({ env: { THUS_DATA_DIR: path.join(dir, 'preview'), THUS_CHAIN: 'preview' } }); await new Promise(r => preview.server.listen(0, '127.0.0.1', r));
  try { const p = await run('rehearse.mjs', ['--url', `http://127.0.0.1:${preview.server.address().port}`, '--keypair', keyFile(creator)]); assert.equal(p.code, 1); assert.match(p.out, /This server is a preview/); } finally { preview.server.close(); }
  const guarded = await run('rehearse.mjs', ['--url', base, '--keypair', keyFile(creator)]); assert.equal(guarded.code, 1); assert.match(guarded.out, /This server is on MAINNET: the coins and the SOL are real/, 'the bank answers as mainnet does, and the script will not spend there unasked');
  assert.equal((await run('rehearse.mjs', ['--url', base])).code, 1);
  const before = B.order.length;
  const noTrust = await run('rehearse.mjs', ['--url', base, '--keypair', keyFile(creator), '--mainnet']);
  assert.equal(noTrust.code, 1, noTrust.out); assert.match(noTrust.out, /refusing automatic signing/); assert.equal(B.order.length,before);
  const r = await run('rehearse.mjs', ['--url', base, '--keypair', keyFile(creator), '--mainnet', '--trust-local-server', '--buy', '0.0123']); assert.equal(r.code, 0, r.out);
  for (const line of [/ok\s+the server's kernel is the Lean program 0\.2\.0/, /ok\s+RH\w+S launched for 0\.0\d+ SOL \(with a new pool config\): its pool was read back and all 43 rows are what Lean's plan says/, /ok\s+RH\w+S: the fee on a 0\.0123 SOL buy was quoted at 88%/, /ok\s+RH\w+S: the pool kept 0\.0086592 SOL for the creator and the platform \(0\.00692736 and 0\.00173184\); Lean says 0\.0086592 /,
    /ok\s+RH\w+B launched/, /ok\s+RH\w+B: the fee on a 0\.0123 SOL buy was quoted at 1%/, /ok\s+RH\w+B: the pool kept 0\.0000984 SOL/, /ok\s+RH\w+B: sold half/, /ok\s+RH\w+S: the creator's side, 0\.00692736 SOL, was claimed from the pool by this wallet/, /Everything went as Lean says/]) assert.match(r.out, line);
  coins = app.coins.list().coins; assert.equal(coins.length, 2); assert.ok(coins.every(c => c.verified && c.creator === creator.publicKey.toBase58()));
});

test('the fee wallet claims every coin from a terminal, and no other keypair can', opts, async () => {
  const dry = await run('claim-fees.mjs', ['--url', base, '--keypair', keyFile(fee), '--dry']); assert.equal(dry.code, 0, dry.out); const said = dry.out.match(/(0\.0017\d+) SOL waits for .* in 2 coins/); assert.ok(said, dry.out);
  const waits = Math.round(Number(said[1]) * 1e9); assert.ok(waits > 1_751_520 && waits < 1_800_000, `a fifth of what the two buys and the sell left for the creator and the platform: ${dry.out}`);
  const stranger = await run('claim-fees.mjs', ['--url', base, '--keypair', keyFile(creator)]); assert.equal(stranger.code, 1); assert.match(stranger.out, /Only the fee wallet can claim the platform's side/);
  const held = B.lamports(fee.publicKey.toBase58()); const r = await run('claim-fees.mjs', ['--url', base, '--keypair', keyFile(fee), '--trust-local-server']); assert.equal(r.code, 0, r.out); assert.ok(r.out.includes(`2 claims, ${said[1]} SOL`), r.out);
  const gained = B.lamports(fee.publicKey.toBase58()) - held; assert.ok(gained > waits - 200_000 && gained <= waits, `the fee wallet gained ${gained} of ${waits}`);
  const again = await run('claim-fees.mjs', ['--url', base, '--keypair', keyFile(fee), '--trust-local-server']); assert.equal(again.code, 0); assert.match(again.out, /0 SOL waits/); assert.match(again.out, /0 claims, 0 SOL/);
});

test('the pool configs are made beforehand from a terminal: looked at first, then made, and only the missing ones', opts, async () => {
  const payer = Keypair.generate(); B.fund(payer.publicKey, 1); const me = payer.publicKey.toBase58(); const pick = ['--tax', '100,200', '--shield', '0,10'];
  const guarded = await run('create-configs.mjs', ['--url', base, '--keypair', keyFile(payer), ...pick]); assert.equal(guarded.code, 1); assert.match(guarded.out, /This server is on MAINNET: the SOL is real/);
  assert.equal((await run('create-configs.mjs', ['--url', base])).code, 1);
  const off = await run('create-configs.mjs', ['--url', base, '--payer', me, '--dry', '--tax', '123']); assert.equal(off.code, 1); assert.match(off.out, /123 is not a tax on this server's menu/);
  /* the rehearsal above launched at a 1% tax, with and without a Shield: those two configs are there, the 2% ones are not */
  const held = B.lamports(me); const dry = await run('create-configs.mjs', ['--url', base, '--payer', me, '--dry', ...pick]); assert.equal(dry.code, 0, dry.out);
  for (const line of [/ok\s+tax\s+1%\s+Block 0 alone\s+there already/, /ok\s+tax\s+1%\s+10 min Shield\s+there already/, /tax\s+2%\s+Block 0 alone\s+missing: about 0\.008\d+ SOL/, /tax\s+2%\s+10 min Shield\s+missing: about 0\.008\d+ SOL/, /2 there already, 2 missing: making them costs about 0\.016\d+ SOL/]) assert.match(dry.out, line);
  assert.equal(B.lamports(me), held, 'a dry run spends nothing');
  const r = await run('create-configs.mjs', ['--url', base, '--keypair', keyFile(payer), '--mainnet', '--trust-local-server', ...pick]); assert.equal(r.code, 0, r.out);
  for (const line of [/ok\s+tax\s+2%\s+Block 0 alone\s+made\s+[1-9A-HJ-NP-Za-km-z]{32,44}\s+[1-9A-HJ-NP-Za-km-z]{80,90}/, /ok\s+tax\s+2%\s+10 min Shield\s+made/, /2 made for about 0\.016\d+ SOL, 2 there already\./]) assert.match(r.out, line);
  const spent = held - B.lamports(me); assert.ok(spent > 16_000_000 && spent < 17_500_000, `two configs cost ${spent} lamports`);
  const listed = await (await fetch(`${base}/api/configs`)).json(); assert.deepEqual(listed.configs.map(c => `${c.tax}/${c.shield}`).sort(), ['100/0', '100/10', '200/0', '200/10']); assert.ok(listed.configs.every(c => c.cluster === 'mainnet' && !('key' in c)));
  const again = await run('create-configs.mjs', ['--url', base, '--keypair', keyFile(payer), '--mainnet', '--trust-local-server', ...pick]); assert.equal(again.code, 0, again.out); assert.match(again.out, /0 made for about 0 SOL, 4 there already\./);
});

test('the configs made through one server are handed to another from a terminal: taken in when its numbers are the same, refused in words when they are not', opts, async () => {
  /* the server above made four configs. A second one, as on a host after a first deploy: the same chain, fee wallet and numbers, an empty data folder.
     Left to itself it would find them on chain by the fee wallet when it starts (tests/chain-relist.test.mjs); here that reading is
     off, as on a host whose RPC plan does not allow searches over a program, so that they are handed to it. */
  const list = path.join(dir, 'data', 'configs.json'); assert.equal(JSON.parse(fs.readFileSync(list, 'utf8')).configs.length, 4);
  const second = async (name, env = {}) => { const a = await createApp({ env: { THUS_DATA_DIR: path.join(dir, name), THUS_CHAIN: 'mainnet', THUS_USD: '0', THUS_TAPE_RPS: '1000', THUS_FEE_WALLET: fee.publicKey.toBase58(), THUS_PUBLIC_URL: 'https://thus.example', SOLANA_RPC_URL: rpc.url, THUS_READ_BACK: '0', ...env }, chainOptions: { connection: B.connection, pollMs: 100, log: () => {} } }); await new Promise(r => a.server.listen(0, '127.0.0.1', r)); return { app: a, url: `http://127.0.0.1:${a.server.address().port}` }; };
  const live = await second('live'); const other = await second('other', { THUS_RAISE_FEE_PCT: '10' });
  try {
    assert.deepEqual((await (await fetch(`${live.url}/api/configs`)).json()).configs, []);
    const sentBefore = B.order.length; const r = await run('create-configs.mjs', ['--url', live.url, '--adopt', list]); assert.equal(r.code, 0, r.out);
    for (const line of [/handing it the 4 configs listed in/, /Nothing is signed, sent or spent/, /This server's numbers: the creator gets 80% of the fees after Meteora's fifth and the platform 20%, a curve opens at 50 SOL and graduates at 450 SOL, and the platform takes 0% of what a curve raised\./, /ok\s+tax\s+1%\s+Block 0 alone\s+taken in\s+[1-9A-HJ-NP-Za-km-z]{32,44}/, /ok\s+tax\s+2%\s+10 min Shield\s+taken in/, /4 taken in, 0 there already\./]) assert.match(r.out, line);
    assert.equal(B.order.length, sentBefore, 'nothing was sent to the chain');
    const known = (await (await fetch(`${live.url}/api/configs`)).json()).configs; assert.deepEqual(known.map(c => `${c.tax}/${c.shield}`).sort(), ['100/0', '100/10', '200/0', '200/10']); assert.ok(known.every(c => c.adopted === true));
    const again = await run('create-configs.mjs', ['--url', live.url, '--adopt', list]); assert.equal(again.code, 0, again.out); assert.match(again.out, /0 taken in, 4 there already\./);
    /* and making them there now finds nothing left to make */
    const none = await run('create-configs.mjs', ['--url', live.url, '--payer', fee.publicKey.toBase58(), '--dry', '--tax', '100,200', '--shield', '0,10']); assert.equal(none.code, 0, none.out); assert.match(none.out, /4 there already, 0 missing\./);
    /* a server with another raise fee takes none of them, and says which number differs */
    const no = await run('create-configs.mjs', ['--url', other.url, '--adopt', list]); assert.equal(no.code, 1, no.out);
    for (const line of [/the platform takes 10% of what a curve raised when a coin graduates/, /NO\s+tax\s+1%\s+Block 0 alone\s+that config is not what this server's numbers give/, /The platform's part of the raise at graduation, in percent: this server says 10, the config holds 0/, /0 taken in, 0 there already\. 4 not taken in \(see above\)\. A config that differs was made with other numbers than this server has/]) assert.match(no.out, line);
    assert.deepEqual((await (await fetch(`${other.url}/api/configs`)).json()).configs, []);
    /* a file that is no list is said so, and no wallet or cluster flag is asked for */
    const bad = path.join(dir, 'not-a-list.json'); fs.writeFileSync(bad, '{"hello":1}'); const b = await run('create-configs.mjs', ['--url', live.url, '--adopt', bad]); assert.equal(b.code, 1); assert.match(b.out, /cannot be read as a list of configs \(there is no list of configs in it\)/);
    const bare = await run('create-configs.mjs', ['--url', live.url, '--adopt']); assert.equal(bare.code, 1); assert.match(bare.out, /name the list to take in: --adopt/);
  } finally { live.app.server.close(); other.app.server.close(); }
});
