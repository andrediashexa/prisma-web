/** `commit at` and `system reboot at` (Prisma 0.159.0, prismarouting #666, #117). */
export interface ScheduledAction {
  scheduled: boolean
  when: string | null
  by: string
}

export interface Schedule {
  commit: ScheduledAction | null
  reboot: ScheduledAction | null
  text: string
}

export const MOMENT_EXAMPLES = "04:00, tomorrow 03:00, saturday 04:00, 2026-12-20 04:00 or in 2 hours"

const DAYS = ["today", "tomorrow", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"]
const HHMM = /^([01]?\d|2[0-3]):[0-5]\d$/

/**
 * What is wrong with a moment before it reaches the router, which judges the rest (a moment that
 * has passed, more than 30 days ahead): null when it reads as one of the router's forms.
 */
export function momentProblem(at: string): string | null {
  const w = at.trim().toLowerCase().split(/\s+/).filter(Boolean)
  if (w.length === 0) return "Say when, as " + MOMENT_EXAMPLES
  if (w[0] === "in") {
    return w.length === 3 && /^\d+$/.test(w[1]) && ["minute", "minutes", "hour", "hours"].includes(w[2])
      ? null
      : "As in 30 minutes or in 2 hours"
  }
  if (w.length === 1) return HHMM.test(w[0]) ? null : `${at.trim()} is not a time: say it as 04:00`
  if (w.length === 2) {
    if (!HHMM.test(w[1])) return `${w[1]} is not a time: say it as 04:00`
    if (DAYS.includes(w[0]) || /^\d{4}-\d{2}-\d{2}$/.test(w[0])) return null
    return `${w[0]} is not a day: a weekday, today, tomorrow or 2026-12-20`
  }
  return "Say when, as " + MOMENT_EXAMPLES
}

/** How long until a moment: "in 17 h 5 min", "in 3 days 4 h", "in 12 min", "now". */
export function untilLabel(when: string, now: number = Date.now()): string {
  const min = Math.round((new Date(when).getTime() - now) / 60_000)
  if (min <= 0) return "now"
  if (min < 60) return `in ${min} min`
  const h = Math.floor(min / 60)
  if (h < 24) return min % 60 ? `in ${h} h ${min % 60} min` : `in ${h} h`
  const d = Math.floor(h / 24)
  return h % 24 ? `in ${d} day${d > 1 ? "s" : ""} ${h % 24} h` : `in ${d} day${d > 1 ? "s" : ""}`
}

/** The moment as the user reads it, in their time zone (or the one given). */
export function momentLabel(when: string, timeZone?: string): string {
  return new Date(when).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone })
}

/** One line for a pending action: what, when, how long until it, who asked. */
export function pendingLine(kind: "commit" | "reboot", a: ScheduledAction, now: number = Date.now(), timeZone?: string): string {
  if (!a.scheduled || !a.when) return kind === "commit" ? "No change is scheduled." : "No reboot is scheduled."
  const what = kind === "commit" ? "The staged change is applied" : "The router reboots"
  return `${what} ${momentLabel(a.when, timeZone)} (${untilLabel(a.when, now)})${a.by ? `, asked by ${a.by}` : ""}.`
}

/** Whether anything waits. */
export const anyPending = (s: Schedule | undefined | null) => !!(s?.commit?.scheduled || s?.reboot?.scheduled)
