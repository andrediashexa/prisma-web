/**
 * A router's latency as the Routers page and the fleet widget show it (#120): its ping, the ICMP
 * round trip from prisma-web to the router's address, and nothing else. The API's round trip and
 * the status read go in the title, so a slow API or a slow GetSystem is not read as a slow link
 * (#112). Pure, so the unit tests load it: relative imports only.
 */

export interface LatencyFigures {
  latency_ms: number | null
  api_round_trip_ms?: number | null
  status_read_ms?: number | null
  slowest_call?: string | null
}

/** A ping as `ping` prints it, three significant figures: "0.045 ms", "1.23 ms", "12.5 ms", "143 ms". */
export function formatPing(ms: number): string {
  const digits = ms < 1 ? 3 : ms < 10 ? 2 : ms < 100 ? 1 : 0
  return `${ms.toFixed(digits)} ms`
}

/** The badge's text: the ping, or "no ping" when the router did not answer ICMP. */
export function latencyLabel(s: LatencyFigures): string {
  return s.latency_ms == null ? "no ping" : formatPing(s.latency_ms)
}

/** The badge's title: "Ping 12.5 ms. The API answers in 28 ms; the status read took 642 ms; GetSystem answered last." */
export function latencyTitle(s: LatencyFigures): string | undefined {
  const parts = [
    s.latency_ms == null ? "No ping: the router did not answer ICMP within a second." : `Ping ${formatPing(s.latency_ms)}.`,
  ]
  if (s.api_round_trip_ms != null) {
    parts.push(
      `The API answers in ${s.api_round_trip_ms} ms${s.status_read_ms != null ? `; the status read took ${s.status_read_ms} ms${s.slowest_call ? `; ${s.slowest_call} answered last` : ""}` : ""}.`,
    )
  }
  return parts.join(" ")
}
