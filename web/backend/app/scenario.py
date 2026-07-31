"""Multi-hop cross-border scenario reasoning.

The 'compose facts, don't just look them up' layer — the thing a search engine
cannot do. Given a chain of cross-border payments (dividends / interest /
royalties) through a multi-entity structure, it resolves EACH leg's withholding
treatment by composing the grounded primitives already in the app:

  statutory WHT   ← retrieval.structured_facts(payer)[WHT_<type>]   (PwC-published)
  treaty WHT      ← primary.lookup_treaty(payer, recipient, type)   (IRS Table 1, PRIMARY)

then chains the money through the structure (each leg nets down the amount that
flows on), computes the total tax leakage, flags conduit / treaty-shopping risk,
and returns a fully-cited, reasoned result. Deterministic and grounded: every
number is traceable to a source; nothing is invented. If a treaty rate isn't in
the sources, it says so and applies the statutory rate — it never guesses a
reduced rate.
"""
from .retrieval import structured_facts
from . import primary
from .db import country_index

_WHT_FK = {"dividends": "WHT_dividends", "interest": "WHT_interest", "royalties": "WHT_royalties"}
MAX_FLOWS = 8


def _num(v):
    if v is None:
        return None
    try:
        return float(str(v).strip().rstrip("%"))
    except Exception:
        return None


def _iso_index():
    return {c["iso2"]: c for c in country_index()}


def _statutory_wht(con, payer, itype):
    """(rate, families, locator) for the payer's domestic WHT on this income type."""
    facts = structured_facts(con, payer)
    info = facts.get(_WHT_FK[itype])
    if not info or not info["values"]:
        return None, [], None
    v = info["values"][0]
    fams = sorted({x["family"] for x in info["values"] if x["family"]})
    return _num(v["value"]), fams, v.get("locator")


import re as _re


def _parse_rates(s):
    """Parse a PwC treaty-rate cell ('0', '0/5/10', '0%', '', '7,5') into a sorted
    list of distinct numbers, or [] when there's no usable figure."""
    if not s:
        return []
    s = _re.sub(r"(\d),(\d)", r"\1.\2", str(s))   # European decimal 7,5 -> 7.5
    nums = [float(x) for x in _re.findall(r"\d+(?:\.\d+)?", s)]
    return sorted(set(nums))


def _secondary_treaty(con, fi, ti, itype, ti_name):
    """Corridor-specific treaty WHT from the PwC-scraped `treaties` table (SECONDARY,
    not primary law). Returns {rates:[...], applicable, range_str, source} or None.
    Matches on partner ISO first, then the recipient's name (rows often store the
    partner by name only, e.g. 'Ireland, Republic of')."""
    col = {"dividends": "dividends", "interest": "interest", "royalties": "royalties"}[itype]
    row = con.execute(
        f"SELECT {col} AS r, source FROM treaties WHERE from_iso=? AND partner_iso=? AND {col}<>''",
        (fi, ti)).fetchone()
    if not row and ti_name:
        stem = ti_name.split(",")[0].strip()
        row = con.execute(
            f"SELECT {col} AS r, source FROM treaties WHERE from_iso=? AND (partner=? OR partner LIKE ?) AND {col}<>''",
            (fi, ti_name, stem + "%")).fetchone()
    if not row:
        return None
    rates = _parse_rates(row["r"])
    if not rates:
        return None
    # Holding-company use case: the qualifying (parent/direct) rate is the lowest.
    applicable = rates[0]
    range_str = row["r"] if len(rates) > 1 else f"{rates[0]:g}%"
    return {"rates": rates, "applicable": applicable, "range_str": range_str,
            "source": row["source"] or "pwc-tax-summaries"}


