/**
 * An example capture for the packet viewer (#136): a subscriber resolving a name, opening a TLS
 * connection, pinging, a game's UDP behind a VLAN, an ARP and IPv6 - documentation addresses only.
 * Also what the unit tests read. Pure.
 */

const SUB = [100, 64, 0, 10]
const SUB_MAC = [0x02, 0x00, 0x00, 0x00, 0x00, 0x0a]
const GW_MAC = [0x02, 0x00, 0x00, 0x00, 0x00, 0x01]
const DNS_SERVER = [192, 0, 2, 53]
const WEB = [203, 0, 113, 80]
const GAME = [198, 51, 100, 20]

const u16 = (n: number) => [n >> 8, n & 0xff]
const u32 = (n: number) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]

function checksum(b: number[]): number {
  let s = 0
  for (let i = 0; i < b.length; i += 2) s += (b[i] << 8) | (b[i + 1] ?? 0)
  while (s > 0xffff) s = (s & 0xffff) + (s >>> 16)
  return ~s & 0xffff
}

function eth(dst: number[], src: number[], type: number, payload: number[], vlan?: number): number[] {
  return [...dst, ...src, ...(vlan !== undefined ? [0x81, 0x00, ...u16(vlan), ...u16(type)] : u16(type)), ...payload]
}

function ip4(src: number[], dst: number[], proto: number, payload: number[], id: number): number[] {
  const h = [0x45, 0, ...u16(20 + payload.length), ...u16(id), 0x40, 0, 64, proto, 0, 0, ...src, ...dst]
  const c = checksum(h)
  h[10] = c >> 8
  h[11] = c & 0xff
  return [...h, ...payload]
}

function ip6(src: number[], dst: number[], next: number, payload: number[]): number[] {
  return [0x60, 0, 0, 0, ...u16(payload.length), next, 64, ...src, ...dst, ...payload]
}

function udp(sport: number, dport: number, payload: number[]): number[] {
  return [...u16(sport), ...u16(dport), ...u16(8 + payload.length), 0, 0, ...payload]
}

function tcp(sport: number, dport: number, seq: number, ack: number, flags: number, opts: number[] = [], payload: number[] = []): number[] {
  const hlen = 20 + opts.length
  return [...u16(sport), ...u16(dport), ...u32(seq), ...u32(ack), (hlen / 4) << 4, flags, ...u16(64240), 0, 0, 0, 0, ...opts, ...payload]
}

const name = (n: string) => [...n.split(".").flatMap((l) => [l.length, ...Array.from(l, (c) => c.charCodeAt(0))]), 0]

function dnsQuery(id: number, q: string, type: number): number[] {
  return [...u16(id), 0x01, 0x00, 0, 1, 0, 0, 0, 0, 0, 0, ...name(q), ...u16(type), 0, 1]
}

function dnsAnswer(id: number, q: string, cname: string, addr: number[]): number[] {
  const head = [...u16(id), 0x81, 0x80, 0, 1, 0, 2, 0, 0, 0, 0, ...name(q), 0, 1, 0, 1]
  const target = name(cname)
  const cnameAt = head.length + 12
  return [...head, 0xc0, 12, 0, 5, 0, 1, ...u32(300), ...u16(target.length), ...target, 0xc0 | (cnameAt >> 8), cnameAt & 0xff, 0, 1, 0, 1, ...u32(60), 0, 4, ...addr]
}

function icmpEcho(type: number, id: number, seq: number): number[] {
  const m = [type, 0, 0, 0, ...u16(id), ...u16(seq), ...Array.from({ length: 16 }, (_, i) => 0x61 + i)]
  const c = checksum(m)
  m[2] = c >> 8
  m[3] = c & 0xff
  return m
}

const V6_SUB = [0x20, 0x01, 0x0d, 0xb8, 0, 0x10, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x0a]
const V6_WEB = [0x20, 0x01, 0x0d, 0xb8, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0x04, 0x43]

