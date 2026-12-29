"use client"

import { useRouting } from "@/components/routing/routing-context"
import { SegmentsScreen } from "@/components/routing/segments-screen"

/** Layer-2 segments over VXLAN (#178): each segment, its ports and far ends, and the MACs heard. */
export default function SegmentsPage() {
  const { routerId } = useRouting()
  return <SegmentsScreen routerId={routerId} />
}
