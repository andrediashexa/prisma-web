"use client"

import { useRouting } from "@/components/routing/routing-context"
import { FlowspecScreen } from "@/components/routing/flowspec-screen"

/** BGP FlowSpec (#165): the rules bgpd holds and what the dataplane does with each. */
export default function FlowspecPage() {
  const { routerId } = useRouting()
  return <FlowspecScreen routerId={routerId} />
}
