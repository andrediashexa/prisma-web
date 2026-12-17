"use client"

import { useParams } from "next/navigation"
import useSWR from "swr"

import { ChangeReview } from "@/components/config/change-review"
import { StagedChanges } from "@/components/config/staged-changes"
import { PkiSection } from "@/components/tunnels/pki"
import { SteeringSection } from "@/components/tunnels/steering"
import { TunnelsSection } from "@/components/tunnels/tunnels"
import { Card, CardContent } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { useConfigChanges } from "@/hooks/use-config-changes"
import { useFleetStatus, useRouterAccess, useRouterRole } from "@/hooks/use-routers"
import { ApiError, errorMessage, fetcher } from "@/lib/api"
import { boxAllows, type Grammar } from "@/lib/config-model"
import { WINDOW_SECONDS } from "@/lib/quality"
import { DHCP_FROM, IPSEC_FROM, QUALITY_FROM, releaseAtLeast, STEERING_FROM } from "@/lib/release"
import { STEERING_REFRESH_MS, type SteeringState } from "@/lib/steering"
import type { PkiItem, TunnelState } from "@/lib/tunnel-config"
import { useTypedConfig } from "@/lib/typed-config"
import { roleAtLeast, routerApi } from "@/lib/types"
import { useT } from "@/components/i18n-provider"

/**
 * Tunnels (Prisma 0.156.10, #626; WireGuard 0.156.11, #627; prisma-web #101): each `interface
 * tun<n>` as configured and as the dataplane has it, staged and reviewed like every change; IPsec
 * and its certificate store from 0.156.12 (#628, prisma-web #102); each path's measured quality from
 * 0.156.16 (#630, prisma-web #105), read once per prober window; steering by prefix and DSCP from
 * 0.157.4 (#642, prisma-web #109).
 */
export default function TunnelsPage() {
  const { t } = useT()
  const { id } = useParams<{ id: string }>()
  const release = useFleetStatus().data?.find((r) => r.id === id)?.version?.release
  const quality = releaseAtLeast(release, QUALITY_FROM)
  // The prober's figures are those of its last 5 s: reading them faster shows nothing new.
  const live = useSWR<{ tunnels: TunnelState[] }>(routerApi(id, "/tunnels"), fetcher, { refreshInterval: quality ? WINDOW_SECONDS * 1000 : 10_000, shouldRetryOnError: false })
  const steering = releaseAtLeast(release, STEERING_FROM)
  const typed = useTypedConfig(id, steering ? ["tunnels", "interfaces", "steering"] : ["tunnels", "interfaces"])
  // The box reads its counters per rule: no faster than every 5 s.
  const steered = useSWR<SteeringState>(steering ? routerApi(id, "/steering") : null, fetcher, { refreshInterval: STEERING_REFRESH_MS, shouldRetryOnError: false })
  const ipsec = releaseAtLeast(release, IPSEC_FROM)
  const pki = useSWR<{ items: PkiItem[] }>(ipsec ? routerApi(id, "/ipsec/pki") : null, fetcher, { shouldRetryOnError: false })
  const cc = useConfigChanges(id)
  const myRole = useRouterRole(id)
  const { access, readOnly } = useRouterAccess(id)
  // The mode's roles come from the grammar (administrator today).
  const { data: grammar } = useSWR<Grammar>(routerApi(id, "/config/grammar"), fetcher, { revalidateOnFocus: false })
  const roles = grammar?.modes.find((m) => m.key === "interface (tunnel)")?.roles ?? ["administrator"]
  const editable = roleAtLeast(myRole, "operator") && !readOnly && boxAllows(access, { roles })

  const unimplemented = live.error instanceof ApiError && live.error.code === "router_unimplemented"
  if (unimplemented || typed.typed === false) {
    return (
      <Card data-tunnels-error>
        <CardContent className="text-muted-foreground text-sm">
          This router has no tunnels through its API: it needs Prisma 0.156.10 (WireGuard 0.156.11).
        </CardContent>
      </Card>
    )
  }
  const error = live.error ?? typed.error
  if (error) {
    return (
      <Card data-tunnels-error>
        <CardContent className="text-muted-foreground text-sm">{errorMessage(error)}</CardContent>
      </Card>
    )
  }
  const c = typed.config
  return (
    <>
      <StagedChanges cc={cc} />
      {c && live.data ? (
        <TunnelsSection
          tunnels={c.tunnels ?? []}
          interfaces={c.interfaces}
          live={live.data.tunnels}
          editable={editable}
          onStage={cc.stage}
          ipsec={ipsec}
          store={pki.data?.items}
          follow={releaseAtLeast(release, DHCP_FROM)}
          quality={quality}
        />
      ) : (
        <Skeleton className="h-64 w-full rounded-xl" />
      )}
      {steering && c && (
        <SteeringSection
          config={c.steering ?? { interfaces: [], rules: [] }}
          live={steered.data}
          tunnels={c.tunnels ?? []}
          interfaces={c.interfaces}
          editable={editable}
          onStage={cc.stage}
        />
      )}
      {ipsec && pki.data && <PkiSection routerId={id} items={pki.data.items ?? []} editable={editable} onChanged={() => void pki.mutate()} />}
      <ChangeReview
        routerId={id}
        candidateId={cc.candidateId}
        title={t("Apply tunnel changes")}
        defaultComment={cc.reviewed.map((x) => x.label).join("; ")}
        onClose={cc.closeReview}
        onStale={cc.reopen}
        staged={cc.staged}
        onCommitted={() => {
          cc.committed()
          void typed.mutate()
          void live.mutate()
          void steered.mutate()
        }}
      />
    </>
  )
}
