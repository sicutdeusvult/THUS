// What is kept for a launch before it is on chain (server/chain/meta.mjs): building a launch takes no signature, so nothing that is
// written or pinned for one is kept for good until the launch has landed, and uploads share a small part of the room. These tests need
// neither the local bank nor the kernel: the store is opened on an empty folder, and Pinata is a function.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openMedia, waitingShare, HOLDER_COUNT, HOLDER_MAX, MAX_IMAGE, MEDIA_MAX } from '../server/chain/meta.mjs';
import { pinata } from './helpers/pinata.mjs';

const emptyDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'thus-holds-'));
/** A picture of `size` bytes that is no other picture: a JPEG by its first bytes, and `n` in the rest. */
const jpg = (n, size = 40) => { const b = Buffer.alloc(size, n % 251); Buffer.from([0xff, 0xd8, 0xff, 0xe0]).copy(b); b.writeUInt32LE(n, 4); return b; };
const CERT = n => `-- a certificate\ntheorem proven_${n} : True := trivial\n`;
const failing = async run => { try { await run(); } catch (e) { return e; } assert.fail('it should have been refused'); };
const files = (dir, sub) => fs.readdirSync(path.join(dir, sub)).filter(f => !f.endsWith('.tmp')).sort();
/** Everything a launch is built with, the way the engine asks for it: the picture's address, the certificate, the metadata file. */
async function build(media, picture, hold, n = 1) {
  const image = await media.imageFor(picture.id, { hold }); const cert = await media.saveCertificate(CERT(n), 'HERON', { hold });
  const meta = await media.saveMetadata({ name: 'Night Heron', symbol: 'HERON', image: image.uri, imageId: picture.id, page: `https://thus.example/coin/heron-${n}`, certificateSha256: cert.sha256, certificateUri: cert.uri, hold });
  return { image, cert, meta };
}

test('what a launch that never happened was built with is taken away again, and its picture goes back to being an upload', async () => {
  const dir = emptyDir(); const media = openMedia({ dir, publicUrl: 'https://thus.example' });
  const picture = await media.saveImage(jpg(1)); const empty = media.usage().bytes; const hold = media.begin({ image: picture.id, mint: 'Mint1111111111111111111111111111111111111111' });
  assert.match(hold, /^[0-9a-f]{16}$/); assert.deepEqual(media.holds().map(h => [h.id, h.image, h.mint, h.sent]), [[hold, picture.id, 'Mint1111111111111111111111111111111111111111', false]]);
  const built = await build(media, picture, hold);
  assert.ok(media.readMetadata(built.meta.id)); assert.ok(media.readCertificate(built.cert.sha256)); assert.ok(media.usage().bytes > empty); assert.equal(media.usage().holds, 1);
  /* while the launch waits, its picture is no upload that an hour can remove */
  assert.equal(media.sweep({ olderThanMs: -1 }).removed, 0); assert.equal(media.hasImage(picture.id), true);
  assert.equal(await media.release(hold), true); assert.equal(await media.release(hold), false, 'given up once');
  assert.equal(media.readMetadata(built.meta.id), null); assert.equal(media.readCertificate(built.cert.sha256), null); assert.deepEqual([files(dir, 'meta'), files(dir, 'certs')], [[], []]);
  assert.equal(media.usage().bytes, empty, 'and the room is free again'); assert.equal(media.usage().holds, 0);
  assert.equal(media.hasImage(picture.id), true, 'the picture is an upload again'); assert.deepEqual(media.sweep({ olderThanMs: -1 }), { removed: 1, bytes: 40 }); assert.equal(media.usage().bytes, 0);
});

