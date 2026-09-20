"""News digest over the tax feed — "gather all the info + highlight the best".

Deterministic first: every item is scored by a transparent heuristic (recency +
weighted keyword hits + KB-country match) so the digest — ranked highlights,
clusters, and filter facets — works with ZERO LLM key. When the caller carries a
BYOK ctx we additionally ask the LLM to write the "why it matters" one-liners, the
executive brief, and the cluster summaries over the TOP items only (cost-bounded);
otherwise those are templated. Mirrors the mock-safe style of gemini.py / feed.py.

Public entry point (called by main.py, like feed.digest):
    digest(ctx, window="7d", country=None, topic=None, generated_at=None) -> dict
"""
import re
import time
import threading
from datetime import datetime, timezone

from . import feed
from . import llm
from .retrieval import safe_url
from .db import country_index
from .retrieval import _COUNTRY_ALIASES

# ---------------------------------------------------------------------------
# Scoring vocabulary — weighted keyword hits. Higher weight = more consequential
# for a cross-border tax professional. Matched case-insensitively against the
# item's title + summary + topic. These double as the topic taxonomy for clusters
# and entity detection (see TOPIC_KEYWORDS below).
# ---------------------------------------------------------------------------
_KW_WEIGHTS = [
    (("pillar two", "pillar 2", "global minimum"), 6),
    (("beps",), 5),
    (("treaty", "double taxation", "tax treaty"), 5),
    (("withholding",), 4),
    (("transfer pricing",), 4),
    (("rate change", "rate cut", "rate hike", "rate increase", "raises tax", "cuts tax"), 4),
    (("court", "ruling", "tribunal", "appeal", "verdict"), 3),
    (("oecd",), 3),
    (("vat", "gst"), 3),
    (("digital services tax", "dst"), 3),
    (("tariff", "customs", "duty", "duties"), 2),
    (("directive", "guidance", "regulation", "legislation", "bill"), 2),
    (("crackdown", "avoidance", "evasion", "haven"), 2),
]

# Topic slug -> matcher keywords. First matching topic (in this order) becomes an
# item's dominant topic (drives clustering + the topic facet). "general" is the
# catch-all. Order = significance priority so weightier themes win the label.
TOPIC_KEYWORDS = [
    ("pillar-two", ("pillar two", "pillar 2", "global minimum", "globe", "qdmtt", "iir")),
    ("beps", ("beps",)),
    ("treaty", ("treaty", "double taxation")),
    ("withholding", ("withholding", "wht")),
    ("transfer-pricing", ("transfer pricing",)),
    ("digital-services-tax", ("digital services tax", "dst")),
    ("vat-gst", ("vat", "gst", "value added tax", "goods and services tax")),
    ("customs-tariffs", ("tariff", "customs", "duty", "duties", "trade tax")),
    ("court-ruling", ("court", "ruling", "tribunal", "appeal", "verdict", "litigation")),
    ("rate-change", ("rate change", "rate cut", "rate hike", "rate increase", "corporate tax rate")),
    ("guidance", ("guidance", "directive", "regulation", "legislation", "bill", "reform")),
    ("avoidance", ("avoidance", "evasion", "haven", "crackdown")),
]

_SIGNIFICANCE = {  # cluster significance floor by topic slug
    "pillar-two": "high", "beps": "high", "treaty": "high", "transfer-pricing": "high",
    "withholding": "medium", "digital-services-tax": "medium", "rate-change": "medium",
    "court-ruling": "medium", "vat-gst": "medium", "customs-tariffs": "medium",
    "guidance": "low", "avoidance": "medium", "general": "low",
}

_TOPIC_LABELS = {
    "pillar-two": "Pillar Two / global minimum tax", "beps": "BEPS", "treaty": "Tax treaties",
    "withholding": "Withholding tax", "transfer-pricing": "Transfer pricing",
    "digital-services-tax": "Digital services taxes", "vat-gst": "VAT / GST",
    "customs-tariffs": "Customs & tariffs", "court-ruling": "Court rulings & litigation",
    "rate-change": "Tax rate changes", "guidance": "Guidance & legislation",
    "avoidance": "Avoidance & enforcement", "general": "General",
}

