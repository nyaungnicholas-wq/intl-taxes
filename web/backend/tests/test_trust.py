"""Regression tests for TaxLens TRUST semantics (the council's 'fatal five' fixes).

Run:  ./.venv/bin/python tests/test_trust.py     (from web/backend)
No pytest dependency — plain asserts + a __main__ runner. Stubs the DB/LLM so the
logic is tested in isolation.
"""
import os, sys
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app import corroborate, gemini, families


# --------------------------------------------------------------------------- #
# 1. Source tiers — "Verified" requires PRIMARY authority (none ingested yet). #
# --------------------------------------------------------------------------- #
def test_source_tiers():
    assert families.tier_of("PwC") == "secondary"
    assert families.tier_of("EY") == "secondary"
    assert families.tier_of("OECD") == "statistical"
    assert families.tier_of("Eurostat") == "statistical"
    assert families.tier_of("IRS") == "primary"
    assert families.any_primary(["PwC", "EY", "OECD"]) is False
    assert families.any_primary(["PwC", "IRS"]) is True
    assert families.is_primary("PwC") is False
    assert families.is_primary("IRS") is True


def test_primary_treaty_record():
    # IRS Table 1 (primary authority) backs US->GB & US->IE WHT with the treaty article.
    from app import primary
    from app.db import connect
    con = connect()
    try:
        roy = primary.lookup_treaty(con, "US", "GB", "royalties")
        ie_int = primary.lookup_treaty(con, "US", "IE", "interest")
    finally:
        con.close()
    assert roy and roy["authority"] == "IRS" and roy["article"] == "12(1)" and roy["rate"] == "0"
    assert ie_int and ie_int["article"] == "11(1)"


def test_primary_backed_treaty_is_verified():
    # A primary-backed treaty claim earns a genuine "Verified" + carries the article.
    from app.db import connect
    from app.corroborate import assess
    US = {"name": "United States", "iso2": "US", "iso3": "USA"}
    GB = {"name": "United Kingdom", "iso2": "GB", "iso3": "GBR"}
    con = connect()
    try:
        res = assess(con, "treaty wht US to UK", gemini=None, treaty_pair=(US, GB))
    finally:
        con.close()
    roy = [c for c in res["claims"] if c["fact_key"] == "TREATY_royalties"]
    assert roy, "expected a royalties treaty claim"
    assert roy[0]["status"] == "verified" and roy[0]["primary_backed"] is True
    assert "IRS" in roy[0]["source_families"]
    assert any("Art. 12(1)" in (c.get("locator") or "") for c in roy[0]["citations"])
    assert res["corroboration"]["primary_backed"] is True


def test_non_us_payer_has_no_primary():
    # The IRS table is US-as-payer only; UK->US must NOT be primary-backed.
    from app.db import connect
    from app.corroborate import assess
    GB = {"name": "United Kingdom", "iso2": "GB", "iso3": "GBR"}
    US = {"name": "United States", "iso2": "US", "iso3": "USA"}
    con = connect()
    try:
        res = assess(con, "treaty wht UK to US", gemini=None, treaty_pair=(GB, US))
    finally:
        con.close()
    treaty_claims = [c for c in res["claims"] if c["fact_key"].startswith("TREATY_")]
    assert all(not c["primary_backed"] for c in treaty_claims), "UK->US should have no IRS primary backing"


# --------------------------------------------------------------------------- #
# 2. Value normalizer — NA / brackets can't corroborate; numerics canonicalize #
# --------------------------------------------------------------------------- #
def test_norm_val():
    assert corroborate._norm_val("12.5") == "12.5"
    assert corroborate._norm_val("12.5%") == "12.5"
    assert corroborate._norm_val(" 25 ") == "25"
    assert corroborate._norm_val("NA") is None
    assert corroborate._norm_val("N/A") is None
    assert corroborate._norm_val("") is None
    assert corroborate._norm_val("0/5/10") is None          # bracket — not safely comparable
    assert corroborate._norm_val("Worldwide") == "worldwide"  # text agrees case-insensitively


def test_status_thresholds():
    assert corroborate._status(0) == "unverified"
    assert corroborate._status(1) == "single_source"
    assert corroborate._status(2) == "verified"
    assert corroborate._status(4) == "verified"


# --------------------------------------------------------------------------- #
# 3. Corroboration INTEGRITY — only AGREEING families count; NA excluded.      #
# --------------------------------------------------------------------------- #
def _fact(fk, label, *triples):
    return {fk: {"label": label,
                 "values": [{"family": f, "source_slug": "s", "value": v,
                             "note": "", "locator": "loc", "url": None}
                            for (f, v) in triples]}}


