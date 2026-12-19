/**
 * A packet capture, read and dissected in the browser (#136): pcap (micro- or nanosecond, either
 * byte order) and pcapng; Ethernet, 802.1Q/802.1ad, Linux cooked and raw IP; IPv4, IPv6, ARP,
 * TCP, UDP, ICMP, ICMPv6 and DNS. The file never leaves the browser. A capture cut short (a small
 * snaplen, as Prisma's subscriber capture keeps headers only) is dissected as far as its bytes go.
 * Pure, so the unit tests load it.
 */

import { tx } from "./i18n.ts"

export interface Field {
  name: string
  value: string
  /** Where its bytes are in the packet, for the hex view; len 0 when it has none of its own. */
  start: number
  len: number
}

export interface Layer {
  /** "Ethernet II", "Internet Protocol Version 4", ... */
  name: string
  /** The line the layer shows folded: "Src: 192.0.2.1, Dst: 198.51.100.7". */
  summary: string
  start: number
  len: number
  fields: Field[]
}

export type FilterValue = string | number

export interface Packet {
  no: number
  /** Seconds since the epoch, with the capture's precision. */
  time: number
  /** Seconds since the first packet. */
  rel: number
  /** Bytes captured, and on the wire. */
  caplen: number
  len: number
  data: Uint8Array
  src: string
  dst: string
  /** The topmost protocol known: "TCP", "DNS", "ICMPv6", ... */
  proto: string
  info: string
  /** The bytes ran out before the dissection did. */
  truncated: boolean
  /** What a display filter can ask: "ip.src" -> "192.0.2.1", "tcp" -> 1, "tcp.flags" -> 0x12; read it with valuesOf, which also makes up ip.addr, tcp.port, tcp.flags.syn and the like. */
  values: Record<string, FilterValue | FilterValue[]>
  /** The link type, to dissect the layers again when they are asked (packetLayers). */
  linktype: number
}

export interface Capture {
  format: "pcap" | "pcapng"
  /** The link type of the first interface. */
  linktype: number
  packets: Packet[]
  /** More packets than the viewer keeps were in the file. */
  cut: boolean
}

/** At most this many packets are kept; Prisma's capture stops at 200,000. */
export const MAX_PACKETS = 250_000

const LINK_ETHERNET = 1
const LINK_RAW = 101
const LINK_RAW_OLD = 12
const LINK_IPV4 = 228
const LINK_IPV6 = 229
const LINK_SLL = 113
const LINK_SLL2 = 276

export class CaptureError extends Error {}

// ---------------------------------------------------------------------------------------------
// Reading the file.

/** Reads a pcap or pcapng file. Throws CaptureError on anything else. */
export function parseCapture(input: ArrayBuffer | Uint8Array): Capture {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input)
  if (bytes.length < 24) throw new CaptureError(tx("The file is too short to be a capture."))
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const magicBE = view.getUint32(0, false)
  if (magicBE === 0x0a0d0d0a) return parsePcapng(bytes, view)
  const known: Record<number, { little: boolean; nano: boolean }> = {
    0xa1b2c3d4: { little: false, nano: false },
    0xd4c3b2a1: { little: true, nano: false },
    0xa1b23c4d: { little: false, nano: true },
    0x4d3cb2a1: { little: true, nano: true },
  }
  const kind = known[magicBE]
  if (!kind) throw new CaptureError(tx("This is not a pcap or pcapng file."))
  const { little, nano } = kind
  const linktype = view.getUint32(20, little) & 0x0fffffff
  const packets: Packet[] = []
  let at = 24
  let cut = false
  while (at + 16 <= bytes.length) {
    if (packets.length >= MAX_PACKETS) {
      cut = true
      break
    }
    const sec = view.getUint32(at, little)
    const frac = view.getUint32(at + 4, little)
    const caplen = view.getUint32(at + 8, little)
    const len = view.getUint32(at + 12, little)
    at += 16
    if (caplen > bytes.length - at) break
    const time = sec + frac / (nano ? 1e9 : 1e6)
    packets.push(dissect(packets.length + 1, time, bytes.subarray(at, at + caplen), len, linktype))
    at += caplen
  }
  return finish({ format: "pcap", linktype, packets, cut })
}

