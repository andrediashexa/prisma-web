"use client"

import { useEffect, useMemo, useState } from "react"
import { useParams } from "next/navigation"
import useSWR from "swr"
import { toast } from "sonner"
import { CircleStopIcon, DownloadIcon, Loader2Icon, PlayIcon, RadarIcon, ShieldAlertIcon, Trash2Icon } from "lucide-react"

import { useT } from "@/components/i18n-provider"
import { PacketViewer } from "@/components/packets/packet-viewer"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { useFleetStatus, useRouterRole } from "@/hooks/use-routers"
import { api, errorMessage, fetcher } from "@/lib/api"
import { elapsed, progress, protoName, readingOf, type CaptureAnalysis, type CaptureInfo, type Started } from "@/lib/capture"
import { formatNumber, formatRelative } from "@/lib/format"
import { parseCapture, type Capture } from "@/lib/pcap"
import { CAPTURE_FROM, releaseAtLeast } from "@/lib/release"
import { roleAtLeast, routerApi } from "@/lib/types"
import { cn } from "@/lib/utils"

const TONE = {
  ok: "text-emerald-600 dark:text-emerald-400",
  watch: "text-amber-600 dark:text-amber-400",
  bad: "text-destructive",
} as const

/**
 * The capture of one subscriber's packets (Prisma 0.161.0, #140): start it for an inside address,
 * a PPPoE login or a public address and port; follow it; read its table per port; open it in the
 * packet viewer or download it. An administrator's.
 */
export default function CapturePage() {
  const { t } = useT()
  const { id } = useParams<{ id: string }>()
  const role = useRouterRole(id)
  const release = useFleetStatus().data?.find((r) => r.id === id)?.version?.release

  if (release && !releaseAtLeast(release, CAPTURE_FROM)) {
    return <p className="text-muted-foreground text-sm">{t("Capturing a subscriber's packets needs Prisma 0.161.0 or later on this router.")}</p>
  }
  if (role && !roleAtLeast(role, "admin")) {
    return (
      <p className="text-muted-foreground flex items-center gap-2 text-sm">
        <ShieldAlertIcon className="size-4" /> {t("Capturing a subscriber's packets is an administrator's: it is an access to a customer.")}
      </p>
    )
  }
  return <CaptureView routerId={id} />
}

function CaptureView({ routerId }: { routerId: string }) {
  const { t } = useT()
  const [selected, setSelected] = useState<number | null>(null)
  const [resolved, setResolved] = useState<Record<number, Started>>({})
  const { data: list, mutate: mutateList } = useSWR<CaptureInfo[]>(routerApi(routerId, "/captures"), fetcher, { refreshInterval: 5000 })
  const current = selected ?? list?.find((c) => c.state === "running")?.id ?? list?.[0]?.id ?? null

  return (
    <div className="space-y-4">
      <StartCard
        routerId={routerId}
        running={!!list?.some((c) => c.state === "running")}
        onStarted={(s) => {
          setResolved((r) => ({ ...r, [s.capture.id]: s }))
          setSelected(s.capture.id)
          mutateList()
        }}
      />
      {current !== null && <CaptureCard key={current} routerId={routerId} id={current} started={resolved[current]} onChange={() => mutateList()} onDeleted={() => { setSelected(null); mutateList() }} />}
      {list && list.length > 1 && (
        <Card className="py-0">
          <CardHeader className="pt-5">
            <CardTitle className="text-sm">{t("Recent captures")}</CardTitle>
            <CardDescription>{t("The router keeps an ended capture 15 minutes.")}</CardDescription>
          </CardHeader>
          <div className="pb-2">
            {list.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => setSelected(c.id)}
                className={cn("hover:bg-muted flex w-full flex-wrap items-center gap-x-4 gap-y-1 px-6 py-2 text-left text-sm", c.id === current && "bg-muted")}
                data-capture-row={c.id}
              >
                <span className="font-mono">#{c.id}</span>
                <span className="font-mono">{c.addresses.join(", ")}</span>
                <StateBadge c={c} />
                <span className="text-muted-foreground">{t("{n} packets", { n: formatNumber(c.packets) })}</span>
                <span className="text-muted-foreground ml-auto text-xs">{formatRelative(new Date(c.started * 1000).toISOString())}</span>
              </button>
            ))}
          </div>
        </Card>
      )}
    </div>
  )
}

