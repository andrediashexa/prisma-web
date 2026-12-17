"use client"

import Link from "next/link"

import { useT } from "@/components/i18n-provider"
import type { ContentMatch } from "@/lib/contents"
import { cn } from "@/lib/utils"

/** Whose content an address is (#130): a coloured dot and the name; a shared CDN says so. */
export function ContentTag({ match, className }: { match: ContentMatch | undefined | null; className?: string }) {
  const { t } = useT()
  if (!match) return null
  const title = match.shared
    ? t("{name} serves many sites from {prefix}: the site itself is not known", { name: match.name, prefix: match.prefix })
    : t("{name}: {prefix}, from {source}", { name: match.name, prefix: match.prefix, source: sourceName(match.source, t) })
  return (
    <Link
      href={`/contents?address=${encodeURIComponent(match.prefix.split("/")[0])}`}
      title={title}
      data-content-tag={match.key ?? match.name}
      className={cn("inline-flex items-center gap-1 rounded-full border px-1.5 py-0 font-sans text-[11px] font-medium whitespace-nowrap hover:bg-muted", match.shared && "border-dashed", className)}
    >
      <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: match.color }} />
      {match.name}
    </Link>
  )
}

export function sourceName(source: string, t: (text: string) => string) {
  switch (source) {
    case "manual":
      return t("the operator")
    case "dns":
      return t("the DNS")
    case "list":
      return t("the provider's published list")
    default:
      return t("its autonomous systems' announcements")
  }
}
