"use client"

import { useParams } from "next/navigation"

import { BNG_PAGES } from "@/components/bng/bng-pages"
import { SubNav } from "@/components/sub-nav"

/** The BNG (Prisma 0.155.7, #98): its PPPoE sessions, its state and RADIUS, and the session trail. */
export default function BngLayout({ children }: { children: React.ReactNode }) {
  const { id } = useParams<{ id: string }>()
  return (
    <>
      <SubNav label="BNG" base={`/routers/${id}/bng`} pages={BNG_PAGES}>
        {children}
      </SubNav>
    </>
  )
}
