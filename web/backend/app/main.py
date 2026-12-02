"""TaxLens API — grounded, corroborated tax-research assistant over the private KB."""
import os
import re
import sys
import hmac
import json
import time
import random
import threading
import platform
from typing import Optional, List
from collections import Counter
from fastapi import FastAPI, HTTPException, Header, Depends, Request, Cookie, Response
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

from . import gemini, auth, ratelimit, mailer, glossary, feed, treaties, history, forms, qc, primary, scenario
from . import watch   # live source watch: law-change detection over KB authority pages
from . import follows, structure   # per-user country follows/alerts + holding-structure optimizer
from . import apikeys, llm, keyctx, profile
from . import assistant, agent as agent_mod, digest   # "AI Everywhere" features (plain-function modules)
from . import orchestrator   # V3: runtime multi-agent specialist team (concurrent, mostly deterministic)
from .db import connect, connect_rw, country_index, db_path
from .config import get_setting, dev_auth_enabled
from .corroborate import assess
from .families import FAMILY, EXCLUDED
from .retrieval import safe_url, structured_facts, detect_country, fts_search

# In prod (the image sets TAXLENS_PROD=1) hide the interactive docs + OpenAPI schema so the
# full route/parameter map isn't handed to anyone unauthenticated. Kept on for local dev.
_PROD = bool(os.environ.get("TAXLENS_PROD") or os.environ.get("TAXLENS_COOKIE_SECURE"))
app = FastAPI(title="TaxLens API", version="1.0",
              docs_url=None if _PROD else "/docs",
              redoc_url=None if _PROD else "/redoc",
              openapi_url=None if _PROD else "/openapi.json")

# CORS origins come from TAXLENS_CORS_ORIGINS (comma-separated), defaulting to the local Vite
# dev origins. In production set it to the exact prod domain(s), e.g.
#   TAXLENS_CORS_ORIGINS="https://taxlens.example.com"
# We NEVER wildcard ("*") here: this API sends credentials (the httpOnly session cookie), and
# "*" + credentials is both forbidden by browsers and a CSRF-grade footgun. An explicit list
# keeps the allowed origins pinned. Blank/whitespace entries are dropped; if the var resolves
# to nothing usable we fall back to the localhost defaults rather than an empty (deny-all) list.
_DEFAULT_CORS_ORIGINS = ["http://localhost:5173", "http://127.0.0.1:5173"]
_cors_origins = [o.strip() for o in os.environ.get("TAXLENS_CORS_ORIGINS", "").split(",") if o.strip()]
if not _cors_origins:
    _cors_origins = _DEFAULT_CORS_ORIGINS
app.add_middleware(
    CORSMiddleware,
    allow_origins=_cors_origins,
    allow_credentials=True,
    allow_methods=["*"], allow_headers=["*"],
)


# ---------------------------------------------------------------------------
# In-app ALWAYS-ON refresh loop. Hugging Face Spaces has no OS cron, so the feed
# and source-watch would go stale unless the process refreshes itself. A single
# daemon thread does that: feed.refresh() ~every 3h, watch.seed_from_kb()+
# check_all() ~every 6h. Each pass is wrapped so a failure never crashes the app,
# and a module-level guard ensures only ONE loop runs even if startup fires twice.
# Gated behind TAXLENS_AUTO_REFRESH: default ON in prod (TAXLENS_PROD / the
# cookie-secure prod image), OFF for local dev so a laptop isn't hammered.
# ---------------------------------------------------------------------------
_FEED_REFRESH_EVERY = 3 * 3600     # feed.refresh() cadence
_WATCH_REFRESH_EVERY = 6 * 3600    # watch seed + check_all() cadence
_REFRESH_TICK = 60                 # loop wakes this often to check what's due
_refresh_started = False           # module-level guard: only ONE loop ever runs
_refresh_lock = threading.Lock()


def _auto_refresh_enabled() -> bool:
    """Whether the in-app refresh loop should run. TAXLENS_AUTO_REFRESH overrides
    everything (1/true/on → on, 0/false/off → off). Unset → default ON in prod
    (TAXLENS_PROD or the cookie-secure prod image), OFF for local dev."""
    raw = os.environ.get("TAXLENS_AUTO_REFRESH")
    if raw is not None and raw.strip() != "":
        return raw.strip().lower() in ("1", "true", "yes", "on")
    return _PROD


def _refresh_loop():
    """Daemon body: after a short jittered warm-up, run feed/watch refreshes on
    their own cadences. Each call is isolated in try/except so one failure never
    stops the loop or touches request handling."""
    time.sleep(random.uniform(20, 60))   # jittered warm-up: don't refresh at boot
    next_feed = 0.0    # due immediately on first eligible tick
    next_watch = 0.0
    while True:
        now = time.monotonic()
        if now >= next_feed:
            next_feed = now + _FEED_REFRESH_EVERY
            try:
                added = feed.refresh()
                print(f"[auto-refresh] feed.refresh() added {added} item(s)", file=sys.stderr)
            except Exception as e:
                print(f"[auto-refresh] feed.refresh() failed: {e}", file=sys.stderr)
        if now >= next_watch:
            next_watch = now + _WATCH_REFRESH_EVERY
            try:
                seeded = watch.seed_from_kb()
                result = watch.check_all(60)
                print(f"[auto-refresh] watch seeded {seeded}, {result}", file=sys.stderr)
            except Exception as e:
                print(f"[auto-refresh] watch pass failed: {e}", file=sys.stderr)
        time.sleep(_REFRESH_TICK)


def _start_refresh_loop():
    """Start the single background refresh daemon (idempotent). Never blocks
    startup — the thread is a daemon and does its first work after a delay."""
    global _refresh_started
    if not _auto_refresh_enabled():
        print("[auto-refresh] disabled (TAXLENS_AUTO_REFRESH off / not a prod deploy)",
              file=sys.stderr)
        return
    with _refresh_lock:
        if _refresh_started:
            return   # a prior startup already launched it
        _refresh_started = True
    t = threading.Thread(target=_refresh_loop, name="taxlens-auto-refresh", daemon=True)
    t.start()
    print("[auto-refresh] background refresh loop started "
          "(feed ~3h, source-watch ~6h)", file=sys.stderr)


@app.on_event("startup")
def _startup():
    history.ensure_schema()   # self-heal: add chat-history tables to a pre-existing DB
    qc.ensure_schema()        # self-heal: add the fact-QC verdict cache table
    primary.ensure_schema()   # self-heal: add the IRS primary-treaty table
    apikeys.ensure_schema()   # self-heal: add the per-user BYOK key tables
    profile.ensure_schema()   # self-heal: add the per-user profile + memory tables (V2 personalization)
    watch.ensure_schema()     # self-heal: add the live source-watch tables (law-change detection)
    follows.ensure_schema()   # self-heal: add the per-user country-follow table (follows & alerts)
    auth.ensure_tokens_hashed()  # migrate any pre-existing RAW session tokens -> hashed (no lock-out)
    # Fresh/sanitized DB (the shipped image wipes the users table for PII): seed the
    # break-glass owner(s) as admin so a deploy isn't locked out of its own login.
    try:
        _c = connect_rw()
        if _c.execute("SELECT COUNT(*) FROM users").fetchone()[0] == 0:
            from datetime import datetime, timezone
            _now = datetime.now(timezone.utc).isoformat(timespec="seconds")
            for _e in auth.OWNER_EMAILS:
                _c.execute("INSERT OR IGNORE INTO users(email,role,added_at,added_by) "
                           "VALUES(?,?,?,?)", (_e, "admin", _now, "bootstrap"))
            _c.commit()
        _c.close()
    except Exception:
        pass
    # SHIP SAFETY: the localhost dev-login (on-screen OTP) must NEVER run on a real deploy —
    # it would be a full 2FA bypass. The prod image sets TAXLENS_COOKIE_SECURE=1; if dev-auth
    # is somehow still enabled there (e.g. a stray TAXLENS_LOCAL/TAXLENS_DEV_AUTH leaked into
    # the prod env), refuse to boot rather than silently ship the bypass.
    if os.environ.get("TAXLENS_COOKIE_SECURE") and dev_auth_enabled():
        raise RuntimeError(
            "Refusing to start: dev-auth (TAXLENS_DEV_AUTH/TAXLENS_LOCAL) is enabled on a "
            "production deploy (TAXLENS_COOKIE_SECURE is set). Remove those flags from the "
            "production environment — real email 2FA must be used in prod."
        )
    # ALWAYS-ON in-app refresh loop (HF Spaces has no OS cron). Env-gated + guarded
    # so only one daemon runs; never blocks startup.
    _start_refresh_loop()


class AskBody(BaseModel):
    query: str = Field(..., min_length=1, max_length=2000)   # HIGH-4: cap query size
    conversation_id: Optional[int] = None                    # follow-up within an existing thread


