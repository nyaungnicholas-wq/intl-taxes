import { FileDown } from "lucide-react";

// -----------------------------------------------------------------------------
// One-click client-ready memo export. Builds a fully inline, print-optimized
// HTML document, loads it into a hidden iframe, and calls print() — the
// browser's "Save as PDF" destination produces the PDF with zero dependencies.
// -----------------------------------------------------------------------------

/**
 * Minimal structural citation shape for the memo's Sources table.
 * `Citation` from ../lib/api is a superset, so `Citation[]` (e.g. straight off
 * a claim) is directly assignable — no mapping needed.
 */
export interface MemoExportCitation {
  /** Source / publisher family, e.g. "PwC", "OECD", "IRS Table 1". */
  source: string;
  /** Where in the source the figure was found, e.g. a section or table row. */
  locator?: string;
  url?: string;
  /** The cited value itself, if the caller wants it in the table. */
  value?: string;
}

export interface MemoExportButtonProps {
  /** Document title — becomes the print document's <title> (and so the default PDF filename). */
  title: string;
  /** The research question — rendered as the memo's "RE:" line. */
  question: string;
  /** Answer body. Blank lines split paragraphs; single newlines become line breaks. */
  answer: string;
  citations: MemoExportCitation[];
  /**
   * Verdict / confidence badge text. Known keys ("verified", "corroborated",
   * "single_source", "unverified", "no_match", "unconfirmed", plus the memo
   * confidence levels) get the standard TaxLens phrasing; anything else is
   * shown as-is.
   */
  verdict?: string | null;
  className?: string;
}

// Standard phrasing for the known verdict keys — mirrors the AskPage summary
// language exactly so the printed memo never overstates certainty.
const VERDICT_LABELS: Record<string, string> = {
  verified: "Verified against primary authority",
  corroborated: "Corroborated across independent sources",
  single_source: "Single source — not independently corroborated",
  unverified: "Not independently corroborated",
  no_match: "Not covered by the knowledge base",
  unconfirmed: "Unconfirmed",
  high: "Well corroborated",
  medium: "Partly corroborated",
  low: "Thinly sourced",
};

// Print-safe badge tint per verdict key (green / amber / slate).
const VERDICT_COLORS: Record<string, string> = {
  verified: "#16a34a",
  corroborated: "#16a34a",
  high: "#16a34a",
  single_source: "#b45309",
  medium: "#b45309",
  unverified: "#b45309",
  low: "#64748b",
  no_match: "#64748b",
  unconfirmed: "#64748b",
};

/** Escape a string for safe interpolation into the generated HTML document. */
function esc(raw: string): string {
  return raw.replace(/[&<>"']/g, (c) => {
    switch (c) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&#39;";
    }
  });
}

/** Preserve the answer's paragraph structure: blank line = new <p>, \n = <br>. */
function toParagraphHtml(text: string): string {
  return text
    .trim()
    .split(/\n{2,}/)
    .map((p) => `<p>${esc(p.trim()).replace(/\n/g, "<br>")}</p>`)
    .join("\n");
}

function verdictBadgeHtml(verdict: string | null | undefined): string {
  if (!verdict?.trim()) return "";
  const key = verdict.trim().toLowerCase();
  const label = VERDICT_LABELS[key] ?? verdict.trim().replace(/_/g, " ");
  const color = VERDICT_COLORS[key] ?? "#64748b";
  return `<span class="badge" style="color:${color};border-color:${color};">${esc(label)}</span>`;
}

function sourcesTableHtml(citations: MemoExportCitation[]): string {
  if (citations.length === 0) {
    // Honest empty state — never imply sourcing that isn't there.
    return `<p class="no-sources">No sources were cited for this answer.</p>`;
  }
  const rows = citations
    .map((c) => {
      const citation = [c.locator?.trim(), c.value?.trim()].filter(Boolean).join(" — ");
      const link = c.url?.trim()
        ? `<a href="${esc(c.url.trim())}">${esc(c.url.trim())}</a>`
        : "&mdash;";
      return `<tr>
        <td class="src">${esc(c.source)}</td>
        <td>${citation ? esc(citation) : "&mdash;"}</td>
        <td class="url">${link}</td>
      </tr>`;
    })
    .join("\n");
  return `<table>
    <thead>
      <tr><th>Source</th><th>Citation</th><th>URL</th></tr>
    </thead>
    <tbody>${rows}</tbody>
  </table>`;
}

