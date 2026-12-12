"""Build the AATAS H1 snapshot from the archived 2014–2026 M1 bid files.

Run from the repository root with Python 3.10+, pandas and IANA time zone data.
The clock rules describe this snapshot only. Other exports need a fresh audit.
"""
import csv
import gzip
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from tempfile import NamedTemporaryFile
from zipfile import ZipFile
from zoneinfo import ZoneInfo

import pandas as pd

NY = ZoneInfo("America/New_York")
LONDON = ZoneInfo("Europe/London")
UTC = timezone.utc
HOUR = timedelta(hours=1)
VERSION = "aligned-v1"
ROOT = Path(".cache/quiet-anchor")
LAST = date(2026, 11, 6)


def archive_hours(path):
    with ZipFile(path) as data:
        name, = [n for n in data.namelist() if n.lower().endswith(".csv")]
        with data.open(name) as source:
            frame = pd.read_csv(source, sep=";", header=None, usecols=range(5),
                                names=["stamp", "open", "high", "low", "close"])
    if frame.empty or frame.isna().any().any():
        raise ValueError(f"Missing M1 data in {path}")
    if not ((frame.low > 0) & (frame.low <= frame.open) & (frame.low <= frame.close)
            & (frame.high >= frame.open) & (frame.high >= frame.close)).all():
        raise ValueError(f"Invalid M1 price in {path}")
    # Repeated October blocks in this archive replay the same minute stamps.
    # Never shift them onto the preceding real hour. Keep the first observation.
    if not frame.stamp.is_monotonic_increasing:
        frame = frame.sort_values("stamp", kind="stable")
    frame = frame.drop_duplicates("stamp")
    bars = frame.groupby(frame.stamp.str.slice(0, 11), sort=False).agg(
        {"open": "first", "high": "max", "low": "min", "close": "last"})
    idx = pd.to_datetime(bars.index.get_level_values(0), format="%Y%m%d %H")
    if idx.year.min() < 2014 or idx.year.max() > 2026:
        raise ValueError(f"Unaudited archive year in {path}")
    utc = idx.tz_localize(NY).tz_convert("UTC")
    noon = utc.normalize() + pd.Timedelta(hours=12)
    def offset(zone):
        return noon.tz_convert(zone).tz_localize(None) - noon.tz_localize(None)
    adjustment = offset(NY) + pd.Timedelta(hours=5) - offset(LONDON)
    utc = utc + adjustment.where(idx.year >= 2019, pd.Timedelta(0))
    bars.index = utc
    for row in bars.sort_index().itertuples(name=None):
        yield row[0].to_pydatetime(), row[1:]


def build(pair):
    start = datetime(2014, 1, 1, tzinfo=UTC)
    end = datetime(2026, 11, 6, 17, tzinfo=NY).astimezone(UTC)
    folder = ROOT / "h1" / VERSION
    folder.mkdir(parents=True, exist_ok=True)
    target = folder / f"{pair}-20140101-20261106.csv.gz"
    previous = None
    count = 0
    with NamedTemporaryFile(dir=folder, delete=False) as tmp:
        partial = Path(tmp.name)
    try:
        with gzip.open(partial, "wt", newline="", compresslevel=2) as out:
            writer = csv.writer(out)
            for year in range(2014, LAST.year + 1):
                annual = ROOT / "histdata" / f"{pair}-{year}.zip"
                months = LAST.month if year == LAST.year else 12
                files = [annual] if annual.exists() else [
                    annual.with_name(f"{pair}-{year}{m:02}.zip") for m in range(1, months + 1)]
                for path in files:
                    for at, bar in archive_hours(path):
                        local = at.astimezone(NY)
                        if not start <= at < end or (local + 7 * HOUR).weekday() >= 5:
                            continue
                        if previous and at <= previous:
                            raise ValueError(f"Non-monotonic price in {path}: {at}")
                        writer.writerow((at.isoformat(), *bar))
                        previous = at
                        count += 1
        if not count or previous < end - 24 * HOUR:
            raise ValueError(f"Incomplete archive for {pair}")
        partial.replace(target)
    finally:
        partial.unlink(missing_ok=True)
    return pair, count


if __name__ == "__main__":
    from concurrent.futures import ProcessPoolExecutor
    pairs = sorted(p.name[:6] for p in (ROOT / "histdata").glob("??????-2014.zip"))
    if len(pairs) != 28:
        raise SystemExit("Expected the 28-pair archive in .cache/quiet-anchor/histdata")
    with ProcessPoolExecutor(4) as pool:
        for result in pool.map(build, pairs):
            print(*result, flush=True)