class LoginBody(BaseModel):
    email: str = Field(..., max_length=254)


class VerifyBody(BaseModel):
    email: str = Field(..., max_length=254)
    code: str = Field(..., min_length=4, max_length=12)


class DemoBody(BaseModel):
    email: str = Field(..., max_length=254)
    password: str = Field(..., min_length=1, max_length=256)


def _demo_password() -> str:
    """The shared demo password, or "" when the feature is disabled. Reading the env
    live (not at import) keeps it testable and lets a deploy toggle it via config only."""
    return os.environ.get("TAXLENS_DEMO_PASSWORD") or ""


def demo_enabled() -> bool:
    """Demo sign-in exists ONLY when TAXLENS_DEMO_PASSWORD is set (non-empty). Unset →
    the endpoint 404s and the normal email-2FA path is the only way in."""
    return bool(_demo_password())


class ExplainBody(BaseModel):
    query: str = Field(..., min_length=1, max_length=2000)


@app.middleware("http")
async def security_headers(request: Request, call_next):   # MEDIUM-3
    resp = await call_next(request)
    resp.headers["X-Content-Type-Options"] = "nosniff"
    resp.headers["X-Frame-Options"] = "DENY"
    resp.headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    # CSP: the /api surface serves only JSON → lock it down hard. Everything else is the
    # single-container SPA (StaticFiles mount at the end of this file), which loads its
    # own bundled JS/CSS, the Google Fonts stylesheet/woff2 (index.html), and calls the
    # same-origin API.
    if request.url.path.startswith("/api"):
        resp.headers["Content-Security-Policy"] = "default-src 'none'; frame-ancestors 'none'"
    else:
        resp.headers["Content-Security-Policy"] = (
            "default-src 'self'; script-src 'self'; "
            "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
            "img-src 'self' data:; font-src 'self' data: https://fonts.gstatic.com; "
            "connect-src 'self'; "
            "base-uri 'self'; object-src 'none'; frame-ancestors 'none'"
        )
    return resp


# The browser holds the session token in an httpOnly cookie (not JS-readable → XSS
# can't steal it); API clients (curl, scripts) may still use the Authorization header.
_SESSION_COOKIE = "tl_session"


def _token(authorization: Optional[str]) -> Optional[str]:
    if authorization and authorization.lower().startswith("bearer "):
        return authorization.split(" ", 1)[1].strip()
    return None


def _bearer(authorization: Optional[str], cookie: Optional[str]) -> Optional[str]:
    """Session token from the httpOnly cookie (browser) OR the Authorization header
    (API clients). Cookie takes precedence."""
    return cookie or _token(authorization)


def _client_ip(request: Request) -> str:
    """The real client IP for rate-limiting. Behind a reverse proxy (HF Spaces, Caddy)
    request.client.host is the PROXY's IP, so read X-Forwarded-For instead. Proxies APPEND
    to whatever the client sent, so the left-most entries are attacker-controlled: take the
    entry TAXLENS_TRUSTED_PROXIES hops from the right (default 1 = the address our own
    proxy saw)."""
    xff = request.headers.get("x-forwarded-for")
    if xff:
        parts = [p.strip() for p in xff.split(",") if p.strip()]
        try:
            hops = max(1, int(os.environ.get("TAXLENS_TRUSTED_PROXIES", "1")))
        except ValueError:
            hops = 1
        if parts:
            return parts[-hops] if len(parts) >= hops else parts[0]
    return request.client.host if request.client else "unknown"


GUEST_LLM_PER_HOUR = 200   # shared by ALL guests; past it guests get grounded answers only


def deny_guest(user):
    """Block guest sessions from endpoints that store data or spend money on the owner's behalf."""
    if user.get("role") == "guest":
        raise HTTPException(403, "Sign in to use this feature.")


def current_user(authorization: Optional[str] = Header(None),
                 tl_session: Optional[str] = Cookie(None)):
    """Returns the session user or None (does not raise)."""
    return auth.session(_bearer(authorization, tl_session))


def require_auth(authorization: Optional[str] = Header(None),
                 tl_session: Optional[str] = Cookie(None)):
    user = auth.session(_bearer(authorization, tl_session))
    if not user:
        raise HTTPException(401, "Sign in required.")
    return user


def require_role(*roles):
    def dep(user=Depends(require_auth)):
        if user["role"] not in roles:
            raise HTTPException(403, f"Requires role: {' or '.join(roles)}")
        return user
    return dep


# ---- BYOK: per-request LLM resolution ----
def _user_llm(user):
    """Resolve the caller's bring-your-own-key context, install it for this request
    (so the shared Gemini pipeline picks it up via config), and return provider-
    appropriate callables: (ctx, generate, explain, memo). All None when the user
    has no key → grounded/mock mode. Caller MUST `keyctx.clear()` in a finally."""
    if user.get("role") == "guest" and not ratelimit.allow("guest-llm-global", GUEST_LLM_PER_HOUR, 3600):
        ctx = None   # guest LLM budget spent: grounded answers only, no spend on the owner's key
    else:
        ctx = apikeys.resolve(user["email"])
    keyctx.set_ctx(ctx)
    if not ctx:
        return None, None, None, None
    if ctx.get("provider") == "gemini":
        # Keep the full native pipeline (memo + QC integrate through the gemini module),
        # now transparently using THIS user's key via the config BYOK override.
        ok = gemini.available()
        return (ctx, gemini.generate if ok else None,
                gemini.explain if ok else None, gemini.generate_memo if ok else None)
    # Any non-gemini provider in llm.PROVIDERS (openai / anthropic / nvidia — NVIDIA NIM is
    # OpenAI-compatible so llm handles it identically) routes through the multi-provider
    # dispatcher. This branch is intentionally provider-agnostic: it never hard-codes names.
    gen = lambda query, evidence, history=None: llm.answer(ctx, query, evidence, history)
    exp = lambda query, evidence, history=None: llm.explain(ctx, query, evidence, history)
    return ctx, gen, exp, None   # memo stays Gemini-specific for now


def _gemini_live(ctx):
    """Whether to attempt the Gemini-only extras (forms note) for this request."""
    return bool(ctx and ctx.get("provider") == "gemini")


# ---- auth endpoints ----
@app.post("/api/auth/request-code")
def auth_request_code(body: LoginBody, request: Request):
    ip = _client_ip(request)
    email = (body.email or "").strip().lower()
    if not ratelimit.allow(f"reqcode-ip:{ip}", 10, 900):
        raise HTTPException(429, "Too many requests. Try again in a few minutes.")
    if not ratelimit.allow(f"reqcode-email:{email}", 3, 3600):   # 3 / hour / email
        raise HTTPException(429, "Too many codes requested for this email. Try again later.")
    # Generic response regardless of allowlist membership (anti-enumeration).
    resp = {"sent": True}
    r = auth.request_code(email)
    if r.get("allowed"):
        if mailer.is_configured():
            try:
                mailer.send_code(email, r["code"])
            except Exception:
                # SECURITY: SMTP is configured but the send failed. NEVER leak the
                # OTP in the response (that was a full 2FA bypass). Fail loud — the
                # 503 is logged by the server; the user simply retries.
                raise HTTPException(503, "Couldn't send your verification code right now. Please try again shortly.")
        elif dev_auth_enabled():
            # LOCAL DEV ONLY (TAXLENS_DEV_AUTH=1, off by default): surface the code so
            # the owner isn't locked out before SMTP is set up. This is the ONLY path
            # that ever returns the code.
            resp["dev_mode"] = True
            resp["dev_code"] = r["code"]
        else:
            # No delivery configured and dev-auth not enabled. Do NOT leak the OTP, and
            # do NOT reveal allowlist membership via a distinct status/body — keep the
            # response byte-identical to the non-allowlisted case and tell the OPERATOR
            # via the server log (anti-enumeration + no 2FA bypass).
            print("[auth] verification code requested but no delivery is configured; set "
                  "SMTP_USER/SMTP_APP_PASSWORD, or TAXLENS_DEV_AUTH=1 for local dev.", file=sys.stderr)
    return resp


@app.post("/api/auth/verify")
def auth_verify(body: VerifyBody, request: Request, response: Response):
    email = (body.email or "").strip().lower()
    if not ratelimit.allow(f"verify:{email}", 6, 600):   # 6 / 10 min / email
        raise HTTPException(429, "Too many attempts. Request a new code in a few minutes.")
    res = auth.verify_code(email, body.code)
    if not res["ok"]:
        if res["reason"] == "locked":
            raise HTTPException(429, "Too many wrong attempts. Request a new code.")
        raise HTTPException(403, "That code is invalid or expired. Request a new one.")
    # Set the token as an httpOnly cookie — the browser stores it here (NOT in JS-readable
    # localStorage), so XSS can't exfiltrate it. secure=False on localhost http; set
    # TAXLENS_COOKIE_SECURE=1 in production (https).
    response.set_cookie(_SESSION_COOKIE, res["token"], max_age=86400, httponly=True,
                        samesite="lax", secure=bool(os.environ.get("TAXLENS_COOKIE_SECURE")), path="/")
    # Do NOT echo the raw token in the JSON body — the httpOnly cookie above is the
    # session store, and a body token would be readable by any JS (XSS-exfiltratable).
    return {"email": res["email"], "role": res["role"]}


