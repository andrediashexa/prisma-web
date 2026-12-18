/** `show system load` through the API (Prisma 0.158.11, prismarouting #671, #116). */
import { translate, type Vars } from "./i18n.ts"

/** A translator, `t` of the interface's language (#122); English by default. */
type T = (text: string, vars?: Vars) => string
const en: T = (text, vars) => translate("en", text, vars)
export interface WorkerWindow {
  worker: number
  pps_in: number
  vectors_per_call: number
  loops_per_second: number
  busy_ratio: number
}

export interface CardLoss {
  name: string
  rx_miss_window: number
  rx_miss_total: number
  rx_no_buf_window: number
  rx_no_buf_total: number
  tx_error_window: number
  tx_error_total: number
}

export interface SystemLoad {
  window_seconds: number
  workers: WorkerWindow[]
  busiest_worker: number
  busiest_busy_ratio: number
  busiest_pps_in: number
  headroom_known: boolean
  headroom_floor_pps: number
  cards: CardLoss[]
  buffers_total: number
  buffers_used: number
  text: string
}

/** Packets a second, short: "1.94 Mpps", "870 kpps", "512 pps". */
export function formatPps(pps: number): string {
  if (pps >= 1e6) return `${Number((pps / 1e6).toPrecision(3))} Mpps`
  if (pps >= 1e3) return `${Number((pps / 1e3).toPrecision(3))} kpps`
  return `${Math.round(pps)} pps`
}

/**
 * What one worker carries, as Prisma measured it inside its first production VM (0.160.3, #697):
 * 130 to 190 thousand packets a second at 1,500 bytes, more with smaller packets. A reference to
 * plan with, not a promise: other hardware carries more or less (#135).
 */
export const WORKER_REFERENCE_PPS = { low: 130_000, high: 190_000 } as const

export type LoadTone = "ok" | "watch" | "near"

/**
 * What a worker carries, to compare the busiest one with: Prisma's reference, unless the router's
 * own floor (`headroom_floor_pps`, what the busiest worker carries at least) is already above it -
 * then the box has proved it carries more, and its own figure is the scale (#135).
 */
export function workerCapacity(l: SystemLoad): { low: number; high: number; fromRouter: boolean } {
  const floor = l.headroom_known ? l.headroom_floor_pps : 0
  if (floor > WORKER_REFERENCE_PPS.low) return { low: floor, high: Math.max(floor, WORKER_REFERENCE_PPS.high), fromRouter: true }
  return { low: WORKER_REFERENCE_PPS.low, high: WORKER_REFERENCE_PPS.high, fromRouter: false }
}

export interface LoadVerdict {
  /** The busiest worker's share of what a worker carries, at the capacity's high and low ends. */
  usedLow: number
  usedHigh: number
  /** Plenty of room under 50%, near the limit from 70% (Prisma's proposed warning), else watch. */
  tone: LoadTone
  /** Every worker's packets a second, summed. */
  totalPps: number
  /** Cards that lost packets before the dataplane saw them: a limit before the workers'. */
  losing: CardLoss[]
  capacity: { low: number; high: number; fromRouter: boolean }
}

/** How loaded the box is, in plain terms (#135). */
export function loadVerdict(l: SystemLoad): LoadVerdict {
  const capacity = workerCapacity(l)
  const usedHigh = l.busiest_pps_in / capacity.low
  const usedLow = l.busiest_pps_in / capacity.high
  const losing = losingCards(l)
  let tone: LoadTone = usedHigh >= 0.7 ? "near" : usedHigh >= 0.5 ? "watch" : "ok"
  if (tone === "ok" && losing.length > 0) tone = "watch"
  return { usedLow, usedHigh, tone, totalPps: l.workers.reduce((n, w) => n + w.pps_in, 0), losing, capacity }
}

/**
 * How many times today's traffic fits before the busiest worker fills up, at the capacity's
 * pessimistic end; null with no traffic to compare (#135).
 */
export function fitsTimes(l: SystemLoad): number | null {
  return l.busiest_pps_in > 0 ? workerCapacity(l).low / l.busiest_pps_in : null
}

/** Packets a second in words, in the interface's language: "35.6 thousand packets/s". */
export function ppsWords(pps: number, t: T = en, locale = "en"): string {
  const n = (v: number) => new Intl.NumberFormat(locale, { maximumSignificantDigits: 3 }).format(v)
  if (pps >= 1e6) return t("{n} million packets/s", { n: n(pps / 1e6) })
  if (pps >= 1e3) return t("{n} thousand packets/s", { n: n(pps / 1e3) })
  return t("{n} packets/s", { n: n(pps) })
}

/** A share as a whole percentage range: "19–27%", or "27%" when both ends round alike. */
export function shareRange(low: number, high: number): string {
  const a = Math.round(low * 100)
  const b = Math.round(high * 100)
  if (a >= 100) return "100%+"
  return a === b ? `${b}%` : `${a}–${Math.min(b, 100)}%${b > 100 ? "+" : ""}`
}

/** What the verdict means, in a sentence that does not repeat it (#135). */
export function verdictLabel(l: SystemLoad, v: LoadVerdict, t: T = en): string {
  if (v.losing.length > 0 && v.usedHigh < 0.5) return t("The workers have room, but a card is dropping packets before the router sees them.")
  if (v.tone === "near") return t("Worker {worker} is close to full. When it fills, the router drops packets, even with the other workers idle.", { worker: l.busiest_worker })
  if (v.tone === "watch") return t("Worker {worker} is past half of what it carries: plan before the traffic grows much more.", { worker: l.busiest_worker })
  return t("Worker {worker}, the busiest, sets the limit, and it is far from full.", { worker: l.busiest_worker })
}

/**
 * The box's own figure (`headroom_floor_pps`): the busiest worker's packets a second over its busy
 * ratio, a FLOOR on what a worker carries in all - not what it carries more. Prisma found it 12 to
 * 30 times low with little traffic, since a packet costs far more at one a call (#135).
 */
export function floorLabel(l: SystemLoad, t: T = en, locale = "en"): string {
  if (!l.headroom_known) return t("The router's own estimate needs over 5% busy; there is too little traffic now.")
  return t("The router's own estimate: a worker carries at least {pps}. It is pessimistic with little traffic, when each packet costs more.", { pps: ppsWords(l.headroom_floor_pps, t, locale) })
}

/** The cards that lost packets before the dataplane saw them, in the window. */
export const losingCards = (l: SystemLoad) => l.cards.filter((c) => c.rx_miss_window + c.rx_no_buf_window + c.tx_error_window > 0)
