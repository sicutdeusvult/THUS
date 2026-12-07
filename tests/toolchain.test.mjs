// The name of a Lean toolchain, read: which Lean a page names, and the two lines a coin's page prints for a terminal.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { leanVersion, leanLabel, leanName, toolchainOf, officialOf, certificateFile, checkLines } from '../src/lib/toolchain.mjs';

const THUS = 'sicutdeusvult/thus-lean:v4.36.0-thus.1';

test('a Lean is called what it is: THUS Lean by its whole number, the official Lean by its own', () => {
  assert.equal(leanVersion('Lean (version 4.36.0-thus.1, x86_64-unknown-linux-gnu, commit 72bbcaea3635, Release)'), '4.36.0-thus.1');
  assert.equal(leanVersion('Lean (version 4.36.0, x86_64-unknown-linux-gnu, commit 611c117bfaf7, Release)'), '4.36.0');
  assert.equal(leanVersion('something else'), 'something else'); assert.equal(leanVersion(null), '');
  assert.equal(leanLabel('4.36.0-thus.1'), 'THUS Lean 4.36.0-thus.1'); assert.equal(leanLabel('4.36.0'), 'Lean 4.36.0'); assert.equal(leanLabel('4.36.0-rc1'), 'Lean 4.36.0-rc1');
  assert.equal(leanName({ lean: 'Lean (version 4.36.0-thus.1, x86_64-unknown-linux-gnu, commit 72bb, Release)' }), 'THUS Lean 4.36.0-thus.1');
  assert.equal(leanName({ lean: 'Lean (version 4.36.0, x86_64-unknown-linux-gnu, commit 611c, Release)' }), 'Lean 4.36.0');
});

test('a toolchain name gives its release page and the official Lean it is built from, and nothing when it is not a name', () => {
  assert.deepEqual(toolchainOf(THUS), { name: THUS, origin: 'sicutdeusvult/thus-lean', release: 'v4.36.0-thus.1', repo: 'https://github.com/sicutdeusvult/thus-lean', page: 'https://github.com/sicutdeusvult/thus-lean/releases/tag/v4.36.0-thus.1', official: '4.36.0' });
  assert.equal(toolchainOf(` ${THUS}\n`).name, THUS); assert.equal(toolchainOf('leanprover/lean4:v4.36.0').official, null);
  assert.deepEqual(officialOf(THUS), { version: '4.36.0', toolchain: 'leanprover/lean4:v4.36.0' }); assert.equal(officialOf('leanprover/lean4:v4.36.0'), null);
  for (const bad of ['', null, undefined, 'stable', 'leanprover/lean4:stable', '../lean:v4.36.0', 'a/b:v4.36.0-thus.1 && id', 'a/b:v4.36.0-thus.1\nrm', 'a/b/c:v1', 'a b/c:v1', 'https://x/y:v1', 'a.b/c:v1', 'a/b:v1+x', 'a/b:v1_x']) assert.equal(toolchainOf(bad), null, String(bad));
});

test('the two lines a coin\'s page prints: only for a THUS Lean, and only from parts that are safe in a shell', () => {
  assert.deepEqual(checkLines({ toolchain: THUS, origin: 'https://solanathus.fun', id: 'smpl-1a2b3c', ticker: 'SMPL' }), {
    file: 'SMPL.lean', save: 'curl -fsSL https://solanathus.fun/api/coins/smpl-1a2b3c/certificate.lean -o SMPL.lean', check: `elan run --install ${THUS} thus check SMPL.lean` });
  assert.equal(checkLines({ toolchain: THUS, origin: 'http://localhost:8787', id: 'So11111111111111111111111111111111111111112', ticker: 'A1' }).save, 'curl -fsSL http://localhost:8787/api/coins/So11111111111111111111111111111111111111112/certificate.lean -o A1.lean');
  /* a coin whose metadata carries the certificate's SHA-256 gets a line in between: is the file that was saved that text */
  assert.deepEqual(checkLines({ toolchain: THUS, origin: 'https://solanathus.fun', id: 'smpl-1a2b3c', ticker: 'SMPL', sha256: 'ab'.repeat(32) }), {
    file: 'SMPL.lean', save: 'curl -fsSL https://solanathus.fun/api/coins/smpl-1a2b3c/certificate.lean -o SMPL.lean', same: `echo "${'ab'.repeat(32)}  SMPL.lean" | sha256sum -c`, check: `elan run --install ${THUS} thus check SMPL.lean` });
  for (const sha256 of ['', 'AB'.repeat(32), 'ab'.repeat(31), `${'ab'.repeat(32)}"; rm -rf ~`, null, undefined]) assert.equal('same' in checkLines({ toolchain: THUS, origin: 'https://solanathus.fun', id: 'smpl-1a2b3c', ticker: 'SMPL', sha256 }), false, String(sha256));
  /* the official Lean has no `thus` tool and no theorems built in: the page then says to check next to the sources */
  assert.equal(checkLines({ toolchain: 'leanprover/lean4:v4.36.0', origin: 'https://solanathus.fun', id: 'smpl-1a2b3c', ticker: 'SMPL' }), null);
  for (const origin of ['', 'solanathus.fun', 'https://solanathus.fun/', 'https://solanathus.fun/x', 'https://a.b;id', 'https://$(id).x', 'javascript:alert(1)', 'https://a b']) assert.equal(checkLines({ toolchain: THUS, origin, id: 'smpl-1a2b3c', ticker: 'SMPL' }), null, origin);
  for (const id of ['', 'ab', 'a b c', 'smpl;id', '../x', 'x'.repeat(45)]) assert.equal(checkLines({ toolchain: THUS, origin: 'https://solanathus.fun', id, ticker: 'SMPL' }), null, id);
  /* a ticker that is not the plain capitals and digits the kernel asks for never reaches the line */
  assert.equal(certificateFile('SMPL'), 'SMPL.lean'); for (const t of ['smpl', 'A', 'TOOLONGTICKER', 'A B', 'A;B', '$(X)', '', null]) assert.equal(certificateFile(t), 'certificate.lean', String(t));
  const odd = checkLines({ toolchain: THUS, origin: 'https://solanathus.fun', id: 'smpl-1a2b3c', ticker: 'x;y' }); assert.equal(odd.file, 'certificate.lean'); assert.ok(odd.check.endsWith(' thus check certificate.lean')); assert.ok(odd.save.endsWith(' -o certificate.lean'));
  for (const line of Object.values(checkLines({ toolchain: THUS, origin: 'https://solanathus.fun', id: 'smpl-1a2b3c', ticker: 'SMPL' }))) assert.match(line, /^[A-Za-z0-9 ./:_-]+$/, 'nothing a shell reads as more than a word');
});
