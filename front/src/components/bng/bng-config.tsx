"use client"

import { useState } from "react"
import { PencilIcon, PlusIcon, Trash2Icon } from "lucide-react"

import { SwitchField, TextField } from "@/components/routing/fields"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import type { ConfigChange } from "@/hooks/use-config-changes"
import {
  AUTH_METHODS,
  clientErrors,
  clientRows,
  clientsObject,
  pppoeErrors,
  pppoeFields,
  pppoeForm,
  pppoeObject,
  pppoeSummary,
  profileChanges,
  profileErrors,
  profileRows,
  profilesObject,
  radiusErrors,
  radiusFields,
  radiusForm,
  radiusObject,
  ROLES,
  secretChanges,
  serverChanges,
  serverErrors,
  serverRows,
  serversObject,
  userErrors,
  userRows,
  usersObject,
  type PppoeForm,
  type ProfileRow,
  type RadiusForm,
  type SecretRow,
  type ServerRow,
} from "@/lib/bng-config"
import { formatPlan } from "@/lib/bng"
import { typedSet, type TypedAaa, type TypedPppoe, type TypedRadius } from "@/lib/typed-config"
import { useT } from "@/components/i18n-provider"

/** What a commit of the `pppoe` block does to the subscribers (docs/bng.md 0.6). */
export const PPPOE_REDIAL = "Committing restarts the PPPoE control plane: every session redials."

type Stage = (c: ConfigChange) => void
/** A staged change by its key: a list edited again starts from what was staged. */
type Staged = (key: string) => ConfigChange | undefined

const stagedPppoe = (c?: ConfigChange) => {
  const t = c?.typed?.[0]
  return t && "set" in t && "pppoe" in t.set ? t.set.pppoe : undefined
}
const stagedRadius = (c?: ConfigChange) => {
  const t = c?.typed?.[0]
  return t && "set" in t && "aaa" in t.set ? t.set.aaa.radius : undefined
}

function Item({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd className="text-sm">{children}</dd>
    </div>
  )
}

const mono = (v: string | string[]) => <span className="font-mono">{(Array.isArray(v) ? v.join(", ") : v) || "—"}</span>

// --- PPPoE --------------------------------------------------------------------------

