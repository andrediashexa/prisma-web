"use client"

import { useState } from "react"
import useSWR from "swr"
import { AlertTriangleIcon, ChevronRightIcon, GaugeIcon, Loader2Icon, RefreshCwIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { useFleetStatus } from "@/hooks/use-routers"
import { api, errorMessage, fetcher } from "@/lib/api"
import { BUSY_SATURATED, formatBytes, formatCompact, formatPercent, formatRelative, workerFill } from "@/lib/format"
import { releaseAtLeast, SYSTEM_LOAD_FROM } from "@/lib/release"
import { fitsTimes, floorLabel, loadVerdict, ppsWords, shareRange, verdictLabel, WORKER_REFERENCE_PPS, type LoadTone, type SystemLoad } from "@/lib/system-load"
import { routerApi, type SystemInfo, type WorkerLoad } from "@/lib/types"
import { tx } from "@/lib/i18n"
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

const TONE: Record<LoadTone, { label: string; text: string; bar: string; ring: string; dot: string }> = {
  ok: { label: tx("Plenty of room"), text: "text-emerald-600 dark:text-emerald-400", bar: "bg-emerald-500", ring: "border-emerald-500/30 bg-emerald-500/5", dot: "bg-emerald-500" },
  watch: { label: tx("Worth watching"), text: "text-amber-600 dark:text-amber-400", bar: "bg-amber-500", ring: "border-amber-500/30 bg-amber-500/5", dot: "bg-amber-500" },
  near: { label: tx("Near the limit"), text: "text-destructive", bar: "bg-destructive", ring: "border-destructive/30 bg-destructive/5", dot: "bg-destructive" },
}

/** A worker's share of what a worker carries, as a bar width. */
const widthOf = (pps: number, capacity: number) => `${Math.min(100, (pps / capacity) * 100)}%`
const toneOf = (share: number): LoadTone => (share >= 0.7 ? "near" : share >= 0.5 ? "watch" : "ok")

/** The 50% and 70% marks on a bar scaled to a worker's reference. */
function Marks() {
  return (
    <>
      <span className="bg-foreground/25 absolute inset-y-0 left-1/2 w-px" aria-hidden />
      <span className="bg-foreground/40 absolute inset-y-0 left-[70%] w-px" aria-hidden />
    </>
  )
}

/**
 * How much more the box can forward (Prisma 0.158.11, #116), said plainly (#135): measured only
 * when asked, never polled, since the router spends the window on it. The verdict compares the
 * busiest worker - the box's limit - with what a worker carries as Prisma measured it in a
 * production VM; the router's own figure is a pessimistic floor on that, under details. Not offered
 * on a box before 0.158.11.
 */
function Headroom({ routerId }: { routerId: string }) {
  const { t, locale } = useT()
  const release = useFleetStatus().data?.find((r) => r.id === routerId)?.version?.release
  const [load, setLoad] = useState<SystemLoad | null>(null)
  const [at, setAt] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  if (!releaseAtLeast(release, SYSTEM_LOAD_FROM)) return null
  async function measure() {
    setBusy(true)
    setError(null)
    try {
      setLoad(await api.get<SystemLoad>(routerApi(routerId, `/system/load?seconds=${LOAD_WINDOW}`)))
      setAt(new Date().toISOString())
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }
  const v = load ? loadVerdict(load) : null
  const pps = (n: number) => ppsWords(n, t, locale)
  const num = (n: number) => n.toLocaleString(locale)
  const times = load ? fitsTimes(load) : null
  const tone = v ? TONE[v.tone] : null

  return (
    <section className="space-y-4 border-t pt-4" data-headroom aria-busy={busy}>
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="text-sm font-semibold">{t("Forwarding capacity")}</h3>
          {at && !busy && <p className="text-muted-foreground text-xs">{t("Measured {when}", { when: formatRelative(at) })}</p>}
        </div>
        {load && (
          <Button size="sm" variant="ghost" onClick={measure} disabled={busy}>
            {busy ? <Loader2Icon className="animate-spin" /> : <RefreshCwIcon />}
            {busy ? t("Measuring…") : t("Measure again")}
          </Button>
        )}
      </header>

      {!load && (
        <div className="flex flex-col items-center gap-3 rounded-lg border border-dashed px-4 py-6 text-center">
          <GaugeIcon className="text-muted-foreground size-8" />
          <p className="text-muted-foreground max-w-sm text-sm">{t("Is the router keeping up, and how much more traffic fits? It measures for {s} s when you ask.", { s: LOAD_WINDOW })}</p>
          <Button size="sm" onClick={measure} disabled={busy}>
            {busy ? <Loader2Icon className="animate-spin" /> : <GaugeIcon />}
            {busy ? t("Measuring for {s} s…", { s: LOAD_WINDOW }) : t("Measure now")}
          </Button>
          {busy && (
            <div className="bg-muted h-1 w-48 overflow-hidden rounded-full">
              <div className="bg-primary h-full rounded-full" style={{ width: "0%", animation: `prisma-grow ${LOAD_WINDOW}s linear forwards` }} />
            </div>
          )}
        </div>
      )}

      {error && (
        <p className="text-destructive text-sm" role="alert">
          {error}
        </p>
      )}

      {load && v && tone && (
        <div className={cn("space-y-4 transition-opacity", busy && "opacity-50")}>
          {/* The answer first. */}
          <div className={cn("space-y-3 rounded-lg border p-4", tone.ring)} data-headroom-verdict={v.tone}>
            <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
              <span className={cn("flex items-center gap-2 text-sm font-semibold", tone.text)}>
                <span className={cn("size-2.5 rounded-full", tone.dot)} />
                {t(tone.label)}
              </span>
              <span className="text-muted-foreground text-xs">{t("busiest worker, of what a worker carries")}</span>
            </div>
            <div className="flex flex-wrap items-end gap-x-4 gap-y-1">
              <span className={cn("text-4xl leading-none font-semibold tabular-nums", tone.text)} data-headroom-share>
                {shareRange(v.usedLow, v.usedHigh)}
              </span>
              {times !== null && times >= 1.1 && (
                <span className="pb-0.5 text-sm" data-headroom-fits>
                  {t("fits at least {x}× today's traffic", { x: Number(times.toFixed(1)).toLocaleString(locale) })}
                </span>
              )}
            </div>
            <div className="space-y-1">
              <div className="bg-muted relative h-3 overflow-hidden rounded-full" role="meter" aria-label={t("Busiest worker's load")} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(v.usedHigh * 100)}>
                <div className={cn("absolute inset-y-0 left-0 opacity-30", tone.bar)} style={{ width: widthOf(load.busiest_pps_in, v.capacity.low) }} />
                <div className={cn("absolute inset-y-0 left-0 rounded-full", tone.bar)} style={{ width: `${Math.min(100, v.usedLow * 100)}%` }} />
                <Marks />
              </div>
              <div className="text-muted-foreground relative h-4 text-[10px]">
                <span className="absolute left-0">0%</span>
                <span className="absolute left-1/2 -translate-x-1/2">50%</span>
                <span className="absolute left-[70%] -translate-x-1/2">{t("70% alert")}</span>
                <span className="absolute right-0">100%</span>
              </div>
            </div>
            <p className="text-sm" data-headroom-limit>
              {verdictLabel(load, v, t)}
            </p>
          </div>

          {/* The figures behind it. */}
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
            <Figure label={t("Traffic now")} value={pps(v.totalPps)} hint={t("all workers")} data="now" />
            <Figure label={t("Busiest worker")} value={pps(load.busiest_pps_in)} hint={t("worker {n}", { n: load.busiest_worker })} data="busiest" />
            {v.capacity.fromRouter ? (
              <Figure label={t("A worker carries")} value={t("at least {pps}", { pps: pps(v.capacity.low) })} hint={t("This router's own measurement, above Prisma's reference: this hardware carries more.")} data="reference" />
            ) : (
              <Figure
                label={t("A worker carries")}
                value={t("{low}–{high}", { low: num(WORKER_REFERENCE_PPS.low / 1000), high: pps(WORKER_REFERENCE_PPS.high) })}
                hint={t("Prisma's measurement in a production VM, with 1,500-byte packets; smaller packets fit more, other hardware differs.")}
                data="reference"
              />
            )}
          </div>

          {v.losing.length > 0 && (
            <div className="space-y-1 rounded-lg border border-amber-500/40 bg-amber-500/5 p-3">
              {v.losing.map((c) => (
                <p key={c.name} className="flex items-start gap-2 text-sm" data-headroom-card={c.name}>
                  <AlertTriangleIcon className="mt-0.5 size-4 shrink-0 text-amber-500" />
                  <span>
                    {c.tx_error_window > 0
                      ? t("Card {card} dropped {n} packets before the router could handle them, and failed to send {m}: a limit at the card, not the workers.", { card: c.name, n: num(c.rx_miss_window + c.rx_no_buf_window), m: num(c.tx_error_window) })
                      : t("Card {card} dropped {n} packets before the router could handle them: a limit at the card, not the workers.", { card: c.name, n: num(c.rx_miss_window + c.rx_no_buf_window) })}
                  </span>
                </p>
              ))}
            </div>
          )}

          {/* Each worker against the same scale. */}
          <div className="space-y-1.5" data-headroom-workers>
            <div className="text-muted-foreground flex justify-between text-xs">
              <span>{t("Per worker")}</span>
              <span>{t("share of what a worker carries")}</span>
            </div>
            {load.workers.map((w) => {
              const top = w.worker === load.busiest_worker
              const wt = TONE[toneOf(w.pps_in / v.capacity.low)]
              return (
                <div key={w.worker} className="grid grid-cols-[4.5rem_minmax(3rem,1fr)_auto] items-center gap-3 text-xs" data-headroom-worker={w.worker}>
                  <span className={cn("text-muted-foreground", top && "text-foreground font-semibold")}>
                    {t("Worker {n}", { n: w.worker })}
                  </span>
                  <div className="bg-muted relative h-2 overflow-hidden rounded-full">
                    <div className={cn("absolute inset-y-0 left-0 rounded-full", wt.bar, !top && "opacity-70")} style={{ width: widthOf(w.pps_in, v.capacity.low) }} />
                    <Marks />
                  </div>
                  <span className={cn("text-right whitespace-nowrap tabular-nums", top && "font-semibold")}>{pps(w.pps_in)}</span>
                </div>
              )
            })}
          </div>

          <details className="group text-xs">
            <summary className="text-muted-foreground hover:text-foreground flex cursor-pointer list-none items-center gap-1">
              <ChevronRightIcon className="size-3.5 transition-transform group-open:rotate-90" /> {t("Technical details")}
            </summary>
            <dl className="text-muted-foreground mt-2 grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 pl-4.5">
              <dt>{t("Router's own estimate")}</dt>
              <dd data-headroom-floor data-known={load.headroom_known ? "true" : "false"}>
                {floorLabel(load, t, locale)}
              </dd>
              <dt>{t("Busy, as VPP counts it")}</dt>
              <dd>{t("worker {worker}: {busy}%", { worker: load.busiest_worker, busy: (load.busiest_busy_ratio * 100).toFixed(1) })}</dd>
              <dt>{t("Packet buffers")}</dt>
              <dd>
                {t("{used} of {total} in use ({pct})", {
                  used: num(load.buffers_used),
                  total: num(load.buffers_total),
                  pct: formatPercent(load.buffers_total ? (load.buffers_used / load.buffers_total) * 100 : 0),
                })}
              </dd>
              <dt>{t("Window")}</dt>
              <dd>{t("{s} s", { s: Number(load.window_seconds.toFixed(1)).toLocaleString(locale) })}</dd>
            </dl>
          </details>
        </div>
      )}
    </section>
  )
}

function Figure({ label, value, hint, data }: { label: string; value: string; hint: string; data: string }) {
  return (
    <div className="bg-muted/40 rounded-lg px-3 py-2" data-headroom-figure={data} title={hint}>
      <div className="text-muted-foreground text-xs">{label}</div>
      <div className="font-semibold tabular-nums">{value}</div>
      <div className="text-muted-foreground line-clamp-2 text-[11px]">{hint}</div>
    </div>
  )
}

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
