// Fixed public destination for approved recovery DEVELOPMENT only.
// Offline identity and raw-account checks; no signer, network or CPI.
import {readFileSync} from 'node:fs';
import {PublicKey} from '@solana/web3.js';
import {v2Targets} from './v2-vacancy.mjs';
const read=name=>JSON.parse(readFileSync(new URL(name,import.meta.url)));
const profile=read('./confirmed-campaign.json');
const config=Object.freeze(read('./treasury-recovery-config.json'));
const TOKEN='TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA';
const ATA='ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL';
const OWNER='SGvis4P8y1DnB4iSZy4mWjvxV7B5xz5REC2FqwZCZxD';
const need=(ok,msg)=>{if(!ok)throw new Error(msg);};
const key=s=>{const k=new PublicKey(s);need(typeof s==='string'&&k.toBase58()===s,'noncanonical public address');return k;};
const yes=['recoveryDevelopmentApproved','recipientFixed','afterCampaignEndOnly','zeroPrincipalAndRewardLiabilitiesRequired',
  'zeroActivePositionsRequired','creditedUnusedRewardsOnly','oneTerminalRecovery'];
const no=['principalAndDonationRecoveryAllowed','treasuryAccountObserved','treasuryKeyPossessionVerified','independentReviewComplete',
  'productionExecutableVerified','mainnetDeploymentApproved','fundingApproved','authorityChangeApproved','immutabilityApproved'];
export function verifyTreasuryConfig(c=config){
  need(c?.schema===1&&c.treasuryOwner===OWNER&&c.mint===profile.mint&&c.decimals===6&&c.tokenProgram===TOKEN&&
    yes.every(k=>c[k]===true)&&no.every(k=>c[k]===false),'fixed treasury or approval policy differs');
  const owner=key(c.treasuryOwner),mint=key(c.mint);
  need(PublicKey.isOnCurve(owner.toBytes()),'treasury owner must be on curve');
  const [address,bump]=PublicKey.findProgramAddressSync([owner.toBuffer(),key(TOKEN).toBuffer(),mint.toBuffer()],key(ATA));
  const destination=address.toBase58();
  const targets=Object.values(v2Targets(profile,c.treasuryOwner)).map(v=>v.address);
  need(![owner.toBase58(),mint.toBase58(),TOKEN,ATA,...targets].includes(destination),'treasury ATA aliases a protected identity');
  need(c.treasuryTokenAccount===destination&&c.treasuryTokenAccountBump===bump,'canonical treasury ATA differs');
  return {treasuryOwner:owner.toBase58(),treasuryTokenAccount:destination,treasuryTokenAccountBump:bump,mint:mint.toBase58()};
}
// Raw account data must come from a separately verified observation.
// Null is a blocker, not proof of permanent absence. Only the exact
// legacy ATA with supported state is accepted; no creation is performed.
export function inspectTreasuryAccount(address,a){
  const t=verifyTreasuryConfig();
  need(address===t.treasuryTokenAccount,'substituted treasury destination');
  need(a!==null&&a&&a.owner===TOKEN&&a.executable===false&&Number.isSafeInteger(a.lamports)&&a.lamports>0&&
    Array.isArray(a.data)&&a.data.length===2&&a.data[1]==='base64'&&typeof a.data[0]==='string'&&a.data[0].length===220,
    'missing or incompatible treasury ATA');
  const b=Buffer.from(a.data[0],'base64');
  need(b.length===165&&b.toString('base64')===a.data[0]&&(a.space===undefined||a.space===165),'invalid legacy token layout');
  need(b.subarray(0,32).equals(key(t.mint).toBuffer())&&b.subarray(32,64).equals(key(t.treasuryOwner).toBuffer()),
    'treasury token mint or owner differs');
  need(b[108]===1&&b.readUInt32LE(72)===0&&b.readUInt32LE(109)===0&&b.readBigUInt64LE(121)===0n&&b.readUInt32LE(129)===0,
    'treasury ATA has incompatible state or authorities');
  return {...t,balanceRaw:String(b.readBigUInt64LE(64)),rawBytes:165,layoutMatched:true,
    scope:'offline raw-account layout check; observation authenticity, rent and key possession not established',
    productionExecutableVerified:false,mainnetDeploymentApproved:false,fundingApproved:false};
}
