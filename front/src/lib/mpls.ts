/**
 * MPLS as the router reports it (#164): `show mpls ldp neighbor|binding|discovery` and `show mpls
 * table` through GetMpls (Prisma 0.162.2, prismarouting #741), and `show mpls traffic-eng tunnel`
 * through ListRsvpTunnels (Prisma 0.162.1, prismarouting #740).
 */

export interface LdpNeighbor {
  family: string
  id: string
  state: string
  address: string
  uptime: string
}

export interface LdpBinding {
  family: string
  prefix: string
  neighbor: string
  local_label: string
  remote_label: string
  in_use: boolean
}

export interface LdpDiscovery {
  family: string
  id: string
  kind: string
  interface: string
  holdtime: number
}

export interface MplsLabel {
  label: number
  protocol: string
  nexthop: string
  interface: string
  out_labels: number[]
  installed: boolean
}

export interface MplsReport {
  ldp_neighbors: LdpNeighbor[]
  ldp_bindings: LdpBinding[]
  ldp_discovery: LdpDiscovery[]
  labels: MplsLabel[]
  ldp_unreadable: boolean
  labels_unreadable: boolean
}

export interface RsvpLsp {
  name: string
  role: "ingress" | "transit" | "egress" | string
  state: string
  destination: string
  head: string
  label_in: number
  label_out: number
  previous_hop: string
  next_hop: string
  device: string
}

/** Label 3 is implicit null: the next hop pops (RFC 3032). */
export const IMPLICIT_NULL = 3

/** An RSVP label as shown: "—" for none (0: the head has no label in, the tail none out), "pop" for implicit null. */
export function rsvpLabel(n: number): string {
  if (!n) return "—"
  if (n === IMPLICIT_NULL) return "pop"
  return String(n)
}

/** What a label-table entry does on its way out: swap to the labels, outermost first, or pop. */
export function labelAction(l: Pick<MplsLabel, "out_labels">): string {
  return l.out_labels.length ? `swap ${l.out_labels.join("/")}` : "pop"
}

/** An LDP binding's label as FRR words it: a number, "imp-null" kept as said, "-" for none. */
export function ldpLabel(v: string): string {
  return !v || v === "-" ? "—" : v
}

/** A role as the screen names it: head, transit or tail. */
export function rsvpRole(role: string): string {
  return role === "ingress" ? "head" : role === "egress" ? "tail" : role
}

/** LDP's state: "silent" (ldpd does not answer, LDP not configured), "none" (answers, no neighbour), or "up". */
export function ldpState(r: Pick<MplsReport, "ldp_unreadable" | "ldp_neighbors">): "silent" | "none" | "up" {
  if (r.ldp_unreadable) return "silent"
  return r.ldp_neighbors.length ? "up" : "none"
}