_TOP_N = 8              # highlights returned
_LLM_TOP_N = 6         # items the LLM enriches (cost bound)
# Hard ceiling on LIVE (LLM) cluster summaries per request. With 12 topic slugs a
# request could otherwise fire ~13 sequential model calls (1 brief + 1 why-batch +
# one per cluster). Capping cluster summaries to the top-N clusters bounds a live
# request to at most (2 + _LLM_CLUSTER_TOP_N) model calls; the rest are templated.
_LLM_CLUSTER_TOP_N = 3
_CACHE_TTL = 180        # seconds — brief in-process cache so repeat loads don't re-score
_CACHE_MAX = 64         # cap distinct (window,country,topic) entries held in memory


def _blob(it):
    return " ".join((it.get("title") or "", it.get("summary") or "", it.get("topic") or "")).lower()


# ---------------------------------------------------------------------------
# Entity detection (deterministic, DB-name based)
# ---------------------------------------------------------------------------
def _country_names():
    """Sorted (longest-first) list of KB country names for greedy substring match."""
    names = [c["name"] for c in country_index()]
    return sorted(names, key=len, reverse=True)


def detect_countries(text):
    """Countries named in the text — KB canonical names (longest first) plus a few
    common aliases (UK/USA/UAE…). Returns canonical KB names, de-duped, order-stable."""
    low = " " + re.sub(r"[^a-z0-9]+", " ", (text or "").lower()) + " "
    found, seen = [], set()
    for name in _country_names():
        if (" " + name.lower() + " ") in low and name not in seen:
            seen.add(name)
            found.append(name)
    # Alias fallback (longest alias first so "united arab emirates" beats "emirates").
    for alias in sorted(_COUNTRY_ALIASES, key=len, reverse=True):
        if (" " + alias + " ") in low:
            canon = _COUNTRY_ALIASES[alias]
            if canon not in seen:
                seen.add(canon)
                found.append(canon)
    return found


def detect_topics(text):
    """All topic slugs whose keywords appear in the text (priority-ordered)."""
    low = (text or "").lower()
    return [slug for slug, kws in TOPIC_KEYWORDS if any(k in low for k in kws)]


def dominant_topic(text):
    """The single highest-priority topic slug for an item, or 'general'."""
    topics = detect_topics(text)
    return topics[0] if topics else "general"


# ---------------------------------------------------------------------------
# Deterministic importance score
# ---------------------------------------------------------------------------
def _recency_points(published_ts, now_ts, window_secs):
    """0..10 linear decay across the window (newer = higher). Undated → small floor."""
    ts = published_ts or 0.0
    if ts <= 0:
        return 1.0
    age = max(0.0, now_ts - ts)
    frac = max(0.0, 1.0 - (age / window_secs)) if window_secs else 0.0
    return round(10.0 * frac, 2)


def score_item(it, now_ts, window_secs):
    """Deterministic importance = recency + weighted keyword hits + KB-country match.
    Returns (score, matched_reason_keywords, entities dict)."""
    blob = _blob(it)
    score = _recency_points(it.get("published_ts"), now_ts, window_secs)

    reasons = []
    for kws, w in _KW_WEIGHTS:
        if any(k in blob for k in kws):
            score += w
            reasons.append(kws[0])

    countries = detect_countries((it.get("title") or "") + " " + (it.get("summary") or ""))
    topics = detect_topics(blob)
    if countries:
        score += min(2 * len(countries), 4)   # KB-country match, capped

    return round(score, 2), reasons, {"countries": countries, "topics": topics}


# ---------------------------------------------------------------------------
# Templated (mock) prose
# ---------------------------------------------------------------------------
def _mock_why(it, reasons, entities):
    bits = []
    if reasons:
        pretty = ", ".join(dict.fromkeys(reasons))   # de-dupe, keep order
        bits.append(f"touches {pretty}")
    if entities.get("countries"):
        bits.append("re " + ", ".join(entities["countries"][:3]))
    if not bits:
        return "Relevant cross-border tax development in your feed."
    return "Flagged because it " + "; ".join(bits) + "."


