import assert from "node:assert/strict"
import { test } from "node:test"

import { countStates, flowspecState, onlyReceived, unsupportedReason } from "./flowspec.ts"

test("FlowSpec states and the dataplane's reason (#165)", () => {
  assert.equal(flowspecState("enforced"), "enforced")
  assert.equal(flowspecState("refused: packet length"), "refused")
  assert.equal(flowspecState(""), "received")
  assert.equal(unsupportedReason("unsupported: packet length, rate"), "packet length, rate")
  assert.equal(unsupportedReason("enforceable"), "")
})

test("FlowSpec counts and the nothing-enforced note (#165)", () => {
  assert.deepEqual(countStates([{ state: "enforced" }, { state: "refused" }, { state: "enforced" }]), { enforced: 2, refused: 1 })
  assert.equal(onlyReceived([{ state: "received" }]), true)
  assert.equal(onlyReceived([{ state: "received" }, { state: "enforced" }]), false)
  assert.equal(onlyReceived([]), false)
})