function parsePcapng(bytes: Uint8Array, view: DataView): Capture {
  let little = true
  const ifaces: { linktype: number; snaplen: number; tsres: number }[] = []
  const packets: Packet[] = []
  let at = 0
  let cut = false
  while (at + 12 <= bytes.length) {
    const typeBE = view.getUint32(at, false)
    if (typeBE === 0x0a0d0d0a) {
      // A section header: its byte-order magic sets the order of what follows.
      little = view.getUint32(at + 8, true) === 0x1a2b3c4d
      ifaces.length = 0
    }
    const type = view.getUint32(at, little)
    const blockLen = view.getUint32(at + 4, little)
    if (blockLen < 12 || at + blockLen > bytes.length) break
    const body = at + 8
    if (type === 1) {
      // Interface description: link type, snaplen, and if_tsresol among its options.
      let tsres = 1e-6
      let o = body + 8
      while (o + 4 <= at + blockLen - 4) {
        const code = view.getUint16(o, little)
        const olen = view.getUint16(o + 2, little)
        if (code === 0) break
        if (code === 9 && olen >= 1) {
          const r = bytes[o + 4]
          tsres = r & 0x80 ? Math.pow(2, -(r & 0x7f)) : Math.pow(10, -r)
        }
        o += 4 + ((olen + 3) & ~3)
      }
      ifaces.push({ linktype: view.getUint16(body, little), snaplen: view.getUint32(body + 4, little), tsres })
    } else if (type === 6 || type === 3) {
      if (packets.length >= MAX_PACKETS) {
        cut = true
        break
      }
      if (type === 6) {
        const iface = ifaces[view.getUint32(body, little)] ?? { linktype: LINK_ETHERNET, snaplen: 0, tsres: 1e-6 }
        const ts = view.getUint32(body + 4, little) * 2 ** 32 + view.getUint32(body + 8, little)
        const caplen = view.getUint32(body + 12, little)
        const len = view.getUint32(body + 16, little)
        const data = bytes.subarray(body + 20, Math.min(body + 20 + caplen, at + blockLen - 4))
        packets.push(dissect(packets.length + 1, ts * iface.tsres, data, len, iface.linktype))
      } else {
        // A simple packet block: no timestamp, the first interface.
        const iface = ifaces[0] ?? { linktype: LINK_ETHERNET, snaplen: 0, tsres: 1e-6 }
        const len = view.getUint32(body, little)
        const caplen = iface.snaplen ? Math.min(len, iface.snaplen) : len
        const data = bytes.subarray(body + 4, Math.min(body + 4 + caplen, at + blockLen - 4))
        packets.push(dissect(packets.length + 1, 0, data, len, iface.linktype))
      }
    }
    at += blockLen
  }
  if (!ifaces.length && !packets.length) throw new CaptureError(tx("The pcapng file describes no interface."))
  return finish({ format: "pcapng", linktype: ifaces[0]?.linktype ?? LINK_ETHERNET, packets, cut })
}

function finish(c: Capture): Capture {
  const t0 = c.packets.find((p) => p.time > 0)?.time ?? 0
  for (const p of c.packets) p.rel = p.time > 0 ? p.time - t0 : 0
  return c
}

// ---------------------------------------------------------------------------------------------
// Formatting.

const HEX = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, "0"))
const hex2 = (n: number) => HEX[n]
export const mac = (b: Uint8Array, at: number) =>
  `${hex2(b[at])}:${hex2(b[at + 1])}:${hex2(b[at + 2])}:${hex2(b[at + 3])}:${hex2(b[at + 4])}:${hex2(b[at + 5])}`
export const ipv4 = (b: Uint8Array, at: number) => `${b[at]}.${b[at + 1]}.${b[at + 2]}.${b[at + 3]}`

/** An IPv6 address in its short form (RFC 5952). */
export function ipv6(b: Uint8Array, at: number): string {
  const words: number[] = []
  for (let i = 0; i < 8; i++) words.push((b[at + 2 * i] << 8) | b[at + 2 * i + 1])
  let best = -1
  let bestLen = 1
  for (let i = 0; i < 8; ) {
    if (words[i] !== 0) {
      i++
      continue
    }
    let j = i
    while (j < 8 && words[j] === 0) j++
    if (j - i > bestLen) {
      best = i
      bestLen = j - i
    }
    i = j
  }
  const parts = words.map((w) => w.toString(16))
  if (best < 0) return parts.join(":")
  return `${parts.slice(0, best).join(":")}::${parts.slice(best + bestLen).join(":")}`
}

