/**
 * Layer-2 segments over VXLAN as the router reports them (#178): `show segment` through
 * ListSegments and `show segment <name> mac` through ListSegmentMacs (Prisma 0.163.3,
 * prismarouting #758). `in_dataplane` is read from the dataplane, never assumed; `unreadable`
 * means the dataplane did not answer, which is not "no segment".
 */

export interface SegmentPort {
  interface: string
  in_dataplane: boolean
}

export interface SegmentRemote {
  address: string
  in_dataplane: boolean
  rx_packets: number
  tx_packets: number
}

export interface Segment {
  name: string
  vni: number
  source: string
  mac_limit: number
  in_dataplane: boolean
  ports: SegmentPort[]
  remotes: SegmentRemote[]
}

export interface SegmentsReport {
  segments: Segment[]
  unreadable: boolean
}

export interface SegmentMac {
  mac: string
  interface: string
  remote: string
}

export interface SegmentMacsReport {
  macs: SegmentMac[]
  found: boolean
  unreadable: boolean
}

/** What of a segment is configured and not read in the dataplane: itself, its ports, its far ends. */
export function missing(s: Segment): { segment: boolean; ports: string[]; remotes: string[] } {
  return {
    segment: !s.in_dataplane,
    ports: s.ports.filter((p) => !p.in_dataplane).map((p) => p.interface),
    remotes: s.remotes.filter((r) => !r.in_dataplane).map((r) => r.address),
  }
}

/** Whether all of a segment is in the dataplane. */
export function whole(s: Segment): boolean {
  const m = missing(s)
  return !m.segment && m.ports.length === 0 && m.remotes.length === 0
}

/** What a MAC address is behind: a port of this box, or a far end. */
export function behind(m: SegmentMac): { kind: "port" | "remote"; name: string } {
  return m.interface ? { kind: "port", name: m.interface } : { kind: "remote", name: m.remote }
}

/** The MAC addresses heard, ports first, then far ends, each by name and then by MAC. */
export function sortMacs(macs: SegmentMac[]): SegmentMac[] {
  return [...macs].sort((a, b) => {
    const x = behind(a)
    const y = behind(b)
    if (x.kind !== y.kind) return x.kind === "port" ? -1 : 1
    return x.name.localeCompare(y.name) || a.mac.localeCompare(b.mac)
  })
}


/** The underlay MTU a segment needs above the frames it carries: 50 bytes over IPv4, 70 over IPv6. */
export function overhead(source: string): number {
  return source.includes(":") ? 70 : 50
}
