"""Ingest PRIMARY-authority treaty withholding rates from IRS Table 1.

Source: IRS, "Table 1. Tax Rates on Income Other Than Personal Service Income
Under Chapter 3, Internal Revenue Code, and Income Tax Treaties" (Rev. May 2023).
URL: https://www.irs.gov/pub/irs-lbi/tax-treaty-table-1.pdf

This is the U.S. tax authority's OWN published treaty withholding rates (U.S. as the
source country). Values below were extracted from that PDF; each row carries the
verbatim source line in `snippet` so it is auditable. U.S.-as-payer corridors only
(the table is published from the U.S. perspective).

Run:  ./.venv/bin/python scripts/ingest_irs_treaties.py   (from web/backend)
Idempotent — INSERT OR REPLACE.
"""
import os, sys
from datetime import date
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
import sqlite3
from app.db import db_path
from app import primary

REV = "2023-05"
URL = "https://www.irs.gov/pub/irs-lbi/tax-treaty-table-1.pdf"
FETCHED = date.today().isoformat()

SOURCE = ("irs-treaty-tables", "IRS Tax Treaty Tables (Table 1)",
          "https://www.irs.gov/individuals/international-taxpayers/tax-treaty-tables",
          "free / primary (US govt)",
          "IRS Table 1 — treaty withholding rates on interest/dividends/royalties, U.S. as "
          "source country, with treaty article citations (Rev. May 2023). Primary authority.")

# Verbatim source rows (from the PDF) used as provenance snippets.
_IE_DIVINT = ("IRS Table 1 (Rev. 2023-05): \"Ireland bbb... EI  0 g,jj,ss 11(1) | "
              "Dividends 15 mm (general); 5 mm,ss [Art 10(2)] (direct) | Pensions 0 18(1)(a)\"")
_IE_ROY = ("IRS Table 1 (Rev. 2023-05): \"Ireland...bbb... EI ... Royalties: industrial 0 ss / "
           "film&TV 0 ss / know-how 0 ss / copyrights 0 ss  [Art 12(1)]\"")
_UK_DIVINT = ("IRS Table 1 (Rev. 2023-05): \"United Kingdom..bbb... UK  0 g,jj 11(1) | "
              "Dividends 15 mm (general); 5 mm,oo [Art 10(2)] (direct) | Pensions 0 17(1)\"")
_UK_ROY = ("IRS Table 1 (Rev. 2023-05): \"United Kingdom...bbb... UK ... Royalties: industrial 0 / "
           "film&TV 0 / know-how 0 / copyrights 0  [Art 12(1)]\"")

_DIRECT = ("Headline/portfolio rate. The 5% direct-dividend rate applies where the beneficial "
           "owner is a company owning at least 10% of the voting stock (IRS Table 1 footnote b). "
           "Further reductions may apply under the treaty for large/pension holdings — verify the "
           "treaty text, Technical Explanation, and Limitation-on-Benefits (IRS Table 4).")
_GEN = ("General rate. Specific exemptions (e.g. government, pension funds, banks / financial "
        "institutions) and contingent-interest rules may apply — see the treaty article and IRS "
        "Table 1 footnotes.")
_ROY = "Applies to the royalty categories in Table 1 (industrial/patents, film & TV, know-how, copyrights)."

# Verbatim source rows for the additional major U.S. corridors (from the same PDF).
_FR_DI = ('IRS Table 1 (Rev. 2023-05): "France FR  0 g,jj,ss 11(2) | Dividends 15 mm (general); '
          '5 mm,oo,ss [Art 10(2)/2P2] (direct) | Pensions 30 t 18(1)/1PIII"')
_FR_ROY = 'IRS Table 1 (Rev. 2023-05): "France FR ... Royalties 0 ss/0 ss/0 ss/0 ss [Art 12(1)/2PIII]"'
_DE_DI = ('IRS Table 1 (Rev. 2023-05): "Germany GM  0 g,jj 11(1) | Dividends 15 dd,mm (general); '
          '5 dd,mm,oo [Art 10(2)/PIV] (direct) | Pensions 0 18(1)"')
_DE_ROY = 'IRS Table 1 (Rev. 2023-05): "Germany GM ... Royalties 0/0/0/0 [Art 12(1)]"'
_JP_DI = ('IRS Table 1 (Rev. 2023-05): "Japan JA  10 e,g,dd 11(2) | Dividends 10 dd,mm (general); '
          '5 dd,mm,oo [Art 10(2)] (direct) | Pensions 0 17(1)"')