const ETHERTYPES: Record<number, string> = { 0x0800: "IPv4", 0x86dd: "IPv6", 0x0806: "ARP", 0x8100: "802.1Q", 0x88a8: "802.1ad", 0x8864: "PPPoE session", 0x8863: "PPPoE discovery", 0x8847: "MPLS" }
const IP_PROTOS: Record<number, string> = { 1: "ICMP", 2: "IGMP", 6: "TCP", 17: "UDP", 41: "IPv6", 47: "GRE", 50: "ESP", 51: "AH", 58: "ICMPv6", 89: "OSPF", 132: "SCTP" }
const DNS_TYPES: Record<number, string> = { 1: "A", 2: "NS", 5: "CNAME", 6: "SOA", 12: "PTR", 15: "MX", 16: "TXT", 28: "AAAA", 33: "SRV", 64: "SVCB", 65: "HTTPS" }
const ICMP_TYPES: Record<number, string> = { 0: "Echo reply", 3: "Destination unreachable", 5: "Redirect", 8: "Echo request", 11: "Time exceeded", 12: "Parameter problem" }
const ICMP6_TYPES: Record<number, string> = { 1: "Destination unreachable", 2: "Packet too big", 3: "Time exceeded", 4: "Parameter problem", 128: "Echo request", 129: "Echo reply", 133: "Router solicitation", 134: "Router advertisement", 135: "Neighbor solicitation", 136: "Neighbor advertisement" }

// ---------------------------------------------------------------------------------------------
// Dissection.

/** Where the fields of a layer go when only the summary is wanted. */
const NO_LAYER: Layer = { name: "", summary: "", start: 0, len: 0, fields: [] }

class Dissection {
  layers: Layer[] = []
  values: Record<string, FilterValue | FilterValue[]> = {}
  /** Whether the layers and their fields are wanted, or only the summary and the values. */
  detail: boolean
  src = ""
  dst = ""
  proto = ""
  info = ""
  truncated = false
  b: Uint8Array
  constructor(b: Uint8Array, detail: boolean) {
    this.b = b
    this.detail = detail
  }

  has(at: number, n: number): boolean {
    if (at + n <= this.b.length) return true
    this.truncated = true
    return false
  }
  u8 = (at: number) => this.b[at]
  u16 = (at: number) => (this.b[at] << 8) | this.b[at + 1]
  u32 = (at: number) => ((this.b[at] << 24) >>> 0) + (this.b[at + 1] << 16) + (this.b[at + 2] << 8) + this.b[at + 3]
  add(key: string, v: FilterValue) {
    const had = this.values[key]
    if (had === undefined) this.values[key] = v
    else if (Array.isArray(had)) had.push(v)
    else this.values[key] = [had, v]
  }
  layer(name: string, start: number, len: number, summary = ""): Layer {
    if (!this.detail) return NO_LAYER
    const l: Layer = { name, summary, start, len: Math.max(0, Math.min(len, this.b.length - start)), fields: [] }
    this.layers.push(l)
    return l
  }
}

const field = (l: Layer, name: string, value: string | number, start: number, len: number) => {
  if (l !== NO_LAYER) l.fields.push({ name, value: String(value), start, len })
}

/** Dissects one packet of a capture. */
export function dissect(no: number, time: number, data: Uint8Array, len: number, linktype: number, detail = false): Packet {
  const d = new Dissection(data, detail)
  const frame = d.layer("Frame", 0, data.length, `${len} bytes on wire, ${data.length} captured`)
  if (d.detail) field(frame, "Number", no, 0, 0)
  if (d.detail) field(frame, "Length on the wire", `${len} bytes`, 0, 0)
  if (d.detail) field(frame, "Captured", `${data.length} bytes`, 0, 0)
  d.add("frame.len", len)
  d.add("frame.number", no)
  d.add("frame", 1)
  d.proto = "Frame"
  d.info = `${len} bytes`
  try {
    if (linktype === LINK_ETHERNET) ethernet(d, 0)
    else if (linktype === LINK_RAW || linktype === LINK_RAW_OLD || linktype === LINK_IPV4 || linktype === LINK_IPV6) rawIp(d, 0)
    else if (linktype === LINK_SLL) cooked(d, 0, 16, 14)
    else if (linktype === LINK_SLL2) cooked(d, 0, 20, 0)
    else d.info = `Link type ${linktype}, not dissected`
  } catch {
    // A malformed packet keeps what was dissected before it.
    d.truncated = true
  }
  return { no, time, rel: 0, caplen: data.length, len, data, linktype, src: d.src, dst: d.dst, proto: d.proto, info: d.info, truncated: d.truncated, values: d.values, layers: d.layers } as Packet & { layers: Layer[] }
}