test('a launch that landed keeps everything it was built with, also after a restart', async () => {
  const dir = emptyDir(); const media = openMedia({ dir, publicUrl: 'https://thus.example' });
  const picture = await media.saveImage(jpg(2)); const hold = media.begin({ image: picture.id }); const built = await build(media, picture, hold);
  assert.equal(media.keep(hold), true); assert.equal(media.keep(hold), false); assert.equal(await media.release(hold), false, 'nothing of a landed launch is ever given up');
  const whole = () => [media.readMetadata(built.meta.id)?.length > 0, media.readCertificate(built.cert.sha256)?.toString('utf8') === CERT(1), media.hasImage(picture.id)];
  assert.deepEqual(whole(), [true, true, true]); assert.equal(media.sweep({ olderThanMs: -1 }).removed, 0); assert.equal(media.usage().waiting, 0, 'its picture takes none of the uploads\' room');
  const again = openMedia({ dir, publicUrl: 'https://thus.example' }); assert.deepEqual(again.holds(), []); assert.equal(again.sweep({ olderThanMs: -1 }).removed, 0);
  assert.deepEqual([again.readMetadata(built.meta.id)?.length > 0, again.hasImage(picture.id), again.usage().waiting], [true, true, 0]);
});

test('what was on the disk before, or what another launch still waits with, is not taken away', async () => {
  const dir = emptyDir(); const media = openMedia({ dir, publicUrl: 'https://thus.example' });
  /* a certificate and a picture from before: a launch that is given up leaves both */
  const picture = await media.saveImage(jpg(3)); const before = await media.saveCertificate(CERT(7)); await media.saveMetadata({ name: 'Old', symbol: 'OLD', image: picture.uri, imageId: picture.id });
  const a = media.begin({ image: picture.id }); const builtA = await build(media, picture, a, 7); assert.equal(builtA.cert.sha256, before.sha256);
  await media.release(a); assert.equal(media.readCertificate(before.sha256).toString('utf8'), CERT(7)); assert.equal(media.readMetadata(builtA.meta.id), null); assert.equal(media.sweep({ olderThanMs: -1 }).removed, 0, 'the picture an older file names stays');
  /* two launches that wait with the same certificate and picture: it goes with the last of them */
  const shared = await media.saveImage(jpg(4)); const b = media.begin({ image: shared.id }), c = media.begin({ image: shared.id });
  const builtB = await build(media, shared, b, 8), builtC = await build(media, shared, c, 8); assert.equal(builtB.cert.sha256, builtC.cert.sha256); assert.equal(builtB.meta.id, builtC.meta.id, 'the same file');
  await media.release(b); assert.ok(media.readCertificate(builtC.cert.sha256), 'the other launch still waits with it'); assert.ok(media.readMetadata(builtC.meta.id)); assert.equal(media.sweep({ olderThanMs: -1 }).removed, 0);
  await media.release(c); assert.equal(media.readCertificate(builtC.cert.sha256), null); assert.equal(media.readMetadata(builtC.meta.id), null); assert.equal(media.sweep({ olderThanMs: -1 }).removed, 1);
  /* and when one of the two lands, what the other gives up later is no longer its to give up */
  const third = await media.saveImage(jpg(5)); const d = media.begin({ image: third.id }), e = media.begin({ image: third.id }); const builtD = await build(media, third, d, 9); await build(media, third, e, 9);
  media.keep(d); await media.release(e); assert.ok(media.readCertificate(builtD.cert.sha256)); assert.ok(media.readMetadata(builtD.meta.id)); assert.equal(media.sweep({ olderThanMs: -1 }).removed, 0);
});

