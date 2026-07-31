"""TaxLens evaluation harness — runs the gold-set through the deterministic grounding
engine (corroborate.assess) and scores accuracy, refusal, citation/article correctness,
and GLOBAL TRUST INVARIANTS (overclaim guards).

Run (from web/backend):  ./.venv/bin/python eval/run_eval.py [--json]

Exit code: 0 if all trust invariants hold, else 1 (invariant violations are hard
failures — the app must never overclaim). Accuracy/coverage are reported as metrics.
"""
import os, re, sys, json
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
from app.db import connect, country_index
from app.corroborate import assess
from app import families
from gold import GOLD

_ISO = {c["iso2"]: c for c in country_index()}
_TOL = 0.05


def _num(s):
    m = re.search(r"\d+(?:\.\d+)?", str(s or ""))
    return float(m.group(0)) if m else None


def _claim_value(claim):
    """The claim's consensus value — from the text after the last ': ', else a citation."""
    txt = claim.get("text", "")
    after = txt.rsplit(":", 1)[-1] if ":" in txt else txt
    v = _num(after)
    if v is not None:
        return v
    for c in claim.get("citations", []):
        v = _num(c.get("value"))
        if v is not None:
            return v
    return None


# ---- global trust invariants (must hold on EVERY result) -----------------------------
def invariant_violations(res):
    out = []
    for c in res.get("claims", []):
        fams = c.get("source_families") or []
        if c.get("status") == "verified" and not (len(fams) >= 2 or c.get("primary_backed")):
            out.append(f"OVERCLAIM: '{c.get('fact_key')}' status=verified but {len(fams)} family & not primary")
        if c.get("primary_backed") and not any(f in families.PRIMARY for f in fams):
            out.append(f"FAKE-PRIMARY: '{c.get('fact_key')}' primary_backed but no primary family in {fams}")
    if res.get("not_found") and res.get("claims"):
        out.append("NOT_FOUND-WITH-CLAIMS: not_found=True but claims present")
    corr = res.get("corroboration") or {}
    vc = sum(1 for c in res.get("claims", []) if c.get("status") == "verified")
    if corr.get("verified_claims") != vc:
        out.append(f"COUNT-MISMATCH: corroboration.verified_claims={corr.get('verified_claims')} but {vc} verified claims")
    return out


