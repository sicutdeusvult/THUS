// From Lean's plan to the pool, and back.
//
// `configParams(plan)` writes the parameters of a Meteora Dynamic Bonding Curve config out of the plan the kernel printed for a launch:
// every number in it is the plan's (the fee schedule, the creator's side, the locked liquidity, the graduated pool's fee, the raise fee,
// the supply) or is worked out by Meteora's SDK from two numbers of the plan (the curve, from where it opens and where it graduates).
// Nothing comes from the request. `compareConfig(onChain, plan, …)` is the other direction: it reads a config account from the chain and
// sets it next to the plan, field by field. THUS uses a config only when every row agrees, and lists a coin only when its own pool's does.
//
// What Lean proves is the rule and the numbers written here. The program that runs them is Meteora's, and is not proven here.
import BN from 'bn.js';
import { createHash } from 'node:crypto';
import { NATIVE_MINT } from '@solana/spl-token';
import * as S from '@meteora-ag/dynamic-bonding-curve-sdk';
import { fitCurveToProgram } from './supply.mjs';

export const LAMPORTS = 1_000_000_000;
export const DBC_PROGRAM = S.DYNAMIC_BONDING_CURVE_PROGRAM_ID.toBase58();
export const QUOTE_MINT = NATIVE_MINT.toBase58();
/** The DAMM v2 config a THUS curve graduates under: Meteora's "customizable" one, which takes the pool's fee from the curve's own config. */
export const dammConfigOf = option => S.DAMM_V2_MIGRATION_FEE_ADDRESS[Number(option)];

const str = v => (v === null || v === undefined ? '' : typeof v === 'object' && typeof v.toBase58 === 'function' ? v.toBase58() : typeof v === 'object' && typeof v.toString === 'function' ? v.toString(10) : String(v));
const whole = (v, what) => { if (!Number.isSafeInteger(v) || v < 0) throw new Error(`the plan's ${what} is not a whole number`); return v; };

/** The SDK's parameters for the config of a plan, fitted to the program's supply check. Throws, in words, when the SDK's own arithmetic
 *  for the schedule is not the plan's: then Lean's menu and this SDK have drifted apart and nothing may be launched. */
export function configParams(plan) {
  for (const k of ['cliff', 'periods', 'frequency', 'reduction', 'creatorFeePct', 'creatorLockedLp', 'platformLockedLp', 'graduatedFee', 'openCap', 'gradCap', 'raiseFee', 'supplyRaw']) whole(plan[k], k);
  if (plan.cliff % 100000 !== 0) throw new Error('the plan starts at a fee that is not a whole basis point');
  if (plan.firstSwapAtMinFee !== false) throw new Error("the plan leaves the pool's first-swap exception open");
  if (plan.supplyRaw % 1_000_000 !== 0) throw new Error("the plan's supply is not whole coins of six decimals");
  if (plan.creatorLockedLp + plan.platformLockedLp !== 100) throw new Error('the plan does not lock all of the graduated liquidity');
  const built = S.buildCurveWithMarketCap({
    token: { tokenType: S.TokenType.SPLToken, tokenBaseDecimal: S.TokenDecimal.SIX, tokenQuoteDecimal: S.TokenDecimal.NINE, tokenAuthorityOption: S.TokenAuthorityOption.Immutable, totalTokenSupply: plan.supplyRaw / 1_000_000, leftover: 0 },
    fee: {
      baseFeeParams: { baseFeeMode: plan.linear ? S.BaseFeeMode.FeeSchedulerLinear : S.BaseFeeMode.FeeSchedulerExponential, feeSchedulerParam: { startingFeeBps: plan.cliff / 100000, endingFeeBps: plan.graduatedFee, numberOfPeriod: plan.periods, totalDuration: plan.periods * plan.frequency } },
      dynamicFeeEnabled: false, collectFeeMode: S.CollectFeeMode.QuoteToken, creatorTradingFeePercentage: plan.creatorFeePct, poolCreationFee: 0, enableFirstSwapWithMinFee: false,
    },
    migration: { migrationOption: S.MigrationOption.MET_DAMM_V2, migrationFeeOption: S.MigrationFeeOption.Customizable, migrationFee: { feePercentage: plan.raiseFee, creatorFeePercentage: 0 }, migratedPoolFee: { collectFeeMode: S.MigratedCollectFeeMode.QuoteToken, dynamicFee: S.DammV2DynamicFeeMode.Disabled, poolFeeBps: plan.graduatedFee } },
    liquidityDistribution: { partnerLiquidityPercentage: 0, partnerPermanentLockedLiquidityPercentage: plan.platformLockedLp, creatorLiquidityPercentage: 0, creatorPermanentLockedLiquidityPercentage: plan.creatorLockedLp },
    lockedVesting: { totalLockedVestingAmount: 0, numberOfVestingPeriod: 0, cliffUnlockAmount: 0, totalVestingDuration: 0, cliffDurationFromMigrationTime: 0 },
    activationType: plan.slotClock ? S.ActivationType.Slot : S.ActivationType.Timestamp,
    initialMarketCap: plan.openCap / LAMPORTS, migrationMarketCap: plan.gradCap / LAMPORTS,
  });
  /* the schedule the SDK worked out must be the plan's own, number for number; what is sent is the plan's */
  const f = built.poolFees.baseFee; const got = [str(f.cliffFeeNumerator), str(f.firstFactor), str(f.secondFactor), str(f.thirdFactor), str(f.baseFeeMode)]; const want = [plan.cliff, plan.periods, plan.frequency, plan.reduction, plan.linear ? 0 : 1].map(String);
  if (got.join() !== want.join()) throw new Error(`Meteora's SDK works out another fee schedule (${got.join(', ')}) than the plan Lean checked (${want.join(', ')}): nothing is launched until they agree`);
  const params = { ...built, poolFees: { baseFee: { cliffFeeNumerator: new BN(plan.cliff), firstFactor: plan.periods, secondFactor: new BN(plan.frequency), thirdFactor: new BN(plan.reduction), baseFeeMode: plan.linear ? 0 : 1 }, dynamicFee: null } };
  const fit = fitCurveToProgram(params);
  return { params: fit.params, moved: fit.moved, threshold: BigInt(str(fit.params.migrationQuoteThreshold)) };
}

