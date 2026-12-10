import unittest
from probe import candidate_graph, ROOT, DIRECT, REGISTRY

def lock():
    return {"version":4,"package":[
        {"name":ROOT[0],"version":ROOT[1],"dependencies":sorted(DIRECT)},
        *[{"name":n,"version":"2.2.1","source":REGISTRY,"checksum":"0"*64} for n in sorted(DIRECT)]
    ]}

class GraphTests(unittest.TestCase):
    def test_exact(self):
        p, paths = candidate_graph(lock())
        self.assertEqual(len(p), len(DIRECT))
        self.assertEqual(paths[("solana-cpi","2.2.1")], [ROOT,("solana-cpi","2.2.1")])
    def test_reject_version(self):
        l=lock()
        l["package"][1]["version"]="2.2.2"
        with self.assertRaises(ValueError): candidate_graph(l)
    def test_reject_source(self):
        l=lock()
        l["package"][1]["source"]="git+https://example.invalid"
        with self.assertRaises(ValueError): candidate_graph(l)
    def test_reject_unreachable(self):
        l=lock()
        l["package"].append({"name":"extra","version":"1.0.0","source":REGISTRY,"checksum":"0"*64})
        with self.assertRaises(ValueError): candidate_graph(l)
    def test_reject_umbrella(self):
        l=lock()
        l["package"].append({"name":"solana-program","version":"2.2.1","source":REGISTRY,"checksum":"0"*64})
        with self.assertRaises(ValueError): candidate_graph(l)

if __name__=="__main__":
    unittest.main()
