// What a launch keeps before it is on chain, end to end: built by the engine, against Meteora's own programs in the local bank. Building
// a launch takes no signature, so what is written or pinned for one is given up again unless the launch lands, and whether a launch
// that was signed and sent has landed is the chain's to say. These tests skip themselves where the bank or the kernel is missing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Keypair, SystemProgram, Transaction } from '@solana/web3.js';
import { skip, world, sign, menu, PNG } from './helpers/chain.mjs';
import { startBank } from './helpers/bank.mjs';
import { createApp } from '../server.mjs';
import { pinata } from './helpers/pinata.mjs';
import { createChain } from '../server/chain/engine.mjs';
import { check, cleanSpec } from '../server/kernel.mjs';
import { openStore } from '../server/store.mjs';

const opts = { skip, timeout: 240_000 };
const refused = async (run, statuses, words) => { let err = null; try { await run(); } catch (e) { err = e; } assert.ok(err, 'it should have been refused'); assert.ok([statuses].flat().includes(err.statusCode), `${err.statusCode}: ${err.message}`); if (words) assert.match(err.message, words); return err; };
/** How many files the server keeps of each kind: [metadata files, certificates]. */
const kept = w => ['meta', 'certs'].map(sub => fs.readdirSync(path.join(w.dir, sub)).filter(f => !f.endsWith('.tmp')).length);
/** Nobody came back for a launch: its time is put past the five minutes it is remembered for. */
const forgotten = async (w, prep) => { w.chain._pending.get(prep.launchId).expiresAt = Date.now() - 301_000; await w.chain.reconcile(); assert.equal(w.chain.launchStatus(prep.launchId).status, 'unknown'); };

test('a launch that is built and never signed leaves nothing behind, and one that cannot be built leaves nothing either', opts, async () => {
  const w = await world(); const media = w.chain.media;
  const prep = await w.prepare(); assert.deepEqual([media.usage().holds, ...kept(w)], [1, 1, 1]);
  /* while it waits for its wallet nothing is given up, and its picture is no upload that the hour removes */
  await w.chain.settle(); assert.deepEqual([media.usage().holds, ...kept(w)], [1, 1, 1]); assert.equal(media.sweep({ olderThanMs: -1 }).removed, 0);
  await forgotten(w, prep); await w.chain.settle();
  assert.deepEqual([media.usage().holds, ...kept(w)], [0, 0, 0]); assert.equal(media.hasImage(w.image), true, 'the picture is an upload again');
  await refused(() => w.chain.submit(prep.launchId, sign(prep.transaction, w.creator)), 410, /expired or is not known/);
  /* a wallet that passes the first look and cannot pay for the accounts: the launch is not built, and what was written for it is gone at once */
  const poor = Keypair.generate(); w.B.fund(poor.publicKey, 0.025); await refused(() => w.prepare({ ticker: 'POOR' }, poor), 402, /a launch needs about/);
  assert.deepEqual([media.usage().holds, ...kept(w), w.chain._pending.size], [0, 0, 0, 0]);
  /* links that are no links are refused before anything is kept */
  await refused(() => w.prepare({ links: { website: 'javascript:alert(1)' } }), 400, /https/); assert.deepEqual([media.usage().holds, ...kept(w)], [0, 0, 0]);
  assert.equal(media.sweep({ olderThanMs: -1 }).removed, 1, 'and the picture nobody launched with goes the way of such pictures');
});

test('a launch that lands keeps what it was built with, for good', opts, async () => {
  const w = await world(); const media = w.chain.media; const { coin } = await w.launch();
  const metaId = coin.chain.uri.match(/([0-9a-f]{40})\.json$/)[1]; const whole = () => [media.usage().holds, ...kept(w), media.readMetadata(metaId) !== null, media.readCertificate(coin.chain.certificate.sha256) !== null, media.hasImage(w.image)];
  assert.deepEqual(whole(), [0, 1, 1, true, true, true]);
  await w.chain.settle(); w.B.ahead(400); await w.chain.reconcile(); await w.chain.settle(); assert.equal(media.sweep({ olderThanMs: -1 }).removed, 0); assert.deepEqual(whole(), [0, 1, 1, true, true, true]);
  /* a second launch with the same picture that nobody signs: giving it up takes its own files and leaves the coin's */
  const prep = await w.prepare({ ticker: 'TWICE' }); assert.deepEqual([media.usage().holds, ...kept(w)], [1, 2, 2]); await forgotten(w, prep); await w.chain.settle();
  assert.equal(media.sweep({ olderThanMs: -1 }).removed, 0); assert.deepEqual(whole(), [0, 1, 1, true, true, true]);
  /* and after a restart the coin's files are still the coin's */
  w.chain.stop(); const again = await createChain({ env: w.env, menu, dataDir: w.dir, store: openStore({ dir: w.dir }), check, connection: w.B.connection, pollMs: 1, clockMs: 0, stateMs: 0, log: () => {} });
  await again.look(); await again.settle(); assert.equal(again.media.sweep({ olderThanMs: -1 }).removed, 0); assert.ok(again.media.readMetadata(metaId)); assert.equal(again.media.hasImage(w.image), true);
});