@app.post("/api/auth/demo")
def auth_demo(body: DemoBody, request: Request, response: Response):
    """ENV-GATED demo login: no email/SMTP needed. Active ONLY when
    TAXLENS_DEMO_PASSWORD is set — otherwise 404, so it can never weaken the 2FA
    path in a real deploy. On success it issues the SAME httpOnly session cookie
    as /api/auth/verify. The password is compared in constant time
    (hmac.compare_digest); the email must be on the company/owner allowlist."""
    secret = _demo_password()
    if not secret:
        raise HTTPException(404, "Not found.")   # disabled → indistinguishable from a missing route
    ip = _client_ip(request)
    if not ratelimit.allow(f"demo-ip:{ip}", 8, 600):   # 8 / 10 min / ip
        raise HTTPException(429, "Too many attempts. Try again in a few minutes.")
    email = (body.email or "").strip().lower()
    # Constant-time password compare; only issue a session for an allowlisted email.
    pw_ok = hmac.compare_digest((body.password or "").encode(), secret.encode())
    if not (auth.is_allowed_email(email) and pw_ok):
        raise HTTPException(403, "Demo sign-in failed.")
    res = auth.login(email)   # reuses the exact same allowlist gate + session mint
    if not res:
        raise HTTPException(403, "Demo sign-in failed.")   # allowlisted but not a provisioned user
    auth.audit(email, "login", "demo")
    response.set_cookie(_SESSION_COOKIE, res["token"], max_age=86400, httponly=True,
                        samesite="lax", secure=bool(os.environ.get("TAXLENS_COOKIE_SECURE")), path="/")
    return {"email": res["email"], "role": res["role"]}


@app.post("/api/auth/guest")
def auth_guest(request: Request, response: Response):
    """ENV-GATED guest access (TAXLENS_GUEST=1): an anonymous, ask-only session with
    role 'guest'. Admin and dev routes reject it via require_role. Disabled → 404.
    Rate-limited per IP so one visitor can't mint sessions to dodge the per-user limits."""
    if not auth.guest_enabled():
        raise HTTPException(404, "Not found.")
    ip = _client_ip(request)
    if not ratelimit.allow(f"guest-ip:{ip}", 5, 3600):   # 5 guest sessions / hour / ip
        raise HTTPException(429, "Too many guest sessions from this network. Try again later.")
    if not ratelimit.allow("guest-global", 200, 3600):   # hard ceiling even if IPs are spoofed
        raise HTTPException(429, "Guest access is busy right now. Try again later.")
    res = auth.guest_login()
    auth.audit(res["email"], "login", "guest")
    response.set_cookie(_SESSION_COOKIE, res["token"], max_age=int(auth.GUEST_TTL.total_seconds()),
                        httponly=True, samesite="lax",
                        secure=bool(os.environ.get("TAXLENS_COOKIE_SECURE")), path="/")
    return {"email": res["email"], "role": res["role"]}


@app.get("/api/auth/me")
def auth_me(user=Depends(require_auth)):
    return user


@app.post("/api/auth/logout")
def auth_logout(response: Response, authorization: Optional[str] = Header(None),
                tl_session: Optional[str] = Cookie(None)):
    auth.logout(_bearer(authorization, tl_session))
    response.delete_cookie(_SESSION_COOKIE, path="/")
    return {"ok": True}


@app.get("/api/health")
def health():
    con = connect()
    n = con.execute("SELECT COUNT(*) FROM pages").fetchone()[0]
    s = con.execute("SELECT COUNT(*) FROM stats").fetchone()[0]
    con.close()
    # Report the REAL LLM state (live/degraded/mock) via a cached probe — not just
    # "is a key configured", which lied "live" while the key was quota-exhausted.
    mode = gemini.live_status()
    if mode != "live":
        # The Gemini pipeline may be off while a GLOBAL key (e.g. NVIDIA in
        # backend/.env) powers the app — health must reflect the provider that
        # actually answers, or the UI shows "Demo" while answers are live.
        g = apikeys._global_ctx()
        if g:
            mode = llm.probe_status(g)
    return {"ok": True, "mode": mode, "pages": n, "stat_rows": s, "demo": demo_enabled(),
            "guest": auth.guest_enabled()}


@app.get("/api/countries")
def list_countries(user=Depends(require_auth)):
    """Country catalog for the cross-border pickers, with coverage flags.

    Built from the KB country catalog (country_index → iso2/iso3/name) joined to
    the two data tables that back the app's country features:
      - has_rates:   the country appears in `tax_rates` (PwC headline rates; ~49 covered).
      - has_revenue: the country appears in `stats` under a World Bank tax-revenue
                     indicator with an actual value (GC.TAX.* family; ~200 covered).
    NOTE on ISO width: tax_rates.iso is ISO-2, stats.iso is ISO-3 — we match each on
    the correct code so the flags are accurate. Two cheap distinct-scan queries, then a
    pure in-memory map over the catalog. Sorted by name."""
    con = connect()
    try:
        rate_iso2 = {r[0] for r in con.execute("SELECT DISTINCT iso FROM tax_rates")}
        rev_iso3 = {r[0] for r in con.execute(
            "SELECT DISTINCT iso FROM stats WHERE indicator LIKE 'GC.TAX%' AND value IS NOT NULL"
        )}
    finally:
        con.close()
    out = [
        {
            "iso2": c["iso2"],
            "iso3": c["iso3"],
            "name": c["name"],
            "has_rates": c["iso2"] in rate_iso2,
            "has_revenue": c["iso3"] in rev_iso3,
        }
        for c in country_index()
    ]
    out.sort(key=lambda c: c["name"])
    return out


def _rate_num(raw):
    """Parse a tax_rates.rate_pct TEXT cell into a float, or None when absent.

    Values are headline percentages ('21', '37'); the only non-numeric marker in
    the data is 'NA' (e.g. VAT where no federal VAT exists). We never invent a
    number — anything that isn't cleanly numeric becomes null."""
    if raw is None:
        return None
    s = str(raw).strip()
    if not s or s.upper() == "NA":
        return None
    try:
        return float(s)
    except ValueError:
        return None


@app.get("/api/explore")
def explore(user=Depends(require_auth)):
    """Global Tax Explorer: one flat row per country that has ANY headline rate.

    Grounded purely in the KB. For each country in `tax_rates` we take, per
    tax_type, the value from the latest tax_year present (CIT, VAT_GST, PIT_top,
    WHT_dividends/interest/royalties). `has_us_treaty` is true when the country
    appears as a partner (partner_iso) in `irs_treaty_wht`. `sources` is the set
    of independent publisher families backing that country's rows (plus IRS when a
    US treaty exists). Nulls where a rate is absent — no invented numbers. Two
    cheap single-pass scans, then an in-memory fold; sorted by name."""
    con = connect()
    try:
        rate_rows = con.execute(
            "SELECT iso, tax_type, rate_pct, tax_year, source_slug FROM tax_rates"
        ).fetchall()
        treaty_partners = {
            r[0] for r in con.execute(
                "SELECT DISTINCT partner_iso FROM irs_treaty_wht"
            )
        }
    finally:
        con.close()

    _COLS = {
        "CIT": "cit",
        "VAT_GST": "vat",
        "PIT_top": "pit_top",
        "WHT_dividends": "wht_dividends",
        "WHT_interest": "wht_interest",
        "WHT_royalties": "wht_royalties",
    }
    # Per (iso, tax_type): keep the row from the latest tax_year seen.
    best: dict = {}          # (iso, tax_type) -> (year, rate_pct)
    families: dict = {}      # iso -> set(family)
    for iso, ttype, rate_pct, year, slug in rate_rows:
        if ttype not in _COLS:
            continue
        y = year or ""
        cur = best.get((iso, ttype))
        if cur is None or y > cur[0]:
            best[(iso, ttype)] = (y, rate_pct)
        fam = FAMILY.get(slug)
        if fam:
            families.setdefault(iso, set()).add(fam)

    out = []
    for c in country_index():
        iso2 = c["iso2"]
        if iso2 not in families and not any((iso2, t) in best for t in _COLS):
            continue  # no rate data at all — skip
        row = {
            "iso2": iso2,
            "iso3": c["iso3"],
            "name": c["name"],
            "cit": None, "vat": None, "pit_top": None,
            "wht_dividends": None, "wht_interest": None, "wht_royalties": None,
        }
        for ttype, col in _COLS.items():
            hit = best.get((iso2, ttype))
            if hit is not None:
                row[col] = _rate_num(hit[1])
        has_treaty = iso2 in treaty_partners
        row["has_us_treaty"] = has_treaty
        fam = set(families.get(iso2, ()))
        if has_treaty:
            fam.add("IRS")
        row["sources"] = sorted(fam)
        out.append(row)

    out.sort(key=lambda r: r["name"])
    return out


