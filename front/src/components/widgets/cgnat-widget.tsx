"use client"

import { useState } from "react"
import useSWR from "swr"
import { Area, AreaChart, CartesianGrid, XAxis, YAxis } from "recharts"

import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import {
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
  ChartTooltipContent,
  type ChartConfig,
} from "@/components/ui/chart"
import { Skeleton } from "@/components/ui/skeleton"
import { TimeRangePicker } from "@/components/time-range-picker"
import { fetcher } from "@/lib/api"
import { formatNumber } from "@/lib/format"
import { rangeQuery, refreshFor, spanMs, tickOptions, type TimeRange } from "@/lib/time-range"
import { routerApi, type CgnatSample, type Series } from "@/lib/types"
import { useT } from "@/components/i18n-provider"

const chartConfig = (t: (s: string) => string) =>
  ({
    sessions: { label: t("Sessions"), color: "var(--chart-1)" },
    subscribers: { label: t("Subscribers"), color: "var(--chart-3)" },
  }) satisfies ChartConfig

const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 })

/** CGNAT sessions and subscribers over time (from telemetry). */
export function CgnatWidget({ routerId, title = "CGNAT" }: { routerId: string; title?: string }) {
  const { t, locale } = useT()
  // The last hour by default, up to a year, or a range typed by hand (#176).
  const [range, setRange] = useState<TimeRange>({ kind: "last", minutes: 60 })
  const { data } = useSWR<Series<CgnatSample>>(routerApi(routerId, `/metrics/cgnat?${rangeQuery(range)}`), fetcher, {
    refreshInterval: refreshFor(range),
    keepPreviousData: true,
  })
  const points = data?.samples.map((s) => ({ t: new Date(s.timestamp).getTime(), ...s })) ?? []
  const last = range.kind === "last" ? points.at(-1) : undefined
  const config = chartConfig(t)

  return (
    <Card className="h-full" data-cgnat-chart>
      <CardHeader className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
          <CardTitle>{title}</CardTitle>
          <CardDescription>
            {last
              ? t("{sessions} sessions · {subscribers} subscribers · {refusals} refusals", { sessions: formatNumber(last.sessions), subscribers: formatNumber(last.subscribers), refusals: formatNumber(last.refusals) })
              : t("Sessions and subscribers")}
          </CardDescription>
        </div>
        <TimeRangePicker value={range} onChange={setRange} />
      </CardHeader>
      <CardContent>
        {!data ? (
          <Skeleton className="h-56 w-full" />
        ) : points.length < 2 ? (
          <div className="text-muted-foreground flex h-56 items-center justify-center text-sm">
            {data.source !== undefined && data.source !== "memory"
              ? t("No stored history for this period: prisma-web keeps it since version 0.92.0.")
              : data.live
                ? t("Collecting samples…")
                : t("No telemetry from this router right now.")}
          </div>
        ) : (
          <ChartContainer config={config} className="aspect-auto h-56 w-full">
            <AreaChart data={points} margin={{ left: 0, right: 0 }}>
              <CartesianGrid vertical={false} />
              <XAxis
                dataKey="t"
                type="number"
                scale="time"
                domain={["dataMin", "dataMax"]}
                tickLine={false}
                axisLine={false}
                minTickGap={48}
                tickFormatter={(t) => new Date(t).toLocaleString(locale, tickOptions(spanMs(range)))}
              />
              <YAxis yAxisId="s" width={60} tickLine={false} axisLine={false} tickFormatter={(v) => compact.format(v)} />
              <YAxis yAxisId="u" orientation="right" width={52} tickLine={false} axisLine={false} tickFormatter={(v) => compact.format(v)} />
              <ChartTooltip
                cursor={false}
                content={
                  <ChartTooltipContent
                    indicator="dot"
                    labelFormatter={(_, p) => (p?.[0] ? new Date(p[0].payload.t).toLocaleString(locale) : "")}
                  />
                }
              />
              <Area yAxisId="s" dataKey="sessions" type="linear" stroke="var(--color-sessions)" fill="none" strokeWidth={1.5} isAnimationActive={false} />
              <Area yAxisId="u" dataKey="subscribers" type="linear" stroke="var(--color-subscribers)" fill="none" strokeWidth={1.5} isAnimationActive={false} />
              <ChartLegend content={<ChartLegendContent />} />
            </AreaChart>
          </ChartContainer>
        )}
      </CardContent>
    </Card>
  )
}
