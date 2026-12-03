import assert from "node:assert/strict"
import { test } from "node:test"

import {
  formatAge,
  formatSpan,
  generatePsk,
  isKey,
  isPlaceholder,
  pkiImportError,
  proposalError,
  pskError,
  nextTunnelName,
  shownLine,
  sourceCandidates,
  tunnelChange,
  tunnelErrors,
  tunnelForm,
  tunnelLines,
  type TypedTunnel,
} from "./tunnel-config.ts"

const KEY = "aGVsbG8gd29ybGQsIHRoaXMgaXMgYSBrZXkgb2YgMzI="
const PEER = "cGVlciBrZXksIHRoaXJ0eS10d28gYnl0ZXMgb2YgayE="

const GRE: TypedTunnel = {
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
}
const IFACE = {
  name: "tun0",
  kind: "tunnel",
  description: "Branch office",
  mtu: 1500,
  shutdown: false,
  ipv4: ["172.16.255.1/30"],
  ipv6: [],
  cgnat_role: "",
  vrf: 0,
  linux_name: "",
  vlan_outer: 0,
  vlan_inner: 0,
  mac_address: "",
  urpf: "",
  router_advertisements: true,
  tcp_mss: 1436,
}
const WG: TypedTunnel = { ...GRE, name: "tun1", mode: "wireguard", encrypted: true, destination: "", peer_public_key: PEER, private_key_set: true, public_key: KEY }

test("a tunnel read and sent back unchanged is no line", () => {
  const f = tunnelForm("tun0", GRE, IFACE)
  assert.equal(f.mtu, "", "1500 is no statement")
  assert.equal(f.tcpMss, "1436")
  assert.deepEqual(tunnelErrors(f, [GRE], false), {})
  assert.deepEqual(tunnelLines(f, f), [])
})

test("a new tunnel's lines start with its mode, its interface statements after", () => {
  const f = { ...tunnelForm("tun2"), mode: "ipip" as const, source: "203.0.113.10", destination: "198.51.100.30", addresses: "172.16.0.1/30, 2001:db8:ff::1/127", tcpMss: "1400" }
  assert.deepEqual(tunnelErrors(f, [GRE], true), {})
  assert.deepEqual(tunnelLines(null, f), [
    "tunnel mode ipip",
    "tunnel source 203.0.113.10",
    "tunnel destination 198.51.100.30",
    "ipv4 address 172.16.0.1/30",
    "ipv6 address 2001:db8:ff::1/127",
    "tcp-mss 1400",
  ])
  assert.equal(nextTunnelName(["tun0", "tun1"]), "tun2")
})

test("the form refuses what the commit check would", () => {
  const e = tunnelErrors(tunnelForm("tun2"), [GRE], true)
  assert.ok(e.mode && e.source && e.destination, "a mode, a source and a destination")
  const two = tunnelErrors({ ...tunnelForm("tun2"), mode: "gre", source: "203.0.113.10", destination: "2001:db8::1" }, [], true)
  assert.match(two.destination, /one family/)
  const same = tunnelErrors({ ...tunnelForm("tun2"), mode: "gre", source: "203.0.113.10", destination: "203.0.113.10" }, [], true)
  assert.match(same.destination, /both ends/)
  const twin = tunnelErrors({ ...tunnelForm("tun2"), mode: "gre", source: "203.0.113.10", destination: "198.51.100.9" }, [GRE], true)
  assert.match(twin.destination, /tun0 already has these ends/)
  assert.match(tunnelErrors(tunnelForm("tun0", GRE, IFACE), [GRE], true).name, /already exists/)
  assert.equal(tunnelErrors({ ...tunnelForm("tun0", GRE, IFACE), tcpMss: "9001" }, [GRE], false).tcpMss, "536 to 9000")
  assert.equal(tunnelErrors({ ...tunnelForm("tun0", GRE, IFACE), name: "tun1024" }, [], true).name, "tun0 to tun1023")
})

