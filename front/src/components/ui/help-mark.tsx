"use client"

import { CircleHelpIcon } from "lucide-react"

import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"

/** An explanation behind a "?" (#170): shown on hover or focus, read out to a screen reader. */
export function HelpMark({ children }: { children: React.ReactNode }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          type="button"
          data-help-mark
          className="text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 inline-flex size-5 shrink-0 items-center justify-center rounded-sm align-middle outline-none focus-visible:ring-2"
        >
          <CircleHelpIcon className="size-3.5" aria-hidden="true" />
          <span className="sr-only">{children}</span>
        </button>
      </TooltipTrigger>
      <TooltipContent className="max-w-sm text-pretty">{children}</TooltipContent>
    </Tooltip>
  )
}
