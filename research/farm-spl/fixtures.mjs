// Test-only genesis fixtures. No production mint, credentials or RPC.
import { Keypair,PublicKey } from '@solana/web3.js';
import { TOKEN_PROGRAM_ID } from '@solana/spl-token';
import { fixtureAddresses } from './boundary.mjs';
export const depositor=Keypair.fromSeed(Buffer.alloc(32,11));
export const keys=fixtureAddresses(0n,depositor.publicKey);
export function mintData(supply=1000n){
  const b=Buffer.alloc(82);b.writeBigUInt64LE(supply,36);b[45]=1;return b;
}
export function tokenData(owner,units,mint=keys.mint){
  const b=Buffer.alloc(165);
  new PublicKey(mint).toBuffer().copy(b,0);
  new PublicKey(owner).toBuffer().copy(b,32);
  b.writeBigUInt64LE(units,64);b[108]=1;return b;
}
export function ledger(principal=0n,free=0n,reserved=0n){
  return Object.fromEntries(Object.entries({principalClaims:principal,principalBalance:principal,
    rewardBalance:free+reserved,freeRewards:free,reservedRewards:reserved}).map(([k,v])=>[k,String(v)]));
}
export function record(address,data){
  return {address,owner:TOKEN_PROGRAM_ID.toBase58(),lamports:10000000,executable:false,data};
}
export function snapshot({principal=0n,rewards=0n,user=1000n,modeled=ledger(),slot=10}={}){
  return {farmId:'0',depositor:keys.depositor,contextSlot:slot,ledger:modeled,accounts:{
    mint:record(keys.mint,mintData()),
    principal:record(keys.principal,tokenData(keys.authority,principal)),
    rewards:record(keys.rewards,tokenData(keys.authority,rewards)),
    userToken:record(keys.userToken,tokenData(keys.depositor,user)),
  }};
}
