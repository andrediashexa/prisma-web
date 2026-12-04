/**
 * A tunnel's path quality (Prisma 0.156.16, #630; prisma-web #105): the `quality ...` statements
 * of `interface tun<n>` as the tunnel form holds them, the lines that change them, what the VTY
 * and `commit check` refuse of them (src/prismash/quality.py), and how the prober's figures read.
 * Pure, so the unit tests load it: relative imports only.
 */

import { isIpv4, isIpv6 } from "./config-model.ts"
import { parse } from "./wan.ts"

export const PROBES = ["stamp", "icmp"] as const
export type Probe = "" | (typeof PROBES)[number]
export const PROBE_LABEL: Record<string, string> = { stamp: "STAMP", icmp: "ICMP" }
/** What each probe gives, as the box's screens say it. */
export const PROBE_HINT: Record<string, string> = {
  stamp: "STAMP (RFC 8762), round trip and each direction: for a Prisma at the far end",
  icmp: "ICMP echo, round trip only: no one-way figure. For a router of another vendor",
}
export const HOLD_DEFAULT = 10
export const HYSTERESIS_DEFAULT = 20
/** The prober's window: its figures are those of the last 5 s, and the page reads them no faster. */
export const WINDOW_SECONDS = 5
export const NEVER_DEMOTED = "no threshold: measured, never demoted"
/** RFC 8326's GRACEFUL_SHUTDOWN, what a demoted path's announcements carry. */
export const GRACEFUL_SHUTDOWN = "65535:0"

/** `TunnelConfig.quality_*`: 0 is no threshold, -1 is unset (the default). */
export interface TypedQuality {
  quality_probe?: string
  quality_destination?: string
  quality_loss?: number
  quality_latency?: number
  quality_jitter?: number
  quality_hold?: number
  quality_hysteresis?: number
}

/** `Tunnel.quality_*`: the prober's reading; -1 for a figure it has none of. */
export interface QualityState {
  quality_probe?: string
  quality_destination?: string
  /** "good", "demoted", "measuring"; "" when the prober cannot be read. */
  quality_state?: string
  quality_reason?: string
  quality_loss_percent?: number
  quality_latency_ms?: number
  quality_jitter_ms?: number
  quality_out_loss_percent?: number
  quality_back_loss_percent?: number
  quality_out_jitter_ms?: number
  quality_back_jitter_ms?: number
  quality_probes?: number
  quality_local_preference?: number
  quality_prepend?: number
  quality_since_seconds?: number
  quality_unreadable?: string
}

/** The statements as the form holds them: an empty field is no statement. */
export interface QualityFields {
  qProbe: Probe
  qDestination: string
  qLoss: string
  qLatency: string
  qJitter: string
  qHold: string
  qHysteresis: string
}

const FIGURES = [
  ["qLoss", "loss"],
  ["qLatency", "latency"],
  ["qJitter", "jitter"],
] as const

const pos = (n: number | undefined) => (n && n > 0 ? String(n) : "")
const set = (n: number | undefined) => (n !== undefined && n >= 0 ? String(n) : "")

export function qualityFields(t?: TypedQuality): QualityFields {
  return {
    qProbe: (PROBES as readonly string[]).includes(t?.quality_probe ?? "") ? (t?.quality_probe as Probe) : "",
    qDestination: t?.quality_destination ?? "",
    qLoss: pos(t?.quality_loss),
    qLatency: pos(t?.quality_latency),
    qJitter: pos(t?.quality_jitter),
    qHold: set(t?.quality_hold),
    qHysteresis: set(t?.quality_hysteresis),
  }
}

/** Does the tunnel say anything of its quality? */
export const qualitySaid = (q: QualityFields) =>
  [q.qProbe, q.qDestination, q.qLoss, q.qLatency, q.qJitter, q.qHold, q.qHysteresis].some((v) => v.trim() !== "")

function format(n: bigint, bits: number): string {
  if (bits === 32) return [24, 16, 8, 0].map((s) => Number((n >> BigInt(s)) & BigInt(255))).join(".")
  const g = Array.from({ length: 8 }, (_, i) => Number((n >> BigInt(112 - 16 * i)) & BigInt(0xffff)).toString(16))
  return g.join(":").replace(/(^|:)0(:0)+(:|$)/, "::").replace(/:{3,}/, "::")
}

/** The other address of the /30 or /31 (/126 or /127) `cidr` is on: where a probe goes by itself. */
export function farEnd(cidr: string): string | null {
  const p = parse(cidr.trim())
  if (!p) return null
  const host = p.bits - p.len
  const net = (p.n >> BigInt(host)) << BigInt(host)
  const k = p.n - net
  let other: bigint
  if (host === 1) other = net + BigInt(1) - k
  else if (host === 2 && (k === BigInt(1) || k === BigInt(2))) other = net + BigInt(3) - k
  else return null
  return format(other, p.bits)
}

const familyOf = (a: string) => (isIpv4(a) ? 4 : isIpv6(a) ? 6 : 0)
const unicast = (a: string) => {
  if (isIpv4(a)) return a !== "0.0.0.0" && !(Number(a.split(".")[0]) >= 224 && Number(a.split(".")[0]) <= 239)
  return isIpv6(a) && !/^ff/i.test(a) && a !== "::"
}

