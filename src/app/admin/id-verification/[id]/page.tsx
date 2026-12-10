import Link from "next/link"
import { notFound } from "next/navigation"
import prisma from "@/lib/prisma"
import { activeSuspension, suspensionState } from "@/lib/moderation"
import {
  ID_TYPE_EXAMPLE,
  ID_TYPE_LABEL,
  MAX_ID_SUBMISSIONS,
  REJECTION_LABEL,
  REJECTION_REASONS,
  toWireIdType,
  toWireRejectionReason,
} from "@/lib/id-verification"
import { SIGNED_URL_TTL_S, signIdImageUrl } from "@/lib/id-verification-image"
import IdDecisionActions from "./IdDecisionActions"

export const dynamic = "force-dynamic"
export const revalidate = 0

/**
 * One submission, and the decision on it.
 *
 * ── WHAT THE REVIEWER IS GIVEN, AND WHY THAT IS ALL ─────────────────────────
 *
 * The photo, the ID type, the account's name and age, and the submission
 * history. Enough to answer the three questions this review actually is:
 *
 *   1  is this a real government ID of an accepted type?
 *   2  is it readable and unexpired?
 *   3  does the name on it match the name on the account?
 *
 * THE SUBMITTED ID NUMBER IS NOT SHOWN, because it was never stored — only its
 * SHA-256 digest was. The spec asked for both "hashed only, never plaintext"
 * and "the detail shows the submitted number", which cannot both hold, and the
 * retention rule won. The comparison still happens, in the direction that needs
 * no storage: the reviewer types the number they can read on the photo, and the
 * server checks it against the digest. See the long note on decisionSchema in
 * /api/admin/id-verification/[id].
 *
 * ── THE IMAGE URL IS MINTED HERE AND EXPIRES ────────────────────────────────
 *
 * The asset is an `authenticated`-type Cloudinary upload, so its plain URL 404s.
 * signIdImageUrl() produces a signed one good for five minutes, on every page
 * load, and it is never written anywhere. A signed URL stored in a column would
 * be a durable credential to a photograph of somebody's passport.
 */

interface Props {
  params: Promise<{ id: string }>
}

const card: React.CSSProperties = {
  background: "var(--adm-panel)",
  borderRadius: 14,
  border: "1px solid var(--adm-border)",
  padding: 20,
}

const STATUS_COLOR: Record<string, string> = {
  PENDING: "var(--adm-queue)",
  APPROVED: "var(--adm-good)",
  REJECTED: "var(--adm-text-muted)",
}

function Field({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div style={{ display: "flex", gap: 10, fontSize: 13, padding: "5px 0" }}>
      <span style={{ color: "var(--adm-text-muted)", minWidth: 130 }}>{label}</span>
      <span style={{ fontWeight: 600, color: "var(--adm-text)" }}>{value}</span>
    </div>
  )
}

const CHECK_LABEL: Record<string, string> = {
  readable: "Photo readable",
  document: "Document type",
  number: "ID number on card",
  name: "Name on card",
  age: "Age 18+",
  expiry: "Not expired",
  dob: "Birth date matches account",
}
const RESULT_COLOR: Record<string, string> = { pass: "var(--adm-good)", fail: "var(--adm-warn)", unknown: "var(--adm-text-muted)", "n/a": "var(--adm-text-muted)" }

/**
 * What the automatic ID check found (29 Nov 2026). A PENDING row reaches an
 * admin only when the system could not approve it on the user's last attempt
 * or could not run, so this says where it got stuck. Outcomes only: the text
 * read from the card is never stored.
 */
function AutoCheckCard({ decision, confidence, checks, sameIdentity }: { decision: string | null; confidence: number | null; checks: unknown; sameIdentity: { id: string; name: string; email: string }[] }) {
  const c = (checks ?? {}) as { error?: string; reason?: string | null; checks?: Record<string, string> }
  return (
    <div style={card}>
      <p style={{ fontSize: 15, fontWeight: 800, marginBottom: 8 }}>Automatic check</p>
      {sameIdentity.length > 0 && (
        // One person, two IDs (10 Dec 2026): the check approved this card, but
        // another verified account has the same name and birth date.
        <div style={{ fontSize: 13, padding: "8px 10px", marginBottom: 8, borderRadius: 8, border: "1px solid var(--adm-warn)" }}>
          <p style={{ fontWeight: 700, color: "var(--adm-warn)", marginBottom: 4 }}>
            Sent to you: {sameIdentity.length === 1 ? "another account has" : `${sameIdentity.length} other accounts have`} the same name and birth date
          </p>
          <p style={{ color: "var(--adm-text-muted)", marginBottom: 6 }}>
            The card passed every check. Approve if this is a different person (a namesake born the same day); refuse if one person is verifying a second account with a second ID.
          </p>
          {sameIdentity.map((u) => (
            <div key={u.id}>
              <Link href={`/admin/users?q=${encodeURIComponent(u.email)}`} style={{ fontWeight: 600 }}>{u.name}</Link>{" "}
              <span style={{ color: "var(--adm-text-muted)" }}>{u.email}</span>
            </div>
          ))}
        </div>
      )}
      <Field label="System decision" value={`${decision ?? "—"}${confidence !== null ? ` (confidence ${Math.round(confidence * 100)}%)` : ""}`} />
      {c.reason && <Field label="System reason" value={REJECTION_LABEL[toWireRejectionReason(c.reason)]} />}
      {c.error && <Field label="Could not run" value={c.error} />}
      {c.checks &&
        Object.entries(c.checks).map(([k, v]) => (
          <Field key={k} label={CHECK_LABEL[k] ?? k} value={<span style={{ color: RESULT_COLOR[v] ?? "inherit" }}>{v}</span>} />
        ))}
    </div>
  )
}

