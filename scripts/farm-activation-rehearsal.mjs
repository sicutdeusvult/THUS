// Run only inside a network namespace with no live interface. The only input
// from the chain is the previously captured, digest-checked executable.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { networkInterfaces } from 'node:os';
import { Keypair, Message, PublicKey, Transaction, TransactionMessage } from '@solana/web3.js';
import { startBank, SVM_DIR } from '../tests/helpers/bank.mjs';
import { FARM_BUILD, farmAddresses, checkCampaignSnapshot, observeFarm } from '../server/chain/farm-status.mjs';
import { positionKeys, decodePosition } from '../server/chain/farm-position.mjs';
import { createFarmService } from '../server/chain/farm-service.mjs';
import { TOKEN_LEGACY } from '../server/chain/guard.mjs';
import { LOADER_UPGRADEABLE } from '../server/chain/builds.mjs';
import { checkActivation } from './farm-activation-check.mjs';
import { checkIntent } from '../src/lib/farm-intent.mjs';
import { bootstrapInstruction, checkFunding } from './farm-activation-plan.mjs';

assert.ok(Object.values(networkInterfaces()).flat().every(i => i.internal), 'network isolation required');
const elf = readFileSync('farm-observed.so');
const observed = JSON.parse(readFileSync('farm-observation.json','utf8'));
assert.deepEqual(observed.build, FARM_BUILD);
assert.equal(observed.signatureStatus, 'finalized');
assert.equal(observed.signatureSlot, FARM_BUILD.slot);
assert.equal(observed.status.programMatch, true);
assert.equal(elf.length, FARM_BUILD.bytes);
assert.equal(createHash('sha256').update(elf).digest('hex'), FARM_BUILD.sha256);
const START = 1_800_004_321, DAY = 86400;
const reserve = 60_000_000_000_000n, deposit = 300_000_000_001n;
const initial = 500_000_000_000n;
const bank = startBank({slot:480_000_000, now:START});
const { FailedTransactionMetadata } = createRequire(join(SVM_DIR,'package.json'))('litesvm');
const keys = farmAddresses();
const [program, , mint, farm, authority, principal, rewards] = keys;
bank.svm.addProgramFromFile(program.toBase58(), 'farm-observed.so');
const sponsor = Keypair.generate(), user = Keypair.generate();
const owner = user.publicKey.toBase58(), funder = sponsor.publicKey.toBase58();
const { ata:source } = positionKeys(funder), { ata, wallet } = positionKeys(owner);
for (const signer of [sponsor,user]) bank.fund(signer.publicKey,10);

// Only the mint and two token accounts are seeded. Leave enough for a second
// bootstrap so a replay rejection cannot be attributed to a lack of funds.
function seed(address, data) {
  bank.svm.setAccount({address:address.toBase58(), programAddress:TOKEN_LEGACY, data,
    lamports:10_000_000n, executable:false, space:BigInt(data.length)});
}
function tokens(key, amount) {
  const b = Buffer.alloc(165);
  mint.toBuffer().copy(b);
  key.toBuffer().copy(b,32);
  b.writeBigUInt64LE(amount,64);
  b[108] = 1;
  return b;
}
const asset = Buffer.alloc(82);
asset.writeBigUInt64LE(2n*reserve + initial,36);
asset[44] = 6;
asset[45] = 1;
seed(mint,asset);
seed(source,tokens(sponsor.publicKey,2n*reserve));
seed(ata,tokens(user.publicKey,initial));
const account = key => {
  const a = bank.acct(key.toBase58());
  return a && {...a,owner:new PublicKey(a.owner),data:Buffer.from(a.data[0],'base64')};
};
for (const key of [farm,authority,principal,rewards,wallet]) assert.equal(account(key),null);
const snapshot = () => keys.map(account);
const rents = Object.fromEntries([0,80,82,165].map(size =>
  [size,Number(bank.svm.minimumBalanceForRentExemption(BigInt(size)))]));
const budget = () => checkFunding([...snapshot(),account(sponsor.publicKey),account(source)],
  bank.slot(),funder,rents,5000);