def _assess_with(facts, memo_gen=None):
    """Run the REAL assess() with DB/LLM-touching deps stubbed."""
    country = {"name": "Testland", "iso2": "TL", "iso3": "TST"}
    orig = {k: getattr(corroborate, k) for k in
            ("detect_country", "structured_facts", "fts_search", "macro_stats")}
    corroborate.detect_country = lambda con, q: country
    corroborate.structured_facts = lambda con, c: facts
    corroborate.fts_search = lambda con, q, limit=12: []
    corroborate.macro_stats = lambda con, c: []
    try:
        return corroborate.assess(None, "test query", gemini=None, memo_gen=memo_gen)
    finally:
        for k, v in orig.items():
            setattr(corroborate, k, v)


def test_agreeing_sources_only():
    # PwC + EY agree on 12.5; OECD dissents at 25 -> 2 agreeing -> verified, OECD still cited.
    facts = _fact("CIT", "CIT rate", ("PwC", "12.5"), ("EY", "12.5"), ("OECD", "25"))
    res = _assess_with(facts)
    cit = next(c for c in res["claims"] if c["fact_key"] == "CIT")
    assert cit["status"] == "verified"
    assert set(cit["source_families"]) == {"EY", "PwC"}          # only the agreeing ones
    assert "12.5" in cit["text"]
    assert len(cit["citations"]) == 3                             # the dissenter is still shown
    assert cit["primary_backed"] is False


def test_disagreement_does_not_verify():
    # One source each, different values -> NOT corroborated (was 'verified' before the fix).
    facts = _fact("CIT", "CIT rate", ("PwC", "12.5"), ("OECD", "25"))
    res = _assess_with(facts)
    cit = next(c for c in res["claims"] if c["fact_key"] == "CIT")
    assert cit["status"] == "single_source", "disagreeing single sources must not read 'verified'"


def test_na_values_cannot_corroborate():
    facts = _fact("CIT", "CIT rate", ("PwC", "NA"), ("EY", "NA"))
    res = _assess_with(facts)
    cit = next(c for c in res["claims"] if c["fact_key"] == "CIT")
    assert cit["status"] == "unverified"


def test_corroboration_block_and_degraded():
    facts = _fact("CIT", "CIT rate", ("PwC", "12.5"), ("EY", "12.5"))
    res = _assess_with(facts)
    assert res["corroboration"]["primary_backed"] is False
    assert res["degraded"] is False           # gemini=None -> genuine mock, NOT degraded


# --------------------------------------------------------------------------- #
# 4. Memo — treaty_analysis confidence is capped to 'low' (data has no article).#
# --------------------------------------------------------------------------- #
def test_memo_treaty_confidence_capped():
    facts = _fact("CIT", "CIT rate", ("PwC", "12.5"), ("EY", "12.5"))

    def fake_memo(query, ev, history=None):
        return {"summary": "x", "sections": [
            {"kind": "treaty_analysis", "heading": "Treaty", "body": "Rate is 5% [PwC].",
             "confidence": "high", "source_families": ["PwC", "EY"]},
            {"kind": "facts", "heading": "Facts", "body": "CIT is 12.5% [PwC].",
             "confidence": "high", "source_families": ["PwC", "EY"]},
        ]}

    res = _assess_with(facts, memo_gen=fake_memo)
    memo = res["memo"]
    assert memo is not None
    treaty = next(s for s in memo["sections"] if s["kind"] == "treaty_analysis")
    assert treaty["confidence"] == "low", "treaty analysis must never imply more than 'low'"


# --------------------------------------------------------------------------- #
# 5. Honest LLM state — live / degraded / mock (no more 'live' while 429ing).  #
# --------------------------------------------------------------------------- #
def test_live_status():
    orig_get, orig_probe = gemini.get_setting, gemini.probe
    try:
        gemini.get_setting = lambda k, d=None: None
        assert gemini.live_status(force=True) == "mock"          # no key -> mock

        gemini.get_setting = lambda k, d=None: "FAKEKEY"
        gemini.probe = lambda: "quota exceeded (HTTP 429): ..."
        assert gemini.live_status(force=True) == "degraded"      # key present, call fails

        gemini.probe = lambda: None
        assert gemini.live_status(force=True) == "live"          # probe succeeds
    finally:
        gemini.get_setting, gemini.probe = orig_get, orig_probe


def test_norm_val_synonyms_and_commas():
    assert corroborate._norm_val("Exempt") == "0"
    assert corroborate._norm_val("exemption") == "0"
    assert corroborate._norm_val("no withholding") == "0"
    assert corroborate._norm_val("0%") == "0"
    assert corroborate._norm_val("1,000") == "1000"


