# TaxLens — Agent Vision Addendum

_Added 2026-07-01 from an external deep-research report on building a state-of-the-art
international tax AI agent. This file contains **only what the project didn't already
have** — everything else in that report (corroboration, primary-source moat, scenario
composition, anti-avoidance layer, faithfulness/citation/calibration evals, entity store,
alerts, memo export) is already built or planned in detail in
[`web/BEYOND_SEARCH_ROADMAP.md`](web/BEYOND_SEARCH_ROADMAP.md), the backend
(`web/backend/app/`), or [`SOURCES.md`](SOURCES.md). Where an item is partially covered,
this doc says where and adds only the missing part._

---

## 1. Legal knowledge graph & ontology (net-new track)

**Current state:** the KB is a relational SQLite star (`tax_rates`, `treaties`,
`irs_treaty_wht`, `tax_forms`, `stats`, `pages`) keyed by `iso` + `fact_key`. Several
ontology node types already exist as tables; **no typed relationships, no ontology
schema, and no graph-queryable structure exist or were planned.**

**Proposed ontology** (report): a legal KG so the engine can traverse relationships and
infer answers ("which treaty articles apply to royalty income between X and Y?").

Nodes → current status:

| Node | Status today |
|---|---|
| Country | ✅ `country_refs` / `db.py COUNTRIES` |
| TaxType | ✅ `fact_key` vocabulary (CIT, VAT_GST, PIT_top, WHT_*, GLOBE_*) |
| TaxTreaty (corridor) | ✅ `treaties` (1,322 PwC rows) + `irs_treaty_wht` (primary) |
| TreatyArticle | ⚠️ string column only (`irs_treaty_wht.article`) — not an entity with text |
| DomesticLaw / statute | ❌ (planned `primary_facts.locator` gives a citation string, not a law node) |
| TaxForm + FilingDeadline | ✅ `tax_forms` (128 rows, deadline/thresholds cols; no deadline logic) |
| WithholdingTax | ✅ WHT fact rows + treaty cells |
| CFCRule | ❌ structured — only curated text "concept" rows in `tax_forms` |
| PermanentEstablishment | ❌ entirely (glossary/country-page prose only) |
| IncomeType | ⚠️ implicit in `income_type` column (dividends/interest/royalties) |
| LegalEntity (law-side: entity classifications) | ❌ (the roadmap's per-user Entity store is a different thing) |

Relationships (all net-new): `Country —signed→ TaxTreaty` · `TaxTreaty —contains→
TreatyArticle` · `IncomeType —taxed-by→ TaxType` · `TaxType —governed-by→ DomesticLaw`
· `TaxType —hasRate→ TaxRate` · `LegalEntity —subject-to→ CFCRule / PERule` ·
`Country —requires→ TaxForm —deadline→ FilingDeadline` · `TreatyArticle —limits→
WithholdingTax`.

**Adaptation for TaxLens:** don't adopt Neo4j for this — add a `kg_edges(src_type,
src_id, rel, dst_type, dst_id, source_slug)` table over the existing rows and a small
traversal helper. The graph's payoff here is (a) treaty-article → condition → rate
lineage for the anti-avoidance layer, and (b) "what governs this fact" explainability.
Revisit a real graph DB only if traversal depth outgrows SQL recursion.

## 2. Vector / semantic retrieval (net-new track)

Retrieval today is **lexical only**: SQLite FTS5/BM25 over 143 pages + structured SQL
facts (`retrieval.py`). Zero embeddings anywhere (confirmed: no vector deps in
`requirements.txt`). The report's RAG design assumes semantic retrieval; the concrete
gap shows up on paraphrased questions ("tax on profits" vs "corporate income tax") and
on long statute/treaty text once ingested.

- Add an embeddings index over `pages` chunks (a `page_vectors` table with a local
  embedding model, or sqlite-vec) merged with FTS5 results (reciprocal-rank fusion);
  keep FTS as the deterministic fallback in mock mode.
- **Hybrid "GraphRAG"** (report): vector search for passages + KG/SQL queries for
  structured facts — TaxLens already has the structured half; the semantic half is the
  missing piece.

| | Vector index | Knowledge graph / structured (have) |
|---|---|---|
| Query type | semantic recall over unstructured text | relationships, lineage, exact facts |
| Explainability | black-box similarity; chunk-level | explicit provenance per fact (have: `[source: slug]`) |
| Maintenance | re-embed on ingest | ontology curation |
| Verdict | add for treaty/statute/case full text | keep as system of record |

## 3. Multi-agent architecture (net-new design option)

TaxLens is a **single deterministic pipeline** (`assess()`: detect → retrieve →
corroborate → one LLM call), and no multi-agent design was planned. The report's
architecture — a Coordinator that decomposes a query into a task-dependency graph and
routes to specialist agents, then merges answers through citation-verification — is
net-new. Mapping of the report's agents to what exists:

| Report agent | TaxLens today |
|---|---|
| Query Parser | ⚠️ `detect_country` + `scenario.py` structured-flows intake (NL parse planned) |
| Coordinator / task graph | ❌ none |
| Treaty Agent | ✅ `treaties.py` + `primary.py` |
| Withholding Agent | ✅ `scenario.py` leg resolution |
| Transfer Pricing Agent | ❌ (see §4) |
| VAT/GST Agent | ⚠️ rates only — no supply-rules logic |
| CFC/Residency Agent | ❌ concept rows only |
| Pillar Two Agent | ⚠️ status flags only — no GloBE computation |
| Tax Litigation Agent | ❌ no case law at all |
| Forms & Deadlines Agent | ✅ `forms.py` (reference; obligations logic planned) |
| Document Analyzer Agent | ❌ no user-document ingest/OCR |
| Risk Detection Agent | ⚠️ `scenario._risk_flags` conduit heuristic + `qc.py` flags |
| Citation-verification agent | ✅ deterministic (`corroborate.py` 2-family rule + `qc.py` second reader) |
| Compliance agent | ✅ deterministic (refusal gate, confidence clamps, fencing) |

Monolith vs multi-agent (report trade-offs, applied):

| | Monolith (current) | Multi-agent |
|---|---|---|
| Complexity | ✅ simple, debuggable, deterministic | orchestration + interface contracts |
| Specialization | one pipeline covers everything | per-domain depth (TP math vs treaty text) |
| Scaling | fine at current scale | needed if domain modules multiply |
| Failure modes | single code path, easy invariants | inter-agent drift; harder trust guarantees |

**Position:** stay monolithic; adopt the report's decomposition as the *module map*
(§4). Reconsider agents only when a domain needs its own LLM loop (e.g. litigation
research). The trust invariants (never-guess, 2-source rule) are easier to enforce in
one pipeline — don't trade that away for architecture fashion.

## 4. Missing domain modules (net-new capabilities)

None of these exist in code or in the roadmap; each needs its data source (§5) first.

1. **Transfer Pricing** — arm's-length methods (CUP, TNMM, profit split), comparables
   logic, documentation-threshold rules. Today TP is a `TP_PROFILE` published-flag +
   15 concept rows. Data: OECD TPG (§5); comparables data (ORBIS) is commercial —
   licensing question (§11).
2. **Pillar Two GloBE computation** — GloBE income, jurisdictional ETR, top-up tax,
   safe harbours; TaxLens has IIR/QDMTT status flags + 15% constant but computes
   nothing. Data: GloBE Model Rules + Commentary + Admin Guidance (§5).
3. **CFC trigger check** — deterministic rule evaluation (control %, income type,
   low-tax test) per jurisdiction over the scenario graph. Today: concept rows only.
4. **PE determination** — fixed-place/agency/construction PE tests under Art. 5 +
   commentary thresholds, applied to structured facts. Today: nothing (glossary prose).
5. **VAT/GST cross-border logic** — place-of-supply rules, B2B/B2C, reverse charge,
   thresholds, and reduced/sectoral rate schedules (the KB stores headline VAT only).
   Today: headline rates only.
6. **Hybrid mismatch / GAAR detection** — extend `scenario._risk_flags` beyond the
   conduit heuristic (BEPS Action 2 patterns, principal-purpose style flags).
7. **Tax litigation / case-law research** — retrieval + summarization over ingested
   judgments ("find cases where courts struck down a GAAR"). Blocked on §5 case law.
8. **Document analyzer (user documents)** — OCR/parse user-uploaded contracts, filings,
   structure charts into scenario-graph input. Ingest-side PDF parsing exists for the
   KB only; nothing accepts user docs.

## 5. Data sources to add (now queued in SOURCES.md #9–#17)

Missing entirely from the manifest and the roadmap (the roadmap already queues eCFR,
legislation.gov.uk/HMRC manuals, EUR-Lex VAT Directive, bilateral treaty texts, IRS
Table 1 PDF):

| # | Source | What it unlocks |
|---|---|---|
| 9 | OECD Model Tax Convention **full text + Commentaries** | treaty interpretation layer; PE/residency/tie-breaker reasoning (today only edition metadata) |
| 10 | UN Model Convention + Commentary | developing-country treaty variants |
| 11 | MLI text + **per-corridor signatory positions** (OECD MLI Matching Database) | PPT/LOB in-force flags per corridor — direct input to the planned anti-avoidance layer |
| 12 | BEPS Actions 1–15 final reports | hybrid-mismatch (A2), PE-avoidance (A7), TP (A8-10) rule content |
| 13 | OECD Transfer Pricing Guidelines (full text) | TP module (§4.1) |
| 14 | Pillar Two GloBE Model Rules + Commentary + Administrative Guidance, **plus EU Council Directive (EU) 2022/2523 + national transpositions** | GloBE computation (§4.2); today only qualified-status CSV. For DE/FR/IE/NL the *binding* minimum-tax instrument is the EU directive + national law, not the OECD model rules |
| 15 | Case law: CJEU/curia (VAT, freedoms) + national tax courts (US Tax Ct, UK FTT/UT) | litigation research (§4.7); definitional holdings (agency PE, beneficial ownership) |
| 16 | Administrative rulings: IRS IRB/Rev. Rul., ATO rulings (HMRC manuals already queued) | authority interpretations between statute and case law |
| 17 | Official gazettes / finance-act trackers (Federal Register, EU OJ, national gazettes) | law-change detection upstream of the news feed — feeds the freshness/re-ingest plan |

Licensing note: **IBFD** (already profiled, paywalled) and **ORBIS** comparables are
paid — recorded as open decisions in §11, not queued.

## 6. Evaluation additions (beyond roadmap §3)

Roadmap §3 already plans faithfulness, citation-precision, arithmetic regression,
adversarial refusals, calibration, drift, and cross-provider checks. Net-new from the
report:

- **Hallucination taxonomy** — grade answers `correct / incomplete / hallucinated`
  (Stanford legal-RAG framing: false statement vs false-source-attribution counted
  separately) instead of pass/fail; report a hallucination *rate* per release.
- **Reasoning-quality rubric** — expert-scored coherence/steps for memo prose (the one
  dimension deterministic checks can't grade).
- **Issue-spotting / answer completeness** — grade whether an answer identifies *every*
  applicable tax (CIT **and** VAT when both apply), with partial credit per issue.
  Distinct from `qc.coverage_matrix` (that's KB cell coverage). TaxLens's refusal-first
  posture makes **omission** its most likely failure mode — this metric matters more
  here than in the report's own design.
- **Latency & scalability metrics** — no timing exists anywhere; instrument `/api/ask`
  p50/p95 (target: §8) and load behavior.
- **User-satisfaction measurement** — pilot-user helpfulness/trust ratings; also track
  how users react when the engine flags uncertainty.
- **External benchmark framing** — a "Tax-LexGLUE"-style multi-jurisdiction suite;
  prior art: NitiBench (Thai tax QA). Report results split RAG-vs-LLM-only and
  module-vs-general.
- **New gold task families** (beyond current headline/refusal/treaty/scenario sets):
  PE determination, TNMM computation, GloBE top-up calculation, CFC trigger, anti-abuse
  identification on a structure, cross-border VAT chargeability (A→B), forms+deadlines
  per scenario, case-law retrieval — each lands with its §4 module.

## 7. Deployment & LLM trade-offs (net-new documentation)

De-facto choices existed un-argued; recording the axes:

**On-prem vs cloud** — today localhost-by-circumstance (CORS-locked, DB `chmod 600`,
never shipped). If deployed: on-prem/private = data isolation, fits strict residency +
tax-confidentiality expectations, high setup; cloud = elastic, provider SOC 2
inherited, but tax data leaves the machine and §9 obligations activate. A hybrid
(hosted app, customer-held DB) fits the BYOK philosophy already in `llm.py`.

**Proprietary vs open-weights LLM** — today BYOK across three proprietary APIs
(Gemini/OpenAI/Anthropic); no open-source option considered. Open-weights (Llama etc.)
would add: no per-query cost at scale, fine-tuning on tax corpora, and prose generation
that never leaves the box (the strongest fit for the privacy posture). Cost: GPU infra +
inference engineering; quality parity needs validation against the gold set. The eval
harness (roadmap §3 cross-provider checks) is the readiness gate — an open model that
passes faithfulness/refusal/gold becomes a legitimate fourth provider.

## 8. MVP success criteria (numeric product targets — none existed)

The only gates today are eval-internal (30/30 gold, exit-1 invariants). Product-level
targets from the report, mapped:

| Metric | Target | How measured here |
|---|---|---|
| Accuracy on expert-verified set | ≥ 85–90% | gold + gold_extra + scenario evals (exists; broaden per §6) |
| Hallucination rate | < 5% | roadmap §3 faithfulness eval + §6 taxonomy (build) |
| Citation coverage | ≥ 95% of factual claims sourced | citation-precision eval (roadmap §3) inverted to coverage |
| Latency | < 5s per query | new instrumentation (§6) |
| Pilot user rating | ≥ 4/5 helpfulness | new (§6 satisfaction) |

Note: TaxLens's zero-overclaim invariants are *stricter* than the report's targets —
keep them as hard gates; these percentages are the outer product bar, not a relaxation.

## 9. Compliance & governance layer (net-new beyond SECURITY.md)

`web/SECURITY.md` covers app-sec thoroughly for the localhost threat model. Everything
below is unaddressed and becomes mandatory **before any networked/multi-tenant
deployment**:

- **Frameworks:** SOC 2 Type II · IRS Pub 4557 (tax-data safeguards) · FTC Safeguards
  Rule · GDPR/CCPA (incl. data deletion) — none mentioned anywhere today.
- **Encryption:** TLS in transit (localhost HTTP today; cookie `secure` is env-gated) ·
  whole-DB encryption at rest (only BYOK keys are Fernet-encrypted; `taxkb.db` is plain
  SQLite behind file perms).
- **Immutable audit trail:** current `audit_log` is **purged at 90 days** — the
  opposite of the report's tamper-evident requirement. Decide retention by record
  class; add hash-chaining or append-only export before purge.
- **Version control of knowledge + model updates:** formal change review per KB/model
  change (roadmap's re-ingest diff + `--update-baseline` bless flow is the seed;
  extend to a logged approval step).
- **Human-in-the-loop signoff:** today only a static `manual_review_reason` string on
  `/api/treaty`. Add a reviewer role + required signoff for designated output classes
  (aligns with OECD 2025 guidance: AI does not replace the human auditor).
- **AI governance:** a review process for model/prompt changes (quality assurance with
  a tax expert), hallucination-incident log + mitigation playbook, and **bias/fairness
  checks** (e.g. same structure with different nationalities/residencies must get
  consistent treatment).
- **Ongoing security testing:** recurring security audits + penetration testing +
  intrusion detection/monitoring. `web/SECURITY.md` documents a one-time audit and
  fixes — a practice, not an event, once networked.
- **Disclaimer policy:** "not tax advice" exists as scattered lines (README, scenario
  brief); make it a consistent product-surface policy (every memo/export/API response).
- **Data residency:** local-only is currently circumstance, not commitment — document
  the on-prem/customer-held-data option as a stated deployment mode.

## 10. Program-plan framing (reference only)

The report's resourced plan for a team-built version — kept for scaling/positioning
context; TaxLens is a solo build sequenced by roadmap impact/effort instead:

| Phase | Scope | Report est. |
|---|---|---|
| 1 Knowledge foundation | ontology/KG + top-10 jurisdiction ingest | 0–3 mo, ~5-8 people |
| 2 Core QA agent | RAG QA w/ citations | 3–6 mo |
| 3 Specialist domains | TP, VAT, Pillar 2, CFC, WHT, litigation | 6–12 mo |
| 4 Orchestration | coordinator + verification agents | 12–18 mo |
| 5 Enterprise/security | RBAC, audit, compliance certs | 16–24 mo |
| 6 Benchmark & launch | eval report, pilot | 18–24 mo |
| Total | | ~25–30 people / 2 yrs |

The interesting deltas vs our sequencing: the report puts **ontology/KG first** (we
deferred it, §1) and staffs **domain specialists per module** (our §4 list is the same
decomposition, unstaffed).

## 11. Open questions & assumptions register (living — none existed)

Current de-facto answers are what the code implies, not decisions; revisit explicitly.

| Question | De-facto today | Open decision |
|---|---|---|
| Target users | company staff (hard-coded domain allowlist) | authorities? corporate tax? advisory firms? — changes workflows entirely |
| Jurisdictions | 8 deep / 52 shallow / 148 PwC pending | vs the report's 150+ ambition; translation needs |
| Deployment | localhost only | on-prem product vs cloud SaaS (activates §9) |
| Integrations | none | ERP / tax software / document management? |
| Licensing | free-official-only; IBFD & Deloitte excluded as paywalled | pay for IBFD? LEXIS tax? ORBIS comparables for TP? |
| LLM | BYOK Gemini/OpenAI/Anthropic | open-weights self-host option (§7) |
| Budget/timeline | solo; Firecrawl-credit constrained (reset 2026-07-10) | any target date for a deployable MVP? |
| Risk tolerance | zero-overclaim enforced in code | "advisor assist" vs "automated compliance" positioning |
| Human roles | manual_review flags only | which outputs require expert signoff? |
| Regulatory stance | unaddressed | rules on automated tax advice per target market |

**Report assumptions to validate** (currently unexamined here):
1. **Domain experts are available to validate outputs** — load-bearing: §8's
   "expert-verified test set", §6's reasoning rubric, and pilot ratings all assume a
   tax expert on tap, which a solo build doesn't have. Decide: recruit a reviewer, or
   scope evals to what deterministic checks can grade.
2. **All needed legal texts are obtainable** — mostly true for §5's official sources;
   breaks down at comparables data and premium commentary (licensing row above).
3. **Query latency <10s is feasible** — note the tension with §8's <5s target; pick
   one once latency instrumentation (§6) exists.

## Reference pointers (from the report)

CIAT study — AI agent for transfer pricing (multi-agent + dynamic legal doc DB) ·
OECD/KPMG on knowledge graphs as the semantic layer for tax law · Neo4j legal-RAG
contract-extraction patterns · Stanford legal-RAG hallucination study (correct /
incomplete / hallucinated grading) · NitiBench (Thai tax QA benchmark) · OECD 2025
guidance on human oversight of AI in tax administration · Galileo.ai on multi-agent
scaling. _Not ingested as sources (secondary/analyst material) — listed for design
provenance only._
