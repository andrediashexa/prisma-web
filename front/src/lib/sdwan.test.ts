import assert from "node:assert/strict"
import { test } from "node:test"

import { bends, counts, curve, edgeLabel, inClear, layout, measured, onMap, steered, steeringLabel, type MapEdge, type MapNode } from "./sdwan.ts"
import type { SteeringRule } from "./steering.ts"
import type { TunnelState } from "./tunnel-config.ts"

const node = (id: string, role: MapNode["role"], kind: MapNode["kind"] = "router"): MapNode => ({ id, kind, name: id, hostname: id, release: "0.157.3", online: true, role, tunnels: 1, error: null })
const tunnel = (p: Partial<TunnelState>): TunnelState => ({ name: "tun0", mode: "gre", encrypted: false, state: "up", ...p }) as TunnelState
const edge = (id: string, a: string, b: string | null, p: Partial<MapEdge> = {}, t: Partial<TunnelState> = {}): MapEdge => ({
  id,
  a: { node: a, tunnel: tunnel(t), bgp: [], steering: [], steering_unreadable: "" },
  b: b && !b.startsWith("ext:") ? { node: b, tunnel: tunnel({}), bgp: [], steering: [], steering_unreadable: "" } : null,
  external: b?.startsWith("ext:") ? b : null,
  joined_by: b && !b.startsWith("ext:") ? "overlay" : "",
  status: "good",
  ...p,
})

test("the hub in the centre, the others on a ring; a router with no tunnel is not drawn", () => {
  const nodes = [node("hub", "hub"), node("b1", "branch"), node("b2", "branch"), node("ext:198.51.100.30", "external", "external"), node("old", "none")]
  const at = layout(nodes, 1000)
  assert.deepEqual(at.hub, { x: 500, y: 500 })
  assert.equal(at.old, undefined)
  assert.ok(!onMap(nodes[4]))
  for (const id of ["b1", "b2", "ext:198.51.100.30"]) assert.equal(Math.round(Math.hypot(at[id].x - 500, at[id].y - 500)), 380, id)
  assert.deepEqual(at.b1, { x: 500, y: 120 }, "routers first, from the top")
  const two = layout([node("h1", "hub"), node("h2", "hub")], 1000)
  assert.notDeepEqual(two.h1, two.h2, "two hubs are not drawn on each other")
})

test("two tunnels between the same routers are curves side by side; a curve's middle", () => {
  const b = bends([edge("e1", "hub", "b1"), edge("e2", "b1", "hub" as string), edge("e3", "hub", "ext:x")])
  assert.deepEqual([b.e1, b.e2, b.e3], [-30, 30, 0])
  assert.deepEqual(curve({ x: 0, y: 0 }, { x: 100, y: 0 }, 0).mid, { x: 50, y: 0 })
  assert.equal(curve({ x: 0, y: 0 }, { x: 100, y: 0 }, 10).mid.y, 10)
})

test("a path's label: its latency and loss as the prober measures them, or why there are none", () => {
  const m = edge("e", "hub", "b1", {}, { quality_probe: "stamp", quality_latency_ms: 13.37, quality_loss_percent: 0 })
  assert.equal(edgeLabel(m), "13.4 ms · loss 0%")
  assert.equal(measured(m)?.node, "hub")
  assert.equal(edgeLabel(edge("e", "hub", "b1")), "not measured")
  assert.equal(edgeLabel(edge("e", "hub", "b1", { status: "down" })), "down")
  assert.ok(inClear(edge("e", "hub", "b1")))
  assert.ok(!inClear(edge("e", "hub", "b1", {}, { encrypted: true })))
  assert.deepEqual(counts([edge("a", "x", "y"), edge("b", "x", "y", { status: "demoted" })]), { good: 1, demoted: 1, down: 0, unmeasured: 0 })
})

test("an edge says how many steering rules it carries and how many fell back (#110)", () => {
  const rule = (name: string, state: string): SteeringRule => ({ name, destination: "", dscp: "ef", via: "tun0", state, reason: "", state_seconds: 0, packets: -1 })
  const e = edge("e", "hub", "b1")
  assert.deepEqual(steeringLabel(e), { text: "", fallen: 0 })
  e.a.steering = [rule("VOICE", "steering")]
  assert.deepEqual(steeringLabel(e), { text: "steers 1 rule", fallen: 0 })
  e.b!.steering = [rule("BACK", "fallen back"), rule("X", "")]
  assert.deepEqual(steeringLabel(e), { text: "steers 3 rules · 1 fallen back", fallen: 1 })
  assert.deepEqual(
    steered(e).map((x) => [x.side.node, x.rule.name]),
    [["hub", "VOICE"], ["b1", "BACK"], ["b1", "X"]],
    "each with the end that steers it",
  )
})
