"use client"

import Link from "next/link"
import useSWR from "swr"
import { ArrowRightIcon } from "lucide-react"

import { AddressList } from "@/components/address-list"
import { InterfaceIcon } from "@/components/interface-icon"
import { LinkBadge } from "@/components/link-badge"
import { LinkUsage } from "@/components/link-usage"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { useInterfaceRates } from "@/hooks/use-interface-rates"
import { fetcher } from "@/lib/api"
import { routerApi, type RouterInterface } from "@/lib/types"
import { useT } from "@/components/i18n-provider"

export function InterfacesWidget({ routerId, title }: { routerId: string; title?: string }) {
  const { t } = useT()
  const { data } = useSWR<{ interfaces: RouterInterface[] }>(routerApi(routerId, "/interfaces"), fetcher, { refreshInterval: 10_000 })
  const physical = data?.interfaces.filter((i) => i.name !== "lo") ?? []
  const { data: rates } = useInterfaceRates(routerId, physical)

  return (
    <Card className="h-full">
      <CardHeader>
        <CardTitle>{title ?? t("Interfaces")}</CardTitle>
        <CardDescription>{t("State, link usage and dual-stack addressing")}</CardDescription>
        <CardAction>
          <Button variant="ghost" size="sm" asChild>
            <Link href={`/routers/${routerId}/interfaces`}>
              {t("Manage")} <ArrowRightIcon />
            </Link>
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent className="divide-y">
        {!data && <Skeleton className="h-40 w-full" />}
        {physical.map((i) => (
          <div key={i.name} className="flex items-start gap-3 py-3 first:pt-0 last:pb-0">
            <span className="bg-muted flex size-9 shrink-0 items-center justify-center rounded-lg">
              <InterfaceIcon name={i.name} className="size-4" />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="font-mono text-sm font-medium">{i.name}</span>
                <span className="text-muted-foreground truncate text-xs">{i.description}</span>
              </div>
              <div className="mt-1">
                <AddressList addresses={i.addresses} hideLinkLocal />
              </div>
            </div>
            <div className="flex shrink-0 flex-col items-end gap-1.5">
              <LinkBadge iface={i} />
              <LinkUsage iface={i} rate={rates?.[i.name]} className="w-28" />
            </div>
          </div>
        ))}
      </CardContent>
    </Card>
  )
}
