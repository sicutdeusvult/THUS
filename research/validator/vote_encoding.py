"""Canonical bounded synthetic vote bytes, NOT signatures or Solana wire format."""
from admission import Vote, Context, valid_context

DOMAIN = b"THUS/validator/research/vote/v1\x00"
MAX_MEMBERS = 1024
MAX_CANDIDATE = 4096

def u64(n):
    if type(n) is not int or not 0 <= n < 2**64:
        raise ValueError("outside unsigned 64-bit encoding")
    return n.to_bytes(8, "big")

def encode_vote(vote):
    if type(vote) is not Vote or not valid_context(vote.context):
        raise ValueError("invalid vote context")
    c = vote.context
    if len(c.weights) > MAX_MEMBERS or type(vote.voter) is not int or not 0 <= vote.voter < len(c.weights):
        raise ValueError("invalid committee or voter")
    if type(vote.candidate) is not str or not vote.candidate:
        raise ValueError("invalid candidate")
    try:
        candidate = vote.candidate.encode("utf-8", errors="strict")
    except UnicodeError as exc:
        raise ValueError("invalid candidate encoding") from exc
    if not 0 < len(candidate) <= MAX_CANDIDATE:
        raise ValueError("invalid candidate length")
    return (DOMAIN + u64(c.epoch) + u64(c.round_id) + u64(len(c.weights))
            + b"".join(u64(w) for w in c.weights) + u64(vote.voter)
            + u64(len(candidate)) + candidate)

def decode_vote(data):
    if type(data) is not bytes or not data.startswith(DOMAIN):
        raise ValueError("invalid domain")
    pos = len(DOMAIN)
    def read():
        nonlocal pos
        if pos + 8 > len(data):
            raise ValueError("truncated integer")
        n = int.from_bytes(data[pos:pos+8], "big")
        pos += 8
        return n
    epoch, round_id, count = read(), read(), read()
    if not 1 <= count <= MAX_MEMBERS:
        raise ValueError("invalid committee size")
    weights = tuple(read() for _ in range(count))
    voter, length = read(), read()
    if not 1 <= length <= MAX_CANDIDATE or pos + length != len(data):
        raise ValueError("invalid candidate length or trailing bytes")
    try:
        candidate = data[pos:].decode("utf-8", errors="strict")
    except UnicodeError as exc:
        raise ValueError("invalid candidate encoding") from exc
    vote = Vote(Context(epoch, round_id, weights), voter, candidate)
    if encode_vote(vote) != data:
        raise ValueError("noncanonical vote")
    return vote
