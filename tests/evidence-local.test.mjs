import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, webcrypto } from 'node:crypto';
import { evidenceOf } from '../server/engine-view.mjs';
import { makeReceipt, checkReceipt } from '../server/evidence-receipt.mjs';
import { inspectReceiptBytes, MAX_EVIDENCE_FILE } from '../src/lib/evidence-local.mjs';

const hash = s => createHash('sha256').update(s).digest('hex');
const source = 'theorem trivialTrue : True := trivial\n-- ∴ <script>not executable</script>\n';
const issuer = { release: '0.7.0', toolchain: 'sicutdeusvult/thus-lean:v4.36.0-thus.3', commit: 'a'.repeat(40) };
const bytes = value => new TextEncoder().encode(JSON.stringify(value, null, 2));
const check = (r, expected = null) => inspectReceiptBytes(bytes(r), expected, webcrypto.subtle);
function fixture(cert = source, pin = hash(source)) {
  const coin = { id: 'thus-abc', name: 'Thus ∴', ticker: 'THUS', mode: 'mainnet', certificate: cert, kernel: { backend: 'lean' }, lean: { checked: true }, chain: { certificate: { sha256: pin } }, createdAt: '2026-12-07' };
  const time = '2026-12-09T06:00:00Z';
  const observation = { id: coin.id, at: time, verified: true, rows: [{ id: 'fee', words: 'Fee', want: '300', got: '300', ok: true }] };
  return makeReceipt(evidenceOf(coin, observation, { now: () => Date.parse(time) }), cert, issuer);
}
test('Web Crypto verifier matches existing server v1 format, including reordered keys and Unicode', async () => {
  const r = fixture();
  const reordered = { sha256: r.sha256, format: r.format, payload: { issuer:r.payload.issuer, certificate:r.payload.certificate, evidence:r.payload.evidence } };
  const local = await check(reordered, r.sha256);
  assert.deepEqual(local.report, checkReceipt(r,r.sha256));
  assert.equal(local.source, source);
  assert.equal(local.rows[0].got,'300');
  assert.equal(local.selfMatches,true);
});
test('tampering and independent expected-digest mismatch remain separate', async () => {
  const r = fixture(); r.payload.evidence.coin.name = 'Edited';
  assert.equal((await check(r)).selfMatches,false);
  const external = await check(fixture(),'0'.repeat(64));
  assert.equal(external.selfMatches,true);
  assert.equal(external.report.independentlySuppliedDigest,'differs');
  assert.equal(external.report.ok,false);
  const cert = fixture(); cert.payload.certificate += 'changed';
  assert.equal((await check(cert)).report.certificate.consistent,false);
});
test('internally intact receipts can report a mismatch or missing pin, without implying proof or chain authenticity', async () => {
  for (const [cert,pin,state] of [[source,'0'.repeat(64),'differs-from-record'],[source,null,'not-pinned'],[null,null,'missing']]) {
    const r=fixture(cert,pin), local=await check(r);
    assert.deepEqual(local.report,checkReceipt(r));
    assert.equal(local.report.certificate.state,state);
    assert.equal(local.report.independentlySuppliedDigest,'not-supplied');
    assert.match(local.report.scope,/no signature, proof execution, or live chain verification/);
  }
});
test('rejects hostile shapes, unsupported formats, depth and oversized payloads', async () => {
  const cases = [];
  let r=fixture(); r.format='future'; cases.push(r);
  r=fixture(); r.payload.evidence.proof.state={ html:'bad' }; cases.push(r);
  r=fixture(); r.payload.evidence.chain.rows[0].words={ html:'bad' }; cases.push(r);
  r=fixture(); r.payload.issuer.commit=['a'.repeat(40)]; cases.push(r);
  r=fixture(); let nested={}; for(let i=0;i<34;i++) nested={ next:nested }; r.payload.extra=nested; cases.push(r);
  r=fixture(); r.payload.extra='x'.repeat(1024*1024); cases.push(r);
  for(const item of cases) await assert.rejects(check(item));
  await assert.rejects(inspectReceiptBytes(new Uint8Array(MAX_EVIDENCE_FILE+1),null,webcrypto.subtle),/4 MiB/);
});
test('invalid UTF-8 and insecure contexts fail closed; source is never evaluated', async () => {
  await assert.rejects(inspectReceiptBytes(new Uint8Array([0xff]),null,webcrypto.subtle),/UTF-8 JSON/);
  await assert.rejects(inspectReceiptBytes(bytes(fixture()),null,null),/Web Crypto/);
  await assert.rejects(check(fixture(),'not-a-digest'),/64-digit/);
});
