// Small things every route needs: a JSON answer, a body with a size limit, a rate limit, and the files of the built site.
import fs from 'node:fs';
import path from 'node:path';
import { BlockList, isIP } from 'node:net';

const SECURITY = {
  'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin', 'X-Frame-Options': 'DENY',
  'Content-Security-Policy': "default-src 'self'; script-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self'; connect-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'",
};
export function send(res, status, body, headers = {}) { res.writeHead(status, { ...SECURITY, ...headers }); res.end(body); }
export function json(res, status, data, headers = {}) { send(res, status, JSON.stringify(data), { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers }); }
export const fail = (message, statusCode = 400) => Object.assign(new Error(message), { statusCode });

// One absolute deadline per body, including streams that never finish.
// Reject before buffering oversized declared lengths and count chunked bytes too.
export function readBytes(req, limit, deadlineMs = 20000) {
  return new Promise((resolve,reject) => {
    const length = req.headers?.['content-length'];
    if (length !== undefined && (!/^[0-9]+$/.test(length) || Number(length) > limit))
      return reject(fail('the request is too large',413));
    const parts = [];
    let size = 0, settled = false;
    const timer = setTimeout(() => {
      finish(fail('request body timed out',408));
      req.destroy();
    },deadlineMs);
    function finish(error) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      req.off('data',data);
      req.off('end',end);
      req.off('aborted',aborted);
      req.off('close',aborted);
      if (error) reject(error);
      else resolve(Buffer.concat(parts,size));
      parts.length = 0;
    }
    function aborted() { finish(fail('incomplete request body',400)); }
    function end() { finish(); }
    function data(chunk) {
      size += chunk.length;
      if (size > limit) return finish(fail('the request is too large',413));
      parts.push(chunk);
    }
    // IncomingMessage can emit an error after an abort.
    req.once('error',aborted);
    req.once('aborted',aborted);
    req.once('close',aborted);
    req.once('end',end);
    if (req.destroyed || req.aborted) return aborted();
    req.on('data',data);
  });
}

export async function readJson(req, limit = 16 * 1024, deadlineMs = 5000) {
  const bytes = await readBytes(req,limit,deadlineMs);
  try {
    const value = JSON.parse(bytes.toString('utf8') || '{}');
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    return value;
  } catch { throw fail('the request is not JSON'); }
}

