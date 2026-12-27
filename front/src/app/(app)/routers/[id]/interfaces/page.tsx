"use client"

import Link from "next/link"
import { useParams } from "next/navigation"
import { useState } from "react"
import useSWR from "swr"
import { BoxesIcon, Loader2Icon, PencilIcon, PowerIcon, PowerOffIcon } from "lucide-react"

import { AddressList } from "@/components/address-list"
import { BundlesCard } from "@/components/bundles-card"
import { ClearAction, useClears } from "@/components/clear-action"
import { CardRingsCard, HardwareCard, SnmpFiles, UnsupportedSfpCard } from "@/components/screens"
import { ManagementCard } from "@/components/management-card"
import { TransceiversCard } from "@/components/transceivers-card"
import { ChangeReview } from "@/components/config/change-review"
import { StagedChanges } from "@/components/config/staged-changes"
import { DhcpLeaseInfo, PppoeSessionInfo } from "@/components/dhcp-lease"
import { InterfaceDropsCard } from "@/components/interface-drops-card"
import { InterfaceForm, type InterfaceEditing } from "@/components/interface-form"
import { InterfaceIcon } from "@/components/interface-icon"
import { LinkBadge } from "@/components/link-badge"
import { LinkUsage } from "@/components/link-usage"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Field, FieldDescription, FieldError, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { useConfigChanges } from "@/hooks/use-config-changes"
import { useInterfaceRates } from "@/hooks/use-interface-rates"
import { useFleetStatus, useRouterAccess, useRouterRole } from "@/hooks/use-routers"
import { fetcher } from "@/lib/api"
import { boxAllows, type Instance } from "@/lib/config-model"
import { formatBytes, formatNumber } from "@/lib/format"
import {
  emptyInterface,
  INTERFACE_ROLES,
  interfaceChange,
  readInterfaces,
  readInterfacesTyped,
  interfaceSetWorks,
  shutdownChange,
  type InterfaceConfig,
} from "@/lib/interface-config"
import { tx } from "@/lib/i18n"
import { DHCP_FROM, MPLS_FROM, PPPOE_CLIENT_FROM, releaseAtLeast, TCP_MSS_FROM } from "@/lib/release"
import { useTypedConfig } from "@/lib/typed-config"
import { roleAtLeast, routerApi, type RouterInterface } from "@/lib/types"
import { cn } from "@/lib/utils"
import { isSessionInterface } from "@/lib/wan"
import { useT } from "@/components/i18n-provider"

