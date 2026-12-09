#!/usr/bin/env node
// Prepare an audited production build. Uses a release archive pinned by SHA-256, never re-labels an old binary.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { unpackLeanArchive } from './lean-archive.mjs';
import { ROOT, LEAN_DIR } from '../server/kernel.mjs';
import { LEAN_PIN as pin, PACKED_LAKE, sourceProblems, releaseProblems, assertRelease } from '../server/release.mjs';
const run=(cmd,args,opts={})=>{const r=spawnSync(cmd,args,{cwd:ROOT,stdio:'inherit',...opts}); if(r.error || r.status!==0) throw new Error(`${cmd} failed (${r.error?.code || r.status || r.signal})`);};
const truthy=v=>/^(1|true|yes|on)$/i.test(String(v||'').trim());
const env={...process.env}; delete env.ELAN_TOOLCHAIN; delete env.LEAN_PATH;
function usable(lake) { try { const r=spawnSync(lake,['env','lean','--version'],{cwd:LEAN_DIR,env,encoding:'utf8',timeout:20000}); return r.status===0 && r.stdout.includes(`version ${pin.version},`) && r.stdout.includes(`commit ${pin.commit},`); } catch { return false; } }
async function archiveHash(file) { const hash=createHash('sha256'); for await (const chunk of fs.createReadStream(file)) hash.update(chunk); return hash.digest('hex'); }
async function main(){
  const issues=sourceProblems(); if(issues.length) throw new Error(issues.join('; '));
  const force=process.argv.includes('--force'); const current=releaseProblems();
  if (process.argv.includes('--check')) { assertRelease(); console.log(`[thus-build] audited ${pin.version} artifacts passed the release gate`); return; }
  const needsRuntimeLean=truthy(env.THUS_LEAN_CHECK);
  // An explicitly provided local toolchain is useful for developer/CI builds; a mismatch is never accepted.
  let lake = env.THUS_BUILD_LAKE ? path.resolve(env.THUS_BUILD_LAKE) : null;
  if (lake && !usable(lake)) throw new Error('THUS_BUILD_LAKE is not the pinned THUS Lean release');
  if (!force && !current.length && (!needsRuntimeLean || usable(PACKED_LAKE) || usable(env.LAKE || 'lake'))) { console.log(`[thus-build] existing audited ${pin.version} artifacts passed the release gate`); return; }
  if (!lake) {
    if (process.platform!=='linux'||process.arch!=='x64') throw new Error('The pinned binary toolchain is Linux x86-64. Build in WSL or Linux CI.');
    const cache=path.dirname(path.dirname(path.dirname(PACKED_LAKE))); fs.mkdirSync(cache,{recursive:true});
    if (!usable(PACKED_LAKE)) {
      const archive=env.THUS_LEAN_ARCHIVE ? path.resolve(env.THUS_LEAN_ARCHIVE) : path.join(cache,pin.archive);
      if(!fs.existsSync(archive)) {
        if(env.THUS_LEAN_ARCHIVE) throw new Error('THUS_LEAN_ARCHIVE file does not exist');
        const tmp=archive+'.partial';
        try { run('curl',['--fail','--location','--silent','--show-error','--retry','2','--max-time','600','--proto','=https','--proto-redir','=https','--output',tmp,`https://github.com/sicutdeusvult/thus-lean/releases/download/v${pin.version}/${pin.archive}`]); fs.renameSync(tmp,archive); } finally { fs.rmSync(tmp,{force:true}); }
      }
      if(fs.statSync(archive).size!==pin.archiveBytes || await archiveHash(archive)!==pin.archiveSha256) { if(!env.THUS_LEAN_ARCHIVE) fs.rmSync(archive,{force:true}); throw new Error('THUS Lean release archive SHA-256 or length mismatch'); }
      if(truthy(env.THUS_VERIFY_ATTESTATION)) run('gh',['attestation','verify',archive,'--repo','sicutdeusvult/thus-lean','--signer-workflow','sicutdeusvult/thus-lean/.github/workflows/thus-lean.yml','--source-ref',`refs/tags/v${pin.version}`,'--source-digest',pin.commit,'--deny-self-hosted-runners']);
      // Stage the verified archive so a failed extraction cannot leave a half-installed toolchain.
      const target=path.dirname(path.dirname(PACKED_LAKE));
      const stage=fs.mkdtempSync(path.join(cache,'.unpack-'));
      try {
        console.log('[thus-build] extracting verified Lean archive (streaming)');
        await unpackLeanArchive(archive,stage);
        const unpacked=path.join(stage,path.basename(target));
        if(!usable(path.join(unpacked,'bin','lake'))) throw new Error('Extracted toolchain does not report the pinned version and commit');
        fs.rmSync(target,{recursive:true,force:true});
        fs.renameSync(unpacked,target);
      } finally { fs.rmSync(stage,{recursive:true,force:true}); }
      if(!env.THUS_LEAN_ARCHIVE) fs.rmSync(archive,{force:true});
      if(!usable(PACKED_LAKE)) throw new Error('Extracted toolchain does not report the pinned version and commit');
    }
    lake=PACKED_LAKE;
  }
  if(force || current.length) {
    // Rebuild every object under the new compiler and regenerate both binaries, menu and manifest together.
    fs.rmSync(path.join(LEAN_DIR,'.lake'),{recursive:true,force:true});
    run(process.execPath,['scripts/lean-check.mjs','--build'],{env:{...env,LAKE:lake}});
  }
  assertRelease(); console.log(`[thus-build] ${pin.version}: ${pin.theorems} theorems, rebuilt kernel/model and release checks passed`);
}
try { await main(); } catch(e) { console.error(`[thus-build] ${e.message}`); process.exitCode=1; }