def _mock_brief(highlights, clusters, window):
    if not highlights:
        return ("No cross-border tax stories in this window yet — refresh the feed to pull "
                "the latest headlines.")
    top_topics = [c["topic"] for c in clusters[:3]]
    labels = ", ".join(_TOPIC_LABELS.get(t, t) for t in top_topics) if top_topics else "assorted themes"
    lead = highlights[0]["title"]
    return (f"{len(highlights)} highlighted stories over the last {window}, led by activity in "
            f"{labels}. Top item: “{lead}”. Scan the highlights for the developments most "
            f"relevant to your engagements; each links out to its source.")


def _mock_cluster_summary(topic_slug, items):
    label = _TOPIC_LABELS.get(topic_slug, topic_slug)
    n = len(items)
    return f"{n} {'story' if n == 1 else 'stories'} on {label} in this window."


# ---------------------------------------------------------------------------
# Clustering
# ---------------------------------------------------------------------------
def _build_clusters(scored):
    """Group scored items by dominant topic → cluster dicts (sorted by aggregate score)."""
    groups = {}
    for row in scored:
        slug = dominant_topic(_blob(row["item"]))
        groups.setdefault(slug, []).append(row)
    clusters = []
    for slug, rows in groups.items():
        rows.sort(key=lambda r: r["score"], reverse=True)
        agg = sum(r["score"] for r in rows)
        clusters.append({
            "_slug": slug,
            "_rows": rows,
            "_agg": agg,
            "topic": _TOPIC_LABELS.get(slug, slug),
            "item_ids": [r["item"]["id"] for r in rows],
            "significance": _cluster_significance(slug, rows),
        })
    clusters.sort(key=lambda c: c["_agg"], reverse=True)
    return clusters


def _cluster_significance(slug, rows):
    """Topic floor, bumped by cluster mass (size + top score)."""
    base = _SIGNIFICANCE.get(slug, "low")
    if len(rows) >= 4 or (rows and rows[0]["score"] >= 14):
        return "high"
    if len(rows) >= 2 and base == "low":
        return "medium"
    return base


# ---------------------------------------------------------------------------
# LLM enrichment (top items only, cost-bounded)
# ---------------------------------------------------------------------------
_WHY_SYSTEM = (
    "You are a cross-border tax news editor briefing ORG tax professionals. For each numbered "
    "headline, write ONE plain, concrete sentence on why it matters to a tax practitioner. "
    "Return ONLY lines of the form 'N: <one sentence>' — no markdown, no preamble. Do NOT invent "
    "facts, figures, or outcomes beyond what the headline states."
)
_BRIEF_SYSTEM = (
    "You are a cross-border tax news editor briefing ORG tax professionals. Given the top recent "
    "international-tax headlines (each line: source · topic · title), write a tight 2-3 sentence "
    "executive brief of what is happening across them right now — the through-lines and most active "
    "themes. Plain English, no markdown, no bullets. Do NOT invent facts beyond the headlines."
)


def _evidence_lines(rows):
    return "\n".join(
        f"{i + 1}: [{(r['item'].get('source') or '').strip()} · "
        f"{(r['item'].get('topic') or '').strip()}] {(r['item'].get('title') or '').strip()}"
        for i, r in enumerate(rows) if (r["item"].get("title") or "").strip()
    )


def _parse_numbered(text, n):
    """Parse 'N: sentence' lines into a {index0: sentence} map."""
    out = {}
    for raw in (text or "").splitlines():
        line = raw.strip().lstrip("-•* ").strip()
        m = re.match(r"^(\d{1,2})[\.\):]\s*(.+)$", line)
        if m:
            idx = int(m.group(1)) - 1
            if 0 <= idx < n:
                out[idx] = m.group(2).strip()
    return out


# The digest's LLM work (why-lines, brief, cluster summaries) is short-form and
# latency-sensitive. Route it through a FAST model, not the answer model: an NVIDIA
# 70B call is ~30s, so ~5 sequential digest calls took ~3 MINUTES; the 8B model
# answers in ~1-2s, bringing a fresh live digest down to seconds.
# Retired by NVIDIA 2026-08-26 (HTTP 410). See llm.SUGGESTED_MODELS for the
# 2026-09-20 re-benchmark; scripts/check_models.py guards against the next EOL.
_DIGEST_MODEL = "nvidia/nemotron-3-super-120b-a12b"


