// Run with `npm test` (node:test, types stripped; no dependency).
import assert from "node:assert/strict"
import { test } from "node:test"

import { capabilitySplit, sessionFacts, type BgpDetail } from "./bgp-detail.ts"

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
