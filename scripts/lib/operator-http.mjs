// A signing operator trusts only an explicitly selected local service. Numeric
// loopback calls are direct HTTP(S), without DNS, proxy or redirect handling.
import http from 'node:http';
import https from 'node:https';

export function operatorServer(raw) {
  const invalid = () => new Error('name the THUS server: --url https://your-site (use an origin without credentials, path, query or fragment)');
  if (typeof raw !== 'string' || !/^https?:\/\//.test(raw)) throw invalid();
  let u; try { u = new URL(raw); } catch { throw invalid(); }
  if (u.username || u.password || u.pathname !== '/' || u.search || u.hash || !['https:', 'http:'].includes(u.protocol)) throw invalid();
  const local = /^https?:\/\/(?:127\.0\.0\.1|\[::1\])(?::[0-9]{1,5})?\/?$/.test(raw);
  if (u.protocol === 'http:' && !local && u.hostname !== 'localhost') throw invalid();
  return Object.freeze({ root: u.origin, local });
}

export function requireLocalSigning(target, explicit) {
  if (!target?.local || explicit !== true) {
    throw new Error('refusing automatic signing: use a trusted service at literal 127.0.0.1 or [::1] with --trust-local-server. Remote signing is disabled.');
  }
}

export async function operatorRequest(target, path, init = {}) {
  const url = new URL(path, target.root);
  if (url.origin !== target.root || !path.startsWith('/') || path.startsWith('//')) throw new Error('unexpected operator request origin');
  const signal = AbortSignal.timeout(45_000);
  if (!target.local) return fetch(url, { ...init, signal, redirect: 'error' });
  // agent:false uses a fresh direct connection; do not inherit an HTTP proxy.
  const transport = url.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = transport.request(url, { method: init.method || 'GET', headers: init.headers, agent: false, signal }, res => {
      const status = res.statusCode;
      if (status >= 300 && status < 400) { res.resume(); reject(new Error('redirect refused')); return; }
      let size = 0;
      const chunks = [];
      res.on('error', reject);
      res.on('aborted', () => reject(new Error('incomplete response')));
      res.on('data', chunk => {
        size += chunk.length;
        if (size > 16 * 1024 * 1024) { res.destroy(); reject(new Error('operator response too large')); return; }
        chunks.push(chunk);
      });
      res.on('end', () => {
        const bytes = Buffer.concat(chunks);
        resolve({ status, ok: status >= 200 && status < 300,
          headers: new Headers(res.headers), json: async () => JSON.parse(bytes.toString('utf8')) });
      });
    });
    req.on('error', reject);
    req.end(init.body);
  });
}
