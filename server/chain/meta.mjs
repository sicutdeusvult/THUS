// A coin's picture and its metadata file: what its record on chain points at.
//
// A coin's record on chain holds a name, a ticker and an address (a URI) of a small JSON file with the description and the picture. THUS
// writes that file and keeps the picture under the data directory, named by the hash of their content, so neither can be changed later
// without changing its address. With PINATA_JWT set, both are also pinned to IPFS and the record on chain points there (ipfs://…), so it
// does not depend on this server staying up; without it, the record points at this server (THUS_PUBLIC_URL), which then has to.
//
// A launch's certificate is kept the same way, by the SHA-256 of its text, and that number is written into the metadata file. The
// record on chain names the metadata file by its content and nobody can change the record, so nobody can later hand out another
// certificate for the coin: its hash would not be the one the chain leads to.
//
// Nothing is kept for good before a launch is on chain. Building a launch takes no signature, so what is written or pinned for one
// that is being built (its metadata file, its certificate, the pins) is written down as waiting (provisional.json, a `hold`). It
// becomes the coin's when the launch lands, and is taken away again, here and on IPFS, when the launch never happened. A picture is
// only an upload until then, and uploads share a small part of the room. What was on the disk before a hold, and everything a landed
// launch was built with, is never taken away.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';

export const MAX_IMAGE = 4_500_000;
const fail = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });

