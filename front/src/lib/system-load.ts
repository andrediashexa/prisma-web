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

/** Which worker is the limit, what it takes in and how busy it is. */
export function limitLabel(l: SystemLoad, t: T = en): string {
  return t("Worker {worker} is the limit: {pps} in at {busy}% busy over {s} s.", { worker: l.busiest_worker, pps: formatPps(l.busiest_pps_in), busy: (l.busiest_busy_ratio * 100).toFixed(1), s: l.window_seconds })
}

/** The headroom, always as a floor: the box carries more, since a packet costs less as the vectors grow. */
export function headroomLabel(l: SystemLoad, t: T = en): string {
  if (!l.headroom_known) return t("Under 5% busy: too little traffic to estimate how much more it carries.")
  return t("At least {pps} more, probably more: a packet costs less as the load grows.", { pps: formatPps(l.headroom_floor_pps) })
}

/** The cards that lost packets before the dataplane saw them, in the window. */
export const losingCards = (l: SystemLoad) => l.cards.filter((c) => c.rx_miss_window + c.rx_no_buf_window + c.tx_error_window > 0)
