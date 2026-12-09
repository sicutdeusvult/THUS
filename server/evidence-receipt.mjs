// A portable, unsigned record of a THUS observation. Integrity is not authenticity.
import { createHash } from 'node:crypto';

export const RECEIPT_FORMAT = 'thus-evidence-v1';
export const MAX_RECEIPT_BYTES = 1024 * 1024;
export const MAX_RECEIPT_FILE_BYTES = 4 * MAX_RECEIPT_BYTES;
const hex = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const hash = text => createHash('sha256').update(text, 'utf8').digest('hex');
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;

// v1 encoding: UTF-8 JSON, sorted object keys (JS code-unit order), array order
// preserved, no whitespace outside strings. This is not a digital signature.
function canonical(value, depth = 0) {
  if (depth > 32) throw new Error('receipt nesting exceeds 32 levels');
  if (value === null || typeof value === 'string' || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value))) return JSON.stringify(value);
  if (Array.isArray(value)) return '[' + value.map(v => canonical(v, depth + 1)).join(',') + ']';
  if (!object(value)) throw new Error('receipt contains a non-JSON value');
  return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonical(value[k], depth + 1)).join(',') + '}';
}
function payloadDigest(payload) {
  const encoded = canonical(payload);
  if (Buffer.byteLength(encoded, 'utf8') > MAX_RECEIPT_BYTES) throw new Error('receipt exceeds size limit');
  return hash(encoded);
}
export function makeReceipt(evidence, certificate, issuer) {
  const payload = JSON.parse(canonical({ evidence, certificate: typeof certificate === 'string' && certificate.length ? certificate : null, issuer }));
  const receipt = { format: RECEIPT_FORMAT, payload, sha256: payloadDigest(payload) };
  // Refuse to export a contradictory certificate record as an intact receipt.
  if (!checkReceipt(receipt).ok) throw new Error('receipt certificate differs from its observation');
  return receipt;
}
export function checkReceipt(receipt, expected = null) {
  if (!object(receipt) || Object.keys(receipt).sort().join(',') !== 'format,payload,sha256' || receipt.format !== RECEIPT_FORMAT || !hex(receipt.sha256) || !object(receipt.payload)) throw new Error('invalid THUS evidence receipt');
  if (expected !== null && !hex(expected)) throw new Error('expected receipt digest must be lowercase SHA-256');
  const p = receipt.payload, e = p.evidence, issuer = p.issuer;
  if (!object(e) || e.schema !== 1 || !object(e.coin) || typeof e.coin.id !== 'string' || !object(e.proof) || !object(e.certificate) || !object(e.chain) || !object(issuer) || typeof issuer.release !== 'string' || typeof issuer.toolchain !== 'string' || !/^[a-f0-9]{40}$/.test(issuer.commit || '') || !Number.isFinite(Date.parse(e.generatedAt))) throw new Error('invalid receipt payload');
  if (p.certificate !== null && (typeof p.certificate !== 'string' || !p.certificate.length)) throw new Error('invalid embedded certificate');
  const actual = payloadDigest(p), cert = p.certificate === null ? null : hash(p.certificate);
  const pin = e.certificate.recordedSha256;
  const certificateState = cert === null ? 'missing' : !hex(pin) ? 'not-pinned' : cert === pin ? 'matches-record' : 'differs-from-record';
  const integrity = actual === receipt.sha256 && (expected === null || actual === expected);
  const consistent = cert === e.certificate.sha256 && certificateState === e.certificate.state;
  return { ok: integrity && consistent, scope: 'Integrity and internal consistency only; no signature, proof execution, or live chain verification.', sha256: actual, integrity: integrity ? 'matches' : 'differs', independentlySuppliedDigest: expected === null ? 'not-supplied' : actual === expected ? 'matches' : 'differs', certificate: { consistent, sha256: cert, recordedSha256: pin, state: certificateState }, reported: { coin: e.coin.id, generatedAt: e.generatedAt, proof: e.proof.state, chain: e.chain.state, observedAt: e.chain.at } };
}
