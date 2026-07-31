#!/usr/bin/env python3
"""Fact double-check (QC) audit — the "no flaws" process.

Runs the two-tier check across every covered jurisdiction:
  • Deterministic: out-of-range values, cross-family disagreement, stale years.
  • LLM source-check ("second reader"): re-reads each cited source and confirms it
    actually supports the value (verdicts cached in fact_qc, used at answer time).

Writes data/qc-report.md and prints a summary.

Usage:
  python scripts/qc_audit.py                # deterministic + LLM (needs GEMINI key)
  python scripts/qc_audit.py --no-llm       # deterministic only (fast, free)
  python scripts/qc_audit.py --iso IE,DE    # limit to specific countries
"""
import argparse
import os
import sys

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
sys.path.insert(0, os.path.join(ROOT, "web", "backend"))

from app import qc  # noqa: E402


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--no-llm", action="store_true", help="skip the LLM source-check")
    ap.add_argument("--iso", default="", help="comma-separated ISO-2 filter, e.g. IE,DE")
    args = ap.parse_args()
    isos = {x.strip().upper() for x in args.iso.split(",") if x.strip()} or None

    print("Running QC audit" + (" (deterministic only)" if args.no_llm else " (deterministic + LLM)") + "…")
    rep = qc.run_audit(use_llm=not args.no_llm, isos=isos,
                       progress=lambda name: print(f"  checked {name}"))
    if rep.get("llm_note"):
        print(f"\n⚠ {rep['llm_note']}")

    det = rep["det_flags"]
    by_code = {}
    for f in det:
        by_code.setdefault(f["code"], []).append(f)

    out_dir = os.path.join(ROOT, "data")
    os.makedirs(out_dir, exist_ok=True)
    md_path = os.path.join(out_dir, "qc-report.md")
    lines = [
        "# TaxLens — Fact QC report",
        "",
        f"- Countries checked: **{rep['countries']}**, facts checked: **{rep['facts']}**",
        f"- Deterministic flags: **{len(det)}** "
        f"({', '.join(f'{k}={len(v)}' for k, v in sorted(by_code.items())) or 'none'})",
    ]
    if rep["use_llm"]:
        lines.append(f"- LLM source-checks: **{rep['llm_checked']}** "
                     f"(unsupported: **{rep['llm_unsupported']}**, unclear: {rep['llm_unclear']})")
    lines.append("")

    if det:
        lines += ["## Deterministic findings", "",
                  "| Country | Fact | Issue | Detail |", "|---|---|---|---|"]
        for f in sorted(det, key=lambda x: (x["severity"] != "error", x["country"])):
            lines.append(f"| {f['country']} | {f['fact_key']} | {f['code']} | {f['note']} |")
        lines.append("")

    if rep["use_llm"]:
        fnd = qc.findings()
        unsupported = [x for x in fnd["findings"] if x["status"] == "unsupported"]
        if unsupported:
            lines += ["## LLM source-check failures (cited source does not support value)", "",
                      "| Country | Fact | Family | Value | Why |", "|---|---|---|---|---|"]
            for x in unsupported:
                lines.append(f"| {x['iso']} | {x['fact_key']} | {x['family']} | {x['value']} | {x['note']} |")
            lines.append("")

    with open(md_path, "w") as f:
        f.write("\n".join(lines) + "\n")

    print(f"\nDeterministic flags: {len(det)} "
          f"({', '.join(f'{k}={len(v)}' for k, v in sorted(by_code.items())) or 'none'})")
    if rep["use_llm"]:
        print(f"LLM source-checks: {rep['llm_checked']} "
              f"(unsupported={rep['llm_unsupported']}, unclear={rep['llm_unclear']})")
    print(f"Wrote {os.path.relpath(md_path, ROOT)}")


if __name__ == "__main__":
    main()