def test_exempt_agrees_with_zero():
    # 'Exempt' and '0%' mean the same thing -> they must corroborate, not disagree.
    facts = _fact("WHT_dividends", "WHT dividends", ("PwC", "Exempt"), ("EY", "0%"))
    res = _assess_with(facts)
    c = next(x for x in res["claims"] if x["fact_key"] == "WHT_dividends")
    assert c["status"] == "verified"


def test_families_used_excludes_na_only():
    # PwC + EY agree on 12.5; OECD only reported NA -> OECD must NOT inflate family_count.
    facts = _fact("CIT", "CIT rate", ("PwC", "12.5"), ("EY", "12.5"), ("OECD", "NA"))
    res = _assess_with(facts)
    fams = res["corroboration"]["families_used"]
    assert "OECD" not in fams, "an NA-only family must not count toward families_used"
    assert {"PwC", "EY"}.issubset(set(fams))


def test_memo_medium_clamp():
    # A section citing only ONE verified family must clamp 'high' DOWN to 'medium'.
    facts = _fact("CIT", "CIT rate", ("PwC", "12.5"), ("EY", "12.5"))  # verified families {PwC, EY}

    def fake_memo(query, ev, history=None):
        return {"summary": "x", "sections": [
            {"kind": "facts", "heading": "Facts", "body": "CIT is 12.5% [PwC].",
             "confidence": "high", "source_families": ["PwC"]},
        ]}

    res = _assess_with(facts, memo_gen=fake_memo)
    sec = next(s for s in res["memo"]["sections"] if s["kind"] == "facts")
    assert sec["confidence"] == "medium", "1 verified family -> medium (not high)"


def test_refuses_unknown_jurisdiction():
    # A figure question naming a place we don't cover must REFUSE (never guess);
    # conceptual and covered-country queries must still answer.
    from app.db import connect
    from app.corroborate import assess
    con = connect()
    try:
        narnia = assess(con, "What is the corporate tax rate in Narnia?")
        pe = assess(con, "What is a permanent establishment?")
        ie = assess(con, "corporate tax rate in Ireland")
    finally:
        con.close()
    assert narnia["not_found"] is True, "must refuse a fictional/uncovered jurisdiction"
    assert pe["not_found"] is False, "conceptual query must still answer"
    assert ie["not_found"] is False, "covered country must still answer"


# --------------------------------------------------------------------------- #
# 6. Corridor DIRECTION — countries resolve by POSITION IN THE TEXT, not DB     #
#    order (audit blocker #2). "from IE to US" must be payer=IE, partner=US.     #
# --------------------------------------------------------------------------- #
def test_corridor_direction_follows_text_order():
    from app.db import connect
    from app.retrieval import countries_in_text_order
    con = connect()
    try:
        fwd = countries_in_text_order(con, "dividends from Ireland to the United States")
        rev = countries_in_text_order(con, "dividends from the United States to Ireland")
    finally:
        con.close()
    assert [c["iso2"] for c in fwd] == ["IE", "US"], \
        "'from Ireland to the US' must resolve payer=Ireland, partner=US"
    assert [c["iso2"] for c in rev] == ["US", "IE"], \
        "reverse phrasing must flip the corridor to payer=US, partner=Ireland"


def test_treaty_pair_direction_from_query():
    # The pairwise treaty block must pick the payer from the FIRST country in the text.
    from app.db import connect
    from app.corroborate import assess
    con = connect()
    try:
        fwd = assess(con, "treaty withholding on dividends from Ireland to the United States", gemini=None)
        rev = assess(con, "treaty withholding on dividends from the United States to Ireland", gemini=None)
    finally:
        con.close()
    # Directional corridor claims only (WHT on dividends/interest/royalties) — the
    # non-directional TREATY_NETWORK fact isn't a corridor.
    _dir = ("TREATY_dividends", "TREATY_interest", "TREATY_royalties")
    fwd_tc = [c for c in fwd["claims"] if c["fact_key"] in _dir]
    rev_tc = [c for c in rev["claims"] if c["fact_key"] in _dir]
    assert fwd_tc, "expected treaty corridor claims for the IE->US corridor"
    assert rev_tc, "expected treaty corridor claims for the US->IE corridor"
    assert all("Ireland → United States" in c["text"] for c in fwd_tc), \
        "IE->US corridor must read 'Ireland → United States'"
    assert all("United States → Ireland" in c["text"] for c in rev_tc), \
        "US->IE corridor must read 'United States → Ireland'"


