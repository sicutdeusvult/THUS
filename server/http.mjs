// Small things every route needs: a JSON answer, a body with a size limit, a rate limit, and the files of the built site.
import fs from 'node:fs';
import path from 'node:path';
import { isIP } from 'node:net';

const SECURITY = {
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self'; connect-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
};
export function send(res, status, body, headers = {}) { res.writeHead(status, { ...SECURITY, ...headers }); res.end(body); }
export function json(res, status, data, headers = {}) { send(res, status, JSON.stringify(data), { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers }); }
export const fail = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });

/** The request's JSON body; refuses more than `limit` bytes and anything that is not an object. */
export function readJson(req, limit = 16 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; let over = false; const parts = [];
    req.on('data', d => { size += d.length; if (over) return; if (size > limit) { over = true; parts.length = 0; reject(fail('the request is too large', 413)); if (size > 64 * limit) req.destroy(); } else parts.push(d); }); /* what is over the limit is read and dropped, so the answer can still be sent; a flood is cut off */
    req.on('error', reject);
    req.on('end', () => { if (over) return; try { const v = JSON.parse(Buffer.concat(parts).toString('utf8') || '{}'); if (!v || typeof v !== 'object' || Array.isArray(v)) throw new Error('not an object'); resolve(v); } catch { reject(fail('the request is not JSON')); } });
  });
}

/** The request's body as bytes; refuses more than `limit`. */
export function readBytes(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0; let over = false; const parts = [];
    req.on('data', d => { size += d.length; if (over) return; if (size > limit) { over = true; parts.length = 0; reject(fail('the file is too large', 413)); if (size > 4 * limit) req.destroy(); } else parts.push(d); });
    req.on('error', reject); req.on('end', () => { if (!over) resolve(Buffer.concat(parts)); });
  });
}

function address(value) {
  if (typeof value !== 'string' || value.length > 45 || value.includes('%')) return null;
  if (isIP(value) === 4) return value;
  if (isIP(value) !== 6) return null;
  const ip = new URL('http://[' + value + ']').hostname.slice(1,-1);
  const mapped = /^::ffff:([0-9a-f]+):([0-9a-f]+)$/.exec(ip);
  if (!mapped) return ip;
  const [a,b] = mapped.slice(1).map(hex => parseInt(hex,16));
  return [a>>8,a&255,b>>8,b&255].join('.');
}

// Only list exact proxy peers that append the address of their actual caller.
// With no trusted peers, the socket determines the bucket unconditionally.
export function clientResolver(config = '') {
  const trusted = new Set();
  for (const token of config.split(',').map(s => s.trim()).filter(Boolean)) {
    const ip = address(token);
    if (!ip) throw new Error('THUS_TRUSTED_PROXY_IPS requires literal IP addresses');
    trusted.add(ip);
  }
  return req => {
    const peer = address(req.socket?.remoteAddress) || 'unknown';
    if (!trusted.has(peer)) return peer;
    const forwarded = req.headers?.['x-forwarded-for'];
    if (typeof forwarded !== 'string' || forwarded.length > 1024) return peer;
    const hops = forwarded.split(',');
    if (hops.length > 16) return peer;
    for (let i = hops.length-1; i >= 0; --i) {
      const ip = address(hops[i].trim());
      if (!ip) return peer;
      if (!trusted.has(ip)) return ip;
    }
    return peer;
  };
}
export const clientOf = clientResolver();

/** `allow(key)` answers whether one more request fits in the window: `max` a `windowMs` for each key. */
export function rateLimiter({ max, windowMs, total = max * 8, maxKeys = 4096, clock = Date.now }) {
  const seen = new Map();
  let remaining = total, reset = 0;
  return key => {
    const now = clock();
    if (now >= reset) {
      reset = now + windowMs;
      remaining = total;
      for (const [k,v] of seen) if (v.reset <= now) seen.delete(k);
    }
    if (!remaining) return false;
    let entry = seen.get(key);
    if (!entry || now >= entry.reset) {
      if (!entry && seen.size >= maxKeys) return false;
      seen.set(key,entry = { count:0, reset:now + windowMs });
    }
    if (entry.count >= max) return false;
    ++entry.count;
    --remaining;
    return true;
  };
}

// Bound in-flight work independently of client identity. Farm receipts and
// submissions have dedicated capacity even during a burst of preparations.
export function apiCapacity() {
  const pool = max => {
    let active = 0;
    return async work => {
      if (active >= max) throw fail('Busy, please retry later',429);
      ++active;
      try { return await work(); }
      finally { --active; }
    };
  };
  const launch = pool(4), prepare = pool(16), submit = pool(16), read = pool(64);
  const farmRead = pool(24), farmPrepare = pool(16), farmSubmit = pool(16), farmReceipt = pool(16);
  return (method, path, work) => {
    if (path === '/api/health') return work();
    if (path === '/api/farm/submit') return farmSubmit(work);
    if (path === '/api/farm/receipt') return farmReceipt(work);
    if (path === '/api/farm/prepare') return farmPrepare(work);
    if (path.startsWith('/api/farm/')) return farmRead(work);
    if (method === 'GET' || method === 'HEAD') return read(work);
    if (['/api/coins','/api/launch/prepare','/api/upload/image','/api/check'].includes(path)) return launch(work);
    if (path.endsWith('/submit')) return submit(work);
    return prepare(work);
  };
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json', '.map': 'application/json' };

/** Serve the built site from `dir`: a file when the path names one, else index.html so the app's own routes load. */
export function serveSite(req, res, dir, pathname) {
  const index = path.join(dir, 'index.html');
  if (!fs.existsSync(index)) return send(res, 503, 'The site is not built yet. Run: npm run build\n', { 'Content-Type': 'text/plain; charset=utf-8' });
  let decoded; try { decoded = decodeURIComponent(pathname); } catch { return send(res, 400, 'Bad request\n', { 'Content-Type': 'text/plain; charset=utf-8' }); }
  const wanted = path.normalize(path.join(dir, decoded)); const inside = wanted === dir || wanted.startsWith(dir + path.sep);
  const file = inside && fs.existsSync(wanted) && fs.statSync(wanted).isFile() ? wanted : null;
  /* a missing file is a 404, not the app; the pages that show a Lean source are the app although their address ends like a file's */
  if (!file && /\.[a-z0-9]{2,5}$/i.test(pathname) && !pathname.startsWith('/proofs/source/')) return send(res, 404, 'Not found\n', { 'Content-Type': 'text/plain; charset=utf-8' });
  const target = file || index; const type = TYPES[path.extname(target).toLowerCase()] || 'application/octet-stream';
  const cache = target.includes(`${path.sep}assets${path.sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache';
  if (req.method === 'HEAD') return send(res, 200, '', { 'Content-Type': type, 'Cache-Control': cache });
  send(res, 200, fs.readFileSync(target), { 'Content-Type': type, 'Cache-Control': cache });
}
