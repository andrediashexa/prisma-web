import { tx } from "@/lib/i18n"

/** The routing pages under /routers/{id}/routing (#88), in the sidebar's and the page's order. */
export const ROUTING_PAGES = [
  { href: "", label: tx("Routing table") },
  { href: "/static", label: tx("Static") },
  { href: "/bgp", label: tx("BGP") },
  { href: "/ospf", label: tx("OSPF") },
  { href: "/isis", label: tx("IS-IS") },
  { href: "/bfd", label: tx("BFD") },
  { href: "/vrrp", label: tx("VRRP") },
  { href: "/mpls", label: tx("MPLS") },
  { href: "/segments", label: tx("Segments") },
  { href: "/flowspec", label: tx("FlowSpec") },
  { href: "/logging", label: tx("Logging") },
] as const
