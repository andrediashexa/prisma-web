/** `show interface drops` through the API (Prisma 0.158.10, prismarouting #670, #115). */
export interface DropReason {
  node: string
  label: string
  count: number
  /** "expected" for what a box in service counts; "look" for what is worth finding the sender of. */
  verdict: string
}

export interface InterfaceDrops {
  name: string
  received: number
  drops: number
  own_drops: number
  reasons: DropReason[]
  explained: number
  unexplained: number
  over: number
}

export interface InterfaceDropsReport {
  interfaces: InterfaceDrops[]
  elsewhere: DropReason[]
  text: string
}

/** The drops as a share of what the interface received: "0.0125%", "< 0.0001%", "" with nothing received. */
export function dropShare(drops: number, received: number): string {
  if (!received || !drops) return ""
  const pct = (drops * 100) / received
  if (pct < 0.0001) return "< 0.0001%"
  return `${Number(pct.toPrecision(3))}%`
}

/** Whether a reason the box rates "look" has counted something on this interface. */
export const worthALook = (i: InterfaceDrops) => i.reasons.some((r) => r.verdict === "look" && r.count > 0)

/** One line for the interface: what it dropped, of what, and what is left unexplained. */
export function dropSummary(i: InterfaceDrops): string {
  const n = (v: number) => v.toLocaleString("en-US")
  const share = dropShare(i.drops, i.received)
  const parts = [`${n(i.drops)} dropped${share ? ` (${share} of received)` : ""}`]
  if (i.own_drops !== i.drops) parts.push(`${n(i.own_drops)} its own`)
  if (i.unexplained > 0) parts.push(`${n(i.unexplained)} no counter explains`)
  if (i.over > 0) parts.push(`the reasons add ${n(i.over)} more than it counted`)
  return parts.join(" · ")
}
