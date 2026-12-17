import { tx } from "@/lib/i18n"

/** The policy pages under /routers/{id}/policies (#89), in the sidebar's and the page's order. */
export const POLICY_PAGES = [
  { href: "", label: tx("Policy") },
  { href: "/prefix-lists", label: tx("Prefix-list") },
  { href: "/communities", label: tx("BGP community") },
] as const
