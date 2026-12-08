// The price of SOL in dollars (server/usd.mjs): a reading aid beside amounts of SOL. One source, asked at most once a minute and only
// while somebody looks, never waited for, and not shown once it is old.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openUsd } from '../server/usd.mjs';

const MINT = 'So11111111111111111111111111111111111111112';
/** A source that answers what it is told to, and a clock the test moves. */
function source(answer = { [MINT]: { usdPrice: 142.25 } }) {
  const s = { answer, status: 200, asked: [], logs: [], t: Date.parse('2026-12-08T10:00:00Z'), down: false };
  s.fetch = async (url, init) => { s.asked.push({ url: String(url), accept: init?.headers?.accept }); if (s.down) throw new Error('connect ECONNREFUSED'); return new Response(typeof s.answer === 'string' ? s.answer : JSON.stringify(s.answer), { status: s.status }); };
  s.open = (env = {}) => openUsd({ env, fetchImpl: s.fetch, log: m => s.logs.push(m), now: () => s.t });
  return s;
}

test('the first answer goes out without a price, and the next ones carry it', async () => {
  const s = source(); const usd = s.open(); assert.equal(usd.enabled, true);
  assert.equal(usd.view(), null, 'nobody waits for the source'); assert.equal(s.asked.length, 1); assert.match(s.asked[0].url, /^https:\/\/lite-api\.jup\.ag\/price\/v3\?ids=So1{2,}/); assert.equal(s.asked[0].accept, 'application/json');
  await usd.ask(); assert.deepEqual(usd.view(), { sol: 142.25, at: '2026-12-08T10:00:00.000Z', source: 'lite-api.jup.ag' });
  /* within the minute it is not asked for again, however often it is looked at */
  s.t += 59_000; for (let i = 0; i < 20; i++) usd.view(); assert.equal(s.asked.length, 1);
  /* a minute old: still shown, and asked for again behind the answer */
  s.answer = { [MINT]: { usdPrice: 143 } }; s.t += 2_000; assert.equal(usd.view().sol, 142.25); assert.equal(s.asked.length, 2); await usd.ask(); assert.equal(usd.view().sol, 143);
});

test('a source that is down is said once a while, and a price ten minutes old is not shown as today\'s', async () => {
  const s = source(); const usd = s.open(); await usd.ask(); assert.equal(usd.view().sol, 142.25);
  s.down = true; s.t += 61_000; assert.equal(usd.view().sol, 142.25); await usd.ask(); assert.equal(s.logs.length, 1); assert.match(s.logs[0], /could not be read, so pages show SOL alone: connect ECONNREFUSED/);
  /* it is tried again, no more often than every twenty seconds, and not written to the log each time */
  const before = s.asked.length; for (let i = 0; i < 5; i++) { s.t += 5_000; usd.view(); } await usd.ask(); assert.ok(s.asked.length - before <= 3); assert.equal(s.logs.length, 1);
  s.t += 540_000; assert.equal(usd.view(), null, 'ten minutes after it was heard, the price is not shown'); await usd.ask();
  s.t += 400_000; usd.view(); await usd.ask(); assert.equal(s.logs.length, 2, 'said again a quarter of an hour later');
  /* back again */
  s.down = false; s.answer = { [MINT]: { usdPrice: 150 } }; s.t += 30_000; usd.view(); await usd.ask(); assert.equal(usd.view().sol, 150);
});

test('an answer that is not a price gives none', async () => {
  for (const answer of ['<html>busy</html>', {}, { [MINT]: {} }, { [MINT]: { usdPrice: 0 } }, { [MINT]: { usdPrice: -3 } }, { [MINT]: { usdPrice: 'much' } }, { [MINT]: { usdPrice: 5_000_000 } }, { other: { usdPrice: 150 } }]) {
    const s = source(answer); const usd = s.open(); await usd.ask(); assert.equal(usd.view(), null, JSON.stringify(answer)); assert.equal(s.logs.length, 1);
  }
  const refused = source(); refused.status = 429; const usd = refused.open(); await usd.ask(); assert.equal(usd.view(), null); assert.match(refused.logs[0], /answered 429/);
  /* the shape Jupiter's older price API answered in is read too */
  const old = source({ data: { [MINT]: { id: MINT, price: '151.5' } } }); const u2 = old.open(); await u2.ask(); assert.equal(u2.view().sol, 151.5);
});

test('it can be pointed elsewhere or switched off, and names its source by host alone', async () => {
  const s = source(); const elsewhere = s.open({ THUS_USD_URL: 'https://prices.example/v1/sol?key=SECRET-KEY-1234' }); await elsewhere.ask();
  assert.equal(s.asked[0].url, 'https://prices.example/v1/sol?key=SECRET-KEY-1234'); assert.deepEqual(elsewhere.view().source, 'prices.example'); assert.equal(JSON.stringify(elsewhere.view()).includes('SECRET'), false);
  for (const off of ['0', 'false', 'off', 'no']) { const t = source(); const usd = t.open({ THUS_USD: off }); assert.equal(usd.enabled, false); assert.equal(usd.view(), null); assert.equal(t.asked.length, 0, 'switched off, the source is never asked'); }
  const bad = source(); const none = bad.open({ THUS_USD_URL: 'not an address' }); assert.equal(none.enabled, false); assert.equal(none.view(), null); assert.equal(bad.asked.length, 0);
});
