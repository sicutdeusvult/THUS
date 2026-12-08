// Evidence for THUS launches. This is a read-only observer, not a consensus validator.
import { createHash } from 'node:crypto';
const digest = text => typeof text === 'string' && text.length ? createHash('sha256').update(text, 'utf8').digest('hex') : null;
export const FOUNDATION = Object.freeze({ repository: 'https://github.com/solana-foundation/leanprover-solanalib', commit: '06f9e500a973055139810516bd23f39697799794', toolchain: 'leanprover/lean4:v4.34.0', integration: 'research-workspace' });
export function evidenceOf(coin, observed, { now = Date.now, unavailable = false } = {}) {
  const localHash = digest(coin.certificate); const pinned = coin.chain?.certificate?.sha256 || null;
  const validPin = typeof pinned === 'string' && /^[a-f0-9]{64}$/.test(pinned);
  const proofState = coin.lean?.checked === true ? 'certificate-reported-checked' : coin.kernel?.backend === 'lean' ? 'launch-model-checked' : 'not-checked';
  const rows = Array.isArray(observed?.rows) ? observed.rows : [];
  const readAt = observed?.at ?? null; const age = now() - Date.parse(readAt || '');
  const readState = !coin.chain ? 'not-on-chain' : unavailable || !observed || observed.id !== coin.id || rows.length === 0 || !Number.isFinite(age) || age < -60_000 || age > 60_000 ? 'unavailable' : observed.verified === true && rows.every(r => r.ok === true) ? 'matches' : 'differs';
  return {
    schema: 1, generatedAt: new Date(now()).toISOString(), scope: 'THUS launch model and recorded configuration; not deployed bytecode equivalence or consensus validation',
    coin: { id: coin.id, name: coin.name, ticker: coin.ticker, mode: coin.mode, sample: Boolean(coin.sample), mint: coin.chain?.mint ?? null, pool: coin.chain?.pool ?? null, graduatedPool: coin.chain?.dammPool ?? null, signature: coin.chain?.signature ?? null, slot: coin.chain?.slot ?? null, createdAt: coin.createdAt },
    proof: { state: proofState, kernel: coin.kernel?.lean ?? null, kernelSha256: coin.kernel?.sha256 ?? null, axioms: Array.isArray(coin.lean?.axioms) ? coin.lean.axioms : null },
    certificate: { sha256: localHash, recordedSha256: pinned, state: !localHash ? 'missing' : !validPin ? 'not-pinned' : localHash === pinned ? 'matches-record' : 'differs-from-record', path: `/api/coins/${encodeURIComponent(coin.id)}/certificate.lean` },
    chain: { state: readState, at: readAt, rows: readState === 'matches' || readState === 'differs' ? rows : [] },
  };
}
