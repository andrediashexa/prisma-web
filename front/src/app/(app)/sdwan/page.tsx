"use client"

import Link from "next/link"
import { useState } from "react"
import useSWR from "swr"
import { LockIcon, LockOpenIcon } from "lucide-react"

import { PageHeader } from "@/components/page-header"
import { TONE } from "@/components/tunnels/steering"
import { Badge } from "@/components/ui/badge"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { errorMessage, fetcher } from "@/lib/api"
import { formatNumber, formatUptime } from "@/lib/format"
import { figure, PROBE_LABEL, qualityState } from "@/lib/quality"
import {
  bends,
  counts,
  curve,
  edgeLabel,
  farId,
  inClear,
  layout,
  onMap,
  REFRESH_MS,
  STATUS_COLOR,
  STATUS_LABEL,
  steered,
  steeringLabel,
  type MapEdge,
  type MapNode,
  type PathStatus,
  type Side,
  type Topology,
} from "@/lib/sdwan"
import { matchText, ruleState } from "@/lib/steering"
import { MODE_LABEL } from "@/lib/tunnel-config"
import { cn } from "@/lib/utils"
import { useT } from "@/components/i18n-provider"

const SIZE = 1000

/**
 * The SD-WAN map of the fleet (#108): every router the user can see, its tunnels joined end to end
 * by the back end, each path coloured by the quality its prober measures, read every 5 s. A path
 * that carries steering rules says so, and which of them fell back (#110).
 */
export default function SdwanPage() {
  const { t } = useT()
  const { data, error } = useSWR<Topology>("/sdwan/topology", fetcher, { refreshInterval: REFRESH_MS })
  const [selected, setSelected] = useState<{ kind: "edge" | "node"; id: string } | null>(null)

  if (error) {
    return (
      <>
        <PageHeader title="SD-WAN" />
        <Card>
          <CardContent className="text-muted-foreground text-sm">{errorMessage(error)}</CardContent>
        </Card>
      </>
    )
  }
  if (!data) {
    return (
      <>
        <PageHeader title="SD-WAN" />
        <Skeleton className="h-96 w-full rounded-xl" />
      </>
    )
  }
  const byId = Object.fromEntries(data.nodes.map((n) => [n.id, n]))
  const apart = data.nodes.filter((n) => !onMap(n))
  const edge = selected?.kind === "edge" ? data.edges.find((e) => e.id === selected.id) : undefined
  const node = selected?.kind === "node" ? byId[selected.id] : undefined
  const tally = counts(data.edges)

  return (
    <>
      <PageHeader title="SD-WAN" description={t("Every tunnel of the routers you can see, both ends joined, each path coloured by the quality its prober measures.")} />
      <Card data-sdwan-map>
        <CardHeader>
          <CardTitle>{t("Map")}</CardTitle>
          <CardDescription className="flex flex-wrap gap-3" data-sdwan-legend>
            {(Object.keys(STATUS_LABEL) as PathStatus[]).map((s) => (
              <span key={s} className="flex items-center gap-1">
                <span className="inline-block h-1 w-5 rounded" style={{ background: STATUS_COLOR[s] }} />
                {t(STATUS_LABEL[s])} ({tally[s]})
              </span>
            ))}
            <span className="flex items-center gap-1">
              <LockOpenIcon className="size-3" /> {t("in clear")}
            </span>
          </CardDescription>
        </CardHeader>
        <CardContent>
          {data.edges.length === 0 ? (
            <p className="text-muted-foreground text-sm" data-sdwan-empty>
              {t("None of these routers has a tunnel.")}
            </p>
          ) : (
            <MapSvg data={data} selected={selected} onSelect={setSelected} />
          )}
        </CardContent>
      </Card>
      {edge && <EdgeDetails e={edge} nodes={byId} />}
      {node && <NodeDetails n={node} edges={data.edges.filter((e) => e.a.node === node.id || farId(e) === node.id)} />}
      <PathsTable edges={data.edges} nodes={byId} onSelect={(id) => setSelected({ kind: "edge", id })} />
      {apart.length > 0 && (
        <Card data-sdwan-apart>
          <CardHeader>
            <CardTitle>{t("Not in the overlay")}</CardTitle>
            <CardDescription>{t("Routers with no tunnel, or none read (a box before Prisma 0.156.10, or one that does not answer).")}</CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap gap-2">
            {apart.map((n) => (
              <Badge key={n.id} variant="outline" data-sdwan-apart-router={n.name} title={n.error ?? undefined}>
                {n.name}
                {!n.online || n.error ? ` ${t("(not answering)")}` : ""}
              </Badge>
            ))}
          </CardContent>
        </Card>
      )}
    </>
  )
}