export function PppoeCard({ pppoe, editable, onStage, staged }: { pppoe: TypedPppoe; editable: boolean; onStage: Stage; staged: Staged }) {
  const { t } = useT()
  const [editing, setEditing] = useState<"settings" | "users" | null>(null)
  const p = pppoe
  function remove() {
    onStage({
      path: ["pppoe"],
      lines: [],
      typed: [{ remove: { area: "pppoe" } }],
      summary: ["no pppoe"],
      label: "remove the PPPoE block",
      key: "pppoe remove",
      warning: "Every PPPoE session ends and the control plane stops.",
    })
  }
  return (
    <Card data-pppoe-config>
      <CardHeader>
        <CardTitle>PPPoE</CardTitle>
        <CardDescription>The access interfaces, addresses and plans the sessions get. {PPPOE_REDIAL}</CardDescription>
        {editable && (
          <CardAction className="flex gap-2">
            <Button variant="outline" size="sm" onClick={() => setEditing("settings")}>
              {p.configured ? <PencilIcon /> : <PlusIcon />} {p.configured ? "Edit" : "Set up PPPoE"}
            </Button>
            {p.configured && (
              <Button variant="ghost" size="sm" aria-label={t("Remove PPPoE")} onClick={remove}>
                <Trash2Icon />
              </Button>
            )}
          </CardAction>
        )}
      </CardHeader>
      <CardContent className="space-y-4">
        {!p.configured ? (
          <p className="text-muted-foreground text-sm">{t("PPPoE is not configured: the control plane does not run.")}</p>
        ) : (
          <>
            <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
              <Item label={t("Access interfaces")}>{mono(p.interfaces)}</Item>
              <Item label={t("Gateway")}>{mono(p.gateway)}</Item>
              <Item label={t("Address pools")}>{p.address_pools.length ? mono(p.address_pools) : "from RADIUS only"}</Item>
              <Item label="DNS">{mono(p.dns_servers)}</Item>
              <Item label={t("Authentication")}>{p.authentication.join(", ") || "pap, chap, mschap-v2"}</Item>
              <Item label={t("Session limit")}>{p.session_limit || "no limit"}</Item>
              <Item label={t("MTU / TCP MSS")}>
                {p.mtu || "1492"} / {p.tcp_mss || "no clamp"}
              </Item>
              <Item label={t("AC name")}>{p.ac_name || "the box's name"}</Item>
              <Item label={t("Default plan")}>{formatPlan(p.rate_limit_default_down_kbit, p.rate_limit_default_up_kbit)}</Item>
              <Item label={t("Enforced by")}>
                download {p.rate_limit_download || "shaper (default)"}, upload {p.rate_limit_upload || "policer (default)"}
              </Item>
              <Item label="IPv6">
                {p.ipv6_enable || p.ipv6_prefix_pools.length || p.ipv6_delegated_pools.length || p.ipv6_dns_servers.length ? (
                  <span className="font-mono text-xs" data-pppoe-ipv6>
                    {[
                      ...p.ipv6_prefix_pools.map((x) => `WAN ${x}`),
                      ...p.ipv6_delegated_pools.map((d) => `PD ${d.prefix} as /${d.length}`),
                      ...p.ipv6_dns_servers.map((d) => `DNS ${d}`),
                    ].join(" · ") || "from RADIUS only"}
                  </span>
                ) : (
                  "off"
                )}
              </Item>
            </dl>
            <section className="space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-medium">{t("Local users")}</h3>
                {editable && (
                  <Button variant="outline" size="sm" onClick={() => setEditing("users")}>
                    <PencilIcon /> Edit local users
                  </Button>
                )}
              </div>
              {p.local_users.length === 0 ? (
                <p className="text-muted-foreground text-sm">{t("None: every subscriber is authenticated by RADIUS.")}</p>
              ) : (
                <ul className="flex flex-wrap gap-2" data-local-users>
                  {p.local_users.map((u) => (
                    <li key={u.name}>
                      <Badge variant="outline" className="font-mono" data-local-user={u.name}>
                        {u.name}
                        {u.password_set && <span className="text-muted-foreground"> {t("· password set")}</span>}
                      </Badge>
                    </li>
                  ))}
                </ul>
              )}
            </section>
          </>
        )}
      </CardContent>
      <PppoeDialog open={editing === "settings"} pppoe={p} staged={stagedPppoe(staged("pppoe settings"))} onClose={() => setEditing(null)} onStage={onStage} />
      <SecretListDialog
        open={editing === "users"}
        title={t("Local users")}
        description={t("For a lab without RADIUS. A password is never shown: leave it empty to keep the one set.")}
        keyLabel="Name"
        secretLabel="password"
        before={userRows(p.local_users)}
        start={stagedPppoe(staged("pppoe users"))?.local_users?.map((u) => ({ key: u.name, secret: u.password ?? "", held: p.local_users.some((x) => x.name === u.name && x.password_set) }))}
        errors={userErrors}
        onClose={() => setEditing(null)}
        onSave={(rows, said) =>
          onStage({
            path: ["pppoe"],
            lines: [],
            typed: [typedSet({ pppoe: { local_users: usersObject(rows) } }, ["local_users"])],
            summary: said,
            label: "PPPoE local users",
            key: "pppoe users",
            warning: PPPOE_REDIAL,
          })
        }
      />
    </Card>
  )
}

/** "" (no statement) is the box's default; a Select has no empty value. */
const DEFAULT = "default"

