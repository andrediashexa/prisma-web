"use client"

import { useState } from "react"
import useSWR from "swr"
import { GaugeIcon, Loader2Icon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { useFleetStatus } from "@/hooks/use-routers"
import { api, errorMessage, fetcher } from "@/lib/api"
import { BUSY_SATURATED, formatBytes, formatCompact, formatPercent, workerFill } from "@/lib/format"
import { releaseAtLeast, SYSTEM_LOAD_FROM } from "@/lib/release"
import { formatPps, headroomLabel, limitLabel, losingCards, type SystemLoad } from "@/lib/system-load"
import { routerApi, type SystemInfo, type WorkerLoad } from "@/lib/types"
import { cn } from "@/lib/utils"
import { useT } from "@/components/i18n-provider"

/** Under this loop rate a worker waits for interrupts instead of polling (docs/prisma-api.md). */
const INTERRUPT_LOOPS = 1_000

/** The box reports memory in numbers (Prisma 0.149.2); older ones send 0. */
export function hasMemoryNumbers(sys: SystemInfo | undefined): sys is SystemInfo & { memory_total_bytes: number } {
  return !!sys?.memory_total_bytes && sys.memory_total_bytes > 0
}

const fillClass = (pct: number) => (pct > 85 ? "bg-destructive" : pct > 65 ? "bg-chart-4" : "bg-primary")

/**
 * Memory and each dataplane worker's load (#25). A polling worker's CPU is
 * always 100%, so the load is what the dataplane counts: busy_ratio, whose
 * saturation is about 0.5 — the bar is full there and the raw ratio is shown
 * beside it. A box that does not report the numbers gets its verbatim text.
 */
export function LoadWidget({ routerId, title }: { routerId: string; title?: string }) {
  const { t } = useT()
  const { data: sys } = useSWR<SystemInfo>(routerApi(routerId, "/system"), fetcher, { refreshInterval: 5_000 })
  const workers = sys?.worker_load ?? []
  const memory = hasMemoryNumbers(sys)

  return (
    <Card className="h-full">
      <CardHeader>
        <CardTitle>{title ?? t("Dataplane load")}</CardTitle>
        <CardDescription>{t("Memory and the load each dataplane worker carries")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        {!sys && <Skeleton className="h-40 w-full" />}
        {sys && (memory ? <MemoryBar sys={sys} /> : <Verbatim label={t("Memory")} text={sys.memory_text} />)}
        {sys &&
          (workers.length > 0 ? (
            <div className="space-y-3">
              <div className="text-muted-foreground flex items-baseline justify-between gap-2 text-xs">
                <span className="font-medium">{t("Workers")}</span>
                <span title={t("busy_ratio is VPP's share of node clocks; it leaves out the receive inside the input node, so a worker that cannot keep up reads about 0.5")}>
                  {t("bar full at {n} busy (saturated)", { n: BUSY_SATURATED })}
                </span>
              </div>
              {workers.map((w) => (
                <WorkerRow key={w.worker} w={w} />
              ))}
            </div>
          ) : (
            <Verbatim label="CPU" text={sys.cpu_text} />
          ))}
        <Headroom routerId={routerId} />
      </CardContent>
    </Card>
  )
}

/** Seconds the headroom is measured over: short, since the router answers nothing else of this account meanwhile. */
const LOAD_WINDOW = 2

/**
 * The forwarding headroom (Prisma 0.158.11, #116): measured only when asked, never polled, since
 * the router spends the window on it. Names the busiest worker, the box's limit, and a floor on
 * how much more it carries. Not offered on a box before 0.158.11.
 */
function Headroom({ routerId }: { routerId: string }) {
  const { t } = useT()
  const release = useFleetStatus().data?.find((r) => r.id === routerId)?.version?.release
  const [load, setLoad] = useState<SystemLoad | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  if (!releaseAtLeast(release, SYSTEM_LOAD_FROM)) return null
  async function measure() {
    setBusy(true)
    setError(null)
    try {
      setLoad(await api.get<SystemLoad>(routerApi(routerId, `/system/load?seconds=${LOAD_WINDOW}`)))
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }
  const lost = load ? losingCards(load) : []
  return (
    <div className="space-y-2 border-t pt-4" data-headroom>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-sm font-medium">{t("Headroom")}</span>
        <Button size="sm" variant="outline" onClick={measure} disabled={busy}>
          {busy ? <Loader2Icon className="animate-spin" /> : <GaugeIcon />}
          {busy ? t("Measuring for {s} s…", { s: LOAD_WINDOW }) : load ? t("Measure again") : t("Measure headroom")}
        </Button>
      </div>
      {!load && !error && (
        <p className="text-muted-foreground text-xs">
          {t("How much more the busiest worker can forward. The router measures it over {s} s when asked.", { s: LOAD_WINDOW })}
        </p>
      )}
      {error && (
        <p className="text-destructive text-sm" role="alert">
          {error}
        </p>
      )}
      {load && (
        <div className="space-y-1 text-sm">
          <p data-headroom-limit>{limitLabel(load, t)}</p>
          <p data-headroom-floor data-known={load.headroom_known ? "true" : "false"} className={load.headroom_known ? "font-medium" : "text-muted-foreground"}>
            {headroomLabel(load, t)}
          </p>
          {lost.map((c) => (
            <p key={c.name} className="text-xs text-amber-700 dark:text-amber-300" data-headroom-card={c.name}>
              {c.tx_error_window > 0
                ? t("{card} lost {n} packets before the dataplane saw them in the window and failed to send {m}.", { card: c.name, n: formatNumberShort(c.rx_miss_window + c.rx_no_buf_window), m: formatNumberShort(c.tx_error_window) })
                : t("{card} lost {n} packets before the dataplane saw them in the window.", { card: c.name, n: formatNumberShort(c.rx_miss_window + c.rx_no_buf_window) })}
            </p>
          ))}
          <p className="text-muted-foreground text-xs tabular-nums">
            {t("Buffers {used} of {total} in use · workers", { used: formatNumberShort(load.buffers_used), total: formatNumberShort(load.buffers_total) })}{" "}
            {load.workers.map((w) => `${w.worker}: ${formatPps(w.pps_in)}`).join(", ")}
          </p>
        </div>
      )}
    </div>
  )
}

const formatNumberShort = (n: number) => n.toLocaleString("en-US")

function MemoryBar({ sys }: { sys: SystemInfo & { memory_total_bytes: number } }) {
  const { t } = useT()
  const total = sys.memory_total_bytes
  const used = Math.min(sys.memory_used_bytes ?? 0, total)
  const huge = Math.min(sys.memory_hugepages_bytes ?? 0, used)
  const pct = (used / total) * 100
  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm">
        <span className="font-medium">Memory</span>
        <span className="tabular-nums">
          {formatBytes(used)} / {formatBytes(total)} <span className="text-muted-foreground">· {formatPercent(pct)}</span>
        </span>
      </div>
      <div
        className="bg-muted flex h-2 gap-0.5 overflow-hidden rounded-full"
        role="meter"
        aria-label={t("Memory used")}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round(pct)}
      >
        <div className="bg-chart-2 h-full transition-all duration-500" style={{ width: `${(huge / total) * 100}%` }} />
        <div className="bg-primary h-full transition-all duration-500" style={{ width: `${((used - huge) / total) * 100}%` }} />
      </div>
      <div className="text-muted-foreground flex flex-wrap gap-x-4 gap-y-1 text-xs tabular-nums">
        <span className="flex items-center gap-1.5">
          <span className="bg-chart-2 size-2 rounded-full" />
          {t("Hugepages {size} ({pct} of used)", { size: formatBytes(huge), pct: formatPercent(used > 0 ? (huge / used) * 100 : 0) })}
        </span>
        <span className="flex items-center gap-1.5">
          <span className="bg-primary size-2 rounded-full" />
          {t("Other {size}", { size: formatBytes(used - huge) })}
        </span>
        <span>{t("Free {size}", { size: formatBytes(total - used) })}</span>
      </div>
    </div>
  )
}

function WorkerRow({ w }: { w: WorkerLoad }) {
  const { t } = useT()
  const waiting = w.loops_per_second > 0 && w.loops_per_second < INTERRUPT_LOOPS
  const fill = workerFill(w.busy_ratio)
  return (
    <div className="space-y-1">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-xs tabular-nums">
        <span>
          <span className="font-mono font-medium">vpp_wk_{w.worker}</span>
          <span className="text-muted-foreground"> · CPU {w.cpu}</span>
        </span>
        <span className="text-muted-foreground">
          <span className="text-foreground font-medium" title="busy_ratio, raw">
            {t("{ratio} busy", { ratio: w.busy_ratio.toFixed(2) })}
          </span>
          {" · "}
          {w.vectors_per_call.toFixed(1)} vec/call · {formatCompact(w.loops_per_second)} loops/s
        </span>
      </div>
      <div
        className="bg-muted h-1.5 overflow-hidden rounded-full"
        role="meter"
        aria-label={t("Worker {n} load", { n: w.worker })}
        aria-valuemin={0}
        aria-valuemax={BUSY_SATURATED}
        aria-valuenow={w.busy_ratio}
      >
        <div className={cn("h-full rounded-full transition-all duration-500", fillClass(fill))} style={{ width: `${fill}%` }} />
      </div>
      {waiting && <p className="text-muted-foreground text-xs">{t("Waiting for interrupts, not polling")}</p>}
    </div>
  )
}

function Verbatim({ label, text }: { label: string; text: string }) {
  const { t } = useT()
  if (!text) return null
  return (
    <div className="space-y-1.5">
      <div className="text-muted-foreground text-xs font-medium">{t("{label}, as the box reports it", { label })}</div>
      <pre className="bg-muted overflow-x-auto rounded-lg p-3 font-mono text-xs leading-relaxed">{text.trimEnd()}</pre>
    </div>
  )
}
