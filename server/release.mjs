// A release gate, not a proof checker. The audit and manifest must be produced by Lean, never synthesized here.
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { ROOT, LEAN_DIR, platformDir } from './kernel.mjs';
import { hashSources, readManifest, lintProofs, proofsView, sha256 } from './proofs.mjs';
export const RELEASE = JSON.parse(fs.readFileSync(path.join(ROOT,'package.json'),'utf8')).version;
export const LEAN_PIN = JSON.parse(fs.readFileSync(path.join(LEAN_DIR,'release-pin.json'),'utf8'));
export const PACKED_LAKE = path.join(ROOT,'.cache','lean-toolchain',LEAN_PIN.archive.replace(/\.tar\.zst$/,''),'bin','lake');
const sameMap = (a,b) => !!a && !!b && Object.keys({...a,...b}).every(k=>a[k]===b[k]);
const digest = file => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
export function sourceProblems(dir = LEAN_DIR) {
  const problems=[];
  try {
    if (fs.readFileSync(path.join(dir,'lean-toolchain'),'utf8').trim()!==LEAN_PIN.toolchain) problems.push('lean-toolchain does not match release pin');
    if (!sameMap(hashSources(dir), LEAN_PIN.sources)) problems.push('Lean sources differ from the tagged toolchain release');
    const lint=lintProofs(dir); if (!lint.ok || lint.theorems!==LEAN_PIN.theorems) problems.push(`source lint/theorem count mismatch: ${lint.theorems}`);
  } catch { problems.push('Lean source files unavailable'); }
  return problems;
}
export function releaseProblems(dir = LEAN_DIR) {
  const problems=sourceProblems(dir); if (problems.length) return problems;
  const man=readManifest(dir);
  if (!man || man.problem || man.toolchain!==LEAN_PIN.toolchain || !String(man.lean).includes(`version ${LEAN_PIN.version},`) || !String(man.lean).includes(`commit ${LEAN_PIN.commit},`)) return ['missing or stale Lean manifest; rebuild with the pinned toolchain'];
  const view=proofsView({dir});
  if (view.problem || view.counts.proven!==LEAN_PIN.theorems || view.counts.theorems!==LEAN_PIN.theorems || Object.keys(man.theorems).length!==LEAN_PIN.theorems || !sameMap(man.sources,LEAN_PIN.sources) || man.library?.inToolchain!==true) problems.push('manifest does not record a complete audited build of the pinned library');
  const where=platformDir(), suffix=process.platform==='win32'?'.exe':'';
  for(const name of ['kernel','model']) {
    const file=path.join(dir,'bin',where,`thus-${name}${suffix}`), rec=man[name]?.[where];
    try { if (!rec || fs.statSync(file).size!==rec.bytes || digest(file)!==rec.sha256) problems.push(`${name} binary differs from manifest`); } catch { problems.push(`${name} binary missing`); }
    if(name==='kernel' && rec?.sources!==sha256(JSON.stringify(hashSources(dir)))) problems.push('kernel sources differ from manifest');
    if(name==='model' && rec?.source!==sha256(fs.readFileSync(path.join(dir,'Model.lean'),'utf8'))) problems.push('model source differs from manifest');
  }
  // Match the exact menu and build identity printed by the actual shipped program.
  if (!problems.length) {
    const file=path.join(dir,'bin',where,`thus-kernel${suffix}`);
    try { const r=spawnSync(file,['menu'],{encoding:'utf8',timeout:10000}); const menu=JSON.parse(r.stdout); const expected=JSON.parse(fs.readFileSync(path.join(dir,'menu.json'),'utf8')); if(r.status!==0 || menu.kernel?.lean!==LEAN_PIN.version || JSON.stringify(menu)!==JSON.stringify(expected)) problems.push('shipped kernel/menu mismatch'); } catch { problems.push('cannot read shipped kernel/menu'); }
    const model=spawnSync(path.join(dir,'bin',where,`thus-model${suffix}`),[],{encoding:'utf8',input:'version\nraise 100000 10\n',timeout:10000}); const lines=String(model.stdout||'').trim().split('\n'); if(model.status!==0 || !lines[0]?.endsWith(` ${LEAN_PIN.version}`) || lines[1]!=='90000 10000 180 89820') problems.push('shipped model/version/graduation smoke test failed');
  }
  return problems;
}
export function lakeIsPinned(lake) {
  try { const env={...process.env}; delete env.ELAN_TOOLCHAIN; delete env.LEAN_PATH; const r=spawnSync(lake,['env','lean','--version'],{cwd:LEAN_DIR,env,encoding:'utf8',timeout:20000}); return r.status===0 && r.stdout.includes(`version ${LEAN_PIN.version},`) && r.stdout.includes(`commit ${LEAN_PIN.commit},`); } catch { return false; }
}
export function assertRelease() { const problems=releaseProblems(); if(problems.length) throw new Error(`THUS ${RELEASE} release gate: ${problems.join('; ')}. Run npm run prepare:lean before deployment.`); }