// Keep incomplete bodies out of execution slots. Count them independently by
// client and across the process. Uploads have their own smaller memory budget.
export function bodyAdmission(admit) {
  const receiving = new Map();
  let jsonCount = 0, uploads = 0;
  return async (client,req,path,work,limit) => {
    const raw = path === '/api/upload/image';
    const count = receiving.get(client) || 0;
    if (count >= 4 || (raw ? uploads >= 6 : jsonCount >= 64))
      throw fail('Too many incomplete requests',429);
    receiving.set(client,count+1);
    if (raw) ++uploads; else ++jsonCount;
    let body;
    try {
      body = raw ? await readBytes(req,limit) : await readJson(req,limit);
    } finally {
      if (raw) --uploads; else --jsonCount;
      const left = receiving.get(client)-1;
      if (left) receiving.set(client,left);
      else receiving.delete(client);
    }
    return admit('POST',path,()=>work(body));
  };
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

// A canonical address as one number, to tell a whole network from one with host bits set.
function numeric(ip) {
  if (isIP(ip) === 4) return ip.split('.').reduce((n,part) => (n << 8n) | BigInt(part),0n);
  const [head,tail] = ip.split('::');
  const groups = part => part ? part.split(':') : [];
  const left = groups(head), right = groups(tail);
  const all = tail === undefined ? left : [...left,...Array(8-left.length-right.length).fill('0'),...right];
  return all.reduce((n,group) => (n << 16n) | BigInt('0x'+group),0n);
}

// Only list proxies that append the address of their actual caller: exact peers,
// or whole networks in CIDR form where a host puts a fleet of them in front.
// A visitor whose own address lies inside a listed network is read as a proxy.
// With nothing listed, the socket determines the bucket unconditionally.
export function clientResolver(config = '') {
  const trusted = new BlockList();
  const invalid = () => new Error('THUS_TRUSTED_PROXY_IPS requires literal IP addresses or whole CIDR networks no wider than /8');
  for (const token of config.split(',').map(s => s.trim()).filter(Boolean)) {
    const [base,prefix,...rest] = token.split('/');
    const ip = address(base);
    if (!ip || rest.length) throw invalid();
    const family = isIP(ip) === 6 ? 'ipv6' : 'ipv4';
    if (prefix === undefined) { trusted.addAddress(ip,family); continue; }
    const width = family === 'ipv6' ? 128 : 32;
    const bits = /^(?:[89]|[1-9][0-9]{1,2})$/.test(prefix) ? Number(prefix) : NaN;
    if (!(bits <= width) || numeric(ip) & ((1n << BigInt(width-bits)) - 1n)) throw invalid();
    trusted.addSubnet(ip,bits,family);
  }
  const listed = ip => trusted.check(ip,isIP(ip) === 6 ? 'ipv6' : 'ipv4');
  const client = req => {
    const peer = address(req.socket?.remoteAddress) || 'unknown';
    if (peer === 'unknown' || !listed(peer)) return peer;
    const forwarded = req.headers?.['x-forwarded-for'];
    if (typeof forwarded !== 'string' || forwarded.length > 1024) return peer;
    const hops = forwarded.split(',');
    if (hops.length > 16) return peer;
    for (let i = hops.length-1; i >= 0; --i) {
      const ip = address(hops[i].trim());
      if (!ip) return peer;
      if (!listed(ip)) return ip;
    }
    return peer;
  };
  // For an operator checking the setting. Parsed addresses of this request's own path, never raw header text.
  client.describe = req => {
    const peer = address(req.socket?.remoteAddress) || 'unknown', resolved = client(req);
    const header = req.headers?.['x-forwarded-for'];
    const hops = typeof header === 'string' ? header.split(',') : [];
    const unread = typeof header === 'string' && (header.length > 1024 || hops.length > 16);
    return { address:resolved, source:resolved === peer ? 'socket' : 'forwarded', peer,
      forwarded:unread ? null : hops.map(hop => address(hop.trim())) };
  };
  return client;
}
export const clientOf = clientResolver();

// An address no visitor comes from: this machine, a private network, a carrier's shared range, or none at all. When the client of
// a request resolves to one of these, a proxy in front of the server has not been listed (THUS_TRUSTED_PROXY_IPS) and everybody
// behind it looks like one visitor: what is counted for each visitor's own good must then not be counted at all.
const INSIDE = new BlockList();
for (const [net,bits] of [['10.0.0.0',8],['172.16.0.0',12],['192.168.0.0',16],['100.64.0.0',10],['127.0.0.0',8],['169.254.0.0',16],['0.0.0.0',8]]) INSIDE.addSubnet(net,bits,'ipv4');
for (const [net,bits] of [['::1',128],['::',128],['fc00::',7],['fe80::',10]]) INSIDE.addSubnet(net,bits,'ipv6');
export const isInside = ip => isIP(ip) === 0 || INSIDE.check(ip,isIP(ip) === 6 ? 'ipv6' : 'ipv4');

// What a visitor is counted under. Whoever holds one IPv6 address holds its whole /64, so the limits count such a visitor by that
// network: a new address from the same network is the same visitor. An IPv4 address, or what is no address, is counted as it is.
export function network(ip) {
  if (isIP(ip) !== 6) return ip;
  return (numeric(ip) >> 64n).toString(16).padStart(16,'0').match(/.{4}/g).join(':') + '::/64';
}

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
// Quotes are asked for with every keystroke and build nothing: they wait in
// a pool of their own, so that a burst of them never takes a slot a trade,
// a claim or a graduation is built in.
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
  const launch = pool(4), prepare = pool(16), submit = pool(16), read = pool(64), coinList = pool(16), quote = pool(64);
  const farmRead = pool(24), farmPrepare = pool(16), farmSubmit = pool(16), farmReceipt = pool(16);
  return (method, path, work) => {
    if (path === '/api/health') return work();
    if (path === '/api/farm/submit') return farmSubmit(work);
    if (path === '/api/farm/receipt') return farmReceipt(work);
    if (path === '/api/farm/prepare') return farmPrepare(work);
    if (path.startsWith('/api/farm/')) return farmRead(work);
    if (path === '/api/coins' && (method === 'GET' || method === 'HEAD')) return coinList(work);
    if (path === '/api/trade/quote') return quote(work);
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
