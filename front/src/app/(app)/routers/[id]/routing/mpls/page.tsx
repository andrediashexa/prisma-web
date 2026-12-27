"use client"

import { useRouting } from "@/components/routing/routing-context"
import { MplsScreens } from "@/components/routing/mpls-screens"

/** MPLS (#164): LDP, the label table and the RSVP-TE tunnels, as the router reports them. */
export default function MplsPage() {
  const { routerId } = useRouting()
  return <MplsScreens routerId={routerId} />
}
