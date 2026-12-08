// The list of launches. One JSON file under the data directory, written whole and atomically; small on purpose, a registry and not a database.
import fs from 'node:fs';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

const ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz';
/** A base58 string as bytes, or null when it is not base58. */
export function base58Decode(s) {
  let n = 0n; for (const ch of String(s)) { const v = ALPHABET.indexOf(ch); if (v < 0) return null; n = n * 58n + BigInt(v); }
  const bytes = []; while (n > 0n) { bytes.unshift(Number(n & 255n)); n >>= 8n; }
  for (const ch of String(s)) { if (ch === '1') bytes.unshift(0); else break; }
  return Uint8Array.from(bytes);
}
/** A Solana address: base58 for exactly 32 bytes. */
export const isWallet = s => typeof s === 'string' && /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(s) && base58Decode(s)?.length === 32;

/** A launch's id: its ticker and six random characters, so two coins with one ticker are still two coins. */
export const newId = ticker => `${String(ticker).toLowerCase()}-${[...randomBytes(6)].map(b => 'abcdefghjkmnpqrstuvwxyz23456789'[b % 31]).join('')}`;

/** What the list shows of a launch. A coin on chain also shows its mint, its picture and whether its pool is what Lean's plan says. */
export const row = c => ({ id: c.id, name: c.name, ticker: c.ticker, description: c.description, creator: c.creator, createdAt: c.createdAt, mode: c.mode, sample: Boolean(c.sample), tax: c.launch.tax, shield: c.launch.shield, guard: c.launch.guard, wallets: c.launch.shares.length, backend: c.kernel.backend,
  ...(c.chain ? { mint: c.chain.mint, image: c.image || '', verified: Boolean(c.chain.verified), graduated: Boolean(c.chain.graduatedAt) } : {}) });

export function openStore({ dir, max = 5000 } = {}) {
  const file = dir ? path.join(dir, 'coins.json') : null; let coins = []; let samples = [];
  if (file) { fs.mkdirSync(dir, { recursive: true }); if (fs.existsSync(file)) { try { const d = JSON.parse(fs.readFileSync(file, 'utf8')); if (Array.isArray(d.coins)) coins = d.coins; } catch { throw new Error(`${file} cannot be read: move it aside or mend it, the server will not write over it`); } } }
  const save = () => { if (!file) return; const tmp = `${file}.${process.pid}.tmp`; fs.writeFileSync(tmp, JSON.stringify({ version: 1, coins }) + '\n'); fs.renameSync(tmp, file); };
  const all = () => [...coins, ...samples].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  return {
    file,
    count: () => coins.length,
    setSamples: list => { samples = list; },
    /* by name or ticker, or by a coin's own address: its mint or its pool, to the letter */
    list({ q = '', limit = 60, offset = 0 } = {}) { const exact = String(q).trim(); const needle = exact.toLowerCase(); const rows = all().filter(c => !needle || c.name.toLowerCase().includes(needle) || c.ticker.toLowerCase().includes(needle) || c.id === exact || (c.chain && (c.chain.mint === exact || c.chain.pool === exact || c.chain.dammPool === exact))); const start = Math.max(0, Math.min(Number.MAX_SAFE_INTEGER, Math.trunc(Number(offset)) || 0)); const size = Math.max(1, Math.min(200, Math.trunc(Number(limit)) || 60)); return { total: rows.length, coins: rows.slice(start, start + size).map(row) }; },
    get: id => all().find(c => c.id === id) || null,
    /** A coin on chain by its mint, its pool or its id. */
    find: key => all().find(c => c.id === key || c.chain?.mint === key || c.chain?.pool === key || c.chain?.dammPool === key) || null,
    all: () => all(),
    add(coin) { if (coins.length >= max) throw Object.assign(new Error('the list is full'), { statusCode: 503 }); if (coin.chain && coins.some(c => c.chain?.mint === coin.chain.mint)) return coins.find(c => c.chain?.mint === coin.chain.mint); coins.push(coin); save(); return coin; },
    /** Change what is kept of a listed coin's place on chain (it graduated, its positions were found). Its launch and its certificate are never touched. */
    /** Fill in what could not be read when a coin was read back from the chain (its description, links and picture), once it can be.
     *  Only a coin that was read back, and only those words: its launch, its certificate and its place on chain are never touched. */
    mend(id, { description, image, links, missing }) { const c = coins.find(x => x.id === id); if (!c || !c.readBack) return null; if (description !== undefined) c.description = description; if (image !== undefined) c.image = image; if (links !== undefined) c.links = links; c.readBack = { ...c.readBack, missing }; save(); return c; },
    updateChain(id, patch) { const c = coins.find(x => x.id === id); if (!c || !c.chain) return null; c.chain = { ...c.chain, ...patch }; save(); return c; },
  };
}