/** A packet's layers and fields, dissected again on demand: reading a file keeps only summaries. */
export function packetLayers(p: Packet): Layer[] {
  return (dissect(p.no, p.time, p.data, p.len, p.linktype, true) as Packet & { layers: Layer[] }).layers
}

/** Fields a filter may ask that are made of others, so a packet does not keep them twice. */
const ALIASES: Record<string, string[]> = {
  "eth.addr": ["eth.src", "eth.dst"],
  "ip.addr": ["ip.src", "ip.dst"],
  "ipv6.addr": ["ipv6.src", "ipv6.dst"],
  "tcp.port": ["tcp.srcport", "tcp.dstport"],
  "udp.port": ["udp.srcport", "udp.dstport"],
  port: ["tcp.srcport", "tcp.dstport", "udp.srcport", "udp.dstport"],
}
let FLAG_BITS: Record<string, number> | null = null
const flagBits = () => (FLAG_BITS ??= Object.fromEntries(TCP_FLAGS.map(([bit, n]) => [`tcp.flags.${n.toLowerCase()}`, bit])))

/** A value of the filter's as a list, the made-up ones (ip.addr, tcp.port, tcp.flags.syn, ...) included. */
export function valuesOf(p: Packet, key: string): FilterValue[] {
  const alias = ALIASES[key]
  if (alias) return alias.flatMap((k) => valuesOf(p, k))
  const bit = flagBits()[key]
  if (bit !== undefined) {
    const f = p.values["tcp.flags"]
    return typeof f === "number" ? [f & bit ? 1 : 0] : []
  }
  const v = p.values[key]
  return v === undefined ? [] : Array.isArray(v) ? v : [v]
}

function rawIp(d: Dissection, at: number) {
  if (!d.has(at, 1)) return
  const v = d.u8(at) >> 4
  if (v === 4) ip4(d, at)
  else if (v === 6) ip6(d, at)
}

function cooked(d: Dissection, at: number, hlen: number, typeAt: number) {
  if (!d.has(at, hlen)) return
  const l = d.layer("Linux cooked capture", at, hlen)
  const type = d.u16(at + typeAt)
  if (d.detail) field(l, "Protocol", `${ETHERTYPES[type] ?? "0x" + type.toString(16).padStart(4, "0")}`, at + typeAt, 2)
  l.summary = ETHERTYPES[type] ?? ""
  etherPayload(d, at + hlen, type)
}

function ethernet(d: Dissection, at: number) {
  if (!d.has(at, 14)) return
  const l = d.layer("Ethernet II", at, 14)
  const dst = mac(d.b, at)
  const src = mac(d.b, at + 6)
  if (d.detail) field(l, "Destination", dst, at, 6)
  if (d.detail) field(l, "Source", src, at + 6, 6)
  d.add("eth.dst", dst)
  d.add("eth.src", src)
  d.add("eth", 1)
  d.src = src
  d.dst = dst
  d.proto = "Ethernet"
  let type = d.u16(at + 12)
  if (d.detail) field(l, "Type", `${ETHERTYPES[type] ?? "unknown"} (0x${type.toString(16).padStart(4, "0")})`, at + 12, 2)
  l.summary = `Src: ${src}, Dst: ${dst}`
  at += 14
  // 802.1Q and 802.1ad tags, any number of them.
  while ((type === 0x8100 || type === 0x88a8) && d.has(at, 4)) {
    const tci = d.u16(at)
    const id = tci & 0x0fff
    const v = d.layer(type === 0x88a8 ? "802.1ad service VLAN" : "802.1Q Virtual LAN", at, 4, `ID: ${id}`)
    if (d.detail) field(v, "Priority", tci >> 13, at, 2)
    if (d.detail) field(v, "ID", id, at, 2)
    d.add("vlan.id", id)
    d.add("vlan", 1)
    type = d.u16(at + 2)
    if (d.detail) field(v, "Type", `${ETHERTYPES[type] ?? "unknown"} (0x${type.toString(16).padStart(4, "0")})`, at + 2, 2)
    at += 4
  }
  etherPayload(d, at, type)
}

