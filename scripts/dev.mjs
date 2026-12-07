#!/usr/bin/env node
// Development: the server with sample launches on one port, and the site with live reload on another (Vite forwards /api to the server).
// Works the same in PowerShell, cmd and a Unix shell: both are started with this Node, no shell in between.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const apiPort = process.env.THUS_API_PORT || '8788';
const env = { ...process.env, PORT: apiPort, THUS_API_PORT: apiPort, THUS_SAMPLES: process.env.THUS_SAMPLES ?? '1', THUS_DATA_DIR: process.env.THUS_DATA_DIR || path.join(ROOT, 'data', 'dev') };
const run = (args, name) => { const c = spawn(process.execPath, args, { cwd: ROOT, env, stdio: 'inherit' }); c.on('exit', code => { if (code) console.error(`[dev] ${name} stopped with code ${code}`); stop(); }); return c; };
const children = [run(['server.mjs'], 'the server'), run([path.join('node_modules', 'vite', 'bin', 'vite.js')], 'the site')];
let stopping = false; function stop() { if (stopping) return; stopping = true; for (const c of children) c.kill(); process.exit(0); }
process.on('SIGINT', stop); process.on('SIGTERM', stop);
console.log('[dev] open http://127.0.0.1:5177');
