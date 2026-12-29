"use client"

import { useState } from "react"
import useSWR from "swr"
import { RefreshCwIcon, TriangleAlertIcon } from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { useT } from "@/components/i18n-provider"
import { ApiError, errorMessage, fetcher } from "@/lib/api"
import { behind, missing, overhead, sortMacs, whole, type Segment, type SegmentMacsReport, type SegmentsReport } from "@/lib/segments"
import { routerApi } from "@/lib/types"

const unimplemented = (e: unknown) => e instanceof ApiError && e.code === "router_unimplemented"

/** The Segments page (#178): ListSegments and ListSegmentMacs (Prisma 0.163.3, prismarouting #758). */
export function SegmentsScreen({ routerId }: { routerId: string }) {
  const { t } = useT()
  const list = useSWR<SegmentsReport>(routerApi(routerId, "/screens/segments"), fetcher, { refreshInterval: 15_000, shouldRetryOnError: false })

  if (unimplemented(list.error)) {
    return (
      <Card data-segments-unavailable>
        <CardHeader>
          <CardTitle>{t("Layer-2 segments")}</CardTitle>
          <CardDescription>{t("This router does not report layer-2 segments yet: it needs Prisma 0.163.3 or later.")}</CardDescription>
        </CardHeader>
      </Card>
    )
  }
  const r = list.data
  return (
    <div className="flex flex-col gap-6">
      <Card data-segments={r ? (r.unreadable ? "unreadable" : String(r.segments.length)) : ""}>
        <CardHeader>
          <CardTitle>{t("Layer-2 segments")}</CardTitle>
          <CardDescription>
            {t(
              "Ports of this router and of other places joined into one local network over an IP network, by VXLAN (segment, on the Settings page). The far ends are typed by hand: each must list all the others. VXLAN does not encrypt, and the network underneath must carry 50 bytes more than the segment, 70 over IPv6.",
            )}
          </CardDescription>
          <CardAction>
            <Button variant="ghost" size="icon" aria-label={t("Refresh")} onClick={() => list.mutate()}>
              <RefreshCwIcon />
            </Button>
          </CardAction>
        </CardHeader>
        <CardContent>
          {list.error ? (
            <p className="text-destructive text-sm">{errorMessage(list.error)}</p>
          ) : !r ? (
            <Skeleton className="h-16 w-full" />
          ) : r.unreadable ? (
            <p className="text-sm text-amber-700 dark:text-amber-400" data-segments-unreadable>
              {t("The dataplane did not answer: what it holds is not known, which is not the same as no segment.")}
            </p>
          ) : r.segments.length === 0 ? (
            <p className="text-muted-foreground text-sm">{t("No segment is configured.")}</p>
          ) : (
            <p className="text-muted-foreground text-sm">{t("{n} segments", { n: r.segments.length })}</p>
          )}
        </CardContent>
      </Card>
      {r && !r.unreadable && r.segments.map((s) => <SegmentCard key={s.name} routerId={routerId} segment={s} />)}
    </div>
  )
}

function NotHeld() {
  const { t } = useT()
  return (
    <Badge variant="destructive" data-not-in-dataplane>
      {t("not in the dataplane")}
    </Badge>
  )
}

