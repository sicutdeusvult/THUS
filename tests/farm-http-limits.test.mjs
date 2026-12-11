import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PassThrough } from 'node:stream';
import { apiCapacity, clientOf, clientResolver, rateLimiter, readBytes, readJson, bodyAdmission } from '../server/http.mjs';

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

for (const reader of [readJson,readBytes]) {
  test(reader.name + ' releases interrupted, oversized and timed-out bodies', async () => {
    for (const event of ['aborted','close','error']) {
      const req = new PassThrough();
      const work = reader(req,32);
      req.write('{');
      req.emit(event);
      await assert.rejects(work,{statusCode:400});
      req.destroy();
    }
    const partial = new PassThrough();
    const work = reader(partial,32,20);
    partial.write('{');
    await assert.rejects(work,{statusCode:408});
    assert.equal(partial.destroyed,true);
    const declared = new PassThrough();
    declared.headers = {'content-length':'33'};
    await assert.rejects(reader(declared,32),{statusCode:413});
    declared.destroy();
    const chunks = new PassThrough();
    const tooBig = reader(chunks,4);
    chunks.write('123');
    chunks.end('45');
    await assert.rejects(tooBig,{statusCode:413});
  });
}

test('Incomplete requests never take launch or submit execution slots', async () => {
  const receive = bodyAdmission(apiCapacity());
  for (const [path,count] of [['/api/launch/prepare',4],['/api/tx/submit',16],['/api/farm/submit',16]]) {
    const requests = Array.from({length:count},() => new PassThrough());
    const waiting = requests.map((req,i) => {
      const work = receive('peer'+Math.floor(i/4),req,path,()=>assert.fail('incomplete body admitted'));
      req.write('{');
      return assert.rejects(work,{statusCode:400});
    });
    try {
      await assert.rejects(receive('peer0',new PassThrough(),path,()=>null),{statusCode:429});
      const ready = new PassThrough();
      const complete = receive('ready',ready,path,body=>body.ok);
      ready.end('{"ok":true}');
      assert.equal(await complete,true);
    } finally {
      for (const req of requests) req.destroy();
      await Promise.all(waiting);
    }
    const again = new PassThrough();
    const recovered = receive('peer0',again,path,body=>body.ok);
    again.end('{"ok":true}');
    assert.equal(await recovered,true);
  }
});

test('Farm JSON keeps the lower byte limit and upload parsing only returns raw bytes', async () => {
  const receive = bodyAdmission(apiCapacity());
  const req = new PassThrough();
  const work = receive('peer',req,'/api/farm/prepare',()=>assert.fail('oversized body admitted'),4096);
  req.end(JSON.stringify({name:'x'.repeat(4096)}));
  await assert.rejects(work,{statusCode:413});
  const upload = new PassThrough();
  const result = receive('peer',upload,'/api/upload/image',body=>body,3);
  upload.end(Buffer.from([0,255,1]));
  assert.deepEqual(await result,Buffer.from([0,255,1]));
});


test('Coin-list work uses an independent bounded pool, preserving other reads and Farm status', async () => {
  const admit = apiCapacity();
  const hold = Promise.withResolvers();
  const pending = Array.from({length:16}, () => admit('GET','/api/coins', () => hold.promise));
  try {
    await assert.rejects(admit('GET','/api/coins',()=>assert.fail('unexpected admission')), {statusCode:429});
    assert.equal(await admit('GET','/api/config',()=>true),true);
    assert.equal(await admit('GET','/api/farm/status',()=>true),true);
  } finally { hold.resolve(); await Promise.all(pending); }
  assert.equal(await admit('GET','/api/coins',()=>true),true);
});
