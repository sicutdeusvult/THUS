export const FARM_WALLET_RELEASED: boolean
export const DAY: number, TERM: number, DELAY: number
export type Totals = { principal: bigint; free: bigint; reserved: bigint; paid: bigint; recovered: bigint }
export function thus(raw: bigint): string
export function depositRaw(input: string): bigint | null
export function readTotals(data: unknown, closed: boolean): Totals | null
export function reward(amount: bigint, opened: number, now: number): bigint
export function previewPosition(input: string, opened: number, days: number, totals: Totals | null):
  | { error: string }
  | { principal: bigint; maximum: bigint; request: number; exit: number; atRequest: bigint; earned: bigint; afterClaim: bigint }
