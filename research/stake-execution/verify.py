"""Fail-closed audit and decoded-state comparison for the pinned Stake experiment.

No network, transaction construction or execution here. Exact integer JSON
comparison avoids lossy JavaScript numbers. Post-instruction rent outcomes are
reported separately: this is not a transaction-commit or bytecode proof.
"""
import argparse
from collections import Counter
from decimal import Decimal
import hashlib
from itertools import zip_longest
import json
from pathlib import Path
import re

ALLOWED = {'propext', 'Classical.choice', 'Quot.sound'}
IXS = set('initialize authorize delegate_stake split withdraw deactivate set_lockup merge authorize_with_seed initialize_checked authorize_checked authorize_checked_with_seed set_lockup_checked get_minimum_delegation deactivate_delinquent redelegate move_stake move_lamports'.split())
HANDS = {'hand-delegate-v1_14_11', 'hand-delegate-v3', 'hand-delegate-v4', 'hand-delinquent-v3'}
FIELDS = ('ok', 'error', 'stake_account_after', 'other_after', 'return_data_hex')
MAX_LINE = 2 * 1024 * 1024
MAX_FILE = 512 * 1024 * 1024

def require(condition, message):
    if not condition:
        raise ValueError(message)

def pairs(items):
    result = {}
    for key, value in items:
        require(key not in result, 'duplicate JSON key: ' + key)
        result[key] = value
    return result

def bad_constant(value):
    raise ValueError('invalid JSON constant: ' + value)

def read_json(raw):
    return json.loads(raw, object_pairs_hook=pairs, parse_float=Decimal,
                      parse_constant=bad_constant)

def rows(path):
    path = Path(path)
    require(path.is_file() and 0 < path.stat().st_size <= MAX_FILE,
            'missing, empty or oversized file: ' + path.name)
    with path.open('rb') as f:
        line_no = 0
        while raw := f.readline(MAX_LINE + 1):
            line_no += 1
            require(len(raw) <= MAX_LINE and raw.strip(), 'invalid JSONL line size/empty line')
            value = read_json(raw.decode('utf-8', errors='strict'))
            require(type(value) is dict, 'expected object at line ' + str(line_no))
            yield value

def sha(path):
    h = hashlib.sha256()
    with Path(path).open('rb') as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b''):
            h.update(chunk)
    return h.hexdigest()

def validate_audit(source, output, expected_count):
    names = re.findall(r'(?m)^#print axioms ([^\s]+)\s*$', source)
    require(len(names) == expected_count and len(set(names)) == expected_count,
            'audit target count or uniqueness differs from pin')
    found = {}
    for line in output.splitlines():
        # The Lean declaration SameShape.rfl' contains an apostrophe.
        m = re.fullmatch(r"'(.+)' (does not depend on any axioms|depends on axioms: \[([^\]]*)\])", line.strip())
        if m:
            name = m[1]
            require(name not in found, 'duplicate axiom report: ' + name)
            axioms = set(x.strip() for x in (m[3] or '').split(',') if x.strip())
            require(axioms <= ALLOWED, 'unexpected axiom in ' + name + ': ' + str(sorted(axioms - ALLOWED)))
            found[name] = sorted(axioms)
    require(set(found) == set(names), 'missing or unexpected axiom reports: ' + str(sorted(set(found) ^ set(names))))
    return {'targets': len(names), 'allowedAxioms': sorted(ALLOWED), 'theorems': found}