@app.post("/api/ask")
def ask(body: AskBody, user=Depends(require_auth)):
    if not ratelimit.allow(f"ask:{user['email']}", 30, 60):   # 30 / min per user
        raise HTTPException(429, "Slow down — too many questions. Try again shortly.")
    q = (body.query or "").strip()
    if not q:
        raise HTTPException(400, "empty query")

    # Resolve the conversation: a follow-up must reference one the caller owns;
    # otherwise this is the first turn of a brand-new thread.
    conv_id = body.conversation_id
    prior = None
    if conv_id is not None:
        if not history.owns(user["email"], conv_id):
            raise HTTPException(404, "No such conversation.")
        prior = history.recent_turns(conv_id)

    con = connect()
    try:
        ctx, gen, _exp, memo = _user_llm(user)   # BYOK: this user's own key (or None → mock)
        res = assess(con, q, gemini=gen, history=prior, memo_gen=memo)
        # Attach curated forms & rules relevant to the detected country + topic (reference data).
        country = detect_country(con, q)
        fact_keys = [c.get("fact_key") for c in res.get("claims", []) if c.get("fact_key")]
        fc = forms.contextual(con, country["iso2"] if country else None, fact_keys, q, _gemini_live(ctx))
        res["relevant_forms"] = fc["items"]
        res["forms_note"] = fc["note"]
    finally:
        con.close()
        keyctx.clear()

    # Persist the exchange (creating the thread on the first turn) so it shows in history.
    if conv_id is None:
        conv_id = history.create_conversation(user["email"], q)
    history.append_exchange(conv_id, q, res.get("answer", ""), res)

    auth.audit(user["email"], "ask", q[:200])
    res["conversation_id"] = conv_id
    return res


@app.post("/api/explain")
def explain(body: ExplainBody, user=Depends(require_auth)):
    if not ratelimit.allow(f"explain:{user['email']}", 20, 60):
        raise HTTPException(429, "Slow down — too many requests. Try again shortly.")
    q = (body.query or "").strip()
    con = connect()
    try:
        ctx, _gen, exp, _memo = _user_llm(user)   # BYOK: this user's own key (or None → mock)
        res = assess(con, q, gemini=exp, explain=True)
        # Attach curated forms & rules relevant to the detected country + topic (reference data).
        country = detect_country(con, q)
        fact_keys = [c.get("fact_key") for c in res.get("claims", []) if c.get("fact_key")]
        fc = forms.contextual(con, country["iso2"] if country else None, fact_keys, q, _gemini_live(ctx))
        res["relevant_forms"] = fc["items"]
        res["forms_note"] = fc["note"]
    finally:
        con.close()
        keyctx.clear()
    auth.audit(user["email"], "explain", q[:200])
    return res


# =========================== Per-page AI assistant (contract §3) ====
class AssistantExplainBody(BaseModel):
    page: str = Field(..., min_length=1, max_length=40)
    question: Optional[str] = Field(None, max_length=2000)
    selection: Optional[str] = Field(None, max_length=400)
    context: Optional[str] = Field(None, max_length=4000)   # summary of what's on screen
    level: Optional[str] = Field(None, max_length=8)         # "plain" | "pro"


@app.post("/api/assistant/explain")
def assistant_explain(body: AssistantExplainBody, user=Depends(require_auth)):
    """Grounded, page-aware explanation (a term/figure the user clicked, or a typed
    question) over the KB. BYOK LLM when available; deterministic mock otherwise."""
    if not ratelimit.allow(f"assistant:{user['email']}", 30, 60):   # 30 / min per user
        raise HTTPException(429, "Slow down — too many requests. Try again shortly.")
    ctx, _gen, _exp, _memo = _user_llm(user)   # BYOK: installs the caller's key ctx
    try:
        return assistant.explain(ctx, body.page, body.question, body.selection,
                                 body.context, body.level or "pro")
    finally:
        keyctx.clear()


@app.get("/api/assistant/help")
def assistant_help(page: str, user=Depends(require_auth)):
    """Static page-help card (title, blurb, tips) — works with zero LLM; powers the
    Copilot dock's default state."""
    return assistant.page_help(page)


# =========================== Vision / image decode (V2 §1/§4) =======
class VisionBody(BaseModel):
    # image is a client-downscaled JPEG data URI (≤1024px, q≈0.7). 12MB body cap is a
    # hard backstop; assistant/llm re-validate the data-URI shape + decoded byte size.
    image: str = Field(..., min_length=1, max_length=12_000_000)
    question: Optional[str] = Field(None, max_length=2000)
    page: Optional[str] = Field(None, max_length=40)
    level: Optional[str] = Field(None, max_length=8)   # "plain" | "pro"


@app.post("/api/assistant/vision")
def assistant_vision(body: VisionBody, user=Depends(require_auth)):
    """Read an uploaded screenshot/photo (tax form, notice, code reference) with the
    caller's BYOK vision model, then ground the explanation in their KB sources.
    Mock-safe: with no vision key it returns friendly guidance (mode 'mock'). Only
    accepts inline data: URIs — never fetches a remote URL (no SSRF)."""
    if not ratelimit.allow(f"vision:{user['email']}", 10, 60):   # 10 / min per user (vision is costly)
        raise HTTPException(429, "Slow down — too many image reads. Try again shortly.")
    ctx, _gen, _exp, _memo = _user_llm(user)   # BYOK: installs the caller's key ctx
    try:
        pctx = profile.personalization_context(user["email"])
        res = assistant.decode_image(ctx, body.image, body.question, body.page,
                                     body.level or "pro", pctx)
    finally:
        keyctx.clear()
    # Remember the topic (question or a generic marker) for future personalization —
    # never store the raw image, only a short label.
    profile.remember(user["email"], "image", (body.question or "screenshot")[:120])
    return res


# =========================== Personalization / profile (V2 §2) ======
class ProfileBody(BaseModel):
    display_name: Optional[str] = Field(None, max_length=120)
    role_title: Optional[str] = Field(None, max_length=120)
    jurisdictions: Optional[List[str]] = Field(None, max_length=20)
    reading_default: Optional[str] = Field(None, max_length=8)   # "plain" | "pro"


@app.get("/api/profile")
def get_user_profile(user=Depends(require_auth)):
    """The caller's personalization profile (name/role/jurisdictions/reading default +
    onboarded flag). Sane defaults when the row is absent — never 404s."""
    return profile.get_profile(user["email"])


@app.post("/api/profile")
def set_user_profile(body: ProfileBody, user=Depends(require_auth)):
    """Update whitelisted profile fields (partial patch). update_profile ignores unknown
    keys, coerces jurisdictions to a JSON string array, and clamps reading_default."""
    if not ratelimit.allow(f"profile:{user['email']}", 20, 60):
        raise HTTPException(429, "Too many profile updates — wait a moment and try again.")
    fields = {k: v for k, v in body.model_dump().items() if v is not None}
    return profile.update_profile(user["email"], **fields)


# =========================== Guided-trust onboarding (V2 §3) =========
_ONBOARDING_STEPS = [
    {"id": "welcome", "title": "Welcome to TaxLens",
     "body": "Grounded international-tax research built for tax pros. Every answer is "
             "pulled from your vetted sources — and shows its work."},
    {"id": "trust", "title": "Why you can trust it",
     "body": "TaxLens only answers from your sources, cites each claim with a clickable link, "
             "and flags corroborated vs single-source facts. If something isn't in your "
             "sources, it says so instead of guessing."},
    {"id": "profile", "title": "Make it yours",
     "body": "Tell us your name, role, and focus jurisdictions, and pick Plain-English or "
             "Professional explanations. We tailor answers to you — nothing is shared."},
    {"id": "ask", "title": "Ask anything",
     "body": "Ask a question in plain language. Every answer is grounded, cited, and honest "
             "about what the sources do and don't say. It is research, not tax advice."},
    {"id": "vision", "title": "Confused by a form or code?",
     "body": "Drop or paste a screenshot of a tax form, notice, or code section in the "
             "Copilot dock — TaxLens reads it and explains it against your sources."},
]


@app.get("/api/onboarding")
def get_onboarding(user=Depends(require_auth)):
    """First-run guided-trust tour payload: onboarded flag, static steps, trust points,
    and a personalized greeting. Zero-LLM (all deterministic)."""
    prof = profile.get_profile(user["email"])
    return {"onboarded": prof.get("onboarded", False),
            "steps": _ONBOARDING_STEPS,
            "trust_points": profile.TRUST_POINTS,
            "greeting": profile.greeting(user["email"])}


