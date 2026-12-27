import assert from "node:assert/strict"
import { test } from "node:test"

import { labelAction, ldpLabel, ldpState, rsvpLabel, rsvpRole } from "./mpls.ts"

test("RSVP labels: none at the ends, pop for implicit null (#164)", () => {
  assert.equal(rsvpLabel(0), "—")
  assert.equal(rsvpLabel(3), "pop")
  assert.equal(rsvpLabel(1000), "1000")
  assert.equal(rsvpRole("ingress"), "head")
  assert.equal(rsvpRole("egress"), "tail")
  assert.equal(rsvpRole("transit"), "transit")
})

test("the label table swaps to the labels, outermost first, or pops", () => {
  assert.equal(labelAction({ out_labels: [] }), "pop")
  assert.equal(labelAction({ out_labels: [18] }), "swap 18")
  assert.equal(labelAction({ out_labels: [18, 24] }), "swap 18/24")
  assert.equal(ldpLabel("imp-null"), "imp-null")
  assert.equal(ldpLabel("-"), "—")
  assert.equal(ldpLabel("16"), "16")
})

test("a silent ldpd is not the same as no neighbour", () => {
  assert.equal(ldpState({ ldp_unreadable: true, ldp_neighbors: [] }), "silent")
  assert.equal(ldpState({ ldp_unreadable: false, ldp_neighbors: [] }), "none")
  assert.equal(ldpState({ ldp_unreadable: false, ldp_neighbors: [{ family: "ipv4", id: "192.0.2.2", state: "OPERATIONAL", address: "192.0.2.2", uptime: "1:00" }] }), "up")
})
