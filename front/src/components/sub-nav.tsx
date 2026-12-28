"use client"

import Link from "next/link"
import { usePathname } from "next/navigation"

import { cn } from "@/lib/utils"

/**
 * A section's pages (#88, #89): a list beside them from md up, a row above them on a phone, where the
 * sidebar is closed (#80). Since #170 the sidebar no longer repeats them.
 */
export function SubNav({
  label,
  base,
  pages,
  children,
}: {
  label: string
  base: string
  pages: readonly { href: string; label: string }[]
  children?: React.ReactNode
}) {
  const pathname = usePathname()
  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-4 md:grid-cols-[10.5rem_minmax(0,1fr)] md:gap-6">
      <nav aria-label={label} className="-mx-1 flex gap-0.5 overflow-x-auto md:mx-0 md:flex-col md:self-start md:overflow-visible">
        {pages.map((p) => {
          const href = base + p.href
          const active = pathname === href
          return (
            <Link
              key={p.label}
              href={href}
              aria-current={active ? "page" : undefined}
              className={cn(
                "rounded-sm px-2.5 py-1.5 text-sm whitespace-nowrap transition-colors",
                active ? "bg-muted text-foreground font-medium" : "text-muted-foreground hover:text-foreground hover:bg-muted/60",
              )}
            >
              {p.label}
            </Link>
          )
        })}
      </nav>
      <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] content-start gap-6">{children}</div>
    </div>
  )
}
