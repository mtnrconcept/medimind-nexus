"""Bounded readers for public human expression studies. Only fixed public origins are contacted."""
import csv
import gzip
import hashlib
import io
import json
import math
import re
import urllib.error
import urllib.parse
import urllib.request

GEO = "https://ftp.ncbi.nlm.nih.gov/geo/series/"
EUTILS = "https://eutils.ncbi.nlm.nih.gov/entrez/eutils/"
GEO_QUERY = ('A549 AND (vorinostat OR SAHA OR "suberoylanilide hydroxamic acid") AND gse[ETYP] '
             'AND Homo sapiens[ORGN] AND "expression profiling by high throughput sequencing"[DataSet Type]')


class Incompatible(ValueError):
    """This public series cannot be interpreted using the frozen contract."""


class FixedOrigin(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if urllib.parse.urlsplit(newurl)[:2] != urllib.parse.urlsplit(req.full_url)[:2]:
            raise ValueError("unexpected_redirect")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def fetch(url, limit):
    req = urllib.request.Request(url, headers={"User-Agent": "Medicore-Research/1.0"})
    with urllib.request.build_opener(FixedOrigin()).open(req, timeout=10) as response:
        data = response.read(limit + 1)
    if len(data) > limit:
        raise Incompatible("size_limit")
    return data


def unpack(raw, cap):
    with gzip.GzipFile(fileobj=io.BytesIO(raw)) as source:
        data = source.read(cap + 1)
    if len(data) > cap:
        raise Incompatible("size_limit")
    return data.decode("utf-8-sig")


def study_base(series):
    if not re.fullmatch(r"GSE[1-9][0-9]{3,8}", series):
        raise Incompatible("invalid_accession")
    return GEO + series[:-3] + "nnn/" + series + "/"


def matrix_info(raw, series, min_reps):
    rows = {}
    for row in csv.reader(io.StringIO(unpack(raw, 3_000_000)), delimiter="\t"):
        if row and row[0].startswith("!"):
            rows.setdefault(row[0], []).append(row[1:])
    def first(key):
        return (rows.get(key) or [[]])[0]
    ids = first("!Sample_geo_accession")
    titles = first("!Sample_title")
    organisms = first("!Sample_organism_ch1")
    lab = first("!Series_contact_institute")
    pmid = first("!Series_pubmed_id")
    if not (ids and len(ids) == len(set(ids)) == len(titles) == len(organisms) and len(ids) <= 96
            and all(re.fullmatch(r"GSM[0-9]+", i) for i in ids) and set(organisms) == {"Homo sapiens"}
            and lab and lab[0].strip() and pmid and re.fullmatch(r"[0-9]+", pmid[0])):
        raise Incompatible("missing_provenance")
    if pmid[0] == "30355619" or lab[0].casefold().strip() == "national cancer institute":
        raise Incompatible("discovery_source_overlap")
    chars = rows.get("!Sample_characteristics_ch1", [])
    if not any(len(r) == len(ids) and all(v.strip().lower() == "cell line: a549" for v in r) for r in chars):
        raise Incompatible("cell_line_not_matched")
    metadata = " ".join(e for key in ("!Series_title","!Series_summary","!Series_overall_design") for row in rows.get(key, []) for e in row)
    if re.search(r"\b(infect\w*|viral|virus\w*|transfect\w*|xenograft\w*)\b", metadata, re.I):
        raise Incompatible("different_design")
    treatments = next((r for r in chars if len(r) == len(ids) and all(v.lower().startswith("treatment:") for v in r)), None)
    if not treatments:
        raise Incompatible("unresolved_treatment")
    doses, groups = set(), {}
    for sample, title, field in zip(ids, titles, treatments):
        timing = re.fullmatch(r"(24|48)\s*(?:hr|h)\s+(Control|(?:SAHA|vorinostat) Treated)\s+RNA-seq\s+Bio rep\s+(\d+)", title, re.I)
        if not timing:
            raise Incompatible("unresolved_groups")
        hours, arm, replicate = timing.groups()
        arm = "control" if arm.lower() == "control" else "treated"
        value = field.split(":", 1)[1].strip().lower().replace("μ", "µ")
        if arm == "control" and value not in ("untreated", "vehicle", "dmso", "mock-treated"):
            raise Incompatible("unresolved_control")
        if arm == "treated":
            match = re.fullmatch(r"(?:treated with )?(1|5|10)(?:\.0)?\s*[µu]m (?:saha|vorinostat)", value)
            if not match:
                raise Incompatible("unresolved_dose")
            doses.add(int(match[1]))
        group = groups.setdefault(hours, {}).setdefault(arm, {})
        if replicate in group:
            raise Incompatible("duplicate_replicate")
        group[replicate] = sample
    if len(doses) != 1 or "24" not in groups or any(min(len(g.get(k,{})) for k in ("control","treated")) < min_reps for g in groups.values()):
        raise Incompatible("insufficient_groups")
    biosamples = sorted(set(re.findall(r"\bSAM[END][A-Z]?\d+\b", " ".join(v for r in rows.get("!Sample_relation", []) for v in r))))
    if len(biosamples) != len(ids):
        raise Incompatible("unresolved_biosamples")
    return {"series":series, "pmid":pmid[0], "lab":lab[0].strip(), "dose_um":doses.pop(), "samples":ids,
            "biosamples":biosamples, "groups":groups, "matrix_sha256":hashlib.sha256(raw).hexdigest(),
            "url":"https://www.ncbi.nlm.nih.gov/geo/query/acc.cgi?acc="+series}


def contrast(raw, genes):
    reader = csv.DictReader(io.StringIO(unpack(raw, 35_000_000)))
    if not {"Row.names","log2FoldChange","padj","pvalue"} <= set(reader.fieldnames or ()):
        raise Incompatible("unrecognized_contrast")
    out, duplicate = {}, set()
    for row in reader:
        gene = row["Row.names"]
        if gene not in genes:
            continue
        if gene in out:
            duplicate.add(gene)
            continue
        def number(key):
            val = row[key]
            if val in ("", "NA", "NaN", None):
                return None
            val = float(val)
            if not math.isfinite(val) or (key == "padj" and not 0 <= val <= 1):
                raise Incompatible("invalid_statistic")
            return val
        out[gene] = {"lfc":number("log2FoldChange"), "padj":number("padj")}
    for gene in duplicate:
        out.pop(gene)
    if not out:
        raise Incompatible("no_panel_overlap")
    return out


def load_study(series, genes, protocol, reader=fetch):
    base = study_base(series)
    def read(path, limit, pin=None):
        try:
            blob = reader(base+path, limit)
        except urllib.error.HTTPError as exc:
            if exc.code == 404:
                raise Incompatible("no_standard_contrast") from None
            raise
        if pin and hashlib.sha256(blob).hexdigest() != pin:
            raise Incompatible("source_revision_changed")
        return blob
    pinned = series == protocol["frozen_replication_series"]
    matrix = read("matrix/"+series+"_series_matrix.txt.gz", 800_000, protocol["matrix_sha256"] if pinned else None)
    study = matrix_info(matrix, series, protocol["min_biological_replicates_per_arm"])
    for h in sorted(study["groups"]):
        name = f"{series}_T{h}vsUTR{h}.DESEQ.norm.csv.gz"
        try:
            blob = read("suppl/"+name, 6_000_000, protocol[h+"h_contrast_sha256"] if pinned else None)
        except Incompatible as exc:
            if h == "48" and not pinned and str(exc) == "no_standard_contrast":
                continue
            raise
        study[h] = contrast(blob, genes)
        study[h+"h_file"] = {"url":base+"suppl/"+name, "sha256":hashlib.sha256(blob).hexdigest()}
    return study


def geo_search():
    params = urllib.parse.urlencode({"db":"gds","term":GEO_QUERY,"retmode":"json","retmax":30,"sort":"PDAT"})
    raw = json.loads(fetch(EUTILS+"esearch.fcgi?"+params, 90_000))["esearchresult"]
    if not isinstance(raw.get("idlist"), list) or not str(raw.get("count","")).isdigit():
        raise ValueError("invalid_geo_response")
    # Entrez GDS series UIDs use the 200000000 offset. All retrieved matrices are checked separately.
    ids = ["GSE"+str(int(n)-200000000) for n in raw["idlist"] if str(n).isdigit() and 200000000 < int(n) < 300000000]
    return {"query":GEO_QUERY, "count":int(raw["count"]), "series":ids}


def publications(gene=None):
    query = '(A549[Title/Abstract] AND (vorinostat[Title/Abstract] OR SAHA[Title/Abstract] OR "suberoylanilide hydroxamic acid"[Title/Abstract]))'
    if gene:
        if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9.-]{0,30}", gene):
            raise ValueError("invalid_symbol")
        query += ' AND "' + gene + '"[Title/Abstract]'
    params = urllib.parse.urlencode({"term":query,"db":"pubmed","retmode":"json","retmax":5})
    result = json.loads(fetch(EUTILS+"esearch.fcgi?"+params, 90_000))["esearchresult"]
    count = int(result["count"])
    ids = result["idlist"]
    if count < 0 or not isinstance(ids, list) or len(ids) != min(count,5) or not all(re.fullmatch(r"\d+",v) for v in ids):
        raise ValueError("invalid_literature_response")
    items = []
    if ids:
        params = urllib.parse.urlencode({"id":",".join(ids),"db":"pubmed","retmode":"json"})
        entries = json.loads(fetch(EUTILS+"esummary.fcgi?"+params, 150_000))["result"]
        items = [{"pmid":v, "title":str(entries[v]["title"])[:300]} for v in ids]
    return {"gene":gene, "query":query, "count":count, "items":items}
