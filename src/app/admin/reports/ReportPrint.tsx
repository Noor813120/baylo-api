import type { ReactNode } from "react"
import type { ReportSummary, SeriesPoint } from "@/lib/admin-reports"

/**
 * The exported PDF of the platform report.
 *
 * ── WHY A SEPARATE DOCUMENT FOR PAPER ─────────────────────────
 *
 * The first print stylesheet squeezed the screen report onto A4: a 1280px
 * dashboard of interactive charts re-flowed into ~700px. It never looked right.
 * Hub names wrapped onto five lines in a 92px label column, column charts
 * printed a row of zeros for every empty month, and empty charts still took a
 * whole card each. So the PDF is now its own document, drawn for A4 from the
 * same ReportSummary the screen uses: display:none on screen, and in print the
 * only thing on the page (see the @media print block in page.tsx).
 *
 * Everything here is static markup and inline SVG. Nothing animates, nothing
 * depends on JavaScript having run before the print snapshot is taken, and
 * every bar is a percentage of its own track, so nothing can overflow the sheet.
 *
 * ── THE LOOK ─────────────────────────────
 *
 * It borrows from the mobile app's onboarding, not from a template: the yellow
 * tag label, the highlighter stroke under one word, the dashed ticket outline of
 * the app's buttons, small four-point sparkles and leaf-shaped section numbers.
 * Flat colour on white, so it also prints cleanly in greyscale.
 *
 * ── EMPTY DATA ─────────────────────────────
 *
 * Every chart is always drawn. With no data it shows a faint placeholder and
 * "No data recorded yet", so a new or quiet platform still gets the full set
 * of diagrams and a reader can see which ones are empty.
 */

const GREEN = "#2f7d52"
const YELLOW = "#e9b23a"
const PALETTE = [GREEN, YELLOW, "#8cc9a5", "#e0894f", "#c9c1a6", "#5b8f9e"]
const BAR_ROWS = 8

// ── Small helpers ────────────────────────────────────────────────────────────

const sum = (points: SeriesPoint[]) => points.reduce((total, p) => total + p.value, 0)
const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 100) : 0)
const n = (value: number) => value.toLocaleString("en-US")

/** "Gaisano Grand Mall Mactan — Lapu-Lapu City" -> name and a smaller city line. */
function splitHub(label: string): { name: string; sub?: string } {
  const at = label.lastIndexOf(" — ")
  return at > 0 ? { name: label.slice(0, at), sub: label.slice(at + 3) } : { name: label }
}

interface Row {
  key: string
  name: string
  sub?: string
  value: number
}

const rowsOf = (points: SeriesPoint[], split = false): Row[] =>
  points.map((p) => ({ key: p.key ?? p.label, value: p.value, ...(split ? splitHub(p.label) : { name: p.label }) }))

// ── Building blocks ──────────────────────────────────────────────────────────

function Section({ n: num, title, note, children }: { n: number; title: string; note: string; children: ReactNode }) {
  return (
    <section className="rpd-section">
      <div className="rpd-sh">
        <span className="rpd-leaf">{num}</span>
        <h2>{title}</h2>
        <p>{note}</p>
      </div>
      {children}
    </section>
  )
}

function Card({ title, caption, children }: { title: string; caption?: string; children: ReactNode }) {
  return (
    <div className="rpd-card">
      <div className="rpd-ct">{title}</div>
      {caption ? <div className="rpd-cap">{caption}</div> : null}
      {children}
    </div>
  )
}

type Tone = "warn" | "good" | "muted" | undefined

function Tiles({ items }: { items: { label: string; value: string | number; hint: string; tone?: Tone }[] }) {
  return (
    <div className="rpd-tiles">
      {items.map((item) => (
        <div key={item.label} className={"rpd-tile" + (item.tone ? " rpd-" + item.tone : "")}>
          <div className="rpd-lbl">{item.label}</div>
          <div className="rpd-val">{typeof item.value === "number" ? n(item.value) : item.value}</div>
          <div className="rpd-hint">{item.hint}</div>
        </div>
      ))}
    </div>
  )
}

function Grid({ cols, children }: { cols: 2 | 3; children: ReactNode }) {
  return <div className={"rpd-g" + cols}>{children}</div>
}

