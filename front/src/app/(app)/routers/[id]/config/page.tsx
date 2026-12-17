"use client"

import { useParams } from "next/navigation"
import { useEffect, useRef, useState } from "react"
import useSWR from "swr"
import { toast } from "sonner"
import { FilePenLineIcon, HardDriveDownloadIcon, HistoryIcon, Loader2Icon, PlayIcon, RotateCcwIcon, Trash2Icon } from "lucide-react"

import { ChangeReview, discardCandidate } from "@/components/config/change-review"
import { DiagnosticsList } from "@/components/config/diagnostics"
import { EditWords } from "@/components/config/edit-words"
import { ConfigView } from "@/components/config/diff-view"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Textarea } from "@/components/ui/textarea"
import { useFleetStatus, useRouterAccess, useRouterRole } from "@/hooks/use-routers"
import { api, ApiError, errorMessage, fetcher } from "@/lib/api"
import { formatDateTime, formatTime } from "@/lib/format"
import {
  roleAtLeast,
  routerApi,
  type ConfigText,
  type Diagnostic,
  type EditResponse,
  type OpenCandidateResponse,
  type Revision,
} from "@/lib/types"
import { editWordsOffered } from "@/lib/edit-words"
import { parsePath } from "@/lib/vty"
import { useT } from "@/components/i18n-provider"

interface AppliedEdit {
  path: string[]
  lines: string[]
  diagnostics: Diagnostic[]
}

