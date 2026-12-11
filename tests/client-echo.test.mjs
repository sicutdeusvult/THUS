// The opt-in ingress check: absent unless asked for, and it answers with the caller's own path only.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server.mjs';

async function served(settings, work) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'thus-echo-'));
  const app = await createApp({ env: { ...process.env, THUS_CHAIN: 'preview', THUS_DATA_DIR: dir, THUS_USD: '0',
    THUS_CLIENT_ECHO: undefined, THUS_TRUSTED_PROXY_IPS: undefined, ...settings } });
  await new Promise(done => app.server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const ask = async forwarded => {
    const r = await fetch(base + '/api/client', { headers: forwarded === undefined ? {} : { 'x-forwarded-for': forwarded } });
    return { status: r.status, body: await r.json(), cache: r.headers.get('cache-control'), type: r.headers.get('content-type') };
  };
  try { return await work(ask, base); }
  finally { await new Promise(done => app.server.close(done)); fs.rmSync(dir, { recursive: true, force: true }); }
}

test('the ingress check does not exist unless THUS_CLIENT_ECHO is exactly 1', async () => {
  for (const flag of [undefined, '', '0', 'true', '1 ']) {
    await served({ THUS_CLIENT_ECHO: flag }, async ask => {
      assert.deepEqual(await ask('203.0.113.7'), { status: 404, body: { error: 'no such route' }, cache: 'no-store', type: 'application/json; charset=utf-8' });
    });
  }
});

test('with no proxy listed the socket is the client, whatever the header claims', async () => {
  await served({ THUS_CLIENT_ECHO: '1' }, async (ask, base) => {
    assert.deepEqual(await ask('203.0.113.7'), { status: 200, cache: 'no-store', type: 'application/json; charset=utf-8',
      body: { address: '127.0.0.1', source: 'socket', peer: '127.0.0.1', forwarded: ['203.0.113.7'] } });
    assert.deepEqual((await ask(undefined)).body, { address: '127.0.0.1', source: 'socket', peer: '127.0.0.1', forwarded: [] });
    assert.equal((await fetch(base + '/api/client', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status, 404);
  });
});

test('behind a listed proxy the client is the nearest unlisted address, and raw header text is never echoed', async () => {
  await served({ THUS_CLIENT_ECHO: '1', THUS_TRUSTED_PROXY_IPS: '127.0.0.0/8, 173.245.48.0/20' }, async ask => {
    assert.deepEqual((await ask('198.51.100.9, 203.0.113.7, 173.245.49.7')).body,
      { address: '203.0.113.7', source: 'forwarded', peer: '127.0.0.1', forwarded: ['198.51.100.9', '203.0.113.7', '173.245.49.7'] });
    assert.deepEqual((await ask('"><script>alert(1)</script>, 203.0.113.7')).body,
      { address: '203.0.113.7', source: 'forwarded', peer: '127.0.0.1', forwarded: [null, '203.0.113.7'] });
    assert.deepEqual((await ask('173.245.49.7')).body, { address: '127.0.0.1', source: 'socket', peer: '127.0.0.1', forwarded: ['173.245.49.7'] });
  });
});
