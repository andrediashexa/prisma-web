/**
 * Tunnels (Prisma 0.156.10, #626; WireGuard 0.156.11, #627; prisma-web #101; IPsec 0.156.12, #628,
 * prisma-web #102): `interface tun<n>`
 * as the form holds it, the lines that take it from one state to another, and what the box's
 * commit check would refuse.
 *
 * A tunnel's own statements (`tunnel ...`) are read as fields (GetConfig area `tunnels`) and
 * written only as lines; the rest - description, addresses, vrf, mtu, tcp-mss, shutdown - is its
 * interface's, written as lines in the same block so one change is one Edit. A WireGuard key is
 * write only: typed or generated on the box, never read, and never in what the staged list shows.
 * An IPsec preshared key is as write only, and the peer needs the same one: it is typed, or made
 * here and shown once in the form, before it is staged. A certificate is named from the box's store.
 */

import type { TypedInterface } from "@/lib/typed-config"

import { isIpv4, isIpv6 } from "./config-model.ts"
import { qualityErrors, qualityFields, qualityLines, type QualityFields, type QualityState, type TypedQuality } from "./quality.ts"

/** `TunnelConfig`, area `tunnels`: the keys only as set or not; its path quality from 0.156.16 (#105). */
export interface TypedTunnel extends TypedQuality {
  name: string
  mode: string
  /** With source_interface, what the source resolved to at the last commit (read only). */
  source: string
  /** `tunnel source <interface>` (Prisma 0.156.14, #104): the interface whose address the source follows. */
  source_interface?: string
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
  // IPsec's (0.156.12): absent on an older box.
  ike_preshared_key_set?: boolean
  ike_certificate?: string
  ike_ca?: string
  ike_local_id?: string
  ike_remote_id?: string
  ike_proposals?: string[]
  esp_proposals?: string[]
  ike_lifetime?: number
  sa_lifetime?: number
  /** -1 is the default (10 s), 0 is off. */
  dpd?: number
  /** "ipsec" on a GRE tunnel IPsec protects. */
  protection?: string
  ike_local_selectors?: string[]
  ike_remote_selectors?: string[]
}

/** One CHILD SA of an IPsec tunnel, with the dataplane's counters for it. */
export interface ChildSa {
  spi_in: string
  spi_out: string
  state: string
  age_seconds: number
  rekey_in_seconds: number
  suite: string
  bytes_in: number
  bytes_out: number
  packets_in: number
  packets_out: number
}

/** A certificate or a CA in the box's IPsec store: never its key. */
export interface PkiItem {
  name: string
  kind: "certificate" | "ca" | string
  subject: string
  issuer: string
  not_after: string
  sha256_fingerprint: string
  key_held: boolean
}

/** `ListTunnels`: a tunnel as the dataplane has it, and its path as the prober measures it (#105). */
export interface TunnelState extends QualityState {
  name: string
  mode: string
  /** In 0.0.0.0/8 (or 100::/64) while the interface it follows has no address: see isPlaceholder. */
  source: string
  source_interface?: string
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
  ike_state?: string
  ike_peer?: string
  ike_peer_behind_nat?: boolean
  ike_established_seconds?: number
  ike_suite?: string
  child_sas?: ChildSa[]
  last_failure?: string
  last_failure_at?: string
  ike_unreadable?: string
}

export const MODES = ["gre", "ipip", "wireguard", "ipsec"] as const
export type Mode = "" | (typeof MODES)[number]
export const MODE_LABEL: Record<string, string> = { gre: "GRE", ipip: "IPIP", wireguard: "WireGuard", ipsec: "IPsec" }

/** What the box's screens say of a tunnel that does not encrypt; the contract asks a UI to say it too. */
export const NOT_ENCRYPTED = "NOT ENCRYPTED"
/** Any change to a WireGuard tunnel's statements rebuilds it (clients.md, 0.156.11). */
export const WG_REBUILD = "Committing rebuilds the WireGuard tunnel: the peer re-handshakes and its counters restart."
/** The default listen and peer port. */
export const WG_PORT = 51820
export const MASKED = "<set, not shown>"
/** Changing an IPsec statement ends the IKE SA and negotiates it again; protection on GRE rebuilds. */
export const IPSEC_RENEGOTIATE = "Committing ends the tunnel's IKE SA and negotiates it again: a few seconds without traffic."
/** What the box offers when no proposal is stated, in that order. */
export const DEFAULT_IKE = ["aes256gcm16-prfsha384-ecp384", "aes256gcm16-prfsha256-ecp256", "aes256gcm16-prfsha256-modp2048", "aes256-sha256-modp2048"]
export const DEFAULT_ESP = ["aes256gcm16", "aes256-sha256"]

