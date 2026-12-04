import assert from "node:assert/strict"
import { test } from "node:test"

import { isTerminal, lastPhase, outcomeFailed, putStep, releaseKind, requestError, sameVersion, type Step } from "./self-update.ts"

const step = (phase: Step["phase"], message = ""): Step => ({ phase, at: "2026-12-04T10:00:00Z", message })

test("a minor is a release, a patch a pre-release", () => {
  assert.equal(releaseKind("0.56.0"), "minor")
  assert.equal(releaseKind("0.56.1"), "patch")
})

test("an update is asked for with the version typed again and the password", () => {
  assert.equal(requestError("0.57.0", "0.57", "pw"), "type 0.57.0 to confirm")
  assert.equal(requestError("0.57.0", " 0.57.0 ", ""), "your password")
  assert.equal(requestError("0.57.0", "0.57.0", "pw"), null)
})

test("the phases: a reconnect resends from an index and nothing is counted twice", () => {
  let s: Step[] = []
  s = putStep(s, 0, step("requested"))
  s = putStep(s, 1, step("verifying"))
  s = putStep(s, 1, step("verifying"))
  s = putStep(s, 5, step("done"))
  assert.deepEqual(s.map((x) => x.phase), ["requested", "verifying"], "a gap is not filled")
  s = putStep(s, 2, step("refused", "release 0.58.0 does not exist"))
  assert.equal(lastPhase({ steps: s }), "refused")
  assert.ok(isTerminal("refused") && isTerminal("done") && isTerminal("rolled_back") && isTerminal("failed") && !isTerminal("checking"))
  assert.ok(outcomeFailed("rolled_back") && !outcomeFailed("done"))
  assert.ok(sameVersion("0.56.0", "0.56.0-dev") && !sameVersion("0.56.0", "0.57.0"))
})
