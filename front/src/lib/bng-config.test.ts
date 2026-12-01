import assert from "node:assert/strict"
import { test } from "node:test"

import {
  addressPoolError,
  clientErrors,
  pppoeErrors,
  pppoeFields,
  pppoeForm,
  pppoeObject,
  pppoeSummary,
  profileChanges,
  profileErrors,
  radiusErrors,
  radiusFields,
  radiusForm,
  radiusObject,
  secretChanges,
  serverChanges,
  serverErrors,
  serverRows,
  serversObject,
  userErrors,
  userRows,
  usersObject,
} from "./bng-config.ts"

const PPPOE = {
  configured: true,
  interfaces: ["lan0"],
  gateway: "100.64.0.1",
  address_pools: ["100.64.0.0/22"],
  dns_servers: ["192.0.2.53"],
  authentication: [],
  session_limit: 16000,
  mtu: 0,
  tcp_mss: 0,
  ac_name: "",
  rate_limit_default_down_kbit: 50000,
  rate_limit_default_up_kbit: 25000,
  local_users: [{ name: "lab", password_set: true }],
  ipv6_enable: false,
  ipv6_prefix_pools: ["2001:db8:100::/40"],
  ipv6_delegated_pools: [{ prefix: "2001:db8:200::/40", length: 56 }],
  ipv6_dns_servers: [],
  rate_limit_download: "",
  rate_limit_upload: "",
}

test("the PPPoE block reads into the form and back unchanged", () => {
  const f = pppoeForm(PPPOE)
  assert.equal(f.ipv6_delegated_pools, "2001:db8:200::/40 /56")
  assert.equal(f.mtu, "", "0 is no statement")
  assert.deepEqual(pppoeErrors(f), {})
  assert.deepEqual(pppoeFields(f, f), [], "nothing changed, nothing named")
  const o = pppoeObject(f)
  assert.deepEqual(o.ipv6_delegated_pools, PPPOE.ipv6_delegated_pools)
  assert.equal(o.rate_limit_default_down_kbit, 50000)
})

test("only the fields changed are named, the rates as one", () => {
  const before = pppoeForm(PPPOE)
  const after = { ...before, gateway: "100.64.0.2", rate_up: "30000", rate_limit_download: "policer", ipv6_prefix_pools: "" }
  assert.deepEqual(pppoeFields(before, after), ["gateway", "rate_limit_default", "rate_limit_download", "ipv6_prefix_pools"])
  assert.deepEqual(pppoeSummary(["rate_limit_default", "ipv6_prefix_pools"], after), ["rate_limit_default 50000/30000 kbit/s", "ipv6_prefix_pools (none)"])
})

test("the form says what the box would refuse", () => {
  const f = pppoeForm(null)
  const e = pppoeErrors(f)
  assert.ok(e.gateway && e.interfaces, "a block needs a gateway and an access interface")
  const bad = pppoeErrors({ ...pppoeForm(PPPOE), mtu: "1600", rate_up: "", dns_servers: "1.1.1.1, 8.8.8.8, 9.9.9.9", ipv6_delegated_pools: "2001:db8:200::/40 /32" })
  assert.equal(bad.mtu, "576 to 1500")
  assert.equal(bad.rate_up, "both rates or neither")
  assert.equal(bad.dns_servers, "at most 2")
  assert.ok(bad.ipv6_delegated_pools, "a session is not delegated more than the pool")
  assert.equal(addressPoolError("100.64.0.10-100.64.0.200"), null)
  assert.ok(addressPoolError("100.64.0.200-100.64.0.10"))
  assert.ok(addressPoolError("2001:db8::/48"))
})

