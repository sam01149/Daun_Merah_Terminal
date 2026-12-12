import sys
import tempfile
import unittest
from pathlib import Path
from zipfile import ZipFile

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from aatas_histdata_h1 import archive_hours


class ArchiveClock(unittest.TestCase):
    def bars(self, items):
        with tempfile.TemporaryDirectory() as temp:
            path = Path(temp) / "sample.zip"
            with ZipFile(path, "w") as archive:
                archive.writestr("sample.csv", "".join(
                    f"{stamp};{v};{v + 1};{v - 1};{v};0\n" for stamp, v in items))
            return [(t.isoformat(), bar) for t, bar in archive_hours(path)]

    def test_clock_transitions(self):
        items = [("20180319 080000", 2), ("20200316 070000", 3),
                 ("20200406 080000", 4), ("20201102 080000", 5)]
        self.assertEqual([dt[11:13] for dt, _ in self.bars(items)], ["12", "12", "12", "13"])

    def test_replayed_october_block_preserves_previous_hour(self):
        block = [("20201025 190000", 4), ("20201025 195900", 5)]
        self.assertEqual(self.bars([("20201025 180000", 3)] + block + block), [
            ("2020-10-25T23:00:00+00:00", (3, 4, 2, 3)),
            ("2020-10-26T00:00:00+00:00", (4, 6, 3, 5))])

    def test_invalid_quote_and_unverified_year(self):
        for item in [("20230105 120000", 1), ("20130105 120000", 2)]:
            with self.assertRaises(ValueError):
                self.bars([item])


if __name__ == "__main__":
    unittest.main()
