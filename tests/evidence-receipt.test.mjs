import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { evidenceOf } from '../server/engine-view.mjs';
import { makeReceipt, checkReceipt, MAX_RECEIPT_BYTES } from '../server/evidence-receipt.mjs';
import { runCli } from '../cli/thusctl.mjs';
const hash = s => createHash('sha256').update(s).digest('hex');
const cert = 'theorem trivialTrue : True := trivial\n';
const issuer = { release: '0.7.0-dev.1', toolchain: 'sicutdeusvult/thus-lean:v4.36.0-thus.2', commit: 'a'.repeat(40) };
const fixture = (certificate = cert, pin = hash(cert)) => {
  const coin = { id: 'thus-abc', name: 'Thus', ticker: 'THUS', mode: 'mainnet', certificate, kernel: { backend: 'lean' }, lean: { checked: true }, chain: { certificate: { sha256: pin } }, createdAt: '2026-12-07' };
  return makeReceipt(evidenceOf(coin, null, { now: () => Date.parse('2026-12-08T10:00:00Z') }), certificate, issuer);
};
test('receipt preserves bytes and all three distinct reported evidence states', () => {
  const r = fixture(), v = checkReceipt(r, r.sha256);
  assert.equal(v.ok, true); assert.equal(v.certificate.sha256, hash(cert)); assert.equal(v.certificate.state, 'matches-record');
  assert.equal(v.reported.proof, 'certificate-reported-checked'); assert.equal(v.reported.chain, 'unavailable');
  assert.match(v.scope, /no signature, proof execution, or live chain verification/);
});
test('canonical v1 digest survives JSON key reordering, whitespace and Unicode', () => {
  const r = fixture(); r.payload.evidence.coin.name = '∴';
  const updated = makeReceipt(r.payload.evidence, cert, issuer);
  const roundtrip = JSON.parse(JSON.stringify({ sha256: updated.sha256, payload: { issuer, certificate: cert, evidence: r.payload.evidence }, format: updated.format }, null, 2));
  assert.equal(checkReceipt(roundtrip).ok, true);
});
test('tampered payload or expected digest is detected', () => {
  const r = fixture(); r.payload.evidence.coin.name = 'tampered'; assert.equal(checkReceipt(r).ok, false);
  assert.equal(checkReceipt(fixture(), '0'.repeat(64)).ok, false);
  const another = fixture(); another.payload.certificate += 'bad'; assert.equal(checkReceipt(another).certificate.consistent, false);
});
test('missing or mismatched on-chain digest remains distinct from receipt integrity', () => {
  for (const [source, pin, state] of [[cert, null, 'not-pinned'], [cert, '0'.repeat(64), 'differs-from-record'], [null, null, 'missing']]) {
    const v = checkReceipt(fixture(source, pin)); assert.equal(v.ok, true); assert.equal(v.certificate.state, state);
  }
});
test('reject malformed, unsupported and oversized receipts', () => {
  assert.throws(() => checkReceipt({ format: 'future' }));
  const r = fixture(); r.payload.evidence.coin.name = 'x'.repeat(MAX_RECEIPT_BYTES); assert.throws(() => checkReceipt(r), /size limit/);
  const r2 = fixture(); r2.payload.issuer.commit = 'no'; assert.throws(() => checkReceipt(r2), /invalid receipt payload/);
});
test('network export and offline checks do not execute certificate source or send it elsewhere', async () => {
  const r = fixture(), dir = await mkdtemp(path.join(tmpdir(), 'thus-receipt-')); let output = '', calls = 0;
  try {
    const file = path.join(dir, 'receipt.json'); await writeFile(file, JSON.stringify(r));
    const opts = { env: { THUS_URL: 'https://thus.example' }, write: s => output += s, fetchImpl: async (url) => { calls++; assert.equal(url, 'https://thus.example/api/engine/receipt/thus-abc'); return new Response(JSON.stringify(r), { headers: { 'content-type': 'application/json' } }); } };
    assert.equal(await runCli(['receipt', 'thus-abc'], opts), 0); assert.equal(JSON.parse(output).sha256, r.sha256);
    output = ''; assert.equal(await runCli(['receipt-check', file, r.sha256], opts), 0); assert.equal(JSON.parse(output).ok, true);
    assert.equal(await runCli(['receipt-check', file, '0'.repeat(64)], opts), 1); assert.equal(calls, 1);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
