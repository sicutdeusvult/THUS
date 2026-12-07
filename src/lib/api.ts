import type { Check, Coin, CoinRow, CoinState, Config, FeesView, LaunchStatus, Nightly, OnChain, PreparedClaim, PreparedGraduation, PreparedLaunch, PreparedTrade, Programs, Proofs, Quote, Sent, Side, Source, WalletView, Relist } from './types'

/** An answer the server gave in words. `check` is there when a launch was refused for not being stated well; `signature` when a
 *  transaction was sent and the chain did not say in time what became of it. */
export class ApiError extends Error {
  status: number; check?: Check; signature?: string
  constructor(message: string, status: number, check?: Check, signature?: string) { super(message); this.status = status; this.check = check; this.signature = signature }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response
  try { res = await fetch(path, init) } catch { throw new ApiError('The server did not answer. Check your connection and try again.', 0) }
  const type = res.headers.get('content-type') || ''
  const body = type.includes('json') ? await res.json().catch(() => null) : null
  if (!res.ok) throw new ApiError(sentence(body?.error || `the server answered ${res.status}`), res.status, body?.check, body?.signature)
  if (body === null) throw new ApiError('The server answered with something that is not JSON.', res.status)
  return body as T
}
/** The server answers in words that start small, so that they can stand inside a sentence; on their own they are one. */
const sentence = (s: string) => { const t = s.trim(); const up = t.charAt(0).toUpperCase() + t.slice(1); return /[.!?]$/.test(up) ? up : `${up}.` }
const post = <T,>(path: string, data: unknown) => call<T>(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) })

export interface LaunchBody { name: string; ticker: string; tax: number; shield: number; guard: number; shares: { wallet: string; weight: number }[]; description?: string; creator?: string; image?: string; links?: { website?: string; x?: string; telegram?: string } }
export interface TradeBody { coin: string; side: 'buy' | 'sell'; amount: string; slippageBps?: number; owner?: string }

export const api = {
  config: () => call<Config>('/api/config'),
  check: (body: LaunchBody) => post<Check>('/api/check', body),
  launch: (body: LaunchBody) => post<Coin>('/api/coins', body),
  coins: (q = '') => call<{ total: number; coins: CoinRow[] }>(`/api/coins${q ? `?q=${encodeURIComponent(q)}` : ''}`),
  coin: (id: string) => call<Coin>(`/api/coins/${encodeURIComponent(id)}`),
  proofs: () => call<Proofs>('/api/proofs'),
  source: (file: string) => call<Source>(`/api/proofs/source?file=${encodeURIComponent(file)}`),
  /* on chain */
  upload: (file: Blob) => call<{ id: string; url: string }>('/api/upload/image', { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: file }),
  prepareLaunch: (body: LaunchBody) => post<PreparedLaunch>('/api/launch/prepare', body),
  launchStatus: (id: string) => call<LaunchStatus>(`/api/launch/${encodeURIComponent(id)}`),
  state: (id: string) => call<CoinState>(`/api/coins/${encodeURIComponent(id)}/state`),
  onchain: (id: string) => call<OnChain>(`/api/coins/${encodeURIComponent(id)}/onchain`),
  walletView: (id: string, owner: string) => call<WalletView>(`/api/coins/${encodeURIComponent(id)}/wallet?owner=${encodeURIComponent(owner)}`),
  quote: (body: TradeBody) => post<Quote>('/api/trade/quote', body),
  prepareTrade: (body: TradeBody) => post<PreparedTrade>('/api/trade/prepare', body),
  /** `as` asks for one side alone: the fees page claims the platform's and leaves a creator's where it is. */
  prepareClaim: (coin: string, owner: string, as?: Side) => post<PreparedClaim>('/api/claim/prepare', as ? { coin, owner, as } : { coin, owner }),
  prepareGraduate: (coin: string, owner: string) => post<PreparedGraduation>('/api/graduate/prepare', { coin, owner }),
  submit: (id: string, signedTransaction: string) => post<Sent>('/api/tx/submit', { id, signedTransaction }),
  /** The list, read back from the chain: what the last reading found, and one coin by its mint. */
  relist: () => call<Relist>('/api/relist'),
  relistOne: (mint: string) => post<{ added: boolean; coin: Coin }>('/api/relist', { mint }),
  fees: () => call<FeesView>('/api/fees'),
  /** The builds of Meteora's programs on chain, and what the nightly random tests last reported. */
  programs: () => call<Programs>('/api/programs'),
  nightly: () => call<Nightly>('/api/nightly'),
}