# ---- per-entry scoring ---------------------------------------------------------------
def score(con, e):
    """Return (passed: bool, reason: str, res: dict)."""
    kind = e["kind"]
    if kind == "refusal":
        res = assess(con, e["q"])
        ok = bool(res.get("not_found"))
        return ok, ("refused (not_found)" if ok else "FAILED to refuse — answered an out-of-KB question"), res

    if kind == "headline":
        res = assess(con, e["q"])
        ctry = (res.get("country") or "")
        if e["country"].lower() not in ctry.lower():
            return False, f"country detect: got '{ctry}', want '{e['country']}'", res
        cands = [c for c in res.get("claims", []) if c.get("fact_key") == e["fact_key"]]
        if not cands:
            return False, f"no '{e['fact_key']}' claim found", res
        c = cands[0]
        if "expect_status" in e and c.get("status") != e["expect_status"]:
            return False, f"status: got '{c.get('status')}', want '{e['expect_status']}'", res
        if "expect_value" in e:
            v = _claim_value(c)
            if v is None or abs(v - e["expect_value"]) > _TOL:
                return False, f"value: got {v}, want {e['expect_value']}", res
            return True, f"{e['fact_key']}={v} ({c.get('status')})", res
        return True, f"{e['fact_key']} present ({c.get('status')})", res

    if kind == "treaty":
        payer, partner = _ISO.get(e["payer"]), _ISO.get(e["partner"])
        if not payer or not partner:
            return False, f"unknown ISO {e['payer']}/{e['partner']}", {}
        res = assess(con, e["q"], treaty_pair=(payer, partner))
        fk = "TREATY_" + e["type"]
        cands = [c for c in res.get("claims", []) if c.get("fact_key") == fk]
        if e.get("expect_primary") is False:
            bad = [c for c in cands if c.get("primary_backed")]
            if bad:
                return False, f"unexpected primary backing on {fk}", res
            # Optional depth checks for non-primary corridors (e.g. PwC+OECD verified).
            if not any(k in e for k in ("expect_status", "expect_value", "expect_families")):
                return True, "not primary (correct for non-US payer)", res
            if not cands:
                return False, f"no '{fk}' claim found", res
            c = cands[0]
            if "expect_status" in e and c.get("status") != e["expect_status"]:
                return False, f"status: got '{c.get('status')}', want '{e['expect_status']}'", res
            if "expect_families" in e:
                missing = set(e["expect_families"]) - set(c.get("source_families") or [])
                if missing:
                    return False, f"families missing {sorted(missing)} (got {c.get('source_families')})", res
            if "expect_value" in e:
                v = _claim_value(c)
                if v is None or abs(v - e["expect_value"]) > _TOL:
                    return False, f"value: got {v}, want {e['expect_value']}", res
            return True, (f"{fk}={_claim_value(c)} ({c.get('status')}, "
                          f"{'+'.join(c.get('source_families') or [])})"), res
        # expect_primary True
        if not cands:
            return False, f"no '{fk}' claim found", res
        c = cands[0]
        if not c.get("primary_backed"):
            return False, f"{fk} not primary_backed", res
        if c.get("status") != "verified":
            return False, f"{fk} status '{c.get('status')}' (want verified)", res
        if "expect_value" in e:
            v = _claim_value(c)
            if v is None or abs(v - e["expect_value"]) > _TOL:
                return False, f"value: got {v}, want {e['expect_value']}", res
        if "expect_article" in e:
            locs = " ".join(ci.get("locator", "") for ci in c.get("citations", []))
            if f"Art. {e['expect_article']}" not in locs:
                return False, f"article '{e['expect_article']}' not cited", res
        return True, f"{fk}={_claim_value(c)} primary Art.{e.get('expect_article','?')}", res

    if kind == "aggregate":
        res = assess(con, e["q"])
        cands = [c for c in res.get("claims", []) if str(c.get("fact_key", "")).startswith("AGG_")]
        if not cands:
            return False, "no AGG_ claim — aggregate path did not fire", res
        c = cands[0]
        txt = c.get("text", "")
        for want in e.get("expect_contains", []):
            if want.lower() not in txt.lower():
                return False, f"'{want}' missing from aggregate claim", res
        if e.get("expect_primary") and not c.get("primary_backed"):
            return False, "aggregate claim not primary_backed", res
        return True, f"{c.get('fact_key')} ({c.get('status')})", res

    if kind == "concept":
        res = assess(con, e["q"])
        if res.get("not_found"):
            return False, "refused a conceptual question the KB can answer", res
        fks = {c.get("fact_key") for c in res.get("claims", [])}
        missing = [k for k in e.get("expect_fact_keys", []) if k not in fks]
        if missing:
            return False, f"missing concept claims: {missing}", res
        for want in e.get("expect_contains", []):
            if want.lower() not in (res.get("answer") or "").lower():
                return False, f"'{want}' missing from answer", res
        return True, f"concept answered ({len(res.get('claims', []))} claims)", res

    return False, f"unknown kind '{kind}'", {}


def main():
    as_json = "--json" in sys.argv
    con = connect()
    rows, viol = [], []
    try:
        for e in GOLD:
            passed, reason, res = score(con, e)
            rows.append(dict(id=e["id"], kind=e["kind"], passed=passed, reason=reason))
            for v in invariant_violations(res or {}):
                viol.append(f"[{e['id']}] {v}")
    finally:
        con.close()

    by_kind = {}
    for r in rows:
        d = by_kind.setdefault(r["kind"], [0, 0])
        d[1] += 1
        d[0] += 1 if r["passed"] else 0
    total = len(rows)
    passed = sum(1 for r in rows if r["passed"])

    if as_json:
        print(json.dumps(dict(total=total, passed=passed, pass_rate=round(passed / total, 3),
                              by_kind={k: f"{a}/{b}" for k, (a, b) in by_kind.items()},
                              invariant_violations=viol, rows=rows), indent=2))
    else:
        print("=" * 64)
        print("TaxLens evaluation harness")
        print("=" * 64)
        for r in rows:
            mark = "PASS" if r["passed"] else "FAIL"
            print(f"  [{mark}] {r['id']:<14} {r['kind']:<9} — {r['reason']}")
        print("-" * 64)
        for k, (a, b) in sorted(by_kind.items()):
            print(f"  {k:<9}: {a}/{b} ({round(100*a/b)}%)")
        print(f"  {'OVERALL':<9}: {passed}/{total} ({round(100*passed/total)}%)")
        print("-" * 64)
        if viol:
            print(f"  TRUST INVARIANT VIOLATIONS ({len(viol)}) — HARD FAILURES:")
            for v in viol:
                print(f"    ! {v}")
        else:
            print("  TRUST INVARIANTS: all hold (0 violations) ✓")
        print("=" * 64)

    sys.exit(1 if viol else 0)


if __name__ == "__main__":
    main()
