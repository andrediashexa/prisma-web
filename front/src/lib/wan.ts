/**
 * A branch's WAN and a hub's BGP ranges (Prisma 0.156.13 and 0.156.14, #104): what the box's
 * commit check refuses of a lease's statements and of a listen range, and how a lease reads; a
 * WAN that dials by PPPoE (Prisma 0.157.5, #109) and how its session reads.
 * Pure, so the unit tests load it: relative imports only.
 */

import { invalid, isIpv4, isIpv6 } from "./config-model.ts"
import { formatUptime } from "./format.ts"
import type { DhcpLease, PppoeClient } from "./types.ts"

// BigInt() rather than literals: the build targets ES2017.

/** An address as a number, its family's width and the prefix length. */
export function parse(cidr: string): { n: bigint; bits: number; len: number } | null {
  const [a, l, extra] = cidr.split("/")
  if (extra !== undefined || l === undefined || !/^\d{1,3}$/.test(l)) return null
  const len = Number(l)
  if (isIpv4(a)) return len > 32 ? null : { n: a.split(".").reduce((acc, o) => (acc << BigInt(8)) | BigInt(o), BigInt(0)), bits: 32, len }
  if (!isIpv6(a)) return null
  let s = a
  const tail = /^(.*:)(\d+\.\d+\.\d+\.\d+)$/.exec(s)
  if (tail) {
    const v4 = tail[2].split(".").map(Number)
    s = `${tail[1]}${((v4[0] << 8) | v4[1]).toString(16)}:${((v4[2] << 8) | v4[3]).toString(16)}`
  }
  const [hi, lo] = s.split("::")
  const g = (h: string | undefined) => (h ? h.split(":") : [])
  const groups = lo === undefined ? g(hi) : [...g(hi), ...Array(8 - g(hi).length - g(lo).length).fill("0"), ...g(lo)]
  return len > 128 ? null : { n: groups.reduce((acc, x) => (acc << BigInt(16)) | BigInt(parseInt(x, 16)), BigInt(0)), bits: 128, len }
}

export const network = (p: { n: bigint; bits: number }, len: number) => p.n >> BigInt(p.bits - len)

/** A prefix's network address with its length: `10.9.9.1/24` → `10.9.9.0/24`. */
export function networkOf(cidr: string): string | null {
  const p = parse(cidr.trim())
  if (!p) return null
  const n = network(p, p.len) << BigInt(p.bits - p.len)
  if (p.bits === 32) return `${[24, 16, 8, 0].map((s) => Number((n >> BigInt(s)) & BigInt(255))).join(".")}/${p.len}`
  const g = Array.from({ length: 8 }, (_, i) => Number((n >> BigInt(112 - 16 * i)) & BigInt(0xffff)))
  // The longest run of zero groups (two or more) becomes `::`.
  let best = [-1, 0]
  for (let i = 0; i < 8; ) {
    let j = i
    while (j < 8 && g[j] === 0) j++
    if (j - i > best[1] && j - i > 1) best = [i, j - i]
    i = j === i ? i + 1 : j
  }
  const hex = (a: number[]) => a.map((x) => x.toString(16)).join(":")
  const text = best[0] < 0 ? hex(g) : `${hex(g.slice(0, best[0]))}::${hex(g.slice(best[0] + best[1]))}`
  return `${text}/${p.len}`
}

/** Whether two prefixes of one family share an address. */
export function prefixesOverlap(a: string, b: string): boolean {
  const p = parse(a.trim())
  const q = parse(b.trim())
  if (!p || !q || p.bits !== q.bits) return false
  const len = Math.min(p.len, q.len)
  return network(p, len) === network(q, len)
}

/** Whether an interface may take its IPv4 address by DHCP: a dataplane port, a sub-interface or a bundle. */
export const dhcpCapable = (name: string) => name !== "lo" && !/^tun\d+$/.test(name)

/** The default route distance a lease gets when none is stated: any route configured wins. */
export const DHCP_DEFAULT_DISTANCE = 254

/** What the commit check refuses of an interface's DHCP statements, by field. */
export function dhcpProblems(c: { name: string; dhcp: boolean; dhcpDistance: string; ipv4: string[] }): { dhcp?: string; dhcpDistance?: string } {
  const out: { dhcp?: string; dhcpDistance?: string } = {}
  if (c.dhcp && !dhcpCapable(c.name)) out.dhcp = "DHCP is a port's: not on a loopback or a tunnel"
  else if (c.dhcp && c.ipv4.length) out.dhcp = "an IPv4 address is leased or typed, not both: remove the typed ones"
  const d = c.dhcpDistance.trim()
  if (d && invalid({ k: "int", min: 1, max: 255 }, d)) out.dhcpDistance = "a distance from 1 to 255"
  else if (d && !c.dhcp) out.dhcpDistance = "the distance is the lease's route's: it needs DHCP"
  return out
}

/** What an interface's lease says, as short phrases for the Interfaces page. */
export function leaseFacts(l: DhcpLease): string[] {
  const out: string[] = []
  if (l.router) out.push(`router ${l.router}`)
  if (l.dns?.length) out.push(`DNS ${l.dns.join(", ")}`)
  if (l.address && l.expires_in_seconds > 0) out.push(`expires in ${formatUptime(l.expires_in_seconds)}`)
  out.push(`distance ${l.distance || DHCP_DEFAULT_DISTANCE}${l.preferred ? ", the preferred default route" : ""}`)
  if (l.followed_by?.length) out.push(`followed by ${l.followed_by.join(", ")}`)
  return out
}