function MapSvg({ data, selected, onSelect }: { data: Topology; selected: { kind: string; id: string } | null; onSelect: (s: { kind: "edge" | "node"; id: string }) => void }) {
  const at = layout(data.nodes, SIZE)
  const bend = bends(data.edges)
  return (
    <svg viewBox={`0 0 ${SIZE} ${SIZE}`} className="mx-auto block aspect-square w-full max-w-3xl" role="img" aria-label="SD-WAN map">
      {data.edges.map((e) => {
        const p = at[e.a.node]
        const q = at[farId(e)]
        if (!p || !q) return null
        const { d, mid } = curve(p, q, bend[e.id] ?? 0)
        const chosen = selected?.kind === "edge" && selected.id === e.id
        const steering = steeringLabel(e)
        return (
          <g key={e.id} data-sdwan-edge={e.id} data-status={e.status} className="cursor-pointer" onClick={() => onSelect({ kind: "edge", id: e.id })}>
            <path d={d} fill="none" stroke="transparent" strokeWidth={24} />
            <path d={d} fill="none" stroke={STATUS_COLOR[e.status]} strokeWidth={chosen ? 7 : 4} strokeDasharray={e.status === "down" ? "10 8" : undefined} />
            <text x={mid.x} y={mid.y - 8} textAnchor="middle" className="fill-foreground text-[22px]" paintOrder="stroke" stroke="var(--background)" strokeWidth={6}>
              {inClear(e) ? "⚠ " : ""}
              {edgeLabel(e)}
            </text>
            {steering.text && (
              <text
                x={mid.x}
                y={mid.y + 20}
                textAnchor="middle"
                className="text-[18px]"
                fill={steering.fallen ? STATUS_COLOR.demoted : "currentColor"}
                paintOrder="stroke"
                stroke="var(--background)"
                strokeWidth={6}
                data-sdwan-steering={steering.text}
              >
                ⇢ {steering.text}
              </text>
            )}
          </g>
        )
      })}
      {data.nodes.filter(onMap).map((n) => {
        const p = at[n.id]
        if (!p) return null
        const hub = n.role === "hub"
        const r = hub ? 46 : 34
        return (
          <g key={n.id} data-sdwan-node={n.name} data-role={n.role} className="cursor-pointer" onClick={() => onSelect({ kind: "node", id: n.id })}>
            <circle
              cx={p.x}
              cy={p.y}
              r={r}
              className={n.kind === "external" ? "fill-muted stroke-muted-foreground" : "fill-card stroke-foreground"}
              strokeWidth={selected?.id === n.id ? 6 : 3}
              strokeDasharray={n.kind === "external" ? "6 5" : undefined}
            />
            <text x={p.x} y={p.y + 7} textAnchor="middle" className="fill-foreground text-[20px] font-semibold">
              {n.kind === "external" ? "?" : hub ? "HUB" : "BR"}
            </text>
            <text x={p.x} y={p.y + r + 28} textAnchor="middle" className="fill-foreground text-[24px]" paintOrder="stroke" stroke="var(--background)" strokeWidth={6}>
              {n.name}
            </text>
            {!n.online && (
              <text x={p.x} y={p.y + r + 54} textAnchor="middle" className="fill-destructive text-[20px]">
                not answering
              </text>
            )}
          </g>
        )
      })}
    </svg>
  )
}

const nodeName = (nodes: Record<string, MapNode>, id: string) => nodes[id]?.name ?? id

