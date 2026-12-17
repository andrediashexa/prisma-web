/** `commit at` and `system reboot at` (Prisma 0.159.0, prismarouting #666, #117). */
import { translate, type Vars } from "./i18n.ts"

/** A translator, `t` of the interface's language (#122); English by default. */
type T = (text: string, vars?: Vars) => string
const en: T = (text, vars) => translate("en", text, vars)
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
export function momentProblem(at: string, t: T = en): string | null {
  const w = at.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const say = () => t("Say when, as {examples}", { examples: MOMENT_EXAMPLES })
  if (w.length === 0) return say()
  if (w[0] === "in") {
    return w.length === 3 && /^\d+$/.test(w[1]) && ["minute", "minutes", "hour", "hours"].includes(w[2])
      ? null
      : t("As in 30 minutes or in 2 hours")
  }
  if (w.length === 1) return HHMM.test(w[0]) ? null : t("{word} is not a time: say it as 04:00", { word: at.trim() })
  if (w.length === 2) {
    if (!HHMM.test(w[1])) return t("{word} is not a time: say it as 04:00", { word: w[1] })
    if (DAYS.includes(w[0]) || /^\d{4}-\d{2}-\d{2}$/.test(w[0])) return null
    return t("{word} is not a day: a weekday, today, tomorrow or 2026-12-20", { word: w[0] })
  }
  return say()
}

/** How long until a moment: "in 17 h 5 min", "in 3 days 4 h", "in 12 min", "now". */
export function untilLabel(when: string, now: number = Date.now(), t: T = en): string {
  const min = Math.round((new Date(when).getTime() - now) / 60_000)
  if (min <= 0) return t("now")
  if (min < 60) return t("in {m} min", { m: min })
  const h = Math.floor(min / 60)
  if (h < 24) return min % 60 ? t("in {h} h {m} min", { h, m: min % 60 }) : t("in {h} h", { h })
  const d = Math.floor(h / 24)
  if (h % 24) return d > 1 ? t("in {d} days {h} h", { d, h: h % 24 }) : t("in 1 day {h} h", { h: h % 24 })
  return d > 1 ? t("in {d} days", { d }) : t("in 1 day")
}

/** The moment as the user reads it, in their time zone (or the one given). */
export function momentLabel(when: string, timeZone?: string): string {
  return new Date(when).toLocaleString("en-GB", { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone })
}

/** One line for a pending action: what, when, how long until it, who asked. */
export function pendingLine(kind: "commit" | "reboot", a: ScheduledAction, now: number = Date.now(), timeZone?: string, t: T = en): string {
  if (!a.scheduled || !a.when) return kind === "commit" ? t("No change is scheduled.") : t("No reboot is scheduled.")
  const vars = { when: momentLabel(a.when, timeZone), until: untilLabel(a.when, now, t), by: a.by }
  if (kind === "commit") return a.by ? t("The staged change is applied {when} ({until}), asked by {by}.", vars) : t("The staged change is applied {when} ({until}).", vars)
  return a.by ? t("The router reboots {when} ({until}), asked by {by}.", vars) : t("The router reboots {when} ({until}).", vars)
}

/** Whether anything waits. */
export const anyPending = (s: Schedule | undefined | null) => !!(s?.commit?.scheduled || s?.reboot?.scheduled)
