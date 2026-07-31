# Put TaxLens on `taxlens.nicholasnyaung.com`

TaxLens runs live on a free Hugging Face Space (`https://n1ch0las-taxlens.hf.space`).
HF Spaces do **not** support custom domains, so the subdomain is served by a tiny
**Vercel proxy project** that rewrites every request to the Space. Your
`nicholasnyaung.com` domain already uses **Vercel nameservers** (verified 2026-07-16),
so the subdomain + TLS cert provision automatically — no registrar changes needed.

The proxy project is ready at `web/deploy/taxlens-proxy/` (one `vercel.json` with a
single rewrite). Nothing else is needed.

## Steps (~2 minutes, run as yourself — deploys to your Vercel account)

```bash
cd "/Users/natalienyaung/claude code/intl-taxes/web/deploy/taxlens-proxy"

# 1. Deploy the proxy (creates project "taxlens-proxy" under nicholas-projects23)
npx vercel deploy --prod --yes

# 2. Attach the subdomain to the project
npx vercel domains add taxlens.nicholasnyaung.com taxlens-proxy
```

Because the apex domain is on Vercel DNS, step 2 creates the DNS record and issues
the TLS certificate automatically (usually under a minute).

## Verify (all three before sharing the link)

```bash
curl -s https://taxlens.nicholasnyaung.com/api/health       # → {"ok":true,...}
open  https://taxlens.nicholasnyaung.com                    # login page, padlock
# 2FA/demo leak-gate: must return ONLY {"sent":true} (or 404 for demo) — no dev_code
curl -s -XPOST https://taxlens.nicholasnyaung.com/api/auth/request-code \
  -H 'content-type: application/json' -d '{"email":"nyaungnicholas@gmail.com"}'
```

## Notes

- Cookies and login work unchanged: the browser sees one origin
  (`taxlens.nicholasnyaung.com`), the proxy passes everything through, and the
  session cookie is scoped to the subdomain. CORS never fires (same-origin).
- Optionally add `https://taxlens.nicholasnyaung.com` to the Space's
  `TAXLENS_CORS_ORIGINS` secret (comma-separated) — not required for the proxy,
  but correct if anything ever calls the API cross-origin.
- The proxy adds ~50–100 ms per request. The real latency risk is the Space
  SLEEPING (free tier): the keep-alive agent `com.taxlens.keepalive` on this Mac
  pings `/api/health` every 10 min (`web/deploy/keepalive.sh`,
  log `/tmp/taxlens-keepalive.log`) so visitors never hit the 20–40 s cold start.
  If this Mac is off for long stretches, consider HF's ~$9/mo always-on upgrade.
- Legacy: the old Fly.io instructions (fly certs + CNAME) applied to the abandoned
  Fly deployment; they're superseded by this file. See git history if you migrate
  off HF to a host with native custom-domain support — then delete the proxy.
