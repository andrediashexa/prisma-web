/** The subscribers using the most CGNAT ports (#128): `show cgnat top`, as the router ranks them. */
export interface TopSubscriber {
  subscriber: string
  pool: string
  ports_used: number
  ports_total: number
  percent_full: number
  blocks: number
  refusals: number
  /** Ports in use by TCP and by UDP, each out of ports_total (Prisma 0.162.13, #172); 0 before. */
  ports_tcp?: number
  ports_udp?: number
}

export interface TopReport {
  subscribers: TopSubscriber[]
  holding_blocks: number
  text: string
}

export type Fill = "ok" | "high" | "full"

/** How full a subscriber's blocks are: full at 100%, high from 90%. */
export function fillOf(s: Pick<TopSubscriber, "ports_used" | "ports_total">): { pct: number; tone: Fill } {
  const pct = s.ports_total > 0 ? Math.min(100, (s.ports_used * 100) / s.ports_total) : 0
  return { pct, tone: pct >= 100 ? "full" : pct >= 90 ? "high" : "ok" }
}

/** The ranking as the router gives it (most ports in use first), with each row's place. */
export function ranked(r: TopReport | undefined): (TopSubscriber & { place: number })[] {
  return [...(r?.subscribers ?? [])]
    .sort((a, b) => b.ports_used - a.ports_used || b.refusals - a.refusals)
    .map((s, i) => ({ ...s, place: i + 1 }))
}

/** Subscribers among the ranked ones refused a connection for want of a port. */
export const refused = (rows: TopSubscriber[]) => rows.filter((s) => s.refusals > 0).length

/**
 * TCP and UDP apart (Prisma 0.162.13, #172): each has every port of a block, and ports_used is the
 * fuller one's. Null on a box before 0.162.13, which reports neither.
 */
export function protocolsOf(s: Pick<TopSubscriber, "ports_tcp" | "ports_udp">): { tcp: number; udp: number } | null {
  const tcp = s.ports_tcp ?? 0
  const udp = s.ports_udp ?? 0
  return tcp + udp > 0 ? { tcp, udp } : null
}

/** Whether the box says TCP and UDP apart for any of these subscribers. */
export const splitsProtocols = (rows: Pick<TopSubscriber, "ports_tcp" | "ports_udp">[]) => rows.some((s) => protocolsOf(s) !== null)