test('a launch that was signed and sent is the chain\'s to say: given up when its mint is not there, kept when it is', opts, async () => {
  const w = await world(); const media = w.chain.media;
  /* the wallet is emptied between the building and the signing: the node refuses the launch, and nothing lands */
  const payer = w.wallet(0.05); const prep = await w.prepare({}, payer);
  await w.B.send(new Transaction().add(SystemProgram.transfer({ fromPubkey: payer.publicKey, toPubkey: w.fee.publicKey, lamports: 45_000_000 })), [payer]);
  await refused(() => w.chain.submit(prep.launchId, sign(prep.transaction, payer)), [402, 409]);
  assert.deepEqual(media.holds().map(h => h.sent), [true], 'the coin\'s own keys signed: from here on the chain decides'); assert.equal(w.chain.launchStatus(prep.launchId).status, 'waiting');
  await forgotten(w, prep);
  await w.chain.settle(); assert.deepEqual([media.usage().holds, ...kept(w)], [1, 1, 1], 'the first look only notes how far the chain is'); const seen = media.holds()[0].seen; assert.equal(seen, w.B.slot());
  w.B.ahead(200); await w.chain.settle(); assert.deepEqual([media.usage().holds, ...kept(w)], [1, 1, 1], 'not yet: a blockhash of that moment might still be good');
  w.B.ahead(40); assert.equal(w.B.slot(), seen + 600); await w.chain.settle(); assert.deepEqual([media.usage().holds, ...kept(w)], [0, 0, 0], 'the chain is 600 blocks on and the mint is not there: the launch never happened');

  /* the other way round: a launch that landed and that the server lost track of. The chain says the mint is there, and everything stays. */
  const prep2 = await w.prepare({ ticker: 'LOST' }); const p = w.chain._pending.get(prep2.launchId); const hold = p.data.hold;
  const signed = Buffer.from(sign(prep2.transaction, w.creator, ...p.signers), 'base64'); media.sent(hold); await w.B.connection.sendRawTransaction(signed, { skipPreflight: true });
  w.chain._pending.delete(prep2.launchId); /* what was waiting is lost (its file did not survive), and the launch with it */
  await w.chain.settle(); w.B.ahead(240); assert.deepEqual([media.usage().holds, ...kept(w)], [1, 1, 1]); await w.chain.settle();
  assert.deepEqual([media.usage().holds, ...kept(w)], [0, 1, 1]); assert.ok(w.logs.some(m => m.includes(`${prep2.mint} is on chain: what its launch was built with is kept`)));
  assert.equal(media.sweep({ olderThanMs: -1 }).removed, 0, 'its picture is the coin\'s'); await w.chain.settle(); assert.deepEqual(kept(w), [1, 1]);
  /* a chain that cannot be asked gives nothing up */
  const prep3 = await w.prepare({ ticker: 'DARK' }); const p3 = w.chain._pending.get(prep3.launchId); media.sent(p3.data.hold); w.chain._pending.delete(prep3.launchId);
  await w.chain.settle(); w.B.ahead(300); w.B.refused.add('getAccountInfo'); await w.chain.settle(); assert.deepEqual([media.usage().holds, ...kept(w)], [1, 2, 2]);
  w.B.refused.delete('getAccountInfo'); await w.chain.settle(); assert.deepEqual([media.usage().holds, ...kept(w)], [0, 1, 1]);
});

test('an answer from a node that is behind gives nothing up', opts, async () => {
  const w = await world(); const media = w.chain.media; const prep = await w.prepare(); const p = w.chain._pending.get(prep.launchId); media.sent(p.data.hold); w.chain._pending.delete(prep.launchId);
  await w.chain.settle(); w.B.ahead(300);
  /* the account is read by a node that has not come as far as the one that said how far the chain is */
  const real = w.chain.conn.getAccountInfoAndContext.bind(w.chain.conn); let asked = null;
  w.chain.conn.getAccountInfoAndContext = async (key, config) => { asked = config; const r = await real(key, config); return { ...r, context: { slot: r.context.slot - 1 } }; };
  await w.chain.settle(); assert.equal(asked.minContextSlot, w.B.slot(), 'the node is told how far it must have come'); assert.deepEqual([media.usage().holds, ...kept(w)], [1, 1, 1]);
  w.chain.conn.getAccountInfoAndContext = async () => { throw new Error('failed to get info about account: Minimum context slot has not been reached'); };
  const said = w.logs.length; await w.chain.settle(); assert.deepEqual([media.usage().holds, ...kept(w)], [1, 1, 1]); assert.equal(w.logs.length, said, 'a node a moment behind is asked again without a word');
  w.chain.conn.getAccountInfoAndContext = real; await w.chain.settle(); assert.deepEqual([media.usage().holds, ...kept(w)], [0, 0, 0]);
});

