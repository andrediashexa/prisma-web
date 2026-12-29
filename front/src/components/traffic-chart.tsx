"use client"

import { useId, useState } from "react"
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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { TimeRangePicker } from "@/components/time-range-picker"
import { fetcher } from "@/lib/api"
import { formatBps, formatBpsShort } from "@/lib/format"
import { rangeQuery, refreshFor, spanMs, tickOptions, type TimeRange } from "@/lib/time-range"
import { routerApi, type RouterInterface, type TrafficSeries } from "@/lib/types"
import { useT } from "@/components/i18n-provider"

const chartConfig = (t: (s: string) => string) =>
  ({
    rx: { label: t("Download"), color: "var(--chart-1)" },
    tx: { label: t("Upload"), color: "var(--chart-2)" },
  }) satisfies ChartConfig

/** A step in words: "20 s", "8 min", "4 h". */
function stepLabel(s: number): string {
  if (s < 60) return `${s} s`
  if (s < 3600) return `${Math.round(s / 60)} min`
  return `${Math.round(s / 3600)} h`
}

export function TrafficChart({
  routerId,
  title,
  defaultInterface,
  defaultMinutes = 60,
}: {
  routerId: string
  title?: string
  defaultInterface?: string
  defaultMinutes?: number
}) {
  const { t, locale } = useT()
  const config = chartConfig(t)
  const { data: ifs } = useSWR<{ interfaces: RouterInterface[] }>(routerApi(routerId, "/interfaces"), fetcher, {
    refreshInterval: 30_000,
  })
  // Interfaces with link first: the chart's default should have traffic to show.
  const candidates = [...(ifs?.interfaces.filter((i) => i.name !== "lo") ?? [])].sort(
    (a, b) => Number(b.link_up) - Number(a.link_up),
  )
  const uid = useId().replace(/[^a-zA-Z0-9]/g, "")
  const [iface, setIface] = useState<string | undefined>(defaultInterface)
  // The last hour by default, up to a year, or a range typed by hand (#176).
  const [range, setRange] = useState<TimeRange>({ kind: "last", minutes: defaultMinutes })
  const selected = candidates.some((i) => i.name === iface) ? iface : candidates[0]?.name

  const { data } = useSWR<TrafficSeries>(
    selected
      ? routerApi(routerId, `/metrics/traffic?interface=${encodeURIComponent(selected)}&${rangeQuery(range)}`)
      : null,
    fetcher,
    { refreshInterval: refreshFor(range), keepPreviousData: true },
  )

  const points =
    data?.samples.map((s) => ({ t: new Date(s.timestamp).getTime(), rx: s.rx_bps, tx: s.tx_bps, rxPeak: s.rx_peak ?? s.rx_bps, txPeak: s.tx_peak ?? s.tx_bps })) ?? []
  const last = range.kind === "last" ? points.at(-1) : undefined
  const ticks = tickOptions(spanMs(range))
  const tick = (t: number) => new Date(t).toLocaleString(locale, ticks)
  // A point is an average over its step: the tooltip says the highest sample in it too.
  const averaged = (data?.step_seconds ?? 0) > 5

  return (
    <Card className="h-full" data-traffic-chart>
      <CardHeader className="flex flex-wrap items-start justify-between gap-3">
        <div className="space-y-1">
        <CardTitle>{title ?? t("Traffic")}</CardTitle>
        <CardDescription>
          {last ? (
            <span className="tabular-nums">
              <span className="text-primary-ink">↓ {formatBps(last.rx)}</span>
              <span className="mx-2">·</span>
              <span className="text-chart-2">↑ {formatBps(last.tx)}</span>
            </span>
          ) : (
            t("Throughput per interface")
          )}
          {averaged && points.length > 0 && <span className="ml-2" data-step>· {t("a point every {step}", { step: stepLabel(data!.step_seconds) })}</span>}
          {data && !data.live && points.length > 0 && <span className="text-destructive ml-2">· {t("telemetry disconnected")}</span>}
        </CardDescription>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Select value={selected} onValueChange={setIface}>
            <SelectTrigger size="sm" className="w-36" aria-label={t("Interface")}>
              <SelectValue placeholder={t("Interface")} />
            </SelectTrigger>
            <SelectContent>
              {candidates.map((i) => (
                <SelectItem key={i.name} value={i.name}>
                  {i.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <TimeRangePicker value={range} onChange={setRange} />
        </div>
      </CardHeader>
      <CardContent>
        {!data ? (
          <Skeleton className="aspect-[3/1] w-full" />
        ) : points.length < 2 ? (
          <div className="text-muted-foreground flex h-72 flex-col items-center justify-center gap-1 text-center text-sm">
            {data.source !== undefined && data.source !== "memory" ? (
              <span>{t("No stored history for this period: prisma-web keeps it since version 0.92.0.")}</span>
            ) : data.live ? (
              <>
                <span>{t("Collecting samples…")}</span>
                <span className="text-xs">{t("prisma-web builds the history from Prisma's telemetry.")}</span>
              </>
            ) : (
              <span className="text-destructive">{t("No telemetry from this router right now.")}</span>
            )}
          </div>
        ) : (
          <ChartContainer id={`traffic-${uid}`} config={config} className="aspect-auto h-72 w-full">
            <AreaChart data={points} margin={{ left: 4, right: 8 }}>
              <CartesianGrid vertical={false} />
              <XAxis
                dataKey="t"
                type="number"
                scale="time"
                domain={["dataMin", "dataMax"]}
                tickLine={false}
                axisLine={false}
                tickMargin={8}
                minTickGap={48}
                tickFormatter={tick}
              />
              <YAxis width={48} tickLine={false} axisLine={false} tickFormatter={formatBpsShort} />
              <ChartTooltip
                cursor={false}
                content={
                  <ChartTooltipContent
                    indicator="dot"
                    labelFormatter={(_, payload) =>
                      payload?.[0] ? new Date(payload[0].payload.t).toLocaleString(locale) : ""
                    }
                    formatter={(value, name, item) => {
                      const peak = name === "rx" ? item.payload.rxPeak : item.payload.txPeak
                      return (
                        <div className="flex w-full justify-between gap-4">
                          <span className="text-muted-foreground">{config[name as keyof typeof config]?.label}</span>
                          <span className="font-mono font-medium tabular-nums">
                            {formatBps(Number(value))}
                            {averaged && peak > Number(value) && <span className="text-muted-foreground ml-1.5 font-normal">{t("peak {rate}", { rate: formatBps(peak) })}</span>}
                          </span>
                        </div>
                      )
                    }}
                  />
                }
              />
              <Area dataKey="rx" type="linear" fill="none" stroke="var(--color-rx)" strokeWidth={1.5} isAnimationActive={false} />
              <Area dataKey="tx" type="linear" fill="none" stroke="var(--color-tx)" strokeWidth={1.5} isAnimationActive={false} />
              <ChartLegend content={<ChartLegendContent />} />
            </AreaChart>
          </ChartContainer>
        )}
      </CardContent>
    </Card>
  )
}
