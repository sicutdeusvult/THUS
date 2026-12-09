#!/usr/bin/env bash
# Runs reviewed, exact public source revisions in a separate CI job.
# No private repo checkout, signing credentials or live transactions in this job.
set -euo pipefail

pin() {
  python3 - "$bundle/pins.json" "$1" <<'PY'
import json, sys
with open(sys.argv[1]) as f: p=json.load(f)
print(p[sys.argv[2]])
PY
}

if [[ "${1:-}" == --offline ]]; then
  shift
  bundle=$1; work=$2; out=$3; outer_net=$4; count=$5
  test "$(id -u)" -ne 0
  test "$(readlink /proc/self/ns/net)" != "$outer_net"
  test "$count" = 3600 || test "$count" = 36000
  cd "$work/stake/model"
  test "$(cat lean-toolchain)" = "leanprover/lean4:v$(pin leanVersion)"
  lean --version | tee "$out/lean-version.txt"
  lake --version | tee -a "$out/lean-version.txt"
  lake build
  lake build StakeModel.Theorems2
  lake env leanchecker StakeModel.Theorems2
  lake env lean StakeModel/TheoremsAxioms.lean | tee "$out/stake-axioms.txt"
  python3 "$bundle/verify.py" audit StakeModel/TheoremsAxioms.lean "$out/stake-axioms.txt" "$out/stake-axiom-report.json" --count "$(pin auditTargets)"
  rm -f test/cases.jsonl test/model.jsonl
  node test/check.mjs | tee "$out/model-hand-tests.txt"
  grep -Fx "$(pin modelHandCases)/$(pin modelHandCases) hand cases pass" "$out/model-hand-tests.txt"
  test "$(wc -l < test/cases.jsonl)" -eq "$(pin modelHandCases)"
  test "$(wc -l < test/model.jsonl)" -eq "$(pin modelHandCases)"
  cd "$work/stake/harness"
  cargo build --release --frozen --bin stake-elf-harness
  test "$(git hash-object Cargo.lock)" = "$(pin cargoLockGitBlob)"
  rustc --version | tee "$out/rust-version.txt"
  cargo --version | tee -a "$out/rust-version.txt"
  bin="$PWD/target/release/stake-elf-harness"
  test -x "$bin"
  "$bin" smoke | tee "$out/elf-smoke.txt"
  "$bin" gen2 "$(pin seed)" "$count"
  results="$work/stake/results/s2"
  # Write generated coverage and outcomes outside the pinned upstream tree.
  # Its original published elf-coverage.json must remain unchanged.
  "$bin" run "$results/cases.jsonl" "$out/elf.jsonl"
  cd "$work/stake/model"
  lake exe replay "$results/cases.jsonl" "$out/model.jsonl"
  python3 "$bundle/verify.py" compare "$results/cases.jsonl" "$out/elf.jsonl" "$out/model.jsonl" "$out/stake-comparison.json" --generated "$count"
  cp "$results/cases.jsonl" "$out/cases.jsonl"
  cp test/cases.jsonl "$out/model-hand-cases.jsonl"
  cp test/model.jsonl "$out/model-hand-results.jsonl"
  cp "$work/stake/LICENSE" "$out/UPSTREAM-LICENSE"
  cp "$work/stake/harness/Cargo.lock" "$out/Cargo.lock"
  cp "$bundle/pins.json" "$out/pins.json"
  cp "$bundle/observation/identity.json" "$out/identity.json"
  git -C "$work/stake" diff --exit-code
  git -C "$work/stake/vendor/stake" diff --exit-code
  printf '%s\n' "Upstream model: $(git -C "$work/stake" rev-parse HEAD)" \
    "Stake interface: $(git -C "$work/stake/vendor/stake" rev-parse HEAD)" \
    "ELF SHA-256: $(pin elfSha256)" "Seed: $(pin seed)" "Generated cases: $count" \
    'Execution occurred in a separate Linux network namespace without live RPC or signing keys.' \
    'Mollusk instruction-level execution versus decoded-state model; no universal refinement proof or kernel ELF execution.' > "$out/BUILD-INFO.txt"
  (cd "$out" && find . -maxdepth 1 -type f ! -name SHA256SUMS.txt -print0 | sort -z | xargs -0 sha256sum > SHA256SUMS.txt && sha256sum --check SHA256SUMS.txt)
  exit 0
fi

