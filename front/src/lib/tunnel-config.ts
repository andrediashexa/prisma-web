/**
 * Tunnels (Prisma 0.156.10, #626; WireGuard 0.156.11, #627; prisma-web #101): `interface tun<n>`
 * as the form holds it, the lines that take it from one state to another, and what the box's
 * commit check would refuse.
 *
 * A tunnel's own statements (`tunnel ...`) are read as fields (GetConfig area `tunnels`) and
 * written only as lines; the rest - description, addresses, vrf, mtu, tcp-mss, shutdown - is its
 * interface's, written as lines in the same block so one change is one Edit. A WireGuard key is
 * write only: typed or generated on the box, never read, and never in what the staged list shows.
 */

import type { TypedInterface } from "@/lib/typed-config"

import { isIpv4, isIpv6 } from "./config-model.ts"

/** `TunnelConfig`, area `tunnels`: the keys only as set or not. */
export interface TypedTunnel {
  name: string
  mode: string
  source: string
  destination: string
  underlay_vrf: number
  encrypted: boolean
  listen_port: number
  peer_public_key: string
  peer_port: number
  allowed_prefixes: string[]
  keepalive: number
  private_key_set: boolean
  preshared_key_set: boolean
  public_key: string
}

/** `ListTunnels`: a tunnel as the dataplane has it. */
export interface TunnelState {
  name: string
  mode: string
  source: string
  destination: string
  underlay_vrf: number
  encrypted: boolean
  state: string
  addresses: string[]
  mtu: number
  overhead_bytes: number
  tcp_mss: number
  linux_name: string
  cgnat_translates: boolean
  public_key: string
  listen_port: number
  peer_public_key: string
  peer_endpoint: string
  peer_state: string
  handshake_age_seconds: number
  last_received_seconds: number
  rx_bytes: number
  tx_bytes: number
  rx_packets: number
  tx_packets: number
  keepalive: number
  allowed_prefixes: string[]
}

export const MODES = ["gre", "ipip", "wireguard"] as const
export type Mode = "" | (typeof MODES)[number]
export const MODE_LABEL: Record<string, string> = { gre: "GRE", ipip: "IPIP", wireguard: "WireGuard" }

/** What the box's screens say of a tunnel that does not encrypt; the contract asks a UI to say it too. */
export const NOT_ENCRYPTED = "NOT ENCRYPTED"
/** Any change to a WireGuard tunnel's statements rebuilds it (clients.md, 0.156.11). */
export const WG_REBUILD = "Committing rebuilds the WireGuard tunnel: the peer re-handshakes and its counters restart."
/** The default listen and peer port. */
export const WG_PORT = 51820
export const MASKED = "<set, not shown>"

/** A private or preshared key: kept, generated on the box, typed, or (preshared only) removed. */
export type KeyAction = "keep" | "generate" | "type" | "remove"

export interface TunnelForm {
  name: string
  mode: Mode
  source: string
  destination: string
  underlayVrf: string
  description: string
  /** Both families, commas or spaces between them. */
  addresses: string
  vrf: string
  mtu: string
  tcpMss: string
  shutdown: boolean
  listenPort: string
  peerKey: string
  peerPort: string
  allowed: string
  keepalive: string
  privateKey: KeyAction
  privateText: string
  preshared: KeyAction
  presharedText: string
  /** The box holds a private / preshared key (read as `*_key_set`). */
  privateHeld: boolean
  presharedHeld: boolean
}

const words = (s: string) => s.split(/[\s,]+/).filter(Boolean)
const n2s = (n: number) => (n ? String(n) : "")
const int = (v: string) => (/^\d+$/.test(v.trim()) ? Number(v.trim()) : NaN)

