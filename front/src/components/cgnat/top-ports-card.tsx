"use client"

import { useState } from "react"
import useSWR from "swr"
import { TrophyIcon } from "lucide-react"

import { useT } from "@/components/i18n-provider"
import { Badge } from "@/components/ui/badge"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { ApiError, errorMessage, fetcher } from "@/lib/api"
import { fillOf, protocolsOf, ranked, refused, splitsProtocols, type TopReport } from "@/lib/cgnat-top"
import { formatNumber } from "@/lib/format"
import { routerApi } from "@/lib/types"
import { cn } from "@/lib/utils"

const COUNTS = [10, 25, 50] as const
const BAR: Record<string, string> = { ok: "bg-primary", high: "bg-chart-4", full: "bg-destructive" }

/**
 * The subscribers using the most CGNAT ports (#128): `show cgnat top`, ranked by the ports in use
 * as the router ranks them, each with how full its blocks are and the connections it was refused
 * for want of a port. From Prisma 0.162.13 (#172) TCP and UDP each have every port of a block: a
 * row says them apart and its count is the fuller one's. On the CGNAT page and as a dashboard widget. Not shown on a box before
 * 0.150.3, which has no typed `show cgnat` (the back answers 501).
 */
export function TopPortsCard({ routerId, title, compact = false }: { routerId: string; title?: string; compact?: boolean }) {
  const { t } = useT()
  const [count, setCount] = useState<number>(10)
  const { data, error } = useSWR<TopReport>(routerApi(routerId, `/cgnat/top?count=${count}`), fetcher, { refreshInterval: 30_000, keepPreviousData: true })
  if (error instanceof ApiError && error.status === 501) return null
  const rows = ranked(data)
  const n = refused(rows)
  const split = splitsProtocols(rows)
  return (
    <Card className="h-full" data-top-ports>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          <TrophyIcon className="size-4" /> {title ?? t("Subscribers using the most ports")}
          {n > 0 && <Badge variant="destructive">{n === 1 ? t("1 refused for want of a port") : t("{n} refused for want of a port", { n })}</Badge>}
        </CardTitle>
        <CardDescription>
          {data
            ? split
              ? t("{n} subscribers hold port blocks; the ones using the most, counting the fuller of TCP and UDP:", { n: formatNumber(data.holding_blocks) })
              : t("{n} subscribers hold port blocks; the ones using the most:", { n: formatNumber(data.holding_blocks) })
            : t("The CGNAT's heaviest port users")}
        </CardDescription>
        <CardAction>
          <div role="radiogroup" aria-label={t("How many")} className="bg-muted inline-flex rounded-lg p-0.5">
            {COUNTS.map((c) => (
              <button
                key={c}
                type="button"
                role="radio"
                aria-checked={count === c}
                onClick={() => setCount(c)}
                className={cn("rounded-md px-2 py-0.5 text-xs font-medium tabular-nums", count === c ? "bg-background shadow-sm" : "text-muted-foreground hover:text-foreground")}
              >
                {c}
              </button>
            ))}
          </div>
        </CardAction>
      </CardHeader>
      <CardContent>
        {error && (
          <p className="text-destructive text-sm" role="alert">
            {errorMessage(error)}
          </p>
        )}
        {!data && !error && <Skeleton className="h-48 w-full" />}
        {data && rows.length === 0 && <p className="text-muted-foreground text-sm">{t("No subscriber holds a port block right now.")}</p>}
        {rows.length > 0 && (
          <ol className={cn("space-y-2", compact && "max-h-96 overflow-y-auto pr-1")}>
            {rows.map((s) => {
              const f = fillOf(s)
              const p = protocolsOf(s)
              return (
                <li key={`${s.pool}-${s.subscriber}`} className="grid grid-cols-[2rem_minmax(0,1fr)_auto] items-center gap-x-3 text-sm" data-top-subscriber={s.subscriber} data-fill={f.tone}>
                  <span className="text-muted-foreground text-right tabular-nums">{s.place}</span>
                  <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-baseline gap-x-2">
                      <span className="font-mono">{s.subscriber}</span>
                      <span className="text-muted-foreground text-xs">
                        {s.pool} · {s.blocks === 1 ? t("1 block") : t("{n} blocks", { n: s.blocks })}
                      </span>
                      {s.refusals > 0 && (
                        <span className="text-destructive text-xs" title={t("Connections refused for want of a port")}>
                          {t("{n} refused", { n: formatNumber(s.refusals) })}
                        </span>
                      )}
                    </div>
                    <div className="bg-muted h-1.5 overflow-hidden rounded-full" role="meter" aria-label={t("Ports of {subscriber}", { subscriber: s.subscriber })} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(f.pct)}>
                      <div className={cn("h-full rounded-full", BAR[f.tone])} style={{ width: `${f.pct}%` }} />
                    </div>
                  </div>
                  <div className="text-right tabular-nums">
                    <div className="font-medium">{formatNumber(s.ports_used)}</div>
                    <div className="text-muted-foreground text-xs">
                      {t("of {total} · {pct}%", { total: formatNumber(s.ports_total), pct: Math.floor(f.pct) })}
                    </div>
                    {p && (
                      <div className="text-muted-foreground text-xs" data-protocols>
                        TCP {formatNumber(p.tcp)} · UDP {formatNumber(p.udp)}
                      </div>
                    )}
                  </div>
                </li>
              )
            })}
          </ol>
        )}
      </CardContent>
    </Card>
  )
}
