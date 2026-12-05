"""Build the compact, checksum-verified external expression panel from NCBI GEO."""
import argparse
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from lab_assay import reference
from lab_discovery import EXTERNAL, load_protocol
from lab_sources import fetch, load_study


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--cache", type=Path)
    options = parser.parse_args()
    def read(url, cap):
        path = options.cache / url.rsplit("/", 1)[-1] if options.cache else None
        return path.read_bytes() if path and path.is_file() else fetch(url, cap)
    p = load_protocol()
    data = load_study(p["frozen_replication_series"], {r["gene"] for r in reference()["observations"]}, p, read)
    EXTERNAL.write_text(json.dumps(data, ensure_ascii=False, sort_keys=True, separators=(",",":"))+"\n", encoding="utf-8")
