"use client"

import { Card, CardContent } from "@/components/ui/card"
import { errorMessage } from "@/lib/api"

/** The router's refusal, or a box before the BNG (501), said in place of the page's cards. */
export function BngError({ error }: { error: unknown }) {
  return (
    <Card data-bng-error>
      <CardContent className="text-muted-foreground text-sm">{errorMessage(error)}</CardContent>
    </Card>
  )
}
