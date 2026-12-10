"""Offline research authentication using system OpenSSL Ed25519; no real wallets.

Trust boundary: the caller selects a trusted ordered committee and context.
No network or ledger authentication. Never use these fixtures as real keys.
"""
import subprocess
import tempfile
from pathlib import Path
from admission import Context, Vote, valid_context, admit
from vote_encoding import encode_vote, decode_vote, u64, MAX_MEMBERS

DOMAIN = b"THUS/validator/research/authenticated-vote/v1\x00"
SPKI = bytes.fromhex("302a300506032b6570032100")

def signing_bytes(keys, vote):
    if (type(keys) is not tuple or not 1 <= len(keys) <= MAX_MEMBERS
            or any(type(k) is not bytes or len(k) != 32 for k in keys)
            or len(set(keys)) != len(keys)):
        raise ValueError("invalid or duplicate committee keys")
    data = encode_vote(vote)
    if len(keys) != len(vote.context.weights):
        raise ValueError("committee size differs")
    return DOMAIN + u64(len(keys)) + b"".join(keys) + data

def verify(keys, expected_context, message, signature):
    """Return decoded vote only after strict context and signature checks."""
    if type(signature) is not bytes or len(signature) != 64:
        return None
    if type(message) is not bytes or len(message) > 50000:
        return None
    try:
        vote = decode_vote(message)
        if not valid_context(expected_context) or vote.context != expected_context:
            return None
        payload = signing_bytes(keys, vote)
    except ValueError:
        return None
    with tempfile.TemporaryDirectory() as d:
        p = Path(d)
        (p/"key").write_bytes(SPKI + keys[vote.voter])
        (p/"message").write_bytes(payload)
        (p/"signature").write_bytes(signature)
        # Missing backend, timeout or execution failure is a test error, not
        # evidence of a valid rejection. Never invoke a shell.
        result = subprocess.run(["/usr/bin/openssl", "pkeyutl", "-verify",
                                 "-pubin", "-keyform", "DER", "-inkey", str(p/"key"),
                                 "-rawin", "-in", str(p/"message"),
                                 "-sigfile", str(p/"signature")],
                                capture_output=True, timeout=5)
        if result.returncode == 0:
            return vote
        if result.returncode == 1:
            return None
        raise RuntimeError("signature backend failed")

def admit_signed(state, keys, message, signature):
    vote = verify(keys, state.context, message, signature)
    if vote is None:
        return state, "authentication_failed"
    return admit(state, vote.voter, vote)
