"""Offline research authentication using system OpenSSL Ed25519; no real wallets.

Trust boundary: the caller selects a trusted ordered committee and context.
No network or ledger authentication. Never use these fixtures as real keys.
"""
from dataclasses import dataclass
import subprocess
import tempfile
from pathlib import Path
from admission import Inbox, valid_context, admit, empty
from vote_encoding import encode_vote, decode_vote, u64, MAX_MEMBERS

DOMAIN = b"THUS/validator/research/authenticated-vote/v1\x00"
SPKI = bytes.fromhex("302a300506032b6570032100")

def check_committee(keys, context):
    if not valid_context(context):
        raise ValueError("invalid context")
    if (type(keys) is not tuple or not 1 <= len(keys) <= MAX_MEMBERS
            or any(type(k) is not bytes or len(k) != 32 for k in keys)
            or len(set(keys)) != len(keys)):
        raise ValueError("invalid or duplicate committee keys")
    if len(keys) != len(context.weights):
        raise ValueError("committee size differs")

def signing_bytes(keys, vote):
    data = encode_vote(vote)
    check_committee(keys, vote.context)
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

@dataclass(frozen=True)
class AuthenticatedInbox:
    """One trusted ordered committee for the lifetime of this synthetic inbox.

    The inner Inbox is the arithmetic projection, not a signed certificate.
    Callers must still establish trusted committee provenance externally.
    """
    keys: tuple[bytes, ...]
    inbox: Inbox

def empty_authenticated(context, keys):
    check_committee(keys, context)
    return AuthenticatedInbox(keys, empty(context))

def admit_signed(state, message, signature):
    if type(state) is not AuthenticatedInbox:
        raise ValueError("requires committee-bound inbox")
    vote = verify(state.keys, state.inbox.context, message, signature)
    if vote is None:
        return state, "authentication_failed"
    updated, status = admit(state.inbox, vote.voter, vote)
    if updated is state.inbox:
        return state, status
    return AuthenticatedInbox(state.keys, updated), status
