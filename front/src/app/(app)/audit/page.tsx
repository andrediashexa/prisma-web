"use client"

import { Fragment, useState } from "react"
import useSWRInfinite from "swr/infinite"
import { ChevronRightIcon, Loader2Icon } from "lucide-react"

import { AuditActionBadge } from "@/components/audit-action"
import { AuditEntryBody } from "@/components/audit-entry"
import { PageHeader } from "@/components/page-header"
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { fetcher } from "@/lib/api"
import { formatDateTime } from "@/lib/format"
import type { AuditPage } from "@/lib/types"
import { tx } from "@/lib/i18n"
import { cn } from "@/lib/utils"
import { useT } from "@/components/i18n-provider"

const FILTERS = [
  { value: "all", label: tx("All events") },
  { value: "config.", label: tx("Configuration changes") },
  { value: "box.", label: tx("Device events") },
  { value: "router.", label: tx("Routers and commands") },
  { value: "user.", label: tx("Users") },
  { value: "auth.", label: tx("Logins") },
]

export default function AuditPageView() {
  const { t } = useT()
  const [action, setAction] = useState("all")
  const [open, setOpen] = useState<number | null>(null)

  const { data, size, setSize, isValidating } = useSWRInfinite<AuditPage>(
    (index, prev: AuditPage | null) => {
      if (prev && prev.next_before === null) return null
      const params = new URLSearchParams({ limit: "50" })
      if (action !== "all") params.set("action", action)
      if (prev?.next_before) params.set("before", String(prev.next_before))
      return `/audit?${params}`
    },
    fetcher,
    { refreshInterval: 30_000 },
  )

  const items = data?.flatMap((p) => p.items) ?? []
  const hasMore = data?.at(-1)?.next_before != null

  return (
    <>
      <PageHeader title={t("Change log")} description={t("Record of changes and logins. Events cannot be edited or deleted from the UI.")}>
        <Select value={action} onValueChange={(v) => { setAction(v); setOpen(null) }}>
          <SelectTrigger className="w-56">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {FILTERS.map((f) => (
              <SelectItem key={f.value} value={f.value}>
                {t(f.label)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </PageHeader>

      <Card className="py-0">
        <div className="overflow-x-auto">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-8" />
                <TableHead>{t("When")}</TableHead>
                <TableHead>{t("User")}</TableHead>
                <TableHead>{t("Action")}</TableHead>
                <TableHead className="hidden sm:table-cell">{t("Target")}</TableHead>
                <TableHead className="hidden sm:table-cell">{t("Source")}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {!data && (
                <TableRow>
                  <TableCell colSpan={6}>
                    <Skeleton className="h-48 w-full" />
                  </TableCell>
                </TableRow>
              )}
              {data && items.length === 0 && (
                <TableRow>
                  <TableCell colSpan={6} className="text-muted-foreground py-10 text-center">
                    {t("No events found.")}
                  </TableCell>
                </TableRow>
              )}
              {items.map((e) => (
                <Fragment key={e.id}>
                  <TableRow className="cursor-pointer" onClick={() => setOpen(open === e.id ? null : e.id)}>
                    <TableCell>
                      <ChevronRightIcon className={cn("text-muted-foreground size-4 transition-transform", open === e.id && "rotate-90")} />
                    </TableCell>
                    <TableCell className="whitespace-nowrap tabular-nums">{formatDateTime(e.at)}</TableCell>
                    <TableCell className="font-medium">{e.username ?? "—"}</TableCell>
                    <TableCell>
                      <AuditActionBadge action={e.action} success={e.success} />
                    </TableCell>
                    <TableCell className="hidden sm:table-cell font-mono text-sm">{e.target ?? "—"}</TableCell>
                    <TableCell className="hidden sm:table-cell text-muted-foreground font-mono text-xs">{e.ip ?? "—"}</TableCell>
                  </TableRow>
                  {open === e.id && (
                    <TableRow className="hover:bg-transparent">
                      <TableCell />
                      <TableCell colSpan={5}>
                        <AuditEntryBody entry={e} />
                      </TableCell>
                    </TableRow>
                  )}
                </Fragment>
              ))}
            </TableBody>
          </Table>
        </div>
      </Card>

      {hasMore && (
        <div className="flex justify-center">
          <Button variant="outline" onClick={() => setSize(size + 1)} disabled={isValidating}>
            {isValidating && <Loader2Icon className="animate-spin" />}
            {t("Load more")}
          </Button>
        </div>
      )}
    </>
  )
}
