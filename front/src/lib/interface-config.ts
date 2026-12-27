/**
 * An interface's configuration as the Interfaces form edits it (#40), and the
 * VTY lines that turn one state into another.
 *
 * Two implementations behind the same shapes. On a box that answers the
 * typed GetConfig for interfaces (Prisma 0.149.20, #46), the fields are read
 * from it (`readInterfacesTyped`) and written with SetConfig naming the fields
 * that change; a bundle's members, LACP and load balancing are not typed yet
 * and stay lines. Otherwise reads come from the running configuration as a
 * tree (`/config/tree`, #39) and writes are lines in `interface <name>`.
 */

import type { Instance } from "@/lib/config-model"
import { MTU_MAX, MTU_MIN } from "@/lib/types"
import { dhcpProblems, network, parse, pppoeProblems } from "@/lib/wan"
import type { ConfigChange } from "@/hooks/use-config-changes"
import { describeSet, n2s, s2n, typedSet, type TypedInterface } from "@/lib/typed-config"

export const PORT_MODE = "interface <name>"
export const BUNDLE_MODE = "interface bond<n>"
/** Box roles that may change both modes, as the grammar says (#39). */
export const INTERFACE_ROLES = ["administrator"]

export type CgnatRole = "" | "inside" | "outside"
export type Urpf = "" | "strict" | "loose" | "off"
export type LacpMode = "" | "active" | "passive"
export type LacpRate = "" | "fast" | "slow"
export type LoadBalance = "" | "l2" | "l23" | "l34"

/** The statements the form offers; "" is "not set" (the box's default). */
export interface InterfaceConfig {
  name: string
  bundle: boolean
  description: string
  mtu: string
  /** `tcp-mss <536-9000>` (Prisma 0.156.10, #101): the MSS a TCP handshake crossing the interface is lowered to. */
  tcpMss: string
  shutdown: boolean
  ipv4: string[]
  /** `ipv4 address dhcp` (Prisma 0.156.14, #104): the IPv4 address, default route and resolvers from a lease. */
  dhcp: boolean
  /** `dhcp default-route distance <1-255>`: "" is 254, so any route configured wins. */
  dhcpDistance: string
  /** `ipv4 address pppoe` (Prisma 0.157.5, #109): the IPv4 address, default route and resolvers from a session this box dials. */
  pppoe: boolean
  pppoeUsername: string
  /** `pppoe password`: write-only, a new one typed here; "" keeps the one held. */
  pppoePassword: string
  /** Whether the box holds a password (read, never the password). */
  pppoePasswordSet: boolean
  /** `pppoe service-name <name>`: "" dials any concentrator. */
  pppoeServiceName: string
  /** `pppoe default-route distance <1-255>`: "" is 254, as a lease's. */
  pppoeDistance: string
  ipv6: string[]
  /** VRF table id, `vrf <1-4294967295>`. */
  vrf: string
  cgnat: CgnatRole
  urpf: Urpf
  suppressRa: boolean
  /** PREF64 (Prisma 0.150.2, #61): the NAT64 prefixes the router advertisements carry, `ipv6 nd nat64 <prefix>`. */
  pref64: string[]
  vlan: string
  vlanInner: string
  linuxName: string
  macAddress: string
  /** `mpls` (Prisma 0.161.19, #163): labelled packets are let in on the interface, in the dataplane and on its Linux pair. */
  mpls: boolean
  members: string[]
  lacpMode: LacpMode
  lacpRate: LacpRate
  loadBalance: LoadBalance
  /** Configured lines the form does not cover (OSPF, IS-IS, VRRP...): changed on the Settings page. */
  others: string[]
}

export const emptyInterface = (name: string): InterfaceConfig => ({
  name,
  bundle: name.startsWith("bond"),
  description: "",
  mtu: "",
  tcpMss: "",
  shutdown: false,
  ipv4: [],
  dhcp: false,
  dhcpDistance: "",
  pppoe: false,
  pppoeUsername: "",
  pppoePassword: "",
  pppoePasswordSet: false,
  pppoeServiceName: "",
  pppoeDistance: "",
  ipv6: [],
  vrf: "",
  cgnat: "",
  urpf: "",
  suppressRa: false,
  pref64: [],
  vlan: "",
  vlanInner: "",
  linuxName: "",
  macAddress: "",
  mpls: false,
  members: [],
  lacpMode: "",
  lacpRate: "",
  loadBalance: "",
  others: [],
})