export default function ConfigPage() {
  const { t } = useT()
  const { id } = useParams<{ id: string }>()
  const { readOnly } = useRouterAccess(id)
  const myRole = useRouterRole(id)
  const canEdit = roleAtLeast(myRole, "operator") && !readOnly
  const { data: running, mutate: mutateRunning } = useSWR<ConfigText>(routerApi(id, "/config/running"), fetcher)
  const { data: revs } = useSWR<{ revisions: Revision[] }>(routerApi(id, "/config/revisions"), fetcher)
  const [candidate, setCandidate] = useState<OpenCandidateResponse | null>(null)
  const [opening, setOpening] = useState(false)
  const [saving, setSaving] = useState(false)
  const [askSave, setAskSave] = useState(false)
  /** What carries over from an expired (#11) or stale (#10) candidate into its replacement. */
  const [carried, setCarried] = useState<Carried>(NOTHING_CARRIED)

  // Don't leave an orphan candidate on Prisma when leaving the page.
  const open = useRef<string | null>(null)
  useEffect(() => {
    open.current = candidate?.candidate_id ?? null
  }, [candidate])
  useEffect(
    () => () => {
      if (open.current) void discardCandidate(id, open.current)
    },
    [id],
  )

  async function openCandidate(fromRevision?: number) {
    setOpening(true)
    try {
      const c = await api.post<OpenCandidateResponse>(
        routerApi(id, "/config/candidates"),
        fromRevision === undefined ? {} : { from_revision: fromRevision },
      )
      setCandidate(c)
      if (fromRevision !== undefined) toast.info(`Revision ${fromRevision} loaded into the candidate. Review and apply it to roll back to it.`)
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setOpening(false)
    }
  }

  /**
   * Opens a new candidate on the current running configuration and applies the
   * same lines again, in order: after Prisma closed an idle candidate (#11), or
   * when the configuration moved under it (#10). Nothing is committed: the new
   * diff goes through a new review. A line refused on the way stops there and
   * is shown like any edit refusal, with its lines back in the form.
   */
  async function reopen(edits: AppliedEdit[]) {
    const c = await api.post<OpenCandidateResponse>(routerApi(id, "/config/candidates"), {})
    const redone: AppliedEdit[] = []
    let next: Carried = { ...NOTHING_CARRIED }
    for (const e of edits) {
      try {
        const r = await api.post<EditResponse>(routerApi(id, `/config/candidates/${c.candidate_id}/edit`), { path: e.path, lines: e.lines })
        redone.push({ ...e, diagnostics: r.diagnostics })
      } catch (err) {
        const left = edits.length - redone.length - 1
        next = {
          applied: [],
          refusal: {
            message: errorMessage(err) + (left > 0 ? ` (${left} later edit(s) not applied yet)` : ""),
            items: err instanceof ApiError ? (err.diagnostics?.items ?? []) : [],
          },
          draft: { path: e.path.join(" / "), lines: e.lines.join("\n") },
        }
        break
      }
    }
    if (!next.refusal && edits.length) toast.success(`New candidate opened and ${edits.length} edit(s) applied again. Review the new diff.`)
    setCarried({ ...next, applied: redone })
    setCandidate(c)
  }

  async function save() {
    setSaving(true)
    try {
      const r = await api.post<{ output: string }>(routerApi(id, "/config/save"))
      toast.success(r.output || "Configuration saved")
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setSaving(false)
    }
  }

  if (candidate) {
    return (
      <CandidateEditor
        key={candidate.candidate_id}
        routerId={id}
        candidate={candidate}
        carried={carried}
        onReopen={reopen}
        onDone={async (committed) => {
          if (!committed) await discardCandidate(id, candidate.candidate_id)
          setCandidate(null)
          setCarried(NOTHING_CARRIED)
          await mutateRunning()
        }}
      />
    )
  }

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="text-muted-foreground flex items-center gap-2 text-sm">
          {t("Running configuration")}
          {running && <Badge variant="outline" className="font-mono">{running.revision}</Badge>}
        </div>
        {canEdit && (
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => setAskSave(true)} disabled={saving}>
              {saving ? <Loader2Icon className="animate-spin" /> : <HardDriveDownloadIcon />} Save for boot
            </Button>
            <Button onClick={() => openCandidate()} disabled={opening}>
              {opening ? <Loader2Icon className="animate-spin" /> : <FilePenLineIcon />} New change
            </Button>
          </div>
        )}
      </div>

      <Tabs defaultValue="running">
        <TabsList>
          <TabsTrigger value="running">{t("Running")}</TabsTrigger>
          <TabsTrigger value="revisions">
            <HistoryIcon /> Revisions {revs && `(${revs.revisions.length})`}
          </TabsTrigger>
        </TabsList>
        <TabsContent value="running" className="mt-4">
          {running ? <ConfigView text={running.text} className="max-h-[70vh]" /> : <Skeleton className="h-96 w-full" />}
        </TabsContent>
        <TabsContent value="revisions" className="mt-4">
          <Card className="py-0">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-16 pl-4">#</TableHead>
                  <TableHead>{t("When")}</TableHead>
                  <TableHead>{t("Comment")}</TableHead>
                  {canEdit && <TableHead className="w-40" />}
                </TableRow>
              </TableHeader>
              <TableBody>
                {!revs && (
                  <TableRow>
                    <TableCell colSpan={4}>
                      <Skeleton className="h-24 w-full" />
                    </TableCell>
                  </TableRow>
                )}
                {revs?.revisions.map((r) => (
                  <TableRow key={r.number}>
                    <TableCell className="pl-4 font-mono">{r.number}</TableCell>
                    <TableCell className="tabular-nums">{r.committed_at ? formatDateTime(r.committed_at) : "—"}</TableCell>
                    <TableCell className="font-mono text-xs">{r.comment || "—"}</TableCell>
                    {canEdit && (
                      <TableCell className="text-right">
                        {r.number > 0 && (
                          <Button variant="ghost" size="sm" onClick={() => openCandidate(r.number)} disabled={opening}>
                            {t("Roll back to this")}
                          </Button>
                        )}
                      </TableCell>
                    )}
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Card>
        </TabsContent>
      </Tabs>

      <AlertDialog open={askSave} onOpenChange={setAskSave}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("Save the running configuration?")}</AlertDialogTitle>
            <AlertDialogDescription>
              Writes the current configuration to the file Prisma loads at boot (<span className="font-mono">save</span>).
              Without this, applied changes are lost on the next reboot.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("Cancel")}</AlertDialogCancel>
            <AlertDialogAction onClick={save}>{t("Save")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}

type Refusal = { message: string; items: Diagnostic[] }

interface Carried {
  applied: AppliedEdit[]
  refusal: Refusal | null
  /** The edit refused while applying again, back in the form to fix. */
  draft: { path: string; lines: string } | null
}

const NOTHING_CARRIED: Carried = { applied: [], refusal: null, draft: null }

function isExpired(err: unknown) {
  return err instanceof ApiError && err.code === "candidate_expired"
}

function CandidateEditor({
  routerId,
  candidate,
  carried,
  onReopen,
  onDone,
}: {
  routerId: string
  candidate: OpenCandidateResponse
  carried: Carried
  onReopen: (edits: AppliedEdit[]) => Promise<void>
  onDone: (committed: boolean) => Promise<void>
}) {
  const { t } = useT()
  const base = routerApi(routerId, `/config/candidates/${candidate.candidate_id}`)
  const { data: text, mutate, error: textError } = useSWR<{ text: string }>(base, fetcher, { fallbackData: { text: candidate.text } })
  const [path, setPath] = useState(carried.draft?.path ?? "")
  const [lines, setLines] = useState(carried.draft?.lines ?? "")
  const [applying, setApplying] = useState(false)
  const [applied, setApplied] = useState<AppliedEdit[]>(carried.applied)
  const [expiredNow, setExpiredNow] = useState(false)
  // When the box closes the candidate if idle (Prisma 0.149.18); every edit moves it.
  const [expiresAt, setExpiresAt] = useState<string | null>(candidate.expires_at ?? null)
  const [reopening, setReopening] = useState(false)
  const expired = expiredNow || isExpired(textError)
  const [refusal, setRefusal] = useState<Refusal | null>(carried.refusal)
  const [reviewing, setReviewing] = useState(false)
  // `replace pattern` and `rename` (Prisma 0.151.13, #74): the release says, not the grammar.
  const editWords = editWordsOffered(useFleetStatus().data?.find((r) => r.id === routerId)?.version?.release)

  async function apply(e: React.FormEvent) {
    e.preventDefault()
    const body = { path: parsePath(path), lines: lines.split("\n").filter((l) => l.trim()) }
    if (body.lines.length === 0) return
    setApplying(true)
    setRefusal(null)
    try {
      const r = await api.post<EditResponse>(`${base}/edit`, body)
      setApplied((a) => [...a, { ...body, diagnostics: r.diagnostics }])
      if (r.expires_at) setExpiresAt(r.expires_at)
      setLines("")
    } catch (err) {
      if (isExpired(err)) {
        setExpiredNow(true)
        return
      }
      setRefusal({
        message: err instanceof Error ? err.message : "Rejected",
        items: err instanceof ApiError ? (err.diagnostics?.items ?? []) : [],
      })
    } finally {
      // Lines before the rejected one stay applied, so the text changes even on error.
      await mutate()
      setApplying(false)
    }
  }

  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2 text-sm">
          <Badge variant="secondary">{t("Candidate open")}</Badge>
          <span className="text-muted-foreground">
            based on revision <span className="font-mono">{candidate.base_revision}</span>. Nothing changes on the router until you apply.
            {expiresAt && <> Prisma closes it at {formatTime(expiresAt)} if left idle.</>}
          </span>
        </div>
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => onDone(false)}>
            <Trash2Icon /> Discard
          </Button>
          <Button onClick={() => setReviewing(true)} disabled={expired}>
            <PlayIcon /> Review and apply
          </Button>
        </div>
      </div>

      {expired && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-800 dark:text-amber-200">
          <span>
            {t("This change sat idle for over 25 minutes and Prisma closed it. Nothing was applied to the router.")}
            {applied.length > 0 && ` Your ${applied.length} edit(s) can be applied again on a new candidate.`}
          </span>
          <Button
            size="sm"
            disabled={reopening}
            onClick={async () => {
              setReopening(true)
              try {
                await onReopen(applied)
              } catch (err) {
                toast.error(errorMessage(err))
                setReopening(false)
              }
            }}
          >
            {reopening ? <Loader2Icon className="animate-spin" /> : <RotateCcwIcon />} Reopen{applied.length > 0 && " and apply again"}
          </Button>
        </div>
      )}

      <div className="grid grid-cols-1 gap-4 xl:grid-cols-5">
        <Card className="xl:col-span-2">
          <CardHeader>
            <CardTitle>{t("Edit")}</CardTitle>
            <CardDescription>{t("Lines are applied as if typed at the prompt, at the given level.")}</CardDescription>
          </CardHeader>
          <CardContent>
            <form onSubmit={apply} className="space-y-4">
              <Field>
                <FieldLabel htmlFor="edit-path">{t("Level")}</FieldLabel>
                <Input
                  id="edit-path"
                  value={path}
                  onChange={(e) => setPath(e.target.value)}
                  placeholder={t("nat / cgnat / pool RFC6598")}
                  className="font-mono"
                />
                <FieldDescription>{t("Empty means top level. Separate levels with “/”.")}</FieldDescription>
              </Field>
              <Field>
                <FieldLabel htmlFor="edit-lines">{t("Lines")}</FieldLabel>
                <Textarea
                  id="edit-lines"
                  value={lines}
                  onChange={(e) => setLines(e.target.value)}
                  placeholder={"block-size 512\nno shutdown"}
                  rows={6}
                  className="font-mono text-sm"
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) apply(e)
                  }}
                />
                <FieldDescription>{t("One per line. Ctrl+Enter applies.")}</FieldDescription>
              </Field>
              {refusal && (
                // Lines before the rejected one remain applied (VTY rule).
                <div className="border-destructive/40 bg-destructive/5 space-y-2 rounded-lg border p-3">
                  <p className="text-destructive text-sm font-medium">{t("The VTY rejected the change")}</p>
                  {refusal.items.length > 0 ? (
                    <DiagnosticsList items={refusal.items} />
                  ) : (
                    <p className="text-destructive text-sm">{refusal.message}</p>
                  )}
                </div>
              )}
              <Button type="submit" disabled={applying || !lines.trim()}>
                {applying && <Loader2Icon className="animate-spin" />}
                {t("Apply to candidate")}
              </Button>
            </form>

            {editWords && (
              <EditWords
                base={base}
                path={parsePath(path)}
                onApplied={async (e) => {
                  setApplied((a) => [...a, e])
                  await mutate()
                }}
              />
            )}

            {applied.length > 0 && (
              <div className="mt-6 space-y-3">
                <h3 className="text-sm font-medium">{t("Applied to this candidate")}</h3>
                <ol className="space-y-2">
                  {applied.map((a, i) => (
                    <li key={i} className="bg-muted/50 rounded-md border p-2 font-mono text-xs">
                      <div className="text-muted-foreground">{a.path.length ? a.path.join(" › ") : "(top)"}</div>
                      {a.lines.map((l, j) => (
                        <div key={j}>{l}</div>
                      ))}
                      {a.diagnostics.length > 0 && <DiagnosticsList items={a.diagnostics} className="mt-2 font-sans" />}
                    </li>
                  ))}
                </ol>
              </div>
            )}
          </CardContent>
        </Card>

        <Card className="xl:col-span-3">
          <CardHeader>
            <CardTitle>{t("Candidate")}</CardTitle>
            <CardDescription>{t("What show running-config will look like after the commit")}</CardDescription>
            <CardAction>
              <Badge variant="outline" className="font-mono">
                {candidate.candidate_id.slice(0, 8)}
              </Badge>
            </CardAction>
          </CardHeader>
          <CardContent>
            <ConfigView text={text?.text ?? ""} className="max-h-[65vh]" />
          </CardContent>
        </Card>
      </div>

      <ChangeReview
        routerId={routerId}
        candidateId={reviewing ? candidate.candidate_id : null}
        title={t("Apply change")}
        keepCandidateOnCancel
        onClose={() => setReviewing(false)}
        onCommitted={() => void onDone(true)}
        onStale={async () => {
          setReviewing(false)
          setReopening(true)
          try {
            await discardCandidate(routerId, candidate.candidate_id)
            await onReopen(applied)
          } catch (err) {
            toast.error(errorMessage(err))
            setReopening(false)
          }
        }}
      />
    </>
  )
}
