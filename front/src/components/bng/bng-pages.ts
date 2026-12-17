import { tx } from "@/lib/i18n"

/** The BNG's pages under /routers/{id}/bng (#98), in the sidebar's and the page's order. */
export const BNG_PAGES = [
  { href: "", label: tx("Sessions") },
  { href: "/status", label: tx("Status") },
  { href: "/history", label: tx("Session trail") },
  { href: "/config", label: tx("Configuration") },
] as const
