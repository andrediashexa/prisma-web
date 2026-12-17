/**
 * The SD-WAN map of the fleet (#108): the graph the back end builds from every router's tunnels
 * (`GET /api/sdwan/topology`), placed on a plane with the hubs in the centre, and how each path
 * reads. Pure, so the unit tests load it: relative imports only.
 */

import { tx } from "./i18n.ts"
import type { SteeringRule } from "./steering.ts"
import type { TunnelState } from "./tunnel-config.ts"

export type Role = "hub" | "branch" | "none" | "external"
export type PathStatus = "good" | "demoted" | "down" | "unmeasured"

export interface MapNode {
  id: string
  kind: "router" | "external"
  name: string
  hostname: string
  release: string
  online: boolean
  role: Role
  tunnels: number
  error: string | null
}

export interface Session {
  peer: string
  state: string
  remote_as: number
  dynamic: boolean
  uptime_seconds: number
}

export interface Side {
  node: string
  tunnel: TunnelState
  bgp: Session[]
  /** The box's steering rules that send traffic over this tunnel (Prisma 0.157.4, #110). */
  steering: SteeringRule[]
  /** Why their state could not be read; "" when it was. */
  steering_unreadable: string
}

export interface MapEdge {
  id: string
  a: Side
  b: Side | null
  external: string | null
  joined_by: "overlay" | "underlay" | ""
  status: PathStatus
}

export interface Topology {
  nodes: MapNode[]
  edges: MapEdge[]
}

/** The page reads the map once per prober window. */
export const REFRESH_MS = 5000

export const STATUS_LABEL: Record<PathStatus, string> = { good: tx("good"), demoted: tx("demoted"), down: tx("down"), unmeasured: tx("not measured") }
/** Stroke colours, readable on light and dark backgrounds. */
export const STATUS_COLOR: Record<PathStatus, string> = { good: "#10b981", demoted: "#ef4444", down: "#9ca3af", unmeasured: "#60a5fa" }

/** The node at the other end of an edge from `a`'s router. */
export const farId = (e: MapEdge) => e.b?.node ?? e.external ?? ""

/** The routers and far ends drawn on the map: a router with no tunnel is listed apart. */
export const onMap = (n: MapNode) => n.role !== "none"

export interface Point {
  x: number
  y: number
}

/**
 * Where each node goes on a `size` × `size` plane: the hubs in the centre (on a small circle when
 * there are several), every other node on a ring around them, routers first, then far ends, by name.
 */
export function layout(nodes: MapNode[], size = 1000): Record<string, Point> {
  const c = size / 2
  const shown = nodes.filter(onMap)
  const hubs = shown.filter((n) => n.role === "hub").sort((x, y) => x.name.localeCompare(y.name))
  const ring = shown
    .filter((n) => n.role !== "hub")
    .sort((x, y) => (x.kind === y.kind ? x.name.localeCompare(y.name) : x.kind === "router" ? -1 : 1))
  const out: Record<string, Point> = {}
  const around = (list: MapNode[], r: number, start: number) =>
    list.forEach((n, i) => {
      const t = start + (2 * Math.PI * i) / list.length
      out[n.id] = { x: Math.round(c + r * Math.cos(t)), y: Math.round(c + r * Math.sin(t)) }
    })
  if (hubs.length === 1) out[hubs[0].id] = { x: c, y: c }
  else around(hubs, size * 0.12, -Math.PI / 2)
  around(ring, size * 0.38, -Math.PI / 2)
  return out
}

/** Several tunnels between the same two nodes are drawn as curves side by side: each one's bend. */
export function bends(edges: MapEdge[], step = 60): Record<string, number> {
  const groups: Record<string, MapEdge[]> = {}
  for (const e of edges) {
    const key = [e.a.node, farId(e)].sort().join("|")
    ;(groups[key] ??= []).push(e)
  }
  const out: Record<string, number> = {}
  for (const list of Object.values(groups)) list.forEach((e, i) => (out[e.id] = (i - (list.length - 1) / 2) * step))
  return out
}

/** The quadratic curve from `p` to `q` bent by `bend` across the line, and the point halfway. */
export function curve(p: Point, q: Point, bend: number): { d: string; mid: Point } {
  const mx = (p.x + q.x) / 2
  const my = (p.y + q.y) / 2
  const dx = q.x - p.x
  const dy = q.y - p.y
  const len = Math.hypot(dx, dy) || 1
  const cx = mx - (dy / len) * bend * 2
  const cy = my + (dx / len) * bend * 2
  return { d: `M ${p.x} ${p.y} Q ${cx} ${cy} ${q.x} ${q.y}`, mid: { x: Math.round((p.x + 2 * cx + q.x) / 4), y: Math.round((p.y + 2 * cy + q.y) / 4) } }
}

/** The side whose prober measures the path, the first one when both do. */
export function measured(e: MapEdge): Side | null {
  return [e.a, e.b].find((s) => s?.tunnel.quality_probe) ?? null
}

const ms = (v?: number) => (v === undefined || v < 0 ? null : `${v.toFixed(1)} ms`)
const pct = (v?: number) => (v === undefined || v < 0 ? null : `${Number(v.toFixed(1))}%`)

/** The figures on an edge's label: latency and loss when measured, "down" when it is. */
export function edgeLabel(e: MapEdge): string {
  if (e.status === "down") return "down"
  const s = measured(e)?.tunnel
  const figures = s ? [ms(s.quality_latency_ms), pct(s.quality_loss_percent) && `loss ${pct(s.quality_loss_percent)}`].filter(Boolean).join(" · ") : ""
  return figures || "not measured"
}

/** A tunnel that carries its traffic in clear: GRE or IPIP without IPsec. */
export const inClear = (e: MapEdge) => !e.a.tunnel.encrypted && !(e.b?.tunnel.encrypted ?? false)

/** Counts per path state, for the legend. */
export function counts(edges: MapEdge[]): Record<PathStatus, number> {
  const out: Record<PathStatus, number> = { good: 0, demoted: 0, down: 0, unmeasured: 0 }
  for (const e of edges) out[e.status] += 1
  return out
}

/** The steering rules an edge carries, from either end, with the end that steers each. */
export function steered(e: MapEdge): { side: Side; rule: SteeringRule }[] {
  return [e.a, e.b].flatMap((side) => (side ? (side.steering ?? []).map((rule) => ({ side, rule })) : []))
}

/** What the map says of an edge's rules: "steers 2 rules · 1 fallen back", or "" with none. */
export function steeringLabel(e: MapEdge): { text: string; fallen: number } {
  const all = steered(e)
  if (!all.length) return { text: "", fallen: 0 }
  const fallen = all.filter((x) => x.rule.state === "fallen back").length
  return { text: `steers ${all.length} rule${all.length === 1 ? "" : "s"}${fallen ? ` · ${fallen} fallen back` : ""}`, fallen }
}