/** Assemble the standalone print document (all CSS inline — no external assets). */
function buildMemoHtml(props: MemoExportButtonProps): string {
  const { title, question, answer, citations, verdict } = props;
  const date = new Date().toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
  });

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${esc(title)}</title>
<style>
  /* Works for both A4 and Letter — the browser fits either paper size. */
  @page { margin: 22mm 20mm; }
  * { box-sizing: border-box; }
  html, body { margin: 0; padding: 0; }
  body {
    font-family: Georgia, "Times New Roman", serif;
    color: #1a2233;
    font-size: 11.5pt;
    line-height: 1.55;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  .letterhead { display: flex; align-items: baseline; justify-content: space-between; gap: 16pt; }
  .brand { font-size: 15pt; font-weight: 700; letter-spacing: 0.01em; color: #2871ad; }
  .brand small { display: block; font-size: 9pt; font-weight: 400; letter-spacing: 0.12em; text-transform: uppercase; color: #4c5878; margin-top: 2pt; }
  .date { font-size: 10pt; color: #4c5878; white-space: nowrap; }
  .rule { border: 0; border-top: 2px solid #2871ad; margin: 10pt 0 14pt; }
  .re { margin: 0 0 10pt; font-size: 12pt; }
  .re strong { color: #2871ad; letter-spacing: 0.04em; }
  .badge {
    display: inline-block;
    border: 1px solid;
    border-radius: 999px;
    padding: 2pt 9pt;
    font-family: Helvetica, Arial, sans-serif;
    font-size: 8pt;
    font-weight: 700;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    margin-bottom: 12pt;
  }
  .answer p { margin: 0 0 9pt; }
  h2 {
    font-size: 12pt;
    color: #2871ad;
    letter-spacing: 0.03em;
    margin: 18pt 0 8pt;
    border-bottom: 1px solid #dce4f0;
    padding-bottom: 3pt;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    font-size: 9.5pt;
    page-break-inside: avoid;
  }
  tr { page-break-inside: avoid; }
  th {
    text-align: left;
    font-family: Helvetica, Arial, sans-serif;
    font-size: 8pt;
    font-weight: 700;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: #2871ad;
    border-bottom: 1.5px solid #2871ad;
    padding: 4pt 8pt 4pt 0;
  }
  td { border-bottom: 1px solid #dce4f0; padding: 5pt 8pt 5pt 0; vertical-align: top; }
  td.src { font-weight: 700; white-space: nowrap; }
  td.url { word-break: break-all; font-size: 8.5pt; }
  a { color: #2871ad; text-decoration: none; }
  .no-sources { color: #4c5878; font-style: italic; }
  footer {
    margin-top: 22pt;
    padding-top: 8pt;
    border-top: 1px solid #dce4f0;
    font-size: 8.5pt;
    color: #4c5878;
  }
</style>
</head>
<body>
  <header class="letterhead">
    <div class="brand">TaxLens<small>Grounded Tax Research Memo</small></div>
    <div class="date">${esc(date)}</div>
  </header>
  <hr class="rule">
  <p class="re"><strong>RE:</strong> ${esc(question)}</p>
  ${verdictBadgeHtml(verdict)}
  <section class="answer">
${toParagraphHtml(answer)}
  </section>
  <h2>Sources</h2>
  ${sourcesTableHtml(citations)}
  <footer>Prepared with TaxLens. Grounded in cited sources as of the dates shown. Not tax advice.</footer>
</body>
</html>`;
}

/** Load the memo into a hidden iframe and trigger the browser print dialog. */
function printMemo(html: string): void {
  const iframe = document.createElement("iframe");
  iframe.title = "TaxLens memo (print)";
  iframe.setAttribute("aria-hidden", "true");
  iframe.tabIndex = -1;
  Object.assign(iframe.style, {
    position: "fixed",
    right: "0",
    bottom: "0",
    width: "0",
    height: "0",
    border: "0",
    visibility: "hidden",
  });
  document.body.appendChild(iframe);

  const doc = iframe.contentDocument;
  const win = iframe.contentWindow;
  if (!doc || !win) {
    iframe.remove();
    return;
  }
  doc.open();
  doc.write(html);
  doc.close();

  // Remove the iframe once the print dialog closes; fall back to a timed
  // cleanup because some engines never fire afterprint on Save-as-PDF.
  const cleanup = () => window.setTimeout(() => iframe.remove(), 0);
  win.addEventListener("afterprint", cleanup, { once: true });
  window.setTimeout(() => {
    if (document.body.contains(iframe)) iframe.remove();
  }, 120_000);

  // Small delay lets the freshly written document finish layout first.
  window.setTimeout(() => {
    win.focus();
    win.print();
  }, 50);
}

/**
 * Small token-styled "Export memo" button. Opens the print-optimized memo in a
 * hidden iframe and calls print() — Save-as-PDF gives a client-ready PDF.
 */
export default function MemoExportButton(props: MemoExportButtonProps) {
  const { className = "" } = props;
  return (
    <button
      type="button"
      onClick={() => printMemo(buildMemoHtml(props))}
      className={[
        "inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-app bg-surface px-3 py-1.5",
        "text-sm font-semibold text-app transition-all duration-200",
        "hover:border-primary/60 hover:text-primary-2",
        "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary-2",
        className,
      ].join(" ")}
    >
      <FileDown size={15} strokeWidth={2.25} aria-hidden="true" />
      Export memo
    </button>
  );
}
