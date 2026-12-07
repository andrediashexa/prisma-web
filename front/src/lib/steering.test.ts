// Run with `npm test` (node:test, types stripped; no dependency).
import assert from "node:assert/strict"
import { test } from "node:test"

import { DSCP_NAMES, dscpValue, matchText, ruleErrors, ruleLines, ruleState, steeringInterfaceError, type SteeringContext } from "./steering.ts"

const ctx: SteeringContext = {
  tunnels: [
    { name: "tun1", ipv4: true, ipv6: false },
    { name: "tun2", ipv4: true, ipv6: true },
  ],
  connected: [{ iface: "lan0", prefix: "192.168.10.0/24" }],
}
const rule = (p: Partial<{ name: string; destination: string; dscp: string; via: string }>) => ({ name: "R", destination: "", dscp: "", via: "tun1", ...p })

test("a DSCP is read as the box reads it: ef and 46 are one (#109)", () => {
  assert.deepEqual([dscpValue("ef"), dscpValue("46"), dscpValue("af41"), dscpValue("cs6"), dscpValue("default")], [46, 46, 34, 48, 0])
  assert.deepEqual([dscpValue("64"), dscpValue("af44"), dscpValue("cs8"), dscpValue("")], [null, null, null, null])
  assert.equal(DSCP_NAMES.length, 1 + 12 + 8 + 1)
})

test("a rule is refused as the box's commit check refuses it (#109)", () => {
  assert.deepEqual(ruleErrors(rule({ dscp: "ef" }), [], ctx, true), {})
  assert.match(ruleErrors(rule({}), [], ctx, true).rule ?? "", /matches a destination, a DSCP or both/)
  assert.match(ruleErrors(rule({ name: "has space", dscp: "ef" }), [], ctx, true).name ?? "", /1-32 letters/)
  assert.equal(ruleErrors(rule({ dscp: "ef" }), [rule({ dscp: "af11" })], ctx, true).name, "rule R exists")
  assert.equal(ruleErrors(rule({ destination: "203.0.113.7/24" }), [], ctx, true).destination, "203.0.113.7/24 has host bits: type 203.0.113.0/24")
  assert.match(ruleErrors(rule({ destination: "192.168.10.128/25" }), [], ctx, true).destination ?? "", /inside 192.168.10.0\/24, connected on lan0/)
  assert.equal(ruleErrors(rule({ destination: "2001:db8:9::/48" }), [], ctx, true).via, "tun1 has no IPv6 address to carry 2001:db8:9::/48")
  assert.deepEqual(ruleErrors(rule({ destination: "2001:db8:9::/48", via: "tun2" }), [], ctx, true), {})
  assert.equal(ruleErrors(rule({ dscp: "ef", via: "tun9" }), [], ctx, true).via, "the configuration has no tun9")
  assert.equal(ruleErrors(rule({ dscp: "64" }), [], ctx, true).dscp, "0-63, ef, af11..af43, cs0..cs7 or default")
  assert.equal(ruleErrors(rule({ name: "B", dscp: "46" }), [rule({ name: "A", dscp: "ef" })], ctx, true).rule, "rule A already matches this")
  assert.deepEqual(ruleErrors(rule({ name: "A", dscp: "ef", via: "tun2" }), [rule({ name: "A", dscp: "ef" })], ctx, false), {}, "a rule edited is not its own twin")
})

test("a rule is written as the lines that change it", () => {
  assert.deepEqual(ruleLines(null, rule({ destination: "203.0.113.0/24", dscp: "EF" })), ["match destination 203.0.113.0/24", "match dscp ef", "via tun1"])
  const old = rule({ destination: "203.0.113.0/24", dscp: "ef" })
  assert.deepEqual(ruleLines(old, { ...old, destination: "", via: "tun2" }), ["no match destination", "via tun2"])
  assert.deepEqual(ruleLines(old, old), [])
})

test("a rule reads as the box's screen says it, and its state as a badge", () => {
  assert.equal(matchText(rule({ destination: "203.0.113.0/24" })), "203.0.113.0/24, any DSCP")
  assert.equal(matchText(rule({ dscp: "ef" })), "any destination, DSCP ef")
  const live = { ...rule({ dscp: "ef" }), state: "fallen back", reason: "tun1 is down", state_seconds: 5, packets: 9000 }
  assert.deepEqual(ruleState(live, ""), { label: "fallen back", tone: "bad" })
  assert.deepEqual(ruleState({ ...live, state: "steering" }, ""), { label: "steering", tone: "good" })
  assert.deepEqual(ruleState(live, "the path prober is not running"), { label: "unknown", tone: "muted" }, "not known to steer")
  assert.deepEqual(ruleState(undefined, ""), { label: "not committed", tone: "muted" })
  assert.equal(steeringInterfaceError("lan0", false), null)
  assert.match(steeringInterfaceError("lan0.20", false) ?? "", /VLAN sub-interface/)
  assert.match(steeringInterfaceError("wan0", true) ?? "", /CGNAT/)
})