/** The form for a tunnel as read (its tunnel statements and its interface), or a new one named `name`. */
export function tunnelForm(name: string, t?: TypedTunnel, i?: TypedInterface): TunnelForm {
  return {
    name,
    mode: (t?.mode ?? "") as Mode,
    source: t?.source ?? "",
    destination: t?.destination ?? "",
    underlayVrf: n2s(t?.underlay_vrf ?? 0),
    description: i?.description ?? "",
    addresses: [...(i?.ipv4 ?? []), ...(i?.ipv6 ?? [])].join(", "),
    vrf: n2s(i?.vrf ?? 0),
    // A tunnel's interface reads 1500 when no mtu is stated, as every interface.
    mtu: i?.mtu && i.mtu !== 1500 ? String(i.mtu) : "",
    tcpMss: n2s(i?.tcp_mss ?? 0),
    shutdown: i?.shutdown ?? false,
    listenPort: n2s(t?.listen_port ?? 0),
    peerKey: t?.peer_public_key ?? "",
    peerPort: n2s(t?.peer_port ?? 0),
    allowed: (t?.allowed_prefixes ?? []).join(", "),
    keepalive: n2s(t?.keepalive ?? 0),
    privateKey: t?.private_key_set ? "keep" : "generate",
    privateText: "",
    preshared: "keep",
    presharedText: "",
    privateHeld: !!t?.private_key_set,
    presharedHeld: !!t?.preshared_key_set,
  }
}

/** The lowest tunN not used yet. */
export function nextTunnelName(used: string[]): string {
  for (let n = 0; n <= 1023; n++) if (!used.includes(`tun${n}`)) return `tun${n}`
  return ""
}

export const isTunnelName = (n: string) => /^tun(0|[1-9]\d{0,3})$/.test(n) && Number(n.slice(3)) <= 1023
/** A WireGuard key: 32 bytes, 44 characters of base64. */
export const isKey = (k: string) => /^[A-Za-z0-9+/]{43}=$/.test(k.trim())

const family = (a: string) => (isIpv4(a) ? 4 : isIpv6(a) ? 6 : 0)
function cidr(v: string): 4 | 6 | 0 {
  const [a, l, extra] = v.split("/")
  if (extra !== undefined || l === undefined || !/^\d+$/.test(l)) return 0
  const f = family(a)
  return f && Number(l) <= (f === 4 ? 32 : 128) ? f : 0
}
function range(v: string, min: number, max: number): string | null {
  if (!v.trim()) return null
  const n = int(v)
  return Number.isNaN(n) || n < min || n > max ? `${min} to ${max}` : null
}

/** Another tunnel as the form compares against it: its statements and its ports. */
export interface OtherTunnel {
  name: string
  mode: string
  source: string
  destination: string
  underlay_vrf: number
  listen_port: number
  peer_public_key: string
}

/**
 * Why the box would refuse the tunnel, by field, or {} (the commit check's rules, clients.md
 * 0.156.10 and 0.156.11). `others`: the box's other tunnels; `isNew`: the name must be free.
 */