export const interfacePath = (name: string) => [`interface ${name}`]

/** One line of `interface <name>` into the state; false when the form does not cover it. */
function read(c: InterfaceConfig, line: string): boolean {
  const w = line.split(/\s+/)
  const rest = (n: number) => w.slice(n).join(" ")
  // Before the switch: its `ipv6` case takes addresses only (the suppress-ra line was never read, #61).
  if (line === "mpls") {
    c.mpls = true
    return true
  }
  if (line === "ipv6 nd suppress-ra") {
    c.suppressRa = true
    return true
  }
  if (w[0] === "ipv6" && w[1] === "nd" && w[2] === "nat64" && w.length === 4) {
    c.pref64.push(w[3])
    return true
  }
  switch (w[0]) {
    case "description":
      c.description = rest(1)
      return true
    case "mtu":
      c.mtu = w[1] ?? ""
      return w.length === 2
    case "tcp-mss":
      c.tcpMss = w[1] ?? ""
      return w.length === 2
    case "shutdown":
      c.shutdown = true
      return w.length === 1
    case "dhcp":
      if (w[1] !== "default-route" || w[2] !== "distance" || w.length !== 4) return false
      c.dhcpDistance = w[3]
      return true
    // A WAN that dials (#109); the password is read only as being set.
    case "pppoe":
      if (w[1] === "username" && w.length === 3) c.pppoeUsername = w[2]
      else if (w[1] === "password" && w.length >= 3) c.pppoePasswordSet = true
      else if (w[1] === "service-name" && w.length === 3) c.pppoeServiceName = w[2]
      else if (w[1] === "default-route" && w[2] === "distance" && w.length === 4) c.pppoeDistance = w[3]
      else return false
      return true
    case "ipv4":
    case "ipv6":
      if (w[1] !== "address" || w.length !== 3) return false
      // A lease or a session, not an address (#104, #109).
      if (w[0] === "ipv4" && w[2] === "dhcp") {
        c.dhcp = true
        return true
      }
      if (w[0] === "ipv4" && w[2] === "pppoe") {
        c.pppoe = true
        return true
      }
      if (w[0] === "ipv4" && !w[2].includes("/")) return false
      ;(w[0] === "ipv4" ? c.ipv4 : c.ipv6).push(w[2])
      return true
    case "vrf":
      c.vrf = w[1] ?? ""
      return w.length === 2
    case "cgnat":
      if (w[1] !== "inside" && w[1] !== "outside") return false
      c.cgnat = w[1]
      return true
    case "urpf":
      if (!["strict", "loose", "off"].includes(w[1])) return false
      c.urpf = w[1] as Urpf
      return true
    case "vlan":
      c.vlan = w[1] ?? ""
      c.vlanInner = w[2] === "inner" ? (w[3] ?? "") : ""
      return true
    case "linux-name":
      c.linuxName = rest(1)
      return true
    case "mac-address":
      c.macAddress = w[1] ?? ""
      return true
    case "member":
      if (!c.bundle || w.length !== 2) return false
      c.members.push(w[1])
      return true
    case "lacp":
      if (w[1] === "mode" && (w[2] === "active" || w[2] === "passive")) c.lacpMode = w[2]
      else if (w[1] === "rate" && (w[2] === "fast" || w[2] === "slow")) c.lacpRate = w[2]
      else return false
      return true
    case "load-balance":
      if (!["l2", "l23", "l34"].includes(w[1])) return false
      c.loadBalance = w[1] as LoadBalance
      return true
  }
  return false
}

/** Every port and bundle of the configuration tree, as the form edits them. */
export function readInterfaces(instances: Instance[]): InterfaceConfig[] {
  return instances
    .filter((i) => i.mode === PORT_MODE || i.mode === BUNDLE_MODE)
    .map((i) => {
      const c = emptyInterface(i.path[0].replace(/^interface\s+/, ""))
      c.bundle = i.mode === BUNDLE_MODE
      for (const l of i.lines) if (!read(c, l.text)) c.others.push(l.text)
      return c
    })
}

/** `cur` set when it differs from `old`: the old line removed first, as the Settings page does. */
function swap(out: string[], old: string, cur: string, line: (v: string) => string) {
  if (old === cur) return
  if (old) out.push(`no ${line(old)}`)
  if (cur) out.push(line(cur))
}

