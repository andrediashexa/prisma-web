/**
 * A chart's window (#176): the last so many minutes, or a range picked by hand. Relative imports
 * only, so the unit tests load it.
 */

export type TimeRange = { kind: "last"; minutes: number } | { kind: "between"; from: string; to: string }

const H = 60
const D = 24 * H

/** The windows offered, the shortest first. Up to 24 hours they read the 5-second memory. */
export const PRESETS: { minutes: number; label: string }[] = [
  { minutes: 15, label: "15 min" },
  { minutes: H, label: "1 h" },
  { minutes: 6 * H, label: "6 h" },
  { minutes: D, label: "24 h" },
  { minutes: 7 * D, label: "7 d" },
  { minutes: 30 * D, label: "30 d" },
  { minutes: 90 * D, label: "90 d" },
  { minutes: 365 * D, label: "1 y" },
]

/** The query a chart's route takes: `minutes=N`, or `from=…&to=…`. */
export function rangeQuery(r: TimeRange): string {
  return r.kind === "last" ? `minutes=${r.minutes}` : `from=${encodeURIComponent(r.from)}&to=${encodeURIComponent(r.to)}`
}

/** The window's length in milliseconds. */
export function spanMs(r: TimeRange): number {
  return r.kind === "last" ? r.minutes * 60_000 : Math.max(0, Date.parse(r.to) - Date.parse(r.from))
}

/** How often a chart reads again: live windows every 5 s up to a day, every minute beyond; a range by hand not at all. */
export function refreshFor(r: TimeRange): number {
  if (r.kind === "between") return 0
  return r.minutes <= D ? 5_000 : 60_000
}

/** The axis' labels: the time up to a day, the day and time up to a week, the day beyond. */
export function tickOptions(ms: number): Intl.DateTimeFormatOptions {
  if (ms <= D * 60_000) return { hour: "2-digit", minute: "2-digit" }
  if (ms <= 7 * D * 60_000) return { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }
  return { day: "2-digit", month: "2-digit" }
}

const pad = (n: number) => String(n).padStart(2, "0")

/** A Date as an `<input type="datetime-local">` value, in the browser's time zone. */
export function toLocalInput(d: Date): string {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/**
 * A range typed by hand, from two `datetime-local` values: the range, or why it cannot be. The end
 * is at most now; the start no further back than `maxDays`.
 */
export function customRange(from: string, to: string, now: Date, maxDays = 400): TimeRange | { error: string } {
  const f = new Date(from)
  const t = new Date(to)
  if (!from || !to || Number.isNaN(f.getTime()) || Number.isNaN(t.getTime())) return { error: "Type a start and an end" }
  const end = t.getTime() > now.getTime() ? now : t
  if (f.getTime() >= end.getTime()) return { error: "The start must be before the end" }
  if (now.getTime() - f.getTime() > maxDays * D * 60_000) return { error: "The history goes back {n} days" }
  return { kind: "between", from: f.toISOString(), to: end.toISOString() }
}

/** The Select's value for a window: the preset's minutes, or "custom". */
export function selectValue(r: TimeRange): string {
  return r.kind === "last" && PRESETS.some((p) => p.minutes === r.minutes) ? String(r.minutes) : "custom"
}