/** One shared config for each set of numbers: the key a config is found again by. It names the cluster and the fee wallet too, since a
 *  config made for another wallet or on another cluster is another config. */
export function configKey(plan, { cluster, feeWallet }) {
  const body = { v: 1, cluster, feeWallet, linear: plan.linear, cliff: plan.cliff, periods: plan.periods, frequency: plan.frequency, reduction: plan.reduction, slotClock: plan.slotClock, creatorFeePct: plan.creatorFeePct, creatorLockedLp: plan.creatorLockedLp, platformLockedLp: plan.platformLockedLp, graduatedFee: plan.graduatedFee, openCap: plan.openCap, gradCap: plan.gradCap, raiseFee: plan.raiseFee, supplyRaw: plan.supplyRaw };
  return createHash('sha256').update(JSON.stringify(body)).digest('hex');
}

/** A config account as the chain holds it, set next to the plan: `[{ id, words, want, got, ok }]`. `want` and `got` are text, so the page
 *  shows exactly what was compared. A config is THUS's only when every row is ok. */
export function compareConfig(onChain, plan, { feeWallet }) {
  const { params } = configParams(plan); const c = onChain; const rows = [];
  const row = (id, words, want, got) => rows.push({ id, words, want: String(want), got: String(got), ok: String(want) === String(got) });
  const fee = c?.poolFees?.baseFee || {};
  row('start', 'The fee the schedule starts at (Block 0), as a numerator', plan.cliff, str(fee.cliffFeeNumerator));
  row('periods', 'How many periods the schedule has', plan.periods, str(fee.firstFactor));
  row('frequency', plan.slotClock ? 'How long a period is, in blocks' : 'How long a period is, in seconds', plan.frequency, str(fee.secondFactor));
  row('reduction', 'What a period takes off', plan.reduction, str(fee.thirdFactor));
  row('shape', 'The shape of the schedule (0 linear, 1 exponential)', plan.linear ? 0 : 1, str(fee.baseFeeMode));
  row('clock', 'The clock the schedule counts on (0 blocks, 1 seconds)', plan.slotClock ? 0 : 1, str(c?.activationType));
  row('first-swap', "The pool's first-swap exception (0 is off)", 0, str(c?.enableFirstSwapWithMinFee));
  row('dynamic-fee', 'A fee that moves with volatility (0 is off)', 0, str(c?.poolFees?.dynamicFee?.initialized ?? 0));
  row('creator-side', "The creator's part of the fees, in percent", plan.creatorFeePct, str(c?.creatorTradingFeePercentage));
  row('fee-wallet', "The wallet that claims the platform's part", feeWallet, str(c?.feeClaimer));
  row('leftover', 'The wallet that would receive a leftover (there is none)', feeWallet, str(c?.leftoverReceiver));
  row('quote', 'What the coin is traded against (SOL)', QUOTE_MINT, str(c?.quoteMint));
  row('fees-in', 'What fees are collected in (0 is SOL only)', 0, str(c?.collectFeeMode));
  row('decimals', "The coin's decimals", 6, str(c?.tokenDecimal));
  row('token', 'The kind of token (0 is a plain SPL token)', 0, str(c?.tokenType));
  row('authority', 'Who can change the coin afterwards (1 is nobody)', 1, str(c?.tokenUpdateAuthority));
  row('supply', 'The supply before graduation, in raw units', plan.supplyRaw, str(c?.preMigrationTokenSupply));
  row('supply-after', 'The supply after graduation, in raw units', plan.supplyRaw, str(c?.postMigrationTokenSupply));
  row('fixed-supply', 'The supply is fixed (1 is yes)', 1, str(c?.fixedTokenSupplyFlag));
  row('transfer-fee', 'A fee on transfers of the coin, in basis points', 0, str(c?.transferFeeBasisPoints ?? 0));
  row('graduates-into', 'Where the coin graduates (1 is a DAMM v2 pool)', 1, str(c?.migrationOption));
  row('graduated-config', "The graduated pool's rule (6 takes its fee from this config)", S.MigrationFeeOption.Customizable, str(c?.migrationFeeOption));
  row('graduated-fee', "The graduated pool's fee, in basis points", plan.graduatedFee, str(c?.migratedPoolFeeBps));
  row('graduated-fees-in', 'What the graduated pool collects fees in (0 is SOL only)', 0, str(c?.migratedCollectFeeMode));
  row('graduated-dynamic', "The graduated pool's moving fee (0 is off)", 0, str(c?.migratedDynamicFee));
  row('creator-locked', "The creator's part of the graduated liquidity, locked for good, in percent", plan.creatorLockedLp, str(c?.creatorPermanentLockedLiquidityPercentage));
  row('platform-locked', "The platform's part of the graduated liquidity, locked for good, in percent", plan.platformLockedLp, str(c?.partnerPermanentLockedLiquidityPercentage));
  row('creator-unlocked', "The creator's part of the graduated liquidity that is not locked, in percent", 0, str(c?.creatorLiquidityPercentage));
  row('platform-unlocked', "The platform's part of the graduated liquidity that is not locked, in percent", 0, str(c?.partnerLiquidityPercentage));
  row('raise-fee', "The platform's part of the raise at graduation, in percent", plan.raiseFee, str(c?.migrationFeePercentage));
  row('raise-fee-creator', "The creator's part of that raise fee, in percent", 0, str(c?.creatorMigrationFeePercentage));
  row('creation-fee', 'A fee for creating a pool, in lamports', 0, str(c?.poolCreationFee ?? 0));
  const lv = c?.lockedVestingConfig || {}; row('vesting', 'Coins held back and released over time', '0, 0', `${str(lv.amountPerPeriod ?? 0)}, ${str(lv.cliffUnlockAmount ?? 0)}`);
  row('opens-at', 'The price the curve opens at, as the pool holds it', str(params.sqrtStartPrice), str(c?.sqrtStartPrice));
  row('graduates-at', 'What the curve raises before it graduates, in lamports', str(params.migrationQuoteThreshold), str(c?.migrationQuoteThreshold));
  const curveText = list => (list || []).filter(p => str(p.liquidity) !== '0').map(p => `${str(p.sqrtPrice)}:${str(p.liquidity)}`).join(' ');
  row('curve', 'The curve, as price and liquidity', curveText(params.curve), curveText(c?.curve));
  return rows;
}

/** A coin's mint as the chain holds it, set next to the plan: the supply is the plan's and nobody can mint or freeze. `mint` is what
 *  @solana/spl-token's unpackMint gives. */
export function compareMint(mint, plan) {
  const rows = []; const row = (id, words, want, got) => rows.push({ id, words, want: String(want), got: String(got), ok: String(want) === String(got) });
  row('minted', 'The coins that exist, in raw units', plan.supplyRaw, str(mint?.supply)); row('mint-decimals', "The coin's decimals", 6, str(mint?.decimals));
  row('mint-authority', 'Who can mint more', 'nobody', mint?.mintAuthority ? str(mint.mintAuthority) : 'nobody'); row('freeze-authority', 'Who can freeze a wallet', 'nobody', mint?.freezeAuthority ? str(mint.freezeAuthority) : 'nobody');
  return rows;
}
