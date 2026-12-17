"use client"

import { useState } from "react"
import useSWR from "swr"

import { ClearAction } from "@/components/clear-action"
import { BgpPanel } from "@/components/routing/bgp-config"
import { BgpNeighborSheet } from "@/components/routing/bgp-neighbor-sheet"
import { useRouting } from "@/components/routing/routing-context"
import { fetcher } from "@/lib/api"
import { LISTEN_FROM, releaseAtLeast } from "@/lib/release"
import { routerApi, type BgpNeighbor } from "@/lib/types"
import { useT } from "@/components/i18n-provider"

export default function BgpPage() {
  const { t } = useT()
  const { routerId: id, routing, editable, stage, release, clears } = useRouting()
  const [open, setOpen] = useState<string | null>(null)
  const { data: bgp, mutate: mutateBgp } = useSWR<{ neighbors: BgpNeighbor[] }>(routerApi(id, "/bgp"), fetcher, { refreshInterval: 15_000 })
  return (
    <>
      <BgpPanel
        bgp={routing ? routing.bgp : undefined}
        live={bgp?.neighbors}
        editable={editable}
        stage={stage}
        release={release}
        listen={releaseAtLeast(release, LISTEN_FROM)}
        onOpen={setOpen}
        clearOf={
          clears
            ? (peer) => (
                <ClearAction
                  routerId={id}
                  target="bgp"
                  name={peer}
                  title={`the BGP session with ${peer}`}
                  disrupts={t("A soft clear asks for or resends the routes and keeps the session up; a hard clear drops the session and its routes until it comes back.")}
                  onDone={() => mutateBgp()}
                />
              )
            : undefined
        }
      />
      <BgpNeighborSheet routerId={id} peer={open} onClose={() => setOpen(null)} />
    </>
  )
}
