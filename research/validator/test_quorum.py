import itertools
import json
import unittest
from quorum import Certificate, compare


def cert(voters, candidate='a', round_id=0):
    return Certificate(round_id, candidate, voters)


def exhaustive():
    counts = dict(cases=0, strictQuorumPairs=0, admissibleFaultCases=0,
                  strictPairsWithinFaultBudget=0, contradictions=0)
    # Independent reference: bit-mask weighted subset sums and intersections.
    for n in range(1, 5):
        masks = range(1 << n)
        ids = [tuple(i for i in range(n) if m & (1 << i)) for m in masks]
        left = [cert(v) for v in ids]
        right = [cert(v, 'b') for v in ids]
        for weights in itertools.product(range(1, 4), repeat=n):
            sums = [sum(weights[i] for i in v) for v in ids]
            total = sum(weights)
            for a, b, f in itertools.product(masks, repeat=3):
                l, r, o, bad = sums[a], sums[b], sums[a & b], sums[f]
                honest = sums[a & b & ~f]
                strict = min(l, r) >= (2*total)//3 + 1
                budget = bad <= total//3
                expected = dict(total=total, left=l, right=r, overlap=o,
                                faulty=bad, honestOverlap=honest,
                                strictQuorums=strict, withinFaultBudget=budget,
                                noHonestOverlap=not honest)
                actual = compare(weights, left[a], right[b], ids[f])
                if actual != expected or l + r > total + o:
                    raise AssertionError((weights, a, b, f, actual, expected))
                counts['cases'] += 1
                counts['strictQuorumPairs'] += strict
                counts['admissibleFaultCases'] += budget and not honest
                counts['strictPairsWithinFaultBudget'] += strict and budget
                counts['contradictions'] += strict and budget and not honest
                if strict and 3*o <= total:
                    raise AssertionError('strict quorum overlap bound violated')
    if counts['cases'] != 346200 or not counts['strictPairsWithinFaultBudget'] or not counts['admissibleFaultCases'] or counts['contradictions']:
        raise AssertionError(counts)
    return counts


class QuorumTests(unittest.TestCase):
    def test_strict_boundary(self):
        r = compare((1,1,1), cert((0,1)), cert((0,2), 'b'), (0,))
        self.assertEqual((r['left'], r['right'], r['overlap']), (2,2,1))
        self.assertFalse(r['strictQuorums'])
        self.assertTrue(r['withinFaultBudget'] and r['noHonestOverlap'])

    def test_excess_fault_weight(self):
        r = compare((2,1,1), cert((0,1)), cert((0,2), 'b'), (0,))
        self.assertTrue(r['strictQuorums'] and r['noHonestOverlap'])
        self.assertFalse(r['withinFaultBudget'])

    def test_honest_equivocation(self):
        r = compare((1,1,1,1), cert((0,1,2)), cert((1,2,3), 'b'), (1,))
        self.assertTrue(r['strictQuorums'] and r['withinFaultBudget'])
        self.assertFalse(r['noHonestOverlap'])
        self.assertEqual(r['honestOverlap'], 1)

    def test_empty_votes(self):
        r = compare((3,), cert(()), cert((), 'b'), ())
        self.assertFalse(r['strictQuorums'])
        self.assertEqual(r['overlap'], 0)

    def test_integer_precision_and_permutation(self):
        w = (2**80, 2**80, 1)
        a, b = cert((0,1,2)), cert((1,0), 'b')
        r = compare(w, a, b, (1,))
        self.assertEqual(r['overlap'], 2**81)
        self.assertEqual(r, compare(w, cert((2,1,0)), cert((0,1), 'b'), (1,)))

    def test_bad_weights(self):
        for w in ((), (0,), (-1,), (True,), (1.0,), [1]):
            with self.subTest(w=w), self.assertRaises(ValueError):
                compare(w, cert(()), cert((), 'b'), ())

    def test_bad_members(self):
        for v in ((0,0), (1,), (-1,), (True,), ('0',), [0]):
            with self.subTest(v=v):
                for a,b,f in ((v,(),()), ((),v,()), ((),(),v)):
                    with self.assertRaises(ValueError):
                        compare((1,), cert(a), cert(b,'b'), f)

    def test_scope_mismatch(self):
        for other in (cert((), 'b', 1), cert(()), cert((), '', 0), cert((), 'b', True), cert((), 'b', -1)):
            with self.subTest(other=other), self.assertRaises(ValueError):
                compare((1,), cert(()), other, ())


if __name__ == '__main__':
    suite = unittest.defaultTestLoader.loadTestsFromTestCase(QuorumTests)
    result = unittest.TextTestRunner(verbosity=2).run(suite)
    if not result.wasSuccessful():
        raise SystemExit(1)
    print(json.dumps({'scope': 'synthetic single-round fixed-committee model; unsigned research',
                      'unitTests': result.testsRun, **exhaustive(),
                      'validatorImplemented': False, 'networkConsensusVerified': False}, sort_keys=True))
