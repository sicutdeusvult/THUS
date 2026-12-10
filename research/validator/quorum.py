"""Synthetic fixed-committee, single-round quorum comparison. No network or keys."""
from dataclasses import dataclass


@dataclass(frozen=True)
class Certificate:
    round_id: int
    candidate: str
    voters: tuple[int, ...]


def members(ids, count):
    if type(ids) is not tuple or any(type(i) is not int or not 0 <= i < count for i in ids):
        raise ValueError('invalid member index')
    if len(set(ids)) != len(ids):
        raise ValueError('duplicate member index')
    return set(ids)


def compare(weights, left, right, faulty):
    """Return exact integer tallies for distinct candidates in one fixed round.

    IDs are indices in a canonical synthetic committee. Faults and membership
    are supplied assumptions, not authenticated votes or detected identities.
    """
    if type(weights) is not tuple or not weights or any(type(w) is not int or w <= 0 for w in weights):
        raise ValueError('committee weights must be positive integers')
    for cert in (left, right):
        if (type(cert) is not Certificate or type(cert.round_id) is not int
                or cert.round_id < 0 or type(cert.candidate) is not str or not cert.candidate):
            raise ValueError('invalid certificate')
    if left.round_id != right.round_id or left.candidate == right.candidate:
        raise ValueError('requires distinct candidates in the same round')
    a = members(left.voters, len(weights))
    b = members(right.voters, len(weights))
    f = members(faulty, len(weights))
    total = sum(weights)
    l = r = overlap = faults = honest_overlap = 0
    for i, weight in enumerate(weights):
        if i in a:
            l += weight
        if i in b:
            r += weight
        if i in a and i in b:
            overlap += weight
            if i not in f:
                honest_overlap += weight
        if i in f:
            faults += weight
    return {
        'total': total, 'left': l, 'right': r, 'overlap': overlap,
        'faulty': faults, 'honestOverlap': honest_overlap,
        'strictQuorums': 3*l > 2*total and 3*r > 2*total,
        'withinFaultBudget': 3*faults <= total,
        'noHonestOverlap': honest_overlap == 0,
    }
