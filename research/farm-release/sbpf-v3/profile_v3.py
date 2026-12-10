"""Bind one isolated V2 build to a separately pinned sBPFv3 target."""
import hashlib
import json
from pathlib import Path
import struct
import sys

HERE = Path(__file__).resolve().parent
BASE = "a11d9986e63dd69895471c62d2461f5919d746dcef620cbadcade12d9e737ceb"
V3 = "37109987ab94bdde20e33a683f75d1bab306d8b921190dd1e2e997efa945f08c"
DRIVER = "9ec73bf8e447297963af3b07173517e0ad5b0270591ee072bd6b9cf3ac6201c5"
TARGET = "sbpfv3-solana-solana"
TEXT = 1 << 32


def require(ok, reason):
    if not ok:
        raise ValueError(reason)


def checked(path, digest):
    raw = path.read_bytes()
    require(hashlib.sha256(raw).hexdigest() == digest, "unexpected input " + path.name)
    return raw


def profile(root):
    original = json.loads(checked(root / "toolchain-pin.json", BASE))
    pin = json.loads(checked(root / "toolchain-v3.json", V3))
    require(pin == dict(original, target=TARGET, sbpfVersion=3, elfMachine=247),
            "compiler, source, archive or version changed")
    return pin


def driver(root):
    # Keep the dependency receipt bound to its original compiler archive pin.
    # Specialize only target-dependent operations in the exact offline driver.
    profile(root)
    script = checked(root / "offline-build.sh", DRIVER).decode()
    require(script.count("sbpf-solana-solana") == 3, "unexpected target references")
    script = script.replace("sbpf-solana-solana", TARGET)
    script = script.replace('versions "$dir/toolchain-pin.json"', 'versions "$dir/toolchain-v3.json"')
    script = script.replace('so" "$dir/toolchain-pin.json"', 'so" "$dir/toolchain-v3.json"')
    require(script.count('toolchain-pin.json') == 1 and
            'source-review-approval.json" "$dir/toolchain-pin.json"' in script and
            script.count('toolchain-v3.json') == 2, "unexpected pin usage")
    preamble = '''python3 "$dir/profile_v3.py" verify
export CARGO_TARGET_SBPFV3_SOLANA_SOLANA_RUSTFLAGS='-C link-arg=-z -C link-arg=defs'
"$RUSTC" --print cfg --target sbpfv3-solana-solana | tee "$out/target-cfg.txt"
grep -Fx 'target_feature="static-syscalls"' "$out/target-cfg.txt"
grep -Fx 'target_os="solana"' "$out/target-cfg.txt"
'''
    return script.replace('cd "$candidate"', preamble + 'cd "$candidate"') + (
        'python3 "$dir/profile_v3.py" elf "$out/thus_farm_sbf_candidate.so"\n')


def check_elf(data):
    """Check the exact target layout before invoking the actual local loader."""
    require(len(data) >= 64 and data[:16] == b"\x7fELF\x02\x01\x01" + bytes(9),
            "invalid ELF identification")
    header = struct.unpack_from("<HHIQQQIHHH", data, 16)
    kind, machine, version, entry, phoff, _, flags, size, phsize, count = header
    require((kind, machine, version, flags) == (3, 247, 1, 3), "expected sBPFv3 ELF")
    offset = 64 + 56 * count
    require((phoff, size, phsize) == (64, 64, 56) and count >= 2 and offset <= len(data),
            "invalid program header table")
    for i, (access, address) in enumerate(((4, 0), (1, TEXT))):
        tag, perms, pos, va, pa, length, mem, _ = struct.unpack_from("<IIQQQQQQ", data, 64 + i * 56)
        require((tag, perms, pos, va, pa) == (1, access, offset, address, address)
                and 0 < length == mem < TEXT and length % 8 == 0
                and offset + length <= len(data), "invalid load segment " + str(i))
        offset += length
    for i in range(2, count):
        require(struct.unpack_from("<I", data, 64 + i * 56)[0] == 0, "unexpected segment")
    require(entry % 8 == 0 and TEXT <= entry <= TEXT + length - 8, "invalid entrypoint")


def reproduce(args):
    from compare_builds import compare, read, ELF
    a, b, source, out = map(Path, args[:4])
    head, run, attempt = args[4:]
    require(not out.exists(), "fresh report required")
    pin = profile(HERE)
    report = compare(a, b, head, run, attempt, read(source, "INPUTS.sha256"), pin)
    check_elf(read(a, ELF))
    cfg = read(a, "target-cfg.txt")
    require(cfg == read(b, "target-cfg.txt") and b'target_feature="static-syscalls"' in cfg.splitlines(),
            "target cfg mismatch")
    report.update(target=pin["target"], sbpfVersion=pin["sbpfVersion"], targetPinSha256=V3)
    out.write_text(json.dumps(report, indent=2, sort_keys=True) + "\n")
    print("Two exact sBPFv3 builds matched", report["elfBytes"], report["elfSha256"])


if __name__ == "__main__":
    mode, *args = sys.argv[1:]
    if mode == "stage":
        with (HERE / "offline-build-v3.sh").open("x") as f:
            f.write(driver(HERE))
    elif mode == "verify":
        require((HERE / "offline-build-v3.sh").read_bytes() == driver(HERE).encode(),
                "staged driver mismatch")
    elif mode == "elf":
        check_elf(Path(args[0]).read_bytes())
    elif mode == "compare":
        reproduce(args)
    else:
        raise ValueError("unknown profile operation")
