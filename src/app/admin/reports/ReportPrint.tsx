/**
 * The pieces of the report that exist for the exported PDF.
 *
 * ── WHY A SEPARATE COVER ─────────────────────
 *
 * On screen the report opens with the console's own masthead and the period
 * controls, and both are meaningless on paper. The printed copy gets a cover
 * instead: the Baylo logo, the title and a "ticket" naming the period, the range
 * and when it was generated, so a PDF that is forwarded on its own still says
 * which window it covers. The cover is display:none on screen and is switched on
 * by the @media print block in page.tsx.
 *
 * ── THE LOOK ─────────────────────────────
 *
 * It borrows from the mobile app's onboarding, not from a template: the yellow
 * tag label, the highlighter stroke under one word, the dashed ticket outline of
 * the app's buttons, small four-point sparkles, and leaf-shaped section numbers.
 * Everything is flat colour on white so it prints cleanly in greyscale too.
 */

const SPARKLE = "M10 0c1 6 4 9 10 10-6 1-9 4-10 10-1-6-4-9-10-10 6-1 9-4 10-10z"

function Sparkle({ className }: { className: string }) {
  return (
    <svg className={"report-sparkle " + className} viewBox="0 0 20 20" aria-hidden="true">
      <path d={SPARKLE} />
    </svg>
  )
}

export function ReportPrintCover({
  periodLabel,
  rangeLabel,
  generatedLabel,
}: {
  periodLabel: string
  rangeLabel: string
  generatedLabel: string
}) {
  return (
    <div className="report-cover" style={{ display: "none" }}>
      <Sparkle className="report-sparkle-1" />
      <Sparkle className="report-sparkle-2" />
      <Sparkle className="report-sparkle-3" />
      {/* eslint-disable-next-line @next/next/no-img-element -- a plain img prints reliably; next/image lazy-loads and can miss the print snapshot */}
      <img src="/report-logo.png" alt="Baylo" className="report-cover-logo" />
      <div>
        <span className="report-tag">Admin platform report</span>
      </div>
      <h1 className="report-cover-title">
        Platform <span className="report-hl">report</span>
      </h1>
      <div className="report-ticket">
        <div>
          <b>Period</b>
          {periodLabel}
        </div>
        <div>
          <b>Range</b>
          {rangeLabel}
        </div>
        <div>
          <b>Generated</b>
          {generatedLabel}
        </div>
      </div>
    </div>
  )
}

/**
 * A section heading. On screen it is the same 22px heading as before; in print
 * it gains a leaf-shaped number, a one-line description and a dashed rule.
 */
export function SectionHeading({ n, title, note }: { n: number; title: string; note: string }) {
  return (
    <div className="report-sh" style={{ marginBottom: 14, breakAfter: "avoid", pageBreakAfter: "avoid" }}>
      <span className="report-sh-num" style={{ display: "none" }} aria-hidden="true">
        {n}
      </span>
      <h2
        style={{
          fontSize: 22,
          fontWeight: 700,
          lineHeight: 1.25,
          overflow: "visible",
          color: "var(--adm-text)",
        }}
      >
        {title}
      </h2>
      <p className="report-sh-note" style={{ display: "none" }}>
        {note}
      </p>
    </div>
  )
}

/**
 * The print rules for the look above. Appended inside the page's @media print
 * block, after the layout rules, so these only decide colour and decoration.
 *
 * The charts are recoloured by overriding the console's --adm-* variables for
 * the printed page, not by touching the chart components: BarChart, ColumnChart,
 * TrendChart and DonutChart already draw from those variables, so one palette
 * swap restyles all of them the same way and the screen stays as it is.
 */
