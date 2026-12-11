"""Synthetic keys only, isolated local OpenSSL integration checks."""
import json
import subprocess
import tempfile
import unittest
from pathlib import Path
from admission import Context, Vote, empty, certificate, equivocators
from vote_encoding import encode_vote
from auth_vote import signing_bytes, verify, admit_signed, empty_authenticated, SPKI

C = Context(5, 9, (2, 1, 1))
PKCS8 = bytes.fromhex("302e020100300506032b657004220420")

def cli(*args):
    return subprocess.run(["/usr/bin/openssl", *args], check=True,
                          capture_output=True, timeout=5).stdout

class AuthTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.p = Path(self.tmp.name)
        keys = []
        for i in range(3):
            f = self.p/str(i)
            f.write_bytes(PKCS8 + bytes([i+1])*32)
            pub = cli("pkey", "-inform", "DER", "-in", str(f), "-pubout", "-outform", "DER")
            self.assertTrue(pub.startswith(SPKI))
            self.assertEqual(len(pub), len(SPKI)+32)
            keys.append(pub[len(SPKI):])
        self.keys = tuple(keys)

    def signed(self, vote, signer=None, keys=None):
        msg = encode_vote(vote)
        (self.p/"msg").write_bytes(signing_bytes(self.keys if keys is None else keys, vote))
        sig = cli("pkeyutl", "-sign", "-keyform", "DER", "-inkey",
                  str(self.p/str(vote.voter if signer is None else signer)),
                  "-rawin", "-in", str(self.p/"msg"))
        self.assertEqual(len(sig), 64)
        return msg, sig

    def test_authentication_and_duplicate(self):
        v = Vote(C, 0, "A")
        m,s = self.signed(v)
        self.assertEqual(verify(self.keys,C,m,s),v)
        state,status = admit_signed(empty_authenticated(C,self.keys),m,s)
        self.assertEqual(status,"accepted")
        self.assertEqual(certificate(state.inbox,"A").voters,(0,))
        self.assertEqual(admit_signed(state,m,s),(state,"duplicate"))

    def test_wrong_signer_and_mutations(self):
        m,s = self.signed(Vote(C,0,"A"),1)
        self.assertIsNone(verify(self.keys,C,m,s))
        m,s = self.signed(Vote(C,0,"A"))
        for v in (Vote(C,0,"B"),Vote(C,1,"A"),
                  Vote(Context(6,9,C.weights),0,"A"),
                  Vote(Context(5,10,C.weights),0,"A"),
                  Vote(Context(5,9,(1,2,1)),0,"A")):
            self.assertIsNone(verify(self.keys,v.context,encode_vote(v),s))
        for bad in (s[:-1], s+b"X", bytes([s[0]^1])+s[1:]):
            self.assertIsNone(verify(self.keys,C,m,bad))
        self.assertIsNone(verify((self.keys[0],self.keys[2],self.keys[1]),C,m,s))
        self.assertIsNone(verify((self.keys[0],)*3,C,m,s))
        self.assertIsNone(verify(self.keys,C,m+b"X",s))
        state=empty_authenticated(C,self.keys)
        self.assertEqual(admit_signed(state,m,bytes(64)),(state,"authentication_failed"))

    def test_equivocation_preserved(self):
        state=empty_authenticated(C,self.keys)
        for label in ("A","B"):
            state,status=admit_signed(state,*self.signed(Vote(C,0,label)))
            self.assertEqual(status,"accepted")
        self.assertEqual(equivocators(state.inbox),(0,))

    def test_committee_cannot_change_mid_inbox(self):
        state=empty_authenticated(C,self.keys)
        state,status=admit_signed(state,*self.signed(Vote(C,0,"A")))
        self.assertEqual(status,"accepted")
        # Same weights, epoch, round, and signer at index zero; only the
        # other committee keys change order. The alternate signature is
        # valid in its own committee, but not the original inbox.
        other=(self.keys[0],self.keys[2],self.keys[1])
        vote=Vote(C,0,"B")
        m,s=self.signed(vote,keys=other)
        self.assertEqual(verify(other,C,m,s),vote)
        rejected,status=admit_signed(state,m,s)
        self.assertEqual(status,"authentication_failed")
        self.assertIs(rejected,state)
        self.assertEqual(equivocators(state.inbox),())
        alternate,status=admit_signed(empty_authenticated(C,other),m,s)
        self.assertEqual(status,"accepted")
        self.assertEqual(alternate.keys,other)
        self.assertEqual(state.keys,self.keys)

    def test_invalid_committee_and_unbound_inbox(self):
        for keys in (self.keys[:2], (self.keys[0],)*3, list(self.keys),
                     (self.keys[0], self.keys[1], bytes(31))):
            with self.assertRaises(ValueError):
                empty_authenticated(C,keys)
        with self.assertRaises(ValueError):
            admit_signed(empty(C),*self.signed(Vote(C,0,"A")))

if __name__ == "__main__":
    result=unittest.TextTestRunner().run(unittest.defaultTestLoader.loadTestsFromTestCase(AuthTests))
    if not result.wasSuccessful():
        raise SystemExit(1)
    print(json.dumps({"unitTests":result.testsRun,"backend":cli("version").decode().strip(),
                      "syntheticKeysOnly":True,"networkConsensusVerified":False},sort_keys=True))
