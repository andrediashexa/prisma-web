"use client"

import { useParams } from "next/navigation"
import useSWR from "swr"

import { PppoeCard, RadiusCard } from "@/components/bng/bng-config"
import { BngError } from "@/components/bng/bng-error"
import { ChangeReview } from "@/components/config/change-review"
import { StagedChanges } from "@/components/config/staged-changes"
import { Card, CardContent } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { useConfigChanges } from "@/hooks/use-config-changes"
import { useRouterAccess, useRouterRole } from "@/hooks/use-routers"
import { fetcher } from "@/lib/api"
import { boxAllows, type Grammar } from "@/lib/config-model"
import { useTypedConfig } from "@/lib/typed-config"
import { roleAtLeast, routerApi } from "@/lib/types"
import { useT } from "@/components/i18n-provider"

/**
 * The BNG's configuration as fields (Prisma 0.155.7, #99): the `pppoe` block and RADIUS under
 * `aaa`, staged and reviewed like every change. The secrets are write only.
 */
export default function BngConfigPage() {
  const { t } = useT()
  const { id } = useParams<{ id: string }>()
  const typed = useTypedConfig(id, ["pppoe", "aaa"])
  const cc = useConfigChanges(id)
  const myRole = useRouterRole(id)
  const { access, readOnly } = useRouterAccess(id)
  // The blocks' roles come from the grammar (administrator today).
  const { data: grammar } = useSWR<Grammar>(routerApi(id, "/config/grammar"), fetcher, { revalidateOnFocus: false })
  const roles = grammar?.modes.find((m) => m.key === "pppoe")?.roles ?? ["administrator"]
  const editable = roleAtLeast(myRole, "operator") && !readOnly && boxAllows(access, { roles })
  const staged = (key: string) => cc.changes.find((c) => c.key === key)

  if (typed.typed === false) {
    return (
      <Card data-bng-error>
        <CardContent className="text-muted-foreground text-sm">
          {t("This router has no BNG configuration through its API: it needs Prisma 0.155.7. Its configuration is in Configuration, as lines.")}
        </CardContent>
      </Card>
    )
  }
  if (typed.error) return <BngError error={typed.error} />
  const c = typed.config
  return (
    <>
      <StagedChanges cc={cc} />
      {c?.pppoe && c.aaa ? (
        <>
          <PppoeCard pppoe={c.pppoe} editable={editable} onStage={cc.stage} staged={staged} />
          <RadiusCard aaa={c.aaa} editable={editable} onStage={cc.stage} staged={staged} />
        </>
      ) : (
        <Skeleton className="h-64 w-full rounded-xl" />
      )}
      <ChangeReview
        routerId={id}
        candidateId={cc.candidateId}
        title={t("Apply BNG changes")}
        defaultComment={cc.reviewed.map((x) => x.label).join("; ")}
        onClose={cc.closeReview}
        onStale={cc.reopen}
        staged={cc.staged}
        onCommitted={() => {
          cc.committed()
          void typed.mutate()
        }}
      />
    </>
  )
}
