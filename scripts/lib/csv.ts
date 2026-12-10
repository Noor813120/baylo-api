// A small CSV reader and writer (10 Dec 2026) for files people open in
// Excel: quoted fields, commas and line breaks inside quotes, a UTF-8 BOM
// written so Excel shows accents, and read past.

const cell = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v)

export function toCsv(header: string[], rows: string[][]): string {
  return "﻿" + [header, ...rows].map((r) => r.map(cell).join(",")).join("\r\n") + "\r\n"
}

/** Rows as objects keyed by the header row. Blank lines are skipped. */
export function parseCsv(text: string): Record<string, string>[] {
  const s = text.replace(/^﻿/, "")
  const out: string[][] = []
  let row: string[] = [], field = "", quoted = false
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (quoted) {
      if (c === '"' && s[i + 1] === '"') { field += '"'; i++ }
      else if (c === '"') quoted = false
      else field += c
    } else if (c === '"') quoted = true
    else if (c === ",") { row.push(field); field = "" }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++
      row.push(field); out.push(row); row = []; field = ""
    } else field += c
  }
  if (field !== "" || row.length > 0) { row.push(field); out.push(row) }
  const [header, ...body] = out.filter((r) => r.some((v) => v.trim() !== ""))
  if (!header) return []
  return body.map((r) => Object.fromEntries(header.map((h, j) => [h.trim(), (r[j] ?? "").trim()])))
}