/** A private or preshared key: kept, generated on the box, typed, or (preshared only) removed. */
export type KeyAction = "keep" | "generate" | "type" | "remove"

export interface TunnelForm extends QualityFields {
  name: string
  mode: Mode
  source: string
  /** The interface the source follows (#104); when set, `source` is not sent. */
  sourceInterface: string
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
  /** GRE over IPsec: `tunnel protection ipsec`. */
  protection: boolean
  /** How IKE authenticates this end: a preshared key or a certificate from the store. */
  auth: "psk" | "certificate"
  /** The IPsec preshared key: kept, made here ("generate", its text then shown in the form) or typed. */
  psk: KeyAction
  pskText: string
  pskHeld: boolean
  certificate: string
  ca: string
  localId: string
  remoteId: string
  ikeProposals: string
  espProposals: string
  ikeLifetime: string
  saLifetime: string
  dpd: string
  localSelectors: string
  remoteSelectors: string
}

const words = (s: string) => s.split(/[\s,]+/).filter(Boolean)
const n2s = (n: number) => (n ? String(n) : "")
const int = (v: string) => (/^\d+$/.test(v.trim()) ? Number(v.trim()) : NaN)

/** The form for a tunnel as read (its tunnel statements and its interface), or a new one named `name`. */
export function tunnelForm(name: string, t?: TypedTunnel, i?: TypedInterface): TunnelForm {
  return {
    name,
    mode: (t?.mode ?? "") as Mode,
    // A followed source reads as what it resolved to: the interface is the statement.
    source: t?.source_interface ? "" : (t?.source ?? ""),
    sourceInterface: t?.source_interface ?? "",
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
    protection: t?.protection === "ipsec",
    auth: t?.ike_certificate ? "certificate" : "psk",
    psk: t?.ike_preshared_key_set ? "keep" : "type",
    pskText: "",
    pskHeld: !!t?.ike_preshared_key_set,
    certificate: t?.ike_certificate ?? "",
    ca: t?.ike_ca ?? "",
    localId: t?.ike_local_id ?? "",
    remoteId: t?.ike_remote_id ?? "",
    ikeProposals: (t?.ike_proposals ?? []).join(" "),
    espProposals: (t?.esp_proposals ?? []).join(" "),
    ikeLifetime: n2s(t?.ike_lifetime ?? 0),
    saLifetime: n2s(t?.sa_lifetime ?? 0),
    dpd: t?.dpd !== undefined && t.dpd >= 0 ? String(t.dpd) : "",
    localSelectors: (t?.ike_local_selectors ?? []).join(", "),
    remoteSelectors: (t?.ike_remote_selectors ?? []).join(", "),
    ...qualityFields(t),
  }
}

/** Is the tunnel IPsec's: mode ipsec, or GRE with `tunnel protection ipsec`. */
export const isProtected = (f: { mode: string; protection: boolean }) => f.mode === "ipsec" || (f.mode === "gre" && f.protection)

/** A preshared key made in the browser: 32 letters and digits, about 190 bits. */
export function generatePsk(random: (b: Uint8Array) => Uint8Array = (b) => crypto.getRandomValues(b)): string {
  const A = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"
  let out = ""
  while (out.length < 32) {
    for (const b of random(new Uint8Array(48))) {
      // 248 is 4 * 62: what is above it would make some letters likelier.
      if (b < 248 && out.length < 32) out += A[b % 62]
    }
  }
  return out
}

/** Why the box takes no preshared key `v` (src/prismash/ipsec.py), or null. */
export function pskError(v: string): string | null {
  if (v.length < 16 || v.length > 128) return "a preshared key is 16 to 128 characters"
  if ([...v].some((c) => c.charCodeAt(0) < 33 || c.charCodeAt(0) > 126 || c === '"' || c === "\\"))
    return "printable characters with no space, quote or backslash"
  if (v.startsWith("0x") || v.startsWith("0s")) return "may not start with 0x or 0s, which strongSwan reads as hex or base64"
  return null
}

