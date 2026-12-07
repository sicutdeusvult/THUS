#!/usr/bin/env node
// A look at the built site with sample launches: `npm run build` first, then this. Nothing it lists is kept beside your real data.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = { ...process.env, THUS_SAMPLES: '1', THUS_DATA_DIR: process.env.THUS_DATA_DIR || path.join(ROOT, 'data', 'demo') };
spawn(process.execPath, ['server.mjs'], { cwd: ROOT, env, stdio: 'inherit' }).on('exit', code => process.exit(code ?? 0));
