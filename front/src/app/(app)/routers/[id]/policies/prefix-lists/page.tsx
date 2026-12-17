"use client"

import { FrrPrefixListsCard, ListsNotReported } from "@/components/policies/frr-lists"
import { ListsCard } from "@/components/policies/lists-card"
import { useT } from "@/components/i18n-provider"

export default function PrefixListsPage() {
  const { t } = useT()
  return (
    <>
      <ListsNotReported />
      <ListsCard kind="prefix-list" title={t("Prefix-lists")} description={t("policy-options' prefix-lists: the networks a policy term matches with from prefix-list")} />
      <FrrPrefixListsCard />
    </>
  )
}
