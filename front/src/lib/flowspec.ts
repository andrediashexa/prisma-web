/**
 * BGP FlowSpec as the router reports it (#165): `show flowspec` through ListFlowspecRules (Prisma
 * 0.162.4, prismarouting #730 stage 1), and from 0.162.5 (stage 2) whether the dataplane drops
 * what accepted peers announce. From 0.162.10 each enforced rule carries what it matched (#169).
 */

export interface FlowspecRule {
  peer: string
  family: string
  rule: string
  action: string
  state: string
  dataplane: string
  /** Whether packets, bytes and dropped are a count (0.162.10): false for a redirect and for a rule not enforced. */
  counted?: boolean
  packets?: number
  bytes?: number
  dropped?: number
}

export interface FlowspecReport {
  rules: FlowspecRule[]
  unreadable: boolean
}

export type FlowspecState = "enforced" | "pending" | "refused" | "received"

/** The state as one word: enforced (read back from the dataplane), pending, refused, or received. */
export function flowspecState(s: string): FlowspecState | string {
  const w = s.trim().split(/[\s:]/)[0]
  return w || "received"
}

/** What the dataplane cannot say about a rule ("packet length, rate"), or "" when it can enforce it. */
export function unsupportedReason(dataplane: string): string {
  const m = /^unsupported:\s*(.*)$/i.exec(dataplane.trim())
  return m ? m[1] : ""
}

/** How many rules are in each state. */
export function countStates(rules: Pick<FlowspecRule, "state">[]): Record<string, number> {
  const out: Record<string, number> = {}
  for (const r of rules) {
    const s = flowspecState(r.state)
    out[s] = (out[s] ?? 0) + 1
  }
  return out
}

/** Whether nothing is enforced: every rule only received (stage 1, or no flowspec interface). */
export function onlyReceived(rules: Pick<FlowspecRule, "state">[]): boolean {
  return rules.length > 0 && rules.every((r) => flowspecState(r.state) === "received")
}

/** What an enforced rule matched, or why there is no figure: "counted", "redirect" (never counted), or "none". */
export function countKind(r: Pick<FlowspecRule, "state" | "action" | "counted">): "counted" | "redirect" | "none" {
  if (r.counted) return "counted"
  if (flowspecState(r.state) === "enforced" && r.action.trim().startsWith("redirect")) return "redirect"
  return "none"
}