export function tunnelErrors(f: TunnelForm, others: OtherTunnel[], isNew: boolean): Record<string, string> {
  const e: Record<string, string> = {}
  const wg = f.mode === "wireguard"
  if (!isTunnelName(f.name)) e.name = "tun0 to tun1023"
  else if (isNew && others.some((o) => o.name === f.name)) e.name = `${f.name} already exists`
  if (!f.mode) e.mode = "a tunnel needs a mode"
  if (!f.source.trim()) e.source = "a tunnel needs a source"
  else if (!family(f.source.trim())) e.source = "an IPv4 or IPv6 address"
  if (!f.destination.trim()) {
    if (!wg) e.destination = "a tunnel needs a destination"
  } else if (!family(f.destination.trim())) e.destination = "an IPv4 or IPv6 address"
  else if (!e.source && family(f.source.trim()) !== family(f.destination.trim())) e.destination = "the source and the destination are of one family"
  else if (f.source.trim() === f.destination.trim()) e.destination = "one address cannot be both ends"
  if (f.underlayVrf.trim()) {
    if (wg) e.underlayVrf = "WireGuard does not take an underlay VRF"
    else if (Number.isNaN(int(f.underlayVrf))) e.underlayVrf = "a table id"
  }
  const addrs = words(f.addresses)
  const bad = addrs.find((a) => !cidr(a))
  if (bad) e.addresses = `${bad}: an address with its length`
  else if (wg) {
    const odd = addrs.find((a) => !(cidr(a) === 4 ? ["30", "31"] : ["126", "127"]).includes(a.split("/")[1]))
    if (odd) e.addresses = `${odd}: a WireGuard tunnel's address is a /30, /31, /126 or /127`
  }
  const r = (k: keyof TunnelForm, v: string, min: number, max: number) => {
    const why = range(v, min, max)
    if (why) e[k] = why
  }
  r("vrf", f.vrf, 1, 4294967295)
  r("mtu", f.mtu, 1280, 9216)
  r("tcpMss", f.tcpMss, 536, 9000)
  if (!e.name && !e.source && !e.destination && f.mode && !wg) {
    const twin = others.find(
      (o) =>
        o.name !== f.name &&
        o.mode === f.mode &&
        o.source === f.source.trim() &&
        o.destination === f.destination.trim() &&
        String(o.underlay_vrf || "") === f.underlayVrf.trim(),
    )
    if (twin) e.destination = `${twin.name} already has these ends`
  }
  if (wg) {
    r("listenPort", f.listenPort, 1, 65535)
    r("peerPort", f.peerPort, 1, 65535)
    r("keepalive", f.keepalive, 1, 65535)
    if (!f.peerKey.trim()) e.peerKey = "the peer's public key"
    else if (!isKey(f.peerKey)) e.peerKey = "44 characters of base64, as wg prints a key"
    if (f.privateKey === "keep" && !f.privateHeld) e.privateKey = "generate one or type one"
    if (f.privateKey === "type" && !isKey(f.privateText)) e.privateKey = "44 characters of base64, as wg prints a key"
    if (f.preshared === "type" && !isKey(f.presharedText)) e.preshared = "44 characters of base64, as wg prints a key"
    const badPrefix = words(f.allowed).find((p) => !cidr(p))
    if (badPrefix) e.allowed = `${badPrefix}: a prefix with its length`
    const port = (p: number | string) => Number(p) || WG_PORT
    const wgs = others.filter((o) => o.name !== f.name && o.mode === "wireguard")
    const samePort = wgs.find((o) => port(o.listen_port) === port(f.listenPort))
    if (samePort && !e.listenPort) e.listenPort = `${port(f.listenPort)} is ${samePort.name}'s`
    const sameKey = wgs.find((o) => o.peer_public_key && o.peer_public_key === f.peerKey.trim())
    if (sameKey && !e.peerKey) e.peerKey = `${sameKey.name} has this peer`
  }
  return e
}

/** The interface statements of the block: `cur` set when it differs from `old`. */
function swap(out: string[], old: string, cur: string, line: (v: string) => string, none: string) {
  if (old === cur) return
  out.push(cur ? line(cur) : none)
}
function lists(out: string[], old: string[], cur: string[], line: (v: string) => string) {
  for (const v of old) if (!cur.includes(v)) out.push(`no ${line(v)}`)
  for (const v of cur) if (!old.includes(v)) out.push(line(v))
}
const address = (a: string) => `${cidr(a) === 6 ? "ipv6" : "ipv4"} address ${a}`

/**
 * The lines at `interface tun<n>` that take the tunnel from `old` (null: a new one) to `cur`:
 * the mode first (it makes the tunnel), removals before additions. A key held and not changed is
 * not sent; one removed is sent as read, masked, and the back end gives it its key (#100).
 */
