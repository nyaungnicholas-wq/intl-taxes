"""Map a source slug to its INDEPENDENT publisher family (for corroboration).

Two pieces of evidence corroborate a fact only if they come from DIFFERENT
families. Our own derived notes (country pages, synthesis) are NOT independent —
they're excluded from the corroboration count.
"""
FAMILY = {
    "pwc-tax-summaries": "PwC",
    "ey-tax-guides": "EY",
    "oecd": "OECD",
    "imf": "IMF",
    "worldbank": "World Bank",
    "deloitte-dits": "Deloitte",
    "kpmg-tax": "KPMG",
    "ibfd": "IBFD",
    # Free, independent corroborating sources.
    "tax-foundation": "Tax Foundation",
    "eurostat": "Eurostat",
    "ictd": "ICTD",
    # Aggregator that compiles official rates (cites primary sources per country);
    # used to backfill social-security rates where the primary guides don't give a
    # clean combined figure.
    "trading-economics": "Trading Economics",
    # PRIMARY authority: the U.S. tax authority's own published treaty WHT rates.
    "irs-treaty-tables": "IRS",
    # EU primary law: Court of Justice of the EU judgments and the official EU
    # legislation database. Display names only — tiering is intentionally left
    # unchanged (they are not added to PRIMARY/corroboration semantics here).
    "cjeu": "CJEU",
    "eurlex": "EUR-Lex",
}
# Authoritativeness tier (for display only).
# Eurostat (EU statistical office) and ICTD (IGO-backed research dataset) are
# governmental / IGO-research bodies; Tax Foundation is an independent think tank.
OFFICIAL = {"OECD", "IMF", "World Bank", "Eurostat", "ICTD"}
DERIVED = {"synthesized", "synthesis"}  # our notes — never count toward corroboration

# --- Source TIER (honesty about WHAT a corroboration actually proves) -------------
# A figure is only "verified against primary authority" when a PRIMARY family backs
# it. We have NO primary tax-law sources yet (statutes, official tax-authority
# guidance, or treaty text from IRS/HMRC/CRA/ATO/government gazettes), so today the
# strongest honest claim is "corroborated across independent secondary sources".
# SECONDARY = commercial professional summaries (Big-4 etc.); STATISTICAL = official
# statistical / IGO datasets + think tanks (good for context, not primary law).
PRIMARY = {"IRS"}  # gov / statute / treaty text — IRS Table 1 treaty WHT (US tax authority). Unlocks a true "Verified".
SECONDARY = {"PwC", "EY", "Deloitte", "KPMG", "IBFD"}
STATISTICAL = {"OECD", "IMF", "World Bank", "Eurostat", "ICTD", "Tax Foundation", "Trading Economics"}


def tier_of(family):
    """'primary' | 'secondary' | 'statistical' | 'other' for a publisher family."""
    if family in PRIMARY:
        return "primary"
    if family in SECONDARY:
        return "secondary"
    if family in STATISTICAL:
        return "statistical"
    return "other"


def is_primary(family):
    """True only for genuine primary tax-law authority (none ingested yet)."""
    return family in PRIMARY


def any_primary(families):
    return any(f in PRIMARY for f in (families or []))

# Sources excluded by the user — never surfaced in answers, citations, or the sources list.
EXCLUDED = {"deloitte-dits", "kpmg-tax", "ibfd"}

def family_of(slug):
    return FAMILY.get(slug)  # None for derived / unknown

def is_excluded(slug):
    return slug in EXCLUDED
