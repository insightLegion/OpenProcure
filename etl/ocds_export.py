"""Bulk OCDS export: op.tenders -> gzipped JSON Lines of OCDS 1.1 releases, one file per source and year, in the bucket.

  python etl/ocds_export.py                       # all sources -> bucket from-box/openprocure/ocds/ (about 1 h)
  python etl/ocds_export.py --source gepnic-sikkimtender --source state-tenders-cg   # a test on small sources
  python etl/ocds_export.py --links-only          # new download links (they expire after 7 days)

Each source is written to a scratch folder, uploaded with `mybucket sync`, then deleted: the box disk is small.
At the end: index.json (files, counts, sizes, sha256) in the bucket, and app/static/data/ocds-bulk.json (the index with
presigned download links) for the data page. One database connection, read-only, 2,000 rows a fetch."""
import argparse
import base64
import datetime as dt
import gzip
import hashlib
import json
import os
import pathlib
import shutil
import subprocess
import sys
import tempfile
import time

import psycopg

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent.parent))
from app.ocds import LICENCE_NOTE, OCID_PREFIX, release  # noqa: E402

ROOT = pathlib.Path(__file__).resolve().parent.parent
DEST = "openprocure/ocds"                       # mybucket puts it under from-box/
BUCKET_PREFIX = "from-box/" + DEST
LINKS = ROOT / "app" / "static" / "data" / "ocds-bulk.json"
EXPIRES = 7 * 24 * 3600                          # the longest a presigned S3 link can last
COLS = """source, tender_id, title, org, dept, ref_no, location, pincode, category, product, tender_type, stage,
  published, closing, opening, estimate, emd, award_value, awarded_on, bids, winner, url, scraped_at"""


def sh(*cmd: str) -> str:
    return subprocess.run(cmd, check=True, capture_output=True, text=True).stdout


def export_source(conn, source: str, out: pathlib.Path) -> list[dict]:
    """All rows of one source -> out/<source>/<source>-<year>.jsonl.gz (year of publication). Returns the file entries."""
    (out / source).mkdir(parents=True)
    files, counts = {}, {}
    try:
        with conn.cursor(name="ocds", row_factory=psycopg.rows.dict_row) as cur:
            cur.itersize = 2000
            cur.execute(f"SELECT {COLS} FROM op.tenders WHERE source = %s", (source,))
            for t in cur:
                year = str(t["published"].year) if t["published"] else "undated"
                if year not in files:
                    files[year] = gzip.open(out / source / f"{source}-{year}.jsonl.gz", "wt", encoding="utf-8")
                    counts[year] = 0
                files[year].write(json.dumps(release(t), ensure_ascii=False, separators=(",", ":")) + "\n")
                counts[year] += 1
    finally:
        for f in files.values():
            f.close()
        conn.rollback()   # ends the read-only transaction of the cursor
    entries = []
    for year in sorted(files):
        p = out / source / f"{source}-{year}.jsonl.gz"
        with open(p, "rb") as f:
            sha = hashlib.file_digest(f, "sha256").hexdigest()
        entries.append({"path": f"{source}/{p.name}", "source": source, "year": year, "releases": counts[year],
                        "bytes": p.stat().st_size, "sha256": sha})
    return entries


# boto3 of the system Python (python3-boto3 on the box) signs all links in one process; the venv does not need it.
PRESIGN = """import os, sys, boto3
s3 = boto3.client("s3", endpoint_url=os.environ["B2_ENDPOINT"], region_name=os.environ["B2_REGION"])
for key in sys.stdin.read().split():
    print(s3.generate_presigned_url("get_object", Params={"Bucket": os.environ["B2_BUCKET"], "Key": key}, ExpiresIn=%d))
""" % EXPIRES


def presign(keys: list[str]) -> list[str]:
    """Presigned GET links. The read key of ~/.config/s1d/b2.env signs them; a link opens only its one file."""
    env = dict(os.environ)
    for line in sh("mybucket", "env").splitlines():
        k, _, v = line.removeprefix("export ").partition("=")
        env[k] = v.strip("'\"")
    out = subprocess.run(["/usr/bin/python3", "-c", PRESIGN], input="\n".join(keys), check=True, capture_output=True,
                         text=True, env=env).stdout.split()
    assert len(out) == len(keys)
    return out


