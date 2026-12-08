import Lake
open Lake DSL

package thusSolanaResearch

require solanalib from git
  "https://github.com/solana-foundation/leanprover-solanalib" @ "06f9e500a973055139810516bd23f39697799794"

@[default_target]
lean_lib ThusSolanaResearch
