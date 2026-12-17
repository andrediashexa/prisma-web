// Run with `npm test` (node:test, types stripped; no dependency).
import assert from "node:assert/strict"
import { test } from "node:test"

import { addressOf, refreshState, splitAsns, splitPrefixes, totalPrefixes } from "./contents.ts"

test("an operator's prefixes and ASNs are read as typed (#130)", () => {
  assert.deepEqual(splitPrefixes("192.0.2.0/24\n198.51.100.0/24, 2001:db8::/32 # the cache\n\n192.0.2.0/24"), ["192.0.2.0/24", "198.51.100.0/24", "2001:db8::/32"])
  assert.deepEqual(splitPrefixes("# nothing"), [])
  assert.deepEqual(splitAsns("15169, AS36040 as43515 15169"), [15169, 36040, 43515])
  assert.deepEqual(splitAsns(""), [])
  assert.equal(splitAsns("15169 google"), null)
})

test("a content's prefixes and its last refresh (#130)", () => {
  assert.equal(totalPrefixes({ prefixes: { list: 90, asn: 1200, manual: 2 } }), 1292)
  const r = refreshState({
    refresh: [
      { source: "asn", at: "2026-12-17T10:00:00Z", ok: true, prefixes: 1200, error: null },
      { source: "list", at: "2026-12-17T09:00:00Z", ok: true, prefixes: 90, error: null },
    ],
  })
  assert.equal(r.at, "2026-12-17T09:00:00Z")
  assert.equal(r.failed.length, 0)
  assert.deepEqual(refreshState({ refresh: [] }), { at: null, failed: [] })
})

test("only addresses are classified (#130)", () => {
  assert.equal(addressOf("192.0.2.1"), "192.0.2.1")
  assert.equal(addressOf("2001:db8::/32"), "2001:db8::/32")
  assert.equal(addressOf("eth0"), null)
  assert.equal(addressOf("PEERS-v4"), null)
})
