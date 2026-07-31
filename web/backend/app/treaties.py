"""Treaty WHT rates parsed deterministically (regex, no Gemini) from the PwC
withholding-tax tables we already store, into the `treaties` table — powers /api/treaty.
Also exposes a grounded worked-example builder (treaty vs statutory) and a Gemini
fallback for tables whose format dodges the regex (e.g. Germany / UK)."""
import json
import re
from datetime import date
from .db import connect, connect_rw, country_index
from . import gemini

_NAME2ISO = {c["name"].lower(): c["iso2"] for c in country_index()}
_NAME2ISO.update({"united states": "US", "korea, republic of": "KR", "korea": "KR",
                  "russian federation": "RU", "russia": "RU", "viet nam": "VN",
                  "czech republic": "CZ", "slovak republic": "SK", "uae": "AE"})
_ISO2NAME = {c["iso2"]: c["name"] for c in country_index()}

_HEADER_WORDS = ("dividend", "interest", "royalt", "recipient", "withholding", "notes", "wht",
                 "patent", "treaty", "resident", "non-")


def _cells(line):
    line = line.strip()
    if not line.startswith("|"):
        return None
    return [c.strip() for c in line.strip().strip("|").split("|")]


def _num(cell):
    """Clean a rate cell → a rate string ('15', '0', '5/0') or '' ."""
    c = re.sub(r"<[^>]+>", " ", cell or "")
    c = re.sub(r"\(.*?\)", "", c).strip()
    m = re.findall(r"\d+(?:\.\d+)?(?:\s*/\s*\d+(?:\.\d+)?)*", c)
    if m:
        return re.sub(r"\s*/\s*", "/", m[0])
    return "" if c.upper() in ("NA", "N/A", "-", "") else c[:12]


# Currency by country ISO-2 (the payer's country). Default USD. Mirrors corroborate.py.
_CURRENCY = {"US": "USD", "GB": "GBP", "IE": "EUR", "DE": "EUR", "FR": "EUR",
             "NL": "EUR", "SG": "SGD", "AE": "AED", "JP": "JPY", "CH": "CHF"}
_SYMBOL = {"USD": "$", "EUR": "€", "GBP": "£"}


def _currency_for(iso):
    return _CURRENCY.get((iso or "").upper(), "USD")


def _money(amount, currency):
    sym = _SYMBOL.get(currency)
    return f"{sym}{amount:,}" if sym else f"{currency} {amount:,}"


def _first_rate(text):
    """First numeric rate in a value string. Handles '15', '0', ranges '5/0' (takes
    the first number). Returns float|None."""
    m = re.search(r"\d+(?:\.\d+)?", str(text or ""))
    return float(m.group(0)) if m else None


def _rate_str(rate):
    """Human rate for prose: '12.5' stays, '5.0' → '5'."""
    return str(int(rate)) if float(rate).is_integer() else str(rate)


def worked_example(from_name, from_iso, to_name, payment_type, statutory_rate, treaty_rate):
    """Grounded worked example for a cross-border withholding flow. Prefers the
    treaty rate (when present & numeric), else the statutory rate. All figures are
    PwC-sourced. Returns a WorkedExample dict (matching the api.ts shape) or None
    when neither input yields a usable number — never invents a rate."""
    t_rate = _first_rate(treaty_rate) if treaty_rate not in (None, "") else None
    s_rate = _first_rate(statutory_rate) if statutory_rate not in (None, "") else None
    used_treaty = t_rate is not None
    rate = t_rate if used_treaty else s_rate
    if rate is None:
        return None

    base = 1_000_000
    amount = round(base * rate / 100)
    currency = _currency_for(from_iso)
    pay = (payment_type or "payment").lower()

    if used_treaty and s_rate is not None:
        s_amount = round(base * s_rate / 100)
        narrative = (f"On a {_money(base, currency)} {pay} from {from_name} to a resident of "
                     f"{to_name}, the treaty caps withholding at {_rate_str(rate)}% ({_money(amount, currency)}) "
                     f"— versus {_rate_str(s_rate)}% ({_money(s_amount, currency)}) at the statutory rate [PwC].")
    elif used_treaty:
        narrative = (f"On a {_money(base, currency)} {pay} from {from_name} to a resident of "
                     f"{to_name}, the treaty caps withholding at {_rate_str(rate)}% ({_money(amount, currency)}) "
                     f"[PwC].")
    else:
        narrative = (f"On a {_money(base, currency)} {pay} from {from_name} to a resident of "
                     f"{to_name}, the statutory withholding is {_rate_str(rate)}% ({_money(amount, currency)}) "
                     f"— no reduced treaty rate was found in your sources [PwC].")
    return {
        "fact_key": f"WHT_{pay}",
        "label": f"Withholding tax on {pay}",
        "rate": rate,
        "base": base,
        "amount": amount,
        "currency": currency,
        "families": ["PwC"],
        "status": "single_source",
        "narrative": narrative,
    }


