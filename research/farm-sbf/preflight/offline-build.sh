#!/usr/bin/env bash
# Prepared actual Farm compile command, deliberately not invoked by vendor CI.
# Require exact source review before executing dependency code. No network.
set -euo pipefail
candidate=$(realpath "$1"); bundle=$(realpath "$2"); tool=$(realpath "$3"); out=$(realpath "$4")
outer_net=$5
test "$(id -u)" -ne 0
test "$(readlink /proc/self/ns/net)" != "$outer_net"
test -n "$HOME"
dir="$candidate/preflight"
python3 "$dir/offline_vendor.py" gate "$candidate" "$bundle" "$candidate/source-review-approval.json" "$dir/toolchain-pin.json"
python3 "$dir/offline_vendor.py" prepare "$candidate" "$bundle" "$out/vendor" "$out/vendor.json"
export PATH="$tool/rust/bin:$tool/llvm/bin:/usr/bin:/bin"
export RUSTC="$tool/rust/bin/rustc" CARGO_HOME="$out/cargo-home" CARGO_NET_OFFLINE=true
export CARGO_TARGET_DIR="$out/target"
mkdir -p "$CARGO_HOME"
# No default registries, credentials, wrappers, or user Cargo configuration.
python3 - "$out/vendor" "$CARGO_HOME/config.toml" <<'PY'
import json,sys
from pathlib import Path
Path(sys.argv[2]).write_text('[source.crates-io]\nreplace-with="verified-vendor"\n[source.verified-vendor]\ndirectory='+json.dumps(sys.argv[1])+'\n[net]\noffline=true\n')
PY
"$tool/rust/bin/rustc" --version --verbose > "$out/rust-version.txt"
"$tool/rust/bin/cargo" --version --verbose > "$out/cargo-version.txt"
python3 "$dir/toolchain.py" versions "$dir/toolchain-pin.json" "$out"
cd "$candidate"
"$tool/rust/bin/cargo" build --manifest-path Cargo.toml --release --lib --locked --offline --target sbpf-solana-solana 2>&1 | tee "$out/farm-build.log"
elf="$CARGO_TARGET_DIR/sbpf-solana-solana/release/thus_farm_sbf_candidate.so"
test -s "$elf"
cp "$elf" "$out/thus_farm_sbf_candidate.so"
readelf -h "$out/thus_farm_sbf_candidate.so" > "$out/farm-elf-header.txt"
readelf -Ws "$out/thus_farm_sbf_candidate.so" > "$out/farm-elf-symbols.txt"
grep -Eq '[[:space:]]entrypoint$' "$out/farm-elf-symbols.txt"
python3 - "$out/thus_farm_sbf_candidate.so" "$dir/toolchain-pin.json" <<'PY'
import struct,sys,json,hashlib
from pathlib import Path
p=Path(sys.argv[1]);b=p.read_bytes();pin=json.loads(Path(sys.argv[2]).read_text())
assert len(b)>=64 and b[:7]==b"\x7fELF\x02\x01\x01"
assert struct.unpack_from("<HH",b,16)==(pin["elfType"],pin["elfMachine"])
assert struct.unpack_from("<I",b,48)[0]==pin["sbpfVersion"]
p.with_suffix(".json").write_text(json.dumps({"sha256":hashlib.sha256(b).hexdigest(),"bytes":len(b),"scope":"unsigned local Farm build candidate; runtime tests still required"},indent=2)+"\n")
PY
