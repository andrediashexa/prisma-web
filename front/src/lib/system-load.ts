/** `show system load` through the API (Prisma 0.158.11, prismarouting #671, #116). */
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
export function limitLabel(l: SystemLoad): string {
  return `Worker ${l.busiest_worker} is the limit: ${formatPps(l.busiest_pps_in)} in at ${(l.busiest_busy_ratio * 100).toFixed(1)}% busy over ${l.window_seconds} s.`
}

/** The headroom, always as a floor: the box carries more, since a packet costs less as the vectors grow. */
export function headroomLabel(l: SystemLoad): string {
  if (!l.headroom_known) return "Under 5% busy: too little traffic to estimate how much more it carries."
  return `At least ${formatPps(l.headroom_floor_pps)} more, probably more: a packet costs less as the load grows.`
}

/** The cards that lost packets before the dataplane saw them, in the window. */
export const losingCards = (l: SystemLoad) => l.cards.filter((c) => c.rx_miss_window + c.rx_no_buf_window + c.tx_error_window > 0)
