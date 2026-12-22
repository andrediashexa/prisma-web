/**
 * Traffic by content (#141): the shares the donut draws. Relative imports only, so the unit tests
 * load it.
 */

export interface TrafficRow {
  /** null for "other": the traffic in no content. */
  content_id: string | null
  key: string | null
  name: string | null
  color: string | null
  shared: boolean | null
  bytes_in: number
  bytes_out: number
}

export interface RouterCounting {
  loaded_at: number
  sets: number
  prefixes: number
  last_read: string | null
  error: string | null
  /** Pushes failed in a row, and when the next is tried (#145). */
  failures: number
  retry_at: string | null
}

export interface TrafficShare {
  window: "1h" | "24h" | "7d"
  enabled?: boolean
  counting?: RouterCounting | null
  routers: number
  rows: TrafficRow[]
}

export type Direction = "in" | "out"

export interface Slice {
  id: string
  name: string
  color: string
  shared: boolean
  bytes: number
  /** 0 to 1, of all the traffic. */
  share: number
  other: boolean
}

export const OTHER_COLOR = "#71717a"
const REST_COLOR = "#a1a1aa"

/**
 * The slices, the largest first: the contents over `min` of the traffic each, the smaller ones
 * as one "smaller contents" slice, and "other" (in no content) last.
 */
export function slices(rows: TrafficRow[], dir: Direction, min = 0.01, restName = "Smaller contents", otherName = "Other"): { slices: Slice[]; total: number; identified: number } {
  const bytes = (r: TrafficRow) => (dir === "in" ? r.bytes_in : r.bytes_out)
  const total = rows.reduce((n, r) => n + bytes(r), 0)
  const other = rows.filter((r) => r.content_id === null).reduce((n, r) => n + bytes(r), 0)
  const identified = total - other
  const named = rows
    .filter((r) => r.content_id !== null && bytes(r) > 0)
    .map((r) => ({ id: r.content_id!, name: r.name ?? "?", color: r.color ?? REST_COLOR, shared: !!r.shared, bytes: bytes(r), share: total ? bytes(r) / total : 0, other: false }))
    .sort((a, b) => b.bytes - a.bytes)
  const big = named.filter((s) => s.share >= min)
  const small = named.filter((s) => s.share < min)
  const out: Slice[] = [...big]
  if (small.length) {
    const b = small.reduce((n, s) => n + s.bytes, 0)
    out.push({ id: "rest", name: restName, color: REST_COLOR, shared: false, bytes: b, share: total ? b / total : 0, other: false })
  }
  if (other > 0) out.push({ id: "other", name: otherName, color: OTHER_COLOR, shared: false, bytes: other, share: total ? other / total : 0, other: true })
  return { slices: out, total, identified }
}

/** Bytes in decimal units, as traffic is read: "15.2 GB". */
export function trafficBytes(n: number, locale = "en"): string {
  const units = ["B", "kB", "MB", "GB", "TB", "PB"]
  let i = 0
  let v = n
  while (v >= 1000 && i < units.length - 1) {
    v /= 1000
    i++
  }
  return `${new Intl.NumberFormat(locale, { maximumFractionDigits: v >= 100 || i === 0 ? 0 : 1 }).format(v)} ${units[i]}`
}
