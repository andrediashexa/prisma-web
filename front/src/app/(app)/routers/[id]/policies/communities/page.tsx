"use client"

import { FrrCommunityListsCard, ListsNotReported } from "@/components/policies/frr-lists"
import { ListsCard } from "@/components/policies/lists-card"
import { useT } from "@/components/i18n-provider"

export default function CommunitiesPage() {
  const { t } = useT()
  return (
    <>
      <ListsNotReported />
      <ListsCard kind="community" title={t("Communities")} description={t("Standard BGP communities, asn:value; a policy matches on them with from community, or adds them with set community")} />
      <ListsCard kind="large-community" title={t("Large communities")} description={t("RFC 8092 communities, asn:value1:value2")} />
      <ListsCard kind="extended-community" title={t("Extended communities")} description={t("Route targets and sites of origin, rt: or soo: then asn:value")} />
      <FrrCommunityListsCard />
    </>
  )
}