/** Ranked horizontal bars: name (and a sub line), bar, count, share. */
function BarList({ title, caption, rows, head, unit = "Count" }: { title: string; caption: string; rows: Row[]; head: string; unit?: string }) {
  const total = rows.reduce((t, r) => t + r.value, 0)
  const max = rows.reduce((m, r) => Math.max(m, r.value), 0)
  const shown = rows.slice(0, BAR_ROWS)
  const hidden = rows.length - shown.length
  return (
    <Card title={title} caption={caption}>
      <div className="rpd-hbh">
        <span>{head}</span>
        <span />
        <span>{unit}</span>
        <span>Share</span>
      </div>
      {total === 0 ? (
        <>
          {[0, 1, 2].map((i) => (
            <div key={i} className="rpd-hb">
              <div className="rpd-nm rpd-ph">—</div>
              <div className="rpd-trk-empty" />
              <div className="rpd-v rpd-ph">0</div>
              <div />
            </div>
          ))}
          <div className="rpd-ph rpd-empty-note">No data recorded yet.</div>
        </>
      ) : (
        <>
          {shown.map((row, i) => (
            <div key={row.key} className="rpd-hb">
              <div className="rpd-nm">
                {row.name}
                {row.sub ? <i>{row.sub}</i> : null}
              </div>
              <div className="rpd-tr">
                <b style={{ width: (row.value > 0 ? Math.max(2, (row.value / max) * 100) : 0) + "%", background: i === 0 ? YELLOW : GREEN }} />
              </div>
              <div className="rpd-v">{n(row.value)}</div>
              <div className="rpd-pc">{pct(row.value, total)}%</div>
            </div>
          ))}
          {hidden > 0 ? <div className="rpd-ph rpd-empty-note">and {hidden} more with a smaller count.</div> : null}
        </>
      )}
    </Card>
  )
}

/** A ring split by category, total in the middle, legend beside it. */
function Donut({ title, caption, rows, fallback }: { title: string; caption: string; rows: Row[]; fallback: string[] }) {
  const live = rows.filter((r) => r.value > 0)
  const total = live.reduce((t, r) => t + r.value, 0)
  const size = 96
  const stroke = 15
  const r = (size - stroke) / 2
  const c = 2 * Math.PI * r
  const gap = live.length > 1 ? 1.2 : 0
  // Where each segment starts along the ring: the running total before it.
  const starts = live.map((_, i) => live.slice(0, i).reduce((a, row) => a + (row.value / total) * c, 0))
  const legend: { key: string; name: string; value: number; color: string }[] =
    total > 0 ? live.map((row, i) => ({ key: row.key, name: row.name, value: row.value, color: PALETTE[i % PALETTE.length] })) : fallback.map((name) => ({ key: name, name, value: 0, color: "#ece5cf" }))

  return (
    <Card title={title} caption={caption}>
      <div className="rpd-dn">
        <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
          <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={total > 0 ? "#f5f0e1" : "#f0eadb"} strokeWidth={stroke} strokeDasharray={total > 0 ? undefined : "4 3"} />
          {live.map((row, i) => {
            const dash = Math.max(0.1, (row.value / total) * c - gap)
            return (
              <circle
                key={row.key}
                cx={size / 2}
                cy={size / 2}
                r={r}
                fill="none"
                stroke={PALETTE[i % PALETTE.length]}
                strokeWidth={stroke}
                strokeDasharray={`${dash.toFixed(2)} ${(c - dash).toFixed(2)}`}
                strokeDashoffset={(-starts[i]).toFixed(2)}
                transform={`rotate(-90 ${size / 2} ${size / 2})`}
              />
            )
          })}
          <text x={size / 2} y={size / 2 + (total > 0 ? 2 : 4)} textAnchor="middle" className="rpd-dn-total" fill={total > 0 ? "#17402b" : "#b3ab92"}>
            {n(total)}
          </text>
          {total > 0 ? (
            <text x={size / 2} y={size / 2 + 13} textAnchor="middle" className="rpd-dn-sub">
              total
            </text>
          ) : null}
        </svg>
        <div className="rpd-lg">
          {legend.map((item) => (
            <div key={item.key} className="rpd-lr">
              <span className="rpd-sw" style={{ background: item.color }} />
              <span className={"rpd-nm" + (total > 0 ? "" : " rpd-ph")}>{item.name}</span>
              <span className={"rpd-v" + (total > 0 ? "" : " rpd-ph")}>{n(item.value)}</span>
              <span className="rpd-pc">{total > 0 ? pct(item.value, total) + "%" : ""}</span>
            </div>
          ))}
        </div>
      </div>
    </Card>
  )
}

