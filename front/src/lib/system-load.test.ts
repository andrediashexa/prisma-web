// Run with `npm test` (node:test, types stripped; no dependency).
import assert from "node:assert/strict"
import { test } from "node:test"

import { fitsTimes, floorLabel, formatPps, loadVerdict, losingCards, ppsWords, shareRange, verdictLabel } from "./system-load.ts"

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

// The reading a production box gave on 2026-12-18 (#135).
const real = {
  ...load,
  window_seconds: 2.006601294000575,
  workers: [21_700, 25_900, 25_600, 41_400, 35_600, 25_100, 23_100].map((pps_in, worker) => ({ worker, pps_in, vectors_per_call: 1.4, loops_per_second: 0, busy_ratio: 0 })),
  busiest_worker: 4,
  busiest_busy_ratio: 0.384,
  busiest_pps_in: 35_600,
  headroom_floor_pps: 92_700,
  cards: [],
  buffers_total: 430_184,
  buffers_used: 19_912,
}

test("a reading is said in plain terms: the busiest worker against what a worker carries (#135)", () => {
  const v = loadVerdict(real)
  assert.equal(v.tone, "ok")
  assert.equal(shareRange(v.usedLow, v.usedHigh), "19–27%")
  assert.equal(v.totalPps, 198_400)
  assert.equal(verdictLabel(real, v), "Worker 4, the busiest, sets the limit, and it is far from full.")
  assert.equal(v.capacity.fromRouter, false, "the router's floor, 92.7 k, is under the reference")
  assert.equal(fitsTimes(real)!.toFixed(1), "3.7")
  assert.equal(fitsTimes({ ...real, busiest_pps_in: 0 }), null)
  assert.equal(ppsWords(35_600), "35.6 thousand packets/s")
  assert.equal(ppsWords(1_940_400), "1.94 million packets/s")
  assert.equal(ppsWords(512), "512 packets/s")
  assert.equal(ppsWords(35_600, (s, v) => s.replace("{n}", String(v?.n)), "pt-BR"), "35,6 thousand packets/s")
})

test("the router's figure is a floor on what a worker carries, not on what more (#135)", () => {
  assert.equal(floorLabel(real), "The router's own estimate: a worker carries at least 92.7 thousand packets/s. It is pessimistic with little traffic, when each packet costs more.")
  assert.match(floorLabel({ ...real, headroom_known: false }), /too little traffic/)
})

test("the verdict's tones (#135)", () => {
  assert.equal(loadVerdict({ ...real, busiest_pps_in: 70_000 }).tone, "watch")
  assert.equal(loadVerdict({ ...real, busiest_pps_in: 95_000 }).tone, "near")
  const losing = loadVerdict(load.cards ? { ...real, cards: load.cards } : real)
  assert.equal(losing.tone, "watch")
  assert.match(verdictLabel(real, losing), /a card is dropping packets/)
  assert.match(verdictLabel({ ...real, busiest_pps_in: 95_000 }, loadVerdict({ ...real, busiest_pps_in: 95_000 })), /close to full/)
  assert.equal(formatPps(870_000), "870 kpps")
})

test("only the cards that lost packets in the window are listed (#116)", () => {
  assert.deepEqual(losingCards(load).map((c) => c.name), ["wan0"])
})

test("a router that proves it carries more is its own scale (#135)", () => {
  const big = { ...real, busiest_pps_in: 2_200_000, busiest_busy_ratio: 0.5, headroom_floor_pps: 4_400_000 }
  const v = loadVerdict(big)
  assert.deepEqual(v.capacity, { low: 4_400_000, high: 4_400_000, fromRouter: true })
  assert.equal(shareRange(v.usedLow, v.usedHigh), "50%")
  assert.equal(v.tone, "watch")
  assert.equal(fitsTimes(big), 2)
  assert.equal(shareRange(1.2, 1.5), "100%+")
  assert.equal(shareRange(0.9, 1.1), "90–100%+")
})