function Enforcer({ label, value, onChange, fallback }: { label: string; value: string; onChange: (v: string) => void; fallback: string }) {
  const { t } = useT()
  return (
    <div className="grid gap-1">
      <Label className="text-xs">{label}</Label>
      <Select value={value || DEFAULT} onValueChange={(v) => onChange(v === DEFAULT ? "" : v)}>
        <SelectTrigger className="h-8 w-full" aria-label={label}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={DEFAULT}>default ({fallback})</SelectItem>
          <SelectItem value="shaper">{t("shaper: what is past the plan waits")}</SelectItem>
          <SelectItem value="policer">{t("policer: what is past the plan is dropped")}</SelectItem>
        </SelectContent>
      </Select>
    </div>
  )
}

function PppoeDialog({ open, pppoe, staged, onClose, onStage }: { open: boolean; pppoe: TypedPppoe; staged?: Partial<TypedPppoe>; onClose: () => void; onStage: Stage }) {
  const { t } = useT()
  const before = pppoeForm(pppoe)
  const [f, setF] = useState<PppoeForm>(before)
  const [shown, setShown] = useState(false)
  if (open !== shown) {
    setShown(open)
    if (open) setF(staged ? pppoeForm({ ...pppoe, ...staged }) : before)
  }
  const e = pppoeErrors(f)
  const fields = pppoeFields(before, f)
  const isNew = !pppoe.configured
  const set = (patch: Partial<PppoeForm>) => setF({ ...f, ...patch })
  const text = (k: keyof PppoeForm, label: string, placeholder?: string, hint?: string) => (
    <TextField label={label} value={String(f[k])} onChange={(v) => set({ [k]: v })} error={e[k] ?? null} placeholder={placeholder} hint={hint} />
  )
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] overflow-y-auto sm:max-w-3xl" data-pppoe-dialog>
        <DialogHeader>
          <DialogTitle>{isNew ? "Set up PPPoE" : "PPPoE settings"}</DialogTitle>
          <DialogDescription>Lists take commas or spaces. An empty field is no statement: the box&apos;s default.</DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {text("interfaces", "Access interfaces", "lan0, lan0.20", "a card, or a sub-interface with one VLAN tag")}
          {text("gateway", "Gateway", "100.64.0.1", "the box's address on every session")}
          {text("address_pools", "Address pools", "100.64.0.0/22", "for subscribers RADIUS gives no address; a CGNAT pool must cover each")}
          {text("dns_servers", "DNS servers", "192.0.2.53", "up to 2")}
          {text("session_limit", "Session limit", "no limit")}
          {text("ac_name", "AC name", "the box's name")}
          {text("mtu", "MTU", "1492")}
          {text("tcp_mss", "TCP MSS clamp", "no clamp")}
          {text("rate_down", "Default download (kbit/s)", "no limit", "for a session RADIUS gives no rate")}
          {text("rate_up", "Default upload (kbit/s)", "no limit")}
          <Enforcer label={t("Download enforced by")} value={f.rate_limit_download} fallback="shaper" onChange={(v) => set({ rate_limit_download: v })} />
          <Enforcer label={t("Upload enforced by")} value={f.rate_limit_upload} fallback="policer" onChange={(v) => set({ rate_limit_upload: v })} />
        </div>
        <div className="space-y-1">
          <Label className="text-xs">{t("Authentication offered (none ticked: all three)")}</Label>
          <div className="flex flex-wrap gap-6">
            {AUTH_METHODS.map((m) => (
              <SwitchField
                key={m}
                label={m}
                checked={f.authentication.includes(m)}
                onChange={(on) => set({ authentication: on ? [...f.authentication, m] : f.authentication.filter((x) => x !== m) })}
              />
            ))}
          </div>
        </div>
        <fieldset className="space-y-3 rounded-md border p-3">
          <legend className="px-1 text-sm font-medium">IPv6</legend>
          <SwitchField label={t("IPv6CP with prefixes from RADIUS only")} checked={f.ipv6_enable} onChange={(ipv6_enable) => set({ ipv6_enable })} />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {text("ipv6_prefix_pools", "WAN prefix pools", "2001:db8:100::/40", "each session's /64 by RA, /16 to /64")}
            {text("ipv6_delegated_pools", "Delegated pools", "2001:db8:200::/40 /56", "a pool and the length each session is delegated")}
            {text("ipv6_dns_servers", "IPv6 DNS servers", "2001:db8::53", "up to 2")}
          </div>
        </fieldset>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t("Cancel")}
          </Button>
          <Button
            disabled={Object.keys(e).length > 0 || fields.length === 0}
            onClick={() => {
              onStage({
                path: ["pppoe"],
                lines: [],
                typed: [typedSet({ pppoe: pppoeObject(f) }, fields)],
                summary: pppoeSummary(fields, f),
                label: isNew ? "set up PPPoE" : "PPPoE settings",
                key: "pppoe settings",
                warning: PPPOE_REDIAL,
              })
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

// --- RADIUS -------------------------------------------------------------------------

type RadiusDialog = "settings" | "servers" | "clients" | "profiles" | null

export function RadiusCard({ aaa, editable, onStage, staged }: { aaa: TypedAaa; editable: boolean; onStage: Stage; staged: Staged }) {
  const { t } = useT()
  const [editing, setEditing] = useState<RadiusDialog>(null)
  const r: TypedRadius = aaa.radius ?? {
    servers: [],
    mode: "",
    timeout_seconds: null,
    retries: null,
    dead_time_seconds: null,
    nas_identifier: "",
    interim_interval_seconds: null,
    dynamic_authorization_listen: "",
    dynamic_authorization_port: 0,
    dynamic_authorization_clients: [],
    rate_profiles: [],
  }
  const stage = (radius: Partial<TypedRadius>, fields: string[], summary: string[], label: string, key: string) =>
    onStage({ path: ["aaa", "radius"], lines: [], typed: [typedSet({ aaa: { radius } }, fields)], summary, label, key })
  const edit = (what: Exclude<RadiusDialog, null>, label: string) =>
    editable && (
      <Button variant="outline" size="sm" onClick={() => setEditing(what)}>
        <PencilIcon /> {label}
      </Button>
    )
  const timer = (v: number | null, unit: string, fallback: string) => (v === null ? `${fallback} (default)` : `${v}${unit}`)
  return (
    <Card data-radius-config>
      <CardHeader>
        <CardTitle>RADIUS</CardTitle>
        <CardDescription>{t("Authentication, accounting and Disconnect/CoA. A change is a reload: no session drops.")}</CardDescription>
        {editable && aaa.configured && (
          <CardAction>
            <Button
              variant="ghost"
              size="sm"
              aria-label={t("Remove RADIUS")}
              onClick={() =>
                onStage({
                  path: ["aaa"],
                  lines: [],
                  typed: [{ remove: { area: "aaa" } }],
                  summary: ["no aaa"],
                  label: "remove the aaa block",
                  key: "aaa remove",
                  warning: "New sessions are authenticated only by the local users.",
                })
              }
            >
              <Trash2Icon />
            </Button>
          </CardAction>
        )}
      </CardHeader>
      <CardContent className="space-y-5">
        {!aaa.configured && <p className="text-muted-foreground text-sm">{t("RADIUS is not configured. Adding a server sets it up.")}</p>}
        <section className="space-y-2">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-medium">{t("Servers")}</h3>
            {edit("servers", "Edit servers")}
          </div>
          {r.servers.length === 0 ? (
            <p className="text-muted-foreground text-sm">{t("No server.")}</p>
          ) : (
            <ul className="space-y-1 text-sm" data-radius-servers>
              {r.servers.map((s) => (
                <li key={s.address} data-radius-server={s.address} className="flex flex-wrap items-center gap-2">
                  <Badge variant="secondary">{s.priority}</Badge>
                  <span className="font-mono">{s.address}</span>
                  <span className="text-muted-foreground">
                    {s.role || "both"}, ports {s.auth_port || 1812}/{s.acct_port || 1813}
                    {s.secret_set && " · secret set"}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
        <section className="space-y-2">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-medium">{t("Settings")}</h3>
            {edit("settings", "Edit settings")}
          </div>
          <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-2 lg:grid-cols-3" data-radius-settings>
            <Item label={t("Mode")}>{r.mode || "failover (default)"}</Item>
            <Item label={t("Timeout / retries")}>
              {timer(r.timeout_seconds, " s", "3 s")} / {timer(r.retries, "", "1")}
            </Item>
            <Item label={t("Dead time")}>{timer(r.dead_time_seconds, " s", "30 s")}</Item>
            <Item label={t("Interim updates")}>{r.interim_interval_seconds === 0 ? "none" : timer(r.interim_interval_seconds, " s", "300 s")}</Item>
            <Item label={t("NAS identifier")}>{mono(r.nas_identifier || "prisma-routing")}</Item>
            <Item label={t("Disconnect/CoA listener")}>
              {r.dynamic_authorization_listen ? mono(`${r.dynamic_authorization_listen}:${r.dynamic_authorization_port || 3799}`) : "none"}
            </Item>
          </dl>
        </section>
        <section className="space-y-2">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-medium">{t("Disconnect/CoA clients")}</h3>
            {edit("clients", "Edit clients")}
          </div>
          <p className="text-sm" data-radius-clients>
            {r.dynamic_authorization_clients.length ? mono(r.dynamic_authorization_clients.map((c) => c.address)) : <span className="text-muted-foreground">{t("None.")}</span>}
          </p>
        </section>
        <section className="space-y-2">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-medium">{t("Rate profiles")}</h3>
            {edit("profiles", "Edit profiles")}
          </div>
          {r.rate_profiles.length === 0 ? (
            <p className="text-muted-foreground text-sm">{t("None.")}</p>
          ) : (
            <ul className="space-y-1 text-sm" data-rate-profiles>
              {r.rate_profiles.map((p) => (
                <li key={p.name} data-rate-profile={p.name}>
                  <span className="font-mono">{p.name}</span> <span className="text-muted-foreground">{formatPlan(p.down_kbit, p.up_kbit)}</span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </CardContent>
      <RadiusSettingsDialog
        open={editing === "settings"}
        radius={r}
        staged={stagedRadius(staged("aaa settings"))}
        onClose={() => setEditing(null)}
        onSave={(o, fields, said) => stage(o, fields, said, "RADIUS settings", "aaa settings")}
      />
      <ServersDialog
        open={editing === "servers"}
        before={serverRows(r.servers)}
        start={(() => {
          const s = stagedRadius(staged("aaa servers"))?.servers
          return s && serverRows(s).map((row, i) => ({ ...row, secret: s[i].secret ?? "", held: r.servers.some((x) => x.address === row.key && x.secret_set) }))
        })()}
        onClose={() => setEditing(null)}
        onSave={(rows, said) => stage({ servers: serversObject(rows) }, ["radius.servers"], said, "RADIUS servers", "aaa servers")}
      />
      <SecretListDialog
        open={editing === "clients"}
        title={t("Disconnect/CoA clients")}
        description={t("Who may send Disconnect and CoA, by address. A secret is never shown: leave it empty to keep the one set.")}
        keyLabel="Address"
        secretLabel="secret"
        before={clientRows(r.dynamic_authorization_clients)}
        start={stagedRadius(staged("aaa clients"))?.dynamic_authorization_clients?.map((c) => ({
          key: c.address,
          secret: c.secret ?? "",
          held: r.dynamic_authorization_clients.some((x) => x.address === c.address && x.secret_set),
        }))}
        errors={clientErrors}
        onClose={() => setEditing(null)}
        onSave={(rows, said) => stage({ dynamic_authorization_clients: clientsObject(rows) }, ["radius.dynamic_authorization_clients"], said, "Disconnect/CoA clients", "aaa clients")}
      />
      <ProfilesDialog
        open={editing === "profiles"}
        before={profileRows(r.rate_profiles)}
        start={stagedRadius(staged("aaa profiles"))?.rate_profiles && profileRows(stagedRadius(staged("aaa profiles"))!.rate_profiles!)}
        onClose={() => setEditing(null)}
        onSave={(rows, said) => stage({ rate_profiles: profilesObject(rows) }, ["radius.rate_profiles"], said, "RADIUS rate profiles", "aaa profiles")}
      />
    </Card>
  )
}

function RadiusSettingsDialog({
  open,
  radius,
  staged,
  onClose,
  onSave,
}: {
  open: boolean
  radius: TypedRadius
  staged?: Partial<TypedRadius>
  onClose: () => void
  onSave: (o: Partial<TypedRadius>, fields: string[], said: string[]) => void
}) {
  const { t } = useT()
  const before = radiusForm(radius)
  const [f, setF] = useState<RadiusForm>(before)
  const [shown, setShown] = useState(false)
  if (open !== shown) {
    setShown(open)
    if (open) setF(staged ? radiusForm({ ...radius, ...staged }) : before)
  }
  const e = radiusErrors(f)
  const fields = radiusFields(before, f)
  const set = (patch: Partial<RadiusForm>) => setF({ ...f, ...patch })
  const text = (k: keyof RadiusForm, label: string, placeholder: string, hint?: string) => (
    <TextField label={label} value={f[k]} onChange={(v) => set({ [k]: v })} error={e[k] ?? null} placeholder={placeholder} hint={hint} />
  )
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-2xl" data-radius-dialog>
        <DialogHeader>
          <DialogTitle>{t("RADIUS settings")}</DialogTitle>
          <DialogDescription>{t("An empty field is no statement: the default applies. 0 retries and 0 s interim (no updates) are values.")}</DialogDescription>
        </DialogHeader>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="grid gap-1">
            <Label className="text-xs">{t("Mode")}</Label>
            <Select value={f.mode || DEFAULT} onValueChange={(v) => set({ mode: v === DEFAULT ? "" : v })}>
              <SelectTrigger className="h-8 w-full" aria-label={t("Mode")}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={DEFAULT}>{t("default (failover)")}</SelectItem>
                <SelectItem value="failover">{t("failover: by priority")}</SelectItem>
                <SelectItem value="round-robin">round-robin</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {text("nas_identifier", "NAS identifier", "prisma-routing")}
          {text("timeout", "Timeout (s)", "3", "1 to 60")}
          {text("retries", "Retries", "1", "0 to 10")}
          {text("dead_time", "Dead time (s)", "30", "1 to 3600")}
          {text("interim", "Interim interval (s)", "300", "0: no interim updates")}
          {text("listen", "Disconnect/CoA listener", "none", "an address the box holds; it needs a client")}
          {text("port", "Listener port", "3799")}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t("Cancel")}
          </Button>
          <Button
            disabled={Object.keys(e).length > 0 || fields.length === 0}
            onClick={() => {
              const o = radiusObject(f)
              onSave(
                o,
                fields,
                fields.map((k) => {
                  const v = k === "radius.dynamic_authorization" ? (o.dynamic_authorization_listen ? `${o.dynamic_authorization_listen}:${o.dynamic_authorization_port || 3799}` : "") : o[k.slice(7) as keyof TypedRadius]
                  return `${k} ${v === null || v === "" ? "(default)" : String(v)}`
                }),
              )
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

/** Rows edited whole: the list sent is the list the block ends with. */
function useRows<T>(open: boolean, before: T[], start?: T[]) {
  const [rows, setRows] = useState<T[]>(before)
  const [shown, setShown] = useState(false)
  if (open !== shown) {
    setShown(open)
    if (open) setRows(start ?? before)
  }
  return [rows, setRows] as const
}

function RowsFooter({ onClose, onAdd, addLabel, disabled, onSave }: { onClose: () => void; onAdd: () => void; addLabel: string; disabled: boolean; onSave: () => void }) {
  const { t } = useT()
  return (
    <DialogFooter className="sm:justify-between">
      <Button variant="outline" size="sm" onClick={onAdd}>
        <PlusIcon /> {addLabel}
      </Button>
      <div className="flex gap-2">
        <Button variant="outline" onClick={onClose}>
          {t("Cancel")}
        </Button>
        <Button disabled={disabled} onClick={onSave}>
          {t("Add to the changes")}
        </Button>
      </div>
    </DialogFooter>
  )
}

const RowError = ({ why }: { why: string | null }) => (why ? <p className="text-destructive text-xs">{why}</p> : null)

function secretPlaceholder(r: SecretRow) {
  return r.held ? "set (leave empty to keep)" : "required"
}

function SecretListDialog({
  open,
  title,
  description,
  keyLabel,
  secretLabel,
  before,
  start,
  errors,
  onClose,
  onSave,
}: {
  open: boolean
  title: string
  description: string
  keyLabel: string
  secretLabel: string
  before: SecretRow[]
  start?: SecretRow[]
  errors: (rows: SecretRow[]) => (string | null)[]
  onClose: () => void
  onSave: (rows: SecretRow[], said: string[]) => void
}) {
  const { t } = useT()
  const [rows, setRows] = useRows(open, before, start)
  const why = errors(rows)
  const said = secretChanges(before, rows, secretLabel)
  const put = (i: number, patch: Partial<SecretRow>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)))
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-2xl" data-secret-list={title}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          {rows.length === 0 && <p className="text-muted-foreground text-sm">{t("None.")}</p>}
          {rows.map((r, i) => (
            <div key={i} className="space-y-1" data-row={r.key}>
              <div className="flex gap-2">
                <Input aria-label={keyLabel} className="h-8 font-mono" value={r.key} disabled={r.held} placeholder={keyLabel} onChange={(e) => put(i, { key: e.target.value })} />
                <Input
                  aria-label={`${r.key || "new"} ${secretLabel}`}
                  className="h-8 font-mono"
                  type="password"
                  autoComplete="new-password"
                  value={r.secret}
                  placeholder={secretPlaceholder(r)}
                  onChange={(e) => put(i, { secret: e.target.value })}
                />
                <Button size="icon" variant="ghost" className="size-8 shrink-0" aria-label={`Remove ${r.key || "row"}`} onClick={() => setRows(rows.filter((_, j) => j !== i))}>
                  <Trash2Icon />
                </Button>
              </div>
              <RowError why={why[i]} />
            </div>
          ))}
        </div>
        <RowsFooter
          onClose={onClose}
          onAdd={() => setRows([...rows, { key: "", secret: "", held: false }])}
          addLabel={`Add ${keyLabel === "Name" ? "a user" : "a client"}`}
          disabled={why.some(Boolean) || said.length === 0}
          onSave={() => {
            onSave(rows, said)
            onClose()
          }}
        />
      </DialogContent>
    </Dialog>
  )
}

function ServersDialog({ open, before, start, onClose, onSave }: { open: boolean; before: ServerRow[]; start?: ServerRow[]; onClose: () => void; onSave: (rows: ServerRow[], said: string[]) => void }) {
  const { t } = useT()
  const [rows, setRows] = useRows(open, before, start)
  const why = serverErrors(rows)
  const said = serverChanges(before, rows)
  const put = (i: number, patch: Partial<ServerRow>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)))
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-3xl" data-radius-servers-dialog>
        <DialogHeader>
          <DialogTitle>{t("RADIUS servers")}</DialogTitle>
          <DialogDescription>
            {t("Up to 8, the lowest priority tried first in failover. An empty port is 1812/1813, an empty priority the next one. A secret is never shown: leave it empty to keep the one set.")}
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          {rows.length === 0 && <p className="text-muted-foreground text-sm">{t("None.")}</p>}
          {rows.map((r, i) => (
            <div key={i} className="space-y-1" data-row={r.key}>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-[1fr_1fr_5rem_5rem_6rem_4rem_auto]">
                <Input aria-label={t("Address")} className="h-8 font-mono" value={r.key} disabled={r.held} placeholder="192.0.2.10" onChange={(e) => put(i, { key: e.target.value })} />
                <Input
                  aria-label={`${r.key || "new"} secret`}
                  className="h-8 font-mono"
                  type="password"
                  autoComplete="new-password"
                  value={r.secret}
                  placeholder={secretPlaceholder(r)}
                  onChange={(e) => put(i, { secret: e.target.value })}
                />
                <Input aria-label={t("Authentication port")} className="h-8 font-mono" value={r.auth_port} placeholder="1812" onChange={(e) => put(i, { auth_port: e.target.value })} />
                <Input aria-label={t("Accounting port")} className="h-8 font-mono" value={r.acct_port} placeholder="1813" onChange={(e) => put(i, { acct_port: e.target.value })} />
                <Select value={r.role} onValueChange={(role) => put(i, { role })}>
                  <SelectTrigger className="h-8 w-full" aria-label={t("Role")}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {ROLES.map((x) => (
                      <SelectItem key={x} value={x}>
                        {x}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <Input aria-label={t("Priority")} className="h-8 font-mono" value={r.priority} placeholder="next" onChange={(e) => put(i, { priority: e.target.value })} />
                <Button size="icon" variant="ghost" className="size-8" aria-label={`Remove ${r.key || "row"}`} onClick={() => setRows(rows.filter((_, j) => j !== i))}>
                  <Trash2Icon />
                </Button>
              </div>
              <RowError why={why[i]} />
            </div>
          ))}
        </div>
        <RowsFooter
          onClose={onClose}
          onAdd={() => setRows([...rows, { key: "", secret: "", held: false, auth_port: "", acct_port: "", role: "both", priority: "" }])}
          addLabel="Add a server"
          disabled={rows.length >= 9 || why.some(Boolean) || said.length === 0}
          onSave={() => {
            onSave(rows, said)
            onClose()
          }}
        />
      </DialogContent>
    </Dialog>
  )
}

function ProfilesDialog({ open, before, start, onClose, onSave }: { open: boolean; before: ProfileRow[]; start?: ProfileRow[]; onClose: () => void; onSave: (rows: ProfileRow[], said: string[]) => void }) {
  const { t } = useT()
  const [rows, setRows] = useRows(open, before, start)
  const why = profileErrors(rows)
  const said = profileChanges(before, rows)
  const put = (i: number, patch: Partial<ProfileRow>) => setRows(rows.map((r, j) => (j === i ? { ...r, ...patch } : r)))
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-2xl" data-rate-profiles-dialog>
        <DialogHeader>
          <DialogTitle>{t("Rate profiles")}</DialogTitle>
          <DialogDescription>{t("A policy name RADIUS may send instead of the rates, and the rates it stands for, in kbit/s (0: no limit that way).")}</DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          {rows.length === 0 && <p className="text-muted-foreground text-sm">{t("None.")}</p>}
          {rows.map((r, i) => (
            <div key={i} className="space-y-1" data-row={r.name}>
              <div className="flex gap-2">
                <Input aria-label={t("Name")} className="h-8 font-mono" value={r.name} placeholder="PLAN-300M" onChange={(e) => put(i, { name: e.target.value })} />
                <Input aria-label={t("Download (kbit/s)")} className="h-8 font-mono" value={r.down} placeholder={t("down kbit/s")} onChange={(e) => put(i, { down: e.target.value })} />
                <Input aria-label={t("Upload (kbit/s)")} className="h-8 font-mono" value={r.up} placeholder={t("up kbit/s")} onChange={(e) => put(i, { up: e.target.value })} />
                <Button size="icon" variant="ghost" className="size-8 shrink-0" aria-label={`Remove ${r.name || "row"}`} onClick={() => setRows(rows.filter((_, j) => j !== i))}>
                  <Trash2Icon />
                </Button>
              </div>
              <RowError why={why[i]} />
            </div>
          ))}
        </div>
        <RowsFooter
          onClose={onClose}
          onAdd={() => setRows([...rows, { name: "", down: "", up: "" }])}
          addLabel="Add a profile"
          disabled={why.some(Boolean) || said.length === 0}
          onSave={() => {
            onSave(rows, said)
            onClose()
          }}
        />
      </DialogContent>
    </Dialog>
  )
}