@app.post("/api/onboarding/complete")
def complete_onboarding(user=Depends(require_auth)):
    """Mark the onboarding tour as finished for this user."""
    profile.set_onboarded(user["email"], True)
    return {"ok": True}


# =========================== Action agent (contract §4) =============
class AgentPlanBody(BaseModel):
    goal: str = Field(..., min_length=1, max_length=2000)
    page: Optional[str] = Field(None, max_length=40)
    context: Optional[str] = Field(None, max_length=4000)


class AgentActBody(BaseModel):
    tool: str = Field(..., min_length=1, max_length=40)
    args: dict = Field(default_factory=dict)


@app.post("/api/agent/plan")
def agent_plan(body: AgentPlanBody, user=Depends(require_auth)):
    """Propose an ordered, approve-before-run plan for a goal. Planning changes NOTHING
    (every step is a proposal the user approves individually via /api/agent/act)."""
    if not ratelimit.allow(f"agent-plan:{user['email']}", 30, 60):   # 30 / min per user
        raise HTTPException(429, "Slow down — too many requests. Try again shortly.")
    ctx, _gen, _exp, _memo = _user_llm(user)   # BYOK: installs the caller's key ctx
    try:
        return agent_mod.plan(ctx, body.goal, body.page, body.context)
    finally:
        keyctx.clear()


@app.post("/api/agent/act")
def agent_act(body: AgentActBody, user=Depends(require_auth)):
    """Execute ONE approved step against the real engines. admin_* tools require the
    admin role SERVER-SIDE — agent_mod.act raises HTTPException(403) for a non-admin.
    act() manages its own per-step BYOK keyctx, so we pass the user (not a ctx)."""
    if not ratelimit.allow(f"agent-act:{user['email']}", 30, 60):   # 30 / min per user
        raise HTTPException(429, "Slow down — too many requests. Try again shortly.")
    return agent_mod.act(user, body.tool, body.args)


# =========================== Chat history (per-user) ================
class RenameBody(BaseModel):
    title: str = Field(..., min_length=1, max_length=120)


@app.get("/api/conversations")
def list_conversations(user=Depends(require_auth)):
    return history.list_conversations(user["email"])


@app.get("/api/conversations/{conv_id}")
def get_conversation(conv_id: int, user=Depends(require_auth)):
    conv = history.get_conversation(user["email"], conv_id)
    if conv is None:
        raise HTTPException(404, "No such conversation.")
    return conv


@app.patch("/api/conversations/{conv_id}")
def rename_conversation(conv_id: int, body: RenameBody, user=Depends(require_auth)):
    if not history.rename_conversation(user["email"], conv_id, body.title):
        raise HTTPException(404, "No such conversation.")
    return {"ok": True}


@app.delete("/api/conversations/{conv_id}")
def delete_conversation(conv_id: int, user=Depends(require_auth)):
    if not history.delete_conversation(user["email"], conv_id):
        raise HTTPException(404, "No such conversation.")
    return {"ok": True}


@app.get("/api/glossary")
def get_glossary(user=Depends(require_auth)):
    return glossary.terms()


@app.get("/api/feed")
def get_feed(source: Optional[str] = None, limit: int = 60, user=Depends(require_auth)):
    return {"items": feed.latest(min(limit, 200), source), **feed.stats()}


@app.post("/api/feed/refresh")
def refresh_feed(user=Depends(require_auth)):
    deny_guest(user)
    if not ratelimit.allow(f"feed-refresh:{user['email']}", 4, 300):
        raise HTTPException(429, "Refreshing too often — wait a minute and try again.")
    added = feed.refresh()
    return {"added": added, **feed.stats()}


@app.get("/api/feed/digest")
def feed_digest(window: Optional[str] = None, country: Optional[str] = None,
                topic: Optional[str] = None, user=Depends(require_auth)):
    """Ranked highlights + executive brief + topic clusters + filter facets over the
    feed (contract §5). Deterministic scoring works with zero LLM (mode 'mock'); a BYOK
    key adds 'why it matters' lines + the brief (mode 'live'/'degraded')."""
    if not ratelimit.allow(f"feed-digest-get:{user['email']}", 30, 60):   # 30 / min per user
        raise HTTPException(429, "Slow down — too many requests. Try again shortly.")
    ctx, _gen, _exp, _memo = _user_llm(user)   # BYOK: installs the caller's key ctx
    try:
        return digest.digest(ctx, window or "7d", country, topic)
    finally:
        keyctx.clear()


@app.post("/api/feed/digest")
def feed_digest_refresh(user=Depends(require_auth)):
    """Legacy AI 'what's happening' summary of the current feed (force-regenerated).
    Kept for backward-compat; the new §5 digest is the GET above."""
    deny_guest(user)
    if not ratelimit.allow(f"feed-digest:{user['email']}", 6, 300):
        raise HTTPException(429, "Regenerating the digest too often — wait a minute and try again.")
    keyctx.set_ctx(apikeys.resolve(user["email"]))   # BYOK: digest uses the caller's key
    try:
        return feed.digest(force=True)
    finally:
        keyctx.clear()


# =========================== Live source watch (law-change detection) =======
@app.get("/api/sources/updates")
def source_updates(user=Depends(require_auth)):
    """Latest detected changes on watched authority/source pages (newest first) +
    watchlist health stats. Detections are content-hash diffs — a signal to REVIEW
    the source for a law change, not a confirmed change by itself."""
    return {"updates": watch.latest_updates(50), **watch.stats()}


@app.post("/api/sources/watch/refresh")
def refresh_source_watch(user=Depends(require_role("admin"))):
    """Admin: (re)seed the watchlist from the KB's own page URLs, then run one
    watch pass. Network-heavy (dozens of fetches) → hard-limited to 2/hour."""
    if not ratelimit.allow(f"watch-refresh:{user['email']}", 2, 3600):   # 2 / hour per admin
        raise HTTPException(429, "Source-watch refresh is limited to 2 per hour — try again later.")
    seeded = watch.seed_from_kb()
    result = watch.check_all(60)
    return {"seeded": seeded, **result, **watch.stats()}


# =========================== Forms & rules (curated reference) =======
@app.get("/api/forms")
def forms_endpoint(country: str, category: Optional[str] = None, kind: Optional[str] = None,
                   user=Depends(require_auth)):
    """Curated international-tax forms & rules for a jurisdiction (ISO-2 or name)."""
    c = _ISO.get((country or "").upper())
    iso = c["iso2"] if c else (country or "").strip().upper()
    name = c["name"] if c else country
    con = connect()
    try:
        items = forms.list_forms(con, iso, category, kind)
    finally:
        con.close()
    return {"jurisdiction": name, "iso": iso, "items": items}


# =========================== BYOK key management (per user) ==========
class KeyBody(BaseModel):
    provider: str = Field(..., max_length=20)
    key: str = Field(..., min_length=8, max_length=400)
    model: Optional[str] = Field(None, max_length=80)


class ActiveBody(BaseModel):
    provider: str = Field(..., max_length=20)


@app.get("/api/keys")
def get_keys(user=Depends(require_auth)):
    """The caller's provider key status (masked) + which provider is active."""
    return apikeys.list_keys(user["email"])


@app.post("/api/keys")
def save_key(body: KeyBody, user=Depends(require_auth)):
    deny_guest(user)
    if not ratelimit.allow(f"keys:{user['email']}", 10, 300):
        raise HTTPException(429, "Too many key updates — wait a minute and try again.")
    prov = (body.provider or "").strip().lower()
    if prov not in llm.PROVIDERS:
        raise HTTPException(400, f"Unknown provider. Choose one of: {', '.join(llm.PROVIDERS)}")
    try:
        saved = apikeys.set_key(user["email"], prov, body.key.strip(), (body.model or None))
    except ValueError as e:
        raise HTTPException(400, str(e))   # validation failed — the key was rejected
    auth.audit(user["email"], "set_api_key", prov)   # provider only — NEVER the key
    return {"ok": True, "active": apikeys.get_active(user["email"]), **saved}


@app.delete("/api/keys/{provider}")
def remove_key(provider: str, user=Depends(require_auth)):
    deny_guest(user)
    prov = (provider or "").strip().lower()
    if prov not in llm.PROVIDERS:
        raise HTTPException(400, "Unknown provider.")
    r = apikeys.delete_key(user["email"], prov)
    auth.audit(user["email"], "delete_api_key", prov)
    return r


@app.post("/api/keys/active")
def activate_provider(body: ActiveBody, user=Depends(require_auth)):
    deny_guest(user)
    prov = (body.provider or "").strip().lower()
    try:
        return apikeys.set_active(user["email"], prov)
    except ValueError as e:
        raise HTTPException(400, str(e))


# =========================== Compare =================================
_ISO = {c["iso2"]: c for c in country_index()}
_WHT_FK = {"dividends": "WHT_dividends", "interest": "WHT_interest", "royalties": "WHT_royalties"}


