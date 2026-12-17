"use client"

import { useParams } from "next/navigation"
import { useState } from "react"
import useSWR, { useSWRConfig } from "swr"
import { CalendarClockIcon, CheckCircle2Icon, CircleAlertIcon, Loader2Icon, PowerIcon, RefreshCwIcon, RotateCcwIcon, SearchIcon, UploadIcon } from "lucide-react"
import { toast } from "sonner"

import { ScheduleCard } from "@/components/schedule-card"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import { useFleetStatus, useHasSystemService, useRouterAccess, useRouterRole, useRouters } from "@/hooks/use-routers"
import { api, ApiError, errorMessage, fetcher } from "@/lib/api"
import { releaseAtLeast, SCHEDULE_FROM } from "@/lib/release"
import { releaseOf } from "@/lib/routing-config"
import { MOMENT_EXAMPLES, momentProblem } from "@/lib/schedule"
import { readEvents } from "@/lib/sse"
import { roleAtLeast, routerApi, type UpgradeProgress } from "@/lib/types"
import { downloadPercent, downloadText, foldUpgrade, isDownloadProgress } from "@/lib/upgrade"
import { useT } from "@/components/i18n-provider"

type Action = "restart-dataplane" | "reboot" | "reboot-at" | "shutdown"

const ACTIONS: Record<Action, { title: string; does: string; done: string }> = {
  // Prisma 0.159.0 (#117): the router reboots by itself at that moment.
  "reboot-at": {
    title: "Reboot at a moment",
    does:
      "Nothing happens now: the router reboots by itself at the moment you name, in its own time, even with nobody logged in. " +
      "It is listed under Scheduled until then, and can be cancelled there.",
    done: "The reboot is scheduled.",
  },
  "restart-dataplane": {
    title: "Restart the dataplane",
    does:
      "The dataplane stops and starts again: no traffic is forwarded until it is back, and every CGNAT session ends. " +
      "If this router's management address is on a dataplane interface, it drops off the network too, and prisma-web loses it until the dataplane is back.",
    done: "The dataplane restarted: the router shows as in maintenance until it answers again.",
  },
  reboot: {
    title: "Reboot",
    does: "The box restarts: no traffic is forwarded and its API is away until it is back.",
    done: "The box is rebooting.",
  },
  shutdown: {
    title: "Shut down",
    does: "The box powers off and stays off: someone has to power it on again where it is.",
    done: "The box is shutting down.",
  },
}

/** What a refusal's reason means, and whether `force` may go past it. */
const REASON_TEXT: Record<string, { text: string; force: boolean }> = {
  unsaved: { text: "The running configuration is not saved: the next boot loads another one. Save it first, or go on anyway.", force: true },
  confirm_pending: { text: "A commit confirmed is waiting for its confirmation: the box would roll it back while it is down. Confirm it first, or go on anyway.", force: true },
  busy: { text: "Another upgrade or dataplane restart is running on the box.", force: false },
  permission: { text: "The box gives these to root only: prisma-web's account may not run them there.", force: false },
}

/**
 * The box itself (Prisma 0.149.25, #50): upgrade, dataplane restart, reboot and
 * shutdown, an administrator's, each after the router's name is typed.
 */
export default function SystemPage() {
  const { t } = useT()
  const { id } = useParams<{ id: string }>()
  const myRole = useRouterRole(id)
  const has = useHasSystemService(id)
  if (!roleAtLeast(myRole, "admin")) return <p className="text-muted-foreground text-sm">{t("The system actions are available to administrators.")}</p>
  if (!has) return <p className="text-muted-foreground text-sm">This router&apos;s Prisma has no system actions (they came with 0.149.25).</p>
  return (
    <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
      <UpgradeCard routerId={id} />
      <PowerCard routerId={id} />
      {/* Prisma 0.159.0 (#117): what the router will do by itself; nothing on a box before it. */}
      <ScheduleCard routerId={id} />
    </div>
  )
}

/**
 * Whether prisma-web's account may run the actions (Prisma 0.149.26, #51): true with
 * `can_operate`, false on a box that reports it (0.149.26 on) without it, null where the box
 * cannot tell (0.149.25): there the box answers, refusing in its words.
 */
