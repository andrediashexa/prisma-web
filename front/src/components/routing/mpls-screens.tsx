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
import { labelAction, ldpLabel, ldpState, rsvpLabel, rsvpRole, type MplsReport, type RsvpLsp } from "@/lib/mpls"
import { tx } from "@/lib/i18n"
import { routerApi } from "@/lib/types"

/** The roles by the screen's words: head, transit, tail. */
const ROLE: Record<string, string> = { head: tx("head"), transit: tx("transit"), tail: tx("tail") }

const unimplemented = (e: unknown) => e instanceof ApiError && e.code === "router_unimplemented"

/** The MPLS page (#164): LDP and the label table (Prisma 0.162.2), and the RSVP-TE LSPs (0.162.1). */
export function MplsScreens({ routerId }: { routerId: string }) {
  const { t } = useT()
  const opts = { refreshInterval: 15_000, shouldRetryOnError: false }
  const mpls = useSWR<MplsReport>(routerApi(routerId, "/screens/mpls"), fetcher, opts)
  const rsvp = useSWR<{ lsps: RsvpLsp[] }>(routerApi(routerId, "/screens/rsvp-tunnels"), fetcher, opts)

  if (unimplemented(mpls.error) && unimplemented(rsvp.error)) {
    return (
      <Card data-mpls-unavailable>
        <CardHeader>
          <CardTitle>MPLS</CardTitle>
          <CardDescription>{t("This router does not report MPLS yet: it needs Prisma 0.162.1 or later.")}</CardDescription>
        </CardHeader>
      </Card>
    )
  }
  return (
    <div className="flex flex-col gap-6">
      {!unimplemented(mpls.error) && <LdpCard report={mpls.data} error={mpls.error} onRefresh={() => mpls.mutate()} />}
      {!unimplemented(mpls.error) && <LabelsCard report={mpls.data} error={mpls.error} />}
      {!unimplemented(rsvp.error) && <RsvpCard lsps={rsvp.data?.lsps} error={rsvp.error} />}
    </div>
  )
}

function Loading() {
  return <Skeleton className="h-16 w-full" />
}

