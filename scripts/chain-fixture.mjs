// The chain tests run THUS against Meteora's own builds of its programs, in LiteSVM (tests/chain-*.test.mjs). Neither lives in this
// repository: the binaries are Meteora's and Metaplex's, and LiteSVM is a native add-on for Linux and macOS. This fetches them into
// .cache/chain-svm, where tests/helpers/bank.mjs looks for them:
//
//   npm run chain:fixture
//
// It fetches github.com/MeteoraAg/meteora-invent (Meteora's launch toolkit) at the commit the tests were written against, copies the
// programs its own tests load on a local validator (the Dynamic Bonding Curve at its mainnet address, the DAMM v2 pool program a curve
// graduates into, Metaplex for a coin's metadata) and the accounts they start with, checks the SHA-256 of every program
// (server/chain/builds.mjs names them), and installs litesvm there. Tests that need them skip themselves when they are missing.
//
//   npm run chain:fixture -- --from <a checkout of meteora-invent>     copies from a folder instead of fetching (the hashes are checked all the same)
//
// The same programs as a cluster holds them today, read off the chain through an RPC endpoint and put in a folder of their own:
//
//   npm run chain:fixture -- --chain <an RPC endpoint> [--into <folder>]
//
// It reads each program's code out of the account the loader keeps it in, and the accounts the tests start with as that cluster holds
// them (one the cluster does not have stays the toolkit's). The folder is .cache/chain-svm/chain unless --into names another, and
// builds.json in it says what was read: which cluster, at which slot each program was last deployed, and each one's code as a SHA-256.
// To run the tests against it: THUS_SVM_FIXTURES=<that folder> npm run test:chain. Nothing is sent, and nothing in either folder is run
// outside the local chain.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { BUILDS, SOURCE, execOf, programDataOf, programDataHead, PROGRAM_DATA_HEAD, LOADER_UPGRADEABLE } from '../server/chain/builds.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const DIR = path.resolve(process.env.THUS_SVM_DIR || path.join(ROOT, '.cache', 'chain-svm')); const FIX = path.join(DIR, 'fixtures');
const REPO = `${SOURCE.repo}.git`; const COMMIT = SOURCE.commit; const FROM = SOURCE.path; const LITESVM = '1.4.0'; // First Node release containing the native x87/MMX cleanup (LiteSVM #398).
const WANT = Object.fromEntries(BUILDS.map(b => [b.file, b.sha256]));
const sha = f => createHash('sha256').update(fs.readFileSync(f)).digest('hex');
const have = () => Object.entries(WANT).every(([f, h]) => fs.existsSync(path.join(FIX, f)) && sha(path.join(FIX, f)) === h) && fs.existsSync(path.join(FIX, 'accounts'));
const fromArg = process.argv.indexOf('--from'); const local = fromArg > 0 ? path.resolve(process.argv[fromArg + 1] || '') : '';
const valueOf = flag => { const i = process.argv.indexOf(flag); return i > 0 ? String(process.argv[i + 1] || '') : ''; };
const chainRpc = valueOf('--chain'); const into = path.resolve(valueOf('--into') || path.join(DIR, 'chain'));
if (process.argv.includes('--chain') && !/^https?:\/\/\S+$/.test(chainRpc)) { console.error('--chain needs an RPC endpoint after it (https://…)'); process.exit(1); }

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
const litePackage = path.join(DIR, 'node_modules', 'litesvm', 'package.json');
const installedLite = () => fs.existsSync(litePackage) ? JSON.parse(fs.readFileSync(litePackage, 'utf8')).version : null;
if (installedLite() === LITESVM) console.log(`litesvm ${LITESVM} already installed`);
else { execFileSync('npm', ['install', '--prefix', DIR, '--no-audit', '--no-fund', '--save-exact', `litesvm@${LITESVM}`], { stdio: 'inherit' }); console.log(`litesvm ${LITESVM} installed in ${DIR}`); }
if (installedLite() !== LITESVM) throw new Error(`expected LiteSVM ${LITESVM}, got ${installedLite()}`);

