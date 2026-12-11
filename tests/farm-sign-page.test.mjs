// The loopback page of the sponsor's signing helper: who may reach it, what it passes on, and what it never says.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { PublicKey } from '@solana/web3.js';
import { TEST_OWNER as owner } from './fixtures/farm-actions.mjs';
import { Refused, connect, serve } from '../scripts/farm-activation-sign.mjs';
import { page } from '../scripts/farm-activation-page.mjs';

function raw(port, { method = 'GET', path = '/', headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, method, path, headers }, res => {
      const parts = [];
      res.on('data', d => parts.push(d));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(parts).toString('utf8') }));
    });
    req.on('error', reject);
    req.end(body);
  });
}
async function started(activation, work) {
  const logs = [];
  const { server, token, url } = await serve({ activation, port: 0, log: line => logs.push(line) });
  const port = server.address().port, origin = `http://127.0.0.1:${port}`;
  const post = (task, body, change = {}) => {
    const headers = { host: `127.0.0.1:${port}`, origin, 'content-type': 'application/json', 'x-thus-activation': token, ...change };
    for (const [name, value] of Object.entries(headers)) if (value === undefined) delete headers[name];
    return raw(port, { method: 'POST', path: '/api/' + task, headers, body: typeof body === 'string' ? body : JSON.stringify(body) });
  };
  try { return await work({ port, token, url, origin, post, logs }); }
  finally { await new Promise(done => server.close(done)); }
}

test('the page is served only to the literal loopback host, with its own nonce and no outside address', async () => {
  await started({}, async ({ port, token, url }) => {
    assert.equal(url, `http://127.0.0.1:${port}/`);
    for (const host of [`127.0.0.1:${port}`, `localhost:${port}`]) {
      const r = await raw(port, { headers: { host } });
      assert.equal(r.status, 200);
      assert.equal(r.headers['content-type'], 'text/html; charset=utf-8');
      assert.equal(r.headers['cache-control'], 'no-store');
      const nonce = r.headers['content-security-policy'].match(/script-src 'nonce-([^']+)'/)[1];
      assert.equal(r.headers['content-security-policy'], `default-src 'none'; script-src 'nonce-${nonce}'; style-src 'nonce-${nonce}'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`);
      assert.equal(r.text.split(`nonce="${nonce}"`).length, 3);
      assert.ok(r.text.includes(`var TOKEN = '${token}'`));
      assert.ok(!/https?:\/\/(?!explorer\.solana\.com\/tx\/)/.test(r.text.replace(/http:\/\/www\.w3\.org\S*/g, '')));
      assert.ok(r.text.includes('never asks for a seed phrase or a private key'));
    }
    const first = await raw(port, { headers: { host: `127.0.0.1:${port}` } }), second = await raw(port, { headers: { host: `127.0.0.1:${port}` } });
    assert.notEqual(first.headers['content-security-policy'], second.headers['content-security-policy']);
    for (const host of ['thus.example', `thus.example:${port}`, `127.0.0.1.thus.example:${port}`, '127.0.0.1', `127.0.0.1:${port + 1}`, `[::1]:${port}`]) {
      assert.equal((await raw(port, { headers: { host } })).status, 403, host);
    }
    // A request that names no host at all.
    const bare = await new Promise((resolve, reject) => {
      const socket = net.connect(port, '127.0.0.1', () => socket.end('GET / HTTP/1.0\r\n\r\n'));
      let text = '';
      socket.on('data', d => { text += d; });
      socket.on('end', () => resolve(text));
      socket.on('error', reject);
    });
    assert.match(bare, /^HTTP\/1\.1 403 /);
    assert.equal((await raw(port, { path: '/api/prepare', headers: { host: `127.0.0.1:${port}` } })).status, 404);
    assert.equal((await raw(port, { path: '/favicon.ico', headers: { host: `127.0.0.1:${port}` } })).status, 404);
    assert.equal((await raw(port, { method: 'POST', path: '/', headers: { host: `127.0.0.1:${port}` } })).status, 404);
  });
  assert.throws(() => page({ token: 'short', nonce: 'QUJDREVGR0hJSktMTU5PUA==' }));
  assert.throws(() => page({ token: 'a'.repeat(48), nonce: '"><script>' }));
});