function etherPayload(d: Dissection, at: number, type: number) {
  if (type === 0x0800) ip4(d, at)
  else if (type === 0x86dd) ip6(d, at)
  else if (type === 0x0806) arp(d, at)
  else if (ETHERTYPES[type]) {
    d.proto = ETHERTYPES[type]
    d.info = ETHERTYPES[type]
  }
}

function arp(d: Dissection, at: number) {
  if (!d.has(at, 28)) return
  const l = d.layer("Address Resolution Protocol", at, 28)
  const op = d.u16(at + 6)
  const smac = mac(d.b, at + 8)
  const sip = ipv4(d.b, at + 14)
  const tip = ipv4(d.b, at + 24)
  if (d.detail) field(l, "Opcode", op === 1 ? "request (1)" : op === 2 ? "reply (2)" : op, at + 6, 2)
  if (d.detail) field(l, "Sender MAC", smac, at + 8, 6)
  if (d.detail) field(l, "Sender IP", sip, at + 14, 4)
  if (d.detail) field(l, "Target MAC", mac(d.b, at + 18), at + 18, 6)
  if (d.detail) field(l, "Target IP", tip, at + 24, 4)
  d.add("arp", 1)
  d.add("arp.opcode", op)
  d.proto = "ARP"
  d.info = op === 1 ? `Who has ${tip}? Tell ${sip}` : op === 2 ? `${sip} is at ${smac}` : `Opcode ${op}`
  l.summary = op === 1 ? "request" : op === 2 ? "reply" : String(op)
}

function ip4(d: Dissection, at: number) {
  if (!d.has(at, 20)) return
  const ihl = (d.u8(at) & 0x0f) * 4
  const total = d.u16(at + 2)
  const id = d.u16(at + 4)
  const flags = d.u16(at + 6)
  const ttl = d.u8(at + 8)
  const proto = d.u8(at + 9)
  const src = ipv4(d.b, at + 12)
  const dst = ipv4(d.b, at + 16)
  const l = d.layer("Internet Protocol Version 4", at, ihl, `Src: ${src}, Dst: ${dst}`)
  if (d.detail) field(l, "Header length", `${ihl} bytes`, at, 1)
  if (d.detail) field(l, "Differentiated services", `DSCP ${d.u8(at + 1) >> 2}, ECN ${d.u8(at + 1) & 3}`, at + 1, 1)
  if (d.detail) field(l, "Total length", total, at + 2, 2)
  if (d.detail) field(l, "Identification", `0x${id.toString(16).padStart(4, "0")} (${id})`, at + 4, 2)
  const df = (flags & 0x4000) !== 0
  const mf = (flags & 0x2000) !== 0
  const offset = (flags & 0x1fff) * 8
  if (d.detail) field(l, "Flags", [df && "Don't fragment", mf && "More fragments"].filter(Boolean).join(", ") || "none", at + 6, 2)
  if (d.detail) field(l, "Fragment offset", offset, at + 6, 2)
  if (d.detail) field(l, "Time to live", ttl, at + 8, 1)
  if (d.detail) field(l, "Protocol", `${IP_PROTOS[proto] ?? "unknown"} (${proto})`, at + 9, 1)
  if (d.detail) field(l, "Header checksum", `0x${d.u16(at + 10).toString(16).padStart(4, "0")}`, at + 10, 2)
  if (d.detail) field(l, "Source", src, at + 12, 4)
  if (d.detail) field(l, "Destination", dst, at + 16, 4)
  d.add("ip", 1)
  d.add("ip.src", src)
  d.add("ip.dst", dst)
  d.add("ip.ttl", ttl)
  d.add("ip.proto", proto)
  d.add("ip.id", id)
  d.src = src
  d.dst = dst
  d.proto = "IPv4"
  d.info = `${IP_PROTOS[proto] ?? `protocol ${proto}`}`
  if (offset > 0) {
    d.info = `Fragment of ${IP_PROTOS[proto] ?? proto}, offset ${offset}`
    d.add("ip.fragment", 1)
    return
  }
  transport(d, at + ihl, proto, total - ihl, 4)
}