function StateBadge({ c }: { c: CaptureInfo }) {
  const { t } = useT()
  if (c.state === "running")
    return (
      <Badge className="bg-red-600 text-white">
        <span className="mr-1 size-1.5 animate-pulse rounded-full bg-white" /> {t("capturing")}
      </Badge>
    )
  return <Badge variant="secondary">{c.state === "stopped" ? t("stopped") : t("ended")}</Badge>
}

function StartCard({ routerId, running, onStarted }: { routerId: string; running: boolean; onStarted: (s: Started) => void }) {
  const { t } = useT()
  const [target, setTarget] = useState("")
  const [proto, setProto] = useState("0")
  const [port, setPort] = useState("")
  const [seconds, setSeconds] = useState("30")
  const [packets, setPackets] = useState("20000")
  const [snaplen, setSnaplen] = useState("96")
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)

  async function start(e: React.FormEvent) {
    e.preventDefault()
    setPending(true)
    setError(null)
    try {
      const s = await api.post<Started>(routerApi(routerId, "/captures"), {
        target,
        proto: Number(proto),
        port: Number(port) || 0,
        seconds: Number(seconds) || 0,
        packets: Number(packets) || 0,
        snaplen: Number(snaplen) || 0,
      })
      toast.success(t("Capturing {address}", { address: s.address }))
      onStarted(s)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setPending(false)
    }
  }

  return (
    <Card data-capture-start>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <RadarIcon className="size-4" /> {t("Capture a subscriber's packets")}
        </CardTitle>
        <CardDescription>
          {t("What the subscriber's own machine would see: the upload before the CGNAT and the download after it. Headers only, IPv4, one capture at a time; the router refuses when it is too busy.")}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={start} className="space-y-4">
          <Field>
            <FieldLabel htmlFor="capture-target">{t("Subscriber")}</FieldLabel>
            <Input id="capture-target" value={target} onChange={(e) => setTarget(e.target.value)} placeholder="100.64.0.10 · maria@provider · 203.0.113.5:40000" className="font-mono" required autoComplete="off" />
            <FieldDescription>{t("An inside address, a PPPoE login, or a public address and port (who held it now).")}</FieldDescription>
          </Field>
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
            <Field>
              <FieldLabel>{t("Protocol")}</FieldLabel>
              <Select value={proto} onValueChange={setProto}>
                <SelectTrigger aria-label={t("Protocol")}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {[0, 6, 17, 1].map((p) => (
                    <SelectItem key={p} value={String(p)}>
                      {p === 0 ? t("Any") : protoName(p)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            <Field>
              <FieldLabel htmlFor="capture-port">{t("Subscriber's port")}</FieldLabel>
              <Input id="capture-port" inputMode="numeric" value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, ""))} placeholder={t("any")} />
            </Field>
            <Field>
              <FieldLabel htmlFor="capture-seconds">{t("Seconds")}</FieldLabel>
              <Input id="capture-seconds" type="number" min={1} max={120} value={seconds} onChange={(e) => setSeconds(e.target.value)} />
            </Field>
            <Field>
              <FieldLabel htmlFor="capture-packets">{t("Packets")}</FieldLabel>
              <Input id="capture-packets" type="number" min={1} max={200000} value={packets} onChange={(e) => setPackets(e.target.value)} />
            </Field>
            <Field>
              <FieldLabel htmlFor="capture-snaplen">{t("Bytes a packet")}</FieldLabel>
              <Input id="capture-snaplen" type="number" min={64} max={256} value={snaplen} onChange={(e) => setSnaplen(e.target.value)} />
            </Field>
          </div>
          {error && <FieldError>{error}</FieldError>}
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" disabled={pending || running || !target.trim()}>
              {pending ? <Loader2Icon className="animate-spin" /> : <PlayIcon />} {t("Start capture")}
            </Button>
            {running && <span className="text-muted-foreground text-sm">{t("A capture is running: one at a time.")}</span>}
            <span className="text-muted-foreground ml-auto text-xs">{t("At most 120 s and 200,000 packets. Recorded in the change log and on the router.")}</span>
          </div>
        </form>
      </CardContent>
    </Card>
  )
}

