// Run with `npm test` (node:test, types stripped; no dependency).
import assert from "node:assert/strict"
import { test } from "node:test"

import { formatPing, latencyLabel, latencyTitle } from "./latency.ts"

test("the badge shows the ping, as ping prints it (#120)", () => {
  assert.equal(formatPing(0.045), "0.045 ms")
  assert.equal(formatPing(1.234), "1.23 ms")
  assert.equal(formatPing(12.5), "12.5 ms")
  assert.equal(formatPing(143.2), "143 ms")
  assert.equal(latencyLabel({ latency_ms: 12.5 }), "12.5 ms")
  assert.equal(latencyLabel({ latency_ms: null }), "no ping")
})

test("the title says the ping, then the API and the status read with its slowest call (#120)", () => {
  assert.equal(
    latencyTitle({ latency_ms: 12.5, api_round_trip_ms: 28, status_read_ms: 642, slowest_call: "GetSystem" }),
    "Ping 12.5 ms. The API answers in 28 ms; the status read took 642 ms; GetSystem answered last.",
  )
  assert.equal(latencyTitle({ latency_ms: null, api_round_trip_ms: 28 }), "No ping: the router did not answer ICMP within a second. The API answers in 28 ms.")
  assert.equal(latencyTitle({ latency_ms: 0.4 }), "Ping 0.400 ms.")
})
