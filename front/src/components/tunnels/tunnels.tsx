"use client"

import { useState } from "react"
import { CopyIcon, LockIcon, LockOpenIcon, PencilIcon, PlusIcon, Trash2Icon, TriangleAlertIcon } from "lucide-react"
import { toast } from "sonner"

import { SwitchField, TextField } from "@/components/routing/fields"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import type { ConfigChange } from "@/hooks/use-config-changes"
import { formatBytes, formatNumber } from "@/lib/format"
import {
  demotionText,
  figure,
  HOLD_DEFAULT,
  HYSTERESIS_DEFAULT,
  NEVER_DEMOTED,
  PROBE_HINT,
  PROBE_LABEL,
  probeDestination,
  qualityState,
  thresholdsText,
  type Probe,
  type QualityState,
} from "@/lib/quality"
import {
  DEFAULT_ESP,
  DEFAULT_IKE,
  formatAge,
  formatSpan,
  generatePsk,
  isPlaceholder,
  isProtected,
  MODE_LABEL,
  MODES,
  nextTunnelName,
  NOT_ENCRYPTED,
  sourceCandidates,
  tunnelChange,
  tunnelErrors,
  tunnelForm,
  WG_PORT,
  type KeyAction,
  type Mode,
  type PkiItem,
  type SourceCandidate,
  type TunnelForm,
  type TunnelState,
  type TypedTunnel,
} from "@/lib/tunnel-config"
import type { TypedInterface } from "@/lib/typed-config"
import { useT } from "@/components/i18n-provider"

type Stage = (c: ConfigChange) => void

function Item({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd className="text-sm">{children}</dd>
    </div>
  )
}

const mono = (v: string) => <span className="font-mono">{v || "—"}</span>

/** Encrypted or not, as the box's screens say it: a GRE or IPIP tunnel carries its traffic in clear. */
export function Encryption({ encrypted }: { encrypted: boolean }) {
  const { t } = useT()
  return encrypted ? (
    <Badge variant="outline" data-encrypted>
      <LockIcon /> encrypted
    </Badge>
  ) : (
    <Badge variant="destructive" data-not-encrypted title={t("What the tunnel carries crosses the underlay in clear")}>
      <LockOpenIcon /> {NOT_ENCRYPTED}
    </Badge>
  )
}

function PeerState({ state }: { state: string }) {
  const variant = state === "established" ? "default" : state === "dead" ? "destructive" : "secondary"
  return (
    <Badge variant={variant} data-peer-state={state}>
      {state || "unknown"}
    </Badge>
  )
}

function copy(text: string, what = "Public key") {
  void navigator.clipboard?.writeText(text).then(
    () => toast.success(`${what} copied`),
    () => toast.error("Could not copy: select the key and copy it"),
  )
}

