// Run with `npm test` (node:test, types stripped; no dependency).
import assert from "node:assert/strict"
import { test } from "node:test"

import { customRange, PRESETS, rangeQuery, refreshFor, selectValue, spanMs, tickOptions, toLocalInput } from "./time-range.ts"

test("a window is the last minutes or a range, as the route takes it (#176)", () => {
  assert.equal(rangeQuery({ kind: "last", minutes: 1440 }), "minutes=1440")
  assert.equal(rangeQuery({ kind: "between", from: "2026-12-01T00:00:00.000Z", to: "2026-12-02T00:00:00.000Z" }), "from=2026-12-01T00%3A00%3A00.000Z&to=2026-12-02T00%3A00%3A00.000Z")
  assert.equal(spanMs({ kind: "between", from: "2026-12-01T00:00:00Z", to: "2026-12-02T00:00:00Z" }), 86_400_000)
  assert.deepEqual(PRESETS.map((p) => p.label), ["15 min", "1 h", "6 h", "24 h", "7 d", "30 d", "90 d", "1 y"])
})

test("live windows refresh, faster up to a day; a range by hand does not (#176)", () => {
  assert.equal(refreshFor({ kind: "last", minutes: 60 }), 5_000)
  assert.equal(refreshFor({ kind: "last", minutes: 30 * 1440 }), 60_000)
  assert.equal(refreshFor({ kind: "between", from: "a", to: "b" }), 0)
  assert.equal(selectValue({ kind: "last", minutes: 10080 }), "10080")
  assert.equal(selectValue({ kind: "last", minutes: 42 }), "custom")
  assert.equal(selectValue({ kind: "between", from: "a", to: "b" }), "custom")
})

test("the axis says the time, then the day and time, then the day (#176)", () => {
  assert.deepEqual(Object.keys(tickOptions(3_600_000)), ["hour", "minute"])
  assert.deepEqual(Object.keys(tickOptions(3 * 86_400_000)), ["day", "month", "hour", "minute"])
  assert.deepEqual(Object.keys(tickOptions(30 * 86_400_000)), ["day", "month"])
})

test("a range typed by hand is checked (#176)", () => {
  const now = new Date("2026-12-29T12:00:00Z")
  const r = customRange("2026-12-01T00:00", "2026-12-02T00:00", now)
  assert.ok("kind" in r && r.kind === "between" && Date.parse(r.to) - Date.parse(r.from) === 86_400_000)
  const future = customRange(toLocalInput(new Date(now.getTime() - 3_600_000)), "2027-01-10T00:00", now)
  assert.ok("kind" in future && future.kind === "between" && future.to === now.toISOString(), "the end is at most now")
  assert.deepEqual(customRange("2026-12-02T00:00", "2026-12-01T00:00", now), { error: "The start must be before the end" })
  assert.deepEqual(customRange("2025-01-01T00:00", "2025-01-02T00:00", now), { error: "The history goes back {n} days" })
  assert.deepEqual(customRange("", "2026-12-01T00:00", now), { error: "Type a start and an end" })
  assert.equal(toLocalInput(new Date(2026, 0, 5, 7, 3)), "2026-01-05T07:03")
})
