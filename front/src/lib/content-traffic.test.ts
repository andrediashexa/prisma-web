// Run with `npm test` (node:test, types stripped; no dependency).
import assert from "node:assert/strict"
import { test } from "node:test"

import { slices, trafficBytes, type TrafficRow } from "./content-traffic.ts"

const row = (id: string | null, name: string | null, i: number, o = 0): TrafficRow => ({ content_id: id, key: null, name, color: "#123456", shared: false, bytes_in: i, bytes_out: o })

test("the donut's slices: the largest first, the small ones together, other last (#141)", () => {
  const rows = [row("g", "Google", 4000), row(null, null, 2000), row("n", "Netflix", 3000, 50), row("s", "Small", 5), row("t", "Tiny", 4)]
  const r = slices(rows, "in")
  assert.equal(r.total, 9009)
  assert.equal(r.identified, 7009)
  assert.deepEqual(r.slices.map((s) => s.id), ["g", "n", "rest", "other"])
  assert.equal(r.slices[2].bytes, 9)
  assert.ok(Math.abs(r.slices[0].share - 4000 / 9009) < 1e-9)
  const up = slices(rows, "out")
  assert.deepEqual(up.slices.map((s) => s.id), ["n"])
  assert.equal(slices([], "in").total, 0)
})

test("traffic reads in decimal units (#141)", () => {
  assert.equal(trafficBytes(15_200_000_000), "15.2 GB")
  assert.equal(trafficBytes(999), "999 B")
  assert.equal(trafficBytes(123_456_000_000_000), "123 TB")
  assert.equal(trafficBytes(1_500_000, "pt-BR"), "1,5 MB")
})