function useCanOperate(id: string): boolean | null {
  const { access } = useRouterAccess(id)
  const release = releaseOf(useFleetStatus().data?.find((r) => r.id === id)?.version?.release)
  if (access?.can_operate) return true
  const reports = !!release && (release[0] > 0 || release[1] > 149 || (release[1] === 149 && release[2] >= 26))
  return access && reports ? false : null
}

/**
 * Prisma 0.149.25 and 0.149.26 stop the containers on a dataplane restart and never start them
 * again (prismarouting #564, seen on 192.0.2.198); 0.149.27 refuses it (#53); 0.149.28 and
 * 0.149.29 never start it (#54, #55); 0.149.30 renames the interfaces (#56). The back refuses it on those releases, and the page says why.
 */
function useRestartBroken(id: string) {
  const r = releaseOf(useFleetStatus().data?.find((x) => x.id === id)?.version?.release)
  return !!r && r[0] === 0 && r[1] === 149 && r[2] >= 25 && r[2] < 32
}

/** How the box's administrator grants the actions to prisma-web's account. */
function GrantNote({ account }: { account: string }) {
  return (
    <div className="bg-muted/50 space-y-2 rounded-lg border p-3 text-sm" data-grant>
      <p>
        The router does not let <span className="font-mono">{account}</span> upgrade, reboot, shut down or restart the dataplane. Its
        administrator (root) grants it at the router&apos;s prompt, then commits:
      </p>
      <pre className="font-mono text-xs">{`user ${account}\n role administrator\n operator\nexit`}</pre>
    </div>
  )
}

function useRouterName(id: string) {
  const { data } = useRouters()
  return data?.find((r) => r.id === id)?.name ?? ""
}

const PHASE_LABEL: Record<UpgradeProgress["phase"], string> = {
  PHASE_UNSPECIFIED: "no run",
  CHECKED: "checked",
  STARTED: "started",
  DOWNLOAD: "download",
  VERIFY: "verify",
  INSTALL: "install",
  INSTALLED: "installed",
  API_RESTART: "API restarting",
  FAILED: "failed",
}

/** The download's latest progress (Prisma 0.153.3, #97): a bar when the box said the size, and its line. */
function DownloadProgress({ p, live }: { p: UpgradeProgress; live: boolean }) {
  const { t } = useT()
  const pct = downloadPercent(p)
  return (
    <span className="flex min-w-0 flex-1 flex-col gap-1" data-download-progress={pct ?? ""}>
      <span>
        <Badge variant="outline" className="mr-2">
          {PHASE_LABEL.DOWNLOAD}
        </Badge>
        {downloadText(p)}
        {live && <Loader2Icon className="text-muted-foreground ml-2 inline size-3 animate-spin" />}
      </span>
      {pct !== null && (
        <span className="bg-muted h-1.5 w-full max-w-sm overflow-hidden rounded-full" role="progressbar" aria-label={t("Download")} aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
          <span className="bg-primary block h-full transition-[width]" style={{ width: `${pct}%` }} />
        </span>
      )}
    </span>
  )
}

