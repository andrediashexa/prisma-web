"use client"

import { useParams } from "next/navigation"
import { useState } from "react"
import useSWR from "swr"

import { BngError } from "@/components/bng/bng-error"
import { ClearAction, useClears } from "@/components/clear-action"
import { Section } from "@/components/routing/section"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { fetcher } from "@/lib/api"
import { formatKbit, formatPlan } from "@/lib/bng"
import { formatBytes, formatNumber, formatUptime } from "@/lib/format"
import { routerApi, type PppoeSession, type PppoeSessionDetail, type PppoeSessions } from "@/lib/types"
import { useT } from "@/components/i18n-provider"

/** `show pppoe sessions` (Prisma 0.155.7, #98): who is dialled in, with what, at which plan. */
export default function BngSessionsPage() {
  const { t } = useT()
  const { id } = useParams<{ id: string }>()
  const { data, error, mutate } = useSWR<PppoeSessions>(routerApi(id, "/pppoe/sessions"), fetcher, { refreshInterval: 10_000 })
  const clears = useClears(id)
  const [open, setOpen] = useState<PppoeSession | null>(null)
  if (error) return <BngError error={error} />
  const sessions = data?.sessions ?? []
  return (
    <>
      <Section
        title={t("PPPoE sessions")}
        description={data && !data.running ? "PPPoE is not running on this router." : `${sessions.length} sessions`}
        loading={!data}
        empty={!!data && data.running && sessions.length === 0}
        action={
          clears && sessions.length > 0 ? (
            <ClearAction
              routerId={id}
              target="pppoe_all"
              title={t("every PPPoE session")}
              label={t("End all")}
              disrupts={t("Every subscriber is disconnected (a PADT, and Accounting-Stop to RADIUS); each CPE dials again.")}
              onDone={() => void mutate()}
            />
          ) : undefined
        }
      >
        {data?.running && (
          <Table data-pppoe-sessions>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-6">{t("User")}</TableHead>
                <TableHead>{t("Address")}</TableHead>
                <TableHead>IPv6</TableHead>
                <TableHead>{t("State")}</TableHead>
                <TableHead className="text-right">{t("Up")}</TableHead>
                <TableHead className="text-right">{t("Traffic (in / out)")}</TableHead>
                <TableHead>{t("Plan")}</TableHead>
                <TableHead className="pr-6" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {sessions.map((s) => (
                <TableRow key={s.session_id} data-session={s.session_id}>
                  <TableCell className="pl-6">
                    <div className="font-medium">{s.user || <span className="text-muted-foreground">authenticating</span>}</div>
                    <div className="text-muted-foreground font-mono text-xs">{s.mac}</div>
                  </TableCell>
                  <TableCell className="font-mono text-sm">{s.address || "—"}</TableCell>
                  <TableCell className="font-mono text-xs">
                    {s.ipv6_prefix || s.ipv6_delegated_prefix ? (
                      <>
                        <div>{s.ipv6_prefix}</div>
                        {s.ipv6_delegated_prefix && <div className="text-muted-foreground">PD {s.ipv6_delegated_prefix}</div>}
                      </>
                    ) : (
                      "—"
                    )}
                  </TableCell>
                  <TableCell>
                    <Badge variant={s.state === "active" ? "secondary" : "outline"}>{s.state}</Badge>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{s.state === "active" ? formatUptime(s.uptime_seconds) : "—"}</TableCell>
                  <TableCell className="text-right text-xs tabular-nums">
                    {formatBytes(s.rx_bytes)} / {formatBytes(s.tx_bytes)}
                  </TableCell>
                  <TableCell className="text-xs">{formatPlan(s.rate_limit_down_kbit, s.rate_limit_up_kbit)}</TableCell>
                  <TableCell className="pr-6">
                    <div className="flex justify-end gap-1">
                      <Button variant="ghost" size="sm" onClick={() => setOpen(s)} aria-label={`Details of ${s.user || s.session_id}`}>
                        {t("Details")}
                      </Button>
                      {clears && (
                        <ClearAction
                          routerId={id}
                          target="pppoe_session"
                          name={s.session_id}
                          title={`${s.user || "the"} session ${s.session_id}`}
                          label={t("End")}
                          disrupts={t("The subscriber is disconnected (a PADT, and Accounting-Stop to RADIUS); the CPE dials again.")}
                          onDone={() => void mutate()}
                        />
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </Section>
      <SessionDialog routerId={id} session={open} onClose={() => setOpen(null)} />
    </>
  )
}

/** `show pppoe session <id>`: the session, and how the dataplane enforces its plan. */
function SessionDialog({ routerId, session, onClose }: { routerId: string; session: PppoeSession | null; onClose: () => void }) {
  const { t } = useT()
  const { data, error } = useSWR<PppoeSessionDetail>(session ? routerApi(routerId, `/pppoe/sessions/${session.session_id}`) : null, fetcher)
  return (
    <Dialog open={!!session} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-2xl" data-session-detail>
        <DialogHeader>
          <DialogTitle>{session?.user || "Session"}</DialogTitle>
          <DialogDescription className="font-mono">
            {session?.session_id} · {session?.interface}
          </DialogDescription>
        </DialogHeader>
        {error ? (
          <BngError error={error} />
        ) : !data ? (
          <Skeleton className="h-24 w-full" />
        ) : data.shapers.length === 0 && data.policers.length === 0 ? (
          <p className="text-muted-foreground text-sm">{t("No rate limit is enforced on this session.")}</p>
        ) : (
          <div className="space-y-3 text-sm">
            {data.shapers.map((q) => (
              <div key={`s-${q.direction}`} className="rounded-lg border p-3" data-shaper={q.direction}>
                <div className="mb-2 font-medium">
                  {q.direction === "down" ? "Download" : "Upload"}: shaped at {formatKbit(q.rate_kbit)}
                  <span className="text-muted-foreground font-normal">, queue up to {q.queue_ms} ms</span>
                </div>
                <dl className="grid grid-cols-2 gap-x-4 gap-y-1 sm:grid-cols-3">
                  <Stat label={t("Queued now")} value={`${formatNumber(q.queued_packets)} packets, ${q.queued_ms} ms`} />
                  <Stat label={t("Most queued")} value={formatBytes(q.queued_bytes_max)} />
                  <Stat label={t("Sent at once / delayed")} value={`${formatNumber(q.passed_packets)} / ${formatNumber(q.delayed_packets)}`} />
                  <Stat label={t("Delay (avg / max)")} value={`${(q.delay_avg_us / 1000).toFixed(1)} / ${(q.delay_max_us / 1000).toFixed(1)} ms`} />
                  <Stat label={t("Dropped: queue full")} value={formatNumber(q.dropped_queue_packets)} />
                  <Stat label={t("Dropped: CoDel")} value={formatNumber(q.dropped_codel_packets)} />
                  <Stat label={t("Dropped: box buffers")} value={formatNumber(q.dropped_box_packets)} />
                  <Stat label={t("Sent")} value={formatBytes(q.bytes)} />
                </dl>
              </div>
            ))}
            {data.policers.map((p) => (
              <div key={`p-${p.direction}`} className="rounded-lg border p-3" data-policer={p.direction}>
                <div className="mb-2 font-medium">{p.direction === "down" ? "Download" : "Upload"}: policed</div>
                <dl className="grid grid-cols-2 gap-x-4 gap-y-1">
                  <Stat label={t("Within the plan")} value={`${formatNumber(p.conform_packets)} packets`} />
                  <Stat label={t("Dropped past it")} value={`${formatNumber(p.dropped_packets)} packets`} />
                </dl>
              </div>
            ))}
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd className="tabular-nums">{value}</dd>
    </div>
  )
}