const ENCRYPTION = ["aes128", "aes192", "aes256", "aes128gcm16", "aes192gcm16", "aes256gcm16", "aes128gcm128", "aes256gcm128"]
const INTEGRITY = ["sha256", "sha384", "sha512"]
const PRF = ["prfsha256", "prfsha384", "prfsha512"]
const DH = ["modp2048", "modp3072", "modp4096", "modp6144", "modp8192", "ecp256", "ecp384", "ecp521", "ecp256bp", "ecp384bp", "ecp512bp", "curve25519", "x25519", "curve448", "x448"]
const ESN = ["esn", "noesn"]
/** What the commit check refuses, with the box's reason. */
const WEAK: Record<string, string> = {
  des: "DES is a 56-bit key: broken",
  "3des": "3DES is a 64-bit block cipher",
  cast128: "CAST is a 64-bit block cipher",
  blowfish: "Blowfish is a 64-bit block cipher",
  null: "NULL encryption carries the traffic in clear",
  md5: "MD5 is broken",
  sha1: "SHA-1 is refused: SHA-2 only",
  sha: "SHA-1 is refused: SHA-2 only",
  prfsha1: "SHA-1 is refused: SHA-2 only",
  prfmd5: "MD5 is broken",
  aesxcbc: "AES-XCBC is not SHA-2",
  modp768: "DH group 1 is 768 bits",
  modp1024: "DH group 2 is 1024 bits",
  modp1536: "DH group 5 is 1536 bits",
  modp1024s160: "DH group 22 is 1024 bits",
  modp2048s224: "DH group 23 has a 224-bit subgroup",
  modp2048s256: "DH group 24 has a 256-bit subgroup",
  chacha20poly1305: "ChaCha20-Poly1305 is not offered for IPsec: AES-GCM or AES-CBC with SHA-2",
}

/** Why the box reads, or its commit check refuses, a proposal for `kind`, or null. */
export function proposalError(p: string, kind: "ike" | "esp"): string | null {
  const toks = p.split("-")
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(p)) return `${p}: algorithms joined by '-', e.g. aes256gcm16-prfsha384-ecp384`
  const unknown = toks.find((t) => ![ENCRYPTION, INTEGRITY, PRF, DH, ESN].some((l) => l.includes(t)) && !(t in WEAK))
  if (unknown) return `${p}: '${unknown}' is not an algorithm the router knows`
  const weak = toks.find((t) => t in WEAK)
  if (weak) return `${p}: ${WEAK[weak]}`
  const enc = toks.filter((t) => ENCRYPTION.includes(t))
  if (enc.length === 0) return `${p}: no cipher - AES-GCM (aes256gcm16) or AES-CBC (aes256) with SHA-2`
  if (enc.some((t) => !t.includes("gcm")) && !toks.some((t) => INTEGRITY.includes(t))) return `${p}: AES-CBC needs sha256, sha384 or sha512`
  if (kind === "ike" && !toks.some((t) => DH.includes(t))) return `${p}: an IKE proposal needs a DH group (ecp384, ecp256, curve25519, modp2048)`
  if (kind === "ike" && toks.some((t) => ESN.includes(t))) return `${p}: esn belongs in an ESP proposal`
  return null
}

/** Why an import would be refused before it is sent (the box says the rest), or null. */
export function pkiImportError(kind: "certificate" | "ca", name: string, pem: string): string | null {
  if (!isStoreName(name.trim())) return "a name: letters, digits, '_', '.' and '-', up to 63"
  const blocks = [...pem.matchAll(/-----BEGIN ([A-Z ]+)-----/g)].map((m) => m[1])
  if (blocks.includes("ENCRYPTED PRIVATE KEY") || pem.includes("Proc-Type: 4,ENCRYPTED")) return "the key is encrypted: export it without its passphrase"
  const certs = blocks.filter((b) => b === "CERTIFICATE").length
  const keys = blocks.filter((b) => b.endsWith("PRIVATE KEY")).length
  if (kind === "ca" && (certs !== 1 || keys)) return "a CA is one CERTIFICATE block and no key"
  if (kind === "certificate" && (certs !== 1 || keys !== 1)) return "one CERTIFICATE block and its PRIVATE KEY"
  return null
}

