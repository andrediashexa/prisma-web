// Run with `npm test` (node:test, types stripped; no dependency).
import assert from "node:assert/strict"
import { test } from "node:test"

import { latencyTitle } from "./latency.ts"

test("the badge's title says the round trip, then the status read and its slowest call (#112)", () => {
  assert.equal(latencyTitle({ latency_ms: 13, status_read_ms: 642, slowest_call: "GetSystem" }), "Round trip 13 ms. The status read took 642 ms; GetSystem answered last.")
  assert.equal(latencyTitle({ latency_ms: 13 }), "Round trip 13 ms.", "a back end before 0.59.2")
  assert.equal(latencyTitle({ latency_ms: null, status_read_ms: null }), undefined)
})
