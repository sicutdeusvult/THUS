type Rejected = { ok: false; scope: string; reason: string }
export type SwapResult = Rejected | { ok: true; scope: string; fee: string; net: string; output: string; reserveX: string; reserveY: string; kBefore: string; kAfter: string }
export type RedemptionResult = Rejected | { ok: true; scope: string; amountX: string; amountY: string; reserveX: string; reserveY: string; remainingShares: string }
export const U64_MAX: bigint
export function quoteSwap(x: string, y: string, gross: string, bps: string, minOut: string): SwapResult
export function quoteRedemption(x: string, y: string, shares: string, total: string): RedemptionResult
