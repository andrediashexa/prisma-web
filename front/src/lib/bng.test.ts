import assert from "node:assert/strict"
import { test } from "node:test"

import { formatKbit, formatPlan, historyErrors, historyQuery, NO_FILTERS, sessionIdError } from "./bng.ts"

test("a plan reads in the unit an operator sells it in", () => {
  assert.equal(formatKbit(300_000), "300 Mbit/s")
  assert.equal(formatKbit(1_500), "1.5 Mbit/s")
  assert.equal(formatKbit(512), "512 kbit/s")
  assert.equal(formatKbit(1_000_000), "1 Gbit/s")
  assert.equal(formatKbit(0), "no limit")
  assert.equal(formatPlan(300_000, 150_000), "300 Mbit/s down, 150 Mbit/s up")
  assert.equal(formatPlan(0, 0), "no limit")
})

test("a session id is 16 hexadecimal digits", () => {
  assert.equal(sessionIdError(""), null)
  assert.equal(sessionIdError("0a1b2c3d4e5f6071"), null)
  assert.ok(sessionIdError("0a1b"))
  assert.ok(sessionIdError("0a1b2c3d4e5f607z"))
})

test("the history's filters are checked, and only the ones given are asked", () => {
  assert.deepEqual(historyErrors(NO_FILTERS), {})
  const e = historyErrors({ ...NO_FILTERS, address: "alice", last: "5000", when: "at", time: "" })
  assert.deepEqual(Object.keys(e).sort(), ["address", "last", "time"])
  assert.deepEqual(historyErrors({ ...NO_FILTERS, address: "2001:db8:100::1" }), {})
  assert.ok(historyErrors({ ...NO_FILTERS, address: "100.64.0.300" }).address)
  assert.equal(historyQuery(NO_FILTERS), "")
  assert.equal(historyQuery({ ...NO_FILTERS, user: " alice ", when: "at", time: "1h", last: "10" }), "?user=alice&last=10&at=1h")
  assert.equal(historyQuery({ ...NO_FILTERS, address: "100.64.0.10", time: "2d" }), "?address=100.64.0.10&since=2d")
})
