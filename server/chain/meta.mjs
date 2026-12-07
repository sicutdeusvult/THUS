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
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';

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

/** What this server keeps of pictures and metadata files, by default: well under the 1 GB disk render.yaml asks for. */
export const MEDIA_MAX = 600 * 1024 ** 2;
/** What must stay free on the disk after a picture is written: the list of coins lives on the same disk, and has to stay writable. */
export const DISK_MARGIN = 64 * 1024 ** 2;
const IMAGE_ID = /^[0-9a-f]{64}\.(png|jpg|gif|webp)$/;
/** The SHA-256 of a certificate's text, as its metadata carries it. */
export const certificateHash = text => sha(Buffer.from(String(text), 'utf8'));

export function openMedia({ dir, publicUrl, pinataJwt = '', pinataUrl = 'https://uploads.pinata.cloud/v3/files', fetchImpl = fetch, maxTotalBytes = MEDIA_MAX, freeBytes = null } = {}) {
  const mediaDir = path.join(dir, 'media'), metaDir = path.join(dir, 'meta'), certDir = path.join(dir, 'certs'); for (const d of [mediaDir, metaDir, certDir]) fs.mkdirSync(d, { recursive: true });
  let total = 0; for (const d of [mediaDir, metaDir, certDir]) for (const f of fs.readdirSync(d)) { try { total += fs.statSync(path.join(d, f)).size; } catch { /* gone meanwhile */ } }
  /* the pictures a metadata file names: a launch was built with each of them, so each may be on chain, and none is ever removed */
  const named = new Set(); const nameIn = text => { for (const m of String(text).matchAll(/\/media\/([0-9a-f]{64}\.(?:png|jpg|gif|webp))/g)) named.add(m[1]); };
  for (const f of fs.readdirSync(metaDir)) { if (f.endsWith('.json')) { try { nameIn(fs.readFileSync(path.join(metaDir, f), 'utf8')); } catch { /* unreadable: nothing is learned from it */ } } }
  /** What the disk still has free, or null where that cannot be asked. */
  const free = freeBytes || (() => { try { const st = fs.statfsSync(dir); return Number(st.bavail) * Number(st.bsize); } catch { return null; } });
  const room = size => { if (total + size > maxTotalBytes) return false; const f = free(); return f === null || f - size >= DISK_MARGIN; };
  /** Pin bytes to IPFS through Pinata; answers the content id. Only called when a key is set. */
  async function pin(bytes, name, type) {
    const form = new FormData(); form.append('network', 'public'); form.append('file', new Blob([bytes], { type }), name); form.append('name', name);
    const ac = new AbortController(); const timer = setTimeout(() => ac.abort(), 45_000);
    try { const r = await fetchImpl(pinataUrl, { method: 'POST', headers: { authorization: `Bearer ${pinataJwt}` }, body: form, signal: ac.signal }); const j = await r.json().catch(() => ({})); const cid = j?.data?.cid || j?.IpfsHash; if (!r.ok || !/^[A-Za-z0-9]{40,100}$/.test(String(cid || ''))) throw new Error(`status ${r.status}`); return String(cid); }
    catch (e) { throw fail(`the file could not be pinned to IPFS (${String(e?.message || e).slice(0, 80)}). Nothing was launched: try again.`, 502); } finally { clearTimeout(timer); }
  }
  const pinnedAt = id => { const note = path.join(mediaDir, `${id}.uri`); const uri = pinataJwt && fs.existsSync(note) ? fs.readFileSync(note, 'utf8').trim() : ''; return /^ipfs:\/\/[A-Za-z0-9]{40,100}$/.test(uri) ? uri : ''; };
  return {
    pinned: Boolean(pinataJwt),
    /** Keep a picture on this server. Answers { id, local, uri }: `local` is where this site serves it. Nothing is pinned yet: a
     *  picture is pinned when a launch is built with it (imageFor), so that a picture nobody launches with costs no pin. */
    async saveImage(bytes) {
      if (!bytes?.length) throw fail('choose a picture'); if (bytes.length > MAX_IMAGE) throw fail('the picture is larger than 4.5 MB', 413);
      const kind = imageType(bytes); if (!kind) throw fail('the picture must be a PNG, a JPEG, a WebP or a GIF', 415);
      const id = `${sha(bytes)}.${kind.ext}`; const file = path.join(mediaDir, id);
      if (!fs.existsSync(file)) { if (!room(bytes.length)) throw fail('this server holds no more pictures', 507); writeOnce(file, bytes); total += bytes.length; }
      else { try { const now = new Date(); fs.utimesSync(file, now, now); } catch { /* its age is only what sweep goes by */ } }
      return { id, local: `/media/${id}`, uri: pinnedAt(id) || `${publicUrl}/media/${id}` };
    },
    /** A picture that was saved before, by its name: { id, local, uri } or null. `uri` is what a coin's metadata would name today. */
    imageOf(id) { if (!this.hasImage(id)) return null; return { id, local: `/media/${id}`, uri: pinnedAt(id) || `${publicUrl}/media/${id}` }; },
    /** The same for a launch that is being built: with a Pinata key the picture is pinned now, once, and where it went is kept beside
     *  it, so that every launch that uses it names the same address. */
    async imageFor(id) {
      const image = this.imageOf(id); if (!image || !pinataJwt || pinnedAt(id)) return image;
      const kind = imageType(fs.readFileSync(path.join(mediaDir, id))); const uri = `ipfs://${await pin(fs.readFileSync(path.join(mediaDir, id)), `coin.${kind.ext}`, kind.mime)}`;
      const note = path.join(mediaDir, `${id}.uri`); writeOnce(note, uri); return { ...image, uri };
    },
    /** Remove the pictures nobody launched with: older than `olderThanMs`, named by no metadata file, never pinned, and not in `keep`
     *  (the pictures of the listed coins and of what is waiting for a wallet). A picture a launch was built with is never removed,
     *  whether or not that launch is known here. Answers how many were removed and how many bytes that freed. */
    sweep({ keep = new Set(), olderThanMs = 6 * 3600_000, now = Date.now() } = {}) {
      let removed = 0, bytes = 0;
      for (const f of fs.readdirSync(mediaDir)) {
        if (!IMAGE_ID.test(f) || keep.has(f) || named.has(f) || fs.existsSync(path.join(mediaDir, `${f}.uri`))) continue;
        try { const file = path.join(mediaDir, f); const st = fs.statSync(file); if (now - st.mtimeMs < olderThanMs) continue; fs.unlinkSync(file); removed++; bytes += st.size; total -= st.size; } catch { /* gone meanwhile, or not ours to remove */ }
      }
      return { removed, bytes };
    },
    /** How much is kept, and how much may be. */
    usage() { return { bytes: total, max: maxTotalBytes, free: free() }; },
    /** A picture this server keeps, by the name saveImage gave it: { bytes, mime } or null. */
    readImage(id) { const m = /^([0-9a-f]{64})\.(png|jpg|gif|webp)$/.exec(String(id)); if (!m) return null; const file = path.join(mediaDir, m[0]); return fs.existsSync(file) ? { bytes: fs.readFileSync(file), mime: MIME[m[2]] } : null; },
    hasImage(id) { return IMAGE_ID.test(String(id)) && fs.existsSync(path.join(mediaDir, String(id))); },
    /** Keep a launch's certificate, named by the SHA-256 of its text, and pin it to IPFS when there is a key. Answers { sha256, uri }:
     *  both go into the coin's metadata file. Nothing is ever read back from `uri` by this server: what it serves as a coin's
     *  certificate is what its own kernel program writes from the coin's numbers. */
    async saveCertificate(text, ticker = 'coin') {
      const bytes = Buffer.from(String(text), 'utf8'); if (!bytes.length || bytes.length > 16_384) throw fail('that is not a certificate');
      const sha256 = sha(bytes); const file = path.join(certDir, `${sha256}.lean`); const note = `${file}.uri`;
      if (!fs.existsSync(file)) { if (!room(bytes.length)) throw fail('this server holds no more certificates', 507); writeOnce(file, bytes); total += bytes.length; }
      let uri = pinataJwt && fs.existsSync(note) ? fs.readFileSync(note, 'utf8').trim() : ''; if (!/^ipfs:\/\/[A-Za-z0-9]{40,100}$/.test(uri)) uri = '';
      if (pinataJwt && !uri) { uri = `ipfs://${await pin(bytes, `${String(ticker).replace(/[^A-Za-z0-9]/g, '') || 'coin'}.lean`, 'text/plain')}`; writeOnce(note, uri); }
      return { sha256, uri: uri || `${publicUrl}/api/certificates/${sha256}.lean` };
    },
    /** A certificate this server keeps, by its SHA-256: the bytes or null. */
    readCertificate(id) { const m = /^([0-9a-f]{64})(?:\.lean)?$/.exec(String(id)); if (!m) return null; const file = path.join(certDir, `${m[1]}.lean`); return fs.existsSync(file) ? fs.readFileSync(file) : null; },
    /** Write a coin's metadata file. Answers { id, uri, json }: `uri` goes into the coin's record on chain. `certificate` is where the
     *  site serves the coin's certificate, `certificateSha256` the SHA-256 of its text, `certificateUri` a copy kept by that number,
     *  and `toolchain` the Lean the certificate is checked with. */
    async saveMetadata({ name, symbol, description = '', image, imageId = '', links = {}, page = '', certificate = '', certificateSha256 = '', certificateUri = '', toolchain = '' }) {
      const website = link(links.website), twitter = link(links.x), telegram = link(links.telegram);
      if (certificateSha256 && !/^[0-9a-f]{64}$/.test(certificateSha256)) throw fail('that is not the SHA-256 of a certificate');
      const meta = { name, symbol, description, image, ...(website ? { website } : {}), ...(twitter ? { twitter } : {}), ...(telegram ? { telegram } : {}), ...(page ? { external_url: page } : {}), createdOn: publicUrl,
        extensions: { thus: { standard: 'thus-launch-v1', ...(certificate ? { certificate } : {}), ...(certificateSha256 ? { certificateSha256 } : {}), ...(certificateUri ? { certificateUri } : {}), ...(toolchain ? { toolchain } : {}) } } };
      const bytes = Buffer.from(JSON.stringify(meta, null, 2)); const id = sha(bytes).slice(0, 40);
      const file = path.join(metaDir, `${id}.json`); if (!fs.existsSync(file)) { if (!room(bytes.length)) throw fail('this server holds no more metadata files', 507); writeOnce(file, bytes); total += bytes.length; }
      nameIn(JSON.stringify(meta)); if (imageId) named.add(imageId); /* from here on the picture belongs to a launch */
      const cid = pinataJwt ? await pin(bytes, `${String(symbol).toLowerCase()}-metadata.json`, 'application/json') : '';
      return { id, uri: cid ? `ipfs://${cid}` : `${publicUrl}/api/meta/${id}.json`, json: meta };
    },
    readMetadata(id) { const m = /^([0-9a-f]{40})(?:\.json)?$/.exec(String(id)); if (!m) return null; const file = path.join(metaDir, `${m[1]}.json`); return fs.existsSync(file) ? fs.readFileSync(file) : null; },
  };
}
