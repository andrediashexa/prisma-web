"use client"

import useSWR from "swr"
import { ArrowDownLeftIcon, ArrowUpRightIcon, CheckCheckIcon, MinusIcon } from "lucide-react"

import { useT } from "@/components/i18n-provider"
import { BgpStateBadge } from "@/components/widgets/bgp-widget"
import { Badge } from "@/components/ui/badge"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Skeleton } from "@/components/ui/skeleton"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { errorMessage, fetcher } from "@/lib/api"
import { capabilityGroups, frrSeconds, humanDuration, lastReset, stateFor, type BgpDetail, type BgpSession, type CapabilityState } from "@/lib/bgp-detail"
import { formatNumber } from "@/lib/format"
import { tx } from "@/lib/i18n"
import { routerApi } from "@/lib/types"
import { cn } from "@/lib/utils"

/** A figure at the top of the sheet. */
function Stat({ label, value, tone, data }: { label: string; value: React.ReactNode; tone?: "bad" | "good"; data?: string }) {
  return (
    <div className="bg-muted/40 rounded-lg border px-3 py-2" data-bgp-stat={data}>
      <div className="text-muted-foreground text-xs">{label}</div>
      <div className={cn("truncate text-lg font-semibold tabular-nums", tone === "bad" && "text-destructive", tone === "good" && "text-emerald-700 dark:text-emerald-300")}>
        {value}
      </div>
    </div>
  )
}

function Block({ title, children, data }: { title: string; children: React.ReactNode; data?: string }) {
  const { t } = useT()
  return (
    <section className="space-y-2" data-bgp-section={data}>
      <h3 className="text-muted-foreground text-xs font-medium tracking-wide uppercase">{t(title)}</h3>
      {children}
    </section>
  )
}

/** Label and value on one row; the value wraps at words, never in the middle of one. */
function Row({ label, children, data }: { label: string; children: React.ReactNode; data?: string }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-x-4 py-1.5 text-sm" data-fact={data ?? label}>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="max-w-64 text-right">{children}</dd>
    </div>
  )
}

const mono = "font-mono text-[13px]"
const hostPort = (h: string, p: number | null) => (h ? (p ? `${h.includes(":") ? `[${h}]` : h}:${p}` : h) : "—")

const CAP_ICON: Record<CapabilityState, React.ComponentType<{ className?: string }>> = {
  both: CheckCheckIcon,
  advertised: ArrowUpRightIcon,
  received: ArrowDownLeftIcon,
  none: MinusIcon,
}
const CAP_LABEL: Record<CapabilityState, string> = {
  both: tx("Negotiated (both ends)"),
  advertised: tx("Only this router offers"),
  received: tx("Only the peer offers"),
  none: tx("Neither offers"),
}

/** A family's lines FRR prints: the policies applied stay in sight, the rest goes in details. */
const isPolicy = (l: string) => /route map|prefix list|filter list|distribute list|map for|maximum prefix|default information/i.test(l)

