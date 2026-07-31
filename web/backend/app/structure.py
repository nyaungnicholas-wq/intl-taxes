"""Holding-structure optimizer — grounded dividend-repatriation route ranking.

Given a parent, an operating subsidiary and a set of candidate holding-company
jurisdictions, compare the direct route Parent→Sub against every routed
structure Parent→Holdco→Sub by TOTAL dividend withholding leakage on the way
back up (Sub pays Holdco, Holdco pays Parent). Every rate is pulled from the KB
and cited; a hop with no rate in the sources is UNKNOWN — the route is marked
"incomplete" and ranked last, never patched with a guessed number.

Per-hop rate resolution (payer = the company PAYING the dividend):
  US-outbound corridor  ← primary.lookup_treaty (IRS Table 1, PRIMARY authority)
  anything else         ← payer's domestic WHT_dividends from tax_rates, latest
                          year (secondary summary; a treaty may reduce it —
                          flagged, never assumed)
  no rate in sources    ← UNKNOWN hop → route confidence "incomplete"

Sub-country CIT is returned as context only (profits are taxed there before any
dividend exists) — it is NOT double-counted into the repatriation leakage.

Route confidence: "high" (every hop primary-backed), "medium" (all hops known
but at least one is a domestic rate a treaty may reduce), "incomplete" (a hop
has no rate in the sources).
"""
from . import primary
from .db import connect, country_index
from .families import family_of

# Common holding jurisdictions used as the default candidate set (parent/sub
# are excluded per request). Coverage varies — missing KB data shows honestly.
DEFAULT_HOLDCOS = ["NL", "LU", "IE", "CH", "SG", "HK", "GB", "US"]
MAX_HOLDCOS = 12

DISCLAIMER = ("Indicative comparison of dividend withholding leakage from your knowledge base only — "
              "not tax advice. Treaty relief depends on ownership %, holding period, beneficial "
              "ownership, LOB/PPT and real substance; verify with local counsel before acting.")


def _num(v):
    if v is None:
        return None
    try:
        return float(str(v).strip().rstrip("%"))
    except Exception:
        return None


def _year_key(y):
    """Sortable key for tax_year strings ('2025', '2026', 'YA2026')."""
    digits = "".join(ch for ch in str(y or "") if ch.isdigit())
    return int(digits) if digits else 0


def _resolve(token):
    """Resolve an ISO2 / ISO3 / country-name token to its country_index() entry."""
    t = (token or "").strip()
    if not t:
        return None
    tu, tl = t.upper(), t.lower()
    for c in country_index():
        if tu == c["iso2"] or tu == c["iso3"] or tl == c["name"].lower():
            return c
    return None


def _dividend_wht(con, payer, recipient):
    """One hop's dividend WHT: (wht_pct|None, source, basis, extras).
    Primary (IRS Table 1) for US-outbound corridors; otherwise the payer's
    domestic statutory rate; otherwise honestly unknown."""
    prim = primary.lookup_treaty(con, payer["iso2"], recipient["iso2"], "dividends")
    if prim:
        rate = _num(prim.get("rate"))
        if rate is not None:
            extras = {"article": prim.get("article"), "condition": prim.get("condition"),
                      "official_url": prim.get("official_url")}
            return rate, "IRS Table 1, primary", "treaty (primary authority)", extras

    rows = con.execute(
        "SELECT rate_pct, tax_year, source_slug, note FROM tax_rates "
        "WHERE iso=? AND tax_type='WHT_dividends' AND rate_pct<>''",
        (payer["iso2"],)).fetchall()
    rows = sorted(rows, key=lambda r: _year_key(r["tax_year"]), reverse=True)
    for r in rows:
        rate = _num(r["rate_pct"])
        if rate is not None:
            fam = family_of(r["source_slug"]) or r["source_slug"] or "KB"
            extras = {"tax_year": r["tax_year"], "note": r["note"]}
            return rate, f"{fam} domestic rate — treaty may reduce", "domestic statutory rate", extras

    return None, "not covered", "unknown — no dividend WHT rate in your sources", {}