function SideCard({ s, nodes }: { s: Side; nodes: Record<string, MapNode> }) {
  const { t: tr } = useT()
  const t = s.tunnel
  const probe = t.quality_probe
  return (
    <div className="space-y-1 rounded-md border p-3 text-sm" data-sdwan-side={nodeName(nodes, s.node)}>
      <p className="font-medium">
        {nodeName(nodes, s.node)} · <span className="font-mono">{t.name}</span>
      </p>
      <p className="text-muted-foreground font-mono text-xs">
        {t.source || "—"} → {t.destination || "any"} · {(t.addresses ?? []).join(", ")}
      </p>
      <p>
        {t.state === "up" ? "up" : <span className="text-destructive">{t.state}</span>}
        {probe ? (
          <>
            {" "}
            · {PROBE_LABEL[probe] ?? probe} {qualityState(t)}: latency {figure(t.quality_latency_ms, " ms")}, loss {figure(t.quality_loss_percent, "%")}, jitter{" "}
            {figure(t.quality_jitter_ms, " ms")}
          </>
        ) : (
          " · not measured from this end"
        )}
      </p>
      {t.quality_state === "demoted" && (
        <p className="text-destructive text-xs" data-sdwan-reason>
          {t.quality_reason} — routes learned over it: local-preference {t.quality_local_preference}; announced: prepended {t.quality_prepend}x
        </p>
      )}
      {(s.steering ?? []).length > 0 && (
        <div className="space-y-1 pt-1" data-sdwan-steering-side>
          <p className="text-xs font-medium">
            {tr("Steers over it")}
            {s.steering_unreadable && <span className="text-muted-foreground font-normal"> · {tr("state unknown: {why}", { why: s.steering_unreadable })}</span>}
          </p>
          {s.steering.map((r) => {
            const st = ruleState(r, s.steering_unreadable)
            return (
              <div key={r.name} className="flex flex-wrap items-center gap-x-2 text-xs" data-sdwan-steering-rule={r.name} data-state={r.state}>
                <span className="font-mono">{r.name}</span>
                <span className="text-muted-foreground">{matchText(r)}</span>
                <Badge variant="outline" className={cn(TONE[st.tone])}>
                  {st.label}
                </Badge>
                {r.state_seconds > 0 && <span className="text-muted-foreground">for {formatUptime(r.state_seconds)}</span>}
                {r.packets >= 0 && <span className="text-muted-foreground tabular-nums">{formatNumber(r.packets)} packets</span>}
                {r.reason && (
                  <span className="text-destructive basis-full" data-sdwan-steering-reason>
                    {r.reason}: its traffic follows the routing table
                  </span>
                )}
              </div>
            )
          })}
        </div>
      )}
      {s.bgp.length > 0 ? (
        <p className="text-xs" data-sdwan-bgp>
          BGP:{" "}
          {s.bgp.map((b) => (
            <span key={b.peer} className="mr-2 font-mono">
              {b.peer} {b.state}
              {b.dynamic ? " (listen range)" : ""}
            </span>
          ))}
        </p>
      ) : (
        <p className="text-muted-foreground text-xs">no BGP session over it</p>
      )}
    </div>
  )
}

function EdgeDetails({ e, nodes }: { e: MapEdge; nodes: Record<string, MapNode> }) {
  const { t: tr } = useT()
  const t = e.a.tunnel
  return (
    <Card data-sdwan-details={e.id}>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          {nodeName(nodes, e.a.node)} ↔ {nodeName(nodes, farId(e))}
          <Badge variant="outline">{MODE_LABEL[t.mode] ?? t.mode}</Badge>
          {inClear(e) ? (
            <Badge variant="destructive">
              <LockOpenIcon /> {tr("NOT ENCRYPTED")}
            </Badge>
          ) : (
            <Badge variant="outline">
              <LockIcon /> {tr("encrypted")}
            </Badge>
          )}
          <Badge style={{ background: STATUS_COLOR[e.status] }} className="text-white">
            {tr(STATUS_LABEL[e.status])}
          </Badge>
        </CardTitle>
        <CardDescription>
          {e.b ? tr("Both ends are registered routers, joined by their {how}.", { how: e.joined_by }) : tr("The far end is not a router registered here: only this end is known.")}
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3 md:grid-cols-2">
        <SideCard s={e.a} nodes={nodes} />
        {e.b && <SideCard s={e.b} nodes={nodes} />}
      </CardContent>
    </Card>
  )
}

