// Only the CI bundle aliases Wallet Standard here. A precomputed public test
// vector is the only response. The browser never has a key or a signing API.
declare const __PORTAL_VECTOR__: { owner: string; unsigned: string; signed: string }

const account = { address: __PORTAL_VECTOR__.owner, chains: ['solana:mainnet'] }
let reviews = 0
const fixture = {
  name: 'Farm portal test double', icon: '', chains: account.chains, accounts: [account],
  features: {
    'standard:connect': { connect: async () => ({ accounts: [account] }) },
    'solana:signTransaction': {
      signTransaction: async (input: { account: typeof account; transaction: Uint8Array; chain: string }) => {
        document.documentElement.dataset.farmReviews = String(++reviews)
        if (reviews !== 1 || input.chain !== 'solana:mainnet' || input.account !== account ||
            btoa(String.fromCharCode(...input.transaction)) !== __PORTAL_VECTOR__.unsigned) {
          throw new Error('Unexpected Farm test request')
        }
        return [{ signedTransaction: Uint8Array.from(atob(__PORTAL_VECTOR__.signed), c => c.charCodeAt(0)) }]
      },
    },
  },
}
export const getWallets = () => ({ get: () => [fixture], on: () => () => {} })