test('with a Pinata key: the pins of a launch that never happened are taken off IPFS, and no pin that was not made for it ever is', async () => {
  const P = pinata(); const dir = emptyDir(); const media = openMedia({ dir, publicUrl: 'https://thus.example', pinataJwt: 'JWT', fetchImpl: P.fetchImpl });
  const picture = await media.saveImage(jpg(6)); const hold = media.begin({ image: picture.id }); const built = await build(media, picture, hold);
  assert.equal(P.count('POST'), 3, 'the picture, the certificate and the metadata file'); assert.equal(P.kept.size, 3); assert.match(built.image.uri, /^ipfs:\/\/bafkrei/); assert.match(built.meta.uri, /^ipfs:\/\/bafkrei/);
  assert.equal(media.imageOf(picture.id).uri, built.image.uri); assert.equal(media.sweep({ olderThanMs: -1 }).removed, 0);
  await media.release(hold);
  assert.equal(P.count('DELETE'), 3); assert.equal(P.kept.size, 0, 'nothing of it is left on IPFS'); assert.ok(P.calls.every(c => c.auth === 'Bearer JWT'));
  assert.equal(media.imageOf(picture.id).uri, `https://thus.example/media/${picture.id}`, 'the picture is not said to be pinned any more'); assert.deepEqual([files(dir, 'meta'), files(dir, 'certs'), files(dir, 'media')], [[], [], [picture.id]]);
  assert.equal(media.sweep({ olderThanMs: -1 }).removed, 1);

  /* a launch that landed: nothing is ever deleted, whatever is asked of the store afterwards */
  const landed = await media.saveImage(jpg(7)); const h2 = media.begin({ image: landed.id }); const kept = await build(media, landed, h2, 2); media.keep(h2); const deletions = P.count('DELETE');
  await media.release(h2); await media.flush(); assert.equal(P.count('DELETE'), deletions); assert.equal(P.kept.size, 3); assert.equal(media.imageOf(landed.id).uri, kept.image.uri); assert.equal(media.sweep({ olderThanMs: -1 }).removed, 0);

  /* a waiting launch built with the landed coin's picture and certificate made no pin of its own for them: giving it up deletes only its own metadata file */
  const h3 = media.begin({ image: landed.id }); const posts = P.count('POST'); const reused = await build(media, landed, h3, 2);
  assert.equal(P.count('POST'), posts + 1, 'only its metadata file was pinned'); assert.equal(reused.image.uri, kept.image.uri); assert.equal(reused.cert.uri, kept.cert.uri); assert.notEqual(reused.meta.id, undefined);
  assert.equal(reused.meta.id, kept.meta.id, 'the same bytes are the same file, here and on IPFS'); await media.release(h3);
  assert.equal(P.count('DELETE'), deletions, 'and that file was the landed coin\'s already'); assert.equal(P.kept.size, 3); assert.ok(media.readMetadata(kept.meta.id)); assert.ok(media.readCertificate(kept.cert.sha256));

  /* a file Pinata had already (another server with the same key pinned it): this server never takes it away */
  const elsewhere = jpg(8); await P.fetchImpl('https://uploads.pinata.cloud/v3/files', { method: 'POST', headers: { authorization: 'Bearer JWT' }, body: (() => { const f = new FormData(); f.append('network', 'public'); f.append('file', new Blob([elsewhere]), 'coin.jpg'); return f; })() });
  const theirs = await media.saveImage(elsewhere); const h4 = media.begin({ image: theirs.id }); const size = P.kept.size; await build(media, theirs, h4, 3); await media.release(h4);
  assert.equal(P.kept.size, size, 'its certificate and metadata file came and went, the picture that was there before stayed'); assert.match(media.imageOf(theirs.id).uri, /^ipfs:\/\//);

  /* two launches waiting with one picture: its pin goes with the last of them, and only then */
  const both = await media.saveImage(jpg(9)); const h5 = media.begin({ image: both.id }), h6 = media.begin({ image: both.id }); const b5 = await build(media, both, h5, 4); await build(media, both, h6, 5);
  const pictureFile = [...P.kept].find(([, f]) => `ipfs://${f.cid}` === b5.image.uri)[0];
  await media.release(h5); assert.ok(P.kept.has(pictureFile), 'the other launch still waits with it'); assert.match(media.imageOf(both.id).uri, /^ipfs:\/\//);
  await media.release(h6); assert.equal(P.kept.has(pictureFile), false); assert.equal(P.kept.size, size);

  /* a pin answered without an id, or one made longer ago than this call, is not this launch's to take away */
  for (const data of [{ cid: 'bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy' }, { id: '01919461-6d4c-7456-870d-0d1faeb90f46', cid: 'bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy', created_at: new Date(Date.now() - 3600_000).toISOString(), is_duplicate: false },
    { id: '01919461-6d4c-7456-870d-0d1faeb90f46', cid: 'bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy', created_at: new Date().toISOString(), is_duplicate: true }, { id: '../../v3/files', cid: 'bafkreigh2akiscaildcqabsyg3dfr6chu3fgpregiymsck7e7aqa4s52zy', created_at: new Date().toISOString(), is_duplicate: false }]) {
    const asked = []; const odd = openMedia({ dir: emptyDir(), publicUrl: 'https://thus.example', pinataJwt: 'JWT', fetchImpl: async (url, init) => { asked.push(`${init.method} ${url}`); return Response.json({ data }); } });
    const p = await odd.saveImage(jpg(10)); const h = odd.begin({ image: p.id }); await build(odd, p, h); await odd.release(h); assert.deepEqual(asked.filter(a => a.startsWith('DELETE')), [], JSON.stringify(data));
  }
});

test("a file whose address a listed coin's record or metadata names is never taken off IPFS, whoever pinned it", async () => {
  const P = pinata(); const uris = []; const media = openMedia({ dir: emptyDir(), publicUrl: 'https://thus.example', pinataJwt: 'JWT', fetchImpl: P.fetchImpl, keptUris: () => [undefined, '', ...uris] });
  const picture = await media.saveImage(jpg(20)); const hold = media.begin({ image: picture.id }); const built = await build(media, picture, hold);
  /* a coin read back from the chain turns out to name this very picture and certificate (another server pinned the same bytes for it) */
  uris.push(built.image.uri, built.cert.uri); await media.release(hold);
  assert.deepEqual(P.calls.filter(c => c.method === 'DELETE').map(c => `ipfs://${P.calls.find(x => x.id === c.id).cid}`), [built.meta.uri], 'only the metadata file no coin names was taken off');
  assert.equal(P.kept.size, 2); await media.flush(); assert.equal(P.kept.size, 2);
});

test('a pin that could not be taken off is tried again later, and is kept after all when a new launch asks for the same file', async () => {
  const P = pinata(); let time = 1_000_000; const logs = []; const dir = emptyDir();
  const open = () => openMedia({ dir, publicUrl: 'https://thus.example', pinataJwt: 'JWT', fetchImpl: P.fetchImpl, clock: () => time, log: m => logs.push(m) }); let media = open();
  const picture = await media.saveImage(jpg(11)); const hold = media.begin({ image: picture.id }); await build(media, picture, hold);
  P.state.down = true; await media.release(hold); assert.equal(P.count('DELETE'), 3); assert.equal(P.kept.size, 3, 'Pinata did not answer: the three are still there');
  await media.flush(); assert.equal(P.count('DELETE'), 3, 'not asked again at once'); time += 61_000; await media.flush(); assert.equal(P.count('DELETE'), 6, 'and asked again a minute later');
  /* across a restart the list of what is still to be taken off is kept */
  media = open(); const picturePin = P.calls.find(c => c.method === 'POST').id;
  /* the same picture in a new launch: Pinata answers that it has the file, which is the one waiting to be taken off. It stays, as this launch's. */
  const again = media.begin({ image: picture.id }); const built = await build(media, picture, again, 2); assert.match(built.image.uri, /^ipfs:\/\//);
  P.state.down = false; time += 3600_000; await media.flush();
  assert.ok(P.kept.has(picturePin), 'the picture the new launch was built with is still pinned'); assert.equal(P.kept.size, 3, 'the old certificate and metadata file are gone, the new ones are there');
  media.keep(again); time += 24 * 3600_000; await media.flush(); assert.ok(P.kept.has(picturePin)); assert.equal(P.kept.size, 3);
  /* Pinata never answering: after ten tries the file is left there, and that is said */
  const lost = await media.saveImage(jpg(12)); const h = media.begin({ image: lost.id }); await build(media, lost, h, 3); P.state.down = true; await media.release(h);
  for (let i = 0; i < 12; i++) { time += 7 * 3600_000; await media.flush(); }
  const tries = P.calls.filter(c => c.method === 'DELETE').length; time += 7 * 3600_000; await media.flush(); assert.equal(P.calls.filter(c => c.method === 'DELETE').length, tries, 'given up');
  assert.equal(logs.filter(m => /could not be taken off IPFS and is left there/.test(m)).length, 3);
});

test('taking pins off IPFS is one pass at a time, and giving a launch up does not wait for it', async () => {
  const P = pinata(); const slow = async (url, init) => { if (init?.method === 'DELETE') await new Promise(r => setTimeout(r, 40)); return P.fetchImpl(url, init); };
  const dir = emptyDir(); const media = openMedia({ dir, publicUrl: 'https://thus.example', pinataJwt: 'JWT', fetchImpl: slow });
  const picture = await media.saveImage(jpg(21)); const a = media.begin({ image: picture.id }); await build(media, picture, a, 1); const other = await media.saveImage(jpg(22)); const b = media.begin({ image: other.id }); await build(media, other, b, 2);
  /* given up: gone from the disk before Pinata has been asked anything */
  const first = media.release(a); assert.deepEqual([files(dir, 'meta').length, files(dir, 'certs').length, media.usage().holds, P.count('DELETE')], [1, 2, 1, 0], 'the other launch\'s metadata file, and its certificate with the note of its pin');
  const second = media.release(b); assert.deepEqual([files(dir, 'meta'), files(dir, 'certs'), media.usage().holds, P.kept.size], [[], [], 0, 6]);
  /* whoever asks meanwhile waits for the pass that is under way, and that pass goes on until nothing is left to take off */
  await Promise.all([first, second, media.flush(), media.flush()]); assert.equal(P.count('DELETE'), 6, 'each file asked for once'); assert.equal(P.kept.size, 0);
  await media.flush(); assert.equal(P.count('DELETE'), 6);
});

test('two launches built at the same moment with one new picture and certificate pin each of them once', async () => {
  const P = pinata(); const media = openMedia({ dir: emptyDir(), publicUrl: 'https://thus.example', pinataJwt: 'JWT', fetchImpl: P.fetchImpl });
  const picture = await media.saveImage(jpg(13)); const a = media.begin({ image: picture.id }), b = media.begin({ image: picture.id });
  const [x, y] = await Promise.all([build(media, picture, a, 1), build(media, picture, b, 1)]); assert.equal(x.image.uri, y.image.uri); assert.equal(x.cert.uri, y.cert.uri);
  assert.equal(P.calls.filter(c => c.method === 'POST' && `ipfs://${c.cid}` === x.image.uri).length, 1); assert.equal(P.calls.filter(c => c.method === 'POST' && `ipfs://${c.cid}` === x.cert.uri).length, 1);
  await media.release(a); assert.equal(P.kept.size, 3, 'the other still waits with all of it'); await media.release(b); assert.equal(P.kept.size, 0);
});

test("uploads share a part of the room: a visitor's own oldest give way first, then the oldest of whoever keeps the most", async () => {
  assert.equal(waitingShare(MEDIA_MAX), 128 * 1024 ** 2); assert.equal(waitingShare(4000), 1000); assert.equal(HOLDER_MAX, 3 * MAX_IMAGE);
  let time = 1000; const media = openMedia({ dir: emptyDir(), publicUrl: 'https://thus.example', maxTotalBytes: 4000, clock: () => ++time });
  const up = (n, holder, size = 300) => media.saveImage(jpg(n, size), { holder }); const there = list => list.map(p => media.hasImage(p.id));
  const a1 = await up(1, 'a'), a2 = await up(2, 'a'), b1 = await up(3, 'b'); assert.equal(media.usage().waiting, 900); assert.equal(media.usage().waitingMax, 1000);
  const c1 = await up(4, 'c'); assert.deepEqual(there([a1, a2, b1, c1]), [false, true, true, true], 'the oldest upload of the visitor who keeps the most made room');
  /* a visitor who fills the room alone only ever replaces their own: the others' single pictures stay */
  for (let n = 10; n < 30; n++) await up(n, 'a'); assert.deepEqual(there([b1, c1]), [true, true]); assert.ok(media.usage().waiting <= 1000);
  /* the same picture again is the same file: it is young again, and stays its first visitor's */
  const b2 = await up(3, 'd'); assert.equal(b2.id, b1.id); for (let n = 30; n < 40; n++) await up(n, 'd'); assert.equal(media.hasImage(b1.id), true);
  /* pictures cannot take the last of the room: that is for the metadata files and certificates of launches */
  const tight = openMedia({ dir: emptyDir(), publicUrl: 'https://thus.example', maxTotalBytes: 800 });
  await tight.saveCertificate('x'.repeat(520)); const full = await failing(() => tight.saveImage(jpg(1, 190))); assert.equal(full.statusCode, 507); assert.match(full.message, /holds no more pictures/);
  assert.ok((await tight.saveCertificate('y'.repeat(200))).sha256, 'a certificate still fits where a picture does not');

  /* one visitor: at most twelve uploads, and at most three of the largest */
  const wide = openMedia({ dir: emptyDir(), publicUrl: 'https://thus.example', clock: () => ++time }); const mine = [];
  for (let n = 0; n <= HOLDER_COUNT; n++) mine.push(await wide.saveImage(jpg(100 + n), { holder: 'v' }));
  assert.deepEqual(mine.map(p => wide.hasImage(p.id)), [false, ...Array(HOLDER_COUNT).fill(true)]); const other = await wide.saveImage(jpg(200), { holder: 'w' }); assert.equal(wide.hasImage(other.id), true);
  const large = []; for (let n = 0; n < 4; n++) large.push(await wide.saveImage(jpg(300 + n, 4_000_000), { holder: 'x' }));
  assert.deepEqual(large.map(p => wide.hasImage(p.id)), [false, true, true, true]); assert.equal(wide.hasImage(other.id), true);
  /* the server's own tools name no visitor: their uploads are bounded by the room alone */
  for (let n = 0; n < 20; n++) await wide.saveImage(jpg(400 + n)); assert.equal(wide.usage().waiting, 20 * 40 + 40 + HOLDER_COUNT * 40 + 3 * 4_000_000);
});

test('a picture a waiting launch was built with gives way to nobody, and one a landed launch was built with takes none of the uploads\' room', async () => {
  let time = 1000; const listedCoins = []; const media = openMedia({ dir: emptyDir(), publicUrl: 'https://thus.example', maxTotalBytes: 4000, clock: () => ++time, kept: () => listedCoins });
  const up = (n, holder) => media.saveImage(jpg(n, 300), { holder }); const p1 = await up(1, 'a'), p2 = await up(2, 'b'), p3 = await up(3, 'c');
  const h1 = media.begin({ image: p1.id }), h2 = media.begin({ image: p2.id }), h3 = media.begin({ image: p3.id }); await build(media, p1, h1, 1);
  const full = await failing(() => up(4, 'd')); assert.equal(full.statusCode, 507); assert.match(full.message, /no more pictures right now: try again in a few minutes/); assert.deepEqual([p1, p2, p3].map(p => media.hasImage(p.id)), [true, true, true]);
  /* the first lands: its picture is the coin's and takes none of the uploads' room any more */
  media.keep(h1); assert.equal(media.usage().waiting, 600); const p4 = await up(4, 'd'); assert.equal(media.hasImage(p4.id), true);
  /* the second is given up: its picture is an upload again, and the next upload that needs the room takes it */
  await media.release(h2); const p5 = await up(5, 'e'); assert.deepEqual([p1, p2, p3, p4, p5].map(p => media.hasImage(p.id)), [true, false, true, true, true]);
  /* a picture the list of coins names (a coin read back from the chain) is the coin's as well; so is one the server fetched for such a coin */
  await media.release(h3); listedCoins.push(p3.id); assert.equal(media.usage().waiting, 600); const fetched = await media.saveImage(jpg(6, 300), { keep: true }); assert.equal(media.usage().waiting, 600);
  for (let n = 20; n < 30; n++) await up(n, `v${n}`); assert.deepEqual([p1, p3, fetched].map(p => media.hasImage(p.id)), [true, true, true]); assert.equal(media.sweep({ olderThanMs: -1 }).removed > 0, true); assert.deepEqual([p1, p3, fetched].map(p => media.hasImage(p.id)), [true, true, true]);
});

test('what waits is written down: it is known again after a restart, and a list that names anything but its own files is not followed', async () => {
  const P = pinata(); const dir = emptyDir(); const open = () => openMedia({ dir, publicUrl: 'https://thus.example', pinataJwt: 'JWT', fetchImpl: P.fetchImpl }); let media = open();
  const picture = await media.saveImage(jpg(14)); const hold = media.begin({ image: picture.id, mint: 'Mint2', by: 'abcd' }); const built = await build(media, picture, hold); const was = media.holds();
  const written = JSON.parse(fs.readFileSync(path.join(dir, 'provisional.json'), 'utf8')); assert.deepEqual(written.holds[hold].items.map(i => i.kind).sort(), ['cert', 'cert.uri', 'image.uri', 'meta']); assert.ok(written.holds[hold].items.every(i => i.kind === 'cert' || /^0191/.test(i.pin)));
  media = open(); assert.deepEqual(media.holds(), was); assert.equal(media.sweep({ olderThanMs: -1 }).removed, 0, 'its picture is still the waiting launch\'s'); assert.equal(media.usage().holds, 1);
  await media.release(hold); assert.equal(P.kept.size, 0); assert.equal(media.readMetadata(built.meta.id), null); assert.equal(open().holds().length, 0);

  /* a list someone wrote by hand: nothing outside the store's own folders is touched, and nothing is deleted on IPFS by a name that is no id */
  const odd = emptyDir(); fs.writeFileSync(path.join(odd, 'coins.json'), '{"version":1,"coins":[]}'); const asked = [];
  fs.writeFileSync(path.join(odd, 'provisional.json'), JSON.stringify({ version: 1, holds: { aaaaaaaaaaaaaaaa: { at: 1, image: '../coins.json', mint: 'x', sent: 'yes', items: [{ kind: 'meta', id: '../../coins' }, { kind: 'cert', id: '../coins.json' }, { kind: 'image.uri', id: '../coins.json' }, { kind: 'other', id: 'a'.repeat(64) }, { kind: 'cert', id: 'b'.repeat(64), pin: '../../../v3/files' }] }, '../x': { items: [] } }, unpins: [{ pin: '../x', key: 'meta:1' }, { pin: 5 }] }));
  const strict = openMedia({ dir: odd, publicUrl: 'https://thus.example', pinataJwt: 'JWT', fetchImpl: async (url, init) => { asked.push(`${init.method} ${url}`); return Response.json({}); } });
  assert.deepEqual(strict.holds(), [{ id: 'aaaaaaaaaaaaaaaa', at: 1, by: '', mint: 'x', image: '', sent: false, seen: 0 }]); await strict.release('aaaaaaaaaaaaaaaa'); await strict.flush();
  assert.equal(fs.readFileSync(path.join(odd, 'coins.json'), 'utf8'), '{"version":1,"coins":[]}'); assert.deepEqual(asked, []);
  /* a list that cannot be read at all: the store opens, and everything on the disk stays */
  const broken = emptyDir(); fs.writeFileSync(path.join(broken, 'provisional.json'), '{ not json'); const said = []; const still = openMedia({ dir: broken, publicUrl: 'https://thus.example', log: m => said.push(m) });
  assert.deepEqual(still.holds(), []); assert.match(said.join(' '), /cannot be read: everything it named stays/);
});

test('that a launch is being sent is written down before it is, and a launch is not begun when nothing can be written down', async () => {
  const dir = emptyDir(); let media = openMedia({ dir, publicUrl: 'https://thus.example' }); const picture = await media.saveImage(jpg(15));
  const hold = media.begin({ image: picture.id, mint: 'Mint3' }); media.sent(hold); media.observe(hold, 412_000_123); media.sent('0'.repeat(16)); /* a launch from before holds were kept has none: nothing to write */
  media = openMedia({ dir, publicUrl: 'https://thus.example' }); assert.deepEqual(media.holds().map(h => [h.sent, h.seen]), [[true, 412_000_123]]);
  /* the list cannot be written (here: a folder stands where its next copy goes) */
  const second = media.begin({ image: picture.id }); fs.mkdirSync(path.join(dir, `provisional.json.${process.pid}.tmp`));
  assert.throws(() => media.sent(second)); assert.equal(media.holds().find(h => h.id === second).sent, false, 'and it is not taken to be sent');
  const refused = await failing(async () => media.begin({ image: picture.id })); assert.equal(refused.statusCode, 503); assert.match(refused.message, /cannot keep anything for a new launch right now/); assert.equal(media.holds().length, 2);
});