function lists(out: string[], old: string[], cur: string[], line: (v: string) => string) {
  for (const v of old) if (!cur.includes(v)) out.push(`no ${line(v)}`)
  for (const v of cur) if (!old.includes(v)) out.push(line(v))
}

/**
 * The lines that take an interface from `old` to `cur`, removals before
 * additions so an address can be replaced. `description`, `mtu` and
 * `shutdown` keep the forms confirmed on the box (docs/prisma-integration.md 1.1).
 */
export function interfaceLines(old: InterfaceConfig, cur: InterfaceConfig): string[] {
  const out: string[] = []
  const d = cur.description.trim()
  if (d !== old.description) out.push(d ? `description ${d}` : "no description")
  if (cur.mtu !== old.mtu) out.push(cur.mtu ? `mtu ${cur.mtu}` : `no mtu ${old.mtu}`)
  if (cur.tcpMss !== old.tcpMss) out.push(cur.tcpMss ? `tcp-mss ${cur.tcpMss}` : "no tcp-mss")
  if (cur.shutdown !== old.shutdown) out.push(cur.shutdown ? "shutdown" : "no shutdown")
  // A typed address goes before the lease comes, and comes after it goes (#104).
  if (cur.dhcp && !old.dhcp) lists(out, old.ipv4, cur.ipv4, (a) => `ipv4 address ${a}`)
  if (cur.dhcp !== old.dhcp) out.push(cur.dhcp ? "ipv4 address dhcp" : "no ipv4 address dhcp")
  if (!(cur.dhcp && !old.dhcp)) lists(out, old.ipv4, cur.ipv4, (a) => `ipv4 address ${a}`)
  if (cur.dhcpDistance !== old.dhcpDistance) out.push(cur.dhcpDistance ? `dhcp default-route distance ${cur.dhcpDistance}` : "no dhcp default-route distance")
  pppoeLines(out, old, cur)
  lists(out, old.ipv6, cur.ipv6, (a) => `ipv6 address ${a}`)
  swap(out, old.vrf, cur.vrf, (v) => `vrf ${v}`)
  swap(out, old.cgnat, cur.cgnat, (v) => `cgnat ${v}`)
  swap(out, old.urpf, cur.urpf, (v) => `urpf ${v}`)
  // PREF64 goes before advertisements are suppressed and after they are turned on (#61).
  if (cur.suppressRa && !old.suppressRa) lists(out, old.pref64, cur.pref64, (p) => `ipv6 nd nat64 ${p}`)
  if (cur.suppressRa !== old.suppressRa) out.push(cur.suppressRa ? "ipv6 nd suppress-ra" : "no ipv6 nd suppress-ra")
  if (!(cur.suppressRa && !old.suppressRa)) lists(out, old.pref64, cur.pref64, (p) => `ipv6 nd nat64 ${p}`)
  const vlan = (c: InterfaceConfig) => (c.vlan ? `${c.vlan}${c.vlanInner ? ` inner ${c.vlanInner}` : ""}` : "")
  swap(out, vlan(old), vlan(cur), (v) => `vlan ${v}`)
  swap(out, old.linuxName, cur.linuxName.trim(), (v) => `linux-name ${v}`)
  swap(out, old.macAddress, cur.macAddress.trim().toLowerCase(), (v) => `mac-address ${v}`)
  if (cur.mpls !== old.mpls) out.push(cur.mpls ? "mpls" : "no mpls")
  if (cur.bundle) {
    lists(out, old.members, cur.members, (m) => `member ${m}`)
    swap(out, old.lacpMode, cur.lacpMode, (v) => `lacp mode ${v}`)
    swap(out, old.lacpRate, cur.lacpRate, (v) => `lacp rate ${v}`)
    swap(out, old.loadBalance, cur.loadBalance, (v) => `load-balance ${v}`)
  }
  return out
}

/** `pppoe ...` after `ipv4 address pppoe`; `no ipv4 address pppoe` takes every one of them (#109). */
function pppoeLines(out: string[], old: InterfaceConfig, cur: InterfaceConfig) {
  if (old.pppoe && !cur.pppoe) {
    out.push("no ipv4 address pppoe")
    return
  }
  if (cur.pppoe && !old.pppoe) out.push("ipv4 address pppoe")
  if (!cur.pppoe) return
  swap(out, old.pppoeUsername, cur.pppoeUsername.trim(), (v) => `pppoe username ${v}`)
  if (cur.pppoePassword) out.push(`pppoe password ${cur.pppoePassword}`)
  swap(out, old.pppoeServiceName, cur.pppoeServiceName.trim(), (v) => `pppoe service-name ${v}`)
  swap(out, old.pppoeDistance, cur.pppoeDistance.trim(), (v) => `pppoe default-route distance ${v}`)
}

