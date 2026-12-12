// Local loader-v3 regression. Seed only the buffer. The loader creates ProgramData.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync,writeFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {join} from 'node:path';
import {Keypair,PublicKey,SystemProgram,SYSVAR_CLOCK_PUBKEY,SYSVAR_RENT_PUBKEY,
  Transaction,TransactionInstruction} from '@solana/web3.js';
import {startBank,svmMissing,SVM_DIR} from '../../../tests/helpers/bank.mjs';

test('signed local DeployWithMaxDataLen accepts the exact Farm SBPFv3 ELF under SIMD-0500',async()=>{
  const elf=readFileSync(process.env.THUS_FARM_SBF_FILE);
  const sha256=createHash('sha256').update(elf).digest('hex');
  assert.equal(sha256,process.env.THUS_FARM_SBF_SHA256);
  assert.equal(elf.subarray(0,7).toString('hex'),'7f454c46020101');
  assert.equal(elf.readUInt16LE(18),247);
  assert.equal(elf.readUInt32LE(48),3);
  assert.equal(svmMissing(),'');
  const {FeatureSet,FailedTransactionMetadata}=createRequire(join(SVM_DIR,'package.json'))('litesvm');
  const bank=startBank({slot:10}),features=FeatureSet.allEnabled();
  const gate='B8JJXCy5amZyWG9r7EnUYLwzXSXTxG7GZ1qZ1qggo83g';
  assert.ok(features.isActive(new PublicKey(gate).toBytes()),'SIMD-0500 unavailable');
  bank.svm.withFeatureSet(features);

  const loader=new PublicKey('BPFLoaderUpgradeab1e11111111111111111111111');
  const [payer,program,authority,buffer]=[61,62,63,64].map(n=>Keypair.fromSeed(Buffer.alloc(32,n)));
  const [pd]=PublicKey.findProgramAddressSync([program.publicKey.toBuffer()],loader);
  const rent=n=>bank.svm.minimumBalanceForRentExemption(BigInt(n));
  const meta=(pubkey,isWritable=false,isSigner=false)=>({pubkey,isSigner,isWritable});
  const someAuthority=Buffer.concat([Buffer.of(1),authority.publicKey.toBuffer()]);
  const state=n=>Buffer.of(n,0,0,0);
  const read=(address,executable)=>{
    const a=bank.acct(address);
    assert.equal(a.owner,loader.toBase58());
    assert.equal(a.executable,executable);
    return Buffer.from(a.data[0],'base64');
  };
  bank.fund(payer.publicKey,10);
  const maxLen=Buffer.alloc(8);maxLen.writeBigUInt64LE(BigInt(elf.length));
  const tx=new Transaction({feePayer:payer.publicKey,recentBlockhash:bank.svm.latestBlockhash()}).add(
    SystemProgram.createAccount({fromPubkey:payer.publicKey,newAccountPubkey:program.publicKey,
      space:36,lamports:Number(rent(36)),programId:loader}),
    new TransactionInstruction({programId:loader,data:Buffer.concat([state(2),maxLen]),
      keys:[meta(payer.publicKey,true,true),meta(pd,true),meta(program.publicKey,true),
        meta(buffer.publicKey,true),meta(SYSVAR_RENT_PUBKEY),meta(SYSVAR_CLOCK_PUBKEY),
        meta(SystemProgram.programId),meta(authority.publicKey,false,true)]}));
  const signers=[payer,program,authority];tx.sign(...signers);
  const simulate=payload=>{
    const data=Buffer.concat([state(1),someAuthority,payload]);
    bank.svm.setAccount({address:buffer.publicKey.toBase58(),programAddress:loader.toBase58(),
      data,lamports:rent(data.length),space:BigInt(data.length),executable:false});
    assert.deepEqual(read(buffer.publicKey,false),data);
    return bank.svm.inner.simulateLegacyTransaction(tx.serialize());
  };
  // Synthetic zero-filled payload tests the version gate before ELF parsing.
  const control=simulate(Buffer.alloc(elf.length));
  assert.ok(control instanceof FailedTransactionMetadata);
  assert.match(control.meta().logs().join('\n'),/Detected sbpf_version required by the executable/);
  const sim=simulate(elf);
  if(sim instanceof FailedTransactionMetadata)assert.fail(sim.meta().logs().join('\n'));
  assert.equal(bank.acct(pd),null);
  const sig=await bank.send(tx,signers);
  assert.deepEqual(read(program.publicKey,true),Buffer.concat([state(2),pd.toBuffer()]));
  const slot=Buffer.alloc(8);slot.writeBigUInt64LE(BigInt(bank.slot()));
  assert.deepEqual(read(pd,false),Buffer.concat([state(3),slot,someAuthority,elf]));
  const report={scope:'isolated LiteSVM 1.4.0, synthetic keys and preseeded buffer',gate,
    featureSet:'allEnabled',zeroBufferRejectedByVersionGate:true,sha256,bytes:elf.length,
    program:program.publicKey.toBase58(),programData:pd.toBase58(),authority:authority.publicKey.toBase58(),
    slot:bank.slot(),units:bank.history.get(sig).units,mainnetDeploymentApproved:false};
  console.log(JSON.stringify(report));
  if(process.env.THUS_FARM_V3_LOADER_REPORT)
    writeFileSync(process.env.THUS_FARM_V3_LOADER_REPORT,JSON.stringify(report,null,2)+'\n');
});