const rollbacks = [], accepted = [];
function record(action, signature) {
  const result = bank.history.get(signature);
  assert.ok(result?.units > 0);
  assert.deepEqual(result.top.map(ix => ix.programId), [FARM_BUILD.program]);
  accepted.push({action, elapsed:bank.time()-START, units:result.units});
  return result;
}
function reject(action, signer, ix) {
  bank.ahead(0);
  const protectedState = () => [mint,farm,authority,principal,rewards,source,ata,wallet].map(account);
  const before = protectedState();
  const tx = new Transaction({feePayer:signer.publicKey,recentBlockhash:bank.svm.latestBlockhash()}).add(ix);
  tx.sign(signer);
  const { error } = bank.rpc({jsonrpc:'2.0', id:1, method:'sendTransaction',
    params:[tx.serialize().toString('base64'),{encoding:'base64'}]});
  assert.equal(error?.code,-32002,action);
  assert.ok(error.data.logs.some(l => l.startsWith('Program '+FARM_BUILD.program+' failed:') &&
    /invalid program argument|invalid argument/i.test(l)), action);
  assert.deepEqual(protectedState(),before,action);
  rollbacks.push(action);
}
reject('underfunded bootstrap',user,bootstrapInstruction(owner));
const quote = budget();
assert.equal(quote.requiredRaw,String(reserve));
const boot = bootstrapInstruction(funder);
// Feed the CLI's reader a synthetic loader header plus the captured ELF.
// LiteSVM supplies the actual local balances, Clock, blockhash and rent.
// This fixture quotes a single-signature fee and later checks the real debit.
const pointer = Buffer.alloc(36), data = Buffer.alloc(45+elf.length);
pointer.writeUInt32LE(2);
keys[1].toBuffer().copy(pointer,4);
data.writeUInt32LE(3);
data.writeBigUInt64LE(BigInt(FARM_BUILD.slot),4);
data[12] = 1;
new PublicKey(FARM_BUILD.authority).toBuffer().copy(data,13);
elf.copy(data,45);
const loader = (buf,executable) => ({owner:LOADER_UPGRADEABLE,lamports:1_000_000_000,
  executable,data:[buf.toString('base64'),'base64'],rentEpoch:0,space:buf.length});
// Verify the release switch through the real status reader. Use only local
// bank accounts, synthetic loader metadata and the digest-pinned payload.
const statusConnection = {
  getGenesisHash: () => bank.connection.getGenesisHash(),
  async getMultipleAccountsInfoAndContext(addresses, options) {
    assert.deepEqual(addresses.map(k=>k.toBase58()),keys.map(k=>k.toBase58()));
    assert.equal(options.commitment,'finalized');
    const result = await bank.connection.getMultipleAccountsInfoAndContext(addresses,options);
    result.value[0] = {...loader(pointer,true),owner:new PublicKey(LOADER_UPGRADEABLE),data:pointer};
    result.value[1] = {...loader(data,false),owner:new PublicKey(LOADER_UPGRADEABLE),data};
    return result;
  },
};
async function assertAccess(phase,wallet,deposits) {
  const {status} = await observeFarm(statusConnection,bank.slot());
  assert.equal(status.phase,phase);
  assert.equal(status.walletEnabled,wallet);
  assert.equal(status.depositsEnabled,deposits);
  assert.equal(status.slot,bank.slot());
}
await assertAccess('uninitialized',false,false);
let feeReads = 0;
async function localRead(_url,options) {
  const request = JSON.parse(options.body);
  const {method,id,params} = request;
  if (method === 'getFeeForMessage') {
    const message = Message.from(Buffer.from(params[0],'base64'));
    const {payerKey,instructions,recentBlockhash} = TransactionMessage.decompile(message);
    assert.equal(recentBlockhash,bank.svm.latestBlockhash());
    assert.ok(payerKey.equals(sponsor.publicKey));
    assert.deepEqual(instructions,[boot]);
    feeReads++;
    return Response.json({jsonrpc:'2.0',id,result:{context:{slot:bank.slot()},value:5000}});
  }
  assert.ok(['getGenesisHash','getMultipleAccounts','getMinimumBalanceForRentExemption','getLatestBlockhash'].includes(method));
  const reply = bank.rpc(request);
  if (method === 'getMultipleAccounts') {
    assert.deepEqual(params[0],[...keys,sponsor.publicKey,source].map(k=>k.toBase58()));
    reply.result.value[0] = loader(pointer,true);
    reply.result.value[1] = loader(data,false);
  }
  return Response.json(reply);
}
const preflight = await checkActivation(funder,localRead);
for (const [name,value] of Object.entries(quote)) assert.equal(preflight[name],value,name);
assert.equal(preflight.sponsorAta,source.toBase58());
assert.equal(preflight.phase,'uninitialized');
assert.equal(feeReads,1);
bank.ahead(0);
const receipt = record('bootstrap', await bank.send(new Transaction().add(boot),[sponsor]));
assert.equal(receipt.inner.flatMap(group => group.instructions).filter(ix => ix.programId === TOKEN_LEGACY).length,3);
assert.equal(account(sponsor.publicKey).lamports,quote.balanceLamports-quote.rentDueLamports-quote.feeLamports);
assert.deepEqual(account(source).data,tokens(sponsor.publicKey,reserve));
assert.deepEqual(account(principal).data,tokens(authority,0n));
assert.deepEqual(account(rewards).data,tokens(authority,reserve));
const ledger = Buffer.alloc(80);
ledger.write('THUSFRM3');
ledger.writeBigUInt64LE(reserve,32);
ledger.writeBigUInt64LE(BigInt(START),72);
assert.deepEqual(account(farm).data,ledger);
assert.equal(checkCampaignSnapshot(snapshot(),bank.slot()).startUnix,START);
await assertAccess('initialized',true,true);
assert.throws(budget,/already initialized/);
await assert.rejects(checkActivation(funder,localRead),/already started/);
assert.equal(feeReads,1);
console.log('Public-address preflight matched the local debit and refused a second activation before quoting fees.');
reject('duplicate bootstrap',sponsor,boot);
console.log('Isolated bootstrap funded exactly 60000000 THUS with a synthetic sponsor. Both rejection checks passed.');