function NodeDetails({ n, edges }: { n: MapNode; edges: MapEdge[] }) {
  const { t } = useT()
  return (
    <Card data-sdwan-node-details={n.name}>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          {n.name}
          <Badge variant="outline">{n.role}</Badge>
        </CardTitle>
        <CardDescription>
          {n.kind === "external"
            ? n.tunnels === 1
              ? t("A far end no registered router answers for: 1 tunnel reaches it.")
              : t("A far end no registered router answers for: {n} tunnels reach it.", { n: n.tunnels })
            : `${n.hostname || "—"} · Prisma ${n.release || "—"} · ${edges.length === 1 ? t("1 path") : t("{n} paths", { n: edges.length })}`}
        </CardDescription>
      </CardHeader>
      {n.kind === "router" && (
        <CardContent>
          <Link href={`/routers/${n.id}/tunnels`} className="text-sm underline" data-sdwan-tunnels-link>
            {t("Open its tunnels")}
          </Link>
        </CardContent>
      )}
    </Card>
  )
}

function PathsTable({ edges, nodes, onSelect }: { edges: MapEdge[]; nodes: Record<string, MapNode>; onSelect: (id: string) => void }) {
  const { t } = useT()
  if (!edges.length) return null
  return (
    <Card data-sdwan-paths>
      <CardHeader>
        <CardTitle>{t("Paths")}</CardTitle>
      </CardHeader>
      <CardContent className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-muted-foreground text-left text-xs">
            <tr>
              <th className="py-1 pr-3 font-normal">{t("From")}</th>
              <th className="py-1 pr-3 font-normal">{t("To")}</th>
              <th className="py-1 pr-3 font-normal">{t("Tunnel")}</th>
              <th className="py-1 pr-3 font-normal">{t("State")}</th>
              <th className="py-1 pr-3 font-normal">{t("Measured")}</th>
              <th className="py-1 pr-3 font-normal">BGP</th>
              <th className="py-1 font-normal">{t("Steering")}</th>
            </tr>
          </thead>
          <tbody>
            {edges.map((e) => (
              <tr key={e.id} className="hover:bg-muted/50 cursor-pointer border-t" data-sdwan-path={e.id} onClick={() => onSelect(e.id)}>
                <td className="py-1 pr-3">{nodeName(nodes, e.a.node)}</td>
                <td className="py-1 pr-3">{nodeName(nodes, farId(e))}</td>
                <td className="py-1 pr-3 font-mono">
                  {e.a.tunnel.name}
                  {e.b ? ` ↔ ${e.b.tunnel.name}` : ""} <span className="text-muted-foreground font-sans">{MODE_LABEL[e.a.tunnel.mode] ?? e.a.tunnel.mode}</span>
                  {inClear(e) && <LockOpenIcon className="ml-1 inline size-3 text-amber-600" />}
                </td>
                <td className="py-1 pr-3">
                  <span className="flex items-center gap-1" data-status={e.status}>
                    <span className="inline-block size-2 rounded-full" style={{ background: STATUS_COLOR[e.status] }} />
                    {t(STATUS_LABEL[e.status])}
                  </span>
                </td>
                <td className="py-1 pr-3 tabular-nums">{edgeLabel(e)}</td>
                <td className="py-1 pr-3 text-xs">{[...e.a.bgp, ...(e.b?.bgp ?? [])].map((b) => `${b.peer} ${b.state}`).join(", ") || "—"}</td>
                <td className="py-1 text-xs" data-sdwan-path-steering>
                  {steered(e).length
                    ? steered(e).map(({ side, rule }) => (
                        <span key={`${side.node}/${rule.name}`} className={cn("mr-2 font-mono", rule.state === "fallen back" && "text-destructive")} data-state={rule.state}>
                          {rule.name}
                          {rule.state === "fallen back" ? ` ${t("(fallen back)")}` : ""}
                        </span>
                      ))
                    : "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </CardContent>
    </Card>
  )
}