def _extract_for(con, iso, country, markdown):
    lines = markdown.splitlines()
    sub, sub_i = None, None
    for i, ln in enumerate(lines):
        low = ln.lower()
        if ln.strip().startswith("|") and "dividend" in low and "interest" in low and "royalt" in low:
            sub, sub_i = _cells(ln), i
            break
    if not sub:
        return 0

    def find(word):
        for j, c in enumerate(sub):
            if word in c.lower():
                return j
        return None
    di, ii, ri = find("dividend"), find("interest"), find("royalt")
    if di is None or ii is None or ri is None:
        return 0
    # data rows prepend the partner cell; if the sub-header itself lacks a Recipient col, shift by 1.
    offset = 0 if ("recipient" in (sub[0] or "").lower() or not (sub[0] or "").strip()) else 1

    today = date.today().isoformat()
    n = 0
    for ln in lines[sub_i + 1:]:
        cells = _cells(ln)
        if cells is None:
            if n > 0:
                break          # contiguous table ended
            continue
        if not cells or len(cells) <= ri + offset:
            continue
        partner = cells[0]
        pl = partner.lower()
        if not partner or set(partner) <= set("-: ") or not re.match(r"^[A-Za-z]", partner):
            continue
        if any(w in pl for w in _HEADER_WORDS):
            continue
        div, intr, roy = _num(cells[di + offset]), _num(cells[ii + offset]), _num(cells[ri + offset])
        if not (div or intr or roy):
            continue
        con.execute(
            "INSERT OR REPLACE INTO treaties(from_iso,from_country,partner,partner_iso,dividends,interest,royalties,source,fetched) "
            "VALUES(?,?,?,?,?,?,?,?,?)",
            (iso, country, partner, _NAME2ISO.get(pl), div, intr, roy, "pwc-tax-summaries", today))
        n += 1
    return n


_GEMINI_SYSTEM = (
    "You extract treaty withholding-tax rates from tax-summary tables. From the EVIDENCE "
    "(a country's withholding-tax page in markdown), find every partner/recipient country and its "
    "reduced treaty withholding rates for dividends, interest, and royalties. Return ONLY a JSON "
    "array of objects with exactly these keys: \"partner\" (the partner country name), \"dividends\", "
    "\"interest\", \"royalties\". Express each rate as a short string like \"15\", \"0\", or \"5/0\" "
    "(use the figures shown; keep split rates with a slash). Use an empty string \"\" when a rate is "
    "not stated. Do not include header rows, totals, or notes. Output ONLY the JSON array — no prose, "
    "no markdown code fences, no explanation."
)


def _parse_gemini_json(text):
    """Robustly pull a JSON array out of a model reply (strips ``` fences, slices
    the first '[' .. last ']'). Returns a list (possibly empty)."""
    if not text:
        return []
    t = text.strip()
    if t.startswith("```"):
        t = re.sub(r"^```[a-zA-Z]*\s*", "", t)
        t = re.sub(r"\s*```$", "", t).strip()
    a, b = t.find("["), t.rfind("]")
    if a == -1 or b == -1 or b < a:
        return []
    try:
        data = json.loads(t[a:b + 1])
    except Exception:
        return []
    return data if isinstance(data, list) else []


