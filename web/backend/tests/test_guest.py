"""Guest-mode security checks (TAXLENS_GUEST). Needs db/taxkb.db; skips if absent.
Run from web/backend:  python tests/test_guest.py   -> prints GUEST TESTS OK / GUEST HARDENING OK"""
import os, shutil, sqlite3, sys, tempfile

BACKEND = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC_DB = os.path.join(os.path.dirname(os.path.dirname(BACKEND)), 'db', 'taxkb.db')
if not os.path.exists(SRC_DB):
    print('SKIP: db/taxkb.db not found'); sys.exit(0)
HERE = tempfile.mkdtemp()
shutil.copyfile(SRC_DB, os.path.join(HERE, 'taxkb.scrubbed.db'))

db = os.path.join(HERE, "guest_test.db")
shutil.copyfile(os.path.join(HERE, "taxkb.scrubbed.db"), db)
os.environ["TAXKB_DB"] = db
for k in ("TAXLENS_LOCAL", "TAXLENS_DEV_AUTH", "TAXLENS_DEMO_PASSWORD", "TAXLENS_GUEST"):
    os.environ.pop(k, None)
sys.path.insert(0, BACKEND)

from fastapi.testclient import TestClient  # noqa: E402
import app.main as main  # noqa: E402

c = TestClient(main.app)
assert c.post("/api/auth/guest").status_code == 404, "guest must be off by default"
assert c.get("/api/health").json().get("guest") is False

os.environ["TAXLENS_GUEST"] = "1"
assert c.get("/api/health").json().get("guest") is True
r = c.post("/api/auth/guest")
assert r.status_code == 200, r.text
assert r.json()["role"] == "guest" and r.json()["email"].endswith("@guest.invalid")
assert "tl_session" in r.cookies or any("session" in k for k in r.cookies.keys()), r.cookies
me = c.get("/api/auth/me")
assert me.status_code == 200 and me.json()["role"] == "guest", me.text

for path in ("/api/admin/users", "/api/admin/settings", "/api/admin/audit"):
    s = c.get(path).status_code
    assert s == 403, f"{path} -> {s}"
s = c.post("/api/dev/sql", json={"sql": "select 1"}).status_code
assert s in (403, 405, 422), f"dev sql -> {s}"
s = c.get("/api/dev/health").status_code
assert s in (403, 405), f"dev health -> {s}"

ask = c.post("/api/ask", json={"query": "What is the corporate tax rate in Germany?"})
assert ask.status_code == 200, f"ask -> {ask.status_code} {ask.text[:200]}"

fresh = TestClient(main.app)
codes = [fresh.post("/api/auth/guest").status_code for _ in range(5)]
assert codes[-1] == 429, f"rate limit not applied: {codes}"   # 1 earlier + 4 ok, 6th total blocked
assert codes.count(200) == 4, codes

os.environ.pop("TAXLENS_GUEST")
assert c.get("/api/auth/me").status_code == 200, "existing guest session should still work until expiry"
assert c.post("/api/auth/guest").status_code == 404
print("GUEST TESTS OK: off by default, guest role, admin/dev 403, ask 200, per-IP limit 429")

# ---- hardening ----

for k in ("TAXLENS_LOCAL", "TAXLENS_DEV_AUTH", "TAXLENS_DEMO_PASSWORD", "TAXLENS_TRUSTED_PROXIES"):
    os.environ.pop(k, None)
os.environ["TAXLENS_GUEST"] = "1"

from app import ratelimit, apikeys, keyctx, auth  # noqa: E402

reset = lambda: ratelimit._hits.clear()

# 1. spoofed X-Forwarded-For cannot dodge the per-IP limit (proxy appends the real IP last)
reset()
c = TestClient(main.app)
codes = [c.post("/api/auth/guest", headers={"X-Forwarded-For": f"10.0.0.{i}, 203.0.113.7"}).status_code for i in range(6)]
assert codes == [200] * 5 + [429], f"spoof bypassed limit: {codes}"

# 2. guests are blocked from key storage and costly refreshes, but can still ask
reset()
g = TestClient(main.app)
assert g.post("/api/auth/guest", headers={"X-Forwarded-For": "198.51.100.1"}).status_code == 200
for method, path, body in (("post", "/api/keys", {"provider": "gemini", "key": "x" * 30}),
                           ("delete", "/api/keys/gemini", None),
                           ("post", "/api/keys/active", {"provider": "gemini"}),
                           ("post", "/api/feed/refresh", None),
                           ("post", "/api/feed/digest", None)):
    r = getattr(g, method)(path, json=body) if body is not None else getattr(g, method)(path)
    assert r.status_code == 403, f"{method} {path} -> {r.status_code}"
assert g.post("/api/ask", json={"query": "Germany corporate tax rate"}).status_code == 200

# 3. shared guest LLM budget: exhausted -> grounded mode (no ctx), owner key untouched
real = apikeys._global_ctx
apikeys._global_ctx = lambda: {"provider": "nvidia", "key": "test-key", "model": "m"}
try:
    main.GUEST_LLM_PER_HOUR = 0
    assert main._user_llm({"email": "guest-x@guest.invalid", "role": "guest"})[0] is None, "guest spent owner key"
    keyctx.clear()
    main.GUEST_LLM_PER_HOUR = 200
    reset()
    assert main._user_llm({"email": "guest-y@guest.invalid", "role": "guest"})[0] is not None, "guest budget not used"
    keyctx.clear()
finally:
    apikeys._global_ctx = real

# 4. data left by expired guests is purged on the next guest login
reset()
old = auth.guest_login()["email"]
con = sqlite3.connect(db)
con.execute("INSERT INTO user_profile(email, display_name) VALUES(?, ?)", (old, "x"))
con.execute("INSERT INTO conversations(email, title, created_at, updated_at) VALUES(?, 't', '2026', '2026')", (old,))
cid = con.execute("SELECT id FROM conversations WHERE email=?", (old,)).fetchone()[0]
con.execute("INSERT INTO messages(conversation_id, role, content, created_at) VALUES(?, 'user', 'hi', '2026')", (cid,))
con.execute("UPDATE sessions SET expires_at='2000-01-01T00:00:00+00:00' WHERE email=?", (old,))
con.commit(); con.close()
auth.guest_login()
con = sqlite3.connect(db)
left = [con.execute(q, (p,)).fetchone()[0] for q, p in (
    ("SELECT COUNT(*) FROM user_profile WHERE email=?", old),
    ("SELECT COUNT(*) FROM conversations WHERE email=?", old),
    ("SELECT COUNT(*) FROM messages WHERE conversation_id=?", cid))]
assert left == [0, 0, 0], f"guest data not purged: {left}"
assert con.execute("SELECT COUNT(*) FROM audit_log WHERE action='login' AND detail='guest'").fetchone()[0] >= 1
con.close()

# 5. global ceiling holds even with many distinct (real) IPs
reset()
codes = [TestClient(main.app).post("/api/auth/guest", headers={"X-Forwarded-For": f"192.0.2.{i % 250}, 100.64.{i // 250}.{i % 250}"}).status_code for i in range(201)]
assert codes.count(200) == 200 and codes[-1] == 429, f"global cap: {codes.count(200)} ok, last {codes[-1]}"

print("GUEST HARDENING OK: spoof-proof IP, guest 403 on keys/feed, LLM budget, purge, global cap")
