import prisma from "@/lib/prisma"

/** The flag that files a report for an admin (owner's choice, 1 Dec 2026). */
export const MEDICINE_REPORT_AT = 3

/**
 * Counts one attempt to list a medicine, and on the third files a REPORT
 * against the account for an admin to review. Not a suspension: the AI and the
 * word list can be wrong, so a person decides (owner's choice, 1 Dec 2026).
 *
 * The report is filed BY the account itself, since there is no system user and
 * filedById is required; the note says it was automatic. openKey "live" keeps
 * it to one open report however many more flags follow.
 */
export async function recordMedicineFlag(userId: string, what: string): Promise<{ flags: number; reported: boolean }> {
  const { medicineFlags: flags } = await prisma.user.update({
    where: { id: userId },
    data: { medicineFlags: { increment: 1 } },
    select: { medicineFlags: true },
  })
  if (flags < MEDICINE_REPORT_AT) return { flags, reported: false }
  try {
    await prisma.moderationCase.create({
      data: {
        type: "REPORT",
        filedById: userId,
        targetType: "USER",
        targetId: userId,
        category: "PROHIBITED_ITEM",
        openKey: "live",
        notes: `Automatic: ${flags} attempts to list a medicine. Latest: "${what.slice(0, 200)}".`,
      },
    })
  } catch (error) {
    // Already an open report for this account: one is enough.
    if (!(error && typeof error === "object" && "code" in error && error.code === "P2002")) throw error
  }
  return { flags, reported: true }
}

/** The pop-up's line for this many flags. */
export function medicineFlagLine(flags: number): string {
  if (flags >= MEDICINE_REPORT_AT) return "Your account has been reported to the Baylo team for review."
  const left = MEDICINE_REPORT_AT - flags
  return `This is flag ${flags} of ${MEDICINE_REPORT_AT}. ${left === 1 ? "One more" : `${left} more`} and your account is reported for review.`
}
