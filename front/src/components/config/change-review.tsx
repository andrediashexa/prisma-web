"use client"

import { useEffect, useRef, useState } from "react"
import { useSWRConfig } from "swr"
import { toast } from "sonner"
import { CheckCircle2Icon, Loader2Icon, RotateCcwIcon, ShieldAlertIcon, XCircleIcon } from "lucide-react"

import { DiagnosticsList } from "@/components/config/diagnostics"
import { DiffView } from "@/components/config/diff-view"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import { useFleetStatus } from "@/hooks/use-routers"
import { api, ApiError, errorMessage } from "@/lib/api"
import { LIVE_TUNING_SAFE_FROM, liveTuningTouched, releaseAtLeast, SCHEDULE_FROM } from "@/lib/release"
import { tx } from "@/lib/i18n"
import { MOMENT_EXAMPLES, momentProblem } from "@/lib/schedule"
import {
  routerApi,
  type CheckResponse,
  type CommitResponse,
  type CompareResponse,
  type EditResponse,
  type OpenCandidateResponse,
} from "@/lib/types"
import type { EditBlock } from "@/lib/vty"
import { useT } from "@/components/i18n-provider"

const GATES = [
  { key: "remap", ack: "acknowledge_remap", text: tx("I understand that subscribers will change public address or port block.") },
  { key: "cutoff", ack: "acknowledge_cutoff", text: tx("I understand that the prefix carrying this session will no longer be advertised.") },
  { key: "diverge", ack: "acknowledge_diverge", text: tx("I understand that these pools will be mapped differently from the HA peer.") },
] as const

type Gate = (typeof GATES)[number]["key"]

/** Opens a candidate and applies the edits. Closes the candidate if the VTY rejects a line. */
export async function prepareCandidate(routerId: string, edits: EditBlock[]) {
  const c = await api.post<OpenCandidateResponse>(routerApi(routerId, "/config/candidates"))
  try {
    for (const e of edits) {
      if (e.lines.length === 0) continue
      await api.post<EditResponse>(routerApi(routerId, `/config/candidates/${c.candidate_id}/edit`), e)
    }
    return c.candidate_id
  } catch (err) {
    await discardCandidate(routerId, c.candidate_id)
    throw err
  }
}

export async function discardCandidate(routerId: string, cid: string) {
  await api.delete(routerApi(routerId, `/config/candidates/${cid}`)).catch(() => {})
}

/**
 * Review of a change before commit: diff, `commit check`, acknowledgments
 * required by the VTY and commit options. Closing without applying discards the candidate.
 */
