import assert from 'node:assert/strict';
import { test } from 'node:test';
import { apiCapacity, clientOf, clientResolver, rateLimiter } from '../server/http.mjs';

const request = (remoteAddress, forwarded) => ({
  socket:{ remoteAddress }, headers:{ 'x-forwarded-for':forwarded },
});

test('Farm rate limit keys ignore untrusted headers and collapse mapped peer addresses', () => {
  const peer = '192.0.2.5';
  const allow = rateLimiter({ max:2, windowMs:60000 });
  assert.equal(clientOf(request(peer, '203.0.113.4')),peer);
  assert.equal(allow(clientOf(request(peer, '203.0.113.4'))),true);
  assert.equal(allow(clientOf(request('::ffff:192.0.2.5', '203.0.113.8'))),true);
  assert.equal(allow(clientOf(request('::ffff:c000:205', 'malformed'))),false);
  assert.equal(clientOf(request(undefined,'192.0.2.9')),'unknown');
});

test('Only exact proxy peers can supply the nearest untrusted address', () => {
  const peer = '192.0.2.1', next = '192.0.2.2', actor = '203.0.113.7';
  const client = clientResolver(peer + ', ' + next);
  assert.equal(client(request(actor,peer)),actor);
  assert.equal(client(request(peer,'198.51.100.7, '+actor+', '+next)),actor);
  assert.equal(client(request(peer,'2001:0DB8:0::1')),'2001:db8::1');
  for (const invalid of [null,[],next,' ', 'a'.repeat(1025),actor+',unknown',actor+',',actor+':443',
    'fe80::1%eth0',Array(17).fill(actor).join(',')]) {
    assert.equal(client(request(peer,invalid)),peer);
  }
  assert.throws(() => clientResolver('*'));
  assert.throws(() => clientResolver('0.0.0.0/0'));
});

test('Changing clients cannot exceed aggregate rate or table bounds', () => {
  let now = 0;
  const allow = rateLimiter({ max:2, total:3, windowMs:100, maxKeys:2, clock:()=>now });
  assert.equal(allow('a'),true);
  assert.equal(allow('b'),true);
  assert.equal(allow('c'),false);
  assert.equal(allow('a'),true);
  assert.equal(allow('b'),false);
  now = 100;
  assert.equal(allow('c'),true);
  now = 199;
  assert.equal(allow('d'),true);
  now = 200;
  assert.equal(allow('d'),true);
  assert.equal(allow('d'),false);
});

test('Farm preparations cannot occupy submission, status or receipt slots', async () => {
  const admit = apiCapacity();
  for (const [path,max] of [['/api/farm/prepare',16],['/api/check',4],['/api/trade/submit',16]]) {
    const hold = Promise.withResolvers();
    const waiting = Array.from({length:max},()=>admit('POST',path,()=>hold.promise));
    try {
      await assert.rejects(admit('POST',path,()=>assert.fail('work must not start')), {statusCode:429});
      for (const action of ['submit','position','receipt']) {
        assert.equal(await admit('POST','/api/farm/'+action,()=>action),action);
      }
      assert.equal(await admit('GET','/api/health',()=>true),true);
    } finally {
      hold.resolve();
      await Promise.all(waiting);
    }
    for (let i=0; i<=max; i++) {
      await assert.rejects(admit('POST',path,()=>{ throw new Error('work failed'); }),/work failed/);
    }
    assert.equal(await admit('POST',path,()=>true),true);
  }
});
