// Whom the limits count a request under: whoever holds one IPv6 address holds its whole /64, so such a visitor is counted by that network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../server.mjs';
import { clientResolver, network, isInside } from '../server/http.mjs';

test('an IPv6 address is counted by its /64, and anything else as it is', () => {
  assert.equal(network('203.0.113.7'), '203.0.113.7'); assert.equal(network('unknown'), 'unknown');
  assert.equal(network('2001:db8:1:2:3:4:5:6'), '2001:0db8:0001:0002::/64'); assert.equal(network('2001:db8::1'), '2001:0db8:0000:0000::/64');
  assert.equal(network('2001:db8:1:2::1'), network('2001:db8:1:2:ffff:ffff:ffff:ffff')); assert.notEqual(network('2001:db8:1:2::1'), network('2001:db8:1:3::1'));
  assert.equal(network('::1'), '0000:0000:0000:0000::/64'); assert.equal(network('fe80::1'), 'fe80:0000:0000:0000::/64'); assert.equal(network('2400:cb00:12:34:56:78:9a:bc'), '2400:cb00:0012:0034::/64');
  /* what the resolver of the client hands on is what is counted: one spelling for one address, and a mapped IPv4 address as IPv4 */
  const client = clientResolver('127.0.0.1'); const from = forwarded => network(client({ socket: { remoteAddress: '127.0.0.1' }, headers: { 'x-forwarded-for': forwarded } }));
  assert.equal(from('2001:0DB8:0001:0002:0000:0000:0000:0009'), '2001:0db8:0001:0002::/64'); assert.equal(from('::ffff:203.0.113.7'), '203.0.113.7'); assert.equal(from('not an address'), '127.0.0.1');
});

test('new addresses from one IPv6 network share one limit, and another network has its own', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'thus-network-'));
  const app = await createApp({ env: { ...process.env, THUS_CHAIN: 'preview', THUS_DATA_DIR: dir, THUS_USD: '0', THUS_TRUSTED_PROXY_IPS: '127.0.0.1' } });
  await new Promise(done => app.server.listen(0, '127.0.0.1', done)); const base = `http://127.0.0.1:${app.server.address().port}`;
  /* a launch on a preview server: eight a minute for each visitor, counted before the request is read */
  const launch = async from => (await fetch(`${base}/api/coins`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-forwarded-for': from }, body: '{}' })).status;
  try {
    for (let i = 1; i <= 8; i++) assert.notEqual(await launch(`2001:db8:1:2::${i.toString(16)}`), 429);
    assert.equal(await launch('2001:db8:1:2:aaaa:bbbb:cccc:dddd'), 429, 'a ninth address of the same /64 is the same visitor');
    assert.notEqual(await launch('2001:db8:1:3::1'), 429, 'the next network is another'); assert.notEqual(await launch('203.0.113.7'), 429);
  } finally { await new Promise(done => app.server.close(done)); fs.rmSync(dir, { recursive: true, force: true }); }
});

test('an address from inside is nobody in particular', () => {
  for (const inside of ['10.30.27.113', '172.16.0.1', '172.31.255.254', '192.168.1.5', '100.64.3.3', '100.127.255.254', '127.0.0.1', '169.254.10.10', '0.0.0.0', '::1', '::', 'fc00::1', 'fdff::1', 'fe80::1', 'unknown', '', undefined]) assert.equal(isInside(inside), true, String(inside));
  for (const visitor of ['203.0.113.9', '198.51.100.23', '8.8.8.8', '172.15.255.255', '172.32.0.1', '100.63.255.255', '100.128.0.1', '11.0.0.1', '2001:db8::1', '2400:cb00::1', 'fec0::1']) assert.equal(isInside(visitor), false, visitor);
});