def test_claims_expose_families_count():
    # Every claim exposes families_count (== len(source_families)) so the UI can render
    # "Corroborated — N sources" (audit blocker #4).
    facts = _fact("CIT", "CIT rate", ("PwC", "12.5"), ("EY", "12.5"), ("OECD", "25"))
    res = _assess_with(facts)
    cit = next(c for c in res["claims"] if c["fact_key"] == "CIT")
    assert cit["families_count"] == len(cit["source_families"]) == 2
    for c in res["claims"]:
        assert c["families_count"] == len(c["source_families"])


# --------------------------------------------------------------------------- #
# 7. Multi-turn grounding — a follow-up inherits the treaty corridor, and a     #
#    model answer may NEVER state a rate/article absent from the evidence.      #
# --------------------------------------------------------------------------- #
_US_CL_HISTORY = [
    {"role": "user", "content": "What is the US-Chile treaty dividend withholding rate?"},
    {"role": "assistant", "content": "Treaty WHT on dividends — United States → Chile: 15 [IRS, PwC]."},
]


def test_followup_inherits_treaty_corridor():
    # Turn 2 "what about royalties?" names no country: the corridor must carry over
    # from turn 1 so the KB's US→Chile royalties claim (10%, Art. 12(1)-(6)) is retrieved.
    from app.db import connect
    from app.corroborate import assess
    con = connect()
    try:
        res = assess(con, "what about royalties?", gemini=None, history=_US_CL_HISTORY)
    finally:
        con.close()
    roy = [c for c in res["claims"] if c["fact_key"] == "TREATY_royalties"]
    assert roy, "follow-up must inherit the US→Chile corridor and retrieve the royalties claim"
    assert "United States → Chile" in roy[0]["text"] and "10" in roy[0]["text"]
    assert roy[0]["primary_backed"] is True
    assert any("Art. 12(1)-(6)" in (c.get("locator") or "") for c in roy[0]["citations"])


def _assess_followup_with_llm(fake_llm, fts_hits):
    """Run the REAL assess() on the 'what about royalties?' follow-up with retrieval
    stubbed (no structured facts, controllable FTS) and a fake LLM — so the grounding
    invariant is testable without a live key. treaties/primary lookups fail on con=None
    and are swallowed, simulating a retrieval MISS on the corridor's treaty claims."""
    country = {"name": "United States", "iso2": "US", "iso3": "USA"}
    orig = {k: getattr(corroborate, k) for k in
            ("detect_country", "structured_facts", "fts_search", "macro_stats")}
    corroborate.detect_country = lambda con, q: (country if "united states" in (q or "").lower() else None)
    corroborate.structured_facts = lambda con, c: {}
    corroborate.fts_search = lambda con, q, limit=12: list(fts_hits)
    corroborate.macro_stats = lambda con, c: []
    try:
        return corroborate.assess(None, "what about royalties?", gemini=fake_llm,
                                  history=_US_CL_HISTORY)
    finally:
        for k, v in orig.items():
            setattr(corroborate, k, v)


def test_followup_empty_retrieval_refuses():
    # Follow-up where retrieval finds NOTHING: must refuse honestly — the LLM is
    # never even consulted, so it cannot fill the gap with a guess.
    called = []
    liar = lambda query, ev, history=None: (called.append(1),
                                            "The rate is 0% under Art. 12(3).")[1]
    res = _assess_followup_with_llm(liar, fts_hits=[])
    assert res["not_found"] is True
    assert not called, "the LLM must not be consulted when there is no evidence"
    assert "0%" not in res["answer"] and "12(3)" not in res["answer"]
    assert "isn't covered in your sources" in res["answer"]


def test_ungrounded_llm_answer_is_stripped():
    # Follow-up where retrieval returns only NOISE passages and the LLM hallucinates
    # a rate + article: the composer must discard it — no un-backed figure survives.
    noise = {"kind": "text", "page_id": 1, "source_slug": "pwc-tax-summaries",
             "family": "PwC", "derived": False, "country": "Chile",
             "section": "Other issues", "title": "Chile — Other issues", "url": None,
             "snippet": "Chile maintains a broad network of double tax treaties."}
    liar = lambda query, ev, history=None: \
        "The US-Chile treaty rate on royalties is 0% under Art. 12(3)."
    res = _assess_followup_with_llm(liar, fts_hits=[noise])
    assert res["mode"] != "live", "a hallucinated answer must never ship as 'live'"
    assert res["degraded"] is True
    assert "0%" not in res["answer"] and "12(3)" not in res["answer"]