def _fast_ctx(ctx):
    """A copy of ctx that uses the fast digest model (NVIDIA only — other providers
    already respond quickly). Returns ctx unchanged when not applicable."""
    if ctx and ctx.get("provider") == "nvidia" and ctx.get("key"):
        c = dict(ctx)
        c["model"] = _DIGEST_MODEL
        return c
    return ctx


def _llm_enrich(ctx, top_rows):
    """Try to fill LLM why-lines + brief over the TOP rows. Returns (whys, brief) where
    whys is {index0: sentence} (possibly partial) and brief is str|None. Never raises."""
    ctx = _fast_ctx(ctx)   # short summaries → fast model (see _DIGEST_MODEL)
    whys, brief = {}, None
    ev = _evidence_lines(top_rows)
    if not ev:
        return whys, brief
    try:
        why_text = llm.complete(
            ctx, _WHY_SYSTEM,
            "Write one 'why it matters' sentence per numbered headline.",
            ev, max_tokens=500,
        )
        whys = _parse_numbered(why_text, len(top_rows))
    except Exception:
        whys = {}
    try:
        brief = llm.complete(
            ctx, _BRIEF_SYSTEM,
            "Write the executive brief for these headlines.",
            ev, max_tokens=260,
        )
        brief = (brief or "").strip() or None
    except Exception:
        brief = None
    return whys, brief


# ---------------------------------------------------------------------------
# Public entry point
# ---------------------------------------------------------------------------
_cache = {}          # (window,country,topic) -> (expires_ts, payload)
_cache_lock = threading.Lock()   # guards _cache (server may serve requests concurrently)


def _cache_get(key):
    """Return a fresh cached payload (copy) for `key`, or None. Prunes expired on read."""
    now = time.time()
    with _cache_lock:
        hit = _cache.get(key)
        if hit and hit[0] > now:
            return dict(hit[1])
        if hit:
            _cache.pop(key, None)   # expired
        return None


def _cache_put(key, payload, ttl):
    """Store a payload copy under `key` with a size cap (evict oldest-expiring first)."""
    with _cache_lock:
        _cache[key] = (time.time() + ttl, dict(payload))
        if len(_cache) > _CACHE_MAX:
            # Drop already-expired entries first, then the soonest-to-expire.
            now = time.time()
            for k in [k for k, v in _cache.items() if v[0] <= now]:
                _cache.pop(k, None)
            while len(_cache) > _CACHE_MAX:
                oldest = min(_cache, key=lambda k: _cache[k][0])
                _cache.pop(oldest, None)