test('only this page can ask the helper for anything', async () => {
  const calls = [];
  const activation = {
    preflight: async value => { calls.push(['preflight', value]); return { phase: 'uninitialized' }; },
    prepare: async value => { calls.push(['prepare', value]); return { id: 'x' }; },
    submit: async value => { calls.push(['submit', value]); return { status: 'pending' }; },
    receipt: async value => { calls.push(['receipt', value]); return { status: 'pending' }; },
  };
  await started(activation, async ({ port, post }) => {
    for (const change of [{ 'x-thus-activation': undefined }, { 'x-thus-activation': '' }, { 'x-thus-activation': 'a'.repeat(48) },
      { origin: undefined }, { origin: 'https://thus.example' }, { origin: `http://127.0.0.1:${port + 1}` }, { origin: 'null' },
      { 'content-type': 'text/plain' }, { 'content-type': undefined }, { host: 'thus.example' }]) {
      const r = await post('prepare', { owner }, change);
      assert.equal(r.status, 403, JSON.stringify(change));
    }
    assert.deepEqual(calls, []);
    assert.equal((await post('transfer', { owner })).status, 404);
    assert.equal((await post('prepare', '{"owner":"' + 'x'.repeat(5000) + '"}')).status, 413);
    assert.equal((await post('prepare', '[1]')).status, 400);
    assert.deepEqual(calls, []);

    assert.deepEqual(JSON.parse((await post('preflight', { owner })).text), { phase: 'uninitialized' });
    assert.deepEqual(JSON.parse((await post('prepare', { owner, extra: 1 }, { origin: `http://localhost:${port}`, host: `localhost:${port}` })).text), { id: 'x' });
    assert.equal((await post('submit', { id: 'x', signed: 'AQ==' })).status, 200);
    assert.equal((await post('receipt', { id: 'x' })).status, 200);
    assert.deepEqual(calls, [['preflight', owner], ['prepare', owner], ['submit', { id: 'x', signed: 'AQ==' }], ['receipt', 'x']]);
  });
});

test('a refusal is said in words, and an unexpected failure says nothing of what caused it', async () => {
  const failures = {
    [owner]: new Refused('The sponsor wallet needs more SOL for rent and fees.'),
    check: new Error('Farm activation check failed: reserve balance or supply'),
    started: new Error('Farm has already started. Do not initialize it again.'),
    position: new Error('Farm position check failed: owner'),
    drifted: new Error('Farm observation failed: raw ELF hash'),
    offline: new TypeError('fetch failed', { cause: new Error('connect ECONNREFUSED https://rpc.example/?api-key=secret-value') }),
    limited: new Error('429 Too Many Requests: {"error":"https://rpc.example/?api-key=secret-value"}'),
    crash: new Error('Cannot read properties of undefined at https://rpc.example/?api-key=secret-value'),
  };
  await started({ prepare: async name => { throw failures[name]; } }, async ({ post, logs }) => {
    for (const [name, error] of Object.entries(failures)) {
      const r = await post('prepare', { owner: name });
      if (name === 'crash') {
        assert.equal(r.status, 500);
        assert.deepEqual(JSON.parse(r.text), { error: 'Unexpected failure. See the terminal. Nothing was sent unless a signature is shown.' });
        assert.ok(!r.text.includes('secret'));
        assert.ok(logs.some(line => line.startsWith('unexpected failure: ') && line.includes('Cannot read properties')));
      } else if (name === 'offline' || name === 'limited') {
        assert.equal(r.status, 503, name);
        assert.deepEqual(JSON.parse(r.text), { error: 'The RPC endpoint did not answer or is rate limiting. Wait a moment and try again. Nothing was sent unless a signature is shown.' });
        assert.ok(!r.text.includes('secret') && !r.text.includes('rpc.example'));
        assert.ok(logs.some(line => line.startsWith('the RPC endpoint did not answer: ')));
      } else {
        assert.equal(r.status, 409, name);
        assert.deepEqual(JSON.parse(r.text), { error: error.message });
      }
      assert.equal(r.headers['cache-control'], 'no-store');
    }
  });
});

test('the helper asks its RPC endpoint only for what a bootstrap needs', async () => {
  const seen = [];
  const conn = connect('https://rpc.example/key', async (url, init) => {
    assert.equal(url, 'https://rpc.example/key');
    assert.equal(init.method, 'POST');
    assert.equal(init.redirect, 'error');
    assert.ok(init.signal instanceof AbortSignal);
    const { id, method } = JSON.parse(init.body);
    seen.push(method);
    return Response.json({ jsonrpc: '2.0', id, result: method === 'getGenesisHash' ? 'hash' : method === 'getBlockHeight' ? 7 : null });
  });
  assert.equal(await conn.getGenesisHash(), 'hash');
  assert.equal(await conn.getBlockHeight('confirmed'), 7);
  for (const refused of [() => conn.getBalance(new PublicKey(owner)), () => conn.getAccountInfo(new PublicKey(owner)),
    () => conn.requestAirdrop(new PublicKey(owner), 1), () => conn.getProgramAccounts(new PublicKey(owner)), () => conn.getSlot()]) {
    await assert.rejects(refused(), /Unexpected RPC request/);
  }
  assert.deepEqual(seen, ['getGenesisHash', 'getBlockHeight']);
});