@app.get("/api/compare")
def compare(countries: str, user=Depends(require_auth)):
    if not ratelimit.allow(f"compare:{user['email']}", 30, 60):   # 30 / min per user
        raise HTTPException(429, "Slow down — too many comparisons. Try again shortly.")
    isos = [x.strip().upper() for x in (countries or "").split(",") if x.strip()][:4]
    con = connect()
    try:
        out = []
        for iso in isos:
            c = _ISO.get(iso)
            if not c:
                out.append({"iso": iso, "found": False})
                continue
            facts = structured_facts(con, c)
            row = {"iso": iso, "country": c["name"], "found": True, "facts": {}}
            for fk, info in facts.items():
                # dedup by (family, value) so duplicate EY rows don't skew the consensus
                # (keeps Compare consistent with the Ask/corroboration path)
                seen, uniq = set(), []
                for v in info["values"]:
                    k = (v["family"], v["value"])
                    if k in seen:
                        continue
                    seen.add(k)
                    uniq.append(v)
                if not uniq:
                    continue
                fams = sorted({v["family"] for v in uniq if v["family"]})
                consensus = Counter(v["value"] for v in uniq).most_common(1)[0][0]
                row["facts"][fk] = {"label": info["label"], "value": consensus,
                                    "families": fams, "verified": len(fams) >= 2}
            out.append(row)
        return {"countries": out}
    finally:
        con.close()


# =========================== Treaty lookup ===========================
@app.get("/api/treaty")
def treaty(src: str, dst: str, type: str = "dividends", user=Depends(require_auth)):
    if not ratelimit.allow(f"treaty:{user['email']}", 20, 60):   # 20 / min per user (may call the LLM)
        raise HTTPException(429, "Slow down — too many treaty lookups. Try again shortly.")
    a, b = _ISO.get((src or "").upper()), _ISO.get((dst or "").upper())
    if not a or not b:
        raise HTTPException(400, "Unknown country code (use ISO-2, e.g. US, IE).")
    t = (type or "dividends").lower()
    if t not in _WHT_FK:
        t = "dividends"
    q = (f"What is the withholding tax rate on {t} paid from {a['name']} to a resident of {b['name']}, "
         f"including any reduced rate under the tax treaty between {a['name']} and {b['name']}?")
    con = connect()
    try:
        # Guard the treaties lookup like assess() does: on a fresh DB where treaties
        # were never extracted the table is absent — degrade to has_treaty=False, not a 500.
        try:
            treaty_row = treaties.lookup(con, a["iso2"], b["iso2"])
        except Exception:
            treaty_row = None
        treaty_rate = (treaty_row.get(t) or None) if treaty_row else None
        # PRIMARY authority for this corridor + type (IRS Table 1; U.S.-as-payer only).
        try:
            irs = primary.lookup_treaty(con, a["iso2"], b["iso2"], t)
        except Exception:
            irs = None
        facts = structured_facts(con, a)
        info = facts.get(_WHT_FK[t])
        statutory = info["values"][0]["value"] if info and info["values"] else None
        # Treaty endpoint deliberately does NOT generate a memo (memo_gen=None): it has
        # its own statutory-vs-treaty worked_example view and headline cards.
        ctx, gen, _exp, _memo = _user_llm(user)   # BYOK: this user's own key (or None → mock)
        res = assess(con, q, gemini=gen, memo_gen=None,
                     treaty_pair=(a, b))   # explicit direction — don't rely on fuzzy detection
        # Curated forms & rules relevant to this treaty flow (from-country, WHT/treaty topic).
        fc = forms.contextual(con, a["iso2"], [_WHT_FK[t], "treaty", "withholding"], q, _gemini_live(ctx))
        res["relevant_forms"] = fc["items"]
        res["forms_note"] = fc["note"]
    finally:
        con.close()
        keyctx.clear()
    # Treaty-specific worked example (treaty vs statutory) overrides the generic
    # CIT example assess() attaches; fall back to it when no treaty rate applies.
    res["worked_example"] = treaties.worked_example(
        a["name"], a["iso2"], b["name"], t, statutory, treaty_rate) or res.get("worked_example")
    auth.audit(user["email"], "treaty", f"{a['iso2']}->{b['iso2']} {t}")
    # Manual-review caveat: stronger when we only have a summary rate; lighter (but still
    # required, since LOB/eligibility isn't encoded) when a PRIMARY source cites the article.
    if irs:
        mr_reason = (
            f"Backed by IRS Table 1 (the U.S. tax authority's own published rate), treaty "
            f"Art. {irs.get('article') or '—'} — see the cited primary source below. You must "
            f"still confirm treaty eligibility / Limitation-on-Benefits (IRS Table 4) and the "
            f"Treasury Technical Explanation before relying on this figure.")
    else:
        mr_reason = (
            "Summary rate only. The treaty article number and the conditions that select the "
            "rate (ownership %, holding period, limitation-on-benefits, beneficial ownership) "
            "are not encoded. Verify against the treaty article before relying on this figure.")
    return {"from": a["name"], "from_iso": a["iso2"], "to": b["name"], "to_iso": b["iso2"],
            "type": t, "statutory_rate": statutory,
            "treaty_rate": treaty_rate, "has_treaty": bool(treaty_row), "treaty": treaty_row,
            # PRIMARY-authority record for this corridor+type (IRS Table 1) or null.
            "primary": irs,
            "manual_review": True, "manual_review_reason": mr_reason,
            **res}


# =========================== Scenario (multi-hop composition) =========
class ScenarioFlow(BaseModel):
    from_iso: str = Field(..., max_length=3)
    to_iso: str = Field(..., max_length=3)
    type: str = Field("dividends", max_length=16)
    amount: Optional[float] = Field(None, ge=0, le=1e15)


class ScenarioBody(BaseModel):
    flows: List[ScenarioFlow] = Field(..., min_length=1, max_length=8)


@app.post("/api/scenario")
def scenario_ep(body: ScenarioBody, user=Depends(require_auth)):
    """Reason over a multi-entity, multi-hop cross-border structure: resolve each
    payment leg's withholding (statutory vs PRIMARY treaty), cascade the money,
    total the leakage, and flag conduit / treaty-shopping risk. Fully cited; never
    guesses a treaty rate that isn't in the sources."""
    if not ratelimit.allow(f"scenario:{user['email']}", 20, 60):   # 20 / min per user (runs an LLM polish pass)
        raise HTTPException(429, "Slow down — too many scenario runs. Try again shortly.")
    con = connect()
    try:
        res = scenario.compose(con, [f.model_dump() for f in body.flows])
    finally:
        con.close()
    # Optional AI polish of the client brief — BYOK, grounded to the computed brief
    # only (no new numbers). Falls back silently to the deterministic brief.
    _ctx, gen, _exp, _memo = _user_llm(user)
    try:
        if gen and not res.get("not_grounded"):
            polished = scenario.polish_brief(res.get("brief"), gen)
            if polished:
                res["brief_ai"] = polished
    finally:
        keyctx.clear()
    auth.audit(user["email"], "scenario",
               " ; ".join(f"{f.from_iso}->{f.to_iso}:{f.type}" for f in body.flows)[:200])
    return res


# =========================== Structure (holding-route optimizer) =====
class StructureBody(BaseModel):
    parent: str = Field(..., min_length=1, max_length=64)   # ISO2 / ISO3 / name — structure._resolve handles all
    sub: str = Field(..., min_length=1, max_length=64)
    holdcos: Optional[List[str]] = Field(None, max_length=12)


@app.post("/api/structure")
def structure_ep(body: StructureBody, user=Depends(require_auth)):
    """Rank Parent→(Holdco→)Sub dividend-repatriation routes by withholding
    leakage. Every hop rate is cited from the KB (IRS Table 1 primary, else the
    payer's domestic statutory rate); a hop with no coverage leaves the route
    honestly unranked. analyze() never raises — errors come back in-body."""
    if not ratelimit.allow(f"structure:{user['email']}", 20, 60):   # 20 / min per user (like /api/scenario)
        raise HTTPException(429, "Slow down — too many structure runs. Try again shortly.")
    res = structure.analyze(body.parent, body.sub, body.holdcos)
    auth.audit(user["email"], "structure",
               f"{body.parent}->{body.sub} via {','.join(body.holdcos or [])}"[:200])
    return res


# =========================== Follows & alerts =======================
class FollowBody(BaseModel):
    iso: str = Field(..., min_length=1, max_length=64)   # ISO2 / ISO3 / name


@app.get("/api/follows")
def follows_list(user=Depends(require_auth)):
    """The caller's followed countries with unseen-alert counts."""
    return follows.list_follows(user["email"])


