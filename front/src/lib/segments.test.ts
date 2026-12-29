import assert from "node:assert/strict"
import { test } from "node:test"

import { behind, missing, overhead, sortMacs, whole, type Segment } from "./segments.ts"

const seg = (over: Partial<Segment> = {}): Segment => ({
  name: "office",
  vni: 100,
  source: "192.0.2.1",
  mac_limit: 4096,
  in_dataplane: true,
  ports: [{ interface: "lan0", in_dataplane: true }],
  remotes: [{ address: "198.51.100.2", in_dataplane: true, rx_packets: 1, tx_packets: 2 }],
  ...over,
})

test("a segment is whole when it, its ports and its far ends are in the dataplane (#178)", () => {
  assert.equal(whole(seg()), true)
  const s = seg({ ports: [{ interface: "lan0", in_dataplane: true }, { interface: "lan1", in_dataplane: false }] })
  assert.equal(whole(s), false)
  assert.deepEqual(missing(s), { segment: false, ports: ["lan1"], remotes: [] })
  assert.equal(missing(seg({ in_dataplane: false })).segment, true)
})

test("a MAC is behind a port or a far end, ports listed first", () => {
  const macs = [
    { mac: "00:00:5e:00:53:02", interface: "", remote: "198.51.100.2" },
    { mac: "00:00:5e:00:53:01", interface: "lan0", remote: "" },
  ]
  assert.deepEqual(behind(macs[0]), { kind: "remote", name: "198.51.100.2" })
  assert.deepEqual(sortMacs(macs).map((m) => m.mac), ["00:00:5e:00:53:01", "00:00:5e:00:53:02"])
})

test("the underlay carries 50 bytes more over IPv4, 70 over IPv6", () => {
  assert.equal(overhead("192.0.2.1"), 50)
  assert.equal(overhead("2001:db8::1"), 70)
})
