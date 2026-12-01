/**
 * The BNG's configuration as fields (Prisma 0.155.7, #99): the `pppoe` block and RADIUS under
 * `aaa`, as the forms hold them, what they send to SetConfig and the fields they name.
 *
 * Secrets are write only: a local user's password, a RADIUS server's and a Disconnect/CoA
 * client's secret are never read; empty keeps the one configured, and a new user, server or
 * client needs one. A summary never carries one. Every SetConfig names its fields: the IPv6
 * ones and the shapers are applied only when named, and an empty mask would clear the rest.
 */

import type {
  TypedPppoe,
  TypedPppoeLocalUser,
  TypedRadius,
  TypedRadiusClient,
  TypedRadiusServer,
  TypedRateProfile,
} from "@/lib/typed-config"

import { isIpv4, isIpv6 } from "./config-model.ts"

/** A list typed as words: commas or spaces between them. */
export const words = (s: string) => s.split(/[\s,]+/).filter(Boolean)

const int = (v: string) => (/^\d+$/.test(v.trim()) ? Number(v.trim()) : NaN)

/** Why `v` is not a whole number in [min, max], or null; "" is allowed (no statement). */
function range(v: string, min: number, max: number): string | null {
  if (!v.trim()) return null
  const n = int(v)
  return Number.isNaN(n) || n < min || n > max ? `${min} to ${max}` : null
}

function cidr(v: string, family: 4 | 6, minLen = 0, maxLen = family === 4 ? 32 : 128): boolean {
  const [a, l, extra] = v.split("/")
  if (extra !== undefined || l === undefined || !/^\d+$/.test(l)) return false
  return Number(l) >= minLen && Number(l) <= maxLen && (family === 4 ? isIpv4(a) : isIpv6(a))
}

const ipv4ToInt = (a: string) => a.split(".").reduce((n, o) => n * 256 + Number(o), 0)

/** An `address-pool`: an IPv4 prefix, or a range whose first address is not after its last. */
export function addressPoolError(v: string): string | null {
  const [a, b, extra] = v.split("-")
  if (b === undefined) return cidr(v, 4) ? null : `${v}: a prefix (100.64.0.0/22) or a range (100.64.0.10-100.64.0.200)`
  if (extra !== undefined || !isIpv4(a) || !isIpv4(b)) return `${v}: a range is two IPv4 addresses`
  return ipv4ToInt(a) <= ipv4ToInt(b) ? null : `${v}: the first address is after the last`
}

// --- PPPoE --------------------------------------------------------------------

export const AUTH_METHODS = ["pap", "chap", "mschap-v2"] as const
export const ENFORCERS = ["", "shaper", "policer"] as const

export interface PppoeForm {
  interfaces: string
  gateway: string
  address_pools: string
  dns_servers: string
  /** Empty: no statement, all three offered. */
  authentication: string[]
  session_limit: string
  mtu: string
  tcp_mss: string
  ac_name: string
  rate_down: string
  rate_up: string
  rate_limit_download: string
  rate_limit_upload: string
  ipv6_enable: boolean
  ipv6_prefix_pools: string
  /** `<prefix> /<length>` each, as "2001:db8:200::/40 /56". */
  ipv6_delegated_pools: string
  ipv6_dns_servers: string
}

const n2s = (n: number | null | undefined) => (n ? String(n) : "")

export function pppoeForm(p?: TypedPppoe | null): PppoeForm {
  return {
    interfaces: (p?.interfaces ?? []).join(", "),
    gateway: p?.gateway ?? "",
    address_pools: (p?.address_pools ?? []).join(", "),
    dns_servers: (p?.dns_servers ?? []).join(", "),
    authentication: [...(p?.authentication ?? [])],
    session_limit: n2s(p?.session_limit),
    mtu: n2s(p?.mtu),
    tcp_mss: n2s(p?.tcp_mss),
    ac_name: p?.ac_name ?? "",
    rate_down: n2s(p?.rate_limit_default_down_kbit),
    rate_up: n2s(p?.rate_limit_default_up_kbit),
    rate_limit_download: p?.rate_limit_download ?? "",
    rate_limit_upload: p?.rate_limit_upload ?? "",
    ipv6_enable: !!p?.ipv6_enable,
    ipv6_prefix_pools: (p?.ipv6_prefix_pools ?? []).join(", "),
    ipv6_delegated_pools: (p?.ipv6_delegated_pools ?? []).map((d) => `${d.prefix} /${d.length}`).join(", "),
    ipv6_dns_servers: (p?.ipv6_dns_servers ?? []).join(", "),
  }
}

