// The list, read back from the chain: a server whose list of coins was lost (a disk that did not survive a deploy) finds its pool
// configs again by the fee wallet, finds every pool made from them, checks each against Lean's plan, and lists it again. Against
// Meteora's own programs in the local bank, like the other chain tests; these skip themselves where the bank or the kernel is missing.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import BN from 'bn.js';
import { Keypair, PublicKey } from '@solana/web3.js';
import { NATIVE_MINT } from '@solana/spl-token';
import { createHash } from 'node:crypto';
import { skip, world } from './helpers/chain.mjs';
import { configParams } from '../server/chain/params.mjs';
import { steadyId, tokenRecord, recordAddress } from '../server/chain/relist.mjs';

const opts = { skip, timeout: 240_000 };
const refused = async (run, status, words) => { let err = null; try { await run(); } catch (e) { err = e; } assert.ok(err, 'it should have been refused'); assert.equal(err.statusCode, status, err.message); if (words) assert.match(err.message, words); return err; };
const emptyDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'thus-relist-'));
/** What must be the same in a coin that was read back as in the coin the launch listed. */
const core = c => ({ name: c.name, ticker: c.ticker, creator: c.creator, mode: c.mode, launch: c.launch, wallets: c.wallets, plan: c.plan, preview: c.preview, certificate: c.certificate, kernel: c.kernel,
  chain: { ...c.chain, newConfig: undefined, via: undefined, imageUri: undefined, certificate: undefined } });
/** The SHA-256 of a coin's certificate, as its metadata file should carry it. */
const shaOf = text => createHash('sha256').update(Buffer.from(text, 'utf8')).digest('hex');

