// Small things every route needs: a JSON answer, a body with a size limit, a rate limit, and the files of the built site.
import fs from 'node:fs';
import path from 'node:path';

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

/** Who is asking: the first address a proxy names, else the socket's. */
export const clientOf = req => String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket?.remoteAddress || 'unknown';

/** `allow(key)` answers whether one more request fits in the window: `max` a `windowMs` for each key. */
export function rateLimiter({ max, windowMs }) {
  const seen = new Map();
  const timer = setInterval(() => { const now = Date.now(); for (const [k, v] of seen) if (v.reset < now) seen.delete(k); }, windowMs); timer.unref?.();
  return key => { const now = Date.now(); const v = seen.get(key); if (!v || v.reset < now) { seen.set(key, { count: 1, reset: now + windowMs }); return true; } v.count++; return v.count <= max; };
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
