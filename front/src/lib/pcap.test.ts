// Run with `npm test` (node:test, types stripped; no dependency).
import assert from "node:assert/strict"
import { test } from "node:test"

import { CaptureError, hexRows, ipv6, packetLayers, parseCapture, valuesOf } from "./pcap.ts"
import { compileFilter, FilterError, inPrefix } from "./pcap-filter.ts"
import { sampleFrames, samplePcap } from "./pcap-sample.ts"

test("a pcap is read and each packet dissected to the top (#136)", () => {
  const c = parseCapture(samplePcap())
  assert.equal(c.format, "pcap")
  assert.equal(c.linktype, 1)
  assert.equal(c.packets.length, sampleFrames().length)
  const [arp, q, r, syn, synack] = c.packets
  assert.equal(arp.proto, "ARP")
  assert.equal(arp.info, "Who has 100.64.0.1? Tell 100.64.0.10")
  assert.equal(q.proto, "DNS")
  assert.equal(q.info, "Standard query 0x1a2b A www.example.com")
  assert.equal(r.info, "Standard query response 0x1a2b A www.example.com CNAME edge.example.net A 203.0.113.80")
  assert.deepEqual([r.src, r.dst], ["192.0.2.53", "100.64.0.10"])
  assert.equal(syn.proto, "TCP")
  assert.equal(syn.info, "52344 → 443 [SYN] Seq=1000 Win=64240 Len=0 MSS=1460 WS=128 SACK_PERM")
  assert.match(synack.info, /^443 → 52344 \[ACK, SYN\] Seq=5000 Ack=1001/)
  assert.equal(c.packets[7].info, "Echo request id=0x0042, seq=1")
  assert.ok(Math.abs(c.packets[2].rel - 0.0098) < 1e-6)
  assert.deepEqual(packetLayers(syn).map((l) => l.name), ["Frame", "Ethernet II", "Internet Protocol Version 4", "Transmission Control Protocol"])
  assert.ok(packetLayers(r).at(-1)!.fields.some((f) => f.name === "Answer" && f.value.endsWith("203.0.113.80")))
})

test("VLAN, IPv6 and a capture cut short (#136)", () => {
  const c = parseCapture(samplePcap())
  const game = c.packets[9]
  assert.deepEqual(valuesOf(game, "vlan.id"), [3001])
  assert.equal(game.info, "27005 → 27015 Len=24")
  const six = c.packets[11]
  assert.equal(six.src, "2001:db8:10::a")
  assert.equal(six.dst, "2001:db8::443")
  // Headers only, as Prisma keeps them: 40 bytes of the DNS response.
  const r = c.packets[2]
  const short = parseCapture(rewrap(r.data.subarray(0, 60), r.len))
  assert.equal(short.packets[0].proto, "DNS")
  assert.equal(short.packets[0].truncated, true)
  assert.equal(ipv6(new Uint8Array(16), 0), "::")
})

test("pcapng and wrong files (#136)", () => {
  const ng = toPcapng(samplePcap())
  const c = parseCapture(ng)
  assert.equal(c.format, "pcapng")
  assert.equal(c.packets.length, sampleFrames().length)
  assert.equal(c.packets[1].info, "Standard query 0x1a2b A www.example.com")
  assert.ok(Math.abs(c.packets[1].rel - 0.0012) < 1e-6)
  assert.throws(() => parseCapture(new Uint8Array(30)), CaptureError)
  assert.throws(() => parseCapture(new Uint8Array(5)), CaptureError)
})

test("display filters (#136)", () => {
  const c = parseCapture(samplePcap())
  const count = (f: string) => c.packets.filter(compileFilter(f)).length
  assert.equal(count(""), 13)
  assert.equal(count("dns"), 2)
  assert.equal(count("tcp.port == 443"), 6)
  assert.equal(count("tcp.port == 443 and ip.addr == 2001:db8::443"), 1)
  assert.equal(count("tcp.flags.syn"), 3)
  assert.equal(count("tcp.flags.syn == 1 && !tcp.flags.ack"), 2)
  assert.equal(count("icmp or arp"), 3)
  assert.equal(count("not (tcp or udp)"), 3)
  assert.equal(count("ip.addr == 198.51.100.0/24"), 4)
  assert.equal(count("vlan.id == 3001"), 2)
  assert.equal(count('dns.qry.name contains "EXAMPLE"'), 2)
  assert.equal(count("frame.len > 100"), 1)
  assert.equal(count("frame.len >= 90"), 3)
  assert.equal(count("ip.dst != 100.64.0.10"), 8)
  assert.throws(() => compileFilter("tcp.port =="), FilterError)
  assert.throws(() => compileFilter("(tcp"), FilterError)
  assert.throws(() => compileFilter("tcp ) udp"), FilterError)
  assert.ok(inPrefix("2001:db8:10::a", "2001:db8::/32") && !inPrefix("2001:db9::1", "2001:db8::/32"))
  assert.ok(inPrefix("192.0.2.1", "0.0.0.0/0"))
})

test("the hex view (#136)", () => {
  const rows = hexRows(new Uint8Array(20).map((_, i) => i))
  assert.deepEqual(rows.map((r) => r.offset), ["0000", "0010"])
  assert.equal(rows[1].bytes.length, 4)
})

/** One packet in a pcap of its own. */
function rewrap(data: Uint8Array, len: number): Uint8Array {
  const le32 = (n: number) => [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff]
  return new Uint8Array([0xd4, 0xc3, 0xb2, 0xa1, 2, 0, 4, 0, ...Array(8).fill(0), ...le32(96), ...le32(1), ...le32(1), ...le32(0), ...le32(data.length), ...le32(len), ...data])
}

/** The same packets as pcapng: a section, an interface (microseconds), enhanced packet blocks. */
function toPcapng(pcap: Uint8Array): Uint8Array {
  const v = new DataView(pcap.buffer, pcap.byteOffset)
  const le32 = (n: number) => [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff]
  const block = (type: number, body: number[]) => {
    const pad = (4 - (body.length % 4)) % 4
    const len = 12 + body.length + pad
    return [...le32(type), ...le32(len), ...body, ...Array(pad).fill(0), ...le32(len)]
  }
  const out: number[] = [...block(0x0a0d0d0a, [...le32(0x1a2b3c4d), 1, 0, 0, 0, ...Array(8).fill(0xff)]), ...block(1, [1, 0, 0, 0, ...le32(65535)])]
  for (let at = 24; at + 16 <= pcap.length; ) {
    const us = v.getUint32(at, true) * 1e6 + v.getUint32(at + 4, true)
    const cap = v.getUint32(at + 8, true)
    const len = v.getUint32(at + 12, true)
    const hi = Math.floor(us / 2 ** 32)
    out.push(...block(6, [...le32(0), ...le32(hi), ...le32(us - hi * 2 ** 32), ...le32(cap), ...le32(len), ...pcap.subarray(at + 16, at + 16 + cap)]))
    at += 16 + cap
  }
  return new Uint8Array(out)
}
