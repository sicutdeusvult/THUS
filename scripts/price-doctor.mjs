#!/usr/bin/env node
// One read-only probe per provider, no keys/URLs printed and no persistent cache touched.
import { openUsd, USD_REVISION } from '../server/usd.mjs';
const names=['coinbase','kraken','bitstamp','jupiter'];
const rows=await Promise.all(names.map(async name=>{const u=openUsd({env:{...process.env,THUS_USD:'1',THUS_USD_FALLBACK:'0',THUS_USD_PROVIDER_ORDER:name,THUS_USD_URL:''},log:()=>{}}); const p=await u.ask(); const s=u.status().providers[0]; return {name,host:s?.host,ok:!!p,price:p?.sol??null,at:p?.at??null,error:s?.lastError??null};}));
console.log(JSON.stringify({revision:USD_REVISION,anyAvailable:rows.some(r=>r.ok),providers:rows},null,2));
process.exitCode=rows.some(r=>r.ok)?0:2;