/** The frames, each with its offset in microseconds from the start. */
export function sampleFrames(): { us: number; frame: number[] }[] {
  const syn = [2, 4, ...u16(1460), 1, 3, 3, 7, 4, 2, 1, 1]
  return [
    { us: 0, frame: eth([0xff, 0xff, 0xff, 0xff, 0xff, 0xff], SUB_MAC, 0x0806, [0, 1, 8, 0, 6, 4, 0, 1, ...SUB_MAC, ...SUB, 0, 0, 0, 0, 0, 0, 100, 64, 0, 1]) },
    { us: 1_200, frame: eth(GW_MAC, SUB_MAC, 0x0800, ip4(SUB, DNS_SERVER, 17, udp(51000, 53, dnsQuery(0x1a2b, "www.example.com", 1)), 1)) },
    { us: 9_800, frame: eth(SUB_MAC, GW_MAC, 0x0800, ip4(DNS_SERVER, SUB, 17, udp(53, 51000, dnsAnswer(0x1a2b, "www.example.com", "edge.example.net", WEB)), 2)) },
    { us: 10_500, frame: eth(GW_MAC, SUB_MAC, 0x0800, ip4(SUB, WEB, 6, tcp(52344, 443, 1000, 0, 0x02, syn), 3)) },
    { us: 31_700, frame: eth(SUB_MAC, GW_MAC, 0x0800, ip4(WEB, SUB, 6, tcp(443, 52344, 5000, 1001, 0x12, syn), 4)) },
    { us: 31_900, frame: eth(GW_MAC, SUB_MAC, 0x0800, ip4(SUB, WEB, 6, tcp(52344, 443, 1001, 5001, 0x10), 5)) },
    { us: 32_400, frame: eth(GW_MAC, SUB_MAC, 0x0800, ip4(SUB, WEB, 6, tcp(52344, 443, 1001, 5001, 0x18, [], [0x16, 0x03, 0x01, 0x00, 0x20, ...Array(32).fill(0)]), 6)) },
    { us: 50_000, frame: eth(GW_MAC, SUB_MAC, 0x0800, ip4(SUB, GAME, 1, icmpEcho(8, 0x0042, 1), 7)) },
    { us: 68_300, frame: eth(SUB_MAC, GW_MAC, 0x0800, ip4(GAME, SUB, 1, icmpEcho(0, 0x0042, 1), 8)) },
    { us: 100_000, frame: eth(GW_MAC, SUB_MAC, 0x0800, ip4(SUB, GAME, 17, udp(27005, 27015, Array(24).fill(0x11)), 9), 3001) },
    { us: 116_000, frame: eth(SUB_MAC, GW_MAC, 0x0800, ip4(GAME, SUB, 17, udp(27015, 27005, Array(48).fill(0x22)), 10), 3001) },
    { us: 200_000, frame: eth(GW_MAC, SUB_MAC, 0x86dd, ip6(V6_SUB, V6_WEB, 6, tcp(40100, 443, 7000, 0, 0x02, syn))) },
    { us: 221_000, frame: eth(GW_MAC, SUB_MAC, 0x0800, ip4(SUB, WEB, 6, tcp(52344, 443, 1038, 5001, 0x04), 11)) },
  ]
}

/** The example as a classic pcap file (microseconds, little-endian, Ethernet). */
export function samplePcap(start = 1_797_600_000): Uint8Array {
  const le32 = (n: number) => [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff]
  const out: number[] = [0xd4, 0xc3, 0xb2, 0xa1, 2, 0, 4, 0, 0, 0, 0, 0, 0, 0, 0, 0, ...le32(65535), ...le32(1)]
  for (const { us, frame } of sampleFrames()) {
    out.push(...le32(start + Math.floor(us / 1e6)), ...le32(us % 1_000_000), ...le32(frame.length), ...le32(frame.length), ...frame)
  }
  return new Uint8Array(out)
}