export function ChangeReview({
  routerId,
  candidateId,
  title,
  defaultComment = "",
  onClose,
  onCommitted,
  onStale,
  keepCandidateOnCancel = false,
  staged = [],
}: {
  routerId: string
  candidateId: string | null
  title: string
  defaultComment?: string
  onClose: () => void
  onCommitted?: (r: CommitResponse) => void
  /** The configuration editor keeps the candidate open when going back. */
  keepCandidateOnCancel?: boolean
  /** The running configuration moved since the candidate was opened: reopen and apply the same lines again (#10). */
  onStale?: () => void
  /** The lines the box staged for typed edits (SetConfig / DeleteConfig, #46), shown as their preview. */
  staged?: { path: string[]; lines: string[] }[]
}) {
  const { t } = useT()
  const { mutate } = useSWRConfig()
  const [compare, setCompare] = useState<CompareResponse | null>(null)
  const [check, setCheck] = useState<CheckResponse | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [acks, setAcks] = useState<Record<Gate, boolean>>({ remap: false, cutoff: false, diverge: false })
  const [comment, setComment] = useState(defaultComment)
  const [confirmed, setConfirmed] = useState(true)
  const [minutes, setMinutes] = useState("5")
  // `commit at <when>` (Prisma 0.159.0, #117): the router applies it by itself, as it is.
  const release = useFleetStatus().data?.find((r) => r.id === routerId)?.version?.release
  const [later, setLater] = useState(false)
  // A system cpu or memory commit on a live box before Prisma 0.161.16 could hand the management
  // card to the dataplane (#158): said, and acknowledged before Apply.
  const [tuning, setTuning] = useState<string[]>([])
  const [tuningAck, setTuningAck] = useState(false)
  const tuningRisk = !releaseAtLeast(release, LIVE_TUNING_SAFE_FROM)
  const [at, setAt] = useState("")
  const [committing, setCommitting] = useState(false)
  const [commitError, setCommitError] = useState<ApiError | Error | null>(null)
  // A refused commit (a gate, the syslog-disable guard of #31) is shown where the user looks.
  const errorRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (commitError) errorRef.current?.scrollIntoView({ block: "nearest" })
  }, [commitError])
  // A new candidate is a new review: nothing carries over from the previous one
  // (adjusted while rendering, as React recommends for state derived from a prop).
  const [reviewed, setReviewed] = useState(candidateId)
  if (candidateId !== reviewed) {
    setReviewed(candidateId)
    setCompare(null)
    setCheck(null)
    setLoadError(null)
    setCommitError(null)
    setAcks({ remap: false, cutoff: false, diverge: false })
    setLater(false)
    setAt("")
    setTuning([])
    setTuningAck(false)
  }

  useEffect(() => {
    if (!candidateId) return
    let cancelled = false
    const base = routerApi(routerId, `/config/candidates/${candidateId}`)
    Promise.all([api.get<CompareResponse>(`${base}/compare`), api.post<CheckResponse>(`${base}/check`)])
      .then(([cmp, chk]) => {
        if (cancelled) return
        setCompare(cmp)
        setCheck(chk)
      })
      .catch((err) => !cancelled && setLoadError(errorMessage(err)))
    return () => {
      cancelled = true
    }
  }, [routerId, candidateId])

  useEffect(() => {
    if (!candidateId || !tuningRisk) return
    let cancelled = false
    type Tree = { instances: { path: string[]; lines: { text: string }[] }[] }
    Promise.all([api.get<Tree>(routerApi(routerId, "/config/tree")), api.get<Tree>(routerApi(routerId, `/config/tree?candidate=${candidateId}`))])
      .then(([running, cand]) => !cancelled && setTuning(liveTuningTouched(running.instances, cand.instances)))
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [routerId, candidateId, tuningRisk])

  async function cancel() {
    if (candidateId && !keepCandidateOnCancel) await discardCandidate(routerId, candidateId)
    onClose()
  }

  async function commit() {
    if (!candidateId) return
    setCommitting(true)
    setCommitError(null)
    try {
      const body: Record<string, unknown> = scheduling
        ? { comment, at: at.trim() }
        : {
            comment,
            confirmed_minutes: confirmed ? Number(minutes) : 0,
          }
      if (!scheduling) for (const g of GATES) body[g.ack] = acks[g.key]
      const r = await api.post<CommitResponse>(routerApi(routerId, `/config/candidates/${candidateId}/commit`), body)
      toast.success(
        scheduling
          ? t("Scheduled: {what}. The router applies it by itself; it is listed under Scheduled until then.", { what: r.output.trim() || at.trim() })
          : confirmed
            ? t("Applied ({revision}). Confirm within {m} min, or Prisma rolls it back on its own.", { revision: r.revision, m: minutes })
            : t("Applied ({revision}).", { revision: r.revision }),
      )
      // Anything that reads from this router may have changed.
      await mutate((key) => typeof key === "string" && key.startsWith(routerApi(routerId, "")))
      onCommitted?.(r)
      onClose()
    } catch (err) {
      setCommitError(err as Error)
    } finally {
      setCommitting(false)
    }
  }

  const gates = check ? GATES.filter((g) => check[g.key].length > 0) : []
  const gatesOk = gates.every((g) => acks[g.key])
  // A scheduled change is applied as it is: no confirm window, no acknowledgement to give.
  const offerLater = releaseAtLeast(release, SCHEDULE_FROM) && gates.length === 0
  const scheduling = later && offerLater
  const atProblem = scheduling ? momentProblem(at, t) : null
  const canCommit = !!check?.passed && !!compare?.changed && gatesOk && (tuning.length === 0 || tuningAck) && !committing && !atProblem

  return (
    <Dialog open={!!candidateId} onOpenChange={(o) => !o && !committing && cancel()}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{t(title)}</DialogTitle>
          <DialogDescription>{t("Review what changes on the router before applying.")}</DialogDescription>
        </DialogHeader>

        <div className="max-h-[65vh] space-y-4 overflow-y-auto">
          {loadError && <p className="text-destructive text-sm">{loadError}</p>}
          {!loadError && (!compare || !check) && <Skeleton className="h-40 w-full" />}

          {compare && (
            <section className="space-y-2">
              <h3 className="text-sm font-medium">{t("What changes")}</h3>
              {compare.changed ? (
                <DiffView diff={compare.diff} />
              ) : (
                <p className="text-muted-foreground text-sm">{t("Nothing changes compared to the running configuration.")}</p>
              )}
            </section>
          )}

          {staged.some((s) => s.lines.length > 0) && (
            <section className="space-y-2" data-testid="typed-staged">
              <h3 className="text-sm font-medium">{t("Lines the router wrote for the typed changes")}</h3>
              {staged
                .filter((s) => s.lines.length > 0)
                .map((s, n) => (
                  <div key={n} className="bg-muted/40 rounded-md border px-3 py-2">
                    <p className="text-muted-foreground font-mono text-xs">{s.path.length ? s.path.join(" › ") : "top"}</p>
                    <pre className="overflow-x-auto font-mono text-xs leading-5">{s.lines.join("\n")}</pre>
                  </div>
                ))}
            </section>
          )}

          {check && (
            <section className="space-y-2">
              <h3 className="flex items-center gap-2 text-sm font-medium">
                {t("Validation (commit check)")}
                {check.passed ? (
                  <span className="flex items-center gap-1 text-emerald-700 dark:text-emerald-300">
                    <CheckCircle2Icon className="size-4" /> {t("passed")}
                  </span>
                ) : (
                  <span className="text-destructive flex items-center gap-1">
                    <XCircleIcon className="size-4" /> {t("failed")}
                  </span>
                )}
              </h3>
              <DiagnosticsList items={check.diagnostics} />
              {check.diagnostics.length === 0 && check.output && (
                <p className="text-muted-foreground font-mono text-xs">{check.output}</p>
              )}
            </section>
          )}

          {tuning.length > 0 && (
            <section className="space-y-3 rounded-lg border border-red-500/40 bg-red-500/10 p-3" data-live-tuning>
              <h3 className="flex items-center gap-2 text-sm font-medium text-red-900 dark:text-red-200">
                <ShieldAlertIcon className="size-4" /> {t("This change can cost the router its management")}
              </h3>
              <p className="text-sm">
                {t("On a router running Prisma before 0.161.16, committing {modes} while the dataplane runs can hand the management card to the dataplane, and the router stops answering on it. Upgrade the router first, or make this change at a window with console access.", { modes: tuning.join(", ") })}
              </p>
              <label className="flex items-start gap-3 text-sm">
                <Switch checked={tuningAck} onCheckedChange={setTuningAck} className="mt-0.5" aria-label={t("I understand the risk")} />
                <span>{t("I understand the risk")}</span>
              </label>
            </section>
          )}

          {gates.length > 0 && (
            <section className="space-y-3 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3">
              <h3 className="flex items-center gap-2 text-sm font-medium text-amber-900 dark:text-amber-200">
                <ShieldAlertIcon className="size-4" /> {t("This change requires acknowledgment")}
              </h3>
              {gates.map((g) => (
                <label key={g.key} className="flex items-start gap-3 text-sm">
                  <Switch
                    checked={acks[g.key]}
                    onCheckedChange={(v) => setAcks((a) => ({ ...a, [g.key]: v }))}
                    className="mt-0.5"
                  />
                  <span>
                    {t(g.text)}
                    <span className="text-muted-foreground mt-1 block font-mono text-xs">{check![g.key].join(", ")}</span>
                  </span>
                </label>
              ))}
            </section>
          )}

          {check?.passed && compare?.changed && (
            <section className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Field>
                <FieldLabel htmlFor="commit-comment">{t("Comment")}</FieldLabel>
                <Input id="commit-comment" value={comment} onChange={(e) => setComment(e.target.value)} maxLength={200} placeholder={t("What and why")} />
              </Field>
              {offerLater && (
                <Field className="sm:col-span-2" data-apply-later>
                  <FieldLabel>{t("When")}</FieldLabel>
                  <div className="flex flex-wrap items-center gap-3">
                    <label className="flex items-center gap-2 text-sm">
                      <Switch checked={later} onCheckedChange={setLater} aria-label={t("Apply later")} /> {t("Apply later")}
                    </label>
                    {later && (
                      <Input
                        aria-label={t("Apply at")}
                        className="w-64"
                        value={at}
                        onChange={(e) => setAt(e.target.value)}
                        maxLength={40}
                        placeholder="04:00, tomorrow 03:00, in 2 hours"
                        aria-invalid={!!atProblem && at.trim() !== ""}
                      />
                    )}
                  </div>
                  <FieldDescription>
                    {later
                      ? at.trim() && atProblem
                        ? atProblem
                        : t("In the router's own time, as {examples}. The router applies the change as it is, by itself, with no confirm window; it refuses it then if the configuration changed meanwhile. The comment stays in prisma-web's change log.", { examples: MOMENT_EXAMPLES })
                      : t("Now, or at a moment the router carries out by itself.")}
                  </FieldDescription>
                </Field>
              )}
              <Field>
                <FieldLabel>{t("Commit confirmed")}</FieldLabel>
                <div className="flex items-center gap-3">
                  <Switch checked={confirmed && !scheduling} onCheckedChange={setConfirmed} disabled={scheduling} aria-label={t("Commit confirmed")} />
                  <Select value={minutes} onValueChange={setMinutes} disabled={!confirmed || scheduling}>
                    <SelectTrigger className="w-32">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {["1", "2", "5", "10", "15", "30"].map((m) => (
                        <SelectItem key={m} value={m}>
                          {m} min
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
                <FieldDescription>
                  {scheduling
                    ? t("Not with a scheduled change: nobody would be there to confirm it.")
                    : confirmed
                      ? t("If you lose access, Prisma rolls the change back on its own.")
                      : t("The change takes effect immediately.")}
                </FieldDescription>
              </Field>
            </section>
          )}

          {commitError && (
            <div ref={errorRef} role="alert" className="border-destructive/40 bg-destructive/5 space-y-2 rounded-lg border p-3">
              <p className="text-destructive text-sm font-medium">{commitError.message}</p>
              {commitError instanceof ApiError && commitError.diagnostics?.items && (
                <DiagnosticsList items={commitError.diagnostics.items} />
              )}
              {commitError instanceof ApiError && commitError.code === "candidate_stale" && onStale && (
                <Button size="sm" onClick={onStale}>
                  <RotateCcwIcon /> {t("Reopen and apply again")}
                </Button>
              )}
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={cancel} disabled={committing}>
            {keepCandidateOnCancel ? t("Back") : t("Discard")}
          </Button>
          <Button onClick={commit} disabled={!canCommit}>
            {committing && <Loader2Icon className="animate-spin" />}
            {scheduling
              ? at.trim() && !atProblem
                ? t("Schedule for {at}", { at: at.trim() })
                : t("Schedule")
              : confirmed && check?.passed
                ? t("Apply (confirm within {m} min)", { m: minutes })
                : t("Apply")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