def analyze_flow(con, flow, iso_idx):
    """Resolve one leg: statutory vs treaty, pick the applicable rate, cite it."""
    fi = (flow.get("from_iso") or "").upper()
    ti = (flow.get("to_iso") or "").upper()
    itype = (flow.get("type") or "dividends").lower()
    if itype not in _WHT_FK:
        itype = "dividends"

    payer, recipient = iso_idx.get(fi), iso_idx.get(ti)
    leg = {
        "from_iso": fi, "from_name": payer["name"] if payer else fi,
        "to_iso": ti, "to_name": recipient["name"] if recipient else ti,
        "type": itype, "notes": [], "citations": [],
    }
    if not payer:
        leg["notes"].append(f"Payer country '{fi}' is not in your knowledge base — can't resolve this leg.")
        leg["applicable_rate"] = None
        leg["basis"] = "unknown"
        leg["primary_backed"] = False
        return leg

    # 1) Statutory (domestic, non-treaty) rate the payer withholds.
    stat_rate, stat_fams, stat_loc = _statutory_wht(con, payer, itype)
    if stat_rate is not None:
        leg["statutory"] = {"rate": stat_rate, "families": stat_fams}
        leg["citations"].append({"source": ", ".join(stat_fams) or "PwC", "kind": "statutory",
                                 "locator": stat_loc or f"{payer['name']} domestic WHT ({itype})"})

    # 2) Treaty rate — PRIMARY authority (IRS Table 1) first, then the corridor-
    #    specific SECONDARY table (PwC). Primary earns primary_backed; secondary
    #    doesn't (it's a professional summary, condition-dependent).
    prim = primary.lookup_treaty(con, fi, ti, itype)
    sec = None if prim else _secondary_treaty(con, fi, ti, itype, leg["to_name"])

    if prim:
        treaty_rate = _num(prim["rate"])
        leg["treaty"] = {"rate": treaty_rate, "article": prim.get("article"),
                         "authority": prim.get("authority"), "condition": prim.get("condition"),
                         "tier": "primary", "primary": True}
        leg["citations"].append({"source": prim.get("authority") or "IRS", "kind": "treaty",
                                 "locator": f"Art. {prim.get('article')}" if prim.get("article") else "treaty",
                                 "url": prim.get("official_url")})
        leg["applicable_rate"] = treaty_rate
        leg["basis"] = "treaty (primary authority)"
        leg["primary_backed"] = True
        if stat_rate is not None and treaty_rate < stat_rate:
            leg["notes"].append(
                f"Treaty reduces the {stat_rate:.0f}% statutory rate to {treaty_rate:.0f}% "
                f"(Art. {prim.get('article')}).")

    elif sec:
        treaty_rate = sec["applicable"]
        leg["treaty"] = {"rate": treaty_rate, "range": sec["range_str"],
                         "tier": "secondary", "primary": False}
        leg["citations"].append({"source": "PwC", "kind": "treaty",
                                 "locator": f"treaty table — {leg['from_name']}→{leg['to_name']} ({sec['range_str']})"})
        leg["applicable_rate"] = treaty_rate
        leg["basis"] = "treaty (secondary — PwC, corridor-specific)"
        leg["primary_backed"] = False
        if len(sec["rates"]) > 1:
            leg["notes"].append(
                f"Treaty rate is condition-dependent ({sec['range_str']}) — shown at the qualifying "
                f"(direct/parent) rate. Confirm ownership %, holding period and beneficial ownership.")
        if stat_rate is not None and treaty_rate < stat_rate:
            leg["notes"].append(f"Treaty reduces the {stat_rate:.0f}% statutory rate to {treaty_rate:g}% [PwC].")

    elif stat_rate is not None:
        leg["applicable_rate"] = stat_rate
        leg["basis"] = "statutory (no treaty rate in your sources)"
        leg["primary_backed"] = False
        leg["notes"].append(
            "No treaty rate for this corridor in your sources — the statutory rate is applied. "
            "A double-tax treaty may reduce it; not guessed.")
    else:
        leg["applicable_rate"] = None
        leg["basis"] = "unknown"
        leg["primary_backed"] = False
        leg["notes"].append(f"No withholding rate on {itype} for {payer['name']} in your sources.")

    return leg


