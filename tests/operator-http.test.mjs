import { test } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { operatorServer, operatorRequest, requireLocalSigning } from '../scripts/lib/operator-http.mjs';

test('operator signing requires an explicit trusted numeric loopback origin', () => {
  for (const raw of ['http://127.0.0.1:8788', 'http://[::1]:8788', 'https://127.0.0.1:8788/']) {
    const target = operatorServer(raw);
    assert.equal(target.local, true);
    assert.doesNotThrow(() => requireLocalSigning(target, true));
    for (const flag of [undefined, false, 'true', '1']) assert.throws(() => requireLocalSigning(target, flag), /refusing automatic signing/);
  }
  for (const raw of ['https://thus.example', 'http://localhost:8788']) {
    const target = operatorServer(raw);
    assert.equal(target.local, false);
    assert.throws(() => requireLocalSigning(target, true), /Remote signing is disabled/);
  }
  for (const raw of ['http://thus.example', 'https://user:pass@thus.example', 'https://thus.example/path', 'https://thus.example?x=1', 'https://thus.example#x']) {
    assert.throws(() => operatorServer(raw), /name the THUS server/);
  }
});

test('direct operator requests handle JSON and do not follow redirects or change origins', async () => {
  let requests = 0;
  const server = http.createServer((req, res) => {
    requests++;
    if (req.url === '/redirect') { res.writeHead(302, { Location: '/json' }); res.end(); return; }
    res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"ok":true}');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const target = operatorServer('http://127.0.0.1:' + server.address().port);
    assert.deepEqual(await (await operatorRequest(target, '/json')).json(), { ok:true });
    await assert.rejects(operatorRequest(target, '/redirect'), /redirect refused/);
    await assert.rejects(operatorRequest(target, '//example.invalid/json'), /unexpected operator request origin/);
    assert.equal(requests, 2);
  } finally { await new Promise(resolve => server.close(resolve)); }
});
