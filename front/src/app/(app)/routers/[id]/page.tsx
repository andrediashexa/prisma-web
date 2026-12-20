"use client"

import { useParams } from "next/navigation"

import { TopPortsCard } from "@/components/cgnat/top-ports-card"
import { ContentTrafficCard } from "@/components/content-traffic-card"
import { ScheduleCard } from "@/components/schedule-card"
import { TrafficChart } from "@/components/traffic-chart"
import { ActivityWidget } from "@/components/widgets/activity-widget"
import { BgpWidget } from "@/components/widgets/bgp-widget"
import { BoxLogWidget } from "@/components/widgets/box-log-widget"
import { CgnatWidget } from "@/components/widgets/cgnat-widget"
import { CpuUsageWidget } from "@/components/widgets/cpu-usage-widget"
import { InterfacesWidget } from "@/components/widgets/interfaces-widget"
import { LoadWidget } from "@/components/widgets/load-widget"
import { PlaneResourcesWidget } from "@/components/widgets/plane-resources-widget"
import { RouterStatsWidget } from "@/components/widgets/router-stats-widget"
import { UptimeWidget } from "@/components/widgets/uptime-widget"

export default function RouterOverviewPage() {
  const { id } = useParams<{ id: string }>()
  return (
    <>
      <RouterStatsWidget routerId={id} />
      {/* Prisma 0.159.0 (#117): a change or a reboot the router will carry out by itself; only while one waits. */}
      <ScheduleCard routerId={id} onlyPending />
      <TrafficChart routerId={id} />
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <UptimeWidget routerId={id} />
        <BgpWidget routerId={id} />
      </div>
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-2">
        <CgnatWidget routerId={id} />
        <LoadWidget routerId={id} />
      </div>
      {/* The subscribers using the most ports (#128); nothing on a box before 0.150.3. */}
      <TopPortsCard routerId={id} compact />
      {/* The share of traffic by content (Prisma 0.161.0, #141). */}
      <ContentTrafficCard routerId={id} />
      {/* CPUs and RAM by plane (#81). */}
      <PlaneResourcesWidget routerId={id} />
      {/* Each core's load now and over time (#87). */}
      <CpuUsageWidget routerId={id} />
      {/* Prisma 0.151.14 (#75): `show log`; nothing on a box before it. */}
      <BoxLogWidget routerId={id} />
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-5">
        <div className="xl:col-span-3">
          <InterfacesWidget routerId={id} />
        </div>
        <div className="xl:col-span-2">
          <ActivityWidget routerId={id} />
        </div>
      </div>
    </>
  )
}
