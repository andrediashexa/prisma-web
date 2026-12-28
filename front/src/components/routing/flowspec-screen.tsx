"use client"

import useSWR from "swr"
import { RefreshCwIcon } from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { useT } from "@/components/i18n-provider"
import { ApiError, errorMessage, fetcher } from "@/lib/api"
import { countKind, countStates, flowspecState, onlyReceived, unsupportedReason, type FlowspecReport } from "@/lib/flowspec"
import { formatBytes } from "@/lib/format"
import { tx } from "@/lib/i18n"
import { routerApi } from "@/lib/types"

/** The states by the screen's words. */
const STATE: Record<string, string> = {
  enforced: tx("enforced"),
  pending: tx("pending"),
  refused: tx("refused"),
  received: tx("received"),
}

const VARIANT: Record<string, "default" | "secondary" | "destructive" | "outline"> = {
  enforced: "default",
  pending: "secondary",
  refused: "destructive",
  received: "outline",
}

/** The FlowSpec page (#165): ListFlowspecRules (Prisma 0.162.4), enforced from 0.162.5, counted from 0.162.10 (#169). */
export function FlowspecScreen({ routerId }: { routerId: string }) {
  const { t } = useT()
  const { data, error, mutate } = useSWR<FlowspecReport>(routerApi(routerId, "/screens/flowspec"), fetcher, {
    refreshInterval: 15_000,
    shouldRetryOnError: false,
  })

  if (error instanceof ApiError && error.code === "router_unimplemented") {
    return (
      <Card data-flowspec-unavailable>
        <CardHeader>
          <CardTitle>FlowSpec</CardTitle>
          <CardDescription>{t("This router does not report BGP FlowSpec yet: it needs Prisma 0.162.4 or later.")}</CardDescription>
        </CardHeader>
      </Card>
    )
  }
  const counts = data ? countStates(data.rules) : {}
  return (
    <Card data-flowspec={data ? (data.unreadable ? "silent" : data.rules.length ? "rules" : "none") : ""}>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          {t("BGP FlowSpec")}
          {Object.entries(counts).map(([s, n]) => (
            <Badge key={s} variant={VARIANT[s] ?? "outline"} data-flowspec-count={s}>
              {n} {STATE[s] ? t(STATE[s]) : s}
            </Badge>
          ))}
        </CardTitle>
        <CardDescription>
          {t("The rules the BGP peers announce, what the dataplane does with each and what it matched: it drops, rate-limits, marks with a DSCP or redirects to a VRF (rt redirect import) what the accepted peers announce (flowspec peer) on the input of the listed interfaces (flowspec interface), on the Settings page. A rule is enforced only when its peer routes the destination, unless the peer has validation off, and a peer may be held to its own maximum-rules. The box log records each rule enforced, refused or removed (kind FlowSpec).")}
        </CardDescription>
        <CardAction>
          <Button variant="ghost" size="icon" aria-label={t("Refresh")} onClick={() => mutate()}>
            <RefreshCwIcon />
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent className="space-y-4">
        {error ? (
          <p className="text-destructive text-sm">{errorMessage(error)}</p>
        ) : !data ? (
          <Skeleton className="h-16 w-full" />
        ) : data.unreadable ? (
          <p className="text-muted-foreground text-sm">{t("bgpd does not answer: the FlowSpec rules could not be read.")}</p>
        ) : data.rules.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t("No FlowSpec rule.")}</p>
        ) : (
          <>
            {onlyReceived(data.rules) && (
              <p className="text-muted-foreground text-sm" data-flowspec-not-enforced>
                {t("Nothing is enforced: the rules are only received. The dataplane drops them once a flowspec interface is set and the peer is accepted (Prisma 0.162.5).")}
              </p>
            )}
            <Table data-flowspec-rules>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("Peer")}</TableHead>
                  <TableHead>{t("Family")}</TableHead>
                  <TableHead>{t("Match")}</TableHead>
                  <TableHead>{t("Action")}</TableHead>
                  <TableHead>{t("State")}</TableHead>
                  <TableHead>{t("Dataplane")}</TableHead>
                  <TableHead className="text-right">{t("Matched")}</TableHead>
                  <TableHead className="text-right">{t("Dropped")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.rules.map((r, i) => {
                  const s = flowspecState(r.state)
                  const why = unsupportedReason(r.dataplane)
                  const kind = countKind(r)
                  return (
                    <TableRow key={`${r.peer}-${r.family}-${r.rule}-${i}`} data-flowspec-state={s}>
                      <TableCell className="font-mono">{r.peer}</TableCell>
                      <TableCell>{r.family}</TableCell>
                      <TableCell className="font-mono text-xs whitespace-normal">{r.rule}</TableCell>
                      <TableCell className="font-mono">{r.action}</TableCell>
                      <TableCell>
                        <Badge variant={VARIANT[s] ?? "outline"}>{STATE[s] ? t(STATE[s]) : r.state}</Badge>
                      </TableCell>
                      <TableCell className="text-sm">
                        {why ? (
                          <span className="text-amber-700 dark:text-amber-300">{t("cannot say: {what}", { what: why })}</span>
                        ) : r.dataplane === "enforceable" ? (
                          t("can enforce")
                        ) : r.dataplane === "enforced on the dataplane" ? (
                          t("enforced on the dataplane")
                        ) : (
                          r.dataplane
                        )}
                      </TableCell>
                      <TableCell className="text-right text-sm tabular-nums" data-flowspec-matched={kind}>
                        {kind === "counted" ? (
                          <>
                            {t("{n} packets", { n: (r.packets ?? 0).toLocaleString() })}
                            <span className="text-muted-foreground block text-xs">{formatBytes(r.bytes ?? 0)}</span>
                          </>
                        ) : kind === "redirect" ? (
                          <span className="text-muted-foreground">{t("not counted")}</span>
                        ) : (
                          "—"
                        )}
                      </TableCell>
                      <TableCell className="text-right text-sm tabular-nums" data-flowspec-dropped={kind === "counted" ? r.dropped ?? 0 : ""}>
                        {kind === "counted" ? (r.dropped ?? 0).toLocaleString() : "—"}
                      </TableCell>
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </>
        )}
      </CardContent>
    </Card>
  )
}
