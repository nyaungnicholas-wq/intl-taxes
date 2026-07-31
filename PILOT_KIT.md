# TaxLens — ORG Pilot Kit

Goal: get **1–2 real practitioners using TaxLens weekly for 3–4 weeks**, and let what
they actually ask decide what gets built next. Nothing else on the roadmap matters
until this runs.

## What you're piloting

- Live app: https://n1ch0las-taxlens.hf.space (or https://taxlens.nicholasnyaung.com
  once the proxy is deployed — see `SUBDOMAIN_SETUP.md`).
- Login: allowlisted email + the demo password (env `TAXLENS_DEMO_PASSWORD` on the
  Space). **Rotate it before inviting pilots** and share it 1:1, not in a group chat.
- Strongest coverage to steer pilots toward:
  - **Deep countries** (10 PwC sections each): US, UK, Germany, France, Ireland,
    Netherlands, Singapore, UAE — plus headline rates for 147 jurisdictions.
  - **US-outbound treaty WHT** (IRS Table 1, primary authority, article-cited):
    49 corridors — these earn the genuine "Verified · primary authority" badge.
  - **Cross-country screens** in chat: "which countries have CIT below 15%?",
    "which countries have a qualified QDMTT in force?", "which countries have a
    tax treaty with the US?" — and the Explore tab for the same as a table.
  - **Concepts**: "how does Pillar Two work?", glossary definitions.

## Outreach email (draft — send from your own account)

> Subject: 10 minutes with a grounded cross-border tax tool I built?
>
> Hi <name>,
>
> I've built a research assistant for cross-border tax questions — think "ask a
> question, get an answer where every rate is cited to PwC/EY/OECD, US treaty rates
> cite IRS Table 1 with the article, and it refuses to answer rather than guess."
> It never invents a number: answers are checked against the sources before they
> reach you.
>
> I'm looking for one or two people who'd try it on real questions for a few weeks —
> the kind you'd otherwise check in PwC WTS or the IBFD. It takes zero setup: it's a
> web page, I'll send you a login. When it can't answer something, that failure is
> exactly what I want to hear about.
>
> Would you be up for it? I'll trade you the first look at whatever it becomes.
>
> <your name>

## Pilot protocol (per pilot, ~zero overhead)

1. Send the link + login. Ask them to use it **instead of** their usual first lookup
   for one real engagement question per day or two.
2. Ask for exactly one signal per week (one line each):
   - the best answer it gave, and
   - the worst miss (refused / wrong-shaped / too shallow).
3. You review the query log weekly — every /api/ask is audited server-side
   (admin console → audit log). Look for: refusals on things the KB *should* know,
   `degraded` answers, and repeated question shapes you don't support yet.

## Success criteria (decide at week 4)

- **GO** — a pilot asks ≥3 questions/week unprompted by week 3, OR says some version
  of "I'd miss this if you turned it off." Next step: deepen exactly the corridors /
  question shapes they used, then widen the pilot.
- **PIVOT** — they use it but only for one narrow thing (e.g. only treaty rates):
  strip the product to that thing and make it the best in the world at it.
- **STOP** — <1 query/week by week 3 despite reminders. The wedge isn't valuable
  enough; the KB + eval harness remain reusable assets for the next wedge.

## Disclose honestly (before they start)

- Not tax advice; a research assistant over cited secondary sources + IRS Table 1.
- Free hosting: if the keep-alive lapses the first load can take ~30 s.
- Coverage is real but bounded: rate coverage 76 countries, WHT screens cover 8,
  US-outbound treaty corridors only (other directions are PwC-summarized, marked as
  such). It refuses out-of-KB questions by design — that's the trust model.
- Sessions reset if the Space rebuilds (they'll just log in again).

## Owner runbook (weekly, ~15 min)

1. Read the audit log; tag each query: answered-well / refused-wrongly / degraded /
   unsupported-shape.
2. Refused-wrongly + unsupported-shape items become the next build list.
3. Check `/tmp/taxlens-keepalive.log` has fresh 200s (cold-start guard).
4. Re-run gates after any change: `tests/test_trust.py` (30/30),
   `eval/run_eval.py` (78/78, 0 invariant violations).
