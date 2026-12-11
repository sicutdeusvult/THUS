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

test('Listed proxy ranges yield the nearest unlisted address and never a forged one', () => {
  const client = clientResolver('10.0.0.0/8, 173.245.48.0/20, 2400:cb00::/32, 192.0.2.1');
  const peer = '10.201.7.33', edge = '173.245.49.7', actor = '203.0.113.7';
  assert.equal(client(request(peer,actor+', '+edge)),actor);
  assert.equal(client(request('::ffff:10.201.7.33',actor+', '+edge)),actor);
  // Entries left of the caller are the caller's own claim and are never read.
  assert.equal(client(request(peer,'198.51.100.9, '+actor+', '+edge)),actor);
  assert.equal(client(request(peer,'not-an-address, '+actor+', '+edge+', 10.0.0.9')),actor);
  assert.equal(client(request(peer,'2001:db8::5, 2400:CB00:12::1')),'2001:db8::5');
  assert.equal(client(request(peer,actor+', 192.0.2.1')),actor);
  assert.equal(client(request(peer,actor+', 192.0.2.2')),'192.0.2.2');
  // Every hop listed names no caller. A peer or hop one address outside a range is not a proxy.
  assert.equal(client(request(peer,edge+', 10.9.9.9')),peer);
  assert.equal(client(request('11.0.0.1',actor+', '+edge)),'11.0.0.1');
  assert.equal(client(request('173.245.64.1',actor)),'173.245.64.1');
  assert.equal(client(request(peer,actor+', 173.245.47.255')),'173.245.47.255');
  assert.equal(client(request(peer,actor+', 2400:cb01::1')),'2400:cb01::1');
  // Visitors behind one listed proxy keep separate buckets. Unlisted, they share the proxy's.
  const separate = rateLimiter({ max:2, windowMs:60000 }), shared = rateLimiter({ max:2, windowMs:60000 });
  for (const visitor of ['203.0.113.10','198.51.100.7','2001:db8::99']) {
    for (const expected of [true,true,false])
      assert.equal(separate(client(request(peer,visitor+', '+edge))),expected);
  }
  assert.deepEqual(['203.0.113.10','198.51.100.7','2001:db8::99'].map(visitor =>
    shared(clientOf(request(peer,visitor+', '+edge)))),[true,true,false]);
});

test('Proxy ranges must be whole networks no wider than a /8', () => {
  for (const invalid of ['0.0.0.0/0','::/0','10.0.0.0/7','8.0.0.0/5','10.1.2.3/8','172.16.0.1/12','10.0.0.0/33',
    '10.0.0.0/','10.0.0.0/08','10.0.0.0/8/8','10.0.0.0/ 8','10.0.0.0/-1','10.0.0.0/1e1','10.0.0.0/8.0','/8',
    'fc00::/7','2400:cb00::1/32','2400:cb00::/129','::ffff:10.0.0.0/104','fe80::%eth0/64','10.0.0.0/8, *',
    'example.com/8','10.0.0.0/8;172.16.0.0/12']) {
    assert.throws(() => clientResolver(invalid),/THUS_TRUSTED_PROXY_IPS/,invalid);
  }
  for (const valid of ['10.0.0.0/8','10.201.7.33/32','10.201.7.33','172.16.0.0/12','2400:cb00::/32','fd00::/8',
    '2001:DB8::1/128','2a06:98c0::/29',' 10.0.0.0/8 ,, 172.16.0.0/12 ','']) {
    assert.doesNotThrow(() => clientResolver(valid),valid);
  }
});

test('The ingress description reports only parsed addresses of the request itself', () => {
  const client = clientResolver('10.0.0.0/8');
  assert.deepEqual(client.describe(request('10.1.1.1','203.0.113.7, 10.2.2.2')),
    { address:'203.0.113.7', source:'forwarded', peer:'10.1.1.1', forwarded:['203.0.113.7','10.2.2.2'] });
  assert.deepEqual(client.describe(request('10.1.1.1','10.3.3.3, 10.2.2.2')),
    { address:'10.1.1.1', source:'socket', peer:'10.1.1.1', forwarded:['10.3.3.3','10.2.2.2'] });
  assert.deepEqual(clientOf.describe(request('::ffff:10.1.1.1','<script>, 2001:0DB8::7')),
    { address:'10.1.1.1', source:'socket', peer:'10.1.1.1', forwarded:[null,'2001:db8::7'] });
  assert.deepEqual(clientOf.describe(request(undefined,undefined)),
    { address:'unknown', source:'socket', peer:'unknown', forwarded:[] });
  for (const unread of ['a'.repeat(1025),Array(17).fill('203.0.113.7').join(',')]) {
    assert.deepEqual(client.describe(request('10.1.1.1',unread)),
      { address:'10.1.1.1', source:'socket', peer:'10.1.1.1', forwarded:null });
  }
  for (const req of [request('10.1.1.1','203.0.113.7, 10.2.2.2'),request('192.0.2.5','203.0.113.4'),request(undefined,null)]) {
    assert.equal(client.describe(req).address,client(req));
  }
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

test('Quotes wait in a pool of their own and never take the slots trades, claims and graduations are built in', async () => {
  const admit = apiCapacity();
  const hold = Promise.withResolvers();
  const quotes = Array.from({length:64}, () => admit('POST','/api/trade/quote', () => hold.promise));
  try {
    await assert.rejects(admit('POST','/api/trade/quote',()=>assert.fail('unexpected admission')), {statusCode:429});
    for (const path of ['/api/trade/prepare','/api/claim/prepare','/api/graduate/prepare','/api/tx/submit','/api/launch/prepare'])
      assert.equal(await admit('POST',path,()=>path),path);
    assert.equal(await admit('GET','/api/coins/x/state',()=>true),true);
  } finally { hold.resolve(); await Promise.all(quotes); }
  assert.equal(await admit('POST','/api/trade/quote',()=>true),true);
  // and the other way round: sixteen trades being built leave every quote its slot
  const busy = Promise.withResolvers();
  const trades = Array.from({length:16}, () => admit('POST','/api/trade/prepare', () => busy.promise));
  try {
    await assert.rejects(admit('POST','/api/claim/prepare',()=>assert.fail('unexpected admission')), {statusCode:429});
    assert.equal(await admit('POST','/api/trade/quote',()=>true),true);
  } finally { busy.resolve(); await Promise.all(trades); }
});
