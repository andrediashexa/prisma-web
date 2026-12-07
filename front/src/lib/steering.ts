/**
 * Steering by prefix and DSCP (Prisma 0.157.4, #642; prisma-web #109): the `traffic-steering`
 * block as GetConfig's area `steering` reads it, the lines that change it, what the box's commit
 * check refuses of a rule (docs/routing.md, *Steering by prefix and DSCP*), and each rule's state
 * as `ListSteeringRules` reads it. Pure, so the unit tests load it: relative imports only.
 */

import { network, networkOf, parse } from "./wan.ts"

export interface SteeringRuleConfig {
  name: string
  /** "" is any destination. */
  destination: string
  /** As written ("ef", "46"); "" is any DSCP. */
  dscp: string
  /** The tunnel, "tun1". */
  via: string
}

export interface SteeringConfig {
  /** The interfaces the rules apply to, as their traffic arrives. */
  interfaces: string[]
  rules: SteeringRuleConfig[]
}

/** A rule as `show traffic-steering` reads it. */
export interface SteeringRule extends SteeringRuleConfig {
  /** "steering", "fallen back", "not applied"; "" when the prober could not be read. */
  state: string
  /** The box's sentence for a fall back: "tun1 is down", "tun1 demoted: latency 92.6 ms over 60 ms". */
  reason: string
  state_seconds: number
  /** What its routes matched since the policy tables were rebuilt; -1 when not read. */
  packets: number
}

export interface SteeringState {
  rules: SteeringRule[]
  interfaces: string[]
  /** Why the prober's state could not be read; "" when it was. */
  unreadable: string
}

/** The box reads the counters per rule: no faster than every 5 s. */
export const STEERING_REFRESH_MS = 5000

export const STEERING_PATH = ["traffic-steering"]
export const rulePath = (name: string) => ["traffic-steering", `rule ${name}`]

/** The DSCP names the box takes besides 0-63. */
export const DSCP_NAMES = [
  "ef",
  ...[1, 2, 3, 4].flatMap((x) => [1, 2, 3].map((y) => `af${x}${y}`)),
  ...Array.from({ length: 8 }, (_, n) => `cs${n}`),
  "default",
]

/** A DSCP as written, as its number: `ef` 46, `afXY` 8X + 2Y, `csN` 8N, `default` 0, or 0-63. */
export function dscpValue(v: string): number | null {
  const s = v.trim().toLowerCase()
  if (s === "ef") return 46
  if (s === "default") return 0
  let m = /^cs([0-7])$/.exec(s)
  if (m) return 8 * Number(m[1])
  m = /^af([1-4])([1-3])$/.exec(s)
  if (m) return 8 * Number(m[1]) + 2 * Number(m[2])
  return /^\d{1,2}$/.test(s) && Number(s) <= 63 ? Number(s) : null
}

/** A rule's name: 1-32 letters, digits, `.`, `_`, `-`. */
export const isRuleName = (n: string) => /^[A-Za-z0-9._-]{1,32}$/.test(n)

/** What a rule matches, as the box's screen says it: "203.0.113.0/24, DSCP ef". */
export function matchText(r: Pick<SteeringRuleConfig, "destination" | "dscp">): string {
  return `${r.destination || "any destination"}, ${r.dscp ? `DSCP ${r.dscp}` : "any DSCP"}`
}

/** What a rule's checks need of the box: its tunnels' families and the subnets it is connected to. */
export interface SteeringContext {
  tunnels: { name: string; ipv4: boolean; ipv6: boolean }[]
  connected: { iface: string; prefix: string }[]
}

/** Whether `p` lies inside the subnet `net`. */
function inside(p: string, net: string): boolean {
  const a = parse(p)
  const b = parse(net)
  return !!a && !!b && a.bits === b.bits && a.len >= b.len && network(a, b.len) === network(b, b.len)
}

export type RuleErrors = Partial<Record<"name" | "destination" | "dscp" | "via" | "rule", string>>

