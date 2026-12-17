"use client"

import useSWR from "swr"

import { BgpStateBadge } from "@/components/widgets/bgp-widget"
import { Badge } from "@/components/ui/badge"
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { errorMessage, fetcher } from "@/lib/api"
import { capabilitySplit, sessionFacts, type BgpSession } from "@/lib/bgp-detail"
import { formatNumber, formatUptime } from "@/lib/format"
import { tx } from "@/lib/i18n"
import { routerApi } from "@/lib/types"
import { useT } from "@/components/i18n-provider"

function Section({ title, children, data }: { title: string; children: React.ReactNode; data?: string }) {
  const { t } = useT()
  return (
    <section className="space-y-2" data-bgp-section={data}>
      <h3 className="text-muted-foreground text-xs font-medium tracking-wide uppercase">{t(title)}</h3>
      {children}
    </section>
  )
}

/**
 * Everything the router knows about one BGP session (#118): the summary, FRR's
 * `show bgp neighbor` as fields, and the neighbor's configuration. Opened by clicking a
 * session; `peer` null keeps it closed.
 */
export function BgpNeighborSheet({ routerId, peer, onClose }: { routerId: string; peer: string | null; onClose: () => void }) {
  const { t } = useT()
  const { data, error } = useSWR<BgpSession>(peer ? routerApi(routerId, `/bgp/neighbor?peer=${encodeURIComponent(peer)}`) : null, fetcher, {
    refreshInterval: 15_000,
  })
  const d = data?.detail
  const s = data?.summary
  const caps = d ? capabilitySplit(d.capabilities) : null
  return (
    <Sheet open={!!peer} onOpenChange={(o) => !o && onClose()}>
      <SheetContent className="w-full overflow-y-auto sm:max-w-2xl" data-bgp-session={peer ?? undefined}>
        <SheetHeader>
          <SheetTitle className="flex flex-wrap items-center gap-2 font-mono">
            {peer}
            {(s?.state || d?.state) && <BgpStateBadge state={s?.state || d!.state} />}
            {s?.dynamic && <Badge variant="outline">{t("dynamic")}</Badge>}
          </SheetTitle>
          <SheetDescription>
            {[d?.description || s?.description, s?.vrf && s.vrf !== "default" ? `VRF ${s.vrf}` : "", s ? t("{n} prefixes received", { n: formatNumber(s.prefixes_received) }) : "", s?.uptime_seconds ? t("up {time}", { time: formatUptime(s.uptime_seconds) }) : ""]
              .filter(Boolean)
              .join(" · ") || t("The BGP session")}
          </SheetDescription>
        </SheetHeader>
        <div className="space-y-6 px-4 pb-6">
          {error && (
            <p className="text-destructive text-sm" role="alert">
              {errorMessage(error)}
            </p>
          )}
          {!data && !error && <Skeleton className="h-64 w-full" />}
          {data?.detail_error && (
            <p className="text-sm text-amber-700 dark:text-amber-300" role="alert">
              {t("The router did not give the session's detail: {error}", { error: data.detail_error })}
            </p>
          )}
          {d && sessionFacts(d, t).length > 0 && (
            <Section title={tx("Session")} data="facts">
              <dl className="grid grid-cols-1 gap-x-6 gap-y-1.5 text-sm sm:grid-cols-[max-content_1fr]">
                {sessionFacts(d, t).map(([k, v]) => (
                  <div key={k} className="contents" data-fact={k}>
                    <dt className="text-muted-foreground">{k}</dt>
                    <dd className="font-mono text-xs leading-5 break-all">{v}</dd>
                  </div>
                ))}
              </dl>
            </Section>
          )}
          {d && d.families.length > 0 && (
            <Section title={tx("Address families")} data="families">
              {d.families.map((f) => (
                <div key={f.name} className="rounded-md border p-3 text-sm" data-family={f.name}>
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <span className="font-medium">{f.name}</span>
                    <span className="text-muted-foreground tabular-nums">
                      {f.accepted != null && t("{n} accepted", { n: formatNumber(f.accepted) })}
                      {f.sent != null && ` · ${t("{n} sent", { n: formatNumber(f.sent) })}`}
                    </span>
                  </div>
                  {f.lines.length > 0 && (
                    <ul className="text-muted-foreground mt-1 space-y-0.5 text-xs">
                      {f.lines.map((l) => (
                        <li key={l}>{l}</li>
                      ))}
                    </ul>
                  )}
                </div>
              ))}
            </Section>
          )}
          {d && d.messages.length > 0 && (
            <Section title={tx("Messages")} data="messages">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t("Kind")}</TableHead>
                    <TableHead className="text-right">{t("Sent")}</TableHead>
                    <TableHead className="text-right">{t("Received")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {d.messages.map((m) => (
                    <TableRow key={m.kind} data-message={m.kind}>
                      <TableCell>{m.kind}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatNumber(m.sent)}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatNumber(m.received)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </Section>
          )}
          {caps && d!.capabilities.length > 0 && (
            <Section title={tx("Capabilities")} data="capabilities">
              <div className="flex flex-wrap gap-1.5">
                {caps.both.map((c) => (
                  <Badge key={c.name} variant="secondary" title={c.value}>
                    {c.name}
                  </Badge>
                ))}
              </div>
              {caps.partial.length > 0 && (
                <ul className="text-muted-foreground space-y-0.5 text-xs">
                  {caps.partial.map((c) => (
                    <li key={c.name}>
                      <span className="text-foreground">{c.name}</span>: {c.value || "—"}
                    </li>
                  ))}
                </ul>
              )}
            </Section>
          )}
          {d && (d.prefix_statistics.length > 0 || d.graceful_restart.length > 0) && (
            <div className="grid grid-cols-1 gap-6 sm:grid-cols-2">
              {d.prefix_statistics.length > 0 && (
                <Section title={tx("Prefix statistics")} data="prefixes">
                  <dl className="grid grid-cols-[1fr_max-content] gap-x-4 gap-y-1 text-xs">
                    {d.prefix_statistics.map((p) => (
                      <div key={p.name} className="contents">
                        <dt className="text-muted-foreground">{p.name}</dt>
                        <dd className="text-right tabular-nums">{p.value}</dd>
                      </div>
                    ))}
                  </dl>
                </Section>
              )}
              {d.graceful_restart.length > 0 && (
                <Section title={tx("Graceful restart")} data="graceful-restart">
                  <dl className="grid grid-cols-[1fr_max-content] gap-x-4 gap-y-1 text-xs">
                    {d.graceful_restart.map((p) => (
                      <div key={p.name} className="contents">
                        <dt className="text-muted-foreground">{p.name}</dt>
                        <dd className="text-right">{p.value}</dd>
                      </div>
                    ))}
                  </dl>
                </Section>
              )}
            </div>
          )}
          {data && (
            <Section title={tx("Configuration")} data="config">
              {data.config.length === 0 ? (
                <p className="text-muted-foreground text-sm">{t("No line of the running configuration names this peer (a listen range or a peer group configures it).")}</p>
              ) : (
                <pre className="bg-muted overflow-x-auto rounded-md p-3 font-mono text-xs leading-relaxed">
                  {data.config.map((c, i) => {
                    const block = c.block.split(" > ").slice(1).join(" > ")
                    return `${block ? `${block}: ` : ""}${c.line}${i < data.config.length - 1 ? "\n" : ""}`
                  })}
                </pre>
              )}
            </Section>
          )}
          {data?.text && (
            <details className="text-sm" data-bgp-raw>
              <summary className="text-muted-foreground cursor-pointer text-xs">{t("The router's own words (show bgp neighbor {peer})", { peer })}</summary>
              <pre className="bg-muted mt-2 overflow-x-auto rounded-md p-3 font-mono text-xs leading-relaxed">{data.text.trimEnd()}</pre>
            </details>
          )}
        </div>
      </SheetContent>
    </Sheet>
  )
}
