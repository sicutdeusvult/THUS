// UNAPPROVED local design proposal, not an instruction or a signing tool.
// Never derives or selects a real treasury. The future runtime would have
// to authenticate the fixed recipient, canonical vaults and reachable state.
import {LIMITS,check} from './wallet-exit-policy.mjs';
const MAX=(1n<<64n)-1n;
const need=(ok,msg)=>{if(!ok)throw new Error(msg);};
const amount=(n,name)=>{need(typeof n==='bigint'&&n>=0n&&n<=MAX,name+' must be a raw u64');return n;};
export function proposeRecovery(s,closed,at,terms,accounts){
  check(s);
  need(closed===false,'already closed or invalid terminal flag');
  amount(at,'time');need(at>=s.now&&at>=LIMITS.duration,'campaign not ended or time regressed');
  need(s.principal===0n&&s.reserved===0n&&s.positions.size===0&&s.wallets.size===0,'user liabilities remain');
  // The treasury and its token account are fixed hypothetical identities,
  // not a real configuration choice. No caller-selected payout address.
  need(terms&&typeof terms.treasuryOwner==='string'&&terms.treasuryOwner.length>0&&
    typeof terms.treasuryTokenAccount==='string'&&terms.treasuryTokenAccount.length>0&&
    typeof terms.mint==='string'&&terms.mint.length>0,'fixed treasury identity missing');
  const {principalVault,rewardVault,recipient}=accounts;
  need(recipient.address===terms.treasuryTokenAccount&&recipient.owner===terms.treasuryOwner&&
    recipient.mint===terms.mint&&recipient.legacyInitializedNonNative===true&&
    recipient.delegate===null&&recipient.closeAuthority===null,'unsupported or substituted recipient');
  need(principalVault.address!==rewardVault.address&&recipient.address!==principalVault.address&&
    recipient.address!==rewardVault.address,'aliased accounts');
  for(const a of [principalVault,rewardVault])
    need(a.mint===terms.mint&&a.canonicalSafeVault===true,'unsupported vault');
  const pb=amount(principalVault.balance,'principal balance'),rb=amount(rewardVault.balance,'reward balance'),
    tb=amount(recipient.balance,'recipient balance');
  const recovered=amount(s.free,'credited unused reward');
  need(rb>=recovered,'reward vault deficit');
  need(tb+recovered<=MAX,'recipient balance overflow');
  // Terminal accounting differs from active V2: free becomes zero and
  // recovered is recorded separately from rewards paid to users.
  // Never recover unsolicited donations or any principal-vault balance.
  return Object.freeze({scope:'unapproved synthetic terminal recovery plan',closed:true,at,
    recipient:terms.treasuryTokenAccount,transferRaw:recovered,principalTransferRaw:0n,
    principalVaultAfter:pb,rewardVaultAfter:rb-recovered,recipientAfter:tb+recovered,
    freeAfter:0n,principalLiabilityAfter:0n,committedRewardAfter:0n,paid:s.paid,recovered});
}
