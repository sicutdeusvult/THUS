import type { Menu, Check, Plan, LaunchSpec } from './types'
export const MIRROR_VERSION: string
export function check(spec: Partial<LaunchSpec> & { amount?: number; chain?: boolean }, menu: Menu): Check
export function plan(l: LaunchSpec, menu: Menu): Plan
export function normalized(weights: number[]): number[]
export function payout(amount: number, shares: number[]): number[]
export function feeOfNumerator(amount: number, numerator: number): number
export function scheduleAt(s: { linear: boolean; cliff: number; periods: number; reduction: number }, p: number): number
export function certificate(l: LaunchSpec, chain?: boolean): string
export function periodAt(plan: { frequency: number }, activation: number, now: number): number
export function poolPart(raised: number, pct: number): number
export function raiseFee(raised: number, pct: number): number
export function nameOk(s: string): boolean
export function tickerOk(s: string): boolean