function LdpCard({ report, error, onRefresh }: { report?: MplsReport; error?: unknown; onRefresh: () => void }) {
  const { t } = useT()
  const state = report && ldpState(report)
  return (
    <Card data-mpls-ldp={state ?? ""}>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          LDP
          {state === "up" && <Badge>{t("{n} neighbors", { n: report!.ldp_neighbors.length })}</Badge>}
          {state === "silent" && <Badge variant="outline">{t("not running")}</Badge>}
        </CardTitle>
        <CardDescription>{t("The label distribution sessions, the interfaces they were found on, and the labels bound to each prefix.")}</CardDescription>
        <CardAction>
          <Button variant="ghost" size="icon" aria-label={t("Refresh")} onClick={onRefresh}>
            <RefreshCwIcon />
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent className="space-y-6">
        {error ? (
          <p className="text-destructive text-sm">{errorMessage(error)}</p>
        ) : !report ? (
          <Loading />
        ) : state === "silent" ? (
          <p className="text-muted-foreground text-sm">{t("ldpd does not answer: LDP is not configured (mpls ldp, on the Settings page).")}</p>
        ) : (
          <>
            {report.ldp_neighbors.length === 0 ? (
              <p className="text-muted-foreground text-sm">{t("LDP runs, with no neighbor.")}</p>
            ) : (
              <Table data-ldp-neighbors>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t("Neighbor")}</TableHead>
                    <TableHead>{t("State")}</TableHead>
                    <TableHead>{t("Address")}</TableHead>
                    <TableHead>{t("Up for")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {report.ldp_neighbors.map((n) => (
                    <TableRow key={`${n.family}-${n.id}`}>
                      <TableCell className="font-mono">{n.id}</TableCell>
                      <TableCell>
                        <Badge variant={n.state === "OPERATIONAL" ? "default" : "outline"}>{n.state}</Badge>
                      </TableCell>
                      <TableCell className="font-mono">{n.address}</TableCell>
                      <TableCell className="font-mono">{n.uptime}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
            {report.ldp_discovery.length > 0 && (
              <Table data-ldp-discovery>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t("Discovered")}</TableHead>
                    <TableHead>{t("Kind")}</TableHead>
                    <TableHead>{t("Interface")}</TableHead>
                    <TableHead className="text-right">{t("Hold time (s)")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {report.ldp_discovery.map((d) => (
                    <TableRow key={`${d.family}-${d.id}-${d.interface}`}>
                      <TableCell className="font-mono">{d.id}</TableCell>
                      <TableCell>{d.kind}</TableCell>
                      <TableCell className="font-mono">{d.interface}</TableCell>
                      <TableCell className="text-right tabular-nums">{d.holdtime}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
            {report.ldp_bindings.length > 0 && (
              <Table data-ldp-bindings>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t("Prefix")}</TableHead>
                    <TableHead>{t("Neighbor")}</TableHead>
                    <TableHead>{t("Local label")}</TableHead>
                    <TableHead>{t("Remote label")}</TableHead>
                    <TableHead>{t("In use")}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {report.ldp_bindings.map((b) => (
                    <TableRow key={`${b.family}-${b.prefix}-${b.neighbor}`}>
                      <TableCell className="font-mono">{b.prefix}</TableCell>
                      <TableCell className="font-mono">{b.neighbor === "0.0.0.0" ? t("this router") : b.neighbor}</TableCell>
                      <TableCell className="font-mono">{ldpLabel(b.local_label)}</TableCell>
                      <TableCell className="font-mono">{ldpLabel(b.remote_label)}</TableCell>
                      <TableCell>{b.in_use ? t("yes") : "—"}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </>
        )}
      </CardContent>
    </Card>
  )
}

function LabelsCard({ report, error }: { report?: MplsReport; error?: unknown }) {
  const { t } = useT()
  return (
    <Card data-mpls-labels>
      <CardHeader>
        <CardTitle>{t("Label table")}</CardTitle>
        <CardDescription>{t("The labels the router switches, as zebra holds them: who gave each, where it goes and what it does.")}</CardDescription>
      </CardHeader>
      <CardContent>
        {error ? (
          <p className="text-destructive text-sm">{errorMessage(error)}</p>
        ) : !report ? (
          <Loading />
        ) : report.labels_unreadable ? (
          <p className="text-muted-foreground text-sm">{t("The label table could not be read.")}</p>
        ) : report.labels.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t("No label.")}</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="text-right">{t("Label")}</TableHead>
                <TableHead>{t("Protocol")}</TableHead>
                <TableHead>{t("Next hop")}</TableHead>
                <TableHead>{t("Interface")}</TableHead>
                <TableHead>{t("Action")}</TableHead>
                <TableHead>{t("Installed")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {report.labels.map((l, i) => (
                <TableRow key={`${l.label}-${l.nexthop}-${i}`}>
                  <TableCell className="text-right font-mono tabular-nums">{l.label}</TableCell>
                  <TableCell>{l.protocol}</TableCell>
                  <TableCell className="font-mono">{l.nexthop}</TableCell>
                  <TableCell className="font-mono">{l.interface}</TableCell>
                  <TableCell className="font-mono">{labelAction(l)}</TableCell>
                  <TableCell>{l.installed ? t("yes") : <Badge variant="outline">{t("no")}</Badge>}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  )
}

function RsvpCard({ lsps, error }: { lsps?: RsvpLsp[]; error?: unknown }) {
  const { t } = useT()
  return (
    <Card data-mpls-rsvp>
      <CardHeader>
        <CardTitle>{t("RSVP-TE tunnels")}</CardTitle>
        <CardDescription>{t("The label switched paths this router is the head, a transit or the tail of (mpls traffic-eng, on the Settings page).")}</CardDescription>
      </CardHeader>
      <CardContent>
        {error ? (
          <p className="text-destructive text-sm">{errorMessage(error)}</p>
        ) : !lsps ? (
          <Loading />
        ) : lsps.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t("No RSVP-TE tunnel.")}</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("Tunnel")}</TableHead>
                <TableHead>{t("Role")}</TableHead>
                <TableHead>{t("State")}</TableHead>
                <TableHead>{t("Head → destination")}</TableHead>
                <TableHead className="text-right">{t("Label in / out")}</TableHead>
                <TableHead>{t("Previous / next hop")}</TableHead>
                <TableHead>{t("Interface")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {lsps.map((l, i) => (
                <TableRow key={`${l.head}-${l.destination}-${l.name}-${i}`} data-lsp-role={l.role}>
                  <TableCell className="font-mono">{l.name || "—"}</TableCell>
                  <TableCell>{ROLE[rsvpRole(l.role)] ? t(ROLE[rsvpRole(l.role)]) : l.role}</TableCell>
                  <TableCell>
                    <Badge variant={l.state === "up" ? "default" : "destructive"}>{l.state}</Badge>
                  </TableCell>
                  <TableCell className="font-mono">
                    {l.head} → {l.destination}
                  </TableCell>
                  <TableCell className="text-right font-mono tabular-nums">
                    {rsvpLabel(l.label_in)} / {rsvpLabel(l.label_out)}
                  </TableCell>
                  <TableCell className="font-mono">
                    {l.previous_hop || "—"} / {l.next_hop || "—"}
                  </TableCell>
                  <TableCell className="font-mono">{l.device}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  )
}
