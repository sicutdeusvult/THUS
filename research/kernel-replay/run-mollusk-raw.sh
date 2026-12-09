#!/usr/bin/env bash
# Separate, public-input-only job. Preserve the upstream Cargo.lock and source.
set -euo pipefail

pin() {
  python3 - "$bundle/stake-pins.json" "$1" <<'PY'
import json,sys
print(json.load(open(sys.argv[1]))[sys.argv[2]])
PY
}

if [[ "${1:-}" == --offline ]]; then
  shift
  bundle=$1; svm=$2; work=$3; out=$4; outer_net=$5
  test "$(id -u)" -ne 0
  test "$(readlink /proc/self/ns/net)" != "$outer_net"
  cd "$work/stake/harness"
  cargo build --release --frozen --bin thus-raw-deactivate
  test "$(git hash-object Cargo.lock)" = "$(pin cargoLockGitBlob)"
  target/release/thus-raw-deactivate "$svm" "$bundle/observation/stake.so" "$bundle/mollusk-profile.json" "$out"
  python3 "$bundle/raw_compare.py" compare "$svm" "$out" "$bundle/mollusk-profile.json" \
    "$bundle/observation/stake.so" "$bundle/observation/identity.json"
  git -C "$work/stake" diff --exit-code
  git -C "$work/stake/vendor/stake" diff --exit-code
  cp "$bundle/mollusk-profile.json" "$bundle/stake-pins.json" "$out/"
  cp "$bundle/raw_deactivate.rs" "$bundle/raw_compare.py" "$out/"
  cp "$work/stake/LICENSE" "$out/UPSTREAM-LICENSE"
  cp Cargo.lock "$out/"
  cp "$bundle/observation/identity.json" "$out/"
  cp "$svm/deactivate-fixture.json" "$svm/deactivate-evidence.json" "$out/"
  cp "$svm/ThusHistoricalFeatures.lean" "$svm/feature-snapshot.json" "$out/"
  rustc --version > "$out/rust-version.txt"
  cargo --version >> "$out/rust-version.txt"
  printf '%s\n' "Upstream workspace: $(git -C "$work/stake" rev-parse HEAD)" \
    "Stake interface: $(git -C "$work/stake/vendor/stake" rev-parse HEAD)" \
    'The two runtimes compared the same explicit synthetic account/instruction/sysvar bytes and historical Boolean feature profile; full runtime configurations and failure scratch semantics differ.' \
    'No real transaction, closed Stake kernel proof or universal equivalence.' > "$out/BUILD-INFO.txt"
  (cd "$out" && find . -maxdepth 1 -type f ! -name SHA256SUMS.txt -print0 | sort -z | xargs -0 sha256sum > SHA256SUMS.txt && sha256sum --check SHA256SUMS.txt)
  exit 0
fi
bundle=$1; svm=$2; work=$3; out=$4
mkdir -p "$work/home" "$work/cargo" "$work/rustup" "$out"
test "$(stat -c %s "$bundle/observation/stake.so")" -eq "$(pin elfBytes)"
printf '%s  %s\n' "$(pin elfSha256)" "$bundle/observation/stake.so" | sha256sum --check
(cd "$svm" && sha256sum --check SHA256SUMS.txt)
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
test "$(git -C "$work/stake/harness" hash-object Cargo.lock)" = "$(pin cargoLockGitBlob)"
mkdir -p "$work/stake/harness/src/bin"
test ! -e "$work/stake/harness/src/bin/thus-raw-deactivate.rs"
cp "$bundle/raw_deactivate.rs" "$work/stake/harness/src/bin/thus-raw-deactivate.rs"
python3 - "$work/stake/harness/Cargo.lock" "$bundle/stake-pins.json" <<'PY'
import json,sys,tomllib
lock=tomllib.load(open(sys.argv[1],'rb'))
p=json.load(open(sys.argv[2]))
for name,version in [('mollusk-svm',p['molluskVersion']),('solana-program-runtime',p['runtimeVersion']),
                     ('solana-sbpf',p['sbpfVersion']),('solana-svm-feature-set','4.4.2')]:
    assert [x['version'] for x in lock['package'] if x['name']==name]==[version],name
PY
rustup_bin=$(command -v rustup)
rust_version=$(pin rustVersion)
clean_env=(env -i HOME="$work/home" CARGO_HOME="$work/cargo" RUSTUP_HOME="$work/rustup" PATH=/usr/bin:/bin)
"${clean_env[@]}" "$rustup_bin" toolchain install "$rust_version" --profile minimal --no-self-update
rustc_path=$("${clean_env[@]}" "$rustup_bin" which --toolchain "$rust_version" rustc)
rust_bin=$(dirname "$rustc_path")
offline_path="$rust_bin:/usr/bin:/bin"
(cd "$work/stake/harness" && "${clean_env[@]}" PATH="$offline_path" RUSTC="$rust_bin/rustc" \
    "$rust_bin/cargo" fetch --locked)
test "$(git -C "$work/stake/harness" hash-object Cargo.lock)" = "$(pin cargoLockGitBlob)"
mapfile -t feature_sources < <(find "$work/cargo/registry/src" -path '*/solana-svm-feature-set-4.4.2/src/lib.rs' -type f)
test "${#feature_sources[@]}" -eq 1
python3 "$bundle/raw_compare.py" profile "$bundle/mollusk-profile.json" "$svm/feature-snapshot.json" \
  "$svm/ThusHistoricalFeatures.lean" "${feature_sources[0]}"
sha256sum "${feature_sources[0]}" > "$out/feature-crate-source.sha256"
outer_net=$(readlink /proc/self/ns/net)
sudo -n unshare --net --setgid "$(id -g)" --setuid "$(id -u)" -- \
  env -i HOME="$work/home" CARGO_HOME="$work/cargo" RUSTUP_HOME="$work/rustup" \
  PATH="$offline_path" RUSTC="$rust_bin/rustc" LC_ALL=C \
  bash "$bundle/run-mollusk-raw.sh" --offline "$bundle" "$svm" "$work" "$out" "$outer_net"
