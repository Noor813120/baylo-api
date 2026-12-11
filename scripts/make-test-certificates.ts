// Draws plain SYNTHETIC business certificates for the shop check tests
// (11 Dec 2026): black text on white, every name and number made up, each
// stamped "TEST SPECIMEN - NOT A VALID CERTIFICATE". Not real DTI or SEC
// documents and not made to look like them; they carry only the printed words
// the automatic check reads.

import sharp from "sharp"

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/'/g, "&apos;")
export function renderPage(lines: string[], opts: { blur?: number } = {}): Promise<Buffer> {
  const W = 1500, top = 80, step = 60
  const H = top + lines.length * step + 120
  const text = lines.map((l, i) =>
    `<text x="60" y="${top + i * step}" font-family="DejaVu Sans, Arial, Helvetica, sans-serif" font-size="34" fill="#111">${esc(l)}</text>`).join("")
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">
<rect width="100%" height="100%" fill="#fff"/>${text}
<text x="60" y="${H - 45}" font-family="DejaVu Sans, Arial, Helvetica, sans-serif" font-size="30" font-weight="bold" fill="#b00">TEST SPECIMEN - NOT A VALID CERTIFICATE</text>
</svg>`
  let img = sharp(Buffer.from(svg))
  if (opts.blur) img = img.blur(opts.blur)
  return img.png().toBuffer()
}

export const dti = (o: { business?: string; owner?: string; number?: string; from?: string; to?: string } = {}) => [
  "REPUBLIC OF THE PHILIPPINES",
  "DEPARTMENT OF TRADE AND INDUSTRY",
  "CERTIFICATE OF BUSINESS NAME REGISTRATION",
  "This certifies that",
  o.business ?? "TINDAHAN NI ALING NENA",
  "is a business name registered in this office, issued to",
  o.owner ?? "MARIA SANTOS",
  `Business Name No. ${o.number ?? "4827193"}`,
  `This certificate is valid from ${o.from ?? "MARCH 3, 2024"} to ${o.to ?? "MARCH 3, 2029"}.`,
]
export const sec = (o: { business?: string; number?: string } = {}) => [
  "REPUBLIC OF THE PHILIPPINES",
  "SECURITIES AND EXCHANGE COMMISSION",
  "CERTIFICATE OF INCORPORATION",
  `SEC Registration No. ${o.number ?? "CS202418377"}`,
  "This is to certify that the Articles of Incorporation of",
  o.business ?? "BAYANIHAN TRADING CORPORATION",
  "were registered in this office on JULY 9, 2024.",
]
export const permit = [
  "REPUBLIC OF THE PHILIPPINES",
  "CITY OF TESTVILLE",
  "OFFICE OF THE MAYOR",
  "MAYORS PERMIT / BUSINESS PERMIT",
  "TINDAHAN NI ALING NENA",
  "Permit No. 2026-001234",
]