/** "2001:db8:200::/40 /56, …" as pools; null for an entry that is not one. */
function delegated(s: string): ({ prefix: string; length: number } | null)[] {
  const out: ({ prefix: string; length: number } | null)[] = []
  const toks = words(s)
  for (let i = 0; i < toks.length; i++) {
    const len = /^\/?(\d+)$/.exec(toks[i + 1] ?? "")
    if (toks[i].includes(":") && len) {
      out.push({ prefix: toks[i], length: Number(len[1]) })
      i++
    } else {
      out.push(null)
    }
  }
  return out
}

export type PppoeErrors = Partial<Record<keyof PppoeForm, string>>

/** What the form would have the box refuse, field by field. A block needs a gateway and an access interface. */
export function pppoeErrors(f: PppoeForm): PppoeErrors {
  const e: PppoeErrors = {}
  const set = (k: keyof PppoeForm, why: string | null) => {
    if (why) e[k] = why
  }
  const ifaces = words(f.interfaces)
  set("interfaces", ifaces.length === 0 ? "at least one access interface" : ifaces.length > 16 ? "at most 16" : null)
  set("gateway", !f.gateway.trim() ? "required" : isIpv4(f.gateway.trim()) ? null : "an IPv4 address")
  set("address_pools", words(f.address_pools).map(addressPoolError).find(Boolean) ?? null)
  const dns = words(f.dns_servers)
  set("dns_servers", dns.length > 2 ? "at most 2" : dns.find((a) => !isIpv4(a)) ? "IPv4 addresses" : null)
  set("session_limit", range(f.session_limit, 1, 1_000_000))
  set("mtu", range(f.mtu, 576, 1500))
  set("tcp_mss", range(f.tcp_mss, 536, 1460))
  set("ac_name", /\s/.test(f.ac_name.trim()) ? "one word" : null)
  set("rate_down", range(f.rate_down, 1, 100_000_000))
  set("rate_up", range(f.rate_up, 1, 100_000_000))
  if (!e.rate_down && !e.rate_up && !f.rate_down.trim() !== !f.rate_up.trim()) e.rate_up = "both rates or neither"
  const prefixes = words(f.ipv6_prefix_pools)
  set("ipv6_prefix_pools", prefixes.find((p) => !cidr(p, 6, 16, 64)) ? "IPv6 prefixes, /16 to /64" : null)
  const pools = delegated(f.ipv6_delegated_pools)
  const badPool = pools.find((p) => !p || !cidr(p.prefix, 6) || p.length < 16 || p.length > 64 || p.length < Number(p.prefix.split("/")[1]))
  set("ipv6_delegated_pools", pools.length && badPool !== undefined ? "each a prefix and the length delegated: 2001:db8:200::/40 /56" : null)
  const dns6 = words(f.ipv6_dns_servers)
  set("ipv6_dns_servers", dns6.length > 2 ? "at most 2" : dns6.find((a) => !isIpv6(a)) ? "IPv6 addresses" : null)
  return e
}

/** The block as SetConfig takes it. */
export function pppoeObject(f: PppoeForm): Partial<TypedPppoe> {
  const n = (v: string) => (v.trim() ? int(v) : 0)
  return {
    interfaces: words(f.interfaces),
    gateway: f.gateway.trim(),
    address_pools: words(f.address_pools),
    dns_servers: words(f.dns_servers),
    authentication: AUTH_METHODS.filter((m) => f.authentication.includes(m)),
    session_limit: n(f.session_limit),
    mtu: n(f.mtu),
    tcp_mss: n(f.tcp_mss),
    ac_name: f.ac_name.trim(),
    rate_limit_default_down_kbit: n(f.rate_down),
    rate_limit_default_up_kbit: n(f.rate_up),
    rate_limit_download: f.rate_limit_download,
    rate_limit_upload: f.rate_limit_upload,
    ipv6_enable: f.ipv6_enable,
    ipv6_prefix_pools: words(f.ipv6_prefix_pools),
    ipv6_delegated_pools: delegated(f.ipv6_delegated_pools).filter((p) => p !== null),
    ipv6_dns_servers: words(f.ipv6_dns_servers),
  }
}

