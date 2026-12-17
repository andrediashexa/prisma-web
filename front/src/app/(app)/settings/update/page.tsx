"use client"

import { useEffect, useRef, useState } from "react"
import useSWR from "swr"
import { CheckCircle2Icon, CircleIcon, Loader2Icon, TriangleAlertIcon, XCircleIcon } from "lucide-react"

import { PageHeader } from "@/components/page-header"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { useMe } from "@/hooks/use-me"
import { api, errorMessage, fetcher } from "@/lib/api"
import { readEvents } from "@/lib/sse"
import {
  DOWNTIME,
  isTerminal,
  lastPhase,
  outcomeFailed,
  PHASE_LABEL,
  putStep,
  releaseKind,
  requestError,
  sameVersion,
  type Releases,
  type ReleaseInfo,
  type Step,
  type UpdateStatus,
} from "@/lib/self-update"
import { hasRole } from "@/lib/types"
import { useT } from "@/components/i18n-provider"

/**
 * prisma-web's own update (#103): the version installed, the newer releases with their notes, and
 * an update handed to the updater. Every user sees the versions; a global administrator starts an
 * update with the version typed and the password.
 */
export default function UpdatePage() {
  const { t } = useT()
  const { data: me } = useMe()
  const admin = hasRole(me, "admin")
  const releases = useSWR<Releases>("/system/releases", fetcher)
  const current = useSWR<{ updater: boolean; busy: boolean; last: UpdateStatus | null }>("/system/update", fetcher)
  const [chosen, setChosen] = useState<ReleaseInfo | null>(null)
  const [watching, setWatching] = useState<string | null>(null)

  // An update running when the page opens (or reopens after the restart) is followed again.
  const last = current.data?.last
  const following = watching ?? (last && !isTerminal(lastPhase(last)) ? last.id : null)

  return (
    <>
      <PageHeader title={t("Update")} description={t("prisma-web's own version. The Prisma routers are upgraded from each router's System page.")} />
      <Card className="max-w-3xl" data-installed>
        <CardHeader>
          <CardTitle>
            {t("Installed:")} <span className="font-mono" data-installed-version>{releases.data?.installed ?? "…"}</span>
          </CardTitle>
          <CardDescription>
            {current.data && !current.data.updater ? (
              <span className="text-amber-600 dark:text-amber-400" data-updater-absent>
                {t("The updater is not running: an update is done by hand (docs/deploy.md).")}
              </span>
            ) : (
              t("An update is checked, backed up and rolled back by the updater if the new version does not answer.")
            )}
          </CardDescription>
        </CardHeader>
      </Card>
      {following ? (
        <Progress id={following} installed={releases.data?.installed} onFinished={() => void current.mutate()} />
      ) : (
        last && outcomeFailed(lastPhase(last)) && <Outcome s={last} />
      )}
      <Card className="max-w-3xl" data-releases>
        <CardHeader>
          <CardTitle>{t("Newer releases")}</CardTitle>
          <CardDescription>{t("Minor versions are releases; patch versions are published as pre-releases. An update only goes forward.")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          {!releases.data ? (
            <Loader2Icon className="animate-spin" />
          ) : !releases.data.reachable ? (
            <p className="flex gap-2 text-sm text-amber-600 dark:text-amber-400" data-releases-unreachable>
              <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" />
              {t("GitHub cannot be reached, so whether a newer release exists is not known: {error}", { error: releases.data.error })}
            </p>
          ) : releases.data.releases.length === 0 ? (
            <p className="text-muted-foreground text-sm" data-up-to-date>
              {t("{version} is the newest release.", { version: releases.data.installed })}
            </p>
          ) : (
            releases.data.releases.map((r) => (
              <section key={r.tag} className="space-y-2 rounded-md border p-3" data-release={r.tag}>
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium">{r.name || r.tag}</span>
                  {r.prerelease ? <Badge variant="secondary">{t("pre-release (patch)")}</Badge> : <Badge>{t("release ({kind})", { kind: releaseKind(r.tag) })}</Badge>}
                  <span className="text-muted-foreground text-xs">{r.published_at.slice(0, 10)}</span>
                  {admin && (
                    <Button size="sm" className="ml-auto" disabled={!!following || current.data?.busy || !current.data?.updater} onClick={() => setChosen(r)}>
                      {t("Update to {version}", { version: r.tag })}
                    </Button>
                  )}
                </div>
                <pre className="text-muted-foreground max-h-64 overflow-y-auto text-xs whitespace-pre-wrap">{r.body}</pre>
              </section>
            ))
          )}
          {!admin && releases.data?.releases.length ? <p className="text-muted-foreground text-xs">{t("Only a global administrator can start an update.")}</p> : null}
        </CardContent>
      </Card>
      <StartDialog
        release={chosen}
        onClose={() => setChosen(null)}
        onStarted={(id) => {
          setChosen(null)
          setWatching(id)
        }}
      />
    </>
  )
}

function StartDialog({ release, onClose, onStarted }: { release: ReleaseInfo | null; onClose: () => void; onStarted: (id: string) => void }) {
  const { t } = useT()
  const [typed, setTyped] = useState("")
  const [password, setPassword] = useState("")
  const [error, setError] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const [shown, setShown] = useState<string | null>(null)
  if ((release?.tag ?? null) !== shown) {
    setShown(release?.tag ?? null)
    setTyped("")
    setPassword("")
    setError(null)
  }
  const version = release?.tag ?? ""
  const why = requestError(version, typed, password)

  async function start() {
    setPending(true)
    setError(null)
    try {
      const r = await api.post<{ id: string }>("/system/update", { version, confirm: typed.trim(), password })
      onStarted(r.id)
    } catch (err) {
      setError(errorMessage(err))
    } finally {
      setPending(false)
    }
  }

  return (
    <Dialog open={!!release} onOpenChange={(o) => !o && onClose()}>
      <DialogContent data-update-dialog>
        <DialogHeader>
          <DialogTitle>{t("Update prisma-web to {version}", { version })}</DialogTitle>
          <DialogDescription>{t(DOWNTIME)}</DialogDescription>
        </DialogHeader>
        <p className="text-muted-foreground text-sm">
          {t("The release and its signatures are checked and the database is backed up first; if {version} does not answer within 3 minutes, the backup and the current version are put back.", { version })}
        </p>
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="update-version">{t("Type {version} to confirm", { version })}</FieldLabel>
            <Input id="update-version" autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder={version} />
          </Field>
          <Field>
            <FieldLabel htmlFor="update-password">{t("Your password")}</FieldLabel>
            <Input id="update-password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />
          </Field>
          {error && <FieldError data-update-error>{error}</FieldError>}
        </FieldGroup>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>
            {t("Cancel")}
          </Button>
          <Button disabled={!!why || pending} onClick={start}>
            {pending && <Loader2Icon className="animate-spin" />}
            {t("Update")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function StepIcon({ s, current }: { s: Step; current: boolean }) {
  if (s.phase === "done") return <CheckCircle2Icon className="size-4 text-emerald-600" />
  if (s.phase === "refused" || s.phase === "failed" || s.phase === "rolled_back") return <XCircleIcon className="text-destructive size-4" />
  if (current) return <Loader2Icon className="size-4 animate-spin" />
  return <CircleIcon className="text-muted-foreground size-4" />
}

function Steps({ steps }: { steps: Step[] }) {
  const { t } = useT()
  return (
    <ol className="space-y-2" data-update-steps>
      {steps.map((s, i) => (
        <li key={i} className="flex gap-2 text-sm" data-update-phase={s.phase}>
          <StepIcon s={s} current={i === steps.length - 1 && !isTerminal(s.phase)} />
          <div>
            <span className="font-medium">{PHASE_LABEL[s.phase] ? t(PHASE_LABEL[s.phase]) : s.phase}</span>
            <span className="text-muted-foreground ml-2 text-xs">{s.at.slice(11, 19)}</span>
            {s.message && <p className="text-muted-foreground text-xs">{s.message}</p>}
          </div>
        </li>
      ))}
    </ol>
  )
}

/** An update that ended badly, with its reason. */
function Outcome({ s }: { s: UpdateStatus }) {
  const { t } = useT()
  return (
    <Card className="border-destructive/50 max-w-3xl" data-update-outcome={lastPhase(s)}>
      <CardHeader>
        <CardTitle>
          {t("The update to {version} was {outcome}", { version: s.version, outcome: t(PHASE_LABEL[lastPhase(s)!]).toLowerCase() })}
        </CardTitle>
        <CardDescription>{t("Asked for by {user}.", { user: s.user })}</CardDescription>
      </CardHeader>
      <CardContent>
        <Steps steps={s.steps} />
      </CardContent>
    </Card>
  )
}

/**
 * The phases as they come. The stream breaks while back restarts: it is opened again from the last
 * phase received (Last-Event-ID) until the update ends; then, done, the page waits for the new
 * version to answer and reloads into it.
 */
function Progress({ id, installed, onFinished }: { id: string; installed?: string; onFinished: () => void }) {
  const { t } = useT()
  const [steps, setSteps] = useState<Step[]>([])
  const [lost, setLost] = useState(false)
  const count = useRef(0)
  const finished = useRef(onFinished)
  useEffect(() => {
    finished.current = onFinished
  }, [onFinished])

  useEffect(() => {
    let stop = false
    const ctl = new AbortController()
    ;(async () => {
      let phase: string | undefined
      while (!stop && !isTerminal(phase as Step["phase"])) {
        try {
          const headers: Record<string, string> = count.current > 0 ? { "Last-Event-ID": String(count.current - 1) } : {}
          const res = await fetch(`/api/system/update/${id}`, { credentials: "same-origin", headers, signal: ctl.signal })
          if (!res.ok) throw new Error(String(res.status))
          setLost(false)
          await readEvents(res, (_, data) => {
            const step = JSON.parse(data) as Step
            const at = count.current
            count.current += 1
            phase = step.phase
            setSteps((xs) => putStep(xs, at, step))
          })
        } catch {
          if (stop) return
          setLost(true)
        }
        if (!isTerminal(phase as Step["phase"])) await new Promise((r) => setTimeout(r, 2000))
      }
      if (stop) return
      finished.current()
      if (phase === "done") {
        // The new back end answers: reload into the new front end.
        for (let i = 0; i < 90 && !stop; i++) {
          const h = await fetch("/api/health").then((r) => r.json()).catch(() => null)
          if (h?.version && installed && !sameVersion(h.version, installed)) {
            window.location.reload()
            return
          }
          await new Promise((r) => setTimeout(r, 2000))
        }
      }
    })()
    return () => {
      stop = true
      ctl.abort()
    }
  }, [id, installed])

  const phase = steps[steps.length - 1]?.phase
  return (
    <Card className="max-w-3xl" data-update-progress={phase ?? "requested"}>
      <CardHeader>
        <CardTitle>{t("Updating")}</CardTitle>
        <CardDescription>{t(DOWNTIME)}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {steps.length === 0 ? <Loader2Icon className="animate-spin" /> : <Steps steps={steps} />}
        {lost && !isTerminal(phase) && (
          <p className="text-muted-foreground text-xs" data-update-reconnecting>
            {t("The connection was lost while the back end restarts: reconnecting…")}
          </p>
        )}
        {phase === "done" && <p className="text-sm">{t("Loading the new version…")}</p>}
      </CardContent>
    </Card>
  )
}
