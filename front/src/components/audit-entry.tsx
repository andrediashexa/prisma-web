"use client"

import Link from "next/link"

import { AuditActionBadge } from "@/components/audit-action"
import { DiagnosticsList } from "@/components/config/diagnostics"
import { DiffView } from "@/components/config/diff-view"
import { Badge } from "@/components/ui/badge"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { changesOf, describeEntry, leftover } from "@/lib/audit-describe"
import { formatDateTime, formatRelative } from "@/lib/format"
import type { AuditEntry, Diagnostic } from "@/lib/types"
import { useT } from "@/components/i18n-provider"

const show = (v: unknown) => (v === null || v === undefined || v === "" ? "∅" : typeof v === "object" ? JSON.stringify(v) : String(v))

/**
 * What exactly an entry of the change log did (#119): a sentence, then who, when, from where, on
 * which router and whether it worked; the facts it recorded, an edit's before and after, a
 * change's diff, the router's refusal, and everything else recorded.
 */
export function AuditEntryBody({ entry, withSentence = true }: { entry: AuditEntry; withSentence?: boolean }) {
  const { t } = useT()
  const d = describeEntry(entry, t)
  const changes = changesOf(entry.details)
  const diff = typeof entry.details.diff === "string" ? entry.details.diff : null
  const diags = Array.isArray(entry.details.diagnostics) ? (entry.details.diagnostics as Diagnostic[]) : []
  const rest = leftover(entry.details, d.used)
  const facts: [string, React.ReactNode][] = [
    [t("When"), `${formatDateTime(entry.at)} (${formatRelative(entry.at)})`],
    [t("Who"), entry.username ?? "—"],
    ...(entry.ip ? ([[t("From"), <span key="ip" className="font-mono">{entry.ip}</span>]] as [string, React.ReactNode][]) : []),
    ...(entry.router_id && entry.target
      ? ([[t("Router"), <Link key="r" href={`/routers/${entry.router_id}`} className="underline-offset-2 hover:underline">{entry.target}</Link>]] as [string, React.ReactNode][])
      : []),
    [t("Result"), entry.success ? t("done") : <span key="f" className="text-destructive font-medium">{t("failed")}</span>],
    ...d.facts,
  ]
  return (
    <div className="space-y-4 text-sm" data-audit-entry={entry.id}>
      {withSentence && (
        <p className="text-base" data-audit-sentence>
          {d.sentence}
        </p>
      )}
      <dl className="grid grid-cols-1 gap-x-6 gap-y-1.5 sm:grid-cols-[max-content_1fr]" data-audit-facts>
        {facts.map(([k, v]) => (
          <div key={k} className="contents" data-audit-fact={k}>
            <dt className="text-muted-foreground">{k}</dt>
            <dd className="break-words">{v}</dd>
          </div>
        ))}
      </dl>
      {changes.length > 0 && (
        <div className="grid gap-1.5" data-audit-changes>
          {changes.map(([field, { from, to }]) => (
            <div key={field} className="flex flex-wrap items-center gap-2 font-mono text-xs">
              <span className="text-muted-foreground w-28">{field}</span>
              <span className="bg-destructive/10 text-destructive rounded px-1.5 py-0.5 line-through">{show(from)}</span>
              <span className="text-muted-foreground">→</span>
              <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-emerald-700 dark:text-emerald-300">{show(to)}</span>
            </div>
          ))}
        </div>
      )}
      {diags.length > 0 && <DiagnosticsList items={diags} />}
      {diff && (
        <div className="space-y-1" data-audit-diff>
          <div className="text-muted-foreground text-xs">{t("What changed in the configuration")}</div>
          <DiffView diff={diff} />
        </div>
      )}
      {Object.keys(rest).length > 0 && (
        <details data-audit-rest>
          <summary className="text-muted-foreground cursor-pointer text-xs">{t("Everything else recorded")}</summary>
          <pre className="bg-muted mt-2 overflow-x-auto rounded-md p-3 font-mono text-xs">{JSON.stringify(rest, null, 2)}</pre>
        </details>
      )}
      <div className="text-muted-foreground text-xs">
        #{entry.id} · {entry.action}
      </div>
    </div>
  )
}

/** The entry in a dialog, opened from the Recent activity widget (#119). */
export function AuditEntryDialog({ entry, onClose }: { entry: AuditEntry | null; onClose: () => void }) {
  const { t } = useT()
  return (
    <Dialog open={!!entry} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
        {entry && (
          <>
            <DialogHeader>
              <DialogTitle className="flex flex-wrap items-center gap-2">
                <AuditActionBadge action={entry.action} success={entry.success} />
                {entry.target && <Badge variant="outline" className="font-mono">{entry.target}</Badge>}
              </DialogTitle>
              <DialogDescription className="text-foreground text-base" data-audit-sentence>
                {describeEntry(entry, t).sentence}
              </DialogDescription>
            </DialogHeader>
            <AuditEntryBody entry={entry} withSentence={false} />
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}