/** A single proportion as a ring, with "x of y" beside it. */
function Ring({ title, caption, percent, big, label, color = GREEN }: { title: string; caption: string; percent: number | null; big: string; label: string; color?: string }) {
  const size = 84
  const stroke = 12
  const r = (size - stroke) / 2
  const c = 2 * Math.PI * r
  return (
    <Card title={title} caption={caption}>
      <div className="rpd-gauge">
        <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
          <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="#f5f0e1" strokeWidth={stroke} />
          {percent !== null && percent > 0 ? (
            <circle
              cx={size / 2}
              cy={size / 2}
              r={r}
              fill="none"
              stroke={color}
              strokeWidth={stroke}
              strokeLinecap="round"
              strokeDasharray={`${((c * Math.min(100, percent)) / 100).toFixed(2)} ${c.toFixed(2)}`}
              transform={`rotate(-90 ${size / 2} ${size / 2})`}
            />
          ) : null}
          <text x={size / 2} y={size / 2 + 5} textAnchor="middle" className="rpd-ring-txt" fill={percent === null ? "#b3ab92" : "#17402b"}>
            {percent === null ? "—" : percent + "%"}
          </text>
        </svg>
        <div>
          <div className="rpd-big">{big}</div>
          <div className="rpd-lbl2">{label}</div>
        </div>
      </div>
    </Card>
  )
}

/** A few named quantities on one scale. */
function Versus({ title, caption, rows }: { title: string; caption: string; rows: { name: string; value: number; color: string }[] }) {
  const max = rows.reduce((m, r) => Math.max(m, r.value), 0)
  return (
    <Card title={title} caption={caption}>
      {rows.map((row) => (
        <div key={row.name} className="rpd-vs">
          <span>{row.name}</span>
          <span className="rpd-bar2">
            <b style={{ width: (max > 0 ? (row.value / max) * 100 : 0) + "%", background: row.color }} />
          </span>
          <span className="rpd-v">{n(row.value)}</span>
        </div>
      ))}
    </Card>
  )
}

const STAR = "M10 1l2.7 5.6 6.1.9-4.4 4.3 1 6.1L10 15l-5.4 2.9 1-6.1L1.2 7.5l6.1-.9z"

function Stars({ rating, reviews }: { rating: number | null; reviews: number }) {
  return (
    <Card title="Average trade rating" caption="From reviews left after trades.">
      <div className="rpd-big rpd-rating">
        {rating === null ? "—" : rating.toFixed(1)}
        <span> / 5</span>
      </div>
      <div className="rpd-stars">
        {[0, 1, 2, 3, 4].map((i) => {
          const fill = rating === null ? 0 : Math.max(0, Math.min(1, rating - i))
          return (
            <svg key={i} width="18" height="18" viewBox="0 0 20 20" aria-hidden="true">
              <defs>
                <clipPath id={"rpd-star-" + i}>
                  <rect width={20 * fill} height="20" />
                </clipPath>
              </defs>
              <path d={STAR} fill="#f0eadb" />
              <path d={STAR} fill={YELLOW} clipPath={`url(#rpd-star-${i})`} />
            </svg>
          )
        })}
      </div>
      <div className="rpd-lbl2">{n(reviews)} reviews in period</div>
    </Card>
  )
}

