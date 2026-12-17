"use client"

import { useState } from "react"
import useSWR from "swr"

import { BgpNeighborSheet } from "@/components/routing/bgp-neighbor-sheet"
import { Badge } from "@/components/ui/badge"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { fetcher } from "@/lib/api"
import { formatNumber, formatUptime } from "@/lib/format"
import { routerApi, type BgpNeighbor } from "@/lib/types"
import { useT } from "@/components/i18n-provider"

export function BgpStateBadge({ state }: { state: string }) {
  return state === "Established" ? (
    <Badge className="bg-emerald-500/15 text-emerald-700 dark:text-emerald-300">{state}</Badge>
  ) : (
    <Badge variant="destructive">{state}</Badge>
  )
}

/** BGP neighbors of a router, highlighting sessions that are not up. */
export function BgpWidget({ routerId, title }: { routerId: string; title?: string }) {
  const { t } = useT()
  const { data } = useSWR<{ neighbors: BgpNeighbor[] }>(routerApi(routerId, "/bgp"), fetcher, { refreshInterval: 15_000 })
  const [open, setOpen] = useState<string | null>(null)
  const up = data?.neighbors.filter((n) => n.state === "Established").length ?? 0

  return (
    <Card className="h-full">
      <CardHeader>
        <CardTitle>{title ?? t("BGP neighbors")}</CardTitle>
        <CardDescription>{data ? t("{up} of {total} established", { up, total: data.neighbors.length }) : t("BGP sessions")}</CardDescription>
      </CardHeader>
      <CardContent>
        {!data && <Skeleton className="h-24 w-full" />}
        {data?.neighbors.length === 0 && <p className="text-muted-foreground text-sm">{t("No BGP neighbors configured.")}</p>}
        <ul className="divide-y">
          {data?.neighbors.map((n) => (
            <li key={`${n.vrf}-${n.peer}`} className="first:pt-0 last:pb-0" data-bgp-widget-peer={n.peer}>
              <button
                type="button"
                className="hover:bg-muted/50 -mx-2 flex w-[calc(100%+1rem)] items-center gap-3 rounded-md px-2 py-2.5 text-left"
                onClick={() => setOpen(n.peer)}
                aria-label={t("Session details of {peer}", { peer: n.peer })}
              >
              <div className="min-w-0 flex-1">
                <div className="truncate font-mono text-sm">{n.peer}</div>
                <div className="text-muted-foreground text-xs">
                  AS {n.remote_as}
                  {n.vrf !== "default" && ` · vrf ${n.vrf}`}
                  {n.state === "Established" && ` · ${formatUptime(n.uptime_seconds)} · ${t("{n} prefixes", { n: formatNumber(n.prefixes_received) })}`}
                </div>
              </div>
              <BgpStateBadge state={n.state} />
              </button>
            </li>
          ))}
        </ul>
      </CardContent>
      <BgpNeighborSheet routerId={routerId} peer={open} onClose={() => setOpen(null)} />
    </Card>
  )
}
