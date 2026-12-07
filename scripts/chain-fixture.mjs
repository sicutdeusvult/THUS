// The chain tests run THUS against Meteora's own builds of its programs, in LiteSVM (tests/chain-*.test.mjs). Neither lives in this
// repository: the binaries are Meteora's and Metaplex's, and LiteSVM is a native add-on for Linux and macOS. This fetches them into
// .cache/chain-svm, where tests/helpers/bank.mjs looks for them:
//
//   npm run chain:fixture
//
// It fetches github.com/MeteoraAg/meteora-invent (Meteora's launch toolkit) at the commit the tests were written against, copies the
// programs its own tests load on a local validator (the Dynamic Bonding Curve at its mainnet address, the DAMM v2 pool program a curve
// graduates into, Metaplex for a coin's metadata) and the accounts they start with, checks the SHA-256 of every program, and installs
// litesvm there. Tests that need them skip themselves when they are missing.
//
//   npm run chain:fixture -- --from <a checkout of meteora-invent>     copies from a folder instead of fetching (the hashes are checked all the same)
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const DIR = path.resolve(process.env.THUS_SVM_DIR || path.join(ROOT, '.cache', 'chain-svm')); const FIX = path.join(DIR, 'fixtures');
const REPO = 'https://github.com/MeteoraAg/meteora-invent.git'; const COMMIT = 'bdc994c3f9e91253a419fd27e6d9f95d77aaba7c'; const FROM = 'studio/src/tests/artifacts'; const LITESVM = '0.8.0';
const WANT = {
  'dynamic_bonding_curve.so': '85f43457764052cb243060c3c6eed131861cf89419b121a2ea5a6f6009b52c7e',
  'metaplex.so': '5317d2209950836825b274f337dce6b9e027a5e8d122b3f89b64aa621caeacef',
  'cp_amm.so': '586ed1f98c38db6cc4f3f03382575a2ae82671c0532a29aeddd8aa77c56924c9',
};
const sha = f => createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const have = () => Object.entries(WANT).every(([f, h]) => fs.existsSync(path.join(FIX, f)) && sha(path.join(FIX, f)) === h) && fs.existsSync(path.join(FIX, 'accounts'));
const fromArg = process.argv.indexOf('--from'); const local = fromArg > 0 ? path.resolve(process.argv[fromArg + 1] || '') : '';

if (process.platform === 'win32') { console.error('LiteSVM has no Windows build: run the chain tests on Linux, macOS or WSL. Everything else in `npm test` runs here.'); process.exit(1); }
fs.mkdirSync(FIX, { recursive: true });

/** Copy the programs and the accounts out of a checkout, checking every program's hash on the way. Nothing in the checkout is run. */
function copyFrom(root) {
  const dir = path.join(root, ...FROM.split('/'));
  for (const [f, h] of Object.entries(WANT)) { const from = path.join(dir, f); if (!fs.existsSync(from)) throw new Error(`${f} is not in ${dir}`); const got = sha(from); if (got !== h) throw new Error(`${f} is not the binary the tests were written against (sha256 ${got}, expected ${h})`); fs.copyFileSync(from, path.join(FIX, f)); }
  const accounts = path.join(dir, 'accounts'); fs.mkdirSync(path.join(FIX, 'accounts'), { recursive: true }); let n = 0;
  for (const f of fs.readdirSync(accounts).filter(x => /^[1-9A-HJ-NP-Za-km-z]{32,44}\.json$/.test(x))) { const j = JSON.parse(fs.readFileSync(path.join(accounts, f), 'utf8')); if (j?.pubkey !== f.replace(/\.json$/, '') || !j.account || j.account.executable) continue; /* data accounts only, named by their own address */ fs.writeFileSync(path.join(FIX, 'accounts', f), JSON.stringify(j)); n++; }
  return n;
}

if (have()) console.log(`fixtures already in ${FIX}`);
else if (local) { const n = copyFrom(local); console.log(`fixtures copied to ${FIX} from ${local} (${Object.keys(WANT).length} programs, ${n} accounts)`); }
else {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'meteora-invent-')); /* a fresh, empty directory: nothing is run from it, files are copied out of it */
  try {
    execFileSync('git', ['init', '-q', tmp]); execFileSync('git', ['-C', tmp, 'fetch', '-q', '--depth', '1', REPO, COMMIT], { stdio: 'inherit' });
    execFileSync('git', ['-C', tmp, 'checkout', '-q', 'FETCH_HEAD', '--', FROM]);
    const n = copyFrom(tmp); console.log(`fixtures copied to ${FIX} (meteora-invent ${COMMIT.slice(0, 8)}: ${Object.keys(WANT).length} programs, ${n} accounts)`);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
}
if (!fs.existsSync(path.join(DIR, 'package.json'))) fs.writeFileSync(path.join(DIR, 'package.json'), JSON.stringify({ name: 'thus-chain-svm', private: true, description: 'LiteSVM for the chain tests (npm run chain:fixture)' }, null, 2));
if (fs.existsSync(path.join(DIR, 'node_modules', 'litesvm'))) console.log('litesvm already installed');
else { execFileSync('npm', ['install', '--prefix', DIR, '--no-audit', '--no-fund', '--save-exact', `litesvm@${LITESVM}`], { stdio: 'inherit' }); console.log(`litesvm ${LITESVM} installed in ${DIR}`); }
console.log('ready: npm run test:chain');
