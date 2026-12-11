"""Bounded deterministic schedule comparison against a set-of-events oracle."""
import itertools
import json
import unittest

from admission import (BoundCertificate, Context, Vote, admit, certificate,
                       compare_bound, empty, equivocators)
from quorum import Certificate, compare

C = Context(5, 9, (2, 1, 1))


class AdmissionTests(unittest.TestCase):
    def test_exact_context(self):
        for other in (Context(6, 9, C.weights), Context(5, 10, C.weights),
                      Context(5, 9, (1, 2, 1)), Context(5, 9, (2, 1, 1, 1))):
            state = empty(C)
            self.assertEqual(admit(state, 0, Vote(other, 0, "A")), (state, "wrong_context"))

    def test_type_aliases_rejected(self):
        for c in (Context(True, 9, C.weights), Context(5, 9, (2, True, 1)),
                  Context(5, 9, (2, 0, 1)), Context(5, 9, ())):
            with self.assertRaises(ValueError):
                empty(c)
            state = empty(C)
            self.assertEqual(admit(state, 0, Vote(c, 0, "A")), (state, "invalid_vote"))

    def test_origin_and_candidate(self):
        state = empty(C)
        for sender in (-1, 3, True, "0"):
            self.assertEqual(admit(state, sender, Vote(C, 0, "A")), (state, "invalid_sender"))
        for voter in (1, False, "0"):
            self.assertEqual(admit(state, 0, Vote(C, voter, "A")), (state, "sender_mismatch"))
        for candidate in ("", None, 1):
            self.assertEqual(admit(state, 0, Vote(C, 0, candidate)), (state, "invalid_candidate"))

    def test_duplicate_and_equivocation(self):
        state, status = admit(empty(C), 0, Vote(C, 0, "A"))
        self.assertEqual(status, "accepted")
        self.assertEqual(admit(state, 0, Vote(C, 0, "A")), (state, "duplicate"))
        state, status = admit(state, 0, Vote(C, 0, "B"))
        self.assertEqual(status, "accepted")
        self.assertEqual(equivocators(state), (0,))
        self.assertEqual(certificate(state, "A").voters, (0,))
        self.assertEqual(certificate(state, "B").voters, (0,))

    def test_missing_votes_never_count(self):
        state = empty(C)
        self.assertEqual(certificate(state, "A").voters, ())
        state, _ = admit(state, 0, Vote(C, 0, "A"))
        self.assertEqual(certificate(state, "A").voters, (0,))
        self.assertEqual(certificate(state, "B").voters, ())
        self.assertEqual(equivocators(state), ())

    def test_same_context_only_and_fault_assumption_separate(self):
        state = empty(C)
        for voter, candidate in ((0, "A"), (1, "A"), (0, "B"), (2, "B")):
            state, status = admit(state, voter, Vote(C, voter, candidate))
            self.assertEqual(status, "accepted")
        report = compare_bound(certificate(state, "A"), certificate(state, "B"), (0,))
        self.assertTrue(report["strictQuorums"])
        self.assertTrue(report["noHonestOverlap"])
        self.assertFalse(report["withinFaultBudget"])
        self.assertEqual(equivocators(state), (0,))


    def test_bound_certificate_carries_context(self):
        state, _ = admit(empty(C), 0, Vote(C, 0, "A"))
        cert = certificate(state, "A")
        self.assertEqual(cert, BoundCertificate(C, "A", (0,)))
        # The arithmetic-only API must not silently erase the binding.
        with self.assertRaises(ValueError):
            compare(C.weights, cert, Certificate(C.round_id, "B", (1,)), ())

    def test_cross_context_certificate_comparison_rejected(self):
        left = certificate(empty(C), "A")
        for other in (Context(6, 9, C.weights), Context(5, 10, C.weights),
                      Context(5, 9, (1, 2, 1)), Context(5, 9, (2, 1, 1, 1))):
            with self.subTest(other=other), self.assertRaises(ValueError):
                compare_bound(left, certificate(empty(other), "B"), ())

    def test_invalid_bound_certificates_rejected(self):
        left = certificate(empty(C), "A")
        for right in (Certificate(C.round_id, "B", (1,)),
                      BoundCertificate(Context(True, 9, C.weights), "B", (1,)),
                      BoundCertificate(C, "B", (1, 1)),
                      BoundCertificate(C, "B", (True,)),
                      BoundCertificate(C, "B", (3,)),
                      BoundCertificate(C, "", (1,)),
                      BoundCertificate(C, "A", (1,))):
            with self.subTest(right=right), self.assertRaises(ValueError):
                compare_bound(left, right, ())

    def test_bound_comparison_matches_arithmetic(self):
        for a in range(8):
            for b in range(8):
                for f in range(8):
                    av, bv, fv = (tuple(i for i in range(3) if mask & (1 << i))
                                  for mask in (a, b, f))
                    self.assertEqual(compare_bound(BoundCertificate(C, "A", av),
                                                   BoundCertificate(C, "B", bv), fv),
                                     compare(C.weights, Certificate(C.round_id, "A", av),
                                             Certificate(C.round_id, "B", bv), fv))


def schedules():
    # Independently label the admissible pairs; do not use admit to construct
    # expected state. Each event label appears once, including a duplicate vote.
    events = (
        (0, Vote(C, 0, "A"), (0, "A"), None),
        (1, Vote(C, 1, "A"), (1, "A"), None),
        (1, Vote(C, 1, "B"), (1, "B"), None),
        (0, Vote(C, 0, "A"), (0, "A"), None),
        (0, Vote(C, 2, "A"), None, "sender_mismatch"),
        (2, Vote(Context(6, 9, C.weights), 2, "B"), None, "wrong_context"),
        (2, Vote(Context(5, 9, (1, 2, 1)), 2, "B"), None, "wrong_context"),
    )
    count = prefixes = 0
    for order in itertools.permutations(range(len(events))):
        state = empty(C)
        expected = set()
        for idx in order:
            sender, vote, pair, rejection = events[idx]
            before = state
            status_expected = rejection or ("duplicate" if pair in expected else "accepted")
            if pair is not None:
                expected.add(pair)
            state, status = admit(state, sender, vote)
            assert status == status_expected
            assert state.context == C and state.votes == frozenset(expected)
            if status != "accepted":
                assert state is before
            for candidate in ("A", "B", "missing"):
                cert = certificate(state, candidate)
                assert cert.context == C
                assert cert.voters == tuple(sorted(
                    i for i in range(len(C.weights)) if (i, candidate) in expected))
            assert equivocators(state) == tuple(i for i in range(len(C.weights))
                if (i, "A") in expected and (i, "B") in expected)
            prefixes += 1
        assert state.votes == frozenset({(0, "A"), (1, "A"), (1, "B")})
        count += 1
    assert count == 5040 and prefixes == 35280
    return {"schedules": count, "prefixComparisons": prefixes,
            "syntheticTrustedOrigin": True, "cryptographicAuthenticationVerified": False,
            "networkConsensusVerified": False}


if __name__ == "__main__":
    result = unittest.TextTestRunner().run(unittest.defaultTestLoader.loadTestsFromTestCase(AdmissionTests))
    if not result.wasSuccessful():
        raise SystemExit(1)
    report = schedules()
    report["unitTests"] = result.testsRun
    print(json.dumps(report, sort_keys=True))
