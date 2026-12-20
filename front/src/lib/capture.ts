/**
 * The capture of one subscriber (Prisma 0.161.0, prismarouting #706; #140): its types, and its
 * table per port said plainly. Relative imports only, so the unit tests load it.
 */

import { tx } from "./i18n.ts"

export interface CaptureInfo {
  id: number
  /** "running", "ended" (its bounds were reached) or "stopped" (by an operator or by the load). */
  state: "running" | "ended" | "stopped" | string
  why: string
  who: string
  addresses: string[]
  proto: number
  port: number
  packets: number
  dropped: number
  snaplen: number
  max_packets: number
  seconds: number
  /** Unix seconds; `ended` is 0 while running. */
  started: number
  ended: number
}

export interface Started {
  capture: CaptureInfo
  address: string
  /** How prisma-web found the address: typed, a CGNAT translation, a PPPoE session. */
  via: "address" | "translation" | "pppoe"
  from: string | null
}

export type Reading = "both-ways" | "inbound-first" | "receive-only" | "send-only"

export interface CapturePort {
  proto: number
  port: number
  packets_out: number
  packets_in: number
  bytes_out: number
  bytes_in: number
  remotes: number
  remote_ports: number[]
  first: "out" | "in"
  inbound_before_outbound_s: number
  reading: Reading | string
}

export interface CaptureAnalysis {
  capture: CaptureInfo
  ports: CapturePort[]
  text: string
}

export const PROTOS: Record<number, string> = { 0: tx("any"), 1: "ICMP", 6: "TCP", 17: "UDP" }

export const protoName = (p: number) => PROTOS[p] ?? String(p)

/** What a port's traffic says, in words, and its tone. */
export function readingOf(r: string): { label: string; explain: string; tone: "ok" | "watch" | "bad" } {
  switch (r) {
    case "both-ways":
      return { label: tx("Both ways"), explain: tx("The subscriber started it and answers came back."), tone: "ok" }
    case "inbound-first":
      return { label: tx("Reached from outside first"), explain: tx("Outside reached the port before the subscriber sent on it, and it answered: the CGNAT let it in."), tone: "watch" }
    case "receive-only":
      return { label: tx("Only received"), explain: tx("Packets came in and nothing went out: the subscriber's side did not answer."), tone: "bad" }
    case "send-only":
      return { label: tx("Only sent"), explain: tx("The subscriber sent and nothing came back: the far end, or the way back, did not answer."), tone: "bad" }
    default:
      return { label: r, explain: "", tone: "watch" }
  }
}

/** How far a capture has gone, 0 to 1: the further of its packets and its seconds. */
export function progress(c: CaptureInfo, now: number): number {
  if (c.state !== "running") return 1
  const byPackets = c.max_packets ? c.packets / c.max_packets : 0
  const byTime = c.seconds ? (now - c.started) / c.seconds : 0
  return Math.min(1, Math.max(byPackets, byTime, 0))
}

/** Seconds a capture has run, or ran. */
export const elapsed = (c: CaptureInfo, now: number) => Math.max(0, (c.ended || now) - c.started)