export function tunnelLines(old: TunnelForm | null, cur: TunnelForm): string[] {
  const o = old ?? tunnelForm(cur.name)
  const out: string[] = []
  const t = (v: string) => v.trim()
  if (cur.mode !== o.mode) out.push(`tunnel mode ${cur.mode}`)
  swap(out, o.source, t(cur.source), (v) => `tunnel source ${v}`, "no tunnel source")
  swap(out, o.destination, t(cur.destination), (v) => `tunnel destination ${v}`, "no tunnel destination")
  swap(out, o.underlayVrf, t(cur.underlayVrf), (v) => `tunnel underlay vrf ${v}`, "no tunnel underlay vrf")
  const wg = cur.mode === "wireguard"
  const wasWg = o.mode === "wireguard"
  if (wg) {
    swap(out, o.listenPort, t(cur.listenPort), (v) => `tunnel wireguard listen-port ${v}`, "no tunnel wireguard listen-port")
    if (cur.privateKey === "generate") out.push("tunnel wireguard private-key generate")
    if (cur.privateKey === "type") out.push(`tunnel wireguard private-key ${t(cur.privateText)}`)
    swap(out, o.peerKey, t(cur.peerKey), (v) => `tunnel wireguard peer-public-key ${v}`, "no tunnel wireguard peer-public-key")
    swap(out, o.peerPort, t(cur.peerPort), (v) => `tunnel wireguard peer-port ${v}`, "no tunnel wireguard peer-port")
    lists(out, wasWg ? words(o.allowed) : [], words(cur.allowed), (p) => `tunnel wireguard allowed-prefix ${p}`)
    swap(out, o.keepalive, t(cur.keepalive), (v) => `tunnel wireguard keepalive ${v}`, "no tunnel wireguard keepalive")
    if (cur.preshared === "generate") out.push("tunnel wireguard preshared-key generate")
    if (cur.preshared === "type") out.push(`tunnel wireguard preshared-key ${t(cur.presharedText)}`)
    if (cur.preshared === "remove" && cur.presharedHeld) out.push(`no tunnel wireguard preshared-key ${MASKED}`)
  } else if (wasWg) {
    // Out of WireGuard: its statements go with it.
    if (o.listenPort) out.push("no tunnel wireguard listen-port")
    if (o.privateHeld) out.push(`no tunnel wireguard private-key ${MASKED}`)
    if (o.peerKey) out.push("no tunnel wireguard peer-public-key")
    if (o.peerPort) out.push("no tunnel wireguard peer-port")
    for (const p of words(o.allowed)) out.push(`no tunnel wireguard allowed-prefix ${p}`)
    if (o.keepalive) out.push("no tunnel wireguard keepalive")
    if (o.presharedHeld) out.push(`no tunnel wireguard preshared-key ${MASKED}`)
  }
  swap(out, o.description, t(cur.description), (v) => `description ${v}`, "no description")
  lists(out, words(o.addresses), words(cur.addresses), address)
  swap(out, o.vrf, t(cur.vrf), (v) => `vrf ${v}`, "no vrf")
  swap(out, o.mtu, t(cur.mtu), (v) => `mtu ${v}`, "no mtu")
  swap(out, o.tcpMss, t(cur.tcpMss), (v) => `tcp-mss ${v}`, "no tcp-mss")
  if (cur.shutdown !== o.shutdown) out.push(cur.shutdown ? "shutdown" : "no shutdown")
  return out
}

/** A line as the staged list shows it: a typed key blanked, as the box blanks it. */
export const shownLine = (l: string) => l.replace(/^(tunnel wireguard (?:private|preshared)-key )(?!generate$)\S+$/, `$1${MASKED}`)

/** A tunnel's change: one Edit at its block, keyed by its name so editing it again replaces it. */
export function tunnelChange(old: TunnelForm | null, cur: TunnelForm) {
  const lines = tunnelLines(old, cur)
  const wg = cur.mode === "wireguard" || old?.mode === "wireguard"
  return {
    path: [`interface ${cur.name}`],
    lines,
    shown: lines.map(shownLine),
    label: `${old ? "edit" : "add"} ${cur.name}`,
    key: `tunnel ${cur.name}`,
    warning: old && wg ? WG_REBUILD : undefined,
  }
}

/** A handshake's or a packet's age: -1 is never (or not readable). */
export function formatAge(s: number): string {
  if (s < 0) return "never"
  if (s < 60) return `${s} s ago`
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  return `${Math.floor(s / 3600)} h ago`
}
