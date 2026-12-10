// Deterministic SOURCE-ONLY production review package. No Cargo manifest,
// SBF build, signing, wallet, network requests or deployment. A compile_error
// prevents ordinary compilation of the derived draft pending separate review.
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {PublicKey} from '@solana/web3.js';
import {candidateConfig,PreflightError} from './preflight.mjs';
import {TOKEN_LEGACY} from '../../server/chain/guard.mjs';
import {GENESIS} from '../../server/chain/rpc.mjs';

const PIN=JSON.parse(readFileSync(new URL('./production-source-baseline.json',import.meta.url)));
const need=(ok,msg)=>{if(!ok)throw new PreflightError(msg);};
const sha=b=>createHash('sha256').update(b).digest('hex');
const hex=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const uint=n=>Number.isSafeInteger(n)&&n>=0;
const canonical=x=>JSON.stringify(x,(_k,v)=>v&&typeof v==='object'&&!Array.isArray(v)
  ?Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])):v);
const equal=(a,b)=>canonical(a)===canonical(b);
const rustKey=s=>'['+Array.from(new PublicKey(s).toBytes()).join(',')+']';
const patch=(s,a,b)=>{
  need(s.split(a).length===2,'source anchor differs; new reviewed baseline required');
  return s.replace(a,b);
};
export function verifyObservation(input,obs){
  const p=candidateConfig(input),c=p.config;
  need(obs&&obs.schema===1&&obs.configurationMatchesObservation===true,'matching preflight observation required');
  need(obs.scope==='unsigned read-only RPC-reported configuration observation; not consensus or deployment authorization',
    'unexpected observation scope');
  need(equal(obs.config,c)&&equal(obs.addresses,p.addresses)&&obs.genesis===GENESIS.mainnet,
    'observation does not bind exact configuration, addresses and genesis');
  for(const k of ['productionExecutableVerified','independentReviewComplete','mainnetDeploymentApproved',
    'fundingApproved','authorityChangeApproved','immutabilityApproved'])need(obs[k]===false,'observation cannot grant approval: '+k);
  const t=obs.tokenProgram,m=obs.mint;
  need(t&&t.program===TOKEN_LEGACY&&c.tokenProgramPin.authority===null&&t.authority===null,
    'immutable legacy token dependency required');
  for(const k of Object.keys(c.tokenProgramPin))need(t[k]===c.tokenProgramPin[k],'token observation drift: '+k);
  need(m&&m.mint===c.mint&&m.owner===TOKEN_LEGACY&&m.supply===c.expectedSupplyRaw&&m.decimals===c.decimals&&
    m.mintAuthority===null&&m.freezeAuthority===null&&m.rawBytes===82&&hex(m.rawSha256),'mint observation differs');
  const {firstFinalizedSlot:first,lastFinalizedSlot:last,candidateContextSlot:slot}=obs;
  need([first,last,slot,t.contextSlot,m.contextSlot].every(uint)&&first<=t.contextSlot&&t.contextSlot<=slot&&
    slot===m.contextSlot&&slot<=last&&last-t.contextSlot<=150,'inconsistent observation slots');
  need(BigInt(c.startSlot)>=BigInt(last)+BigInt(c.minimumLeadSlots),'observed minimum lead not satisfied');
  need(obs.fullSupplyRewardRaw===p.fullSupplyRewardRaw,'reward bound differs');
  need(obs.targets&&Object.keys(obs.targets).sort().join(',')==='authority,farm,principal,rewards','target observations incomplete');
  for(const v of Object.values(obs.targets)){
    need(v&&(v.state==='absent'&&v.lamports==='0'||v.state==='system-prefunded-empty'&&
      typeof v.lamports==='string'&&/^[1-9][0-9]{0,19}$/.test(v.lamports)&&BigInt(v.lamports)<=(1n<<64n)-1n),
      'invalid target observation');
  }
  return p;
}
export function readBaseline(root){
  const files={};
  for(const name of Object.keys(PIN.sourceSha256)){
    const b=readFileSync(new URL('farm-program/'+name,root));
    need(sha(b)===PIN.sourceSha256[name],'local source identity differs: '+name);
    files[name]=b.toString('utf8');
  }
  for(const [name,want] of [['Cargo.toml',PIN.cargoManifestSha256],['Cargo.lock',PIN.cargoLockSha256]]){
    need(sha(readFileSync(new URL('farm-sbf/'+name,root)))===want,'local SDK '+name+' changed');
  }
  return files;
}
export function bindSource(input,obs,baseline){
  const {config:c,addresses,fullSupplyRewardRaw}=verifyObservation(input,obs);
  need(Object.keys(baseline).sort().join(',')===Object.keys(PIN.sourceSha256).sort().join(','),'baseline files differ');
  for(const [name,want] of Object.entries(PIN.sourceSha256))
    need(typeof baseline[name]==='string'&&sha(Buffer.from(baseline[name]))===want,'source bytes differ: '+name);
  const configSha256=sha(canonical(c)),observationSha256=sha(canonical(obs));
  let i=baseline['native-invocation.rs'],e=baseline['runtime-entry.rs'];
  i=patch(i,'const PROGRAM:Key=[9;32];','const PROGRAM:Key='+rustKey(c.programId)+';');
  i=patch(i,'const MINT:Key={let mut k=[0;32];k[31]=1;k};',
    'const MINT:Key='+rustKey(c.mint)+';\nconst RELEASE_DECIMALS:u8='+c.decimals+';\nconst RELEASE_OBSERVED_SUPPLY_CEILING:u64='+c.expectedSupplyRaw+';');
  i=patch(i,'b[44]==0 && b[45]==1','b[44]==RELEASE_DECIMALS && b[45]==1');
  for(const [name,old,value] of [
    ['LOCAL_FARM_ID','0',c.farmId],['LOCAL_START','20',c.startSlot],
    ['LOCAL_END','60',c.endSlot],['LOCAL_RATE_NUM','1',c.rateNum],['LOCAL_RATE_DEN','100',c.rateDen]
  ])i=patch(i,`const ${name}:u64=${old};`,`const ${name}:u64=${value};`);
  i=patch(i,'const INIT_TARGETS:[usize;3]=[FARM,PRINCIPAL,REWARDS];',
    'fn release_terms(f:&Farm)->R<()>{require(f.id==LOCAL_FARM_ID && f.start==LOCAL_START && f.end==LOCAL_END && f.num==LOCAL_RATE_NUM && f.den==LOCAL_RATE_DEN)}\nconst INIT_TARGETS:[usize;3]=[FARM,PRINCIPAL,REWARDS];');
  i=patch(i,'    require(f.id==e.farm_id)?;','    require(f.id==e.farm_id)?;\n    release_terms(&f)?;');
  // The exact supply remains bound to the reviewed preflight observation
  // as an upper bound. An immutable mint can lose supply through burns;
  // an unrelated holder's burn must not make initialization impossible.
  // A positive supply above the bound is inconsistent with our reviewed
  // no-mint-authority assumption. Neither rule alters existing balance checks.
  i=patch(i,'    mint(&a[MINT_I])?;',
    '    let supply=mint(&a[MINT_I])?;\\n    require(supply>0 && supply<=RELEASE_OBSERVED_SUPPLY_CEILING)?;');
  // Normal operations still validate actual mint supply against physical
  // balances, not equality to the historical observation. They do not
  // use the initialization-only ceiling as an exit restriction.
  e=patch(e,'let f=Farm::decode(&a[FARM].try_borrow_data()?).map_err(invalid)?;',
    'let f=Farm::decode(&a[FARM].try_borrow_data()?).map_err(invalid)?;\n    release_terms(&f).map_err(invalid)?;');
  e=patch(e,'data.push(0);','data.push(RELEASE_DECIMALS);');
  e=patch(e,'Legacy SPL TransferChecked = tag 12, amount u64 LE, decimals 0.',
    'Legacy SPL TransferChecked = tag 12, amount u64 LE, fixed release decimals.');
  // Do not export the existing local-only compilation approval. Source
  // drafts are explicitly non-buildable except for pure native tests.
  const n=baseline['native-plan.rs'].replace(
    'type R<T> = Result<T, ()>;',
    '#[cfg(not(test))]\ncompile_error!("production source draft: separate configuration, code and security review required before compilation");\ntype R<T> = Result<T, ()>;');
  need(n!==baseline['native-plan.rs'],'compile guard anchor missing');
  i+=`
// Generated candidate-specific native tests; no SDK or runtime execution.
#[cfg(test)]
mod release_profile_tests {
    use super::*;
    fn bound_farm()->Farm{Farm{id:LOCAL_FARM_ID,start:LOCAL_START,end:LOCAL_END,
        num:LOCAL_RATE_NUM,den:LOCAL_RATE_DEN,slot:LOCAL_START,next:0,principal:0,free:0,reserved:0}}
    fn acc<'a>(key:Key,owner:Key,data:&'a[u8],writable:bool,signer:bool)->Account<'a>{
        Account{key,owner,data,writable,signer,executable:false,lamports:10_000_000}
    }
    #[test]fn terms_are_immutable(){
        let f=bound_farm();assert!(release_terms(&f).is_ok());
        let mut bad=f.clone();bad.id^=1;assert!(release_terms(&bad).is_err());
        let mut bad=f.clone();bad.start^=1;assert!(release_terms(&bad).is_err());
        let mut bad=f.clone();bad.end^=1;assert!(release_terms(&bad).is_err());
        let mut bad=f.clone();bad.num^=1;assert!(release_terms(&bad).is_err());
        let mut bad=f.clone();bad.den^=1;assert!(release_terms(&bad).is_err());
        let mut advanced=f.clone();advanced.slot=LOCAL_END;assert!(release_terms(&advanced).is_ok());
    }
    #[test]fn mint_supply_ceiling_and_decimals_at_initialization(){
        let mut m=[0;82];write(&mut m,36,RELEASE_OBSERVED_SUPPLY_CEILING);m[44]=RELEASE_DECIMALS;m[45]=1;
        let expected=[[11;32],[12;32],[13;32],MINT,[14;32],[15;32]];
        let mut a=[acc(expected[0],SYSTEM,&[],true,true),acc(expected[1],SYSTEM,&[],true,false),
            acc(expected[2],SYSTEM,&[],false,false),acc(MINT,TOKEN,&m,false,false),
            acc(expected[4],SYSTEM,&[],true,false),acc(expected[5],SYSTEM,&[],true,false)];
        let p=initialization_plan(&expected,&a,LOCAL_START,[1,1,1],1).unwrap();
        assert_eq!(p.farm.encode(),bound_farm().encode());
        let mut wrong=m;wrong[44]^=1;a[MINT_I].data=&wrong;
        assert!(initialization_plan(&expected,&a,LOCAL_START,[1,1,1],1).is_err());
        let mut burned=m;write(&mut burned,36,RELEASE_OBSERVED_SUPPLY_CEILING-1);a[MINT_I].data=&burned;
        if RELEASE_OBSERVED_SUPPLY_CEILING>1{
            assert_eq!(initialization_plan(&expected,&a,LOCAL_START,[1,1,1],1).unwrap().farm.encode(),bound_farm().encode());
        }else{assert!(initialization_plan(&expected,&a,LOCAL_START,[1,1,1],1).is_err());}
        assert_eq!(mint(&a[MINT_I]),Ok(RELEASE_OBSERVED_SUPPLY_CEILING-1));
        let mut empty=m;write(&mut empty,36,0);a[MINT_I].data=&empty;
        assert!(initialization_plan(&expected,&a,LOCAL_START,[1,1,1],1).is_err());
        let mut increased=m;write(&mut increased,36,RELEASE_OBSERVED_SUPPLY_CEILING.saturating_add(1));
        a[MINT_I].data=&increased;
        if RELEASE_OBSERVED_SUPPLY_CEILING<u64::MAX{assert!(initialization_plan(&expected,&a,LOCAL_START,[1,1,1],1).is_err());}
        let mut mintable=burned;mintable[0]=1;a[MINT_I].data=&mintable;
        assert!(initialization_plan(&expected,&a,LOCAL_START,[1,1,1],1).is_err());
        let mut freezable=burned;freezable[46]=1;a[MINT_I].data=&freezable;
        assert!(initialization_plan(&expected,&a,LOCAL_START,[1,1,1],1).is_err());
    }
}
`;
  const sources={'native-invocation.rs':i,'runtime-entry.rs':e,'native-plan.rs':n};
  return {sources,manifest:{schema:1,scope:'unsigned production-configuration source draft; not buildable for deployment',
    baselineSourceHead:PIN.sourceHead,baselineElfSha256:PIN.elfSha256,baselineElfBytes:PIN.elfBytes,
    baselineSourceSha256:PIN.sourceSha256,configuration:c,addresses,fullSupplyRewardRaw,
    configSha256,observationSha256,observationAuthentication:'not independently authenticated; historical RPC observation only',
    sources:Object.fromEntries(Object.entries(sources).map(([k,v])=>[k,sha(Buffer.from(v))])),
    cargoLockSha256:PIN.cargoLockSha256,cargoManifestSha256:PIN.cargoManifestSha256,
    plannedBudgetEnforcedOnChain:false,initializationSupplyPolicy:'positive-and-at-most-reviewed-observation',expectedSupplyPinnedAtInitializationOnly:false,
    productionCompilationAllowed:false,productionExecutableVerified:false,independentReviewComplete:false,
    mainnetDeploymentApproved:false,fundingApproved:false,authorityChangeApproved:false,immutabilityApproved:false}};
}