test("WireGuard: a key is generated or typed, never shown, and its rules are the box's", () => {
  const f = { ...tunnelForm("tun3"), mode: "wireguard" as const, source: "203.0.113.10", peerKey: PEER, addresses: "172.16.0.8/24" }
  const e = tunnelErrors(f, [WG], true)
  assert.match(e.addresses, /\/30, \/31, \/126 or \/127/)
  assert.match(e.listenPort, /51820 is tun1's/, "one port per tunnel")
  assert.match(e.peerKey, /tun1 has this peer/)
  assert.equal(e.destination, undefined, "the endpoint may be learned from the peer")
  const ok = { ...f, addresses: "172.16.0.9/31", listenPort: "51821", peerKey: KEY, privateKey: "type" as const, privateText: KEY }
  assert.deepEqual(tunnelErrors(ok, [WG], true), {})
  assert.ok(tunnelErrors({ ...ok, underlayVrf: "5" }, [], true).underlayVrf)
  assert.ok(tunnelErrors({ ...ok, privateText: "short" }, [], true).privateKey)
  const c = tunnelChange(null, ok)
  assert.ok(c.lines.includes(`tunnel wireguard private-key ${KEY}`), "the box is given the key")
  assert.ok(c.shown.every((l) => !l.includes(KEY.slice(0, 20)) || l.startsWith("tunnel wireguard peer-public-key")), "the list never shows the private key")
  assert.ok(c.shown.includes("tunnel wireguard private-key <set, not shown>"))
  assert.equal(shownLine("tunnel wireguard private-key generate"), "tunnel wireguard private-key generate")
  assert.equal(c.warning, undefined, "a new tunnel rebuilds nothing")
  assert.ok(isKey(KEY) && !isKey("x"))
})

test("an edited WireGuard tunnel keeps its key unless told, and says the peer re-handshakes", () => {
  const before = tunnelForm("tun1", WG, { ...IFACE, name: "tun1", ipv4: ["172.16.255.5/31"], tcp_mss: 0 })
  assert.equal(before.privateKey, "keep")
  const after = { ...before, keepalive: "25", preshared: "generate" as const }
  const c = tunnelChange(before, after)
  assert.deepEqual(c.lines, ["tunnel wireguard keepalive 25", "tunnel wireguard preshared-key generate"])
  assert.match(c.warning ?? "", /re-handshakes/)
  const held = { ...before, presharedHeld: true }
  assert.deepEqual(tunnelLines(held, { ...held, preshared: "remove" }), ["no tunnel wireguard preshared-key <set, not shown>"], "sent as read: the back end gives it its key")
  const gre = tunnelLines(before, { ...before, mode: "gre", destination: "198.51.100.20" })
  assert.deepEqual(gre.slice(0, 2), ["tunnel mode gre", "tunnel destination 198.51.100.20"])
  assert.ok(gre.includes("no tunnel wireguard private-key <set, not shown>") && gre.includes("no tunnel wireguard peer-public-key"), "out of WireGuard, its statements go")
})

test("an age of -1 is never", () => {
  assert.equal(formatAge(-1), "never")
  assert.equal(formatAge(37), "37 s ago")
  assert.equal(formatAge(125), "2 min ago")
})

const PSK = "Zk3x9pQ2-vB7sT4mN8wR1yC6dF0hJ5aL"
const IPSEC: TypedTunnel = {
  ...GRE,
  name: "tun2",
  mode: "ipsec",
  encrypted: true,
  destination: "198.51.100.30",
  ike_preshared_key_set: true,
  ike_certificate: "",
  ike_ca: "",
  ike_local_id: "",
  ike_remote_id: "branch2.example",
  ike_proposals: [],
  esp_proposals: [],
  ike_lifetime: 0,
  sa_lifetime: 0,
  dpd: -1,
  protection: "",
  ike_local_selectors: [],
  ike_remote_selectors: [],
}
const STORE = [
  { name: "hub", kind: "certificate" },
  { name: "lab-ca", kind: "ca" },
]

test("an IPsec tunnel: a hub needs no destination, and a key typed or made here goes to the box but never on the list", () => {
  const f = { ...tunnelForm("tun3"), mode: "ipsec" as const, source: "203.0.113.10", addresses: "172.16.3.1/30", psk: "generate" as const, pskText: generatePsk() }
  assert.equal(f.pskText.length, 32)
  assert.equal(pskError(f.pskText), null)
  assert.deepEqual(tunnelErrors(f, [IPSEC], true, STORE), {}, "no destination: any peer that authenticates")
  const c = tunnelChange(null, f)
  assert.deepEqual(c.lines.slice(0, 3), ["tunnel mode ipsec", "tunnel source 203.0.113.10", `tunnel ipsec preshared-key ${f.pskText}`])
  assert.ok(c.shown.includes("tunnel ipsec preshared-key <set, not shown>"))
  assert.ok(!c.shown.join("\n").includes(f.pskText), "the list never shows the key")
  assert.equal(c.warning, undefined)
})

test("the form refuses what the box's commit check refuses of IPsec", () => {
  const base = { ...tunnelForm("tun3"), mode: "ipsec" as const, source: "203.0.113.10", destination: "198.51.100.31" }
  assert.match(tunnelErrors(base, [], true, STORE).psk, /type a key or generate one/)
  assert.match(tunnelErrors({ ...base, pskText: "short" }, [], true, STORE).psk, /16 to 128/)
  assert.match(tunnelErrors({ ...base, pskText: "0x0123456789abcdef01" }, [], true, STORE).psk, /0x or 0s/)
  assert.match(tunnelErrors({ ...base, pskText: "has a space in it, 1234" }, [], true, STORE).psk, /no space/)
  const cert = { ...base, auth: "certificate" as const, certificate: "branch" }
  const e = tunnelErrors(cert, [], true, STORE)
  assert.match(e.certificate, /holds no certificate branch/)
  assert.match(e.ca, /CA the peer's certificate/)
  assert.deepEqual(tunnelErrors({ ...cert, certificate: "hub", ca: "lab-ca" }, [], true, STORE), {})
  const ok = { ...base, pskText: PSK }
  assert.match(tunnelErrors({ ...ok, underlayVrf: "5" }, [], true).underlayVrf, /IPsec does not take/)
  assert.match(tunnelErrors({ ...ok, ikeProposals: "3des-sha1-modp1024" }, [], true).ikeProposals, /3DES is a 64-bit block cipher/)
  assert.match(tunnelErrors({ ...ok, ikeProposals: "aes256gcm16-prfsha384" }, [], true).ikeProposals, /needs a DH group/)
  assert.match(tunnelErrors({ ...ok, espProposals: "aes256" }, [], true).espProposals, /AES-CBC needs sha256/)
  assert.equal(tunnelErrors({ ...ok, espProposals: "aes256gcm16 aes256-sha256" }, [], true).espProposals, undefined)
  assert.equal(tunnelErrors({ ...ok, dpd: "3601" }, [], true).dpd, "0 to 3600")
  assert.match(tunnelErrors({ ...ok, destination: "198.51.100.30", remoteId: "branch2.example" }, [IPSEC], true).remoteId, /tun2 has the same source, destination and remote id/)
  const gre = { ...tunnelForm("tun4"), mode: "gre" as const, protection: true, source: "203.0.113.10", pskText: PSK }
  assert.match(tunnelErrors(gre, [], true).destination, /GRE over IPsec needs a destination/)
  assert.match(tunnelErrors({ ...gre, destination: "198.51.100.32", localSelectors: "10.1.0.0/24" }, [], true).localSelectors, /no selectors/)
  assert.equal(proposalError("aes256gcm16-prfsha384-ecp384", "ike"), null)
})

test("an edited IPsec tunnel: its key kept unless told, a certificate replacing it, its proposals in order, and the IKE SA renegotiated", () => {
  const before = tunnelForm("tun2", IPSEC, { ...IFACE, name: "tun2", ipv4: ["172.16.255.9/30"], tcp_mss: 0 })
  assert.equal(before.psk, "keep")
  assert.equal(before.dpd, "", "-1 is the default")
  assert.deepEqual(tunnelLines(before, before), [])
  const c = tunnelChange(before, { ...before, ikeProposals: "aes256gcm16-prfsha256-ecp256 aes256-sha256-modp2048" })
  assert.deepEqual(c.lines, ["tunnel ipsec ike-proposal aes256gcm16-prfsha256-ecp256", "tunnel ipsec ike-proposal aes256-sha256-modp2048"])
  assert.match(c.warning ?? "", /negotiates it again/)
  const swapped = tunnelLines({ ...before, ikeProposals: "a b" }, { ...before, ikeProposals: "b a" })
  assert.deepEqual(swapped, ["no tunnel ipsec ike-proposal a", "no tunnel ipsec ike-proposal b", "tunnel ipsec ike-proposal b", "tunnel ipsec ike-proposal a"], "a preference: sent again whole")
  const cert = tunnelLines(before, { ...before, auth: "certificate", certificate: "hub", ca: "lab-ca" })
  assert.deepEqual(cert, ["no tunnel ipsec preshared-key <set, not shown>", "tunnel ipsec certificate hub", "tunnel ipsec ca lab-ca"], "sent as read: the back end gives it its key")
  const gre = tunnelLines(before, { ...before, mode: "gre" })
  assert.deepEqual(gre, ["tunnel mode gre", "no tunnel ipsec preshared-key <set, not shown>", "no tunnel ipsec remote-id"], "out of IPsec, its statements go")
  const protectedGre = tunnelLines(before, { ...before, mode: "gre", protection: true })
  assert.deepEqual(protectedGre, ["tunnel mode gre", "tunnel protection ipsec"], "GRE over IPsec keeps them")
  assert.equal(formatSpan(14100), "3 h 55 min")
})

test("an import is checked for what the box would refuse of its PEM", () => {
  const cert = "-----BEGIN CERTIFICATE-----\nAA\n-----END CERTIFICATE-----\n"
  const key = "-----BEGIN PRIVATE KEY-----\nAA\n-----END PRIVATE KEY-----\n"
  assert.equal(pkiImportError("ca", "lab-ca", cert), null)
  assert.match(pkiImportError("ca", "lab-ca", cert + key) ?? "", /no key/)
  assert.equal(pkiImportError("certificate", "hub", cert + key), null)
  assert.match(pkiImportError("certificate", "hub", cert) ?? "", /PRIVATE KEY/)
  assert.match(pkiImportError("certificate", "hub", cert + "-----BEGIN ENCRYPTED PRIVATE KEY-----\n") ?? "", /encrypted/)
  assert.match(pkiImportError("ca", "-x", cert) ?? "", /a name/)
})

test("a source may follow an interface's address, a lease's too (#104)", () => {
  const ifaces = [
    { name: "wan0", ipv4: ["203.0.113.10/29"], ipv6: [] },
    { name: "wan1", ipv4: [], ipv6: [], ipv4_dhcp: true },
    { name: "lan9", ipv4: [], ipv6: [] },
    { name: "lo", ipv4: ["127.0.0.1/8"], ipv6: [] },
    { name: "tun0", ipv4: ["172.16.0.1/30"], ipv6: [] },
  ] as unknown as Parameters<typeof sourceCandidates>[0]
  const candidates = sourceCandidates(ifaces)
  assert.deepEqual(candidates, [
    { name: "wan0", addressed: true },
    { name: "wan1", addressed: true },
    { name: "lan9", addressed: false },
  ])
  const f = { ...tunnelForm("tun5"), mode: "gre" as const, sourceInterface: "wan1", destination: "198.51.100.9" }
  assert.deepEqual(tunnelErrors(f, [], true, undefined, candidates), {})
  assert.deepEqual(tunnelLines(null, f).slice(0, 3), ["tunnel mode gre", "tunnel source wan1", "tunnel destination 198.51.100.9"])
  assert.equal(tunnelErrors({ ...f, sourceInterface: "lan9" }, [], true, undefined, candidates).sourceInterface, "lan9 has no address to follow: give it one or DHCP")
  assert.equal(tunnelErrors({ ...f, sourceInterface: "wan7" }, [], true, undefined, candidates).sourceInterface, "no interface wan7 to follow")
  // Read back, the source is the interface; what it resolved to is not a statement.
  const read = tunnelForm("tun5", { name: "tun5", mode: "gre", source: "198.51.100.70", source_interface: "wan1", destination: "198.51.100.9" } as TypedTunnel)
  assert.deepEqual([read.source, read.sourceInterface], ["", "wan1"])
  assert.deepEqual(tunnelLines(read, { ...read, sourceInterface: "", source: "203.0.113.10" }), ["tunnel source 203.0.113.10"])
  // Two GRE tunnels following one interface to one destination are twins.
  const other = { name: "tun4", mode: "gre", source: "198.51.100.70", source_interface: "wan1", destination: "198.51.100.9", underlay_vrf: 0, listen_port: 0, peer_public_key: "" }
  assert.equal(tunnelErrors(f, [other], true, undefined, candidates).destination, "tun4 already has these ends")
  assert.ok(isPlaceholder("0.0.0.1") && isPlaceholder("100::1") && !isPlaceholder("10.0.0.1"))
})