function ip6(d: Dissection, at: number) {
  if (!d.has(at, 40)) return
  const plen = d.u16(at + 4)
  let next = d.u8(at + 6)
  const hop = d.u8(at + 7)
  const src = ipv6(d.b, at + 8)
  const dst = ipv6(d.b, at + 24)
  const l = d.layer("Internet Protocol Version 6", at, 40, `Src: ${src}, Dst: ${dst}`)
  const vtf = d.u32(at)
  if (d.detail) field(l, "Traffic class", `DSCP ${(vtf >>> 22) & 0x3f}, ECN ${(vtf >>> 20) & 3}`, at, 2)
  if (d.detail) field(l, "Flow label", `0x${(vtf & 0xfffff).toString(16).padStart(5, "0")}`, at + 1, 3)
  if (d.detail) field(l, "Payload length", plen, at + 4, 2)
  if (d.detail) field(l, "Next header", `${IP_PROTOS[next] ?? "unknown"} (${next})`, at + 6, 1)
  if (d.detail) field(l, "Hop limit", hop, at + 7, 1)
  if (d.detail) field(l, "Source", src, at + 8, 16)
  if (d.detail) field(l, "Destination", dst, at + 24, 16)
  d.add("ipv6", 1)
  d.add("ipv6.src", src)
  d.add("ipv6.dst", dst)
  d.add("ip.src", src)
  d.add("ip.dst", dst)
  d.add("ipv6.hlim", hop)
  d.src = src
  d.dst = dst
  d.proto = "IPv6"
  d.info = IP_PROTOS[next] ?? `next header ${next}`
  let p = at + 40
  let left = plen
  // Extension headers: hop-by-hop, routing, destination options; a fragment stops here.
  while ((next === 0 || next === 43 || next === 60 || next === 44) && d.has(p, 8)) {
    if (next === 44) {
      d.info = "IPv6 fragment"
      d.add("ipv6.fragment", 1)
      return
    }
    const elen = (d.u8(p + 1) + 1) * 8
    const e = d.layer(next === 0 ? "Hop-by-hop options" : next === 43 ? "Routing header" : "Destination options", p, elen)
    if (d.detail) field(e, "Next header", d.u8(p), p, 1)
    next = d.u8(p)
    p += elen
    left -= elen
  }
  transport(d, p, next, left, 6)
}

function transport(d: Dissection, at: number, proto: number, length: number, family: 4 | 6) {
  if (proto === 6) tcp(d, at, length)
  else if (proto === 17) udp(d, at, length)
  else if (proto === 1 && family === 4) icmp(d, at, false)
  else if (proto === 58) icmp(d, at, true)
  else if (IP_PROTOS[proto]) {
    d.proto = IP_PROTOS[proto]
    d.add(IP_PROTOS[proto].toLowerCase(), 1)
  }
}

const TCP_FLAGS: [number, string][] = [
  [0x100, "AE"],
  [0x80, "CWR"],
  [0x40, "ECE"],
  [0x20, "URG"],
  [0x10, "ACK"],
  [0x08, "PSH"],
  [0x04, "RST"],
  [0x02, "SYN"],
  [0x01, "FIN"],
]

function tcp(d: Dissection, at: number, length: number) {
  d.proto = "TCP"
  d.add("tcp", 1)
  if (!d.has(at, 14)) {
    if (d.has(at, 4)) ports(d, "tcp", at)
    d.info = "TCP (cut short)"
    return
  }
  const sport = d.u16(at)
  const dport = d.u16(at + 2)
  const seq = d.u32(at + 4)
  const ack = d.u32(at + 8)
  const hlen = (d.u8(at + 12) >> 4) * 4
  const flags = d.u16(at + 12) & 0x1ff
  const set = TCP_FLAGS.filter(([bit]) => flags & bit).map(([, n]) => n)
  const l = d.layer("Transmission Control Protocol", at, hlen, `Src Port: ${sport}, Dst Port: ${dport}`)
  if (d.detail) field(l, "Source port", sport, at, 2)
  if (d.detail) field(l, "Destination port", dport, at + 2, 2)
  if (d.detail) field(l, "Sequence number", seq, at + 4, 4)
  if (d.detail) field(l, "Acknowledgment number", ack, at + 8, 4)
  if (d.detail) field(l, "Header length", `${hlen} bytes`, at + 12, 1)
  if (d.detail) field(l, "Flags", set.join(", ") || "none", at + 12, 2)
  ports(d, "tcp", at)
  d.add("tcp.flags", flags)
  const payload = Math.max(0, length - hlen)
  d.add("tcp.len", payload)
  let win = 0
  if (d.has(at, 16)) {
    win = d.u16(at + 14)
    if (d.detail) field(l, "Window", win, at + 14, 2)
    d.add("tcp.window_size", win)
  }
  // MSS, window scale and SACK permitted among the options, as far as they were captured.
  const opts: string[] = []
  for (let o = at + 20; o < at + hlen && o < d.b.length; ) {
    const kind = d.u8(o)
    if (kind === 0) break
    if (kind === 1) {
      o++
      continue
    }
    const olen = d.u8(o + 1)
    if (!olen || o + olen > d.b.length) break
    if (kind === 2 && olen === 4) opts.push(`MSS=${d.u16(o + 2)}`)
    else if (kind === 3 && olen === 3) opts.push(`WS=${1 << d.u8(o + 2)}`)
    else if (kind === 4) opts.push("SACK_PERM")
    o += olen
  }
  if (opts.length) field(l, "Options", opts.join(" "), at + 20, Math.max(0, hlen - 20))
  d.info = `${sport} → ${dport} [${set.join(", ")}] Seq=${seq}${flags & 0x10 ? ` Ack=${ack}` : ""} Win=${win} Len=${payload}${opts.length ? " " + opts.join(" ") : ""}`
  if ((sport === 53 || dport === 53) && payload > 2) dns(d, at + hlen + 2, true)
}

