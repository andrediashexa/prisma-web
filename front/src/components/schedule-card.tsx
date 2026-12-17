"use client"

import { useState } from "react"
import useSWR from "swr"
import { toast } from "sonner"
import { CalendarClockIcon, Loader2Icon, XIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { useRouterRole } from "@/hooks/use-routers"
import { api, ApiError, errorMessage, fetcher } from "@/lib/api"
import { anyPending, pendingLine, type Schedule } from "@/lib/schedule"
import { roleAtLeast, routerApi } from "@/lib/types"
import { useT } from "@/components/i18n-provider"

/**
 * What the router will do by itself (Prisma 0.159.0, prismarouting #666, #117): a staged change
 * and a reboot, each at its moment, and who asked; each cancelled here. Cancelling a change is
 * an operator's, a reboot an administrator's, as scheduling them is. Not shown on a box before
 * 0.159.0 (the back answers 501), nor with `onlyPending` while nothing waits.
 */
export function ScheduleCard({ routerId, onlyPending = false }: { routerId: string; onlyPending?: boolean }) {
  const { t } = useT()
  const role = useRouterRole(routerId)
  const { data, error, mutate } = useSWR<Schedule>(routerApi(routerId, "/schedule"), fetcher, { refreshInterval: 30_000 })
  const [busy, setBusy] = useState<string | null>(null)
  if (error instanceof ApiError && error.status === 501) return null
  if (onlyPending && !anyPending(data)) return null

  async function cancel(target: "schedule_commit" | "schedule_reboot") {
    setBusy(target)
    try {
      const r = await api.post<{ output: string; command: string }>(routerApi(routerId, "/clear"), { target })
      toast.success(r.output || t("Done: {command}", { command: r.command }))
      await mutate()
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setBusy(null)
    }
  }

  const rows = [
    { kind: "commit" as const, a: data?.commit, target: "schedule_commit" as const, may: roleAtLeast(role, "operator"), label: t("Cancel the change") },
    { kind: "reboot" as const, a: data?.reboot, target: "schedule_reboot" as const, may: roleAtLeast(role, "admin"), label: t("Cancel the reboot") },
  ]
  return (
    <Card data-schedule>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <CalendarClockIcon className="size-4" /> {t("Scheduled")}
        </CardTitle>
        <CardDescription>{t("What the router carries out by itself at the moment named, even with nobody logged in")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-2">
        {error && (
          <p className="text-destructive text-sm" role="alert">
            {errorMessage(error)}
          </p>
        )}
        {data &&
          rows.map(({ kind, a, target, may, label }) => (
            <div key={kind} className="flex flex-wrap items-center justify-between gap-2 text-sm" data-schedule-row={kind} data-scheduled={a?.scheduled ? "true" : "false"}>
              <span className={a?.scheduled ? "font-medium" : "text-muted-foreground"}>{pendingLine(kind, a ?? { scheduled: false, when: null, by: "" }, undefined, undefined, t)}</span>
              {a?.scheduled && may && (
                <Button size="sm" variant="outline" onClick={() => void cancel(target)} disabled={busy !== null}>
                  {busy === target ? <Loader2Icon className="animate-spin" /> : <XIcon />} {label}
                </Button>
              )}
            </div>
          ))}
      </CardContent>
    </Card>
  )
}