/** One tunnel: what is configured, and what the dataplane has (none while not committed or refused). */
function TunnelCard({
  t,
  iface,
  live,
  editable,
  onEdit,
  onRemove,
}: {
  t: TypedTunnel
  iface?: TypedInterface
  live?: TunnelState
  editable: boolean
  onEdit: () => void
  onRemove: () => void
}) {
  const { t: tr } = useT()
  const wg = t.mode === "wireguard"
  const ipsec = isProtected({ mode: t.mode, protection: t.protection === "ipsec" })
  return (
    <Card data-tunnel={t.name}>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          <span className="font-mono">{t.name}</span>
          <Badge variant="outline">
            {MODE_LABEL[t.mode] ?? (t.mode || "no mode")}
            {t.mode === "gre" && t.protection === "ipsec" ? " over IPsec" : ""}
          </Badge>
          <Encryption encrypted={t.encrypted} />
          {live ? (
            <Badge variant={live.state === "up" ? "default" : "secondary"} data-tunnel-state={live.state}>
              {live.state}
            </Badge>
          ) : (
            <Badge variant="secondary" data-tunnel-state="absent" title={tr("The dataplane does not have it: not committed, or refused")}>
              {tr("not in the dataplane")}
            </Badge>
          )}
        </CardTitle>
        <CardDescription>{iface?.description || " "}</CardDescription>
        {editable && (
          <CardAction className="flex gap-2">
            <Button variant="outline" size="sm" onClick={onEdit}>
              <PencilIcon /> Edit
            </Button>
            <Button variant="ghost" size="sm" aria-label={`Remove ${t.name}`} onClick={onRemove}>
              <Trash2Icon />
            </Button>
          </CardAction>
        )}
      </CardHeader>
      <CardContent className="space-y-4">
        <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
          <Item label={tr("Source → destination")}>
            <span className="font-mono">
              {t.source_interface ? (
                <span data-source-interface={t.source_interface}>
                  {t.source_interface}
                  {live?.source && !isPlaceholder(live.source) && ` (${live.source})`}
                </span>
              ) : (
                t.source || "—"
              )}{" "}
              → {t.destination || (wg ? "learned from the peer" : t.mode === "ipsec" ? "any peer that authenticates" : "—")}
            </span>
            {t.source_interface && live && isPlaceholder(live.source) && (
              <span className="block text-xs text-amber-600 dark:text-amber-400" data-waiting>
                waiting for an address on {t.source_interface}
              </span>
            )}
          </Item>
          <Item label={tr("Underlay table")}>{t.underlay_vrf ? `vrf ${t.underlay_vrf}` : "default"}</Item>
          <Item label={tr("Addresses")}>{mono([...(iface?.ipv4 ?? []), ...(iface?.ipv6 ?? [])].join(", "))}</Item>
          <Item label={tr("Overlay table")}>{iface?.vrf ? `vrf ${iface.vrf}` : "default"}</Item>
          <Item label={tr("MTU / overhead")}>{live ? `${live.mtu} / ${live.overhead_bytes} bytes` : "—"}</Item>
          <Item label={tr("TCP MSS clamp")}>{iface?.tcp_mss ? `${iface.tcp_mss} (IPv6 ${iface.tcp_mss - 20})` : "none"}</Item>
          <Item label={tr("Linux")}>{mono(live?.linux_name ?? "")}</Item>
        </dl>
        {wg && (
          <section className="space-y-3 rounded-md border p-3" data-wireguard>
            <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
              <Item label={tr("This box's public key")}>
                {t.public_key ? (
                  <span className="flex items-center gap-1">
                    <span className="font-mono text-xs break-all" data-public-key>
                      {t.public_key}
                    </span>
                    <Button variant="ghost" size="icon" className="size-6" aria-label={tr("Copy the public key")} onClick={() => copy(t.public_key)}>
                      <CopyIcon />
                    </Button>
                  </span>
                ) : (
                  "no private key"
                )}
              </Item>
              <Item label={tr("Listen port")}>{t.listen_port || WG_PORT}</Item>
              <Item label={tr("Keys")}>
                private {t.private_key_set ? "set" : "not set"}, preshared {t.preshared_key_set ? "set" : "none"}
              </Item>
              <Item label={tr("Keepalive")}>{t.keepalive ? `${t.keepalive} s` : "none"}</Item>
              <Item label={tr("Peer's public key")}>
                <span className="font-mono text-xs break-all">{t.peer_public_key || "—"}</span>
              </Item>
              <Item label={tr("Peer allowed from")}>{mono(t.allowed_prefixes.join(", ") || "any address")}</Item>
              {live && (
                <>
                  <Item label={tr("Peer")}>
                    <span className="flex flex-wrap items-center gap-2">
                      <PeerState state={live.peer_state} />
                      <span className="font-mono text-xs" data-peer-endpoint>
                        {live.peer_endpoint || "no endpoint yet"}
                      </span>
                    </span>
                  </Item>
                  <Item label={tr("Last handshake / packet")}>
                    <span data-handshake>
                      {formatAge(live.handshake_age_seconds)} / {formatAge(live.last_received_seconds)}
                    </span>
                  </Item>
                  <Item label={tr("Received")}>
                    {formatBytes(live.rx_bytes)} · {formatNumber(live.rx_packets)} packets
                  </Item>
                  <Item label={tr("Sent")}>
                    {formatBytes(live.tx_bytes)} · {formatNumber(live.tx_packets)} packets
                  </Item>
                </>
              )}
            </dl>
          </section>
        )}
        {ipsec && <IpsecDetails t={t} live={live} />}
        {(t.quality_probe || live?.quality_probe) && <QualityDetails t={t} live={live} />}
      </CardContent>
    </Card>
  )
}

function QualityBadge({ s }: { s: QualityState }) {
  const st = qualityState(s)
  const variant = st === "good" ? "default" : st === "demoted" ? "destructive" : "secondary"
  return (
    <Badge variant={variant} data-quality-state={st}>
      {st === "demoted" ? "DEMOTED" : st}
    </Badge>
  )
}

