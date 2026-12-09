// Hypothetical AMM arithmetic only. No RPC, keys, transaction construction or live quotes.
const SCOPE="hypothetical constant-product pool";
export const U64_MAX=2n**64n-1n;
function u64(value){
  if(typeof value!=='string'||!/^\d{1,20}$/.test(value))throw new Error('Use whole decimal units (0 to 18446744073709551615).');
  const n=BigInt(value);
  if(n>U64_MAX)throw new Error('Value exceeds u64.');
  return n;
}
function fail(reason){return {ok:false,scope:SCOPE,reason};}
function success(values){return {ok:true,scope:SCOPE,...Object.fromEntries(Object.entries(values).map(([k,v])=>[k,String(v)]))};}
export function quoteSwap(x,y,gross,bps,minOut){
  const [a,b,g,f,m]=[x,y,gross,bps,minOut].map(u64);
  if(a===0n||b===0n||g===0n||a+g>U64_MAX||f>10000n)return fail('inadmissible-swap');
  const fee=(g*f+9999n)/10000n,net=g-fee;
  const output=b*net/(a+net);
  if(output===0n||output<m)return fail('inadmissible-swap');
  const reserveX=a+g,reserveY=b-output;
  return success({fee,net,output,reserveX,reserveY,kBefore:a*b,kAfter:reserveX*reserveY});
}
export function quoteRedemption(x,y,shares,total){
  const [a,b,s,t]=[x,y,shares,total].map(u64);
  if(s===0n||s>t)return fail('inadmissible-redemption');
  const amountX=a*s/t,amountY=b*s/t;
  return success({amountX,amountY,reserveX:a-amountX,reserveY:b-amountY,remainingShares:t-s});
}