/** The contract's field names the form changed, `rate_limit_default` for both rates. */
export function pppoeFields(before: PppoeForm, after: PppoeForm): string[] {
  const a = pppoeObject(after)
  const b = pppoeObject(before)
  const same = (k: keyof TypedPppoe) => JSON.stringify(a[k]) === JSON.stringify(b[k])
  const out: string[] = []
  for (const k of [
    "interfaces",
    "gateway",
    "address_pools",
    "dns_servers",
    "authentication",
    "session_limit",
    "mtu",
    "tcp_mss",
    "ac_name",
  ] as const) {
    if (!same(k)) out.push(k)
  }
  if (!same("rate_limit_default_down_kbit") || !same("rate_limit_default_up_kbit")) out.push("rate_limit_default")
  for (const k of ["rate_limit_download", "rate_limit_upload", "ipv6_enable", "ipv6_prefix_pools", "ipv6_delegated_pools", "ipv6_dns_servers"] as const) {
    if (!same(k)) out.push(k)
  }
  return out
}

/** Words for the staged list: `field value` for each field named. */
export function pppoeSummary(fields: string[], f: PppoeForm): string[] {
  const o = pppoeObject(f)
  const show = (v: unknown) => {
    const t = Array.isArray(v) ? v.map((x) => (typeof x === "object" ? `${x.prefix} /${x.length}` : x)).join(", ") : String(v ?? "")
    return t === "" || t === "0" || t === "false" ? "(none)" : t
  }
  return fields.map((k) =>
    k === "rate_limit_default" ? `rate_limit_default ${o.rate_limit_default_down_kbit ? `${o.rate_limit_default_down_kbit}/${o.rate_limit_default_up_kbit} kbit/s` : "(none)"}` : `${k} ${show(o[k as keyof TypedPppoe])}`,
  )
}

// --- Lists with secrets: local users, RADIUS servers, Disconnect/CoA clients ----------

export interface SecretRow {
  /** The key: a user's name or an address. */
  key: string
  /** Typed now; "" keeps the one configured. */
  secret: string
  /** The box holds one (read as `password_set` / `secret_set`). */
  held: boolean
}

/** A row's problem: a key once, a new row with a secret, a secret of one word. */
function secretRowError(rows: SecretRow[], i: number, keyError: (k: string) => string | null, what: string): string | null {
  const r = rows[i]
  const k = r.key.trim()
  const bad = keyError(k)
  if (bad) return bad
  if (rows.slice(0, i).some((x) => x.key.trim() === k)) return `${k} is listed twice`
  if (!r.held && !r.secret) return `${k} is new: it needs a ${what}`
  if (/\s/.test(r.secret)) return `the ${what} is one word`
  return null
}

/** What changed in a list of secret rows: added, removed, a secret typed. Never the secret itself. */
export function secretChanges(before: SecretRow[], after: SecretRow[], what: string): string[] {
  const keys = new Set(before.map((r) => r.key))
  const out = before.filter((b) => !after.some((a) => a.key.trim() === b.key)).map((b) => `remove ${b.key}`)
  for (const a of after) {
    const k = a.key.trim()
    if (!keys.has(k)) out.push(`add ${k} (${what} set, not shown)`)
    else if (a.secret) out.push(`${k}: new ${what} (set, not shown)`)
  }
  return out
}

export const userRows = (users: TypedPppoeLocalUser[]): SecretRow[] => users.map((u) => ({ key: u.name, secret: "", held: !!u.password_set }))

export function userErrors(rows: SecretRow[]): (string | null)[] {
  return rows.map((_, i) => secretRowError(rows, i, (k) => (!k ? "a name" : /\s/.test(k) ? "one word" : null), "password"))
}

