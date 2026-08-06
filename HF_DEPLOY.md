# Deploy TaxLens to Hugging Face Spaces (free, no credit card)

This is the exact, free path to put TaxLens online. A free CPU Space is enough —
no card, no paid tier required.

---

## 1. Make a free Hugging Face account + token

1. Sign up at <https://huggingface.co/join> (free, no card).
2. Create a **write** access token: **Settings → Access Tokens → New token →**
   role **Write**. Copy it — you'll use it as the password when you `git push`.
   (Format looks like `hf_...`.)

---

## 2. Create the Space

1. Go to <https://huggingface.co/new-space>.
2. **SDK: Docker** → template **Blank**.
3. **Space name:** e.g. `taxlens`.
4. **Visibility: Public** (private also works on free tier; public is simplest).
5. Create it. Your URL will be `https://huggingface.co/spaces/<user>/taxlens`
   and the live app runs at `https://<user>-taxlens.hf.space`.

---

## 3. Add the secrets

**Rotate the NVIDIA API key first** — generate a fresh `nvapi-...` key and never
reuse an old one that may have been exposed.

In the Space → **Settings → Variables and secrets → New secret**, add each of:

| Name | Value |
|------|-------|
| `NVIDIA_API_KEY` | your freshly rotated `nvapi-...` key |
| `TAXLENS_DEMO_PASSWORD` | the login password you'll use |
| `NVIDIA_MODEL` | `meta/llama-3.1-70b-instruct` |
| `TAXLENS_CORS_ORIGINS` | `https://<user>-taxlens.hf.space` |
| `TAXLENS_PROD` | `1` |

Replace `<user>` with your HF username. Add these as **secrets** (not public
variables) so the keys stay hidden.

---

## 3b. Restore the knowledge base (fresh clone)

`db/taxkb.db` (~112 MB) is **not in git** — `.gitignore` excludes `db/*.db`, and
`build_db.py` cannot fully regenerate it (its `sources/` and `research/` inputs
aren't committed). So a fresh clone has no KB and `docker build` / `fly deploy`
will fail at the `COPY db/taxkb.db` step until you restore it.

Download the backed-up DB from the repo's GitHub release (private — needs the
`gh` CLI authenticated as the owner):

```bash
gh release download kb-2026-08-06 -R nyaungnicholas-wq/intl-taxes -p taxkb.db -D db/
# integrity check (optional):
sha256sum -c db/taxkb.db.sha256   # expects 4a9469d1…1ce60
```

Newer backups may exist — `gh release list -R nyaungnicholas-wq/intl-taxes`
shows the most recent `kb-*` tag. Re-run this backup after rebuilding the KB:
`gh release create kb-<date> "db/taxkb.db#taxkb.db" -R nyaungnicholas-wq/intl-taxes`.

---

## 4. Push the code

The KB database `db/taxkb.db` is ~108 MB, so **git-lfs is required** — HF rejects
large files pushed as plain blobs. The repo already has a `.gitattributes` that
LFS-tracks the DB.

From the repo root `/Users/natalienyaung/claude code/intl-taxes`:

```bash
cd "/Users/natalienyaung/claude code/intl-taxes"

git init                       # only if not already a git repo
git lfs install
git lfs track "db/taxkb.db"    # already in .gitattributes; safe to re-run

git add -A
git commit -m taxlens

git remote add space https://huggingface.co/spaces/<user>/taxlens
git push space main
```

When git asks for credentials on push: **username = your HF username**,
**password = the write token from step 1** (not your account password).

If your local branch is `master`, push with `git push space master:main`.

The Space will build the Dockerfile automatically. Watch the **Logs** tab; first
build takes a few minutes.

---

## 5. Log in

Once the build shows **Running**, open `https://<user>-taxlens.hf.space` and log
in with:

- **email:** the owner email
- **password:** the `TAXLENS_DEMO_PASSWORD` you set in step 3

---

## Caveats

- **Free CPU Space.** No GPU — inference runs against NVIDIA's hosted API, so the
  Space itself only needs CPU. It may sleep when idle and cold-start on next visit.
- **Storage resets on rebuild.** The KB (`db/taxkb.db`) is baked into the image
  read-only, so it always comes back intact. Anything written at runtime
  (login sessions, etc.) is ephemeral and resets on every rebuild/restart.
- **Rotate the NVIDIA key before deploying** and only ever store it as a Space
  secret — never commit it to the repo (`.dockerignore` already excludes
  `web/backend/.env`).
