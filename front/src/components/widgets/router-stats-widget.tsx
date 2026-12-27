"use client"

import useSWR from "swr"
import { ClockIcon, CpuIcon, MemoryStickIcon, NetworkIcon, UsersIcon } from "lucide-react"

import { StatCard } from "@/components/stat-card"
import { Badge } from "@/components/ui/badge"
import { fetcher } from "@/lib/api"
import { formatBytes, formatNumber, formatPercent, formatUptime, isIpv6, isLinkLocal } from "@/lib/format"
import { restartNote } from "@/lib/start-cause"
import { webLink } from "@/lib/release"
import {
  routerApi,
  type RouterInterface,
  type SessionsSummary,
  type SystemInfo,
  type VersionInfo,
} from "@/lib/types"

import { hasMemoryNumbers } from "./load-widget"
import { useT } from "@/components/i18n-provider"

/** The key metrics of a router; memory only when the box reports it in numbers (0.149.2). */
export function RouterStatsWidget({ routerId }: { routerId: string }) {
  const { t } = useT()
  const opts = { refreshInterval: 5_000 }
  const { data: sys } = useSWR<SystemInfo>(routerApi(routerId, "/system"), fetcher, opts)
  const { data: ver } = useSWR<VersionInfo>(routerApi(routerId, "/version"), fetcher, { refreshInterval: 60_000 })
  const { data: ses } = useSWR<SessionsSummary>(routerApi(routerId, "/sessions"), fetcher, opts)
  const { data: ifs } = useSWR<{ interfaces: RouterInterface[] }>(routerApi(routerId, "/interfaces"), fetcher, { refreshInterval: 10_000 })

  const physical = ifs?.interfaces.filter((i) => i.name !== "lo") ?? []
  const up = physical.filter((i) => i.link_up).length
  const v6 = physical.flatMap((i) => i.addresses).filter((a) => isIpv6(a) && !isLinkLocal(a)).length
  const sessPct = ses && ses.sessions_fit > 0 ? (ses.sessions / ses.sessions_fit) * 100 : undefined
  const memPct = hasMemoryNumbers(sys) ? ((sys.memory_used_bytes ?? 0) / sys.memory_total_bytes) * 100 : undefined

  return (
    // A track is never wider than the screen, and a card never wider than its track (#80).
    <div className="grid gap-4 [grid-template-columns:repeat(auto-fit,minmax(min(13rem,100%),1fr))] *:min-w-0">
      <StatCard
        label={t("Uptime")}
        icon={ClockIcon}
        loading={!sys}
        value={sys && formatUptime(sys.uptime_seconds)}
        hint={
          ver && (
            <span className="flex flex-wrap items-center gap-1.5">
              Prisma {ver.release}
              {/* `show license` (Prisma 0.161.19, prismarouting #735, #163). */}
              {ver.license && (
                <a
                  href={webLink(ver.source_url)}
                  target="_blank"
                  rel="noreferrer"
                  className="underline-offset-2 hover:underline"
                  title={t("Free software: no key needed. The link opens its source.")}
                  data-license
                >
                  {ver.license}
                </a>
              )}
              {webLink(ver.donate_url) && (
                <a href={webLink(ver.donate_url)} target="_blank" rel="noreferrer" className="underline-offset-2 hover:underline" data-donate>
                  {t("support the maintainer")}
                </a>
              )}
              {restartNote(sys) && (
                <Badge variant={restartNote(sys)!.tone === "destructive" ? "destructive" : "outline"} title={t(restartNote(sys)!.long)}>
                  {t(restartNote(sys)!.short)}
                </Badge>
              )}
              {!ver.dataplane_current && (
                <Badge
                  variant="outline"
                  className="border-amber-500/40 text-amber-700 dark:text-amber-300"
                  title={t("The upgrade replaced the VTY and the files, but the dataplane (VPP and the CGNAT plugin) only switches to the new version on the next reboot.")}
                >
                  {t("reboot pending to finish the upgrade")}
                </Badge>
              )}
            </span>
          )
        }
      />
      <StatCard
        label={t("Dataplane")}
        icon={CpuIcon}
        loading={!sys}
        value={sys && t("{n} workers", { n: sys.workers })}
        hint={sys && t("CPUs {cpus} · main {main} · {pages} hugepages 1G", { cpus: sys.worker_cpus, main: sys.main_thread_cpu, pages: sys.hugepages })}
      />
      {hasMemoryNumbers(sys) && (
        <StatCard
          label={t("Memory")}
          icon={MemoryStickIcon}
          value={formatBytes(sys.memory_used_bytes ?? 0)}
          percent={memPct}
          hint={t("{pct} of {total} · {huge} of it hugepages", { pct: formatPercent(memPct ?? 0), total: formatBytes(sys.memory_total_bytes), huge: formatBytes(sys.memory_hugepages_bytes ?? 0) })}
        />
      )}
      <StatCard
        label={t("CGNAT sessions")}
        icon={UsersIcon}
        loading={!ses}
        value={ses && formatNumber(ses.sessions)}
        percent={sessPct}
        hint={ses && t("{subs} subscribers · {pct}% of table", { subs: formatNumber(ses.subscribers), pct: sessPct?.toFixed(1) ?? "?" })}
      />
      <StatCard
        label={t("Interfaces with link")}
        icon={NetworkIcon}
        loading={!ifs}
        value={ifs && `${up} / ${physical.length}`}
        hint={ifs && t("{n} global IPv6 prefixes", { n: v6 })}
      />
    </div>
  )
}