test('one visitor has three launches under way at the most: the oldest that nobody signed gives way to a new one', opts, async () => {
  const w = await world(); const media = w.chain.media; const body = n => w.bodyOf({ ticker: `V${n}` });
  const prep = (n, from = '203.0.113.9') => w.chain.prepareLaunch(cleanSpec(body(n), menu), body(n), { from });
  const a = await prep(1), b = await prep(2), c = await prep(3); assert.deepEqual([media.usage().holds, ...kept(w)], [3, 3, 3], 'of each launch its own metadata file and certificate');
  const d = await prep(4); assert.equal(w.chain.launchStatus(a.launchId).status, 'unknown', 'the oldest gave way'); assert.deepEqual([media.usage().holds, ...kept(w)], [3, 3, 3], 'and what it kept went with it');
  await refused(() => w.chain.submit(a.launchId, sign(a.transaction, w.creator)), 410); assert.equal(w.chain.launchStatus(b.launchId).status, 'waiting');
  /* the visitor's address is not written down: only a number made from it, new at every start */
  const written = fs.readFileSync(path.join(w.dir, 'provisional.json'), 'utf8') + fs.readFileSync(path.join(w.dir, 'pending.json'), 'utf8'); assert.equal(written.includes('203.0.113.9'), false); assert.match(media.holds()[0].by, /^[0-9a-f]{16}$/);
  /* another visitor's launches are their own, and so are those of the server's own tools, which name no visitor */
  await prep(5, '198.51.100.7'); for (let n = 6; n < 11; n++) await w.prepare({ ticker: `T${n}` }); assert.equal(media.usage().holds, 9); assert.equal(w.chain.launchStatus(b.launchId).status, 'waiting');
  /* a launch that was sent does not give way: with three of those under way the visitor waits */
  for (const p of [b, c, d]) media.sent(w.chain._pending.get(p.launchId).data.hold);
  await refused(() => prep(11), 429, /3 launches from this connection are under way already/); assert.equal(media.usage().holds, 9);
  /* the one that lands is no longer under way */
  const res = await w.chain.submit(b.launchId, sign(b.transaction, w.creator)); assert.equal(res.coin.ticker, 'V2'); const e = await prep(12); assert.equal(w.chain.launchStatus(e.launchId).status, 'waiting');
});

test('with a Pinata key, the pins of a launch nobody signed are taken off IPFS and those of a coin never are', opts, async () => {
  const P = pinata(); const w = await world({ env: { PINATA_JWT: 'JWT' }, engine: { fetchImpl: P.fetchImpl } }); const media = w.chain.media;
  const prep = await w.prepare(); assert.equal(P.kept.size, 3, 'the picture, the certificate and the metadata file'); await forgotten(w, prep); await w.chain.settle();
  assert.deepEqual([media.usage().holds, ...kept(w)], [0, 0, 0], 'gone from the disk at once'); await media.flush(); /* and from IPFS as soon as Pinata has answered: nothing here waits for that */
  assert.equal(P.kept.size, 0); assert.equal(P.count('DELETE'), 3); assert.deepEqual([media.usage().holds, ...kept(w)], [0, 0, 0]);
  const { coin } = await w.launch(); assert.match(coin.chain.uri, /^ipfs:\/\/bafkrei/); assert.equal(P.kept.size, 3); const deletions = P.count('DELETE');
  const prep2 = await w.prepare({ ticker: 'TWICE' }); assert.equal(P.kept.size, 5, 'the same picture is pinned once: only the new certificate and metadata file were added'); await forgotten(w, prep2); await w.chain.settle(); await media.flush();
  assert.equal(P.kept.size, 3); assert.equal(P.count('DELETE'), deletions + 2); assert.ok([...P.kept.values()].some(f => `ipfs://${f.cid}` === coin.chain.uri), 'the coin\'s metadata file is where the chain says it is');
  assert.ok([...P.kept.values()].some(f => `ipfs://${f.cid}` === coin.chain.imageUri)); assert.equal(media.sweep({ olderThanMs: -1 }).removed, 0);
});