const isId = (v: string) => v.length >= 1 && v.length <= 128 && /^[A-Za-z0-9@._:=,*/-]+$/.test(v)
const isStoreName = (v: string) => /^[A-Za-z0-9][A-Za-z0-9_.-]{0,62}$/.test(v)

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
  source_interface?: string
  destination: string
  underlay_vrf: number
  listen_port: number
  peer_public_key: string
  protection?: string
  ike_remote_id?: string
}

/** An interface a tunnel's source may follow (#104): whether it has an address, typed or leased. */
export interface SourceCandidate {
  name: string
  addressed: boolean
}

/** What the `tunnel source` statement says: the interface followed, or the address. */
export const sourceOf = (f: Pick<TunnelForm, "source" | "sourceInterface">) => f.sourceInterface.trim() || f.source.trim()
const otherSource = (o: OtherTunnel) => o.source_interface || o.source

/** The box's placeholder source while the interface a tunnel follows has no address (#104). */
export const isPlaceholder = (a: string) => /^0\.0\.0\.\d+$/.test(a) || /^100::(\d+)?$/.test(a)

/** The interfaces a source may follow: not a tunnel nor the loopback, with an address or DHCP. */
export function sourceCandidates(interfaces: TypedInterface[]): SourceCandidate[] {
  return interfaces
    .filter((i) => i.name !== "lo" && !isTunnelName(i.name) && !i.name.startsWith("pppoe_session"))
    .map((i) => ({ name: i.name, addressed: i.ipv4.length > 0 || i.ipv6.length > 0 || !!i.ipv4_dhcp }))
}

/**
 * Why the box would refuse the tunnel, by field, or {} (the commit check's rules, clients.md
 * 0.156.10 and 0.156.11). `others`: the box's other tunnels; `isNew`: the name must be free;
 * `candidates`: the interfaces a source may follow (0.156.14, #104).
 */