/** Where the probes go: the destination given, or the far end of the tunnel's /30 or /31. */
export function probeDestination(q: QualityFields, addresses: string[]): string {
  return q.qDestination.trim() || addresses.map(farEnd).find(Boolean) || ""
}

/**
 * Why the box would refuse the statements, by field, or {}. `addresses`: the tunnel's, with their
 * lengths. With no probe the form sends `no quality`: nothing to refuse.
 */
export function qualityErrors(q: QualityFields, addresses: string[]): Record<string, string> {
  const e: Record<string, string> = {}
  if (!q.qProbe) return e
  const range = (k: keyof QualityFields, lo: number, hi: number, unit: string) => {
    const v = q[k].trim()
    if (v && (!/^\d+$/.test(v) || Number(v) < lo || Number(v) > hi)) e[k] = `${lo} to ${hi}${unit}`
  }
  range("qLoss", 1, 100, " (percent)")
  range("qLatency", 1, 60000, " (ms)")
  range("qJitter", 1, 60000, " (ms)")
  range("qHold", 0, 3600, " (seconds)")
  range("qHysteresis", 0, 90, " (percent)")
  const dest = q.qDestination.trim()
  if (dest && !unicast(dest)) e.qDestination = "a unicast address"
  else if (!dest && !addresses.some((a) => farEnd(a))) e.qDestination = "the tunnel has no /30 or /31 (/126 or /127) whose far end is probed: say where the probes go"
  else if (dest) {
    const f = familyOf(dest)
    const from = addresses.map((a) => a.split("/")[0]).filter((a) => familyOf(a) === f && a !== dest)
    if (!from.length) e.qDestination = `${dest} is IPv${f}, and this tunnel holds no address of that family to probe from`
  }
  return e
}

/** The lines that take the statements from `o` to `cur`; with no probe, `no quality` takes them all. */
export function qualityLines(o: QualityFields, cur: QualityFields): string[] {
  const t = (v: string) => v.trim()
  if (!cur.qProbe) return qualitySaid(o) ? ["no quality"] : []
  const out: string[] = []
  if (o.qProbe !== cur.qProbe || t(o.qDestination) !== t(cur.qDestination))
    out.push(`quality probe ${cur.qProbe}${t(cur.qDestination) ? ` destination ${t(cur.qDestination)}` : ""}`)
  const gone = FIGURES.filter(([k]) => t(o[k]) && !t(cur[k])).map(([, w]) => w)
  if (gone.length) out.push(`no quality threshold ${gone.join(" ")}`)
  const now = FIGURES.filter(([k]) => t(cur[k]) && t(cur[k]) !== t(o[k])).map(([k, w]) => `${w} ${t(cur[k])}`)
  if (now.length) out.push(`quality threshold ${now.join(" ")}`)
  for (const [k, w] of [
    ["qHold", "hold"],
    ["qHysteresis", "hysteresis"],
  ] as const) {
    if (t(o[k]) !== t(cur[k])) out.push(t(cur[k]) ? `quality ${w} ${t(cur[k])}` : `no quality ${w}`)
  }
  return out
}

/** The thresholds and timers as `show tunnel` says them. */
export function thresholdsText(t: TypedQuality): string {
  const th = [
    t.quality_loss ? `loss ${t.quality_loss}%` : "",
    t.quality_latency ? `latency ${t.quality_latency} ms` : "",
    t.quality_jitter ? `jitter ${t.quality_jitter} ms` : "",
  ].filter(Boolean)
  if (!th.length) return NEVER_DEMOTED
  const hold = t.quality_hold !== undefined && t.quality_hold >= 0 ? t.quality_hold : HOLD_DEFAULT
  const hyst = t.quality_hysteresis !== undefined && t.quality_hysteresis >= 0 ? t.quality_hysteresis : HYSTERESIS_DEFAULT
  return `${th.join(", ")}; hold ${hold} s, hysteresis ${hyst}%`
}

/** A figure as the screens say it; -1 (or absent) is none. */
export function figure(v: number | undefined, unit: "%" | " ms"): string {
  if (v === undefined || v < 0) return "—"
  return unit === "%" ? `${Number(v.toFixed(1))}%` : `${v.toFixed(1)} ms`
}

/** The state a reading is in: never "good" when the prober cannot be read. */
export function qualityState(s: QualityState): "good" | "demoted" | "measuring" | "unreadable" {
  if (s.quality_state === "good" || s.quality_state === "demoted" || s.quality_state === "measuring") return s.quality_state
  return "unreadable"
}

/** What a demotion did to the path's routes, or null when it is not demoted. */
export function demotionText(s: QualityState): { learned: string; announced: string } | null {
  if (s.quality_state !== "demoted") return null
  return {
    learned: s.quality_local_preference ? `local-preference ${s.quality_local_preference}` : "local-preference lowered",
    announced: s.quality_prepend ? `prepended ${s.quality_prepend}x, community ${GRACEFUL_SHUTDOWN}` : `community ${GRACEFUL_SHUTDOWN}`,
  }
}
