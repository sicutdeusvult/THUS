import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { LEAN_DIR } from '../server/kernel.mjs';
import { sourceProblems, releaseProblems, LEAN_PIN } from '../server/release.mjs';
import { lintProofs } from '../server/proofs.mjs';
const temp = () => { const dir=fs.mkdtempSync(path.join(os.tmpdir(),'thus-release-')); fs.cpSync(LEAN_DIR,dir,{recursive:true,filter:f=>!f.includes(`${path.sep}.lake`)&&!f.includes(`${path.sep}bin`)}); return dir; };
test('all 12 tagged Lean source hashes match, 115 theorem declarations',()=>{assert.deepEqual(sourceProblems(),[]);assert.equal(lintProofs().theorems,115);assert.equal(LEAN_PIN.version,'4.36.0-thus.3');assert.equal(LEAN_PIN.commit,'1b0551075007bd5ee7bbc2844e9f955ab95973b8');assert.equal(LEAN_PIN.archiveSha256,'0366f96b648e2952e2971017d0bc7f1f1d625c38506cd306fa1616b48b863d52');assert.equal(LEAN_PIN.archiveBytes,611045284);assert.equal(Object.keys(LEAN_PIN.sources).length,12)});
test('an old manifest cannot be presented as a checked .3 build',()=>{const dir=temp();try{fs.writeFileSync(path.join(dir,'manifest.json'),JSON.stringify({version:1,toolchain:'sicutdeusvult/thus-lean:v4.36.0-thus.1',sources:{},theorems:{}}));assert.match(releaseProblems(dir).join(' '),/stale Lean manifest/)}finally{fs.rmSync(dir,{recursive:true,force:true})}});
test('the source gate catches a changed source or toolchain even before build',()=>{const dir=temp();try{fs.appendFileSync(path.join(dir,'Thus','Graduation.lean'),'\n-- changed\n');assert.match(sourceProblems(dir).join(' '),/sources differ/);fs.writeFileSync(path.join(dir,'lean-toolchain'),'sicutdeusvult/thus-lean:v4.36.0-thus.1');assert.match(sourceProblems(dir).join(' '),/does not match release pin/)}finally{fs.rmSync(dir,{recursive:true,force:true})}});

// Exercise actual Zstandard and tar with a PATH containing tar but not zstd.
import * as zlib from 'node:zlib';
import { spawnSync } from 'node:child_process';
import { unpackLeanArchive } from '../scripts/lean-archive.mjs';
const nativeZstd = process.platform === 'linux' && typeof zlib.zstdCompressSync === 'function';
test('extracts a real tar.zst without the zstd executable; rejects corrupt archives', { skip: !nativeZstd }, async () => {
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'thus-unpack-'));
  const oldPath=process.env.PATH;
  try {
    const tarPath=oldPath.split(path.delimiter).map(p=>path.join(p,'tar')).find(p=>fs.existsSync(p));
    assert.ok(tarPath,'GNU tar required');
    const input=path.join(dir,'source'), out=path.join(dir,'out'), tools=path.join(dir,'tools');
    for (const p of [input,out,tools]) fs.mkdirSync(p);
    fs.symlinkSync(fs.realpathSync(tarPath),path.join(tools,'tar'));
    const script=Buffer.from('#!/bin/sh\necho fixture\n');
    fs.writeFileSync(path.join(input,'lean'),script,{mode:0o755});
    const raw=spawnSync(tarPath,['-cf','-','-C',input,'.']);
    assert.equal(raw.status,0);
    const archive=path.join(dir,'fixture.tar.zst');
    fs.writeFileSync(archive,zlib.zstdCompressSync(raw.stdout));
    process.env.PATH=tools;
    await unpackLeanArchive(archive,out);
    assert.deepEqual(fs.readFileSync(path.join(out,'lean')),script);
    assert.ok(fs.statSync(path.join(out,'lean')).mode & 0o111);
    fs.writeFileSync(archive,Buffer.from('not zstandard'));
    await assert.rejects(unpackLeanArchive(archive,out),/extraction failed/);
    fs.writeFileSync(archive,zlib.zstdCompressSync(Buffer.from('not a tar archive')));
    await assert.rejects(unpackLeanArchive(archive,out),/extraction failed/);
    process.env.PATH=path.join(dir,'nonexistent');
    await assert.rejects(unpackLeanArchive(archive,out),/extraction failed/);
  } finally { process.env.PATH=oldPath; fs.rmSync(dir,{recursive:true,force:true}); }
});