/** One series by month as small columns. The busiest month is yellow and labelled. */
function MonthColumns({ title, points }: { title: string; points: SeriesPoint[] }) {
  const W = 200
  const H = 64
  const count = Math.max(1, points.length)
  const slot = W / count
  const bw = Math.min(18, slot * 0.62)
  const max = points.reduce((m, p) => Math.max(m, p.value), 0)
  const total = sum(points)
  const peak = max > 0 ? points.findIndex((p) => p.value === max) : -1
  // One letter per month fits twelve slots; a short window gets the short name.
  const axis = (label: string) => (count > 6 ? label.slice(0, 1) : label.split(" ")[0])
  return (
    <div className="rpd-card rpd-mc">
      <div className="rpd-ct">{title}</div>
      <div className="rpd-mc-top">
        <div className="rpd-mc-tot">
          {n(total)}
          <small>in period</small>
        </div>
        <div className="rpd-mc-pk">{peak >= 0 ? <>busiest <b>{points[peak].label}</b></> : "none yet"}</div>
      </div>
      <svg viewBox={`0 -2 ${W} ${H + 2}`} aria-hidden="true">
        <line x1="0" y1={H} x2={W} y2={H} stroke="#e7dfc6" strokeWidth="1" />
        <line x1="0" y1={H - (H - 12) / 2} x2={W} y2={H - (H - 12) / 2} stroke="#f0eadb" strokeWidth="0.8" strokeDasharray="2 3" />
        {points.map((p, i) => {
          const x = i * slot + (slot - bw) / 2
          if (p.value === 0) return <rect key={p.key ?? p.label} x={x} y={H - 1.5} width={bw} height={1.5} rx={0.75} fill="#e2dac0" />
          const h = Math.max(2.5, (p.value / max) * (H - 12))
          const isPeak = i === peak
          const anchor = i === count - 1 ? "end" : i === 0 ? "start" : "middle"
          const tx = i === count - 1 ? x + bw : i === 0 ? x : x + bw / 2
          return (
            <g key={p.key ?? p.label}>
              <rect x={x} y={H - h} width={bw} height={h} rx={2} fill={isPeak ? YELLOW : GREEN} />
              {isPeak ? (
                <text x={tx} y={H - h - 3} textAnchor={anchor} className="rpd-mc-val">
                  {n(p.value)}
                </text>
              ) : null}
            </g>
          )
        })}
      </svg>
      <div className="rpd-mc-ax">
        {points.map((p) => (
          <span key={p.key ?? p.label}>{axis(p.label)}</span>
        ))}
      </div>
    </div>
  )
}

function Sparkle({ className }: { className: string }) {
  return (
    <svg className={"rpd-spark " + className} viewBox="0 0 20 20" aria-hidden="true">
      <path d="M10 0c1 6 4 9 10 10-6 1-9 4-10 10-1-6-4-9-10-10 6-1 9-4 10-10z" />
    </svg>
  )
}

// ── The document ─────────────────────────────────────────────────────────────