def _risk_flags(legs):
    """Structural risk heuristics — the reasoning a search can't do."""
    risks = []
    # Conduit / treaty-shopping: a country that RECEIVES then PAYS ON the same income
    # type is an intermediary; treaty benefits can be denied (LOB / PPT / beneficial owner).
    for i in range(len(legs) - 1):
        a, b = legs[i], legs[i + 1]
        if a.get("to_iso") and a["to_iso"] == b.get("from_iso"):
            risks.append({
                "kind": "conduit",
                "where": a["to_name"],
                "detail": (f"{a['to_name']} receives {a['type']} from {a['from_name']} and pays it on to "
                           f"{b['to_name']} — a potential conduit. Treaty benefits at {a['to_name']} can be "
                           f"denied under Limitation-on-Benefits / Principal-Purpose-Test rules unless it is "
                           f"the beneficial owner with real substance. Confirm before relying on the reduced rates."),
            })
    # Any leg falling back to statutory (missing treaty coverage) is a data-coverage caveat.
    missing = [l for l in legs if l.get("basis", "").startswith("statutory")]
    if missing:
        corridors = ", ".join(f"{l['from_name']}→{l['to_name']}" for l in missing)
        risks.append({"kind": "coverage", "where": corridors,
                      "detail": (f"No treaty rate in your sources for: {corridors}. Statutory rates were applied "
                                 f"(the honest floor); the real treaty rate may be lower once ingested.")})
    return risks


def compose(con, flows, entities=None):
    """Analyze a chain of cross-border payments end to end."""
    flows = list(flows or [])[:MAX_FLOWS]
    iso_idx = _iso_index()
    legs = [analyze_flow(con, f, iso_idx) for f in flows]

    # Cascade the money: a leg with no explicit amount that is fed by the previous
    # leg's recipient carries forward the net (amount received minus WHT taken).
    prev = None
    total_tax = 0.0
    any_amount = False
    for i, leg in enumerate(legs):
        amt = _num(flows[i].get("amount"))
        if amt is None and prev is not None and prev.get("to_iso") == leg["from_iso"] and prev.get("_net") is not None:
            amt = prev["_net"]
            leg["notes"].append(f"Amount carried forward from the previous leg (net of withholding): {amt:,.0f}.")
        rate = leg.get("applicable_rate")
        if amt is not None and rate is not None:
            any_amount = True
            tax = round(amt * rate / 100.0, 2)
            leg["amount"] = round(amt, 2)
            leg["tax"] = tax
            leg["_net"] = round(amt - tax, 2)
            total_tax += tax
        prev = leg

    # Effective leakage on the original amount, when the chain is money-carrying.
    origin_amt = _num(flows[0].get("amount")) if flows else None
    effective = None
    if any_amount and origin_amt:
        effective = round(100.0 * total_tax / origin_amt, 2)

    risks = _risk_flags(legs)

    # Deterministic reasoned summary — grounded, cites the basis of each leg.
    parts = []
    for leg in legs:
        if leg.get("applicable_rate") is None:
            parts.append(f"{leg['from_name']}→{leg['to_name']} ({leg['type']}): rate unavailable in sources.")
        else:
            tax_bit = f", tax {leg['tax']:,.0f}" if leg.get("tax") is not None else ""
            parts.append(f"{leg['from_name']}→{leg['to_name']} ({leg['type']}): "
                         f"{leg['applicable_rate']:.0f}% via {leg['basis']}{tax_bit}.")
    summary = " ".join(parts)
    if effective is not None:
        summary += (f" Across the structure, total withholding is {total_tax:,.0f} "
                    f"— an effective {effective:.1f}% of the {origin_amt:,.0f} that started the chain.")
    if any(r["kind"] == "conduit" for r in risks):
        summary += " ⚠ Potential conduit/treaty-shopping exposure — see risks."

    primary_legs = sum(1 for l in legs if l.get("primary_backed"))
    corroboration = {"total_legs": len(legs), "primary_backed_legs": primary_legs,
                     "statutory_only_legs": sum(1 for l in legs if l.get("basis", "").startswith("statutory"))}

    # strip internal helper keys
    for l in legs:
        l.pop("_net", None)

    brief = _brief(legs, round(total_tax, 2) if any_amount else None, effective, risks)

    return {"legs": legs, "total_tax": round(total_tax, 2) if any_amount else None,
            "effective_rate": effective, "risks": risks, "summary": summary, "brief": brief,
            "corroboration": corroboration, "not_grounded": all(l.get("applicable_rate") is None for l in legs)}


