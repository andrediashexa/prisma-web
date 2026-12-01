/** The BNG's pages under /routers/{id}/bng (#98), in the sidebar's and the page's order. */
export const BNG_PAGES = [
  { href: "", label: "Sessions" },
  { href: "/status", label: "Status" },
  { href: "/history", label: "Session trail" },
  { href: "/config", label: "Configuration" },
] as const
