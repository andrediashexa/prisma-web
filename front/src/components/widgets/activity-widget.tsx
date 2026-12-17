"use client"

import Link from "next/link"
import { useState } from "react"
import useSWR from "swr"
import { ActivityIcon, ArrowRightIcon } from "lucide-react"

import { AuditActionBadge } from "@/components/audit-action"
import { AuditEntryDialog } from "@/components/audit-entry"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { useMe } from "@/hooks/use-me"
import { fetcher } from "@/lib/api"
import { formatRelative } from "@/lib/format"
import { describeEntry } from "@/lib/audit-describe"
import { hasRole, type AuditEntry, type AuditPage } from "@/lib/types"

/** Latest log events; filtered by router when `routerId` is given. */
export function ActivityWidget({ routerId }: { routerId?: string }) {
  const { data: me } = useMe()
  const allowed = hasRole(me, "operator")
  const query = new URLSearchParams({ limit: "8" })
  if (routerId) query.set("router_id", routerId)
  const [open, setOpen] = useState<AuditEntry | null>(null)
  const { data } = useSWR<AuditPage>(allowed ? `/audit?${query}` : null, fetcher, { refreshInterval: 15_000 })

  return (
    <Card className="h-full">
      <CardHeader>
        <CardTitle>Recent activity</CardTitle>
        <CardDescription>Latest changes and logins</CardDescription>
        {allowed && (
          <CardAction>
            <Button variant="ghost" size="sm" asChild>
              <Link href="/audit">
                View all <ArrowRightIcon />
              </Link>
            </Button>
          </CardAction>
        )}
      </CardHeader>
      <CardContent>
        {!allowed ? (
          <p className="text-muted-foreground text-sm">Available to operators and administrators.</p>
        ) : !data ? (
          <Skeleton className="h-40 w-full" />
        ) : data.items.length === 0 ? (
          <p className="text-muted-foreground text-sm">No events yet.</p>
        ) : (
          <ol className="space-y-3">
            {data.items.map((e) => (
              <li key={e.id} data-activity={e.id}>
                <button
                  type="button"
                  className="hover:bg-muted/50 -mx-2 flex w-[calc(100%+1rem)] items-start gap-3 rounded-md px-2 py-1 text-left"
                  onClick={() => setOpen(e)}
                  title="What exactly was done"
                >
                  <ActivityIcon className={`mt-0.5 size-4 shrink-0 ${e.success ? "text-muted-foreground" : "text-destructive"}`} />
                  <div className="min-w-0 flex-1 text-sm">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-medium">{e.username ?? "—"}</span>
                      <AuditActionBadge action={e.action} success={e.success} />
                      {e.target && <span className="text-muted-foreground font-mono text-xs">{e.target}</span>}
                    </div>
                    <div className="text-muted-foreground truncate text-xs">
                      {formatRelative(e.at)} · {describeEntry(e).sentence}
                    </div>
                  </div>
                </button>
              </li>
            ))}
          </ol>
        )}
      </CardContent>
      <AuditEntryDialog entry={open} onClose={() => setOpen(null)} />
    </Card>
  )
}
