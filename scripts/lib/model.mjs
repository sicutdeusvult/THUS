// The model program (lean/Model.lean, built as `thus-model`): the compiled definitions the theorems are about, asked what a trade pays.
// The random tests hand it one line a trade and compare its answer with what Meteora's program did.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { LEAN_DIR, platformDir } from '../../server/kernel.mjs';

const exe = process.platform === 'win32' ? 'thus-model.exe' : 'thus-model';
/** Where the model program may be, in the order it is looked for: the one THUS_MODEL names, this checkout's own build, the one shipped. */
export const modelCandidates = (env = process.env) => [String(env.THUS_MODEL || '').trim(), path.join(LEAN_DIR, '.lake', 'build', 'bin', exe), path.join(LEAN_DIR, 'bin', platformDir(), exe)].filter(Boolean);

/** Hand the program lines and get its answers, one for each line, in order. It runs as its own process and is not waited for with a
 *  blocking call: the local chain lives in this process and must keep answering. */
export function askModel(file, lines) {
  return new Promise((resolve, reject) => {
    if (!lines.length) return resolve([]);
    const child = spawn(file, [], { stdio: ['pipe', 'pipe', 'pipe'] }); const out = []; let err = '';
    child.stdout.on('data', d => out.push(d)); child.stderr.on('data', d => { err += d; }); child.on('error', reject);
    child.on('close', code => {
      if (code !== 0) return reject(new Error(`the model program ended with ${code}: ${err.trim().slice(0, 200)}`));
      const answers = Buffer.concat(out).toString('utf8').split('\n'); if (answers[answers.length - 1] === '') answers.pop();
      if (answers.length !== lines.length) return reject(new Error(`the model program answered ${answers.length} lines to ${lines.length}`));
      resolve(answers);
    });
    child.stdin.on('error', () => undefined); /* a program that ended early says so through its exit code */
    child.stdin.end(lines.join('\n') + '\n');
  });
}

let found;
/** The model program that runs here: { file, sha256, version, lean } or null. One that does not answer `version` is not one. */
export async function findModel({ env = process.env, fresh = false } = {}) {
  if (found !== undefined && !fresh) return found;
  found = null;
  for (const file of modelCandidates(env)) {
    try {
      if (!fs.existsSync(file)) continue;
      if (process.platform !== 'win32') { try { fs.chmodSync(file, 0o755); } catch { /* a read-only checkout: it may run anyway */ } } /* an upload through a web page drops the bit */
      const [line] = await askModel(file, ['version']); const m = String(line).match(/^thus-model (\d+\.\d+\.\d+) (\S+)$/); if (!m) continue;
      found = { file, sha256: createHash('sha256').update(fs.readFileSync(file)).digest('hex'), version: m[1], lean: m[2] }; break;
    } catch { /* not a program that runs here: the next place is tried */ }
  }
  return found;
}