/** What kind of picture the bytes are, by their first bytes and never by what the request says: { mime, ext } or null. */
export function imageType(b) {
  if (!b || b.length < 12) return null;
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return { mime: 'image/png', ext: 'png' };
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { mime: 'image/jpeg', ext: 'jpg' };
  if (b.subarray(0, 6).toString('latin1') === 'GIF87a' || b.subarray(0, 6).toString('latin1') === 'GIF89a') return { mime: 'image/gif', ext: 'gif' };
  if (b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP') return { mime: 'image/webp', ext: 'webp' };
  return null;
}
const MIME = { png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp' };
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const writeOnce = (file, bytes) => { if (fs.existsSync(file)) return; const tmp = `${file}.${process.pid}.tmp`; fs.writeFileSync(tmp, bytes); fs.renameSync(tmp, file); };
const link = v => { const s = String(v ?? '').trim(); if (!s) return ''; if (s.length > 200 || !/^https:\/\/[^\s"'<>\\]+$/.test(s)) throw fail('a link must start with https:// and be at most 200 characters'); return s; };
/** A coin's links as its metadata file carries them. A link that is not one is refused in words (400), before anything is written for it. */
export const linksOf = (links = {}) => ({ website: link(links?.website), twitter: link(links?.x), telegram: link(links?.telegram) });

/** What this server keeps of pictures and metadata files, by default: well under the 1 GB disk render.yaml asks for. */
export const MEDIA_MAX = 600 * 1024 ** 2;
/** What must stay free on the disk after a picture is written: the list of coins lives on the same disk, and has to stay writable. */
export const DISK_MARGIN = 64 * 1024 ** 2;
/** What the pictures no landed launch was built with may take up together: a quarter of what is kept, and never more than 128 MB. */
export const waitingShare = max => Math.min(Math.floor(max / 4), 128 * 1024 ** 2);
/** What one visitor's uploads may take up before a launch is built with one (three of the largest), and how many they may be. */
export const HOLDER_MAX = 3 * MAX_IMAGE;
export const HOLDER_COUNT = 12;
/** Kept free of pictures, for the metadata files and certificates of launches: they are small, and a launch cannot do without them. */
const smallShare = max => Math.min(Math.floor(max / 8), 8 * 1024 ** 2);
const IMAGE_ID = /^[0-9a-f]{64}\.(png|jpg|gif|webp)$/;
/** The SHA-256 of a certificate's text, as its metadata carries it. */
export const certificateHash = text => sha(Buffer.from(String(text), 'utf8'));

/** `kept` names the pictures of the listed coins and `keptUris` the addresses their records and metadata files name (the engine knows
 *  both); `log` is told what could not be done; `clock` is for tests. */
export function openMedia({ dir, publicUrl, pinataJwt = '', pinataUrl = 'https://uploads.pinata.cloud/v3/files', pinataFilesUrl = 'https://api.pinata.cloud/v3/files/public', fetchImpl = fetch, maxTotalBytes = MEDIA_MAX, freeBytes = null, kept = () => [], keptUris = () => [], log = () => {}, clock = Date.now } = {}) {
  const mediaDir = path.join(dir, 'media'), metaDir = path.join(dir, 'meta'), certDir = path.join(dir, 'certs'); for (const d of [mediaDir, metaDir, certDir]) fs.mkdirSync(d, { recursive: true });
  const metaFile = id => path.join(metaDir, `${id}.json`), certFile = id => path.join(certDir, `${id}.lean`), noteFile = id => path.join(mediaDir, `${id}.uri`);
  const waitingMax = waitingShare(maxTotalBytes), small = smallShare(maxTotalBytes);
  /* every picture on the disk (its size, when it came, whose upload it was: not known again after a restart) and which of them are pinned */
  const pics = new Map(); const notes = new Set(); let total = 0;
  for (const f of fs.readdirSync(mediaDir)) { try { const st = fs.statSync(path.join(mediaDir, f)); total += st.size; if (IMAGE_ID.test(f)) pics.set(f, { size: st.size, at: st.mtimeMs, holder: '' }); else if (f.endsWith('.uri') && IMAGE_ID.test(f.slice(0, -4))) notes.add(f.slice(0, -4)); } catch { /* gone meanwhile */ } }
  for (const d of [metaDir, certDir]) for (const f of fs.readdirSync(d)) { try { total += fs.statSync(path.join(d, f)).size; } catch { /* gone meanwhile */ } }

  /* ------------------------------------------------------------ what waits for a launch to land */
  /* A hold is one launch that is being built or waits for its wallet: { at, by, mint, image, sent, seen, items }. Its items are what
     was written or pinned for it and is nobody else's yet: a metadata file ('meta'), a certificate ('cert'), the note of a pinned
     certificate ('cert.uri') or of a pinned picture ('image.uri'), each with Pinata's id of the pin where this server made one.
     Whatever no hold lists is kept for good. */
  const ledgerFile = path.join(dir, 'provisional.json'); const holds = new Map(); let unpins = [];
  const pinOk = v => typeof v === 'string' && /^[0-9A-Za-z-]{8,64}$/.test(v); const cidOk = v => typeof v === 'string' && /^[A-Za-z0-9]{40,100}$/.test(v);
  const idOk = (kind, id) => ({ meta: /^[0-9a-f]{40}$/, cert: /^[0-9a-f]{64}$/, 'cert.uri': /^[0-9a-f]{64}$/, 'image.uri': IMAGE_ID })[kind]?.test(String(id)) === true;
  if (fs.existsSync(ledgerFile)) {
    try {
      const d = JSON.parse(fs.readFileSync(ledgerFile, 'utf8'));
      for (const [id, h] of Object.entries(d.holds || {})) {
        if (!/^[0-9a-f]{16}$/.test(id) || !h || typeof h !== 'object') continue;
        const items = (Array.isArray(h.items) ? h.items : []).filter(i => i && idOk(i.kind, i.id)).map(i => ({ kind: i.kind, id: i.id, ...(pinOk(i.pin) ? { pin: i.pin, ...(cidOk(i.cid) ? { cid: i.cid } : {}) } : {}), ...(i.kind === 'meta' && Array.isArray(i.names) ? { names: i.names.filter(n => IMAGE_ID.test(String(n))) } : {}) }));
        holds.set(id, { at: Number(h.at) || 0, by: String(h.by || '').slice(0, 64), mint: String(h.mint || '').slice(0, 64), image: IMAGE_ID.test(String(h.image)) ? h.image : '', sent: h.sent === true, seen: Number(h.seen) || 0, items });
      }
      unpins = (Array.isArray(d.unpins) ? d.unpins : []).filter(u => u && pinOk(u.pin) && typeof u.key === 'string').map(u => ({ pin: u.pin, key: u.key.slice(0, 100), ...(cidOk(u.cid) ? { cid: u.cid } : {}), tries: Number(u.tries) || 0, next: 0 }));
    } catch { log('[thus] the list of what waits for a launch cannot be read: everything it named stays where it is'); }
  }
  const saveLedger = () => { const tmp = `${ledgerFile}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify({ version: 1, holds: Object.fromEntries(holds), unpins: unpins.map(({ next: _next, ...u }) => u) }) + '\n'); fs.renameSync(tmp, ledgerFile); };
  const noted = () => { try { saveLedger(); } catch (e) { log(`[thus] what waits for a launch could not be written down: ${String(e?.message || e).slice(0, 120)}`); } };
  /** The item of that kind and name in a hold other than `except`, or null: it waits with that launch. */
  const listed = (kind, id, except = '') => { for (const [hid, h] of holds) { if (hid === except) continue; const it = h.items.find(i => i.kind === kind && i.id === id); if (it) return it; } return null; };
  const track = (hold, item) => { const h = holds.get(hold); if (!h || h.items.some(i => i.kind === item.kind && i.id === item.id)) return; h.items.push({ ...item }); noted(); };
  /** A launch built with something another waiting launch put there waits for it too. What no hold lists was the server's before. */
  const share = (hold, kind, id) => { const it = hold ? listed(kind, id, hold) : null; if (it) track(hold, it); };

  /* the pictures a metadata file names, and how many files name each: a launch was built with it, so it is not removed while one does */
  const refs = new Map(); const namesOf = new Map();
  const nameIn = (metaId, text, extra = []) => {
    const set = namesOf.get(metaId) || new Set(); namesOf.set(metaId, set);
    for (const id of [...[...String(text).matchAll(/\/media\/([0-9a-f]{64}\.(?:png|jpg|gif|webp))/g)].map(m => m[1]), ...extra]) { if (!id || set.has(id)) continue; set.add(id); refs.set(id, (refs.get(id) || 0) + 1); }
  };
  const unname = metaId => { for (const id of namesOf.get(metaId) || []) { const n = (refs.get(id) || 1) - 1; if (n > 0) refs.set(id, n); else refs.delete(id); } namesOf.delete(metaId); };
  for (const f of fs.readdirSync(metaDir)) { if (f.endsWith('.json')) { try { nameIn(f.slice(0, -5), fs.readFileSync(path.join(metaDir, f), 'utf8')); } catch { /* unreadable: nothing is learned from it */ } } }
  /* a waiting launch's file names a pinned picture by its address on IPFS: which picture that is, the hold says */
  for (const h of holds.values()) for (const it of h.items) if (it.kind === 'meta' && it.names?.length && fs.existsSync(metaFile(it.id))) nameIn(it.id, '', it.names);

  /** What the disk still has free, or null where that cannot be asked. */
  const free = freeBytes || (() => { try { const st = fs.statfsSync(dir); return Number(st.bavail) * Number(st.bsize); } catch { return null; } });
  const room = (size, picture = false) => { if (total + size > maxTotalBytes - (picture ? small : 0)) return false; const f = free(); return f === null || f - size >= DISK_MARGIN; };

  /* ------------------------------------------------------------ whose a picture is */
  const claimed = new Set(); /* pictures this server fetched for a coin it found on chain: the coin's, though the list does not say so yet */
  const keptNow = () => { const set = new Set(claimed); for (const id of kept() || []) if (id) set.add(id); return set; };
  /** How many metadata files that still wait name each picture. */
  const waitingNames = () => { const seen = new Set(); const count = new Map(); for (const h of holds.values()) for (const it of h.items) { if (it.kind !== 'meta' || seen.has(it.id)) continue; seen.add(it.id); for (const id of namesOf.get(it.id) || []) count.set(id, (count.get(id) || 0) + 1); } return count; };
  /** A landed launch's or a listed coin's: never removed. */
  const lasting = (id, keep, waits) => keep.has(id) || (notes.has(id) && !listed('image.uri', id)) || (refs.get(id) || 0) - (waits.get(id) || 0) > 0;
  const held = () => new Set([...holds.values()].map(h => h.image).filter(Boolean));
  const removePicture = id => { const p = pics.get(id); try { fs.unlinkSync(path.join(mediaDir, id)); } catch { /* gone meanwhile */ } pics.delete(id); if (p) total -= p.size; };
  /** Room for one more upload of `size` bytes. A visitor's own oldest uploads give way first; when the uploads together would take
   *  more than their part, the oldest of whoever would keep the most gives way (this upload counted as its visitor's, so that whoever
   *  fills the room replaces their own). A picture a waiting launch was built with gives way to nobody, and neither does one a
   *  landed launch was built with: when only such are left, there is no room (507). */
  function makeRoom(holder, size) {
    const keep = keptNow(), waits = waitingNames(), busy = held(); const loose = []; let waiting = 0;
    for (const [id, p] of pics) { if (lasting(id, keep, waits)) continue; waiting += p.size; if (!busy.has(id)) loose.push({ id, ...p }); }
    const drop = p => { removePicture(p.id); loose.splice(loose.indexOf(p), 1); waiting -= p.size; };
    const oldest = who => loose.filter(p => p.holder === who).sort((a, b) => a.at - b.at);
    if (holder) for (let mine = oldest(holder); mine.length && (mine.length >= HOLDER_COUNT || mine.reduce((n, p) => n + p.size, 0) + size > HOLDER_MAX); mine = oldest(holder)) drop(mine[0]);
    while (waiting + size > waitingMax) {
      const by = new Map(); for (const p of loose) { const w = by.get(p.holder) || { bytes: p.holder === holder ? size : 0, first: p }; w.bytes += p.size; if (p.at < w.first.at) w.first = p; by.set(p.holder, w); }
      const most = [...by.values()].sort((a, b) => b.bytes - a.bytes || a.first.at - b.first.at)[0]; if (!most) throw fail('this server holds no more pictures right now: try again in a few minutes', 507);
      drop(most.first);
    }
  }

  /* ------------------------------------------------------------ IPFS */
  /* one thing at a time for each file: pinning it and taking that same pin away never cross */
  const lines = new Map();
  const inLine = (key, work) => { const run = (lines.get(key) || Promise.resolve()).then(work); const tail = run.catch(() => undefined); lines.set(key, tail); tail.then(() => { if (lines.get(key) === tail) lines.delete(key); }); return run; };
  /** Pin bytes to IPFS through Pinata. Answers { cid, file, ours }: `file` is Pinata's own id of the pin, and `ours` says that this
   *  very call made it. A file Pinata had already (another server with the same key pinned it, or this one long ago) is never taken
   *  away by this server. Only called when a key is set. */
  async function pin(bytes, name, type) {
    const form = new FormData(); form.append('network', 'public'); form.append('file', new Blob([bytes], { type }), name); form.append('name', name);
    const ac = new AbortController(); const timer = setTimeout(() => ac.abort(), 45_000); const started = Date.now();
    try {
      const r = await fetchImpl(pinataUrl, { method: 'POST', headers: { authorization: `Bearer ${pinataJwt}` }, body: form, signal: ac.signal }); const j = await r.json().catch(() => ({})); const cid = j?.data?.cid || j?.IpfsHash;
      if (!r.ok || !/^[A-Za-z0-9]{40,100}$/.test(String(cid || ''))) throw new Error(`status ${r.status}`);
      const file = pinOk(j?.data?.id) ? j.data.id : ''; const made = Date.parse(j?.data?.created_at);
      return { cid: String(cid), file, ours: Boolean(file) && j.data.is_duplicate !== true && Number.isFinite(made) && made >= started - 120_000 };
    }
    catch (e) { throw fail(`the file could not be pinned to IPFS (${String(e?.message || e).slice(0, 80)}). Nothing was launched: try again.`, 502); } finally { clearTimeout(timer); }
  }
  async function unpin(file) {
    const ac = new AbortController(); const timer = setTimeout(() => ac.abort(), 20_000);
    try { const r = await fetchImpl(`${pinataFilesUrl}/${file}`, { method: 'DELETE', headers: { authorization: `Bearer ${pinataJwt}` }, signal: ac.signal }); return r.ok || r.status === 404; } catch { return false; } finally { clearTimeout(timer); }
  }
  /** A pin this server just made for a waiting launch is that launch's until it lands, and every other launch's that waits with the
   *  same file. A pin whose removal was still to come and that was asked for again is the same file: it is not removed after all. */
  const claimPin = (hold, kind, id, p) => {
    const at = p.file ? unpins.findIndex(u => u.pin === p.file) : -1; if (at >= 0) unpins.splice(at, 1);
    const h = holds.get(hold); const mine = Boolean(h && p.file && (p.ours || at >= 0));
    if (mine) { if (!h.items.some(i => i.kind === kind && i.id === id)) h.items.push({ kind, id }); for (const o of holds.values()) for (const it of o.items) if (it.kind === kind && it.id === id) { it.pin = p.file; it.cid = p.cid; } }
    if (at >= 0 || mine) noted();
  };
  const named = () => new Set([...keptUris() || []].filter(Boolean).map(String));
  /** Take away the pins of launches that never happened: each is tried again later when Pinata does not answer, and left there after
   *  ten tries. One pass at a time: whoever asks while one is under way waits for that one, which goes on until nothing is due. */
  async function takeOff(u) {
    await inLine(u.key, async () => {
      if (!unpins.includes(u) || u.next > clock()) return; /* asked for again meanwhile: it stays */
      if (u.cid && named().has(`ipfs://${u.cid}`)) { unpins.splice(unpins.indexOf(u), 1); noted(); return; } /* a listed coin's record or metadata file names it: it stays, whoever pinned it */
      const gone = pinataJwt ? await unpin(u.pin) : false; if (!unpins.includes(u)) return;
      if (gone || ++u.tries >= 10) { unpins.splice(unpins.indexOf(u), 1); if (!gone) log(`[thus] a file of a launch that never happened could not be taken off IPFS and is left there (pin ${u.pin})`); }
      else u.next = clock() + Math.min(6 * 3600_000, 30_000 * 2 ** u.tries);
      noted();
    });
  }
  let flushing = null;
  const flush = () => (flushing ||= (async () => { for (let due = unpins.filter(u => u.next <= clock()); due.length; due = unpins.filter(u => u.next <= clock())) for (const u of due) await takeOff(u); })().finally(() => { flushing = null; }));
  const pinnedAt = id => { const note = noteFile(id); const uri = pinataJwt && fs.existsSync(note) ? fs.readFileSync(note, 'utf8').trim() : ''; return /^ipfs:\/\/[A-Za-z0-9]{40,100}$/.test(uri) ? uri : ''; };

  return {
    pinned: Boolean(pinataJwt),
    /** Keep a picture on this server. Answers { id, local, uri }: `local` is where this site serves it. Nothing is pinned yet: a
     *  picture is pinned when a launch is built with it (imageFor), so that a picture nobody launches with costs no pin. `holder`
     *  is whose upload it is (the visitor, as the rate limits know them); `keep` is for a picture this server fetched itself for a
     *  coin that is on chain. */
    async saveImage(bytes, { holder = '', keep = false } = {}) {
      if (!bytes?.length) throw fail('choose a picture'); if (bytes.length > MAX_IMAGE) throw fail('the picture is larger than 4.5 MB', 413);
      const kind = imageType(bytes); if (!kind) throw fail('the picture must be a PNG, a JPEG, a WebP or a GIF', 415);
      const id = `${sha(bytes)}.${kind.ext}`; const file = path.join(mediaDir, id); const who = String(holder || '');
      if (!fs.existsSync(file)) {
        if (!keep) makeRoom(who, bytes.length);
        if (!room(bytes.length, true)) throw fail('this server holds no more pictures', 507);
        writeOnce(file, bytes); total += bytes.length; pics.set(id, { size: bytes.length, at: clock(), holder: who });
      } else {
        const p = pics.get(id) || { size: bytes.length, at: 0, holder: '' }; pics.set(id, { ...p, at: clock(), holder: p.holder || who });
        try { const now = new Date(); fs.utimesSync(file, now, now); } catch { /* its age is only what sweep goes by */ }
      }
      if (keep) claimed.add(id);
      return { id, local: `/media/${id}`, uri: pinnedAt(id) || `${publicUrl}/media/${id}` };
    },
    /** A picture that was saved before, by its name: { id, local, uri } or null. `uri` is what a coin's metadata would name today. */
    imageOf(id) { if (!this.hasImage(id)) return null; return { id, local: `/media/${id}`, uri: pinnedAt(id) || `${publicUrl}/media/${id}` }; },
    /** The same for a launch that is being built: with a Pinata key the picture is pinned now, once, and where it went is kept beside
     *  it, so that every launch that uses it names the same address. With `hold`, a pin made here waits with that launch. */
    async imageFor(id, { hold = '' } = {}) {
      const image = this.imageOf(id); if (!image || !pinataJwt) return image;
      return inLine(`image:${id}`, async () => {
        const at = pinnedAt(id); if (at) { share(hold, 'image.uri', id); return { ...image, uri: at }; }
        if (!fs.existsSync(path.join(mediaDir, id))) return null;
        const bytes = fs.readFileSync(path.join(mediaDir, id)); const kind = imageType(bytes); const p = await pin(bytes, `coin.${kind.ext}`, kind.mime); const uri = `ipfs://${p.cid}`;
        writeOnce(noteFile(id), uri); notes.add(id); claimPin(hold, 'image.uri', id, p); return { ...image, uri };
      });
    },
    /** Remove the pictures nobody launched with: older than `olderThanMs`, named by no metadata file, never pinned, built into no
     *  launch that still waits, and not in `keep` (the pictures of the listed coins and of what is waiting for a wallet). A picture
     *  a landed launch was built with is never removed, whether or not that launch is known here. Answers how many were removed
     *  and how many bytes that freed. */
    sweep({ keep = new Set(), olderThanMs = 6 * 3600_000, now = Date.now() } = {}) {
      let removed = 0, bytes = 0; const busy = held(); const known = keptNow();
      for (const f of fs.readdirSync(mediaDir)) {
        if (!IMAGE_ID.test(f) || keep.has(f) || known.has(f) || busy.has(f) || refs.has(f) || fs.existsSync(noteFile(f))) continue;
        try { const file = path.join(mediaDir, f); const st = fs.statSync(file); if (now - st.mtimeMs < olderThanMs) continue; fs.unlinkSync(file); removed++; bytes += st.size; total -= st.size; pics.delete(f); } catch { /* gone meanwhile, or not ours to remove */ }
      }
      return { removed, bytes };
    },
    /** How much is kept and how much may be; of that, how much are pictures no landed launch was built with (`waiting`), and how many launches wait. */
    usage() { const keep = keptNow(), waits = waitingNames(); let waiting = 0; for (const [id, p] of pics) if (!lasting(id, keep, waits)) waiting += p.size; return { bytes: total, max: maxTotalBytes, free: free(), waiting, waitingMax, holds: holds.size }; },
    /** A picture this server keeps, by the name saveImage gave it: { bytes, mime } or null. */
    readImage(id) { const m = /^([0-9a-f]{64})\.(png|jpg|gif|webp)$/.exec(String(id)); if (!m) return null; const file = path.join(mediaDir, m[0]); return fs.existsSync(file) ? { bytes: fs.readFileSync(file), mime: MIME[m[2]] } : null; },
    hasImage(id) { return IMAGE_ID.test(String(id)) && fs.existsSync(path.join(mediaDir, String(id))); },
    /** Keep a launch's certificate, named by the SHA-256 of its text, and pin it to IPFS when there is a key. Answers { sha256, uri }:
     *  both go into the coin's metadata file. Nothing is ever read back from `uri` by this server: what it serves as a coin's
     *  certificate is what its own kernel program writes from the coin's numbers. With `hold`, what is written or pinned here for
     *  the first time waits with that launch. */
    async saveCertificate(text, ticker = 'coin', { hold = '' } = {}) {
      const bytes = Buffer.from(String(text), 'utf8'); if (!bytes.length || bytes.length > 16_384) throw fail('that is not a certificate');
      const sha256 = sha(bytes); const file = certFile(sha256); const note = `${file}.uri`;
      return inLine(`cert:${sha256}`, async () => {
        if (fs.existsSync(file)) share(hold, 'cert', sha256);
        else { if (!room(bytes.length)) throw fail('this server holds no more certificates', 507); writeOnce(file, bytes); total += bytes.length; track(hold, { kind: 'cert', id: sha256 }); }
        let uri = pinataJwt && fs.existsSync(note) ? fs.readFileSync(note, 'utf8').trim() : ''; if (!/^ipfs:\/\/[A-Za-z0-9]{40,100}$/.test(uri)) uri = '';
        if (uri) share(hold, 'cert.uri', sha256);
        else if (pinataJwt) { const p = await pin(bytes, `${String(ticker).replace(/[^A-Za-z0-9]/g, '') || 'coin'}.lean`, 'text/plain'); uri = `ipfs://${p.cid}`; writeOnce(note, uri); claimPin(hold, 'cert.uri', sha256, p); }
        return { sha256, uri: uri || `${publicUrl}/api/certificates/${sha256}.lean` };
      });
    },
    /** A certificate this server keeps, by its SHA-256: the bytes or null. */
    readCertificate(id) { const m = /^([0-9a-f]{64})(?:\.lean)?$/.exec(String(id)); if (!m) return null; const file = certFile(m[1]); return fs.existsSync(file) ? fs.readFileSync(file) : null; },
    /** Write a coin's metadata file. Answers { id, uri, json }: `uri` goes into the coin's record on chain. `certificate` is where the
     *  site serves the coin's certificate, `certificateSha256` the SHA-256 of its text, `certificateUri` a copy kept by that number,
     *  and `toolchain` the Lean the certificate is checked with. With `hold`, the file and its pin wait with that launch. */
    async saveMetadata({ name, symbol, description = '', image, imageId = '', links = {}, page = '', certificate = '', certificateSha256 = '', certificateUri = '', toolchain = '', hold = '' }) {
      const { website, twitter, telegram } = linksOf(links);
      if (certificateSha256 && !/^[0-9a-f]{64}$/.test(certificateSha256)) throw fail('that is not the SHA-256 of a certificate');
      const meta = { name, symbol, description, image, ...(website ? { website } : {}), ...(twitter ? { twitter } : {}), ...(telegram ? { telegram } : {}), ...(page ? { external_url: page } : {}), createdOn: publicUrl,
        extensions: { thus: { standard: 'thus-launch-v1', ...(certificate ? { certificate } : {}), ...(certificateSha256 ? { certificateSha256 } : {}), ...(certificateUri ? { certificateUri } : {}), ...(toolchain ? { toolchain } : {}) } } };
      const bytes = Buffer.from(JSON.stringify(meta, null, 2)); const id = sha(bytes).slice(0, 40); const file = metaFile(id); const names = IMAGE_ID.test(String(imageId)) ? [imageId] : [];
      if (fs.existsSync(file)) share(hold, 'meta', id);
      else { if (!room(bytes.length)) throw fail('this server holds no more metadata files', 507); writeOnce(file, bytes); total += bytes.length; track(hold, { kind: 'meta', id, names }); }
      nameIn(id, JSON.stringify(meta), names); /* from here on the picture belongs to a launch: for good once it has landed, till then with its hold */
      const p = pinataJwt ? await inLine(`meta:${id}`, async () => { const made = await pin(bytes, `${String(symbol).toLowerCase()}-metadata.json`, 'application/json'); claimPin(hold, 'meta', id, made); return made; }) : null;
      return { id, uri: p ? `ipfs://${p.cid}` : `${publicUrl}/api/meta/${id}.json`, json: meta };
    },
    readMetadata(id) { const m = /^([0-9a-f]{40})(?:\.json)?$/.exec(String(id)); if (!m) return null; const file = metaFile(m[1]); return fs.existsSync(file) ? fs.readFileSync(file) : null; },

    /** A launch is about to be built with `image`: from here on the picture gives way to nobody, and what is written or pinned
     *  for the launch waits with it. Answers the hold's name. `mint` is the coin's address-to-be, `by` whose launch it is. Refused
     *  (503) when it cannot be written down, since nothing could be taken away again later. */
    begin({ image = '', mint = '', by = '' } = {}) {
      const id = randomBytes(8).toString('hex'); holds.set(id, { at: clock(), by: String(by || '').slice(0, 64), mint: String(mint || '').slice(0, 64), image: IMAGE_ID.test(String(image)) ? image : '', sent: false, seen: 0, items: [] });
      try { saveLedger(); } catch { holds.delete(id); throw fail('this server cannot keep anything for a new launch right now: try again in a moment', 503); }
      return id;
    },
    /** The launches that wait: [{ id, at, by, mint, image, sent, seen }]. */
    holds() { return [...holds].map(([id, { items: _items, ...h }]) => ({ id, ...h })); },
    /** The coin's own keys are about to sign the launch: from here on a whole transaction exists, and whether it landed is the
     *  chain's to say. Written down first, and thrown when it cannot be. */
    sent(id) { const h = holds.get(id); if (!h || h.sent) return; h.sent = true; try { saveLedger(); } catch (e) { h.sent = false; throw e; } },
    /** The block height the chain was at when a sent launch was first asked after. */
    observe(id, height) { const h = holds.get(id); if (!h) return; h.seen = Number(height) || 0; noted(); },
    /** The launch is on chain: everything it was built with is the coin's, for good, also where another waiting launch used it too. */
    keep(id) {
      const h = holds.get(id); if (!h) return false; holds.delete(id);
      for (const it of h.items) for (const o of holds.values()) o.items = o.items.filter(i => !(i.kind === it.kind && i.id === it.id));
      noted(); return true;
    },
    /** The launch never happened: what was written or pinned for it alone is taken away, here at once and on IPFS as soon as Pinata
     *  answers. What another waiting launch was built with too stays for that one, and so does whatever no hold lists. The picture
     *  itself stays an upload, and goes the way of the uploads nobody launches with. */
    async release(id) {
      const h = holds.get(id); if (!h) return false; holds.delete(id);
      for (const it of h.items) {
        if (listed(it.kind, it.id)) continue;
        try {
          if (it.kind === 'meta') { const f = metaFile(it.id); if (fs.existsSync(f)) { const size = fs.statSync(f).size; fs.unlinkSync(f); total -= size; } unname(it.id); }
          else if (it.kind === 'cert') { const f = certFile(it.id); if (fs.existsSync(f)) { const size = fs.statSync(f).size; fs.unlinkSync(f); total -= size; } }
          else if (it.kind === 'cert.uri') fs.rmSync(`${certFile(it.id)}.uri`, { force: true });
          else { fs.rmSync(noteFile(it.id), { force: true }); notes.delete(it.id); }
        } catch (e) { log(`[thus] a file of a launch that never happened could not be removed: ${String(e?.message || e).slice(0, 120)}`); }
        if (it.pin) unpins.push({ pin: it.pin, key: `${it.kind.split('.')[0]}:${it.id}`, ...(it.cid ? { cid: it.cid } : {}), tries: 0, next: 0 });
      }
      if (unpins.length > 5000) { log(`[thus] ${unpins.length - 5000} files of launches that never happened are left on IPFS: too many wait to be taken off`); unpins = unpins.slice(-5000); }
      noted(); await flush(); return true;
    },
    /** Try again what could not be taken off IPFS before. */
    flush,
  };
}
