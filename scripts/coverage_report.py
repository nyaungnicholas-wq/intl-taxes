#!/usr/bin/env python3
"""Coverage report — country × fact-key matrix (verified / single-source / missing).

Writes data/coverage-report.csv and data/coverage-report.md and prints a summary.
Same logic that powers the Dev-tool Coverage tab (app.qc.coverage_matrix).

Usage:  python scripts/coverage_report.py
"""
import csv
import os
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(ROOT, "web", "backend"))

from app import qc  # noqa: E402

_MARK = {"verified": "✓✓", "single": "✓", "missing": "·"}


def main():
    m = qc.coverage_matrix()
    fks = m["fact_keys"]
    out_dir = os.path.join(ROOT, "data")
    os.makedirs(out_dir, exist_ok=True)

    # CSV
    csv_path = os.path.join(out_dir, "coverage-report.csv")
    with open(csv_path, "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["iso", "country", "present", "verified", *fks])
        for r in m["countries"]:
            w.writerow([r["iso"], r["country"], r["present"], r["verified"],
                        *[r["cells"][fk]["status"] for fk in fks]])

    # Markdown
    md_path = os.path.join(out_dir, "coverage-report.md")
    s = m["summary"]
    lines = [
        "# TaxLens — Coverage matrix",
        "",
        f"- Jurisdictions: **{s['countries']}**, fact-types: **{s['fact_keys']}**",
        f"- Cells present: **{s['cells_present']}/{s['cells_total']}** ({s['pct_present']}%) · "
        f"verified (≥2 families): **{s['cells_verified']}** ({s['pct_verified']}%) · "
        f"missing: **{s['cells_missing']}**",
        "",
        "Legend: `✓✓` verified (≥2 families) · `✓` single source · `·` missing",
        "",
        "| Country | " + " | ".join(fks) + " |",
        "|" + "---|" * (len(fks) + 1),
    ]
    for r in m["countries"]:
        cells = " | ".join(_MARK[r["cells"][fk]["status"]] for fk in fks)
        lines.append(f"| {r['country']} | {cells} |")
    with open(md_path, "w") as f:
        f.write("\n".join(lines) + "\n")

    print(f"Coverage: {s['cells_present']}/{s['cells_total']} present "
          f"({s['pct_present']}%), {s['cells_verified']} verified ({s['pct_verified']}%).")
    print(f"Wrote {os.path.relpath(csv_path, ROOT)} and {os.path.relpath(md_path, ROOT)}")
    # Top gaps: countries with the fewest present facts
    worst = sorted(m["countries"], key=lambda r: r["present"])[:8]
    print("\nThinnest coverage:")
    for r in worst:
        print(f"  {r['iso']} {r['country']:24} present={r['present']}/{len(fks)} verified={r['verified']}")


if __name__ == "__main__":
    main()