@app.post("/api/follows")
def follows_add(body: FollowBody, user=Depends(require_auth)):
    """Follow a country (resolved to ISO2). 400 when it isn't in the KB."""
    iso = follows.follow(user["email"], body.iso)
    if not iso:
        raise HTTPException(400, "Unknown country — not in your knowledge base.")
    auth.audit(user["email"], "follow", iso)
    return {"iso": iso, "ok": True}


@app.delete("/api/follows/{iso}")
def follows_remove(iso: str, user=Depends(require_auth)):
    """Unfollow a country. `ok` reflects whether a follow row was removed."""
    ok = follows.unfollow(user["email"], iso[:64])
    auth.audit(user["email"], "unfollow", iso[:64])
    return {"ok": ok}


@app.get("/api/follows/alerts")
def follows_alerts(user=Depends(require_auth)):
    """Law-change + news alerts for the caller's followed countries (newest first)."""
    return follows.alerts(user["email"])


@app.post("/api/follows/seen")
def follows_seen(user=Depends(require_auth)):
    """Stamp all follows as seen — clears the alert counters."""
    return {"seen": follows.mark_seen(user["email"])}


# =========================== Agent team / orchestrate (V3) ==========
class OrchestrateBody(BaseModel):
    goal: str = Field(..., min_length=1, max_length=2000)
    # image is an optional client-downscaled JPEG data URI (same 12MB backstop as /vision).
    image: Optional[str] = Field(None, max_length=12_000_000)
    page: Optional[str] = Field(None, max_length=40)
    level: Optional[str] = Field(None, max_length=8)   # "plain" | "pro"


@app.post("/api/orchestrate")
def orchestrate(body: OrchestrateBody, user=Depends(require_auth)):
    """Run a TEAM of specialist agents concurrently over the KB (research, corroboration,
    treaty, scenario, news, vision) and synthesize one grounded answer. Deterministic
    specialists use the existing engines and never touch the LLM; only the Writer (and
    Vision, when an image is present) call the caller's BYOK model. Mock-safe: with no key
    the team still runs and the answer degrades to the deterministic corroboration output."""
    if not ratelimit.allow(f"orchestrate:{user['email']}", 20, 60):   # 20 / min per user
        raise HTTPException(429, "Slow down — the agent team is busy. Try again shortly.")
    goal = (body.goal or "").strip()
    ctx, _gen, _exp, _memo = _user_llm(user)   # BYOK: installs the caller's key ctx
    pctx = profile.personalization_context(user["email"])
    con = connect()
    try:
        return orchestrator.orchestrate(con, ctx, goal, body.image,
                                        body.level or "pro", pctx)
    finally:
        con.close()
        keyctx.clear()
        auth.audit(user["email"], "orchestrate", goal[:200])


# =========================== Admin Console (admin only) ==============
class AddUserBody(BaseModel):
    email: str = Field(..., max_length=254)
    role: str = Field("dev")


class SettingsBody(BaseModel):
    gemini_model: Optional[str] = None


@app.get("/api/admin/users")
def admin_users(user=Depends(require_role("admin"))):
    return auth.list_users()


@app.post("/api/admin/users")
def admin_add_user(body: AddUserBody, user=Depends(require_role("admin"))):
    try:
        r = auth.add_user(body.email, body.role, added_by=user["email"])
    except ValueError as e:
        raise HTTPException(400, str(e))
    auth.audit(user["email"], "admin_add_user", f"{body.email}:{body.role}")
    return r


@app.delete("/api/admin/users")
def admin_remove_user(email: str, user=Depends(require_role("admin"))):
    if (email or "").strip().lower() == user["email"]:
        raise HTTPException(400, "You can't remove your own admin account.")
    auth.remove_user(email)
    auth.audit(user["email"], "admin_remove_user", email)
    return {"ok": True}


@app.get("/api/admin/analytics")
def admin_analytics(user=Depends(require_role("admin"))):
    con = connect()
    try:
        totals = {r["action"]: r["n"] for r in con.execute("SELECT action, COUNT(*) n FROM audit_log GROUP BY action")}
        top = [{"query": r["detail"], "count": r["n"]} for r in con.execute(
            "SELECT detail, COUNT(*) n FROM audit_log WHERE action IN ('ask','explain','treaty') AND detail<>'' "
            "GROUP BY detail ORDER BY n DESC LIMIT 12")]
        by_user = [{"email": r["email"], "count": r["n"]} for r in con.execute(
            "SELECT email, COUNT(*) n FROM audit_log WHERE action IN ('ask','explain','treaty') GROUP BY email ORDER BY n DESC")]
        user_count = con.execute("SELECT COUNT(*) FROM users").fetchone()[0]
        return {"totals": totals, "top_queries": top, "by_user": by_user, "user_count": user_count}
    finally:
        con.close()


@app.get("/api/admin/audit")
def admin_audit(limit: int = 50, user=Depends(require_role("admin"))):
    con = connect()
    try:
        rows = con.execute("SELECT ts,email,action,detail FROM audit_log ORDER BY id DESC LIMIT ?",
                           (min(limit, 500),)).fetchall()
        return [dict(r) for r in rows]
    finally:
        con.close()


@app.get("/api/admin/settings")
def admin_get_settings(user=Depends(require_role("admin"))):
    return {"gemini_model": get_setting("GEMINI_MODEL", "gemini-2.5-flash"),
            "has_gemini_key": bool(get_setting("GEMINI_API_KEY")),
            "smtp_user": get_setting("SMTP_USER") or "",
            "has_smtp_password": bool(get_setting("SMTP_APP_PASSWORD")),
            "live": gemini.live_status() == "live", "llm_state": gemini.live_status(),
            "email_2fa": mailer.is_configured()}


@app.post("/api/admin/settings")
def admin_set_settings(body: SettingsBody, user=Depends(require_role("admin"))):
    if body.gemini_model:
        if not re.fullmatch(r"[A-Za-z0-9._-]{3,60}", body.gemini_model):
            raise HTTPException(400, "Invalid model id.")
        con = connect_rw()
        con.execute("INSERT INTO settings(key,value) VALUES('GEMINI_MODEL',?) "
                    "ON CONFLICT(key) DO UPDATE SET value=excluded.value", (body.gemini_model,))
        con.commit()
        con.close()
        auth.audit(user["email"], "admin_set_model", body.gemini_model)
    # NB: API keys / SMTP secrets are deliberately NOT settable here — CLI only (`taxkb config set`).
    return {"ok": True}


# =========================== Feed credibility rubric (admin) =========
class RubricBody(BaseModel):
    # action: pin | unpin | exclude | include | score
    action: str = "pin"
    publisher: Optional[str] = Field(None, max_length=80)
    tier: Optional[str] = None
    score: Optional[int] = None
    # legacy fields (kept so older callers keep working): {publisher, tier, remove}
    remove: bool = False


def _rubric_state():
    """Full current rubric: effective tier ladder + overrides + score edits + exclusions."""
    eff = feed.effective_tiers()
    tiers = [{"tier": k, "score": eff[k][0], "label": eff[k][1], "blurb": eff[k][2],
              "default_score": feed.CRED_TIERS[k][0]}
             for k in sorted(eff, key=lambda k: -eff[k][0])]
    return {"tiers": tiers, "overrides": feed.load_cred_overrides(),
            "tier_scores": feed.load_tier_scores(), "excluded": feed.load_excluded()}


def _save_setting(key, value):
    con = connect_rw()
    con.execute("INSERT INTO settings(key,value) VALUES(?,?) "
                "ON CONFLICT(key) DO UPDATE SET value=excluded.value", (key, json.dumps(value)))
    con.commit()
    con.close()


@app.get("/api/admin/feed-rubric")
def admin_get_rubric(user=Depends(require_role("admin"))):
    """The credibility rubric: tier ladder (with admin score edits), per-publisher
    overrides, and the publisher exclusion list."""
    return _rubric_state()