/** The staged change for one interface; staging it again replaces it. `typed`: the box answers SetConfig (#46). */
export function interfaceChange(old: InterfaceConfig, cur: InterfaceConfig, typed = false): ConfigChange {
  if (typed) return interfaceChangeTyped(old, cur)
  const lines = interfaceLines(old, cur)
  // A PPPoE password is never shown, even in the staged list (#109).
  const shown = lines.map((l) => l.replace(/^pppoe password .*/, "pppoe password <set, not shown>"))
  return { path: interfacePath(cur.name), lines, shown, label: `edit ${cur.name}`, key: `interface ${cur.name}` }
}

// --- Typed (Prisma 0.149.20, #46) ----------------------------------------------

/**
 * The ports and bundles from GetConfig's interfaces, over what the tree says
 * for the statements GetConfig does not type yet (a bundle's members, LACP,
 * load balancing, and the OSPF, IS-IS and VRRP lines listed as others).
 */
export function readInterfacesTyped(typed: TypedInterface[], instances: Instance[]): InterfaceConfig[] {
  const fromTree = readInterfaces(instances)
  return typed.map((t) => {
    const base = fromTree.find((c) => c.name === t.name) ?? emptyInterface(t.name)
    const c: InterfaceConfig = { ...base, ...typedFields(t), bundle: t.kind === "bundle" || base.bundle }
    // The tree's lines the typed fields cover are not "others".
    c.others = base.others.filter((l) => !TYPED_LINE.test(l))
    return c
  })
}

/** Lines GetConfig types: they never show among an interface's others in the typed form. */
const TYPED_LINE = /^(no )?(description|mtu|tcp-mss|shutdown|ipv[46] address|dhcp default-route distance|pppoe|vrf|cgnat|urpf|vlan|linux-name|mac-address|ipv6 nd suppress-ra|ipv6 nd nat64)\b|^mpls$/

function typedFields(t: TypedInterface) {
  return {
    description: t.description,
    mtu: n2s(t.mtu),
    tcpMss: n2s(t.tcp_mss),
    shutdown: t.shutdown,
    ipv4: [...t.ipv4],
    dhcp: !!t.ipv4_dhcp,
    dhcpDistance: n2s(t.dhcp_distance),
    pppoe: !!t.ipv4_pppoe,
    pppoeUsername: t.pppoe_username ?? "",
    pppoePassword: "",
    pppoePasswordSet: !!t.pppoe_password_set,
    pppoeServiceName: t.pppoe_service_name ?? "",
    pppoeDistance: n2s(t.pppoe_distance),
    ipv6: [...t.ipv6],
    vrf: n2s(t.vrf),
    cgnat: (t.cgnat_role || "") as CgnatRole,
    urpf: (t.urpf || "") as Urpf,
    // `router_advertisements` is `no ipv6 nd suppress-ra`; the form asks the opposite.
    suppressRa: !t.router_advertisements,
    pref64: [...(t.pref64 ?? [])],
    vlan: n2s(t.vlan_outer),
    vlanInner: n2s(t.vlan_inner),
    linuxName: t.linux_name,
    macAddress: t.mac_address,
    mpls: !!t.mpls,
  }
}

