/**
 * A router's latency as the Routers page and the fleet widget show it (#112): the round trip, with
 * the status read and its slowest call said apart, so a box's slow GetSystem is not read as a slow
 * link. Pure, so the unit tests load it: relative imports only.
 */

export interface LatencyFigures {
  latency_ms: number | null
  status_read_ms?: number | null
  slowest_call?: string | null
}

/** The badge's title: "Round trip 13 ms. The status read took 642 ms; GetSystem answered last." */
export function latencyTitle(s: LatencyFigures): string | undefined {
  if (s.latency_ms == null) return undefined
  const trip = `Round trip ${s.latency_ms} ms.`
  if (s.status_read_ms == null) return trip
  return `${trip} The status read took ${s.status_read_ms} ms${s.slowest_call ? `; ${s.slowest_call} answered last` : ""}.`
}
