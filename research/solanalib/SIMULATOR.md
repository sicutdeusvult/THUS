# THUS Simulator 0.1.0 — research candidate

The native executable consumes a bounded sequence of modeled System transfers, feeding each successful state into the next instruction. It uses the same pinned Solanalib dependency and Machine package as the earlier research release. The first rejected instruction returns a zero-based index and error; a failed scenario retains the original input as a local reporting rule. No instruction is committed to a blockchain.

```sh
bash check-machine.sh
bash check-simulator.sh
.lake/build/bin/thus-simulator identity
.lake/build/bin/thus-simulator replay 100 20 A:7:1:1:1 B:3:1:1:1
```

A and B refer to distinct synthetic System-owned empty-data accounts. Each step specifies direction, amount, signer flag, source writable flag and destination writable flag. Flags are 0/1; balances and amounts are decimal u64; up to 64 steps. Output balances are decimal strings, so JavaScript consumers need not lose u64 precision. The fixed synthetic program account contributes one lamport to total. Exit 0 means successful modeled replay and final conservation, 1 means a rejected scenario, 2 means invalid input. No actual signatures are validated.

Four named theorems are audited: successful step conservation, rejection with a missing signer flag, successful whole-trace conservation, and retaining the initial state on failed replay. The last is a theorem about the Simulator's own reporting policy, not a theorem about Agave transaction rollback. The research build must also replay the Machine library and all eight original audit targets.

CI separately compares successful modeled balance traces against signed System instructions executed in the existing local LiteSVM 1.4.0 fixture harness, with a separate funded fee payer and a limited synthetic account setup. It also checks a multi-instruction success and rejection with observed rollback of the two test accounts. The evidence report is deterministic fixture data, not a proof of general equivalence, a validator or a full transaction simulator. Token programs, arbitrary sBPF, CPIs, rent, fees, signature checking and actual transaction admission are outside the formal replay model. It contains no production keys or RPC connection.

The next Guard milestone should add fresh, finalized observations of executable identity and token/account configuration, explicitly distinguish immutable code from tested or proven model scope, and never treat missing evidence as safe. See THUS-FARM-SPEC.md in the repository root for the candidate financial protocol and freeze gate.
