// Run with `npm test` (node:test, types stripped; no dependency).
import assert from "node:assert/strict"
import { test } from "node:test"

import { anyPending, momentProblem, pendingLine, untilLabel } from "./schedule.ts"

test("a moment reads as one of the router's forms before it is sent (#117)", () => {
  for (const ok of ["04:00", "4:00", "tomorrow 03:00", "Saturday 04:00", "today 23:59", "2026-12-20 04:00", "in 2 hours", "in 30 minutes", "in 1 hour"]) {
    assert.equal(momentProblem(ok), null, ok)
  }
  assert.match(momentProblem("")!, /Say when/)
  assert.match(momentProblem("25:00")!, /not a time/)
  assert.match(momentProblem("someday 04:00")!, /not a day/)
  assert.match(momentProblem("in two hours")!, /in 2 hours/)
  assert.match(momentProblem("next week at 4")!, /Say when/)
})

test("how long until a moment (#117)", () => {
  const now = Date.parse("2026-12-17T10:55:00Z")
  assert.equal(untilLabel("2026-12-18T04:00:00Z", now), "in 17 h 5 min")
  assert.equal(untilLabel("2026-12-17T11:07:00Z", now), "in 12 min")
  assert.equal(untilLabel("2026-12-20T14:55:00Z", now), "in 3 days 4 h")
  assert.equal(untilLabel("2026-12-17T12:55:00Z", now), "in 2 h")
  assert.equal(untilLabel("2026-12-17T10:50:00Z", now), "now")
})

test("a pending action says what, when, how long and who asked (#117)", () => {
  const now = Date.parse("2026-12-17T10:55:00Z")
  const a = { scheduled: true, when: "2026-12-18T04:00:00Z", by: "prisma-web" }
  assert.equal(pendingLine("commit", a, now, "UTC"), "The staged change is applied Fri 18 Dec, 04:00 (in 17 h 5 min), asked by prisma-web.")
  assert.equal(pendingLine("reboot", a, now, "UTC"), "The router reboots Fri 18 Dec, 04:00 (in 17 h 5 min), asked by prisma-web.")
  assert.equal(pendingLine("reboot", { scheduled: false, when: null, by: "" }, now), "No reboot is scheduled.")
  assert.ok(anyPending({ commit: a, reboot: null, text: "" }))
  assert.ok(!anyPending({ commit: { scheduled: false, when: null, by: "" }, reboot: null, text: "" }))
})
