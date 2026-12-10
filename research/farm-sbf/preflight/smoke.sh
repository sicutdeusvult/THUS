#!/usr/bin/env bash
# Compiler-only compatibility test. No registry code, network or wallet.
set -euo pipefail
tool=$1; src=$2; out=$3; outer_net=$4
test "$(id -u)" -ne 0
test "$(readlink /proc/self/ns/net)" != "$outer_net"
test -n "$HOME"
export PATH="$tool/rust/bin:$tool/llvm/bin:/usr/bin:/bin"
"$tool/rust/bin/rustc" --version --verbose | tee "$out/rust-version.txt"
"$tool/rust/bin/cargo" --version --verbose | tee "$out/cargo-version.txt"
grep -Eq '^rustc 1\.95\.0([ -]|$)' "$out/rust-version.txt"
grep -Eq '^LLVM version: 22([.]|$)' "$out/rust-version.txt"
"$tool/rust/bin/rustc" --print cfg --target sbpf-solana-solana | tee "$out/target-cfg.txt"
grep -Fx 'target_os="solana"' "$out/target-cfg.txt"
"$tool/rust/bin/rustc" --edition=2021 --crate-name thus_sbf_smoke --crate-type cdylib \
  --target sbpf-solana-solana -C opt-level=2 -C panic=abort -C overflow-checks=yes \
  "$src" -o "$out/thus_sbf_smoke.so"
readelf -Ws "$out/thus_sbf_smoke.so" > "$out/symbols.txt"
grep -Eq '[[:space:]]entrypoint$' "$out/symbols.txt"