function UpgradeCard({ routerId }: { routerId: string }) {
  const { t } = useT()
  const name = useRouterName(routerId)
  // The check is every account's since 0.149.26; the upgrade itself needs `operator` (#51).
  const canOperate = useCanOperate(routerId)
  const fleet = useFleetStatus()
  const release = fleet.data?.find((r) => r.id === routerId)?.version?.release
  const last = useSWR<UpgradeProgress>(routerApi(routerId, "/system/upgrade"), fetcher, { revalidateOnFocus: false, shouldRetryOnError: false })
  const [phases, setPhases] = useState<UpgradeProgress[]>([])
  const [running, setRunning] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [newest, setNewest] = useState<string | null>(null)
  const [confirm, setConfirm] = useState<string | null>(null)
  const [typed, setTyped] = useState("")

  async function run(version: string) {
    setRunning(true)
    setError(null)
    if (version) setPhases([])
    try {
      const res = await fetch(`/api${routerApi(routerId, "/system/upgrade")}`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ version, confirm: typed }),
      })
      if (!res.ok) {
        const body = await res.json().catch(() => null)
        throw new ApiError(res.status, body?.error?.code ?? "unknown", body?.error?.message ?? `Error ${res.status}`, body?.error?.diagnostics)
      }
      await readEvents(res, (event, data) => {
        if (event === "progress") {
          const p = JSON.parse(data) as UpgradeProgress
          if (p.phase === "CHECKED") setNewest(p.newest)
          // From 0.153.3 the download sends its progress every few seconds: one row, the latest (#97).
          else setPhases((xs) => foldUpgrade(xs, p))
          // Maintenance begins, gets its end or is over: show it now, not at the next poll.
          if (["STARTED", "API_RESTART", "FAILED"].includes(p.phase)) void fleet.mutate()
        } else if (event === "error") setError(data)
      })
      void last.mutate()
    } catch (err) {
      setError(refusal(err))
    } finally {
      setRunning(false)
    }
  }

  const away = phases.find((p) => p.phase === "API_RESTART")
  const failed = phases.find((p) => p.phase === "FAILED")
  return (
    <Card data-upgrade>
      <CardHeader>
        <CardTitle>{t("Upgrade")}</CardTitle>
        <CardDescription>
          Prisma {release ?? "?"} now. The box downloads, verifies and installs the release, then restarts its API: it shows as in
          maintenance until it is back.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" disabled={running} onClick={() => void run("")}>
            {running && !phases.length ? <Loader2Icon className="animate-spin" /> : <SearchIcon />} Check for a release
          </Button>
          {newest && (
            <>
              <span className="text-sm">
                Newest: <span className="font-mono">{newest}</span>
                {newest === release && <span className="text-muted-foreground"> {t("(installed)")}</span>}
              </span>
              {newest !== release && (
                <Button
                  disabled={running || canOperate === false}
                  title={canOperate === false ? "The router does not let prisma-web's account upgrade it" : undefined}
                  onClick={() => {
                    setTyped("")
                    setConfirm(newest)
                  }}
                >
                  <UploadIcon /> Upgrade to {newest}
                </Button>
              )}
            </>
          )}
        </div>
        {error && (
          <p className="text-destructive text-sm" role="alert">
            {error}
          </p>
        )}
        {phases.length > 0 && (
          <ol className="space-y-1 text-sm" data-phases>
            {phases.map((p, i) => (
              <li key={i} className="flex items-start gap-2" data-phase={p.phase}>
                {p.phase === "FAILED" ? (
                  <CircleAlertIcon className="text-destructive mt-0.5 size-4 shrink-0" />
                ) : (
                  <CheckCircle2Icon className="mt-0.5 size-4 shrink-0 text-emerald-600" />
                )}
                {isDownloadProgress(p) ? (
                  <DownloadProgress p={p} live={running && i === phases.length - 1} />
                ) : (
                  <span>
                    <Badge variant="outline" className="mr-2">
                      {PHASE_LABEL[p.phase]}
                    </Badge>
                    {p.message}
                  </span>
                )}
              </li>
            ))}
            {running && (
              <li className="text-muted-foreground flex items-center gap-2">
                <Loader2Icon className="size-4 animate-spin" /> waiting for the box…
              </li>
            )}
          </ol>
        )}
        {away && <p className="text-sm">The API restarts now and is away for about {away.api_away_seconds} s; the router comes back by itself.</p>}
        {failed?.output && <pre className="bg-muted/50 overflow-x-auto rounded-lg border p-3 font-mono text-xs">{failed.output}</pre>}
        {!phases.length && last.data && last.data.phase !== "PHASE_UNSPECIFIED" && (
          <p className="text-muted-foreground text-sm">
            Last run: {PHASE_LABEL[last.data.phase]}
            {last.data.version && <> to <span className="font-mono">{last.data.version}</span></>}
            {last.data.started_at && <>, started {new Date(last.data.started_at).toLocaleString("en-US")}</>}
            {isDownloadProgress(last.data) ? <> — {downloadText(last.data)}</> : last.data.message && <> — {last.data.message}</>}
          </p>
        )}
        {last.error && <p className="text-muted-foreground text-sm">Last run: {refusal(last.error)}</p>}
      </CardContent>
      <ConfirmByName
        open={confirm !== null}
        onOpenChange={(o) => !o && setConfirm(null)}
        title={`Upgrade to ${confirm}?`}
        does="The box installs the release and restarts its API; traffic goes on, but the router cannot be managed until it is back."
        name={name}
        typed={typed}
        setTyped={setTyped}
        action="Upgrade"
        onConfirm={() => {
          const v = confirm!
          setConfirm(null)
          void run(v)
        }}
      />
    </Card>
  )
}

