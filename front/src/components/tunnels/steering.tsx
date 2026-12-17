"use client"

import { useState } from "react"
import { PencilIcon, PlusIcon, Trash2Icon, TriangleAlertIcon, XIcon } from "lucide-react"

import { TextField } from "@/components/routing/fields"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import type { ConfigChange } from "@/hooks/use-config-changes"
import { formatNumber, formatUptime } from "@/lib/format"
import {
  DSCP_NAMES,
  matchText,
  ruleErrors,
  ruleLines,
  rulePath,
  ruleState,
  STEERING_PATH,
  steeringInterfaceError,
  type SteeringConfig,
  type SteeringContext,
  type SteeringRuleConfig,
  type SteeringState,
} from "@/lib/steering"
import type { TypedTunnel } from "@/lib/tunnel-config"
import type { TypedInterface } from "@/lib/typed-config"
import { cn } from "@/lib/utils"
import { networkOf, isSessionInterface } from "@/lib/wan"
import { useT } from "@/components/i18n-provider"

type Stage = (c: ConfigChange) => void

export const TONE = { good: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-400", bad: "bg-red-500/15 text-red-700 dark:text-red-400", muted: "" }

/** What a rule's checks need: each tunnel's families, and every subnet the box is connected to. */
function context(tunnels: TypedTunnel[], interfaces: TypedInterface[]): SteeringContext {
  const iface = (n: string) => interfaces.find((i) => i.name === n)
  return {
    tunnels: tunnels.map((t) => ({ name: t.name, ipv4: (iface(t.name)?.ipv4.length ?? 0) > 0, ipv6: (iface(t.name)?.ipv6.length ?? 0) > 0 })),
    connected: interfaces.flatMap((i) => [...i.ipv4, ...i.ipv6].map((a) => ({ iface: i.name, prefix: networkOf(a) ?? a }))),
  }
}

/**
 * Steering by prefix and DSCP (Prisma 0.157.4, #642; prisma-web #109): the interfaces whose
 * traffic the rules take, each rule as configured and as the box says it steers, staged like every
 * tunnel change.
 */
export function SteeringSection({
  config,
  live,
  tunnels,
  interfaces,
  editable,
  onStage,
}: {
  config: SteeringConfig
  live?: SteeringState
  tunnels: TypedTunnel[]
  interfaces: TypedInterface[]
  editable: boolean
  onStage: Stage
}) {
  const { t: tr } = useT()
  const [editing, setEditing] = useState<{ rule: SteeringRuleConfig; isNew: boolean } | null>(null)
  const [adding, setAdding] = useState("")
  const unreadable = live?.unreadable ?? ""
  const candidates = interfaces
    .map((i) => i.name)
    .filter((n) => !config.interfaces.includes(n) && !isSessionInterface(n) && !n.startsWith("pppoe_session"))
    .filter((n) => !steeringInterfaceError(n, !!interfaces.find((i) => i.name === n)?.cgnat_role))

  function stageInterface(name: string, add: boolean) {
    onStage({
      path: STEERING_PATH,
      lines: [add ? `interface ${name}` : `no interface ${name}`],
      label: `${add ? "steer" : "stop steering"} traffic arriving on ${name}`,
      key: `steering interface ${name}`,
    })
  }

  function remove(r: SteeringRuleConfig) {
    onStage({ path: STEERING_PATH, lines: [`no rule ${r.name}`], label: `remove steering rule ${r.name}`, key: `steering rule ${r.name}` })
  }

  return (
    <Card data-steering>
      <CardHeader>
        <CardTitle>{tr("Traffic steering")}</CardTitle>
        <CardDescription>
          Traffic arriving on the interfaces below that matches a rule leaves by the rule&apos;s tunnel. While that tunnel is down, demoted by its quality or
          has its BFD session down, the traffic goes where the routing table sends it. The most specific prefix decides between rules.
        </CardDescription>
        {editable && tunnels.length > 0 && (
          <CardAction>
            <Button variant="outline" size="sm" onClick={() => setEditing({ rule: { name: "", destination: "", dscp: "", via: tunnels[0].name }, isNew: true })} data-add-steering-rule>
              <PlusIcon /> Add rule
            </Button>
          </CardAction>
        )}
      </CardHeader>
      <CardContent className="space-y-4">
        {unreadable && (
          <p className="flex gap-2 text-sm text-amber-700 dark:text-amber-400" data-steering-unreadable>
            <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" />
            The router could not read its path prober ({unreadable}): no rule is known to steer.
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2 text-sm" data-steering-interfaces>
          <span className="text-muted-foreground">{tr("Arriving on")}</span>
          {config.interfaces.length === 0 && <span className="text-muted-foreground italic">{tr("no interface")}</span>}
          {config.interfaces.map((n) => (
            <Badge key={n} variant="secondary" className="font-mono" data-steering-interface={n}>
              {n}
              {editable && (
                <button type="button" className="ml-1 opacity-60 hover:opacity-100" aria-label={`Stop steering traffic from ${n}`} onClick={() => stageInterface(n, false)}>
                  <XIcon className="size-3" />
                </button>
              )}
            </Badge>
          ))}
          {editable && candidates.length > 0 && (
            <Select
              value={adding}
              onValueChange={(v) => {
                stageInterface(v, true)
                setAdding("")
              }}
            >
              <SelectTrigger className="h-7 w-44" aria-label={tr("Add an interface to steer")}>
                <SelectValue placeholder={tr("add an interface")} />
              </SelectTrigger>
              <SelectContent>
                {candidates.map((n) => (
                  <SelectItem key={n} value={n} className="font-mono">
                    {n}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          )}
        </div>
        {config.rules.length === 0 ? (
          <p className="text-muted-foreground text-sm">{tr("No rule: every packet goes where the routing table sends it.")}</p>
        ) : (
          <div className="overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{tr("Rule")}</TableHead>
                  <TableHead>{tr("Matches")}</TableHead>
                  <TableHead>{tr("Via")}</TableHead>
                  <TableHead>{tr("State")}</TableHead>
                  <TableHead className="text-right">{tr("Packets")}</TableHead>
                  {editable && <TableHead className="w-20" />}
                </TableRow>
              </TableHeader>
              <TableBody>
                {config.rules.map((r) => {
                  const l = live?.rules.find((x) => x.name === r.name)
                  const s = ruleState(l, unreadable)
                  return (
                    <TableRow key={r.name} className="align-top" data-steering-rule={r.name} data-state={l?.state ?? ""}>
                      <TableCell className="font-mono font-medium">{r.name}</TableCell>
                      <TableCell className="font-mono text-xs">{matchText(r)}</TableCell>
                      <TableCell className="font-mono">{r.via}</TableCell>
                      <TableCell className="whitespace-normal">
                        <Badge variant="outline" className={cn(TONE[s.tone])}>
                          {s.label}
                        </Badge>
                        {l && !unreadable && l.state && (
                          <div className="text-muted-foreground mt-1 max-w-80 text-xs" data-steering-reason>
                            {[l.reason, l.state_seconds > 0 && `for ${formatUptime(l.state_seconds)}`].filter(Boolean).join(" · ")}
                          </div>
                        )}
                      </TableCell>
                      <TableCell className="text-right tabular-nums">{l && l.packets >= 0 ? formatNumber(l.packets) : "-"}</TableCell>
                      {editable && (
                        <TableCell>
                          <div className="flex justify-end gap-1">
                            <Button variant="ghost" size="icon" aria-label={`Edit rule ${r.name}`} onClick={() => setEditing({ rule: r, isNew: false })}>
                              <PencilIcon />
                            </Button>
                            <Button variant="ghost" size="icon" aria-label={`Remove rule ${r.name}`} onClick={() => remove(r)}>
                              <Trash2Icon />
                            </Button>
                          </div>
                        </TableCell>
                      )}
                    </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </div>
        )}
      </CardContent>
      {editing && (
        <RuleDialog
          key={editing.rule.name || "new"}
          before={editing.isNew ? null : editing.rule}
          start={editing.rule}
          others={config.rules}
          tunnels={tunnels.map((t) => ({ name: t.name, description: interfaces.find((i) => i.name === t.name)?.description ?? "" }))}
          ctx={context(tunnels, interfaces)}
          onClose={() => setEditing(null)}
          onStage={onStage}
        />
      )}
    </Card>
  )
}

function RuleDialog({
  before,
  start,
  others,
  tunnels,
  ctx,
  onClose,
  onStage,
}: {
  before: SteeringRuleConfig | null
  start: SteeringRuleConfig
  others: SteeringRuleConfig[]
  tunnels: { name: string; description: string }[]
  ctx: SteeringContext
  onClose: () => void
  onStage: Stage
}) {
  const { t: tr } = useT()
  const [f, setF] = useState(start)
  const set = (p: Partial<SteeringRuleConfig>) => setF({ ...f, ...p })
  const isNew = !before
  const e = ruleErrors(f, others, ctx, isNew)
  const problem = Object.values(e)[0]
  const name = f.name.trim()
  const lines = ruleLines(before, f)
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="sm:max-w-lg" data-steering-dialog>
        <DialogHeader>
          <DialogTitle>{isNew ? "Add a steering rule" : `Rule ${name}`}</DialogTitle>
          <DialogDescription>A destination, a DSCP or both; an empty one is any.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-3">
          {isNew ? (
            <TextField label={tr("Name")} value={f.name} onChange={(v) => set({ name: v })} error={e.name ?? null} placeholder="VOICE" hint={tr("1-32 letters, digits, '.', '_', '-'")} />
          ) : (
            <TextField label={tr("Name")} value={f.name} onChange={() => {}} disabled />
          )}
          <TextField label={tr("Destination prefix")} value={f.destination} onChange={(v) => set({ destination: v.trim() })} error={e.destination ?? null} placeholder={tr("any destination")} />
          <TextField label="DSCP" value={f.dscp} onChange={(v) => set({ dscp: v.trim() })} error={e.dscp ?? null} placeholder={tr("any DSCP")} hint={tr("0-63 or a name: ef, af41, cs6...")} list="steering-dscp" />
          <datalist id="steering-dscp">
            {DSCP_NAMES.map((d) => (
              <option key={d} value={d} />
            ))}
          </datalist>
          <div className="grid gap-1">
            <Label className="text-xs">{tr("Via")}</Label>
            <Select value={f.via} onValueChange={(via) => set({ via })}>
              <SelectTrigger className="h-8 w-full font-mono" aria-label={tr("Via")}>
                <SelectValue placeholder={tr("a tunnel")} />
              </SelectTrigger>
              <SelectContent>
                {tunnels.map((t) => (
                  <SelectItem key={t.name} value={t.name} className="font-mono">
                    {t.name}
                    {t.description ? ` · ${t.description}` : ""}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
        <DialogFooter className="items-center">
          {problem && (
            <span className="text-destructive mr-auto text-xs" data-steering-problem>
              {problem}
            </span>
          )}
          <Button variant="outline" onClick={onClose}>
            {tr("Cancel")}
          </Button>
          <Button
            disabled={!!problem || lines.length === 0}
            onClick={() => {
              onStage({ path: rulePath(name), lines, label: `${isNew ? "add" : "edit"} steering rule ${name}`, key: `steering rule ${name}` })
              onClose()
            }}
          >
            {tr("Add to the changes")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