/** A measured path (#105): how it is probed, its thresholds, the prober's figures and, demoted, why and what it did. */
function QualityDetails({ t, live }: { t: TypedTunnel; live?: TunnelState }) {
  const { t: tr } = useT()
  const probe = live?.quality_probe || t.quality_probe || ""
  const stamp = probe === "stamp"
  const st = live?.quality_probe ? qualityState(live) : null
  const demotion = live ? demotionText(live) : null
  return (
    <section className="space-y-3 rounded-md border p-3" data-quality={t.name}>
      <h3 className="flex items-center gap-2 text-sm font-medium">
        {tr("Path quality")} {live?.quality_probe ? <QualityBadge s={live} /> : <Badge variant="secondary">{tr("not measured yet")}</Badge>}
        {live?.quality_since_seconds !== undefined && live.quality_since_seconds >= 0 && st !== "unreadable" && (
          <span className="text-muted-foreground text-xs font-normal">for {formatSpan(live.quality_since_seconds)}</span>
        )}
      </h3>
      <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
        <Item label={tr("Probe")}>
          <span data-quality-probe={probe}>
            {PROBE_LABEL[probe] ?? probe} to <span className="font-mono">{live?.quality_destination || t.quality_destination || "the far end"}</span>
          </span>
          <span className="text-muted-foreground block text-xs">{PROBE_HINT[probe]}</span>
        </Item>
        <Item label={tr("Thresholds")}>{thresholdsText(t)}</Item>
        {st === "unreadable" ? (
          <Item label={tr("Measured")}>
            <span className="text-amber-600 dark:text-amber-400" data-quality-unreadable>
              the prober cannot be read{live?.quality_unreadable ? `: ${live.quality_unreadable}` : ""}
            </span>
          </Item>
        ) : (
          live?.quality_probe && (
            <>
              <Item label={tr("Measured, last 5 s")}>
                <span data-quality-figures>
                  loss {figure(live.quality_loss_percent, "%")}, latency {figure(live.quality_latency_ms, " ms")}, jitter {figure(live.quality_jitter_ms, " ms")}
                </span>
                <span className="text-muted-foreground block text-xs">{live.quality_probes ?? 0} probes</span>
              </Item>
              <Item label={tr("Each way")}>
                {stamp ? (
                  <span data-quality-each-way>
                    out: loss {figure(live.quality_out_loss_percent, "%")}, jitter {figure(live.quality_out_jitter_ms, " ms")}; back: loss{" "}
                    {figure(live.quality_back_loss_percent, "%")}, jitter {figure(live.quality_back_jitter_ms, " ms")}
                  </span>
                ) : (
                  <span className="text-muted-foreground" data-quality-each-way="none">
                    {tr("no one-way figure: ICMP gives the round trip only")}
                  </span>
                )}
              </Item>
            </>
          )
        )}
      </dl>
      {demotion && live && (
        <div className="space-y-1 rounded-md border border-red-500/40 p-2 text-sm" data-quality-demoted>
          <p>
            Demoted: <span data-quality-reason>{live.quality_reason || "past a threshold"}</span>
          </p>
          <p className="text-muted-foreground text-xs" data-quality-routes>
            Routes learned over it: {demotion.learned}. Announced over it: {demotion.announced}. The traffic takes a better path; with every path bad it stays on the
            best of them.
          </p>
        </div>
      )}
    </section>
  )
}