/** A refusal in the box's words, with what its reason means. */
function refusal(err: unknown): string {
  const reason = err instanceof ApiError ? err.diagnostics?.reason : undefined
  const why = reason && REASON_TEXT[reason]
  return why ? `${errorMessage(err)}. ${why.text}` : errorMessage(err)
}

function PowerCard({ routerId }: { routerId: string }) {
  const { t } = useT()
  const name = useRouterName(routerId)
  const fleet = useFleetStatus()
  const canOperate = useCanOperate(routerId)
  const { access } = useRouterAccess(routerId)
  const restartBroken = useRestartBroken(routerId)
  const [action, setAction] = useState<Action | null>(null)
  const [typed, setTyped] = useState("")
  const [force, setForce] = useState(false)
  const [forceable, setForceable] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [at, setAt] = useState("")
  const { mutate } = useSWRConfig()
  const release = fleet.data?.find((r) => r.id === routerId)?.version?.release
  const canSchedule = releaseAtLeast(release, SCHEDULE_FROM)
  const atProblem = action === "reboot-at" ? momentProblem(at) : null

  function open(a: Action) {
    setAction(a)
    setAt("")
    setTyped("")
    setForce(false)
    setForceable(false)
    setError(null)
  }

  async function run() {
    if (!action) return
    setBusy(true)
    setError(null)
    try {
      if (action === "reboot-at") {
        const r = await api.post<{ output: string }>(routerApi(routerId, "/system/reboot"), { confirm: typed, force: false, at: at.trim() })
        toast.success(r.output?.trim() || ACTIONS[action].done)
        setAction(null)
        await mutate(routerApi(routerId, "/schedule"))
        return
      }
      await api.post(routerApi(routerId, `/system/${action}`), { confirm: typed, force })
      toast.success(ACTIONS[action].done)
      setAction(null)
      void fleet.mutate()
    } catch (err) {
      if (action === "restart-dataplane" && err instanceof ApiError && err.diagnostics?.reason === "apply_failed") {
        // Up to Prisma 0.149.32 the restart can answer apply_failed before FRR has started,
        // though the router comes back (#57): wait for it rather than trust the reply.
        setError(
          `The router answered: ${errorMessage(err)}. On this Prisma that can come before it has finished starting: it shows as in maintenance until it answers again; check its configuration then.`,
        )
        void fleet.mutate()
        return
      }
      if (action === "restart-dataplane" && err instanceof ApiError && err.code === "router_timeout") {
        // From Prisma 0.149.33 the restart answers once the configuration has loaded (#58).
        setError("The router took longer than prisma-web waits for the restart: it shows as in maintenance until it answers again.")
        void fleet.mutate()
        return
      }
      if (action === "restart-dataplane" && err instanceof ApiError && err.code === "router_unavailable") {
        // The box answers when the restart has finished; it went away instead (#51).
        setError(
          "The router dropped off the network during the restart: its management address is probably on a dataplane interface. It shows as in maintenance until it answers again.",
        )
        void fleet.mutate()
        return
      }
      setError(refusal(err))
      const reason = err instanceof ApiError ? err.diagnostics?.reason : undefined
      setForceable(!!reason && !!REASON_TEXT[reason]?.force && action !== "restart-dataplane")
    } finally {
      setBusy(false)
    }
  }

  return (
    <Card data-power>
      <CardHeader>
        <CardTitle>{t("Power")}</CardTitle>
        <CardDescription>Each stops traffic; the router&apos;s name is asked before it is sent, and every attempt is in the audit log.</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {canOperate === false && <GrantNote account={access?.account ?? "prisma-web"} />}
        {restartBroken && (
          <p className="text-sm text-amber-800 dark:text-amber-200" data-restart-broken>
            This router&apos;s Prisma cannot restart the dataplane through its API (prismarouting #564): 0.149.25 and 0.149.26 leave
            the router off the network until it reboots, 0.149.27 refuses it, 0.149.28 and 0.149.29 never start it, and 0.149.30
            brings the dataplane up with its interfaces renamed, which takes the router off the network. The restart is offered from
            0.149.32.
          </p>
        )}
        <div className="flex flex-wrap gap-2">
          <Button variant="outline" disabled={canOperate === false || restartBroken} onClick={() => open("restart-dataplane")}>
            <RefreshCwIcon /> Restart the dataplane
          </Button>
          <Button variant="outline" disabled={canOperate === false} onClick={() => open("reboot")}>
            <RotateCcwIcon /> Reboot
          </Button>
          {canSchedule && (
            <Button variant="outline" disabled={canOperate === false} onClick={() => open("reboot-at")}>
              <CalendarClockIcon /> Reboot at…
            </Button>
          )}
          <Button variant="outline" className="text-destructive" disabled={canOperate === false} onClick={() => open("shutdown")}>
            <PowerIcon /> Shut down
          </Button>
        </div>
      </CardContent>
      <ConfirmByName
        open={action !== null}
        onOpenChange={(o) => !o && setAction(null)}
        title={action ? `${ACTIONS[action].title}?` : ""}
        does={action ? ACTIONS[action].does : ""}
        name={name}
        typed={typed}
        setTyped={setTyped}
        action={action ? ACTIONS[action].title : ""}
        busy={busy}
        error={error}
        extra={
          action === "reboot-at" ? (
            <div className="grid gap-1" data-reboot-at>
              <Label htmlFor="reboot-at" className="text-sm">
                {t("When")}
              </Label>
              <Input id="reboot-at" value={at} onChange={(e) => setAt(e.target.value)} maxLength={40} placeholder={t("04:00, tomorrow 03:00, in 2 hours")} />
              <p className="text-muted-foreground text-xs">{at.trim() && atProblem ? atProblem : `In the router's own time, as ${MOMENT_EXAMPLES}.`}</p>
            </div>
          ) : (
            forceable && (
              <label className="flex items-center gap-2 text-sm">
                <Switch checked={force} onCheckedChange={setForce} aria-label={t("Go on anyway")} /> Go on anyway
              </label>
            )
          )
        }
        blocked={!!atProblem}
        onConfirm={() => void run()}
      />
    </Card>
  )
}

function ConfirmByName({
  open,
  onOpenChange,
  title,
  does,
  name,
  typed,
  setTyped,
  action,
  onConfirm,
  busy,
  error,
  extra,
  blocked = false,
}: {
  open: boolean
  onOpenChange: (o: boolean) => void
  title: string
  does: string
  name: string
  typed: string
  setTyped: (v: string) => void
  action: string
  onConfirm: () => void
  busy?: boolean
  error?: string | null
  extra?: React.ReactNode
  /** Something else in the dialog is not ready (a moment that does not read). */
  blocked?: boolean
}) {
  const { t } = useT()
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{does}</DialogDescription>
        </DialogHeader>
        <div className="grid gap-1">
          <Label htmlFor="confirm-name" className="text-sm">
            Type <span className="font-mono">{name}</span> to confirm
          </Label>
          <Input id="confirm-name" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" className="font-mono" />
        </div>
        {error && (
          <p className="text-destructive text-sm" role="alert">
            {error}
          </p>
        )}
        {extra}
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t("Cancel")}
          </Button>
          <Button variant="destructive" disabled={busy || blocked || typed.trim() !== name} onClick={onConfirm}>
            {busy && <Loader2Icon className="animate-spin" />} {action}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