function ports(d: Dissection, p: "tcp" | "udp", at: number) {
  const sport = d.u16(at)
  const dport = d.u16(at + 2)
  d.add(`${p}.srcport`, sport)
  d.add(`${p}.dstport`, dport)
}

function udp(d: Dissection, at: number, length: number) {
  d.proto = "UDP"
  d.add("udp", 1)
  if (!d.has(at, 8)) {
    if (d.has(at, 4)) ports(d, "udp", at)
    d.info = "UDP (cut short)"
    return
  }
  const sport = d.u16(at)
  const dport = d.u16(at + 2)
  const ulen = d.u16(at + 4)
  const l = d.layer("User Datagram Protocol", at, 8, `Src Port: ${sport}, Dst Port: ${dport}`)
  if (d.detail) field(l, "Source port", sport, at, 2)
  if (d.detail) field(l, "Destination port", dport, at + 2, 2)
  if (d.detail) field(l, "Length", ulen, at + 4, 2)
  if (d.detail) field(l, "Checksum", `0x${d.u16(at + 6).toString(16).padStart(4, "0")}`, at + 6, 2)
  ports(d, "udp", at)
  const payload = Math.max(0, Math.min(ulen, length) - 8)
  d.add("udp.length", ulen)
  d.info = `${sport} → ${dport} Len=${payload}`
  if (sport === 53 || dport === 53 || sport === 5353 || dport === 5353) dns(d, at + 8, false)
}

function icmp(d: Dissection, at: number, six: boolean) {
  const name = six ? "ICMPv6" : "ICMP"
  d.proto = name
  d.add(name.toLowerCase(), 1)
  if (!d.has(at, 4)) return
  const type = d.u8(at)
  const code = d.u8(at + 1)
  const label = (six ? ICMP6_TYPES : ICMP_TYPES)[type] ?? `Type ${type}`
  const l = d.layer(six ? "Internet Control Message Protocol v6" : "Internet Control Message Protocol", at, 8, label)
  if (d.detail) field(l, "Type", `${type} (${label})`, at, 1)
  if (d.detail) field(l, "Code", code, at + 1, 1)
  if (d.detail) field(l, "Checksum", `0x${d.u16(at + 2).toString(16).padStart(4, "0")}`, at + 2, 2)
  d.add(`${name.toLowerCase()}.type`, type)
  d.add(`${name.toLowerCase()}.code`, code)
  d.info = label
  const echo = six ? type === 128 || type === 129 : type === 0 || type === 8
  if (echo && d.has(at, 8)) {
    const id = d.u16(at + 4)
    const seq = d.u16(at + 6)
    if (d.detail) field(l, "Identifier", id, at + 4, 2)
    if (d.detail) field(l, "Sequence", seq, at + 6, 2)
    d.info = `${label} id=0x${id.toString(16).padStart(4, "0")}, seq=${seq}`
  } else if (code) d.info = `${label} (code ${code})`
}

