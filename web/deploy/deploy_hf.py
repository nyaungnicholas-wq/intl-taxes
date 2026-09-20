#!/usr/bin/env python3
"""Deploy the Run-36 + Run-37 changes to the live HF Space (spaces/N1CH0LAS/taxlens).

Prereq (one-time, run yourself so the token never passes through chat):
    cd web/backend && ./.venv/bin/hf auth login      # paste a WRITE token at HF's prompt

Then:
    cd "/Users/natalienyaung/claude code/intl-taxes"
    ./web/backend/.venv/bin/python web/deploy/deploy_hf.py

What it does (idempotent):
  1. Uploads the changed backend files (aggregate/concepts/corroborate/treaties/llm)
     + eval/tests/docs + db/taxkb.db (Run 37: oecd_treaty_wht, 34,819 rows — flips
     ~600 non-US treaty corridors to "verified (2 families)"), in ONE commit → the
     Space rebuilds once. The DB is LFS-handled; its new sha256 changes KB_VERSION,
     so the self-healing entrypoint re-seeds /data on boot.
  2. Sets Space secrets: NVIDIA_MODEL=nvidia/nemotron-3-super-120b-a12b (re-benchmarked
     2026-09-20 after every previously-pinned text model was retired by NVIDIA;
     ~1.5-2.7s, clean JSON; the old 8B stays for probe/digest in code) and
     TAXLENS_CORS_ORIGINS (hf.space + taxlens.nicholasnyaung.com).
  3. Waits for the rebuild and verifies GET /api/health → 200 {"ok":true}.

The seed DB MUST be a self-contained rollback-journal file (journal_mode=DELETE,
never WAL) — verified below before upload.
"""
import json
import os
import sys
import time
import urllib.request

from huggingface_hub import HfApi, CommitOperationAdd

REPO = "N1CH0LAS/taxlens"
# Derived, not hardcoded. This was "/Users/natalienyaung/claude code/intl-taxes"
# — a path that does not exist on the machine the repo now lives on, so every
# upload would have failed on a missing file before a single byte was sent.
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
HEALTH = "https://n1ch0las-taxlens.hf.space/api/health"

FILES = [
    "db/taxkb.db",
    "web/backend/app/aggregate.py",
    "web/backend/app/concepts.py",
    "web/backend/app/corroborate.py",
    "web/backend/app/treaties.py",
    "web/backend/app/llm.py",
    # digest.py pins its own model id and was NOT in this list. Without it the
    # 2026-09-20 model fix ships half-applied: answers recover, the daily digest
    # keeps calling a model NVIDIA retired on 2026-08-26.
    "web/backend/app/digest.py",
    "web/backend/eval/gold.py",
    "web/backend/eval/run_eval.py",
    "web/backend/tests/test_trust.py",
    "web/deploy/keepalive.sh",
    "web/deploy/taxlens-proxy/vercel.json",
    "scripts/ingest_oecd_treaty_wht.py",
    "PILOT_KIT.md",
    "SUBDOMAIN_SETUP.md",
    "SOURCES.md",
]

SECRETS = {
    "NVIDIA_MODEL": "nvidia/nemotron-3-super-120b-a12b",
    "TAXLENS_CORS_ORIGINS": ("https://n1ch0las-taxlens.hf.space,"
                             "https://taxlens.nicholasnyaung.com"),
}


def _check_seed_db():
    """The uploaded seed must be self-contained (rollback journal, never WAL) —
    HF's overlay filesystem corrupts WAL DBs, and a WAL main file without its
    sidecars is corrupt on arrival. Hard-fail before uploading a bad seed."""
    import os
    import sqlite3
    db = f"{ROOT}/db/taxkb.db"
    for side in ("-wal", "-shm"):
        if os.path.exists(db + side):
            sys.exit(f"ABORT: {db + side} exists — checkpoint & set journal_mode=DELETE first")
    # A non-empty rollback journal = an in-flight/interrupted transaction; the main
    # file alone would upload inconsistent. (A 0-byte journal is just TRUNCATE-mode
    # residue and is safe to remove.)
    j = db + "-journal"
    if os.path.exists(j):
        if os.path.getsize(j) > 0:
            sys.exit(f"ABORT: {j} is non-empty — a transaction is in flight; close writers first")
        os.remove(j)
    con = sqlite3.connect(db)
    mode = con.execute("PRAGMA journal_mode").fetchone()[0]
    ok = con.execute("PRAGMA integrity_check").fetchone()[0]
    con.close()
    if mode == "wal" or ok != "ok":
        sys.exit(f"ABORT: seed DB journal_mode={mode}, integrity={ok} — must be DELETE + ok")
    print(f"seed DB ok: journal_mode={mode}, integrity={ok}")


def main():
    api = HfApi()
    who = api.whoami()["name"]
    print(f"HF user: {who}")

    _check_seed_db()
    ops = [CommitOperationAdd(path_in_repo=p, path_or_fileobj=f"{ROOT}/{p}") for p in FILES]
    info = api.create_commit(
        repo_id=REPO, repo_type="space", operations=ops,
        commit_message=("Replace retired NVIDIA models: nemotron-3-super-120b-a12b "
                        "for answers/probe/digest, 11b for vision "
                        "(every previously pinned text model was EOL)"),
    )
    print(f"pushed: {info.commit_url}")

    for k, v in SECRETS.items():
        api.add_space_secret(repo_id=REPO, key=k, value=v)
        print(f"secret set: {k}")

    print("waiting for rebuild (usually 2-5 min) ...")
    deadline = time.time() + 15 * 60
    while time.time() < deadline:
        time.sleep(20)
        try:
            with urllib.request.urlopen(HEALTH, timeout=60) as r:
                h = json.loads(r.read())
            print(f"  /api/health: {h}")
            if h.get("ok"):
                # ok:true only means the container is serving. It was TRUE for the
                # entire 1-2 months the app answered in "degraded" mode off retired
                # models — so asserting it alone is a deploy that reports success
                # for the exact failure it was sent to fix. `mode` is the field
                # that actually says whether answers are AI or deterministic.
                mode = h.get("mode")
                if mode == "live":
                    print("LIVE ✓  AI answers confirmed (mode=live) — now spot-check "
                          "in the browser: 'How does Pillar Two work?' and "
                          "'Which countries have CIT below 15%?'")
                    return 0
                print(f"  up, but mode={mode!r} — not AI yet; still waiting")
        except Exception as e:
            print(f"  not up yet ({type(e).__name__})")
    print("Timed out waiting for the Space — check the Logs tab on huggingface.co")
    return 1


if __name__ == "__main__":
    sys.exit(main())
