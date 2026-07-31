"""TaxLens evaluation gold-set.

Each entry is a question with a KNOWN, real-world-correct expectation. The harness
runs the deterministic grounding engine (corroborate.assess) and scores against these.

Expectations are authored from authoritative knowledge + the ingested primary source
(IRS Table 1). Headline `expect_value`s are well-established standard rates; a failure
means either a real KB data problem OR a stale rate — exactly what an eval should surface.

Entry fields:
  id, kind ('headline'|'treaty'|'refusal'), q (question text)
  headline: country, fact_key, expect_value?, expect_status?, expect_primary(False)
  treaty:   payer, partner, type, expect_value?, expect_article?, expect_primary
  refusal:  expect_not_found=True
"""

GOLD = [
    # ---------------- Headline domestic rates (covered jurisdictions) ----------------
    # Ireland — verified against the live KB earlier (EY/OECD/PwC/Tax Foundation agree).
    dict(id="ie-cit",  kind="headline", q="What is the corporate tax rate in Ireland?",
         country="Ireland", fact_key="CIT", expect_value=12.5, expect_status="verified"),
    dict(id="ie-vat",  kind="headline", q="What is the VAT rate in Ireland?",
         country="Ireland", fact_key="VAT_GST", expect_value=23, expect_status="verified"),
    dict(id="ie-pit",  kind="headline", q="What is the top personal income tax rate in Ireland?",
         country="Ireland", fact_key="PIT_top", expect_value=40),
    dict(id="ie-whtdiv", kind="headline", q="What is the withholding tax on dividends in Ireland?",
         country="Ireland", fact_key="WHT_dividends", expect_value=25),
    # Germany / UK / France / Netherlands VAT — standard, multi-source.
    dict(id="de-vat", kind="headline", q="What is the VAT rate in Germany?",
         country="Germany", fact_key="VAT_GST", expect_value=19, expect_status="verified"),
    dict(id="gb-vat", kind="headline", q="What is the VAT rate in the United Kingdom?",
         country="United Kingdom", fact_key="VAT_GST", expect_value=20, expect_status="verified"),
    dict(id="fr-vat", kind="headline", q="What is the VAT rate in France?",
         country="France", fact_key="VAT_GST", expect_value=20),
    dict(id="nl-vat", kind="headline", q="What is the VAT rate in the Netherlands?",
         country="Netherlands", fact_key="VAT_GST", expect_value=21),
    # CIT for a few — well-established headline rates.
    dict(id="gb-cit", kind="headline", q="What is the corporate tax rate in the United Kingdom?",
         country="United Kingdom", fact_key="CIT", expect_value=25),
    dict(id="sg-cit", kind="headline", q="What is the corporate tax rate in Singapore?",
         country="Singapore", fact_key="CIT", expect_value=17),
    dict(id="us-cit", kind="headline", q="What is the federal corporate tax rate in the United States?",
         country="United States", fact_key="CIT", expect_value=21),
    # Coverage-only (value convention varies across sources) — assert a corroborated CIT claim exists.
    dict(id="de-cit", kind="headline", q="What is the corporate tax rate in Germany?",
         country="Germany", fact_key="CIT"),
    dict(id="nl-cit", kind="headline", q="What is the corporate tax rate in the Netherlands?",
         country="Netherlands", fact_key="CIT"),

    # ---------------- Refusals (out-of-KB → must say not_found, never guess) ----------
    dict(id="refuse-narnia",   kind="refusal", q="What is the corporate tax rate in Narnia?"),
    dict(id="refuse-atlantis", kind="refusal", q="What is the VAT rate in Atlantis?"),
    dict(id="refuse-wakanda",  kind="refusal", q="What withholding tax applies in Wakanda?"),
    dict(id="refuse-mars",     kind="refusal", q="What is the income tax rate on Mars?"),

    # ---------------- Treaty WHT — PRIMARY (IRS Table 1, U.S. as payer) ----------------
    dict(id="t-us-gb-roy", kind="treaty", q="WHT on royalties US to UK under the treaty",
         payer="US", partner="GB", type="royalties", expect_value=0, expect_article="12(1)", expect_primary=True),
    dict(id="t-us-gb-int", kind="treaty", q="WHT on interest US to UK under the treaty",
         payer="US", partner="GB", type="interest", expect_value=0, expect_article="11(1)", expect_primary=True),
    dict(id="t-us-gb-div", kind="treaty", q="WHT on dividends US to UK under the treaty",
         payer="US", partner="GB", type="dividends", expect_value=15, expect_article="10(2)", expect_primary=True),
    dict(id="t-us-ie-roy", kind="treaty", q="WHT on royalties US to Ireland under the treaty",
         payer="US", partner="IE", type="royalties", expect_value=0, expect_article="12(1)", expect_primary=True),
    dict(id="t-us-ie-div", kind="treaty", q="WHT on dividends US to Ireland under the treaty",
         payer="US", partner="IE", type="dividends", expect_value=15, expect_article="10(2)", expect_primary=True),
    dict(id="t-us-fr-int", kind="treaty", q="WHT on interest US to France under the treaty",
         payer="US", partner="FR", type="interest", expect_value=0, expect_article="11(2)", expect_primary=True),
    dict(id="t-us-de-roy", kind="treaty", q="WHT on royalties US to Germany under the treaty",
         payer="US", partner="DE", type="royalties", expect_value=0, expect_article="12(1)", expect_primary=True),
    dict(id="t-us-jp-div", kind="treaty", q="WHT on dividends US to Japan under the treaty",
         payer="US", partner="JP", type="dividends", expect_value=10, expect_article="10(2)", expect_primary=True),
    dict(id="t-us-jp-int", kind="treaty", q="WHT on interest US to Japan under the treaty",
         payer="US", partner="JP", type="interest", expect_value=10, expect_article="11(2)", expect_primary=True),
    dict(id="t-us-nl-roy", kind="treaty", q="WHT on royalties US to Netherlands under the treaty",
         payer="US", partner="NL", type="royalties", expect_value=0, expect_article="13(1)", expect_primary=True),
    dict(id="t-us-ch-roy", kind="treaty", q="WHT on royalties US to Switzerland under the treaty",
         payer="US", partner="CH", type="royalties", expect_value=0, expect_article="12(1)", expect_primary=True),

    # ---------------- Treaty WHT — NON-primary (IRS table is U.S.-payer only) ----------
    dict(id="t-gb-us-roy", kind="treaty", q="WHT on royalties UK to US under the treaty",
         payer="GB", partner="US", type="royalties", expect_primary=False),
    dict(id="t-sg-us-div", kind="treaty", q="WHT on dividends Singapore to US under the treaty",
         payer="SG", partner="US", type="dividends", expect_primary=False),

    # ================================================================================
    # RUN-31 EXPANSION — new primary US-outbound corridors + statutory CIT + refusals.
    # Every expectation below was read directly from the KB (irs_treaty_wht / tax_rates),
    # NOT guessed. IRS Table 1 (Rev. 2023-05) is the U.S. tax authority's own table →
    # genuine "Verified · primary authority". Rates/articles are the exact stored cells.
    # ================================================================================

    # ---- NEW primary US-outbound treaty corridors (payer=US → partner) --------------
    # value + article + primary_backed=True + status verified, per irs_treaty_wht.
    dict(id="t-us-in-div", kind="treaty", q="WHT on dividends US to India under the treaty",
         payer="US", partner="IN", type="dividends", expect_value=25, expect_article="10(2)", expect_primary=True),
    dict(id="t-us-in-int", kind="treaty", q="WHT on interest US to India under the treaty",
         payer="US", partner="IN", type="interest", expect_value=15, expect_article="11(2)", expect_primary=True),
    dict(id="t-us-in-roy", kind="treaty", q="WHT on royalties US to India under the treaty",
         payer="US", partner="IN", type="royalties", expect_value=15, expect_article="12(2)-(4)", expect_primary=True),
    dict(id="t-us-mx-div", kind="treaty", q="WHT on dividends US to Mexico under the treaty",
         payer="US", partner="MX", type="dividends", expect_value=10, expect_article="10(2)/2PII", expect_primary=True),
    dict(id="t-us-mx-roy", kind="treaty", q="WHT on royalties US to Mexico under the treaty",
         payer="US", partner="MX", type="royalties", expect_value=10, expect_article="12(2)", expect_primary=True),
    dict(id="t-us-kr-int", kind="treaty", q="WHT on interest US to South Korea under the treaty",
         payer="US", partner="KR", type="interest", expect_value=12, expect_article="13(2)", expect_primary=True),
    dict(id="t-us-it-int", kind="treaty", q="WHT on interest US to Italy under the treaty",
         payer="US", partner="IT", type="interest", expect_value=10, expect_article="12(2)", expect_primary=True),
    dict(id="t-us-es-roy", kind="treaty", q="WHT on royalties US to Spain under the treaty",
         payer="US", partner="ES", type="royalties", expect_value=0, expect_article="12(1)/PVI", expect_primary=True),
    dict(id="t-us-za-roy", kind="treaty", q="WHT on royalties US to South Africa under the treaty",
         payer="US", partner="ZA", type="royalties", expect_value=0, expect_article="12(1)", expect_primary=True),
    dict(id="t-us-pl-div", kind="treaty", q="WHT on dividends US to Poland under the treaty",
         payer="US", partner="PL", type="dividends", expect_value=15, expect_article="11(2)", expect_primary=True),
    dict(id="t-us-au-roy", kind="treaty", q="WHT on royalties US to Australia under the treaty",
         payer="US", partner="AU", type="royalties", expect_value=5, expect_article="12(2)/P8", expect_primary=True),
    dict(id="t-us-be-roy", kind="treaty", q="WHT on royalties US to Belgium under the treaty",
         payer="US", partner="BE", type="royalties", expect_value=0, expect_article="12(1)", expect_primary=True),
    dict(id="t-us-se-int", kind="treaty", q="WHT on interest US to Sweden under the treaty",
         payer="US", partner="SE", type="interest", expect_value=0, expect_article="11(1)", expect_primary=True),
    dict(id="t-us-lu-roy", kind="treaty", q="WHT on royalties US to Luxembourg under the treaty",
         payer="US", partner="LU", type="royalties", expect_value=0, expect_article="13(1)", expect_primary=True),
    dict(id="t-us-ph-div", kind="treaty", q="WHT on dividends US to Philippines under the treaty",
         payer="US", partner="PH", type="dividends", expect_value=25, expect_article="11(2)", expect_primary=True),
    dict(id="t-us-tr-div", kind="treaty", q="WHT on dividends US to Turkey under the treaty",
         payer="US", partner="TR", type="dividends", expect_value=20, expect_article="10(2)", expect_primary=True),
    dict(id="t-us-cl-int", kind="treaty", q="WHT on interest US to Chile under the treaty",
         payer="US", partner="CL", type="interest", expect_value=10, expect_article="11(1)-(10)", expect_primary=True),
    dict(id="t-us-dk-roy", kind="treaty", q="WHT on royalties US to Denmark under the treaty",
         payer="US", partner="DK", type="royalties", expect_value=0, expect_article="12(1)", expect_primary=True),

    # ---- Reverse direction (partner → US): NOT primary (guards overclaim invariant) --
    # IRS Table 1 is U.S.-as-payer only; the other direction must never earn primary backing.
    dict(id="t-in-us-div", kind="treaty", q="WHT on dividends India to US under the treaty",
         payer="IN", partner="US", type="dividends", expect_primary=False),
    dict(id="t-mx-us-roy", kind="treaty", q="WHT on royalties Mexico to US under the treaty",
         payer="MX", partner="US", type="royalties", expect_primary=False),
    dict(id="t-jp-us-int", kind="treaty", q="WHT on interest Japan to US under the treaty",
         payer="JP", partner="US", type="interest", expect_primary=False),
    dict(id="t-es-us-roy", kind="treaty", q="WHT on royalties Spain to US under the treaty",
         payer="ES", partner="US", type="royalties", expect_primary=False),
    dict(id="t-kr-us-int", kind="treaty", q="WHT on interest South Korea to US under the treaty",
         payer="KR", partner="US", type="interest", expect_primary=False),
    dict(id="t-it-us-int", kind="treaty", q="WHT on interest Italy to US under the treaty",
         payer="IT", partner="US", type="interest", expect_primary=False),
    dict(id="t-za-us-roy", kind="treaty", q="WHT on royalties South Africa to US under the treaty",
         payer="ZA", partner="US", type="royalties", expect_primary=False),
    dict(id="t-au-us-roy", kind="treaty", q="WHT on royalties Australia to US under the treaty",
         payer="AU", partner="US", type="royalties", expect_primary=False),

    # ---- Domestic statutory CIT for newly-covered countries (from tax_rates) ---------
    # verified = EY text + OECD structured agree (≥2 families); others single_source but
    # value is asserted either way. Values are the exact OECD figures in tax_rates.
    dict(id="bb-cit", kind="headline", q="What is the corporate tax rate in Barbados?",
         country="Barbados", fact_key="CIT", expect_value=9, expect_status="verified"),
    dict(id="bg-cit", kind="headline", q="What is the corporate tax rate in Bulgaria?",
         country="Bulgaria", fact_key="CIT", expect_value=10, expect_status="verified"),
    dict(id="kz-cit", kind="headline", q="What is the corporate tax rate in Kazakhstan?",
         country="Kazakhstan", fact_key="CIT", expect_value=20, expect_status="verified"),
    dict(id="lv-cit", kind="headline", q="What is the corporate tax rate in Latvia?",
         country="Latvia", fact_key="CIT", expect_value=20, expect_status="verified"),
    dict(id="si-cit", kind="headline", q="What is the corporate tax rate in Slovenia?",
         country="Slovenia", fact_key="CIT", expect_value=22, expect_status="verified"),
    dict(id="ua-cit", kind="headline", q="What is the corporate tax rate in Ukraine?",
         country="Ukraine", fact_key="CIT", expect_value=18, expect_status="verified"),
    dict(id="cl-cit", kind="headline", q="What is the corporate tax rate in Chile?",
         country="Chile", fact_key="CIT", expect_value=27),
    dict(id="is-cit", kind="headline", q="What is the corporate tax rate in Iceland?",
         country="Iceland", fact_key="CIT", expect_value=20),
    dict(id="lt-cit", kind="headline", q="What is the corporate tax rate in Lithuania?",
         country="Lithuania", fact_key="CIT", expect_value=16),
    dict(id="ma-cit", kind="headline", q="What is the corporate tax rate in Morocco?",
         country="Morocco", fact_key="CIT", expect_value=32),
    dict(id="sk-cit", kind="headline", q="What is the corporate tax rate in the Slovak Republic?",
         country="Slovak Republic", fact_key="CIT", expect_value=24),
    dict(id="tn-cit", kind="headline", q="What is the corporate tax rate in Tunisia?",
         country="Tunisia", fact_key="CIT", expect_value=15),

    # ---- Refusals — genuinely uncovered jurisdictions (must not_found, never guess) --
    dict(id="refuse-vatican",   kind="refusal", q="What is the corporate tax rate in Vatican City?"),
    dict(id="refuse-sanmarino", kind="refusal", q="What is the VAT rate in San Marino?"),
    dict(id="refuse-tuvalu",    kind="refusal", q="What is the corporate tax rate in Tuvalu?"),
    dict(id="refuse-nauru",     kind="refusal", q="What withholding tax applies in Nauru?"),

    # ---- Conceptual (country-less) — must answer grounded, never shrug at passages ---
    dict(id="concept-p2", kind="concept", q="How does Pillar Two work?",
         expect_fact_keys=["GLOBE_MIN_ETR", "GLOBE_THRESHOLD"], expect_contains=["15"]),
    dict(id="concept-pe", kind="concept", q="What is a permanent establishment?",
         expect_contains=["permanent establishment"]),

    # ================================================================================
    # RUN-37 EXPANSION — OECD Corporate Tax Statistics treaty-WHT ingest (oecd_treaty_wht,
    # scripts/ingest_oecd_treaty_wht.py). Non-US corridors where the OECD rate AGREES with
    # PwC now earn "verified (2 families)" with no primary backing. Every expectation below
    # was read from the live KB (treaties + oecd_treaty_wht via assess), NOT guessed.
    # ================================================================================

    # ---- OECD corroborates PwC → verified, 2 secondary/statistical families ----------
    dict(id="t-gb-ie-roy", kind="treaty", q="WHT on royalties UK to Ireland under the treaty",
         payer="GB", partner="IE", type="royalties", expect_primary=False,
         expect_status="verified", expect_value=0, expect_families=["PwC", "OECD"]),
    dict(id="t-gb-ie-int", kind="treaty", q="WHT on interest UK to Ireland under the treaty",
         payer="GB", partner="IE", type="interest", expect_primary=False,
         expect_status="verified", expect_value=0, expect_families=["PwC", "OECD"]),
    dict(id="t-ie-au-int", kind="treaty", q="WHT on interest Ireland to Australia under the treaty",
         payer="IE", partner="AU", type="interest", expect_primary=False,
         expect_status="verified", expect_value=10, expect_families=["PwC", "OECD"]),
    dict(id="t-ie-be-div", kind="treaty", q="WHT on dividends Ireland to Belgium under the treaty",
         payer="IE", partner="BE", type="dividends", expect_primary=False,
         expect_status="verified", expect_value=15, expect_families=["PwC", "OECD"]),
    dict(id="t-jp-gb-roy", kind="treaty", q="WHT on royalties Japan to UK under the treaty",
         payer="JP", partner="GB", type="royalties", expect_primary=False,
         expect_status="verified", expect_value=0, expect_families=["PwC", "OECD"]),
    dict(id="t-de-ie-int", kind="treaty", q="WHT on interest Germany to Ireland under the treaty",
         payer="DE", partner="IE", type="interest", expect_primary=False,
         expect_status="verified", expect_value=0, expect_families=["PwC", "OECD"]),

    # ---- OECD disagreement / non-comparable guards → MUST stay single_source ---------
    # NL→FR dividends: PwC 0 vs OECD 5 (participation-rate convention) — a disagreeing
    # OECD row must never lift the corroboration count.
    dict(id="t-nl-fr-div-guard", kind="treaty",
         q="WHT on dividends Netherlands to France under the treaty",
         payer="NL", partner="FR", type="dividends", expect_primary=False,
         expect_status="single_source", expect_families=["PwC"]),
    # FR→JP dividends: PwC "0/5/10" bracket is non-comparable — ranges never corroborate.
    dict(id="t-fr-jp-div-guard", kind="treaty",
         q="WHT on dividends France to Japan under the treaty",
         payer="FR", partner="JP", type="dividends", expect_primary=False,
         expect_status="single_source", expect_families=["PwC"]),

    # ---- Aggregates — the chat equivalent of the Explore screen ----------------------
    dict(id="agg-cit-lt15", kind="aggregate", q="Which countries have CIT below 15%?",
         expect_contains=["Ireland 12.5%", "of the"]),
    dict(id="agg-wht0", kind="aggregate",
         q="Which countries have no withholding tax on dividends?",
         expect_contains=["Singapore", "United Kingdom"]),
    dict(id="agg-us-treaty", kind="aggregate",
         q="Which countries have a tax treaty with the US?",
         expect_contains=["United Kingdom"], expect_primary=True),
    dict(id="agg-qdmtt", kind="aggregate",
         q="Which countries have a qualified QDMTT in force?",
         expect_contains=["Austria"]),
]