def _brief(legs, total_tax, effective, risks):
    """A structured, client-ready withholding brief — the 'answer becomes a
    deliverable' layer. Deterministic and grounded: assembled purely from the
    computed legs, so it can never state a figure that isn't cited above."""
    L = ["CROSS-BORDER WITHHOLDING BRIEF", ""]
    L.append("STRUCTURE")
    for i, leg in enumerate(legs, 1):
        L.append(f"  {i}. {leg['from_name']} → {leg['to_name']} — {leg['type']}")
    L.append("")
    L.append("ANALYSIS")
    for leg in legs:
        r = leg.get("applicable_rate")
        if r is None:
            L.append(f"  • {leg['from_name']}→{leg['to_name']} ({leg['type']}): rate not in your sources.")
        else:
            line = f"  • {leg['from_name']}→{leg['to_name']} ({leg['type']}): {r:g}% — {leg['basis']}"
            if leg.get("tax") is not None:
                line += f"; withhold {leg['tax']:,.0f} on {leg['amount']:,.0f}"
            L.append(line)
        for n in leg.get("notes", []):
            L.append(f"      – {n}")
    L.append("")
    L.append("EXPOSURE")
    if total_tax is not None:
        eff = f" (an effective {effective:.1f}% of the amount that started the chain)" if effective is not None else ""
        L.append(f"  Total withholding across the structure: {total_tax:,.0f}{eff}.")
    else:
        L.append("  No amounts supplied — rates only.")
    L.append("")
    if risks:
        L.append("RISKS & CAVEATS")
        for rk in risks:
            L.append(f"  ! {rk['kind'].upper()}: {rk['detail']}")
        L.append("")
    srcs = sorted({c["source"] for leg in legs for c in leg.get("citations", []) if c.get("source")})
    L.append("SOURCES: " + (", ".join(srcs) if srcs else "—"))
    L.append("Grounded in your sources — not tax advice. Treaty eligibility (Limitation-on-"
             "Benefits, beneficial ownership, holding period) is not encoded; confirm against the "
             "treaty article before relying on any figure.")
    return "\n".join(L)


_POLISH_Q = (
    "Rewrite the following cross-border withholding analysis as a concise, professional client "
    "brief a tax partner could send: a short opening paragraph on the structure and the headline "
    "exposure, a tight paragraph walking each leg, then a bulleted 'Risks & next steps' list. "
    "Use ONLY the facts, rates, amounts, sources and caveats given — introduce NO new numbers, "
    "countries, treaty articles, or claims, and do not soften the caveats. Plain English, precise, "
    "no markdown headers."
)


def polish_brief(brief, gen):
    """Optional LLM pass that rewrites the deterministic brief into partner-quality
    prose — CONSTRAINED to the brief's own facts (the app's grounded generator is
    told to use only the supplied evidence). Returns None on any failure so the
    deterministic brief always stands. `gen(query, evidence)` is the caller's
    BYOK-resolved generator."""
    if not gen or not brief:
        return None
    try:
        out = gen(_POLISH_Q, brief)
    except Exception:
        return None
    out = (out or "").strip()
    # Guard: if the model refused (no key / evidence) or returned the sentinel, drop it.
    if not out or out.lower().startswith("this is not covered"):
        return None
    return out
