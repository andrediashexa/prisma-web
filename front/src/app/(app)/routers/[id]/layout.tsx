"use client"

import Link from "next/link"
import { useParams, usePathname } from "next/navigation"
import { EyeIcon, ServerOffIcon, WrenchIcon } from "lucide-react"

import { PendingConfirmBanner } from "@/components/config/pending-confirm"
import { PendingConfigurationBanner } from "@/components/pending-configuration"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { useFleetStatus, useRouterAccess, useRouterRole, useRouters } from "@/hooks/use-routers"
import { Badge } from "@/components/ui/badge"
import { roleAtLeast } from "@/lib/types"
import { tx } from "@/lib/i18n"
import { cn } from "@/lib/utils"
import { useT } from "@/components/i18n-provider"

const TABS = [
  { href: "", label: tx("Dashboard") },
  { href: "/interfaces", label: tx("Interfaces") },
  { href: "/tunnels", label: tx("Tunnels") },
  { href: "/settings", label: tx("Settings") },
  { href: "/config", label: tx("Configuration") },
  { href: "/cgnat", label: "CGNAT" },
  // The BNG's PPPoE sessions (Prisma 0.155.7, #98); in the sidebar's tree until #170.
  { href: "/bng", label: "BNG" },
  { href: "/routing", label: tx("Routing") },
  { href: "/policies", label: tx("Policies") },
  { href: "/console", label: tx("Console") },
  // The capture of one subscriber (Prisma 0.161.0, #140).
  { href: "/capture", label: tx("Capture") },
  // An administrator's, on a box with SystemService (Prisma 0.149.25, #50).
  { href: "/system", label: tx("System") },
]

export default function RouterLayout({ children }: { children: React.ReactNode }) {
  const { t } = useT()
  const { id } = useParams<{ id: string }>()
  const pathname = usePathname()
  const { data: routers } = useRouters()
  const { data: fleet } = useFleetStatus()
  const router = routers?.find((r) => r.id === id)
  const status = fleet?.find((r) => r.id === id)
  const { access, reason } = useRouterAccess(id)
  const myRole = useRouterRole(id)
  const tabs = TABS.filter((tab) => tab.href !== "/system" || (!!status?.system_service && roleAtLeast(myRole, "admin")))

  if (!routers) return <Skeleton className="h-96 w-full" />
  if (!router) {
    return (
      <div className="text-muted-foreground flex min-h-64 flex-col items-center justify-center gap-3 text-sm">
        <ServerOffIcon className="size-6" />
        {t("Router not found. It may have been removed.")}
        <Button variant="outline" asChild>
          <Link href="/routers">{t("View routers")}</Link>
        </Button>
      </div>
    )
  }

  const base = `/routers/${id}`
  return (
    <>
      {/* The router's name, state and address on one line, its sections as tabs under it (#170). */}
      <div className="-mx-4 -mt-4 border-b px-4 md:-mx-6 md:-mt-6 md:px-6">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 pt-3 pb-1">
          <span
            className={cn(
              "size-2 shrink-0 rounded-full",
              !status ? "bg-muted-foreground" : status.health === "not-serving" ? "bg-chart-4" : status.online ? "bg-primary" : "bg-destructive",
            )}
          />
          <h1 className="truncate font-mono text-lg font-medium">{router.name}</h1>
          <span className="text-muted-foreground min-w-0 truncate font-mono text-xs">
            {router.description ?? status?.system?.hostname ?? "Prisma"}
            <span className="mx-1.5">·</span>
            {router.api_url}
            {status?.version && <span> · Prisma {status.version.release}</span>}
          </span>
          {access && (
            <Badge variant="outline" className="font-mono font-normal" title={t("The account the box sees prisma-web as (client certificate CN) and its VTY role.")}>
              {access.account} · {access.role}
              {access.can_operate && " · operator"}
            </Badge>
          )}
        </div>
        {/* On a phone the tabs wrap, every one in sight (#80); from md up, one row. */}
        <nav aria-label={t("Router sections")} className="-mb-px flex max-w-full flex-wrap gap-x-4 md:flex-nowrap md:gap-x-5 md:overflow-x-auto">
          {tabs.map((tab) => {
            const href = base + tab.href
            const active = tab.href === "" ? pathname === base : pathname.startsWith(href)
            return (
              <Link
                key={tab.label}
                href={href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "border-b-2 py-2 text-sm whitespace-nowrap transition-colors md:py-2.5",
                  active ? "border-primary text-foreground font-medium" : "text-muted-foreground hover:text-foreground border-transparent",
                )}
              >
                {t(tab.label)}
              </Link>
            )
          })}
        </nav>
      </div>
      <PendingConfirmBanner routerId={id} />
      {/* Prisma 0.151.5 (#70): a card missing at boot left part of the configuration out. */}
      <PendingConfigurationBanner routerId={id} notServing={status?.configuration === "not-serving"} />
      {status?.maintenance && (
        <div className="flex items-center gap-2 rounded-lg border border-sky-500/30 bg-sky-500/10 px-4 py-3 text-sm text-sky-800 dark:text-sky-200" data-maintenance>
          <WrenchIcon className="size-4 shrink-0" />
          {t("In maintenance ({what})", { what: t({ upgrade: tx("upgrading"), reboot: tx("rebooting"), shutdown: tx("shut down"), dataplane: tx("the dataplane restart took it off the network") }[status.maintenance.what] ?? status.maintenance.what) })}
          {status.maintenance.until
            ? t(": its API is back at about {time}.", { time: new Date(status.maintenance.until).toLocaleTimeString("en-US", { hour12: false }) })
            : t(": until it answers again.")}
        </div>
      )}
      {reason && (
        <div className="bg-muted text-muted-foreground flex items-center gap-2 rounded-lg border px-4 py-3 text-sm">
          <EyeIcon className="size-4 shrink-0" /> {reason}
        </div>
      )}
      {status?.log_export === "not-serving" && (
        <div className="border-destructive/30 bg-destructive/10 text-destructive rounded-lg border px-4 py-3 text-sm">
          {t("The CGNAT log export is stalled: a collector has had records to take and got nothing for a minute.")}{" "}
          <Link href={`${base}/cgnat`} className="font-medium underline underline-offset-4">
            {t("See the log export")}
          </Link>
        </div>
      )}
      {status?.health === "not-serving" && (
        <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 px-4 py-3 text-sm text-amber-800 dark:text-amber-200">
          {t("The router's API answers but reports NOT_SERVING: the dataplane's statistics do not answer, so counters and telemetry may be stale or missing.")}
        </div>
      )}
      {status && !status.online && status.health !== "not-serving" && !status.maintenance && (
        <div className="border-destructive/30 bg-destructive/10 text-destructive rounded-lg border px-4 py-3 text-sm">
          {t("Could not reach this router: {error}", { error: status.error })}
        </div>
      )}
      {/* Grid, not flex: in flex, cards with overflow-hidden shrink when a widget uses h-full.
          One column of minmax(0, 1fr): an implicit `auto` column grows to its content's minimum
          width, and on a phone it pushed the page past the screen (#80). */}
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-6">{children}</div>
    </>
  )
}