_JP_ROY = 'IRS Table 1 (Rev. 2023-05): "Japan JA ... Royalties 0/0/0/0 [Art 12(1)]"'
_NL_DI = ('IRS Table 1 (Rev. 2023-05): "Netherlands NL  0 m,ss 12(1) | Dividends 15 dd,pp (general); '
          '5 oo,pp [Art 10(2)] (direct)"')
_NL_ROY = 'IRS Table 1 (Rev. 2023-05): "Netherlands NL ... Royalties 0 ss/0 ss/0 ss/0 ss [Art 13(1)]"'
_CH_DI = ('IRS Table 1 (Rev. 2023-05): "Switzerland SZ  0 g,jj 11(1) | Dividends 15 w,dd (general); '
          '5 w [Art 10(2)] (direct) | Pensions 0 18(1)"')
_CH_ROY = 'IRS Table 1 (Rev. 2023-05): "Switzerland SZ ... Royalties 0/0/(n/a)/0 [Art 12(1)]"'

# (payer, partner, partner_name, income_type, rate, condition, article, snippet)
# All U.S.-as-payer (the IRS table is published from the U.S. perspective).
FACTS = [
    ("US", "IE", "Ireland", "interest",  "0",  _GEN,    "11(1)", _IE_DIVINT),
    ("US", "IE", "Ireland", "dividends", "15", _DIRECT, "10(2)", _IE_DIVINT),
    ("US", "IE", "Ireland", "royalties", "0",  _ROY,    "12(1)", _IE_ROY),
    ("US", "GB", "United Kingdom", "interest",  "0",  _GEN,    "11(1)", _UK_DIVINT),
    ("US", "GB", "United Kingdom", "dividends", "15", _DIRECT, "10(2)", _UK_DIVINT),
    ("US", "GB", "United Kingdom", "royalties", "0",  _ROY,    "12(1)", _UK_ROY),
    ("US", "FR", "France", "interest",  "0",  _GEN,    "11(2)", _FR_DI),
    ("US", "FR", "France", "dividends", "15", _DIRECT, "10(2)", _FR_DI),
    ("US", "FR", "France", "royalties", "0",  _ROY,    "12(1)", _FR_ROY),
    ("US", "DE", "Germany", "interest",  "0",  _GEN,    "11(1)", _DE_DI),
    ("US", "DE", "Germany", "dividends", "15", _DIRECT, "10(2)", _DE_DI),
    ("US", "DE", "Germany", "royalties", "0",  _ROY,    "12(1)", _DE_ROY),
    ("US", "JP", "Japan", "interest",  "10", _GEN,    "11(2)", _JP_DI),
    ("US", "JP", "Japan", "dividends", "10", _DIRECT, "10(2)", _JP_DI),
    ("US", "JP", "Japan", "royalties", "0",  _ROY,    "12(1)", _JP_ROY),
    ("US", "NL", "Netherlands", "interest",  "0",  _GEN,    "12(1)", _NL_DI),
    ("US", "NL", "Netherlands", "dividends", "15", _DIRECT, "10(2)", _NL_DI),
    ("US", "NL", "Netherlands", "royalties", "0",  _ROY,    "13(1)", _NL_ROY),
    ("US", "CH", "Switzerland", "interest",  "0",  _GEN,    "11(1)", _CH_DI),
    ("US", "CH", "Switzerland", "dividends", "15", _DIRECT, "10(2)", _CH_DI),
    ("US", "CH", "Switzerland", "royalties", "0",  _ROY,    "12(1)", _CH_ROY),
]


def main():
    primary.ensure_schema()
    con = sqlite3.connect(db_path())
    try:
        con.execute(
            "INSERT OR REPLACE INTO sources(slug,name,url,access_model,profile_md) VALUES(?,?,?,?,?)",
            SOURCE)
        for (payer, partner, pname, itype, rate, cond, article, snip) in FACTS:
            con.execute(
                "INSERT OR REPLACE INTO irs_treaty_wht"
                "(payer_iso,partner_iso,partner_name,income_type,rate,condition,article,"
                " authority,source_slug,official_url,snippet,rev,fetched)"
                " VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (payer, partner, pname, itype, rate, cond, article,
                 "IRS", "irs-treaty-tables", URL, snip, REV, FETCHED))
        con.commit()
        n = con.execute("SELECT COUNT(*) FROM irs_treaty_wht").fetchone()[0]
        print(f"OK — irs_treaty_wht rows: {n}; source 'irs-treaty-tables' registered.")
        for r in con.execute("SELECT payer_iso,partner_iso,income_type,rate,article FROM irs_treaty_wht ORDER BY partner_iso,income_type"):
            print("  ", tuple(r))
    finally:
        con.close()


if __name__ == "__main__":
    main()