def _now_iso():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def digest(ctx, window="7d", country=None, topic=None, generated_at=None):
    """Ranked highlights + executive brief + topic clusters + filter facets over the
    feed, within `window` (7d/30d), optionally narrowed by `country` / `topic`.

    Deterministic scoring makes the whole thing work with no LLM (mode 'mock'); a
    usable BYOK `ctx` adds LLM 'why it matters' lines + the brief over the top items
    only (mode 'live', or 'degraded' if the LLM call fails/partial). `generated_at`
    may be an ISO string supplied by the caller, else it is computed here.

    Returns: {generated_at, mode, window, highlights, brief, clusters, filters}.
    """
    window = (window or "7d").strip()
    if window not in ("7d", "30d"):
        window = "7d"
    country = (country or "").strip() or None
    topic = (topic or "").strip() or None

    # Short in-process cache — for BOTH mock and live. News moves slowly and a live
    # digest is expensive to synthesize, so serving a recent one for a few minutes keeps
    # the feed instant instead of re-running the model on every load.
    cache_key = (window, country, topic, bool(llm.available(ctx)))
    payload = _cache_get(cache_key)
    if payload is not None:
        payload["generated_at"] = generated_at or payload.get("generated_at") or _now_iso()
        return payload

    now_ts = time.time()
    window_secs = feed.window_seconds(window)
    items = feed.items_in_window(window, country=country, topic=topic, limit=400)

    # Score every item deterministically.
    scored = []
    for it in items:
        s, reasons, entities = score_item(it, now_ts, window_secs)
        scored.append({"item": it, "score": s, "reasons": reasons, "entities": entities})
    scored.sort(key=lambda r: (r["score"], r["item"].get("published_ts") or 0.0), reverse=True)

    top = scored[:_TOP_N]
    clusters_raw = _build_clusters(scored)

    # LLM enrichment over the top few items only (cost-bounded).
    mode = "mock"
    whys, brief = {}, None
    if llm.available(ctx):
        whys, brief = _llm_enrich(ctx, top[:_LLM_TOP_N])
        if brief and whys:
            mode = "live"
        elif brief or whys:
            mode = "degraded"   # partial LLM output
        else:
            mode = "degraded"   # ctx present but call failed → still deterministic body

    # Build highlights.
    highlights = []
    for i, row in enumerate(top):
        it = row["item"]
        why = whys.get(i) or _mock_why(it, row["reasons"], row["entities"])
        highlights.append({
            "item_id": it["id"],
            "title": (it.get("title") or "").strip(),
            "url": safe_url(it.get("url")),
            "source": (it.get("source") or "").strip(),
            "published": it.get("published") or "",
            "score": row["score"],
            "why": why,
            "entities": row["entities"],
        })

    # Build cluster payloads (strip the internal keys). Only the top few clusters
    # (already sorted by aggregate score) get a LIVE per-cluster LLM summary — this
    # caps a live request at (why + brief + _LLM_CLUSTER_TOP_N) sequential model
    # calls instead of one-per-topic (~13). The rest use the templated summary.
    clusters = []
    for i, c in enumerate(clusters_raw):
        if mode == "live" and i < _LLM_CLUSTER_TOP_N:
            csum = _llm_cluster_summary(_fast_ctx(ctx), c["_slug"], c["_rows"]) or _mock_cluster_summary(c["_slug"], [r["item"] for r in c["_rows"]])
        else:
            csum = _mock_cluster_summary(c["_slug"], [r["item"] for r in c["_rows"]])
        clusters.append({
            "topic": c["topic"],
            "summary": csum,
            "item_ids": c["item_ids"],
            "significance": c["significance"],
        })

    if not brief:
        brief = _mock_brief(highlights, clusters, window)

    # Filter facets = distinct countries/topics detected across the window.
    seen_countries, seen_topics = [], []
    for row in scored:
        for cn in row["entities"]["countries"]:
            if cn not in seen_countries:
                seen_countries.append(cn)
        for tp in row["entities"]["topics"]:
            label = _TOPIC_LABELS.get(tp, tp)
            if label not in seen_topics:
                seen_topics.append(label)

    payload = {
        "generated_at": generated_at or _now_iso(),
        "mode": mode,
        "window": window,
        "highlights": highlights,
        "brief": brief,
        "clusters": clusters,
        "filters": {
            "countries": sorted(seen_countries),
            "topics": sorted(seen_topics),
        },
    }

    # Cache the result (mock OR live) so repeat loads are instant (locked + size-capped).
    _cache_put(cache_key, payload, _CACHE_TTL)
    return payload


_CLUSTER_SYSTEM = (
    "You are a cross-border tax news editor. Given a topic and its recent headlines, write ONE "
    "plain-English sentence summarizing what is happening in that theme right now. No markdown, "
    "no preamble, one sentence. Do NOT invent facts beyond the headlines."
)


def _llm_cluster_summary(ctx, slug, rows):
    """One-sentence LLM cluster summary over the cluster's top few headlines. None on failure."""
    ev = _evidence_lines(rows[:5])
    if not ev:
        return None
    try:
        out = llm.complete(
            ctx, _CLUSTER_SYSTEM,
            f"Summarize the '{_TOPIC_LABELS.get(slug, slug)}' theme in one sentence.",
            ev, max_tokens=120,
        )
        out = (out or "").strip()
        return out or None
    except Exception:
        return None
