// Run with `npm test` (node:test, types stripped; no dependency).
import assert from "node:assert/strict"
import { test } from "node:test"

import { capabilityGroups, capabilitySplit, frrSeconds, humanDuration, lastReset, sessionFacts, stateFor, type BgpDetail } from "./bgp-detail.ts"

const empty: BgpDetail = {
  peer: "", remote_as: null, local_as: null, link: "", description: "", bgp_version: null, remote_router_id: "", local_router_id: "",
  state: "", state_for: "", last_read: "", last_write: "", hold_time: null, keepalive: null, configured_hold_time: null,
  configured_keepalive: null, capabilities: [], graceful_restart: [], messages: [], prefix_statistics: [], families: [],
  connections_established: null, connections_dropped: null, last_reset: "", local_host: "", local_port: null, foreign_host: "",
  foreign_port: null, nexthop: "", nexthop_global: "", nexthop_local: "", connection: "", connect_retry_seconds: null, round_trip_ms: null,
}

test("a session's facts read in order and leave out what the router did not say (#118)", () => {
  const d = {
    ...empty, state: "Established", state_for: "up for 16:37:32", remote_as: 64496, link: "internal", local_as: 64496,
    hold_time: 180, keepalive: 60, configured_hold_time: 180, configured_keepalive: 60, local_host: "192.0.2.249", local_port: 179,
    foreign_host: "2001:db8::250", foreign_port: 53740, round_trip_ms: 156, connections_established: 1, connections_dropped: 0,
  }
  assert.deepEqual(sessionFacts(d), [
    ["State", "Established, up for 16:37:32"],
    ["Remote AS", "AS64496 (internal)"],
    ["Local AS", "AS64496"],
    ["Hold time / keepalive", "180 s / 60 s"],
    ["Local end", "192.0.2.249:179"],
    ["Remote end", "[2001:db8::250]:53740"],
    ["Round trip", "156 ms"],
    ["Connections", "1 established, 0 dropped"],
  ])
  assert.deepEqual(sessionFacts({ ...d, configured_hold_time: 90, configured_keepalive: 30 }).find((f) => f[0] === "Configured"), ["Configured", "90 s / 30 s"])
  assert.deepEqual(sessionFacts(empty), [])
})

test("capabilities split into agreed and one-sided (#118)", () => {
  const { both, partial } = capabilitySplit([
    { name: "4 Byte AS", value: "advertised and received" },
    { name: "Extended Message", value: "advertised" },
  ])
  assert.deepEqual(both.map((c) => c.name), ["4 Byte AS"])
  assert.deepEqual(partial.map((c) => c.name), ["Extended Message"])
})

test("FRR's durations read in plain time (#127)", () => {
  assert.equal(frrSeconds("21:26:21"), 21 * 3600 + 26 * 60 + 21)
  assert.equal(frrSeconds("1d02h03m"), 86400 + 2 * 3600 + 3 * 60)
  assert.equal(frrSeconds("3w2d04h"), 3 * 604800 + 2 * 86400 + 4 * 3600)
  assert.equal(frrSeconds("never"), null)
  assert.equal(frrSeconds("soon"), null)
  assert.equal(humanDuration(2), "2 s")
  assert.equal(humanDuration(20 * 60 + 5), "20 min")
  assert.equal(humanDuration(21 * 3600 + 26 * 60 + 21), "21 h 26 min")
  assert.equal(humanDuration(3 * 86400 + 4 * 3600), "3 d 4 h")
  assert.equal(humanDuration(null), "—")
})

test("the state's time, the last reset's when and why (#127)", () => {
  assert.deepEqual(stateFor("up for 21:26:21"), { up: true, seconds: 77181 })
  assert.deepEqual(stateFor("down for 00:05:00"), { up: false, seconds: 300 })
  assert.deepEqual(stateFor(""), { up: null, seconds: null })
  assert.deepEqual(lastReset("21:27:55,  No path to specified Neighbor (n/a)"), { ago: 77275, reason: "No path to specified Neighbor" })
  assert.deepEqual(lastReset("never"), { ago: null, reason: "never" })
})

test("capabilities grouped by who offers them (#127)", () => {
  const g = capabilityGroups([
    { name: "4 Byte AS", value: "advertised and received" },
    { name: "Extended Message", value: "advertised" },
    { name: "Hostname Capability", value: "advertised (name: hq,domain name: n/a) not received" },
    { name: "ORF", value: "received" },
    { name: "Version Capability", value: "not advertised not received" },
  ])
  assert.deepEqual(g.both.map((c) => c.name), ["4 Byte AS"])
  assert.deepEqual(g.advertised.map((c) => c.name), ["Extended Message", "Hostname Capability"])
  assert.deepEqual(g.received.map((c) => c.name), ["ORF"])
  assert.deepEqual(g.none.map((c) => c.name), ["Version Capability"])
})