// Use the participant service and independent browser verifier unchanged.
// Supply local accounts, local RPC, and exact-message simulations. The generic
// bank preview rewrites the blockhash, so call the native simulator directly.
const conn = bank.connection;
let previews = 0, verified = 0;
conn.simulateTransaction = async (tx, options) => {
  assert.equal(tx.version,'legacy');
  assert.equal(tx.message.recentBlockhash,bank.svm.latestBlockhash());
  assert.equal(options.replaceRecentBlockhash,false);
  assert.ok(options.minContextSlot <= bank.slot());
  assert.equal(typeof options.sigVerify,'boolean');
  bank.svm.withSigverify(options.sigVerify);
  let result;
  try { result = bank.svm.inner.simulateLegacyTransaction(tx.serialize()); }
  finally { bank.svm.withSigverify(true); }
  if (result instanceof FailedTransactionMetadata) throw new Error(result.toString());
  if (options.sigVerify) verified++; else previews++;
  return {context:{slot:bank.slot()},value:{err:null}};
};
const observe = async (connection,address,minSlot) => {
  assert.equal(connection,conn);
  assert.equal(address,owner);
  assert.ok(bank.slot() >= minSlot);
  return decodePosition([...snapshot(),account(user.publicKey),account(ata),account(wallet)],bank.slot(),owner);
};
const service = createFarmService({conn,observe});
const input = action => ({owner,action,nonce:'0',amountRaw:action==='deposit'?String(deposit):'0'});
async function execute(action) {
  bank.ahead(0);
  const request = input(action);
  const expected = {...request,nonce:0n,amountRaw:BigInt(request.amountRaw)};
  const ticket = await service.prepare(request);
  await checkIntent(expected,ticket.transaction);
  const tx = Transaction.from(Buffer.from(ticket.transaction,'base64'));
  tx.sign(user);
  const signed = tx.serialize().toString('base64');
  const signature = await checkIntent(expected,ticket.transaction,signed);
  const result = await service.submit({id:ticket.id,signed});
  assert.deepEqual(result,{signature,status:'finalized',slot:bank.slot()});
  record(action,signature);
  return service.position(owner,result.slot);
}
assert.equal((await execute('create')).created,true);
const active = await execute('deposit');
assert.equal(active.position.principalRaw,String(deposit));
assert.equal(active.totals.reservedRaw,'109500000000');
assert.deepEqual(account(principal).data,tokens(authority,deposit));
assert.deepEqual(account(ata).data,tokens(user.publicKey,initial-deposit));
bank.ahead(DAY);
const claimed = await execute('claim');
assert.equal(claimed.position.claimedRaw,'300000000');
assert.equal(claimed.balanceRaw,String(initial-deposit+300_000_000n));
assert.equal((await execute('request')).position.requested,DAY);
bank.ahead(7*DAY-1);
await assert.rejects(service.prepare(input('exit')),/Farm request rejected/);
const exit = bootstrapInstruction(owner);
exit.keys[8] = {pubkey:wallet,isWritable:true,isSigner:false};
exit.data = Buffer.alloc(9);
exit.data[0] = 4; // nonce zero
reject('one second early withdrawal',user,exit);
bank.ahead(1);
const final = await execute('exit');
assert.equal(final.position,null);
assert.equal(final.balanceRaw,String(initial+2_400_000_000n));
assert.deepEqual(final.totals,{principalRaw:'0',freeRaw:'59997600000000',
  reservedRaw:'0',paidRaw:'2400000000',recoveredRaw:'0'});
assert.deepEqual(account(ata).data,tokens(user.publicKey,initial+2_400_000_000n));
assert.deepEqual(account(principal).data,tokens(authority,0n));
assert.deepEqual(account(rewards).data,tokens(authority,reserve-2_400_000_000n));
await assert.rejects(service.prepare(input('exit')),/Farm request rejected/);
reject('second withdrawal',user,exit);
assert.equal(previews,5);
assert.equal(verified,5);
bank.ahead(365*DAY - (bank.time()-START) - 1);
await assertAccess('initialized',true,true);
bank.ahead(1);
await assertAccess('initialized',true,false);
console.log('Farm status checks passed before funding, at activation and on both sides of the deposit cutoff.');
const report = {scope:'Isolated LiteSVM 1.4.0, synthetic accounts, clock, signatures and local receipts only',
  observedSlot:observed.status.slot, elfSha256:FARM_BUILD.sha256, accepted, rollbacks,
  previews, verified, depositRaw:String(deposit), sponsorDebitRaw:String(reserve), final:final.totals};
writeFileSync('farm-rehearsal.json',JSON.stringify(report,null,2)+'\n',{flag:'wx'});
console.log('Local Farm lifecycle passed', JSON.stringify(report));