/** A lease's state in words: leased, or still asking. */
export function leaseState(l: DhcpLease): string {
  if (l.state === "bound" && l.address) return "leased"
  if (l.state === "request") return "requesting a lease"
  return "asking for a lease"
}

/** A WAN's PPPoE statements, as the Interfaces form holds them. */
export interface PppoeFields {
  name: string
  ipv4: string[]
  dhcp: boolean
  vrf: string
  pppoe: boolean
  pppoeUsername: string
  /** A new password; "" keeps the one held. */
  pppoePassword: string
  /** The box holds one (read as `pppoe_password_set`). */
  pppoePasswordSet: boolean
  pppoeServiceName: string
  pppoeDistance: string
}

/** What the commit check refuses of an interface's PPPoE statements, by field (docs/routing.md, *A WAN that dials by PPPoE*). */
export function pppoeProblems(c: PppoeFields): Partial<Record<"pppoe" | "pppoeUsername" | "pppoePassword" | "pppoeServiceName" | "pppoeDistance", string>> {
  const out: ReturnType<typeof pppoeProblems> = {}
  if (!c.pppoe) return out
  if (!dhcpCapable(c.name)) out.pppoe = "PPPoE is a port's: not on a loopback or a tunnel"
  else if (c.ipv4.length) out.pppoe = "an IPv4 address is dialled, leased or typed: remove the typed ones"
  else if (c.dhcp) out.pppoe = "an IPv4 address is dialled or leased, not both: turn DHCP off"
  else if (c.vrf.trim()) out.pppoe = "a WAN that dials stays in the default table: the session does not follow a VRF's"
  const user = c.pppoeUsername.trim()
  if (!user) out.pppoeUsername = "the concentrator asks for a username"
  else if (/\s/.test(user)) out.pppoeUsername = "one word"
  if (!c.pppoePassword && !c.pppoePasswordSet) out.pppoePassword = "the concentrator asks for a password"
  else if (/\s/.test(c.pppoePassword)) out.pppoePassword = "no spaces"
  if (/\s/.test(c.pppoeServiceName.trim())) out.pppoeServiceName = "one word"
  const d = c.pppoeDistance.trim()
  if (d && invalid({ k: "int", min: 1, max: 255 }, d)) out.pppoeDistance = "a distance from 1 to 255"
  return out
}

/** A session's state in words, as `show pppoe client` says it. */
export function sessionState(s: PppoeClient): string {
  switch (s.state) {
    case "up":
      return "dialled"
    case "dialling":
      return "dialling"
    case "failed":
      return "dialling: refused"
    case "stopped":
      return "not dialling"
    default:
      return "unknown: the client has said nothing for 30 s"
  }
}

/** What a session says, as short phrases for the Interfaces page; never a credential. */
export function sessionFacts(s: PppoeClient): string[] {
  const out: string[] = []
  if (s.state === "up" && s.address) out.push(`address ${s.address}, peer ${s.peer}`)
  if (s.dns?.length) out.push(`DNS ${s.dns.join(", ")}`)
  if (s.state === "up" && s.uptime_seconds > 0) out.push(`up for ${formatUptime(s.uptime_seconds)}`)
  if (s.session_interface) out.push(`on ${s.session_interface}`)
  out.push(`distance ${s.distance || DHCP_DEFAULT_DISTANCE}${s.preferred ? ", the preferred default route" : ""}`)
  if (s.username) out.push(`username ${s.username}`)
  if (s.service_name) out.push(`service ${s.service_name}`)
  const ago = (n: number) => (n < 60 ? `${n} s` : formatUptime(n))
  if (s.last_failure) out.push(`last failure: ${s.last_failure}${s.last_failure_seconds >= 0 ? `, ${ago(s.last_failure_seconds)} ago` : ""}`)
  if (s.followed_by?.length) out.push(`followed by ${s.followed_by.join(", ")}`)
  return out
}

/** A PPPoE session's own interface, `pppoe-client<n>`: the box makes it, it is never configured. */
export const isSessionInterface = (name: string) => /^pppoe-client\d+$/.test(name)

/** FRR's limit on the sessions every range together accepts, when none is stated. */
export const LISTEN_LIMIT_DEFAULT = 100

/**
 * Why the box would refuse a new listen range, or null, as its commit check and FRR refuse it:
 * a prefix with host bits, one that overlaps a range, a group not declared or with no remote-as.
 */
export function listenRangeError(ranges: { prefix: string }[], groups: { name: string; remoteAs?: string }[], prefix: string, group: string): string | null {
  const p = prefix.trim()
  if (!p) return "type a prefix"
  if (!parse(p)) return "a prefix with its length (10.255.0.0/16)"
  const net = networkOf(p)
  if (net && net !== p) return `${p} has host bits: type ${net}`
  const same = ranges.find((r) => prefixesOverlap(r.prefix, p))
  if (same) return same.prefix === p ? `${p} is already a range` : `overlaps the range ${same.prefix}`
  if (!group) return "choose the peer-group its sessions join"
  const g = groups.find((x) => x.name === group)
  if (!g) return `${group} is not a peer-group of this process`
  if (!g.remoteAs) return `${group} has no remote-as: a session from the range would have no AS`
  return null
}

export function listenLimitError(v: string): string | null {
  return v.trim() ? invalid({ k: "int", min: 1, max: 65535 }, v.trim()) : null
}
