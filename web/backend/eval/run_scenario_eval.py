"""Scenario-reasoning eval — proves the multi-hop composition engine
(app/scenario.py) returns the CORRECT applicable rate, basis, primary-backing,
computed tax, cascade, and conduit-risk detection for hand-verifiable structures.

Run (from web/backend):  ./.venv/bin/python eval/run_scenario_eval.py
"""
import os, sys, json

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))  # web/backend
from app.db import connect
from app import scenario

HERE = os.path.dirname(os.path.abspath(__file__))
CASES = json.load(open(os.path.join(HERE, "scenario_gold.json")))
TOL = 0.5


def _close(a, b):
    if a is None or b is None:
        return a is None and b is None
    return abs(float(a) - float(b)) <= TOL


def check(con, case):
    res = scenario.compose(con, case["flows"])
    legs = res["legs"]
    exp = case.get("expect", [])
    if len(legs) != len(exp):
        return False, f"leg count {len(legs)} != {len(exp)}"
    for i, (leg, e) in enumerate(zip(legs, exp)):
        if not _close(leg.get("applicable_rate"), e.get("applicable")):
            return False, f"leg{i} rate: got {leg.get('applicable_rate')}, want {e.get('applicable')}"
        want_basis = e.get("basis")
        if want_basis and not (leg.get("basis", "").startswith(want_basis)):
            return False, f"leg{i} basis: got '{leg.get('basis')}', want '{want_basis}...'"
        if "primary" in e and bool(leg.get("primary_backed")) != bool(e["primary"]):
            return False, f"leg{i} primary: got {leg.get('primary_backed')}, want {e['primary']}"
        if "tax" in e and not _close(leg.get("tax"), e.get("tax")):
            return False, f"leg{i} tax: got {leg.get('tax')}, want {e['tax']}"
    if "expect_total_tax" in case and not _close(res.get("total_tax"), case["expect_total_tax"]):
        return False, f"total_tax: got {res.get('total_tax')}, want {case['expect_total_tax']}"
    if "expect_effective" in case and not _close(res.get("effective_rate"), case["expect_effective"]):
        return False, f"effective: got {res.get('effective_rate')}, want {case['expect_effective']}"
    if "expect_conduit" in case:
        has = any(r.get("kind") == "conduit" for r in res.get("risks", []))
        if has != bool(case["expect_conduit"]):
            return False, f"conduit flag: got {has}, want {case['expect_conduit']}"
    return True, "ok"


def main():
    con = connect()
    rows = []
    try:
        for c in CASES:
            try:
                ok, reason = check(con, c)
            except Exception as ex:
                ok, reason = False, f"error: {ex}"
            rows.append((c["id"], ok, reason))
    finally:
        con.close()
    passed = sum(1 for _, ok, _ in rows if ok)
    print("=" * 64)
    print(f"TaxLens SCENARIO-reasoning eval — {passed}/{len(rows)} "
          f"({round(100 * passed / len(rows))}%)")
    print("=" * 64)
    for cid, ok, reason in rows:
        print(f"  [{'PASS' if ok else 'FAIL'}] {cid:<22} {reason}")
    print("=" * 64)
    sys.exit(0 if passed == len(rows) else 1)


if __name__ == "__main__":
    main()
