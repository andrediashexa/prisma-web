/**
 * Display filters for the packet viewer (#136), in Wireshark's spirit:
 *
 *   tcp.port == 443 and ip.addr == 192.0.2.10
 *   dns or icmp
 *   not arp && frame.len > 100
 *   ip.addr == 198.51.100.0/24
 *   dns.qry.name contains "example"
 *
 * A field alone is true when the packet has it. `==` is true when any of the packet's values is
 * equal (an address against a prefix: inside it); `!=` when it has the field and none is. Pure, so the unit tests load
 * it.
 */
import { valuesOf, type FilterValue, type Packet } from "./pcap.ts"

export class FilterError extends Error {}

type Node =
  | { kind: "or" | "and"; a: Node; b: Node }
  | { kind: "not"; a: Node }
  | { kind: "has"; field: string }
  | { kind: "cmp"; field: string; op: Op; value: string }

type Op = "==" | "!=" | ">" | "<" | ">=" | "<=" | "contains"

const TOKEN = /\s*(\(|\)|==|!=|>=|<=|>|<|&&|\|\||!|"[^"]*"|[A-Za-z0-9_.:/-]+)/y

function tokenize(text: string): string[] {
  const out: string[] = []
  TOKEN.lastIndex = 0
  let at = 0
  while (at < text.length) {
    if (/^\s*$/.test(text.slice(at))) break
    TOKEN.lastIndex = at
    const m = TOKEN.exec(text)
    if (!m) throw new FilterError(`Cannot read the filter at "${text.slice(at).trim()}".`)
    out.push(m[1])
    at = TOKEN.lastIndex
  }
  return out
}

const OPS = new Set(["==", "!=", ">", "<", ">=", "<=", "contains", "eq", "ne", "gt", "lt", "ge", "le"])
const WORD_OP: Record<string, Op> = { eq: "==", ne: "!=", gt: ">", lt: "<", ge: ">=", le: "<=" }

/** Compiles a display filter; an empty one keeps every packet. Throws FilterError. */
export function compileFilter(text: string): (p: Packet) => boolean {
  const toks = tokenize(text.trim())
  if (!toks.length) return () => true
  let i = 0
  const peek = () => toks[i]
  const next = () => toks[i++]
  const word = (t: string | undefined, ...w: string[]) => t !== undefined && w.includes(t.toLowerCase())

  function or(): Node {
    let a = and()
    while (word(peek(), "or", "||")) {
      next()
      a = { kind: "or", a, b: and() }
    }
    return a
  }
  function and(): Node {
    let a = not()
    while (word(peek(), "and", "&&")) {
      next()
      a = { kind: "and", a, b: not() }
    }
    return a
  }
  function not(): Node {
    if (word(peek(), "not", "!")) {
      next()
      return { kind: "not", a: not() }
    }
    return primary()
  }
  function primary(): Node {
    const t = next()
    if (t === undefined) throw new FilterError("The filter ends too early.")
    if (t === "(") {
      const n = or()
      if (next() !== ")") throw new FilterError("A parenthesis is not closed.")
      return n
    }
    if (!/^[a-z][a-z0-9_.]*$/i.test(t)) throw new FilterError(`"${t}" is not a field.`)
    const field = t.toLowerCase()
    if (peek() !== undefined && OPS.has(peek()!.toLowerCase())) {
      const raw = next().toLowerCase()
      const op = (WORD_OP[raw] ?? raw) as Op
      const v = next()
      if (v === undefined) throw new FilterError(`"${t} ${raw}" needs a value.`)
      return { kind: "cmp", field, op, value: v.startsWith('"') ? v.slice(1, -1) : v }
    }
    return { kind: "has", field }
  }

  const tree = or()
  if (i < toks.length) throw new FilterError(`Unexpected "${toks[i]}".`)
  return (p) => evaluate(tree, p)
}

