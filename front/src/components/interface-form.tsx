"use client"

import Link from "next/link"
import { useState } from "react"
import { ExternalLinkIcon, PlusIcon, XIcon } from "lucide-react"

import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import {
  addressProblem,
  fieldProblems,
  interfaceChange,
  type InterfaceConfig,
} from "@/lib/interface-config"
import { invalid } from "@/lib/config-model"
import { MTU_MAX, MTU_MIN } from "@/lib/types"
import { DHCP_DEFAULT_DISTANCE, dhcpCapable } from "@/lib/wan"
import { tx } from "@/lib/i18n"
import { cn } from "@/lib/utils"
import { useT } from "@/components/i18n-provider"

/** What the dialog edits: the configuration it started from and the one to show (a re-edit starts from the staged state). */
export interface InterfaceEditing {
  running: InterfaceConfig
  start: InterfaceConfig
  /** A bundle created in this session: it has no Settings page yet. */
  isNew?: boolean
}

/**
 * The form of one port or bundle (#40): the statements set every day, the
 * addresses checked as they are added, the rest of the interface on the
 * Settings page. Saving stages the lines; nothing reaches the router before
 * the review.
 */
export function InterfaceForm({
  routerId,
  editing,
  all,
  onClose,
  onSave,
  typedBox = false,
  mss = false,
  dhcp = false,
  pppoe = false,
  mpls = false,
}: {
  routerId: string
  /** The box answers SetConfig for interfaces (#46): the form sends fields, not lines. */
  typedBox?: boolean
  /** The box has `tcp-mss` on every interface (Prisma 0.156.10, #101). */
  mss?: boolean
  /** The box takes `ipv4 address dhcp` (Prisma 0.156.14, #104). */
  dhcp?: boolean
  /** The box dials by PPPoE on a WAN (Prisma 0.157.5, #109). */
  pppoe?: boolean
  /** The box takes `mpls` on an interface (Prisma 0.161.19, #163). */
  mpls?: boolean
  editing: InterfaceEditing | null
  /** Every interface, for overlaps and bundle members. */
  all: InterfaceConfig[]
  onClose: () => void
  onSave: (running: InterfaceConfig, cur: InterfaceConfig) => void
}) {
  const { t } = useT()
  const [cur, setCur] = useState<InterfaceConfig | null>(null)
  const [typed, setTyped] = useState({ ipv4: "", ipv6: "" })
  const [pref64, setPref64] = useState("")
  const [shownFor, setShownFor] = useState<InterfaceEditing | null>(null)
  if (editing !== shownFor) {
    setShownFor(editing)
    setCur(editing ? structuredClone(editing.start) : null)
    setTyped({ ipv4: "", ipv6: "" })
    setPref64("")
  }
  if (!editing || !cur) return <Dialog open={false} />

  const set = (p: Partial<InterfaceConfig>) => setCur({ ...cur, ...p })
  const problems = fieldProblems(cur)
  const change = interfaceChange(editing.running, cur, typedBox)
  // As the staged list shows them: a password never.
  const lines = [...(change.shown ?? change.lines), ...(change.summary ?? [])]
  const pendingTyped = typed.ipv4.trim() || typed.ipv6.trim() || pref64.trim()
  const blocked = Object.keys(problems).length > 0 || !!pendingTyped
  // Ports that can join this bundle: not a bundle, the loopback or a VLAN, nor in another bundle.
  const memberOptions = all
    .filter((i) => !i.bundle && i.name !== "lo" && !i.name.includes("."))
    .filter((i) => !all.some((b) => b.bundle && b.name !== cur.name && b.members.includes(i.name)))
    .map((i) => i.name)
  for (const m of cur.members) if (!memberOptions.includes(m)) memberOptions.push(m)

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-3xl">
        <DialogHeader>
          <DialogTitle>
            {editing.isNew ? t("New bundle") : t("Edit")} <span className="font-mono">{cur.name}</span>
          </DialogTitle>
          <DialogDescription>
            {cur.bundle ? t("Bundle (bond)") : t("Port")} · {t("the changes go to the list to review, then to the router after the review.")}
          </DialogDescription>
        </DialogHeader>

        <div className="max-h-[62vh] space-y-6 overflow-y-auto pr-1">
          <Section title={tx("General")}>
            <div className={cn("grid grid-cols-1 gap-4", mss || cur.tcpMss ? "sm:grid-cols-[1fr_8rem_8rem_auto]" : "sm:grid-cols-[1fr_10rem_auto]")}>
              <Field>
                <FieldLabel htmlFor="if-description">{t("Description")}</FieldLabel>
                <Input id="if-description" value={cur.description} maxLength={64} onChange={(e) => set({ description: e.target.value })} />
              </Field>
              <Field data-invalid={!!problems.mtu}>
                <FieldLabel htmlFor="if-mtu">MTU</FieldLabel>
                <Input
                  id="if-mtu"
                  inputMode="numeric"
                  value={cur.mtu}
                  placeholder={t("default")}
                  aria-invalid={!!problems.mtu}
                  onChange={(e) => set({ mtu: e.target.value.trim() })}
                />
                {problems.mtu ? <FieldError>{problems.mtu}</FieldError> : <FieldDescription>{MTU_MIN}-{MTU_MAX}</FieldDescription>}
              </Field>
              {(mss || cur.tcpMss) && (
                <Field data-invalid={!!problems.tcpMss}>
                  <FieldLabel htmlFor="if-tcp-mss">{t("TCP MSS clamp")}</FieldLabel>
                  <Input
                    id="if-tcp-mss"
                    inputMode="numeric"
                    value={cur.tcpMss}
                    placeholder={t("none")}
                    aria-invalid={!!problems.tcpMss}
                    onChange={(e) => set({ tcpMss: e.target.value.trim() })}
                  />
                  {problems.tcpMss ? <FieldError>{problems.tcpMss}</FieldError> : <FieldDescription>{t("536-9000; IPv6 20 less")}</FieldDescription>}
                </Field>
              )}
              <Field>
                <FieldLabel htmlFor="if-enabled">{t("Enabled")}</FieldLabel>
                <div className="flex h-9 items-center gap-2">
                  <Switch id="if-enabled" checked={!cur.shutdown} onCheckedChange={(on) => set({ shutdown: !on })} />
                  <span className={cn("text-sm", cur.shutdown && "text-destructive")}>{cur.shutdown ? "shut down" : "up"}</span>
                </div>
              </Field>
            </div>
          </Section>

          <Section title={tx("Addresses")} hint={tx("Dual stack: IPv4 and IPv6 side by side. Each address is checked before it is added.")}>
            {((dhcp && dhcpCapable(cur.name)) || cur.dhcp || cur.dhcpDistance) && (
              <div className="mb-4 grid grid-cols-1 gap-4 sm:grid-cols-[1fr_12rem]" data-dhcp-fields>
                <Field orientation="horizontal" data-invalid={!!problems.dhcp}>
                  <Switch id="if-dhcp" checked={cur.dhcp} onCheckedChange={(v) => set(v ? { dhcp: v, pppoe: false } : { dhcp: v })} aria-label={t("IPv4 by DHCP")} />
                  <div>
                    <FieldLabel htmlFor="if-dhcp">{t("IPv4 by DHCP")}</FieldLabel>
                    {problems.dhcp ? (
                      <FieldError>{problems.dhcp}</FieldError>
                    ) : (
                      <FieldDescription>{t("The address, the default route and the resolvers come from a lease; a tunnel may follow the address.")}</FieldDescription>
                    )}
                  </div>
                </Field>
                <Field data-invalid={!!problems.dhcpDistance}>
                  <FieldLabel htmlFor="if-dhcp-distance">{t("Default route distance")}</FieldLabel>
                  <Input
                    id="if-dhcp-distance"
                    inputMode="numeric"
                    value={cur.dhcpDistance}
                    placeholder={String(DHCP_DEFAULT_DISTANCE)}
                    onChange={(e) => set({ dhcpDistance: e.target.value.trim() })}
                    aria-invalid={!!problems.dhcpDistance}
                  />
                  {problems.dhcpDistance ? (
                    <FieldError>{problems.dhcpDistance}</FieldError>
                  ) : (
                    <FieldDescription>1-255; empty is {DHCP_DEFAULT_DISTANCE}, so any route configured wins.</FieldDescription>
                  )}
                </Field>
              </div>
            )}
            {((pppoe && dhcpCapable(cur.name)) || cur.pppoe) && (
              <div className="mb-4 space-y-4" data-pppoe-fields>
                <Field orientation="horizontal" data-invalid={!!problems.pppoe}>
                  <Switch id="if-pppoe" checked={cur.pppoe} onCheckedChange={(v) => set(v ? { pppoe: v, dhcp: false } : { pppoe: v })} aria-label={t("IPv4 by PPPoE")} />
                  <div>
                    <FieldLabel htmlFor="if-pppoe">{t("IPv4 by PPPoE")}</FieldLabel>
                    {problems.pppoe ? (
                      <FieldError>{problems.pppoe}</FieldError>
                    ) : (
                      <FieldDescription>{t("The router dials a concentrator: the address, the default route and the resolvers come from the session; a tunnel may follow the address.")}</FieldDescription>
                    )}
                  </div>
                </Field>
                {cur.pppoe && (
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <Field data-invalid={!!problems.pppoeUsername}>
                      <FieldLabel htmlFor="if-pppoe-username">{t("Username")}</FieldLabel>
                      <Input
                        id="if-pppoe-username"
                        value={cur.pppoeUsername}
                        autoComplete="off"
                        onChange={(e) => set({ pppoeUsername: e.target.value })}
                        aria-invalid={!!problems.pppoeUsername}
                      />
                      {problems.pppoeUsername && <FieldError>{problems.pppoeUsername}</FieldError>}
                    </Field>
                    <Field data-invalid={!!problems.pppoePassword}>
                      <FieldLabel htmlFor="if-pppoe-password">{t("Password")}</FieldLabel>
                      <Input
                        id="if-pppoe-password"
                        type="password"
                        autoComplete="new-password"
                        value={cur.pppoePassword}
                        placeholder={cur.pppoePasswordSet ? t("unchanged") : ""}
                        onChange={(e) => set({ pppoePassword: e.target.value })}
                        aria-invalid={!!problems.pppoePassword}
                      />
                      {problems.pppoePassword ? (
                        <FieldError>{problems.pppoePassword}</FieldError>
                      ) : (
                        <FieldDescription>
                          {cur.pppoePasswordSet ? t("A password is set. The router never shows it; type one to replace it, leave empty to keep it.") : t("The router never shows it back.")}
                        </FieldDescription>
                      )}
                    </Field>
                    <Field data-invalid={!!problems.pppoeServiceName}>
                      <FieldLabel htmlFor="if-pppoe-service">{t("Service name")}</FieldLabel>
                      <Input
                        id="if-pppoe-service"
                        value={cur.pppoeServiceName}
                        placeholder={t("any")}
                        onChange={(e) => set({ pppoeServiceName: e.target.value })}
                        aria-invalid={!!problems.pppoeServiceName}
                      />
                      {problems.pppoeServiceName ? (
                        <FieldError>{problems.pppoeServiceName}</FieldError>
                      ) : (
                        <FieldDescription>{t("Dial only a concentrator offering it.")}</FieldDescription>
                      )}
                    </Field>
                    <Field data-invalid={!!problems.pppoeDistance}>
                      <FieldLabel htmlFor="if-pppoe-distance">{t("Default route distance")}</FieldLabel>
                      <Input
                        id="if-pppoe-distance"
                        inputMode="numeric"
                        value={cur.pppoeDistance}
                        placeholder={String(DHCP_DEFAULT_DISTANCE)}
                        onChange={(e) => set({ pppoeDistance: e.target.value.trim() })}
                        aria-invalid={!!problems.pppoeDistance}
                      />
                      {problems.pppoeDistance ? (
                        <FieldError>{problems.pppoeDistance}</FieldError>
                      ) : (
                        <FieldDescription>1-255; empty is {DHCP_DEFAULT_DISTANCE}, as a lease&apos;s.</FieldDescription>
                      )}
                    </Field>
                  </div>
                )}
              </div>
            )}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              {(["ipv4", "ipv6"] as const).filter((fam) => !(fam === "ipv4" && (cur.dhcp || cur.pppoe) && cur.ipv4.length === 0)).map((fam) => (
                <AddressEditor
                  key={fam}
                  family={fam}
                  list={cur[fam]}
                  typed={typed[fam]}
                  onType={(v) => setTyped({ ...typed, [fam]: v })}
                  problem={(v) => addressProblem(fam, v, cur, all)}
                  onAdd={(v) => {
                    set({ [fam]: [...cur[fam], v] })
                    setTyped({ ...typed, [fam]: "" })
                  }}
                  onRemove={(v) => set({ [fam]: cur[fam].filter((a) => a !== v) })}
                />
              ))}
            </div>
          </Section>

          {cur.bundle && (
            <Section title={tx("Bundle")} hint={tx("The ports that make it up and how LACP runs on them.")}>
              <div className="space-y-2">
                <span className="text-sm font-medium">{t("Members")}</span>
                {memberOptions.length === 0 && <p className="text-muted-foreground text-sm">{t("No free port to add.")}</p>}
                <div className="flex flex-wrap gap-2">
                  {memberOptions.map((m) => {
                    const on = cur.members.includes(m)
                    return (
                      <label key={m} className={cn("flex items-center gap-2 rounded-md border px-2 py-1", on && "border-primary")}>
                        <Switch
                          checked={on}
                          aria-label={t("Member {name}", { name: m })}
                          onCheckedChange={(c) => set({ members: c ? [...cur.members, m] : cur.members.filter((x) => x !== m) })}
                        />
                        <span className="font-mono text-sm">{m}</span>
                      </label>
                    )
                  })}
                </div>
              </div>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <Choice label={tx("LACP mode")} value={cur.lacpMode} options={["active", "passive"]} onChange={(v) => set({ lacpMode: v as InterfaceConfig["lacpMode"] })} />
                <Choice label={tx("LACP rate")} value={cur.lacpRate} options={["fast", "slow"]} onChange={(v) => set({ lacpRate: v as InterfaceConfig["lacpRate"] })} />
                <Choice
                  label={tx("Load balance")}
                  value={cur.loadBalance}
                  options={["l2", "l23", "l34"]}
                  onChange={(v) => set({ loadBalance: v as InterfaceConfig["loadBalance"] })}
                />
              </div>
            </Section>
          )}

          <Section title={tx("Forwarding")}>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <Field data-invalid={!!problems.vrf}>
                <FieldLabel htmlFor="if-vrf">VRF</FieldLabel>
                <Input id="if-vrf" inputMode="numeric" value={cur.vrf} placeholder={t("default")} onChange={(e) => set({ vrf: e.target.value.trim() })} />
                {problems.vrf ? <FieldError>{problems.vrf}</FieldError> : <FieldDescription>{t("Table id; empty is the default VRF.")}</FieldDescription>}
              </Field>
              <Choice
                label={tx("CGNAT side")}
                value={cur.cgnat}
                options={["inside", "outside"]}
                onChange={(v) => set({ cgnat: v as InterfaceConfig["cgnat"] })}
                hint={tx("Inside faces the subscribers.")}
              />
              <Choice
                label="uRPF"
                value={cur.urpf}
                options={["strict", "loose", "off"]}
                onChange={(v) => set({ urpf: v as InterfaceConfig["urpf"] })}
                hint={tx("Unicast reverse-path check.")}
              />
            </div>
            <label className="flex items-center gap-2 text-sm">
              <Switch checked={cur.suppressRa} onCheckedChange={(c) => set({ suppressRa: c })} aria-label={t("Suppress router advertisements")} />
              {t("Suppress IPv6 router advertisements")} (<span className="font-mono">ipv6 nd suppress-ra</span>)
            </label>
            {/* MPLS (Prisma 0.161.19, prismarouting #733): labelled packets let in, in the dataplane and on the Linux pair. */}
            {(mpls || cur.mpls) && (
              <label className="flex items-center gap-2 text-sm" data-mpls>
                <Switch checked={cur.mpls} onCheckedChange={(c) => set({ mpls: c })} aria-label={t("Forward MPLS labels")} />
                {t("Forward MPLS labels")} (<span className="font-mono">mpls</span>)
                <span className="text-muted-foreground text-xs">{t("for LDP or BGP labeled-unicast, set on the Settings page")}</span>
              </label>
            )}
            {/* PREF64 (Prisma 0.150.2, #61): a subscriber's CLAT learns the NAT64 prefix from the advertisements. */}
            {(!cur.suppressRa || cur.pref64.length > 0) && (
              <div className="max-w-md" data-pref64>
                <AddressEditor
                  family="ipv6"
                  title={tx("NAT64 prefixes (PREF64)")}
                  noun={tx("prefix")}
                  example="64:ff9b::/96"
                  list={cur.pref64}
                  typed={pref64}
                  onType={setPref64}
                  problem={(v) =>
                    invalid({ k: "ipv6_prefix" }, v) ?? (cur.pref64.includes(v) ? t("already in the list") : null)
                  }
                  onAdd={(v) => {
                    set({ pref64: [...cur.pref64, v] })
                    setPref64("")
                  }}
                  onRemove={(v) => set({ pref64: cur.pref64.filter((p) => p !== v) })}
                />
                {problems.pref64 ? (
                  <p className="text-destructive mt-1 text-xs">{problems.pref64}</p>
                ) : (
                  <p className="text-muted-foreground mt-1 text-xs">{t("Carried in the router advertisements; a NAT64 pool must translate each prefix.")}</p>
                )}
              </div>
            )}
          </Section>

          <Section title={tx("Link")}>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
              <Field data-invalid={!!problems.vlan}>
                <FieldLabel htmlFor="if-vlan">VLAN</FieldLabel>
                <Input id="if-vlan" inputMode="numeric" value={cur.vlan} placeholder={t("none")} onChange={(e) => set({ vlan: e.target.value.trim() })} />
                {problems.vlan && <FieldError>{problems.vlan}</FieldError>}
              </Field>
              <Field data-invalid={!!problems.vlanInner}>
                <FieldLabel htmlFor="if-vlan-inner">{t("Inner VLAN")}</FieldLabel>
                <Input id="if-vlan-inner" inputMode="numeric" value={cur.vlanInner} placeholder={t("none")} onChange={(e) => set({ vlanInner: e.target.value.trim() })} />
                {problems.vlanInner && <FieldError>{problems.vlanInner}</FieldError>}
              </Field>
              <Field data-invalid={!!problems.linuxName}>
                <FieldLabel htmlFor="if-linux-name">{t("Linux name")}</FieldLabel>
                <Input id="if-linux-name" value={cur.linuxName} placeholder={t("default")} onChange={(e) => set({ linuxName: e.target.value })} />
                {problems.linuxName && <FieldError>{problems.linuxName}</FieldError>}
              </Field>
              <Field data-invalid={!!problems.macAddress}>
                <FieldLabel htmlFor="if-mac">{t("MAC address")}</FieldLabel>
                <Input id="if-mac" value={cur.macAddress} placeholder={t("hardware")} onChange={(e) => set({ macAddress: e.target.value })} />
                {problems.macAddress && <FieldError>{problems.macAddress}</FieldError>}
              </Field>
            </div>
          </Section>

          {!editing.isNew && (
            <Section title={tx("Other settings")} hint={tx("OSPF, IS-IS, VRRP and every other statement of this interface are on the Settings page.")}>
              {cur.others.length > 0 && (
                <div className="flex flex-wrap gap-1">
                  {cur.others.map((l) => (
                    <Badge key={l} variant="outline" className="font-mono">
                      {l}
                    </Badge>
                  ))}
                </div>
              )}
              <Button asChild variant="outline" size="sm">
                <Link href={`/routers/${routerId}/settings?at=${encodeURIComponent(`interface ${cur.name}`)}`}>
                  <ExternalLinkIcon /> {t("All settings of {name}", { name: cur.name })}
                </Link>
              </Button>
            </Section>
          )}
        </div>

        <div className="rounded-md border px-3 py-2">
          <div className="text-muted-foreground mb-1 text-xs">
            {typedBox ? t("Fields for interface {name}: the router writes the lines, shown in the review", { name: cur.name }) : t("Lines for interface {name}", { name: cur.name })}
          </div>
          {lines.length === 0 ? (
            <p className="text-muted-foreground text-sm">{t("Nothing changed yet.")}</p>
          ) : (
            <pre data-testid={typedBox ? "interface-fields" : "interface-lines"} className="font-mono text-xs whitespace-pre-wrap">
              {lines.join("\n")}
            </pre>
          )}
          {pendingTyped && <p className="text-destructive mt-1 text-xs">{t("Add or clear the address you typed first.")}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t("Cancel")}
          </Button>
          <Button disabled={blocked || lines.length === 0} onClick={() => onSave(editing.running, cur)}>
            {t("Add to the changes")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function Section({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  const { t } = useT()
  return (
    <section className="space-y-3">
      <div>
        <h3 className="text-sm font-semibold">{t(title)}</h3>
        {hint && <p className="text-muted-foreground text-xs">{t(hint)}</p>}
      </div>
      {children}
    </section>
  )
}

const UNSET = "unset"

/** A choice among keywords, "not set" leaving the box's default. */
function Choice({
  label,
  value,
  options,
  onChange,
  hint,
}: {
  label: string
  value: string
  options: string[]
  onChange: (v: string) => void
  hint?: string
}) {
  const { t } = useT()
  return (
    <Field>
      <FieldLabel>{t(label)}</FieldLabel>
      <Select value={value || UNSET} onValueChange={(v) => onChange(v === UNSET ? "" : v)}>
        <SelectTrigger aria-label={t(label)} className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value={UNSET}>{t("Not set")}</SelectItem>
          {options.map((o) => (
            <SelectItem key={o} value={o} className="font-mono">
              {o}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {hint && <FieldDescription>{hint}</FieldDescription>}
    </Field>
  )
}

function AddressEditor({
  family,
  list,
  typed,
  onType,
  problem,
  onAdd,
  onRemove,
  title,
  noun = tx("address"),
  example,
}: {
  family: "ipv4" | "ipv6"
  list: string[]
  typed: string
  onType: (v: string) => void
  problem: (v: string) => string | null
  onAdd: (v: string) => void
  onRemove: (v: string) => void
  /** Another list than the interface's addresses (PREF64, #61). */
  title?: string
  noun?: string
  example?: string
}) {
  const { t } = useT()
  const label = title ?? (family === "ipv4" ? "IPv4" : "IPv6")
  const v = typed.trim()
  const why = v ? problem(v) : null
  const add = () => v && !why && onAdd(v)
  return (
    <div className="space-y-2">
      <span className="text-sm font-medium">{t(label)}</span>
      <div className="space-y-1">
        {list.length === 0 && <p className="text-muted-foreground text-sm">{t("No {label} {noun}.", { label: t(label), noun: t(noun) })}</p>}
        {list.map((a) => (
          <div key={a} className="flex items-center gap-2 rounded-md border px-2 py-1">
            <span className="font-mono text-sm">{a}</span>
            <Button size="icon" variant="ghost" className="ml-auto size-6" aria-label={t("Remove {name}", { name: a })} onClick={() => onRemove(a)}>
              <XIcon />
            </Button>
          </div>
        ))}
      </div>
      <div className="flex gap-2">
        <Input
          aria-label={t("New {label} {noun}", { label: t(label), noun: t(noun) })}
          aria-invalid={!!why}
          value={typed}
          placeholder={example ?? (family === "ipv4" ? "192.0.2.1/24" : "2001:db8::1/64")}
          className={cn("font-mono", why && "border-destructive")}
          onChange={(e) => onType(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault()
              add()
            }
          }}
        />
        <Button variant="outline" disabled={!v || !!why} onClick={add} aria-label={t("Add {label} {noun}", { label: t(label), noun: t(noun) })}>
          <PlusIcon /> {t("Add")}
        </Button>
      </div>
      {why && <p className="text-destructive text-xs">{t(why)}</p>}
    </div>
  )
}