bundle=$1; work=$2; out=$3; count=$4
test "$count" = 3600 || test "$count" = 36000
mkdir -p "$work/home" "$work/cargo" "$work/rustup" "$out"
test -f "$bundle/observation/stake.so"
test "$(stat -c %s "$bundle/observation/stake.so")" -eq "$(pin elfBytes)"
printf '%s  %s\n' "$(pin elfSha256)" "$bundle/observation/stake.so" | sha256sum --check
# The previous job checks the canonical mainnet account pair. Recheck the
# pinned identity fields and exact file here; the RPC observation is unsigned.
python3 - "$bundle" <<'PY'
import json, pathlib, sys
d=pathlib.Path(sys.argv[1])
p=json.loads((d/'pins.json').read_text())
o=json.loads((d/'observation/identity.json').read_text())
assert o['exactPinMatch'] is True and o['commitment']=='finalized'
assert o['genesisHash']=='5eykt4UsFv8P8NJdTREpY1vzqKqZKvdpKuc147dw2N9d'
assert o['program']=='Stake11111111111111111111111111111111111111'
assert o['deploymentSlot']=='443232000' and o['upgradeAuthority'] is None
assert o['bytes']==p['elfBytes'] and o['sha256']==p['elfSha256']
assert o['execution']=='not-run' and o['proof']=='not-run'
PY
# Fetch only pinned public commits, with no persisted credentials or hooks.
public_checkout() {
  local url=$1 rev=$2 dir=$3
  mkdir -p "$dir"
  git init -q "$dir"
  git -C "$dir" -c core.hooksPath=/dev/null remote add origin "$url"
  GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 GIT_TERMINAL_PROMPT=0 \
    git -C "$dir" -c core.hooksPath=/dev/null fetch --depth=1 origin "$rev"
  git -C "$dir" -c core.hooksPath=/dev/null checkout --detach FETCH_HEAD
  test "$(git -C "$dir" rev-parse HEAD)" = "$rev"
}
public_checkout "$(pin modelRepo)" "$(pin modelCommit)" "$work/stake"
public_checkout "$(pin stakeRepo)" "$(pin stakeCommit)" "$work/stake/vendor/stake"
mkdir -p "$work/stake/elf"
install -m 444 "$bundle/observation/stake.so" "$work/stake/elf/stake.so"
test "$(git -C "$work/stake/harness" hash-object Cargo.lock)" = "$(pin cargoLockGitBlob)"
python3 - "$work/stake/harness/Cargo.lock" "$bundle/pins.json" <<'PY'
import json, sys, tomllib
with open(sys.argv[1], 'rb') as f: lock=tomllib.load(f)
with open(sys.argv[2]) as f: p=json.load(f)
for name,key in [('mollusk-svm','molluskVersion'),('solana-program-runtime','runtimeVersion'),('solana-sbpf','sbpfVersion')]:
    assert [x['version'] for x in lock['package'] if x['name']==name]==[p[key]], name
PY

v=$(pin leanVersion)
archive="$work/lean-$v-linux.tar.zst"
curl --fail --location --silent --show-error --retry 3 --proto '=https' --proto-redir '=https' \
  "https://github.com/leanprover/lean4/releases/download/v$v/lean-$v-linux.tar.zst" -o "$archive"
test "$(stat -c %s "$archive")" -eq "$(pin leanArchiveBytes)"
printf '%s  %s\n' "$(pin leanArchiveSha256)" "$archive" | sha256sum --check
tar --zstd -xf "$archive" -C "$work"
rm "$archive"
lean_bin="$work/lean-$v-linux/bin"
test -x "$lean_bin/lean"

# Fetch the Rust toolchain and registry dependencies before executing build
# scripts. Use a clean HOME and no inherited credentials in child commands.
rustup_bin=$(command -v rustup)
rust_version=$(pin rustVersion)
clean_env=(env -i HOME="$work/home" CARGO_HOME="$work/cargo" RUSTUP_HOME="$work/rustup" PATH=/usr/bin:/bin)
"${clean_env[@]}" "$rustup_bin" toolchain install "$rust_version" --profile minimal --no-self-update
rustc_path=$("${clean_env[@]}" "$rustup_bin" which --toolchain "$rust_version" rustc)
rust_bin=$(dirname "$rustc_path")
node_bin=$(dirname "$(command -v node)")
offline_path="$lean_bin:$rust_bin:$node_bin:/usr/bin:/bin"
(cd "$work/stake/harness" && "${clean_env[@]}" PATH="$offline_path" RUSTC="$rust_bin/rustc" \
    "$rust_bin/cargo" fetch --locked)
test "$(git -C "$work/stake/harness" hash-object Cargo.lock)" = "$(pin cargoLockGitBlob)"

# Fail closed if the hosted runner cannot create an isolated network namespace.
# No private checkout exists in this job; execute as the ordinary runner user.
outer_net=$(readlink /proc/self/ns/net)
sudo -n unshare --net --setgid "$(id -g)" --setuid "$(id -u)" -- \
  env -i HOME="$work/home" CARGO_HOME="$work/cargo" RUSTUP_HOME="$work/rustup" \
  PATH="$offline_path" RUSTC="$rust_bin/rustc" LC_ALL=C \
  bash "$bundle/run-stake.sh" --offline "$bundle" "$work" "$out" "$outer_net" "$count"