/** A DNS name at `at`, compression followed; and where it ends in place. Null when cut short. */
function dnsName(b: Uint8Array, base: number, at: number): [string, number] | null {
  const labels: string[] = []
  let end = -1
  let jumps = 0
  let i = at
  while (i < b.length) {
    const n = b[i]
    if (n === 0) {
      if (end < 0) end = i + 1
      return [labels.join(".") || ".", end]
    }
    if ((n & 0xc0) === 0xc0) {
      if (i + 1 >= b.length || ++jumps > 16) return null
      if (end < 0) end = i + 2
      i = base + (((n & 0x3f) << 8) | b[i + 1])
      continue
    }
    if (i + 1 + n > b.length) return null
    labels.push(String.fromCharCode(...b.subarray(i + 1, i + 1 + n)))
    i += 1 + n
  }
  return null
}

function dns(d: Dissection, at: number, overTcp: boolean) {
  if (!d.has(at, 12)) {
    d.proto = "DNS"
    d.add("dns", 1)
    return
  }
  const b = d.b
  const id = d.u16(at)
  const flags = d.u16(at + 2)
  const response = (flags & 0x8000) !== 0
  const rcode = flags & 0x0f
  const qd = d.u16(at + 4)
  const an = d.u16(at + 6)
  const l = d.layer(`Domain Name System (${response ? "response" : "query"})`, at, b.length - at)
  if (d.detail) field(l, "Transaction ID", `0x${id.toString(16).padStart(4, "0")}`, at, 2)
  if (d.detail) field(l, "Flags", `${response ? "Response" : "Query"}${response ? `, rcode ${rcode}` : ""}`, at + 2, 2)
  if (d.detail) field(l, "Questions", qd, at + 4, 2)
  if (d.detail) field(l, "Answers", an, at + 6, 2)
  d.proto = "DNS"
  d.add("dns", 1)
  d.add("dns.id", id)
  d.add("dns.flags.response", response ? 1 : 0)
  d.add("dns.flags.rcode", rcode)
  let p = at + 12
  let qname = ""
  let qtype = ""
  if (qd >= 1) {
    const q = dnsName(b, at, p)
    if (q && q[1] + 4 <= b.length) {
      qname = q[0]
      qtype = DNS_TYPES[d.u16(q[1])] ?? String(d.u16(q[1]))
      if (d.detail) field(l, "Query", `${qname}: type ${qtype}`, p, q[1] + 4 - p)
      d.add("dns.qry.name", qname)
      d.add("dns.qry.type", qtype)
      p = q[1] + 4
    } else d.truncated = true
  }
  const answers: string[] = []
  for (let i = 0; i < an && response; i++) {
    const r = dnsName(b, at, p)
    if (!r || r[1] + 10 > b.length) {
      d.truncated = true
      break
    }
    const type = d.u16(r[1])
    const rdlen = d.u16(r[1] + 8)
    const rd = r[1] + 10
    if (rd + rdlen > b.length) {
      d.truncated = true
      break
    }
    let value = ""
    if (type === 1 && rdlen === 4) value = ipv4(b, rd)
    else if (type === 28 && rdlen === 16) value = ipv6(b, rd)
    else if (type === 5) value = dnsName(b, at, rd)?.[0] ?? ""
    const t = DNS_TYPES[type] ?? String(type)
    answers.push(`${t} ${value}`.trim())
    if (d.detail) field(l, "Answer", `${r[0]}: type ${t}${value ? `, ${value}` : ""}`, p, rd + rdlen - p)
    if (value) d.add("dns.a", value)
    p = rd + rdlen
  }
  const kind = response ? "Standard query response" : "Standard query"
  d.info = `${kind} 0x${id.toString(16).padStart(4, "0")}${response && rcode ? ` rcode ${rcode}` : ""} ${qtype} ${qname}${answers.length ? " " + answers.join(" ") : ""}`.trim()
  l.summary = qname
  void overTcp
}

// ---------------------------------------------------------------------------------------------
// Helpers for the views.

/** A packet's bytes as hex dump rows of 16: offset, hex pairs, printable text. */
export function hexRows(b: Uint8Array): { offset: string; bytes: number[] }[] {
  const rows: { offset: string; bytes: number[] }[] = []
  for (let i = 0; i < b.length; i += 16) rows.push({ offset: i.toString(16).padStart(4, "0"), bytes: Array.from(b.subarray(i, i + 16)) })
  return rows
}

export const printable = (n: number) => (n >= 0x20 && n < 0x7f ? String.fromCharCode(n) : ".")
