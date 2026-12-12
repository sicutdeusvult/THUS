// Local account codec and transition candidate. No RPC, CPI, signatures or custody.
// All arithmetic is exact BigInt; the eventual Rust implementation must use
// reviewed wide intermediates (up to 192 bits) and runtime-authenticated inputs.
const MAX=(1n<<64n)-1n;
const FIELDS=['farmId','startSlot','endSlot','rateNum','rateDen','slot','nextId','principal','free','reserved'];
const PFIELDS=['id','principal','opened','reserved'];
const FM=Buffer.from('THUSFRM1'), PM=Buffer.from('THUSPOS1');
export const FARM_SIZE=88, POSITION_SIZE=81;
function need(ok,msg){if(!ok)throw new Error(msg)}
function u(v){need(typeof v==='bigint'&&v>=0n&&v<=MAX,'u64 range');return v}
function key(v){need(Buffer.isBuffer(v)&&v.length===32,'invalid 32-byte key');return Buffer.from(v)}
function fields(o,names){return Object.fromEntries(names.map(k=>[k,u(o[k])]))}
function farm(f){const a=fields(f,FIELDS);need(a.startSlot<a.endSlot&&a.rateDen>0n&&a.slot>=a.startSlot,'invalid terms or clock');u(a.free+a.reserved);return a}
function position(p){const a=fields(p,PFIELDS);need(typeof p.closed==='boolean','invalid position status');need(a.principal>0n,'empty principal');return {...a,owner:key(p.owner),closed:p.closed}}
function pack(m,o,names,size){const b=Buffer.alloc(size);m.copy(b);names.forEach((k,i)=>b.writeBigUInt64LE(o[k],8+8*i));return b}
function unpack(b,m,names,size){need(Buffer.isBuffer(b)&&b.length===size&&b.subarray(0,8).equals(m),'invalid account layout');return Object.fromEntries(names.map((k,i)=>[k,b.readBigUInt64LE(8+8*i)]))}
export function encodeFarm(f){return pack(FM,farm(f),FIELDS,FARM_SIZE)}
export function decodeFarm(b){return farm(unpack(b,FM,FIELDS,FARM_SIZE))}
export function encodePosition(p){p=position(p);const b=pack(PM,p,PFIELDS,POSITION_SIZE);p.owner.copy(b,40);b[72]=p.closed?1:0;return b}
export function decodePosition(b){const p=unpack(b,PM,PFIELDS,POSITION_SIZE);need(b[72]<=1&&b.subarray(73).every(x=>x===0),'invalid status or padding');return position({...p,owner:b.subarray(40,72),closed:b[72]===1})}
export function initial(terms){return farm({...terms,slot:terms.startSlot,nextId:0n,principal:0n,free:0n,reserved:0n})}
export function reward(f,principal,opened,now){f=farm(f);u(principal);u(opened);u(now);const end=now<f.endSlot?now:f.endSlot;return u(principal*f.rateNum*(end>opened?end-opened:0n)/f.rateDen)}
// Trusted parameters in this candidate are NOT runtime-authenticated. A later
// program must validate account owners, PDA identities, signer flags, clock,
// vault balances and actual CPI deltas before committing these writes.
export function plan(f,action,p=null){
  f=farm(f);const slot=u(action.slot);need(slot>=f.slot,'clock rollback');
  const next={...f,slot};const owner=key(action.owner);
  need(action.signed===true,'signature required');
  if(action.kind==='fund'){
    const n=u(action.amount);need(n>0n,'zero amount');next.free=u(f.free+n);farm(next);
    return {farm:next,position:null,transfers:[{from:'user',to:'rewards',amount:n}]};
  }
  if(action.kind==='deposit'){
    const n=u(action.amount);need(n>0n&&slot<f.endSlot,'invalid deposit');
    need(p===null&&u(action.id)===f.nextId,'position must be new');
    const cap=reward(f,n,slot,f.endSlot);need(cap<=f.free,'insufficient rewards');
    next.nextId=u(f.nextId+1n);next.principal=u(f.principal+n);next.free=f.free-cap;next.reserved=u(f.reserved+cap);
    return {farm:farm(next),position:position({id:action.id,owner,principal:n,opened:slot,reserved:cap,closed:false}),transfers:[{from:'user',to:'principal',amount:n}]};
  }
  need(action.kind==='exit'&&p!==null,'unsupported action or missing position');
  p=position(p);need(!p.closed&&p.id===u(action.id)&&p.id<f.nextId&&p.owner.equals(owner),'position authorization');
  need(p.opened>=f.startSlot&&p.opened<f.endSlot&&slot>=p.opened,'invalid opening slot');
  need(p.reserved===reward(f,p.principal,p.opened,f.endSlot),'reservation mismatch');
  const paid=reward(f,p.principal,p.opened,slot);
  need(p.principal<=f.principal&&p.reserved<=f.reserved&&paid<=p.reserved,'liability deficit');
  next.principal=f.principal-p.principal;next.reserved=f.reserved-p.reserved;next.free=u(f.free+p.reserved-paid);
  const transfers=[{from:'principal',to:'user',amount:p.principal}];
  if(paid>0n)transfers.push({from:'rewards',to:'user',amount:paid});
  return {farm:farm(next),position:{...p,closed:true},transfers};
}