function SegmentCard({ routerId, segment: s }: { routerId: string; segment: Segment }) {
  const { t } = useT()
  const [showMacs, setShowMacs] = useState(false)
  const gone = missing(s)
  return (
    <Card data-segment={s.name} data-segment-whole={whole(s) ? "yes" : "no"}>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          <span className="font-mono">{s.name}</span>
          <Badge variant="outline">VNI {s.vni}</Badge>
          {gone.segment && <NotHeld />}
        </CardTitle>
        <CardDescription>
          {s.source
            ? t("Tunnels leave from {source}; the underlay needs {n} bytes more than the segment. It learns up to {limit} MAC addresses.", {
                source: s.source,
                n: overhead(s.source),
                limit: s.mac_limit.toLocaleString(),
              })
            : t("No source address: it has no far end. It learns up to {limit} MAC addresses.", { limit: s.mac_limit.toLocaleString() })}
        </CardDescription>
        <CardAction>
          <Button variant="outline" size="sm" onClick={() => setShowMacs((v) => !v)} aria-expanded={showMacs} data-show-macs>
            {showMacs ? t("Hide MAC addresses") : t("MAC addresses")}
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent className="space-y-6">
        {(gone.ports.length > 0 || gone.remotes.length > 0) && (
          <p className="flex items-start gap-2 text-sm text-amber-700 dark:text-amber-400" data-segment-warning>
            <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" />
            {t("Configured and not read in the dataplane: {list}.", { list: [...gone.ports, ...gone.remotes].join(", ") })}
          </p>
        )}
        <div className="grid gap-6 lg:grid-cols-2">
          <div>
            <h3 className="mb-2 text-sm font-medium">{t("Ports")}</h3>
            {s.ports.length === 0 ? (
              <p className="text-muted-foreground text-sm">{t("No port.")}</p>
            ) : (
              <Table data-segment-ports>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t("Interface")}</TableHead>
                    <TableHead>{t("Dataplane")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {s.ports.map((p) => (
                    <TableRow key={p.interface}>
                      <TableCell className="font-mono">{p.interface}</TableCell>
                      <TableCell>{p.in_dataplane ? <Badge>{t("held")}</Badge> : <NotHeld />}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </div>
          <div>
            <h3 className="mb-2 text-sm font-medium">{t("Far ends")}</h3>
            {s.remotes.length === 0 ? (
              <p className="text-muted-foreground text-sm">{t("No far end.")}</p>
            ) : (
              <Table data-segment-remotes>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t("Address")}</TableHead>
                    <TableHead>{t("Dataplane")}</TableHead>
                    <TableHead className="text-right">{t("Packets in")}</TableHead>
                    <TableHead className="text-right">{t("Packets out")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {s.remotes.map((x) => (
                    <TableRow key={x.address}>
                      <TableCell className="font-mono">{x.address}</TableCell>
                      <TableCell>{x.in_dataplane ? <Badge>{t("held")}</Badge> : <NotHeld />}</TableCell>
                      <TableCell className="text-right tabular-nums">{x.in_dataplane ? x.rx_packets.toLocaleString() : "—"}</TableCell>
                      <TableCell className="text-right tabular-nums">{x.in_dataplane ? x.tx_packets.toLocaleString() : "—"}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
            {s.remotes.length > 0 && (
              <p className="text-muted-foreground mt-2 text-xs">{t("The packets count since the tunnel was made. Nothing in VXLAN tells whether a far end answers.")}</p>
            )}
          </div>
        </div>
        {showMacs && <MacTable routerId={routerId} name={s.name} />}
      </CardContent>
    </Card>
  )
}

function MacTable({ routerId, name }: { routerId: string; name: string }) {
  const { t } = useT()
  const macs = useSWR<SegmentMacsReport>(routerApi(routerId, `/segments/${encodeURIComponent(name)}/macs`), fetcher, { shouldRetryOnError: false })
  const m = macs.data
  return (
    <div data-segment-macs={name}>
      <div className="mb-2 flex items-center gap-2">
        <h3 className="text-sm font-medium">{t("MAC addresses heard")}</h3>
        <Button variant="ghost" size="icon" aria-label={t("Refresh")} onClick={() => macs.mutate()}>
          <RefreshCwIcon />
        </Button>
      </div>
      {macs.error ? (
        <p className="text-destructive text-sm">{errorMessage(macs.error)}</p>
      ) : !m ? (
        <Skeleton className="h-10 w-full" />
      ) : m.unreadable ? (
        <p className="text-sm text-amber-700 dark:text-amber-400">{t("The dataplane did not answer.")}</p>
      ) : m.macs.length === 0 ? (
        <p className="text-muted-foreground text-sm">{t("No MAC address heard. One nobody has spoken from for 5 minutes is forgotten.")}</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>MAC</TableHead>
              <TableHead>{t("Behind")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {sortMacs(m.macs).map((x) => {
              const b = behind(x)
              return (
                <TableRow key={x.mac} data-mac-behind={b.kind}>
                  <TableCell className="font-mono">{x.mac}</TableCell>
                  <TableCell>
                    <span className="text-muted-foreground mr-2 text-xs">{b.kind === "port" ? t("port") : t("far end")}</span>
                    <span className="font-mono">{b.name}</span>
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      )}
    </div>
  )
}
