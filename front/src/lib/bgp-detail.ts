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

/** FRR's durations as seconds: "21:26:21", "00:00:02", "1d02h03m", "3w2d04h", "never" → null. */
export function frrSeconds(s: string | null | undefined): number | null {
  const v = (s ?? "").trim()
  if (!v || v === "never") return null
  const hms = v.match(/^(\d+):(\d{2}):(\d{2})$/)
  if (hms) return Number(hms[1]) * 3600 + Number(hms[2]) * 60 + Number(hms[3])
  const parts = [...v.matchAll(/(\d+)([wdhms])/g)]
  if (!parts.length || parts.map((p) => p[0]).join("") !== v) return null
  const unit: Record<string, number> = { w: 604800, d: 86400, h: 3600, m: 60, s: 1 }
  return parts.reduce((n, p) => n + Number(p[1]) * unit[p[2]], 0)
}

/** A duration as a person reads it: "45 s", "12 min", "21 h 26 min", "3 d 4 h". */
export function humanDuration(seconds: number | null, t: T = en): string {
  if (seconds == null) return "—"
  const s = Math.max(0, Math.round(seconds))
  if (s < 60) return t("{n} s", { n: s })
  const m = Math.floor(s / 60)
  if (m < 60) return t("{n} min", { n: m })
  const h = Math.floor(m / 60)
  if (h < 24) return m % 60 ? t("{h} h {m} min", { h, m: m % 60 }) : t("{h} h", { h })
  const d = Math.floor(h / 24)
  return h % 24 ? t("{d} d {h} h", { d, h: h % 24 }) : t("{d} d", { d })
}

/** The state line's "up for 21:26:21" or "down for 00:05:00": up or down, and for how long. */
export function stateFor(stateFor: string): { up: boolean | null; seconds: number | null } {
  const m = stateFor.match(/^(up|down) for (.+)$/)
  return m ? { up: m[1] === "up", seconds: frrSeconds(m[2]) } : { up: null, seconds: null }
}

/** FRR's "21:27:55,  No path to specified Neighbor (n/a)": how long ago, and why. */
export function lastReset(s: string): { ago: number | null; reason: string } {
  const [when, ...rest] = s.split(",")
  const ago = frrSeconds(when)
  if (ago == null) return { ago: null, reason: s.trim() }
  return { ago, reason: rest.join(",").replace(/\s*\(n\/a\)\s*$/, "").trim() }
}

export type CapabilityState = "both" | "advertised" | "received" | "none"

/** Who offered a capability: both ends, only this box, only the peer, or neither. */
export function capabilityState(value: string): CapabilityState {
  const v = value.toLowerCase()
  if (v.includes("advertised and received")) return "both"
  const adv = /\badvertised\b/.test(v) && !/not advertised/.test(v)
  const rcv = /\breceived\b/.test(v) && !/not received/.test(v)
  return adv && rcv ? "both" : adv ? "advertised" : rcv ? "received" : "none"
}

/** The capabilities grouped by who offered them, each group in FRR's order. */
export function capabilityGroups(caps: Named[]): Record<CapabilityState, Named[]> {
  const g: Record<CapabilityState, Named[]> = { both: [], advertised: [], received: [], none: [] }
  for (const c of caps) g[capabilityState(c.value)].push(c)
  return g
}