export function tunnelErrors(
  f: TunnelForm,
  others: OtherTunnel[],
  isNew: boolean,
  store?: { name: string; kind: string }[],
  candidates?: SourceCandidate[],
): Record<string, string> {
  const e: Record<string, string> = {}
  const wg = f.mode === "wireguard"
  const ipsec = isProtected(f)
  const follows = f.sourceInterface.trim()
  if (!isTunnelName(f.name)) e.name = "tun0 to tun1023"
  else if (isNew && others.some((o) => o.name === f.name)) e.name = `${f.name} already exists`
  if (!f.mode) e.mode = "a tunnel needs a mode"
  if (follows) {
    const c = candidates?.find((x) => x.name === follows)
    if (!c) e.sourceInterface = `no interface ${follows} to follow`
    else if (!c.addressed) e.sourceInterface = `${follows} has no address to follow: give it one or DHCP`
  } else if (!f.source.trim()) e.source = "a tunnel needs a source"
  else if (!family(f.source.trim())) e.source = "an IPv4 or IPv6 address"
  if (!f.destination.trim()) {
    if (f.mode === "gre" && f.protection) e.destination = "GRE over IPsec needs a destination: its header carries both ends"
    else if (!wg && f.mode !== "ipsec") e.destination = "a tunnel needs a destination"
  } else if (!family(f.destination.trim())) e.destination = "an IPv4 or IPv6 address"
  else if (follows) {
    // The family is the address the interface has when the box commits.
  } else if (!e.source && family(f.source.trim()) !== family(f.destination.trim())) e.destination = "the source and the destination are of one family"
  else if (f.source.trim() === f.destination.trim()) e.destination = "one address cannot be both ends"
  if (f.underlayVrf.trim()) {
    if (wg) e.underlayVrf = "WireGuard does not take an underlay VRF"
    else if (ipsec) e.underlayVrf = "IPsec does not take an underlay VRF: IKE runs in the default table"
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
  if (!e.name && !e.source && !e.sourceInterface && !e.destination && (f.mode === "gre" || f.mode === "ipip")) {
    const twin = others.find(
      (o) =>
        o.name !== f.name &&
        o.mode === f.mode &&
        otherSource(o) === sourceOf(f) &&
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
  if (ipsec) ipsecErrors(f, others, store, e, r)
  if (!e.addresses) Object.assign(e, qualityErrors(f, addrs))
  return e
}

function ipsecErrors(
  f: TunnelForm,
  others: OtherTunnel[],
  store: { name: string; kind: string }[] | undefined,
  e: Record<string, string>,
  r: (k: keyof TunnelForm, v: string, min: number, max: number) => void,
) {
  if (f.auth === "psk") {
    if ((f.psk === "keep" && !f.pskHeld) || (f.psk !== "keep" && !f.pskText.trim())) e.psk = "type a key or generate one"
    else if (f.psk === "type" || f.psk === "generate") {
      const why = pskError(f.pskText.trim())
      if (why) e.psk = why
    }
  } else {
    if (!f.certificate.trim()) e.certificate = "this end's certificate, from the store"
    else if (!isStoreName(f.certificate.trim())) e.certificate = "a name from the store"
    else if (store && !store.some((p) => p.name === f.certificate.trim() && p.kind === "certificate")) e.certificate = `the router holds no certificate ${f.certificate.trim()}: import it first`
    if (!f.ca.trim()) e.ca = "the CA the peer's certificate is checked against"
    else if (!isStoreName(f.ca.trim())) e.ca = "a name from the store"
    else if (store && !store.some((p) => p.name === f.ca.trim() && p.kind === "ca")) e.ca = `the router holds no CA ${f.ca.trim()}: import it first`
  }
  if (f.localId.trim() && !isId(f.localId.trim())) e.localId = "an address, a name or user@name"
  if (f.remoteId.trim() && !isId(f.remoteId.trim())) e.remoteId = "an address, a name or user@name"
  for (const [k, kind] of [
    ["ikeProposals", "ike"],
    ["espProposals", "esp"],
  ] as const) {
    const why = words(f[k])
      .map((p) => proposalError(p, kind))
      .find(Boolean)
    if (why) e[k] = why
  }
  r("ikeLifetime", f.ikeLifetime, 60, 86400)
  r("saLifetime", f.saLifetime, 20, 86400)
  r("dpd", f.dpd, 0, 3600)
  for (const k of ["localSelectors", "remoteSelectors"] as const) {
    const bad = words(f[k]).find((p) => !cidr(p))
    if (bad) e[k] = `${bad}: a prefix with its length`
    else if (f.mode === "gre" && words(f[k]).length) e[k] = "GRE over IPsec protects the GRE between the two ends: no selectors"
  }
  if (!e.source && !e.sourceInterface && !e.remoteId) {
    const twin = others.find(
      (o) =>
        o.name !== f.name &&
        (o.mode === "ipsec" || (o.mode === "gre" && o.protection === "ipsec")) &&
        otherSource(o) === sourceOf(f) &&
        o.destination === f.destination.trim() &&
        (o.ike_remote_id ?? "") === f.remoteId.trim(),
    )
    if (twin) e.remoteId = `${twin.name} has the same source, destination and remote id: give each its own remote id`
  }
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
  swap(out, sourceOf(o), sourceOf(cur), (v) => `tunnel source ${v}`, "no tunnel source")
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
  ipsecLines(out, o, cur)
  swap(out, o.description, t(cur.description), (v) => `description ${v}`, "no description")
  lists(out, words(o.addresses), words(cur.addresses), address)
  swap(out, o.vrf, t(cur.vrf), (v) => `vrf ${v}`, "no vrf")
  swap(out, o.mtu, t(cur.mtu), (v) => `mtu ${v}`, "no mtu")
  swap(out, o.tcpMss, t(cur.tcpMss), (v) => `tcp-mss ${v}`, "no tcp-mss")
  out.push(...qualityLines(o, cur))
  if (cur.shutdown !== o.shutdown) out.push(cur.shutdown ? "shutdown" : "no shutdown")
  return out
}

/** A list whose order is a preference: any change sends it again whole, in its new order. */
function ordered(out: string[], old: string[], cur: string[], line: (v: string) => string) {
  if (old.join(" ") === cur.join(" ")) return
  for (const v of old) out.push(`no ${line(v)}`)
  for (const v of cur) out.push(line(v))
}

/** The IPsec statements: from `o` to `cur`, or all of `o`'s gone when IPsec no longer protects it. */
function ipsecLines(out: string[], o: TunnelForm, cur: TunnelForm) {
  const t = (v: string) => v.trim()
  const was = isProtected(o)
  const now = isProtected(cur)
  if (!was && !now) return
  if (cur.mode === "gre" && cur.protection !== (o.mode === "gre" && o.protection)) out.push(cur.protection ? "tunnel protection ipsec" : "no tunnel protection ipsec")
  else if (o.mode === "gre" && o.protection && cur.mode !== "gre") out.push("no tunnel protection ipsec")
  const none = now ? cur : { ...tunnelForm(cur.name), auth: "certificate" as const }
  const base = was ? o : tunnelForm(cur.name)
  const psk = none.auth === "psk"
  if (psk && (none.psk === "type" || none.psk === "generate")) out.push(`tunnel ipsec preshared-key ${t(none.pskText)}`)
  if (!psk && base.pskHeld) out.push(`no tunnel ipsec preshared-key ${MASKED}`)
  const cert = psk ? "" : t(none.certificate)
  const ca = psk ? "" : t(none.ca)
  swap(out, base.certificate, cert, (v) => `tunnel ipsec certificate ${v}`, "no tunnel ipsec certificate")
  swap(out, base.ca, ca, (v) => `tunnel ipsec ca ${v}`, "no tunnel ipsec ca")
  swap(out, base.localId, t(none.localId), (v) => `tunnel ipsec local-id ${v}`, "no tunnel ipsec local-id")
  swap(out, base.remoteId, t(none.remoteId), (v) => `tunnel ipsec remote-id ${v}`, "no tunnel ipsec remote-id")
  ordered(out, words(base.ikeProposals), words(none.ikeProposals), (p) => `tunnel ipsec ike-proposal ${p}`)
  ordered(out, words(base.espProposals), words(none.espProposals), (p) => `tunnel ipsec esp-proposal ${p}`)
  swap(out, base.ikeLifetime, t(none.ikeLifetime), (v) => `tunnel ipsec ike-lifetime ${v}`, "no tunnel ipsec ike-lifetime")
  swap(out, base.saLifetime, t(none.saLifetime), (v) => `tunnel ipsec sa-lifetime ${v}`, "no tunnel ipsec sa-lifetime")
  swap(out, base.dpd, t(none.dpd), (v) => `tunnel ipsec dpd ${v}`, "no tunnel ipsec dpd")
  lists(out, words(base.localSelectors), words(none.localSelectors), (p) => `tunnel ipsec local-selector ${p}`)
  lists(out, words(base.remoteSelectors), words(none.remoteSelectors), (p) => `tunnel ipsec remote-selector ${p}`)
}

/** A line as the staged list shows it: a typed key blanked, as the box blanks it. */
export const shownLine = (l: string) =>
  l.replace(/^(tunnel wireguard (?:private|preshared)-key )(?!generate$)\S+$/, `$1${MASKED}`).replace(/^(tunnel ipsec preshared-key )\S+$/, `$1${MASKED}`)

/** A tunnel's change: one Edit at its block, keyed by its name so editing it again replaces it. */
export function tunnelChange(old: TunnelForm | null, cur: TunnelForm) {
  const lines = tunnelLines(old, cur)
  const wg = cur.mode === "wireguard" || old?.mode === "wireguard"
  const ipsec = !!old && (isProtected(cur) || isProtected(old))
  return {
    path: [`interface ${cur.name}`],
    lines,
    shown: lines.map(shownLine),
    label: `${old ? "edit" : "add"} ${cur.name}`,
    key: `tunnel ${cur.name}`,
    warning: old && wg ? WG_REBUILD : ipsec ? IPSEC_RENEGOTIATE : undefined,
  }
}

/** A duration in the box's terms: 3 h 55 min, 55 min, 5 s. */
export function formatSpan(s: number): string {
  if (s < 0) return "—"
  if (s < 60) return `${s} s`
  if (s < 3600) return `${Math.floor(s / 60)} min`
  return `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min`
}

/** A handshake's or a packet's age: -1 is never (or not readable). */
export function formatAge(s: number): string {
  if (s < 0) return "never"
  if (s < 60) return `${s} s ago`
  if (s < 3600) return `${Math.floor(s / 60)} min ago`
  return `${Math.floor(s / 3600)} h ago`
}
