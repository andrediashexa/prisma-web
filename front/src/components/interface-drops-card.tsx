"use client"

import useSWR from "swr"

import { Badge } from "@/components/ui/badge"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { ApiError, errorMessage, fetcher } from "@/lib/api"
import { formatNumber } from "@/lib/format"
import { dropSummary, worthALook, type DropReason, type InterfaceDropsReport } from "@/lib/interface-drops"
import { tx } from "@/lib/i18n"
import { routerApi } from "@/lib/types"
import { useT } from "@/components/i18n-provider"

function Reasons({ reasons, unexplained, label }: { reasons: DropReason[]; unexplained?: number; label: string }) {
  const { t } = useT()
  return (
    <Table aria-label={t(label)}>
      <TableHeader>
        <TableRow>
          <TableHead>{t("Reason")}</TableHead>
          <TableHead>{t("Node")}</TableHead>
          <TableHead className="text-right">{t("Packets")}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {reasons.map((r) => (
          <TableRow key={`${r.node}-${r.label}`} data-drop-reason={r.node} data-verdict={r.verdict}>
            <TableCell>
              {r.label}{" "}
              {r.verdict === "look" ? (
                <Badge variant="destructive" title={t("Worth finding the sender of when it grows")}>
                  {t("worth a look")}
                </Badge>
              ) : r.verdict === "expected" ? (
                <Badge variant="secondary" title={t("What a box in service counts")}>
                  {t("expected")}
                </Badge>
              ) : null}
            </TableCell>
            <TableCell className="font-mono text-xs">{r.node}</TableCell>
            <TableCell className="text-right tabular-nums">{formatNumber(r.count)}</TableCell>
          </TableRow>
        ))}
        {!!unexplained && (
          <TableRow data-drop-unexplained>
            <TableCell className="text-amber-700 dark:text-amber-300">{t("No counter explains these")}</TableCell>
            <TableCell />
            <TableCell className="text-right tabular-nums">{formatNumber(unexplained)}</TableCell>
          </TableRow>
        )}
      </TableBody>
    </Table>
  )
}

/**
 * Why each interface dropped what it did (Prisma 0.158.10, prismarouting #670, #115): the reasons
 * the box sums across its workers for each interface's own counter, and what no counter explains.
 * Not shown on a box before it (the back answers 501).
 */
export function InterfaceDropsCard({ routerId }: { routerId: string }) {
  const { t } = useT()
  const { data, error } = useSWR<InterfaceDropsReport>(routerApi(routerId, "/interfaces/drops"), fetcher, {
    refreshInterval: 30_000,
    revalidateOnFocus: false,
  })
  if (error instanceof ApiError && error.status === 501) return null
  const look = (data?.interfaces ?? []).filter(worthALook)

  return (
    <Card data-interface-drops>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          {t("Why packets were dropped")}
          {look.length > 0 && <Badge variant="destructive">{look.length === 1 ? t("1 interface worth a look") : t("{n} interfaces worth a look", { n: look.length })}</Badge>}
        </CardTitle>
        <CardDescription>{t("Each interface's drops since the dataplane started, by the reasons the router counts, with what no counter explains")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {error && (
          <p className="text-destructive text-sm" role="alert">
            {errorMessage(error)}
          </p>
        )}
        {!data && !error && <Skeleton className="h-24 w-full" />}
        {data && data.interfaces.length === 0 && <p className="text-muted-foreground text-sm">{t("No interface has dropped a packet since the dataplane started.")}</p>}
        {data?.interfaces.map((i) => (
          <section key={i.name} className="space-y-2" data-drops-interface={i.name}>
            <h4 className="text-sm font-medium">
              {i.name} <span className="text-muted-foreground font-normal" data-drops-summary>· {dropSummary(i, t)}</span>
            </h4>
            {(i.reasons.length > 0 || i.unexplained > 0) && <Reasons reasons={i.reasons} unexplained={i.unexplained} label={t("Why {name} dropped", { name: i.name })} />}
          </section>
        ))}
        {data && data.elsewhere.length > 0 && (
          <section className="space-y-2" data-drops-elsewhere>
            <h4 className="text-sm font-medium">
              {t("Not one interface's")} <span className="text-muted-foreground font-normal">· {t("a node that serves more than one")}</span>
            </h4>
            <Reasons reasons={data.elsewhere} label={tx("Drops that are not one interface's")} />
          </section>
        )}
      </CardContent>
    </Card>
  )
}