/** Why the box would refuse a rule, by field, against the other rules (docs/routing.md). */
export function ruleErrors(r: SteeringRuleConfig, others: SteeringRuleConfig[], ctx: SteeringContext, isNew: boolean): RuleErrors {
  const out: RuleErrors = {}
  const name = r.name.trim()
  if (isNew && !isRuleName(name)) out.name = "1-32 letters, digits, '.', '_' or '-'"
  else if (isNew && others.some((o) => o.name === name)) out.name = `rule ${name} exists`
  const dest = r.destination.trim()
  if (dest) {
    const net = networkOf(dest)
    if (!net) out.destination = "a prefix with its length (203.0.113.0/24, 2001:db8::/48)"
    else if (net !== dest) out.destination = `${dest} has host bits: type ${net}`
    else {
      const c = ctx.connected.find((x) => inside(dest, x.prefix))
      if (c) out.destination = `inside ${c.prefix}, connected on ${c.iface}: the box's subnets stay where the routing table sends them`
    }
  }
  if (r.dscp.trim() && dscpValue(r.dscp) === null) out.dscp = "0-63, ef, af11..af43, cs0..cs7 or default"
  if (!dest && !r.dscp.trim()) out.rule = "a rule matches a destination, a DSCP or both"
  if (!r.via) out.via = "the tunnel its traffic leaves by"
  else {
    const t = ctx.tunnels.find((x) => x.name === r.via)
    const v6 = dest.includes(":")
    if (!t) out.via = `the configuration has no ${r.via}`
    else if (dest && !(v6 ? t.ipv6 : t.ipv4)) out.via = `${r.via} has no ${v6 ? "IPv6" : "IPv4"} address to carry ${dest}`
    else if (!dest && !t.ipv4 && !t.ipv6) out.via = `${r.via} has no address`
  }
  if (!out.destination && !out.dscp && !out.rule) {
    const key = (x: SteeringRuleConfig) => `${networkOf(x.destination.trim()) ?? ""}|${x.dscp.trim() ? dscpValue(x.dscp) : ""}`
    const same = others.find((o) => o.name !== name && key(o) === key(r))
    if (same) out.rule = `rule ${same.name} already matches this`
  }
  return out
}

/** The lines that take a rule from `old` (null: a new rule) to `cur`, in the rule's block. */
export function ruleLines(old: SteeringRuleConfig | null, cur: SteeringRuleConfig): string[] {
  const out: string[] = []
  const one = (was: string, now: string, line: (v: string) => string, clear: string) => {
    if (was === now) return
    out.push(now ? line(now) : clear)
  }
  one(old?.destination ?? "", cur.destination.trim(), (v) => `match destination ${v}`, "no match destination")
  one(old?.dscp ?? "", cur.dscp.trim().toLowerCase(), (v) => `match dscp ${v}`, "no match dscp")
  one(old?.via ?? "", cur.via, (v) => `via ${v}`, "no via")
  return out
}

/** Why an interface cannot take the rules, or null: the classifier reads a port's frames only. */
export function steeringInterfaceError(name: string, cgnat: boolean): string | null {
  if (name === "lo" || /^tun\d+$/.test(name) || name.includes(".")) return "a tunnel, a loopback or a VLAN sub-interface: the classifier reads a port's frames"
  if (cgnat) return "CGNAT is attached to it: the two were not measured together"
  return null
}

export type Tone = "good" | "bad" | "muted"

/** A rule's state for a badge: steering, fallen back with why, or not known. */
export function ruleState(r: SteeringRule | undefined, unreadable: string): { label: string; tone: Tone } {
  if (!r) return { label: "not committed", tone: "muted" }
  if (unreadable || !r.state) return { label: "unknown", tone: "muted" }
  if (r.state === "steering") return { label: "steering", tone: "good" }
  if (r.state === "fallen back") return { label: "fallen back", tone: "bad" }
  return { label: r.state, tone: "muted" }
}