test('a list that was lost is read back from the chain: the configs by the fee wallet, every pool made from them, each checked against the plan', opts, async () => {
  const a = await world(); const other = a.wallet(50);
  const one = await a.launch({ description: 'A bird that fishes at night.', links: { website: 'https://heron.example', x: 'https://x.com/heron' } });
  a.B.nextSlot(3);
  const two = await a.launch({ name: 'Second Heron', ticker: 'HERON2' });
  a.B.nextSlot(40);
  const three = await a.launch({ name: 'Grey Owl', ticker: 'OWL', tax: 200, shield: 20 }, other);
  a.B.nextSlot(5); const buyer = a.wallet(200); await a.trade(one.coin, buyer, 'buy', 3_000_000_000n);
  assert.equal(a.store.count(), 3); assert.equal(a.chain.configs().length, 2);

  /* the same server after its disk was lost: the same fee wallet and numbers, an empty data folder */
  const b = await world({ B: a.B, fee: a.fee, dir: emptyDir() });
  assert.equal(b.store.count(), 0); assert.equal(b.chain.configs().length, 0); assert.equal(b.chain.relist.due(), true);
  const r = await b.chain.relist.run();
  assert.equal(r.problem, null); assert.equal(r.running, false); assert.deepEqual(r.configs, { known: 0, found: 2, other: 0 }); assert.equal(r.pools, 3); assert.equal(r.already, 0); assert.deepEqual(r.left, []);
  assert.deepEqual(r.listed.map(c => c.mint).sort(), [one, two, three].map(x => x.coin.chain.mint).sort());
  assert.deepEqual(b.chain.configs().map(c => c.config).sort(), a.chain.configs().map(c => c.config).sort()); assert.ok(b.chain.configs().every(c => c.readBack === true && c.adopted === true));
  assert.equal(b.store.count(), 3); assert.equal(b.chain.relist.due(), false, 'not again until six hours have gone by');

  for (const was of [one.coin, two.coin, three.coin]) {
    const now = b.store.find(was.chain.mint); assert.ok(now, `${was.ticker} is listed again`);
    /* everything the chain and Lean say about it is the same: the launch as stated, the plan, the certificate, the rows */
    assert.deepEqual(core(now), core(was), was.ticker);
    assert.equal(now.chain.verified, true); assert.deepEqual(now.chain.rows.filter(x => !x.ok), []); assert.ok(now.chain.rows.length >= 40);
    assert.equal(now.chain.signature, was.chain.signature, 'the launch transaction is found again'); assert.equal(now.chain.slot, was.chain.slot);
    assert.equal(now.chain.via, 'chain'); assert.equal(now.chain.newConfig, false);
    /* what only the lost disk knew: the metadata file was on it, so the words and the picture are not there, and the page is named by the mint */
    assert.equal(now.id, steadyId(was.ticker, was.chain.mint)); assert.notEqual(now.id, was.id); assert.equal(now.description, ''); assert.equal(now.image, '');
    assert.deepEqual(now.readBack.missing, ['its metadata file']); assert.match(now.readBack.at, /^20\d\d-/);
    assert.equal(b.store.find(was.chain.pool).id, now.id, 'found by its pool too');
  }
  /* newest first, by when each was made on chain and not by when it was read back */
  assert.deepEqual(b.store.list().coins.map(c => c.ticker), ['OWL', 'HERON2', 'HERON']);
  assert.ok(Date.parse(b.store.find(three.coin.chain.mint).createdAt) > Date.parse(b.store.find(one.coin.chain.mint).createdAt));

  /* the coin that was read back is a coin like any other here: its pool is read, it is traded, and its creator claims */
  const again = b.store.find(one.coin.chain.mint); const state = await b.chain.state(again.id); assert.equal(state.phase, 'curve'); assert.ok(BigInt(state.reserve) > 0n);
  const check = await b.chain.onchain(again.id); assert.equal(check.verified, true);
  await b.trade(again, buyer, 'buy', 1_000_000_000n);
  const claimed = await b.claim(again, a.creator); assert.equal(claimed.as, 'creator'); assert.ok(claimed.gained > 0, 'the creator is paid from the coin that was read back');

  /* reading it back again adds nothing and changes nothing */
  const before = JSON.stringify(b.store.all()); const r2 = await b.chain.relist.run();
  assert.equal(r2.problem, null); assert.deepEqual(r2.listed, []); assert.equal(r2.already, 3); assert.deepEqual(r2.configs, { known: 2, found: 0, other: 0 }); assert.equal(JSON.stringify(b.store.all()), before);
  assert.ok(b.logs.some(l => /was found on chain by the fee wallet and taken into the list/.test(l))); assert.ok(b.logs.some(l => /HERON \(.+\) was read back from the chain and is listed/.test(l)));
  assert.ok(b.logs.some(l => /the list was read back from the chain: 2 configs \(2 found by the fee wallet\), 3 pools, 3 coins listed again, 0 in the list already/.test(l)));
  /* a new launch on the server that read its list back uses the config it found, and lists itself as ever */
  const four = await b.launch({ name: 'Fourth Heron', ticker: 'HERON4' }); assert.equal(four.prep.newConfig, false); assert.equal(four.prep.config, one.prep.config); assert.equal(b.store.count(), 4);
});

test('a record on chain is read as Metaplex writes it, and a page read back twice has the same address', () => {
  const mint = Keypair.generate().publicKey; const text = (s, pad) => { const b = Buffer.alloc(4 + pad); b.writeUInt32LE(pad, 0); b.write(s, 4, 'utf8'); return b; };
  const data = Buffer.concat([Buffer.from([4]), Keypair.generate().publicKey.toBuffer(), mint.toBuffer(), text('Night Heron', 32), text('HERON', 10), text('https://thus.example/api/meta/' + 'a'.repeat(40) + '.json', 200), Buffer.alloc(40)]);
  assert.deepEqual(tokenRecord(data), { mint: mint.toBase58(), name: 'Night Heron', symbol: 'HERON', uri: 'https://thus.example/api/meta/' + 'a'.repeat(40) + '.json' });
  assert.equal(tokenRecord(Buffer.concat([Buffer.from([1]), data.subarray(1)])), null, 'another kind of account'); assert.equal(tokenRecord(data.subarray(0, 80)), null, 'cut short'); assert.equal(tokenRecord(null), null);
  assert.equal(steadyId('HERON', mint.toBase58()), steadyId('HERON', mint.toBase58())); assert.match(steadyId('HERON', mint.toBase58()), /^heron-[a-hj-km-np-z2-9]{6}$/); assert.notEqual(steadyId('HERON', mint.toBase58()), steadyId('HERON', mint.toBase58(), 1));
  assert.ok(recordAddress(mint.toBase58()) instanceof PublicKey);
});

