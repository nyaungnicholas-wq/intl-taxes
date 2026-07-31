"""Extended evaluation — runs the agent-generated gold_extra.json (170 KB-grounded
cases) through the SAME scorer as run_eval.py (imported, not reimplemented). This is
a NEW file; it does not modify the base harness. A "FAIL" here is a lead to chase:
either a real KB/engine issue OR a bad expectation authored for a case.

Run (from web/backend):  ./.venv/bin/python eval/run_eval_extra.py [--fails]
"""
import os, sys, json

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))  # web/backend → app.*
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))                    # eval/ → run_eval, gold
from app.db import connect
from run_eval import score, invariant_violations   # reuse the exact base scorer

HERE = os.path.dirname(os.path.abspath(__file__))
CASES = json.load(open(os.path.join(HERE, "gold_extra.json")))


def main():
    con = connect()
    rows, viol = [], []
    try:
        for e in CASES:
            try:
                passed, reason, res = score(con, e)
            except Exception as ex:  # a malformed case shouldn't abort the run
                passed, reason, res = False, f"error: {ex}", {}
            rows.append(dict(id=e.get("id"), kind=e.get("kind"), passed=passed, reason=reason))
            for v in invariant_violations(res or {}):
                viol.append(f"[{e.get('id')}] {v}")
    finally:
        con.close()

    by_kind = {}
    for r in rows:
        d = by_kind.setdefault(r["kind"], [0, 0]); d[1] += 1; d[0] += 1 if r["passed"] else 0
    total = len(rows); passed = sum(1 for r in rows if r["passed"])

    print("=" * 64)
    print(f"TaxLens extended eval — {total} cases")
    print("=" * 64)
    for k, (a, b) in sorted(by_kind.items()):
        print(f"  {k:<9}: {a}/{b} ({round(100 * a / b)}%)")
    print(f"  {'OVERALL':<9}: {passed}/{total} ({round(100 * passed / total)}%)")
    print(f"  trust-invariant violations: {len(viol)}"
          + ("  ✓" if not viol else "  ← HARD failures"))
    print("-" * 64)
    print("FAILURES (chase each — bad expectation vs real issue):")
    for r in rows:
        if not r["passed"]:
            print(f"  {r['id']:<24} {r['kind']:<9} {r['reason']}")
    for v in viol:
        print(f"  ! INVARIANT {v}")
    print("=" * 64)


if __name__ == "__main__":
    main()