export default async function IdVerificationDetailPage({ params }: Props) {
  const { id } = await params

  const row = await prisma.idVerification.findUnique({
    where: { id },
    select: {
      id: true,
      idType: true,
      status: true,
      rejectionReason: true,
      submittedAt: true,
      reviewedAt: true,
      attemptCount: true,
      imagePublicId: true,
      imageDeletedAt: true,
      imageDeleteFailedAt: true,
      autoDecision: true,
      autoConfidence: true,
      autoChecks: true,
      autoCheckedAt: true,
      user: {
        select: {
          id: true,
          name: true,
          email: true,
          createdAt: true,
          dateOfBirth: true,
          totalTrades: true,
          suspensions: activeSuspension(),
          idVerifiedGrandfatheredAt: true,
          _count: { select: { items: true } },
        },
      },
      reviewedBy: { select: { name: true } },
    },
  })
  if (!row) notFound()

  // The other accounts the one-person-two-IDs rule matched, read fresh.
  const review = (row.autoChecks as { review?: { otherAccounts?: unknown } } | null)?.review
  const otherIds = Array.isArray(review?.otherAccounts) ? review.otherAccounts.filter((x): x is string => typeof x === "string").slice(0, 5) : []
  const sameIdentity = otherIds.length > 0
    ? await prisma.user.findMany({ where: { id: { in: otherIds } }, select: { id: true, name: true, email: true } })
    : []

  // Their other submissions, so a reviewer can see a pattern — three near-
  // identical rejections in an hour reads very differently from one retry a
  // week later.
  const history = await prisma.idVerification.findMany({
    where: { userId: row.user.id, id: { not: row.id } },
    select: {
      id: true,
      idType: true,
      status: true,
      rejectionReason: true,
      submittedAt: true,
      attemptCount: true,
    },
    orderBy: { submittedAt: "desc" },
  })

  const accountAgeDays = Math.floor((Date.now() - row.user.createdAt.getTime()) / 86_400_000)
  // Signed only while the row is PENDING. A decided row has had its imageUrl
  // nulled and its asset destroyed; if imagePublicId is still set, that is the
  // retry backlog and the file must not be rendered regardless.
  const imageUrl =
    row.status === "PENDING" && row.imagePublicId ? signIdImageUrl(row.imagePublicId) : null

  return (
    <div>
      <Link href="/admin/id-verification" style={{ fontSize: 13, color: "var(--adm-good)" }}>
        ← Back to the queue
      </Link>

      <div style={{ display: "flex", alignItems: "baseline", gap: 12, marginTop: 10 }}>
        <h1 style={{ fontSize: 20, fontWeight: 800, color: "var(--adm-text)" }}>{row.user.name}</h1>
        <span
          style={{
            fontSize: 11,
            fontWeight: 800,
            letterSpacing: ".04em",
            color: STATUS_COLOR[row.status],
          }}
        >
          {row.status}
        </span>
      </div>

      <div
        style={{
          display: "grid",
          gridTemplateColumns: "minmax(320px, 1fr) minmax(340px, 420px)",
          gap: 20,
          marginTop: 16,
          alignItems: "start",
        }}
      >
        {/* ── The photo ── */}
        <div style={card}>
          <p style={{ fontSize: 15, fontWeight: 800, marginBottom: 10 }}>The ID</p>

          {imageUrl ? (
            <>
              {/*
                A plain <img>, not next/image. next/image proxies through the
                Next.js optimiser, which would fetch and CACHE this file on our
                own server — a second copy of a government ID, in a cache
                directory, outliving the destroy that is the whole point of the
                feature. It is loaded directly from Cloudinary, once, with a
                signed URL that expires.
              */}
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={imageUrl}
                alt="Submitted government ID"
                style={{
                  width: "100%",
                  borderRadius: 10,
                  border: "1px solid var(--adm-border-input)",
                  background: "var(--adm-panel-flat)",
                }}
              />
              <p style={{ fontSize: 12, color: "var(--adm-text-muted)", marginTop: 8 }}>
                This link expires in {Math.round(SIGNED_URL_TTL_S / 60)} minutes. Reload the page
                for a fresh one. Do not save or forward it.
              </p>
            </>
          ) : (
            <p style={{ fontSize: 13, color: "var(--adm-text-muted)" }}>
              {row.status === "PENDING"
                ? "No image on this submission."
                : row.imageDeletedAt
                  ? `Destroyed on decision, ${row.imageDeletedAt.toLocaleString()}.`
                  : row.imagePublicId
                    ? "Decided, but Cloudinary would not delete the file yet. It is retried on every queue page load."
                    : "Destroyed on decision."}
            </p>
          )}
        </div>

        {/* ── Facts and actions ── */}
        <div style={{ display: "flex", flexDirection: "column", gap: 20 }}>
          <div style={card}>
            <p style={{ fontSize: 15, fontWeight: 800, marginBottom: 8 }}>Submission</p>
            <Field label="ID type" value={ID_TYPE_LABEL[toWireIdType(row.idType)]} />
            <Field
              label="ID number"
              value={
                <span style={{ color: "var(--adm-text-muted)", fontWeight: 500 }}>
                  not stored — read it off the photo
                </span>
              }
            />
            <Field
              label="Attempt"
              value={`${row.attemptCount} of ${MAX_ID_SUBMISSIONS}`}
            />
            <Field label="Submitted" value={row.submittedAt.toLocaleString()} />
            {row.reviewedAt && (
              <Field
                label="Decided"
                value={`${row.reviewedAt.toLocaleString()} by ${row.reviewedBy?.name ?? (row.autoDecision ? "the automatic check" : "—")}`}
              />
            )}
            {row.rejectionReason && (
              <Field
                label="Reason"
                value={REJECTION_LABEL[toWireRejectionReason(row.rejectionReason)]}
              />
            )}
          </div>

          {row.autoCheckedAt && <AutoCheckCard decision={row.autoDecision} confidence={row.autoConfidence} checks={row.autoChecks} sameIdentity={sameIdentity} />}

          <div style={card}>
            <p style={{ fontSize: 15, fontWeight: 800, marginBottom: 8 }}>The account</p>
            <Field label="Name on account" value={row.user.name} />
            <Field label="Email" value={row.user.email} />
            <Field
              label="Account age"
              value={`${accountAgeDays} day${accountAgeDays === 1 ? "" : "s"}`}
            />
            <Field
              label="Date of birth"
              value={row.user.dateOfBirth ? row.user.dateOfBirth.toISOString().slice(0, 10) : "—"}
            />
            <Field label="Listings" value={row.user._count.items} />
            <Field label="Completed trades" value={row.user.totalTrades} />
            {suspensionState(row.user).since && (
              <Field
                label="Suspended"
                value={<span style={{ color: "var(--adm-warn)" }}>yes — since {suspensionState(row.user).since!.toLocaleDateString()}</span>}
              />
            )}
            {row.user.idVerifiedGrandfatheredAt && (
              <Field
                label="Grandfathered"
                value={`yes, ${row.user.idVerifiedGrandfatheredAt.toLocaleDateString()} — already past the gate`}
              />
            )}
          </div>

          {row.status === "PENDING" && (
            <IdDecisionActions
              submissionId={row.id}
              accountName={row.user.name}
              numberExample={ID_TYPE_EXAMPLE[toWireIdType(row.idType)]}
              // Read here, where importing the library is free, and handed
              // across the boundary as data. See the note in the component.
              reasons={REJECTION_REASONS.map((r) => ({ value: r, label: REJECTION_LABEL[r] }))}
            />
          )}
        </div>
      </div>

      {history.length > 0 && (
        <div style={{ ...card, marginTop: 20 }}>
          <p style={{ fontSize: 15, fontWeight: 800, marginBottom: 4 }}>
            Their other submissions
          </p>
          <p style={{ fontSize: 12, color: "var(--adm-text-muted)", marginBottom: 10 }}>
            Three near-identical rejections in an hour reads very differently from one retry a
            week later.
          </p>
          {history.map((h) => (
            <div key={h.id} style={{ display: "flex", gap: 12, fontSize: 13, padding: "6px 0" }}>
              <span style={{ color: STATUS_COLOR[h.status], fontWeight: 700, minWidth: 74 }}>
                {h.status}
              </span>
              <span style={{ minWidth: 60, color: "var(--adm-text-muted)" }}>#{h.attemptCount}</span>
              <span style={{ minWidth: 160 }}>{ID_TYPE_LABEL[toWireIdType(h.idType)]}</span>
              <span style={{ color: "var(--adm-text-muted)" }}>{h.submittedAt.toLocaleDateString()}</span>
              {h.rejectionReason && (
                <span style={{ color: "var(--adm-text-muted)" }}>
                  {REJECTION_LABEL[toWireRejectionReason(h.rejectionReason)]}
                </span>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