function evaluate(n: Node, p: Packet): boolean {
  switch (n.kind) {
    case "or":
      return evaluate(n.a, p) || evaluate(n.b, p)
    case "and":
      return evaluate(n.a, p) && evaluate(n.b, p)
    case "not":
      return !evaluate(n.a, p)
    case "has": {
      return valuesOf(p, n.field).some((x) => x !== 0)
    }
    case "cmp": {
      const vs = valuesOf(p, n.field)
      if (n.op === "!=") return vs.length > 0 && !vs.some((v) => equal(v, n.value))
      if (n.op === "==") return vs.some((v) => equal(v, n.value))
      if (n.op === "contains") return vs.some((v) => String(v).toLowerCase().includes(n.value.toLowerCase()))
      const want = Number(n.value)
      if (Number.isNaN(want)) return false
      return vs.some((v) => typeof v === "number" && (n.op === ">" ? v > want : n.op === "<" ? v < want : n.op === ">=" ? v >= want : v <= want))
    }
  }
}

function equal(v: FilterValue, want: string): boolean {
  if (typeof v === "number") {
    const n = Number(want)
    return !Number.isNaN(n) && v === n
  }
  if (want.includes("/") && (v.includes(".") || v.includes(":"))) return inPrefix(v, want)
  return v.toLowerCase() === want.toLowerCase() || sameV6(v, want)
}

function sameV6(a: string, b: string): boolean {
  if (!a.includes(":") || !b.includes(":")) return false
  const x = v6Bits(a)
  const y = v6Bits(b)
  return x !== null && x === y
}

function v4Bits(a: string): number | null {
  const p = a.split(".")
  if (p.length !== 4) return null
  let n = 0
  for (const x of p) {
    const v = Number(x)
    if (!Number.isInteger(v) || v < 0 || v > 255) return null
    n = n * 256 + v
  }
  return n
}

function v6Bits(a: string): bigint | null {
  const [head, tail] = a.toLowerCase().split("::")
  const h = head ? head.split(":") : []
  const t = tail !== undefined && tail ? tail.split(":") : []
  if (a.split("::").length > 2) return null
  const fill = a.includes("::") ? 8 - h.length - t.length : 0
  const words = [...h, ...Array(Math.max(0, fill)).fill("0"), ...t]
  if (words.length !== 8) return null
  let n = BigInt(0)
  for (const w of words) {
    if (!/^[0-9a-f]{1,4}$/.test(w)) return null
    n = (n << BigInt(16)) | BigInt(parseInt(w, 16))
  }
  return n
}

/** Whether an address is inside a prefix, IPv4 or IPv6. */
export function inPrefix(addr: string, prefix: string): boolean {
  const [net, lenText] = prefix.split("/")
  const len = Number(lenText)
  if (addr.includes(":") && net.includes(":")) {
    const a = v6Bits(addr)
    const n = v6Bits(net)
    if (a === null || n === null || !(len >= 0 && len <= 128)) return false
    const shift = BigInt(128 - len)
    return len === 0 || a >> shift === n >> shift
  }
  const a = v4Bits(addr)
  const n = v4Bits(net)
  if (a === null || n === null || !(len >= 0 && len <= 32)) return false
  if (len === 0) return true
  const div = 2 ** (32 - len)
  return Math.floor(a / div) === Math.floor(n / div)
}

/** The fields a filter may ask, for the help. */
export const FILTER_FIELDS = [
  "frame.len",
  "eth.addr eth.src eth.dst",
  "vlan.id",
  "ip.addr ip.src ip.dst ip.ttl ip.proto",
  "ipv6.addr ipv6.src ipv6.dst",
  "tcp.port tcp.srcport tcp.dstport tcp.len tcp.flags.syn tcp.flags.ack tcp.flags.rst tcp.flags.fin",
  "udp.port udp.srcport udp.dstport",
  "port",
  "icmp.type icmpv6.type",
  "dns.qry.name dns.qry.type dns.a dns.flags.response",
  "arp tcp udp icmp icmpv6 dns ip ipv6 vlan",
]
