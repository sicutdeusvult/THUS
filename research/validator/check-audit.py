"""Fail closed unless exactly the named targets have allowed axioms."""
import re
import sys
from pathlib import Path

allowed = {'propext', 'Classical.choice', 'Quot.sound'}
targets = {'ThusValidatorQuorum.' + n for n in (
    'weight_overlap_bound', 'overlap_le_faulty',
    'strict_quorum_overlap', 'conflicting_quorums_impossible',
    'projectRows_total',
    'boundRows_reject_context',
    'boundRows_reject_candidate',
    'boundRows_same_context',
    'boundRows_sound',
    'boundRows_total',
    'projectRows_duplicate_example')}
found = {}
for line in Path(sys.argv[1]).read_text().splitlines():
    if not line.strip():
        continue
    m = re.fullmatch(r"'([^']+)' (does not depend on any axioms|depends on axioms: \[([^\]]*)\])", line.strip())
    if not m or m[1] in found:
        raise ValueError('malformed or duplicate audit line: ' + line)
    found[m[1]] = {a.strip() for a in (m[3] or '').split(',') if a.strip()}
if set(found) != targets or not all(a <= allowed for a in found.values()):
    raise ValueError(found)
print('Exact validator quorum audit targets and standard axiom allowlist passed: 11')

