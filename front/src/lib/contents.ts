/**
 * Whose content an address is (#130): the catalog's types and pure helpers. Relative imports only,
 * so the unit tests load it.
 */

export type ContentSource = "manual" | "dns" | "list" | "asn"

/** The sources in the order of trust: the first wins. */
export const SOURCES: ContentSource[] = ["manual", "dns", "list", "asn"]

export interface ContentRefresh {
  source: ContentSource
  at: string
  ok: boolean
  prefixes: number
  error: string | null
}

export interface Content {
  id: string
  /** The shipped content's key; null for one an administrator added. */
  key: string | null
  name: string
  color: string
  /** A CDN serving many sites: its tag does not say which. */
  shared: boolean
  asns: number[]
  domains: string[]
  enabled: boolean
  updated_at: string
  prefixes: Partial<Record<ContentSource, number>>
  refresh: ContentRefresh[]
}

export interface Catalog {
  contents: Content[]
  refreshing: boolean
  auto_refresh: boolean
  lists: Record<string, string[]>
}

export interface ContentMatch {
  content_id: string
  key: string | null
  name: string
  color: string
  shared: boolean
  prefix: string
  source: ContentSource
}

export interface ContentLookup {
  address: string
  content: ContentMatch | null
  matches: ContentMatch[]
}

export type Classified = ContentMatch & { address: string }

/** Every prefix a content holds. */
export const totalPrefixes = (c: Pick<Content, "prefixes">) => SOURCES.reduce((n, s) => n + (c.prefixes[s] ?? 0), 0)

/** The oldest successful refresh, and whether any source failed at its last. */
export function refreshState(c: Pick<Content, "refresh">): { at: string | null; failed: ContentRefresh[] } {
  const ok = c.refresh.filter((r) => r.ok).map((r) => r.at).sort()
  return { at: ok[0] ?? null, failed: c.refresh.filter((r) => !r.ok) }
}

/** Prefixes typed by the operator: one per line, or separated by commas or spaces; "#" starts a comment. */
export function splitPrefixes(text: string): string[] {
  const out: string[] = []
  for (const line of text.split("\n")) {
    for (const p of line.replace(/#.*/, "").split(/[\s,;]+/)) {
      if (p && !out.includes(p)) out.push(p)
    }
  }
  return out
}

/** ASNs typed as "15169, AS36040 as43515". Null when one is not a number. */
export function splitAsns(text: string): number[] | null {
  const out: number[] = []
  for (const p of text.split(/[\s,;]+/).filter(Boolean)) {
    const n = Number(p.replace(/^as/i, ""))
    if (!Number.isInteger(n) || n <= 0) return null
    if (!out.includes(n)) out.push(n)
  }
  return out
}

/** The address part of a peer or a route ("192.0.2.1", "2001:db8::/32"); null for an interface name. */
export function addressOf(text: string): string | null {
  const t = text.trim()
  const ip = t.split("/")[0]
  return /^[0-9.]+$/.test(ip) || ip.includes(":") ? t : null
}
