/**
 * A router's latency as the Routers page and the fleet widget show it (#120): its ping, the ICMP
 * round trip from prisma-web to the router's address, and nothing else. The API's round trip and
 * the status read go in the title, so a slow API or a slow GetSystem is not read as a slow link
 * (#112). Pure, so the unit tests load it: relative imports only.
 */

import { translate, type Vars } from "./i18n.ts"

/** A translator, `t` of the interface's language (#122); English by default. */
type T = (text: string, vars?: Vars) => string
const en: T = (text, vars) => translate("en", text, vars)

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
export function latencyLabel(s: LatencyFigures, t: T = en): string {
  return s.latency_ms == null ? t("no ping") : formatPing(s.latency_ms)
}

/** The badge's title: "Ping 12.5 ms. The API answers in 28 ms; the status read took 642 ms; GetSystem answered last." */
export function latencyTitle(s: LatencyFigures, t: T = en): string | undefined {
  const parts = [s.latency_ms == null ? t("No ping: the router did not answer ICMP within a second.") : t("Ping {ms}.", { ms: formatPing(s.latency_ms) })]
  if (s.api_round_trip_ms != null) {
    parts.push(
      s.status_read_ms == null
        ? t("The API answers in {api} ms.", { api: s.api_round_trip_ms })
        : s.slowest_call
          ? t("The API answers in {api} ms; the status read took {read} ms; {call} answered last.", { api: s.api_round_trip_ms, read: s.status_read_ms, call: s.slowest_call })
          : t("The API answers in {api} ms; the status read took {read} ms.", { api: s.api_round_trip_ms, read: s.status_read_ms }),
    )
  }
  return parts.join(" ")
}