function Overview({ d }: { d: BgpDetail }) {
  const { t } = useT()
  const reset = d.last_reset ? lastReset(d.last_reset) : null
  const ago = (s: string) => {
    const n = frrSeconds(s)
    return n == null ? s || "—" : t("{time} ago", { time: humanDuration(n, t) })
  }
  const configured = d.configured_hold_time != null && (d.configured_hold_time !== d.hold_time || d.configured_keepalive !== d.keepalive)
  const hops = [d.nexthop, d.nexthop_global, d.nexthop_local].filter(Boolean)
  return (
    <div className="space-y-6">
      <Block title={tx("Both ends")} data="ends">
        <table className="w-full text-sm">
          <thead>
            <tr className="text-muted-foreground text-left text-xs">
              <th className="w-1/4 py-1 font-normal" />
              <th className="py-1 font-normal">{t("This router")}</th>
              <th className="py-1 font-normal">{t("Peer")}</th>
            </tr>
          </thead>
          <tbody className="divide-y">
            <tr data-fact="AS">
              <td className="text-muted-foreground py-1.5">AS</td>
              <td className={cn(mono, "py-1.5 pr-3")}>{d.local_as != null ? `AS${d.local_as}` : "—"}</td>
              <td className={cn(mono, "py-1.5")}>
                {d.remote_as != null ? `AS${d.remote_as}` : "—"}{" "}
                {d.link && (
                  <Badge variant="outline" className="ml-1 font-sans text-[10px]">
                    {d.link === "internal" ? "iBGP" : "eBGP"}
                  </Badge>
                )}
              </td>
            </tr>
            <tr data-fact="Router ID">
              <td className="text-muted-foreground py-1.5">{t("Router ID")}</td>
              <td className={cn(mono, "py-1.5 pr-3")}>{d.local_router_id || "—"}</td>
              <td className={cn(mono, "py-1.5")}>{d.remote_router_id || "—"}</td>
            </tr>
            <tr data-fact="Remote end">
              <td className="text-muted-foreground py-1.5">{t("Address")}</td>
              <td className={cn(mono, "py-1.5 pr-3 whitespace-nowrap")}>{hostPort(d.local_host, d.local_port)}</td>
              <td className={cn(mono, "py-1.5 whitespace-nowrap")}>{hostPort(d.foreign_host, d.foreign_port)}</td>
            </tr>
            {hops.length > 0 && (
              <tr data-fact="Next hop">
                <td className="text-muted-foreground py-1.5 align-top">{t("Next hop")}</td>
                <td className={cn(mono, "py-1.5")} colSpan={2}>
                  {hops.map((h) => (
                    <div key={h} className="[overflow-wrap:anywhere]">
                      {h}
                    </div>
                  ))}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </Block>

      <div className="grid gap-6 md:grid-cols-2">
        <Block title={tx("Timers")} data="timers">
          <dl className="divide-y">
            <Row label={t("Hold time / keepalive")} data="Hold time / keepalive">
              {d.hold_time != null ? `${d.hold_time} s / ${d.keepalive ?? "?"} s` : "—"}
              {configured && (
                <div className="text-muted-foreground text-xs">{t("configured {hold} s / {keep} s", { hold: d.configured_hold_time, keep: d.configured_keepalive ?? "?" })}</div>
              )}
            </Row>
            <Row label={t("Last read")}>{ago(d.last_read)}</Row>
            <Row label={t("Last write")}>{ago(d.last_write)}</Row>
            {d.connect_retry_seconds != null && <Row label={t("Connect retry")}>{t("every {s} s", { s: d.connect_retry_seconds })}</Row>}
          </dl>
        </Block>
        <Block title={tx("Stability")} data="stability">
          <dl className="divide-y">
            {d.connections_established != null && (
              <Row label={t("Connections")} data="Connections">
                {t("{up} established, {down} dropped", { up: d.connections_established, down: d.connections_dropped ?? 0 })}
              </Row>
            )}
            {reset && (
              <Row label={t("Last reset")} data="Last reset">
                {reset.ago != null && <div>{t("{time} ago", { time: humanDuration(reset.ago, t) })}</div>}
                {reset.reason && <div className="text-muted-foreground text-xs">{reset.reason}</div>}
              </Row>
            )}
            {d.connection && <Row label={t("Connection")}>{d.connection}</Row>}
            {d.bgp_version != null && <Row label={t("BGP version")}>{d.bgp_version}</Row>}
          </dl>
        </Block>
      </div>

      {d.families.length > 0 && (
        <Block title={tx("Address families")} data="families">
          <div className="grid gap-3 md:grid-cols-2">
            {d.families.map((f) => {
              const policy = f.lines.filter(isPolicy)
              const rest = f.lines.filter((l) => !isPolicy(l))
              return (
                <div key={f.name} className="space-y-2 rounded-lg border p-3" data-family={f.name}>
                  <div className="font-medium">{f.name}</div>
                  <div className="flex flex-wrap gap-x-6 gap-y-1">
                    <div>
                      <div className="text-muted-foreground text-xs">{t("Accepted")}</div>
                      <div className="text-xl font-semibold tabular-nums">{f.accepted != null ? formatNumber(f.accepted) : "—"}</div>
                    </div>
                    <div>
                      <div className="text-muted-foreground text-xs">{t("Sent")}</div>
                      <div className="text-xl font-semibold tabular-nums">{f.sent != null ? formatNumber(f.sent) : "—"}</div>
                    </div>
                  </div>
                  {policy.length > 0 && (
                    <ul className="space-y-0.5 text-xs" data-family-policy>
                      {policy.map((l) => (
                        <li key={l}>{l}</li>
                      ))}
                    </ul>
                  )}
                  {rest.length > 0 && (
                    <details className="text-xs">
                      <summary className="text-muted-foreground cursor-pointer">{t("FRR's details")}</summary>
                      <ul className="text-muted-foreground mt-1 space-y-0.5">
                        {rest.map((l) => (
                          <li key={l}>{l}</li>
                        ))}
                      </ul>
                    </details>
                  )}
                </div>
              )
            })}
          </div>
        </Block>
      )}

      {d.graceful_restart.length > 0 && (
        <Block title={tx("Graceful restart")} data="graceful-restart">
          <dl className="grid grid-cols-1 gap-x-6 sm:grid-cols-2">
            {d.graceful_restart.map((p) => (
              <Row key={p.name} label={p.name}>
                {p.value}
              </Row>
            ))}
          </dl>
        </Block>
      )}
    </div>
  )
}

function Exchange({ d }: { d: BgpDetail }) {
  const { t } = useT()
  const groups = capabilityGroups(d.capabilities)
  const total = d.messages.find((m) => m.kind === "Total")
  const rows = d.messages.filter((m) => m.kind !== "Total")
  return (
    <div className="space-y-6">
      {d.messages.length > 0 && (
        <Block title={tx("Messages")} data="messages">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-muted-foreground text-xs">
                <th className="py-1 text-left font-normal">{t("Kind")}</th>
                <th className="py-1 text-right font-normal">{t("Sent")}</th>
                <th className="py-1 text-right font-normal">{t("Received")}</th>
              </tr>
            </thead>
            <tbody className="divide-y tabular-nums">
              {rows.map((m) => (
                <tr key={m.kind} data-message={m.kind}>
                  <td className="py-1.5">{m.kind}</td>
                  <td className="py-1.5 text-right">{formatNumber(m.sent)}</td>
                  <td className="py-1.5 text-right">{formatNumber(m.received)}</td>
                </tr>
              ))}
              {total && (
                <tr data-message="Total" className="font-semibold">
                  <td className="py-1.5">{t("Total")}</td>
                  <td className="py-1.5 text-right">{formatNumber(total.sent)}</td>
                  <td className="py-1.5 text-right">{formatNumber(total.received)}</td>
                </tr>
              )}
            </tbody>
          </table>
        </Block>
      )}
      {d.capabilities.length > 0 && (
        <Block title={tx("Capabilities")} data="capabilities">
          <div className="space-y-3">
            {(["both", "advertised", "received", "none"] as CapabilityState[])
              .filter((g) => groups[g].length > 0)
              .map((g) => {
                const Icon = CAP_ICON[g]
                return (
                  <div key={g} className="space-y-1.5" data-capability-group={g}>
                    <div className="text-muted-foreground flex items-center gap-1.5 text-xs">
                      <Icon className="size-3.5" /> {t(CAP_LABEL[g])}
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {groups[g].map((c) => (
                        <Badge key={c.name} variant={g === "both" ? "secondary" : "outline"} title={c.value}>
                          {c.name}
                        </Badge>
                      ))}
                    </div>
                  </div>
                )
              })}
          </div>
        </Block>
      )}
      {d.prefix_statistics.length > 0 && (
        <Block title={tx("Prefix statistics")} data="prefixes">
          <dl className="grid grid-cols-1 gap-x-6 sm:grid-cols-2">
            {d.prefix_statistics.map((p) => (
              <Row key={p.name} label={p.name}>
                <span className={cn("tabular-nums", p.value !== "0" && "font-medium")}>{p.value}</span>
              </Row>
            ))}
          </dl>
        </Block>
      )}
    </div>
  )
}

/**
 * Everything the router knows about one BGP session (#118), laid out to be read (#127): the
 * figures that matter at the top, both ends side by side, timers and stability in plain time,
 * each family's prefixes, the exchange on its own tab, the configuration and the router's words
 * on theirs. Opened by clicking a session; `peer` null keeps it closed.
 */
export function BgpNeighborSheet({ routerId, peer, onClose }: { routerId: string; peer: string | null; onClose: () => void }) {
  const { t } = useT()
  const { data, error } = useSWR<BgpSession>(peer ? routerApi(routerId, `/bgp/neighbor?peer=${encodeURIComponent(peer)}`) : null, fetcher, {
    refreshInterval: 15_000,
  })
  const d = data?.detail
  const s = data?.summary
  const state = s?.state || d?.state || ""
  const sf = d ? stateFor(d.state_for) : { up: null, seconds: null }
  const upSeconds = sf.seconds ?? (s?.uptime_seconds || null)
  const received = s?.prefixes_received ?? d?.families.reduce((n, f) => n + (f.accepted ?? 0), 0)
  const sent = d?.families.some((f) => f.sent != null) ? d.families.reduce((n, f) => n + (f.sent ?? 0), 0) : null
  return (
    <Sheet open={!!peer} onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="w-full overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-3xl" data-bgp-session={peer ?? undefined}>
        <SheetHeader className="space-y-1 pb-2">
          <SheetTitle className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-xl">{peer}</span>
            {state && <BgpStateBadge state={state} />}
            {s?.dynamic && <Badge variant="outline">{t("dynamic")}</Badge>}
            {s?.vrf && s.vrf !== "default" && <Badge variant="outline">VRF {s.vrf}</Badge>}
          </SheetTitle>
          <SheetDescription>{d?.description || s?.description || t("The BGP session")}</SheetDescription>
        </SheetHeader>
        <div className="space-y-5 px-4 pb-6">
          {error && (
            <p className="text-destructive text-sm" role="alert">
              {errorMessage(error)}
            </p>
          )}
          {!data && !error && <Skeleton className="h-64 w-full" />}
          {data?.detail_error && (
            <p className="rounded-md border border-amber-500/40 bg-amber-500/10 p-2 text-sm text-amber-900 dark:text-amber-200" role="alert">
              {t("The router did not give the session's detail: {error}", { error: data.detail_error })}
            </p>
          )}
          {data && (
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4" data-bgp-stats>
              <Stat
                label={sf.up === false ? t("Down for") : t("Up for")}
                value={humanDuration(upSeconds, t)}
                tone={sf.up === false || (state && state !== "Established") ? "bad" : "good"}
                data="up"
              />
              <Stat label={t("Prefixes received")} value={received != null ? formatNumber(received) : "—"} data="received" />
              <Stat label={t("Prefixes sent")} value={sent != null ? formatNumber(sent) : "—"} data="sent" />
              <Stat
                label={t("Dropped")}
                value={d?.connections_dropped ?? "—"}
                tone={d?.connections_dropped ? "bad" : undefined}
                data="dropped"
              />
            </div>
          )}
          {d && (
            <Tabs defaultValue="overview">
              <TabsList className="h-auto max-w-full flex-wrap justify-start">
                <TabsTrigger value="overview">{t("Overview")}</TabsTrigger>
                <TabsTrigger value="exchange">{t("Messages and capabilities")}</TabsTrigger>
                <TabsTrigger value="config">{t("Configuration")}</TabsTrigger>
                <TabsTrigger value="raw">{t("Router output")}</TabsTrigger>
              </TabsList>
              <TabsContent value="overview" className="pt-4">
                <Overview d={d} />
              </TabsContent>
              <TabsContent value="exchange" className="pt-4">
                <Exchange d={d} />
              </TabsContent>
              <TabsContent value="config" className="pt-4">
                <Block title={tx("Configuration")} data="config">
                  {data!.config.length === 0 ? (
                    <p className="text-muted-foreground text-sm">{t("No line of the running configuration names this peer (a listen range or a peer group configures it).")}</p>
                  ) : (
                    <div className="space-y-3">
                      {Object.entries(
                        data!.config.reduce<Record<string, string[]>>((g, c) => {
                          const b = c.block.split(" > ").slice(1).join(" › ") || c.block
                          ;(g[b] ??= []).push(c.line)
                          return g
                        }, {}),
                      ).map(([block, lines]) => (
                        <div key={block}>
                          <div className="text-muted-foreground mb-1 font-mono text-xs">{block}</div>
                          <pre className="bg-muted overflow-x-auto rounded-md p-3 font-mono text-xs leading-relaxed">{lines.join("\n")}</pre>
                        </div>
                      ))}
                    </div>
                  )}
                </Block>
              </TabsContent>
              <TabsContent value="raw" className="pt-4" data-bgp-raw>
                <p className="text-muted-foreground mb-2 text-xs">{t("The router's own words (show bgp neighbor {peer})", { peer: peer ?? "" })}</p>
                <pre className="bg-muted overflow-x-auto rounded-md p-3 font-mono text-xs leading-relaxed">{data!.text.trimEnd()}</pre>
              </TabsContent>
            </Tabs>
          )}
        </div>
      </SheetContent>
    </Sheet>
  )
}