/** Every measured path at a glance, as `show quality` lists them (#105). */
function QualityTable({ live }: { live: TunnelState[] }) {
  const { t } = useT()
  const paths = live.filter((l) => l.quality_probe)
  if (!paths.length) return null
  return (
    <Card data-quality-table>
      <CardHeader>
        <CardTitle>{t("Path quality")}</CardTitle>
        <CardDescription>Each measured tunnel over the last 5 s of probes; a demoted path still carries traffic when nothing better is up.</CardDescription>
      </CardHeader>
      <CardContent className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead className="text-muted-foreground text-left text-xs">
            <tr>
              <th className="py-1 pr-3 font-normal">{t("Tunnel")}</th>
              <th className="py-1 pr-3 font-normal">{t("By")}</th>
              <th className="py-1 pr-3 text-right font-normal">{t("Loss")}</th>
              <th className="py-1 pr-3 text-right font-normal">{t("Latency")}</th>
              <th className="py-1 pr-3 text-right font-normal">{t("Jitter")}</th>
              <th className="py-1 font-normal">{t("State")}</th>
            </tr>
          </thead>
          <tbody>
            {paths.map((l) => (
              <tr key={l.name} className="border-t" data-quality-row={l.name}>
                <td className="py-1 pr-3 font-mono">{l.name}</td>
                <td className="py-1 pr-3">{PROBE_LABEL[l.quality_probe ?? ""] ?? l.quality_probe}</td>
                <td className="py-1 pr-3 text-right tabular-nums">{figure(l.quality_loss_percent, "%")}</td>
                <td className="py-1 pr-3 text-right tabular-nums">{figure(l.quality_latency_ms, " ms")}</td>
                <td className="py-1 pr-3 text-right tabular-nums">{figure(l.quality_jitter_ms, " ms")}</td>
                <td className="py-1">
                  <QualityBadge s={l} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </CardContent>
    </Card>
  )
}

function IkeState({ state }: { state: string }) {
  const variant = state === "ESTABLISHED" ? "default" : state ? "secondary" : "outline"
  return (
    <Badge variant={variant} data-ike-state={state || "none"}>
      {state || "no IKE SA"}
    </Badge>
  )
}

/** An IPsec tunnel: how it authenticates and what it offers, and what IKE has agreed now. */
function IpsecDetails({ t, live }: { t: TypedTunnel; live?: TunnelState }) {
  const { t: tr } = useT()
  const list = (v: string[] | undefined, dflt: string[]) => (v?.length ? v.join(", ") : `default: ${dflt.join(", ")}`)
  const children = live?.child_sas ?? []
  return (
    <section className="space-y-3 rounded-md border p-3" data-ipsec>
      <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
        <Item label={tr("Authentication")}>
          {t.ike_certificate ? (
            <span>
              certificate <span className="font-mono">{t.ike_certificate}</span>{tr(", CA")} <span className="font-mono">{t.ike_ca || "—"}</span>
            </span>
          ) : t.ike_preshared_key_set ? (
            "preshared key, set"
          ) : (
            "none set"
          )}
        </Item>
        <Item label={tr("Local / remote id")}>
          <span className="font-mono text-xs">
            {t.ike_local_id || "the source address"} / {t.ike_remote_id || "any"}
          </span>
        </Item>
        <Item label={tr("Lifetimes / DPD")}>
          IKE {t.ike_lifetime || 14400} s, CHILD {t.sa_lifetime || 3600} s, dpd {t.dpd === 0 ? "off" : `${t.dpd && t.dpd > 0 ? t.dpd : 10} s`}
        </Item>
        <Item label={tr("Selectors")}>
          {t.ike_local_selectors?.length || t.ike_remote_selectors?.length
            ? `${t.ike_local_selectors?.join(", ") || "any"} ⇄ ${t.ike_remote_selectors?.join(", ") || "any"}`
            : "everything: the routing decides"}
        </Item>
        <Item label={tr("IKE proposals")}>
          <span className="font-mono text-xs break-all">{list(t.ike_proposals, DEFAULT_IKE.slice(0, 1).concat(`${DEFAULT_IKE.length - 1} more`))}</span>
        </Item>
        <Item label={tr("ESP proposals")}>
          <span className="font-mono text-xs break-all">{list(t.esp_proposals, DEFAULT_ESP)}</span>
        </Item>
      </dl>
      {live &&
        (live.ike_unreadable ? (
          <p className="text-muted-foreground text-sm" data-ike-unreadable>
            The IKE daemon could not be read: {live.ike_unreadable}
          </p>
        ) : (
          <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
            <Item label={tr("IKE SA")}>
              <span className="flex flex-wrap items-center gap-2">
                <IkeState state={live.ike_state ?? ""} />
                {(live.ike_established_seconds ?? -1) >= 0 && <span className="text-xs">{formatSpan(live.ike_established_seconds ?? -1)} old</span>}
              </span>
            </Item>
            <Item label={tr("Peer now")}>
              <span className="font-mono text-xs" data-ike-peer>
                {live.ike_peer || (t.destination ? "—" : "waiting for a peer")}
              </span>
              {live.ike_peer_behind_nat && (
                <Badge variant="secondary" className="ml-2" data-behind-nat>
                  {tr("behind NAT")}
                </Badge>
              )}
            </Item>
            <Item label={tr("IKE suite")}>
              <span className="font-mono text-xs break-all">{live.ike_suite || "—"}</span>
            </Item>
            <Item label={tr("Last failure")}>
              <span className="text-xs" data-last-failure>
                {live.last_failure ? `${live.last_failure_at}: ${live.last_failure}` : "none recorded"}
              </span>
            </Item>
          </dl>
        ))}
      {children.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead className="text-muted-foreground text-left">
              <tr>
                <th className="pr-3 font-normal">{tr("CHILD SA (in / out)")}</th>
                <th className="pr-3 font-normal">{tr("State")}</th>
                <th className="pr-3 font-normal">{tr("Age / rekey in")}</th>
                <th className="pr-3 font-normal">{tr("Suite")}</th>
                <th className="pr-3 font-normal">{tr("In")}</th>
                <th className="font-normal">{tr("Out")}</th>
              </tr>
            </thead>
            <tbody>
              {children.map((c) => (
                <tr key={c.spi_in} data-child-sa={c.spi_in}>
                  <td className="pr-3 font-mono">
                    {c.spi_in} / {c.spi_out}
                  </td>
                  <td className="pr-3">{c.state}</td>
                  <td className="pr-3">
                    {formatSpan(c.age_seconds)} / {formatSpan(c.rekey_in_seconds)}
                  </td>
                  <td className="pr-3 font-mono">{c.suite}</td>
                  <td className="pr-3">
                    {formatBytes(c.bytes_in)} · {formatNumber(c.packets_in)} packets
                  </td>
                  <td>
                    {formatBytes(c.bytes_out)} · {formatNumber(c.packets_out)} packets
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  )
}

/**
 * The tunnels configured on the box, with what the dataplane has of each (`ListTunnels`), and
 * the dialogs that stage a tunnel's lines.
 */
export function TunnelsSection({
  tunnels,
  interfaces,
  live,
  editable,
  onStage,
  ipsec = false,
  store,
  follow = false,
  quality = false,
}: {
  tunnels: TypedTunnel[]
  interfaces: TypedInterface[]
  live: TunnelState[]
  editable: boolean
  onStage: Stage
  /** The box has IPsec (0.156.12). */
  ipsec?: boolean
  /** The box's certificate store, when it has one. */
  store?: PkiItem[]
  /** A source may follow an interface's address (0.156.14, #104). */
  follow?: boolean
  /** The path's quality is measured (0.156.16, #105). */
  quality?: boolean
}) {
  const { t: tr } = useT()
  const [editing, setEditing] = useState<{ name: string; isNew: boolean } | null>(null)
  const iface = (n: string) => interfaces.find((i) => i.name === n)
  const translates = live.some((l) => l.cgnat_translates)
  const names = tunnels.map((t) => t.name)
  const current = editing && tunnels.find((t) => t.name === editing.name)
  function remove(t: TypedTunnel) {
    onStage({
      path: [`interface ${t.name}`],
      lines: [],
      typed: [{ remove: { area: "interfaces", name: t.name } }],
      summary: [`no interface ${t.name}`],
      label: `remove ${t.name}`,
      key: `tunnel ${t.name}`,
      warning: t.mode === "wireguard" ? "The peer loses the tunnel; its key goes with it." : t.encrypted ? "The peer loses the tunnel and its IKE SA." : undefined,
    })
  }
  return (
    <>
      {translates && (
        <Card data-cgnat-translates className="border-amber-500/50">
          <CardContent className="flex gap-2 text-sm">
            <TriangleAlertIcon className="mt-0.5 size-4 shrink-0 text-amber-600" />
            <span>
              This router has a CGNAT pool: a subscriber&apos;s traffic into a tunnel is translated, unless the pool has <code>{tr("bypass destination")}</code> for the far
              side.
            </span>
          </CardContent>
        </Card>
      )}
      <Card>
        <CardHeader>
          <CardTitle>{tr("Tunnels")}</CardTitle>
          <CardDescription>
            GRE and IPIP carry their traffic in clear; WireGuard{ipsec ? " and IPsec encrypt" : " encrypts"} it. Each tunnel is an interface, tun0 to tun1023.
          </CardDescription>
          {editable && (
            <CardAction>
              <Button variant="outline" size="sm" onClick={() => setEditing({ name: nextTunnelName(names), isNew: true })} data-add-tunnel>
                <PlusIcon /> Add tunnel
              </Button>
            </CardAction>
          )}
        </CardHeader>
        {tunnels.length === 0 && (
          <CardContent>
            <p className="text-muted-foreground text-sm">{tr("No tunnel is configured.")}</p>
          </CardContent>
        )}
      </Card>
      <QualityTable live={live} />
      {tunnels.map((t) => (
        <TunnelCard
          key={t.name}
          t={t}
          iface={iface(t.name)}
          live={live.find((l) => l.name === t.name)}
          editable={editable}
          onEdit={() => setEditing({ name: t.name, isNew: false })}
          onRemove={() => remove(t)}
        />
      ))}
      <TunnelDialog
        open={!!editing}
        isNew={!!editing?.isNew}
        before={editing ? (editing.isNew ? null : tunnelForm(editing.name, current ?? undefined, iface(editing.name))) : null}
        name={editing?.name ?? ""}
        others={tunnels}
        onClose={() => setEditing(null)}
        onStage={onStage}
        ipsec={ipsec}
        store={store}
        candidates={follow ? sourceCandidates(interfaces) : undefined}
        quality={quality}
      />
    </>
  )
}

function KeyField({
  label,
  action,
  text,
  held,
  optional,
  error,
  onChange,
}: {
  label: string
  action: KeyAction
  text: string
  held: boolean
  optional?: boolean
  error?: string
  onChange: (action: KeyAction, text: string) => void
}) {
  const { t } = useT()
  const actions: [KeyAction, string][] = [
    ...(held ? [["keep", "keep the one set"] as [KeyAction, string]] : optional ? [["keep", "none"] as [KeyAction, string]] : []),
    ["generate", "generate on the router"],
    ["type", "type one"],
    ...(optional && held ? [["remove", "remove it"] as [KeyAction, string]] : []),
  ]
  return (
    <div className="grid gap-1">
      <Label className="text-xs">{label}</Label>
      <Select value={action} onValueChange={(v) => onChange(v as KeyAction, text)}>
        <SelectTrigger className="h-8 w-full" aria-label={label}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {actions.map(([v, l]) => (
            <SelectItem key={v} value={v}>
              {l}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {action === "type" && (
        <TextField label={`${label}, base64`} type="password" value={text} onChange={(v) => onChange(action, v)} error={error ?? null} hint={t("never shown again")} />
      )}
      {action !== "type" && error && <span className="text-destructive text-xs">{error}</span>}
    </div>
  )
}

function TunnelDialog({
  open,
  isNew,
  name,
  before,
  others,
  onClose,
  onStage,
  ipsec,
  store,
  candidates,
  quality,
}: {
  open: boolean
  isNew: boolean
  name: string
  before: TunnelForm | null
  others: TypedTunnel[]
  onClose: () => void
  onStage: Stage
  ipsec: boolean
  store?: PkiItem[]
  /** The interfaces a source may follow; absent on a box before 0.156.14. */
  candidates?: SourceCandidate[]
  /** The box measures a path's quality (0.156.16). */
  quality: boolean
}) {
  const { t } = useT()
  const [f, setF] = useState<TunnelForm>(before ?? tunnelForm(name))
  const [shown, setShown] = useState(false)
  if (open !== shown) {
    setShown(open)
    if (open) setF(before ?? { ...tunnelForm(name), mode: "gre" })
  }
  const e = tunnelErrors(f, others, isNew, store, candidates)
  const following = !!f.sourceInterface
  const wg = f.mode === "wireguard"
  const protectedNow = isProtected(f)
  const modes = MODES.filter((m) => m !== "ipsec" || ipsec || f.mode === "ipsec")
  const set = (patch: Partial<TunnelForm>) => setF({ ...f, ...patch })
  const text = (k: keyof TunnelForm, label: string, placeholder?: string, hint?: string) => (
    <TextField label={label} value={String(f[k])} onChange={(v) => set({ [k]: v })} error={e[k] ?? null} placeholder={placeholder} hint={hint} />
  )
  const change = tunnelChange(before, f)
  const problem = Object.entries(e)[0]
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl" data-tunnel-dialog>
        <DialogHeader>
          <DialogTitle>{isNew ? "Add a tunnel" : `Tunnel ${name}`}</DialogTitle>
          <DialogDescription>An empty field is no statement: the box&apos;s default. Lists take commas or spaces.</DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {isNew ? text("name", "Name", "tun0", "tun0 to tun1023") : <TextField label={t("Name")} value={f.name} onChange={() => {}} disabled />}
          <div className="grid gap-1">
            <Label className="text-xs">{t("Mode")}</Label>
            <Select value={f.mode || "gre"} onValueChange={(v) => set({ mode: v as Mode })}>
              <SelectTrigger className="h-8 w-full" aria-label={t("Mode")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {modes.map((m) => (
                  <SelectItem key={m} value={m}>
                    {MODE_LABEL[m]}
                    {m === "wireguard" || m === "ipsec" ? ": encrypted" : ": not encrypted"}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {candidates || f.sourceInterface ? (
            <div className="grid gap-1" data-source-kind>
              <Label className="text-xs">{t("Source")}</Label>
              <div className="flex gap-2">
                <Select
                  value={following ? "interface" : "address"}
                  onValueChange={(v) => set(v === "interface" ? { source: "", sourceInterface: (candidates?.find((c) => c.addressed) ?? candidates?.[0])?.name ?? "" } : { source: "", sourceInterface: "" })}
                >
                  <SelectTrigger className="h-8 w-40 shrink-0" aria-label={t("Address or interface")}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="address">{t("an address")}</SelectItem>
                    <SelectItem value="interface">an interface&apos;s address</SelectItem>
                  </SelectContent>
                </Select>
                {following ? (
                  <Select value={f.sourceInterface} onValueChange={(v) => set({ sourceInterface: v })}>
                    <SelectTrigger className="h-8 w-full font-mono" aria-label={t("Interface followed")}>
                      <SelectValue placeholder={t("an interface")} />
                    </SelectTrigger>
                    <SelectContent>
                      {(candidates ?? []).map((c) => (
                        <SelectItem key={c.name} value={c.name} className="font-mono">
                          {c.name}
                          {!c.addressed && " (no address)"}
                        </SelectItem>
                      ))}
                      {f.sourceInterface && !candidates?.some((c) => c.name === f.sourceInterface) && <SelectItem value={f.sourceInterface}>{f.sourceInterface}</SelectItem>}
                    </SelectContent>
                  </Select>
                ) : (
                  <Input className="h-8 font-mono" aria-label={t("Source")} value={f.source} placeholder="203.0.113.10" onChange={(ev) => set({ source: ev.target.value })} />
                )}
              </div>
              {e.source || e.sourceInterface ? (
                <span className="text-destructive text-xs">{e.source ?? e.sourceInterface}</span>
              ) : (
                <span className="text-muted-foreground text-xs">
                  {following
                    ? f.mode === "gre" || f.mode === "ipip"
                      ? "follows its address, a lease's too; the far end is told nothing when it changes"
                      : "follows its address, a lease's too: the tunnel is made again from the new one"
                    : "an address this box holds in the underlay table"}
                </span>
              )}
            </div>
          ) : (
            text("source", "Source", "203.0.113.10", "an address this box holds in the underlay table")
          )}
          {text(
            "destination",
            wg ? "Peer endpoint" : "Destination",
            "198.51.100.9",
            wg ? "empty: learned from the peer's handshake (a peer behind NAT)" : f.mode === "ipsec" ? "empty: any peer that authenticates (a hub)" : undefined,
          )}
          {!wg && !protectedNow && text("underlayVrf", "Underlay table (vrf id)", "default", "where the outer packets are routed")}
          {text("description", "Description")}
          {text("addresses", "Addresses", wg ? "172.16.0.1/31" : "172.16.0.1/30", wg ? "a /30, /31, /126 or /127" : undefined)}
          {text("vrf", "Overlay table (vrf id)", "default")}
          {text("mtu", "MTU", "the router's", "the tunnel's L3 MTU")}
          {text("tcpMss", "TCP MSS clamp", "none", "536 to 9000; IPv6 handshakes get 20 less")}
        </div>
        {wg && (
          <section className="space-y-3 rounded-md border p-3">
            <h3 className="text-sm font-medium">{t("WireGuard")}</h3>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <KeyField
                label={t("Private key")}
                action={f.privateKey}
                text={f.privateText}
                held={f.privateHeld}
                error={e.privateKey}
                onChange={(privateKey, privateText) => set({ privateKey, privateText })}
              />
              {text("peerKey", "Peer's public key", "base64, 44 characters")}
              {text("listenPort", "Listen port", String(WG_PORT))}
              {text("peerPort", "Peer's port", String(WG_PORT))}
              {text("allowed", "Peer allowed from", "any address", "the prefixes the peer may send from")}
              {text("keepalive", "Keepalive (s)", "none", "behind NAT it holds the mapping open")}
              <KeyField
                label={t("Preshared key")}
                action={f.preshared}
                text={f.presharedText}
                held={f.presharedHeld}
                optional
                error={e.preshared}
                onChange={(preshared, presharedText) => set({ preshared, presharedText })}
              />
            </div>
            <p className="text-muted-foreground text-xs">A key is never shown: the router keeps it. Give the peer this router&apos;s public key, shown once the key is set.</p>
          </section>
        )}
        {f.mode === "gre" && (ipsec || f.protection) && (
          <SwitchField label={t("Protect with IPsec (GRE over IPsec)")} checked={f.protection} onChange={(protection) => set({ protection })} />
        )}
        {protectedNow && <IpsecFields f={f} e={e} set={set} store={store} />}
        {(quality || !!before?.qProbe) && <QualityFormFields f={f} e={e} set={set} />}
        <SwitchField label={t("Shut down")} checked={f.shutdown} onChange={(shutdown) => set({ shutdown })} />
        <DialogFooter className="items-center">
          {problem && (
            <span className="text-destructive mr-auto text-xs" data-tunnel-problem>
              {problem[0]}: {problem[1]}
            </span>
          )}
          <Button variant="outline" onClick={onClose}>
            {t("Cancel")}
          </Button>
          <Button
            disabled={!!problem || change.lines.length === 0}
            onClick={() => {
              onStage(change)
              onClose()
            }}
          >
            {t("Add to the changes")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

/** The preshared key: kept, made here and shown once so the peer can be given it, or typed. */
function PskField({ f, error, set }: { f: TunnelForm; error?: string; set: (p: Partial<TunnelForm>) => void }) {
  const { t } = useT()
  const actions: [KeyAction, string][] = [...(f.pskHeld ? [["keep", "keep the one set"] as [KeyAction, string]] : []), ["generate", "generate here"], ["type", "type one"]]
  return (
    <div className="grid gap-1 sm:col-span-2" data-psk>
      <Label className="text-xs">{t("Preshared key")}</Label>
      <Select value={f.psk} onValueChange={(v) => set({ psk: v as KeyAction, pskText: v === "generate" ? generatePsk() : "" })}>
        <SelectTrigger className="h-8 w-full" aria-label={t("Preshared key")}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {actions.map(([v, l]) => (
            <SelectItem key={v} value={v}>
              {l}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {f.psk === "generate" && f.pskText && (
        <div className="bg-muted flex items-center gap-2 rounded-md p-2">
          <span className="font-mono text-xs break-all" data-generated-psk>
            {f.pskText}
          </span>
          <Button variant="ghost" size="icon" className="size-6 shrink-0" aria-label={t("Copy the preshared key")} onClick={() => copy(f.pskText, "Preshared key")}>
            <CopyIcon />
          </Button>
        </div>
      )}
      {f.psk === "generate" && <span className="text-muted-foreground text-xs">{t("The peer needs this same key. It is shown only here: once staged, nobody sees it again.")}</span>}
      {f.psk === "type" && (
        <TextField label={t("Preshared key, typed")} type="password" value={f.pskText} onChange={(pskText) => set({ pskText })} error={error ?? null} hint={t("16 to 128 characters; never shown again")} />
      )}
      {f.psk !== "type" && error && <span className="text-destructive text-xs">{error}</span>}
    </div>
  )
}

function StoreSelect({ label, value, items, error, onChange }: { label: string; value: string; items: PkiItem[]; error?: string; onChange: (v: string) => void }) {
  return (
    <div className="grid gap-1">
      <Label className="text-xs">{label}</Label>
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger className="h-8 w-full" aria-label={label}>
          <SelectValue placeholder={items.length ? "choose" : "none in the store: import one"} />
        </SelectTrigger>
        <SelectContent>
          {[...items.map((i) => i.name), ...(value && !items.some((i) => i.name === value) ? [value] : [])].map((n) => (
            <SelectItem key={n} value={n}>
              {n}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {error && <span className="text-destructive text-xs">{error}</span>}
    </div>
  )
}

/** IPsec's statements: authentication, identities, what is offered, and the selectors. */
function IpsecFields({ f, e, set, store }: { f: TunnelForm; e: Record<string, string>; set: (p: Partial<TunnelForm>) => void; store?: PkiItem[] }) {
  const { t } = useT()
  const text = (k: keyof TunnelForm, label: string, placeholder?: string, hint?: string) => (
    <TextField label={label} value={String(f[k])} onChange={(v) => set({ [k]: v })} error={e[k] ?? null} placeholder={placeholder} hint={hint} />
  )
  return (
    <section className="space-y-3 rounded-md border p-3" data-ipsec-fields>
      <h3 className="text-sm font-medium">{t("IPsec (IKEv2)")}</h3>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="grid gap-1 sm:col-span-2">
          <Label className="text-xs">{t("Authentication")}</Label>
          <Select value={f.auth} onValueChange={(v) => set({ auth: v as TunnelForm["auth"] })}>
            <SelectTrigger className="h-8 w-full" aria-label={t("Authentication")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="psk">{t("a preshared key")}</SelectItem>
              <SelectItem value="certificate">{t("a certificate from the store")}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        {f.auth === "psk" ? (
          <PskField f={f} error={e.psk} set={set} />
        ) : (
          <>
            <StoreSelect label={t("Certificate")} value={f.certificate} items={(store ?? []).filter((i) => i.kind === "certificate")} error={e.certificate} onChange={(certificate) => set({ certificate })} />
            <StoreSelect label="CA" value={f.ca} items={(store ?? []).filter((i) => i.kind === "ca")} error={e.ca} onChange={(ca) => set({ ca })} />
          </>
        )}
        {text("localId", "Local id", "the source address", "what this end presents")}
        {text("remoteId", "Remote id", "any", "what the peer must present; a hub's tunnels each need their own")}
        {text("ikeProposals", "IKE proposals", "default: AES-256-GCM first", "in order of preference, e.g. aes256gcm16-prfsha384-ecp384")}
        {text("espProposals", "ESP proposals", "default: aes256gcm16, aes256-sha256", "a DH group in one turns on PFS")}
        {text("ikeLifetime", "IKE lifetime (s)", "14400", "60 to 86400")}
        {text("saLifetime", "CHILD SA lifetime (s)", "3600", "20 to 86400")}
        {text("dpd", "Dead peer detection (s)", "10", "0 turns it off")}
        {f.mode === "ipsec" && text("localSelectors", "Local selectors", "everything", "only for a policy-based peer")}
        {f.mode === "ipsec" && text("remoteSelectors", "Remote selectors", "everything", "only for a policy-based peer")}
      </div>
    </section>
  )
}

/** The path's quality (#105): how it is probed, the thresholds past which it is demoted, and the timers. */
function QualityFormFields({ f, e, set }: { f: TunnelForm; e: Record<string, string>; set: (p: Partial<TunnelForm>) => void }) {
  const { t } = useT()
  const text = (k: keyof TunnelForm, label: string, placeholder?: string, hint?: string) => (
    <TextField label={label} value={String(f[k])} onChange={(v) => set({ [k]: v })} error={e[k] ?? null} placeholder={placeholder} hint={hint} />
  )
  const addresses = f.addresses.split(/[\s,]+/).filter(Boolean)
  const to = probeDestination(f, addresses)
  const thresholds = [f.qLoss, f.qLatency, f.qJitter].some((v) => v.trim())
  return (
    <section className="space-y-3 rounded-md border p-3" data-quality-fields>
      <h3 className="text-sm font-medium">{t("Path quality")}</h3>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="grid gap-1">
          <Label className="text-xs">{t("Probe")}</Label>
          <Select value={f.qProbe || "none"} onValueChange={(v) => set({ qProbe: (v === "none" ? "" : v) as Probe })}>
            <SelectTrigger className="h-8 w-full" aria-label={t("Probe")}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="none">{t("not measured")}</SelectItem>
              <SelectItem value="stamp">{t("STAMP: a Prisma at the far end")}</SelectItem>
              <SelectItem value="icmp">{t("ICMP: anybody else")}</SelectItem>
            </SelectContent>
          </Select>
          <span className="text-muted-foreground text-xs">{f.qProbe ? PROBE_HINT[f.qProbe] : "removing the probe removes every quality statement"}</span>
        </div>
        {f.qProbe && (
          <>
            {text("qDestination", "Probe destination", to || "the far end", to && !f.qDestination.trim() ? `empty: the far end, ${to}` : "empty: the far end of a /30 or /31")}
            {text("qLoss", "Loss threshold (%)", "none", "1 to 100")}
            {text("qLatency", "Latency threshold (ms)", "none", "the mean round trip, 1 to 60000")}
            {text("qJitter", "Jitter threshold (ms)", "none", "1 to 60000")}
            {text("qHold", "Hold (s)", String(HOLD_DEFAULT), "how long past a threshold, or back under it, before the path moves")}
            {text("qHysteresis", "Hysteresis (%)", String(HYSTERESIS_DEFAULT), "how far under each threshold to come back")}
          </>
        )}
      </div>
      {f.qProbe && !thresholds && (
        <p className="text-muted-foreground text-xs" data-quality-never-demoted>
          With {NEVER_DEMOTED.replace("no threshold: ", "no threshold the path is ")}: useful to look before choosing the numbers.
        </p>
      )}
    </section>
  )
}