def _route(con, chain):
    """Build one route from an ownership chain [parent, (holdco,) sub].
    Dividends flow bottom-up, so hops are the reversed adjacent pairs."""
    hops, retention = [], 100.0
    all_primary, complete = True, True
    upward = list(reversed(chain))                      # dividend flow: sub → (holdco →) parent
    for payer, recipient in zip(upward, upward[1:]):
        wht, source, basis, extras = _dividend_wht(con, payer, recipient)
        hop = {"from": payer["iso2"], "from_name": payer["name"],
               "to": recipient["iso2"], "to_name": recipient["name"],
               "wht_pct": wht, "source": source, "basis": basis}
        hop.update({k: v for k, v in extras.items() if v})
        hops.append(hop)
        if wht is None:
            complete = False
        else:
            retention *= (1.0 - wht / 100.0)
        if basis != "treaty (primary authority)":
            all_primary = False

    route = {
        "path": [c["iso2"] for c in chain],
        "path_names": [c["name"] for c in chain],
        "hops": hops,
        "retention_pct": round(retention, 2) if complete else None,
        "leakage_pct": round(100.0 - retention, 2) if complete else None,
        "confidence": ("high" if all_primary else "medium") if complete else "incomplete",
        "flags": [],
    }
    if not complete:
        missing = ", ".join(h["from_name"] for h in hops if h["wht_pct"] is None)
        route["flags"].append(
            f"No dividend WHT rate for {missing} in your sources — route can't be ranked; not guessed.")
    return route


def analyze(parent_iso, sub_iso, holdco_isos=None):
    """Rank Parent→Holdco→Sub structures and the direct route by dividend
    repatriation leakage. Grounded: every rate cited, unknowns stay unknown."""
    parent, sub = _resolve(parent_iso), _resolve(sub_iso)
    if not parent or not sub:
        bad = parent_iso if not parent else sub_iso
        return {"routes": [], "disclaimer": DISCLAIMER,
                "error": f"Country '{bad}' is not in your knowledge base — can't analyze this structure."}
    if parent["iso2"] == sub["iso2"]:
        return {"routes": [], "disclaimer": DISCLAIMER,
                "error": "Parent and subsidiary are the same country — nothing to route."}

    tokens = list(holdco_isos) if holdco_isos else list(DEFAULT_HOLDCOS)
    candidates, unresolved, seen = [], [], {parent["iso2"], sub["iso2"]}
    for t in tokens[:MAX_HOLDCOS]:
        c = _resolve(t)
        if not c:
            unresolved.append(t)
        elif c["iso2"] not in seen:
            candidates.append(c)
            seen.add(c["iso2"])

    con = connect()
    try:
        direct = _route(con, [parent, sub])
        routes = [direct] + [_route(con, [parent, h, sub]) for h in candidates]

        # Conduit / PPT heuristic: a routed structure that meaningfully beats the
        # direct route by inserting a treaty-benefited or very-low-WHT hop is
        # exactly the fact pattern the MLI principal-purpose test targets.
        if direct["retention_pct"] is not None:
            for r in routes[1:]:
                if r["retention_pct"] is None:
                    continue
                gain = r["retention_pct"] - direct["retention_pct"]
                treaty_or_low = any(
                    h["basis"] == "treaty (primary authority)" or
                    (h["wht_pct"] is not None and h["wht_pct"] <= 5.0)
                    for h in r["hops"])
                if gain > 5.0 and treaty_or_low:
                    r["flags"].append(
                        f"PPT/conduit risk — benefit may be denied without substance (MLI Art. 7). "
                        f"This route beats the direct structure by {gain:.1f}pp via {r['path_names'][1]}.")

        # Best-first: known retention high→low; unranked (incomplete) routes last;
        # ties prefer the simpler structure.
        routes.sort(key=lambda r: (r["retention_pct"] is None,
                                   -(r["retention_pct"] or 0.0),
                                   len(r["path"]), r["path"]))

        # Sub-country CIT — context only, never added to the leakage figure.
        sub_cit = None
        rows = con.execute(
            "SELECT rate_pct, tax_year, source_slug, note FROM tax_rates "
            "WHERE iso=? AND tax_type='CIT' AND rate_pct<>''", (sub["iso2"],)).fetchall()
        rows = sorted(rows, key=lambda r: _year_key(r["tax_year"]), reverse=True)
        for r in rows:
            rate = _num(r["rate_pct"])
            if rate is not None:
                sub_cit = {"cit_pct": rate, "tax_year": r["tax_year"],
                           "source": family_of(r["source_slug"]) or r["source_slug"],
                           "note": r["note"],
                           "context": "Profits are taxed at sub-level CIT before any dividend exists — "
                                      "shown for context, not counted in repatriation leakage."}
                break

        out = {
            "parent": {"iso": parent["iso2"], "name": parent["name"]},
            "sub": {"iso": sub["iso2"], "name": sub["name"]},
            "sub_cit": sub_cit,
            "routes": routes,
            "disclaimer": DISCLAIMER,
        }
        if unresolved:
            out["unresolved_holdcos"] = unresolved
        return out
    except Exception as e:
        return {"routes": [], "disclaimer": DISCLAIMER,
                "error": f"Structure analysis failed: {e}"}
    finally:
        con.close()