/** The programs and the starting accounts as a cluster holds them, into `into`. The endpoint is named by its host only: the rest of it is usually a key. */
async function readChain(rpcUrl) {
  const { Connection, PublicKey } = await import('@solana/web3.js'); const { clusterOf } = await import('../server/chain/rpc.mjs');
  const conn = new Connection(rpcUrl, { commitment: 'confirmed', disableRetryOnRateLimit: false }); const host = (() => { try { return new URL(rpcUrl).host; } catch { return 'rpc'; } })();
  const cluster = await clusterOf(conn); fs.mkdirSync(path.join(into, 'accounts'), { recursive: true }); const programs = [];
  for (const b of BUILDS) {
    const own = await conn.getAccountInfo(new PublicKey(b.program), 'confirmed'); if (!own?.executable) throw new Error(`${b.name} is not on ${cluster} (${b.program})`);
    if (own.owner.toBase58() !== LOADER_UPGRADEABLE) throw new Error(`${b.name} is kept by a loader this script does not read (${own.owner.toBase58()})`);
    const at = programDataOf(own.data); if (!at) throw new Error(`${b.name}: its own account is not what the upgradeable loader writes`);
    const data = await conn.getAccountInfo(new PublicKey(at), 'confirmed'); const head = data ? programDataHead(data.data) : null; if (!head) throw new Error(`${b.name}: the account that holds its code could not be read`);
    /* written whole, zeros after the code and all: it is what the cluster's own loader is handed, and a program's last bytes can be zeros of its own */
    const code = Buffer.from(data.data).subarray(PROGRAM_DATA_HEAD); const e = execOf(code); fs.writeFileSync(path.join(into, b.file), code);
    programs.push({ program: b.program, id: b.id, file: b.file, exec: e.exec, bytes: e.bytes, slot: head.slot, authority: head.authority ? new PublicKey(head.authority).toBase58() : null, pinned: e.exec === b.exec && e.bytes === b.bytes });
    console.log(`${b.file}: ${e.bytes} bytes, code ${e.exec.slice(0, 16)}, last deployed at slot ${head.slot}${e.exec === b.exec ? ' (the build this release pins)' : ''}`);
  }
  /* the accounts the tests start with: as the cluster holds them, and the toolkit's own where the cluster has none */
  const names = fs.readdirSync(path.join(FIX, 'accounts')).filter(x => x.endsWith('.json')).sort(); let fromChain = 0, fromToolkit = 0;
  for (let i = 0; i < names.length; i += 50) {
    const part = names.slice(i, i + 50); const infos = await conn.getMultipleAccountsInfo(part.map(n => new PublicKey(n.replace(/\.json$/, ''))), 'confirmed');
    part.forEach((n, k) => { const a = infos[k]; const to = path.join(into, 'accounts', n);
      if (!a || a.executable) { fs.copyFileSync(path.join(FIX, 'accounts', n), to); fromToolkit++; return; }
      fs.writeFileSync(to, JSON.stringify({ pubkey: n.replace(/\.json$/, ''), account: { lamports: a.lamports, data: [Buffer.from(a.data).toString('base64'), 'base64'], owner: a.owner.toBase58(), executable: false, rentEpoch: 0, space: a.data.length } })); fromChain++; });
  }
  fs.writeFileSync(path.join(into, 'builds.json'), JSON.stringify({ from: 'chain', cluster, rpc: host, at: new Date().toISOString(), programs, accounts: { fromChain, fromToolkit } }, null, 2) + '\n');
  console.log(`${cluster} through ${host}: ${programs.length} programs and ${fromChain + fromToolkit} accounts (${fromChain} as the cluster holds them, ${fromToolkit} the toolkit's) in ${into}`);
  console.log(`to test against them: THUS_SVM_FIXTURES=${into} npm run test:chain`);
}
if (chainRpc) { try { await readChain(chainRpc); } catch (e) { const { withoutEndpoint } = await import('../server/chain/rpc.mjs'); console.error(`the cluster could not be read: ${withoutEndpoint(String(e?.message || e), chainRpc).replace(/\s+/g, ' ').slice(0, 300)}`); process.exit(1); } }
else console.log('ready: npm run test:chain');
