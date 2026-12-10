"""Pure synthetic vote admission, not cryptographic or network authentication.

The delivery sender is an externally supplied, assumed-authenticated identity.
No keys, signatures, transport, RPC, or production validator code.
"""
from dataclasses import dataclass
from quorum import Certificate


@dataclass(frozen=True)
class Context:
    epoch: int
    round_id: int
    weights: tuple[int, ...]


def valid_context(c):
    return (type(c) is Context and type(c.epoch) is int and c.epoch >= 0
            and type(c.round_id) is int and c.round_id >= 0
            and type(c.weights) is tuple and bool(c.weights)
            and all(type(w) is int and w > 0 for w in c.weights))


@dataclass(frozen=True)
class Vote:
    context: Context
    voter: int
    candidate: str


@dataclass(frozen=True)
class Inbox:
    context: Context
    votes: frozenset[tuple[int, str]]


def empty(context):
    if not valid_context(context):
        raise ValueError("invalid context")
    return Inbox(context, frozenset())


def admit(state, sender, vote):
    """Assume sender is authenticated outside this model; never trust voter alone.

    Preserve both conflicting votes for evidence. A repeated vote contributes
    no further weight. Rejection and duplicate delivery leave state unchanged.
    """
    if type(vote) is not Vote or not valid_context(vote.context):
        return state, "invalid_vote"
    if vote.context != state.context:
        return state, "wrong_context"
    count = len(state.context.weights)
    if type(sender) is not int or not 0 <= sender < count:
        return state, "invalid_sender"
    if type(vote.voter) is not int or vote.voter != sender:
        return state, "sender_mismatch"
    if type(vote.candidate) is not str or not vote.candidate:
        return state, "invalid_candidate"
    pair = (sender, vote.candidate)
    if pair in state.votes:
        return state, "duplicate"
    return Inbox(state.context, state.votes | {pair}), "accepted"


def certificate(state, candidate):
    if type(candidate) is not str or not candidate:
        raise ValueError("invalid candidate")
    return Certificate(state.context.round_id, candidate,
                       tuple(sorted(i for i, c in state.votes if c == candidate)))


def equivocators(state):
    return tuple(i for i in range(len(state.context.weights))
                 if sum(v == i for v, _ in state.votes) > 1)