def test_grounded_llm_answer_passes():
    # The backstop must NOT strip an answer whose figures ARE in the evidence.
    assert corroborate._ungrounded_output(
        "The treaty WHT on royalties is 10% (Art. 12(1)-(6)) [IRS].",
        "Treaty WHT on royalties — United States → Chile: 10, Art. 12(1)-(6)") is False
    assert corroborate._ungrounded_output(
        "The rate is 0% under Art. 12(3).",
        "Treaty WHT on royalties — United States → Chile: 10, Art. 12(1)-(6)") is True
    # A bare 'Art. 12' is backed by evidence carrying 'Art. 12(1)-(6)'.
    assert corroborate._ungrounded_output(
        "See Art. 12 of the treaty; the rate is 10%.",
        "Treaty WHT on royalties: 10, Art. 12(1)-(6)") is False


# --------------------------------------------------------------------------- #
# Conceptual + aggregate paths — the two live-demo gaps (Run 36).              #
# --------------------------------------------------------------------------- #
def test_concept_pillar_two_grounded():
    # Country-less "how does Pillar Two work" must answer from OECD GloBE facts,
    # honestly single_source (one family), never verified.
    from app.db import connect
    from app.corroborate import assess
    con = connect()
    try:
        res = assess(con, "How does Pillar Two work?")
    finally:
        con.close()
    assert res["not_found"] is False
    fks = {c["fact_key"] for c in res["claims"]}
    assert "GLOBE_MIN_ETR" in fks and "GLOBE_THRESHOLD" in fks
    for c in res["claims"]:
        assert c["status"] == "single_source"
        assert c["source_families"] == ["OECD"]
    assert "15" in " ".join(c["text"] for c in res["claims"])
    assert "glossary" in res["answer"].lower()


def test_concept_glossary_definition():
    from app.db import connect
    from app.corroborate import assess
    con = connect()
    try:
        res = assess(con, "What is a permanent establishment?")
    finally:
        con.close()
    assert res["not_found"] is False
    assert "permanent establishment" in res["answer"].lower()


def test_aggregate_cit_screen():
    from app.db import connect
    from app.corroborate import assess
    con = connect()
    try:
        res = assess(con, "Which countries have CIT below 15%?")
    finally:
        con.close()
    aggs = [c for c in res["claims"] if c["fact_key"] == "AGG_CIT"]
    assert len(aggs) == 1
    c = aggs[0]
    assert c["status"] == "single_source"          # computed screen ≠ corroboration
    assert "Ireland 12.5%" in c["text"]
    assert "of the" in c["text"]                    # coverage stated in the claim


def test_aggregate_us_treaty_primary_and_leads():
    # IRS Table 1 partner list is primary-backed (a genuine Verified) and, being the
    # asked question, must sort FIRST even though US CIT claims have more families.
    from app.db import connect
    from app.corroborate import assess
    con = connect()
    try:
        res = assess(con, "Which countries have a tax treaty with the US?")
    finally:
        con.close()
    assert res["claims"][0]["fact_key"] == "AGG_US_TREATY"
    c = res["claims"][0]
    assert c["primary_backed"] is True and c["status"] == "verified"
    assert "United Kingdom" in c["text"]


def test_aggregate_zero_wht_coverage_honest():
    from app.db import connect
    from app.corroborate import assess
    con = connect()
    try:
        res = assess(con, "Which countries have no withholding tax on dividends?")
    finally:
        con.close()
    aggs = [c for c in res["claims"] if c["fact_key"] == "AGG_WHT_dividends"]
    assert len(aggs) == 1
    txt = aggs[0]["text"]
    assert "Singapore" in txt and "United Kingdom" in txt
    assert "8 countries" in txt                     # honest, small coverage stated


def test_aggregate_stands_down_when_country_named():
    # A rates screen that names a jurisdiction means something more specific —
    # the aggregate path must NOT hijack it.
    from app.db import connect
    from app.corroborate import assess
    con = connect()
    try:
        res = assess(con, "Which countries have no withholding tax on dividends paid from Germany?")
    finally:
        con.close()
    assert not any(str(c.get("fact_key", "")).startswith("AGG_") for c in res["claims"])


if __name__ == "__main__":
    tests = [v for k, v in sorted(globals().items()) if k.startswith("test_") and callable(v)]
    failed = 0
    for t in tests:
        try:
            t()
            print(f"PASS  {t.__name__}")
        except Exception as e:
            failed += 1
            print(f"FAIL  {t.__name__}: {type(e).__name__}: {e}")
    print(f"\n{len(tests) - failed}/{len(tests)} passed")
    sys.exit(1 if failed else 0)
