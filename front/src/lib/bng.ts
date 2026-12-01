// The BNG's PPPoE sessions as the pages show them (Prisma 0.155.7, #98).

/** A plan in kbit/s, as an operator says it: "300 Mbit/s", "512 kbit/s"; 0 is no limit. */
export function formatKbit(kbit: number): string {
  if (!kbit) return "no limit"
  if (kbit >= 1_000_000 && kbit % 100_000 === 0) return `${kbit / 1_000_000} Gbit/s`
  if (kbit >= 1000) return `${Number((kbit / 1000).toFixed(1))} Mbit/s`
  return `${kbit} kbit/s`
}

/** "300 Mbit/s down, 150 Mbit/s up", or "no limit" when the session has none either way. */
export function formatPlan(down: number, up: number): string {
  if (!down && !up) return "no limit"
  return `${formatKbit(down)} down, ${formatKbit(up)} up`
}

/** A session id as the box takes it: 16 hexadecimal digits. */
export function sessionIdError(id: string): string | null {
  const v = id.trim()
  if (!v) return null
  return /^[0-9a-fA-F]{16}$/.test(v) ? null : "16 hexadecimal digits"
}

function addressError(a: string): string | null {
  const v = a.trim()
  if (!v) return null
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(v)
  if (v4) return v4.slice(1).every((o) => Number(o) <= 255) ? null : "not an address"
  return /^[0-9a-fA-F:.]+$/.test(v) && v.includes(":") ? null : "an IPv4 or IPv6 address"
}

/** `show pppoe history`'s filters; `when` is an instant (at) or a period (since). */
export interface HistoryFilters {
  user: string
  address: string
  session_id: string
  when: "at" | "since"
  time: string
  last: string
}

export const NO_FILTERS: HistoryFilters = { user: "", address: "", session_id: "", when: "since", time: "", last: "" }

/** What is wrong with the filters, field by field, before the box is asked; the times are the box's to read. */
export function historyErrors(f: HistoryFilters): Partial<Record<keyof HistoryFilters, string>> {
  const e: Partial<Record<keyof HistoryFilters, string>> = {}
  const a = addressError(f.address)
  if (a) e.address = a
  const s = sessionIdError(f.session_id)
  if (s) e.session_id = s
  const l = f.last.trim()
  if (l && !(/^\d+$/.test(l) && Number(l) >= 1 && Number(l) <= 2000)) e.last = "1 to 2000"
  if (f.when === "at" && !f.time.trim()) e.time = "an instant: 30m, 2d or an ISO time"
  return e
}

/** The query string of `/pppoe/history` for the filters, empty ones left out. */
export function historyQuery(f: HistoryFilters): string {
  const q = new URLSearchParams()
  for (const k of ["user", "address", "session_id", "last"] as const) if (f[k].trim()) q.set(k, f[k].trim())
  if (f.time.trim()) q.set(f.when, f.time.trim())
  const s = q.toString()
  return s ? `?${s}` : ""
}

/** The session trail's verdict, in words. */
export const VERDICT_TEXT: Record<string, string> = {
  INTACT: "intact",
  NO_TRAIL: "no trail yet",
  NO_CHAINED_ENTRIES: "nothing chained",
  ALTERED: "an entry was altered",
  REMOVED: "entries were removed",
  UNREADABLE: "a file could not be read",
}
