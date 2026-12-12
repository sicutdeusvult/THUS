// Differential test: independent BigInt campaign model vs Rust V2 byte
// transition core. No chain access. Encode reference state independently.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {readFileSync,writeFileSync} from 'node:fs';
import {LIMITS,initialWalletCampaign,transition} from '../farm-release/wallet-exit-policy.mjs';
const binary=process.env.THUS_FARM_V2_RUST,report=process.env.THUS_FARM_V2_REPORT;
assert.ok(binary&&report);
const DAY=86400n,WEEK=7n*DAY,END=365n*DAY,START=1800000000;
const sha=b=>createHash('sha256').update(b).digest('hex');
const owner=w=>createHash('sha256').update('synthetic-wallet:'+w).digest();
function farm(s){
  const b=Buffer.alloc(80);b.write('THUSFRM3');
  [s.now,s.next,s.principal,s.free,s.reserved,s.paid].forEach((v,i)=>b.writeBigUInt64LE(v,8+8*i));
  b.writeBigUInt64LE(s.exposure&((1n<<64n)-1n),56);b.writeBigUInt64LE(s.exposure>>64n,64);
  b.writeBigUInt64LE(BigInt(START),72);
  return b.toString('hex');
}
function wallet(w,v,id){
  const b=Buffer.alloc(90);b.write('THUSWLT2');owner(w).copy(b,8);
  b[40]=v?1:0;
  [id,v?.amount??0n,v?.opened??0n,v?.maximum??0n,v?.claimed??0n].forEach((n,i)=>b.writeBigUInt64LE(n,41+8*i));
  if(v&&v.requested!==null){b[81]=1;b.writeBigUInt64LE(v.requested,82);}
  return b.toString('hex');
}
const cases=[];
let s,accounts;
function reset(){s=initialWalletCampaign();accounts=new Map();}
function step(kind,w,id,t,amount=0n,signed=true,expectedReject=false,accountOwner=w){
  const e={kind,wallet:w,id:String(id),at:String(t),amount:String(amount),signed};
  const line=[farm(s),accounts.get(accountOwner)??'-',owner(w).toString('hex'),signed?'1':'0',e.at,kind,e.id,e.amount].join(' ');
  let result;
  try{result=transition(s,e);}catch(err){
    assert.ok(expectedReject,'unexpected model rejection: '+kind+' '+err.message);
  }
  if(expectedReject){assert.equal(result,undefined);cases.push({line,want:'reject',kind});return;}
  assert.ok(result,'expected model success');
  s=result.state;const v=s.positions.get(BigInt(id));const wb=wallet(w,v,BigInt(id));
  accounts.set(w,wb);
  const r=result.receipt;
  const want=['ok',farm(s),wb,r.principalIn,r.principalOut,r.rewardOut,r.readyAt??'-'].join(' ');
  cases.push({line,want,kind});
}
reset();
step('deposit','a',0,0n,LIMITS.minimum-1n,true,true);
step('deposit','a',0,0n,LIMITS.walletCap+1n,true,true);
step('deposit','a',0,0n,LIMITS.minimum,false,true);
step('deposit','a',0,0n,LIMITS.minimum);
step('deposit','a',1,0n,LIMITS.minimum,true,true);
step('claim','a',0,0n,0n,true,true);
step('claim','b',0,DAY,0n,true,true,'a');
step('claim','a',0,DAY,0n,false,true);
step('exit','a',0,30n*DAY,0n,true,true);
step('claim','a',0,10n*DAY);
step('requestExit','a',0,10n*DAY);
step('requestExit','a',0,11n*DAY,0n,true,true);
step('claim','a',0,13n*DAY);
step('claim','a',0,13n*DAY,0n,true,true);
step('exit','a',0,17n*DAY-1n,0n,true,true);
step('exit','a',0,17n*DAY);
step('exit','a',0,18n*DAY,0n,true,true);
step('deposit','a',0,18n*DAY,LIMITS.minimum,true,true);
step('deposit','a',1,18n*DAY,LIMITS.walletCap);
step('exit','a',0,25n*DAY,0n,true,true);
step('requestExit','a',1,(1n<<64n)-1n,0n,true,true);
step('requestExit','a',1,END-DAY);
step('claim','a',1,END);
step('exit','a',1,END,0n,true,true);
step('deposit','b',2,END,LIMITS.minimum,true,true);
step('exit','a',1,END+6n*DAY);
assert.equal(s.principal,0n);
reset();
step('deposit','fraction',0,0n,LIMITS.minimum+1n);
for(let t=1n;t<=50n;t++)step('claim','fraction',0,t);
step('requestExit','fraction',0,50n);
step('exit','fraction',0,WEEK+50n);
reset();
for(let i=0;i<328;i++)step('deposit','w'+i,i,0n,LIMITS.walletCap);
step('deposit','extra',328,0n,LIMITS.minimum,true,true);
for(let i=0;i<328;i++)step('requestExit','w'+i,i,0n);
step('deposit','extra',328,DAY,LIMITS.minimum,true,true);
for(let i=0;i<328;i++)step('claim','w'+i,i,DAY);
for(let i=0;i<328;i++){
  step('exit','w'+i,i,WEEK);
  step('deposit','w'+i,328+i,WEEK,LIMITS.walletCap);
}
for(let i=0;i<328;i++)step('requestExit','w'+i,328+i,END-WEEK);
for(let i=0;i<328;i++)step('exit','w'+i,328+i,END);
assert.equal(s.paid,LIMITS.fullRewardUpper);assert.equal(s.free,LIMITS.margin);
assert.equal(s.principal,0n);assert.equal(s.reserved,0n);
reset();
for(let i=0;i<546;i++)step('deposit','min'+i,i,0n,LIMITS.minimum);
step('deposit','extra',546,0n,LIMITS.minimum,true,true);
// Independently malformed byte records and wire requests, not reachable
// model states. The native decoder must fail before producing a plan.
const sample=cases.find(c=>c.kind==='claim'&&c.want.startsWith('ok ')).line.split(' ');
function bad(i,value){const a=[...sample];a[i]=value;cases.push({line:a.join(' '),want:'reject',kind:'malformed'});}
bad(0,'00');bad(0,'5448555346524d31'+sample[0].slice(16));
bad(1,'00');bad(1,'54485553574c5431'+sample[1].slice(16));
bad(1,sample[1].slice(0,162)+'02'+sample[1].slice(164));
bad(3,'2');bad(4,'01');bad(7,'1');
const result=spawnSync(binary,[],{input:cases.map(c=>c.line).join('\n')+'\n',encoding:'utf8',timeout:120000,maxBuffer:16*1024*1024});
assert.equal(result.status,0,result.stderr||String(result.error));
const actual=result.stdout.trimEnd().split('\n');assert.equal(actual.length,cases.length);
for(let i=0;i<cases.length;i++)assert.equal(actual[i],cases[i].want,'byte/receipt mismatch at '+i+' '+cases[i].kind);
const output={schema:1,scope:'unsigned native Rust V2 vs BigInt policy differential, not SBF or proof of account authentication',
  cases:cases.length,accepted:cases.filter(c=>c.want!=='reject').length,rejected:cases.filter(c=>c.want==='reject').length,
  sourceSha256:sha(readFileSync(new URL('./native-policy.rs',import.meta.url))),
  modelSha256:sha(readFileSync(new URL('../farm-release/wallet-exit-policy.mjs',import.meta.url))),
  profileSha256:sha(readFileSync(new URL('../farm-release/confirmed-campaign.json',import.meta.url))),
  binarySha256:sha(readFileSync(binary)),inputSha256:sha(cases.map(c=>c.line).join('\n')+'\n'),
  outputSha256:sha(result.stdout),productionExecutableVerified:false,mainnetDeploymentApproved:false};
writeFileSync(report,JSON.stringify(output,null,2)+'\n');
console.log('Farm V2 native/BigInt exact account and receipt comparisons:',output.cases,'accepted',output.accepted,'rejected',output.rejected);
