"""One-off: extract treaty WHT rate tables from the PwC withholding pages we already
have, into the `treaties` table, using Gemini for the column interpretation."""
import json
import re
from datetime import date
from app.db import connect, connect_rw, country_index
from app import gemini

NAME2ISO = {c["name"].lower(): c["iso2"] for c in country_index()}
# a few common aliases PwC uses
NAME2ISO.update({"united states": "US", "korea, republic of": "KR", "korea": "KR",
                 "russian federation": "RU", "russia": "RU", "viet nam": "VN",
                 "czech republic": "CZ", "slovak republic": "SK", "uae": "AE"})

EXTRACT_SYS = (
    "You extract structured data from tax tables. You output ONLY a JSON array, no prose, no markdown fences."
)


def extract_for(con, iso, country, markdown):
    instruction = (
        f"Below is the PwC Worldwide Tax Summaries 'Withholding taxes' page for {country}. It contains a treaty "
        "withholding-tax rate table listing treaty PARTNER countries and the reduced rates on dividends, interest, "
        "and royalties. Extract every treaty partner as a JSON array of objects: "
        '{"partner": "<country name>", "dividends": "<rate %>", "interest": "<rate %>", "royalties": "<rate %>"}. '
        "Use the general/standard (portfolio) rate for each; if a cell shows multiple sub-rates keep them joined by '/'. "
        "Use '' for an unclear cell. Only include real country partners (skip the non-treaty/domestic row and headers). "
        "Output ONLY the JSON array."
    )
    raw = gemini._run(EXTRACT_SYS, instruction, markdown[:18000], max_tokens=4096)
    if not raw:
        return 0
    raw = re.sub(r"^```(?:json)?|```$", "", raw.strip(), flags=re.M).strip()
    m = re.search(r"\[.*\]", raw, re.S)
    if not m:
        return 0
    try:
        rows = json.loads(m.group(0))
    except Exception:
        return 0
    n = 0
    today = date.today().isoformat()
    for r in rows:
        partner = (r.get("partner") or "").strip()
        if not partner:
            continue
        piso = NAME2ISO.get(partner.lower())
        con.execute(
            "INSERT OR REPLACE INTO treaties(from_iso,from_country,partner,partner_iso,dividends,interest,royalties,source,fetched) "
            "VALUES(?,?,?,?,?,?,?,?,?)",
            (iso, country, partner, piso, str(r.get("dividends") or ""), str(r.get("interest") or ""),
             str(r.get("royalties") or ""), "pwc-tax-summaries", today))
        n += 1
    return n


def main():
    ro = connect()
    pages = ro.execute(
        "SELECT country_iso, country, markdown FROM pages "
        "WHERE source_slug='pwc-tax-summaries' AND section LIKE '%withholding%' AND country_iso IS NOT NULL"
    ).fetchall()
    ro.close()
    con = connect_rw()
    total = 0
    for p in pages:
        n = extract_for(con, p["country_iso"], p["country"], p["markdown"])
        con.commit()
        print(f"  {p['country']:18} -> {n} treaty partners")
        total += n
    con.close()
    print(f"TOTAL treaty rows: {total}")


if __name__ == "__main__":
    main()
