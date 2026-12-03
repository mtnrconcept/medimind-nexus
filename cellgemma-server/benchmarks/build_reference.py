"""Rebuild the fixed A549 assay panel from public, non-patient data."""
import csv
import gzip
import hashlib
import io
import json
import re
import statistics
import sys
import urllib.request
from collections import defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent
REVISION = "6212145e0131d3744171739ea5232afc6aaa7c76"
BASE = f"https://huggingface.co/google/cellgemma-e4b/resolve/{REVISION}"
GEO = "https://www.ncbi.nlm.nih.gov/geo/query/acc.cgi?acc="
SAMPLES = {"vehicle": ("GSM3238768", 0, 24), "low": ("GSM3238771", 1000, 24), "high": ("GSM3238774", 5000, 24),
           "vehicle_6h": ("GSM3238770", 0, 6), "low_6h": ("GSM3238773", 1000, 6), "high_6h": ("GSM3238776", 5000, 6)}


def table(text, kind):
    lines = text.split(f"!{kind}_table_begin", 1)[1].split(f"!{kind}_table_end", 1)[0].strip()
    return list(csv.DictReader(io.StringIO(lines), delimiter="\t"))


def build(cache):
    def read(name, url):
        path = cache / name
        if not path.exists():
            with urllib.request.urlopen(url, timeout=90) as response:
                data = response.read()
            path.write_bytes(data)
        return path.read_bytes()

    control_bytes = read("controls.json", BASE + "/controls_sample.json")
    controls = json.loads(control_bytes)["tahoe"]
    assert controls["cell_line_id"] == "CVCL_0023" and controls["cell_line"] == "A549"
    means = [statistics.mean(col) for col in zip(*(c["expression"] for c in controls["cells"]))]
    gpl = read("GPL571.annot.gz", "https://ftp.ncbi.nlm.nih.gov/geo/platforms/GPLnnn/GPL571/annot/GPL571.annot.gz")
    probes = defaultdict(list)
    for row in table(gzip.decompress(gpl).decode(), "platform"):
        gene = row["Gene symbol"].strip()
        if re.fullmatch(r"[A-Z][A-Z0-9.-]*", gene):
            probes[gene].append(row["ID"])
    # Choose the panel from untreated controls and the platform map, before reading outcomes.
    panel = [g for _, g in sorted(zip(means, controls["genes"]), key=lambda x: (-x[0], x[1])) if g in probes][:128]
    assert len(set(panel)) == 128
    values, sources = {}, {}
    for condition, (accession, nm, hours) in SAMPLES.items():
        raw = read(accession + ".txt", GEO + accession + "&targ=self&form=text&view=full").decode()
        assert f"!Sample_title = A549_vorinostat_{nm}nM_{hours}h" in raw and "!Sample_platform_id = GPL571" in raw
        rows = table(raw, "sample")
        values[condition] = {r["ID_REF"]: float(r["VALUE"]) for r in rows}
        sources[condition] = {"accession": accession, "url": GEO + accession, "concentration_um": nm / 1000, "hours": hours,
                              "table_sha256": hashlib.sha256(json.dumps(rows, separators=(",", ":")).encode()).hexdigest()}
    reference = {
        "id": "geo-gse116451-a549-v1", "series": "GSE116451", "url": GEO + "GSE116451",
        "cell_line": "A549", "cell_line_id": "CVCL_0023", "exposure_hours": 24, "platform": "GPL571",
        "assay": "Bulk microarray, RMA normalized signal", "model_revision": REVISION,
        "control_file_sha256": hashlib.sha256(control_bytes).hexdigest(), "samples": sources,
        "drug": {"type": "small_molecule", "target": "Vorinostat", "smiles": "C1=CC=C(C=C1)NC(=O)CCCCCCC(=O)NO",
                 "pubchem_cid": 5311, "source_url": "https://pubchem.ncbi.nlm.nih.gov/compound/5311"},
        "selection": "128 most expressed genes across 100 untreated A549 Tahoe controls with an unambiguous GPL571 probe-to-gene mapping. Median across probes for each sample.",
        "limits": ["One bulk sample per condition; no biological confidence intervals.", "Exposure time is not an input to CellGemma.", "Independence from the model training corpus is unverified."],
        "observations": [
            {"gene": gene, **{k: statistics.median(v[p] for p in probes[gene]) for k, v in values.items()}}
            for gene in panel],
    }
    (ROOT / "a549-vorinostat.json").write_text(json.dumps(reference, ensure_ascii=True, indent=2, allow_nan=False) + "\n")


if __name__ == "__main__":
    cache_dir = Path(sys.argv[1])
    cache_dir.mkdir(parents=True, exist_ok=True)
    build(cache_dir)