def write_links(index: dict) -> None:
    """index + a presigned link for each file -> app/static/data/ocds-bulk.json (git ignores app/static/data)."""
    expires = (dt.datetime.now(dt.timezone.utc) + dt.timedelta(seconds=EXPIRES)).isoformat(timespec="seconds")
    urls = presign([f"{BUCKET_PREFIX}/index.json"] + [f"{BUCKET_PREFIX}/{f['path']}" for f in index["files"]])
    links = dict(index, links_expire=expires, index_url=urls[0])
    links["files"] = [dict(f, url=u) for f, u in zip(index["files"], urls[1:])]
    LINKS.parent.mkdir(parents=True, exist_ok=True)
    LINKS.write_text(json.dumps(links, indent=1))
    print(f"links: {LINKS} (expire {expires})")


def write_page(links: dict, out: pathlib.Path) -> None:
    """app/static/data.html as one file (CSS, logos and the links inside) for pub.s1d.me, which has no API."""
    static = ROOT / "app" / "static"
    html = (static / "data.html").read_text()
    html = html.replace('<link rel="stylesheet" href="style.css">', f"<style>{(static / 'style.css').read_text()}</style>")
    for img in ("wordmark-96.png", "wordmark-dark-96.png", "favicon-32.png"):
        b64 = base64.b64encode((static / "brand" / img).read_bytes()).decode()
        html = html.replace(f'"brand/{img}"', f'"data:image/png;base64,{b64}"')
    html = html.replace('href="api/docs"', 'href="http://localhost:8000/api/docs"').replace('href="./"', 'href="http://localhost:8000/"')
    data = json.dumps(links).replace("</", "<\\/")   # cannot end the script element
    html = html.replace("<script>\nconst esc", f'<script type="application/json" id="bulk-data">{data}</script>\n<script>\nconst esc', 1)
    out.write_text(html)
    print(f"page: {out}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--source", action="append", help="only this source (can repeat)")
    ap.add_argument("--links-only", action="store_true", help="only new download links for the index in the bucket")
    ap.add_argument("--page", type=pathlib.Path, help="also write the data page as one file here, for pub.s1d.me")
    a = ap.parse_args()
    if a.links_only:
        with tempfile.TemporaryDirectory() as d:
            sh("mybucket", "get", f"{BUCKET_PREFIX}/index.json", f"{d}/index.json")
            write_links(json.loads(pathlib.Path(d, "index.json").read_text()))
        if a.page:
            write_page(json.loads(LINKS.read_text()), a.page)
        return

    dsn = os.environ.get("DATABASE_URL", "host=127.0.0.1 dbname=ws_trideep")
    # statement_timeout applies to each fetch of 2,000 rows, not to the whole source.
    conn = psycopg.connect(dsn, options="-c default_transaction_read_only=on -c statement_timeout=120000")
    sources = a.source or [r[0] for r in conn.execute("SELECT source FROM op.sources ORDER BY tenders")]
    conn.rollback()
    out = pathlib.Path(tempfile.mkdtemp(prefix="ocds-", dir=os.environ.get("OCDS_TMP", "/tmp")))
    started, entries = time.monotonic(), []
    try:
        for s in sources:
            t0 = time.monotonic()
            got = export_source(conn, s, out)
            sh("mybucket", "sync", str(out / s), f"{DEST}/{s}")
            shutil.rmtree(out / s)   # our own generated data, now in the bucket
            entries += got
            print(f"{s}: {sum(e['releases'] for e in got):,} releases, {len(got)} files, "
                  f"{sum(e['bytes'] for e in got) / 1e6:,.1f} MB, {time.monotonic() - t0:,.0f} s", flush=True)
        # shortcut: the index lists the sources of this run only; run all sources (the default) for the public index.
        index = {"generated_at": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
                 "format": "OCDS 1.1 releases, one JSON object per line, gzip", "ocid_prefix": OCID_PREFIX,
                 "ocid_prefix_note": "a placeholder: not registered with the Open Contracting Partnership yet",
                 "licence": LICENCE_NOTE, "publisher": "OpenProcure (S1D Labs)",
                 "releases": sum(e["releases"] for e in entries), "bytes": sum(e["bytes"] for e in entries),
                 "seconds": round(time.monotonic() - started), "files": entries}
        (out / "index.json").write_text(json.dumps(index, indent=1))
        sh("mybucket", "put", str(out / "index.json"), f"{DEST}/index.json")
        print(f"done: {index['releases']:,} releases, {len(entries)} files, {index['bytes'] / 1e9:.2f} GB, "
              f"{index['seconds']:,} s", flush=True)
        write_links(index)
        if a.page:
            write_page(json.loads(LINKS.read_text()), a.page)
    finally:
        shutil.rmtree(out, ignore_errors=True)
        conn.close()


if __name__ == "__main__":
    main()
