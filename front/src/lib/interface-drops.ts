/** `show interface drops` through the API (Prisma 0.158.10, prismarouting #670, #115). */
import { translate, type Vars } from "./i18n.ts"

/** A translator, `t` of the interface's language (#122); English by default. */
type T = (text: string, vars?: Vars) => string
const en: T = (text, vars) => translate("en", text, vars)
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
export function dropSummary(i: InterfaceDrops, t: T = en): string {
  const n = (v: number) => v.toLocaleString("en-US")
  const share = dropShare(i.drops, i.received)
  const parts = [share ? t("{n} dropped ({share} of received)", { n: n(i.drops), share }) : t("{n} dropped", { n: n(i.drops) })]
  if (i.own_drops !== i.drops) parts.push(t("{n} its own", { n: n(i.own_drops) }))
  if (i.unexplained > 0) parts.push(t("{n} no counter explains", { n: n(i.unexplained) }))
  if (i.over > 0) parts.push(t("the reasons add {n} more than it counted", { n: n(i.over) }))
  return parts.join(" · ")
}
