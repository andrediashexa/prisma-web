"use client"

import { Loader2Icon, PlayIcon, TriangleAlertIcon, Undo2Icon } from "lucide-react"

import { DiagnosticsList } from "@/components/config/diagnostics"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import type { useConfigChanges } from "@/hooks/use-config-changes"
import { cn } from "@/lib/utils"
import { useT } from "@/components/i18n-provider"

/** The changes staged with useConfigChanges, the VTY's refusal if any, and the way to the review. */
export function StagedChanges({ cc }: { cc: ReturnType<typeof useConfigChanges> }) {
  const { t } = useT()
  if (cc.changes.length === 0 && !cc.refusal) return null
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("Changes to review")}</CardTitle>
        <CardDescription>{t("Applied together to one candidate; nothing reaches the router before the review.")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-2">
        {cc.changes.map((e, n) => (
          <div key={n} data-staged className={cn("space-y-1 rounded-md border px-3 py-2 text-sm", cc.refusal?.change === e && "border-destructive")}>
            <div className="flex items-center gap-2">
              <span className="text-muted-foreground shrink-0 font-mono text-xs">{e.path.length ? e.path.join(" › ") : "top"}</span>
              <span className="min-w-0 font-mono break-words">{[...(e.shown ?? e.lines), ...(e.summary ?? [])].join(" ; ")}</span>
              {e.typed && (
                <Badge variant="outline" className="shrink-0 text-[10px]" title={t("Sent as fields (SetConfig / DeleteConfig); the router writes the lines")}>
                  {t("fields")}
                </Badge>
              )}
              <Button size="icon" variant="ghost" className="ml-auto size-7 shrink-0" aria-label={t("Drop this change")} onClick={() => cc.unstage(n)}>
                <Undo2Icon />
              </Button>
            </div>
            {e.warning && (
              <p className="flex items-start gap-1.5 text-xs text-amber-800 dark:text-amber-200">
                <TriangleAlertIcon className="mt-0.5 size-3.5 shrink-0" />
                {t(e.warning)}
              </p>
            )}
          </div>
        ))}
        {cc.refusal && (
          <div className="border-destructive/40 bg-destructive/5 space-y-2 rounded-lg border p-3">
            {/* Which change, and the VTY's own words: a peer-group still named by members says which (0.149.23). */}
            <p className="text-destructive text-sm font-medium" data-testid="refusal">
              {t("The VTY rejected a change: {change}", { change: cc.refusal.change.label })}
            </p>
            {cc.refusal.items.length > 0 ? (
              <DiagnosticsList items={cc.refusal.items} />
            ) : (
              <p className="text-destructive text-sm">{cc.refusal.message}</p>
            )}
          </div>
        )}
        {cc.changes.length > 0 && (
          <div className="flex gap-2 pt-2">
            <Button onClick={() => cc.review()} disabled={cc.preparing}>
              {cc.preparing ? <Loader2Icon className="animate-spin" /> : <PlayIcon />} {t("Review and apply ({n})", { n: cc.changes.length })}
            </Button>
            <Button variant="ghost" onClick={cc.clear}>
              {t("Discard all")}
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  )
}
