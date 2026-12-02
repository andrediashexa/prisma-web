"use client"

import { useState } from "react"
import { CopyIcon, LockIcon, LockOpenIcon, PencilIcon, PlusIcon, Trash2Icon, TriangleAlertIcon } from "lucide-react"
import { toast } from "sonner"

import { SwitchField, TextField } from "@/components/routing/fields"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import type { ConfigChange } from "@/hooks/use-config-changes"
import { formatBytes, formatNumber } from "@/lib/format"
import {
  formatAge,
  MODE_LABEL,
  MODES,
  nextTunnelName,
  NOT_ENCRYPTED,
  tunnelChange,
  tunnelErrors,
  tunnelForm,
  WG_PORT,
  type KeyAction,
  type Mode,
  type TunnelForm,
  type TunnelState,
  type TypedTunnel,
} from "@/lib/tunnel-config"
import type { TypedInterface } from "@/lib/typed-config"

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
  return encrypted ? (
    <Badge variant="outline" data-encrypted>
      <LockIcon /> encrypted
    </Badge>
  ) : (
    <Badge variant="destructive" data-not-encrypted title="What the tunnel carries crosses the underlay in clear">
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

function copy(text: string) {
  void navigator.clipboard?.writeText(text).then(
    () => toast.success("Public key copied"),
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
  const wg = t.mode === "wireguard"
  return (
    <Card data-tunnel={t.name}>
      <CardHeader>
        <CardTitle className="flex flex-wrap items-center gap-2">
          <span className="font-mono">{t.name}</span>
          <Badge variant="outline">{MODE_LABEL[t.mode] ?? (t.mode || "no mode")}</Badge>
          <Encryption encrypted={t.encrypted} />
          {live ? (
            <Badge variant={live.state === "up" ? "default" : "secondary"} data-tunnel-state={live.state}>
              {live.state}
            </Badge>
          ) : (
            <Badge variant="secondary" data-tunnel-state="absent" title="The dataplane does not have it: not committed, or refused">
              not in the dataplane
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
          <Item label="Source → destination">
            <span className="font-mono">
              {t.source || "—"} → {t.destination || (wg ? "learned from the peer" : "—")}
            </span>
          </Item>
          <Item label="Underlay table">{t.underlay_vrf ? `vrf ${t.underlay_vrf}` : "default"}</Item>
          <Item label="Addresses">{mono([...(iface?.ipv4 ?? []), ...(iface?.ipv6 ?? [])].join(", "))}</Item>
          <Item label="Overlay table">{iface?.vrf ? `vrf ${iface.vrf}` : "default"}</Item>
          <Item label="MTU / overhead">{live ? `${live.mtu} / ${live.overhead_bytes} bytes` : "—"}</Item>
          <Item label="TCP MSS clamp">{iface?.tcp_mss ? `${iface.tcp_mss} (IPv6 ${iface.tcp_mss - 20})` : "none"}</Item>
          <Item label="Linux">{mono(live?.linux_name ?? "")}</Item>
        </dl>
        {wg && (
          <section className="space-y-3 rounded-md border p-3" data-wireguard>
            <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-4">
              <Item label="This box's public key">
                {t.public_key ? (
                  <span className="flex items-center gap-1">
                    <span className="font-mono text-xs break-all" data-public-key>
                      {t.public_key}
                    </span>
                    <Button variant="ghost" size="icon" className="size-6" aria-label="Copy the public key" onClick={() => copy(t.public_key)}>
                      <CopyIcon />
                    </Button>
                  </span>
                ) : (
                  "no private key"
                )}
              </Item>
              <Item label="Listen port">{t.listen_port || WG_PORT}</Item>
              <Item label="Keys">
                private {t.private_key_set ? "set" : "not set"}, preshared {t.preshared_key_set ? "set" : "none"}
              </Item>
              <Item label="Keepalive">{t.keepalive ? `${t.keepalive} s` : "none"}</Item>
              <Item label="Peer's public key">
                <span className="font-mono text-xs break-all">{t.peer_public_key || "—"}</span>
              </Item>
              <Item label="Peer allowed from">{mono(t.allowed_prefixes.join(", ") || "any address")}</Item>
              {live && (
                <>
                  <Item label="Peer">
                    <span className="flex flex-wrap items-center gap-2">
                      <PeerState state={live.peer_state} />
                      <span className="font-mono text-xs" data-peer-endpoint>
                        {live.peer_endpoint || "no endpoint yet"}
                      </span>
                    </span>
                  </Item>
                  <Item label="Last handshake / packet">
                    <span data-handshake>
                      {formatAge(live.handshake_age_seconds)} / {formatAge(live.last_received_seconds)}
                    </span>
                  </Item>
                  <Item label="Received">
                    {formatBytes(live.rx_bytes)} · {formatNumber(live.rx_packets)} packets
                  </Item>
                  <Item label="Sent">
                    {formatBytes(live.tx_bytes)} · {formatNumber(live.tx_packets)} packets
                  </Item>
                </>
              )}
            </dl>
          </section>
        )}
      </CardContent>
    </Card>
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
}: {
  tunnels: TypedTunnel[]
  interfaces: TypedInterface[]
  live: TunnelState[]
  editable: boolean
  onStage: Stage
}) {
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
      warning: t.mode === "wireguard" ? "The peer loses the tunnel; its key goes with it." : undefined,
    })
  }
  return (
    <>
      {translates && (
        <Card data-cgnat-translates className="border-amber-500/50">
          <CardContent className="flex gap-2 text-sm">
            <TriangleAlertIcon className="mt-0.5 size-4 shrink-0 text-amber-600" />
            <span>
              This router has a CGNAT pool: a subscriber&apos;s traffic into a tunnel is translated, unless the pool has <code>bypass destination</code> for the far
              side.
            </span>
          </CardContent>
        </Card>
      )}
      <Card>
        <CardHeader>
          <CardTitle>Tunnels</CardTitle>
          <CardDescription>GRE and IPIP carry their traffic in clear; WireGuard encrypts it. Each tunnel is an interface, tun0 to tun1023.</CardDescription>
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
            <p className="text-muted-foreground text-sm">No tunnel is configured.</p>
          </CardContent>
        )}
      </Card>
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
        <TextField label={`${label}, base64`} type="password" value={text} onChange={(v) => onChange(action, v)} error={error ?? null} hint="never shown again" />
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
}: {
  open: boolean
  isNew: boolean
  name: string
  before: TunnelForm | null
  others: TypedTunnel[]
  onClose: () => void
  onStage: Stage
}) {
  const [f, setF] = useState<TunnelForm>(before ?? tunnelForm(name))
  const [shown, setShown] = useState(false)
  if (open !== shown) {
    setShown(open)
    if (open) setF(before ?? { ...tunnelForm(name), mode: "gre" })
  }
  const e = tunnelErrors(f, others, isNew)
  const wg = f.mode === "wireguard"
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
          {isNew ? text("name", "Name", "tun0", "tun0 to tun1023") : <TextField label="Name" value={f.name} onChange={() => {}} disabled />}
          <div className="grid gap-1">
            <Label className="text-xs">Mode</Label>
            <Select value={f.mode || "gre"} onValueChange={(v) => set({ mode: v as Mode })}>
              <SelectTrigger className="h-8 w-full" aria-label="Mode">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {MODES.map((m) => (
                  <SelectItem key={m} value={m}>
                    {MODE_LABEL[m]}
                    {m === "wireguard" ? ": encrypted" : ": not encrypted"}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          {text("source", "Source", "203.0.113.10", "an address this box holds in the underlay table")}
          {text("destination", wg ? "Peer endpoint" : "Destination", "198.51.100.9", wg ? "empty: learned from the peer's handshake (a peer behind NAT)" : undefined)}
          {!wg && text("underlayVrf", "Underlay table (vrf id)", "default", "where the outer packets are routed")}
          {text("description", "Description")}
          {text("addresses", "Addresses", wg ? "172.16.0.1/31" : "172.16.0.1/30", wg ? "a /30, /31, /126 or /127" : undefined)}
          {text("vrf", "Overlay table (vrf id)", "default")}
          {text("mtu", "MTU", "the router's", "the tunnel's L3 MTU")}
          {text("tcpMss", "TCP MSS clamp", "none", "536 to 9000; IPv6 handshakes get 20 less")}
        </div>
        {wg && (
          <section className="space-y-3 rounded-md border p-3">
            <h3 className="text-sm font-medium">WireGuard</h3>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <KeyField
                label="Private key"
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
                label="Preshared key"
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
        <SwitchField label="Shut down" checked={f.shutdown} onChange={(shutdown) => set({ shutdown })} />
        <DialogFooter className="items-center">
          {problem && (
            <span className="text-destructive mr-auto text-xs" data-tunnel-problem>
              {problem[0]}: {problem[1]}
            </span>
          )}
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={!!problem || change.lines.length === 0}
            onClick={() => {
              onStage(change)
              onClose()
            }}
          >
            Add to the changes
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
