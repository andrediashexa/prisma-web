// Run with `npm test` (node:test, types stripped; no dependency).
import assert from "node:assert/strict"
import { test } from "node:test"

import { changesOf, describeEntry, leftover } from "./audit-describe.ts"

const entry = (action: string, details: Record<string, unknown>, more: Partial<{ username: string | null; target: string | null; success: boolean }> = {}) => ({
  action,
  details,
  username: "admin",
  target: "prisma-hq",
  success: true,
  ...more,
})

test("a commit says what, where, its window, and its facts (#119)", () => {
  const d = describeEntry(
    entry("config.commit", { revision: "r42", comment: "raise the MTU", confirmed_minutes: 5, acknowledged: { remap: true, cutoff: false }, diff: "+ mtu 9000", stale: false }),
  )
  assert.equal(d.sentence, "admin applied a change to prisma-hq, to be confirmed within 5 min.")
  assert.deepEqual(d.facts, [["Revision", "r42"], ["Comment", "raise the MTU"], ["Acknowledged", "remap"]])
  const failed = describeEntry(entry("config.commit", { error: "commit check failed", stale: true }, { success: false }))
  assert.equal(failed.sentence, "admin applied a change to prisma-hq (it failed).")
  assert.deepEqual(failed.facts, [["Running configuration had moved", "yes: the change was not applied"], ["Error", "commit check failed"]])
})

test("commands, clears, schedules and the system actions read as what was done (#119)", () => {
  assert.equal(describeEntry(entry("router.command", { command: "show ip route" })).sentence, "admin ran `show ip route` on prisma-hq.")
  assert.equal(describeEntry(entry("router.clear", { target: "bgp", command: "clear ip bgp 192.0.2.1 soft in" })).sentence, "admin cleared `clear ip bgp 192.0.2.1 soft in` on prisma-hq.")
  assert.equal(describeEntry(entry("config.commit_scheduled", { at: "tomorrow 03:00", output: "commit scheduled for 2026-12-18 03:00" })).sentence, "admin scheduled a change on prisma-hq for tomorrow 03:00.")
  const reboot = describeEntry(entry("router.system.reboot", { force: true, connection_lost: false }))
  assert.equal(reboot.sentence, "admin rebooted prisma-hq.")
  assert.deepEqual(reboot.facts, [["Past the router's refusal", "yes"]])
  assert.equal(describeEntry(entry("router.system.restart-dataplane", {})).sentence, "admin restarted the dataplane of prisma-hq.")
  assert.equal(describeEntry(entry("box.commit", { account: "noc", text: "commit comment night change", revision: "r43" }, { username: "noc (on the device)" })).sentence, "On the router prisma-hq, noc did: commit comment night change.")
})

test("people and sign-ins (#119)", () => {
  assert.equal(describeEntry(entry("user.create", { role: "operator" }, { target: "maria" })).sentence, "admin created the user maria as operator.")
  assert.equal(describeEntry(entry("user.access.grant", { before: "global role", after: "operator" }, { target: "maria" })).sentence, "admin changed what maria may do on a router: global role → operator.")
  assert.equal(describeEntry(entry("auth.login", { reason: "wrong password" }, { username: null, target: "maria", success: false })).sentence, "A sign-in as maria was refused.")
})

test("an unknown action still says something, and nothing recorded is lost (#119)", () => {
  const d = describeEntry(entry("router.something.new", { a: 1, b: "" }))
  assert.equal(d.sentence, "admin: router.something.new on prisma-hq.")
  assert.deepEqual(leftover({ a: 1, b: "", diff: "x" }, d.used), { a: 1 })
  assert.deepEqual(changesOf({ mtu: { from: 1500, to: 9000 }, name: "x" }), [["mtu", { from: 1500, to: 9000 }]])
  assert.ok(describeEntry(entry("router.update", { api_url: { from: "a", to: "b" } })).used.includes("api_url"), "an edit's fields are shown as before and after")
})
