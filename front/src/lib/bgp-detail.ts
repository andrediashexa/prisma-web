/** Everything about one BGP session (#118): `GET /api/routers/{id}/bgp/neighbor?peer=X`. */
import { translate, type Vars } from "./i18n.ts"
import type { BgpNeighbor } from "./types"

/** A translator, `t` of the interface's language (#122); English by default. */
type T = (text: string, vars?: Vars) => string
const en: T = (text, vars) => translate("en", text, vars)

export interface Named {
  name: string
  value: string
}

export interface BgpFamily {
  name: string
  accepted: number | null
  sent: number | null
  lines: string[]
}

export interface BgpDetail {
  peer: string
  remote_as: number | null
  local_as: number | null
  link: string
  description: string
  bgp_version: number | null
  remote_router_id: string
  local_router_id: string
  state: string
  state_for: string
  last_read: string
  last_write: string
  hold_time: number | null
  keepalive: number | null
  configured_hold_time: number | null
  configured_keepalive: number | null
  capabilities: Named[]
  graceful_restart: Named[]
  messages: { kind: string; sent: number; received: number }[]
  prefix_statistics: Named[]
  families: BgpFamily[]
  connections_established: number | null
  connections_dropped: number | null
  last_reset: string
  local_host: string
  local_port: number | null
  foreign_host: string
  foreign_port: number | null
  nexthop: string
  nexthop_global: string
  nexthop_local: string
  connection: string
  connect_retry_seconds: number | null
  round_trip_ms: number | null
}

export interface BgpSession {
  peer: string
  summary: BgpNeighbor | null
  detail: BgpDetail
  detail_error: string | null
  text: string
  config: { block: string; line: string }[]
}

const hostPort = (h: string, p: number | null) => (h ? (p ? `${h.includes(":") ? `[${h}]` : h}:${p}` : h) : "")

/** The facts of a session as label and value, in reading order, leaving out what the router did not say. */
export function sessionFacts(d: BgpDetail, t: T = en): [string, string][] {
  const facts: [string, string | null | undefined][] = [
    [t("State"), d.state ? `${d.state}${d.state_for ? `, ${d.state_for}` : ""}` : ""],
    [t("Remote AS"), d.remote_as != null ? `AS${d.remote_as}${d.link ? ` (${d.link})` : ""}` : ""],
    [t("Local AS"), d.local_as != null ? `AS${d.local_as}` : ""],
    [t("Remote router ID"), d.remote_router_id],
    [t("Local router ID"), d.local_router_id],
    [t("Hold time / keepalive"), d.hold_time != null ? `${d.hold_time} s / ${d.keepalive ?? "?"} s` : ""],
    [t("Configured"),
      d.configured_hold_time != null && (d.configured_hold_time !== d.hold_time || d.configured_keepalive !== d.keepalive)
        ? `${d.configured_hold_time} s / ${d.configured_keepalive ?? "?"} s`
        : "",
    ],
    [t("Last read / write"), d.last_read ? t("{read} / {write} ago", { read: d.last_read, write: d.last_write || "?" }) : ""],
    [t("Local end"), hostPort(d.local_host, d.local_port)],
    [t("Remote end"), hostPort(d.foreign_host, d.foreign_port)],
    [t("Next hop"), [d.nexthop, d.nexthop_global, d.nexthop_local].filter(Boolean).join(" · ")],
    [t("Round trip"), d.round_trip_ms != null ? `${d.round_trip_ms} ms` : ""],
    [t("Connection"), d.connection],
    [t("Connections"),
      d.connections_established != null ? t("{up} established, {down} dropped", { up: d.connections_established, down: d.connections_dropped ?? 0 }) : "",
    ],
    [t("Last reset"), d.last_reset],
    [t("Connect retry"), d.connect_retry_seconds != null ? t("every {s} s", { s: d.connect_retry_seconds }) : ""],
  ]
  return facts.filter((f): f is [string, string] => !!f[1])
}

/** The capabilities both ends agreed on, and the ones only one end has. */
export function capabilitySplit(caps: Named[]): { both: Named[]; partial: Named[] } {
  const both = caps.filter((c) => /advertised and received/.test(c.value))
  return { both, partial: caps.filter((c) => !both.includes(c)) }
}