export function ReportPrintDocument({
  summary,
  rangeLabel,
  generatedLabel,
}: {
  summary: ReportSummary
  rangeLabel: string
  generatedLabel: string
}) {
  const t = summary.totals
  const win = summary.windowLabel
  const lowerWin = win.toLowerCase()

  const statusValue = (...keys: string[]) => summary.reportsByStatus.filter((p) => keys.includes(p.key ?? "")).reduce((a, p) => a + p.value, 0)
  const openReports = statusValue("OPEN", "REVIEWING")
  const notAvailable = Math.max(0, t.listings - t.listingsAvailable - t.listingsHidden)

  const resolution = summary.resolutionRate
  const medianLabel =
    summary.medianResolutionHours === null ? "—" : summary.medianResolutionHours < 1 ? "<1h" : Math.round(summary.medianResolutionHours) + "h"

  const actors = [...summary.actionsByActor].sort((a, b) => b.count - a.count)
  const actorRows: Row[] = actors.slice(0, 5).map((a) => ({ key: a.id, name: a.name, value: a.count }))
  const otherActors = actors.slice(5).reduce((s, a) => s + a.count, 0)
  if (otherActors > 0) actorRows.push({ key: "others", name: "Other admins", value: otherActors })

  return (
    <div className="report-print-doc rpd" style={{ display: "none" }}>
      <div className="rpd-cover">
        <Sparkle className="rpd-s1" />
        <Sparkle className="rpd-s2" />
        <Sparkle className="rpd-s3" />
        {/* eslint-disable-next-line @next/next/no-img-element -- a plain img prints reliably; next/image lazy-loads and can miss the print snapshot */}
        <img src="/report-logo.png" alt="Baylo" className="rpd-logo" />
        <div>
          <span className="rpd-tag">Admin platform report</span>
        </div>
        <h1>
          Platform <span className="rpd-hl">report</span>
        </h1>
        <div className="rpd-ticket">
          <div>
            <b>Period</b>
            {win}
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

      <Section n={1} title="Community" note="Accounts, listings and trades on the platform">
        <Tiles
          items={[
            { label: "Live accounts", value: t.users, hint: t.admins + " admin / staff" },
            { label: "New accounts", value: t.newUsersInWindow, hint: "registered in " + lowerWin },
            { label: "Suspended now", value: t.suspended, hint: t.deleted + " deleted accounts", tone: t.suspended > 0 ? "warn" : undefined },
            { label: "Listings", value: t.listings, hint: n(t.listingsAvailable) + " currently available" },
            { label: "Hidden listings", value: t.listingsHidden, hint: "moderator takedowns, all time", tone: t.listingsHidden > 0 ? "warn" : undefined },
            { label: "Trades completed", value: t.tradesInWindow, hint: n(t.tradesCompleted) + " all time" },
          ]}
        />
        <Grid cols={2}>
          <Donut
            title="Accounts"
            caption="Everyone who has signed up."
            rows={[
              { key: "active", name: "Active", value: Math.max(0, t.users - t.suspended) },
              { key: "suspended", name: "Suspended", value: t.suspended },
              { key: "deleted", name: "Deleted", value: t.deleted },
            ]}
            fallback={["Active", "Suspended", "Deleted"]}
          />
          <Donut
            title="Listings"
            caption="Where every listing stands now."
            rows={[
              { key: "available", name: "Available", value: t.listingsAvailable },
              { key: "other", name: "Traded or closed", value: notAvailable },
              { key: "hidden", name: "Hidden", value: t.listingsHidden },
            ]}
            fallback={["Available", "Traded or closed", "Hidden"]}
          />
        </Grid>
      </Section>

      <Section n={2} title="Safety and moderation" note="Reports, ID checks and appeals">
        <Tiles
          items={[
            { label: "Reports filed", value: t.reportsInWindow, hint: "in " + lowerWin },
            { label: "Reports resolved", value: t.reportsResolvedInWindow, hint: "in " + lowerWin },
            { label: "Resolution rate", value: resolution === null ? "—" : resolution + "%", hint: "resolved against filed", tone: resolution === null ? "muted" : resolution >= 80 ? "good" : "warn" },
            { label: "Median time to resolve", value: medianLabel, hint: "half are faster than this", tone: summary.medianResolutionHours === null ? "muted" : undefined },
            { label: "ID checks waiting", value: t.idPending, hint: "queue now · " + t.idDecidedInWindow + " decided", tone: t.idPending > 0 ? "warn" : undefined },
            { label: "Appeals open", value: t.appealsOpen, hint: t.appealsDecidedInWindow + " decided in period", tone: t.appealsOpen > 0 ? "warn" : undefined },
          ]}
        />
        <Grid cols={2}>
          <Ring
            title="Resolution rate"
            caption="Reports resolved against reports filed, same period."
            percent={resolution}
            big={n(t.reportsResolvedInWindow) + " of " + n(t.reportsInWindow)}
            label="reports resolved"
          />
          <Versus
            title="Queues right now"
            caption="What is waiting on an admin today."
            rows={[
              { name: "Open reports", value: openReports, color: "#e0894f" },
              { name: "ID checks", value: t.idPending, color: YELLOW },
              { name: "Appeals", value: t.appealsOpen, color: GREEN },
            ]}
          />
        </Grid>
      </Section>

      <Section n={3} title="Trend" note={"Month by month, " + rangeLabel}>
        <Grid cols={3}>
          <MonthColumns title="New accounts" points={summary.usersByMonth} />
          <MonthColumns title="Reports filed" points={summary.reportsByMonth} />
          <MonthColumns title="Leaves moved" points={summary.leavesByMonth} />
        </Grid>
        <BarList title="Task completions" caption="Rewarded user actions completed in the period." rows={rowsOf(summary.tasksCompleted)} head="Task" />
      </Section>

      <Section n={4} title="Safe-Zone meetups" note="Where traders arrange to meet">
        <Tiles
          items={[
            { label: "Active hubs", value: t.hubsActive, hint: t.hubsInactive + " inactive" },
            { label: "Meetups arranged", value: sum(summary.hubByType), hint: "all time" },
            { label: "Meetups confirmed", value: sum(summary.hubClaims), hint: "all time" },
          ]}
        />
        <Grid cols={2}>
          <BarList title="Meetups confirmed, by hub" caption="Where the parties said they met." rows={rowsOf(summary.hubClaims, true)} head="Hub" />
          <Donut title="Meetups arranged, by hub type" caption="What kind of place people choose." rows={rowsOf(summary.hubByType)} fallback={["Mall", "Barangay hall", "Police station"]} />
        </Grid>
      </Section>

      <Section n={5} title="Hub ranking and location" note="The most chosen hubs and the busiest cities">
        <Grid cols={2}>
          <BarList
            title="Most chosen hubs"
            caption="Ranked by arranged meetups, all time."
            rows={summary.topHubs.map((row) => {
              const hub = splitHub(String(row.cells[0]))
              return { key: row.key, name: hub.name, sub: [hub.sub, row.cells[1], row.cells[2]].filter(Boolean).join(" · "), value: Number(row.cells[3]) || 0 }
            })}
            head="Hub"
            unit="Meetups"
          />
          <BarList
            title="Cities by meetup activity"
            caption="Where the next hub probably belongs."
            rows={summary.topCities.map((row) => ({ key: row.key, name: String(row.cells[0]), value: Number(row.cells[1]) || 0 }))}
            head="City"
            unit="Meetups"
          />
        </Grid>
      </Section>

      <Section n={6} title="Listings" note="What the marketplace holds">
        <Tiles
          items={[
            { label: "Posted in period", value: t.listingsInWindow, hint: lowerWin },
            { label: "All listings", value: t.listings, hint: "all time" },
            { label: "Available now", value: t.listingsAvailable, hint: "open for offers" },
          ]}
        />
        <Grid cols={2}>
          <BarList title="Listings by category" caption="All time." rows={rowsOf(summary.listingsByCategory)} head="Category" />
          <Donut title="Listings by condition" caption="All time." rows={rowsOf(summary.listingsByCondition)} fallback={["New", "Like new", "Good", "Fair"]} />
        </Grid>
        <Grid cols={2}>
          <BarList title="Reports by reason" caption="Reports filed in the period." rows={rowsOf(summary.reportsByCategory)} head="Reason" />
          <Donut title="Reports by status" caption="All time: how much of the queue is still live." rows={rowsOf(summary.reportsByStatus)} fallback={["Open", "Actioned", "Dismissed"]} />
        </Grid>
      </Section>

      <Section n={7} title="Trust and quality" note="Ratings, ID approvals and appeals">
        <Grid cols={3}>
          <Stars rating={summary.averageRating} reviews={summary.reviewsInWindow} />
          <Ring
            title="ID approval rate"
            caption="Approved against all ID decisions in the period."
            percent={t.idDecidedInWindow > 0 ? pct(t.idApprovedInWindow, t.idDecidedInWindow) : null}
            big={n(t.idApprovedInWindow) + " of " + n(t.idDecidedInWindow)}
            label="IDs approved"
          />
          <Ring
            title="Appeals overturned"
            caption="Overturned against appeals decided in the period."
            percent={t.appealsDecidedInWindow > 0 ? pct(t.appealsOverturnedInWindow, t.appealsDecidedInWindow) : null}
            big={n(t.appealsOverturnedInWindow) + " of " + n(t.appealsDecidedInWindow)}
            label="decisions reversed"
            color="#e0894f"
          />
        </Grid>
      </Section>

      <Section n={8} title="Staff activity" note="The work the admin console did in the period">
        <Grid cols={2}>
          <BarList title="Admin actions" caption="Every audit row written in the period, by kind." rows={rowsOf(summary.actionsByKind)} head="Action" />
          <Donut title="Share of work by admin" caption="Read it as workload, not as a ranking of anyone." rows={actorRows} fallback={["No admin actions"]} />
        </Grid>
      </Section>

      <p className="rpd-note">
        Read-only report. Open queues and all-time totals do not move with the period; everything else does. Figures are live as of {generatedLabel}.
      </p>
    </div>
  )
}

