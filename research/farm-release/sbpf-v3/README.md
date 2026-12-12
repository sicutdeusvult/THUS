# Farm V2 production identity candidate for sBPFv3

The earlier 136576-byte v0 artifact from run [48661656896](https://github.com/sicutdeusvult/THUS/actions/runs/48661656896) is unsuitable for new deployments under SIMD-0500. Direct program injection can still run legacy programs. Never patch an ELF header to change the instruction set.

## Local target review

The original source receipt covers the dependency graph and its original toolchain pin. Its smoke result applies to v0 only. The new target pin changes only the target triple, machine and sBPF version. Both pins and the existing offline driver are checked by SHA-256. The isolated jobs preserve the original receipt check and independently require the v3 target libraries, static syscalls, exact package and build-script sets, and entire matching ELF files. The build-input artifact contains the specialized driver. No Cargo or Farm source changes are needed.

* [platform-tools v1.58](https://github.com/anza-xyz/platform-tools/blob/1f644f030d9620b6a26d08ff41ae3d6a3ec5ec4a/build.sh) supplies the target libraries in the same pinned compiler archive.
* The [compiler target](https://github.com/anza-xyz/rust/blob/1e20dd0d58d5fc0fda2a882f3638a337d51df93e/compiler/rustc_target/src/spec/base/sbf_base.rs) selects static syscalls, read-only data at zero and executable text at 2^32. The locked solana-define-syscall 2.3.0 uses the static syscall path for that feature. Reject undefined symbols as in [cargo-build-sbf](https://github.com/anza-xyz/cargo-build-sbf/blob/4750e07778e142d073725644a0f19e290c0af301/cargo-build-sbf/src/bin/build_sbf.rs).
* The loader test uses synthetic keys and a preloaded buffer in isolated LiteSVM. Require the version-gate diagnostic for a synthetic zero-version control, then simulate and execute DeployWithMaxDataLen on the unchanged candidate. Compare the Program and ProgramData bytes including authority, slot and payload. The five separate execution suites continue to use the production identities.

The all-enabled local feature set differs from a finalized cluster snapshot. This is unsigned local evidence. It gives no independent review, mainnet simulation, deployment, funding or authority approval.