def projected(row, is_elf):
    require(all(k in row for k in FIELDS), 'missing comparison field: ' + str(row.get('id')))
    require(type(row['ok']) is bool, 'invalid outcome flag')
    error = row['error']
    require((row['ok'] and error is None) or
            (not row['ok'] and type(error) is str and bool(error)),
            'inconsistent outcome and error')
    require(not (isinstance(error, str) and error.startswith('HarnessPanic')), 'harness panic')
    require(row['stake_account_after'] is None or type(row['stake_account_after']) is dict,
            'invalid stake account result')
    require(type(row['other_after']) is list and all(type(x) is dict for x in row['other_after']),
            'invalid other accounts')
    ret = row['return_data_hex']
    require(ret is None or (type(ret) is str and re.fullmatch(r'(?:[0-9a-f]{2})*', ret)),
            'invalid return-data encoding')
    if is_elf:
        require(type(row.get('rent_ok')) is bool, 'missing runtime rent result')
        require(type(row.get('cu')) is int and row['cu'] >= 0, 'missing compute units')
    # Canonical serialization preserves string versus integer and bool versus int.
    # Decimal is deliberately unsupported here: comparison outputs are integer JSON.
    return json.dumps({k: row[k] for k in FIELDS}, sort_keys=True, separators=(',', ':'), allow_nan=False)

def compare(cases, elf, model, generated, require_coverage=True):
    expected = HANDS | {f's2-{i:06d}' for i in range(generated)}
    seen = set()
    stats = {}
    rent_failures = 0
    success = 0
    failures = 0
    for triple in zip_longest(cases, elf, model):
        require(all(x is not None for x in triple), 'different JSONL record counts')
        c, e, m = triple
        cid = c.get('id')
        ix = c.get('ix')
        require(type(cid) is str and cid in expected and cid not in seen, 'unexpected or duplicate case ID: ' + str(cid))
        require(e.get('id') == cid == m.get('id'), 'case/result ID or ordering mismatch: ' + cid)
        require(ix in IXS, 'unknown instruction: ' + str(ix))
        seen.add(cid)
        a, b = projected(e, True), projected(m, False)
        require(a == b, 'decoded-state mismatch at ' + cid + ' (' + ix + ')')
        if cid in HANDS:
            require(e['ok'], 'expected successful hand fixture rejected: ' + cid)
        s = stats.setdefault(ix, Counter())
        s['cases'] += 1
        s['success' if e['ok'] else 'rejected'] += 1
        success += int(e['ok'])
        failures += int(not e['ok'])
        if not e['rent_ok']:
            require(e['ok'], 'invalid rent classification at ' + cid)
            s['rawSuccessRentRejected'] += 1
            rent_failures += 1
    require(seen == expected, 'case coverage incomplete: ' + str(len(seen)) + '/' + str(len(expected)))
    if require_coverage:
        require(set(stats) == IXS, 'missing instruction coverage: ' + str(sorted(IXS - set(stats))))
        require(success > 0 and failures > 0, 'expected both successful and rejected cases')
    return {'cases': len(seen), 'matched': len(seen), 'instructionsCovered': len(stats),
            'rawProgramSuccesses': success, 'rawProgramRejections': failures,
            'rawSuccessButRuntimeRentRejected': rent_failures,
            'byInstruction': {k: dict(v) for k, v in sorted(stats.items())}}

def main():
    parser = argparse.ArgumentParser()
    sub = parser.add_subparsers(dest='command', required=True)
    a = sub.add_parser('audit')
    a.add_argument('source', type=Path)
    a.add_argument('log', type=Path)
    a.add_argument('output', type=Path)
    a.add_argument('--count', type=int, required=True)
    c = sub.add_parser('compare')
    for name in ('cases', 'elf', 'model', 'output'):
        c.add_argument(name, type=Path)
    c.add_argument('--generated', type=int, choices=(3600, 36000), required=True)
    args = parser.parse_args()
    if args.command == 'audit':
        result = validate_audit(args.source.read_text(), args.log.read_text(), args.count)
    else:
        result = compare(rows(args.cases), rows(args.elf), rows(args.model), args.generated)
        result['scope'] = 'Sampled instruction-level decoded-state agreement; not raw-byte equality, transaction admission, consensus, or a proof of deployed program correctness.'
        result['filesSha256'] = {k: sha(getattr(args, k)) for k in ('cases', 'elf', 'model')}
    args.output.write_text(json.dumps(result, indent=2, sort_keys=True) + '\n')
    print(json.dumps({k:v for k,v in result.items() if k not in ('theorems','byInstruction')}, sort_keys=True))

if __name__ == '__main__':
    main()
