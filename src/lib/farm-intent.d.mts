type FarmIntent = {
  owner: string
  action: 'create' | 'deposit' | 'claim' | 'request' | 'exit'
  nonce: bigint
  amountRaw: bigint
}
export function checkIntent(input: FarmIntent, unsigned: string): Promise<null>
export function checkIntent(input: FarmIntent, unsigned: string, signed: string): Promise<string>
