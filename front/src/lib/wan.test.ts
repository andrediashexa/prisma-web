// Run with `npm test` (node:test, types stripped; no dependency).
import assert from "node:assert/strict"
import { test } from "node:test"

import { dhcpProblems, leaseFacts, leaseState, listenLimitError, listenRangeError, networkOf, prefixesOverlap } from "./wan.ts"

test("a lease's statements are refused as the box's commit check refuses them (#104)", () => {
  const port = { name: "wan1", dhcp: true, dhcpDistance: "", ipv4: [] as string[] }
  assert.deepEqual(dhcpProblems(port), {})
  assert.match(dhcpProblems({ ...port, ipv4: ["192.0.2.1/24"] }).dhcp ?? "", /leased or typed, not both/)
  assert.match(dhcpProblems({ ...port, name: "lo" }).dhcp ?? "", /not on a loopback or a tunnel/)
  assert.match(dhcpProblems({ ...port, name: "tun3" }).dhcp ?? "", /not on a loopback or a tunnel/)
  assert.equal(dhcpProblems({ ...port, dhcpDistance: "256" }).dhcpDistance, "a distance from 1 to 255")
  assert.equal(dhcpProblems({ ...port, dhcp: false, dhcpDistance: "200" }).dhcpDistance, "the distance is the lease's route's: it needs DHCP")
  assert.deepEqual(dhcpProblems({ ...port, dhcpDistance: "200" }), {})
})

test("a lease reads as what it gives, and a port still asking says so", () => {
  const l = {
    state: "bound",
    address: "198.51.100.70/26",
    router: "198.51.100.65",
    server: "198.51.100.65",
    dns: ["198.51.100.65"],
    lease_seconds: 86400,
    renewal_seconds: 43200,
    expires_in_seconds: 7260,
    distance: 0,
    preferred: true,
    followed_by: ["tun3"],
  }
  assert.equal(leaseState(l), "leased")
  assert.deepEqual(leaseFacts(l), ["router 198.51.100.65", "DNS 198.51.100.65", "expires in 2h 1min", "distance 254, the preferred default route", "followed by tun3"])
  assert.equal(leaseState({ ...l, state: "discover", address: "" }), "asking for a lease")
})

test("a listen range is refused as FRR and the commit check refuse it (#104)", () => {
  const groups = [{ name: "BRANCHES", remoteAs: "external" }, { name: "EMPTY" }]
  const ranges = [{ prefix: "10.255.0.0/16" }]
  assert.equal(listenRangeError(ranges, groups, "10.254.0.0/16", "BRANCHES"), null)
  assert.equal(listenRangeError(ranges, groups, "10.9.9.1/24", "BRANCHES"), "10.9.9.1/24 has host bits: type 10.9.9.0/24")
  assert.equal(listenRangeError(ranges, groups, "2001:db8:ff::1/48", "BRANCHES"), "2001:db8:ff::1/48 has host bits: type 2001:db8:ff::/48")
  assert.equal(listenRangeError(ranges, groups, "10.255.4.0/24", "BRANCHES"), "overlaps the range 10.255.0.0/16")
  assert.equal(listenRangeError(ranges, groups, "10.255.0.0/16", "BRANCHES"), "10.255.0.0/16 is already a range")
  assert.equal(listenRangeError(ranges, groups, "10.254.0.0/16", "NOBODY"), "NOBODY is not a peer-group of this process")
  assert.equal(listenRangeError(ranges, groups, "10.254.0.0/16", "EMPTY"), "EMPTY has no remote-as: a session from the range would have no AS")
  assert.equal(listenRangeError(ranges, groups, "10.254.0.0", "BRANCHES"), "a prefix with its length (10.255.0.0/16)")
  assert.equal(listenLimitError("0"), "a number from 1 to 65535")
  assert.equal(listenLimitError(""), null)
})

test("a prefix's network and its overlaps, both families", () => {
  assert.equal(networkOf("203.0.113.77/28"), "203.0.113.64/28")
  assert.equal(networkOf("2001:db8:0:0:1::5/64"), "2001:db8::/64")
  assert.equal(networkOf("2001:db8:1:2:3:4:5:6/128"), "2001:db8:1:2:3:4:5:6/128")
  assert.ok(prefixesOverlap("10.0.0.0/8", "10.1.0.0/16") && !prefixesOverlap("10.0.0.0/16", "10.1.0.0/16"))
  assert.ok(!prefixesOverlap("10.0.0.0/8", "2001:db8::/32"))
})
