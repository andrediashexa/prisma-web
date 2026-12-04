import assert from "node:assert/strict"
import { test } from "node:test"

import { demotionText, farEnd, figure, qualityErrors, qualityFields, qualityLines, qualityState, thresholdsText } from "./quality.ts"
import { tunnelErrors, tunnelForm, tunnelLines, type TypedTunnel } from "./tunnel-config.ts"

const gre: TypedTunnel = {
  name: "tun0",
  mode: "gre",
  source: "203.0.113.10",
  destination: "198.51.100.9",
  underlay_vrf: 0,
  encrypted: false,
  listen_port: 0,
  peer_public_key: "",
  peer_port: 0,
  allowed_prefixes: [],
  keepalive: 0,
  private_key_set: false,
  preshared_key_set: false,
  public_key: "",
  quality_probe: "stamp",
  quality_destination: "",
  quality_loss: 5,
  quality_latency: 60,
  quality_jitter: 0,
  quality_hold: -1,
  quality_hysteresis: 20,
}

test("a probe goes to the far end of a /30 or /31, never on a wider subnet", () => {
  assert.equal(farEnd("172.16.255.1/30"), "172.16.255.2")
  assert.equal(farEnd("172.16.255.2/30"), "172.16.255.1")
  assert.equal(farEnd("172.16.255.5/31"), "172.16.255.4")
  assert.equal(farEnd("2001:db8::1/126"), "2001:db8::2")
  assert.equal(farEnd("2001:db8::1/127"), "2001:db8::")
  assert.equal(farEnd("172.16.255.0/30"), null, "the network address has no far end")
  assert.equal(farEnd("172.16.0.1/24"), null)
})

test("the statements read from TunnelConfig: 0 no threshold, -1 the default", () => {
  const q = qualityFields(gre)
  assert.deepEqual(q, { qProbe: "stamp", qDestination: "", qLoss: "5", qLatency: "60", qJitter: "", qHold: "", qHysteresis: "20" })
  assert.equal(thresholdsText(gre), "loss 5%, latency 60 ms; hold 10 s, hysteresis 20%")
  assert.equal(thresholdsText({ quality_probe: "icmp" }), "no threshold: measured, never demoted")
  assert.equal(qualityFields(undefined).qProbe, "")
})

test("the form refuses what the box refuses", () => {
  const q = { ...qualityFields(gre) }
  assert.deepEqual(qualityErrors(q, ["172.16.255.1/30"]), {})
  assert.match(qualityErrors(q, ["172.16.0.1/24"]).qDestination, /no \/30 or \/31/)
  assert.deepEqual(qualityErrors({ ...q, qDestination: "172.16.0.9" }, ["172.16.0.1/24"]), {})
  assert.match(qualityErrors({ ...q, qDestination: "2001:db8::9" }, ["172.16.0.1/24"]).qDestination, /IPv6, and this tunnel holds no address of that family/)
  assert.equal(qualityErrors({ ...q, qDestination: "224.0.0.5" }, ["172.16.255.1/30"]).qDestination, "a unicast address")
  const e = qualityErrors({ ...q, qLoss: "101", qLatency: "0", qJitter: "60001", qHold: "3601", qHysteresis: "91" }, ["172.16.255.1/30"])
  assert.deepEqual(Object.keys(e).sort(), ["qHold", "qHysteresis", "qJitter", "qLatency", "qLoss"])
  assert.equal(e.qLoss, "1 to 100 (percent)")
  assert.deepEqual(qualityErrors({ ...q, qProbe: "", qLoss: "500" }, []), {}, "no probe: the form sends 'no quality'")
})

test("the lines change only what changed, and no probe removes every statement", () => {
  const o = qualityFields(gre)
  assert.deepEqual(qualityLines(o, o), [])
  assert.deepEqual(qualityLines(o, { ...o, qLoss: "", qJitter: "30", qHold: "5" }), ["no quality threshold loss", "quality threshold jitter 30", "quality hold 5"])
  assert.deepEqual(qualityLines(o, { ...o, qProbe: "icmp", qDestination: "192.0.2.1" }), ["quality probe icmp destination 192.0.2.1"])
  assert.deepEqual(qualityLines(o, { ...o, qProbe: "" }), ["no quality"])
  assert.deepEqual(qualityLines(qualityFields(), qualityFields()), [])
  // Through the tunnel form: a new tunnel measured, and its errors among the tunnel's.
  const f = { ...tunnelForm("tun5"), mode: "gre" as const, source: "203.0.113.10", destination: "198.51.100.5", addresses: "172.16.5.1/30", qProbe: "stamp" as const, qLatency: "60" }
  assert.deepEqual(tunnelLines(null, f).slice(-2), ["quality probe stamp", "quality threshold latency 60"])
  assert.deepEqual(tunnelErrors({ ...f, addresses: "172.16.5.1/24" }, [], true).qDestination !== undefined, true)
  assert.deepEqual(tunnelLines(tunnelForm("tun0", gre), tunnelForm("tun0", gre)), [])
})

test("a reading: never good when the prober cannot be read, and what a demotion did", () => {
  assert.equal(qualityState({ quality_state: "" }), "unreadable")
  assert.equal(qualityState({ quality_state: "demoted" }), "demoted")
  assert.deepEqual(demotionText({ quality_state: "demoted", quality_local_preference: 99, quality_prepend: 1 }), {
    learned: "local-preference 99",
    announced: "prepended 1x, community 65535:0",
  })
  assert.equal(demotionText({ quality_state: "good" }), null)
  assert.equal(figure(-1, " ms"), "—")
  assert.equal(figure(90.24, " ms"), "90.2 ms")
  assert.equal(figure(0, "%"), "0%")
})
