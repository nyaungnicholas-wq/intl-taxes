"""Ingest ADDITIONAL PRIMARY-authority treaty withholding corridors from IRS Table 1.

Same source as ingest_irs_treaties.py (the first 7 corridors):
  IRS, "Table 1. Tax Rates on Income Other Than Personal Service Income Under
  Chapter 3, Internal Revenue Code, and Income Tax Treaties" (Rev. May 2023).
  URL: https://www.irs.gov/pub/irs-lbi/tax-treaty-table-1.pdf

This script adds every ADDITIONAL U.S.-as-payer partner country whose interest /
dividend / royalty rows in that same validated PDF are UNAMBIGUOUS. It is additive
and idempotent (INSERT OR REPLACE keyed on payer/partner/income_type) — the original
7 corridors (IE, GB, FR, DE, JP, NL, CH) are already ingested and are left untouched.

STRICT inclusion rules (an ambiguous cell => that income-type row is SKIPPED, with a
reason recorded in SKIPS below — never invented, mirroring how Canada was skipped):
  * interest   — include only a single clean numeric headline rate. Skip if the rate
                 is a fraction rendered with the ½ glyph (17½, 12½), if the article is
                 a Roman-numeral (old-convention) citation, if the interest article is
                 split across protocols so the headline is not a single article, or if
                 the rate is the 30% no-treaty statutory fallback.
  * dividends  — include only when BOTH the general and the direct-dividend rates are
                 clean numerics. Skip if either is fractional, or if the general rate is
                 the 30% statutory fallback (i.e. the treaty grants no dividend reduction).
  * royalties  — the four Table-1 royalty columns (patents/industrial, film & TV,
                 know-how/other-industrial, copyrights). Include only when ALL FOUR are
                 the SAME clean numeric rate. Skip if any column is "n/a u", if the four
                 differ (non-uniform), or if the article is Roman-numeral.

Every row carries the verbatim Table-1 line in `snippet` (provenance) and the treaty
ARTICLE citation, so each figure is auditable against the official PDF at official_url.

Run:  ./.venv/bin/python scripts/ingest_irs_treaties_extra.py   (from web/backend)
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

# Reusable condition strings (same wording family as the original ingest).
_DIRECT = ("Direct-dividend rate. The reduced rate applies where the beneficial owner is a "
           "company owning the required percentage (generally 10%) of the voting stock (IRS "
           "Table 1 footnotes a, b). Further treaty reductions/exemptions (pension funds, large "
           "holdings) may apply — verify the treaty text, Technical Explanation and Limitation-on-"
           "Benefits (IRS Table 4).")
_GEN = ("General rate paid by U.S. obligors. Specific exemptions (government, pension funds, "
        "banks/financial institutions) and contingent-interest rules may apply — see the treaty "
        "article and IRS Table 1 footnotes.")
_ROY = ("Applies uniformly to the four Table-1 royalty categories (industrial/patents, film & TV, "
        "know-how/other-industrial, copyrights). See the treaty article and IRS Table 1 footnotes.")

# Per-corridor VERBATIM Table-1 source rows (transcribed from the PDF).
# Interest/Dividends rows are from Table-1 pages 1-3; Royalties rows from pages 4-5.
SNIP = {
 "AU": 'IRS Table 1 (Rev. 2023-05): "Australia AS  Interest 10 g,jj,nn 11(2)/P7 | Dividends 15 mm (general); 5 mm,oo [10(2)/P6] (direct) | Royalties 5/5/5/5 [12(2)/P8]"',
 "AT": 'IRS Table 1 (Rev. 2023-05): "Austria AU  Interest 0 g,jj,ss 11(1) | Dividends 15 w (general); 5 w [10(2)] (direct) | Royalties 0 ss/0 ss/10 ss/0 ss [12(1),(2)]"',
 "BD": 'IRS Table 1 (Rev. 2023-05): "Bangladesh BG  Interest 10 g,bb,jj 11(2) | Dividends 15 mm (general); 10 mm [10(2)] (direct) | Royalties 10/10/10/10 [12(2)]"',
 "BB": 'IRS Table 1 (Rev. 2023-05): "Barbados BB  Dividends 15 w rr (general); 5 w,rr [10(2)/1PIII(1);2PII(6)] (direct) | Royalties 5 rr/5 rr/5 rr/5 rr [12(2)/1PV;2PII(6)]"',
 "BE": 'IRS Table 1 (Rev. 2023-05): "Belgium BE  Interest 0 g,jj,ss 11(1) | Dividends 15 dd,mm (general); 5 dd,mm,oo [10(2)] (direct) | Royalties 0 ss/0 ss/0 ss/0 ss [12(1)]"',
 "BG": 'IRS Table 1 (Rev. 2023-05): "Bulgaria BU  Interest 5 g,dd,jj,z 11(1)-(3) | Dividends 10 dd,mm (general); 5 dd,mm [10(2)] (direct) | Royalties 5/5/5/5 [12(2)/P5(7)]"',
 "CL": 'IRS Table 1 (Rev. 2023-05): "Chile CI  Interest 10 z 11(1)-(10) | Dividends 15 (general); 15 z [10(2)] (direct) | Royalties 10/10/10/10 [12(1)-(6)]"',
 "CY": 'IRS Table 1 (Rev. 2023-05): "Cyprus CY  Interest 10 z 13(2) | Dividends 15 (general); 5 [12(2)] (direct) | Royalties 0/0/0/0 [14(1)]"',
 "CZ": 'IRS Table 1 (Rev. 2023-05): "Czech Republic EZ  Interest 0 g 11(1) | Dividends 15 w (general); 5 w [10(2)] (direct)"',
 "DK": 'IRS Table 1 (Rev. 2023-05): "Denmark DA  Interest 0 g,jj 11(1) | Dividends 15 dd,mm (general); 5 dd,mm,oo [10(2)/PII] (direct) | Royalties 0/0/0/0 [12(1)]"',
 "EG": 'IRS Table 1 (Rev. 2023-05): "Egypt EG  Interest 15 z 12(2) | Dividends 15 (general); 5 [11(2)] (direct)"',
 "EE": 'IRS Table 1 (Rev. 2023-05): "Estonia EN  Interest 10 g,jj,z 11(2) | Dividends 15 w (general); 5 w [10(2)] (direct) | Royalties 10/10/10/10 [12(2)]"',
 "FI": 'IRS Table 1 (Rev. 2023-05): "Finland FI  Interest 0 g,jj 11(1)/PIV | Dividends 15 dd,mm (general); 5 dd,mm,oo [10(2)/PIII] (direct) | Royalties 0/0/0/0 [12(1)]"',
 "IS": 'IRS Table 1 (Rev. 2023-05): "Iceland IC  Interest 0 g,jj,ss 11(1) | Dividends 15 dd,mm (general); 5 dd,mm,ss [10(2)] (direct)"',
 "IN": 'IRS Table 1 (Rev. 2023-05): "India IN  Interest 15 z 11(2) | Dividends 25 w (general); 15 w [10(2)] (direct) | Royalties 15 x/15 x/15 x/15 x [12(2)-(4)]"',
 "ID": 'IRS Table 1 (Rev. 2023-05): "Indonesia ID  Interest 10 z 12(2)/P2 | Dividends 15 (general); 10 [11(2)/P1] (direct) | Royalties 10/10/10/10 [13(2)/P34]"',
 "IT": 'IRS Table 1 (Rev. 2023-05): "Italy IT  Interest 10 g,h 12(2) | Dividends 15 mm (general); 5 mm [10(2)] (direct)"',
 "JM": 'IRS Table 1 (Rev. 2023-05): "Jamaica JM  Dividends 15 (general); 10 [10(2)/P2] (direct) | Royalties 10/10/10/10 [12(2)]"',
 "KZ": 'IRS Table 1 (Rev. 2023-05): "Kazakhstan KZ  Interest 10 g,z 11(2) | Dividends 15 ff (general); 5 ff [10(2)] (direct) | Royalties 10/10/10/10 [12(2)]"',
 "KR": 'IRS Table 1 (Rev. 2023-05): "Korea, South KS  Interest 12 z 13(2) | Dividends 15 (general); 10 [12(2)] (direct)"',
 "LV": 'IRS Table 1 (Rev. 2023-05): "Latvia LG  Interest 10 g,jj,z 11(2) | Dividends 15 w (general); 5 w [10(2)] (direct) | Royalties 10/10/10/10 [12(2)]"',
 "LT": 'IRS Table 1 (Rev. 2023-05): "Lithuania LH  Interest 10 g,z,jj 11(2) | Dividends 15 w (general); 5 w [10(2)] (direct) | Royalties 10/10/10/10 [12(2)]"',
 "LU": 'IRS Table 1 (Rev. 2023-05): "Luxembourg LU  Interest 0 g,jj 12(1) | Dividends 15 w (general); 5 w [10(2)] (direct) | Royalties 0 ss/0 ss/0 ss/0 ss [13(1)]"',
 "MT": 'IRS Table 1 (Rev. 2023-05): "Malta MT  Interest 10 g,jj,ss,z 11(2) | Dividends 15 dd,mm (general); 5 dd,mm,ss [10(2)] (direct) | Royalties 10 ss/10 ss/10 ss/10 ss [12(2)]"',
 "MX": 'IRS Table 1 (Rev. 2023-05): "Mexico MX  Interest 15 g,dd,hh 11(2) | Dividends 10 dd,mm (general); 5 dd,mm,oo [10(2)/2PII] (direct) | Royalties 10/10/10/10 [12(2)]"',
 "MA": 'IRS Table 1 (Rev. 2023-05): "Morocco MO  Interest 15 z 11(2) | Dividends 15 (general); 10 [10(2)] (direct) | Royalties 10/10/10/10 [12(2)]"',
 "NZ": 'IRS Table 1 (Rev. 2023-05): "New Zealand NZ  Interest 10 g,jj,z 11(2)/PVII | Dividends 15 mm (general); 5 mm,oo [10(2)/PVI] (direct) | Royalties 5/5/5/5 [12(2)/PVIII]"',
 "NO": 'IRS Table 1 (Rev. 2023-05): "Norway NO  Interest 0 s 9/PV | Dividends 15 (general); 15 [8(2)/PIV(1)] (direct)"',
 "PH": 'IRS Table 1 (Rev. 2023-05): "Philippines RP  Interest 15 z 12(2) | Dividends 25 (general); 20 [11(2)] (direct) | Royalties 15 vv/15 vv/15 vv/15 vv [13(2)]"',
 "PL": 'IRS Table 1 (Rev. 2023-05): "Poland PL  Interest 0 12(1) | Dividends 15 (general); 5 [11(2)] (direct) | Royalties 10/10/10/10 [13(2)]"',
 "PT": 'IRS Table 1 (Rev. 2023-05): "Portugal PO  Interest 10 g,jj,z 11(2) | Dividends 15 w (general); 5 w [10(2),(3)] (direct) | Royalties 10/10/10/10 [13(2)]"',
 "RO": 'IRS Table 1 (Rev. 2023-05): "Romania RO  Interest 10 z 11(2) | Dividends 10 (general); 10 [10(2)] (direct)"',
 "SK": 'IRS Table 1 (Rev. 2023-05): "Slovak Republic LO  Interest 0 g 11(1) | Dividends 15 w (general); 5 w [10(2)] (direct)"',
 "SI": 'IRS Table 1 (Rev. 2023-05): "Slovenia SI  Interest 5 g,z,jj 11(2) | Dividends 15 mm (general); 5 mm [10(2)] (direct) | Royalties 5/5/5/5 [12(1)]"',
 "ZA": 'IRS Table 1 (Rev. 2023-05): "South Africa SF  Interest 0 g,jj 11(1) | Dividends 15 w (general); 5 w [10(2)] (direct) | Royalties 0/0/0/0 [12(1)]"',
 "ES": 'IRS Table 1 (Rev. 2023-05): "Spain SP  Interest 0 g,jj,zz 11(2)/PV | Dividends 15 dd,mm (general); 5 dd,mm,oo,zz [10(2)/PIV] (direct) | Royalties 0 zz/0 zz/0 zz/0 zz [12(1)/PVI]"',
 "SE": 'IRS Table 1 (Rev. 2023-05): "Sweden SW  Interest 0 g,jj 11(1) | Dividends 15 dd,mm (general); 5 dd,mm,oo [10(2)/PIV] (direct) | Royalties 0/0/0/0 [12(1)]"',
 "TH": 'IRS Table 1 (Rev. 2023-05): "Thailand TH  Interest 15 g,z 11(2) | Dividends 15 w (general); 10 w [10(2)] (direct)"',
 "TN": 'IRS Table 1 (Rev. 2023-05): "Tunisia TS  Interest 15 z 11(2) | Dividends 20 w (general); 14 w [10(2)] (direct) | Royalties 15/15/15/15 [12(2)-(3)]"',
 "TR": 'IRS Table 1 (Rev. 2023-05): "Turkey TU  Interest 15 g,z,jj 11(2) | Dividends 20 w (general); 15 w [10(2)] (direct) | Royalties 10/10/10/10 [12(2)]"',
 "UA": 'IRS Table 1 (Rev. 2023-05): "Ukraine UP  Interest 0 g 11(1) | Dividends 15 ff (general); 5 ff [10(2)] (direct) | Royalties 10/10/10/10 [12(2)]"',
 "VE": 'IRS Table 1 (Rev. 2023-05): "Venezuela VE  Interest 10 g,jj,z,ll 11(2) | Dividends 15 mm (general); 5 mm [10(2)] (direct) | Royalties 10/10/10/10 [12(2)]"',
}

# (partner_iso, partner_name, income_type, rate, condition, article)
# All payer = US (IRS Table 1 is published from the U.S.-as-source perspective).
FACTS = [
 ("AU","Australia","interest","10",_GEN,"11(2)/P7"),
 ("AU","Australia","dividends","15",_DIRECT,"10(2)/P6"),
 ("AU","Australia","royalties","5",_ROY,"12(2)/P8"),
 ("AT","Austria","interest","0",_GEN,"11(1)"),
 ("AT","Austria","dividends","15",_DIRECT,"10(2)"),
 # AT royalties non-uniform (0/0/10/0) -> skipped.
 ("BD","Bangladesh","interest","10",_GEN,"11(2)"),
 ("BD","Bangladesh","dividends","15",_DIRECT,"10(2)"),
 ("BD","Bangladesh","royalties","10",_ROY,"12(2)"),
 # BB interest article split across protocols -> skipped.
 ("BB","Barbados","dividends","15",_DIRECT,"10(2)/1PIII(1);2PII(6)"),
 ("BB","Barbados","royalties","5",_ROY,"12(2)/1PV;2PII(6)"),
 ("BE","Belgium","interest","0",_GEN,"11(1)"),
 ("BE","Belgium","dividends","15",_DIRECT,"10(2)"),
 ("BE","Belgium","royalties","0",_ROY,"12(1)"),
 ("BG","Bulgaria","interest","5",_GEN,"11(1)-(3)"),
 ("BG","Bulgaria","dividends","10",_DIRECT,"10(2)"),
 ("BG","Bulgaria","royalties","5",_ROY,"12(2)/P5(7)"),
 ("CL","Chile","interest","10",_GEN,"11(1)-(10)"),
 ("CL","Chile","dividends","15",_DIRECT,"10(2)"),
 ("CL","Chile","royalties","10",_ROY,"12(1)-(6)"),
 ("CY","Cyprus","interest","10",_GEN,"13(2)"),
 ("CY","Cyprus","dividends","15",_DIRECT,"12(2)"),
 ("CY","Cyprus","royalties","0",_ROY,"14(1)"),
 ("CZ","Czech Republic","interest","0",_GEN,"11(1)"),
 ("CZ","Czech Republic","dividends","15",_DIRECT,"10(2)"),
 # CZ royalties non-uniform (10/10/0/0) -> skipped.
 ("DK","Denmark","interest","0",_GEN,"11(1)"),
 ("DK","Denmark","dividends","15",_DIRECT,"10(2)/PII"),
 ("DK","Denmark","royalties","0",_ROY,"12(1)"),
 ("EG","Egypt","interest","15",_GEN,"12(2)"),
 ("EG","Egypt","dividends","15",_DIRECT,"11(2)"),
 # EG royalties non-uniform + n/a u -> skipped.
 ("EE","Estonia","interest","10",_GEN,"11(2)"),
 ("EE","Estonia","dividends","15",_DIRECT,"10(2)"),
 ("EE","Estonia","royalties","10",_ROY,"12(2)"),
 ("FI","Finland","interest","0",_GEN,"11(1)/PIV"),
 ("FI","Finland","dividends","15",_DIRECT,"10(2)/PIII"),
 ("FI","Finland","royalties","0",_ROY,"12(1)"),
 ("IS","Iceland","interest","0",_GEN,"11(1)"),
 ("IS","Iceland","dividends","15",_DIRECT,"10(2)"),
 # IS royalties non-uniform (5/0/5/0) -> skipped.
 ("IN","India","interest","15",_GEN,"11(2)"),
 ("IN","India","dividends","25",_DIRECT,"10(2)"),
 ("IN","India","royalties","15",_ROY,"12(2)-(4)"),
 ("ID","Indonesia","interest","10",_GEN,"12(2)/P2"),
 ("ID","Indonesia","dividends","15",_DIRECT,"11(2)/P1"),
 ("ID","Indonesia","royalties","10",_ROY,"13(2)/P34"),
 ("IT","Italy","interest","10",_GEN,"12(2)"),
 ("IT","Italy","dividends","15",_DIRECT,"10(2)"),
 # IT royalties non-uniform (8/8/8/0) -> skipped.
 # IL Israel: interest 17½ and direct 12½ fractional, royalties non-uniform+n/a u -> whole country skipped.
 # JM interest 12½ fractional -> skipped.
 ("JM","Jamaica","dividends","15",_DIRECT,"10(2)/P2"),
 ("JM","Jamaica","royalties","10",_ROY,"12(2)"),
 ("KZ","Kazakhstan","interest","10",_GEN,"11(2)"),
 ("KZ","Kazakhstan","dividends","15",_DIRECT,"10(2)"),
 ("KZ","Kazakhstan","royalties","10",_ROY,"12(2)"),
 ("KR","Korea, South","interest","12",_GEN,"13(2)"),
 ("KR","Korea, South","dividends","15",_DIRECT,"12(2)"),
 # KR royalties non-uniform (15/15/10/10) -> skipped.
 ("LV","Latvia","interest","10",_GEN,"11(2)"),
 ("LV","Latvia","dividends","15",_DIRECT,"10(2)"),
 ("LV","Latvia","royalties","10",_ROY,"12(2)"),
 ("LT","Lithuania","interest","10",_GEN,"11(2)"),
 ("LT","Lithuania","dividends","15",_DIRECT,"10(2)"),
 ("LT","Lithuania","royalties","10",_ROY,"12(2)"),
 ("LU","Luxembourg","interest","0",_GEN,"12(1)"),
 ("LU","Luxembourg","dividends","15",_DIRECT,"10(2)"),
 ("LU","Luxembourg","royalties","0",_ROY,"13(1)"),
 ("MT","Malta","interest","10",_GEN,"11(2)"),
 ("MT","Malta","dividends","15",_DIRECT,"10(2)"),
 ("MT","Malta","royalties","10",_ROY,"12(2)"),
 ("MX","Mexico","interest","15",_GEN,"11(2)"),
 ("MX","Mexico","dividends","10",_DIRECT,"10(2)/2PII"),
 ("MX","Mexico","royalties","10",_ROY,"12(2)"),
 ("MA","Morocco","interest","15",_GEN,"11(2)"),
 ("MA","Morocco","dividends","15",_DIRECT,"10(2)"),
 ("MA","Morocco","royalties","10",_ROY,"12(2)"),
 ("NZ","New Zealand","interest","10",_GEN,"11(2)/PVII"),
 ("NZ","New Zealand","dividends","15",_DIRECT,"10(2)/PVI"),
 ("NZ","New Zealand","royalties","5",_ROY,"12(2)/PVIII"),
 ("NO","Norway","interest","0",_GEN,"9/PV"),
 ("NO","Norway","dividends","15",_DIRECT,"8(2)/PIV(1)"),
 # NO royalties has n/a u -> skipped.
 # PK Pakistan: interest 30 + Roman article, dividends general 30 (statutory fallback),
 #    royalties has n/a u -> whole country skipped.
 ("PH","Philippines","interest","15",_GEN,"12(2)"),
 ("PH","Philippines","dividends","25",_DIRECT,"11(2)"),
 ("PH","Philippines","royalties","15",_ROY,"13(2)"),
 ("PL","Poland","interest","0",_GEN,"12(1)"),
 ("PL","Poland","dividends","15",_DIRECT,"11(2)"),
 ("PL","Poland","royalties","10",_ROY,"13(2)"),
 ("PT","Portugal","interest","10",_GEN,"11(2)"),
 ("PT","Portugal","dividends","15",_DIRECT,"10(2),(3)"),
 ("PT","Portugal","royalties","10",_ROY,"13(2)"),
 ("RO","Romania","interest","10",_GEN,"11(2)"),
 ("RO","Romania","dividends","10",_DIRECT,"10(2)"),
 # RO royalties non-uniform (15/15/10/10) -> skipped.
 ("SK","Slovak Republic","interest","0",_GEN,"11(1)"),
 ("SK","Slovak Republic","dividends","15",_DIRECT,"10(2)"),
 # SK royalties non-uniform (10/10/0/0) -> skipped.
 ("SI","Slovenia","interest","5",_GEN,"11(2)"),
 ("SI","Slovenia","dividends","15",_DIRECT,"10(2)"),
 ("SI","Slovenia","royalties","5",_ROY,"12(1)"),
 ("ZA","South Africa","interest","0",_GEN,"11(1)"),
 ("ZA","South Africa","dividends","15",_DIRECT,"10(2)"),
 ("ZA","South Africa","royalties","0",_ROY,"12(1)"),
 ("ES","Spain","interest","0",_GEN,"11(2)/PV"),
 ("ES","Spain","dividends","15",_DIRECT,"10(2)/PIV"),
 ("ES","Spain","royalties","0",_ROY,"12(1)/PVI"),
 ("SE","Sweden","interest","0",_GEN,"11(1)"),
 ("SE","Sweden","dividends","15",_DIRECT,"10(2)/PIV"),
 ("SE","Sweden","royalties","0",_ROY,"12(1)"),
 ("TH","Thailand","interest","15",_GEN,"11(2)"),
 ("TH","Thailand","dividends","15",_DIRECT,"10(2)"),
 # TH royalties non-uniform (15/15/5/5) -> skipped.
 # TT Trinidad & Tobago: interest 30 + Roman article, dividends 30 (statutory fallback),
 #    royalties has n/a u -> whole country skipped.
 ("TN","Tunisia","interest","15",_GEN,"11(2)"),
 ("TN","Tunisia","dividends","20",_DIRECT,"10(2)"),
 ("TN","Tunisia","royalties","15",_ROY,"12(2)-(3)"),
 ("TR","Turkey","interest","15",_GEN,"11(2)"),
 ("TR","Turkey","dividends","20",_DIRECT,"10(2)"),
 ("TR","Turkey","royalties","10",_ROY,"12(2)"),
 ("UA","Ukraine","interest","0",_GEN,"11(1)"),
 ("UA","Ukraine","dividends","15",_DIRECT,"10(2)"),
 ("UA","Ukraine","royalties","10",_ROY,"12(2)"),
 ("VE","Venezuela","interest","10",_GEN,"11(2)"),
 ("VE","Venezuela","dividends","15",_DIRECT,"10(2)"),
 ("VE","Venezuela","royalties","10",_ROY,"12(2)"),
]

# Human-readable record of income-type rows intentionally SKIPPED (ambiguous), for audit.
SKIPS = [
 ("AT","royalties","non-uniform four columns 0/0/10/0"),
 ("BB","interest","interest article split across protocols (11(1)/1PIV;2PII(6))"),
 ("CZ","royalties","non-uniform four columns 10/10/0/0"),
 ("EG","royalties","non-uniform + 'n/a u' (30 u/15/n/a u/15)"),
 ("IS","royalties","non-uniform four columns 5/0/5/0"),
 ("IL","all","interest 17½ and direct dividend 12½ are ½-glyph fractions; royalties non-uniform+n/a u"),
 ("IT","royalties","non-uniform four columns 8/8/8/0"),
 ("JM","interest","interest 12½ is a ½-glyph fraction"),
 ("KR","royalties","non-uniform four columns 15/15/10/10"),
 ("NO","royalties","'n/a u' in know-how column (0/0/n/a u/0)"),
 ("PK","all","interest 30 + Roman article XIV; dividends general 30 (no treaty reduction); royalties n/a u"),
 ("RO","royalties","non-uniform four columns 15/15/10/10"),
 ("SK","royalties","non-uniform four columns 10/10/0/0"),
 ("TH","royalties","non-uniform four columns 15/15/5/5"),
 ("TT","all","interest 30 + Roman article; dividends 30 (no treaty reduction); royalties n/a u"),
]


def main():
    primary.ensure_schema()
    con = sqlite3.connect(db_path())
    try:
        before = con.execute("SELECT COUNT(*) FROM irs_treaty_wht").fetchone()[0]
        added = 0
        for (partner, pname, itype, rate, cond, article) in FACTS:
            snip = SNIP[partner]
            con.execute(
                "INSERT OR REPLACE INTO irs_treaty_wht"
                "(payer_iso,partner_iso,partner_name,income_type,rate,condition,article,"
                " authority,source_slug,official_url,snippet,rev,fetched)"
                " VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
                ("US", partner, pname, itype, rate, cond, article,
                 "IRS", "irs-treaty-tables", URL, snip, REV, FETCHED))
            added += 1
        con.commit()
        after = con.execute("SELECT COUNT(*) FROM irs_treaty_wht").fetchone()[0]
        ncorr = con.execute("SELECT COUNT(DISTINCT partner_iso) FROM irs_treaty_wht").fetchone()[0]
        print(f"OK — irs_treaty_wht rows: {before} -> {after} (attempted {added} inserts); "
              f"distinct partner corridors now: {ncorr}")
        print(f"Skipped {len(SKIPS)} ambiguous income-type rows (see SKIPS).")
    finally:
        con.close()


if __name__ == "__main__":
    main()