test('what a launch of another run of the server kept is left alone until that launch can no longer be signed', opts, async () => {
  const w = await world(); const prep = await w.prepare(); assert.deepEqual(kept(w), [1, 1]);
  /* a second server starts on the same folder and does not know what waits in the first (the list of what waits is not there for it to read) */
  fs.rmSync(path.join(w.dir, 'pending.json'));
  const second = () => createChain({ env: w.env, menu, dataDir: w.dir, store: openStore({ dir: w.dir }), check, connection: w.B.connection, pollMs: 1, clockMs: 0, stateMs: 0, log: () => {} });
  const other = await second(); await other.look(); await other.settle(); assert.deepEqual([other.media.usage().holds, ...kept(w)], [1, 1, 1], 'it can still be signed in the first');
  /* and it is: the first server sends it, and the coin has all it was built with */
  const res = await w.chain.submit(prep.launchId, sign(prep.transaction, w.creator)); assert.equal(res.coin.chain.verified, true); assert.ok(w.chain.media.readMetadata(res.coin.chain.uri.match(/([0-9a-f]{40})\.json$/)[1]));
  /* a launch from a run that is over: fifteen minutes after it was built nothing of it can be signed any more, and what it kept is given up */
  await w.prepare({ ticker: 'OLDRUN' }); w.chain.stop(); fs.rmSync(path.join(w.dir, 'pending.json'));
  const young = await second(); await young.look(); await young.settle(); assert.deepEqual([young.media.usage().holds, ...kept(w)], [1, 2, 2], 'not yet');
  const ledger = path.join(w.dir, 'provisional.json'); const j = JSON.parse(fs.readFileSync(ledger, 'utf8')); for (const h of Object.values(j.holds)) h.at -= 16 * 60_000; fs.writeFileSync(ledger, JSON.stringify(j));
  const later = await second(); await later.look(); await later.settle(); assert.deepEqual([later.media.usage().holds, ...kept(w)], [0, 1, 1]);
});

test('over HTTP a visitor is bounded as themselves, an IPv6 visitor by their network, and an address from inside stands for everybody and is not bounded as one', opts, async () => {
  const B = startBank(); const fee = Keypair.generate(), creator = Keypair.generate(); B.fund(creator.publicKey, 20); B.fund(fee.publicKey, 1); const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'thus-data-'));
  const app = await createApp({ env: { THUS_DATA_DIR: dir, THUS_CHAIN: 'mainnet', THUS_USD: '0', THUS_TAPE_RPS: '1000', THUS_FEE_WALLET: fee.publicKey.toBase58(), THUS_PUBLIC_URL: 'https://thus.example', SOLANA_RPC_URL: 'http://127.0.0.1:9', THUS_TRUSTED_PROXY_IPS: '127.0.0.1' },
    chainOptions: { connection: B.connection, pollMs: 1, clockMs: 0, stateMs: 0, log: () => {} } });
  await new Promise(r => app.server.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${app.server.address().port}`;
  const post = (p, body, from, type = 'application/json') => fetch(base + p, { method: 'POST', headers: { 'content-type': type, ...(from ? { 'x-forwarded-for': from } : {}) }, body });
  const launchBody = over => JSON.stringify({ name: 'Night Heron', ticker: 'HERON', tax: 100, shield: 0, guard: 0, shares: [{ weight: 1 }], creator: creator.publicKey.toBase58(), ...over });
  const status = async prep => (await (await fetch(`${base}/api/launch/${prep.launchId}`)).json()).status;
  try {
    const image = (await (await post('/api/upload/image', PNG, '203.0.113.9', 'image/png')).json()).id;
    const prep = async (n, from) => { const r = await post('/api/launch/prepare', launchBody({ ticker: `H${n}`, image }), from); assert.equal(r.status, 200, `launch ${n}`); return r.json(); };
    /* one visitor behind the listed proxy: the fourth launch takes the place of the first */
    const mine = []; for (let n = 1; n <= 4; n++) mine.push(await prep(n, '203.0.113.9')); assert.deepEqual(await Promise.all(mine.map(status)), ['unknown', 'waiting', 'waiting', 'waiting']);
    /* new addresses from one IPv6 network are one visitor */
    const six = []; for (let n = 5; n <= 8; n++) six.push(await prep(n, `2001:db8:1:2::${n}`)); assert.deepEqual(await Promise.all(six.map(status)), ['unknown', 'waiting', 'waiting', 'waiting']);
    /* no listed proxy named the visitor: the address is the machine's own, which is everybody's. Nobody's launch gives way for it */
    const all = []; for (let n = 9; n <= 13; n++) all.push(await prep(n)); assert.deepEqual(await Promise.all(all.map(status)), Array(5).fill('waiting'));
    assert.deepEqual(await Promise.all([...mine, ...six].map(status)), ['unknown', 'waiting', 'waiting', 'waiting', 'unknown', 'waiting', 'waiting', 'waiting'], 'and the visitors\' own are untouched by it');
    assert.equal(app.chain.media.usage().holds, 11); assert.equal(fs.readFileSync(path.join(dir, 'provisional.json'), 'utf8').includes('203.0.113.9'), false);
  } finally { await new Promise(r => app.server.close(r)); app.chain.stop(); }
});