/**
 * Print CSS for the document above. Appended after the page's own print rules,
 * which hide the console chrome; these hide the screen report and show this one.
 */
export function reportPrintCss(footerLabel: string): string {
  // A CSS string literal: escape backslashes and quotes from the period label.
  const footer = '"' + footerLabel.replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"'
  return `
@page { size: A4 portrait; margin: 15mm 14mm 17mm;
  @bottom-left { content: ${footer}; font-family: 'Plus Jakarta Sans', sans-serif; font-size: 7.5pt; font-weight: 600; color: #8a8471; }
  @bottom-right { content: "page " counter(page) " / " counter(pages); font-family: 'Plus Jakarta Sans', sans-serif; font-size: 7.5pt; font-weight: 700; color: ${GREEN}; } }
@media print {
  .report-shell > :not(.report-print-doc) { display: none !important; }
  .report-shell { display: block !important; gap: 0 !important; }
  .report-print-doc { display: block !important; }
  .rpd, .rpd * { box-sizing: border-box; }
  .rpd { font-family: var(--adm-font-sans), 'Plus Jakarta Sans', sans-serif; color: #1d2a22 !important; font-size: 9pt; line-height: 1.3; }
  .rpd div, .rpd section, .rpd span, .rpd p { background: transparent; color: inherit; }
  .rpd h1, .rpd h2, .rpd p { margin: 0; }

  .rpd-cover { position: relative !important; text-align: center; padding-bottom: 12px; }
  .rpd-logo { height: 80px; width: auto; display: inline-block; }
  .rpd-tag { display: inline-block; background: #f6d55c !important; color: #3d3108 !important; font-weight: 700; font-size: 7.5pt; padding: 2px 8px; border-radius: 4px; transform: rotate(-1.5deg); margin-top: 4px; }
  .rpd-cover h1 { font-size: 23pt !important; font-weight: 800 !important; letter-spacing: -0.02em; color: #17402b !important; margin-top: 4px; line-height: 1.25 !important; }
  .rpd-hl { background: linear-gradient(transparent 58%, #f6d55c 58%, #f6d55c 92%, transparent 92%) !important; padding: 0 3px; }
  .rpd-spark { position: absolute !important; width: 14px; height: 14px; fill: #f2b93b; }
  .rpd-s1 { left: 28%; top: 16px; } .rpd-s2 { right: 27%; top: 54px; width: 11px; height: 11px; fill: #8fcfa8; } .rpd-s3 { left: 32%; top: 104px; width: 10px; height: 10px; fill: #f08a6b; }
  .rpd-ticket { display: inline-flex !important; gap: 22px; margin-top: 10px; border: 1.5px solid #e7dfc6; border-radius: 10px; padding: 7px 18px; text-align: left; outline: 1.2px dashed #e7dfc6; outline-offset: -5px; }
  .rpd-ticket div { font-size: 8.5pt; font-weight: 600; color: #17402b !important; }
  .rpd-ticket b { display: block; font-size: 6.5pt; text-transform: uppercase; letter-spacing: .08em; color: #8a8471; font-weight: 700; }

  .rpd-section { margin-top: 12px; break-inside: auto; }
  .rpd-sh { display: grid !important; grid-template-columns: auto 1fr; column-gap: 10px; align-items: center; margin-bottom: 8px; padding-bottom: 6px; border-bottom: 1.5px dashed #d9cfb0; break-after: avoid !important; page-break-after: avoid !important; }
  .rpd-leaf { grid-row: 1 / 3; width: 26px; height: 26px; background: ${GREEN} !important; color: #fff !important; border-radius: 50% 4px 50% 4px; display: grid !important; place-items: center; font-weight: 800; font-size: 10pt; }
  .rpd-sh h2 { font-size: 13pt !important; font-weight: 800 !important; color: #17402b !important; line-height: 1.25 !important; }
  .rpd-sh p { font-size: 7.8pt; color: #7b7562 !important; font-weight: 600; }

  .rpd-tiles { display: grid !important; grid-template-columns: repeat(3, 1fr); gap: 7px; break-inside: avoid; }
  .rpd-tile, .rpd-card { border: 1.5px solid #ece5cf; border-radius: 12px; padding: 8px 11px; break-inside: avoid !important; page-break-inside: avoid !important; background: #fff !important; }
  .rpd-lbl { font-size: 7.6pt; color: #6f6a58 !important; font-weight: 700; }
  .rpd-val { font-size: 17pt; font-weight: 800; color: #17402b !important; letter-spacing: -.01em; line-height: 1.15; }
  .rpd-hint { font-size: 7.2pt; color: #8a8471 !important; }
  .rpd-warn .rpd-val { color: #c0621c !important; } .rpd-good .rpd-val { color: ${GREEN} !important; } .rpd-muted .rpd-val { color: #b9b29a !important; }

  .rpd-g2, .rpd-g3 { display: grid !important; gap: 7px; margin-top: 7px; align-items: stretch; break-inside: avoid; }
  .rpd-g2 { grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); } .rpd-g3 { grid-template-columns: repeat(3, minmax(0, 1fr)); }
  .rpd-section > .rpd-card { margin-top: 7px; }
  .rpd-ct { font-weight: 800; font-size: 9.3pt; color: #17402b !important; }
  .rpd-cap { font-size: 7.3pt; color: #8a8471 !important; margin: 1px 0 5px; line-height: 1.35; }
  .rpd-ph { color: #b3ab92 !important; font-style: italic; }
  .rpd-empty-note { font-size: 7.4pt; margin-top: 3px; }

  .rpd-hbh, .rpd-hb { display: grid !important; grid-template-columns: minmax(0, 40%) 1fr 44px 30px; column-gap: 8px; align-items: center; }
  .rpd-hbh { font-size: 6.4pt; text-transform: uppercase; letter-spacing: .07em; color: #8a8471 !important; font-weight: 800; padding-bottom: 2px; border-bottom: 1.5px solid ${YELLOW}; margin-bottom: 1px; }
  .rpd-hbh span:nth-child(n+3) { text-align: right; }
  .rpd-hb { padding: 3px 0; border-bottom: 1px dashed #f0eadb; }
  .rpd-hb:last-child { border-bottom: 0; }
  .rpd-nm { font-size: 8.2pt; font-weight: 600; line-height: 1.25; overflow-wrap: anywhere; min-width: 0; }
  .rpd-nm i { display: block; font-style: normal; font-size: 6.8pt; color: #8a8471 !important; font-weight: 600; }
  .rpd-tr { position: relative !important; height: 9px; background: #f5f0e1 !important; border-radius: 99px; }
  .rpd-tr b { position: absolute !important; left: 0; top: 0; bottom: 0; border-radius: 99px; }
  .rpd-trk-empty { height: 9px; background: repeating-linear-gradient(90deg, #f5f0e1 0 6px, transparent 6px 9px) !important; border-radius: 99px; }
  .rpd-v { font-size: 8.2pt; font-weight: 800; color: #17402b !important; text-align: right; font-variant-numeric: tabular-nums; }
  .rpd-pc { font-size: 7pt; color: #8a8471 !important; font-weight: 600; text-align: right; }

  .rpd-dn { display: flex !important; align-items: center; gap: 14px; }
  .rpd-dn svg { flex: none; }
  .rpd-dn-total { font-family: inherit; font-weight: 800; font-size: 15px; }
  .rpd-dn-sub { font-family: inherit; font-weight: 600; font-size: 7px; fill: #8a8471; }
  .rpd-lg { flex: 1; min-width: 0; }
  .rpd-lr { display: grid !important; grid-template-columns: 9px minmax(0, 1fr) auto 34px; gap: 6px; align-items: center; font-size: 8.2pt; padding: 2.5px 0; border-bottom: 1px dashed #f0eadb; }
  .rpd-lr:last-child { border-bottom: 0; }
  .rpd-sw { width: 9px; height: 9px; border-radius: 3px; display: block; }
  .rpd-lr .rpd-nm { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }

  .rpd-gauge { display: flex !important; align-items: center; gap: 12px; }
  .rpd-ring-txt { font-family: inherit; font-weight: 800; font-size: 15px; }
  .rpd-big { font-size: 13pt; font-weight: 800; color: #17402b !important; line-height: 1.1; white-space: nowrap; }
  .rpd-rating { font-size: 22pt; } .rpd-rating span { font-size: 9pt; color: #8a8471 !important; }
  .rpd-stars { display: flex !important; gap: 3px; margin: 4px 0 2px; }
  .rpd-lbl2 { font-size: 7.2pt; color: #8a8471 !important; font-weight: 600; margin-top: 2px; }

  .rpd-vs { display: grid !important; grid-template-columns: 84px 1fr 34px; gap: 8px; align-items: center; font-size: 8.2pt; font-weight: 600; padding: 3px 0; }
  .rpd-bar2 { height: 12px; background: #f5f0e1 !important; border-radius: 4px; position: relative !important; display: block; }
  .rpd-bar2 b { position: absolute !important; left: 0; top: 0; bottom: 0; border-radius: 4px; }

  .rpd-mc svg { display: block; width: 100%; height: auto; margin-top: 4px; }
  .rpd-mc-top { display: flex !important; justify-content: space-between; align-items: baseline; }
  .rpd-mc-tot { font-size: 15pt; font-weight: 800; color: #17402b !important; line-height: 1.1; }
  .rpd-mc-tot small { font-size: 6.8pt; color: #8a8471; font-weight: 600; margin-left: 3px; }
  .rpd-mc-pk { font-size: 6.8pt; color: #8a8471 !important; font-weight: 600; text-align: right; }
  .rpd-mc-pk b { color: #3d3108 !important; background: #fbeeb8 !important; border-radius: 3px; padding: 0 3px; }
  .rpd-mc-val { font-family: inherit; font-weight: 800; font-size: 7.5px; fill: #3d3108; }
  .rpd-mc-ax { display: flex !important; justify-content: space-around; font-size: 6.4pt; color: #8a8471 !important; font-weight: 600; margin-top: 2px; }

  .rpd-note { margin-top: 10px !important; font-size: 7.3pt; color: #8a8471 !important; text-align: center; line-height: 1.5; }
}
`
}