export const usersObject = (rows: SecretRow[]): TypedPppoeLocalUser[] => rows.map((r) => ({ name: r.key.trim(), password: r.secret }))

export interface ServerRow extends SecretRow {
  auth_port: string
  acct_port: string
  role: string
  priority: string
}

export const ROLES = ["both", "auth", "acct"] as const

export const serverRows = (servers: TypedRadiusServer[]): ServerRow[] =>
  servers.map((s) => ({
    key: s.address,
    secret: "",
    held: !!s.secret_set,
    auth_port: s.auth_port && s.auth_port !== 1812 ? String(s.auth_port) : "",
    acct_port: s.acct_port && s.acct_port !== 1813 ? String(s.acct_port) : "",
    role: s.role || "both",
    priority: n2s(s.priority),
  }))

export function serverErrors(rows: ServerRow[]): (string | null)[] {
  if (rows.length > 8) return rows.map((_, i) => (i >= 8 ? "at most 8 servers" : null))
  return rows.map(
    (r, i) =>
      secretRowError(rows, i, (k) => (isIpv4(k) ? null : "an IPv4 address"), "secret") ??
      (range(r.auth_port, 1, 65535) && "the authentication port is 1 to 65535") ??
      (range(r.acct_port, 1, 65535) && "the accounting port is 1 to 65535") ??
      (range(r.priority, 1, 255) && "the priority is 1 to 255") ??
      (rows.some((x, j) => j !== i && x.priority.trim() && x.priority.trim() === r.priority.trim()) ? `priority ${r.priority.trim()} is given twice` : null),
  )
}

export const serversObject = (rows: ServerRow[]): TypedRadiusServer[] =>
  rows.map((r) => ({
    address: r.key.trim(),
    secret: r.secret,
    auth_port: r.auth_port.trim() ? int(r.auth_port) : 0,
    acct_port: r.acct_port.trim() ? int(r.acct_port) : 0,
    role: r.role === "both" ? "" : r.role,
    priority: r.priority.trim() ? int(r.priority) : 0,
  }))

/** A server's settings changed, beyond the secret (which secretChanges says). */
export function serverChanges(before: ServerRow[], after: ServerRow[]): string[] {
  const out = secretChanges(before, after, "secret")
  for (const a of after) {
    const b = before.find((x) => x.key === a.key.trim())
    if (b && (b.auth_port !== a.auth_port.trim() || b.acct_port !== a.acct_port.trim() || b.role !== a.role || b.priority !== a.priority.trim())) {
      out.push(`${b.key}: ports ${a.auth_port.trim() || 1812}/${a.acct_port.trim() || 1813}, role ${a.role}, priority ${a.priority.trim() || "next"}`)
    }
  }
  return out
}

export const clientRows = (clients: TypedRadiusClient[]): SecretRow[] => clients.map((c) => ({ key: c.address, secret: "", held: !!c.secret_set }))

export function clientErrors(rows: SecretRow[]): (string | null)[] {
  return rows.map((_, i) => (i >= 16 ? "at most 16 clients" : secretRowError(rows, i, (k) => (isIpv4(k) ? null : "an IPv4 address"), "secret")))
}

export const clientsObject = (rows: SecretRow[]): TypedRadiusClient[] => rows.map((r) => ({ address: r.key.trim(), secret: r.secret }))

// --- RADIUS settings and rate profiles -------------------------------------------

export interface RadiusForm {
  mode: string
  timeout: string
  retries: string
  dead_time: string
  nas_identifier: string
  interim: string
  listen: string
  port: string
}

/** null (no statement) is "", 0 is "0": `retries 0` and `interim-interval 0` are values. */
const o2s = (n: number | null | undefined) => (n === null || n === undefined ? "" : String(n))