function CaptureCard({ routerId, id, started, onChange, onDeleted }: { routerId: string; id: number; started?: Started; onChange: () => void; onDeleted: () => void }) {
  const { t } = useT()
  const [now, setNow] = useState(() => Date.now() / 1000)
  const { data: c, mutate } = useSWR<CaptureInfo>(routerApi(routerId, `/captures/${id}`), fetcher)
  const done = !!c && c.state !== "running"
  const { data: analysis } = useSWR<CaptureAnalysis>(done ? routerApi(routerId, `/captures/${id}/analysis`) : null, fetcher)
  const [opened, setOpened] = useState<Capture | null>(null)
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)

  // While it runs: the clock every half second, the capture every second.
  useEffect(() => {
    if (c?.state !== "running") return
    const clock = setInterval(() => setNow(Date.now() / 1000), 500)
    const poll = setInterval(() => mutate(), 1000)
    return () => {
      clearInterval(clock)
      clearInterval(poll)
    }
  }, [c?.state, mutate])
  useEffect(() => {
    if (done) onChange()
    // Only when it ends.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [done])

  const pcapUrl = `/api${routerApi(routerId, `/captures/${id}/pcap`)}`

  async function open() {
    setLoading(true)
    try {
      const res = await fetch(pcapUrl, { credentials: "same-origin" })
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error?.message ?? `Error ${res.status}`)
      setOpened(parseCapture(new Uint8Array(await res.arrayBuffer())))
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setLoading(false)
    }
  }

  async function stop() {
    setBusy(true)
    try {
      await mutate(await api.post<CaptureInfo>(routerApi(routerId, `/captures/${id}/stop`)), { revalidate: false })
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  async function remove() {
    setBusy(true)
    try {
      await api.delete(routerApi(routerId, `/captures/${id}`))
      toast.success(t("Capture {id} deleted", { id }))
      onDeleted()
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setBusy(false)
    }
  }

  const ports = useMemo(() => [...(analysis?.ports ?? [])].sort((a, b) => b.packets_out + b.packets_in - (a.packets_out + a.packets_in)), [analysis])
  if (!c) return null
  const pct = progress(c, now) * 100

  return (
    <Card data-capture={c.id} data-capture-state={c.state}>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          <span>{t("Capture {id}", { id: c.id })}</span>
          <span className="font-mono">{c.addresses.join(", ")}</span>
          <StateBadge c={c} />
        </CardTitle>
        <CardDescription className="flex flex-wrap gap-x-3 gap-y-1">
          {started?.from && <span>{started.via === "pppoe" ? t("PPPoE login {login}", { login: started.from }) : t("held {public} when it started", { public: started.from })}</span>}
          <span>
            {c.proto ? protoName(c.proto) : t("every protocol")}
            {c.port ? ` · ${t("port {port}", { port: c.port })}` : ""}
          </span>
          <span>{t("{bytes} bytes a packet", { bytes: c.snaplen })}</span>
          <span>{t("by {who}", { who: c.who })}</span>
          {c.why && <span>· {c.why}</span>}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {/* Progress. */}
        <div className="space-y-1.5" data-capture-progress>
          <div className="bg-muted h-2 overflow-hidden rounded-full">
            <div className={cn("h-full rounded-full transition-all", c.state === "running" ? "bg-red-500" : "bg-primary")} style={{ width: `${pct}%` }} />
          </div>
          <div className="text-muted-foreground flex flex-wrap justify-between gap-2 text-xs tabular-nums">
            <span>
              {t("{n} of {max} packets", { n: formatNumber(c.packets), max: formatNumber(c.max_packets) })}
              {c.dropped > 0 && <span className="text-amber-600 dark:text-amber-400"> · {t("{n} dropped by a full ring", { n: formatNumber(c.dropped) })}</span>}
            </span>
            <span>{t("{s} of {max} s", { s: Math.round(elapsed(c, now)), max: c.seconds })}</span>
          </div>
        </div>
        <div className="flex flex-wrap gap-2">
          {c.state === "running" ? (
            <Button variant="destructive" size="sm" onClick={stop} disabled={busy}>
              <CircleStopIcon /> {t("Stop")}
            </Button>
          ) : (
            <>
              <Button size="sm" onClick={open} disabled={loading || c.packets === 0}>
                {loading ? <Loader2Icon className="animate-spin" /> : <RadarIcon />} {t("Open in the packet viewer")}
              </Button>
              <Button size="sm" variant="outline" asChild>
                <a href={pcapUrl} download>
                  <DownloadIcon /> {t("Download .pcap")}
                </a>
              </Button>
              <Button size="sm" variant="ghost" onClick={remove} disabled={busy}>
                <Trash2Icon /> {t("Delete")}
              </Button>
            </>
          )}
        </div>

        {/* The table per port. */}
        {done && analysis && (
          <div className="space-y-2" data-capture-ports>
            <div className="text-sm font-medium">{t("By the subscriber's port")}</div>
            {ports.length === 0 ? (
              <p className="text-muted-foreground text-sm">{t("No packet was captured: the subscriber sent and received nothing that matched.")}</p>
            ) : (
              <div className="overflow-x-auto">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t("Port")}</TableHead>
                      <TableHead className="text-right">{t("Out")}</TableHead>
                      <TableHead className="text-right">{t("In")}</TableHead>
                      <TableHead className="text-right">{t("Remotes")}</TableHead>
                      <TableHead>{t("Remote ports")}</TableHead>
                      <TableHead>{t("What it says")}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {ports.map((p) => {
                      const r = readingOf(p.reading)
                      return (
                        <TableRow key={`${p.proto}-${p.port}`} data-capture-port={`${protoName(p.proto).toLowerCase()}/${p.port}`}>
                          <TableCell className="font-mono whitespace-nowrap">
                            {protoName(p.proto)} {p.port}
                          </TableCell>
                          <TableCell className="text-right tabular-nums">{formatNumber(p.packets_out)}</TableCell>
                          <TableCell className="text-right tabular-nums">{formatNumber(p.packets_in)}</TableCell>
                          <TableCell className="text-right tabular-nums">{p.remotes}</TableCell>
                          <TableCell className="max-w-40 truncate font-mono text-xs" title={p.remote_ports.join(", ")}>
                            {p.remote_ports.slice(0, 6).join(", ")}
                            {p.remote_ports.length > 6 && " …"}
                          </TableCell>
                          <TableCell className="min-w-64 whitespace-normal">
                            <div className={cn("font-medium", TONE[r.tone])} data-reading={p.reading}>
                              {t(r.label)}
                            </div>
                            <div className="text-muted-foreground text-xs">
                              {t(r.explain)}
                              {p.inbound_before_outbound_s > 0 && ` ${t("Outside came {s} s before the subscriber.", { s: p.inbound_before_outbound_s.toFixed(1) })}`}
                            </div>
                          </TableCell>
                        </TableRow>
                      )
                    })}
                  </TableBody>
                </Table>
              </div>
            )}
          </div>
        )}

        {opened && (
          <div className="border-t pt-4">
            <PacketViewer capture={opened} name={`capture-${c.id}.pcap`} />
          </div>
        )}
      </CardContent>
    </Card>
  )
}
