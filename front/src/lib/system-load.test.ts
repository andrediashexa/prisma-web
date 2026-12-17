// Run with `npm test` (node:test, types stripped; no dependency).
import assert from "node:assert/strict"
import { test } from "node:test"

import { formatPps, headroomLabel, limitLabel, losingCards } from "./system-load.ts"

const load = {
  window_seconds: 2,
  workers: [],
  busiest_worker: 4,
  busiest_busy_ratio: 0.441,
  busiest_pps_in: 1_940_400,
  headroom_known: true,
  headroom_floor_pps: 2_459_637,
  cards: [
    { name: "wan0", rx_miss_window: 24, rx_miss_total: 48_210, rx_no_buf_window: 0, rx_no_buf_total: 3, tx_error_window: 0, tx_error_total: 0 },
    { name: "lan0", rx_miss_window: 0, rx_miss_total: 10, rx_no_buf_window: 0, rx_no_buf_total: 0, tx_error_window: 0, tx_error_total: 0 },
  ],
  buffers_total: 16_384,
  buffers_used: 3_120,
  text: "",
}

test("packets a second read short (#116)", () => {
  assert.equal(formatPps(1_940_400), "1.94 Mpps")
  assert.equal(formatPps(870_000), "870 kpps")
  assert.equal(formatPps(512), "512 pps")
})

test("the busiest worker is the limit, and its headroom is a floor (#116)", () => {
  assert.equal(limitLabel(load), "Worker 4 is the limit: 1.94 Mpps in at 44.1% busy over 2 s.")
  assert.equal(headroomLabel(load), "At least 2.46 Mpps more, probably more: a packet costs less as the load grows.")
  assert.equal(headroomLabel({ ...load, headroom_known: false, headroom_floor_pps: 0 }), "Under 5% busy: too little traffic to estimate how much more it carries.")
})

test("only the cards that lost packets in the window are listed (#116)", () => {
  assert.deepEqual(losingCards(load).map((c) => c.name), ["wan0"])
})