export function radiusForm(r?: TypedRadius | null): RadiusForm {
  return {
    mode: r?.mode ?? "",
    timeout: o2s(r?.timeout_seconds),
    retries: o2s(r?.retries),
    dead_time: o2s(r?.dead_time_seconds),
    nas_identifier: r?.nas_identifier ?? "",
    interim: o2s(r?.interim_interval_seconds),
    listen: r?.dynamic_authorization_listen ?? "",
    port: r?.dynamic_authorization_listen && r.dynamic_authorization_port && r.dynamic_authorization_port !== 3799 ? String(r.dynamic_authorization_port) : "",
  }
}

export function radiusErrors(f: RadiusForm): Partial<Record<keyof RadiusForm, string>> {
  const e: Partial<Record<keyof RadiusForm, string>> = {}
  const set = (k: keyof RadiusForm, why: string | null) => {
    if (why) e[k] = why
  }
  set("timeout", range(f.timeout, 1, 60))
  set("retries", range(f.retries, 0, 10))
  set("dead_time", range(f.dead_time, 1, 3600))
  set("interim", range(f.interim, 0, 86400))
  set("nas_identifier", /\s/.test(f.nas_identifier.trim()) ? "one word" : null)
  set("listen", f.listen.trim() && !isIpv4(f.listen.trim()) ? "an IPv4 address the box holds" : null)
  set("port", f.port.trim() && !f.listen.trim() ? "a port needs the listener's address" : range(f.port, 1, 65535))
  return e
}

const opt = (v: string) => (v.trim() ? int(v) : null)

export function radiusObject(f: RadiusForm): Partial<TypedRadius> {
  return {
    mode: f.mode,
    timeout_seconds: opt(f.timeout),
    retries: opt(f.retries),
    dead_time_seconds: opt(f.dead_time),
    nas_identifier: f.nas_identifier.trim(),
    interim_interval_seconds: opt(f.interim),
    dynamic_authorization_listen: f.listen.trim(),
    dynamic_authorization_port: f.listen.trim() ? (opt(f.port) ?? 0) : 0,
  }
}

/** The fields the settings form changed, as `radius.<field>`; the listener and its port are one. */
export function radiusFields(before: RadiusForm, after: RadiusForm): string[] {
  const map: [keyof RadiusForm, string][] = [
    ["mode", "radius.mode"],
    ["timeout", "radius.timeout_seconds"],
    ["retries", "radius.retries"],
    ["dead_time", "radius.dead_time_seconds"],
    ["nas_identifier", "radius.nas_identifier"],
    ["interim", "radius.interim_interval_seconds"],
  ]
  const out = map.filter(([k]) => before[k].trim() !== after[k].trim()).map(([, f]) => f)
  if (before.listen.trim() !== after.listen.trim() || before.port.trim() !== after.port.trim()) out.push("radius.dynamic_authorization")
  return out
}

export interface ProfileRow {
  name: string
  down: string
  up: string
}

export const profileRows = (p: TypedRateProfile[]): ProfileRow[] => p.map((x) => ({ name: x.name, down: String(x.down_kbit), up: String(x.up_kbit) }))

export function profileErrors(rows: ProfileRow[]): (string | null)[] {
  return rows.map((r, i) => {
    const n = r.name.trim()
    if (!n || /\s/.test(n)) return "a one-word name"
    if (rows.slice(0, i).some((x) => x.name.trim() === n)) return `${n} is listed twice`
    return range(r.down || "x", 0, 100_000_000) ? "the download rate is kbit/s, 0 for no limit" : range(r.up || "x", 0, 100_000_000) ? "the upload rate is kbit/s, 0 for no limit" : null
  })
}

export const profilesObject = (rows: ProfileRow[]): TypedRateProfile[] => rows.map((r) => ({ name: r.name.trim(), down_kbit: int(r.down), up_kbit: int(r.up) }))

export function profileChanges(before: ProfileRow[], after: ProfileRow[]): string[] {
  const out = before.filter((b) => !after.some((a) => a.name.trim() === b.name)).map((b) => `remove ${b.name}`)
  for (const a of after) {
    const b = before.find((x) => x.name === a.name.trim())
    if (!b || b.down !== a.down.trim() || b.up !== a.up.trim()) out.push(`${b ? "" : "add "}${a.name.trim()} ${a.down.trim()}/${a.up.trim()} kbit/s`)
  }
  return out
}
