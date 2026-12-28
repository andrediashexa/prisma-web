import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"

/**
 * One cell of a summary strip (#170): a small label, the figure in the monospace face, a line under
 * it. Laid side by side by its container, hairlines between; no icon, no box of its own.
 */
export function StatCard({
  label,
  value,
  hint,
  percent,
  loading,
}: {
  label: string
  value?: React.ReactNode
  hint?: React.ReactNode
  /** Kept for the callers; the strip shows no icons since #170. */
  icon?: React.ComponentType<{ className?: string }>
  /** Shows a usage bar (0–100). */
  percent?: number
  loading?: boolean
}) {
  return (
    <div data-slot="stat" className="bg-card flex min-w-0 flex-col gap-1.5 px-4 py-3">
      <div className="text-muted-foreground text-[0.6875rem] font-medium tracking-wider uppercase">{label}</div>
      {loading ? (
        <Skeleton className="h-7 w-24" />
      ) : (
        <div className="truncate font-mono text-xl font-medium tabular-nums">{value}</div>
      )}
      {percent !== undefined && !loading && (
        <div className="bg-muted h-1 overflow-hidden">
          <div
            className={cn("h-full transition-all duration-500", percent > 85 ? "bg-destructive" : percent > 65 ? "bg-chart-4" : "bg-primary")}
            style={{ width: `${Math.min(100, Math.max(0, percent))}%` }}
          />
        </div>
      )}
      {hint && <div className="text-muted-foreground text-xs">{hint}</div>}
    </div>
  )
}

/** The strip the cells sit in: one bordered band, a hairline between cells, wrapping on a phone (#80). */
export function StatStrip({ children }: { children: React.ReactNode }) {
  return (
    <div className="bg-border grid gap-px overflow-hidden rounded-md border [grid-template-columns:repeat(auto-fit,minmax(min(12rem,100%),1fr))] *:min-w-0">
      {children}
    </div>
  )
}
