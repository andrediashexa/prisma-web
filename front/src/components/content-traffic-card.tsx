"use client"

import { useState } from "react"
import Link from "next/link"
import useSWR from "swr"
import { toast } from "sonner"
import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from "recharts"
import { AlertTriangleIcon, ChartPieIcon, Loader2Icon } from "lucide-react"

import { useT } from "@/components/i18n-provider"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import { useFleetStatus, useRouterRole } from "@/hooks/use-routers"
import { api, errorMessage, fetcher } from "@/lib/api"
import { slices, trafficBytes, type Direction, type TrafficShare } from "@/lib/content-traffic"
import { formatRelative } from "@/lib/format"
import { CAPTURE_FROM, releaseAtLeast } from "@/lib/release"
import { roleAtLeast, routerApi } from "@/lib/types"
import { cn } from "@/lib/utils"

const WINDOWS = ["1h", "24h", "7d"] as const

function Segmented<T extends string>({ value, options, onChange, label }: { value: T; options: readonly { v: T; label: string }[]; onChange: (v: T) => void; label: string }) {
  return (
    <div role="radiogroup" aria-label={label} className="bg-muted inline-flex rounded-lg p-0.5">
      {options.map((o) => (
        <button
          key={o.v}
          type="button"
          role="radio"
          aria-checked={value === o.v}
          onClick={() => onChange(o.v)}
          className={cn("rounded-md px-2 py-0.5 text-xs font-medium", value === o.v ? "bg-background shadow-sm" : "text-muted-foreground hover:text-foreground")}
        >
          {o.label}
        </button>
      ))}
    </div>
  )
}

/**
 * The share of traffic by content (#141): a donut of what each content of the catalog took over
 * a window, downloads or uploads, with the identified total in its middle. For a router (with its
 * counting turned on or off by an administrator) or for the fleet.
 */