/** The InterfaceConfig fields of the box that differ between `a` and `b`, by their names in the contract. */
export function typedInterfaceFields(a: InterfaceConfig, b: InterfaceConfig): string[] {
  const same = (x: string[], y: string[]) => x.length === y.length && x.every((v, i) => v === y[i])
  const out: string[] = []
  if (b.description.trim() !== a.description) out.push("description")
  if (b.mtu !== a.mtu) out.push("mtu")
  if (b.tcpMss !== a.tcpMss) out.push("tcp_mss")
  if (b.shutdown !== a.shutdown) out.push("shutdown")
  if (!same(a.ipv4, b.ipv4)) out.push("ipv4")
  if (b.dhcp !== a.dhcp) out.push("ipv4_dhcp")
  if (b.dhcpDistance !== a.dhcpDistance) out.push("dhcp_distance")
  // `no ipv4 address pppoe` takes the rest with it (#109).
  if (b.pppoe !== a.pppoe) out.push("ipv4_pppoe")
  if (b.pppoe) {
    if (b.pppoeUsername.trim() !== a.pppoeUsername) out.push("pppoe_username")
    if (b.pppoePassword) out.push("pppoe_password")
    if (b.pppoeServiceName.trim() !== a.pppoeServiceName) out.push("pppoe_service_name")
    if (b.pppoeDistance.trim() !== a.pppoeDistance) out.push("pppoe_distance")
  }
  if (!same(a.ipv6, b.ipv6)) out.push("ipv6")
  if (b.vrf !== a.vrf) out.push("vrf")
  if (b.cgnat !== a.cgnat) out.push("cgnat_role")
  if (urpfTyped(b.urpf) !== urpfTyped(a.urpf)) out.push("urpf")
  if (b.suppressRa !== a.suppressRa) out.push("router_advertisements")
  if (!same(a.pref64, b.pref64)) out.push("pref64")
  if (b.vlan !== a.vlan || b.vlanInner !== a.vlanInner) out.push("vlan")
  if (b.linuxName.trim() !== a.linuxName) out.push("linux_name")
  if (b.macAddress.trim().toLowerCase() !== a.macAddress) out.push("mac_address")
  if (b.mpls !== a.mpls) out.push("mpls")
  return out
}

/** The box types uRPF as "", "strict" or "loose": "off" is its "". */
const urpfTyped = (u: Urpf) => (u === "off" ? "" : u)

export function toTypedInterface(c: InterfaceConfig): Partial<TypedInterface> & { name: string } {
  return {
    name: c.name,
    description: c.description.trim(),
    mtu: s2n(c.mtu),
    tcp_mss: s2n(c.tcpMss),
    shutdown: c.shutdown,
    ipv4: c.ipv4,
    ipv4_dhcp: c.dhcp,
    dhcp_distance: s2n(c.dhcpDistance),
    ipv4_pppoe: c.pppoe,
    pppoe_username: c.pppoeUsername.trim(),
    pppoe_password: c.pppoePassword,
    pppoe_service_name: c.pppoeServiceName.trim(),
    pppoe_distance: s2n(c.pppoeDistance.trim()),
    ipv6: c.ipv6,
    vrf: s2n(c.vrf),
    cgnat_role: c.cgnat,
    urpf: urpfTyped(c.urpf),
    router_advertisements: !c.suppressRa,
    pref64: c.pref64,
    vlan_outer: s2n(c.vlan),
    vlan_inner: s2n(c.vlanInner),
    linux_name: c.linuxName.trim(),
    mac_address: c.macAddress.trim().toLowerCase(),
    mpls: c.mpls,
  }
}

/**
 * One SetConfig naming the fields that changed, and the bundle's untyped
 * statements as lines (sent first: a new bundle's `member` creates it).
 */
function interfaceChangeTyped(old: InterfaceConfig, cur: InterfaceConfig): ConfigChange {
  const fields = typedInterfaceFields(old, cur)
  const lines: string[] = []
  if (cur.bundle) {
    lists(lines, old.members, cur.members, (m) => `member ${m}`)
    swap(lines, old.lacpMode, cur.lacpMode, (v) => `lacp mode ${v}`)
    swap(lines, old.lacpRate, cur.lacpRate, (v) => `lacp rate ${v}`)
    swap(lines, old.loadBalance, cur.loadBalance, (v) => `load-balance ${v}`)
  }
  const object = toTypedInterface(cur)
  return {
    path: interfacePath(cur.name),
    lines,
    typed: fields.length ? [typedSet({ interface: object }, fields)] : [],
    summary: describeSet(fields, object as Record<string, unknown>),
    label: `edit ${cur.name}`,
    key: `interface ${cur.name}`,
  }
}

/** Shut down or enable at once: one field. */
export function shutdownChange(name: string, down: boolean, typed: boolean): ConfigChange {
  const label = `${down ? "shut down" : "enable"} ${name}`
  if (!typed) return { path: interfacePath(name), lines: [down ? "shutdown" : "no shutdown"], label }
  return { path: interfacePath(name), lines: [], typed: [typedSet({ interface: { name, shutdown: down } }, ["shutdown"])], summary: [`shutdown ${down}`], label }
}

