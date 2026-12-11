// Aliased by the isolated browser build only. No keys, registry, signatures or network.
declare const __OWNER__: string
const account = { address: __OWNER__, chains: ['solana:devnet'] }
const seen: string[] = []
let decline = false
const fake = {
  name: 'THUS offline test double', icon: '', chains: account.chains, accounts: [account],
  features: {
    'standard:connect': { connect: async () => ({ accounts: [account] }) },
    'solana:signTransaction': {
      signTransaction: async (input: { account: typeof account; transaction: Uint8Array; chain: string }) => {
        if (input.account !== account || input.chain !== 'solana:devnet') throw new Error('Unexpected identity')
        seen.push(btoa(String.fromCharCode(...input.transaction)))
        if (decline) { decline = false; throw new Error('Rejected') }
        // Echo unchanged unsigned bytes so the test can verify the actual provider round trip.
        return [{ signedTransaction: input.transaction.slice() }]
      },
    },
  },
}
export const getWallets = () => ({ get: () => [fake], on: () => () => {} })
export const declineNext = () => { decline = true }
export const requests = () => seen.slice()
