// Run with `npm test` (node:test, types stripped; no dependency).
import assert from "node:assert/strict"
import { test } from "node:test"

import { isTightest, tightestLabel } from "./cgnat-blocks.ts"

test("the blocks screen names the worker that runs out first, and warns under 10% (#114)", () => {
  const low = { pool: "RFC6598", thread: 3, free: 84, blocks: 2048, low: true }
  assert.equal(
    tightestLabel(low),
    "Pool RFC6598, thread 3 runs out first: 84 of its 2048 blocks free (4%). Its subscribers are refused when it reaches 0, whatever the other workers hold.",
  )
  assert.equal(tightestLabel({ ...low, free: 848, low: false }), "Pool RFC6598, thread 3 runs out first: 848 of its 2048 blocks free (41%).")
  assert.equal(tightestLabel(null), undefined, "no dynamic pool, or a back end before 0.60.0")
  assert.ok(isTightest(low, "RFC6598", 3))
  assert.ok(!isTightest(low, "RFC6598", 1))
  assert.ok(!isTightest(undefined, "RFC6598", 3))
})
