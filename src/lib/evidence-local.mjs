// Independent, read-only browser implementation of the published v1 receipt encoding.
// Hashes the parsed canonical JSON, not the file bytes. Never executes certificate source.
export const MAX_EVIDENCE_FILE = 4 * 1024 * 1024;
const MAX_PAYLOAD = 1024 * 1024;
const encoder = new TextEncoder();
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
const hex = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const nullableText = value => value === null || typeof value === 'string';
const text = value => typeof value === 'string';
const states = {
  proof: ['certificate-reported-checked', 'launch-model-checked', 'not-checked'],
  certificate: ['missing', 'not-pinned', 'matches-record', 'differs-from-record'],
  chain: ['not-on-chain', 'unavailable', 'matches', 'differs']
};
function canonical(value, depth = 0) {
  if (depth > 32) throw new Error('Receipt nesting exceeds 32 levels.');
  if (value === null || typeof value === 'boolean' || typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value))) return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(v => canonical(v, depth + 1)).join(',') + ']';
  if (!object(value)) throw new Error('Receipt contains a non-JSON value.');
  return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key], depth + 1)).join(',') + '}';
}
async function hash(value, subtle) {
  const digest = new Uint8Array(await subtle.digest('SHA-256', encoder.encode(value)));
  return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
}
export async function inspectReceiptBytes(bytes, expected = null, subtle = globalThis.crypto?.subtle) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0 || bytes.byteLength > MAX_EVIDENCE_FILE) throw new Error('Choose a nonempty receipt of at most 4 MiB.');
  if (expected !== null && !hex(expected)) throw new Error('Expected digest must be a 64-digit lowercase SHA-256.');
  if (!subtle || typeof subtle.digest !== 'function') throw new Error('Local SHA-256 requires Web Crypto in a secure context (HTTPS or localhost).');
  let r;
  try { r = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
  catch { throw new Error('Receipt is not valid UTF-8 JSON.'); }
  if (!object(r) || Object.keys(r).sort().join(',') !== 'format,payload,sha256' || r.format !== 'thus-evidence-v1' || !hex(r.sha256) || !object(r.payload)) throw new Error('Unsupported or malformed THUS evidence receipt.');
  const p = r.payload, e = p.evidence, issuer = p.issuer;
  if (!object(e) || e.schema !== 1 || !object(e.coin) || !text(e.coin.id) || !object(e.proof) || !object(e.certificate) || !object(e.chain) || !object(issuer) ||
      !text(issuer.release) || !text(issuer.toolchain) || !text(issuer.commit) || !/^[a-f0-9]{40}$/.test(issuer.commit) || !text(e.generatedAt) || !Number.isFinite(Date.parse(e.generatedAt)) ||
      !states.proof.includes(e.proof.state) || !states.certificate.includes(e.certificate.state) || !states.chain.includes(e.chain.state) ||
      !(e.certificate.sha256 === null || hex(e.certificate.sha256)) || !nullableText(e.certificate.recordedSha256) || !nullableText(e.chain.at) ||
      !Array.isArray(e.chain.rows) || !e.chain.rows.every(row => object(row) && text(row.id) && text(row.words) && text(row.want) && text(row.got) && typeof row.ok === 'boolean') ||
      !(p.certificate === null || (text(p.certificate) && p.certificate.length > 0))) throw new Error('Malformed receipt payload.');
  const encoded = canonical(p);
  if (encoder.encode(encoded).byteLength > MAX_PAYLOAD) throw new Error('Receipt payload exceeds 1 MiB.');
  const [actual, cert] = await Promise.all([hash(encoded, subtle), p.certificate === null ? Promise.resolve(null) : hash(p.certificate, subtle)]);
  const pin = e.certificate.recordedSha256;
  const state = cert === null ? 'missing' : !hex(pin) ? 'not-pinned' : cert === pin ? 'matches-record' : 'differs-from-record';
  const self = actual === r.sha256;
  const external = expected === null ? 'not-supplied' : actual === expected ? 'matches' : 'differs';
  const consistent = cert === e.certificate.sha256 && state === e.certificate.state;
  const integrity = self && external !== 'differs';
  return {
    report: { ok: integrity && consistent, scope: 'Integrity and internal consistency only; no signature, proof execution, or live chain verification.', sha256: actual,
      integrity: integrity ? 'matches' : 'differs', independentlySuppliedDigest: external,
      certificate: { consistent, sha256: cert, recordedSha256: pin, state },
      reported: { coin: e.coin.id, generatedAt: e.generatedAt, proof: e.proof.state, chain: e.chain.state, observedAt: e.chain.at } },
    declaredDigest: r.sha256, selfMatches: self,
    issuer: { release: issuer.release, toolchain: issuer.toolchain, commit: issuer.commit },
    source: p.certificate,
    rows: e.chain.rows.map(({ id, words, want, got, ok }) => ({ id, words, want, got, ok }))
  };
}