test("a secret is sent only when typed, a new entry needs one, and no summary shows it", () => {
  const before = userRows(PPPOE.local_users)
  const after = [...before, { key: "alice", secret: "", held: false }]
  assert.match(userErrors(after)[1]!, /needs a password/)
  after[1].secret = "s3cret"
  assert.deepEqual(userErrors(after), [null, null])
  assert.deepEqual(usersObject(after), [
    { name: "lab", password: "" },
    { name: "alice", password: "s3cret" },
  ])
  const said = secretChanges(before, after, "password")
  assert.deepEqual(said, ["add alice (password set, not shown)"])
  assert.ok(!said.join(" ").includes("s3cret"))
  assert.deepEqual(secretChanges(before, [], "password"), ["remove lab"])
  assert.match(userErrors([{ key: "two words", secret: "x", held: false }])[0]!, /one word/)
})

test("RADIUS servers keep their ports and priorities, and a new one needs a secret", () => {
  const rows = serverRows([
    { address: "192.0.2.10", secret_set: true, auth_port: 1812, acct_port: 1813, role: "both", priority: 1 },
    { address: "192.0.2.11", secret_set: true, auth_port: 1645, acct_port: 1813, role: "auth", priority: 2 },
  ])
  assert.equal(rows[0].auth_port, "", "the default port is no statement")
  assert.equal(rows[1].auth_port, "1645")
  const after = [...rows.map((r) => ({ ...r })), { key: "192.0.2.12", secret: "", held: false, auth_port: "", acct_port: "", role: "both", priority: "2" }]
  const why = serverErrors(after)
  assert.match(why[2]!, /needs a secret|given twice/)
  after[2].secret = "three"
  after[2].priority = ""
  assert.deepEqual(serverErrors(after), [null, null, null])
  assert.deepEqual(serversObject(after)[2], { address: "192.0.2.12", secret: "three", auth_port: 0, acct_port: 0, role: "", priority: 0 })
  after[0].role = "acct"
  const said = serverChanges(rows, after)
  assert.ok(said.includes("add 192.0.2.12 (secret set, not shown)"))
  assert.ok(said.some((s) => s.startsWith("192.0.2.10: ") && s.includes("role acct")))
  assert.ok(!said.join(" ").includes("three"))
  assert.match(clientErrors([{ key: "nope", secret: "x", held: false }])[0]!, /IPv4/)
})

test("RADIUS settings: an absent timer is no statement, 0 is a value", () => {
  const f = radiusForm({
    servers: [],
    mode: "",
    timeout_seconds: null,
    retries: 0,
    dead_time_seconds: null,
    nas_identifier: "bng-lab",
    interim_interval_seconds: null,
    dynamic_authorization_listen: "192.168.20.1",
    dynamic_authorization_port: 3799,
    dynamic_authorization_clients: [],
    rate_profiles: [],
  })
  assert.equal(f.retries, "0")
  assert.equal(f.timeout, "")
  assert.equal(f.port, "", "3799 is the default")
  assert.deepEqual(radiusFields(f, f), [])
  const after = { ...f, timeout: "5", port: "1700" }
  assert.deepEqual(radiusFields(f, after), ["radius.timeout_seconds", "radius.dynamic_authorization"])
  const o = radiusObject(after)
  assert.equal(o.timeout_seconds, 5)
  assert.equal(o.retries, 0)
  assert.equal(o.dead_time_seconds, null)
  assert.equal(o.dynamic_authorization_port, 1700)
  assert.equal(radiusErrors({ ...f, retries: "11" }).retries, "0 to 10")
  assert.ok(radiusErrors({ ...f, listen: "", port: "1700" }).port)
})

test("rate profiles are named once, with both rates", () => {
  const before = [{ name: "PLAN-300M", down: "300000", up: "150000" }]
  const after = [{ name: "PLAN-300M", down: "300000", up: "200000" }, { name: "PLAN-1G", down: "1000000", up: "500000" }]
  assert.deepEqual(profileErrors(after), [null, null])
  assert.deepEqual(profileChanges(before, after), ["PLAN-300M 300000/200000 kbit/s", "add PLAN-1G 1000000/500000 kbit/s"])
  assert.ok(profileErrors([{ name: "X", down: "", up: "1" }])[0])
  assert.ok(profileErrors([...after, { name: "PLAN-1G", down: "1", up: "1" }])[2])
})