test('when the pictures and metadata files are still on the disk, a coin comes back with the address its page had, its words and its picture', opts, async () => {
  const a = await world(); const one = await a.launch({ description: 'A bird that fishes at night.', links: { website: 'https://heron.example', x: 'https://x.com/heron', telegram: 'https://t.me/heron' } });
  /* the list of coins and the list of configs are gone; the two folders of files are not */
  const dir = emptyDir(); for (const sub of ['meta', 'media']) fs.cpSync(path.join(a.dir, sub), path.join(dir, sub), { recursive: true });
  const b = await world({ B: a.B, fee: a.fee, dir }); const r = await b.chain.relist.run(); assert.equal(r.problem, null); assert.equal(r.listed.length, 1);
  const now = b.store.find(one.coin.chain.mint);
  assert.equal(now.id, one.coin.id, 'the page has the address it had'); assert.equal(now.description, 'A bird that fishes at night.'); assert.deepEqual(now.links, one.coin.links);
  assert.equal(now.image, one.coin.image); assert.match(now.image, /^\/media\/[0-9a-f]{64}\.png$/); assert.equal(now.chain.imageUri, one.coin.chain.imageUri); assert.equal(now.chain.uri, one.coin.chain.uri);
  assert.deepEqual(now.readBack.missing, []); assert.deepEqual(core(now), core(one.coin));
  assert.equal(now.certificate, one.coin.certificate, 'the certificate is the one the launch had, word for word');
  /* and it is the one whose SHA-256 the metadata file carries: the launch pinned it, the reading finds it pinned */
  assert.deepEqual(one.coin.chain.certificate, { sha256: shaOf(one.coin.certificate), uri: `https://thus.example/api/certificates/${shaOf(one.coin.certificate)}.lean`, held: true }); assert.deepEqual(now.chain.certificate, one.coin.chain.certificate);
  const file = JSON.parse(a.chain.media.readMetadata(one.coin.chain.uri.match(/([0-9a-f]{40})\.json$/)[1]).toString('utf8'));
  assert.deepEqual(file.extensions.thus, { standard: 'thus-launch-v1', certificate: `https://thus.example/api/coins/${one.coin.id}/certificate.lean`, certificateSha256: shaOf(one.coin.certificate), certificateUri: one.coin.chain.certificate.uri, toolchain: file.extensions.thus.toolchain });
  assert.match(file.extensions.thus.toolchain, /^[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+:v\d/); assert.equal(a.chain.media.readCertificate(shaOf(one.coin.certificate)).toString('utf8'), one.coin.certificate);

  /* a coin from before version 0.4: its metadata file names no SHA-256, and the coin read back says nothing of a pin */
  const two = await a.launch({ name: 'Old Coin', ticker: 'OLDC', tax: 200 }); const metaId = two.coin.chain.uri.match(/([0-9a-f]{40})\.json$/)[1];
  const rewrite = change => { const dir2 = emptyDir(); for (const sub of ['meta', 'media']) fs.cpSync(path.join(a.dir, sub), path.join(dir2, sub), { recursive: true }); const f = path.join(dir2, 'meta', `${metaId}.json`); const j = JSON.parse(fs.readFileSync(f, 'utf8')); change(j.extensions.thus); fs.writeFileSync(f, JSON.stringify(j)); return dir2; };
  const old = await world({ B: a.B, fee: a.fee, dir: rewrite(t => { delete t.certificateSha256; delete t.certificateUri; delete t.toolchain; }) }); await old.chain.relist.run();
  assert.equal(old.store.find(two.coin.chain.mint).chain.certificate, undefined); assert.equal(old.store.find(two.coin.chain.mint).chain.verified, true);
  /* a metadata file that names another certificate than the one written from the coin's numbers: said, not hidden */
  const other = await world({ B: a.B, fee: a.fee, dir: rewrite(t => { t.certificateSha256 = 'ab'.repeat(32); t.certificateUri = 'javascript:alert(1)'; }) }); await other.chain.relist.run();
  assert.deepEqual(other.store.find(two.coin.chain.mint).chain.certificate, { sha256: 'ab'.repeat(32), uri: '', held: false });
});

test('with the files pinned to IPFS, nothing but the list was on the disk: all of a coin is read back, its picture too', opts, async () => {
  /* a pin service and a gateway that hold what was pinned */
  const pinned = new Map(); let gatewayUp = true; const asked = [];
  const fetchImpl = async (url, init = {}) => {
    const u = String(url);
    if (u === 'https://uploads.pinata.cloud/v3/files') { const bytes = Buffer.from(await init.body.get('file').arrayBuffer()); const cid = `bafy${Buffer.from(await crypto.subtle.digest('SHA-256', bytes)).toString('hex')}`; pinned.set(cid, bytes); return new Response(JSON.stringify({ data: { cid } }), { status: 200, headers: { 'content-type': 'application/json' } }); }
    const m = u.match(/^https:\/\/(gateway\.pinata\.cloud|ipfs\.io|dweb\.link)\/ipfs\/([A-Za-z0-9]+)$/); asked.push(u);
    if (m && gatewayUp && pinned.has(m[2])) return new Response(pinned.get(m[2]), { status: 200 });
    return new Response('not found', { status: 404 });
  };
  const a = await world({ env: { PINATA_JWT: 'JWT' }, engine: { fetchImpl } });
  const one = await a.launch({ description: 'Pinned, not kept.', links: { website: 'https://heron.example' } }); assert.match(one.coin.chain.uri, /^ipfs:\/\/bafy[0-9a-f]{64}$/); assert.match(one.coin.chain.imageUri, /^ipfs:\/\//);

  const b = await world({ B: a.B, fee: a.fee, dir: emptyDir(), env: { PINATA_JWT: 'JWT' }, engine: { fetchImpl } });
  fs.rmSync(path.join(b.dir, 'media'), { recursive: true }); fs.mkdirSync(path.join(b.dir, 'media')); /* not even the test's own picture is on this disk */
  const r = await b.chain.relist.run(); assert.equal(r.problem, null); const now = b.store.find(one.coin.chain.mint);
  assert.equal(now.id, one.coin.id); assert.equal(now.description, 'Pinned, not kept.'); assert.deepEqual(now.links, one.coin.links); assert.deepEqual(now.readBack.missing, []);
  assert.equal(now.image, one.coin.image, 'the picture is fetched again and kept under the name its content gives it'); assert.equal(b.chain.media.hasImage(now.image.slice('/media/'.length)), true);
  assert.ok(asked.every(u => /^https:\/\/(gateway\.pinata\.cloud|ipfs\.io|dweb\.link)\/ipfs\/bafy[0-9a-f]{64}$/.test(u)), 'only a content id is ever asked of a gateway');

  /* gateways that do not answer: the coin is listed all the same, and what is missing is said */
  gatewayUp = false; const c = await world({ B: a.B, fee: a.fee, dir: emptyDir(), env: { PINATA_JWT: 'JWT' }, engine: { fetchImpl } });
  await c.chain.relist.run(); const bare = c.store.find(one.coin.chain.mint);
  assert.equal(bare.id, steadyId('HERON', one.coin.chain.mint)); assert.equal(bare.description, ''); assert.equal(bare.image, ''); assert.deepEqual(bare.readBack.missing, ['its metadata file']); assert.equal(bare.chain.verified, true);
  /* once they answer again, the next reading fills in the words and the picture; the page keeps the address it was given */
  gatewayUp = true; const r3 = await c.chain.relist.run(); assert.equal(r3.problem, null); assert.equal(r3.mended, 1); assert.deepEqual(r3.listed, []);
  const full = c.store.find(one.coin.chain.mint); assert.equal(full.id, bare.id); assert.equal(full.description, 'Pinned, not kept.'); assert.deepEqual(full.links, one.coin.links); assert.equal(full.image, one.coin.image); assert.deepEqual(full.readBack.missing, []);
  assert.deepEqual(core(full), core(one.coin)); assert.equal((await c.chain.relist.run()).mended, 0, 'and there is nothing left to fill in');
  /* the certificate was pinned too, under its own content id, and the pin is read back with the rest: at once where the gateways answered, with the words where they did not */
  assert.match(one.coin.chain.certificate.uri, /^ipfs:\/\/bafy[0-9a-f]{64}$/); assert.equal(pinned.get(one.coin.chain.certificate.uri.slice(7)).toString('utf8'), one.coin.certificate); assert.equal(one.coin.chain.certificate.held, true);
  assert.deepEqual(now.chain.certificate, one.coin.chain.certificate); assert.deepEqual(full.chain.certificate, one.coin.chain.certificate);
  assert.ok(!asked.includes(`https://gateway.pinata.cloud/ipfs/${one.coin.chain.certificate.uri.slice(7)}`), 'the copy of the certificate is never fetched back: the site serves what its own kernel writes');
  assert.ok(c.logs.some(l => /HERON \(.+\): its words and its picture could be read again/.test(l)));
});

test('a site whose numbers were changed: coins from before are read back with the numbers of their time, each checked by the kernel with those', opts, async () => {
  /* the site as it was: another creator's side, another curve, a raise fee */
  const was = { THUS_CREATOR_SIDE_BPS: '7000', THUS_OPEN_CAP_SOL: '27.5', THUS_GRAD_CAP_SOL: '300', THUS_RAISE_FEE_PCT: '10' };
  const a = await world({ env: was }); const old = await a.launch({ name: 'Old Heron', ticker: 'OLD', tax: 200, shield: 10 });
  assert.equal(old.coin.launch.creatorSide, 7000); assert.equal(old.coin.plan.creatorFeePct, 70); assert.equal(old.coin.plan.raiseFee, 10);
  /* the site as it is now, with its default numbers and a lost disk, and one coin launched since */
  const now = await world({ B: a.B, fee: a.fee }); const young = await now.launch({ name: 'Young Heron', ticker: 'YOUNG', tax: 200, shield: 10 });
  assert.notEqual(young.prep.config, old.prep.config, 'other numbers, another config');
  const b = await world({ B: a.B, fee: a.fee, dir: emptyDir() }); const r = await b.chain.relist.run();
  assert.equal(r.problem, null); assert.deepEqual(r.configs, { known: 0, found: 2, other: 0 }); assert.equal(r.listed.length, 2); assert.deepEqual(r.left, []);
  const back = b.store.find(old.coin.chain.mint); assert.ok(back, 'the coin from before is listed');
  assert.deepEqual(core(back), core(old.coin), 'with the launch, the plan and the certificate of its own time'); assert.equal(back.launch.creatorSide, 7000); assert.equal(back.launch.openCap, 27_500_000_000); assert.equal(back.launch.gradCap, 300_000_000_000); assert.equal(back.launch.raiseFee, 10);
  assert.equal(back.chain.verified, true); assert.deepEqual(back.chain.rows.filter(x => !x.ok), []);
  const entry = b.chain.configs().find(c => c.config === old.prep.config); assert.deepEqual(entry.numbers, { creatorSide: 7000, raiseFee: 10, openCap: 27_500_000_000, gradCap: 300_000_000_000 });
  assert.equal(b.chain.configs().find(c => c.config === young.prep.config).numbers, undefined, "this server's own numbers are not written down again");
  assert.ok(b.logs.some(l => /made with other numbers than this server has now: a creator's side of 70%, a curve from 27\.5 to 300 SOL, a raise fee of 10%/.test(l)));
  assert.equal(b.store.find(young.coin.chain.mint).launch.creatorSide, 8000);
  /* it is traded and paid by its own plan; a new launch here takes this server's numbers and never the old config */
  const buyer = a.wallet(100); a.B.nextSlot(3); await b.trade(back, buyer, 'buy', 2_000_000_000n); assert.equal((await b.chain.onchain(back.id)).verified, true);
  const next = await b.launch({ name: 'Next Heron', ticker: 'NEXT', tax: 200, shield: 10 }); assert.equal(next.prep.newConfig, false); assert.equal(next.prep.config, young.prep.config);
  /* and read back once more, from the list of configs this time: the same */
  const c = await world({ B: a.B, fee: a.fee, dir: emptyDir() }); fs.copyFileSync(path.join(b.dir, 'configs.json'), path.join(c.dir, 'configs.json'));
  const c2 = await world({ B: a.B, fee: a.fee, dir: c.dir }); const r2 = await c2.chain.relist.run(); assert.equal(r2.problem, null); assert.deepEqual(r2.configs, { known: 2, found: 0, other: 0 }); assert.deepEqual(core(c2.store.find(old.coin.chain.mint)), core(old.coin));
});

test('what is not this site\'s own is left out: a config that pays the same wallet and is no plan of the kernel, and a pool whose name this site would not write', opts, async () => {
  const a = await world(); const one = await a.launch(); const who = a.wallet(20);
  /* a config that pays the same fee wallet and starts at 50% where Block 0 is 88%: no plan Lean's kernel prints, for any numbers */
  const plan = (await a.chain.checkLaunch({ name: 'Pool Config', ticker: 'CONFIG', tax: 100, shield: 0, guard: 0, shares: [1], amount: 1_000_000_000 })).plan; const { params } = configParams(plan);
  const foreignKey = Keypair.generate(); const soft = { ...params, poolFees: { ...params.poolFees, baseFee: { ...params.poolFees.baseFee, cliffFeeNumerator: new BN(500_000_000), thirdFactor: new BN(490_000_000) } } };
  await a.B.send(await a.chain.client.partner.createConfig({ payer: who.publicKey, config: foreignKey.publicKey, feeClaimer: a.fee.publicKey, leftoverReceiver: a.fee.publicKey, quoteMint: NATIVE_MINT, ...soft }), [who, foreignKey]);
  const direct = async (config, name, symbol, uri) => {
    const mint = Keypair.generate(); const tx = await a.chain.client.creator.createPool({ baseMint: mint.publicKey, name, symbol, uri, poolCreator: who.publicKey, payer: who.publicKey, config: new PublicKey(config) });
    await a.B.send(tx, [who, mint]); return mint.publicKey.toBase58();
  };
  a.B.nextSlot(2); const soft1 = await direct(foreignKey.publicKey, 'Soft Coin', 'SOFT', 'https://elsewhere.example/s.json');
  /* pools made on this site's own config from outside the site: one with words the site refuses, one with clean words */
  a.B.nextSlot(2); const odd = await direct(one.prep.config, 'say "cheese"', 'lower', 'https://elsewhere.example/a.json'); a.B.nextSlot(2); const clean = await direct(one.prep.config, 'Plain Coin', 'PLAIN', 'https://elsewhere.example/b.json');

  const b = await world({ B: a.B, fee: a.fee, dir: emptyDir() }); const r = await b.chain.relist.run();
  assert.equal(r.problem, null); assert.deepEqual(r.configs, { known: 0, found: 1, other: 1 }); assert.equal(r.pools, 3);
  assert.equal(b.store.find(soft1), null, 'a coin on the config that is no plan is not listed here'); assert.deepEqual(b.chain.configs().map(c => c.config), [one.prep.config]);
  assert.ok(b.logs.some(l => /1 pool config on chain pays the fee wallet and is no plan of Lean's kernel: left out/.test(l)));
  assert.equal(r.left.length, 1); assert.equal(r.left[0].mint, odd); assert.match(r.left[0].why, /its name or ticker is not one this site writes/); assert.equal(b.store.find(odd), null);
  /* a pool on this site's config with clean words is, by what it holds, a coin of this site: same fees, same split, same rows. It is
     listed with nothing from an address this site did not write. */
  const plain = b.store.find(clean); assert.ok(plain); assert.equal(plain.name, 'Plain Coin'); assert.equal(plain.creator, who.publicKey.toBase58()); assert.equal(plain.chain.verified, true);
  assert.equal(plain.description, ''); assert.equal(plain.image, ''); assert.deepEqual(plain.links, { website: '', x: '', telegram: '' }); assert.deepEqual(plain.readBack.missing, []);
  assert.deepEqual(r.listed.map(c => c.mint).sort(), [one.coin.chain.mint, clean].sort());
});

test('one coin by its mint, without searching the chain: for a coin that is on chain and not in the list', opts, async () => {
  const a = await world(); const one = await a.launch(); const two = await a.launch({ name: 'Grey Owl', ticker: 'OWL', tax: 200, shield: 20 });
  const d = await world({ B: a.B, fee: a.fee, dir: emptyDir() });
  for (const [x, tax, shield] of [[one, 100, 0], [two, 200, 20]]) assert.equal((await d.chain.adoptConfig({ config: x.prep.config, tax, shield })).adopted, true);
  const searches = a.B.programSearches.count; const r = await d.chain.relist.one(two.coin.chain.mint);
  assert.equal(r.added, true); assert.equal(r.coin.ticker, 'OWL'); assert.equal(r.coin.chain.pool, two.coin.chain.pool); assert.equal(r.coin.chain.verified, true); assert.equal(r.coin.launch.shield, 20);
  assert.equal(a.B.programSearches.count, searches, 'no search over the program: the pool\'s address follows from the mint and the config');
  const again = await d.chain.relist.one(two.coin.chain.mint); assert.equal(again.added, false); assert.equal(again.coin.id, r.coin.id); assert.equal(d.store.count(), 1);
  await refused(() => d.chain.relist.one(Keypair.generate().publicKey.toBase58()), 404, /no pool made from this site's pool configs holds that coin/);
  await refused(() => d.chain.relist.one('not an address'), 400, /name the coin/);

  /* a server that knows none of its configs and cannot search for them: the coin's own launch says which config it was made from */
  const e = await world({ B: a.B, fee: a.fee, dir: emptyDir() }); assert.equal(e.chain.configs().length, 0); const before = a.B.programSearches.count;
  const learned = await e.chain.relist.one(one.coin.chain.mint); assert.equal(learned.added, true); assert.equal(learned.coin.chain.pool, one.coin.chain.pool); assert.equal(learned.coin.chain.config, one.prep.config); assert.equal(learned.coin.chain.verified, true);
  assert.equal(a.B.programSearches.count, before, 'still no search over the program'); assert.deepEqual(e.chain.configs().map(c => c.config), [one.prep.config]);
  assert.ok(e.logs.some(l => /was learned from the launch of .+ and taken into the list \(tax 100, Shield 0\)/.test(l)));
  /* a coin of another program's making, or of a config that pays somebody else, teaches it nothing */
  const stranger = await world({ B: a.B }); const theirs = await stranger.launch({ name: 'Their Coin', ticker: 'THEIRS' });
  await refused(() => e.chain.relist.one(theirs.coin.chain.mint), 404, /no pool made from this site's pool configs holds that coin/); assert.equal(e.chain.configs().length, 1);
});