export function ContentTrafficCard({ routerId, title }: { routerId?: string; title?: string }) {
  const { t, locale } = useT()
  const [window, setWindow] = useState<(typeof WINDOWS)[number]>("24h")
  const [dir, setDir] = useState<Direction>("in")
  const path = routerId ? routerApi(routerId, `/content-traffic?window=${window}`) : `/content-traffic?window=${window}`
  const { data, error, mutate } = useSWR<TrafficShare>(path, fetcher, { refreshInterval: 60_000, keepPreviousData: true })
  const role = useRouterRole(routerId ?? "")
  const release = useFleetStatus().data?.find((r) => r.id === routerId)?.version?.release
  const [pending, setPending] = useState(false)
  if (routerId && release && !releaseAtLeast(release, CAPTURE_FROM)) return null
  const admin = !!routerId && !!role && roleAtLeast(role, "admin")
  const r = data ? slices(data.rows, dir, 0.01, t("Smaller contents"), t("Other")) : null
  const on = routerId ? !!data?.enabled : (data?.routers ?? 0) > 0

  async function toggle(enabled: boolean) {
    if (!routerId) return
    setPending(true)
    try {
      const res = await api.put<{ warning: string | null }>(routerApi(routerId, "/content-traffic"), { enabled })
      if (res.warning) toast.warning(res.warning)
      else toast.success(enabled ? t("Counting traffic by content on this router") : t("Counting by content turned off"))
      await mutate()
    } catch (err) {
      toast.error(errorMessage(err))
    } finally {
      setPending(false)
    }
  }

  return (
    <Card className="h-full" data-content-traffic={routerId ?? "fleet"}>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <ChartPieIcon className="size-4" /> {title ?? t("Traffic by content")}
        </CardTitle>
        <CardDescription>
          {routerId
            ? t("What each content of the catalog took on this router, counted by the router itself before the CGNAT.")
            : t("What each content took across the routers counting it ({n}).", { n: data?.routers ?? 0 })}
        </CardDescription>
        {on && (
          <CardAction className="flex flex-wrap justify-end gap-2">
            <Segmented label={t("Direction")} value={dir} onChange={setDir} options={[{ v: "in", label: t("Download") }, { v: "out", label: t("Upload") }]} />
            <Segmented label={t("Window")} value={window} onChange={setWindow} options={WINDOWS.map((w) => ({ v: w, label: w }))} />
          </CardAction>
        )}
      </CardHeader>
      <CardContent className="space-y-4">
        {error && <p className="text-destructive text-sm">{errorMessage(error)}</p>}
        {!data && !error && <Skeleton className="h-56 w-full" />}

        {data && !on && (
          <div className="space-y-3 rounded-lg border border-dashed p-4 text-sm" data-content-traffic-off>
            {routerId ? (
              <>
                <p>{t("Counting by content is off on this router.")}</p>
                <p className="text-muted-foreground text-xs">
                  {t("Turned on, prisma-web loads the catalog of contents into the router's dataplane as prefix sets, and the router counts the bytes each one takes. Nothing about a subscriber is kept. It needs prisma-web's account to be an administrator on the router.")}
                </p>
                {admin ? (
                  <Button size="sm" onClick={() => toggle(true)} disabled={pending}>
                    {pending && <Loader2Icon className="animate-spin" />} {t("Count traffic by content")}
                  </Button>
                ) : (
                  <p className="text-muted-foreground text-xs">{t("An administrator of the router turns it on.")}</p>
                )}
              </>
            ) : (
              <p className="text-muted-foreground">{t("No router counts traffic by content yet: an administrator turns it on on a router's dashboard.")}</p>
            )}
          </div>
        )}

        {data && on && r && (
          <>
            {r.total === 0 ? (
              <p className="text-muted-foreground text-sm">{t("Nothing counted in this window yet: the first figures arrive a minute or two after counting starts.")}</p>
            ) : (
              <div className="grid items-center gap-6 sm:grid-cols-[minmax(0,14rem)_minmax(0,1fr)]">
                <div className="relative mx-auto aspect-square w-full max-w-56" data-content-donut>
                  <ResponsiveContainer width="100%" height="100%">
                    <PieChart>
                      <Pie data={r.slices} dataKey="bytes" nameKey="name" innerRadius="68%" outerRadius="98%" paddingAngle={1.5} stroke="none" isAnimationActive={false}>
                        {r.slices.map((s) => (
                          <Cell key={s.id} fill={s.color} />
                        ))}
                      </Pie>
                      <Tooltip
                        formatter={(v, name) => [`${trafficBytes(Number(v), locale)} · ${((Number(v) / r.total) * 100).toFixed(1)}%`, name]}
                        contentStyle={{ fontSize: 12, borderRadius: 8 }}
                      />
                    </PieChart>
                  </ResponsiveContainer>
                  <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center">
                    <span className="text-2xl font-semibold tabular-nums" data-content-identified>
                      {trafficBytes(r.identified, locale)}
                    </span>
                    <span className="text-muted-foreground text-xs">{t("identified traffic")}</span>
                    <span className="text-muted-foreground text-[11px] tabular-nums">{t("{pct} of {total}", { pct: `${Math.round((r.identified / r.total) * 100)}%`, total: trafficBytes(r.total, locale) })}</span>
                  </div>
                </div>
                <ul className="space-y-1.5" data-content-legend>
                  {r.slices.map((s) => (
                    <li key={s.id} className="grid grid-cols-[0.75rem_minmax(0,1fr)_auto_auto] items-center gap-x-2 text-sm" data-content-slice={s.id}>
                      <span className="size-2.5 rounded-full" style={{ backgroundColor: s.color }} />
                      <span className={cn("truncate", s.other && "text-muted-foreground")} title={s.shared ? t("A CDN serving many sites") : undefined}>
                        {s.name}
                        {s.shared && <span className="text-muted-foreground ml-1 text-[10px]">CDN</span>}
                      </span>
                      <span className="text-muted-foreground text-xs tabular-nums">{trafficBytes(s.bytes, locale)}</span>
                      <span className="w-12 text-right font-medium tabular-nums">{(s.share * 100).toFixed(s.share < 0.1 ? 1 : 0)}%</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <div className="text-muted-foreground flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
              {routerId && data.counting && (
                <>
                  <span>{t("{sets} contents, {prefixes} prefixes loaded", { sets: data.counting.sets, prefixes: data.counting.prefixes.toLocaleString(locale) })}</span>
                  {data.counting.last_read && <span>· {t("read {when}", { when: formatRelative(data.counting.last_read) })}</span>}
                </>
              )}
              <Link href="/contents" className="hover:text-foreground underline-offset-2 hover:underline">
                {t("The catalog")}
              </Link>
              {routerId && admin && (
                <label className="ml-auto flex items-center gap-2">
                  <Switch checked onCheckedChange={() => toggle(false)} disabled={pending} aria-label={t("Count traffic by content")} />
                  {t("counting")}
                </label>
              )}
            </div>
            {routerId && data.counting?.error && (
              <p className="flex items-start gap-2 text-xs text-amber-700 dark:text-amber-300" data-content-traffic-error>
                <AlertTriangleIcon className="mt-0.5 size-3.5 shrink-0" />
                <span>
                  {data.counting.error}
                  {data.counting.retry_at && ` · ${t("tried again {when}", { when: formatRelative(data.counting.retry_at) })}`}
                </span>
              </p>
            )}
          </>
        )}
      </CardContent>
    </Card>
  )
}
