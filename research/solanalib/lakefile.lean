import Lake
open Lake DSL

package thusSolanaResearch

require solanalib from git
  "https://github.com/solana-foundation/leanprover-solanalib" @ "06f9e500a973055139810516bd23f39697799794"

@[default_target]
lean_lib ThusSolanaResearch

@[default_target]
lean_lib ThusMachine

@[default_target]
lean_exe «thus-machine» where
  root := `MachineMain

lean_lib ThusSimulator

lean_exe «thus-simulator» where
  root := `SimulatorMain

lean_lib ThusDex

lean_exe «thus-dex» where
  root := `DexMain

lean_lib ThusFarm

lean_exe «thus-farm» where
  root := `FarmMain

lean_lib ThusFarmLedger

lean_exe «thus-farm-ledger» where
  root := `FarmLedgerMain

lean_lib ThusFarmBudget

lean_lib ThusFarmWalletPolicy

lean_lib ThusFarmV2Ledger

lean_lib ThusFarmUnusedRecovery
