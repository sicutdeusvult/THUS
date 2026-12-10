// Deterministic V2 SOURCE-ONLY review draft. No Cargo build, network,
// signing, wallet access or deployment. The generated crate root is
// unconditionally non-buildable; future compilation needs a new review.
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {PublicKey} from '@solana/web3.js';
import {verifyAssetObservation,configIdentity,AssetError} from './observe-thus.mjs';
import {verifyVacancy,v2Targets} from './v2-vacancy.mjs';
import {budgetPolicy} from './budget-policy.mjs';
import {verifyTreasuryConfig} from './fixed-recovery-recipient.mjs';
import {GENESIS} from '../../server/chain/rpc.mjs';
const readJSON=name=>JSON.parse(readFileSync(new URL(name,import.meta.url)));
const PIN=readJSON('./v2-production-baseline.json');
const PROFILE=readJSON('./confirmed-campaign.json');
const HISTORICAL=readJSON('./thus-observed-asset.json');
const need=(ok,msg)=>{if(!ok)throw new AssetError(msg);};
const sha=b=>createHash('sha256').update(b).digest('hex');
const canonical=x=>JSON.stringify(x,(_k,v)=>v&&typeof v==='object'&&!Array.isArray(v)
  ?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
const equal=(a,b)=>canonical(a)===canonical(b);
const uint=n=>Number.isSafeInteger(n)&&n>=0;
const rustKey=s=>'['+Array.from(new PublicKey(s).toBytes()).join(',')+']';
const paths=['research/farm-v2/native-policy.rs','research/farm-v2/native-invocation.rs','research/farm-v2/native-lifecycle.rs',
  'research/farm-v2/runtime-entry.rs','research/farm-v2/runtime-lifecycle.rs','research/farm-v2/sbf-root.rs',
  'research/farm-v2/native-terminal.rs','research/farm-v2/runtime-terminal.rs',
  'research/farm-sbf/Cargo.toml','research/farm-sbf/Cargo.lock','research/farm-sbf/source-review-approval.json',
  'research/farm-sbf/preflight/toolchain-pin.json','research/farm-release/treasury-recovery-config.json'];
const applications=paths.filter(path=>path.startsWith('research/farm-v2/'));
const p=budgetPolicy(PROFILE);
need(PROFILE.schema===1&&PROFILE.mint===HISTORICAL.mint.address&&PROFILE.decimals===6&&
  PROFILE.proposedProgramId==='F5F3aNGpEj6W4cRWVvjvPdqDokZVtki4thdGe8RdAfwi'&&
  p.budget===60000000000000n&&p.cap===164000000000000n&&p.duration===31536000n&&p.num===1n&&p.den===86400000n&&
  PROFILE.minDepositRaw==='300000000000'&&PROFILE.walletCapRaw==='500000000000'&&PROFILE.exitDelaySeconds==='604800'&&
  PROFILE.startUnixTimestamp===null&&PROFILE.endUnixTimestamp===null&&
  equal(PROFILE.modelPolicy,{oneActivePositionPerWallet:true,topUps:false,partialPrincipalExit:false,
    claimDuringExitDelay:true,exitDelayStartsAtFirstRequest:true,requestReset:false,requestCancellation:false,
    accrualEndsAtActualExitOrCampaignEnd:true,principalReturnedInFull:true})&&
  ['mainnetDeploymentApproved','fundingApproved','authorityChangeApproved','immutabilityApproved',
    'independentReviewComplete','productionExecutableVerified','programKeyRoleVerified','programAvailabilityVerified'].every(k=>PROFILE[k]===false),
  'confirmed release profile differs; review required');
need(PIN.schema===1&&Object.keys(PIN.sourceBlobs).length===paths.length&&
  PIN.productionStartUnixTimestamp===null&&PIN.productionEndUnixTimestamp===null&&
  ['unspentRewardPolicyReviewed','independentReviewComplete','productionExecutableVerified',
    'mainnetDeploymentApproved','fundingApproved'].every(k=>PIN[k]===false),'baseline metadata differs');
function verifyFiles(files){
  need(Object.keys(files).sort().join(',')===paths.slice().sort().join(','),'baseline files differ');
  const hashes={};
  for(const path of paths){
    const data=files[path];need(Buffer.isBuffer(data),'baseline file must contain exact bytes: '+path);
    const blob=createHash('sha1').update('blob '+data.length+'\0').update(data).digest('hex');
    need(blob===PIN.sourceBlobs[path],'local source identity differs: '+path);
    hashes[path]={gitBlobSha1:blob,sha256:sha(data),bytes:data.length};
  }
  return hashes;
}
export function readV2Baseline(root=new URL('../../',import.meta.url)){
  const files=Object.fromEntries(paths.map(path=>[path,readFileSync(new URL(path,root))]));
  verifyFiles(files);
  return files;
}
function patch(src,from,to){
  need(src.split(from).length===2,'source anchor differs; new reviewed baseline required');
  return src.replace(from,to);
}
// Raw observations are independently rechecked, not just trusted report
// booleans. Explicit pin parameter permits synthetic unit fixtures only;
// the operator CLI always uses the exact historical pin and profile.
export async function verifyV2ObservationPair(assetRaw,vacancyRaw,pin=HISTORICAL.observedTokenProgramPin){
  const asset=await verifyAssetObservation(assetRaw),vacancy=verifyVacancy(vacancyRaw);
  need(asset.assetPolicyMatched===true&&vacancy.vacancyPolicyMatched===true,'asset or vacancy policy did not match');
  const a=configIdentity(assetRaw.configBefore),v=configIdentity(vacancyRaw.configBefore);
  need(equal(a,v)&&a.platformMint===PROFILE.mint,'launchpad identity differs between observations');
  need(asset.genesis===GENESIS.mainnet&&vacancy.genesis===GENESIS.mainnet&&
    asset.mint.mint===PROFILE.mint&&asset.mint.decimals===PROFILE.decimals&&
    vacancy.proposedProgramId===PROFILE.proposedProgramId&&vacancy.mint===PROFILE.mint&&
    equal(vacancy.addresses,v2Targets(PROFILE,a.feeWallet)),'V2 identity differs');
  need(equal(asset.observedTokenProgramPin,pin)&&pin.authority===null,'exact legacy Token dependency differs');
  const supply=BigInt(asset.mint.supply);
  need(supply>=p.budget+p.cap&&supply<=BigInt(HISTORICAL.mint.supplyRaw),
    'observed supply cannot support full capacity or exceeds immutable historical ceiling');
  const slots=[asset.firstFinalizedSlot,asset.contextSlot,asset.lastFinalizedSlot,
    vacancy.firstFinalizedSlot,vacancy.contextSlot,vacancy.lastFinalizedSlot];
  need(slots.every(uint)&&Math.min(...slots)>=HISTORICAL.contextSlot&&Math.max(...slots)-Math.min(...slots)<=150,
    'asset and vacancy observations do not share a bounded recent slot window');
  const times=[Date.parse(asset.observedAt),Date.parse(vacancy.observedAt)];
  need(times.every(Number.isFinite)&&Math.max(...times)-Math.min(...times)<=120000,'observation timestamps too far apart');
  // These are two reported finalized observations, not an atomic batch
  // or proof of current vacancy. Recheck before any approved release.
  return {asset,vacancy,assetRawSha256:sha(canonical(assetRaw)),vacancyRawSha256:sha(canonical(vacancyRaw)),
    observationWindow:{firstSlot:Math.min(...slots),lastSlot:Math.max(...slots),
      firstObservedAt:new Date(Math.min(...times)).toISOString(),lastObservedAt:new Date(Math.max(...times)).toISOString()}};
}
function reviewTerms(input,observedAt){
  need(input&&Object.keys(input).sort().join(',')==='schema,startUnixTimestamp'&&input.schema===1,
    'only an optional explicit review start timestamp is supported');
  if(input.startUnixTimestamp===null)return {startUnixTimestamp:null,endUnixTimestamp:null};
  const start=input.startUnixTimestamp;
  need(uint(start)&&start>0&&start<=253402300799-Number(p.duration),'invalid review start timestamp');
  // This is a source-review lead only, based on the capture timestamps.
  // Actual finalized Clock and a release-time lead are separate gates.
  need(start>=Math.floor(Date.parse(observedAt)/1000)+86400,'review start must be at least one day after observation');
  return {startUnixTimestamp:start,endUnixTimestamp:start+Number(p.duration)};
}
function renderSources(input,evidence,files){
  const hashes=verifyFiles(files);
  const terms=reviewTerms(input,evidence.observationWindow.lastObservedAt);
  const treasury=verifyTreasuryConfig(JSON.parse(files['research/farm-release/treasury-recovery-config.json'].toString('utf8')));
  const sources=Object.fromEntries(applications.map(path=>[path.split('/').at(-1),files[path].toString('utf8')]));
  // All other code, including exact caps, delay, fixed funding,
  // accounting, CPI, and account formats, remains byte-identical.
  let inv=sources['native-invocation.rs'];
  inv=patch(inv,'const PROGRAM:Key=[10;32]; // local synthetic identity, not proposed production key',
    'const PROGRAM:Key='+rustKey(PROFILE.proposedProgramId)+'; // proposed production identity; source review only');
  inv=patch(inv,'const MINT:Key={let mut k=[0;32];k[31]=1;k};',
    'const MINT:Key='+rustKey(PROFILE.mint)+';');
  inv=patch(inv,'const START:i64=1_800_000_000; // synthetic immutable start, not production',
    'const START:i64='+(terms.startUnixTimestamp??0)+'; // review timestamp; zero means unset');
  need(inv.includes('const DECIMALS:u8=6;'),'mint decimals baseline differs');
  sources['native-invocation.rs']=inv;
  // The terminal owner is already compiled into the verified local source.
  // Refuse drift; do not generate or substitute a new authority.
  const terminal=sources['native-terminal.rs'];
  const owners=[...terminal.matchAll(/const TREASURY:Key=\[([0-9,\s]+)\];/g)];
  need(owners.length===1&&owners[0][1].replace(/\s/g,'')===rustKey(treasury.treasuryOwner).slice(1,-1),'embedded terminal treasury differs');
  const core=sources['native-policy.rs'];
  for(const literal of ['const BUDGET:u64=60_000_000_000_000;','const CAP:u64=164_000_000_000_000;',
    'const MIN:u64=300_000_000_000;','const WALLET_MAX:u64=500_000_000_000;',
    'const DURATION:u64=31_536_000;','const DELAY:u64=604_800;','const DEN:u64=86_400_000;'])
    need(core.split(literal).length===2,'approved economic constant differs');
  // No Cargo manifest is emitted, and neither a host nor an SBF
  // compilation of this generated crate is possible. No bypass flag.
  sources['sbf-root.rs']=patch(sources['sbf-root.rs'],'#[cfg(not(target_os = "solana"))]',
    'compile_error!("V2 production source review only; separate reviewed build required");\n#[cfg(not(target_os = "solana"))]');
  return {sources,manifest:{schema:1,scope:'unsigned V2 production identity-bound source review draft; not buildable or deployable',
    baselineSourceHead:PIN.sourceHead,baselineRunId:PIN.runId,baselineLocalElf:PIN.localElf,baselineFiles:hashes,
    confirmedProfile:PROFILE,confirmedProfileSha256:sha(canonical(PROFILE)),terms,
    addresses:evidence.vacancy.addresses,mint:evidence.asset.mint,observedTokenProgramPin:evidence.asset.observedTokenProgramPin,
    observationWindow:evidence.observationWindow,assetRawSha256:evidence.assetRawSha256,vacancyRawSha256:evidence.vacancyRawSha256,
    rawObservationAuthentication:'unsigned separate historical RPC observations; no current vacancy guarantee',
    actualFinalizedClockChecked:false,programKeyRoleVerified:false,programKeyPossessionVerified:false,
    treasuryRecovery:treasury,recoveryDevelopmentApproved:true,
    unspentRewardPolicy:'fixed credited unused rewards only after campaign end and zero user liabilities; terminal one-time recovery; independent review pending',
    unspentRewardPolicyReviewed:false,productionCompilationAllowed:false,productionExecutableVerified:false,
    independentReviewComplete:false,mainnetDeploymentApproved:false,fundingApproved:false,authorityChangeApproved:false,immutabilityApproved:false,
    sources:Object.fromEntries(Object.entries(sources).map(([name,value])=>[name,sha(Buffer.from(value))]))}};
}
// The public source-draft generator never accepts a caller-selected
// dependency pin. Synthetic fixtures exercise only the same internal path.
export async function bindV2Draft(input,assetRaw,vacancyRaw,files=readV2Baseline()){
  return renderSources(input,await verifyV2ObservationPair(assetRaw,vacancyRaw),files);
}
export async function bindV2SyntheticReviewFixture(input,assetRaw,vacancyRaw,pin,files=readV2Baseline()){
  const draft=renderSources(input,await verifyV2ObservationPair(assetRaw,vacancyRaw,pin),files);
  draft.manifest.scope='SYNTHETIC TEST FIXTURE ONLY; not production evidence';
  return draft;
}
