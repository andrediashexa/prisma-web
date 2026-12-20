// Run with `npm test` (node:test, types stripped; no dependency).
import assert from "node:assert/strict"
import { test } from "node:test"

import { elapsed, progress, protoName, readingOf, type CaptureInfo } from "./capture.ts"

const c: CaptureInfo = { id: 3, state: "running", why: "", who: "prisma-web", addresses: ["100.64.0.10"], proto: 17, port: 0, packets: 400, dropped: 0, snaplen: 96, max_packets: 20000, seconds: 30, started: 1000, ended: 0 }

test("a capture's progress is the further of its packets and its seconds (#140)", () => {
  assert.equal(progress(c, 1015), 0.5)
  assert.equal(progress({ ...c, packets: 15000 }, 1003), 0.75)
  assert.equal(progress({ ...c, state: "ended" }, 1003), 1)
  assert.equal(progress(c, 2000), 1)
  assert.equal(elapsed(c, 1012), 12)
  assert.equal(elapsed({ ...c, ended: 1020 }, 5000), 20)
})

test("a port's reading is said plainly (#140)", () => {
  assert.equal(readingOf("both-ways").tone, "ok")
  assert.equal(readingOf("receive-only").tone, "bad")
  assert.match(readingOf("inbound-first").explain, /CGNAT let it in/)
  assert.equal(readingOf("strange").label, "strange")
  assert.equal(protoName(17), "UDP")
  assert.equal(protoName(47), "47")
})
