// Run with `npm test` (node:test, types stripped; no dependency).
import assert from "node:assert/strict"
import { test } from "node:test"

import { fillOf, protocolsOf, ranked, refused, splitsProtocols } from "./cgnat-top.ts"

const sub = (subscriber: string, ports_used: number, refusals = 0) => ({ subscriber, pool: "RFC6598", ports_used, ports_total: 2048, percent_full: 0, blocks: 8, refusals })

test("the heaviest port users come first, each with its place (#128)", () => {
  const rows = ranked({ subscribers: [sub("100.64.0.3", 1930), sub("100.64.0.1", 2046, 4), sub("100.64.0.2", 2046)], holding_blocks: 1511, text: "" })
  assert.deepEqual(rows.map((r) => [r.place, r.subscriber]), [[1, "100.64.0.1"], [2, "100.64.0.2"], [3, "100.64.0.3"]])
  assert.equal(refused(rows), 1)
  assert.deepEqual(ranked(undefined), [])
})

test("how full a subscriber's blocks are (#128)", () => {
  assert.deepEqual(fillOf({ ports_used: 2048, ports_total: 2048 }), { pct: 100, tone: "full" })
  assert.equal(fillOf({ ports_used: 1900, ports_total: 2048 }).tone, "high")
  assert.equal(fillOf({ ports_used: 1000, ports_total: 2048 }).tone, "ok")
  assert.deepEqual(fillOf({ ports_used: 5, ports_total: 0 }), { pct: 0, tone: "ok" })
})

test("TCP and UDP apart from Prisma 0.162.13, nothing before (#172)", () => {
  assert.deepEqual(protocolsOf({ ports_tcp: 1900, ports_udp: 633 }), { tcp: 1900, udp: 633 })
  assert.deepEqual(protocolsOf({ ports_tcp: 0, ports_udp: 12 }), { tcp: 0, udp: 12 })
  assert.equal(protocolsOf({ ports_tcp: 0, ports_udp: 0 }), null)
  assert.equal(protocolsOf({}), null)
  assert.equal(splitsProtocols([{}, { ports_tcp: 3, ports_udp: 1 }]), true)
  assert.equal(splitsProtocols([{ ports_tcp: 0, ports_udp: 0 }]), false)
})