export function reportPrintLookCss(footerLabel: string): string[] {
  // A CSS string literal: escape backslashes and quotes from the period label.
  const footer = '"' + footerLabel.replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"'
  return [
    "@page { size: A4 portrait; margin: 15mm 14mm 17mm;",
    "  @bottom-left { content: " + footer + "; font-family: 'Plus Jakarta Sans', sans-serif; font-size: 7.5pt; font-weight: 600; color: #8a8471; }",
    "  @bottom-right { content: 'page ' counter(page) ' / ' counter(pages); font-family: 'Plus Jakarta Sans', sans-serif; font-size: 7.5pt; font-weight: 700; color: #2f7d52; } }",
    "@media print {",
    // Palette for paper. Same names the charts already read.
    "  .admin-root, .admin-root[data-theme] {",
    "    --adm-text: #17402b; --adm-text-secondary: #4a5a4f; --adm-text-muted: #8a8471;",
    "    --adm-accent: #2f7d52; --adm-accent-2: #e9b23a; --adm-good: #4f9a6c; --adm-warn: #c0621c;",
    "    --adm-queue: #e0894f; --adm-info: #9fd0b2; --adm-neutral: #b9b29a;",
    "    --adm-track: #f3eedd; --adm-divider: #efe9d6; --adm-border: #ece5cf; --adm-panel: #fff;",
    "  }",
    "  .report-shell { font-family: var(--adm-font-sans) !important; color: #17402b !important; }",
    // The screen masthead and controls give way to the cover.
    "  .report-head { display: none !important; }",
    "  .report-cover { display: block !important; position: relative !important; text-align: center; padding: 0 0 14px; margin-bottom: 4px; }",
    "  .report-cover-logo { height: 84px; width: auto; display: inline-block; }",
    "  .report-tag { display: inline-block; background: #f6d55c !important; color: #3d3108 !important; font-weight: 700; font-size: 9px; padding: 2px 8px; border-radius: 4px; margin-top: 4px; transform: rotate(-1.5deg); }",
    "  .report-cover-title { font-size: 30px !important; font-weight: 800 !important; letter-spacing: -0.02em; color: #17402b !important; margin-top: 6px !important; }",
    "  .report-hl { background: linear-gradient(transparent 58%, #f6d55c 58%, #f6d55c 92%, transparent 92%) !important; padding: 0 3px; }",
    "  .report-ticket { display: inline-flex !important; gap: 22px; margin-top: 10px; background: #fff !important; border: 1.5px solid #e7dfc6; border-radius: 10px; padding: 7px 18px; text-align: left; outline: 1.2px dashed #e7dfc6; outline-offset: -5px; }",
    "  .report-ticket > div { font-size: 11px; font-weight: 600; color: #17402b !important; background: transparent !important; }",
    "  .report-ticket b { display: block; font-size: 8px; text-transform: uppercase; letter-spacing: .08em; color: #8a8471; font-weight: 700; }",
    "  .report-sparkle { position: absolute !important; width: 14px; height: 14px; fill: #f2b93b; }",
    "  .report-sparkle-1 { left: 27%; top: 18px; }",
    "  .report-sparkle-2 { right: 26%; top: 58px; width: 11px; height: 11px; fill: #8fcfa8; }",
    "  .report-sparkle-3 { left: 31%; top: 104px; width: 10px; height: 10px; fill: #f08a6b; }",
    // Section headings: leaf number, title, one-line note, dashed rule.
    "  .report-shell > section { margin-top: 14px !important; }",
    "  .report-sh { display: grid !important; grid-template-columns: auto 1fr; column-gap: 10px; align-items: center; margin-bottom: 9px !important; padding-bottom: 7px; border-bottom: 1.5px dashed #d9cfb0; break-after: avoid !important; page-break-after: avoid !important; }",
    "  .report-sh-num { display: grid !important; place-items: center; grid-row: 1 / 3; width: 28px; height: 28px; background: #2f7d52 !important; color: #fff !important; border-radius: 50% 4px 50% 4px; font-weight: 800; font-size: 13px; }",
    "  .report-sh h2 { font-size: 17px !important; font-weight: 800 !important; letter-spacing: -0.01em; color: #17402b !important; margin: 0 !important; }",
    "  .report-sh-note { display: block !important; font-size: 9.5px !important; font-weight: 600; color: #7b7562 !important; margin: 0 !important; }",
    // Cards: white, warm hairline border, rounder corners.
    "  .report-grid > * { border: 1.5px solid #ece5cf !important; border-radius: 14px !important; background: #fff !important; padding: 9px 11px !important; }",
    "  .report-grid h2 { color: #17402b !important; font-weight: 800 !important; }",
    "  .report-tile > div:first-child { color: #6f6a58 !important; text-transform: none !important; letter-spacing: 0 !important; font-size: 10px !important; font-weight: 700 !important; }",
    "  .report-tile-value { font-weight: 800 !important; }",
    // The leader in a ranked bar list is the yellow one, as in the app.
    "  .report-grid section:not(.report-column-chart) > div > div:first-child [role='img'] > span { background: #e9b23a !important; }",
    "  .report-grid [role='img'] > span, .report-column-plot [role='img'] > span { border-radius: 99px !important; }",
    "  .report-column-plot [role='img'] > span { border-radius: 6px 6px 2px 2px !important; }",
    // Tables: a yellow tag for the header row, dashed row rules.
    "  .report-grid th { background: #fbeeb8 !important; color: #3d3108 !important; font-weight: 800 !important; }",
    "  .report-grid th:first-child { border-radius: 6px 0 0 6px; } .report-grid th:last-child { border-radius: 0 6px 6px 0; }",
    "  .report-grid tr { border-top: 0 !important; } .report-grid td { border-bottom: 1.2px dashed #ece5cf !important; color: #17402b !important; }",
    "  .report-footnote { text-align: center; font-size: 9px !important; color: #8a8471 !important; margin-top: 10px !important; }",
    "}",
  ]
}
