import assert from "node:assert/strict"
import { test } from "node:test"

import { liveTuningTouched, MPLS_FROM, peerPathError, releaseAtLeast, vrFamily, vrKey, webLink } from "./release.ts"

test("a release is compared part by part; an unknown one is not recent", () => {
  assert.ok(releaseAtLeast("0.152.11", [0, 152, 11]))
  assert.ok(releaseAtLeast("v0.152.11-mock", [0, 152, 11]))
  assert.ok(releaseAtLeast("0.153.0", [0, 152, 11]))
  assert.ok(!releaseAtLeast("0.152.9", [0, 152, 11]))
  assert.ok(!releaseAtLeast("0.149.26-mock", [0, 152, 11]))
  assert.ok(!releaseAtLeast(undefined, [0, 0, 1]))
})

test("a peer copy's path is empty or absolute", () => {
  assert.equal(peerPathError(""), null)
  assert.equal(peerPathError("/var/lib/prisma-routing/ha-peer.conf"), null)
  assert.match(peerPathError("ha-peer.conf") ?? "", /absolute/)
  assert.match(peerPathError("/" + "a".repeat(4096)) ?? "", /4096/)
})

test("a virtual router is keyed by its family too, and an old box's 0 is IPv4", () => {
  assert.equal(vrFamily(0), 4)
  assert.equal(vrFamily(undefined), 4)
  assert.equal(vrFamily(6), 6)
  const v4 = { interface: "lan0", vr_id: 10, family: 4 }
  const v6 = { interface: "lan0", vr_id: 10, family: 6 }
  assert.notEqual(vrKey(v4), vrKey(v6))
  assert.equal(vrKey({ interface: "lan0", vr_id: 10, family: 0 }), vrKey(v4))
})

test("a commit that changes system cpu or memory is told apart from one that does not (#158)", () => {
  const running = [
    { path: ["system", "cpu"], lines: [{ text: "workers 3-7" }] },
    { path: ["system", "hardware"], lines: [{ text: "rx-ring 1024" }] },
  ]
  assert.deepEqual(liveTuningTouched(running, running), [])
  const ring = [running[0], { path: ["system", "hardware"], lines: [{ text: "rx-ring 2048" }] }]
  assert.deepEqual(liveTuningTouched(running, ring), [], "the rings do not run the tuner live")
  const cpu = [{ path: ["system", "cpu"], lines: [{ text: "workers 2-7" }] }, running[1]]
  assert.deepEqual(liveTuningTouched(running, cpu), ["system > cpu"])
  const memory = [...running, { path: ["system", "memory"], lines: [{ text: "hugepages 8" }] }]
  assert.deepEqual(liveTuningTouched(running, memory), ["system > memory"], "a mode added counts")
})

test("show license's links are kept only when they are web addresses (#163)", () => {
  assert.equal(webLink("https://github.com/example/prisma"), "https://github.com/example/prisma")
  assert.equal(webLink("HTTP://example.com/donate"), "HTTP://example.com/donate")
  assert.equal(webLink("javascript:alert(1)"), undefined)
  assert.equal(webLink("//example.com"), undefined)
  assert.equal(webLink(""), undefined)
  assert.equal(webLink(undefined), undefined)
  assert.ok(releaseAtLeast("0.161.19", MPLS_FROM))
  assert.ok(!releaseAtLeast("0.161.18-mock", MPLS_FROM))
})
