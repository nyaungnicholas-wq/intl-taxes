# TaxLens — Bold Redesign Spec (v2 visual language)

The brief: **bolder, more distinctive** than the current clean dashboard. Think
*Bloomberg terminal × premium legal journal, dialed up* — confident, editorial,
high-contrast, a little dramatic, but still a trustworthy tax-research instrument
(restraint where it counts; provenance stays the hero).

## Mood & principles
- **Dark-first, near-OLED.** Deep, rich darks; light mode supported but dark is the star.
- **Editorial.** Big tight serif display headlines; generous confident spacing; a signature
  "verdict" treatment for answers (pull-quote / drop-cap energy).
- **Figures are typographic heroes.** Rates/numbers in a mono face, large, emphasized.
- **Provenance is dramatic, not decorative.** The corroboration state is the centerpiece —
  a glowing "Verified" hero when sources agree; a stark caution when single-source.

## Tokens (CSS vars; light + dark via `.dark` on <html>)
**Dark (primary):**
- bg `#06080F`  ·  bg-2 `#0A0E1A`  ·  surface `#0E1422`  ·  surface-2 `#131A2C`
- border `#1B2334`  ·  hairline `#222C42`
- text `#EAF0FB`  ·  muted `#8A97B1`  ·  faint `#5A678A`
**Light:**
- bg `#F6F8FC` · surface `#FFFFFF` · text `#0B1220` · muted `#566077` · border `#E3E9F2`
**Accents (both modes):**
- primary `#3B6BFF` (electric indigo-blue) · primary-soft `#6E94FF`
- verified `#22C55E` (vivid green) · warn `#F59E0B` · danger `#EF4444`
- accent-glow: allow a subtle `box-shadow`/`text-shadow` glow on the verified hero only.

## Type
- **Display / headings:** `Fraunces` (a dramatic high-contrast serif) OR keep `EB Garamond` if
  Fraunces unavailable — big, tight tracking, weighty. Headlines can be 40–64px.
- **Body / UI:** `Inter` (crisper than Lato for dense data).
- **Figures / code:** `JetBrains Mono` (or `IBM Plex Mono`) for rates, values, tokens.
- Import via Google Fonts. Set `font-display: swap`.

## Signature components
- **Corroboration hero:** large card; when verified, a green-glowing shield + "VERIFIED BY N
  INDEPENDENT SOURCES" in big serif, the family chips as crisp pills, a big mono `N/total`.
- **Answer as verdict:** the prose answer gets editorial treatment — a subtle drop-cap or a
  left accent rule; `[Family]` tags render as inline pills.
- **Claim cards:** sharp, high-contrast; the rate value in big mono; status badge bold; citations
  expand with a clean divided list.
- **Data tables:** dense, monospace figures, sticky header, row-hover glow.
- **Chips/badges:** small, crisp, slightly glowing on dark.

## Motion
- 180–280ms ease-out; staggered reveal of result sections; reduced-motion respected.

## Non-negotiables (carry over)
- WCAG-AA contrast (check on the deep darks), lucide icons (no emoji), cursor-pointer on
  interactive, visible focus rings, responsive 375/768/1280, light+dark both correct.
- Keep ALL existing functionality and the API shapes (see CONTRACT.md). This is a reskin +
  the new login/auth shell, not a behavior change.
