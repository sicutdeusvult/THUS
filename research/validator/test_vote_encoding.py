"""Independent fixed vector, bounded injectivity and negative parser tests."""
import itertools
import json
import struct
import unittest
from admission import Context, Vote
from vote_encoding import DOMAIN, encode_vote, decode_vote

class EncodingTests(unittest.TestCase):
    def test_fixed_vector(self):
        v = Vote(Context(5, 9, (2, 1, 1)), 1, "A")
        expected = b"THUS/validator/research/vote/v1\0" + struct.pack(">8Q", 5, 9, 3, 2, 1, 1, 1, 1) + b"A"
        self.assertEqual(encode_vote(v), expected)
        self.assertEqual(decode_vote(expected), v)

    def test_all_truncations_and_suffix(self):
        data = encode_vote(Vote(Context(5, 9, (2, 1)), 0, "A"))
        for n in range(len(data)):
            with self.assertRaises(ValueError):
                decode_vote(data[:n])
        for bad in (data+b"\0", b"X"+data[1:], data[:-1]+b"\xff", bytearray(data)):
            with self.assertRaises(ValueError):
                decode_vote(bad)

    def test_invalid_inputs(self):
        for v in (Vote(Context(True, 9, (1,)), 0, "A"),
                  Vote(Context(2**64, 9, (1,)), 0, "A"),
                  Vote(Context(5, 9, (2**64,)), 0, "A"),
                  Vote(Context(5, 9, (0,)), 0, "A"),
                  Vote(Context(5, 9, (1,)*1025), 0, "A"),
                  Vote(Context(5, 9, (1,)), True, "A"),
                  Vote(Context(5, 9, (1,)), 1, "A"),
                  Vote(Context(5, 9, (1,)), 0, ""),
                  Vote(Context(5, 9, (1,)), 0, "\ud800"),
                  Vote(Context(5, 9, (1,)), 0, "a"*4097)):
            with self.assertRaises(ValueError):
                encode_vote(v)

    def test_invalid_wire_fields(self):
        prefix = DOMAIN + struct.pack(">2Q", 5, 9)
        for data in (prefix+struct.pack(">Q", 0), prefix+struct.pack(">Q", 1025),
                     prefix+struct.pack(">4Q", 1, 0, 0, 1)+b"A",
                     prefix+struct.pack(">4Q", 1, 1, 1, 1)+b"A"):
            with self.assertRaises(ValueError):
                decode_vote(data)

    def test_bounds_and_unicode(self):
        v = Vote(Context(2**64-1, 2**64-1, (2**64-1,)), 0, "é"*2048)
        self.assertEqual(decode_vote(encode_vote(v)), v)
        self.assertNotEqual(encode_vote(Vote(v.context, 0, "é")),
                            encode_vote(Vote(v.context, 0, "e\u0301")))

def bounded():
    seen = set()
    for epoch, round_id, count in itertools.product(range(2), range(2), range(1,4)):
        for weights in itertools.product(range(1,4), repeat=count):
            for voter, candidate in itertools.product(range(count), ("A", "B", "A\0B", "é", "e\u0301")):
                v = Vote(Context(epoch, round_id, weights), voter, candidate)
                data = encode_vote(v)
                if data in seen or decode_vote(data) != v:
                    raise AssertionError("bounded encoding collision or roundtrip failure")
                seen.add(data)
    if len(seen) != 2040:
        raise AssertionError("incomplete bounded coverage")
    return len(seen)

if __name__ == "__main__":
    result = unittest.TextTestRunner().run(unittest.defaultTestLoader.loadTestsFromTestCase(EncodingTests))
    if not result.wasSuccessful():
        raise SystemExit(1)
    print(json.dumps({"unitTests": result.testsRun, "distinctRoundtrips": bounded(),
                      "cryptographicAuthenticationVerified": False,
                      "networkConsensusVerified": False}, sort_keys=True))
