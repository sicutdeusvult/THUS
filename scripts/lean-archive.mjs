// The caller must verify the pinned archive digest before extracting it.
import fs from 'node:fs';
import * as zlib from 'node:zlib';
import { spawn, spawnSync } from 'node:child_process';
import { pipeline } from 'node:stream/promises';

export async function unpackLeanArchive(archive, destination) {
  // Node >=22.15 includes Zstandard, unlike Render's base OS. Stream to tar:
  // do not allocate the decompressed multi-GB toolchain or write a second archive.
  if (typeof zlib.createZstdDecompress !== 'function') {
    const result = spawnSync('tar', ['--zstd', '-xf', archive, '-C', destination], { stdio: 'inherit' });
    if (result.error || result.status !== 0) throw new Error('Lean extraction requires Node >=22.15 or an installed zstd executable (tar failed)');
    return;
  }
  const decoder = zlib.createZstdDecompress();
  // Consume the entire stream, including tar's end padding; fail on either decoder or tar errors.
  const tar = spawn('tar', ['--ignore-zeros', '-xf', '-', '-C', destination], { stdio: ['pipe', 'inherit', 'inherit'] });
  const done = new Promise((resolve, reject) => {
    tar.once('error', reject);
    tar.once('close', (code, signal) => code === 0 ? resolve() : reject(new Error(`tar exited (${code ?? signal})`)));
  });
  const copy = pipeline(fs.createReadStream(archive), decoder, tar.stdin);
  try { await Promise.all([copy, done]); }
  catch (error) {
    tar.kill();
    await Promise.allSettled([copy, done]);
    throw new Error(`Lean archive extraction failed: ${error.message}`, { cause: error });
  }
}
