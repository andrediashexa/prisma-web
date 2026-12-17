// Run with `npm test` (node:test, types stripped; no dependency).
import assert from "node:assert/strict"
import { test } from "node:test"

import { dropShare, dropSummary, worthALook } from "./interface-drops.ts"

const wan = {
  name: "wan0",
  received: 10_000_000,
  drops: 1_250,
  own_drops: 1_250,
  reasons: [
    { node: "bpa-out2in", label: "aimed at a block nobody holds", count: 875, verdict: "expected" },
    { node: "ethernet-input", label: "unknown ethernet type", count: 250, verdict: "look" },
  ],
  explained: 1_125,
  unexplained: 125,
  over: 0,
}

test("an interface's drops read as a share of what it received (#115)", () => {
  assert.equal(dropShare(1_250, 10_000_000), "0.0125%")
  assert.equal(dropShare(1, 10_000_000_000), "< 0.0001%")
  assert.equal(dropShare(5, 0), "")
  assert.equal(dropShare(0, 100), "")
})

test("the summary says what it dropped, its own part and what no counter explains (#115)", () => {
  assert.equal(dropSummary(wan), "1,250 dropped (0.0125% of received) · 125 no counter explains")
  const parent = { ...wan, name: "lan0", drops: 52, own_drops: 12, reasons: [], explained: 12, unexplained: 0, received: 0 }
  assert.equal(dropSummary(parent), "52 dropped · 12 its own")
  assert.equal(dropSummary({ ...wan, unexplained: 0, over: 9 }), "1,250 dropped (0.0125% of received) · the reasons add 9 more than it counted")
})

test("a reason rated look makes the interface worth a look (#115)", () => {
  assert.ok(worthALook(wan))
  assert.ok(!worthALook({ ...wan, reasons: [wan.reasons[0]] }))
  assert.ok(!worthALook({ ...wan, reasons: [{ ...wan.reasons[1], count: 0 }] }))
})
