import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "backend"))
from csv_profile import CSVProfileError, MAX_FILE_BYTES, profile_csv, profile_json, profile_file


class ProfileTests(unittest.TestCase):
    def test_v1_compatible_stats_and_quality(self):
        p = profile_csv(b"name,power,online\na,10,true\na,10,true\nb,30,false\nc,,\n")
        self.assertEqual((p["rows"], p["columns"], p["missing"], p["duplicate_rows"]), (4, 3, 2, 1))
        self.assertEqual(p["schema_version"], 2)
        self.assertEqual(p["column_profiles"][0]["distinct"], 3)
        numeric = p["column_profiles"][1]["numeric"]
        self.assertEqual((numeric["min"], numeric["max"], numeric["median"]), (10, 30, 10))
        self.assertAlmostEqual(numeric["mean"], 50/3)
        self.assertEqual(sum(b["count"] for b in numeric["histogram"]), 3)
        self.assertEqual(p["column_profiles"][2]["type"], "boolean")

    def test_empty_and_mixed(self):
        p = profile_csv(b"a,b,c\n1,,yes\ntext,,no\n")
        self.assertEqual([v["type"] for v in p["column_profiles"]], ["mixed", "empty", "text"])
        self.assertIsNone(p["column_profiles"][0]["numeric"])
        self.assertEqual(profile_csv(b"a,b\n")["rows"], 0)

    def test_outlier_and_constant(self):
        numeric = profile_csv(b"a\n1\n1\n1\n1\n100\n")["column_profiles"][0]["numeric"]
        self.assertEqual(numeric["outliers"], 1)
        self.assertEqual(numeric["q1"], 1)
        self.assertEqual(numeric["histogram"][-1]["count"], 1)
        self.assertEqual(profile_csv(b"a\n2\n2\n")["column_profiles"][0]["numeric"]["histogram"],
                         [{"lower": 2, "upper": 2, "count": 2}])

    def test_json_union_columns_and_nulls(self):
        p = profile_json(b'[{"a":10,"b":true},{"a":null,"c":"x"},{"a":10,"b":true}]')
        self.assertEqual(p["format"], "json")
        self.assertEqual((p["rows"],p["columns"],p["missing"],p["duplicate_rows"]), (3,3,4,1))
        self.assertEqual([c["name"] for c in p["column_profiles"]], ["a","b","c"])
        self.assertEqual(p["column_profiles"][1]["type"], "boolean")

    def test_invalid_inputs(self):
        for raw in (b"", b"\xff", b"x,x\n1,2", b"a,b\n1", b"a\n\x00", b'a\n"unfinished'):
            with self.subTest(raw=raw), self.assertRaises(CSVProfileError):
                profile_csv(raw)
        for raw in (b"{}", b"[]", b"[1]", b'[{"a":[1]}]', b'[{"a":1,"a":2}]', b'[{"a":NaN}]'):
            with self.subTest(raw=raw), self.assertRaises(CSVProfileError):
                profile_json(raw)
        with self.assertRaises(CSVProfileError):
            profile_file(b"x", "txt")

    def test_file_and_dataset_caps(self):
        with self.assertRaises(CSVProfileError):
            profile_csv(b"a" * (MAX_FILE_BYTES + 1))
        with self.assertRaises(CSVProfileError):
            profile_csv(b"a\n" + b"1\n"*100001)
        with self.assertRaises(CSVProfileError):
            profile_csv((",".join("x"+str(i) for i in range(100))+"\n"+(",".join(["a"]*100)+"\n")*5001).encode())

    def test_bounded_report_no_raw_text_values(self):
        p = profile_csv(b"x,y\nsecret-account-token,1\nsecond-private-value,2\n")
        encoded = json.dumps(p, allow_nan=False)
        self.assertNotIn("secret-account-token", encoded)
        self.assertNotIn("second-private-value", encoded)
        names = [f"column{i}" for i in range(100)]
        p = profile_csv((",".join(names)+"\n"+",".join(["1"]*100)+"\n"+",".join(["2"]*100)).encode())
        self.assertLess(len(json.dumps(p).encode()), 200_000)

    def test_extreme_finite_and_nonfinite_values(self):
        p = profile_csv(b"x\n1e100\n-1e100\n1e-100\n")
        json.dumps(p, allow_nan=False)
        self.assertEqual(p["column_profiles"][0]["numeric"]["max"], 1e100)
        self.assertEqual(profile_csv(b"x\nNaN\nInfinity\n")["column_profiles"][0]["type"], "text")

    def test_demo_profiles_match_sources(self):
        public = ROOT / "frontend" / "public"
        data = json.loads((public / "demo-reports.json").read_text())
        for item in data:
            source = public / item["filename"]
            profiler = profile_json if source.suffix == ".json" else profile_csv
            self.assertEqual(item["profile"], profiler(source.read_bytes()))
        self.assertEqual(data[0]["profile"]["duplicate_rows"], 1)
        self.assertEqual(data[1]["profile"]["duplicate_rows"], 0)
        self.assertEqual(data[2]["profile"]["format"], "json")
        self.assertEqual(data[2]["profile"]["duplicate_rows"], 1)


if __name__ == "__main__":
    unittest.main()
