"use client"

import { useEffect, useRef, useState } from "react"
import useSWR from "swr"
import { DownloadIcon, Loader2Icon, PlayIcon, SquareIcon, TriangleAlertIcon } from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { ApiError, errorMessage, fetcher } from "@/lib/api"
import { formatNumber } from "@/lib/format"
import { hardwareWarnings, withoutDpdk } from "@/lib/hardware"
import { readEvents } from "@/lib/sse"
import { tx } from "@/lib/i18n"
import { routerApi } from "@/lib/types"
import { useT } from "@/components/i18n-provider"

// The rest of the VTY's screens and the probes (Prisma 0.150.6, #64).

/* eslint-disable @typescript-eslint/no-explicit-any -- the screens are shown as the router gives them */
type Screen = Record<string, any> & { text?: string }

/** A screen; `hidden` on a router without the call (before 0.150.6). */
function useScreen(routerId: string, name: string) {
  const r = useSWR<Screen>(routerApi(routerId, `/screens/${name}`), fetcher, { revalidateOnFocus: false, shouldRetryOnError: false })
  const hidden = r.error instanceof ApiError && r.error.code === "router_unimplemented"
  return { ...r, hidden }
}

function ScreenText({ text }: { text?: string }) {
  const { t } = useT()
  if (!text) return null
  return (
    <details className="text-sm">
      <summary className="text-muted-foreground cursor-pointer text-xs">{t("The router's screen")}</summary>
      <pre className="bg-muted/50 mt-2 overflow-x-auto rounded-lg border p-3 font-mono text-xs">{text}</pre>
    </details>
  )
}

function ScreenCard({
  title,
  description,
  routerId,
  name,
  children,
}: {
  title: string
  description: string
  routerId: string
  name: string
  children: (s: Screen) => React.ReactNode
}) {
  const { t } = useT()
  const { data, error, hidden } = useScreen(routerId, name)
  if (hidden || (!data && !error)) return null
  return (
    <Card data-screen={name}>
      <CardHeader>
        <CardTitle>{t(title)}</CardTitle>
        <CardDescription>{t(description)}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {error ? (
          <p className="text-destructive text-sm">{errorMessage(error)}</p>
        ) : data && data.answered === false ? (
          <p className="text-muted-foreground text-sm">{t("The daemon did not answer.")}</p>
        ) : (
          data && children(data)
        )}
        <ScreenText text={data?.text} />
      </CardContent>
    </Card>
  )
}