@app.post("/api/admin/feed-rubric")
def admin_set_rubric(body: RubricBody, user=Depends(require_role("admin"))):
    """Tune the rubric — takes effect on the next feed read, no restart.
      pin     {publisher, tier}  → grade a publisher as that tier
      unpin   {publisher}        → drop that override   (legacy: {publisher, remove:true})
      exclude {publisher}        → hide that publisher from the feed
      include {publisher}        → un-hide it
      score   {tier, score}      → set a tier's score (score omitted → reset to default)
    """
    action = (body.action or "pin").lower()
    if body.remove and action == "pin":   # legacy shape → unpin
        action = "unpin"
    pub = (body.publisher or "").strip().lower()

    if action in ("pin", "unpin"):
        if not pub:
            raise HTTPException(400, "publisher is required")
        overrides = feed.load_cred_overrides()
        if action == "unpin":
            overrides.pop(pub, None)
        else:
            if body.tier not in feed.CRED_TIERS:
                raise HTTPException(400, f"unknown tier '{body.tier}'")
            overrides[pub] = body.tier
        _save_setting("FEED_CRED_OVERRIDES", overrides)
        auth.audit(user["email"], "admin_rubric_pin", f"{pub}={'-' if action=='unpin' else body.tier}")

    elif action in ("exclude", "include"):
        if not pub:
            raise HTTPException(400, "publisher is required")
        excluded = feed.load_excluded()
        if action == "exclude":
            if pub not in excluded:
                excluded.append(pub)
        else:
            excluded = [x for x in excluded if x != pub]
        _save_setting("FEED_EXCLUDED", excluded)
        auth.audit(user["email"], "admin_rubric_exclude", f"{action}:{pub}")

    elif action == "score":
        if body.tier not in feed.CRED_TIERS:
            raise HTTPException(400, f"unknown tier '{body.tier}'")
        scores = feed.load_tier_scores()
        if body.score is None:
            scores.pop(body.tier, None)               # reset to default
        else:
            if not (0 <= int(body.score) <= 100):
                raise HTTPException(400, "score must be 0–100")
            scores[body.tier] = int(body.score)
        _save_setting("FEED_TIER_SCORES", scores)
        auth.audit(user["email"], "admin_rubric_score", f"{body.tier}={body.score}")

    else:
        raise HTTPException(400, f"unknown action '{action}'")

    return {"ok": True, **_rubric_state()}


@app.post("/api/admin/extract-treaties")
def admin_extract_treaties(user=Depends(require_role("admin"))):
    result = treaties.rebuild()   # deterministic regex parse — no Gemini needed
    auth.audit(user["email"], "extract_treaties", str(result.get("total")))
    return result


# =========================== Dev tools (dev or admin) ===============
class SqlBody(BaseModel):
    sql: str = Field(..., max_length=4000)


class DevRetrieveBody(BaseModel):
    query: str = Field(..., min_length=1, max_length=2000)


_SQL_BANNED = ("insert", "update", "delete", "drop", "alter", "create", "attach", "detach",
               "pragma", "replace", "vacuum", "reindex", "begin", "commit",
               # blob allocators: a single SELECT zeroblob(5e8) materializes ~500MB per cell
               # in-process before any row cap applies → memory-amplification DoS.
               "zeroblob", "randomblob")
_SQL_MAX_BYTES = 2_000_000   # cap total serialized cell bytes in a dev/sql result (backstop)


@app.get("/api/dev/health")
def dev_health(user=Depends(require_role("dev", "admin"))):
    con = connect()
    tables = {}
    try:
        for t in ("pages", "stats", "tax_rates", "sources", "country_refs", "users", "sessions",
                  "audit_log", "feed_items", "pending_codes", "settings"):
            try:
                tables[t] = con.execute("SELECT COUNT(*) FROM " + t).fetchone()[0]
            except Exception:
                tables[t] = None
    finally:
        con.close()
    # Redact the absolute path and fine-grained platform string: expose only the DB
    # filename and coarse OS name, so the diagnostic stays useful without disclosing
    # host filesystem layout or a fingerprintable platform version.
    return {"db_path": os.path.basename(db_path()), "mode": gemini.live_status(),
            "python": sys.version.split()[0], "platform": platform.system(), "tables": tables}


@app.post("/api/dev/sql")
def dev_sql(body: SqlBody, user=Depends(require_role("admin"))):   # SECURITY: admin-only — the
    # raw read console can read sensitive tables (e.g. sessions). 'dev' is the default role, so
    # leaving it dev-accessible let any added user read session tokens → dev→admin escalation.
    s = (body.sql or "").strip().rstrip(";")
    low = s.lower()
    if ";" in s or not (low.startswith("select") or low.startswith("with")):
        raise HTTPException(400, "Only a single read-only SELECT / WITH statement is allowed.")
    # "_" is a regex word char, so \bpragma\b never matches pragma_table_info()/
    # pragma_database_list() — which would leak the DB path + schema. Block the
    # table-valued pragma_* functions explicitly (in addition to the word-boundary scan).
    if "pragma_" in low or any(re.search(r"\b" + b + r"\b", low) for b in _SQL_BANNED):
        raise HTTPException(400, "Statement contains a disallowed keyword (read-only only).")
    con = connect()  # mode=ro — writes are impossible even if something slipped through
    try:
        cur = con.execute(s)
        cols = [d[0] for d in cur.description] if cur.description else []
        rows, total = [], 0
        for r in cur.fetchmany(200):
            row = list(r)
            total += sum(len(v) if isinstance(v, (str, bytes)) else 16 for v in row)
            if total > _SQL_MAX_BYTES:
                raise HTTPException(413, "Result too large — narrow your query (add LIMIT / fewer columns).")
            rows.append(row)
        return {"columns": cols, "rows": rows, "truncated": len(rows) >= 200}
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(400, f"SQL error: {str(e)[:200]}")
    finally:
        con.close()


@app.post("/api/dev/retrieve")
def dev_retrieve(body: DevRetrieveBody, user=Depends(require_role("dev", "admin"))):
    con = connect()
    try:
        country = detect_country(con, body.query)
        facts = structured_facts(con, country)
        hits = fts_search(con, body.query, limit=10)
        return {
            "query": body.query,
            "detected_country": country["name"] if country else None,
            "structured_facts": {fk: [{"family": v["family"], "value": v["value"], "locator": v["locator"]}
                                      for v in info["values"]] for fk, info in facts.items()},
            "fts_hits": [{"page_id": h["page_id"], "source": h["family"] or h["source_slug"],
                          "section": h["section"], "country": h["country"], "snippet": h["snippet"][:220]}
                         for h in hits],
        }
    finally:
        con.close()


@app.get("/api/dev/coverage")
def dev_coverage(user=Depends(require_role("dev", "admin"))):
    """Country × fact-key coverage matrix (verified / single-source / missing)."""
    return qc.coverage_matrix()


@app.get("/api/dev/qc")
def dev_qc(user=Depends(require_role("dev", "admin"))):
    """Latest cached LLM source-check findings + run metadata."""
    return qc.findings()


@app.get("/api/sources")
def sources(user=Depends(require_auth)):
    con = connect()
    rows = con.execute("SELECT slug, name, url, access_model FROM sources ORDER BY slug").fetchall()
    out = []
    for r in rows:
        if r["slug"] in EXCLUDED:   # user-removed sources
            continue
        pages = con.execute("SELECT COUNT(*) FROM pages WHERE source_slug=?", (r["slug"],)).fetchone()[0]
        stats = con.execute("SELECT COUNT(*) FROM stats WHERE source_slug=?", (r["slug"],)).fetchone()[0]
        out.append({**dict(r), "url": safe_url(r["url"]), "family": FAMILY.get(r["slug"]), "pages": pages, "stat_rows": stats})
    con.close()
    return out


@app.get("/api/rates")
def rates(country: Optional[str] = None, user=Depends(require_auth)):
    con = connect()
    if country:
        rows = con.execute("SELECT * FROM tax_rates WHERE iso=? ORDER BY tax_type", (country.upper(),)).fetchall()
    else:
        rows = con.execute("SELECT * FROM tax_rates ORDER BY country, tax_type").fetchall()
    con.close()
    return [dict(r) for r in rows]


@app.get("/api/stats")
def stats(indicator: Optional[str] = None, country: Optional[str] = None, limit: int = 200, user=Depends(require_auth)):
    con = connect()
    where, params = ["value IS NOT NULL"], []
    if indicator:
        where.append("indicator LIKE ?"); params.append(f"%{indicator}%")
    if country:
        where.append("iso=?"); params.append(country.upper())
    params.append(min(limit, 2000))
    rows = con.execute(
        "SELECT source_slug, indicator, country, iso, year, value, unit FROM stats WHERE "
        + " AND ".join(where) + " ORDER BY indicator, country, year DESC LIMIT ?", params).fetchall()
    con.close()
    return [dict(r) for r in rows]


@app.get("/api/page/{page_id}")
def page(page_id: int, user=Depends(require_auth)):
    con = connect()
    r = con.execute("SELECT id, source_slug, country, section, url, title, fetched, markdown FROM pages WHERE id=?",
                    (page_id,)).fetchone()
    con.close()
    if not r:
        raise HTTPException(404, "no such page")
    d = dict(r)
    d["url"] = safe_url(d.get("url"))
    return d


# ---------------------------------------------------------------------------
# Single-container SPA hosting (production). After ALL /api routes are defined,
# mount the built frontend at "/" so one service serves both the API and the app
# (no CORS, one URL). Skipped in local dev when no dist/ build exists → API-only.
# ---------------------------------------------------------------------------
from fastapi.staticfiles import StaticFiles  # noqa: E402
_DIST = os.environ.get("TAXLENS_FRONTEND_DIST") or os.path.join(
    os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))),
    "frontend", "dist",
)
if os.path.isdir(_DIST):
    # html=True serves index.html at "/" and for unknown paths (SPA fallback).
    app.mount("/", StaticFiles(directory=_DIST, html=True), name="spa")
