import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openUsd } from '../server/usd.mjs';
const MINT = 'So11111111111111111111111111111111111111112';
const response = (data, status=200, headers={}) => new Response(JSON.stringify(data), {status,headers});
function fixture(env={}, dataDir=null) {
  const s = { now: Date.parse('2026-12-08T10:00:00Z'), calls:[], logs:[], primary:200, coinbase:200, kraken:200, price:142.25, invalid:false };
  s.fetch = async (url, init) => {const host=new URL(url).host; s.calls.push({host,url,headers:init.headers}); if(s.invalid) return response({wrong:1});
    if(host==='api.exchange.coinbase.com') return response({price:String(s.price+1),time:new Date(s.now).toISOString()},s.coinbase);
    if(host==='api.kraken.com') return response({error:[],result:{SOLUSD:{c:[String(s.price+2),'1']}}},s.kraken);
    return response({[MINT]:{usdPrice:s.price}},s.primary,s.primary===429?{'retry-after':'180'}:{});
  };
  s.open = (over={}) => openUsd({env:{THUS_USD_PROVIDER_ORDER:'jupiter,coinbase,kraken',...env,...over},dataDir,fetchImpl:s.fetch,log:m=>s.logs.push(m),now:()=>s.now}); return s;
}
test('single flight, nonblocking view and one refresh per minute', async()=>{const s=fixture();const u=s.open();assert.equal(u.view(),null);await Promise.all(Array.from({length:20},()=>u.ask()));assert.equal(s.calls.length,1);assert.equal(u.view().sol,142.25);s.now+=59000;for(let i=0;i<20;i++)u.view();assert.equal(s.calls.length,1);s.now+=2000;s.price=150;await u.ask();assert.equal(u.view().sol,150);assert.equal(s.calls.length,2)});
test('Jupiter 429 -> Coinbase and respect retry-after, then recover primary',async()=>{const s=fixture({THUS_JUPITER_API_KEY:'secret'});s.primary=429;const u=s.open();await u.ask();assert.equal(u.view().source,'api.exchange.coinbase.com');assert.equal(u.view().sol,143.25);assert.equal(s.calls[0].headers['x-api-key'],'secret');assert.equal(s.calls[1].headers['x-api-key'],undefined);assert.equal(u.status().providers[0].lastError,'HTTP 429');assert.equal(JSON.stringify(u.status()).includes('secret'),false);s.now+=61000;await u.ask();assert.deepEqual(s.calls.map(c=>c.host),['api.jup.ag','api.exchange.coinbase.com','api.exchange.coinbase.com']);s.now+=180000;s.primary=200;await u.ask();assert.equal(u.view().source,'api.jup.ag')});
test('both failed -> Kraken; invalid data never becomes a price',async()=>{const s=fixture();s.primary=429;s.coinbase=503;const u=s.open();await u.ask();assert.equal(u.view().source,'api.kraken.com');assert.equal(u.view().sol,144.25);const t=fixture();t.invalid=true;const bad=t.open();await bad.ask();assert.equal(bad.view(),null);assert.equal(t.logs.length,1)});
test('all failed: bounded cache, safe logs and expiry',async()=>{const s=fixture();const u=s.open();await u.ask();s.primary=s.coinbase=s.kraken=429;s.now+=61000;await u.ask();assert.equal(u.view().sol,142.25);assert.equal(u.status().state,'cached');s.now+=600000;await u.ask();assert.equal(u.view(),null);assert.equal(s.logs.filter(m=>m.includes('providers unavailable')).length,1);assert.match(s.logs.at(-1),/providers unavailable/);assert.doesNotMatch(s.logs.at(-1),/api-key|https:\/\//)});
test('price restored from disk only within expiry',async()=>{const dir=fs.mkdtempSync(path.join(os.tmpdir(),'thus-usd-'));try{const s=fixture({},dir);await s.open().ask();assert.equal(s.open().view().sol,142.25);s.now+=600000;const stale=s.open();assert.equal(stale.view(),null);await stale.ask()}finally{fs.rmSync(dir,{recursive:true,force:true})}});
test('disabled, custom endpoint key isolation, old Lite migration, and fallback opt-out',async()=>{const s=fixture({THUS_USD:'0'});const u=s.open();assert.equal(u.view(),null);await u.ask();assert.equal(s.calls.length,0);const t=fixture({THUS_USD_URL:'https://prices.example/v1?token=SECRET',THUS_JUPITER_API_KEY:'secret'});await t.open().ask();assert.equal(t.calls[0].host,'prices.example');assert.equal(t.calls[0].headers['x-api-key'],undefined);const m=fixture({THUS_USD_URL:'https://lite-api.jup.ag/price/v3?ids=old'});await m.open().ask();assert.equal(m.calls[0].host,'api.jup.ag');const f=fixture({THUS_USD_FALLBACK:'0'});f.primary=429;await f.open().ask();assert.equal(f.calls.length,1)});
test('server and exchange error text cannot leak credentials',async()=>{const s=fixture({THUS_USD_URL:'https://prices.example/?key=secret'});const u=openUsd({env:{THUS_USD_URL:'https://prices.example/?key=secret',THUS_USD_FALLBACK:'0'},fetchImpl:async()=>{throw new Error('https://prices.example/?key=secret')},log:m=>s.logs.push(m),now:()=>s.now});await u.ask();assert.doesNotMatch(JSON.stringify({logs:s.logs,status:u.status()}),/secret/)});

test('public providers first: no Jupiter dependency, optional Bitstamp rescue',async()=>{const s=fixture({THUS_USD_PROVIDER_ORDER:''});s.primary=429;const u=s.open();await u.ask();assert.equal(u.view().source,'api.exchange.coinbase.com');assert.deepEqual(s.calls.map(c=>c.host),['api.exchange.coinbase.com']);assert.equal(u.status().revision,'0.6.1');const t=fixture({THUS_USD_PROVIDER_ORDER:''});t.coinbase=429;t.kraken=503;const rescue=openUsd({env:{},now:()=>t.now,log:()=>{},fetchImpl:async(url,init)=>new URL(url).host==='www.bitstamp.net'?response({last:'145',timestamp:String(t.now/1000),pair:'SOL/USD',market_type:'SPOT'}):t.fetch(url,init)});await rescue.ask();assert.equal(rescue.view().sol,145);assert.equal(rescue.view().source,'www.bitstamp.net');});
test('dated prices cannot gain a new lifetime through repeated polling',async()=>{const s=fixture();let t=s.now-300000;const u=openUsd({env:{THUS_USD_PROVIDER_ORDER:'coinbase',THUS_USD_FALLBACK:'0'},now:()=>s.now,log:()=>{},fetchImpl:async()=>response({price:'140.5',time:new Date(t).toISOString()})});await u.ask();assert.equal(Date.parse(u.view().at),t);s.now+=240000;await u.ask();assert.equal(Date.parse(u.view().at),t);s.now+=60001;await u.ask();assert.equal(u.view(),null);});
test('bad provider names fall back to safe defaults and single-provider mode stays single',async()=>{const s=fixture({THUS_USD_PROVIDER_ORDER:'fake,coinbase'});const u=s.open();await u.ask();assert.equal(u.view().source,'api.exchange.coinbase.com');assert.ok(u.status().configurationWarning);const t=fixture({THUS_USD_PROVIDER_ORDER:'kraken',THUS_USD_FALLBACK:'0'});t.kraken=429;await t.open().ask();assert.equal(t.calls.length,1);assert.equal(t.calls[0].host,'api.kraken.com')});

test('insecure custom price endpoints remain rejected, including loopback', async () => {
  const s = fixture({ THUS_USD_URL: 'http://127.0.0.1:12345/price', THUS_USD_FALLBACK: '0' });
  const u = s.open(); await u.ask();
  assert.equal(u.view().source, 'api.jup.ag');
  assert.deepEqual(s.calls.map(c => c.host), ['api.jup.ag']);
});