/** OSPF's interfaces, with the MTU ospfd advertises beside the dataplane's. */
export function OspfInterfacesCard({ routerId }: { routerId: string }) {
  const { t } = useT()
  return (
    <ScreenCard routerId={routerId} name="ospf-interfaces" title={tx("OSPF interfaces")} description={tx("Area, state, cost and neighbors; an MTU that differs from the dataplane's stalls the adjacency.")}>
      {(s) => (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("Interface")}</TableHead>
              <TableHead>{t("Area")}</TableHead>
              <TableHead>{t("State")}</TableHead>
              <TableHead className="text-right">{t("Cost")}</TableHead>
              <TableHead className="text-right">{t("Neighbors")}</TableHead>
              <TableHead>{t("MTU")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {(s.interfaces ?? []).map((i: any) => (
              <TableRow key={i.name} data-interface={i.name}>
                <TableCell className="font-mono text-sm">
                  {i.name} {i.passive && <Badge variant="outline">{t("passive")}</Badge>}
                </TableCell>
                <TableCell>{i.area}</TableCell>
                <TableCell>{i.state}</TableCell>
                <TableCell className="text-right tabular-nums">{i.cost < 0 ? "—" : i.cost}</TableCell>
                <TableCell className="text-right tabular-nums">
                  {i.adjacent}/{i.neighbors}
                </TableCell>
                <TableCell className="tabular-nums">
                  {i.ospf_mtu || "—"}
                  {i.dataplane_mtu_known && ` / ${i.dataplane_mtu}`}
                  {i.mtu_stall && (
                    <Badge variant="destructive" className="ml-2">
                      MTU mismatch
                    </Badge>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </ScreenCard>
  )
}

export function IsisInterfacesCard({ routerId }: { routerId: string }) {
  const { t } = useT()
  return (
    <ScreenCard routerId={routerId} name="isis-interfaces" title={tx("IS-IS circuits")} description={tx("The circuits, their level and metric, and whether OSI frames reach the router.")}>
      {(s) => (
        <>
          {(s.circuits ?? []).length === 0 ? (
            <p className="text-muted-foreground text-sm">{t("No IS-IS circuit.")}</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t("Interface")}</TableHead>
                  <TableHead>{t("Area")}</TableHead>
                  <TableHead>{t("State")}</TableHead>
                  <TableHead>{t("Level")}</TableHead>
                  <TableHead className="text-right">{t("Metric")}</TableHead>
                  <TableHead className="text-right">{t("Neighbors")}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(s.circuits ?? []).map((c: any) => (
                  <TableRow key={`${c.area}-${c.name}`}>
                    <TableCell className="font-mono text-sm">
                      {c.name} {c.passive && <Badge variant="outline">{t("passive")}</Badge>} {c.silent && <Badge variant="outline">{t("silent")}</Badge>}
                    </TableCell>
                    <TableCell>{c.area}</TableCell>
                    <TableCell>{c.state}</TableCell>
                    <TableCell>{c.level}</TableCell>
                    <TableCell className="text-right tabular-nums">{c.metric < 0 ? "—" : c.metric}</TableCell>
                    <TableCell className="text-right tabular-nums">{c.active_neighbors}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
          {s.punt_known && (
            <p className="text-muted-foreground text-xs">
              OSI frames {s.punting ? "reach the router" : "are not punted to the router"}; {formatNumber(s.osi_drops ?? 0)} dropped.
            </p>
          )}
        </>
      )}
    </ScreenCard>
  )
}

export function RoutingLoggingCard({ routerId }: { routerId: string }) {
  const { t } = useT()
  const target = (t: any) => (t?.enabled ? [t.level, t.facility && `facility ${t.facility}`, t.filename].filter(Boolean).join(", ") : "off")
  return (
    <ScreenCard routerId={routerId} name="routing-logging" title={tx("Routing logging")} description={tx("How each routing daemon logs (FRR's logging; the CGNAT log export is on the CGNAT tab).")}>
      {(s) => (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t("Daemon")}</TableHead>
              <TableHead>{t("Syslog")}</TableHead>
              <TableHead>{t("File")}</TableHead>
              <TableHead>{t("Stdout")}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {(s.daemons ?? []).map((d: any) => (
              <TableRow key={d.daemon}>
                <TableCell className="font-mono text-sm">{d.daemon}</TableCell>
                <TableCell>{target(d.syslog)}</TableCell>
                <TableCell>{target(d.file)}</TableCell>
                <TableCell>{target(d.stdout)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </ScreenCard>
  )
}

export function HardwareCard({ routerId }: { routerId: string }) {
  const { t } = useT()
  return (
    <ScreenCard routerId={routerId} name="hardware" title={tx("Hardware")} description={tx("The network cards the host has, those the dataplane holds, and the one the default route leaves by.")}>
      {(s) => (
        <>
          {!s.dataplane_answered && <p className="text-muted-foreground text-xs">{t("The dataplane could not be asked which cards it holds.")}</p>}
          {/* The box's own warnings (Prisma 0.163.0, #177): a card forwarding without DPDK, or in no dataplane at all. */}
          {hardwareWarnings(s.text).map((w) => (
            <p key={w} className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-800 dark:text-amber-200" data-hardware-warning>
              <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" />
              <span>{w}</span>
            </p>
          ))}
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("Card")}</TableHead>
                <TableHead>{t("PCI")}</TableHead>
                <TableHead>{t("Driver")}</TableHead>
                <TableHead>{t("Link")}</TableHead>
                <TableHead className="text-right">{t("Speed")}</TableHead>
                <TableHead>{t("MAC")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(s.nics ?? []).map((n: any) => (
                <TableRow key={n.pci || n.name}>
                  <TableCell className="font-mono text-sm">
                    {n.name} {(s.dataplane_holds ?? []).includes(n.name) && <Badge variant="secondary">{t("dataplane")}</Badge>}{" "}
                    {withoutDpdk(n, s.dataplane_holds) && (
                      <Badge variant="outline" className="border-amber-500/50 text-amber-700 dark:text-amber-300" title={t("The dataplane reads it through Linux's driver: the processor copies every packet.")} data-without-dpdk>
                        {t("without DPDK")}
                      </Badge>
                    )}{" "}
                    {n.default_route && <Badge variant="outline">{t("default route")}</Badge>}
                  </TableCell>
                  <TableCell className="font-mono text-xs">{n.pci}</TableCell>
                  <TableCell>{n.driver}</TableCell>
                  <TableCell>{n.link}</TableCell>
                  <TableCell className="text-right tabular-nums">{n.speed_mbps ? `${formatNumber(n.speed_mbps)} Mb/s` : "—"}</TableCell>
                  <TableCell className="font-mono text-xs">{n.mac}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </>
      )}
    </ScreenCard>
  )
}

/** The MIB and the Zabbix template, with the router's enterprise number in them. */
export function SnmpFiles({ routerId }: { routerId: string }) {
  const { t } = useT()
  const { hidden, data, error } = useScreen(routerId, "hardware")
  if (hidden || (!data && !error)) return null
  return (
    <Card data-snmp-files>
      <CardHeader>
        <CardTitle>{t("SNMP files")}</CardTitle>
        <CardDescription>{t("The router's MIB, and a Zabbix 7.0 template for it, with its enterprise number.")}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-wrap gap-2">
        <Button variant="outline" asChild>
          <a href={`/api${routerApi(routerId, "/snmp-file?kind=mib")}`} download>
            <DownloadIcon /> MIB
          </a>
        </Button>
        <Button variant="outline" asChild>
          <a href={`/api${routerApi(routerId, "/snmp-file?kind=zabbix")}`} download>
            <DownloadIcon /> {t("Zabbix template")}
          </a>
        </Button>
      </CardContent>
    </Card>
  )
}

type ProbeLine = { line: string; reply?: any; hop?: any; mtr_hop?: any; end?: any }

/**
 * Ping, traceroute and mtr, each line as the router prints it (Prisma 0.150.6, #64).
 * Stopping or leaving the page ends the probe on the router.
 */
export function ProbePanel({ routerId }: { routerId: string }) {
  const { t } = useT()
  const probeable = useScreen(routerId, "hardware")
  const [tool, setTool] = useState("ping")
  const [host, setHost] = useState("")
  const [count, setCount] = useState("")
  const [source, setSource] = useState("")
  const [lines, setLines] = useState<ProbeLine[]>([])
  const [end, setEnd] = useState<any>(null)
  const [error, setError] = useState<string | null>(null)
  const [running, setRunning] = useState(false)
  const abort = useRef<AbortController | null>(null)

  useEffect(() => () => abort.current?.abort(), [])
  if (probeable.hidden || (!probeable.data && !probeable.error)) return null

  function stop() {
    abort.current?.abort()
    abort.current = null
    setRunning(false)
  }

  async function run(e: React.FormEvent) {
    e.preventDefault()
    stop()
    const ctl = new AbortController()
    abort.current = ctl
    setLines([])
    setEnd(null)
    setError(null)
    setRunning(true)
    try {
      const res = await fetch(`/api${routerApi(routerId, `/probe/${tool}`)}`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ host: host.trim(), count: Number(count.trim() || 0), source: source.trim() }),
        signal: ctl.signal,
      })
      if (!res.ok) {
        const body = await res.json().catch(() => null)
        throw new Error(body?.error?.message ?? `Error ${res.status}`)
      }
      await readEvents(res, (event, data) => {
        if (event === "probe") {
          const p = JSON.parse(data) as ProbeLine
          if (p.end) setEnd(p.end)
          if (p.line) setLines((xs) => [...xs, p].slice(-500))
        } else if (event === "error") setError(data)
      })
    } catch (err) {
      if (!ctl.signal.aborted) setError(err instanceof Error ? err.message : t("The probe failed"))
    } finally {
      if (abort.current === ctl) {
        abort.current = null
        setRunning(false)
      }
    }
  }

  return (
    <Card data-probe>
      <CardHeader>
        <CardTitle>{t("Network probes")}</CardTitle>
        <CardDescription>{t("Ping, traceroute and mtr from the router, a line at a time. One at a time; the router stops one after 5 minutes.")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <form onSubmit={run} className="flex flex-wrap items-end gap-2">
          <Select value={tool} onValueChange={setTool}>
            <SelectTrigger className="h-9 w-32" aria-label={t("Probe")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="ping">ping</SelectItem>
              <SelectItem value="traceroute">traceroute</SelectItem>
              <SelectItem value="mtr">mtr</SelectItem>
            </SelectContent>
          </Select>
          <Input aria-label={t("Host")} value={host} onChange={(e) => setHost(e.target.value)} placeholder={t("2001:db8::1 or example.net")} className="w-56 font-mono" required />
          <Input aria-label={t("Count")} value={count} onChange={(e) => setCount(e.target.value)} placeholder="5" className="w-20 font-mono" />
          <Input aria-label={t("Source")} value={source} onChange={(e) => setSource(e.target.value)} placeholder={t("source (optional)")} className="w-40 font-mono" />
          {running ? (
            <Button key="stop" type="button" variant="outline" onClick={stop}>
              <SquareIcon /> {t("Stop")}
            </Button>
          ) : (
            <Button key="run" type="submit">
              <PlayIcon /> {t("Run")}
            </Button>
          )}
          {running && <Loader2Icon className="text-muted-foreground size-4 animate-spin" />}
        </form>
        {error && (
          <p className="text-destructive text-sm" role="alert">
            {error}
          </p>
        )}
        {lines.length > 0 && (
          <pre className="bg-muted/50 max-h-80 overflow-auto rounded-lg border p-3 font-mono text-xs" data-probe-lines>
            {lines.map((l) => l.line).join("\n")}
          </pre>
        )}
        {end && end.transmitted > 0 && (
          <p className="text-sm" data-probe-end>
            {t("{received} of {sent} answered ({loss}% loss)", { received: end.received, sent: end.transmitted, loss: end.loss_percent ?? 0 })}
            {end.rtt_known && `, ${end.rtt_min_ms}/${end.rtt_avg_ms}/${end.rtt_max_ms} ms min/avg/max`}
            {end.stopped_at_deadline && ` — ${t("stopped by the router after 5 minutes")}`}
          </p>
        )}
      </CardContent>
    </Card>
  )
}

const BFD_TONE: Record<string, string> = {
  UP: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  DOWN: "bg-destructive/15 text-destructive",
  INIT: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
  ADMIN_DOWN: "bg-muted text-muted-foreground",
}

type BfdChange = { at: string | null; kind: string; peer: string; from: string; to: string }

/**
 * BFD's sessions (Prisma 0.150.10, #66), kept live by WatchBfd: a session that changes
 * is redrawn as it changes, and listed with when.
 */
export function BfdSessionsCard({ routerId }: { routerId: string }) {
  const { t } = useT()
  const list = useScreen(routerId, "bfd-sessions")
  const [changes, setChanges] = useState<BfdChange[]>([])
  const [live, setLive] = useState(false)
  const { mutate } = list
  const available = !!list.data

  useEffect(() => {
    if (!available) return
    const ctl = new AbortController()
    void (async () => {
      try {
        const res = await fetch(`/api${routerApi(routerId, "/bfd/watch")}`, { credentials: "same-origin", signal: ctl.signal })
        if (!res.ok) return
        await readEvents(res, (event, data) => {
          if (event === "open") setLive(true)
          if (event === "error") setLive(false)
          if (event !== "bfd") return
          const e = JSON.parse(data) as { kind: string; at: string | null; session?: any; previous_state?: string }
          if (e.kind === "INITIAL") return
          setChanges((xs) =>
            [{ at: e.at, kind: e.kind, peer: e.session?.peer ?? "", from: e.previous_state ?? "", to: e.session?.state ?? "" }, ...xs].slice(0, 20),
          )
          void mutate()
        })
      } catch {
        // Aborted when the page leaves; a broken stream leaves the list as last read.
      } finally {
        if (!ctl.signal.aborted) setLive(false)
      }
    })()
    return () => ctl.abort()
  }, [available, routerId, mutate])

  if (list.hidden || (!list.data && !list.error)) return null
  const s = list.data
  return (
    <Card data-screen="bfd-sessions">
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          {t("BFD sessions")} {live && <Badge variant="outline">{t("live")}</Badge>}
        </CardTitle>
        <CardDescription>{t("Each session's state and timers; a change shows as it happens.")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {list.error ? (
          <p className="text-destructive text-sm">{errorMessage(list.error)}</p>
        ) : s?.answered === false ? (
          <p className="text-muted-foreground text-sm">{t("bfdd did not answer.")}</p>
        ) : (s?.sessions ?? []).length === 0 ? (
          <p className="text-muted-foreground text-sm">{t("No BFD session.")}</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t("Peer")}</TableHead>
                <TableHead>{t("State")}</TableHead>
                <TableHead className="text-right">{t("For")}</TableHead>
                <TableHead>{t("Timers (rx/tx × mult)")}</TableHead>
                <TableHead className="text-right">{t("Up / down")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(s?.sessions ?? []).map((b: any) => (
                <TableRow key={`${b.vrf}-${b.peer}-${b.interface}`} data-peer={b.peer}>
                  <TableCell className="font-mono text-sm">
                    {b.peer}
                    {b.interface && <span className="text-muted-foreground"> · {b.interface}</span>}
                    {b.multihop && <Badge variant="outline" className="ml-2">{t("multi-hop")}</Badge>}
                  </TableCell>
                  <TableCell>
                    <Badge variant="secondary" className={BFD_TONE[b.state]}>
                      {String(b.state).toLowerCase().replace("_", " ")}
                    </Badge>
                    {b.state !== "UP" && b.diagnostic && <span className="text-muted-foreground ml-2 text-xs">{b.diagnostic}</span>}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{formatNumber(b.seconds_in_state)} s</TableCell>
                  <TableCell className="tabular-nums">
                    {b.receive_interval_ms}/{b.transmit_interval_ms} ms × {b.detect_multiplier}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">
                    {b.counters_known ? `${b.session_up_count} / ${b.session_down_count}` : "—"}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
        {changes.length > 0 && (
          <ul className="space-y-1 text-sm" data-bfd-changes>
            {changes.map((c, i) => (
              <li key={i}>
                <span className="text-muted-foreground font-mono text-xs">{c.at ? new Date(c.at).toLocaleTimeString("en-US", { hour12: false }) : ""}</span>{" "}
                <span className="font-mono">{c.peer}</span> {c.kind.toLowerCase()}
                {c.kind === "CHANGED" && `: ${c.from.toLowerCase()} → ${c.to.toLowerCase()}`}
              </li>
            ))}
          </ul>
        )}
        <ScreenText text={s?.text} />
      </CardContent>
    </Card>
  )
}

/**
 * SFP+ modules the ixgbe driver does not list (Prisma 0.151.2, #69): refused by default, and a
 * refused one at boot can cost the box its configuration. The setting takes effect at the next
 * boot, so the booted state is shown beside it.
 */
export function UnsupportedSfpCard({
  routerId,
  editable,
  onStage,
}: {
  routerId: string
  editable: boolean
  onStage: (c: import("@/hooks/use-config-changes").ConfigChange) => void
}) {
  const { t } = useT()
  const { data: system } = useSWR<Screen>(routerApi(routerId, "/system"), fetcher, { revalidateOnFocus: false })
  const { data: grammar } = useSWR<{ modes: { key: string }[] }>(routerApi(routerId, "/config/grammar"), fetcher, { revalidateOnFocus: false })
  const offered = !!grammar?.modes.some((m) => m.key === "system > hardware")
  if (!system || !offered) return null
  const configured = !!system.unsupported_sfp_configured
  const booted = system.unsupported_sfp_booted_known ? !!system.unsupported_sfp_booted : null
  return (
    <Card data-unsupported-sfp>
      <CardHeader>
        <CardTitle>{t("Third-party SFP+ modules")}</CardTitle>
        <CardDescription>
          {t("Modules the network driver does not list are refused by default; a refused one at boot leaves its card out. The setting takes effect at the next boot.")}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        <p>
          {t("Configured:")} <Badge variant={configured ? "secondary" : "outline"}>{configured ? t("allowed") : t("refused")}</Badge>
          {booted !== null && (
            <>
              {" "}
              · {t("as booted:")} <Badge variant={booted ? "secondary" : "outline"}>{booted ? t("allowed") : t("refused")}</Badge>
            </>
          )}
        </p>
        {booted !== null && booted !== configured && <p className="text-amber-700 dark:text-amber-300">{t("The next boot applies the configured setting.")}</p>}
        {editable && (
          <Button
            variant="outline"
            size="sm"
            onClick={() =>
              onStage({
                path: ["system", "hardware"],
                lines: [configured ? "no unsupported-sfp" : "unsupported-sfp allow"],
                label: configured ? t("refuse third-party SFP+ modules") : t("allow third-party SFP+ modules"),
                key: "unsupported-sfp",
                warning: tx("It takes effect at the next boot of the router, once saved for boot: after the commit you are asked to save."),
                saveForBoot: true,
              })
            }
          >
            {configured ? t("Refuse them") : t("Allow them")}
          </Button>
        )}
      </CardContent>
    </Card>
  )
}

/**
 * The rings of the dataplane card (Prisma 0.161.12, prismarouting #712, #154): how many packets
 * the card holds as they come in (RX) and go out (TX). Set under `system > hardware`, staged and
 * committed like any change; the router refuses a figure its card does not take, saying what it
 * takes, and the change takes effect at the next boot once saved (a boot replays the saved file,
 * #155). Its `show system hardware` lists the cards,
 * their limits and the rings configured.
 */
export function CardRingsCard({
  routerId,
  editable,
  onStage,
}: {
  routerId: string
  editable: boolean
  onStage: (c: import("@/hooks/use-config-changes").ConfigChange) => void
}) {
  const { t } = useT()
  const { data: system } = useSWR<Screen>(routerApi(routerId, "/system"), fetcher, { revalidateOnFocus: false })
  const { data: grammar } = useSWR<{ modes: { key: string; groups?: { statements: { syntax: string }[] }[] }[] }>(
    routerApi(routerId, "/config/grammar"),
    fetcher,
    { revalidateOnFocus: false },
  )
  const { data: tree } = useSWR<{ instances: { path: string[]; lines: { text: string }[] }[] }>(routerApi(routerId, "/config/tree"), fetcher)
  const [rx, setRx] = useState("")
  const [tx_, setTx] = useState("")
  const hw = grammar?.modes.find((m) => m.key === "system > hardware")
  const offered = !!hw?.groups?.some((g) => g.statements.some((s) => s.syntax.startsWith("rx-ring")))
  if (!system || !offered) return null
  const lines = tree?.instances.find((i) => i.path.join(" > ") === "system > hardware")?.lines.map((l) => l.text) ?? []
  const configured = (w: string) => lines.find((l) => l.startsWith(`${w} `))?.split(/\s+/)[1] ?? null
  const stage = (w: "rx-ring" | "tx-ring", value: string) => {
    const v = value.trim()
    const line = v ? `${w} ${v}` : `no ${w}`
    onStage({
      path: ["system", "hardware"],
      lines: [line],
      label: v ? t("set {ring} to {n}", { ring: w, n: v }) : t("{ring} back to the card's default", { ring: w }),
      key: w,
      warning: tx("It takes effect at the next boot of the router, once saved for boot: after the commit you are asked to save."),
      saveForBoot: true,
    })
  }
  const row = (w: "rx-ring" | "tx-ring", label: string, value: string, set: (v: string) => void) => (
    <div className="flex flex-wrap items-center gap-2">
      <span className="w-48">{label}</span>
      <Badge variant="outline" className="font-mono">{configured(w) ?? t("card's default")}</Badge>
      {editable && (
        <>
          <Input
            aria-label={label}
            value={value}
            onChange={(e) => set(e.target.value.replace(/[^0-9]/g, ""))}
            placeholder={t("empty: the card's default")}
            className="w-48 font-mono"
            inputMode="numeric"
          />
          <Button variant="outline" size="sm" onClick={() => stage(w, value)}>
            {t("Stage")}
          </Button>
        </>
      )}
    </div>
  )
  return (
    <Card data-card-rings>
      <CardHeader>
        <CardTitle>{t("Card rings")}</CardTitle>
        <CardDescription>
          {t("How many packets the dataplane card holds as they arrive (RX) and as they leave (TX). A bigger ring absorbs bursts at the cost of memory; the router refuses a figure its card does not take and says what it takes. It takes effect at the next boot, and only if saved for boot: a boot replays the saved configuration.")}
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3 text-sm">
        {row("rx-ring", t("Receive ring (RX)"), rx, setRx)}
        {row("tx-ring", t("Transmit ring (TX)"), tx_, setTx)}
        {system.hardware_text && (
          <details>
            <summary className="cursor-pointer text-muted-foreground">{t("What the router says about its cards")}</summary>
            <pre className="bg-muted mt-2 overflow-x-auto rounded p-3 font-mono text-xs">{system.hardware_text}</pre>
          </details>
        )}
      </CardContent>
    </Card>
  )
}