// --- Validation: what the form refuses before anything reaches the box. ---
// BigInt() rather than literals: the build targets ES2017.

/** Why an address cannot be added to `family` on `iface`, or null. `all` is every interface, to catch overlaps. */
export function addressProblem(family: "ipv4" | "ipv6", cidr: string, iface: InterfaceConfig, all: InterfaceConfig[]): string | null {
  const v = cidr.trim()
  if (!v) return "type an address with its prefix length"
  const p = parse(v)
  if (!p || (family === "ipv4") !== (p.bits === 32)) {
    return family === "ipv4" ? "not an IPv4 address with a prefix length (A.B.C.D/M)" : "not an IPv6 address with a prefix length (X:X::X:X/M)"
  }
  if (p.len === 0) return "a /0 is not an interface address"
  const host = p.n & ((BigInt(1) << BigInt(p.bits - p.len)) - BigInt(1))
  if (p.bits === 32 && p.len <= 30) {
    if (host === BigInt(0)) return "this is the network address of the prefix; use a host address"
    if (host === (BigInt(1) << BigInt(32 - p.len)) - BigInt(1)) return "this is the broadcast address of the prefix"
  }
  if (p.bits === 32 && p.n >> BigInt(28) === BigInt(14)) return "a multicast address cannot be an interface address"
  if (p.bits === 128 && p.n >> BigInt(120) === BigInt(0xff)) return "a multicast address cannot be an interface address"
  for (const other of all) {
    // The same prefix in another VRF is a different network.
    const self = other.name === iface.name
    if (!self && other.vrf !== iface.vrf) continue
    for (const a of family === "ipv4" ? (self ? iface.ipv4 : other.ipv4) : self ? iface.ipv6 : other.ipv6) {
      const q = parse(a)
      if (!q) continue
      if (q.n === p.n) return self ? "already on this interface" : `already configured on ${other.name}`
      const len = Math.min(p.len, q.len)
      if (!self && network(p, len) === network(q, len)) return `overlaps ${a} on ${other.name}`
    }
  }
  return null
}

const MAC = /^[0-9a-f]{2}(:[0-9a-f]{2}){5}$/i
const int = (v: string, min: number, max: number) => /^\d+$/.test(v) && Number(v) >= min && Number(v) <= max

/** Problems with the scalar fields, by field; addresses are checked as they are added. */
export function fieldProblems(c: InterfaceConfig): Partial<Record<keyof InterfaceConfig, string>> {
  const out: Partial<Record<keyof InterfaceConfig, string>> = {}
  if (c.mtu && !int(c.mtu, MTU_MIN, MTU_MAX)) out.mtu = `a number from ${MTU_MIN} to ${MTU_MAX}`
  if (c.tcpMss && !int(c.tcpMss, 536, 9000)) out.tcpMss = "a number from 536 to 9000"
  if (c.vrf && !int(c.vrf, 1, 4294967295)) out.vrf = "a VRF table id from 1 to 4294967295"
  if (c.vlan && !int(c.vlan, 1, 4094)) out.vlan = "a VLAN id from 1 to 4094"
  if (c.vlanInner && !int(c.vlanInner, 1, 4094)) out.vlanInner = "a VLAN id from 1 to 4094"
  if (c.vlanInner && !c.vlan) out.vlanInner = "an inner VLAN needs the outer one"
  if (c.macAddress.trim() && !MAC.test(c.macAddress.trim())) out.macAddress = "six hex pairs, e.g. 02:00:00:00:00:01"
  if (/\s/.test(c.linuxName.trim())) out.linuxName = "one word"
  if (c.suppressRa && c.pref64.length) out.pref64 = "PREF64 travels in router advertisements: they must not be suppressed"
  Object.assign(out, dhcpProblems(c), pppoeProblems(c))
  return out
}

/**
 * Whether SetConfig takes an interface on this release: on Prisma 0.150.2 it always fails with
 * UNKNOWN (its `pref64` cannot reach the box's worker; fixed in 0.150.3), so the form writes
 * lines there, as the box's notes advise (#62).
 */
export function interfaceSetWorks(release: string | undefined): boolean {
  const m = /^v?(\d+)\.(\d+)\.(\d+)/.exec(release?.trim() ?? "")
  return !(m && m[1] === "0" && m[2] === "150" && m[3] === "2")
}
