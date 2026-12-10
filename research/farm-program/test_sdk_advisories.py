import unittest
from sdk_advisories import queries, results, identities
from unittest.mock import patch

class AdvisoryTests(unittest.TestCase):
    def test_exact_queries(self):
        self.assertEqual(queries([("a","1.2.3")]), [
            {"package":{"ecosystem":"crates.io","name":"a"},"version":"1.2.3"}])
    def test_hits_and_empty(self):
        self.assertEqual(results([("a","1"),("b","2")], {"results":[
            {}, {"vulns":[{"id":"RUSTSEC-example"},{"id":"RUSTSEC-example"}]}]}),
            [{"name":"a","version":"1","advisoryIds":[]},
             {"name":"b","version":"2","advisoryIds":["RUSTSEC-example"]}])
    def test_incomplete(self):
        for response in ({}, {"results":[]}, {"results":[None]}, {"results":[{"error":"unavailable"}]}):
            with self.subTest(response=response), self.assertRaises(ValueError):
                results([("a","1")],response)
    def test_pagination_rejected(self):
        with self.assertRaises(ValueError):
            results([("a","1")], {"results":[{"next_page_token":"next"}]})
    def test_malformed_advisory(self):
        with self.assertRaises(ValueError):
            results([("a","1")], {"results":[{"vulns":[{}]}]})
    def test_inventory_binding(self):
        with patch("sdk_advisories.graph", return_value=[{"name":"a","version":"1","checksum":"x"}]):
            p={"name":"a","version":"1","archiveSha256":"x","yanked":False}
            self.assertEqual(identities({},{"packages":[p],"registryPackageCount":1}),[("a","1")])
            for bad in ([dict(p,archiveSha256="y")],[p,p],[dict(p,yanked=True)],[]):
                with self.assertRaises(ValueError):
                    identities({},{"packages":bad,"registryPackageCount":1})
if __name__ == "__main__":
    unittest.main()