def _extract_with_gemini(con, iso, country, markdown):
    """Fallback extractor for withholding tables the regex can't parse (e.g. Germany,
    UK). Asks Gemini for structured rows and inserts them exactly like _extract_for.
    Returns the number of rows inserted; never raises (0 on any failure)."""
    if not (markdown and gemini.available()):
        return 0
    try:
        out = gemini._run(_GEMINI_SYSTEM, "Extract the treaty withholding rates as JSON.",
                          evidence_text=markdown[:120000], max_tokens=4096)
        rows = _parse_gemini_json(out)
        if not rows:
            return 0
        today = date.today().isoformat()
        n = 0
        for row in rows:
            if not isinstance(row, dict):
                continue
            partner = str(row.get("partner") or "").strip()
            if not partner or not re.match(r"^[A-Za-z]", partner):
                continue
            div = _num(str(row.get("dividends") or ""))
            intr = _num(str(row.get("interest") or ""))
            roy = _num(str(row.get("royalties") or ""))
            if not (div or intr or roy):
                continue
            con.execute(
                "INSERT OR REPLACE INTO treaties(from_iso,from_country,partner,partner_iso,dividends,interest,royalties,source,fetched) "
                "VALUES(?,?,?,?,?,?,?,?,?)",
                (iso, country, partner, _NAME2ISO.get(partner.lower()), div, intr, roy,
                 "pwc-tax-summaries", today))
            n += 1
        return n
    except Exception:
        return 0


def rebuild():
    ro = connect()
    pages = ro.execute(
        "SELECT country_iso, country, markdown FROM pages WHERE source_slug='pwc-tax-summaries' "
        "AND section LIKE '%withholding%' AND country_iso IS NOT NULL").fetchall()
    ro.close()
    con = connect_rw()
    con.execute("CREATE TABLE IF NOT EXISTS treaties(from_iso TEXT, from_country TEXT, partner TEXT, "
                "partner_iso TEXT, dividends TEXT, interest TEXT, royalties TEXT, source TEXT, fetched TEXT, "
                "PRIMARY KEY(from_iso, partner))")
    per, per_method, total = {}, {}, 0
    try:
        for p in pages:
            n = _extract_for(con, p["country_iso"], p["country"], p["markdown"])
            method = "regex" if n else "none"
            # Regex found nothing (e.g. Germany / UK table format) → try Gemini.
            if n == 0:
                g = _extract_with_gemini(con, p["country_iso"], p["country"], p["markdown"])
                if g:
                    n, method = g, "gemini"
            con.commit()
            per[p["country"]] = n
            per_method[p["country"]] = method
            total += n
    finally:
        con.close()
    return {"total": total, "per_country": per, "per_country_method": per_method}


def lookup(con, from_iso, to_iso):
    name = _ISO2NAME.get((to_iso or "").upper(), "")
    r = con.execute(
        "SELECT partner, partner_iso, dividends, interest, royalties, source FROM treaties "
        "WHERE from_iso=? AND (partner_iso=? OR lower(partner)=?) LIMIT 1",
        ((from_iso or "").upper(), (to_iso or "").upper(), name.lower())).fetchone()
    return dict(r) if r else None


# OECD Corporate Tax Statistics — "Treaty based withholding tax rates" (SDMX ingest,
# scripts/ingest_oecd_treaty_wht.py). An INDEPENDENT statistical family: where its
# rate agrees with PwC it flips a corridor to "verified (2 families)".
OECD_WHT_URL = ("https://data-explorer.oecd.org/vis?df[ds]=DisseminateFinalDMZ"
                "&df[id]=DSD_WHT%40DF_WHT_TREATY&df[ag]=OECD.CTP.TPS")


def oecd_lookup(con, from_iso, to_iso):
    """Latest-year OECD treaty WHT rates for a corridor, shaped like lookup():
    {'dividends': '15', 'interest': '10', 'royalties': '0', 'year': 2025} or None.
    Rates come back as canonical strings so _norm_val comparison just works."""
    try:
        rows = con.execute(
            "SELECT income_type, rate, year FROM oecd_treaty_wht "
            "WHERE payer_iso=? AND partner_iso=? "
            "AND year=(SELECT MAX(year) FROM oecd_treaty_wht WHERE payer_iso=? AND partner_iso=?)",
            ((from_iso or "").upper(), (to_iso or "").upper(),
             (from_iso or "").upper(), (to_iso or "").upper())).fetchall()
    except Exception:
        return None            # table absent (pre-ingest DB) — behave as no coverage
    if not rows:
        return None
    out = {"year": rows[0]["year"]}
    for r in rows:
        if r["income_type"] in ("dividends", "interest", "royalties"):
            out[r["income_type"]] = _rate_str(r["rate"])
    return out


def count():
    con = connect()
    try:
        return con.execute("SELECT COUNT(*) FROM treaties").fetchone()[0]
    except Exception:
        return 0
    finally:
        con.close()