export default function InterfacesPage() {
  const { t } = useT()
  const { id } = useParams<{ id: string }>()
  const { data, mutate } = useSWR<{ interfaces: RouterInterface[] }>(routerApi(id, "/interfaces"), fetcher, { refreshInterval: 10_000 })
  const clears = useClears(id)
  const { data: tree } = useSWR<{ instances: Instance[] }>(routerApi(id, "/config/tree"), fetcher)
  // Typed on a box that answers GetConfig for interfaces (Prisma 0.149.20, #46); lines otherwise.
  const typed = useTypedConfig(id, ["interfaces"])
  const { data: rates } = useInterfaceRates(id, data?.interfaces)
  const { access, readOnly } = useRouterAccess(id)
  const myRole = useRouterRole(id)
  // Ports and bundles are changed by the box's administrators only (the grammar's roles).
  const canEdit = roleAtLeast(myRole, "operator") && !readOnly && boxAllows(access, { roles: INTERFACE_ROLES })
  const cc = useConfigChanges(id)
  const [editing, setEditing] = useState<InterfaceEditing | null>(null)
  const [creating, setCreating] = useState(false)
  // The form's state behind each staged change, so editing again continues from it.
  const [drafts, setDrafts] = useState<Record<string, InterfaceConfig>>({})

  // Read once the box has said whether it types interfaces.
  const ready = !!tree && typed.typed !== undefined
  // Read typed where the box types interfaces; write typed too, except on 0.150.2 (#62).
  const release = useFleetStatus().data?.find((r) => r.id === id)?.version?.release
  const writeTyped = !!typed.typed && interfaceSetWorks(release)
  const configs = !tree || typed.typed === undefined ? [] : typed.config ? readInterfacesTyped(typed.config.interfaces, tree.instances) : readInterfaces(tree.instances)
  const staged = (name: string) => cc.changes.some((c) => c.key === `interface ${name}`)
  // Interfaces as the form sees them: staged state over the running one, bundles being created included.
  const known = new Set(configs.map((c) => c.name))
  const all = [
    ...configs.map((c) => (staged(c.name) && drafts[c.name]) || c),
    ...Object.values(drafts).filter((d) => !known.has(d.name) && staged(d.name)),
  ]

  function edit(name: string) {
    const running = configs.find((c) => c.name === name) ?? emptyInterface(name)
    const draft = staged(name) ? drafts[name] : undefined
    setEditing({ running, start: draft ?? running, isNew: !known.has(name) })
  }

  /** Shut down or enable at once: one line, straight to the review. */
  function toggle(i: RouterInterface) {
    void cc.review([shutdownChange(i.name, i.admin_up, writeTyped)])
  }

  const reviewTitle =
    cc.reviewed.length === 1 ? cc.reviewed[0].label.replace(/^./, (c) => c.toUpperCase()) : t("Apply {n} interface changes", { n: cc.reviewed.length })

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-muted-foreground text-sm">
          {t("Changes become a candidate on Prisma: you review the diff and the commit check before applying.")}
        </p>
        {(canEdit || clears) && (
          <div className="flex flex-wrap gap-2">
            {clears && (
              <ClearAction
                routerId={id}
                target="interface_counters"
                title={tx("every interface's counters")}
                label={tx("Clear counters")}
                disrupts={tx("Every count of every interface restarts from zero, the ones the charts and the history read included. Traffic is not affected.")}
                onDone={() => mutate()}
              />
            )}
            {/* A bundle being created has no row until it is committed. */}
            {all
              .filter((i) => !known.has(i.name))
              .map((i) => (
                <Button key={i.name} variant="outline" size="sm" onClick={() => edit(i.name)} aria-label={t("Edit {name}", { name: i.name })}>
                  <PencilIcon /> <span className="font-mono">{i.name}</span>
                  <Badge variant="outline">{t("staged")}</Badge>
                </Button>
              ))}
            {canEdit && (
              <Button variant="outline" size="sm" disabled={!ready} onClick={() => setCreating(true)}>
                <BoxesIcon /> {t("New bundle")}
              </Button>
            )}
          </div>
        )}
      </div>
      <Card className="py-0">
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="pl-4">{t("Interface")}</TableHead>
                <TableHead className="hidden sm:table-cell">{t("Addresses")}</TableHead>
                <TableHead className="hidden sm:table-cell text-right">MTU</TableHead>
                <TableHead className="hidden sm:table-cell text-right">{t("Received")}</TableHead>
                <TableHead className="hidden sm:table-cell text-right">{t("Sent")}</TableHead>
                <TableHead className="hidden sm:table-cell text-right">{t("Errors / drops")}</TableHead>
                <TableHead className="hidden sm:table-cell" title={t("Link speed, and the busier direction over it")}>{t("Speed / usage")}</TableHead>
                <TableHead>{t("State")}</TableHead>
                {canEdit && <TableHead className="w-24" />}
              </TableRow>
            </TableHeader>
            <TableBody>
              {!data &&
                Array.from({ length: 4 }).map((_, i) => (
                  <TableRow key={i}>
                    <TableCell colSpan={9} className="pl-4">
                      <Skeleton className="h-10 w-full" />
                    </TableCell>
                  </TableRow>
                ))}
              {data?.interfaces.map((i) => {
                const c = i.counters
                const loopback = i.name === "lo"
                // A PPPoE session's interface is the box's, never configured (#109).
                const session = isSessionInterface(i.name)
                return (
                  <TableRow key={i.name} className="align-top">
                    {/* On a phone the name's lines wrap, so the state stays in sight (#80). */}
                    <TableCell className="pl-4 whitespace-normal sm:whitespace-nowrap">
                      <div className="flex items-start gap-3">
                        <span className="bg-muted flex size-9 shrink-0 items-center justify-center rounded-lg">
                          <InterfaceIcon name={i.name} className="size-4" />
                        </span>
                        <div>
                          <div className="flex items-center gap-2 font-mono font-medium">
                            {i.name}
                            {staged(i.name) && <Badge variant="outline">{t("staged")}</Badge>}
                          </div>
                          <div className="text-muted-foreground text-xs">{i.description || t("No description")}</div>
                          <div className="text-muted-foreground font-mono text-[11px]">
                            {[i.mac_address, i.linux_name && `linux: ${i.linux_name}`].filter(Boolean).join(" · ")}
                          </div>
                          {/* On a phone the addresses column is hidden: they go under the name (#80). */}
                          <div className="mt-1 sm:hidden">
                            <AddressList addresses={i.addresses} />
                            {i.dhcp && <DhcpLeaseInfo name={i.name} lease={i.dhcp} />}
                            {i.pppoe && <PppoeSessionInfo name={i.name} session={i.pppoe} />}
                          </div>
                        </div>
                      </div>
                    </TableCell>
                    <TableCell className="hidden sm:table-cell">
                      <AddressList addresses={i.addresses} />
                      {i.dhcp && <DhcpLeaseInfo name={i.name} lease={i.dhcp} />}
                      {i.pppoe && <PppoeSessionInfo name={i.name} session={i.pppoe} />}
                    </TableCell>
                    <TableCell className="hidden sm:table-cell text-right font-mono tabular-nums">{i.mtu}</TableCell>
                    <TableCell className="hidden sm:table-cell text-right tabular-nums">
                      {c && (
                        <>
                          <div>{formatBytes(c.rx_bytes)}</div>
                          <div className="text-muted-foreground text-xs">{formatNumber(c.rx_packets)} pkts</div>
                        </>
                      )}
                    </TableCell>
                    <TableCell className="hidden sm:table-cell text-right tabular-nums">
                      {c && (
                        <>
                          <div>{formatBytes(c.tx_bytes)}</div>
                          <div className="text-muted-foreground text-xs">{formatNumber(c.tx_packets)} pkts</div>
                        </>
                      )}
                    </TableCell>
                    <TableCell className="hidden sm:table-cell text-right tabular-nums">
                      {c && (
                        <span className={c.rx_errors + c.tx_errors + c.drops > 0 ? "text-destructive" : "text-muted-foreground"}>
                          {formatNumber(c.rx_errors + c.tx_errors)} / {formatNumber(c.drops)}
                        </span>
                      )}
                    </TableCell>
                    <TableCell className="hidden sm:table-cell">
                      {!loopback && <LinkUsage iface={i} rate={rates?.[i.name]} />}
                    </TableCell>
                    <TableCell>
                      <LinkBadge iface={i} />
                    </TableCell>
                    {canEdit && (
                      <TableCell>
                        <div className={cn("flex justify-end gap-1", session && "hidden")}>
                          {!loopback && (
                            <Button
                              variant="ghost"
                              size="icon"
                              disabled={cc.preparing}
                              aria-label={i.admin_up ? t("Shut down {name}", { name: i.name }) : t("Enable {name}", { name: i.name })}
                              title={i.admin_up ? t("Shut down (shutdown)") : t("Enable (no shutdown)")}
                              onClick={() => toggle(i)}
                            >
                              {cc.preparing ? (
                                <Loader2Icon className="animate-spin" />
                              ) : i.admin_up ? (
                                <PowerOffIcon />
                              ) : (
                                <PowerIcon />
                              )}
                            </Button>
                          )}
                          {/^tun\d+$/.test(i.name) ? (
                            // A tunnel is edited with its tunnel statements (#101).
                            <Button variant="ghost" size="icon" asChild aria-label={t("Edit {name}", { name: i.name })} title={t("Edit on the Tunnels page")}>
                              <Link href={`/routers/${id}/tunnels`}>
                                <PencilIcon />
                              </Link>
                            </Button>
                          ) : (
                            <Button variant="ghost" size="icon" disabled={!ready} onClick={() => edit(i.name)} aria-label={t("Edit {name}", { name: i.name })}>
                              <PencilIcon />
                            </Button>
                          )}
                        </div>
                      </TableCell>
                    )}
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </div>
      </Card>

      {typed.error && <p className="text-destructive text-sm">Could not read the typed configuration: {typed.error.message}</p>}
      <StagedChanges cc={cc} />

      <InterfaceForm
        routerId={id}
        editing={editing}
        all={all}
        typedBox={writeTyped}
        mss={releaseAtLeast(release, TCP_MSS_FROM)}
        dhcp={releaseAtLeast(release, DHCP_FROM)}
        pppoe={releaseAtLeast(release, PPPOE_CLIENT_FROM)}
        mpls={releaseAtLeast(release, MPLS_FROM)}
        onClose={() => setEditing(null)}
        onSave={(running, cur) => {
          cc.stage(interfaceChange(running, cur, writeTyped))
          setDrafts((d) => ({ ...d, [cur.name]: cur }))
          setEditing(null)
        }}
      />
      <NewBundleDialog
        open={creating}
        taken={all.map((i) => i.name)}
        onClose={() => setCreating(false)}
        onCreate={(name) => {
          setCreating(false)
          setEditing({ running: emptyInterface(name), start: emptyInterface(name), isNew: true })
        }}
      />
      <ChangeReview
        routerId={id}
        candidateId={cc.candidateId}
        title={reviewTitle}
        defaultComment={cc.reviewed.map((c) => c.label).join("; ")}
        onClose={cc.closeReview}
        onStale={cc.reopen}
        onCommitted={cc.committed}
        staged={cc.staged}
      />

      {/* Prisma 0.158.10 (#115): why each interface dropped; nothing on a box before it. */}
      <InterfaceDropsCard routerId={id} />
      <BundlesCard routerId={id} />
      {/* Prisma 0.150.6 (#64): the cards the host has. */}
      <HardwareCard routerId={id} />
      {/* Prisma 0.151.15 (#76): each port's module and its levels; nothing on a box before it. */}
      <TransceiversCard routerId={id} />
      {/* Prisma 0.152.4 (#82): where management lives; nothing on a box before it. */}
      <ManagementCard routerId={id} />
      {/* Prisma 0.151.2 (#69): third-party SFP+ modules, opt-in. */}
      <UnsupportedSfpCard routerId={id} editable={canEdit} onStage={(c) => cc.stage(c)} />
      {/* Prisma 0.161.12 (#154): the rings of the dataplane card. */}
      <CardRingsCard routerId={id} editable={canEdit} onStage={(c) => cc.stage(c)} />
      <SnmpFiles routerId={id} />
    </>
  )
}

/** Names a new bundle: `interface bond<n>` creates it with its first lines. */
function NewBundleDialog({
  open,
  taken,
  onClose,
  onCreate,
}: {
  open: boolean
  taken: string[]
  onClose: () => void
  onCreate: (name: string) => void
}) {
  const { t } = useT()
  const [n, setN] = useState("")
  const name = `bond${n}`
  const why = !n ? null : !/^\d{1,9}$/.test(n) ? t("a number") : taken.includes(name) ? t("{name} already exists", { name }) : null
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        if (!o) onClose()
        setN("")
      }}
    >
      <DialogContent>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            if (n && !why) onCreate(name)
            setN("")
          }}
        >
          <DialogHeader>
            <DialogTitle>{t("New bundle")}</DialogTitle>
            <DialogDescription>{t("A bond of ports with LACP. Name it, then choose its members and addresses.")}</DialogDescription>
          </DialogHeader>
          <Field className="py-4" data-invalid={!!why}>
            <FieldLabel htmlFor="bundle-number">{t("Bundle number")}</FieldLabel>
            <div className="flex items-center gap-1">
              <span className="font-mono text-sm">bond</span>
              <Input id="bundle-number" inputMode="numeric" autoFocus value={n} onChange={(e) => setN(e.target.value.trim())} className="w-32 font-mono" />
            </div>
            {why ? <FieldError>{why}</FieldError> : <FieldDescription>{t("It reaches the router with its settings, after the review.")}</FieldDescription>}
          </Field>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              {t("Cancel")}
            </Button>
            <Button type="submit" disabled={!n || !!why}>
              {t("Continue")}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
